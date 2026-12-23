import type {
  ComputerShortcutSummaryItem,
  ComputerUseAccelerationStatus,
} from "../../../../shared/computerUseAcceleration.js";
import type {
  ComputerLoginIdentity,
  ComputerLoginList,
} from "../../../../shared/computerLogins.js";
import {
  formatBrowserHistoryUrlDisplay,
  formatBrowserTabLabel,
  type BrowserHistoryEntry,
} from "../../../../shared/browser.js";
import { t } from "../../../../i18n/t.js";
import {
  Clock,
  Lock,
  Search,
  SquareChevronRight,
  createLucideIcon,
} from "../../ui/originalIcons.js";

export type ComputerUseDataTab = "logins" | "history" | "shortcuts";

function el<Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  className: string,
  text = "",
): HTMLElementTagNameMap[Tag] {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

function outlineIcon(
  def: Parameters<typeof createLucideIcon>[0],
  size = 14,
  strokeWidth = 1.8,
): SVGElement {
  return createLucideIcon(def, { size, strokeWidth });
}

function formatOriginHost(origin: string): string {
  try {
    return new URL(origin).host || origin;
  } catch {
    return origin;
  }
}

export class ComputerUseDataPanel {
  readonly root = el("div", "cu-data-panel");
  readonly clearButton: HTMLButtonElement;
  readonly searchInput: HTMLInputElement;

  private readonly tabButtons = new Map<ComputerUseDataTab, HTMLButtonElement>();
  private readonly tabCounts = new Map<ComputerUseDataTab, HTMLSpanElement>();
  private readonly listEl = el("div", "cu-list-rows cu-data-list");
  private readonly emptyEl = el("div", "cu-empty");
  private readonly onStatus?: (message: string | null, tone?: "error" | "ok") => void;

  private activeTab: ComputerUseDataTab = "logins";
  private searchQuery = "";
  private controlsEnabled = true;
  private busy = false;
  private disposed = false;

  private loginsAvailable = false;
  private logins: ComputerLoginIdentity[] = [];
  private loginsRefreshId = 0;

  private historyAvailable = false;
  private history: BrowserHistoryEntry[] = [];
  private historyRefreshId = 0;

  private shortcutsAvailable = false;
  private shortcutsStatus: ComputerUseAccelerationStatus | null = null;
  private shortcutsRefreshId = 0;

  private unsubLogins: (() => void) | null = null;
  private unsubHistory: (() => void) | null = null;

  constructor(options?: {
    initialTab?: ComputerUseDataTab;
    onStatus?: (message: string | null, tone?: "error" | "ok") => void;
  }) {
    if (options?.initialTab) this.activeTab = options.initialTab;
    if (options?.onStatus) this.onStatus = options.onStatus;

    const toolbar = el("div", "cu-toolbar");
    const seg = el("div", "cu-seg");
    seg.setAttribute("role", "tablist");
    seg.setAttribute("aria-label", t("Saved data"));

    const tabDefs: Array<{
      id: ComputerUseDataTab;
      label: string;
      icon: Parameters<typeof createLucideIcon>[0];
    }> = [
      { id: "logins", label: t("Saved logins"), icon: Lock },
      { id: "history", label: t("History"), icon: Clock },
      { id: "shortcuts", label: t("Shortcuts"), icon: SquareChevronRight },
    ];

    for (const def of tabDefs) {
      const btn = el("button", "cu-seg-btn");
      btn.type = "button";
      btn.dataset.cuDataTab = def.id;
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", String(def.id === this.activeTab));
      const labelSpan = el("span", "", def.label);
      const countSpan = el("span", "cu-seg-count", "0");
      btn.append(outlineIcon(def.icon, 14), labelSpan, countSpan);
      btn.addEventListener("click", () => {
        if (this.activeTab === def.id) return;
        this.activeTab = def.id;
        this.searchQuery = "";
        this.searchInput.value = "";
        this.onStatus?.(null);
        this.render();
      });
      this.tabButtons.set(def.id, btn);
      this.tabCounts.set(def.id, countSpan);
      seg.append(btn);
    }

    const toolbarRight = el("div", "cu-toolbar-right");
    const searchWrap = el("label", "cu-search");
    this.searchInput = document.createElement("input");
    this.searchInput.type = "text";
    this.searchInput.placeholder = t("Filter…");
    this.searchInput.spellcheck = false;
    this.searchInput.autocomplete = "off";
    this.searchInput.setAttribute("aria-label", t("Filter…"));
    this.searchInput.addEventListener("input", () => {
      this.searchQuery = this.searchInput.value;
      this.renderList();
    });
    searchWrap.append(outlineIcon(Search, 13, 1.9), this.searchInput);

    this.clearButton = el("button", "setting-btn is-danger", t("Clear all"));
    this.clearButton.type = "button";
    this.clearButton.dataset.action = "clear-cu-data";
    this.clearButton.addEventListener("click", () => {
      void this.handleClearActive();
    });

    toolbarRight.append(searchWrap, this.clearButton);
    toolbar.append(seg, toolbarRight);

    this.listEl.setAttribute("role", "tabpanel");
    this.emptyEl.hidden = true;
    this.root.append(toolbar, this.emptyEl, this.listEl);

    const bridge = window.jellybot;
    if (bridge?.onComputerLoginsChanged) {
      this.unsubLogins = bridge.onComputerLoginsChanged(() => {
        if (!this.disposed) void this.refreshLogins();
      });
    }
    if (bridge?.browser?.onHistoryChanged) {
      this.unsubHistory = bridge.browser.onHistoryChanged((entries) => {
        if (this.disposed || !Array.isArray(entries)) return;
        this.historyRefreshId += 1;
        this.historyAvailable = true;
        this.history = entries;
        this.render();
      });
    }

    this.render();
  }

  setControlsEnabled(enabled: boolean): void {
    this.controlsEnabled = enabled;
    this.syncButtons();
  }

  getActiveTab(): ComputerUseDataTab {
    return this.activeTab;
  }

  selectTab(tab: ComputerUseDataTab): void {
    if (this.activeTab === tab) return;
    this.activeTab = tab;
    this.searchQuery = "";
    this.searchInput.value = "";
    this.render();
  }

  async refresh(): Promise<void> {
    await Promise.all([
      this.refreshLogins(),
      this.refreshHistory(),
      this.refreshShortcuts(),
    ]);
  }

  async refreshLogins(): Promise<void> {
    const refreshId = ++this.loginsRefreshId;
    const bridge = window.jellybot;
    if (!bridge?.listComputerLogins) {
      this.loginsAvailable = false;
      this.logins = [];
      this.render();
      return;
    }
    try {
      const result = await bridge.listComputerLogins();
      if (this.disposed || refreshId !== this.loginsRefreshId) return;
      this.applyLogins(result ?? { available: false, entries: [] });
    } catch {
      if (this.disposed || refreshId !== this.loginsRefreshId) return;
      this.loginsAvailable = false;
      this.logins = [];
      this.render();
    }
  }

  async refreshHistory(): Promise<void> {
    const refreshId = ++this.historyRefreshId;
    const browserApi = window.jellybot?.browser;
    if (!browserApi?.getHistory) {
      this.historyAvailable = false;
      this.history = [];
      this.render();
      return;
    }
    try {
      const entries = await browserApi.getHistory();
      if (this.disposed || refreshId !== this.historyRefreshId) return;
      this.historyAvailable = true;
      this.history = Array.isArray(entries) ? entries : [];
      this.render();
    } catch {
      if (this.disposed || refreshId !== this.historyRefreshId) return;
      this.historyAvailable = false;
      this.history = [];
      this.render();
    }
  }

  async refreshShortcuts(): Promise<void> {
    const refreshId = ++this.shortcutsRefreshId;
    const bridge = window.jellybot;
    if (!bridge?.getComputerUseAccelerationStatus) {
      this.shortcutsAvailable = false;
      this.shortcutsStatus = null;
      this.render();
      return;
    }
    try {
      const status = await bridge.getComputerUseAccelerationStatus();
      if (this.disposed || refreshId !== this.shortcutsRefreshId) return;
      this.shortcutsAvailable = true;
      this.shortcutsStatus = status;
      this.render();
    } catch {
      if (this.disposed || refreshId !== this.shortcutsRefreshId) return;
      this.shortcutsAvailable = false;
      this.shortcutsStatus = null;
      this.render();
    }
  }

  destroy(): void {
    this.disposed = true;
    this.unsubLogins?.();
    this.unsubLogins = null;
    this.unsubHistory?.();
    this.unsubHistory = null;
  }

  private applyLogins(result: ComputerLoginList): void {
    this.loginsAvailable = result.available;
    this.logins = result.available ? result.entries : [];
    this.render();
  }

  private shortcutTotal(): number {
    const s = this.shortcutsStatus?.shortcuts;
    if (!s) return 0;
    return s.activeCount + s.staleCount + s.traceCount;
  }

  private render(): void {
    this.tabCounts.get("logins")!.textContent = String(this.logins.length);
    this.tabCounts.get("history")!.textContent = String(this.history.length);
    this.tabCounts.get("shortcuts")!.textContent = String(
      this.shortcutsStatus?.shortcuts.items.length ?? 0,
    );
    for (const [id, btn] of this.tabButtons) {
      const active = id === this.activeTab;
      btn.setAttribute("aria-selected", String(active));
      btn.setAttribute("tabindex", active ? "0" : "-1");
    }
    this.renderList();
    this.syncButtons();
  }

  private renderList(): void {
    const q = this.searchQuery.trim().toLowerCase();
    let rows: HTMLElement[] = [];
    let emptyText = "";

    if (this.activeTab === "logins") {
      if (!this.loginsAvailable && this.logins.length === 0) {
        emptyText = window.jellybot?.listComputerLogins
          ? t("System credential storage is unavailable.")
          : t("No saved logins");
      } else {
        const filtered = q
          ? this.logins.filter(
              (item) =>
                item.origin.toLowerCase().includes(q) ||
                item.account.toLowerCase().includes(q),
            )
          : this.logins;
        rows = filtered.map((entry) => this.loginRow(entry));
        emptyText = t("No saved logins");
      }
    } else if (this.activeTab === "history") {
      const filtered = q
        ? this.history.filter(
            (item) =>
              item.url.toLowerCase().includes(q) ||
              item.title.toLowerCase().includes(q),
          )
        : this.history;
      rows = filtered.map((entry) => this.historyRow(entry));
      emptyText = t("No saved URLs yet");
    } else {
      const items = this.shortcutsStatus?.shortcuts.items ?? [];
      const filtered = q
        ? items.filter(
            (item) =>
              item.title.toLowerCase().includes(q) ||
              item.triggers.some((trig) => trig.toLowerCase().includes(q)),
          )
        : items;
      rows = filtered.map((item) => this.shortcutRow(item));
      emptyText = t("No learned shortcuts yet");
    }

    if (rows.length === 0) {
      this.emptyEl.textContent = emptyText;
      this.emptyEl.hidden = false;
      this.listEl.hidden = true;
      this.listEl.replaceChildren();
    } else {
      this.emptyEl.hidden = true;
      this.listEl.hidden = false;
      this.listEl.replaceChildren(...rows);
    }
    this.syncButtons();
  }

  private loginRow(entry: ComputerLoginIdentity): HTMLElement {
    const row = el("div", "cu-data-row cu-saved-login-item");
    const lead = el("div", "cu-data-lead");
    const iconBox = el("span", "cu-row-icon");
    iconBox.append(outlineIcon(Lock, 14));

    const copy = el("div", "cu-data-copy");
    const titleRow = el("div", "cu-data-title-row");
    const title = el("span", "cu-data-title", formatOriginHost(entry.origin));
    title.title = entry.origin;
    titleRow.append(title);
    const meta = el("span", "cu-data-meta", entry.account);
    meta.title = entry.account;
    copy.append(titleRow, meta);
    lead.append(iconBox, copy);

    const remove = el("button", "action-ghost is-danger cu-remove-btn", t("Remove"));
    remove.type = "button";
    remove.dataset.action = "delete-saved-login";
    remove.dataset.loginOrigin = entry.origin;
    remove.dataset.loginAccount = entry.account;
    remove.setAttribute(
      "aria-label",
      t("Remove login for {account} at {origin}", {
        account: entry.account,
        origin: entry.origin,
      }),
    );
    remove.addEventListener("click", () => {
      void this.handleRemoveLogin(entry);
    });

    row.append(lead, remove);
    return row;
  }

  private historyRow(entry: BrowserHistoryEntry): HTMLElement {
    const row = el("div", "cu-data-row cu-browser-history-item");
    const lead = el("div", "cu-data-lead");
    const iconBox = el("span", "cu-row-icon");
    iconBox.append(outlineIcon(Clock, 14));

    const copy = el("div", "cu-data-copy");
    const titleRow = el("div", "cu-data-title-row");
    const title = el("span", "cu-data-title", formatBrowserTabLabel(entry.title, entry.url));
    title.title = entry.url;
    titleRow.append(title);
    const visits =
      entry.visitCount === 1
        ? t("1 visit")
        : t("{count} visits", { count: String(entry.visitCount) });
    const meta = el("span", "cu-data-meta", `${formatBrowserHistoryUrlDisplay(entry.url)} · ${visits}`);
    meta.title = entry.url;
    copy.append(titleRow, meta);
    lead.append(iconBox, copy);

    const remove = el("button", "action-ghost is-danger cu-remove-btn", t("Remove"));
    remove.type = "button";
    remove.dataset.action = "delete-browser-history";
    remove.dataset.historyUrl = entry.url;
    remove.setAttribute("aria-label", t("Remove {url} from history", { url: entry.url }));
    remove.addEventListener("click", () => {
      void this.handleRemoveHistory(entry);
    });

    row.append(lead, remove);
    return row;
  }

  private shortcutRow(item: ComputerShortcutSummaryItem): HTMLElement {
    const row = el("div", "cu-data-row cu-shortcut-item");
    const lead = el("div", "cu-data-lead");
    const iconBox = el("span", "cu-row-icon");
    iconBox.append(outlineIcon(SquareChevronRight, 14));

    const copy = el("div", "cu-data-copy");
    const titleRow = el("div", "cu-data-title-row");
    const title = el("span", "cu-data-title", item.title);
    titleRow.append(title);
    if (item.status === "stale") {
      const dot = el("span", "cu-stale-dot");
      dot.title = "Stale";
      dot.setAttribute("aria-label", "Stale");
      titleRow.append(dot);
    }

    const parts: string[] = [];
    if (item.triggers[0]) parts.push(item.triggers[0]);
    if (item.risk === "consequential") parts.push(t("Protected"));
    parts.push(t("{count} runs", { count: String(item.runs) }));
    const meta = el("span", "cu-data-meta", parts.join(" · "));
    copy.append(titleRow, meta);
    lead.append(iconBox, copy);

    const remove = el("button", "action-ghost is-danger cu-remove-btn", t("Remove"));
    remove.type = "button";
    remove.dataset.action = "delete-shortcut";
    remove.dataset.shortcutId = item.id;
    remove.setAttribute("aria-label", t("Remove shortcut {title}", { title: item.title }));
    remove.addEventListener("click", () => {
      void this.handleRemoveShortcut(item);
    });

    row.append(lead, remove);
    return row;
  }

  private syncButtons(): void {
    let canClear = false;
    let tabAvailable = false;
    if (this.activeTab === "logins") {
      tabAvailable = this.loginsAvailable;
      canClear = this.logins.length > 0;
    } else if (this.activeTab === "history") {
      tabAvailable = this.historyAvailable;
      canClear = this.history.length > 0;
    } else {
      tabAvailable = this.shortcutsAvailable;
      canClear = this.shortcutTotal() > 0;
    }
    this.clearButton.disabled = !this.controlsEnabled || !tabAvailable || this.busy || !canClear;
    for (const btn of this.listEl.querySelectorAll<HTMLButtonElement>("button.cu-remove-btn")) {
      btn.disabled = !this.controlsEnabled || !tabAvailable || this.busy;
    }
  }

  private async handleClearActive(): Promise<void> {
    if (this.busy) return;
    if (this.activeTab === "logins") {
      const bridge = window.jellybot;
      if (!bridge?.clearComputerLogins) return;
      this.busy = true;
      this.onStatus?.(null);
      this.syncButtons();
      try {
        const res = await bridge.clearComputerLogins();
        if (this.disposed) return;
        this.loginsRefreshId += 1;
        this.applyLogins(res.list);
        this.onStatus?.(
          res.clearedCount === 1
            ? t("Cleared 1 saved login.")
            : t("Cleared {count} saved logins.", { count: String(res.clearedCount) }),
          "ok",
        );
      } catch {
        if (!this.disposed) this.onStatus?.(t("Could not clear saved logins."), "error");
      } finally {
        this.busy = false;
        if (!this.disposed) this.syncButtons();
      }
      return;
    }

    if (this.activeTab === "history") {
      const browserApi = window.jellybot?.browser;
      if (!browserApi?.clearHistory) return;
      this.busy = true;
      this.onStatus?.(null);
      this.syncButtons();
      try {
        const res = await browserApi.clearHistory();
        if (this.disposed) return;
        this.historyRefreshId += 1;
        this.historyAvailable = true;
        this.history = res.entries;
        this.render();
        this.onStatus?.(
          res.clearedCount === 1
            ? t("Cleared 1 saved URL.")
            : t("Cleared {count} saved URLs.", { count: String(res.clearedCount) }),
          "ok",
        );
      } catch {
        if (!this.disposed) this.onStatus?.(t("Could not clear browser history."), "error");
      } finally {
        this.busy = false;
        if (!this.disposed) this.syncButtons();
      }
      return;
    }

    const bridge = window.jellybot;
    if (!bridge?.clearComputerUseShortcuts) return;
    this.busy = true;
    this.onStatus?.(null);
    this.syncButtons();
    try {
      const res = await bridge.clearComputerUseShortcuts();
      if (this.disposed) return;
      this.shortcutsRefreshId += 1;
      this.shortcutsAvailable = true;
      this.shortcutsStatus = res.status;
      this.render();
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

  private async handleRemoveLogin(entry: ComputerLoginIdentity): Promise<void> {
    const bridge = window.jellybot;
    if (!bridge?.removeComputerLogin || this.busy) return;
    this.busy = true;
    this.onStatus?.(null);
    this.syncButtons();
    try {
      const res = await bridge.removeComputerLogin(entry.origin, entry.account);
      if (this.disposed) return;
      this.loginsRefreshId += 1;
      this.applyLogins(res.list);
      if (res.removed) {
        this.onStatus?.(t("Removed saved login for {account}.", { account: entry.account }), "ok");
      } else {
        this.onStatus?.(t("Could not remove this login."), "error");
      }
    } catch {
      if (!this.disposed) this.onStatus?.(t("Could not remove this login."), "error");
    } finally {
      this.busy = false;
      if (!this.disposed) this.syncButtons();
    }
  }

  private async handleRemoveHistory(entry: BrowserHistoryEntry): Promise<void> {
    const browserApi = window.jellybot?.browser;
    if (!browserApi?.removeHistoryEntry || this.busy) return;
    this.busy = true;
    this.onStatus?.(null);
    this.syncButtons();
    try {
      const res = await browserApi.removeHistoryEntry(entry.url);
      if (this.disposed) return;
      this.historyRefreshId += 1;
      this.historyAvailable = true;
      this.history = res.entries;
      this.render();
      if (res.removed) {
        this.onStatus?.(t("Removed {url} from history.", { url: entry.url }), "ok");
      }
    } catch {
      if (!this.disposed) this.onStatus?.(t("Could not remove history URL."), "error");
    } finally {
      this.busy = false;
      if (!this.disposed) this.syncButtons();
    }
  }

  private async handleRemoveShortcut(item: ComputerShortcutSummaryItem): Promise<void> {
    const bridge = window.jellybot;
    if (!bridge?.deleteComputerUseShortcut || this.busy) return;
    this.busy = true;
    this.onStatus?.(null);
    this.syncButtons();
    try {
      const res = await bridge.deleteComputerUseShortcut(item.id);
      if (this.disposed) return;
      this.shortcutsRefreshId += 1;
      this.shortcutsAvailable = true;
      this.shortcutsStatus = res.status;
      this.render();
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
