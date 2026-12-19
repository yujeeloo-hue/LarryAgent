import type { JsonObject } from "../../../shared/jsonTypes.js";
import type { LlmApiAdapter } from "../../canonicalTypes.js";
import type { OpenAiCompatibleClientConfig } from "../../types.js";
import { messagesForBinding } from "../messagesForBinding.js";
import { anthropicOnce, streamAnthropic } from "./http.js";
import { filterAnthropicHostedTools } from "./wire.js";

function requestExtraBody(
  client: OpenAiCompatibleClientConfig,
  extra?: JsonObject,
): JsonObject | undefined {
  const merged: JsonObject = {
    ...(client.reasoningEffort ? { reasoning_effort: client.reasoningEffort } : {}),
    ...(client.disableReasoning ? { reasoning_effort: "none" } : {}),
    ...(extra ?? {}),
  };
  return Object.keys(merged).length > 0 ? merged : undefined;
}

export const anthropicAdapter: LlmApiAdapter = {
  id: "anthropic",
  hostedTools(client) {
    return filterAnthropicHostedTools(client.responsesTools);
  },
  messagesForBinding,
  requestExtraBody,
  stream(config, options) {
    return streamAnthropic(config, options);
  },
  complete(config, options) {
    return anthropicOnce(config, options);
  },
  prepareServerContext() {
    return undefined;
  },
  matchesReplayScope() {
    return false;
  },
};
