import { app, BrowserWindow, ipcMain, screen } from "electron";
import type { Rectangle } from "electron";
import { join } from "node:path";
import { readWorkspaceSettings } from "../settings/index.js";
import { resolveThemeId } from "../settings/types.js";
import {
  clampUsagePopupHeight,
  computeAnchoredUsagePopupRect,
  computeDraggedUsagePopupRect,
  computeUsagePopupRect,
  USAGE_POPUP_DEFAULT_HEIGHT,
  USAGE_POPUP_WIDTH,
} from "./usagePopupGeometry.js";


export const USAGE_POPUP_ACTION_CHANNEL = "usagePopup:action";
export const USAGE_POPUP_PRESENT_CHANNEL = "usagePopup:present";

export type UsagePopupAction =
  | { type: "close" }
  | { type: "resize"; height: number }
  | { type: "drag-start" }
  | { type: "drag-move" }
  | { type: "drag-end" }
  | { type: "toggle-pin" }
  | { type: "reveal-ready"; seq: number }
  | { type: "new-task" }
  | { type: "settings" };

export type UsagePopupPresentPayload = {
  theme?: string;
  accentColor?: string | null;
  visible?: boolean;
  pinned?: boolean;
  revealSeq?: number;
};

export type UsagePopupDeps = {
  getMainWindow: () => BrowserWindow | undefined;
  onNewTask: () => void;
  onSettings: () => void;
};

export type UsagePopupController = {
  toggle: (trayBounds: Rectangle) => void;
  reopen: (trayBounds: Rectangle) => void;
  close: () => void;
  isOpen: () => boolean;
  prewarm: () => void;
};

export type TrayHostDeps = {
  isMainWindowOpen: () => boolean;
  openMainWindow: () => void;
  isMainWindowForeground: () => boolean;
  focusMainWindow: () => void;
};

const BLUR_CLOSE_DEBOUNCE_MS = 100;

const BLUR_CLOSE_POPUP = process.platform === "darwin";
const REVEAL_HANDSHAKE_FALLBACK_MS = 120;

function macPanelBackground(theme: string): string {
  if (theme === "light") return "#ffffff";
  return "#1b1b1b";
}

const MAC_LIGHT_PANEL_OPACITY = 0.95;

async function resolvePopupAppearance(): Promise<{
  theme: string;
  accentColor: string | null;
}> {
  try {
    const settings = await readWorkspaceSettings(app.getPath("userData"));
    return {
      theme: resolveThemeId(settings),
      accentColor: settings?.accentColor ?? null,
    };
  } catch {
    return { theme: "dark", accentColor: null };
  }
}

function sameRect(a: Rectangle, b: Rectangle): boolean {
  return (
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height
  );
}

function loadPopupPage(win: BrowserWindow, query: Record<string, string>): void {
  if (process.env.ELECTRON_RENDERER_URL) {
    const base = process.env.ELECTRON_RENDERER_URL.replace(/\/$/, "");
    const params = new URLSearchParams(query);
    void win.loadURL(`${base}/usage-popup.html?${params.toString()}`);
    return;
  }
  void win.loadFile(join(__dirname, "../renderer/usage-popup.html"), {
    query,
  });
}

