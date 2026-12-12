import { CONVERSATION_SCROLL_INTENT } from "../../ui/ConversationAutoScroll.js";
import { t } from "../../../../i18n/t.js";
import { TURN_CLASS } from "./conversationSticky.js";

/** Dot slot height (and therefore the distance between two dot centres). */
export const PROMPT_RAIL_PITCH = 10;
/** Fisheye influence radius around the pointer, in px. */
export const PROMPT_RAIL_RADIUS = 26;
/** Maximum horizontal offset (left or right) of a fully focused dot, in px. */
export const PROMPT_RAIL_BULGE = 5;
/** Scale a fully focused dot grows to. */
export const PROMPT_RAIL_SCALE = 1.7;
/** Smallest scale the whole stack compresses to when prompts overflow. */
export const PROMPT_RAIL_MIN_SCALE = 0.42;
/** Distance kept above a jumped-to prompt, in px. */
export const PROMPT_RAIL_TOP_INSET = 24;
/** Reading line below the scroller top used to decide the active prompt. */
export const PROMPT_RAIL_ACTIVE_OFFSET = PROMPT_RAIL_TOP_INSET + 20;
/** Below this weight a dot is not "hot" (keeps a single highlighted dot). */
const HOT_THRESHOLD = 0.06;
/** Fraction of the remaining distance covered per frame while jumping. */
const JUMP_EASE = 0.22;
/** Hard stop for one jump, in ms. */
const JUMP_MAX_MS = 800;
/** How many post-jump landing corrections to attempt. */
const SETTLE_CHECKS = 4;
/** Real user input that cancels an in-flight jump. */
const USER_SCROLL_EVENTS = ["wheel", "touchmove", "pointerdown", "keydown"] as const;

