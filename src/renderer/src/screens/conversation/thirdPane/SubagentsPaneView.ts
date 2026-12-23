import { Bot, CircleStop } from "lucide";
import { t } from "../../../../../i18n/t.js";
import type {
  SubagentRunSummary,
  SubagentTranscript,
} from "../../../../../session/subagentTypes.js";
import { reconcileKeyedChildren } from "../../../ui/reconcileKeyedChildren.js";
import { bindScrollFade, syncScrollFade } from "../../../ui/scrollFade.js";
import { buildMessageRenderContext } from "../buildMessageRenderContext.js";
import { createMessageViewAsync } from "../message/MessageView.js";
import { renderMarkdownText } from "../renderMarkdownText.js";
import { projectTranscriptMessages } from "../turnDisplay.js";
import { createBgLucideIcon } from "./backgroundTaskUiHelpers.js";
import {
  asSubagentRunStatus,
  createSubagentStatusGlyph,
  formatSubagentMeta,
  isSubagentLive,
  isSubagentTerminal,
  sortSubagentsForDisplay,
} from "./subagentUiHelpers.js";

const TRANSCRIPT_REFRESH_LIVE_MS = 800;
const TRANSCRIPT_REFRESH_LIFECYCLE_MS = 400;
const TERMINAL_FLUSH_MS = 1200;
const STICKY_THRESHOLD_PX = 48;

type LiveTail = { delta: string; reasoning: string };

function streamString(event: StreamEvent, key: string): string | undefined {
  const value = event[key];
  return typeof value === "string" ? value : undefined;
}

export type SubagentsPaneViewCallbacks = {
  sessionId?: string;
  listSubagents?: (sessionId: string) => Promise<SubagentRunSummary[]>;
  getSubagentTranscript?: (
    sessionId: string,
    subagentId: string,
  ) => Promise<SubagentTranscript | null>;
  onStopSubagent?: (subagentId: string) => Promise<void> | void;
  onRunsChange?: (runs: SubagentRunSummary[]) => void;
  onOpenFile?: (path: string) => void;
  onRevealFile?: (path: string) => void;
  onSaveFile?: (path: string) => void;
};

export class SubagentsPaneView {
  readonly root: HTMLDivElement;
  readonly listEl: HTMLDivElement;
  private readonly listFadeDispose: () => void;
  private readonly headEl: HTMLDivElement;
  private readonly headTitleEl: HTMLSpanElement;
  private readonly headRoleEl: HTMLSpanElement;
  private readonly stopBtn: HTMLButtonElement;
  private readonly transcriptEl: HTMLDivElement;
  private readonly transcriptInnerEl: HTMLDivElement;
  private readonly emptyEl: HTMLDivElement;

  private sessionId: string;
  private runs: SubagentRunSummary[] = [];
  private activeRunId: string | null = null;
  private pendingToolCallId: string | null = null;
  private followLive = true;
  private visible = false;
  private destroyed = false;

  private readonly messagesByRun = new Map<string, SubagentTranscript["messages"]>();
  private readonly tailByRun = new Map<string, LiveTail>();
  private readonly scrollTopByRun = new Map<string, number>();
  private readonly stoppingRunIds = new Set<string>();

  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly pendingTimers = new Set<ReturnType<typeof setTimeout>>();
  private refreshInFlight = false;
  private refreshQueued = false;
  private renderGeneration = 0;
  private sessionEpoch = 0;

