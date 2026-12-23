export const BROWSER_PARTITION = "persist:larry-browser";
export const DEFAULT_BROWSER_VIEW_RADIUS = 6;

export const BROWSER_OVERLAY_TO_MAIN_CHANNEL = "browser:overlay:event" as const;
export const BROWSER_OVERLAY_TO_VIEW_CHANNEL = "browser:overlay:state" as const;
export const BROWSER_TAB_LOGIN_EVENT_CHANNEL = "browser:tab:loginEvent" as const;
export const BROWSER_TAB_NOTIFICATION_CHANNEL = "browser:tab:notification" as const;
export const BROWSER_TAB_NOTIFICATION_EVENT_CHANNEL = "browser:tab:notificationEvent" as const;
export const BROWSER_TAB_PLUGIN_SIGNAL_CHANNEL = "browser:tab:pluginSignal" as const;
export const BROWSER_TAB_PLUGIN_INJECT_CHANNEL = "browser:tab:pluginInject" as const;
export const BROWSER_TAB_PLUGIN_UNINJECT_CHANNEL = "browser:tab:pluginUninject" as const;
export const BROWSER_TAB_PLUGIN_COMMAND_CHANNEL = "browser:tab:pluginCommand" as const;
export const BROWSER_TAB_PLUGIN_COMMAND_RESULT_CHANNEL =
  "browser:tab:pluginCommandResult" as const;

export type BrowserControlMode = "idle" | "agent" | "handoff" | "annotate";

export type BrowserThemeMode = "dark" | "light";

export type BrowserUiLanguage = "en" | "zh";

export type BrowserRect = {
  x: number;
  y: number;
  w: number;
  h: number;
};

export type BrowserNormRect = {
  xRatio: number;
  wRatio: number;
};

export type BrowserAnnotationStyles = {
  fontSize?: string;
  fontWeight?: string;
  color?: string;
  backgroundColor?: string;
  borderRadius?: string;
  padding?: string;
};

export type BrowserTabSummary = {
  id: string;
  sessionId: string;
  url: string;
  title: string;
  favicon?: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  hasLoginForm?: boolean;
  savedAccounts?: string[];
  lastError?: string;
  createdAt: number;
};

export type BrowserTabLoginEvent =
  | {
      type: "form_state";
      origin: string;
      url: string;
      hasPasswordField: boolean;
    }
  | {
      type: "account_input";
      origin: string;
      account: string;
    }
  | {
      type: "candidate";
      origin: string;
      url: string;
      account: string;
      password: string;
    }
  | {
      type: "form_gone";
      origin: string;
      url: string;
    }
  | {
      type: "form_error";
      origin: string;
      url: string;
    };

export type BrowserWebNotificationSource = "notification" | "service_worker";
export type BrowserWebNotificationAction = "show" | "click" | "close";

export type BrowserTabNotificationPayload = {
  notificationId: string;
  action: BrowserWebNotificationAction;
  source: BrowserWebNotificationSource;
  origin: string;
  url: string;
  pageTitle: string;
  title: string;
  body: string;
  tag?: string;
  icon?: string;
  silent?: boolean;
  requireInteraction?: boolean;
  lang?: string;
  dir?: "auto" | "ltr" | "rtl";
  data?: unknown;
  timestamp: number;
};

export type BrowserWebNotificationEvent = BrowserTabNotificationPayload & {
  host: string;
  sessionId: string | null;
  tabId: string | null;
  isPopup: boolean;
};

export type BrowserWebNotificationDecision = {
  allowNative: boolean;
  suppressedByHook?: boolean;
  reason?: string;
};

export type BrowserPageNavigatedEvent = {
  url: string;
  origin: string;
  host: string;
  title: string;
  sessionId: string;
  tabId: string;
  isInPage: boolean;
  timestamp: number;
};

export type BrowserTabPluginInjectPayload = {
  pluginDir: string;
  injectionId: string;
  sha256: string;
  world: "main" | "isolated";
  code: string;
};

export type BrowserTabPluginUninjectPayload = {
  pluginDir: string;
  injectionId: string;
};

