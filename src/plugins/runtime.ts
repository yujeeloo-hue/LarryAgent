import { join } from "node:path";
import { postNotification } from "../events/notificationCenter.js";
import { getUiLanguage } from "../i18n/t.js";
import { agentLog } from "../logging/agentLog.js";
import { parseHooksFile } from "../hooks/config.js";
import {
  getPluginHookCircuitState,
  resetPluginHookCircuit,
  setPluginHookRpcInvoker,
  setPluginHookSources,
  type PluginHookSourceEntry,
} from "../hooks/pluginHooks.js";
import { HOOK_EVENT_NAMES } from "../hooks/types.js";
import { mcpManager } from "../mcp/manager.js";
import type { JsonObject } from "../session/types.js";
import { getToolStatsSummary } from "../toolStats/recorder.js";
import { resolvePermissionLevel } from "../tools/config.js";
import {
  configureControlPlaneRoot,
  setLinkedPluginPaths,
} from "../tools/policy/controlPlane.js";
import { syncPluginBundledAssets } from "./assetsSync.js";
import { PluginHostRpcServer, type PluginHostPorts } from "./hostRpc.js";
import {
  commitPluginInstall,
  commitPluginUpgrade,
  previewPluginInstall,
  uninstallPluginFromDisk,
} from "./installer.js";
import {
  expandPluginTransport,
  formatBundleAuthor,
  loadPluginBundle,
  matchesActivationUrl,
  resolveEffectiveActivation,
  type LoadedPluginBundle,
} from "./manifest.js";
import {
  buildMcpAppPayloadFromResource,
  extractToolUiMeta,
  readMcpUiExtension,
} from "./mcpApps.js";
import { resolvePluginSecrets, writePluginSecret } from "./secrets.js";
import {
  configurePluginsRoot,
  getPluginDataDir,
  readPluginsRegistry,
  withPluginsWriteLock,
  writePluginsRegistry,
} from "./store.js";
import {
  encodePluginMcpServerId,
  isPluginActivationMode,
  isPluginPermission,
  isPluginPermissionDecision,
  normalizePluginDockBadgeCount,
  type LarryPluginExtension,
  type McpAppResourcePayload,
  type PluginActivationMode,
  type PluginActiveBrowserInjection,
  type PluginCocoReplyRequest,
  type PluginCocoReplyResult,
  type PluginCocoWakeOption,
  type PluginDockBadgeEvent,
  type PluginEvent,
  type PluginHookSummary,
  type PluginHostEnvironment,
  type PluginInstallCommitRequest,
  type PluginInstallPreview,
  type PluginInstallPreviewRequest,
  type PluginInstallRecord,
  type PluginOpenSurfaceRequest,
  type PluginPermission,
  type PluginPermissionDecision,
  type PluginRuntimeSummary,
  type PluginSecretStatus,
  type PluginSetDockBadgeRequest,
  type PluginSetDockBadgeResult,
  type PluginStatus,
  type PluginToolSummary,
  type PluginUiEntrypoint,
  type PluginUpgradeCommitRequest,
} from "./types.js";

const IDLE_RECLAIM_MS = 5 * 60_000; // 5 min host constant (not exposed in config)
const SHUTDOWN_TIMEOUT_MS = 5_000; // 5 s host constant
const MAX_APP_TOOL_CONCURRENCY = 24; // SEP-1865 concurrency cap per server
const MAX_DOCK_BADGE_ENTRYPOINTS = 32;

export function matchesPluginEventFilter(
  extension: Pick<LarryPluginExtension, "activationUrls">,
  event: PluginEvent,
): boolean {
  if (event.topic !== "browser.page.opened") return true;
  const url = typeof event.payload?.url === "string" ? event.payload.url : "";
  if (!url) return false;
  const patterns = extension.activationUrls;
  if (!patterns || patterns.length === 0) {
    return matchesActivationUrl("*://*/*", url);
  }
  return patterns.some((pattern) => matchesActivationUrl(pattern, url));
}

type ManagedPluginState = {
  record: PluginInstallRecord;
  bundle: LoadedPluginBundle | null;
  loadError?: string;
  status: PluginStatus;
  errorMessage?: string;
  missingSecrets: string[];
  connectedServerIds: string[];
  idleTimer: ReturnType<typeof setTimeout> | null;
  pendingDiff?: string[];
  dockBadgeCount: number;
  dockEntrypointBadges: Map<string, number>;
};

export type PluginSurfaceOpenHandler = (
  req: PluginOpenSurfaceRequest & {
    plugin: PluginRuntimeSummary;
    entrypoint: PluginUiEntrypoint;
  },
) => Promise<void>;

export type PluginSurfaceCloseHandler = (pluginDir: string) => Promise<void>;
export type PluginEnvironmentChangedHandler = (env: PluginHostEnvironment) => void;
export type PluginBrowserInjectionsChangedHandler = (
  entries: PluginActiveBrowserInjection[],
) => void;

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function createDefaultHostEnvironment(): PluginHostEnvironment {
  const language = getUiLanguage();
  return {
    language,
    locale: language === "zh" ? "zh-CN" : "en",
    platform: process.platform,
    arch: process.arch,
    theme: "dark",
    accent: "#00e5ff",
    onAccent: "#111111",
  };
}

function sameHostEnvironment(
  a: PluginHostEnvironment,
  b: PluginHostEnvironment,
): boolean {
  return (
    a.language === b.language &&
    a.locale === b.locale &&
    a.platform === b.platform &&
    a.arch === b.arch &&
    a.theme === b.theme &&
    a.accent === b.accent &&
    a.onAccent === b.onAccent
  );
}

export class PluginRuntime {
  private readonly states = new Map<string, ManagedPluginState>();
  private readonly hostRpc = new PluginHostRpcServer();
  private readonly appToolInflight = new Map<string, number>();
  private activeWorkspaceId: string | null = null;
  private surfaceOpenHandler: PluginSurfaceOpenHandler | null = null;
  private surfaceCloseHandler: PluginSurfaceCloseHandler | null = null;
  private environmentChangedHandler: PluginEnvironmentChangedHandler | null = null;
  private browserInjectionsChangedHandler: PluginBrowserInjectionsChangedHandler | null =
    null;
  private environment: PluginHostEnvironment = createDefaultHostEnvironment();
  private started = false;

  configure(options: {
    appDataRoot: string;
    ports: PluginHostPorts;
    onOpenSurface?: PluginSurfaceOpenHandler;
    onClosePluginSurfaces?: PluginSurfaceCloseHandler;
    onEnvironmentChanged?: PluginEnvironmentChangedHandler;
    onBrowserInjectionsChanged?: PluginBrowserInjectionsChangedHandler;
  }): void {
    configurePluginsRoot(options.appDataRoot);
    configureControlPlaneRoot(options.appDataRoot);
    this.surfaceOpenHandler = options.onOpenSurface ?? null;
    this.surfaceCloseHandler = options.onClosePluginSurfaces ?? null;
    this.environmentChangedHandler = options.onEnvironmentChanged ?? null;
    this.browserInjectionsChangedHandler = options.onBrowserInjectionsChanged ?? null;
    this.hostRpc.configure({
      ports: {
        ...options.ports,
        getEnvironment: () => this.getEnvironment(),
        writeLog:
          options.ports.writeLog ??
          ((entry) => {
            const eventName = entry.event
              ? `plugin.${entry.pluginDir}.${entry.event}`
              : `plugin.${entry.pluginDir}`;
            agentLog(entry.level, eventName, {
              pluginDir: entry.pluginDir,
              message: entry.message,
              ...(entry.data ? { data: entry.data } : {}),
            });
          }),
        getAssignedLlmProviderId: (dir) =>
          this.states.get(dir)?.record.llmProviderId ?? null,
        openSurface: async (req) => this.openSurface(req),
        setDockBadge: (req) =>
          this.setDockBadge(req.pluginDir, {
            count: req.count,
            ...(req.entrypointId ? { entrypointId: req.entrypointId } : {}),
          }),
      },
      permissionCheck: (dir, perm) => this.checkPluginPermission(dir, perm),
      onPluginActivity: (dir) => this.touchIdleTimer(dir),
    });
  }

