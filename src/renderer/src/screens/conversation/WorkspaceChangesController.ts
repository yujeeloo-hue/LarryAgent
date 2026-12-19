import { buildHunkLineDiff } from "./cards/buildHunkDiff.js";
import { createDiffLinedFileView } from "./cards/DiffLinedFileView.js";
import { createSideBySideFileView } from "./cards/SideBySideDiffView.js";
import { pairSideBySideRows } from "./cards/sideBySidePair.js";
import { planChangesRail } from "./changesDiffRail.js";
import {
  WorkspaceChangesView,
  type WorkspaceChangesFileRow,
} from "./WorkspaceChangesView.js";
import type {
  TurnCheckpointFileAction,
  TurnCheckpointFileSummary,
} from "../../../../shared/turnCheckpoints.js";
import { t } from "../../../../i18n/t.js";

function checkpointActionToStatus(
  action: TurnCheckpointFileAction,
): WorkingTreeChangeStatus {
  if (action === "added") return "added";
  if (action === "deleted") return "deleted";
  if (action === "moved") return "renamed";
  return "modified";
}

function requireBridge() {
  const bridge = window.jellybot;
  if (!bridge) throw new Error("Larry Agent bridge is unavailable");
  return bridge;
}

function fileName(path: string): string {
  const parts = path.split(/[/\\]/);
  return parts[parts.length - 1] || path;
}

type TextDiff = {
  path: string;
  before: string;
  after: string;
  truncated: boolean;
};

const STACKED_LAYOUT_MAX_WIDTH = 686;

export class WorkspaceChangesController {
  private readonly view = new WorkspaceChangesView();
  private workspacePath = "";
  private files: WorkspaceChangesFileRow[] = [];
  private selectedPath = "";
  private pendingPath = "";
  private pendingPathKey = "";
  private checkpoint: { sessionId: string; turnAnchorMessageId: string } | null = null;
  private checkpointFilesByPath = new Map<string, TurnCheckpointFileSummary>();
  private unsubscribeCheckpoint: (() => void) | null = null;
  private listSeq = 0;
  private diffSeq = 0;
  private wired = false;
  private compareMode = true;
  private comparePreference: boolean | undefined;
  private lastTextDiff: TextDiff | null = null;

  private readonly updateCompareMode = (): void => {
    const split = this.comparePreference ?? !(window.innerWidth < STACKED_LAYOUT_MAX_WIDTH);
    if (this.compareMode === split) return;
    this.compareMode = split;
    this.view.setCompareActive(split);
    if (this.lastTextDiff) this.renderTextDiff(this.lastTextDiff);
  };

  private ensureWired(): void {
    if (this.wired) return;
    this.wired = true;
    this.view.onClose(() => {
      this.close();
    });
    this.view.onRefresh(() => {
      void this.refresh();
    });
    this.view.onCompareChange((split) => {
      this.comparePreference = split;
      this.updateCompareMode();
    });
    this.view.onSelect((path) => {
      void this.selectFile(path);
    });
    this.view.setRevealLabel(revealLabelForPlatform());
    this.view.onReveal((path) => {
      void this.revealFile(path);
    });
    this.unsubscribeCheckpoint =
      window.jellybot?.onTurnCheckpointChanged?.((event) => {
        if (
          this.checkpoint &&
          event.sessionId === this.checkpoint.sessionId &&
          event.turnAnchorMessageId === this.checkpoint.turnAnchorMessageId
        ) {
          void this.refreshCheckpoint();
        }
      }) ?? null;
  }

  mount(host: HTMLElement, captionGroup?: HTMLElement | null): void {
    this.ensureWired();
    this.view.mount(host, captionGroup);
    this.updateCompareMode();
    window.addEventListener("resize", this.updateCompareMode);
  }

  /** `selectPath` lets a caller (e.g. a double-clicked commit row) open on one file. */
  setWorkspacePath(
    workspacePath: string,
    options?: {
      selectPath?: string;
      checkpoint?: {
        sessionId: string;
        turnAnchorMessageId: string;
        pathKey?: string;
      } | null;
    },
  ): void {
    this.ensureWired();
    this.diffSeq += 1;
    this.workspacePath = workspacePath.trim();
    this.checkpoint = options?.checkpoint
      ? {
          sessionId: options.checkpoint.sessionId,
          turnAnchorMessageId: options.checkpoint.turnAnchorMessageId,
        }
      : null;
    this.checkpointFilesByPath.clear();
    this.files = [];
    this.selectedPath = "";
    this.pendingPath = (options?.selectPath ?? "").trim();
    this.pendingPathKey = (options?.checkpoint?.pathKey ?? "").trim();
    this.lastTextDiff = null;
    this.view.setFiles(this.files, "");
    this.view.setPreviewLoading();
    void this.refresh();
  }

