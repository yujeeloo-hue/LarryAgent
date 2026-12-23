import { trackPaneResizeGrips } from "../../ui/paneResizeGrip.js";
import {
  createDiffModeSegmentedControl,
  type DiffModeSegmentedControl,
} from "../../ui/diffModeSegmentedControl.js";
import { reconcileKeyedChildren } from "../../ui/reconcileKeyedChildren.js";
import { mountChangesRail } from "./changesDiffRail.js";
import type { ChangesRailBinding, ChangesRailHunk } from "./changesDiffRail.js";
import "./cards/content-cards.css";
import "./workspace-changes.css";
import { t } from "../../../../i18n/t.js";

export type WorkspaceChangesFileRow = {
  path: string;
  pathSubtitle?: string;
  name: string;
  status: WorkingTreeChangeStatus;
  insertions: number;
  deletions: number;
  binary: boolean;
  reverted?: boolean;
  revealDisabled?: boolean;
  tooLarge?: boolean;
};

const LIST_WIDTH_KEY = "workspace-changes-list-width";
const LIST_WIDTH_DEFAULT = 244;
const LIST_WIDTH_MIN = 200;
const LIST_WIDTH_MAX = 560;
const STATUS_MARK: Record<WorkingTreeChangeStatus, string> = {
  added: "A",
  deleted: "D",
  modified: "M",
  renamed: "R",
  copied: "C",
  untracked: "?",
};

export class WorkspaceChangesView {
  readonly root: HTMLElement;
  readonly refreshButton: HTMLButtonElement;
  readonly revealButton: HTMLButtonElement;
  private readonly titlebar: HTMLElement;
  private readonly diffModeControl: DiffModeSegmentedControl;
  private readonly resizeHandle: HTMLElement;
  private readonly listHost: HTMLElement;
  private readonly previewTitleEl: HTMLElement;
  private readonly previewDirectory: HTMLElement;
  private readonly previewName: HTMLElement;
  private readonly previewTotals: HTMLElement;
  private readonly previewAdded: HTMLElement;
  private readonly previewDeleted: HTMLElement;
  private readonly previewKind: HTMLElement;
  private readonly previewBody: HTMLElement;
  private readonly railHost: HTMLElement;
  private rail: ChangesRailBinding | null = null;
  private selectHandler: ((path: string) => void) | undefined;
  private closeHandler: (() => void) | undefined;
  private refreshHandler: (() => void) | undefined;
  private compareHandler: ((split: boolean) => void) | undefined;
  private revealHandler: ((path: string) => void) | undefined;
  private revealLabel = "Reveal in Finder";
  private ctxMenu: HTMLElement | null = null;
  private ctxCleanup: (() => void) | null = null;
  private selectedPath = "";
  private files: readonly WorkspaceChangesFileRow[] | null = null;
  private readonly rows = new Map<string, HTMLButtonElement>();
  private keyHandler: ((event: KeyboardEvent) => void) | null = null;
  private listWidth = LIST_WIDTH_DEFAULT;
  private resizeCleanup: (() => void) | null = null;

