import type {
  TurnCheckpointFileSummary,
  TurnCheckpointSummary,
} from "../../../../../shared/turnCheckpoints.js";
import type { AppShellView } from "../../../shell/AppShellView.js";
import type { SessionPlan } from "../../../../../session/types.js";
import { isMarkdownPathOrName } from "../cards/codeHighlight.js";
import {
  isImageArtifactPath,
  toRelativeArtifactPath,
  type ArtifactFileItem,
  type ArtifactImageItem,
  type SessionArtifactsSnapshot,
} from "./collectSessionArtifacts.js";
import { ThirdPaneDockView, type ThirdPaneTabId } from "./ThirdPaneDockView.js";
import {
  currentDocumentIconTheme,
} from "./thirdPaneGlassIcons.js";
import { ThirdPaneView, type ThirdPaneViewCallbacks } from "./ThirdPaneView.js";

const STORAGE_KEY = "jellybot.agentThirdPaneRatio";
const DEFAULT_BASIS_PCT = 44;
const MIN_BASIS_PCT = 28;
const MAX_BASIS_PCT = 50;
const COLLAPSE_THRESHOLD_PX = 220;
const PANE_GAP_PX = 8;
const CLOSE_TRANSITION_MS = 210;

export type ThirdPaneControllerCallbacks = Omit<ThirdPaneViewCallbacks, "onMinimize">;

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
  private readonly dock: ThirdPaneDockView;
  private readonly paneView: ThirdPaneView;
  private readonly themeObserver: MutationObserver | null = null;
  private basisPct = readSavedBasisPct();
  private expanded = false;
  private dragging = false;
  private activePointerId: number | null = null;
  private latestSnapshot: SessionArtifactsSnapshot | null = null;
  private readonly adHocFiles = new Map<string, ArtifactFileItem>();
  private readonly adHocImages = new Map<string, ArtifactImageItem>();
  private destroyed = false;

  constructor(
    private readonly shellView: AppShellView,
    conversationRoot: HTMLElement,
    callbacks: ThirdPaneControllerCallbacks,
  ) {
    this.dock = new ThirdPaneDockView(conversationRoot, (tab) => {
      this.expand(tab);
    });
    this.paneView = new ThirdPaneView({
      ...callbacks,
      onMinimize: () => this.minimize(),
    });
    this.paneView.setVisible(false);

    this.shellView.thirdPaneSlot.replaceChildren(this.paneView.root);
    this.shellView.setThirdPaneBasisPct(this.basisPct);
    this.shellView.setThirdPaneOpen(false, { immediate: true });
    this.dock.setVisible(true);

    this.shellView.thirdPaneResizeHandle.addEventListener("pointerdown", this.handleResizePointerDown);
    this.shellView.thirdPaneResizeHandle.addEventListener("dblclick", this.handleResizeDblClick);
    this.shellView.thirdPaneResizeHandle.addEventListener("keydown", this.handleResizeKeyDown);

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

  updatePlan(plan: SessionPlan | null): void {
    if (!this.destroyed) this.dock.setPlan(plan);
  }

  updateSnapshot(snapshot: SessionArtifactsSnapshot): void {
    if (this.destroyed) return;
    this.latestSnapshot = snapshot;
    const merged = this.mergeAdHocArtifacts(snapshot);
    this.dock.setSnapshot(merged);
    this.paneView.setSnapshot(merged);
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
      const flushed = this.expand("images");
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
    const targetTab: ThirdPaneTabId = kind === "markdown" ? "markdown" : "files";
    this.paneView.setPendingSelection(
      kind === "markdown" ? { mdPath: rawPath } : { filePath: rawPath },
    );
    const flushed = this.expand(targetTab);
    if (!flushed) this.paneView.openFile(rawPath, kind);
  }

  openDemo(toolCallId: string): void {
    if (this.destroyed) return;
    this.paneView.setPendingSelection({ demoId: toolCallId });
    const flushed = this.expand("demo");
    if (!flushed) this.paneView.openDemo(toolCallId);
  }

  openReference(url: string): void {
    if (this.destroyed) return;
    this.paneView.setPendingSelection({ refUrl: url });
    const flushed = this.expand("references");
    if (!flushed) this.paneView.openReference(url);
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

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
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
  }
}