  close(): void {
    this.listSeq += 1;
    this.diffSeq += 1;
    this.unsubscribeCheckpoint?.();
    this.unsubscribeCheckpoint = null;
    this.wired = false;
    window.removeEventListener("resize", this.updateCompareMode);
    this.view.unmount();
    const bridge = window.jellybot;
    if (bridge?.closeWorkspaceChangesWindow) {
      void bridge.closeWorkspaceChangesWindow();
      return;
    }
    window.close();
  }

  private async refreshCheckpoint(): Promise<void> {
    if (!this.checkpoint) return;
    await this.refresh();
  }

  async refresh(): Promise<void> {
    const seq = ++this.listSeq;
    const path = this.workspacePath;
    if (!path) {
      this.files = [];
      this.selectedPath = "";
      this.view.setFiles([], "");
      this.view.setPreviewMessage(t("No workspace path."));
      return;
    }

    this.view.setBusy(true);
    try {
      const checkpoint = this.checkpoint;
      if (checkpoint) {
        const bridge = requireBridge();
        const summary = bridge.getTurnCheckpoint
          ? await bridge.getTurnCheckpoint(
              checkpoint.sessionId,
              checkpoint.turnAnchorMessageId,
            )
          : null;
        if (seq !== this.listSeq) return;
        this.checkpointFilesByPath.clear();
        const usedPaths = new Set<string>();
        this.files = (summary?.files ?? []).map((f) => {
          const rowPath = usedPaths.has(f.relativePath)
            ? f.displayPath
            : f.relativePath;
          usedPaths.add(rowPath);
          this.checkpointFilesByPath.set(rowPath, f);
          return {
            path: rowPath,
            ...(f.movedFromRelative
              ? { pathSubtitle: `${f.movedFromRelative} → ${f.relativePath}` }
              : {}),
            name: f.name,
            status: checkpointActionToStatus(f.action),
            insertions: f.insertions,
            deletions: f.deletions,
            binary: f.binary,
            reverted: f.status === "reverted",
            revealDisabled: !f.existsOnDisk,
            tooLarge: f.skipReason === "too_large",
          };
        });
        if (this.pendingPathKey) {
          const wantedKey = this.pendingPathKey;
          this.pendingPathKey = "";
          for (const [rowPath, entry] of this.checkpointFilesByPath) {
            if (entry.pathKey === wantedKey) {
              this.selectedPath = rowPath;
              break;
            }
          }
        }
      } else {
        const result = await requireBridge().listWorkingTreeChanges(path);
        if (seq !== this.listSeq) return;
        this.checkpointFilesByPath.clear();
        this.files = (result.files ?? []).map((f) => ({
          path: f.path,
          name: fileName(f.path),
          status: f.status,
          insertions: f.insertions,
          deletions: f.deletions,
          binary: f.binary,
        }));
      }

      if (
        this.selectedPath &&
        !this.files.some((f) => f.path === this.selectedPath)
      ) {
        this.selectedPath = "";
      }
      if (this.pendingPath) {
        const wanted = this.pendingPath;
        this.pendingPath = "";
        if (this.files.some((f) => f.path === wanted)) this.selectedPath = wanted;
      }
      if (!this.selectedPath && this.files.length > 0) {
        this.selectedPath = this.files[0]!.path;
      }

      if (this.files.length === 0) {
        this.diffSeq += 1;
        this.lastTextDiff = null;
        this.view.setFiles(this.files, "");
        this.view.setPreviewMessage(t("No changes."));
        return;
      }

      if (this.selectedPath) {
        await this.selectFile(this.selectedPath);
      }
    } catch (err) {
      if (seq !== this.listSeq) return;
      console.error("[changes] list failed", err);
      this.diffSeq += 1;
      this.lastTextDiff = null;
      this.files = [];
      this.selectedPath = "";
      this.view.setFiles([], "");
      this.view.setPreviewMessage(
        err instanceof Error ? err.message : t("Failed to load changes"),
        true,
      );
    } finally {
      if (seq === this.listSeq) {
        this.view.setBusy(false);
      }
    }
  }

