import { randomUUID } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { SessionDatabase } from "../session/db/openDb.js";
import type { TurnCheckpointPort } from "../tools/turnCheckpointPort.js";
import type {
  TurnCheckpointFileAction,
  TurnCheckpointSkipReason,
} from "../shared/turnCheckpoints.js";
import {
  MAX_CHECKPOINT_SNAPSHOT_BYTES,
  hasCheckpointBlob,
  isBinaryBuffer,
  readCheckpointBlob,
  sha256Hex,
  writeCheckpointBlob,
} from "./blobStore.js";
import {
  computeBufferDiffStats,
  deleteTurnCheckpoint,
  deleteTurnCheckpointFile,
  getStoredTurnCheckpoint,
  normalizeCheckpointPathKey,
  pairMovedRows,
  updateTurnCheckpointFileStats,
  upsertTurnCheckpoint,
  upsertTurnCheckpointFile,
  type StoredTurnCheckpointFileRow,
} from "./repository.js";

type StagedBefore = {
  pathKey: string;
  displayPath: string;
  beforeExisted: boolean;
  beforeHash: string | null;
  beforeMode: number | null;
  createdDirs: string[];
  skipReason: TurnCheckpointSkipReason | null;
};

function isEnoent(err: unknown): boolean {
  return (
    err !== null &&
    typeof err === "object" &&
    "code" in err &&
    String((err as { code: unknown }).code) === "ENOENT"
  );
}

async function findMissingAncestorDirs(absoluteFilePath: string): Promise<string[]> {
  const missing: string[] = [];
  let cursor = dirname(resolve(absoluteFilePath));
  for (;;) {
    try {
      await lstat(cursor);
      break;
    } catch (err) {
      if (!isEnoent(err)) break;
      missing.push(cursor);
      const parent = dirname(cursor);
      if (parent === cursor) break;
      cursor = parent;
    }
  }
  return missing;
}

function deriveAction(
  beforeExisted: boolean,
  afterExisted: boolean,
  movedFromKey: string | null,
): TurnCheckpointFileAction {
  if (afterExisted && movedFromKey) return "moved";
  if (!beforeExisted && afterExisted) return "added";
  if (beforeExisted && !afterExisted) return "deleted";
  return "edited";
}

function sessionRowExists(db: SessionDatabase, sessionId: string): boolean {
  const row = db
    .prepare(`SELECT 1 AS ok FROM sessions WHERE id = ?`)
    .get(sessionId) as { ok: number } | undefined;
  return row?.ok === 1;
}

export type CreateTurnCheckpointRecorderInput = {
  db: SessionDatabase;
  blobRoot: string;
  sessionId: string;
  anchorMessageId?: string | null;
  onChanged?: (event: { sessionId: string; turnAnchorMessageId: string }) => void;
};

