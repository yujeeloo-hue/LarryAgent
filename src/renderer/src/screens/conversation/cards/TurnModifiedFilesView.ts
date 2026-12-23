import {
  ChevronRight,
  ExternalLink,
  FileDiff,
  FileText,
  FolderOpen,
  Image,
  Link,
  Redo2,
  Undo2,
  X,
} from "lucide";
import type {
  TurnCheckpointConflictReason,
  TurnCheckpointDirection,
  TurnCheckpointFileAction,
  TurnCheckpointFileSummary,
  TurnCheckpointSummary,
} from "../../../../../shared/turnCheckpoints.js";
import { createLucideIcon } from "../../../ui/originalIcons.js";
import { bindScrollFade, syncScrollFade } from "../../../ui/scrollFade.js";
import { pathKey, type TurnModifiedFile, type TurnUrl } from "../turnModifiedFiles.js";
import { t } from "../../../../../i18n/t.js";

export type TurnModifiedFilesFeedback = {
  notice?: { text: string; warn?: boolean } | null;
  conflictsByKey?: ReadonlyMap<string, TurnCheckpointConflictReason>;
  busy?: boolean;
};

export type TurnModifiedFilesViewInput = {
  files: TurnModifiedFile[];
  urls?: TurnUrl[];
  checkpoint?: TurnCheckpointSummary | null;
  workspacePath?: string;
  readOnly?: boolean;
  sessionRunning?: boolean;
  revealLabel: string;
  onOpen: (path: string) => void;
  onReveal: (path: string) => void;
  onOpenUrl?: (url: string) => void;
  onLoadPreview?: (
    path: string,
  ) => Promise<{ ok: true; content: string } | { ok: false; message: string }>;
  onOpenReader?: ((path: string) => void) | undefined;
  onOpenCheckpointDiff?: (
    checkpoint: TurnCheckpointSummary,
    file: TurnCheckpointFileSummary,
  ) => void;
  onApplyCheckpoint?: (input: {
    checkpoint: TurnCheckpointSummary;
    direction: TurnCheckpointDirection;
    pathKeys?: string[];
  }) => Promise<TurnModifiedFilesFeedback | void>;
};

type CardHandle = {
  update: (
    nextCheckpoint: TurnCheckpointSummary | null,
    feedback?: TurnModifiedFilesFeedback,
  ) => void;
  setRunning: (running: boolean) => void;
  syncFades: () => void;
  dispose: () => void;
};

const cardHandles = new WeakMap<HTMLElement, CardHandle>();

const CARD_SELECTOR = "section.turn-modified-files";
const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "avif",
  "ico",
]);

const ACTION_GLYPH: Record<TurnCheckpointFileAction, string> = {
  added: "A",
  edited: "M",
  deleted: "D",
  moved: "R",
};

function isImagePath(filePath: string): boolean {
  const base = filePath.split(/[/\\]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot < 0) return false;
  return IMAGE_EXTENSIONS.has(base.slice(dot + 1).toLowerCase());
}

function relativeDisplay(rawPath: string, workspacePath?: string): string {
  const normalized = rawPath.replace(/\\/g, "/");
  if (!workspacePath) return normalized;
  const root = workspacePath.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!root) return normalized;
  if (normalized.toLowerCase().startsWith(`${root.toLowerCase()}/`)) {
    return normalized.slice(root.length + 1);
  }
  return normalized;
}

function parentDirOf(relPath: string): string {
  const normalized = relPath.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(0, idx + 1) : "";
}

function refsSummaryText(fileCount: number, urlCount: number): string {
  const parts: string[] = [];
  if (fileCount > 0) {
    parts.push(
      fileCount === 1
        ? t("1 file")
        : t("{count} files", { count: String(fileCount) }),
    );
  }
  if (urlCount > 0) {
    parts.push(
      urlCount === 1
        ? t("1 link")
        : t("{count} links", { count: String(urlCount) }),
    );
  }
  return parts.join(" · ");
}

function formatConflictTag(reason: TurnCheckpointConflictReason): string {
  if (reason === "later_turn") return t("later turn");
  if (reason === "earlier_turn") return t("earlier turn");
  return reason;
}

function fileCountText(count: number): string {
  return count === 1
    ? t("1 file")
    : t("{count} files", { count: String(count) });
}

