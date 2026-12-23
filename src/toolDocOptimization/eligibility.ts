import type {
  ActionableExceptionMatchers,
  ActionableToolSummaryRow,
} from "../session/db/index.js";
import type {
  ToolActionableMetrics,
  ToolOptimizationHealthTrend,
  ToolOptimizationState,
  ToolOptimizationTrackedTool,
} from "./types.js";

export const TOOL_OPT_GLOBAL_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;
export const TOOL_OPT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
export const TOOL_OPT_MIN_CALLS = 20;
export const TOOL_OPT_MIN_FAILURES = 5;
export const TOOL_OPT_FAILURE_RATE = 0.08;
export const TOOL_OPT_HIGH_VOL_CALLS = 200;
export const TOOL_OPT_HIGH_VOL_FAILURES = 15;
export const TOOL_OPT_HIGH_VOL_RATE = 0.03;
export const TOOL_OPT_TOOL_CALL_MIN_FAILURES = 10;
export const TOOL_OPT_MAX_ITEMS_PER_RUN = 3;

export const TOOL_OPT_EDIT_COOLDOWN_MS = 14 * 24 * 60 * 60 * 1000;
export const TOOL_OPT_BACKOFF_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;

export const TOOL_OPT_VERIFY_MIN_CALLS = 20;
export const TOOL_OPT_VERIFY_SOFT_MIN_CALLS = 10;
export const TOOL_OPT_VERIFY_SOFT_ELAPSED_MS = 14 * 24 * 60 * 60 * 1000;
export const TOOL_OPT_IMPROVE_RELATIVE_DROP = 0.25;
export const TOOL_OPT_IMPROVE_CLEAN_RATE = 0.05;
export const TOOL_OPT_REGRESS_DELTA = 0.03;
export const TOOL_OPT_REGRESS_MIN_FAILURES = 5;
export const TOOL_OPT_EARLY_DEGRADE_MIN_CALLS = 5;
export const TOOL_OPT_EARLY_DEGRADE_DELTA = 0.05;
export const TOOL_OPT_MIN_OBSERVATION_FLOOR = 5;
export const TOOL_OPT_MAX_OBSERVATION_CAP = 50;
export const TOOL_OPT_DAILY_RATE_OBSERVE_RATIO = 0.5;

export function computeMinObservationCalls(callsPerActiveDay?: number): number {
  if (
    typeof callsPerActiveDay !== "number" ||
    !Number.isFinite(callsPerActiveDay) ||
    callsPerActiveDay <= 0
  ) {
    return TOOL_OPT_MIN_OBSERVATION_FLOOR;
  }
  const scaled = Math.ceil(callsPerActiveDay * TOOL_OPT_DAILY_RATE_OBSERVE_RATIO);
  return Math.min(
    TOOL_OPT_MAX_OBSERVATION_CAP,
    Math.max(TOOL_OPT_MIN_OBSERVATION_FLOOR, scaled),
  );
}

export const TOOL_OPT_EXCLUDED_TOOLS = new Set<string>([
  "run_shell",
  "exec_command",
  "bash",
  "run_dev_task",
  "upload_files",
  "ask_user",
  "request_full_permissions",
]);

export const MULTI_VARIANT_TOOLS = new Set<string>(["coco_work"]);

export const TOOL_OPT_EXCEPTION_MATCHERS: ActionableExceptionMatchers = {
  namePrefixes: ["coco_"],
  exactNames: ["submit_coco_result", "read_coco_context"],
};

const TRANSIENT_ERROR_PATTERNS: readonly RegExp[] = [
  /timed out waiting for the file lock/i,
  /response incomplete:\s*max_output_tokens/i,
  /dev mode did not answer/i,
  /coco background access changed/i,
  /econnreset|etimedout|socket hang up|network error/i,
  /aborted during/i,
];

export function isTransientInfraError(message: string): boolean {
  if (!message) return false;
  return TRANSIENT_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}

export function isToolOptimizationExcluded(
  name: string,
  isMcp: boolean,
): boolean {
  if (isMcp || name.startsWith("mcp__")) return true;
  return TOOL_OPT_EXCLUDED_TOOLS.has(name);
}

export function toActionableMetrics(
  row: ActionableToolSummaryRow,
  transientRemoved = 0,
): ToolActionableMetrics {
  const actionableFailures = Math.max(0, row.actionableFailures - transientRemoved);
  const actionableSuccess = Math.max(0, row.actionableSuccess);
  const actionableCalls = actionableSuccess + actionableFailures;
  const failureRate =
    actionableCalls > 0 ? actionableFailures / actionableCalls : 0;
  return {
    docRevision: row.docRevision,
    actionableCalls,
    actionableSuccess,
    actionableFailures,
    failureRate,
    rawCalls: row.rawCalls,
    rawFailures: row.rawFailures,
  };
}

export function meetsOptimizationThreshold(
  toolName: string,
  metrics: ToolActionableMetrics,
): boolean {
  if (toolName === "tool_call") {
    return metrics.actionableFailures >= TOOL_OPT_TOOL_CALL_MIN_FAILURES;
  }
  if (
    metrics.actionableCalls >= TOOL_OPT_MIN_CALLS &&
    metrics.actionableFailures >= TOOL_OPT_MIN_FAILURES &&
    metrics.failureRate >= TOOL_OPT_FAILURE_RATE
  ) {
    return true;
  }
  if (
    metrics.actionableCalls >= TOOL_OPT_HIGH_VOL_CALLS &&
    metrics.actionableFailures >= TOOL_OPT_HIGH_VOL_FAILURES &&
    metrics.failureRate >= TOOL_OPT_HIGH_VOL_RATE
  ) {
    return true;
  }
  return false;
}

