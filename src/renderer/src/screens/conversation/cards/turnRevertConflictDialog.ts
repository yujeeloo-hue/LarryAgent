import { messagePanelArtwork } from "../../../ui/messageDialogs.js";
import type { TurnCheckpointConflict } from "../../../../../shared/turnCheckpoints.js";
import { claimDevModal } from "../../../devmode/modalLayer.js";
import "../../../ui/message-dialog.css";
import { t } from "../../../../../i18n/t.js";

export type TurnRevertConflictChoice = "cancel" | "skip" | "overwrite";

export function showTurnRevertConflictDialog(input: {
  conflicts: readonly TurnCheckpointConflict[];
  cleanCount: number;
}): Promise<TurnRevertConflictChoice> {
  const { conflicts, cleanCount } = input;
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
  icon.style.setProperty("--panel-artwork", `url("data:image/svg+xml,${artwork})`);

  const copy = document.createElement("div");
  copy.className = "message-panel-copy";

  const title = document.createElement("h2");
  title.id = "turn-revert-conflict-title";
  const count = conflicts.length;
  title.textContent =
    count === 1
      ? t("1 conflicted file")
      : t("{count} conflicted files", { count: String(count) });

  const sub = document.createElement("p");
  sub.textContent = t("Moved to Recycle Bin before overwrite.");

  const list = document.createElement("ul");
  list.className = "turn-revert-conflict-list";
  for (const item of conflicts) {
    const li = document.createElement("li");
    const pathEl = document.createElement("span");
    pathEl.className = "turn-revert-conflict-path";
    pathEl.textContent = item.relativePath;
    pathEl.title = item.displayPath;

    const reasonEl = document.createElement("span");
    reasonEl.className = "turn-modified-files-tag is-conflict";
    reasonEl.textContent = item.reason;

    li.append(pathEl, reasonEl);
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
    skipBtn.textContent = t("Skip conflicts ({count})", {
      count: String(cleanCount),
    });
    actions.append(skipBtn);
  }

  const overwriteBtn = document.createElement("button");
  overwriteBtn.className = "message-panel-button message-panel-accept action-danger";
  overwriteBtn.type = "submit";
  overwriteBtn.value = "overwrite";
  overwriteBtn.textContent =
    cleanCount > 0 ? t("Overwrite all") : t("Overwrite");
  actions.append(overwriteBtn);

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
        resolve(val === "skip" || val === "overwrite" ? val : "cancel");
      },
      { once: true },
    );
  });
}
