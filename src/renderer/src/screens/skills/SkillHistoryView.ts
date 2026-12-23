import { FileText, History, RotateCcw, X } from "lucide";
import { createLucideIcon } from "../../ui/originalIcons.js";
import type { DiffLine } from "../conversation/cards/diffTypes.js";
import { createDiffLinedFileView } from "../conversation/cards/DiffLinedFileView.js";
import "../conversation/cards/content-cards.css";
import "./skill-dialog.css";
import "./skill-history.css";
import { t } from "../../../../i18n/t.js";

export type SkillHistoryRow = {
  revision: number;
  current: boolean;
  title: string;
  time: string;
  meta: string;
};

export type SkillHistoryDetail = {
  revision: number | null;
  current: boolean;
  stats: { added: number; removed: number } | null;
  reason?: string;
  fileCount?: number;
  diff: DiffLine[] | null;
  message?: string;
  canRestore: boolean;
};

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

export class SkillHistoryView {
  readonly root: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly countEl: HTMLElement;
  private readonly rowsEl: HTMLElement;
  private readonly revLabelEl: HTMLElement;
  private readonly statsEl: HTMLElement;
  private readonly addedEl: HTMLElement;
  private readonly removedEl: HTMLElement;
  private readonly noteEl: HTMLElement;
  private readonly noteTextEl: HTMLElement;
  private readonly noteFilesEl: HTMLElement;
  private readonly diffEl: HTMLElement;
  private readonly emptyEl: HTMLElement;
  private readonly emptyTitleEl: HTMLElement;
  private readonly emptyTextEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly restoreBtn: HTMLButtonElement;
  private rowsSignature = "";
  private lastDiffSig: string | null = null;
  private canRestore = false;
  private busy = false;
  private onSelect: ((revision: number) => void) | null = null;
  private onRestore: (() => void) | null = null;
  private onClose: (() => void) | null = null;
  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      this.onClose?.();
    }
  };

  constructor() {
    this.root = element("div", "skill-dialog-overlay");
    this.root.setAttribute("role", "presentation");
    this.root.addEventListener("click", (event) => {
      if (event.target === this.root) this.onClose?.();
    });

    const dialog = element("div", "skill-dialog skill-history-dialog");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "skill-history-title");

    const header = element("div", "skill-history-header");
    this.titleEl = element("h2", "skill-dialog-title");
    this.titleEl.id = "skill-history-title";
    const closeBtn = element("button", "skill-history-close");
    closeBtn.type = "button";
    closeBtn.title = t("Close");
    closeBtn.setAttribute("aria-label", t("Close"));
    closeBtn.append(createLucideIcon(X, { size: 14 }));
    closeBtn.addEventListener("click", () => this.onClose?.());
    header.append(this.titleEl, closeBtn);

    const grid = element("div", "skill-history-grid");

    const listPane = element("section", "skill-history-list-pane");
    const paneHeading = element("h3", "skill-history-pane-heading");
    this.countEl = element("span", "skill-history-count");
    this.countEl.setAttribute("aria-hidden", "true");
    paneHeading.append(document.createTextNode(t("Revisions")), this.countEl);
    this.rowsEl = element("div", "skill-history-rows");
    this.rowsEl.setAttribute("role", "listbox");
    this.rowsEl.setAttribute("aria-label", t("Revisions"));
    listPane.append(paneHeading, this.rowsEl);

    const detailPane = element("section", "skill-history-detail-pane");
    const toolbar = element("div", "skill-history-toolbar");
    const file = element("div", "skill-history-file");
    const fileName = element("span", "skill-history-file-name");
    fileName.textContent = "SKILL.md";
    this.revLabelEl = element("span", "skill-history-rev-label");
    file.append(createLucideIcon(FileText, { size: 14 }), this.revLabelEl, fileName);

    const toolbarMeta = element("div", "skill-history-toolbar-meta");
    this.statsEl = element("span", "skill-history-stats");
    this.statsEl.setAttribute("role", "group");
    this.statsEl.setAttribute("aria-label", t("Lines added and deleted"));
    this.addedEl = element("span", "ins");
    this.removedEl = element("span", "del");
    this.statsEl.append(this.addedEl, this.removedEl);
    this.restoreBtn = element("button", "skill-history-restore action-primary");
    this.restoreBtn.type = "button";
    this.restoreBtn.append(
      createLucideIcon(RotateCcw, { size: 13 }),
      document.createTextNode(t("Restore")),
    );
    this.restoreBtn.addEventListener("click", () => this.onRestore?.());
    toolbarMeta.append(this.statsEl, this.restoreBtn);
    toolbar.append(file, toolbarMeta);

    this.noteEl = element("p", "skill-history-detail-note");
    this.noteTextEl = element("span", "skill-history-note-text");
    this.noteFilesEl = element("span", "skill-history-note-files");
    this.noteEl.append(this.noteTextEl, this.noteFilesEl);
    this.noteEl.hidden = true;

    this.diffEl = element("div", "skill-history-diff-surface");
    this.diffEl.setAttribute("role", "region");
    this.diffEl.setAttribute("aria-label", "SKILL.md");

    this.emptyEl = element("div", "skill-history-empty");
    this.emptyTitleEl = element("p", "skill-history-empty-title");
    this.emptyTextEl = element("p", "skill-history-empty-text");
    this.emptyEl.append(
      createLucideIcon(History, { size: 22 }),
      this.emptyTitleEl,
      this.emptyTextEl,
    );
    this.diffEl.append(this.emptyEl);

    detailPane.append(toolbar, this.noteEl, this.diffEl);
    grid.append(listPane, detailPane);

    this.statusEl = element("p", "skill-dialog-error skill-history-status");
    this.statusEl.hidden = true;

    dialog.append(header, grid, this.statusEl);
    this.root.append(dialog);
  }

  open(): void {
    document.body.append(this.root);
    window.addEventListener("keydown", this.onKeyDown);
  }

  close(): void {
    window.removeEventListener("keydown", this.onKeyDown);
    this.root.remove();
  }

  setOnSelect(handler: ((revision: number) => void) | null): void {
    this.onSelect = handler;
  }

  setOnRestore(handler: (() => void) | null): void {
    this.onRestore = handler;
  }

  setOnClose(handler: (() => void) | null): void {
    this.onClose = handler;
  }

  setTitle(text: string): void {
    this.titleEl.textContent = text;
  }

  setRows(rows: SkillHistoryRow[], selected: number | null): void {
    this.countEl.textContent = String(rows.length);
    const signature = `${rows
      .map((row) => [row.revision, row.current, row.title, row.time, row.meta].join("\u0001"))
      .join("\u0002")}#${selected}`;
    if (signature === this.rowsSignature) return;
    this.rowsSignature = signature;
    const scrollTop = this.rowsEl.scrollTop;
    this.rowsEl.replaceChildren();
    for (const row of rows) {
      const item = element("button", "skill-history-row");
      item.type = "button";
      item.setAttribute("role", "option");
      item.tabIndex = 0;
      item.setAttribute("aria-selected", String(row.revision === selected));
      item.classList.toggle("is-selected", row.revision === selected);
      item.classList.toggle("is-live", row.current);
      const main = element("span", "skill-history-row-main");
      const title = element("span", "skill-history-row-title");
      const rev = element("span", "skill-history-rev");
      rev.textContent = `r${row.revision}`;
      const label = element("span", "skill-history-row-label");
      label.textContent = row.title;
      title.append(rev, label);
      const time = element("time", "skill-history-row-time");
      time.textContent = row.time;
      main.append(title, time);
      const meta = element("span", "skill-history-row-meta");
      meta.textContent = row.meta;
      item.append(main, meta);
      const select = (): void => {
        if (!this.busy) this.onSelect?.(row.revision);
      };
      item.addEventListener("click", select);
      item.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          select();
        }
      });
      this.rowsEl.append(item);
    }
    this.rowsEl.scrollTop = scrollTop;
  }

  setDetail(detail: SkillHistoryDetail): void {
    this.revLabelEl.textContent = detail.revision === null ? "" : `r${detail.revision}`;
    this.revLabelEl.hidden = detail.revision === null;
    const stats = detail.stats;
    const showStats = !!stats && (stats.added > 0 || stats.removed > 0);
    this.statsEl.hidden = !showStats;
    if (stats && showStats) {
      this.addedEl.textContent = `+${stats.added}`;
      this.removedEl.textContent = `−${stats.removed}`;
    }
    const showNote = !detail.current && (!!detail.reason || detail.fileCount !== undefined);
    this.noteEl.hidden = !showNote;
    if (showNote) {
      this.noteTextEl.textContent = detail.reason ?? "";
      this.noteTextEl.hidden = !detail.reason;
      this.noteFilesEl.hidden = detail.fileCount === undefined;
      this.noteFilesEl.textContent = detail.fileCount === undefined
        ? ""
        : detail.fileCount === 1
          ? t("1 file")
          : t("{count} files", { count: detail.fileCount });
    }
    this.canRestore = detail.canRestore;
    this.restoreBtn.hidden = !detail.canRestore;
    this.renderDiff(detail);
    this.setBusy(this.busy);
  }

  private renderDiff(detail: SkillHistoryDetail): void {
    const diffSig = JSON.stringify([detail.revision, detail.current, detail.message ?? "", detail.diff ?? null]);
    if (diffSig === this.lastDiffSig) return;
    this.lastDiffSig = diffSig;
    if (detail.diff?.length) {
      this.diffEl.replaceChildren(
        createDiffLinedFileView(detail.diff, { pathOrName: "SKILL.md", foldUnchanged: true }),
      );
    } else {
      this.emptyTitleEl.textContent = detail.current ? t("This is the live version") : "";
      this.emptyTitleEl.hidden = !detail.current;
      this.emptyTextEl.textContent = detail.message ?? "";
      this.diffEl.replaceChildren(this.emptyEl);
    }
  }

  setStatus(message: string | null): void {
    this.statusEl.hidden = !message;
    this.statusEl.textContent = message ?? "";
  }

  setBusy(busy: boolean): void {
    this.busy = busy;
    this.root.setAttribute("aria-busy", String(busy));
    this.restoreBtn.disabled = busy || !this.canRestore;
  }
}
