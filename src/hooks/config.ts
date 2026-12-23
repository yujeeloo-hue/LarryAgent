import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  computeHooksConfigHash,
  evaluateProjectTrustState,
  readHookTrustRecords,
} from "./trust.js";
import {
  HOOK_EVENT_NAMES,
  type HookAgentHandler,
  type HookCommandHandler,
  type HookConfigSource,
  type HookEventName,
  type HookHandlerConfig,
  type HookHttpHandler,
  type HookListEntry,
  type HookMatcherGroup,
  type HookPluginRpcHandler,
  type HookPromptHandler,
  type HooksByEvent,
  type HooksFileConfig,
  type HookSourceFileSummary,
} from "./types.js";
import { getPluginHookSources } from "./pluginHooks.js";

export function userHooksPath(userDataRoot: string): string {
  return join(userDataRoot, "hooks.json");
}

export function projectHooksPath(workspacePath: string): string {
  return join(workspacePath, ".larry", "hooks.json");
}

export function claudeProjectSettingsPath(workspacePath: string): string {
  return join(workspacePath, ".claude", "settings.json");
}

export function claudeLocalSettingsPath(workspacePath: string): string {
  return join(workspacePath, ".claude", "settings.local.json");
}

export function isHookEventName(value: string): value is HookEventName {
  return (HOOK_EVENT_NAMES as readonly string[]).includes(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeCommonFields(
  obj: Record<string, unknown>,
): Omit<HookCommandHandler, "type" | "command" | "async"> {
  const out: Omit<HookCommandHandler, "type" | "command" | "async"> = {};
  if (
    typeof obj.timeout === "number" &&
    Number.isFinite(obj.timeout) &&
    obj.timeout > 0
  ) {
    out.timeout = Math.floor(obj.timeout);
  }
  if (typeof obj.statusMessage === "string" && obj.statusMessage.trim()) {
    out.statusMessage = obj.statusMessage.trim();
  }
  if (typeof obj.if === "string" && obj.if.trim()) {
    out.if = obj.if.trim();
  }
  if (obj.failClosed === true || obj.onFailure === "block") {
    out.failClosed = true;
  }
  if (obj.once === true) {
    out.once = true;
  }
  if (obj.enabled === false) {
    out.enabled = false;
  }
  return out;
}

export function normalizeHookHandler(raw: unknown): HookHandlerConfig | null {
  if (!isRecord(raw)) return null;
  const type = typeof raw.type === "string" ? raw.type.trim() : "";
  const common = normalizeCommonFields(raw);

  if (type === "command") {
    if (typeof raw.command !== "string" || !raw.command.trim()) return null;
    const handler: HookCommandHandler = {
      ...common,
      type: "command",
      command: raw.command.trim(),
      ...(raw.async === true ? { async: true } : {}),
    };
    return handler;
  }

  if (type === "http") {
    if (typeof raw.url !== "string" || !raw.url.trim()) return null;
    let headers: Record<string, string> | undefined;
    if (isRecord(raw.headers)) {
      const cleaned: Record<string, string> = {};
      for (const [k, v] of Object.entries(raw.headers)) {
        const key = k.trim();
        if (key && typeof v === "string") cleaned[key] = v;
      }
      if (Object.keys(cleaned).length > 0) headers = cleaned;
    }
    let allowedEnvVars: string[] | undefined;
    if (Array.isArray(raw.allowedEnvVars)) {
      const list = raw.allowedEnvVars
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        .map((v) => v.trim());
      if (list.length > 0) allowedEnvVars = [...new Set(list)];
    }
    const handler: HookHttpHandler = {
      ...common,
      type: "http",
      url: raw.url.trim(),
      ...(headers ? { headers } : {}),
      ...(allowedEnvVars ? { allowedEnvVars } : {}),
      ...(raw.async === true ? { async: true } : {}),
    };
    return handler;
  }

  if (type === "prompt") {
    if (typeof raw.prompt !== "string" || !raw.prompt.trim()) return null;
    const handler: HookPromptHandler = {
      ...common,
      type: "prompt",
      prompt: raw.prompt.trim(),
      ...(typeof raw.model === "string" && raw.model.trim()
        ? { model: raw.model.trim() }
        : {}),
    };
    return handler;
  }

  if (type === "agent") {
    if (typeof raw.prompt !== "string" || !raw.prompt.trim()) return null;
    const handler: HookAgentHandler = {
      ...common,
      type: "agent",
      prompt: raw.prompt.trim(),
      ...(typeof raw.model === "string" && raw.model.trim()
        ? { model: raw.model.trim() }
        : {}),
    };
    return handler;
  }

  if (type === "plugin_rpc") {
    const handler: HookPluginRpcHandler = {
      ...common,
      type: "plugin_rpc",
      ...(typeof raw.id === "string" && raw.id.trim()
        ? { id: raw.id.trim() }
        : {}),
      ...(typeof raw.method === "string" && raw.method.trim()
        ? { method: raw.method.trim() }
        : {}),
      ...(typeof raw.serverKey === "string" && raw.serverKey.trim()
        ? { serverKey: raw.serverKey.trim() }
        : {}),
    };
    return handler;
  }

  return null;
}

export function normalizeMatcherGroup(raw: unknown): HookMatcherGroup | null {
  if (!isRecord(raw)) return null;
  if (!Array.isArray(raw.hooks)) return null;
  const hooks: HookHandlerConfig[] = [];
  for (const item of raw.hooks) {
    const normalized = normalizeHookHandler(item);
    if (normalized) hooks.push(normalized);
  }
  if (hooks.length === 0) return null;
  const group: HookMatcherGroup = {
    ...(typeof raw.matcher === "string" && raw.matcher.trim()
      ? { matcher: raw.matcher.trim() }
      : {}),
    ...(typeof raw.if === "string" && raw.if.trim()
      ? { if: raw.if.trim() }
      : {}),
    ...(raw.enabled === false ? { enabled: false } : {}),
    hooks,
  };
  return group;
}

export function emptyHooksFileConfig(): HooksFileConfig {
  return { hooks: {} };
}

export function parseHooksFile(raw: unknown): HooksFileConfig {
  if (!isRecord(raw)) return emptyHooksFileConfig();
  const disableAllHooks = raw.disableAllHooks === true;
  const hooks: HooksByEvent = {};
  const hooksRaw = raw.hooks;
  if (isRecord(hooksRaw)) {
    for (const [key, value] of Object.entries(hooksRaw)) {
      if (!isHookEventName(key)) continue;
      if (!Array.isArray(value)) continue;
      const groups: HookMatcherGroup[] = [];
      for (const item of value) {
        const group = normalizeMatcherGroup(item);
        if (group) groups.push(group);
      }
      if (groups.length > 0) hooks[key] = groups;
    }
  }
  return {
    ...(disableAllHooks ? { disableAllHooks: true } : {}),
    hooks,
  };
}

export function countHookGroupsAndHandlers(config: HooksFileConfig): {
  groupCount: number;
  handlerCount: number;
} {
  let groupCount = 0;
  let handlerCount = 0;
  for (const event of HOOK_EVENT_NAMES) {
    const groups = config.hooks[event] ?? [];
    groupCount += groups.length;
    for (const group of groups) {
      handlerCount += group.hooks.length;
    }
  }
  return { groupCount, handlerCount };
}

async function readHooksSourceFile(
  filePath: string,
): Promise<{ exists: boolean; config: HooksFileConfig; parseError?: string }> {
  if (!filePath || !existsSync(filePath)) {
    return { exists: false, config: emptyHooksFileConfig() };
  }
  try {
    const text = await readFile(filePath, "utf8");
    const parsed: unknown = JSON.parse(text);
    return { exists: true, config: parseHooksFile(parsed) };
  } catch (err) {
    return {
      exists: true,
      config: emptyHooksFileConfig(),
      parseError: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function saveHooksFile(
  filePath: string,
  rawConfig: unknown,
): Promise<HooksFileConfig> {
  const normalized = parseHooksFile(rawConfig);
  const serialized: Record<string, unknown> = {
    ...(normalized.disableAllHooks ? { disableAllHooks: true } : {}),
    hooks: normalized.hooks,
  };
  await mkdir(dirname(filePath), { recursive: true });
  const temp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, `${JSON.stringify(serialized, null, 2)}\n`, "utf8");
  await rename(temp, filePath);
  return normalized;
}

export type ResolvedHookHandlerItem = {
  id: string;
  event: HookEventName;
  source: HookConfigSource;
  filePath: string;
  trusted: boolean;
  enabled: boolean;
  matcher?: string;
  groupIf?: string;
  handler: HookHandlerConfig;
  pluginDir?: string;
  canObserve?: boolean;
  canIntercept?: boolean;
  allowFailClosed?: boolean;
  pluginEnv?: Record<string, string>;
};

export type LoadedHookConfigs = {
  workspacePath: string;
  disableAllHooks: boolean;
  sources: HookSourceFileSummary[];
  userConfig: HooksFileConfig;
  projectConfig: HooksFileConfig;
  byEvent: Map<HookEventName, ResolvedHookHandlerItem[]>;
};

export async function loadHookConfigs(input: {
  userDataRoot: string;
  workspacePath: string;
}): Promise<LoadedHookConfigs> {
  const workspacePath = input.workspacePath.trim();
  const userPath = userHooksPath(input.userDataRoot);
  const projectPath = workspacePath ? projectHooksPath(workspacePath) : "";
  const claudeProjectPath = workspacePath
    ? claudeProjectSettingsPath(workspacePath)
    : "";
  const claudeLocalPath = workspacePath
    ? claudeLocalSettingsPath(workspacePath)
    : "";

  const trustRecords = await readHookTrustRecords(input.userDataRoot);

  const sourceSpecs: Array<{
    source: HookConfigSource;
    path: string;
    editable: boolean;
  }> = [{ source: "user", path: userPath, editable: true }];

  if (workspacePath) {
    sourceSpecs.push(
      { source: "project", path: projectPath, editable: true },
      { source: "claude_project", path: claudeProjectPath, editable: false },
      { source: "claude_local", path: claudeLocalPath, editable: false },
    );
  }

  const sources: HookSourceFileSummary[] = [];
  for (const spec of sourceSpecs) {
    const read = await readHooksSourceFile(spec.path);
    const { groupCount, handlerCount } = countHookGroupsAndHandlers(read.config);
    const sha256 = computeHooksConfigHash(read.config);
    const trustState =
      spec.source === "user"
        ? "implicit"
        : evaluateProjectTrustState({
            records: trustRecords,
            workspacePath,
            filePath: spec.path,
            sha256,
            handlerCount,
          });
    sources.push({
      source: spec.source,
      path: spec.path,
      exists: read.exists,
      editable: spec.editable,
      trustState,
      sha256,
      disableAllHooks: read.config.disableAllHooks === true,
      groupCount,
      handlerCount,
      ...(read.parseError ? { parseError: read.parseError } : {}),
      config: read.config,
    });
  }

  const userSummary = sources[0]!;
  const projectSummary = sources.find((s) => s.source === "project");

  const disableAllHooks = sources.some(
    (s) =>
      s.disableAllHooks &&
      (s.source === "user" || s.trustState === "trusted"),
  );

  const pluginLoadedSources: Array<{
    pluginDir: string;
    filePath: string;
    canObserve: boolean;
    canIntercept: boolean;
    allowFailClosed: boolean;
    pluginEnv: Record<string, string>;
    config: HooksFileConfig;
  }> = [];
  for (const ps of getPluginHookSources()) {
    const read = await readHooksSourceFile(ps.hooksPath);
    if (!read.exists || read.parseError) continue;
    pluginLoadedSources.push({
      pluginDir: ps.pluginDir,
      filePath: ps.hooksPath,
      canObserve: ps.canObserve,
      canIntercept: ps.canIntercept,
      allowFailClosed: ps.allowFailClosed,
      pluginEnv: {
        PLUGIN_ROOT: ps.rootDir,
        PLUGIN_DATA: ps.dataDir,
        ...(ps.extraEnv ?? {}),
      },
      config: read.config,
    });
  }

  const byEvent = new Map<HookEventName, ResolvedHookHandlerItem[]>();
  for (const event of HOOK_EVENT_NAMES) {
    const items: ResolvedHookHandlerItem[] = [];
    for (const summary of sources) {
      const trusted =
        summary.source === "user" ||
        summary.trustState === "trusted" ||
        summary.trustState === "implicit";
      const groups = summary.config.hooks[event] ?? [];
      groups.forEach((group, groupIndex) => {
        group.hooks.forEach((handler, handlerIndex) => {
          const enabled =
            !disableAllHooks &&
            !summary.disableAllHooks &&
            group.enabled !== false &&
            handler.enabled !== false;
          items.push({
            id: `${summary.source}:${event}:${groupIndex}:${handlerIndex}`,
            event,
            source: summary.source,
            filePath: summary.path,
            trusted,
            enabled,
            ...(group.matcher ? { matcher: group.matcher } : {}),
            ...(group.if ? { groupIf: group.if } : {}),
            handler,
          });
        });
      });
    }
    // Plugin hooks always run AFTER user/project hooks (monotonic narrowing).
    for (const ps of pluginLoadedSources) {
      const groups = ps.config.hooks[event] ?? [];
      groups.forEach((group, groupIndex) => {
        group.hooks.forEach((handler, handlerIndex) => {
          const enabled =
            !disableAllHooks &&
            !ps.config.disableAllHooks &&
            group.enabled !== false &&
            handler.enabled !== false;
          items.push({
            id: `plugin:${ps.pluginDir}:${event}:${groupIndex}:${handlerIndex}`,
            event,
            source: "plugin",
            filePath: ps.filePath,
            trusted: true,
            enabled,
            ...(group.matcher ? { matcher: group.matcher } : {}),
            ...(group.if ? { groupIf: group.if } : {}),
            handler,
            pluginDir: ps.pluginDir,
            canObserve: ps.canObserve,
            canIntercept: ps.canIntercept,
            allowFailClosed: ps.allowFailClosed,
            pluginEnv: ps.pluginEnv,
          });
        });
      });
    }
    if (items.length > 0) byEvent.set(event, items);
  }

  return {
    workspacePath,
    disableAllHooks,
    sources,
    userConfig: userSummary.config,
    projectConfig: projectSummary?.config ?? emptyHooksFileConfig(),
    byEvent,
  };
}

export function loadedHooksAsListEntries(
  loaded: LoadedHookConfigs,
): HookListEntry[] {
  const entries: HookListEntry[] = [];
  for (const event of HOOK_EVENT_NAMES) {
    for (const item of loaded.byEvent.get(event) ?? []) {
      const effectiveIf = item.handler.if ?? item.groupIf;
      entries.push({
        id: item.id,
        event: item.event,
        source: item.source,
        filePath: item.filePath,
        trusted: item.trusted,
        enabled: item.enabled,
        ...(item.matcher ? { matcher: item.matcher } : {}),
        ...(effectiveIf ? { if: effectiveIf } : {}),
        handler: item.handler,
      });
    }
  }
  return entries;
}
