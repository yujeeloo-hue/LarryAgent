import type {
  DirectoryHistoryBridge,
  DirectoryHistoryChange,
  DirectoryHistoryCommit,
  DirectoryHistoryDiff,
  DirectoryHistoryKind,
} from "../../../shared/directoryHistory.js";
import { getUiLanguage, t } from "../../../i18n/t.js";
import { ChevronLeft, ChevronRight, FileText, GitCommitHorizontal, RefreshCw, X, createLucideIcon } from "../ui/icons.js";
import {
  createDiffModeSegmentedControl,
  type DiffLayoutMode,
  type DiffModeSegmentedControl,
} from "../ui/diffModeSegmentedControl.js";
import { clearKeyedChildren, reconcileKeyedChildren } from "../ui/reconcileKeyedChildren.js";
import { createDiffLinedFileView } from "../screens/conversation/cards/DiffLinedFileView.js";
import { createSideBySideHunkView } from "../screens/conversation/cards/SideBySideDiffView.js";

const CHANGE_STATUS = {
  added: ["A", "Added"],
  modified: ["M", "Modified"],
  deleted: ["D", "Deleted"],
  renamed: ["R", "Renamed"],
  copied: ["C", "Copied"],
  replaced: ["R", "Replaced"],
} as const satisfies Record<DirectoryHistoryChange["status"], readonly [string, string]>;

type DiffMode = DiffLayoutMode;

function textButton(label: string, className = ""): HTMLButtonElement {
  const button = element("button", className, label);
  button.type = "button";
  return button;
}

const captionTitle = {
  git: "Git History",
  svn: "SVN History",
};

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function toolButton(label: string, icon: HTMLElement | SVGElement): HTMLButtonElement {
  const button = element("button", "workspace-changes-toolbar-btn");
  button.type = "button";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.append(icon);
  return button;
}

function rowButton(title: string, subtitle?: string): HTMLButtonElement {
  const button = element("button", "workspace-changes-row");
  button.type = "button";
  button.setAttribute("aria-pressed", "false");
  const meta = element("span", "workspace-changes-row-meta");
  meta.append(element("span", "workspace-changes-row-name", title));
  if (subtitle) meta.append(element("span", "directory-history-row-meta", subtitle));
  button.append(meta);
  return button;
}

function markSelected(previous: HTMLButtonElement | null, next: HTMLButtonElement): void {
  previous?.classList.remove("is-selected");
  previous?.setAttribute("aria-pressed", "false");
  next.classList.add("is-selected");
  next.setAttribute("aria-pressed", "true");
}

function status(text: string, error?: unknown, retry?: () => void): HTMLElement {
  const result = element("div", "workspace-changes-empty", text);
  result.setAttribute("role", error ? "alert" : "status");
  if (error) {
    result.classList.add("is-error");
    const detail = (error instanceof Error ? error.message : String(error))
      .replace(/^Error invoking remote method '[^']+': Error: /, "");
    result.append(element("div", "directory-history-error-detail", detail));
  }
  if (retry) {
    const button = element("button", "directory-history-retry", t("Retry"));
    button.type = "button";
    button.addEventListener("click", retry);
    result.append(button);
  }
  return result;
}

