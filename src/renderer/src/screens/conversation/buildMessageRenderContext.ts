import {
  findSupersededDemoCallIds,
  type DemoSettled,
} from "../../../../session/demoCardState.js";
import { buildPlansByCreateToolCallId } from "./planSnapshots.js";
import { parseDemoConfirmMessage } from "../../../../session/demoConfirm.js";
import { buildSubagentNamesById } from "./subagentDisplay.js";
import { splitMessagesIntoTurns } from "./turnModifiedFiles.js";
import {
  turnErrorRetryPayloadsByMessageId,
  type RetryOutcome,
  type TurnErrorRetryPayload,
} from "./cards/TurnErrorCardView.js";
import type { MessageRenderContext } from "./message/MessageView.js";
import type { PendingUserAsk } from "./ConversationView.js";
import type { SubagentCardSnapshot } from "./cards/SubagentCardView.js";
import { isVirtualizedToolName, MAX_EXPANDED_TOOL_CARDS } from "./cards/virtualToolCard.js";
import { unwrapToolCallBridge } from "./cards/toolInvocationHelpers.js";
import { isConversationCardVisible } from "./turnDisplay.js";

type MessageLike = {
  role: string;
  parts: Array<Record<string, unknown>>;
};

export function buildMessageRenderContext(
  messages: MessageLike[],
  options: {
    sessionId?: string;
    workspacePath?: string;
    revealLabel: string;
    onOpenFile: (path: string) => void;
    onRevealFile: (path: string) => void;
    onSaveFile?: (path: string) => void;
    onOpenBackgroundTask?: (taskId: string) => void;
    pendingAsks?: PendingUserAsk[];
    onHandoffPassword?: MessageRenderContext["onHandoffPassword"];
    plan?: unknown;
    subagentsByToolCallId?: Map<string, SubagentCardSnapshot>;
    onUserAskAnswer?: MessageRenderContext["onUserAskAnswer"];
    onAbortToolCall?: MessageRenderContext["onAbortToolCall"];
    onRetryTurnError?: (payload: TurnErrorRetryPayload) => RetryOutcome;
    queuedPrompts?: string[];
    demoStates?: MessageRenderContext["demoStates"];
    demoAnnotationStore?: MessageRenderContext["demoAnnotationStore"];
    onSubmitDemoParams?: MessageRenderContext["onSubmitDemoParams"];
    newerDemoPathKeys?: ReadonlySet<string>;
  },
): MessageRenderContext {
  const toolNamesByCallId = new Map<string, string>();
  const codeToolCallIds = new Set<string>();
  const toolResultsByCallId = new Map<
    string,
    {
      returnCode: number;
      content: Array<Record<string, unknown>>;
      executionSummary?: string;
    }
  >();

  for (const message of messages) {
    for (const part of message.parts) {
      if (
        part.type === "tool_call" &&
        typeof part.id === "string" &&
        typeof part.name === "string"
      ) {
        toolNamesByCallId.set(part.id, part.name);
        const tool = unwrapToolCallBridge(part.name, part.arguments);
        if (isVirtualizedToolName(tool.name) &&
            isConversationCardVisible(tool.name, tool.arguments)) {
          codeToolCallIds.add(part.id);
        }
      }
      if (part.type === "tool_result" && typeof part.toolCallId === "string") {
        toolResultsByCallId.set(part.toolCallId, {
          returnCode:
            typeof part.returnCode === "number" ? part.returnCode : 1,
          content: Array.isArray(part.content)
            ? (part.content as Array<Record<string, unknown>>)
            : [],
          ...(typeof part.executionSummary === "string" &&
          part.executionSummary.trim().length > 0
            ? { executionSummary: part.executionSummary.trim() }
            : {}),
        });
      }
    }
  }

  const planRebuild = buildPlansByCreateToolCallId(messages, options.plan);

  const turnErrorRetryByMessageId = new Map<string, TurnErrorRetryPayload>();
  for (const turn of splitMessagesIntoTurns(messages)) {
    for (const [id, payload] of turnErrorRetryPayloadsByMessageId(turn)) {
      turnErrorRetryByMessageId.set(id, payload);
    }
  }

  const supersededDemoCallIds = findSupersededDemoCallIds(
    messages,
    options.newerDemoPathKeys
      ? { newerDemoPathKeys: options.newerDemoPathKeys }
      : undefined,
  );
  const demoToolCallIds: string[] = [];
  const demoSettledByCallId = new Map<string, DemoSettled>();
  const scanDemoConfirmText = (text: string, enqueued = false): void => {
    const parsed = parseDemoConfirmMessage(text);
    if (parsed) {
      demoSettledByCallId.set(parsed.toolCallId, {
        paramsJson: parsed.paramsJson,
        ...(parsed.note ? { note: parsed.note } : {}),
        ...(enqueued ? { enqueued: true } : {}),
      });
    }
  };
  for (const message of messages) {
    for (const part of message.parts) {
      if (
        part.type === "tool_call" &&
        typeof part.id === "string" &&
        typeof part.name === "string" &&
        unwrapToolCallBridge(part.name, part.arguments).name === "present_demo" &&
        !supersededDemoCallIds.has(part.id)
      ) {
        demoToolCallIds.push(part.id);
      }
    }
    if (message.role === "user") {
      for (const part of message.parts) {
        if (part.type === "text" && typeof part.text === "string") {
          scanDemoConfirmText(part.text);
        }
      }
    }
  }
  for (const queued of options.queuedPrompts ?? []) {
    scanDemoConfirmText(queued, true);
  }
  let lastUnsettledDemoIndex = -1;
  for (let i = 0; i < demoToolCallIds.length; i += 1) {
    if (!demoSettledByCallId.has(demoToolCallIds[i]!)) {
      lastUnsettledDemoIndex = i;
    }
  }
  const collapsedDemoIds = demoToolCallIds.filter(
    (id, index) => index !== lastUnsettledDemoIndex,
  );

  return {
    ...(options.sessionId ? { sessionId: options.sessionId } : {}),
    ...(options.workspacePath ? { workspacePath: options.workspacePath } : {}),
    toolNamesByCallId,
    initiallyCollapsedToolCallIds: new Set([
      ...[...codeToolCallIds].slice(0, -MAX_EXPANDED_TOOL_CARDS),
      ...collapsedDemoIds,
    ]),
    supersededDemoCallIds,
    toolResultsByCallId,
    plansByCreateToolCallId: planRebuild.plansByCreateToolCallId,
    progressByToolCallId: planRebuild.progressByToolCallId,
    subagentsByToolCallId: options.subagentsByToolCallId ?? new Map(),
    subagentNamesById: buildSubagentNamesById(messages),
    pendingAsksByCallId: new Map((options.pendingAsks ?? []).map((ask) => [ask.toolCallId, ask])),
    ...(options.onHandoffPassword ? { onHandoffPassword: options.onHandoffPassword } : {}),
    ...(options.onUserAskAnswer
      ? { onUserAskAnswer: options.onUserAskAnswer }
      : {}),
    ...(options.onAbortToolCall
      ? { onAbortToolCall: options.onAbortToolCall }
      : {}),
    demoSettledByCallId,
    ...(options.demoStates ? { demoStates: options.demoStates } : {}),
    ...(options.demoAnnotationStore
      ? { demoAnnotationStore: options.demoAnnotationStore }
      : {}),
    ...(options.onSubmitDemoParams
      ? { onSubmitDemoParams: options.onSubmitDemoParams }
      : {}),
    turnErrorRetryByMessageId,
    ...(options.onRetryTurnError
      ? { onRetryTurnError: options.onRetryTurnError }
      : {}),
    revealLabel: options.revealLabel,
    onOpenFile: options.onOpenFile,
    onRevealFile: options.onRevealFile,
    ...(options.onSaveFile ? { onSaveFile: options.onSaveFile } : {}),
    ...(options.onOpenBackgroundTask
      ? { onOpenBackgroundTask: options.onOpenBackgroundTask }
      : {}),
  };
}
