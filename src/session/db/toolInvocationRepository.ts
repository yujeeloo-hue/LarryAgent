import type { SessionDatabase } from "./openDb.js";
import { IS_WINDOWS } from "../../platformCaps.js";
import { SHELL_TOOL_NAME } from "../../shared/shellToolName.js";

export type ToolInvocationStatus =
  | "success"
  | "tool_error"
  | "denied"
  | "invalid"
  | "exception"
  | "cancelled";

export type ToolInvocationRecord = {
  id: string;
  sessionId: string;
  parentSessionId?: string;
  subagentId?: string;
  toolCallId: string;
  name: string;
  isMcp: boolean;
  mcpServerId?: string;
  status: ToolInvocationStatus;
  reason: string;
  returnCode?: number;
  startedAt: number;
  durationMs: number;
  docRevision: number;
  sceneJson?: string;
  createdAt: number;
};

export type ToolInvocationSummaryRow = {
  name: string;
  calls: number;
  success: number;
  failure: number;
};

export type ToolInvocationDailyRow = {
  day: string;
  revision: number;
  calls: number;
  success: number;
  failure: number;
};

export type ListToolInvocationsOptions = {
  status?: ToolInvocationStatus | "failure";
  name?: string;
  sessionId?: string;
  limit?: number;
  offset?: number;
};

type ToolInvocationRow = {
  id: string;
  session_id: string;
  parent_session_id: string | null;
  subagent_id: string | null;
  tool_call_id: string;
  name: string;
  is_mcp: number;
  mcp_server_id: string | null;
  status: string;
  reason: string;
  return_code: number | null;
  started_at: number;
  duration_ms: number;
  doc_revision: number;
  scene_json: string | null;
  created_at: number;
};

function rowToRecord(row: ToolInvocationRow): ToolInvocationRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    ...(row.parent_session_id
      ? { parentSessionId: row.parent_session_id }
      : {}),
    ...(row.subagent_id ? { subagentId: row.subagent_id } : {}),
    toolCallId: row.tool_call_id,
    name: row.name,
    isMcp: row.is_mcp === 1,
    ...(row.mcp_server_id ? { mcpServerId: row.mcp_server_id } : {}),
    status: row.status as ToolInvocationStatus,
    reason: row.reason,
    ...(row.return_code != null ? { returnCode: row.return_code } : {}),
    startedAt: row.started_at,
    durationMs: row.duration_ms,
    docRevision: row.doc_revision,
    ...(row.scene_json != null ? { sceneJson: row.scene_json } : {}),
    createdAt: row.created_at,
  };
}

