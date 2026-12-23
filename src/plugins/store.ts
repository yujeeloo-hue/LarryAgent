import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  isPluginActivationMode,
  isPluginPermission,
  isPluginPermissionDecision,
  type PluginInstallRecord,
  type PluginPermission,
  type PluginPermissionDecision,
  type PluginSource,
  type PluginsRegistryFile,
} from "./types.js";

export const PLUGINS_REGISTRY_FILENAME = "plugins.json";
export const PLUGINS_DIR_NAME = "plugins";
export const PLUGIN_DATA_DIR_NAME = "plugin-data";

let appDataRoot: string | null = null;
let writeQueue: Promise<unknown> = Promise.resolve();

export function configurePluginsRoot(root: string): void {
  appDataRoot = root;
}

export function getPluginsAppDataRoot(): string {
  if (!appDataRoot) {
    throw new Error("Plugins root is not configured");
  }
  return appDataRoot;
}

export function getPluginsRegistryPath(): string {
  return join(getPluginsAppDataRoot(), PLUGINS_REGISTRY_FILENAME);
}

export function getPluginsInstallRoot(): string {
  return join(getPluginsAppDataRoot(), PLUGINS_DIR_NAME);
}

export function getPluginDataDir(pluginDir: string): string {
  return join(getPluginsAppDataRoot(), PLUGIN_DATA_DIR_NAME, pluginDir);
}

export function withPluginsWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = writeQueue.then(fn, fn);
  writeQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPluginSource(value: unknown): value is PluginSource {
  return (
    value === "local" ||
    value === "linked" ||
    value === "archive" ||
    value === "bundled"
  );
}

function normalizeRecord(raw: unknown): PluginInstallRecord | null {
  if (!isRecord(raw)) return null;
  const dir = typeof raw.dir === "string" ? raw.dir.trim() : "";
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  const installPath =
    typeof raw.installPath === "string" ? raw.installPath.trim() : "";
  const bundleHash =
    typeof raw.bundleHash === "string" ? raw.bundleHash.trim() : "";
  if (!dir || !name || !installPath || !isPluginSource(raw.source)) {
    return null;
  }

  const permissions: Partial<Record<PluginPermission, PluginPermissionDecision>> =
    {};
  if (isRecord(raw.permissions)) {
    for (const [key, val] of Object.entries(raw.permissions)) {
      if (isPluginPermission(key) && isPluginPermissionDecision(val)) {
        permissions[key] = val;
      }
    }
  }

  const workspaceIds = Array.isArray(raw.workspaceIds)
    ? raw.workspaceIds
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        .map((v) => v.trim())
    : undefined;

  const approvedBundleHash =
    typeof raw.approvedBundleHash === "string"
      ? raw.approvedBundleHash
      : null;

  const llmProviderId =
    typeof raw.llmProviderId === "string" && raw.llmProviderId.trim()
      ? raw.llmProviderId.trim()
      : undefined;

  const record: PluginInstallRecord = {
    dir,
    name,
    enabled: raw.enabled === true,
    source: raw.source,
    installPath,
    bundleHash,
    approvedBundleHash,
    permissions,
    ...(workspaceIds && workspaceIds.length > 0 ? { workspaceIds } : {}),
    ...(isPluginActivationMode(raw.activationOverride)
      ? { activationOverride: raw.activationOverride }
      : {}),
    ...(llmProviderId ? { llmProviderId } : {}),
    ...(raw.hookAllowFailClosed === true ? { hookAllowFailClosed: true } : {}),
  };

  return record;
}

export async function readPluginsRegistry(): Promise<PluginsRegistryFile> {
  const path = getPluginsRegistryPath();
  try {
    const text = await readFile(path, "utf8");
    const parsed = JSON.parse(text) as unknown;
    if (!isRecord(parsed) || !Array.isArray(parsed.plugins)) {
      return { version: 1, plugins: [] };
    }
    const plugins: PluginInstallRecord[] = [];
    const seen = new Set<string>();
    for (const entry of parsed.plugins) {
      const normalized = normalizeRecord(entry);
      if (!normalized || seen.has(normalized.dir)) continue;
      seen.add(normalized.dir);
      plugins.push(normalized);
    }
    return { version: 1, plugins };
  } catch {
    return { version: 1, plugins: [] };
  }
}

export async function writePluginsRegistry(
  registry: PluginsRegistryFile,
): Promise<void> {
  const root = getPluginsAppDataRoot();
  await mkdir(root, { recursive: true });
  const target = getPluginsRegistryPath();
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, `${JSON.stringify(registry, null, 2)}\n`, "utf8");
  await rename(temp, target);
}
