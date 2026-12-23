export const PLUGIN_ACTIVATION_MODES = [
  "resident",
  "on_workspace",
  "on_demand",
  "on_event",
  "manual",
] as const;

export type PluginActivationMode = (typeof PLUGIN_ACTIVATION_MODES)[number];

export const PLUGIN_PERMISSIONS = [
  "memory.read",
  "memory.write",
  "session.read",
  "session.wake",
  "coco.wake",
  "tools.invoke",
  "llm.invoke",
  "hooks.observe",
  "hooks.intercept",
  "notify",
  "browser.inject",
] as const;

export type PluginPermission = (typeof PLUGIN_PERMISSIONS)[number];

export type PluginPermissionDecision = "allow" | "ask" | "deny";

export type PluginSource = "local" | "linked" | "archive" | "bundled";

export type PluginStatus =
  | "stopped"
  | "starting"
  | "running"
  | "error"
  | "needs_setup"
  | "pending_approval";

export type PluginManifest = {
  name?: string;
  displayName?: string;
  description: string;
  version?: string;
  author?: string | { name: string; url?: string };
  homepage?: string;
  repository?: string | { type: "git"; url: string };
  logo?: string;
  suggestedPrompts?: string[];
  disabled?: boolean;
};

export type PluginWindowConfig = {
  id: string;
  title: string;
  entry: string;
  width?: number;
  height?: number;
};

export type PluginBrowserInjectionRunAt = "document_idle" | "document_end";

export type PluginBrowserInjectionWorld = "main" | "isolated";

export type PluginBrowserInjectionConfig = {
  id: string;
  matches: string[];
  script: string;
  runAt?: PluginBrowserInjectionRunAt;
  world?: PluginBrowserInjectionWorld;
};

export type PluginBrowserInjectionSummary = {
  id: string;
  matches: string[];
  script: string;
  runAt: PluginBrowserInjectionRunAt;
  world: PluginBrowserInjectionWorld;
  sha256: string;
};

export type PluginActiveBrowserInjection = {
  pluginDir: string;
  id: string;
  matches: string[];
  scriptPath: string;
  code: string;
  sha256: string;
  runAt: PluginBrowserInjectionRunAt;
  world: PluginBrowserInjectionWorld;
};

export type PluginBrowserTabInfo = {
  sessionId: string;
  tabId: string;
  title: string;
  url: string;
  host: string;
  isActive: boolean;
  isLoading: boolean;
  injectedIds: string[];
};

export type PluginBrowserOpenRequest = {
  url: string;
  sessionId?: string;
  reuseHosts?: string[];
  reveal?: boolean;
  focus?: boolean;
};

export type PluginBrowserOpenResult = {
  ok: true;
  sessionId: string;
  tabId: string;
  url: string;
  reused: boolean;
  movedFromSessionId?: string;
};

export type PluginBrowserSendSignalRequest = {
  tabId?: string;
  sessionId?: string;
  injectionId: string;
  command: string;
  payload?: Record<string, unknown>;
  timeoutMs?: number;
};

export type PluginBrowserSendSignalResult = {
  ok: true;
  tabId: string;
  sessionId: string;
  result: unknown;
};

export type PluginEmbeddedBrowserAction =
  | "sync"
  | "reload"
  | "back"
  | "forward"
  | "devtools";

export type PluginEmbeddedBrowserViewportRequest = {
  pluginDir: string;
  visible: boolean;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  borderRadius?: number;
  url?: string;
  reuseHosts?: string[];
  action?: PluginEmbeddedBrowserAction;
};

export type PluginEmbeddedBrowserViewportResult = {
  ok: boolean;
  permissionRequired?: "browser.inject";
  error?: string;
  tabId?: string;
  url?: string;
  title?: string;
  loading?: boolean;
  visible?: boolean;
};

export type PluginThemedAssetPath =
  | string
  | {
      dark?: string;
      light?: string;
    };

export type PluginDockIconConfig =
  | string
  | {
      glass?: PluginThemedAssetPath;
      color?: PluginThemedAssetPath;
    };

export type PluginThemedDataUri = {
  dark: string;
  light: string;
};

