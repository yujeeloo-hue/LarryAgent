import { showConfirm } from "../../ui/messageDialogs.js";
import { showMcpServerDialog } from "./McpServerDialogView.js";
import {
  showOfficialPluginInstallDialog,
  showOfficialPluginUpgradeDialog,
  showPluginDeleteDialog,
  showPluginInstallDialog,
  showPluginUpgradeDialog,
} from "./PluginInstallDialogView.js";
import { getMcpToolUiDescription } from "../../../../tools/uiDescriptions.js";
import type {
  OfficialPluginCatalogItem,
  PluginActivationMode,
  PluginPermission,
  PluginPermissionDecision,
  PluginRuntimeSummary,
} from "../../../../plugins/types.js";
import type {
  ToolsMcpServerRow,
  ToolsMcpToolRow,
  ToolsPermissionLevel,
  ToolsTableGroup,
  ToolsTableRow,
  ToolsView,
} from "./ToolsView.js";
import type {
  OfficialCatalogViewState,
  PluginDetailTab,
} from "./PluginsPanelView.js";
import { t as uiText } from "../../../../i18n/t.js";

function requireBridge(): NonNullable<Window["jellybot"]> {
  if (!window.jellybot) {
    throw new Error("Larry Agent bridge is unavailable");
  }
  return window.jellybot;
}

