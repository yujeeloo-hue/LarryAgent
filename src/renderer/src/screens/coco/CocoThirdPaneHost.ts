import { t } from "../../../../i18n/t.js";
import type { AppShellView } from "../../shell/AppShellView.js";

const RATIO_STORAGE_KEY = "jellybot.cocoThirdPaneRatio";
const COLLAPSED_STORAGE_KEY = "jellybot.cocoThirdPaneCollapsed";
export const DEFAULT_COCO_THIRD_PANE_PCT = 38;
const MIN_BASIS_PCT = 28;
const MAX_BASIS_PCT = 50;
const COLLAPSE_THRESHOLD_PX = 220;
const PANE_GAP_PX = 8;

function clampPct(pct: number): number {
  return Math.min(MAX_BASIS_PCT, Math.max(MIN_BASIS_PCT, Math.round(pct * 100) / 100));
}

function readSavedBasisPct(): number {
  try {
    const raw = window.localStorage?.getItem(RATIO_STORAGE_KEY);
    if (!raw) return DEFAULT_COCO_THIRD_PANE_PCT;
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed)) return DEFAULT_COCO_THIRD_PANE_PCT;
    return clampPct(parsed);
  } catch {
    return DEFAULT_COCO_THIRD_PANE_PCT;
  }
}

function saveBasisPct(pct: number): void {
  try {
    window.localStorage?.setItem(RATIO_STORAGE_KEY, pct.toFixed(2));
  } catch {
  }
}

