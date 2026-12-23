import type { OverlayChannel, OverlayChannelHandlers } from "../../tools/computerUse/cursorOverlay.js";
import type { Point, Rect } from "../../tools/computerUse/types.js";
import { cursorWindowOrigin, stepCursor } from "./cursorMotion.js";
import cursorPortal from "./cursorPortal.json";
import {
  systemClock,
  type CursorWindowView,
  type OverlayClock,
  type OverlayScreen,
  type OverlayViews,
  type SpotWindowView,
  type StatusKind,
  type StatusSize,
  type StatusWindowView,
  type TipsPageMessage,
  type TipsWindowView,
} from "./overlayTypes.js";
import { spotFrame, tipClamp, tipCorner, tipOrigin } from "./tipLayout.js";
import { STATUS_SHADOW_MARGIN, statusFrame } from "./statusLayout.js";

export const CURSOR_TICK_MS = 16;
export const CURSOR_FADE_OUT_MS = 180;
export const CURSOR_IDLE_HIDE_MS = cursorPortal.idleMs;
export const CURSOR_SLEEP_MS = cursorPortal.sleep.durationMs;

type CursorVisibility = "hidden" | "visible" | "fading" | "sleeping" | "asleep";
type PendingWake = { click: Point | null; end: boolean; readyIds: number[] };

const DARK_ACCENT = "#00e5ff";
const LIGHT_ACCENT = "#006bd6";
const DANGER_DARK = "#e5534b";
const DANGER_LIGHT = "#c93636";

