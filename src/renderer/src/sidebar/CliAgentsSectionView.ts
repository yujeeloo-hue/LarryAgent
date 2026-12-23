import { t } from "../../../i18n/t.js";
import { formatRelativeTime } from "../navigation/formatRelativeTime.js";
import { CLI_AGENT_DISPLAY_NAMES, createCliAgentIcon } from "../ui/cliAgentIcons.js";
import {
  ChevronDown,
  createLucideIcon,
  Download,
  Folder,
  FolderOpen,
  Plus,
  Trash2,
} from "../ui/icons.js";
import { createLucideIcon as createOriginalIcon } from "../ui/originalIcons.js";
import { staggerReveal } from "../ui/staggerReveal.js";

const COLLAPSED_AGENTS_KEY = "larry.cliAgents.collapsedAgents";
const COLLAPSED_PROJECTS_KEY = "larry.cliAgents.collapsedProjects";
const CLI_ORDER: readonly CliAgentId[] = ["antigravity", "cursor", "codex"];

function readStringSet(key: string): Set<string> {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return new Set();
    const arr = JSON.parse(raw) as unknown;
    return Array.isArray(arr)
      ? new Set(arr.filter((x): x is string => typeof x === "string"))
      : new Set();
  } catch {
    return new Set();
  }
}

function writeStringSet(key: string, values: ReadonlySet<string>): void {
  try {
    window.localStorage.setItem(key, JSON.stringify([...values]));
  } catch {
    // Ignore storage quota issues.
  }
}

function setProjectFolderOpen(folder: HTMLElement, open: boolean): void {
  const next = String(open);
  if (folder.dataset.open === next) return;
  folder.dataset.open = next;
  folder.replaceChildren(createLucideIcon(open ? FolderOpen : Folder, { size: 14 }));
}

export type CliAgentsSidebarRenderState = {
  agents: readonly CliAgentEntrySnapshot[];
  sessions: readonly SessionSummary[];
  focusedSessionId: string | null;
  unreadSessionIds?: ReadonlySet<string>;
  savedCollapsedAgents?: readonly CliAgentId[];
  savedCollapsedProjects?: readonly string[];
};

/**
 * Renders the ACP CLI Agents hierarchy (`[Icon] AgentName ... [v]` -> projects -> sessions)
 * directly inside WorkspaceSectionView's `.sidebar-section-body`, strictly aligned to Larry's
 * native `36px` left text rail and `28px` right action rail, with in-place DOM reconciliation.
 */
export class CliAgentsSectionView {
  readonly root: HTMLElement;
  private readonly collapsedAgents = readStringSet(COLLAPSED_AGENTS_KEY);
  private readonly collapsedProjects = readStringSet(COLLAPSED_PROJECTS_KEY);
  private hydratedFromSettings = false;
  private lastState: CliAgentsSidebarRenderState | null = null;
  private onSelectSession: ((sessionId: string, agent: CliAgentId) => void) | undefined;
  private onDeleteSession: ((sessionId: string) => void) | undefined;
  private onNewTask: ((agent: CliAgentId, project: CliAgentProject) => void) | undefined;
  private onBrowseRemote:
    | ((agent: CliAgentId, project: CliAgentProject, anchor: HTMLElement) => void)
    | undefined;

  constructor() {
    this.root = document.createElement("div");
    this.root.className = "acp-sidebar-tree";
    this.root.hidden = true;
  }

  onSessionSelect(handler: (sessionId: string, agent: CliAgentId) => void): void {
    this.onSelectSession = handler;
  }

  onSessionDelete(handler: (sessionId: string) => void): void {
    this.onDeleteSession = handler;
  }

  onNewCliTask(handler: (agent: CliAgentId, project: CliAgentProject) => void): void {
    this.onNewTask = handler;
  }

  onBrowseRemoteSessions(
    handler: (agent: CliAgentId, project: CliAgentProject, anchor: HTMLElement) => void,
  ): void {
    this.onBrowseRemote = handler;
  }

  setUnreadSessionIds(unreadSessionIds: ReadonlySet<string>): void {
    if (!this.lastState) return;
    this.render({ ...this.lastState, unreadSessionIds });
  }

