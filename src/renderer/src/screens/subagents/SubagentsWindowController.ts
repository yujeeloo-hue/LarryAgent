import { Bot, CircleCheck, CircleSlash, CircleX, LoaderCircle } from "lucide";
import { createLucideIcon } from "../../ui/icons.js";
import { reconcileKeyedChildren } from "../../ui/reconcileKeyedChildren.js";
import { buildMessageRenderContext } from "../conversation/buildMessageRenderContext.js";
import { createMessageViewAsync } from "../conversation/message/MessageView.js";
import { projectTranscriptMessages } from "../conversation/turnDisplay.js";
import { renderMarkdownText } from "../conversation/renderMarkdownText.js";
import "./subagents-window.css";
import { t } from "../../../../i18n/t.js";


const TRANSCRIPT_REFRESH_LIVE_MS = 800;
const TRANSCRIPT_REFRESH_LIFECYCLE_MS = 400;
const TERMINAL_FLUSH_MS = 1200;
const STICKY_THRESHOLD_PX = 48;
export const COMPACT_AFTER_MS = 10_000;

type RunStatus = SubagentRunSummary["status"];

function isTerminalStatus(status: RunStatus): boolean {
  return status === "completed" || status === "error" || status === "cancelled";
}

function asRunStatus(value: unknown): RunStatus | null {
  if (
    value === "queued" ||
    value === "running" ||
    value === "completed" ||
    value === "error" ||
    value === "cancelled"
  ) {
    return value;
  }
  return null;
}

function streamString(event: StreamEvent, key: string): string | undefined {
  const value = event[key];
  return typeof value === "string" ? value : undefined;
}

type LiveTail = { delta: string; reasoning: string };

export class SubagentsWindowController {
  private readonly root: HTMLElement;
  private readonly chrome: HTMLElement;
  private readonly sessionPill: HTMLElement;
  private readonly chromeMeta: HTMLElement;
  private readonly runningChip: HTMLElement;
  private readonly runningChipLabel: HTMLElement;
  private readonly runsLabel: HTMLElement;
  private readonly tabStrip: HTMLElement;
  private readonly tabsShell: HTMLElement;
  private readonly fadeLeft: HTMLElement;
  private readonly fadeRight: HTMLElement;
  private readonly pane: HTMLElement;
  private readonly paneInner: HTMLElement;
  private readonly emptyState: HTMLElement;

  private sessionId = "";
  private runs: SubagentRunSummary[] = [];
  private activeRunId: string | null = null;
  private followLive = true;
  private disposed = false;
  private unsubscribeStream: (() => void) | null = null;

  private readonly messagesByRun = new Map<string, SessionMessage[]>();
  private readonly tailByRun = new Map<string, LiveTail>();
  private readonly scrollTopByRun = new Map<string, number>();
  private readonly compactAtByRun = new Map<string, number>();

  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly pendingTimers = new Set<ReturnType<typeof setTimeout>>();
  private refreshInFlight = false;
  private refreshQueued = false;
  private renderGeneration = 0;
  private unbindWindowResize: (() => void) | null = null;
  private readonly onWindowResize = (): void => this.updateFades();