function num(args: Record<string, unknown>, key: string): number | null {
  const value = args[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function pointArg(args: Record<string, unknown>): Point | null {
  const x = num(args, "x");
  const y = num(args, "y");
  return x === null || y === null ? null : { x, y };
}

function rectArg(value: unknown): Rect | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const x = num(record, "x");
  const y = num(record, "y");
  const width = num(record, "width");
  const height = num(record, "height");
  if (x === null || y === null || width === null || height === null || width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

function hexColor(value: unknown): string | null {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value) ? value.toLowerCase() : null;
}

class TipsController {
  private view: TipsWindowView | null = null;
  private spot: SpotWindowView | null = null;
  private tipId: string | null = null;
  private anchor: Rect | null = null;
  private corner = false;
  private danger = false;
  private spotlight = true;
  private mode = "";
  private cardOrigin: Point | null = null;
  private shown = false;
  private dark = true;
  private accent = DARK_ACCENT;
  private themeArgs: Record<string, unknown> | null = null;

  constructor(
    private readonly views: OverlayViews,
    private readonly screen: OverlayScreen,
    private readonly emit: OverlayChannelHandlers["onEvent"],
  ) {}

  handle(cmd: string, args: Record<string, unknown>): void {
    switch (cmd) {
      case "tip.show": {
        if (typeof args.id !== "string") return;
        const view = this.ensureView();
        this.tipId = args.id;
        const anchor = rectArg(args.anchor);
        this.anchor = anchor ? this.screen.toDipRect(anchor) : null;
        this.corner = args.place === "corner";
        this.danger = args.danger === true;
        this.spotlight = args.spotlight !== false;
        this.mode = "";
        this.cardOrigin = null;
        view.call("show", args);
        this.updateSpot(false);
        return;
      }
      case "tip.settle":
        if (args.id !== this.tipId || !this.view) return;
        this.view.call("settle", args);
        this.hideSpot();
        return;
      case "tip.hide":
        if (this.tipId === null || !this.view) return;
        if (typeof args.id === "string" && args.id !== this.tipId) return;
        this.view.call("hide", args);
        this.hideSpot();
        return;
      default:
        return;
    }
  }

  theme(args: Record<string, unknown>): void {
    this.themeArgs = args;
    this.dark = args.dark !== false;
    this.accent = hexColor(args.accent) ?? (this.dark ? DARK_ACCENT : LIGHT_ACCENT);
    this.view?.call("theme", args);
    if (this.tipId !== null) this.updateSpot(this.mode === "pill");
  }

  close(): void {
    this.view?.destroy();
    this.spot?.destroy();
    this.view = null;
    this.spot = null;
    this.tipId = null;
    this.shown = false;
  }

  private ensureView(): TipsWindowView {
    if (this.view) return this.view;
    const view = this.views.tips({
      onMessage: (message) => this.receive(message),
      onCrash: () => this.crashed(),
    });
    this.view = view;
    if (this.themeArgs) view.call("theme", this.themeArgs);
    return view;
  }

  private receive(message: TipsPageMessage): void {
    switch (message.type) {
      case "size":
        if (this.tipId === null) return;
        this.layout(message.w, message.h, message.pad, message.mode);
        return;
      case "answer":
        if (message.id !== this.tipId) return;
        this.emit({
          event: "tip.answer",
          id: message.id,
          action: message.action,
          ...(message.choice !== null ? { choice: message.choice } : {}),
        });
        return;
      case "hidden":
        if (message.id !== null && message.id !== this.tipId) return;
        this.view?.hide();
        this.hideSpot();
        this.shown = false;
        this.tipId = null;
        return;
      default:
        return;
    }
  }

  private crashed(): void {
    const id = this.tipId;
    this.tipId = null;
    this.shown = false;
    this.view?.hide();
    this.hideSpot();
    if (id) this.emit({ event: "tip.lost", id });
    if (this.themeArgs) this.view?.call("theme", this.themeArgs);
  }

  private visibleRect(): Rect {
    const anchor = this.anchor;
    return this.screen.workArea(anchor ? { x: anchor.x + anchor.width / 2, y: anchor.y + anchor.height / 2 } : null);
  }

  private layout(width: number, height: number, pad: number, next: string): void {
    const view = this.view;
    if (!view) return;
    const card = { width: Math.max(1, width - pad * 2), height: Math.max(1, height - pad * 2) };
    const visible = this.visibleRect();
    let origin: Point;
    if (this.cardOrigin && (next === this.mode || next === "done")) {
      origin = tipClamp(this.cardOrigin, card, visible);
    } else if (next === "pill") {
      origin = tipCorner(card, visible);
    } else {
      origin = this.corner ? tipCorner(card, visible) : tipOrigin(card, this.anchor, visible);
    }
    if (next !== this.mode && next !== "done" && this.tipId !== null && this.anchor) this.updateSpot(next === "pill");
    this.mode = next;
    this.cardOrigin = origin;
    view.setFrame({ x: origin.x - pad, y: origin.y - pad, width, height });
    if (!this.shown) {
      view.show();
      this.shown = true;
    }
  }

  private updateSpot(dim: boolean): void {
    if (!this.spotlight || !this.anchor) {
      this.hideSpot();
      return;
    }
    const spot = (this.spot ??= this.views.spot());
    spot.setFrame(spotFrame(this.anchor));
    const color = this.danger ? (this.dark ? DANGER_DARK : DANGER_LIGHT) : this.accent;
    spot.configure({ color, dim });
    spot.show();
    this.view?.raise();
  }

  private hideSpot(): void {
    this.spot?.hide();
  }
}

export class OverlayController implements OverlayChannel {
  private cursor: CursorWindowView | null = null;
  private visibility: CursorVisibility = "hidden";
  private paused = false;
  private target: Point | null = null;
  private current: Point | null = null;
  private placed: Point | null = null;
  private lastTickAt = 0;
  private ticker: unknown = null;
  private idleTimer: unknown = null;
  private dismissTimer: unknown = null;
  private pendingWake: PendingWake | null = null;
  private themeArgs: Record<string, unknown> | null = null;
  private statusView: StatusWindowView | null = null;
  private statusText: string | null = null;
  private statusKind: StatusKind = "spin";
  private statusWidth = 0;
  private statusTargetWidth = 0;
  private statusHeight = 30;
  private statusMargin = STATUS_SHADOW_MARGIN;
  private statusShown = false;
  private statusGeneration = 0;
  private statusAccent = DARK_ACCENT;
  private closed = false;
  private readonly tips: TipsController;
  private readonly emit: OverlayChannelHandlers["onEvent"];

  constructor(
    handlers: OverlayChannelHandlers,
    private readonly views: OverlayViews,
    private readonly screen: OverlayScreen,
    private readonly clock: OverlayClock = systemClock,
  ) {
    this.emit = handlers.onEvent;
    this.tips = new TipsController(views, screen, handlers.onEvent);
  }

  send(cmd: string, args: Record<string, unknown> = {}): void {
    if (this.closed) return;
    switch (cmd) {
      case "begin":
        this.begin();
        this.scheduleIdle();
        return;
      case "prepare": {
        const point = pointArg(args);
        const id = num(args, "id");
        if (!point || id === null || !Number.isSafeInteger(id)) return;
        if (this.visibility === "visible") {
          this.begin();
          this.scheduleIdle();
        } else {
          this.moveTo(point);
        }
        if (this.pendingWake) this.pendingWake.readyIds.push(id);
        else this.emit({ event: "cursor.ready", id });
        return;
      }
      case "move": {
        const point = pointArg(args);
        if (point) this.moveTo(point);
        return;
      }
      case "click": {
        const point = pointArg(args);
        if (point) {
          this.moveTo(point);
          if (this.pendingWake) {
            this.pendingWake.click = this.target;
            return;
          }
          this.current = this.target;
          this.placeCursor();
        }
        if (!this.pendingWake) this.cursor?.call("ripple");
        return;
      }
      case "theme":
        this.themeArgs = args;
        this.cursor?.call("theme", args);
        this.tips.theme(args);
        this.statusAccent = args.dark !== false ? (hexColor(args.accent) ?? DARK_ACCENT) : DARK_ACCENT;
        this.statusView?.theme({ accent: this.statusAccent });
        return;
      case "pause":
        this.paused = true;
        this.clearIdleTimer();
        this.cursor?.call("pause", true);
        this.statusView?.dim(true);
        if (this.current) this.begin();
        return;
      case "resume":
        if (!this.paused) return;
        this.paused = false;
        this.cursor?.call("pause", false);
        this.statusView?.dim(false);
        this.scheduleIdle();
        return;
      case "status": {
        const text = typeof args.text === "string" ? args.text.trim() : "";
        const kind: StatusKind = args.kind === "wait" || args.kind === "done" ? args.kind : "spin";
        if (!text) {
          this.hideStatus(true);
          return;
        }
        this.statusText = text;
        this.statusKind = kind;
        void this.updateStatus();
        return;
      }
      case "tip.show":
      case "tip.settle":
      case "tip.hide":
        this.tips.handle(cmd, args);
        return;
      case "end":
        if (this.paused) {
          this.paused = false;
          this.cursor?.call("pause", false);
        }
        this.statusView?.dim(false);
        this.hideStatus(true);
        this.dismiss("fading");
        return;
      case "quit":
        this.close();
        return;
      default:
        return;
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.pendingWake = null;
    this.stopTicker();
    this.clearIdleTimer();
    this.clearDismissTimer();
    this.hideStatus(true);
    this.statusView?.destroy();
    this.statusView = null;
    this.cursor?.destroy();
    this.cursor = null;
    this.tips.close();
  }

  private ensureCursor(): CursorWindowView {
    if (this.cursor) return this.cursor;
    const cursor = this.views.cursor();
    this.cursor = cursor;
    if (this.themeArgs) cursor.call("theme", this.themeArgs);
    if (this.paused) cursor.call("pause", true);
    return cursor;
  }

  private ensureStatus(): StatusWindowView {
    if (this.statusView) return this.statusView;
    const view = this.views.status();
    view.theme({ accent: this.statusAccent });
    view.dim(this.paused);
    this.statusView = view;
    return view;
  }

  private async updateStatus(): Promise<void> {
    const text = this.statusText;
    if (!text) return;
    const view = this.ensureStatus();
    const generation = ++this.statusGeneration;
    const size: StatusSize | null = await view.update(text, this.statusKind);
    if (generation !== this.statusGeneration || !size || size.w <= 0) return;
    this.statusTargetWidth = size.w;
    this.statusHeight = size.h > 0 ? size.h : 30;
    this.statusMargin = size.pad > 0 ? size.pad : STATUS_SHADOW_MARGIN;
    if (!this.statusShown) this.statusWidth = size.w;
    this.placeStatus();
    if (this.visibility === "visible") this.showStatus();
  }

  private showStatus(): void {
    if (this.statusShown || !this.statusText || !this.statusView || this.statusWidth <= 0) return;
    if (this.visibility !== "visible") return;
    this.statusShown = true;
    this.placeStatus();
    this.statusView.show();
  }

  private hideStatus(clear: boolean): void {
    if (clear) {
      this.statusText = null;
      this.statusGeneration++;
      this.statusWidth = 0;
      this.statusTargetWidth = 0;
    }
    if (!this.statusShown) return;
    this.statusShown = false;
    this.statusView?.hide();
  }

  private placeStatus(): void {
    if (!this.current || !this.statusView || !this.statusText || this.statusWidth <= 0) return;
    const frame = statusFrame(
      { width: this.statusWidth, height: this.statusHeight },
      this.current,
      this.screen.workArea(this.current),
    );
    const margin = this.statusMargin;
    this.statusView.setFrame({
      x: frame.x - margin,
      y: frame.y - margin,
      width: frame.width + margin * 2,
      height: frame.height + margin * 2,
    });
  }

  private animateStatus(dt: number): void {
    if (this.statusWidth === this.statusTargetWidth) return;
    if (Math.abs(this.statusWidth - this.statusTargetWidth) <= 0.25) {
      this.statusWidth = this.statusTargetWidth;
      return;
    }
    const k = 1 - Math.exp(-dt / 0.06);
    this.statusWidth += (this.statusTargetWidth - this.statusWidth) * k;
  }

  private begin(): void {
    if (this.pendingWake) this.pendingWake.end = false;
    if (this.visibility === "visible" || !this.current) return;
    const wake = this.visibility === "asleep" || this.visibility === "sleeping";
    this.visibility = "visible";
    this.clearDismissTimer();
    const cursor = this.ensureCursor();
    this.lastTickAt = this.clock.now();
    if (wake) {
      const pending: PendingWake = { click: null, end: false, readyIds: [] };
      this.pendingWake = pending;
      cursor.wake(() => this.finishWake(pending));
    } else {
      cursor.call("show");
    }
    this.placeCursor();
    cursor.show();
    this.startTicker();
    this.showStatus();
  }

  private moveTo(point: Point): void {
    const dip = this.screen.toDipPoint(point);
    if (!this.current || this.visibility === "asleep") this.current = dip;
    this.target = dip;
    this.begin();
    this.scheduleIdle();
  }

  private finishWake(pending: PendingWake): void {
    if (this.pendingWake !== pending) return;
    this.pendingWake = null;
    if (pending.click) {
      this.current = pending.click;
      this.placeCursor();
      this.cursor?.call("ripple");
    }
    if (pending.end) this.dismiss("fading");
    for (const id of pending.readyIds) this.emit({ event: "cursor.ready", id });
  }

  private scheduleIdle(): void {
    this.clearIdleTimer();
    if (this.paused || this.visibility !== "visible" || !this.current) return;
    this.idleTimer = this.clock.setTimeout(() => {
      this.idleTimer = null;
      this.dismiss("sleeping");
    }, CURSOR_IDLE_HIDE_MS);
  }

  private dismiss(transition: "fading" | "sleeping"): void {
    if (this.visibility !== "visible") return;
    this.clearIdleTimer();
    this.hideStatus(transition === "fading");
    if (this.pendingWake && transition === "fading") {
      this.pendingWake.end = true;
      return;
    }
    this.pendingWake = null;
    this.visibility = transition;
    const sleeping = transition === "sleeping";
    this.cursor?.call(sleeping ? "sleep" : "hide");
    this.dismissTimer = this.clock.setTimeout(() => {
      this.dismissTimer = null;
      this.visibility = sleeping ? "asleep" : "hidden";
      this.stopTicker();
      this.cursor?.hide();
    }, (sleeping ? CURSOR_SLEEP_MS : CURSOR_FADE_OUT_MS) + 40);
  }

  private tick(): void {
    const now = this.clock.now();
    const dt = (now - this.lastTickAt) / 1000;
    this.lastTickAt = now;
    if (!this.pendingWake && this.current && this.target) {
      this.current = stepCursor(this.current, this.target, dt);
      this.placeCursor();
    }
    if (this.statusShown) {
      this.animateStatus(dt);
      this.placeStatus();
    }
  }

  private placeCursor(): void {
    if (!this.current || !this.cursor) return;
    const origin = cursorWindowOrigin(this.current);
    if (this.placed && this.placed.x === origin.x && this.placed.y === origin.y) return;
    this.placed = origin;
    this.cursor.place(origin);
  }

  private startTicker(): void {
    if (this.ticker !== null) return;
    this.ticker = this.clock.setInterval(() => this.tick(), CURSOR_TICK_MS);
  }

  private stopTicker(): void {
    if (this.ticker === null) return;
    this.clock.clearInterval(this.ticker);
    this.ticker = null;
  }

  private clearIdleTimer(): void {
    if (this.idleTimer === null) return;
    this.clock.clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private clearDismissTimer(): void {
    if (this.dismissTimer === null) return;
    this.clock.clearTimeout(this.dismissTimer);
    this.dismissTimer = null;
  }
}
