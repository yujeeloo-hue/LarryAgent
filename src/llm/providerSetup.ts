import { buildLlmRequestHeaders, isLocalLlmUrl, type LlmAuthStyle } from "./requestHeaders.js";
import {
  isOfficialAnthropicApiUrl,
  isOfficialGeminiApiUrl,
  normalizeGeminiModelId,
  normalizeLlmBaseUrl,
  providerApiEndpoint,
  resolveLlmApiProtocol,
  stripModelEndpoint,
  type LlmApiProtocol,
  type ResolvedLlmApiProtocol,
} from "./apiProtocol.js";


export function isLocalLlmBaseUrl(baseUrl: string): boolean {
  return isLocalLlmUrl(baseUrl);
}

export type ProbeModelsResult =
  | { ok: true; models: string[]; decisionModels: string[] }
  | {
      ok: false;
      reason: string;
    };

function normalizeBaseUrl(baseUrl: string): string | null {
  const trimmed = normalizeLlmBaseUrl(baseUrl);
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return stripModelEndpoint(trimmed);
  } catch {
    return null;
  }
}

function hasVersionSuffix(baseUrl: string): boolean {
  try { return /\/v\d+(?:alpha|beta)?\/*$/i.test(new URL(baseUrl).pathname); }
  catch { return false; }
}

function isDecisionModelId(modelId: string): boolean {
  return /(?:^|\/)gemini-decision-[a-z0-9._-]+$/i.test(modelId.trim());
}

function isDecisionModelEntry(item: unknown, normalizedId?: string): boolean {
  if (normalizedId && isDecisionModelId(normalizedId)) return true;
  if (!item || typeof item !== "object") return false;
  const entry = item as {
    architecture?: unknown;
    supportedGenerationMethods?: unknown;
  };
  const architecture = entry.architecture;
  if (architecture && typeof architecture === "object") {
    const { output_modalities: outputs, modality } = architecture as {
      output_modalities?: unknown;
      modality?: unknown;
    };
    if (Array.isArray(outputs) && outputs.includes("decisions")) return true;
    if (typeof modality === "string" && /->\s*decisions\b/.test(modality)) return true;
  }
  if (Array.isArray(entry.supportedGenerationMethods)) {
    if (
      entry.supportedGenerationMethods.some(
        (method) => typeof method === "string" && /decision/i.test(method),
      )
    ) {
      return true;
    }
  }
  return false;
}

function parseDecisionModelIds(payload: unknown): string[] {
  let items: unknown[] | null = null;
  let geminiList = false;
  if (Array.isArray(payload)) {
    items = payload;
  } else if (
    payload &&
    typeof payload === "object" &&
    Array.isArray((payload as { data?: unknown }).data)
  ) {
    items = (payload as { data: unknown[] }).data;
  } else if (
    payload &&
    typeof payload === "object" &&
    Array.isArray((payload as { models?: unknown }).models)
  ) {
    items = (payload as { models: unknown[] }).models;
    geminiList = true;
  }
  const ids: string[] = [];
  for (const item of items ?? []) {
    let id = "";
    if (typeof item === "string") {
      id = geminiList ? normalizeGeminiModelId(item) : item.trim();
    } else if (item && typeof item === "object") {
      const raw = geminiList
        ? ((item as { name?: unknown; id?: unknown }).name ?? (item as { id?: unknown }).id)
        : (item as { id?: unknown }).id;
      if (typeof raw === "string") {
        id = geminiList ? normalizeGeminiModelId(raw) : raw.trim();
      }
    }
    if (id && isDecisionModelEntry(item, id)) {
      ids.push(id);
    }
  }
  return Array.from(new Set(ids)).sort();
}

function parseModelIds(payload: unknown): string[] {
  let items: unknown[] | null = null;
  let geminiList = false;
  if (Array.isArray(payload)) {
    items = payload;
  } else if (
    payload &&
    typeof payload === "object" &&
    Array.isArray((payload as { data?: unknown }).data)
  ) {
    items = (payload as { data: unknown[] }).data;
  } else if (
    payload &&
    typeof payload === "object" &&
    Array.isArray((payload as { models?: unknown }).models)
  ) {
    items = (payload as { models: unknown[] }).models;
    geminiList = true;
  }
  const ids: string[] = [];
  for (const item of items ?? []) {
    if (typeof item === "string") {
      const id = geminiList ? normalizeGeminiModelId(item) : item.trim();
      if (id) ids.push(id);
    } else if (item && typeof item === "object") {
      const raw = geminiList
        ? ((item as { name?: unknown; id?: unknown }).name ?? (item as { id?: unknown }).id)
        : (item as { id?: unknown }).id;
      if (typeof raw === "string") {
        const id = geminiList ? normalizeGeminiModelId(raw) : raw.trim();
        if (id) ids.push(id);
      }
    }
  }
  return Array.from(new Set(ids)).sort();
}

async function fetchModels(
  url: string,
  apiKey: string,
  authStyle: LlmAuthStyle,
): Promise<{ status: number; payload: unknown } | { error: true }> {
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: buildLlmRequestHeaders({
        url,
        apiKey,
        authStyle,
        accept: "application/json",
      }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) return { status: response.status, payload: null };
    try {
      return { status: response.status, payload: await response.json() };
    } catch {
      return { status: response.status, payload: null };
    }
  } catch {
    return { error: true as const };
  }
}

function platformModelUrls(base: string): string[] {
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return [];
  }
  const host = url.hostname.toLowerCase();
  if (host === "openrouter.ai" || host.endsWith(".openrouter.ai")) {
    return ["https://openrouter.ai/api/v1/models"];
  }
  if (host === "opencode.ai" || host.endsWith(".opencode.ai")) {
    const path = url.pathname.replace(/\/+$/, "");
    if (path === "/zen/go" || path.startsWith("/zen/go/")) {
      return ["https://opencode.ai/zen/go/v1/models"];
    }
    if (path === "/zen" || path.startsWith("/zen/")) {
      return ["https://opencode.ai/zen/v1/models"];
    }
    return [
      "https://opencode.ai/zen/v1/models",
      "https://opencode.ai/zen/go/v1/models",
    ];
  }
  return [];
}

function withGeminiPageSize(urlStr: string): string {
  try {
    const url = new URL(urlStr);
    if (!url.searchParams.has("pageSize")) {
      url.searchParams.set("pageSize", "1000");
    }
    return url.toString();
  } catch {
    return urlStr;
  }
}

function modelProbeUrls(
  base: string,
  protocol: ResolvedLlmApiProtocol,
): { urls: string[]; extraFrom: number } {
  if (protocol === "gemini") {
    const urls = [withGeminiPageSize(providerApiEndpoint(base, "models"))];
    if (!hasVersionSuffix(base) && !isOfficialGeminiApiUrl(base)) {
      urls.push(withGeminiPageSize(providerApiEndpoint(base, "v1beta/models")));
    }
    return { urls, extraFrom: urls.length };
  }
  if (protocol === "anthropic") {
    const urls =
      hasVersionSuffix(base) || isOfficialAnthropicApiUrl(base)
        ? [providerApiEndpoint(base, "models")]
        : [providerApiEndpoint(base, "v1/models"), providerApiEndpoint(base, "models")];
    return { urls, extraFrom: urls.length };
  }
  const urls = [providerApiEndpoint(base, "models")];
  if (!hasVersionSuffix(base)) urls.push(providerApiEndpoint(base, "v1/models"));
  const extraFrom = urls.length;
  for (const extra of platformModelUrls(base)) {
    if (!urls.includes(extra)) urls.push(extra);
  }
  return { urls, extraFrom };
}

export async function probeLlmModels(input: {
  baseUrl: string;
  apiKey?: string;
  apiProtocol?: LlmApiProtocol;
}): Promise<ProbeModelsResult> {
  const base = normalizeBaseUrl(input.baseUrl ?? "");
  if (!base) return { ok: false, reason: "invalid_url" };
  const apiKey = (input.apiKey ?? "").trim();
  if (!apiKey && !isLocalLlmBaseUrl(base)) {
    return { ok: false, reason: "missing_key" };
  }
  const protocol = resolveLlmApiProtocol({
    baseUrl: base,
    ...(input.apiProtocol ? { apiProtocol: input.apiProtocol } : {}),
  });
  const authStyle: LlmAuthStyle =
    protocol === "gemini"
      ? "google_api_key"
      : protocol === "anthropic"
        ? "anthropic"
        : "bearer";
  const { urls, extraFrom } = modelProbeUrls(base, protocol);

  let lastReason = "network";
  for (let i = 0; i < urls.length; i++) {
    const url = urls[i]!;
    const result = await fetchModels(url, apiKey, authStyle);
    if ("error" in result) {
      if (i < extraFrom) return { ok: false, reason: "network" };
      lastReason = "network";
      continue;
    }
    const platformFallback = i >= extraFrom;
    const more = i < urls.length - 1;
    if (result.status === 404 || result.status === 405) {
      lastReason = `http_${result.status}`;
      continue;
    }
    if (
      platformFallback &&
      more &&
      (result.status === 401 || result.status === 403)
    ) {
      lastReason = `http_${result.status}`;
      continue;
    }
    if (result.status !== 200) {
      return { ok: false, reason: `http_${result.status}` };
    }
    if (result.payload === null) {
      lastReason = "bad_payload";
      continue;
    }
    const models = parseModelIds(result.payload);
    if (models.length > 0) return { ok: true, models, decisionModels: parseDecisionModelIds(result.payload) };
    lastReason = "no_models";
  }
  return { ok: false, reason: lastReason };
}

export type UsableProviderInputs = {
  providers: ReadonlyArray<{ id: string; baseUrl: string }>;
  hasKeyInStore: (providerId: string) => Promise<boolean>;
  envApiKey: string | null;
};

export async function hasUsableLlmProvider(
  input: UsableProviderInputs,
): Promise<boolean> {
  if ((input.envApiKey ?? "").trim()) return true;
  for (const provider of input.providers) {
    if (isLocalLlmBaseUrl(provider.baseUrl)) return true;
    if (await input.hasKeyInStore(provider.id)) return true;
  }
  return false;
}
