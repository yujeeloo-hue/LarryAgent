import type {
  TurnCheckpointFileSummary,
  TurnCheckpointSummary,
} from "../../../../../shared/turnCheckpoints.js";
import type { AppShellView } from "../../../shell/AppShellView.js";
import type { SessionPlan } from "../../../../../session/types.js";
import type {
  BackgroundTaskLogChunkEvent,
  BackgroundTaskSummary,
} from "../../../../../shared/backgroundTasks.js";
import type { SubagentRunSummary } from "../../../../../session/subagentTypes.js";
import { isMarkdownPathOrName } from "../cards/codeHighlight.js";
import {
  isImageArtifactPath,
  toRelativeArtifactPath,
  type ArtifactFileItem,
  type ArtifactImageItem,
  type SessionArtifactsSnapshot,
} from "./collectSessionArtifacts.js";
import {
  getCachedPlugins,
  onPluginUiRegistryChanged,
} from "../../../state/pluginUiRegistry.js";
import {
  normalizePluginDockBadgeCount,
  type PluginDockIconData,
  type PluginRuntimeSummary,
  type PluginThemedDataUri,
} from "../../../../../plugins/types.js";
import {
  ThirdPaneDockView,
  type ThirdPanePluginDockEntry,
  type ThirdPaneTabId,
} from "./ThirdPaneDockView.js";
import {
  currentDocumentIconTheme,
} from "./thirdPaneGlassIcons.js";
import {
  ThirdPaneView,
  type PluginPaneOpenRequest,
  type ThirdPaneViewCallbacks,
} from "./ThirdPaneView.js";

const STORAGE_KEY = "jellybot.agentThirdPaneRatio";
const DEFAULT_BASIS_PCT = 44;
const MIN_BASIS_PCT = 28;
const MAX_BASIS_PCT = 50;
const COLLAPSE_THRESHOLD_PX = 220;
const PANE_GAP_PX = 8;
const CLOSE_TRANSITION_MS = 210;
const EXISTING_FILES_BATCH_SIZE = 200;

export type ThirdPaneControllerCallbacks = Omit<
  ThirdPaneViewCallbacks,
  | "onMinimize"
  | "onArtifactMissing"
  | "onBrowserStateChange"
  | "onRequestBrowserReveal"
  | "onSubagentsChange"
> & {
  workspaceId?: string | null;
  onOpenPluginEntry?: (entry: ThirdPanePluginDockEntry) => void;
};

export function isPluginAllowedInWorkspace(
  plugin: Pick<PluginRuntimeSummary, "enabled" | "status" | "workspaceIds">,
  workspaceId: string | null,
): boolean {
  if (!plugin.enabled) return false;
  if (plugin.status === "needs_setup" || plugin.status === "pending_approval") {
    return false;
  }
  const scopes = plugin.workspaceIds ?? [];
  if (scopes.length === 0) return true;
  return workspaceId !== null && scopes.includes(workspaceId);
}

function isSafeImageDataUri(value: string | undefined): value is string {
  return typeof value === "string" && value.startsWith("data:image/");
}

function sanitizeThemedDataUri(
  pair: PluginThemedDataUri | undefined,
): PluginThemedDataUri | undefined {
  if (!pair) return undefined;
  const dark = isSafeImageDataUri(pair.dark) ? pair.dark : undefined;
  const light = isSafeImageDataUri(pair.light) ? pair.light : undefined;
  if (!dark && !light) return undefined;
  return {
    dark: dark ?? light!,
    light: light ?? dark!,
  };
}

function sanitizePluginDockIcon(
  dockIcon: PluginDockIconData | undefined,
): PluginDockIconData | undefined {
  if (!dockIcon) return undefined;
  const glass = sanitizeThemedDataUri(dockIcon.glass);
  const color = sanitizeThemedDataUri(dockIcon.color);
  if (!glass && !color) return undefined;
  return {
    ...(glass ? { glass } : {}),
    ...(color ? { color } : {}),
  };
}

