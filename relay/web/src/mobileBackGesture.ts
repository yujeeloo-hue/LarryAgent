const DEFAULT_WIDTH = 390;
const EDGE_GUARD_PX = 32;
const LOCK_PX = 10;
const MIN_COMMIT_DX = 64;
const COMMIT_RATIO = 0.45;
const COMMIT_VELOCITY = 0.35;
const CANCEL_VELOCITY = -0.12;
const VELOCITY_WINDOW_MS = 120;
const UNDERLAY_SHIFT_PCT = 18;
const UNDERLAY_MIN_BRIGHTNESS = 0.72;
const SETTLE_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";

type Sample = { x: number; t: number };

type ScrubSession = {
  width: number;
  offset: number;
  update: (offset: number) => void;
  finish: (commit: boolean, onCommit: () => void) => void;
  abort: () => void;
};

function computeVelocity(samples: Sample[], endX: number, endTime: number): number {
  const last = samples[samples.length - 1];
  if (!last || endTime - last.t > VELOCITY_WINDOW_MS) return 0;
  const anchor = endX === last.x && samples.length >= 2 ? last : { x: endX, t: endTime };
  let startIndex = samples.length - 1;
  while (startIndex >= 0 && samples[startIndex]!.x === anchor.x && samples[startIndex]!.t >= anchor.t) {
    startIndex -= 1;
  }
  if (startIndex < 0) return 0;
  let ref = samples[startIndex]!;
  if (anchor.t - ref.t > VELOCITY_WINDOW_MS) return 0;
  const dir = Math.sign(anchor.x - ref.x);
  if (dir === 0) return 0;
  for (let i = startIndex - 1; i >= 0; i -= 1) {
    const candidate = samples[i]!;
    if (anchor.t - candidate.t > VELOCITY_WINDOW_MS) break;
    const stepDir = Math.sign(ref.x - candidate.x);
    if (stepDir !== 0 && stepDir !== dir) break;
    ref = candidate;
  }
  const dt = anchor.t - ref.t;
  return dt > 0 ? (anchor.x - ref.x) / dt : 0;
}

function measureWidth(element: HTMLElement, fallback: HTMLElement): number {
  const width = element.getBoundingClientRect?.().width || fallback.getBoundingClientRect?.().width || window.innerWidth || 0;
  return width > 0 ? width : DEFAULT_WIDTH;
}

