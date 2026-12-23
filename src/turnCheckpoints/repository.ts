import { basename, isAbsolute, relative, resolve } from "node:path";
import { diffLines } from "diff";
import type { SessionDatabase } from "../session/db/openDb.js";
import type {
  TurnCheckpointDiffResult,
  TurnCheckpointFileAction,
  TurnCheckpointFileStatus,
  TurnCheckpointFileSummary,
  TurnCheckpointSkipReason,
  TurnCheckpointSummary,
} from "../shared/turnCheckpoints.js";
import {
  hasCheckpointBlob,
  isBinaryBuffer,
  readCheckpointBlob,
} from "./blobStore.js";

const MAX_DIFF_STAT_BYTES = 2 * 1024 * 1024;
const MAX_PREVIEW_CHARS = 500_000;

export type StoredTurnCheckpointRow = {
  id: string;
  sessionId: string;
  turnAnchorMessageId: string;
  ranShell: boolean;
  createdAt: number;
  updatedAt: number;
};

export type StoredTurnCheckpointFileRow = {
  checkpointId: string;
  pathKey: string;
  displayPath: string;
  movedFromKey: string | null;
  movedFromDisplay: string | null;
  action: TurnCheckpointFileAction;
  beforeExisted: boolean;
  beforeHash: string | null;
  beforeMode: number | null;
  afterExisted: boolean;
  afterHash: string | null;
  afterMode: number | null;
  createdDirs: string[];
  insertions: number;
  deletions: number;
  binary: boolean;
  status: TurnCheckpointFileStatus;
  notifiedStatus: TurnCheckpointFileStatus;
  skipReason: TurnCheckpointSkipReason | null;
  seq: number;
};

export type PendingRevertNoticeRow = {
  checkpointId: string;
  pathKey: string;
  displayPath: string;
  movedFromDisplay: string | null;
  status: TurnCheckpointFileStatus;
};

export function normalizeCheckpointPathKey(
  inputPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const abs = resolve(inputPath);
  return platform === "win32" || platform === "darwin"
    ? abs.toLowerCase()
    : abs;
}

export function toRelativeDisplayPath(
  displayPath: string,
  workspacePath?: string,
): string {
  if (!workspacePath || !workspacePath.trim()) {
    return displayPath.replace(/\\/g, "/");
  }
  const root = resolve(workspacePath);
  const abs = resolve(displayPath);
  const rel = relative(root, abs);
  if (!rel || rel === ".." || rel.startsWith("..\\") || rel.startsWith("../") || isAbsolute(rel)) {
    return displayPath.replace(/\\/g, "/");
  }
  return rel.replace(/\\/g, "/");
}

function fileBasename(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) || basename(path) : path;
}

function parseCreatedDirs(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && item.length > 0);
  } catch {
    return [];
  }
}

function mapCheckpointRow(raw: Record<string, unknown>): StoredTurnCheckpointRow {
  return {
    id: String(raw.id),
    sessionId: String(raw.session_id),
    turnAnchorMessageId: String(raw.turn_anchor_message_id),
    ranShell: Number(raw.ran_shell) === 1,
    createdAt: Number(raw.created_at),
    updatedAt: Number(raw.updated_at),
  };
}

function mapFileRow(raw: Record<string, unknown>): StoredTurnCheckpointFileRow {
  const actionRaw = String(raw.action);
  const action: TurnCheckpointFileAction =
    actionRaw === "added" ||
    actionRaw === "edited" ||
    actionRaw === "deleted" ||
    actionRaw === "moved"
      ? actionRaw
      : "edited";
  return {
    checkpointId: String(raw.checkpoint_id),
    pathKey: String(raw.path_key),
    displayPath: String(raw.display_path),
    movedFromKey: typeof raw.moved_from_key === "string" ? raw.moved_from_key : null,
    movedFromDisplay:
      typeof raw.moved_from_display === "string" ? raw.moved_from_display : null,
    action,
    beforeExisted: Number(raw.before_existed) === 1,
    beforeHash: typeof raw.before_hash === "string" ? raw.before_hash : null,
    beforeMode: typeof raw.before_mode === "number" ? raw.before_mode : null,
    afterExisted: Number(raw.after_existed) === 1,
    afterHash: typeof raw.after_hash === "string" ? raw.after_hash : null,
    afterMode: typeof raw.after_mode === "number" ? raw.after_mode : null,
    createdDirs: parseCreatedDirs(
      typeof raw.created_dirs_json === "string" ? raw.created_dirs_json : null,
    ),
    insertions: Number(raw.insertions) || 0,
    deletions: Number(raw.deletions) || 0,
    binary: Number(raw.binary) === 1,
    status: String(raw.status) === "reverted" ? "reverted" : "active",
    notifiedStatus:
      String(raw.notified_status) === "reverted" ? "reverted" : "active",
    skipReason: raw.skip_reason === "too_large" ? "too_large" : null,
    seq: Number(raw.seq) || 0,
  };
}

