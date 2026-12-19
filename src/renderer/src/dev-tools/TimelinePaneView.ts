import { createBrandIcon, matchModelBrand } from "../ui/modelBrand.js";
import { clearKeyedChildren, reconcileKeyedChildren } from "../ui/reconcileKeyedChildren.js";
import {
  Braces,
  Check,
  Clock,
  Coins,
  Copy,
  createLucideIcon,
  ChevronsUpDown,
  Download,
  FileText,
  FolderOpen,
  Hourglass,
  MessageSquare,
  Pencil,
  RefreshCw,
  ScrollText,
  Send,
  Terminal,
  TriangleAlert,
  Wrench,
  type IconNode,
} from "../ui/originalIcons.js";
import {
  assignLanes,
  chooseRulerStep,
  computeTimeSpan,
  firstTickAtOrAfter,
  formatClock,
  formatDuration,
  formatRulerLabel,
  isTimelineRecordError,
  TIMELINE_TRACKS,
  trackOf,
  type TimelineBar,
  type TimelineTrackId,
} from "./timelineLayout.js";
import "./dev-tools.css";
import { t as uiText } from "../../../i18n/t.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const GUTTER_W = 64;
const RULER_H = 26;
const LANE_H = 22;
const DEFAULT_TOOLBAR_H = 34;
const TIMELINE_TRACKS_H = RULER_H + TIMELINE_TRACKS.length * LANE_H;
const BAR_H = 14;
const BAR_Y_OFFSET = (LANE_H - BAR_H) / 2;
const BAR_MIN_W = 5;
const HIT_MIN_W = 14;
const HIT_MIN_H_PAD = 2;
const DRAG_THRESHOLD_PX = 6;
const MIN_VIEW_SPAN_MS = 50;
const ZOOM_FACTOR = 1.5;
const FIT_PAD_RATIO = 0.02;
const FIT_PAD_MIN_MS = 250;
const MAX_RENDER_BARS = 1_500;
const VIEW_ANIM_MS = 260;
const FIT_ANIM_DRIFT = 0.35;
const VIEW_ANIM_IDLE_MS = 5_000;

const LEGEND_ITEMS: Array<{ kind: string; label: string }> = [
  { kind: "is-user", label: "User" },
  { kind: "is-wait", label: "Wait" },
  { kind: "is-reasoning", label: "Reasoning" },
  { kind: "is-content", label: "Content" },
  { kind: "is-tools", label: "Tools" },
  { kind: "is-aux", label: "Aux" },
  { kind: "is-error", label: "Error" },
  { kind: "is-inflight", label: "In flight" },
];

type TimelineSnapshot = {
  records: LlmTimelineRecord[];
  truncatedCount: number;
};

export class TimelinePaneView {
  readonly root: HTMLElement;
  readonly refreshButton: HTMLButtonElement;
  readonly exportButton: HTMLButtonElement;
  readonly importButton: HTMLButtonElement;
  readonly panelHeightButton: HTMLButtonElement;
  private readonly zoomOutButton: HTMLButtonElement;
  private readonly zoomInButton: HTMLButtonElement;
  private readonly fitButton: HTMLButtonElement;
  private readonly zoomLabel: HTMLElement;
  private readonly toolbarEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly legendLabels: HTMLElement[] = [];
  private readonly viewportEl: HTMLElement;
  private readonly svg: SVGSVGElement;
  private readonly rulerG: SVGGElement;
  private readonly trackG: SVGGElement;
  private readonly barsG: SVGGElement;
  private readonly areaClipRect: SVGRectElement;
  private readonly emptyEl: HTMLElement;
  private readonly detailEl: HTMLElement;
  private readonly resizeObserver: ResizeObserver;

  private records: LlmTimelineRecord[] = [];
  private truncatedCount = 0;
  private selectedId: string | null = null;
  private viewStart = 0;
  private timeZero = 0;
  private viewAnim: {
    start0: number;
    span0: number;
    start1: number;
    span1: number;
    t0: number;
    rafId: number;
  } | null = null;
  private lastRecordChangeAt = 0;
  private viewSpan = 1_000;
  private keepFitted = true;
  private lastTailId: string | null = null;
  private width = 0;
  private dragging = false;
  private didDrag = false;
  private dragStartX = 0;
  private dragViewStart = 0;
  private detailSignature: string | null = null;
  private importedLabel: string | null = null;
  private barSelectHandler: (() => void) | null = null;
  private barDeselectHandler: (() => void) | null = null;