export function insertToolInvocation(
  db: SessionDatabase,
  record: ToolInvocationRecord,
): void {
  db.prepare(
    `INSERT INTO tool_invocations (
      id, session_id, parent_session_id, subagent_id, tool_call_id,
      name, is_mcp, mcp_server_id, status, reason, return_code,
      started_at, duration_ms, doc_revision, scene_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    record.id,
    record.sessionId,
    record.parentSessionId ?? null,
    record.subagentId ?? null,
    record.toolCallId,
    record.name,
    record.isMcp ? 1 : 0,
    record.mcpServerId ?? null,
    record.status,
    record.reason,
    record.returnCode ?? null,
    record.startedAt,
    record.durationMs,
    record.docRevision ?? 0,
    record.sceneJson ?? null,
    record.createdAt,
  );
}

export const LEGACY_TOOL_NAME_ALIASES: Readonly<Record<string, string>> = {
  edit_file: "patch",
  append_file: "patch",
  bash: SHELL_TOOL_NAME,
  ...(IS_WINDOWS ? { run_shell: "exec_command" } : {}),
};

const CANONICAL_NAME_SQL = `CASE name
  WHEN 'edit_file' THEN 'patch'
  WHEN 'append_file' THEN 'patch'
  WHEN 'bash' THEN '${SHELL_TOOL_NAME}'
  ${IS_WINDOWS ? "WHEN 'run_shell' THEN 'exec_command'" : ""}
  ELSE name
END`;

export function canonicalToolName(name: string): string {
  return LEGACY_TOOL_NAME_ALIASES[name] ?? name;
}

function storedNamesFor(name: string): string[] {
  const names = [name];
  for (const [legacy, canonical] of Object.entries(LEGACY_TOOL_NAME_ALIASES)) {
    if (canonical === name && !names.includes(legacy)) names.push(legacy);
  }
  return names;
}

export function summarizeToolInvocations(
  db: SessionDatabase,
  options: { sessionId?: string } = {},
): ToolInvocationSummaryRow[] {
  const sessionClause =
    options.sessionId && options.sessionId.trim()
      ? `WHERE session_id = ? OR parent_session_id = ?`
      : "";
  const sessionParams = sessionClause
    ? [options.sessionId!.trim(), options.sessionId!.trim()]
    : [];
  const rows = db
    .prepare(
      `SELECT
         ${CANONICAL_NAME_SQL} AS name,
         COUNT(*) AS calls,
         SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS success,
         SUM(CASE WHEN status != 'success' THEN 1 ELSE 0 END) AS failure
       FROM tool_invocations
       ${sessionClause}
       GROUP BY ${CANONICAL_NAME_SQL}
       ORDER BY calls DESC, name ASC`,
    )
    .all(...sessionParams) as Array<{
    name: string;
    calls: number;
    success: number;
    failure: number;
  }>;
  return rows.map((row) => ({
    name: row.name,
    calls: Number(row.calls) || 0,
    success: Number(row.success) || 0,
    failure: Number(row.failure) || 0,
  }));
}

export function summarizeToolInvocationsByDay(
  db: SessionDatabase,
  options: { name?: string; sessionId?: string } = {},
): ToolInvocationDailyRow[] {
  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (options.name && options.name.trim()) {
    const stored = storedNamesFor(options.name.trim());
    clauses.push(
      stored.length === 1
        ? `name = ?`
        : `name IN (${stored.map(() => "?").join(", ")})`,
    );
    params.push(...stored);
  }
  const sessionId = options.sessionId?.trim();
  if (sessionId) {
    clauses.push(`(session_id = ? OR parent_session_id = ?)`);
    params.push(sessionId, sessionId);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = db
    .prepare(
      `SELECT
         date(started_at / 1000, 'unixepoch', 'localtime') AS day,
         doc_revision AS revision,
         COUNT(*) AS calls,
         SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS success,
         SUM(CASE WHEN status != 'success' THEN 1 ELSE 0 END) AS failure
       FROM tool_invocations
       ${where}
       GROUP BY day, revision
       ORDER BY day ASC, revision ASC`,
    )
    .all(...params) as Array<{
    day: string;
    revision: number;
    calls: number;
    success: number;
    failure: number;
  }>;
  return rows.map((row) => ({
    day: row.day,
    revision: Number(row.revision) || 0,
    calls: Number(row.calls) || 0,
    success: Number(row.success) || 0,
    failure: Number(row.failure) || 0,
  }));
}

export function clearToolInvocations(db: SessionDatabase): number {
  const result = db.prepare(`DELETE FROM tool_invocations`).run();
  return Number(result.changes) || 0;
}

export function listToolInvocations(
  db: SessionDatabase,
  options: ListToolInvocationsOptions = {},
): ToolInvocationRecord[] {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 500);
  const offset = Math.max(options.offset ?? 0, 0);
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (options.status === "failure") {
    clauses.push(`status != 'success'`);
  } else if (options.status) {
    clauses.push(`status = ?`);
    params.push(options.status);
  }
  if (options.name && options.name.trim()) {
    const stored = storedNamesFor(options.name.trim());
    clauses.push(
      stored.length === 1 ? `name = ?` : `name IN (${stored.map(() => "?").join(", ")})`,
    );
    params.push(...stored);
  }
  if (options.sessionId && options.sessionId.trim()) {
    const sid = options.sessionId.trim();
    clauses.push(`(session_id = ? OR parent_session_id = ?)`);
    params.push(sid, sid);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  params.push(limit, offset);

  const rows = db
    .prepare(
      `SELECT * FROM tool_invocations
       ${where}
       ORDER BY started_at DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params) as ToolInvocationRow[];

  return rows.map(rowToRecord);
}

export type ActionableToolSummaryRow = {
  name: string;
  isMcp: boolean;
  docRevision: number;
  rawCalls: number;
  rawFailures: number;
  actionableCalls: number;
  actionableSuccess: number;
  actionableFailures: number;
};

export type ActionableExceptionMatchers = {
  readonly namePrefixes?: readonly string[];
  readonly exactNames?: readonly string[];
};

