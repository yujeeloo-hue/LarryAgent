import { BrowserWindow, ipcMain, type WebContents } from "electron";
import { basename, join } from "node:path";
import { t } from "../i18n/t.js";
import type { DirectoryHistoryDetails } from "../shared/directoryHistory.js";
import type { VcsAuthRequestPayload } from "../vcs/vcsAuth.js";
import {
  isDirectoryHistoryRevision,
  loadDirectoryHistoryDetails,
  loadDirectoryHistoryDiff,
  loadDirectoryHistoryPage,
  resolveDirectoryHistory,
  resolveGitHistoryHead,
  type DirectoryHistoryTarget,
} from "./directoryHistory.js";
import { attachWindowControlsEvents, bringWindowToFront, showWhenReady } from "./windowControls.js";
import { resolveWindowBackground } from "./windowTheme.js";

type HistoryWindow = {
  window: BrowserWindow;
  target: DirectoryHistoryTarget;
  gitHead?: string | null;
  details: Map<string, DirectoryHistoryDetails>;
};

const windows = new Map<WebContents, HistoryWindow>();

export function sendDirectoryHistoryAuthRequest(payload: VcsAuthRequestPayload): boolean {
  if (payload.vcs !== "svn" || payload.operation !== "History") return false;
  const history = [...windows.values()].find(({ target }) => target.directory === payload.context);
  if (!history || history.window.isDestroyed()) return false;
  bringWindowToFront(history.window);
  history.window.webContents.send("vcs:authRequest", payload);
  return true;
}

function historyFor(sender: WebContents): HistoryWindow {
  const history = windows.get(sender);
  if (!history) throw new Error("Directory History window is unavailable.");
  return history;
}

async function showDirectoryHistory(
  target: DirectoryHistoryTarget,
  owner: BrowserWindow | null,
  icon: string | undefined,
): Promise<void> {
  const backgroundColor = await resolveWindowBackground();
  const existing = [...windows.values()].find(({ target: current }) => current.directory === target.directory);
  if (existing) {
    bringWindowToFront(existing.window);
    return;
  }
  const isMac = process.platform === "darwin";
  const window = new BrowserWindow({
    width: 1170,
    height: 760,
    minWidth: 690,
    minHeight: 455,
    show: false,
    title: t("History · {name}", { name: basename(target.directory) || target.directory }),
    titleBarStyle: isMac ? "hiddenInset" : process.platform === "win32" ? "hidden" : "default",
    backgroundColor,
    ...(owner && !owner.isDestroyed() ? { parent: owner } : {}),
    ...(icon ? { icon } : {}),
    ...(isMac ? { trafficLightPosition: { x: 14, y: 13 } } : {}),
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const sender = window.webContents;
  windows.set(sender, { window, target, details: new Map() });
  window.on("closed", () => windows.delete(sender));
  attachWindowControlsEvents(window);
  showWhenReady(window);

  try {
    const base = process.env.ELECTRON_RENDERER_URL;
    if (base) await window.loadURL(new URL("directory-history.html", `${base.replace(/\/$/, "")}/`).href);
    else await window.loadFile(join(__dirname, "../renderer/directory-history.html"));
  } catch (error) {
    if (window.isDestroyed()) return;
    window.close();
    throw error;
  }
}

export function registerDirectoryHistoryIpc(resolveIcon: () => string | undefined): void {
  ipcMain.handle("directoryHistory:detect", async (_event, directory: unknown) =>
    (await resolveDirectoryHistory(directory))?.kind ?? null,
  );
  ipcMain.handle("directoryHistory:open", async (event, directory: unknown) => {
    const target = await resolveDirectoryHistory(directory);
    if (!target) throw new Error(t("Version history is unavailable for this folder."));
    await showDirectoryHistory(target, BrowserWindow.fromWebContents(event.sender), resolveIcon());
  });
  ipcMain.handle("directoryHistory:info", ({ sender }) => {
    const { target } = historyFor(sender);
    return { directory: target.directory, kind: target.kind };
  });
  ipcMain.handle("directoryHistory:page", async ({ sender }, cursor: unknown, refresh: unknown) => {
    if (cursor !== null && (typeof cursor !== "number" || !Number.isSafeInteger(cursor) || cursor < 0)) {
      throw new Error("Invalid history cursor.");
    }
    const history = historyFor(sender);
    const head = history.target.kind === "git" && (history.gitHead === undefined || refresh === true)
      ? await resolveGitHistoryHead(history.target)
      : history.gitHead ?? null;
    const page = await loadDirectoryHistoryPage(history.target, cursor, head);
    history.gitHead = head;
    if (refresh === true) history.details.clear();
    return page;
  });
  ipcMain.handle("directoryHistory:details", async ({ sender }, revision: unknown) => {
    const { target, details } = historyFor(sender);
    if (!isDirectoryHistoryRevision(target, revision)) throw new Error("Invalid history revision.");
    const cached = details.get(revision);
    if (cached) return cached;
    const result = await loadDirectoryHistoryDetails(target, revision);
    details.set(revision, result);
    if (details.size > 4) details.delete(details.keys().next().value!);
    return result;
  });
  ipcMain.handle("directoryHistory:diff", async ({ sender }, revision: unknown, index: unknown) => {
    const { target, details } = historyFor(sender);
    if (!isDirectoryHistoryRevision(target, revision) || typeof index !== "number" || !Number.isSafeInteger(index)) {
      throw new Error("Invalid history change.");
    }
    const commit = details.get(revision) ?? await loadDirectoryHistoryDetails(target, revision);
    const change = commit.changes[index];
    if (!change) throw new Error("Invalid history change.");
    return loadDirectoryHistoryDiff(target, revision, change);
  });
}
