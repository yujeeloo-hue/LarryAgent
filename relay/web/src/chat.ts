import {
  findSupersededDemoCallIds,
  type DemoCardState,
  type DemoSettled,
  type DemoSubmitReceipt,
} from "../../../src/session/demoCardState.js";
import { icon } from "./icons.js";
import { el } from "./dom.js";
import { parseMarkdownBlocks, renderMarkdownBlocks } from "./markdown.js";
import {
  requestRaf,
  cancelRaf,
  createReasoningBlock,
  estimateReasoningTokensFromText,
  finalizeReasoningBlock,
  markReasoningBlockContent,
  reasoningBlockToolHints,
  reasoningBlockToolRecords,
  resumeReasoningBlockStreaming,
  setReasoningBlockStatusText,
  setReasoningBlockStats,
  setReasoningBlockText,
  setReasoningBlockToolHints,
  upsertReasoningToolRecord,
  type ReasoningToolRecord,
} from "./reasoningBlock.js";
import {
  armLiveOutcomeFade,
  createToolInvocationCard,
  toolCardHasPreview,
  unwrapToolCallBridge,
  updateToolCardPreview,
  type AskUserAnswer,
  type PendingAskSnapshot,
  type ToolCallPart,
} from "./toolCards.js";
import {
  TOOL_SLOT_CLASS,
  ToolCardStacks,
  syncSlotIdentity,
  wrapStackableCard,
} from "./toolCardStacks.js";
import { createDemoConfirmCard } from "./demoCard.js";
import {
  captureDiffFoldState,
  restoreDiffFoldState,
} from "../../../src/shared/conversationCards/diffView.js";
import { WORKFLOW_STEP_PART_ID_PREFIX } from "../../../src/session/types.js";
import {
  extractAskQuestionFromArgs,
  extractAskResultText,
  parseAskPromptFromArgs,
  summarizeAskAnswerText,
} from "../../../src/shared/askUser.js";
import {
  createAskUserStepperCard,
  type AskUserStepperItem,
} from "../../../src/shared/askUserStepper.js";
import { parseDemoConfirmMessage } from "../../../src/session/demoConfirm.js";
import { uploadLiveFromPayload } from "./uploadCard.js";
import { patchUploadLiveZone } from "./uploadCardView.js";
import {
  buildPlansByCreateToolCallId,
  createPlanCard,
  createPlanToolCard,
} from "./planCards.js";
import type { Message, Session, StreamEvent, ToolResultPart } from "./types.js";
import {
  isConversationCardVisible,
  projectTranscriptMessages,
  pushToolHint,
  toolHintLabel,
} from "../../../src/renderer/src/screens/conversation/turnDisplay.js";
import { isAnimatedProgressText } from "../../../src/renderer/src/screens/conversation/turnProgress.js";
import { ConversationAutoScroll } from "../../../src/renderer/src/ui/ConversationAutoScroll.js";
import { ConversationScrollViewport } from "../../../src/renderer/src/ui/ConversationScrollViewport.js";
import { diffMessageSequences } from "./convDiff.js";
import { messageRenderSignature, partRenderSignature } from "./sessionRenderState.js";

export type ChatStreamCallbacks = {
  pendingAsk?: PendingAskSnapshot | null;
  onAnswerAsk?: (requestId: string, answer: AskUserAnswer) => void;
  demoSettledByCallId?: Map<string, DemoSettled> | null;
  demoOpenCallId?: string | null;
  demoStates?: Map<string, DemoCardState>;
  onSubmitDemoParams?: (
    toolCallId: string,
    values: Record<string, string | number | boolean | null>,
    note?: string,
  ) => void | Promise<void | DemoSubmitReceipt>;
  onOpenBackgroundTask?: (taskId: string) => void;
};


const REASONING_MIN_PAINT_MS = 100;

/** Card sub-views whose scroll offset must survive a snapshot swap. */
const TOOL_SCROLL_SELECTOR = [
  ".tool-file-lines",
  ".content-card-terminal",
  ".content-card-table-scroll",
  ".content-card-svg-preview",
].join(",");
const REASONING_MAX_PAINT_MS = 280;
const REASONING_TAIL_CHARS = 12_000;
const REASONING_META_TICK_MS = 250;
const SCROLL_BOTTOM_EASE = 0.22;
const SCROLL_BOTTOM_SNAP_PX = 2;

function workflowStepLabelOf(msg: Message): string | null {
  for (const part of msg.parts) {
    if (
      part.type === "text" &&
      typeof part.id === "string" &&
      part.id.startsWith(WORKFLOW_STEP_PART_ID_PREFIX)
    ) {
      return part.id.slice(WORKFLOW_STEP_PART_ID_PREFIX.length).trim();
    }
  }
  return null;
}

function userMessageNode(msg: Message): HTMLElement {
  const body = el("div", { class: "conversation-msg-body" });
  const workflowLabel = workflowStepLabelOf(msg);
  let demoConfirm = false;
  for (const part of msg.parts) {
    if (part.type === "text") {
      const parsed = parseDemoConfirmMessage(part.text);
      if (parsed) {
        demoConfirm = true;
        body.append(createDemoConfirmCard(parsed));
        continue;
      }
      body.append(el("div", { class: "message-part-text" }, part.text));
    } else if (part.type === "attachment") {
      body.append(el("div", { class: "chat-attachment-chip" }, icon("file", 12), part.name ?? part.uri));
    }
  }
  const row = el("div", { class: "conversation-msg conversation-msg-user" }, body);
  if (demoConfirm) row.classList.add("is-demo-confirm");
  if (workflowLabel !== null) {
    const badgeIcon = el("span", { class: "workflow-step-badge-icon", "aria-hidden": "true" });
    badgeIcon.innerHTML = icon("route", 12);
    row.prepend(
      el(
        "div",
        { class: "workflow-step-badge" },
        badgeIcon,
        el("span", {}, workflowLabel || "Workflow Step"),
      ),
    );
    row.classList.add("is-workflow-step");
    row.dataset.workflowStep = "1";
  }
  return row;
}

