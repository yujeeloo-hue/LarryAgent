
const STORAGE_KEY = "jellybot.sidebarWidth";
const DEFAULT_WIDTH = 305;
const MIN_WIDTH = 200;
const MAX_WIDTH = 480;
const RAIL_WIDTH = 64;
const COLLAPSE_THRESHOLD = 168;

function clampWidth(px: number): number {
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(px)));
}

function railState(target: number): { collapsed: boolean; width: number } {
  return target < COLLAPSE_THRESHOLD
    ? { collapsed: true, width: RAIL_WIDTH }
    : { collapsed: false, width: clampWidth(target) };
}

function readStoredWidth(): number {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_WIDTH;
    const n = Number(raw);
    if (!Number.isFinite(n)) return DEFAULT_WIDTH;
    return Math.min(MAX_WIDTH, Math.max(RAIL_WIDTH, Math.round(n)));
  } catch {
    return DEFAULT_WIDTH;
  }
}

function writeStoredWidth(px: number): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(Math.round(px)));
  } catch {
  }
}

export type SidebarResizeHost = {
  root: HTMLElement;
  resizeHandle: HTMLElement;
  setSidebarWidth(px: number): void;
  setSidebarCollapsed(collapsed: boolean): void;
  setResizeDragging(dragging: boolean): void;
};

export class SidebarResizeController {
  private target = DEFAULT_WIDTH;
  private dragging = false;
  private startX = 0;
  private startTarget = 0;
  private readonly onPointerMove: (event: PointerEvent) => void;
  private readonly onPointerUp: (event: PointerEvent) => void;

  constructor(private readonly view: SidebarResizeHost) {
    this.onPointerMove = (event) => this.handlePointerMove(event);
    this.onPointerUp = (event) => this.handlePointerUp(event);
  }

  mount(): void {
    this.applyTarget(readStoredWidth(), false);
    this.view.resizeHandle.setAttribute("aria-valuemin", String(RAIL_WIDTH));
    this.view.resizeHandle.setAttribute("aria-valuemax", String(MAX_WIDTH));

    this.view.resizeHandle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      this.dragging = true;
      this.startX = event.clientX;
      this.startTarget = this.target;
      this.view.setResizeDragging(true);
      this.view.resizeHandle.setPointerCapture(event.pointerId);
      window.addEventListener("pointermove", this.onPointerMove);
      window.addEventListener("pointerup", this.onPointerUp);
      window.addEventListener("pointercancel", this.onPointerUp);
    });

    this.view.resizeHandle.addEventListener("keydown", (event) => {
      const step = event.shiftKey ? 24 : 8;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        this.applyTarget(this.target - step, true);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        this.applyTarget(this.target + step, true);
      } else if (event.key === "Home") {
        event.preventDefault();
        this.applyTarget(RAIL_WIDTH, true);
      } else if (event.key === "End") {
        event.preventDefault();
        this.applyTarget(MAX_WIDTH, true);
      } else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        this.applyTarget(DEFAULT_WIDTH, true);
      }
    });

    this.view.resizeHandle.addEventListener("dblclick", () => {
      this.applyTarget(DEFAULT_WIDTH, true);
    });
  }

  destroy(): void {
    this.teardownDrag();
  }

  private handlePointerMove(event: PointerEvent): void {
    if (!this.dragging) return;
    const next = this.startTarget + (event.clientX - this.startX);
    this.applyTarget(next, false);
  }

  private handlePointerUp(event: PointerEvent): void {
    if (!this.dragging) return;
    try {
      this.view.resizeHandle.releasePointerCapture(event.pointerId);
    } catch {
    }
    this.teardownDrag();
    this.applyTarget(this.target, true);
  }

  private teardownDrag(): void {
    if (!this.dragging) return;
    this.dragging = false;
    this.view.setResizeDragging(false);
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerUp);
  }

  private applyTarget(px: number, persist: boolean): void {
    this.target = Math.min(MAX_WIDTH, Math.max(RAIL_WIDTH, Math.round(px)));
    const { collapsed, width } = railState(this.target);
    this.view.setSidebarCollapsed(collapsed);
    this.view.setSidebarWidth(width);
    if (persist) writeStoredWidth(width);
  }
}
