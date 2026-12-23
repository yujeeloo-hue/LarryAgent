import { t } from "../../../i18n/t.js";
import { trackPaneResizeGrips } from "../ui/paneResizeGrip.js";

export class AppShellView {
  readonly root: HTMLElement;
  readonly sidebarSlot: HTMLElement;
  readonly resizeHandle: HTMLElement;
  readonly titleBarSlot: HTMLElement;
  readonly workspaceRow: HTMLElement;
  readonly mainSlot: HTMLElement;
  readonly thirdPaneResizeHandle: HTMLElement;
  readonly thirdPaneSlot: HTMLElement;
  readonly mainColumn: HTMLElement;
  readonly drawerSlot: HTMLElement;
  readonly drawerResizeHandle: HTMLElement;
  readonly drawerContent: HTMLElement;

  private readonly bodyRow: HTMLElement;
  private devModeLayout = false;

  constructor() {
    this.root = document.createElement("div");
    this.root.className = "app-shell";
    trackPaneResizeGrips(this.root);

    this.sidebarSlot = document.createElement("div");
    this.sidebarSlot.className = "app-shell-sidebar";

    this.resizeHandle = document.createElement("div");
    this.resizeHandle.className = "app-shell-resize pane-resize-grip";
    this.resizeHandle.setAttribute("role", "separator");
    this.resizeHandle.setAttribute("aria-orientation", "vertical");
    this.resizeHandle.setAttribute("aria-label", t("Resize sidebar"));
    this.resizeHandle.title = t("Drag to resize");
    this.resizeHandle.tabIndex = 0;

    this.mainColumn = document.createElement("div");
    this.mainColumn.className = "app-shell-main-column";

    this.titleBarSlot = document.createElement("div");
    this.titleBarSlot.className = "app-shell-titlebar";

    this.workspaceRow = document.createElement("div");
    this.workspaceRow.className = "app-shell-workspace-row";

    this.mainSlot = document.createElement("main");
    this.mainSlot.className = "app-shell-main";
    this.mainSlot.setAttribute("role", "main");

    this.thirdPaneResizeHandle = document.createElement("div");
    this.thirdPaneResizeHandle.className =
      "app-shell-third-resize pane-resize-grip pane-resize-grip--start";
    this.thirdPaneResizeHandle.setAttribute("role", "separator");
    this.thirdPaneResizeHandle.setAttribute("aria-orientation", "vertical");
    this.thirdPaneResizeHandle.setAttribute("aria-label", t("Resize detail pane"));
    this.thirdPaneResizeHandle.title = t("Drag to resize");
    this.thirdPaneResizeHandle.setAttribute("tabindex", "-1");
    this.thirdPaneResizeHandle.setAttribute("aria-hidden", "true");

    this.thirdPaneSlot = document.createElement("aside");
    this.thirdPaneSlot.className = "app-shell-third";
    this.thirdPaneSlot.setAttribute("aria-label", t("Session artifacts"));
    this.thirdPaneSlot.setAttribute("aria-hidden", "true");
    this.thirdPaneSlot.setAttribute("inert", "");

    this.workspaceRow.append(
      this.mainSlot,
      this.thirdPaneResizeHandle,
      this.thirdPaneSlot,
    );

    this.drawerSlot = document.createElement("div");
    this.drawerSlot.className = "app-shell-drawer";
    this.drawerSlot.setAttribute("aria-hidden", "true");

    this.drawerResizeHandle = document.createElement("div");
    this.drawerResizeHandle.className = "app-shell-drawer-resize pane-resize-grip";
    this.drawerResizeHandle.setAttribute("role", "separator");
    this.drawerResizeHandle.setAttribute("aria-orientation", "horizontal");
    this.drawerResizeHandle.setAttribute("aria-label", t("Resize Profile panel"));
    this.drawerResizeHandle.title = t("Drag to resize");
    this.drawerResizeHandle.tabIndex = 0;
    this.drawerResizeHandle.hidden = true;

    this.drawerContent = document.createElement("div");
    this.drawerContent.className = "app-shell-drawer-body";

    this.drawerSlot.append(this.drawerResizeHandle, this.drawerContent);
    this.mainColumn.append(this.titleBarSlot, this.workspaceRow, this.drawerSlot);
    this.bodyRow = document.createElement("div");
    this.bodyRow.className = "app-shell-body";
    this.bodyRow.append(this.sidebarSlot, this.resizeHandle, this.mainColumn);
    this.root.append(this.sidebarSlot, this.resizeHandle, this.mainColumn);
  }