export function createTurnCheckpointRecorder(
  input: CreateTurnCheckpointRecorderInput,
): TurnCheckpointPort {
  const { db, blobRoot, sessionId, onChanged } = input;
  let anchorMessageId: string | null = input.anchorMessageId?.trim() || null;
  let checkpointId: string = randomUUID();
  let createdAt = Date.now();
  let ranShell = false;
  let hydrated = false;
  let persistedHeader = false;
  let nextSeq = 1;
  let dirty = false;

  const staged = new Map<string, StagedBefore>();
  const files = new Map<string, StoredTurnCheckpointFileRow>();
  const moveOriginHistory = new Map<string, { key: string; display: string }>();
  let queue: Promise<void> = Promise.resolve();

  function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = queue.then(fn, fn);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function hydrateIfNeeded(): void {
    if (hydrated || !anchorMessageId) return;
    hydrated = true;
    const existing = getStoredTurnCheckpoint(db, sessionId, anchorMessageId);
    if (!existing) return;
    checkpointId = existing.checkpoint.id;
    createdAt = existing.checkpoint.createdAt;
    ranShell = ranShell || existing.checkpoint.ranShell;
    persistedHeader = true;
    for (const row of existing.files) {
      if (!files.has(row.pathKey)) {
        files.set(row.pathKey, row);
      }
      if (row.seq >= nextSeq) nextSeq = row.seq + 1;
    }
    for (const row of files.values()) {
      row.checkpointId = checkpointId;
    }
  }

  function ensureHeaderPersisted(now: number): boolean {
    if (!anchorMessageId || files.size === 0) return false;
    hydrateIfNeeded();
    if (!sessionRowExists(db, sessionId)) return false;
    upsertTurnCheckpoint(db, {
      id: checkpointId,
      sessionId,
      turnAnchorMessageId: anchorMessageId,
      ranShell,
      createdAt,
      updatedAt: now,
    });
    persistedHeader = true;
    return true;
  }

  function flushBufferedRows(): void {
    if (!anchorMessageId || files.size === 0) return;
    const now = Date.now();
    if (!ensureHeaderPersisted(now)) return;
    for (const row of files.values()) {
      row.checkpointId = checkpointId;
      upsertTurnCheckpointFile(db, row);
    }
  }

  return {
    captureBefore(absolutePath, opts) {
      return enqueue(async () => {
        hydrateIfNeeded();
        const abs = resolve(absolutePath);
        const pathKey = normalizeCheckpointPathKey(abs);
        if (files.has(pathKey) || staged.has(pathKey)) return;

        let beforeExisted = false;
        let beforeHash: string | null = null;
        let beforeMode: number | null = null;
        let createdDirs: string[] = [];
        let skipReason: TurnCheckpointSkipReason | null = null;

        try {
          const st = await lstat(abs);
          if (st.isFile()) {
            beforeExisted = true;
            beforeMode = st.mode;
            if (st.size > MAX_CHECKPOINT_SNAPSHOT_BYTES) {
              skipReason = "too_large";
            } else {
              const raw = await readFile(abs);
              if (raw.byteLength > MAX_CHECKPOINT_SNAPSHOT_BYTES) {
                skipReason = "too_large";
              } else {
                beforeHash = await writeCheckpointBlob(blobRoot, raw);
              }
            }
          } else {
            return;
          }
        } catch (err) {
          if (!isEnoent(err)) return;
          beforeExisted = false;
          if (opts?.trackMissingParentDirs) {
            createdDirs = await findMissingAncestorDirs(abs);
          }
        }

        staged.set(pathKey, {
          pathKey,
          displayPath: abs,
          beforeExisted,
          beforeHash,
          beforeMode,
          createdDirs,
          skipReason,
        });
      });
    },

    recordAfter(absolutePath, opts) {
      return enqueue(async () => {
        hydrateIfNeeded();
        const abs = resolve(absolutePath);
        const pathKey = normalizeCheckpointPathKey(abs);
        const existing = files.get(pathKey);
        const initial = existing ?? staged.get(pathKey);
        staged.delete(pathKey);
        if (!initial) return;

        let afterExisted = opts.existed;
        let afterHash: string | null = null;
        let afterMode: number | null = null;
        let skipReason: TurnCheckpointSkipReason | null = initial.skipReason;
        let binary = existing?.binary ?? false;

        if (afterExisted) {
          let buf: Buffer | null = opts.content ?? null;
          if (!buf) {
            try {
              const st = await lstat(abs);
              if (!st.isFile()) {
                afterExisted = false;
              } else {
                afterMode = st.mode;
                if (st.size > MAX_CHECKPOINT_SNAPSHOT_BYTES) {
                  skipReason = "too_large";
                } else {
                  buf = await readFile(abs);
                }
              }
            } catch (err) {
              if (isEnoent(err)) afterExisted = false;
              else return;
            }
          } else {
            const st = await lstat(abs).catch(() => null);
            afterMode = st?.isFile() ? st.mode : existing?.afterMode ?? null;
          }

          if (buf) {
            if (buf.byteLength > MAX_CHECKPOINT_SNAPSHOT_BYTES) {
              skipReason = "too_large";
              afterHash = null;
            } else {
              afterHash = sha256Hex(buf);
              await writeCheckpointBlob(blobRoot, buf, afterHash);
              binary = binary || isBinaryBuffer(buf);
            }
          }
        }

        let movedFromKey = existing?.movedFromKey ?? null;
        let movedFromDisplay = existing?.movedFromDisplay ?? null;
        if (afterExisted && opts.movedFrom) {
          const srcAbs = resolve(opts.movedFrom);
          const srcKey = normalizeCheckpointPathKey(srcAbs);
          const chained = moveOriginHistory.get(srcKey) ?? files.get(srcKey);
          if (chained && "key" in chained) {
            movedFromKey = chained.key;
            movedFromDisplay = chained.display;
          } else if (chained && chained.movedFromKey && chained.movedFromDisplay) {
            movedFromKey = chained.movedFromKey;
            movedFromDisplay = chained.movedFromDisplay;
          } else {
            movedFromKey = srcKey;
            movedFromDisplay = srcAbs;
          }
          if (movedFromKey === pathKey) {
            movedFromKey = null;
            movedFromDisplay = null;
          } else {
            moveOriginHistory.set(pathKey, {
              key: movedFromKey,
              display: movedFromDisplay,
            });
          }
        } else if (!afterExisted) {
          movedFromKey = null;
          movedFromDisplay = null;
        }

        const isNetNoOp =
          !skipReason &&
          initial.beforeExisted === afterExisted &&
          initial.beforeHash === afterHash;

        const now = Date.now();
        if (isNetNoOp) {
          files.delete(pathKey);
          dirty = true;
          if (persistedHeader) {
            deleteTurnCheckpointFile(db, checkpointId, pathKey);
            if (files.size === 0) {
              deleteTurnCheckpoint(db, checkpointId);
              persistedHeader = false;
            }
          }
          return;
        }

        const row: StoredTurnCheckpointFileRow = {
          checkpointId,
          pathKey,
          displayPath: abs,
          movedFromKey,
          movedFromDisplay,
          action: deriveAction(initial.beforeExisted, afterExisted, movedFromKey),
          beforeExisted: initial.beforeExisted,
          beforeHash: skipReason ? null : initial.beforeHash,
          beforeMode: initial.beforeMode,
          afterExisted,
          afterHash: skipReason ? null : afterHash,
          afterMode,
          createdDirs: initial.createdDirs,
          insertions: existing?.insertions ?? 0,
          deletions: existing?.deletions ?? 0,
          binary,
          status: "active",
          notifiedStatus: existing?.notifiedStatus ?? "active",
          skipReason,
          seq: existing ? existing.seq : nextSeq++,
        };

        files.set(pathKey, row);
        dirty = true;
        if (ensureHeaderPersisted(now)) {
          upsertTurnCheckpointFile(db, row);
        }
      });
    },

    markShellRan() {
      ranShell = true;
      if (persistedHeader && anchorMessageId && files.size > 0 && sessionRowExists(db, sessionId)) {
        upsertTurnCheckpoint(db, {
          id: checkpointId,
          sessionId,
          turnAnchorMessageId: anchorMessageId,
          ranShell: true,
          createdAt,
          updatedAt: Date.now(),
        });
      }
    },

    setAnchorMessageId(messageId: string) {
      const trimmed = messageId.trim();
      if (!trimmed || anchorMessageId) return;
      anchorMessageId = trimmed;
      hydrateIfNeeded();
      flushBufferedRows();
    },

    finalize() {
      return enqueue(async () => {
        staged.clear();
        if (!anchorMessageId || files.size === 0) {
          if (dirty && anchorMessageId) {
            dirty = false;
            onChanged?.({ sessionId, turnAnchorMessageId: anchorMessageId });
          }
          return false;
        }
        flushBufferedRows();
        if (!persistedHeader) return false;

        const allRows = [...files.values()];
        const afterBuffers = new Map<string, Buffer>();
        for (const row of allRows) {
          if (row.skipReason || !row.afterExisted || !row.afterHash) continue;
          if (hasCheckpointBlob(blobRoot, row.afterHash)) continue;
          try {
            const st = await lstat(row.displayPath);
            if (!st.isFile() || st.size > MAX_CHECKPOINT_SNAPSHOT_BYTES) continue;
            const raw = await readFile(row.displayPath);
            if (raw.byteLength > MAX_CHECKPOINT_SNAPSHOT_BYTES) continue;
            if (sha256Hex(raw) === row.afterHash) {
              await writeCheckpointBlob(blobRoot, raw, row.afterHash);
              afterBuffers.set(row.pathKey, raw);
            }
          } catch {
          }
        }

        const { destToSource, absorbedSourceKeys } = pairMovedRows(allRows);
        for (const row of allRows) {
          if (absorbedSourceKeys.has(row.pathKey) || row.skipReason) continue;
          const source = destToSource.get(row.pathKey);
          const beforeHash = source ? source.beforeHash : row.beforeHash;
          const beforeExisted = source ? source.beforeExisted : row.beforeExisted;
          const beforeBuf = beforeExisted
            ? await readCheckpointBlob(blobRoot, beforeHash)
            : null;
          const afterBuf = row.afterExisted
            ? (afterBuffers.get(row.pathKey) ??
              (await readCheckpointBlob(blobRoot, row.afterHash)))
            : null;
          if ((beforeExisted && !beforeBuf) || (row.afterExisted && !afterBuf)) {
            row.insertions = 0;
            row.deletions = 0;
            updateTurnCheckpointFileStats(db, checkpointId, row.pathKey, {
              insertions: 0,
              deletions: 0,
              binary: row.binary,
            });
            continue;
          }
          const stats = computeBufferDiffStats(beforeBuf, afterBuf);
          row.insertions = stats.insertions;
          row.deletions = stats.deletions;
          row.binary = stats.binary;
          updateTurnCheckpointFileStats(db, checkpointId, row.pathKey, stats);
        }

        dirty = false;
        onChanged?.({ sessionId, turnAnchorMessageId: anchorMessageId });
        return true;
      });
    },
  };
}
