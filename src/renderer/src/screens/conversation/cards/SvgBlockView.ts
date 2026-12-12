import { createCodeCardHeader, SvgCardIcon } from "./CodeCardHeaderView.js";
import { t } from "../../../../../i18n/t.js";

export function isSvgFenceLanguage(language?: string): boolean {
  const lang = (language ?? "").trim().toLowerCase();
  return lang === "svg" || lang === "image/svg+xml";
}

export function looksLikeSvgSource(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return /^(\s*<\?xml[\s\S]*?\?>)?(\s*<!DOCTYPE[\s\S]*?>)?\s*<svg\b/i.test(
    trimmed,
  );
}

export function shouldRenderSvgFence(
  language: string | undefined,
  text: string,
): boolean {
  return isSvgFenceLanguage(language) || looksLikeSvgSource(text);
}

export type RenderSvgCardOptions = {
  streaming?: boolean;
};

function createPendingHint(): HTMLElement {
  const pending = document.createElement("p");
  pending.className = "md-paragraph content-card-svg-pending-hint";
  pending.textContent = t("SVG will appear when ready…");
  return pending;
}

function extractCompleteSvgMarkup(source: string): string | null {
  const trimmed = source.trim();
  if (!trimmed) return null;

  const match = trimmed.match(/<svg\b[\s\S]*<\/svg>/i);
  if (match?.[0]) return match[0];
  return null;
}

const SVG_EMPTY_TAGS = new Set([
  "path",
  "circle",
  "ellipse",
  "line",
  "polygon",
  "polyline",
  "rect",
  "stop",
  "use",
  "image",
  "mpath",
  "view",
  "animate",
  "animatemotion",
  "animatetransform",
  "set",
]);

function balanceIncompleteSvg(source: string): string | null {
  const trimmed = source.trim();
  const start = trimmed.search(/<svg\b/i);
  if (start < 0) return null;

  let body = trimmed.slice(start);
  body = body.replace(/<\/?[A-Za-z][^>]*$/u, "");
  if (!/<svg\b/i.test(body)) return null;

  if (/<\/svg>/i.test(body)) {
    return extractCompleteSvgMarkup(body) ?? body;
  }

  const openTags: string[] = [];
  const tagRe = /<\/?([A-Za-z][\w:-]*)\b[^>]*\/?>/g;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(body)) !== null) {
    const full = match[0];
    const name = match[1]!.toLowerCase();
    if (full.startsWith("</")) {
      for (let i = openTags.length - 1; i >= 0; i -= 1) {
        if (openTags[i] === name) {
          openTags.splice(i);
          break;
        }
      }
      continue;
    }
    const selfClosing = /\/>\s*$/.test(full) || SVG_EMPTY_TAGS.has(name);
    if (!selfClosing) {
      openTags.push(name);
    }
  }

  let closed = body;
  for (let i = openTags.length - 1; i >= 0; i -= 1) {
    closed += `</${openTags[i]}>`;
  }
  if (!/<\/svg>/i.test(closed)) {
    closed += "</svg>";
  }
  return closed;
}

function extractSvgMarkup(
  source: string,
  options?: { allowIncomplete?: boolean },
): string | null {
  const complete = extractCompleteSvgMarkup(source);
  if (complete) return complete;

  if (options?.allowIncomplete) {
    return balanceIncompleteSvg(source);
  }

  const trimmed = source.trim();
  if (
    /^(\s*<\?xml[\s\S]*?\?>)?(\s*<!DOCTYPE[\s\S]*?>)?\s*<svg\b/i.test(trimmed)
  ) {
    return trimmed;
  }
  return null;
}

