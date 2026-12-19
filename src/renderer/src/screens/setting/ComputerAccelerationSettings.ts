import type {
  ComputerShortcutSummaryItem,
  ComputerUseAccelerationStatus,
} from "../../../../shared/computerUseAcceleration.js";
import { t } from "../../../../i18n/t.js";

function element<Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  className: string,
  text = "",
): HTMLElementTagNameMap[Tag] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function actionButton(label: string, action: string): HTMLButtonElement {
  const btn = element("button", "setting-btn", label);
  btn.type = "button";
  btn.dataset.action = action;
  return btn;
}

function toggleRow(labelText: string, input: HTMLInputElement, hintText?: string): HTMLElement {
  const row = element("label", "setting-toggle-row");
  if (hintText) {
    const copy = element("div", "setting-toggle-copy");
    copy.append(
      element("span", "setting-field-label", labelText),
      element("span", "setting-field-hint", hintText),
    );
    row.append(copy, input);
  } else {
    row.append(element("span", "setting-field-label", labelText), input);
  }
  return row;
}

export class ComputerAccelerationSettings {
  readonly root = element("div", "setting-mode-rows setting-computer-acceleration");
  readonly clearShortcutsButton = actionButton(t("Clear all"), "clear-shortcuts");
  private readonly shortcutsStatsEl = element("span", "setting-field-hint", t("Loading…"));
  private readonly listEl = element("div", "setting-mode-rows setting-computer-shortcuts-list");
  private readonly onStatus?: (message: string | null, tone?: "error" | "ok") => void;
  private statusSnapshot: ComputerUseAccelerationStatus | null = null;
  private controlsEnabled = true;
  private busy = false;
  private disposed = false;
  private refreshId = 0;

  constructor(options: {
    shortcutsToggle: HTMLInputElement;
    onStatus?: (message: string | null, tone?: "error" | "ok") => void;
  }) {
    if (options.onStatus) this.onStatus = options.onStatus;

    const shortcutsRow = toggleRow(
      t("Auto shortcuts"),
      options.shortcutsToggle,
    );
    const shortcutsActionRow = element("div", "setting-toggle-row setting-computer-acceleration-action");
    shortcutsActionRow.append(this.shortcutsStatsEl, this.clearShortcutsButton);

    this.listEl.hidden = true;
    this.root.append(shortcutsRow, shortcutsActionRow, this.listEl);

    this.clearShortcutsButton.addEventListener("click", () => {
      void this.handleClearShortcuts();
    });
    this.syncButtons();
  }

  setControlsEnabled(enabled: boolean): void {
    this.controlsEnabled = enabled;
    this.syncButtons();
  }

  async refresh(): Promise<void> {
    const refreshId = ++this.refreshId;
    const bridge = window.jellybot;
    if (!bridge?.getComputerUseAccelerationStatus) {
      this.statusSnapshot = null;
      this.shortcutsStatsEl.textContent = t("No learned shortcuts yet");
      this.listEl.hidden = true;
      this.listEl.replaceChildren();
      this.syncButtons();
      return;
    }
    try {
      const status = await bridge.getComputerUseAccelerationStatus();
      if (this.disposed || refreshId !== this.refreshId) return;
      this.applyStatus(status);
    } catch {
      if (this.disposed || refreshId !== this.refreshId) return;
      this.shortcutsStatsEl.textContent = t("Could not load shortcuts.");
      this.syncButtons();
    }
  }

  destroy(): void {
    this.disposed = true;
  }

