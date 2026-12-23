import type { JsonObject } from "../shared/jsonTypes.js";
import {
  REASONING_EFFORT_LEVELS,
  isReasoningEffort,
  normalizeReasoningEffort,
  type ReasoningEffort,
} from "../shared/reasoningEffort.js";
import {
  clampReasoningLevel,
  resolveReasoningCapability,
} from "./reasoningCapability.js";

export {
  REASONING_EFFORT_LEVELS,
  isReasoningEffort,
  normalizeReasoningEffort,
  type ReasoningEffort,
};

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
