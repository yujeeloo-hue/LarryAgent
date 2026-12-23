import {
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Wrench,
} from "lucide";
import { createLucideIcon } from "../../ui/originalIcons.js";
import { createSectionRenderer, type SectionRenderer } from "../../ui/dirtyRegion.js";
import { reconcileKeyedChildren } from "../../ui/reconcileKeyedChildren.js";
import { bindScrollFade } from "../../ui/scrollFade.js";
import { AppDropdown } from "../../ui/appDropdown.js";
import { TOOL_CATEGORIES } from "../../../../tools/catalog.js";
import { getToolDisplayMeta } from "../conversation/cards/toolDisplay.js";
import { createToolsCategoryIcon } from "./toolsCategoryIcon.js";
import {
  PluginsPanelView,
  type OfficialCatalogViewState,
  type PluginDetailTab,
  type PluginLlmProviderOption,
  type PluginsPanelCallbacks,
  type PluginWorkspaceOption,
} from "./PluginsPanelView.js";
import type {
  OfficialPluginCatalogItem,
  PluginRuntimeSummary,
} from "../../../../plugins/types.js";
import "../../ui/new-workspace-flow.css";
import "./tools.css";
import "./plugins.css";
import { t } from "../../../../i18n/t.js";

export type ToolsPermissionLevel = 0 | 1 | 2;

export type ToolsTableRow = {
  name: string;
  displayName: string;
  description: string;
  permissionLevel: ToolsPermissionLevel;
  defaultPermissionLevel: ToolsPermissionLevel;
  offered: boolean;
  offerLocked?: boolean;
  visible: boolean;
  displayLocked?: boolean;
  callCount?: number;
};

export type ToolsTableGroup = {
  categoryId: string;
  label: string;
  description: string;
  tools: ToolsTableRow[];
};

export type ToolsMcpToolRow = {
  name: string;
  description: string;
  registryName: string;
  permissionLevel: ToolsPermissionLevel;
  defaultPermissionLevel: ToolsPermissionLevel;
  offered: boolean;
  offerLocked?: boolean;
  callCount?: number;
};

export type ToolsMcpServerRow = {
  id: string;
  name: string;
  enabled: boolean;
  status: "disconnected" | "connecting" | "connected" | "error";
  errorMessage?: string;
  tools: ToolsMcpToolRow[];
};

const PERMISSION_OPTIONS: Array<{
  level: ToolsPermissionLevel;
  label: string;
}> = [
  { level: 0, label: t("Allow") },
  { level: 1, label: t("Bypass") },
  { level: 2, label: t("Ask") },
];

type CategoryTablePayload = {
  tools: ToolsTableRow[];
  hideOfferColumn: boolean;
  emptyMessage: string;
};

type CategoryPanelEntry = {
  tab: HTMLButtonElement;
  panel: HTMLElement;
  countEl: HTMLElement;
  dotEl?: HTMLSpanElement;
  titleEl?: HTMLHeadingElement;
  descEl?: HTMLParagraphElement;
  tableHost?: HTMLElement;
  tableSection?: SectionRenderer<CategoryTablePayload>;
};

type PluginSearchResultsPayload = {
  installed: PluginRuntimeSummary[];
  official: OfficialPluginCatalogItem[];
};

export class ToolsView {
  readonly root: HTMLElement;
  private readonly permissionDropdowns = new WeakMap<HTMLElement, AppDropdown>();
  private readonly searchInput: HTMLInputElement;
  private readonly statusEl: HTMLElement;
  private readonly layout: HTMLElement;
  private readonly nav: HTMLElement;
  private readonly content: HTMLElement;
  private readonly pluginsPanel: PluginsPanelView;
  private readonly mcpList: HTMLElement;
  private readonly resultsPanel: HTMLElement;
  private readonly resultsPluginsHost: HTMLElement;
  private readonly resultsPluginsSection: SectionRenderer<PluginSearchResultsPayload>;
  private readonly resultsMcpHost: HTMLElement;
  private readonly resultsGroupsHost: HTMLElement;
  private readonly resultsDescEl: HTMLElement;
  private readonly entries = new Map<string, CategoryPanelEntry>();
  private readonly tabs: HTMLButtonElement[] = [];
  private readonly panels: HTMLElement[] = [];
  private readonly scrollPositions = new Map<number, number>();
  private selectedIndex = 0;
  private query = "";
  private resultsHasPlugins = false;
  private searchInstalledPlugins: PluginRuntimeSummary[] = [];
  private searchOfficialPlugins: OfficialPluginCatalogItem[] = [];
  private resultsHasMcp = false;
  private onPermissionChange:
    | ((name: string, level: ToolsPermissionLevel) => void)
    | null = null;
  private onOfferChange:
    | ((name: string, include: boolean) => void)
    | null = null;
  private onAutoOrganize: (() => void) | null = null;
  private onQueryChange: ((query: string) => void) | null = null;
  private onAddMcp: (() => void) | null = null;
  private onReloadMcp: (() => void) | null = null;
  private onEditMcp: ((id: string) => void) | null = null;
  private onRemoveMcp: ((id: string) => void) | null = null;
  private onReconnectMcp: ((id: string) => void) | null = null;
  private onToggleMcp: ((id: string, enabled: boolean) => void) | null = null;