export class ToolsController {
  private destroyed = false;
  private allGroups: ToolsTableGroup[] = [];
  private mcpServers: McpServerRuntime[] = [];
  private plugins: PluginRuntimeSummary[] = [];
  private officialCatalog: OfficialCatalogViewState = {
    status: "idle",
    items: [],
    catalogHost: "larryagent.net",
    catalogPageUrl: "https://larryagent.net/plugins/",
    busySlug: null,
  };
  private officialCatalogSeq = 0;
  private query = "";
  private ncUnsubscribe: (() => void) | null = null;
  private llmProvidersUnsubscribe: (() => void) | null = null;
  private ncReloadTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly view: ToolsView) {
    this.view.setOnPermissionChange((name, level) => {
      void this.onPermissionChange(name, level);
    });
    this.view.setOnOfferChange((name, include) => {
      void this.onOfferChange(name, include);
    });
    this.view.setOnAutoOrganize(() => {
      void this.onAutoOrganize();
    });
    this.view.setOnQueryChange((query) => {
      this.query = query;
      this.renderFiltered();
    });
    this.view.setOnAddMcp(() => {
      void this.onAddMcp();
    });
    this.view.setOnReloadMcp(() => {
      void this.onReloadMcp();
    });
    this.view.setOnEditMcp((id) => {
      void this.onEditMcp(id);
    });
    this.view.setOnRemoveMcp((id) => {
      void this.onRemoveMcp(id);
    });
    this.view.setOnReconnectMcp((id) => {
      void this.onReconnectMcp(id);
    });
    this.view.setOnToggleMcp((id, enabled) => {
      void this.onToggleMcp(id, enabled);
    });
    this.view.setPluginCallbacks({
      onInstall: () => void this.onInstallPlugin(),
      onReload: () => void this.onReloadPlugins(),
      onInstallOfficial: (slug) => void this.onInstallOfficialPlugin(slug),
      onUpdateOfficial: (slug, upgradeDir) =>
        void this.onUpdateOfficialPlugin(slug, upgradeDir),
      onRetryOfficialCatalog: () =>
        void this.refreshOfficialCatalog({ force: true }),
      onOpenOfficialUrl: (url) => {
        const bridge = typeof window !== "undefined" ? window.jellybot : undefined;
        if (typeof bridge?.openExternal === "function") {
          void bridge.openExternal(url);
        }
      },
      onToggleEnabled: (dir, enabled) => void this.onTogglePlugin(dir, enabled),
      onStart: (dir) => void this.onStartPlugin(dir),
      onStop: (dir) => void this.onStopPlugin(dir),
      onRestart: (dir) => void this.onRestartPlugin(dir),
      onUpgrade: (dir) => void this.onUpgradePlugin(dir),
      onDelete: (dir) => void this.onDeletePlugin(dir),
      onSetActivation: (dir, activation) => void this.onSetPluginActivation(dir, activation),
      onSetLlmProvider: (dir, providerId) => void this.onSetPluginLlmProvider(dir, providerId),
      onSetScope: (dir, workspaceIds) => void this.onSetPluginScope(dir, workspaceIds),
      onSaveSecret: (dir, name, value) => void this.onSavePluginSecret(dir, name, value),
      onSetPermission: (dir, permission, decision) =>
        void this.onSetPluginPermission(dir, permission, decision),
      onSetFailClosed: (dir, allowFailClosed) =>
        void this.onSetPluginFailClosed(dir, allowFailClosed),
      onApproveUpdate: (dir) => void this.onApprovePluginUpdate(dir),
      onResetHookCircuit: (dir, hookId) => void this.onResetPluginHookCircuit(dir, hookId),
      onOpenSurface: (dir, surfaceType, entrypointId) =>
        void this.onOpenPluginSurface(dir, surfaceType, entrypointId),
      onToolPermissionChange: (registryName, level) =>
        void this.onPermissionChange(registryName, level),
    });
  }

  openPluginTarget(dir?: string, tab: PluginDetailTab = "overview"): void {
    this.view.openPluginDetail(dir ?? null, tab);
    if (this.plugins.length === 0 && !this.destroyed) {
      void this.reload().then(() => {
        if (!this.destroyed && dir) {
          this.view.openPluginDetail(dir, tab);
        }
      });
    }
  }

  mount(): HTMLElement {
    void this.reload();
    void this.refreshOfficialCatalog({ force: false });
    this.subscribeNotificationEvents();
    return this.view.root;
  }

  destroy(): void {
    this.destroyed = true;
    this.ncUnsubscribe?.();
    this.ncUnsubscribe = null;
    this.llmProvidersUnsubscribe?.();
    this.llmProvidersUnsubscribe = null;
    if (this.ncReloadTimer) {
      clearTimeout(this.ncReloadTimer);
      this.ncReloadTimer = undefined;
    }
    this.view.setOnPermissionChange(null);
    this.view.setOnOfferChange(null);
    this.view.setOnAutoOrganize(null);
    this.view.setOnQueryChange(null);
    this.view.setOnAddMcp(null);
    this.view.setOnReloadMcp(null);
    this.view.setOnEditMcp(null);
    this.view.setOnRemoveMcp(null);
    this.view.setOnReconnectMcp(null);
    this.view.setOnToggleMcp(null);
    this.view.setPluginCallbacks({});
    this.view.dispose();
    this.view.root.remove();
  }

  private subscribeNotificationEvents(): void {
    const bridge = typeof window !== "undefined" ? window.jellybot : undefined;
    if (!this.llmProvidersUnsubscribe && typeof bridge?.onLlmProvidersChanged === "function") {
      this.llmProvidersUnsubscribe = bridge.onLlmProvidersChanged(() => {
        if (!this.destroyed) void this.refreshPluginLlmProviders();
      });
    }
    if (this.ncUnsubscribe) return;
    if (typeof bridge?.onNotificationCenterEvent !== "function") return;
    this.ncUnsubscribe = bridge.onNotificationCenterEvent((payload) => {
      if (this.destroyed) return;
      if (
        payload.eventName !== "mcp/server_status" &&
        payload.eventName !== "tools/config_changed" &&
        payload.eventName !== "plugin/status_changed" &&
        payload.eventName !== "plugin/registry_changed"
      ) {
        return;
      }
      if (this.ncReloadTimer) clearTimeout(this.ncReloadTimer);
      this.ncReloadTimer = setTimeout(() => {
        this.ncReloadTimer = undefined;
        if (!this.destroyed) void this.reload({ silent: true });
      }, 300);
    });
  }

  private async reload(options?: { silent?: boolean }): Promise<void> {
    const silent = options?.silent === true;
    if (!silent) {
      this.view.setBusy(true);
      this.view.setStatus(null);
    }
    try {
      const bridge = requireBridge();
      const [groups, mcpServers, plugins, workspaces, settingsSnapshot] = await Promise.all([
        bridge.listTools(),
        bridge.listMcpServers(),
        typeof bridge.listPlugins === "function" ? bridge.listPlugins() : Promise.resolve([]),
        typeof bridge.listWorkspaces === "function"
          ? bridge.listWorkspaces().catch(() => [])
          : Promise.resolve([]),
        typeof bridge.getSettingsSnapshot === "function"
          ? bridge.getSettingsSnapshot().catch(() => null)
          : Promise.resolve(null),
      ]);
      if (this.destroyed) return;
      this.allGroups = toTableGroups(groups);
      this.mcpServers = mcpServers;
      this.plugins = plugins;
      this.view.setPluginWorkspaces(
        workspaces.map((ws) => ({ id: ws.id, name: ws.name })),
      );
      if (settingsSnapshot) {
        this.applySettingsLlmProviders(settingsSnapshot);
      }
      this.renderFiltered();
    } catch (err) {
      if (this.destroyed) return;
      if (!silent) {
        const message =
          err instanceof Error ? err.message : "Failed to load tools.";
        this.view.setStatus(message, "error");
        this.allGroups = [];
        this.mcpServers = [];
        this.plugins = [];
        this.view.setPlugins([], 0);
        this.view.setMcpServers([]);
        this.view.setGroups([]);
      }
    } finally {
      if (!silent && !this.destroyed) this.view.setBusy(false);
    }
  }

  private renderPluginsOnly(): void {
    this.view.setPlugins(
      filterPlugins(this.plugins, this.query),
      this.plugins.length,
    );
    this.view.setOfficialPluginCatalog(
      this.officialCatalog,
      filterOfficialPlugins(this.officialCatalog.items, this.query),
    );
  }

  private async refreshOfficialCatalog(options?: { force?: boolean }): Promise<void> {
    const bridge = typeof window !== "undefined" ? window.jellybot : undefined;
    if (typeof bridge?.listOfficialPluginCatalog !== "function") return;
    const seq = ++this.officialCatalogSeq;
    if (this.officialCatalog.items.length === 0) {
      this.officialCatalog = {
        status: "loading",
        items: this.officialCatalog.items,
        catalogHost: this.officialCatalog.catalogHost,
        catalogPageUrl: this.officialCatalog.catalogPageUrl,
        busySlug: this.officialCatalog.busySlug ?? null,
      };
      this.renderPluginsOnly();
    }
    try {
      const snapshot = await bridge.listOfficialPluginCatalog(
        options?.force ? { force: true } : undefined,
      );
      if (this.destroyed || seq !== this.officialCatalogSeq) return;
      this.officialCatalog = {
        status: "ready",
        items: snapshot.items,
        catalogHost: snapshot.catalogHost,
        catalogPageUrl: snapshot.catalogPageUrl,
        busySlug: this.officialCatalog.busySlug ?? null,
      };
      this.renderPluginsOnly();
    } catch (err) {
      if (this.destroyed || seq !== this.officialCatalogSeq) return;
      const message =
        err instanceof Error
          ? err.message
          : uiText("Could not load official plugins.");
      this.officialCatalog = {
        ...this.officialCatalog,
        status: this.officialCatalog.items.length > 0 ? "ready" : "error",
        errorMessage: message,
      };
      this.renderPluginsOnly();
    }
  }

  private renderMcpOnly(): void {
    this.view.setMcpServers(
      filterMcpServers(this.mcpServers, this.query).map(toMcpRow),
    );
  }

  private renderFiltered(): void {
    const filtered = filterToolGroups(this.allGroups, this.query);
    const trimmed = this.query.trim();
    this.renderPluginsOnly();
    this.renderMcpOnly();
    this.view.setGroups(filtered, {
      emptyMessage: trimmed
        ? uiText("No tools match “{query}”.", { query: trimmed })
        : uiText("No tools registered."),
    });
  }

  private async onPermissionChange(
    name: string,
    level: ToolsPermissionLevel,
  ): Promise<void> {
    this.view.setBusy(true);
    this.view.setStatus(null);
    try {
      const updated = await requireBridge().setToolPermissionLevel({
        name,
        level,
      });
      if (this.destroyed) return;
      patchToolPermission(this.allGroups, updated);
      patchMcpToolPermission(this.mcpServers, updated);
      if (patchPluginToolPermission(this.plugins, updated)) {
        this.renderPluginsOnly();
      }
      this.view.updateToolPermission(
        updated.name,
        updated.permissionLevel,
        updated.defaultPermissionLevel,
      );
      if (typeof updated.offered === "boolean") {
        this.view.updateToolOffer(
          updated.name,
          updated.offered,
          updated.offerLocked,
        );
      }
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : "Failed to update permission.";
      this.view.setStatus(message, "error");
      await this.reload();
    } finally {
      if (!this.destroyed) this.view.setBusy(false);
    }
  }

  private async onOfferChange(name: string, include: boolean): Promise<void> {
    this.view.setBusy(true);
    this.view.setStatus(null);
    try {
      const updated = await requireBridge().setToolOffer({ name, include });
      if (this.destroyed) return;
      patchToolOffer(this.allGroups, updated);
      patchMcpToolOffer(this.mcpServers, updated);
      this.view.updateToolOffer(
        updated.name,
        updated.offered,
        updated.offerLocked,
      );
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : "Failed to update Include.";
      this.view.setStatus(message, "error");
      await this.reload();
    } finally {
      if (!this.destroyed) this.view.setBusy(false);
    }
  }

  private async onAutoOrganize(): Promise<void> {
    this.view.setBusy(true);
    this.view.setStatus(null);
    try {
      const result = await requireBridge().autoOrganizeToolOffers();
      if (this.destroyed) return;
      await this.reload();
      if (this.destroyed) return;
      this.view.setStatus(
        uiText("Auto-organized always-offer tools ({length} selected).", { length: result.baseline.length }),
        "info",
      );
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : uiText("Failed to auto-organize tools.");
      this.view.setStatus(message, "error");
    } finally {
      if (!this.destroyed) this.view.setBusy(false);
    }
  }

  private async onAddMcp(): Promise<void> {
    const draft = await showMcpServerDialog();
    if (!draft || this.destroyed) return;
    await this.persistMcpUpsert(draft);
  }

  private async onReloadMcp(): Promise<void> {
    this.view.setBusy(true);
    this.view.setStatus(null);
    try {
      const servers = await requireBridge().reloadMcpServers();
      if (this.destroyed) return;
      await this.reload();
      if (this.destroyed) return;
      const connected = servers.filter((s) => s.status === "connected").length;
      const failed = servers.filter((s) => s.status === "error").length;
      const parts = [`${servers.length} server(s), ${connected} connected`];
      if (failed > 0) parts.push(`${failed} error`);
      this.view.setStatus(uiText("MCP reloaded from tools.json — {parts}.", { parts: parts.join(", ") }), "info");
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : "Failed to reload MCP servers.";
      this.view.setStatus(message, "error");
    } finally {
      if (!this.destroyed) this.view.setBusy(false);
    }
  }

  private async onEditMcp(id: string): Promise<void> {
    const existing = this.mcpServers.find((s) => s.id === id);
    if (!existing) return;
    const draft = await showMcpServerDialog({
      id: existing.id,
      name: existing.name,
      enabled: existing.enabled,
      transport: existing.transport,
    });
    if (!draft || this.destroyed) return;
    await this.persistMcpUpsert({ ...draft, id });
  }

  private async persistMcpUpsert(draft: {
    id?: string;
    name: string;
    enabled: boolean;
    transport: McpTransport;
  }): Promise<void> {
    this.view.setBusy(true);
    this.view.setStatus(null);
    try {
      await requireBridge().upsertMcpServer(draft);
      if (this.destroyed) return;
      await this.reload();
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : "Failed to save MCP server.";
      this.view.setStatus(message, "error");
      this.view.setBusy(false);
    }
  }

  private async onRemoveMcp(id: string): Promise<void> {
    const existing = this.mcpServers.find((s) => s.id === id);
    const name = existing?.name ?? "this MCP server";
    const bridge = requireBridge();
    const ok = await showConfirm(
      uiText("Remove “{name}”? Its tools will no longer be available to the model.", { name: name }),
      { title: uiText("Remove MCP server"), confirmLabel: uiText("Remove"), destructive: true },
    );
    if (!ok || this.destroyed) return;

    this.view.setBusy(true);
    this.view.setStatus(null);
    try {
      await bridge.removeMcpServer(id);
      if (this.destroyed) return;
      await this.reload();
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : "Failed to remove MCP server.";
      this.view.setStatus(message, "error");
      this.view.setBusy(false);
    }
  }

  private async onReconnectMcp(id: string): Promise<void> {
    this.view.setBusy(true);
    this.view.setStatus(null);
    try {
      const runtime = await requireBridge().reconnectMcpServer(id);
      if (this.destroyed) return;
      this.patchMcpServer(runtime);
      this.renderMcpOnly();
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : "Failed to reconnect MCP server.";
      this.view.setStatus(message, "error");
      await this.reload();
    } finally {
      if (!this.destroyed) this.view.setBusy(false);
    }
  }

  private async onToggleMcp(id: string, enabled: boolean): Promise<void> {
    this.view.setBusy(true);
    this.view.setStatus(null);
    try {
      const runtime = await requireBridge().setMcpServerEnabled({ id, enabled });
      if (this.destroyed) return;
      this.patchMcpServer(runtime);
      this.renderMcpOnly();
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : "Failed to update MCP server.";
      this.view.setStatus(message, "error");
      await this.reload();
    } finally {
      if (!this.destroyed) this.view.setBusy(false);
    }
  }

  private patchMcpServer(runtime: McpServerRuntime): void {
    const index = this.mcpServers.findIndex((s) => s.id === runtime.id);
    if (index >= 0) {
      this.mcpServers[index] = runtime;
    } else {
      this.mcpServers.push(runtime);
    }
  }

  private patchPlugin(summary: PluginRuntimeSummary): void {
    const index = this.plugins.findIndex((p) => p.dir === summary.dir);
    if (index >= 0) {
      this.plugins[index] = summary;
    } else {
      this.plugins.push(summary);
    }
  }

  private notifyPlugin(message: string, kind: "info" | "error" = "info"): void {
    const bridge = typeof window !== "undefined" ? window.jellybot : undefined;
    if (typeof bridge?.appNotify === "function") {
      void bridge.appNotify({
        title: kind === "error" ? uiText("Plugin Error") : uiText("Plugins"),
        body: message,
        inbox: false,
      });
      return;
    }
    this.view.setStatus(message, kind);
  }

  private async onInstallPlugin(): Promise<void> {
    const bridge = requireBridge();
    const request = await showPluginInstallDialog({
      pickSource: (source) => bridge.pickPluginSource(source),
      previewInstall: (req) => bridge.previewPluginInstall(req),
    });
    if (!request || this.destroyed) return;

    this.view.setBusy(true);
    try {
      const installed = await bridge.commitPluginInstall(request);
      if (this.destroyed) return;
      await this.reload();
      if (this.destroyed) return;
      this.notifyPlugin(
        uiText("Installed {name}.", { name: installed.displayName }),
        "info",
      );
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : uiText("Failed to install plugin.");
      this.notifyPlugin(message, "error");
    } finally {
      if (!this.destroyed) this.view.setBusy(false);
    }
  }

  private async onUpgradePlugin(dir: string): Promise<void> {
    const existing = this.plugins.find((p) => p.dir === dir);
    if (!existing || existing.source === "bundled") return;
    const bridge = requireBridge();
    const request = await showPluginUpgradeDialog(existing, {
      pickSource: (source) => bridge.pickPluginSource(source),
      previewInstall: (req) => bridge.previewPluginInstall(req),
    });
    if (!request || this.destroyed) return;

    this.view.setBusy(true);
    try {
      const upgraded = await bridge.commitPluginUpgrade(request);
      if (this.destroyed) return;
      await this.reload();
      if (this.destroyed) return;
      this.notifyPlugin(
        uiText("Upgraded {name} to v{version}.", {
          name: upgraded.displayName,
          version: upgraded.version,
        }),
        "info",
      );
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : uiText("Failed to upgrade plugin.");
      this.notifyPlugin(message, "error");
    } finally {
      if (!this.destroyed) this.view.setBusy(false);
    }
  }

  private async onInstallOfficialPlugin(slug: string): Promise<void> {
    if (this.officialCatalog.busySlug) return;
    const bridge = requireBridge();
    if (typeof bridge.prepareOfficialPluginInstall !== "function") return;

    this.officialCatalog = { ...this.officialCatalog, busySlug: slug };
    this.renderPluginsOnly();
    let stagePath: string | null = null;
    try {
      const prepared = await bridge.prepareOfficialPluginInstall({ slug });
      stagePath = prepared.stagePath;
      if (this.destroyed) return;
      this.officialCatalog = { ...this.officialCatalog, busySlug: null };
      this.renderPluginsOnly();

      const request = await showOfficialPluginInstallDialog({
        preview: prepared.preview,
        sha256: prepared.sha256,
        sha256Verified: prepared.sha256Verified,
        catalogHost: prepared.catalogHost,
      });
      if (!request || this.destroyed) return;

      this.view.setBusy(true);
      try {
        const installed = await bridge.commitPluginInstall(request);
        if (this.destroyed) return;
        await this.reload();
        if (this.destroyed) return;
        this.notifyPlugin(
          uiText("Installed {name}.", { name: installed.displayName }),
          "info",
        );
      } finally {
        if (!this.destroyed) this.view.setBusy(false);
      }
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : uiText("Failed to install plugin.");
      this.notifyPlugin(message, "error");
    } finally {
      if (stagePath && typeof bridge.discardPreparedOfficialPluginInstall === "function") {
        void bridge.discardPreparedOfficialPluginInstall(stagePath).catch(() => undefined);
      }
      if (!this.destroyed && this.officialCatalog.busySlug === slug) {
        this.officialCatalog = { ...this.officialCatalog, busySlug: null };
        this.renderPluginsOnly();
      }
    }
  }

  private async onUpdateOfficialPlugin(
    slug: string,
    upgradeDir: string,
  ): Promise<void> {
    if (this.officialCatalog.busySlug) return;
    const existing = this.plugins.find((p) => p.dir === upgradeDir);
    if (!existing || existing.source === "bundled") return;
    const bridge = requireBridge();
    if (typeof bridge.prepareOfficialPluginInstall !== "function") return;

    this.officialCatalog = { ...this.officialCatalog, busySlug: slug };
    this.renderPluginsOnly();
    let stagePath: string | null = null;
    try {
      const prepared = await bridge.prepareOfficialPluginInstall({
        slug,
        upgradeDir,
      });
      stagePath = prepared.stagePath;
      if (this.destroyed) return;
      this.officialCatalog = { ...this.officialCatalog, busySlug: null };
      this.renderPluginsOnly();

      const request = await showOfficialPluginUpgradeDialog(existing, {
        preview: prepared.preview,
        sha256: prepared.sha256,
        sha256Verified: prepared.sha256Verified,
        catalogHost: prepared.catalogHost,
      });
      if (!request || this.destroyed) return;

      this.view.setBusy(true);
      try {
        const upgraded = await bridge.commitPluginUpgrade(request);
        if (this.destroyed) return;
        await this.reload();
        if (this.destroyed) return;
        this.notifyPlugin(
          uiText("Upgraded {name} to v{version}.", {
            name: upgraded.displayName,
            version: upgraded.version,
          }),
          "info",
        );
      } finally {
        if (!this.destroyed) this.view.setBusy(false);
      }
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : uiText("Failed to upgrade plugin.");
      this.notifyPlugin(message, "error");
    } finally {
      if (stagePath && typeof bridge.discardPreparedOfficialPluginInstall === "function") {
        void bridge.discardPreparedOfficialPluginInstall(stagePath).catch(() => undefined);
      }
      if (!this.destroyed && this.officialCatalog.busySlug === slug) {
        this.officialCatalog = { ...this.officialCatalog, busySlug: null };
        this.renderPluginsOnly();
      }
    }
  }

  private async onReloadPlugins(): Promise<void> {
    this.view.setBusy(true);
    try {
      const plugins = await requireBridge().reloadPlugins();
      if (this.destroyed) return;
      await this.reload();
      if (this.destroyed) return;
      void this.refreshOfficialCatalog({ force: true });
      this.notifyPlugin(
        uiText("Reloaded plugins.json — {count} plugin(s).", { count: plugins.length }),
        "info",
      );
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : uiText("Failed to reload plugins.");
      this.notifyPlugin(message, "error");
    } finally {
      if (!this.destroyed) this.view.setBusy(false);
    }
  }

  private async onTogglePlugin(dir: string, enabled: boolean): Promise<void> {
    this.view.setBusy(true);
    try {
      const updated = await requireBridge().setPluginEnabled({ dir, enabled });
      if (this.destroyed) return;
      this.patchPlugin(updated);
      this.renderPluginsOnly();
      this.notifyPlugin(
        updated.status === "running"
          ? uiText("Started {name}.", { name: updated.displayName })
          : uiText("Stopped {name}.", { name: updated.displayName }),
        "info",
      );
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : uiText("Failed to update plugin.");
      this.notifyPlugin(message, "error");
      await this.reload();
    } finally {
      if (!this.destroyed) this.view.setBusy(false);
    }
  }

  private async onStartPlugin(dir: string): Promise<void> {
    this.view.setBusy(true);
    try {
      const updated = await requireBridge().startPlugin(dir);
      if (this.destroyed) return;
      this.patchPlugin(updated);
      this.renderPluginsOnly();
      this.notifyPlugin(
        uiText("Started {name}.", { name: updated.displayName }),
        "info",
      );
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : uiText("Failed to start plugin.");
      this.notifyPlugin(message, "error");
      await this.reload();
    } finally {
      if (!this.destroyed) this.view.setBusy(false);
    }
  }

  private async onStopPlugin(dir: string): Promise<void> {
    this.view.setBusy(true);
    try {
      const updated = await requireBridge().stopPlugin(dir);
      if (this.destroyed) return;
      this.patchPlugin(updated);
      this.renderPluginsOnly();
      this.notifyPlugin(
        uiText("Stopped {name}.", { name: updated.displayName }),
        "info",
      );
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : uiText("Failed to stop plugin.");
      this.notifyPlugin(message, "error");
      await this.reload();
    } finally {
      if (!this.destroyed) this.view.setBusy(false);
    }
  }

  private async onRestartPlugin(dir: string): Promise<void> {
    this.view.setBusy(true);
    try {
      const updated = await requireBridge().restartPlugin(dir);
      if (this.destroyed) return;
      this.patchPlugin(updated);
      this.renderPluginsOnly();
      this.notifyPlugin(
        uiText("Restarted {name}.", { name: updated.displayName }),
        "info",
      );
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : uiText("Failed to restart plugin.");
      this.notifyPlugin(message, "error");
      await this.reload();
    } finally {
      if (!this.destroyed) this.view.setBusy(false);
    }
  }

  private async onDeletePlugin(dir: string): Promise<void> {
    const existing = this.plugins.find((p) => p.dir === dir);
    if (!existing || existing.source === "bundled") return;
    const { confirmed, purgeData } = await showPluginDeleteDialog({
      displayName: existing.displayName,
      isLinked: existing.source === "linked",
    });
    if (!confirmed || this.destroyed) return;

    this.view.setBusy(true);
    try {
      await requireBridge().uninstallPlugin({ dir, purgeData });
      if (this.destroyed) return;
      await this.reload();
      if (this.destroyed) return;
      this.notifyPlugin(
        uiText("Removed {name}.", { name: existing.displayName }),
        "info",
      );
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : uiText("Failed to uninstall plugin.");
      this.notifyPlugin(message, "error");
    } finally {
      if (!this.destroyed) this.view.setBusy(false);
    }
  }

  private async onSetPluginActivation(
    dir: string,
    activation: PluginActivationMode,
  ): Promise<void> {
    this.view.setBusy(true);
    try {
      const updated = await requireBridge().setPluginActivation({ dir, activation });
      if (this.destroyed) return;
      this.patchPlugin(updated);
      this.renderPluginsOnly();
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : uiText("Failed to update activation.");
      this.notifyPlugin(message, "error");
    } finally {
      if (!this.destroyed) this.view.setBusy(false);
    }
  }

  private applySettingsLlmProviders(snapshot: SettingsSnapshot): void {
    const activeId = snapshot.settings.activeProviderId;
    this.view.setPluginLlmProviders(
      snapshot.settings.providers.map((p) => ({
        id: p.id,
        name: p.name,
        model: p.modelId,
        ...(p.id === activeId ? { isDefault: true } : {}),
      })),
    );
  }

  private async refreshPluginLlmProviders(): Promise<void> {
    try {
      const bridge = requireBridge();
      if (typeof bridge.getSettingsSnapshot !== "function") return;
      const snapshot = await bridge.getSettingsSnapshot();
      if (!this.destroyed) this.applySettingsLlmProviders(snapshot);
    } catch {
      // Ignore background provider refresh failure.
    }
  }

  private async onSetPluginLlmProvider(
    dir: string,
    providerId: string | null,
  ): Promise<void> {
    this.view.setBusy(true);
    try {
      const updated = await requireBridge().setPluginLlmProvider({ dir, providerId });
      if (this.destroyed) return;
      this.patchPlugin(updated);
      this.renderPluginsOnly();
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : uiText("Failed to update assigned LLM.");
      this.notifyPlugin(message, "error");
    } finally {
      if (!this.destroyed) this.view.setBusy(false);
    }
  }

  private async onSetPluginScope(dir: string, workspaceIds: string[]): Promise<void> {
    this.view.setBusy(true);
    try {
      const updated = await requireBridge().updatePluginScope({ dir, workspaceIds });
      if (this.destroyed) return;
      this.patchPlugin(updated);
      this.renderPluginsOnly();
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : uiText("Failed to update workspace scope.");
      this.notifyPlugin(message, "error");
    } finally {
      if (!this.destroyed) this.view.setBusy(false);
    }
  }

  private async onSavePluginSecret(
    dir: string,
    name: string,
    value: string,
  ): Promise<void> {
    this.view.setBusy(true);
    try {
      const updated = await requireBridge().setPluginSecret({ dir, name, value });
      if (this.destroyed) return;
      this.patchPlugin(updated);
      this.renderPluginsOnly();
      this.notifyPlugin(
        uiText("Saved secret for {name}.", { name: updated.displayName }),
        "info",
      );
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : uiText("Failed to save secret.");
      this.notifyPlugin(message, "error");
    } finally {
      if (!this.destroyed) this.view.setBusy(false);
    }
  }

  private async onSetPluginPermission(
    dir: string,
    permission: PluginPermission,
    decision: PluginPermissionDecision,
  ): Promise<void> {
    this.view.setBusy(true);
    try {
      const updated = await requireBridge().setPluginPermission({
        dir,
        permission,
        decision,
      });
      if (this.destroyed) return;
      this.patchPlugin(updated);
      this.renderPluginsOnly();
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : uiText("Failed to update permission.");
      this.notifyPlugin(message, "error");
    } finally {
      if (!this.destroyed) this.view.setBusy(false);
    }
  }

  private async onSetPluginFailClosed(
    dir: string,
    allowFailClosed: boolean,
  ): Promise<void> {
    this.view.setBusy(true);
    try {
      const updated = await requireBridge().setPluginHookAllowFailClosed({
        dir,
        allowFailClosed,
      });
      if (this.destroyed) return;
      this.patchPlugin(updated);
      this.renderPluginsOnly();
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : uiText("Failed to update hook policy.");
      this.notifyPlugin(message, "error");
    } finally {
      if (!this.destroyed) this.view.setBusy(false);
    }
  }

  private async onApprovePluginUpdate(dir: string): Promise<void> {
    this.view.setBusy(true);
    try {
      const updated = await requireBridge().approvePluginUpdate(dir);
      if (this.destroyed) return;
      this.patchPlugin(updated);
      this.renderPluginsOnly();
      this.notifyPlugin(
        uiText("Approved bundle changes for {name}.", { name: updated.displayName }),
        "info",
      );
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : uiText("Failed to approve plugin update.");
      this.notifyPlugin(message, "error");
    } finally {
      if (!this.destroyed) this.view.setBusy(false);
    }
  }

  private async onResetPluginHookCircuit(dir: string, hookId?: string): Promise<void> {
    this.view.setBusy(true);
    try {
      const updated = await requireBridge().resetPluginHookCircuit({
        dir,
        ...(hookId ? { hookId } : {}),
      });
      if (this.destroyed) return;
      this.patchPlugin(updated);
      this.renderPluginsOnly();
      this.notifyPlugin(uiText("Hook circuit reset."), "info");
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : uiText("Failed to reset hook circuit.");
      this.notifyPlugin(message, "error");
    } finally {
      if (!this.destroyed) this.view.setBusy(false);
    }
  }

  private async onOpenPluginSurface(
    dir: string,
    surfaceType: "aux_pane" | "window" | "global",
    entrypointId?: string,
  ): Promise<void> {
    try {
      await requireBridge().openPluginSurface({
        dir,
        surfaceType,
        ...(entrypointId ? { entrypointId } : {}),
      });
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : uiText("Failed to open plugin surface.");
      this.notifyPlugin(message, "error");
    }
  }
}

