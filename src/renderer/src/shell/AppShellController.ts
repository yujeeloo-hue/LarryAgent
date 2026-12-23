import type {
  AgentNavId,
  SessionListItem,
  WorkspaceListItem,
} from "../navigation/types.js";
import { formatRelativeTime } from "../navigation/formatRelativeTime.js";
import {
  WorkspaceSessionPager,
  type WorkspaceSessionPageRequest,
} from "../../../shared/workspaceSessionPages.js";
import {
  DevModeWorkspaceSessionStore,
  selectDevModeDeleteSuccessor,
} from "./devModeWorkspaceSessions.js";
import { DevToolsController, type DevToolsTab } from "../dev-tools/DevToolsController.js";
import { ConversationController } from "../screens/conversation/ConversationController.js";
import { ConversationView } from "../screens/conversation/ConversationView.js";
import { CliConversationController } from "../screens/cli-agent/CliConversationController.js";
import { CliNewTaskController } from "../screens/cli-agent/CliNewTaskController.js";
import {
  ThirdPaneController,
  type ThirdPaneControllerCallbacks,
} from "../screens/conversation/thirdPane/ThirdPaneController.js";
import { cocoHandoverSessionIds, cocoSessionOwnerBadges } from "../screens/conversation/cocoTeammateSpeaker.js";
import { isGlobalCocoWorkspace } from "../../../coco/teammates.js";
import type { PendingAttachment } from "../ui/taskComposer/bindComposerAttachments.js";
import { CocoController } from "../screens/coco/CocoController.js";
import { cocoState } from "../state/cocoState.js";
import { renderCocoActivity } from "../state/cocoActivity.js";
import { NewTaskController } from "../screens/new-task/NewTaskController.js";
import { NewTaskView } from "../screens/new-task/NewTaskView.js";
import { refreshWorkspacesState, getWorkspacesState } from "../state/workspaceState.js";
import { SearchController } from "../screens/search/SearchController.js";
import { SearchView } from "../screens/search/SearchView.js";
import { SettingController } from "../screens/setting/SettingController.js";
import { SettingView } from "../screens/setting/SettingView.js";
import { ToolsController } from "../screens/tools/ToolsController.js";
import { ToolsView } from "../screens/tools/ToolsView.js";
import type { PluginDetailTab } from "../screens/tools/PluginsPanelView.js";
import { SkillsController } from "../screens/skills/SkillsController.js";
import { SkillsView } from "../screens/skills/SkillsView.js";
import { GraphsController } from "../screens/graphs/GraphsController.js";
import { GraphsView } from "../screens/graphs/GraphsView.js";
import { GraphEditorController } from "../screens/graph-editor/GraphEditorController.js";
import { GraphEditorView } from "../screens/graph-editor/GraphEditorView.js";
import { SidebarController } from "../sidebar/SidebarController.js";
import { SidebarView } from "../sidebar/SidebarView.js";
import { TitleBarController } from "../titlebar/TitleBarController.js";
import { TitleBarView } from "../titlebar/TitleBarView.js";
import { showEditWorkspaceDialog } from "../ui/EditWorkspaceDialogView.js";
import { AppNotificationCenter } from "../ui/appNotificationCenter.js";
import { showAlert, showConfirm } from "../ui/messageDialogs.js";
import { openWorkspaceTemplateMenu } from "../ui/newWorkspaceFlow.js";
import { createRafCoalescer } from "../ui/rafCoalesce.js";
import { bindScrollFade, syncScrollFade } from "../ui/scrollFade.js";
import type { AppShellView } from "./AppShellView.js";
import { DrawerResizeController } from "./DrawerResizeController.js";
import { MainScreenTransition } from "./MainScreenTransition.js";
import { SidebarResizeController } from "./SidebarResizeController.js";
import {
  readLastView,
  resolveInitialNav,
  resolveRestoreTarget,
  writeLastView,
} from "./lastViewState.js";
import type { LastView, LastViewMode } from "./lastViewState.js";
import { DevModeController } from "../devmode/DevModeController.js";
import { isDevModalOpen } from "../devmode/modalLayer.js";
import { keyboardShortcutForEvent } from "../state/devModePreferences.js";
import {
  readDevModeMemory,
  writeDevModeMemory,
} from "../devmode/DevModeState.js";
import {
  ensurePluginUiRegistryStarted,
  LARRY_PLUGIN_LINK_EVENT,
  LARRY_PLUGIN_OPEN_SURFACE_EVENT,
  type PluginLinkEventDetail,
  type PluginOpenSurfaceEventDetail,
} from "../state/pluginUiRegistry.js";
import {
  createMcpAppFrame,
  type McpAppFrameHandle,
} from "../screens/conversation/cards/McpAppFrameView.js";
import { X } from "lucide";
import { createLucideIcon } from "../ui/originalIcons.js";
import { t } from "../../../i18n/t.js";

type ScreenController = {
  mount(): HTMLElement;
  destroy(): void;
};

type OpenSessionOptions = {
  optimisticUserText?: string;
  attachments?: PendingAttachment[];
  workspaceId?: string | null;
  providerId?: string;
};

type SettingsResumeTarget =
  | { kind: "session"; sessionId: string }
  | { kind: "nav"; id: AgentNavId }
  | { kind: "graph-editor"; graphId: string }
  | { kind: "dev-mode"; sessionId: string | null };

const TIMELINE_EXPANDED_HEIGHT_PX = 405;

export class AppShellController {
  private readonly titleBar: TitleBarController;
  private readonly sidebar: SidebarController;
  private readonly devTools: DevToolsController;
  private readonly sidebarResize: SidebarResizeController;
  private readonly drawerResize: DrawerResizeController;
  private readonly screenTransition: MainScreenTransition;
  private activeScreen: ScreenController | undefined;
  private agentThirdPane: ThirdPaneController | null = null;
  private unsubBgTaskLogChunk: (() => void) | null = null;
  private cocoReturn: { origin: CocoController; restoreScroll: () => void } | undefined;
  private settingsResume: SettingsResumeTarget | undefined;
  private devMode: DevModeController | null = null;
  private devModeWorkspaceId: string | null = null;
  private unsubSessionUpdated: (() => void) | undefined;
  private unsubCocoActivity: (() => void) | undefined;
  private unsubCocoChanged: (() => void) | undefined;
  private unsubSessionDeleted: (() => void) | undefined;
  private unsubWorkspaceChanged: (() => void) | undefined;
  private unsubAgentStream: (() => void) | undefined;
  private unsubUserAsk: (() => void) | undefined;
  private unsubMenubarAction: (() => void) | undefined;
  private unsubDevModeRequest: (() => void) | undefined;
  private unsubNotifyActivate: (() => void) | undefined;
  private unsubCliAgentsChanged: (() => void) | undefined;
  private unsubPluginOpenSurface: (() => void) | undefined;
  private unsubPluginCloseSurfaces: (() => void) | undefined;
  private unsubCocoPluginConfirm: (() => void) | undefined;
  private pluginGlobalOverlay: {
    dir: string;
    el: HTMLElement;
    frame: McpAppFrameHandle;
    onKeyDown: (event: KeyboardEvent) => void;
  } | null = null;
  private lastNotifiedPluginWorkspaceId: string | null | undefined = undefined;
  private cliAgentsSnapshot: CliAgentsListResponse | null = null;
  private notifications: AppNotificationCenter | undefined;
  private readonly workspaceSessionPages = new WorkspaceSessionPager<SessionSummary>();
  private sidebarWorkspaces: WorkspaceListItem[] = [];
  private cocoHandoverIds: ReadonlySet<string> = new Set();
  private readonly sessionDetails = new Map<string, SessionListItem>();
  private readonly devWorkspaceSessions = new DevModeWorkspaceSessionStore();
  private sidebarRefreshId = 0;
  private sessionOpenId = 0;
  private activeSessionId: string | null = null;
  private showArchived = false;
  private restoringMode: LastViewMode | null = null;
  private startupMaximizeRequested = false;
  private persistSuppressed = false;
  private timelineDrawerHeightPx: number | null = null;
  private readonly unreadSessionIds = new Set<string>();
  private readonly sidebarRefreshCoalesce = createRafCoalescer(
    () => this.refreshSidebar(),
    "sidebar.refresh",
  );

  constructor(private readonly view: AppShellView) {
    this.screenTransition = new MainScreenTransition(view.mainSlot);
    this.titleBar = new TitleBarController(new TitleBarView());
    this.sidebar = new SidebarController(
      new SidebarView(),
      (update, shouldAnimate) => this.screenTransition.run(update, shouldAnimate),
    );
    this.devTools = new DevToolsController();
    this.sidebarResize = new SidebarResizeController(view);
    this.drawerResize = new DrawerResizeController(view);
  }