  constructor() {
    this.root = document.createElement("div");
    this.root.className = "timeline-pane";

    const toolbar = document.createElement("div");
    toolbar.className = "timeline-toolbar";
    this.toolbarEl = toolbar;

    this.statusEl = document.createElement("span");
    this.statusEl.className = "timeline-status";

    const legend = document.createElement("div");
    legend.className = "timeline-legend";
    for (const item of LEGEND_ITEMS) {
      const entry = document.createElement("span");
      entry.className = `timeline-legend-item ${item.kind}`;
      const dot = document.createElement("span");
      dot.className = `timeline-legend-dot ${item.kind}`;
      const label = document.createElement("span");
      label.className = "timeline-legend-label";
      label.dataset.legend = item.label;
      label.textContent = uiText(item.label);
      entry.title = label.textContent;
      entry.append(dot, label);
      this.legendLabels.push(label);
      legend.append(entry);
    }

    const actions = document.createElement("div");
    actions.className = "timeline-toolbar-actions";

    const zoomGroup = document.createElement("div");
    zoomGroup.className = "timeline-zoom-group";
    this.zoomOutButton = iconlessButton("−", uiText("Zoom out"));
    this.zoomLabel = document.createElement("span");
    this.zoomLabel.className = "timeline-zoom-label";
    this.zoomInButton = iconlessButton("+", uiText("Zoom in"));
    zoomGroup.append(this.zoomOutButton, this.zoomLabel, this.zoomInButton);

    this.fitButton = iconlessButton(uiText("Fit"), uiText("Fit full timeline"));
    this.panelHeightButton = document.createElement("button");
    this.panelHeightButton.type = "button";
    this.panelHeightButton.className = "timeline-action";
    this.panelHeightButton.title = uiText("Toggle panel height");
    this.panelHeightButton.setAttribute("aria-label", uiText("Toggle panel height"));
    this.panelHeightButton.append(
      createLucideIcon(ChevronsUpDown, { size: 14 }),
    );
    this.refreshButton = document.createElement("button");
    this.refreshButton.type = "button";
    this.refreshButton.className = "timeline-action";
    this.refreshButton.title = uiText("Refresh");
    this.refreshButton.setAttribute("aria-label", uiText("Refresh"));
    this.refreshButton.append(createLucideIcon(RefreshCw, { size: 14 }));

    this.exportButton = document.createElement("button");
    this.exportButton.type = "button";
    this.exportButton.className = "timeline-action";
    this.exportButton.title = uiText("Export timeline as JSON");
    this.exportButton.setAttribute("aria-label", uiText("Export timeline as JSON"));
    this.exportButton.append(createLucideIcon(Download, { size: 14 }));

    this.importButton = document.createElement("button");
    this.importButton.type = "button";
    this.importButton.className = "timeline-action";
    this.importButton.title = uiText("Import timeline JSON");
    this.importButton.setAttribute("aria-label", uiText("Import timeline JSON"));
    this.importButton.append(createLucideIcon(FolderOpen, { size: 14 }));

    actions.append(
      zoomGroup,
      this.fitButton,
      this.panelHeightButton,
      this.exportButton,
      this.importButton,
      this.refreshButton,
    );
    toolbar.append(this.statusEl, legend, actions);

    const body = document.createElement("div");
    body.className = "timeline-body";

    this.viewportEl = document.createElement("div");
    this.viewportEl.className = "timeline-viewport";

    this.svg = document.createElementNS(SVG_NS, "svg");
    this.svg.setAttribute("class", "timeline-svg");
    const defs = document.createElementNS(SVG_NS, "defs");
    const areaClipPath = document.createElementNS(SVG_NS, "clipPath");
    areaClipPath.setAttribute("id", "tl-area-clip");
    this.areaClipRect = document.createElementNS(SVG_NS, "rect");
    areaClipPath.append(this.areaClipRect);
    defs.append(areaClipPath);
    this.rulerG = document.createElementNS(SVG_NS, "g");
    this.trackG = document.createElementNS(SVG_NS, "g");
    this.barsG = document.createElementNS(SVG_NS, "g");
    this.rulerG.setAttribute("clip-path", "url(#tl-area-clip)");
    this.barsG.setAttribute("clip-path", "url(#tl-area-clip)");
    this.svg.append(defs, this.rulerG, this.trackG, this.barsG);
    this.viewportEl.append(this.svg);

    this.emptyEl = document.createElement("div");
    this.emptyEl.className = "timeline-empty";
    this.emptyEl.hidden = true;

    this.detailEl = document.createElement("aside");
    this.detailEl.className = "timeline-detail";
    this.detailEl.hidden = true;

    body.append(this.viewportEl, this.detailEl, this.emptyEl);
    this.root.append(toolbar, body);

    this.bindInteractions();
    this.resizeObserver = new ResizeObserver(() => {
      this.draw();
    });
    this.resizeObserver.observe(this.viewportEl);
  }

  render(snapshot: TimelineSnapshot): void {
    const tailId = snapshot.records.at(-1)?.id ?? null;
    const activity =
      tailId !== this.lastTailId ||
      snapshot.records.length !== this.records.length;
    if (tailId !== null && tailId !== this.lastTailId && !this.dragging) {
      this.keepFitted = true;
    }
    this.lastTailId = tailId;
    this.records = snapshot.records;
    this.truncatedCount = snapshot.truncatedCount;
    let clearedSelection = false;
    if (
      this.selectedId &&
      !this.records.some((record) => record.id === this.selectedId)
    ) {
      this.selectedId = null;
      clearedSelection = true;
    }
    this.draw();
    if (clearedSelection) this.barDeselectHandler?.();
    if (activity) this.lastRecordChangeAt = Date.now();
  }

  setEmpty(text: string | null): void {
    this.emptyEl.textContent = text ?? "";
    this.emptyEl.hidden = text === null;
  }

  setRefreshBusy(busy: boolean): void {
    this.refreshButton.disabled = busy;
    this.refreshButton.classList.toggle("is-busy", busy);
  }

  hasInFlight(): boolean {
    return this.records.some((record) => record.endedAt === null);
  }

  getSnapshot(): TimelineSnapshot {
    return { records: this.records, truncatedCount: this.truncatedCount };
  }

  setImportedLabel(label: string | null): void {
    this.importedLabel = label;
    this.root.classList.toggle("is-imported", label !== null);
  }

  onBarSelect(handler: () => void): void {
    this.barSelectHandler = handler;
  }

  onBarDeselect(handler: () => void): void {
    this.barDeselectHandler = handler;
  }

  hasSelection(): boolean {
    return this.selectedId !== null;
  }

  getCompactContentHeightPx(): number {
    const toolbarH =
      Math.round(this.toolbarEl.getBoundingClientRect().height) ||
      this.toolbarEl.offsetHeight ||
      DEFAULT_TOOLBAR_H;
    return toolbarH + TIMELINE_TRACKS_H;
  }

  tick(): void {
    if (this.records.some((record) => record.endedAt === null)) {
      this.draw();
    }
  }


  private get timeAreaW(): number {
    return Math.max(this.width - GUTTER_W, 1);
  }

  private pxPerMs(): number {
    return this.timeAreaW / this.viewSpan;
  }

  private timeToX(ts: number): number {
    return GUTTER_W + (ts - this.viewStart) * this.pxPerMs();
  }


