import type { AgentNavId, AgentNavItem } from "../navigation/types.js";
import type { SidebarNavConfig } from "../../../settings/sidebarNav.js";
import { createAgentNavIcon } from "./agentNavIcon.js";
import { t } from "../../../i18n/t.js";

export class AgentNavView {
  readonly root: HTMLElement;
  private readonly list: HTMLElement;
  private readonly buttons = new Map<AgentNavId, HTMLButtonElement>();

  constructor(items: readonly AgentNavItem[]) {
    this.root = document.createElement("nav");
    this.root.className = "agent-nav";
    this.root.setAttribute("aria-label", t("Agent"));

    this.list = document.createElement("div");
    this.list.className = "agent-nav-list";

    for (const item of items) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "agent-nav-item";
      button.dataset.navId = item.id;
      button.setAttribute("aria-label", item.label);

      const iconWrap = createAgentNavIcon(item.id);

      const label = document.createElement("span");
      label.className = "agent-nav-label";
      label.textContent = item.label;

      button.append(iconWrap, label);
      this.buttons.set(item.id, button);
      this.list.append(button);
    }

    this.root.append(this.list);
  }

  applyConfig(config: SidebarNavConfig): void {
    const hiddenSet = new Set<string>(config.hidden);
    const placed = new Set<AgentNavId>();
    for (const id of config.order) {
      const button = this.buttons.get(id);
      if (!button) continue;
      button.hidden = hiddenSet.has(id);
      this.list.append(button);
      placed.add(id);
    }
    for (const [id, button] of this.buttons) {
      if (placed.has(id)) continue;
      button.hidden = hiddenSet.has(id);
      this.list.append(button);
    }
  }

  setActive(id: AgentNavId | null): void {
    for (const [navId, button] of this.buttons) {
      const active = id !== null && navId === id;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-current", active ? "page" : "false");
    }
  }

  onSelect(handler: (id: AgentNavId) => void): void {
    for (const [id, button] of this.buttons) {
      button.addEventListener("click", () => handler(id));
    }
  }
}
