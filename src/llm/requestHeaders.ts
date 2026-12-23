import type { LlmRequestMeta } from "./types.js";
import { getLlmAppName, withLlmUserAgent } from "./userAgent.js";

export const LLM_APP_SITE_URL = "https://larryagent.net";

export function isLocalLlmUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "[::1]"
    );
  } catch {
    return false;
  }
}

export function isOpenRouterUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "openrouter.ai" || host.endsWith(".openrouter.ai");
  } catch {
    return false;
  }
}

export function resolvePromptCacheKey(
  explicit: string | undefined,
  meta: LlmRequestMeta | undefined,
): string | undefined {
  const fromExplicit = typeof explicit === "string" ? explicit.trim() : "";
  if (fromExplicit) return fromExplicit;
  const fromSession =
    typeof meta?.sessionId === "string" ? meta.sessionId.trim() : "";
  return fromSession || undefined;
}

export function resolveBearerToken(
  url: string,
  apiKey: string | undefined,
): string | undefined {
  const trimmed = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!trimmed) return undefined;
  if (trimmed === "local" && isLocalLlmUrl(url)) return undefined;
  return trimmed;
}

function hasHeaderCaseInsensitive(
  headers: Record<string, string> | undefined,
  name: string,
): boolean {
  if (!headers) return false;
  const lower = name.toLowerCase();
  return Object.keys(headers).some((k) => k.toLowerCase() === lower);
}

export const ANTHROPIC_API_VERSION = "2023-06-01";

export type LlmAuthStyle = "bearer" | "google_api_key" | "anthropic";

export type BuildLlmRequestHeadersInput = {
  url: string;
  apiKey?: string | undefined;
  rawAuthorization?: string | undefined;
  authStyle?: LlmAuthStyle | undefined;
  contentType?: string | undefined;
  accept?: string | undefined;
  sessionId?: string | undefined;
  extraHeaders?: Record<string, string> | undefined;
};

export function buildLlmRequestHeaders(
  input: BuildLlmRequestHeadersInput,
): Record<string, string> {
  const extra = input.extraHeaders;
  const headers: Record<string, string> = {};

  if (input.accept && !hasHeaderCaseInsensitive(extra, "accept")) {
    headers.Accept = input.accept;
  }
  if (input.contentType && !hasHeaderCaseInsensitive(extra, "content-type")) {
    headers["Content-Type"] = input.contentType;
  }
  if (input.authStyle === "google_api_key") {
    if (
      !hasHeaderCaseInsensitive(extra, "x-goog-api-key") &&
      !hasHeaderCaseInsensitive(extra, "authorization")
    ) {
      const token = resolveBearerToken(input.url, input.apiKey);
      if (token) {
        headers["x-goog-api-key"] = token;
      }
    }
  } else if (input.authStyle === "anthropic") {
    if (
      !hasHeaderCaseInsensitive(extra, "x-api-key") &&
      !hasHeaderCaseInsensitive(extra, "authorization")
    ) {
      const token = resolveBearerToken(input.url, input.apiKey);
      if (token) {
        headers["x-api-key"] = token;
      }
    }
    if (!hasHeaderCaseInsensitive(extra, "anthropic-version")) {
      headers["anthropic-version"] = ANTHROPIC_API_VERSION;
    }
  } else if (!hasHeaderCaseInsensitive(extra, "authorization")) {
    const rawAuth = input.rawAuthorization?.trim();
    if (rawAuth) {
      headers.Authorization = rawAuth;
    } else {
      const token = resolveBearerToken(input.url, input.apiKey);
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
    }
  }
  const sessionId = input.sessionId?.trim();
  if (sessionId && !hasHeaderCaseInsensitive(extra, "x-session-id")) {
    headers["X-Session-ID"] = sessionId;
  }
  if (isOpenRouterUrl(input.url)) {
    if (!hasHeaderCaseInsensitive(extra, "http-referer")) {
      headers["HTTP-Referer"] = LLM_APP_SITE_URL;
    }
    if (!hasHeaderCaseInsensitive(extra, "x-title")) {
      headers["X-Title"] = getLlmAppName();
    }
  }
  if (extra) {
    Object.assign(headers, extra);
  }
  return withLlmUserAgent(headers);
}