function toTableGroups(groups: ToolCatalogGroup[]): ToolsTableGroup[] {
  return groups.map((group) => ({
    categoryId: group.category.id,
    label: group.category.label,
    description: group.category.description,
    tools: group.tools.map((tool) => {
      const row: ToolsTableRow = {
        name: tool.name,
        displayName: tool.displayName,
        description: tool.displayDescription,
        permissionLevel: tool.permissionLevel,
        defaultPermissionLevel: tool.defaultPermissionLevel,
        offered: tool.offered,
        visible: tool.visible !== false,
        callCount: tool.callCount ?? 0,
      };
      if (tool.offerLocked === true) row.offerLocked = true;
      if (tool.displayLocked === true) row.displayLocked = true;
      return row;
    }),
  }));
}

function toMcpRow(server: McpServerRuntime): ToolsMcpServerRow {
  const row: ToolsMcpServerRow = {
    id: server.id,
    name: server.name,
    enabled: server.enabled,
    status: server.status,
    tools: server.tools.map((tool) => {
      const t: ToolsMcpToolRow = {
        name: tool.name,
        description: getMcpToolUiDescription(tool.name, server.name),
        registryName: tool.registryName,
        permissionLevel: tool.permissionLevel,
        defaultPermissionLevel: tool.defaultPermissionLevel,
        offered: tool.offered ?? false,
        callCount: tool.callCount ?? 0,
      };
      if (tool.offerLocked === true) t.offerLocked = true;
      return t;
    }),
  };
  if (server.errorMessage) {
    row.errorMessage = server.errorMessage;
  }
  return row;
}