  constructor() {
    this.root = document.createElement("div");
    this.root.className = "workspace-changes-panel";
    this.root.setAttribute("role", "main");

    this.titlebar = document.createElement("header");
    this.titlebar.className = "workspace-changes-titlebar";
    const title = document.createElement("h1");
    title.textContent = t("Changes");
    this.titlebar.append(title);

    const columns = document.createElement("div");
    columns.className = "workspace-changes-columns";

    const listSection = document.createElement("section");
    listSection.className =
      "workspace-changes-section workspace-changes-section-list";
    listSection.setAttribute("aria-labelledby", "workspace-changes-files-title");

    const listChrome = document.createElement("header");
    listChrome.className =
      "workspace-changes-chrome workspace-changes-chrome-list";
    const listTitle = document.createElement("h2");
    listTitle.id = "workspace-changes-files-title";
    listTitle.textContent = t("Changed files");
    listChrome.append(listTitle);

    this.listHost = document.createElement("div");
    this.listHost.className = "workspace-changes-list";
    listSection.append(listChrome, this.listHost);

    this.resizeHandle = document.createElement("div");
    this.resizeHandle.className = "workspace-changes-resize pane-resize-grip";
    this.resizeHandle.setAttribute("role", "separator");
    this.resizeHandle.setAttribute("aria-orientation", "vertical");
    this.resizeHandle.setAttribute("aria-label", t("Resize panels"));
    this.resizeHandle.title = t("Drag to resize · Double-click to reset");
    this.resizeHandle.tabIndex = 0;

    const previewSection = document.createElement("section");
    previewSection.className =
      "workspace-changes-section workspace-changes-section-preview";

    previewSection.setAttribute("aria-labelledby", "workspace-changes-diff-title");
    const previewChrome = document.createElement("header");
    previewChrome.className =
      "workspace-changes-chrome workspace-changes-chrome-preview";
    this.previewTitleEl = document.createElement("h2");
    this.previewTitleEl.id = "workspace-changes-diff-title";
    this.previewTitleEl.className = "workspace-changes-preview-filename";
    const directory = document.createElement("span");
    directory.className = "workspace-changes-preview-directory";
    this.previewDirectory = document.createElement("bdi");
    this.previewDirectory.dir = "ltr";
    directory.append(this.previewDirectory);
    this.previewName = document.createElement("span");
    this.previewName.className = "workspace-changes-preview-name";
    this.previewTitleEl.append(directory, this.previewName);

    this.previewTotals = document.createElement("span");
    this.previewTotals.className = "workspace-changes-diff";
    this.previewTotals.setAttribute("role", "group");
    this.previewTotals.setAttribute("aria-label", t("Lines added and deleted"));
    this.previewAdded = document.createElement("span");
    this.previewAdded.className = "workspace-changes-diff-ins";
    this.previewDeleted = document.createElement("span");
    this.previewDeleted.className = "workspace-changes-diff-del";
    this.previewTotals.append(this.previewAdded, this.previewDeleted);
    this.previewKind = document.createElement("span");
    this.previewKind.className = "workspace-changes-preview-kind";
    this.setPreviewFile(undefined);

    this.revealButton = toolbarButton(t("Reveal"));
    this.setRevealLabel(t("Reveal in Finder"));
    this.revealButton.disabled = true;
    this.revealButton.addEventListener("click", () => {
      if (this.selectedPath) this.revealHandler?.(this.selectedPath);
    });

    this.diffModeControl = createDiffModeSegmentedControl({
      mode: "split",
      onChange: (mode) => this.compareHandler?.(mode === "split"),
    });
    this.setCompareActive(true);
    this.setCompareAvailable(false);

    this.refreshButton = toolbarButton(t("Refresh"));
    this.refreshButton.addEventListener("click", () => {
      this.refreshHandler?.();
    });

    const previewActions = document.createElement("div");
    previewActions.className = "workspace-changes-chrome-actions";
    previewActions.setAttribute("role", "group");
    previewActions.setAttribute("aria-label", t("Diff controls"));
    previewActions.append(this.revealButton, this.refreshButton, this.diffModeControl.root);
    previewChrome.append(this.previewTitleEl, this.previewTotals, this.previewKind, previewActions);

    this.previewBody = document.createElement("div");
    this.previewBody.className = "workspace-changes-preview-body";
    this.previewBody.tabIndex = 0;
    const empty = document.createElement("p");
    empty.className = "workspace-changes-empty";
    empty.textContent = t("Select a file to preview its diff.");
    this.previewBody.append(empty);

    this.railHost = document.createElement("div");
    this.railHost.className = "workspace-changes-rail";
    this.railHost.hidden = true;

    const previewMain = document.createElement("div");
    previewMain.className = "workspace-changes-preview-main";
    previewMain.setAttribute("data-dark-island", "");
    previewMain.append(this.previewBody, this.railHost);

    previewSection.append(previewChrome, previewMain);

    columns.append(listSection, this.resizeHandle, previewSection);
    this.root.append(this.titlebar, columns);

    this.listWidth = loadListWidth();
    this.applyListWidth(this.listWidth);
    this.bindResize();
    // The changes window has no app shell, so the grip tracks its own pointer.
    trackPaneResizeGrips(this.root);
  }

