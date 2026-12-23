export type CocoIconRole = "global" | "work" | "chat";
export const COCO_RESET_MS = 500;
const COCO_RESET_FALLBACK_BUFFER_MS = 80;
const COCO_SPIN_PERIOD_MS = 6000;
const COCO_MOTION_CYCLE_MS = 12800;
const ROLES: readonly CocoIconRole[] = ["global", "work", "chat"];

export function cocoIconAnimationTime(): number {
  const time = typeof document === "undefined" ? undefined : document.timeline?.currentTime;
  return typeof time === "number" ? time : performance.now();
}

type Frame = { transform: string; opacities: string[] };
type Reset = { startedAt: number; frame?: Frame; timer?: ReturnType<typeof setTimeout> };
type Phase = {
  running: boolean;
  elapsed: number;
  startedAt?: number;
  animation?: Animation;
  animationElement?: HTMLElement;
  offset: number;
  reset?: Reset;
};
type Icon = { element: HTMLElement; role: CocoIconRole; shape: SVGElement; layers: SVGElement[]; returning: Animation[] };

function isCocoIconRole(value: string | undefined): value is CocoIconRole {
  return value === "global" || value === "work" || value === "chat";
}

function isRendered(element: HTMLElement): boolean {
  if (!element.isConnected) return false;
  if (typeof element.getClientRects === "function") return element.getClientRects().length > 0;
  return true;
}

