import { matchesActivationUrl } from "../../plugins/manifest.js";
import type { PluginActiveBrowserInjection } from "../../plugins/types.js";
import type {
  BrowserTabPluginCommandResultPayload,
  BrowserTabPluginSignalPayload,
} from "../../shared/browser.js";

const MAX_PLUGIN_SIGNAL_JSON_BYTES = 64 * 1024;
const MAX_PLUGIN_COMMAND_RESULT_JSON_BYTES = 256 * 1024;
const MAX_KIND_LENGTH = 64;
const MAX_TEXT_LENGTH = 2048;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clampString(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function parseHttpUrl(raw: string): URL | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!parsed.hostname) return null;
    return parsed;
  } catch {
    return null;
  }
}

function sanitizeJsonValue(raw: unknown, maxBytes: number): unknown {
  if (raw === undefined) return undefined;
  try {
    const serialized = JSON.stringify(raw);
    if (serialized === undefined) return undefined;
    if (Buffer.byteLength(serialized, "utf8") > maxBytes) {
      return undefined;
    }
    return JSON.parse(serialized) as unknown;
  } catch {
    return undefined;
  }
}

export function parseBrowserTabPluginSignalPayload(
  raw: unknown,
): (BrowserTabPluginSignalPayload & { host: string }) | null {
  if (!isRecord(raw)) return null;
  const pluginDir = clampString(raw.pluginDir, 128);
  const injectionId = clampString(raw.injectionId, 64);
  const kind = clampString(raw.kind, MAX_KIND_LENGTH);
  if (!pluginDir || !injectionId || !kind) return null;

  const parsedUrl = parseHttpUrl(clampString(raw.url, MAX_TEXT_LENGTH));
  const parsedOrigin = parseHttpUrl(clampString(raw.origin, MAX_TEXT_LENGTH));
  const effectiveUrl = parsedUrl ?? parsedOrigin;
  if (!effectiveUrl) return null;

  const data =
    raw.data !== undefined
      ? sanitizeJsonValue(raw.data, MAX_PLUGIN_SIGNAL_JSON_BYTES)
      : undefined;
  // Drop oversized non-undefined payloads rather than silently sending undefined.
  if (raw.data !== undefined && data === undefined) {
    return null;
  }

  const tsRaw = Number(raw.timestamp);
  const timestamp =
    Number.isFinite(tsRaw) && tsRaw > 0 ? Math.floor(tsRaw) : Date.now();

  return {
    pluginDir,
    injectionId,
    kind,
    ...(data !== undefined ? { data } : {}),
    url: effectiveUrl.href,
    origin: effectiveUrl.origin,
    host: effectiveUrl.host.toLowerCase(),
    pageTitle: clampString(raw.pageTitle, 512),
    timestamp,
  };
}

export function parseBrowserTabPluginCommandResultPayload(
  raw: unknown,
): BrowserTabPluginCommandResultPayload | null {
  if (!isRecord(raw)) return null;
  const pluginDir = clampString(raw.pluginDir, 128);
  const injectionId = clampString(raw.injectionId, 64);
  const requestId = clampString(raw.requestId, 128);
  if (!pluginDir || !injectionId || !requestId) return null;
  const ok = raw.ok === true;
  if (!ok) {
    return {
      pluginDir,
      injectionId,
      requestId,
      ok: false,
      error: clampString(raw.error, 1000) || "Command failed",
    };
  }
  const result =
    raw.result !== undefined
      ? sanitizeJsonValue(raw.result, MAX_PLUGIN_COMMAND_RESULT_JSON_BYTES)
      : undefined;
  return {
    pluginDir,
    injectionId,
    requestId,
    ok: true,
    ...(result !== undefined ? { result } : {}),
  };
}

export function matchPluginBrowserInjectionsForUrl(
  entries: readonly PluginActiveBrowserInjection[],
  rawUrl: string,
): PluginActiveBrowserInjection[] {
  if (!rawUrl || entries.length === 0) return [];
  const matched: PluginActiveBrowserInjection[] = [];
  for (const entry of entries) {
    if (entry.matches.some((pattern) => matchesActivationUrl(pattern, rawUrl))) {
      matched.push(entry);
    }
  }
  return matched;
}

export function urlMatchesAnyPattern(
  patterns: readonly string[],
  rawUrl: string,
): boolean {
  if (!rawUrl || patterns.length === 0) return false;
  return patterns.some((pattern) => matchesActivationUrl(pattern, rawUrl));
}

export function hostMatchesReuseList(
  rawUrl: string,
  reuseHosts: readonly string[],
): boolean {
  if (!rawUrl || reuseHosts.length === 0) return false;
  const parsed = parseHttpUrl(rawUrl);
  if (!parsed) return false;
  const host = parsed.host.toLowerCase();
  const hostname = parsed.hostname.toLowerCase();
  for (const rawCandidate of reuseHosts) {
    const candidate = rawCandidate.trim().toLowerCase();
    if (!candidate) continue;
    if (candidate.startsWith("*.")) {
      const suffix = candidate.slice(2);
      if (suffix && (hostname === suffix || hostname.endsWith(`.${suffix}`))) {
        return true;
      }
    } else if (host === candidate || hostname === candidate) {
      return true;
    }
  }
  return false;
}
