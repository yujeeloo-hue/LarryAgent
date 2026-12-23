export function createMobilePageReturn() {
  let resetActive: (() => void) | null = null;

  return {
    play(layout: HTMLElement, complete: () => void, destination?: HTMLElement): void {
      if (resetActive) return;
      if (layout.dataset.swipeCommitted === "1") {
        delete layout.dataset.swipeCommitted;
        complete();
        return;
      }
      const app = layout.parentElement;
      const main = layout.querySelector<HTMLElement>(":scope > .main");
      const outgoing = destination ? main?.querySelector<HTMLElement>(":scope > .view:not([hidden])") : main;
      const topbar = destination ? app?.querySelector<HTMLElement>(":scope > .topbar") : null;
      const canAnimate = window.matchMedia("(max-width: 768px) and (prefers-reduced-motion: no-preference)").matches;
      if (!canAnimate || !app || !main || !outgoing?.animate) {
        complete();
        return;
      }

      const top = main.getBoundingClientRect().top;
      const start = getComputedStyle(main).transform;
      const wasInert = app.inert;
      const destinationWasHidden = destination?.hidden ?? false;
      app.inert = true;
      layout.style.setProperty("--mobile-return-top", `${top}px`);
      layout.dataset.returning = destination ? "page" : "home";
      if (destination) {
        destination.hidden = false;
        destination.classList.add("mobile-return-underlay");
        outgoing.classList.add("mobile-return-outgoing");
      }

      const options: KeyframeAnimationOptions = { duration: 280, easing: "cubic-bezier(0.32, 0.72, 0, 1)", fill: "forwards" };
      const end = { transform: "translateX(100%)" };
      const animations = [outgoing.animate([{ transform: start }, end], options)];
      if (topbar) animations.push(topbar.animate([{ transform: "none" }, end], options));

      const reset = (runComplete = false) => {
        resetActive = null;
        if (runComplete) complete();
        for (const animation of animations) animation.cancel();
        if (runComplete) void layout.offsetWidth;
        delete layout.dataset.returning;
        layout.style.removeProperty("--mobile-return-top");
        app.inert = wasInert;
        if (destination) {
          destination.hidden = destinationWasHidden;
          destination.classList.remove("mobile-return-underlay");
          outgoing.classList.remove("mobile-return-outgoing");
        }
      };
      const cancelReset = () => reset(false);
      resetActive = cancelReset;
      void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
        if (resetActive !== cancelReset) return;
        reset(true);
      });
    },

    cancel(): void {
      resetActive?.();
    },
  };
}