  onSelect(handler: (path: string) => void): void {
    this.selectHandler = handler;
  }

  onClose(handler: () => void): void {
    this.closeHandler = handler;
  }

  onRefresh(handler: () => void): void {
    this.refreshHandler = handler;
  }

  onCompareChange(handler: (split: boolean) => void): void {
    this.compareHandler = handler;
  }

  onReveal(handler: (path: string) => void): void {
    this.revealHandler = handler;
  }

  setRevealLabel(label: string): void {
    this.revealLabel = label;
    this.revealButton.title = label;
    this.revealButton.setAttribute("aria-label", label);
  }

  setCompareActive(active: boolean): void {
    this.diffModeControl.setActive(active ? "split" : "unified");
  }

  setCompareAvailable(available: boolean): void {
    this.diffModeControl.setAvailable(available);
  }

  mount(host: HTMLElement, captionGroup?: HTMLElement | null): void {
    if (captionGroup) this.titlebar.append(captionGroup);
    host.replaceChildren(this.root);
    if (!this.keyHandler) {
      this.keyHandler = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
          event.preventDefault();
          if (this.ctxMenu) {
            this.closeRowMenu();
            return;
          }
          this.closeHandler?.();
        }
      };
      window.addEventListener("keydown", this.keyHandler);
    }
  }

  unmount(): void {
    if (this.keyHandler) {
      window.removeEventListener("keydown", this.keyHandler);
      this.keyHandler = null;
    }
    this.closeRowMenu();
    this.rail?.dispose();
    this.rail = null;
    this.resizeCleanup?.();
    this.resizeCleanup = null;
    this.root.remove();
  }

  setBusy(busy: boolean): void {
    this.refreshButton.disabled = busy;
    this.refreshButton.setAttribute("aria-busy", String(busy));
  }

  setFiles(files: readonly WorkspaceChangesFileRow[], selectedPath: string): void {
    const previousPath = this.selectedPath;
    this.selectedPath = selectedPath;
    const selectedRow = files.find((f) => f.path === selectedPath);
    this.revealButton.disabled = !selectedRow || !canReveal(selectedRow);
    this.setPreviewFile(selectedRow);
    this.closeRowMenu();

    if (this.files === files) {
      this.updateRowSelection(previousPath);
      this.updateRowSelection(selectedPath);
      return;
    }
    this.files = files;
    this.rows.clear();

    const buildFileRow = (file: WorkspaceChangesFileRow): HTMLButtonElement => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "workspace-changes-row";
      if (file.reverted) row.classList.add("is-reverted");
      const status = statusLabel(file.status);
      const label = file.reverted ? `${status}, ${t("Reverted")}` : status;
      row.title = `${file.pathSubtitle ?? file.path} · ${label}`;
      row.setAttribute("aria-label", row.title);

      const meta = document.createElement("div");
      meta.className = "workspace-changes-row-meta";

      const name = document.createElement("span");
      name.className = "workspace-changes-row-name";
      name.textContent = file.name;

      const mark = document.createElement("span");
      mark.className = `workspace-changes-status is-${file.status}`;
      mark.textContent = STATUS_MARK[file.status];
      mark.setAttribute("aria-hidden", "true");

      const stats = createRowStats(file);

      const path = document.createElement("span");
      path.className = "workspace-changes-row-path";
      const end = Math.max(file.path.lastIndexOf("/"), file.path.lastIndexOf("\\"));
      path.textContent = file.pathSubtitle ?? (end > 0 ? file.path.slice(0, end) : "");
      const kind = filePreviewKind(file);
      if (kind) {
        path.textContent = path.textContent ? `${path.textContent} · ${kind}` : kind;
        row.setAttribute("aria-label", `${row.title} · ${kind}`);
      }

      meta.append(name, path);
      row.append(meta, ...(stats ? [stats] : []), mark);
      row.addEventListener("click", () => this.selectHandler?.(file.path));
      row.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        this.openRowMenu(file.path, event, !canReveal(file));
      });
      return row;
    };

    reconcileKeyedChildren(this.listHost, files, {
      key: (file) => file.path,
      signature: (file) =>
        `${file.name}|${file.pathSubtitle ?? ""}|${file.status}|${file.reverted ? 1 : 0}|${file.revealDisabled ? 1 : 0}|${file.insertions}:${file.deletions}:${file.binary ? 1 : 0}|${file.path === selectedPath ? 1 : 0}`,
      create: (file) => {
        const row = buildFileRow(file);
        this.rows.set(file.path, row);
        this.updateRowSelection(file.path);
        return row;
      },
      update: (row, file) => {
        const fresh = buildFileRow(file);
        row.className = fresh.className;
        row.title = fresh.title;
        row.setAttribute("aria-label", fresh.getAttribute("aria-label") ?? "");
        row.replaceChildren(...Array.from(fresh.childNodes));
        this.rows.set(file.path, row as HTMLButtonElement);
        this.updateRowSelection(file.path);
      },
      empty: {
        key: "no-changes",
        create: () => {
          const empty = document.createElement("p");
          empty.className = "workspace-changes-empty";
          empty.textContent = t("No changes.");
          return empty;
        },
      },
    });
    for (const child of Array.from(this.listHost.children)) {
      if (child.tagName === "BUTTON") {
        const btn = child as HTMLButtonElement;
        const file = files.find((f) => btn.title.startsWith(`${f.pathSubtitle ?? f.path} · `));
        if (file) {
          this.rows.set(file.path, btn);
          this.updateRowSelection(file.path);
        }
      }
    }
    this.rows.get(selectedPath)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }

  private updateRowSelection(path: string): void {
    const row = this.rows.get(path);
    if (!row) return;
    const selected = path === this.selectedPath;
    row.classList.toggle("is-selected", selected);
    row.setAttribute("aria-pressed", String(selected));
  }

  private openRowMenu(
    relativePath: string,
    event: MouseEvent,
    revealDisabled = false,
  ): void {
    this.closeRowMenu();
    const menu = document.createElement("div");
    menu.className = "workspace-changes-ctx-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", t("File actions"));

    const reveal = document.createElement("button");
    reveal.type = "button";
    reveal.className = "workspace-changes-ctx-item";
    reveal.setAttribute("role", "menuitem");
    reveal.textContent = this.revealLabel;
    reveal.disabled = revealDisabled;
    reveal.addEventListener("click", () => {
      if (revealDisabled) return;
      this.closeRowMenu();
      this.revealHandler?.(relativePath);
    });

    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "workspace-changes-ctx-item";
    copy.setAttribute("role", "menuitem");
    copy.textContent = t("Copy Relative Path");
    copy.addEventListener("click", () => {
      this.closeRowMenu();
      try {
        void navigator.clipboard?.writeText(relativePath);
      } catch {
      }
    });

    const sep = document.createElement("div");
    sep.className = "workspace-changes-ctx-sep";
    menu.append(reveal, sep, copy);
    document.body.append(menu);
    this.ctxMenu = menu;

    const x = Number.isFinite(event.clientX) ? event.clientX : 8;
    const y = Number.isFinite(event.clientY) ? event.clientY : 8;
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))}px`;

    const onDown = (e: PointerEvent): void => {
      if (!menu.contains(e.target as Node)) this.closeRowMenu();
    };
    menu.addEventListener("pointerdown", (e) => e.stopPropagation(), true);
    window.addEventListener("pointerdown", onDown, true);
    this.ctxCleanup = () => {
      window.removeEventListener("pointerdown", onDown, true);
    };
  }

  private closeRowMenu(): void {
    this.ctxCleanup?.();
    this.ctxCleanup = null;
    this.ctxMenu?.remove();
    this.ctxMenu = null;
  }

  private setPreviewFile(file: WorkspaceChangesFileRow | undefined): void {
    const path = file?.path ?? "";
    const end = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    this.previewDirectory.textContent = path.slice(0, end + 1);
    this.previewName.textContent = file?.name ?? t("Diff");
    this.previewTitleEl.title = file?.pathSubtitle ?? path;
    const kind = file ? filePreviewKind(file) : "";
    this.previewKind.textContent = kind;
    this.previewKind.hidden = !kind;
    this.previewTotals.hidden = !file || Boolean(kind);
    this.previewAdded.textContent = file ? `+${file.insertions}` : "";
    this.previewDeleted.textContent = file ? `−${file.deletions}` : "";
  }

  setPreviewLoading(): void {
    this.setCompareAvailable(false);
    this.previewBody.replaceChildren();
    this.previewBody.scrollTop = 0;
    const status = document.createElement("p");
    status.className = "workspace-changes-empty";
    status.textContent = t("Loading diff…");
    this.previewBody.append(status);
    this.setPreviewRail(null);
  }

  setPreviewMessage(message: string, isError = false): void {
    this.setCompareAvailable(false);
    this.previewBody.replaceChildren();
    const status = document.createElement("p");
    status.className = `workspace-changes-empty${isError ? " is-error" : ""}`;
    status.textContent = message;
    this.previewBody.append(status);
    this.setPreviewRail(null);
  }

  setPreviewDiff(content: HTMLElement, notice?: string): void {
    this.setCompareAvailable(true);
    this.previewBody.replaceChildren();
    if (notice) {
      const note = document.createElement("p");
      note.className = "workspace-changes-notice";
      note.textContent = notice;
      this.previewBody.append(note);
    }
    this.previewBody.append(content);
  }

  setPreviewRail(hunks: readonly ChangesRailHunk[] | null): void {
    if (!hunks || hunks.length === 0) {
      this.rail?.render([]);
      this.railHost.hidden = true;
      return;
    }
    this.rail ??= mountChangesRail({
      rail: this.railHost,
      scroller: this.previewBody,
      getRowsHost: () => this.previewBody.querySelector(".tool-file-sbs, .tool-file-diff"),
    });
    this.railHost.hidden = false;
    this.rail.render(hunks);
  }

  getSelectedPath(): string {
    return this.selectedPath;
  }

  private maxListWidth(): number {
    const windowWidth = window.innerWidth || LIST_WIDTH_MAX + 360;
    return Math.max(LIST_WIDTH_MIN, Math.min(LIST_WIDTH_MAX, windowWidth - 360));
  }

  private applyListWidth(px: number): void {
    const max = this.maxListWidth();
    const clamped = Math.max(LIST_WIDTH_MIN, Math.min(max, px));
    this.listWidth = clamped;
    this.root.style.setProperty("--changes-list-width", `${clamped}px`);
    this.resizeHandle.setAttribute("aria-valuenow", String(Math.round(clamped)));
    this.resizeHandle.setAttribute("aria-valuemin", String(LIST_WIDTH_MIN));
    this.resizeHandle.setAttribute("aria-valuemax", String(max));
  }

  private setDragging(dragging: boolean): void {
    this.resizeHandle.classList.toggle("is-grip-dragging", dragging);
    this.root.classList.toggle("is-resizing", dragging);
  }

  private bindResize(): void {
    let startX = 0;
    let startWidth = 0;
    let pointerId: number | null = null;

    const onPointerMove = (event: PointerEvent): void => {
      if (pointerId == null || event.pointerId !== pointerId) return;
      const next = startWidth + (event.clientX - startX);
      this.applyListWidth(next);
    };

    const onPointerUp = (event: PointerEvent): void => {
      if (pointerId == null || event.pointerId !== pointerId) return;
      pointerId = null;
      this.setDragging(false);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      try {
        this.resizeHandle.releasePointerCapture(event.pointerId);
      } catch {
      }
      saveListWidth(this.listWidth);
    };

    const onPointerDown = (event: PointerEvent): void => {
      if (event.button !== 0) return;
      event.preventDefault();
      pointerId = event.pointerId;
      startX = event.clientX;
      startWidth = this.listWidth;
      this.setDragging(true);
      this.resizeHandle.setPointerCapture(event.pointerId);
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerUp);
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        const delta = event.key === "ArrowLeft" ? -16 : 16;
        this.applyListWidth(this.listWidth + delta);
        saveListWidth(this.listWidth);
      } else if (event.key === "Home") {
        event.preventDefault();
        this.applyListWidth(LIST_WIDTH_MIN);
        saveListWidth(this.listWidth);
      } else if (event.key === "End") {
        event.preventDefault();
        this.applyListWidth(LIST_WIDTH_MAX);
        saveListWidth(this.listWidth);
      }
    };

    const onDblClick = (): void => {
      this.applyListWidth(LIST_WIDTH_DEFAULT);
      saveListWidth(this.listWidth);
    };

    const onWindowResize = (): void => {
      if (pointerId === null) this.applyListWidth(loadListWidth());
    };

    this.resizeHandle.addEventListener("pointerdown", onPointerDown);
    this.resizeHandle.addEventListener("keydown", onKeyDown);
    this.resizeHandle.addEventListener("dblclick", onDblClick);
    window.addEventListener("resize", onWindowResize);

    this.resizeCleanup = () => {
      this.resizeHandle.removeEventListener("pointerdown", onPointerDown);
      this.resizeHandle.removeEventListener("keydown", onKeyDown);
      this.resizeHandle.removeEventListener("dblclick", onDblClick);
      window.removeEventListener("resize", onWindowResize);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
    };
  }
}

function toolbarButton(label: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "workspace-changes-toolbar-btn";
  button.textContent = label;
  return button;
}

function canReveal(file: WorkspaceChangesFileRow): boolean {
  return !(file.revealDisabled ?? file.status === "deleted");
}

function filePreviewKind(file: WorkspaceChangesFileRow): string {
  if (file.tooLarge) return "> 10 MB";
  return file.binary ? t("Binary") : "";
}

function createRowStats(file: WorkspaceChangesFileRow): HTMLElement | null {
  if (file.binary) return null;
  const insertions = Math.max(0, file.insertions);
  const deletions = Math.max(0, file.deletions);
  if (insertions === 0 && deletions === 0) return null;
  const stats = document.createElement("span");
  stats.className = "workspace-changes-row-stats";
  stats.setAttribute("aria-hidden", "true");
  if (insertions > 0) {
    const add = document.createElement("span");
    add.className = "is-add";
    add.textContent = `+${insertions}`;
    stats.append(add);
  }
  if (deletions > 0) {
    const del = document.createElement("span");
    del.className = "is-del";
    del.textContent = `−${deletions}`;
    stats.append(del);
  }
  return stats;
}

function loadListWidth(): number {
  try {
    const raw = localStorage.getItem(LIST_WIDTH_KEY);
    if (!raw) return LIST_WIDTH_DEFAULT;
    const n = Number(raw);
    if (!Number.isFinite(n)) return LIST_WIDTH_DEFAULT;
    return Math.max(LIST_WIDTH_MIN, Math.min(LIST_WIDTH_MAX, n));
  } catch {
    return LIST_WIDTH_DEFAULT;
  }
}

function saveListWidth(px: number): void {
  try {
    localStorage.setItem(LIST_WIDTH_KEY, String(Math.round(px)));
  } catch {
  }
}

function statusLabel(status: WorkingTreeChangeStatus): string {
  switch (status) {
    case "untracked":
      return t("Untracked");
    case "added":
      return t("Added");
    case "deleted":
      return t("Deleted");
    case "renamed":
      return t("Renamed");
    case "copied":
      return t("Copied");
    default:
      return t("Modified");
  }
}