function now(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function requestFrame(callback: () => void): number {
  return typeof requestAnimationFrame === "function"
    ? requestAnimationFrame(callback)
    : (setTimeout(callback, 16) as unknown as number);
}

function cancelFrame(id: number): void {
  if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(id);
  else clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
}

function prefersReducedMotion(): boolean {
  return typeof matchMedia === "function" &&
    matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Smoothstep falloff: 1 at the pointer, 0 at the radius edge. */
export function fisheyeWeight(
  distance: number,
  radius = PROMPT_RAIL_RADIUS,
): number {
  if (!Number.isFinite(distance) || radius <= 0) return 0;
  const raw = Math.max(0, 1 - Math.abs(distance) / radius);
  return raw * raw * (3 - 2 * raw);
}

/** Signed horizontal fisheye offset pulling a dot toward the pointer within the rail width. */
export function fisheyeOffsetX(
  deltaX: number,
  halfWidth: number,
  weight: number,
  maxBulge = PROMPT_RAIL_BULGE,
): number {
  if (![deltaX, halfWidth, weight, maxBulge].every(Number.isFinite)) return 0;
  if (halfWidth <= 0 || weight <= 0 || maxBulge <= 0) return 0;
  const ratio = Math.max(-1, Math.min(1, deltaX / halfWidth));
  return ratio * weight * maxBulge;
}

/** Index of the single dot closest to the pointer, or -1 when none is in range. */
export function hottestPromptIndex(
  weights: readonly number[],
  threshold = HOT_THRESHOLD,
): number {
  let index = -1;
  let best = threshold;
  for (let i = 0; i < weights.length; i += 1) {
    const weight = weights[i] ?? 0;
    if (weight > best) {
      best = weight;
      index = i;
    }
  }
  return index;
}

/** Uniform scale keeping the whole stack inside the available height. */
export function promptRailScale(
  natural: number,
  cap: number,
  min = PROMPT_RAIL_MIN_SCALE,
): number {
  if (!(natural > 0) || !(cap > 0) || natural <= cap) return 1;
  return Math.max(min, cap / natural);
}

/** Scroll offset that brings a prompt row `inset` px below the scroller top. */
export function promptJumpTop(
  rowTop: number,
  viewportTop: number,
  scrollTop: number,
  inset = PROMPT_RAIL_TOP_INSET,
): number {
  if (![rowTop, viewportTop, scrollTop].every((value) => Number.isFinite(value))) {
    return 0;
  }
  return Math.max(0, scrollTop + rowTop - viewportTop - inset);
}

/** Scroll distance from the bottom still treated as resting on the latest prompt. */
const BOTTOM_TOLERANCE_PX = 8;

export type PromptRailScrollState = {
  viewportTop: number;
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
  /** True while conversation auto-scroll is actively following the bottom. */
  following?: boolean;
};

/**
 * Index of the prompt currently being viewed, or -1 when there are no prompts.
 *
 * Picks the last prompt whose top has reached or passed the reading line just
 * below the scroller top. When the scroller is following the tail or resting at
 * the bottom (or fits without scrolling), highlights the latest prompt so short
 * trailing turns still show the current prompt.
 */
export function activePromptIndex(
  rowTops: readonly number[],
  state: PromptRailScrollState,
  offset = PROMPT_RAIL_ACTIVE_OFFSET,
): number {
  if (rowTops.length === 0) return -1;
  if (state.following) return rowTops.length - 1;
  const { viewportTop, scrollTop, clientHeight, scrollHeight } = state;
  if (![viewportTop, scrollTop, clientHeight, scrollHeight].every(Number.isFinite)) {
    return 0;
  }
  const hasLayout = clientHeight > 0 && scrollHeight > 0;
  if (hasLayout) {
    const canScroll = scrollHeight > clientHeight + 2;
    if (!canScroll || scrollTop + clientHeight >= scrollHeight - BOTTOM_TOLERANCE_PX) {
      return rowTops.length - 1;
    }
    if (scrollTop <= 1) return 0;
  }

  const line = viewportTop + offset;
  let active = 0;
  for (let i = 0; i < rowTops.length; i += 1) {
    const top = rowTops[i];
    if (top !== undefined && Number.isFinite(top) && top <= line) {
      active = i;
    }
  }
  return active;
}

export type PromptRailOptions = {
  rail: HTMLElement;
  scroller: HTMLElement;
  getRows(): HTMLElement[];
  textOf(row: HTMLElement): string | null;
  /** Return the turn shell containing `row`, including when that turn is parked. */
  shellOf?(row: HTMLElement): HTMLElement | null;
  /** Bring a virtualised (parked) prompt row back into the live DOM. */
  ensureLive?(row: HTMLElement): void;
  /** Whether auto-scroll is currently pinned to the bottom of the transcript. */
  isFollowing?(): boolean;
};

export type PromptRailBinding = {
  /** Rebuild one dot per prompt; call after the transcript changes. */
  render(): void;
  /** Recompute and highlight the dot for the prompt currently in view. */
  syncActive(): void;
  dispose(): void;
};

export function mountPromptRail(options: PromptRailOptions): PromptRailBinding {
  const { rail, scroller } = options;
  const doc = rail.ownerDocument;
  const items = doc.createElement("div");
  items.className = "conversation-prompt-rail-items";
  const tip = doc.createElement("div");
  tip.className = "conversation-prompt-rail-tip";
  tip.setAttribute("aria-hidden", "true");
  const tipIndex = doc.createElement("div");
  tipIndex.className = "conversation-prompt-rail-tip-index";
  const tipText = doc.createElement("div");
  tipText.className = "conversation-prompt-rail-tip-text";
  tip.append(tipIndex, tipText);
  rail.replaceChildren(items, tip);

  let rows: HTMLElement[] = [];
  let dots: HTMLButtonElement[] = [];
  let activeIndex = -1;
  let pinnedIndex: number | null = null;
  let pinnedScrollTop: number | null = null;
  let pointerActive = false;
  let disposed = false;

  const setActiveIndex = (next: number): void => {
    const clamped = next >= 0 && next < dots.length ? next : -1;
    if (clamped === activeIndex && (clamped < 0 || dots[clamped]?.classList.contains("is-active"))) {
      return;
    }
    if (activeIndex >= 0 && dots[activeIndex]) {
      dots[activeIndex]!.classList.remove("is-active");
      dots[activeIndex]!.removeAttribute("aria-current");
    }
    activeIndex = clamped;
    if (activeIndex >= 0 && dots[activeIndex]) {
      dots[activeIndex]!.classList.add("is-active");
      dots[activeIndex]!.setAttribute("aria-current", "true");
    }
  };

  const hideTip = (): void => {
    tip.classList.remove("is-on");
    tip.setAttribute("aria-hidden", "true");
  };

  const showTip = (index: number, dot: HTMLElement): void => {
    const row = rows[index];
    if (!row) return;
    const text = options.textOf(row) ?? "";
    tipIndex.textContent = t("Prompt {index}", { index: index + 1 });
    tipText.textContent = text.length > 140 ? `${text.slice(0, 140)}…` : text;
    const railBox = rail.getBoundingClientRect();
    const dotBox = dot.getBoundingClientRect();
    const center = dotBox.top - railBox.top + dotBox.height / 2;
    const height = tip.offsetHeight || 54;
    tip.style.top = `${Math.round(Math.max(0, center - height / 2))}px`;
    tip.classList.add("is-on");
    tip.setAttribute("aria-hidden", "false");
  };

  const resetFisheye = (): void => {
    pointerActive = false;
    for (const dot of dots) {
      dot.style.removeProperty("--tx");
      dot.style.removeProperty("--sx");
      dot.style.removeProperty("--sy");
      dot.classList.remove("is-hot");
    }
  };

  const applyPointer = (clientX: number, clientY: number): void => {
    if (disposed || dots.length === 0) return;
    pointerActive = true;
    const railBox = rail.getBoundingClientRect();
    const weights: number[] = [];
    for (const dot of dots) {
      const box = dot.getBoundingClientRect();
      const weight = fisheyeWeight(box.top + box.height / 2 - clientY);
      weights.push(weight);
      const centerX = box.width > 0 ? box.left + box.width / 2 : railBox.left + railBox.width / 2;
      const halfWidth = (railBox.width > 0 ? railBox.width : box.width) / 2;
      const offsetX = fisheyeOffsetX(clientX - centerX, halfWidth, weight);
      const formattedTx = (Math.round(offsetX * 100) / 100 || 0).toFixed(2);
      dot.style.setProperty("--tx", `${formattedTx}px`);
      const scale = (1 + (PROMPT_RAIL_SCALE - 1) * weight).toFixed(3);
      dot.style.setProperty("--sx", scale);
      dot.style.setProperty("--sy", scale);
    }
    const hot = hottestPromptIndex(weights);
    dots.forEach((dot, index) => dot.classList.toggle("is-hot", index === hot));
    if (hot < 0) hideTip();
  };

  const fit = (): void => {
    const cap = rail.clientHeight;
    const first = dots[0];
    if (!(cap > 0) || !first) {
      items.style.removeProperty("transform");
      return;
    }
    const natural = dots.length * (first.offsetHeight || PROMPT_RAIL_PITCH);
    const scale = promptRailScale(natural, cap);
    if (scale < 1) {
      items.style.transform = `scale(${scale.toFixed(3)})`;
    } else {
      items.style.removeProperty("transform");
    }
  };

  let jumpRow: HTMLElement | null = null;
  let jumpRowOffset = 0;
  let jumpStartedAt = 0;
  let frame: number | null = null;
  let settleFrame: number | null = null;
  let settleTimer: ReturnType<typeof setTimeout> | null = null;

  const shellOf = (row: HTMLElement): HTMLElement =>
    options.shellOf?.(row) ?? row.closest<HTMLElement>(`.${TURN_CLASS}`) ?? row;

  const measureRowTop = (row: HTMLElement): number => {
    const rect = row.getBoundingClientRect();
    if (rect.height > 0 || rect.width > 0) return rect.top;
    return shellOf(row).getBoundingClientRect().top;
  };

  /**
   * The turn shell always has layout, but its children do not while the turn is
   * parked: the virtualizer moves them into a fragment, so a prompt row measured
   * there reports a zero rect. Measure the shell every frame instead, plus the
   * row's offset inside it (sampled while the row is still live).
   */
  const promptRowOffset = (row: HTMLElement, shell: HTMLElement): number => {
    const offset = row.getBoundingClientRect().top - shell.getBoundingClientRect().top;
    const height = shell.getBoundingClientRect().height;
    return Number.isFinite(offset) && offset > -1 && offset <= height ? offset : 0;
  };

  /** Absolute scrollTop that puts `row` at the top inset, measured right now. */
  const jumpTarget = (row: HTMLElement): number => {
    const shell = shellOf(row);
    return promptJumpTop(
      shell.getBoundingClientRect().top + jumpRowOffset,
      scroller.getBoundingClientRect().top,
      scroller.scrollTop,
    );
  };

  const syncActive = (): void => {
    if (disposed || dots.length === 0) return;
    const following = options.isFollowing?.() === true;
    if (following) {
      if (jumpRow !== null) stopJump();
      pinnedIndex = null;
      pinnedScrollTop = null;
      setActiveIndex(dots.length - 1);
      return;
    }
    if (jumpRow !== null && pinnedIndex !== null) {
      setActiveIndex(pinnedIndex);
      return;
    }
    if (pinnedIndex !== null) {
      if (pinnedScrollTop !== null && Math.abs(scroller.scrollTop - pinnedScrollTop) > 4) {
        pinnedIndex = null;
        pinnedScrollTop = null;
      } else {
        setActiveIndex(pinnedIndex);
        return;
      }
    }
    const next = activePromptIndex(
      rows.map(measureRowTop),
      {
        viewportTop: scroller.getBoundingClientRect().top,
        scrollTop: scroller.scrollTop,
        clientHeight: scroller.clientHeight,
        scrollHeight: scroller.scrollHeight,
        following,
      },
    );
    setActiveIndex(next);
  };

  const stopJump = (): void => {
    if (frame !== null) cancelFrame(frame);
    frame = null;
    if (settleTimer !== null) clearTimeout(settleTimer);
    settleTimer = null;
    jumpRow = null;
  };

  /**
   * Correct the landing a few times: restoring a parked turn resizes it, and the
   * browser can also re-anchor the scroll after the animation ended.
   */
  const settleJump = (attempt: number): void => {
    const row = jumpRow;
    if (!row) return;
    const target = jumpTarget(row);
    if (Math.abs(scroller.scrollTop - target) > 2) scroller.scrollTop = target;
    if (attempt >= SETTLE_CHECKS) {
      jumpRow = null;
      pinnedScrollTop = scroller.scrollTop;
      syncActive();
      return;
    }
    settleTimer = setTimeout(() => {
      settleTimer = null;
      settleJump(attempt + 1);
    }, attempt === 0 ? 60 : 140);
  };

  /**
   * Own the scroll animation instead of `scrollTo({behavior:"smooth"})`: the turn
   * virtualizer parks/restores turns while we pass them and writes scrollTop to
   * compensate, which aborts a native smooth scroll half-way. Re-measuring the
   * target every frame keeps the jump on course through those compensations.
   */
  const step = (): void => {
    frame = null;
    const row = jumpRow;
    if (!row) return;
    const target = jumpTarget(row);
    const current = scroller.scrollTop;
    const remaining = target - current;
    if (Math.abs(remaining) <= 1 || now() - jumpStartedAt > JUMP_MAX_MS) {
      scroller.scrollTop = target;
      settleJump(0);
      return;
    }
    scroller.scrollTop = current + remaining * JUMP_EASE;
    frame = requestFrame(step);
  };

  const jump = (index: number): void => {
    const row = rows[index];
    if (!row) return;
    // Pause follow-scroll first: a jump must not be undone by the auto-scroll tick.
    scroller.dispatchEvent(new Event(CONVERSATION_SCROLL_INTENT, { bubbles: true }));
    cancelSettleFrame();
    stopJump();
    options.ensureLive?.(row);
    jumpRow = row;
    pinnedIndex = index;
    pinnedScrollTop = null;
    setActiveIndex(index);
    jumpRowOffset = promptRowOffset(row, shellOf(row));
    if (prefersReducedMotion()) {
      scroller.scrollTop = jumpTarget(row);
      settleJump(0);
      return;
    }
    jumpStartedAt = now();
    frame = requestFrame(step);
  };

  const onPointerMove = (event: PointerEvent): void => applyPointer(event.clientX, event.clientY);
  const onPointerLeave = (): void => {
    resetFisheye();
    hideTip();
  };
  const onDocPointerMove = (event: PointerEvent): void => {
    if (!pointerActive || disposed) return;
    const target = event.target;
    if (target instanceof Node && rail.contains(target)) return;
    const box = rail.getBoundingClientRect();
    if (
      box.width > 0 &&
      box.height > 0 &&
      event.clientX >= box.left &&
      event.clientX <= box.right &&
      event.clientY >= box.top &&
      event.clientY <= box.bottom
    ) {
      return;
    }
    onPointerLeave();
  };
  const onDocPointerOut = (event: PointerEvent): void => {
    if (!pointerActive || disposed) return;
    if (event.relatedTarget === null) onPointerLeave();
  };
  const onVisibilityChange = (): void => {
    if (doc.visibilityState !== "visible") onPointerLeave();
  };
  const onScroll = (): void => syncActive();
  const onUserScroll = (): void => {
    if (jumpRow !== null) {
      stopJump();
      pinnedIndex = null;
      pinnedScrollTop = null;
      syncActive();
    }
  };

  const win = doc.defaultView;
  rail.addEventListener("pointermove", onPointerMove);
  rail.addEventListener("pointerleave", onPointerLeave);
  rail.addEventListener("pointercancel", onPointerLeave);
  doc.addEventListener("pointermove", onDocPointerMove, { passive: true });
  doc.addEventListener("pointerout", onDocPointerOut, { passive: true });
  doc.addEventListener("pointerleave", onPointerLeave);
  doc.addEventListener("visibilitychange", onVisibilityChange);
  win?.addEventListener("blur", onPointerLeave);
  scroller.addEventListener("scroll", onScroll, { passive: true });
  for (const type of USER_SCROLL_EVENTS) {
    scroller.addEventListener(type, onUserScroll, { capture: true, passive: true });
  }
  const resizeObserver =
    typeof ResizeObserver === "function"
      ? new ResizeObserver(() => {
          if (disposed || dots.length === 0) return;
          fit();
          syncActive();
        })
      : null;
  resizeObserver?.observe(rail);
  resizeObserver?.observe(scroller);

  const sameRows = (a: readonly HTMLElement[], b: readonly HTMLElement[]): boolean =>
    a.length === b.length && a.every((row, index) => row === b[index]);

  const cancelSettleFrame = (): void => {
    if (settleFrame !== null) cancelFrame(settleFrame);
    settleFrame = null;
  };

  const scheduleSettle = (): void => {
    cancelSettleFrame();
    settleFrame = requestFrame(() => {
      settleFrame = null;
      if (disposed || dots.length === 0) return;
      if (!pointerActive) resetFisheye();
      fit();
      syncActive();
    });
  };

  const render = (): void => {
    if (disposed) return;
    cancelSettleFrame();
    hideTip();
    resetFisheye();
    const nextRows = options.getRows();
    if (!sameRows(rows, nextRows)) {
      pinnedIndex = null;
      pinnedScrollTop = null;
    }
    rows = nextRows;
    for (const dot of dots) dot.remove();
    dots = [];
    activeIndex = -1;
    rail.hidden = rows.length < 2;
    if (rows.length < 2) {
      items.style.removeProperty("transform");
      return;
    }
    rows.forEach((_row, index) => {
      const dot = doc.createElement("button");
      dot.type = "button";
      dot.className = "conversation-prompt-dot";
      dot.dataset.promptIndex = String(index);
      dot.setAttribute("aria-label", t("Jump to prompt {index}", { index: index + 1 }));
      dot.addEventListener("pointerenter", () => showTip(index, dot));
      dot.addEventListener("focus", () => showTip(index, dot));
      dot.addEventListener("blur", hideTip);
      dot.addEventListener("click", () => jump(index));
      items.append(dot);
      dots.push(dot);
    });
    syncActive();
    fit();
    scheduleSettle();
  };

  return {
    render,
    syncActive,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      cancelSettleFrame();
      stopJump();
      resizeObserver?.disconnect();
      rail.removeEventListener("pointermove", onPointerMove);
      rail.removeEventListener("pointerleave", onPointerLeave);
      rail.removeEventListener("pointercancel", onPointerLeave);
      doc.removeEventListener("pointermove", onDocPointerMove);
      doc.removeEventListener("pointerout", onDocPointerOut);
      doc.removeEventListener("pointerleave", onPointerLeave);
      doc.removeEventListener("visibilitychange", onVisibilityChange);
      win?.removeEventListener("blur", onPointerLeave);
      scroller.removeEventListener("scroll", onScroll);
      for (const type of USER_SCROLL_EVENTS) {
        scroller.removeEventListener(type, onUserScroll, { capture: true });
      }
      hideTip();
      items.style.removeProperty("transform");
      rail.hidden = true;
      for (const dot of dots) dot.remove();
      dots = [];
      rows = [];
      activeIndex = -1;
      pinnedIndex = null;
      pinnedScrollTop = null;
    },
  };
}
