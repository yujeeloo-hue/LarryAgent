import type { SessionDatabase } from "./openDb.js";
import type {
  ComputerShortcutParamSpec,
  ComputerShortcutRecord,
  ComputerShortcutRisk,
  ComputerShortcutStatus,
  ComputerShortcutStep,
  ComputerShortcutTraceRecord,
  ComputerShortcutVerify,
  ComputerUsePlatform,
} from "../../shared/computerUseShortcuts.js";

const MAX_TRACES_RETAINED = 100;
const STALE_CONSECUTIVE_FAILURES = 2;

type RawTraceRow = {
  id: string;
  session_id: string;
  platform: string;
  fingerprint: string;
  user_prompt: string;
  apps_json: string;
  steps_json: string;
  created_at: number;
};

type RawShortcutRow = {
  id: string;
  fingerprint: string;
  title: string;
  platform: string;
  triggers_json: string;
  keywords_json: string;
  params_json: string;
  steps_json: string;
  verify_json: string | null;
  risk: string;
  status: string;
  runs: number;
  successes: number;
  consecutive_failures: number;
  last_run_at: number | null;
  created_at: number;
  updated_at: number;
};

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function rowToTrace(row: RawTraceRow): ComputerShortcutTraceRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    platform: row.platform as ComputerUsePlatform,
    fingerprint: row.fingerprint,
    userPrompt: row.user_prompt,
    apps: parseJson<string[]>(row.apps_json, []),
    steps: parseJson<ComputerShortcutStep[]>(row.steps_json, []),
    createdAt: Number(row.created_at) || 0,
  };
}

function rowToShortcut(row: RawShortcutRow): ComputerShortcutRecord {
  const verify = parseJson<ComputerShortcutVerify | undefined>(row.verify_json, undefined);
  return {
    id: row.id,
    fingerprint: row.fingerprint,
    title: row.title,
    platform: row.platform as ComputerUsePlatform,
    triggers: parseJson<string[]>(row.triggers_json, []),
    keywords: parseJson<string[]>(row.keywords_json, []),
    params: parseJson<Record<string, ComputerShortcutParamSpec>>(row.params_json, {}),
    steps: parseJson<ComputerShortcutStep[]>(row.steps_json, []),
    ...(verify ? { verify } : {}),
    risk: (row.risk === "consequential" ? "consequential" : "safe") as ComputerShortcutRisk,
    status: (row.status === "stale" || row.status === "disabled" ? row.status : "active") as ComputerShortcutStatus,
    runs: Number(row.runs) || 0,
    successes: Number(row.successes) || 0,
    consecutiveFailures: Number(row.consecutive_failures) || 0,
    ...(row.last_run_at != null ? { lastRunAt: Number(row.last_run_at) } : {}),
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0,
  };
}

