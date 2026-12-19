import { DEMO_ANNOTATE_MSG } from "../shared/demoAnnotateProtocol.js";

export const DEMO_ANNOTATE_SCRIPT_ATTR = "data-larry-demo-annotate";

const BRIDGE_SCRIPT_BODY = `(() => {
  const MSG = ${JSON.stringify(DEMO_ANNOTATE_MSG)};
  if (window.__larryDemoAnnotateInstalled) return;
  window.__larryDemoAnnotateInstalled = true;

  const STYLE_ID = "larry-demo-annotate-style";
  const OVERLAY_ID = "larry-demo-annotate-overlay";
  let active = false;
  let theme = "dark";
  let marks = [];
  let draftBox = null;
  let dragging = null;
  let activeTrackId = null;

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = [
      "html[data-larry-anno-active='1'], html[data-larry-anno-active='1'] * { cursor: crosshair !important; user-select: none !important; -webkit-user-select: none !important; }",
      "#" + OVERLAY_ID + " { position: absolute; left: 0; top: 0; width: 0; height: 0; pointer-events: none; z-index: 2147483640; font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', sans-serif; }",
      "#" + OVERLAY_ID + "[data-hidden='1'] { visibility: hidden !important; }",
      ".larry-anno-hover { position: absolute; border: 0; border-radius: 8px; background: rgba(255,255,255,0.08); pointer-events: none; transition: left 40ms linear, top 40ms linear, width 40ms linear, height 40ms linear; }",
      "#" + OVERLAY_ID + "[data-theme='light'] .larry-anno-hover { background: rgba(0,107,214,0.09); }",
      ".larry-anno-hover-tag { position: absolute; left: 0; bottom: calc(100% + 5px); padding: 2px 7px; border-radius: 5px; background: #262626; border: 1px solid rgba(255,255,255,0.1); color: #e8e8e8; font: 500 10.5px/1.25 SFMono-Regular, Menlo, Consolas, ui-monospace, monospace; white-space: nowrap; max-width: 220px; overflow: hidden; text-overflow: ellipsis; box-shadow: 0 2px 8px rgba(0,0,0,0.28); }",
      "#" + OVERLAY_ID + "[data-theme='light'] .larry-anno-hover-tag { background: #17202b; border-color: transparent; color: #ffffff; }",
      ".larry-anno-hover-tag.is-below { bottom: auto; top: calc(100% + 5px); }",
      ".larry-anno-drag { position: absolute; border: 0; border-radius: 8px; background: rgba(255,255,255,0.10); box-shadow: inset 0 0 0 1px rgba(255,255,255,0.16); pointer-events: none; }",
      "#" + OVERLAY_ID + "[data-theme='light'] .larry-anno-drag { background: rgba(0,107,214,0.11); box-shadow: inset 0 0 0 1px rgba(0,107,214,0.22); }",
      ".larry-anno-mark, .larry-anno-draft { position: absolute; border: 0; border-radius: 8px; background: rgba(255,255,255,0.09); pointer-events: none; transition: background-color 160ms ease; }",
      "#" + OVERLAY_ID + "[data-theme='light'] .larry-anno-mark, #" + OVERLAY_ID + "[data-theme='light'] .larry-anno-draft { background: rgba(0,107,214,0.10); }",
      "@keyframes larry-anno-pulse-dark { 0%, 100% { background: rgba(255,255,255,0.08); box-shadow: inset 0 0 0 1px rgba(255,255,255,0.12), 0 0 0 0 rgba(255,255,255,0); } 50% { background: rgba(255,255,255,0.22); box-shadow: inset 0 0 0 1px rgba(255,255,255,0.34), 0 0 0 4px rgba(255,255,255,0.07); } }",
      "@keyframes larry-anno-pulse-light { 0%, 100% { background: rgba(0,107,214,0.09); box-shadow: inset 0 0 0 1px rgba(0,107,214,0.14), 0 0 0 0 rgba(0,107,214,0); } 50% { background: rgba(0,107,214,0.22); box-shadow: inset 0 0 0 1px rgba(0,107,214,0.34), 0 0 0 4px rgba(0,107,214,0.08); } }",
      ".larry-anno-mark.is-selected, .larry-anno-draft { animation: larry-anno-pulse-dark 1.5s ease-in-out infinite; }",
      "#" + OVERLAY_ID + "[data-theme='light'] .larry-anno-mark.is-selected, #" + OVERLAY_ID + "[data-theme='light'] .larry-anno-draft { animation: larry-anno-pulse-light 1.5s ease-in-out infinite; }",
      ".larry-anno-pin { position: absolute; top: -9px; left: -9px; width: 20px; height: 20px; border-radius: 50%; border: 1.5px solid #141414; background: #e8e8e8; color: #141414; font: 700 10.5px/1 -apple-system, BlinkMacSystemFont, sans-serif; display: inline-flex; align-items: center; justify-content: center; box-shadow: 0 2px 6px rgba(0,0,0,0.34); pointer-events: auto; cursor: pointer !important; padding: 0; transition: transform 120ms ease; }",
      "#" + OVERLAY_ID + "[data-theme='light'] .larry-anno-pin { border-color: #ffffff; background: #17202b; color: #ffffff; }",
      ".larry-anno-pin:hover { transform: scale(1.12); }",
      "@media (prefers-reduced-motion: reduce) { .larry-anno-mark.is-selected, .larry-anno-draft { animation: none; } }"
    ].join("\\n");
    (document.head || document.documentElement).appendChild(style);
  }

  let overlay, hoverEl, hoverTagEl, dragEl, draftEl, marksHost;
  function ensureOverlay() {
    ensureStyle();
    if (overlay && overlay.isConnected) return overlay;
    overlay = document.getElementById(OVERLAY_ID);
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.id = OVERLAY_ID;
      overlay.dataset.theme = theme;

      hoverEl = document.createElement("div");
      hoverEl.className = "larry-anno-hover";
      hoverEl.hidden = true;
      hoverTagEl = document.createElement("span");
      hoverTagEl.className = "larry-anno-hover-tag";
      hoverEl.appendChild(hoverTagEl);

      dragEl = document.createElement("div");
      dragEl.className = "larry-anno-drag";
      dragEl.hidden = true;

      draftEl = document.createElement("div");
      draftEl.className = "larry-anno-draft";
      draftEl.hidden = true;

      marksHost = document.createElement("div");
      overlay.append(hoverEl, dragEl, draftEl, marksHost);
      (document.body || document.documentElement).appendChild(overlay);
    }
    return overlay;
  }

  function docScrollX() {
    return window.scrollX || document.documentElement.scrollLeft || 0;
  }
  function docScrollY() {
    return window.scrollY || document.documentElement.scrollTop || 0;
  }
  function viewportSize() {
    return {
      viewportW: Math.max(1, Math.round(document.documentElement.clientWidth || window.innerWidth || 1)),
      viewportH: Math.max(1, Math.round(document.documentElement.clientHeight || window.innerHeight || 1)),
    };
  }
  function cssEscape(value) {
    if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
    return String(value).replace(/([^a-zA-Z0-9_-])/g, "\\\\$1");
  }
  function buildSelector(el) {
    if (!el || el.nodeType !== 1) return "";
    const customName = el.getAttribute("data-anno-name") || el.getAttribute("oai-annotatable");
    if (customName) return el.tagName.toLowerCase() + '[data-anno-name="' + customName.replace(/"/g, '\\\\"') + '"]';
    if (el.id) return "#" + cssEscape(el.id);
    const parts = [];
    let cur = el;
    let depth = 0;
    while (cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement && depth < 4) {
      let seg = cur.tagName.toLowerCase();
      const cls = Array.from(cur.classList || []).filter((c) => c && !c.startsWith("larry-anno-")).slice(0, 2);
      if (cls.length) seg += "." + cls.map(cssEscape).join(".");
      const parent = cur.parentElement;
      if (parent) {
        const sameTag = Array.from(parent.children).filter((ch) => ch.tagName === cur.tagName);
        if (sameTag.length > 1) {
          seg += ":nth-of-type(" + (sameTag.indexOf(cur) + 1) + ")";
        }
      }
      parts.unshift(seg);
      cur = parent;
      depth += 1;
    }
    return parts.join(" > ") || el.tagName.toLowerCase();
  }
  function shortLabel(el) {
    const customName = el.getAttribute("data-anno-name") || el.getAttribute("oai-annotatable");
    if (customName) return customName;
    if (el.id) return "#" + el.id;
    const tag = el.tagName.toLowerCase();
    const cls = Array.from(el.classList || []).filter((c) => c && !c.startsWith("larry-anno-"))[0];
    return cls ? tag + "." + cls : tag;
  }
  function extractMeta(el) {
    const r = el.getBoundingClientRect();
    const sx = docScrollX();
    const sy = docScrollY();
    const cs = getComputedStyle(el);
    const rawText = (el.textContent || "").replace(/\\s+/g, " ").trim();
    const text = rawText.length > 64 ? rawText.slice(0, 64) + "…" : rawText;
    const rawHtml = (el.outerHTML || "").replace(/\\s+/g, " ").trim();
    const outerHtml = rawHtml.length > 220 ? rawHtml.slice(0, 220) + "…" : rawHtml;
    const { viewportW, viewportH } = viewportSize();
    const rect = {
      x: Math.round(r.left + sx),
      y: Math.round(r.top + sy),
      w: Math.max(4, Math.round(r.width)),
      h: Math.max(4, Math.round(r.height)),
    };
    const viewportRect = {
      x: Math.round(r.left),
      y: Math.round(r.top),
      w: rect.w,
      h: rect.h,
    };
    return {
      rect,
      normRect: { xRatio: rect.x / viewportW, wRatio: rect.w / viewportW },
      viewportRect,
      scrollTop: Math.round(sy),
      viewportW,
      viewportH,
      selector: buildSelector(el),
      label: shortLabel(el),
      tag: el.tagName.toLowerCase(),
      text,
      outerHtml,
      styles: {
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        color: cs.color,
        backgroundColor: cs.backgroundColor,
        borderRadius: cs.borderRadius,
        padding: cs.padding,
      },
    };
  }
  function findEnclosed(rect) {
    const sx = docScrollX();
    const sy = docScrollY();
    const hits = [];
    const nodes = document.querySelectorAll("button, a, input, select, h1, h2, h3, h4, img, canvas, svg, [data-anno-name], [oai-annotatable]");
    for (const node of nodes) {
      if (overlay && overlay.contains(node)) continue;
      const nr = node.getBoundingClientRect();
      const nx = nr.left + sx;
      const ny = nr.top + sy;
      const ox = Math.max(0, Math.min(rect.x + rect.w, nx + nr.width) - Math.max(rect.x, nx));
      const oy = Math.max(0, Math.min(rect.y + rect.h, ny + nr.height) - Math.max(rect.y, ny));
      if (ox * oy > 50) {
        const lbl = shortLabel(node);
        if (!hits.includes(lbl)) hits.push(lbl);
        if (hits.length >= 4) break;
      }
    }
    return hits;
  }
  function pickTarget(clientX, clientY) {
    const list = document.elementsFromPoint(clientX, clientY);
    for (const el of list) {
      if (overlay && overlay.contains(el)) continue;
      if (el === document.documentElement || el === document.body) continue;
      return el;
    }
    return null;
  }
  function resolveMarkRect(m) {
    const { viewportW } = viewportSize();
    if (m.kind === "element" && m.selector) {
      try {
        const el = document.querySelector(m.selector);
        if (el && (!overlay || !overlay.contains(el))) {
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) {
            return {
              x: Math.round(r.left + docScrollX()),
              y: Math.round(r.top + docScrollY()),
              w: Math.round(r.width),
              h: Math.round(r.height),
            };
          }
        }
      } catch {}
    }
    if (m.normRect && typeof m.normRect.xRatio === "number" && typeof m.normRect.wRatio === "number") {
      return {
        x: Math.round(m.normRect.xRatio * viewportW),
        y: m.rect.y,
        w: Math.round(m.normRect.wRatio * viewportW),
        h: m.rect.h,
      };
    }
    return m.rect;
  }
  function toViewportRect(docRect) {
    return {
      x: Math.round(docRect.x - docScrollX()),
      y: Math.round(docRect.y - docScrollY()),
      w: docRect.w,
      h: docRect.h,
    };
  }
  function renderMarks() {
    ensureOverlay();
    overlay.dataset.theme = theme;
    marksHost.replaceChildren();
    for (const m of marks) {
      const box = resolveMarkRect(m);
      const el = document.createElement("div");
      el.className = "larry-anno-mark" + (m.selected ? " is-selected" : "");
      el.dataset.annoId = m.id;
      el.style.left = box.x + "px";
      el.style.top = box.y + "px";
      el.style.width = box.w + "px";
      el.style.height = box.h + "px";

      const pin = document.createElement("button");
      pin.type = "button";
      pin.className = "larry-anno-pin";
      pin.textContent = String(m.number);
      pin.title = m.comment ? m.label + ": " + m.comment : m.label;
      if (box.x < 12) pin.style.left = "2px";
      if (box.y < 12) pin.style.top = "2px";
      pin.addEventListener("pointerdown", (ev) => {
        ev.stopPropagation();
      }, true);
      pin.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const latest = resolveMarkRect(m);
        activeTrackId = m.id;
        window.parent.postMessage({
          type: MSG.pinClicked,
          id: m.id,
          rect: latest,
          viewportRect: toViewportRect(latest),
          scrollTop: Math.round(docScrollY()),
        }, "*");
      });
      el.appendChild(pin);
      marksHost.appendChild(el);
    }
  }
  function renderDraftBox() {
    ensureOverlay();
    if (!draftBox) {
      draftEl.hidden = true;
      return;
    }
    draftEl.hidden = false;
    draftEl.style.left = draftBox.x + "px";
    draftEl.style.top = draftBox.y + "px";
    draftEl.style.width = draftBox.w + "px";
    draftEl.style.height = draftBox.h + "px";
  }

  document.addEventListener("pointermove", (e) => {
    if (!active) return;
    ensureOverlay();
    if (dragging) {
      const cx = Math.max(0, e.clientX + docScrollX());
      const cy = Math.max(0, e.clientY + docScrollY());
      const dx = Math.abs(cx - dragging.startX);
      const dy = Math.abs(cy - dragging.startY);
      if (dx > 8 || dy > 8) {
        dragging.isBox = true;
        hoverEl.hidden = true;
        const x = Math.min(dragging.startX, cx);
        const y = Math.min(dragging.startY, cy);
        const w = Math.abs(cx - dragging.startX);
        const h = Math.abs(cy - dragging.startY);
        dragging.rect = { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
        dragEl.hidden = false;
        dragEl.style.left = x + "px";
        dragEl.style.top = y + "px";
        dragEl.style.width = w + "px";
        dragEl.style.height = h + "px";
      }
      return;
    }
    if (draftBox) {
      hoverEl.hidden = true;
      return;
    }
    const target = pickTarget(e.clientX, e.clientY);
    if (!target) {
      hoverEl.hidden = true;
      return;
    }
    const meta = extractMeta(target);
    hoverEl.hidden = false;
    hoverEl.style.left = meta.rect.x + "px";
    hoverEl.style.top = meta.rect.y + "px";
    hoverEl.style.width = meta.rect.w + "px";
    hoverEl.style.height = meta.rect.h + "px";
    hoverTagEl.textContent = meta.label;
    hoverTagEl.classList.toggle("is-below", meta.viewportRect.y < 28);
  }, true);

  document.addEventListener("pointerleave", () => {
    if (hoverEl && !dragging) hoverEl.hidden = true;
  }, true);

  document.addEventListener("pointerdown", (e) => {
    if (!active || e.button !== 0) return;
    if (e.target && e.target.closest && e.target.closest(".larry-anno-pin")) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    dragging = {
      startX: e.clientX + docScrollX(),
      startY: e.clientY + docScrollY(),
      isBox: false,
      rect: null,
    };
  }, true);

  document.addEventListener("pointerup", (e) => {
    if (!active || !dragging) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const d = dragging;
    dragging = null;
    if (dragEl) dragEl.hidden = true;
    if (hoverEl) hoverEl.hidden = true;

    if (d.isBox && d.rect && d.rect.w >= 12 && d.rect.h >= 12) {
      const { viewportW, viewportH } = viewportSize();
      activeTrackId = null;
      window.parent.postMessage({
        type: MSG.picked,
        kind: "region",
        rect: d.rect,
        normRect: { xRatio: d.rect.x / viewportW, wRatio: d.rect.w / viewportW },
        viewportRect: toViewportRect(d.rect),
        scrollTop: Math.round(docScrollY()),
        viewportW,
        viewportH,
        selector: "region(" + d.rect.x + "," + d.rect.y + "," + d.rect.w + "x" + d.rect.h + ")",
        label: "Region " + d.rect.w + "×" + d.rect.h,
        tag: "region",
        enclosedLabels: findEnclosed(d.rect),
      }, "*");
      return;
    }

    const target = pickTarget(e.clientX, e.clientY);
    if (!target) return;
    const meta = extractMeta(target);
    activeTrackId = null;
    window.parent.postMessage({
      type: MSG.picked,
      kind: "element",
      ...meta,
    }, "*");
  }, true);

  document.addEventListener("click", (e) => {
    if (!active) return;
    if (e.target && e.target.closest && e.target.closest(".larry-anno-pin")) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && (active || draftBox || activeTrackId)) {
      window.parent.postMessage({ type: MSG.escape }, "*");
    }
  }, true);

  window.addEventListener("scroll", () => {
    let activeViewportRect = null;
    if (draftBox) {
      activeViewportRect = toViewportRect(draftBox);
    } else if (activeTrackId) {
      const found = marks.find((m) => m.id === activeTrackId);
      if (found) activeViewportRect = toViewportRect(resolveMarkRect(found));
    }
    window.parent.postMessage({
      type: MSG.scroll,
      scrollTop: Math.round(docScrollY()),
      ...(activeViewportRect ? { activeViewportRect } : {}),
    }, "*");
  }, { passive: true });

  window.addEventListener("resize", () => {
    if (marks.length > 0) renderMarks();
  });

  window.addEventListener("message", (e) => {
    const data = e.data;
    if (!data || typeof data !== "object" || typeof data.type !== "string") return;
    if (data.type === MSG.setMode) {
      active = data.active === true;
      if (data.theme === "light" || data.theme === "dark") theme = data.theme;
      document.documentElement.dataset.larryAnnoActive = active ? "1" : "0";
      ensureOverlay();
      overlay.dataset.theme = theme;
      if (!active) {
        if (hoverEl) hoverEl.hidden = true;
        if (dragEl) dragEl.hidden = true;
        dragging = null;
      }
    } else if (data.type === MSG.syncMarks) {
      marks = Array.isArray(data.marks) ? data.marks : [];
      if (data.theme === "light" || data.theme === "dark") theme = data.theme;
      activeTrackId = marks.find((m) => m.selected)?.id || null;
      renderMarks();
    } else if (data.type === MSG.setDraftBox) {
      draftBox = data.rect || null;
      if (data.theme === "light" || data.theme === "dark") theme = data.theme;
      renderDraftBox();
    } else if (data.type === MSG.setOverlayHidden) {
      ensureOverlay();
      overlay.dataset.hidden = data.hidden ? "1" : "0";
      window.parent.postMessage({
        type: MSG.overlayVisibility,
        requestId: data.requestId || "",
        hidden: Boolean(data.hidden),
      }, "*");
    } else if (data.type === MSG.scrollTo) {
      const target = marks.find((m) => m.id === data.id);
      if (target) {
        const box = resolveMarkRect(target);
        window.scrollTo({ top: Math.max(0, box.y - 72), behavior: "smooth" });
      }
    } else if (data.type === MSG.resolveRects) {
      const resolved = {};
      for (const m of marks) {
        resolved[m.id] = resolveMarkRect(m);
      }
      window.parent.postMessage({
        type: MSG.resolvedRects,
        requestId: data.requestId || "",
        rects: resolved,
        scrollTop: Math.round(docScrollY()),
        ...viewportSize(),
      }, "*");
    }
  });

  function postReady() {
    window.parent.postMessage({
      type: MSG.ready,
      scrollTop: Math.round(docScrollY()),
      ...viewportSize(),
    }, "*");
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", postReady, { once: true });
  } else {
    postReady();
  }
})();`;

export function injectDemoAnnotateBridge(html: string): string {
  if (html.includes(DEMO_ANNOTATE_SCRIPT_ATTR)) return html;
  const tag = `<script ${DEMO_ANNOTATE_SCRIPT_ATTR}="1">${BRIDGE_SCRIPT_BODY}</script>`;
  const bodyClose = html.search(/<\/body\s*>/i);
  if (bodyClose >= 0) {
    return `${html.slice(0, bodyClose)}${tag}${html.slice(bodyClose)}`;
  }
  const htmlClose = html.search(/<\/html\s*>/i);
  if (htmlClose >= 0) {
    return `${html.slice(0, htmlClose)}${tag}${html.slice(htmlClose)}`;
  }
  return `${html}\n${tag}`;
}
