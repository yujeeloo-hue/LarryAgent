import {
  normalizePluginDockBadgeCount,
  parsePluginToolName,
  type PluginRuntimeSummary,
  type PluginToolSummary,
} from "../../../plugins/types.js";

export const LARRY_PLUGIN_LINK_EVENT = "larry:plugin-link";
export const LARRY_PLUGIN_CONTEXT_EVENT = "larry:plugin-model-context";
export const LARRY_PLUGIN_SEND_MESSAGE_EVENT = "larry:plugin-send-message";
export const LARRY_PLUGIN_OPEN_SURFACE_EVENT = "larry:plugin-open-surface";

export type PluginLinkEventDetail = {
  href: string;
};

export type PluginModelContextEventDetail = {
  id: string;
  pluginDir: string;
  label: string;
  content: string;
};

export type PluginSendMessageEventDetail = {
  pluginDir: string;
  text: string;
};

export type PluginOpenSurfaceEventDetail = {
  dir: string;
  surfaceType: "aux_pane" | "window" | "global";
  entrypointId?: string;
};

export type PluginToolUiMeta = {
  pluginDir: string;
  pluginDisplayName: string;
  serverId: string;
  toolName: string;
  registryName: string;
  resourceUri: string;
  visibility: string[];
  auxPaneEntrypointId?: string;
};

let cachedPlugins: PluginRuntimeSummary[] = [];
let toolMetaByRegistry = new Map<string, PluginToolUiMeta>();
let started = false;
let refreshInFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function rebuildIndex(plugins: PluginRuntimeSummary[]): void {
  cachedPlugins = plugins;
  const next = new Map<string, PluginToolUiMeta>();
  for (const plugin of plugins) {
    const auxEp = plugin.entrypoints.find((ep) => ep.type === "aux_pane");
    for (const tool of plugin.tools) {
      if (!tool.uiResourceUri) continue;
      next.set(tool.registryName, {
        pluginDir: plugin.dir,
        pluginDisplayName: plugin.displayName,
        serverId: tool.serverId,
        toolName: tool.name,
        registryName: tool.registryName,
        resourceUri: tool.uiResourceUri,
        visibility: tool.uiVisibility ?? ["model", "app"],
        ...(auxEp ? { auxPaneEntrypointId: auxEp.id } : {}),
      });
    }
  }
  toolMetaByRegistry = next;
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors.
    }
  }
}

export function setPluginUiRegistrySnapshot(plugins: PluginRuntimeSummary[]): void {
  rebuildIndex(plugins);
}

export function applyPluginBadgeEvent(params: unknown): boolean {
  if (!params || typeof params !== "object") return false;
  const raw = params as Record<string, unknown>;
  const dir = typeof raw.dir === "string" ? raw.dir.trim() : "";
  if (!dir) return false;
  const idx = cachedPlugins.findIndex((p) => p.dir === dir);
  if (idx === -1) return false;

  const nextCount = normalizePluginDockBadgeCount(raw.dockBadgeCount) ?? 0;
  let nextEntrypointBadges: Record<string, number> | undefined;
  if (raw.dockEntrypointBadges && typeof raw.dockEntrypointBadges === "object") {
    const cleaned: Record<string, number> = {};
    for (const [epId, val] of Object.entries(
      raw.dockEntrypointBadges as Record<string, unknown>,
    )) {
      const normalized = normalizePluginDockBadgeCount(val);
      if (epId.trim() && normalized !== null) {
        cleaned[epId.trim()] = normalized;
      }
    }
    if (Object.keys(cleaned).length > 0) {
      nextEntrypointBadges = cleaned;
    }
  }

  const prev = cachedPlugins[idx]!;
  const updated: PluginRuntimeSummary = { ...prev };
  if (nextCount > 0) updated.dockBadgeCount = nextCount;
  else delete updated.dockBadgeCount;
  if (nextEntrypointBadges) updated.dockEntrypointBadges = nextEntrypointBadges;
  else delete updated.dockEntrypointBadges;

  const nextPlugins = [...cachedPlugins];
  nextPlugins[idx] = updated;
  cachedPlugins = nextPlugins;

  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors.
    }
  }
  return true;
}