export function pairMovedRows(rows: readonly StoredTurnCheckpointFileRow[]): {
  destToSource: Map<string, StoredTurnCheckpointFileRow>;
  absorbedSourceKeys: Set<string>;
} {
  const byKey = new Map(rows.map((row) => [row.pathKey, row]));
  const destToSource = new Map<string, StoredTurnCheckpointFileRow>();
  const absorbedSourceKeys = new Set<string>();
  for (const row of rows) {
    if (!row.movedFromKey || row.movedFromKey === row.pathKey) continue;
    const source = byKey.get(row.movedFromKey);
    if (!source || source.afterExisted) continue;
    if (absorbedSourceKeys.has(source.pathKey)) continue;
    destToSource.set(row.pathKey, source);
    absorbedSourceKeys.add(source.pathKey);
  }
  return { destToSource, absorbedSourceKeys };
}

export function upsertTurnCheckpoint(
  db: SessionDatabase,
  row: StoredTurnCheckpointRow,
): void {
  db.prepare(
    `INSERT INTO turn_checkpoints (id, session_id, turn_anchor_message_id, ran_shell, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       ran_shell = excluded.ran_shell,
       updated_at = excluded.updated_at`,
  ).run(
    row.id,
    row.sessionId,
    row.turnAnchorMessageId,
    row.ranShell ? 1 : 0,
    row.createdAt,
    row.updatedAt,
  );
}

export function upsertTurnCheckpointFile(
  db: SessionDatabase,
  row: StoredTurnCheckpointFileRow,
): void {
  db.prepare(
    `INSERT INTO turn_checkpoint_files (
       checkpoint_id, path_key, display_path, moved_from_key, moved_from_display,
       action, before_existed, before_hash, before_mode,
       after_existed, after_hash, after_mode, created_dirs_json,
       insertions, deletions, binary, status, notified_status, skip_reason, seq
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(checkpoint_id, path_key) DO UPDATE SET
       display_path = excluded.display_path,
       moved_from_key = excluded.moved_from_key,
       moved_from_display = excluded.moved_from_display,
       action = excluded.action,
       after_existed = excluded.after_existed,
       after_hash = excluded.after_hash,
       after_mode = excluded.after_mode,
       created_dirs_json = excluded.created_dirs_json,
       insertions = excluded.insertions,
       deletions = excluded.deletions,
       binary = excluded.binary,
       status = excluded.status,
       skip_reason = excluded.skip_reason`,
  ).run(
    row.checkpointId,
    row.pathKey,
    row.displayPath,
    row.movedFromKey,
    row.movedFromDisplay,
    row.action,
    row.beforeExisted ? 1 : 0,
    row.beforeHash,
    row.beforeMode,
    row.afterExisted ? 1 : 0,
    row.afterHash,
    row.afterMode,
    row.createdDirs.length > 0 ? JSON.stringify(row.createdDirs) : null,
    row.insertions,
    row.deletions,
    row.binary ? 1 : 0,
    row.status,
    row.notifiedStatus,
    row.skipReason,
    row.seq,
  );
}

export function deleteTurnCheckpointFile(
  db: SessionDatabase,
  checkpointId: string,
  pathKey: string,
): void {
  db.prepare(
    `DELETE FROM turn_checkpoint_files WHERE checkpoint_id = ? AND path_key = ?`,
  ).run(checkpointId, pathKey);
}

export function deleteTurnCheckpoint(
  db: SessionDatabase,
  checkpointId: string,
): void {
  db.prepare(`DELETE FROM turn_checkpoints WHERE id = ?`).run(checkpointId);
}

export function updateTurnCheckpointFileStatus(
  db: SessionDatabase,
  checkpointId: string,
  pathKey: string,
  status: TurnCheckpointFileStatus,
  updatedAt: number,
): void {
  db.prepare(
    `UPDATE turn_checkpoint_files SET status = ? WHERE checkpoint_id = ? AND path_key = ?`,
  ).run(status, checkpointId, pathKey);
  db.prepare(`UPDATE turn_checkpoints SET updated_at = ? WHERE id = ?`).run(
    updatedAt,
    checkpointId,
  );
}

