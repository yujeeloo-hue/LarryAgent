import { randomBytes } from "node:crypto";

export const MCP_APP_SCHEME = "jellybot-mcp-app";
export const MCP_APP_HOST = "view";

export const MCP_APP_SCHEME_PRIVILEGES = {
  scheme: MCP_APP_SCHEME,
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: false,
    bypassCSP: false,
    stream: false,
  },
} as const;

const TOKEN_RE = /^\/([a-f0-9]{48})$/;
const MAX_ENTRIES = 64;
const ENTRY_TTL_MS = 2 * 60 * 1000;

type StoredDocument = {
  html: string;
  cspHeader: string;
  createdAt: number;
};

const documents = new Map<string, StoredDocument>();

function pruneDocuments(now: number): void {
  for (const [token, entry] of documents.entries()) {
    if (now - entry.createdAt > ENTRY_TTL_MS) {
      documents.delete(token);
    }
  }
  while (documents.size >= MAX_ENTRIES) {
    const oldest = documents.keys().next().value;
    if (!oldest) break;
    documents.delete(oldest);
  }
}

export function registerMcpAppDocument(
  html: string,
  cspHeader: string,
  now = Date.now(),
): string {
  pruneDocuments(now);
  const token = randomBytes(24).toString("hex");
  documents.set(token, { html, cspHeader, createdAt: now });
  return `${MCP_APP_SCHEME}://${MCP_APP_HOST}/${token}`;
}

export function clearMcpAppDocuments(): void {
  documents.clear();
}

export function resolveMcpAppDocumentResponse(
  requestUrl: string,
  method = "GET",
  now = Date.now(),
): { status: number; body: string; headers: Record<string, string> } {
  const verb = method.toUpperCase();
  if (verb !== "GET" && verb !== "HEAD") {
    return {
      status: 405,
      body: "Method Not Allowed",
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(requestUrl);
  } catch {
    return {
      status: 400,
      body: "Bad Request",
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    };
  }
  if (parsed.protocol !== `${MCP_APP_SCHEME}:` || parsed.hostname !== MCP_APP_HOST) {
    return {
      status: 404,
      body: "Not Found",
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    };
  }
  const match = TOKEN_RE.exec(parsed.pathname);
  const token = match?.[1];
  if (!token) {
    return {
      status: 404,
      body: "Not Found",
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    };
  }
  const entry = documents.get(token);
  if (!entry || now - entry.createdAt > ENTRY_TTL_MS) {
    documents.delete(token);
    return {
      status: 404,
      body: "Not Found",
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    };
  }
  return {
    status: 200,
    body: verb === "HEAD" ? "" : entry.html,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": entry.cspHeader,
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  };
}