function iconAction(
  icon: typeof ExternalLink,
  title: string,
  onClick: () => void,
  disabled = false,
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "turn-modified-files-iconbtn";
  btn.title = title;
  btn.setAttribute("aria-label", title);
  btn.disabled = disabled;
  btn.append(createLucideIcon(icon, { size: 13 }));
  btn.addEventListener("click", (event) => {
    event.stopPropagation();
    if (btn.disabled) return;
    onClick();
  });
  return btn;
}

function headerActionButton(
  icon: typeof Undo2,
  label: string,
  title: string,
  disabled: boolean,
  onClick: () => void,
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "turn-modified-files-btn";
  btn.title = title;
  btn.disabled = disabled;
  const text = document.createElement("span");
  text.textContent = label;
  btn.append(createLucideIcon(icon, { size: 12.5 }), text);
  btn.addEventListener("click", () => {
    if (btn.disabled) return;
    onClick();
  });
  return btn;
}

function splitFiles(
  files: readonly TurnModifiedFile[],
  checkpoint: TurnCheckpointSummary | null,
): {
  checkpointFiles: TurnCheckpointFileSummary[];
  extraFiles: TurnModifiedFile[];
  mentionedFiles: TurnModifiedFile[];
} {
  const checkpointFiles = checkpoint?.files ?? [];
  const covered = new Set<string>();
  for (const entry of checkpointFiles) {
    covered.add(pathKey(entry.displayPath));
    covered.add(pathKey(entry.relativePath));
    if (entry.movedFromDisplay) covered.add(pathKey(entry.movedFromDisplay));
    if (entry.movedFromRelative) covered.add(pathKey(entry.movedFromRelative));
  }

  const extraFiles: TurnModifiedFile[] = [];
  const mentionedFiles: TurnModifiedFile[] = [];
  for (const file of files) {
    const key = pathKey(file.path);
    if (file.action === "mentioned") {
      if (!covered.has(key)) mentionedFiles.push(file);
      continue;
    }
    if (!covered.has(key)) {
      extraFiles.push(file);
    }
  }
  return { checkpointFiles, extraFiles, mentionedFiles };
}