export function updateTurnCheckpointFileStats(
  db: SessionDatabase,
  checkpointId: string,
  pathKey: string,
  stats: { insertions: number; deletions: number; binary: boolean },
): void {
  db.prepare(
    `UPDATE turn_checkpoint_files SET insertions = ?, deletions = ?, binary = ?
     WHERE checkpoint_id = ? AND path_key = ?`,
  ).run(
    stats.insertions,
    stats.deletions,
    stats.binary ? 1 : 0,
    checkpointId,
    pathKey,
  );
}

export type StoredTurnCheckpoint = {
  checkpoint: StoredTurnCheckpointRow;
  files: StoredTurnCheckpointFileRow[];
};

export function getStoredTurnCheckpoint(
  db: SessionDatabase,
  sessionId: string,
  turnAnchorMessageId: string,
): StoredTurnCheckpoint | null {
  const raw = db
    .prepare(
      `SELECT * FROM turn_checkpoints WHERE session_id = ? AND turn_anchor_message_id = ?`,
    )
    .get(sessionId, turnAnchorMessageId) as Record<string, unknown> | undefined;
  if (!raw) return null;
  const checkpoint = mapCheckpointRow(raw);
  const fileRows = db
    .prepare(
      `SELECT * FROM turn_checkpoint_files WHERE checkpoint_id = ? ORDER BY seq ASC, path_key ASC`,
    )
    .all(checkpoint.id) as Array<Record<string, unknown>>;
  return { checkpoint, files: fileRows.map(mapFileRow) };
}

export function listStoredTurnCheckpointsForSession(
  db: SessionDatabase,
  sessionId: string,
): StoredTurnCheckpoint[] {
  const rows = db
    .prepare(
      `SELECT * FROM turn_checkpoints WHERE session_id = ? ORDER BY created_at ASC, rowid ASC`,
    )
    .all(sessionId) as Array<Record<string, unknown>>;
  if (rows.length === 0) return [];
  const fileStmt = db.prepare(
    `SELECT * FROM turn_checkpoint_files WHERE checkpoint_id = ? ORDER BY seq ASC, path_key ASC`,
  );
  const result: StoredTurnCheckpoint[] = [];
  for (const raw of rows) {
    const checkpoint = mapCheckpointRow(raw);
    const files = (fileStmt.all(checkpoint.id) as Array<Record<string, unknown>>).map(
      mapFileRow,
    );
    if (files.length === 0) continue;
    result.push({ checkpoint, files });
  }
  return result;
}

export function toTurnCheckpointSummary(
  checkpoint: StoredTurnCheckpointRow,
  files: readonly StoredTurnCheckpointFileRow[],
  blobRoot: string,
  workspacePath?: string,
): TurnCheckpointSummary {
  const { destToSource, absorbedSourceKeys } = pairMovedRows(files);
  const projected: TurnCheckpointFileSummary[] = [];

  for (const row of files) {
    if (absorbedSourceKeys.has(row.pathKey)) continue;
    const source = destToSource.get(row.pathKey);
    const companionKeys = source ? [source.pathKey, row.pathKey] : undefined;
    const action: TurnCheckpointFileAction = source ? "moved" : row.action;
    const skipReason = row.skipReason ?? source?.skipReason ?? undefined;
    const status: TurnCheckpointFileStatus =
      source && source.status !== row.status ? "active" : row.status;
    const canReapplyDest =
      !row.afterExisted || hasCheckpointBlob(blobRoot, row.afterHash);
    const canReapplySource =
      !source || !source.afterExisted || hasCheckpointBlob(blobRoot, source.afterHash);
    const existsOnDisk =
      status === "active" ? row.afterExisted : row.beforeExisted;
    const relativePath = toRelativeDisplayPath(row.displayPath, workspacePath);
    const movedFromDisplay = source?.displayPath ?? row.movedFromDisplay ?? undefined;

    const hasBeforeBlob = source
      ? !source.beforeExisted || hasCheckpointBlob(blobRoot, source.beforeHash)
      : !row.beforeExisted || hasCheckpointBlob(blobRoot, row.beforeHash);
    const hasStatsBlobs = !skipReason && hasBeforeBlob && canReapplyDest;

    projected.push({
      pathKey: row.pathKey,
      displayPath: row.displayPath,
      relativePath,
      name: fileBasename(row.displayPath),
      ...(source?.pathKey
        ? { movedFromKey: source.pathKey }
        : row.movedFromKey
          ? { movedFromKey: row.movedFromKey }
          : {}),
      ...(movedFromDisplay
        ? {
            movedFromDisplay,
            movedFromRelative: toRelativeDisplayPath(movedFromDisplay, workspacePath),
          }
        : {}),
      action,
      status,
      insertions: hasStatsBlobs ? row.insertions : 0,
      deletions: hasStatsBlobs ? row.deletions : 0,
      binary: row.binary,
      ...(skipReason ? { skipReason } : {}),
      canReapply: !skipReason && canReapplyDest && canReapplySource,
      existsOnDisk,
      ...(companionKeys ? { companionKeys } : {}),
    });
  }

  return {
    id: checkpoint.id,
    sessionId: checkpoint.sessionId,
    turnAnchorMessageId: checkpoint.turnAnchorMessageId,
    ranShell: checkpoint.ranShell,
    createdAt: checkpoint.createdAt,
    updatedAt: checkpoint.updatedAt,
    files: projected,
  };
}

