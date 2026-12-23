/** Minimum gap kept between the revealed dock and the usable host edges, in px. */
export const DOCK_REVEAL_EDGE_MARGIN = 8;

export type DockRevealTopInput = {
  /** Pointer Y in viewport coordinates; null when revealed without a pointer. */
  pointerY: number | null;
  /** Measured height of the dock in px. */
  dockHeight: number;
  /** Top edge of the conversation host in viewport coordinates. */
  hostTop: number;
  /** Bottom edge of the conversation host in viewport coordinates. */
  hostBottom: number;
  /** Bottom band reserved for the composer that the dock must stay above, in px. */
  composerExcludeBottomPx: number;
  /** Optional gap from the usable host edges; defaults to DOCK_REVEAL_EDGE_MARGIN. */
  edgeMargin?: number;
};

function finiteOr(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/**
 * Top of the auto-reveal dock relative to the conversation host.
 * When the dock slides out it centres vertically on the pointer's current Y,
 * clamped to the area above the composer so the whole strip stays visible.
 * Returns null when no pointer Y is available (keyboard reveal) or layout
 * cannot be measured, in which case the CSS default centring applies.
 */
export function dockRevealTop(input: DockRevealTopInput): number | null {
  const pointerY = input.pointerY;
  if (pointerY === null || !Number.isFinite(pointerY)) return null;
  const dockHeight = input.dockHeight;
  const hostTop = input.hostTop;
  const hostBottom = input.hostBottom;
  if (!Number.isFinite(dockHeight) || dockHeight <= 0) return null;
  if (!Number.isFinite(hostTop) || !Number.isFinite(hostBottom) || hostBottom <= hostTop) {
    return null;
  }
  const margin = Math.max(0, finiteOr(input.edgeMargin, DOCK_REVEAL_EDGE_MARGIN));
  const excludeBottom = Math.max(0, finiteOr(input.composerExcludeBottomPx, 0));
  const areaBottom = Math.max(hostTop, hostBottom - excludeBottom);
  const minTop = hostTop + margin;
  const maxTop = Math.max(minTop, areaBottom - margin - dockHeight);
  const desiredTop = pointerY - dockHeight / 2;
  const viewportTop = Math.min(Math.max(desiredTop, minTop), maxTop);
  return viewportTop - hostTop;
}