  mount(host: HTMLElement): void {
    this.view.titleBarSlot.replaceChildren(this.titleBar.mount());
    this.view.sidebarSlot.replaceChildren(this.sidebar.mount());
    this.view.drawerContent.replaceChildren(this.devTools.mount());
    this.sidebarResize.mount();
    this.drawerResize.mount();
    const lastView = readLastView();
    if (lastView?.mode === "dev") this.requestStartupMaximize();
    if (!lastView) {
      this.showNavScreen(this.sidebar.getActiveNav() ?? "new-task");
    } else {
      this.sidebar.setActiveNav(resolveInitialNav(lastView));
    }

    this.titleBar.onLogsToggle((open) => {
      this.setDevToolsOpen(open);
    });
    this.titleBar.onSettingsClick(() => {
      this.toggleSettingScreen();
    });
    this.titleBar.onDevModeToggle(() => {
      this.toggleDevMode();
    });
    window.addEventListener("keydown", (event) => {
      if (event.defaultPrevented || event.repeat || isDevModalOpen() || document.querySelector('dialog[open], [aria-modal="true"]') ||
          keyboardShortcutForEvent(event) !== "toggle") return;
      event.preventDefault();
      event.stopPropagation();
      this.toggleDevMode();
    }, true);
    const windowBridge = window.jellybot;
    if (windowBridge) {
      this.titleBar.attachWindowControls({
        platform: windowBridge.platform,
        controls: windowBridge.windowControls,
        onMaximizeChanged: windowBridge.onWindowMaximizeChanged,
      });
      this.titleBar.attachRemoteSignal(windowBridge);
    }
    this.titleBar.onRemoteConsoleOpen(() => {
      void this.openRemoteConsole();
    });
    this.devTools.onClose(() => {
      this.titleBar.setLogsOpen(false);
      this.setDevToolsOpen(false);
    });
    this.devTools.onTabChange((tab) => {
      this.syncDrawerHeightForTab(tab);
    });
    this.devTools.onTimelinePanelHeightToggle(() => {
      const compactPx = this.devTools.getTimelineCompactHeightPx();
      const nextPx = this.drawerResize.toggleHeightPx(
        compactPx,
        TIMELINE_EXPANDED_HEIGHT_PX,
      );
      this.timelineDrawerHeightPx = nextPx > compactPx ? nextPx : null;
    });
    this.devTools.onTimelineBarSelect(() => {
      const compactPx = this.devTools.getTimelineCompactHeightPx();
      const nextPx = Math.max(
        this.timelineDrawerHeightPx ?? compactPx,
        TIMELINE_EXPANDED_HEIGHT_PX,
      );
      this.timelineDrawerHeightPx = nextPx;
      if (this.devTools.getActiveTab() === "timeline") {
        this.drawerResize.ensureHeightPx(nextPx, compactPx);
      }
    });
    this.devTools.onTimelineBarDeselect(() => {
      this.timelineDrawerHeightPx = null;
      if (this.devTools.getActiveTab() === "timeline") {
        const compactPx = this.devTools.getTimelineCompactHeightPx();
        this.drawerResize.setFixedHeightPx(compactPx, compactPx);
      }
    });
    this.drawerResize.onFixedHeightChange((px) => {
      if (this.devTools.getActiveTab() !== "timeline") return;
      const compactPx = this.devTools.getTimelineCompactHeightPx();
      this.timelineDrawerHeightPx = px > compactPx ? px : null;
    });

    this.sidebar.onNavChange((id) => {
      this.titleBar.setSettingsActive(false);
      this.showNavScreen(id);
    });
    this.sidebar.onSessionSelect((sessionId) => {
      this.openSession(sessionId);
    });
    this.sidebar.onCliSessionSelect((sessionId, agentId) => {
      this.openCliSession(sessionId, agentId);
    });
    this.sidebar.onNewCliTask((agentId, project) => {
      this.openCliNewTask(agentId, project);
    });
    this.sidebar.onBrowseCliRemoteSessions((agentId, project, anchor) => {
      void this.openCliRemoteSessionsMenu(agentId, project, anchor);
    });
    this.sidebar.onShowMoreSessions((workspaceId) => this.showMoreWorkspaceSessions(workspaceId));
    this.sidebar.onSessionArchive((sessionId) => {
      void this.archiveSessionFlow(sessionId);
    });
    this.sidebar.onSessionDelete((sessionId) => {
      void this.deleteSession(sessionId);
    });
    this.sidebar.onSessionCocoHandover((sessionId) => {
      void this.handoverSessionToCoco(sessionId);
    });
    this.sidebar.onSessionCocoTakeBack((sessionId) => {
      void this.takeBackSessionFromCoco(sessionId);
    });
    this.sidebar.onCreateWorkspace(() => {
      this.createWorkspaceFlow();
    });
    this.sidebar.onNewSessionInWorkspace((workspaceId) => {
      void this.newSessionInWorkspace(workspaceId);
    });
    this.sidebar.onArchiveWorkspace((workspaceId) => {
      void this.archiveWorkspaceFlow(workspaceId);
    });
    this.sidebar.onDeleteWorkspace((workspaceId) => {
      void this.deleteWorkspaceFlow(workspaceId);
    });
    this.sidebar.onOpenArchivedProjects(() => {
      this.setShowArchived(true);
    });
    this.sidebar.onOpenSearch(() => {
      this.selectNav("search");
    });
    this.sidebar.onArchivedBack(() => {
      this.setShowArchived(false);
    });
    this.sidebar.onUnarchiveWorkspace((workspaceId) => {
      void this.unarchiveWorkspaceFlow(workspaceId);
    });
    this.sidebar.onArchivedDeleteWorkspace((workspaceId) => {
      void this.deleteWorkspaceFlow(workspaceId);
    });
    this.sidebar.onArchivedSessionUnarchive((sessionId) => {
      void this.unarchiveSessionFlow(sessionId);
    });
    this.sidebar.onArchivedSessionDelete((sessionId) => {
      void this.deleteSession(sessionId);
    });
    this.sidebar.onRenameWorkspace((workspaceId, currentName, currentPath) => {
      void this.renameWorkspaceFlow(workspaceId, currentName, currentPath);
    });

    const bridge = window.jellybot;
    if (bridge) {
      this.unsubCocoActivity?.();
      this.unsubCocoActivity = bridge.onCocoActivity?.(renderCocoActivity);
      void bridge.cocoActivity?.().then(renderCocoActivity, () => renderCocoActivity(undefined));
      this.unsubCocoChanged?.();
      this.unsubCocoChanged = bridge.onCocoChanged?.(() => this.sidebarRefreshCoalesce.schedule());
      this.unsubSessionUpdated = bridge.onSessionUpdated((summary) => {
        if (["coco", "coco_chat"].includes(summary.source ?? "")) cocoState.refreshIfObserved();
        if (summary.id === this.activeSessionId || this.sessionDetails.has(summary.id)) {
          this.sessionDetails.set(summary.id, summary);
        }
        if (summary.engine && summary.engine !== "larry" && this.cliAgentsSnapshot) {
          const idx = this.cliAgentsSnapshot.sessions.findIndex((s) => s.id === summary.id);
          if (idx >= 0) {
            const nextSessions = [...this.cliAgentsSnapshot.sessions];
            nextSessions[idx] = summary;
            this.cliAgentsSnapshot = { ...this.cliAgentsSnapshot, sessions: nextSessions };
            this.renderCliAgentsSidebar();
          }
        }
        this.devWorkspaceSessions.applySessionUpdated(summary);
        this.sidebarRefreshCoalesce.schedule();
        this.devTools.notifySessionUpdated(summary.id);
      });
      this.unsubSessionDeleted = bridge.onSessionDeleted?.((payload) => {
        this.sessionDetails.delete(payload.id);
        this.devWorkspaceSessions.applySessionDeleted(payload.id);
        if (this.unreadSessionIds.delete(payload.id)) {
          this.sidebar.setUnreadSessionIds(this.unreadSessionIds);
        }
        if (
          this.cliAgentsSnapshot &&
          this.cliAgentsSnapshot.sessions.some((s) => s.id === payload.id)
        ) {
          this.cliAgentsSnapshot = {
            ...this.cliAgentsSnapshot,
            sessions: this.cliAgentsSnapshot.sessions.filter((s) => s.id !== payload.id),
          };
          this.renderCliAgentsSidebar();
        }
        this.sidebarRefreshCoalesce.schedule();
      });
      this.unsubWorkspaceChanged = bridge.onWorkspaceChanged?.(() => {
        this.sidebarRefreshCoalesce.schedule();
      });
      this.unsubAgentStream = bridge.onAgentStream((payload) => {
        if (payload.event.type !== "done") return;
        this.markSessionUnreadIfBackground(payload.sessionId);
      });
      this.unsubUserAsk = bridge.onUserAsk?.((payload) => {
        this.markSessionUnreadIfBackground(payload.sessionId);
      });
      this.unsubMenubarAction = bridge.onMenubarAction?.(({ action }) => {
        if (action === "settings") {
          this.showSettingScreen();
          return;
        }
        this.selectNav(action);
      });
      this.unsubDevModeRequest = bridge.onDevModeRequest?.((request) => {
        void this.handleDevModeRequest(request);
      });
      this.notifications = new AppNotificationCenter({
        onOpenSession: (sessionId) => this.openSession(sessionId),
        onUnreadCount: (count) => this.titleBar.setBellUnread(count),
      });
      this.notifications.attachBell(this.titleBar.bellButton);
      this.notifications.start(bridge);
      this.unsubNotifyActivate = bridge.onNotifyActivate?.((payload) => {
        if (payload.sessionId) this.openSession(payload.sessionId);
      });
      this.unsubCliAgentsChanged = bridge.cliAgents?.onChanged(() => {
        void this.refreshCliAgents();
      });
      ensurePluginUiRegistryStarted();
      this.unsubPluginOpenSurface = bridge.onPluginOpenSurface?.((payload) => {
        if (payload.surfaceType === "aux_pane" && this.agentThirdPane) {
          this.agentThirdPane.openPluginPane({
            dir: payload.dir,
            entrypoint: payload.entrypoint,
            pluginDisplayName: payload.pluginDisplayName,
            ...(payload.toolArgs ? { toolArgs: payload.toolArgs } : {}),
          });
        } else {
          this.openGlobalPluginOverlay(payload);
        }
      });
      this.unsubPluginCloseSurfaces = bridge.onPluginCloseSurfaces?.(({ dir }) => {
        this.agentThirdPane?.closePluginPanes(dir);
        if (this.pluginGlobalOverlay?.dir === dir) {
          this.closeGlobalPluginOverlay();
        }
      });
      this.unsubCocoPluginConfirm = bridge.onCocoPluginConfirmRequest?.((req) => {
        void showConfirm(req.summary, {
          title: t("CoCo — External Plugin Event"),
          detail: req.detail,
          confirmLabel: t("Execute"),
          cancelLabel: t("Discard"),
          tone: "warning",
        })
          .then((approved) =>
            bridge.cocoRespondPluginConfirm?.({
              requestId: req.requestId,
              approved,
            }),
          )
          .catch(() =>
            bridge.cocoRespondPluginConfirm?.({
              requestId: req.requestId,
              approved: false,
            }),
          );
      });
    }

    window.addEventListener(LARRY_PLUGIN_LINK_EVENT, (event) => {
      const href = (event as CustomEvent<PluginLinkEventDetail>).detail?.href;
      if (href) this.handlePluginProtocolLink(href);
    });
    window.addEventListener(LARRY_PLUGIN_OPEN_SURFACE_EVENT, (event) => {
      const detail = (event as CustomEvent<PluginOpenSurfaceEventDetail>).detail;
      if (!detail?.dir) return;
      void window.jellybot?.openPluginSurface?.(detail);
    });

    host.replaceChildren(this.view.root);
    this.syncDrawerHeightForTab(this.devTools.getActiveTab());
    void this.refreshCliAgents();
    if (lastView) void this.restoreLastView(lastView);
    else void this.refreshSidebar();
  }

