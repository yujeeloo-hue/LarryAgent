import { AGENT_NAV_ITEMS } from "../navigation/types.js";
import type {
  AgentNavId,
  SessionListItem,
  WorkspaceListItem,
} from "../navigation/types.js";
import { AgentNavController } from "./AgentNavController.js";
import { AgentNavView } from "./AgentNavView.js";
import {
  createArchivedProjectsSection,
  type ArchivedProjectsController,
} from "./ArchivedProjectsController.js";
import type { ArchivedProjectItem } from "./ArchivedProjectsView.js";
import { createWorkspaceSection } from "./WorkspaceSectionController.js";
import type { WorkspaceSectionController } from "./WorkspaceSectionController.js";
import {
  CliAgentsSectionView,
  type CliAgentsSidebarRenderState,
} from "./CliAgentsSectionView.js";
import type { SidebarView } from "./SidebarView.js";
import type { WorkspaceSessionPageStatus } from "../../../shared/workspaceSessionPages.js";
import { cocoIconMotionClock } from "../ui/cocoIconMotion.js";
import {
  getSidebarNavConfig,
  subscribeSidebarNavConfig,
} from "../state/sidebarNavState.js";
import type { SidebarNavConfig } from "../../../settings/sidebarNav.js";

export class SidebarController {
  private readonly agentNav: AgentNavController;
  private readonly workspaces: WorkspaceSectionController;
  private readonly cliAgents: CliAgentsSectionView;
  private readonly archived: ArchivedProjectsController;

  constructor(
    private readonly view: SidebarView,
    navigate: (update: () => void, shouldAnimate: () => boolean) => void,
  ) {
    this.agentNav = new AgentNavController(new AgentNavView(AGENT_NAV_ITEMS), navigate);
    this.workspaces = createWorkspaceSection();
    this.cliAgents = new CliAgentsSectionView();
    this.workspaces.appendBodySection(this.cliAgents.root);
    this.archived = createArchivedProjectsSection();

  }

  mount(): HTMLElement {
    this.agentNav.applyConfig(getSidebarNavConfig());
    subscribeSidebarNavConfig((config) => this.agentNav.applyConfig(config));
    this.view.agentSlot.replaceChildren(this.agentNav.mount());
    this.view.sessionsSlot.replaceChildren(this.workspaces.mount());
    this.view.archivedSlot.replaceChildren(this.archived.mount());
    queueMicrotask(() => cocoIconMotionClock.sync());
    return this.view.root;
  }

  applyNavConfig(config: SidebarNavConfig): void {
    this.agentNav.applyConfig(config);
  }

  getActiveNav(): AgentNavId | null {
    return this.agentNav.getActive();
  }

  setActiveNav(id: AgentNavId | null): void {
    this.agentNav.setActive(id);
  }

  clearNavSelection(): void {
    this.agentNav.clearSelection();
  }

  selectNav(id: AgentNavId): void {
    this.agentNav.select(id);
  }

  onNavChange(handler: (id: AgentNavId) => void): void {
    this.agentNav.onSelectionChange(handler);
  }

  onSessionSelect(handler: (sessionId: string) => void): void {
    this.workspaces.onSessionSelect(handler);
  }

  onCliSessionSelect(handler: (sessionId: string, agent: CliAgentId) => void): void {
    this.cliAgents.onSessionSelect(handler);
  }

  onNewCliTask(handler: (agent: CliAgentId, project: CliAgentProject) => void): void {
    this.cliAgents.onNewCliTask(handler);
  }

  onBrowseCliRemoteSessions(
    handler: (agent: CliAgentId, project: CliAgentProject, anchor: HTMLElement) => void,
  ): void {
    this.cliAgents.onBrowseRemoteSessions(handler);
  }

  setCliAgentsState(state: CliAgentsSidebarRenderState): void {
    this.cliAgents.render(state);
  }

  onShowMoreSessions(handler: (workspaceId: string) => Promise<string | undefined>): void {
    this.workspaces.onShowMoreSessions(handler);
  }

  onSessionArchive(handler: (sessionId: string) => void): void {
    this.workspaces.onSessionArchive(handler);
  }

