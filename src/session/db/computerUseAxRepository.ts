import type { SessionDatabase } from "./openDb.js";

export type ComputerUseAxSource =
  | "computer_ui"
  | "computer_batch"
  | "computer_observation"
  | "computer_screen"
  | "computer_shortcut";

export type ComputerUseAxAction =
  | "find"
  | "click"
  | "hit_test"
  | "dock"
  | "menubar"
  | "batch_click"
  | "batch_wait"
  | "snapshot"
  | "act_ref"
  | "batch_act_ref";

export type ComputerUseAxAppKind = "browser" | "electron" | "native" | "other";

export type ComputerUseAxOutcome =
  | "hit"
  | "hit_truncated"
  | "empty"
  | "empty_truncated"
  | "ambiguous"
  | "disabled"
  | "no_frame"
  | "index_out_of_range"
  | "not_found"
  | "stale"
  | "timeout"
  | "self_target"
  | "permission_denied"
  | "cancelled"
  | "error";

export type ComputerUseAxEventRecord = {
  id: string;
  sessionId: string;
  toolCallId?: string;
  source: ComputerUseAxSource;
  action: ComputerUseAxAction;
  platform: string;
  appName: string;
  appBundleId: string;
  appKind: ComputerUseAxAppKind;
  hasRole: boolean;
  hasName: boolean;
  hasWindowTitle: boolean;
  roleFilter?: string;
  outcome: ComputerUseAxOutcome;
  matchCount: number;
  usableCount: number;
  visited?: number;
  truncated: boolean;
  durationMs: number;
  errorCode?: string;
  deliveryMode?: string;
  contextChars?: number;
  contextTokens?: number;
  baselineTokens?: number;
  imageBytes?: number;
  captureMs?: number;
  settleMs?: number;
  createdAt: number;
};

export type ComputerUseContextEventRecord = {
  id: string;
  sessionId: string;
  rawAxTables: number;
  keptAxTables: number;
  foldedAxTables: number;
  rawAxChars: number;
  wireAxChars: number;
  rawAxTokens: number;
  wireAxTokens: number;
  savedAxTokens: number;
  totalWireTokens: number;
  axSharePct: number;
  createdAt: number;
};

export type ComputerUseSnapshotInflationRow = {
  platform: string;
  appKind: ComputerUseAxAppKind;
  snapshots: number;
  avgElements: number;
  avgContextChars: number;
  avgContextTokens: number;
  maxContextTokens: number;
  avgBaselineTokens: number;
  avgInflationRatio: number;
  avgAxDurationMs: number;
  avgCaptureMs: number | null;
  avgSettleMs: number | null;
  avgImageBytes: number | null;
};

export type ComputerUseNativeRefActionRow = {
  platform: string;
  appKind: ComputerUseAxAppKind;
  total: number;
  nativeAccessibility: number;
  borrowedFallback: number;
  stale: number;
  errors: number;
  nativeRate: number;
  avgDurationMs: number;
};

export type ComputerUseWireInflationSummary = {
  turns: number;
  avgRawAxTables: number;
  avgKeptAxTables: number;
  avgFoldedAxTables: number;
  avgRawAxTokens: number;
  avgWireAxTokens: number;
  maxWireAxTokens: number;
  avgSavedAxTokens: number;
  totalRawAxTokens: number;
  totalWireAxTokens: number;
  totalSavedAxTokens: number;
  foldingSavingsRate: number;
  avgTotalWireTokens: number;
  avgAxSharePct: number;
  maxAxSharePct: number;
};

export type ComputerUseContextInflationSummary = {
  snapshots: ComputerUseSnapshotInflationRow[];
  nativeRefActions: ComputerUseNativeRefActionRow[];
  wire: ComputerUseWireInflationSummary;
};

export type ComputerUseAxQueryOptions = {
  sinceMs?: number;
  untilMs?: number;
  platform?: string;
  appKind?: ComputerUseAxAppKind;
  action?: ComputerUseAxAction;
  sessionId?: string;
};

export type ComputerUseAxSummaryRow = {
  platform: string;
  appKind: ComputerUseAxAppKind;
  action: ComputerUseAxAction;
  total: number;
  hits: number;
  strictHits: number;
  empty: number;
  truncated: number;
  errors: number;
  hitRate: number;
  strictHitRate: number;
  totalMatches: number;
  usableMatches: number;
  avgVisited: number | null;
  avgDurationMs: number;
};

