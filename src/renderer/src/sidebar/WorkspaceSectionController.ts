import {
  isVisibleWorkspaceSession,
  type WorkspaceSessionPageStatus,
} from "../../../shared/workspaceSessionPages.js";
import type {
  SessionListItem,
  WorkspaceListItem,
} from "../navigation/types.js";
import {
  readCollapsedWorkspaceIds,
  writeCollapsedWorkspaceIds,
} from "./sidebarCollapseStore.js";
import {
  computeSessionSortKeys,
  sortSessionsByKeys,
} from "./sessionSortKeys.js";
import {
  WorkspaceSectionView,
  type WorkspaceSectionRenderState,
} from "./WorkspaceSectionView.js";

export class WorkspaceSectionController {
  private workspaces: WorkspaceListItem[] = [];
  private agentSessions: SessionListItem[] = [];
  private sessions: SessionListItem[] = [];
  private focusedWorkspaceId: string | null = null;
  private focusedSessionId: string | null = null;
  private unreadSessionIds = new Set<string>();
  private collapsedWorkspaceIds = readCollapsedWorkspaceIds();
  private sessionSortKeys = new Map<string, number>();
  private sessionPageStatus: ((id: string) => WorkspaceSessionPageStatus | undefined) | undefined;
  private selectSessionHandler: ((sessionId: string) => void) | undefined;
  private archiveSessionHandler: ((sessionId: string) => void) | undefined;
  private deleteSessionHandler: ((sessionId: string) => void) | undefined;
  private handoverSessionHandler: ((sessionId: string) => void) | undefined;
  private takeBackSessionHandler: ((sessionId: string) => void) | undefined;
  private cocoUnavailable = false;
  private cocoSessionBadges: ReadonlyMap<string, string> = new Map();
  private cocoHandoverSessionIds: ReadonlySet<string> = new Set();
  private createWorkspaceHandler: (() => void) | undefined;
  private openArchivedHandler: (() => void) | undefined;
  private openSearchHandler: (() => void) | undefined;
  private newSessionHandler: ((workspaceId: string) => void) | undefined;
  private renameWorkspaceHandler:
    | ((
        workspaceId: string,
        currentName: string,
        currentPath: string,
      ) => void)
    | undefined;
  private archiveWorkspaceHandler: ((workspaceId: string) => void) | undefined;
  private deleteWorkspaceHandler: ((workspaceId: string) => void) | undefined;

  constructor(private readonly view: WorkspaceSectionView) {
    this.view.onSessionSelect((id) => this.selectSessionHandler?.(id));
    this.view.onSessionArchiveClick((id) => this.archiveSessionHandler?.(id));
    this.view.onSessionDeleteClick((id) => this.deleteSessionHandler?.(id));
    this.view.onSessionCocoHandover((id) => this.handoverSessionHandler?.(id));
    this.view.onSessionCocoTakeBack((id) => this.takeBackSessionHandler?.(id));
    this.view.onCreateWorkspaceClick(() => this.createWorkspaceHandler?.());
    this.view.onArchivedProjectsClick(() => this.openArchivedHandler?.());
    this.view.onSearchClick(() => this.openSearchHandler?.());
    this.view.onNewSessionClick((id) => this.newSessionHandler?.(id));
    this.view.onRenameWorkspaceClick((id, name, path) =>
      this.renameWorkspaceHandler?.(id, name, path),
    );
    this.view.onArchiveWorkspaceClick((id) => this.archiveWorkspaceHandler?.(id));
    this.view.onDeleteWorkspaceClick((id) => this.deleteWorkspaceHandler?.(id));
    this.view.onWorkspaceToggle((id, collapsed) => {
      if (collapsed) {
        this.collapsedWorkspaceIds.add(id);
      } else {
        this.collapsedWorkspaceIds.delete(id);
      }
      writeCollapsedWorkspaceIds(this.collapsedWorkspaceIds);
      this.render();
    });
    this.render();
  }

  mount(): HTMLElement {
    return this.view.root;
  }

  getAddWorkspaceButton(): HTMLButtonElement {
    return this.view.getAddWorkspaceButton();
  }

