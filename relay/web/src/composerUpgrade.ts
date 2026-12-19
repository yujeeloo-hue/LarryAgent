/**
 * The "Loading composer…" placeholder is drawn whenever the device composer
 * capability probe has not settled yet, but it can only be replaced by a full
 * conversation repaint. The incremental sync paths (identical snapshot / tail
 * append) deliberately skip that repaint, so they must know when the drawn
 * composer is already stale — otherwise the spinner survives the probe and the
 * session looks stuck on "Loading composer…" until something else forces a
 * repaint.
 */
export interface ComposerRepaintInput {
  /** The conversation currently holds the composer placeholder node. */
  placeholderInDom: boolean;
  /** The composer capability probe is still unresolved for this device. */
  probePending: boolean;
  viewMode: string;
  hasSession: boolean;
  /** The conversation still belongs to the device the probe settled for. */
  deviceMatches: boolean;
}

/** True when the pending composer must be rebuilt instead of skipping the repaint. */
export function needsComposerRepaint(input: ComposerRepaintInput): boolean {
  if (!input.placeholderInDom) return false;
  if (input.probePending) return false;
  if (input.viewMode !== "conv" || !input.hasSession) return false;
  return input.deviceMatches;
}