  constructor() {
    this.root = document.createElement("section");
    this.root.className = "screen tools-screen tools-nav-screen";

    const header = document.createElement("div");
    header.className = "screen-header tools-header tools-header-split";

    const titles = document.createElement("div");
    titles.className = "tools-header-titles";
    titles.innerHTML = `<h1 class="screen-title">${t("Tools & Plugins")}</h1>`;

    const toolbar = document.createElement("div");
    toolbar.className = "tools-toolbar";

    const searchField = document.createElement("label");
    searchField.className = "tools-search-field";
    const searchLabel = document.createElement("span");
    searchLabel.className = "sr-only";
    searchLabel.textContent = t("Filter tools & plugins");

    const searchWrap = document.createElement("div");
    searchWrap.className = "tools-search-wrap";
    const searchIcon = document.createElement("span");
    searchIcon.className = "tools-search-icon";
    searchIcon.setAttribute("aria-hidden", "true");
    searchIcon.append(createLucideIcon(Search, { size: 14 }));

    this.searchInput = document.createElement("input");
    this.searchInput.type = "search";
    this.searchInput.className = "tools-search-input";
    this.searchInput.placeholder = t("Filter tools & plugins…");
    this.searchInput.autocomplete = "off";
    this.searchInput.spellcheck = false;
    this.searchInput.addEventListener("input", () => {
      this.query = this.searchInput.value;
      this.onQueryChange?.(this.query);
    });
    searchWrap.append(searchIcon, this.searchInput);
    searchField.append(searchLabel, searchWrap);

    const autoBtn = document.createElement("button");
    autoBtn.type = "button";
    autoBtn.className = "tools-auto-organize-btn";
    autoBtn.title =
      t("Set always-offer tools from call counts (top 17), or defaults when unused");
    autoBtn.append(
      createLucideIcon(Sparkles, { size: 14 }),
      document.createTextNode(t("Auto-organize")),
    );
    autoBtn.addEventListener("click", () => this.onAutoOrganize?.());

    toolbar.append(searchField, autoBtn);
    header.append(titles, toolbar);

    this.statusEl = document.createElement("p");
    this.statusEl.className = "tools-status";
    this.statusEl.hidden = true;

    this.layout = document.createElement("div");
    this.layout.className = "tools-layout";
    this.nav = document.createElement("nav");
    this.nav.className = "tools-categories";
    this.nav.setAttribute("role", "tablist");
    this.nav.setAttribute("aria-label", t("Tools categories"));
    this.nav.setAttribute("aria-orientation", "vertical");
    this.content = document.createElement("div");
    this.content.className = "tools-content scroll-fade";
    bindScrollFade(this.content);

    this.appendNavHeading(t("Extensions"));
    this.pluginsPanel = new PluginsPanelView();
    const pluginsEntry = this.appendCategoryTab("plugins", t("Plugins"));
    pluginsEntry.panel = this.pluginsPanel.root;
    pluginsEntry.panel.id = "tools-panel-plugins";
    pluginsEntry.panel.setAttribute("role", "tabpanel");
    pluginsEntry.panel.setAttribute("aria-labelledby", pluginsEntry.tab.id);
    pluginsEntry.panel.tabIndex = 0;
    pluginsEntry.panel.hidden = false;
    this.panels[0] = pluginsEntry.panel;
    this.content.append(pluginsEntry.panel);

    const mcpEntry = this.appendCategoryTab("mcp-servers", t("MCP Servers"));
    mcpEntry.panel = this.buildMcpPanel();
    mcpEntry.panel.id = "tools-panel-mcp-servers";
    mcpEntry.panel.setAttribute("role", "tabpanel");
    mcpEntry.panel.setAttribute("aria-labelledby", mcpEntry.tab.id);
    mcpEntry.panel.tabIndex = 0;
    mcpEntry.panel.hidden = true;
    this.panels[1] = mcpEntry.panel;
    this.content.append(mcpEntry.panel);

    this.appendNavHeading(t("Built-in tools"));
    for (const category of TOOL_CATEGORIES) {
      this.appendBuiltinPanel(category.id, t(category.label), t(category.description));
    }

    this.resultsPanel = document.createElement("section");
    this.resultsPanel.className = "tools-category-panel tools-results";
    this.resultsPanel.setAttribute("role", "region");
    this.resultsPanel.setAttribute("aria-label", t("Search results"));
    this.resultsPanel.hidden = true;
    const resultsHeader = document.createElement("div");
    resultsHeader.className = "tools-group-header";
    const resultsTitle = document.createElement("h2");
    resultsTitle.className = "tools-group-title";
    resultsTitle.textContent = t("Search results");
    this.resultsDescEl = document.createElement("p");
    this.resultsDescEl.className = "tools-group-desc";
    resultsHeader.append(resultsTitle, this.resultsDescEl);
    this.resultsPluginsHost = document.createElement("div");
    this.resultsPluginsHost.className = "tools-results-plugins";
    this.resultsPluginsSection = createSectionRenderer<PluginSearchResultsPayload>({
      signature: (payload) =>
        JSON.stringify([
          payload.installed.map((p) => [
            p.dir,
            p.displayName,
            p.version,
            p.status,
            p.enabled,
            p.activation,
          ]),
          payload.official.map((item) => [
            item.slug,
            item.name,
            item.version,
            item.size,
            item.iconDataUri ?? "",
          ]),
        ]),
      render: (payload) => {
        const nodes: HTMLElement[] = [];
        if (payload.installed.length > 0) {
          nodes.push(this.pluginsPanel.buildSearchTable(payload.installed));
        }
        if (payload.official.length > 0) {
          nodes.push(this.pluginsPanel.buildOfficialSearchTable(payload.official));
        }
        this.resultsPluginsHost.replaceChildren(...nodes);
      },
    });
    this.resultsMcpHost = document.createElement("div");
    this.resultsMcpHost.className = "tools-results-mcp";
    this.resultsGroupsHost = document.createElement("div");
    this.resultsGroupsHost.className = "tools-results-groups";
    this.resultsPanel.append(
      resultsHeader,
      this.resultsPluginsHost,
      this.resultsMcpHost,
      this.resultsGroupsHost,
    );
    this.content.append(this.resultsPanel);

    this.nav.addEventListener("keydown", (event) => {
      const index = this.tabs.indexOf(event.target as HTMLButtonElement);
      if (index < 0) return;
      let next: number;
      switch (event.key) {
        case "ArrowDown": next = (index + 1) % this.tabs.length; break;
        case "ArrowUp": next = (index - 1 + this.tabs.length) % this.tabs.length; break;
        case "Home": next = 0; break;
        case "End": next = this.tabs.length - 1; break;
        default: return;
      }
      event.preventDefault();
      this.select(next);
      this.tabs[next]!.focus({ preventScroll: true });
    });

    this.layout.append(this.nav, this.content);
    this.root.append(header, this.statusEl, this.layout);

    this.mcpList = mcpEntry.panel.querySelector<HTMLElement>(
      ".tools-mcp-list",
    )!;
  }