function hasVisibleContent(node: Element): boolean {
  if (node.classList.contains("conversation-reasoning")) return false;
  if ((node.textContent ?? "").trim()) return true;
  return node.querySelector("img, video, iframe, canvas, svg") !== null;
}

function hasVisibleContentAfter(block: HTMLElement, root: HTMLElement): boolean {
  let node: Element = block;
  while (node !== root) {
    for (let sib = node.nextElementSibling; sib; sib = sib.nextElementSibling) {
      if (hasVisibleContent(sib)) return true;
    }
    const parent = node.parentElement;
    if (!parent) return true;
    node = parent;
  }
  return false;
}

function markerNode(kind: "compaction" | "clear", summary?: string): HTMLElement {
  if (kind === "clear") {
    return el("div", { class: "chat-marker" }, icon("refresh", 12), "Context cleared — earlier messages kept in history");
  }
  return el("div", { class: "chat-marker" }, icon("fold", 12), summary ? `Context compacted — ${summary}` : "Context compacted");
}

export type ChatStreamGroup = { sig: string; nodes: HTMLElement[] };

type ChatRenderContext = {
  resultsByCallId: Map<string, ToolResultPart>;
  plansByCreateToolCallId: ReturnType<typeof buildPlansByCreateToolCallId>["plansByCreateToolCallId"];
  progressByToolCallId: ReturnType<typeof buildPlansByCreateToolCallId>["progressByToolCallId"];
  supersededDemoCallIds: Set<string>;
  pendingCallId: string | null;
  callbacks?: ChatStreamCallbacks;
};

function chatRenderContext(session: Session, callbacks?: ChatStreamCallbacks): ChatRenderContext {
  const resultsByCallId = new Map<string, ToolResultPart>();
  const { plansByCreateToolCallId, progressByToolCallId } =
    buildPlansByCreateToolCallId(session.messages, session.plan);
  const supersededDemoCallIds = findSupersededDemoCallIds(
    session.messages as unknown as readonly { role: string; parts: readonly Record<string, unknown>[] }[],
  );
  for (const msg of session.messages) {
    if (msg.role !== "tool") continue;
    for (const part of msg.parts) {
      if (part.type === "tool_result") resultsByCallId.set(part.toolCallId, part);
    }
  }
  return {
    resultsByCallId,
    plansByCreateToolCallId,
    progressByToolCallId,
    supersededDemoCallIds,
    pendingCallId: callbacks?.pendingAsk?.toolCallId ?? null,
    callbacks,
  };
}

export function visibleProjectedMessages(
  session: Session,
  callbacks?: ChatStreamCallbacks,
): Message[] {
  const pendingCallId = callbacks?.pendingAsk?.toolCallId;
  const projected = projectTranscriptMessages(
    session.messages,
    pendingCallId ? new Set([pendingCallId]) : undefined,
  );
  return projected.filter(
    (msg) =>
      msg.role !== "tool" &&
      (msg.role !== "system" ||
        msg.parts.some((part) => part.type === "background_task_notice")),
  );
}

function projectedGroupSignature(msg: Message, ctx: ChatRenderContext): string {
  const base = messageRenderSignature(msg);
  const calls = msg.parts.filter((part) => part.type === "tool_call");
  if (calls.length === 0) return base;
  const lines = calls.map((part) => {
    const id = (part as ToolCallPart).id;
    const result = ctx.resultsByCallId.get(id);
    const progress = ctx.progressByToolCallId.get(id);
    const plan = ctx.plansByCreateToolCallId.get(id);
    return [
      id,
      ctx.pendingCallId === id ? (ctx.callbacks?.pendingAsk?.requestId ?? "pending") : "-",
      result ? partRenderSignature(result) : "-",
      progress ? messageRenderSignature(progress) : "-",
      plan ? messageRenderSignature(plan) : "-",
    ].join("|");
  });
  return `${base}\n${lines.join("\n")}`;
}

function formatBgNoticeDuration(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return `${sec}s`;
  return `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, "0")}s`;
}

function backgroundTaskNoticeNode(
  part: Extract<Message["parts"][number], { type: "background_task_notice" }>,
  callbacks?: ChatStreamCallbacks,
): HTMLElement {
  const iconName =
    part.status === "done"
      ? "check"
      : part.status === "failed"
        ? "x"
        : "stop";
  const text =
    part.status === "done"
      ? `Background task completed · ${part.label} · ${formatBgNoticeDuration(part.durationMs)}`
      : part.status === "failed"
        ? `Background task failed · ${part.label} · exit ${part.exitCode ?? 1}`
        : part.status === "interrupted"
          ? `Background task interrupted · ${part.label}`
          : `Background task stopped · ${part.label}`;
  const nodes: Array<HTMLElement | string> = [
    el("span", { class: `bg-panel-status is-${part.status}`, "aria-hidden": "true" }, icon(iconName, 11)),
    el("span", {}, text),
  ];
  if (part.taskId && callbacks?.onOpenBackgroundTask) {
    nodes.push(
      el("span", { "aria-hidden": "true" }, "·"),
      el(
        "button",
        {
          class: "bg-task-notice-link",
          type: "button",
          onclick: () => callbacks.onOpenBackgroundTask?.(part.taskId),
        },
        "View logs",
      ),
    );
  }
  return el("div", { class: "bg-task-notice" }, ...nodes);
}

