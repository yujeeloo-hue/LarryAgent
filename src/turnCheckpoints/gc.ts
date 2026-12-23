import { existsSync } from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { SessionDatabase } from "../session/db/openDb.js";
import { listReferencedBlobHashes } from "./repository.js";

export const DEFAULT_CHECKPOINT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const DEFAULT_CHECKPOINT_MAX_BYTES = 500 * 1024 * 1024;
const STALE_TMP_MS = 10 * 60 * 1000;

export type TurnCheckpointGcResult = {
  prunedCheckpoints: number;
  removedBlobs: number;
  remainingBytes: number;
};

async function sweepOrphanBlobs(
  blobRoot: string,
  referenced: ReadonlySet<string>,
  now: number,
): Promise<{ removedBlobs: number; remainingBytes: number }> {
  if (!existsSync(blobRoot)) {
    return { removedBlobs: 0, remainingBytes: 0 };
  }
  const entries = await readdir(blobRoot, { withFileTypes: true });
  let removedBlobs = 0;
  let remainingBytes = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const full = join(blobRoot, entry.name);
    if (entry.name.endsWith(".tmp")) {
      const st = await stat(full).catch(() => null);
      if (st && now - st.mtimeMs > STALE_TMP_MS) {
        await rm(full, { force: true }).catch(() => {});
        removedBlobs += 1;
      }
      continue;
    }
    if (!entry.name.endsWith(".gz")) continue;
    const hash = entry.name.slice(0, -3);
    if (!referenced.has(hash)) {
      await rm(full, { force: true }).catch(() => {});
      removedBlobs += 1;
      continue;
    }
    const st = await stat(full).catch(() => null);
    if (st) remainingBytes += st.size;
  }
  return { removedBlobs, remainingBytes };
}

export async function runTurnCheckpointGc(input: {
  db: SessionDatabase;
  blobRoot: string;
  now?: number;
  retentionMs?: number;
  maxBytes?: number;
}): Promise<TurnCheckpointGcResult> {
  const {
    db,
    blobRoot,
    now = Date.now(),
    retentionMs = DEFAULT_CHECKPOINT_RETENTION_MS,
    maxBytes = DEFAULT_CHECKPOINT_MAX_BYTES,
  } = input;

  let prunedCheckpoints = 0;
  const cutoff = now - retentionMs;
  const expired = db
    .prepare(`DELETE FROM turn_checkpoints WHERE updated_at < ?`)
    .run(cutoff);
  prunedCheckpoints += Number(expired.changes) || 0;

  let sweep = await sweepOrphanBlobs(blobRoot, listReferencedBlobHashes(db), now);
  let removedBlobs = sweep.removedBlobs;

  if (sweep.remainingBytes > maxBytes) {
    const oldest = db
      .prepare(`SELECT id FROM turn_checkpoints ORDER BY updated_at ASC`)
      .all() as Array<{ id: string }>;
    const delStmt = db.prepare(`DELETE FROM turn_checkpoints WHERE id = ?`);
    const batchSize = 5;
    for (let i = 0; i < oldest.length && sweep.remainingBytes > maxBytes; i += batchSize) {
      const slice = oldest.slice(i, i + batchSize);
      for (const row of slice) {
        const res = delStmt.run(row.id);
        prunedCheckpoints += Number(res.changes) || 0;
      }
      sweep = await sweepOrphanBlobs(blobRoot, listReferencedBlobHashes(db), now);
      removedBlobs += sweep.removedBlobs;
    }
  }

  return {
    prunedCheckpoints,
    removedBlobs,
    remainingBytes: sweep.remainingBytes,
  };
}
