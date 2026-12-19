export type ReasoningLevelId =
  | "off"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

export const REASONING_LEVEL_ORDER: readonly ReasoningLevelId[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

export const DEFAULT_REASONING_LEVELS: readonly ReasoningLevelId[] = [
  "off",
  "low",
  "medium",
  "high",
  "max",
];

export function isReasoningLevelId(value: unknown): value is ReasoningLevelId {
  return (
    typeof value === "string" &&
    (REASONING_LEVEL_ORDER as readonly string[]).includes(value)
  );
}

export type ReasoningEffort = ReasoningLevelId;

export const REASONING_EFFORT_LEVELS: readonly ReasoningEffort[] =
  REASONING_LEVEL_ORDER;

export function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return isReasoningLevelId(value);
}

export function normalizeReasoningEffort(
  value: unknown,
  fallback: ReasoningEffort = "low",
): ReasoningEffort {
  if (isReasoningEffort(value)) return value;
  if (value === true) return "max";
  if (value === false) return "low";
  return fallback;
}