function createScrubSession(
  layout: HTMLElement,
  pane: HTMLElement,
  button: HTMLButtonElement,
  onSettleStart: (cancel: () => void) => void,
  onSettleEnd: () => void,
): ScrubSession | null {
  if (window.matchMedia?.("(prefers-reduced-motion: no-preference)")?.matches !== true) return null;

  const manageLayout = button.closest("#manageView")?.querySelector<HTMLElement>(".manage-navigation-layout");
  const manageNav = manageLayout?.querySelector<HTMLElement>(":scope > .manage-navigation");
  const manageBody = manageLayout?.querySelector<HTMLElement>(":scope > .manage-body:not([hidden])");

  if (
    manageLayout &&
    manageNav?.hidden &&
    manageBody &&
    typeof manageBody.animate === "function" &&
    typeof manageNav.animate === "function"
  ) {
    const width = measureWidth(manageLayout, pane);
    let offset = 0;
    let settled = false;

    manageNav.hidden = false;
    manageLayout.classList.add("is-transitioning", "is-swiping");
    manageBody.classList.add("manage-page-front");

    const clearStyles = (restoreNavHidden: boolean) => {
      manageBody.style.removeProperty("transform");
      manageNav.style.removeProperty("transform");
      manageBody.classList.remove("manage-page-front");
      manageLayout.classList.remove("is-transitioning", "is-swiping");
      if (restoreNavHidden) manageNav.hidden = true;
      delete layout.dataset.swipeSettling;
    };

    const session: ScrubSession = {
      width,
      get offset() { return offset; },
      update(nextOffset: number) {
        offset = Math.max(0, Math.min(width, nextOffset));
        const progress = width > 0 ? offset / width : 0;
        manageBody.style.transform = `translateX(${offset}px)`;
        manageNav.style.transform = `translateX(${(-UNDERLAY_SHIFT_PCT * (1 - progress)).toFixed(3)}%)`;
      },
      abort() {
        if (settled) return;
        settled = true;
        clearStyles(true);
      },
      finish(commit: boolean, onCommit: () => void) {
        if (settled) return;
        settled = true;
        const progress = width > 0 ? offset / width : 0;
        if (!commit && offset <= 0) {
          clearStyles(true);
          return;
        }
        layout.dataset.swipeSettling = "1";
        const fromFront = `translateX(${offset}px)`;
        const fromUnderlay = `translateX(${(-UNDERLAY_SHIFT_PCT * (1 - progress)).toFixed(3)}%)`;
        const toFront = commit ? "translateX(100%)" : "translateX(0px)";
        const toUnderlay = commit ? "translateX(0%)" : `translateX(-${UNDERLAY_SHIFT_PCT}%)`;
        const remaining = commit ? 1 - progress : Math.max(0.25, progress);
        const duration = commit && offset >= width ? 0 : Math.max(120, Math.min(240, Math.round(260 * remaining)));
        const options: KeyframeAnimationOptions = { duration, easing: SETTLE_EASING, fill: "forwards" };
        const animations = [
          manageBody.animate([{ transform: fromFront }, { transform: toFront }], options),
          manageNav.animate([{ transform: fromUnderlay }, { transform: toUnderlay }], options),
        ];
        let active = true;
        let fallbackTimer: number | null = null;
        const stopAnimations = () => {
          for (const animation of animations) animation.cancel();
        };
        const finalizeCancel = () => {
          if (!active) return;
          active = false;
          if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
          clearStyles(true);
          stopAnimations();
          onSettleEnd();
        };
        onSettleStart(finalizeCancel);
        void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
          if (!active) return;
          active = false;
          onSettleEnd();
          if (!commit) {
            clearStyles(true);
            stopAnimations();
            return;
          }
          const finalizeCommit = () => {
            if (fallbackTimer !== null) {
              window.clearTimeout(fallbackTimer);
              fallbackTimer = null;
            }
            clearStyles(false);
            stopAnimations();
            delete manageLayout.dataset.swipeCommitted;
          };
          manageLayout.dataset.swipeCommitted = "1";
          delete layout.dataset.swipeSettling;
          onCommit();
          if (manageLayout.dataset.swipeCommitted !== "1") {
            finalizeCommit();
          } else {
            const onHash = () => { queueMicrotask(finalizeCommit); };
            window.addEventListener("hashchange", onHash, { once: true });
            fallbackTimer = window.setTimeout(() => {
              window.removeEventListener("hashchange", onHash);
              finalizeCommit();
            }, 500);
          }
        });
      },
    };
    return session;
  }

  if (typeof pane.animate !== "function") return null;

  for (const animation of pane.getAnimations?.() ?? []) animation.finish();

  const app = layout.parentElement;
  const width = measureWidth(pane, layout);
  const top = pane.getBoundingClientRect?.().top ?? 0;
  const underlays = Array.from(layout.children).filter((node): node is HTMLElement =>
    node instanceof Element && node.matches(".session-col, .mobile-home-head, .mobile-fab"),
  );
  let offset = 0;
  let settled = false;

  layout.style.setProperty("--mobile-return-top", `${top}px`);
  layout.dataset.swiping = "home";

  const clearStyles = () => {
    pane.style.removeProperty("transform");
    for (const element of underlays) {
      element.style.removeProperty("transform");
      element.style.removeProperty("filter");
    }
    void layout.offsetWidth;
    delete layout.dataset.swiping;
    delete layout.dataset.swipeSettling;
    layout.style.removeProperty("--mobile-return-top");
  };

  return {
    width,
    get offset() { return offset; },
    update(nextOffset: number) {
      offset = Math.max(0, Math.min(width, nextOffset));
      const progress = width > 0 ? offset / width : 0;
      const shift = (-UNDERLAY_SHIFT_PCT * (1 - progress)).toFixed(3);
      const brightness = (UNDERLAY_MIN_BRIGHTNESS + (1 - UNDERLAY_MIN_BRIGHTNESS) * progress).toFixed(3);
      pane.style.transform = `translateX(${offset}px)`;
      for (const element of underlays) {
        element.style.transform = `translateX(${shift}%)`;
        element.style.filter = `brightness(${brightness})`;
      }
    },
    abort() {
      if (settled) return;
      settled = true;
      clearStyles();
    },
    finish(commit: boolean, onCommit: () => void) {
      if (settled) return;
      settled = true;
      const progress = width > 0 ? offset / width : 0;
      if (!commit && offset <= 0) {
        clearStyles();
        return;
      }
      const wasInert = app ? app.inert : false;
      if (app) app.inert = true;
      layout.dataset.swipeSettling = "1";
      const fromShift = (-UNDERLAY_SHIFT_PCT * (1 - progress)).toFixed(3);
      const fromBright = (UNDERLAY_MIN_BRIGHTNESS + (1 - UNDERLAY_MIN_BRIGHTNESS) * progress).toFixed(3);
      const toFront = commit ? "translateX(100%)" : "translateX(0px)";
      const toUnderlay = commit
        ? { transform: "translateX(0%)", filter: "brightness(1)" }
        : { transform: `translateX(-${UNDERLAY_SHIFT_PCT}%)`, filter: `brightness(${UNDERLAY_MIN_BRIGHTNESS})` };
      const remaining = commit ? 1 - progress : Math.max(0.25, progress);
      const duration = commit && offset >= width ? 0 : Math.max(120, Math.min(240, Math.round(260 * remaining)));
      const options: KeyframeAnimationOptions = { duration, easing: SETTLE_EASING, fill: "forwards" };
      const animations = [
        pane.animate([{ transform: `translateX(${offset}px)` }, { transform: toFront }], options),
        ...underlays
          .filter((element) => typeof element.animate === "function")
          .map((element) =>
            element.animate(
              [{ transform: `translateX(${fromShift}%)`, filter: `brightness(${fromBright})` }, toUnderlay],
              options,
            ),
          ),
      ];
      let active = true;
      let fallbackTimer: number | null = null;
      const stopAnimations = () => {
        for (const animation of animations) animation.cancel();
      };
      const restore = () => {
        if (app) app.inert = wasInert;
        pane.style.removeProperty("transform");
        for (const element of underlays) {
          element.style.removeProperty("transform");
          element.style.removeProperty("filter");
        }
        stopAnimations();
        void layout.offsetWidth;
        delete layout.dataset.swiping;
        delete layout.dataset.swipeSettling;
        layout.style.removeProperty("--mobile-return-top");
      };
      const finalizeCancel = () => {
        if (!active) return;
        active = false;
        if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
        restore();
        onSettleEnd();
      };
      onSettleStart(finalizeCancel);
      void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
        if (!active) return;
        active = false;
        onSettleEnd();
        if (!commit) {
          restore();
          return;
        }
        const finalizeCommit = () => {
          if (fallbackTimer !== null) {
            window.clearTimeout(fallbackTimer);
            fallbackTimer = null;
          }
          restore();
          delete layout.dataset.swipeCommitted;
        };
        layout.dataset.swipeCommitted = "1";
        delete layout.dataset.swipeSettling;
        if (app) app.inert = wasInert;
        onCommit();
        if (layout.dataset.swipeCommitted !== "1") {
          finalizeCommit();
        } else {
          const onHash = () => { queueMicrotask(finalizeCommit); };
          window.addEventListener("hashchange", onHash, { once: true });
          fallbackTimer = window.setTimeout(() => {
            window.removeEventListener("hashchange", onHash);
            finalizeCommit();
          }, 500);
        }
      });
    },
  };
}