export type BrowserTabPluginCommandPayload = {
  pluginDir: string;
  injectionId: string;
  requestId: string;
  command: string;
  payload?: Record<string, unknown>;
};

export type BrowserTabPluginCommandResultPayload = {
  pluginDir: string;
  injectionId: string;
  requestId: string;
  ok: boolean;
  result?: unknown;
  error?: string;
};

export type BrowserTabPluginSignalPayload = {
  pluginDir: string;
  injectionId: string;
  kind: string;
  data?: unknown;
  url: string;
  origin: string;
  pageTitle: string;
  timestamp: number;
};

export type BrowserPluginSignalEvent = BrowserTabPluginSignalPayload & {
  host: string;
  sessionId: string;
  tabId: string;
};

export type BrowserControlState = {
  mode: BrowserControlMode;
  activeTabId: string | null;
  statusText?: string;
  handoffReason?: string;
  handoffMessage?: string;
  updatedAt: number;
};

export type BrowserSessionState = {
  sessionId: string;
  tabs: BrowserTabSummary[];
  activeTabId: string | null;
  control: BrowserControlState;
};

export type BrowserViewportBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
  borderRadius?: number;
  theme?: BrowserThemeMode;
  lang?: BrowserUiLanguage;
};

export type BrowserRevealEvent = {
  sessionId: string;
  tabId: string;
};

export type BrowserOverlayCursorState = {
  x: number;
  y: number;
  clicking?: boolean;
  clickSeq?: number;
  label?: string;
};

export type BrowserOverlayMark = {
  id: string;
  number: number;
  rect: BrowserRect;
  viewportRect?: BrowserRect;
  label: string;
  selector: string;
  comment: string;
  selected?: boolean;
};

export type BrowserOverlayHoverInfo = {
  viewportRect: BrowserRect;
  label: string;
  selector: string;
};

export type BrowserOverlayEditingState = {
  markId: string | null;
  isNew: boolean;
  label: string;
  selector: string;
  comment: string;
  viewportRect: BrowserRect;
};

export type BrowserOverlayStatePayload = {
  mode: BrowserControlMode;
  theme: BrowserThemeMode;
  lang?: BrowserUiLanguage;
  accent?: string;
  borderRadius?: number;
  statusText?: string;
  cursor?: BrowserOverlayCursorState | null;
  hover?: BrowserOverlayHoverInfo | null;
  marks: BrowserOverlayMark[];
  editing?: BrowserOverlayEditingState | null;
  flashRect?: BrowserRect | null;
};

export type BrowserOverlayEvent =
  | { event: "ready" }
  | { event: "stop_control" }
  | { event: "anno_hover"; x: number; y: number }
  | { event: "anno_hover_clear" }
  | { event: "anno_pick_point"; x: number; y: number }
  | { event: "anno_pick_region"; rect: BrowserRect }
  | { event: "anno_pin_click"; markId: string }
  | { event: "anno_comment_save"; markId: string | null; comment: string }
  | { event: "anno_comment_delete"; markId: string }
  | { event: "anno_popover_cancel" }
  | { event: "anno_escape" }
  | { event: "anno_wheel"; x: number; y: number; deltaX: number; deltaY: number };

export type BrowserPageAnnotationPick = {
  kind: "element" | "region";
  tabId: string;
  url: string;
  title: string;
  rect: BrowserRect;
  normRect?: BrowserNormRect;
  viewportRect: BrowserRect;
  scrollTop: number;
  viewportW: number;
  viewportH: number;
  selector: string;
  label: string;
  tag: string;
  text?: string;
  outerHtml?: string;
  styles?: BrowserAnnotationStyles | null;
  enclosedLabels?: string[];
  baseDataUrl?: string | null;
};

