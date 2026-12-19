import "./third-pane.css";
import {
  Book,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileCode,
  FileDiff,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Monitor,
  Redo2,
  Undo2,
  ZoomIn,
  ZoomOut,
  createElement,
  type IconNode,
} from "lucide";
import { t } from "../../../../../i18n/t.js";
import type {
  DemoCardState,
  DemoCardValues,
  DemoSettled,
  DemoSubmitReceipt,
} from "../../../../../session/demoCardState.js";
import type {
  TurnCheckpointDiffResult,
  TurnCheckpointDirection,
  TurnCheckpointFileAction,
} from "../../../../../shared/turnCheckpoints.js";
import { createDirtyRegion, type DirtyRegion } from "../../../ui/dirtyRegion.js";
import {
  createDiffModeSegmentedControl,
  type DiffLayoutMode,
  type DiffModeSegmentedControl,
} from "../../../ui/diffModeSegmentedControl.js";
import { LOCAL_FILE_THUMB_EDGE, localFileMediaUrl } from "../../../ui/localFileUrl.js";
import { reconcileKeyedChildren } from "../../../ui/reconcileKeyedChildren.js";
import { bindScrollFade, syncScrollFade } from "../../../ui/scrollFade.js";
import { buildHunkLineDiff } from "../cards/buildHunkDiff.js";
import { createDemoCardPanel } from "../cards/DemoCardView.js";
import type { DemoAnnotationStore } from "../demoAnnotationStore.js";
import { createDiffLinedFileView } from "../cards/DiffLinedFileView.js";
import { createLinedFileView } from "../cards/LinedFileView.js";
import { createSideBySideFileView } from "../cards/SideBySideDiffView.js";
import { renderMarkdownTextAsync } from "../renderMarkdownText.js";
import type {
  ArtifactChangeItem,
  ArtifactDemoItem,
  ArtifactFileItem,
  ArtifactImageItem,
  SessionArtifactsSnapshot,
} from "./collectSessionArtifacts.js";
import type { ThirdPaneTabId } from "./ThirdPaneDockView.js";
import {
  createGlassHoverIcon,
  syncGlassHoverIconsTheme,
  type ThirdPaneIconTheme,
} from "./thirdPaneGlassIcons.js";

export type ThirdPaneViewCallbacks = {
  onMinimize: () => void;
  loadChangeDiff: (item: ArtifactChangeItem) => Promise<TurnCheckpointDiffResult | null>;
  onApplyCheckpoint: (
    item: ArtifactChangeItem,
    direction: TurnCheckpointDirection,
  ) => Promise<void>;
  loadTextFile: (
    path: string,
  ) => Promise<{ ok: true; content: string } | { ok: false; message: string }>;
  getDemoState: (toolCallId: string, settled: DemoSettled | null) => DemoCardState;
  getDemoAnnotationStore?: () => DemoAnnotationStore | undefined;
  onSubmitDemoParams: (
    toolCallId: string,
    values: DemoCardValues,
    note?: string,
  ) => void | Promise<void | DemoSubmitReceipt>;
  onRevealFile: (path: string) => void;
  onSaveFile: (path: string) => void;
  onOpenUrl: (url: string) => void;
};

type HorizontalStripController = {
  tabsEl: HTMLDivElement;
  prevBtn: HTMLButtonElement;
  nextBtn: HTMLButtonElement;
  sync: () => void;
  scrollActiveIntoView: () => void;
};

const CATEGORY_TABS: ReadonlyArray<{ id: ThirdPaneTabId; label: () => string }> = [
  { id: "overview", label: () => t("Overview") },
  { id: "changes", label: () => t("Changes") },
  { id: "files", label: () => t("Files") },
  { id: "markdown", label: () => t("Markdown") },
  { id: "images", label: () => t("Images") },
  { id: "demo", label: () => t("Demo") },
  { id: "references", label: () => t("References") },
];

function syncHorizontalFade(tabsEl: HTMLElement): {
  overflow: boolean;
  atStart: boolean;
  atEnd: boolean;
} {
  const overflow = tabsEl.scrollWidth - tabsEl.clientWidth > 2;
  const atStart = tabsEl.scrollLeft <= 1;
  const atEnd = tabsEl.scrollLeft + tabsEl.clientWidth >= tabsEl.scrollWidth - 2;
  tabsEl.classList.toggle("is-fade-left", overflow && !atStart);
  tabsEl.classList.toggle("is-fade-right", overflow && !atEnd);
  return { overflow, atStart, atEnd };
}

function outlineIcon(node: IconNode, size = 14, className?: string): SVGElement {
  const el = createElement(node, {
    width: size,
    height: size,
    "stroke-width": 1.75,
    "aria-hidden": "true",
  });
  if (className) el.classList.add(className);
  return el;
}

function glyphLetter(action: TurnCheckpointFileAction): string {
  switch (action) {
    case "added":
      return "A";
    case "deleted":
      return "D";
    case "moved":
      return "R";
    default:
      return "M";
  }
}

function createGlyphEl(action: TurnCheckpointFileAction): HTMLSpanElement {
  const el = document.createElement("span");
  el.className = `tp-glyph is-${action}`;
  el.textContent = glyphLetter(action);
  return el;
}

function createStatsEl(insertions: number, deletions: number, binary: boolean): HTMLSpanElement {
  const el = document.createElement("span");
  el.className = "tp-stats";
  if (binary) {
    const bin = document.createElement("span");
    bin.textContent = t("binary");
    el.append(bin);
    return el;
  }
  const add = document.createElement("span");
  add.className = "is-add";
  add.textContent = `+${insertions}`;
  const del = document.createElement("span");
  del.className = "is-del";
  del.textContent = `−${deletions}`;
  el.append(add, del);
  return el;
}

function createEmptyState(title: string, subtitle?: string): HTMLDivElement {
  const wrap = document.createElement("div");
  wrap.className = "tp-empty-state";
  const head = document.createElement("div");
  head.textContent = title;
  wrap.append(head);
  if (subtitle) {
    const sub = document.createElement("div");
    sub.className = "tp-empty-sub";
    sub.textContent = subtitle;
    wrap.append(sub);
  }
  return wrap;
}

export class ThirdPaneView {
  readonly root: HTMLDivElement;
  private readonly topTabs: HTMLDivElement;
  private readonly tabButtons = new Map<ThirdPaneTabId, HTMLButtonElement>();
  private readonly changesCountEl: HTMLSpanElement;
  private readonly views = new Map<ThirdPaneTabId, HTMLDivElement>();
  private readonly strips: HorizontalStripController[] = [];
  private readonly resizeObserver: ResizeObserver | null = null;
  private readonly tooltip: HTMLDivElement;

  // Overview
  private readonly overviewScroll: HTMLDivElement;
  private readonly overviewFadeDispose: () => void;
  private readonly collapsedSections = new Set<string>();
  private lastOverviewSig: string | null = null;

  // Changes
  private readonly changesStrip: HorizontalStripController;
  private readonly changesBar: HTMLDivElement;
  private readonly diffModeControl: DiffModeSegmentedControl;
  private readonly revertBtn: HTMLButtonElement;
  private readonly diffSurface: HTMLDivElement;
  private diffMode: DiffLayoutMode = "unified";
  private selectedChangeId: string | null = null;
  private diffLoadSeq = 0;
  private revertingChangeId: string | null = null;
  private lastDiffRenderSig: string | null = null;
  private readonly diffCache = new Map<string, TurnCheckpointDiffResult | null>();

  // Files
  private readonly filesBar: HTMLDivElement;
  private readonly filesStrip: HorizontalStripController;
  private readonly fileSurface: HTMLDivElement;
  private selectedFilePath: string | null = null;
  private fileLoadSeq = 0;
  private lastFileRenderSig: string | null = null;

  // Markdown
  private readonly mdBar: HTMLDivElement;
  private readonly mdStrip: HorizontalStripController;
  private readonly mdScroll: HTMLDivElement;
  private selectedMdPath: string | null = null;
  private mdLoadSeq = 0;
  private lastMdRenderSig: string | null = null;

