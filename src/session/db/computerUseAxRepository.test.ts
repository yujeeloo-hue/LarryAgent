import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { openSessionDb, sessionDbPath } from "./openDb.js";
import { SESSION_DB_SCHEMA_VERSION } from "./schema.js";
import { insertToolInvocation } from "./toolInvocationRepository.js";
import {
  clearComputerUseAxEvents,
  clearComputerUseContextEvents,
  insertComputerUseAxEvent,
  insertComputerUseContextEvent,
  listComputerUseAxEvents,
  listComputerUseContextEvents,
  summarizeComputerUseAxByApp,
  summarizeComputerUseAxEvents,
  summarizeComputerUseAxFallback,
  summarizeComputerUseContextInflation,
  type ComputerUseAxEventRecord,
} from "./computerUseAxRepository.js";

function makeEvent(
  id: string,
  overrides: Partial<ComputerUseAxEventRecord> = {},
): ComputerUseAxEventRecord {
  return {
    id,
    sessionId: "s-1",
    toolCallId: `call-${id}`,
    source: "computer_ui",
    action: "find",
    platform: "macos",
    appName: "Google Chrome",
    appBundleId: "com.google.Chrome",
    appKind: "browser",
    hasRole: true,
    hasName: true,
    hasWindowTitle: false,
    roleFilter: "AXButton",
    outcome: "hit",
    matchCount: 2,
    usableCount: 2,
    visited: 400,
    truncated: false,
    durationMs: 120,
    createdAt: 1_000_000,
    ...overrides,
  };
}