export type BrowserAnnotationHostEvent =
  | {
      type: "picked";
      sessionId: string;
      tabId: string;
      pick: BrowserPageAnnotationPick;
      comment: string;
    }
  | {
      type: "comment_updated";
      sessionId: string;
      tabId: string;
      markId: string;
      comment: string;
    }
  | {
      type: "mark_deleted";
      sessionId: string;
      tabId: string;
      markId: string;
    }
  | {
      type: "mark_selected";
      sessionId: string;
      tabId: string;
      markId: string | null;
    }
  | {
      type: "exit_annotate";
      sessionId: string;
      tabId: string;
    };

export type BrowserNavigateAction = "goto" | "back" | "forward" | "reload";

export type BrowserClearDataScope = "cache" | "all";

export const BROWSER_HISTORY_MAX_ENTRIES = 500;
export const BROWSER_HISTORY_MAX_URL_LENGTH = 2048;
export const BROWSER_HISTORY_MAX_TITLE_LENGTH = 512;
export const BROWSER_HISTORY_MAX_FAVICON_LENGTH = 1024;

export type BrowserHistoryEntry = {
  url: string;
  title: string;
  favicon?: string;
  visitCount: number;
  lastVisitedAt: number;
};

export type BrowserHistoryClearResult = {
  clearedCount: number;
  entries: BrowserHistoryEntry[];
};

export type BrowserHistoryRemoveResult = {
  removed: boolean;
  entries: BrowserHistoryEntry[];
};

export function normalizeBrowserHistoryUrl(rawUrl: string): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > BROWSER_HISTORY_MAX_URL_LENGTH) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!parsed.hostname) return null;
    const href = parsed.href;
    if (href.length > BROWSER_HISTORY_MAX_URL_LENGTH) return null;
    return href;
  } catch {
    return null;
  }
}

export function sanitizeBrowserHistoryTitle(rawTitle: unknown): string {
  if (typeof rawTitle !== "string") return "";
  const compact = rawTitle.replace(/\s+/g, " ").trim();
  if (!compact) return "";
  return compact.length > BROWSER_HISTORY_MAX_TITLE_LENGTH
    ? compact.slice(0, BROWSER_HISTORY_MAX_TITLE_LENGTH)
    : compact;
}

export function sanitizeBrowserHistoryFavicon(rawFavicon: unknown): string | undefined {
  if (typeof rawFavicon !== "string") return undefined;
  const trimmed = rawFavicon.trim();
  if (!trimmed || trimmed.length > BROWSER_HISTORY_MAX_FAVICON_LENGTH) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    return parsed.href;
  } catch {
    return undefined;
  }
}

export function normalizeBrowserHistoryEntry(raw: unknown): BrowserHistoryEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const url = typeof rec.url === "string" ? normalizeBrowserHistoryUrl(rec.url) : null;
  if (!url) return null;
  const title = sanitizeBrowserHistoryTitle(rec.title);
  const favicon = sanitizeBrowserHistoryFavicon(rec.favicon);
  const visitCountRaw = Number(rec.visitCount);
  const visitCount =
    Number.isFinite(visitCountRaw) && visitCountRaw >= 1
      ? Math.floor(visitCountRaw)
      : 1;
  const lastVisitedRaw = Number(rec.lastVisitedAt);
  const lastVisitedAt =
    Number.isFinite(lastVisitedRaw) && lastVisitedRaw >= 0
      ? Math.floor(lastVisitedRaw)
      : 0;
  return {
    url,
    title,
    ...(favicon ? { favicon } : {}),
    visitCount,
    lastVisitedAt,
  };
}

export function sortBrowserHistoryEntries(
  entries: BrowserHistoryEntry[],
): BrowserHistoryEntry[] {
  return entries.sort(
    (a, b) =>
      b.lastVisitedAt - a.lastVisitedAt ||
      b.visitCount - a.visitCount ||
      a.url.localeCompare(b.url),
  );
}

export function formatBrowserHistoryUrlDisplay(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const schemeFree = trimmed.replace(/^https?:\/\//i, "");
    if (parsed.pathname === "/" && !parsed.search && !parsed.hash) {
      return schemeFree.replace(/\/$/, "");
    }
    return schemeFree;
  } catch {
    return trimmed;
  }
}

function stripUrlDisplayPrefix(rawUrl: string): string {
  return rawUrl
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "");
}