  private applyStatus(status: ComputerUseAccelerationStatus): void {
    this.statusSnapshot = status;
    const { shortcuts } = status;

    if (shortcuts.activeCount === 0 && shortcuts.staleCount === 0 && shortcuts.traceCount === 0) {
      this.shortcutsStatsEl.textContent = t("No learned shortcuts yet");
    } else {
      this.shortcutsStatsEl.textContent = t(
        "{active} active · {stale} stale · {runs} runs · {traces} traces",
        {
          active: String(shortcuts.activeCount),
          stale: String(shortcuts.staleCount),
          runs: String(shortcuts.totalRuns),
          traces: String(shortcuts.traceCount),
        },
      );
    }

    if (shortcuts.items.length === 0) {
      this.listEl.hidden = true;
      this.listEl.replaceChildren();
    } else {
      this.listEl.hidden = false;
      this.listEl.replaceChildren(...shortcuts.items.map((item) => this.shortcutRow(item)));
    }
    this.syncButtons();
  }

  private shortcutRow(item: ComputerShortcutSummaryItem): HTMLElement {
    const row = element("div", "setting-toggle-row setting-computer-login setting-computer-shortcut-item");
    const copy = element("div", "setting-toggle-copy");

    const title = element("span", "setting-field-label", item.title);
    const statusParts: string[] = [];
    if (item.triggers[0]) statusParts.push(item.triggers[0]);
    if (item.risk === "consequential") {
      statusParts.push(t("Protected"));
    } else if (item.status === "stale") {
      statusParts.push(t("Stale"));
    }
    statusParts.push(t("{count} runs", { count: String(item.runs) }));
    const meta = element("span", "setting-field-hint", statusParts.join(" · "));
    copy.append(title, meta);

    const actions = element("div", "setting-card-actions");
    const remove = actionButton(t("Remove"), "delete-shortcut");
    remove.dataset.shortcutId = item.id;
    remove.setAttribute("aria-label", t("Remove shortcut {title}", { title: item.title }));
    remove.disabled = !this.controlsEnabled || this.busy;
    remove.addEventListener("click", () => {
      void this.handleDeleteShortcut(item);
    });
    actions.append(remove);

    row.append(copy, actions);
    return row;
  }

  private syncButtons(): void {
    const shortcutTotal =
      (this.statusSnapshot?.shortcuts.activeCount ?? 0) +
      (this.statusSnapshot?.shortcuts.staleCount ?? 0) +
      (this.statusSnapshot?.shortcuts.traceCount ?? 0);
    this.clearShortcutsButton.disabled = !this.controlsEnabled || this.busy || shortcutTotal === 0;
    for (const btn of this.listEl.querySelectorAll<HTMLButtonElement>('button[data-action="delete-shortcut"]')) {
      btn.disabled = !this.controlsEnabled || this.busy;
    }
  }

  private async handleClearShortcuts(): Promise<void> {
    const bridge = window.jellybot;
    if (!bridge?.clearComputerUseShortcuts || this.busy) return;
    this.busy = true;
    this.onStatus?.(null);
    this.syncButtons();
    try {
      const res = await bridge.clearComputerUseShortcuts();
      if (this.disposed) return;
      this.applyStatus(res.status);
      this.onStatus?.(
        t("Cleared {shortcuts} shortcuts and {traces} traces.", {
          shortcuts: String(res.clearedShortcuts),
          traces: String(res.clearedTraces),
        }),
        "ok",
      );
    } catch {
      if (!this.disposed) this.onStatus?.(t("Could not clear shortcuts."), "error");
    } finally {
      this.busy = false;
      if (!this.disposed) this.syncButtons();
    }
  }

  private async handleDeleteShortcut(item: ComputerShortcutSummaryItem): Promise<void> {
    const bridge = window.jellybot;
    if (!bridge?.deleteComputerUseShortcut || this.busy) return;
    this.busy = true;
    this.onStatus?.(null);
    this.syncButtons();
    try {
      const res = await bridge.deleteComputerUseShortcut(item.id);
      if (this.disposed) return;
      this.applyStatus(res.status);
      if (res.removed) {
        this.onStatus?.(t("Removed shortcut {title}.", { title: item.title }), "ok");
      }
    } catch {
      if (!this.disposed) this.onStatus?.(t("Could not remove shortcut."), "error");
    } finally {
      this.busy = false;
      if (!this.disposed) this.syncButtons();
    }
  }
}
