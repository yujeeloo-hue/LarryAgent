import { X } from "lucide";
import { createLucideIcon } from "../../../ui/originalIcons.js";
import type { DemoAnnotationRect } from "../../../../../session/demoAnnotations.js";
import { currentAnnotationTheme } from "../demoAnnotationStore.js";

const SHADOW_DEFS_ID = "larry-demo-anno-shadow-defs";
const SHADOW_DARK_ID = "larryAnnoPopShadowDark";
const SHADOW_LIGHT_ID = "larryAnnoPopShadowLight";
const POPOVER_ARROW_HEIGHT = 8;
const POPOVER_ARROW_HALF = 8;
const POPOVER_RADIUS = 11;

function createSvgElement(
  tag: string,
  attrs: Record<string, string> = {},
): SVGElement {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attrs)) {
    el.setAttribute(key, value);
  }
  return el;
}

function buildShadowFilterElement(
  id: string,
  color: string,
  ambientOpacity: number,
  contactOpacity: number,
): SVGElement {
  // Build each shadow pass explicitly from SourceAlpha (never chained <feDropShadow>,
  // which re-composites SourceGraphic and doubles up shadow opacity) and knock out
  // the interior so the frosted glass remains cleanly translucent.
  const filter = createSvgElement("filter", {
    id,
    x: "-60%",
    y: "-60%",
    width: "220%",
    height: "220%",
    "color-interpolation-filters": "sRGB",
  });
  const merge = createSvgElement("feMerge", { result: "merged" });
  merge.append(
    createSvgElement("feMergeNode", { in: "s1" }),
    createSvgElement("feMergeNode", { in: "s2" }),
  );
  filter.append(
    createSvgElement("feGaussianBlur", {
      in: "SourceAlpha",
      stdDeviation: "11",
      result: "b1",
    }),
    createSvgElement("feOffset", { in: "b1", dx: "0", dy: "8", result: "o1" }),
    createSvgElement("feFlood", {
      "flood-color": color,
      "flood-opacity": String(ambientOpacity),
      result: "c1",
    }),
    createSvgElement("feComposite", {
      in: "c1",
      in2: "o1",
      operator: "in",
      result: "s1",
    }),
    createSvgElement("feGaussianBlur", {
      in: "SourceAlpha",
      stdDeviation: "3.5",
      result: "b2",
    }),
    createSvgElement("feOffset", { in: "b2", dx: "0", dy: "2", result: "o2" }),
    createSvgElement("feFlood", {
      "flood-color": color,
      "flood-opacity": String(contactOpacity),
      result: "c2",
    }),
    createSvgElement("feComposite", {
      in: "c2",
      in2: "o2",
      operator: "in",
      result: "s2",
    }),
    merge,
    createSvgElement("feComposite", {
      in: "merged",
      in2: "SourceAlpha",
      operator: "out",
    }),
  );
  return filter;
}

function ensureShadowFilterDefs(): void {
  if (typeof document === "undefined" || !document.body) return;
  if (document.getElementById(SHADOW_DEFS_ID)) return;
  const svg = createSvgElement("svg", {
    id: SHADOW_DEFS_ID,
    width: "0",
    height: "0",
    "aria-hidden": "true",
  });
  svg.style.position = "absolute";
  svg.style.pointerEvents = "none";
  const defs = createSvgElement("defs");
  defs.append(
    buildShadowFilterElement(SHADOW_DARK_ID, "#000000", 0.34, 0.2),
    buildShadowFilterElement(SHADOW_LIGHT_ID, "#123456", 0.14, 0.08),
  );
  svg.append(defs);
  document.body.append(svg);
}

