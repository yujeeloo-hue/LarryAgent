import type { JsonObject } from "../session/types.js";
import {
  REASONING_LEVEL_ORDER,
  clampReasoningLevel,
  isReasoningLevelId,
  resolveReasoningCapability,
  type ReasoningLevelId,
} from "./reasoningCapability.js";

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

export function reasoningLevelsFor(
  baseUrl: string,
  modelId?: string,
): readonly ReasoningEffort[] {
  return resolveReasoningCapability(baseUrl, modelId).levels;
}

export function defaultReasoningLevelFor(
  baseUrl: string,
  modelId?: string,
): ReasoningEffort {
  return resolveReasoningCapability(baseUrl, modelId).defaultLevel;
}

export function resolveReasoningLevel(
  baseUrl: string,
  level: ReasoningEffort | undefined,
  modelId?: string,
): ReasoningEffort {
  const capability = resolveReasoningCapability(baseUrl, modelId);
  if (!level) return capability.defaultLevel;
  return clampReasoningLevel(level, capability.levels);
}

export function reasoningEffortExtraBody(
  baseUrl: string,
  level: ReasoningEffort,
  modelId?: string,
): JsonObject {
  const capability = resolveReasoningCapability(baseUrl, modelId);
  return capability.chatBody(clampReasoningLevel(level, capability.levels));
}