function readSavedCollapsed(): boolean {
  try {
    return window.localStorage?.getItem(COLLAPSED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function saveCollapsed(collapsed: boolean): void {
  try {
    window.localStorage?.setItem(COLLAPSED_STORAGE_KEY, collapsed ? "1" : "0");
  } catch {
  }
}

export class CocoThirdPaneHost {
  private basisPct = readSavedBasisPct();
  private collapsed = readSavedCollapsed();
  private enabled = false;
  private attached = false;
  private content: HTMLElement | null = null;
  private dragging = false;
  private activePointerId: number | null = null;
  private savedSlotLabel: string | null = null;
  private savedHandleLabel: string | null = null;
  private savedHandleTitle = "";

  constructor(
    private readonly shellView: AppShellView,
    private readonly callbacks: {
      onCollapsedChange?: (collapsed: boolean) => void;
    } = {},
  ) {}

  isCollapsed(): boolean {
    return this.collapsed;
  }

  getBasisPct(): number {
    return this.basisPct;
  }

  isAttached(): boolean {
    return this.attached;
  }

  attach(content: HTMLElement): void {
    this.content = content;
    const handle = this.shellView.thirdPaneResizeHandle;
    const slot = this.shellView.thirdPaneSlot;

    if (!this.attached) {
      this.savedSlotLabel = slot.getAttribute("aria-label");
      this.savedHandleLabel = handle.getAttribute("aria-label");
      this.savedHandleTitle = handle.title;
      handle.addEventListener("pointerdown", this.handlePointerDown);
      handle.addEventListener("dblclick", this.handleDblClick);
      handle.addEventListener("keydown", this.handleKeyDown);
      this.attached = true;
    }

    slot.setAttribute("aria-label", t("CoCo chat"));
    handle.setAttribute("aria-label", t("Resize CoCo chat"));
    handle.title = t("Drag to resize · Double-click to reset");
    handle.setAttribute("aria-valuemin", String(MIN_BASIS_PCT));
    handle.setAttribute("aria-valuemax", String(MAX_BASIS_PCT));

    if (slot.firstElementChild !== content) {
      slot.replaceChildren(content);
    }
    this.shellView.setThirdPaneBasisPct(this.basisPct);
    this.syncOpen(true);
    this.callbacks.onCollapsedChange?.(this.collapsed);
  }

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    if (!enabled) this.finishDrag();
    if (this.attached) this.syncOpen(true);
  }

  setCollapsed(collapsed: boolean, options?: { immediate?: boolean }): void {
    const changed = this.collapsed !== collapsed;
    this.collapsed = collapsed;
    saveCollapsed(collapsed);
    if (collapsed) this.finishDrag();
    if (this.attached) this.syncOpen(Boolean(options?.immediate));
    if (changed) this.callbacks.onCollapsedChange?.(collapsed);
  }

  detach(): void {
    if (!this.attached) return;
    this.attached = false;
    this.finishDrag();

    const handle = this.shellView.thirdPaneResizeHandle;
    const slot = this.shellView.thirdPaneSlot;
    handle.removeEventListener("pointerdown", this.handlePointerDown);
    handle.removeEventListener("dblclick", this.handleDblClick);
    handle.removeEventListener("keydown", this.handleKeyDown);

    if (this.savedSlotLabel !== null) slot.setAttribute("aria-label", this.savedSlotLabel);
    else slot.removeAttribute("aria-label");
    if (this.savedHandleLabel !== null) handle.setAttribute("aria-label", this.savedHandleLabel);
    else handle.removeAttribute("aria-label");
    handle.title = this.savedHandleTitle;

    const ownsSlot = Boolean(this.content && slot.contains(this.content));
    this.content = null;
    if (ownsSlot) {
      this.shellView.setThirdPaneOpen(false, { immediate: true });
      slot.replaceChildren();
    }
  }

  private syncOpen(immediate: boolean): void {
    const open = this.attached && this.enabled && !this.collapsed;
    this.shellView.setThirdPaneOpen(open, immediate ? { immediate: true } : undefined);
  }

  private applyBasisPct(next: number): void {
    this.basisPct = clampPct(next);
    this.shellView.setThirdPaneBasisPct(this.basisPct);
    saveBasisPct(this.basisPct);
  }

  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (!this.attached || !this.enabled || this.collapsed || event.button !== 0) return;
    event.preventDefault();
    this.dragging = true;
    this.activePointerId = event.pointerId;
    this.shellView.setThirdPaneResizeDragging(true);
    try {
      this.shellView.thirdPaneResizeHandle.setPointerCapture?.(event.pointerId);
    } catch {
    }
    window.addEventListener("pointermove", this.handlePointerMove);
    window.addEventListener("pointerup", this.handlePointerUp);
    window.addEventListener("pointercancel", this.handlePointerUp);
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (!this.dragging || !this.attached) return;
    const rowRect = this.shellView.workspaceRow.getBoundingClientRect();
    if (rowRect.width <= 0) return;
    const rawPx = rowRect.right - event.clientX;
    if (rawPx < COLLAPSE_THRESHOLD_PX) {
      this.setCollapsed(true);
      return;
    }
    const usable = Math.max(1, rowRect.width - PANE_GAP_PX);
    this.applyBasisPct((rawPx / usable) * 100);
  };

  private readonly handlePointerUp = (): void => {
    this.finishDrag();
  };

  private finishDrag(): void {
    if (!this.dragging) return;
    this.dragging = false;
    const pointerId = this.activePointerId;
    this.activePointerId = null;
    if (pointerId !== null) {
      try {
        this.shellView.thirdPaneResizeHandle.releasePointerCapture?.(pointerId);
      } catch {
      }
    }
    window.removeEventListener("pointermove", this.handlePointerMove);
    window.removeEventListener("pointerup", this.handlePointerUp);
    window.removeEventListener("pointercancel", this.handlePointerUp);
    this.shellView.setThirdPaneResizeDragging(false);
  }

  private readonly handleDblClick = (): void => {
    if (!this.attached || !this.enabled || this.collapsed) return;
    this.applyBasisPct(DEFAULT_COCO_THIRD_PANE_PCT);
  };

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (!this.attached || !this.enabled || this.collapsed) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      this.applyBasisPct(this.basisPct + 2);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      this.applyBasisPct(this.basisPct - 2);
    } else if (event.key === "Home") {
      event.preventDefault();
      this.applyBasisPct(MAX_BASIS_PCT);
    } else if (event.key === "End") {
      event.preventDefault();
      this.applyBasisPct(MIN_BASIS_PCT);
    } else if (event.key === "Escape") {
      event.preventDefault();
      this.setCollapsed(true);
    }
  };
}