function renderProjectedMessage(target: DocumentFragment | HTMLElement, msg: Message, ctx: ChatRenderContext): void {
  const callbacks = ctx.callbacks;
  const pendingCallId = ctx.pendingCallId;
  const resultsByCallId = ctx.resultsByCallId;
  const plansByCreateToolCallId = ctx.plansByCreateToolCallId;
  const progressByToolCallId = ctx.progressByToolCallId;
  const flow = target;

    const bgNoticeOnly =
      (msg.role === "system" || msg.role === "user") &&
      msg.parts.length > 0 &&
      msg.parts.every((p) => p.type === "background_task_notice");
    if (bgNoticeOnly) {
      for (const part of msg.parts) {
        if (part.type === "background_task_notice") {
          flow.append(backgroundTaskNoticeNode(part, callbacks));
        }
      }
      return;
    }

    if (msg.role === "user") {
      const hasMarker = msg.parts.some((p) => p.type === "context_compaction" || p.type === "context_clear");
      for (const part of msg.parts) {
        if (part.type === "context_compaction") flow.append(markerNode("compaction", part.summary));
        else if (part.type === "context_clear") flow.append(markerNode("clear"));
      }
      if (!hasMarker && msg.parts.length > 0) flow.append(userMessageNode(msg));
      return;
    }

    const body = el("div", { class: "conversation-msg-body" });
    let hasContent = false;
    const isGroupableAsk = (candidate: Message["parts"][number] | undefined): candidate is ToolCallPart => {
      if (!candidate || candidate.type !== "tool_call" || !candidate.id) return false;
      const bridged = unwrapToolCallBridge(candidate.name, candidate.arguments);
      return bridged.name === "ask_user" && isConversationCardVisible(bridged.name, bridged.arguments, candidate.id === pendingCallId);
    };
    for (let partIndex = 0; partIndex < msg.parts.length; partIndex += 1) {
      const part = msg.parts[partIndex]!;
      switch (part.type) {
        case "reasoning":
          const rawHints = (part as { toolHints?: unknown }).toolHints;
          const toolHints = Array.isArray(rawHints)
            ? rawHints.filter((hint): hint is string => typeof hint === "string")
            : [];
          const rawRecords = (part as { toolRecords?: unknown }).toolRecords;
          const toolRecords: ReasoningToolRecord[] = [];
          if (Array.isArray(rawRecords)) {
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
          }
          if (!part.text.trim() && toolHints.length === 0 && toolRecords.length === 0) break;
          const block = createReasoningBlock({
            text: part.text,
            mode: "collapsed",
            toolHints,
            ...(toolRecords.length > 0 ? { toolRecords } : {}),
          });
          if (part.id === "turn-reasoning") block.dataset.turnReasoning = "1";
          const durationMs = (part as { durationMs?: unknown }).durationMs;
          if (typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs > 0) {
            block.dataset.durationMs = String(Math.round(durationMs));
          }
          body.append(block);
          hasContent = true;
          break;
        case "text": {
          if (!part.text.trim()) break;
          const md = el("div", { class: "message-part-text" });
          renderMarkdownBlocks(parseMarkdownBlocks(part.text), md);
          body.append(md);
          hasContent = true;
          break;
        }
        case "tool_call": {
          if (isGroupableAsk(part) && isGroupableAsk(msg.parts[partIndex + 1])) {
            let end = partIndex + 2;
            while (end < msg.parts.length && isGroupableAsk(msg.parts[end])) end += 1;
            const livePending = callbacks?.pendingAsk;
            const items: AskUserStepperItem[] = [];
            for (let i = partIndex; i < end; i += 1) {
              const call = msg.parts[i] as ToolCallPart;
              const callBridged = unwrapToolCallBridge(call.name, call.arguments);
              const matchedPending = livePending && livePending.toolCallId === call.id ? livePending : undefined;
              const callResult = resultsByCallId.get(call.id);
              const parsedPrompt = !matchedPending && !callResult ? parseAskPromptFromArgs(callBridged.arguments) : null;
              items.push({
                id: call.id,
                question: matchedPending?.question ?? extractAskQuestionFromArgs(callBridged.arguments),
                ...(parsedPrompt ? { prompt: parsedPrompt } : {}),
                ...(matchedPending
                  ? {
                      pendingAsk: {
                        requestId: matchedPending.requestId,
                        question: matchedPending.question,
                        ...(matchedPending.detail ? { detail: matchedPending.detail } : {}),
                        options: matchedPending.options,
                        ...(matchedPending.optionDetails ? { optionDetails: matchedPending.optionDetails } : {}),
                        allowCustom: Boolean(matchedPending.allowCustom),
                        allowMultiple: Boolean(matchedPending.allowMultiple),
                        ...(matchedPending.handoffQrPng ? { handoffQrPng: matchedPending.handoffQrPng } : {}),
                        draftKey: matchedPending.requestId,
                      },
                      onAnswer: (answer) => {
                        callbacks?.onAnswerAsk?.(matchedPending.requestId, answer);
                      },
                    }
                  : {}),
                ...(callResult
                  ? {
                      answered: summarizeAskAnswerText(
                        extractAskResultText(callResult.content),
                        callResult.returnCode,
                      ),
                    }
                  : {}),
              });
            }
            body.append(
              wrapStackableCard(
                createAskUserStepperCard({
                  groupKey: `relay-ask:${msg.id ?? ""}:${items[0]!.id}`,
                  items,
                  readonly: !callbacks?.onAnswerAsk,
                }),
                "ask_user",
              ),
            );
            partIndex = end - 1;
            hasContent = true;
            break;
          }
          const bridged = unwrapToolCallBridge(part.name, part.arguments);
          if (bridged.name === "present_demo" && part.id && ctx.supersededDemoCallIds.has(part.id)) break;
          if (!isConversationCardVisible(bridged.name, bridged.arguments, part.id === pendingCallId)) break;
          const toolPart = bridged.name === part.name
            ? part
            : ({ ...part, name: bridged.name, arguments: bridged.arguments } as typeof part);
          if (toolPart.name === "create_plan") {
            const plan = plansByCreateToolCallId.get(toolPart.id);
            if (plan) {
              body.append(createPlanCard(plan));
              hasContent = true;
              break;
            }
          } else if (toolPart.name === "update_plan" || toolPart.name === "complete_plan") {
            const progress = progressByToolCallId.get(toolPart.id);
            if (progress) {
              body.append(createPlanToolCard(toolPart, progress));
              hasContent = true;
              break;
            }
          }
          body.append(
            wrapStackableCard(
              createToolInvocationCard(toolPart, resultsByCallId.get(toolPart.id), callbacks),
              toolPart.name,
            ),
          );
          hasContent = true;
          break;
        }
        case "attachment":
          body.append(el("div", { class: "chat-attachment-chip" }, icon("file", 12), part.name ?? part.uri));
          hasContent = true;
          break;
        default:
          break;
      }
    }
    if (!hasContent) return;
    flow.append(el("div", { class: "conversation-msg conversation-msg-assistant" }, body));
}

