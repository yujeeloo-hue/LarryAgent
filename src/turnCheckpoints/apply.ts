import { chmod, lstat, mkdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { SessionDatabase } from "../session/db/openDb.js";
import type {
  TurnCheckpointApplyRequest,
  TurnCheckpointApplyResult,
  TurnCheckpointConflict,
  TurnCheckpointConflictReason,
  TurnCheckpointFileStatus,
  TurnCheckpointSkipReason,
  TurnCheckpointSummary,
} from "../shared/turnCheckpoints.js";
import { withFileLock } from "../tools/fileLock.js";
import { resolveToolPath } from "../tools/pathUtil.js";
import {
  MAX_CHECKPOINT_SNAPSHOT_BYTES,
  hasCheckpointBlob,
  readCheckpointBlob,
  sha256Hex,
  writeCheckpointBlob,
} from "./blobStore.js";
import {
  getTurnCheckpointSummary,
  listStoredTurnCheckpointsForSession,
  normalizeCheckpointPathKey,
  pairMovedRows,
  toRelativeDisplayPath,
  updateTurnCheckpointFileStatus,
  type StoredTurnCheckpoint,
  type StoredTurnCheckpointFileRow,
  type StoredTurnCheckpointRow,
} from "./repository.js";

function isEnoent(err: unknown): boolean {
  return (
    err !== null &&
    typeof err === "object" &&
    "code" in err &&
    String((err as { code: unknown }).code) === "ENOENT"
  );
}

async function withSortedWriteLocks<T>(paths: string[], fn: () => Promise<T>): Promise<T> {
  const unique = [...new Set(paths)].sort();
  const run = (index: number): Promise<T> => {
    const p = unique[index];
    if (p === undefined) return fn();
    return withFileLock(p, "write", {}, () => run(index + 1));
  };
  return run(0);
}

type DiskState =
  | { kind: "missing" }
  | { kind: "file"; hash: string; buffer: Buffer | null }
  | { kind: "other" };

async function inspectDiskFile(absPath: string): Promise<DiskState> {
  try {
    const st = await lstat(absPath);
    if (!st.isFile()) return { kind: "other" };
    const buf = await readFile(absPath);
    return {
      kind: "file",
      hash: sha256Hex(buf),
      buffer: buf.byteLength <= MAX_CHECKPOINT_SNAPSHOT_BYTES ? buf : null,
    };
  } catch (err) {
    if (isEnoent(err)) return { kind: "missing" };
    throw err;
  }
}

function expandCompanionKeys(
  allRows: readonly StoredTurnCheckpointFileRow[],
  requested?: readonly string[],
): StoredTurnCheckpointFileRow[] {
  if (!requested || requested.length === 0) return [...allRows];
  const wanted = new Set(requested);
  const { destToSource } = pairMovedRows(allRows);
  let changed = true;
  while (changed) {
    changed = false;
    for (const [destKey, source] of destToSource) {
      if (wanted.has(destKey) && !wanted.has(source.pathKey)) {
        wanted.add(source.pathKey);
        changed = true;
      } else if (wanted.has(source.pathKey) && !wanted.has(destKey)) {
        wanted.add(destKey);
        changed = true;
      }
    }
  }
  return allRows.filter((row) => wanted.has(row.pathKey));
}

function emptyResult(error?: string): TurnCheckpointApplyResult {
  return {
    ok: !error,
    appliedCount: 0,
    skippedAlreadyCount: 0,
    skippedTooLargeCount: 0,
    skippedMissingBlobCount: 0,
    skippedConflictCount: 0,
    trashedCount: 0,
    conflicts: [],
    checkpoint: null,
    affectedPaths: [],
    ...(error ? { error } : {}),
  };
}

export type ApplyTurnCheckpointInput = {
  db: SessionDatabase;
  blobRoot: string;
  workspacePath: string;
  fullPermissionsEnabled: boolean;
  assertPath?: (path: string) => void;
  request: TurnCheckpointApplyRequest;
  trashItem?: (absolutePath: string) => Promise<void>;
  onChanged?: (event: { sessionId: string; turnAnchorMessageId: string }) => void;
};

type RootUnit = {
  logicalKey: string;
  displayRow: StoredTurnCheckpointFileRow;
  rows: StoredTurnCheckpointFileRow[];
};

type ComponentStep = {
  checkpoint: StoredTurnCheckpointRow;
  rows: StoredTurnCheckpointFileRow[];
};

type DependencyComponent = {
  rootUnits: RootUnit[];
  trackedKeys: Set<string>;
  steps: ComponentStep[];
  /** Dependent checkpoints (excluding the requested target checkpoint), chronological order. */
  cascadeCheckpoints: StoredTurnCheckpointRow[];
};

type FinalPathTarget = {
  pathKey: string;
  displayPath: string;
  existed: boolean;
  hash: string | null;
  mode: number | null;
  skipReason: TurnCheckpointSkipReason | null;
  createdDirs: string[];
};

type VirtualDiskEntry = {
  existed: boolean;
  hash: string | null;
  isOther: boolean;
};

type PlannedComponent = {
  component: DependencyComponent;
  kind: "already" | "clean" | "cascade" | "conflict";
  realDisk: Map<string, DiskState>;
  finalTargetByPath: Map<string, FinalPathTarget>;
  diskConflictsByPath: Map<
    string,
    { displayPath: string; reason: TurnCheckpointConflictReason }
  >;
};

function setsIntersect(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  for (const item of a) {
    if (b.has(item)) return true;
  }
  return false;
}

function buildDependencyComponents(input: {
  allCheckpoints: readonly StoredTurnCheckpoint[];
  targetIndex: number;
  rootUnits: readonly RootUnit[];
  direction: TurnCheckpointApplyRequest["direction"];
}): DependencyComponent[] {
  const { allCheckpoints, targetIndex, rootUnits, direction } = input;
  const targetStored = allCheckpoints[targetIndex]!;
  const otherCheckpoints =
    direction === "revert"
      ? allCheckpoints.slice(targetIndex + 1)
      : allCheckpoints.slice(0, targetIndex);
  const otherStatusWanted: TurnCheckpointFileStatus =
    direction === "revert" ? "active" : "reverted";

  const otherMeta = otherCheckpoints.map((cp) => ({
    stored: cp,
    pairs: pairMovedRows(cp.files),
    rowByKey: new Map(cp.files.map((row) => [row.pathKey, row])),
  }));

  type UnitClosure = {
    unit: RootUnit;
    trackedKeys: Set<string>;
    selectedByCp: Map<string, Set<string>>;
  };

  const closures: UnitClosure[] = rootUnits.map((unit) => {
    const trackedKeys = new Set(unit.rows.map((row) => row.pathKey));
    const selectedByCp = new Map<string, Set<string>>();

    let changed = true;
    while (changed) {
      changed = false;
      for (const meta of otherMeta) {
        const cpId = meta.stored.checkpoint.id;
        const selected = selectedByCp.get(cpId) ?? new Set<string>();
        const beforeSize = selected.size;

        for (const row of meta.stored.files) {
          if (row.status !== otherStatusWanted) continue;
          if (trackedKeys.has(row.pathKey)) {
            selected.add(row.pathKey);
          }
        }

        let pairChanged = true;
        while (pairChanged) {
          pairChanged = false;
          for (const [destKey, source] of meta.pairs.destToSource) {
            const destRow = meta.rowByKey.get(destKey);
            if (!destRow) continue;
            if (
              selected.has(destKey) &&
              !selected.has(source.pathKey) &&
              source.status === otherStatusWanted
            ) {
              selected.add(source.pathKey);
              pairChanged = true;
            } else if (
              selected.has(source.pathKey) &&
              !selected.has(destKey) &&
              destRow.status === otherStatusWanted
            ) {
              selected.add(destKey);
              pairChanged = true;
            }
          }
        }

        if (selected.size > beforeSize) {
          selectedByCp.set(cpId, selected);
          for (const key of selected) {
            trackedKeys.add(key);
          }
          changed = true;
        }
      }
    }

    return { unit, trackedKeys, selectedByCp };
  });

  // Merge closures that touch any common pathKey into disjoint connected components.
  const merged: Array<{
    rootUnits: RootUnit[];
    trackedKeys: Set<string>;
    selectedByCp: Map<string, Set<string>>;
  }> = [];

  for (const closure of closures) {
    const overlappingIndices: number[] = [];
    for (let i = 0; i < merged.length; i += 1) {
      if (setsIntersect(merged[i]!.trackedKeys, closure.trackedKeys)) {
        overlappingIndices.push(i);
      }
    }
    if (overlappingIndices.length === 0) {
      merged.push({
        rootUnits: [closure.unit],
        trackedKeys: new Set(closure.trackedKeys),
        selectedByCp: new Map(
          [...closure.selectedByCp.entries()].map(([id, keys]) => [id, new Set(keys)]),
        ),
      });
      continue;
    }

    const base = merged[overlappingIndices[0]!]!;
    base.rootUnits.push(closure.unit);
    for (const k of closure.trackedKeys) base.trackedKeys.add(k);
    for (const [cpId, keys] of closure.selectedByCp) {
      const target = base.selectedByCp.get(cpId) ?? new Set<string>();
      for (const k of keys) target.add(k);
      base.selectedByCp.set(cpId, target);
    }

    for (let j = overlappingIndices.length - 1; j >= 1; j -= 1) {
      const idx = overlappingIndices[j]!;
      const extra = merged[idx]!;
      base.rootUnits.push(...extra.rootUnits);
      for (const k of extra.trackedKeys) base.trackedKeys.add(k);
      for (const [cpId, keys] of extra.selectedByCp) {
        const target = base.selectedByCp.get(cpId) ?? new Set<string>();
        for (const k of keys) target.add(k);
        base.selectedByCp.set(cpId, target);
      }
      merged.splice(idx, 1);
    }
  }

  return merged.map((group) => {
    const cascadeCheckpoints: StoredTurnCheckpointRow[] = [];
    const depSteps: ComponentStep[] = [];
    for (const meta of otherMeta) {
      const selected = group.selectedByCp.get(meta.stored.checkpoint.id);
      if (!selected || selected.size === 0) continue;
      cascadeCheckpoints.push(meta.stored.checkpoint);
      depSteps.push({
        checkpoint: meta.stored.checkpoint,
        rows: meta.stored.files.filter((row) => selected.has(row.pathKey)),
      });
    }

    const orderedDepSteps = direction === "revert" ? depSteps.reverse() : depSteps;
    const targetRows: StoredTurnCheckpointFileRow[] = [];
    const seenTargetKeys = new Set<string>();
    for (const unit of group.rootUnits) {
      for (const row of unit.rows) {
        if (seenTargetKeys.has(row.pathKey)) continue;
        seenTargetKeys.add(row.pathKey);
        targetRows.push(row);
      }
    }

    return {
      rootUnits: group.rootUnits,
      trackedKeys: group.trackedKeys,
      steps: [
        ...orderedDepSteps,
        { checkpoint: targetStored.checkpoint, rows: targetRows },
      ],
      cascadeCheckpoints,
    };
  });
}

function buildConflictsForComponents(input: {
  components: readonly PlannedComponent[];
  direction: TurnCheckpointApplyRequest["direction"];
  workspacePath: string;
}): { conflicts: TurnCheckpointConflict[]; cascadeTurnCount: number } {
  const { components, direction, workspacePath } = input;
  const cascadeReason: TurnCheckpointConflictReason =
    direction === "revert" ? "later_turn" : "earlier_turn";
  const conflictByKey = new Map<string, TurnCheckpointConflict>();
  const allCascadeAnchors = new Set<string>();

  for (const planned of components) {
    const { component, diskConflictsByPath } = planned;
    const cascadeAnchorIds = component.cascadeCheckpoints.map(
      (cp) => cp.turnAnchorMessageId,
    );
    const cascadeTurnCount = cascadeAnchorIds.length;
    for (const id of cascadeAnchorIds) allCascadeAnchors.add(id);

    const coveredRootKeys = new Set<string>();
    for (const unit of component.rootUnits) {
      for (const row of unit.rows) coveredRootKeys.add(row.pathKey);

      let unitDiskConflict = diskConflictsByPath.get(unit.displayRow.pathKey);
      if (!unitDiskConflict) {
        for (const row of unit.rows) {
          const hit = diskConflictsByPath.get(row.pathKey);
          if (hit) {
            unitDiskConflict = hit;
            break;
          }
        }
      }

      const reason = unitDiskConflict?.reason ?? cascadeReason;
      if (!conflictByKey.has(unit.logicalKey)) {
        conflictByKey.set(unit.logicalKey, {
          pathKey: unit.displayRow.pathKey,
          displayPath: unit.displayRow.displayPath,
          relativePath: toRelativeDisplayPath(unit.displayRow.displayPath, workspacePath),
          reason,
          ...(cascadeTurnCount > 0 ? { cascadeTurnCount, cascadeAnchorIds } : {}),
        });
      }
    }

    // Also surface any disk conflict on cascade-only paths (e.g. a renamed file in a later turn).
    for (const [pathKey, conflict] of diskConflictsByPath) {
      if (coveredRootKeys.has(pathKey) || conflictByKey.has(pathKey)) continue;
      conflictByKey.set(pathKey, {
        pathKey,
        displayPath: conflict.displayPath,
        relativePath: toRelativeDisplayPath(conflict.displayPath, workspacePath),
        reason: conflict.reason,
        ...(cascadeTurnCount > 0 ? { cascadeTurnCount, cascadeAnchorIds } : {}),
      });
    }
  }

  return {
    conflicts: [...conflictByKey.values()],
    cascadeTurnCount: allCascadeAnchors.size,
  };
}

export async function applyTurnCheckpoint(
  input: ApplyTurnCheckpointInput,
): Promise<TurnCheckpointApplyResult> {
  const {
    db,
    blobRoot,
    workspacePath,
    fullPermissionsEnabled,
    assertPath,
    request,
    trashItem,
    onChanged,
  } = input;

  const allCheckpoints = listStoredTurnCheckpointsForSession(db, request.sessionId);
  const targetIndex = allCheckpoints.findIndex(
    (entry) => entry.checkpoint.turnAnchorMessageId === request.turnAnchorMessageId,
  );
  if (targetIndex < 0) {
    return emptyResult("Checkpoint not found.");
  }

  const targetStored = allCheckpoints[targetIndex]!;
  if (targetStored.files.length === 0) {
    return emptyResult("Checkpoint not found.");
  }

  const targetStatus: TurnCheckpointFileStatus =
    request.direction === "revert" ? "reverted" : "active";
  const allRows = targetStored.files;
  const candidates = expandCompanionKeys(allRows, request.pathKeys);
  const { destToSource, absorbedSourceKeys } = pairMovedRows(allRows);

  let skippedTooLargeCount = 0;
  const rootUnits: RootUnit[] = [];
  for (const row of candidates) {
    if (absorbedSourceKeys.has(row.pathKey)) continue;
    const source = destToSource.get(row.pathKey);
    const pairRows = source ? [source, row] : [row];
    const pendingRows = pairRows.filter((r) => r.status !== targetStatus);
    if (pendingRows.length === 0) continue;
    if (pairRows.some((r) => r.skipReason === "too_large")) {
      skippedTooLargeCount += 1;
      continue;
    }
    rootUnits.push({
      logicalKey: row.pathKey,
      displayRow: row,
      rows: pendingRows,
    });
  }

  const components = buildDependencyComponents({
    allCheckpoints,
    targetIndex,
    rootUnits,
    direction: request.direction,
  });

  const validationPaths = new Set<string>();
  for (const row of candidates) {
    validationPaths.add(row.displayPath);
  }
  for (const component of components) {
    for (const step of component.steps) {
      for (const row of step.rows) {
        validationPaths.add(row.displayPath);
      }
    }
  }

  for (const displayPath of validationPaths) {
    try {
      assertPath?.(displayPath);
    } catch (err) {
      return emptyResult(err instanceof Error ? err.message : String(err));
    }
    const resolved = resolveToolPath(displayPath, {
      workspacePath,
      allowOutsideWorkspace: fullPermissionsEnabled,
    });
    if (!resolved.ok) {
      return emptyResult(resolved.reason);
    }
  }

  const dirtySet = new Set(
    (request.dirtyPaths ?? [])
      .filter((p) => typeof p === "string" && p.trim().length > 0)
      .map((p) => normalizeCheckpointPathKey(p)),
  );

  const lockPaths = [...validationPaths];
  const { result, changedAnchorIds } = await withSortedWriteLocks(
    lockPaths,
    async () => {
      let skippedMissingBlobCount = 0;
      const plannedComponents: PlannedComponent[] = [];

      for (const component of components) {
        const firstDisplayPathByKey = new Map<string, string>();
        for (const step of component.steps) {
          for (const row of step.rows) {
            if (!firstDisplayPathByKey.has(row.pathKey)) {
              firstDisplayPathByKey.set(row.pathKey, row.displayPath);
            }
          }
        }

        const realDisk = new Map<string, DiskState>();
        for (const [pathKey, displayPath] of firstDisplayPathByKey) {
          realDisk.set(pathKey, await inspectDiskFile(displayPath));
        }

        // Preserve any missing after-blob that still matches the current disk file.
        const healedKeys = new Set<string>();
        const finalTargetByPath = new Map<string, FinalPathTarget>();
        const createdDirsByPath = new Map<string, string[]>();

        for (const step of component.steps) {
          for (const row of step.rows) {
            const expectedExisted =
              request.direction === "revert" ? row.afterExisted : row.beforeExisted;
            const expectedHash =
              request.direction === "revert" ? row.afterHash : row.beforeHash;
            const targetExisted =
              request.direction === "revert" ? row.beforeExisted : row.afterExisted;
            const targetHash =
              request.direction === "revert" ? row.beforeHash : row.afterHash;
            const targetMode =
              request.direction === "revert" ? row.beforeMode : row.afterMode;

            if (!healedKeys.has(row.pathKey)) {
              healedKeys.add(row.pathKey);
              const disk = realDisk.get(row.pathKey)!;
              if (
                request.direction === "revert" &&
                !row.skipReason &&
                expectedExisted &&
                expectedHash &&
                !hasCheckpointBlob(blobRoot, expectedHash) &&
                disk.kind === "file" &&
                disk.hash === expectedHash &&
                disk.buffer
              ) {
                await writeCheckpointBlob(blobRoot, disk.buffer, expectedHash);
              }
            }

            if (
              request.direction === "revert" &&
              !row.beforeExisted &&
              row.createdDirs.length > 0
            ) {
              const dirs = createdDirsByPath.get(row.pathKey) ?? [];
              dirs.push(...row.createdDirs);
              createdDirsByPath.set(row.pathKey, dirs);
            }

            finalTargetByPath.set(row.pathKey, {
              pathKey: row.pathKey,
              displayPath: row.displayPath,
              existed: targetExisted,
              hash: targetHash,
              mode: targetMode,
              skipReason: row.skipReason,
              createdDirs: createdDirsByPath.get(row.pathKey) ?? [],
            });
          }
        }

        let missingTargetBlob = false;
        for (const finalTarget of finalTargetByPath.values()) {
          if (
            finalTarget.existed &&
            (!finalTarget.hash || !hasCheckpointBlob(blobRoot, finalTarget.hash))
          ) {
            missingTargetBlob = true;
            break;
          }
        }
        if (missingTargetBlob) {
          skippedMissingBlobCount += component.rootUnits.length;
          continue;
        }

        const virtualDisk = new Map<string, VirtualDiskEntry>();
        for (const [pathKey, disk] of realDisk) {
          if (disk.kind === "missing") {
            virtualDisk.set(pathKey, { existed: false, hash: null, isOther: false });
          } else if (disk.kind === "file") {
            virtualDisk.set(pathKey, { existed: true, hash: disk.hash, isOther: false });
          } else {
            virtualDisk.set(pathKey, { existed: true, hash: null, isOther: true });
          }
        }

        const diskConflictsByPath = new Map<
          string,
          { displayPath: string; reason: TurnCheckpointConflictReason }
        >();
        for (const [pathKey, finalTarget] of finalTargetByPath) {
          if (dirtySet.has(pathKey)) {
            diskConflictsByPath.set(pathKey, {
              displayPath: finalTarget.displayPath,
              reason: "unsaved",
            });
          }
        }

        const hasCascade = component.cascadeCheckpoints.length > 0;
        let allAlready = !hasCascade && diskConflictsByPath.size === 0;

        for (const step of component.steps) {
          for (const row of step.rows) {
            const expectedExisted =
              request.direction === "revert" ? row.afterExisted : row.beforeExisted;
            const expectedHash =
              request.direction === "revert" ? row.afterHash : row.beforeHash;
            const targetExisted =
              request.direction === "revert" ? row.beforeExisted : row.afterExisted;
            const targetHash =
              request.direction === "revert" ? row.beforeHash : row.afterHash;

            const cur = virtualDisk.get(row.pathKey)!;
            if (row.skipReason === "too_large") {
              allAlready = false;
              if (!diskConflictsByPath.has(row.pathKey)) {
                diskConflictsByPath.set(row.pathKey, {
                  displayPath: row.displayPath,
                  reason: "modified",
                });
              }
              virtualDisk.set(row.pathKey, {
                existed: targetExisted,
                hash: targetHash,
                isOther: false,
              });
              continue;
            }

            const matchesTarget =
              !cur.isOther &&
              ((!targetExisted && !cur.existed) ||
                (targetExisted && cur.existed && cur.hash === targetHash));
            const matchesExpected =
              !cur.isOther &&
              ((!expectedExisted && !cur.existed) ||
                (expectedExisted && cur.existed && cur.hash === expectedHash));

            if (!hasCascade) {
              if (dirtySet.has(row.pathKey)) {
                allAlready = false;
              } else if (matchesTarget) {
                // Already matches target state; no disk write needed.
              } else if (matchesExpected) {
                allAlready = false;
              } else {
                allAlready = false;
                const reason: TurnCheckpointConflictReason =
                  expectedExisted && !cur.existed
                    ? "deleted"
                    : !expectedExisted && cur.existed
                      ? "created"
                      : "modified";
                if (!diskConflictsByPath.has(row.pathKey)) {
                  diskConflictsByPath.set(row.pathKey, {
                    displayPath: row.displayPath,
                    reason,
                  });
                }
              }
            } else {
              allAlready = false;
              if (!matchesExpected && !diskConflictsByPath.has(row.pathKey)) {
                const reason: TurnCheckpointConflictReason =
                  expectedExisted && !cur.existed
                    ? "deleted"
                    : !expectedExisted && cur.existed
                      ? "created"
                      : "modified";
                diskConflictsByPath.set(row.pathKey, {
                  displayPath: row.displayPath,
                  reason,
                });
              }
            }

            virtualDisk.set(row.pathKey, {
              existed: targetExisted,
              hash: targetHash,
              isOther: false,
            });
          }
        }

        const kind: PlannedComponent["kind"] =
          diskConflictsByPath.size > 0
            ? "conflict"
            : hasCascade
              ? "cascade"
              : allAlready
                ? "already"
                : "clean";

        plannedComponents.push({
          component,
          kind,
          realDisk,
          finalTargetByPath,
          diskConflictsByPath,
        });
      }

      const nonCleanComponents = plannedComponents.filter(
        (p) => p.kind === "cascade" || p.kind === "conflict",
      );
      const diskConflictComponents = plannedComponents.filter(
        (p) => p.kind === "conflict",
      );
      const cleanCount = plannedComponents
        .filter((p) => p.kind === "clean" || p.kind === "already")
        .reduce((sum, p) => sum + p.component.rootUnits.length, 0);

      const { conflicts, cascadeTurnCount: pendingCascadeTurnCount } =
        buildConflictsForComponents({
          components: nonCleanComponents,
          direction: request.direction,
          workspacePath,
        });

      const shouldAbort =
        (request.conflictPolicy === "abort" && nonCleanComponents.length > 0) ||
        (request.conflictPolicy === "cascade" && diskConflictComponents.length > 0);

      if (shouldAbort) {
        return {
          changedAnchorIds: [] as string[],
          result: {
            ok: false,
            abortedForConflicts: true,
            appliedCount: 0,
            skippedAlreadyCount: 0,
            skippedTooLargeCount,
            skippedMissingBlobCount,
            skippedConflictCount: conflicts.length,
            trashedCount: 0,
            cleanCount,
            ...(pendingCascadeTurnCount > 0
              ? { cascadeTurnCount: pendingCascadeTurnCount }
              : {}),
            conflicts,
            checkpoint: getTurnCheckpointSummary(
              db,
              blobRoot,
              request.sessionId,
              request.turnAnchorMessageId,
              workspacePath,
            ),
            affectedPaths: [],
          } satisfies TurnCheckpointApplyResult,
        };
      }

      const now = Date.now();
      const appliedLogical = new Set<string>();
      const alreadyLogical = new Set<string>();
      const affectedPaths = new Set<string>();
      const changedAnchors = new Set<string>();
      const appliedCascadeAnchors = new Set<string>();
      let trashedCount = 0;

      for (const planned of plannedComponents) {
        if (
          request.conflictPolicy === "skip" &&
          (planned.kind === "cascade" || planned.kind === "conflict")
        ) {
          continue;
        }

        const { component, realDisk, finalTargetByPath, diskConflictsByPath } = planned;

        // Apply deletions before creations/writes to avoid path collisions across moves.
        const finalTargets = [...finalTargetByPath.values()].sort((a, b) =>
          a.existed === b.existed ? 0 : a.existed ? 1 : -1,
        );

        let abortedMissingBlob = false;
        for (const finalTarget of finalTargets) {
          const resolved = resolveToolPath(finalTarget.displayPath, {
            workspacePath,
            allowOutsideWorkspace: fullPermissionsEnabled,
          });
          if (!resolved.ok) {
            const updatedCheckpoints: TurnCheckpointSummary[] = [];
            for (const anchorId of changedAnchors) {
              const summary = getTurnCheckpointSummary(
                db,
                blobRoot,
                request.sessionId,
                anchorId,
                workspacePath,
              );
              if (summary) updatedCheckpoints.push(summary);
            }
            return {
              changedAnchorIds: [...changedAnchors],
              result: {
                ok: false,
                appliedCount: appliedLogical.size,
                skippedAlreadyCount: alreadyLogical.size,
                skippedTooLargeCount,
                skippedMissingBlobCount,
                skippedConflictCount:
                  request.conflictPolicy === "skip" ? conflicts.length : 0,
                trashedCount,
                ...(appliedCascadeAnchors.size > 0
                  ? { cascadeTurnCount: appliedCascadeAnchors.size }
                  : {}),
                conflicts,
                checkpoint: getTurnCheckpointSummary(
                  db,
                  blobRoot,
                  request.sessionId,
                  request.turnAnchorMessageId,
                  workspacePath,
                ),
                ...(updatedCheckpoints.length > 0 ? { updatedCheckpoints } : {}),
                affectedPaths: [...affectedPaths],
                error: resolved.reason,
              } satisfies TurnCheckpointApplyResult,
            };
          }

          const disk = realDisk.get(finalTarget.pathKey)!;
          const diskMatchesFinal =
            (!finalTarget.existed && disk.kind === "missing") ||
            (finalTarget.existed && disk.kind === "file" && disk.hash === finalTarget.hash);
          const needsDiskWrite = !diskMatchesFinal || dirtySet.has(finalTarget.pathKey);

          if (needsDiskWrite) {
            let removedViaTrash = false;
            if (
              diskConflictsByPath.has(finalTarget.pathKey) &&
              disk.kind !== "missing" &&
              trashItem
            ) {
              await trashItem(finalTarget.displayPath);
              removedViaTrash = true;
              trashedCount += 1;
            }

            if (finalTarget.existed) {
              const buf = await readCheckpointBlob(blobRoot, finalTarget.hash);
              if (!buf) {
                skippedMissingBlobCount += component.rootUnits.length;
                abortedMissingBlob = true;
                break;
              }
              await mkdir(dirname(finalTarget.displayPath), { recursive: true });
              await writeFile(finalTarget.displayPath, buf);
              if (process.platform !== "win32" && typeof finalTarget.mode === "number") {
                await chmod(finalTarget.displayPath, finalTarget.mode & 0o777).catch(
                  () => {},
                );
              }
            } else if (!removedViaTrash) {
              await rm(finalTarget.displayPath, { force: true });
            }
            affectedPaths.add(finalTarget.displayPath);
          }

          if (
            request.direction === "revert" &&
            !finalTarget.existed &&
            finalTarget.createdDirs.length > 0
          ) {
            const uniqueDirs = [...new Set(finalTarget.createdDirs)].sort(
              (a, b) => b.length - a.length,
            );
            for (const dir of uniqueDirs) {
              await rmdir(dir).catch(() => {});
            }
          }
        }

        if (abortedMissingBlob) continue;

        for (const step of component.steps) {
          for (const row of step.rows) {
            updateTurnCheckpointFileStatus(
              db,
              step.checkpoint.id,
              row.pathKey,
              targetStatus,
              now,
            );
          }
          changedAnchors.add(step.checkpoint.turnAnchorMessageId);
          if (step.checkpoint.id !== targetStored.checkpoint.id) {
            appliedCascadeAnchors.add(step.checkpoint.turnAnchorMessageId);
          }
        }

        for (const unit of component.rootUnits) {
          if (planned.kind === "already") {
            alreadyLogical.add(unit.logicalKey);
          } else {
            appliedLogical.add(unit.logicalKey);
          }
        }
      }

      const updatedCheckpoints: TurnCheckpointSummary[] = [];
      for (const anchorId of changedAnchors) {
        const summary = getTurnCheckpointSummary(
          db,
          blobRoot,
          request.sessionId,
          anchorId,
          workspacePath,
        );
        if (summary) updatedCheckpoints.push(summary);
      }

      const updated =
        updatedCheckpoints.find(
          (cp) => cp.turnAnchorMessageId === request.turnAnchorMessageId,
        ) ??
        getTurnCheckpointSummary(
          db,
          blobRoot,
          request.sessionId,
          request.turnAnchorMessageId,
          workspacePath,
        );

      return {
        changedAnchorIds: [...changedAnchors],
        result: {
          ok: true,
          appliedCount: appliedLogical.size,
          skippedAlreadyCount: alreadyLogical.size,
          skippedTooLargeCount,
          skippedMissingBlobCount,
          skippedConflictCount:
            request.conflictPolicy === "skip" ? conflicts.length : 0,
          trashedCount,
          ...(appliedCascadeAnchors.size > 0
            ? { cascadeTurnCount: appliedCascadeAnchors.size }
            : {}),
          conflicts: request.conflictPolicy === "skip" ? conflicts : [],
          checkpoint: updated,
          ...(updatedCheckpoints.length > 0 ? { updatedCheckpoints } : {}),
          affectedPaths: [...affectedPaths],
        } satisfies TurnCheckpointApplyResult,
      };
    },
  );

  for (const anchorId of changedAnchorIds) {
    onChanged?.({
      sessionId: request.sessionId,
      turnAnchorMessageId: anchorId,
    });
  }
  return result;
}
