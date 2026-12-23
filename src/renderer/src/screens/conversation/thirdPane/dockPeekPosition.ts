/** Minimum gap kept between the quick-peek card and the conversation host edges, in px. */
export const DOCK_PEEK_EDGE_MARGIN = 8;
/** Gap above the focused dock button used when the peek is opened without a pointer. */
export const DOCK_PEEK_ANCHOR_GAP = 4;
/** Height assumed for the peek card before layout has measured it, in px. */
export const DOCK_PEEK_FALLBACK_HEIGHT = 96;

export type DockPeekPlacementInput = {
  /** Pointer Y in viewport coordinates; null when opened by keyboard focus. */
  pointerY: number | null;
  /** Top of the dock in viewport coordinates. */
  dockTop: number;
  /** Dock height in px. */
  dockHeight: number;
  /** Top of the focused button relative to the dock, in px. */
  anchorTop: number;
  /** Measured height of the peek card in px. */
  peekHeight: number;
  /** Top edge of the conversation host in viewport coordinates. */
  hostTop: number;
  /** Bottom edge of the conversation host in viewport coordinates. */
  hostBottom: number;
  /** Optional gap from the host edges; defaults to DOCK_PEEK_EDGE_MARGIN. */
  edgeMargin?: number;
  /** Optional fallback height for an unmeasured card. */
  fallbackHeight?: number;
};

function finiteOr(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/**
 * Top of the quick-peek card relative to the dock.
 * Pointer-opened peeks centre on the pointer's current Y; focus-opened ones stay on
 * the hovered button. Either way the card is clamped inside the conversation host so
 * it never clips above or below the visible pane.
 */
export function dockPeekTop(input: DockPeekPlacementInput): number {
  const margin = Math.max(0, finiteOr(input.edgeMargin, DOCK_PEEK_EDGE_MARGIN));
  const fallbackHeight = Math.max(
    0,
    finiteOr(input.fallbackHeight, DOCK_PEEK_FALLBACK_HEIGHT),
  );
  const peekHeight =
    Number.isFinite(input.peekHeight) && input.peekHeight > 0
      ? input.peekHeight
      : fallbackHeight;
  const dockTop = finiteOr(input.dockTop, 0);
  const anchorTop = finiteOr(input.anchorTop, 0);
  const pointerY =
    input.pointerY !== null && Number.isFinite(input.pointerY) ? input.pointerY : null;
  const desiredViewportTop =
    pointerY !== null ? pointerY - peekHeight / 2 : dockTop + anchorTop - DOCK_PEEK_ANCHOR_GAP;

  const hostTop = finiteOr(input.hostTop, Number.NaN);
  const hostBottom = finiteOr(input.hostBottom, Number.NaN);
  if (hostBottom > hostTop) {
    const minTop = hostTop + margin;
    const maxTop = Math.max(minTop, hostBottom - margin - peekHeight);
    const clamped = Math.min(Math.max(desiredViewportTop, minTop), maxTop);
    return clamped - dockTop;
  }

  // No host layout (e.g. detached host): keep the card inside the dock itself.
  const dockHeight = Math.max(0, finiteOr(input.dockHeight, 0));
  const maxLocalTop = Math.max(0, dockHeight - peekHeight);
  return Math.min(Math.max(0, desiredViewportTop - dockTop), maxLocalTop);
}