export type PluginDockIconData = {
  /** Resting light-glass artwork (theme-aware dark/light data:image/ URIs). */
  glass?: PluginThemedDataUri;
  /** Hover/focus colorful artwork (theme-aware dark/light data:image/ URIs). */
  color?: PluginThemedDataUri;
};

export type PluginCocoExtensionConfig = {
  description?: string;
  replyTool?: string;
  contextTools?: string[];
  serverKey?: string;
};

export type LarryPluginExtension = {
  activation?: PluginActivationMode;
  permissions?: PluginPermission[];
  events?: string[];
  activationUrls?: string[];
  secrets?: string[];
  dockIcon?: PluginDockIconConfig;
  windows?: PluginWindowConfig[];
  browserInjections?: PluginBrowserInjectionConfig[];
  coco?: PluginCocoExtensionConfig;
};

export type PluginInstallRecord = {
  dir: string;
  name: string;
  enabled: boolean;
  source: PluginSource;
  installPath: string;
  bundleHash: string;
  approvedBundleHash: string | null;
  workspaceIds?: string[];
  activationOverride?: PluginActivationMode;
  llmProviderId?: string;
  permissions: Partial<Record<PluginPermission, PluginPermissionDecision>>;
  hookAllowFailClosed?: boolean;
};

export type PluginsRegistryFile = {
  version: 1;
  plugins: PluginInstallRecord[];
};

export type PluginEvent = {
  topic: string;
  payload?: Record<string, unknown>;
  workspaceId?: string;
  sessionId?: string;
};

export type PluginHostEnvironment = {
  language: "en" | "zh";
  locale: string;
  platform: NodeJS.Platform;
  arch: string;
  theme: "dark" | "light";
  accent: string;
  onAccent: string;
};

export type PluginLogLevel = "debug" | "info" | "warn" | "error";

export type PluginLogEntry = {
  pluginDir: string;
  level: PluginLogLevel;
  message: string;
  event?: string;
  data?: Record<string, unknown>;
};

export type PluginCallbackDeliveryStatus =
  | "started"
  | "injected_pending"
  | "recorded"
  | "duplicate";

export type PluginSessionCallbackRequest = {
  sessionId: string;
  event?: string;
  toolName?: string;
  callbackId?: string;
  toolCallId?: string;
  payload?: Record<string, unknown>;
  text?: string;
  isError?: boolean;
  trigger?: boolean;
};

export type PluginCallbackEvent = {
  pluginDir: string;
  sessionId: string;
  callbackId: string;
  event?: string;
  toolName?: string;
  toolCallId?: string;
  payload?: Record<string, unknown>;
  text?: string;
  isError: boolean;
  trigger: boolean;
  timestamp: number;
};

export type PluginSessionCallbackResult = {
  ok: true;
  sessionId: string;
  callbackId: string;
  delivery: PluginCallbackDeliveryStatus;
};

export type PluginCocoWakeUrgency = "immediate" | "heartbeat";

export type PluginCocoReplyHint = {
  supported: boolean;
  mode?: "optional" | "expected";
  conversationId: string;
  replyToMessageId?: string;
  senderName?: string;
  hints?: string;
};

export type PluginCocoContextHints = {
  tools?: string[];
  args?: Record<string, unknown>;
};

export type PluginCocoEmitEventRequest = {
  event?: string;
  eventId?: string;
  urgency?: PluginCocoWakeUrgency;
  title?: string;
  text?: string;
  payload?: Record<string, unknown>;
  reply?: PluginCocoReplyHint;
  contextHints?: PluginCocoContextHints;
};

export type PluginCocoWakeEvent = {
  pluginDir: string;
  event: string;
  eventId: string;
  urgency: PluginCocoWakeUrgency;
  title?: string;
  text?: string;
  payload?: Record<string, unknown>;
  reply?: PluginCocoReplyHint;
  contextHints?: PluginCocoContextHints;
  timestamp: number;
};

export type PluginCocoEmitEventDelivery =
  | "accepted"
  | "duplicate"
  | "ignored_disabled";

export type PluginCocoEmitEventResult = {
  ok: true;
  eventId: string;
  delivery: PluginCocoEmitEventDelivery;
};