export function listTurnCheckpointsForSession(
  db: SessionDatabase,
  blobRoot: string,
  sessionId: string,
  workspacePath?: string,
): TurnCheckpointSummary[] {
  return listStoredTurnCheckpointsForSession(db, sessionId).map(
    ({ checkpoint, files }) =>
      toTurnCheckpointSummary(checkpoint, files, blobRoot, workspacePath),
  );
}

export function getTurnCheckpointSummary(
  db: SessionDatabase,
  blobRoot: string,
  sessionId: string,
  turnAnchorMessageId: string,
  workspacePath?: string,
): TurnCheckpointSummary | null {
  const stored = getStoredTurnCheckpoint(db, sessionId, turnAnchorMessageId);
  if (!stored || stored.files.length === 0) return null;
  return toTurnCheckpointSummary(
    stored.checkpoint,
    stored.files,
    blobRoot,
    workspacePath,
  );
}

export function computeBufferDiffStats(
  beforeBuf: Buffer | null,
  afterBuf: Buffer | null,
): { insertions: number; deletions: number; binary: boolean } {
  if (isBinaryBuffer(beforeBuf) || isBinaryBuffer(afterBuf)) {
    return { insertions: 0, deletions: 0, binary: true };
  }
  const beforeLen = beforeBuf?.byteLength ?? 0;
  const afterLen = afterBuf?.byteLength ?? 0;
  if (beforeLen > MAX_DIFF_STAT_BYTES || afterLen > MAX_DIFF_STAT_BYTES) {
    return { insertions: 0, deletions: 0, binary: false };
  }
  const beforeText = beforeBuf ? beforeBuf.toString("utf8") : "";
  const afterText = afterBuf ? afterBuf.toString("utf8") : "";
  if (beforeText === afterText) {
    return { insertions: 0, deletions: 0, binary: false };
  }
  let insertions = 0;
  let deletions = 0;
  for (const part of diffLines(beforeText, afterText)) {
    const count = part.count ?? 0;
    if (part.added) insertions += count;
    else if (part.removed) deletions += count;
  }
  return { insertions, deletions, binary: false };
}

function clipPreview(text: string): { text: string; truncated: boolean } {
  if (text.length <= MAX_PREVIEW_CHARS) return { text, truncated: false };
  return { text: text.slice(0, MAX_PREVIEW_CHARS), truncated: true };
}

export async function getTurnCheckpointFileDiff(
  db: SessionDatabase,
  blobRoot: string,
  sessionId: string,
  turnAnchorMessageId: string,
  pathKey: string,
): Promise<TurnCheckpointDiffResult> {
  const stored = getStoredTurnCheckpoint(db, sessionId, turnAnchorMessageId);
  if (!stored) {
    return { before: "", after: "", binary: false, truncated: false, missing: true };
  }
  const { destToSource } = pairMovedRows(stored.files);
  const row = stored.files.find((item) => item.pathKey === pathKey);
  if (!row) {
    return { before: "", after: "", binary: false, truncated: false, missing: true };
  }
  const source = destToSource.get(row.pathKey);
  if (row.skipReason === "too_large" || source?.skipReason === "too_large") {
    return { before: "", after: "", binary: false, tooLarge: true, truncated: false };
  }

  const beforeExisted = source ? source.beforeExisted : row.beforeExisted;
  const beforeHash = source ? source.beforeHash : row.beforeHash;
  const beforeBuf = beforeExisted ? await readCheckpointBlob(blobRoot, beforeHash) : null;
  const afterBuf = row.afterExisted
    ? await readCheckpointBlob(blobRoot, row.afterHash)
    : null;

  if ((beforeExisted && !beforeBuf) || (row.afterExisted && !afterBuf)) {
    return { before: "", after: "", binary: false, truncated: false, missing: true };
  }
  if (isBinaryBuffer(beforeBuf) || isBinaryBuffer(afterBuf)) {
    return { before: "", after: "", binary: true, truncated: false };
  }

  const clippedBefore = clipPreview(beforeBuf ? beforeBuf.toString("utf8") : "");
  const clippedAfter = clipPreview(afterBuf ? afterBuf.toString("utf8") : "");
  return {
    before: clippedBefore.text,
    after: clippedAfter.text,
    binary: false,
    truncated: clippedBefore.truncated || clippedAfter.truncated,
  };
}

