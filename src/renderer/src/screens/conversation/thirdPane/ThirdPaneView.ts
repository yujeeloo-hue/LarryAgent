import "./third-pane.css";
import {
  Book,
  Bot,
  Check,
  ChevronDown,
  CircleStop,
  Copy,
  Download,
  ExternalLink,
  FileCode,
  FileDiff,
  FileText,
  FolderOpen,
  Globe,
  Image as ImageIcon,
  LogOut,
  Monitor,
  Redo2,
  Terminal,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
  createElement,
  type IconNode,
} from "lucide";
import { t } from "../../../../../i18n/t.js";
import {
  parsePluginToolName,
  type PluginUiEntrypoint,
} from "../../../../../plugins/types.js";
import {
  createMcpAppFrame,
  type McpAppFrameHandle,
} from "../cards/McpAppFrameView.js";
import {
  sortBackgroundTasksForDisplay,
  type BackgroundTaskLogChunkEvent,
  type BackgroundTaskLogReadResult,
  type BackgroundTaskLogStream,
  type BackgroundTaskSummary,
} from "../../../../../shared/backgroundTasks.js";
import type {
  SubagentRunSummary,
  SubagentTranscript,
} from "../../../../../session/subagentTypes.js";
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
import type { DemoAnnotationStore } from "../demoAnnotationStore.js";
import { createDiffLinedFileView } from "../cards/DiffLinedFileView.js";
import { createLinedFileView } from "../cards/LinedFileView.js";
import { createSideBySideFileView } from "../cards/SideBySideDiffView.js";
import { renderMarkdownTextAsync } from "../renderMarkdownText.js";
import type {
  ArtifactChangeItem,
  ArtifactFileItem,
  ArtifactImageItem,
  SessionArtifactsSnapshot,
} from "./collectSessionArtifacts.js";
import {
  appendLinkifiedBgText,
  createBgStatusGlyph,
  formatBgTaskElapsed,
  shortLocalUrlLabel,
} from "./backgroundTaskUiHelpers.js";
import {
  formatBrowserTabLabel,
  type BrowserSessionState,
} from "../../../../../shared/browser.js";
import { BrowserPaneView } from "./BrowserPaneView.js";
import { SubagentsPaneView } from "./SubagentsPaneView.js";
import {
  createSubagentStatusGlyph,
  formatSubagentMeta,
  isSubagentLive,
} from "./subagentUiHelpers.js";
import type { ThirdPaneTabId } from "./ThirdPaneDockView.js";
import {
  createGlassHoverIcon,
  syncGlassHoverIconsTheme,
  type ThirdPaneIconTheme,
} from "./thirdPaneGlassIcons.js";

export type ThirdPaneViewCallbacks = {
  sessionId?: string;
  browserAvailable?: boolean;
  onMinimize: () => void;
  onBrowserStateChange?: (state: BrowserSessionState) => void;
  onRequestBrowserReveal?: () => void;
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
  filterExistingFiles?: (paths: string[]) => Promise<string[]>;
  onArtifactMissing?: (path: string) => void;
  loadBackgroundTaskLog?: (
    taskId: string,
  ) => Promise<BackgroundTaskLogReadResult | null>;
  onStopBackgroundTask?: (taskId: string) => Promise<void> | void;
  onSendBackgroundTaskInput?: (
    taskId: string,
    input: string,
    options?: { appendNewline?: boolean; signal?: "SIGINT" | "EOF" },
  ) => Promise<void> | void;
  onRevealBackgroundTaskLog?: (taskId: string) => void;
  onSubscribeBackgroundTaskLog?: (taskId: string) => void;
  onUnsubscribeBackgroundTaskLog?: (taskId?: string) => void;
  listSubagents?: (sessionId: string) => Promise<SubagentRunSummary[]>;
  getSubagentTranscript?: (
    sessionId: string,
    subagentId: string,
  ) => Promise<SubagentTranscript | null>;
  onStopSubagent?: (subagentId: string) => Promise<void> | void;
  onSubagentsChange?: (runs: SubagentRunSummary[]) => void;
};

const CATEGORY_TABS: ReadonlyArray<{ id: ThirdPaneTabId; label: () => string }> = [
  { id: "overview", label: () => t("Overview") },
  { id: "background", label: () => t("Tasks") },
  { id: "subagents", label: () => t("Subagents") },
  { id: "changes", label: () => t("Changes") },
  { id: "files", label: () => t("Files") },
  { id: "browser", label: () => t("Browser") },
];

type UnifiedFileEntry =
  | {
      kind: "code" | "markdown";
      path: string;
      name: string;
      relativePath: string;
      dir: string;
      item: ArtifactFileItem;
    }
  | {
      kind: "image";
      path: string;
      name: string;
      relativePath: string;
      dir: string;
      item: ArtifactImageItem;
    };

function fileParentDir(relPath: string): string {
  const idx = relPath.lastIndexOf("/");
  return idx >= 0 ? relPath.slice(0, idx + 1) : "";
}

function isMissingFileMessage(message: string | undefined): boolean {
  if (!message) return false;
  return /\bENOENT\b|no such file|not found|does not exist/i.test(message);
}

function getUnifiedFiles(snap: SessionArtifactsSnapshot | null): UnifiedFileEntry[] {
  if (!snap) return [];
  const entries: UnifiedFileEntry[] = [];
  for (const item of snap.codeFiles) {
    entries.push({
      kind: "code",
      path: item.path,
      name: item.name,
      relativePath: item.relativePath,
      dir: item.dir,
      item,
    });
  }
  for (const item of snap.markdownDocs) {
    entries.push({
      kind: "markdown",
      path: item.path,
      name: item.name,
      relativePath: item.relativePath,
      dir: item.dir,
      item,
    });
  }
  for (const item of snap.images) {
    entries.push({
      kind: "image",
      path: item.path,
      name: item.name,
      relativePath: item.relativePath,
      dir: fileParentDir(item.relativePath),
      item,
    });
  }
  return entries;
}

const MAX_BG_LOG_LINES = 2_000;
const MAX_BG_COPY_BUFFER_CHARS = 512 * 1024;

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

export type PluginPaneOpenRequest = {
  dir: string;
  entrypoint: PluginUiEntrypoint;
  pluginDisplayName: string;
  toolArgs?: Record<string, unknown>;
};

type DynamicPluginTabEntry = {
  key: string;
  pluginDir: string;
  entrypointId: string;
  title: string;
  pluginDisplayName: string;
  serverId?: string;
  resourceUri?: string;
  toolName?: string;
  button: HTMLButtonElement;
  labelEl: HTMLSpanElement;
  pane: HTMLDivElement;
  frame: McpAppFrameHandle | null;
  latestToolInput?: Record<string, unknown>;
  latestToolResult?: unknown;
};

export class ThirdPaneView {
  readonly root: HTMLDivElement;
  private readonly topTabs: HTMLDivElement;
  private readonly bodyEl: HTMLDivElement;
  private readonly tabButtons = new Map<ThirdPaneTabId, HTMLButtonElement>();
  private readonly pluginTabs = new Map<string, DynamicPluginTabEntry>();
  private readonly dismissedPluginTabKeys = new Set<string>();
  private activePluginTabKey: string | null = null;
  private readonly bgTabDotEl: HTMLSpanElement;
  private readonly bgCountEl: HTMLSpanElement;
  private readonly saTabDotEl: HTMLSpanElement;
  private readonly saCountEl: HTMLSpanElement;
  private readonly changesCountEl: HTMLSpanElement;
  private readonly filesCountEl: HTMLSpanElement;
  private readonly views = new Map<ThirdPaneTabId, HTMLDivElement>();
  private readonly resizeObserver: ResizeObserver | null = null;
  private readonly tooltip: HTMLDivElement;

  // Overview
  private readonly overviewScroll: HTMLDivElement;
  private readonly overviewFadeDispose: () => void;
  private readonly collapsedSections = new Set<string>();
  private lastOverviewSig: string | null = null;

  // Changes (top vertical list + diff preview below)
  private readonly changesListEl: HTMLDivElement;
  private readonly changesListFadeDispose: () => void;
  private readonly changesHead: HTMLDivElement;
  private readonly changesHeadTitle: HTMLSpanElement;
  private readonly diffModeControl: DiffModeSegmentedControl;
  private readonly revertBtn: HTMLButtonElement;
  private readonly diffSurface: HTMLDivElement;
  private diffMode: DiffLayoutMode = "unified";
  private selectedChangeId: string | null = null;
  private diffLoadSeq = 0;
  private revertingChangeId: string | null = null;
  private lastDiffRenderSig: string | null = null;
  private readonly diffCache = new Map<string, TurnCheckpointDiffResult | null>();

  // Merged Files (code + markdown + images)
  private readonly filesListEl: HTMLDivElement;
  private readonly filesListFadeDispose: () => void;
  private readonly filePreviewHost: HTMLDivElement;
  private readonly fileSurface: HTMLDivElement;
  private readonly mdScroll: HTMLDivElement;
  private readonly imgStageHost: HTMLDivElement;
  private readonly zoomOutBtn: HTMLButtonElement;
  private readonly zoomLabel: HTMLSpanElement;
  private readonly zoomInBtn: HTMLButtonElement;
  private readonly imgHeadMeta: HTMLSpanElement;
  private selectedFilePath: string | null = null;
  private fileLoadSeq = 0;
  private mdLoadSeq = 0;
  private imgZoom = 100;
  private lastFileRenderSig: string | null = null;
  private lastMdRenderSig: string | null = null;
  private lastImageRenderSig: string | null = null;

  // Browser (unified Web tabs + Demos)
  private readonly browserPane: BrowserPaneView;
  private readonly browserTabDotEl: HTMLSpanElement;
  private readonly browserCountEl: HTMLSpanElement;
  private readonly browserAvailable: boolean;
  private browserState: BrowserSessionState | null = null;
  private selectedDemoId: string | null = null;

  // References (rendered inside Overview only)
  private highlightedRefUrl: string | null = null;