export function createTurnModifiedFilesView(
  input: TurnModifiedFilesViewInput,
): HTMLElement {
  const root = document.createElement("section");
  root.className = "turn-modified-files";
  if (input.checkpoint?.turnAnchorMessageId) {
    root.dataset.turnAnchor = input.checkpoint.turnAnchorMessageId;
  }

  const urls = input.urls ?? [];
  let checkpoint: TurnCheckpointSummary | null = input.checkpoint ?? null;
  let sessionRunning = input.sessionRunning === true;
  let refsOpen = false;
  let busy = false;
  let notice: { text: string; warn?: boolean } | null = null;
  let conflictsByKey = new Map<string, TurnCheckpointConflictReason>();
  const scrollTops = { changes: 0, refs: 0 };
  let scrollCleanups: Array<() => void> = [];
  let scrollBoxes: HTMLElement[] = [];

  const clearScrollBindings = (): void => {
    for (const cleanup of scrollCleanups) cleanup();
    scrollCleanups = [];
    scrollBoxes = [];
  };

  const attachScrollBox = (
    box: HTMLElement,
    slot: "changes" | "refs",
  ): void => {
    const saved = scrollTops[slot];
    if (saved > 0) box.scrollTop = saved;
    const onScroll = (): void => {
      scrollTops[slot] = box.scrollTop;
    };
    box.addEventListener("scroll", onScroll, { passive: true });
    const unbindFade = bindScrollFade(box);
    scrollBoxes.push(box);
    scrollCleanups.push(() => {
      box.removeEventListener("scroll", onScroll);
      unbindFade();
    });
  };

  const openViewer = (filePath: string): void => {
    if (typeof input.onOpenReader === "function") {
      input.onOpenReader(filePath);
      return;
    }
    input.onOpen(filePath);
  };

  const triggerApply = (
    direction: TurnCheckpointDirection,
    pathKeys?: string[],
  ): void => {
    const current = checkpoint;
    if (!current || !input.onApplyCheckpoint || busy || sessionRunning) return;
    busy = true;
    render();
    void input
      .onApplyCheckpoint({
        checkpoint: current,
        direction,
        ...(pathKeys ? { pathKeys } : {}),
      })
      .then((feedback) => {
        busy = false;
        if (feedback) {
          if (feedback.notice !== undefined) notice = feedback.notice;
          if (feedback.conflictsByKey) {
            conflictsByKey = new Map(feedback.conflictsByKey);
          }
        }
        render();
      })
      .catch((err) => {
        busy = false;
        notice = {
          text: err instanceof Error ? err.message : t("Failed to update files."),
          warn: true,
        };
        render();
      });
  };

  const buildRefList = (
    mentionedFiles: readonly TurnModifiedFile[],
    solo: boolean,
  ): HTMLElement => {
    const scroller = document.createElement("div");
    scroller.className = `turn-modified-files-scroll ${solo ? "is-refs-solo" : "is-refs"}`;

    const list = document.createElement("ul");
    list.className = "turn-modified-files-ref-list";

    for (const file of mentionedFiles) {
      const li = document.createElement("li");
      li.className = "turn-modified-files-ref-row is-clickable";
      li.addEventListener("click", () => openViewer(file.path));

      const iconWrap = document.createElement("span");
      iconWrap.className = "turn-modified-files-ref-icon";
      iconWrap.append(
        createLucideIcon(isImagePath(file.path) ? Image : FileText, { size: 13 }),
      );

      const ident = document.createElement("div");
      ident.className = "turn-modified-files-ident";

      const name = document.createElement("span");
      name.className = "turn-modified-files-name";
      name.textContent = file.name;
      name.title = file.path;

      const rel = relativeDisplay(file.path, input.workspacePath);
      const dirText = parentDirOf(rel);
      ident.append(name);
      if (dirText) {
        const dir = document.createElement("span");
        dir.className = "turn-modified-files-dir";
        dir.textContent = dirText;
        dir.title = rel;
        ident.append(dir);
      }

      const right = document.createElement("div");
      right.className = "turn-modified-files-right";
      const actions = document.createElement("div");
      actions.className = "turn-modified-files-actions";
      actions.append(
        iconAction(ExternalLink, t("Open"), () => input.onOpen(file.path)),
        iconAction(FolderOpen, input.revealLabel, () => input.onReveal(file.path)),
      );
      right.append(actions);

      li.append(iconWrap, ident, right);
      list.append(li);
    }

    for (const entry of urls) {
      const li = document.createElement("li");
      li.className = "turn-modified-files-ref-row";

      const iconWrap = document.createElement("span");
      iconWrap.className = "turn-modified-files-ref-icon";
      iconWrap.append(createLucideIcon(Link, { size: 13 }));

      const link = document.createElement("a");
      link.className = "turn-modified-files-url";
      link.href = entry.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = entry.url;
      link.title = entry.url;
      link.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        input.onOpenUrl?.(entry.url);
      });

      const right = document.createElement("div");
      right.className = "turn-modified-files-right";
      const actions = document.createElement("div");
      actions.className = "turn-modified-files-actions";
      actions.append(
        iconAction(ExternalLink, t("Open"), () => input.onOpenUrl?.(entry.url)),
      );
      right.append(actions);

      li.append(iconWrap, link, right);
      list.append(li);
    }

    scroller.append(list);
    attachScrollBox(scroller, "refs");
    return scroller;
  };

  const buildCheckpointItem = (
    current: TurnCheckpointSummary,
    file: TurnCheckpointFileSummary,
  ): HTMLLIElement => {
    const isReverted = file.status === "reverted";
    const isTooLarge = file.skipReason === "too_large";
    const conflictReason = conflictsByKey.get(file.pathKey);
    const canToggle = !input.readOnly && Boolean(input.onApplyCheckpoint);

    const item = document.createElement("li");
    item.className = "turn-modified-files-item";
    if (isReverted) item.classList.add("is-reverted");
    if (isTooLarge) item.classList.add("is-skipped");

    const row = document.createElement("div");
    row.className = "turn-modified-files-row";
    row.addEventListener("click", () => {
      if (input.onOpenCheckpointDiff) {
        input.onOpenCheckpointDiff(current, file);
        return;
      }
      if (file.existsOnDisk) openViewer(file.displayPath);
    });

    const glyph = document.createElement("span");
    glyph.className = `turn-modified-files-glyph is-${file.action}`;
    glyph.setAttribute("aria-label", file.action);
    glyph.textContent = ACTION_GLYPH[file.action];

    const ident = document.createElement("div");
    ident.className = "turn-modified-files-ident";

    const name = document.createElement("span");
    name.className = "turn-modified-files-name";
    name.textContent = file.name;
    name.title = file.displayPath;
    ident.append(name);

    if (isReverted) {
      const tag = document.createElement("span");
      tag.className = "turn-modified-files-tag is-reverted";
      tag.textContent = t("Reverted");
      ident.append(tag);
    }
    if (conflictReason) {
      const tag = document.createElement("span");
      tag.className = "turn-modified-files-tag is-conflict";
      tag.textContent = formatConflictTag(conflictReason);
      ident.append(tag);
    }

    const dirText = file.movedFromRelative
      ? `${file.movedFromRelative} → ${parentDirOf(file.relativePath) || file.relativePath}`
      : parentDirOf(file.relativePath);
    if (dirText) {
      const dir = document.createElement("span");
      dir.className = "turn-modified-files-dir";
      dir.textContent = dirText;
      dir.title = file.movedFromRelative
        ? `${file.movedFromRelative} → ${file.relativePath}`
        : file.relativePath;
      ident.append(dir);
    }

    const right = document.createElement("div");
    right.className = "turn-modified-files-right";

    if (isTooLarge) {
      const skip = document.createElement("span");
      skip.className = "turn-modified-files-skip";
      skip.textContent = "> 10 MB";
      right.append(skip);
    } else if (!isReverted && !file.binary && (file.insertions > 0 || file.deletions > 0)) {
      const stats = document.createElement("span");
      stats.className = "turn-modified-files-stats";
      if (file.insertions > 0) {
        const add = document.createElement("span");
        add.className = "is-add";
        add.textContent = `+${file.insertions}`;
        stats.append(add);
      }
      if (file.deletions > 0) {
        const del = document.createElement("span");
        del.className = "is-del";
        del.textContent = `−${file.deletions}`;
        stats.append(del);
      }
      right.append(stats);
    }

    const actions = document.createElement("div");
    actions.className = "turn-modified-files-actions";

    const secondary = document.createElement("span");
    secondary.className = "turn-modified-files-secondary";
    secondary.append(
      iconAction(
        ExternalLink,
        t("Open"),
        () => input.onOpen(file.displayPath),
        !file.existsOnDisk,
      ),
      iconAction(
        FolderOpen,
        input.revealLabel,
        () => input.onReveal(file.displayPath),
        !file.existsOnDisk,
      ),
    );
    actions.append(secondary);

    if (canToggle) {
      const keys = file.companionKeys ?? [file.pathKey];
      if (isTooLarge) {
        actions.append(iconAction(Undo2, "> 10 MB", () => {}, true));
      } else if (isReverted) {
        actions.append(
          iconAction(
            Redo2,
            t("Re-apply"),
            () => triggerApply("reapply", keys),
            sessionRunning || busy || !file.canReapply,
          ),
        );
      } else {
        actions.append(
          iconAction(
            Undo2,
            t("Revert"),
            () => triggerApply("revert", keys),
            sessionRunning || busy,
          ),
        );
      }
    }

    right.append(actions);
    row.append(glyph, ident, right);
    item.append(row);
    return item;
  };

  const buildGeneratedItem = (file: TurnModifiedFile): HTMLLIElement => {
    const item = document.createElement("li");
    item.className = "turn-modified-files-item";

    const row = document.createElement("div");
    row.className = "turn-modified-files-row";
    row.addEventListener("click", () => openViewer(file.path));

    const iconWrap = document.createElement("span");
    iconWrap.className = "turn-modified-files-ref-icon";
    iconWrap.append(
      createLucideIcon(isImagePath(file.path) ? Image : FileText, { size: 13.5 }),
    );

    const ident = document.createElement("div");
    ident.className = "turn-modified-files-ident";

    const name = document.createElement("span");
    name.className = "turn-modified-files-name";
    name.textContent = file.name;
    name.title = file.path;
    ident.append(name);

    const rel = relativeDisplay(file.path, input.workspacePath);
    const dirText = parentDirOf(rel);
    if (dirText) {
      const dir = document.createElement("span");
      dir.className = "turn-modified-files-dir";
      dir.textContent = dirText;
      dir.title = rel;
      ident.append(dir);
    }

    const right = document.createElement("div");
    right.className = "turn-modified-files-right";
    const actions = document.createElement("div");
    actions.className = "turn-modified-files-actions";
    actions.append(
      iconAction(ExternalLink, t("Open"), () => input.onOpen(file.path)),
      iconAction(FolderOpen, input.revealLabel, () => input.onReveal(file.path)),
    );
    right.append(actions);

    row.append(iconWrap, ident, right);
    item.append(row);
    return item;
  };

  const buildPrimaryList = (
    cp: TurnCheckpointSummary | null,
    cpFiles: readonly TurnCheckpointFileSummary[],
    genFiles: readonly TurnModifiedFile[],
  ): HTMLUListElement => {
    const list = document.createElement("ul");
    list.className = "turn-modified-files-list";
    if (cp) {
      for (const file of cpFiles) {
        list.append(buildCheckpointItem(cp, file));
      }
    }
    for (const file of genFiles) {
      list.append(buildGeneratedItem(file));
    }
    return list;
  };

  const render = (): void => {
    clearScrollBindings();
    root.replaceChildren();

    const { checkpointFiles, extraFiles, mentionedFiles } = splitFiles(
      input.files,
      checkpoint,
    );
    const primaryCount = checkpointFiles.length + extraFiles.length;
    const hasCheckpointEdits = checkpoint !== null && checkpointFiles.length > 0;
    const hasRefs = mentionedFiles.length > 0 || urls.length > 0;

    if (primaryCount === 0 && !hasRefs) {
      root.hidden = true;
      return;
    }
    root.hidden = false;

    const head = document.createElement("div");
    head.className = "turn-modified-files-head";

    const label = document.createElement("div");
    label.className = "turn-modified-files-head-label";

    const headIconWrap = document.createElement("span");
    headIconWrap.className = "turn-modified-files-head-icon";
    headIconWrap.append(
      createLucideIcon(hasCheckpointEdits ? FileDiff : FileText, { size: 13.5 }),
    );

    const title = document.createElement("span");
    title.className = "turn-modified-files-title";

    const summary = document.createElement("span");
    summary.className = "turn-modified-files-summary";

    if (primaryCount === 0) {
      title.textContent = t("References");
      summary.textContent = refsSummaryText(mentionedFiles.length, urls.length);
      root.setAttribute("aria-label", t("References"));
      label.append(headIconWrap, title, summary);
      head.append(label);
      root.append(head, buildRefList(mentionedFiles, true));
      return;
    }

    const revertible = checkpointFiles.filter((f) => f.skipReason !== "too_large");
    const active = revertible.filter((f) => f.status === "active");
    const reverted = revertible.filter((f) => f.status === "reverted");
    const reapplyable = reverted.filter((f) => f.canReapply);
    const titleText = hasCheckpointEdits ? t("Changes") : t("Files");
    title.textContent = titleText;
    root.setAttribute("aria-label", titleText);

    const baseCount = fileCountText(primaryCount);
    if (
      revertible.length > 0 &&
      revertible.length === primaryCount &&
      reverted.length === revertible.length
    ) {
      summary.textContent = `${baseCount} · ${t("reverted")}`;
    } else if (reverted.length > 0) {
      summary.textContent = `${baseCount} · ${t("{count} reverted", { count: String(reverted.length) })}`;
    } else {
      summary.textContent = baseCount;
    }

    label.append(headIconWrap, title, summary);
    head.append(label);

    if (
      hasCheckpointEdits &&
      !input.readOnly &&
      input.onApplyCheckpoint &&
      revertible.length > 0
    ) {
      const headActions = document.createElement("div");
      headActions.className = "turn-modified-files-head-actions";
      const disabledBase = sessionRunning || busy;
      if (reverted.length === 0) {
        headActions.append(
          headerActionButton(
            Undo2,
            t("Revert"),
            revertible.length < primaryCount
              ? t("Revert {count} edited files", {
                  count: String(revertible.length),
                })
              : t("Revert"),
            disabledBase,
            () => triggerApply("revert"),
          ),
        );
      } else if (active.length === 0) {
        headActions.append(
          headerActionButton(
            Redo2,
            t("Re-apply"),
            t("Re-apply"),
            disabledBase || reapplyable.length === 0,
            () => triggerApply("reapply"),
          ),
        );
      } else {
        headActions.append(
          headerActionButton(
            Undo2,
            t("Revert {count}", { count: String(active.length) }),
            t("Revert {count}", { count: String(active.length) }),
            disabledBase,
            () => triggerApply("revert"),
          ),
          headerActionButton(
            Redo2,
            t("Re-apply {count}", { count: String(reverted.length) }),
            t("Re-apply {count}", { count: String(reverted.length) }),
            disabledBase || reapplyable.length === 0,
            () => triggerApply("reapply"),
          ),
        );
      }
      head.append(headActions);
    }

    const scroller = document.createElement("div");
    scroller.className = "turn-modified-files-scroll is-changes";
    scroller.append(buildPrimaryList(checkpoint, checkpointFiles, extraFiles));
    attachScrollBox(scroller, "changes");

    root.append(head, scroller);

    if (notice) {
      const bar = document.createElement("div");
      bar.className = `turn-modified-files-notice${notice.warn ? " is-warn" : ""}`;
      const text = document.createElement("span");
      text.textContent = notice.text;
      const closeBtn = iconAction(X, t("Dismiss"), () => {
        notice = null;
        render();
      });
      bar.append(text, closeBtn);
      root.append(bar);
    }

    if (hasRefs) {
      const refs = document.createElement("div");
      refs.className = `turn-modified-files-refs${refsOpen ? " is-open" : ""}`;

      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "turn-modified-files-refs-toggle";
      toggle.setAttribute("aria-expanded", refsOpen ? "true" : "false");
      toggle.addEventListener("click", () => {
        refsOpen = !refsOpen;
        render();
      });

      const chevron = document.createElement("span");
      chevron.className = "turn-modified-files-refs-chevron";
      chevron.append(createLucideIcon(ChevronRight, { size: 12 }));

      const refTitle = document.createElement("span");
      refTitle.textContent = t("References");

      const refCount = document.createElement("span");
      refCount.className = "turn-modified-files-refs-count";
      refCount.textContent = refsSummaryText(mentionedFiles.length, urls.length);

      toggle.append(chevron, refTitle, refCount);
      refs.append(toggle);
      if (refsOpen) {
        refs.append(buildRefList(mentionedFiles, false));
      }
      root.append(refs);
    }
  };

  cardHandles.set(root, {
    update(nextCheckpoint, feedback) {
      checkpoint = nextCheckpoint;
      if (nextCheckpoint?.turnAnchorMessageId) {
        root.dataset.turnAnchor = nextCheckpoint.turnAnchorMessageId;
      }
      if (feedback) {
        if (feedback.notice !== undefined) notice = feedback.notice;
        if (feedback.conflictsByKey) {
          conflictsByKey = new Map(feedback.conflictsByKey);
        }
        if (feedback.busy !== undefined) busy = feedback.busy;
      } else if (nextCheckpoint) {
        conflictsByKey.clear();
      }
      render();
    },
    setRunning(running) {
      if (sessionRunning === running) return;
      sessionRunning = running;
      render();
    },
    syncFades() {
      for (const box of scrollBoxes) syncScrollFade(box);
    },
    dispose() {
      clearScrollBindings();
      cardHandles.delete(root);
    },
  });

  render();
  return root;
}