  appendBodySection(node: HTMLElement): void {
    this.view.appendBodySection(node);
  }

  setState(input: {
    workspaces: readonly WorkspaceListItem[];
    sessions: readonly SessionListItem[];
    focusedWorkspaceId: string | null;
    focusedSessionId: string | null;
    unreadSessionIds?: ReadonlySet<string>;
    sessionPageStatus?: (workspaceId: string) => WorkspaceSessionPageStatus | undefined;
  }): void {
    this.workspaces = [...input.workspaces];
    this.sessionPageStatus = input.sessionPageStatus;
    const agentSessions = input.sessions.filter(
      (s) => (s.type ?? "agent") === "agent" && !s.archived,
    );
    this.agentSessions = agentSessions;
    this.applySessionSort();
    this.focusedSessionId = input.focusedSessionId;
    this.focusedWorkspaceId =
      input.focusedWorkspaceId ??
      this.resolveWorkspaceId(input.focusedSessionId);
    if (input.unreadSessionIds) {
      this.unreadSessionIds = new Set(input.unreadSessionIds);
    }
    this.pruneCollapsedWorkspaceIds();
    this.render();
  }

  private applySessionSort(): void {
    this.sessions = this.agentSessions.filter((s) =>
      isVisibleWorkspaceSession(s, this.cocoHandoverSessionIds),
    );
    this.sessionSortKeys = computeSessionSortKeys(
      this.sessions,
      this.sessionSortKeys,
    );
    sortSessionsByKeys(this.sessions, this.sessionSortKeys);
  }

  private pruneCollapsedWorkspaceIds(): void {    if (this.workspaces.length === 0) return;
    const known = new Set(this.workspaces.map((w) => w.id));
    let changed = false;
    for (const id of this.collapsedWorkspaceIds) {
      if (!known.has(id)) {
        this.collapsedWorkspaceIds.delete(id);
        changed = true;
      }
    }
    if (changed) writeCollapsedWorkspaceIds(this.collapsedWorkspaceIds);
  }

  setFocusedSessionId(sessionId: string | null): void {
    const workspaceId = this.resolveWorkspaceId(sessionId);
    if (
      this.focusedSessionId === sessionId &&
      this.focusedWorkspaceId === workspaceId
    ) {
      return;
    }
    this.focusedSessionId = sessionId;
    this.focusedWorkspaceId = workspaceId;
    this.render();
  }

  setUnreadSessionIds(ids: ReadonlySet<string>): void {
    this.unreadSessionIds = new Set(ids);
    this.render();
  }

  private resolveWorkspaceId(sessionId: string | null): string | null {
    if (!sessionId) return null;
    return this.sessions.find((s) => s.id === sessionId)?.workspaceId ?? null;
  }

  private render(): void {
    const sessionsByWorkspace = new Map<string, SessionListItem[]>();
    for (const ws of this.workspaces) {
      sessionsByWorkspace.set(ws.id, []);
    }
    for (const session of this.sessions) {
      const key = session.workspaceId ?? "";
      const list = sessionsByWorkspace.get(key);
      if (list) {
        list.push(session);
      } else if (key) {
        sessionsByWorkspace.set(key, [session]);
      }
    }

    const state: WorkspaceSectionRenderState = {
      workspaces: this.workspaces,
      sessionsByWorkspace,
      focusedWorkspaceId: this.focusedWorkspaceId,
      focusedSessionId: this.focusedSessionId,
      unreadSessionIds: this.unreadSessionIds,
      collapsedWorkspaceIds: this.collapsedWorkspaceIds,
      ...(this.sessionPageStatus ? { sessionPageStatus: this.sessionPageStatus } : {}),
      cocoUnavailable: this.cocoUnavailable,
      cocoSessionBadges: this.cocoSessionBadges,
    };
    this.view.render(state);
  }

  onSessionSelect(handler: (sessionId: string) => void): void {
    this.selectSessionHandler = handler;
  }

  onShowMoreSessions(handler: (workspaceId: string) => Promise<string | undefined>): void {
    this.view.onShowMoreSessions = handler;
  }

