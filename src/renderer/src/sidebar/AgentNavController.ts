import type { AgentNavId } from "../navigation/types.js";
import type { SidebarNavConfig } from "../../../settings/sidebarNav.js";
import type { AgentNavView } from "./AgentNavView.js";

export class AgentNavController {
  private active: AgentNavId | null = "new-task";
  private onChange: ((id: AgentNavId) => void) | undefined;

  constructor(
    private readonly view: AgentNavView,
    navigate: (update: () => void, shouldAnimate: () => boolean) => void,
  ) {
    this.view.setActive(this.active);
    this.view.onSelect((id) => {
      navigate(() => this.select(id), () => this.active !== id);
    });
  }

  mount(): HTMLElement {
    return this.view.root;
  }

  applyConfig(config: SidebarNavConfig): void {
    this.view.applyConfig(config);
  }

  getActive(): AgentNavId | null {
    return this.active;
  }

  setActive(id: AgentNavId | null): void {
    if (this.active === id) return;
    this.active = id;
    this.view.setActive(id);
  }

  select(id: AgentNavId): void {
    if (this.active === id) return;
    this.active = id;
    this.view.setActive(id);
    this.onChange?.(id);
  }

  clearSelection(): void {
    this.setActive(null);
  }

  onSelectionChange(handler: (id: AgentNavId) => void): void {
    this.onChange = handler;
  }
}
