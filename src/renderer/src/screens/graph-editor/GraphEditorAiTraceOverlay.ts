import { X } from "lucide";
import { createLucideIcon } from "../../ui/originalIcons.js";
import {
  bindDraggableTitle,
  type DraggableTitleHandle,
} from "../../ui/draggableTitle.js";
import { createComposerMenuIcon } from "../../ui/taskComposer/composerMenuIcons.js";
import { normalizeHexColor } from "../../ui/taskComposer/composerAccent.js";
import { buildMessageRenderContext } from "../conversation/buildMessageRenderContext.js";
import {
  createReasoningBlock,
  estimateReasoningTokensFromText,
  finalizeReasoningBlock,
  resumeReasoningBlockStreaming,
  setReasoningBlockStats,
  setReasoningBlockText,
} from "../conversation/cards/ReasoningBlockView.js";
import {
  createMessageViewAsync,
  type MessageLike,
} from "../conversation/message/MessageView.js";
import { renderMarkdownText } from "../conversation/renderMarkdownText.js";
import {
  projectTranscriptMessages,
  unwrapToolCallName,
} from "../conversation/turnDisplay.js";
import { getToolDisplayMeta } from "../../../../tools/displayMeta.js";
import "../conversation/conversation.css";
import "../conversation/cards/content-cards.css";
import { t } from "../../../../i18n/t.js";

const STICKY_THRESHOLD_PX = 48;
const GENERIC_PROGRESS_TEXT = "Editing graph…";

function findActiveToolName(messages: readonly SessionMessage[]): string | null {
  const finishedIds = new Set<string>();
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === "tool_result" && typeof part.toolCallId === "string") {
        finishedIds.add(part.toolCallId);
      }
    }
  }
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const parts = messages[i]?.parts;
    if (!parts) continue;
    for (let j = parts.length - 1; j >= 0; j -= 1) {
      const part = parts[j];
      if (!part || part.type !== "tool_call" || typeof part.name !== "string") continue;
      const id = typeof part.id === "string" ? part.id : "";
      if (part.status === "in_progress" || (id && !finishedIds.has(id))) {
        return unwrapToolCallName(part.name, part.arguments);
      }
    }
  }
  return null;
}

export type GraphEditorAiTraceOverlayOptions = {
  onClose?: () => void;
  onVisibilityChange?: (open: boolean) => void;
};

export class GraphEditorAiTraceOverlay {
  readonly root: HTMLElement;
  private readonly head: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly body: HTMLElement;
  private readonly inner: HTMLElement;
  private readonly dragTitle: DraggableTitleHandle;

  private open = false;
  private status: FsmEditorAiTraceStatus = "idle";
  private progressText = "";
  private messages: SessionMessage[] = [];
  private pendingAsks: UserAskRequestPayload[] = [];
  private tailText = "";
  private tailReasoning = "";
  private tailReasoningOpen = false;
  private lastRenderKey = "";
  private renderGeneration = 0;
  private tailFrame: number | null = null;
  private savedScrollTop = 0;
  private destroyed = false;

  constructor(private readonly options: GraphEditorAiTraceOverlayOptions = {}) {
    this.root = document.createElement("section");
    this.root.className = "graph-ai-dialog";
    this.root.setAttribute("role", "dialog");
    this.root.setAttribute("aria-modal", "false");
    this.root.hidden = true;

    this.head = document.createElement("div");
    this.head.className = "graph-ai-dialog-head";

    const headLeft = document.createElement("div");
    headLeft.className = "graph-ai-dialog-head-left";

    const icon = document.createElement("span");
    icon.className = "graph-ai-dialog-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.append(createComposerMenuIcon("workflow", 18));

    this.titleEl = document.createElement("span");
    this.titleEl.className = "graph-ai-dialog-title";
    headLeft.append(icon, this.titleEl);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "graph-ai-dialog-close";
    closeBtn.setAttribute("aria-label", t("Close"));
    closeBtn.append(createLucideIcon(X, { size: 14 }));
    closeBtn.addEventListener("pointerdown", (ev) => ev.stopPropagation());
    closeBtn.addEventListener("click", () => {
      this.setOpen(false);
      this.options.onClose?.();
    });

    this.head.append(headLeft, closeBtn);
    this.dragTitle = bindDraggableTitle(this.head, {
      leadingEl: headLeft,
      trailingEl: closeBtn,
    });

    this.body = document.createElement("div");
    this.body.className = "graph-ai-dialog-body";
    this.body.addEventListener(
      "scroll",
      () => {
        this.savedScrollTop = this.body.scrollTop;
      },
      { passive: true },
    );

    this.inner = document.createElement("div");
    this.inner.className = "graph-ai-dialog-inner";
    this.body.append(this.inner);

    this.root.append(this.head, this.body);
    this.syncHeader();
  }

