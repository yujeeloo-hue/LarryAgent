import type {
  ReasoningBlockMode,
  ReasoningBlockStats,
  ReasoningToolRecord,
} from "../../../src/shared/conversationCards/reasoningBlock.js";
import { createReasoningBlockWithHost } from "../../../src/shared/conversationCards/reasoningBlock.js";
import { relayConversationCardHost } from "./conversationCardHost.js";

export * from "../../../src/shared/conversationCards/reasoningBlock.js";
export { cancelRaf, formatTokenCount, requestRaf } from "../../../src/shared/conversationCards/format.js";

export function createReasoningBlock(input: {
  text: string;
  mode: ReasoningBlockMode;
  stats?: ReasoningBlockStats;
  startOpen?: boolean;
  toolHints?: readonly string[];
  toolRecords?: readonly ReasoningToolRecord[];
}): HTMLElement {
  return createReasoningBlockWithHost(input, relayConversationCardHost);
}
