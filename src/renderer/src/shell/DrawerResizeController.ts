
const STORAGE_KEY = "jellybot.detailDrawerRatio";
const DEFAULT_RATIO = 0.5;
const MIN_RATIO = 0.18;
const MAX_RATIO = 0.75;

function clampRatio(ratio: number): number {
  return Math.min(MAX_RATIO, Math.max(MIN_RATIO, ratio));
}

function readStoredRatio(): number {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_RATIO;
    const n = Number(raw);
    if (!Number.isFinite(n)) return DEFAULT_RATIO;
    return clampRatio(n);
  } catch {
    return DEFAULT_RATIO;
  }
}

function writeStoredRatio(ratio: number): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(clampRatio(ratio)));
  } catch {
  }
}

export type DrawerResizeHost = {
  root: HTMLElement;
  mainColumn: HTMLElement;
  drawerSlot?: HTMLElement;
  drawerResizeHandle: HTMLElement;
  setDrawerHeightRatio(ratio: number): void;
  setDrawerHeightPx(px: number, ariaValueNowPct?: number): void;
  setDrawerResizeDragging(dragging: boolean): void;
};

export class DrawerResizeController {
  private ratio = DEFAULT_RATIO;
  private fixedPx: number | null = null;
  private fixedMinPx: number | null = null;
  private dragging = false;
  private startY = 0;
  private startRatio = 0;
  private startPx = 0;
  private fixedHeightChangeHandler: ((px: number) => void) | undefined;
  private readonly onPointerMove: (event: PointerEvent) => void;
  private readonly onPointerUp: (event: PointerEvent) => void;

  constructor(private readonly view: DrawerResizeHost) {
    this.onPointerMove = (event) => this.handlePointerMove(event);
    this.onPointerUp = (event) => this.handlePointerUp(event);
  }

  onFixedHeightChange(handler: (px: number) => void): void {
    this.fixedHeightChangeHandler = handler;
  }

