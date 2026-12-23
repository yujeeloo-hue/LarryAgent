import {
  BrowserWindow,
  type BrowserWindowConstructorOptions,

} from "electron";
import { join } from "node:path";
import { attachWindowControlsEvents, showWhenReady } from "./windowControls.js";

let changesWindow: BrowserWindow | null = null;
let lastWorkspacePath = "";

function isAlive(win: BrowserWindow | null): win is BrowserWindow {
  return win != null && !win.isDestroyed();
}

export type OpenWorkspaceChangesCheckpoint = {
  sessionId: string;
  turnAnchorMessageId: string;
  pathKey?: string | undefined;
};

function loadChangesPage(
  win: BrowserWindow,
  workspacePath: string,
  relativePath: string,
  checkpoint?: OpenWorkspaceChangesCheckpoint,
): void {
  const query: Record<string, string> = { workspacePath };
  if (relativePath) query.relativePath = relativePath;
  if (checkpoint) {
    query.sessionId = checkpoint.sessionId;
    query.turnAnchorMessageId = checkpoint.turnAnchorMessageId;
    if (checkpoint.pathKey) query.pathKey = checkpoint.pathKey;
  }
  if (process.env.ELECTRON_RENDERER_URL) {
    const base = process.env.ELECTRON_RENDERER_URL.replace(/\/$/, "");
    const params = new URLSearchParams(query);
    void win.loadURL(`${base}/changes.html?${params.toString()}`);
    return;
  }
  void win.loadFile(join(__dirname, "../renderer/changes.html"), { query });
}

function sendTarget(
  win: BrowserWindow,
  workspacePath: string,
  relativePath: string,
  checkpoint?: OpenWorkspaceChangesCheckpoint,
): void {
  win.webContents.send("workspace-changes:setWorkspacePath", {
    workspacePath,
    ...(relativePath ? { relativePath } : {}),
    ...(checkpoint
      ? {
          sessionId: checkpoint.sessionId,
          turnAnchorMessageId: checkpoint.turnAnchorMessageId,
          ...(checkpoint.pathKey ? { pathKey: checkpoint.pathKey } : {}),
        }
      : {}),
  });
}

/** Re-point an open window; the selected file rides along when given. */
function notifyWorkspaceTarget(
  win: BrowserWindow,
  workspacePath: string,
  relativePath: string,
  checkpoint?: OpenWorkspaceChangesCheckpoint,
): void {
  if (win.webContents.isLoading()) {
    win.webContents.once("did-finish-load", () => {
      if (!win.isDestroyed()) sendTarget(win, workspacePath, relativePath, checkpoint);
    });
    return;
  }
  sendTarget(win, workspacePath, relativePath, checkpoint);
}

import { resolveWindowBackground } from "./windowTheme.js";
import { t } from "../i18n/t.js";

export async function openWorkspaceChangesWindow(opts: {
  workspacePath: string;
  relativePath?: string | undefined;
  checkpoint?: OpenWorkspaceChangesCheckpoint | undefined;
  owner?: BrowserWindow | null;
  iconPath?: string | undefined;
}): Promise<void> {
  const workspacePath = opts.workspacePath.trim();
  if (!workspacePath) return;
  const relativePath = (opts.relativePath ?? "").trim();
  const checkpoint = opts.checkpoint;
  lastWorkspacePath = workspacePath;

  if (isAlive(changesWindow)) {
    notifyWorkspaceTarget(changesWindow, workspacePath, relativePath, checkpoint);
    if (changesWindow.isMinimized()) changesWindow.restore();
    changesWindow.show();
    changesWindow.focus();
    return;
  }

  const isMac = process.platform === "darwin";
  const owner =
    opts.owner && !opts.owner.isDestroyed() ? opts.owner : undefined;

  const windowOpts: BrowserWindowConstructorOptions = {
    width: 960,
    height: 720,
    minWidth: 640,
    minHeight: 420,
    title: t("Changes"),
    show: false,
    backgroundColor: await resolveWindowBackground(),
    titleBarStyle: isMac ? "hiddenInset" : "hidden",
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  };
  if (opts.iconPath) windowOpts.icon = opts.iconPath;
  if (owner) windowOpts.parent = owner;
  if (isMac) windowOpts.trafficLightPosition = { x: 14, y: 13 };

  const win = new BrowserWindow(windowOpts);
  attachWindowControlsEvents(win);

  changesWindow = win;
  win.on("closed", () => {
    if (changesWindow === win) changesWindow = null;
  });

  showWhenReady(win);

  loadChangesPage(win, workspacePath, relativePath, checkpoint);
}

export function closeWorkspaceChangesWindow(): void {
  if (!isAlive(changesWindow)) return;
  changesWindow.close();
  changesWindow = null;
}