export function insertComputerShortcutTrace(
  db: SessionDatabase,
  record: ComputerShortcutTraceRecord,
): void {
  db.prepare(
    `INSERT INTO computer_shortcut_traces (
      id, session_id, platform, fingerprint, user_prompt, apps_json, steps_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    record.id,
    record.sessionId,
    record.platform,
    record.fingerprint,
    record.userPrompt,
    JSON.stringify(record.apps),
    JSON.stringify(record.steps),
    record.createdAt,
  );
  // Keep trace table bounded.
  db.prepare(
    `DELETE FROM computer_shortcut_traces
     WHERE id NOT IN (
       SELECT id FROM computer_shortcut_traces ORDER BY created_at DESC LIMIT ?
     )`,
  ).run(MAX_TRACES_RETAINED);
}

export function listComputerShortcutTracesByFingerprint(
  db: SessionDatabase,
  platform: ComputerUsePlatform,
  fingerprint: string,
  limit = 5,
): ComputerShortcutTraceRecord[] {
  const rows = db
    .prepare(
      `SELECT * FROM computer_shortcut_traces
       WHERE platform = ? AND fingerprint = ?
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .all(platform, fingerprint, Math.max(1, Math.min(20, limit))) as RawTraceRow[];
  return rows.map(rowToTrace);
}

export function countComputerShortcutTraces(db: SessionDatabase): number {
  const row = db
    .prepare(`SELECT COUNT(*) AS cnt FROM computer_shortcut_traces`)
    .get() as { cnt: number } | undefined;
  return Number(row?.cnt) || 0;
}

export function upsertComputerShortcut(
  db: SessionDatabase,
  record: ComputerShortcutRecord,
): void {
  db.prepare(
    `INSERT INTO computer_shortcuts (
      id, fingerprint, title, platform, triggers_json, keywords_json, params_json,
      steps_json, verify_json, risk, status, runs, successes, consecutive_failures,
      last_run_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      fingerprint = excluded.fingerprint,
      title = excluded.title,
      platform = excluded.platform,
      triggers_json = excluded.triggers_json,
      keywords_json = excluded.keywords_json,
      params_json = excluded.params_json,
      steps_json = excluded.steps_json,
      verify_json = excluded.verify_json,
      risk = excluded.risk,
      status = excluded.status,
      updated_at = excluded.updated_at`,
  ).run(
    record.id,
    record.fingerprint,
    record.title,
    record.platform,
    JSON.stringify(record.triggers),
    JSON.stringify(record.keywords),
    JSON.stringify(record.params),
    JSON.stringify(record.steps),
    record.verify ? JSON.stringify(record.verify) : null,
    record.risk,
    record.status,
    record.runs,
    record.successes,
    record.consecutiveFailures,
    record.lastRunAt ?? null,
    record.createdAt,
    record.updatedAt,
  );
}

export function getComputerShortcutByFingerprint(
  db: SessionDatabase,
  platform: ComputerUsePlatform,
  fingerprint: string,
): ComputerShortcutRecord | null {
  const row = db
    .prepare(
      `SELECT * FROM computer_shortcuts
       WHERE platform = ? AND fingerprint = ?
       ORDER BY updated_at DESC
       LIMIT 1`,
    )
    .get(platform, fingerprint) as RawShortcutRow | undefined;
  return row ? rowToShortcut(row) : null;
}

export function listComputerShortcuts(
  db: SessionDatabase,
  options: { platform?: ComputerUsePlatform; status?: ComputerShortcutStatus; limit?: number } = {},
): ComputerShortcutRecord[] {
  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (options.platform) {
    clauses.push("platform = ?");
    params.push(options.platform);
  }
  if (options.status) {
    clauses.push("status = ?");
    params.push(options.status);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const limit = Math.max(1, Math.min(200, options.limit ?? 100));
  const rows = db
    .prepare(
      `SELECT * FROM computer_shortcuts
       ${where}
       ORDER BY runs DESC, updated_at DESC
       LIMIT ?`,
    )
    .all(...params, limit) as RawShortcutRow[];
  return rows.map(rowToShortcut);
}

export function recordComputerShortcutRunOutcome(
  db: SessionDatabase,
  id: string,
  succeeded: boolean,
  now = Date.now(),
): { status: ComputerShortcutStatus; consecutiveFailures: number } | null {
  const existing = db
    .prepare(`SELECT status, runs, successes, consecutive_failures FROM computer_shortcuts WHERE id = ?`)
    .get(id) as { status: string; runs: number; successes: number; consecutive_failures: number } | undefined;
  if (!existing) return null;
  const runs = (Number(existing.runs) || 0) + 1;
  const successes = (Number(existing.successes) || 0) + (succeeded ? 1 : 0);
  const consecutiveFailures = succeeded ? 0 : (Number(existing.consecutive_failures) || 0) + 1;
  const status: ComputerShortcutStatus =
    !succeeded && consecutiveFailures >= STALE_CONSECUTIVE_FAILURES
      ? "stale"
      : (existing.status as ComputerShortcutStatus);
  db.prepare(
    `UPDATE computer_shortcuts
     SET runs = ?, successes = ?, consecutive_failures = ?, status = ?, last_run_at = ?, updated_at = ?
     WHERE id = ?`,
  ).run(runs, successes, consecutiveFailures, status, now, now, id);
  return { status, consecutiveFailures };
}

export function deleteComputerShortcut(db: SessionDatabase, id: string): boolean {
  const result = db.prepare(`DELETE FROM computer_shortcuts WHERE id = ?`).run(id);
  return (Number(result.changes) || 0) > 0;
}

export function clearComputerShortcutsAndTraces(db: SessionDatabase): {
  clearedShortcuts: number;
  clearedTraces: number;
} {
  const shortcuts = db.prepare(`DELETE FROM computer_shortcuts`).run();
  const traces = db.prepare(`DELETE FROM computer_shortcut_traces`).run();
  return {
    clearedShortcuts: Number(shortcuts.changes) || 0,
    clearedTraces: Number(traces.changes) || 0,
  };
}