  private appendNavHeading(label: string): void {
    const heading = document.createElement("p");
    heading.className = "tools-category-group";
    heading.setAttribute("role", "presentation");
    heading.textContent = t(label);
    this.nav.append(heading);
  }

  private appendCategoryTab(categoryId: string, label: string): CategoryPanelEntry {
    const index = this.tabs.length;
    const tab = document.createElement("button");
    tab.type = "button";
    tab.className = "tools-category-tab";
    tab.id = `tools-tab-${categoryId}`;
    tab.dataset.category = categoryId;
    tab.title = t(label);
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-controls", `tools-panel-${categoryId}`);
    tab.setAttribute("aria-selected", String(index === 0));
    tab.setAttribute("tabindex", index === 0 ? "0" : "-1");
    const labelEl = document.createElement("span");
    labelEl.className = "tools-category-label";
    labelEl.textContent = t(label);
    let dotEl: HTMLSpanElement | undefined;
    if (categoryId === "plugins") {
      dotEl = document.createElement("span");
      dotEl.className = "tools-category-dot";
      dotEl.setAttribute("aria-hidden", "true");
      dotEl.hidden = true;
    }
    const countEl = document.createElement("span");
    countEl.className = "tools-category-count";
    countEl.textContent = "0";
    tab.append(
      createToolsCategoryIcon(categoryId) ?? createLucideIcon(Wrench, { size: 16 }),
      labelEl,
      ...(dotEl ? [dotEl] : []),
      countEl,
    );
    tab.addEventListener("click", () => this.select(index));
    this.tabs.push(tab);
    this.nav.append(tab);

    const entry: CategoryPanelEntry = {
      tab,
      panel: document.createElement("section"),
      countEl,
      ...(dotEl ? { dotEl } : {}),
    };
    this.entries.set(categoryId, entry);
    return entry;
  }

  private appendBuiltinPanel(
    categoryId: string,
    label: string,
    description: string,
  ): void {
    const entry = this.appendCategoryTab(categoryId, label);
    const panel = document.createElement("section");
    panel.className = "tools-category-panel tools-group";
    panel.id = `tools-panel-${categoryId}`;
    panel.dataset.category = categoryId;
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", entry.tab.id);
    panel.tabIndex = 0;
    panel.hidden = true;

    const heading = document.createElement("div");
    heading.className = "tools-group-header";
    const title = document.createElement("h2");
    title.className = "tools-group-title";
    title.textContent = t(label);
    const desc = document.createElement("p");
    desc.className = "tools-group-desc";
    desc.textContent = t(description);
    heading.append(title, desc);

    const tableHost = document.createElement("div");
    tableHost.className = "tools-panel-table-host";
    panel.append(heading, tableHost);
    entry.panel = panel;
    entry.titleEl = title;
    entry.descEl = desc;
    entry.tableHost = tableHost;
    entry.tableSection = createSectionRenderer<CategoryTablePayload>({
      signature: (payload) =>
        JSON.stringify([payload.tools, payload.hideOfferColumn, payload.emptyMessage]),
      render: (payload) => {
        if (payload.tools.length === 0) {
          tableHost.replaceChildren(emptyNote(payload.emptyMessage));
        } else {
          tableHost.replaceChildren(
            this.buildGroupTable(payload.tools, {
              hideOfferColumn: payload.hideOfferColumn,
            }),
          );
        }
      },
    });
    this.panels[this.tabs.indexOf(entry.tab)] = panel;
    this.content.append(panel);
  }

