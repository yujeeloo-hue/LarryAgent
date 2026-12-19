import { Route } from "lucide";
import { t as uiText } from "../../../../../i18n/t.js";
import {
  extractAskQuestionFromArgs,
  extractAskResultText,
  parseAskPromptFromArgs,
  summarizeAskAnswerText,
} from "../../../../../shared/askUser.js";
import {
  createAskUserStepperCard,
  type AskUserStepperItem,
} from "../../../../../shared/askUserStepper.js";
import type { DemoCardState, DemoSettled, DemoSubmitReceipt } from "../../../../../session/demoCardState.js";
import type { DemoAnnotationStore } from "../demoAnnotationStore.js";
import { createLucideIcon } from "../../../ui/originalIcons.js";
import { localFileMediaUrl } from "../../../ui/localFileUrl.js";
import { fileUriToPath } from "../../../ui/filePath.js";
import { renderMarkdownText, renderMarkdownTextAsync } from "../renderMarkdownText.js";
import { isShellToolName } from "../../../state/shellToolName.js";
import {
  isConversationCardVisible,
  TURN_REASONING_PART_ID,
  type ReasoningToolRecord,
} from "../turnDisplay.js";
import { createDisplayImageCard } from "../cards/DisplayImageCardView.js";
import { createDisplayPdfCard } from "../cards/DisplayPdfCardView.js";
import {
  createToolInvocationCard,
  type ToolResultSnapshot,
} from "../cards/ToolInvocationCardView.js";
import { unwrapToolCallBridge } from "../cards/toolInvocationHelpers.js";
import { createPlanCard } from "../cards/PlanCardView.js";
import { createAttachmentChip } from "../cards/AttachmentChipView.js";
import {
  createAudioAttachmentCard,
  createVideoAttachmentCard,
  isAudioAttachmentPart,
  isVideoAttachmentPart,
} from "../cards/MediaAttachmentCardView.js";
import { createHostedToolCard } from "../cards/HostedToolCardView.js";
import { createResponseReferences, responseReferencesFromAnnotations } from "../cards/responseReferences.js";
import { createCompactionCard } from "../cards/CompactionCardView.js";
import { createClearCard } from "../cards/ClearCardView.js";
import { createNewTaskCard } from "../cards/NewTaskCardView.js";
import { createDemoConfirmCard } from "../cards/DemoConfirmCardView.js";
import { createDemoAnnotationCard } from "../cards/DemoAnnotationCardView.js";
import type { DemoAnnotationLightboxImage } from "../cards/DemoAnnotationLightbox.js";
import { createReasoningBlock, estimateReasoningTokensFromText } from "../cards/ReasoningBlockView.js";
import {
  createTurnErrorCard,
  isTurnErrorMessage,
  isTurnErrorTextPart,
  type RetryOutcome,
  type TurnErrorRetryPayload,
} from "../cards/TurnErrorCardView.js";
import type { PlanProgressDisplay, PlanSnapshot } from "../planSnapshots.js";
import type { SubagentCardSnapshot } from "../cards/SubagentCardView.js";
import { applyUserPromptClamp } from "./userPromptClamp.js";
import {
  RETRY_CONTINUATION_PART_ID,
  STEER_CONTINUATION_PART_ID,
  WORKFLOW_STEP_PART_ID_PREFIX,
} from "../../../../../session/types.js";
import { parseDemoConfirmMessage } from "../../../../../session/demoConfirm.js";
import {
  isDemoAnnotationAttachmentName,
  parseDemoAnnotationMessage,
} from "../../../../../session/demoAnnotations.js";
import { t } from "../../../../../i18n/t.js";

export type MessagePartLike = Record<string, unknown> & { type?: string };

export type MessageLike = {
  id?: string;
  role: string;
  parts: MessagePartLike[];
  toolCallId?: string;
};