  constructor(private callbacks: SubagentsPaneViewCallbacks) {
    this.sessionId = callbacks.sessionId ?? "";

    this.root = document.createElement("div");
    this.root.className = "tp-sa-root";

    this.listEl = document.createElement("div");
    this.listEl.className = "tp-top-list tp-sa-list scroll-fade";
    this.listEl.setAttribute("role", "listbox");
    this.listEl.setAttribute("aria-label", t("Subagents"));
    this.listFadeDispose = bindScrollFade(this.listEl);

    this.headEl = document.createElement("div");
    this.headEl.className = "tp-sa-head";

    const headLeft = document.createElement("div");
    headLeft.className = "tp-sa-head-left";
    this.headTitleEl = document.createElement("span");
    this.headTitleEl.className = "tp-sa-head-title";
    this.headRoleEl = document.createElement("span");
    this.headRoleEl.className = "tp-sa-role";
    headLeft.append(this.headTitleEl, this.headRoleEl);

    this.stopBtn = document.createElement("button");
    this.stopBtn.type = "button";
    this.stopBtn.className = "tp-action-btn is-stop";
    this.stopBtn.hidden = true;
    const stopLabel = document.createElement("span");
    stopLabel.textContent = t("Stop");
    this.stopBtn.append(createBgLucideIcon(CircleStop, 13), stopLabel);
    this.stopBtn.addEventListener("click", () => {
      void this.handleStopActiveRun();
    });

    this.headEl.append(headLeft, this.stopBtn);

    this.transcriptEl = document.createElement("div");
    this.transcriptEl.className = "tp-sa-transcript";
    this.transcriptInnerEl = document.createElement("div");
    this.transcriptInnerEl.className = "tp-sa-transcript-inner";
    this.transcriptEl.append(this.transcriptInnerEl);
    this.transcriptEl.addEventListener(
      "scroll",
      () => {
        if (this.activeRunId !== null) {
          this.scrollTopByRun.set(this.activeRunId, this.transcriptEl.scrollTop);
        }
      },
      { passive: true },
    );

    this.emptyEl = document.createElement("div");
    this.emptyEl.className = "tp-sa-empty";
    const emptyTitle = document.createElement("div");
    emptyTitle.textContent = t("No subagent runs yet");
    this.emptyEl.append(createBgLucideIcon(Bot, 28), emptyTitle);

    this.root.append(this.listEl, this.headEl, this.transcriptEl, this.emptyEl);
    this.syncVisibilityAndHead();
  }

  getRuns(): readonly SubagentRunSummary[] {
    return this.runs;
  }

  getActiveRunId(): string | null {
    return this.activeRunId;
  }

  runningCount(): number {
    let count = 0;
    for (const run of this.runs) {
      if (isSubagentLive(run.status)) count += 1;
    }
    return count;
  }

  syncScroll(): void {
    syncScrollFade(this.listEl);
  }

  setVisible(visible: boolean): void {
    if (this.destroyed) return;
    this.visible = visible;
    if (visible) {
      this.renderList();
      this.syncVisibilityAndHead();
      syncScrollFade(this.listEl);
      if (this.activeRunId) {
        if (this.messagesByRun.has(this.activeRunId)) {
          void this.renderTranscript(this.activeRunId);
        }
        void this.refreshActiveTranscript();
      } else if (this.sessionId) {
        void this.refresh();
      }
    }
  }

  setRuns(runs: readonly SubagentRunSummary[]): void {
    if (this.destroyed) return;
    this.applyRuns(sortSubagentsForDisplay(runs), { notify: false });
  }

  openRun(runId: string): void {
    if (this.destroyed) return;
    this.pendingToolCallId = null;
    this.followLive = false;
    this.activeRunId = runId;
    this.renderList();
    this.syncVisibilityAndHead();
    this.transcriptEl.scrollTop =
      this.scrollTopByRun.get(runId) ?? this.transcriptEl.scrollHeight;
    if (this.visible) {
      if (this.messagesByRun.has(runId)) {
        void this.renderTranscript(runId);
      }
      void this.refreshActiveTranscript();
    }
  }

  openByToolCallId(parentToolCallId: string): void {
    if (this.destroyed || !parentToolCallId) return;
    const match = this.runs.find((r) => r.parentToolCallId === parentToolCallId);
    if (match) {
      this.openRun(match.id);
      return;
    }
    this.pendingToolCallId = parentToolCallId;
    if (this.sessionId) void this.refresh();
  }

