import cursorPortal from "../computerUseOverlay/cursorPortal.json";

const OVERLAY_HTML_TEMPLATE = `<!doctype html>
<html lang="en" data-theme="dark" data-mode="idle">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';" />
<style>
  * { box-sizing: border-box; }
  :root {
    --cu-accent-rgb: 0, 229, 255;
  }
  html[data-theme="light"] {
    --cu-accent-rgb: 0, 107, 214;
  }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: transparent !important;
    user-select: none;
    -webkit-user-select: none;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif;
  }

  #stage {
    position: fixed;
    inset: 0;
    overflow: hidden;
  }

  html[data-mode="agent"] #stage {
    cursor: not-allowed;
  }
  html[data-mode="annotate"] #stage {
    cursor: crosshair;
  }

  /* ── Apple Intelligence-style edge aurora during Agent Control ── */
  #agent-frame {
    position: fixed;
    inset: 0;
    pointer-events: none;
    opacity: 0;
    border-radius: var(--cu-frame-radius, 6px);
    overflow: hidden;
    transition: opacity 320ms ease;
    z-index: 25;
  }
  html[data-mode="agent"] #agent-frame {
    opacity: 1;
    animation: aiEdgeTint 5.4s ease-in-out infinite;
  }
  .ai-blob {
    position: absolute;
    border-radius: 999px;
    pointer-events: none;
    filter: blur(24px);
    will-change: transform, opacity;
  }
  .ai-blob.b1 {
    left: -52px; top: -52px; width: 220px; height: 162px;
    background: radial-gradient(circle, rgba(168, 85, 247, 0.36) 0%, rgba(192, 132, 252, 0.14) 45%, transparent 70%);
  }
  .ai-blob.b2 {
    left: 26%; top: -64px; width: 320px; height: 124px;
    background: radial-gradient(circle, rgba(244, 114, 182, 0.34) 0%, rgba(217, 70, 239, 0.13) 46%, transparent 72%);
  }
  .ai-blob.b3 {
    right: -62px; top: 14%; width: 128px; height: 290px;
    background: radial-gradient(circle, rgba(141, 153, 255, 0.34) 0%, rgba(188, 130, 243, 0.13) 45%, transparent 72%);
  }
  .ai-blob.b4 {
    right: -48px; bottom: -56px; width: 260px; height: 148px;
    background: radial-gradient(circle, rgba(236, 72, 153, 0.36) 0%, rgba(245, 185, 234, 0.15) 45%, transparent 70%);
  }
  .ai-blob.b5 {
    left: 8%; bottom: -66px; width: 320px; height: 128px;
    background: radial-gradient(circle, rgba(217, 70, 239, 0.33) 0%, rgba(168, 85, 247, 0.13) 46%, transparent 72%);
  }
  .ai-blob.b6 {
    left: -62px; top: 26%; width: 128px; height: 270px;
    background: radial-gradient(circle, rgba(255, 103, 120, 0.30) 0%, rgba(236, 72, 153, 0.12) 46%, transparent 72%);
  }
  html[data-mode="agent"] .ai-blob.b1 { animation: aiDrift1 6.2s ease-in-out infinite alternate; }
  html[data-mode="agent"] .ai-blob.b2 { animation: aiDrift2 5.4s ease-in-out infinite alternate; }
  html[data-mode="agent"] .ai-blob.b3 { animation: aiDrift3 6.8s ease-in-out infinite alternate; }
  html[data-mode="agent"] .ai-blob.b4 { animation: aiDrift4 5.9s ease-in-out infinite alternate; }
  html[data-mode="agent"] .ai-blob.b5 { animation: aiDrift5 7.3s ease-in-out infinite alternate; }
  html[data-mode="agent"] .ai-blob.b6 { animation: aiDrift6 6.5s ease-in-out infinite alternate; }
  html[data-theme="light"] .ai-blob {
    filter: blur(22px);
    opacity: 0.72;
  }
  @keyframes aiEdgeTint {
    0%, 100% {
      box-shadow:
        inset 0 0 3px 0 rgba(245, 185, 234, 0.42),
        inset 0 0 12px 0 rgba(217, 70, 239, 0.24),
        inset 0 0 28px 0 rgba(168, 85, 247, 0.10);
    }
    33% {
      box-shadow:
        inset 0 0 3.5px 0 rgba(244, 114, 182, 0.46),
        inset 0 0 14px 0 rgba(236, 72, 153, 0.26),
        inset 0 0 30px 0 rgba(217, 70, 239, 0.11);
    }
    66% {
      box-shadow:
        inset 0 0 3.5px 0 rgba(188, 130, 243, 0.44),
        inset 0 0 13px 0 rgba(141, 153, 255, 0.25),
        inset 0 0 29px 0 rgba(192, 132, 252, 0.10);
    }
  }
  @keyframes aiDrift1 {
    from { transform: translate3d(0, 0, 0) scale(1); opacity: 0.85; }
    to { transform: translate3d(130px, 18px, 0) scale(1.18); opacity: 0.55; }
  }
  @keyframes aiDrift2 {
    from { transform: translate3d(-45px, 0, 0) scale(0.95); opacity: 0.65; }
    to { transform: translate3d(95px, 10px, 0) scale(1.12); opacity: 0.95; }
  }
  @keyframes aiDrift3 {
    from { transform: translate3d(0, -35px, 0) scale(1.05); opacity: 0.62; }
    to { transform: translate3d(-12px, 110px, 0) scale(0.92); opacity: 0.92; }
  }
  @keyframes aiDrift4 {
    from { transform: translate3d(0, 0, 0) scale(1.08); opacity: 0.90; }
    to { transform: translate3d(-145px, -14px, 0) scale(0.94); opacity: 0.58; }
  }
  @keyframes aiDrift5 {
    from { transform: translate3d(-35px, 0, 0) scale(0.92); opacity: 0.58; }
    to { transform: translate3d(125px, -10px, 0) scale(1.16); opacity: 0.92; }
  }
  @keyframes aiDrift6 {
    from { transform: translate3d(0, 65px, 0) scale(1.10); opacity: 0.86; }
    to { transform: translate3d(12px, -65px, 0) scale(0.92); opacity: 0.55; }
  }
  @media (prefers-reduced-motion: reduce) {
    html[data-mode="agent"] #agent-frame,
    html[data-mode="agent"] .ai-blob {
      animation: none !important;
    }
  }

  /* ── Computer Use virtual cursor canvas (1:1 with cursor.html / Overlay.swift) ── */
  #cu-cursor {
    position: fixed;
    left: 0;
    top: 0;
    width: 132px;
    height: 132px;
    pointer-events: none;
    z-index: 30;
    transform: translate3d(-200px, -200px, 0);
    will-change: transform;
  }

  /* ── Standalone Floating Stop Pill (no long outer bar) ── */
  #control-pill {
    position: fixed;
    left: 50%;
    bottom: 16px;
    transform: translateX(-50%) translateY(10px);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    opacity: 0;
    pointer-events: none;
    transition: opacity 160ms ease, transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
    z-index: 40;
  }
  html[data-mode="agent"] #control-pill {
    opacity: 1;
    transform: translateX(-50%) translateY(0);
  }
  #stop-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 30px;
    padding: 0 14px;
    border: 0;
    border-radius: 999px;
    background: #ef4444;
    color: #ffffff;
    font: 600 12px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    box-shadow: 0 8px 22px rgba(0, 0, 0, 0.34), 0 2px 6px rgba(0, 0, 0, 0.20);
    cursor: pointer;
    pointer-events: none;
    flex-shrink: 0;
    transition: background-color 120ms ease, transform 90ms ease;
  }
  html[data-mode="agent"] #stop-btn {
    pointer-events: auto;
  }
  #stop-btn:hover { background: #dc2626; }
  #stop-btn:active { transform: scale(0.96); }
  .stop-sq {
    width: 8px;
    height: 8px;
    border-radius: 1.5px;
    background: currentColor;
  }

  /* ── Annotation layer (hover, drag, marks, pins, popover) ── */
  #anno-layer {
    position: fixed;
    inset: 0;
    pointer-events: none;
    z-index: 20;
  }
  .anno-hover {
    position: fixed;
    border-radius: 8px;
    background: rgba(255, 255, 255, 0.09);
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.28);
    pointer-events: none;
    transition: left 36ms linear, top 36ms linear, width 36ms linear, height 36ms linear;
  }
  html[data-theme="light"] .anno-hover {
    background: rgba(0, 107, 214, 0.10);
    box-shadow: inset 0 0 0 1px rgba(0, 107, 214, 0.36);
  }
  .anno-hover-tag {
    position: absolute;
    left: 0;
    bottom: calc(100% + 5px);
    padding: 2px 7px;
    border-radius: 5px;
    background: #262626;
    border: 1px solid rgba(255, 255, 255, 0.12);
    color: #f0f0f0;
    font: 500 10.5px/1.25 SFMono-Regular, Menlo, Consolas, ui-monospace, monospace;
    white-space: nowrap;
    max-width: 240px;
    overflow: hidden;
    text-overflow: ellipsis;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
  }
  html[data-theme="light"] .anno-hover-tag {
    background: #17202b;
    border-color: transparent;
    color: #ffffff;
  }
  .anno-hover-tag.is-below {
    bottom: auto;
    top: calc(100% + 5px);
  }
  .anno-drag {
    position: fixed;
    border-radius: 8px;
    background: rgba(59, 130, 246, 0.14);
    box-shadow: inset 0 0 0 1.5px rgba(96, 165, 250, 0.72);
    pointer-events: none;
  }
  .anno-mark {
    position: fixed;
    border-radius: 8px;
    background: rgba(255, 255, 255, 0.09);
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.22);
    pointer-events: none;
  }
  html[data-theme="light"] .anno-mark {
    background: rgba(0, 107, 214, 0.10);
    box-shadow: inset 0 0 0 1px rgba(0, 107, 214, 0.28);
  }
  .anno-mark.is-selected {
    animation: annoPulse 1.4s ease-in-out infinite;
  }
  @keyframes annoPulse {
    0%, 100% { box-shadow: inset 0 0 0 1.5px rgba(96, 165, 250, 0.55), 0 0 0 0 rgba(59, 130, 246, 0.25); }
    50% { box-shadow: inset 0 0 0 2px rgba(96, 165, 250, 0.95), 0 0 0 5px rgba(59, 130, 246, 0.12); }
  }
  .anno-pin {
    position: absolute;
    top: -9px;
    left: -9px;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    border: 1.5px solid #141414;
    background: #e8e8e8;
    color: #141414;
    font: 700 10.5px/1 -apple-system, BlinkMacSystemFont, sans-serif;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.34);
    pointer-events: auto;
    cursor: pointer;
    padding: 0;
  }
  html[data-theme="light"] .anno-pin {
    border-color: #ffffff;
    background: #17202b;
    color: #ffffff;
  }
  .anno-pin:hover { transform: scale(1.12); }

  #flash-box {
    position: fixed;
    border-radius: 8px;
    border: 2px solid #3b82f6;
    background: rgba(59, 130, 246, 0.18);
    box-shadow: 0 0 0 6px rgba(59, 130, 246, 0.16);
    pointer-events: none;
    z-index: 25;
  }

  /* ── Annotate mode hint banner ── */
  #anno-hint {
    position: fixed;
    left: 50%;
    top: 10px;
    transform: translateX(-50%);
    padding: 5px 12px;
    border-radius: 999px;
    background: rgba(20, 24, 31, 0.84);
    border: 1px solid rgba(255, 255, 255, 0.12);
    color: #e8ecf4;
    font-size: 11.5px;
    font-weight: 500;
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
    pointer-events: none;
    opacity: 0;
    transition: opacity 140ms ease;
    z-index: 35;
    white-space: nowrap;
  }
  html[data-theme="light"] #anno-hint {
    background: rgba(255, 255, 255, 0.90);
    border-color: rgba(15, 23, 42, 0.12);
    color: #0f172a;
  }
  html[data-mode="annotate"] #anno-hint { opacity: 1; }

  /* ── Comment Popover inside Overlay ── */
  #popover {
    position: fixed;
    width: 286px;
    padding: 10px 11px;
    border-radius: 12px;
    background: rgba(24, 27, 34, 0.92);
    border: 1px solid rgba(255, 255, 255, 0.14);
    box-shadow: 0 14px 36px rgba(0, 0, 0, 0.45), 0 2px 8px rgba(0, 0, 0, 0.25);
    backdrop-filter: blur(18px) saturate(160%);
    -webkit-backdrop-filter: blur(18px) saturate(160%);
    color: #f1f5f9;
    z-index: 50;
    pointer-events: auto;
    cursor: default;
  }
  html[data-theme="light"] #popover {
    background: rgba(255, 255, 255, 0.95);
    border-color: rgba(15, 23, 42, 0.12);
    box-shadow: 0 14px 32px rgba(15, 23, 42, 0.18), 0 2px 6px rgba(15, 23, 42, 0.08);
    color: #0f172a;
  }
  #popover[hidden] { display: none; }
  .pop-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 7px;
  }
  .pop-label {
    font: 600 11px/1.3 SFMono-Regular, Menlo, Consolas, ui-monospace, monospace;
    opacity: 0.85;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pop-close {
    width: 20px;
    height: 20px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: inherit;
    opacity: 0.65;
    cursor: pointer;
    font-size: 14px;
    line-height: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .pop-close:hover { opacity: 1; background: rgba(128, 128, 128, 0.18); }
  #pop-input {
    width: 100%;
    min-height: 60px;
    max-height: 120px;
    resize: vertical;
    padding: 7px 9px;
    border-radius: 8px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    background: rgba(0, 0, 0, 0.24);
    color: inherit;
    font: 400 12.5px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    outline: none;
  }
  html[data-theme="light"] #pop-input {
    border-color: rgba(15, 23, 42, 0.14);
    background: rgba(15, 23, 42, 0.04);
  }
  #pop-input:focus {
    border-color: rgba(59, 130, 246, 0.72);
  }
  .pop-actions {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    margin-top: 8px;
  }
  .pop-actions-right {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-left: auto;
  }
  .pop-btn {
    height: 26px;
    padding: 0 10px;
    border-radius: 7px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    background: transparent;
    color: inherit;
    font: 500 11.5px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    cursor: pointer;
  }
  html[data-theme="light"] .pop-btn {
    border-color: rgba(15, 23, 42, 0.14);
  }
  .pop-btn:hover { background: rgba(128, 128, 128, 0.16); }
  .pop-btn.is-primary {
    border-color: transparent;
    background: #3b82f6;
    color: #ffffff;
    font-weight: 600;
  }
  .pop-btn.is-primary:hover { background: #2563eb; }
  .pop-btn.is-danger {
    border-color: transparent;
    color: #f87171;
  }
  html[data-theme="light"] .pop-btn.is-danger { color: #dc2626; }
  .pop-btn.is-danger:hover { background: rgba(239, 68, 68, 0.14); }
</style>
</head>
<body>
  <div id="stage">
    <div id="agent-frame">
      <span class="ai-blob b1"></span>
      <span class="ai-blob b2"></span>
      <span class="ai-blob b3"></span>
      <span class="ai-blob b4"></span>
      <span class="ai-blob b5"></span>
      <span class="ai-blob b6"></span>
    </div>
    <canvas id="cu-cursor" width="132" height="132"></canvas>
    <div id="anno-hint">Click an element or drag a region to annotate · Esc to exit</div>
    <div id="anno-layer">
      <div id="hover-box" class="anno-hover" hidden><span id="hover-tag" class="anno-hover-tag"></span></div>
      <div id="drag-box" class="anno-drag" hidden></div>
      <div id="marks-host"></div>
      <div id="flash-box" hidden></div>
    </div>
    <div id="control-pill">
      <button id="stop-btn" type="button"><span class="stop-sq"></span><span id="stop-label">Stop</span></button>
    </div>
    <div id="popover" hidden>
      <div class="pop-head">
        <span id="pop-label" class="pop-label"></span>
        <button id="pop-close" class="pop-close" type="button" aria-label="Close">×</button>
      </div>
      <textarea id="pop-input" placeholder="Describe what to change or do here… (Enter to save)"></textarea>
      <div class="pop-actions">
        <button id="pop-delete" class="pop-btn is-danger" type="button" hidden>Delete</button>
        <div class="pop-actions-right">
          <button id="pop-cancel" class="pop-btn" type="button">Cancel</button>
          <button id="pop-save" class="pop-btn is-primary" type="button">Save</button>
        </div>
      </div>
    </div>
  </div>
  <script type="application/json" id="cursor-portal">{{cursor-portal}}</script>
<script>
(() => {
  const bridge = window.browserOverlayBridge;
  if (!bridge) return;

  const html = document.documentElement;
  const stage = document.getElementById("stage");
  const cursorCanvas = document.getElementById("cu-cursor");
  const ctx = cursorCanvas.getContext("2d");
  const portalConfig = JSON.parse(document.getElementById("cursor-portal").textContent);
  const annoHint = document.getElementById("anno-hint");
  const stopBtn = document.getElementById("stop-btn");
  const stopLabel = document.getElementById("stop-label");
  const hoverBox = document.getElementById("hover-box");
  const hoverTag = document.getElementById("hover-tag");
  const dragBox = document.getElementById("drag-box");
  const marksHost = document.getElementById("marks-host");
  const flashBox = document.getElementById("flash-box");
  const popover = document.getElementById("popover");
  const popLabel = document.getElementById("pop-label");
  const popInput = document.getElementById("pop-input");
  const popClose = document.getElementById("pop-close");
  const popCancel = document.getElementById("pop-cancel");
  const popSave = document.getElementById("pop-save");
  const popDelete = document.getElementById("pop-delete");

  /* ── Computer Use Virtual Cursor Engine (exact match with cursor.html & cursorMotion.ts) ── */
  const SIZE = 132;
  const GLYPH = 26;
  const SCALE = GLYPH / 24;
  const FADE_IN_S = 0.12;
  const FADE_OUT_S = 0.18;
  const SWEEP_S = 3.8;
  const RIPPLE_S = 0.5;
  const CURSOR_SMOOTHING_S = 0.055;
  const CURSOR_MAX_STEP_S = 0.1;
  const SNAP = 0.15;
  const glyph = new Path2D("M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z");
  const edge = new Path2D("M5.1 5.4 10.9 19.4");
  const anchor = { x: SIZE * 0.34, y: SIZE * 0.3 };
  const portalX = anchor.x + portalConfig.offset[0];
  const portalY = anchor.y + portalConfig.offset[1];
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  let dpr = 0;
  let fade = 0;
  let cursorVisible = false;
  let sweep = 0;
  let ripples = [];
  let lastFrameTime = 0;
  let rafId = 0;
  let portal = null;
  let curX = -200;
  let curY = -200;
  let targetX = -200;
  let targetY = -200;
  let hasPosition = false;
  let lastThemeKey = "";

  function parseHex(value, fallback) {
    const text = typeof value === "string" ? value.trim().replace(/^#/, "") : "";
    if (!/^[0-9a-f]{6}$/i.test(text)) return fallback;
    const n = parseInt(text, 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }
  function mix(a, p, b) {
    return [0, 1, 2].map((i) => a[i] * p + b[i] * (1 - p));
  }
  function rgba(c, alpha) {
    return "rgba(" + Math.round(c[0] * 255) + ", " + Math.round(c[1] * 255) + ", " + Math.round(c[2] * 255) + ", " + alpha + ")";
  }
  function makeTheme(accentHex, dark) {
    const fallback = dark ? [0, 229 / 255, 1] : [0, 107 / 255, 214 / 255];
    const accent = parseHex(accentHex, fallback);
    const black = [0, 0, 0];
    const white = [1, 1, 1];
    return {
      dark,
      accent,
      body: [mix(accent, 0.46, black), mix(accent, 0.24, black), mix(accent, 0.1, black), mix(accent, 0.04, black)],
      sheen: mix(accent, 0.24, white),
      edge: mix(accent, 0.16, white),
      rimHi: mix(accent, 0.46, white),
      rimLo: mix(accent, 0.64, black),
      shade: mix(accent, 0.06, black),
    };
  }
  let cuTheme = makeTheme("#00e5ff", true);

  function syncAccentCss(theme) {
    const rgb = Math.round(theme.accent[0] * 255) + ", " + Math.round(theme.accent[1] * 255) + ", " + Math.round(theme.accent[2] * 255);
    html.style.setProperty("--cu-accent-rgb", rgb);
  }
  syncAccentCss(cuTheme);

  function linear(x0, y0, x1, y1, stops) {
    const gradient = ctx.createLinearGradient(x0, y0, x1, y1);
    for (const [offset, color] of stops) gradient.addColorStop(offset, color);
    return gradient;
  }
  function smoothstep(t) {
    const x = Math.min(1, Math.max(0, t));
    return x * x * (3 - 2 * x);
  }
  function easeOut(t) {
    const x = Math.min(1, Math.max(0, t));
    return 1 - (1 - x) * (1 - x);
  }
  function sweepState(phase) {
    const cycle = phase - Math.floor(phase);
    const travelEnd = 0.46;
    const fadeIn = 0.14;
    if (cycle >= travelEnd) return { opacity: 0, offset: 16 };
    const offset = -16 + 32 * smoothstep(cycle / travelEnd);
    const opacity = cycle < fadeIn ? 0.9 * (cycle / fadeIn) : 0.9 * (1 - (cycle - fadeIn) / (travelEnd - fadeIn));
    return { opacity: Math.max(0, opacity), offset };
  }

  function resizeCursorCanvas() {
    const next = window.devicePixelRatio || 1;
    if (next === dpr) return;
    dpr = next;
    cursorCanvas.width = Math.round(SIZE * dpr);
    cursorCanvas.height = Math.round(SIZE * dpr);
  }

  function placeCursorCanvas(x, y) {
    cursorCanvas.style.transform =
      "translate3d(" + (x - anchor.x).toFixed(2) + "px," + (y - anchor.y).toFixed(2) + "px,0)";
  }

  function drawRipples(now) {
    for (const start of ripples) {
      const t = Math.min(1, Math.max(0, (now - start) / 1000 / RIPPLE_S));
      const radius = GLYPH * 0.34 * (0.45 + 2.45 * easeOut(t));
      ctx.beginPath();
      ctx.arc(anchor.x, anchor.y, radius, 0, Math.PI * 2);
      ctx.lineWidth = 2 * (1 - t) + 0.6;
      ctx.strokeStyle = rgba(cuTheme.accent, 0.8 * (1 - t));
      ctx.stroke();
    }
  }

  function drawPointer(dx, dy, scale, angle) {
    const ox = dx || 0;
    const oy = dy || 0;
    const sc = scale === undefined ? 1 : scale;
    const ang = angle || 0;
    ctx.save();
    ctx.translate(anchor.x + ox, anchor.y + oy);
    ctx.rotate(ang * Math.PI / 180);
    ctx.scale(SCALE * sc, SCALE * sc);
    ctx.translate(-4.4, -4.9);

    ctx.save();
    ctx.shadowColor = "rgba(0, 0, 0, 0.5)";
    ctx.shadowBlur = 4.6 * dpr;
    ctx.shadowOffsetY = 1.8 * dpr;
    ctx.fillStyle = rgba(cuTheme.accent, 0.55);
    ctx.fill(glyph);
    ctx.restore();

    ctx.save();
    ctx.shadowColor = rgba(cuTheme.accent, 0.38);
    ctx.shadowBlur = 10 * dpr;
    ctx.fillStyle = rgba(cuTheme.accent, 0.38);
    ctx.fill(glyph);
    ctx.restore();

    ctx.fillStyle = linear(4, 4, 20, 21, [
      [0, rgba(cuTheme.body[0], 1)],
      [0.34, rgba(cuTheme.body[1], 1)],
      [0.68, rgba(cuTheme.body[2], 1)],
      [1, rgba(cuTheme.body[3], 1)],
    ]);
    ctx.fill(glyph);

    ctx.save();
    ctx.clip(glyph);
    ctx.translate(7.4, 9.6);
    ctx.rotate((28 * Math.PI) / 180);
    ctx.beginPath();
    ctx.ellipse(0, 0, 5.4, 8.6, 0, 0, Math.PI * 2);
    ctx.clip();
    const cos = Math.cos((28 * Math.PI) / 180);
    ctx.fillStyle = linear(-5.4 * cos, -8.6, 5.4 * cos, 8.6, [
      [0, rgba(cuTheme.sheen, 0.92)],
      [0.42, rgba(cuTheme.rimHi, 0.42)],
      [1, rgba(cuTheme.accent, 0)],
    ]);
    ctx.fillRect(-12, -12, 24, 24);
    ctx.restore();

    ctx.fillStyle = linear(20, 21, 10, 10, [
      [0, rgba(cuTheme.shade, 0.72)],
      [0.6, rgba(cuTheme.shade, 0.18)],
      [1, rgba(cuTheme.shade, 0)],
    ]);
    ctx.fill(glyph);

    const sweepInfo = sweepState(sweep);
    if (sweepInfo.opacity > 0.001) {
      const center = 12 + sweepInfo.offset;
      ctx.fillStyle = linear(center - 32, 0, center + 32, 0, [
        [0, rgba(cuTheme.rimHi, 0)],
        [0.5, rgba(cuTheme.rimHi, 0.72 * sweepInfo.opacity)],
        [1, rgba(cuTheme.rimHi, 0)],
      ]);
      ctx.fill(glyph);
    }

    ctx.save();
    ctx.clip(glyph);
    ctx.lineWidth = 1.05;
    ctx.lineCap = "round";
    ctx.strokeStyle = linear(5.1, 5.4, 10.9, 19.4, [
      [0, rgba(cuTheme.edge, 0.85)],
      [0.45, rgba(cuTheme.rimHi, 0.35)],
      [1, rgba(cuTheme.accent, 0)],
    ]);
    ctx.stroke(edge);
    ctx.restore();

    ctx.lineWidth = 0.9;
    ctx.lineJoin = "round";
    ctx.strokeStyle = linear(4, 4, 21, 21, [
      [0, rgba(cuTheme.rimHi, 0.95)],
      [0.5, rgba(cuTheme.accent, 0.72)],
      [1, rgba(cuTheme.rimLo, 0.55)],
    ]);
    ctx.stroke(glyph);

    ctx.restore();
  }

  function samplePose(poses, t) {
    const index = poses.findIndex((pose, i) => i > 0 && t <= pose[0]);
    const from = poses[index - 1];
    const to = poses[index];
    const prior = poses[index - 2] ?? from;
    const after = poses[index + 1] ?? to;
    const duration = to[0] - from[0];
    const p = (t - from[0]) / duration;
    return from.slice(1).map((value, i) => {
      const column = i + 1;
      const end = to[column];
      const startVelocity = prior === from ? 0 : (end - prior[column]) * duration / (to[0] - prior[0]);
      const endVelocity = after === to ? 0 : (after[column] - value) * duration / (after[0] - from[0]);
      const next = value + (end - value) * smoothstep(p)
        + p * (1 - p) * ((1 - p) * startVelocity - p * endVelocity);
      return Math.max(Math.min(value, end), Math.min(Math.max(value, end), next));
    });
  }

  function drawPortal(opening, t, front) {
    if (opening < 0.01) return;
    const color = cuTheme.accent;
    ctx.save();
    ctx.translate(portalX, portalY);
    ctx.scale(opening, opening);
    const rim = linear(0, -8, 0, 8, [
      [0, rgba(color, 0.24 * opening)],
      [0.48, rgba(color, 0.70 * opening)],
      [1, rgba(color, 0.94 * opening)],
    ]);
    if (!front) {
      const wave = smoothstep(t / 0.66);
      ctx.beginPath();
      ctx.ellipse(0, 1, 23 + 11 * wave, 8 + 5 * wave, 0, 0, 2 * Math.PI);
      ctx.strokeStyle = rgba(color, 0.24 * opening * (1 - wave));
      ctx.lineWidth = 0.85;
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.ellipse(0, 0, 22, 7.3, 0, 0, front ? Math.PI : 2 * Math.PI);
    if (!front) {
      const core = ctx.createRadialGradient(0, 1, 1, 0, 1, 23);
      core.addColorStop(0, "#010204");
      core.addColorStop(0.65, "#03080d");
      core.addColorStop(1, cuTheme.dark ? "#101c23" : "#16313f");
      ctx.fillStyle = core;
      ctx.shadowColor = rgba(color, 0.46 * opening);
      ctx.shadowBlur = 8 * dpr;
      ctx.fill();
    }
    ctx.strokeStyle = rim;
    ctx.lineWidth = front ? 1 : 0.85;
    ctx.stroke();
    ctx.restore();
  }

  function portalProgress(animation, now) {
    const elapsed = Math.max(0, Math.min(1, (now - animation.start) / animation.duration));
    return animation.from + (animation.to - animation.from) * elapsed;
  }

  function drawPortalFrame(animation, now, alpha) {
    const track = animation.track;
    const t = portalProgress(animation, now);
    if (animation.reduced) {
      ctx.globalAlpha = alpha * (track === portalConfig.sleep ? 1 - t : t);
      drawPointer();
      return;
    }
    const opening = smoothstep(t / track.opensBy)
      * (1 - smoothstep((t - track.closesFrom) / (track.closesBy - track.closesFrom)));
    const pose = samplePose(track.poses, t);
    const dx = pose[0];
    const dy = pose[1];
    const scale = pose[2];
    const angle = pose[3];
    const opacity = pose[4];
    drawPortal(opening, t, false);
    ctx.save();
    if (dy > 12) {
      ctx.beginPath();
      ctx.rect(0, 0, SIZE, portalY + 2 * opening);
      ctx.clip();
    }
    ctx.globalAlpha = alpha * opacity;
    drawPointer(dx, dy, scale, angle);
    ctx.restore();
    drawPortal(opening, t, true);
  }

  function scheduleCursorFrame() {
    if (!rafId) rafId = requestAnimationFrame(renderCursor);
  }

  function renderCursor(now) {
    rafId = 0;
    const dt = lastFrameTime ? Math.min(CURSOR_MAX_STEP_S, Math.max(0, (now - lastFrameTime) / 1000)) : 0;
    lastFrameTime = now;
    resizeCursorCanvas();

    let moving = false;
    if (hasPosition && (curX !== targetX || curY !== targetY)) {
      const k = 1 - Math.exp(-dt / CURSOR_SMOOTHING_S);
      curX = curX + (targetX - curX) * k;
      curY = curY + (targetY - curY) * k;
      if (Math.abs(targetX - curX) < SNAP) curX = targetX;
      if (Math.abs(targetY - curY) < SNAP) curY = targetY;
      placeCursorCanvas(curX, curY);
      moving = curX !== targetX || curY !== targetY;
    }

    const sleeping = portal && portal.track === portalConfig.sleep && portal.to === 1;
    if (portal && now >= portal.start + portal.duration) {
      portal = null;
      if (sleeping) fade = 0;
    }
    if (!sleeping) {
      fade = cursorVisible ? Math.min(1, fade + dt / FADE_IN_S) : Math.max(0, fade - dt / FADE_OUT_S);
    }
    if (reduceMotion.matches) sweep = 0.6;
    else sweep = (sweep + dt / SWEEP_S) % 1;
    ripples = ripples.filter((start) => now - start < RIPPLE_S * 1000);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cursorCanvas.width, cursorCanvas.height);
    if (fade > 0.001) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalAlpha = fade;
      drawRipples(now);
      if (portal) drawPortalFrame(portal, now, fade);
      else drawPointer();
      ctx.globalAlpha = 1;
    }
    if (cursorVisible || fade > 0 || ripples.length > 0 || portal || moving) {
      scheduleCursorFrame();
    } else {
      lastFrameTime = 0;
    }
  }

  function wakeCursorAt(x, y) {
    const now = performance.now();
    curX = x;
    curY = y;
    targetX = x;
    targetY = y;
    hasPosition = true;
    placeCursorCanvas(curX, curY);
    sweep = 0;
    const reduced = reduceMotion.matches;
    const track = portalConfig.wake;
    portal = {
      track,
      reduced,
      start: now,
      from: 0,
      to: 1,
      duration: reduced ? portalConfig.reducedMotionMs : track.durationMs,
    };
    cursorVisible = true;
    fade = 1;
    scheduleCursorFrame();
  }

  function moveCursorTo(x, y) {
    targetX = x;
    targetY = y;
    if (!hasPosition) {
      curX = x;
      curY = y;
      hasPosition = true;
      placeCursorCanvas(curX, curY);
    }
    cursorVisible = true;
    scheduleCursorFrame();
  }

  function hideCursor() {
    cursorVisible = false;
    portal = null;
    hasPosition = false;
    scheduleCursorFrame();
  }

  function triggerCursorRipple() {
    if (!reduceMotion.matches) ripples.push(performance.now());
    scheduleCursorFrame();
  }

  resizeCursorCanvas();

  let state = { mode: "idle", theme: "dark", marks: [] };
  let dragOrigin = null;
  let lastHoverSent = 0;
  let editingKey = "";
  let cursorActive = false;
  let lastClickSeq = 0;
  let wasClicking = false;

  function send(msg) {
    bridge.send(msg);
  }

  function applyRect(el, rect) {
    el.style.left = Math.round(rect.x) + "px";
    el.style.top = Math.round(rect.y) + "px";
    el.style.width = Math.max(4, Math.round(rect.w)) + "px";
    el.style.height = Math.max(4, Math.round(rect.h)) + "px";
  }

  function positionPopover(rect) {
    const pw = 286;
    const ph = 152;
    const vw = window.innerWidth || 800;
    const vh = window.innerHeight || 600;
    let left = rect.x + rect.w / 2 - pw / 2;
    left = Math.max(10, Math.min(vw - pw - 10, left));
    let top = rect.y + rect.h + 10;
    if (top + ph > vh - 10) {
      top = Math.max(10, rect.y - ph - 10);
    }
    popover.style.left = Math.round(left) + "px";
    popover.style.top = Math.round(top) + "px";
  }

  const UI_STRINGS = {
    en: {
      stop: "Stop",
      annoHint: "Click an element or drag a region to annotate · Esc to exit",
      popPlaceholder: "Describe what to change or do here… (Enter to save)",
      del: "Delete",
      cancel: "Cancel",
      save: "Save",
      close: "Close",
      element: "Element",
    },
    zh: {
      stop: "停止",
      annoHint: "点击元素或拖拽区域进行标注 · 按 Esc 退出",
      popPlaceholder: "描述要修改或操作的内容…（Enter 保存）",
      del: "删除",
      cancel: "取消",
      save: "保存",
      close: "关闭",
      element: "元素",
    },
  };
  let lastLang = "";

  function applyLang(lang) {
    const code = lang === "zh" ? "zh" : "en";
    if (code === lastLang) return;
    lastLang = code;
    const s = UI_STRINGS[code];
    html.setAttribute("lang", code === "zh" ? "zh-CN" : "en");
    stopLabel.textContent = s.stop;
    annoHint.textContent = s.annoHint;
    popInput.placeholder = s.popPlaceholder;
    popDelete.textContent = s.del;
    popCancel.textContent = s.cancel;
    popSave.textContent = s.save;
    popClose.setAttribute("aria-label", s.close);
  }
  applyLang("en");

  function render(next) {
    state = next || { mode: "idle", theme: "dark", marks: [] };
    const isDark = state.theme !== "light";
    html.setAttribute("data-theme", isDark ? "dark" : "light");
    html.setAttribute("data-mode", state.mode || "idle");
    applyLang(state.lang);
    if (typeof state.borderRadius === "number" && Number.isFinite(state.borderRadius)) {
      html.style.setProperty("--cu-frame-radius", Math.max(0, Math.round(state.borderRadius)) + "px");
    }

    const themeKey = (isDark ? "dark" : "light") + "|" + (state.accent || "");
    if (themeKey !== lastThemeKey) {
      lastThemeKey = themeKey;
      cuTheme = makeTheme(state.accent, isDark);
      syncAccentCss(cuTheme);
      if (cursorVisible || fade > 0) scheduleCursorFrame();
    }

    if (state.mode === "agent" && state.cursor) {
      if (!cursorActive) {
        cursorActive = true;
        wakeCursorAt(state.cursor.x, state.cursor.y);
      } else {
        moveCursorTo(state.cursor.x, state.cursor.y);
      }
      if (typeof state.cursor.clickSeq === "number") {
        if (state.cursor.clickSeq > lastClickSeq) {
          lastClickSeq = state.cursor.clickSeq;
          triggerCursorRipple();
        }
      } else if (state.cursor.clicking && !wasClicking) {
        triggerCursorRipple();
      }
      wasClicking = Boolean(state.cursor.clicking);
    } else {
      if (cursorActive) {
        cursorActive = false;
        wasClicking = false;
        hideCursor();
      }
    }

    if (state.mode === "annotate" && state.hover && !dragOrigin && !state.editing) {
      applyRect(hoverBox, state.hover.viewportRect);
      hoverTag.textContent = state.hover.label || state.hover.selector || "";
      hoverTag.classList.toggle("is-below", state.hover.viewportRect.y < 26);
      hoverBox.hidden = false;
    } else {
      hoverBox.hidden = true;
    }

    if (state.flashRect) {
      applyRect(flashBox, state.flashRect);
      flashBox.hidden = false;
    } else {
      flashBox.hidden = true;
    }

    // Render marks
    marksHost.innerHTML = "";
    if (state.mode === "annotate" && Array.isArray(state.marks)) {
      for (const mark of state.marks) {
        const vr = mark.viewportRect || mark.rect;
        if (!vr) continue;
        const box = document.createElement("div");
        box.className = "anno-mark" + (mark.selected ? " is-selected" : "");
        applyRect(box, vr);
        const pin = document.createElement("button");
        pin.type = "button";
        pin.className = "anno-pin";
        pin.textContent = String(mark.number);
        pin.title = mark.comment || mark.label;
        pin.addEventListener("pointerdown", (ev) => {
          ev.stopPropagation();
          ev.preventDefault();
        });
        pin.addEventListener("click", (ev) => {
          ev.stopPropagation();
          ev.preventDefault();
          send({ event: "anno_pin_click", markId: mark.id });
        });
        box.appendChild(pin);
        marksHost.appendChild(box);
      }
    }

    // Comment popover
    if (state.mode === "annotate" && state.editing) {
      const key = (state.editing.markId || "__new__") + "|" + state.editing.selector + "|" + Math.round(state.editing.viewportRect.x) + "," + Math.round(state.editing.viewportRect.y);
      popover.hidden = false;
      popLabel.textContent = state.editing.label || state.editing.selector || (lastLang === "zh" ? UI_STRINGS.zh.element : UI_STRINGS.en.element);
      popDelete.hidden = Boolean(state.editing.isNew || !state.editing.markId);
      positionPopover(state.editing.viewportRect);
      if (key !== editingKey) {
        editingKey = key;
        popInput.value = state.editing.comment || "";
        requestAnimationFrame(() => popInput.focus());
      }
    } else {
      editingKey = "";
      popover.hidden = true;
    }
  }

  stopBtn.addEventListener("pointerdown", (ev) => {
    ev.stopPropagation();
  });
  stopBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    ev.preventDefault();
    send({ event: "stop_control" });
  });

  function savePopover() {
    if (!state.editing) return;
    send({
      event: "anno_comment_save",
      markId: state.editing.markId,
      comment: popInput.value.trim(),
    });
  }
  popSave.addEventListener("click", (ev) => {
    ev.stopPropagation();
    savePopover();
  });
  popCancel.addEventListener("click", (ev) => {
    ev.stopPropagation();
    send({ event: "anno_popover_cancel" });
  });
  popClose.addEventListener("click", (ev) => {
    ev.stopPropagation();
    send({ event: "anno_popover_cancel" });
  });
  popDelete.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (state.editing && state.editing.markId) {
      send({ event: "anno_comment_delete", markId: state.editing.markId });
    }
  });
  popover.addEventListener("pointerdown", (ev) => ev.stopPropagation());
  popover.addEventListener("pointermove", (ev) => ev.stopPropagation());
  popover.addEventListener("click", (ev) => ev.stopPropagation());
  popInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      send({ event: "anno_popover_cancel" });
    } else if (ev.key === "Enter" && !ev.shiftKey) {
      ev.preventDefault();
      savePopover();
    }
  });

  stage.addEventListener("pointermove", (ev) => {
    if (state.mode !== "annotate" || state.editing) return;
    if (dragOrigin) {
      const x = Math.min(dragOrigin.x, ev.clientX);
      const y = Math.min(dragOrigin.y, ev.clientY);
      const w = Math.abs(ev.clientX - dragOrigin.x);
      const h = Math.abs(ev.clientY - dragOrigin.y);
      if (w >= 8 || h >= 8) {
        hoverBox.hidden = true;
        applyRect(dragBox, { x, y, w, h });
        dragBox.hidden = false;
      }
      return;
    }
    const now = performance.now();
    if (now - lastHoverSent < 36) return;
    lastHoverSent = now;
    send({ event: "anno_hover", x: ev.clientX, y: ev.clientY });
  });

  stage.addEventListener("pointerleave", () => {
    if (state.mode === "annotate" && !dragOrigin) {
      send({ event: "anno_hover_clear" });
    }
  });

  stage.addEventListener("pointerdown", (ev) => {
    if (state.mode !== "annotate" || ev.button !== 0) return;
    if (state.editing) {
      send({ event: "anno_popover_cancel" });
      return;
    }
    dragOrigin = { x: ev.clientX, y: ev.clientY };
    dragBox.hidden = true;
  });

  window.addEventListener("pointerup", (ev) => {
    if (!dragOrigin) return;
    const origin = dragOrigin;
    dragOrigin = null;
    dragBox.hidden = true;
    if (state.mode !== "annotate") return;
    const w = Math.abs(ev.clientX - origin.x);
    const h = Math.abs(ev.clientY - origin.y);
    if (w >= 10 && h >= 10) {
      send({
        event: "anno_pick_region",
        rect: {
          x: Math.min(origin.x, ev.clientX),
          y: Math.min(origin.y, ev.clientY),
          w,
          h,
        },
      });
    } else {
      send({ event: "anno_pick_point", x: ev.clientX, y: ev.clientY });
    }
  });

  stage.addEventListener("wheel", (ev) => {
    ev.preventDefault();
    if (state.mode === "annotate" && !state.editing) {
      send({
        event: "anno_wheel",
        x: ev.clientX,
        y: ev.clientY,
        deltaX: ev.deltaX,
        deltaY: ev.deltaY,
      });
    }
  }, { passive: false });

  window.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && state.mode === "annotate") {
      ev.preventDefault();
      if (state.editing) send({ event: "anno_popover_cancel" });
      else send({ event: "anno_escape" });
    }
  });

  bridge.onState(render);
  send({ event: "ready" });
})();
</script>
</body>
</html>`;

let cachedHtml: string | null = null;
let cachedUrl: string | null = null;

export function browserOverlayPageHtml(): string {
  return (cachedHtml ??= OVERLAY_HTML_TEMPLATE.replace(
    "{{cursor-portal}}",
    JSON.stringify(cursorPortal),
  ));
}

export function browserOverlayPageUrl(): string {
  return (cachedUrl ??= `data:text/html;charset=utf-8;base64,${Buffer.from(
    browserOverlayPageHtml(),
    "utf8",
  ).toString("base64")}`);
}