export function filterBrowserHistory(
  entries: readonly BrowserHistoryEntry[],
  query: string,
  options?: { limit?: number; excludeUrl?: string },
): BrowserHistoryEntry[] {
  const limit = Math.max(0, options?.limit ?? 8);
  if (limit === 0 || entries.length === 0) return [];
  const normalizedExclude = options?.excludeUrl
    ? normalizeBrowserHistoryUrl(options.excludeUrl)
    : null;
  const needle = query.trim().toLowerCase();

  if (!needle) {
    const out: BrowserHistoryEntry[] = [];
    for (const entry of entries) {
      if (normalizedExclude && entry.url === normalizedExclude) continue;
      out.push(entry);
      if (out.length >= limit) break;
    }
    return out;
  }

  const normalizedNeedle = stripUrlDisplayPrefix(needle);
  const scored: Array<{ entry: BrowserHistoryEntry; rank: number }> = [];
  for (const entry of entries) {
    const lowerUrl = entry.url.toLowerCase();
    const shortUrl = stripUrlDisplayPrefix(entry.url);
    const lowerTitle = entry.title.toLowerCase();
    let host = "";
    try {
      host = new URL(entry.url).host.toLowerCase().replace(/^www\./, "");
    } catch {
      host = "";
    }

    let rank = -1;
    if (host && normalizedNeedle && host.startsWith(normalizedNeedle)) {
      rank = 0;
    } else if (
      lowerUrl.startsWith(needle) ||
      (normalizedNeedle && shortUrl.startsWith(normalizedNeedle)) ||
      (lowerTitle && lowerTitle.startsWith(needle))
    ) {
      rank = 1;
    } else if (
      lowerUrl.includes(needle) ||
      (normalizedNeedle && shortUrl.includes(normalizedNeedle)) ||
      lowerTitle.includes(needle)
    ) {
      rank = 2;
    }
    if (rank >= 0) {
      scored.push({ entry, rank });
    }
  }

  scored.sort(
    (a, b) =>
      a.rank - b.rank ||
      b.entry.lastVisitedAt - a.entry.lastVisitedAt ||
      b.entry.visitCount - a.entry.visitCount,
  );
  return scored.slice(0, limit).map((item) => item.entry);
}

const ALLOWED_PROTOCOLS = new Set(["http:", "https:", "about:"]);

export function isAllowedBrowserNavigationUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (trimmed === "about:blank") return true;
  try {
    const parsed = new URL(trimmed);
    if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) return false;
    if (parsed.protocol === "about:") return parsed.href === "about:blank";
    return Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

const LOCAL_HOST_RE =
  /^(localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\]|(?:\d{1,3}\.){3}\d{1,3})(:\d+)?(\/.*)?$/i;
const BARE_DOMAIN_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+(:\d+)?(\/.*)?$/i;

export function normalizeBrowserInputUrl(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  if (trimmed === "about:blank") return "about:blank";

  // Reject explicit disallowed schemes immediately (file:, javascript:, data:, chrome:, etc.).
  const schemeMatch = trimmed.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
  if (schemeMatch) {
    const scheme = `${schemeMatch[1]!.toLowerCase()}:`;
    if (scheme === "http:" || scheme === "https:") {
      return isAllowedBrowserNavigationUrl(trimmed) ? new URL(trimmed).href : null;
    }
    // Could be localhost:3000 or 127.0.0.1:8080 where schemeMatch matched "localhost:".
    if (LOCAL_HOST_RE.test(trimmed)) {
      const candidate = `http://${trimmed}`;
      return isAllowedBrowserNavigationUrl(candidate) ? new URL(candidate).href : null;
    }
    return null;
  }

  if (LOCAL_HOST_RE.test(trimmed)) {
    const candidate = `http://${trimmed}`;
    return isAllowedBrowserNavigationUrl(candidate) ? new URL(candidate).href : null;
  }

  if (!/\s/.test(trimmed) && BARE_DOMAIN_RE.test(trimmed)) {
    const candidate = `https://${trimmed}`;
    return isAllowedBrowserNavigationUrl(candidate) ? new URL(candidate).href : null;
  }

  // Treat plain text queries as a web search.
  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
}