  getDragHandle(): {
    element: HTMLElement;
    dragTitle: DraggableTitleHandle;
    activeClassEl: HTMLElement;
  } {
    return {
      element: this.head,
      dragTitle: this.dragTitle,
      activeClassEl: this.root,
    };
  }

  isOpen(): boolean {
    return this.open;
  }

  beginRun(): void {
    this.status = "running";
    this.progressText = "";
    this.pendingAsks = [];
    this.tailText = "";
    this.tailReasoning = "";
    this.tailReasoningOpen = false;
    this.lastRenderKey = "";
    this.syncHeader();
    this.setOpen(true);
  }

  failRunIfRunning(): void {
    if (this.status !== "running") return;
    this.status = "error";
    this.pendingAsks = [];
    this.tailText = "";
    this.tailReasoning = "";
    this.tailReasoningOpen = false;
    this.syncHeader();
    if (this.open) {
      void this.renderTranscript(false);
    }
  }

  setOpen(open: boolean, immediate = false): void {
    if (!open) {
      this.open = false;
      this.dragTitle.setDragging(false);
      this.root.classList.remove("is-open", "is-dragging");
      this.root.hidden = true;
      this.options.onVisibilityChange?.(false);
      return;
    }
    const wasHidden = this.root.hidden;
    if (wasHidden) this.lastRenderKey = "";
    this.open = true;
    this.root.hidden = false;
    this.options.onVisibilityChange?.(true);
    this.dragTitle.syncSafeBand();
    if (immediate || !wasHidden || typeof requestAnimationFrame !== "function") {
      this.root.classList.add("is-open");
    } else {
      this.root.classList.remove("is-open");
      void this.root.offsetWidth;
      requestAnimationFrame(() => {
        if (!this.destroyed && this.open) {
          this.root.classList.add("is-open");
        }
      });
    }
    void this.renderTranscript(true);
  }

  setAccentColor(color: string | null | undefined): void {
    const normalized = normalizeHexColor(color);
    if (normalized) {
      this.root.style.setProperty("--graph-ai-accent", normalized);
    } else {
      this.root.style.removeProperty("--graph-ai-accent");
    }
  }

  setAboveAskCard(above: boolean): void {
    const wasAbove = this.root.classList.contains("is-above-ask");
    this.root.classList.toggle("is-above-ask", above);
    if (above && !wasAbove && this.open) {
      this.body.scrollTop = this.body.scrollHeight;
    }
  }

  private hasNewPendingAsk(next: readonly UserAskRequestPayload[]): boolean {
    if (next.length === 0) return false;
    const prevIds = new Set(this.pendingAsks.map((ask) => ask.requestId));
    return next.some((ask) => !prevIds.has(ask.requestId));
  }

  setTranscript(transcript: FsmEditorAiTranscript): void {
    const nextAsks = transcript.pendingAsks ?? [];
    const incomingAsk = this.hasNewPendingAsk(nextAsks);
    this.status = transcript.status;
    this.progressText = transcript.progressText?.trim() ?? "";
    this.messages = transcript.messages ?? [];
    this.pendingAsks = nextAsks;
    if (this.status !== "running") {
      this.tailText = "";
      this.tailReasoning = "";
      this.tailReasoningOpen = false;
    }
    this.syncHeader();
    if (this.open) {
      void this.renderTranscript(incomingAsk);
    }
  }

  applyStream(payload: FsmEditorAiStreamPayload): void {
    if (payload.kind === "delta") {
      const hadText = this.tailText.length > 0;
      const hadReasoning = this.tailReasoning.length > 0;
      if (payload.channel === "text") {
        this.tailText += payload.text;
      } else {
        this.tailReasoning += payload.text;
      }
      if (
        (payload.channel === "text" && !hadText) ||
        (payload.channel === "reasoning" && !hadReasoning)
      ) {
        this.syncHeader();
      }
      if (this.open) {
        this.scheduleTailRender();
      }
      return;
    }

    const nextAsks = payload.pendingAsks ?? [];
    const incomingAsk = this.hasNewPendingAsk(nextAsks);
    this.status = payload.status;
    this.progressText = payload.progressText?.trim() ?? "";
    this.messages = payload.messages ?? [];
    this.pendingAsks = nextAsks;
    this.tailText = "";
    this.tailReasoning = "";
    this.tailReasoningOpen = false;
    this.syncHeader();
    if (this.open) {
      void this.renderTranscript(incomingAsk);
    }
  }

