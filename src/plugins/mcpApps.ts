import type {
  McpAppResourcePayload,
  McpAppUiExtension,
  PluginMcpExtensionUiEntrypoint,
} from "./types.js";

export const MCP_APP_RESOURCE_MAX_BYTES = 10 * 1024 * 1024; // 10 MiB
export const MCP_APP_TRAJECTORY_MAX_BYTES = 1 * 1024 * 1024; // 1 MiB
export const MCP_APP_MIME_TYPE = "text/html;profile=mcp-app";

export const LARRY_UI_EXTENSION_KEY = "online.larryagent/ui";
export const ANTIGRAVITY_UI_EXTENSION_KEY = "com.google.antigravity/ui";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Dual-read MCP Apps UI extension metadata:
 * `online.larryagent/ui` takes precedence over `com.google.antigravity/ui`.
 */
export function readMcpUiExtension(
  capabilitiesOrMeta: Record<string, unknown> | null | undefined,
): McpAppUiExtension | null {
  if (!capabilitiesOrMeta) return null;
  const extensions = isRecord(capabilitiesOrMeta.extensions)
    ? capabilitiesOrMeta.extensions
    : capabilitiesOrMeta;

  const raw =
    (isRecord(extensions[LARRY_UI_EXTENSION_KEY])
      ? extensions[LARRY_UI_EXTENSION_KEY]
      : null) ??
    (isRecord(extensions[ANTIGRAVITY_UI_EXTENSION_KEY])
      ? extensions[ANTIGRAVITY_UI_EXTENSION_KEY]
      : null);

  if (!raw) return null;

  const entrypoints: PluginMcpExtensionUiEntrypoint[] = [];
  if (Array.isArray(raw.entrypoints)) {
    for (const item of raw.entrypoints) {
      if (!isRecord(item)) continue;
      const id = typeof item.id === "string" ? item.id.trim() : "";
      const title = typeof item.title === "string" ? item.title.trim() : id;
      const surface =
        item.surface === "global" || item.type === "global"
          ? "global"
          : "aux_pane";
      if (!id) continue;
      const toolName =
        typeof item.toolName === "string" && item.toolName.trim()
          ? item.toolName.trim()
          : typeof item.tool === "string" && item.tool.trim()
            ? item.tool.trim()
            : undefined;
      const resourceUri =
        typeof item.resourceUri === "string" && item.resourceUri.trim()
          ? item.resourceUri.trim()
          : undefined;
      entrypoints.push({
        id,
        title,
        surface,
        ...(toolName ? { toolName } : {}),
        ...(resourceUri ? { resourceUri } : {}),
        ...(typeof item.scrollable === "boolean"
          ? { scrollable: item.scrollable }
          : {}),
        ...(typeof item.hideFloatingComposer === "boolean"
          ? { hideFloatingComposer: item.hideFloatingComposer }
          : {}),
      });
    }
  }

  return {
    ...(entrypoints.length > 0 ? { entrypoints } : {}),
    ...(typeof raw.scrollable === "boolean"
      ? { scrollable: raw.scrollable }
      : {}),
    ...(typeof raw.hideFloatingComposer === "boolean"
      ? { hideFloatingComposer: raw.hideFloatingComposer }
      : {}),
  };
}

export function extractToolUiMeta(meta: Record<string, unknown> | undefined): {
  resourceUri?: string;
  visibility?: string[];
  cspOrigins?: string[];
} {
  if (!meta) return {};
  const ui = isRecord(meta.ui) ? meta.ui : null;
  const resourceUri =
    (ui && typeof ui.resourceUri === "string" && ui.resourceUri.trim()) ||
    (typeof meta["ui/resourceUri"] === "string" &&
      meta["ui/resourceUri"].trim()) ||
    undefined;

  const rawVis = ui?.visibility;
  const visibility = Array.isArray(rawVis)
    ? rawVis.filter((v): v is string => typeof v === "string")
    : undefined;

  const cspOrigins = extractPureOriginsFromCspMeta(ui?.csp);

  return {
    ...(resourceUri && resourceUri.startsWith("ui://") ? { resourceUri } : {}),
    ...(visibility && visibility.length > 0 ? { visibility } : {}),
    ...(cspOrigins.length > 0 ? { cspOrigins } : {}),
  };
}

/**
 * Only allow pure origins (scheme + host + optional port, no path/wildcard/unsafe-eval).
 */
export function sanitizePureOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("*") || trimmed.includes("'") || /\s/.test(trimmed)) {
    return null;
  }
  try {
    const u = new URL(trimmed);
    if (
      u.protocol !== "https:" &&
      u.protocol !== "http:" &&
      u.protocol !== "wss:" &&
      u.protocol !== "ws:"
    ) {
      return null;
    }
    if (u.pathname && u.pathname !== "/") return null;
    if (u.search || u.hash) return null;
    return u.origin;
  } catch {
    return null;
  }
}

