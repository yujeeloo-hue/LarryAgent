import { reasoningScopeForClient } from "../contextScope.js";
import type { OpenAiChatMessage, OpenAiCompatibleClientConfig } from "../types.js";

export function messagesForBinding(
  messages: readonly OpenAiChatMessage[],
  builtScope: string | undefined,
  client: OpenAiCompatibleClientConfig,
): OpenAiChatMessage[] {
  if (builtScope !== undefined && builtScope === reasoningScopeForClient(client)) {
    return messages as OpenAiChatMessage[];
  }
  if (builtScope === undefined) return messages as OpenAiChatMessage[];
  return messages.map((message) => {
    const hasSignatures = Boolean(
      message.tool_calls?.some((call) => call.thoughtSignature !== undefined),
    );
    if (
      message.reasoning_content === undefined &&
      message.responsesOutput === undefined &&
      message.thinking_blocks === undefined &&
      !hasSignatures
    ) {
      return message;
    }
    const {
      reasoning_content: _reasoning,
      responsesOutput: _responses,
      thinking_blocks: _thinkingBlocks,
      ...visible
    } = message;
    if (hasSignatures && visible.tool_calls) {
      visible.tool_calls = visible.tool_calls.map(
        ({ thoughtSignature: _sig, ...call }) => call,
      );
    }
    return message.role === "assistant" && message.tool_calls?.length
      ? { ...visible, reasoning_content: "" }
      : visible;
  });
}
