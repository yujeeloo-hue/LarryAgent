/**
 * Picks the longest placeholder that still fits a single line.
 *
 * A textarea placeholder wraps like regular text and the extra line is clipped
 * away by a one-row composer, so a too-long hint shows up half cut. Instead of
 * guessing breakpoints, measure the real font and fall back to shorter copy.
 */

/** Measured width of `text` in the host's font, in CSS pixels. */
export type TextMeasure = (text: string) => number;

/** Measurement inputs of one host: how wide the text may be, and how to measure it. */
export type PlaceholderFit = {
  measure: TextMeasure | null;
  available: number;
};

/** Extra room kept free so kerning/rounding differences never wrap the hint. */
const FIT_SLACK = 2;

/**
 * First candidate (ordered longest first) that fits `available`; otherwise the
 * last candidate. Without a usable measurement the longest candidate is kept.
 */
export function pickFittingText(
  texts: readonly string[],
  measure: TextMeasure | null,
  available: number,
): string {
  const longest = texts[0] ?? "";
  if (!measure || !Number.isFinite(available) || available <= 0) return longest;
  for (const text of texts) {
    const width = measure(text);
    if (Number.isFinite(width) && width <= available) return text;
  }
  return texts[texts.length - 1] ?? longest;
}

/** Same as {@link pickFittingText}, with a small safety margin for sub-pixel drift. */
export function pickPlaceholder(texts: readonly string[], fit: PlaceholderFit): string {
  const available = fit.available > 0 ? fit.available - FIT_SLACK : fit.available;
  return pickFittingText(texts, fit.measure, available);
}

type CanvasLike = { getContext?: (contextId: string) => unknown };

let sharedContext: CanvasRenderingContext2D | null | undefined;

function textContext(): CanvasRenderingContext2D | null {
  if (sharedContext !== undefined) return sharedContext;
  sharedContext = null;
  const doc = (globalThis as { document?: Document }).document;
  if (!doc || typeof doc.createElement !== "function") return sharedContext;
  try {
    const canvas = doc.createElement("canvas") as unknown as CanvasLike;
    const context = typeof canvas?.getContext === "function" ? canvas.getContext("2d") : null;
    if (context) sharedContext = context as CanvasRenderingContext2D;
  } catch {
    sharedContext = null;
  }
  return sharedContext;
}

function computedStyle(node: Element): CSSStyleDeclaration | null {
  const style = (globalThis as { getComputedStyle?: (node: Element) => CSSStyleDeclaration }).getComputedStyle;
  if (typeof style !== "function") return null;
  try {
    return style(node);
  } catch {
    return null;
  }
}

/** Canvas-based measurer using the host's own font, or null when unmeasurable. */
export function createTextMeasure(host: HTMLElement): TextMeasure | null {
  const context = textContext();
  if (!context) return null;
  const style = computedStyle(host);
  if (!style) return null;
  const family = (style.fontFamily ?? "").trim();
  const size = (style.fontSize ?? "").trim();
  if (!family || !size) return null;
  const font = [style.fontStyle, style.fontWeight, size, family]
    .map(part => (part ?? "").trim())
    .filter(Boolean)
    .join(" ");
  try {
    context.font = font;
  } catch {
    return null;
  }
  if (!context.font) return null;
  const letterSpacing = Number.parseFloat(style.letterSpacing ?? "") || 0;
  return (text: string) => {
    const width = context.measureText(text).width;
    if (!Number.isFinite(width)) return Number.NaN;
    return letterSpacing && text.length > 1 ? width + letterSpacing * (text.length - 1) : width;
  };
}

/** Width of one line of text inside `host`'s content box, 0 when not measurable. */
export function oneLineWidth(host: HTMLElement): number {
  const width = host.clientWidth;
  if (typeof width !== "number" || !Number.isFinite(width) || width <= 0) return 0;
  const style = computedStyle(host);
  if (!style) return width;
  const padding =
    (Number.parseFloat(style.paddingLeft ?? "") || 0) + (Number.parseFloat(style.paddingRight ?? "") || 0);
  return Math.max(0, width - padding);
}

/** Snapshot of everything needed to choose a placeholder for `host` right now. */
export function measurePlaceholderHost(host: HTMLElement): PlaceholderFit {
  return { measure: createTextMeasure(host), available: oneLineWidth(host) };
}