export function buildSpeechBubblePath(
  w: number,
  h: number,
  ax: number,
  placement: "top" | "bottom",
  inset: number,
): string {
  const r = Math.max(4, POPOVER_RADIUS - inset);
  const ah = POPOVER_ARROW_HEIGHT;
  const half = POPOVER_ARROW_HALF;
  const x0 = inset;
  const x1 = Math.max(x0 + r * 2, w - inset);
  const cx = Math.max(r + half + 4, Math.min(w - r - half - 4, ax));

  if (placement === "bottom") {
    const y0 = ah + inset;
    const y1 = Math.max(y0 + r * 2, h - inset);
    const tipY = Math.max(0.5, inset);
    return [
      `M ${x0 + r} ${y0}`,
      `L ${cx - half} ${y0}`,
      `Q ${cx - half + 2.2} ${y0} ${cx - 1.4} ${tipY + 1.2}`,
      `Q ${cx} ${tipY} ${cx + 1.4} ${tipY + 1.2}`,
      `Q ${cx + half - 2.2} ${y0} ${cx + half} ${y0}`,
      `L ${x1 - r} ${y0}`,
      `A ${r} ${r} 0 0 1 ${x1} ${y0 + r}`,
      `L ${x1} ${y1 - r}`,
      `A ${r} ${r} 0 0 1 ${x1 - r} ${y1}`,
      `L ${x0 + r} ${y1}`,
      `A ${r} ${r} 0 0 1 ${x0} ${y1 - r}`,
      `L ${x0} ${y0 + r}`,
      `A ${r} ${r} 0 0 1 ${x0 + r} ${y0}`,
      "Z",
    ].join(" ");
  }

  const y0 = inset;
  const y1 = Math.max(y0 + r * 2, h - ah - inset);
  const tipY = h - Math.max(0.5, inset);
  return [
    `M ${x0 + r} ${y0}`,
    `L ${x1 - r} ${y0}`,
    `A ${r} ${r} 0 0 1 ${x1} ${y0 + r}`,
    `L ${x1} ${y1 - r}`,
    `A ${r} ${r} 0 0 1 ${x1 - r} ${y1}`,
    `L ${cx + half} ${y1}`,
    `Q ${cx + half - 2.2} ${y1} ${cx + 1.4} ${tipY - 1.2}`,
    `Q ${cx} ${tipY} ${cx - 1.4} ${tipY - 1.2}`,
    `Q ${cx - half + 2.2} ${y1} ${cx - half} ${y1}`,
    `L ${x0 + r} ${y1}`,
    `A ${r} ${r} 0 0 1 ${x0} ${y1 - r}`,
    `L ${x0} ${y0 + r}`,
    `A ${r} ${r} 0 0 1 ${x0 + r} ${y0}`,
    "Z",
  ].join(" ");
}

export function buildSpeechBubbleArrowPath(
  w: number,
  h: number,
  ax: number,
  placement: "top" | "bottom",
): string {
  const r = POPOVER_RADIUS;
  const ah = POPOVER_ARROW_HEIGHT;
  const half = POPOVER_ARROW_HALF;
  const cx = Math.max(r + half + 4, Math.min(w - r - half - 4, ax));

  if (placement === "bottom") {
    const y0 = ah;
    const tipY = 0.5;
    return [
      `M ${cx - half} ${y0}`,
      `Q ${cx - half + 2.2} ${y0} ${cx - 1.4} ${tipY + 1.2}`,
      `Q ${cx} ${tipY} ${cx + 1.4} ${tipY + 1.2}`,
      `Q ${cx + half - 2.2} ${y0} ${cx + half} ${y0}`,
      "Z",
    ].join(" ");
  }

  const y1 = Math.max(r * 2, h - ah);
  const tipY = h - 0.5;
  return [
    `M ${cx + half} ${y1}`,
    `Q ${cx + half - 2.2} ${y1} ${cx + 1.4} ${tipY - 1.2}`,
    `Q ${cx} ${tipY} ${cx - 1.4} ${tipY - 1.2}`,
    `Q ${cx - half + 2.2} ${y1} ${cx - half} ${y1}`,
    "Z",
  ].join(" ");
}

export type DemoAnnotationPopoverOpenConfig = {
  mode: "new" | "edit";
  number: number;
  label: string;
  viewportRect: DemoAnnotationRect;
  initialComment?: string;
  onCommit: (comment: string) => void;
  onDelete?: () => void;
  onClose: () => void;
};

