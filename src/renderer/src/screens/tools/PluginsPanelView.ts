import {
  AlertTriangle,
  AppWindowMac,
  ArrowUpCircle,
  Check,
  ChevronDown,
  ChevronLeft,
  Download,
  ExternalLink,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Square,
  Trash2,
} from "lucide";
import { AppDropdown } from "../../ui/appDropdown.js";
import { createSectionRenderer, type SectionRenderer } from "../../ui/dirtyRegion.js";
import { reconcileKeyedChildren } from "../../ui/reconcileKeyedChildren.js";
import { createLucideIcon } from "../../ui/originalIcons.js";
import { createKeyStatusBadge } from "../setting/keyStatusBadge.js";
import { t } from "../../../../i18n/t.js";
import {
  PLUGIN_ACTIVATION_MODES,
  comparePluginVersions,
  findInstalledPluginForOfficial,
  findOfficialPluginForInstalled,
  type OfficialPluginCatalogItem,
  type PluginActivationMode,
  type PluginPermission,
  type PluginPermissionDecision,
  type PluginRuntimeSummary,
  type PluginToolSummary,
} from "../../../../plugins/types.js";
import {
  activationDescription,
  activationLabel,
  createPluginIconElement,
  pluginAssetKindLabel,
  pluginEntrypointTypeLabel,
  pluginPermissionDescription,
  pluginPermissionLabel,
  pluginSourceLabel,
  pluginStatusChipClass,
  pluginStatusLabel,
} from "./pluginCopy.js";
import "./plugins.css";

export type PluginDetailTab = "overview" | "permissions" | "contents";

export type PluginWorkspaceOption = {
  id: string;
  name: string;
};

export type PluginLlmProviderOption = {
  id: string;
  name: string;
  model: string;
  isDefault?: boolean;
};

export type OfficialCatalogViewState = {
  status: "idle" | "loading" | "ready" | "error";
  items: OfficialPluginCatalogItem[];
  catalogHost: string;
  catalogPageUrl: string;
  errorMessage?: string;
  busySlug?: string | null;
};

export type PluginsPanelCallbacks = {
  onInstall?: () => void;
  onReload?: () => void;
  onInstallOfficial?: (slug: string) => void;
  onUpdateOfficial?: (slug: string, upgradeDir: string) => void;
  onRetryOfficialCatalog?: () => void;
  onOpenOfficialUrl?: (url: string) => void;
  onToggleEnabled?: (dir: string, enabled: boolean) => void;
  onStart?: (dir: string) => void;
  onStop?: (dir: string) => void;
  onRestart?: (dir: string) => void;
  onUpgrade?: (dir: string) => void;
  onDelete?: (dir: string) => void;
  onSetActivation?: (dir: string, activation: PluginActivationMode) => void;
  onSetLlmProvider?: (dir: string, providerId: string | null) => void;
  onSetScope?: (dir: string, workspaceIds: string[]) => void;
  onSaveSecret?: (dir: string, name: string, value: string) => void;
  onSetPermission?: (
    dir: string,
    permission: PluginPermission,
    decision: PluginPermissionDecision,
  ) => void;
  onSetFailClosed?: (dir: string, allowFailClosed: boolean) => void;
  onApproveUpdate?: (dir: string) => void;
  onResetHookCircuit?: (dir: string, hookId?: string) => void;
  onOpenSurface?: (
    dir: string,
    surfaceType: "aux_pane" | "window" | "global",
    entrypointId?: string,
  ) => void;
  onToolPermissionChange?: (registryName: string, level: 0 | 1 | 2) => void;
};

type DetailPayload = {
  plugin: PluginRuntimeSummary | null;
  tab: PluginDetailTab;
  workspaces: PluginWorkspaceOption[];
  llmProviders: PluginLlmProviderOption[];
  officialUpdate: OfficialPluginCatalogItem | null;
  officialBusy: boolean;
};

type OfficialRowRefs = {
  item: OfficialPluginCatalogItem;
  installedDir: string | null;
  iconKey: string;
  iconTd: HTMLTableCellElement;
  displayEl: HTMLSpanElement;
  metaEl: HTMLSpanElement;
  descEl: HTMLDivElement;
  actionKey: string;
  actionWrap: HTMLDivElement;
};

type PluginRowRefs = {
  plugin: PluginRuntimeSummary;
  iconKey: string;
  iconTd: HTMLTableCellElement;
  displayEl: HTMLSpanElement;
  metaEl: HTMLSpanElement;
  descTd: HTMLTableCellElement;
  statusChip: HTMLSpanElement;
  statusDot: HTMLSpanElement;
  statusText: Text;
  statusKey: string;
  toggle: HTMLInputElement;
  actionsKey: string;
  actionsWrap: HTMLDivElement;
};

export class PluginsPanelView {
  readonly root: HTMLElement;
  private readonly listView: HTMLElement;
  private readonly installedCountEl: HTMLSpanElement;
  private readonly emptyEl: HTMLElement;
  private readonly tableWrap: HTMLElement;
  private readonly tableBody: HTMLTableSectionElement;
  private readonly officialSection: HTMLElement;
  private readonly officialLinkBtn: HTMLButtonElement;
  private readonly officialLinkText: Text;
  private readonly officialSubEl: HTMLSpanElement;
  private readonly officialEmptyEl: HTMLElement;
  private readonly officialEmptyText: HTMLSpanElement;
  private readonly officialRetryBtn: HTMLButtonElement;
  private readonly officialTableWrap: HTMLElement;
  private readonly officialTableBody: HTMLTableSectionElement;
  private readonly rowRefs = new WeakMap<HTMLTableRowElement, PluginRowRefs>();
  private readonly officialRowRefs = new WeakMap<HTMLTableRowElement, OfficialRowRefs>();
  private readonly detailView: HTMLElement;
  private readonly detailSection: SectionRenderer<DetailPayload>;
  private readonly activeDetailDropdowns: Array<{ dispose: () => void }> = [];
  private plugins: PluginRuntimeSummary[] = [];
  private officialState: OfficialCatalogViewState = {
    status: "idle",
    items: [],
    catalogHost: "larryagent.net",
    catalogPageUrl: "https://larryagent.net/plugins/",
    busySlug: null,
  };
  private workspaces: PluginWorkspaceOption[] = [];
  private llmProviders: PluginLlmProviderOption[] = [];
  private selectedDir: string | null = null;
  private detailTab: PluginDetailTab = "overview";
  private callbacks: PluginsPanelCallbacks = {};