  onSessionDelete(handler: (sessionId: string) => void): void {
    this.workspaces.onSessionDelete(handler);
    this.cliAgents.onSessionDelete(handler);
  }

  onSessionCocoHandover(handler: (sessionId: string) => void): void {
    this.workspaces.onSessionCocoHandover(handler);
  }

  onSessionCocoTakeBack(handler: (sessionId: string) => void): void {
    this.workspaces.onSessionCocoTakeBack(handler);
  }

  onCreateWorkspace(handler: () => void): void {
    this.workspaces.onCreateWorkspace(handler);
  }

  getAddWorkspaceButton(): HTMLButtonElement {
    return this.workspaces.getAddWorkspaceButton();
  }

  onNewSessionInWorkspace(handler: (workspaceId: string) => void): void {
    this.workspaces.onNewSession(handler);
  }

  onArchiveWorkspace(handler: (workspaceId: string) => void): void {
    this.workspaces.onArchiveWorkspace(handler);
  }

  onDeleteWorkspace(handler: (workspaceId: string) => void): void {
    this.workspaces.onDeleteWorkspace(handler);
  }

  onOpenArchivedProjects(handler: () => void): void {
    this.workspaces.onOpenArchived(handler);
  }

  onOpenSearch(handler: () => void): void {
    this.workspaces.onOpenSearch(handler);
  }

  onUnarchiveWorkspace(handler: (workspaceId: string) => void): void {
    this.archived.onUnarchive(handler);
  }

  onArchivedDeleteWorkspace(handler: (workspaceId: string) => void): void {
    this.archived.onDelete(handler);
  }

  onArchivedSessionUnarchive(handler: (sessionId: string) => void): void {
    this.archived.onSessionUnarchive(handler);
  }

  onArchivedSessionDelete(handler: (sessionId: string) => void): void {
    this.archived.onSessionDelete(handler);
  }

  onArchivedBack(handler: () => void): void {
    this.archived.onBack(handler);
  }

  setShowArchived(showArchived: boolean): void {
    this.view.sessionsSlot.hidden = showArchived;
    this.view.archivedSlot.hidden = !showArchived;
    this.archived.setVisible(showArchived);
  }

  setArchivedCount(count: number): void {
    this.workspaces.setArchivedCount(count);
  }

  setArchivedItems(items: readonly ArchivedProjectItem[]): void {
    this.archived.setItems(items);
  }

  onRenameWorkspace(
    handler: (
      workspaceId: string,
      currentName: string,
      currentPath: string,
    ) => void,
  ): void {
    this.workspaces.onRenameWorkspace(handler);
  }

  setWorkspaceState(input: {
    workspaces: readonly WorkspaceListItem[];
    sessions: readonly SessionListItem[];
    focusedWorkspaceId: string | null;
    focusedSessionId: string | null;
    unreadSessionIds?: ReadonlySet<string>;
    sessionPageStatus?: (workspaceId: string) => WorkspaceSessionPageStatus | undefined;
  }): void {
    this.workspaces.setState(input);
  }

  setFocusedSessionId(sessionId: string | null): void {
    this.workspaces.setFocusedSessionId(sessionId);
  }

  setUnreadSessionIds(ids: ReadonlySet<string>): void {
    this.workspaces.setUnreadSessionIds(ids);
    this.cliAgents.setUnreadSessionIds(ids);
  }

  setCocoSidebarState(input: {
    unavailable?: boolean;
    sessionBadges?: ReadonlyMap<string, string>;
    handoverSessionIds?: ReadonlySet<string>;
    deferRender?: boolean;
  }): void {
    this.workspaces.setCocoSidebarState(input);
  }

  setCocoUnavailable(unavailable: boolean): void {
    this.workspaces.setCocoUnavailable(unavailable);
  }

  setCocoSessionBadges(badges: ReadonlyMap<string, string>): void {
    this.workspaces.setCocoSessionBadges(badges);
  }

  setCocoHandoverSessionIds(ids: ReadonlySet<string>): void {
    this.workspaces.setCocoHandoverSessionIds(ids);
  }
}