export type ComputerUseAxAppRow = {
  platform: string;
  appKind: ComputerUseAxAppKind;
  appName: string;
  appBundleId: string;
  total: number;
  hits: number;
  empty: number;
  truncated: number;
  errors: number;
  hitRate: number;
  avgVisited: number | null;
  avgDurationMs: number;
};

export type ComputerUseAxFallbackRow = {
  appKind: ComputerUseAxAppKind;
  outcomeGroup: "hit" | "miss_or_error";
  total: number;
  fallbackToScreen: number;
  fallbackRate: number;
};

type RawEventRow = {
  id: string;
  session_id: string;
  tool_call_id: string | null;
  source: string;
  action: string;
  platform: string;
  app_name: string;
  app_bundle_id: string;
  app_kind: string;
  has_role: number;
  has_name: number;
  has_window_title: number;
  role_filter: string | null;
  outcome: string;
  match_count: number;
  usable_count: number;
  visited: number | null;
  truncated: number;
  duration_ms: number;
  error_code: string | null;
  delivery_mode: string | null;
  context_chars: number | null;
  context_tokens: number | null;
  baseline_tokens: number | null;
  image_bytes: number | null;
  capture_ms: number | null;
  settle_ms: number | null;
  created_at: number;
};

function rowToRecord(row: RawEventRow): ComputerUseAxEventRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    ...(row.tool_call_id ? { toolCallId: row.tool_call_id } : {}),
    source: row.source as ComputerUseAxSource,
    action: row.action as ComputerUseAxAction,
    platform: row.platform,
    appName: row.app_name,
    appBundleId: row.app_bundle_id,
    appKind: row.app_kind as ComputerUseAxAppKind,
    hasRole: row.has_role === 1,
    hasName: row.has_name === 1,
    hasWindowTitle: row.has_window_title === 1,
    ...(row.role_filter ? { roleFilter: row.role_filter } : {}),
    outcome: row.outcome as ComputerUseAxOutcome,
    matchCount: Number(row.match_count) || 0,
    usableCount: Number(row.usable_count) || 0,
    ...(row.visited != null ? { visited: Number(row.visited) } : {}),
    truncated: row.truncated === 1,
    durationMs: Number(row.duration_ms) || 0,
    ...(row.error_code ? { errorCode: row.error_code } : {}),
    ...(row.delivery_mode ? { deliveryMode: row.delivery_mode } : {}),
    ...(row.context_chars != null ? { contextChars: Number(row.context_chars) } : {}),
    ...(row.context_tokens != null ? { contextTokens: Number(row.context_tokens) } : {}),
    ...(row.baseline_tokens != null ? { baselineTokens: Number(row.baseline_tokens) } : {}),
    ...(row.image_bytes != null ? { imageBytes: Number(row.image_bytes) } : {}),
    ...(row.capture_ms != null ? { captureMs: Number(row.capture_ms) } : {}),
    ...(row.settle_ms != null ? { settleMs: Number(row.settle_ms) } : {}),
    createdAt: Number(row.created_at) || 0,
  };
}

function buildFilter(
  options: ComputerUseAxQueryOptions,
  alias = "",
): { where: string; params: Array<string | number> } {
  const prefix = alias ? `${alias}.` : "";
  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (typeof options.sinceMs === "number" && Number.isFinite(options.sinceMs)) {
    clauses.push(`${prefix}created_at >= ?`);
    params.push(options.sinceMs);
  }
  if (typeof options.untilMs === "number" && Number.isFinite(options.untilMs)) {
    clauses.push(`${prefix}created_at <= ?`);
    params.push(options.untilMs);
  }
  if (options.platform?.trim()) {
    clauses.push(`${prefix}platform = ?`);
    params.push(options.platform.trim());
  }
  if (options.appKind) {
    clauses.push(`${prefix}app_kind = ?`);
    params.push(options.appKind);
  }
  if (options.action) {
    clauses.push(`${prefix}action = ?`);
    params.push(options.action);
  }
  if (options.sessionId?.trim()) {
    clauses.push(`${prefix}session_id = ?`);
    params.push(options.sessionId.trim());
  }
  return {
    where: clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "",
    params,
  };
}