export function setupUsagePopup(deps: UsagePopupDeps): UsagePopupController {
  let popupWin: BrowserWindow | null = null;
  let blurTimer: ReturnType<typeof setTimeout> | null = null;
  let creating: Promise<void> | null = null;
  let pageReady = false;
  let pendingShow = false;
  let presentSeq = 0;
  let pendingRevealSeq: number | null = null;
  let revealFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let pinned = false;
  let quitting = false;
  let dragState: {
    startCursor: { x: number; y: number };
    startBounds: Rectangle;
  } | null = null;
  let userOrigin: { x: number; y: number } | null = null;
  let lastHeight = USAGE_POPUP_DEFAULT_HEIGHT;
  let lastLayout: {
    trayBounds: Rectangle;
    workArea: Rectangle;
    displayBounds: Rectangle;
  } | null = null;

  function cancelBlurTimer(): void {
    if (blurTimer) {
      clearTimeout(blurTimer);
      blurTimer = null;
    }
  }

  function clearRevealTimer(): void {
    if (revealFallbackTimer) {
      clearTimeout(revealFallbackTimer);
      revealFallbackTimer = null;
    }
  }

  function applyPinState(win: BrowserWindow): void {
    if (BLUR_CLOSE_POPUP || win.isDestroyed()) return;
    win.setAlwaysOnTop(pinned, pinned ? "screen-saver" : "normal");
  }

  function finishReveal(seq: number): void {
    if (pendingRevealSeq !== seq || seq !== presentSeq) return;
    pendingRevealSeq = null;
    clearRevealTimer();
    const win = popupWin;
    if (!win || win.isDestroyed()) return;
    revealWindow(win);
  }

  function close(): void {
    presentSeq += 1;
    pendingRevealSeq = null;
    clearRevealTimer();
    cancelBlurTimer();
    pendingShow = false;
    dragState = null;
    const win = popupWin;
    if (!win || win.isDestroyed() || !win.isVisible()) return;
    win.hide();
    win.webContents.send(USAGE_POPUP_PRESENT_CHANNEL, { visible: false });
  }

  function forgetWindow(win: BrowserWindow): void {
    if (popupWin === win) {
      popupWin = null;
      pageReady = false;
      pendingShow = false;
      pendingRevealSeq = null;
      clearRevealTimer();
      dragState = null;
      userOrigin = null;
    }
    cancelBlurTimer();
  }

  function layout(height: number): void {
    const win = popupWin;
    if (!win || win.isDestroyed() || !lastLayout) return;
    const rect = userOrigin
      ? computeAnchoredUsagePopupRect({
          origin: userOrigin,
          workArea: screen.getDisplayMatching(win.getBounds()).workArea,
          size: { width: USAGE_POPUP_WIDTH, height },
        })
      : computeUsagePopupRect({
          platform: process.platform,
          trayBounds: lastLayout.trayBounds,
          workArea: lastLayout.workArea,
          displayBounds: lastLayout.displayBounds,
          size: { width: USAGE_POPUP_WIDTH, height },
        });
    const nextBounds: Rectangle = {
      ...rect,
      width: USAGE_POPUP_WIDTH,
      height: rect.height,
    };
    if (userOrigin) {
      userOrigin = { x: nextBounds.x, y: nextBounds.y };
    }
    if (dragState) {
      dragState.startBounds = {
        ...dragState.startBounds,
        width: nextBounds.width,
        height: nextBounds.height,
      };
    }
    if (win.isVisible() && sameRect(win.getBounds(), nextBounds)) return;
    win.setBounds(nextBounds);
  }

  function resolveDisplay(trayBounds: Rectangle) {
    if (trayBounds.width > 0 && trayBounds.height > 0) {
      return screen.getDisplayMatching(trayBounds);
    }
    try {
      const cursor = screen.getCursorScreenPoint();
      if (Number.isFinite(cursor.x) && Number.isFinite(cursor.y)) {
        return screen.getDisplayNearestPoint(cursor);
      }
    } catch {
      // Fall through to main window / primary display.
    }
    const main = deps.getMainWindow();
    return main && !main.isDestroyed()
      ? screen.getDisplayMatching(main.getBounds())
      : screen.getPrimaryDisplay();
  }

  function prewarmRect(): Rectangle {
    const workArea = screen.getPrimaryDisplay().workArea;
    return {
      x: workArea.x,
      y: workArea.y,
      width: USAGE_POPUP_WIDTH,
      height: lastHeight,
    };
  }

  function createWindow(rect: Rectangle, theme: string): void {
    const macPanel = process.platform === "darwin";
    const win = new BrowserWindow({
      ...rect,
      width: USAGE_POPUP_WIDTH,
      height: rect.height,
      useContentSize: true,
      show: false,
      frame: false,
      transparent: !macPanel,
      backgroundColor: macPanel ? macPanelBackground(theme) : "#00000000",
      hasShadow: macPanel,
      roundedCorners: macPanel,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: true,
      alwaysOnTop: macPanel ? true : pinned,
      webPreferences: {
        preload: join(__dirname, "../preload/index.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    popupWin = win;
    pageReady = false;
    if (macPanel && theme === "light") win.setOpacity(MAC_LIGHT_PANEL_OPACITY);
    if (macPanel) {
      win.setAlwaysOnTop(true, "floating");
    } else if (pinned) {
      win.setAlwaysOnTop(true, "screen-saver");
    }

    win.on("show", () => {
      pendingShow = false;
    });
    win.on("closed", () => forgetWindow(win));
    win.on("hide", () => {
      cancelBlurTimer();
      dragState = null;
    });
    if (BLUR_CLOSE_POPUP) {
      win.on("blur", () => {
        cancelBlurTimer();
        blurTimer = setTimeout(() => {
          if (popupWin === win) close();
        }, BLUR_CLOSE_DEBOUNCE_MS);
      });
      win.on("focus", cancelBlurTimer);
    }
    win.webContents.on("render-process-gone", (_event, details) => {
      console.error("[usage-popup] renderer gone — recreating on next open", {
        reason: details?.reason,
      });
      forgetWindow(win);
      if (!win.isDestroyed()) win.destroy();
    });

    loadPopupPage(win, { theme });
  }

  function ensureWindow(): Promise<BrowserWindow | null> {
    const existing = popupWin;
    if (existing && !existing.isDestroyed()) return Promise.resolve(existing);
    if (quitting) return Promise.resolve(null);
    if (!creating) {
      creating = (async () => {
        const { theme } = await resolvePopupAppearance();
        if (quitting) return;
        const raced = popupWin;
        if (raced && !raced.isDestroyed()) return;
        createWindow(prewarmRect(), theme);
      })();
      creating.catch(() => {}).finally(() => {
        creating = null;
      });
    }
    return creating.then(() => {
      const win = popupWin;
      return win && !win.isDestroyed() ? win : null;
    });
  }

  function revealWindow(win: BrowserWindow): void {
    if (win.isVisible()) return;
    if (BLUR_CLOSE_POPUP) {
      win.show();
    } else {
      win.showInactive();
      win.moveTop();
    }
  }

  function syncAppearanceAndPresent(win: BrowserWindow): void {
    void resolvePopupAppearance().then(({ theme, accentColor }) => {
      const w = popupWin;
      if (!w || w !== win || w.isDestroyed() || !w.isVisible()) return;
      if (process.platform === "darwin") {
        w.setBackgroundColor(macPanelBackground(theme));
        w.setOpacity(
          theme === "light" ? MAC_LIGHT_PANEL_OPACITY : 1,
        );
      }
      w.webContents.send(USAGE_POPUP_PRESENT_CHANNEL, {
        theme,
        accentColor,
        visible: true,
        pinned,
      });
    });
  }

  async function present(trayBounds: Rectangle): Promise<void> {
    const seq = ++presentSeq;
    pendingRevealSeq = null;
    clearRevealTimer();
    dragState = null;
    userOrigin = null;
    const display = resolveDisplay(trayBounds);
    lastLayout = {
      trayBounds,
      workArea: display.workArea,
      displayBounds: display.bounds,
    };
    const rect = computeUsagePopupRect({
      platform: process.platform,
      trayBounds,
      workArea: display.workArea,
      displayBounds: display.bounds,
      size: { width: USAGE_POPUP_WIDTH, height: lastHeight },
    });

    const [win, appearance] = await Promise.all([
      ensureWindow(),
      resolvePopupAppearance(),
    ]);
    if (seq !== presentSeq || !win || win !== popupWin) return;
    const nextBounds: Rectangle = {
      ...rect,
      width: USAGE_POPUP_WIDTH,
      height: rect.height,
    };
    if (!sameRect(win.getBounds(), nextBounds)) {
      win.setBounds(nextBounds);
    }
    if (process.platform === "darwin") {
      win.setBackgroundColor(macPanelBackground(appearance.theme));
      win.setOpacity(
        appearance.theme === "light" ? MAC_LIGHT_PANEL_OPACITY : 1,
      );
    }
    if (!pageReady) {
      pendingShow = true;
      return;
    }
    if (win.isVisible()) {
      win.webContents.send(USAGE_POPUP_PRESENT_CHANNEL, {
        theme: appearance.theme,
        accentColor: appearance.accentColor,
        visible: true,
        pinned,
      });
      return;
    }
    if (BLUR_CLOSE_POPUP) {
      win.webContents.send(USAGE_POPUP_PRESENT_CHANNEL, {
        theme: appearance.theme,
        accentColor: appearance.accentColor,
        visible: true,
        pinned,
      });
      revealWindow(win);
      return;
    }
    pendingRevealSeq = seq;
    win.webContents.send(USAGE_POPUP_PRESENT_CHANNEL, {
      theme: appearance.theme,
      accentColor: appearance.accentColor,
      visible: true,
      pinned,
      revealSeq: seq,
    });
    revealFallbackTimer = setTimeout(() => {
      finishReveal(seq);
    }, REVEAL_HANDSHAKE_FALLBACK_MS);
    revealFallbackTimer.unref?.();
  }

  ipcMain.on(USAGE_POPUP_ACTION_CHANNEL, (_event, action: UsagePopupAction) => {
    if (!action || typeof action !== "object") return;
    switch (action.type) {
      case "close":
        close();
        break;
      case "resize": {
        const height = clampUsagePopupHeight(action.height);
        lastHeight = height;
        pageReady = true;
        layout(height);
        const win = popupWin;
        if (win && !win.isDestroyed() && pendingShow && !win.isVisible()) {
          pendingShow = false;
          revealWindow(win);
          syncAppearanceAndPresent(win);
        }
        break;
      }
      case "drag-start": {
        const win = popupWin;
        if (!win || win.isDestroyed() || !win.isVisible()) break;
        try {
          dragState = {
            startCursor: screen.getCursorScreenPoint(),
            startBounds: win.getBounds(),
          };
        } catch {
          dragState = null;
        }
        break;
      }
      case "drag-move": {
        const win = popupWin;
        if (!dragState || !win || win.isDestroyed() || !win.isVisible()) break;
        let cursor: { x: number; y: number };
        try {
          cursor = screen.getCursorScreenPoint();
        } catch {
          break;
        }
        const nextBounds = computeDraggedUsagePopupRect({
          startBounds: dragState.startBounds,
          startCursor: dragState.startCursor,
          cursor,
        });
        userOrigin = { x: nextBounds.x, y: nextBounds.y };
        if (!sameRect(win.getBounds(), nextBounds)) {
          win.setBounds(nextBounds);
        }
        break;
      }
      case "drag-end":
        dragState = null;
        break;
      case "toggle-pin": {
        if (BLUR_CLOSE_POPUP) break;
        pinned = !pinned;
        const win = popupWin;
        if (win && !win.isDestroyed()) {
          applyPinState(win);
          win.webContents.send(USAGE_POPUP_PRESENT_CHANNEL, { pinned });
        }
        break;
      }
      case "reveal-ready":
        if (typeof action.seq === "number") {
          finishReveal(action.seq);
        }
        break;
      case "settings":
        close();
        deps.onSettings();
        break;
      case "new-task":
        close();
        deps.onNewTask();
        break;
    }
  });

  app.once("before-quit", () => {
    quitting = true;
    pendingRevealSeq = null;
    clearRevealTimer();
    cancelBlurTimer();
    const win = popupWin;
    popupWin = null;
    if (win && !win.isDestroyed()) win.destroy();
  });

  function reopen(trayBounds: Rectangle): void {
    const win = popupWin;
    if (win && !win.isDestroyed() && win.isVisible()) {
      close();
    }
    void present(trayBounds);
  }

  return {
    toggle(trayBounds: Rectangle): void {
      const win = popupWin;
      if (win && !win.isDestroyed() && win.isVisible()) {
        close();
        return;
      }
      void present(trayBounds);
    },
    reopen,
    close,
    isOpen: () => {
      const win = popupWin;
      return !!win && !win.isDestroyed() && win.isVisible();
    },
    prewarm: () => {
      void ensureWindow();
    },
  };
}