  private persistCollapseState(): void {
    this.hydratedFromSettings = true;
    writeStringSet(COLLAPSED_AGENTS_KEY, this.collapsedAgents);
    writeStringSet(COLLAPSED_PROJECTS_KEY, this.collapsedProjects);
    void window.jellybot?.cliAgents
      ?.updateConfig({
        sidebarCollapsedAgents: [...this.collapsedAgents],
        sidebarCollapsedProjects: [...this.collapsedProjects],
      })
      .catch(() => {});
  }

  render(state: CliAgentsSidebarRenderState): void {
    if (
      !this.hydratedFromSettings &&
      (state.savedCollapsedAgents !== undefined ||
        state.savedCollapsedProjects !== undefined)
    ) {
      this.hydratedFromSettings = true;
      if (state.savedCollapsedAgents !== undefined) {
        this.collapsedAgents.clear();
        for (const id of state.savedCollapsedAgents) this.collapsedAgents.add(id);
        writeStringSet(COLLAPSED_AGENTS_KEY, this.collapsedAgents);
      }
      if (state.savedCollapsedProjects !== undefined) {
        this.collapsedProjects.clear();
        for (const key of state.savedCollapsedProjects) this.collapsedProjects.add(key);
        writeStringSet(COLLAPSED_PROJECTS_KEY, this.collapsedProjects);
      }
    }
    this.lastState = state;
    const unreadIds = state.unreadSessionIds;
    const byId = new Map(state.agents.map((a) => [a.agentId, a]));
    const visibleAgents = CLI_ORDER.filter((id) => {
      const entry = byId.get(id);
      return entry
        ? entry.config.enabled !== false && entry.probe.status === "ready"
        : false;
    });

    this.root.hidden = visibleAgents.length === 0;
    if (visibleAgents.length === 0) {
      for (const child of Array.from(this.root.children)) {
        if (child instanceof HTMLElement && child.classList.contains("acp-agent-group")) {
          child.remove();
        }
      }
      return;
    }

    if (!this.root.querySelector(":scope > .acp-sidebar-divider")) {
      const div = document.createElement("div");
      div.className = "acp-sidebar-divider";
      this.root.prepend(div);
    }

    const keepAgents = new Set(visibleAgents);
    for (const child of Array.from(this.root.children)) {
      if (
        child instanceof HTMLElement &&
        child.classList.contains("acp-agent-group") &&
        !keepAgents.has(child.dataset.cliAgent as CliAgentId)
      ) {
        child.remove();
      }
    }

    for (const agent of visibleAgents) {
      const entry = byId.get(agent);
      if (!entry) continue;
      const agentName = CLI_AGENT_DISPLAY_NAMES[agent];
      const isCollapsed = this.collapsedAgents.has(agent);

      let group = this.root.querySelector<HTMLElement>(
        `:scope > .acp-agent-group[data-cli-agent="${agent}"]`,
      );
      if (!group) {
        group = document.createElement("div");
        group.className = "acp-agent-group";
        group.dataset.cliAgent = agent;
        group.dataset.collapsed = isCollapsed ? "1" : "0";
        if (isCollapsed) group.classList.add("is-collapsed");

        const row = document.createElement("div");
        row.className = "acp-agent-row";
        const toggle = document.createElement("button");
        toggle.type = "button";
        toggle.className = "acp-agent-toggle";
        toggle.setAttribute("aria-expanded", String(!isCollapsed));

        const chev = document.createElement("span");
        chev.className = "acp-agent-chevron";
        chev.setAttribute("aria-hidden", "true");
        chev.append(createOriginalIcon(ChevronDown, { size: 16 }));

        const nameEl = document.createElement("span");
        nameEl.className = "acp-agent-name";
        nameEl.textContent = agentName;

        toggle.append(createCliAgentIcon(agent, 14), nameEl, chev);
        toggle.addEventListener("click", () => {
          if (this.collapsedAgents.has(agent)) this.collapsedAgents.delete(agent);
          else this.collapsedAgents.add(agent);
          this.persistCollapseState();
          if (this.lastState) this.render(this.lastState);
        });
        row.append(toggle);

        const clip = document.createElement("div");
        clip.className = "acp-collapse-clip";
        const projWrap = document.createElement("div");
        projWrap.className = "acp-collapse-content acp-agent-projects";
        clip.append(projWrap);

        group.append(row, clip);
        this.root.append(group);
      }

      const projWrap = group.querySelector<HTMLElement>(
        ":scope > .acp-collapse-clip > .acp-agent-projects",
      )!;
      const projects = entry.projects;
      const keepProjKeys = new Set(projects.map((p) => `${agent}:${p.id}`));
      for (const child of Array.from(projWrap.children)) {
        if (
          child instanceof HTMLElement &&
          !keepProjKeys.has(child.dataset.projKey ?? "")
        ) {
          child.remove();
        }
      }

      projects.forEach((proj, pIdx) => {
        const pKey = `${agent}:${proj.id}`;
        const normProjPath = proj.path.toLowerCase().replace(/[\\/]+$/, "");
        const sessions = state.sessions
          .filter((s) => {
            if (s.engine !== agent || s.archived) return false;
            if (s.workspaceId === proj.id) return true;
            const sp = (s.workspacePath ?? "").toLowerCase().replace(/[\\/]+$/, "");
            return Boolean(sp && sp === normProjPath);
          })
          .sort((a, b) => b.updatedAt - a.updatedAt);
        const hasSessions = sessions.length > 0;
        const hasViewing = sessions.some((s) => s.id === state.focusedSessionId);
        const pCollapsed = !hasSessions || this.collapsedProjects.has(pKey);

        let pGroup = projWrap.querySelector<HTMLElement>(
          `:scope > .acp-proj-group[data-proj-key="${CSS.escape(pKey)}"]`,
        );
        if (!pGroup) {
          const groupEl = document.createElement("div");
          groupEl.className = "acp-proj-group";
          groupEl.dataset.projKey = pKey;
          groupEl.dataset.hasSessions = hasSessions ? "1" : "0";
          groupEl.classList.toggle("has-sessions", hasSessions);
          groupEl.dataset.collapsed = pCollapsed ? "1" : "0";
          if (pCollapsed) groupEl.classList.add("is-collapsed");

          const pRow = document.createElement("div");
          pRow.className = "acp-proj-row";

          const pToggle = document.createElement("button");
          pToggle.type = "button";
          pToggle.className = "acp-proj-toggle";
          pToggle.title = proj.path;
          const pFolder = document.createElement("span");
          pFolder.className = "acp-proj-folder";
          pFolder.setAttribute("aria-hidden", "true");
          setProjectFolderOpen(pFolder, false);
          const pName = document.createElement("span");
          pName.className = "acp-proj-name";
          pName.textContent = proj.name;
          pToggle.append(pFolder, pName);
          const toggleProjectCollapse = (): void => {
            if (this.collapsedProjects.has(pKey)) this.collapsedProjects.delete(pKey);
            else this.collapsedProjects.add(pKey);
            this.persistCollapseState();
            if (this.lastState) this.render(this.lastState);
          };
          pToggle.addEventListener("click", () => {
            if (groupEl.dataset.hasSessions !== "1") {
              this.onNewTask?.(agent, proj);
              return;
            }
            toggleProjectCollapse();
          });

          const pActions = document.createElement("span");
          pActions.className = "acp-proj-actions";
          const pHistory = document.createElement("button");
          pHistory.type = "button";
          pHistory.className = "acp-proj-history sidebar-rail-btn";
          pHistory.title = `Import existing ${agentName} sessions in ${proj.name}`;
          pHistory.setAttribute(
            "aria-label",
            `Import existing ${agentName} sessions in ${proj.name}`,
          );
          pHistory.append(createLucideIcon(Download, { size: 14 }));
          pHistory.addEventListener("click", (e) => {
            e.stopPropagation();
            this.onBrowseRemote?.(agent, proj, pHistory);
          });
          const pAdd = document.createElement("button");
          pAdd.type = "button";
          pAdd.className = "acp-proj-add sidebar-rail-btn";
          pAdd.title = `New ${agentName} task in ${proj.name}`;
          pAdd.setAttribute("aria-label", `New ${agentName} task in ${proj.name}`);
          pAdd.append(createLucideIcon(Plus, { size: 14 }));
          pAdd.addEventListener("click", (e) => {
            e.stopPropagation();
            this.onNewTask?.(agent, proj);
          });
          const pChevron = document.createElement("button");
          pChevron.type = "button";
          pChevron.className = "acp-proj-chevron sidebar-rail-btn";
          pChevron.tabIndex = -1;
          pChevron.hidden = !hasSessions;
          pChevron.append(createOriginalIcon(ChevronDown, { size: 14 }));
          pChevron.addEventListener("click", (e) => {
            e.stopPropagation();
            if (groupEl.dataset.hasSessions !== "1") return;
            toggleProjectCollapse();
          });
          pActions.append(pHistory, pAdd, pChevron);

          pRow.append(pToggle, pActions);

          const sClip = document.createElement("div");
          sClip.className = "acp-collapse-clip";
          const sessWrap = document.createElement("div");
          sessWrap.className = "acp-collapse-content acp-proj-sessions";
          sClip.append(sessWrap);

          groupEl.append(pRow, sClip);
          projWrap.append(groupEl);
          pGroup = groupEl;
        }

        const sessWrap = pGroup.querySelector<HTMLElement>(
          ":scope > .acp-collapse-clip > .acp-proj-sessions",
        )!;

        const keepSessionIds = new Set(sessions.map((s) => s.id));
        for (const child of Array.from(sessWrap.children)) {
          if (
            child instanceof HTMLElement &&
            !keepSessionIds.has(child.dataset.sessionId ?? "")
          ) {
            child.remove();
          }
        }

        sessions.forEach((s, sIdx) => {
          const viewing = state.focusedSessionId === s.id;
          const unread = !viewing && Boolean(unreadIds?.has(s.id));
          const isSpin = s.status === "running";
          let sRow = sessWrap.querySelector<HTMLElement>(
            `:scope > .acp-sess-row[data-session-id="${CSS.escape(s.id)}"]`,
          );
          if (!sRow) {
            sRow = document.createElement("div");
            sRow.className = "acp-sess-row";
            sRow.setAttribute("role", "button");
            sRow.tabIndex = 0;
            sRow.dataset.sessionId = s.id;

            const leadingEl = document.createElement("span");
            leadingEl.className = "acp-sess-leading";
            leadingEl.setAttribute("aria-hidden", "true");
            const dotEl = document.createElement("span");
            dotEl.className = "session-unread-dot";
            dotEl.title = t("Unread");
            dotEl.hidden = true;
            leadingEl.append(dotEl);

            const titleEl = document.createElement("span");
            titleEl.className = "acp-sess-title";

            const trailEl = document.createElement("span");
            trailEl.className = "acp-sess-trail";
            const spinEl = document.createElement("span");
            spinEl.className = "acp-sess-spin";
            spinEl.setAttribute("aria-label", t("Running"));
            spinEl.setAttribute("role", "status");
            spinEl.hidden = true;
            const timeEl = document.createElement("span");
            timeEl.className = "acp-sess-time";
            trailEl.append(spinEl, timeEl);

            const actionsEl = document.createElement("span");
            actionsEl.className = "acp-sess-actions";
            const delBtn = document.createElement("button");
            delBtn.type = "button";
            delBtn.className = "acp-sess-delete sidebar-rail-btn";
            delBtn.dataset.sessionId = s.id;
            delBtn.title = t("Delete");
            delBtn.setAttribute("aria-label", t("Delete task"));
            delBtn.append(createLucideIcon(Trash2, { size: 14 }));
            delBtn.addEventListener("click", (e) => {
              e.preventDefault();
              e.stopPropagation();
              if (delBtn.disabled) return;
              this.onDeleteSession?.(s.id);
            });
            actionsEl.append(delBtn);

            sRow.append(leadingEl, titleEl, trailEl, actionsEl);
            sRow.addEventListener("click", (e) => {
              const target = e.target;
              if (target instanceof Element && target.closest(".acp-sess-delete")) return;
              this.onSelectSession?.(s.id, agent);
            });
            sRow.addEventListener("keydown", (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                this.onSelectSession?.(s.id, agent);
              }
            });
            sessWrap.append(sRow);
          }

          sRow.classList.toggle("is-viewing", viewing);
          sRow.classList.toggle("is-running", isSpin);
          sRow.classList.toggle("is-unread", unread);
          sRow.setAttribute("aria-current", viewing ? "true" : "false");
          sRow.title = s.title;

          const dotEl = sRow.querySelector<HTMLElement>(".session-unread-dot");
          if (dotEl) dotEl.hidden = !unread;

          const titleEl = sRow.querySelector<HTMLElement>(".acp-sess-title")!;
          if (titleEl.textContent !== s.title) titleEl.textContent = s.title;

          const spinEl = sRow.querySelector<HTMLElement>(".acp-sess-spin");
          const timeEl = sRow.querySelector<HTMLElement>(".acp-sess-time");
          if (spinEl) spinEl.hidden = !isSpin;
          if (timeEl) {
            timeEl.hidden = isSpin;
            if (!isSpin) {
              const nextTime = formatRelativeTime(s.updatedAt);
              if (timeEl.textContent !== nextTime) timeEl.textContent = nextTime;
            }
          }

          const delBtn = sRow.querySelector<HTMLButtonElement>(".acp-sess-delete");
          if (delBtn) {
            delBtn.disabled = isSpin;
            delBtn.title = isSpin ? t("Stop the task before deleting") : t("Delete");
          }

          const curS = sessWrap.children.item(sIdx);
          if (curS !== sRow) sessWrap.insertBefore(sRow, curS);
        });

        const wasPCollapsed = pGroup.dataset.collapsed === "1";
        pGroup.dataset.hasSessions = hasSessions ? "1" : "0";
        pGroup.classList.toggle("has-sessions", hasSessions);
        pGroup.classList.toggle("has-viewing", hasViewing);
        pGroup.dataset.collapsed = pCollapsed ? "1" : "0";
        pGroup.classList.toggle("is-collapsed", pCollapsed);

        const pFolder = pGroup.querySelector<HTMLElement>(
          ":scope > .acp-proj-row > .acp-proj-toggle > .acp-proj-folder",
        );
        if (pFolder) setProjectFolderOpen(pFolder, hasSessions && !pCollapsed);

        const pToggle = pGroup.querySelector<HTMLButtonElement>(
          ":scope > .acp-proj-row > .acp-proj-toggle",
        );
        if (pToggle) {
          if (hasSessions) {
            pToggle.setAttribute("aria-expanded", String(!pCollapsed));
          } else {
            pToggle.removeAttribute("aria-expanded");
          }
        }
        const pChevron = pGroup.querySelector<HTMLButtonElement>(
          ":scope > .acp-proj-row > .acp-proj-actions > .acp-proj-chevron",
        );
        if (pChevron) {
          pChevron.hidden = !hasSessions;
          if (hasSessions) {
            const label = pCollapsed ? `Expand ${proj.name}` : `Collapse ${proj.name}`;
            pChevron.title = label;
            pChevron.setAttribute("aria-label", label);
            pChevron.setAttribute("aria-expanded", String(!pCollapsed));
          } else {
            pChevron.removeAttribute("aria-expanded");
          }
        }

        if (hasSessions && wasPCollapsed && !pCollapsed) {
          staggerReveal(
            sessWrap,
            sessWrap.querySelectorAll<HTMLElement>(":scope > .acp-sess-row"),
          );
        }

        const curP = projWrap.children.item(pIdx);
        if (curP !== pGroup) projWrap.insertBefore(pGroup, curP);
      });

      const wasACollapsed = group.dataset.collapsed === "1";
      group.dataset.collapsed = isCollapsed ? "1" : "0";
      group.classList.toggle("is-collapsed", isCollapsed);
      group
        .querySelector<HTMLElement>(":scope > .acp-agent-row > .acp-agent-toggle")
        ?.setAttribute("aria-expanded", String(!isCollapsed));
      if (wasACollapsed && !isCollapsed) {
        staggerReveal(
          projWrap,
          projWrap.querySelectorAll<HTMLElement>(":scope > .acp-proj-group"),
        );
      }
    }
  }
}