function resolvePluginEntrypointBadgeCount(
  plugin: Pick<PluginRuntimeSummary, "dockBadgeCount" | "dockEntrypointBadges">,
  entrypointId: string,
): number {
  const raw =
    plugin.dockEntrypointBadges &&
    Object.prototype.hasOwnProperty.call(plugin.dockEntrypointBadges, entrypointId)
      ? plugin.dockEntrypointBadges[entrypointId]
      : plugin.dockBadgeCount;
  return normalizePluginDockBadgeCount(raw) ?? 0;
}

export function collectPluginDockEntries(
  plugins: readonly PluginRuntimeSummary[],
  workspaceId: string | null,
): ThirdPanePluginDockEntry[] {
  const out: ThirdPanePluginDockEntry[] = [];
  for (const plugin of plugins) {
    if (!isPluginAllowedInWorkspace(plugin, workspaceId)) continue;
    const dockIcon = sanitizePluginDockIcon(plugin.dockIcon);
    for (const ep of plugin.entrypoints) {
      if (ep.type !== "aux_pane" || !ep.resourceUri || !ep.serverId) continue;
      const badgeCount = resolvePluginEntrypointBadgeCount(plugin, ep.id);
      out.push({
        key: `${plugin.dir}:${ep.id}`,
        dir: plugin.dir,
        entrypointId: ep.id,
        title: ep.title || plugin.displayName,
        pluginDisplayName: plugin.displayName,
        ...(plugin.description && plugin.description !== "(unavailable)"
          ? { description: plugin.description }
          : {}),
        ...(isSafeImageDataUri(plugin.logoDataUri)
          ? { logoDataUri: plugin.logoDataUri }
          : {}),
        ...(dockIcon ? { dockIcon } : {}),
        ...(badgeCount > 0 ? { badgeCount } : {}),
      });
    }
  }
  return out;
}

export function collectPluginPaneRequests(
  plugins: readonly PluginRuntimeSummary[],
  workspaceId: string | null,
): PluginPaneOpenRequest[] {
  const out: PluginPaneOpenRequest[] = [];
  for (const plugin of plugins) {
    if (!isPluginAllowedInWorkspace(plugin, workspaceId)) continue;
    for (const ep of plugin.entrypoints) {
      if (ep.type !== "aux_pane" || !ep.resourceUri || !ep.serverId) continue;
      out.push({
        dir: plugin.dir,
        entrypoint: ep,
        pluginDisplayName: plugin.displayName,
      });
    }
  }
  return out;
}

async function batchFilterExistingFiles(
  paths: readonly string[],
  check: (batch: string[]) => Promise<string[]>,
): Promise<Set<string>> {
  const unique = Array.from(new Set(paths.filter((p) => p.trim().length > 0)));
  const existing = new Set<string>();
  for (let start = 0; start < unique.length; start += EXISTING_FILES_BATCH_SIZE) {
    const batch = unique.slice(start, start + EXISTING_FILES_BATCH_SIZE);
    const found = await check(batch);
    for (const p of found) existing.add(p);
  }
  return existing;
}

function readSavedBasisPct(): number {
  try {
    const raw = window.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_BASIS_PCT;
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed)) return DEFAULT_BASIS_PCT;
    return Math.min(MAX_BASIS_PCT, Math.max(MIN_BASIS_PCT, parsed));
  } catch {
    return DEFAULT_BASIS_PCT;
  }
}

function saveBasisPct(pct: number): void {
  try {
    window.localStorage?.setItem(STORAGE_KEY, pct.toFixed(2));
  } catch {
  }
}

function fileBaseName(rawPath: string): string {
  const parts = rawPath.split(/[/\\]/).filter(Boolean);
  return parts[parts.length - 1] ?? rawPath;
}

function fileParentDir(relPath: string): string {
  const idx = relPath.lastIndexOf("/");
  return idx >= 0 ? relPath.slice(0, idx + 1) : "";
}

export class ThirdPaneController {
  private dock: ThirdPaneDockView;
  private readonly paneView: ThirdPaneView;
  private readonly themeObserver: MutationObserver | null = null;
  private readonly unsubPluginRegistry: () => void;
  private workspaceId: string | null;
  private basisPct = readSavedBasisPct();
  private expanded = false;
  private dragging = false;
  private activePointerId: number | null = null;
  private latestSnapshot: SessionArtifactsSnapshot | null = null;
  private readonly adHocFiles = new Map<string, ArtifactFileItem>();
  private readonly adHocImages = new Map<string, ArtifactImageItem>();
  private readonly fileExistsCache = new Map<string, boolean>();
  private filterExistingFilesFn: ((paths: string[]) => Promise<string[]>) | null;
  private filterSeq = 0;
  private sessionEpoch = 0;
  private destroyed = false;