function summarizeTransport(transport: McpTransport): string {
  if (transport.type === "stdio") {
    const args = (transport.args ?? []).join(" ");
    return args
      ? `stdio: ${transport.command} ${args}`
      : `stdio: ${transport.command}`;
  }
  return `http: ${transport.url}`;
}

function patchToolPermission(
  groups: ToolsTableGroup[],
  updated: {
    name: string;
    permissionLevel: ToolsPermissionLevel;
    defaultPermissionLevel: ToolsPermissionLevel;
    offered?: boolean;
    offerLocked?: boolean;
    callCount?: number;
  },
): void {
  for (const group of groups) {
    const tool = group.tools.find((t) => t.name === updated.name);
    if (!tool) continue;
    tool.permissionLevel = updated.permissionLevel;
    tool.defaultPermissionLevel = updated.defaultPermissionLevel;
    if (typeof updated.offered === "boolean") tool.offered = updated.offered;
    if (updated.offerLocked !== undefined) tool.offerLocked = updated.offerLocked;
    if (typeof updated.callCount === "number") tool.callCount = updated.callCount;
    return;
  }
}

function patchMcpToolPermission(
  servers: McpServerRuntime[],
  updated: {
    name: string;
    permissionLevel: ToolsPermissionLevel;
    defaultPermissionLevel: ToolsPermissionLevel;
    offered?: boolean;
    offerLocked?: boolean;
    callCount?: number;
  },
): void {
  for (const server of servers) {
    const tool = server.tools.find((t) => t.registryName === updated.name);
    if (!tool) continue;
    tool.permissionLevel = updated.permissionLevel;
    tool.defaultPermissionLevel = updated.defaultPermissionLevel;
    if (typeof updated.offered === "boolean") tool.offered = updated.offered;
    if (updated.offerLocked !== undefined) tool.offerLocked = updated.offerLocked;
    if (typeof updated.callCount === "number") tool.callCount = updated.callCount;
    return;
  }
}

