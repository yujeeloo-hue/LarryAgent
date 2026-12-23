import type { JsonObject } from "../shared/jsonTypes.js";
import type { OpenAiCompatibleClientConfig } from "./types.js";
import { resolveReasoningCapability } from "./reasoningCapability.js";

export function reasoningDisableExtraBody(
  baseUrl: string,
  modelId?: string,
): JsonObject {
  const capability = resolveReasoningCapability(baseUrl, modelId);
  const level = capability.reasoningDisabled ? "off" : capability.floorLevel;
  return capability.chatBody(level);
}

export function noReasoningExtraBody(
  client: Pick<OpenAiCompatibleClientConfig, "baseUrl" | "model">,
  extra?: JsonObject,
): JsonObject {
  return {
    ...reasoningDisableExtraBody(client.baseUrl, client.model),
    ...(extra ?? {}),
  };
}