  constructor(
    private readonly shellView: AppShellView,
    conversationRoot: HTMLElement,
    callbacks: ThirdPaneControllerCallbacks,
  ) {
    this.filterExistingFilesFn = callbacks.filterExistingFiles ?? null;
    this.workspaceId = callbacks.workspaceId ?? null;
    this.dock = new ThirdPaneDockView(
      conversationRoot,
      (tab) => {
        this.expand(tab);
      },
      {
        ...(callbacks.browserAvailable !== undefined
          ? { browserAvailable: callbacks.browserAvailable }
          : {}),
        ...(callbacks.onOpenPluginEntry
          ? { onOpenPluginEntry: callbacks.onOpenPluginEntry }
          : {}),
      },
    );
    this.paneView = new ThirdPaneView({
      ...callbacks,
      onMinimize: () => this.minimize(),
      onArtifactMissing: (path) => this.markArtifactMissing(path),
      onBrowserStateChange: (state) => {
        if (!this.destroyed) this.dock.setBrowserState(state);
      },
      onRequestBrowserReveal: () => {
        if (!this.destroyed) this.expand("browser");
      },
      onSubagentsChange: (runs) => {
        if (!this.destroyed) this.dock.setSubagents(runs);
      },
    });
    this.paneView.setVisible(false);

    this.shellView.thirdPaneSlot.replaceChildren(this.paneView.root);
    this.shellView.setThirdPaneBasisPct(this.basisPct);
    this.shellView.setThirdPaneOpen(false, { immediate: true });
    this.dock.setVisible(true);

    this.shellView.thirdPaneResizeHandle.addEventListener("pointerdown", this.handleResizePointerDown);
    this.shellView.thirdPaneResizeHandle.addEventListener("dblclick", this.handleResizeDblClick);
    this.shellView.thirdPaneResizeHandle.addEventListener("keydown", this.handleResizeKeyDown);

    this.syncPluginDockEntries(false);
    this.unsubPluginRegistry = onPluginUiRegistryChanged(() => {
      this.syncPluginDockEntries(true);
    });

    if (typeof MutationObserver !== "undefined" && document.documentElement) {
      this.themeObserver = new MutationObserver(() => {
        if (this.destroyed) return;
        const theme = currentDocumentIconTheme();
        this.dock.syncTheme(theme);
        this.paneView.syncTheme(theme);
      });
      this.themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme"],
      });
    }
  }

  isExpanded(): boolean {
    return this.expanded;
  }

  getBasisPct(): number {
    return this.basisPct;
  }

  switchSession(
    conversationRoot: HTMLElement,
    callbacks: ThirdPaneControllerCallbacks,
  ): this {
    if (this.destroyed) return this;
    this.finishResizeDrag();
    this.sessionEpoch += 1;
    this.filterSeq += 1;
    this.latestSnapshot = null;
    this.adHocFiles.clear();
    this.adHocImages.clear();
    this.fileExistsCache.clear();
    this.filterExistingFilesFn = callbacks.filterExistingFiles ?? null;
    const nextWorkspaceId = callbacks.workspaceId ?? null;
    if (nextWorkspaceId !== this.workspaceId) {
      this.paneView.resetDismissedPluginTabs();
    }
    this.workspaceId = nextWorkspaceId;

    this.dock.destroy();
    this.dock = new ThirdPaneDockView(
      conversationRoot,
      (tab) => {
        this.expand(tab);
      },
      {
        ...(callbacks.browserAvailable !== undefined
          ? { browserAvailable: callbacks.browserAvailable }
          : {}),
        ...(callbacks.onOpenPluginEntry
          ? { onOpenPluginEntry: callbacks.onOpenPluginEntry }
          : {}),
      },
    );
    this.dock.setVisible(!this.expanded);

    this.paneView.switchSession({
      ...callbacks,
      onMinimize: () => this.minimize(),
      onArtifactMissing: (path) => this.markArtifactMissing(path),
      onBrowserStateChange: (state) => {
        if (!this.destroyed) this.dock.setBrowserState(state);
      },
      onRequestBrowserReveal: () => {
        if (!this.destroyed) this.expand("browser");
      },
      onSubagentsChange: (runs) => {
        if (!this.destroyed) this.dock.setSubagents(runs);
      },
    });
    this.syncPluginDockEntries(true);
    return this;
  }

  updatePlan(plan: SessionPlan | null): void {
    if (!this.destroyed) this.dock.setPlan(plan);
  }

  updateBackgroundTasks(tasks: readonly BackgroundTaskSummary[]): void {
    if (this.destroyed) return;
    this.dock.setBackgroundTasks(tasks);
    this.paneView.setBackgroundTasks(tasks);
  }

  appendBackgroundTaskLogChunk(chunk: BackgroundTaskLogChunkEvent): void {
    if (this.destroyed) return;
    this.paneView.appendBackgroundTaskLogChunk(chunk);
  }

  openBackgroundTask(taskId?: string): void {
    if (this.destroyed) return;
    if (taskId) this.paneView.setPendingSelection({ bgTaskId: taskId });
    const flushed = this.expand("background");
    if (!flushed) this.paneView.openBackgroundTask(taskId);
  }

  updateSubagents(runs: readonly SubagentRunSummary[]): void {
    if (this.destroyed) return;
    this.dock.setSubagents(runs);
    this.paneView.setSubagents(runs);
  }

  handleSubagentStreamEvent(event: StreamEvent): void {
    if (this.destroyed) return;
    this.paneView.handleSubagentStreamEvent(event);
  }

  openSubagent(runId?: string): void {
    if (this.destroyed) return;
    if (runId) this.paneView.setPendingSelection({ subagentRunId: runId });
    const flushed = this.expand("subagents");
    if (!flushed) this.paneView.openSubagent(runId);
  }

  openSubagentByToolCallId(toolCallId: string): void {
    if (this.destroyed) return;
    this.paneView.setPendingSelection({ subagentToolCallId: toolCallId });
    const flushed = this.expand("subagents");
    if (!flushed) this.paneView.openSubagentByToolCallId(toolCallId);
  }

  updateSnapshot(snapshot: SessionArtifactsSnapshot): void {
    if (this.destroyed) return;
    this.latestSnapshot = snapshot;
    const merged = this.mergeAdHocArtifacts(snapshot);
    this.applyFilteredSnapshot(merged);
    this.refreshExistingFiles(merged);
  }

  private collectCheckablePaths(snap: SessionArtifactsSnapshot): string[] {
    const out: string[] = [];
    for (const f of snap.codeFiles) out.push(f.path);
    for (const m of snap.markdownDocs) out.push(m.path);
    for (const i of snap.images) out.push(i.path);
    return out;
  }

  private filterSnapshotByCache(base: SessionArtifactsSnapshot): SessionArtifactsSnapshot {
    if (!this.filterExistingFilesFn && this.fileExistsCache.size === 0) return base;
    const keepPath = (path: string): boolean => {
      const known = this.fileExistsCache.get(path);
      if (known !== undefined) return known;
      // When an existence checker is configured, hide unverified paths until checked
      // so deleted files/images never flash into the pane.
      return !this.filterExistingFilesFn;
    };
    const codeFiles = base.codeFiles.filter((f) => keepPath(f.path));
    const markdownDocs = base.markdownDocs.filter((m) => keepPath(m.path));
    const images = base.images.filter((i) => keepPath(i.path));
    if (
      codeFiles.length === base.codeFiles.length &&
      markdownDocs.length === base.markdownDocs.length &&
      images.length === base.images.length
    ) {
      return base;
    }
    return {
      ...base,
      codeFiles,
      markdownDocs,
      images,
    };
  }

  private applyFilteredSnapshot(merged: SessionArtifactsSnapshot): void {
    const filtered = this.filterSnapshotByCache(merged);
    this.dock.setSnapshot(filtered);
    this.paneView.setSnapshot(filtered);
  }

  private refreshExistingFiles(merged: SessionArtifactsSnapshot): void {
    const check = this.filterExistingFilesFn;
    if (!check || this.destroyed) return;
    const paths = this.collectCheckablePaths(merged);
    if (paths.length === 0) return;

    const seq = ++this.filterSeq;
    void batchFilterExistingFiles(paths, check)
      .then((existingSet) => {
        if (this.destroyed || seq !== this.filterSeq) return;
        let changed = false;
        for (const path of paths) {
          const exists = existingSet.has(path);
          if (this.fileExistsCache.get(path) !== exists) {
            this.fileExistsCache.set(path, exists);
            changed = true;
          }
        }
        if (changed && this.latestSnapshot) {
          this.applyFilteredSnapshot(this.mergeAdHocArtifacts(this.latestSnapshot));
        }
      })
      .catch(() => {
        if (this.destroyed || seq !== this.filterSeq) return;
        // Fail open so transient IPC errors never wipe valid items.
        let changed = false;
        for (const path of paths) {
          if (this.fileExistsCache.get(path) === undefined) {
            this.fileExistsCache.set(path, true);
            changed = true;
          }
        }
        if (changed && this.latestSnapshot) {
          this.applyFilteredSnapshot(this.mergeAdHocArtifacts(this.latestSnapshot));
        }
      });
  }

  private markArtifactMissing(path: string): void {
    if (this.destroyed || !path) return;
    if (this.fileExistsCache.get(path) === false) return;
    const epoch = this.sessionEpoch;
    const applyMissing = (): void => {
      if (
        this.destroyed ||
        epoch !== this.sessionEpoch ||
        this.fileExistsCache.get(path) === false
      ) {
        return;
      }
      this.fileExistsCache.set(path, false);
      const key = path.toLowerCase();
      this.adHocFiles.delete(key);
      this.adHocImages.delete(key);
      if (this.latestSnapshot) {
        this.applyFilteredSnapshot(this.mergeAdHocArtifacts(this.latestSnapshot));
      }
    };
    if (!this.filterExistingFilesFn) {
      applyMissing();
      return;
    }
    void this.filterExistingFilesFn([path])
      .then((found) => {
        if (!found.includes(path)) applyMissing();
      })
      .catch(() => {
      });
  }

  private mergeAdHocArtifacts(base: SessionArtifactsSnapshot): SessionArtifactsSnapshot {
    if (this.adHocFiles.size === 0 && this.adHocImages.size === 0) return base;

    const codeFiles = [...base.codeFiles];
    const markdownDocs = [...base.markdownDocs];
    const images = [...base.images];

    const seenCode = new Set(codeFiles.map((f) => f.path.toLowerCase()));
    const seenMd = new Set(markdownDocs.map((f) => f.path.toLowerCase()));
    const seenImg = new Set(images.map((i) => i.path.toLowerCase()));

    for (const file of this.adHocFiles.values()) {
      const key = file.path.toLowerCase();
      if (file.kind === "markdown") {
        if (!seenMd.has(key)) {
          markdownDocs.push(file);
          seenMd.add(key);
        }
      } else if (!seenCode.has(key)) {
        codeFiles.push(file);
        seenCode.add(key);
      }
    }

    for (const img of this.adHocImages.values()) {
      const key = img.path.toLowerCase();
      if (!seenImg.has(key)) {
        images.push(img);
        seenImg.add(key);
      }
    }

    return {
      ...base,
      codeFiles,
      markdownDocs,
      images,
    };
  }

  expand(tab?: ThirdPaneTabId): boolean {
    if (this.destroyed) return false;
    if (this.shellView.root.classList.contains("is-dev-mode")) return false;
    this.expanded = true;
    this.dock.setVisible(false);
    this.shellView.setThirdPaneBasisPct(this.basisPct);
    this.shellView.setThirdPaneOpen(true);
    if (tab) this.paneView.setPendingTab(tab);
    const flushed = this.paneView.setVisible(true);
    if (tab && !flushed) this.paneView.selectTab(tab);
    if (this.latestSnapshot) {
      this.refreshExistingFiles(this.mergeAdHocArtifacts(this.latestSnapshot));
    }
    return flushed;
  }

  minimize(): void {
    if (this.destroyed) return;
    const wasExpanded = this.expanded;
    this.finishResizeDrag();
    this.expanded = false;
    this.paneView.setVisible(false);
    this.shellView.setThirdPaneOpen(false);
    const reducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (wasExpanded && !reducedMotion) {
      this.dock.deferPointerReveal(CLOSE_TRANSITION_MS);
    }
    this.dock.setVisible(true);
  }

  openChange(checkpoint: TurnCheckpointSummary, file: TurnCheckpointFileSummary): void {
    if (this.destroyed) return;
    const changeId = `${checkpoint.turnAnchorMessageId}::${file.pathKey}`;
    this.paneView.setPendingSelection({ changeId });
    const flushed = this.expand("changes");
    if (!flushed) this.paneView.openChange(changeId);
  }

  canHandleFilePath(rawPath: string): boolean {
    const ext = fileBaseName(rawPath).split(".").pop()?.toLowerCase() ?? "";
    if (ext === "pdf") return false;
    return true;
  }

  openFile(rawPath: string): void {
    if (this.destroyed) return;
    const workspacePath = this.latestSnapshot?.workspacePath ?? "";
    const rel = toRelativeArtifactPath(rawPath, workspacePath);

    if (isImageArtifactPath(rawPath)) {
      const key = rawPath.toLowerCase();
      if (!this.adHocImages.has(key)) {
        this.adHocImages.set(key, {
          id: `img::${key}`,
          path: rawPath,
          relativePath: rel,
          name: fileBaseName(rel),
          kind: "displayed",
          toolName: "open_file",
        });
        if (this.latestSnapshot) this.updateSnapshot(this.latestSnapshot);
      }
      this.paneView.setPendingSelection({ imagePath: rawPath });
      const flushed = this.expand("files");
      if (!flushed) this.paneView.openImage(rawPath);
      return;
    }

    const kind: "code" | "markdown" = isMarkdownPathOrName(rawPath) ? "markdown" : "code";
    const key = rawPath.toLowerCase();
    if (!this.adHocFiles.has(key)) {
      this.adHocFiles.set(key, {
        id: `${kind}::${key}`,
        path: rawPath,
        relativePath: rel,
        dir: fileParentDir(rel),
        name: fileBaseName(rel),
        kind,
        source: "mentioned",
      });
      if (this.latestSnapshot) this.updateSnapshot(this.latestSnapshot);
    }
    this.paneView.setPendingSelection(
      kind === "markdown" ? { mdPath: rawPath } : { filePath: rawPath },
    );
    const flushed = this.expand("files");
    if (!flushed) this.paneView.openFile(rawPath, kind);
  }

  openDemo(toolCallId: string): void {
    if (this.destroyed) return;
    this.paneView.setPendingSelection({ demoId: toolCallId });
    const flushed = this.expand("browser");
    if (!flushed) this.paneView.openDemo(toolCallId);
  }

  openBrowserUrl(url: string): void {
    if (this.destroyed) return;
    const flushed = this.expand("browser");
    if (!flushed) this.paneView.openBrowserUrl(url);
    else this.paneView.openBrowserUrl(url);
  }

  openReference(url: string): void {
    if (this.destroyed) return;
    this.paneView.setPendingSelection({ refUrl: url });
    const flushed = this.expand("overview");
    if (!flushed) this.paneView.openReference(url);
  }

  openPluginPane(req: PluginPaneOpenRequest): void {
    if (this.destroyed) return;
    if (this.shellView.root.classList.contains("is-dev-mode")) return;
    if (!this.expanded) {
      this.expanded = true;
      this.dock.setVisible(false);
      this.shellView.setThirdPaneBasisPct(this.basisPct);
      this.shellView.setThirdPaneOpen(true);
      this.paneView.setVisible(true);
    }
    this.paneView.openPluginPane(req);
  }

  closePluginPanes(pluginDir: string): void {
    if (this.destroyed) return;
    this.paneView.closePluginPanes(pluginDir);
  }

  notifyPluginToolUpdate(update: {
    registryName: string;
    toolInput?: Record<string, unknown>;
    toolResult?: unknown;
  }): void {
    if (this.destroyed) return;
    this.paneView.notifyPluginToolUpdate(update);
  }

  private setBasisPct(next: number): void {
    const clamped = Math.min(MAX_BASIS_PCT, Math.max(MIN_BASIS_PCT, next));
    this.basisPct = clamped;
    this.shellView.setThirdPaneBasisPct(clamped);
    saveBasisPct(clamped);
  }

  private readonly handleResizePointerDown = (event: PointerEvent): void => {
    if (this.destroyed || !this.expanded || event.button !== 0) return;
    event.preventDefault();
    this.dragging = true;
    this.activePointerId = event.pointerId;
    this.shellView.setThirdPaneResizeDragging(true);
    try {
      this.shellView.thirdPaneResizeHandle.setPointerCapture?.(event.pointerId);
    } catch {
    }
    window.addEventListener("pointermove", this.handleResizePointerMove);
    window.addEventListener("pointerup", this.handleResizePointerUp);
    window.addEventListener("pointercancel", this.handleResizePointerUp);
  };

  private readonly handleResizePointerMove = (event: PointerEvent): void => {
    if (!this.dragging || this.destroyed) return;
    const rowRect = this.shellView.workspaceRow.getBoundingClientRect();
    if (rowRect.width <= 0) return;
    const rawPx = rowRect.right - event.clientX;
    if (rawPx < COLLAPSE_THRESHOLD_PX) {
      this.minimize();
      return;
    }
    const usable = Math.max(1, rowRect.width - PANE_GAP_PX);
    const pct = (rawPx / usable) * 100;
    this.setBasisPct(pct);
  };

  private readonly handleResizePointerUp = (): void => {
    this.finishResizeDrag();
  };

  private finishResizeDrag(): void {
    if (!this.dragging) return;
    this.dragging = false;
    const pointerId = this.activePointerId;
    this.activePointerId = null;
    if (pointerId !== null) {
      try {
        this.shellView.thirdPaneResizeHandle.releasePointerCapture?.(pointerId);
      } catch {
      }
    }
    window.removeEventListener("pointermove", this.handleResizePointerMove);
    window.removeEventListener("pointerup", this.handleResizePointerUp);
    window.removeEventListener("pointercancel", this.handleResizePointerUp);
    this.shellView.setThirdPaneResizeDragging(false);
  }

  private readonly handleResizeDblClick = (): void => {
    if (this.destroyed || !this.expanded) return;
    this.setBasisPct(DEFAULT_BASIS_PCT);
  };

  private readonly handleResizeKeyDown = (event: KeyboardEvent): void => {
    if (this.destroyed || !this.expanded) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      this.setBasisPct(this.basisPct + 2);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      this.setBasisPct(this.basisPct - 2);
    } else if (event.key === "Home") {
      event.preventDefault();
      this.setBasisPct(MAX_BASIS_PCT);
    } else if (event.key === "End") {
      event.preventDefault();
      this.setBasisPct(MIN_BASIS_PCT);
    } else if (event.key === "Escape") {
      event.preventDefault();
      this.minimize();
    }
  };

  private syncPluginDockEntries(pruneOpenTabs: boolean): void {
    if (this.destroyed) return;
    const plugins = getCachedPlugins();
    this.dock.setPluginEntries(collectPluginDockEntries(plugins, this.workspaceId));
    const paneRequests = collectPluginPaneRequests(plugins, this.workspaceId);
    if (pruneOpenTabs) {
      const allowedDirs = new Set(
        plugins
          .filter((plugin) => isPluginAllowedInWorkspace(plugin, this.workspaceId))
          .map((plugin) => plugin.dir),
      );
      this.paneView.syncPluginTabs(paneRequests, allowedDirs);
    } else {
      this.paneView.syncPluginTabs(paneRequests);
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.unsubPluginRegistry();
    this.finishResizeDrag();
    this.themeObserver?.disconnect();
    this.shellView.thirdPaneResizeHandle.removeEventListener("pointerdown", this.handleResizePointerDown);
    this.shellView.thirdPaneResizeHandle.removeEventListener("dblclick", this.handleResizeDblClick);
    this.shellView.thirdPaneResizeHandle.removeEventListener("keydown", this.handleResizeKeyDown);
    this.shellView.setThirdPaneOpen(false, { immediate: true });
    this.shellView.thirdPaneSlot.replaceChildren();
    this.dock.destroy();
    this.paneView.destroy();
    this.adHocFiles.clear();
    this.adHocImages.clear();
    this.fileExistsCache.clear();
  }
}
