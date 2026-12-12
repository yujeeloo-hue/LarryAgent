import type { ReasoningToolRecord as SharedReasoningToolRecord } from "../../../../../shared/conversationCards/reasoningBlock.js";
import { createReasoningBlockWithHost } from "../../../../../shared/conversationCards/reasoningBlock.js";
import type { ReasoningToolRecord } from "../turnDisplay.js";
import { desktopConversationCardHost } from "./conversationCardHost.js";

export * from "../../../../../shared/conversationCards/reasoningBlock.js";

export type ReasoningBlockInput = {
  text: string;
  mode: "streaming" | "collapsed" | "expanded";
  stats?: { durationMs?: number; tokenCount?: number };
  startOpen?: boolean;
  toolHints?: readonly string[];
  toolRecords?: readonly ReasoningToolRecord[];
};

export function createReasoningBlock(input: ReasoningBlockInput): HTMLElement {
  return createReasoningBlockWithHost(
    {
      ...input,
      ...(input.toolRecords
        ? { toolRecords: input.toolRecords as readonly SharedReasoningToolRecord[] }
        : {}),
    },
    desktopConversationCardHost,
  );
}
