import { app, Menu, Tray, nativeTheme } from "electron";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { appNotify } from "./appNotify.js";
import type { TrayHostDeps, UsagePopupController } from "./usagePopup.js";
import { resolveTrayLeftClickAction } from "./trayClickRoute.js";
import { trayResidentMode } from "../platformCaps.js";
import { t } from "../i18n/t.js";


let tray: Tray | undefined;
let trayUsagePopup: UsagePopupController | undefined;
let hiddenNotifyShown = false;

export function destroyResidentTray(): void {
  const current = tray;
  tray = undefined;
  trayUsagePopup = undefined;
  if (current && !current.isDestroyed()) {
    try {
      current.destroy();
    } catch (err) {
      console.error("[tray] destroy failed", err);
    }
  }
}

export function notifyHiddenToTrayOnce(): void {
  if (!trayResidentMode || hiddenNotifyShown) return;
  hiddenNotifyShown = true;
  appNotify({
    title: t("Larry Agent is still running"),
    body: t("The window was hidden to the tray. Left-click the icon to reopen it; right-click for the menu to open Usage or quit."),
  });
}

function buildResidentTrayMenu(usagePopup: UsagePopupController): Menu {
  return Menu.buildFromTemplate([
    {
      label: t("Open Usage Panel"),
      click: () => {
        if (!tray || tray.isDestroyed()) return;
        usagePopup.reopen(tray.getBounds());
      },
    },
    { type: "separator" },
    {
      label: t("Quit Larry Agent"),
      click: () => app.quit(),
    },
  ]);
}

export function refreshResidentTrayMenu(): void {
  if (!tray || tray.isDestroyed() || !trayUsagePopup) return;
  tray.setContextMenu(buildResidentTrayMenu(trayUsagePopup));
}

function resolveResidentTrayIconPath(fallbackPath: string): string {
  const base = app.isPackaged
    ? process.resourcesPath
    : join(app.getAppPath(), "resources");
  const name = nativeTheme.shouldUseDarkColorsForSystemIntegratedUI
    ? "dogHead-dark.ico"
    : "dogHead-light.ico";
  const path = join(base, "tray", name);
  return existsSync(path) ? path : fallbackPath;
}

export function setupResidentTray(
  deps: TrayHostDeps,
  iconPath: string | undefined,
  usagePopup: UsagePopupController,
): boolean {
  if (tray) return true;
  if (!trayResidentMode || !iconPath) return false;
  try {
    tray = new Tray(resolveResidentTrayIconPath(iconPath));
  } catch (err) {
    console.error("[tray] create failed — close stays quit", err);
    return false;
  }
  trayUsagePopup = usagePopup;
  const updateTrayIcon = (): void => {
    if (!tray || tray.isDestroyed()) return;
    try {
      tray.setImage(resolveResidentTrayIconPath(iconPath));
    } catch (err) {
      console.error("[tray] theme icon update failed", err);
    }
  };
  nativeTheme.on("updated", updateTrayIcon);
  app.once("before-quit", () => {
    nativeTheme.off("updated", updateTrayIcon);
    trayUsagePopup = undefined;
  });
  app.once("will-quit", destroyResidentTray);
  tray.setToolTip("Larry Agent");
  tray.setContextMenu(buildResidentTrayMenu(usagePopup));
  tray.on("click", () => {
    if (!tray || tray.isDestroyed()) return;
    const route = resolveTrayLeftClickAction({
      isMainWindowOpen: deps.isMainWindowOpen,
      isMainWindowForeground: deps.isMainWindowForeground,
      isUsagePopupOpen: usagePopup.isOpen,
    });
    switch (route) {
      case "open-window":
        deps.openMainWindow();
        return;
      case "focus-window":
        deps.focusMainWindow();
        return;
      case "usage-popup":
        usagePopup.toggle(tray.getBounds());
        return;
    }
  });
  return true;
}
