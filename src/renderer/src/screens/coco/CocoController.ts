import "../conversation/conversation.css";
import "../conversation/thirdPane/third-pane.css";
import type { CocoCommand, CocoSnapshot, CocoSchedule } from "../../../../coco/types.js";
import { cocoActiveTasksForSchedule, isCocoUnavailable } from "../../../../coco/status.js";
import { upcomingScheduledRuns } from "../../../../coco/upcomingSchedule.js";
import { isNewReport } from "../../../../coco/overviewOrder.js";
import { cocoState } from "../../state/cocoState.js";
import { getProvidersState, subscribeProviders } from "../../state/activeProviderState.js";
import type { AppShellView } from "../../shell/AppShellView.js";
import { showConfirm } from "../../ui/messageDialogs.js";
import { CocoView } from "./CocoView.js";
import { CocoTeammatesController } from "./CocoTeammatesController.js";
import { CocoNetworkDevicesController } from "./CocoNetworkDevicesController.js";
import { CocoTeamChatController } from "./CocoTeamChatController.js";
import { CocoThirdPaneHost } from "./CocoThirdPaneHost.js";
import { cocoAvatarKey, renderCocoAvatar } from "./cocoAvatar.js";
import { t } from "../../../../i18n/t.js";

const NOT_READY = "CoCo is not ready yet. Your draft is kept here.";
const REPORTS_SEEN_KEY = "coco.reportsSeenAt";
const readReportsSeenAt = (): number => { try { return Number(localStorage.getItem(REPORTS_SEEN_KEY)) || 0; } catch { return 0; } };

const activityText = (s: CocoSnapshot): string =>
  isCocoUnavailable(s.state) ? NOT_READY : "";

const STRUCTURAL_STREAM = new Set(["status", "done", "error", "transcript_changed", "new_task_boundary", "progress"]);