  // Background tasks
  private readonly bgListEl: HTMLDivElement;
  private readonly bgListFadeDispose: () => void;
  private readonly bgOutputHead: HTMLDivElement;
  private readonly bgOutputTitle: HTMLSpanElement;
  private readonly bgUrlBtn: HTMLButtonElement;
  private readonly bgUrlLabel: HTMLSpanElement;
  private readonly bgStopBtn: HTMLButtonElement;
  private readonly bgSurface: HTMLDivElement;
  private readonly bgLogEl: HTMLDivElement;
  private readonly bgStdinBar: HTMLDivElement;
  private readonly bgStdinInput: HTMLInputElement;
  private readonly bgSigintBtn: HTMLButtonElement;
  private readonly bgFooterBar: HTMLDivElement;
  private readonly bgFooterMeta: HTMLSpanElement;
  private readonly bgCopyBtn: HTMLButtonElement;
  private readonly bgRevealLogBtn: HTMLButtonElement;
  private bgTasks: BackgroundTaskSummary[] = [];
  private selectedBgTaskId: string | null = null;
  private subscribedBgTaskId: string | null = null;
  private loadedBgLogTaskId: string | null = null;
  private bgLogLoadSeq = 0;
  private bgFollowTail = true;
  private bgCopyBuffer = "";
  private bgCopyFeedbackTimer: ReturnType<typeof setTimeout> | null = null;
  private bgTickTimer: ReturnType<typeof setInterval> | null = null;
  private bgTasksLoaded = false;
  private stoppingBgTaskIds = new Set<string>();
  private readonly subagentsPane: SubagentsPaneView;
  private saRuns: SubagentRunSummary[] = [];
  private saRunsLoaded = false;
  private isPaneVisible = true;
  private sessionEpoch = 0;

  private snapshot: SessionArtifactsSnapshot | null = null;
  private activeTab: ThirdPaneTabId = "overview";
  private readonly contentRegion: DirtyRegion<SessionArtifactsSnapshot>;
  private destroyed = false;

  constructor(private callbacks: ThirdPaneViewCallbacks) {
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

    this.bgTabDotEl = document.createElement("span");
    this.bgTabDotEl.className = "tp-tab-bg-dot";
    this.bgTabDotEl.setAttribute("aria-hidden", "true");
    this.bgTabDotEl.hidden = true;

    this.bgCountEl = document.createElement("span");
    this.bgCountEl.className = "tp-tab-count";
    this.bgCountEl.hidden = true;

    this.saTabDotEl = document.createElement("span");
    this.saTabDotEl.className = "tp-tab-bg-dot";
    this.saTabDotEl.setAttribute("aria-hidden", "true");
    this.saTabDotEl.hidden = true;

    this.saCountEl = document.createElement("span");
    this.saCountEl.className = "tp-tab-count";
    this.saCountEl.hidden = true;

    this.changesCountEl = document.createElement("span");
    this.changesCountEl.className = "tp-tab-count";
    this.changesCountEl.hidden = true;

    this.filesCountEl = document.createElement("span");
    this.filesCountEl.className = "tp-tab-count";
    this.filesCountEl.hidden = true;

    this.browserTabDotEl = document.createElement("span");
    this.browserTabDotEl.className = "tp-tab-bg-dot";
    this.browserTabDotEl.setAttribute("aria-hidden", "true");
    this.browserTabDotEl.hidden = true;

    this.browserCountEl = document.createElement("span");
    this.browserCountEl.className = "tp-tab-count";
    this.browserCountEl.hidden = true;

    this.browserAvailable =
      callbacks.browserAvailable ??
      Boolean(typeof window !== "undefined" && window.jellybot?.browser);

    for (const spec of CATEGORY_TABS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tp-tab";
      btn.setAttribute("role", "tab");
      btn.dataset.tpTab = spec.id;
      btn.setAttribute("aria-selected", spec.id === this.activeTab ? "true" : "false");
      btn.hidden = spec.id !== "overview" && !(spec.id === "browser" && this.browserAvailable);
      btn.textContent = spec.label();
      if (spec.id === "background") btn.append(this.bgTabDotEl, this.bgCountEl);
      if (spec.id === "subagents") btn.append(this.saTabDotEl, this.saCountEl);
      if (spec.id === "changes") btn.append(this.changesCountEl);
      if (spec.id === "files") btn.append(this.filesCountEl);
      if (spec.id === "browser") btn.append(this.browserTabDotEl, this.browserCountEl);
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
    this.bodyEl = body;

    // 1. Overview view
    const overviewView = this.createViewPane("overview");
    this.overviewScroll = document.createElement("div");
    this.overviewScroll.className = "tp-overview-scroll scroll-fade";
    this.overviewFadeDispose = bindScrollFade(this.overviewScroll);
    overviewView.append(this.overviewScroll);

    // 1b. Background tasks view (vertical list on top + output window below)
    const backgroundView = this.createViewPane("background");
    this.bgListEl = document.createElement("div");
    this.bgListEl.className = "tp-top-list tp-bg-list scroll-fade";
    this.bgListEl.setAttribute("role", "listbox");
    this.bgListEl.setAttribute("aria-label", t("Background tasks"));
    this.bgListFadeDispose = bindScrollFade(this.bgListEl);

    this.bgOutputHead = document.createElement("div");
    this.bgOutputHead.className = "tp-bg-output-head";
    this.bgOutputTitle = document.createElement("span");
    this.bgOutputTitle.className = "tp-bg-output-title";

    const bgActions = document.createElement("div");
    bgActions.className = "tp-item-actions";

    this.bgUrlBtn = document.createElement("button");
    this.bgUrlBtn.type = "button";
    this.bgUrlBtn.className = "tp-action-btn";
    this.bgUrlBtn.hidden = true;
    this.bgUrlLabel = document.createElement("span");
    this.bgUrlBtn.append(outlineIcon(ExternalLink, 12), this.bgUrlLabel);
    this.bgUrlBtn.addEventListener("click", () => {
      const task = this.selectedBgTask();
      const url = task?.detectedUrls[0];
      if (url) this.callbacks.onOpenUrl(url);
    });

    this.bgStopBtn = document.createElement("button");
    this.bgStopBtn.type = "button";
    this.bgStopBtn.className = "tp-action-btn is-stop";
    this.bgStopBtn.hidden = true;
    const stopLabel = document.createElement("span");
    stopLabel.textContent = t("Stop");
    this.bgStopBtn.append(outlineIcon(CircleStop, 13), stopLabel);
    this.bgStopBtn.addEventListener("click", () => {
      void this.handleStopSelectedBgTask();
    });

    bgActions.append(this.bgUrlBtn, this.bgStopBtn);
    this.bgOutputHead.append(this.bgOutputTitle, bgActions);

    this.bgSurface = document.createElement("div");
    this.bgSurface.className = "tp-bg-surface";

    this.bgLogEl = document.createElement("div");
    this.bgLogEl.className = "tp-bg-log";
    this.bgLogEl.setAttribute("role", "log");
    this.bgLogEl.setAttribute("aria-live", "polite");
    this.bgLogEl.addEventListener(
      "scroll",
      () => {
        const distFromBottom =
          this.bgLogEl.scrollHeight -
          (this.bgLogEl.scrollTop + this.bgLogEl.clientHeight);
        this.bgFollowTail = distFromBottom <= 24;
      },
      { passive: true },
    );

    this.bgStdinBar = document.createElement("div");
    this.bgStdinBar.className = "tp-bg-stdin";
    this.bgStdinBar.hidden = true;
    const stdinChevron = document.createElement("span");
    stdinChevron.className = "tp-bg-stdin-chevron";
    stdinChevron.setAttribute("aria-hidden", "true");
    stdinChevron.textContent = ">";
    this.bgStdinInput = document.createElement("input");
    this.bgStdinInput.type = "text";
    this.bgStdinInput.className = "tp-bg-stdin-input";
    this.bgStdinInput.placeholder = t("Send input, press Enter…");
    this.bgStdinInput.setAttribute("aria-label", t("Send input to background task"));
    this.bgStdinInput.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      const task = this.selectedBgTask();
      if (!task || task.status !== "running") return;
      const value = this.bgStdinInput.value;
      this.bgStdinInput.value = "";
      void this.callbacks.onSendBackgroundTaskInput?.(task.id, value, {
        appendNewline: true,
      });
    });

    this.bgSigintBtn = document.createElement("button");
    this.bgSigintBtn.type = "button";
    this.bgSigintBtn.className = "tp-bg-sigint";
    this.bgSigintBtn.append(outlineIcon(LogOut, 13));
    this.bgSigintBtn.setAttribute("aria-label", t("Send SIGINT (^C)"));
    this.bgSigintBtn.dataset.tipLabel = t("Send SIGINT (^C)");
    this.bgSigintBtn.addEventListener("click", () => {
      const task = this.selectedBgTask();
      if (!task || task.status !== "running") return;
      void this.callbacks.onSendBackgroundTaskInput?.(task.id, "", {
        signal: "SIGINT",
      });
    });
    this.bgStdinBar.append(stdinChevron, this.bgStdinInput, this.bgSigintBtn);

    this.bgFooterBar = document.createElement("div");
    this.bgFooterBar.className = "tp-bg-footer";
    this.bgFooterBar.hidden = true;
    this.bgFooterMeta = document.createElement("span");
    this.bgFooterMeta.className = "tp-bg-footer-meta";
    const bgFooterActions = document.createElement("div");
    bgFooterActions.className = "tp-bg-footer-actions";

    this.bgCopyBtn = document.createElement("button");
    this.bgCopyBtn.type = "button";
    this.bgCopyBtn.className = "tp-icon-btn";
    this.bgCopyBtn.setAttribute("aria-label", t("Copy logs"));
    this.bgCopyBtn.dataset.tipLabel = t("Copy logs");
    this.bgCopyBtn.append(outlineIcon(Copy, 13));
    this.bgCopyBtn.addEventListener("click", () => {
      void this.handleCopySelectedBgLogs();
    });

    this.bgRevealLogBtn = document.createElement("button");
    this.bgRevealLogBtn.type = "button";
    this.bgRevealLogBtn.className = "tp-icon-btn";
    this.bgRevealLogBtn.setAttribute("aria-label", t("Show log file"));
    this.bgRevealLogBtn.dataset.tipLabel = t("Show log file");
    this.bgRevealLogBtn.append(outlineIcon(FolderOpen, 13));
    this.bgRevealLogBtn.addEventListener("click", () => {
      const task = this.selectedBgTask();
      if (task) this.callbacks.onRevealBackgroundTaskLog?.(task.id);
    });

    bgFooterActions.append(this.bgCopyBtn, this.bgRevealLogBtn);
    this.bgFooterBar.append(this.bgFooterMeta, bgFooterActions);

    this.bgSurface.append(
      this.bgOutputHead,
      this.bgLogEl,
      this.bgStdinBar,
      this.bgFooterBar,
    );
    backgroundView.append(this.bgListEl, this.bgSurface);