  private buildMcpPanel(): HTMLElement {
    const panel = document.createElement("section");
    panel.className = "tools-category-panel tools-mcp-section";
    panel.dataset.category = "mcp-servers";

    const mcpHeader = document.createElement("div");
    mcpHeader.className = "tools-mcp-header";

    const mcpTitles = document.createElement("div");
    mcpTitles.className = "tools-group-header";
    const mcpTitle = document.createElement("h2");
    mcpTitle.className = "tools-group-title";
    mcpTitle.textContent = t("MCP servers");
    const mcpDesc = document.createElement("p");
    mcpDesc.className = "tools-group-desc";
    mcpDesc.textContent =
      t("Connect external services and manage permissions for their tools.");
    mcpTitles.append(mcpTitle, mcpDesc);

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "tools-mcp-add-btn action-primary";
    addBtn.append(createLucideIcon(Plus, { size: 14 }), document.createTextNode(t("Add MCP")));
    addBtn.addEventListener("click", () => this.onAddMcp?.());

    const reloadBtn = document.createElement("button");
    reloadBtn.type = "button";
    reloadBtn.className = "tools-mcp-reload-btn";
    reloadBtn.title = t("Re-read tools.json and reconcile MCP servers");
    reloadBtn.append(createLucideIcon(RefreshCw, { size: 14 }), document.createTextNode(t("Reload")));
    reloadBtn.addEventListener("click", () => this.onReloadMcp?.());

    const mcpActions = document.createElement("div");
    mcpActions.className = "tools-mcp-actions";
    mcpActions.append(addBtn, reloadBtn);

    mcpHeader.append(mcpTitles, mcpActions);
    const mcpList = document.createElement("div");
    mcpList.className = "tools-mcp-list";
    panel.append(mcpHeader, mcpList);
    return panel;
  }

  private select(index: number): void {
    if (index === this.selectedIndex && !this.query) return;
    this.scrollPositions.set(this.selectedIndex, this.content.scrollTop);
    if (this.query) {
      this.searchInput.value = "";
      this.query = "";
      this.onQueryChange?.("");
    }
    this.selectedIndex = index;
    if (this.tabs[index]?.dataset.category === "plugins") {
      this.pluginsPanel.selectPlugin(null);
    }
    this.syncPanelVisibility();
    this.content.scrollTop = this.scrollPositions.get(index) ?? 0;
  }

  selectCategory(categoryId: string): void {
    const idx = this.tabs.findIndex((tab) => tab.dataset.category === categoryId);
    if (idx >= 0) this.select(idx);
  }

  openPluginDetail(dir: string | null, tab: PluginDetailTab = "overview"): void {
    const idx = this.tabs.findIndex((tItem) => tItem.dataset.category === "plugins");
    if (idx >= 0) {
      if (this.query) {
        this.searchInput.value = "";
        this.query = "";
        this.onQueryChange?.("");
      }
      this.selectedIndex = idx;
      this.syncPanelVisibility();
      this.pluginsPanel.selectPlugin(dir, tab);
      this.content.scrollTop = 0;
    }
  }

  setPluginCallbacks(callbacks: PluginsPanelCallbacks): void {
    this.pluginsPanel.setCallbacks(callbacks);
  }

  setPluginWorkspaces(workspaces: PluginWorkspaceOption[]): void {
    this.pluginsPanel.setWorkspaces(workspaces);
  }

  setPluginLlmProviders(providers: PluginLlmProviderOption[]): void {
    this.pluginsPanel.setLlmProviders(providers);
  }

  setPlugins(plugins: PluginRuntimeSummary[], totalCount?: number): void {
    const entry = this.entries.get("plugins");
    if (entry && totalCount !== undefined) {
      entry.countEl.textContent = String(totalCount);
    }
    if (this.query) {
      this.searchInstalledPlugins = plugins;
      this.resultsHasPlugins =
        this.searchInstalledPlugins.length > 0 || this.searchOfficialPlugins.length > 0;
      this.resultsPluginsSection.update({
        installed: this.searchInstalledPlugins,
        official: this.searchOfficialPlugins,
      });
      this.syncPanelVisibility();
      return;
    }
    this.searchInstalledPlugins = [];
    this.searchOfficialPlugins = [];
    this.resultsHasPlugins = false;
    this.resultsPluginsSection.update({ installed: [], official: [] });
    this.syncPanelVisibility();
    if (entry) entry.countEl.textContent = String(totalCount ?? plugins.length);
    this.pluginsPanel.setPlugins(plugins);
    this.syncPluginUpdateIndicator();
  }

  setOfficialPluginCatalog(
    state: OfficialCatalogViewState,
    filteredItems?: OfficialPluginCatalogItem[],
  ): void {
    this.pluginsPanel.setOfficialCatalog(state);
    this.syncPluginUpdateIndicator();
    if (this.query) {
      this.searchOfficialPlugins = filteredItems ?? state.items;
      this.resultsHasPlugins =
        this.searchInstalledPlugins.length > 0 || this.searchOfficialPlugins.length > 0;
      this.resultsPluginsSection.update({
        installed: this.searchInstalledPlugins,
        official: this.searchOfficialPlugins,
      });
      this.syncPanelVisibility();
    }
  }