function sanitizeSvgElement(svgMarkup: string): SVGElement {
  const doc = new DOMParser().parseFromString(svgMarkup, "image/svg+xml");
  const parseError = doc.querySelector("parsererror");
  if (parseError) {
    throw new Error("Invalid SVG markup");
  }
  const root = doc.documentElement;
  if (!root || root.tagName.toLowerCase() !== "svg") {
    throw new Error("No <svg> root found");
  }

  for (const el of Array.from(
    root.querySelectorAll("script, foreignObject, foreignobject"),
  )) {
    el.remove();
  }

  for (const el of Array.from(root.querySelectorAll("*"))) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const value = attr.value.trim().toLowerCase();
      if (name.startsWith("on") || value.startsWith("javascript:")) {
        el.removeAttribute(attr.name);
      }
    }
  }

  return document.importNode(root, true) as unknown as SVGElement;
}

function buildSvgCard(
  source: string,
  svgMarkup: string,
  options?: { streaming?: boolean },
): HTMLElement {
  const card = document.createElement("div");
  card.className = [
    "content-card",
    "content-card-code",
    "content-card-svg",
    options?.streaming ? "is-streaming" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const header = createCodeCardHeader({
    label: options?.streaming ? t("SVG · streaming") : t("SVG"),
    icon: SvgCardIcon,
    copyText: source,
    copyAriaLabel: "Copy SVG source",
  });

  const body = document.createElement("div");
  body.className = "content-card-svg-body";

  const wrap = document.createElement("div");
  wrap.className = "content-card-svg-preview";
  wrap.append(sanitizeSvgElement(svgMarkup));
  body.append(wrap);

  card.append(header, body);
  return card;
}

function buildSvgErrorCard(source: string, message: string): HTMLElement {
  const card = document.createElement("div");
  card.className = "content-card content-card-code content-card-svg";

  const header = createCodeCardHeader({ label: t("SVG"), icon: SvgCardIcon });

  const body = document.createElement("div");
  body.className = "content-card-svg-body";

  const error = document.createElement("p");
  error.className = "content-card-svg-status is-error";
  error.textContent = t("Failed to render SVG: {message}", { message: message });

  const pre = document.createElement("pre");
  pre.className = "content-card-svg-source";
  pre.textContent = source;

  body.append(error, pre);
  card.append(header, body);
  return card;
}

const lastGoodStreamingMarkup = new Map<string, string>();
const LAST_GOOD_STREAMING_LIMIT = 8;

function streamingOpenTagKey(source: string): string | null {
  const match = source.match(/<svg\b[^>\n]*>/i);
  return match?.[0] ?? null;
}

function rememberStreamingMarkup(source: string, markup: string): void {
  const key = streamingOpenTagKey(source) ?? streamingOpenTagKey(markup);
  if (!key) return;
  if (
    lastGoodStreamingMarkup.size >= LAST_GOOD_STREAMING_LIMIT &&
    !lastGoodStreamingMarkup.has(key)
  ) {
    const first = lastGoodStreamingMarkup.keys().next().value;
    if (first) lastGoodStreamingMarkup.delete(first);
  }
  lastGoodStreamingMarkup.set(key, markup);
}

function lastStreamingMarkup(source: string): string | null {
  const key = streamingOpenTagKey(source);
  if (!key) return null;
  return lastGoodStreamingMarkup.get(key) ?? null;
}

export function renderSvgCard(
  source: string,
  options?: RenderSvgCardOptions,
): HTMLElement {
  const streaming = options?.streaming === true;
  const markup = extractSvgMarkup(source, { allowIncomplete: streaming });
  if (!markup) {
    if (streaming) {
      const prev = lastStreamingMarkup(source);
      if (prev) {
        try {
          return buildSvgCard(source, prev, { streaming: true });
        } catch {
        }
      }
      return createPendingHint();
    }
    return buildSvgErrorCard(source, "No <svg> root found.");
  }
  try {
    const card = buildSvgCard(source, markup, { streaming });
    if (streaming) rememberStreamingMarkup(source, markup);
    return card;
  } catch (err) {
    if (streaming) {
      const prev = lastStreamingMarkup(source);
      if (prev) {
        try {
          return buildSvgCard(source, prev, { streaming: true });
        } catch {
        }
      }
      return createPendingHint();
    }
    const message = err instanceof Error ? err.message : String(err);
    return buildSvgErrorCard(source, message);
  }
}
