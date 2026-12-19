import type { CliAgentId, DeviceSummary } from "./types.js";
import { el } from "./render.js";
import { icon } from "./icons.js";
import { deviceCocoReady } from "./render.js";
import { renderDeviceCocoAvatar } from "./cocoAvatars.js";
import { cocoEntryIcon } from "./cocoIcons.js";
import { createRelayCliAgentIcon } from "./cliAgentIcons.js";

export type DeviceSidebarCliAgentGroup = {
  agentId: CliAgentId;
  name: string;
  collapsed: boolean;
  projects: Array<{ id: string; label: string; path: string; selected: boolean }>;
};

/** One device row in the sidebar: the device button, its CoCo/refresh actions and its projects. */
export type DeviceSidebarRow = {
  device: DeviceSummary;
  selected: boolean;
  expanded: boolean;
  cocoOpen: boolean;
  refreshing: boolean;
  loadingProjects?: boolean;
  projects: Array<{ id: string; label: string; selected: boolean }>;
  cliAgents?: DeviceSidebarCliAgentGroup[];
};

export type DeviceSidebarHandlers = {
  onSelect: () => void;
  onOpenCoco: () => void;
  onRefresh: () => void;
  onSelectProject: (projectId: string) => void;
  onNewTaskInProject: (projectId: string) => void;
  onToggleCliAgent?: (agentId: CliAgentId) => void;
  onSelectCliProject?: (agentId: CliAgentId, projectId: string) => void;
  onNewCliTask?: (agentId: CliAgentId, projectId: string) => void;
};

/**
 * Shared markup for a device row so the console and the website demo cannot drift:
 * the CoCo avatar replaces the presence dot as soon as the device advertises CoCo.
 */
export function buildDeviceSidebarRow(row: DeviceSidebarRow, handlers: DeviceSidebarHandlers): DocumentFragment {
  const d = row.device;
  const busy = d.online && (d.runningSessions ?? 0) > 0;
  const cocoReady = deviceCocoReady(d);
  const fragment = document.createDocumentFragment();
  const button = el("button", {
    class: `side-item device${row.selected ? " selected" : ""}${row.expanded ? " expanded" : ""}`,
    type: "button",
    "aria-current": row.selected ? "true" : undefined,
    "aria-expanded": String(row.expanded),
    onclick: handlers.onSelect,
  },
    el("span", { class: "side-device-mark" },
      cocoReady
        ? renderDeviceCocoAvatar(d)
        : el("span", {
            class: `dev-dot${d.online ? " online" : ""}${busy ? " busy" : ""}`,
            title: busy ? `${d.runningSessions} session${d.runningSessions === 1 ? "" : "s"} running` : undefined,
          }),
    ),
    el("span", { class: "name", title: d.name }, d.name),
    el("span", { class: `side-caret${row.expanded ? " open" : ""}` }, icon("chevronRight", 12)),
  );
  const actions = el("div", { class: "side-device-actions" },
    cocoReady ? el("button", {
      class: `side-row-action side-coco-btn${row.cocoOpen ? " active" : ""}`,
      type: "button",
      "data-device-id": d.deviceId,
      title: busy ? `CoCo on ${d.name} — busy` : `CoCo on ${d.name}`,
      "aria-label": `Open CoCo on ${d.name}`,
      "aria-current": row.cocoOpen ? "true" : undefined,
      onclick: handlers.onOpenCoco,
    }, cocoEntryIcon(15), busy ? el("span", { class: "dot", "aria-hidden": "true" }) : null) : null,
    el("button", {
      class: `side-row-action dev-refresh${row.refreshing ? " spinning" : ""}`,
      type: "button",
      disabled: !d.online,
      "data-device-id": d.deviceId,
      title: row.selected ? "Refresh sessions" : "Refresh projects",
      "aria-label": `Refresh ${d.name}`,
      onclick: handlers.onRefresh,
    }, icon("refresh", 14)),
  );
  fragment.append(el("div", { class: "side-device-row" }, button, actions));
  if (!row.expanded) return fragment;

  const sub = el("div", { class: "side-sub" });
  if (!row.projects.length) {
    sub.append(
      el(
        "div",
        { class: `side-sub-empty${d.online && row.loadingProjects ? " is-loading" : ""}` },
        !d.online ? "Offline" : row.loadingProjects ? "Loading projects…" : "No projects yet",
      ),
    );
  } else {
    for (const project of row.projects) {
      const filter = el("button", {
        class: `side-sub-item${project.selected ? " selected" : ""}`,
        type: "button",
        title: `Filter sessions by ${project.label}`,
        onclick: () => handlers.onSelectProject(project.id),
      },
        icon(project.selected ? "folderOpen" : "folder", 13),
        el("span", { class: "name" }, project.label),
      );
      const add = el("button", {
        class: "side-row-action side-workspace-new",
        type: "button",
        title: `New task in ${project.label}`,
        "aria-label": `New task in ${project.label} on ${d.name}`,
        disabled: !d.online,
        onclick: () => handlers.onNewTaskInProject(project.id),
      }, icon("plus", 13));
      sub.append(el("div", { class: "side-workspace-row" }, filter, add));
    }
  }
  if (row.cliAgents && row.cliAgents.length > 0) {
    sub.append(el("div", { class: "relay-acp-divider" }));
    for (const group of row.cliAgents) {
      const head = el(
        "button",
        {
          class: "relay-acp-group-head",
          type: "button",
          "aria-expanded": String(!group.collapsed),
          onclick: () => handlers.onToggleCliAgent?.(group.agentId),
        },
        createRelayCliAgentIcon(group.agentId, 13),
        el("span", { class: "relay-acp-group-name" }, group.name),
        el("span", { class: `side-caret${group.collapsed ? "" : " open"}` }, icon("chevronRight", 12)),
      );
      const wrap = el("div", { class: "relay-acp-sub relay-collapse-content" });
      for (const proj of group.projects) {
        const filter = el(
          "button",
          {
            class: `side-sub-item${proj.selected ? " selected" : ""}`,
            type: "button",
            title: proj.path,
            onclick: () => handlers.onSelectCliProject?.(group.agentId, proj.id),
          },
          icon(proj.selected ? "folderOpen" : "folder", 13),
          el("span", { class: "name" }, proj.label),
        );
        const add = el(
          "button",
          {
            class: "side-row-action side-workspace-new",
            type: "button",
            title: `New ${group.name} task in ${proj.label}`,
            "aria-label": `New ${group.name} task in ${proj.label}`,
            disabled: !d.online,
            onclick: () => handlers.onNewCliTask?.(group.agentId, proj.id),
          },
          icon("plus", 13),
        );
        wrap.append(el("div", { class: "side-workspace-row" }, filter, add));
      }
      sub.append(
        el(
          "div",
          {
            class: `relay-acp-group${group.collapsed ? " is-collapsed" : ""}`,
            "data-device-id": d.deviceId,
            "data-cli-agent": group.agentId,
          },
          head,
          el("div", { class: "relay-collapse-clip" }, wrap),
        ),
      );
    }
  }
  fragment.append(sub);
  return fragment;
}

/** Leading cell of a device sheet row: the CoCo avatar when the device runs CoCo, a dot otherwise. */
export function deviceSheetStatus(device: DeviceSummary, busy: boolean): HTMLElement {
  return el("span", { class: "sheet-item-leading" },
    deviceCocoReady(device) ? renderDeviceCocoAvatar(device)
      : el("span", { class: `dev-dot${device.online ? " online" : ""}${busy ? " busy" : ""}` }));
}