  private syncPluginUpdateIndicator(): void {
    const entry = this.entries.get("plugins");
    if (!entry?.dotEl) return;
    const updates = this.pluginsPanel.getOfficialUpdateCount();
    entry.dotEl.hidden = updates <= 0;
    entry.dotEl.title =
      updates > 0 ? t("{count} plugin update available", { count: updates }) : "";
  }

  dispose(): void {
    this.pluginsPanel.dispose();
  }

  private syncPanelVisibility(): void {
    const searching = this.query.length > 0;
    this.root.classList.toggle("is-searching", searching);
    this.tabs.forEach((tab, i) => {
      tab.setAttribute("aria-selected", String(i === this.selectedIndex));
      tab.setAttribute("tabindex", i === this.selectedIndex ? "0" : "-1");
    });
    this.panels.forEach((panel, i) => {
      panel.hidden = searching || i !== this.selectedIndex;
    });
    this.resultsPanel.hidden = !searching;
    if (searching) {
      this.resultsDescEl.textContent = t("Matching “{query}” across all categories.", { query: this.query.trim() });
    }
  }

  setOnPermissionChange(
    handler: ((name: string, level: ToolsPermissionLevel) => void) | null,
  ): void {
    this.onPermissionChange = handler;
  }

  setOnOfferChange(
    handler: ((name: string, include: boolean) => void) | null,
  ): void {
    this.onOfferChange = handler;
  }

  setOnAutoOrganize(handler: (() => void) | null): void {
    this.onAutoOrganize = handler;
  }

  setOnQueryChange(handler: ((query: string) => void) | null): void {
    this.onQueryChange = handler;
  }

  setOnAddMcp(handler: (() => void) | null): void {
    this.onAddMcp = handler;
  }

  setOnReloadMcp(handler: (() => void) | null): void {
    this.onReloadMcp = handler;
  }

  setOnEditMcp(handler: ((id: string) => void) | null): void {
    this.onEditMcp = handler;
  }

  setOnRemoveMcp(handler: ((id: string) => void) | null): void {
    this.onRemoveMcp = handler;
  }

  setOnReconnectMcp(handler: ((id: string) => void) | null): void {
    this.onReconnectMcp = handler;
  }

  setOnToggleMcp(handler: ((id: string, enabled: boolean) => void) | null): void {
    this.onToggleMcp = handler;
  }

  getQuery(): string {
    return this.searchInput.value;
  }