    // 1c. Subagents view (vertical list + hairline head bar + transcript)
    const subagentsView = this.createViewPane("subagents");
    this.subagentsPane = new SubagentsPaneView({
      ...(callbacks.sessionId ? { sessionId: callbacks.sessionId } : {}),
      ...(callbacks.listSubagents ? { listSubagents: callbacks.listSubagents } : {}),
      ...(callbacks.getSubagentTranscript
        ? { getSubagentTranscript: callbacks.getSubagentTranscript }
        : {}),
      ...(callbacks.onStopSubagent ? { onStopSubagent: callbacks.onStopSubagent } : {}),
      onRunsChange: (runs) => {
        if (this.destroyed) return;
        this.saRuns = runs;
        this.saRunsLoaded = true;
        const tabVisibility = this.syncTabButtonsVisibility();
        if (
          !this.activePluginTabKey &&
          this.isTabDataReady(this.activeTab) &&
          !tabVisibility[this.activeTab]
        ) {
          this.setPendingTab("overview");
        }
        if (this.isPaneVisible && this.activeTab === "overview") {
          this.renderOverview();
        }
        this.syncBgElapsedTimer();
        this.callbacks.onSubagentsChange?.(runs);
      },
      onOpenFile: (path) => this.openFile(path),
      onRevealFile: callbacks.onRevealFile,
      onSaveFile: callbacks.onSaveFile,
    });
    subagentsView.append(this.subagentsPane.root);

    // 2. Changes view (vertical list on top + diff preview below)
    const changesView = this.createViewPane("changes");
    this.changesListEl = document.createElement("div");
    this.changesListEl.className = "tp-top-list tp-changes-list scroll-fade";
    this.changesListEl.setAttribute("role", "listbox");
    this.changesListEl.setAttribute("aria-label", t("Changed files"));
    this.changesListFadeDispose = bindScrollFade(this.changesListEl);

    this.changesHead = document.createElement("div");
    this.changesHead.className = "tp-changes-head";
    this.changesHeadTitle = document.createElement("span");
    this.changesHeadTitle.className = "tp-changes-head-title";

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
    this.changesHead.append(this.changesHeadTitle, changesActions);

    this.diffSurface = document.createElement("div");
    this.diffSurface.className = "tp-code-surface";
    changesView.append(this.changesListEl, this.changesHead, this.diffSurface);

    // 3. Merged Files view (code + markdown + images: capped vertical list + preview below)
    const filesView = this.createViewPane("files");
    this.filesListEl = document.createElement("div");
    this.filesListEl.className = "tp-top-list tp-files-list scroll-fade";
    this.filesListEl.setAttribute("role", "listbox");
    this.filesListEl.setAttribute("aria-label", t("Files"));
    this.filesListFadeDispose = bindScrollFade(this.filesListEl);

    this.filePreviewHost = document.createElement("div");
    this.filePreviewHost.className = "tp-files-preview";

    this.fileSurface = document.createElement("div");
    this.fileSurface.className = "tp-code-surface";

    this.mdScroll = document.createElement("div");
    this.mdScroll.className = "tp-md-scroll";
    this.mdScroll.hidden = true;

    this.imgStageHost = document.createElement("div");
    this.imgStageHost.className = "tp-img-stage";
    this.imgStageHost.hidden = true;

    this.imgHeadMeta = document.createElement("span");
    this.imgHeadMeta.className = "tp-img-head-meta";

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
    this.filePreviewHost.append(this.fileSurface, this.mdScroll, this.imgStageHost);
    filesView.append(this.filesListEl, this.filePreviewHost);

    // 6. Unified Browser view (Web tabs + Demos)
    const browserView = this.createViewPane("browser");
    this.browserPane = new BrowserPaneView({
      ...(callbacks.sessionId ? { sessionId: callbacks.sessionId } : {}),
      getDemoState: callbacks.getDemoState,
      ...(callbacks.getDemoAnnotationStore
        ? { getDemoAnnotationStore: callbacks.getDemoAnnotationStore }
        : {}),
      onSubmitDemoParams: (toolCallId, values, note) =>
        callbacks.onSubmitDemoParams(toolCallId, values, note),
      onOpenUrl: callbacks.onOpenUrl,
      onBrowserStateChange: (state) => {
        this.browserState = state;
        this.syncTabButtonsVisibility();
        if (this.isPaneVisible && this.activeTab === "overview") {
          this.renderOverview();
        }
        this.callbacks.onBrowserStateChange?.(state);
      },
      onRequestReveal: () => {
        this.callbacks.onRequestBrowserReveal?.();
      },
    });
    browserView.append(this.browserPane.root);

