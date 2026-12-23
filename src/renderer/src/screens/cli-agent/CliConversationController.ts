import { ConversationView, type PendingUserAsk } from "../conversation/ConversationView.js";
import { buildMessageRenderContext } from "../conversation/buildMessageRenderContext.js";
import { queuedPromptToViewItem, type PromptQueueItem } from "../conversation/PromptQueueView.js";
import { resolveComposerSubmitAction } from "../conversation/promptQueueGesture.js";
import { isConversationCardVisible, toolHintLabel } from "../conversation/turnDisplay.js";
import { mergeContextUsage, type ContextUsage } from "../../ui/contextUsage.js";
import { isImeComposing } from "../../ui/ime.js";
import { showAlert } from "../../ui/messageDialogs.js";
import { createRafCoalescer } from "../../ui/rafCoalesce.js";
import { bindComposerAttachments } from "../../ui/taskComposer/bindComposerAttachments.js";
import {
  persistCliModelPrefs,
  resolveSavedCliEffort,
} from "./cliModelPrefs.js";
import { pruneAcpComposerPlusMenu } from "./pruneAcpComposer.js";

export type CliConversationControllerOptions = {
  sessionId: string;
  agent: CliAgentEntrySnapshot | null;
};

/**
 * Conversation screen for an ACP CLI Agent session.
 * Reuses Larry's native `ConversationView` (Markdown, thinking blocks, syntax-highlighted
 * Edit File diffs, `ApprovalCardView`) while strictly hiding unsupported Larry-only chrome.
 */
type CliToolFinishedPayload = {
  id: string;
  messageId: string;
  name?: string;
  toolCall?: {
    name: string;
    status: "done" | "error" | "cancelled";
    arguments: Record<string, unknown>;
    argumentsRaw: string;
    durationMs?: number;
  };
  toolResult?: {
    returnCode: number;
    content: Array<Record<string, unknown>>;
  };
};

type CliToolCallPayload = {
  id: string;
  messageId: string;
  name: string;
  arguments: Record<string, unknown>;
  argumentsRaw: string;
};

type QueuedRenderEvent =
  | { kind: "reasoning"; text: string; messageId: string }
  | { kind: "text"; text: string; messageId: string }
  | { kind: "attachment"; attachment: Record<string, unknown>; messageId: string }
  | { kind: "tool_call"; payload: CliToolCallPayload }
  | { kind: "tool_finished"; payload: CliToolFinishedPayload };

export class CliConversationController {
  private readonly view = new ConversationView();
  private attachmentsApi:
    | ReturnType<typeof bindComposerAttachments>
    | undefined;
  private agent: CliAgentEntrySnapshot | null;
  private session: Session | null = null;
  private pendingApprovals: ToolApprovalRequestPayload[] = [];
  private pendingAsks: PendingUserAsk[] = [];
  private promptQueue: PromptQueueItem[] = [];
  private fullPermissions = false;
  private runMode: "agent" | "plan" | "ask" = "agent";
  private reasoningEffort: ReasoningEffort = "medium";
  private liveContextUsage: ContextUsage | null = null;
  private progressText = "";
  private lastProgressToolName: string | null = null;
  private streamingReasoning = false;
  private streamingAnswer = false;
  private initialLoaded = false;
  private renderingMessages = false;
  private pendingEventsDuringRender: QueuedRenderEvent[] = [];
  private destroyed = false;
  private syncingComposer = false;
  private unsubs: Array<() => void> = [];
  private readonly refreshCoalesce = createRafCoalescer(
    () => void this.reloadSession(),
    "cli.conv.reload",
  );

  constructor(private readonly options: CliConversationControllerOptions) {
    this.agent = options.agent;
    this.fullPermissions = options.agent?.config.defaultFullPermissions === true;
    this.view.root.classList.add("is-acp-conv");
    this.view.composer.root.classList.add("is-acp-composer");
    this.view.composer.setContextUsageVisible(false);
    this.view.composer.setWorkflowsAllowed(false);
    pruneAcpComposerPlusMenu(this.view.composer.plusMenu, this.agent?.agentId);
  }