  setBusy(busy: boolean): void {
    this.root.classList.toggle("is-busy", busy);
    this.searchInput.disabled = busy;
    this.root
      .querySelectorAll<HTMLElement>(".tools-permission-select")
      .forEach((host) => {
        const dropdown = this.permissionDropdowns.get(host);
        if (dropdown) dropdown.disabled = busy;
      });
    this.root.querySelectorAll<HTMLButtonElement>("button").forEach((el) => {
      if (el.dataset.locked === "1") {
        el.disabled = true;
        return;
      }
      el.disabled = busy;
      if (el.matches(".action-primary, .action-danger")) {
        el.setAttribute("aria-busy", String(busy));
      }
    });
    this.root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]').forEach(
      (el) => {
        if (
          (el.classList.contains("tools-offer-toggle") && el.dataset.offerLocked === "1") ||
          el.dataset.locked === "1"
        ) {
          el.disabled = true;
          return;
        }
        el.disabled = busy;
      },
    );
  }

  setStatus(message: string | null, kind: "info" | "error" = "info"): void {
    if (!message) {
      this.statusEl.hidden = true;
      this.statusEl.textContent = "";
      this.statusEl.classList.remove("is-error");
      return;
    }
    this.statusEl.hidden = false;
    this.statusEl.textContent = message;
    this.statusEl.classList.toggle("is-error", kind === "error");
  }

  setMcpServers(servers: ToolsMcpServerRow[]): void {
    if (this.query) {
      this.resultsHasMcp = servers.length > 0;
      this.renderSearchMcpList(servers);
      this.syncPanelVisibility();
      return;
    }
    this.resultsHasMcp = false;
    this.renderSearchMcpList([]);
    this.syncPanelVisibility();
    const entry = this.entries.get("mcp-servers");
    if (entry) entry.countEl.textContent = String(servers.length);
    this.renderPrimaryMcpList(servers);
  }

  private renderSearchMcpList(servers: ToolsMcpServerRow[]): void {
    reconcileKeyedChildren(this.resultsMcpHost, servers, {
      key: (server) => server.id,
      signature: (server) => JSON.stringify(server),
      create: (server) => this.buildMcpCard(server),
      update: (el, server) => {
        const fresh = this.buildMcpCard(server);
        el.className = fresh.className;
        el.replaceChildren(...Array.from(fresh.childNodes));
      },
    });
  }

  private renderPrimaryMcpList(servers: ToolsMcpServerRow[]): void {
    reconcileKeyedChildren(this.mcpList, servers, {
      key: (server) => server.id,
      signature: (server) => JSON.stringify(server),
      create: (server) => this.buildMcpCard(server),
      update: (el, server) => {
        const fresh = this.buildMcpCard(server);
        el.className = fresh.className;
        el.replaceChildren(...Array.from(fresh.childNodes));
      },
      empty: {
        key: "no-mcp",
        create: () => {
          const empty = document.createElement("p");
          empty.className = "tools-mcp-empty";
          empty.textContent = t("No MCP servers configured.");
          return empty;
        },
      },
    });
  }

  setGroups(
    groups: ToolsTableGroup[],
    options?: { emptyMessage?: string },
  ): void {
    if (this.query) {
      this.renderSearchResults(groups, options);
      return;
    }
    this.syncPanelVisibility();
    const seen = new Set<string>();
    for (const group of groups) {
      const entry = this.ensureGroupPanel(group.categoryId, group.label, group.description);
      seen.add(group.categoryId);
      if (entry.titleEl) entry.titleEl.textContent = t(group.label);
      if (entry.descEl) entry.descEl.textContent = t(group.description);
      entry.countEl.textContent = String(group.tools.length);
      entry.tableSection?.update({
        tools: group.tools,
        hideOfferColumn: group.categoryId === "computer-use",
        emptyMessage: t("No tools in this category."),
      });
    }
    for (const [categoryId, entry] of this.entries) {
      if (categoryId === "plugins" || categoryId === "mcp-servers" || seen.has(categoryId)) continue;
      entry.countEl.textContent = "0";
      entry.tableSection?.update({
        tools: [],
        hideOfferColumn: categoryId === "computer-use",
        emptyMessage: options?.emptyMessage ?? t("No tools in this category."),
      });
    }
  }

  private ensureGroupPanel(
    categoryId: string,
    label: string,
    description: string,
  ): CategoryPanelEntry {
    const existing = this.entries.get(categoryId);
    if (existing) return existing;
    this.appendBuiltinPanel(categoryId, label, description);
    return this.entries.get(categoryId)!;
  }

  private renderSearchResults(
    groups: ToolsTableGroup[],
    options?: { emptyMessage?: string },
  ): void {
    this.syncPanelVisibility();
    const emptyMsg = options?.emptyMessage ?? t("No tools match.");
    reconcileKeyedChildren(this.resultsGroupsHost, groups, {
      key: (group) => group.categoryId,
      signature: (group) => JSON.stringify(group),
      create: (group) => this.buildSearchGroupSection(group),
      update: (section, group) => {
        const fresh = this.buildSearchGroupSection(group);
        section.replaceChildren(...Array.from(fresh.childNodes));
      },
      ...(!this.resultsHasMcp && !this.resultsHasPlugins
        ? {
            empty: {
              key: emptyMsg,
              create: () => emptyNote(emptyMsg),
            },
          }
        : {}),
    });
  }

  private buildSearchGroupSection(group: ToolsTableGroup): HTMLElement {
    const section = document.createElement("section");
    section.className = "tools-group tools-results-group";
    const heading = document.createElement("div");
    heading.className = "tools-group-header";
    const title = document.createElement("h2");
    title.className = "tools-group-title";
    title.textContent = t(group.label);
    const desc = document.createElement("p");
    desc.className = "tools-group-desc";
    desc.textContent = t(group.description);
    heading.append(title, desc);
    section.append(
      heading,
      this.buildGroupTable(group.tools, {
        hideOfferColumn: group.categoryId === "computer-use",
      }),
    );
    return section;
  }

  updateToolPermission(
    name: string,
    permissionLevel: ToolsPermissionLevel,
    defaultPermissionLevel: ToolsPermissionLevel,
  ): void {
    const host = this.root.querySelector<HTMLElement>(
      `.tools-permission-select[data-tool-name="${CSS.escape(name)}"]`,
    );
    if (!host) return;
    const dropdown = this.permissionDropdowns.get(host);
    if (!dropdown) return;
    dropdown.value = String(permissionLevel);
    host.dataset.defaultPermissionLevel = String(defaultPermissionLevel);
    this.syncRowOverrideClass(name);
  }

  updateToolOffer(name: string, offered: boolean, offerLocked?: boolean): void {
    const toggle = this.root.querySelector<HTMLInputElement>(
      `input.tools-offer-toggle[data-tool-name="${CSS.escape(name)}"]`,
    );
    if (!toggle) return;
    toggle.checked = offered;
    const locked = offerLocked === true;
    toggle.disabled = locked;
    if (locked) toggle.dataset.offerLocked = "1";
    else delete toggle.dataset.offerLocked;
    this.syncRowOverrideClass(name);
  }

  private syncRowOverrideClass(name: string): void {
    const rows = this.root.querySelectorAll<HTMLTableRowElement>(
      `tr[data-tool-name="${CSS.escape(name)}"]`,
    );
    for (const row of rows) {
      const host = row.querySelector<HTMLElement>(".tools-permission-select");
      const dropdown = host ? this.permissionDropdowns.get(host) : undefined;
      const permOverridden =
        !!host &&
        !!dropdown &&
        Number(dropdown.value) !==
          Number(host.dataset.defaultPermissionLevel ?? dropdown.value);
      row.classList.toggle("is-overridden", permOverridden);
    }
  }

  private buildMcpCard(server: ToolsMcpServerRow): HTMLElement {
    const card = document.createElement("article");
    card.className = "tools-mcp-card";
    card.dataset.serverId = server.id;

    const top = document.createElement("div");
    top.className = "tools-mcp-card-top";

    const info = document.createElement("div");
    info.className = "tools-mcp-card-info";

    const nameRow = document.createElement("div");
    nameRow.className = "tools-mcp-name-row";
    const name = document.createElement("h3");
    name.className = "tools-mcp-name";
    name.textContent = server.name;
    const status = document.createElement("span");
    status.className = `nws-chip is-${server.status}`;
    status.textContent = statusLabel(server.status);
    nameRow.append(name, status);

    info.append(nameRow);
    if (server.errorMessage) {
      const err = document.createElement("p");
      err.className = "tools-mcp-error";
      err.textContent = server.errorMessage;
      info.append(err);
    }

    const actions = document.createElement("div");
    actions.className = "tools-mcp-actions";

    const enabledLabel = document.createElement("label");
    enabledLabel.className = "tools-mcp-enabled";
    const enabled = document.createElement("input");
    enabled.type = "checkbox";
    enabled.checked = server.enabled;
    enabled.setAttribute("aria-label", t("Enable {name}", { name: server.name }));
    enabled.addEventListener("change", () => {
      this.onToggleMcp?.(server.id, enabled.checked);
    });
    const enabledText = document.createElement("span");
    enabledText.textContent = t("Enabled");
    enabledLabel.append(enabled, enabledText);

    const editBtn = iconButton(t("Edit"), Pencil, () =>
      this.onEditMcp?.(server.id),
    );
    const reconnectBtn = iconButton(t("Reconnect"), RefreshCw, () =>
      this.onReconnectMcp?.(server.id),
    );
    const removeBtn = iconButton(t("Delete"), Trash2, () =>
      this.onRemoveMcp?.(server.id),
    );
    removeBtn.classList.add("action-ghost", "is-danger");

    actions.append(enabledLabel, editBtn, reconnectBtn, removeBtn);
    top.append(info, actions);
    card.append(top);

    const toolsBlock = document.createElement("div");
    toolsBlock.className = "tools-mcp-tools";
    if (server.status === "connected") {
      if (server.tools.length === 0) {
        const empty = document.createElement("p");
        empty.className = "tools-mcp-tools-empty";
        empty.textContent = t("No tools advertised.");
        toolsBlock.append(empty);
      } else {
        toolsBlock.append(this.buildMcpToolsTable(server.tools));
      }
      card.append(toolsBlock);
    } else if (server.enabled && server.status === "connecting") {
      const pending = document.createElement("p");
      pending.className = "tools-mcp-tools-empty";
      pending.textContent = t("Connecting…");
      toolsBlock.append(pending);
      card.append(toolsBlock);
    }

    return card;
  }

  private buildMcpToolsTable(tools: ToolsMcpToolRow[]): HTMLElement {
    const tableWrap = document.createElement("div");
    tableWrap.className = "tools-table-wrap tools-mcp-tools-table-wrap";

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
      tbody.append(this.buildMcpToolRow(tool));
    }

    table.append(thead, tbody);
    tableWrap.append(table);
    return tableWrap;
  }

  private buildMcpToolRow(tool: ToolsMcpToolRow): HTMLTableRowElement {
    const row = document.createElement("tr");
    row.dataset.toolName = tool.registryName;
    if (tool.permissionLevel !== tool.defaultPermissionLevel) {
      row.classList.add("is-overridden");
    }

    const nameTd = document.createElement("td");
    nameTd.className = "tools-col-name";
    const nameBlock = document.createElement("div");
    nameBlock.className = "tools-tool-name-block";
    const display = document.createElement("span");
    display.className = "tools-tool-display-name";
    display.textContent = tool.name;
    display.title = tool.name;
    nameBlock.append(display);
    nameTd.append(nameBlock);

    const descTd = document.createElement("td");
    descTd.className = "tools-col-desc";
    const blurb = tool.description ? t(tool.description) : "—";
    descTd.textContent = blurb;
    descTd.title = tool.description ? blurb : "";

    const callsTd = document.createElement("td");
    callsTd.className = "tools-col-calls";
    callsTd.textContent = String(tool.callCount ?? 0);

    const permTd = document.createElement("td");
    permTd.className = "tools-col-perm";
    permTd.append(
      this.buildPermissionSelect(
        tool.registryName,
        tool.name,
        tool.permissionLevel,
        tool.defaultPermissionLevel,
      ).el,
    );

    row.append(nameTd, descTd, callsTd, permTd);
    return row;
  }

  private buildOfferToggle(
    toolName: string,
    displayName: string,
    offered: boolean,
    locked: boolean,
  ): HTMLLabelElement {
    const label = document.createElement("label");
    label.className = "tools-offer-label";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = "tools-offer-toggle";
    input.dataset.toolName = toolName;
    input.checked = offered;
    input.disabled = locked;
    if (locked) input.dataset.offerLocked = "1";
    else delete input.dataset.offerLocked;
    input.setAttribute(
      "aria-label",
      locked
        ? t("{displayName} is always included", { displayName: displayName })
        : t("Include {displayName} in model tools", { displayName: displayName }),
    );
    if (locked) {
      label.title = t("Required tool — always included (cannot defer)");
    }
    input.addEventListener("change", () => {
      if (input.dataset.offerLocked === "1") {
        input.checked = offered;
        return;
      }
      this.onOfferChange?.(toolName, input.checked);
    });
    label.append(input);
    return label;
  }

  private buildPermissionSelect(
    toolName: string,
    displayName: string,
    permissionLevel: ToolsPermissionLevel,
    defaultPermissionLevel: ToolsPermissionLevel,
  ): AppDropdown {
    const dropdown = new AppDropdown(
      PERMISSION_OPTIONS.map((option) => ({
        value: String(option.level),
        label:
          option.level === defaultPermissionLevel
            ? `${option.label}*`
            : option.label,
      })),
      String(permissionLevel),
      { className: "tools-permission-select", ariaLabel: t("Permission for {displayName}", { displayName: displayName }) },
    );
    dropdown.el.dataset.toolName = toolName;
    dropdown.el.dataset.defaultPermissionLevel = String(defaultPermissionLevel);
    dropdown.addEventListener("change", () => {
      this.onPermissionChange?.(
        toolName,
        Number(dropdown.value) as ToolsPermissionLevel,
      );
    });
    this.permissionDropdowns.set(dropdown.el, dropdown);
    return dropdown;
  }

  private buildGroupTable(
    tools: ToolsTableRow[],
    options?: { hideOfferColumn?: boolean },
  ): HTMLElement {
    const hideOfferColumn = options?.hideOfferColumn === true;
    const tableWrap = document.createElement("div");
    tableWrap.className = "tools-table-wrap";

    const table = document.createElement("table");
    table.className = "tools-table";

    const thead = document.createElement("thead");
    thead.innerHTML = `
      <tr>
        <th class="tools-col-icon" scope="col"><span class="sr-only">${t("Icon")}</span></th>
        <th class="tools-col-name" scope="col">${t("Name")}</th>
        <th class="tools-col-desc" scope="col">${t("Description")}</th>
        <th class="tools-col-calls" scope="col">${t("Calls")}</th>
        ${hideOfferColumn ? "" : `<th class="tools-col-offer" scope="col">${t("Include")}</th>`}
        <th class="tools-col-perm" scope="col">${t("Permission")}</th>
      </tr>
    `;

    const tbody = document.createElement("tbody");
    for (const tool of tools) {
      tbody.append(this.buildRow(tool, { hideOfferColumn }));
    }

    table.append(thead, tbody);
    tableWrap.append(table);
    return tableWrap;
  }

  private buildRow(
    tool: ToolsTableRow,
    options?: { hideOfferColumn?: boolean },
  ): HTMLTableRowElement {
    const row = document.createElement("tr");
    row.dataset.toolName = tool.name;
    if (tool.permissionLevel !== tool.defaultPermissionLevel) {
      row.classList.add("is-overridden");
    }

    const meta = getToolDisplayMeta(tool.name);

    const iconTd = document.createElement("td");
    iconTd.className = "tools-col-icon";
    const iconWrap = document.createElement("div");
    iconWrap.className = "tools-tool-icon";
    iconWrap.append(createLucideIcon(meta.icon, { size: 16 }));
    iconTd.append(iconWrap);

    const nameTd = document.createElement("td");
    nameTd.className = "tools-col-name";
    const nameBlock = document.createElement("div");
    nameBlock.className = "tools-tool-name-block";
    const display = document.createElement("span");
    display.className = "tools-tool-display-name";
    const title = tool.displayName ? t(tool.displayName) : "";
    display.textContent = title;
    display.title = title;
    const id = document.createElement("code");
    id.className = "tools-tool-id";
    id.textContent = tool.name;
    id.title = tool.name;
    nameBlock.append(display, id);
    nameTd.append(nameBlock);

    const descTd = document.createElement("td");
    descTd.className = "tools-col-desc";
    descTd.textContent = tool.description ? t(tool.description) : "";

    const callsTd = document.createElement("td");
    callsTd.className = "tools-col-calls";
    callsTd.textContent = String(tool.callCount ?? 0);

    const permTd = document.createElement("td");
    permTd.className = "tools-col-perm";
    permTd.append(
      this.buildPermissionSelect(
        tool.name,
        title,
        tool.permissionLevel,
        tool.defaultPermissionLevel,
      ).el,
    );

    if (options?.hideOfferColumn === true) {
      row.append(iconTd, nameTd, descTd, callsTd, permTd);
    } else {
      const offerTd = document.createElement("td");
      offerTd.className = "tools-col-offer";
      offerTd.append(
        this.buildOfferToggle(
          tool.name,
          title,
          tool.offered,
          tool.offerLocked === true,
        ),
      );
      row.append(iconTd, nameTd, descTd, callsTd, offerTd, permTd);
    }
    return row;
  }
}

function emptyNote(text: string): HTMLElement {
  const el = document.createElement("p");
  el.className = "screen-placeholder";
  el.textContent = text;
  return el;
}

function statusLabel(
  status: ToolsMcpServerRow["status"],
): string {
  switch (status) {
    case "connected":
      return t("Connected");
    case "connecting":
      return t("Connecting");
    case "error":
      return t("Error");
    default:
      return t("Disconnected");
  }
}

function iconButton(
  label: string,
  icon: Parameters<typeof createLucideIcon>[0],
  onClick: () => void,
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "tools-mcp-icon-btn";
  btn.title = label;
  btn.setAttribute("aria-label", label);
  btn.append(createLucideIcon(icon, { size: 14 }));
  btn.addEventListener("click", onClick);
  return btn;
}