export function formatBrowserTabLabel(title: string, url: string): string {
  const cleanTitle = title.trim();
  if (cleanTitle) return cleanTitle;
  const cleanUrl = url.trim();
  if (!cleanUrl || cleanUrl === "about:blank") return "New Tab";
  try {
    const parsed = new URL(cleanUrl);
    return parsed.host || cleanUrl;
  } catch {
    return cleanUrl;
  }
}

export function buildCleanChromeUserAgent(
  rawUa: string,
  chromeVersion?: string,
): string {
  const chromeMatch = rawUa.match(/Chrome\/([\d.]+)/);
  const resolvedChrome =
    (chromeVersion && chromeVersion.trim()) ||
    chromeMatch?.[1] ||
    "136.0.0.0";
  const parenMatch = rawUa.match(/Mozilla\/5\.0\s*(\([^)]+\))/);
  const platformParen =
    parenMatch?.[1] ?? "(Macintosh; Intel Mac OS X 10_15_7)";
  return `Mozilla/5.0 ${platformParen} AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${resolvedChrome} Safari/537.36`;
}

export function buildCleanChromeClientHints(chromeVersion: string): {
  secChUa: string;
  secChUaFullVersionList: string;
} {
  const cleanFull = chromeVersion.trim() || "136.0.0.0";
  const major = cleanFull.split(".")[0] || "136";
  return {
    secChUa: `"Chromium";v="${major}", "Google Chrome";v="${major}", "Not.A/Brand";v="99"`,
    secChUaFullVersionList: `"Chromium";v="${cleanFull}", "Google Chrome";v="${cleanFull}", "Not.A/Brand";v="99.0.0.0"`,
  };
}

const AUTH_POPUP_HOSTS = new Set([
  "accounts.google.com",
  "accounts.youtube.com",
  "appleid.apple.com",
  "login.microsoftonline.com",
  "login.live.com",
  "open.weixin.qq.com",
  "open.feishu.cn",
  "passport.feishu.cn",
  "oauth.aliyun.com",
]);

const AUTH_POPUP_HOST_SUFFIXES = [
  ".firebaseapp.com",
  ".auth0.com",
  ".okta.com",
  ".clerk.accounts.dev",
  ".b2clogin.com",
];

const AUTH_POPUP_PATH_RE =
  /(\/__\/auth\/|\/oauth2?\/|\/login\/oauth|\/o\/oauth2|\/authorize\b|\/sso\/)/i;

const POPUP_FEATURES_RE =
  /\b(width|height|innerwidth|innerheight|popup|dialog|left|top)\s*=/i;

export function shouldAllowBrowserPopupWindow(details: {
  url: string;
  disposition?: string;
  features?: string;
  frameName?: string;
}): boolean {
  const rawUrl = (details.url ?? "").trim();

  // Synchronous blank popups opened by JS (e.g. Firebase signInWithPopup) that redirect asynchronously.
  if (rawUrl === "" || rawUrl === "about:blank") {
    return true;
  }

  // Never allow popups to disallowed protocols (file:, javascript:, chrome:, jellybot-file:, etc.).
  if (!isAllowedBrowserNavigationUrl(rawUrl)) {
    return false;
  }

  if (details.disposition === "new-window") {
    return true;
  }

  if (details.features && POPUP_FEATURES_RE.test(details.features)) {
    return true;
  }

  const frameName = (details.frameName ?? "").trim().toLowerCase();
  if (
    frameName &&
    frameName !== "_blank" &&
    frameName !== "_self" &&
    frameName !== "_top" &&
    frameName !== "_parent"
  ) {
    return true;
  }

  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (AUTH_POPUP_HOSTS.has(host)) return true;
    if (AUTH_POPUP_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
      return true;
    }
    if (AUTH_POPUP_PATH_RE.test(parsed.pathname)) {
      return true;
    }
  } catch {
    return false;
  }

  return false;
}

