import type {
  BackgroundTaskCleanup,
  BackgroundTaskKind,
  BackgroundTaskStatus,
  BackgroundTaskSummary,
} from "../../shared/backgroundTasks.js";
import type { SessionDatabase } from "./openDb.js";

type BackgroundTaskRow = {
  id: string;
  session_id: string;
  tool_call_id: string | null;
  label: string;
  command: string;
  cwd: string;
  kind: string;
  cleanup: string;
  notify_on_exit: number;
  status: string;
  exit_code: number | null;
  signal: string | null;
  pid: number | null;
  detected_urls_json: string;
  log_path: string | null;
  output_bytes: number;
  started_at: number;
  ended_at: number | null;
};

function parseUrls(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === "string" && v.length > 0);
  } catch {
    return [];
  }
}

function normalizeKind(raw: string): BackgroundTaskKind {
  return raw === "daemon" ? "daemon" : "job";
}

function normalizeCleanup(raw: string): BackgroundTaskCleanup {
  return raw === "turn" ? "turn" : "session";
}

function normalizeStatus(raw: string): BackgroundTaskStatus {
  switch (raw) {
    case "running":
    case "done":
    case "failed":
    case "stopped":
    case "interrupted":
      return raw;
    default:
      return "interrupted";
  }
}

function rowToSummary(row: BackgroundTaskRow): BackgroundTaskSummary {
  return {
    id: row.id,
    sessionId: row.session_id,
    toolCallId: row.tool_call_id,
    label: row.label,
    command: row.command,
    cwd: row.cwd,
    kind: normalizeKind(row.kind),
    cleanup: normalizeCleanup(row.cleanup),
    notifyOnExit: row.notify_on_exit !== 0,
    status: normalizeStatus(row.status),
    exitCode: typeof row.exit_code === "number" ? row.exit_code : null,
    signal: row.signal,
    pid: typeof row.pid === "number" ? row.pid : null,
    detectedUrls: parseUrls(row.detected_urls_json),
    logPath: row.log_path,
    outputBytes: typeof row.output_bytes === "number" ? row.output_bytes : 0,
    startedAt: row.started_at,
    endedAt: typeof row.ended_at === "number" ? row.ended_at : null,
  };
}

export function upsertBackgroundTask(
  db: SessionDatabase,
  task: BackgroundTaskSummary,
): void {
  db.prepare(
    `INSERT INTO background_tasks (
      id, session_id, tool_call_id, label, command, cwd,
      kind, cleanup, notify_on_exit, status, exit_code, signal, pid,
      detected_urls_json, log_path, output_bytes, started_at, ended_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      label = excluded.label,
      status = excluded.status,
      exit_code = excluded.exit_code,
      signal = excluded.signal,
      pid = excluded.pid,
      detected_urls_json = excluded.detected_urls_json,
      log_path = excluded.log_path,
      output_bytes = excluded.output_bytes,
      ended_at = excluded.ended_at`,
  ).run(
    task.id,
    task.sessionId,
    task.toolCallId ?? null,
    task.label,
    task.command,
    task.cwd,
    task.kind,
    task.cleanup,
    task.notifyOnExit ? 1 : 0,
    task.status,
    task.exitCode,
    task.signal,
    task.pid,
    JSON.stringify(task.detectedUrls),
    task.logPath,
    task.outputBytes,
    task.startedAt,
    task.endedAt,
  );
}

export function listBackgroundTasksForSession(
  db: SessionDatabase,
  sessionId: string,
  limit = 60,
): BackgroundTaskSummary[] {
  const rows = db
    .prepare(
      `SELECT * FROM background_tasks
       WHERE session_id = ?
       ORDER BY started_at DESC
       LIMIT ?`,
    )
    .all(sessionId, Math.max(1, limit)) as BackgroundTaskRow[];
  return rows.map(rowToSummary);
}

export function getBackgroundTaskById(
  db: SessionDatabase,
  taskId: string,
): BackgroundTaskSummary | null {
  const row = db
    .prepare("SELECT * FROM background_tasks WHERE id = ?")
    .get(taskId) as BackgroundTaskRow | undefined;
  return row ? rowToSummary(row) : null;
}

export function deleteBackgroundTaskRow(
  db: SessionDatabase,
  taskId: string,
): boolean {
  const res = db.prepare("DELETE FROM background_tasks WHERE id = ?").run(taskId);
  return Number(res.changes ?? 0) > 0;
}

export function listBackgroundTaskLogPathsForSession(
  db: SessionDatabase,
  sessionId: string,
): string[] {
  const rows = db
    .prepare("SELECT log_path FROM background_tasks WHERE session_id = ? AND log_path IS NOT NULL")
    .all(sessionId) as Array<{ log_path: string | null }>;
  return rows.map((r) => r.log_path).filter((p): p is string => typeof p === "string" && p.length > 0);
}

export function markRunningBackgroundTasksInterrupted(
  db: SessionDatabase,
  now = Date.now(),
): number {
  const res = db
    .prepare(
      `UPDATE background_tasks
       SET status = 'interrupted', ended_at = COALESCE(ended_at, ?)
       WHERE status = 'running'`,
    )
    .run(now);
  return Number(res.changes ?? 0);
}