  constructor() {
    this.root = document.createElement("div");
    this.root.className = "subagents-panel";

    this.chrome = document.createElement("div");
    this.chrome.className = "subagents-chrome";

    const title = document.createElement("span");
    title.className = "subagents-title";
    title.textContent = t("Subagents");
    this.sessionPill = document.createElement("span");
    this.sessionPill.className = "subagents-session-pill";
    this.sessionPill.hidden = true;

    this.chromeMeta = document.createElement("div");
    this.chromeMeta.className = "subagents-chrome-meta";
    this.runningChip = document.createElement("span");
    this.runningChip.className = "subagents-chip is-running";
    const chipDot = document.createElement("span");
    chipDot.className = "subagents-chip-dot";
    this.runningChipLabel = document.createElement("span");
    this.runningChip.append(chipDot, this.runningChipLabel);
    this.runningChip.hidden = true;
    this.runsLabel = document.createElement("span");
    this.runsLabel.textContent = "";
    this.chromeMeta.append(this.runningChip, this.runsLabel);

    this.chrome.append(title, this.sessionPill, this.chromeMeta);

    this.tabsShell = document.createElement("div");
    this.tabsShell.className = "subagents-tabs-shell";

    this.tabStrip = document.createElement("div");
    this.tabStrip.className = "subagents-tabs";
    this.tabStrip.setAttribute("role", "tablist");

    this.fadeLeft = document.createElement("div");
    this.fadeLeft.className = "subagents-tabs-fade subagents-tabs-fade-left";
    this.fadeLeft.setAttribute("aria-hidden", "true");
    this.fadeRight = document.createElement("div");
    this.fadeRight.className = "subagents-tabs-fade subagents-tabs-fade-right";
    this.fadeRight.setAttribute("aria-hidden", "true");

    this.tabsShell.append(this.tabStrip, this.fadeLeft, this.fadeRight);

    this.pane = document.createElement("div");
    this.pane.className = "subagents-pane";
    this.paneInner = document.createElement("div");
    this.paneInner.className = "subagents-pane-inner";
    this.pane.append(this.paneInner);
    this.pane.hidden = true;

    this.pane.addEventListener(
      "scroll",
      () => {
        if (this.activeRunId !== null) {
          this.scrollTopByRun.set(this.activeRunId, this.pane.scrollTop);
        }
      },
      { passive: true },
    );

    this.emptyState = document.createElement("div");
    this.emptyState.className = "subagents-empty";
    const botIcon = createLucideIcon(Bot, { size: 30, strokeWidth: 1.6 });
    const emptyTitle = document.createElement("div");
    emptyTitle.textContent = t("No subagent runs yet");
    const emptyHint = document.createElement("div");
    emptyHint.className = "subagents-empty-hint";
    emptyHint.textContent =
      t("Runs dispatched from this conversation appear here with their full transcript. The window follows the conversation you opened it from.");
    this.emptyState.append(botIcon, emptyTitle, emptyHint);

    this.root.append(this.chrome, this.tabsShell, this.pane, this.emptyState);
  }