export type DemoAnnotationPopoverController = {
  root: HTMLElement;
  isOpen: () => boolean;
  open: (cfg: DemoAnnotationPopoverOpenConfig) => void;
  reposition: (viewportRect: DemoAnnotationRect) => void;
  syncShape: () => void;
  close: (notify?: boolean) => void;
  destroy: () => void;
};

export function createDemoAnnotationPopover(
  hostPreview: HTMLElement,
): DemoAnnotationPopoverController {
  ensureShadowFilterDefs();

  const root = document.createElement("div");
  root.className = "content-card-demo-anno-popover";
  root.dataset.placement = "bottom";
  root.hidden = true;

  const shadowSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  shadowSvg.setAttribute("class", "demo-anno-pop-shadow");
  shadowSvg.setAttribute("preserveAspectRatio", "none");
  shadowSvg.setAttribute("aria-hidden", "true");
  const shadowPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
  shadowPath.setAttribute("fill", "#000");
  shadowSvg.append(shadowPath);

  const glassEl = document.createElement("div");
  glassEl.className = "demo-anno-pop-glass";
  glassEl.setAttribute("aria-hidden", "true");

  const arrowFillSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  arrowFillSvg.setAttribute("class", "demo-anno-pop-arrow-fill");
  arrowFillSvg.setAttribute("preserveAspectRatio", "none");
  arrowFillSvg.setAttribute("aria-hidden", "true");
  const arrowFillPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
  arrowFillSvg.append(arrowFillPath);

  const outlineSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  outlineSvg.setAttribute("class", "demo-anno-pop-outline");
  outlineSvg.setAttribute("preserveAspectRatio", "none");
  outlineSvg.setAttribute("aria-hidden", "true");
  const outlinePath = document.createElementNS("http://www.w3.org/2000/svg", "path");
  outlineSvg.append(outlinePath);

  const content = document.createElement("div");
  content.className = "demo-anno-pop-content";

  const head = document.createElement("div");
  head.className = "demo-anno-pop-head";

  const target = document.createElement("div");
  target.className = "demo-anno-pop-target";
  const numEl = document.createElement("span");
  numEl.className = "demo-anno-num-badge";
  const selEl = document.createElement("span");
  selEl.className = "demo-anno-pop-selector";
  target.append(numEl, selEl);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "demo-anno-pop-close action-ghost";
  closeBtn.setAttribute("aria-label", "Close");
  closeBtn.append(createLucideIcon(X, { size: 14 }));

  head.append(target, closeBtn);

  const textarea = document.createElement("textarea");
  textarea.className = "demo-anno-pop-input";
  textarea.placeholder = "Add feedback… (optional)";

  const foot = document.createElement("div");
  foot.className = "demo-anno-pop-foot";

  const deleteBtn = document.createElement("button");
  deleteBtn.type = "button";
  deleteBtn.className = "demo-anno-pop-btn action-danger";
  deleteBtn.textContent = "Delete";
  deleteBtn.hidden = true;

  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "demo-anno-pop-btn action-primary";
  saveBtn.textContent = "Add";

  foot.append(deleteBtn, saveBtn);
  content.append(head, textarea, foot);
  root.append(shadowSvg, glassEl, arrowFillSvg, outlineSvg, content);
  hostPreview.append(root);

  let activeCfg: DemoAnnotationPopoverOpenConfig | null = null;
  let lastArrowX = 134;

  const syncShape = (): void => {
    if (root.hidden) return;
    const w = root.offsetWidth || 268;
    const h = root.offsetHeight || 144;
    if (w <= 0 || h <= 0) return;
    const placement = root.dataset.placement === "top" ? "top" : "bottom";
    const fillPath = buildSpeechBubblePath(w, h, lastArrowX, placement, 0);
    const strokePath = buildSpeechBubblePath(w, h, lastArrowX, placement, 0.5);
    const arrowPath = buildSpeechBubbleArrowPath(w, h, lastArrowX, placement);

    shadowSvg.setAttribute("viewBox", `0 0 ${w} ${h}`);
    shadowPath.setAttribute("d", fillPath);
    shadowPath.setAttribute(
      "filter",
      currentAnnotationTheme() === "light"
        ? `url(#${SHADOW_LIGHT_ID})`
        : `url(#${SHADOW_DARK_ID})`,
    );
    arrowFillSvg.setAttribute("viewBox", `0 0 ${w} ${h}`);
    arrowFillPath.setAttribute("d", arrowPath);
    outlineSvg.setAttribute("viewBox", `0 0 ${w} ${h}`);
    outlinePath.setAttribute("d", strokePath);
  };

  const reposition = (viewportRect: DemoAnnotationRect): void => {
    const vpW = hostPreview.clientWidth || 420;
    const vpH = hostPreview.clientHeight || 360;
    const popW = Math.min(268, Math.max(200, vpW - 20));
    const popH = root.offsetHeight || 144;
    const margin = 10;
    const gap = 3;

    const relTop = viewportRect.y;
    const relBottom = relTop + viewportRect.h;
    const targetCenterX = viewportRect.x + viewportRect.w / 2;

    let left = targetCenterX - popW / 2;
    if (left + popW > vpW - margin) left = vpW - popW - margin;
    if (left < margin) left = margin;

    const spaceBelow = vpH - relBottom - margin;
    const spaceAbove = relTop - margin;
    let placement: "top" | "bottom" = "bottom";
    let top = relBottom + gap;
    if (spaceBelow < popH + gap && spaceAbove > spaceBelow) {
      placement = "top";
      top = Math.max(margin, relTop - popH - gap);
    } else if (top + popH > vpH - margin) {
      top = Math.max(margin, vpH - popH - margin);
    }

    lastArrowX = Math.max(22, Math.min(popW - 22, targetCenterX - left));
    root.dataset.placement = placement;
    root.style.left = `${Math.round(left)}px`;
    root.style.top = `${Math.round(top)}px`;
    syncShape();
  };

  const close = (notify = true): void => {
    if (root.hidden && !activeCfg) return;
    const prev = activeCfg;
    activeCfg = null;
    root.hidden = true;
    if (notify) prev?.onClose();
  };

  const commit = (): void => {
    const cfg = activeCfg;
    if (!cfg) return;
    const text = textarea.value.trim();
    activeCfg = null;
    root.hidden = true;
    cfg.onCommit(text);
  };

  saveBtn.addEventListener("click", commit);
  closeBtn.addEventListener("click", () => close(true));
  deleteBtn.addEventListener("click", () => {
    const cfg = activeCfg;
    if (!cfg) return;
    activeCfg = null;
    root.hidden = true;
    cfg.onDelete?.();
  });
  textarea.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      commit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }
  });

  const resizeObserver =
    typeof ResizeObserver === "function"
      ? new ResizeObserver(() => syncShape())
      : null;
  resizeObserver?.observe(root);

  return {
    root,
    isOpen: () => !root.hidden,
    open: (cfg) => {
      ensureShadowFilterDefs();
      activeCfg = cfg;
      numEl.textContent = String(cfg.number);
      selEl.textContent = cfg.label;
      selEl.title = cfg.label;
      textarea.value = cfg.initialComment ?? "";
      deleteBtn.hidden = cfg.mode !== "edit";
      saveBtn.textContent = cfg.mode === "edit" ? "Save" : "Add";
      root.hidden = false;
      reposition(cfg.viewportRect);
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          if (root.hidden) return;
          syncShape();
          textarea.focus?.({ preventScroll: true });
          textarea.setSelectionRange?.(
            textarea.value.length,
            textarea.value.length,
          );
        });
      }
    },
    reposition,
    syncShape,
    close,
    destroy: () => {
      resizeObserver?.disconnect();
      activeCfg = null;
      root.remove();
    },
  };
}