export type PluginCocoReplyRequest = {
  conversationId: string;
  text: string;
  eventId?: string;
  event?: string;
  replyToMessageId?: string;
  sender?: {
    role: "coco";
    name: string;
  };
  metadata?: Record<string, unknown>;
};

export type PluginCocoReplyResult = {
  ok: boolean;
  deliveredMessageId?: string;
  summary?: string;
  error?: string;
};

export type PluginCocoWakeOption = {
  dir: string;
  name: string;
  displayName: string;
  description: string;
  logoDataUri?: string;
  status: PluginStatus;
  permissionDecision: PluginPermissionDecision;
  contextTools?: string[];
  hasReplyTool?: boolean;
};

export const PLUGIN_RPC_ERROR_CODES = {
  PERMISSION_DENIED: -32001,
  USER_REJECTED: -32002,
  INVALID_STATE: -32003,
} as const;

export type PluginRpcErrorCode =
  (typeof PLUGIN_RPC_ERROR_CODES)[keyof typeof PLUGIN_RPC_ERROR_CODES];

export type PluginBundledAssetKind = "skill" | "rule" | "knowledge" | "agent";

export type PluginBundledAsset = {
  kind: PluginBundledAssetKind;
  name: string;
  relativePath: string;
};

export type PluginUiEntrypointType = "inline" | "aux_pane" | "global" | "window";

export type PluginUiEntrypoint = {
  type: PluginUiEntrypointType;
  id: string;
  title: string;
  serverId?: string;
  toolName?: string;
  resourceUri?: string;
  scrollable?: boolean;
  hideFloatingComposer?: boolean;
  entry?: string;
  width?: number;
  height?: number;
};

export type PluginSecretStatus = {
  name: string;
  configured: boolean;
};

export type PluginHookSummary = {
  id: string;
  event: string;
  matcher: string;
  type: string;
  circuitOpen: boolean;
  failureCount: number;
};

export type PluginToolSummary = {
  name: string;
  serverId: string;
  registryName: string;
  description: string;
  permissionLevel: 0 | 1 | 2;
  defaultPermissionLevel: 0 | 1 | 2;
  callCount: number;
  uiResourceUri?: string;
  uiVisibility?: string[];
};

export type PluginRuntimeSummary = {
  dir: string;
  name: string;
  displayName: string;
  version: string;
  description: string;
  author?: string;
  homepage?: string;
  logoDataUri?: string;
  /** Optional Dock-only icon artwork (light-glass resting + colorful hover). */
  dockIcon?: PluginDockIconData;
  /** Current numeric Dock badge count for this plugin (0 or omitted = hidden). */
  dockBadgeCount?: number;
  /** Optional per-entrypoint Dock badge overrides (entrypointId -> non-negative integer). */
  dockEntrypointBadges?: Record<string, number>;
  source: PluginSource;
  installPath: string;
  dataDir: string;
  enabled: boolean;
  status: PluginStatus;
  errorMessage?: string;
  activation: PluginActivationMode;
  defaultActivation: PluginActivationMode;
  llmProviderId: string | null;
  workspaceIds: string[];
  bundleHash: string;
  approvedBundleHash: string | null;
  pendingDiff?: string[];
  declaredPermissions: PluginPermission[];
  permissions: Partial<Record<PluginPermission, PluginPermissionDecision>>;
  hookAllowFailClosed: boolean;
  secrets: PluginSecretStatus[];
  tools: PluginToolSummary[];
  hooks: PluginHookSummary[];
  assets: PluginBundledAsset[];
  entrypoints: PluginUiEntrypoint[];
  browserInjections?: PluginBrowserInjectionSummary[];
  cspOrigins: string[];
  events: string[];
};

export type PluginInstallPreviewRequest = {
  source: Exclude<PluginSource, "bundled">;
  sourcePath: string;
  /** When upgrading an existing plugin, skips self-conflict and validates identity match. */
  upgradeDir?: string;
};

export type PluginInstallPreview = {
  dir: string;
  name: string;
  displayName: string;
  version: string;
  description: string;
  logoDataUri?: string;
  source: Exclude<PluginSource, "bundled">;
  sourcePath: string;
  activation: PluginActivationMode;
  bundleHash: string;
  declaredPermissions: PluginPermission[];
  defaultPermissions: Partial<Record<PluginPermission, PluginPermissionDecision>>;
  requiredSecrets: string[];
  cspOrigins: string[];
  assets: PluginBundledAsset[];
  hookCount: number;
  mcpServerCount: number;
  entrypointTypes: PluginUiEntrypointType[];
  browserInjections?: PluginBrowserInjectionSummary[];
  conflictReason?: string;
};