export function listPendingTurnRevertNotices(
  db: SessionDatabase,
  sessionId: string,
  workspacePath?: string,
): { text: string; ackKeys: Array<{ checkpointId: string; pathKey: string; status: TurnCheckpointFileStatus }> } | null {
  const rows = db
    .prepare(
      `SELECT f.checkpoint_id, f.path_key, f.display_path, f.moved_from_key, f.moved_from_display,
              f.after_existed, f.status
       FROM turn_checkpoint_files f
       JOIN turn_checkpoints c ON c.id = f.checkpoint_id
       WHERE c.session_id = ? AND f.skip_reason IS NULL AND f.status != f.notified_status
       ORDER BY c.created_at ASC, f.seq ASC`,
    )
    .all(sessionId) as Array<Record<string, unknown>>;
  if (rows.length === 0) return null;

  const absorbed = new Set<string>();
  const byCheckpointAndKey = new Set(
    rows.map((r) => `${String(r.checkpoint_id)}\0${String(r.path_key)}`),
  );
  for (const r of rows) {
    if (typeof r.moved_from_key === "string") {
      const k = `${String(r.checkpoint_id)}\0${r.moved_from_key}`;
      if (byCheckpointAndKey.has(k)) absorbed.add(k);
    }
  }

  const reverted = new Set<string>();
  const reapplied = new Set<string>();
  const ackKeys: Array<{
    checkpointId: string;
    pathKey: string;
    status: TurnCheckpointFileStatus;
  }> = [];

  for (const r of rows) {
    const checkpointId = String(r.checkpoint_id);
    const pathKey = String(r.path_key);
    const status: TurnCheckpointFileStatus =
      String(r.status) === "reverted" ? "reverted" : "active";
    ackKeys.push({ checkpointId, pathKey, status });
    if (absorbed.has(`${checkpointId}\0${pathKey}`)) continue;
    const dest = toRelativeDisplayPath(String(r.display_path), workspacePath);
    const label =
      typeof r.moved_from_display === "string"
        ? `${toRelativeDisplayPath(r.moved_from_display, workspacePath)} -> ${dest}`
        : dest;
    if (status === "reverted") reverted.add(label);
    else reapplied.add(label);
  }

  if (reverted.size === 0 && reapplied.size === 0) return null;
  const lines: string[] = [];
  if (reverted.size > 0) {
    lines.push("Reverted by user:");
    for (const p of reverted) lines.push(`- ${p}`);
  }
  if (reapplied.size > 0) {
    lines.push("Re-applied by user:");
    for (const p of reapplied) lines.push(`- ${p}`);
  }
  lines.push("Disk contents changed; re-read affected files before editing.");
  return { text: lines.join("\n"), ackKeys };
}

export function acknowledgeTurnRevertNotices(
  db: SessionDatabase,
  ackKeys: readonly {
    checkpointId: string;
    pathKey: string;
    status: TurnCheckpointFileStatus;
  }[],
): void {
  if (ackKeys.length === 0) return;
  const stmt = db.prepare(
    `UPDATE turn_checkpoint_files SET notified_status = ?
     WHERE checkpoint_id = ? AND path_key = ? AND status = ?`,
  );
  for (const item of ackKeys) {
    stmt.run(item.status, item.checkpointId, item.pathKey, item.status);
  }
}

export function listReferencedBlobHashes(db: SessionDatabase): Set<string> {
  const rows = db
    .prepare(
      `SELECT before_hash AS h FROM turn_checkpoint_files WHERE before_hash IS NOT NULL
       UNION
       SELECT after_hash AS h FROM turn_checkpoint_files WHERE after_hash IS NOT NULL`,
    )
    .all() as Array<{ h: string }>;
  const out = new Set<string>();
  for (const row of rows) {
    if (typeof row.h === "string" && row.h.length > 0) out.add(row.h);
  }
  return out;
}