  getEnvironment(): PluginHostEnvironment {
    return { ...this.environment };
  }

  setEnvironment(
    partial: Partial<Pick<PluginHostEnvironment, "language" | "theme" | "accent" | "onAccent">>,
    options?: { emit?: boolean },
  ): boolean {
    const prev = this.environment;
    const language =
      partial.language === "zh" || partial.language === "en"
        ? partial.language
        : prev.language;
    const theme =
      partial.theme === "light" || partial.theme === "dark"
        ? partial.theme
        : prev.theme;
    const themeChanged = theme !== prev.theme;
    const accent =
      typeof partial.accent === "string" && HEX_COLOR_RE.test(partial.accent)
        ? partial.accent.toLowerCase()
        : themeChanged
          ? theme === "light"
            ? "#006bd6"
            : "#00e5ff"
          : prev.accent;
    const onAccent =
      typeof partial.onAccent === "string" && HEX_COLOR_RE.test(partial.onAccent)
        ? partial.onAccent.toLowerCase()
        : themeChanged
          ? theme === "light"
            ? "#ffffff"
            : "#111111"
          : prev.onAccent;

    const next: PluginHostEnvironment = {
      language,
      locale: language === "zh" ? "zh-CN" : "en",
      platform: process.platform,
      arch: process.arch,
      theme,
      accent,
      onAccent,
    };
    if (sameHostEnvironment(prev, next)) return false;
    this.environment = next;
    this.environmentChangedHandler?.({ ...next });
    if (options?.emit !== false && this.started) {
      void this.dispatchEvent({
        topic: "app.environment_changed",
        payload: { ...next },
      }).catch(() => undefined);
    }
    return true;
  }

  async start(): Promise<void> {
    await this.hostRpc.ensureStarted();
    setPluginHookRpcInvoker(async (req) => {
      await this.ensurePluginStartedForEvent(req.pluginDir);
      const state = this.states.get(req.pluginDir);
      if (!state || state.connectedServerIds.length === 0) {
        throw new Error(`Plugin "${req.pluginDir}" has no connected MCP server for hook RPC.`);
      }
      const targetServerId = req.serverKey
        ? encodePluginMcpServerId(req.pluginDir, req.serverKey)
        : state.connectedServerIds[0]!;
      return mcpManager.sendCustomRequest(
        targetServerId,
        req.method,
        {
          event: req.event,
          payload: req.payload,
        } as unknown as JsonObject,
        req.timeoutMs,
        req.signal,
      );
    });
    this.started = true;
    await this.reloadFromDisk();
  }