export type PluginInstallCommitRequest = {
  source: Exclude<PluginSource, "bundled">;
  sourcePath: string;
  permissions?: Partial<Record<PluginPermission, PluginPermissionDecision>>;
  secrets?: Record<string, string>;
  workspaceIds?: string[];
  enabled?: boolean;
};

export type PluginUpgradeCommitRequest = {
  dir: string;
  source: Exclude<PluginSource, "bundled">;
  sourcePath: string;
  permissions?: Partial<Record<PluginPermission, PluginPermissionDecision>>;
  secrets?: Record<string, string>;
  enabled?: boolean;
};

export type OfficialPluginCatalogItem = {
  slug: string;
  name: string;
  summary: string;
  author: string;
  version: string;
  size: string;
  sizeBytes?: number;
  url: string;
  sha256?: string;
  iconUrl?: string;
  iconDataUri?: string;
  repoUrl?: string;
  updatedAt?: string;
};

export type OfficialPluginCatalogSnapshot = {
  items: OfficialPluginCatalogItem[];
  updatedAt: string | null;
  catalogHost: string;
  catalogPageUrl: string;
};

export type PreparedOfficialPluginInstall = {
  slug: string;
  stagePath: string;
  sha256: string;
  sha256Verified: boolean;
  sizeBytes: number;
  catalogHost: string;
  preview: PluginInstallPreview;
};

export function comparePluginVersions(a: string, b: string): number {
  const split = (v: string) =>
    String(v ?? "")
      .trim()
      .replace(/^v/i, "")
      .split(/[.+-]/)
      .map((part) => Number.parseInt(part, 10));
  const left = split(a);
  const right = split(b);
  const len = Math.max(left.length, right.length);
  for (let i = 0; i < len; i += 1) {
    const l = Number.isFinite(left[i] as number) ? (left[i] as number) : 0;
    const r = Number.isFinite(right[i] as number) ? (right[i] as number) : 0;
    if (l !== r) return l < r ? -1 : 1;
  }
  return 0;
}

export function findInstalledPluginForOfficial(
  item: Pick<OfficialPluginCatalogItem, "slug">,
  installed: readonly PluginRuntimeSummary[],
): PluginRuntimeSummary | null {
  const slugLower = item.slug.trim().toLowerCase();
  if (!slugLower) return null;
  return (
    installed.find(
      (p) =>
        p.dir.toLowerCase() === slugLower || p.name.toLowerCase() === slugLower,
    ) ?? null
  );
}

export function findOfficialPluginForInstalled(
  plugin: Pick<PluginRuntimeSummary, "dir" | "name">,
  official: readonly OfficialPluginCatalogItem[],
): OfficialPluginCatalogItem | null {
  const dirLower = plugin.dir.trim().toLowerCase();
  const nameLower = plugin.name.trim().toLowerCase();
  return (
    official.find((item) => {
      const slugLower = item.slug.trim().toLowerCase();
      return slugLower === dirLower || slugLower === nameLower;
    }) ?? null
  );
}

export type PluginOpenSurfaceRequest = {
  dir: string;
  surfaceType: "aux_pane" | "window" | "global";
  entrypointId?: string;
  toolArgs?: Record<string, unknown>;
};

export type PluginSetDockBadgeRequest = {
  count: number;
  entrypointId?: string;
};

export type PluginSetDockBadgeResult = {
  ok: true;
  count: number;
  entrypointId?: string;
};

export type PluginDockBadgeEvent = {
  dir: string;
  dockBadgeCount: number;
  dockEntrypointBadges?: Record<string, number>;
};

export type McpAppResourcePayload = {
  pluginDir: string;
  serverId: string;
  resourceUri: string;
  mimeType: string;
  html: string;
  cspHeader: string;
  allowedOrigins: string[];
  frameUrl?: string;
  scrollable?: boolean;
  hideFloatingComposer?: boolean;
};