export class DirectoryHistoryView {
  readonly root = element("main", "workspace-changes-panel directory-history");
  private readonly windowTitle = element("h1", "directory-history-window-title", t("History"));
  private readonly commits = element("div", "workspace-changes-list directory-history-commits");
  private readonly pageStatus = element("div", "directory-history-page-status");
  private readonly pagerLabel = element("span", "directory-history-page-label");
  private readonly previous = toolButton(t("Previous page"), createLucideIcon(ChevronLeft, { size: 15 }));
  private readonly next = toolButton(t("Next page"), createLucideIcon(ChevronRight, { size: 15 }));
  private readonly refresh = toolButton(t("Refresh"), createLucideIcon(RefreshCw, { size: 14 }));
  private readonly files = element("div", "workspace-changes-list directory-history-files");
  private readonly diffTitle = textButton("", "directory-history-title-toggle");
  private readonly fileTitle = element("span", "directory-history-title-detail");
  private readonly fileDirectory = element("span", "directory-history-path-parent");
  private readonly fileName = element("strong", "directory-history-path-name");
  private readonly commitTitle = element("span", "directory-history-title-detail");
  private readonly revision = element("span", "directory-history-revision-id");
  private readonly subject = element("strong", "directory-history-subject");
  private readonly messageButton = textButton(t("Commit Message"), "workspace-changes-toolbar-btn");
  private readonly message = element("div", "directory-history-message");
  private readonly messageTitle = element("h3", "directory-history-message-title");
  private readonly messageMeta = element("div", "directory-history-message-meta");
  private readonly messageBody = element("div", "directory-history-message-body");
  private readonly diffModeControl: DiffModeSegmentedControl;
  private readonly stats = element("div", "directory-history-stats");
  private readonly added = element("span", "workspace-changes-diff-ins");
  private readonly deleted = element("span", "workspace-changes-diff-del");
  private readonly diff = element("div", "workspace-changes-preview-body directory-history-diff");
  private readonly dateFormat = new Intl.DateTimeFormat(getUiLanguage() === "zh" ? "zh-CN" : undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  private readonly listDateFormat = new Intl.DateTimeFormat(getUiLanguage() === "zh" ? "zh-CN" : undefined, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  private kind: DirectoryHistoryKind = "git";
  private lastDiffSig: string | null = null;
  private cursors: (number | null)[] = [null];
  private pageIndex = 0;
  private nextCursor: number | null = null;
  private loadingPage = false;
  private selectedCommit: HTMLButtonElement | null = null;
  private selectedFile: HTMLButtonElement | null = null;
  private commitRequest = 0;
  private diffRequest = 0;
  private activeCommit: DirectoryHistoryCommit | null = null;
  private activeFile: DirectoryHistoryChange | null = null;
  private loadedDiff: DirectoryHistoryDiff | null = null;
  private diffMode: DiffMode = window.matchMedia?.("(max-width: 760px)").matches ? "unified" : "split";
  private prefersCommitTitle = false;

  constructor(
    private readonly bridge: DirectoryHistoryBridge,
    caption: HTMLElement | null,
  ) {
    this.diffModeControl = createDiffModeSegmentedControl({
      mode: this.diffMode,
      onChange: (mode) => this.setDiffMode(mode),
    });
    const chrome = element("header", "directory-history-chrome");
    chrome.append(this.windowTitle);
    if (caption) chrome.append(caption);

    const columns = element("div", "directory-history-layout");
    const sidebar = element("aside", "directory-history-sidebar");
    const commitPane = element("section", "directory-history-list-pane");
    const filePane = element("section", "directory-history-list-pane directory-history-file-pane");
    const pager = element("nav", "directory-history-pager");
    pager.setAttribute("aria-label", t("History pages"));
    this.pagerLabel.setAttribute("aria-live", "polite");
    this.refresh.classList.add("directory-history-refresh");
    pager.append(this.previous, this.pagerLabel, this.next, this.refresh);
    commitPane.append(element("h2", "directory-history-pane-heading", t("Commits")), this.commits, this.pageStatus, pager);
    filePane.append(element("h2", "directory-history-pane-heading", t("Changed files")), this.files);
    sidebar.append(commitPane, filePane);
    columns.append(sidebar, this.buildDiffPane());
    this.root.append(chrome, columns);

    this.previous.addEventListener("click", () => {
      const index = this.pageIndex - 1;
      if (index >= 0) void this.loadPage(index, this.cursors[index] ?? null);
    });
    this.next.addEventListener("click", () => {
      if (this.nextCursor !== null) void this.loadPage(this.pageIndex + 1, this.nextCursor);
    });
    this.refresh.addEventListener("click", () => void this.loadPage(0, null, true));
    this.setCommitTitle(null);
    this.resetDiff();
    this.updatePager();
    this.refresh.disabled = true;
  }

  private buildDiffPane(): HTMLElement {
    const pane = element("section", "directory-history-diff-pane");
    const toolbar = element("header", "directory-history-toolbar");
    const heading = element("h2", "directory-history-diff-heading");
    const filePath = element("span", "directory-history-path");
    filePath.append(this.fileDirectory, this.fileName);
    const fileIcon = createLucideIcon(FileText, { size: 14 });
    fileIcon.setAttribute("aria-hidden", "true");
    this.fileTitle.append(fileIcon, filePath);
    const commitIcon = createLucideIcon(GitCommitHorizontal, { size: 15 });
    commitIcon.setAttribute("aria-hidden", "true");
    this.commitTitle.append(commitIcon, this.revision, this.subject);
    this.diffTitle.append(this.fileTitle, this.commitTitle);
    this.diffTitle.addEventListener("click", () => {
      this.prefersCommitTitle = !this.prefersCommitTitle;
      this.updateTitle();
    });
    heading.append(this.diffTitle);

    this.stats.setAttribute("role", "group");
    this.stats.setAttribute("aria-label", t("Lines added and deleted"));
    this.stats.append(this.added, this.deleted);

    const controls = element("div", "workspace-changes-chrome-actions");
    controls.setAttribute("role", "group");
    controls.setAttribute("aria-label", t("Diff controls"));
    controls.append(this.messageButton, this.diffModeControl.root);
    toolbar.append(heading, this.stats, controls);

    this.message.popover = "auto";
    this.message.setAttribute("role", "dialog");
    this.messageTitle.id = "directory-history-message-title";
    this.message.setAttribute("aria-labelledby", this.messageTitle.id);
    this.messageButton.popoverTargetElement = this.message;
    this.messageButton.setAttribute("aria-haspopup", "dialog");
    this.messageButton.setAttribute("aria-expanded", "false");
    this.message.addEventListener("toggle", (event) => {
      this.messageButton.setAttribute("aria-expanded", String(event.newState === "open"));
    });
    const messageHeader = element("header", "directory-history-message-header");
    const close = toolButton(t("Close"), createLucideIcon(X, { size: 15 }));
    close.popoverTargetElement = this.message;
    close.popoverTargetAction = "hide";
    messageHeader.append(this.messageTitle, close);
    this.messageBody.tabIndex = 0;
    this.message.append(messageHeader, this.messageMeta, this.messageBody);

    this.diff.setAttribute("data-dark-island", "");
    this.diff.tabIndex = 0;
    this.diff.setAttribute("role", "region");
    this.diff.setAttribute("aria-label", t("Diff"));
    pane.append(toolbar, this.message, this.diff);
    return pane;
  }

  async start(): Promise<void> {
    this.commits.replaceChildren(status(t("Loading…")));
    try {
      const { directory, kind } = await this.bridge.info();
      this.kind = kind;
      this.windowTitle.textContent = t(captionTitle[kind]);
      this.windowTitle.title = directory;
      const name = directory.replace(/[/\\]+$/, "").split(/[/\\]/).at(-1) || directory;
      document.title = t("History · {name}", { name });
      await this.loadPage(0, null);
    } catch (error) {
      this.commits.replaceChildren(status(t("Could not load history."), error, () => void this.start()));
    }
  }

  private updatePager(): void {
    this.previous.disabled = this.loadingPage || this.pageIndex === 0;
    this.next.disabled = this.loadingPage || this.nextCursor === null;
    this.refresh.disabled = this.loadingPage;
    this.pagerLabel.textContent = t("Page {page}", { page: this.pageIndex + 1 });
    this.commits.setAttribute("aria-busy", String(this.loadingPage));
  }

  private async loadPage(index: number, cursor: number | null, refresh = false): Promise<void> {
    if (this.loadingPage) return;
    this.loadingPage = true;
    this.updatePager();
    const hasRows = this.selectedCommit !== null;
    const notice = hasRows ? this.pageStatus : this.commits;
    notice.replaceChildren(status(t("Loading…")));
    try {
      const page = await this.bridge.page(cursor, refresh);
      if (refresh) this.cursors = [null];
      this.cursors[index] = cursor;
      this.pageIndex = index;
      this.nextCursor = page.next;
      this.pageStatus.replaceChildren();
      this.renderCommits(page.commits);
    } catch (error) {
      notice.replaceChildren(status(t("Could not load history."), error, () => void this.loadPage(index, cursor, refresh)));
    } finally {
      this.loadingPage = false;
      this.updatePager();
    }
  }

  private revisionLabel(id: string): string {
    return this.kind === "svn" ? `r${id}` : id.slice(0, 8);
  }

  private commitMeta(commit: DirectoryHistoryCommit): string {
    const date = Date.parse(commit.date);
    return [
      commit.author,
      Number.isFinite(date) ? this.dateFormat.format(date) : "",
    ].filter(Boolean).join(" · ");
  }

  private clearFiles(): void {
    clearKeyedChildren(this.files);
  }

  private renderCommits(commits: DirectoryHistoryCommit[]): void {
    this.commitRequest += 1;
    this.selectedCommit = null;
    this.setCommitTitle(null);
    this.clearFiles();
    this.resetDiff();
    reconcileKeyedChildren(this.commits, commits, {
      key: (commit) => commit.id,
      signature: (commit) => `${commit.subject}\0${commit.author}\0${commit.date}`,
      create: (commit) => {
        const title = commit.subject || t("No commit message");
        const row = rowButton(title);
        const meta = element("span", "directory-history-row-meta directory-history-commit-meta");
        meta.append(element("span", "directory-history-commit-id", this.revisionLabel(commit.id)));
        meta.append(element("span", "directory-history-commit-author", commit.author));
        const date = Date.parse(commit.date);
        if (Number.isFinite(date)) meta.append(element("time", "directory-history-commit-time", this.listDateFormat.format(date)));
        row.firstElementChild?.append(meta);
        row.title = [title, this.revisionLabel(commit.id), this.commitMeta(commit)].filter(Boolean).join("\n");
        row.addEventListener("click", () => void this.selectCommit(commit, row));
        return row;
      },
      update: () => {},
      empty: () => status(t("No commits for this folder.")),
    });
    this.commits.scrollTop = 0;
    const firstRow = this.commits.querySelector<HTMLButtonElement>("button");
    if (commits[0] && firstRow) void this.selectCommit(commits[0], firstRow);
  }

  private async selectCommit(commit: DirectoryHistoryCommit, row: HTMLButtonElement): Promise<void> {
    markSelected(this.selectedCommit, row);
    this.selectedCommit = row;
    const request = ++this.commitRequest;
    this.setCommitTitle(commit);
    this.resetDiff();
    clearKeyedChildren(this.files);
    this.files.replaceChildren(status(t("Loading…")));
    this.files.scrollTop = 0;
    try {
      const { message: fullMessage, changes } = await this.bridge.details(commit.id);
      if (request !== this.commitRequest) return;
      const normalized = fullMessage.replace(/\r\n/g, "\n");
      const body = normalized.startsWith(`${commit.subject}\n`)
        ? normalized.slice(commit.subject.length + 1).trimStart()
        : normalized;
      this.messageBody.textContent = body === commit.subject ? "" : body;
      this.messageBody.hidden = !this.messageBody.textContent;
      reconcileKeyedChildren(
        this.files,
        changes.map((change, index) => ({ change, index })),
        {
          key: ({ change, index }) => `${commit.id}:${index}:${change.path}`,
          signature: ({ change }) => `${change.status}:${change.previousPath ?? ""}`,
          create: ({ change, index }) => {
            const slash = change.path.lastIndexOf("/");
            const name = change.path.slice(slash + 1) || change.path;
            const fileRow = rowButton(name, slash >= 0 ? change.path.slice(0, slash) : undefined);
            const [letter, label] = CHANGE_STATUS[change.status];
            const badge = element("span", `directory-history-file-status is-${change.status}`, letter);
            badge.title = t(label);
            badge.setAttribute("aria-hidden", "true");
            fileRow.title = `${this.pathLabel(change)} · ${t(label)}`;
            fileRow.setAttribute("aria-label", fileRow.title);
            fileRow.append(badge);
            fileRow.addEventListener("click", () => void this.selectFile(commit.id, change, index, fileRow));
            return fileRow;
          },
          update: () => {},
          empty: () => status(t("No changes in this folder.")),
        },
      );
      const firstFileRow = this.files.querySelector<HTMLButtonElement>("button");
      if (changes[0] && firstFileRow) void this.selectFile(commit.id, changes[0], 0, firstFileRow);
    } catch (error) {
      if (request !== this.commitRequest) return;
      clearKeyedChildren(this.files);
      this.files.replaceChildren(status(t("Could not load commit changes."), error, () => void this.selectCommit(commit, row)));
    }
  }

  private setCommitTitle(commit: DirectoryHistoryCommit | null): void {
    this.activeCommit = commit;
    if (typeof this.message.hidePopover === "function" && this.message.matches(":popover-open")) {
      this.message.hidePopover();
    }
    this.messageButton.disabled = !commit;
    this.revision.textContent = commit ? this.revisionLabel(commit.id) : "";
    this.subject.textContent = commit ? commit.subject || t("No commit message") : "";
    this.messageTitle.textContent = this.subject.textContent;
    this.messageMeta.textContent = commit
      ? [this.revisionLabel(commit.id), this.commitMeta(commit)].filter(Boolean).join(" · ")
      : "";
    this.messageMeta.title = commit?.id ?? "";
    this.messageBody.textContent = "";
    this.messageBody.hidden = true;
  }

  private pathLabel(change: DirectoryHistoryChange): string {
    return change.previousPath ? `${change.previousPath} → ${change.path}` : change.path;
  }

  private updateTitle(): void {
    const commit = this.activeCommit;
    const file = this.activeFile;
    const showCommit = !!commit && (this.prefersCommitTitle || !file);
    this.commitTitle.hidden = !showCommit;
    this.fileTitle.hidden = showCommit;
    this.diffTitle.disabled = !commit || !file;
    const slash = file ? file.path.lastIndexOf("/") + 1 : 0;
    const oldPath = file?.previousPath ? `${file.previousPath} → ` : "";
    this.fileDirectory.textContent = file ? oldPath + file.path.slice(0, slash) : "";
    this.fileName.textContent = file ? file.path.slice(slash) : t("Diff");
    const title = showCommit && commit
      ? `${this.revisionLabel(commit.id)} · ${commit.subject || t("No commit message")}`
      : file ? this.pathLabel(file) : t("Diff");
    const action = this.diffTitle.disabled ? "" : t(showCommit ? "Show file path" : "Show commit summary");
    this.diffTitle.title = action ? `${title}\n${action}` : title;
    this.diffTitle.setAttribute("aria-label", action ? `${title} · ${action}` : title);
  }

  private updateDiffControls(): void {
    this.diffModeControl.setAvailable(Boolean(this.activeFile));
    this.diffModeControl.setActive(this.diffMode);
  }

  private setDiffMode(mode: DiffMode): void {
    if (this.diffMode === mode) return;
    this.diffMode = mode;
    this.updateDiffControls();
    this.renderLoadedDiff();
  }

  private resetDiff(): void {
    this.diffRequest += 1;
    this.selectedFile = null;
    this.activeFile = null;
    this.loadedDiff = null;
    this.lastDiffSig = null;
    this.stats.hidden = true;
    this.diff.replaceChildren();
    this.updateTitle();
    this.updateDiffControls();
  }

  private renderLoadedDiff(): void {
    if (!this.loadedDiff || !this.activeFile) return;
    const { hunks, metadata, truncated } = this.loadedDiff;
    const diffSig = JSON.stringify([
      this.diffRequest,
      this.activeFile.path,
      this.diffMode,
      truncated,
      metadata ?? "",
      hunks.length,
    ]);
    if (diffSig === this.lastDiffSig) return;
    this.lastDiffSig = diffSig;
    const scrollTop = this.diff.scrollTop;
    const content: HTMLElement[] = [];
    if (truncated) content.push(element("p", "workspace-changes-notice", t("Diff preview reached its size limit.")));
    if (metadata) content.push(element("pre", "directory-history-diff-metadata", metadata));
    if (hunks.length) {
      const options = { pathOrName: this.activeFile.path };
      content.push(this.diffMode === "split"
        ? createSideBySideHunkView(hunks, options)
        : createDiffLinedFileView(hunks.flat(), options));
    }
    if (!content.length) content.push(status(t("No text changes.")));
    this.diff.replaceChildren(...content);
    this.diff.scrollTop = scrollTop;
  }

  private updateStats({ hunks, truncated }: DirectoryHistoryDiff): void {
    this.stats.hidden = truncated || !hunks.length;
    if (this.stats.hidden) return;
    let added = 0;
    let deleted = 0;
    for (const hunk of hunks) {
      for (const { kind } of hunk) {
        if (kind === "add") added += 1;
        if (kind === "del") deleted += 1;
      }
    }
    this.added.textContent = `+${added}`;
    this.deleted.textContent = `−${deleted}`;
  }

  private async selectFile(
    revision: string,
    change: DirectoryHistoryChange,
    index: number,
    row: HTMLButtonElement,
  ): Promise<void> {
    markSelected(this.selectedFile, row);
    this.selectedFile = row;
    this.activeFile = change;
    this.loadedDiff = null;
    this.lastDiffSig = null;
    this.stats.hidden = true;
    const request = ++this.diffRequest;
    this.updateTitle();
    this.updateDiffControls();
    this.diff.replaceChildren(status(t("Loading diff…")));
    this.diff.scrollTop = 0;
    this.diff.scrollLeft = 0;
    try {
      const result = await this.bridge.diff(revision, index);
      if (request !== this.diffRequest) return;
      this.loadedDiff = result;
      this.updateStats(result);
      this.renderLoadedDiff();
    } catch (error) {
      if (request !== this.diffRequest) return;
      this.diff.replaceChildren(status(t("Could not load diff."), error, () => void this.selectFile(revision, change, index, row)));
    }
  }
}