export function extractPureOriginsFromCspMeta(cspMeta: unknown): string[] {
  if (!isRecord(cspMeta)) return [];
  const origins = new Set<string>();
  const buckets = [
    cspMeta.connectDomains,
    cspMeta.resourceDomains,
    cspMeta.frameDomains,
    cspMeta.baseUriDomains,
  ];
  for (const bucket of buckets) {
    if (!Array.isArray(bucket)) continue;
    for (const entry of bucket) {
      if (typeof entry !== "string") continue;
      const clean = sanitizePureOrigin(entry);
      if (clean) origins.add(clean);
    }
  }
  return [...origins].sort();
}

/**
 * Strict default CSP: `default-src 'none'`.
 * Only allows inline app script/style from the fetched ui:// document plus
 * explicitly declared pure origins in `_meta.ui.csp`.
 */
export function buildMcpAppCspHeader(cspMeta?: unknown): {
  cspHeader: string;
  allowedOrigins: string[];
} {
  const connectDomains = new Set<string>();
  const resourceDomains = new Set<string>();
  const frameDomains = new Set<string>();

  if (isRecord(cspMeta)) {
    const collect = (raw: unknown, dest: Set<string>) => {
      if (!Array.isArray(raw)) return;
      for (const entry of raw) {
        if (typeof entry !== "string") continue;
        const origin = sanitizePureOrigin(entry);
        if (origin) dest.add(origin);
      }
    };
    collect(cspMeta.connectDomains, connectDomains);
    collect(cspMeta.resourceDomains, resourceDomains);
    collect(cspMeta.frameDomains, frameDomains);
  }

  const allOrigins = [
    ...new Set([...connectDomains, ...resourceDomains, ...frameDomains]),
  ].sort();

  const imgSrc = ["'self'", "data:", "blob:", ...resourceDomains].join(" ");
  const styleSrc = ["'self'", "'unsafe-inline'", ...resourceDomains].join(" ");
  const scriptSrc = ["'self'", "'unsafe-inline'", ...resourceDomains].join(" ");
  const fontSrc = ["'self'", "data:", ...resourceDomains].join(" ");
  const connectSrc =
    connectDomains.size > 0 ? [...connectDomains].join(" ") : "'none'";
  const frameSrc =
    frameDomains.size > 0 ? [...frameDomains].join(" ") : "'none'";

  const directives = [
    "default-src 'none'",
    `script-src ${scriptSrc}`,
    `style-src ${styleSrc}`,
    `img-src ${imgSrc}`,
    `font-src ${fontSrc}`,
    `connect-src ${connectSrc}`,
    `frame-src ${frameSrc}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ];

  return {
    cspHeader: directives.join("; "),
    allowedOrigins: allOrigins,
  };
}

export function buildMcpAppPayloadFromResource(input: {
  pluginDir: string;
  serverId: string;
  resourceUri: string;
  resourceResult: unknown;
  scrollable?: boolean;
  hideFloatingComposer?: boolean;
}): McpAppResourcePayload {
  if (!input.resourceUri.startsWith("ui://")) {
    throw new Error(`Invalid MCP App resource URI: ${input.resourceUri}`);
  }
  const contents =
    isRecord(input.resourceResult) && Array.isArray(input.resourceResult.contents)
      ? input.resourceResult.contents
      : [];
  const first = contents.find((c) => isRecord(c)) as
    | Record<string, unknown>
    | undefined;
  if (!first) {
    throw new Error(`Empty MCP App resource: ${input.resourceUri}`);
  }

  const mimeType =
    typeof first.mimeType === "string" && first.mimeType.trim()
      ? first.mimeType.trim()
      : MCP_APP_MIME_TYPE;

  let html = "";
  if (typeof first.text === "string") {
    html = first.text;
  } else if (typeof first.blob === "string") {
    html = Buffer.from(first.blob, "base64").toString("utf8");
  } else {
    throw new Error(`MCP App resource has neither text nor blob: ${input.resourceUri}`);
  }

  if (Buffer.byteLength(html, "utf8") > MCP_APP_RESOURCE_MAX_BYTES) {
    throw new Error(
      `MCP App resource exceeds 10 MiB limit: ${input.resourceUri}`,
    );
  }

  const meta = isRecord(first._meta) ? first._meta : undefined;
  const uiMeta = meta && isRecord(meta.ui) ? meta.ui : undefined;
  const { cspHeader, allowedOrigins } = buildMcpAppCspHeader(uiMeta?.csp);

  // Inject strict CSP meta tag into head if not present, never relying on bypassCSP.
  const cspMetaTag = `<meta http-equiv="Content-Security-Policy" content="${cspHeader.replaceAll('"', "&quot;")}">`;
  const hardenedHtml = /<head(\s[^>]*)?>/i.test(html)
    ? html.replace(/<head(\s[^>]*)?>/i, (m) => `${m}\n${cspMetaTag}`)
    : `<!doctype html><html><head><meta charset="utf-8">${cspMetaTag}</head><body>${html}</body></html>`;

  return {
    pluginDir: input.pluginDir,
    serverId: input.serverId,
    resourceUri: input.resourceUri,
    mimeType,
    html: hardenedHtml,
    cspHeader,
    allowedOrigins,
    ...(input.scrollable !== undefined ? { scrollable: input.scrollable } : {}),
    ...(input.hideFloatingComposer !== undefined
      ? { hideFloatingComposer: input.hideFloatingComposer }
      : {}),
  };
}