  private async restoreLastView(last: LastView): Promise<void> {
    let loaded = true;
    try {
      await this.refreshSidebar();
      if (last.sessionId && !this.findSessionItem(last.sessionId)) {
        await this.loadSessionDetail(last.sessionId);
      }
    } catch (err) {
      loaded = false;
      console.error("[shell] restore last view failed to load sessions", err);
    }
    if (loaded) {
      this.restoringMode = last.mode;
      try {
        if (this.applyLastView(last)) {
          if (this.devMode) this.requestStartupMaximize();
          return;
        }
      } finally {
        this.restoringMode = null;
      }
    }
    this.persistSuppressed = !loaded;
    try {
      this.showNavScreen(this.sidebar.getActiveNav() ?? "new-task");
    } finally {
      this.persistSuppressed = false;
    }
  }

  private requestStartupMaximize(): void {
    if (this.startupMaximizeRequested) return;
    this.startupMaximizeRequested = true;
    void window.jellybot?.windowControls?.maximize?.();
  }

  private applyLastView(last: LastView): boolean {
    const session = last.sessionId && this.findSessionItem(last.sessionId);
    const target = resolveRestoreTarget(last, session ? [session] : []);
    if (target.kind === "session") {
      this.showSession(target.sessionId, { workspaceId: target.workspaceId });
      return true;
    }
    if (target.kind === "dev-new-task") {
      this.enterDevMode(false);
      if (!this.devMode) return false;
      this.devMode.showNewTask(
        target.workspaceId ?? getWorkspacesState().activeWorkspaceId ?? null,
      );
      this.persistLastView();
      return true;
    }
    if (target.kind === "nav") {
      this.showNavScreen(target.nav);
      return true;
    }
    return false;
  }

  private persistLastView(navOverride?: AgentNavId): void {
    if (this.persistSuppressed) return;
    writeLastView({
      mode: this.devMode ? "dev" : "normal",
      sessionId: this.activeSessionId,
      workspaceId: this.devMode
        ? this.devModeWorkspaceId
        : this.getFocusedWorkspaceId(),
      nav: this.activeSessionId || this.devMode
        ? null
        : navOverride ?? this.sidebar.getActiveNav(),
    });
  }

  private async openRemoteConsole(): Promise<void> {
    const bridge = window.jellybot;
    if (!bridge) return;
    try {
      const { config } = await bridge.getRemoteConfig();
      const base = config.serverUrl.trim().replace(/\/+$/, "");
      if (!base) return;
      await bridge.openExternal(`${base}/relay/`);
    } catch (err) {
      console.error("[shell] open remote console failed", err);
    }
  }

  private setDevToolsOpen(open: boolean): void {
    if (open) {
      this.syncDrawerHeightForTab(this.devTools.getActiveTab());
    } else if (!this.devTools.hasTimelineSelection()) {
      this.timelineDrawerHeightPx = null;
    }
    this.view.setDrawerOpen(open);
    this.devTools.setOpen(open);
  }

  private syncDrawerHeightForTab(tab: DevToolsTab): void {
    if (tab !== "timeline") {
      this.drawerResize.restoreRatioHeight();
      return;
    }
    const compactPx = this.devTools.getTimelineCompactHeightPx();
    if (
      this.timelineDrawerHeightPx !== null &&
      this.timelineDrawerHeightPx > compactPx
    ) {
      this.drawerResize.setFixedHeightPx(this.timelineDrawerHeightPx, compactPx);
    } else {
      this.timelineDrawerHeightPx = null;
      this.drawerResize.setFixedHeightPx(compactPx, compactPx);
    }
  }

  private setShowArchived(show: boolean): void {
    if (this.showArchived === show) return;
    this.showArchived = show;
    this.sidebar.setShowArchived(show);
    void this.refreshSidebar();
  }

  private async unarchiveWorkspaceFlow(workspaceId: string): Promise<void> {
    const bridge = window.jellybot;
    if (!bridge?.setWorkspaceArchived) return;
    try {
      await bridge.setWorkspaceArchived({
        workspaceId,
        archived: false,
      });
      await refreshWorkspacesState();
      await this.refreshSidebar();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await showAlert(message, { type: "warning", title: t("Unarchive") });
    }
  }

  private async handoverSessionToCoco(sessionId: string): Promise<void> {
    const bridge = window.jellybot;
    if (!bridge?.cocoHandoverSession) return;
    let result: { ok: boolean; error?: string };
    try {
      result = await bridge.cocoHandoverSession(sessionId);
    } catch {
      return;
    }
    if (result.ok) return;
    const message = result.error ?? "CoCo is not available right now.";
    await showAlert(message, { type: "warning", title: t("Hand over to CoCo") });
  }

  private async takeBackSessionFromCoco(sessionId: string): Promise<void> {
    const bridge = window.jellybot;
    if (!bridge?.cocoTakeBackSession) return;
    let result: { ok: boolean; error?: string };
    try {
      result = await bridge.cocoTakeBackSession(sessionId);
    } catch {
      return;
    }
    if (result.ok) return;
    const message = result.error ?? "Could not take the task back.";
    await showAlert(message, { type: "warning", title: t("Take back from CoCo") });
  }

  private async refreshSidebar(): Promise<void> {
    const bridge = window.jellybot;
    if (!bridge) return;
    const refreshId = ++this.sidebarRefreshId;
    const [workspaces, archived, cocoSnapshot, archivedSessions] = await Promise.all([
      bridge.listWorkspaces(),
      bridge.listArchivedWorkspaces
        ? bridge.listArchivedWorkspaces()
        : Promise.resolve([]),
      bridge.cocoSnapshot
        ? bridge.cocoSnapshot().catch(() => undefined)
        : Promise.resolve(undefined),
      this.showArchived ? bridge.listSessions({ archived: true }) : Promise.resolve([]),
    ]);
    if (refreshId !== this.sidebarRefreshId) return;
    if (cocoSnapshot) {
      const handovers = cocoHandoverSessionIds(cocoSnapshot);
      this.cocoHandoverIds = handovers;
      this.sidebar.setCocoSidebarState({
        sessionBadges: cocoSessionOwnerBadges(cocoSnapshot),
        handoverSessionIds: handovers,
        unavailable:
          !cocoSnapshot.settings.enabled || cocoSnapshot.state === "blocked" || Boolean(cocoSnapshot.error),
        deferRender: true,
      });
    }
    const workspaceIds = workspaces.map((workspace) => workspace.id);
    await this.workspaceSessionPages.refresh((request) =>
      this.loadWorkspaceSessionPages({ ...request, workspaceIds }),
    );
    if (refreshId !== this.sidebarRefreshId) return;

    this.sidebarWorkspaces = workspaces;
    this.renderWorkspaceSessions();
    void this.refreshCliAgents();
    this.sidebar.setArchivedCount(archived.length);
    if (!this.showArchived) return;

    const activeWorkspaceIds = new Set(workspaces.map((workspace) => workspace.id));
    const archivedSessionsByWorkspace = new Map<string, SessionListItem[]>();
    for (const item of archivedSessions) {
      const key = item.workspaceId ?? "";
      if (!key) continue;
      const list = archivedSessionsByWorkspace.get(key) ?? [];
      list.push(item);
      archivedSessionsByWorkspace.set(key, list);
    }
    this.sidebar.setArchivedItems(
      archived.map((w) => {
        const groupSessions = (
          archivedSessionsByWorkspace.get(w.id) ?? []
        ).slice().sort((a, b) => b.updatedAt - a.updatedAt);
        const maxArchivedAt = groupSessions.reduce<number | null>(
          (acc, s) =>
            s.archivedAt && (!acc || s.archivedAt > acc) ? s.archivedAt : acc,
          null,
        );
        return {
          id: w.id,
          name: w.name,
          path: w.path,
          archivedAt: maxArchivedAt,
          hasActiveSessions: activeWorkspaceIds.has(w.id),
          sessions: groupSessions.map((s) => ({
            id: s.id,
            title: s.title,
            updatedAt: s.updatedAt,
            archivedAt: s.archivedAt ?? null,
          })),
        };
      }),
    );
  }

  private loadWorkspaceSessionPages(request: WorkspaceSessionPageRequest) {
    return window.jellybot!.listWorkspaceSessionPages(request, [...this.cocoHandoverIds]);
  }

  private renderWorkspaceSessions(): void {
    this.sidebar.setWorkspaceState({
      workspaces: this.sidebarWorkspaces,
      sessions: this.workspaceSessionPages.rows,
      focusedWorkspaceId: this.getFocusedWorkspaceId(),
      focusedSessionId: this.activeSessionId,
      unreadSessionIds: this.unreadSessionIds,
      sessionPageStatus: (id) => this.workspaceSessionPages.status(id),
    });
    this.devMode?.notifySessionsChanged();
  }

  private async showMoreWorkspaceSessions(workspaceId: string): Promise<string | undefined> {
    const load = this.workspaceSessionPages.showMore(workspaceId, (request) =>
      this.loadWorkspaceSessionPages(request),
    );
    this.renderWorkspaceSessions();
    try {
      return await load;
    } catch (error) {
      console.error("[shell] failed to load more sessions", workspaceId, error);
      return undefined;
    } finally {
      this.renderWorkspaceSessions();
    }
  }

  private findSessionItem(id: string): SessionListItem | undefined {
    return this.sessionDetails.get(id)
      ?? this.workspaceSessionPages.rows.find((session) => session.id === id)
      ?? this.devWorkspaceSessions.findById(id);
  }