  constructor() {
    this.root = document.createElement("section");
    this.root.className = "tools-category-panel tools-mcp-section";
    this.root.dataset.category = "plugins";

    // ---- List View ----
    this.listView = document.createElement("div");
    this.listView.className = "plugin-list-view";

    // Installed section
    const installedSection = document.createElement("section");
    installedSection.className = "plugin-section";

    const header = document.createElement("div");
    header.className = "tools-mcp-header";

    const titles = document.createElement("div");
    titles.className = "tools-group-header plugin-section-header-inline";
    const title = document.createElement("h2");
    title.className = "tools-group-title";
    title.textContent = t("Installed");
    this.installedCountEl = document.createElement("span");
    this.installedCountEl.className = "plugin-section-sub";
    this.installedCountEl.textContent = "0";
    titles.append(title, this.installedCountEl);

    const actions = document.createElement("div");
    actions.className = "tools-mcp-actions";

    const installBtn = document.createElement("button");
    installBtn.type = "button";
    installBtn.className = "plugin-btn-local";
    installBtn.append(
      createLucideIcon(Plus, { size: 14 }),
      document.createTextNode(t("Install Local")),
    );
    installBtn.addEventListener("click", () => this.callbacks.onInstall?.());

    const reloadBtn = document.createElement("button");
    reloadBtn.type = "button";
    reloadBtn.className = "plugin-btn-outlined";
    reloadBtn.title = t("Re-read plugins.json and reconcile installed plugins");
    reloadBtn.append(
      createLucideIcon(RefreshCw, { size: 14 }),
      document.createTextNode(t("Reload")),
    );
    reloadBtn.addEventListener("click", () => this.callbacks.onReload?.());

    actions.append(installBtn, reloadBtn);
    header.append(titles, actions);

    this.emptyEl = document.createElement("p");
    this.emptyEl.className = "tools-mcp-empty";
    this.emptyEl.textContent = t("No plugins installed.");

    this.tableWrap = document.createElement("div");
    this.tableWrap.className = "tools-table-wrap";
    this.tableWrap.hidden = true;

    const table = buildPluginsTableSkeleton();
    this.tableBody = table.querySelector("tbody")!;
    this.tableWrap.append(table);

    installedSection.append(header, this.emptyEl, this.tableWrap);

    // Official section (from larryagent.net)
    this.officialSection = document.createElement("section");
    this.officialSection.className = "plugin-section plugin-official-section";
    this.officialSection.hidden = true;

    const officialHeader = document.createElement("div");
    officialHeader.className = "tools-mcp-header";

    const officialTitles = document.createElement("div");
    officialTitles.className = "tools-group-header plugin-section-header-inline";
    const officialTitle = document.createElement("h2");
    officialTitle.className = "tools-group-title";
    officialTitle.textContent = t("Official");

    this.officialLinkBtn = document.createElement("button");
    this.officialLinkBtn.type = "button";
    this.officialLinkBtn.className = "plugin-section-link";
    this.officialLinkText = document.createTextNode("larryagent.net");
    this.officialLinkBtn.append(
      this.officialLinkText,
      createLucideIcon(ExternalLink, { size: 12 }),
    );
    this.officialLinkBtn.addEventListener("click", () => {
      this.callbacks.onOpenOfficialUrl?.(this.officialState.catalogPageUrl);
    });
    officialTitles.append(officialTitle, this.officialLinkBtn);

    this.officialSubEl = document.createElement("span");
    this.officialSubEl.className = "plugin-section-sub";
    officialHeader.append(officialTitles, this.officialSubEl);

    this.officialEmptyEl = document.createElement("div");
    this.officialEmptyEl.className = "tools-mcp-empty plugin-official-empty";
    this.officialEmptyText = document.createElement("span");
    this.officialRetryBtn = document.createElement("button");
    this.officialRetryBtn.type = "button";
    this.officialRetryBtn.className = "plugin-action-btn";
    this.officialRetryBtn.textContent = t("Retry");
    this.officialRetryBtn.hidden = true;
    this.officialRetryBtn.addEventListener("click", () => {
      this.callbacks.onRetryOfficialCatalog?.();
    });
    this.officialEmptyEl.append(this.officialEmptyText, this.officialRetryBtn);

    this.officialTableWrap = document.createElement("div");
    this.officialTableWrap.className = "tools-table-wrap";
    this.officialTableWrap.hidden = true;

    const officialTable = buildOfficialPluginsTableSkeleton();
    this.officialTableBody = officialTable.querySelector("tbody")!;
    this.officialTableWrap.append(officialTable);

    this.officialSection.append(
      officialHeader,
      this.officialEmptyEl,
      this.officialTableWrap,
    );

    this.listView.append(installedSection, this.officialSection);

    // ---- Detail View ----
    this.detailView = document.createElement("div");
    this.detailView.className = "plugin-detail";
    this.detailView.hidden = true;

    this.detailSection = createSectionRenderer<DetailPayload>({
      signature: (payload) =>
        JSON.stringify([
          payload.plugin,
          payload.tab,
          payload.workspaces,
          payload.llmProviders,
          payload.officialUpdate?.slug ?? null,
          payload.officialUpdate?.version ?? null,
          payload.officialBusy,
        ]),
      render: (payload) => {
        this.disposeDetailDropdowns();
        if (!payload.plugin) {
          this.detailView.replaceChildren();
          return;
        }
        this.detailView.replaceChildren(
          ...this.buildDetailNodes(
            payload.plugin,
            payload.tab,
            payload.workspaces,
            payload.llmProviders,
            payload.officialUpdate,
            payload.officialBusy,
          ),
        );
      },
    });

    this.root.append(this.listView, this.detailView);
  }

  setCallbacks(callbacks: PluginsPanelCallbacks): void {
    this.callbacks = callbacks;
  }

  setWorkspaces(workspaces: PluginWorkspaceOption[]): void {
    this.workspaces = workspaces;
    this.syncViews();
  }

  setLlmProviders(providers: PluginLlmProviderOption[]): void {
    this.llmProviders = providers;
    this.syncViews();
  }

  setPlugins(plugins: PluginRuntimeSummary[]): void {
    this.plugins = plugins;
    if (this.selectedDir && !plugins.some((p) => p.dir === this.selectedDir)) {
      this.selectedDir = null;
    }
    this.renderList();
    this.renderOfficialList();
    this.syncViews();
  }

  setOfficialCatalog(state: OfficialCatalogViewState): void {
    this.officialState = state;
    this.renderOfficialList();
    this.syncViews();
  }

  getOfficialUpdateCount(): number {
    let count = 0;
    for (const item of this.officialState.items) {
      const inst = findInstalledPluginForOfficial(item, this.plugins);
      if (
        inst &&
        inst.source !== "bundled" &&
        comparePluginVersions(item.version, inst.version) > 0
      ) {
        count += 1;
      }
    }
    return count;
  }

  selectPlugin(dir: string | null, tab: PluginDetailTab = "overview"): void {
    this.selectedDir = dir;
    this.detailTab = tab;
    this.syncViews();
  }

  getSelectedPluginDir(): string | null {
    return this.selectedDir;
  }