  mount(host: HTMLElement): void {
    host.append(this.root);
    const bridge = window.jellybot;
    if (bridge?.onAgentStream) {
      this.unsubscribeStream = bridge.onAgentStream((payload) => {
        this.handleStreamEvent(payload);
      });
    }
    this.tabStrip.addEventListener(
      "wheel",
      (event) => {
        if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
          this.tabStrip.scrollLeft += event.deltaY;
          event.preventDefault();
        }
      },
      { passive: false },
    );
    this.tabStrip.addEventListener(
      "scroll",
      () => this.updateFades(),
      { passive: true },
    );
    this.unbindWindowResize = () => window.removeEventListener("resize", this.onWindowResize);
    window.addEventListener("resize", this.onWindowResize);
  }

  mountWindowsChrome(brand: HTMLElement, captionGroup: HTMLElement): void {
    this.chrome.prepend(brand);
    this.chromeMeta.append(captionGroup);
  }

  private clearPendingTimers(): void {
    for (const timer of this.pendingTimers) clearTimeout(timer);
    this.pendingTimers.clear();
  }

  private scheduleTimer(fn: () => void, delayMs: number): void {
    const timer = setTimeout(() => {
      this.pendingTimers.delete(timer);
      if (!this.disposed) fn();
    }, delayMs);
    this.pendingTimers.add(timer);
  }

  dispose(): void {
    this.disposed = true;
    if (this.refreshTimer !== null) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    this.clearPendingTimers();
    this.unbindWindowResize?.();
    this.unbindWindowResize = null;
    this.unsubscribeStream?.();
    this.unsubscribeStream = null;
    this.root.remove();
  }

  setSession(sessionId: string): void {
    const next = sessionId.trim();
    if (!next || next === this.sessionId) return;
    this.clearPendingTimers();
    this.sessionId = next;
    this.runs = [];
    this.activeRunId = null;
    this.followLive = true;
    this.messagesByRun.clear();
    this.tailByRun.clear();
    this.scrollTopByRun.clear();
    this.compactAtByRun.clear();
    this.renderGeneration += 1;
    this.renderTabs();
    this.paneInner.replaceChildren();
    this.syncChrome();
    void this.loadSessionTitle();
    void this.refresh({ immediate: true });
  }

  private async loadSessionTitle(): Promise<void> {
    const bridge = window.jellybot;
    if (!bridge?.getSession || !this.sessionId) return;
    try {
      const session = await bridge.getSession(this.sessionId);
      if (this.disposed || !session) return;
      const title = session.title?.trim();
      if (title) {
        this.sessionPill.textContent = title;
        this.sessionPill.hidden = false;
      }
    } catch {
    }
  }


  private async refresh(options?: { immediate?: boolean }): Promise<void> {
    if (this.disposed || !this.sessionId) return;
    if (this.refreshInFlight) {
      this.refreshQueued = true;
      return;
    }
    this.refreshInFlight = true;
    try {
      const bridge = window.jellybot;
      if (!bridge?.listSubagents || !bridge.getSubagentTranscript) return;
      const runs = await bridge.listSubagents(this.sessionId);
      if (this.disposed) return;
      if (runs.length === 0 && this.runs.length > 0) return;
      this.applyRuns(runs);
      await this.refreshActiveTranscript();
    } catch (err) {
      console.error("[subagents] refresh failed", err);
    } finally {
      this.refreshInFlight = false;
      if (this.refreshQueued && !this.disposed) {
        this.refreshQueued = false;
        void this.refresh({ immediate: true });
      }
    }
  }

  private scheduleRefresh(delayMs: number): void {
    if (this.disposed || !this.sessionId) return;
    if (this.refreshTimer !== null) {
      return;
    }
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      void this.refresh({ immediate: true });
    }, delayMs);
  }

  private applyRuns(runs: SubagentRunSummary[]): void {
    this.runs = [...runs].sort((a, b) => a.createdAt - b.createdAt);
    this.seedCompactSchedule(this.runs);

    let revealAfterRender = false;
    if (this.activeRunId === null || !this.runs.some((r) => r.id === this.activeRunId)) {
      const live = [...this.runs]
        .reverse()
        .find((r) => !isTerminalStatus(r.status));
      const next = live ?? this.runs[this.runs.length - 1];
      this.activeRunId = next ? next.id : null;
      revealAfterRender = true;
    } else {
      const active = this.runs.find((r) => r.id === this.activeRunId);
      if (this.followLive && active && isTerminalStatus(active.status)) {
        const live = [...this.runs]
          .reverse()
          .find((r) => !isTerminalStatus(r.status));
        if (live && live.createdAt > active.createdAt) {
          this.setActiveRun(live.id);
        }
      }
    }
    this.renderTabs();
    this.syncChrome();
    if (revealAfterRender) this.revealActiveTab();
  }

  private async refreshActiveTranscript(): Promise<void> {
    const runId = this.activeRunId;
    if (!runId) return;
    const bridge = window.jellybot;
    if (!bridge?.getSubagentTranscript) return;
    let transcript: SubagentTranscript | null = null;
    try {
      transcript = await bridge.getSubagentTranscript(this.sessionId, runId);
    } catch (err) {
      console.error("[subagents] transcript load failed", err);
      return;
    }
    if (this.disposed || !transcript) return;
    this.messagesByRun.set(runId, transcript.messages);
    const run = this.runs.find((r) => r.id === runId);
    if (run) {
      const patched: SubagentRunSummary = {
        ...run,
        status: transcript.run.status,
        progressText: transcript.run.progressText,
      };
      this.runs = this.runs.map((r) => (r.id === runId ? patched : r));
      this.renderTabs();
      this.syncChrome();
    }
    this.pruneTail(runId, transcript.messages);
    if (this.activeRunId === runId) {
      await this.renderTranscript(runId);
    }
  }

  private pruneTail(runId: string, messages: SessionMessage[]): void {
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


  private handleStreamEvent(payload: AgentStreamPayload): void {
    if (!this.sessionId || payload.sessionId !== this.sessionId) return;
    const event = payload.event;
    if (!event || typeof event !== "object") return;
    const type = (event as { type?: unknown }).type;

    if (type === "subagent") {
      const id = streamString(event, "id");
      if (!id) return;
      const status = asRunStatus(event.status);
      const known = this.runs.find((r) => r.id === id);
      if (known && status) {
        const progressText = streamString(event, "progressText");
        this.runs = this.runs.map((r) =>
          r.id === id
            ? {
                ...r,
                status,
                progressText: progressText ?? r.progressText,
              }
            : r,
        );
        this.renderTabs();
        this.syncChrome();
      }
      if (status && isTerminalStatus(status)) {
        if (status === "completed" && !this.compactAtByRun.has(id)) {
          const due = Date.now() + COMPACT_AFTER_MS;
          this.compactAtByRun.set(id, due);
          this.scheduleCompactToggle(id, COMPACT_AFTER_MS);
        }
        this.scheduleTimer(() => {
          void this.refresh({ immediate: true });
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
        const tail =
          this.tailByRun.get(id) ?? { delta: "", reasoning: "" };
        const next: LiveTail =
          kind === "delta"
            ? { ...tail, delta: tail.delta + text }
            : { ...tail, reasoning: tail.reasoning + text };
        this.tailByRun.set(id, next);
        if (this.activeRunId === id) this.renderTail(id);
      }
      this.scheduleRefresh(TRANSCRIPT_REFRESH_LIVE_MS);
    }
  }


  private seedCompactSchedule(runs: SubagentRunSummary[]): void {
    const now = Date.now();
    for (const run of runs) {
      if (run.status !== "completed") continue;
      if (this.compactAtByRun.has(run.id)) continue;
      const due = run.updatedAt + COMPACT_AFTER_MS;
      this.compactAtByRun.set(run.id, due);
      if (due > now) this.scheduleCompactToggle(run.id, due - now);
    }
  }

  private scheduleCompactToggle(runId: string, delayMs: number): void {
    this.scheduleTimer(() => {
      if (!this.isRunCompactNow(runId)) return;
      for (const el of Array.from(this.tabStrip.children)) {
        if (el instanceof HTMLElement && el.dataset.runId === runId) {
          el.classList.add("is-compact");
        }
      }
    }, delayMs);
  }

  private isRunCompactNow(runId: string): boolean {
    const run = this.runs.find((r) => r.id === runId);
    if (!run || run.status !== "completed") return false;
    const due = this.compactAtByRun.get(run.id);
    return due != null && Date.now() >= due;
  }


  private syncChrome(): void {
    const live = this.runs.filter((r) => !isTerminalStatus(r.status)).length;
    this.runningChipLabel.textContent = `${live} running`;
    this.runningChip.hidden = live === 0;
    this.runsLabel.textContent = this.runs.length > 0 ? `${this.runs.length} runs` : "";
    this.tabsShell.hidden = this.runs.length === 0;
    this.pane.hidden = this.runs.length === 0;
    this.emptyState.hidden = this.runs.length > 0;
  }

  private renderTabs(): void {
    reconcileKeyedChildren(this.tabStrip, this.runs, {
      key: (run) => run.id,
      signature: (run) =>
        `${run.status}|${run.name ?? ""}|${run.role ?? ""}|${run.id === this.activeRunId ? 1 : 0}|${this.isRunCompactNow(run.id) ? 1 : 0}`,
      create: (run) => {
        const tab = document.createElement("button");
        tab.type = "button";
        tab.className = "subagents-tab";
        tab.dataset.runId = run.id;
        tab.setAttribute("role", "tab");

        const spinner = document.createElement("span");
        spinner.className = "subagents-tab-spinner";
        spinner.setAttribute("aria-hidden", "true");
        spinner.append(createLucideIcon(LoaderCircle, { size: 12 }));

        const terminalIcon = document.createElement("span");
        terminalIcon.className = "subagents-tab-terminal";
        terminalIcon.setAttribute("aria-hidden", "true");

        const label = document.createElement("span");
        label.className = "subagents-tab-label";

        const roleBadge = document.createElement("span");
        roleBadge.className = "subagents-tab-role";

        tab.append(spinner, terminalIcon, label, roleBadge);
        tab.addEventListener("click", () =>
          this.setActiveRun(run.id, { manual: true }),
        );
        this.patchSubagentTab(tab, run);
        return tab;
      },
      update: (tab, run) => {
        this.patchSubagentTab(tab, run);
      },
    });
    this.updateFades();
  }

  private patchSubagentTab(tab: HTMLElement, run: SubagentRunSummary): void {
    const active = run.id === this.activeRunId;
    tab.dataset.status = run.status;
    tab.classList.toggle("is-compact", this.isRunCompactNow(run.id));
    tab.setAttribute("aria-selected", active ? "true" : "false");
    tab.classList.toggle("is-active", active);
    tab.title = run.name || t("Subagent");

    const terminalIcon = tab.querySelector<HTMLElement>(".subagents-tab-terminal");
    if (terminalIcon && terminalIcon.dataset.status !== run.status) {
      terminalIcon.dataset.status = run.status;
      const terminalGlyph = isTerminalStatus(run.status)
        ? run.status === "completed"
          ? CircleCheck
          : run.status === "error"
            ? CircleX
            : CircleSlash
        : null;
      if (terminalGlyph) {
        terminalIcon.replaceChildren(createLucideIcon(terminalGlyph, { size: 12 }));
      } else {
        terminalIcon.replaceChildren();
      }
    }

    const label = tab.querySelector<HTMLElement>(".subagents-tab-label");
    const nextName = run.name || t("Subagent");
    if (label && label.textContent !== nextName) label.textContent = nextName;

    const roleBadge = tab.querySelector<HTMLElement>(".subagents-tab-role");
    const nextRole = run.role || "general";
    if (roleBadge) {
      roleBadge.dataset.role = nextRole;
      if (roleBadge.textContent !== nextRole) roleBadge.textContent = nextRole;
    }
  }

  private updateFades(): void {
    const el = this.tabStrip;
    const max = el.scrollWidth - el.clientWidth;
    this.fadeLeft.classList.toggle("is-on", el.scrollLeft > 2);
    this.fadeRight.classList.toggle("is-on", el.scrollLeft < max - 2);
  }

  private revealActiveTab(): void {
    const runId = this.activeRunId;
    if (!runId) return;
    for (const el of Array.from(this.tabStrip.children)) {
      if (!(el instanceof HTMLElement) || el.dataset.runId !== runId) continue;
      const left = el.offsetLeft;
      const right = left + el.offsetWidth;
      let target: number | null = null;
      if (left < this.tabStrip.scrollLeft + 12) {
        target = left - 12;
      } else if (right > this.tabStrip.scrollLeft + this.tabStrip.clientWidth - 12) {
        target = right - this.tabStrip.clientWidth + 12;
      }
      if (target !== null) {
        this.tabStrip.scrollTo({ left: Math.max(0, target), behavior: "instant" });
      }
      this.updateFades();
      return;
    }
  }

  private setActiveRun(runId: string, options?: { manual?: boolean }): void {
    if (options?.manual) this.followLive = false;
    if (this.activeRunId === runId) return;
    this.activeRunId = runId;
    this.renderTabs();
    this.revealActiveTab();
    this.pane.scrollTop = this.scrollTopByRun.get(runId) ?? this.pane.scrollHeight;
    void this.refreshActiveTranscript();
  }

  private async renderTranscript(runId: string): Promise<void> {
    const generation = ++this.renderGeneration;
    const messages = this.messagesByRun.get(runId) ?? [];
    const wasSticky = this.isNearBottom();

    const bridge = window.jellybot;
    const ctx = buildMessageRenderContext(messages, {
      sessionId: this.sessionId,
      revealLabel:
        bridge?.platform === "darwin" ? "Reveal in Finder" : "Show in Folder",
      onOpenFile: (path) => {
        void bridge?.openPath(path).catch((err: unknown) => {
          console.error("[subagents] openPath failed", err);
        });
      },
      onRevealFile: (path) => {
        void bridge?.showItemInFolder(path).catch((err: unknown) => {
          console.error("[subagents] showItemInFolder failed", err);
        });
      },
      ...(bridge?.saveFileAs
        ? {
            onSaveFile: (path: string) => {
              void bridge.saveFileAs?.(path).catch((err: unknown) => {
                console.error("[subagents] saveFileAs failed", err);
              });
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

    if (this.disposed || generation !== this.renderGeneration) return;
    if (this.activeRunId !== runId) return;
    this.paneInner.replaceChildren(turn);
    this.pane.scrollTop = wasSticky
      ? this.pane.scrollHeight
      : (this.scrollTopByRun.get(runId) ?? 0);
  }

  private renderTail(runId: string): void {
    const turn = this.paneInner.firstElementChild;
    if (!(turn instanceof HTMLElement)) {
      void this.renderTranscript(runId);
      return;
    }
    const existing = turn.querySelector(".subagents-tail-host");
    if (existing) existing.remove();
    this.appendTail(turn, runId);
    if (this.isNearBottom()) {
      this.pane.scrollTop = this.pane.scrollHeight;
    }
  }

  private appendTail(turn: HTMLElement, runId: string): void {
    const tail = this.tailByRun.get(runId);
    const running = this.runs.find((r) => r.id === runId);
    const isRunning = running ? !isTerminalStatus(running.status) : false;
    if (!tail || (!tail.delta && !tail.reasoning) || !isRunning) return;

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
      this.pane.scrollHeight - this.pane.scrollTop - this.pane.clientHeight <=
      STICKY_THRESHOLD_PX
    );
  }
}
