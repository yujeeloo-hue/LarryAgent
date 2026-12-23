import { messagePanelArtwork } from "../../../ui/messageDialogs.js";
import type {
  TurnCheckpointConflict,
  TurnCheckpointDirection,
} from "../../../../../shared/turnCheckpoints.js";
import { claimDevModal } from "../../../devmode/modalLayer.js";
import "../../../ui/message-dialog.css";
import { t } from "../../../../../i18n/t.js";

export type TurnRevertConflictChoice = "cancel" | "skip" | "cascade" | "overwrite";

function formatCascadeTurnBadge(
  direction: TurnCheckpointDirection,
  count: number,
): string {
  if (direction === "reapply") {
    return count === 1
      ? t("1 earlier turn")
      : t("{count} earlier turns", { count: String(count) });
  }
  return count === 1
    ? t("1 later turn")
    : t("{count} later turns", { count: String(count) });
}

export function showTurnRevertConflictDialog(input: {
  direction?: TurnCheckpointDirection;
  conflicts: readonly TurnCheckpointConflict[];
  cleanCount: number;
  cascadeTurnCount?: number;
}): Promise<TurnRevertConflictChoice> {
  const { conflicts, cleanCount } = input;
  const direction: TurnCheckpointDirection = input.direction ?? "revert";
  const cascadeTurnCount = input.cascadeTurnCount ?? 0;
  const hasDiskConflict = conflicts.some(
    (item) => item.reason !== "later_turn" && item.reason !== "earlier_turn",
  );
  const isPureCascade = !hasDiskConflict && cascadeTurnCount > 0;

  const dialog = document.createElement("dialog");
  dialog.className = "message-panel turn-revert-conflict-dialog";
  dialog.dataset.tone = "warning";
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "turn-revert-conflict-title");

  const form = document.createElement("form");
  form.method = "dialog";

  const content = document.createElement("div");
  content.className = "message-panel-content";

  const icon = document.createElement("span");
  icon.className = "message-panel-icon";
  icon.setAttribute("aria-hidden", "true");
  const artwork = messagePanelArtwork("TriangleAlert");
  icon.style.setProperty("--panel-artwork", `url("data:image/svg+xml,${artwork}")`);

  const copy = document.createElement("div");
  copy.className = "message-panel-copy";

  const title = document.createElement("h2");
  title.id = "turn-revert-conflict-title";
  const count = conflicts.length;
  if (isPureCascade) {
    if (direction === "reapply") {
      title.textContent =
        cascadeTurnCount === 1
          ? t("Earlier turn will also be re-applied")
          : t("{count} earlier turns will also be re-applied", {
              count: String(cascadeTurnCount),
            });
    } else {
      title.textContent =
        cascadeTurnCount === 1
          ? t("Later turn will also be reverted")
          : t("{count} later turns will also be reverted", {
              count: String(cascadeTurnCount),
            });
    }
  } else {
    title.textContent =
      count === 1
        ? t("1 conflicted file")
        : t("{count} conflicted files", { count: String(count) });
  }

  const sub = document.createElement("p");
  if (isPureCascade) {
    sub.textContent =
      direction === "reapply"
        ? t("Re-applying will also re-apply the earlier reverted changes to these files in order.")
        : t("Reverting will also revert the later changes to these files in reverse order.");
  } else if (cascadeTurnCount > 0) {
    if (direction === "reapply") {
      sub.textContent =
        cascadeTurnCount === 1
          ? t("1 earlier turn will also be re-applied. Conflicted files are moved to Recycle Bin before overwrite.")
          : t("{count} earlier turns will also be re-applied. Conflicted files are moved to Recycle Bin before overwrite.", {
              count: String(cascadeTurnCount),
            });
    } else {
      sub.textContent =
        cascadeTurnCount === 1
          ? t("1 later turn will also be reverted. Conflicted files are moved to Recycle Bin before overwrite.")
          : t("{count} later turns will also be reverted. Conflicted files are moved to Recycle Bin before overwrite.", {
              count: String(cascadeTurnCount),
            });
    }
  } else {
    sub.textContent = t("Moved to Recycle Bin before overwrite.");
  }

  const list = document.createElement("ul");
  list.className = "turn-revert-conflict-list";
  for (const item of conflicts) {
    const li = document.createElement("li");
    const pathEl = document.createElement("span");
    pathEl.className = "turn-revert-conflict-path";
    pathEl.textContent = item.relativePath;
    pathEl.title = item.displayPath;
    li.append(pathEl);

    const isCascadeOnlyItem =
      item.reason === "later_turn" || item.reason === "earlier_turn";
    if (item.cascadeTurnCount && item.cascadeTurnCount > 0) {
      const cascadeEl = document.createElement("span");
      cascadeEl.className = "turn-modified-files-tag is-conflict";
      cascadeEl.textContent = formatCascadeTurnBadge(
        item.reason === "earlier_turn" ? "reapply" : direction,
        item.cascadeTurnCount,
      );
      li.append(cascadeEl);
    } else if (isCascadeOnlyItem) {
      const cascadeEl = document.createElement("span");
      cascadeEl.className = "turn-modified-files-tag is-conflict";
      cascadeEl.textContent = formatCascadeTurnBadge(
        item.reason === "earlier_turn" ? "reapply" : "revert",
        1,
      );
      li.append(cascadeEl);
    }

    if (!isCascadeOnlyItem) {
      const reasonEl = document.createElement("span");
      reasonEl.className = "turn-modified-files-tag is-conflict";
      reasonEl.textContent = item.reason;
      li.append(reasonEl);
    }

    list.append(li);
  }

  copy.append(title, sub, list);
  content.append(icon, copy);

  const actions = document.createElement("div");
  actions.className = "message-panel-actions";

  const cancelBtn = document.createElement("button");
  cancelBtn.className = "message-panel-button";
  cancelBtn.type = "submit";
  cancelBtn.value = "cancel";
  cancelBtn.textContent = t("Cancel");
  cancelBtn.autofocus = true;
  actions.append(cancelBtn);

  if (cleanCount > 0) {
    const skipBtn = document.createElement("button");
    skipBtn.className = "message-panel-button";
    skipBtn.type = "submit";
    skipBtn.value = "skip";
    skipBtn.textContent = isPureCascade
      ? direction === "reapply"
        ? t("Re-apply {count} unaffected", { count: String(cleanCount) })
        : t("Revert {count} unaffected", { count: String(cleanCount) })
      : t("Skip conflicts ({count})", {
          count: String(cleanCount),
        });
    actions.append(skipBtn);
  }

  const acceptBtn = document.createElement("button");
  acceptBtn.type = "submit";
  if (isPureCascade) {
    acceptBtn.className =
      direction === "revert"
        ? "message-panel-button message-panel-accept action-danger"
        : "message-panel-button message-panel-accept";
    acceptBtn.value = "cascade";
    acceptBtn.textContent =
      direction === "reapply"
        ? t("Re-apply with earlier turns")
        : t("Revert with later turns");
  } else {
    acceptBtn.className = "message-panel-button message-panel-accept action-danger";
    acceptBtn.value = "overwrite";
    acceptBtn.textContent =
      cascadeTurnCount > 0
        ? direction === "reapply"
          ? t("Re-apply all & overwrite")
          : t("Revert all & overwrite")
        : cleanCount > 0
          ? t("Overwrite all")
          : t("Overwrite");
  }
  actions.append(acceptBtn);

  form.append(content, actions);
  dialog.append(form);
  dialog.addEventListener("keydown", (event) => event.stopPropagation());
  document.body.append(dialog);
  try {
    dialog.showModal();
  } catch (error) {
    dialog.remove();
    throw error;
  }

  const releaseModal = claimDevModal();
  return new Promise((resolve) => {
    dialog.addEventListener(
      "close",
      () => {
        releaseModal();
        dialog.remove();
        const val = dialog.returnValue;
        resolve(
          val === "skip" || val === "cascade" || val === "overwrite"
            ? val
            : "cancel",
        );
      },
      { once: true },
    );
  });
}