export function insertComputerUseAxEvent(
  db: SessionDatabase,
  record: ComputerUseAxEventRecord,
): void {
  db.prepare(
    `INSERT INTO computer_use_ax_events (
      id, session_id, tool_call_id, source, action, platform,
      app_name, app_bundle_id, app_kind,
      has_role, has_name, has_window_title, role_filter,
      outcome, match_count, usable_count, visited, truncated,
      duration_ms, error_code, delivery_mode,
      context_chars, context_tokens, baseline_tokens,
      image_bytes, capture_ms, settle_ms, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    record.id,
    record.sessionId,
    record.toolCallId ?? null,
    record.source,
    record.action,
    record.platform,
    record.appName,
    record.appBundleId,
    record.appKind,
    record.hasRole ? 1 : 0,
    record.hasName ? 1 : 0,
    record.hasWindowTitle ? 1 : 0,
    record.roleFilter ?? null,
    record.outcome,
    record.matchCount,
    record.usableCount,
    record.visited ?? null,
    record.truncated ? 1 : 0,
    record.durationMs,
    record.errorCode ?? null,
    record.deliveryMode ?? null,
    record.contextChars ?? null,
    record.contextTokens ?? null,
    record.baselineTokens ?? null,
    record.imageBytes ?? null,
    record.captureMs ?? null,
    record.settleMs ?? null,
    record.createdAt,
  );
}

export function clearComputerUseAxEvents(db: SessionDatabase): number {
  const result = db.prepare(`DELETE FROM computer_use_ax_events`).run();
  return Number(result.changes) || 0;
}

export function listComputerUseAxEvents(
  db: SessionDatabase,
  options: ComputerUseAxQueryOptions & { limit?: number; offset?: number } = {},
): ComputerUseAxEventRecord[] {
  const { where, params } = buildFilter(options);
  const limit = Math.min(Math.max(options.limit ?? 100, 1), 1000);
  const offset = Math.max(options.offset ?? 0, 0);
  const rows = db
    .prepare(
      `SELECT * FROM computer_use_ax_events
       ${where}
       ORDER BY created_at DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset) as RawEventRow[];
  return rows.map(rowToRecord);
}

export function summarizeComputerUseAxEvents(
  db: SessionDatabase,
  options: ComputerUseAxQueryOptions = {},
): ComputerUseAxSummaryRow[] {
  const { where, params } = buildFilter(options);
  const rows = db
    .prepare(
      `SELECT
         platform,
         app_kind,
         action,
         COUNT(*) AS total,
         SUM(CASE WHEN outcome IN ('hit', 'hit_truncated') THEN 1 ELSE 0 END) AS hits,
         SUM(CASE WHEN outcome = 'hit' THEN 1 ELSE 0 END) AS strict_hits,
         SUM(CASE WHEN outcome IN ('empty', 'empty_truncated') THEN 1 ELSE 0 END) AS empty,
         SUM(CASE WHEN truncated = 1 THEN 1 ELSE 0 END) AS truncated,
         SUM(CASE WHEN outcome NOT IN ('hit', 'hit_truncated', 'empty', 'empty_truncated') THEN 1 ELSE 0 END) AS errors,
         SUM(match_count) AS total_matches,
         SUM(usable_count) AS usable_matches,
         AVG(visited) AS avg_visited,
         AVG(duration_ms) AS avg_duration_ms
       FROM computer_use_ax_events
       ${where}
       GROUP BY platform, app_kind, action
       ORDER BY total DESC, app_kind ASC, action ASC`,
    )
    .all(...params) as Array<{
    platform: string;
    app_kind: string;
    action: string;
    total: number;
    hits: number;
    strict_hits: number;
    empty: number;
    truncated: number;
    errors: number;
    total_matches: number;
    usable_matches: number;
    avg_visited: number | null;
    avg_duration_ms: number | null;
  }>;

  return rows.map((row) => {
    const total = Number(row.total) || 0;
    const hits = Number(row.hits) || 0;
    const strictHits = Number(row.strict_hits) || 0;
    return {
      platform: row.platform,
      appKind: row.app_kind as ComputerUseAxAppKind,
      action: row.action as ComputerUseAxAction,
      total,
      hits,
      strictHits,
      empty: Number(row.empty) || 0,
      truncated: Number(row.truncated) || 0,
      errors: Number(row.errors) || 0,
      hitRate: total > 0 ? hits / total : 0,
      strictHitRate: total > 0 ? strictHits / total : 0,
      totalMatches: Number(row.total_matches) || 0,
      usableMatches: Number(row.usable_matches) || 0,
      avgVisited: row.avg_visited == null ? null : Math.round(Number(row.avg_visited)),
      avgDurationMs: Math.round(Number(row.avg_duration_ms) || 0),
    };
  });
}

