export type EditorStatusSnapshot = {
  running: boolean;
  progressText: string;
};

export type EditorStatusMode =
  | { kind: "hidden" }
  | { kind: "status"; text: string };

export function computeEditorStatusMode(
  snapshot: EditorStatusSnapshot,
): EditorStatusMode {
  if (!snapshot.running) return { kind: "hidden" };
  const text = snapshot.progressText.trim();
  if (!text) return { kind: "hidden" };
  return { kind: "status", text };
}

export function sameEditorStatusSnapshot(
  a: EditorStatusSnapshot | null,
  b: EditorStatusSnapshot,
): boolean {
  if (!a) return false;
  return a.running === b.running && a.progressText === b.progressText;
}

const DONE_FADE_LABEL = "Done";
const DONE_FADE_DWELL_MS = 3000;
const DONE_FADE_ANIMATION = "devmode-ctxpill-leave";
const NOTICE_DEFAULT_MS = 3200;

export const MORPH_STAGGER_BUDGET_MS = 160;

export function morphStaggerStep(charCount: number): number {
  if (charCount <= 1) return 14;
  return Math.min(14, MORPH_STAGGER_BUDGET_MS / (charCount - 1));
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" &&
    typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

function toPx(value: string): number {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

type StatusPillElements = {
  root: HTMLElement;
  spin: HTMLElement;
  check: HTMLElement;
  text: HTMLElement;
};

export class EditorStatusPillController {
  private els: StatusPillElements | null = null;
  private mode: EditorStatusMode = { kind: "hidden" };
  private gate = true;
  private running = false;
  private doneActive = false;
  private doneTimer: ReturnType<typeof setTimeout> | null = null;
  private notice: { text: string; spinner: boolean } | null = null;
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSnapshot: EditorStatusSnapshot | null = null;

  mount(parent: HTMLElement): void {
    if (this.els) return;
    const root = document.createElement("div");
    root.className = "devmode-ctxpill";
    root.hidden = true;

    const spin = document.createElement("span");
    spin.className = "ctxpill-spin";
    spin.setAttribute("aria-hidden", "true");

    const check = document.createElement("span");
    check.className = "ctxpill-check";
    check.setAttribute("aria-hidden", "true");
    check.innerHTML =
      '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';

    const text = document.createElement("span");
    text.className = "ctxpill-text";

    root.append(spin, check, text);
    root.addEventListener("animationend", (event) => {
      const name = (event as AnimationEvent).animationName;
      if (name !== DONE_FADE_ANIMATION || !this.doneActive) return;
      this.doneActive = false;
      root.classList.remove("is-leaving");
      this.mode = { kind: "hidden" };
      this.render();
    });

    parent.append(root);
    this.els = { root, spin, check, text };
    this.render();
  }

  destroy(): void {
    this.cancelNotice();
    this.cancelDoneFade();
    this.els?.root.remove();
    this.els = null;
  }

  setGate(visible: boolean): void {
    if (this.gate === visible) return;
    this.gate = visible;
    if (!visible) this.cancelDoneFade();
    this.render();
  }

  reset(): void {
    this.cancelNotice();
    this.cancelDoneFade();
    this.lastSnapshot = null;
    this.mode = { kind: "hidden" };
    this.running = false;
    this.render();
  }

  showNotice(
    text: string,
    durationMs = NOTICE_DEFAULT_MS,
    options?: { spinner?: boolean },
  ): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    this.cancelNotice();
    this.cancelDoneFade();
    this.notice = { text: trimmed, spinner: options?.spinner === true };
    this.noticeTimer = setTimeout(
      () => this.endNotice(),
      Math.max(600, durationMs),
    );
    this.render();
  }

  private endNotice(): void {
    this.noticeTimer = null;
    if (!this.notice) return;
    this.notice = null;
    const snapshot = this.lastSnapshot;
    if (snapshot) {
      const wasRunning = this.running;
      this.mode = computeEditorStatusMode(snapshot);
      if (snapshot.running) {
        this.running = true;
        this.cancelDoneFade();
      } else {
        this.running = false;
        if (wasRunning && this.mode.kind === "hidden") {
          this.enterDoneFade();
        }
      }
    } else {
      this.mode = { kind: "hidden" };
    }
    this.render();
  }

  private cancelNotice(): void {
    if (this.noticeTimer != null) {
      clearTimeout(this.noticeTimer);
      this.noticeTimer = null;
    }
    this.notice = null;
  }

  update(snapshot: EditorStatusSnapshot): void {
    this.lastSnapshot = snapshot;
    if (this.notice) return;
    if (this.doneActive && !snapshot.running) return;
    const wasRunning = this.running;
    const prevMode = this.mode;
    this.mode = computeEditorStatusMode(snapshot);
    if (snapshot.running) {
      this.running = true;
      this.cancelDoneFade();
    } else {
      this.running = false;
      if (
        wasRunning &&
        prevMode.kind === "status" &&
        this.mode.kind === "hidden"
      ) {
        this.enterDoneFade();
      }
    }
    this.render();
  }

  private enterDoneFade(): void {
    this.cancelDoneFade();
    this.doneActive = true;
    this.mode = { kind: "status", text: DONE_FADE_LABEL };
    this.doneTimer = setTimeout(() => this.startLeaveFade(), DONE_FADE_DWELL_MS);
  }

  private startLeaveFade(): void {
    this.doneTimer = null;
    if (!this.doneActive || !this.els) return;
    if (prefersReducedMotion()) {
      this.doneActive = false;
      this.mode = { kind: "hidden" };
      this.render();
      return;
    }
    this.els.root.classList.add("is-leaving");
  }

  private cancelDoneFade(): void {
    if (this.doneTimer != null) {
      clearTimeout(this.doneTimer);
      this.doneTimer = null;
    }
    if (!this.doneActive) return;
    this.doneActive = false;
    this.els?.root.classList.remove("is-leaving");
  }

  private render(): void {
    const els = this.els;
    if (!els) return;
    if (this.notice) {
      this.renderNotice();
      return;
    }
    const mode = this.mode;
    const visible = mode.kind !== "hidden" && this.gate;

    els.root.hidden = !visible;
    els.root.classList.remove("is-notice");
    els.root.classList.toggle("is-status", mode.kind === "status");
    els.root.classList.toggle("is-running", this.running);
    els.root.classList.toggle("is-done", this.doneActive);

    if (!visible || mode.kind !== "status") return;

    this.renderPillText(mode.text);
    els.root.title = mode.text;
    this.syncWidth();
  }

  private renderNotice(): void {
    const els = this.els!;
    const notice = this.notice!;
    els.root.hidden = !this.gate;
    els.root.classList.toggle("is-notice", true);
    els.root.classList.toggle("is-status", true);
    els.root.classList.toggle("is-running", notice.spinner);
    els.root.classList.toggle("is-done", false);
    this.renderPillText(notice.text);
    els.root.title = notice.text;
    this.syncWidth();
  }

  private renderPillText(text: string): void {
    const els = this.els;
    if (!els) return;
    if (els.text.dataset.morphText === text) return;
    els.text.dataset.morphText = text;
    if (
      typeof window.requestAnimationFrame !== "function" ||
      typeof window.matchMedia !== "function" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      els.text.replaceChildren(document.createTextNode(text));
      return;
    }
    els.text.classList.remove("is-morph-in");
    const chars = [...text];
    const step = morphStaggerStep(chars.length);
    els.text.replaceChildren(
      ...chars.map((ch, i) => {
        const span = document.createElement("span");
        span.className =
          ch === " " ? "ctxpill-char ctxpill-char-space" : "ctxpill-char";
        span.textContent = ch;
        span.style.transitionDelay = `${(i * step).toFixed(1)}ms`;
        return span;
      }),
    );
    void els.text.offsetWidth;
    els.text.classList.add("is-morph-in");
  }

  private syncWidth(): void {
    const root = this.els?.root;
    if (!root || root.hidden) return;
    const next = this.measureNaturalWidth();
    if (!next) return;
    root.style.width = `${next}px`;
  }

  private measureNaturalWidth(): number {
    const els = this.els;
    if (!els) return 0;
    if (typeof window.getComputedStyle !== "function") return 0;
    const kids = [els.spin, els.check, els.text];
    const rootStyles = window.getComputedStyle(els.root);
    const prevFlex = els.text.style.flex;
    const prevTextWidth = els.text.style.width;
    els.text.style.flex = "0 0 auto";
    els.text.style.width = "max-content";
    let kidsWidth = 0;
    let visible = 0;
    for (const kid of kids) {
      if (window.getComputedStyle(kid).display === "none") continue;
      const kidStyle = window.getComputedStyle(kid);
      kidsWidth +=
        kid.getBoundingClientRect().width +
        toPx(kidStyle.marginLeft) +
        toPx(kidStyle.marginRight);
      visible++;
    }
    els.text.style.flex = prevFlex;
    els.text.style.width = prevTextWidth;
    const gap = toPx(rootStyles.columnGap);
    const chrome =
      toPx(rootStyles.borderLeftWidth) +
      toPx(rootStyles.borderRightWidth) +
      toPx(rootStyles.paddingLeft) +
      toPx(rootStyles.paddingRight) +
      gap * Math.max(0, visible - 1);
    return Math.ceil(kidsWidth + chrome) + 1;
  }
}
