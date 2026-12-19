import { resolveLlmApiProtocol, type LlmApiEndpointConfig } from "./apiProtocol.js";
import type { LlmApiAdapter } from "./canonicalTypes.js";
import { anthropicAdapter } from "./adapters/anthropic/adapter.js";
import { chatCompletionsAdapter } from "./adapters/chatCompletions/adapter.js";
import { geminiAdapter } from "./adapters/gemini/adapter.js";
import { responsesAdapter } from "./adapters/responses/adapter.js";

export function dispatchLlmApi(config: LlmApiEndpointConfig): LlmApiAdapter {
  const protocol = resolveLlmApiProtocol(config);
  if (protocol === "responses") return responsesAdapter;
  if (protocol === "gemini") return geminiAdapter;
  if (protocol === "anthropic") return anthropicAdapter;
  return chatCompletionsAdapter;
}
