import { GripVertical, RotateCcw } from "lucide";
import { t as uiText } from "../../../../i18n/t.js";
import {
  defaultSidebarNavConfig,
  isDefaultSidebarNavConfig,
  normalizeSidebarNavConfig,
  type SidebarNavConfig,
  type SidebarNavItemId,
} from "../../../../settings/sidebarNav.js";
import { AGENT_NAV_ITEMS } from "../../navigation/types.js";
import { createAgentNavIcon } from "../../sidebar/agentNavIcon.js";
import { createLucideIcon } from "../../ui/icons.js";
import { createMonoIcon } from "../../ui/monoIcon.js";
import { reconcileKeyedChildren } from "../../ui/reconcileKeyedChildren.js";

const DRAG_START_THRESHOLD_PX = 4;

type NavDragState = {
  pointerId: number;
  rows: HTMLElement[];
  rects: DOMRect[];
  sourceRow: HTMLElement;
  sourceIndex: number;
  insertIndex: number;
  startY: number;
  offsetY: number;
  sourceRect: DOMRect;
  step: number;
  started: boolean;
  ghost: HTMLElement | null;
};

export class SidebarNavSettingsCard {
  readonly card: HTMLElement;
  readonly header: HTMLElement;
  readonly body: HTMLElement;
  readonly footer: HTMLElement;
  readonly status: HTMLElement;
  readonly listEl: HTMLElement;
  readonly resetButton: HTMLButtonElement;

  onChange: ((config: SidebarNavConfig) => void) | null = null;

  private config: SidebarNavConfig = defaultSidebarNavConfig();
  private disabled = false;
  private drag: NavDragState | null = null;

  constructor() {
    this.card = document.createElement("article");
    this.card.className = "setting-card";
    this.card.dataset.card = "sidebar-nav";

    this.header = document.createElement("div");
    this.header.className = "setting-card-header";

    const iconWrap = document.createElement("div");
    iconWrap.className = "setting-card-icon";
    iconWrap.append(createMonoIcon("sidebar-nav", 20));

    const titles = document.createElement("div");
    titles.className = "setting-card-titles";
    const titleEl = document.createElement("h3");
    titleEl.className = "setting-card-title";
    titleEl.textContent = uiText("Sidebar navigation");
    titles.append(titleEl);

    this.resetButton = document.createElement("button");
    this.resetButton.type = "button";
    this.resetButton.className = "setting-btn-ghost setting-nav-reset-btn";
    this.resetButton.hidden = true;
    this.resetButton.append(
      createLucideIcon(RotateCcw, { size: 12 }),
      document.createTextNode(uiText("Reset")),
    );
    this.resetButton.addEventListener("click", () => {
      if (this.disabled) return;
      this.config = defaultSidebarNavConfig();
      this.render();
      this.emitChange();
    });

    this.header.append(iconWrap, titles, this.resetButton);

    this.body = document.createElement("div");
    this.body.className = "setting-card-body";

    this.listEl = document.createElement("div");
    this.listEl.className = "setting-nav-list";
    this.listEl.setAttribute("role", "list");
    this.body.append(this.listEl);

    this.footer = document.createElement("div");
    this.footer.className = "setting-card-footer";
    this.status = document.createElement("p");
    this.status.className = "setting-card-status";
    this.status.hidden = true;
    this.footer.append(this.status);

    this.card.append(this.header, this.body, this.footer);

    this.bindDragReorder();
    this.render();
  }

  getValue(): SidebarNavConfig {
    return {
      order: [...this.config.order],
      hidden: [...this.config.hidden],
    };
  }

  setValue(next: unknown): void {
    this.config = normalizeSidebarNavConfig(next);
    this.render();
  }

  setDisabled(disabled: boolean): void {
    this.disabled = disabled;
    this.resetButton.disabled = disabled;
    this.render();
  }

  private emitChange(): void {
    this.onChange?.(this.getValue());
  }

  private labelFor(id: SidebarNavItemId): string {
    return AGENT_NAV_ITEMS.find((item) => item.id === id)?.label ?? id;
  }

  private render(): void {
    const hiddenSet = new Set<SidebarNavItemId>(this.config.hidden);
    const visibleCount = this.config.order.length - hiddenSet.size;
    const onlyVisible = visibleCount <= 1;
    this.resetButton.hidden = isDefaultSidebarNavConfig(this.config);
    this.resetButton.disabled = this.disabled;

    const isToggleDisabled = (visible: boolean): boolean =>
      this.disabled || (visible && onlyVisible);

    reconcileKeyedChildren(this.listEl, this.config.order, {
      key: (id) => id,
      signature: (id) => {
        const visible = !hiddenSet.has(id);
        return `${visible ? 1 : 0}:${isToggleDisabled(visible) ? 1 : 0}`;
      },
      create: (id) => {
        const visible = !hiddenSet.has(id);
        const label = this.labelFor(id);

        const row = document.createElement("div");
        row.className = visible
          ? "setting-nav-row"
          : "setting-nav-row is-hidden-item";
        row.dataset.navId = id;
        row.setAttribute("role", "listitem");

        const grip = document.createElement("span");
        grip.className = "setting-nav-row-grip";
        grip.setAttribute("aria-hidden", "true");
        grip.append(createLucideIcon(GripVertical, { size: 13 }));

        const icon = createAgentNavIcon(id);

        const title = document.createElement("span");
        title.className = "setting-nav-row-title";
        title.textContent = label;

        const toggle = document.createElement("input");
        toggle.type = "checkbox";
        toggle.className = "setting-toggle";
        toggle.setAttribute("role", "switch");
        toggle.setAttribute("aria-label", label);
        toggle.checked = visible;
        toggle.setAttribute("aria-checked", visible ? "true" : "false");
        toggle.disabled = isToggleDisabled(visible);
        toggle.addEventListener("pointerdown", (event) => event.stopPropagation());
        toggle.addEventListener("change", () => {
          const nextHidden = new Set<SidebarNavItemId>(this.config.hidden);
          if (toggle.checked) nextHidden.delete(id);
          else nextHidden.add(id);
          this.config = normalizeSidebarNavConfig({
            order: this.config.order,
            hidden: [...nextHidden],
          });
          this.render();
          this.emitChange();
        });

        row.append(grip, icon, title, toggle);
        return row;
      },
      update: (row, id) => {
        const visible = !hiddenSet.has(id);
        row.className = visible
          ? "setting-nav-row"
          : "setting-nav-row is-hidden-item";
        const toggle = row.querySelector<HTMLInputElement>("input.setting-toggle");
        if (!toggle) return;
        toggle.checked = visible;
        toggle.setAttribute("aria-checked", visible ? "true" : "false");
        toggle.disabled = isToggleDisabled(visible);
      },
    });
  }