  buildSearchTable(plugins: PluginRuntimeSummary[]): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "tools-table-wrap";
    const table = buildPluginsTableSkeleton();
    const tbody = table.querySelector("tbody")!;
    for (const plugin of plugins) {
      tbody.append(this.buildPluginRow(plugin));
    }
    wrap.append(table);
    return wrap;
  }

  buildOfficialSearchTable(items: OfficialPluginCatalogItem[]): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "tools-table-wrap";
    const table = buildOfficialPluginsTableSkeleton();
    const tbody = table.querySelector("tbody")!;
    for (const item of items) {
      tbody.append(this.buildOfficialRow(item));
    }
    wrap.append(table);
    return wrap;
  }

  dispose(): void {
    this.disposeDetailDropdowns();
  }

  private disposeDetailDropdowns(): void {
    for (const dd of this.activeDetailDropdowns) dd.dispose();
    this.activeDetailDropdowns.length = 0;
  }

  private renderList(): void {
    const hasItems = this.plugins.length > 0;
    this.installedCountEl.textContent = String(this.plugins.length);
    this.emptyEl.hidden = hasItems;
    this.tableWrap.hidden = !hasItems;
    reconcileKeyedChildren(this.tableBody, this.plugins, {
      key: (plugin) => plugin.dir,
      signature: (plugin) =>
        JSON.stringify([
          plugin.dir,
          plugin.displayName,
          plugin.version,
          plugin.description,
          plugin.logoDataUri,
          plugin.activation,
          plugin.source,
          plugin.status,
          plugin.enabled,
          plugin.entrypoints.map((e) => `${e.type}:${e.id}`),
        ]),
      create: (plugin) => this.buildPluginRow(plugin),
      update: (row, plugin) => this.updatePluginRow(row as HTMLTableRowElement, plugin),
    });
  }

  private renderOfficialList(): void {
    const { status, items, catalogHost, errorMessage, busySlug } = this.officialState;
    if (status === "idle") {
      this.officialSection.hidden = true;
      return;
    }
    this.officialSection.hidden = false;
    this.officialLinkText.textContent = catalogHost || "larryagent.net";

    const updateCount = this.getOfficialUpdateCount();
    if (status === "loading" && items.length === 0) {
      this.officialSubEl.textContent = "";
    } else if (items.length > 0) {
      this.officialSubEl.textContent =
        updateCount > 0
          ? t("{count} · {updates} update", {
              count: items.length,
              updates: updateCount,
            })
          : String(items.length);
    } else {
      this.officialSubEl.textContent = "0";
    }

    const hasItems = items.length > 0;
    this.officialTableWrap.hidden = !hasItems;
    this.officialEmptyEl.hidden = hasItems;
    if (!hasItems) {
      if (status === "loading") {
        this.officialEmptyText.textContent = t("Loading official plugins…");
        this.officialRetryBtn.hidden = true;
      } else if (status === "error") {
        this.officialEmptyText.textContent =
          errorMessage || t("Could not load official plugins.");
        this.officialRetryBtn.hidden = false;
      } else {
        this.officialEmptyText.textContent = t("No official plugins available.");
        this.officialRetryBtn.hidden = true;
      }
    }

    reconcileKeyedChildren(this.officialTableBody, items, {
      key: (item) => item.slug,
      signature: (item) => {
        const inst = findInstalledPluginForOfficial(item, this.plugins);
        return JSON.stringify([
          item.slug,
          item.name,
          item.version,
          item.size,
          item.summary,
          item.iconDataUri ?? "",
          inst?.dir ?? null,
          inst?.version ?? null,
          inst?.source ?? null,
          busySlug === item.slug,
        ]);
      },
      create: (item) => this.buildOfficialRow(item),
      update: (row, item) => this.updateOfficialRow(row as HTMLTableRowElement, item),
    });
  }

  private buildOfficialRow(item: OfficialPluginCatalogItem): HTMLTableRowElement {
    const tr = document.createElement("tr");
    tr.dataset.officialSlug = item.slug;

    const iconTd = document.createElement("td");
    iconTd.className = "tools-col-icon";

    const nameTd = document.createElement("td");
    nameTd.className = "tools-col-name";
    const nameBlock = document.createElement("div");
    nameBlock.className = "tools-tool-name-block";
    const displayEl = document.createElement("span");
    displayEl.className = "tools-tool-display-name";
    const metaEl = document.createElement("span");
    metaEl.className = "plugin-name-meta";
    nameBlock.append(displayEl, metaEl);
    nameTd.append(nameBlock);

    const descTd = document.createElement("td");
    descTd.className = "tools-col-desc";
    const descEl = document.createElement("div");
    descEl.className = "plugin-desc-clamp";
    descTd.append(descEl);

    const actionTd = document.createElement("td");
    actionTd.className = "tools-col-actions";
    const actionWrap = document.createElement("div");
    actionWrap.className = "plugin-row-actions plugin-official-row-actions";
    actionTd.append(actionWrap);

    const refs: OfficialRowRefs = {
      item,
      installedDir: null,
      iconKey: "",
      iconTd,
      displayEl,
      metaEl,
      descEl,
      actionKey: "",
      actionWrap,
    };
    this.officialRowRefs.set(tr, refs);
    tr.append(iconTd, nameTd, descTd, actionTd);
    this.updateOfficialRow(tr, item);
    return tr;
  }

  private updateOfficialRowIcon(
    refs: OfficialRowRefs,
    item: OfficialPluginCatalogItem,
  ): void {
    const iconKey = `${item.slug}|${item.iconDataUri ?? ""}`;
    if (refs.iconKey === iconKey) return;
    refs.iconKey = iconKey;
    refs.iconTd.replaceChildren(
      createPluginIconElement(
        {
          dir: item.slug,
          displayName: item.name,
          ...(item.iconDataUri ? { logoDataUri: item.iconDataUri } : {}),
        },
        "row",
      ),
    );
  }

  private updateOfficialRowMeta(
    refs: OfficialRowRefs,
    item: OfficialPluginCatalogItem,
    inst: PluginRuntimeSummary | null,
    hasUpdate: boolean,
  ): void {
    if (hasUpdate && inst) {
      const verSpan = document.createElement("span");
      verSpan.className = "plugin-update-ver";
      verSpan.textContent = `v${item.version}`;
      const suffix = item.size ? ` · ${item.size}` : "";
      refs.metaEl.replaceChildren(
        document.createTextNode(`v${inst.version} → `),
        verSpan,
        ...(suffix ? [document.createTextNode(suffix)] : []),
      );
      refs.metaEl.title = `v${inst.version} → v${item.version}${suffix}`;
      return;
    }
    const metaText = item.size ? `v${item.version} · ${item.size}` : `v${item.version}`;
    if (refs.metaEl.textContent !== metaText) {
      refs.metaEl.textContent = metaText;
      refs.metaEl.title = metaText;
    }
  }

  private updateOfficialRowAction(
    refs: OfficialRowRefs,
    item: OfficialPluginCatalogItem,
    hasUpdate: boolean,
    isInstalledLatest: boolean,
    isBusy: boolean,
  ): void {
    const actionState = isInstalledLatest
      ? "installed"
      : hasUpdate
        ? isBusy
          ? "updating"
          : "update"
        : isBusy
          ? "installing"
          : "install";
    const actionKey = `${actionState}|${item.slug}|${refs.installedDir ?? ""}`;
    if (refs.actionKey === actionKey) return;
    refs.actionKey = actionKey;

    if (actionState === "installed") {
      const badge = document.createElement("span");
      badge.className = "plugin-official-installed";
      badge.append(
        createLucideIcon(Check, { size: 13 }),
        document.createTextNode(t("Installed")),
      );
      refs.actionWrap.replaceChildren(badge);
      return;
    }

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "plugin-action-btn is-official";
    btn.disabled = isBusy;
    if (isBusy) {
      const spin = createLucideIcon(Loader2, { size: 13 });
      spin.classList.add("is-spinning");
      btn.append(spin, document.createTextNode(t("Downloading…")));
    } else if (actionState === "update") {
      btn.dataset.officialAction = "update";
      btn.append(
        createLucideIcon(ArrowUpCircle, { size: 13 }),
        document.createTextNode(t("Update")),
      );
      btn.addEventListener("click", () => {
        if (refs.installedDir) {
          this.callbacks.onUpdateOfficial?.(refs.item.slug, refs.installedDir);
        }
      });
    } else {
      btn.dataset.officialAction = "install";
      btn.append(
        createLucideIcon(Download, { size: 13 }),
        document.createTextNode(t("Install")),
      );
      btn.addEventListener("click", () => {
        this.callbacks.onInstallOfficial?.(refs.item.slug);
      });
    }
    refs.actionWrap.replaceChildren(btn);
  }

  private updateOfficialRow(
    row: HTMLTableRowElement,
    item: OfficialPluginCatalogItem,
  ): void {
    const refs = this.officialRowRefs.get(row);
    if (!refs) return;
    refs.item = item;
    row.dataset.officialSlug = item.slug;

    this.updateOfficialRowIcon(refs, item);

    if (refs.displayEl.textContent !== item.name) {
      refs.displayEl.textContent = item.name;
      refs.displayEl.title = item.name;
    }

    const inst = findInstalledPluginForOfficial(item, this.plugins);
    refs.installedDir = inst?.dir ?? null;
    const hasUpdate = Boolean(
      inst &&
        inst.source !== "bundled" &&
        comparePluginVersions(item.version, inst.version) > 0,
    );
    const isInstalledLatest = Boolean(inst && !hasUpdate);
    const isBusy = this.officialState.busySlug === item.slug;

    this.updateOfficialRowMeta(refs, item, inst, hasUpdate);

    if (refs.descEl.textContent !== item.summary) {
      refs.descEl.textContent = item.summary;
      refs.descEl.title = item.summary;
    }

    this.updateOfficialRowAction(refs, item, hasUpdate, isInstalledLatest, isBusy);
  }

  private getOfficialUpdateForInstalled(
    plugin: PluginRuntimeSummary,
  ): OfficialPluginCatalogItem | null {
    if (plugin.source === "bundled" || plugin.source === "linked") return null;
    const match = findOfficialPluginForInstalled(plugin, this.officialState.items);
    if (!match) return null;
    return comparePluginVersions(match.version, plugin.version) > 0 ? match : null;
  }

  private syncViews(): void {
    const selected = this.selectedDir
      ? this.plugins.find((p) => p.dir === this.selectedDir) ?? null
      : null;
    if (!selected) {
      this.listView.hidden = false;
      this.detailView.hidden = true;
      this.detailSection.update({
        plugin: null,
        tab: this.detailTab,
        workspaces: this.workspaces,
        llmProviders: this.llmProviders,
        officialUpdate: null,
        officialBusy: false,
      });
      return;
    }
    const officialUpdate = this.getOfficialUpdateForInstalled(selected);
    const officialBusy = Boolean(
      officialUpdate && this.officialState.busySlug === officialUpdate.slug,
    );
    this.listView.hidden = true;
    this.detailView.hidden = false;
    this.detailSection.update({
      plugin: selected,
      tab: this.detailTab,
      workspaces: this.workspaces,
      llmProviders: this.llmProviders,
      officialUpdate,
      officialBusy,
    });
  }

  private buildPluginRow(plugin: PluginRuntimeSummary): HTMLTableRowElement {
    const tr = document.createElement("tr");
    tr.dataset.pluginDir = plugin.dir;

    const iconTd = document.createElement("td");
    iconTd.className = "tools-col-icon";

    const nameTd = document.createElement("td");
    nameTd.className = "tools-col-name";
    const nameBlock = document.createElement("div");
    nameBlock.className = "tools-tool-name-block";
    const displayEl = document.createElement("span");
    displayEl.className = "tools-tool-display-name";
    const metaEl = document.createElement("span");
    metaEl.className = "plugin-name-meta";
    nameBlock.append(displayEl, metaEl);
    nameTd.append(nameBlock);

    const descTd = document.createElement("td");
    descTd.className = "tools-col-desc";

    const statusTd = document.createElement("td");
    statusTd.className = "tools-col-status";
    const statusChip = document.createElement("span");
    statusChip.className = `nws-chip ${pluginStatusChipClass(plugin.status)}`;
    const statusDot = document.createElement("span");
    statusDot.className = "plugin-chip-dot";
    statusDot.setAttribute("aria-hidden", "true");
    statusDot.hidden = plugin.status !== "running";
    const statusText = document.createTextNode(pluginStatusLabel(plugin.status));
    statusChip.append(statusDot, statusText);
    statusTd.append(statusChip);

    const enabledTd = document.createElement("td");
    enabledTd.className = "tools-col-enabled";
    const toggleWrap = document.createElement("label");
    toggleWrap.className = "plugin-toggle-wrap";
    const toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.className = "plugin-toggle";
    toggleWrap.append(toggle);
    enabledTd.append(toggleWrap);

    const actionsTd = document.createElement("td");
    actionsTd.className = "tools-col-actions";
    const actionsWrap = document.createElement("div");
    actionsWrap.className = "plugin-row-actions";
    actionsTd.append(actionsWrap);

    const refs: PluginRowRefs = {
      plugin,
      iconKey: "",
      iconTd,
      displayEl,
      metaEl,
      descTd,
      statusChip,
      statusDot,
      statusText,
      statusKey: plugin.status,
      toggle,
      actionsKey: "",
      actionsWrap,
    };
    this.rowRefs.set(tr, refs);

    tr.addEventListener("click", (event) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("button, input, label, .plugin-toggle-wrap")) return;
      this.selectPlugin(refs.plugin.dir, "overview");
    });

    toggle.addEventListener("change", () => {
      const current = refs.plugin;
      if (toggle.dataset.locked === "1") {
        toggle.checked = current.enabled;
        return;
      }
      this.callbacks.onToggleEnabled?.(current.dir, toggle.checked);
    });

    tr.append(iconTd, nameTd, descTd, statusTd, enabledTd, actionsTd);
    this.updatePluginRow(tr, plugin);
    return tr;
  }

  private updatePluginRowIcon(refs: PluginRowRefs, plugin: PluginRuntimeSummary): void {
    const iconKey = `${plugin.dir}|${plugin.logoDataUri ?? ""}`;
    if (refs.iconKey === iconKey) return;
    refs.iconKey = iconKey;
    refs.iconTd.replaceChildren(createPluginIconElement(plugin, "row"));
  }

  private updatePluginRowActions(refs: PluginRowRefs, plugin: PluginRuntimeSummary): void {
    const winEntrypoint = plugin.entrypoints.find((ep) => ep.type === "window");
    const primaryKind =
      plugin.status === "pending_approval"
        ? "review"
        : plugin.status === "needs_setup"
          ? "setup"
          : "details";
    const isBundled = plugin.source === "bundled";
    const actionsKey = `${winEntrypoint?.id ?? ""}|${primaryKind}|${isBundled ? "1" : "0"}`;
    if (refs.actionsKey === actionsKey) return;
    refs.actionsKey = actionsKey;

    const buttons: HTMLButtonElement[] = [];

    if (winEntrypoint) {
      const winBtn = document.createElement("button");
      winBtn.type = "button";
      winBtn.className = "plugin-action-btn is-icon";
      winBtn.title = t("Open Window");
      winBtn.setAttribute("aria-label", t("Open Window"));
      winBtn.append(createLucideIcon(ExternalLink, { size: 13 }));
      winBtn.addEventListener("click", () => {
        this.callbacks.onOpenSurface?.(refs.plugin.dir, "window", winEntrypoint.id);
      });
      buttons.push(winBtn);
    }

    if (primaryKind === "review" || primaryKind === "setup") {
      const primaryBtn = document.createElement("button");
      primaryBtn.type = "button";
      primaryBtn.className = "plugin-action-btn";
      if (primaryKind === "review") {
        primaryBtn.textContent = t("Review");
        primaryBtn.addEventListener("click", () => {
          this.selectPlugin(refs.plugin.dir, "permissions");
        });
      } else {
        primaryBtn.textContent = t("Setup");
        primaryBtn.addEventListener("click", () => {
          this.selectPlugin(refs.plugin.dir, "overview");
        });
      }
      buttons.push(primaryBtn);
    }

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "plugin-action-btn is-icon is-danger";
    delBtn.title = isBundled
      ? t("Built-in plugins can only be disabled.")
      : t("Delete");
    delBtn.setAttribute("aria-label", delBtn.title);
    delBtn.disabled = isBundled;
    if (isBundled) delBtn.dataset.locked = "1";
    delBtn.append(createLucideIcon(Trash2, { size: 13 }));
    delBtn.addEventListener("click", () => {
      if (refs.plugin.source === "bundled") return;
      this.callbacks.onDelete?.(refs.plugin.dir);
    });
    buttons.push(delBtn);

    refs.actionsWrap.replaceChildren(...buttons);
  }

  private updatePluginRow(row: HTMLTableRowElement, plugin: PluginRuntimeSummary): void {
    const refs = this.rowRefs.get(row);
    if (!refs) return;
    refs.plugin = plugin;
    row.dataset.pluginDir = plugin.dir;

    this.updatePluginRowIcon(refs, plugin);

    if (refs.displayEl.textContent !== plugin.displayName) {
      refs.displayEl.textContent = plugin.displayName;
      refs.displayEl.title = plugin.displayName;
    }

    const metaText = `v${plugin.version}`;
    if (refs.metaEl.textContent !== metaText) {
      refs.metaEl.textContent = metaText;
      refs.metaEl.title = metaText;
    }

    if (refs.descTd.textContent !== plugin.description) {
      refs.descTd.textContent = plugin.description;
      refs.descTd.title = plugin.description;
    }

    if (refs.statusKey !== plugin.status) {
      refs.statusKey = plugin.status;
      refs.statusChip.className = `nws-chip ${pluginStatusChipClass(plugin.status)}`;
      refs.statusDot.hidden = plugin.status !== "running";
      refs.statusText.textContent = pluginStatusLabel(plugin.status);
    }

    refs.toggle.checked = plugin.enabled;
    const toggleLocked =
      plugin.status === "needs_setup" || plugin.status === "pending_approval";
    refs.toggle.disabled = toggleLocked;
    if (toggleLocked) refs.toggle.dataset.locked = "1";
    else delete refs.toggle.dataset.locked;
    refs.toggle.setAttribute("aria-label", t("Enable {name}", { name: plugin.displayName }));

    this.updatePluginRowActions(refs, plugin);
  }

  private buildDetailNodes(
    plugin: PluginRuntimeSummary,
    activeTab: PluginDetailTab,
    workspaces: PluginWorkspaceOption[],
    llmProviders: PluginLlmProviderOption[],
    officialUpdate: OfficialPluginCatalogItem | null,
    officialBusy: boolean,
  ): HTMLElement[] {
    const nodes: HTMLElement[] = [];

    // Header
    const head = document.createElement("div");
    head.className = "plugin-detail-head";

    const lead = document.createElement("div");
    lead.className = "plugin-detail-lead";
    lead.append(createPluginIconElement(plugin, "detail"));

    const titleCol = document.createElement("div");
    titleCol.className = "plugin-detail-title-col";

    const titleRow = document.createElement("div");
    titleRow.className = "plugin-title-row";
    const heading = document.createElement("h2");
    heading.className = "plugin-detail-title";
    heading.textContent = plugin.displayName;
    const version = document.createElement("span");
    version.className = "plugin-version";
    version.textContent = `v${plugin.version}`;
    titleRow.append(heading, version, buildStatusChip(plugin.status));

    const desc = document.createElement("p");
    desc.className = "plugin-desc";
    desc.textContent = plugin.description;
    titleCol.append(titleRow, desc);

    if (plugin.errorMessage) {
      const errEl = document.createElement("p");
      errEl.className = "plugin-detail-error";
      errEl.textContent = plugin.errorMessage;
      titleCol.append(errEl);
    }

    lead.append(titleCol);

    const headActions = document.createElement("div");
    headActions.className = "plugin-detail-head-actions";

    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "plugin-btn-outlined plugin-detail-back-btn";
    backBtn.append(
      createLucideIcon(ChevronLeft, { size: 13 }),
      document.createTextNode(t("Plugins")),
    );
    backBtn.addEventListener("click", () => this.selectPlugin(null));
    headActions.append(backBtn);

    if (plugin.status === "running") {
      const restartBtn = document.createElement("button");
      restartBtn.type = "button";
      restartBtn.className = "plugin-btn-outlined";
      restartBtn.append(
        createLucideIcon(RefreshCw, { size: 12 }),
        document.createTextNode(t("Restart")),
      );
      restartBtn.addEventListener("click", () => this.callbacks.onRestart?.(plugin.dir));

      const stopBtn = document.createElement("button");
      stopBtn.type = "button";
      stopBtn.className = "plugin-btn-outlined";
      stopBtn.append(
        createLucideIcon(Square, { size: 12 }),
        document.createTextNode(t("Stop")),
      );
      stopBtn.addEventListener("click", () => this.callbacks.onStop?.(plugin.dir));
      headActions.append(restartBtn, stopBtn);
    } else if (plugin.status === "stopped" || plugin.status === "error") {
      const startBtn = document.createElement("button");
      startBtn.type = "button";
      startBtn.className = "plugin-btn-primary action-primary";
      startBtn.append(
        createLucideIcon(Play, { size: 12 }),
        document.createTextNode(t("Start")),
      );
      startBtn.addEventListener("click", () => this.callbacks.onStart?.(plugin.dir));
      headActions.append(startBtn);
    }

    const isBundled = plugin.source === "bundled";
    const upgradeBtn = document.createElement("button");
    upgradeBtn.type = "button";
    upgradeBtn.className = "plugin-btn-outlined plugin-detail-upgrade-btn";
    upgradeBtn.disabled = isBundled || officialBusy;
    if (isBundled) upgradeBtn.dataset.locked = "1";
    upgradeBtn.title = isBundled
      ? t("Built-in plugins are updated with Larry Agent.")
      : "";
    if (officialUpdate) {
      if (officialBusy) {
        const spin = createLucideIcon(Loader2, { size: 13 });
        spin.classList.add("is-spinning");
        upgradeBtn.append(spin, document.createTextNode(t("Downloading…")));
      } else {
        upgradeBtn.append(
          createLucideIcon(ArrowUpCircle, { size: 13 }),
          document.createTextNode(
            t("Update to v{version}", { version: officialUpdate.version }),
          ),
        );
      }
      upgradeBtn.addEventListener("click", () => {
        if (isBundled || officialBusy) return;
        this.callbacks.onUpdateOfficial?.(officialUpdate.slug, plugin.dir);
      });
    } else {
      upgradeBtn.append(
        createLucideIcon(ArrowUpCircle, { size: 13 }),
        document.createTextNode(t("Upgrade")),
      );
      upgradeBtn.addEventListener("click", () => {
        if (isBundled) return;
        this.callbacks.onUpgrade?.(plugin.dir);
      });
    }

    const uninstallBtn = document.createElement("button");
    uninstallBtn.type = "button";
    uninstallBtn.className = "plugin-btn-outlined is-danger";
    uninstallBtn.disabled = isBundled;
    if (isBundled) uninstallBtn.dataset.locked = "1";
    uninstallBtn.title = isBundled ? t("Built-in plugins can only be disabled.") : "";
    uninstallBtn.append(
      createLucideIcon(Trash2, { size: 13 }),
      document.createTextNode(t("Uninstall")),
    );
    uninstallBtn.addEventListener("click", () => {
      if (isBundled) return;
      this.callbacks.onDelete?.(plugin.dir);
    });
    headActions.append(upgradeBtn, uninstallBtn);

    head.append(lead, headActions);
    nodes.push(head);

    // Segmented detail tabs
    const tabs = document.createElement("div");
    tabs.className = "plugin-tabs";
    tabs.setAttribute("role", "tablist");
    const tabDefs: Array<{ id: PluginDetailTab; label: string }> = [
      { id: "overview", label: t("Overview") },
      {
        id: "permissions",
        label: `${t("Permissions")} (${plugin.declaredPermissions.length})`,
      },
      { id: "contents", label: t("Contents") },
    ];
    for (const tabDef of tabDefs) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "plugin-tab-btn";
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", String(activeTab === tabDef.id));
      btn.textContent = tabDef.label;
      btn.addEventListener("click", () => {
        if (this.detailTab === tabDef.id) return;
        this.detailTab = tabDef.id;
        this.syncViews();
      });
      tabs.append(btn);
    }
    nodes.push(tabs);

    if (activeTab === "overview") {
      nodes.push(...this.buildDetailOverview(plugin, workspaces, llmProviders));
    } else if (activeTab === "permissions") {
      nodes.push(...this.buildDetailPermissions(plugin));
    } else {
      nodes.push(...this.buildDetailContents(plugin));
    }

    return nodes;
  }

  private buildDetailOverview(
    plugin: PluginRuntimeSummary,
    workspaces: PluginWorkspaceOption[],
    llmProviders: PluginLlmProviderOption[],
  ): HTMLElement[] {
    const runtimeCard = document.createElement("div");
    runtimeCard.className = "plugin-panel-card is-flush";

    const runtimeHead = document.createElement("div");
    runtimeHead.className = "plugin-panel-section-head";
    runtimeHead.textContent = t("Runtime");
    runtimeCard.append(runtimeHead);

    const list = document.createElement("div");
    list.className = "plugin-kv-list";

    const addRow = (label: string, valueNode: HTMLElement): void => {
      const row = document.createElement("div");
      row.className = "plugin-kv-row";
      const labelEl = document.createElement("span");
      labelEl.className = "plugin-kv-label";
      labelEl.textContent = label;
      const valEl = document.createElement("div");
      valEl.className = "plugin-kv-value";
      valEl.append(valueNode);
      row.append(labelEl, valEl);
      list.append(row);
    };

    const dirCode = document.createElement("code");
    dirCode.textContent = plugin.dir;
    dirCode.title = plugin.installPath;
    addRow(t("Directory"), dirCode);

    const sourceChip = document.createElement("span");
    sourceChip.className = "nws-chip is-neutral";
    sourceChip.textContent = pluginSourceLabel(plugin.source);
    addRow(t("Source"), sourceChip);

    const hashCode = document.createElement("code");
    hashCode.textContent = plugin.bundleHash.slice(0, 12);
    hashCode.title = plugin.bundleHash;
    addRow(t("Bundle Hash"), hashCode);

    const dataCode = document.createElement("code");
    dataCode.textContent = "${PLUGIN_DATA}";
    dataCode.title = plugin.dataDir;
    addRow(t("Data Directory"), dataCode);

    // Activation dropdown with human-readable labels + inline hint
    const actWrap = document.createElement("div");
    actWrap.className = "plugin-activation-wrap";
    const actDropdown = new AppDropdown(
      PLUGIN_ACTIVATION_MODES.map((mode) => ({
        value: mode,
        label: activationLabel(mode),
      })),
      plugin.activation,
      { className: "plugin-activation-dd", ariaLabel: t("Activation") },
    );
    actDropdown.addEventListener("change", () => {
      this.callbacks.onSetActivation?.(
        plugin.dir,
        actDropdown.value as PluginActivationMode,
      );
    });
    this.activeDetailDropdowns.push(actDropdown);

    const actHint = document.createElement("span");
    actHint.className = "plugin-kv-hint";
    actHint.textContent = activationDescription(plugin.activation);
    actWrap.append(actDropdown.el, actHint);
    addRow(t("Activation"), actWrap);

    // Assigned LLM dropdown (opaque host-managed LLM for plugin llm.complete)
    const llmWrap = document.createElement("div");
    llmWrap.className = "plugin-activation-wrap";
    const defaultProvider = llmProviders.find((p) => p.isDefault);
    const defaultLabel = defaultProvider
      ? `${t("Follow Larry Agent default")} (${defaultProvider.name})`
      : t("Follow Larry Agent default");
    const llmOptions: Array<{ value: string; label: string }> = [
      { value: "", label: defaultLabel },
      ...llmProviders.map((p) => ({
        value: p.id,
        label: p.model ? `${p.name} · ${p.model}` : p.name,
      })),
    ];
    const currentLlmValue = plugin.llmProviderId ?? "";
    if (
      currentLlmValue &&
      !llmOptions.some((opt) => opt.value === currentLlmValue)
    ) {
      llmOptions.push({
        value: currentLlmValue,
        label: t("Missing provider (re-select)"),
      });
    }
    const llmDropdown = new AppDropdown(llmOptions, currentLlmValue, {
      className: "plugin-activation-dd",
      ariaLabel: t("Assigned LLM"),
    });
    llmDropdown.addEventListener("change", () => {
      const next = llmDropdown.value.trim();
      this.callbacks.onSetLlmProvider?.(plugin.dir, next || null);
    });
    this.activeDetailDropdowns.push(llmDropdown);

    const llmHint = document.createElement("span");
    llmHint.className = "plugin-kv-hint";
    llmHint.textContent = t(
      "Transparently used by plugin llm.complete calls; API keys and provider info are never exposed.",
    );
    llmWrap.append(llmDropdown.el, llmHint);
    addRow(t("Assigned LLM"), llmWrap);

    // Workspace scope multi-select dropdown
    const wsDropdown = new WorkspaceScopeDropdown(
      workspaces,
      plugin.workspaceIds,
      (nextIds) => {
        this.callbacks.onSetScope?.(plugin.dir, nextIds);
      },
    );
    this.activeDetailDropdowns.push(wsDropdown);
    addRow(t("Workspace Scope"), wsDropdown.el);

    runtimeCard.append(list);

    // Secrets flush card (shares exact 152px left label axis)
    const secretsCard = document.createElement("div");
    secretsCard.className = "plugin-panel-card is-flush";
    const secretsHead = document.createElement("div");
    secretsHead.className = "plugin-panel-section-head";
    secretsHead.textContent = t("Secrets");
    secretsCard.append(secretsHead);

    const secretsList = document.createElement("div");
    secretsList.className = "plugin-kv-list";

    if (plugin.secrets.length === 0) {
      const emptyRow = document.createElement("div");
      emptyRow.className = "plugin-kv-row is-single";
      const none = document.createElement("p");
      none.className = "plugin-desc";
      none.textContent = t("No secrets declared.");
      emptyRow.append(none);
      secretsList.append(emptyRow);
    } else {
      for (const sec of plugin.secrets) {
        const row = document.createElement("div");
        row.className = "plugin-kv-row";

        const keyEl = document.createElement("code");
        keyEl.className = "plugin-kv-label is-code";
        keyEl.textContent = sec.name;
        keyEl.title = sec.name;

        const fieldWrap = document.createElement("div");
        fieldWrap.className = "plugin-secret-row";

        const keyBox = document.createElement("div");
        keyBox.className = "plugin-secret-box";

        const input = document.createElement("input");
        input.type = "password";
        input.className = "plugin-secret-input";
        input.id = `plugin-secret-${plugin.dir}-${sec.name}`;
        input.autocomplete = "off";
        input.placeholder = sec.configured
          ? t("Leave blank to keep existing value")
          : sec.name;

        const status = document.createElement("div");
        status.className = "setting-api-key-status";
        status.id = `${input.id}-status`;
        status.setAttribute("role", "status");
        status.append(createKeyStatusBadge(sec.configured));
        input.setAttribute("aria-describedby", status.id);

        keyBox.append(input, status);
        keyBox.addEventListener("click", () => input.focus());

        const saveBtn = document.createElement("button");
        saveBtn.type = "button";
        saveBtn.className = "plugin-btn-primary action-primary";
        saveBtn.textContent = t("Save");
        saveBtn.addEventListener("click", () => {
          const val = input.value.trim();
          if (!val) return;
          this.callbacks.onSaveSecret?.(plugin.dir, sec.name, val);
          input.value = "";
        });
        input.addEventListener("keydown", (event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            saveBtn.click();
          }
        });

        fieldWrap.append(keyBox, saveBtn);
        row.append(keyEl, fieldWrap);
        secretsList.append(row);
      }
    }

    secretsCard.append(secretsList);
    return [runtimeCard, secretsCard];
  }

  private buildDetailPermissions(plugin: PluginRuntimeSummary): HTMLElement[] {
    const result: HTMLElement[] = [];

    if (plugin.status === "pending_approval") {
      const banner = document.createElement("div");
      banner.className = "plugin-alert-banner";

      const left = document.createElement("div");
      left.className = "plugin-alert-banner-left";
      const icon = document.createElement("span");
      icon.className = "plugin-alert-icon";
      icon.append(createLucideIcon(AlertTriangle, { size: 16 }));

      const copy = document.createElement("div");
      const titleEl = document.createElement("p");
      titleEl.className = "plugin-alert-title";
      titleEl.textContent = t("Bundle changed — review before running");

      const bodyEl = document.createElement("p");
      bodyEl.className = "plugin-alert-body";
      const lines = [
        `${(plugin.approvedBundleHash ?? "none").slice(0, 12)} → ${plugin.bundleHash.slice(0, 12)}`,
        ...(plugin.pendingDiff ?? []),
      ];
      bodyEl.textContent = lines.join("\n");
      copy.append(titleEl, bodyEl);
      left.append(icon, copy);

      const actions = document.createElement("div");
      actions.className = "plugin-alert-actions";
      const approveBtn = document.createElement("button");
      approveBtn.type = "button";
      approveBtn.className = "plugin-btn-primary action-primary";
      approveBtn.textContent = t("Approve Changes");
      approveBtn.addEventListener("click", () => {
        this.callbacks.onApproveUpdate?.(plugin.dir);
      });
      actions.append(approveBtn);

      banner.append(left, actions);
      result.push(banner);
    }

    const permCard = document.createElement("div");
    permCard.className = "plugin-panel-card";

    if (plugin.declaredPermissions.length === 0) {
      const empty = document.createElement("p");
      empty.className = "plugin-desc";
      empty.textContent = t("No declared permissions.");
      permCard.append(empty);
    } else {
      for (const scope of plugin.declaredPermissions) {
        const row = document.createElement("div");
        row.className = "plugin-perm-row";

        const info = document.createElement("div");
        info.className = "plugin-perm-info";
        const nameLine = document.createElement("div");
        nameLine.className = "plugin-perm-name-line";
        const label = document.createElement("span");
        label.className = "plugin-perm-label";
        label.textContent = pluginPermissionLabel(scope);
        const scopeCode = document.createElement("span");
        scopeCode.className = "plugin-perm-scope";
        scopeCode.textContent = scope;
        nameLine.append(label, scopeCode);

        const desc = document.createElement("span");
        desc.className = "plugin-perm-desc";
        desc.textContent = pluginPermissionDescription(scope);
        info.append(nameLine, desc);

        const current = plugin.permissions[scope] ?? "deny";
        const dropdown = new AppDropdown(
          [
            { value: "allow", label: t("Allow") },
            { value: "ask", label: t("Ask") },
            { value: "deny", label: t("Deny") },
          ],
          current,
          { className: "plugin-perm-select", ariaLabel: scope },
        );
        dropdown.addEventListener("change", () => {
          this.callbacks.onSetPermission?.(
            plugin.dir,
            scope,
            dropdown.value as PluginPermissionDecision,
          );
        });
        this.activeDetailDropdowns.push(dropdown);

        row.append(info, dropdown.el);
        permCard.append(row);
      }
    }
    result.push(permCard);

    if (plugin.hooks.length > 0) {
      const failCard = document.createElement("div");
      failCard.className = "plugin-panel-card";
      const row = document.createElement("div");
      row.className = "plugin-perm-row";

      const info = document.createElement("div");
      info.className = "plugin-perm-info";
      const label = document.createElement("span");
      label.className = "plugin-perm-label";
      label.textContent = t("Fail-closed Hooks");
      const desc = document.createElement("span");
      desc.className = "plugin-perm-desc";
      desc.textContent = t("Default fail-open: errors never block tool calls.");
      info.append(label, desc);

      const sw = document.createElement("input");
      sw.type = "checkbox";
      sw.className = "plugin-toggle";
      sw.checked = plugin.hookAllowFailClosed;
      sw.setAttribute("aria-label", t("Fail-closed Hooks"));
      sw.addEventListener("change", () => {
        this.callbacks.onSetFailClosed?.(plugin.dir, sw.checked);
      });

      row.append(info, sw);
      failCard.append(row);
      result.push(failCard);
    }

    return result;
  }

  private buildDetailContents(plugin: PluginRuntimeSummary): HTMLElement[] {
    const cards: HTMLElement[] = [];

    if (plugin.tools.length > 0) {
      const tc = document.createElement("div");
      tc.className = "plugin-panel-card";
      const heading = document.createElement("h3");
      heading.className = "plugin-panel-title";
      heading.textContent = t("MCP Tools");
      tc.append(heading, this.buildPluginToolsTable(plugin.tools));
      cards.push(tc);
    }

    if (plugin.hooks.length > 0) {
      const hc = document.createElement("div");
      hc.className = "plugin-panel-card";
      const heading = document.createElement("h3");
      heading.className = "plugin-panel-title";
      heading.textContent = t("Hooks");
      hc.append(heading);

      for (const hook of plugin.hooks) {
        const row = document.createElement("div");
        row.className = "plugin-hook-row";

        const meta = document.createElement("div");
        meta.className = "plugin-hook-meta";

        const eventChip = document.createElement("span");
        eventChip.className = "nws-chip is-neutral";
        eventChip.textContent = hook.event;

        const idCode = document.createElement("code");
        idCode.textContent = hook.id;

        const matcherEl = document.createElement("span");
        matcherEl.className = "plugin-version";
        matcherEl.textContent = `matcher: ${hook.matcher}`;

        const typeChip = document.createElement("span");
        typeChip.className = "nws-chip is-neutral";
        typeChip.textContent = hook.type;

        meta.append(eventChip, idCode, matcherEl, typeChip);

        if (hook.circuitOpen) {
          const openChip = document.createElement("span");
          openChip.className = "nws-chip is-error";
          openChip.textContent = t("Circuit Open");
          meta.append(openChip);
        }

        row.append(meta);

        if (hook.circuitOpen) {
          const resetBtn = document.createElement("button");
          resetBtn.type = "button";
          resetBtn.className = "plugin-action-btn";
          resetBtn.textContent = t("Reset");
          resetBtn.addEventListener("click", () => {
            this.callbacks.onResetHookCircuit?.(plugin.dir, hook.id);
          });
          row.append(resetBtn);
        }

        hc.append(row);
      }

      cards.push(hc);
    }

    if (plugin.assets.length > 0) {
      const ac = document.createElement("div");
      ac.className = "plugin-panel-card";
      const heading = document.createElement("h3");
      heading.className = "plugin-panel-title";
      heading.textContent = t("Bundled Assets");
      const grid = document.createElement("div");
      grid.className = "plugin-asset-grid";

      for (const asset of plugin.assets) {
        const pill = document.createElement("span");
        pill.className = "plugin-asset-pill";
        pill.title = asset.relativePath;
        const kindEl = document.createElement("span");
        kindEl.className = "kind";
        kindEl.textContent = pluginAssetKindLabel(asset.kind);
        const nameEl = document.createElement("span");
        nameEl.textContent = asset.name;
        pill.append(kindEl, nameEl);
        grid.append(pill);
      }

      ac.append(heading, grid);
      cards.push(ac);
    }

    if (plugin.entrypoints.length > 0) {
      const uc = document.createElement("div");
      uc.className = "plugin-panel-card";
      const heading = document.createElement("h3");
      heading.className = "plugin-panel-title";
      heading.textContent = t("UI Entrypoints");
      uc.append(heading);

      for (const ep of plugin.entrypoints) {
        const row = document.createElement("div");
        row.className = "plugin-hook-row";

        const meta = document.createElement("div");
        meta.className = "plugin-hook-meta";
        const typeChip = document.createElement("span");
        typeChip.className = "nws-chip";
        typeChip.textContent = pluginEntrypointTypeLabel(ep.type);
        const titleCode = document.createElement("code");
        titleCode.textContent = ep.title;
        meta.append(typeChip, titleCode);
        row.append(meta);

        if (ep.type === "aux_pane" || ep.type === "window" || ep.type === "global") {
          const openBtn = document.createElement("button");
          openBtn.type = "button";
          openBtn.className = "plugin-action-btn";
          if (ep.type === "aux_pane") {
            openBtn.append(
              createLucideIcon(AppWindowMac, { size: 13 }),
              document.createTextNode(t("Open")),
            );
          } else {
            openBtn.textContent = t("Open");
          }
          openBtn.addEventListener("click", () => {
            this.callbacks.onOpenSurface?.(plugin.dir, ep.type as "aux_pane" | "window" | "global", ep.id);
          });
          row.append(openBtn);
        }

        uc.append(row);
      }

      cards.push(uc);
    }

    if (plugin.browserInjections && plugin.browserInjections.length > 0) {
      const bc = document.createElement("div");
      bc.className = "plugin-panel-card";
      const heading = document.createElement("h3");
      heading.className = "plugin-panel-title";
      heading.textContent = t("Browser Page Injections");
      bc.append(heading);

      for (const inj of plugin.browserInjections) {
        const row = document.createElement("div");
        row.className = "plugin-hook-row";

        const meta = document.createElement("div");
        meta.className = "plugin-hook-meta";
        const worldChip = document.createElement("span");
        worldChip.className = "nws-chip is-neutral";
        worldChip.textContent = inj.world;
        const scriptCode = document.createElement("code");
        scriptCode.textContent = inj.script;
        scriptCode.title = `${inj.id} · sha256:${inj.sha256.slice(0, 12)} (${inj.runAt})`;
        const matchesEl = document.createElement("span");
        matchesEl.className = "plugin-hook-matcher";
        matchesEl.textContent = inj.matches.join(", ");
        matchesEl.title = inj.matches.join("\n");
        meta.append(worldChip, scriptCode, matchesEl);
        row.append(meta);
        bc.append(row);
      }

      cards.push(bc);
    }

    if (cards.length === 0) {
      const emptyCard = document.createElement("div");
      emptyCard.className = "plugin-panel-card";
      const empty = document.createElement("p");
      empty.className = "plugin-desc";
      empty.textContent = t("This plugin does not expose any MCP tools, hooks, or bundled assets yet.");
      emptyCard.append(empty);
      cards.push(emptyCard);
    }

    return cards;
  }

  private buildPluginToolsTable(tools: PluginToolSummary[]): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "tools-table-wrap tools-mcp-tools-table-wrap";

    const table = document.createElement("table");
    table.className = "tools-table tools-mcp-tools-table";

    const thead = document.createElement("thead");
    thead.innerHTML = `
      <tr>
        <th class="tools-col-name" scope="col">${t("Tool")}</th>
        <th class="tools-col-desc" scope="col">${t("Description")}</th>
        <th class="tools-col-calls" scope="col">${t("Calls")}</th>
        <th class="tools-col-perm" scope="col">${t("Permission")}</th>
      </tr>
    `;

    const tbody = document.createElement("tbody");
    for (const tool of tools) {
      const row = document.createElement("tr");
      row.dataset.toolName = tool.registryName;
      if (tool.permissionLevel !== tool.defaultPermissionLevel) {
        row.classList.add("is-overridden");
      }

      const nameTd = document.createElement("td");
      nameTd.className = "tools-col-name";
      const nameSpan = document.createElement("span");
      nameSpan.className = "tools-tool-display-name";
      nameSpan.textContent = tool.name;
      nameSpan.title = tool.registryName;
      nameTd.append(nameSpan);

      const descTd = document.createElement("td");
      descTd.className = "tools-col-desc";
      descTd.textContent = tool.description || "—";
      descTd.title = tool.description || "";

      const callsTd = document.createElement("td");
      callsTd.className = "tools-col-calls";
      callsTd.textContent = String(tool.callCount ?? 0);

      const permTd = document.createElement("td");
      permTd.className = "tools-col-perm";
      const dropdown = new AppDropdown(
        [
          {
            value: "0",
            label: tool.defaultPermissionLevel === 0 ? `${t("Allow")}*` : t("Allow"),
          },
          {
            value: "1",
            label: tool.defaultPermissionLevel === 1 ? `${t("Bypass")}*` : t("Bypass"),
          },
          {
            value: "2",
            label: tool.defaultPermissionLevel === 2 ? `${t("Ask")}*` : t("Ask"),
          },
        ],
        String(tool.permissionLevel),
        {
          className: "tools-permission-select",
          ariaLabel: t("Permission for {displayName}", { displayName: tool.name }),
        },
      );
      dropdown.addEventListener("change", () => {
        this.callbacks.onToolPermissionChange?.(
          tool.registryName,
          Number(dropdown.value) as 0 | 1 | 2,
        );
      });
      this.activeDetailDropdowns.push(dropdown);
      permTd.append(dropdown.el);

      row.append(nameTd, descTd, callsTd, permTd);
      tbody.append(row);
    }

    table.append(thead, tbody);
    wrap.append(table);
    return wrap;
  }
}

