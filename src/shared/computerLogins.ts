export type ComputerLoginIdentity = { origin: string; account: string };

export type ComputerLoginList = {
  available: boolean;
  entries: ComputerLoginIdentity[];
};

export type ComputerLoginClearResult = {
  clearedCount: number;
  list: ComputerLoginList;
};

export type ComputerLoginRemoveResult = {
  removed: boolean;
  list: ComputerLoginList;
};

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/**
 * Normalize an origin allowed for saved login credentials:
 * - Any `https:` origin without embedded userinfo
 * - Local loopback `http:` origins (`localhost`, `127.0.0.1`, `[::1]`) for local dev servers
 * Rejects non-loopback plain `http:` origins and all other schemes.
 */
export function normalizeSavedLoginOrigin(rawUrl: string): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password || !parsed.hostname) return null;
    if (parsed.protocol === "https:") {
      return parsed.origin;
    }
    if (parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
}
