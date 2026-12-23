export const DEFAULT_UPDATE_SERVER_URL = "https://larryagent.net/download/downloads.json";

export function normalizeUpdateServerUrl(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new Error("Update server URL must be a string.");
  }
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_UPDATE_SERVER_URL;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Enter a valid https:// update server URL.");
  }

  if (parsed.protocol !== "https:") {
    throw new Error("Update server URL must use https://.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Update server URL must not include credentials.");
  }

  parsed.hash = "";
  if (parsed.pathname === "/" || parsed.pathname === "") {
    parsed.pathname = "/download/downloads.json";
  } else if (/\/download\/?$/i.test(parsed.pathname)) {
    parsed.pathname = parsed.pathname.replace(/\/?$/, "/downloads.json");
  } else if (parsed.pathname.endsWith("/")) {
    parsed.pathname = `${parsed.pathname}downloads.json`;
  }
  return parsed.href;
}

export function tryNormalizeUpdateServerUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  try {
    return normalizeUpdateServerUrl(raw);
  } catch {
    return undefined;
  }
}