class WorkspaceScopeDropdown {
  readonly el: HTMLElement;
  private readonly button: HTMLButtonElement;
  private readonly valueLabel: HTMLElement;
  private readonly menu: HTMLElement;
  private readonly optionRows = new Map<string, HTMLElement>();
  private readonly selected: Set<string>;
  private committedSig: string;
  private open = false;
  private readonly onDocPointerDown = (event: PointerEvent): void => {
    const target = event.target as Node | null;
    if (target && (this.el.contains(target) || this.menu.contains(target))) return;
    this.closeMenu();
  };
  private readonly onReposition = (event?: Event): void => {
    if (!this.el.isConnected) {
      this.closeMenu();
      return;
    }
    if (event?.target === this.menu) return;
    this.placeMenu();
  };

  constructor(
    private readonly workspaces: readonly PluginWorkspaceOption[],
    initialSelectedIds: readonly string[],
    private readonly onCommit: (nextIds: string[]) => void,
  ) {
    this.selected = new Set(initialSelectedIds);
    this.committedSig = this.selectionSignature();

    this.el = document.createElement("div");
    this.el.className = "app-dropdown plugin-ws-dd";

    this.button = document.createElement("button");
    this.button.type = "button";
    this.button.className = "app-dropdown-btn";
    this.button.setAttribute("aria-haspopup", "listbox");
    this.button.setAttribute("aria-expanded", "false");
    this.button.setAttribute("aria-label", t("Workspace Scope"));

    this.valueLabel = document.createElement("span");
    this.valueLabel.className = "app-dropdown-value";
    const chevron = document.createElement("span");
    chevron.className = "app-dropdown-chevron";
    chevron.append(createLucideIcon(ChevronDown, { size: 14 }));
    this.button.append(this.valueLabel, chevron);

    this.menu = document.createElement("div");
    this.menu.className = "app-dropdown-menu";
    this.menu.setAttribute("role", "listbox");
    this.menu.setAttribute("aria-multiselectable", "true");
    this.menu.hidden = true;

    const addOption = (value: string, label: string): void => {
      const row = document.createElement("div");
      row.className = "app-dropdown-option";
      row.setAttribute("role", "option");
      row.tabIndex = -1;
      row.dataset.optionValue = value;
      const check = document.createElement("span");
      check.className = "app-dropdown-check";
      check.append(createLucideIcon(Check, { size: 13 }));
      const labelEl = document.createElement("span");
      labelEl.className = "app-dropdown-option-label";
      labelEl.textContent = label;
      row.append(check, labelEl);
      row.addEventListener("click", () => {
        if (!value) {
          this.selected.clear();
        } else if (this.selected.has(value)) {
          this.selected.delete(value);
        } else {
          this.selected.add(value);
        }
        this.renderSelection();
      });
      this.optionRows.set(value, row);
      this.menu.append(row);
    };

    addOption("", t("Global"));
    for (const ws of workspaces) {
      addOption(ws.id, ws.name);
    }

    this.button.addEventListener("click", () => {
      if (this.open) this.closeMenu();
      else this.openMenu();
    });
    this.button.addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        this.openMenu();
      } else if (event.key === "Escape") {
        this.closeMenu();
      }
    });
    this.menu.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        this.closeMenu();
        this.button.focus();
      }
    });

    this.el.append(this.button, this.menu);
    this.renderSelection();
  }

  private selectionSignature(): string {
    return [...this.selected].sort().join("\0");
  }

  private renderSelection(): void {
    const ids = [...this.selected];
    const wsNameById = new Map(this.workspaces.map((ws) => [ws.id, ws.name]));
    if (ids.length === 0) {
      this.valueLabel.textContent = t("Global");
      this.button.title = t("Global");
    } else if (ids.length === 1) {
      const name = wsNameById.get(ids[0]!) ?? ids[0]!;
      this.valueLabel.textContent = name;
      this.button.title = name;
    } else {
      this.valueLabel.textContent = t("{count} workspaces", { count: ids.length });
      this.button.title = ids.map((id) => wsNameById.get(id) ?? id).join(", ");
    }

    const globalRow = this.optionRows.get("");
    if (globalRow) {
      globalRow.setAttribute("aria-selected", ids.length === 0 ? "true" : "false");
    }
    for (const ws of this.workspaces) {
      const row = this.optionRows.get(ws.id);
      if (row) {
        row.setAttribute("aria-selected", this.selected.has(ws.id) ? "true" : "false");
      }
    }
  }

  private placeMenu(): void {
    if (typeof this.button.getBoundingClientRect !== "function") return;
    const rect = this.button.getBoundingClientRect();
    const width = Math.max(rect.width, 220);
    const left = Math.max(8, Math.min(rect.left, (window.innerWidth || 1280) - width - 8));
    const spaceBelow = (window.innerHeight || 800) - rect.bottom - 14;
    const openUp = spaceBelow < 160 && rect.top > spaceBelow;
    this.menu.style.left = `${Math.round(left)}px`;
    this.menu.style.width = `${Math.round(width)}px`;
    this.menu.style.maxHeight = `${Math.max(120, Math.min(300, Math.floor(openUp ? rect.top - 14 : spaceBelow)))}px`;
    if (openUp) {
      this.menu.style.top = "";
      this.menu.style.bottom = `${Math.round((window.innerHeight || 800) - rect.top + 6)}px`;
    } else {
      this.menu.style.bottom = "";
      this.menu.style.top = `${Math.round(rect.bottom + 6)}px`;
    }
  }

  private openMenu(): void {
    if (this.open) return;
    this.open = true;
    this.menu.hidden = false;
    this.menu.style.position = "fixed";
    const portal = (this.el.closest("dialog") as HTMLElement | null) ?? document.body;
    portal.append(this.menu);
    this.placeMenu();
    this.button.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", this.onDocPointerDown, true);
    window.addEventListener("scroll", this.onReposition, true);
    window.addEventListener("resize", this.onReposition);
  }

  private closeMenu(): void {
    if (!this.open) return;
    this.open = false;
    this.menu.hidden = true;
    this.menu.style.position = "";
    this.menu.style.maxHeight = "";
    this.menu.remove();
    this.button.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", this.onDocPointerDown, true);
    window.removeEventListener("scroll", this.onReposition, true);
    window.removeEventListener("resize", this.onReposition);

    const nextSig = this.selectionSignature();
    if (nextSig !== this.committedSig) {
      this.committedSig = nextSig;
      this.onCommit([...this.selected]);
    }
  }

  dispose(): void {
    this.closeMenu();
  }
}