function patchToolOffer(
  groups: ToolsTableGroup[],
  updated: {
    name: string;
    offered: boolean;
    offerLocked?: boolean;
    callCount?: number;
  },
): void {
  for (const group of groups) {
    const tool = group.tools.find((t) => t.name === updated.name);
    if (!tool) continue;
    tool.offered = updated.offered;
    if (updated.offerLocked !== undefined) tool.offerLocked = updated.offerLocked;
    if (typeof updated.callCount === "number") tool.callCount = updated.callCount;
    return;
  }
}

function patchMcpToolOffer(
  servers: McpServerRuntime[],
  updated: {
    name: string;
    offered: boolean;
    offerLocked?: boolean;
    callCount?: number;
  },
): void {
  for (const server of servers) {
    const tool = server.tools.find((t) => t.registryName === updated.name);
    if (!tool) continue;
    tool.offered = updated.offered;
    if (updated.offerLocked !== undefined) tool.offerLocked = updated.offerLocked;
    if (typeof updated.callCount === "number") tool.callCount = updated.callCount;
    return;
  }
}

function filterToolGroups(
  groups: ToolsTableGroup[],
  query: string,
): ToolsTableGroup[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return groups;

  const result: ToolsTableGroup[] = [];
  for (const group of groups) {
    const categoryHit =
      group.label.toLowerCase().includes(needle) ||
      group.description.toLowerCase().includes(needle);

    const tools = categoryHit
      ? group.tools
      : group.tools.filter((tool) => toolMatches(tool, needle));

    if (tools.length === 0) continue;
    result.push({ ...group, tools });
  }
  return result;
}