  // Images
  private readonly imagesBar: HTMLDivElement;
  private readonly imgFilterButtons = new Map<"all" | "generated" | "displayed", HTMLButtonElement>();
  private readonly zoomOutBtn: HTMLButtonElement;
  private readonly zoomLabel: HTMLSpanElement;
  private readonly zoomInBtn: HTMLButtonElement;
  private readonly imgStageHost: HTMLDivElement;
  private imgFilter: "all" | "generated" | "displayed" = "all";
  private selectedImagePath: string | null = null;
  private imgZoom = 100;
  private lastImageRenderSig: string | null = null;

  // Demo
  private readonly demoBar: HTMLDivElement;
  private readonly demoStrip: HorizontalStripController;
  private readonly demoStatusEl: HTMLSpanElement;
  private readonly demoStageHost: HTMLDivElement;
  private selectedDemoId: string | null = null;
  private readonly mountedDemos = new Map<string, { el: HTMLElement; key: string }>();

  // References
  private readonly refsScroll: HTMLDivElement;
  private highlightedRefUrl: string | null = null;

  private snapshot: SessionArtifactsSnapshot | null = null;
  private activeTab: ThirdPaneTabId = "overview";
  private readonly contentRegion: DirtyRegion<SessionArtifactsSnapshot>;
  private destroyed = false;

  constructor(private readonly callbacks: ThirdPaneViewCallbacks) {
    this.contentRegion = createDirtyRegion<SessionArtifactsSnapshot>({
      visible: true,
      render: () => {
        this.renderActiveTabContent();
      },
    });
    this.root = document.createElement("div");
    this.root.className = "tp-detail";

    // ── Bar 1: Top category tabs + glass Minimize button ──
    const chrome = document.createElement("div");
    chrome.className = "tp-detail-chrome";

    const tablist = document.createElement("div");
    tablist.className = "tp-tabs tp-scroll-fade-x";
    tablist.setAttribute("role", "tablist");
    tablist.setAttribute("aria-label", t("Artifact categories"));
    this.topTabs = tablist;
    tablist.addEventListener("scroll", () => syncHorizontalFade(this.topTabs), { passive: true });

    this.changesCountEl = document.createElement("span");
    this.changesCountEl.className = "tp-tab-count";
    this.changesCountEl.hidden = true;

    for (const spec of CATEGORY_TABS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tp-tab";
      btn.setAttribute("role", "tab");
      btn.dataset.tpTab = spec.id;
      btn.setAttribute("aria-selected", spec.id === this.activeTab ? "true" : "false");
      btn.hidden = spec.id !== "overview";
      btn.textContent = spec.label();
      if (spec.id === "changes") btn.append(this.changesCountEl);
      btn.addEventListener("click", () => this.selectTab(spec.id));
      this.tabButtons.set(spec.id, btn);
      tablist.append(btn);
    }

    const minimizeBtn = document.createElement("button");
    minimizeBtn.type = "button";
    minimizeBtn.className = "tp-minimize-btn";
    minimizeBtn.setAttribute("aria-label", t("Minimize to conversation"));
    minimizeBtn.dataset.tipLabel = t("Minimize to conversation");
    minimizeBtn.append(createGlassHoverIcon("collapse", 17));
    minimizeBtn.addEventListener("click", () => {
      this.hideTooltip();
      this.callbacks.onMinimize();
    });

    chrome.append(tablist, minimizeBtn);

    const body = document.createElement("div");
    body.className = "tp-detail-body";

    // 1. Overview view
    const overviewView = this.createViewPane("overview");
    this.overviewScroll = document.createElement("div");
    this.overviewScroll.className = "tp-overview-scroll scroll-fade";
    this.overviewFadeDispose = bindScrollFade(this.overviewScroll);
    overviewView.append(this.overviewScroll);

    // 2. Changes view (Bar 2: file strip + Split/Unified + Revert)
    const changesView = this.createViewPane("changes");
    this.changesBar = document.createElement("div");
    this.changesBar.className = "tp-item-bar";
    const changesVp = this.createHorizontalStrip(t("Changed files"));
    this.changesStrip = changesVp.ctrl;

    const changesActions = document.createElement("div");
    changesActions.className = "tp-item-actions";

    this.diffModeControl = createDiffModeSegmentedControl({
      mode: this.diffMode,
      onChange: (mode) => this.setDiffMode(mode),
    });

    this.revertBtn = document.createElement("button");
    this.revertBtn.type = "button";
    this.revertBtn.className = "tp-action-btn";
    this.revertBtn.addEventListener("click", () => {
      void this.handleRevertSelectedChange();
    });

    changesActions.append(this.diffModeControl.root, this.revertBtn);
    this.changesBar.append(changesVp.el, changesActions);

    this.diffSurface = document.createElement("div");
    this.diffSurface.className = "tp-code-surface";
    changesView.append(this.changesBar, this.diffSurface);

    // 3. Files view (Bar 2: pure file strip, zero extra buttons)
    const filesView = this.createViewPane("files");
    this.filesBar = document.createElement("div");
    this.filesBar.className = "tp-item-bar";
    const filesVp = this.createHorizontalStrip(t("Code files"));
    this.filesStrip = filesVp.ctrl;
    this.filesBar.append(filesVp.el);
    this.fileSurface = document.createElement("div");
    this.fileSurface.className = "tp-code-surface";
    filesView.append(this.filesBar, this.fileSurface);

    // 4. Markdown view (Bar 2: pure doc strip, rendered-only)
    const mdView = this.createViewPane("markdown");
    this.mdBar = document.createElement("div");
    this.mdBar.className = "tp-item-bar";
    const mdVp = this.createHorizontalStrip(t("Markdown documents"));
    this.mdStrip = mdVp.ctrl;
    this.mdBar.append(mdVp.el);
    this.mdScroll = document.createElement("div");
    this.mdScroll.className = "tp-md-scroll";
    mdView.append(this.mdBar, this.mdScroll);

    // 5. Images view (Bar 2: filter tabs + zoom controls)
    const imagesView = this.createViewPane("images");
    this.imagesBar = document.createElement("div");
    this.imagesBar.className = "tp-item-bar";
    const filterRow = document.createElement("div");
    filterRow.className = "tp-item-actions";
    const filterSpecs: Array<{ id: "all" | "generated" | "displayed"; label: string }> = [
      { id: "all", label: t("All") },
      { id: "generated", label: t("Generated") },
      { id: "displayed", label: t("Displayed") },
    ];
    for (const f of filterSpecs) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tp-filter-tab";
      btn.textContent = f.label;
      btn.setAttribute("aria-pressed", f.id === this.imgFilter ? "true" : "false");
      btn.addEventListener("click", () => {
        this.imgFilter = f.id;
        for (const [k, b] of this.imgFilterButtons) {
          b.setAttribute("aria-pressed", k === f.id ? "true" : "false");
        }
        this.renderImages();
      });
      this.imgFilterButtons.set(f.id, btn);
      filterRow.append(btn);
    }

    const zoomRow = document.createElement("div");
    zoomRow.className = "tp-item-actions";
    this.zoomOutBtn = document.createElement("button");
    this.zoomOutBtn.type = "button";
    this.zoomOutBtn.className = "tp-icon-btn";
    this.zoomOutBtn.setAttribute("aria-label", t("Zoom out"));
    this.zoomOutBtn.dataset.tipLabel = t("Zoom out");
    this.zoomOutBtn.append(outlineIcon(ZoomOut, 14));
    this.zoomOutBtn.addEventListener("click", () => this.adjustZoom(-25));

    this.zoomLabel = document.createElement("span");
    this.zoomLabel.className = "tp-dock-peek-meta";
    this.zoomLabel.textContent = "100%";

    this.zoomInBtn = document.createElement("button");
    this.zoomInBtn.type = "button";
    this.zoomInBtn.className = "tp-icon-btn";
    this.zoomInBtn.setAttribute("aria-label", t("Zoom in"));
    this.zoomInBtn.dataset.tipLabel = t("Zoom in");
    this.zoomInBtn.append(outlineIcon(ZoomIn, 14));
    this.zoomInBtn.addEventListener("click", () => this.adjustZoom(25));

    zoomRow.append(this.zoomOutBtn, this.zoomLabel, this.zoomInBtn);
    this.imagesBar.append(filterRow, zoomRow);

