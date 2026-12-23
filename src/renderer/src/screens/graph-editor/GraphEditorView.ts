import {
  ArrowLeft,
  Box,
  CircleHelp,
  Download,
  GripVertical,
  Plug,
  Plus,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  X,
  type IconNode,
} from "lucide";
import { createLucideIcon } from "../../ui/originalIcons.js";
import { reconcileKeyedChildren } from "../../ui/reconcileKeyedChildren.js";
import {
  bindDraggableTitle,
  type DraggableTitleHandle,
} from "../../ui/draggableTitle.js";
import { AppDropdown } from "../../ui/appDropdown.js";
import actionsOverlayIconUrl from "../../assets/graph-editor/actions.svg";
import "../../dev-tools/dev-tools.css";
import "../setting/setting.css";
import type { GraphConfigJson } from "./graphConfigEdit.js";
import {
  GraphEditorCanvas,
  type SelectedWire,
} from "./GraphEditorCanvas.js";
import type { NodeLayoutMap } from "./graphEditorLayout.js";
import { NEON_PALETTE } from "./neonPalette.js";
import {
  bindDetailsTip,
  bindInspectorTip,
  disposeInspectorTip,
  hideDetailsTip,
  hideInspectorTip,
} from "./inspectorTip.js";
import "./graph-editor.css";
import { GraphEditorFeedback, type GraphEditorNotice } from "./GraphEditorFeedback.js";
import type { GraphIssue, GraphValidation } from "../../../../agent/fsm/authoring/diagnostics.js";
import { t } from "../../../../i18n/t.js";

const INSPECTOR_WIDTH_STORAGE_KEY = "jellybot.graphEditor.inspectorWidth";
const INSPECTOR_WIDTH_DEFAULT = 300;
const INSPECTOR_WIDTH_MIN = 220;
const INSPECTOR_WIDTH_MAX = 480;

function clampInspectorWidth(px: number): number {
  return Math.min(
    INSPECTOR_WIDTH_MAX,
    Math.max(INSPECTOR_WIDTH_MIN, Math.round(px)),
  );
}

function readStoredInspectorWidth(): number {
  try {
    const raw =
      localStorage.getItem(INSPECTOR_WIDTH_STORAGE_KEY) ??
      localStorage.getItem("jellybot.graphEditor.panelWidth");
    if (!raw) return INSPECTOR_WIDTH_DEFAULT;
    const n = Number(raw);
    if (!Number.isFinite(n)) return INSPECTOR_WIDTH_DEFAULT;
    return clampInspectorWidth(n);
  } catch {
    return INSPECTOR_WIDTH_DEFAULT;
  }
}

function writeStoredInspectorWidth(px: number): void {
  try {
    localStorage.setItem(
      INSPECTOR_WIDTH_STORAGE_KEY,
      String(clampInspectorWidth(px)),
    );
  } catch {
  }
}

function createActionOverlayIcon(size = 18): HTMLImageElement {
  const icon = document.createElement("img");
  icon.src = actionsOverlayIconUrl;
  icon.width = size;
  icon.height = size;
  icon.alt = "";
  icon.draggable = false;
  icon.setAttribute("aria-hidden", "true");
  return icon;
}

export type GraphEditorViewCallbacks = {
  onBack: () => void;
  onSave: () => void;
  onValidate: () => void;
  onLocateIssue: (issue: GraphIssue) => boolean;
  onCommit: () => void;
  onExport: () => void;
  onAddNode: () => void;
  onNodeSelect: (nodeId: string) => void;
  onNodeLayoutChange: (nodeLayout: NodeLayoutMap) => void;
  onWireNodes: (fromNodeId: string, toNodeId: string) => void;
  onWireSelect: (fromNodeId: string, toNodeId: string) => void;
  onClearSelection: () => void;
  onDeleteSelection: () => void;
  onAutoArrange: () => void;
  onNodeNameChange: (name: string) => void;
  onSelfLoopChange: (enabled: boolean) => void;
  onSelectAction: (index: number | null) => void;
  onCloseActionOverlay: () => void;
  onAddAction: (actionType: string) => void;
  onRemoveAction: (index: number) => void;
  onReorderAction: (from: number, to: number) => void;
  onRemoveNode: () => void;
  onMetaChange?: (patch: { color?: string }) => void;
  onEscape?: () => boolean;
  onViewportChange?: () => void;
};

export type GraphEditorAiHighlights = {
  addedNodes: ReadonlySet<string>;
  addedEdges: ReadonlySet<string>;
  issueNodes: ReadonlySet<string>;
};

export class GraphEditorView {
  readonly root: HTMLElement;
  private titleInput!: HTMLInputElement;
  private colorButton!: HTMLButtonElement;
  private colorSwatch!: HTMLElement;
  private colorMenu!: HTMLElement;
  private colorCells: HTMLButtonElement[] = [];
  private colorMenuOpen = false;
  private currentColor = "";
  private colorOutsideDismiss: (event: PointerEvent) => void = () => {};
  private readonly feedback = new GraphEditorFeedback();
  private readonly toolbarObserver: ResizeObserver;
  private validateButton: HTMLButtonElement | null = null;
  private commitButton: HTMLButtonElement | null = null;
  private toolbarEndEl: HTMLElement | null = null;
  private kindBadgeEl: HTMLElement | null = null;
  private dirtyPillEl: HTMLElement | null = null;
  private aiRunning = false;
  private commitAllowed = false;
  private validating = false;
  private aiHighlights: GraphEditorAiHighlights | null = null;
  private readonly canvasHost: HTMLElement;
  private readonly inspectorHost: HTMLElement;
  private readonly inspectorScrollHost: HTMLElement;
  private readonly inspectorBlank: HTMLElement;
  private readonly actionOverlay: HTMLElement;
  private readonly actionOverlayTitle: HTMLElement;
  private readonly actionOverlayList: HTMLElement;
  private readonly actionOverlayAdd: HTMLElement;
  private readonly actionOverlayDragTitle: DraggableTitleHandle;
  private readonly inspectorResizeZone: HTMLElement;
  private actionRowDrag: {
    pointerId: number;
    from: number;
    startY: number;
    row: HTMLElement;
    rows: HTMLElement[];
    centers: number[];
    dragSlot: number;
    active: boolean;
    target: number;
  } | null = null;
  private suppressRowClick = false;
  private readonly actionOverlayEmptyEl = document.createElement("p");
  private actionAddDropdown: AppDropdown | null = null;
  private actionAddCatalogSig: string | null = null;
  private actionOverlayCount = 0;
  private readonly canvas: GraphEditorCanvas;
  private callbacks: Partial<GraphEditorViewCallbacks> = {};