  private bindDragReorder(): void {
    this.listEl.addEventListener("pointerdown", (event) => {
      if (this.disabled || event.button !== 0) return;
      const target = event.target as HTMLElement | null;
      if (!target || target.closest("input.setting-toggle")) return;
      const row = target.closest<HTMLElement>(".setting-nav-row");
      if (!row) return;

      const rows = Array.from(
        this.listEl.querySelectorAll<HTMLElement>(".setting-nav-row"),
      );
      const sourceIndex = rows.indexOf(row);
      if (sourceIndex < 0) return;

      const rects = rows.map((r) => r.getBoundingClientRect());
      const sourceRect = rects[sourceIndex]!;
      const step =
        rects.length > 1
          ? rects[1]!.top - rects[0]!.top
          : sourceRect.height + 4;

      this.drag = {
        pointerId: event.pointerId,
        rows,
        rects,
        sourceRow: row,
        sourceIndex,
        insertIndex: sourceIndex,
        startY: event.clientY,
        offsetY: event.clientY - sourceRect.top,
        sourceRect,
        step,
        started: false,
        ghost: null,
      };
      try {
        row.setPointerCapture?.(event.pointerId);
      } catch {
        // Ignore capture errors in headless/DOM test environments.
      }
    });

    this.listEl.addEventListener("pointermove", (event) => {
      const drag = this.drag;
      if (!drag || event.pointerId !== drag.pointerId) return;
      const dy = event.clientY - drag.startY;
      if (!drag.started) {
        if (Math.abs(dy) < DRAG_START_THRESHOLD_PX) return;
        drag.started = true;
        document.body.classList.add("sidebar-nav-drag-active");
        const ghost = drag.sourceRow.cloneNode(true) as HTMLElement;
        ghost.classList.add("is-drag-ghost");
        ghost.style.left = `${drag.sourceRect.left}px`;
        ghost.style.top = `${drag.sourceRect.top}px`;
        ghost.style.width = `${drag.sourceRect.width}px`;
        ghost.style.height = `${drag.sourceRect.height}px`;
        document.body.append(ghost);
        drag.ghost = ghost;
        drag.sourceRow.classList.add("is-drag-source");
      }

      const top = event.clientY - drag.offsetY;
      if (drag.ghost) {
        drag.ghost.style.transform = `translate3d(0, ${top - drag.sourceRect.top}px, 0)`;
      }

      const ghostMid = top + drag.sourceRect.height / 2;
      let nextIndex = drag.sourceIndex;
      for (let i = 0; i < drag.rects.length; i += 1) {
        const mid = drag.rects[i]!.top + drag.rects[i]!.height / 2;
        if (i < drag.sourceIndex && ghostMid < mid) {
          nextIndex = i;
          break;
        }
        if (i > drag.sourceIndex && ghostMid > mid) {
          nextIndex = i;
        }
      }

      if (nextIndex !== drag.insertIndex) {
        drag.insertIndex = nextIndex;
        drag.rows.forEach((row, i) => {
          if (i === drag.sourceIndex) return;
          let shift = 0;
          if (
            drag.insertIndex < drag.sourceIndex &&
            i >= drag.insertIndex &&
            i < drag.sourceIndex
          ) {
            shift = drag.step;
          } else if (
            drag.insertIndex > drag.sourceIndex &&
            i > drag.sourceIndex &&
            i <= drag.insertIndex
          ) {
            shift = -drag.step;
          }
          row.style.transform = shift ? `translate3d(0, ${shift}px, 0)` : "";
        });
      }
    });

    const finish = (commit: boolean): void => {
      const drag = this.drag;
      if (!drag) return;
      this.drag = null;
      document.body.classList.remove("sidebar-nav-drag-active");
      drag.ghost?.remove();
      drag.sourceRow.classList.remove("is-drag-source");
      for (const row of drag.rows) row.style.transform = "";
      if (!commit || !drag.started || drag.insertIndex === drag.sourceIndex) {
        return;
      }
      const nextOrder = [...this.config.order];
      const [moved] = nextOrder.splice(drag.sourceIndex, 1);
      if (!moved) return;
      nextOrder.splice(drag.insertIndex, 0, moved);
      this.config = normalizeSidebarNavConfig({
        order: nextOrder,
        hidden: this.config.hidden,
      });
      this.render();
      this.emitChange();
    };

    this.listEl.addEventListener("pointerup", (event) => {
      if (this.drag && event.pointerId === this.drag.pointerId) finish(true);
    });
    this.listEl.addEventListener("pointercancel", (event) => {
      if (this.drag && event.pointerId === this.drag.pointerId) finish(false);
    });
  }
}