function buildPluginsTableSkeleton(): HTMLTableElement {
  const table = document.createElement("table");
  table.className = "tools-table plugin-table";

  const thead = document.createElement("thead");
  thead.innerHTML = `
    <tr>
      <th class="tools-col-icon" scope="col"><span class="sr-only">${t("Icon")}</span></th>
      <th class="tools-col-name" scope="col">${t("Name")}</th>
      <th class="tools-col-desc" scope="col">${t("Description")}</th>
      <th class="tools-col-status" scope="col">${t("Status")}</th>
      <th class="tools-col-enabled" scope="col">${t("Enabled")}</th>
      <th class="tools-col-actions" scope="col">${t("Actions")}</th>
    </tr>
  `;

  const tbody = document.createElement("tbody");
  tbody.className = "plugin-table-body";
  table.append(thead, tbody);
  return table;
}

function buildOfficialPluginsTableSkeleton(): HTMLTableElement {
  const table = document.createElement("table");
  table.className = "tools-table plugin-official-table";

  const thead = document.createElement("thead");
  thead.innerHTML = `
    <tr>
      <th class="tools-col-icon" scope="col"><span class="sr-only">${t("Icon")}</span></th>
      <th class="tools-col-name" scope="col">${t("Name")}</th>
      <th class="tools-col-desc" scope="col">${t("Description")}</th>
      <th class="tools-col-actions" scope="col">${t("Action")}</th>
    </tr>
  `;

  const tbody = document.createElement("tbody");
  tbody.className = "plugin-official-table-body";
  table.append(thead, tbody);
  return table;
}

function buildStatusChip(status: PluginRuntimeSummary["status"]): HTMLElement {
  const chip = document.createElement("span");
  chip.className = `nws-chip ${pluginStatusChipClass(status)}`;
  if (status === "running") {
    const dot = document.createElement("span");
    dot.className = "plugin-chip-dot";
    dot.setAttribute("aria-hidden", "true");
    chip.append(dot);
  }
  chip.append(document.createTextNode(pluginStatusLabel(status)));
  return chip;
}