  onSessionArchive(handler: (sessionId: string) => void): void {
    this.archiveSessionHandler = handler;
  }

  onSessionDelete(handler: (sessionId: string) => void): void {
    this.deleteSessionHandler = handler;
  }

  onSessionCocoHandover(handler: (sessionId: string) => void): void {
    this.handoverSessionHandler = handler;
  }

  onSessionCocoTakeBack(handler: (sessionId: string) => void): void {
    this.takeBackSessionHandler = handler;
  }

  setCocoSidebarState(input: {
    unavailable?: boolean;
    sessionBadges?: ReadonlyMap<string, string>;
    handoverSessionIds?: ReadonlySet<string>;
    deferRender?: boolean;
  }): void {
    let changed = false;
    if (input.unavailable !== undefined && this.cocoUnavailable !== input.unavailable) {
      this.cocoUnavailable = input.unavailable;
      changed = true;
    }
    if (input.sessionBadges !== undefined) {
      let same = input.sessionBadges.size === this.cocoSessionBadges.size;
      if (same) {
        for (const [k, v] of input.sessionBadges) {
          if (this.cocoSessionBadges.get(k) !== v) {
            same = false;
            break;
          }
        }
      }
      if (!same) {
        this.cocoSessionBadges = input.sessionBadges;
        changed = true;
      }
    }
    if (input.handoverSessionIds !== undefined) {
      let same = input.handoverSessionIds.size === this.cocoHandoverSessionIds.size;
      if (same) {
        for (const id of input.handoverSessionIds) {
          if (!this.cocoHandoverSessionIds.has(id)) {
            same = false;
            break;
          }
        }
      }
      if (!same) {
        this.cocoHandoverSessionIds = new Set(input.handoverSessionIds);
        this.applySessionSort();
        changed = true;
      }
    }
    if (changed && !input.deferRender) {
      this.render();
    }
  }

  setCocoUnavailable(unavailable: boolean): void {
    if (this.cocoUnavailable === unavailable) return;
    this.cocoUnavailable = unavailable;
    this.render();
  }

  setCocoSessionBadges(badges: ReadonlyMap<string, string>): void {
    if (badges.size === this.cocoSessionBadges.size) {
      let same = true;
      for (const [k, v] of badges) {
        if (this.cocoSessionBadges.get(k) !== v) {
          same = false;
          break;
        }
      }
      if (same) return;
    }
    this.cocoSessionBadges = badges;
    this.render();
  }

  setCocoHandoverSessionIds(ids: ReadonlySet<string>): void {
    if (ids.size === this.cocoHandoverSessionIds.size) {
      let same = true;
      for (const id of ids) {
        if (!this.cocoHandoverSessionIds.has(id)) {
          same = false;
          break;
        }
      }
      if (same) return;
    }
    this.cocoHandoverSessionIds = new Set(ids);
    this.applySessionSort();
    this.render();
  }

  onCreateWorkspace(handler: () => void): void {
    this.createWorkspaceHandler = handler;
  }

  onOpenArchived(handler: () => void): void {
    this.openArchivedHandler = handler;
  }

  onOpenSearch(handler: () => void): void {
    this.openSearchHandler = handler;
  }

  onNewSession(handler: (workspaceId: string) => void): void {
    this.newSessionHandler = handler;
  }

  onRenameWorkspace(
    handler: (
      workspaceId: string,
      currentName: string,
      currentPath: string,
    ) => void,
  ): void {
    this.renameWorkspaceHandler = handler;
  }

  onArchiveWorkspace(handler: (workspaceId: string) => void): void {
    this.archiveWorkspaceHandler = handler;
  }

  onDeleteWorkspace(handler: (workspaceId: string) => void): void {
    this.deleteWorkspaceHandler = handler;
  }

  setArchivedCount(count: number): void {
    this.view.setArchivedCount(count);
  }
}

export function createWorkspaceSection(): WorkspaceSectionController {
  return new WorkspaceSectionController(new WorkspaceSectionView());
}
