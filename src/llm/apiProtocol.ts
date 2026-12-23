import type { JsonObject, JsonValue } from "../shared/jsonTypes.js";

export type LlmApiProtocol = "auto" | "chat_completions" | "responses" | "gemini" | "anthropic";
export type ResolvedLlmApiProtocol = Exclude<LlmApiProtocol, "auto">;
export type ImageGenApiProtocol = "auto" | "openai_images" | "gemini";
export type ResolvedImageGenApiProtocol = Exclude<ImageGenApiProtocol, "auto">;
export type DecisionApiProtocol = "auto" | "systemone" | "gemini";
export type ResolvedDecisionApiProtocol = Exclude<DecisionApiProtocol, "auto">;
export type GeminiImageMode = "generate_content" | "predict";
export type LlmApiEndpointConfig = {
  baseUrl: string;
  model?: string | undefined;
  rawEndpoint?: boolean;
  apiProtocol?: LlmApiProtocol | undefined;
};
export type ImageGenEndpointConfig = {
  baseUrl: string;
  model?: string | undefined;
  rawEndpoint?: boolean;
  apiProtocol?: ImageGenApiProtocol | undefined;
};
export type DecisionEndpointConfig = {
  baseUrl: string;
  model?: string | undefined;
  apiProtocol?: DecisionApiProtocol | undefined;
};

