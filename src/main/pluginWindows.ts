import { BrowserWindow, session as electronSession } from "electron";
import { pathToFileURL } from "node:url";
import { resolveSafeSubpath } from "../plugins/jsonc.js";
import { buildMcpAppCspHeader } from "../plugins/mcpApps.js";
import type { PluginHostEnvironment } from "../plugins/types.js";

const openWindows = new Map<string, BrowserWindow>();

function windowKey(pluginDir: string, windowId: string): string {
  return `${pluginDir}:${windowId}`;
}

export async function openPluginWindow(input: {
  pluginDir: string;
  installPath: string;
  windowId: string;
  title: string;
  entry: string;
  width?: number;
  height?: number;
  cspOrigins?: string[];
  parent?: BrowserWindow | null;
  env?: PluginHostEnvironment;
}): Promise<void> {
  const key = windowKey(input.pluginDir, input.windowId);
  const existing = openWindows.get(key);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    return;
  }

  const resolvedEntry = resolveSafeSubpath(input.installPath, input.entry);
  if (!resolvedEntry) {
    throw new Error(`Unsafe plugin window entry path: ${input.entry}`);
  }

  const partition = `plugin-${input.pluginDir}`;
  const pluginSess = electronSession.fromPartition(partition, { cache: false });
  const { cspHeader } = buildMcpAppCspHeader(
    input.cspOrigins && input.cspOrigins.length > 0
      ? { connectDomains: input.cspOrigins, resourceDomains: input.cspOrigins }
      : undefined,
  );

  // Enforce strict CSP on every response — never bypassCSP!
  pluginSess.webRequest.onHeadersReceived((details, callback) => {
    const headers = { ...(details.responseHeaders ?? {}) };
    headers["Content-Security-Policy"] = [cspHeader];
    callback({ responseHeaders: headers });
  });

  const win = new BrowserWindow({
    width: input.width ?? 680,
    height: input.height ?? 520,
    minWidth: 320,
    minHeight: 240,
    title: input.title,
    autoHideMenuBar: true,
    show: false,
    ...(input.env
      ? { backgroundColor: input.env.theme === "light" ? "#f8fafc" : "#141414" }
      : {}),
    ...(input.parent && !input.parent.isDestroyed() ? { parent: input.parent } : {}),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      partition,
      webSecurity: true,
    },
  });

  const baseEntryUrl = pathToFileURL(resolvedEntry);
  const basePathname = baseEntryUrl.pathname;
  const entryUrl = new URL(baseEntryUrl.href);
  if (input.env) {
    entryUrl.searchParams.set("lang", input.env.language);
    entryUrl.searchParams.set("locale", input.env.locale);
    entryUrl.searchParams.set("platform", input.env.platform);
    entryUrl.searchParams.set("arch", input.env.arch);
    entryUrl.searchParams.set("theme", input.env.theme);
    entryUrl.searchParams.set("accent", input.env.accent);
    entryUrl.searchParams.set("onAccent", input.env.onAccent);
  }
  const isAllowedWindowUrl = (targetUrl: string): boolean => {
    try {
      const parsed = new URL(targetUrl);
      return parsed.protocol === "file:" && parsed.pathname === basePathname;
    } catch {
      return false;
    }
  };

  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, url) => {
    if (!isAllowedWindowUrl(url)) {
      event.preventDefault();
    }
  });
  win.webContents.on("will-redirect", (event, url) => {
    if (!isAllowedWindowUrl(url)) {
      event.preventDefault();
    }
  });

  openWindows.set(key, win);
  win.on("closed", () => {
    if (openWindows.get(key) === win) {
      openWindows.delete(key);
    }
  });
  win.once("ready-to-show", () => {
    if (!win.isDestroyed()) win.show();
  });

  await win.loadURL(entryUrl.href);
}

export function broadcastPluginWindowsEnvironment(env: PluginHostEnvironment): void {
  const serialized = JSON.stringify(env);
  const script = `(() => {
    const env = ${serialized};
    window.__LARRY_ENV__ = env;
    const root = document.documentElement;
    if (root) {
      root.dataset.theme = env.theme;
      root.lang = env.locale;
    }
    window.dispatchEvent(new CustomEvent("larry:env-changed", { detail: env }));
  })();`;
  for (const win of openWindows.values()) {
    if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
    void win.webContents.executeJavaScript(script, false).catch(() => undefined);
  }
}

export async function closePluginWindows(pluginDir: string): Promise<void> {
  const prefix = `${pluginDir}:`;
  for (const [key, win] of [...openWindows.entries()]) {
    if (!key.startsWith(prefix)) continue;
    openWindows.delete(key);
    if (!win.isDestroyed()) {
      win.destroy();
    }
  }
}

export async function closeAllPluginWindows(): Promise<void> {
  for (const [key, win] of [...openWindows.entries()]) {
    openWindows.delete(key);
    if (!win.isDestroyed()) {
      win.destroy();
    }
  }
}