export type MessageRenderContext = {
  sessionId?: string;
  messageId?: string;
  toolNamesByCallId: Map<string, string>;
  initiallyCollapsedToolCallIds?: Set<string>;
  supersededDemoCallIds?: Set<string>;
  toolResultsByCallId: Map<string, ToolResultSnapshot>;
  plansByCreateToolCallId: Map<string, PlanSnapshot>;
  progressByToolCallId: Map<string, PlanProgressDisplay>;
  subagentsByToolCallId: Map<string, SubagentCardSnapshot>;
  subagentNamesById: Map<string, string>;
  pendingAsksByCallId: Map<string, import("../cards/toolInvocationTypes.js").PendingAskSnapshot>;
  onHandoffPassword?: import("../cards/toolInvocationTypes.js").SubmitHandoffPassword;
  onUserAskAnswer?: (
    requestId: string,
    answer: { selected: string; selections?: string[]; custom: boolean; comment?: string },
  ) => void;
  onAbortToolCall?: (toolCallId: string) => void;
  demoSettledByCallId?: Map<string, DemoSettled>;
  demoStates?: Map<string, DemoCardState>;
  demoAnnotationStore?: DemoAnnotationStore;
  onSubmitDemoParams?: (
    toolCallId: string,
    values: Record<string, string | number | boolean | null>,
    note?: string,
  ) => void | Promise<void | DemoSubmitReceipt>;
  turnErrorRetryByMessageId?: Map<string, TurnErrorRetryPayload>;
  onRetryTurnError?: (payload: TurnErrorRetryPayload) => RetryOutcome;
  revealLabel: string;
  onOpenFile: (path: string) => void;
  onRevealFile: (path: string) => void;
  onSaveFile?: (path: string) => void;
};

async function appendTextPartAsync(
  container: HTMLElement,
  text: string,
  annotations?: unknown,
  ctx?: MessageRenderContext,
): Promise<void> {
  const wrap = document.createElement("div");
  wrap.className = "message-part message-part-text";
  try {
    await renderMarkdownTextAsync(text, wrap);
  } catch (err) {
    console.error("[conversation] markdown render failed", err);
    wrap.textContent = text;
  }
  const references = createResponseReferences(responseReferencesFromAnnotations(annotations), ctx);
  if (references) wrap.append(references);
  container.append(wrap);
}

function appendTextPart(container: HTMLElement, text: string, annotations?: unknown, ctx?: MessageRenderContext): void {
  const wrap = document.createElement("div");
  wrap.className = "message-part message-part-text";
  try {
    renderMarkdownText(text, wrap, { streaming: true });
  } catch (err) {
    console.error("[conversation] markdown render failed", err);
    wrap.textContent = text;
  }
  const references = createResponseReferences(responseReferencesFromAnnotations(annotations), ctx);
  if (references) wrap.append(references);
  container.append(wrap);
}

async function appendPartAsync(
  container: HTMLElement,
  part: MessagePartLike,
  ctx: MessageRenderContext,
): Promise<void> {
  const type = part.type;
  if (type === "text" && typeof part.text === "string") {
    await appendTextPartAsync(container, part.text, part.annotations, ctx);
    return;
  }
  if (type === "reasoning" && typeof part.text === "string") {
    appendReasoningPart(container, part);
    return;
  }
  appendPart(container, part, ctx);
}