export function summarizeComputerUseAxByApp(
  db: SessionDatabase,
  options: ComputerUseAxQueryOptions & { limit?: number } = {},
): ComputerUseAxAppRow[] {
  const { where, params } = buildFilter(options);
  const limit = Math.min(Math.max(options.limit ?? 30, 1), 200);
  const rows = db
    .prepare(
      `SELECT
         platform,
         app_kind,
         app_name,
         app_bundle_id,
         COUNT(*) AS total,
         SUM(CASE WHEN outcome IN ('hit', 'hit_truncated') THEN 1 ELSE 0 END) AS hits,
         SUM(CASE WHEN outcome IN ('empty', 'empty_truncated') THEN 1 ELSE 0 END) AS empty,
         SUM(CASE WHEN truncated = 1 THEN 1 ELSE 0 END) AS truncated,
         SUM(CASE WHEN outcome NOT IN ('hit', 'hit_truncated', 'empty', 'empty_truncated') THEN 1 ELSE 0 END) AS errors,
         AVG(visited) AS avg_visited,
         AVG(duration_ms) AS avg_duration_ms
       FROM computer_use_ax_events
       ${where}
       GROUP BY platform, app_kind, app_name, app_bundle_id
       ORDER BY total DESC, app_name ASC
       LIMIT ?`,
    )
    .all(...params, limit) as Array<{
    platform: string;
    app_kind: string;
    app_name: string;
    app_bundle_id: string;
    total: number;
    hits: number;
    empty: number;
    truncated: number;
    errors: number;
    avg_visited: number | null;
    avg_duration_ms: number | null;
  }>;

  return rows.map((row) => {
    const total = Number(row.total) || 0;
    const hits = Number(row.hits) || 0;
    return {
      platform: row.platform,
      appKind: row.app_kind as ComputerUseAxAppKind,
      appName: row.app_name,
      appBundleId: row.app_bundle_id,
      total,
      hits,
      empty: Number(row.empty) || 0,
      truncated: Number(row.truncated) || 0,
      errors: Number(row.errors) || 0,
      hitRate: total > 0 ? hits / total : 0,
      avgVisited: row.avg_visited == null ? null : Math.round(Number(row.avg_visited)),
      avgDurationMs: Math.round(Number(row.avg_duration_ms) || 0),
    };
  });
}

const DEFAULT_FALLBACK_WINDOW_MS = 60_000;

/**
 * Measures how often a localization AX event (find / click / batch_click) is immediately
 * followed by a `computer_screen` call in the same session within `windowMs`.
 */
export function summarizeComputerUseAxFallback(
  db: SessionDatabase,
  options: ComputerUseAxQueryOptions & { windowMs?: number } = {},
): ComputerUseAxFallbackRow[] {
  const windowMs = Math.max(1_000, options.windowMs ?? DEFAULT_FALLBACK_WINDOW_MS);
  const { where, params } = buildFilter(options, "ax");
  const actionClause = options.action
    ? ""
    : `${where ? "AND" : "WHERE"} ax.action IN ('find', 'click', 'batch_click')`;

  const rows = db
    .prepare(
      `WITH ax_with_next AS (
         SELECT
           ax.app_kind,
           CASE
             WHEN ax.outcome IN ('hit', 'hit_truncated') THEN 'hit'
             ELSE 'miss_or_error'
           END AS outcome_group,
           (
             SELECT ti.name
             FROM tool_invocations ti
             WHERE ax.session_id != ''
               AND ti.session_id = ax.session_id
               AND (ax.tool_call_id IS NULL OR ti.tool_call_id != ax.tool_call_id)
               AND ti.started_at >= ax.created_at
               AND ti.started_at <= ax.created_at + ?
             ORDER BY ti.started_at ASC
             LIMIT 1
           ) AS next_tool
         FROM computer_use_ax_events ax
         ${where}
         ${actionClause}
       )
       SELECT
         app_kind,
         outcome_group,
         COUNT(*) AS total,
         SUM(CASE WHEN next_tool = 'computer_screen' THEN 1 ELSE 0 END) AS fallback_to_screen
       FROM ax_with_next
       GROUP BY app_kind, outcome_group
       ORDER BY app_kind ASC, outcome_group ASC`,
    )
    .all(windowMs, ...params) as Array<{
    app_kind: string;
    outcome_group: string;
    total: number;
    fallback_to_screen: number;
  }>;

  return rows.map((row) => {
    const total = Number(row.total) || 0;
    const fallback = Number(row.fallback_to_screen) || 0;
    return {
      appKind: row.app_kind as ComputerUseAxAppKind,
      outcomeGroup: row.outcome_group as "hit" | "miss_or_error",
      total,
      fallbackToScreen: fallback,
      fallbackRate: total > 0 ? fallback / total : 0,
    };
  });
}