export type PluginMcpExtensionUiEntrypoint = {
  id: string;
  title: string;
  surface: "aux_pane" | "global";
  toolName?: string;
  resourceUri?: string;
  scrollable?: boolean;
  hideFloatingComposer?: boolean;
};

export type McpAppUiExtension = {
  entrypoints?: PluginMcpExtensionUiEntrypoint[];
  scrollable?: boolean;
  hideFloatingComposer?: boolean;
};

export const PLUGIN_DEFAULT_PERMISSION_DECISIONS: Readonly<
  Record<PluginPermission, PluginPermissionDecision>
> = {
  "memory.read": "allow",
  "memory.write": "ask",
  "session.read": "allow",
  "session.wake": "ask",
  "coco.wake": "deny",
  "tools.invoke": "ask",
  "llm.invoke": "ask",
  "hooks.observe": "allow",
  "hooks.intercept": "deny",
  notify: "allow",
  "browser.inject": "deny",
};

export type PluginLlmContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string; detail?: "auto" | "low" | "high" } };

export type PluginLlmMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string | PluginLlmContentPart[] | null;
  name?: string;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: {
      name: string;
      arguments: string;
    };
  }>;
};

export type PluginLlmToolDefinition = {
  type: "function";
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
    strict?: boolean;
  };
};

export type PluginLlmResponseFormat =
  | { type: "json_object" }
  | {
      type: "json_schema";
      json_schema: {
        name: string;
        strict?: boolean;
        schema: Record<string, unknown>;
      };
    };

export type PluginLlmCompleteRequest = {
  messages: PluginLlmMessage[];
  tools?: PluginLlmToolDefinition[];
  responseFormat?: PluginLlmResponseFormat;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
};

export type PluginLlmToolCallResult = {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  argumentsRaw: string;
};

export type PluginLlmUsage = {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
};

/**
 * Opaque completion response returned to plugins.
 * Intentionally omits provider IDs, model names, endpoints, and credentials.
 */
export type PluginLlmCompleteResponse = {
  content: string;
  toolCalls?: PluginLlmToolCallResult[];
  usage?: PluginLlmUsage;
};

export function defaultPermissionsForDeclared(
  declared: readonly PluginPermission[],
): Partial<Record<PluginPermission, PluginPermissionDecision>> {
  const result: Partial<Record<PluginPermission, PluginPermissionDecision>> = {};
  for (const perm of declared) {
    result[perm] = PLUGIN_DEFAULT_PERMISSION_DECISIONS[perm];
  }
  return result;
}

export function isPluginPermission(value: unknown): value is PluginPermission {
  return (
    typeof value === "string" &&
    (PLUGIN_PERMISSIONS as readonly string[]).includes(value)
  );
}

export function isPluginActivationMode(
  value: unknown,
): value is PluginActivationMode {
  return (
    typeof value === "string" &&
    (PLUGIN_ACTIVATION_MODES as readonly string[]).includes(value)
  );
}

export function isPluginPermissionDecision(
  value: unknown,
): value is PluginPermissionDecision {
  return value === "allow" || value === "ask" || value === "deny";
}

export const PLUGIN_DOCK_BADGE_MAX = 999_999;

export function normalizePluginDockBadgeCount(value: unknown): number | null {
  if (value === null) return 0;
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value <= 0) return 0;
  return Math.min(PLUGIN_DOCK_BADGE_MAX, Math.floor(value));
}

export function encodePluginMcpServerId(pluginDir: string, serverKey: string): string {
  return `plugin_${pluginDir}_${serverKey}`;
}

export function encodePluginToolName(
  pluginDir: string,
  serverKey: string,
  toolName: string,
): string {
  return `plugin__${pluginDir}__${serverKey}__${toolName}`;
}

export function parsePluginToolName(
  registryName: string,
): { pluginDir: string; serverKey: string; toolName: string } | null {
  if (!registryName.startsWith("plugin__")) return null;
  const parts = registryName.split("__");
  if (parts.length < 4) return null;
  const pluginDir = parts[1];
  const serverKey = parts[2];
  const toolName = parts.slice(3).join("__");
  if (!pluginDir || !serverKey || !toolName) return null;
  return { pluginDir, serverKey, toolName };
}
