export const LLM_USER_AGENT_APP_NAME = "Larry Agent";
export const LLM_USER_AGENT_NAME_MAX_LENGTH = 64;

const FALLBACK_LLM_USER_AGENT = "Larry-Agent/0.0.0";

let userAgent = FALLBACK_LLM_USER_AGENT;
let userAgentAppName = LLM_USER_AGENT_APP_NAME;

export function sanitizeLlmUserAgentName(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[\r\n\t]/g, " ")
    .replace(/\s+/g, "-")
    .replace(/[^A-Za-z0-9._+-]/g, "");
  return cleaned || "App";
}

export function resolveLlmUserAgentAppName(
  name: string | null | undefined,
): string {
  const trimmed = (name ?? "")
    .replace(/[\r\n\t]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, LLM_USER_AGENT_NAME_MAX_LENGTH);
  if (!trimmed) return LLM_USER_AGENT_APP_NAME;
  const token = sanitizeLlmUserAgentName(trimmed);
  if (token === "App" && trimmed.replace(/\s/g, "") !== "App") {
    return LLM_USER_AGENT_APP_NAME;
  }
  return trimmed;
}

export function formatLlmUserAgentPlatform(platform: string, arch: string): string {
  const os =
    platform === "win32"
      ? "Windows"
      : platform === "darwin"
        ? "macOS"
        : platform === "linux"
          ? "Linux"
          : sanitizeLlmUserAgentName(platform);
  const cpu = sanitizeLlmUserAgentName(arch);
  if (os === "App") return cpu === "App" ? "" : cpu;
  if (cpu === "App") return os;
  return `${os}; ${cpu}`;
}

export function buildLlmUserAgent(
  appName: string,
  version: string,
  platform = "",
): string {
  const name = sanitizeLlmUserAgentName(appName);
  const ver = version.trim().replace(/[^A-Za-z0-9._+-]/g, "") || "0.0.0";
  const product = `${name}/${ver}`;
  const comment = platform
    .replace(/[\r\n]/g, " ")
    .replace(/[()]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return comment ? `${product} (${comment})` : product;
}

export function getLlmAppName(): string {
  return userAgentAppName;
}

export function installLlmUserAgent(appName: string, version: string): void {
  const resolved = resolveLlmUserAgentAppName(appName);
  userAgentAppName = resolved;
  configureLlmUserAgent(
    buildLlmUserAgent(
      resolved,
      version,
      formatLlmUserAgentPlatform(process.platform, process.arch),
    ),
  );
}

export function configureLlmUserAgent(value: string): void {
  const trimmed = value.trim();
  if (!trimmed) return;
  userAgent = trimmed;
}

export function withLlmUserAgent(
  headers: Record<string, string>,
): Record<string, string> {
  const hasOwn = Object.keys(headers).some(
    (k) => k.toLowerCase() === "user-agent",
  );
  if (hasOwn) return headers;
  return { ...headers, "User-Agent": userAgent };
}