function appendReasoningPart(container: HTMLElement, part: MessagePartLike): void {
  const text = typeof part.text === "string" ? part.text : "";
  const toolHints = Array.isArray(part.toolHints)
    ? part.toolHints.filter((hint): hint is string => typeof hint === "string")
    : [];
  const rawRecords = Array.isArray(part.toolRecords) ? part.toolRecords : [];
  const toolRecords: ReasoningToolRecord[] = [];
  for (const item of rawRecords) {
    if (item === null || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (typeof record.hint !== "string" || !record.hint) continue;
    toolRecords.push({
      id: typeof record.id === "string" ? record.id : record.hint,
      hint: record.hint,
      ...(typeof record.durationMs === "number" && Number.isFinite(record.durationMs)
        ? { durationMs: record.durationMs }
        : {}),
      ...(record.failed === true ? { failed: true } : {}),
    });
  }
  if (!text.trim() && toolHints.length === 0 && toolRecords.length === 0) return;
  const stats: {
    durationMs?: number;
    tokenCount?: number;
  } = {};
  if (typeof part.durationMs === "number") stats.durationMs = part.durationMs;
  if (typeof part.tokenCount === "number") {
    stats.tokenCount = part.tokenCount;
  } else {
    stats.tokenCount = estimateReasoningTokensFromText(text);
  }
  const block = createReasoningBlock({
    text,
    mode: "collapsed",
    stats,
    toolHints,
    ...(toolRecords.length > 0 ? { toolRecords } : {}),
  });
  if (part.id === TURN_REASONING_PART_ID) block.dataset.turnReasoning = "1";
  container.append(block);
}

function isGroupableAskUserCall(
  part: MessagePartLike,
  ctx: MessageRenderContext,
): boolean {
  if (part.type !== "tool_call" || typeof part.name !== "string") return false;
  const id = typeof part.id === "string" ? part.id : "";
  if (!id) return false;
  const bridged = unwrapToolCallBridge(part.name, part.arguments);
  if (bridged.name !== "ask_user") return false;
  const pendingAsk = ctx.pendingAsksByCallId.get(id);
  if (pendingAsk?.passwordDestination) return false;
  return isConversationCardVisible(bridged.name, bridged.arguments, Boolean(pendingAsk));
}

function tryAppendAskUserGroup(
  container: HTMLElement,
  parts: readonly MessagePartLike[],
  startIndex: number,
  ctx: MessageRenderContext,
): number {
  if (!isGroupableAskUserCall(parts[startIndex]!, ctx)) return 0;
  let end = startIndex + 1;
  while (end < parts.length && isGroupableAskUserCall(parts[end]!, ctx)) {
    end += 1;
  }
  if (end - startIndex < 2) return 0;

  const items: AskUserStepperItem[] = [];
  for (let i = startIndex; i < end; i += 1) {
    const part = parts[i]!;
    const id = String(part.id);
    const bridged = unwrapToolCallBridge(String(part.name), part.arguments);
    ctx.toolNamesByCallId.set(id, bridged.name);
    const pendingAsk = ctx.pendingAsksByCallId.get(id);
    const result = ctx.toolResultsByCallId.get(id);
    const question = pendingAsk?.question ?? extractAskQuestionFromArgs(bridged.arguments);
    const parsedPrompt = !pendingAsk && !result ? parseAskPromptFromArgs(bridged.arguments) : null;
    items.push({
      id,
      question,
      ...(parsedPrompt ? { prompt: parsedPrompt } : {}),
      ...(pendingAsk
        ? {
            pendingAsk: {
              requestId: pendingAsk.requestId,
              question: pendingAsk.question,
              ...(pendingAsk.detail ? { detail: pendingAsk.detail } : {}),
              options: pendingAsk.options,
              ...(pendingAsk.optionDetails ? { optionDetails: pendingAsk.optionDetails } : {}),
              allowCustom: pendingAsk.allowCustom,
              allowMultiple: pendingAsk.allowMultiple,
              ...(pendingAsk.handoffQrPng ? { handoffQrPng: pendingAsk.handoffQrPng } : {}),
              draftKey: pendingAsk.requestId,
            },
            onAnswer: (answer) => {
              ctx.onUserAskAnswer?.(pendingAsk.requestId, answer);
            },
          }
        : {}),
      ...(result
        ? {
            answered: summarizeAskAnswerText(
              extractAskResultText(result.content),
              result.returnCode,
            ),
          }
        : {}),
    });
  }
  const groupKey = `conv-ask:${ctx.messageId ?? ""}:${items[0]!.id}`;
  container.append(
    createAskUserStepperCard({
      groupKey,
      items,
      translate: (value) => uiText(value),
    }),
  );
  return end - startIndex;
}

function appendPart(
  container: HTMLElement,
  part: MessagePartLike,
  ctx: MessageRenderContext,
): void {
  const type = part.type;
  if (type === "text" && typeof part.text === "string") {
    appendTextPart(container, part.text, part.annotations, ctx);
    return;
  }

  if (type === "model_response") return;

  if (type === "hosted_tool" && typeof part.id === "string" && typeof part.name === "string") {
    container.append(createHostedToolCard({
      id: part.id,
      name: part.name,
      status: typeof part.status === "string" ? part.status : "incomplete",
      item: part.item,
      referenceContext: ctx,
    }));
    return;
  }

  if (type === "reasoning" && typeof part.text === "string") {
    appendReasoningPart(container, part);
    return;
  }

  if (type === "context_compaction" && typeof part.summary === "string") {
    container.append(createCompactionCard());
    return;
  }

  if (type === "context_clear") {
    container.append(createClearCard());
    return;
  }

  if (type === "context_new_task") {
    container.append(createNewTaskCard());
    return;
  }

  if (type === "tool_call" && typeof part.name === "string") {
    const id = typeof part.id === "string" ? part.id : "";
    const partView = unwrapToolCallBridge(part.name, part.arguments);
    const partName = partView.name;
    const partArgs = partView.arguments;
    if (id) ctx.toolNamesByCallId.set(id, partName);
    const result = id ? ctx.toolResultsByCallId.get(id) : undefined;
    const pendingAsk = id ? ctx.pendingAsksByCallId.get(id) : undefined;

    if (partName === "update_plan" || partName === "complete_plan") {
      return;
    }

    if (partName === "present_demo" && id && ctx.supersededDemoCallIds?.has(id)) {
      return;
    }

    if (!isConversationCardVisible(partName, partArgs, Boolean(pendingAsk))) return;

    if (partName === "create_plan") {
      const plan = id ? ctx.plansByCreateToolCallId.get(id) : undefined;
      if (plan) {
        container.append(createPlanCard(plan));
        return;
      }
      if (result?.returnCode === 0) return;
    }

    const status = typeof part.status === "string" ? part.status : "pending";
    const isDispatchSubagent = partName === "dispatch_subagent";
    const isStreamingWritePreview =
      (partName === "write_file" || partName === "patch") &&
      (typeof part.argumentsRaw === "string" ||
        (partArgs !== undefined && partArgs !== null));
    if (
      !result &&
      !pendingAsk &&
      (status === "pending" || status === "running") &&
      !isDispatchSubagent &&
      !isStreamingWritePreview &&
      !isShellToolName(partName) &&
      partName !== "upload_files" &&
      partName !== "generate_image"
    ) {
      return;
    }

    if (
      partName === "display_image" ||
      partName === "capture_app_window" ||
      partName === "generate_image"
    ) {
      try {
        container.append(
          createDisplayImageCard({
            arguments: partArgs,
            ...(result ? { result } : {}),
            revealLabel: ctx.revealLabel,
            onOpen: ctx.onOpenFile,
            onReveal: ctx.onRevealFile,
            ...(partName === "generate_image"
              ? {
                  title: t("Generate Image"),
                  onSave: ctx.onSaveFile,
                  saveLabel: "Save As",
                  ...(!result ? { pendingLabel: "Generating image…" } : {}),
                }
              : {}),
            ...(partName === "capture_app_window"
              ? {
                  startCollapsed: true,
                  title: t("Capture App Window"),
                }
              : {}),
          }),
        );
      } catch (err) {
        console.error(`[conversation] ${partName} image card failed`, err);
        const fallback = document.createElement("p");
        fallback.className = "md-paragraph";
        fallback.textContent = t("Failed to render image.");
        container.append(fallback);
      }
      return;
    }

    if (partName === "display_pdf") {
      try {
        container.append(
          createDisplayPdfCard({
            arguments: partArgs,
            ...(result ? { result } : {}),
            revealLabel: ctx.revealLabel,
            onOpen: ctx.onOpenFile,
            onReveal: ctx.onRevealFile,
          }),
        );
      } catch (err) {
        console.error("[conversation] display_pdf card failed", err);
        const fallback = document.createElement("p");
        fallback.className = "md-paragraph";
        fallback.textContent = t("Failed to render PDF.");
        container.append(fallback);
      }
      return;
    }

    const planProgress = id ? ctx.progressByToolCallId.get(id) : undefined;
    const liveSubagent = id ? ctx.subagentsByToolCallId.get(id) : undefined;
    container.append(
      createToolInvocationCard({
        id,
        name: partName,
        initiallyCollapsed: ctx.initiallyCollapsedToolCallIds?.has(id) ?? false,
        status: typeof part.status === "string" ? part.status : "pending",
        arguments: partArgs,
        argumentsRaw:
          typeof part.argumentsRaw === "string" ? part.argumentsRaw : "",
        ...(result ? { result } : {}),
        ...(pendingAsk ? { pendingAsk } : {}),
        ...(ctx.onHandoffPassword ? { onHandoffPassword: ctx.onHandoffPassword } : {}),
        ...(planProgress ? { planProgress } : {}),
        ...(liveSubagent ? { subagentStatus: liveSubagent.status } : {}),
        ...(liveSubagent && typeof liveSubagent.usedTokens === "number"
          ? { subagentUsedTokens: liveSubagent.usedTokens }
          : {}),
        subagentNamesById: ctx.subagentNamesById,
        ...(ctx.onUserAskAnswer
          ? { onUserAskAnswer: ctx.onUserAskAnswer }
          : {}),
        ...(ctx.onAbortToolCall
          ? { onAbortToolCall: ctx.onAbortToolCall }
          : {}),
        ...(id && ctx.demoSettledByCallId?.has(id)
          ? { demoSettled: ctx.demoSettledByCallId.get(id)! }
          : {}),
        ...(ctx.demoStates ? { demoStates: ctx.demoStates } : {}),
        ...(ctx.demoAnnotationStore
          ? { demoAnnotationStore: ctx.demoAnnotationStore }
          : {}),
        ...(ctx.onSubmitDemoParams
          ? {
              onSubmitDemoParams: (
                values: Record<string, string | number | boolean | null>,
                note?: string,
              ) => ctx.onSubmitDemoParams?.(id, values, note),
            }
          : {}),
      }),
    );
    return;
  }

  if (type === "tool_result") return;

  if (type === "attachment") {
    const mediaInput = {
      kind: typeof part.kind === "string" ? part.kind : "file",
      uri: typeof part.uri === "string" ? part.uri : "",
      mimeType: typeof part.mimeType === "string" ? part.mimeType : "",
      ...(typeof part.name === "string" ? { name: part.name } : {}),
      ...(typeof part.sizeBytes === "number" ? { sizeBytes: part.sizeBytes } : {}),
      revealLabel: ctx.revealLabel,
      onOpen: ctx.onOpenFile,
      onReveal: ctx.onRevealFile,
      ...(ctx.onSaveFile ? { onSave: ctx.onSaveFile } : {}),
    };
    if (isAudioAttachmentPart(mediaInput)) {
      container.append(createAudioAttachmentCard(mediaInput));
      return;
    }
    if (isVideoAttachmentPart(mediaInput)) {
      container.append(createVideoAttachmentCard(mediaInput));
      return;
    }
    container.append(createAttachmentChip(mediaInput));
  }
}

function prependWorkflowStepBadgeIfPresent(
  row: HTMLElement,
  message: MessageLike,
): void {
  if (message.role !== "user") return;
  for (const part of message.parts) {
    if (
      part.type === "text" &&
      typeof part.id === "string" &&
      part.id.startsWith(WORKFLOW_STEP_PART_ID_PREFIX)
    ) {
      const label = part.id.slice(WORKFLOW_STEP_PART_ID_PREFIX.length).trim();
      row.classList.add("is-workflow-step");
      row.dataset.workflowStep = "1";
      const eyebrow = document.createElement("div");
      eyebrow.className = "workflow-step-badge";
      eyebrow.append(
        createLucideIcon(Route, { size: 12 }),
        document.createTextNode(label || t("Workflow Step")),
      );
      row.prepend(eyebrow);
      return;
    }
  }
}

function appendUserEditedTagIfPresent(
  body: HTMLElement,
  message: MessageLike,
): void {
  const edited = message.parts.some(
    (part) => part.type === "text" && part.edited === true,
  );
  if (!edited) return;
  const tag = document.createElement("span");
  tag.className = "user-prompt-edited";
  tag.textContent = t("Edited");
  body.append(tag);
}

function markTurnContinuation(row: HTMLElement, message: MessageLike): void {
  if (
    message.role === "user" &&
    message.parts.some(
      (part) => part.type === "text" && part.id === STEER_CONTINUATION_PART_ID,
    )
  ) {
    row.dataset.turnContinuation = "1";
  }
}

function createTurnErrorRow(
  message: MessageLike,
  ctx: MessageRenderContext,
): HTMLElement | null {
  if (!isTurnErrorMessage(message)) return null;
  const row = document.createElement("article");
  row.className = "conversation-msg conversation-msg-system";
  row.dataset.turnError = "1";
  if (typeof message.id === "string" && message.id.length > 0) {
    row.dataset.messageId = message.id;
  }
  const text = message.parts
    .map((part) =>
      isTurnErrorTextPart(part) ? (part as { text: string }).text : "",
    )
    .filter((chunk) => chunk.length > 0)
    .join("\n");
  const retry =
    typeof message.id === "string"
      ? (ctx.turnErrorRetryByMessageId?.get(message.id) ?? null)
      : null;
  row.append(
    createTurnErrorCard({
      text,
      retry,
      ...(ctx.onRetryTurnError ? { onRetry: ctx.onRetryTurnError } : {}),
    }),
  );
  return row;
}

function appendUserDemoConfirmPart(
  container: HTMLElement,
  part: MessagePartLike,
): boolean {
  if (part.type !== "text" || typeof part.text !== "string") return false;
  const parsed = parseDemoConfirmMessage(part.text);
  if (!parsed) return false;
  container.append(createDemoConfirmCard(parsed));
  return true;
}

function collectDemoAnnotationAttachments(
  parts: readonly MessagePartLike[],
): { images: DemoAnnotationLightboxImage[]; consumed: Set<MessagePartLike> } {
  const images: DemoAnnotationLightboxImage[] = [];
  const consumed = new Set<MessagePartLike>();
  for (const part of parts) {
    if (part.type !== "attachment") continue;
    const name = typeof part.name === "string" ? part.name : "";
    if (!isDemoAnnotationAttachmentName(name)) continue;
    const uri = typeof part.uri === "string" ? part.uri : "";
    const absPath = fileUriToPath(uri);
    if (!absPath) continue;
    consumed.add(part);
    images.push({
      src: localFileMediaUrl(absPath),
      label: `View ${images.length + 1}`,
    });
  }
  return { images, consumed };
}

function appendUserDemoAnnotationPart(
  container: HTMLElement,
  part: MessagePartLike,
  images: readonly DemoAnnotationLightboxImage[],
  ctx: MessageRenderContext,
): boolean {
  if (part.type !== "text" || typeof part.text !== "string") return false;
  const parsed = parseDemoAnnotationMessage(part.text);
  if (!parsed) return false;
  if (parsed.userText) {
    appendTextPart(container, parsed.userText, part.annotations, ctx);
  }
  container.append(createDemoAnnotationCard(parsed, images));
  return true;
}

async function appendUserDemoAnnotationPartAsync(
  container: HTMLElement,
  part: MessagePartLike,
  images: readonly DemoAnnotationLightboxImage[],
  ctx: MessageRenderContext,
): Promise<boolean> {
  if (part.type !== "text" || typeof part.text !== "string") return false;
  const parsed = parseDemoAnnotationMessage(part.text);
  if (!parsed) return false;
  if (parsed.userText) {
    await appendTextPartAsync(container, parsed.userText, part.annotations, ctx);
  }
  container.append(createDemoAnnotationCard(parsed, images));
  return true;
}

function isRetryContinuationMessage(message: MessageLike): boolean {
  return (
    message.role === "user" &&
    message.parts.some(
      (part) => part.type === "text" && part.id === RETRY_CONTINUATION_PART_ID,
    )
  );
}

export function createMessageView(
  message: MessageLike,
  ctx: MessageRenderContext,
): HTMLElement | null {
  if (message.role === "tool") return null;
  const errorRow = createTurnErrorRow(message, ctx);
  if (errorRow) return errorRow;
  if (isRetryContinuationMessage(message)) return null;

  const row = document.createElement("article");
  row.className = `conversation-msg conversation-msg-${message.role}`;
  markTurnContinuation(row, message);
  if (
    message.parts.some(
      (p) =>
        p.type === "context_compaction" ||
        p.type === "context_clear" ||
        p.type === "context_new_task",
    )
  ) {
    row.classList.add("conversation-msg-compaction");
  }
  if (typeof message.id === "string" && message.id.length > 0) {
    row.dataset.messageId = message.id;
  }

  const body = document.createElement("div");
  body.className = "conversation-msg-body";

  const partContext = { ...ctx, ...(message.id ? { messageId: message.id } : {}) };

  const visibleParts = message.parts.filter((p) => p.type !== "tool_result" && p.type !== "model_response");
  if (visibleParts.length === 0 && body.childElementCount === 0) {
    return null;
  } else {
    const hasDemoAnnotation =
      message.role === "user" &&
      visibleParts.some(
        (p) =>
          p.type === "text" &&
          typeof p.text === "string" &&
          parseDemoAnnotationMessage(p.text) !== null,
      );
    const demoAnnoAtts = hasDemoAnnotation
      ? collectDemoAnnotationAttachments(visibleParts)
      : null;
    for (let i = 0; i < visibleParts.length; i += 1) {
      const part = visibleParts[i]!;
      if (demoAnnoAtts?.consumed.has(part)) continue;
      if (message.role === "user" && appendUserDemoConfirmPart(body, part)) {
        continue;
      }
      if (
        message.role === "user" &&
        demoAnnoAtts &&
        appendUserDemoAnnotationPart(body, part, demoAnnoAtts.images, partContext)
      ) {
        continue;
      }
      const grouped = message.role === "assistant" ? tryAppendAskUserGroup(body, visibleParts, i, partContext) : 0;
      if (grouped > 0) {
        i += grouped - 1;
        continue;
      }
      appendPart(body, part, partContext);
    }
  }

  if (body.childElementCount === 0) return null;

  if (message.role === "user") {
    if (body.querySelector(".content-card-demo-confirm")) {
      row.classList.add("is-demo-confirm");
    }
    appendUserEditedTagIfPresent(body, message);
    applyUserPromptClamp(body);
    prependWorkflowStepBadgeIfPresent(row, message);
  }

  row.append(body);
  return row;
}

export async function createMessageViewAsync(
  message: MessageLike,
  ctx: MessageRenderContext,
): Promise<HTMLElement | null> {
  if (message.role === "tool") return null;
  const errorRow = createTurnErrorRow(message, ctx);
  if (errorRow) return errorRow;
  if (isRetryContinuationMessage(message)) return null;

  const row = document.createElement("article");
  row.className = `conversation-msg conversation-msg-${message.role}`;
  markTurnContinuation(row, message);
  if (
    message.parts.some(
      (p) =>
        p.type === "context_compaction" ||
        p.type === "context_clear" ||
        p.type === "context_new_task",
    )
  ) {
    row.classList.add("conversation-msg-compaction");
  }
  if (typeof message.id === "string" && message.id.length > 0) {
    row.dataset.messageId = message.id;
  }

  const body = document.createElement("div");
  body.className = "conversation-msg-body";

  const partContext = { ...ctx, ...(message.id ? { messageId: message.id } : {}) };

  const visibleParts = message.parts.filter((p) => p.type !== "tool_result" && p.type !== "model_response");
  if (visibleParts.length === 0) {
    return null;
  }
  const hasDemoAnnotation =
    message.role === "user" &&
    visibleParts.some(
      (p) =>
        p.type === "text" &&
        typeof p.text === "string" &&
        parseDemoAnnotationMessage(p.text) !== null,
    );
  const demoAnnoAtts = hasDemoAnnotation
    ? collectDemoAnnotationAttachments(visibleParts)
    : null;
  for (let i = 0; i < visibleParts.length; i += 1) {
    const part = visibleParts[i]!;
    if (demoAnnoAtts?.consumed.has(part)) continue;
    if (message.role === "user" && appendUserDemoConfirmPart(body, part)) {
      continue;
    }
    if (
      message.role === "user" &&
      demoAnnoAtts &&
      (await appendUserDemoAnnotationPartAsync(
        body,
        part,
        demoAnnoAtts.images,
        partContext,
      ))
    ) {
      continue;
    }
    const grouped = message.role === "assistant" ? tryAppendAskUserGroup(body, visibleParts, i, partContext) : 0;
    if (grouped > 0) {
      i += grouped - 1;
      continue;
    }
    await appendPartAsync(body, part, partContext);
  }

  if (body.childElementCount === 0) return null;

  if (message.role === "user") {
    if (body.querySelector(".content-card-demo-confirm")) {
      row.classList.add("is-demo-confirm");
    }
    appendUserEditedTagIfPresent(body, message);
    applyUserPromptClamp(body);
    prependWorkflowStepBadgeIfPresent(row, message);
  }

  row.append(body);
  return row;
}