function isHomeTransform(transform: string): boolean {
  if (!transform || transform === "none") return true;
  if (/^rotate\(\s*0(?:deg|rad|grad|turn)?\s*\)$/i.test(transform)) return true;
  const match = transform.match(/^matrix\(\s*([^,]+),\s*([^,]+),\s*([^,]+),\s*([^,]+),/);
  if (!match) return false;
  const [a, b, c, d] = match.slice(1, 5).map(Number);
  return Math.abs(a! - 1) < 1e-3 && Math.abs(b!) < 1e-3 && Math.abs(c!) < 1e-3 && Math.abs(d! - 1) < 1e-3;
}

function isHomeOpacities(opacities: readonly string[]): boolean {
  if (opacities.length === 0) return true;
  const parsed = opacities.map((value) => (value.trim() === "" ? Number.NaN : Number(value)));
  if (parsed.every((value) => !Number.isFinite(value))) return true;
  const first = parsed[0];
  if (typeof first !== "number" || !Number.isFinite(first) || Math.abs(first - 1) >= 0.01) return false;
  for (let i = 1; i < parsed.length; i += 1) {
    const value = parsed[i]!;
    if (!Number.isFinite(value) || value >= 0.01) return false;
  }
  return true;
}

export class CocoIconMotionClock {
  private phases = new Map<CocoIconRole, Phase>();
  private icons = new Map<HTMLElement, Icon>();
  private returnAnimations = new WeakSet<Animation>();
  private visibilityBound = false;

  private phase(role: CocoIconRole): Phase {
    let phase = this.phases.get(role);
    if (!phase) { phase = { running: false, elapsed: 0, offset: 0 }; this.phases.set(role, phase); }
    return phase;
  }

  private ensureVisibilityListener(): void {
    if (this.visibilityBound) return;
    if (typeof document === "undefined" || typeof document.addEventListener !== "function") return;
    this.visibilityBound = true;
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") this.sync();
    });
  }

  private registerElement(element: HTMLElement, role: CocoIconRole): Icon | undefined {
    const existing = this.icons.get(element);
    if (existing) return existing;
    const shape = element.querySelector<SVGElement>(".coco-icon-shape");
    if (!shape) return undefined;
    const icon: Icon = {
      element,
      role,
      shape,
      layers: [...element.querySelectorAll<SVGElement>(".coco-icon-palette")],
      returning: [],
    };
    this.icons.set(element, icon);
    return icon;
  }

  private syncDomIcons(): Icon[] {
    if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return [];
    const discovered: Icon[] = [];
    for (const element of document.querySelectorAll<HTMLElement>(".coco-icon[data-coco-role]:not(.coco-icon--animated)")) {
      if (!element.isConnected || this.icons.has(element)) continue;
      const role = element.dataset?.cocoRole;
      if (!isCocoIconRole(role)) continue;
      const icon = this.registerElement(element, role);
      if (icon) discovered.push(icon);
    }
    return discovered;
  }

  track(element: HTMLElement, role: CocoIconRole, offset: number): void {
    this.ensureVisibilityListener();
    this.prune();
    const existing = this.icons.get(element);
    if (existing) this.clearReturning(existing);
    const shape = element.querySelector<SVGElement>(".coco-icon-shape");
    if (!shape) return;
    const icon: Icon = {
      element,
      role,
      shape,
      layers: [...element.querySelectorAll<SVGElement>(".coco-icon-palette")],
      returning: [],
    };
    this.icons.set(element, icon);
    const phase = this.phase(role);
    const animation = shape.getAnimations()[0];
    if (animation) {
      phase.animation = animation;
      phase.animationElement = element;
    } else {
      delete phase.animation;
      delete phase.animationElement;
    }
    phase.offset = offset;
    if (phase.reset) this.returnHome(icon, phase.reset);
    else if (!phase.running) { this.settle(icon); phase.elapsed = phase.offset = 0; }
  }

  sync(now = cocoIconAnimationTime()): void {
    this.ensureVisibilityListener();
    this.prune(now);
    const discovered = this.syncDomIcons();
    for (const role of ROLES) {
      const phase = this.phase(role);
      if (phase.reset) {
        if (now >= phase.reset.startedAt + COCO_RESET_MS) {
          this.finishReset(role, phase.reset);
        } else {
          for (const icon of this.icons.values()) {
            if (icon.role === role && icon.element.isConnected && icon.returning.length === 0) {
              this.returnHome(icon, phase.reset);
            }
          }
        }
      } else if (!phase.running) {
        this.reconcileIdleRole(role, phase, now);
      } else {
        for (const icon of discovered) {
          if (icon.role !== role) continue;
          const elapsed = this.elapsed(role, now);
          icon.element.style.setProperty("--coco-motion-delay", `${-(elapsed % COCO_MOTION_CYCLE_MS) / 1000}s`);
          icon.element.style.setProperty("--coco-spin-delay", `${-(elapsed % COCO_SPIN_PERIOD_MS) / 1000}s`);
          for (const anim of icon.element.getAnimations?.({ subtree: true }) ?? []) {
            if (!this.returnAnimations.has(anim)) anim.currentTime = 0;
          }
          const animation = icon.shape.getAnimations?.()[0];
          if (animation) {
            phase.animation = animation;
            phase.animationElement = icon.element;
            phase.offset = elapsed;
          }
        }
      }
    }
  }

  setRunning(flags: Record<CocoIconRole, boolean>, now = cocoIconAnimationTime()): void {
    this.ensureVisibilityListener();
    this.prune(now);
    this.syncDomIcons();
    for (const role of ROLES) {
      const phase = this.phase(role);
      if (flags[role] === phase.running) {
        if (!phase.running) this.reconcileIdleRole(role, phase, now);
        continue;
      }
      const elapsed = this.elapsed(role, now);
      phase.running = flags[role];
      if (phase.running) {
        if (!phase.reset) { phase.elapsed = elapsed; phase.startedAt = now; }
      } else {
        if (phase.reset) continue;
        phase.elapsed = elapsed;
        delete phase.startedAt;
        this.beginReset(role, phase, now);
      }
    }
  }

  elapsed(role: CocoIconRole, now = cocoIconAnimationTime()): number {
    const phase = this.phase(role);
    if (phase.reset) {
      if (now < phase.reset.startedAt + COCO_RESET_MS) return phase.elapsed;
      this.finishReset(role, phase.reset);
    }
    const time = phase.animation?.currentTime;
    if (typeof time === "number") return Math.max(0, phase.offset + time);
    return Math.max(0, phase.elapsed + (phase.startedAt === undefined ? 0 : now - phase.startedAt));
  }

  private armResetTimer(role: CocoIconRole, reset: Reset, now: number): void {
    if (reset.timer !== undefined) clearTimeout(reset.timer);
    if (typeof setTimeout !== "function") return;
    const remaining = Math.max(0, reset.startedAt + COCO_RESET_MS - now);
    const timer = setTimeout(() => this.finishReset(role, reset), remaining + COCO_RESET_FALLBACK_BUFFER_MS);
    (timer as { unref?: () => void }).unref?.();
    reset.timer = timer;
  }

  private beginReset(role: CocoIconRole, phase: Phase, now: number, targets?: readonly Icon[]): void {
    const reset: Reset = { startedAt: now };
    phase.reset = reset;
    this.armResetTimer(role, reset, now);
    const list = targets
      ? [...targets]
      : [...this.icons.values()].filter((icon) => icon.role === role && icon.element.isConnected);
    list.sort((a, b) => Number(isRendered(b.element)) - Number(isRendered(a.element)));
    for (const icon of list) this.returnHome(icon, reset, true);
  }

  private captureFrame(icon: Icon): Frame | undefined {
    if (typeof getComputedStyle !== "function") return undefined;
    const transform = getComputedStyle(icon.shape).transform;
    const opacities = icon.layers.map((layer) => getComputedStyle(layer).opacity);
    if (!transform && opacities.every((opacity) => !opacity)) return undefined;
    return {
      transform: transform || "rotate(0deg)",
      opacities: opacities.map((opacity, i) => opacity || (i === 0 ? "1" : "0")),
    };
  }

  private iconNeedsSettle(icon: Icon): boolean {
    if (icon.returning.length > 0) return true;
    if (icon.element.classList.contains?.("coco-icon--resetting")) return true;
    const spinDelay = icon.element.style.getPropertyValue?.("--coco-spin-delay");
    if (spinDelay && spinDelay !== "0s") return true;
    const motionDelay = icon.element.style.getPropertyValue?.("--coco-motion-delay");
    if (motionDelay && motionDelay !== "0s") return true;
    for (const animation of icon.element.getAnimations?.({ subtree: true }) ?? []) {
      if (this.returnAnimations.has(animation)) return true;
      if (typeof animation.currentTime === "number" && animation.currentTime !== 0) return true;
    }
    return false;
  }

  private reconcileIdleRole(role: CocoIconRole, phase: Phase, now: number): void {
    if (phase.reset) {
      if (now >= phase.reset.startedAt + COCO_RESET_MS) {
        this.finishReset(role, phase.reset);
      } else {
        for (const icon of this.icons.values()) {
          if (icon.role === role && icon.element.isConnected && icon.returning.length === 0) {
            this.returnHome(icon, phase.reset);
          }
        }
      }
      return;
    }
    const displaced: Icon[] = [];
    const stale: Icon[] = [];
    for (const icon of this.icons.values()) {
      if (icon.role !== role || !icon.element.isConnected) continue;
      if (isRendered(icon.element)) {
        const frame = this.captureFrame(icon);
        if (frame && (!isHomeTransform(frame.transform) || !isHomeOpacities(frame.opacities))) {
          displaced.push(icon);
          continue;
        }
      }
      if (this.iconNeedsSettle(icon)) stale.push(icon);
    }
    for (const icon of stale) this.settle(icon);
    if (displaced.length > 0) this.beginReset(role, phase, now, displaced);
  }

  private clearReturning(icon: Icon): void {
    for (const animation of icon.returning) animation.cancel();
    icon.returning = [];
  }

  private returnHome(icon: Icon, reset: Reset, preferOwnFrame = false): void {
    this.clearReturning(icon);
    const own = preferOwnFrame && isRendered(icon.element) ? this.captureFrame(icon) : undefined;
    if (own) reset.frame ??= own;
    else if (!reset.frame) {
      const captured = this.captureFrame(icon);
      if (captured) reset.frame = captured;
    }
    const frame: Frame = own ?? reset.frame ?? {
      transform: "rotate(0deg)",
      opacities: icon.layers.map((_, i) => (i === 0 ? "1" : "0")),
    };
    icon.element.classList.add("coco-icon--resetting");
    const timing: KeyframeAnimationOptions = { duration: COCO_RESET_MS, easing: "cubic-bezier(.22,.61,.36,1)", fill: "both" };
    const shape = icon.shape.animate([{ transform: frame.transform }, { transform: "rotate(0deg)" }], timing);
    icon.returning = [shape, ...icon.layers.map((layer, i) => layer.animate([
      { opacity: frame.opacities[i] ?? getComputedStyle(layer).opacity },
      { opacity: i === 0 ? "1" : "0" },
    ], timing))];
    for (const animation of icon.returning) {
      this.returnAnimations.add(animation);
      animation.startTime = reset.startedAt;
    }
    shape.onfinish = () => this.finishReset(icon.role, reset);
    shape.oncancel = () => {
      if (this.phase(icon.role).reset !== reset) return;
      if (!icon.returning.includes(shape)) return;
      if (!icon.element.isConnected) {
        this.settle(icon);
        this.icons.delete(icon.element);
      } else if (cocoIconAnimationTime() >= reset.startedAt + COCO_RESET_MS) {
        this.finishReset(icon.role, reset);
      }
    };
  }

  private settle(icon: Icon): void {
    icon.element.style.setProperty("--coco-motion-delay", "0s");
    icon.element.style.setProperty("--coco-spin-delay", "0s");
    const returning = new Set(icon.returning);
    const staleReturning: Animation[] = [];
    for (const animation of icon.element.getAnimations?.({ subtree: true }) ?? []) {
      if (returning.has(animation)) continue;
      if (this.returnAnimations.has(animation)) {
        staleReturning.push(animation);
        continue;
      }
      animation.currentTime = 0;
    }
    for (const animation of staleReturning) animation.cancel();
    this.clearReturning(icon);
    icon.element.classList.remove("coco-icon--resetting");
  }

  private finishReset(role: CocoIconRole, reset: Reset): void {
    const phase = this.phase(role);
    if (phase.reset !== reset) return;
    if (reset.timer !== undefined) {
      clearTimeout(reset.timer);
      delete reset.timer;
    }
    delete phase.reset;
    phase.elapsed = phase.offset = 0;
    delete phase.animation;
    delete phase.animationElement;
    if (phase.running) phase.startedAt = reset.startedAt + COCO_RESET_MS;
    else delete phase.startedAt;
    this.syncDomIcons();
    for (const [element, icon] of [...this.icons.entries()]) {
      if (icon.role !== role) continue;
      this.settle(icon);
      if (!element.isConnected) {
        this.icons.delete(element);
        continue;
      }
      const animation = icon.shape.getAnimations?.()[0];
      if (animation) {
        phase.animation = animation;
        phase.animationElement = element;
      }
    }
  }

  private prune(now = cocoIconAnimationTime()): void {
    for (const [element, icon] of [...this.icons.entries()]) {
      if (element.isConnected) continue;
      const phase = this.phases.get(icon.role);
      if (phase && phase.animationElement === element) {
        if (phase.running && !phase.reset) {
          const time = phase.animation?.currentTime;
          if (typeof time === "number") phase.elapsed = Math.max(0, phase.offset + time);
          phase.startedAt = now;
        }
        delete phase.animation;
        delete phase.animationElement;
      }
      this.settle(icon);
      this.icons.delete(element);
    }
  }
}

export const cocoIconMotionClock = new CocoIconMotionClock();
