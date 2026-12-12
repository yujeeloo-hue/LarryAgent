import "./draggable-title.css";

const INTERACTIVE_SELECTOR = "button, a, input, select, textarea, [data-no-drag]";

export interface DraggableTitleOptions {
  /** Leading icon/title wrapper whose horizontal span stays clear of hover dots. */
  leadingEl?: HTMLElement | null;
  /** Trailing action wrapper whose horizontal span stays clear of hover dots. */
  trailingEl?: HTMLElement | null;
  /** Fallback horizontal margin in pixels when leading/trailing wrappers are absent. */
  edgePadding?: number;
  /** Optional outer container supplying hover pointer events when `header` is a background dot layer. */
  eventTarget?: HTMLElement | null;
}

export interface DraggableTitlePoint {
  clientX: number;
  clientY: number;
  target?: EventTarget | null;
}

export interface DraggableTitleHandle {
  /** Sync dragging highlight state, locking the spotlight to the grab point while dragging. */
  setDragging(dragging: boolean, point?: DraggableTitlePoint): void;
  /** Recompute the clean margins beside leading title content and trailing controls. */
  syncSafeBand(): void;
  /** Detach listeners and clear transient hover/drag state. */
  destroy(): void;
}

function isInteractiveTarget(target: EventTarget | null | undefined): boolean {
  return target instanceof Element && Boolean(target.closest(INTERACTIVE_SELECTOR));
}

export function bindDraggableTitle(
  header: HTMLElement,
  options: DraggableTitleOptions = {},
): DraggableTitleHandle {
  const edgePadding = options.edgePadding ?? 8;
  const listenerTarget = options.eventTarget ?? header;
  header.classList.add("draggable-title");

  let dragging = false;

  const syncSafeBand = (): void => {
    const width = header.clientWidth;
    if (width <= 0) return;
    const safeLeft = options.leadingEl
      ? Math.max(edgePadding, options.leadingEl.offsetLeft + options.leadingEl.offsetWidth + 4)
      : edgePadding;
    const safeRight = options.trailingEl
      ? Math.min(width - edgePadding, options.trailingEl.offsetLeft - 4)
      : width - edgePadding;
    header.style.setProperty("--drag-safe-left", `${Math.round(safeLeft)}px`);
    header.style.setProperty("--drag-safe-right", `${Math.round(Math.max(safeLeft, safeRight))}px`);
  };

  const applyPoint = (clientX: number, clientY: number, hot: boolean): void => {
    syncSafeBand();
    const rect = header.getBoundingClientRect();
    header.style.setProperty("--drag-x", `${Math.round(clientX - rect.left)}px`);
    header.style.setProperty("--drag-y", `${Math.round(clientY - rect.top)}px`);
    header.dataset.dragHot = hot ? "true" : "false";
  };

  const onPointerEnter = (ev: PointerEvent): void => {
    if (dragging) return;
    applyPoint(ev.clientX, ev.clientY, !isInteractiveTarget(ev.target));
  };

  const onPointerMove = (ev: PointerEvent): void => {
    if (dragging) return;
    applyPoint(ev.clientX, ev.clientY, !isInteractiveTarget(ev.target));
  };

  const onPointerLeave = (): void => {
    if (dragging) return;
    header.dataset.dragHot = "false";
  };

  listenerTarget.addEventListener("pointerenter", onPointerEnter);
  listenerTarget.addEventListener("pointermove", onPointerMove);
  listenerTarget.addEventListener("pointerleave", onPointerLeave);

  return {
    setDragging(next, point) {
      dragging = next;
      header.classList.toggle("is-dragging", next);
      if (next) {
        if (point) {
          applyPoint(point.clientX, point.clientY, true);
        } else {
          header.dataset.dragHot = "true";
        }
        return;
      }
      if (!point) {
        header.dataset.dragHot = "false";
        return;
      }
      const rect = header.getBoundingClientRect();
      const inside =
        point.clientX >= rect.left &&
        point.clientX <= rect.right &&
        point.clientY >= rect.top &&
        point.clientY <= rect.bottom;
      if (inside) {
        applyPoint(point.clientX, point.clientY, !isInteractiveTarget(point.target));
      } else {
        header.dataset.dragHot = "false";
      }
    },
    syncSafeBand,
    destroy() {
      listenerTarget.removeEventListener("pointerenter", onPointerEnter);
      listenerTarget.removeEventListener("pointermove", onPointerMove);
      listenerTarget.removeEventListener("pointerleave", onPointerLeave);
      header.classList.remove("is-dragging");
      delete header.dataset.dragHot;
    },
  };
}