function buildActionableFailureClause(
  prefix: "" | "ti.",
  matchers?: ActionableExceptionMatchers,
): { sql: string; params: string[] } {
  const s = `${prefix}status`;
  const r = `${prefix}reason`;
  const rc = `${prefix}return_code`;
  const n = `${prefix}name`;
  const parts: string[] = [
    `(${s} = 'invalid' AND ${r} IN ('invalid_arguments_json', 'invalid_arguments_schema', 'bridge_resolve_failed'))`,
    `(${s} = 'tool_error' AND ${r} = 'handler' AND ${rc} IN (1, 3, 5))`,
  ];
  const params: string[] = [];
  const nameConds: string[] = [];
  for (const raw of matchers?.namePrefixes ?? []) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const escaped = trimmed.replace(/[\\%_]/g, "\\$&");
    nameConds.push(`${n} LIKE ? ESCAPE '\\'`);
    params.push(`${escaped}%`);
  }
  const exact = (matchers?.exactNames ?? []).map((item) => item.trim()).filter(Boolean);
  if (exact.length > 0) {
    nameConds.push(`${n} IN (${exact.map(() => "?").join(", ")})`);
    params.push(...exact);
  }
  if (nameConds.length > 0) {
    parts.push(`(${s} = 'exception' AND (${nameConds.join(" OR ")}))`);
  }
  return { sql: `(${parts.join(" OR ")})`, params };
}

export function summarizeActionableToolMetrics(
  db: SessionDatabase,
  options: {
    sinceMs?: number;
    name?: string;
    docRevision?: number | "latest";
    exceptionActionableMatchers?: ActionableExceptionMatchers;
  } = {},
): ActionableToolSummaryRow[] {
  const mode = options.docRevision ?? "latest";
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (typeof options.sinceMs === "number" && Number.isFinite(options.sinceMs)) {
    clauses.push(`ti.started_at >= ?`);
    params.push(options.sinceMs);
  }
  if (options.name && options.name.trim()) {
    const stored = storedNamesFor(options.name.trim());
    clauses.push(
      stored.length === 1
        ? `ti.name = ?`
        : `ti.name IN (${stored.map(() => "?").join(", ")})`,
    );
    params.push(...stored);
  }

  const actionable = buildActionableFailureClause(
    "ti.",
    options.exceptionActionableMatchers,
  );

  if (typeof mode === "number") {
    clauses.push(`ti.doc_revision = ?`);
    params.push(mode);
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = db
      .prepare(
        `SELECT
           ${CANONICAL_NAME_SQL.replace(/\bname\b/g, "ti.name")} AS name,
           MAX(ti.is_mcp) AS is_mcp,
           ? AS doc_revision,
           COUNT(*) AS raw_calls,
           SUM(CASE WHEN ti.status != 'success' THEN 1 ELSE 0 END) AS raw_failures,
           SUM(CASE WHEN ti.status = 'success' THEN 1 ELSE 0 END) AS actionable_success,
           SUM(CASE WHEN ${actionable.sql} THEN 1 ELSE 0 END) AS actionable_failures
         FROM tool_invocations ti
         ${where}
         GROUP BY ${CANONICAL_NAME_SQL.replace(/\bname\b/g, "ti.name")}`,
      )
      .all(mode, ...actionable.params, ...params) as Array<{
      name: string;
      is_mcp: number;
      doc_revision: number;
      raw_calls: number;
      raw_failures: number;
      actionable_success: number;
      actionable_failures: number;
    }>;
    return rows.map((r) => {
      const ok = Number(r.actionable_success) || 0;
      const fail = Number(r.actionable_failures) || 0;
      return {
        name: r.name,
        isMcp: r.is_mcp === 1,
        docRevision: Number(r.doc_revision) || 0,
        rawCalls: Number(r.raw_calls) || 0,
        rawFailures: Number(r.raw_failures) || 0,
        actionableCalls: ok + fail,
        actionableSuccess: ok,
        actionableFailures: fail,
      };
    });
  }

  const where = clauses.length > 0 ? `AND ${clauses.join(" AND ")}` : "";
  const canonicalExpr = CANONICAL_NAME_SQL.replace(/\bname\b/g, "ti.name");
  const rows = db
    .prepare(
      `WITH latest_rev AS (
         SELECT
           ${CANONICAL_NAME_SQL} AS cname,
           MAX(doc_revision) AS max_inv_rev
         FROM tool_invocations
         GROUP BY ${CANONICAL_NAME_SQL}
       ),
       resolved_rev AS (
         SELECT
           lr.cname AS cname,
           CASE
             WHEN tdr.revision IS NOT NULL AND tdr.revision > lr.max_inv_rev THEN tdr.revision
             ELSE lr.max_inv_rev
           END AS current_rev
         FROM latest_rev lr
         LEFT JOIN tool_doc_revisions tdr ON tdr.name = lr.cname
       )
       SELECT
         rr.cname AS name,
         MAX(ti.is_mcp) AS is_mcp,
         rr.current_rev AS doc_revision,
         COUNT(*) AS raw_calls,
         SUM(CASE WHEN ti.status != 'success' THEN 1 ELSE 0 END) AS raw_failures,
         SUM(CASE WHEN ti.status = 'success' THEN 1 ELSE 0 END) AS actionable_success,
         SUM(CASE WHEN ${actionable.sql} THEN 1 ELSE 0 END) AS actionable_failures
       FROM tool_invocations ti
       JOIN resolved_rev rr
         ON ${canonicalExpr} = rr.cname
        AND ti.doc_revision = rr.current_rev
       WHERE 1 = 1 ${where}
       GROUP BY rr.cname, rr.current_rev
       ORDER BY actionable_failures DESC, raw_calls DESC, rr.cname ASC`,
    )
    .all(...actionable.params, ...params) as Array<{
    name: string;
    is_mcp: number;
    doc_revision: number;
    raw_calls: number;
    raw_failures: number;
    actionable_success: number;
    actionable_failures: number;
  }>;
  return rows.map((r) => {
    const ok = Number(r.actionable_success) || 0;
    const fail = Number(r.actionable_failures) || 0;
    return {
      name: r.name,
      isMcp: r.is_mcp === 1,
      docRevision: Number(r.doc_revision) || 0,
      rawCalls: Number(r.raw_calls) || 0,
      rawFailures: Number(r.raw_failures) || 0,
      actionableCalls: ok + fail,
      actionableSuccess: ok,
      actionableFailures: fail,
    };
  });
}

