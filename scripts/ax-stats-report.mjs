#!/usr/bin/env node
/**
 * Read-only Computer Use AX tree hit-rate report.
 *
 * Always copies the target SQLite database (+ -wal/-shm sidecars) into a
 * temporary directory before querying, so the live app database is never
 * opened or modified.
 *
 * Usage:
 *   node scripts/ax-stats-report.mjs
 *   node scripts/ax-stats-report.mjs --days 7
 *   node scripts/ax-stats-report.mjs --db /path/to/sessions.sqlite --json
 *   node scripts/ax-stats-report.mjs --include-legacy
 */

import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

function defaultDbPath() {
  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Application Support", "jellybot", "sessions.sqlite");
  }
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || join(homedir(), "AppData", "Roaming");
    return join(appData, "jellybot", "sessions.sqlite");
  }
  return join(homedir(), ".config", "jellybot", "sessions.sqlite");
}

function parseArgs(argv) {
  const opts = {
    dbPath: defaultDbPath(),
    days: null,
    platform: null,
    json: false,
    includeLegacy: false,
    fallbackWindowMs: 60_000,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--db" && argv[i + 1]) {
      opts.dbPath = resolve(argv[++i]);
    } else if (arg === "--days" && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (!Number.isFinite(n) || n <= 0) {
        throw new Error(`Invalid --days value: ${argv[i]}`);
      }
      opts.days = n;
    } else if (arg === "--platform" && argv[i + 1]) {
      opts.platform = String(argv[++i]).trim().toLowerCase();
    } else if (arg === "--json") {
      opts.json = true;
    } else if (arg === "--include-legacy") {
      opts.includeLegacy = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        [
          "Usage: node scripts/ax-stats-report.mjs [options]",
          "",
          "Options:",
          "  --db <path>        Path to sessions.sqlite (defaults to local JellyBot DB)",
          "  --days <n>         Trailing N days window (default: all-time)",
          "  --platform <p>     Filter platform (macos | windows)",
          "  --include-legacy   Also parse legacy retained messages transcripts",
          "  --json             Output structured JSON",
        ].join("\n"),
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

function copyDbToTemp(srcPath) {
  if (!existsSync(srcPath)) {
    throw new Error(`Database not found: ${srcPath}`);
  }
  const dir = mkdtempSync(join(tmpdir(), "jellybot-ax-report-"));
  const dstPath = join(dir, "sessions.sqlite");
  copyFileSync(srcPath, dstPath);
  for (const suffix of ["-wal", "-shm"]) {
    const sidecar = `${srcPath}${suffix}`;
    if (existsSync(sidecar)) {
      copyFileSync(sidecar, `${dstPath}${suffix}`);
    }
  }
  return { dir, dbPath: dstPath };
}

function tableExists(db, name) {
  const row = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(name);
  return Boolean(row);
}

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function pct(num, den) {
  if (!den) return "0.0%";
  return `${((100 * num) / den).toFixed(1)}%`;
}

function pad(str, width, alignRight = false) {
  const text = String(str);
  if (text.length >= width) return text;
  const gap = " ".repeat(width - text.length);
  return alignRight ? `${gap}${text}` : `${text}${gap}`;
}

function formatTable(headers, rows, rightAlignCols = new Set()) {
  const widths = headers.map((h, idx) =>
    Math.max(h.length, ...rows.map((r) => String(r[idx] ?? "").length)),
  );
  const sep = widths.map((w) => "-".repeat(w)).join("  ");
  const lines = [
    headers.map((h, i) => pad(h, widths[i], rightAlignCols.has(i))).join("  "),
    sep,
    ...rows.map((r) => r.map((v, i) => pad(v ?? "", widths[i], rightAlignCols.has(i))).join("  ")),
  ];
  return lines.join("\n");
}

function tableHasColumn(db, table, column) {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all();
  return rows.some((r) => r.name === column);
}

function queryContextInflation(db, opts) {
  const sinceMs = opts.days != null ? Math.floor(Date.now() - opts.days * 86_400_000) : null;
  const axClauses = [];
  const axParams = [];
  if (sinceMs != null) {
    axClauses.push("created_at >= ?");
    axParams.push(sinceMs);
  }
  if (opts.platform) {
    axClauses.push("platform = ?");
    axParams.push(opts.platform);
  }
  const hasV32Cols =
    tableExists(db, "computer_use_ax_events") &&
    tableHasColumn(db, "computer_use_ax_events", "context_tokens");

  const snapshots = hasV32Cols
    ? db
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
           WHERE action = 'snapshot'${axClauses.length ? ` AND ${axClauses.join(" AND ")}` : ""}
           GROUP BY platform, app_kind
           ORDER BY snapshots DESC, app_kind ASC`,
        )
        .all(...axParams)
        .map((r) => ({
          platform: r.platform,
          appKind: r.app_kind,
          snapshots: Number(r.snapshots) || 0,
          avgElements: Math.round(Number(r.avg_elements) || 0),
          avgContextChars: Math.round(Number(r.avg_context_chars) || 0),
          avgContextTokens: Math.round(Number(r.avg_context_tokens) || 0),
          maxContextTokens: Math.round(Number(r.max_context_tokens) || 0),
          avgBaselineTokens: Math.round(Number(r.avg_baseline_tokens) || 0),
          avgInflationRatio: Math.round((Number(r.avg_inflation_ratio) || 0) * 1000) / 1000,
          avgAxDurationMs: Math.round(Number(r.avg_ax_duration_ms) || 0),
          avgCaptureMs: r.avg_capture_ms == null ? null : Math.round(Number(r.avg_capture_ms)),
          avgSettleMs: r.avg_settle_ms == null ? null : Math.round(Number(r.avg_settle_ms)),
          avgImageBytes: r.avg_image_bytes == null ? null : Math.round(Number(r.avg_image_bytes)),
        }))
    : [];

  const nativeRefActions = hasV32Cols
    ? db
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
           WHERE action IN ('act_ref', 'batch_act_ref')${axClauses.length ? ` AND ${axClauses.join(" AND ")}` : ""}
           GROUP BY platform, app_kind
           ORDER BY total DESC, app_kind ASC`,
        )
        .all(...axParams)
        .map((r) => {
          const total = Number(r.total) || 0;
          const nativeAccessibility = Number(r.native_ax) || 0;
          return {
            platform: r.platform,
            appKind: r.app_kind,
            total,
            nativeAccessibility,
            borrowedFallback: Number(r.borrowed_fallback) || 0,
            stale: Number(r.stale) || 0,
            errors: Number(r.errors) || 0,
            nativeRate: total > 0 ? nativeAccessibility / total : 0,
            avgDurationMs: Math.round(Number(r.avg_duration_ms) || 0),
          };
        })
    : [];

  let wire = {
    available: false,
    turns: 0,
    avgRawAxTables: 0,
    avgKeptAxTables: 0,
    avgFoldedAxTables: 0,
    avgRawAxTokens: 0,
    avgWireAxTokens: 0,
    maxWireAxTokens: 0,
    avgSavedAxTokens: 0,
    totalRawAxTokens: 0,
    totalWireAxTokens: 0,
    totalSavedAxTokens: 0,
    foldingSavingsRate: 0,
    avgTotalWireTokens: 0,
    avgAxSharePct: 0,
    maxAxSharePct: 0,
  };
  if (tableExists(db, "computer_use_context_events")) {
    const ctxWhere = sinceMs != null ? "WHERE created_at >= ?" : "";
    const ctxParams = sinceMs != null ? [sinceMs] : [];
    const row = db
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
      .get(...ctxParams);
    const totalRawAxTokens = Number(row?.total_raw_tokens) || 0;
    const totalSavedAxTokens = Number(row?.total_saved_tokens) || 0;
    wire = {
      available: true,
      turns: Number(row?.turns) || 0,
      avgRawAxTables: Math.round((Number(row?.avg_raw_tables) || 0) * 100) / 100,
      avgKeptAxTables: Math.round((Number(row?.avg_kept_tables) || 0) * 100) / 100,
      avgFoldedAxTables: Math.round((Number(row?.avg_folded_tables) || 0) * 100) / 100,
      avgRawAxTokens: Math.round(Number(row?.avg_raw_tokens) || 0),
      avgWireAxTokens: Math.round(Number(row?.avg_wire_tokens) || 0),
      maxWireAxTokens: Math.round(Number(row?.max_wire_tokens) || 0),
      avgSavedAxTokens: Math.round(Number(row?.avg_saved_tokens) || 0),
      totalRawAxTokens,
      totalWireAxTokens: Number(row?.total_wire_tokens_sum) || 0,
      totalSavedAxTokens,
      foldingSavingsRate: totalRawAxTokens > 0 ? totalSavedAxTokens / totalRawAxTokens : 0,
      avgTotalWireTokens: Math.round(Number(row?.avg_total_wire_tokens) || 0),
      avgAxSharePct: Math.round((Number(row?.avg_ax_share_pct) || 0) * 1000) / 1000,
      maxAxSharePct: Math.round((Number(row?.max_ax_share_pct) || 0) * 1000) / 1000,
    };
  }

  return { available: hasV32Cols || wire.available, snapshots, nativeRefActions, wire };
}

function queryAxTelemetry(db, opts) {
  if (!tableExists(db, "computer_use_ax_events")) {
    return { available: false, total: 0 };
  }
  const clauses = [];
  const params = [];
  const sinceMs = opts.days != null ? Date.now() - opts.days * 86_400_000 : null;
  if (sinceMs != null) {
    clauses.push("created_at >= ?");
    params.push(Math.floor(sinceMs));
  }
  if (opts.platform) {
    clauses.push("platform = ?");
    params.push(opts.platform);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";

  const overall = db
    .prepare(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN outcome IN ('hit', 'hit_truncated') THEN 1 ELSE 0 END) AS hits,
         SUM(CASE WHEN outcome = 'hit' THEN 1 ELSE 0 END) AS strict_hits,
         SUM(CASE WHEN outcome IN ('empty', 'empty_truncated') THEN 1 ELSE 0 END) AS empty,
         SUM(CASE WHEN truncated = 1 THEN 1 ELSE 0 END) AS truncated,
         SUM(CASE WHEN outcome NOT IN ('hit', 'hit_truncated', 'empty', 'empty_truncated') THEN 1 ELSE 0 END) AS errors,
         SUM(match_count) AS total_matches,
         SUM(usable_count) AS usable_matches,
         AVG(visited) AS avg_visited,
         AVG(duration_ms) AS avg_duration_ms,
         MIN(created_at) AS first_at,
         MAX(created_at) AS last_at
       FROM computer_use_ax_events
       ${where}`,
    )
    .get(...params);

  const total = Number(overall?.total) || 0;
  if (total === 0) {
    return { available: true, total: 0 };
  }

  const durations = db
    .prepare(`SELECT duration_ms FROM computer_use_ax_events ${where} ORDER BY duration_ms ASC`)
    .all(...params)
    .map((r) => Number(r.duration_ms) || 0);

  const byKind = db
    .prepare(
      `SELECT
         platform,
         app_kind,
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
       GROUP BY platform, app_kind
       ORDER BY total DESC, app_kind ASC`,
    )
    .all(...params);

  const byAction = db
    .prepare(
      `SELECT
         action,
         COUNT(*) AS total,
         SUM(CASE WHEN outcome IN ('hit', 'hit_truncated') THEN 1 ELSE 0 END) AS hits,
         SUM(CASE WHEN outcome = 'hit' THEN 1 ELSE 0 END) AS strict_hits,
         SUM(CASE WHEN outcome IN ('empty', 'empty_truncated') THEN 1 ELSE 0 END) AS empty,
         SUM(CASE WHEN truncated = 1 THEN 1 ELSE 0 END) AS truncated,
         SUM(CASE WHEN outcome NOT IN ('hit', 'hit_truncated', 'empty', 'empty_truncated') THEN 1 ELSE 0 END) AS errors,
         AVG(visited) AS avg_visited,
         AVG(duration_ms) AS avg_duration_ms
       FROM computer_use_ax_events
       ${where}
       GROUP BY action
       ORDER BY total DESC, action ASC`,
    )
    .all(...params);

  const byApp = db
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
       LIMIT 25`,
    )
    .all(...params);

  const fallbackWhere = clauses.length > 0
    ? `WHERE ${clauses.map((c) => `ax.${c}`).join(" AND ")} AND ax.action IN ('find', 'click', 'batch_click')`
    : `WHERE ax.action IN ('find', 'click', 'batch_click')`;

  const fallback = tableExists(db, "tool_invocations")
    ? db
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
             ${fallbackWhere}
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
        .all(opts.fallbackWindowMs, ...params)
    : [];

  return {
    available: true,
    total,
    overall: {
      total,
      hits: Number(overall.hits) || 0,
      strictHits: Number(overall.strict_hits) || 0,
      empty: Number(overall.empty) || 0,
      truncated: Number(overall.truncated) || 0,
      errors: Number(overall.errors) || 0,
      hitRate: (Number(overall.hits) || 0) / total,
      strictHitRate: (Number(overall.strict_hits) || 0) / total,
      totalMatches: Number(overall.total_matches) || 0,
      usableMatches: Number(overall.usable_matches) || 0,
      avgVisited: overall.avg_visited == null ? null : Math.round(Number(overall.avg_visited)),
      avgDurationMs: Math.round(Number(overall.avg_duration_ms) || 0),
      p95DurationMs: percentile(durations, 95),
      firstAt: overall.first_at ? new Date(Number(overall.first_at)).toISOString() : null,
      lastAt: overall.last_at ? new Date(Number(overall.last_at)).toISOString() : null,
    },
    byKind: byKind.map((r) => ({
      platform: r.platform,
      appKind: r.app_kind,
      total: Number(r.total) || 0,
      hits: Number(r.hits) || 0,
      strictHits: Number(r.strict_hits) || 0,
      empty: Number(r.empty) || 0,
      truncated: Number(r.truncated) || 0,
      errors: Number(r.errors) || 0,
      hitRate: (Number(r.hits) || 0) / Math.max(1, Number(r.total) || 0),
      totalMatches: Number(r.total_matches) || 0,
      usableMatches: Number(r.usable_matches) || 0,
      avgVisited: r.avg_visited == null ? null : Math.round(Number(r.avg_visited)),
      avgDurationMs: Math.round(Number(r.avg_duration_ms) || 0),
    })),
    byAction: byAction.map((r) => ({
      action: r.action,
      total: Number(r.total) || 0,
      hits: Number(r.hits) || 0,
      strictHits: Number(r.strict_hits) || 0,
      empty: Number(r.empty) || 0,
      truncated: Number(r.truncated) || 0,
      errors: Number(r.errors) || 0,
      hitRate: (Number(r.hits) || 0) / Math.max(1, Number(r.total) || 0),
      avgVisited: r.avg_visited == null ? null : Math.round(Number(r.avg_visited)),
      avgDurationMs: Math.round(Number(r.avg_duration_ms) || 0),
    })),
    byApp: byApp.map((r) => ({
      platform: r.platform,
      appKind: r.app_kind,
      appName: r.app_name || r.app_bundle_id || "(unknown)",
      appBundleId: r.app_bundle_id || "",
      total: Number(r.total) || 0,
      hits: Number(r.hits) || 0,
      empty: Number(r.empty) || 0,
      truncated: Number(r.truncated) || 0,
      errors: Number(r.errors) || 0,
      hitRate: (Number(r.hits) || 0) / Math.max(1, Number(r.total) || 0),
      avgVisited: r.avg_visited == null ? null : Math.round(Number(r.avg_visited)),
      avgDurationMs: Math.round(Number(r.avg_duration_ms) || 0),
    })),
    fallback: fallback.map((r) => ({
      appKind: r.app_kind,
      outcomeGroup: r.outcome_group,
      total: Number(r.total) || 0,
      fallbackToScreen: Number(r.fallback_to_screen) || 0,
      fallbackRate: (Number(r.fallback_to_screen) || 0) / Math.max(1, Number(r.total) || 0),
    })),
  };
}

function classifyLegacyApp(name, bundle) {
  const s = `${name || ""} ${bundle || ""}`.toLowerCase();
  if (/chrome|chromium|safari|firefox|edge|msedge|brave|vivaldi|opera|webkit|\barc\b/.test(s)) {
    return "browser";
  }
  if (/vscode|vs code|cursor|windsurf|notion|slack|discord|lark|feishu|飞书|dingtalk|钉钉|wechat|weixin|微信|wecom|wxwork|企业微信|figma|obsidian|spotify|electron|todesktop|larry agent|jellybot/.test(s)) {
    return "electron";
  }
  if (s.includes("com.apple.") || /system settings|finder|music|notes|mail|calendar|terminal|xcode|preview|calculator|dock/.test(s)) {
    return "native";
  }
  return "other";
}

function queryLegacyTranscripts(db, opts) {
  if (!tableExists(db, "tool_invocations") || !tableExists(db, "messages")) {
    return null;
  }
  const sinceMs = opts.days != null ? Math.floor(Date.now() - opts.days * 86_400_000) : null;
  const where = sinceMs != null ? "WHERE name = 'computer_ui' AND started_at >= ?" : "WHERE name = 'computer_ui'";
  const uiCalls = db
    .prepare(`SELECT session_id, tool_call_id, status, duration_ms FROM tool_invocations ${where} ORDER BY started_at ASC`)
    .all(...(sinceMs != null ? [sinceMs] : []));

  const sessionIds = [...new Set(uiCalls.map((r) => r.session_id))];
  const callArgsById = new Map();
  const resultById = new Map();
  const nextToolByCallId = new Map();

  for (const sid of sessionIds) {
    const msgs = db
      .prepare(`SELECT role, tool_call_id, parts FROM messages WHERE session_id = ? ORDER BY position ASC`)
      .all(sid);
    if (msgs.length === 0) continue;
    const seq = [];
    for (const msg of msgs) {
      let parts;
      try {
        parts = JSON.parse(msg.parts);
      } catch {
        continue;
      }
      if (!Array.isArray(parts)) continue;
      for (const p of parts) {
        if (!p || typeof p !== "object") continue;
        if (p.type === "tool_call") {
          const tcid = p.toolCallId || p.id;
          let tname = p.name;
          let targs = p.arguments;
          if (typeof targs === "string") {
            try {
              targs = JSON.parse(targs);
            } catch {
              targs = {};
            }
          }
          targs = targs && typeof targs === "object" ? targs : {};
          if (tname === "tool_call" && typeof targs.name === "string") {
            tname = targs.name;
            let inner = targs.arguments;
            if (typeof inner === "string") {
              try {
                inner = JSON.parse(inner);
              } catch {
                inner = {};
              }
            }
            targs = inner && typeof inner === "object" ? inner : {};
          }
          if (tcid) {
            callArgsById.set(tcid, { name: tname, args: targs });
            seq.push({ tcid, name: tname });
          }
        } else if (p.type === "tool_result") {
          const tcid = p.toolCallId || msg.tool_call_id;
          const text = Array.isArray(p.content)
            ? p.content.filter((c) => c && c.type === "text").map((c) => c.text || "").join("")
            : "";
          if (tcid) resultById.set(tcid, text);
        }
      }
    }
    for (let i = 0; i < seq.length - 1; i += 1) {
      nextToolByCallId.set(seq[i].tcid, seq[i + 1].name);
    }
  }

  const findBuckets = new Map();
  let retainedFindTotal = 0;
  let retainedFindHits = 0;
  let retainedFindEmpty = 0;
  let emptyFallbackToScreen = 0;

  for (const row of uiCalls) {
    const call = callArgsById.get(row.tool_call_id);
    if (!call || call.args?.action !== "find") continue;
    const raw = resultById.get(row.tool_call_id) || "";
    let parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
    const appName = parsed?.app?.name || String(call.args.app || "");
    const bundleId = parsed?.app?.bundle_id || "";
    const kind = classifyLegacyApp(appName, bundleId);
    const key = `${kind}|${appName || bundleId || "(unknown)"}`;
    const bucket = findBuckets.get(key) || {
      appKind: kind,
      appName: appName || bundleId || "(unknown)",
      total: 0,
      hits: 0,
      empty: 0,
      truncated: 0,
      errors: 0,
    };
    bucket.total += 1;
    retainedFindTotal += 1;
    if (row.status !== "success" || !parsed) {
      bucket.errors += 1;
    } else {
      const count = Number(parsed.count) || 0;
      if (parsed.truncated === true) bucket.truncated += 1;
      if (count > 0) {
        bucket.hits += 1;
        retainedFindHits += 1;
      } else {
        bucket.empty += 1;
        retainedFindEmpty += 1;
        if (nextToolByCallId.get(row.tool_call_id) === "computer_screen") {
          emptyFallbackToScreen += 1;
        }
      }
    }
    findBuckets.set(key, bucket);
  }

  return {
    totalUiInvocations: uiCalls.length,
    retainedFindTotal,
    retainedFindHits,
    retainedFindEmpty,
    retainedFindHitRate: retainedFindTotal > 0 ? retainedFindHits / retainedFindTotal : 0,
    emptyFallbackToScreen,
    emptyFallbackRate: retainedFindEmpty > 0 ? emptyFallbackToScreen / retainedFindEmpty : 0,
    byApp: [...findBuckets.values()].sort((a, b) => b.total - a.total),
  };
}

function printTextReport(opts, telemetry, legacy, contextInflation) {
  console.log("=== Computer Use AX Tree Success Report ===");
  console.log(`Source DB : ${opts.dbPath} (queried via read-only temp copy)`);
  console.log(`Window    : ${opts.days != null ? `trailing ${opts.days}d` : "all-time"}${opts.platform ? ` | platform=${opts.platform}` : ""}`);
  console.log("");

  if (!telemetry.available) {
    console.log("Telemetry table `computer_use_ax_events` is not present yet (pre-v30 DB).");
  } else if (telemetry.total === 0) {
    console.log("Telemetry table `computer_use_ax_events` has 0 rows in the selected window.");
  } else {
    const o = telemetry.overall;
    console.log(
      [
        `Total AX lookups : ${o.total} (${o.firstAt?.slice(0, 19).replace("T", " ")} .. ${o.lastAt?.slice(0, 19).replace("T", " ")})`,
        `Hit rate         : ${pct(o.hits, o.total)} (${o.hits}/${o.total}) | strict non-truncated: ${pct(o.strictHits, o.total)} (${o.strictHits}/${o.total})`,
        `Empty / Truncated: empty ${pct(o.empty, o.total)} (${o.empty}) | truncated ${pct(o.truncated, o.total)} (${o.truncated}) | errors ${pct(o.errors, o.total)} (${o.errors})`,
        `Usable matches   : ${pct(o.usableMatches, o.totalMatches)} (${o.usableMatches}/${o.totalMatches} returned matches have non-empty name & frame)`,
        `Latency / Nodes  : avg ${o.avgDurationMs}ms | p95 ${o.p95DurationMs ?? "-"}ms | avg visited ${o.avgVisited ?? "-"}`,
      ].join("\n"),
    );

    console.log("\n-- By Platform & App Kind --");
    console.log(
      formatTable(
        ["Platform", "AppKind", "Total", "Hits", "HitRate", "Empty", "Trunc", "Err", "Usable%", "AvgVis", "AvgMs"],
        telemetry.byKind.map((r) => [
          r.platform,
          r.appKind,
          r.total,
          r.hits,
          pct(r.hits, r.total),
          r.empty,
          r.truncated,
          r.errors,
          pct(r.usableMatches, r.totalMatches),
          r.avgVisited ?? "-",
          r.avgDurationMs,
        ]),
        new Set([2, 3, 4, 5, 6, 7, 8, 9, 10]),
      ),
    );

    console.log("\n-- By Action --");
    console.log(
      formatTable(
        ["Action", "Total", "Hits", "HitRate", "Empty", "Trunc", "Err", "AvgVis", "AvgMs"],
        telemetry.byAction.map((r) => [
          r.action,
          r.total,
          r.hits,
          pct(r.hits, r.total),
          r.empty,
          r.truncated,
          r.errors,
          r.avgVisited ?? "-",
          r.avgDurationMs,
        ]),
        new Set([1, 2, 3, 4, 5, 6, 7, 8]),
      ),
    );

    console.log("\n-- Top Apps --");
    console.log(
      formatTable(
        ["Platform", "Kind", "App", "Total", "Hits", "HitRate", "Empty", "Trunc", "Err", "AvgVis", "AvgMs"],
        telemetry.byApp.map((r) => [
          r.platform,
          r.appKind,
          r.appName,
          r.total,
          r.hits,
          pct(r.hits, r.total),
          r.empty,
          r.truncated,
          r.errors,
          r.avgVisited ?? "-",
          r.avgDurationMs,
        ]),
        new Set([3, 4, 5, 6, 7, 8, 9, 10]),
      ),
    );

    if (telemetry.fallback.length > 0) {
      console.log("\n-- AX -> computer_screen Fallback Rate (within 60s) --");
      console.log(
        formatTable(
          ["AppKind", "AXOutcome", "Total", "FallbackToScreen", "FallbackRate"],
          telemetry.fallback.map((r) => [
            r.appKind,
            r.outcomeGroup,
            r.total,
            r.fallbackToScreen,
            pct(r.fallbackToScreen, r.total),
          ]),
          new Set([2, 3, 4]),
        ),
      );
    }
  }

  if (contextInflation?.available) {
    console.log("\n=== Single-Window AX Context Inflation & Native Ref Execution ===");
    if (contextInflation.snapshots.length > 0) {
      console.log("\n-- Per-Observation Single-Window AX Snapshot Overhead --");
      console.log(
        formatTable(
          ["Platform", "AppKind", "Snaps", "AvgEls", "AvgTok", "MaxTok", "BaseTok", "Ax/Base", "AxMs", "CapMs", "SettleMs", "ImgKB"],
          contextInflation.snapshots.map((r) => [
            r.platform,
            r.appKind,
            r.snapshots,
            r.avgElements,
            r.avgContextTokens,
            r.maxContextTokens,
            r.avgBaselineTokens,
            `${(r.avgInflationRatio * 100).toFixed(0)}%`,
            r.avgAxDurationMs,
            r.avgCaptureMs ?? "-",
            r.avgSettleMs ?? "-",
            r.avgImageBytes != null ? Math.round(r.avgImageBytes / 1024) : "-",
          ]),
          new Set([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
        ),
      );
    }
    if (contextInflation.nativeRefActions.length > 0) {
      console.log("\n-- Native #N Ref Action Delivery --");
      console.log(
        formatTable(
          ["Platform", "AppKind", "Total", "NativeAX", "Fallback", "Stale", "Err", "Native%", "AvgMs"],
          contextInflation.nativeRefActions.map((r) => [
            r.platform,
            r.appKind,
            r.total,
            r.nativeAccessibility,
            r.borrowedFallback,
            r.stale,
            r.errors,
            pct(r.nativeAccessibility, r.total),
            r.avgDurationMs,
          ]),
          new Set([2, 3, 4, 5, 6, 7, 8]),
        ),
      );
    }
    if (contextInflation.wire.turns > 0) {
      const w = contextInflation.wire;
      console.log("\n-- Live LLM Prompt Wire Context Inflation (with AX Table Folding) --");
      console.log(
        [
          `LLM turns w/ AX  : ${w.turns} | avg tables raw=${w.avgRawAxTables} kept=${w.avgKeptAxTables} folded=${w.avgFoldedAxTables}`,
          `AX tokens / turn : raw avg ${w.avgRawAxTokens} -> wire avg ${w.avgWireAxTokens} (max ${w.maxWireAxTokens}) | saved ${w.avgSavedAxTokens}/turn (${pct(w.totalSavedAxTokens, w.totalRawAxTokens)})`,
          `Prompt share     : avg ${(w.avgAxSharePct * 100).toFixed(2)}% | max ${(w.maxAxSharePct * 100).toFixed(2)}% (avg total wire prompt ${w.avgTotalWireTokens} tokens)`,
        ].join("\n"),
      );
    }
  }

  if (legacy) {
    console.log("\n=== Legacy Retained Transcripts (computer_ui find, pre-v30) ===");
    console.log(
      `Total computer_ui calls: ${legacy.totalUiInvocations} | retained find calls: ${legacy.retainedFindTotal} | hit: ${legacy.retainedFindHits} (${pct(legacy.retainedFindHits, legacy.retainedFindTotal)}) | empty: ${legacy.retainedFindEmpty} | empty->screen fallback: ${legacy.emptyFallbackToScreen}/${legacy.retainedFindEmpty} (${pct(legacy.emptyFallbackToScreen, legacy.retainedFindEmpty)})`,
    );
    if (legacy.byApp.length > 0) {
      console.log("");
      console.log(
        formatTable(
          ["Kind", "App", "Find", "Hits", "HitRate", "Empty", "Trunc", "Err"],
          legacy.byApp.map((r) => [
            r.appKind,
            r.appName,
            r.total,
            r.hits,
            pct(r.hits, r.total),
            r.empty,
            r.truncated,
            r.errors,
          ]),
          new Set([2, 3, 4, 5, 6, 7]),
        ),
      );
    }
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const temp = copyDbToTemp(opts.dbPath);
  try {
    const db = new DatabaseSync(temp.dbPath);
    try {
      const telemetry = queryAxTelemetry(db, opts);
      const contextInflation = queryContextInflation(db, opts);
      const shouldQueryLegacy = opts.includeLegacy || !telemetry.available || telemetry.total === 0;
      const legacy = shouldQueryLegacy ? queryLegacyTranscripts(db, opts) : null;
      if (opts.json) {
        console.log(JSON.stringify({ dbPath: opts.dbPath, days: opts.days, platform: opts.platform, telemetry, contextInflation, legacy }, null, 2));
      } else {
        printTextReport(opts, telemetry, legacy, contextInflation);
      }
    } finally {
      db.close();
    }
  } finally {
    rmSync(temp.dir, { recursive: true, force: true });
  }
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