    this.imgStageHost = document.createElement("div");
    this.imgStageHost.className = "tp-img-stage";
    imagesView.append(this.imagesBar, this.imgStageHost);

    // 6. Demo view (Bar 2: demo strip + status text)
    const demoView = this.createViewPane("demo");
    this.demoBar = document.createElement("div");
    this.demoBar.className = "tp-item-bar";
    const demoVp = this.createHorizontalStrip(t("Demos"));
    this.demoStrip = demoVp.ctrl;
    this.demoStatusEl = document.createElement("span");
    this.demoStatusEl.className = "tp-status-text";
    this.demoBar.append(demoVp.el, this.demoStatusEl);
    this.demoStageHost = document.createElement("div");
    this.demoStageHost.className = "tp-demo-stage";
    demoView.append(this.demoBar, this.demoStageHost);

    // 7. References view (no Bar 2)
    const refsView = this.createViewPane("references");
    this.refsScroll = document.createElement("div");
    this.refsScroll.className = "tp-refs-scroll";
    refsView.append(this.refsScroll);

    body.append(
      overviewView,
      changesView,
      filesView,
      mdView,
      imagesView,
      demoView,
      refsView,
    );
    this.root.append(chrome, body);

    // Body-mounted instant hover path/label tooltip
    this.tooltip = document.createElement("div");
    this.tooltip.className = "tp-path-tooltip";
    this.tooltip.setAttribute("role", "tooltip");
    document.body.append(this.tooltip);

