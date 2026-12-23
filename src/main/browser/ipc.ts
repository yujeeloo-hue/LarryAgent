import { ipcMain, type IpcMainInvokeEvent } from "electron";
import {
  BROWSER_HISTORY_MAX_URL_LENGTH,
  type BrowserClearDataScope,
  type BrowserNavigateAction,
  type BrowserOverlayMark,
  type BrowserRect,
  type BrowserViewportBounds,
} from "../../shared/browser.js";
import type { BuiltInBrowserManager } from "./manager.js";

export type RegisterBrowserIpcOptions = {
  canManageHistory?: (event: IpcMainInvokeEvent) => boolean;
};

export function registerBrowserIpcHandlers(
  manager: BuiltInBrowserManager,
  options?: RegisterBrowserIpcOptions,
): void {
  const canManageHistory = options?.canManageHistory ?? (() => true);
  ipcMain.handle("browser:getState", (_event, sessionId: unknown) => {
    if (typeof sessionId !== "string" || !sessionId.trim()) return null;
    return manager.listTabs(sessionId.trim());
  });

  ipcMain.handle(
    "browser:openTab",
    async (_event, req: unknown) => {
      if (!req || typeof req !== "object") return null;
      const rec = req as Record<string, unknown>;
      const sessionId = typeof rec.sessionId === "string" ? rec.sessionId.trim() : "";
      if (!sessionId) return null;
      const url = typeof rec.url === "string" ? rec.url : undefined;
      const activate = rec.activate !== false;
      return manager.openTab(sessionId, {
        ...(url ? { url } : {}),
        activate,
      });
    },
  );

  ipcMain.handle("browser:switchTab", async (_event, req: unknown) => {
    if (!req || typeof req !== "object") return null;
    const rec = req as Record<string, unknown>;
    const sessionId = typeof rec.sessionId === "string" ? rec.sessionId.trim() : "";
    const tabId = typeof rec.tabId === "string" ? rec.tabId.trim() : "";
    if (!sessionId || !tabId) return null;
    return manager.switchTab(sessionId, tabId);
  });

  ipcMain.handle("browser:closeTab", async (_event, req: unknown) => {
    if (!req || typeof req !== "object") return { closed: false, activeTabId: null };
    const rec = req as Record<string, unknown>;
    const sessionId = typeof rec.sessionId === "string" ? rec.sessionId.trim() : "";
    const tabId = typeof rec.tabId === "string" ? rec.tabId.trim() : "";
    if (!sessionId || !tabId) return { closed: false, activeTabId: null };
    return manager.closeTab(sessionId, tabId);
  });

  ipcMain.handle("browser:navigate", async (_event, req: unknown) => {
    if (!req || typeof req !== "object") return null;
    const rec = req as Record<string, unknown>;
    const sessionId = typeof rec.sessionId === "string" ? rec.sessionId.trim() : "";
    const action = rec.action as BrowserNavigateAction;
    if (!sessionId || !["goto", "back", "forward", "reload"].includes(action)) {
      return null;
    }
    const tabId = typeof rec.tabId === "string" && rec.tabId.trim() ? rec.tabId.trim() : undefined;
    const url = typeof rec.url === "string" ? rec.url : undefined;
    return manager.navigateFromUi(sessionId, {
      action,
      ...(tabId ? { tabId } : {}),
      ...(url !== undefined ? { url } : {}),
    });
  });

  ipcMain.on("browser:setViewport", (_event, req: unknown) => {
    if (!req || typeof req !== "object") return;
    const rec = req as Record<string, unknown>;
    const sessionId =
      typeof rec.sessionId === "string" && rec.sessionId.trim()
        ? rec.sessionId.trim()
        : null;
    const bounds = rec.bounds as BrowserViewportBounds | undefined;
    if (!bounds || typeof bounds !== "object") return;
    const borderRadius =
      typeof bounds.borderRadius === "number" && Number.isFinite(bounds.borderRadius)
        ? Math.max(0, Math.round(bounds.borderRadius))
        : undefined;
    manager.setViewport(sessionId, {
      x: Number(bounds.x) || 0,
      y: Number(bounds.y) || 0,
      width: Number(bounds.width) || 0,
      height: Number(bounds.height) || 0,
      visible: bounds.visible === true,
      ...(borderRadius !== undefined ? { borderRadius } : {}),
      ...(bounds.theme === "light" || bounds.theme === "dark"
        ? { theme: bounds.theme }
        : {}),
      ...(bounds.lang === "zh" || bounds.lang === "en"
        ? { lang: bounds.lang }
        : {}),
    });
  });

  ipcMain.handle("browser:stopControl", (_event, sessionId: unknown) => {
    if (typeof sessionId !== "string" || !sessionId.trim()) return { ok: false };
    return { ok: manager.stopAgentControl(sessionId.trim()) };
  });

  ipcMain.handle("browser:resolveHandoff", (_event, req: unknown) => {
    if (!req || typeof req !== "object") return { ok: false };
    const rec = req as Record<string, unknown>;
    const sessionId = typeof rec.sessionId === "string" ? rec.sessionId.trim() : "";
    const action = rec.action === "resume" ? "resume" : rec.action === "stop" ? "stop" : null;
    if (!sessionId || !action) return { ok: false };
    return { ok: manager.resolveHandoff(sessionId, action) };
  });

  ipcMain.handle("browser:setAnnotateMode", async (_event, req: unknown) => {
    if (!req || typeof req !== "object") return null;
    const rec = req as Record<string, unknown>;
    const sessionId = typeof rec.sessionId === "string" ? rec.sessionId.trim() : "";
    if (!sessionId) return null;
    const enabled = rec.enabled === true;
    const tabId = typeof rec.tabId === "string" && rec.tabId.trim() ? rec.tabId.trim() : undefined;
    const marks = Array.isArray(rec.marks) ? (rec.marks as BrowserOverlayMark[]) : undefined;
    const selectedId = typeof rec.selectedId === "string" ? rec.selectedId : null;
    return manager.setAnnotateMode(sessionId, {
      enabled,
      ...(tabId ? { tabId } : {}),
      ...(marks ? { marks } : {}),
      selectedId,
    });
  });

  ipcMain.handle("browser:syncAnnotations", async (_event, req: unknown) => {
    if (!req || typeof req !== "object") return { ok: false };
    const rec = req as Record<string, unknown>;
    const sessionId = typeof rec.sessionId === "string" ? rec.sessionId.trim() : "";
    const tabId = typeof rec.tabId === "string" ? rec.tabId.trim() : "";
    if (!sessionId || !tabId) return { ok: false };
    const marks = Array.isArray(rec.marks) ? (rec.marks as BrowserOverlayMark[]) : [];
    const selectedId = typeof rec.selectedId === "string" ? rec.selectedId : null;
    await manager.syncAnnotations(sessionId, { tabId, marks, selectedId });
    return { ok: true };
  });

  ipcMain.handle("browser:focusAnnotation", async (_event, req: unknown) => {
    if (!req || typeof req !== "object") return { ok: false };
    const rec = req as Record<string, unknown>;
    const sessionId = typeof rec.sessionId === "string" ? rec.sessionId.trim() : "";
    const tabId = typeof rec.tabId === "string" ? rec.tabId.trim() : "";
    const rect = rec.rect as BrowserRect | undefined;
    if (!sessionId || !tabId || !rect) return { ok: false };
    const selector = typeof rec.selector === "string" ? rec.selector : undefined;
    await manager.focusAnnotation(sessionId, {
      tabId,
      ...(selector ? { selector } : {}),
      rect,
    });
    return { ok: true };
  });

  ipcMain.handle("browser:captureCleanViewport", async (_event, req: unknown) => {
    if (!req || typeof req !== "object") return null;
    const rec = req as Record<string, unknown>;
    const sessionId = typeof rec.sessionId === "string" ? rec.sessionId.trim() : "";
    if (!sessionId) return null;
    const tabId = typeof rec.tabId === "string" && rec.tabId.trim() ? rec.tabId.trim() : undefined;
    return manager.captureCleanViewport(sessionId, tabId);
  });

  ipcMain.handle("browser:openDevTools", (_event, req: unknown) => {
    if (!req || typeof req !== "object") return { ok: false };
    const rec = req as Record<string, unknown>;
    const sessionId = typeof rec.sessionId === "string" ? rec.sessionId.trim() : "";
    if (!sessionId) return { ok: false };
    const tabId = typeof rec.tabId === "string" && rec.tabId.trim() ? rec.tabId.trim() : undefined;
    return { ok: manager.openDevTools(sessionId, tabId) };
  });

  ipcMain.handle("browser:clearData", async (_event, scope: unknown) => {
    const cleanScope: BrowserClearDataScope = scope === "all" ? "all" : "cache";
    await manager.clearBrowsingData(cleanScope);
    return { ok: true };
  });

  ipcMain.handle("browser:getHistory", async (event) => {
    if (!canManageHistory(event)) return [];
    return manager.listHistory();
  });

  ipcMain.handle("browser:removeHistoryEntry", async (event, url: unknown) => {
    if (!canManageHistory(event) || typeof url !== "string" || url.length > BROWSER_HISTORY_MAX_URL_LENGTH) {
      return { removed: false, entries: await manager.listHistory() };
    }
    return manager.removeHistoryEntry(url);
  });

  ipcMain.handle("browser:clearHistory", async (event) => {
    if (!canManageHistory(event)) {
      return { clearedCount: 0, entries: await manager.listHistory() };
    }
    return manager.clearHistory();
  });

  ipcMain.handle("browser:autofillLogin", async (event, req: unknown) => {
    if (!canManageHistory(event) || !req || typeof req !== "object") {
      return { ok: false, error: "Invalid request." };
    }
    const rec = req as Record<string, unknown>;
    const sessionId = typeof rec.sessionId === "string" ? rec.sessionId.trim() : "";
    const account = typeof rec.account === "string" ? rec.account.trim() : "";
    const tabId = typeof rec.tabId === "string" && rec.tabId.trim() ? rec.tabId.trim() : undefined;
    const submit = rec.submit === true;
    if (!sessionId || !account || account.length > 512) {
      return { ok: false, error: "Invalid sessionId or account." };
    }
    return manager.autofillLoginFromUi(sessionId, {
      ...(tabId ? { tabId } : {}),
      account,
      submit,
    });
  });
}