  escape(): boolean {
    if (!this.open) return false;
    this.setOpen(false);
    this.options.onClose?.();
    return true;
  }

  destroy(): void {
    this.destroyed = true;
    this.dragTitle.destroy();
    if (this.tailFrame !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.tailFrame);
      this.tailFrame = null;
    }
    this.root.remove();
  }

  private deriveStatusTitle(): string {
    if (this.status === "running") {
      if (this.pendingAsks.length > 0) {
        return t("Waiting for your input…");
      }
      const activeTool = findActiveToolName(this.messages);
      if (activeTool) {
        return t("Running {tool}…", {
          tool: t(getToolDisplayMeta(activeTool).displayName),
        });
      }
      if (this.tailText) return t("Responding…");
      if (this.tailReasoning) return t("Thinking…");
      if (this.progressText && this.progressText !== GENERIC_PROGRESS_TEXT) {
        return this.progressText;
      }
      return t("Thinking…");
    }
    if (this.status === "error") return t("Failed");
    if (this.status === "cancelled") return t("Stopped");
    return t("Done");
  }

  private syncHeader(): void {
    const label = this.deriveStatusTitle();
    this.titleEl.textContent = label;
    this.root.setAttribute("aria-label", label);
    this.root.classList.toggle("is-running", this.status === "running");
    this.root.classList.toggle(
      "has-pending-ask",
      this.status === "running" && this.pendingAsks.length > 0,
    );
    this.root.classList.toggle("is-error", this.status === "error");
    this.dragTitle.syncSafeBand();
  }

  private scheduleTailRender(): void {
    if (this.tailFrame !== null) return;
    if (typeof requestAnimationFrame !== "function") {
      this.renderTail();
      return;
    }
    this.tailFrame = requestAnimationFrame(() => {
      this.tailFrame = null;
      if (!this.destroyed && this.open) {
        this.renderTail();
      }
    });
  }

  private createRenderContext() {
    const bridge = window.jellybot;
    return buildMessageRenderContext(
      this.messages as unknown as Array<{ role: string; parts: Array<Record<string, unknown>> }>,
      {
        revealLabel:
          bridge?.platform === "darwin" ? "Reveal in Finder" : "Show in Folder",
        onOpenFile: (path) => {
          void bridge?.openPath(path).catch(() => {});
        },
        onRevealFile: (path) => {
          void bridge?.showItemInFolder(path).catch(() => {});
        },
      },
    );
  }

  private stripActiveAskToolCalls(messages: readonly SessionMessage[]): SessionMessage[] {
    if (this.status !== "running" || this.pendingAsks.length === 0) {
      return [...messages];
    }
    const pendingCallIds = new Set(this.pendingAsks.map((ask) => ask.toolCallId));
    const filtered: SessionMessage[] = [];
    for (const message of messages) {
      const hasPending = message.parts.some(
        (part) =>
          part.type === "tool_call" &&
          typeof part.id === "string" &&
          pendingCallIds.has(part.id),
      );
      if (!hasPending) {
        filtered.push(message);
        continue;
      }
      const nextParts = message.parts.filter(
        (part) =>
          !(
            part.type === "tool_call" &&
            typeof part.id === "string" &&
            pendingCallIds.has(part.id)
          ),
      );
      if (nextParts.length > 0) {
        filtered.push({ ...message, parts: nextParts });
      }
    }
    return filtered;
  }

  private appendPendingAskRefs(container: HTMLElement): void {
    if (this.status !== "running" || this.pendingAsks.length === 0) return;
    for (const ask of this.pendingAsks) {
      const ref = document.createElement("div");
      ref.className = "graph-ai-trace-ask-ref";
      const dot = document.createElement("span");
      dot.className = "graph-ai-trace-ask-dot";
      dot.setAttribute("aria-hidden", "true");
      const copy = document.createElement("div");
      copy.className = "graph-ai-trace-ask-ref-copy";
      const q = document.createElement("span");
      q.className = "graph-ai-trace-ask-ref-q";
      q.textContent = ask.question;
      const meta = document.createElement("span");
      meta.className = "graph-ai-trace-ask-ref-meta";
      meta.textContent = t("Waiting for answer below");
      copy.append(q, meta);
      ref.append(dot, copy);
      container.append(ref);
    }
  }

  private async buildTurnContainer(): Promise<HTMLElement> {
    const ctx = this.createRenderContext();
    const container = document.createElement("div");
    container.className = "conversation-turn";

    const displayMessages = this.stripActiveAskToolCalls(this.messages);
    for (const message of projectTranscriptMessages(displayMessages)) {
      const row = await createMessageViewAsync(message as unknown as MessageLike, ctx);
      if (row) container.append(row);
    }

    this.appendPendingAskRefs(container);
    this.syncTail(container);
    return container;
  }

  private async renderTranscript(forceStick: boolean): Promise<void> {
    const renderKey = JSON.stringify({
      status: this.status,
      messages: this.messages,
      pendingAsks: this.pendingAsks,
      tailText: this.tailText,
      tailReasoning: this.tailReasoning,
    });
    if (!forceStick && renderKey === this.lastRenderKey && this.inner.childElementCount > 0) {
      return;
    }
    const generation = ++this.renderGeneration;
    const wasSticky = forceStick || this.isNearBottom();

    if (
      this.messages.length === 0 &&
      this.pendingAsks.length === 0 &&
      !this.tailText &&
      !this.tailReasoning
    ) {
      this.lastRenderKey = renderKey;
      this.inner.replaceChildren();
      return;
    }

    const container = await this.buildTurnContainer();

    if (this.destroyed || !this.open || generation !== this.renderGeneration) return;
    this.lastRenderKey = renderKey;
    this.inner.replaceChildren(container);
    this.body.scrollTop = wasSticky ? this.body.scrollHeight : this.savedScrollTop;
  }

  private renderTail(): void {
    const container = this.inner.firstElementChild;
    if (
      !(container instanceof HTMLElement) ||
      !container.classList.contains("conversation-turn")
    ) {
      void this.renderTranscript(true);
      return;
    }
    const wasSticky = this.isNearBottom();
    this.syncTail(container);
    if (wasSticky) {
      this.body.scrollTop = this.body.scrollHeight;
    }
  }

  private syncTail(container: HTMLElement): void {
    const existingHost = container.querySelector<HTMLElement>(".graph-ai-dialog-tail-host");
    if (this.status !== "running" || (!this.tailText && !this.tailReasoning)) {
      existingHost?.remove();
      return;
    }
    const host = existingHost ?? document.createElement("div");
    if (!existingHost) {
      host.className = "graph-ai-dialog-tail-host";
      container.append(host);
    }

    const existingReasoning = host.querySelector<HTMLElement>(".graph-ai-dialog-tail-reasoning");
    if (this.tailReasoning) {
      const stats = {
        tokenCount: estimateReasoningTokensFromText(this.tailReasoning),
      };
      const streaming = !this.tailText;
      if (existingReasoning) {
        setReasoningBlockText(existingReasoning, this.tailReasoning);
        if (streaming) {
          resumeReasoningBlockStreaming(existingReasoning, stats);
        } else if (existingReasoning.dataset.mode === "streaming") {
          const keepOpen = this.tailReasoningOpen;
          finalizeReasoningBlock(existingReasoning, stats);
          if (keepOpen) {
            existingReasoning
              .querySelector<HTMLButtonElement>(".conversation-reasoning-toggle")
              ?.click();
          }
        } else {
          setReasoningBlockStats(existingReasoning, stats);
        }
      } else {
        const block = createReasoningBlock({
          text: this.tailReasoning,
          mode: streaming
            ? "streaming"
            : this.tailReasoningOpen
              ? "expanded"
              : "collapsed",
          startOpen: this.tailReasoningOpen,
          stats,
        });
        block.classList.add("graph-ai-dialog-tail-reasoning");
        block
          .querySelector<HTMLButtonElement>(".conversation-reasoning-toggle")
          ?.addEventListener("click", () => {
            this.tailReasoningOpen = block.classList.contains("is-open");
          });
        host.prepend(block);
      }
    } else {
      existingReasoning?.remove();
    }

    host.querySelector(".graph-ai-dialog-tail")?.remove();
    if (this.tailText) {
      const textEl = document.createElement("div");
      textEl.className = "graph-ai-dialog-tail content-card-markdown";
      try {
        renderMarkdownText(this.tailText, textEl, { streaming: true });
      } catch {
        textEl.textContent = this.tailText;
      }
      const caret = document.createElement("span");
      caret.className = "graph-ai-dialog-caret";
      caret.setAttribute("aria-hidden", "true");
      const lastBlock = textEl.lastElementChild;
      if (lastBlock && lastBlock.tagName === "P") {
        lastBlock.append(caret);
      } else {
        textEl.append(caret);
      }
      host.append(textEl);
    }
  }

  private isNearBottom(): boolean {
    return (
      this.body.scrollHeight - this.body.scrollTop - this.body.clientHeight <=
      STICKY_THRESHOLD_PX
    );
  }
}