  setDevModeLayout(active: boolean): void {
    if (this.devModeLayout === active) return;
    this.devModeLayout = active;
    if (active) {
      this.setThirdPaneOpen(false, { immediate: true });
      this.mainColumn.append(this.workspaceRow, this.drawerSlot);
      this.bodyRow.append(this.sidebarSlot, this.resizeHandle, this.mainColumn);
      if (this.bodyRow.parentElement !== this.root) {
        this.root.replaceChildren(this.titleBarSlot, this.bodyRow);
      }
    } else {
      this.mainColumn.prepend(this.titleBarSlot);
      this.mainColumn.insertBefore(this.workspaceRow, this.drawerSlot);
      if (this.sidebarSlot.parentElement !== this.root) {
        this.root.replaceChildren(this.sidebarSlot, this.resizeHandle, this.mainColumn);
      }
    }
  }

  setThirdPaneOpen(open: boolean, options?: { immediate?: boolean }): void {
    const visible = open && !this.root.classList.contains("is-dev-mode");
    const immediate = Boolean(options?.immediate);
    if (immediate) {
      this.root.classList.add("is-third-pane-snap");
    }
    this.thirdPaneSlot.classList.toggle("is-open", visible);
    this.thirdPaneSlot.setAttribute("aria-hidden", visible ? "false" : "true");
    if (visible) {
      this.thirdPaneSlot.removeAttribute("inert");
    } else {
      this.thirdPaneSlot.setAttribute("inert", "");
    }
    this.thirdPaneResizeHandle.classList.toggle("is-open", visible);
    this.thirdPaneResizeHandle.setAttribute("aria-hidden", visible ? "false" : "true");
    this.thirdPaneResizeHandle.setAttribute("tabindex", visible ? "0" : "-1");
    this.root.classList.toggle("is-third-pane-open", visible);
    if (!visible && typeof document !== "undefined") {
      const active = document.activeElement as (Node & { blur?: () => void }) | null;
      if (
        active &&
        (active === this.thirdPaneResizeHandle || this.thirdPaneSlot.contains(active))
      ) {
        active.blur?.();
      }
    }
    if (immediate) {
      void this.thirdPaneSlot.offsetWidth;
      this.root.classList.remove("is-third-pane-snap");
    }
  }

  setThirdPaneBasisPct(pct: number): void {
    const clamped = Math.min(50, Math.max(28, Math.round(pct * 100) / 100));
    this.thirdPaneSlot.style.setProperty("--third-pane-basis", `${clamped}%`);
    this.thirdPaneResizeHandle.setAttribute("aria-valuenow", String(Math.round(clamped)));
  }

  setThirdPaneResizeDragging(dragging: boolean): void {
    this.thirdPaneResizeHandle.classList.toggle("is-dragging", dragging);
    this.thirdPaneResizeHandle.classList.toggle("is-grip-dragging", dragging);
    this.root.classList.toggle("is-third-pane-resizing", dragging);
  }

  setDrawerOpen(open: boolean): void {
    this.drawerSlot.classList.toggle("is-open", open);
    this.drawerSlot.setAttribute("aria-hidden", open ? "false" : "true");
    this.drawerResizeHandle.hidden = !open;
  }

  setSidebarWidth(px: number): void {
    this.root.style.setProperty("--sidebar-width", `${Math.round(px)}px`);
    this.resizeHandle.setAttribute("aria-valuenow", String(Math.round(px)));
  }

  setSidebarCollapsed(collapsed: boolean): void {
    this.root.classList.toggle("is-sidebar-rail", collapsed);
  }

  setDevModeActive(active: boolean): void {
    this.root.classList.toggle("is-dev-mode", active);
    this.resizeHandle.classList.toggle("pane-resize-grip--start", active);
    if (active) this.setThirdPaneOpen(false, { immediate: true });
  }

  setResizeDragging(dragging: boolean): void {
    this.resizeHandle.classList.toggle("is-dragging", dragging);
    this.root.classList.toggle("is-sidebar-resizing", dragging);
  }

  setDrawerHeightRatio(ratio: number): void {
    const pct = Math.round(ratio * 1000) / 10;
    this.root.style.setProperty("--detail-drawer-height", `${pct}%`);
    this.drawerResizeHandle.setAttribute(
      "aria-valuenow",
      String(Math.round(pct)),
    );
  }

  setDrawerHeightPx(px: number, ariaValueNowPct?: number): void {
    const rounded = Math.max(0, Math.round(px));
    this.root.style.setProperty("--detail-drawer-height", `${rounded}px`);
    if (ariaValueNowPct !== undefined) {
      this.drawerResizeHandle.setAttribute(
        "aria-valuenow",
        String(Math.round(ariaValueNowPct)),
      );
    }
  }

  setDrawerResizeDragging(dragging: boolean): void {
    this.root.classList.toggle("is-drawer-resizing", dragging);
  }
}