  private async loadSessionDetail(id: string): Promise<SessionListItem | null> {
    const summary = await window.jellybot?.getSessionSummary(id);
    if (summary) this.sessionDetails.set(id, summary);
    return summary ?? null;
  }

  private async loadDevWorkspaceSessions(workspaceId: string): Promise<void> {
    const bridge = window.jellybot;
    if (!bridge) return;
    const rows = await bridge.listSessions({ workspaceId, archived: false });
    this.devWorkspaceSessions.setWorkspaceSessions(workspaceId, rows);
  }

  private getDevWorkspaceSessions(workspaceId: string): SessionListItem[] {
    return this.devWorkspaceSessions.getVisibleSessions(
      workspaceId,
      this.workspaceSessionPages.rows,
      this.cocoHandoverIds,
    );
  }

  private getFocusedWorkspaceId(): string | null {
    if (!this.activeSessionId) return null;
    return (
      this.findSessionItem(this.activeSessionId)?.workspaceId ?? null
    );
  }

  private syncFocusedHighlight(): void {
    this.sidebar.setFocusedSessionId(this.activeSessionId);
    this.renderCliAgentsSidebar();
    this.notifyPluginSession(this.activeSessionId);
  }

  private renderCliAgentsSidebar(): void {
    if (!this.cliAgentsSnapshot) return;
    this.sidebar.setCliAgentsState({
      agents: this.cliAgentsSnapshot.agents,
      sessions: this.cliAgentsSnapshot.sessions,
      focusedSessionId: this.activeSessionId,
      unreadSessionIds: this.unreadSessionIds,
      ...(this.cliAgentsSnapshot.sidebarCollapsedAgents !== undefined
        ? { savedCollapsedAgents: this.cliAgentsSnapshot.sidebarCollapsedAgents }
        : {}),
      ...(this.cliAgentsSnapshot.sidebarCollapsedProjects !== undefined
        ? { savedCollapsedProjects: this.cliAgentsSnapshot.sidebarCollapsedProjects }
        : {}),
    });
  }

  private async refreshCliAgents(): Promise<void> {
    const api = window.jellybot?.cliAgents;
    if (!api) return;
    try {
      this.cliAgentsSnapshot = await api.list({ forceProbe: false });
      this.renderCliAgentsSidebar();
    } catch {
      // Non-blocking: ignore CLI refresh errors.
    }
  }

  private openCliNewTask(agentId: CliAgentId, project: CliAgentProject): void {
    const entry = this.cliAgentsSnapshot?.agents.find((a) => a.agentId === agentId);
    if (!entry) return;
    this.screenTransition.run(() => {
      if (this.devMode) this.exitDevMode();
      this.destroyActiveScreen();
      this.destroyAgentThirdPane();
      this.titleBar.setSettingsActive(false);
      this.sidebar.clearNavSelection();
      this.activeSessionId = null;
      this.devTools.setSessionId(null);
      this.syncFocusedHighlight();
      const screen = new CliNewTaskController({
        agent: entry,
        initialProject: project,
        onSessionStarted: (sessionId, startedAgent) => {
          void this.refreshCliAgents();
          this.openCliSession(sessionId, startedAgent);
        },
      });
      this.activeScreen = screen;
      this.view.mainSlot.replaceChildren(screen.mount());
    });
  }

  private closeCliRemoteMenu: (() => void) | null = null;
  private cliRemoteMenuAnchor: HTMLElement | null = null;