describe("computerUseAxRepository", () => {
  it("migrates a v29 database to v30 and creates computer_use_ax_events", () => {
    const root = mkdtempSync(join(tmpdir(), "jellybot-ax-v29-"));
    try {
      const legacy = new DatabaseSync(sessionDbPath(root));
      legacy.exec(`
        CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        INSERT INTO schema_meta (key, value) VALUES ('version', '29');
      `);
      legacy.close();

      const db = openSessionDb(root);
      try {
        const version = db
          .prepare(`SELECT value FROM schema_meta WHERE key = 'version'`)
          .get() as { value: string };
        assert.equal(Number(version.value), SESSION_DB_SCHEMA_VERSION);
        const table = db
          .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'computer_use_ax_events'`)
          .get() as { name: string } | undefined;
        assert.equal(table?.name, "computer_use_ax_events");
      } finally {
        db.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("summarizes hit, empty, truncated, errors, usable matches, and apps accurately", () => {
    const root = mkdtempSync(join(tmpdir(), "jellybot-ax-summary-"));
    const db = openSessionDb(root);
    try {
      insertComputerUseAxEvent(db, makeEvent("1", {
        appKind: "browser", outcome: "hit", matchCount: 3, usableCount: 2, visited: 400, durationMs: 100, createdAt: 1000,
      }));
      insertComputerUseAxEvent(db, makeEvent("2", {
        appKind: "browser", outcome: "hit_truncated", matchCount: 1, usableCount: 1, visited: 8000, truncated: true, durationMs: 5000, createdAt: 2000,
      }));
      insertComputerUseAxEvent(db, makeEvent("3", {
        appKind: "browser", outcome: "empty_truncated", matchCount: 0, usableCount: 0, visited: 8000, truncated: true, durationMs: 5100, createdAt: 3000,
      }));
      const timeoutEvent = makeEvent("4", {
        appKind: "browser", outcome: "timeout", matchCount: 0, usableCount: 0, truncated: false, durationMs: 5200, errorCode: "timeout", createdAt: 4000,
      });
      delete timeoutEvent.visited;
      insertComputerUseAxEvent(db, timeoutEvent);
      insertComputerUseAxEvent(db, makeEvent("5", {
        appName: "System Settings", appBundleId: "com.apple.systempreferences", appKind: "native",
        outcome: "hit", matchCount: 4, usableCount: 4, visited: 350, durationMs: 80, createdAt: 5000,
      }));

      const summary = summarizeComputerUseAxEvents(db);
      const browser = summary.find((r) => r.appKind === "browser" && r.action === "find");
      assert.ok(browser);
      assert.equal(browser.total, 4);
      assert.equal(browser.hits, 2);
      assert.equal(browser.strictHits, 1);
      assert.equal(browser.empty, 1);
      assert.equal(browser.truncated, 2);
      assert.equal(browser.errors, 1);
      assert.equal(browser.hitRate, 0.5);
      assert.equal(browser.strictHitRate, 0.25);
      assert.equal(browser.totalMatches, 4);
      assert.equal(browser.usableMatches, 3);
      assert.equal(browser.avgVisited, 5467);
      assert.equal(browser.avgDurationMs, 3850);

      const native = summary.find((r) => r.appKind === "native");
      assert.ok(native);
      assert.equal(native.hitRate, 1);

      const byApp = summarizeComputerUseAxByApp(db);
      assert.equal(byApp.length, 2);
      assert.equal(byApp[0]?.appName, "Google Chrome");
      assert.equal(byApp[0]?.total, 4);
      assert.equal(byApp[1]?.appName, "System Settings");

      const recent = listComputerUseAxEvents(db, { sinceMs: 3000, limit: 10 });
      assert.deepEqual(recent.map((r) => r.id), ["5", "4", "3"]);

      const cleared = clearComputerUseAxEvents(db);
      assert.equal(cleared, 5);
      assert.deepEqual(summarizeComputerUseAxEvents(db), []);
    } finally {
      db.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("computes AX -> computer_screen fallback rate within window while ignoring self and empty sessions", () => {
    const root = mkdtempSync(join(tmpdir(), "jellybot-ax-fallback-"));
    const db = openSessionDb(root);
    try {
      // Case 1: browser empty -> immediately followed by computer_screen (fallback!)
      insertComputerUseAxEvent(db, makeEvent("1", {
        sessionId: "s-1", toolCallId: "tc-1", appKind: "browser", outcome: "empty", createdAt: 10_000,
      }));
      insertToolInvocation(db, {
        id: "inv-1", sessionId: "s-1", toolCallId: "tc-1", name: "computer_ui", isMcp: false,
        status: "success", reason: "ok", startedAt: 9_800, durationMs: 200, docRevision: 0, createdAt: 10_000,
      });
      insertToolInvocation(db, {
        id: "inv-2", sessionId: "s-1", toolCallId: "tc-2", name: "computer_screen", isMcp: false,
        status: "success", reason: "ok", startedAt: 11_000, durationMs: 300, docRevision: 0, createdAt: 11_300,
      });

      // Case 2: browser empty -> followed by computer_keyboard (NOT screen fallback)
      insertComputerUseAxEvent(db, makeEvent("2", {
        sessionId: "s-2", toolCallId: "tc-3", appKind: "browser", outcome: "empty", createdAt: 20_000,
      }));
      insertToolInvocation(db, {
        id: "inv-3", sessionId: "s-2", toolCallId: "tc-4", name: "computer_keyboard", isMcp: false,
        status: "success", reason: "ok", startedAt: 21_000, durationMs: 100, docRevision: 0, createdAt: 21_100,
      });

      // Case 3: native hit -> followed by computer_screen AFTER 120s (outside 60s window -> not fallback)
      insertComputerUseAxEvent(db, makeEvent("3", {
        sessionId: "s-3", toolCallId: "tc-5", appKind: "native", outcome: "hit", createdAt: 30_000,
      }));
      insertToolInvocation(db, {
        id: "inv-4", sessionId: "s-3", toolCallId: "tc-6", name: "computer_screen", isMcp: false,
        status: "success", reason: "ok", startedAt: 150_000, durationMs: 100, docRevision: 0, createdAt: 150_100,
      });

      // Case 4: empty session_id should never match another row
      insertComputerUseAxEvent(db, makeEvent("4", {
        sessionId: "", toolCallId: "tc-7", appKind: "electron", outcome: "empty", createdAt: 40_000,
      }));
      insertToolInvocation(db, {
        id: "inv-5", sessionId: "", toolCallId: "tc-8", name: "computer_screen", isMcp: false,
        status: "success", reason: "ok", startedAt: 41_000, durationMs: 100, docRevision: 0, createdAt: 41_100,
      });

      const rows = summarizeComputerUseAxFallback(db);
      const browserMiss = rows.find((r) => r.appKind === "browser" && r.outcomeGroup === "miss_or_error");
      assert.ok(browserMiss);
      assert.equal(browserMiss.total, 2);
      assert.equal(browserMiss.fallbackToScreen, 1);
      assert.equal(browserMiss.fallbackRate, 0.5);

      const nativeHit = rows.find((r) => r.appKind === "native" && r.outcomeGroup === "hit");
      assert.ok(nativeHit);
      assert.equal(nativeHit.total, 1);
      assert.equal(nativeHit.fallbackToScreen, 0);

      const electronMiss = rows.find((r) => r.appKind === "electron" && r.outcomeGroup === "miss_or_error");
      assert.ok(electronMiss);
      assert.equal(electronMiss.fallbackToScreen, 0);
    } finally {
      db.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("migrates v31 -> v32, summarizes context inflation and native delivery, and renders ax-stats-report --json", () => {
    const root = mkdtempSync(join(tmpdir(), "jellybot-ax-v32-"));
    try {
      const legacy = new DatabaseSync(sessionDbPath(root));
      legacy.exec(`
        CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        INSERT INTO schema_meta (key, value) VALUES ('version', '31');
        CREATE TABLE computer_use_ax_events (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          tool_call_id TEXT,
          source TEXT NOT NULL,
          action TEXT NOT NULL,
          platform TEXT NOT NULL,
          app_name TEXT NOT NULL,
          app_bundle_id TEXT NOT NULL,
          app_kind TEXT NOT NULL,
          has_role INTEGER NOT NULL DEFAULT 0,
          has_name INTEGER NOT NULL DEFAULT 0,
          has_window_title INTEGER NOT NULL DEFAULT 0,
          role_filter TEXT,
          outcome TEXT NOT NULL,
          match_count INTEGER NOT NULL DEFAULT 0,
          usable_count INTEGER NOT NULL DEFAULT 0,
          visited INTEGER,
          truncated INTEGER NOT NULL DEFAULT 0,
          duration_ms INTEGER NOT NULL DEFAULT 0,
          error_code TEXT,
          created_at INTEGER NOT NULL
        );
      `);
      legacy.close();

      const db = openSessionDb(root);
      try {
        const version = db
          .prepare(`SELECT value FROM schema_meta WHERE key = 'version'`)
          .get() as { value: string };
        assert.equal(Number(version.value), SESSION_DB_SCHEMA_VERSION);
        assert.ok(SESSION_DB_SCHEMA_VERSION >= 32);

        insertComputerUseAxEvent(db, makeEvent("snap-1", {
          source: "computer_batch",
          action: "snapshot",
          platform: "windows",
          appKind: "browser",
          outcome: "hit",
          matchCount: 42,
          usableCount: 40,
          visited: 620,
          durationMs: 38,
          contextChars: 1850,
          contextTokens: 510,
          baselineTokens: 95,
          imageBytes: 61_000,
          captureMs: 28,
          settleMs: 55,
          createdAt: 10_000,
        }));
        insertComputerUseAxEvent(db, makeEvent("act-1", {
          source: "computer_ui",
          action: "act_ref",
          platform: "windows",
          appKind: "browser",
          outcome: "hit",
          deliveryMode: "accessibility",
          durationMs: 9,
          createdAt: 10_100,
        }));
        insertComputerUseAxEvent(db, makeEvent("act-2", {
          source: "computer_batch",
          action: "batch_act_ref",
          platform: "windows",
          appKind: "browser",
          outcome: "hit",
          deliveryMode: "borrowed",
          durationMs: 42,
          createdAt: 10_200,
        }));
        insertComputerUseAxEvent(db, makeEvent("act-3", {
          source: "computer_batch",
          action: "batch_act_ref",
          platform: "windows",
          appKind: "browser",
          outcome: "stale",
          errorCode: "stale_target",
          durationMs: 4,
          createdAt: 10_300,
        }));

        insertComputerUseContextEvent(db, {
          id: "ctx-1",
          sessionId: "s-1",
          rawAxTables: 4,
          keptAxTables: 1,
          foldedAxTables: 3,
          rawAxChars: 7400,
          wireAxChars: 2150,
          rawAxTokens: 2040,
          wireAxTokens: 580,
          savedAxTokens: 1460,
          totalWireTokens: 11_600,
          axSharePct: 5.0,
          createdAt: 10_400,
        });

        const summary = summarizeComputerUseContextInflation(db);
        assert.equal(summary.snapshots.length, 1);
        const snapRow = summary.snapshots[0]!;
        assert.equal(snapRow.snapshots, 1);
        assert.equal(snapRow.avgContextTokens, 510);
        assert.equal(snapRow.avgBaselineTokens, 95);
        assert.equal(snapRow.avgImageBytes, 61_000);
        assert.equal(snapRow.avgCaptureMs, 28);
        assert.equal(snapRow.avgSettleMs, 55);

        assert.equal(summary.nativeRefActions.length, 1);
        const refRow = summary.nativeRefActions[0]!;
        assert.equal(refRow.total, 3);
        assert.equal(refRow.nativeAccessibility, 1);
        assert.equal(refRow.borrowedFallback, 1);
        assert.equal(refRow.stale, 1);

        assert.equal(summary.wire.turns, 1);
        assert.equal(summary.wire.avgRawAxTokens, 2040);
        assert.equal(summary.wire.avgWireAxTokens, 580);
        assert.equal(summary.wire.totalSavedAxTokens, 1460);
        assert.equal(summary.wire.avgAxSharePct, 5);

        assert.equal(listComputerUseContextEvents(db).length, 1);

        const cliOut = execFileSync(
          process.execPath,
          ["scripts/ax-stats-report.mjs", "--db", sessionDbPath(root), "--json"],
          { encoding: "utf8" },
        );
        const parsed = JSON.parse(cliOut);
        assert.equal(parsed.contextInflation.snapshots[0].snapshots, 1);
        assert.equal(parsed.contextInflation.wire.totalSavedAxTokens, 1460);

        assert.equal(clearComputerUseContextEvents(db), 1);
        assert.equal(listComputerUseContextEvents(db).length, 0);
      } finally {
        db.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
