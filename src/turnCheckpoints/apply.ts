import { chmod, lstat, mkdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { SessionDatabase } from "../session/db/openDb.js";
import type {
  TurnCheckpointApplyRequest,
  TurnCheckpointApplyResult,
  TurnCheckpointConflict,
  TurnCheckpointConflictReason,
  TurnCheckpointFileStatus,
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
  getStoredTurnCheckpoint,
  getTurnCheckpointSummary,
  normalizeCheckpointPathKey,
  pairMovedRows,
  toRelativeDisplayPath,
  updateTurnCheckpointFileStatus,
  type StoredTurnCheckpointFileRow,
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

function emptyResult(
  error?: string,
): TurnCheckpointApplyResult {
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

type PlannedRow = {
  row: StoredTurnCheckpointFileRow;
  targetExisted: boolean;
  targetHash: string | null;
  targetMode: number | null;
  disk: DiskState;
  state: "apply" | "already" | "conflict";
  conflictReason?: TurnCheckpointConflictReason;
};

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
  const stored = getStoredTurnCheckpoint(
    db,
    request.sessionId,
    request.turnAnchorMessageId,
  );
  if (!stored || stored.files.length === 0) {
    return emptyResult("Checkpoint not found.");
  }

  const targetStatus: TurnCheckpointFileStatus =
    request.direction === "revert" ? "reverted" : "active";
  const allRows = stored.files;
  const candidates = expandCompanionKeys(allRows, request.pathKeys);

  for (const row of candidates) {
    try {
      assertPath?.(row.displayPath);
    } catch (err) {
      return emptyResult(err instanceof Error ? err.message : String(err));
    }
    const resolved = resolveToolPath(row.displayPath, {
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
  const { destToSource, absorbedSourceKeys } = pairMovedRows(allRows);

  const lockPaths = candidates.map((row) => row.displayPath);
  const result = await withSortedWriteLocks(lockPaths, async () => {
    let skippedTooLargeCount = 0;
    let skippedMissingBlobCount = 0;
    const plans = new Map<string, PlannedRow>();

    for (const row of candidates) {
      if (row.status === targetStatus) continue;
      if (row.skipReason === "too_large") {
        if (!absorbedSourceKeys.has(row.pathKey)) skippedTooLargeCount += 1;
        continue;
      }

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

      const disk = await inspectDiskFile(row.displayPath);

      if (
        request.direction === "revert" &&
        expectedExisted &&
        expectedHash &&
        !hasCheckpointBlob(blobRoot, expectedHash) &&
        disk.kind === "file" &&
        disk.hash === expectedHash &&
        disk.buffer
      ) {
        await writeCheckpointBlob(blobRoot, disk.buffer, expectedHash);
      }

      if (targetExisted && (!targetHash || !hasCheckpointBlob(blobRoot, targetHash))) {
        if (!absorbedSourceKeys.has(row.pathKey)) skippedMissingBlobCount += 1;
        continue;
      }

      const matchesTarget =
        (!targetExisted && disk.kind === "missing") ||
        (targetExisted && disk.kind === "file" && disk.hash === targetHash);
      const matchesExpected =
        (!expectedExisted && disk.kind === "missing") ||
        (expectedExisted && disk.kind === "file" && disk.hash === expectedHash);

      if (dirtySet.has(row.pathKey)) {
        plans.set(row.pathKey, {
          row,
          targetExisted,
          targetHash,
          targetMode,
          disk,
          state: "conflict",
          conflictReason: "unsaved",
        });
      } else if (matchesTarget) {
        plans.set(row.pathKey, {
          row,
          targetExisted,
          targetHash,
          targetMode,
          disk,
          state: "already",
        });
      } else if (matchesExpected) {
        plans.set(row.pathKey, {
          row,
          targetExisted,
          targetHash,
          targetMode,
          disk,
          state: "apply",
        });
      } else {
        const reason: TurnCheckpointConflictReason =
          expectedExisted && disk.kind === "missing"
            ? "deleted"
            : !expectedExisted && disk.kind !== "missing"
              ? "created"
              : "modified";
        plans.set(row.pathKey, {
          row,
          targetExisted,
          targetHash,
          targetMode,
          disk,
          state: "conflict",
          conflictReason: reason,
        });
      }
    }

    // Build user-facing conflict list (deduplicating absorbed move source into dest).
    const conflictByKey = new Map<string, TurnCheckpointConflict>();
    const moveSkipKeys = new Set<string>();
    for (const [destKey, source] of destToSource) {
      const destPlan = plans.get(destKey);
      const srcPlan = plans.get(source.pathKey);
      const bad =
        destPlan?.state === "conflict"
          ? destPlan
          : srcPlan?.state === "conflict"
            ? srcPlan
            : null;
      if (bad) {
        moveSkipKeys.add(destKey);
        moveSkipKeys.add(source.pathKey);
        const destRow = destPlan?.row ?? allRows.find((r) => r.pathKey === destKey)!;
        conflictByKey.set(destKey, {
          pathKey: destRow.pathKey,
          displayPath: destRow.displayPath,
          relativePath: toRelativeDisplayPath(destRow.displayPath, workspacePath),
          reason: bad.conflictReason ?? "modified",
        });
      }
    }
    for (const plan of plans.values()) {
      if (plan.state !== "conflict") continue;
      if (absorbedSourceKeys.has(plan.row.pathKey)) continue;
      if (!conflictByKey.has(plan.row.pathKey)) {
        conflictByKey.set(plan.row.pathKey, {
          pathKey: plan.row.pathKey,
          displayPath: plan.row.displayPath,
          relativePath: toRelativeDisplayPath(plan.row.displayPath, workspacePath),
          reason: plan.conflictReason ?? "modified",
        });
      }
    }

    const conflicts = [...conflictByKey.values()];
    if (conflicts.length > 0 && request.conflictPolicy === "abort") {
      return {
        ok: false,
        abortedForConflicts: true,
        appliedCount: 0,
        skippedAlreadyCount: 0,
        skippedTooLargeCount,
        skippedMissingBlobCount,
        skippedConflictCount: conflicts.length,
        trashedCount: 0,
        conflicts,
        checkpoint: getTurnCheckpointSummary(
          db,
          blobRoot,
          request.sessionId,
          request.turnAnchorMessageId,
          workspacePath,
        ),
        affectedPaths: [],
      } satisfies TurnCheckpointApplyResult;
    }

    const now = Date.now();
    const appliedLogical = new Set<string>();
    const alreadyLogical = new Set<string>();
    const affectedPaths = new Set<string>();
    let trashedCount = 0;

    const logicalKeyFor = (pathKey: string): string => {
      if (!absorbedSourceKeys.has(pathKey)) return pathKey;
      for (const [destKey, source] of destToSource) {
        if (source.pathKey === pathKey) return destKey;
      }
      return pathKey;
    };

    for (const plan of plans.values()) {
      const { row } = plan;
      if (
        request.conflictPolicy === "skip" &&
        (plan.state === "conflict" || moveSkipKeys.has(row.pathKey))
      ) {
        continue;
      }
      if (plan.state === "already") {
        updateTurnCheckpointFileStatus(
          db,
          stored.checkpoint.id,
          row.pathKey,
          targetStatus,
          now,
        );
        alreadyLogical.add(logicalKeyFor(row.pathKey));
        continue;
      }

      const resolved = resolveToolPath(row.displayPath, {
        workspacePath,
        allowOutsideWorkspace: fullPermissionsEnabled,
      });
      if (!resolved.ok) {
        return {
          ok: false,
          appliedCount: appliedLogical.size,
          skippedAlreadyCount: alreadyLogical.size,
          skippedTooLargeCount,
          skippedMissingBlobCount,
          skippedConflictCount:
            request.conflictPolicy === "skip" ? conflicts.length : 0,
          trashedCount,
          conflicts,
          checkpoint: getTurnCheckpointSummary(
            db,
            blobRoot,
            request.sessionId,
            request.turnAnchorMessageId,
            workspacePath,
          ),
          affectedPaths: [...affectedPaths],
          error: resolved.reason,
        } satisfies TurnCheckpointApplyResult;
      }

      let removedViaTrash = false;
      if (plan.state === "conflict" && plan.disk.kind !== "missing" && trashItem) {
        await trashItem(row.displayPath);
        removedViaTrash = true;
        trashedCount += 1;
      }

      if (plan.targetExisted) {
        const buf = await readCheckpointBlob(blobRoot, plan.targetHash);
        if (!buf) {
          if (!absorbedSourceKeys.has(row.pathKey)) skippedMissingBlobCount += 1;
          continue;
        }
        await mkdir(dirname(row.displayPath), { recursive: true });
        await writeFile(row.displayPath, buf);
        if (process.platform !== "win32" && typeof plan.targetMode === "number") {
          await chmod(row.displayPath, plan.targetMode & 0o777).catch(() => {});
        }
      } else {
        if (!removedViaTrash) {
          await rm(row.displayPath, { force: true });
        }
        if (request.direction === "revert" && row.createdDirs.length > 0) {
          for (const dir of row.createdDirs) {
            await rmdir(dir).catch(() => {});
          }
        }
      }

      updateTurnCheckpointFileStatus(
        db,
        stored.checkpoint.id,
        row.pathKey,
        targetStatus,
        now,
      );
      appliedLogical.add(logicalKeyFor(row.pathKey));
      affectedPaths.add(row.displayPath);
    }

    const updated = getTurnCheckpointSummary(
      db,
      blobRoot,
      request.sessionId,
      request.turnAnchorMessageId,
      workspacePath,
    );
    return {
      ok: true,
      appliedCount: appliedLogical.size,
      skippedAlreadyCount: alreadyLogical.size,
      skippedTooLargeCount,
      skippedMissingBlobCount,
      skippedConflictCount:
        request.conflictPolicy === "skip" ? conflicts.length : 0,
      trashedCount,
      conflicts: request.conflictPolicy === "skip" ? conflicts : [],
      checkpoint: updated,
      affectedPaths: [...affectedPaths],
    } satisfies TurnCheckpointApplyResult;
  });

  if (result.appliedCount > 0 || result.skippedAlreadyCount > 0) {
    onChanged?.({
      sessionId: request.sessionId,
      turnAnchorMessageId: request.turnAnchorMessageId,
    });
  }
  return result;
}