  private overlayDrag: {
    pointerId: number;
    startX: number;
    startY: number;
    originLeft: number;
    originTop: number;
  } | null = null;

  private inspectorWidth = INSPECTOR_WIDTH_DEFAULT;
  private endInspectorResize: (() => void) | null = null;

  constructor() {
    this.root = document.createElement("section");
    this.root.className = "screen graph-editor-screen";

    const body = document.createElement("div");
    body.className = "graph-editor-body";
    body.setAttribute("data-dark-island", "");

    this.canvasHost = document.createElement("div");
    this.canvasHost.className = "graph-editor-canvas-host";

    this.actionOverlay = document.createElement("div");
    this.actionOverlay.className = "graph-editor-action-overlay";
    this.actionOverlay.hidden = true;

    const overlayHead = document.createElement("div");
    overlayHead.className = "graph-editor-action-overlay-head";

    const overlayHeadLeft = document.createElement("div");
    overlayHeadLeft.className = "graph-editor-action-overlay-head-left";

    const overlayIcon = document.createElement("span");
    overlayIcon.className = "graph-editor-action-overlay-icon";
    overlayIcon.setAttribute("aria-hidden", "true");
    overlayIcon.append(createActionOverlayIcon(18));

    this.actionOverlayTitle = document.createElement("span");
    this.actionOverlayTitle.className = "graph-editor-action-overlay-title";
    this.actionOverlayTitle.textContent = t("Actions");
    overlayHeadLeft.append(overlayIcon, this.actionOverlayTitle);

    const close = document.createElement("button");
    close.type = "button";
    close.className = "graph-editor-action-overlay-close";
    close.title = t("Close");
    close.setAttribute("aria-label", t("Close"));
    close.append(createLucideIcon(X, { size: 14 }));
    close.addEventListener("pointerdown", (ev) => ev.stopPropagation());
    close.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this.callbacks.onCloseActionOverlay?.();
    });
    overlayHead.append(overlayHeadLeft, close);
    this.actionOverlayDragTitle = bindDraggableTitle(overlayHead, {
      leadingEl: overlayHeadLeft,
      trailingEl: close,
    });
    this.bindOverlayDrag(overlayHead);

    const overlayBody = document.createElement("div");
    overlayBody.className = "graph-editor-action-overlay-body";
    this.actionOverlayList = document.createElement("div");
    this.actionOverlayList.className = "graph-editor-action-overlay-list";
    this.actionOverlayAdd = document.createElement("div");
    this.actionOverlayAdd.className = "graph-editor-overlay-add";
    overlayBody.append(this.actionOverlayList, this.actionOverlayAdd);

    this.actionOverlay.append(overlayHead, overlayBody);

    this.inspectorHost = document.createElement("aside");
    this.inspectorHost.className = "graph-editor-inspector";
    this.inspectorHost.hidden = true;
    this.inspectorHost.addEventListener("pointerleave", hideInspectorTip);

    this.inspectorResizeZone = document.createElement("div");
    this.inspectorResizeZone.className =
      "graph-editor-inspector-resize-zone pane-resize-grip";
    this.inspectorResizeZone.setAttribute("role", "separator");
    this.inspectorResizeZone.setAttribute("aria-orientation", "vertical");
    this.inspectorResizeZone.setAttribute("aria-label", t("Resize inspector"));
    this.inspectorResizeZone.title =
      t("Drag to resize · double-click to reset");
    this.inspectorResizeZone.tabIndex = 0;
    this.inspectorResizeZone.setAttribute(
      "aria-valuemin",
      String(INSPECTOR_WIDTH_MIN),
    );
    this.inspectorResizeZone.setAttribute(
      "aria-valuemax",
      String(INSPECTOR_WIDTH_MAX),
    );

    this.inspectorScrollHost = document.createElement("div");
    this.inspectorScrollHost.className = "graph-editor-inspector-scroll";
    this.inspectorScrollHost.addEventListener("scroll", hideInspectorTip, {
      passive: true,
    });

    this.inspectorBlank = document.createElement("div");
    this.inspectorBlank.className = "graph-editor-inspector-blank";
    this.inspectorBlank.setAttribute("aria-hidden", "true");

    this.bindInspectorResize();
    this.inspectorHost.append(
      this.inspectorScrollHost,
      this.inspectorResizeZone,
    );

    this.canvasHost.append(this.actionOverlay, this.inspectorHost);
    body.append(this.canvasHost);

    this.canvas = new GraphEditorCanvas();
    this.composeToolbar();
    this.root.append(this.canvas.toolbarEl, body, this.feedback.root);
    this.toolbarObserver = new ResizeObserver(() => {
      this.root.style.setProperty("--graph-editor-toolbar-height", `${this.canvas.toolbarEl.getBoundingClientRect().height}px`);
    });
    this.toolbarObserver.observe(this.canvas.toolbarEl);
    this.canvas.mount(this.canvasHost);
    this.applyInspectorWidth(readStoredInspectorWidth(), false);
    this.canvas.setCallbacks({
      onNodeSelect: (nodeId) => this.callbacks.onNodeSelect?.(nodeId),
      onNodeLayoutChange: (layout) =>
        this.callbacks.onNodeLayoutChange?.(layout),
      onWireNodes: (fromId, toId) => this.callbacks.onWireNodes?.(fromId, toId),
      onWireSelect: (fromId, toId) =>
        this.callbacks.onWireSelect?.(fromId, toId),
      onBackgroundClick: () => this.callbacks.onClearSelection?.(),
      onAutoArrange: () => this.callbacks.onAutoArrange?.(),
      onViewportChange: () => this.callbacks.onViewportChange?.(),
    });

    this.root.tabIndex = -1;
    this.root.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && (this.callbacks.onEscape?.() || this.feedback.escape())) {
        ev.preventDefault();
        ev.stopPropagation();
        return;
      }
      if (ev.key !== "Delete" && ev.key !== "Backspace") return;
      const target = ev.target;
      if (target instanceof HTMLElement) {
        const tag = target.tagName;
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          target.isContentEditable ||
          target.closest("input, textarea, select, [contenteditable=true]")
        ) {
          return;
        }
      }
      ev.preventDefault();
      this.callbacks.onDeleteSelection?.();
    });
  }

  private bindInspectorResize(): void {
    const zone = this.inspectorResizeZone;

    zone.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || this.endInspectorResize) return;
      event.preventDefault();
      event.stopPropagation();

      const { pointerId, clientX: startX } = event;
      const startWidth = this.inspectorWidth;
      const listeners = new AbortController();
      const options = { capture: true, signal: listeners.signal };
      const finish = (): void => {
        listeners.abort();
        this.endInspectorResize = null;
        this.inspectorHost.classList.remove("is-resizing");
        if (zone.hasPointerCapture(pointerId)) zone.releasePointerCapture(pointerId);
        writeStoredInspectorWidth(this.inspectorWidth);
      };
      const finishPointer = (end: PointerEvent): void => {
        if (end.pointerId === pointerId) finish();
      };

      zone.setPointerCapture(pointerId);
      this.endInspectorResize = finish;
      this.inspectorHost.classList.add("is-resizing");
      window.addEventListener("pointermove", (move) => {
        if (move.pointerId !== pointerId) return;
        if (move.buttons & 1) this.applyInspectorWidth(startWidth + startX - move.clientX, false);
        else finish();
      }, options);
      window.addEventListener("pointerup", finishPointer, options);
      window.addEventListener("pointercancel", finishPointer, options);
      window.addEventListener("blur", finish, options);
      zone.addEventListener("lostpointercapture", (lost) => {
        if (!(lost.buttons & 1)) finishPointer(lost);
      }, options);
    });

    zone.addEventListener("dblclick", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.applyInspectorWidth(INSPECTOR_WIDTH_DEFAULT, true);
    });

    zone.addEventListener("keydown", (event) => {
      const step = event.shiftKey ? 24 : 8;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        this.applyInspectorWidth(this.inspectorWidth + step, true);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        this.applyInspectorWidth(this.inspectorWidth - step, true);
      } else if (event.key === "Home") {
        event.preventDefault();
        this.applyInspectorWidth(INSPECTOR_WIDTH_MIN, true);
      } else if (event.key === "End") {
        event.preventDefault();
        this.applyInspectorWidth(INSPECTOR_WIDTH_MAX, true);
      } else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        this.applyInspectorWidth(INSPECTOR_WIDTH_DEFAULT, true);
      }
    });
  }

  private applyInspectorWidth(px: number, persist: boolean): void {
    this.inspectorWidth = clampInspectorWidth(px);
    this.root.style.setProperty(
      "--graph-editor-inspector-width",
      `${this.inspectorWidth}px`,
    );
    this.inspectorResizeZone.setAttribute(
      "aria-valuenow",
      String(this.inspectorWidth),
    );
    if (persist) writeStoredInspectorWidth(this.inspectorWidth);
    this.callbacks.onViewportChange?.();
  }

  private composeToolbar(): void {
    const start = document.createElement("div");
    start.className = "graph-editor-toolbar-start";

    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "graph-editor-canvas-tool";
    backBtn.title = t("Back to graphs");
    backBtn.setAttribute("aria-label", t("Back to graphs"));
    backBtn.append(createLucideIcon(ArrowLeft, { size: 14 }));
    backBtn.addEventListener("click", () => this.callbacks.onBack?.());

    this.titleInput = document.createElement("input");
    this.titleInput.type = "text";
    this.titleInput.className = "graph-editor-title-input";
    this.titleInput.placeholder = t("Graph name");
    this.titleInput.addEventListener("input", () => {
      this.callbacks.onMetaChange?.({});
    });

    this.kindBadgeEl = document.createElement("span");
    this.kindBadgeEl.className = "graph-editor-kind-badge";
    this.kindBadgeEl.textContent = t("Workflow");
    this.kindBadgeEl.hidden = true;

    this.dirtyPillEl = document.createElement("span");
    this.dirtyPillEl.className = "graph-editor-dirty-pill";
    this.dirtyPillEl.textContent = t("Unsaved");
    this.dirtyPillEl.hidden = true;

    start.append(
      backBtn,
      this.titleInput,
      this.composeColorPicker(),
      this.kindBadgeEl,
      this.dirtyPillEl,
    );

    const end = document.createElement("div");
    end.className = "graph-editor-toolbar-end";
    this.toolbarEndEl = end;

    const addNodeBtn = document.createElement("button");
    addNodeBtn.type = "button";
    addNodeBtn.className = "graph-editor-canvas-tool graph-editor-toolbar-btn action-primary";
    addNodeBtn.append(
      createLucideIcon(Plus, { size: 14 }),
      document.createTextNode(t("Node")),
    );
    addNodeBtn.addEventListener("click", () => this.callbacks.onAddNode?.());

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className =
      "graph-editor-canvas-tool graph-editor-toolbar-btn is-primary action-primary";
    saveBtn.append(
      createLucideIcon(Save, { size: 14 }),
      document.createTextNode(t("Save")),
    );
    saveBtn.addEventListener("click", () => this.callbacks.onSave?.());

    this.validateButton = document.createElement("button");
    this.validateButton.type = "button";
    this.validateButton.className = "graph-editor-canvas-tool graph-editor-toolbar-btn";
    this.validateButton.append(createLucideIcon(ShieldCheck, { size: 14 }), document.createTextNode(t("Validate")));
    this.validateButton.addEventListener("click", () => this.callbacks.onValidate?.());

    this.commitButton = document.createElement("button");
    this.commitButton.type = "button";
    this.commitButton.className = "graph-editor-canvas-tool graph-editor-toolbar-btn action-primary";
    this.commitButton.textContent = t("Commit draft");
    this.commitButton.hidden = true;
    this.commitButton.addEventListener("click", () => this.callbacks.onCommit?.());

    const exportBtn = document.createElement("button");
    exportBtn.type = "button";
    exportBtn.className = "graph-editor-canvas-tool graph-editor-toolbar-btn";
    exportBtn.append(
      createLucideIcon(Download, { size: 14 }),
      document.createTextNode(t("Export")),
    );
    exportBtn.addEventListener("click", () => this.callbacks.onExport?.());

    end.append(addNodeBtn, saveBtn, this.validateButton, this.commitButton, exportBtn);

    this.canvas.toolbarEl.replaceChildren(
      start,
      this.canvas.zoomControlsEl,
      end,
    );
  }

  private composeColorPicker(): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "graph-editor-color-wrap";

    this.colorButton = document.createElement("button");
    this.colorButton.type = "button";
    this.colorButton.className = "graph-editor-color-btn";
    this.colorButton.title =
      t("Graph color — tints the focused composer border when this graph is selected");
    this.colorButton.setAttribute("aria-label", t("Graph color"));
    this.colorButton.setAttribute("aria-haspopup", "true");
    this.colorButton.setAttribute("aria-expanded", "false");
    this.colorSwatch = document.createElement("span");
    this.colorSwatch.className = "graph-editor-color-swatch";
    this.colorSwatch.setAttribute("aria-hidden", "true");
    this.colorButton.append(this.colorSwatch);

    this.colorMenu = document.createElement("div");
    this.colorMenu.className = "graph-editor-color-menu";
    this.colorMenu.setAttribute("role", "radiogroup");
    this.colorMenu.setAttribute("aria-label", t("Neon palette"));
    this.colorMenu.hidden = true;

    const grid = document.createElement("div");
    grid.className = "graph-editor-color-grid";
    for (const color of NEON_PALETTE) {
      const cell = document.createElement("button");
      cell.type = "button";
      cell.className = "graph-editor-color-cell";
      cell.style.setProperty("--c", color);
      cell.title = color;
      cell.setAttribute("role", "radio");
      cell.setAttribute("aria-checked", "false");
      cell.addEventListener("click", () => {
        this.selectGraphColor(color);
        this.setColorMenuOpen(false);
        this.callbacks.onMetaChange?.({ color });
      });
      this.colorCells.push(cell);
      grid.append(cell);
    }
    this.colorMenu.append(grid);

    this.colorButton.addEventListener("click", () => {
      this.setColorMenuOpen(!this.colorMenuOpen);
    });
    this.colorOutsideDismiss = (event: PointerEvent) => {
      if (!this.colorMenuOpen) return;
      if (event.target instanceof Node && wrap.contains(event.target)) return;
      this.setColorMenuOpen(false);
    };
    document.addEventListener(
      "pointerdown",
      this.colorOutsideDismiss,
      true,
    );

    wrap.append(this.colorButton, this.colorMenu);
    return wrap;
  }

  private setColorMenuOpen(open: boolean): void {
    this.colorMenuOpen = open;
    this.colorMenu.hidden = !open;
    this.colorButton.classList.toggle("is-open", open);
    this.colorButton.setAttribute("aria-expanded", open ? "true" : "false");
  }

  private selectGraphColor(color: string): void {
    this.currentColor = color;
    this.refreshColorVisuals();
  }

  private refreshColorVisuals(): void {
    this.colorSwatch.style.setProperty("--c", this.currentColor);
    for (const cell of this.colorCells) {
      const selected = cell.title === this.currentColor;
      cell.classList.toggle("is-selected", selected);
      cell.setAttribute("aria-checked", selected ? "true" : "false");
    }
  }

  destroy(): void {
    this.endInspectorResize?.();
    document.removeEventListener(
      "pointerdown",
      this.colorOutsideDismiss,
      true,
    );
    this.actionOverlayDragTitle.destroy();
    disposeInspectorTip();
    this.toolbarObserver.disconnect();
    this.feedback.destroy();
    this.canvas.destroy();
  }

  focusShell(): void {
    this.root.focus({ preventScroll: true });
  }

  setCallbacks(callbacks: Partial<GraphEditorViewCallbacks>): void {
    this.callbacks = callbacks;
  }

  setGraphName(name: string): void {
    this.titleInput.value = name;
  }

  getGraphName(): string {
    return this.titleInput.value.trim();
  }

  setGraphColor(color: string | null | undefined, fallback: string): void {
    const hex = typeof color === "string" ? color.trim().toLowerCase() : "";
    this.currentColor = /^#[0-9a-f]{6}$/.test(hex) ? hex : fallback;
    this.refreshColorVisuals();
  }

  getGraphColor(): string {
    return this.currentColor;
  }

  setGraphKind(kind: "interactive" | "workflow" | undefined): void {
    if (this.kindBadgeEl) {
      this.kindBadgeEl.hidden = kind !== "workflow";
    }
  }

  setDirty(dirty: boolean): void {
    if (this.dirtyPillEl) {
      this.dirtyPillEl.hidden = !dirty;
    }
  }

  mountCanvasOverlay(element: HTMLElement): void {
    this.canvasHost.append(element);
  }

  setAiRunning(running: boolean): void {
    this.aiRunning = running;
    this.canvasHost.classList.toggle("is-ai-running", running);
    if (running && this.colorMenuOpen) {
      this.setColorMenuOpen(false);
    }
    this.titleInput.disabled = running;
    this.colorButton.disabled = running;
    this.toolbarEndEl?.querySelectorAll("button").forEach((button) => {
      if (button === this.validateButton) {
        button.disabled = running || this.validating;
      } else if (button === this.commitButton) {
        button.disabled = running || !this.commitAllowed;
      } else {
        button.disabled = running;
      }
    });
  }

  readRenderedNodeLayout(): NodeLayoutMap {
    const layout: NodeLayoutMap = {};
    this.canvasHost
      .querySelectorAll<SVGGElement>(".graph-editor-node[data-node-id]")
      .forEach((group) => {
        const id = group.dataset.nodeId;
        const rect = group.querySelector("rect");
        if (!id || !rect) return;
        const x = Number(rect.getAttribute("x"));
        const y = Number(rect.getAttribute("y"));
        if (Number.isFinite(x) && Number.isFinite(y)) {
          layout[id] = { x, y };
        }
      });
    return layout;
  }

  setAiHighlights(highlights: GraphEditorAiHighlights | null): void {
    this.aiHighlights = highlights;
    this.applyAiHighlights();
  }

  private applyAiHighlights(): void {
    const addedNodes = this.aiHighlights?.addedNodes;
    const addedEdges = this.aiHighlights?.addedEdges;
    const issueNodes = this.aiHighlights?.issueNodes;
    this.canvasHost
      .querySelectorAll<SVGGElement>(".graph-editor-node[data-node-id]")
      .forEach((group) => {
        const id = group.dataset.nodeId ?? "";
        group.classList.toggle("is-ai-added", Boolean(addedNodes?.has(id)));
        group.classList.toggle("is-ai-issue", Boolean(issueNodes?.has(id)));
      });
    this.canvasHost
      .querySelectorAll<SVGGElement>(".fsm-edge-hit[data-from][data-to]")
      .forEach((group) => {
        const key = `${group.dataset.from}->${group.dataset.to}`;
        group.classList.toggle("is-ai-added", Boolean(addedEdges?.has(key)));
      });
  }

  setDraftMode(draft: boolean): void {
    if (this.commitButton) this.commitButton.hidden = !draft;
  }

  setCommitEnabled(enabled: boolean): void {
    this.commitAllowed = enabled;
    if (this.commitButton) this.commitButton.disabled = this.aiRunning || !enabled;
  }

  setValidating(validating: boolean): void {
    this.validating = validating;
    if (!this.validateButton) return;
    this.validateButton.disabled = this.aiRunning || validating;
    this.validateButton.setAttribute("aria-busy", String(validating));
  }

  showFeedback(notice: GraphEditorNotice): void {
    this.feedback.show(notice);
  }

  clearFeedback(source?: GraphEditorNotice["source"]): void {
    this.feedback.dismiss(source);
  }

  showValidation(validation: GraphValidation, locationLabel?: (issue: GraphIssue) => string): void {
    this.feedback.showValidation(validation, issue => this.callbacks.onLocateIssue?.(issue) === true, locationLabel);
  }

  revealNode(nodeId: string): void {
    this.canvas.revealNode(nodeId, this.inspectorHost.hidden ? 0 : this.inspectorWidth);
  }

  getNodeAnchorRect(nodeId: string): {
    left: number;
    top: number;
    width: number;
    height: number;
  } | null {
    return this.canvas.getNodeViewportRect(nodeId);
  }

  getCanvasViewportSize(): { width: number; height: number } {
    return {
      width: this.canvasHost.clientWidth,
      height: this.canvasHost.clientHeight,
    };
  }

  getInspectorWidth(): number {
    return this.inspectorHost.hidden ? 0 : this.inspectorWidth;
  }

  updateCanvas(
    config: GraphConfigJson,
    nodeLayout: NodeLayoutMap | undefined,
    selectedNodeId: string | null,
    options?: { resetCamera?: boolean; selectedWire?: SelectedWire | null },
  ): NodeLayoutMap {
    const layout = this.canvas.update(config, nodeLayout, selectedNodeId, options);
    this.applyAiHighlights();
    return layout;
  }

  setInspector(content: HTMLElement): void {
    hideInspectorTip();
    const hasContent = Boolean(
      content.childElementCount > 0 || content.textContent?.trim(),
    );
    if (!hasContent) this.endInspectorResize?.();
    this.inspectorHost.hidden = !hasContent;
    this.root.classList.toggle("has-inspector", hasContent);
    this.inspectorScrollHost.replaceChildren(content, this.inspectorBlank);
  }

  hideActionOverlay(): void {
    this.overlayDrag = null;
    this.actionOverlay.classList.remove("is-dragging");
    this.actionOverlayDragTitle.setDragging(false);
    this.actionOverlay.hidden = true;
  }

  setActionOverlay(options: {
    nodeId: string;
    nodeLabel?: string;
    actions: Array<{
      type: string;
      index: number;
      label: string;
      summary: string | null;
      details: string | null;
    }>;
    selectedIndex: number | null;
    actionCatalog: Array<{ type: string; label: string }>;
  }): void {
    hideDetailsTip();
    this.cancelActionRowDrag();
    this.actionOverlay.hidden = false;
    const displayName = options.nodeLabel?.trim() || options.nodeId;
    this.actionOverlayTitle.textContent = t("Actions · {nodeId}", { nodeId: displayName });
    this.actionOverlayTitle.title = displayName;
    this.actionOverlayDragTitle.syncSafeBand();
    this.actionOverlayCount = options.actions.length;

    this.renderActionOverlayList(options);
    this.renderActionOverlayAdd(options.actionCatalog);
  }

  private renderActionOverlayList(options: {
    nodeId: string;
    actions: Array<{
      type: string;
      index: number;
      label: string;
      summary: string | null;
      details: string | null;
    }>;
    selectedIndex: number | null;
  }): void {
    this.actionOverlayEmptyEl.className = "graph-editor-muted";
    this.actionOverlayEmptyEl.textContent = t("No actions on this node yet.");

    reconcileKeyedChildren(this.actionOverlayList, options.actions, {
      key: (action) =>
        `${options.nodeId}:${action.index}:${action.type}:${action.label}:${action.details ?? action.summary ?? ""}`,
      signature: (action) =>
        action.index === options.selectedIndex ? "selected" : "idle",
      create: (action) => {
        const row = document.createElement("div");
        row.className = "graph-editor-action-chip";
        row.dataset.actionIndex = String(action.index);
        if (action.index === options.selectedIndex) {
          row.classList.add("is-selected");
        }
        row.tabIndex = 0;
        row.setAttribute("role", "button");
        row.title = t("Drag to reorder · ⌥↑/⌥↓ to move");
        const grip = document.createElement("span");
        grip.className = "graph-editor-action-chip-grip";
        grip.setAttribute("aria-hidden", "true");
        grip.append(createLucideIcon(GripVertical, { size: 13 }));
        const label = document.createElement("span");
        label.className = "graph-editor-action-chip-label";
        label.textContent = action.label;
        const type = document.createElement("span");
        type.className = "graph-editor-action-chip-type";
        type.textContent = action.type;
        const text = document.createElement("span");
        text.className = "graph-editor-action-chip-text";
        text.append(label, type);
        const rm = document.createElement("button");
        rm.type = "button";
        rm.className = "graph-editor-icon-chip action-ghost is-danger";
        rm.title = t("Remove action");
        rm.append(createLucideIcon(Trash2, { size: 12 }));
        rm.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const idx = Number(row.dataset.actionIndex);
          if (Number.isFinite(idx)) this.callbacks.onRemoveAction?.(idx);
        });
        row.append(grip, text, rm);
        bindDetailsTip(row, {
          title: action.label,
          subtitle: action.type,
          body: action.details ?? action.summary,
        });
        row.addEventListener("click", () => {
          if (this.suppressRowClick) {
            this.suppressRowClick = false;
            return;
          }
          const idx = Number(row.dataset.actionIndex);
          if (Number.isFinite(idx)) this.callbacks.onSelectAction?.(idx);
        });
        row.addEventListener("keydown", (ev) => {
          const idx = Number(row.dataset.actionIndex);
          if (!Number.isFinite(idx)) return;
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            this.callbacks.onSelectAction?.(idx);
            return;
          }
          if (
            ev.altKey &&
            (ev.key === "ArrowUp" || ev.key === "ArrowDown")
          ) {
            ev.preventDefault();
            const to = ev.key === "ArrowUp" ? idx - 1 : idx + 1;
            if (to >= 0 && to < this.actionOverlayCount) {
              this.callbacks.onReorderAction?.(idx, to);
            }
          }
        });
        this.bindActionRowReorder(row);
        return row;
      },
      update: (row, action) => {
        const el = row as HTMLElement;
        el.dataset.actionIndex = String(action.index);
        el.classList.toggle("is-selected", action.index === options.selectedIndex);
      },
      empty: () => this.actionOverlayEmptyEl,
    });
  }

  private renderActionOverlayAdd(
    actionCatalog: Array<{ type: string; label: string }>,
  ): void {
    const catalogSig = actionCatalog.map((entry) => `${entry.type}:${entry.label}`).join("|");
    if (this.actionAddDropdown && catalogSig === this.actionAddCatalogSig) {
      return;
    }
    this.actionAddCatalogSig = catalogSig;
    const dropdownOptions = actionCatalog.map((entry) => ({
      value: entry.type,
      label: entry.label,
    }));
    const defaultValue = actionCatalog[0]?.type ?? "";
    if (this.actionAddDropdown) {
      this.actionAddDropdown.update(dropdownOptions, defaultValue);
      return;
    }
    const select = new AppDropdown(dropdownOptions, defaultValue, {
      className: "graph-editor-control",
      ariaLabel: t("Action type"),
    });
    this.actionAddDropdown = select;
    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "setting-btn action-primary";
    addBtn.append(
      createLucideIcon(Plus, { size: 14 }),
      document.createTextNode(t("Add")),
    );
    addBtn.addEventListener("click", () => {
      if (select.value) this.callbacks.onAddAction?.(select.value);
    });
    this.actionOverlayAdd.replaceChildren(select.el, addBtn);
  }

  private bindActionRowReorder(row: HTMLElement): void {
    const GAP = 4;
    row.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0 || this.actionRowDrag) return;
      if ((ev.target as Element).closest("button")) return;
      const rows = Array.from(
        this.actionOverlayList.querySelectorAll<HTMLElement>(".graph-editor-action-chip"),
      );
      if (rows.length < 2) return;
      const index = rows.indexOf(row);
      if (index < 0) return;
      this.actionRowDrag = {
        pointerId: ev.pointerId,
        from: index,
        startY: ev.clientY,
        row,
        rows,
        centers: [],
        dragSlot: 0,
        active: false,
        target: index,
      };
      row.setPointerCapture(ev.pointerId);
    });
    row.addEventListener("pointermove", (ev) => {
      const drag = this.actionRowDrag;
      if (!drag || drag.pointerId !== ev.pointerId || drag.row !== row) {
        return;
      }
      const dy = ev.clientY - drag.startY;
      if (!drag.active) {
        if (Math.abs(dy) < 4) return;
        drag.active = true;
        hideDetailsTip();
        drag.centers = drag.rows.map(
          (r) => r.offsetTop + r.offsetHeight / 2,
        );
        drag.dragSlot = row.offsetHeight + GAP;
        row.classList.add("is-reorder-live", "is-reorder-dragging");
      }
      ev.preventDefault();
      const liveCenter = drag.centers[drag.from]! + dy;
      let slot = 0;
      for (let i = 0; i < drag.centers.length; i += 1) {
        if (liveCenter > drag.centers[i]!) slot = i + 1;
      }
      const target = slot > drag.from ? slot - 1 : slot;
      drag.target = target;
      drag.rows.forEach((r, i) => {
        if (i === drag.from) {
          r.style.transform = `translateY(${dy}px)`;
        } else if (i > drag.from && i <= target) {
          r.style.transform = `translateY(${-drag.dragSlot}px)`;
        } else if (i < drag.from && i >= target) {
          r.style.transform = `translateY(${drag.dragSlot}px)`;
        } else {
          r.style.transform = "";
        }
      });
    });
    const finish = (ev: PointerEvent) => {
      const drag = this.actionRowDrag;
      if (!drag || drag.pointerId !== ev.pointerId || drag.row !== row) {
        return;
      }
      this.actionRowDrag = null;
      drag.rows.forEach((r) => {
        r.style.transform = "";
        r.classList.remove("is-reorder-live", "is-reorder-dragging");
      });
      if (drag.active) {
        this.suppressRowClick = true;
        if (drag.target !== drag.from) {
          this.callbacks.onReorderAction?.(drag.from, drag.target);
        }
      }
    };
    row.addEventListener("pointerup", finish);
    row.addEventListener("pointercancel", finish);
  }

  private cancelActionRowDrag(): void {
    const drag = this.actionRowDrag;
    if (!drag) return;
    this.actionRowDrag = null;
    drag.rows.forEach((r) => {
      r.style.transform = "";
      r.classList.remove("is-reorder-live", "is-reorder-dragging");
    });
  }

  private bindOverlayDrag(handle: HTMLElement): void {
    handle.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      if ((ev.target as Element).closest("button")) return;
      const rect = this.actionOverlay.getBoundingClientRect();
      const hostRect = this.canvasHost.getBoundingClientRect();
      this.overlayDrag = {
        pointerId: ev.pointerId,
        startX: ev.clientX,
        startY: ev.clientY,
        originLeft: rect.left - hostRect.left,
        originTop: rect.top - hostRect.top,
      };
      this.actionOverlay.classList.add("is-dragging");
      this.actionOverlayDragTitle.setDragging(true, {
        clientX: ev.clientX,
        clientY: ev.clientY,
        target: ev.target,
      });
      handle.setPointerCapture(ev.pointerId);
      ev.preventDefault();
    });

    handle.addEventListener("pointermove", (ev) => {
      if (!this.overlayDrag || this.overlayDrag.pointerId !== ev.pointerId) {
        return;
      }
      const dx = ev.clientX - this.overlayDrag.startX;
      const dy = ev.clientY - this.overlayDrag.startY;
      const hostW = this.canvasHost.clientWidth;
      const hostH = this.canvasHost.clientHeight;
      const boxW = this.actionOverlay.offsetWidth;
      const boxH = this.actionOverlay.offsetHeight;
      const left = Math.min(
        Math.max(8, this.overlayDrag.originLeft + dx),
        Math.max(8, hostW - boxW - 8),
      );
      const top = Math.min(
        Math.max(8, this.overlayDrag.originTop + dy),
        Math.max(8, hostH - boxH - 8),
      );
      this.actionOverlay.style.left = `${left}px`;
      this.actionOverlay.style.top = `${top}px`;
      this.actionOverlay.style.right = "auto";
    });

    const endDrag = (ev: PointerEvent): void => {
      if (!this.overlayDrag || this.overlayDrag.pointerId !== ev.pointerId) {
        return;
      }
      this.overlayDrag = null;
      this.actionOverlay.classList.remove("is-dragging");
      this.actionOverlayDragTitle.setDragging(false, {
        clientX: ev.clientX,
        clientY: ev.clientY,
        target: ev.target,
      });
      if (handle.hasPointerCapture(ev.pointerId)) {
        handle.releasePointerCapture(ev.pointerId);
      }
    };
    handle.addEventListener("pointerup", endDrag);
    handle.addEventListener("pointercancel", endDrag);
    handle.addEventListener("lostpointercapture", endDrag);
  }

  buildInspectorShell(options: {
    nodeId: string;
    nodeName: string;
    selfLoop: boolean;
    pins: Array<{ name: string; target: string }>;
    canRemoveNode: boolean;
    selectedAction: {
      type: string;
      label: string;
      description: string | null;
      details: string | null;
    } | null;
  }): { shell: HTMLElement; paramsFormHost: HTMLElement | null } {
    const wrap = document.createElement("div");
    wrap.className = "graph-editor-inspector-inner";

    const nodeBody = document.createElement("div");
    const nameRow = this.fieldRow(t("Name"));
    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.className = "graph-editor-control";
    nameInput.value = options.nodeName;
    nameInput.addEventListener("change", () => {
      this.callbacks.onNodeNameChange?.(nameInput.value);
    });
    nameRow.append(nameInput);

    const loopRow = document.createElement("label");
    loopRow.className = "graph-editor-row graph-editor-row-check";
    const loopLabel = document.createElement("span");
    loopLabel.className = "graph-editor-row-label";
    loopLabel.textContent = t("Self-loop");
    bindInspectorTip(
      loopLabel,
      t("Fallback edge back to this node when no pin matches."),
    );
    const loopCheck = document.createElement("input");
    loopCheck.type = "checkbox";
    loopCheck.checked = options.selfLoop;
    loopCheck.addEventListener("change", () => {
      this.callbacks.onSelfLoopChange?.(loopCheck.checked);
    });
    loopRow.append(loopLabel, loopCheck);
    nodeBody.append(nameRow, loopRow);

    if (options.canRemoveNode) {
      const actions = document.createElement("div");
      actions.className = "graph-editor-inspector-actions";
      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "setting-btn graph-editor-danger-btn action-danger";
      removeBtn.append(
        createLucideIcon(Trash2, { size: 14 }),
        document.createTextNode(t("Remove")),
      );
      removeBtn.addEventListener("click", () => this.callbacks.onRemoveNode?.());
      actions.append(removeBtn);
      nodeBody.append(actions);
    }

    wrap.append(
      this.inspectorCard({
        title: t("Node"),
        description: options.nodeId,
        icon: Box,
        body: nodeBody,
      }),
    );

    const pinBody = document.createElement("div");
    if (options.pins.length === 0) {
      const empty = document.createElement("p");
      empty.className = "graph-editor-muted";
      empty.textContent = t("None");
      bindInspectorTip(empty, t("Alt-drag from this node onto another to wire."));
      pinBody.append(empty);
    } else {
      const pinList = document.createElement("ul");
      pinList.className = "graph-editor-pin-list";
      for (const pin of options.pins) {
        const li = document.createElement("li");
        li.className = "graph-editor-pin-row";
        const name = document.createElement("span");
        name.className = "graph-editor-pin-name";
        name.textContent = pin.name;
        const target = document.createElement("span");
        target.className = "graph-editor-pin-target";
        target.textContent = pin.target;
        li.append(name, target);
        pinList.append(li);
      }
      pinBody.append(pinList);
    }

    wrap.append(
      this.inspectorCard({
        title: t("Pins"),
        description:
          options.pins.length === 0
            ? t("No wires")
            : t("{count} wired", { count: options.pins.length }),
        icon: Plug,
        body: pinBody,
      }),
    );

    const paramsHost = document.createElement("div");
    paramsHost.className = "graph-editor-params-host";
    let paramsFormHost: HTMLElement | null = null;

    if (!options.selectedAction) {
      const hint = document.createElement("p");
      hint.className = "graph-editor-muted";
      hint.textContent = t("Select an action to edit.");
      paramsHost.append(hint);
    } else {
      paramsFormHost = document.createElement("div");
      paramsFormHost.className = "graph-editor-params-form";
      paramsHost.append(paramsFormHost);
    }

    const details = options.selectedAction?.details ?? null;
    let helpChip: HTMLElement | null = null;
    if (details && options.selectedAction) {
      helpChip = this.buildActionHelpChip(options.selectedAction, details);
    }

    const actionCard = this.inspectorCard({
      title: options.selectedAction?.label ?? t("Action"),
      description: options.selectedAction?.type ?? t("No action selected"),
      icon: SlidersHorizontal,
      body: paramsHost,
      ...(helpChip ? { headerWidget: helpChip } : {}),
    });
    if (options.selectedAction) {
      const titleEl = actionCard.querySelector(".setting-card-title");
      if (titleEl instanceof HTMLElement) {
        bindInspectorTip(
          titleEl,
          options.selectedAction.description ?? options.selectedAction.type,
        );
      }
    }
    wrap.append(actionCard);

    return { shell: wrap, paramsFormHost };
  }

  private buildActionHelpChip(
    action: { type: string; label: string },
    details: string,
  ): HTMLElement {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "graph-editor-icon-chip graph-editor-help-chip";
    chip.title = t("What this action does");
    chip.setAttribute("aria-label", t("Action details"));
    chip.append(createLucideIcon(CircleHelp, { size: 14 }));
    bindDetailsTip(
      chip,
      { title: action.label, subtitle: action.type, body: details },
      { pinOnClick: true },
    );
    return chip;
  }

  private inspectorCard(options: {
    title: string;
    description?: string;
    icon: IconNode;
    body: HTMLElement;
    headerWidget?: HTMLElement;
  }): HTMLElement {
    const card = document.createElement("article");
    card.className = "setting-card graph-editor-inspector-card";

    const header = document.createElement("div");
    header.className = "setting-card-header";
    const iconWrap = document.createElement("div");
    iconWrap.className = "setting-card-icon";
    iconWrap.append(createLucideIcon(options.icon, { size: 16 }));
    const titles = document.createElement("div");
    titles.className = "setting-card-titles";
    const title = document.createElement("h3");
    title.className = "setting-card-title";
    title.textContent = options.title;
    titles.append(title);
    if (options.description) {
      const desc = document.createElement("p");
      desc.className = "setting-card-desc";
      desc.textContent = options.description;
      titles.append(desc);
    }
    header.append(iconWrap, titles);
    if (options.headerWidget) {
      header.append(options.headerWidget);
    }

    const body = document.createElement("div");
    body.className = "setting-card-body";
    body.append(options.body);

    card.append(header, body);
    return card;
  }

  private fieldRow(labelText: string): HTMLElement {
    const row = document.createElement("label");
    row.className = "graph-editor-row";
    const label = document.createElement("span");
    label.className = "graph-editor-row-label";
    label.textContent = labelText;
    row.append(label);
    return row;
  }
}