  private async openCliRemoteSessionsMenu(
    agentId: CliAgentId,
    project: CliAgentProject,
    anchor: HTMLElement,
  ): Promise<void> {
    if (this.cliRemoteMenuAnchor === anchor && this.closeCliRemoteMenu) {
      this.closeCliRemoteMenu();
      return;
    }
    this.closeCliRemoteMenu?.();
    this.closeCliRemoteMenu = null;

    const api = window.jellybot?.cliAgents;
    if (!api?.listRemoteSessions || !api?.importSession) return;

    const menu = document.createElement("div");
    menu.className = "acp-remote-menu";
    menu.setAttribute("role", "menu");
    const rect = anchor.getBoundingClientRect();
    const menuWidth = 280;
    const estHeight = 312;
    const top = Math.round(
      Math.min(window.innerHeight - estHeight - 10, Math.max(8, rect.bottom + 6)),
    );
    const left = Math.round(
      Math.min(window.innerWidth - menuWidth - 10, Math.max(8, rect.left)),
    );
    menu.style.top = `${top}px`;
    menu.style.left = `${left}px`;

    const header = document.createElement("div");
    header.className = "acp-remote-menu-head";
    header.textContent = "History Task";
    const body = document.createElement("div");
    body.className = "acp-remote-menu-body scroll-fade";
    const loading = document.createElement("div");
    loading.className = "acp-remote-menu-empty";
    const loadSpin = document.createElement("span");
    loadSpin.className = "acp-sess-spin";
    loadSpin.setAttribute("aria-hidden", "true");
    const loadText = document.createElement("span");
    loadText.textContent = "Loading history tasks…";
    loading.append(loadSpin, loadText);
    body.append(loading);
    menu.append(header, body);
    document.body.append(menu);
    let closed = false;
    const disposeScrollFade = bindScrollFade(body);
    anchor.classList.add("is-popover-open");
    this.cliRemoteMenuAnchor = anchor;
    requestAnimationFrame(() => {
      if (!closed) menu.classList.add("is-open");
    });

    const close = () => {
      if (closed) return;
      closed = true;
      disposeScrollFade();
      anchor.classList.remove("is-popover-open");
      menu.remove();
      document.removeEventListener("pointerdown", onDocPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      if (this.closeCliRemoteMenu === close) this.closeCliRemoteMenu = null;
      if (this.cliRemoteMenuAnchor === anchor) this.cliRemoteMenuAnchor = null;
    };
    const onDocPointerDown = (e: PointerEvent) => {
      if (e.target instanceof Node && (menu.contains(e.target) || anchor.contains(e.target))) {
        return;
      }
      close();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("pointerdown", onDocPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    this.closeCliRemoteMenu = close;

    try {
      const res = await api.listRemoteSessions({ agentId, cwd: project.path });
      if (closed) return;
      body.replaceChildren();
      const importedByRemoteId = new Map<string, string>();
      for (const s of this.cliAgentsSnapshot?.sessions ?? []) {
        if (s.engine === agentId && s.remoteSessionId) {
          importedByRemoteId.set(s.remoteSessionId, s.id);
        }
      }
      if (!res.sessions.length) {
        const empty = document.createElement("div");
        empty.className = "acp-remote-menu-empty";
        empty.textContent = "No remote sessions found for this folder.";
        body.append(empty);
        syncScrollFade(body);
        return;
      }
      for (const remote of res.sessions.slice(0, 30)) {
        const existingLocalId = importedByRemoteId.get(remote.sessionId);
        const item = document.createElement("button");
        item.type = "button";
        item.className = "acp-remote-menu-item";
        item.setAttribute("role", "menuitem");
        const titleEl = document.createElement("span");
        titleEl.className = "acp-remote-menu-title";
        titleEl.textContent = remote.title?.trim() || remote.sessionId;
        const metaEl = document.createElement("span");
        metaEl.className = "acp-remote-menu-meta";
        if (existingLocalId) {
          const badge = document.createElement("span");
          badge.className = "acp-remote-menu-badge";
          badge.textContent = "Open";
          metaEl.append(badge);
        } else {
          metaEl.textContent = remote.updatedAt
            ? formatRelativeTime(remote.updatedAt)
            : "Import";
        }
        item.append(titleEl, metaEl);
        item.addEventListener("click", () => {
          if (existingLocalId) {
            close();
            this.openCliSession(existingLocalId, agentId);
            return;
          }
          item.disabled = true;
          const spin = document.createElement("span");
          spin.className = "acp-sess-spin";
          spin.setAttribute("role", "status");
          spin.setAttribute("aria-label", "Importing");
          metaEl.replaceChildren(spin);
          void api
            .importSession!({
              agentId,
              remoteSessionId: remote.sessionId,
              cwd: remote.cwd || project.path,
              ...(remote.title ? { title: remote.title } : {}),
              workspaceId: project.id,
              ...(remote.updatedAt !== undefined ? { updatedAt: remote.updatedAt } : {}),
            })
            .then((imported) => {
              close();
              if (imported) {
                void this.refreshCliAgents();
                this.openCliSession(imported.id, agentId);
              }
            })
            .catch(() => {
              item.disabled = false;
              metaEl.textContent = "Retry";
            });
        });
        body.append(item);
      }
      syncScrollFade(body);
    } catch {
      if (closed) return;
      body.replaceChildren();
      const errEl = document.createElement("div");
      errEl.className = "acp-remote-menu-empty";
      errEl.textContent = "Failed to load CLI sessions.";
      body.append(errEl);
      syncScrollFade(body);
    }
  }

  private openCliSession(sessionId: string, agentId: CliAgentId): void {
    this.screenTransition.run(() => {
      if (this.devMode) this.exitDevMode();
      this.destroyActiveScreen();
      this.destroyAgentThirdPane();
      this.titleBar.setSettingsActive(false);
      this.sidebar.clearNavSelection();
      this.activeSessionId = sessionId;
      this.notifyPluginWorkspace(
        this.findSessionItem(sessionId)?.workspaceId ??
          getWorkspacesState().activeWorkspaceId ??
          null,
      );
      if (this.unreadSessionIds.delete(sessionId)) {
        this.sidebar.setUnreadSessionIds(this.unreadSessionIds);
      }
      this.devTools.setSessionId(sessionId);
      this.syncFocusedHighlight();
      this.persistLastView();
      const entry =
        this.cliAgentsSnapshot?.agents.find((a) => a.agentId === agentId) ?? null;
      const screen = new CliConversationController({
        sessionId,
        agent: entry,
      });
      this.activeScreen = screen;
      this.view.mainSlot.replaceChildren(screen.mount());
    });
  }

  private createWorkspaceFlow(anchor = this.sidebar.getAddWorkspaceButton()): void {
    const devMode = this.devMode;
    openWorkspaceTemplateMenu(anchor, {
      onCreated: (workspace) => {
        void (async () => {
          await refreshWorkspacesState();
          if (devMode && this.devMode === devMode) devMode.showNewTask(workspace.id);
          await this.refreshSidebar();
        })().catch((err) => {
          console.error("[shell] refresh after workspace creation failed", err);
        });
      },
    });
  }

  private async newSessionInWorkspace(workspaceId: string): Promise<void> {
    const bridge = window.jellybot;
    if (!bridge?.setActiveWorkspaceId) return;
    try {
      await bridge.setActiveWorkspaceId(workspaceId);
      this.notifyPluginWorkspace(workspaceId);
      await refreshWorkspacesState();
      await this.refreshSidebar();
      this.screenTransition.run(() => {
        if (this.sidebar.getActiveNav() === "new-task") {
          this.showNavScreen("new-task");
        } else {
          this.sidebar.selectNav("new-task");
        }
      });
    } catch (err) {
      console.error("[shell] set active workspace failed", err);
    }
  }

  private async renameWorkspaceFlow(
    workspaceId: string,
    currentName: string,
    currentPath: string,
  ): Promise<void> {
    const bridge = window.jellybot;
    if (!bridge?.updateWorkspace) return;

    const dialogOpts: Parameters<typeof showEditWorkspaceDialog>[0] = {
      title: t("Edit workspace"),
      name: currentName,
      path: currentPath,
      confirmLabel: t("Save"),
    };
    if (bridge.pickWorkspaceFolder) {
      dialogOpts.onPickFolder = () => bridge.pickWorkspaceFolder();
    }
    const result = await showEditWorkspaceDialog(dialogOpts);
    if (result === null) return;

    const nextName = result.name.trim();
    const nextPath = result.path.trim();
    if (!nextName) {
      await showAlert(t("Workspace name is required"), { type: "error", title: t("Error") });
      return;
    }
    if (!nextPath) {
      await showAlert(t("Workspace folder is required"), { type: "error", title: t("Error") });
      return;
    }
    if (
      nextName === currentName.trim() &&
      nextPath === currentPath.trim()
    ) {
      return;
    }

    try {
      await bridge.updateWorkspace({
        id: workspaceId,
        name: nextName,
        path: nextPath,
      });
      await refreshWorkspacesState();
      await this.refreshSidebar();
      if (
        this.activeSessionId &&
        this.activeScreen instanceof ConversationController
      ) {
        this.showSession(this.activeSessionId);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await showAlert(message, { type: "error", title: t("Error") });
    }
  }

  private async deleteWorkspaceFlow(workspaceId: string): Promise<void> {
    const bridge = window.jellybot;
    if (!bridge?.deleteWorkspace) return;

    const workspaceSessions = await bridge.listSessions({ workspaceId }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      void showAlert(message, { type: "error", title: t("Error") });
      return null;
    });
    if (!workspaceSessions) return;
    const hasActiveSessions = workspaceSessions.some((s) => !s.archived);
    const archivedSessionIds = new Set(
      workspaceSessions.filter((s) => s.archived).map((s) => s.id),
    );

    const prompt =
      workspaceSessions.length === 0
        ? {
            title: t("Delete workspace"),
            message: t("Delete this workspace?"),
            detail: t("This cannot be undone."),
          }
        : hasActiveSessions
          ? {
              title: t("Delete archived tasks"),
              message: t("Delete archived tasks under this workspace?"),
              detail:
                t("Active tasks stay. Deleted tasks are summarized into work history. This cannot be undone."),
            }
          : {
              title: t("Delete workspace"),
              message: t("Delete this workspace and all its tasks?"),
              detail:
                t("Deleted tasks are summarized into work history. This cannot be undone."),
            };
    const ok = await showConfirm(prompt.message, {
      title: prompt.title,
      detail: prompt.detail,
      confirmLabel: t("Delete"),
      destructive: true,
    });
    if (!ok) return;
    try {
      const viewingDeleted =
        this.activeSessionId != null &&
        (hasActiveSessions
          ? archivedSessionIds.has(this.activeSessionId)
          : workspaceSessions.some((s) => s.id === this.activeSessionId));
      await bridge.deleteWorkspace(workspaceId);
      if (viewingDeleted) {
        this.showNavScreen("new-task");
      }
      await this.refreshSidebar();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await showAlert(message, { type: "error", title: t("Error") });
    }
  }

  private async archiveWorkspaceFlow(workspaceId: string): Promise<void> {
    const bridge = window.jellybot;
    if (!bridge?.setWorkspaceArchived) return;
    try {
      await bridge.setWorkspaceArchived({
        workspaceId,
        archived: true,
      });
      await refreshWorkspacesState();
      await this.refreshSidebar();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await showAlert(message, { type: "warning", title: t("Archive") });
    }
  }

  private async deleteSession(sessionId: string): Promise<void> {
    const bridge = window.jellybot;
    if (!bridge?.deleteSession) return;
    const wasActive = this.activeSessionId === sessionId;
    const workspaceId = this.findSessionItem(sessionId)?.workspaceId ?? null;
    try {
      const siblings = wasActive && this.devMode && workspaceId
        ? await bridge.listSessions({ workspaceId, archived: false })
        : [];
      const successorId = selectDevModeDeleteSuccessor(
        siblings,
        sessionId,
        this.cocoHandoverIds,
      );
      const deleted = await bridge.deleteSession(sessionId);
      if (!deleted) return;
      if (wasActive && this.activeSessionId === sessionId) {
        if (this.devMode) {
          if (successorId) {
            this.openSession(successorId);
          } else {
            this.activeSessionId = null;
            this.devTools.setSessionId(null);
            this.syncFocusedHighlight();
            this.devMode.showNewTask(workspaceId);
            this.persistLastView();
          }
        } else {
          this.showNavScreen("new-task");
        }
      }
      await refreshWorkspacesState();
      await this.refreshSidebar();
    } catch (err) {
      console.error("[shell] failed to delete session", sessionId, err);
    }
  }

  private async setSessionArchivedFlow(
    sessionId: string,
    archived: boolean,
  ): Promise<void> {
    const bridge = window.jellybot;
    if (!bridge?.setSessionArchived) return;
    try {
      await bridge.setSessionArchived({ sessionId, archived });
      await refreshWorkspacesState();
      await this.refreshSidebar();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await showAlert(message, {
        type: "warning",
        title: archived ? t("Archive") : t("Unarchive"),
      });
    }
  }

  private archiveSessionFlow(sessionId: string): Promise<void> {
    return this.setSessionArchivedFlow(sessionId, true);
  }

  private unarchiveSessionFlow(sessionId: string): Promise<void> {
    return this.setSessionArchivedFlow(sessionId, false);
  }

  private markSessionUnreadIfBackground(sessionId: string): void {
    if (!sessionId || sessionId === this.activeSessionId) return;
    if (this.unreadSessionIds.has(sessionId)) return;
    this.unreadSessionIds.add(sessionId);
    this.sidebar.setUnreadSessionIds(this.unreadSessionIds);
  }

  private openSession(sessionId: string, options?: OpenSessionOptions): void {
    const request = ++this.sessionOpenId;
    const show = () => this.screenTransition.run(
      () => this.showSession(sessionId, options),
      () => !this.devMode && this.activeSessionId !== sessionId,
    );
    if (this.findSessionItem(sessionId)) {
      show();
      return;
    }
    const screen = this.activeScreen;
    const mode = this.devMode;
    const active = this.activeSessionId;
    void this.loadSessionDetail(sessionId).catch(() => null).then(() => {
      if (request === this.sessionOpenId && screen === this.activeScreen &&
        mode === this.devMode && active === this.activeSessionId) show();
    });
  }

  private destroyAgentThirdPane(): void {
    this.unsubBgTaskLogChunk?.();
    this.unsubBgTaskLogChunk = null;
    this.agentThirdPane?.destroy();
    this.agentThirdPane = null;
  }

  private destroyActiveScreen(): void {
    this.destroyAgentThirdPane();
    this.activeScreen?.destroy();
    this.activeScreen = undefined;
    this.cocoReturn?.origin.destroy();
    this.cocoReturn = undefined;
  }

  private showSession(sessionId: string, options?: OpenSessionOptions, cocoOrigin?: CocoController): void {
    if (cocoOrigin && this.activeScreen !== cocoOrigin) return;
    const current = this.findSessionItem(sessionId);
    if (current) this.sessionDetails.set(sessionId, current);
    if (!this.devMode && !cocoOrigin) {
      const wsId =
        options?.workspaceId ??
        current?.workspaceId ??
        null;
      const wantsDevMode = this.restoringMode
        ? this.restoringMode === "dev"
        : Boolean(wsId && !isGlobalCocoWorkspace(wsId) && readDevModeMemory(wsId));
      if (wsId && !isGlobalCocoWorkspace(wsId) && wantsDevMode) this.enterDevMode(false);
    }
    this.sidebar.clearNavSelection();
    this.titleBar.setSettingsActive(false);
    const cliMatch = this.cliAgentsSnapshot?.sessions.find((s) => s.id === sessionId);
    const cliEngine =
      current?.engine && current.engine !== "larry"
        ? current.engine
        : cliMatch?.engine && cliMatch.engine !== "larry"
          ? cliMatch.engine
          : null;
    if (cliEngine) {
      this.openCliSession(sessionId, cliEngine);
      return;
    }
    if (this.devMode) {
      this.destroyAgentThirdPane();
      this.activeSessionId = sessionId;
    const sessionWsId =
      options?.workspaceId ??
      current?.workspaceId ??
      getWorkspacesState().activeWorkspaceId ??
      null;
    this.notifyPluginWorkspace(sessionWsId);
      this.syncDevModeWorkspace();
      if (this.unreadSessionIds.delete(sessionId)) {
        this.sidebar.setUnreadSessionIds(this.unreadSessionIds);
      }
      this.devTools.setSessionId(sessionId);
      this.syncFocusedHighlight();
      this.persistLastView();
      this.devMode.setSession(sessionId, options);
      return;
    }
    let reuseThirdPane = false;
    if (cocoOrigin) {
      cocoOrigin.detachThirdPane();
      this.cocoReturn = { origin: cocoOrigin, restoreScroll: cocoOrigin.captureScrollPosition() };
      this.activeScreen = undefined;
    } else if (this.activeScreen instanceof ConversationController && this.agentThirdPane) {
      reuseThirdPane = true;
      this.activeScreen.destroy();
      this.activeScreen = undefined;
      this.cocoReturn?.origin.destroy();
      this.cocoReturn = undefined;
    } else {
      this.destroyActiveScreen();
    }
    this.activeSessionId = sessionId;
    const sessionWsId =
      options?.workspaceId ??
      current?.workspaceId ??
      getWorkspacesState().activeWorkspaceId ??
      null;
    const normalizedPluginWsId =
      sessionWsId && !isGlobalCocoWorkspace(sessionWsId) ? sessionWsId : null;
    this.notifyPluginWorkspace(sessionWsId);
    if (this.unreadSessionIds.delete(sessionId)) {
      this.sidebar.setUnreadSessionIds(this.unreadSessionIds);
    }
    this.devTools.setSessionId(sessionId);
    this.syncFocusedHighlight();
    this.persistLastView();
    try {
      if (reuseThirdPane) {
        this.unsubBgTaskLogChunk?.();
        this.unsubBgTaskLogChunk = null;
      } else {
        this.destroyAgentThirdPane();
      }
      const view = new ConversationView(cocoOrigin ? () => this.returnToCoco(cocoOrigin) : undefined);
      let screen: ConversationController | null = null;
      const thirdPaneCallbacks: ThirdPaneControllerCallbacks = {
        sessionId,
        workspaceId: normalizedPluginWsId,
        onOpenPluginEntry: (entry) => {
          void window.jellybot?.openPluginSurface?.({
            dir: entry.dir,
            surfaceType: "aux_pane",
            entrypointId: entry.entrypointId,
          });
        },
        loadChangeDiff: (item) =>
          screen ? screen.getTurnCheckpointDiffForPane(item.checkpoint, item.file) : Promise.resolve(null),
        onApplyCheckpoint: async (item, direction) => {
          if (!screen) return;
          await screen.applyTurnCheckpointFromPane({
            checkpoint: item.checkpoint,
            direction,
            pathKeys: [item.file.pathKey],
          });
        },
        loadTextFile: (path) =>
          screen
            ? screen.readTextFileForPane(path)
            : Promise.resolve({ ok: false as const, message: t("File preview is unavailable.") }),
        getDemoState: (toolCallId, settled) =>
          screen
            ? screen.getDemoCardState(toolCallId, settled)
            : { values: {}, note: "" },
        getDemoAnnotationStore: () => screen?.getDemoAnnotationStore(),
        onSubmitDemoParams: (toolCallId, values, note) => {
          if (!screen) {
            return Promise.reject(new Error("This conversation is closed."));
          }
          return screen.submitDemoFromPane(toolCallId, values, note);
        },
        onRevealFile: (path) => {
          void window.jellybot?.showItemInFolder?.(path);
        },
        onSaveFile: (path) => {
          void window.jellybot?.saveFileAs?.(path);
        },
        onOpenUrl: (url) => {
          void window.jellybot?.openExternal?.(url);
        },
        filterExistingFiles: (paths) =>
          window.jellybot?.filterExistingFiles
            ? window.jellybot.filterExistingFiles(paths)
            : Promise.resolve(paths),
        loadBackgroundTaskLog: (taskId) =>
          window.jellybot?.bgTasks?.readLog({ taskId }) ?? Promise.resolve(null),
        onStopBackgroundTask: async (taskId) => {
          await window.jellybot?.bgTasks?.stop(taskId);
        },
        onSendBackgroundTaskInput: async (taskId, input, opts) => {
          await window.jellybot?.bgTasks?.sendInput({
            taskId,
            input,
            ...(opts?.appendNewline !== undefined
              ? { appendNewline: opts.appendNewline }
              : {}),
            ...(opts?.signal ? { signal: opts.signal } : {}),
          });
        },
        onRevealBackgroundTaskLog: (taskId) => {
          void window.jellybot?.bgTasks?.revealLog(taskId);
        },
        onSubscribeBackgroundTaskLog: (taskId) => {
          void window.jellybot?.bgTasks?.subscribeLog(taskId);
        },
        onUnsubscribeBackgroundTaskLog: (taskId) => {
          void window.jellybot?.bgTasks?.unsubscribeLog(taskId);
        },
        listSubagents: (targetSessionId) =>
          window.jellybot?.listSubagents
            ? window.jellybot.listSubagents(targetSessionId)
            : Promise.resolve([]),
        getSubagentTranscript: (targetSessionId, subagentId) =>
          window.jellybot?.getSubagentTranscript
            ? window.jellybot.getSubagentTranscript(targetSessionId, subagentId)
            : Promise.resolve(null),
        onStopSubagent: async (subagentId) => {
          await window.jellybot?.stopSubagent?.(sessionId, subagentId);
        },
      };
      const thirdPane =
        reuseThirdPane && this.agentThirdPane
          ? this.agentThirdPane.switchSession(view.root, thirdPaneCallbacks)
          : new ThirdPaneController(this.view, view.root, thirdPaneCallbacks);
      this.agentThirdPane = thirdPane;
      this.unsubBgTaskLogChunk =
        window.jellybot?.bgTasks?.onLogChunk?.((chunk) => {
          if (chunk.sessionId !== sessionId) return;
          thirdPane.appendBackgroundTaskLogChunk(chunk);
        }) ?? null;
      screen = new ConversationController(view, sessionId, {
        ...options,
        onToggleDevMode: () => this.toggleDevMode(),
        onArtifactsSnapshot: (snapshot) => {
          thirdPane.updateSnapshot(snapshot);
        },
        onSessionPlan: (plan) => thirdPane.updatePlan(plan),
        onBackgroundTasks: (tasks) => {
          thirdPane.updateBackgroundTasks(tasks);
        },
        onOpenBackgroundTask: (taskId) => {
          thirdPane.openBackgroundTask(taskId);
        },
        onSubagents: (runs) => {
          thirdPane.updateSubagents(runs);
        },
        onSubagentStreamEvent: (event) => {
          thirdPane.handleSubagentStreamEvent(event);
        },
        onOpenSubagentByToolCallId: (toolCallId) => {
          thirdPane.openSubagentByToolCallId(toolCallId);
        },
        onPluginToolFinished: (update) => {
          thirdPane.notifyPluginToolUpdate(update);
        },
        onOpenCheckpointDiff: (checkpoint, file) => {
          thirdPane.openChange(checkpoint, file);
        },
        onOpenFile: (path) => {
          if (thirdPane.canHandleFilePath(path)) {
            thirdPane.openFile(path);
          } else {
            void window.jellybot?.openFileReader?.(path);
          }
        },
      });
      screen.onPullMergeSession = (conflicts, repoRoot) => {
        void this.startPullMergeSession(sessionId, conflicts, repoRoot);
      };
      screen.onOpenCocoSettings = () => this.showSettingScreen("coco");
      this.activeScreen = screen;
      this.view.mainSlot.replaceChildren(screen.mount());
    } catch (err) {
      console.error("[shell] failed to open session", sessionId, err);
      this.destroyActiveScreen();
      this.activeSessionId = null;
      this.devTools.setSessionId(null);
      this.syncFocusedHighlight();
      const fallback = document.createElement("div");
      fallback.className = "screen";
      fallback.textContent =
        err instanceof Error
          ? t("Failed to open task: {message}", { message: err.message })
          : t("Failed to open task.");
      this.view.mainSlot.replaceChildren(fallback);
    }
  }

  private returnToCoco(origin: CocoController): void {
    this.screenTransition.run(() => {
      const destination = this.cocoReturn;
      if (destination?.origin !== origin) return;
      this.cocoReturn = undefined;
      this.showNavScreen("loop", origin);
      destination.restoreScroll();
    });
  }

  private async startPullMergeSession(
    originSessionId: string,
    conflicts: string[],
    repoRoot: string,
  ): Promise<void> {
    const bridge = window.jellybot;
    if (!bridge?.startTurn) return;
    const wsId = this.findSessionItem(originSessionId)?.workspaceId ?? null;
    if (!wsId) {
      void showAlert(
        t("Could not resolve the task's workspace. Resolve the conflicts manually, then pull again."),
        { title: t("Pull"), type: "warning" },
      );
      return;
    }
    const workspacePath =
      getWorkspacesState().workspaces.find((w) => w.id === wsId)?.path ?? "";
    let sessionId: string;
    try {
      const started = await bridge.startTurn({
        workspaceId: wsId,
        title: t("Pull & Merge"),
        userText: this.buildPullMergeInstruction(
          repoRoot.trim() || workspacePath,
          conflicts,
        ),
        runMode: "agent",
        fullPermissions: false,
      });
      sessionId = started.sessionId;
    } catch (err) {
      void showAlert(
        err instanceof Error
          ? t("Could not create the merge task: {message}", { message: err.message })
          : t("Could not create the merge task."),
        { title: t("Pull"), type: "warning" },
      );
      return;
    }
    const handover = await bridge.cocoHandoverSession(sessionId);
    if (!handover.ok) {
      void showAlert(
        t("The merge task is running, but CoCo could not take it over ({error}). It continues as an ordinary task.", { error: handover.error }),
        { title: t("Pull"), type: "info" },
      );
    }
    this.openSession(sessionId, { workspaceId: wsId });
  }

  private buildPullMergeInstruction(
    workspacePath: string,
    conflicts: string[],
  ): string {
    const listed = conflicts.slice(0, 20);
    const lines = [
      "Resolve the git merge conflicts in this repository and complete the merge.",
      "",
      "`git pull --no-rebase` stopped with merge conflicts; the merge is in progress." +
        (workspacePath ? ` Repository root: ${workspacePath}.` : ""),
      "",
      "Conflicted files:",
      ...listed.map((path) => `- ${path}`),
    ];
    if (conflicts.length > listed.length) {
      lines.push(`… and ${conflicts.length - listed.length} more`);
    }
    lines.push(
      "",
      "Steps:",
      "1. Read each conflicted file and understand both sides (ours = the local branch, theirs = the upstream).",
      "2. Resolve every conflict marker into the correct merged content — preserve the intent of both sides and never drop changes silently.",
      "3. If a file is binary or cannot be resolved confidently, leave it unresolved and report it in your final answer instead of guessing.",
      "4. Stage the resolved files (git add), then complete the merge commit (git commit --no-edit is fine).",
      "5. Do NOT push — leave the merge commit local.",
      "",
      "When done, summarize which files you resolved and which (if any) you left unresolved.",
    );
    return lines.join("\n");
  }

  private toggleDevMode(): void {
    if (this.waitForModeSettings(() => this.toggleDevMode())) return;
    this.screenTransition.run(() => {
      if (this.devMode) {
        this.exitDevMode();
      } else {
        this.enterDevMode();
      }
    });
  }

  private findWorkspaceIdByPath(rawPath: unknown): string | null {
    if (typeof rawPath !== "string" || !rawPath.trim()) return null;
    const norm = (value: string): string =>
      value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    const needle = norm(rawPath.trim());
    return (
      getWorkspacesState().workspaces.find((w) => norm(w.path) === needle)?.id ??
      null
    );
  }

  ensureDevMode(targetWorkspaceId?: string | null): boolean {
    this.screenTransition.flush();
    const safeTarget =
      targetWorkspaceId && !isGlobalCocoWorkspace(targetWorkspaceId)
        ? targetWorkspaceId
        : null;
    if (this.devMode) {
      if (safeTarget) this.devMode.focusWorkspace(safeTarget);
      return true;
    }
    const focused = this.getFocusedWorkspaceId();
    const fallback =
      safeTarget ??
      (focused && !isGlobalCocoWorkspace(focused) ? focused : null) ??
      this.getNewTaskDefaultWorkspaceId();
    if (!fallback || isGlobalCocoWorkspace(fallback)) return false;
    const entered = this.enterDevMode(!safeTarget, fallback);
    if (safeTarget && entered) {
      entered.focusWorkspace(safeTarget);
    }
    return entered !== null;
  }

  private async handleDevModeRequest(request: {
    id: number;
    op: string;
    payload: Record<string, unknown>;
  }): Promise<void> {
    const reply = (result: {
      ok: boolean;
      message?: string;
      data?: unknown;
    }): void => {
      window.jellybot?.replyDevModeRequest?.(request.id, result);
    };
    try {
      const requestedWorkspaceId = this.findWorkspaceIdByPath(
        request.payload?.workspacePath,
      );
      if (request.op === "ensure") {
        if (!this.ensureDevMode(requestedWorkspaceId)) {
          reply({
            ok: false,
            message: t("Dev Mode is not available — open a workspace first"),
          });
          return;
        }
        this.devMode?.revealDebugPanel();
        reply({ ok: true });
        return;
      }
      if (request.op === "breakpoints") {
        if (!this.ensureDevMode(requestedWorkspaceId) || !this.devMode) {
          reply({
            ok: false,
            message: t("Dev Mode is not available — open a workspace first"),
          });
          return;
        }
        const result = this.devMode.handleDebugBreakpointRequest(request.payload);
        reply({
          ok: result.ok,
          ...(result.message ? { message: result.message } : {}),
          ...(result.data ? { data: result.data } : {}),
        });
        return;
      }
      reply({ ok: false, message: t("Unknown Dev Mode request \"{op}\"", { op: request.op }) });
    } catch (error) {
      reply({
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  consumeCloseShortcut(): boolean {
    if (document.querySelector(".shortcut-dialog[open]")) return true;
    this.screenTransition.flush();
    return this.devMode?.closeActiveTab() ?? false;
  }

  private enterDevMode(
    carrySession = true,
    preferredWorkspaceId?: string | null,
  ): DevModeController | null {
    if (this.devMode) return this.devMode;
    const focused = this.getFocusedWorkspaceId();
    const initialWs =
      preferredWorkspaceId && !isGlobalCocoWorkspace(preferredWorkspaceId)
        ? preferredWorkspaceId
        : focused && !isGlobalCocoWorkspace(focused)
          ? focused
          : null;
    this.devModeWorkspaceId = initialWs;
    writeDevModeMemory(this.devModeWorkspaceId, true);
    if (this.activeScreen instanceof SettingController) {
      this.titleBar.setSettingsActive(false);
      this.settingsResume = undefined;
    }
    this.destroyActiveScreen();
    this.devMode = new DevModeController({
      getActiveWorkspaceId: () => getWorkspacesState().activeWorkspaceId,
      onCreateWorkspace: (anchor) => this.createWorkspaceFlow(anchor),
      onNewTask: (workspaceId) => {
        this.activeSessionId = null;
        this.devTools.setSessionId(null);
        this.syncFocusedHighlight();
        this.syncDevModeWorkspace(workspaceId);
        this.persistLastView();
      },
      getSessionTitle: (id) => this.findSessionItem(id)?.title,
      onOpenSession: (id, options) => this.openSession(id, options),
      onPullMergeSession: (id, conflicts, repoRoot) => {
        void this.startPullMergeSession(id, conflicts, repoRoot);
      },
      onOpenCocoSettings: () => this.showSettingScreen("coco"),
      onWorkspaceChanged: () => {
        void this.refreshSidebar();
      },
      getSessionWorkspacePath: (id) => {
        const wsId = this.findSessionItem(id)?.workspaceId;
        if (!wsId) return null;
        return (
          getWorkspacesState().workspaces.find((w) => w.id === wsId)?.path ??
          null
        );
      },
      loadWorkspaceSessions: (wsId) => this.loadDevWorkspaceSessions(wsId),
      getWorkspaceSessions: (wsId) =>
        this.getDevWorkspaceSessions(wsId).map((s) => ({
          id: s.id,
          title: s.title,
          ...(s.status ? { status: s.status } : {}),
          updatedAt: s.updatedAt,
        })),
      getWorkspaces: () =>
        getWorkspacesState().workspaces.map((w) => ({
          id: w.id,
          name: w.name,
          path: w.path,
        })),
      onArchiveSession: (sessionId) => {
        void this.archiveSessionFlow(sessionId);
      },
      onDeleteSession: (sessionId) => {
        void this.deleteSession(sessionId);
      },
      onExitDevMode: () => this.screenTransition.run(() => this.exitDevMode()),
    });
    this.devMode.mount(this.view.sidebarSlot, this.view.mainSlot);
    this.view.setDevModeActive(true);
    this.view.setDevModeLayout(true);
    this.titleBar.setDevModeActive(true);
    if (carrySession && this.activeSessionId) {
      this.devMode.setSession(this.activeSessionId);
    } else if (carrySession) {
      const wsId = this.getNewTaskDefaultWorkspaceId();
      const first = wsId ? this.getDevWorkspaceSessions(wsId)[0] : undefined;
      if (first) {
        this.showSession(first.id);
      } else {
        this.devMode.showNewTask();
      }
    }
    this.persistLastView();
    return this.devMode;
  }

  private getNewTaskDefaultWorkspaceId(): string | null {
    const state = getWorkspacesState();
    return state.activeWorkspaceId ?? state.workspaces[0]?.id ?? null;
  }

  private syncDevModeWorkspace(wsId = this.getFocusedWorkspaceId()): void {
    if (!this.devMode) return;
    if (wsId === this.devModeWorkspaceId) return;
    writeDevModeMemory(this.devModeWorkspaceId, false);
    this.devModeWorkspaceId = wsId;
    writeDevModeMemory(wsId, true);
  }

  private exitDevMode(resume?: () => void): boolean {
    const devMode = this.devMode;
    if (!devMode) return true;
    if (!devMode.hasUnsavedDrafts()) {
      this.closeDevMode(true);
      return true;
    }
    void showConfirm(t("Discard unsaved collaborative edits and leave Dev Mode?"), {
      title: t("Leave Dev Mode"),
      confirmLabel: t("Discard"),
      cancelLabel: t("Keep editing"),
      destructive: true,
    }).then((ok) => {
      if (!ok || this.devMode !== devMode) return;
      this.screenTransition.run(() => {
        if (this.devMode !== devMode) return;
        this.closeDevMode(!resume);
        resume?.();
      });
    });
    return false;
  }

  private closeDevMode(navigate: boolean): void {
    if (!this.devMode) return;
    const sessionId = this.activeSessionId;
    writeDevModeMemory(this.devModeWorkspaceId ?? this.getFocusedWorkspaceId(), false);
    this.devModeWorkspaceId = null;
    this.devMode.destroy();
    this.devMode = null;
    this.view.sidebarSlot.replaceChildren(this.sidebar.mount());
    this.view.setDevModeActive(false);
    this.view.setDevModeLayout(false);
    this.titleBar.setDevModeActive(false);
    if (!navigate) return;
    if (sessionId) {
      this.showSession(sessionId);
    } else {
      this.showNavScreen(this.sidebar.getActiveNav() ?? "new-task");
    }
  }

  private showSettingScreen(category: "appearance" | "coco" = "appearance"): void {
    this.screenTransition.run(
      () => this.mountSettings(category),
      () => !(this.activeScreen instanceof SettingController),
    );
  }

  private mountSettings(
    category: "appearance" | "coco",
    resume: SettingsResumeTarget = this.captureSettingsResume(),
  ): void {
    if (this.activeScreen instanceof SettingController) return;
    this.settingsResume = resume;
    if (this.devMode && !this.exitDevMode(() => this.mountSettings(category, resume))) return;
    this.sidebar.clearNavSelection();
    this.titleBar.setSettingsActive(true);
    this.destroyActiveScreen();
    this.activeSessionId = null;
    this.devTools.setSessionId(null);
    this.syncFocusedHighlight();
    this.activeScreen = new SettingController(new SettingView(category));
    this.view.mainSlot.replaceChildren(this.activeScreen.mount());
  }

  private toggleSettingScreen(): void {
    if (this.waitForModeSettings(() => this.toggleSettingScreen())) return;
    this.screenTransition.run(() => {
      if (this.activeScreen instanceof SettingController) {
        this.exitSettingScreen();
      } else {
        this.mountSettings("appearance");
      }
    });
  }

  private waitForModeSettings(continueNavigation: () => void): boolean {
    const settings = this.activeScreen;
    if (!(settings instanceof SettingController)) return false;
    const pending = settings.getPendingModeSave();
    if (!pending) return false;
    void pending.then(() => { if (this.activeScreen === settings) continueNavigation(); });
    return true;
  }

  private captureSettingsResume(): SettingsResumeTarget {
    if (this.devMode) {
      return { kind: "dev-mode", sessionId: this.activeSessionId };
    }
    if (this.activeSessionId) {
      return { kind: "session", sessionId: this.activeSessionId };
    }
    if (this.activeScreen instanceof GraphEditorController) {
      return { kind: "graph-editor", graphId: this.activeScreen.graphId };
    }
    return { kind: "nav", id: this.sidebar.getActiveNav() ?? "new-task" };
  }

  private exitSettingScreen(): void {
    const resume: SettingsResumeTarget = this.settingsResume ?? {
      kind: "nav",
      id: this.sidebar.getActiveNav() ?? "new-task",
    };
    this.settingsResume = undefined;
    this.titleBar.setSettingsActive(false);
    switch (resume.kind) {
      case "session":
        if (this.findSessionItem(resume.sessionId)) {
          this.showSession(resume.sessionId);
        } else {
          this.sidebar.selectNav("new-task");
        }
        return;
      case "graph-editor":
        this.showGraphEditor(resume.graphId);
        return;
      case "dev-mode": {
        this.enterDevMode(false);
        const sessionId =
          resume.sessionId &&
          this.findSessionItem(resume.sessionId)
            ? resume.sessionId
            : null;
        if (sessionId) {
          this.showSession(sessionId);
        } else {
          this.devMode?.showNewTask();
        }
        return;
      }
      case "nav":
        if (this.sidebar.getActiveNav() === resume.id) this.showNavScreen(resume.id);
        else this.sidebar.selectNav(resume.id);
        return;
    }
  }

  private selectNav(id: AgentNavId): void {
    this.screenTransition.run(
      () => this.sidebar.selectNav(id),
      () => this.sidebar.getActiveNav() !== id,
    );
  }

  private showNavScreen(id: AgentNavId, resume?: CocoController): void {
    if (this.devMode && !this.exitDevMode(() => this.showNavScreen(id, resume))) return;
    this.sidebar.setActiveNav(id);
    this.titleBar.setSettingsActive(false);
    this.destroyActiveScreen();
    this.activeSessionId = null;
    this.devTools.setSessionId(null);
    this.syncFocusedHighlight();
    this.activeScreen = resume ?? this.createNavScreen(id);
    this.view.mainSlot.replaceChildren(this.activeScreen.mount());
    this.persistLastView(id);
  }

  private createNavScreen(id: AgentNavId): ScreenController {
    switch (id) {
      case "new-task":
        return new NewTaskController(new NewTaskView(), {
          onSessionStarted: (sessionId, options) => {
            void this.refreshSidebar();
            this.openSession(sessionId, options);
          },
          onWorkspaceChanged: () => {
            void this.refreshSidebar();
          },
        });
      case "loop": {
        const coco = new CocoController({
          thirdPaneHost: this.view,
          onOpenSettings: () => this.showSettingScreen("coco"),
          onSessionSelect: (sessionId) => {
            this.openSession(sessionId);
          },
          onTeammateSessionSelect: (sessionId) => {
            this.screenTransition.run(() => this.showSession(sessionId, undefined, coco));
          },
        });
        return coco;
      }
      case "search":
        return new SearchController(new SearchView(), {
          onSessionSelect: (sessionId) => {
            this.openSession(sessionId);
          },
        });
      case "tools":
        return new ToolsController(new ToolsView());
      case "skills":
        return new SkillsController(new SkillsView());
      case "graphs":
        return new GraphsController(new GraphsView(), {
          onOpenGraph: (graphId) => this.openGraphEditor(graphId),
        });
    }
  }

  private openGraphEditor(graphId: string): void {
    this.screenTransition.run(() => this.showGraphEditor(graphId));
  }

  private showGraphEditor(graphId: string): void {
    if (this.devMode && !this.exitDevMode(() => this.showGraphEditor(graphId))) return;
    this.titleBar.setSettingsActive(false);
    this.sidebar.setActiveNav("graphs");
    this.destroyActiveScreen();
    this.activeSessionId = null;
    this.devTools.setSessionId(null);
    this.syncFocusedHighlight();
    this.activeScreen = new GraphEditorController(new GraphEditorView(), {
      graphId,
      onBack: () => this.screenTransition.run(() => this.showNavScreen("graphs")),
    });
    this.view.mainSlot.replaceChildren(this.activeScreen.mount());
  }

  private notifyPluginWorkspace(workspaceId: string | null): void {
    const normalized = workspaceId && !isGlobalCocoWorkspace(workspaceId) ? workspaceId : null;
    if (this.lastNotifiedPluginWorkspaceId === normalized) return;
    this.lastNotifiedPluginWorkspaceId = normalized;
    void window.jellybot?.notifyPluginWorkspaceActivated?.(normalized);
  }

  private lastNotifiedPluginSessionId: string | null | undefined = undefined;

  private notifyPluginSession(sessionId: string | null): void {
    const normalized = sessionId && sessionId.trim() ? sessionId.trim() : null;
    if (this.lastNotifiedPluginSessionId === normalized) return;
    this.lastNotifiedPluginSessionId = normalized;
    void window.jellybot?.notifyPluginSessionActivated?.(normalized);
  }

  private handlePluginProtocolLink(href: string): void {
    try {
      const parsed = new URL(href);
      if (parsed.protocol === "plugin-manage:") {
        const dir = decodeURIComponent(
          (parsed.hostname || parsed.pathname).replace(/^\/+|\/+$/g, ""),
        );
        const rawTab = parsed.searchParams.get("tab") ?? "";
        const tab: PluginDetailTab =
          rawTab === "permissions" || rawTab === "contents" ? rawTab : "overview";
        this.openPluginManage(dir || undefined, tab);
        return;
      }
      if (parsed.protocol === "plugin-pane:") {
        const hostDir = decodeURIComponent(parsed.hostname.trim());
        const segments = parsed.pathname
          .split("/")
          .filter(Boolean)
          .map((s) => decodeURIComponent(s));
        const dir = hostDir || segments[0] || "";
        const entrypointId = hostDir ? segments[0] : segments[1];
        if (!dir) return;
        void window.jellybot?.openPluginSurface?.({
          dir,
          surfaceType: "aux_pane",
          ...(entrypointId ? { entrypointId } : {}),
        });
      }
    } catch {
      // Ignore malformed custom links.
    }
  }

  private openPluginManage(dir?: string, tab: PluginDetailTab = "overview"): void {
    this.screenTransition.run(() => {
      if (this.activeScreen instanceof ToolsController) {
        this.activeScreen.openPluginTarget(dir, tab);
        return;
      }
      this.showNavScreen("tools");
      if (this.activeScreen instanceof ToolsController) {
        this.activeScreen.openPluginTarget(dir, tab);
      }
    });
  }

  private openGlobalPluginOverlay(payload: {
    dir: string;
    entrypoint: import("../../../plugins/types.js").PluginUiEntrypoint;
    pluginDisplayName: string;
    toolArgs?: Record<string, unknown>;
  }): void {
    this.closeGlobalPluginOverlay();
    const { resourceUri, serverId } = payload.entrypoint;
    if (!resourceUri || !serverId) return;

    const overlay = document.createElement("div");
    overlay.className = "plugin-global-overlay";
    overlay.setAttribute("role", "presentation");

    const panel = document.createElement("div");
    panel.className = "plugin-global-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");

    const head = document.createElement("div");
    head.className = "plugin-global-panel-head";
    const title = document.createElement("span");
    title.textContent =
      payload.entrypoint.title && payload.entrypoint.title !== payload.pluginDisplayName
        ? `${payload.pluginDisplayName} — ${payload.entrypoint.title}`
        : payload.pluginDisplayName;

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "plugin-global-panel-close";
    closeBtn.setAttribute("aria-label", t("Close"));
    closeBtn.append(createLucideIcon(X, { size: 15 }));
    closeBtn.addEventListener("click", () => this.closeGlobalPluginOverlay());
    head.append(title, closeBtn);

    const body = document.createElement("div");
    body.className = "plugin-global-panel-body";
    const frame = createMcpAppFrame({
      mode: "pane",
      pluginDir: payload.dir,
      pluginDisplayName: payload.pluginDisplayName,
      serverId,
      resourceUri,
      ...(payload.entrypoint.toolName ? { toolName: payload.entrypoint.toolName } : {}),
      ...(payload.toolArgs ? { toolInput: payload.toolArgs } : {}),
      registerCardCleanup: false,
    });
    body.append(frame.root);
    panel.append(head, body);
    overlay.append(panel);

    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) this.closeGlobalPluginOverlay();
    });
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        this.closeGlobalPluginOverlay();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    document.body.append(overlay);

    this.pluginGlobalOverlay = {
      dir: payload.dir,
      el: overlay,
      frame,
      onKeyDown,
    };

    if (payload.entrypoint.toolName) {
      void window.jellybot
        ?.callPluginAppTool?.({
          pluginDir: payload.dir,
          serverId,
          toolName: payload.entrypoint.toolName,
          arguments: payload.toolArgs ?? {},
        })
        .then((result) => {
          if (this.pluginGlobalOverlay?.frame === frame) {
            frame.pushToolUpdate({
              toolInput: payload.toolArgs ?? {},
              toolResult: result,
            });
          }
        })
        .catch(() => {
          // Non-fatal.
        });
    }
  }

  private closeGlobalPluginOverlay(): void {
    const active = this.pluginGlobalOverlay;
    if (!active) return;
    this.pluginGlobalOverlay = null;
    window.removeEventListener("keydown", active.onKeyDown);
    active.frame.dispose();
    active.el.remove();
  }
}