function projectedMessageNodes(msg: Message, ctx: ChatRenderContext): HTMLElement[] {
  const fragment = document.createDocumentFragment();
  renderProjectedMessage(fragment, msg, ctx);
  return [...fragment.children] as HTMLElement[];
}

export function buildChatStream(
  session: Session,
  callbacks?: ChatStreamCallbacks,
): { flow: HTMLElement; groups: ChatStreamGroup[] } {
  const flow = el("div", { class: "conversation-flow" });
  const ctx = chatRenderContext(session, callbacks);
  const groups: ChatStreamGroup[] = [];
  for (const msg of visibleProjectedMessages(session, callbacks)) {
    const nodes = projectedMessageNodes(msg, ctx);
    groups.push({ sig: projectedGroupSignature(msg, ctx), nodes });
    flow.append(...nodes);
  }
  return { flow, groups };
}

export function renderChatStream(
  session: Session,
  callbacks?: ChatStreamCallbacks,
): HTMLElement {
  const { flow } = buildChatStream(session, callbacks);
  // `buildChatStream` leaves stacking to its single live owner; a standalone
  // render owns its own flow, so it reconciles here.
  new ToolCardStacks().reconcileFlow(flow);
  return flow;
}

export class ChatLiveStream {
  private body: HTMLElement | null = null;
  private textHost: HTMLElement | null = null;
  private textBuffer = "";

  private thoughtPinned = false;
  private reasoningBuffer = "";
  private reasoningJoinPending = false;
  private reasoningEl: HTMLElement | null = null;
  private reasoningStartedAt = 0;
  private reasoningPaintTimer: number | null = null;
  private reasoningPaintRafId: number | null = null;
  private reasoningPaintQueued = false;
  private lastReasoningPaintAt = 0;
  private reasoningBodyScrollRafId: number | null = null;
  private reasoningMetaTimer: number | null = null;
  private renderTimer: number | null = null;
  private hasAppendedToolCard = false;
  private toolArgsRaw = new Map<string, string>();
  private stacks = new ToolCardStacks();

  private callbacks: ChatStreamCallbacks | null = null;

  readonly autoScroll: ConversationAutoScroll;
  private scrollViewport: ConversationScrollViewport | null = null;

  private groups: ChatStreamGroup[] | null;

  constructor(
    private flow: HTMLElement,
    scroller: HTMLElement,
    following = true,
    onScrollChange?: () => void,
    groups?: ChatStreamGroup[],
  ) {
    this.autoScroll = new ConversationAutoScroll(scroller, flow, onScrollChange, following);
    this.groups = groups ?? null;
    // The live stream is the single stacking owner for this flow.
    this.stacks.reconcileFlow(this.flow);
  }

  syncMessages(session: Session): "same" | "tail" | "replace" {
    const groups = this.groups;
    if (!groups) return "replace";
    const ctx = chatRenderContext(session, this.callbacks ?? undefined);
    const messages = visibleProjectedMessages(session, this.callbacks ?? undefined);
    const next = messages.map((msg) => ({ msg, sig: projectedGroupSignature(msg, ctx) }));
    const diff = diffMessageSequences(groups.map((group) => group.sig), next.map((item) => item.sig));
    if (diff.kind === "same") return "same";
    if (diff.kind === "replace") return "replace";
    this.reset();
    const kept = groups.slice(0, diff.from);
    const keptNodes = new Set<Node>();
    for (const group of kept) {
      for (const node of group.nodes) keptNodes.add(node);
    }
    for (const child of [...this.flow.children]) {
      if (!keptNodes.has(child)) child.remove();
    }
    for (const item of next.slice(diff.from)) {
      const nodes = projectedMessageNodes(item.msg, ctx);
      this.flow.append(...nodes);
      kept.push({ sig: item.sig, nodes });
    }
    this.groups = kept;
    this.stacks.reconcileFlow(this.flow);
    this.scroll();
    return "tail";
  }