type PluginUiBridge = {
  listPlugins?: () => Promise<PluginRuntimeSummary[]>;
  onNotificationCenterEvent?: (
    handler: (payload: { eventName: string; params: unknown }) => void,
  ) => () => void;
};

function getPluginUiBridge(): PluginUiBridge | undefined {
  return (
    globalThis as unknown as {
      window?: { jellybot?: PluginUiBridge };
    }
  ).window?.jellybot;
}

export async function refreshPluginUiRegistry(): Promise<void> {
  if (refreshInFlight) {
    await refreshInFlight;
    return;
  }
  const bridge = getPluginUiBridge();
  if (typeof bridge?.listPlugins !== "function") return;
  const pending = bridge
    .listPlugins()
    .then((plugins: PluginRuntimeSummary[]) => {
      rebuildIndex(plugins);
    })
    .catch(() => {
      // Keep previous cache on transient errors.
    })
    .finally(() => {
      refreshInFlight = null;
    });
  refreshInFlight = pending;
  await pending;
}

export function ensurePluginUiRegistryStarted(): void {
  if (started) return;
  started = true;
  const bridge = getPluginUiBridge();
  if (typeof bridge?.onNotificationCenterEvent === "function") {
    bridge.onNotificationCenterEvent((payload) => {
      if (payload.eventName === "plugin/badge_changed") {
        applyPluginBadgeEvent(payload.params);
        return;
      }
      if (
        payload.eventName === "plugin/registry_changed" ||
        payload.eventName === "plugin/status_changed"
      ) {
        void refreshPluginUiRegistry();
      }
    });
  }
  void refreshPluginUiRegistry();
}

export function onPluginUiRegistryChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getCachedPlugins(): readonly PluginRuntimeSummary[] {
  return cachedPlugins;
}

export function getPluginToolUiMeta(registryName: string): PluginToolUiMeta | null {
  const direct = toolMetaByRegistry.get(registryName);
  if (direct) return direct;
  if (!registryName.startsWith("plugin__")) return null;
  const parsed = parsePluginToolName(registryName);
  if (!parsed) return null;
  const plugin = cachedPlugins.find((p) => p.dir === parsed.pluginDir);
  if (!plugin) return null;
  const tool: PluginToolSummary | undefined = plugin.tools.find(
    (tItem) => tItem.registryName === registryName || tItem.name === parsed.toolName,
  );
  if (!tool?.uiResourceUri) return null;
  const auxEp = plugin.entrypoints.find((ep) => ep.type === "aux_pane");
  return {
    pluginDir: plugin.dir,
    pluginDisplayName: plugin.displayName,
    serverId: tool.serverId,
    toolName: tool.name,
    registryName: tool.registryName,
    resourceUri: tool.uiResourceUri,
    visibility: tool.uiVisibility ?? ["model", "app"],
    ...(auxEp ? { auxPaneEntrypointId: auxEp.id } : {}),
  };
}

export function isPluginUiTool(registryName: string): boolean {
  return getPluginToolUiMeta(registryName) !== null;
}

export function dispatchPluginLink(href: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<PluginLinkEventDetail>(LARRY_PLUGIN_LINK_EVENT, {
      detail: { href },
    }),
  );
}

export function dispatchPluginModelContext(
  detail: PluginModelContextEventDetail,
): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<PluginModelContextEventDetail>(LARRY_PLUGIN_CONTEXT_EVENT, {
      detail,
    }),
  );
}

export function dispatchPluginSendMessage(
  detail: PluginSendMessageEventDetail,
): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<PluginSendMessageEventDetail>(LARRY_PLUGIN_SEND_MESSAGE_EVENT, {
      detail,
    }),
  );
}

export function dispatchPluginOpenSurface(
  detail: PluginOpenSurfaceEventDetail,
): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<PluginOpenSurfaceEventDetail>(LARRY_PLUGIN_OPEN_SURFACE_EVENT, {
      detail,
    }),
  );
}