    body.append(
      overviewView,
      backgroundView,
      subagentsView,
      changesView,
      filesView,
      browserView,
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

  private syncAllStrips(): void {
    syncHorizontalFade(this.topTabs);
    syncScrollFade(this.bgListEl);
    this.subagentsPane.syncScroll();
    syncScrollFade(this.changesListEl);
    syncScrollFade(this.filesListEl);
  }

  getActiveTab(): ThirdPaneTabId {
    return this.activeTab;
  }

  syncTheme(theme: ThirdPaneIconTheme): void {
    syncGlassHoverIconsTheme(this.root, theme);
    this.browserPane.syncTheme();
  }

  private runningBgCount(): number {
    let count = 0;
    for (const task of this.bgTasks) {
      if (task.status === "running") count += 1;
    }
    return count;
  }

  private runningSubagentCount(): number {
    let count = 0;
    for (const run of this.saRuns) {
      if (isSubagentLive(run.status)) count += 1;
    }
    return count;
  }

  private selectedBgTask(): BackgroundTaskSummary | null {
    if (!this.selectedBgTaskId) return this.bgTasks[0] ?? null;
    return (
      this.bgTasks.find((tItem) => tItem.id === this.selectedBgTaskId) ??
      this.bgTasks[0] ??
      null
    );
  }

  private isTabDataReady(tab: ThirdPaneTabId): boolean {
    switch (tab) {
      case "overview":
      case "browser":
        return true;
      case "background":
        return this.bgTasksLoaded;
      case "subagents":
        return this.saRunsLoaded;
      case "changes":
      case "files":
        return this.snapshot !== null;
    }
  }

  private syncTabButtonsVisibility(): Record<ThirdPaneTabId, boolean> {
    const snap = this.snapshot;
    const bgRunning = this.runningBgCount();
    const bgTotal = this.bgTasks.length;
    this.bgTabDotEl.hidden = bgRunning === 0;
    this.bgCountEl.textContent = String(bgRunning > 0 ? bgRunning : bgTotal);
    this.bgCountEl.hidden = bgTotal === 0;

    const saRunning = this.runningSubagentCount();
    const saTotal = this.saRuns.length;
    this.saTabDotEl.hidden = saRunning === 0;
    this.saCountEl.textContent = String(saRunning > 0 ? saRunning : saTotal);
    this.saCountEl.hidden = saTotal === 0;

    const fileTotal =
      (snap?.codeFiles.length ?? 0) +
      (snap?.markdownDocs.length ?? 0) +
      (snap?.images.length ?? 0);
    this.filesCountEl.textContent = String(fileTotal);
    this.filesCountEl.hidden = fileTotal === 0;

    const webTabsCount = this.browserState?.tabs.length ?? 0;
    const demoCount = snap?.demos.length ?? 0;
    const browserTotal = webTabsCount + demoCount;
    const browserLive =
      this.browserState?.control.mode === "agent" ||
      this.browserState?.control.mode === "handoff";
    this.browserTabDotEl.hidden = !browserLive;
    this.browserCountEl.textContent = String(browserTotal);
    this.browserCountEl.hidden = browserTotal === 0;

    const tabVisibility: Record<ThirdPaneTabId, boolean> = {
      overview: true,
      background: bgTotal > 0,
      subagents: saTotal > 0,
      changes: (snap?.changes.length ?? 0) > 0,
      files: fileTotal > 0,
      browser: this.browserAvailable || browserTotal > 0,
    };
    for (const [id, btn] of this.tabButtons) {
      const keepPendingActive =
        !this.activePluginTabKey && id === this.activeTab && !this.isTabDataReady(id);
      btn.hidden = !tabVisibility[id] && !keepPendingActive;
    }
    syncHorizontalFade(this.topTabs);
    return tabVisibility;
  }

  switchSession(callbacks: ThirdPaneViewCallbacks): void {
    if (this.destroyed) return;
    this.sessionEpoch += 1;
    this.hideTooltip();

    if (this.subscribedBgTaskId) {
      const prev = this.subscribedBgTaskId;
      this.subscribedBgTaskId = null;
      this.callbacks.onUnsubscribeBackgroundTaskLog?.(prev);
    }

    this.callbacks = callbacks;

    this.resetBackgroundSection();
    this.resetChangesSection();
    this.resetFilesSection();
    this.resetOverviewSection();

    // Reset subagents state
    this.saRuns = [];
    this.saRunsLoaded = false;
    this.subagentsPane.switchSession(callbacks.sessionId ?? "", {
      ...(callbacks.listSubagents ? { listSubagents: callbacks.listSubagents } : {}),
      ...(callbacks.getSubagentTranscript
        ? { getSubagentTranscript: callbacks.getSubagentTranscript }
        : {}),
      ...(callbacks.onStopSubagent ? { onStopSubagent: callbacks.onStopSubagent } : {}),
      onOpenFile: (path) => this.openFile(path),
      onRevealFile: callbacks.onRevealFile,
      onSaveFile: callbacks.onSaveFile,
    });

    // Reset browser state (notifies dock via onBrowserStateChange)
    this.browserState = null;
    this.selectedDemoId = null;
    this.browserPane.switchSession(callbacks.sessionId ?? null, {
      getDemoState: callbacks.getDemoState,
      ...(callbacks.getDemoAnnotationStore
        ? { getDemoAnnotationStore: callbacks.getDemoAnnotationStore }
        : {}),
      onSubmitDemoParams: (toolCallId, values, note) =>
        this.callbacks.onSubmitDemoParams(toolCallId, values, note),
      onOpenUrl: callbacks.onOpenUrl,
    });

    this.syncTabButtonsVisibility();
    if (this.isPaneVisible && !this.activePluginTabKey) {
      this.renderActiveTabContent();
    }
    this.syncBgLogSubscription();
    this.syncBgElapsedTimer();
    this.syncSubagentsVisibility();
    this.syncBrowserVisibility();
  }

  /** Resets the Background tab region (task list, log output, stdin, toolbar) for a new session. */
  private resetBackgroundSection(): void {
    this.stopBgElapsedTimer();
    if (this.bgCopyFeedbackTimer !== null) {
      clearTimeout(this.bgCopyFeedbackTimer);
      this.bgCopyFeedbackTimer = null;
      this.bgCopyBtn.replaceChildren(outlineIcon(Copy, 13));
    }
    this.bgLogLoadSeq += 1;
    this.bgTasks = [];
    this.bgTasksLoaded = false;
    this.selectedBgTaskId = null;
    this.loadedBgLogTaskId = null;
    this.bgFollowTail = true;
    this.bgCopyBuffer = "";
    this.bgStdinInput.value = "";
    this.stoppingBgTaskIds.clear();
    this.bgListEl.hidden = true;
    this.bgListEl.replaceChildren();
    this.bgOutputHead.hidden = true;
    this.bgUrlBtn.hidden = true;
    this.bgStopBtn.hidden = true;
    this.bgStdinBar.hidden = true;
    this.bgFooterBar.hidden = true;
    this.bgLogEl.replaceChildren();
  }

  /** Resets the Changes tab region (change list and diff surface) for a new session. */
  private resetChangesSection(): void {
    this.diffLoadSeq += 1;
    this.selectedChangeId = null;
    this.revertingChangeId = null;
    this.lastDiffRenderSig = null;
    this.diffCache.clear();
    this.changesCountEl.textContent = "0";
    this.changesCountEl.hidden = true;
    this.changesListEl.hidden = true;
    this.changesHead.hidden = true;
    this.syncChangeList([], null);
    this.renderEmptyDiffSurface();
  }

  /** Resets the Files tab region (file list and code/markdown/image surfaces) for a new session. */
  private resetFilesSection(): void {
    this.fileLoadSeq += 1;
    this.mdLoadSeq += 1;
    this.selectedFilePath = null;
    this.imgZoom = 100;
    this.lastFileRenderSig = null;
    this.lastMdRenderSig = null;
    this.lastImageRenderSig = null;
    this.filesCountEl.textContent = "0";
    this.filesCountEl.hidden = true;
    this.filesListEl.hidden = true;
    this.filesListEl.replaceChildren();
    this.fileSurface.replaceChildren();
    this.mdScroll.replaceChildren();
    this.imgStageHost.replaceChildren();
    this.fileSurface.hidden = false;
    this.mdScroll.hidden = true;
    this.imgStageHost.hidden = true;
  }

  /** Resets the Overview tab region and cached snapshot for a new session. */
  private resetOverviewSection(): void {
    this.highlightedRefUrl = null;
    this.lastOverviewSig = null;
    this.overviewScroll.replaceChildren();
    this.snapshot = null;
    this.contentRegion.reset();
  }

  setBackgroundTasks(tasks: readonly BackgroundTaskSummary[]): void {
    if (this.destroyed) return;
    this.bgTasks = sortBackgroundTasksForDisplay(tasks);
    this.bgTasksLoaded = true;
    if (
      !this.selectedBgTaskId ||
      !this.bgTasks.some((tItem) => tItem.id === this.selectedBgTaskId)
    ) {
      this.selectedBgTaskId = this.bgTasks[0]?.id ?? null;
    }
    for (const id of [...this.stoppingBgTaskIds]) {
      const task = this.bgTasks.find((tItem) => tItem.id === id);
      if (!task || task.status !== "running") {
        this.stoppingBgTaskIds.delete(id);
      }
    }

    const tabVisibility = this.syncTabButtonsVisibility();
    if (
      !this.activePluginTabKey &&
      this.isTabDataReady(this.activeTab) &&
      !tabVisibility[this.activeTab]
    ) {
      this.setPendingTab("overview");
    }
    if (this.isPaneVisible && !this.activePluginTabKey) {
      if (this.activeTab === "background") {
        this.renderBackgroundTasks();
      } else if (this.activeTab === "overview") {
        this.renderOverview();
      }
    }
    this.syncBgLogSubscription();
    this.syncBgElapsedTimer();
    this.browserPane.setBackgroundTasks(this.bgTasks);
  }

  appendBackgroundTaskLogChunk(chunk: BackgroundTaskLogChunkEvent): void {
    if (this.destroyed || !this.isPaneVisible) return;
    if (this.activeTab !== "background") return;
    if (chunk.taskId !== this.selectedBgTaskId) return;
    if (this.loadedBgLogTaskId !== chunk.taskId) return;

    const shouldScroll = this.bgFollowTail;
    this.appendBgChunkToDom(chunk.stream, chunk.text, chunk.replace === true);
    if (shouldScroll) {
      this.bgLogEl.scrollTop = this.bgLogEl.scrollHeight;
    }
  }

  setSnapshot(snapshot: SessionArtifactsSnapshot): void {
    this.snapshot = snapshot;
    const activeChanges = snapshot.changeTotals.activeCount;
    this.changesCountEl.textContent = String(activeChanges);
    this.changesCountEl.hidden = activeChanges === 0;

    const tabVisibility = this.syncTabButtonsVisibility();

    this.reconcileSelections(snapshot);
    this.browserPane.setDemos(snapshot.demos, this.selectedDemoId);
    if (
      !this.activePluginTabKey &&
      this.isTabDataReady(this.activeTab) &&
      !tabVisibility[this.activeTab]
    ) {
      this.setPendingTab("overview");
    }
    this.contentRegion.invalidate(snapshot, { force: true });
  }

  setSubagents(runs: readonly SubagentRunSummary[]): void {
    if (this.destroyed) return;
    this.subagentsPane.setRuns(runs);
    this.saRuns = [...this.subagentsPane.getRuns()];
    this.saRunsLoaded = true;
    const tabVisibility = this.syncTabButtonsVisibility();
    if (
      !this.activePluginTabKey &&
      this.isTabDataReady(this.activeTab) &&
      !tabVisibility[this.activeTab]
    ) {
      this.setPendingTab("overview");
    }
    if (this.isPaneVisible && !this.activePluginTabKey && this.activeTab === "overview") {
      this.renderOverview();
    }
    this.syncBgElapsedTimer();
  }

  handleSubagentStreamEvent(event: StreamEvent): void {
    if (this.destroyed) return;
    this.subagentsPane.handleStreamEvent(event);
  }

  private syncSubagentsVisibility(): void {
    this.subagentsPane.setVisible(
      !this.destroyed &&
        this.isPaneVisible &&
        this.activePluginTabKey === null &&
        this.activeTab === "subagents",
    );
  }

  private syncBrowserVisibility(): void {
    this.browserPane.setVisible(
      !this.destroyed &&
        this.isPaneVisible &&
        this.activePluginTabKey === null &&
        this.activeTab === "browser",
    );
    this.syncPluginFramesVisibility();
  }

  private syncPluginFramesVisibility(): void {
    for (const [key, entry] of this.pluginTabs) {
      const visible =
        !this.destroyed &&
        this.isPaneVisible &&
        this.activePluginTabKey === key;
      entry.frame?.setVisible(visible);
    }
  }

  setVisible(visible: boolean): boolean {
    this.isPaneVisible = visible;
    const flushed = this.contentRegion.setVisible(visible);
    if (visible && !flushed && this.activeTab === "background") {
      this.renderBackgroundTasks();
    } else if (visible && !flushed && this.activeTab === "browser") {
      this.browserPane.render();
    } else if (visible && !flushed && this.activeTab === "overview" && !this.snapshot) {
      this.renderOverview();
    }
    this.syncBgLogSubscription();
    this.syncBgElapsedTimer();
    this.syncSubagentsVisibility();
    this.syncBrowserVisibility();
    return flushed;
  }

  /** Pre-select a tab before flushing a newly-expanded snapshot to avoid rendering the previous tab first. */
  setPendingTab(tab: ThirdPaneTabId): void {
    this.activeTab = tab;
    this.activePluginTabKey = null;
    this.hideTooltip();
    for (const [id, btn] of this.tabButtons) {
      btn.setAttribute("aria-selected", id === tab ? "true" : "false");
    }
    for (const [id, pane] of this.views) {
      pane.classList.toggle("is-active", id === tab);
    }
    for (const entry of this.pluginTabs.values()) {
      entry.button.setAttribute("aria-selected", "false");
      entry.pane.classList.remove("is-active");
    }
    this.syncBgLogSubscription();
    this.syncBgElapsedTimer();
    this.syncSubagentsVisibility();
    this.syncBrowserVisibility();
  }

  setPendingSelection(selection: {
    bgTaskId?: string;
    subagentRunId?: string;
    subagentToolCallId?: string;
    changeId?: string;
    filePath?: string;
    mdPath?: string;
    imagePath?: string;
    demoId?: string;
    refUrl?: string;
  }): void {
    if (selection.bgTaskId !== undefined) this.selectedBgTaskId = selection.bgTaskId;
    if (selection.subagentRunId !== undefined) {
      this.subagentsPane.openRun(selection.subagentRunId);
    } else if (selection.subagentToolCallId !== undefined) {
      this.subagentsPane.openByToolCallId(selection.subagentToolCallId);
    }
    if (selection.changeId !== undefined) this.selectedChangeId = selection.changeId;
    if (selection.filePath !== undefined) this.selectedFilePath = selection.filePath;
    if (selection.mdPath !== undefined) this.selectedFilePath = selection.mdPath;
    if (selection.imagePath !== undefined) {
      this.selectedFilePath = selection.imagePath;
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
    const unified = getUnifiedFiles(snap);
    if (
      !this.selectedFilePath ||
      !unified.some((entry) => entry.path === this.selectedFilePath)
    ) {
      this.selectedFilePath = unified[0]?.path ?? null;
      this.imgZoom = 100;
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
    this.activePluginTabKey = null;
    this.hideTooltip();
    for (const [id, btn] of this.tabButtons) {
      btn.setAttribute("aria-selected", id === tab ? "true" : "false");
    }
    for (const [id, pane] of this.views) {
      pane.classList.toggle("is-active", id === tab);
    }
    for (const entry of this.pluginTabs.values()) {
      entry.button.setAttribute("aria-selected", "false");
      entry.pane.classList.remove("is-active");
    }
    this.renderActiveTabContent();
    if (tab === "overview") syncScrollFade(this.overviewScroll);
    if (tab === "background") syncScrollFade(this.bgListEl);
    if (tab === "subagents") this.subagentsPane.syncScroll();
    if (tab === "changes") syncScrollFade(this.changesListEl);
    if (tab === "files") syncScrollFade(this.filesListEl);
    this.syncBgLogSubscription();
    this.syncBgElapsedTimer();
    this.syncSubagentsVisibility();
    this.syncBrowserVisibility();
  }

  private ensurePluginTab(req: PluginPaneOpenRequest): DynamicPluginTabEntry | null {
    const resourceUri = req.entrypoint.resourceUri;
    const serverId = req.entrypoint.serverId;
    if (!resourceUri || !serverId) return null;

    const key = `plugin:${req.dir}:${req.entrypoint.id}`;
    const existing = this.pluginTabs.get(key);
    const nextTitle = req.entrypoint.title || req.pluginDisplayName;
    if (existing) {
      existing.title = nextTitle;
      existing.pluginDisplayName = req.pluginDisplayName;
      existing.serverId = serverId;
      existing.resourceUri = resourceUri;
      if (req.entrypoint.toolName) existing.toolName = req.entrypoint.toolName;
      else delete existing.toolName;
      if (existing.labelEl.textContent !== nextTitle) {
        existing.labelEl.textContent = nextTitle;
        existing.labelEl.title = nextTitle;
      }
      return existing;
    }

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tp-tab tp-plugin-tab";
    btn.setAttribute("role", "tab");
    btn.dataset.tpPluginTab = key;
    btn.setAttribute("aria-selected", "false");

    const label = document.createElement("span");
    label.className = "tp-plugin-tab-label";
    label.textContent = nextTitle;
    label.title = nextTitle;

    const closeBtn = document.createElement("span");
    closeBtn.className = "tp-plugin-tab-close";
    closeBtn.setAttribute("role", "button");
    closeBtn.setAttribute("aria-label", t("Close tab"));
    closeBtn.append(outlineIcon(X, 11));
    closeBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      this.closePluginTab(key, { dismissed: true });
    });

    btn.append(label, closeBtn);
    btn.addEventListener("click", () => this.selectPluginTab(key));

    const pane = document.createElement("div");
    pane.className = "tp-view tp-plugin-view";
    pane.dataset.tpPluginView = key;
    pane.setAttribute("role", "tabpanel");

    const entry: DynamicPluginTabEntry = {
      key,
      pluginDir: req.dir,
      entrypointId: req.entrypoint.id,
      title: nextTitle,
      pluginDisplayName: req.pluginDisplayName,
      serverId,
      resourceUri,
      ...(req.entrypoint.toolName ? { toolName: req.entrypoint.toolName } : {}),
      button: btn,
      labelEl: label,
      pane,
      frame: null,
    };

    this.pluginTabs.set(key, entry);
    this.topTabs.append(btn);
    this.bodyEl.append(pane);
    return entry;
  }

  private ensurePluginTabMounted(
    entry: DynamicPluginTabEntry,
    toolArgs?: Record<string, unknown>,
  ): void {
    if (entry.frame) {
      if (toolArgs) {
        entry.latestToolInput = toolArgs;
        entry.frame.pushToolUpdate({ toolInput: toolArgs });
        if (entry.toolName && entry.serverId) {
          void this.invokePluginPaneEntrypointTool(entry, toolArgs);
        }
      }
      return;
    }
    if (!entry.resourceUri || !entry.serverId) return;

    const effectiveInput = toolArgs ?? entry.latestToolInput;
    const frame = createMcpAppFrame({
      mode: "pane",
      pluginDir: entry.pluginDir,
      pluginDisplayName: entry.pluginDisplayName,
      serverId: entry.serverId,
      resourceUri: entry.resourceUri,
      ...(entry.toolName ? { toolName: entry.toolName } : {}),
      ...(effectiveInput !== undefined ? { toolInput: effectiveInput } : {}),
      ...(entry.latestToolResult !== undefined ? { toolResult: entry.latestToolResult } : {}),
      registerCardCleanup: false,
    });
    entry.frame = frame;
    entry.pane.replaceChildren(frame.root);
    frame.setVisible(
      !this.destroyed &&
        this.isPaneVisible &&
        this.activePluginTabKey === entry.key,
    );

    if (entry.toolName && entry.serverId && (toolArgs !== undefined || entry.latestToolResult === undefined)) {
      void this.invokePluginPaneEntrypointTool(entry, toolArgs ?? {});
    }
  }

  openPluginPane(req: PluginPaneOpenRequest): void {
    if (this.destroyed) return;
    const key = `plugin:${req.dir}:${req.entrypoint.id}`;
    this.dismissedPluginTabKeys.delete(key);
    const entry = this.ensurePluginTab(req);
    if (!entry) return;
    this.ensurePluginTabMounted(entry, req.toolArgs);
    syncHorizontalFade(this.topTabs);
    this.selectPluginTab(key);
  }

  syncPluginTabs(
    requests: readonly PluginPaneOpenRequest[],
    allowedDirs?: ReadonlySet<string>,
  ): void {
    if (this.destroyed) return;
    const declaredKeys = new Set(
      requests.map((req) => `plugin:${req.dir}:${req.entrypoint.id}`),
    );
    for (const [key, entry] of [...this.pluginTabs.entries()]) {
      const disallowed = allowedDirs !== undefined && !allowedDirs.has(entry.pluginDir);
      if (disallowed || !declaredKeys.has(key)) {
        this.closePluginTab(key);
      }
    }
    for (const req of requests) {
      const key = `plugin:${req.dir}:${req.entrypoint.id}`;
      if (this.dismissedPluginTabKeys.has(key)) continue;
      this.ensurePluginTab(req);
    }
    syncHorizontalFade(this.topTabs);
  }

  resetDismissedPluginTabs(): void {
    this.dismissedPluginTabKeys.clear();
  }

  private async invokePluginPaneEntrypointTool(
    entry: DynamicPluginTabEntry,
    args: Record<string, unknown>,
  ): Promise<void> {
    if (!entry.toolName || !entry.serverId) return;
    const bridge = typeof window !== "undefined" ? window.jellybot : undefined;
    if (typeof bridge?.callPluginAppTool !== "function") return;
    try {
      const result = await bridge.callPluginAppTool({
        pluginDir: entry.pluginDir,
        serverId: entry.serverId,
        toolName: entry.toolName,
        arguments: args,
      });
      if (!this.destroyed && this.pluginTabs.has(entry.key)) {
        entry.latestToolInput = args;
        entry.latestToolResult = result;
        entry.frame?.pushToolUpdate({ toolInput: args, toolResult: result });
      }
    } catch {
      // Non-fatal: frame still renders UI directly.
    }
  }

  private selectPluginTab(key: string): void {
    const entry = this.pluginTabs.get(key);
    if (!entry) return;
    this.ensurePluginTabMounted(entry);
    this.activePluginTabKey = key;
    this.hideTooltip();
    for (const btn of this.tabButtons.values()) {
      btn.setAttribute("aria-selected", "false");
    }
    for (const pane of this.views.values()) {
      pane.classList.remove("is-active");
    }
    for (const [k, item] of this.pluginTabs) {
      const selected = k === key;
      item.button.setAttribute("aria-selected", selected ? "true" : "false");
      item.pane.classList.toggle("is-active", selected);
    }
    this.syncBgLogSubscription();
    this.syncBgElapsedTimer();
    this.syncSubagentsVisibility();
    this.syncBrowserVisibility();
    syncHorizontalFade(this.topTabs);
  }

  closePluginTab(key: string, options?: { dismissed?: boolean }): void {
    const entry = this.pluginTabs.get(key);
    if (!entry) return;
    if (options?.dismissed) {
      this.dismissedPluginTabKeys.add(key);
    }
    entry.frame?.dispose();
    entry.button.remove();
    entry.pane.remove();
    this.pluginTabs.delete(key);
    if (this.activePluginTabKey === key) {
      this.activePluginTabKey = null;
      this.selectTab("overview");
    }
    syncHorizontalFade(this.topTabs);
  }

  closePluginPanes(pluginDir: string): void {
    for (const [key, entry] of [...this.pluginTabs.entries()]) {
      if (entry.pluginDir === pluginDir) {
        this.closePluginTab(key);
      }
    }
  }

  prunePluginPanesByDirs(allowedDirs: ReadonlySet<string>): void {
    for (const [key, entry] of [...this.pluginTabs.entries()]) {
      if (!allowedDirs.has(entry.pluginDir)) {
        this.closePluginTab(key);
      }
    }
  }

  notifyPluginToolUpdate(update: {
    registryName: string;
    toolInput?: Record<string, unknown>;
    toolResult?: unknown;
  }): void {
    const parsed = parsePluginToolName(update.registryName);
    if (!parsed) return;
    for (const entry of this.pluginTabs.values()) {
      if (entry.pluginDir !== parsed.pluginDir) continue;
      if (entry.toolName && entry.toolName !== parsed.toolName) continue;
      if (update.toolInput !== undefined) entry.latestToolInput = update.toolInput;
      if (update.toolResult !== undefined) entry.latestToolResult = update.toolResult;
      entry.frame?.pushToolUpdate({
        ...(update.toolInput !== undefined ? { toolInput: update.toolInput } : {}),
        ...(update.toolResult !== undefined ? { toolResult: update.toolResult } : {}),
      });
    }
  }

  openBackgroundTask(taskId?: string): void {
    if (taskId) this.selectedBgTaskId = taskId;
    this.selectTab("background");
  }

  openSubagent(runId?: string): void {
    if (runId) this.subagentsPane.openRun(runId);
    this.selectTab("subagents");
  }

  openSubagentByToolCallId(toolCallId: string): void {
    this.subagentsPane.openByToolCallId(toolCallId);
    this.selectTab("subagents");
  }

  openChange(changeId: string): void {
    this.selectedChangeId = changeId;
    this.selectTab("changes");
  }

  openFile(path: string, _kind?: "code" | "markdown"): void {
    this.selectedFilePath = path;
    this.selectTab("files");
  }

  openImage(path: string): void {
    this.selectedFilePath = path;
    this.imgZoom = 100;
    this.selectTab("files");
  }

  openDemo(toolCallId: string): void {
    this.selectedDemoId = toolCallId;
    this.browserPane.openDemo(toolCallId);
    this.selectTab("browser");
  }

  openBrowserUrl(url: string): void {
    this.selectTab("browser");
    void this.browserPane.openWebUrl(url);
  }

  openReference(url: string): void {
    this.highlightedRefUrl = url;
    this.selectTab("overview");
  }

  private renderActiveTabContent(): void {
    switch (this.activeTab) {
      case "overview":
        this.renderOverview();
        break;
      case "background":
        this.renderBackgroundTasks();
        break;
      case "subagents":
        this.subagentsPane.syncScroll();
        break;
      case "changes":
        this.renderChanges();
        break;
      case "files":
        this.renderFiles();
        break;
      case "browser":
        this.browserPane.render();
        break;
    }
  }

  // ── 1b. Background Tasks (strictly 2 bars + pure terminal canvas + single bottom line) ──
  private syncBgLogSubscription(): void {
    const desired =
      this.isPaneVisible &&
      this.activeTab === "background" &&
      !this.destroyed
        ? this.selectedBgTaskId
        : null;
    if (desired === this.subscribedBgTaskId) return;
    const previous = this.subscribedBgTaskId;
    this.subscribedBgTaskId = desired;
    if (previous) {
      this.callbacks.onUnsubscribeBackgroundTaskLog?.(previous);
    }
    if (desired) {
      this.callbacks.onSubscribeBackgroundTaskLog?.(desired);
      if (this.loadedBgLogTaskId !== desired) {
        const task = this.selectedBgTask();
        if (task && task.id === desired) {
          void this.loadBgTaskLog(task);
        }
      }
    }
  }

  private syncBgElapsedTimer(): void {
    const shouldTick =
      !this.destroyed &&
      this.isPaneVisible &&
      (this.activeTab === "overview" ||
        this.activeTab === "background" ||
        this.activeTab === "subagents") &&
      (this.runningBgCount() > 0 || this.runningSubagentCount() > 0);
    if (shouldTick && this.bgTickTimer === null) {
      this.bgTickTimer = setInterval(() => {
        if (this.destroyed || !this.isPaneVisible) {
          this.stopBgElapsedTimer();
          return;
        }
        const container =
          this.activeTab === "overview"
            ? this.overviewScroll
            : this.activeTab === "background"
              ? this.bgListEl
              : this.activeTab === "subagents"
                ? this.subagentsPane.listEl
                : null;
        if (container) {
          for (const el of container.querySelectorAll<HTMLElement>(
            "[data-bg-elapsed-id]",
          )) {
            const taskId = el.dataset.bgElapsedId;
            const task = this.bgTasks.find((item) => item.id === taskId);
            if (task && task.status === "running") {
              el.textContent = formatBgTaskElapsed(task);
            }
          }
          for (const el of container.querySelectorAll<HTMLElement>(
            "[data-sa-elapsed-id]",
          )) {
            const runId = el.dataset.saElapsedId;
            const run = this.saRuns.find((item) => item.id === runId);
            if (run && isSubagentLive(run.status)) {
              el.textContent = formatSubagentMeta(run);
            }
          }
        }
      }, 1000);
    } else if (!shouldTick && this.bgTickTimer !== null) {
      this.stopBgElapsedTimer();
    }
  }

  private stopBgElapsedTimer(): void {
    if (this.bgTickTimer !== null) {
      clearInterval(this.bgTickTimer);
      this.bgTickTimer = null;
    }
  }

  private renderBackgroundTasks(): void {
    const tasks = this.bgTasks;
    const hasTasks = tasks.length > 0;
    this.bgListEl.hidden = !hasTasks;
    this.bgOutputHead.hidden = !hasTasks;

    if (!hasTasks) {
      this.selectedBgTaskId = null;
      this.loadedBgLogTaskId = null;
      this.bgUrlBtn.hidden = true;
      this.bgStopBtn.hidden = true;
      this.bgStdinBar.hidden = true;
      this.bgFooterBar.hidden = true;
      this.bgLogEl.replaceChildren(
        createEmptyState(
          t("No background tasks yet"),
          t("Long-running commands and local servers started in this conversation will appear here."),
        ),
      );
      return;
    }

    if (
      !this.selectedBgTaskId ||
      !tasks.some((item) => item.id === this.selectedBgTaskId)
    ) {
      this.selectedBgTaskId = tasks[0]!.id;
    }
    const selected = this.selectedBgTask()!;

    reconcileKeyedChildren(this.bgListEl, tasks, {
      key: (item) => item.id,
      signature: (item) =>
        `${item.label}|${item.status}|${item.exitCode ?? ""}|${item.endedAt ?? ""}|${item.command}|${item.id === selected.id ? "1" : "0"}`,
      create: (item) => {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "tp-bg-row";
        row.setAttribute("role", "option");
        row.dataset.bgTaskId = item.id;
        row.addEventListener("click", () => {
          const targetId = row.dataset.bgTaskId;
          if (!targetId || targetId === this.selectedBgTaskId) return;
          this.selectedBgTaskId = targetId;
          this.bgFollowTail = true;
          this.renderBackgroundTasks();
          this.syncBgLogSubscription();
        });
        this.patchBgRow(row, item, item.id === selected.id);
        return row;
      },
      update: (row, item) => {
        row.dataset.bgTaskId = item.id;
        this.patchBgRow(row, item, item.id === selected.id);
      },
    });
    const activeRow = this.bgListEl.querySelector<HTMLElement>(".tp-bg-row.is-active");
    if (activeRow && typeof activeRow.scrollIntoView === "function") {
      activeRow.scrollIntoView({ block: "nearest" });
    }
    syncScrollFade(this.bgListEl);

    this.bgOutputTitle.textContent = selected.label;
    this.bgOutputTitle.dataset.tipPath = `$ ${selected.command}`;

    const primaryUrl = selected.detectedUrls[0] ?? null;
    this.bgUrlBtn.hidden = !primaryUrl;
    if (primaryUrl) {
      this.bgUrlLabel.textContent = shortLocalUrlLabel(primaryUrl);
      this.bgUrlBtn.dataset.tipLabel = primaryUrl;
    } else {
      delete this.bgUrlBtn.dataset.tipLabel;
    }

    const isRunning = selected.status === "running";
    this.bgStopBtn.hidden = !isRunning;
    this.bgStopBtn.disabled = this.stoppingBgTaskIds.has(selected.id);

    this.bgStdinBar.hidden = !isRunning;
    this.bgFooterBar.hidden = isRunning;
    if (!isRunning) {
      const elapsed = formatBgTaskElapsed(selected);
      const statusText =
        selected.status === "stopped"
          ? t("stopped")
          : selected.status === "interrupted"
            ? t("interrupted")
            : selected.exitCode !== null
              ? `exit ${selected.exitCode}`
              : selected.status;
      this.bgFooterMeta.textContent = `${statusText} · ${elapsed}`;
      this.bgRevealLogBtn.hidden = !selected.logPath;
    }

    if (this.loadedBgLogTaskId !== selected.id) {
      void this.loadBgTaskLog(selected);
    }
  }

  private patchBgRow(
    row: HTMLElement,
    item: BackgroundTaskSummary,
    active: boolean,
  ): void {
    row.classList.toggle("is-active", active);
    row.setAttribute("aria-selected", active ? "true" : "false");
    row.dataset.tipPath = `$ ${item.command}`;

    const lead = document.createElement("span");
    lead.className = "tp-bg-row-lead";
    lead.append(
      createBgStatusGlyph(item.status, { pulse: item.status === "running" }),
    );

    const nameEl = document.createElement("span");
    nameEl.className = "tp-bg-row-name";
    nameEl.textContent = item.label;

    const metaEl = document.createElement("span");
    metaEl.className = "tp-bg-row-meta";
    if (item.status === "running") {
      metaEl.dataset.bgElapsedId = item.id;
      metaEl.textContent = formatBgTaskElapsed(item);
    } else if (item.status === "failed" && item.exitCode !== null) {
      metaEl.textContent = `exit ${item.exitCode}`;
    } else if (item.status === "stopped") {
      metaEl.textContent = t("Stopped");
    } else if (item.status === "interrupted") {
      metaEl.textContent = t("Interrupted");
    } else {
      metaEl.textContent = formatBgTaskElapsed(item);
    }

    row.replaceChildren(lead, nameEl, metaEl);
  }

  private async loadBgTaskLog(task: BackgroundTaskSummary): Promise<void> {
    const seq = ++this.bgLogLoadSeq;
    this.loadedBgLogTaskId = task.id;
    this.bgFollowTail = true;
    this.bgCopyBuffer = `$ ${task.command}\n`;

    const cmdLine = document.createElement("div");
    cmdLine.className = "tp-bg-line is-cmd";
    cmdLine.textContent = `$ ${task.command}`;
    this.bgLogEl.replaceChildren(cmdLine);

    if (!this.callbacks.loadBackgroundTaskLog) return;
    let res: BackgroundTaskLogReadResult | null = null;
    try {
      res = await this.callbacks.loadBackgroundTaskLog(task.id);
    } catch {
      res = null;
    }
    if (this.destroyed || seq !== this.bgLogLoadSeq || this.selectedBgTaskId !== task.id) {
      return;
    }
    if (!res || !res.ok || !res.content) return;

    if (res.truncated) {
      this.appendBgChunkToDom(
        "sys",
        `${t("[Earlier output truncated — open log file for full output]")}\n`,
        false,
      );
    }
    this.appendBgChunkToDom("stdout", res.content, false);
    this.bgLogEl.scrollTop = this.bgLogEl.scrollHeight;
  }

  private appendBgChunkToDom(
    stream: BackgroundTaskLogStream,
    text: string,
    replace: boolean,
  ): void {
    if (!text) return;
    if (this.bgCopyBuffer.length < MAX_BG_COPY_BUFFER_CHARS) {
      const next = this.bgCopyBuffer + text;
      this.bgCopyBuffer =
        next.length > MAX_BG_COPY_BUFFER_CHARS
          ? next.slice(next.length - MAX_BG_COPY_BUFFER_CHARS)
          : next;
    }

    if (replace) {
      const cleaned = text.replace(/\r/g, "").replace(/\n$/, "");
      let progressLine = this.bgLogEl.lastElementChild as HTMLElement | null;
      if (!progressLine || !progressLine.classList.contains("is-progress")) {
        progressLine = document.createElement("div");
        progressLine.className = "tp-bg-line is-progress";
        this.bgLogEl.append(progressLine);
      }
      progressLine.textContent = cleaned;
      this.trimBgLogLines();
      return;
    }

    const lines = text.replace(/\r\n/g, "\n").split("\n");
    const frag = document.createDocumentFragment();
    for (let i = 0; i < lines.length; i += 1) {
      const rawLine = lines[i]!;
      // Skip trailing empty element produced by ending newline
      if (i === lines.length - 1 && rawLine === "") continue;
      const lineEl = document.createElement("div");
      const cls =
        stream === "stderr"
          ? " is-stderr"
          : stream === "stdin"
            ? " is-stdin"
            : stream === "sys"
              ? " is-sys"
              : rawLine.startsWith("> ")
                ? " is-stdin"
                : rawLine.startsWith("[") && rawLine.endsWith("]")
                  ? " is-sys"
                  : "";
      lineEl.className = `tp-bg-line${cls}`;
      if (rawLine.length === 0) {
        lineEl.textContent = " ";
      } else {
        appendLinkifiedBgText(lineEl, rawLine, (url) =>
          this.callbacks.onOpenUrl(url),
        );
      }
      frag.append(lineEl);
    }
    if (frag.childNodes.length > 0) {
      this.bgLogEl.append(frag);
      this.trimBgLogLines();
    }
  }

  private trimBgLogLines(): void {
    // Keep line 0 ($ command) + last MAX_BG_LOG_LINES lines
    while (this.bgLogEl.childElementCount > MAX_BG_LOG_LINES + 1) {
      const candidate = this.bgLogEl.children[1];
      if (!candidate) break;
      candidate.remove();
    }
  }

  private async handleStopSelectedBgTask(): Promise<void> {
    const task = this.selectedBgTask();
    if (!task || task.status !== "running") return;
    if (this.stoppingBgTaskIds.has(task.id)) return;
    this.stoppingBgTaskIds.add(task.id);
    this.bgStopBtn.disabled = true;
    try {
      await this.callbacks.onStopBackgroundTask?.(task.id);
    } finally {
      this.stoppingBgTaskIds.delete(task.id);
      if (!this.destroyed && this.selectedBgTaskId === task.id) {
        const latest = this.selectedBgTask();
        this.bgStopBtn.disabled = false;
        this.bgStopBtn.hidden = !latest || latest.status !== "running";
      }
    }
  }

  private async handleCopySelectedBgLogs(): Promise<void> {
    const text = this.bgCopyBuffer.trim();
    if (!text) return;
    try {
      await navigator.clipboard?.writeText(text);
      if (this.bgCopyFeedbackTimer !== null) {
        clearTimeout(this.bgCopyFeedbackTimer);
      }
      this.bgCopyBtn.replaceChildren(outlineIcon(Check, 13));
      this.bgCopyFeedbackTimer = setTimeout(() => {
        this.bgCopyFeedbackTimer = null;
        if (!this.destroyed) {
          this.bgCopyBtn.replaceChildren(outlineIcon(Copy, 13));
        }
      }, 1200);
    } catch {
    }
  }

  // ── 1. Overview (continuous hairline-divided collapsible sections) ──
  private renderOverview(): void {
    const snap = this.snapshot;
    const bgSig = this.bgTasks.map((item) => [
      item.id,
      item.label,
      item.status,
      item.exitCode,
      item.startedAt,
      item.endedAt,
    ]);
    const saSig = this.saRuns.map((run) => [
      run.id,
      run.name,
      run.role,
      run.status,
      run.createdAt,
      run.updatedAt,
    ]);
    const webTabs = this.browserState?.tabs ?? [];
    const overviewSig = JSON.stringify([
      bgSig,
      saSig,
      webTabs.map((w) => [w.id, w.title, w.url, w.loading]),
      this.highlightedRefUrl,
      snap
        ? [
            snap.changeTotals,
            snap.changes.map((c) => [c.id, c.status, c.action, c.insertions, c.deletions, c.binary, c.name]),
            snap.images.map((i) => [i.id, i.path, i.name]),
            snap.demos.map((d) => [d.id, d.title, d.status, d.relativePath]),
            snap.codeFiles.map((f) => [f.id, f.path, f.name, f.dir, f.source]),
            snap.markdownDocs.map((m) => [m.id, m.path, m.name]),
            snap.references.map((r) => [r.url, r.title, r.domain]),
          ]
        : null,
    ]);
    if (overviewSig === this.lastOverviewSig) return;
    this.lastOverviewSig = overviewSig;

    if (
      !snap &&
      this.bgTasks.length === 0 &&
      this.saRuns.length === 0 &&
      webTabs.length === 0
    ) {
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
      this.bgTasks.length +
      this.saRuns.length +
      webTabs.length +
      (snap?.changes.length ?? 0) +
      (snap?.images.length ?? 0) +
      (snap?.demos.length ?? 0) +
      (snap?.codeFiles.length ?? 0) +
      (snap?.markdownDocs.length ?? 0) +
      (snap?.references.length ?? 0);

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

    if (this.bgTasks.length > 0) {
      const runningCount = this.runningBgCount();
      sections.push({
        id: "background",
        iconNode: Terminal,
        title: t("Tasks"),
        sig: JSON.stringify(bgSig),
        buildRight: () => {
          const meta = document.createElement("span");
          meta.className = "tp-sum-row-sub";
          meta.textContent =
            runningCount > 0
              ? t("{count} running", { count: runningCount })
              : String(this.bgTasks.length);
          return meta;
        },
        buildBody: () =>
          this.bgTasks.map((task) => {
            const row = document.createElement("button");
            row.type = "button";
            row.className = "tp-sum-row";
            row.dataset.tipPath = `$ ${task.command}`;
            const lead = document.createElement("span");
            lead.className = "tp-sum-row-lead";
            lead.append(
              createBgStatusGlyph(task.status, {
                pulse: task.status === "running",
              }),
            );
            const name = document.createElement("span");
            name.className = "tp-sum-row-name";
            name.textContent = task.label;
            const sub = document.createElement("span");
            sub.className = "tp-sum-row-sub";
            if (task.status === "running") {
              sub.dataset.bgElapsedId = task.id;
              sub.textContent = formatBgTaskElapsed(task);
            } else if (task.status === "failed" && task.exitCode !== null) {
              sub.textContent = `exit ${task.exitCode}`;
            } else if (task.status === "stopped") {
              sub.textContent = t("Stopped");
            } else if (task.status === "interrupted") {
              sub.textContent = t("Interrupted");
            } else {
              sub.textContent = formatBgTaskElapsed(task);
            }
            row.append(lead, name, sub);
            row.addEventListener("click", () => this.openBackgroundTask(task.id));
            return row;
          }),
      });
    }

    if (this.saRuns.length > 0) {
      const runningCount = this.runningSubagentCount();
      sections.push({
        id: "subagents",
        iconNode: Bot,
        title: t("Subagents"),
        sig: JSON.stringify(saSig),
        buildRight: () => {
          const meta = document.createElement("span");
          meta.className = "tp-sum-row-sub";
          meta.textContent =
            runningCount > 0
              ? t("{count} running", { count: runningCount })
              : String(this.saRuns.length);
          return meta;
        },
        buildBody: () =>
          this.saRuns.map((run) => {
            const row = document.createElement("button");
            row.type = "button";
            row.className = "tp-sum-row";
            const lead = document.createElement("span");
            lead.className = "tp-sum-row-lead";
            lead.append(
              createSubagentStatusGlyph(run.status, {
                pulse: isSubagentLive(run.status),
              }),
            );
            const name = document.createElement("span");
            name.className = "tp-sum-row-name";
            name.textContent = run.name || t("Subagent");
            const sub = document.createElement("span");
            sub.className = "tp-sum-row-sub";
            if (isSubagentLive(run.status)) {
              sub.dataset.saElapsedId = run.id;
            }
            sub.textContent = formatSubagentMeta(run);
            row.append(lead, name, sub);
            row.addEventListener("click", () => this.openSubagent(run.id));
            return row;
          }),
      });
    }

    if (snap && snap.changes.length > 0) {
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

    if (webTabs.length > 0 || (snap && snap.demos.length > 0)) {
      const demos = snap?.demos ?? [];
      sections.push({
        id: "browser",
        iconNode: Globe,
        title: t("Browser"),
        sig: JSON.stringify([
          webTabs.map((w) => [w.id, w.title, w.url]),
          demos.map((d) => [d.id, d.title, d.status, d.relativePath]),
        ]),
        buildRight: () => {
          const meta = document.createElement("span");
          meta.className = "tp-sum-row-sub";
          meta.textContent = String(webTabs.length + demos.length);
          return meta;
        },
        buildBody: () => {
          const rows: HTMLElement[] = [];
          for (const tab of webTabs) {
            const row = document.createElement("button");
            row.type = "button";
            row.className = "tp-sum-row";
            row.dataset.tipLabel = tab.url;
            const lead = document.createElement("span");
            lead.className = "tp-sum-row-lead";
            lead.append(outlineIcon(Globe, 14));
            const name = document.createElement("span");
            name.className = "tp-sum-row-name";
            name.textContent = formatBrowserTabLabel(tab.title, tab.url);
            const sub = document.createElement("span");
            sub.className = "tp-sum-row-sub";
            sub.textContent = t("Web");
            row.append(lead, name, sub);
            row.addEventListener("click", () => {
              if (this.callbacks.sessionId) {
                void window.jellybot?.browser?.switchTab({
                  sessionId: this.callbacks.sessionId,
                  tabId: tab.id,
                });
              }
              this.selectTab("browser");
            });
            rows.push(row);
          }
          for (const demo of demos) {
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
            rows.push(row);
          }
          return rows;
        },
      });
    }

    const allDocs = snap ? [...snap.codeFiles, ...snap.markdownDocs] : [];
    const allImages = snap?.images ?? [];
    const fileTotalCount = allDocs.length + allImages.length;
    if (fileTotalCount > 0) {
      sections.push({
        id: "docs",
        iconNode: FileText,
        title: t("Files"),
        sig: JSON.stringify([
          allDocs.map((d) => [d.id, d.path, d.name, d.dir, d.source, d.kind]),
          allImages.map((i) => [i.id, i.path, i.name]),
        ]),
        buildRight: () => {
          const meta = document.createElement("span");
          meta.className = "tp-sum-row-sub";
          meta.textContent = String(fileTotalCount);
          return meta;
        },
        buildBody: () => {
          const nodes: HTMLElement[] = [];
          for (const doc of allDocs) {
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
            nodes.push(row);
          }
          if (allImages.length > 0) {
            const grid = document.createElement("div");
            grid.className = "tp-sum-img-grid";
            for (const img of allImages) {
              const btn = document.createElement("button");
              btn.type = "button";
              btn.className = "tp-sum-img-btn";
              btn.dataset.tipPath = img.relativePath;
              btn.setAttribute("aria-label", img.name);
              const el = document.createElement("img");
              el.src = localFileMediaUrl(img.path, { thumb: LOCAL_FILE_THUMB_EDGE.overview });
              el.alt = img.name;
              el.loading = "lazy";
              el.addEventListener("error", () => {
                this.callbacks.onArtifactMissing?.(img.path);
              });
              btn.append(el);
              btn.addEventListener("click", () => this.openImage(img.path));
              grid.append(btn);
            }
            nodes.push(grid);
          }
          return nodes;
        },
      });
    }

    if (snap && snap.references.length > 0) {
      sections.push({
        id: "refs",
        iconNode: Book,
        title: t("References"),
        sig: JSON.stringify([
          this.highlightedRefUrl,
          snap.references.map((r) => [r.url, r.title, r.domain]),
        ]),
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
            if (this.highlightedRefUrl && this.highlightedRefUrl === ref.url) {
              row.classList.add("is-highlighted");
            }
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
            row.addEventListener("click", () => this.callbacks.onOpenUrl(ref.url));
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
    this.changesListEl.hidden = items.length === 0;
    this.changesHead.hidden = items.length === 0;

    if (items.length === 0) {
      this.syncChangeList([], null);
      this.renderEmptyDiffSurface();
      return;
    }

    const activeItem =
      items.find((c) => c.id === this.selectedChangeId) ?? items[0]!;
    this.selectedChangeId = activeItem.id;

    this.syncChangeList(items, activeItem.id);
    const activeRow = this.changesListEl.querySelector<HTMLElement>(".tp-list-row.is-active");
    if (activeRow && typeof activeRow.scrollIntoView === "function") {
      activeRow.scrollIntoView({ block: "nearest" });
    }
    syncScrollFade(this.changesListEl);

    this.changesHeadTitle.textContent = activeItem.relativePath;
    this.changesHeadTitle.dataset.tipPath = activeItem.relativePath;
    this.syncRevertButton(activeItem);
    this.renderSelectedChangeDiff();
  }

  private syncChangeList(
    items: readonly ArtifactChangeItem[],
    activeId: string | null,
  ): void {
    reconcileKeyedChildren(this.changesListEl, items, {
      key: (item) => item.id,
      signature: (item) =>
        `${item.id === activeId ? 1 : 0}|${item.status}|${item.action}|${item.name}|${item.relativePath}|${item.binary ? "b" : `${item.insertions}:${item.deletions}`}`,
      create: (item) => {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "tp-list-row tp-change-row";
        row.setAttribute("role", "option");
        row.addEventListener("click", () => {
          if (this.selectedChangeId === item.id) return;
          this.selectedChangeId = item.id;
          this.renderChanges();
        });
        this.patchChangeRow(row, item, item.id === activeId);
        return row;
      },
      update: (row, item) => {
        this.patchChangeRow(row, item, item.id === activeId);
      },
    });
  }

  private patchChangeRow(
    row: HTMLElement,
    item: ArtifactChangeItem,
    active: boolean,
  ): void {
    row.classList.toggle("is-active", active);
    row.classList.toggle("is-reverted", item.status === "reverted");
    row.setAttribute("aria-selected", active ? "true" : "false");
    row.dataset.tipPath = item.relativePath;
    if (!item.binary) {
      row.dataset.tipAdd = String(item.insertions);
      row.dataset.tipDel = String(item.deletions);
    } else {
      delete row.dataset.tipAdd;
      delete row.dataset.tipDel;
    }

    const name = document.createElement("span");
    name.className = "tp-list-row-name";
    name.textContent = item.name;

    row.replaceChildren(
      createGlyphEl(item.action),
      name,
      createStatsEl(item.insertions, item.deletions, item.binary),
    );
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
    const epoch = this.sessionEpoch;
    this.revertingChangeId = item.id;
    this.syncRevertButton(item);
    try {
      await this.callbacks.onApplyCheckpoint(item, direction);
    } finally {
      if (!this.destroyed && epoch === this.sessionEpoch) {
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

  // ── 3. Merged Files (code + markdown + images: capped top list + preview below) ──
  private renderFiles(): void {
    const entries = getUnifiedFiles(this.snapshot);
    this.filesListEl.hidden = entries.length === 0;

    if (entries.length === 0) {
      reconcileKeyedChildren(this.filesListEl, [], {
        key: () => "",
        create: () => document.createElement("div"),
      });
      this.fileSurface.hidden = false;
      this.mdScroll.hidden = true;
      this.imgStageHost.hidden = true;
      this.renderSelectedFileSurface(null);
      return;
    }

    const active =
      entries.find((entry) => entry.path === this.selectedFilePath) ?? entries[0]!;
    this.selectedFilePath = active.path;

    reconcileKeyedChildren(this.filesListEl, entries, {
      key: (entry) => entry.path,
      signature: (entry) =>
        `${entry.path === active.path ? 1 : 0}|${entry.kind}|${entry.name}|${entry.dir}|${entry.relativePath}`,
      create: (entry) => {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "tp-list-row";
        row.setAttribute("role", "option");
        row.dataset.fileKind = entry.kind;
        row.dataset.filePath = entry.path;
        row.addEventListener("click", () => {
          if (this.selectedFilePath === entry.path) return;
          this.selectedFilePath = entry.path;
          if (entry.kind === "image") this.imgZoom = 100;
          this.renderFiles();
        });
        this.patchUnifiedFileRow(row, entry, entry.path === active.path);
        return row;
      },
      update: (row, entry) => {
        this.patchUnifiedFileRow(row, entry, entry.path === active.path);
      },
    });
    const activeRow = this.filesListEl.querySelector<HTMLElement>(".tp-list-row.is-active");
    if (activeRow && typeof activeRow.scrollIntoView === "function") {
      activeRow.scrollIntoView({ block: "nearest" });
    }
    syncScrollFade(this.filesListEl);

    this.fileSurface.hidden = active.kind !== "code";
    this.mdScroll.hidden = active.kind !== "markdown";
    this.imgStageHost.hidden = active.kind !== "image";

    if (active.kind === "image") {
      this.renderSelectedImageSurface(active.item);
    } else if (active.kind === "markdown") {
      this.renderSelectedMarkdownSurface(active.item);
    } else {
      this.renderSelectedFileSurface(active.item);
    }
  }

  private patchUnifiedFileRow(
    row: HTMLElement,
    entry: UnifiedFileEntry,
    active: boolean,
  ): void {
    row.classList.toggle("is-active", active);
    row.setAttribute("aria-selected", active ? "true" : "false");
    row.dataset.tipPath = entry.relativePath;
    row.dataset.fileKind = entry.kind;

    const lead = document.createElement("span");
    lead.className = "tp-list-row-lead";
    lead.append(
      outlineIcon(
        entry.kind === "markdown"
          ? FileText
          : entry.kind === "image"
            ? ImageIcon
            : FileCode,
        13,
      ),
    );

    const name = document.createElement("span");
    name.className = "tp-list-row-name";
    name.textContent = entry.name;

    const meta = document.createElement("span");
    meta.className = "tp-list-row-meta";
    meta.textContent = entry.dir.replace(/\/$/, "") || "root";

    row.replaceChildren(lead, name, meta);
  }

  private renderSelectedFileSurface(activeItem: ArtifactFileItem | null): void {
    if (!activeItem) {
      if (this.lastFileRenderSig === "__empty__") return;
      this.lastFileRenderSig = "__empty__";
      this.fileSurface.replaceChildren(
        createEmptyState(
          t("No files yet"),
          t("Files, Markdown documents, and images from this conversation will appear here."),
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
          if (isMissingFileMessage(res.message)) {
            this.callbacks.onArtifactMissing?.(activeItem.path);
          }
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

  private renderSelectedMarkdownSurface(activeItem: ArtifactFileItem): void {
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
          if (isMissingFileMessage(res.message)) {
            this.callbacks.onArtifactMissing?.(activeItem.path);
          }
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

  private renderSelectedImageSurface(active: ArtifactImageItem): void {
    const imgSig = JSON.stringify([
      active.path,
      active.name,
      active.kind,
      active.sizeText ?? "",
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

    const head = document.createElement("div");
    head.className = "tp-img-head";
    this.imgHeadMeta.textContent = [
      active.kind === "generated" ? t("Generated") : t("Displayed"),
      active.sizeText,
    ]
      .filter(Boolean)
      .join(" · ");
    const zoomRow = this.zoomOutBtn.parentElement!;
    head.append(this.imgHeadMeta, zoomRow);

    const canvas = document.createElement("div");
    canvas.className = "tp-img-canvas";
    const imgEl = document.createElement("img");
    imgEl.src = localFileMediaUrl(active.path);
    imgEl.alt = active.name;
    imgEl.style.transform = `scale(${this.imgZoom / 100})`;
    imgEl.addEventListener("error", () => {
      this.callbacks.onArtifactMissing?.(active.path);
    });
    canvas.append(imgEl);

    const meta = document.createElement("div");
    meta.className = "tp-img-meta";
    const metaLeft = document.createElement("div");
    metaLeft.className = "tp-img-meta-left";
    const title = document.createElement("span");
    title.className = "tp-img-title";
    title.textContent = active.relativePath;
    title.dataset.tipPath = active.relativePath;
    metaLeft.append(title);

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

    this.imgStageHost.replaceChildren(head, canvas, meta);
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
    this.stopBgElapsedTimer();
    if (this.bgCopyFeedbackTimer !== null) {
      clearTimeout(this.bgCopyFeedbackTimer);
      this.bgCopyFeedbackTimer = null;
    }
    if (this.subscribedBgTaskId) {
      const prev = this.subscribedBgTaskId;
      this.subscribedBgTaskId = null;
      this.callbacks.onUnsubscribeBackgroundTaskLog?.(prev);
    }
    this.resizeObserver?.disconnect();
    this.overviewFadeDispose();
    this.bgListFadeDispose();
    this.changesListFadeDispose();
    this.filesListFadeDispose();
    this.root.removeEventListener("mouseover", this.handleTooltipOver);
    this.root.removeEventListener("mouseout", this.handleTooltipOut);
    this.root.removeEventListener("focusin", this.handleTooltipOver);
    this.root.removeEventListener("focusout", this.handleTooltipOut);
    this.tooltip.remove();
    for (const entry of this.pluginTabs.values()) {
      entry.frame?.dispose();
    }
    this.pluginTabs.clear();
    this.subagentsPane.destroy();
    this.browserPane.destroy();
    this.contentRegion.reset();
    this.diffCache.clear();
    this.root.remove();
  }
}