type RawContextEventRow = {
  id: string;
  session_id: string;
  raw_ax_tables: number;
  kept_ax_tables: number;
  folded_ax_tables: number;
  raw_ax_chars: number;
  wire_ax_chars: number;
  raw_ax_tokens: number;
  wire_ax_tokens: number;
  saved_ax_tokens: number;
  total_wire_tokens: number;
  ax_share_pct: number;
  created_at: number;
};

function rowToContextRecord(row: RawContextEventRow): ComputerUseContextEventRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    rawAxTables: Number(row.raw_ax_tables) || 0,
    keptAxTables: Number(row.kept_ax_tables) || 0,
    foldedAxTables: Number(row.folded_ax_tables) || 0,
    rawAxChars: Number(row.raw_ax_chars) || 0,
    wireAxChars: Number(row.wire_ax_chars) || 0,
    rawAxTokens: Number(row.raw_ax_tokens) || 0,
    wireAxTokens: Number(row.wire_ax_tokens) || 0,
    savedAxTokens: Number(row.saved_ax_tokens) || 0,
    totalWireTokens: Number(row.total_wire_tokens) || 0,
    axSharePct: Number(row.ax_share_pct) || 0,
    createdAt: Number(row.created_at) || 0,
  };
}

export function insertComputerUseContextEvent(
  db: SessionDatabase,
  record: ComputerUseContextEventRecord,
): void {
  db.prepare(
    `INSERT INTO computer_use_context_events (
      id, session_id, raw_ax_tables, kept_ax_tables, folded_ax_tables,
      raw_ax_chars, wire_ax_chars, raw_ax_tokens, wire_ax_tokens, saved_ax_tokens,
      total_wire_tokens, ax_share_pct, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    record.id,
    record.sessionId,
    record.rawAxTables,
    record.keptAxTables,
    record.foldedAxTables,
    record.rawAxChars,
    record.wireAxChars,
    record.rawAxTokens,
    record.wireAxTokens,
    record.savedAxTokens,
    record.totalWireTokens,
    record.axSharePct,
    record.createdAt,
  );
}

export function clearComputerUseContextEvents(db: SessionDatabase): number {
  const result = db.prepare(`DELETE FROM computer_use_context_events`).run();
  return Number(result.changes) || 0;
}

export function listComputerUseContextEvents(
  db: SessionDatabase,
  options: { sinceMs?: number; untilMs?: number; sessionId?: string; limit?: number; offset?: number } = {},
): ComputerUseContextEventRecord[] {
  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (typeof options.sinceMs === "number" && Number.isFinite(options.sinceMs)) {
    clauses.push("created_at >= ?");
    params.push(options.sinceMs);
  }
  if (typeof options.untilMs === "number" && Number.isFinite(options.untilMs)) {
    clauses.push("created_at <= ?");
    params.push(options.untilMs);
  }
  if (options.sessionId?.trim()) {
    clauses.push("session_id = ?");
    params.push(options.sessionId.trim());
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const limit = Math.min(Math.max(options.limit ?? 100, 1), 1000);
  const offset = Math.max(options.offset ?? 0, 0);
  const rows = db
    .prepare(
      `SELECT * FROM computer_use_context_events
       ${where}
       ORDER BY created_at DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset) as RawContextEventRow[];
  return rows.map(rowToContextRecord);
}

