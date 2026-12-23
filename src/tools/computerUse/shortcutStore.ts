import {
  clearComputerShortcutsAndTraces,
  countComputerShortcutTraces,
  deleteComputerShortcut as deleteShortcutRow,
  getComputerShortcutByFingerprint,
  insertComputerShortcutTrace,
  listComputerShortcuts,
  listComputerShortcutTracesByFingerprint,
  recordComputerShortcutRunOutcome,
  upsertComputerShortcut,
} from "../../session/db/computerUseShortcutRepository.js";
import { getToolStatsDb } from "../../toolStats/recorder.js";
import type {
  ComputerShortcutRecord,
  ComputerShortcutStatus,
  ComputerShortcutSummaryItem,
  ComputerShortcutTraceRecord,
  ComputerUseAccelerationStatus,
} from "./shortcutTypes.js";
import type { ComputerUsePlatform } from "./types.js";

let shortcutsEnabled = true;

export function setComputerShortcutsEnabled(value: boolean): void {
  shortcutsEnabled = value === true;
}

export function isComputerShortcutsEnabled(): boolean {
  return shortcutsEnabled;
}

export function saveComputerShortcutTrace(record: ComputerShortcutTraceRecord): boolean {
  const db = getToolStatsDb();
  if (!db) return false;
  try {
    insertComputerShortcutTrace(db, record);
    return true;
  } catch (err) {
    console.error(`[computer-shortcuts] trace save failed: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

export function loadShortcutTracesByFingerprint(
  platform: ComputerUsePlatform,
  fingerprint: string,
  limit = 5,
): ComputerShortcutTraceRecord[] {
  const db = getToolStatsDb();
  if (!db) return [];
  try {
    return listComputerShortcutTracesByFingerprint(db, platform, fingerprint, limit);
  } catch {
    return [];
  }
}

export function findShortcutByFingerprint(
  platform: ComputerUsePlatform,
  fingerprint: string,
): ComputerShortcutRecord | null {
  const db = getToolStatsDb();
  if (!db) return null;
  try {
    return getComputerShortcutByFingerprint(db, platform, fingerprint);
  } catch {
    return null;
  }
}

export function saveCompiledComputerShortcut(record: ComputerShortcutRecord): boolean {
  const db = getToolStatsDb();
  if (!db) return false;
  try {
    upsertComputerShortcut(db, record);
    return true;
  } catch (err) {
    console.error(`[computer-shortcuts] shortcut save failed: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

export function listStoredComputerShortcuts(options: {
  platform?: ComputerUsePlatform;
  status?: ComputerShortcutStatus;
  limit?: number;
} = {}): ComputerShortcutRecord[] {
  const db = getToolStatsDb();
  if (!db) return [];
  try {
    return listComputerShortcuts(db, options);
  } catch {
    return [];
  }
}

export function recordShortcutOutcome(id: string, succeeded: boolean): {
  status: ComputerShortcutStatus;
  consecutiveFailures: number;
} | null {
  const db = getToolStatsDb();
  if (!db) return null;
  try {
    return recordComputerShortcutRunOutcome(db, id, succeeded);
  } catch {
    return null;
  }
}

export function removeComputerShortcut(id: string): boolean {
  const db = getToolStatsDb();
  if (!db) return false;
  try {
    return deleteShortcutRow(db, id);
  } catch {
    return false;
  }
}

export function clearAllComputerShortcuts(): {
  clearedShortcuts: number;
  clearedTraces: number;
} {
  const db = getToolStatsDb();
  if (!db) return { clearedShortcuts: 0, clearedTraces: 0 };
  try {
    return clearComputerShortcutsAndTraces(db);
  } catch {
    return { clearedShortcuts: 0, clearedTraces: 0 };
  }
}

export function getComputerUseAccelerationStatus(): ComputerUseAccelerationStatus {
  const db = getToolStatsDb();
  const records = db ? listStoredComputerShortcuts({ limit: 100 }) : [];
  const traceCount = db ? countComputerShortcutTraces(db) : 0;
  let activeCount = 0;
  let staleCount = 0;
  let totalRuns = 0;
  let totalSuccesses = 0;
  const items: ComputerShortcutSummaryItem[] = records.map((r) => {
    if (r.status === "active") activeCount += 1;
    else if (r.status === "stale") staleCount += 1;
    totalRuns += r.runs;
    totalSuccesses += r.successes;
    return {
      id: r.id,
      title: r.title,
      platform: r.platform,
      triggers: r.triggers,
      risk: r.risk,
      status: r.status,
      runs: r.runs,
      successes: r.successes,
      consecutiveFailures: r.consecutiveFailures,
      ...(r.lastRunAt !== undefined ? { lastRunAt: r.lastRunAt } : {}),
      updatedAt: r.updatedAt,
    };
  });
  return {
    shortcuts: {
      enabled: shortcutsEnabled,
      activeCount,
      staleCount,
      traceCount,
      totalRuns,
      totalSuccesses,
      items,
    },
  };
}
