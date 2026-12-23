import { randomUUID } from "node:crypto";
import { estimateTokensForRequest, estimateTokensFromText } from "../agent/estimateTokens.js";
import type { StreamChatFn } from "../agent/types.js";
import { streamChatCompletion } from "../llm/openaiCompatibleClient.js";
import type { CocoUsageFn } from "./cocoServiceDeps.js";

export function meteredStream(
  signal: AbortSignal,
  usage: CocoUsageFn,
  streamChat: StreamChatFn = streamChatCompletion,
): StreamChatFn {
  return async function* (client, options) {
    signal.throwIfAborted();
    const requestId = randomUUID();
    const outputParts: string[] = [];
    const fallbackToolCallParts: string[] = [];
    let sawToolCallDelta = false;
    let sawOutput = false;
    let completed = false;
    let reported = false;
    let promptTokens = 0;
    let completionTokens = 0;
    let totalTokens = 0;
    try {
      for await (const event of streamChat(client, {
        ...options,
        signal: options.signal ? AbortSignal.any([signal, options.signal]) : signal,
        nativeTools: [],
      })) {
        if (event.type === "usage") {
          if (typeof event.promptTokens === "number" && event.promptTokens > 0) {
            promptTokens = Math.max(promptTokens, event.promptTokens);
          }
          if (typeof event.completionTokens === "number" && event.completionTokens > 0) {
            completionTokens = Math.max(completionTokens, event.completionTokens);
          }
          if (typeof event.totalTokens === "number" && event.totalTokens > 0) {
            totalTokens = Math.max(totalTokens, event.totalTokens);
          }
          const tokens = Math.max(totalTokens, promptTokens + completionTokens);
          if (tokens > 0) {
            usage(tokens, false, requestId);
            reported = true;
          }
        } else if (event.type === "text_delta" || event.type === "reasoning_delta") {
          if (event.text) {
            outputParts.push(event.text);
            sawOutput = true;
          }
        } else if (event.type === "tool_call_delta") {
          sawToolCallDelta = true;
          if (event.name) outputParts.push(event.name);
          if (event.argumentsRawDelta) outputParts.push(event.argumentsRawDelta);
          sawOutput = true;
        } else if (event.type === "tool_call") {
          if (event.name) fallbackToolCallParts.push(event.name);
          if (event.argumentsRaw) fallbackToolCallParts.push(event.argumentsRaw);
          sawOutput = true;
        } else if (event.type === "done" && event.reason === "completed") {
          completed = true;
        }
        yield event;
      }
    } finally {
      if (!reported && (sawOutput || completed)) {
        const inputTokens = estimateTokensForRequest(options.messages, options.tools).raw;
        const outputText = sawToolCallDelta
          ? outputParts.join("")
          : [...outputParts, ...fallbackToolCallParts].join("");
        const estimatedTokens = inputTokens + estimateTokensFromText(outputText);
        if (estimatedTokens > 0) usage(estimatedTokens, true, requestId);
      }
    }
  };
}