  handleStreamEvent(event: StreamEvent): void {
    if (this.destroyed || !event || typeof event !== "object") return;
    const type = (event as { type?: unknown }).type;

    if (type === "subagent") {
      const id = streamString(event, "id");
      if (!id) return;
      const status = asSubagentRunStatus(event.status);
      const known = this.runs.find((r) => r.id === id);
      if (known && status) {
        const progressText = streamString(event, "progressText");
        this.runs = this.runs.map((r) =>
          r.id === id
            ? {
                ...r,
                status,
                progressText: progressText ?? r.progressText,
                updatedAt: Date.now(),
              }
            : r,
        );
        if (isSubagentTerminal(status)) {
          this.stoppingRunIds.delete(id);
        }
        this.renderList();
        this.syncVisibilityAndHead();
        this.callbacks.onRunsChange?.(this.runs);
      }
      if (status && isSubagentTerminal(status)) {
        this.scheduleTimer(() => {
          void this.refresh();
        }, TERMINAL_FLUSH_MS);
      }
      this.scheduleRefresh(TRANSCRIPT_REFRESH_LIFECYCLE_MS);
      return;
    }

    if (type === "subagent_live") {
      const id = streamString(event, "id");
      if (!id) return;
      const kind = event.kind;
      const text = streamString(event, "text") ?? "";
      if (kind === "delta" || kind === "reasoning") {
        const tail = this.tailByRun.get(id) ?? { delta: "", reasoning: "" };
        const next: LiveTail =
          kind === "delta"
            ? { ...tail, delta: tail.delta + text }
            : { ...tail, reasoning: tail.reasoning + text };
        this.tailByRun.set(id, next);
        if (this.visible && this.activeRunId === id) {
          this.renderTail(id);
        }
      }
      if (this.visible) {
        this.scheduleRefresh(TRANSCRIPT_REFRESH_LIVE_MS);
      }
    }
  }

  private scheduleTimer(fn: () => void, delayMs: number): void {
    const timer = setTimeout(() => {
      this.pendingTimers.delete(timer);
      if (!this.destroyed) fn();
    }, delayMs);
    this.pendingTimers.add(timer);
  }