export function summarizeComputerUseContextInflation(
  db: SessionDatabase,
  options: ComputerUseAxQueryOptions = {},
): ComputerUseContextInflationSummary {
  const { where, params } = buildFilter(options);
  const snapWhere = where
    ? `${where} AND action = 'snapshot'`
    : `WHERE action = 'snapshot'`;

  const snapRows = db
    .prepare(
      `SELECT
         platform,
         app_kind,
         COUNT(*) AS snapshots,
         AVG(usable_count) AS avg_elements,
         AVG(COALESCE(context_chars, 0)) AS avg_context_chars,
         AVG(COALESCE(context_tokens, 0)) AS avg_context_tokens,
         MAX(COALESCE(context_tokens, 0)) AS max_context_tokens,
         AVG(COALESCE(baseline_tokens, 0)) AS avg_baseline_tokens,
         AVG(CASE WHEN COALESCE(baseline_tokens, 0) > 0 THEN CAST(COALESCE(context_tokens, 0) AS REAL) / baseline_tokens ELSE 0 END) AS avg_inflation_ratio,
         AVG(duration_ms) AS avg_ax_duration_ms,
         AVG(capture_ms) AS avg_capture_ms,
         AVG(settle_ms) AS avg_settle_ms,
         AVG(image_bytes) AS avg_image_bytes
       FROM computer_use_ax_events
       ${snapWhere}
       GROUP BY platform, app_kind
       ORDER BY snapshots DESC, app_kind ASC`,
    )
    .all(...params) as Array<{
    platform: string;
    app_kind: string;
    snapshots: number;
    avg_elements: number | null;
    avg_context_chars: number | null;
    avg_context_tokens: number | null;
    max_context_tokens: number | null;
    avg_baseline_tokens: number | null;
    avg_inflation_ratio: number | null;
    avg_ax_duration_ms: number | null;
    avg_capture_ms: number | null;
    avg_settle_ms: number | null;
    avg_image_bytes: number | null;
  }>;

  const refWhere = where
    ? `${where} AND action IN ('act_ref', 'batch_act_ref')`
    : `WHERE action IN ('act_ref', 'batch_act_ref')`;

  const refRows = db
    .prepare(
      `SELECT
         platform,
         app_kind,
         COUNT(*) AS total,
         SUM(CASE WHEN delivery_mode = 'accessibility' THEN 1 ELSE 0 END) AS native_ax,
         SUM(CASE WHEN delivery_mode IN ('borrowed_fallback', 'borrowed') THEN 1 ELSE 0 END) AS borrowed_fallback,
         SUM(CASE WHEN outcome = 'stale' THEN 1 ELSE 0 END) AS stale,
         SUM(CASE WHEN outcome NOT IN ('hit', 'hit_truncated', 'stale') THEN 1 ELSE 0 END) AS errors,
         AVG(duration_ms) AS avg_duration_ms
       FROM computer_use_ax_events
       ${refWhere}
       GROUP BY platform, app_kind
       ORDER BY total DESC, app_kind ASC`,
    )
    .all(...params) as Array<{
    platform: string;
    app_kind: string;
    total: number;
    native_ax: number;
    borrowed_fallback: number;
    stale: number;
    errors: number;
    avg_duration_ms: number | null;
  }>;

  const ctxClauses: string[] = [];
  const ctxParams: Array<string | number> = [];
  if (typeof options.sinceMs === "number" && Number.isFinite(options.sinceMs)) {
    ctxClauses.push("created_at >= ?");
    ctxParams.push(options.sinceMs);
  }
  if (typeof options.untilMs === "number" && Number.isFinite(options.untilMs)) {
    ctxClauses.push("created_at <= ?");
    ctxParams.push(options.untilMs);
  }
  if (options.sessionId?.trim()) {
    ctxClauses.push("session_id = ?");
    ctxParams.push(options.sessionId.trim());
  }
  const ctxWhere = ctxClauses.length > 0 ? `WHERE ${ctxClauses.join(" AND ")}` : "";

  const wireRow = db
    .prepare(
      `SELECT
         COUNT(*) AS turns,
         AVG(raw_ax_tables) AS avg_raw_tables,
         AVG(kept_ax_tables) AS avg_kept_tables,
         AVG(folded_ax_tables) AS avg_folded_tables,
         AVG(raw_ax_tokens) AS avg_raw_tokens,
         AVG(wire_ax_tokens) AS avg_wire_tokens,
         MAX(wire_ax_tokens) AS max_wire_tokens,
         AVG(saved_ax_tokens) AS avg_saved_tokens,
         SUM(raw_ax_tokens) AS total_raw_tokens,
         SUM(wire_ax_tokens) AS total_wire_tokens_sum,
         SUM(saved_ax_tokens) AS total_saved_tokens,
         AVG(total_wire_tokens) AS avg_total_wire_tokens,
         AVG(ax_share_pct) AS avg_ax_share_pct,
         MAX(ax_share_pct) AS max_ax_share_pct
       FROM computer_use_context_events
       ${ctxWhere}`,
    )
    .get(...ctxParams) as {
    turns: number;
    avg_raw_tables: number | null;
    avg_kept_tables: number | null;
    avg_folded_tables: number | null;
    avg_raw_tokens: number | null;
    avg_wire_tokens: number | null;
    max_wire_tokens: number | null;
    avg_saved_tokens: number | null;
    total_raw_tokens: number | null;
    total_wire_tokens_sum: number | null;
    total_saved_tokens: number | null;
    avg_total_wire_tokens: number | null;
    avg_ax_share_pct: number | null;
    max_ax_share_pct: number | null;
  } | undefined;

  const totalRawAxTokens = Number(wireRow?.total_raw_tokens) || 0;
  const totalSavedAxTokens = Number(wireRow?.total_saved_tokens) || 0;

  return {
    snapshots: snapRows.map((row) => ({
      platform: row.platform,
      appKind: row.app_kind as ComputerUseAxAppKind,
      snapshots: Number(row.snapshots) || 0,
      avgElements: Math.round(Number(row.avg_elements) || 0),
      avgContextChars: Math.round(Number(row.avg_context_chars) || 0),
      avgContextTokens: Math.round(Number(row.avg_context_tokens) || 0),
      maxContextTokens: Math.round(Number(row.max_context_tokens) || 0),
      avgBaselineTokens: Math.round(Number(row.avg_baseline_tokens) || 0),
      avgInflationRatio: Math.round((Number(row.avg_inflation_ratio) || 0) * 1000) / 1000,
      avgAxDurationMs: Math.round(Number(row.avg_ax_duration_ms) || 0),
      avgCaptureMs: row.avg_capture_ms == null ? null : Math.round(Number(row.avg_capture_ms)),
      avgSettleMs: row.avg_settle_ms == null ? null : Math.round(Number(row.avg_settle_ms)),
      avgImageBytes: row.avg_image_bytes == null ? null : Math.round(Number(row.avg_image_bytes)),
    })),
    nativeRefActions: refRows.map((row) => {
      const total = Number(row.total) || 0;
      const nativeAccessibility = Number(row.native_ax) || 0;
      return {
        platform: row.platform,
        appKind: row.app_kind as ComputerUseAxAppKind,
        total,
        nativeAccessibility,
        borrowedFallback: Number(row.borrowed_fallback) || 0,
        stale: Number(row.stale) || 0,
        errors: Number(row.errors) || 0,
        nativeRate: total > 0 ? nativeAccessibility / total : 0,
        avgDurationMs: Math.round(Number(row.avg_duration_ms) || 0),
      };
    }),
    wire: {
      turns: Number(wireRow?.turns) || 0,
      avgRawAxTables: Math.round((Number(wireRow?.avg_raw_tables) || 0) * 100) / 100,
      avgKeptAxTables: Math.round((Number(wireRow?.avg_kept_tables) || 0) * 100) / 100,
      avgFoldedAxTables: Math.round((Number(wireRow?.avg_folded_tables) || 0) * 100) / 100,
      avgRawAxTokens: Math.round(Number(wireRow?.avg_raw_tokens) || 0),
      avgWireAxTokens: Math.round(Number(wireRow?.avg_wire_tokens) || 0),
      maxWireAxTokens: Math.round(Number(wireRow?.max_wire_tokens) || 0),
      avgSavedAxTokens: Math.round(Number(wireRow?.avg_saved_tokens) || 0),
      totalRawAxTokens,
      totalWireAxTokens: Number(wireRow?.total_wire_tokens_sum) || 0,
      totalSavedAxTokens,
      foldingSavingsRate: totalRawAxTokens > 0 ? totalSavedAxTokens / totalRawAxTokens : 0,
      avgTotalWireTokens: Math.round(Number(wireRow?.avg_total_wire_tokens) || 0),
      avgAxSharePct: Math.round((Number(wireRow?.avg_ax_share_pct) || 0) * 1000) / 1000,
      maxAxSharePct: Math.round((Number(wireRow?.max_ax_share_pct) || 0) * 1000) / 1000,
    },
  };
}
