
export type ApiProtocolSetting = "auto" | "chat_completions" | "responses" | "gemini" | "anthropic";
export type ResolvedApiProtocol = Exclude<ApiProtocolSetting, "auto">;

const GEMINI_METHOD_SUFFIX = /\/models\/[^/]+:(?:streamGenerateContent|generateContent)\/*$/i;

function isOfficialGeminiApiUrl(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl.trim());
    return url.hostname.toLowerCase() === "generativelanguage.googleapis.com"
      && !/\/openai(?:\/|$)/i.test(url.pathname);
  } catch {
    return false;
  }
}

function isOfficialAnthropicApiUrl(baseUrl: string): boolean {
  try {
    return new URL(baseUrl.trim()).hostname.toLowerCase() === "api.anthropic.com";
  } catch {
    return false;
  }
}

export function resolveProviderApiProtocol(config: {
  apiProtocol?: ApiProtocolSetting | undefined;
  baseUrl: string;
}): ResolvedApiProtocol {
  if (
    config.apiProtocol === "responses"
    || config.apiProtocol === "chat_completions"
    || config.apiProtocol === "gemini"
    || config.apiProtocol === "anthropic"
  ) {
    return config.apiProtocol;
  }
  const trimmed = config.baseUrl.trim();
  const path = trimmed.split(/[?#]/, 1)[0] ?? "";
  if (GEMINI_METHOD_SUFFIX.test(path) || isOfficialGeminiApiUrl(trimmed)) return "gemini";
  if (/\/messages\/*$/i.test(path) || isOfficialAnthropicApiUrl(trimmed)) return "anthropic";
  if (/\/responses\/*$/i.test(path)) return "responses";
  return "chat_completions";
}

export function resolveResponsesStateful(config: { baseUrl: string; responsesStateful?: boolean | undefined }): boolean {
  if (typeof config.responsesStateful === "boolean") return config.responsesStateful;
  return false;
}