  async shutdown(): Promise<void> {
    this.started = false;
    setPluginHookRpcInvoker(null);
    setPluginHookSources([]);
    this.browserInjectionsChangedHandler?.([]);
    await syncPluginBundledAssets([]);

    const dirs = [...this.states.keys()];
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        Promise.all(dirs.map((d) => this.stopPluginInternal(d, false))),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, SHUTDOWN_TIMEOUT_MS);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }

    for (const state of this.states.values()) {
      this.clearIdleTimer(state);
    }
    this.states.clear();
    await this.hostRpc.stop();
  }

  async reloadFromDisk(): Promise<PluginRuntimeSummary[]> {
    const registry = await readPluginsRegistry();
    const seen = new Set(registry.plugins.map((r) => r.dir));

    for (const dir of [...this.states.keys()]) {
      if (!seen.has(dir)) {
        await this.stopPluginInternal(dir, false);
        this.states.delete(dir);
      }
    }

    const linkedPaths: string[] = [];
    let registryDirty = false;

    for (const record of registry.plugins) {
      if (record.source === "linked") {
        linkedPaths.push(record.installPath);
      }

      const prev = this.states.get(record.dir);
      let bundle: LoadedPluginBundle | null = null;
      let loadError: string | undefined;
      try {
        bundle = await loadPluginBundle(record.installPath);
      } catch (err) {
        loadError = err instanceof Error ? err.message : String(err);
      }

      let missingSecrets: string[] = [];
      if (bundle && bundle.requiredSecrets.length > 0) {
        const resolved = await resolvePluginSecrets(
          record.dir,
          bundle.requiredSecrets,
        );
        missingSecrets = resolved.missing;
      }

      let status: PluginStatus = prev?.status ?? "stopped";
      let pendingDiff: string[] | undefined;

      if (loadError || !bundle) {
        status = "error";
      } else if (
        record.approvedBundleHash !== null &&
        bundle.bundleHash !== record.approvedBundleHash
      ) {
        record.bundleHash = bundle.bundleHash;
        record.enabled = false;
        registryDirty = true;
        status = "pending_approval";
        pendingDiff = this.buildPendingDiffLines(prev?.bundle ?? null, bundle);
      } else if (record.approvedBundleHash === null) {
        record.bundleHash = bundle.bundleHash;
        record.enabled = false;
        registryDirty = true;
        status = "pending_approval";
        pendingDiff = ["Plugin bundle has not been approved yet."];
      } else if (missingSecrets.length > 0) {
        if (record.enabled) {
          record.enabled = false;
          registryDirty = true;
        }
        status = "needs_setup";
      } else {
        if (status === "needs_setup" || status === "pending_approval" || status === "error") {
          status = "stopped";
        }
      }

      const keepBadges = status === "running";
      const nextState: ManagedPluginState = {
        record,
        bundle,
        ...(loadError ? { loadError, errorMessage: loadError } : {}),
        status,
        missingSecrets,
        connectedServerIds: prev?.connectedServerIds ?? [],
        idleTimer: prev?.idleTimer ?? null,
        ...(pendingDiff ? { pendingDiff } : {}),
        dockBadgeCount: keepBadges ? (prev?.dockBadgeCount ?? 0) : 0,
        dockEntrypointBadges: keepBadges
          ? new Map(prev?.dockEntrypointBadges ?? [])
          : new Map(),
      };
      this.states.set(record.dir, nextState);

      if (status === "needs_setup" || status === "pending_approval" || !record.enabled) {
        if (nextState.connectedServerIds.length > 0) {
          await this.stopPluginInternal(record.dir, false);
        }
      }
    }

    if (registryDirty) {
      await withPluginsWriteLock(async () => {
        await writePluginsRegistry(registry);
      });
    }

    setLinkedPluginPaths(linkedPaths);
    await this.syncDerivedSubsystems();

    // Auto-start resident & matching on_workspace plugins when started
    if (this.started) {
      for (const state of this.states.values()) {
        if (!this.isRunnable(state)) continue;
        const mode = resolveEffectiveActivation(
          state.bundle!,
          state.record.activationOverride,
        );
        if (mode === "resident") {
          void this.startPlugin(state.record.dir);
        } else if (
          mode === "on_workspace" &&
          this.workspaceMatches(state.record, this.activeWorkspaceId)
        ) {
          void this.startPlugin(state.record.dir);
        }
      }
    }

    this.broadcastRegistryChanged();
    return this.list();
  }

  list(): PluginRuntimeSummary[] {
    const callCounts = this.loadToolCallCounts();
    return [...this.states.values()]
      .map((s) => this.toSummary(s, callCounts))
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  getSummary(dir: string): PluginRuntimeSummary | null {
    const s = this.states.get(dir);
    return s ? this.toSummary(s, this.loadToolCallCounts()) : null;
  }

  async previewInstall(
    req: PluginInstallPreviewRequest,
  ): Promise<PluginInstallPreview> {
    return previewPluginInstall(req);
  }

  async commitInstall(
    req: PluginInstallCommitRequest,
  ): Promise<PluginRuntimeSummary> {
    const { record } = await commitPluginInstall(req);
    await this.reloadFromDisk();
    const summary = this.getSummary(record.dir);
    if (!summary) {
      throw new Error(`Installed plugin missing after reload: ${record.dir}`);
    }
    return summary;
  }

  async commitUpgrade(
    req: PluginUpgradeCommitRequest,
  ): Promise<PluginRuntimeSummary> {
    const prevState = this.requireState(req.dir);
    if (prevState.record.source === "bundled") {
      throw new Error("Built-in plugins are updated with Larry Agent.");
    }
    const wasRunning =
      prevState.status === "running" || prevState.status === "starting";
    // Stop running subprocesses and close plugin windows before swapping files on disk
    // so open handles on Windows do not block directory rename or cleanup.
    await this.stopPluginInternal(req.dir, false);
    let record: PluginInstallRecord;
    try {
      const res = await commitPluginUpgrade(req);
      record = res.record;
    } catch (err) {
      if (wasRunning && this.isRunnable(prevState)) {
        void this.startPlugin(req.dir);
      }
      throw err;
    }
    await this.reloadFromDisk();
    const nextState = this.states.get(record.dir);
    if (
      wasRunning &&
      nextState &&
      this.isRunnable(nextState) &&
      nextState.status === "stopped"
    ) {
      await this.startPlugin(record.dir);
    }
    const summary = this.getSummary(record.dir);
    if (!summary) {
      throw new Error(`Upgraded plugin missing after reload: ${record.dir}`);
    }
    return summary;
  }

  async uninstall(dir: string, purgeData = false): Promise<void> {
    const state = this.states.get(dir);
    const secretNames = state?.bundle?.requiredSecrets ?? [];
    await this.stopPluginInternal(dir, false);
    await uninstallPluginFromDisk(dir, { purgeData, secretNames });
    this.states.delete(dir);
    this.hostRpc.revokeToken(dir);
    await this.syncDerivedSubsystems();
    this.broadcastRegistryChanged();
  }

  async setEnabled(dir: string, enabled: boolean): Promise<PluginRuntimeSummary> {
    const state = this.requireState(dir);
    if (enabled) {
      if (state.status === "needs_setup") {
        throw new Error("Configure required secrets before enabling this plugin.");
      }
      if (state.status === "pending_approval") {
        throw new Error("Approve bundle changes before enabling this plugin.");
      }
    }

    await this.mutateRecord(dir, (rec) => {
      rec.enabled = enabled;
    });

    let startedOk = false;
    if (!enabled) {
      await this.stopPluginInternal(dir, true);
    } else if (state.bundle) {
      const mode = resolveEffectiveActivation(
        state.bundle,
        state.record.activationOverride,
      );
      if (
        mode === "resident" ||
        (mode === "on_workspace" &&
          this.workspaceMatches(state.record, this.activeWorkspaceId))
      ) {
        await this.startPlugin(dir);
        startedOk = state.status === "running";
      }
    }

    if (!startedOk) {
      await this.syncDerivedSubsystems();
      this.broadcastRegistryChanged();
    }
    return this.toSummary(state, this.loadToolCallCounts());
  }

  async startPlugin(dir: string): Promise<PluginRuntimeSummary> {
    const state = this.requireState(dir);
    if (!state.bundle) {
      throw new Error(state.loadError ?? `Plugin bundle could not be loaded: ${dir}`);
    }
    if (state.status === "needs_setup") {
      throw new Error("Required secrets are missing.");
    }
    if (state.status === "pending_approval") {
      throw new Error("Bundle changes must be approved before starting.");
    }
    if (state.status === "running" || state.status === "starting") {
      this.touchIdleTimer(dir);
      return this.toSummary(state, this.loadToolCallCounts());
    }

    if (!state.record.enabled) {
      await this.mutateRecord(dir, (rec) => {
        rec.enabled = true;
      });
    }

    this.setPluginStatus(state, "starting");

    try {
      const rpcUrl = await this.hostRpc.ensureStarted();
      const token = this.hostRpc.issueToken(dir);
      const dataDir = getPluginDataDir(dir);
      const { values: secretValues, missing } = await resolvePluginSecrets(
        dir,
        state.bundle.requiredSecrets,
      );
      if (missing.length > 0) {
        state.missingSecrets = missing;
        this.setPluginStatus(state, "needs_setup");
        throw new Error(`Missing required secrets: ${missing.join(", ")}`);
      }

      const templateVars: Record<string, string> = {
        PLUGIN_ROOT: state.bundle.rootDir,
        PLUGIN_DATA: dataDir,
        ...secretValues,
      };
      const env = this.getEnvironment();
      const hostEnv: Record<string, string> = {
        LARRY_HOST_RPC_URL: rpcUrl,
        LARRY_PLUGIN_TOKEN: token,
        LARRY_PLUGIN_DIR: dir,
        PLUGIN_ROOT: state.bundle.rootDir,
        PLUGIN_DATA: dataDir,
        LARRY_LANGUAGE: env.language,
        LARRY_LOCALE: env.locale,
        LARRY_PLATFORM: env.platform,
        LARRY_ARCH: env.arch,
        LARRY_THEME: env.theme,
        LARRY_ACCENT_COLOR: env.accent,
        LARRY_ON_ACCENT_COLOR: env.onAccent,
      };

      const connectedIds: string[] = [];
      for (const srv of state.bundle.mcpServers) {
        const serverId = encodePluginMcpServerId(dir, srv.key);
        const expanded = expandPluginTransport(srv.transport, templateVars, hostEnv);
        const runtime = await mcpManager.connectPluginServer({
          serverId,
          pluginDir: dir,
          serverKey: srv.key,
          name: `${state.bundle.manifest.displayName ?? dir}/${srv.key}`,
          transport: expanded,
          callbacks: {
            onStatusChange: (mcpStatus, errMsg) => {
              if (mcpStatus === "error") {
                this.setPluginStatus(state, "error", errMsg);
              } else if (mcpStatus === "connected" && state.status !== "running") {
                this.setPluginStatus(state, "running");
              }
            },
            onConnected: () => {
              if (state.connectedServerIds.includes(serverId)) {
                this.broadcastRegistryChanged();
              }
            },
            onToolActivity: () => {
              this.touchIdleTimer(dir);
            },
          },
        });
        connectedIds.push(serverId);
        if (runtime.status === "error") {
          throw new Error(runtime.errorMessage ?? `Failed to connect server ${srv.key}`);
        }
      }

      state.connectedServerIds = connectedIds;
      this.setPluginStatus(state, "running");
      this.touchIdleTimer(dir);
      await this.syncDerivedSubsystems();
      this.broadcastRegistryChanged();
      return this.toSummary(state, this.loadToolCallCounts());
    } catch (err) {
      this.setPluginStatus(
        state,
        "error",
        err instanceof Error ? err.message : String(err),
      );
      return this.toSummary(state, this.loadToolCallCounts());
    }
  }

  async stopPlugin(dir: string): Promise<PluginRuntimeSummary> {
    const state = this.requireState(dir);
    await this.stopPluginInternal(dir, true);
    return this.toSummary(state, this.loadToolCallCounts());
  }

  async restartPlugin(dir: string): Promise<PluginRuntimeSummary> {
    await this.stopPluginInternal(dir, false);
    return this.startPlugin(dir);
  }

  async setPermission(
    dir: string,
    permission: PluginPermission,
    decision: PluginPermissionDecision,
  ): Promise<PluginRuntimeSummary> {
    if (!isPluginPermission(permission) || !isPluginPermissionDecision(decision)) {
      throw new Error("Invalid plugin permission update.");
    }
    const state = this.requireState(dir);
    await this.mutateRecord(dir, (rec) => {
      rec.permissions[permission] = decision;
    });
    await this.syncDerivedSubsystems();
    this.broadcastRegistryChanged();
    return this.toSummary(state, this.loadToolCallCounts());
  }

  async setActivation(
    dir: string,
    activation: PluginActivationMode,
  ): Promise<PluginRuntimeSummary> {
    if (!isPluginActivationMode(activation)) {
      throw new Error(`Invalid activation mode: ${String(activation)}`);
    }
    const state = this.requireState(dir);
    await this.mutateRecord(dir, (rec) => {
      rec.activationOverride = activation;
    });
    if (state.status === "running") {
      this.touchIdleTimer(dir);
    } else if (this.isRunnable(state)) {
      if (
        activation === "resident" ||
        (activation === "on_workspace" &&
          this.workspaceMatches(state.record, this.activeWorkspaceId))
      ) {
        await this.startPlugin(dir);
      }
    }
    this.broadcastRegistryChanged();
    return this.toSummary(state, this.loadToolCallCounts());
  }

  async setLlmProvider(
    dir: string,
    providerId: string | null,
  ): Promise<PluginRuntimeSummary> {
    const state = this.requireState(dir);
    const cleaned = typeof providerId === "string" ? providerId.trim() : "";
    await this.mutateRecord(dir, (rec) => {
      if (cleaned) rec.llmProviderId = cleaned;
      else delete rec.llmProviderId;
    });
    this.broadcastRegistryChanged();
    return this.toSummary(state, this.loadToolCallCounts());
  }

  async setHookAllowFailClosed(
    dir: string,
    allowFailClosed: boolean,
  ): Promise<PluginRuntimeSummary> {
    const state = this.requireState(dir);
    await this.mutateRecord(dir, (rec) => {
      if (allowFailClosed) rec.hookAllowFailClosed = true;
      else delete rec.hookAllowFailClosed;
    });
    await this.syncDerivedSubsystems();
    this.broadcastRegistryChanged();
    return this.toSummary(state, this.loadToolCallCounts());
  }

  async approveUpdate(dir: string): Promise<PluginRuntimeSummary> {
    const state = this.requireState(dir);
    if (!state.bundle) {
      throw new Error("Plugin bundle cannot be loaded.");
    }
    const nextHash = state.bundle.bundleHash;
    await this.mutateRecord(dir, (rec) => {
      rec.bundleHash = nextHash;
      rec.approvedBundleHash = nextHash;
    });
    delete state.pendingDiff;
    state.status = state.missingSecrets.length > 0 ? "needs_setup" : "stopped";
    await this.syncDerivedSubsystems();
    this.broadcastStatusChanged(state);
    this.broadcastRegistryChanged();
    return this.toSummary(state, this.loadToolCallCounts());
  }

  async setSecret(
    dir: string,
    secretName: string,
    value: string,
  ): Promise<PluginRuntimeSummary> {
    const state = this.requireState(dir);
    if (!value.trim()) {
      // Blank preserves existing device value per security spec.
      return this.toSummary(state, this.loadToolCallCounts());
    }
    await writePluginSecret(dir, secretName, value);
    if (state.bundle) {
      const resolved = await resolvePluginSecrets(dir, state.bundle.requiredSecrets);
      state.missingSecrets = resolved.missing;
      if (state.missingSecrets.length === 0 && state.status === "needs_setup") {
        state.status = "stopped";
      }
    }
    this.broadcastStatusChanged(state);
    this.broadcastRegistryChanged();
    return this.toSummary(state, this.loadToolCallCounts());
  }

  async updateScope(
    dir: string,
    workspaceIds: string[],
  ): Promise<PluginRuntimeSummary> {
    const cleaned = [...new Set(workspaceIds.map((w) => w.trim()).filter(Boolean))];
    const state = this.requireState(dir);
    await this.mutateRecord(dir, (rec) => {
      if (cleaned.length > 0) rec.workspaceIds = cleaned;
      else delete rec.workspaceIds;
    });
    await this.syncDerivedSubsystems();
    if (state.bundle) {
      const mode = resolveEffectiveActivation(
        state.bundle,
        state.record.activationOverride,
      );
      if (mode === "on_workspace") {
        if (this.isRunnable(state) && this.workspaceMatches(state.record, this.activeWorkspaceId)) {
          await this.startPlugin(dir);
        } else if (state.status === "running") {
          await this.stopPluginInternal(dir, true);
        }
      }
    }
    this.broadcastRegistryChanged();
    return this.toSummary(state, this.loadToolCallCounts());
  }

  resetHookCircuit(dir: string, hookId?: string): PluginRuntimeSummary {
    const state = this.requireState(dir);
    resetPluginHookCircuit(dir, hookId);
    this.broadcastRegistryChanged();
    return this.toSummary(state, this.loadToolCallCounts());
  }

  setDockBadge(
    dir: string,
    req: PluginSetDockBadgeRequest,
  ): PluginSetDockBadgeResult {
    const state = this.requireState(dir);
    const count = normalizePluginDockBadgeCount(req.count);
    if (count === null) {
      throw new Error("Dock badge count must be a finite number.");
    }
    const entrypointId =
      typeof req.entrypointId === "string" ? req.entrypointId.trim() : "";

    let changed = false;
    if (entrypointId) {
      const prevHas = state.dockEntrypointBadges.has(entrypointId);
      const prevVal = state.dockEntrypointBadges.get(entrypointId);
      if (count === 0 && state.dockBadgeCount === 0) {
        if (prevHas) {
          state.dockEntrypointBadges.delete(entrypointId);
          changed = true;
        }
      } else if (!prevHas || prevVal !== count) {
        if (!prevHas && state.dockEntrypointBadges.size >= MAX_DOCK_BADGE_ENTRYPOINTS) {
          const oldestKey = state.dockEntrypointBadges.keys().next().value;
          if (oldestKey !== undefined) state.dockEntrypointBadges.delete(oldestKey);
        }
        state.dockEntrypointBadges.set(entrypointId, count);
        changed = true;
      }
    } else {
      if (state.dockBadgeCount !== count) {
        state.dockBadgeCount = count;
        changed = true;
      }
      if (count === 0) {
        for (const [epId, val] of [...state.dockEntrypointBadges.entries()]) {
          if (val === 0) {
            state.dockEntrypointBadges.delete(epId);
            changed = true;
          }
        }
      }
    }

    if (changed) {
      this.broadcastBadgeChanged(state);
    }
    return {
      ok: true,
      count,
      ...(entrypointId ? { entrypointId } : {}),
    };
  }

  async openSurface(req: PluginOpenSurfaceRequest): Promise<void> {
    if (!this.surfaceOpenHandler) {
      throw new Error("Plugin UI surface host is unavailable.");
    }
    const state = this.requireState(req.dir);
    if (state.status !== "running" && this.isRunnable(state)) {
      await this.startPlugin(req.dir);
    }
    const summary = this.toSummary(state, this.loadToolCallCounts());
    const match =
      (req.entrypointId
        ? summary.entrypoints.find((e) => e.id === req.entrypointId)
        : undefined) ??
      summary.entrypoints.find((e) => e.type === req.surfaceType) ??
      summary.entrypoints[0];

    if (!match) {
      throw new Error(
        `Plugin "${req.dir}" has no declared ${req.surfaceType} UI entrypoint.`,
      );
    }
    this.touchIdleTimer(req.dir);
    await this.surfaceOpenHandler({
      ...req,
      plugin: summary,
      entrypoint: match,
    });
  }

  async readAppResource(input: {
    pluginDir: string;
    serverId: string;
    resourceUri: string;
  }): Promise<McpAppResourcePayload> {
    const state = this.requireState(input.pluginDir);
    if (state.status !== "running" && this.isRunnable(state)) {
      await this.startPlugin(input.pluginDir);
    }
    if (!state.connectedServerIds.includes(input.serverId)) {
      throw new Error(
        `Server "${input.serverId}" does not belong to plugin "${input.pluginDir}".`,
      );
    }
    this.touchIdleTimer(input.pluginDir);
    const raw = await mcpManager.readResource(input.serverId, input.resourceUri);
    const snap = mcpManager.getPluginServerSnapshot(input.serverId);
    const ext = readMcpUiExtension(snap?.serverCapabilities);
    return buildMcpAppPayloadFromResource({
      pluginDir: input.pluginDir,
      serverId: input.serverId,
      resourceUri: input.resourceUri,
      resourceResult: raw,
      ...(ext?.scrollable !== undefined ? { scrollable: ext.scrollable } : {}),
      ...(ext?.hideFloatingComposer !== undefined
        ? { hideFloatingComposer: ext.hideFloatingComposer }
        : {}),
    });
  }

  async callAppTool(input: {
    pluginDir: string;
    serverId: string;
    toolName: string;
    arguments: JsonObject;
    meta?: Record<string, unknown>;
  }): Promise<unknown> {
    const state = this.requireState(input.pluginDir);
    if (!state.connectedServerIds.includes(input.serverId)) {
      throw new Error(
        `App server "${input.serverId}" is not owned by plugin "${input.pluginDir}".`,
      );
    }
    const inflight = this.appToolInflight.get(input.serverId) ?? 0;
    if (inflight >= MAX_APP_TOOL_CONCURRENCY) {
      throw new Error(
        `Exceeded max concurrent MCP App tool calls (${MAX_APP_TOOL_CONCURRENCY}) for server ${input.serverId}.`,
      );
    }
    this.appToolInflight.set(input.serverId, inflight + 1);
    this.touchIdleTimer(input.pluginDir);
    try {
      return await mcpManager.callTool(
        input.serverId,
        input.toolName,
        input.arguments,
        undefined,
        input.meta,
      );
    } finally {
      const next = (this.appToolInflight.get(input.serverId) ?? 1) - 1;
      if (next <= 0) this.appToolInflight.delete(input.serverId);
      else this.appToolInflight.set(input.serverId, next);
    }
  }

  async onWorkspaceActivated(workspaceId: string | null): Promise<void> {
    this.activeWorkspaceId = workspaceId;
    for (const state of this.states.values()) {
      if (!state.bundle) continue;
      const mode = resolveEffectiveActivation(
        state.bundle,
        state.record.activationOverride,
      );
      if (mode === "on_workspace") {
        if (this.isRunnable(state) && this.workspaceMatches(state.record, workspaceId)) {
          void this.startPlugin(state.record.dir);
        } else if (state.status === "running") {
          void this.stopPluginInternal(state.record.dir, true);
        }
      }
    }
    if (workspaceId) {
      await this.dispatchEvent({
        topic: "workspace.activated",
        workspaceId,
      });
    }
  }

  async dispatchEvent(event: PluginEvent): Promise<void> {
    for (const state of this.states.values()) {
      if (!this.isRunnable(state) || !state.bundle) continue;
      const subscribed = state.bundle.extension.events ?? [];
      if (!subscribed.includes(event.topic)) continue;
      if (
        event.workspaceId &&
        !this.workspaceMatches(state.record, event.workspaceId)
      ) {
        continue;
      }
      if (!matchesPluginEventFilter(state.bundle.extension, event)) {
        continue;
      }

      const mode = resolveEffectiveActivation(
        state.bundle,
        state.record.activationOverride,
      );
      if (state.status !== "running" && mode === "on_event") {
        await this.startPlugin(state.record.dir);
      }
      if (state.status !== "running") continue;

      this.touchIdleTimer(state.record.dir);
      for (const serverId of state.connectedServerIds) {
        await mcpManager
          .sendNotification(
            serverId,
            "notifications/larry/event",
            event as unknown as JsonObject,
          )
          .catch(() => undefined);
      }
    }
  }

  async dispatchEventToPlugin(
    pluginDir: string,
    event: PluginEvent,
  ): Promise<void> {
    const state = this.states.get(pluginDir);
    if (!state || !this.isRunnable(state) || !state.bundle) return;
    const subscribed = state.bundle.extension.events ?? [];
    if (!subscribed.includes(event.topic)) return;
    if (
      event.workspaceId &&
      !this.workspaceMatches(state.record, event.workspaceId)
    ) {
      return;
    }

    const mode = resolveEffectiveActivation(
      state.bundle,
      state.record.activationOverride,
    );
    if (state.status !== "running" && mode === "on_event") {
      await this.startPlugin(state.record.dir);
    }
    if (state.status !== "running") return;

    this.touchIdleTimer(state.record.dir);
    for (const serverId of state.connectedServerIds) {
      await mcpManager
        .sendNotification(
          serverId,
          "notifications/larry/event",
          event as unknown as JsonObject,
        )
        .catch(() => undefined);
    }
  }

  getActiveBrowserInjections(): PluginActiveBrowserInjection[] {
    const entries: PluginActiveBrowserInjection[] = [];
    for (const state of this.states.values()) {
      if (!this.isRunnable(state) || !state.bundle) continue;
      if (state.bundle.browserInjections.length === 0) continue;
      const declared = state.bundle.extension.permissions ?? [];
      if (
        !declared.includes("browser.inject") ||
        state.record.permissions["browser.inject"] !== "allow"
      ) {
        continue;
      }
      for (const inj of state.bundle.browserInjections) {
        entries.push({
          pluginDir: state.record.dir,
          id: inj.id,
          matches: [...inj.matches],
          scriptPath: inj.script,
          code: inj.code,
          sha256: inj.sha256,
          runAt: inj.runAt,
          world: inj.world,
        });
      }
    }
    return entries;
  }

  getPluginUrlScope(pluginDir: string): string[] {
    const state = this.states.get(pluginDir);
    if (!state?.bundle) return [];
    const patterns = new Set<string>();
    for (const u of state.bundle.extension.activationUrls ?? []) {
      patterns.add(u);
    }
    for (const inj of state.bundle.browserInjections) {
      for (const m of inj.matches) {
        patterns.add(m);
      }
    }
    return [...patterns];
  }

  hasAllowedPermission(
    pluginDir: string,
    permission: PluginPermission,
  ): boolean {
    const check = this.checkPluginPermission(pluginDir, permission);
    return check.declared && check.decision === "allow";
  }

  listCocoWakePlugins(): PluginCocoWakeOption[] {
    const out: PluginCocoWakeOption[] = [];
    for (const state of this.states.values()) {
      if (!state.record.enabled || !state.bundle) continue;
      if (state.status === "needs_setup" || state.status === "pending_approval") {
        continue;
      }
      const declared = state.bundle.extension.permissions ?? [];
      if (!declared.includes("coco.wake")) continue;
      const cocoCfg = state.bundle.extension.coco;
      out.push({
        dir: state.record.dir,
        name: state.record.name,
        displayName: state.bundle.manifest.displayName ?? state.record.name,
        description: cocoCfg?.description ?? state.bundle.manifest.description,
        ...(state.bundle.logoDataUri ? { logoDataUri: state.bundle.logoDataUri } : {}),
        status: state.status,
        permissionDecision: state.record.permissions["coco.wake"] ?? "deny",
        ...(cocoCfg?.contextTools?.length ? { contextTools: [...cocoCfg.contextTools] } : {}),
        ...(cocoCfg?.replyTool ? { hasReplyTool: true } : {}),
      });
    }
    return out.sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  async ensurePluginStartedForCoco(pluginDir: string): Promise<boolean> {
    const state = this.states.get(pluginDir);
    if (!state || !this.isRunnable(state) || !state.bundle) return false;
    if (state.status === "running") {
      this.touchIdleTimer(pluginDir);
      return true;
    }
    try {
      await this.startPlugin(pluginDir);
      return this.states.get(pluginDir)?.status === "running";
    } catch {
      return false;
    }
  }

  listPluginRegisteredTools(
    pluginDir: string,
  ): Array<{ name: string; registryName: string; description: string }> {
    const state = this.states.get(pluginDir);
    if (!state || state.connectedServerIds.length === 0) return [];
    const tools: Array<{ name: string; registryName: string; description: string }> = [];
    for (const serverId of state.connectedServerIds) {
      const snap = mcpManager.getPluginServerSnapshot(serverId);
      if (!snap) continue;
      for (const tool of snap.runtime.tools) {
        tools.push({
          name: tool.name,
          registryName: tool.registryName,
          description: tool.description,
        });
      }
    }
    return tools;
  }

  async sendCocoReplyToPlugin(
    pluginDir: string,
    req: PluginCocoReplyRequest,
    signal?: AbortSignal,
  ): Promise<PluginCocoReplyResult> {
    const state = this.states.get(pluginDir);
    if (!state || !this.isRunnable(state) || !state.bundle) {
      return { ok: false, error: `Plugin "${pluginDir}" is not installed or enabled.` };
    }
    const ready = await this.ensurePluginStartedForCoco(pluginDir);
    if (!ready || state.connectedServerIds.length === 0) {
      return { ok: false, error: `Plugin "${pluginDir}" is not connected.` };
    }

    const cocoCfg = state.bundle.extension.coco;
    const preferredServerId = cocoCfg?.serverKey
      ? encodePluginMcpServerId(pluginDir, cocoCfg.serverKey)
      : undefined;
    const targetServerId =
      preferredServerId && state.connectedServerIds.includes(preferredServerId)
        ? preferredServerId
        : state.connectedServerIds[0]!;

    const params: JsonObject = {
      conversationId: req.conversationId,
      text: req.text,
      ...(req.eventId ? { eventId: req.eventId } : {}),
      ...(req.event ? { event: req.event } : {}),
      ...(req.replyToMessageId ? { replyToMessageId: req.replyToMessageId } : {}),
      ...(req.sender ? { sender: req.sender as unknown as JsonObject } : {}),
      ...(req.metadata ? { metadata: req.metadata as JsonObject } : {}),
    };

    const callReplyToolFallback = async (): Promise<PluginCocoReplyResult | null> => {
      if (!cocoCfg?.replyTool) return null;
      this.touchIdleTimer(pluginDir);
      const toolResult = await mcpManager.callTool(
        targetServerId,
        cocoCfg.replyTool,
        params,
        signal,
        { "online.larryagent/caller": "coco" },
      );
      const textParts = toolResult.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n")
        .trim();
      if (toolResult.returnCode !== 0) {
        return {
          ok: false,
          error: textParts || `Plugin reply tool "${cocoCfg.replyTool}" failed.`,
        };
      }
      return {
        ok: true,
        ...(textParts ? { summary: textParts.slice(0, 500) } : {}),
      };
    };

    this.touchIdleTimer(pluginDir);
    try {
      const raw = await mcpManager.sendCustomRequest(
        targetServerId,
        "larry/coco.reply",
        params,
        30_000,
        signal,
      );
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        const rec = raw as Record<string, unknown>;
        if (rec.ok === false) {
          return {
            ok: false,
            error:
              typeof rec.error === "string" && rec.error.trim()
                ? rec.error.trim()
                : `Plugin "${pluginDir}" rejected the reply.`,
          };
        }
        return {
          ok: true,
          ...(typeof rec.deliveredMessageId === "string" && rec.deliveredMessageId.trim()
            ? { deliveredMessageId: rec.deliveredMessageId.trim() }
            : {}),
          ...(typeof rec.summary === "string" && rec.summary.trim()
            ? { summary: rec.summary.trim() }
            : {}),
        };
      }
      return { ok: true };
    } catch (err) {
      const fallback = await callReplyToolFallback().catch((fbErr) => ({
        ok: false as const,
        error: fbErr instanceof Error ? fbErr.message : String(fbErr),
      }));
      if (fallback) return fallback;
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async ensurePluginStartedForEvent(dir: string): Promise<void> {
    const state = this.states.get(dir);
    if (!state || !this.isRunnable(state) || !state.bundle) return;
    if (state.status === "running") {
      this.touchIdleTimer(dir);
      return;
    }
    const mode = resolveEffectiveActivation(
      state.bundle,
      state.record.activationOverride,
    );
    if (mode === "on_event" || mode === "on_demand") {
      await this.startPlugin(dir);
    }
  }

  private async stopPluginInternal(
    dir: string,
    emitStatus: boolean,
  ): Promise<void> {
    const state = this.states.get(dir);
    if (!state) return;
    this.clearIdleTimer(state);
    const hadBadges =
      state.dockBadgeCount > 0 || state.dockEntrypointBadges.size > 0;
    state.dockBadgeCount = 0;
    state.dockEntrypointBadges.clear();
    if (hadBadges && emitStatus) {
      this.broadcastBadgeChanged(state);
    }
    await this.surfaceCloseHandler?.(dir).catch(() => undefined);
    const ids = [...state.connectedServerIds];
    state.connectedServerIds = [];
    for (const serverId of ids) {
      await mcpManager.disconnectPluginServer(serverId).catch(() => undefined);
    }
    if (state.status === "running" || state.status === "starting") {
      state.status = "stopped";
      delete state.errorMessage;
      if (emitStatus) {
        this.broadcastStatusChanged(state);
      }
    }
  }

  private clearIdleTimer(state: ManagedPluginState): void {
    if (state.idleTimer) {
      clearTimeout(state.idleTimer);
      state.idleTimer = null;
    }
  }

  private touchIdleTimer(dir: string): void {
    const state = this.states.get(dir);
    if (!state || !state.bundle) return;
    this.clearIdleTimer(state);
    if (state.status !== "running") return;
    const mode = resolveEffectiveActivation(
      state.bundle,
      state.record.activationOverride,
    );
    if (mode !== "on_demand" && mode !== "on_event") return;
    const timer = setTimeout(() => {
      state.idleTimer = null;
      if (state.status === "running") {
        void this.stopPluginInternal(dir, true);
      }
    }, IDLE_RECLAIM_MS);
    timer.unref?.();
    state.idleTimer = timer;
  }

  private isRunnable(state: ManagedPluginState): boolean {
    return (
      state.record.enabled &&
      state.bundle !== null &&
      state.status !== "needs_setup" &&
      state.status !== "pending_approval"
    );
  }

  private workspaceMatches(
    record: PluginInstallRecord,
    workspaceId: string | null,
  ): boolean {
    const scopes = record.workspaceIds ?? [];
    if (scopes.length === 0) return true;
    return workspaceId !== null && scopes.includes(workspaceId);
  }

  private checkPluginPermission(
    pluginDir: string,
    permission: PluginPermission,
  ): {
    declared: boolean;
    decision: PluginPermissionDecision;
    workspaceIds: string[];
  } {
    const state = this.states.get(pluginDir);
    if (!state || !state.bundle || !this.isRunnable(state)) {
      return { declared: false, decision: "deny", workspaceIds: [] };
    }
    const declared = (state.bundle.extension.permissions ?? []).includes(permission);
    if (!declared) {
      return { declared: false, decision: "deny", workspaceIds: [] };
    }
    const decision = state.record.permissions[permission] ?? "deny";
    return {
      declared: true,
      decision,
      workspaceIds: state.record.workspaceIds ?? [],
    };
  }

  private async syncDerivedSubsystems(): Promise<void> {
    const activeAssetSources = [];
    const hookSources: PluginHookSourceEntry[] = [];

    for (const state of this.states.values()) {
      if (!this.isRunnable(state) || !state.bundle) continue;
      activeAssetSources.push({ record: state.record, bundle: state.bundle });

      if (state.bundle.hasHooksJson) {
        const declared = state.bundle.extension.permissions ?? [];
        const canObserve =
          declared.includes("hooks.observe") &&
          state.record.permissions["hooks.observe"] === "allow";
        const canIntercept =
          declared.includes("hooks.intercept") &&
          state.record.permissions["hooks.intercept"] === "allow";
        if (canObserve || canIntercept) {
          const rpcUrl = this.hostRpc.getUrl();
          hookSources.push({
            pluginDir: state.record.dir,
            rootDir: state.bundle.rootDir,
            dataDir: getPluginDataDir(state.record.dir),
            hooksPath: join(state.bundle.rootDir, "hooks.json"),
            canObserve,
            canIntercept,
            allowFailClosed: state.record.hookAllowFailClosed === true,
            ...(rpcUrl
              ? {
                  extraEnv: {
                    LARRY_HOST_RPC_URL: rpcUrl,
                    LARRY_PLUGIN_TOKEN: this.hostRpc.issueToken(state.record.dir),
                    LARRY_PLUGIN_DIR: state.record.dir,
                  },
                }
              : {}),
          });
        }
      }
    }

    setPluginHookSources(hookSources);
    this.browserInjectionsChangedHandler?.(this.getActiveBrowserInjections());
    await syncPluginBundledAssets(activeAssetSources);
  }

  private async mutateRecord(
    dir: string,
    mutator: (record: PluginInstallRecord) => void,
  ): Promise<void> {
    await withPluginsWriteLock(async () => {
      const registry = await readPluginsRegistry();
      const diskRecord = registry.plugins.find((p) => p.dir === dir);
      if (!diskRecord) throw new Error(`Unknown plugin: ${dir}`);
      mutator(diskRecord);
      await writePluginsRegistry(registry);
      const state = this.states.get(dir);
      if (state) {
        state.record = diskRecord;
      }
    });
  }

  private requireState(dir: string): ManagedPluginState {
    const state = this.states.get(dir);
    if (!state) throw new Error(`Unknown plugin: ${dir}`);
    return state;
  }

  private loadToolCallCounts(): Map<string, number> {
    try {
      return new Map(getToolStatsSummary().map((r) => [r.name, r.calls]));
    } catch {
      return new Map();
    }
  }

  private buildPendingDiffLines(
    prev: LoadedPluginBundle | null,
    next: LoadedPluginBundle,
  ): string[] {
    const lines: string[] = [];
    const prevPerms = new Set(prev?.extension.permissions ?? []);
    const nextPerms = next.extension.permissions ?? [];
    for (const p of nextPerms) {
      if (!prevPerms.has(p)) {
        lines.push(`+ la-plugin.json: permissions += ${p}`);
      }
    }
    if (next.hasHooksJson && (!prev || prev.hooksRawText !== next.hooksRawText)) {
      lines.push("+ hooks.json: hook handlers updated");
    }
    if (
      next.mcpServers.length !== (prev?.mcpServers.length ?? 0) ||
      next.mcpServers.some(
        (s, i) => prev?.mcpServers[i]?.key !== s.key,
      )
    ) {
      lines.push("~ mcp_config.json: MCP server configuration changed");
    }
    const prevInjById = new Map(
      (prev?.browserInjections ?? []).map((inj) => [inj.id, inj]),
    );
    const nextInjById = new Map(
      next.browserInjections.map((inj) => [inj.id, inj]),
    );
    for (const inj of next.browserInjections) {
      const old = prevInjById.get(inj.id);
      if (!old) {
        lines.push(
          `+ browserInjections: "${inj.id}" (${inj.script} -> ${inj.matches.join(", ")})`,
        );
      } else if (
        old.sha256 !== inj.sha256 ||
        old.script !== inj.script ||
        old.world !== inj.world ||
        old.runAt !== inj.runAt ||
        old.matches.join(",") !== inj.matches.join(",")
      ) {
        lines.push(
          `~ browserInjections: "${inj.id}" (${inj.script}) updated`,
        );
      }
    }
    for (const old of prev?.browserInjections ?? []) {
      if (!nextInjById.has(old.id)) {
        lines.push(`- browserInjections: "${old.id}" removed`);
      }
    }
    if (
      JSON.stringify(prev?.extension.coco ?? null) !==
      JSON.stringify(next.extension.coco ?? null)
    ) {
      lines.push("~ la-plugin.json: coco integration settings updated");
    }
    if (lines.length === 0) {
      lines.push("~ plugin manifest or configuration changed");
    }
    return lines;
  }

  private extractHooksForSummary(state: ManagedPluginState): PluginHookSummary[] {
    if (!state.bundle?.hooksRawText) return [];
    try {
      const parsed = parseHooksFile(JSON.parse(state.bundle.hooksRawText));
      const out: PluginHookSummary[] = [];
      for (const event of HOOK_EVENT_NAMES) {
        const groups = parsed.hooks[event] ?? [];
        groups.forEach((group, gi) => {
          group.hooks.forEach((handler, hi) => {
            const hookId = `plugin:${state.record.dir}:${event}:${gi}:${hi}`;
            const circuit = getPluginHookCircuitState(hookId);
            out.push({
              id:
                handler.type === "plugin_rpc" && handler.id
                  ? handler.id
                  : hookId,
              event,
              matcher: group.matcher ?? "*",
              type: handler.type,
              circuitOpen: circuit?.circuitOpen === true,
              failureCount: circuit?.failureCount ?? 0,
            });
          });
        });
      }
      return out;
    } catch {
      return [];
    }
  }

  private toSummary(
    state: ManagedPluginState,
    callCounts: Map<string, number>,
  ): PluginRuntimeSummary {
    const bundle = state.bundle;
    const defaultActivation: PluginActivationMode =
      bundle?.extension.activation ?? "on_demand";
    const activation =
      state.record.activationOverride ?? defaultActivation;

    const tools: PluginToolSummary[] = [];
    const entrypoints: PluginUiEntrypoint[] = [];
    const cspOrigins = new Set<string>(bundle?.cspOrigins ?? []);

    // Add declared BrowserWindow entrypoints from la-plugin.json
    for (const win of bundle?.extension.windows ?? []) {
      entrypoints.push({
        type: "window",
        id: win.id,
        title: win.title,
        entry: win.entry,
        ...(win.width !== undefined ? { width: win.width } : {}),
        ...(win.height !== undefined ? { height: win.height } : {}),
      });
    }

    // Add live MCP tools + MCP Apps UI entrypoints (dual-reading online.larryagent/ui & com.google.antigravity/ui)
    for (const serverId of state.connectedServerIds) {
      const snap = mcpManager.getPluginServerSnapshot(serverId);
      if (!snap) continue;

      const uiExt = readMcpUiExtension(snap.serverCapabilities);
      for (const ep of uiExt?.entrypoints ?? []) {
        entrypoints.push({
          type: ep.surface,
          id: ep.id,
          title: ep.title,
          serverId,
          ...(ep.toolName ? { toolName: ep.toolName } : {}),
          ...(ep.resourceUri ? { resourceUri: ep.resourceUri } : {}),
          ...(ep.scrollable !== undefined ? { scrollable: ep.scrollable } : {}),
          ...(ep.hideFloatingComposer !== undefined
            ? { hideFloatingComposer: ep.hideFloatingComposer }
            : {}),
        });
      }

      for (const tool of snap.runtime.tools) {
        const uiMeta = extractToolUiMeta(tool.meta);
        for (const o of uiMeta.cspOrigins ?? []) cspOrigins.add(o);
        tools.push({
          name: tool.name,
          serverId,
          registryName: tool.registryName,
          description: tool.description,
          defaultPermissionLevel: tool.defaultPermissionLevel,
          permissionLevel: resolvePermissionLevel(
            tool.registryName,
            tool.defaultPermissionLevel,
          ),
          callCount: callCounts.get(tool.registryName) ?? tool.callCount ?? 0,
          ...(uiMeta.resourceUri ? { uiResourceUri: uiMeta.resourceUri } : {}),
          ...(uiMeta.visibility ? { uiVisibility: uiMeta.visibility } : {}),
        });
        if (uiMeta.resourceUri) {
          entrypoints.push({
            type: "inline",
            id: `tool:${tool.name}`,
            title: tool.name,
            serverId,
            toolName: tool.name,
            resourceUri: uiMeta.resourceUri,
          });
        }
      }
    }

    const secrets: PluginSecretStatus[] = (bundle?.requiredSecrets ?? []).map(
      (name) => ({
        name,
        configured: !state.missingSecrets.includes(name),
      }),
    );

    const author = bundle ? formatBundleAuthor(bundle.manifest.author) : undefined;
    const dockEntrypointBadges =
      state.dockEntrypointBadges.size > 0
        ? Object.fromEntries(state.dockEntrypointBadges)
        : undefined;

    return {
      dir: state.record.dir,
      name: state.record.name,
      displayName: bundle?.manifest.displayName ?? state.record.name,
      version: bundle?.manifest.version ?? "0.0.0",
      description:
        bundle?.manifest.description ?? state.loadError ?? "(unavailable)",
      ...(author ? { author } : {}),
      ...(bundle?.manifest.homepage ? { homepage: bundle.manifest.homepage } : {}),
      ...(bundle?.logoDataUri ? { logoDataUri: bundle.logoDataUri } : {}),
      ...(bundle?.dockIcon ? { dockIcon: bundle.dockIcon } : {}),
      ...(state.dockBadgeCount > 0 ? { dockBadgeCount: state.dockBadgeCount } : {}),
      ...(dockEntrypointBadges ? { dockEntrypointBadges } : {}),
      source: state.record.source,
      installPath: state.record.installPath,
      dataDir: getPluginDataDir(state.record.dir),
      enabled: state.record.enabled,
      status: state.status,
      ...(state.errorMessage ? { errorMessage: state.errorMessage } : {}),
      activation,
      defaultActivation,
      llmProviderId: state.record.llmProviderId ?? null,
      workspaceIds: [...(state.record.workspaceIds ?? [])],
      bundleHash: state.record.bundleHash,
      approvedBundleHash: state.record.approvedBundleHash,
      ...(state.pendingDiff ? { pendingDiff: [...state.pendingDiff] } : {}),
      declaredPermissions: [...(bundle?.extension.permissions ?? [])],
      permissions: { ...state.record.permissions },
      hookAllowFailClosed: state.record.hookAllowFailClosed === true,
      secrets,
      tools,
      hooks: this.extractHooksForSummary(state),
      assets: [...(bundle?.assets ?? [])],
      entrypoints,
      ...(bundle && bundle.browserInjections.length > 0
        ? {
            browserInjections: bundle.browserInjections.map((inj) => ({
              id: inj.id,
              matches: [...inj.matches],
              script: inj.script,
              runAt: inj.runAt,
              world: inj.world,
              sha256: inj.sha256,
            })),
          }
        : {}),
      cspOrigins: [...cspOrigins].sort(),
      events: [...(bundle?.extension.events ?? [])],
    };
  }

  private setPluginStatus(
    state: ManagedPluginState,
    status: PluginStatus,
    errorMessage?: string,
    emit = true,
  ): void {
    const prevStatus = state.status;
    const prevError = state.errorMessage;
    state.status = status;
    if (errorMessage) state.errorMessage = errorMessage;
    else delete state.errorMessage;
    if (emit && (prevStatus !== state.status || prevError !== state.errorMessage)) {
      this.broadcastStatusChanged(state);
    }
  }

  private broadcastStatusChanged(state: ManagedPluginState): void {
    postNotification({
      eventName: "plugin/status_changed",
      params: {
        dir: state.record.dir,
        status: state.status,
        ...(state.errorMessage ? { errorMessage: state.errorMessage } : {}),
      },
      sender: this,
    });
  }

  private broadcastBadgeChanged(state: ManagedPluginState): void {
    const dockEntrypointBadges =
      state.dockEntrypointBadges.size > 0
        ? Object.fromEntries(state.dockEntrypointBadges)
        : undefined;
    const params: PluginDockBadgeEvent = {
      dir: state.record.dir,
      dockBadgeCount: state.dockBadgeCount,
      ...(dockEntrypointBadges ? { dockEntrypointBadges } : {}),
    };
    postNotification({
      eventName: "plugin/badge_changed",
      params,
      sender: this,
    });
  }

  private broadcastRegistryChanged(): void {
    postNotification({
      eventName: "plugin/registry_changed",
      params: { count: this.states.size },
      sender: this,
    });
  }
}

export const pluginRuntime = new PluginRuntime();
