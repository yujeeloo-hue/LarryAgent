import type { HookExecutionTrace } from "./types.js";

const MAX_RECENT_TRACES = 60;
const recentTraces: HookExecutionTrace[] = [];

export function recordHookTrace(trace: HookExecutionTrace): void {
  recentTraces.unshift(trace);
  if (recentTraces.length > MAX_RECENT_TRACES) {
    recentTraces.length = MAX_RECENT_TRACES;
  }
}

export function listRecentHookTraces(limit = 30): HookExecutionTrace[] {
  return recentTraces.slice(0, Math.max(0, limit)).map((item) => ({ ...item }));
}

export function clearRecentHookTraces(): void {
  recentTraces.length = 0;
}