export function listActionableToolFailures(
  db: SessionDatabase,
  options: {
    name: string;
    docRevision?: number;
    sinceMs?: number;
    limit?: number;
    exceptionActionableMatchers?: ActionableExceptionMatchers;
  },
): ToolInvocationRecord[] {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const stored = storedNamesFor(options.name.trim());
  const actionable = buildActionableFailureClause(
    "",
    options.exceptionActionableMatchers,
  );
  const clauses: string[] = [
    stored.length === 1
      ? `name = ?`
      : `name IN (${stored.map(() => "?").join(", ")})`,
    actionable.sql,
  ];
  const params: Array<string | number> = [...stored, ...actionable.params];
  if (typeof options.docRevision === "number") {
    clauses.push(`doc_revision = ?`);
    params.push(options.docRevision);
  }
  if (typeof options.sinceMs === "number" && Number.isFinite(options.sinceMs)) {
    clauses.push(`started_at >= ?`);
    params.push(options.sinceMs);
  }
  params.push(limit);
  const rows = db
    .prepare(
      `SELECT * FROM tool_invocations
       WHERE ${clauses.join(" AND ")}
       ORDER BY started_at DESC
       LIMIT ?`,
    )
    .all(...params) as ToolInvocationRow[];
  return rows.map(rowToRecord);
}

export type ToolDailyFrequencyRow = {
  name: string;
  totalCalls: number;
  activeDays: number;
  callsPerActiveDay: number;
};

export function summarizeToolDailyFrequency(
  db: SessionDatabase,
  options: { sinceMs?: number; names?: string[] } = {},
): ToolDailyFrequencyRow[] {
  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (typeof options.sinceMs === "number" && Number.isFinite(options.sinceMs)) {
    clauses.push(`started_at >= ?`);
    params.push(options.sinceMs);
  }
  if (options.names && options.names.length > 0) {
    const expanded = new Set<string>();
    for (const name of options.names) {
      if (!name.trim()) continue;
      for (const alias of storedNamesFor(name.trim())) expanded.add(alias);
    }
    if (expanded.size === 0) return [];
    const list = [...expanded];
    clauses.push(`name IN (${list.map(() => "?").join(", ")})`);
    params.push(...list);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = db
    .prepare(
      `SELECT
         ${CANONICAL_NAME_SQL} AS name,
         COUNT(*) AS total_calls,
         COUNT(DISTINCT date(started_at / 1000, 'unixepoch', 'localtime')) AS active_days
       FROM tool_invocations
       ${where}
       GROUP BY ${CANONICAL_NAME_SQL}`,
    )
    .all(...params) as Array<{
    name: string;
    total_calls: number;
    active_days: number;
  }>;
  return rows.map((row) => {
    const totalCalls = Number(row.total_calls) || 0;
    const activeDays = Math.max(1, Number(row.active_days) || 1);
    return {
      name: row.name,
      totalCalls,
      activeDays,
      callsPerActiveDay: totalCalls / activeDays,
    };
  });
}

export function getToolInvocation(
  db: SessionDatabase,
  id: string,
): ToolInvocationRecord | null {
  const row = db
    .prepare(`SELECT * FROM tool_invocations WHERE id = ?`)
    .get(id) as ToolInvocationRow | undefined;
  return row ? rowToRecord(row) : null;
}