  attachComposerViewport(scroller: HTMLElement, composer: HTMLElement): void {
    this.scrollViewport?.destroy();
    this.scrollViewport = new ConversationScrollViewport(scroller, this.flow, composer, () => {
      this.autoScroll.snapIfFollowing();
      this.autoScroll.contentChanged();
    });
  }

  shouldShowScrollBottomButton(): boolean {
    return this.scrollViewport?.shouldShowButton(this.autoScroll.following) ?? false;
  }

  destroy(): void {
    this.scrollViewport?.destroy();
    this.scrollViewport = null;
    this.autoScroll.destroy();
    this.resetReasoningState();
    if (this.renderTimer !== null) window.clearTimeout(this.renderTimer);
    this.renderTimer = null;
  }

  setCallbacks(callbacks: ChatStreamCallbacks | null): void {
    this.callbacks = callbacks;
  }

  updateDemoScan(scan: {
    settledByCallId: Map<string, DemoSettled>;
    openCallId: string | null;
  }): void {
    this.callbacks = {
      ...(this.callbacks ?? {}),
      demoSettledByCallId: scan.settledByCallId,
      demoOpenCallId: scan.openCallId,
    };
  }

  attachPendingAsk(ask: PendingAskSnapshot): boolean {
    const card = this.flow.querySelector<HTMLElement>(
      `.content-card-tool-invocation[data-tool-call-id="${ask.toolCallId.replace(/["\\]/g, "\\$&")}"]`,
    );
    if (!card) return false;
    const part: ToolCallPart = {
      type: "tool_call",
      id: ask.toolCallId,
      name: card.dataset.toolName ?? "ask_user",
      status: "running",
      arguments: {},
      argumentsRaw: "",
    };
    const fresh = createToolInvocationCard(part, undefined, {
      pendingAsk: ask,
      onAnswerAsk: this.callbacks?.onAnswerAsk,
    });
    if (fresh.tagName === "DETAILS") (fresh as HTMLDetailsElement).open = true;
    card.replaceWith(fresh);
    this.scroll();
    return true;
  }

  private ensure(): void {
    if (this.body) return;
    this.body = el("div", { class: "conversation-msg conversation-msg-assistant" });
    const body = el("div", { class: "conversation-msg-body" });
    this.body.append(body);
    this.textHost = el("div", { class: "message-part-text" });
    this.flow.append(this.body);
    this.body = body;
    this.body.append(this.textHost);
  }

  apply(event: StreamEvent): void {
    switch (event.type) {
      case "reasoning_delta": {
        if (event.text.length === 0) break;
        const block = this.beginThought();
        if (this.reasoningJoinPending) {
          this.reasoningJoinPending = false;
          this.reasoningBuffer += "\n\n";
        }
        this.reasoningBuffer += event.text;
        if (this.reasoningBuffer.trim()) markReasoningBlockContent(block);
        if (this.reasoningEl?.classList.contains("is-open")) {
          this.scheduleReasoningPaint();
        }
        break;
      }
      case "text_delta": {
        this.appendRevealedText(event.text);
        break;
      }
      case "tool_call_delta": {
        const id = typeof event.id === "string" ? event.id : "";
        const delta =
          typeof event.argumentsRawDelta === "string" ? event.argumentsRawDelta : "";
        if (!id || !delta) break;
        const raw = (this.toolArgsRaw.get(id) ?? "") + delta;
        this.toolArgsRaw.set(id, raw);
        const card = this.flow.querySelector<HTMLElement>(
          `.content-card-tool-invocation[data-tool-call-id="${id.replace(/["\\]/g, "\\$&")}"]`,
        );
        const name = card?.dataset.toolName;
        if (!card || !name) break;
        if (updateToolCardPreview(card, { name, argumentsRaw: raw })) {
          this.scroll();
          break;
        }
        // The card was painted before any arguments arrived: once the streamed
        // text yields a preview, rebuild it so the preview body exists at all.
        if (!toolCardHasPreview(name, raw)) break;
        const fresh = createToolInvocationCard({
          type: "tool_call",
          id,
          name,
          status: "running",
          arguments: {},
          argumentsRaw: raw,
        }, undefined, this.callbacks ?? undefined);
        const slot = card.parentElement;
        card.replaceWith(fresh);
        if (slot?.classList.contains(TOOL_SLOT_CLASS)) syncSlotIdentity(slot, fresh);
        this.scroll();
        break;
      }
      case "tool_call": {
        this.foldHeldText();
        const bridged = unwrapToolCallBridge(event.name, event.arguments);
        const hint = toolHintLabel(event.name, event.arguments);
        if (hint) this.noteToolHint(hint);
        if (hint && typeof event.id === "string" && event.id) {
          this.noteToolRecord({ id: event.id, hint });
        }
        if (!isConversationCardVisible(bridged.name, bridged.arguments)) break;
        this.ensure();
        this.hasAppendedToolCard = true;
        {
          const streamedRaw =
            typeof event.id === "string" ? this.toolArgsRaw.get(event.id) : undefined;
          const argumentsRaw =
            typeof event.argumentsRaw === "string" && event.argumentsRaw
              ? event.argumentsRaw
              : (streamedRaw ?? "");
          this.body!.append(wrapStackableCard(createToolInvocationCard({
            type: "tool_call",
            id: event.id,
            name: bridged.name,
            status: "running",
            arguments: (bridged.arguments ?? {}) as ToolCallPart["arguments"],
            argumentsRaw,
          }, undefined, this.callbacks ?? undefined), bridged.name));
        }
        this.settleThought();
        this.stacks.reconcileFlow(this.flow);
        this.scroll();
        break;
      }
      case "tool_live": {
        if (event.kind === "upload" && typeof event.toolCallId === "string") {
          const zone = this.flow.querySelector<HTMLElement>(
            `.content-card-tool-invocation[data-tool-call-id="${event.toolCallId.replace(/["\\]/g, "\\$&")}"] .content-card-tool-upload-zone`,
          );
          const state = zone ? uploadLiveFromPayload(event.payload) : null;
          if (zone && state) patchUploadLiveZone(zone, state);
        }
        break;
      }
      case "error": {
        this.ensure();
        this.body!.append(el("div", { class: "chat-error-line" }, icon("warn", 13), event.message));
        this.scroll();
        break;
      }
      default:
        break;
    }
  }