  private scheduleRefresh(delayMs: number): void {
    if (this.destroyed || !this.sessionId || this.refreshTimer !== null) return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      void this.refresh();
    }, delayMs);
  }

  private getListSubagentsFn():
    | ((sessionId: string) => Promise<SubagentRunSummary[]>)
    | undefined {
    return (
      this.callbacks.listSubagents ??
      (typeof window !== "undefined" ? window.jellybot?.listSubagents : undefined)
    );
  }

  private getTranscriptFn():
    | ((
        sessionId: string,
        subagentId: string,
      ) => Promise<SubagentTranscript | null>)
    | undefined {
    return (
      this.callbacks.getSubagentTranscript ??
      (typeof window !== "undefined"
        ? window.jellybot?.getSubagentTranscript
        : undefined)
    );
  }

  switchSession(
    sessionId: string,
    callbacks: Omit<SubagentsPaneViewCallbacks, "sessionId" | "onRunsChange">,
  ): void {
    if (this.destroyed) return;
    this.sessionEpoch += 1;
    this.renderGeneration += 1;
    if (this.refreshTimer !== null) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
    for (const timer of this.pendingTimers) clearTimeout(timer);
    this.pendingTimers.clear();
    this.refreshInFlight = false;
    this.refreshQueued = false;

    this.sessionId = sessionId;
    this.callbacks = {
      ...callbacks,
      ...(sessionId ? { sessionId } : {}),
      ...(this.callbacks.onRunsChange
        ? { onRunsChange: this.callbacks.onRunsChange }
        : {}),
    };

    this.runs = [];
    this.activeRunId = null;
    this.pendingToolCallId = null;
    this.followLive = true;
    this.messagesByRun.clear();
    this.tailByRun.clear();
    this.scrollTopByRun.clear();
    this.stoppingRunIds.clear();
    this.renderList();
    this.clearTranscript();
    this.syncVisibilityAndHead();
    if (this.visible && this.sessionId) {
      void this.refresh();
    }
  }

  async refresh(): Promise<void> {
    if (this.destroyed || !this.sessionId) return;
    if (this.refreshInFlight) {
      this.refreshQueued = true;
      return;
    }
    const listFn = this.getListSubagentsFn();
    if (!listFn) return;
    const epoch = this.sessionEpoch;
    this.refreshInFlight = true;
    try {
      const runs = await listFn(this.sessionId);
      if (this.destroyed || epoch !== this.sessionEpoch) return;
      if (runs.length === 0 && this.runs.length > 0) return;
      this.applyRuns(sortSubagentsForDisplay(runs), { notify: true });
      if (this.visible) {
        await this.refreshActiveTranscript();
      }
    } catch (err) {
      if (epoch === this.sessionEpoch) {
        console.error("[subagents] refresh failed", err);
      }
    } finally {
      if (epoch === this.sessionEpoch) {
        this.refreshInFlight = false;
        if (this.refreshQueued && !this.destroyed) {
          this.refreshQueued = false;
          void this.refresh();
        }
      }
    }
  }

  private applyRuns(
    runs: SubagentRunSummary[],
    options: { notify: boolean },
  ): void {
    this.runs = runs;
    for (const id of [...this.stoppingRunIds]) {
      const run = runs.find((item) => item.id === id);
      if (!run || !isSubagentLive(run.status)) {
        this.stoppingRunIds.delete(id);
      }
    }

    if (this.pendingToolCallId) {
      const match = runs.find(
        (r) => r.parentToolCallId === this.pendingToolCallId,
      );
      if (match) {
        this.pendingToolCallId = null;
        this.activeRunId = match.id;
        this.followLive = false;
      }
    }

    if (
      this.activeRunId === null ||
      !runs.some((r) => r.id === this.activeRunId)
    ) {
      const live = [...runs].reverse().find((r) => isSubagentLive(r.status));
      this.activeRunId = live?.id ?? runs[runs.length - 1]?.id ?? null;
    } else {
      const active = runs.find((r) => r.id === this.activeRunId);
      if (this.followLive && active && isSubagentTerminal(active.status)) {
        const live = [...runs].reverse().find((r) => isSubagentLive(r.status));
        if (live && live.createdAt > active.createdAt) {
          this.activeRunId = live.id;
        }
      }
    }

    this.renderList();
    this.syncVisibilityAndHead();
    if (options.notify) {
      this.callbacks.onRunsChange?.(this.runs);
    }
  }

  private async refreshActiveTranscript(): Promise<void> {
    const runId = this.activeRunId;
    if (!runId || !this.sessionId) return;
    const getTranscript = this.getTranscriptFn();
    if (!getTranscript) return;
    const epoch = this.sessionEpoch;
    let transcript: SubagentTranscript | null = null;
    try {
      transcript = await getTranscript(this.sessionId, runId);
    } catch (err) {
      if (epoch === this.sessionEpoch) {
        console.error("[subagents] transcript load failed", err);
      }
      return;
    }
    if (this.destroyed || epoch !== this.sessionEpoch || !transcript) return;
    this.messagesByRun.set(runId, transcript.messages);
    const run = this.runs.find((r) => r.id === runId);
    if (run) {
      const patched: SubagentRunSummary = {
        ...run,
        status: transcript.run.status,
        progressText: transcript.run.progressText,
        updatedAt: transcript.run.updatedAt,
      };
      this.runs = this.runs.map((r) => (r.id === runId ? patched : r));
      if (isSubagentTerminal(patched.status)) {
        this.stoppingRunIds.delete(runId);
      }
      this.renderList();
      this.syncVisibilityAndHead();
      this.callbacks.onRunsChange?.(this.runs);
    }
    this.pruneTail(runId, transcript.messages);
    if (this.visible && this.activeRunId === runId) {
      await this.renderTranscript(runId);
    }
  }

  private pruneTail(runId: string, messages: SubagentTranscript["messages"]): void {
    const tail = this.tailByRun.get(runId);
    if (!tail) return;
    let committedLen = 0;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i]!;
      if (message.role !== "assistant") {
        if (message.role === "user") break;
        continue;
      }
      for (const part of message.parts) {
        if (part.type === "text" && typeof part.text === "string") {
          committedLen += part.text.length;
        }
      }
    }
    if (committedLen >= tail.delta.length + tail.reasoning.length) {
      this.tailByRun.delete(runId);
    }
  }

  private syncVisibilityAndHead(): void {
    const hasRuns = this.runs.length > 0;
    this.listEl.hidden = !hasRuns;
    this.headEl.hidden = !hasRuns;
    this.transcriptEl.hidden = !hasRuns;
    this.emptyEl.hidden = hasRuns;
    if (!hasRuns) return;

    const current = this.runs.find((r) => r.id === this.activeRunId) ?? this.runs[0]!;
    this.headTitleEl.textContent = current.name || t("Subagent");
    const role = current.role || "general";
    this.headRoleEl.dataset.role = role;
    this.headRoleEl.textContent = role;
    const live = isSubagentLive(current.status);
    this.stopBtn.hidden = !live;
    this.stopBtn.disabled = !live || this.stoppingRunIds.has(current.id);
  }

  private renderList(): void {
    if (this.runs.length === 0) {
      this.listEl.replaceChildren();
      return;
    }
    const activeId = this.activeRunId;
    reconcileKeyedChildren(this.listEl, this.runs, {
      key: (run) => run.id,
      signature: (run) =>
        `${run.name}|${run.status}|${run.updatedAt}|${run.id === activeId ? "1" : "0"}`,
      create: (run) => {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "tp-bg-row";
        row.setAttribute("role", "option");
        row.dataset.saRunId = run.id;
        row.addEventListener("click", () => {
          const targetId = row.dataset.saRunId;
          if (!targetId || targetId === this.activeRunId) return;
          this.openRun(targetId);
        });
        this.patchRow(row, run, run.id === activeId);
        return row;
      },
      update: (row, run) => {
        row.dataset.saRunId = run.id;
        this.patchRow(row, run, run.id === activeId);
      },
    });
    const activeRow = this.listEl.querySelector<HTMLElement>(".tp-bg-row.is-active");
    if (activeRow && typeof activeRow.scrollIntoView === "function") {
      activeRow.scrollIntoView({ block: "nearest" });
    }
    syncScrollFade(this.listEl);
  }

  private patchRow(
    row: HTMLElement,
    run: SubagentRunSummary,
    active: boolean,
  ): void {
    row.classList.toggle("is-active", active);
    row.setAttribute("aria-selected", active ? "true" : "false");

    const lead = document.createElement("span");
    lead.className = "tp-bg-row-lead";
    lead.append(
      createSubagentStatusGlyph(run.status, {
        pulse: isSubagentLive(run.status),
      }),
    );

    const nameEl = document.createElement("span");
    nameEl.className = "tp-bg-row-name";
    nameEl.textContent = run.name || t("Subagent");

    const metaEl = document.createElement("span");
    metaEl.className = "tp-bg-row-meta";
    if (isSubagentLive(run.status)) {
      metaEl.dataset.saElapsedId = run.id;
    } else {
      delete metaEl.dataset.saElapsedId;
    }
    metaEl.textContent = formatSubagentMeta(run);

    row.replaceChildren(lead, nameEl, metaEl);
  }

  private async handleStopActiveRun(): Promise<void> {
    const run = this.runs.find((r) => r.id === this.activeRunId);
    if (!run || !isSubagentLive(run.status)) return;
    if (this.stoppingRunIds.has(run.id)) return;
    const epoch = this.sessionEpoch;
    this.stoppingRunIds.add(run.id);
    this.stopBtn.disabled = true;
    try {
      if (this.callbacks.onStopSubagent) {
        await this.callbacks.onStopSubagent(run.id);
      } else if (this.sessionId) {
        await window.jellybot?.stopSubagent?.(this.sessionId, run.id);
      }
      if (epoch === this.sessionEpoch) await this.refresh();
    } catch (err) {
      if (epoch === this.sessionEpoch) {
        console.error("[subagents] stop failed", err);
      }
    } finally {
      if (epoch === this.sessionEpoch) {
        this.stoppingRunIds.delete(run.id);
        if (!this.destroyed && this.activeRunId === run.id) {
          this.syncVisibilityAndHead();
        }
      }
    }
  }

  /** Drops the rendered transcript (content + scroll position) for the previous session. */
  private clearTranscript(): void {
    this.transcriptInnerEl.replaceChildren();
    this.transcriptEl.scrollTop = 0;
  }

  private async renderTranscript(runId: string): Promise<void> {
    const generation = ++this.renderGeneration;
    const messages = this.messagesByRun.get(runId) ?? [];
    const wasSticky = this.isNearBottom();

    const bridge = typeof window !== "undefined" ? window.jellybot : undefined;
    const ctx = buildMessageRenderContext(messages, {
      sessionId: this.sessionId,
      revealLabel:
        bridge?.platform === "darwin" ? "Reveal in Finder" : "Show in Folder",
      onOpenFile: (path) => {
        if (this.callbacks.onOpenFile) {
          this.callbacks.onOpenFile(path);
        } else {
          void bridge?.openPath?.(path);
        }
      },
      onRevealFile: (path) => {
        if (this.callbacks.onRevealFile) {
          this.callbacks.onRevealFile(path);
        } else {
          void bridge?.showItemInFolder?.(path);
        }
      },
      ...(this.callbacks.onSaveFile
        ? { onSaveFile: this.callbacks.onSaveFile }
        : bridge?.saveFileAs
          ? {
              onSaveFile: (path: string) => {
                void bridge.saveFileAs?.(path);
              },
            }
          : {}),
    });

    const turn = document.createElement("div");
    turn.className = "conversation-turn";
    for (const message of projectTranscriptMessages(messages)) {
      const row = await createMessageViewAsync(message, ctx);
      if (row) turn.append(row);
    }

    this.appendTail(turn, runId);

    if (this.destroyed || generation !== this.renderGeneration) return;
    if (this.activeRunId !== runId) return;
    this.transcriptInnerEl.replaceChildren(turn);
    this.transcriptEl.scrollTop = wasSticky
      ? this.transcriptEl.scrollHeight
      : (this.scrollTopByRun.get(runId) ?? 0);
  }

  private renderTail(runId: string): void {
    const turn = this.transcriptInnerEl.firstElementChild;
    if (!(turn instanceof HTMLElement)) {
      void this.renderTranscript(runId);
      return;
    }
    const existing = turn.querySelector(".subagents-tail-host");
    if (existing) existing.remove();
    this.appendTail(turn, runId);
    if (this.isNearBottom()) {
      this.transcriptEl.scrollTop = this.transcriptEl.scrollHeight;
    }
  }

  private appendTail(turn: HTMLElement, runId: string): void {
    const tail = this.tailByRun.get(runId);
    const run = this.runs.find((r) => r.id === runId);
    if (!tail || (!tail.delta && !tail.reasoning) || !run || !isSubagentLive(run.status)) {
      return;
    }

    const host = document.createElement("div");
    host.className = "subagents-tail-host";

    if (tail.reasoning) {
      const block = document.createElement("div");
      block.className = "subagents-tail-reasoning";
      block.textContent = tail.reasoning;
      host.append(block);
    }
    if (tail.delta) {
      const block = document.createElement("div");
      block.className = "subagents-tail message-part-text";
      try {
        renderMarkdownText(tail.delta, block, { streaming: true });
      } catch {
        block.textContent = tail.delta;
      }
      const caret = document.createElement("span");
      caret.className = "subagents-tail-caret";
      caret.setAttribute("aria-hidden", "true");
      block.append(caret);
      host.append(block);
    }
    turn.append(host);
  }

  private isNearBottom(): boolean {
    return (
      this.transcriptEl.scrollHeight -
        this.transcriptEl.scrollTop -
        this.transcriptEl.clientHeight <=
      STICKY_THRESHOLD_PX
    );
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.refreshTimer !== null) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
    for (const timer of this.pendingTimers) clearTimeout(timer);
    this.pendingTimers.clear();
    this.listFadeDispose();
    this.root.remove();
  }
}