export class CocoController {
  private view: CocoView | undefined;
  private teammates: CocoTeammatesController | undefined;
  private network: CocoNetworkDevicesController | undefined;
  private teamChat: CocoTeamChatController | undefined;
  private thirdPane: CocoThirdPaneHost | undefined;
  private reopenAvatarKey = "__unset__";
  private streamUnsubscribe: (() => void) | undefined;
  private streamRefresh: ReturnType<typeof setTimeout> | undefined;
  private unsubscribeSnapshot: (() => void) | undefined;
  private unsubscribeUsage: (() => void) | undefined;
  private snapshot: CocoSnapshot | undefined;
  private destroyed = false;
  private visitRequested = false;
  private wakeRequested = false;
  private reportsSeenAt = readReportsSeenAt();
  constructor(private options: {
    onSessionSelect: (sessionId: string) => void;
    onTeammateSessionSelect: (sessionId: string) => void;
    onOpenSettings?: () => void;
    thirdPaneHost?: AppShellView;
  }) {
    if (options.thirdPaneHost) {
      this.thirdPane = new CocoThirdPaneHost(options.thirdPaneHost, {
        onCollapsedChange: collapsed => this.view?.setChatCollapsed(collapsed),
      });
    }
  }
  mount(): HTMLElement {
    if (this.view) {
      this.attachThirdPane();
      return this.view.frame;
    }
    const view = this.view = new CocoView({
      command: command => this.command(command),
      act: command => this.act(command),
      focusComposer: () => {
        if (this.thirdPane?.isCollapsed()) this.thirdPane.setCollapsed(false);
        this.teamChat?.focusInput();
      },
      reopenChat: () => {
        this.thirdPane?.setCollapsed(false);
        this.teamChat?.focusInput();
      },
      deleteSchedule: schedule => this.deleteSchedule(schedule),
      toggleSchedule: schedule => this.toggleSchedule(schedule),
      saveSchedule: schedule => this.saveSchedule(schedule),
      enable: () => this.command({ type: "activation", action: "enable" }),
      retry: () => { void this.refresh(); },
      sessionSelect: id => this.options.onSessionSelect(id),
      teammateSessionSelect: id => this.options.onTeammateSessionSelect(id),
      reportsViewed: () => this.markReportsViewed(),
      ...(this.options.onOpenSettings ? { openSettings: this.options.onOpenSettings } : {}),
    });
    view.setDetachedChat(Boolean(this.thirdPane));
    this.teammates = new CocoTeammatesController({
      command: command => this.command(command),
      profile: {
        read: () => window.jellybot!.cocoReadProfile(),
        save: async input => { cocoState.publish(await window.jellybot!.cocoSaveProfile(input)); },
        activeProviderId: () => getProvidersState().activeProviderId,
      },
      readMemory: async memberId => window.jellybot?.cocoReadTeammateMemory ? window.jellybot.cocoReadTeammateMemory(memberId) : "",
      readAgentPrompt: async memberId => window.jellybot?.cocoReadTeammateAgentPrompt
        ? window.jellybot.cocoReadTeammateAgentPrompt(memberId)
        : { content: "", defaultContent: "", customized: false },
      listProviders: async () => {
        if (window.jellybot?.getWorkspaceSettings) {
          const settings = await window.jellybot.getWorkspaceSettings();
          return settings.providers;
        }
        return getProvidersState().providers;
      },
      subscribeProviders: listener => subscribeProviders(state => listener(state.providers)),
      onOpenSession: sessionId => this.options.onTeammateSessionSelect(sessionId),
      onNotice: text => this.view?.setNotice(text),
    });
    view.setTeammatesView(this.teammates.view.root);
    this.network = new CocoNetworkDevicesController({
      snapshot: async () => (window.jellybot?.networkSnapshot ? window.jellybot.networkSnapshot() : undefined),
      setEnabled: async enabled => {
        await window.jellybot?.networkSetEnabled?.(enabled);
      },
      setBlocked: async (shortId, blocked) => {
        await window.jellybot?.networkSetBlocked?.({ shortId, blocked });
      },
      subscribe: listener => window.jellybot?.onNetworkChanged?.(listener) ?? (() => {}),
    });
    view.setNetworkDevicesView(this.network.view.root);
    this.teamChat = new CocoTeamChatController({
      command: command => this.command(command),
      onOpenWork: workId => this.view?.openWork(workId),
      onOpenSession: sessionId => this.options.onTeammateSessionSelect(sessionId),
      onOpenExternalSession: sessionId => this.options.onSessionSelect(sessionId),
      onNotice: text => this.view?.setNotice(text),
      networkSnapshot: async () => (window.jellybot?.networkSnapshot ? window.jellybot.networkSnapshot() : undefined),
      subscribeNetwork: listener => window.jellybot?.onNetworkChanged?.(listener) ?? (() => {}),
    });
    this.teamChat.view.setCollapseHandler(this.thirdPane ? () => this.thirdPane?.setCollapsed(true) : undefined);
    view.setTranscript(this.teamChat.view.root, this.teamChat.view.scrollHost);
    this.attachThirdPane();
    this.streamUnsubscribe = window.jellybot?.onAgentStream?.(payload => {
      const eventType = (payload.event as { type?: string } | undefined)?.type;
      if (eventType === "prompt_queue") {
        if (Array.isArray(payload.event.items)) this.teamChat?.applyPromptQueue(payload.sessionId, payload.event.items as QueuedPrompt[]);
        return;
      }
      if (!eventType || !STRUCTURAL_STREAM.has(eventType) || this.streamRefresh) return;
      const chatId = this.snapshot?.chat?.sessionId;
      const isChat = payload.sessionId === chatId;
      const isBackground = this.snapshot?.backgroundTasks?.some(task => task.sessionId === payload.sessionId);
      if (!isChat && !isBackground) return;
      const delay = eventType === "progress" && isBackground && !isChat ? 800 : 120;
      this.streamRefresh = setTimeout(() => { this.streamRefresh = undefined; void this.refresh(); }, delay);
    });
    this.unsubscribeSnapshot = cocoState.subscribe(snapshot => {
      if (this.destroyed) return;
      this.snapshot = snapshot; this.renderSnapshot();
    });
    let receivedUsageEvent = false;
    this.unsubscribeUsage = window.jellybot?.onLlmUsageUpdated?.(usage => {
      receivedUsageEvent = true;
      if (!this.destroyed) view.setTeammateUsage(usage);
    });
    void window.jellybot?.llmUsageSnapshot?.().then(usage => {
      if (!this.destroyed && !receivedUsageEvent) view.setTeammateUsage(usage);
    }).catch(() => { /* The live subscription can still provide usage. */ });
    void this.refresh();
    return view.frame;
  }
  captureScrollPosition(): () => void {
    const restorePage = this.view?.captureScrollPosition();
    const restoreChat = this.teamChat?.view.captureScrollPosition();
    return () => {
      restorePage?.();
      restoreChat?.();
    };
  }