export function updateTurnModifiedFilesCard(
  container: ParentNode,
  turnAnchorMessageId: string,
  checkpoint: TurnCheckpointSummary | null,
  feedback?: TurnModifiedFilesFeedback,
): boolean {
  const cards = container.querySelectorAll<HTMLElement>(CARD_SELECTOR);
  for (const card of cards) {
    if (card.dataset.turnAnchor !== turnAnchorMessageId) continue;
    cardHandles.get(card)?.update(checkpoint, feedback);
    return true;
  }
  return false;
}

export function setTurnModifiedFilesRunning(
  container: ParentNode,
  running: boolean,
): void {
  const cards = container.querySelectorAll<HTMLElement>(CARD_SELECTOR);
  for (const card of cards) {
    cardHandles.get(card)?.setRunning(running);
  }
}

export function syncTurnModifiedFilesScrollFades(container: ParentNode): void {
  const cards = container.querySelectorAll<HTMLElement>(CARD_SELECTOR);
  for (const card of cards) {
    cardHandles.get(card)?.syncFades();
  }
}

export function disposeTurnModifiedFilesCards(container: ParentNode): void {
  const cards = container.querySelectorAll<HTMLElement>(CARD_SELECTOR);
  for (const card of cards) {
    cardHandles.get(card)?.dispose();
  }
}