function filterMcpServers(
  servers: McpServerRuntime[],
  query: string,
): McpServerRuntime[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return servers;
  return servers.filter((server) => {
    if (server.name.toLowerCase().includes(needle)) return true;
    if (summarizeTransport(server.transport).toLowerCase().includes(needle)) {
      return true;
    }
    return server.tools.some(
      (tool) =>
        tool.name.toLowerCase().includes(needle) ||
        getMcpToolUiDescription(tool.name, server.name).toLowerCase().includes(needle) ||
        tool.registryName.toLowerCase().includes(needle),
    );
  });
}

function patchPluginToolPermission(
  plugins: PluginRuntimeSummary[],
  updated: {
    name: string;
    permissionLevel: ToolsPermissionLevel;
    defaultPermissionLevel: ToolsPermissionLevel;
    callCount?: number;
  },
): boolean {
  for (const plugin of plugins) {
    const tool = plugin.tools.find((t) => t.registryName === updated.name);
    if (!tool) continue;
    tool.permissionLevel = updated.permissionLevel;
    tool.defaultPermissionLevel = updated.defaultPermissionLevel;
    if (typeof updated.callCount === "number") tool.callCount = updated.callCount;
    return true;
  }
  return false;
}

function filterPlugins(
  plugins: PluginRuntimeSummary[],
  query: string,
): PluginRuntimeSummary[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return plugins;
  return plugins.filter((plugin) => {
    if (
      plugin.displayName.toLowerCase().includes(needle) ||
      plugin.name.toLowerCase().includes(needle) ||
      plugin.dir.toLowerCase().includes(needle) ||
      plugin.description.toLowerCase().includes(needle)
    ) {
      return true;
    }
    return plugin.tools.some(
      (tool) =>
        tool.name.toLowerCase().includes(needle) ||
        tool.description.toLowerCase().includes(needle),
    );
  });
}

function filterOfficialPlugins(
  items: OfficialPluginCatalogItem[],
  query: string,
): OfficialPluginCatalogItem[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return items;
  return items.filter(
    (item) =>
      item.name.toLowerCase().includes(needle) ||
      item.slug.toLowerCase().includes(needle) ||
      item.summary.toLowerCase().includes(needle) ||
      item.author.toLowerCase().includes(needle),
  );
}

function toolMatches(tool: ToolsTableRow, needle: string): boolean {
  return (
    tool.name.toLowerCase().includes(needle) ||
    tool.displayName.toLowerCase().includes(needle) ||
    uiText(tool.displayName).toLowerCase().includes(needle) ||
    tool.description.toLowerCase().includes(needle) ||
    (tool.description ? uiText(tool.description).toLowerCase().includes(needle) : false)
  );
}