export function installMobileBackGesture(getLayout: () => HTMLElement | undefined): () => void {
  const mobile = window.matchMedia("(max-width: 768px)");
  const getBackButton = () => {
    const layout = getLayout();
    if (!layout || layout.dataset.returning || layout.dataset.swipeSettling) return null;
    if (document.querySelector(".sheet-scrim.is-open, .th-overlay, .coco-modal-backdrop, .files-panel:not([hidden])")) return null;
    return layout.querySelector<HTMLButtonElement>(".view:not([hidden]) .m-back:not(:disabled)") ?? null;
  };
  type Gesture = {
    id: number;
    x: number;
    y: number;
    time: number;
    width: number;
    layout: HTMLElement;
    pane: HTMLElement;
    button: HTMLButtonElement;
    startHash: string;
    startView: HTMLElement | null;
    startManageBody: HTMLElement | null;
    horizontal: boolean;
    samples: Sample[];
    scrub: ScrubSession | null;
  };
  let gesture: Gesture | null = null;
  let cancelSettle: (() => void) | null = null;

  const cancel = (animateReturn = false) => {
    const active = gesture;
    gesture = null;
    if (!active?.scrub) return;
    if (animateReturn) active.scrub.finish(false, () => {});
    else active.scrub.abort();
  };

  const abortAll = () => {
    cancel(false);
    cancelSettle?.();
    cancelSettle = null;
  };

  const available = () => mobile.matches && Math.abs((window.visualViewport?.scale ?? 1) - 1) < 0.01;

  const start = (event: TouchEvent) => {
    cancel(false);
    if (!available() || event.touches.length !== 1 || event.defaultPrevented) return;
    const touch = event.touches[0]!;
    const layout = getLayout();
    if (!layout || layout.dataset.swiping || layout.dataset.returning || layout.dataset.swipeSettling) return;
    const button = getBackButton();
    const pane = button?.closest<HTMLElement>(".main");
    const target = event.target instanceof Element ? event.target : null;
    if (!button || !pane || !target || !pane.contains(target)) return;
    const startView = button.closest<HTMLElement>(".view");
    const historyBacked = startView?.id === "manageView" || Boolean(window.location?.hash);
    if (historyBacked && touch.clientX < EDGE_GUARD_PX) return;
    if (target.closest('button, a, input, textarea, select, pre, code, table, .coco-roster-item.is-open, [role="slider"], [draggable="true"], [contenteditable]:not([contenteditable="false"])')) return;
    if (window.getSelection()?.isCollapsed === false) return;
    for (let node: Element | null = target; node && node !== pane; node = node.parentElement) {
      if (node.scrollWidth > node.clientWidth + 1 && /auto|scroll/.test(window.getComputedStyle(node).overflowX)) return;
    }
    const startManageBody = startView?.id === "manageView"
      ? startView.querySelector<HTMLElement>(".manage-navigation-layout > .manage-body:not([hidden])")
      : null;
    gesture = {
      id: touch.identifier,
      x: touch.clientX,
      y: touch.clientY,
      time: event.timeStamp,
      width: measureWidth(pane, layout),
      layout,
      pane,
      button,
      startHash: window.location?.hash ?? "",
      startView,
      startManageBody,
      horizontal: false,
      samples: [{ x: touch.clientX, t: event.timeStamp }],
      scrub: null,
    };
  };

  const current = () => {
    if (!gesture || !available() || !gesture.button.isConnected || getBackButton() !== gesture.button) return false;
    if ((window.location?.hash ?? "") !== gesture.startHash) return false;
    if (gesture.startView && gesture.startView.hidden) return false;
    if (gesture.startManageBody && gesture.startManageBody.hidden) return false;
    return true;
  };

  const move = (event: TouchEvent) => {
    if (!gesture) return;
    if (!current() || event.touches.length !== 1 || event.touches[0]!.identifier !== gesture.id || event.defaultPrevented) {
      cancel(true);
      return;
    }
    const touch = event.touches[0]!;
    const dx = touch.clientX - gesture.x;
    const dy = Math.abs(touch.clientY - gesture.y);
    if (!gesture.horizontal) {
      if (dx < -LOCK_PX || (dy >= LOCK_PX && dy > Math.abs(dx))) {
        cancel(false);
        return;
      }
      if (dx < LOCK_PX || dx < dy * 1.5) return;
      if (!event.cancelable) {
        cancel(false);
        return;
      }
      gesture.horizontal = true;
      gesture.scrub = createScrubSession(
        gesture.layout,
        gesture.pane,
        gesture.button,
        (stop) => { cancelSettle = stop; },
        () => { cancelSettle = null; },
      );
      if (gesture.scrub) gesture.width = gesture.scrub.width;
    }
    if (!event.cancelable) {
      cancel(true);
      return;
    }
    event.preventDefault();
    gesture.samples.push({ x: touch.clientX, t: event.timeStamp });
    while (gesture.samples.length > 8 && event.timeStamp - gesture.samples[0]!.t > VELOCITY_WINDOW_MS * 2) {
      gesture.samples.shift();
    }
    gesture.scrub?.update(Math.max(0, dx));
  };

  const end = (event: TouchEvent) => {
    const active = gesture;
    const valid = current();
    gesture = null;
    if (!active?.horizontal || !valid || event.defaultPrevented || event.touches.length) {
      active?.scrub?.finish(false, () => {});
      return;
    }
    const touch = Array.from(event.changedTouches).find((t) => t.identifier === active.id);
    if (!touch) {
      active.scrub?.finish(false, () => {});
      return;
    }
    if (event.cancelable) event.preventDefault();
    const dx = touch.clientX - active.x;
    const vx = computeVelocity(active.samples, touch.clientX, event.timeStamp);
    const shouldCommit =
      dx >= MIN_COMMIT_DX &&
      vx >= CANCEL_VELOCITY &&
      (dx >= active.width * COMMIT_RATIO || vx >= COMMIT_VELOCITY);

    if (active.scrub) {
      active.scrub.finish(shouldCommit, () => { active.button.click(); });
      return;
    }
    if (shouldCommit) active.button.click();
  };

  const onTouchCancel = () => cancel(true);
  document.addEventListener("touchstart", start, { passive: true });
  document.addEventListener("touchmove", move, { passive: false });
  document.addEventListener("touchend", end, { passive: false });
  document.addEventListener("touchcancel", onTouchCancel);
  document.addEventListener("visibilitychange", abortAll);
  window.addEventListener("popstate", abortAll);
  window.addEventListener("hashchange", abortAll);
  window.addEventListener("resize", abortAll);
  window.addEventListener("orientationchange", abortAll);
  return () => {
    abortAll();
    document.removeEventListener("touchstart", start);
    document.removeEventListener("touchmove", move);
    document.removeEventListener("touchend", end);
    document.removeEventListener("touchcancel", onTouchCancel);
    document.removeEventListener("visibilitychange", abortAll);
    window.removeEventListener("popstate", abortAll);
    window.removeEventListener("hashchange", abortAll);
    window.removeEventListener("resize", abortAll);
    window.removeEventListener("orientationchange", abortAll);
  };
}