  private beginThought(): HTMLElement {
    const block = this.ensureTurnReasoningBlock({ pinToBottom: true });
    setReasoningBlockStatusText(block, "");
    if (!this.reasoningStartedAt) this.reasoningStartedAt = Date.now();
    this.ensureReasoningMetaTicker();
    return block;
  }

  private ensureTurnReasoningBlock(options?: { pinToBottom?: boolean }): HTMLElement {
    if (this.thoughtPinned && this.reasoningEl) {
      this.finalizeReasoning();
      this.resetReasoningState();
    }
    this.thoughtPinned = false;
    const detached = !this.reasoningEl || !this.reasoningEl.isConnected;
    if (detached) {
      this.reasoningBuffer = "";
      this.reasoningEl = null;
      if (!this.body) this.adoptTrailingThought();
    }
    this.ensure();
    if (!this.reasoningEl) {
      const block = createReasoningBlock({ text: "", mode: "streaming" });
      block.dataset.turnReasoning = "1";
      this.bindLiveToggle(block);
      this.reasoningEl = block;
      this.body!.append(block);
      this.settleThought(options?.pinToBottom === true);
      this.scroll();
    } else if (this.reasoningEl.dataset.mode !== "streaming") {
      resumeReasoningBlockStreaming(this.reasoningEl, this.currentReasoningStats());
      this.settleThought(options?.pinToBottom === true);
    }
    return this.reasoningEl;
  }

  private bindLiveToggle(block: HTMLElement): void {
    if (block.dataset.liveToggle === "1") return;
    block.dataset.liveToggle = "1";
    block
      .querySelector(".conversation-reasoning-toggle")
      ?.addEventListener("click", () => {
        if (
          this.reasoningEl === block &&
          block.classList.contains("is-open") &&
          block.dataset.mode === "streaming"
        ) {
          this.flushReasoningPaint();
        }
      });
  }

  private adoptTrailingThought(): void {
    const blocks = this.flow.querySelectorAll<HTMLElement>(
      ".conversation-reasoning[data-turn-reasoning='1']",
    );
    const block = blocks[blocks.length - 1];
    if (!block || hasVisibleContentAfter(block, this.flow)) return;
    const body = block.closest<HTMLElement>(".conversation-msg-body");
    if (!body || !this.flow.contains(body)) return;
    this.body = body;
    this.textHost = null;
    this.textBuffer = "";
    this.bindLiveToggle(block);
    this.reasoningEl = block;
    const seeded = block.querySelector<HTMLElement>(".conversation-reasoning-cot")?.textContent ?? "";
    this.reasoningBuffer = seeded.trim() ? seeded : "";
    this.reasoningJoinPending = this.reasoningBuffer.length > 0;
    const priorMs = Number(block.dataset.durationMs);
    this.reasoningStartedAt = Date.now() - (Number.isFinite(priorMs) && priorMs > 0 ? priorMs : 0);
  }

  setStatusLine(text: string, show: boolean): void {
    const trimmed = text.trim();
    if (!show || !trimmed) {
      this.removeEmptyStatusRow();
      return;
    }
    const block = this.ensureTurnReasoningBlock({ pinToBottom: true });
    setReasoningBlockStatusText(block, trimmed, {
      animated: isAnimatedProgressText(trimmed),
    });
    this.scroll();
  }

  private isEmptyStatusRow(block: HTMLElement): boolean {
    if (this.reasoningBuffer.trim()) return false;
    if (reasoningBlockToolHints(block).length > 0) return false;
    if (reasoningBlockToolRecords(block).length > 0) return false;
    const body = block.querySelector<HTMLElement>(".conversation-reasoning-body");
    return !body?.textContent?.trim();
  }

  private removeEmptyStatusRow(): void {
    const block = this.reasoningEl;
    if (!block || !block.isConnected || block.dataset.mode !== "streaming") return;
    if (!this.isEmptyStatusRow(block)) return;
    block.remove();
    this.resetReasoningState();
  }

  private settleThought(pinToBottom = false): void {
    const block = this.reasoningEl;
    const body = this.body;
    if (this.thoughtPinned || !block || !body || !block.isConnected) return;
    if (!pinToBottom && this.isEmptyStatusRow(block)) return;
    if (body.lastElementChild !== block) body.append(block);
  }

  private noteToolHint(hint: string): void {
    const block = this.beginThought();
    const hints = reasoningBlockToolHints(block);
    pushToolHint(hints, hint);
    setReasoningBlockToolHints(block, hints);
  }

  private noteToolRecord(record: ReasoningToolRecord): void {
    const blocks = [
      ...this.flow.querySelectorAll<HTMLElement>(".conversation-reasoning"),
    ].reverse();
    for (const block of blocks) {
      if (reasoningBlockToolRecords(block).some((item) => item.id === record.id)) {
        upsertReasoningToolRecord(block, record);
        return;
      }
    }
    const current = this.beginThought();
    upsertReasoningToolRecord(current, record);
  }