  mount(): HTMLElement {
    const bridge = window.jellybot;

    this.view.setApprovalHandler((requestId, approved) => {
      void bridge?.respondToolApproval({ requestId, approved });
    });
    this.view.setApprovalExplanationHandler(async (requestId) => {
      if (!bridge?.explainToolApproval) return null;
      return bridge.explainToolApproval({
        requestId,
        sessionId: this.options.sessionId,
      });
    });
    this.view.setPromptQueue(this.promptQueue, {
      onRemove: (id) => {
        void bridge
          ?.removeQueuedPrompt?.(this.options.sessionId, id)
          .then((res) => {
            if (res?.items) this.applyPromptQueueSnapshot(res.items);
          })
          .catch(() => {});
      },
      onUpdateText: (id, text) => {
        void bridge
          ?.updateQueuedPromptText?.(this.options.sessionId, id, text)
          .then((res) => {
            if (res?.items) this.applyPromptQueueSnapshot(res.items);
          })
          .catch(() => {});
      },
      onMoveToFront: (id) => {
        void bridge
          ?.moveQueuedPromptToFront?.(this.options.sessionId, id)
          .then((res) => {
            if (res?.items) this.applyPromptQueueSnapshot(res.items);
          })
          .catch(() => {});
      },
      onPromote: (id) => {
        void bridge
          ?.promoteQueuedPrompt?.(this.options.sessionId, id)
          .then((res) => {
            if (res?.items) this.applyPromptQueueSnapshot(res.items);
            if (res?.started) this.refreshCoalesce.schedule();
          })
          .catch(() => {});
      },
      onDefer: (id) => {
        void bridge
          ?.deferQueuedPrompt?.(this.options.sessionId, id)
          .then((res) => {
            if (res?.items) this.applyPromptQueueSnapshot(res.items);
          })
          .catch(() => {});
      },
    });

    this.view.composer.setOnProviderSelect((modelId) => {
      const nextModel = this.agent?.probe.models.find((m) => m.id === modelId);
      const nextLevels = nextModel?.reasoningLevels ?? [];
      const nextEffort =
        nextLevels.length > 0
          ? resolveSavedCliEffort(this.agent, modelId, this.reasoningEffort)
          : null;
      persistCliModelPrefs(this.agent, { defaultModel: modelId });
      void bridge
        ?.setSessionProvider(this.options.sessionId, modelId)
        .then((updated) => {
          this.session = updated;
          if (nextEffort) {
            this.reasoningEffort = nextEffort;
            if (this.session) this.session.reasoningEffort = nextEffort;
            void bridge
              ?.setComposerPrefs?.(this.options.sessionId, { reasoningEffort: nextEffort })
              .catch(() => {});
          }
          this.syncComposer();
        })
        .catch(() => {});
    });

    this.view.composer.setOnReasoningEffortSelect((level) => {
      if (this.syncingComposer) return;
      this.reasoningEffort = level;
      if (this.session) this.session.reasoningEffort = level;
      this.view.composer.setReasoningEffort(level);
      const activeModel = this.session?.model ?? this.agent?.probe.models[0]?.id;
      persistCliModelPrefs(this.agent, {
        ...(activeModel ? { defaultModel: activeModel, effortModelId: activeModel } : {}),
        reasoningEffort: level,
      });
      void bridge
        ?.setComposerPrefs?.(this.options.sessionId, { reasoningEffort: level })
        .catch(() => {});
    });

    this.view.composer.setOnRunModeSelect((mode) => {
      const activeAgentId = this.resolvedAgentId();
      if (mode === "ask" && activeAgentId === "antigravity") return;
      if (mode === "agent" || mode === "plan" || mode === "ask") {
        this.runMode = mode;
        this.view.composer.setComposerRunMode(mode);
        void bridge
          ?.setComposerPrefs?.(this.options.sessionId, { runMode: mode })
          .catch(() => {});
      }
    });

    this.view.composer.setOnPermissionsSelect((full) => {
      this.fullPermissions = full;
      this.view.composer.setPermissionsEnabled(full);
    });

    this.attachmentsApi = bindComposerAttachments({
      composer: this.view.composer,
      syncSendEnabled: () => this.syncSendEnabled(),
    });

    this.view.textarea.addEventListener("input", () => {
      this.syncSendEnabled();
    });
    this.view.sendButton.addEventListener("click", () => {
      void this.submitOrStop({ allowStop: true });
    });
    this.view.textarea.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !isImeComposing(event)) {
        event.preventDefault();
        if (event.repeat) return;
        void this.submitOrStop({ allowStop: false });
      }
    });

    if (bridge) {
      this.unsubs.push(
        bridge.onAgentStream((payload) => {
          if (payload.sessionId !== this.options.sessionId) return;
          const ev = payload.event as
            | {
                type?: string;
                id?: string;
                name?: string;
                arguments?: Record<string, unknown>;
                argumentsRaw?: string;
                toolCall?: CliToolFinishedPayload["toolCall"];
                toolResult?: CliToolFinishedPayload["toolResult"];
                text?: string;
                messageId?: string;
                toolName?: string;
                status?: string;
                usedTokens?: number;
                limitTokens?: number;
                cachedTokens?: number;
                inputTokens?: number | null;
                source?: "provider" | "estimate";
                plan?: Session["plan"];
                items?: QueuedPrompt[];
                attachment?: Record<string, unknown>;
              }
            | undefined;
          if (!ev?.type) return;

          if (ev.type === "prompt_queue") {
            this.applyPromptQueueSnapshot(Array.isArray(ev.items) ? ev.items : []);
            return;
          }

          if (ev.type === "steer_consumed") {
            const consumedId = typeof ev.id === "string" ? ev.id : "";
            if (consumedId) {
              this.promptQueue = this.promptQueue.filter((item) => item.id !== consumedId);
              this.renderPromptQueue();
            }
            this.refreshCoalesce.schedule();
            return;
          }

          if (ev.type === "plan") {
            const nextPlan = ev.plan ?? null;
            if (this.session) {
              this.session.plan = nextPlan;
            }
            if (nextPlan && this.initialLoaded && !this.renderingMessages) {
              const ctx = buildMessageRenderContext(
                this.session?.messages ?? [],
                this.buildRenderContextOptions(),
              );
              this.view.syncPlanCards(ctx);
            }
            return;
          }

          if (ev.type === "context_display" && typeof ev.usedTokens === "number") {
            this.applyContextUsage({
              usedTokens: ev.usedTokens,
              ...(typeof ev.limitTokens === "number" && ev.limitTokens > 0
                ? { limitTokens: ev.limitTokens }
                : {}),
              ...(typeof ev.cachedTokens === "number"
                ? { cachedTokens: ev.cachedTokens }
                : {}),
              ...(ev.inputTokens !== undefined ? { inputTokens: ev.inputTokens } : {}),
              source: ev.source ?? "provider",
            });
            return;
          }

          if (ev.type === "reasoning_delta") {
            if (typeof ev.text === "string" && ev.text) {
              const messageId =
                typeof ev.messageId === "string" && ev.messageId
                  ? ev.messageId
                  : "acp-turn";
              this.applyReasoningDelta(ev.text, messageId);
            }
            return;
          }

          if (ev.type === "text_delta") {
            if (typeof ev.text === "string" && ev.text) {
              const messageId =
                typeof ev.messageId === "string" && ev.messageId
                  ? ev.messageId
                  : "acp-turn";
              this.applyTextDelta(ev.text, messageId);
            }
            return;
          }

          if (ev.type === "attachment") {
            if (ev.attachment && typeof ev.attachment === "object" && !Array.isArray(ev.attachment)) {
              const messageId =
                typeof ev.messageId === "string" && ev.messageId
                  ? ev.messageId
                  : "acp-turn";
              this.applyAttachment(ev.attachment, messageId);
            }
            return;
          }

          if (ev.type === "progress" && typeof ev.text === "string") {
            this.lastProgressToolName =
              typeof ev.toolName === "string" && ev.toolName ? ev.toolName : null;
            this.progressText = ev.text;
            if (
              !this.streamingReasoning &&
              !this.streamingAnswer &&
              !this.view.hasLiveStreamingReasoning()
            ) {
              this.syncTurnProgress();
            }
            return;
          }

          if (ev.type === "tool_call") {
            const toolCallId = typeof ev.id === "string" ? ev.id : "";
            const messageId =
              typeof ev.messageId === "string" && ev.messageId
                ? ev.messageId
                : "acp-turn";
            const name = typeof ev.name === "string" ? ev.name : "";
            const args =
              ev.arguments && typeof ev.arguments === "object" && !Array.isArray(ev.arguments)
                ? ev.arguments
                : {};
            const argumentsRaw =
              typeof ev.argumentsRaw === "string" ? ev.argumentsRaw : JSON.stringify(args);
            this.applyToolCall({ id: toolCallId, messageId, name, arguments: args, argumentsRaw });
            return;
          }

          if (ev.type === "tool_finished") {
            const toolCallId = typeof ev.id === "string" ? ev.id : "";
            const messageId =
              typeof ev.messageId === "string" && ev.messageId
                ? ev.messageId
                : "acp-turn";
            this.applyToolFinished({
              id: toolCallId,
              messageId,
              ...(typeof ev.name === "string" ? { name: ev.name } : {}),
              ...(ev.toolCall ? { toolCall: ev.toolCall } : {}),
              ...(ev.toolResult ? { toolResult: ev.toolResult } : {}),
            });
            return;
          }

          if (ev.type === "status") {
            if (ev.status === "running") {
              if (this.session) this.session.status = "running";
              const running = this.pendingApprovals.length === 0;
              this.view.setRunning(running);
              this.renderPromptQueue();
              this.syncSendEnabled();
              if (
                !this.streamingReasoning &&
                !this.streamingAnswer &&
                !this.view.hasLiveStreamingReasoning()
              ) {
                this.syncTurnProgress(this.progressText || "Thinking…");
              }
            } else {
              if (
                this.session &&
                (ev.status === "idle" ||
                  ev.status === "completed" ||
                  ev.status === "cancelled" ||
                  ev.status === "error")
              ) {
                this.session.status = ev.status;
              }
              this.streamingReasoning = false;
              this.streamingAnswer = false;
              this.progressText = "";
              this.lastProgressToolName = null;
              this.view.finalizeStreamingDisplay();
              this.view.setStatusLine("", false);
              this.refreshCoalesce.schedule();
            }
            return;
          }

          if (ev.type === "done" || ev.type === "error") {
            this.streamingReasoning = false;
            this.streamingAnswer = false;
            this.progressText = "";
            this.lastProgressToolName = null;
            this.view.finalizeStreamingDisplay();
            this.view.setStatusLine("", false);
            this.refreshCoalesce.schedule();
          }
        }),
      );
      this.unsubs.push(
        bridge.onSessionUpdated((summary) => {
          if (summary.id !== this.options.sessionId) return;
          if (this.session && summary.title && this.session.title !== summary.title) {
            this.session.title = summary.title;
          }
          // Never wipe an active live stream (Thinking / streaming Markdown) on running metadata ticks.
          if (
            summary.status === "running" &&
            (this.session?.status === "running" ||
              this.streamingReasoning ||
              this.streamingAnswer ||
              this.view.hasLiveStreamingReasoning())
          ) {
            return;
          }
          this.refreshCoalesce.schedule();
        }),
      );
      if (bridge.cliAgents?.onChanged) {
        this.unsubs.push(
          bridge.cliAgents.onChanged(() => {
            const activeAgentId = this.resolvedAgentId();
            if (!activeAgentId) return;
            void bridge.cliAgents
              ?.list({ forceProbe: false })
              .then((list) => {
                if (this.destroyed) return;
                const matched = list.agents.find((a) => a.agentId === activeAgentId);
                if (matched) {
                  this.agent = matched;
                  this.syncComposer();
                }
              })
              .catch(() => {});
          }),
        );
      }
      this.unsubs.push(
        bridge.onToolApproval((payload) => {
          if (payload.sessionId !== this.options.sessionId) return;
          if (!this.pendingApprovals.some((a) => a.requestId === payload.requestId)) {
            this.pendingApprovals = [...this.pendingApprovals, payload];
          }
          this.renderApprovals();
        }),
      );
      this.unsubs.push(
        bridge.onToolApprovalDismiss((payload) => {
          if (payload.sessionId !== this.options.sessionId) return;
          this.pendingApprovals = this.pendingApprovals.filter(
            (a) => a.requestId !== payload.requestId,
          );
          this.renderApprovals();
        }),
      );
      if (typeof bridge.onUserAsk === "function") {
        this.unsubs.push(
          bridge.onUserAsk((payload) => {
            if (payload.sessionId !== this.options.sessionId) return;
            this.pendingAsks = [
              ...this.pendingAsks.filter((item) => item.requestId !== payload.requestId),
              payload,
            ];
            this.refreshCoalesce.schedule();
          }),
        );
      }
      if (typeof bridge.onUserAskDismiss === "function") {
        this.unsubs.push(
          bridge.onUserAskDismiss((payload) => {
            if (payload.sessionId !== this.options.sessionId) return;
            this.pendingAsks = this.pendingAsks.filter(
              (item) => item.requestId !== payload.requestId,
            );
            this.refreshCoalesce.schedule();
          }),
        );
      }
    }

    void this.initialLoad();
    return this.view.root;
  }

  destroy(): void {
    this.destroyed = true;
    this.refreshCoalesce.cancel();
    this.attachmentsApi?.destroy();
    this.attachmentsApi = undefined;
    for (const unsub of this.unsubs) unsub();
    this.unsubs = [];
    this.view.destroy();
  }

  private resolvedAgentId(): CliAgentId | undefined {
    if (this.agent) return this.agent.agentId;
    const engine = this.session?.engine;
    return engine && engine !== "larry" ? engine : undefined;
  }

  private syncSendEnabled(): void {
    const running =
      this.session?.status === "running" && this.pendingApprovals.length === 0;
    const hasText = this.view.textarea.value.trim().length > 0;
    const hasAttachments =
      (this.attachmentsApi?.getAttachments().length ?? 0) > 0;
    const hasContent = hasText || hasAttachments;
    if (running) {
      const action = resolveComposerSubmitAction({
        hasContent,
        running: true,
        queueHasDeferred: this.promptQueue.some((item) => item.mode === "deferred"),
      });
      this.view.setStopMode(action === "stop", {
        steer: action === "enqueue" || action === "promote-head",
      });
      this.view.setSendEnabled(true);
      return;
    }
    this.view.setStopMode(false);
    const ready = !this.agent || this.agent.probe.status === "ready";
    this.view.setSendEnabled(ready && hasContent);
  }

  private applyPromptQueueSnapshot(items: QueuedPrompt[]): void {
    this.promptQueue = items.map(queuedPromptToViewItem);
    this.renderPromptQueue();
    this.syncSendEnabled();
  }

  private renderPromptQueue(): void {
    this.view.setPromptQueue(this.promptQueue);
    this.view.setPromptQueueIdle(this.session?.status !== "running");
  }

  private async initialLoad(): Promise<void> {
    const bridge = window.jellybot;
    if (!bridge) return;
    const [session, approvals, asks, queueItems] = await Promise.all([
      bridge.getSession(this.options.sessionId),
      bridge.listPendingToolApprovals?.(this.options.sessionId).catch(() => []) ?? [],
      bridge.listPendingUserAsks?.(this.options.sessionId).catch(() => []) ?? [],
      bridge.listPromptQueue?.(this.options.sessionId).catch(() => []) ?? [],
    ]);
    if (this.destroyed) return;
    this.session = session;
    this.pendingApprovals = approvals;
    this.pendingAsks = asks;
    this.promptQueue = queueItems.map(queuedPromptToViewItem);
    this.renderPromptQueue();
    if (!this.agent && session?.engine && session.engine !== "larry") {
      const list = await bridge.cliAgents?.list({ forceProbe: false }).catch(() => null);
      if (this.destroyed) return;
      this.agent = list?.agents.find((a) => a.agentId === session.engine) ?? null;
    }
    const activeAgentId = this.resolvedAgentId();
    pruneAcpComposerPlusMenu(this.view.composer.plusMenu, activeAgentId);
    if (
      session?.composerRunMode === "agent" ||
      session?.composerRunMode === "plan" ||
      session?.composerRunMode === "ask"
    ) {
      this.runMode =
        activeAgentId === "antigravity" && session.composerRunMode === "ask"
          ? "agent"
          : session.composerRunMode;
    }
    if (session?.reasoningEffort) {
      this.reasoningEffort = session.reasoningEffort;
    } else {
      this.reasoningEffort = resolveSavedCliEffort(
        this.agent,
        session?.model,
        this.reasoningEffort,
      );
    }
    await this.renderAll();
  }

  private async reloadSession(): Promise<void> {
    const bridge = window.jellybot;
    if (!bridge || this.destroyed) return;
    const session = await bridge.getSession(this.options.sessionId);
    if (this.destroyed || !session) return;
    this.session = session;
    const activeAgentId = this.resolvedAgentId();
    if (
      session.composerRunMode === "agent" ||
      session.composerRunMode === "plan" ||
      session.composerRunMode === "ask"
    ) {
      this.runMode =
        activeAgentId === "antigravity" && session.composerRunMode === "ask"
          ? "agent"
          : session.composerRunMode;
    }
    if (session.reasoningEffort) {
      this.reasoningEffort = session.reasoningEffort;
    }
    await this.renderAll();
  }

  private syncComposer(): void {
    const models = this.agent?.probe.models ?? [];
    const activeModel = this.session?.model ?? models[0]?.id ?? "auto";
    const providers =
      models.length > 0
        ? models.map((m) => ({
            id: m.id,
            name: m.label,
            modelId: m.id,
            baseUrl: "",
            hideModelSubtitle: true,
            reasoningLevels: m.reasoningLevels ?? [],
            ...(m.defaultReasoningEffort
              ? { reasoningDefaultLevel: m.defaultReasoningEffort }
              : {}),
          }))
        : [
            {
              id: activeModel,
              name: activeModel,
              modelId: activeModel,
              baseUrl: "",
              hideModelSubtitle: true,
              reasoningLevels: [] as ReasoningEffort[],
            },
          ];

    const activeModelInfo = models.find((m) => m.id === activeModel);
    const levels = activeModelInfo?.reasoningLevels ?? [];
    if (
      this.session?.reasoningEffort &&
      (levels.length === 0 || levels.includes(this.session.reasoningEffort))
    ) {
      this.reasoningEffort = this.session.reasoningEffort;
    } else {
      this.reasoningEffort = resolveSavedCliEffort(
        this.agent,
        activeModel,
        this.reasoningEffort,
      );
    }

    this.syncingComposer = true;
    try {
      this.view.composer.setProviders(providers, activeModel);
      this.view.composer.setReasoningEffort(this.reasoningEffort);
    } finally {
      this.syncingComposer = false;
    }
    this.view.composer.setHealthOk(
      !this.agent || this.agent.probe.status === "ready",
    );
    this.view.composer.setComposerRunMode(this.runMode);
    this.view.composer.setPermissionsEnabled(this.fullPermissions);
    this.syncSessionContextUsage();

    const running =
      this.session?.status === "running" && this.pendingApprovals.length === 0;
    this.view.setRunning(running);
    this.renderPromptQueue();
    this.syncSendEnabled();
  }

  private isLatestTurnStreamingAnswer(): boolean {
    const msgs = this.session?.messages;
    if (!msgs || msgs.length === 0) return false;
    const last = msgs[msgs.length - 1];
    if (!last || last.role !== "assistant" || last.parts.length === 0) return false;
    const lastPart = last.parts[last.parts.length - 1];
    return Boolean(
      lastPart &&
        lastPart.type === "text" &&
        typeof lastPart.text === "string" &&
        lastPart.text.trim().length > 0,
    );
  }

  private applyReasoningDelta(text: string, messageId: string): void {
    if (!text || !this.initialLoaded) return;
    if (this.renderingMessages) {
      this.pendingEventsDuringRender.push({ kind: "reasoning", text, messageId });
      return;
    }
    this.streamingReasoning = true;
    this.streamingAnswer = false;
    this.lastProgressToolName = null;
    this.view.appendStreamingReasoning(text, messageId);
  }

  private applyTextDelta(text: string, messageId: string): void {
    if (!text || !this.initialLoaded) return;
    if (this.renderingMessages) {
      this.pendingEventsDuringRender.push({ kind: "text", text, messageId });
      return;
    }
    this.streamingReasoning = false;
    this.streamingAnswer = true;
    this.lastProgressToolName = null;
    this.view.appendStreamingText(text, messageId);
  }

  private applyAttachment(
    attachment: Record<string, unknown>,
    messageId: string,
  ): void {
    if (!this.initialLoaded) return;
    if (this.renderingMessages) {
      this.pendingEventsDuringRender.push({ kind: "attachment", attachment, messageId });
      return;
    }
    this.streamingReasoning = false;
    this.streamingAnswer = false;
    this.view.finalizeStreamingDisplay({ keepReasoning: true });
    const ctx = buildMessageRenderContext([], this.buildRenderContextOptions());
    this.view.appendStreamingAttachment(messageId, attachment, ctx);
  }

  private applyToolCall(payload: CliToolCallPayload): void {
    if (!this.initialLoaded) return;
    if (this.renderingMessages) {
      this.pendingEventsDuringRender.push({ kind: "tool_call", payload });
      return;
    }
    this.streamingReasoning = false;
    this.streamingAnswer = false;
    this.view.finalizeStreamingDisplay({ keepReasoning: true });

    const hint = payload.name ? toolHintLabel(payload.name, payload.arguments) : null;
    if (hint) {
      if (payload.id) {
        this.view.noteTurnToolRecord({ id: payload.id, hint });
      }
      this.view.noteTurnToolHint(hint);
    }
    if (
      payload.id &&
      payload.messageId &&
      payload.name &&
      isConversationCardVisible(payload.name, payload.arguments)
    ) {
      if (payload.name === "generate_image") {
        this.view.upsertRunningImageCard({
          assistantMessageId: payload.messageId,
          toolCallId: payload.id,
          name: payload.name,
          arguments: payload.arguments,
        });
      } else {
        this.view.upsertRunningToolCard({
          assistantMessageId: payload.messageId,
          toolCallId: payload.id,
          name: payload.name,
          arguments: payload.arguments,
          argumentsRaw: payload.argumentsRaw,
        });
      }
    }
  }

  private applyToolFinished(payload: CliToolFinishedPayload): void {
    if (!this.initialLoaded) return;
    if (this.renderingMessages) {
      this.pendingEventsDuringRender.push({ kind: "tool_finished", payload });
      return;
    }
    const call = payload.toolCall;
    if (!payload.id || !payload.messageId || !call) {
      return;
    }

    const toolPart: Record<string, unknown> = {
      type: "tool_call",
      id: payload.id,
      name: call.name,
      status: call.status,
      arguments: call.arguments,
      argumentsRaw: call.argumentsRaw,
      ...(typeof call.durationMs === "number" ? { durationMs: call.durationMs } : {}),
    };
    const syntheticMessages: Array<{
      id?: string;
      role: string;
      toolCallId?: string;
      parts: Array<Record<string, unknown>>;
    }> = [
      {
        id: payload.messageId,
        role: "assistant",
        parts: [toolPart],
      },
    ];
    if (payload.toolResult) {
      syntheticMessages.push({
        id: `tool-${payload.id}`,
        role: "tool",
        toolCallId: payload.id,
        parts: [
          {
            type: "tool_result",
            toolCallId: payload.id,
            returnCode: payload.toolResult.returnCode,
            content: payload.toolResult.content,
          },
        ],
      });
    }

    const ctx = buildMessageRenderContext(
      syntheticMessages,
      this.buildRenderContextOptions(),
    );
    this.view.upsertFinishedToolCard(payload.messageId, payload.id, toolPart, ctx);

    const hint = toolHintLabel(call.name, call.arguments);
    if (hint) {
      this.view.noteTurnToolRecord({
        id: payload.id,
        hint,
        ...(typeof call.durationMs === "number" && Number.isFinite(call.durationMs)
          ? { durationMs: call.durationMs }
          : {}),
        ...(call.status === "error" ? { failed: true } : {}),
      });
    }
  }

  private buildRenderContextOptions() {
    const bridge = window.jellybot;
    return {
      sessionId: this.session?.id ?? this.options.sessionId,
      plan: this.session?.plan ?? null,
      pendingAsks: this.pendingAsks,
      onUserAskAnswer: (
        requestId: string,
        answer: {
          selected: string;
          selections?: string[];
          custom: boolean;
          comment?: string;
        },
      ) => {
        void bridge?.respondUserAsk?.({
          requestId,
          ...(answer.selections && answer.selections.length > 0
            ? { selections: answer.selections }
            : { selected: answer.selected }),
          custom: answer.custom,
          ...(answer.comment ? { comment: answer.comment } : {}),
        });
      },
      queuedPrompts: this.promptQueue.map((item) => item.text),
      revealLabel: "Reveal in folder",
      onOpenFile: (path: string) => {
        void bridge?.openFileReader?.(path);
      },
      onRevealFile: (path: string) => {
        void bridge?.showItemInFolder?.(path);
      },
      onSaveFile: (path: string) => {
        void bridge?.saveFileAs?.(path);
      },
      onOpenUrl: (url: string) => {
        void bridge?.openExternal?.(url);
      },
      onLoadFilePreview: async (path: string) =>
        (await bridge?.readTextFile?.(path)) ?? { ok: false, message: "" },
      ...(this.session?.workspacePath ? { workspacePath: this.session.workspacePath } : {}),
    };
  }

  private syncTurnProgress(overrideText?: string): void {
    if (overrideText !== undefined) {
      this.progressText = overrideText;
    }
    const running =
      this.session?.status === "running" && this.pendingApprovals.length === 0;
    if (!running) {
      this.view.setStatusLine("", false);
      return;
    }
    if (
      this.streamingReasoning ||
      this.streamingAnswer ||
      this.view.hasLiveStreamingReasoning()
    ) {
      return;
    }
    const label = this.progressText.trim() || "Thinking…";
    const cardOwns = Boolean(
      this.lastProgressToolName &&
        isConversationCardVisible(this.lastProgressToolName),
    );
    this.view.setStatusLine(label, !cardOwns);
  }

  private syncSessionContextUsage(): void {
    const usage = this.session?.contextUsage;
    const hasProviderLimit =
      usage?.source === "provider" &&
      typeof usage.limitTokens === "number" &&
      usage.limitTokens > 0;
    if (hasProviderLimit && usage) {
      this.applyContextUsage({
        usedTokens: usage.usedTokens,
        limitTokens: usage.limitTokens!,
        ...(typeof usage.cachedTokens === "number"
          ? { cachedTokens: usage.cachedTokens }
          : {}),
        ...(usage.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
        source: "provider",
      });
      return;
    }
    if (this.liveContextUsage) {
      this.view.composer.root.classList.add("has-acp-context-usage");
      this.view.composer.setContextUsageVisible(true);
      this.view.composer.setContextUsage(this.liveContextUsage);
      return;
    }
    this.view.composer.root.classList.remove("has-acp-context-usage");
    this.view.composer.setContextUsageVisible(false);
  }

  private applyContextUsage(usage: {
    usedTokens: number;
    limitTokens?: number;
    cachedTokens?: number;
    inputTokens?: number | null;
    source: "provider" | "estimate";
  }): void {
    const limitTokens =
      typeof usage.limitTokens === "number" && usage.limitTokens > 0
        ? usage.limitTokens
        : this.liveContextUsage && this.liveContextUsage.limitTokens > 0
          ? this.liveContextUsage.limitTokens
          : typeof this.session?.contextUsage?.limitTokens === "number" &&
              this.session.contextUsage.limitTokens > 0
            ? this.session.contextUsage.limitTokens
            : undefined;
    if (limitTokens === undefined) {
      return;
    }
    const incoming: ContextUsage = {
      usedTokens: Math.max(0, usage.usedTokens),
      limitTokens,
      ...(typeof usage.cachedTokens === "number"
        ? { cachedTokens: Math.max(0, usage.cachedTokens) }
        : {}),
      ...(usage.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
      source: usage.source,
    };
    const next = this.liveContextUsage
      ? mergeContextUsage(this.liveContextUsage, incoming)
      : incoming;
    this.liveContextUsage = next;
    this.view.composer.root.classList.add("has-acp-context-usage");
    this.view.composer.setContextUsageVisible(true);
    this.view.composer.setContextUsage(next);
  }

  private renderApprovals(): void {
    this.view.renderApprovals(
      this.pendingApprovals.map((a) => ({
        requestId: a.requestId,
        toolName: a.toolName,
        arguments: a.arguments,
        expiresAt: a.expiresAt,
        ...(a.canExplain ? { canExplain: true } : {}),
      })),
    );
    this.syncComposer();
    this.syncTurnProgress();
  }

  private async renderAll(): Promise<void> {
    this.syncComposer();
    this.view.renderApprovals(
      this.pendingApprovals.map((a) => ({
        requestId: a.requestId,
        toolName: a.toolName,
        arguments: a.arguments,
        expiresAt: a.expiresAt,
        ...(a.canExplain ? { canExplain: true } : {}),
      })),
    );
    if (!this.session) return;
    const status =
      this.session.status === "running"
        ? "running"
        : this.session.status === "cancelled"
          ? "cancelled"
          : "idle";
    this.pendingEventsDuringRender = [];
    this.renderingMessages = true;
    try {
      await this.view.renderMessages(this.session.messages, {
        ...this.buildRenderContextOptions(),
        sessionStatus: status,
      });
    } finally {
      this.renderingMessages = false;
    }
    this.initialLoaded = true;
    if (this.destroyed || !this.session) return;

    const queued = this.pendingEventsDuringRender.splice(0);
    if (queued.length > 0) {
      for (const item of queued) {
        if (item.kind === "reasoning") {
          this.applyReasoningDelta(item.text, item.messageId);
        } else if (item.kind === "text") {
          this.applyTextDelta(item.text, item.messageId);
        } else if (item.kind === "attachment") {
          this.applyAttachment(item.attachment, item.messageId);
        } else if (item.kind === "tool_call") {
          this.applyToolCall(item.payload);
        } else {
          this.applyToolFinished(item.payload);
        }
      }
    } else if (this.session.status === "running") {
      this.progressText =
        this.session.progressText?.trim() || this.progressText || "Thinking…";
      this.streamingAnswer = this.isLatestTurnStreamingAnswer();
      this.streamingReasoning = false;
    } else {
      this.progressText = "";
      this.lastProgressToolName = null;
      this.streamingAnswer = false;
      this.streamingReasoning = false;
    }
    this.syncTurnProgress();
  }

  private async submitOrStop(options: { allowStop: boolean }): Promise<void> {
    const bridge = window.jellybot;
    if (!bridge) return;
    const text = this.view.textarea.value.trim();
    const attachments = this.attachmentsApi?.getAttachments() ?? [];
    const hasContent = Boolean(text || attachments.length > 0);
    if (this.session?.status === "running") {
      if (hasContent && typeof bridge.enqueuePrompt === "function") {
        this.view.textarea.value = "";
        this.attachmentsApi?.clear();
        this.syncSendEnabled();
        try {
          const response = await bridge.enqueuePrompt({
            sessionId: this.options.sessionId,
            userText: text,
            ...(attachments.length > 0 ? { attachments } : {}),
            mode: "interrupt",
          });
          if (response?.items) {
            this.applyPromptQueueSnapshot(response.items);
          }
        } catch (err) {
          this.view.textarea.value = text;
          if (attachments.length > 0) {
            this.attachmentsApi?.restore(attachments);
          }
          this.syncSendEnabled();
          await showAlert(err instanceof Error ? err.message : String(err));
        }
        return;
      }
      if (options.allowStop && this.pendingApprovals.length === 0) {
        await bridge.cancelTurn(this.options.sessionId);
      }
      return;
    }

    if (!hasContent) return;
    this.view.textarea.value = "";
    this.attachmentsApi?.clear();
    this.streamingReasoning = false;
    this.streamingAnswer = false;
    this.lastProgressToolName = null;
    this.progressText = "Thinking…";
    const prevStatus = this.session?.status ?? "idle";
    if (this.session) this.session.status = "running";
    this.view.setRunning(true);
    this.view.setStopMode(true);
    this.syncSendEnabled();
    this.view.appendOptimisticUserMessage(text, attachments);
    this.view.setStatusLine("Thinking…", true);
    const activeModelInfo = this.agent?.probe.models.find(
      (m) => m.id === this.session?.model,
    );
    const effortAdjustable = (activeModelInfo?.reasoningLevels?.length ?? 0) > 1;
    try {
      await bridge.startTurn({
        sessionId: this.options.sessionId,
        userText: text,
        ...(attachments.length > 0 ? { attachments } : {}),
        runMode: this.runMode,
        fullPermissions: this.fullPermissions,
        ...(this.session?.model ? { providerId: this.session.model } : {}),
        ...(effortAdjustable ? { reasoningEffort: this.reasoningEffort } : {}),
      });
    } catch (err) {
      this.view.discardOptimisticUserMessage();
      if (this.session) this.session.status = prevStatus;
      this.view.setRunning(false);
      this.view.setStopMode(false);
      this.progressText = "";
      this.view.setStatusLine("", false);
      this.view.textarea.value = text;
      if (attachments.length > 0) {
        this.attachmentsApi?.restore(attachments);
      }
      this.syncSendEnabled();
      await showAlert(err instanceof Error ? err.message : String(err));
    }
  }
}