    this.root.addEventListener("mouseover", this.handleTooltipOver);
    this.root.addEventListener("mouseout", this.handleTooltipOut);
    this.root.addEventListener("focusin", this.handleTooltipOver);
    this.root.addEventListener("focusout", this.handleTooltipOut);

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => this.syncAllStrips());
      this.resizeObserver.observe(this.root);
    }

    this.selectTab("overview");
  }

  private createViewPane(id: ThirdPaneTabId): HTMLDivElement {
    const el = document.createElement("div");
    el.className = "tp-view";
    el.dataset.tpView = id;
    el.setAttribute("role", "tabpanel");
    this.views.set(id, el);
    return el;
  }

  private createHorizontalStrip(ariaLabel: string): {
    el: HTMLDivElement;
    ctrl: HorizontalStripController;
  } {
    const vp = document.createElement("div");
    vp.className = "tp-tabs-viewport";

    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.className = "tp-tabs-nav";
    prevBtn.hidden = true;
    prevBtn.setAttribute("aria-label", t("Scroll tabs left"));
    prevBtn.append(outlineIcon(ChevronLeft, 13));

    const tabsEl = document.createElement("div");
    tabsEl.className = "tp-item-tabs tp-scroll-fade-x";
    tabsEl.setAttribute("role", "tablist");
    tabsEl.setAttribute("aria-label", ariaLabel);

    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.className = "tp-tabs-nav";
    nextBtn.hidden = true;
    nextBtn.setAttribute("aria-label", t("Scroll tabs right"));
    nextBtn.append(outlineIcon(ChevronRight, 13));

    const sync = (): void => {
      const { overflow, atStart, atEnd } = syncHorizontalFade(tabsEl);
      prevBtn.hidden = !overflow;
      nextBtn.hidden = !overflow;
      prevBtn.disabled = atStart;
      nextBtn.disabled = atEnd;
    };

    const scrollActiveIntoView = (): void => {
      const active = tabsEl.querySelector<HTMLElement>(".tp-file-pill.is-active");
      if (active && typeof active.scrollIntoView === "function") {
        active.scrollIntoView({ inline: "nearest", block: "nearest" });
      }
      sync();
    };

    prevBtn.addEventListener("click", () => {
      tabsEl.scrollLeft = Math.max(0, tabsEl.scrollLeft - 160);
      sync();
    });
    nextBtn.addEventListener("click", () => {
      tabsEl.scrollLeft += 160;
      sync();
    });
    tabsEl.addEventListener("scroll", sync, { passive: true });
    tabsEl.addEventListener(
      "wheel",
      (event: WheelEvent) => {
        if (Math.abs(event.deltaY) > Math.abs(event.deltaX) && tabsEl.scrollWidth > tabsEl.clientWidth) {
          tabsEl.scrollLeft += event.deltaY;
          event.preventDefault();
          sync();
        }
      },
      { passive: false },
    );

    vp.append(prevBtn, tabsEl, nextBtn);
    const ctrl: HorizontalStripController = { tabsEl, prevBtn, nextBtn, sync, scrollActiveIntoView };
    this.strips.push(ctrl);
    return { el: vp, ctrl };
  }

  private syncAllStrips(): void {
    for (const s of this.strips) s.sync();
    syncHorizontalFade(this.topTabs);
  }

  getActiveTab(): ThirdPaneTabId {
    return this.activeTab;
  }

  syncTheme(theme: ThirdPaneIconTheme): void {
    syncGlassHoverIconsTheme(this.root, theme);
  }

  setSnapshot(snapshot: SessionArtifactsSnapshot): void {
    this.snapshot = snapshot;
    const activeChanges = snapshot.changeTotals.activeCount;
    this.changesCountEl.textContent = String(activeChanges);
    this.changesCountEl.hidden = activeChanges === 0;

    const tabVisibility: Record<ThirdPaneTabId, boolean> = {
      overview: true,
      changes: snapshot.changes.length > 0,
      files: snapshot.codeFiles.length > 0,
      markdown: snapshot.markdownDocs.length > 0,
      images: snapshot.images.length > 0,
      demo: snapshot.demos.length > 0,
      references: snapshot.references.length > 0,
    };
    for (const [id, btn] of this.tabButtons) {
      btn.hidden = !tabVisibility[id];
    }
    syncHorizontalFade(this.topTabs);

    // Prune stale cached demo panels whose tool calls disappeared/superseded
    const liveDemoIds = new Set(snapshot.demos.map((d) => d.id));
    for (const id of [...this.mountedDemos.keys()]) {
      if (!liveDemoIds.has(id)) this.mountedDemos.delete(id);
    }

    this.reconcileSelections(snapshot);
    if (!tabVisibility[this.activeTab]) {
      this.setPendingTab("overview");
    }
    this.contentRegion.invalidate(snapshot, { force: true });
  }

  setVisible(visible: boolean): boolean {
    return this.contentRegion.setVisible(visible);
  }

  /** Pre-select a tab before flushing a newly-expanded snapshot to avoid rendering the previous tab first. */
  setPendingTab(tab: ThirdPaneTabId): void {
    this.activeTab = tab;
    this.hideTooltip();
    for (const [id, btn] of this.tabButtons) {
      btn.setAttribute("aria-selected", id === tab ? "true" : "false");
    }
    for (const [id, pane] of this.views) {
      pane.classList.toggle("is-active", id === tab);
    }
  }

  setPendingSelection(selection: {
    changeId?: string;
    filePath?: string;
    mdPath?: string;
    imagePath?: string;
    demoId?: string;
    refUrl?: string;
  }): void {
    if (selection.changeId !== undefined) this.selectedChangeId = selection.changeId;
    if (selection.filePath !== undefined) this.selectedFilePath = selection.filePath;
    if (selection.mdPath !== undefined) this.selectedMdPath = selection.mdPath;
    if (selection.imagePath !== undefined) {
      this.imgFilter = "all";
      for (const [k, b] of this.imgFilterButtons) {
        b.setAttribute("aria-pressed", k === "all" ? "true" : "false");
      }
      this.selectedImagePath = selection.imagePath;
      this.imgZoom = 100;
    }
    if (selection.demoId !== undefined) this.selectedDemoId = selection.demoId;
    if (selection.refUrl !== undefined) this.highlightedRefUrl = selection.refUrl;
  }

  private reconcileSelections(snap: SessionArtifactsSnapshot): void {
    if (
      !this.selectedChangeId ||
      !snap.changes.some((c) => c.id === this.selectedChangeId)
    ) {
      this.selectedChangeId = snap.changes[0]?.id ?? null;
    }
    if (
      !this.selectedFilePath ||
      !snap.codeFiles.some((f) => f.path === this.selectedFilePath)
    ) {
      this.selectedFilePath = snap.codeFiles[0]?.path ?? null;
    }
    if (
      !this.selectedMdPath ||
      !snap.markdownDocs.some((f) => f.path === this.selectedMdPath)
    ) {
      this.selectedMdPath = snap.markdownDocs[0]?.path ?? null;
    }
    if (
      !this.selectedImagePath ||
      !snap.images.some((i) => i.path === this.selectedImagePath)
    ) {
      this.selectedImagePath = snap.images[0]?.path ?? null;
    }
    if (
      !this.selectedDemoId ||
      !snap.demos.some((d) => d.id === this.selectedDemoId)
    ) {
      this.selectedDemoId = snap.demos[0]?.id ?? null;
    }
  }

  selectTab(tab: ThirdPaneTabId): void {
    this.activeTab = tab;
    this.hideTooltip();
    for (const [id, btn] of this.tabButtons) {
      btn.setAttribute("aria-selected", id === tab ? "true" : "false");
    }
    for (const [id, pane] of this.views) {
      pane.classList.toggle("is-active", id === tab);
    }
    this.renderActiveTabContent();
    if (tab === "overview") syncScrollFade(this.overviewScroll);
  }

  openChange(changeId: string): void {
    this.selectedChangeId = changeId;
    this.selectTab("changes");
  }

  openFile(path: string, kind: "code" | "markdown"): void {
    if (kind === "markdown") {
      this.selectedMdPath = path;
      this.selectTab("markdown");
    } else {
      this.selectedFilePath = path;
      this.selectTab("files");
    }
  }

  openImage(path: string): void {
    this.imgFilter = "all";
    for (const [k, b] of this.imgFilterButtons) {
      b.setAttribute("aria-pressed", k === "all" ? "true" : "false");
    }
    this.selectedImagePath = path;
    this.imgZoom = 100;
    this.selectTab("images");
  }

  openDemo(toolCallId: string): void {
    this.selectedDemoId = toolCallId;
    this.selectTab("demo");
  }

  openReference(url: string): void {
    this.highlightedRefUrl = url;
    this.selectTab("references");
  }

  private renderActiveTabContent(): void {
    switch (this.activeTab) {
      case "overview":
        this.renderOverview();
        break;
      case "changes":
        this.renderChanges();
        break;
      case "files":
        this.renderFiles();
        break;
      case "markdown":
        this.renderMarkdown();
        break;
      case "images":
        this.renderImages();
        break;
      case "demo":
        this.renderDemos();
        break;
      case "references":
        this.renderReferences();
        break;
    }
  }

  // ── 1. Overview (continuous hairline-divided collapsible sections) ──
  private renderOverview(): void {
    const snap = this.snapshot;
    const overviewSig = snap
      ? JSON.stringify([
          snap.changeTotals,
          snap.changes.map((c) => [c.id, c.status, c.action, c.insertions, c.deletions, c.binary, c.name]),
          snap.images.map((i) => [i.id, i.path, i.name]),
          snap.demos.map((d) => [d.id, d.title, d.status, d.relativePath]),
          snap.codeFiles.map((f) => [f.id, f.path, f.name, f.dir, f.source]),
          snap.markdownDocs.map((m) => [m.id, m.path, m.name]),
          snap.references.map((r) => [r.url, r.title, r.domain]),
        ])
      : "null";
    if (overviewSig === this.lastOverviewSig) return;
    this.lastOverviewSig = overviewSig;

    if (!snap) {
      reconcileKeyedChildren(this.overviewScroll, [], {
        key: () => "",
        create: () => document.createElement("div"),
        empty: {
          key: "no-snap",
          create: () => createEmptyState(t("No session artifacts yet")),
        },
      });
      return;
    }

    const totalArtifacts =
      snap.changes.length +
      snap.images.length +
      snap.demos.length +
      snap.codeFiles.length +
      snap.markdownDocs.length +
      snap.references.length;

    if (totalArtifacts === 0) {
      reconcileKeyedChildren(this.overviewScroll, [], {
        key: () => "",
        create: () => document.createElement("div"),
        empty: {
          key: "zero-artifacts",
          create: () =>
            createEmptyState(
              t("No session artifacts yet"),
              t("Changes, files, Markdown, images, demos, and web references from this conversation will appear here."),
            ),
        },
      });
      return;
    }

    type OverviewSectionSpec = {
      id: string;
      iconNode: IconNode;
      title: string;
      sig: string;
      buildRight: () => HTMLElement | null;
      buildBody: () => HTMLElement[];
    };

    const sections: OverviewSectionSpec[] = [];

    if (snap.changes.length > 0) {
      sections.push({
        id: "changes",
        iconNode: FileDiff,
        title: t("Changes"),
        sig: JSON.stringify([
          snap.changeTotals,
          snap.changes.map((c) => [c.id, c.status, c.action, c.insertions, c.deletions, c.binary, c.name]),
        ]),
        buildRight: () =>
          createStatsEl(snap.changeTotals.insertions, snap.changeTotals.deletions, false),
        buildBody: () => {
          const children: HTMLElement[] = [];
          const sumDelta = snap.changeTotals.insertions + snap.changeTotals.deletions;
          if (sumDelta > 0) {
            const bar = document.createElement("div");
            bar.className = "tp-sum-bar";
            const addEl = document.createElement("div");
            addEl.className = "tp-sum-bar-add";
            addEl.style.width = `${(snap.changeTotals.insertions / sumDelta) * 100}%`;
            const delEl = document.createElement("div");
            delEl.className = "tp-sum-bar-del";
            delEl.style.width = `${(snap.changeTotals.deletions / sumDelta) * 100}%`;
            bar.append(addEl, delEl);
            children.push(bar);
          }
          for (const ch of snap.changes) {
            const row = document.createElement("button");
            row.type = "button";
            row.className = "tp-sum-row";
            if (ch.status === "reverted") row.classList.add("is-reverted");
            row.dataset.tipPath = ch.relativePath;
            if (!ch.binary) {
              row.dataset.tipAdd = String(ch.insertions);
              row.dataset.tipDel = String(ch.deletions);
            }
            const name = document.createElement("span");
            name.className = "tp-sum-row-name";
            name.textContent = ch.name;
            row.append(createGlyphEl(ch.action), name, createStatsEl(ch.insertions, ch.deletions, ch.binary));
            row.addEventListener("click", () => this.openChange(ch.id));
            children.push(row);
          }
          return children;
        },
      });
    }

    if (snap.images.length > 0) {
      sections.push({
        id: "images",
        iconNode: ImageIcon,
        title: t("Images"),
        sig: JSON.stringify(snap.images.map((i) => [i.id, i.path, i.name])),
        buildRight: () => {
          const meta = document.createElement("span");
          meta.className = "tp-sum-row-sub";
          meta.textContent = String(snap.images.length);
          return meta;
        },
        buildBody: () => {
          const grid = document.createElement("div");
          grid.className = "tp-sum-img-grid";
          for (const img of snap.images) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "tp-sum-img-btn";
            btn.dataset.tipPath = img.relativePath;
            btn.setAttribute("aria-label", img.name);
            const el = document.createElement("img");
            el.src = localFileMediaUrl(img.path, { thumb: LOCAL_FILE_THUMB_EDGE.overview });
            el.alt = img.name;
            el.loading = "lazy";
            btn.append(el);
            btn.addEventListener("click", () => this.openImage(img.path));
            grid.append(btn);
          }
          return [grid];
        },
      });
    }

    if (snap.demos.length > 0) {
      sections.push({
        id: "demos",
        iconNode: Monitor,
        title: t("Demo"),
        sig: JSON.stringify(snap.demos.map((d) => [d.id, d.title, d.status, d.relativePath])),
        buildRight: () => {
          const meta = document.createElement("span");
          meta.className = "tp-sum-row-sub";
          meta.textContent = String(snap.demos.length);
          return meta;
        },
        buildBody: () =>
          snap.demos.map((demo) => {
            const row = document.createElement("button");
            row.type = "button";
            row.className = "tp-sum-row";
            row.dataset.tipPath = demo.relativePath;
            const lead = document.createElement("span");
            lead.className = "tp-sum-row-lead";
            lead.append(outlineIcon(Monitor, 14));
            const name = document.createElement("span");
            name.className = "tp-sum-row-name";
            name.textContent = demo.title;
            const status = document.createElement("span");
            status.className = `tp-status-text ${demo.status === "submitted" ? "is-done" : "is-warn"}`;
            status.textContent =
              demo.status === "submitted"
                ? t("Submitted")
                : demo.status === "queued"
                  ? t("Queued")
                  : t("Pending");
            row.append(lead, name, status);
            row.addEventListener("click", () => this.openDemo(demo.id));
            return row;
          }),
      });
    }

    const allDocs = [...snap.codeFiles, ...snap.markdownDocs];
    if (allDocs.length > 0) {
      sections.push({
        id: "docs",
        iconNode: FileText,
        title: t("Files & Markdown"),
        sig: JSON.stringify(allDocs.map((d) => [d.id, d.path, d.name, d.dir, d.source, d.kind])),
        buildRight: () => {
          const meta = document.createElement("span");
          meta.className = "tp-sum-row-sub";
          meta.textContent = String(allDocs.length);
          return meta;
        },
        buildBody: () =>
          allDocs.map((doc) => {
            const row = document.createElement("button");
            row.type = "button";
            row.className = "tp-sum-row";
            row.dataset.tipPath = doc.relativePath;
            const lead = document.createElement("span");
            lead.className = "tp-sum-row-lead";
            lead.append(outlineIcon(doc.kind === "markdown" ? FileText : FileCode, 14));
            const name = document.createElement("span");
            name.className = "tp-sum-row-name";
            name.textContent = doc.name;
            const sub = document.createElement("span");
            sub.className = "tp-sum-row-sub";
            sub.textContent = doc.kind === "markdown" ? "Markdown" : doc.dir.replace(/\/$/, "") || doc.source;
            row.append(lead, name, sub);
            row.addEventListener("click", () => this.openFile(doc.path, doc.kind));
            return row;
          }),
      });
    }

    if (snap.references.length > 0) {
      sections.push({
        id: "refs",
        iconNode: Book,
        title: t("References"),
        sig: JSON.stringify(snap.references.map((r) => [r.url, r.title, r.domain])),
        buildRight: () => {
          const meta = document.createElement("span");
          meta.className = "tp-sum-row-sub";
          meta.textContent = String(snap.references.length);
          return meta;
        },
        buildBody: () =>
          snap.references.map((ref) => {
            const row = document.createElement("button");
            row.type = "button";
            row.className = "tp-sum-row";
            row.dataset.tipPath = ref.url;
            const lead = document.createElement("span");
            lead.className = "tp-sum-row-lead";
            const dot = document.createElement("span");
            dot.className = "tp-ref-dot";
            lead.append(dot);
            const name = document.createElement("span");
            name.className = "tp-sum-row-name";
            name.textContent = ref.title;
            const sub = document.createElement("span");
            sub.className = "tp-sum-row-sub";
            sub.textContent = ref.domain;
            row.append(lead, name, sub);
            row.addEventListener("click", () => this.openReference(ref.url));
            return row;
          }),
      });
    }

    const patchOverviewSection = (sec: HTMLElement, spec: OverviewSectionSpec): void => {
      const rightSlot = sec.querySelector<HTMLElement>(".tp-sum-head-r");
      if (rightSlot) {
        const nextRight = spec.buildRight();
        if (nextRight) rightSlot.replaceChildren(nextRight);
        else rightSlot.replaceChildren();
      }
      const body = sec.querySelector<HTMLElement>(".tp-sum-body");
      if (body) {
        body.replaceChildren(...spec.buildBody());
      }
    };

    reconcileKeyedChildren(this.overviewScroll, sections, {
      key: (spec) => spec.id,
      signature: (spec) => spec.sig,
      create: (spec) => {
        const sec = document.createElement("section");
        sec.className = "tp-sum-sec";
        if (this.collapsedSections.has(spec.id)) sec.classList.add("is-collapsed");

        const head = document.createElement("button");
        head.type = "button";
        head.className = "tp-sum-head";
        head.setAttribute("aria-expanded", this.collapsedSections.has(spec.id) ? "false" : "true");

        const left = document.createElement("span");
        left.className = "tp-sum-head-l";
        left.append(outlineIcon(ChevronDown, 12, "tp-sum-chev"), outlineIcon(spec.iconNode, 14));
        const label = document.createElement("span");
        label.textContent = spec.title;
        left.append(label);

        const rightSlot = document.createElement("span");
        rightSlot.className = "tp-sum-head-r";
        head.append(left, rightSlot);

        head.addEventListener("click", () => {
          if (this.collapsedSections.has(spec.id)) {
            this.collapsedSections.delete(spec.id);
            sec.classList.remove("is-collapsed");
            head.setAttribute("aria-expanded", "true");
          } else {
            this.collapsedSections.add(spec.id);
            sec.classList.add("is-collapsed");
            head.setAttribute("aria-expanded", "false");
          }
        });

        const body = document.createElement("div");
        body.className = "tp-sum-body";
        sec.append(head, body);
        patchOverviewSection(sec, spec);
        return sec;
      },
      update: (sec, spec) => {
        patchOverviewSection(sec, spec);
      },
    });
  }

  // ── 2. Changes (Diff + Revert/Re-apply only) ──
  private setDiffMode(mode: DiffLayoutMode): void {
    if (this.diffMode === mode) return;
    this.diffMode = mode;
    this.diffModeControl.setActive(mode);
    this.renderSelectedChangeDiff();
  }

  private renderChanges(): void {
    const snap = this.snapshot;
    const items = snap?.changes ?? [];
    this.changesBar.hidden = items.length === 0;

    if (items.length === 0) {
      this.syncChangeStrip([], null);
      this.renderEmptyDiffSurface();
      return;
    }

    const activeItem =
      items.find((c) => c.id === this.selectedChangeId) ?? items[0]!;
    this.selectedChangeId = activeItem.id;

    this.syncChangeStrip(items, activeItem.id);
    this.changesStrip.scrollActiveIntoView();
    this.syncRevertButton(activeItem);
    this.renderSelectedChangeDiff();
  }

  private syncChangeStrip(
    items: readonly ArtifactChangeItem[],
    activeId: string | null,
  ): void {
    reconcileKeyedChildren(this.changesStrip.tabsEl, items, {
      key: (item) => item.id,
      signature: (item) =>
        `${item.id === activeId ? 1 : 0}|${item.status}|${item.action}|${item.name}|${item.binary ? "b" : `${item.insertions}:${item.deletions}`}`,
      create: (item) => {
        const pill = document.createElement("button");
        pill.type = "button";
        pill.className = "tp-file-pill";
        pill.dataset.tipPath = item.relativePath;
        const glyphHost = document.createElement("span");
        glyphHost.className = "tp-file-pill-glyph";
        const name = document.createElement("span");
        name.className = "tp-file-pill-name";
        pill.append(glyphHost, name);
        pill.addEventListener("click", () => {
          if (this.selectedChangeId === item.id) return;
          this.selectedChangeId = item.id;
          this.renderChanges();
        });
        this.patchChangePill(pill, item, item.id === activeId);
        return pill;
      },
      update: (pill, item) => {
        this.patchChangePill(pill, item, item.id === activeId);
      },
    });
  }

  private patchChangePill(
    pill: HTMLElement,
    item: ArtifactChangeItem,
    active: boolean,
  ): void {
    pill.classList.toggle("is-active", active);
    pill.classList.toggle("is-reverted", item.status === "reverted");
    pill.dataset.tipPath = item.relativePath;
    if (!item.binary) {
      pill.dataset.tipAdd = String(item.insertions);
      pill.dataset.tipDel = String(item.deletions);
    } else {
      delete pill.dataset.tipAdd;
      delete pill.dataset.tipDel;
    }
    const glyphHost = pill.querySelector<HTMLElement>(".tp-file-pill-glyph");
    if (glyphHost && glyphHost.dataset.action !== item.action) {
      glyphHost.dataset.action = item.action;
      glyphHost.replaceChildren(createGlyphEl(item.action));
    }
    const name = pill.querySelector<HTMLElement>(".tp-file-pill-name");
    if (name && name.textContent !== item.name) {
      name.textContent = item.name;
    }
  }

  private renderEmptyDiffSurface(): void {
    if (this.lastDiffRenderSig === "__empty__") return;
    this.lastDiffRenderSig = "__empty__";
    this.diffSurface.replaceChildren(
      createEmptyState(
        t("No file changes yet"),
        t("Modified files from turns in this conversation will appear here."),
      ),
    );
  }

  private syncRevertButton(item: ArtifactChangeItem): void {
    const isReverted = item.status === "reverted";
    const running = Boolean(this.snapshot?.sessionRunning);
    const busy = this.revertingChangeId === item.id;
    const disabled =
      running ||
      busy ||
      item.file.skipReason === "too_large" ||
      (isReverted && !item.file.canReapply);
    this.revertBtn.disabled = disabled;
    const nextKind = isReverted ? "reapply" : "revert";
    if (this.revertBtn.dataset.kind !== nextKind) {
      this.revertBtn.dataset.kind = nextKind;
      this.revertBtn.replaceChildren(
        outlineIcon(isReverted ? Redo2 : Undo2, 13),
        document.createTextNode(isReverted ? t("Re-apply") : t("Revert")),
      );
    }
  }

  private async handleRevertSelectedChange(): Promise<void> {
    const item = this.snapshot?.changes.find((c) => c.id === this.selectedChangeId);
    if (!item || this.revertingChangeId) return;
    const direction: TurnCheckpointDirection =
      item.status === "reverted" ? "reapply" : "revert";
    this.revertingChangeId = item.id;
    this.syncRevertButton(item);
    try {
      await this.callbacks.onApplyCheckpoint(item, direction);
    } finally {
      if (!this.destroyed) {
        this.revertingChangeId = null;
        const refreshed = this.snapshot?.changes.find((c) => c.id === this.selectedChangeId);
        if (refreshed) this.syncRevertButton(refreshed);
      }
    }
  }

  private renderSelectedChangeDiff(): void {
    const item = this.snapshot?.changes.find((c) => c.id === this.selectedChangeId);
    if (!item) return;

    const cacheKey = `${item.id}:${item.status}:${item.insertions}:${item.deletions}`;
    const renderSig = `${cacheKey}|${this.diffMode}`;
    if (renderSig === this.lastDiffRenderSig) return;

    const renderDiffResult = (result: TurnCheckpointDiffResult | null): void => {
      this.lastDiffRenderSig = renderSig;
      if (!result || result.missing) {
        this.diffSurface.replaceChildren(
          createEmptyState(t("Diff unavailable"), t("Checkpoint snapshot could not be loaded.")),
        );
        return;
      }
      if (result.binary) {
        this.diffSurface.replaceChildren(
          createEmptyState(t("Binary file changed"), item.relativePath),
        );
        return;
      }
      if (result.tooLarge) {
        this.diffSurface.replaceChildren(
          createEmptyState(t("File too large to diff"), item.relativePath),
        );
        return;
      }
      const lines = buildHunkLineDiff(result.before, result.after);
      const view =
        this.diffMode === "split"
          ? createSideBySideFileView(lines, {
              pathOrName: item.relativePath,
              foldUnchanged: true,
            })
          : createDiffLinedFileView(lines, {
              pathOrName: item.relativePath,
              foldUnchanged: true,
            });
      this.diffSurface.replaceChildren(view);
    };

    if (this.diffCache.has(cacheKey)) {
      renderDiffResult(this.diffCache.get(cacheKey) ?? null);
      return;
    }

    this.lastDiffRenderSig = `loading:${renderSig}`;
    const seq = ++this.diffLoadSeq;
    this.diffSurface.replaceChildren(createEmptyState(t("Loading diff…")));
    void this.callbacks
      .loadChangeDiff(item)
      .then((result) => {
        if (this.destroyed || seq !== this.diffLoadSeq) return;
        this.diffCache.set(cacheKey, result);
        renderDiffResult(result);
      })
      .catch(() => {
        if (this.destroyed || seq !== this.diffLoadSeq) return;
        this.lastDiffRenderSig = null;
        this.diffSurface.replaceChildren(createEmptyState(t("Failed to load diff")));
      });
  }

  private fileRevisionSignature(path: string): string {
    const snap = this.snapshot;
    if (!snap) return "";
    const normalized = path.toLowerCase();
    const matched = snap.changes
      .filter((c) => c.path.toLowerCase() === normalized)
      .map((c) => `${c.checkpoint.updatedAt}:${c.status}:${c.insertions}:${c.deletions}`)
      .join(",");
    return `${snap.sessionRunning ? 1 : 0}|${matched}`;
  }

  // ── 3. Code Files (pure strip, syntax-highlighted LinedFileView) ──
  private renderFiles(): void {
    const items = this.snapshot?.codeFiles ?? [];
    this.filesBar.hidden = items.length === 0;

    if (items.length === 0) {
      this.syncFileStrip(this.filesStrip.tabsEl, [], null, (path) => {
        if (this.selectedFilePath === path) return;
        this.selectedFilePath = path;
        this.renderFiles();
      });
      this.renderSelectedFileSurface(null);
      return;
    }

    const activeItem =
      items.find((f) => f.path === this.selectedFilePath) ?? items[0]!;
    this.selectedFilePath = activeItem.path;

    this.syncFileStrip(this.filesStrip.tabsEl, items, activeItem.path, (path) => {
      if (this.selectedFilePath === path) return;
      this.selectedFilePath = path;
      this.renderFiles();
    });
    this.filesStrip.scrollActiveIntoView();
    this.renderSelectedFileSurface(activeItem);
  }

  private renderSelectedFileSurface(activeItem: ArtifactFileItem | null): void {
    if (!activeItem) {
      if (this.lastFileRenderSig === "__empty__") return;
      this.lastFileRenderSig = "__empty__";
      this.fileSurface.replaceChildren(
        createEmptyState(
          t("No code files yet"),
          t("Files read, edited, or referenced in this conversation will appear here."),
        ),
      );
      return;
    }

    const fileSig = `${activeItem.path}|${activeItem.source}|${this.fileRevisionSignature(activeItem.path)}`;
    if (fileSig === this.lastFileRenderSig) return;
    this.lastFileRenderSig = fileSig;

    const seq = ++this.fileLoadSeq;
    this.fileSurface.replaceChildren(createEmptyState(t("Loading file…")));
    void this.callbacks
      .loadTextFile(activeItem.path)
      .then((res) => {
        if (this.destroyed || seq !== this.fileLoadSeq) return;
        if (!res.ok) {
          this.lastFileRenderSig = null;
          this.fileSurface.replaceChildren(createEmptyState(res.message || t("Unable to read file")));
          return;
        }
        this.fileSurface.replaceChildren(
          createLinedFileView(res.content, { pathOrName: activeItem.relativePath }),
        );
      })
      .catch(() => {
        if (this.destroyed || seq !== this.fileLoadSeq) return;
        this.lastFileRenderSig = null;
        this.fileSurface.replaceChildren(createEmptyState(t("Unable to read file")));
      });
  }

  // ── 4. Markdown (pure strip, rendered-only) ──
  private renderMarkdown(): void {
    const items = this.snapshot?.markdownDocs ?? [];
    this.mdBar.hidden = items.length === 0;

    if (items.length === 0) {
      this.syncFileStrip(this.mdStrip.tabsEl, [], null, (path) => {
        if (this.selectedMdPath === path) return;
        this.selectedMdPath = path;
        this.renderMarkdown();
      });
      this.renderSelectedMarkdownSurface(null);
      return;
    }

    const activeItem =
      items.find((f) => f.path === this.selectedMdPath) ?? items[0]!;
    this.selectedMdPath = activeItem.path;

    this.syncFileStrip(this.mdStrip.tabsEl, items, activeItem.path, (path) => {
      if (this.selectedMdPath === path) return;
      this.selectedMdPath = path;
      this.renderMarkdown();
    });
    this.mdStrip.scrollActiveIntoView();
    this.renderSelectedMarkdownSurface(activeItem);
  }

  private renderSelectedMarkdownSurface(activeItem: ArtifactFileItem | null): void {
    if (!activeItem) {
      if (this.lastMdRenderSig === "__empty__") return;
      this.lastMdRenderSig = "__empty__";
      this.mdScroll.replaceChildren(
        createEmptyState(
          t("No Markdown documents yet"),
          t("Markdown documents created or read in this conversation will appear here."),
        ),
      );
      return;
    }

    const mdSig = `${activeItem.path}|${activeItem.source}|${this.fileRevisionSignature(activeItem.path)}`;
    if (mdSig === this.lastMdRenderSig) return;
    this.lastMdRenderSig = mdSig;

    const seq = ++this.mdLoadSeq;
    this.mdScroll.replaceChildren(createEmptyState(t("Loading document…")));
    void this.callbacks
      .loadTextFile(activeItem.path)
      .then(async (res) => {
        if (this.destroyed || seq !== this.mdLoadSeq) return;
        if (!res.ok) {
          this.lastMdRenderSig = null;
          this.mdScroll.replaceChildren(createEmptyState(res.message || t("Unable to read document")));
          return;
        }
        const doc = document.createElement("div");
        doc.className = "tp-md-doc md-blocks";
        this.mdScroll.replaceChildren(doc);
        await renderMarkdownTextAsync(res.content, doc);
      })
      .catch(() => {
        if (this.destroyed || seq !== this.mdLoadSeq) return;
        this.lastMdRenderSig = null;
        this.mdScroll.replaceChildren(createEmptyState(t("Unable to read document")));
      });
  }

  private syncFileStrip(
    container: HTMLElement,
    items: readonly ArtifactFileItem[],
    activePath: string | null,
    onSelect: (path: string) => void,
  ): void {
    reconcileKeyedChildren(container, items, {
      key: (item) => item.path,
      signature: (item) => `${item.path === activePath ? 1 : 0}|${item.name}|${item.relativePath}|${item.kind}`,
      create: (item) =>
        this.createFilePill(item, item.path === activePath, () => onSelect(item.path)),
      update: (pill, item) => {
        pill.classList.toggle("is-active", item.path === activePath);
        pill.dataset.tipPath = item.relativePath;
        const name = pill.querySelector<HTMLElement>(".tp-file-pill-name");
        if (name && name.textContent !== item.name) name.textContent = item.name;
      },
    });
  }

  private createFilePill(
    item: ArtifactFileItem,
    active: boolean,
    onClick: () => void,
  ): HTMLButtonElement {
    const pill = document.createElement("button");
    pill.type = "button";
    pill.className = "tp-file-pill";
    if (active) pill.classList.add("is-active");
    pill.dataset.tipPath = item.relativePath;
    const name = document.createElement("span");
    name.className = "tp-file-pill-name";
    name.textContent = item.name;
    pill.append(outlineIcon(item.kind === "markdown" ? FileText : FileCode, 13), name);
    pill.addEventListener("click", onClick);
    return pill;
  }

  // ── 5. Images ──
  private adjustZoom(delta: number): void {
    const next = Math.min(200, Math.max(50, this.imgZoom + delta));
    if (next === this.imgZoom) return;
    this.imgZoom = next;
    this.zoomLabel.textContent = `${this.imgZoom}%`;
    const img = this.imgStageHost.querySelector<HTMLImageElement>(".tp-img-canvas img");
    if (img) img.style.transform = `scale(${this.imgZoom / 100})`;
    this.zoomOutBtn.disabled = this.imgZoom <= 50;
    this.zoomInBtn.disabled = this.imgZoom >= 200;
  }

  private renderImages(): void {
    const allImages = this.snapshot?.images ?? [];
    const filtered: ArtifactImageItem[] =
      this.imgFilter === "all"
        ? allImages
        : allImages.filter((i) => i.kind === this.imgFilter);

    this.imagesBar.hidden = allImages.length === 0;

    if (allImages.length === 0) {
      if (this.lastImageRenderSig === "__empty__") return;
      this.lastImageRenderSig = "__empty__";
      this.imgStageHost.replaceChildren(
        createEmptyState(
          t("No images yet"),
          t("Generated or displayed images from this conversation will appear here."),
        ),
      );
      return;
    }

    if (filtered.length === 0) {
      const emptySig = `__empty_filter__:${this.imgFilter}`;
      if (this.lastImageRenderSig === emptySig) return;
      this.lastImageRenderSig = emptySig;
      this.imgStageHost.replaceChildren(createEmptyState(t("No images match this filter")));
      return;
    }

    const active =
      filtered.find((i) => i.path === this.selectedImagePath) ?? filtered[0]!;
    this.selectedImagePath = active.path;

    const imgSig = JSON.stringify([
      this.imgFilter,
      active.path,
      active.name,
      active.kind,
      active.sizeText ?? "",
      filtered.map((i) => i.path),
    ]);
    if (imgSig === this.lastImageRenderSig) {
      this.zoomLabel.textContent = `${this.imgZoom}%`;
      this.zoomOutBtn.disabled = this.imgZoom <= 50;
      this.zoomInBtn.disabled = this.imgZoom >= 200;
      return;
    }
    this.lastImageRenderSig = imgSig;

    this.zoomLabel.textContent = `${this.imgZoom}%`;
    this.zoomOutBtn.disabled = this.imgZoom <= 50;
    this.zoomInBtn.disabled = this.imgZoom >= 200;

    const canvas = document.createElement("div");
    canvas.className = "tp-img-canvas";
    const imgEl = document.createElement("img");
    imgEl.src = localFileMediaUrl(active.path);
    imgEl.alt = active.name;
    imgEl.style.transform = `scale(${this.imgZoom / 100})`;
    canvas.append(imgEl);

    const meta = document.createElement("div");
    meta.className = "tp-img-meta";
    const metaLeft = document.createElement("div");
    metaLeft.className = "tp-img-meta-left";
    const title = document.createElement("span");
    title.className = "tp-img-title";
    title.textContent = active.name;
    title.dataset.tipPath = active.relativePath;
    const sub = document.createElement("span");
    sub.className = "tp-sum-row-sub";
    sub.textContent = [
      active.kind === "generated" ? t("Generated") : t("Displayed"),
      active.sizeText,
    ]
      .filter(Boolean)
      .join(" · ");
    metaLeft.append(title, sub);

    const metaActions = document.createElement("div");
    metaActions.className = "tp-item-actions";
    const revealBtn = document.createElement("button");
    revealBtn.type = "button";
    revealBtn.className = "tp-action-btn";
    revealBtn.append(outlineIcon(FolderOpen, 13), document.createTextNode(t("Reveal")));
    revealBtn.addEventListener("click", () => this.callbacks.onRevealFile(active.path));

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "tp-action-btn";
    saveBtn.append(outlineIcon(Download, 13), document.createTextNode(t("Save As")));
    saveBtn.addEventListener("click", () => this.callbacks.onSaveFile(active.path));

    metaActions.append(revealBtn, saveBtn);
    meta.append(metaLeft, metaActions);

    const nodes: HTMLElement[] = [canvas, meta];
    if (filtered.length > 1) {
      const strip = document.createElement("div");
      strip.className = "tp-img-filmstrip";
      reconcileKeyedChildren(strip, filtered, {
        key: (item) => item.path,
        create: (item) => {
          const thumb = document.createElement("button");
          thumb.type = "button";
          thumb.className = "tp-film-thumb";
          if (item.path === active.path) thumb.classList.add("is-active");
          thumb.dataset.tipPath = item.relativePath;
          thumb.setAttribute("aria-label", item.name);
          const tImg = document.createElement("img");
          tImg.src = localFileMediaUrl(item.path, { thumb: LOCAL_FILE_THUMB_EDGE.filmstrip });
          tImg.alt = item.name;
          tImg.loading = "lazy";
          thumb.append(tImg);
          thumb.addEventListener("click", () => {
            if (this.selectedImagePath === item.path) return;
            this.selectedImagePath = item.path;
            this.imgZoom = 100;
            this.renderImages();
          });
          return thumb;
        },
      });
      nodes.push(strip);
    }
    this.imgStageHost.replaceChildren(...nodes);
  }

  // ── 6. Demos (cached live createDemoCardPanel instances) ──
  private renderDemos(): void {
    const items = this.snapshot?.demos ?? [];
    this.demoBar.hidden = items.length === 0;

    if (items.length === 0) {
      this.syncDemoStrip([], null);
      this.renderSelectedDemoStage(null);
      return;
    }

    const active: ArtifactDemoItem =
      items.find((d) => d.id === this.selectedDemoId) ?? items[0]!;
    this.selectedDemoId = active.id;

    this.syncDemoStrip(items, active.id);
    this.demoStrip.scrollActiveIntoView();
    this.renderSelectedDemoStage(active);
  }

  private syncDemoStrip(
    items: readonly ArtifactDemoItem[],
    activeId: string | null,
  ): void {
    reconcileKeyedChildren(this.demoStrip.tabsEl, items, {
      key: (item) => item.id,
      signature: (item) => `${item.id === activeId ? 1 : 0}|${item.title}|${item.relativePath}`,
      create: (item) => {
        const pill = document.createElement("button");
        pill.type = "button";
        pill.className = "tp-file-pill";
        if (item.id === activeId) pill.classList.add("is-active");
        pill.dataset.tipPath = item.relativePath;
        const name = document.createElement("span");
        name.className = "tp-file-pill-name";
        name.textContent = item.title;
        pill.append(outlineIcon(Monitor, 13), name);
        pill.addEventListener("click", () => {
          if (this.selectedDemoId === item.id) return;
          this.selectedDemoId = item.id;
          this.renderDemos();
        });
        return pill;
      },
      update: (pill, item) => {
        pill.classList.toggle("is-active", item.id === activeId);
        pill.dataset.tipPath = item.relativePath;
        const name = pill.querySelector<HTMLElement>(".tp-file-pill-name");
        if (name && name.textContent !== item.title) name.textContent = item.title;
      },
    });
  }

  private renderSelectedDemoStage(active: ArtifactDemoItem | null): void {
    if (!active) {
      this.demoStatusEl.textContent = "";
      if (!this.demoStageHost.querySelector(".tp-empty")) {
        this.demoStageHost.replaceChildren(
          createEmptyState(
            t("No demos yet"),
            t("Interactive demos presented in this conversation will appear here."),
          ),
        );
      }
      return;
    }

    this.demoStatusEl.className = `tp-status-text ${active.status === "submitted" ? "is-done" : "is-warn"}`;
    this.demoStatusEl.textContent =
      active.status === "submitted"
        ? t("Submitted")
        : active.status === "queued"
          ? t("Queued")
          : t("Pending");

    const panelKey = `${active.path}|${active.hasResult ? 1 : 0}|${active.ok ? 1 : 0}|${active.status}`;
    let cached = this.mountedDemos.get(active.id);
    if (!cached || cached.key !== panelKey) {
      const state = this.callbacks.getDemoState(active.id, active.settled);
      const panel = createDemoCardPanel({
        toolCallId: active.id,
        path: active.path,
        title: active.title,
        ...(active.prompt ? { prompt: active.prompt } : {}),
        params: active.params,
        hasResult: active.hasResult,
        ok: active.ok,
        settled: active.settled,
        state,
        ...(this.callbacks.getDemoAnnotationStore?.()
          ? { annotationStore: this.callbacks.getDemoAnnotationStore()! }
          : {}),
        onSubmitDemoParams: (values, note) =>
          this.callbacks.onSubmitDemoParams(active.id, values, note),
      });
      cached = { el: panel, key: panelKey };
      this.mountedDemos.set(active.id, cached);
    }

    if (this.demoStageHost.firstElementChild !== cached.el) {
      this.demoStageHost.replaceChildren(cached.el);
    }
  }

  // ── 7. References (small circular dot, no square letter icons) ──
  private renderReferences(): void {
    const items = this.snapshot?.references ?? [];
    reconcileKeyedChildren(this.refsScroll, items, {
      key: (ref) => ref.url,
      signature: (ref) =>
        `${ref.title}|${ref.url}|${this.highlightedRefUrl === ref.url ? 1 : 0}`,
      create: (ref) => {
        const row = document.createElement("div");
        row.className = "tp-ref-row";
        if (this.highlightedRefUrl && this.highlightedRefUrl === ref.url) {
          row.classList.add("is-highlighted");
        }

        const dot = document.createElement("span");
        dot.className = "tp-ref-dot";
        dot.setAttribute("aria-hidden", "true");

        const main = document.createElement("div");
        main.className = "tp-ref-row-main";

        const head = document.createElement("div");
        head.className = "tp-ref-row-head";
        const title = document.createElement("span");
        title.className = "tp-ref-title";
        title.textContent = ref.title;

        const openBtn = document.createElement("button");
        openBtn.type = "button";
        openBtn.className = "tp-action-btn";
        openBtn.append(outlineIcon(ExternalLink, 12), document.createTextNode(t("Open")));
        openBtn.addEventListener("click", () => this.callbacks.onOpenUrl(ref.url));

        head.append(title, openBtn);

        const urlEl = document.createElement("div");
        urlEl.className = "tp-ref-url";
        urlEl.textContent = ref.url;

        main.append(head, urlEl);
        row.append(dot, main);
        return row;
      },
      update: (row, ref) => {
        row.classList.toggle(
          "is-highlighted",
          Boolean(this.highlightedRefUrl && this.highlightedRefUrl === ref.url),
        );
        const title = row.querySelector<HTMLElement>(".tp-ref-title");
        if (title && title.textContent !== ref.title) title.textContent = ref.title;
      },
      empty: {
        key: "no-refs",
        create: () =>
          createEmptyState(
            t("No web references yet"),
            t("Web pages cited or linked in this conversation will appear here."),
          ),
      },
    });
  }

  // ── Instant hover path / label tooltip ──
  private readonly handleTooltipOver = (event: Event): void => {
    const target = (event.target as Element | null)?.closest<HTMLElement>(
      "[data-tip-path], [data-tip-label]",
    );
    if (!target || !this.root.contains(target)) {
      this.hideTooltip();
      return;
    }
    this.showTooltip(target);
  };

  private readonly handleTooltipOut = (event: Event): void => {
    const related = (event as MouseEvent | FocusEvent).relatedTarget as Element | null;
    if (related?.closest?.("[data-tip-path], [data-tip-label]")) return;
    this.hideTooltip();
  };

  private showTooltip(target: HTMLElement): void {
    const path = target.dataset.tipPath;
    const label = target.dataset.tipLabel;
    if (!path && !label) return;

    this.tooltip.replaceChildren();
    if (path) {
      const pathEl = document.createElement("span");
      pathEl.className = "tp-path-tip-path";
      pathEl.textContent = path;
      this.tooltip.append(pathEl);
      if (target.dataset.tipAdd !== undefined || target.dataset.tipDel !== undefined) {
        const meta = document.createElement("span");
        meta.className = "tp-path-tip-meta";
        const add = document.createElement("span");
        add.className = "is-add";
        add.textContent = `+${target.dataset.tipAdd ?? "0"}`;
        const del = document.createElement("span");
        del.className = "is-del";
        del.textContent = `−${target.dataset.tipDel ?? "0"}`;
        meta.append(add, del);
        this.tooltip.append(meta);
      }
    } else if (label) {
      const labelEl = document.createElement("span");
      labelEl.className = "tp-path-tip-label";
      labelEl.textContent = label;
      this.tooltip.append(labelEl);
    }

    this.tooltip.classList.add("is-on");
    const rect = target.getBoundingClientRect();
    const tipRect = this.tooltip.getBoundingClientRect();
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const left = Math.min(Math.max(8, rect.left), Math.max(8, vw - tipRect.width - 8));
    let top = rect.bottom + 6;
    if (top + tipRect.height > vh - 8) {
      top = Math.max(8, rect.top - tipRect.height - 6);
    }
    this.tooltip.style.left = `${left}px`;
    this.tooltip.style.top = `${top}px`;
  }

  private hideTooltip(): void {
    this.tooltip.classList.remove("is-on");
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.resizeObserver?.disconnect();
    this.overviewFadeDispose();
    this.root.removeEventListener("mouseover", this.handleTooltipOver);
    this.root.removeEventListener("mouseout", this.handleTooltipOut);
    this.root.removeEventListener("focusin", this.handleTooltipOver);
    this.root.removeEventListener("focusout", this.handleTooltipOut);
    this.tooltip.remove();
    this.contentRegion.reset();
    this.diffCache.clear();
    this.mountedDemos.clear();
    this.root.remove();
  }
}