  private foldHeldText(): void {
    this.flushText();
  }

  private appendRevealedText(text: string): void {
    if (!this.thoughtPinned && !text.trim()) return;
    this.finalizeReasoning();
    this.ensure();
    this.thoughtPinned = true;
    if (!this.textHost) {
      this.textHost = el("div", { class: "message-part-text" });
      this.textBuffer = "";
      this.body!.append(this.textHost);
    } else if (this.body!.lastElementChild !== this.textHost) {
      this.flushText();
      this.textHost = el("div", { class: "message-part-text" });
      this.textBuffer = "";
      this.body!.append(this.textHost);
    }
    this.textBuffer += text;
    if (this.renderTimer !== null) window.clearTimeout(this.renderTimer);
    this.renderTimer = window.setTimeout(() => {
      this.renderTimer = null;
      if (!this.textHost) return;
      const md = el("div", { class: "message-part-text" });
      renderMarkdownBlocks(parseMarkdownBlocks(this.textBuffer), md);
      this.textHost!.replaceChildren(...md.childNodes);
      this.scroll();
    }, 180);
  }

  reset(): void {
    this.finalizeReasoning();
    this.reasoningEl = null;
    this.reasoningBuffer = "";
    this.body = null;
    this.textHost = null;
    this.textBuffer = "";
    this.thoughtPinned = false;
    if (this.renderTimer !== null) window.clearTimeout(this.renderTimer);
    this.renderTimer = null;
    this.hasAppendedToolCard = false;
    this.toolArgsRaw.clear();
    this.stacks.clear();
    this.stacks = new ToolCardStacks();
  }

  finish(): void {
    this.finalizeReasoning();
    this.flushText();
    this.stacks.reconcileFlow(this.flow);
    this.scroll();
  }

  private resetReasoningState(): void {
    this.reasoningBuffer = "";
    this.reasoningJoinPending = false;
    this.reasoningEl = null;
    this.reasoningStartedAt = 0;
    this.reasoningPaintQueued = false;
    if (this.reasoningPaintTimer !== null) {
      window.clearTimeout(this.reasoningPaintTimer);
      this.reasoningPaintTimer = null;
    }
    if (this.reasoningPaintRafId !== null) {
      cancelRaf(this.reasoningPaintRafId);
      this.reasoningPaintRafId = null;
    }
    if (this.reasoningBodyScrollRafId !== null) {
      cancelRaf(this.reasoningBodyScrollRafId);
      this.reasoningBodyScrollRafId = null;
    }
    if (this.reasoningMetaTimer !== null) {
      window.clearInterval(this.reasoningMetaTimer);
      this.reasoningMetaTimer = null;
    }
  }

  private finalizeReasoning(): void {
    if (!this.reasoningEl) return;
    if (
      this.reasoningBuffer.trim().length === 0 &&
      reasoningBlockToolHints(this.reasoningEl).length === 0
    ) {
      this.reasoningEl.remove();
      this.resetReasoningState();
      return;
    }
    this.flushReasoningPaint({ full: true });
    finalizeReasoningBlock(this.reasoningEl, this.currentReasoningStats());
    if (this.reasoningMetaTimer !== null) {
      window.clearInterval(this.reasoningMetaTimer);
      this.reasoningMetaTimer = null;
    }
  }

  private currentReasoningStats(): { durationMs: number; tokenCount: number } {
    const durationMs =
      this.reasoningStartedAt > 0
        ? Math.max(0, Date.now() - this.reasoningStartedAt)
        : 0;
    return {
      durationMs,
      tokenCount: estimateReasoningTokensFromText(this.reasoningBuffer),
    };
  }

  private ensureReasoningMetaTicker(): void {
    if (this.reasoningMetaTimer !== null) return;
    this.reasoningMetaTimer = window.setInterval(() => {
      if (!this.reasoningEl || this.reasoningEl.dataset.mode !== "streaming") return;
      setReasoningBlockStats(this.reasoningEl, this.currentReasoningStats());
    }, REASONING_META_TICK_MS) as unknown as number;
  }

  private reasoningPaintIntervalMs(): number {
    return Math.min(
      REASONING_MAX_PAINT_MS,
      REASONING_MIN_PAINT_MS + Math.floor(this.reasoningBuffer.length / 400),
    );
  }

  private scheduleReasoningPaint(): void {
    if (this.reasoningPaintTimer !== null || this.reasoningPaintRafId !== null) {
      this.reasoningPaintQueued = true;
      return;
    }
    const elapsed = Date.now() - this.lastReasoningPaintAt;
    const delay = Math.max(0, this.reasoningPaintIntervalMs() - elapsed);
    this.reasoningPaintTimer = window.setTimeout(() => {
      this.reasoningPaintTimer = null;
      this.reasoningPaintRafId = requestRaf(() => {
        this.reasoningPaintRafId = null;
        this.flushReasoningPaint();
        if (this.reasoningPaintQueued) {
          this.reasoningPaintQueued = false;
          this.scheduleReasoningPaint();
        }
      });
    }, delay) as unknown as number;
  }

  private flushReasoningPaint(options?: { full?: boolean }): void {
    const block = this.reasoningEl;
    if (!block) return;
    this.lastReasoningPaintAt = Date.now();
    const full = Boolean(options?.full);
    const open = block.classList.contains("is-open");
    if (full || open) {
      const text = this.reasoningBuffer;
      const display =
        !full && text.length > REASONING_TAIL_CHARS
          ? `…\n${text.slice(-REASONING_TAIL_CHARS)}`
          : text;
      setReasoningBlockText(block, display);
      if (open && !full) this.ensureSmoothReasoningBodyScroll(block);
    }
    setReasoningBlockStats(block, this.currentReasoningStats());
  }