  private bindInteractions(): void {
    this.zoomInButton.addEventListener("click", () => {
      this.zoomAt(this.width / 2, ZOOM_FACTOR);
    });
    this.zoomOutButton.addEventListener("click", () => {
      this.zoomAt(this.width / 2, 1 / ZOOM_FACTOR);
    });
    this.fitButton.addEventListener("click", () => {
      this.keepFitted = true;
      const span = computeTimeSpan(this.records, Date.now());
      if (span) {
        const target = this.fitTarget(span);
        this.animateViewTo(target.start, target.span);
      } else {
        this.draw();
      }
    });

    this.viewportEl.addEventListener(
      "wheel",
      (ev) => {
        ev.preventDefault();
        const rect = this.viewportEl.getBoundingClientRect();
        const localX = ev.clientX - rect.left;
        if (ev.shiftKey) {
          this.panByPixels(ev.deltaY);
          return;
        }
        if (Math.abs(ev.deltaX) > Math.abs(ev.deltaY)) {
          this.panByPixels(ev.deltaX);
          return;
        }
        this.zoomAt(localX, Math.exp(-ev.deltaY * 0.0018));
      },
      { passive: false },
    );

    this.viewportEl.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      if ((ev.target as HTMLElement | null)?.closest("button")) return;
      this.cancelViewAnim();
      this.dragging = true;
      this.didDrag = false;
      this.dragStartX = ev.clientX;
      this.dragViewStart = this.viewStart;
    });

    this.viewportEl.addEventListener("pointermove", (ev) => {
      if (!this.dragging) return;
      const dx = ev.clientX - this.dragStartX;
      if (!this.didDrag && Math.abs(dx) < DRAG_THRESHOLD_PX) {
        return;
      }
      if (!this.didDrag) {
        this.didDrag = true;
        this.viewportEl.setPointerCapture(ev.pointerId);
        this.viewportEl.classList.add("is-panning");
      }
      this.keepFitted = false;
      this.viewStart = this.dragViewStart - (dx / this.timeAreaW) * this.viewSpan;
      this.clampView();
      this.draw();
    });

    const endDrag = (ev: PointerEvent): void => {
      if (!this.dragging) return;
      this.dragging = false;
      this.viewportEl.classList.remove("is-panning");
      if (this.viewportEl.hasPointerCapture(ev.pointerId)) {
        this.viewportEl.releasePointerCapture(ev.pointerId);
      }
      if (!this.didDrag) this.selectAt(ev.clientX, ev.clientY);
      window.setTimeout(() => {
        this.didDrag = false;
      }, 0);
    };
    this.viewportEl.addEventListener("pointerup", endDrag);
    this.viewportEl.addEventListener("pointercancel", endDrag);
  }

  private selectAt(clientX: number, clientY: number): void {
    const svgRect = this.svg.getBoundingClientRect();
    const x = clientX - svgRect.left;
    const y = clientY - svgRect.top;
    let next: string | null = null;
    if (x >= GUTTER_W) {
      const px = this.pxPerMs();
      const t = this.viewStart + (x - GUTTER_W) / px;
      const halfTolMs = HIT_MIN_W / 2 / px;
      const trackIndex = Math.floor((y - RULER_H) / LANE_H);
      const track = TIMELINE_TRACKS[trackIndex];
      if (track) {
        let best: { id: string; width: number } | null = null;
        const now = Date.now();
        for (const record of this.records) {
          if (trackOf(record) !== track.id) continue;
          const end = record.endedAt ?? now;
          if (t < record.startedAt - halfTolMs || t > end + halfTolMs) {
            continue;
          }
          const width = end - record.startedAt;
          if (!best || width < best.width) best = { id: record.id, width };
        }
        next = best?.id ?? null;
      }
    }
    if (next !== this.selectedId) {
      this.selectedId = next;
      this.draw();
      if (next !== null) {
        this.barSelectHandler?.();
      } else {
        this.barDeselectHandler?.();
      }
    } else if (next !== null) {
      this.barSelectHandler?.();
    }
  }

  private panByPixels(px: number): void {
    if (px === 0) return;
    this.keepFitted = false;
    this.viewStart -= (px / this.timeAreaW) * this.viewSpan;
    this.clampView();
    this.draw();
  }

  private zoomAt(anchorX: number, factor: number): void {
    if (this.timeAreaW <= 0) return;
    const anchorRatio = Math.min(
      Math.max((anchorX - GUTTER_W) / this.timeAreaW, 0),
      1,
    );
    const anchorT = this.viewStart + anchorRatio * this.viewSpan;
    const totalSpan = this.totalSpanMs();
    let span = this.viewSpan / factor;
    span = Math.min(
      Math.max(span, MIN_VIEW_SPAN_MS),
      Math.max(totalSpan * 4, MIN_VIEW_SPAN_MS),
    );
    const target = this.clampTarget(anchorT - anchorRatio * span, span);
    this.keepFitted = false;
    this.animateViewTo(target.start, target.span);
  }


  private animateViewTo(start: number, span: number): void {
    this.cancelViewAnim();
    if (
      Math.abs(start - this.viewStart) < 1 &&
      Math.abs(span - this.viewSpan) < 1
    ) {
      this.draw();
      return;
    }
    const anim = {
      start0: this.viewStart,
      span0: this.viewSpan,
      start1: start,
      span1: span,
      t0: performance.now(),
      rafId: 0,
    };
    this.viewAnim = anim;
    const step = (now: number): void => {
      if (this.viewAnim !== anim) return;
      const p = Math.min((now - anim.t0) / VIEW_ANIM_MS, 1);
      const e = 1 - (1 - p) ** 3;
      this.viewStart = anim.start0 + (anim.start1 - anim.start0) * e;
      this.viewSpan = anim.span0 + (anim.span1 - anim.span0) * e;
      this.draw();
      if (p < 1) {
        anim.rafId = window.requestAnimationFrame(step);
      } else {
        this.viewAnim = null;
        this.draw();
      }
    };
    anim.rafId = window.requestAnimationFrame(step);
  }

  private cancelViewAnim(): void {
    const anim = this.viewAnim;
    if (!anim) return;
    this.viewAnim = null;
    window.cancelAnimationFrame(anim.rafId);
  }


  private totalSpanMs(): number {
    const span = computeTimeSpan(this.records, Date.now());
    return span ? span.end - span.start : MIN_VIEW_SPAN_MS;
  }

  private clampTarget(
    start: number,
    span: number,
  ): { start: number; span: number } {
    const spanInfo = computeTimeSpan(this.records, Date.now());
    if (!spanInfo) return { start, span };
    const minStart = spanInfo.start - span * 0.9;
    const maxStart = spanInfo.end - span * 0.1;
    const clamped =
      maxStart > minStart ? Math.min(Math.max(start, minStart), maxStart) : start;
    return { start: clamped, span };
  }

  private clampView(): void {
    const target = this.clampTarget(this.viewStart, this.viewSpan);
    this.viewStart = target.start;
    this.viewSpan = target.span;
  }

  private fitTarget(span: {
    start: number;
    end: number;
  }): { start: number; span: number } {
    const pad = Math.max(
      (span.end - span.start) * FIT_PAD_RATIO,
      FIT_PAD_MIN_MS,
    );
    return { start: span.start, span: span.end - span.start + pad };
  }

  private clearTimelineSvg(): void {
    clearKeyedChildren(this.rulerG);
    clearKeyedChildren(this.trackG);
    clearKeyedChildren(this.barsG);
  }

  private draw(): void {
    const now = Date.now();
    const span = computeTimeSpan(this.records, now);
    this.width = this.viewportEl.clientWidth;
    if (!span || this.records.length === 0) {
      this.clearTimelineSvg();
      this.svg.setAttribute("height", "0");
      this.detailEl.hidden = true;
      this.zoomLabel.textContent = "—";
      this.updateStatus(0, null);
      return;
    }
    if (this.keepFitted) {
      const target = this.fitTarget(span);
      const drift =
        Math.abs(target.start - this.viewStart) +
        Math.abs(target.span - this.viewSpan);
      if (this.viewAnim) {
        const goalDrift =
          Math.abs(target.start - this.viewAnim.start1) +
          Math.abs(target.span - this.viewAnim.span1);
        if (goalDrift > this.viewSpan * FIT_ANIM_DRIFT) {
          this.cancelViewAnim();
        }
      }
      if (!this.viewAnim) {
        const idleFor = now - this.lastRecordChangeAt;
        if (
          drift > this.viewSpan * FIT_ANIM_DRIFT &&
          idleFor >= VIEW_ANIM_IDLE_MS
        ) {
          this.animateViewTo(target.start, target.span);
        } else {
          this.viewStart = target.start;
          this.viewSpan = target.span;
        }
      }
    }
    this.timeZero = span.start;
    if (this.width <= 0) return;

    const visible =
      this.records.length > MAX_RENDER_BARS
        ? this.records.slice(this.records.length - MAX_RENDER_BARS)
        : this.records;

    const barsByTrack = new Map<
      TimelineTrackId,
      ReturnType<typeof assignLanes<LlmTimelineRecord>>["bars"]
    >();
    for (const track of TIMELINE_TRACKS) {
      const grouped = visible.filter(
        (record) => trackOf(record) === track.id,
      );
      barsByTrack.set(track.id, assignLanes(grouped, now).bars);
    }

    const height = RULER_H + TIMELINE_TRACKS.length * LANE_H + 1;
    this.svg.setAttribute("width", String(this.width));
    this.svg.setAttribute("height", String(height));
    this.areaClipRect.setAttribute("x", String(GUTTER_W));
    this.areaClipRect.setAttribute("y", "0");
    this.areaClipRect.setAttribute(
      "width",
      String(Math.max(this.width - GUTTER_W, 0)),
    );
    this.areaClipRect.setAttribute("height", String(height));
    this.drawRuler();
    this.drawTrackLanes();
    this.drawBars(barsByTrack);
    this.zoomLabel.textContent = formatDuration(this.viewSpan);
    this.zoomLabel.title = uiText("Visible span");
    this.updateStatus(visible.length, span);
    this.drawDetail();
  }

  private drawRuler(): void {
    const step = chooseRulerStep(this.viewSpan, this.timeAreaW);
    const height = Number(this.svg.getAttribute("height")) || RULER_H;
    const viewEnd = this.viewStart + this.viewSpan;

    type RulerSpec =
      | { kind: "baseline"; key: string; width: number }
      | { kind: "grid"; key: string; x: number; height: number }
      | { kind: "label"; key: string; x: number; text: string };

    const specs: RulerSpec[] = [
      { kind: "baseline", key: "baseline", width: this.width },
    ];
    for (
      let ts = firstTickAtOrAfter(this.viewStart, step);
      ts <= viewEnd;
      ts += step
    ) {
      const x = this.timeToX(ts);
      specs.push(
        { kind: "grid", key: `grid:${ts}`, x, height },
        {
          kind: "label",
          key: `label:${ts}`,
          x: x + 4,
          text: formatRulerLabel(ts, step, this.timeZero),
        },
      );
    }

    const patchRuler = (el: Element, spec: RulerSpec): void => {
      if (spec.kind === "baseline") {
        el.setAttribute("x1", String(GUTTER_W));
        el.setAttribute("x2", String(spec.width));
        el.setAttribute("y1", String(RULER_H - 0.5));
        el.setAttribute("y2", String(RULER_H - 0.5));
      } else if (spec.kind === "grid") {
        el.setAttribute("x1", String(spec.x));
        el.setAttribute("x2", String(spec.x));
        el.setAttribute("y1", String(RULER_H));
        el.setAttribute("y2", String(spec.height));
      } else {
        el.setAttribute("x", String(spec.x));
        el.setAttribute("y", String(RULER_H - 8));
        el.textContent = spec.text;
      }
    };

    reconcileKeyedChildren(this.rulerG, specs, {
      key: (spec) => spec.key,
      signature: (spec) => JSON.stringify(spec),
      create: (spec) => {
        const el = document.createElementNS(
          SVG_NS,
          spec.kind === "label" ? "text" : "line",
        );
        el.setAttribute(
          "class",
          spec.kind === "baseline"
            ? "tl-baseline"
            : spec.kind === "grid"
              ? "tl-grid"
              : "tl-tick-label",
        );
        patchRuler(el, spec);
        return el;
      },
      update: (el, spec) => {
        patchRuler(el, spec);
      },
    });
  }

  private drawTrackLanes(): void {
    const height = Number(this.svg.getAttribute("height")) || RULER_H;

    type LaneSpec =
      | { kind: "gutter"; key: string; height: number }
      | { kind: "line"; key: string; cls: string; x1: number; x2: number; y1: number; y2: number }
      | { kind: "label"; key: string; y: number; text: string };

    const specs: LaneSpec[] = [
      { kind: "gutter", key: "gutter", height },
      {
        kind: "line",
        key: "bottom",
        cls: "tl-baseline",
        x1: 0,
        x2: this.width,
        y1: height - 0.5,
        y2: height - 0.5,
      },
      {
        kind: "line",
        key: "divider",
        cls: "tl-track-divider",
        x1: GUTTER_W - 0.5,
        x2: GUTTER_W - 0.5,
        y1: 0,
        y2: height,
      },
    ];

    let y = RULER_H;
    for (const track of TIMELINE_TRACKS) {
      if (track !== TIMELINE_TRACKS[0]) {
        specs.push({
          kind: "line",
          key: `sep:${track.id}`,
          cls: "tl-track-sep",
          x1: 0,
          x2: this.width,
          y1: y - 0.5,
          y2: y - 0.5,
        });
      }
      specs.push({
        kind: "label",
        key: `label:${track.id}`,
        y: y + LANE_H / 2 + 3.5,
        text: track.label,
      });
      y += LANE_H;
    }

    const patchLane = (el: Element, spec: LaneSpec): void => {
      if (spec.kind === "gutter") {
        el.setAttribute("x", "0");
        el.setAttribute("y", "0");
        el.setAttribute("width", String(GUTTER_W));
        el.setAttribute("height", String(spec.height));
      } else if (spec.kind === "line") {
        el.setAttribute("x1", String(spec.x1));
        el.setAttribute("x2", String(spec.x2));
        el.setAttribute("y1", String(spec.y1));
        el.setAttribute("y2", String(spec.y2));
      } else {
        el.setAttribute("x", "10");
        el.setAttribute("y", String(spec.y));
        el.textContent = spec.text;
      }
    };

    reconcileKeyedChildren(this.trackG, specs, {
      key: (spec) => spec.key,
      signature: (spec) => JSON.stringify(spec),
      create: (spec) => {
        const tag =
          spec.kind === "gutter" ? "rect" : spec.kind === "line" ? "line" : "text";
        const el = document.createElementNS(SVG_NS, tag);
        el.setAttribute(
          "class",
          spec.kind === "gutter"
            ? "tl-gutter-bg"
            : spec.kind === "line"
              ? spec.cls
              : "tl-track-label",
        );
        patchLane(el, spec);
        return el;
      },
      update: (el, spec) => {
        patchLane(el, spec);
      },
    });
  }

  private drawBars(
    trackYields: Map<TimelineTrackId, TimelineBar<LlmTimelineRecord>[]>,
  ): void {
    const pxPerMs = this.pxPerMs();

    type BarElemSpec = {
      key: string;
      sig: string;
      build: () => SVGElement;
    };
    const specs: BarElemSpec[] = [];

    let trackIndex = 0;
    for (const track of TIMELINE_TRACKS) {
      const bars = trackYields.get(track.id) ?? [];
      const rowTop = RULER_H + trackIndex * LANE_H;
      const laneY = rowTop + BAR_Y_OFFSET;
      for (const bar of bars) {
        const x = this.timeToX(bar.start);
        const rawW = (bar.end - bar.start) * pxPerMs;
        const w = Math.max(rawW, BAR_MIN_W);
        const x0 = Math.max(x, -w);
        const x1 = Math.min(x + w, this.width + w);
        const baseW = Math.max(x1 - x0, BAR_MIN_W);
        const record = bar.record;
        const hasPhases =
          record.kind === "llm" &&
          record.stream &&
          record.firstEventAt !== undefined &&
          !record.error &&
          record.doneReason !== "error";
        const rectClass = hasPhases
          ? `${this.barClasses(track.id, record)} is-base`
          : this.barClasses(track.id, record);

        specs.push({
          key: `rect:${record.id}`,
          sig: `${rectClass}:${x0}:${laneY}:${baseW}`,
          build: () => {
            const rect = document.createElementNS(SVG_NS, "rect");
            rect.setAttribute("class", rectClass);
            rect.setAttribute("x", String(x0));
            rect.setAttribute("y", String(laneY));
            rect.setAttribute("width", String(baseW));
            rect.setAttribute("height", String(BAR_H));
            rect.setAttribute("rx", "3");
            return rect;
          },
        });

        if (hasPhases && record.firstEventAt !== undefined) {
          const firstEventAt = record.firstEventAt;
          const clipId = `tl-clip-${record.id}`;
          specs.push({
            key: `seg:${record.id}`,
            sig: JSON.stringify([
              x,
              x0,
              laneY,
              baseW,
              pxPerMs,
              bar.start,
              bar.end,
              firstEventAt,
              record.reasoningStartAt ?? null,
              record.reasoningEndAt ?? null,
              record.contentStartAt ?? null,
              record.contentEndAt ?? null,
              record.endedAt ?? null,
            ]),
            build: () => {
              const defs = document.createElementNS(SVG_NS, "defs");
              const clipPath = document.createElementNS(SVG_NS, "clipPath");
              clipPath.setAttribute("id", clipId);
              const clipRect = document.createElementNS(SVG_NS, "rect");
              clipRect.setAttribute("x", String(x0));
              clipRect.setAttribute("y", String(laneY));
              clipRect.setAttribute("width", String(baseW));
              clipRect.setAttribute("height", String(BAR_H));
              clipRect.setAttribute("rx", "3");
              clipPath.append(clipRect);
              defs.append(clipPath);

              const segG = document.createElementNS(SVG_NS, "g");
              segG.setAttribute("clip-path", `url(#${clipId})`);
              segG.append(defs);

              this.appendPhaseRect(
                segG,
                "tl-bar is-wait",
                x,
                laneY,
                (firstEventAt - bar.start) * pxPerMs,
              );
              if (record.reasoningStartAt !== undefined) {
                const end =
                  record.reasoningEndAt ??
                  (record.endedAt === null ? bar.end : record.reasoningStartAt);
                this.appendPhaseRect(
                  segG,
                  "tl-bar is-reasoning",
                  x + (record.reasoningStartAt - bar.start) * pxPerMs,
                  laneY,
                  (end - record.reasoningStartAt) * pxPerMs,
                );
              }
              if (record.contentStartAt !== undefined) {
                const end =
                  record.contentEndAt ??
                  (record.endedAt === null ? bar.end : record.contentStartAt);
                this.appendPhaseRect(
                  segG,
                  "tl-bar is-content",
                  x + (record.contentStartAt - bar.start) * pxPerMs,
                  laneY,
                  (end - record.contentStartAt) * pxPerMs,
                );
              }
              return segG;
            },
          });

          if (record.id === this.selectedId) {
            specs.push({
              key: `outline:${record.id}`,
              sig: `${x0}:${laneY}:${baseW}`,
              build: () => {
                const outline = document.createElementNS(SVG_NS, "rect");
                outline.setAttribute("class", "tl-select-outline");
                outline.setAttribute("x", String(x0));
                outline.setAttribute("y", String(laneY));
                outline.setAttribute("width", String(baseW));
                outline.setAttribute("height", String(BAR_H));
                outline.setAttribute("rx", "3");
                return outline;
              },
            });
          }
        }

        const hitX = Math.max(x - (HIT_MIN_W - Math.min(rawW, HIT_MIN_W)) / 2, 0);
        const hitY = Math.max(rowTop - HIT_MIN_H_PAD, RULER_H);
        const hitW = Math.max(rawW, HIT_MIN_W);
        const hitH = LANE_H + HIT_MIN_H_PAD * 2;
        const titleText = barTitle(record);
        specs.push({
          key: `hit:${record.id}`,
          sig: `${hitX}:${hitY}:${hitW}:${hitH}:${titleText}`,
          build: () => {
            const hit = document.createElementNS(SVG_NS, "rect");
            hit.setAttribute("class", "tl-hit");
            hit.setAttribute("x", String(hitX));
            hit.setAttribute("y", String(hitY));
            hit.setAttribute("width", String(hitW));
            hit.setAttribute("height", String(hitH));
            hit.setAttribute("data-id", record.id);
            const tooltip = document.createElementNS(SVG_NS, "title");
            tooltip.textContent = titleText;
            hit.append(tooltip);
            return hit;
          },
        });
      }
      trackIndex += 1;
    }

    reconcileKeyedChildren(this.barsG, specs, {
      key: (spec) => spec.key,
      signature: (spec) => spec.sig,
      create: (spec) => spec.build(),
      update: (el, spec) => {
        const next = spec.build();
        for (const attr of Array.from(el.attributes)) {
          if (!next.hasAttribute(attr.name)) el.removeAttribute(attr.name);
        }
        for (const attr of Array.from(next.attributes)) {
          el.setAttribute(attr.name, attr.value);
        }
        el.replaceChildren(...Array.from(next.childNodes));
      },
    });
  }

  private appendPhaseRect(
    target: SVGGElement,
    cls: string,
    x: number,
    y: number,
    wPx: number,
  ): void {
    if (!(wPx > 0)) return;
    const rect = document.createElementNS(SVG_NS, "rect");
    rect.setAttribute("class", cls);
    rect.setAttribute("x", String(x));
    rect.setAttribute("y", String(y));
    rect.setAttribute("width", String(Math.max(wPx, 2)));
    rect.setAttribute("height", String(BAR_H));
    rect.setAttribute("rx", "1");
    target.append(rect);
  }

  private barClasses(track: TimelineTrackId, record: LlmTimelineRecord): string {
    const classes = ["tl-bar", `is-${track}`];
    if (isTimelineRecordError(record)) {
      classes.push("is-error");
    }
    if (record.endedAt === null) classes.push("is-inflight");
    if (record.id === this.selectedId) classes.push("is-selected");
    return classes.join(" ");
  }

  private updateStatus(
    rendered: number,
    span: { start: number; end: number } | null,
  ): void {
    if (!span) {
      this.statusEl.textContent = "";
      return;
    }
    const totalLlm = this.records.reduce(
      (acc, record) =>
        record.kind === "llm" ? acc + (record.durationMs ?? 0) : acc,
      0,
    );
    const totalTools = this.records.reduce(
      (acc, record) =>
        record.kind === "tool" ? acc + (record.durationMs ?? 0) : acc,
      0,
    );
    for (const label of this.legendLabels) {
      const text = uiText(label.dataset.legend ?? "");
      label.textContent = text;
      label.parentElement?.setAttribute("title", text);
    }
    const parts = [
      uiText("{count} records", { count: this.records.length }),
      uiText("span {duration}", { duration: formatDuration(span.end - span.start) }),
      uiText("LLM {duration}", { duration: formatDuration(totalLlm) }),
    ];
    if (totalTools > 0) parts.push(uiText("Tools {duration}", { duration: formatDuration(totalTools) }));
    if (this.records.length > rendered) {
      parts.push(uiText("rendering latest {count}", { count: rendered }));
    }
    if (this.truncatedCount > 0) {
      parts.push(uiText("truncated {count} oldest", { count: this.truncatedCount }));
    }
    if (this.importedLabel !== null) {
      parts.unshift(uiText("imported: {label}", { label: this.importedLabel }));
    }
    this.statusEl.textContent = parts.join(" · ");
  }


  private drawDetail(): void {
    const record = this.records.find((item) => item.id === this.selectedId);
    if (!record) {
      this.detailEl.hidden = true;
      this.detailEl.replaceChildren();
      this.detailSignature = null;
      return;
    }
    const signature = JSON.stringify(record, (key, value) =>
      typeof value === "string" && key.endsWith("Raw")
        ? value.length
        : value,
    );
    if (!this.detailEl.hidden && this.detailSignature === signature) return;

    this.detailEl.hidden = false;
    this.detailEl.replaceChildren();

    const head = document.createElement("div");
    head.className = "timeline-detail-head";
    const title = document.createElement("span");
    title.className = "timeline-detail-title";
    const subtitle = document.createElement("span");
    subtitle.className = "timeline-detail-subtitle";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "timeline-detail-close";
    close.title = uiText("Clear selection");
    close.setAttribute("aria-label", uiText("Clear selection"));
    close.textContent = "✕";
    close.addEventListener("click", () => {
      this.selectedId = null;
      this.draw();
      this.barDeselectHandler?.();
    });
    head.append(title, subtitle, close);

    const grid = document.createElement("div");
    grid.className = "timeline-detail-grid";
    const cols: HTMLElement[] = [];
    const raws = document.createElement("div");
    raws.className = "timeline-detail-raws";
    const errEl =
      record.error !== undefined ? errorStrip(record.error) : null;

    const liveDuration = (
      startedAt: number,
      endedAt: number | null,
    ): string =>
      endedAt === null
        ? `${formatDuration(Date.now() - startedAt)}…`
        : formatDuration(record.durationMs ?? 0);

    if (record.kind === "user") {
      title.textContent = record.label || "(no text)";
      subtitle.textContent = uiText("user prompt");
      cols.push(
        col(
          uiText("Timing"),
          Clock,
          row(
            uiText("Time"),
            formatClock(record.startedAt),
            new Date(record.startedAt).toLocaleString(),
          ),
          row(uiText("Marker"), uiText("point in time")),
        ),
      );
      raws.append(rawPane("Prompt", Pencil, record.promptRaw));
    } else if (record.kind === "tool") {
      title.textContent = record.name;
      subtitle.textContent = uiText("tool execution{value}", { value: record.status ? ` · ${record.status}` : "" });
      cols.push(
        col(
          uiText("Execution"),
          Wrench,
          row(
            uiText("Start"),
            formatClock(record.startedAt),
            new Date(record.startedAt).toLocaleString(),
          ),
          row(uiText("Duration"), liveDuration(record.startedAt, record.endedAt)),
          row(uiText("Status"), record.status ?? "—"),
          row(uiText("ToolCall"), record.toolCallId ?? "—"),
        ),
      );
      const left = document.createElement("div");
      left.className = "timeline-raw-col";
      left.append(rawPane("Arguments", Terminal, record.argsRaw));
      const right = document.createElement("div");
      right.className = "timeline-raw-col";
      right.append(rawPane("Result", ScrollText, record.resultRaw));
      raws.append(left, right);
    } else {
      title.textContent = record.model;
      const brand = matchModelBrand({ modelId: record.model });
      if (brand) {
        const icon = createBrandIcon(brand, 14);
        icon.classList.add("timeline-brand-icon");
        head.prepend(icon);
      }
      subtitle.textContent = `${record.purpose ?? "llm"}${
        record.iteration !== undefined ? ` · #${record.iteration}` : ""
      } · ${record.stream ? "stream" : "once"}`;
      cols.push(
        col(
          uiText("Timing"),
          Clock,
          row(
            uiText("Start"),
            formatClock(record.startedAt),
            new Date(record.startedAt).toLocaleString(),
          ),
          row(uiText("Duration"), liveDuration(record.startedAt, record.endedAt)),
          row(uiText("Attempts"), String(record.attempts)),
          row(
            uiText("HTTP"),
            record.httpStatus !== undefined ? String(record.httpStatus) : "—",
          ),
          row(uiText("Done"), record.doneReason ?? "—"),
        ),
      );

      if (record.firstEventAt !== undefined) {
        const phaseRows = [
          row(uiText("Wait"), formatDuration(record.firstEventAt - record.startedAt)),
        ];
        if (
          record.reasoningStartAt !== undefined &&
          record.reasoningEndAt !== undefined
        ) {
          phaseRows.push(
            row(
              uiText("Reasoning"),
              formatDuration(record.reasoningEndAt - record.reasoningStartAt),
            ),
          );
        }
        if (
          record.contentStartAt !== undefined &&
          record.contentEndAt !== undefined
        ) {
          phaseRows.push(
            row(
              uiText("Content"),
              formatDuration(record.contentEndAt - record.contentStartAt),
            ),
          );
        }
        cols.push(col(uiText("Phases"), Hourglass, ...phaseRows));
      }

      const hasTokens =
        record.promptTokens !== undefined ||
        record.completionTokens !== undefined ||
        record.totalTokens !== undefined;
      if (hasTokens) {
        cols.push(
          col(
            uiText("Tokens"),
            Coins,
            row(uiText("Prompt"), optionalNum(record.promptTokens)),
            row(uiText("Completion"), optionalNum(record.completionTokens)),
            row(uiText("Cached"), optionalNum(record.cachedTokens)),
            row(uiText("Cache write"), optionalNum(record.cacheWriteTokens)),
            row(uiText("Total"), optionalNum(record.totalTokens)),
          ),
        );
      }

      const tools = record.toolNames?.length
        ? `${record.toolCallCount} (${record.toolNames.join(", ")})`
        : record.toolCallCount !== undefined
          ? String(record.toolCallCount)
          : "—";
      cols.push(
        col(
          uiText("Output"),
          FileText,
          row(uiText("Text chars"), optionalNum(record.textChars)),
          row(uiText("Reasoning chars"), optionalNum(record.reasoningChars)),
          row(uiText("Tools"), tools),
        ),
        col(
          uiText("Request"),
          Send,
          row(uiText("Messages"), String(record.messageCount)),
          row(uiText("Tool defs"), String(record.toolDefCount)),
        ),
      );

      const left = document.createElement("div");
      left.className = "timeline-raw-col";
      left.append(rawPane("Request payload", Braces, record.reqRaw));
      const right = document.createElement("div");
      right.className = "timeline-raw-col";
      const streamSections: string[] = [];
      if (record.reasoningRaw !== undefined) {
        streamSections.push(
          `───── reasoning (${record.reasoningRaw.length.toLocaleString()} chars) ─────\n${record.reasoningRaw}`,
        );
      }
      if (record.textRaw !== undefined) {
        streamSections.push(
          `───── response (${record.textRaw.length.toLocaleString()} chars) ─────\n${record.textRaw}`,
        );
      }
      right.append(
        rawPane(
          "Stream",
          MessageSquare,
          streamSections.length > 0
            ? streamSections.join("\n\n")
            : undefined,
        ),
      );
      raws.append(left, right);
    }

    grid.style.gridTemplateColumns = `repeat(${cols.length}, minmax(0, 1fr))`;
    grid.append(...cols);

    this.detailEl.append(head);
    if (errEl) this.detailEl.append(errEl);
    this.detailEl.append(grid, raws);
    this.detailSignature = signature;
  }
}

function iconlessButton(label: string, title: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "timeline-zoom-btn";
  button.title = title;
  button.setAttribute("aria-label", title);
  button.textContent = label;
  return button;
}

function barTitle(record: LlmTimelineRecord): string {
  if (record.kind === "user") {
    return uiText("user · {value} · {value2}", { value: record.label || "(no text)", value2: formatClock(record.startedAt) });
  }
  if (record.kind === "tool") {
    const duration =
      record.endedAt === null
        ? `${formatDuration(Date.now() - record.startedAt)}…`
        : formatDuration(record.durationMs ?? 0);
    return [
      `tool · ${record.name}`,
      duration,
      formatClock(record.startedAt),
      ...(record.status ? [record.status] : []),
      ...(record.error ? [record.error] : []),
    ].join(" · ");
  }
  const duration =
    record.endedAt === null
      ? `${formatDuration(Date.now() - record.startedAt)}…`
      : formatDuration(record.durationMs ?? 0);
  return [
    `${record.purpose ?? "llm"}${record.iteration !== undefined ? ` #${record.iteration}` : ""}`,
    record.model,
    duration,
    formatClock(record.startedAt),
    ...(record.attempts > 1 ? [`${record.attempts} attempts`] : []),
    ...(record.error ? [record.error] : []),
  ].join(" · ");
}

function section(label: string, icon?: IconNode): HTMLElement {
  const el = document.createElement("div");
  el.className = "timeline-detail-section";
  if (icon) el.append(createLucideIcon(icon, { size: 12 }));
  const text = document.createElement("span");
  text.textContent = label;
  el.append(text);
  return el;
}

function col(
  label: string,
  icon: IconNode,
  ...rows: HTMLElement[]
): HTMLElement {
  const el = document.createElement("div");
  el.className = "timeline-detail-col";
  el.append(section(label, icon), ...rows);
  return el;
}

function errorStrip(message: string): HTMLElement {
  const el = document.createElement("div");
  el.className = "timeline-detail-error";
  el.append(createLucideIcon(TriangleAlert, { size: 12 }));
  const text = document.createElement("span");
  text.textContent = message;
  el.append(text);
  return el;
}

function row(label: string, value: string, title?: string): HTMLElement {
  const el = document.createElement("div");
  el.className = "timeline-detail-row";
  const labelEl = document.createElement("span");
  labelEl.className = "timeline-detail-label";
  labelEl.textContent = label;
  const valueEl = document.createElement("span");
  valueEl.className = "timeline-detail-value";
  valueEl.textContent = value;
  if (title) valueEl.title = title;
  el.append(labelEl, valueEl);
  return el;
}

function rawPane(
  title: string,
  icon: IconNode,
  text: string | undefined,
): HTMLElement {
  const el = document.createElement("div");
  el.className = "timeline-raw-pane";
  const heading = document.createElement("div");
  heading.className = "timeline-raw-title";
  heading.append(createLucideIcon(icon, { size: 12 }));
  const label = document.createElement("span");
  label.textContent =
    text !== undefined
      ? uiText("{title} · {length} chars", { title: title, length: text.length.toLocaleString() })
      : uiText("{title} · no data", { title: title });
  heading.append(label);
  if (text !== undefined) {
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "timeline-raw-copy";
    copy.title = uiText("Copy to clipboard");
    copy.setAttribute("aria-label", uiText("Copy {title}", { title: title }));
    copy.append(createLucideIcon(Copy, { size: 12 }));
    copy.addEventListener("click", async () => {
      let ok = false;
      try {
        await navigator.clipboard.writeText(text);
        ok = true;
      } catch {
        ok = copyTextFallback(text);
      }
      if (!ok) return;
      copy.replaceChildren(createLucideIcon(Check, { size: 12 }));
      copy.classList.add("is-copied");
      copy.title = uiText("Copied");
      window.setTimeout(() => {
        copy.replaceChildren(createLucideIcon(Copy, { size: 12 }));
        copy.classList.remove("is-copied");
        copy.title = uiText("Copy to clipboard");
      }, 1_200);
    });
    heading.append(copy);
  }
  const pre = document.createElement("pre");
  pre.textContent = text ?? uiText("— raw payload stripped (aged out) or unavailable —");
  el.append(heading, pre);
  return el;
}

function copyTextFallback(text: string): boolean {
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.append(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}

function optionalNum(value: number | undefined): string {
  return value !== undefined ? String(value) : "—";
}