export function optimizationImpactScore(
  toolName: string,
  metrics: ToolActionableMetrics,
): number {
  if (toolName === "tool_call") {
    return metrics.actionableFailures * 0.2;
  }
  return metrics.actionableFailures * Math.max(metrics.failureRate, 0.01);
}

export function isGlobalCooldownReady(
  state: ToolOptimizationState,
  now: number,
): boolean {
  if (state.lastRunAt === undefined) return true;
  return now - state.lastRunAt >= TOOL_OPT_GLOBAL_COOLDOWN_MS;
}

export function isToolOnCooldown(
  tracked: ToolOptimizationTrackedTool | undefined,
  now: number,
): boolean {
  if (!tracked) return false;
  return tracked.cooldownUntil > now;
}

export type PostRevisionVerdict =
  | { kind: "pending" }
  | { kind: "improved"; rateDelta: number }
  | { kind: "neutral"; rateDelta: number }
  | { kind: "regressed"; rateDelta: number };

export function evaluatePostRevision(input: {
  baseline: ToolActionableMetrics;
  current: ToolActionableMetrics;
  appliedAt: number;
  now: number;
  minObservationCalls?: number;
}): PostRevisionVerdict {
  const { baseline, current, appliedAt, now } = input;
  const minObs = Math.max(
    TOOL_OPT_MIN_OBSERVATION_FLOOR,
    input.minObservationCalls ?? TOOL_OPT_MIN_OBSERVATION_FLOOR,
  );
  const fullVerifyMin = Math.max(TOOL_OPT_VERIFY_MIN_CALLS, minObs);
  const softVerifyMin = Math.max(TOOL_OPT_VERIFY_SOFT_MIN_CALLS, minObs);
  const elapsed = now - appliedAt;
  const hasEnoughSamples =
    current.actionableCalls >= fullVerifyMin ||
    (elapsed >= TOOL_OPT_VERIFY_SOFT_ELAPSED_MS &&
      current.actionableCalls >= softVerifyMin);

  const rateDelta = current.failureRate - baseline.failureRate;

  if (!hasEnoughSamples) {
    if (
      current.actionableCalls >= softVerifyMin &&
      current.actionableFailures >= TOOL_OPT_REGRESS_MIN_FAILURES &&
      rateDelta >= TOOL_OPT_REGRESS_DELTA * 2
    ) {
      return { kind: "regressed", rateDelta };
    }
    return { kind: "pending" };
  }

  if (
    current.actionableFailures >= TOOL_OPT_REGRESS_MIN_FAILURES &&
    rateDelta >= TOOL_OPT_REGRESS_DELTA
  ) {
    return { kind: "regressed", rateDelta };
  }

  const relativeDrop =
    baseline.failureRate > 0
      ? (baseline.failureRate - current.failureRate) / baseline.failureRate
      : 0;
  if (
    relativeDrop >= TOOL_OPT_IMPROVE_RELATIVE_DROP ||
    (baseline.failureRate >= TOOL_OPT_FAILURE_RATE &&
      current.failureRate < TOOL_OPT_IMPROVE_CLEAN_RATE)
  ) {
    return { kind: "improved", rateDelta };
  }

  return { kind: "neutral", rateDelta };
}

export function classifyLiveMonitorTrend(input: {
  tracked: ToolOptimizationTrackedTool;
  hasActiveOverride: boolean;
  current?: ToolActionableMetrics;
  minObservationCalls?: number;
  now: number;
}): { trend: ToolOptimizationHealthTrend; rateDelta?: number } {
  const { tracked, hasActiveOverride, current, now } = input;
  if (
    tracked.status === "code_issue" ||
    tracked.status === "reverted" ||
    tracked.status === "stale"
  ) {
    const rateDelta =
      tracked.baseline && current && current.actionableCalls > 0
        ? current.failureRate - tracked.baseline.failureRate
        : undefined;
    return {
      trend: tracked.status,
      ...(rateDelta !== undefined ? { rateDelta } : {}),
    };
  }

  if (!hasActiveOverride || !tracked.baseline || !current) {
    return { trend: tracked.status };
  }

  const minObs = Math.max(
    TOOL_OPT_MIN_OBSERVATION_FLOOR,
    input.minObservationCalls ?? TOOL_OPT_MIN_OBSERVATION_FLOOR,
  );
  if (current.actionableCalls < minObs) {
    return { trend: "pending" };
  }

  const rateDelta = current.failureRate - tracked.baseline.failureRate;
  const verdict = evaluatePostRevision({
    baseline: tracked.baseline,
    current,
    appliedAt: tracked.updatedAt,
    now,
    minObservationCalls: minObs,
  });

  if (verdict.kind === "regressed") {
    return { trend: "degrading", rateDelta };
  }
  if (verdict.kind === "improved") {
    return { trend: "improving", rateDelta };
  }
  if (verdict.kind === "neutral") {
    return { trend: "neutral", rateDelta };
  }

  if (current.actionableCalls >= Math.max(TOOL_OPT_EARLY_DEGRADE_MIN_CALLS, minObs)) {
    if (
      rateDelta >= TOOL_OPT_EARLY_DEGRADE_DELTA &&
      current.actionableFailures >= 3
    ) {
      return { trend: "degrading", rateDelta };
    }
    if (rateDelta <= -TOOL_OPT_EARLY_DEGRADE_DELTA) {
      return { trend: "improving", rateDelta };
    }
  }

  return { trend: "watching", rateDelta };
}