  private ensureSmoothReasoningBodyScroll(block: HTMLElement): void {
    if (this.reasoningBodyScrollRafId !== null) return;
    this.reasoningBodyScrollRafId = requestRaf(() => {
      this.reasoningBodyScrollRafId = null;
      this.tickSmoothReasoningBodyScroll(block);
    });
  }

  private tickSmoothReasoningBodyScroll(block: HTMLElement): void {
    if (!this.autoScroll.following) return;
    if (block.dataset.mode !== "streaming") return;
    if (!block.classList.contains("is-open")) return;
    if (this.reasoningEl !== block) return;

    const body = block.querySelector<HTMLElement>(".conversation-reasoning-body");
    if (!body) return;

    const target = Math.max(0, body.scrollHeight - body.clientHeight);
    const current = body.scrollTop;
    const remaining = target - current;

    if (remaining <= SCROLL_BOTTOM_SNAP_PX) {
      body.scrollTop = target;
      return;
    }

    body.scrollTop = current + remaining * SCROLL_BOTTOM_EASE;
    this.ensureSmoothReasoningBodyScroll(block);
  }

  private flushText(): void {
    if (this.renderTimer !== null) {
      window.clearTimeout(this.renderTimer);
      this.renderTimer = null;
    }
    if (!this.textHost) return;
    const md = el("div", { class: "message-part-text" });
    renderMarkdownBlocks(parseMarkdownBlocks(this.textBuffer), md);
    this.textHost.replaceChildren(...md.childNodes);
  }

  refreshToolCards(session: Session): void {
    const supersededDemoCallIds = findSupersededDemoCallIds(
      session.messages as unknown as readonly { role: string; parts: readonly Record<string, unknown>[] }[],
    );
    const resultsByCallId = new Map<string, ToolResultPart>();
    const partsByCallId = new Map<string, ToolCallPart>();
    for (const msg of session.messages) {
      if (msg.role === "tool") {
        for (const part of msg.parts) {
          if (part.type === "tool_result") resultsByCallId.set(part.toolCallId, part);
        }
      } else if (msg.role === "assistant") {
        for (const part of msg.parts) {
          if (part.type === "tool_call") partsByCallId.set(part.id, part);
        }
      }
    }
    const cards = this.flow.querySelectorAll<HTMLElement>(
      ".content-card-tool-invocation[data-tool-call-id]",
    );
    cards.forEach((card) => {
      const id = card.dataset.toolCallId ?? "";
      if (supersededDemoCallIds.has(id)) {
        const body = card.closest<HTMLElement>(".conversation-msg-body");
        const row = card.closest<HTMLElement>(".conversation-msg");
        card.remove();
        if (
          body &&
          Array.from(body.children).every(
            (child) =>
              child.classList.contains("conversation-tool-stack") ||
              child.classList.contains("conversation-tool-stack-reasoning"),
          ) &&
          row
        ) {
          row.remove();
        }
        return;
      }
      const part = partsByCallId.get(id);
      if (!part) return;
      const result = resultsByCallId.get(id);
      if (!result && part.status === "running") return;
      const wasRunning = card.querySelector(".content-card-tool-outcome") === null;
      const wasOpen = card.tagName === "DETAILS" && (card as HTMLDetailsElement).open === true;
      const folds = [...card.querySelectorAll<HTMLElement>(".tool-file-diff")]
        .map(captureDiffFoldState);
      const scrolls = [...card.querySelectorAll<HTMLElement>(TOOL_SCROLL_SELECTOR)]
        .map((el) => ({ top: el.scrollTop, left: el.scrollLeft }));
      const fresh = createToolInvocationCard(part, result, this.callbacks ?? undefined);
      const patchFailed = unwrapToolCallBridge(part.name, part.arguments).name === "patch" &&
        result !== undefined && result.returnCode !== 0;
      if (wasOpen && fresh.tagName === "DETAILS" && !(wasRunning && patchFailed)) {
        (fresh as HTMLDetailsElement).open = true;
        const view = fresh.ownerDocument?.defaultView;
        fresh.dispatchEvent(new (view?.Event ?? Event)("toggle"));
      }
      if (wasRunning) armLiveOutcomeFade(fresh);
      else {
        const held = card.querySelector<HTMLElement>(
          ".content-card-tool-outcome.is-ok:not(.is-dormant):not(.is-faded)",
        );
        const dormant = fresh.querySelector<HTMLElement>(
          ".content-card-tool-outcome.is-ok",
        );
        if (held && dormant) dormant.replaceWith(held);
      }
      card.replaceWith(fresh);
      // The reader's own diff folds and scroll offsets must survive the swap.
      fresh.querySelectorAll<HTMLElement>(".tool-file-diff").forEach((el, i) => {
        const keys = folds[i];
        if (keys && keys.length > 0) restoreDiffFoldState(el, keys);
      });
      fresh.querySelectorAll<HTMLElement>(TOOL_SCROLL_SELECTOR).forEach((el, i) => {
        const scroll = scrolls[i];
        if (!scroll) return;
        el.scrollTop = scroll.top;
        el.scrollLeft = scroll.left;
      });
    });
    this.stacks.reconcileFlow(this.flow);
    this.scroll();
  }

  private scroll(): void {
    this.autoScroll.contentChanged();
  }
}