const GEMINI_METHOD_SUFFIX = /\/models\/[^/]+:(?:streamGenerateContent|generateContent)\/*$/i;
const GEMINI_PREDICT_SUFFIX = /\/models\/[^/]+:predict\/*$/i;
const GEMINI_IMAGE_METHOD_SUFFIX = /\/models\/[^/]+:(?:streamGenerateContent|generateContent|predict)\/*$/i;
const ENDPOINT_SUFFIX = /\/(?:chat\/completions|responses|messages|models\/[^/]+:(?:streamGenerateContent|generateContent))\/*$/i;
const IMAGEGEN_ENDPOINT_SUFFIX = /\/(?:images\/generations|models\/[^/]+:(?:streamGenerateContent|generateContent|predict))\/*$/i;

function splitUrl(value: string): { path: string; suffix: string } {
  const start = value.search(/[?#]/);
  return start < 0 ? { path: value, suffix: "" }
    : { path: value.slice(0, start), suffix: value.slice(start) };
}

export function normalizeLlmBaseUrl(baseUrl: string, rawEndpoint = false): string {
  if (rawEndpoint) return baseUrl.trim();
  const { path, suffix } = splitUrl(baseUrl.trim());
  return path.replace(/\/+$/, "") + suffix;
}

export function normalizeGeminiModelId(model: string): string {
  return model.trim().replace(/^models\//i, "");
}

export function isOfficialGeminiApiUrl(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl.trim());
    return url.hostname.toLowerCase() === "generativelanguage.googleapis.com" &&
      !/\/openai(?:\/|$)/i.test(url.pathname);
  } catch { return false; }
}

export function isOfficialAnthropicApiUrl(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl.trim());
    return url.hostname.toLowerCase() === "api.anthropic.com";
  } catch { return false; }
}

function isKimiCodingProfile(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl.trim());
    return url.hostname.toLowerCase() === "api.kimi.com" &&
      /^\/coding\/v1(?:\/(?:responses|chat\/completions))?\/*$/.test(url.pathname);
  } catch { return false; }
}

export function resolveResponsesStateful(config: { baseUrl: string; responsesStateful?: boolean | undefined }): boolean {
  if (typeof config.responsesStateful === "boolean") return config.responsesStateful;
  return false;
}

export function resolveLlmApiProtocol(config: LlmApiEndpointConfig): ResolvedLlmApiProtocol {
  if (
    config.apiProtocol === "responses" ||
    config.apiProtocol === "chat_completions" ||
    config.apiProtocol === "gemini" ||
    config.apiProtocol === "anthropic"
  ) {
    return config.apiProtocol;
  }
  const { path } = splitUrl(config.baseUrl.trim());
  if (GEMINI_METHOD_SUFFIX.test(path)) return "gemini";
  if (/\/responses\/*$/i.test(path)) return "responses";
  if (/\/chat\/completions\/*$/i.test(path)) return "chat_completions";
  if (/\/messages\/*$/i.test(path)) return "anthropic";
  if (isOfficialGeminiApiUrl(config.baseUrl)) return "gemini";
  if (isOfficialAnthropicApiUrl(config.baseUrl)) return "anthropic";
  if (isKimiCodingProfile(config.baseUrl)) return "responses";
  try {
    const url = new URL(config.baseUrl);
    if (url.hostname.toLowerCase() === "api.openai.com" && /^\/v1\/*$/.test(url.pathname)) {
      return "responses";
    }
    if (url.hostname.toLowerCase() === "open.bigmodel.cn" && /^\/api\/v1\/*$/.test(url.pathname)) {
      return "responses";
    }
  } catch {  }
  return "chat_completions";
}

export function stripModelEndpoint(baseUrl: string): string {
  const { path, suffix } = splitUrl(baseUrl.trim());
  return path.replace(ENDPOINT_SUFFIX, "").replace(/\/+$/, "") + suffix;
}

function geminiRootUrl(baseUrl: string): string {
  const stripped = stripModelEndpoint(baseUrl);
  const { path, suffix } = splitUrl(stripped);
  let normalizedPath = path.replace(/\/models$/i, "");
  try {
    const url = new URL(normalizedPath);
    if (
      url.hostname.toLowerCase() === "generativelanguage.googleapis.com" &&
      (url.pathname === "" || url.pathname === "/")
    ) {
      normalizedPath = `${normalizedPath.replace(/\/+$/, "")}/v1beta`;
    }
  } catch {  }
  return normalizedPath + suffix;
}

function appendQueryParam(suffix: string, key: string, value: string): string {
  const hashAt = suffix.indexOf("#");
  const queryPart = hashAt < 0 ? suffix : suffix.slice(0, hashAt);
  const hashPart = hashAt < 0 ? "" : suffix.slice(hashAt);
  if (queryPart) {
    const params = new URLSearchParams(queryPart.slice(1));
    if (params.has(key)) return suffix;
    const sep = queryPart === "?" ? "" : "&";
    return `${queryPart}${sep}${encodeURIComponent(key)}=${encodeURIComponent(value)}${hashPart}`;
  }
  return `?${encodeURIComponent(key)}=${encodeURIComponent(value)}${hashPart}`;
}

export function geminiModelEndpoint(
  config: LlmApiEndpointConfig,
  stream = false,
): string {
  if (config.rawEndpoint === true) return config.baseUrl;
  const { path, suffix } = splitUrl(geminiRootUrl(config.baseUrl));
  const bareModel = config.model ? normalizeGeminiModelId(config.model) : "";
  const modelSegment = bareModel ? encodeURIComponent(bareModel) : "{model}";
  const action = stream ? "streamGenerateContent" : "generateContent";
  const finalSuffix = stream ? appendQueryParam(suffix, "alt", "sse") : suffix;
  return `${path}/models/${modelSegment}:${action}${finalSuffix}`;
}

function hasApiVersionSuffix(urlStr: string): boolean {
  try {
    return /\/v\d+(?:alpha|beta)?\/*$/i.test(new URL(urlStr).pathname);
  } catch {
    return /\/v\d+(?:alpha|beta)?\/*$/i.test(urlStr);
  }
}

function anthropicRootUrl(baseUrl: string): string {
  const stripped = stripModelEndpoint(baseUrl);
  const { path, suffix } = splitUrl(stripped);
  let normalizedPath = path;
  try {
    const url = new URL(normalizedPath);
    if (
      url.hostname.toLowerCase() === "api.anthropic.com" &&
      (url.pathname === "" || url.pathname === "/")
    ) {
      normalizedPath = `${normalizedPath.replace(/\/+$/, "")}/v1`;
    }
  } catch {  }
  return normalizedPath + suffix;
}

export function anthropicModelEndpoint(config: LlmApiEndpointConfig): string {
  if (config.rawEndpoint === true) return config.baseUrl;
  const trimmed = config.baseUrl.trim();
  const original = splitUrl(trimmed);
  if (/\/messages\/*$/i.test(original.path)) {
    return `${original.path.replace(/\/+$/, "")}${original.suffix}`;
  }
  const { path, suffix } = splitUrl(stripModelEndpoint(trimmed));
  if (hasApiVersionSuffix(path)) {
    return `${path}/messages${suffix}`;
  }
  return `${path}/v1/messages${suffix}`;
}

export function modelEndpoint(
  config: LlmApiEndpointConfig,
  protocol: ResolvedLlmApiProtocol = resolveLlmApiProtocol(config),
): string {
  if (config.rawEndpoint === true) return config.baseUrl;
  if (protocol === "gemini") return geminiModelEndpoint(config, false);
  if (protocol === "anthropic") return anthropicModelEndpoint(config);
  const { path, suffix } = splitUrl(stripModelEndpoint(config.baseUrl));
  return `${path}/${protocol === "responses" ? "responses" : "chat/completions"}${suffix}`;
}

export function providerApiEndpoint(baseUrl: string, path: string): string {
  const base = isOfficialGeminiApiUrl(baseUrl)
    ? geminiRootUrl(baseUrl)
    : isOfficialAnthropicApiUrl(baseUrl)
      ? anthropicRootUrl(baseUrl)
      : stripModelEndpoint(baseUrl);
  const split = splitUrl(base);
  return `${split.path}/${path.replace(/^\/+/, "")}${split.suffix}`;
}

export function normalizeImageGenApiProtocol(value: unknown): ImageGenApiProtocol | undefined {
  if (value === "auto" || value === "openai_images" || value === "gemini") {
    return value;
  }
  return undefined;
}

export function resolveImageGenApiProtocol(
  config: ImageGenEndpointConfig,
): ResolvedImageGenApiProtocol {
  if (config.apiProtocol === "openai_images" || config.apiProtocol === "gemini") {
    return config.apiProtocol;
  }
  const { path } = splitUrl(config.baseUrl.trim());
  if (/\/images\/generations\/*$/i.test(path)) return "openai_images";
  if (GEMINI_IMAGE_METHOD_SUFFIX.test(path)) return "gemini";
  if (isOfficialGeminiApiUrl(config.baseUrl)) return "gemini";
  return "openai_images";
}

export function resolveGeminiImageMode(config: {
  baseUrl: string;
  model?: string | undefined;
}): GeminiImageMode {
  const { path } = splitUrl(config.baseUrl.trim());
  if (GEMINI_PREDICT_SUFFIX.test(path)) return "predict";
  if (GEMINI_METHOD_SUFFIX.test(path)) return "generate_content";
  const bareModel = config.model ? normalizeGeminiModelId(config.model) : "";
  if (/^imagen-/i.test(bareModel)) return "predict";
  return "generate_content";
}

function stripImageGenEndpoint(baseUrl: string): string {
  const { path, suffix } = splitUrl(baseUrl.trim());
  return path.replace(IMAGEGEN_ENDPOINT_SUFFIX, "").replace(/\/+$/, "") + suffix;
}

export function imageGenEndpoint(
  config: ImageGenEndpointConfig,
  protocol: ResolvedImageGenApiProtocol = resolveImageGenApiProtocol(config),
): string {
  if (config.rawEndpoint === true) return config.baseUrl;
  if (protocol === "gemini") {
    const mode = resolveGeminiImageMode(config);
    const { path, suffix } = splitUrl(geminiRootUrl(stripImageGenEndpoint(config.baseUrl)));
    const bareModel = config.model ? normalizeGeminiModelId(config.model) : "";
    const modelSegment = bareModel ? encodeURIComponent(bareModel) : "{model}";
    const action = mode === "predict" ? "predict" : "generateContent";
    return `${path}/models/${modelSegment}:${action}${suffix}`;
  }
  const { path, suffix } = splitUrl(stripImageGenEndpoint(config.baseUrl));
  return `${path}/images/generations${suffix}`;
}

export function normalizeDecisionApiProtocol(value: unknown): DecisionApiProtocol | undefined {
  if (value === "auto" || value === "systemone" || value === "gemini") {
    return value;
  }
  return undefined;
}

export function isGeminiDecisionModelId(model: string | undefined): boolean {
  if (typeof model !== "string") return false;
  return /^(?:models\/)?gemini-decision-[a-z0-9._-]+$/i.test(model.trim());
}

function isOpenRouterApiUrl(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl.trim()).hostname.toLowerCase();
    return host === "openrouter.ai" || host.endsWith(".openrouter.ai");
  } catch {
    return false;
  }
}

export function resolveDecisionApiProtocol(
  config: DecisionEndpointConfig,
): ResolvedDecisionApiProtocol {
  if (config.apiProtocol === "systemone" || config.apiProtocol === "gemini") {
    return config.apiProtocol;
  }
  const { path } = splitUrl(config.baseUrl.trim());
  if (/\/systemone\/*$/i.test(path)) return "systemone";
  if (/\/decisions\/*$/i.test(path)) return "gemini";
  if (isOfficialGeminiApiUrl(config.baseUrl)) return "gemini";
  if (isOpenRouterApiUrl(config.baseUrl)) return "systemone";
  if (isGeminiDecisionModelId(config.model)) return "gemini";
  return "systemone";
}

export function systemOneEndpoint(baseUrl: string): string {
  const { path, suffix } = splitUrl(baseUrl.trim());
  const clean = path.replace(/\/+$/, "");
  if (/\/systemone$/i.test(clean)) return `${clean}${suffix}`;
  if (/\/v1$/i.test(clean)) return `${clean}/systemone${suffix}`;
  return `${clean}/v1/systemone${suffix}`;
}

export function geminiDecisionEndpoint(baseUrl: string): string {
  const { path, suffix } = splitUrl(baseUrl.trim());
  const clean = path.replace(/\/+$/, "");
  if (/\/decisions$/i.test(clean)) {
    if (isOfficialGeminiApiUrl(baseUrl) && /\/v1\/decisions$/i.test(clean)) {
      return `${clean.replace(/\/v1\/decisions$/i, "/v1beta/decisions")}${suffix}`;
    }
    return `${clean}${suffix}`;
  }
  const stripped = stripModelEndpoint(clean).replace(/\/(?:models|systemone)$/i, "");
  if (isOfficialGeminiApiUrl(baseUrl)) {
    try {
      const url = new URL(stripped);
      if (url.pathname === "" || url.pathname === "/") {
        return `${stripped}/v1beta/decisions${suffix}`;
      }
      if (/^\/v1$/i.test(url.pathname)) {
        return `${stripped.replace(/\/v1$/i, "/v1beta")}/decisions${suffix}`;
      }
    } catch {}
    return `${stripped}/decisions${suffix}`;
  }
  if (hasApiVersionSuffix(stripped)) {
    return `${stripped}/decisions${suffix}`;
  }
  return `${stripped}/v1beta/decisions${suffix}`;
}

export function decisionEndpoint(
  config: DecisionEndpointConfig,
  protocol: ResolvedDecisionApiProtocol = resolveDecisionApiProtocol(config),
): string {
  if (protocol === "gemini") return geminiDecisionEndpoint(config.baseUrl);
  return systemOneEndpoint(config.baseUrl);
}

export type LlmProviderApiOptions = {
  apiProtocol?: LlmApiProtocol;
  responsesTools?: JsonObject[];
  responsesStateful?: boolean;
};

function isJsonValue(value: unknown): value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  return typeof value === "object" && value !== null &&
    Object.values(value).every(isJsonValue);
}

export function normalizeLlmProviderOptions(input: unknown): LlmProviderApiOptions {
  if (!input || typeof input !== "object") return {};
  const raw = input as Record<string, unknown>;
  const out: LlmProviderApiOptions = {};
  if (
    raw.apiProtocol === "auto" ||
    raw.apiProtocol === "chat_completions" ||
    raw.apiProtocol === "responses" ||
    raw.apiProtocol === "gemini" ||
    raw.apiProtocol === "anthropic"
  ) {
    out.apiProtocol = raw.apiProtocol;
  }
  if (typeof raw.responsesStateful === "boolean") out.responsesStateful = raw.responsesStateful;
  if (Array.isArray(raw.responsesTools)) {
    out.responsesTools = raw.responsesTools.filter((tool): tool is JsonObject =>
      typeof tool === "object" && tool !== null && !Array.isArray(tool) && isJsonValue(tool)
    ).map((tool) => JSON.parse(JSON.stringify(tool)) as JsonObject);
  }
  return out;
}
