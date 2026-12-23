const gripSelector = ".pane-resize-grip, .app-shell.is-dev-mode .monaco-sash:not(.disabled)";
const pointerPosition = "--pane-grip-pointer";

function gripAt(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element ? target.closest<HTMLElement>(gripSelector) : null;
}

function positionGrip(grip: HTMLElement, event: PointerEvent): void {
  const bounds = grip.getBoundingClientRect();
  const horizontal = grip.matches('[aria-orientation="horizontal"], .monaco-sash.horizontal');
  const position = horizontal ? event.clientX - bounds.left : event.clientY - bounds.top;
  grip.style.setProperty(pointerPosition, `${position}px`);
}

export function trackPaneResizeGrips(root: HTMLElement): void {
  let active: HTMLElement | undefined;
  const hover = (event: PointerEvent) => {
    const grip = gripAt(event.target);
    if (grip && !active) positionGrip(grip, event);
  };
  root.addEventListener("pointerover", hover);
  root.addEventListener("pointermove", hover);
  root.addEventListener("pointerout", event => {
    const grip = gripAt(event.target);
    if (grip && grip !== active && gripAt(event.relatedTarget) !== grip) grip.style.removeProperty(pointerPosition);
  });
  root.addEventListener("pointerdown", event => {
    const grip = gripAt(event.target);
    if (!grip || active || event.button !== 0) return;
    active = grip;
    root.classList.add("is-pane-resizing");
    grip.classList.add("is-grip-dragging");
    positionGrip(grip, event);
    const listeners = new AbortController();
    const pointerId = event.pointerId;
    const finish = () => {
      listeners.abort();
      active = undefined;
      root.classList.remove("is-pane-resizing");
      grip.classList.remove("is-grip-dragging");
      if (!grip.matches(":hover")) grip.style.removeProperty(pointerPosition);
    };
    const finishPointer = (end: PointerEvent) => { if (end.pointerId === pointerId) finish(); };
    const options = { capture: true, signal: listeners.signal };
    window.addEventListener("pointermove", move => {
      if (move.pointerId === pointerId) positionGrip(grip, move);
    }, options);
    window.addEventListener("pointerup", finishPointer, options);
    window.addEventListener("pointercancel", finishPointer, options);
    window.addEventListener("blur", finish, { signal: listeners.signal });
  }, { capture: true });
}