  mount(): void {
    this.ratio = readStoredRatio();
    this.view.setDrawerHeightRatio(this.ratio);
    this.view.drawerResizeHandle.setAttribute(
      "aria-valuemin",
      String(Math.round(MIN_RATIO * 100)),
    );
    this.view.drawerResizeHandle.setAttribute(
      "aria-valuemax",
      String(Math.round(MAX_RATIO * 100)),
    );

    this.view.drawerResizeHandle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      if (this.view.drawerResizeHandle.hidden) return;
      event.preventDefault();
      this.dragging = true;
      this.startY = event.clientY;
      if (this.fixedPx !== null) {
        const rendered = this.view.drawerSlot?.getBoundingClientRect().height ?? 0;
        this.startPx = rendered > 1 ? rendered : this.getDrawerHeightPx();
      } else {
        this.startRatio = this.ratio;
      }
      this.view.setDrawerResizeDragging(true);
      this.view.drawerResizeHandle.setPointerCapture(event.pointerId);
      window.addEventListener("pointermove", this.onPointerMove);
      window.addEventListener("pointerup", this.onPointerUp);
      window.addEventListener("pointercancel", this.onPointerUp);
    });

    this.view.drawerResizeHandle.addEventListener("keydown", (event) => {
      const step = event.shiftKey ? 0.05 : 0.02;
      if (this.fixedPx !== null) {
        const stepPx = Math.max(10, Math.round(step * this.columnHeight()));
        if (event.key === "ArrowUp") {
          event.preventDefault();
          this.applyFixedPx(this.fixedPx + stepPx, true);
        } else if (event.key === "ArrowDown") {
          event.preventDefault();
          this.applyFixedPx(this.fixedPx - stepPx, true);
        } else if (event.key === "Home") {
          event.preventDefault();
          this.applyFixedPx(this.minFixedPx(), true);
        } else if (event.key === "End") {
          event.preventDefault();
          this.applyFixedPx(this.maxFixedPx(), true);
        } else if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          this.applyFixedPx(this.minFixedPx(), true);
        }
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        this.applyRatio(this.ratio + step, true);
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        this.applyRatio(this.ratio - step, true);
      } else if (event.key === "Home") {
        event.preventDefault();
        this.applyRatio(MIN_RATIO, true);
      } else if (event.key === "End") {
        event.preventDefault();
        this.applyRatio(MAX_RATIO, true);
      } else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        this.applyRatio(DEFAULT_RATIO, true);
      }
    });

    this.view.drawerResizeHandle.addEventListener("dblclick", () => {
      if (this.fixedPx !== null) {
        this.applyFixedPx(this.minFixedPx(), true);
      } else {
        this.applyRatio(DEFAULT_RATIO, true);
      }
    });
  }

  destroy(): void {
    this.teardownDrag();
  }

  private hasColumnLayout(): boolean {
    return this.view.mainColumn.getBoundingClientRect().height > 1;
  }

  private columnHeight(): number {
    return Math.max(1, this.view.mainColumn.getBoundingClientRect().height);
  }

  private maxFixedPx(): number {
    return Math.max(1, Math.round(MAX_RATIO * this.columnHeight()));
  }

  private minFixedPx(): number {
    const minBase =
      this.fixedMinPx ?? Math.round(MIN_RATIO * this.columnHeight());
    if (!this.hasColumnLayout()) return Math.max(0, minBase);
    return Math.min(minBase, this.maxFixedPx());
  }

  private clampFixedPx(px: number): number {
    const rounded = Math.round(px);
    const minPx = this.minFixedPx();
    if (!this.hasColumnLayout()) {
      return Math.max(minPx, rounded);
    }
    return Math.min(this.maxFixedPx(), Math.max(minPx, rounded));
  }

  private handlePointerMove(event: PointerEvent): void {
    if (!this.dragging) return;
    if (this.fixedPx !== null) {
      const deltaPx = this.startY - event.clientY;
      this.applyFixedPx(this.startPx + deltaPx, false);
      return;
    }
    const colH = this.columnHeight();
    const deltaRatio = (this.startY - event.clientY) / colH;
    this.applyRatio(this.startRatio + deltaRatio, false);
  }

  private handlePointerUp(event: PointerEvent): void {
    if (!this.dragging) return;
    try {
      this.view.drawerResizeHandle.releasePointerCapture(event.pointerId);
    } catch {
    }
    this.teardownDrag();
    if (this.fixedPx !== null) {
      this.fixedHeightChangeHandler?.(this.fixedPx);
    } else {
      writeStoredRatio(this.ratio);
    }
  }

  private teardownDrag(): void {
    if (!this.dragging) return;
    this.dragging = false;
    this.view.setDrawerResizeDragging(false);
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerUp);
  }

  private applyRatio(ratio: number, persist: boolean): void {
    this.ratio = clampRatio(ratio);
    this.view.setDrawerHeightRatio(this.ratio);
    if (persist) writeStoredRatio(this.ratio);
  }

  private applyFixedPx(px: number, notify: boolean): void {
    const next = this.clampFixedPx(px);
    this.fixedPx = next;
    const pct = this.hasColumnLayout()
      ? (next / this.columnHeight()) * 100
      : undefined;
    this.view.setDrawerHeightPx(next, pct);
    if (notify) this.fixedHeightChangeHandler?.(next);
  }

  setFixedHeightPx(px: number, minPx?: number): void {
    this.fixedMinPx = minPx !== undefined ? Math.round(minPx) : Math.round(px);
    this.applyFixedPx(px, false);
  }

  restoreRatioHeight(): void {
    this.fixedPx = null;
    this.fixedMinPx = null;
    this.view.setDrawerHeightRatio(this.ratio);
  }

  getDrawerHeightPx(): number {
    if (this.fixedPx !== null) {
      return this.hasColumnLayout()
        ? Math.min(this.fixedPx, this.maxFixedPx())
        : this.fixedPx;
    }
    return this.ratio * this.columnHeight();
  }

  toggleHeightPx(shortPx: number, tallPx: number): number {
    const current = this.getDrawerHeightPx();
    const targetPx =
      Math.abs(current - shortPx) < Math.abs(current - tallPx)
        ? tallPx
        : shortPx;
    this.setFixedHeightPx(targetPx, shortPx);
    return this.fixedPx ?? targetPx;
  }

  ensureHeightPx(px: number, minPx?: number): void {
    if (this.getDrawerHeightPx() < px) {
      this.setFixedHeightPx(px, minPx ?? this.fixedMinPx ?? undefined);
    }
  }
}