  private async selectFile(relativePath: string): Promise<void> {
    this.selectedPath = relativePath;
    this.view.setFiles(this.files, relativePath);
    this.view.setPreviewLoading();

    const seq = ++this.diffSeq;
    const workspacePath = this.workspacePath;
    const row = this.files.find((f) => f.path === relativePath);
    this.lastTextDiff = null;

    if (row?.tooLarge) {
      this.view.setPreviewMessage(t("File exceeds 10 MB — diff preview unavailable."));
      return;
    }

    if (row?.binary) {
      this.view.setPreviewMessage(t("Binary file — diff preview unavailable."));
      return;
    }

    try {
      const checkpoint = this.checkpoint;
      if (checkpoint) {
        const entry = this.checkpointFilesByPath.get(relativePath);
        const bridge = requireBridge();
        if (!entry || !bridge.getTurnCheckpointDiff) {
          this.view.setPreviewMessage(t("Snapshot unavailable."));
          return;
        }
        const diff = await bridge.getTurnCheckpointDiff(
          checkpoint.sessionId,
          checkpoint.turnAnchorMessageId,
          entry.pathKey,
        );
        if (seq !== this.diffSeq) return;
        if (diff.tooLarge) {
          this.view.setPreviewMessage(t("File exceeds 10 MB — diff preview unavailable."));
          return;
        }
        if (diff.missing) {
          this.view.setPreviewMessage(t("Snapshot unavailable."));
          return;
        }
        if (diff.binary) {
          this.view.setPreviewMessage(t("Binary file — diff preview unavailable."));
          return;
        }
        if (!diff.before && !diff.after) {
          this.view.setPreviewMessage(t("No text content to preview."));
          return;
        }
        this.lastTextDiff = {
          path: relativePath,
          before: diff.before,
          after: diff.after,
          truncated: diff.truncated,
        };
        this.renderTextDiff(this.lastTextDiff);
        return;
      }

      const diff = await requireBridge().getWorkingTreePathDiff(
        workspacePath,
        relativePath,
      );
      if (seq !== this.diffSeq) return;

      if (diff.binary) {
        this.view.setPreviewMessage(t("Binary file — diff preview unavailable."));
        return;
      }

      if (!diff.before && !diff.after) {
        this.view.setPreviewMessage(t("No text content to preview."));
        return;
      }

      this.lastTextDiff = {
        path: relativePath,
        before: diff.before,
        after: diff.after,
        truncated: diff.truncated,
      };
      this.renderTextDiff(this.lastTextDiff);
    } catch (err) {
      if (seq !== this.diffSeq) return;
      console.error("[changes] pathDiff failed", err);
      this.view.setPreviewMessage(
        err instanceof Error ? err.message : t("Failed to load diff"),
        true,
      );
    }
  }

  private renderTextDiff(diff: TextDiff): void {
    const lines = buildHunkLineDiff(diff.before, diff.after);
    const el = this.compareMode
      ? createSideBySideFileView(lines, { pathOrName: diff.path, foldUnchanged: false })
      : createDiffLinedFileView(lines, { pathOrName: diff.path });
    const notice = diff.truncated
      ? t("Diff preview reached its size limit.")
      : undefined;
    this.view.setPreviewDiff(el, notice);
    this.view.setPreviewRail(planChangesRail(pairSideBySideRows(lines)));
  }

  private async revealFile(relativePath: string): Promise<void> {
    if (this.checkpoint) {
      const entry = this.checkpointFilesByPath.get(relativePath);
      if (!entry || !entry.existsOnDisk) return;
      try {
        await requireBridge().showItemInFolder(entry.displayPath);
      } catch (err) {
        console.error("[changes] showItemInFolder failed", err);
      }
      return;
    }
    const root = this.workspacePath;
    const rel = relativePath.trim().replace(/\\/g, "/");
    if (!root || !rel || rel.startsWith("/")) return;
    try {
      await requireBridge().showItemInFolder(
        joinWorkspaceFilePath(root, rel),
      );
    } catch (err) {
      console.error("[changes] showItemInFolder failed", err);
    }
  }
}

function revealLabelForPlatform(): string {
  const platform = window.jellybot?.platform ?? "";
  if (platform === "darwin") return t("Reveal in Finder");
  if (platform === "win32") return t("Show in Explorer");
  return t("Show in Folder");
}

function joinWorkspaceFilePath(root: string, relativePath: string): string {
  const base = root.replace(/[\\/]+$/, "");
  const rel = relativePath.replace(/^\/+/, "");
  const win = base.includes("\\");
  return `${base}${win ? "\\" : "/"}${win ? rel.split("/").join("\\") : rel}`;
}