  attachThirdPane(): void {
    if (!this.thirdPane || !this.view || this.destroyed) return;
    this.thirdPane.setEnabled(Boolean(this.snapshot?.settings.enabled));
    this.thirdPane.attach(this.view.chatPane);
    this.view.setChatCollapsed(this.thirdPane.isCollapsed());
  }

  detachThirdPane(): void {
    this.thirdPane?.detach();
  }

  destroy(): void {
    this.destroyed = true;
    this.thirdPane?.detach();
    this.teammates?.destroy(); this.teamChat?.destroy(); this.network?.destroy(); this.view?.destroy();
    this.unsubscribeSnapshot?.(); this.unsubscribeUsage?.(); this.streamUnsubscribe?.(); if (this.streamRefresh) clearTimeout(this.streamRefresh);
  }
  private async refresh(): Promise<void> {
    if (this.destroyed) return;
    try { await cocoState.refresh(); }
    catch (error) {
      this.view?.setNotice(String(error));
      if (!this.snapshot) {
        this.thirdPane?.setEnabled(false);
        this.view?.showLoadError(String(error));
      }
    }
  }
  private async command(command: CocoCommand): Promise<void> {
    if (!window.jellybot) return;
    try {
      const snapshot = await window.jellybot.cocoCommand(command);
      cocoState.publish(snapshot);
      if (this.destroyed) return;
      if (this.snapshot !== snapshot) {
        this.snapshot = snapshot;
        this.renderSnapshot();
      }
      this.view?.setNotice("");
    }
    catch (error) { this.view?.setNotice(String(error)); throw error; }
  }
  private act(command: CocoCommand): void { void this.command(command).catch(() => {}); }
  private renderMain(force: boolean): void {
    const snapshot = this.snapshot; if (!snapshot) return;
    const now = Date.now(), scheduled = upcomingScheduledRuns(snapshot.schedules, now), latestReport = snapshot.reports[0];
    const reportNew = !!latestReport && isNewReport(latestReport.at, this.reportsSeenAt, now);
    this.teammates?.update(snapshot);
    this.view?.renderMain({ snapshot, scheduled, reportNew }, force);
  }
  private markReportsViewed(): void {
    const latest = this.snapshot?.reports[0]?.at ?? 0; if (latest <= this.reportsSeenAt) return;
    this.reportsSeenAt = latest;
    try { localStorage.setItem(REPORTS_SEEN_KEY, String(latest)); } catch {  }
    if (!this.destroyed) this.renderMain(true);
  }
  private deleteSchedule(schedule: CocoSchedule): void {
    const active = this.snapshot ? cocoActiveTasksForSchedule(this.snapshot, schedule.id) : { total: 0 };
    const message = active.total > 0
      ? t("“{name}” currently has {count} active task(s). Deleting it will stop and interrupt them first.", { name: schedule.name, count: active.total })
      : t("Delete “{name}”?", { name: schedule.name });
    const confirmLabel = active.total > 0 ? t("Stop and delete") : t("Delete");
    void showConfirm(message, { title: t("Delete scheduled task"), confirmLabel, destructive: true }).then(ok => {
      if (ok) this.act({ type: "schedule", action: "delete", id: schedule.id, ...(active.total > 0 ? { stopRunning: true } : {}) });
    });
  }
  private toggleSchedule(schedule: CocoSchedule): void {
    if (!schedule.confirmed) {
      this.act({ type: "schedule", action: "confirm", id: schedule.id });
      return;
    }
    const pausing = schedule.enabled;
    const active = pausing && this.snapshot ? cocoActiveTasksForSchedule(this.snapshot, schedule.id) : { total: 0 };
    if (active.total > 0) {
      void showConfirm(
        t("“{name}” currently has {count} active task(s). Pausing it will stop and interrupt them first.", { name: schedule.name, count: active.total }),
        { title: t("Pause scheduled task"), confirmLabel: t("Stop and pause"), destructive: true },
      ).then(ok => {
        if (ok) this.act({ type: "schedule", action: "toggle", id: schedule.id, stopRunning: true });
      });
      return;
    }
    this.act({ type: "schedule", action: "toggle", id: schedule.id });
  }
  private async saveSchedule(schedule: CocoSchedule): Promise<boolean> {
    const existing = this.snapshot?.schedules.find(item => item.id === schedule.id);
    const active = existing && this.snapshot ? cocoActiveTasksForSchedule(this.snapshot, schedule.id) : { total: 0 };
    if (active.total > 0) {
      const ok = await showConfirm(
        t("“{name}” currently has {count} active task(s). Saving these changes will stop and interrupt them first.", { name: schedule.name, count: active.total }),
        { title: t("Update scheduled task"), confirmLabel: t("Stop and save"), destructive: true },
      );
      if (!ok) return false;
      await this.command({ type: "schedule", action: "save", schedule, stopRunning: true });
      return true;
    }
    await this.command({ type: "schedule", action: "save", schedule });
    return true;
  }
  private renderSnapshot(force = false): void {
    const snapshot = this.snapshot, view = this.view; if (!snapshot || !view || this.destroyed) return;
    const nextAvatarKey = cocoAvatarKey(snapshot.cocoAvatar);
    if (nextAvatarKey !== this.reopenAvatarKey) {
      this.reopenAvatarKey = nextAvatarKey;
      view.setReopenChatAvatar(renderCocoAvatar("coco-team-chat-reopen-img", snapshot.cocoAvatar));
    }
    this.thirdPane?.setEnabled(Boolean(snapshot.settings.enabled));
    if (!snapshot.settings.enabled) {
      view.showDisabled();
    } else {
      view.showEnabled();
      this.renderMain(force);
      this.teamChat?.update(snapshot);
      this.renderChat();
      if (!this.wakeRequested && !isCocoUnavailable(snapshot.state)) {
        this.wakeRequested = true;
        queueMicrotask(() => { if (!this.destroyed) void this.command({ type: "wake" }).catch(() => { this.wakeRequested = false; }); });
      }
    }
    if (!snapshot.activationSeen && !this.visitRequested) {
      this.visitRequested = true;
      queueMicrotask(() => {
        if (this.destroyed) return;
        void this.command({ type: "activation", action: "visit" }).then(() => {
          this.view?.setActivationNotice("");
          if (!this.destroyed && !this.snapshot?.settings.enabled) this.view?.openActivation();
        }).catch(error => { this.visitRequested = false; if (!this.destroyed) this.view?.setActivationNotice(String(error)); });
      });
    }
  }
  private renderChat(): void {
    const snapshot = this.snapshot; if (!snapshot || !this.view) return;
    this.view.renderChat(snapshot, { activity: activityText(snapshot) });
  }
}
