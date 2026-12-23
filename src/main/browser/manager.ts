import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  BrowserWindow,
  WebContentsView,
  ipcMain,
  session as electronSession,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from "electron";
import {
  BROWSER_OVERLAY_TO_MAIN_CHANNEL,
  BROWSER_OVERLAY_TO_VIEW_CHANNEL,
  BROWSER_PARTITION,
  BROWSER_TAB_LOGIN_EVENT_CHANNEL,
  BROWSER_TAB_NOTIFICATION_CHANNEL,
  BROWSER_TAB_NOTIFICATION_EVENT_CHANNEL,
  BROWSER_TAB_PLUGIN_COMMAND_CHANNEL,
  BROWSER_TAB_PLUGIN_COMMAND_RESULT_CHANNEL,
  BROWSER_TAB_PLUGIN_INJECT_CHANNEL,
  BROWSER_TAB_PLUGIN_SIGNAL_CHANNEL,
  BROWSER_TAB_PLUGIN_UNINJECT_CHANNEL,
  DEFAULT_BROWSER_VIEW_RADIUS,
  buildCleanChromeClientHints,
  buildCleanChromeUserAgent,
  formatBrowserTabLabel,
  isAllowedBrowserNavigationUrl,
  normalizeBrowserHistoryUrl,
  normalizeBrowserInputUrl,
  shouldAllowBrowserPopupWindow,
  type BrowserAnnotationHostEvent,
  type BrowserClearDataScope,
  type BrowserControlMode,
  type BrowserControlState,
  type BrowserHistoryClearResult,
  type BrowserHistoryEntry,
  type BrowserHistoryRemoveResult,
  type BrowserNavigateAction,
  type BrowserOverlayCursorState,
  type BrowserOverlayEditingState,
  type BrowserOverlayEvent,
  type BrowserOverlayHoverInfo,
  type BrowserOverlayMark,
  type BrowserOverlayStatePayload,
  type BrowserPageAnnotationPick,
  type BrowserPageNavigatedEvent,
  type BrowserPluginSignalEvent,
  type BrowserRect,
  type BrowserRevealEvent,
  type BrowserSessionState,
  type BrowserTabPluginCommandPayload,
  type BrowserTabPluginInjectPayload,
  type BrowserTabPluginUninjectPayload,
  type BrowserTabSummary,
  type BrowserThemeMode,
  type BrowserUiLanguage,
  type BrowserViewportBounds,
  type BrowserWebNotificationDecision,
  type BrowserWebNotificationEvent,
} from "../../shared/browser.js";
import type {
  PluginActiveBrowserInjection,
  PluginBrowserOpenResult,
  PluginBrowserSendSignalRequest,
  PluginBrowserSendSignalResult,
  PluginBrowserTabInfo,
  PluginEmbeddedBrowserAction,
  PluginEmbeddedBrowserViewportResult,
} from "../../plugins/types.js";
import { normalizeSavedLoginOrigin } from "../../shared/computerLogins.js";
import type { HandoffLoginStore } from "../handoffLoginStore.js";
import type {
  BrowserBatchExecutionOptions,
  BrowserToolPort,
} from "../../tools/browser/port.js";
import type {
  BrowserBatchResult,
  BrowserBatchStep,
  BrowserBatchStepOutcome,
  BrowserEvalResult,
  BrowserPageSnapshot,
} from "../../tools/browser/types.js";
import {
  captureBrowserSnapshot,
  captureCleanPagePngDataUrl,
  dispatchCdpWheel,
  evalBrowserExpression,
  executeBrowserStep,
  fillBrowserLoginViaCdp,
  inspectWebHoverPoint,
  inspectWebPickPoint,
  inspectWebPickRegion,
  resolveAnnotationViewportRects,
  scrollToWebAnnotation,
} from "./cdpDriver.js";
import { BrowserHistoryStore } from "./historyStore.js";
import {
  BrowserLoginCaptureTracker,
  parseBrowserTabLoginEvent,
} from "./loginCapture.js";
import { parseBrowserTabNotificationPayload } from "./notificationCapture.js";
import { browserOverlayPageUrl } from "./overlayPage.js";
import {
  hostMatchesReuseList,
  matchPluginBrowserInjectionsForUrl,
  parseBrowserTabPluginCommandResultPayload,
  parseBrowserTabPluginSignalPayload,
  urlMatchesAnyPattern,
} from "./pluginInjections.js";
import { closeViewSafely, liveWebContents } from "./viewLifecycle.js";

const DEFAULT_NAV_TIMEOUT_MS = 18_000;
const STEP_SETTLE_MS = 110;
const FLASH_DURATION_MS = 1_100;
const WHEEL_RESYNC_DEBOUNCE_MS = 70;

type ManagedTab = {
  id: string;
  sessionId: string;
  view: WebContentsView;
  summary: BrowserTabSummary;
};

type PendingHandoff = {
  resolve: (outcome: "resume" | "stop" | "timeout") => void;
  timer: ReturnType<typeof setTimeout> | null;
};

type SessionAnnotationState = {
  tabId: string | null;
  marks: BrowserOverlayMark[];
  selectedId: string | null;
  hover: BrowserOverlayHoverInfo | null;
  pendingPick: BrowserPageAnnotationPick | null;
  editing: BrowserOverlayEditingState | null;
};

type SessionBrowserData = {
  sessionId: string;
  tabs: ManagedTab[];
  popups: Set<BrowserWindow>;
  activeTabId: string | null;
  control: BrowserControlState;
  stopController: AbortController | null;
  stoppedByUser: boolean;
  pendingHandoff: PendingHandoff | null;
  cursor: BrowserOverlayCursorState | null;
  flashRect: BrowserRect | null;
  annotation: SessionAnnotationState;
  tableSeq: number;
};

export type BuiltInBrowserManagerDeps = {
  getMainWindow: () => BrowserWindow | null;
  preloadOverlayPath: string;
  preloadTabPath?: string;
  screenshotCacheDir?: string;
  historyFilePath?: string;
  handoffLogins?: Pick<HandoffLoginStore, "available" | "accounts" | "remember" | "use">;
  autoSaveLogins?: boolean;
  onStateChanged?: (state: BrowserSessionState) => void;
  onReveal?: (event: BrowserRevealEvent) => void;
  onAnnotationEvent?: (event: BrowserAnnotationHostEvent) => void;
  onHistoryChanged?: (entries: BrowserHistoryEntry[]) => void;
  onPageNavigated?: (event: BrowserPageNavigatedEvent) => void;
  onWebNotification?: (
    event: BrowserWebNotificationEvent,
  ) => Promise<BrowserWebNotificationDecision | void> | BrowserWebNotificationDecision | void;
  onPluginBrowserSignal?: (event: BrowserPluginSignalEvent) => void;
};

function makeIdleControl(activeTabId: string | null = null): BrowserControlState {
  return {
    mode: "idle",
    activeTabId,
    updatedAt: Date.now(),
  };
}

function createAbortError(): Error {
  return new DOMException("Aborted", "AbortError");
}

function isAbortLike(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === "AbortError" || err.message === "Aborted")
  );
}

function linkAbortSignals(
  a?: AbortSignal,
  b?: AbortSignal,
): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  const onAbort = (): void => {
    if (!controller.signal.aborted) controller.abort();
  };
  if (a?.aborted || b?.aborted) {
    controller.abort();
    return { signal: controller.signal, dispose: () => {} };
  }
  a?.addEventListener("abort", onAbort, { once: true });
  b?.addEventListener("abort", onAbort, { once: true });
  return {
    signal: controller.signal,
    dispose: () => {
      a?.removeEventListener("abort", onAbort);
      b?.removeEventListener("abort", onAbort);
    },
  };
}

function parseOverlayEvent(raw: unknown): BrowserOverlayEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const ev = rec.event;
  if (ev === "ready" || ev === "stop_control" || ev === "anno_hover_clear" || ev === "anno_popover_cancel" || ev === "anno_escape") {
    return { event: ev };
  }
  if ((ev === "anno_hover" || ev === "anno_pick_point") && typeof rec.x === "number" && typeof rec.y === "number") {
    return { event: ev, x: rec.x, y: rec.y };
  }
  if (ev === "anno_pick_region" && rec.rect && typeof rec.rect === "object") {
    const r = rec.rect as Record<string, unknown>;
    if (typeof r.x === "number" && typeof r.y === "number" && typeof r.w === "number" && typeof r.h === "number") {
      return { event: "anno_pick_region", rect: { x: r.x, y: r.y, w: r.w, h: r.h } };
    }
  }
  if (ev === "anno_pin_click" && typeof rec.markId === "string") {
    return { event: "anno_pin_click", markId: rec.markId };
  }
  if (ev === "anno_comment_save" && typeof rec.comment === "string") {
    return {
      event: "anno_comment_save",
      markId: typeof rec.markId === "string" ? rec.markId : null,
      comment: rec.comment,
    };
  }
  if (ev === "anno_comment_delete" && typeof rec.markId === "string") {
    return { event: "anno_comment_delete", markId: rec.markId };
  }
  if (
    ev === "anno_wheel" &&
    typeof rec.x === "number" &&
    typeof rec.y === "number" &&
    typeof rec.deltaX === "number" &&
    typeof rec.deltaY === "number"
  ) {
    return {
      event: "anno_wheel",
      x: rec.x,
      y: rec.y,
      deltaX: rec.deltaX,
      deltaY: rec.deltaY,
    };
  }
  return null;
}

type EmbeddedPluginViewState = {
  pluginDir: string;
  tab: ManagedTab;
  bounds: BrowserViewportBounds;
};

export class BuiltInBrowserManager implements BrowserToolPort {
  private readonly sessions = new Map<string, SessionBrowserData>();
  private readonly embeddedPluginViews = new Map<string, EmbeddedPluginViewState>();
  private readonly tabByWebContentsId = new Map<number, { sessionId: string; tabId: string }>();
  private readonly popupWebContentsIds = new Set<number>();
  private readonly embeddedPopups = new Set<BrowserWindow>();
  private pluginInjections: PluginActiveBrowserInjection[] = [];
  private readonly injectedByWcId = new Map<
    number,
    Map<
      string,
      {
        pluginDir: string;
        injectionId: string;
        sha256: string;
        world: "main" | "isolated";
      }
    >
  >();
  private readonly pendingPluginCommands = new Map<
    string,
    {
      wcId: number;
      pluginDir: string;
      injectionId: string;
      timer: ReturnType<typeof setTimeout>;
      resolve: (value: unknown) => void;
      reject: (err: Error) => void;
    }
  >();
  private readonly screenshotCacheDir: string;
  private readonly historyStore: BrowserHistoryStore | null;
  private readonly loginCapture: BrowserLoginCaptureTracker;
  private overlayView: WebContentsView | null = null;
  private overlayReady = false;
  private mountedTabView: WebContentsView | null = null;
  private mountedEmbeddedPluginView: WebContentsView | null = null;
  private overlayMounted = false;
  private modalSuppressCount = 0;
  private readonly appliedViewRadii = new WeakMap<WebContentsView, number>();
  private attachedSessionId: string | null = null;
  private viewport: BrowserViewportBounds = {
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    visible: false,
    borderRadius: DEFAULT_BROWSER_VIEW_RADIUS,
    theme: "dark",
  };
  private theme: BrowserThemeMode = "dark";
  private lang: BrowserUiLanguage = "en";
  private accent: string | null = null;
  private cursorClickSeq = 0;
  private hoverSeq = 0;
  private flashTimer: ReturnType<typeof setTimeout> | null = null;
  private wheelResyncTimer: ReturnType<typeof setTimeout> | null = null;
  private partitionConfigured = false;
  private cleanChromeUserAgent: string | null = null;
  private disposed = false;

  private readonly handleOverlayIpc = (
    event: IpcMainEvent,
    raw: unknown,
  ): void => {
    if (this.disposed) return;
    const overlayWc = liveWebContents(this.overlayView);
    if (!overlayWc) return;
    if (event.sender.id !== overlayWc.id) return;
    const parsed = parseOverlayEvent(raw);
    if (!parsed) return;
    void this.processOverlayEvent(parsed);
  };

  private readonly handleTabLoginIpc = (
    event: IpcMainEvent,
    raw: unknown,
  ): void => {
    if (this.disposed) return;
    const senderId = event.sender.id;
    const tabRef = this.tabByWebContentsId.get(senderId);
    const isPopup = this.popupWebContentsIds.has(senderId);
    if (!tabRef && !isPopup) return;
    const parsed = parseBrowserTabLoginEvent(raw);
    if (!parsed) return;
    const result = this.loginCapture.handleEvent(senderId, parsed, { isPopup });
    if (tabRef && result.formStateChanged) {
      const data = this.sessions.get(tabRef.sessionId);
      const tab = data?.tabs.find((t) => t.id === tabRef.tabId);
      if (data && tab) {
        tab.summary.hasLoginForm = result.hasPasswordField;
        void this.refreshTabSavedAccounts(data, tab);
      }
    }
  };

  private readonly handleTabNotificationShowIpc = async (
    event: IpcMainInvokeEvent,
    raw: unknown,
  ): Promise<BrowserWebNotificationDecision> => {
    if (this.disposed) return { allowNative: true };
    const senderId = event.sender.id;
    const tabRef = this.tabByWebContentsId.get(senderId);
    const isPopup = this.popupWebContentsIds.has(senderId);
    if (!tabRef && !isPopup) return { allowNative: true };
    const parsed = parseBrowserTabNotificationPayload(raw);
    if (!parsed) return { allowNative: true };

    const enriched: BrowserWebNotificationEvent = {
      ...parsed,
      url: parsed.url || (!event.sender.isDestroyed() ? event.sender.getURL() : "") || parsed.origin,
      pageTitle:
        parsed.pageTitle || (!event.sender.isDestroyed() ? event.sender.getTitle() : ""),
      sessionId: tabRef?.sessionId ?? null,
      tabId: tabRef?.tabId ?? null,
      isPopup,
    };
    if (!this.deps.onWebNotification) return { allowNative: true };
    try {
      const decision = await this.deps.onWebNotification(enriched);
      return decision ? { ...decision, allowNative: decision.allowNative !== false } : { allowNative: true };
    } catch {
      return { allowNative: true };
    }
  };

  private readonly handleTabNotificationEventIpc = (
    event: IpcMainEvent,
    raw: unknown,
  ): void => {
    if (this.disposed || !this.deps.onWebNotification) return;
    const senderId = event.sender.id;
    const tabRef = this.tabByWebContentsId.get(senderId);
    const isPopup = this.popupWebContentsIds.has(senderId);
    if (!tabRef && !isPopup) return;
    const parsed = parseBrowserTabNotificationPayload(raw);
    if (!parsed || parsed.action === "show") return;
    const enriched: BrowserWebNotificationEvent = {
      ...parsed,
      url: parsed.url || (!event.sender.isDestroyed() ? event.sender.getURL() : "") || parsed.origin,
      pageTitle:
        parsed.pageTitle || (!event.sender.isDestroyed() ? event.sender.getTitle() : ""),
      sessionId: tabRef?.sessionId ?? null,
      tabId: tabRef?.tabId ?? null,
      isPopup,
    };
    void Promise.resolve(this.deps.onWebNotification(enriched)).catch(() => undefined);
  };

  private readonly handleTabPluginSignalIpc = (
    event: IpcMainEvent,
    raw: unknown,
  ): void => {
    if (this.disposed || !this.deps.onPluginBrowserSignal) return;
    const senderId = event.sender.id;
    const tabRef = this.tabByWebContentsId.get(senderId);
    if (!tabRef) return;
    const parsed = parseBrowserTabPluginSignalPayload(raw);
    if (!parsed) return;
    const key = `${parsed.pluginDir}:${parsed.injectionId}`;
    if (!this.injectedByWcId.get(senderId)?.has(key)) return;
    const currentUrl =
      (!event.sender.isDestroyed() ? event.sender.getURL() : "") || parsed.url;
    const authorized = this.pluginInjections.some(
      (entry) =>
        entry.pluginDir === parsed.pluginDir &&
        entry.id === parsed.injectionId &&
        urlMatchesAnyPattern(entry.matches, currentUrl),
    );
    if (!authorized) return;

    const enriched: BrowserPluginSignalEvent = {
      ...parsed,
      url: currentUrl || parsed.url,
      pageTitle:
        parsed.pageTitle || (!event.sender.isDestroyed() ? event.sender.getTitle() : ""),
      sessionId: tabRef.sessionId,
      tabId: tabRef.tabId,
    };
    try {
      this.deps.onPluginBrowserSignal(enriched);
    } catch {
      // Never let a listener exception break IPC dispatch.
    }
  };

  private readonly handleTabPluginCommandResultIpc = (
    event: IpcMainEvent,
    raw: unknown,
  ): void => {
    if (this.disposed) return;
    const parsed = parseBrowserTabPluginCommandResultPayload(raw);
    if (!parsed) return;
    const pending = this.pendingPluginCommands.get(parsed.requestId);
    if (!pending) return;
    if (
      pending.wcId !== event.sender.id ||
      pending.pluginDir !== parsed.pluginDir ||
      pending.injectionId !== parsed.injectionId
    ) {
      return;
    }
    this.pendingPluginCommands.delete(parsed.requestId);
    clearTimeout(pending.timer);
    if (parsed.ok) {
      pending.resolve(parsed.result);
    } else {
      pending.reject(new Error(parsed.error || "Browser injection command failed."));
    }
  };

  constructor(private readonly deps: BuiltInBrowserManagerDeps) {
    this.screenshotCacheDir =
      deps.screenshotCacheDir ?? join(tmpdir(), "larry-browser-shots");
    this.historyStore = deps.historyFilePath
      ? new BrowserHistoryStore({
          filePath: deps.historyFilePath,
          ...(deps.onHistoryChanged
            ? { onChanged: (entries) => deps.onHistoryChanged?.(entries) }
            : {}),
        })
      : null;
    this.loginCapture = new BrowserLoginCaptureTracker({
      vault: deps.handoffLogins ?? null,
      enabled: deps.autoSaveLogins !== false,
      onCommitted: () => {
        void this.refreshSavedAccountsForAllTabs();
      },
    });
    ipcMain.on(BROWSER_OVERLAY_TO_MAIN_CHANNEL, this.handleOverlayIpc);
    ipcMain.on(BROWSER_TAB_LOGIN_EVENT_CHANNEL, this.handleTabLoginIpc);
    ipcMain.handle(BROWSER_TAB_NOTIFICATION_CHANNEL, this.handleTabNotificationShowIpc);
    ipcMain.on(BROWSER_TAB_NOTIFICATION_EVENT_CHANNEL, this.handleTabNotificationEventIpc);
    ipcMain.on(BROWSER_TAB_PLUGIN_SIGNAL_CHANNEL, this.handleTabPluginSignalIpc);
    ipcMain.on(
      BROWSER_TAB_PLUGIN_COMMAND_RESULT_CHANNEL,
      this.handleTabPluginCommandResultIpc,
    );
  }

  private getOrCreateSession(sessionId: string): SessionBrowserData {
    let data = this.sessions.get(sessionId);
    if (!data) {
      data = {
        sessionId,
        tabs: [],
        popups: new Set<BrowserWindow>(),
        activeTabId: null,
        control: makeIdleControl(null),
        stopController: null,
        stoppedByUser: false,
        pendingHandoff: null,
        cursor: null,
        flashRect: null,
        annotation: {
          tabId: null,
          marks: [],
          selectedId: null,
          hover: null,
          pendingPick: null,
          editing: null,
        },
        tableSeq: 0,
      };
      this.sessions.set(sessionId, data);
    }
    return data;
  }

  private toState(data: SessionBrowserData): BrowserSessionState {
    return {
      sessionId: data.sessionId,
      tabs: data.tabs.map((t) => ({
        ...t.summary,
        ...(t.summary.savedAccounts ? { savedAccounts: [...t.summary.savedAccounts] } : {}),
      })),
      activeTabId: data.activeTabId,
      control: { ...data.control },
    };
  }

  private emitState(data: SessionBrowserData): void {
    this.deps.onStateChanged?.(this.toState(data));
  }

  setAutoSaveLogins(enabled: boolean): void {
    this.loginCapture.setEnabled(enabled);
  }

  private async lookupSavedAccountsForUrl(rawUrl: string): Promise<string[]> {
    const vault = this.deps.handoffLogins;
    if (!vault) return [];
    const origin = normalizeSavedLoginOrigin(rawUrl);
    if (!origin) return [];
    try {
      if (!(await vault.available())) return [];
      return await vault.accounts(origin);
    } catch {
      return [];
    }
  }

  private async attachSavedAccountsToSnapshot(
    snapshot: BrowserPageSnapshot,
  ): Promise<BrowserPageSnapshot> {
    const accounts = await this.lookupSavedAccountsForUrl(snapshot.url);
    if (accounts.length === 0) return snapshot;
    return {
      ...snapshot,
      savedAccounts: accounts,
    };
  }

  private async refreshTabSavedAccounts(
    data: SessionBrowserData,
    tab: ManagedTab,
  ): Promise<void> {
    const wc = liveWebContents(tab.view);
    const liveUrl = wc ? wc.getURL() || tab.summary.url : tab.summary.url;
    const accounts = await this.lookupSavedAccountsForUrl(liveUrl);
    if (this.disposed || !data.tabs.includes(tab)) return;
    const prev = tab.summary.savedAccounts ?? [];
    const same =
      prev.length === accounts.length &&
      prev.every((val, idx) => val === accounts[idx]);
    if (accounts.length > 0) {
      tab.summary.savedAccounts = accounts;
    } else {
      delete tab.summary.savedAccounts;
    }
    if (!same) {
      this.emitState(data);
    }
  }

  async refreshSavedAccountsForAllTabs(): Promise<void> {
    if (this.disposed) return;
    const tasks: Array<Promise<void>> = [];
    for (const data of this.sessions.values()) {
      for (const tab of data.tabs) {
        tasks.push(this.refreshTabSavedAccounts(data, tab));
      }
    }
    await Promise.all(tasks);
  }

  private browserPartitionSession(): Electron.Session {
    const ses = electronSession.fromPartition(BROWSER_PARTITION);
    if (!this.partitionConfigured) {
      this.partitionConfigured = true;
      const chromeVersion = process.versions.chrome || "136.0.0.0";
      const cleanUa = buildCleanChromeUserAgent(ses.getUserAgent(), chromeVersion);
      const hints = buildCleanChromeClientHints(chromeVersion);
      this.cleanChromeUserAgent = cleanUa;
      ses.setUserAgent(cleanUa);
      ses.webRequest.onBeforeSendHeaders((details, callback) => {
        const headers = { ...details.requestHeaders };
        for (const key of Object.keys(headers)) {
          const lower = key.toLowerCase();
          if (lower === "user-agent") {
            headers[key] = cleanUa;
          } else if (lower === "sec-ch-ua") {
            headers[key] = hints.secChUa;
          } else if (lower === "sec-ch-ua-full-version-list") {
            headers[key] = hints.secChUaFullVersionList;
          }
        }
        callback({ requestHeaders: headers });
      });
      ses.webRequest.onCompleted((details) => {
        if (typeof details.webContentsId !== "number" || details.webContentsId <= 0) return;
        this.loginCapture.onHttpResponse(details.webContentsId, {
          url: details.url,
          method: details.method,
          statusCode: details.statusCode,
        });
      });
    }
    return ses;
  }

  private popupWindowOptionsFor(features?: string): Electron.BrowserWindowConstructorOptions {
    const parseDim = (name: string, fallback: number, min: number, max: number): number => {
      if (!features) return fallback;
      const match = features.match(new RegExp(`\\b${name}\\s*=\\s*(\\d+)`, "i"));
      const parsed = match ? Number(match[1]) : NaN;
      if (!Number.isFinite(parsed)) return fallback;
      return Math.max(min, Math.min(max, Math.round(parsed)));
    };
    const width = parseDim("width", 520, 380, 1100);
    const height = parseDim("height", 680, 420, 920);
    const parent = this.deps.getMainWindow();
    let x: number | undefined;
    let y: number | undefined;
    if (parent && !parent.isDestroyed()) {
      const b = parent.getBounds();
      x = Math.round(b.x + (b.width - width) / 2);
      y = Math.round(b.y + (b.height - height) / 2);
    }
    return {
      width,
      height,
      ...(x !== undefined ? { x } : {}),
      ...(y !== undefined ? { y } : {}),
      show: true,
      autoHideMenuBar: true,
      title: "Sign in",
      ...(this.deps.preloadTabPath
        ? {
            webPreferences: {
              preload: this.deps.preloadTabPath,
              sandbox: true,
              contextIsolation: true,
              nodeIntegration: false,
              webSecurity: true,
            },
          }
        : {}),
    };
  }

  private attachWindowOpenPolicy(
    getSessionId: () => string,
    wc: Electron.WebContents,
  ): void {
    wc.setWindowOpenHandler((details) => {
      if (shouldAllowBrowserPopupWindow(details)) {
        return {
          action: "allow",
          overrideBrowserWindowOptions: this.popupWindowOptionsFor(details.features),
        };
      }
      if (isAllowedBrowserNavigationUrl(details.url)) {
        const sid = getSessionId();
        if (sid.startsWith("__plugin__:")) {
          if (!wc.isDestroyed()) {
            void wc.loadURL(details.url).catch(() => {});
          }
        } else {
          void this.openTab(sid, {
            url: details.url,
            activate: true,
            revealPane: false,
          });
        }
      }
      return { action: "deny" };
    });

    wc.on("did-create-window", (childWindow) => {
      const currentSessionId = getSessionId();
      const isEmbedded = currentSessionId.startsWith("__plugin__:");
      const data = isEmbedded ? null : this.sessions.get(currentSessionId) ?? null;
      if (!isEmbedded && !data) {
        if (!childWindow.isDestroyed()) childWindow.close();
        return;
      }
      if (data) data.popups.add(childWindow);
      else this.embeddedPopups.add(childWindow);
      const childWc = childWindow.webContents;
      const childWcId = childWc.id;
      this.popupWebContentsIds.add(childWcId);
      if (this.cleanChromeUserAgent) {
        childWc.setUserAgent(this.cleanChromeUserAgent);
      }
      childWc.on("will-navigate", (event, targetUrl) => {
        if (!isAllowedBrowserNavigationUrl(targetUrl)) {
          event.preventDefault();
        }
      });
      childWc.on("did-navigate", (_ev, url) => {
        this.loginCapture.onNavigation(childWcId, url);
      });
      childWc.on("did-navigate-in-page", (_ev, url, isMainFrame) => {
        if (isMainFrame) {
          this.loginCapture.onNavigation(childWcId, url);
        }
      });
      this.attachWindowOpenPolicy(getSessionId, childWc);
      childWindow.on("closed", () => {
        data?.popups.delete(childWindow);
        this.embeddedPopups.delete(childWindow);
        this.popupWebContentsIds.delete(childWcId);
        void this.loginCapture.onWebContentsClosed(childWcId, { isPopup: true });
      });
    });
  }

  private ensureOverlayView(): WebContentsView {
    if (this.overlayView && liveWebContents(this.overlayView)) {
      return this.overlayView;
    }
    this.overlayReady = false;
    const view = new WebContentsView({
      webPreferences: {
        preload: this.deps.preloadOverlayPath,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
        backgroundThrottling: false,
      },
    });
    view.setBackgroundColor("#00000000");
    this.applyViewBorderRadius(view, this.currentViewRadius());
    view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    view.webContents.on("will-navigate", (ev) => ev.preventDefault());
    void view.webContents.loadURL(browserOverlayPageUrl());
    this.overlayView = view;
    return view;
  }

  setAppearance(input: { dark?: boolean; accent?: string }): void {
    if (typeof input.dark === "boolean") {
      this.theme = input.dark ? "dark" : "light";
    }
    if (typeof input.accent === "string" && /^#[0-9a-fA-F]{6}$/.test(input.accent)) {
      this.accent = input.accent.toLowerCase();
    }
    if (this.overlayMounted && this.attachedSessionId) {
      const data = this.sessions.get(this.attachedSessionId) ?? null;
      this.pushOverlayState(data);
    }
  }

  private currentViewRadius(): number {
    const raw = this.viewport.borderRadius;
    if (typeof raw !== "number" || !Number.isFinite(raw)) {
      return DEFAULT_BROWSER_VIEW_RADIUS;
    }
    return Math.max(0, Math.round(raw));
  }

  private applyViewBorderRadius(
    view: WebContentsView,
    radius: number,
    parentContentView?: Electron.View,
  ): void {
    const clamped = Math.max(0, Math.round(radius));
    const prev = this.appliedViewRadii.get(view);
    if (prev === clamped) return;
    try {
      // On macOS Electron, transitioning a mounted view from 0 -> >0 radius can require re-attaching
      // to refresh the native backing layer.
      if (parentContentView && prev === 0 && clamped > 0) {
        parentContentView.removeChildView(view);
        view.setBorderRadius(clamped);
        parentContentView.addChildView(view);
      } else {
        view.setBorderRadius(clamped);
      }
      this.appliedViewRadii.set(view, clamped);
    } catch {
    }
  }

  private pushOverlayState(data: SessionBrowserData | null): void {
    const overlayWc = liveWebContents(this.overlayView);
    if (!overlayWc || !this.overlayReady) {
      return;
    }
    const borderRadius = this.currentViewRadius();
    const payload: BrowserOverlayStatePayload = data
      ? {
          mode: data.control.mode,
          theme: this.theme,
          lang: this.lang,
          ...(this.accent ? { accent: this.accent } : {}),
          borderRadius,
          ...(data.control.statusText ? { statusText: data.control.statusText } : {}),
          cursor: data.cursor,
          hover: data.annotation.hover,
          marks: data.annotation.marks,
          editing: data.annotation.editing,
          flashRect: data.flashRect,
        }
      : {
          mode: "idle",
          theme: this.theme,
          lang: this.lang,
          ...(this.accent ? { accent: this.accent } : {}),
          borderRadius,
          marks: [],
        };
    try {
      overlayWc.send(BROWSER_OVERLAY_TO_VIEW_CHANNEL, payload);
    } catch {
    }
  }

  suspendNativeViews(): () => void {
    this.modalSuppressCount += 1;
    this.syncNativeViews();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.modalSuppressCount = Math.max(0, this.modalSuppressCount - 1);
      this.syncNativeViews();
    };
  }

  private syncNativeViews(): void {
    if (this.disposed) return;
    const win = this.deps.getMainWindow();
    if (!win || win.isDestroyed()) return;

    const suppressed = this.modalSuppressCount > 0;
    const data = this.attachedSessionId
      ? this.sessions.get(this.attachedSessionId) ?? null
      : null;
    const activeTab =
      data && data.activeTabId
        ? data.tabs.find((t) => t.id === data.activeTabId) ?? null
        : null;

    const shouldShowTab = Boolean(
      !suppressed &&
        this.viewport.visible &&
        this.viewport.width >= 20 &&
        this.viewport.height >= 20 &&
        activeTab &&
        liveWebContents(activeTab.view),
    );

    const rect: Electron.Rectangle = {
      x: Math.max(0, Math.round(this.viewport.x)),
      y: Math.max(0, Math.round(this.viewport.y)),
      width: Math.max(0, Math.round(this.viewport.width)),
      height: Math.max(0, Math.round(this.viewport.height)),
    };

    const desiredTabView = shouldShowTab && activeTab ? activeTab.view : null;
    const desiredOverlay =
      shouldShowTab &&
      data !== null &&
      (data.control.mode === "agent" ||
        data.control.mode === "annotate" ||
        data.flashRect !== null);

    // Detach previous tab view if changed
    if (this.mountedTabView && this.mountedTabView !== desiredTabView) {
      try {
        win.contentView.removeChildView(this.mountedTabView);
      } catch {
      }
      this.mountedTabView = null;
    }

    // Detach overlay before re-ordering if needed
    if (this.overlayMounted && !desiredOverlay && this.overlayView) {
      try {
        win.contentView.removeChildView(this.overlayView);
      } catch {
      }
      this.overlayMounted = false;
    }

    const radius = this.currentViewRadius();

    if (desiredTabView) {
      if (this.mountedTabView !== desiredTabView) {
        // Ensure overlay isn't underneath new tabView
        if (this.overlayMounted && this.overlayView) {
          try {
            win.contentView.removeChildView(this.overlayView);
          } catch {
          }
          this.overlayMounted = false;
        }
        this.applyViewBorderRadius(desiredTabView, radius);
        win.contentView.addChildView(desiredTabView);
        this.mountedTabView = desiredTabView;
      } else {
        this.applyViewBorderRadius(desiredTabView, radius, win.contentView);
      }
      desiredTabView.setBounds(rect);
    }

    if (desiredOverlay && data) {
      const overlay = this.ensureOverlayView();
      if (!this.overlayMounted) {
        this.applyViewBorderRadius(overlay, radius);
        win.contentView.addChildView(overlay);
        this.overlayMounted = true;
      } else {
        this.applyViewBorderRadius(overlay, radius, win.contentView);
      }
      overlay.setBounds(rect);
      this.pushOverlayState(data);
    }

    // Embedded plugin browser views (shown when an MCP App aux_pane hosts a web viewport)
    let desiredEmbed: EmbeddedPluginViewState | null = null;
    if (!suppressed && !desiredTabView) {
      for (const entry of this.embeddedPluginViews.values()) {
        if (
          entry.bounds.visible &&
          entry.bounds.width >= 20 &&
          entry.bounds.height >= 20 &&
          liveWebContents(entry.tab.view)
        ) {
          desiredEmbed = entry;
          break;
        }
      }
    }
    const desiredEmbedView = desiredEmbed ? desiredEmbed.tab.view : null;
    if (
      this.mountedEmbeddedPluginView &&
      this.mountedEmbeddedPluginView !== desiredEmbedView
    ) {
      try {
        win.contentView.removeChildView(this.mountedEmbeddedPluginView);
      } catch {
      }
      this.mountedEmbeddedPluginView = null;
    }
    if (desiredEmbed && desiredEmbedView) {
      const embedRect: Electron.Rectangle = {
        x: Math.max(0, Math.round(desiredEmbed.bounds.x)),
        y: Math.max(0, Math.round(desiredEmbed.bounds.y)),
        width: Math.max(0, Math.round(desiredEmbed.bounds.width)),
        height: Math.max(0, Math.round(desiredEmbed.bounds.height)),
      };
      const embedRadius =
        typeof desiredEmbed.bounds.borderRadius === "number" &&
        Number.isFinite(desiredEmbed.bounds.borderRadius)
          ? Math.max(0, Math.round(desiredEmbed.bounds.borderRadius))
          : DEFAULT_BROWSER_VIEW_RADIUS;
      if (this.mountedEmbeddedPluginView !== desiredEmbedView) {
        this.applyViewBorderRadius(desiredEmbedView, embedRadius);
        win.contentView.addChildView(desiredEmbedView);
        this.mountedEmbeddedPluginView = desiredEmbedView;
      } else {
        this.applyViewBorderRadius(desiredEmbedView, embedRadius, win.contentView);
      }
      desiredEmbedView.setBounds(embedRect);
    }
  }

  // ------------------------------------------------------------------ Tab Lifecycle

  private createManagedTab(sessionId: string, initialUrl?: string): ManagedTab {
    const id = `btab_${randomUUID().slice(0, 8)}`;
    const view = new WebContentsView({
      webPreferences: {
        session: this.browserPartitionSession(),
        ...(this.deps.preloadTabPath ? { preload: this.deps.preloadTabPath } : {}),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: true,
      },
    });
    this.applyViewBorderRadius(view, this.currentViewRadius());
    const wc = view.webContents;
    const wcId = wc.id;
    this.tabByWebContentsId.set(wcId, { sessionId, tabId: id });
    wc.once("destroyed", () => {
      this.tabByWebContentsId.delete(wcId);
      this.injectedByWcId.delete(wcId);
      this.rejectPendingPluginCommandsForWc(wcId, "Browser tab closed.");
      void this.loginCapture.onWebContentsClosed(wcId, { isPopup: false });
    });
    if (this.cleanChromeUserAgent) {
      wc.setUserAgent(this.cleanChromeUserAgent);
    }
    const summary: BrowserTabSummary = {
      id,
      sessionId,
      url: initialUrl || "about:blank",
      title: formatBrowserTabLabel("", initialUrl || "about:blank"),
      loading: Boolean(initialUrl && initialUrl !== "about:blank"),
      canGoBack: false,
      canGoForward: false,
      createdAt: Date.now(),
    };
    const managed: ManagedTab = { id, sessionId, view, summary };

    const syncSummary = (): void => {
      if (wc.isDestroyed()) return;
      const url = wc.getURL() || summary.url;
      summary.url = url;
      summary.title = formatBrowserTabLabel(wc.getTitle(), url);
      summary.canGoBack = wc.navigationHistory.canGoBack();
      summary.canGoForward = wc.navigationHistory.canGoForward();
      summary.loading = wc.isLoading();
      const data = this.sessions.get(managed.sessionId);
      if (data) this.emitState(data);
    };

    // Intercept user keyboard input while Agent controls this tab
    wc.on("before-input-event", (event, input) => {
      const data = this.sessions.get(managed.sessionId);
      if (!data) return;
      if (data.control.mode === "agent" && data.control.activeTabId === id) {
        // Allow OS-level app quit / window close shortcuts only
        const isAppMeta =
          (process.platform === "darwin" ? input.meta : input.control) &&
          (input.key === "q" || input.key === "Q" || input.key === "w" || input.key === "W");
        if (!isAppMeta) {
          event.preventDefault();
        }
      }
    });

    // Enforce URL protocol safety
    wc.on("will-navigate", (event, targetUrl) => {
      if (!isAllowedBrowserNavigationUrl(targetUrl)) {
        event.preventDefault();
      }
    });

    // Preserve native OAuth/login popups (window.opener + postMessage) while opening regular _blank links as sub-tabs
    this.attachWindowOpenPolicy(() => managed.sessionId, wc);

    let lastRecordedUrl = "";
    const recordTabHistory = (rawUrl: string, title?: string): void => {
      if (!this.historyStore) return;
      const normalized = normalizeBrowserHistoryUrl(rawUrl);
      if (!normalized) return;
      const incrementVisit = normalized !== lastRecordedUrl;
      lastRecordedUrl = normalized;
      void this.historyStore.recordVisit({
        url: normalized,
        ...(title ? { title } : {}),
        incrementVisit,
      });
    };

    let lastNavigatedUrl = "";
    const emitPageNavigated = (rawUrl: string, isInPage: boolean): void => {
      if (!this.deps.onPageNavigated) return;
      const trimmed = rawUrl.trim();
      if (!trimmed) return;
      let parsed: URL;
      try {
        parsed = new URL(trimmed);
      } catch {
        return;
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
      if (!parsed.hostname) return;
      const normalized = parsed.href;
      if (normalized === lastNavigatedUrl) return;
      lastNavigatedUrl = normalized;
      this.deps.onPageNavigated({
        url: normalized,
        origin: parsed.origin,
        host: parsed.host,
        title: wc.getTitle() || "",
        sessionId: managed.sessionId,
        tabId: id,
        isInPage,
        timestamp: Date.now(),
      });
    };

    wc.on("did-start-loading", () => {
      summary.loading = true;
      delete summary.lastError;
      syncSummary();
    });
    wc.on("did-stop-loading", () => {
      summary.loading = false;
      syncSummary();
      const url = wc.getURL();
      const title = wc.getTitle();
      if (url && title) {
        void this.historyStore?.updateMetadata(url, { title });
      }
    });
    wc.on("dom-ready", () => {
      this.syncPluginInjectionsForTab(managed, "document_end");
    });
    wc.on("did-finish-load", () => {
      this.syncPluginInjectionsForTab(managed, "document_idle");
    });
    wc.on("did-navigate", (_ev, url) => {
      summary.hasLoginForm = false;
      // Full document navigation resets renderer preload context; clear tracked injections so dom-ready / did-finish-load re-inject.
      this.injectedByWcId.delete(wcId);
      this.rejectPendingPluginCommandsForWc(wcId, "Browser tab navigated.");
      syncSummary();
      recordTabHistory(url);
      this.loginCapture.onNavigation(wcId, url);
      emitPageNavigated(url, false);
      const data = this.sessions.get(managed.sessionId);
      if (data) void this.refreshTabSavedAccounts(data, managed);
    });
    wc.on("did-navigate-in-page", (_ev, url, isMainFrame) => {
      syncSummary();
      if (isMainFrame) {
        recordTabHistory(url, wc.getTitle());
        this.loginCapture.onNavigation(wcId, url);
        emitPageNavigated(url, true);
        this.syncPluginInjectionsForTab(managed, "document_idle");
        const data = this.sessions.get(managed.sessionId);
        if (data) void this.refreshTabSavedAccounts(data, managed);
      }
    });
    wc.on("page-title-updated", (_ev, title) => {
      syncSummary();
      const url = wc.getURL();
      if (url && title) {
        void this.historyStore?.updateMetadata(url, { title });
      }
    });
    wc.on("page-favicon-updated", (_ev, favicons) => {
      const first = favicons.find((f) => typeof f === "string" && f.length > 0);
      if (first) {
        summary.favicon = first;
        const url = wc.getURL();
        if (url) {
          void this.historyStore?.updateMetadata(url, { favicon: first });
        }
      }
      syncSummary();
    });
    wc.on("did-fail-load", (_ev, errorCode, errorDescription, _validatedUrl, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return; // -3 = ERR_ABORTED
      summary.loading = false;
      summary.lastError = errorDescription || `Load failed (${errorCode})`;
      syncSummary();
    });

    return managed;
  }

  private resolveTab(data: SessionBrowserData, tabId?: string): ManagedTab | null {
    if (tabId) {
      return data.tabs.find((t) => t.id === tabId) ?? null;
    }
    if (data.activeTabId) {
      const active = data.tabs.find((t) => t.id === data.activeTabId);
      if (active) return active;
    }
    return data.tabs[0] ?? null;
  }

  private async waitForLoadSettle(
    tab: ManagedTab,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<void> {
    const wc = liveWebContents(tab.view);
    if (!wc) return;
    if (signal?.aborted) throw createAbortError();

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let settleTimer: ReturnType<typeof setTimeout> | null = null;
      let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

      const cleanup = (): void => {
        if (settleTimer) clearTimeout(settleTimer);
        if (timeoutTimer) clearTimeout(timeoutTimer);
        signal?.removeEventListener("abort", onAbort);
        if (!wc.isDestroyed()) {
          wc.removeListener("did-finish-load", onFinish);
          wc.removeListener("did-stop-loading", onFinish);
          wc.removeListener("did-fail-load", onFail);
        }
      };
      const done = (): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      const onFinish = (): void => {
        if (settleTimer) clearTimeout(settleTimer);
        settleTimer = setTimeout(done, 180);
      };
      const onFail = (_ev: unknown, code: number, _desc: string, _url: string, isMain: boolean): void => {
        if (!isMain || code === -3) return;
        done();
      };
      const onAbort = (): void => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(createAbortError());
      };

      signal?.addEventListener("abort", onAbort, { once: true });
      wc.on("did-finish-load", onFinish);
      wc.on("did-stop-loading", onFinish);
      wc.on("did-fail-load", onFail);
      timeoutTimer = setTimeout(done, Math.max(1000, timeoutMs));

      if (!wc.isLoading()) {
        settleTimer = setTimeout(done, 180);
      }
    });
  }

  // ------------------------------------------------------------------ Plugin Browser Primitives

  getAttachedSessionId(): string | null {
    return this.attachedSessionId;
  }

  private rejectPendingPluginCommandsForWc(wcId: number, reason: string): void {
    for (const [reqId, pending] of [...this.pendingPluginCommands.entries()]) {
      if (pending.wcId !== wcId) continue;
      this.pendingPluginCommands.delete(reqId);
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
    }
  }

  setPluginBrowserInjections(
    entries: readonly PluginActiveBrowserInjection[],
  ): void {
    this.pluginInjections = entries.map((e) => ({ ...e, matches: [...e.matches] }));
    if (this.disposed) return;
    for (const data of this.sessions.values()) {
      for (const tab of data.tabs) {
        this.syncPluginInjectionsForTab(tab, "all");
      }
    }
    for (const embedded of this.embeddedPluginViews.values()) {
      this.syncPluginInjectionsForTab(embedded.tab, "all");
    }
  }

  async setPluginEmbeddedViewport(req: {
    pluginDir: string;
    visible: boolean;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    borderRadius?: number;
    url?: string;
    reuseHosts?: readonly string[];
    action?: PluginEmbeddedBrowserAction;
  }): Promise<PluginEmbeddedBrowserViewportResult> {
    if (this.disposed) {
      return { ok: false, error: "Built-in browser manager is disposed." };
    }
    let state = this.embeddedPluginViews.get(req.pluginDir);
    if (state && !liveWebContents(state.tab.view)) {
      this.embeddedPluginViews.delete(req.pluginDir);
      state = undefined;
    }

    const normalizedUrl =
      req.url && req.url.trim() ? normalizeBrowserInputUrl(req.url) : null;
    if (req.url && req.url.trim() && (!normalizedUrl || normalizedUrl === "about:blank")) {
      return { ok: false, error: `Invalid or disallowed URL: ${req.url}` };
    }

    if (!state) {
      if (!req.visible && !normalizedUrl) {
        return { ok: true, visible: false };
      }
      const initialUrl = normalizedUrl ?? "about:blank";
      const tab = this.createManagedTab(`__plugin__:${req.pluginDir}`, initialUrl);
      const bounds: BrowserViewportBounds = {
        x: Math.max(0, Math.round(req.x ?? 0)),
        y: Math.max(0, Math.round(req.y ?? 0)),
        width: Math.max(0, Math.round(req.width ?? 0)),
        height: Math.max(0, Math.round(req.height ?? 0)),
        visible: req.visible === true,
        borderRadius: req.borderRadius ?? DEFAULT_BROWSER_VIEW_RADIUS,
      };
      state = { pluginDir: req.pluginDir, tab, bounds };
      this.embeddedPluginViews.set(req.pluginDir, state);
      this.syncNativeViews();
      if (initialUrl !== "about:blank") {
        void tab.view.webContents.loadURL(initialUrl).catch(() => {});
      }
      const wc = liveWebContents(tab.view);
      return {
        ok: true,
        tabId: tab.id,
        url: (wc ? wc.getURL() : "") || tab.summary.url,
        title: (wc ? wc.getTitle() : "") || tab.summary.title,
        loading: wc ? wc.isLoading() : tab.summary.loading,
        visible: bounds.visible,
      };
    }

    const wc = liveWebContents(state.tab.view);
    if (!wc) {
      this.embeddedPluginViews.delete(req.pluginDir);
      return { ok: false, error: "Embedded plugin browser view is closed." };
    }

    if (normalizedUrl) {
      const currentUrl = wc.getURL() || state.tab.summary.url;
      const shouldKeepCurrent =
        currentUrl &&
        currentUrl !== "about:blank" &&
        ((req.reuseHosts && req.reuseHosts.length > 0 && hostMatchesReuseList(currentUrl, req.reuseHosts)) ||
          currentUrl === normalizedUrl);
      if (!shouldKeepCurrent) {
        void wc.loadURL(normalizedUrl).catch(() => {});
      }
    }

    if (req.action === "reload") {
      wc.reload();
    } else if (req.action === "back" && wc.navigationHistory.canGoBack()) {
      wc.navigationHistory.goBack();
    } else if (req.action === "forward" && wc.navigationHistory.canGoForward()) {
      wc.navigationHistory.goForward();
    } else if (req.action === "devtools") {
      if (wc.isDevToolsOpened()) wc.closeDevTools();
      else wc.openDevTools({ mode: "detach" });
    }

    state.bounds = {
      ...state.bounds,
      ...(req.x !== undefined ? { x: Math.max(0, Math.round(req.x)) } : {}),
      ...(req.y !== undefined ? { y: Math.max(0, Math.round(req.y)) } : {}),
      ...(req.width !== undefined ? { width: Math.max(0, Math.round(req.width)) } : {}),
      ...(req.height !== undefined ? { height: Math.max(0, Math.round(req.height)) } : {}),
      ...(req.borderRadius !== undefined ? { borderRadius: Math.max(0, Math.round(req.borderRadius)) } : {}),
      visible: req.visible === true,
    };
    this.syncNativeViews();

    return {
      ok: true,
      tabId: state.tab.id,
      url: wc.getURL() || state.tab.summary.url,
      title: wc.getTitle() || state.tab.summary.title,
      loading: wc.isLoading(),
      visible: state.bounds.visible,
    };
  }

  destroyPluginEmbeddedView(pluginDir: string): void {
    const state = this.embeddedPluginViews.get(pluginDir);
    if (!state) return;
    this.embeddedPluginViews.delete(pluginDir);
    if (this.mountedEmbeddedPluginView === state.tab.view) {
      const win = this.deps.getMainWindow();
      if (win && !win.isDestroyed()) {
        try {
          win.contentView.removeChildView(state.tab.view);
        } catch {
        }
      }
      this.mountedEmbeddedPluginView = null;
    }
    closeViewSafely(state.tab.view);
    this.syncNativeViews();
  }

  private syncPluginInjectionsForTab(
    tab: ManagedTab,
    phase: "document_end" | "document_idle" | "all",
  ): void {
    if (this.disposed) return;
    const wc = liveWebContents(tab.view);
    if (!wc) return;
    const url = wc.getURL() || tab.summary.url;
    const matched = matchPluginBrowserInjectionsForUrl(this.pluginInjections, url);
    const matchedKeys = new Set(matched.map((m) => `${m.pluginDir}:${m.id}`));

    let activeMap = this.injectedByWcId.get(wc.id);
    if (activeMap) {
      for (const [key, prev] of [...activeMap.entries()]) {
        if (!matchedKeys.has(key)) {
          const uninject: BrowserTabPluginUninjectPayload = {
            pluginDir: prev.pluginDir,
            injectionId: prev.injectionId,
          };
          try {
            wc.send(BROWSER_TAB_PLUGIN_UNINJECT_CHANNEL, uninject);
          } catch {
            // Ignore torn-down webContents.
          }
          activeMap.delete(key);
        }
      }
    }

    for (const entry of matched) {
      if (phase === "document_end" && entry.runAt !== "document_end") {
        continue;
      }
      if (!activeMap) {
        activeMap = new Map();
      }
      const key = `${entry.pluginDir}:${entry.id}`;
      const prev = activeMap.get(key);
      if (prev && prev.sha256 === entry.sha256 && prev.world === entry.world) {
        continue;
      }
      const payload: BrowserTabPluginInjectPayload = {
        pluginDir: entry.pluginDir,
        injectionId: entry.id,
        sha256: entry.sha256,
        world: entry.world,
        code: entry.code,
      };
      try {
        wc.send(BROWSER_TAB_PLUGIN_INJECT_CHANNEL, payload);
        activeMap.set(key, {
          pluginDir: entry.pluginDir,
          injectionId: entry.id,
          sha256: entry.sha256,
          world: entry.world,
        });
      } catch {
        // Ignore torn-down webContents.
      }
    }

    const hasActive = Boolean(activeMap && activeMap.size > 0);
    if (hasActive && activeMap) {
      this.injectedByWcId.set(wc.id, activeMap);
    } else {
      this.injectedByWcId.delete(wc.id);
    }
    try {
      wc.setBackgroundThrottling(!hasActive);
    } catch {
      // Electron may disallow toggling throttling on certain states; non-fatal.
    }
  }

  moveTabToSession(
    fromSessionId: string,
    tabId: string,
    toSessionId: string,
  ): BrowserTabSummary | null {
    const fromData = this.sessions.get(fromSessionId);
    if (!fromData) return null;
    const idx = fromData.tabs.findIndex((t) => t.id === tabId);
    if (idx < 0) return null;
    const tab = fromData.tabs[idx]!;
    if (fromSessionId === toSessionId) {
      fromData.activeTabId = tab.id;
      this.emitState(fromData);
      this.syncNativeViews();
      return { ...tab.summary };
    }

    if (fromData.control.activeTabId === tab.id) {
      this.stopAgentControl(fromSessionId);
    }
    if (fromData.annotation.tabId === tab.id) {
      this.exitAnnotationMode(fromData);
    }

    fromData.tabs.splice(idx, 1);
    if (fromData.activeTabId === tab.id) {
      const fallback = fromData.tabs[Math.min(idx, fromData.tabs.length - 1)] ?? null;
      fromData.activeTabId = fallback?.id ?? null;
    }

    const toData = this.getOrCreateSession(toSessionId);
    tab.sessionId = toSessionId;
    tab.summary.sessionId = toSessionId;
    const wc = liveWebContents(tab.view);
    if (wc) {
      this.tabByWebContentsId.set(wc.id, { sessionId: toSessionId, tabId: tab.id });
    }
    toData.tabs.push(tab);
    toData.activeTabId = tab.id;

    this.emitState(fromData);
    this.emitState(toData);
    this.syncNativeViews();
    return { ...tab.summary };
  }

  listTabsForPlugin(
    pluginDir: string,
    urlPatterns?: readonly string[],
  ): PluginBrowserTabInfo[] {
    const results: PluginBrowserTabInfo[] = [];
    const hasPatterns = Boolean(urlPatterns && urlPatterns.length > 0);
    const collectTab = (tab: ManagedTab, isActive: boolean): void => {
      const wc = liveWebContents(tab.view);
      const url = (wc ? wc.getURL() : "") || tab.summary.url;
      const activeMap = wc ? this.injectedByWcId.get(wc.id) : undefined;
      const injectedIds: string[] = [];
      if (activeMap) {
        for (const entry of activeMap.values()) {
          if (entry.pluginDir === pluginDir) {
            injectedIds.push(entry.injectionId);
          }
        }
      }
      const matched = hasPatterns
        ? urlMatchesAnyPattern(urlPatterns!, url)
        : injectedIds.length > 0;
      if (!matched) return;

      let host = "";
      try {
        host = new URL(url).host.toLowerCase();
      } catch {
        host = "";
      }
      results.push({
        sessionId: tab.sessionId,
        tabId: tab.id,
        title: (wc ? wc.getTitle() : "") || tab.summary.title,
        url,
        host,
        isActive,
        isLoading: wc ? wc.isLoading() : tab.summary.loading,
        injectedIds,
      });
    };

    const embedded = this.embeddedPluginViews.get(pluginDir);
    if (embedded) {
      collectTab(embedded.tab, embedded.bounds.visible);
    }
    for (const data of this.sessions.values()) {
      for (const tab of data.tabs) {
        collectTab(tab, data.activeTabId === tab.id);
      }
    }
    return results;
  }

  async openOrReuseTabForPlugin(req: {
    url: string;
    sessionId: string;
    reuseHosts?: readonly string[];
    reveal?: boolean;
    focus?: boolean;
  }): Promise<PluginBrowserOpenResult> {
    const normalized = normalizeBrowserInputUrl(req.url);
    if (!normalized || normalized === "about:blank") {
      throw new Error(`Invalid or disallowed URL: ${req.url}`);
    }
    let targetHost = "";
    try {
      const parsed = new URL(normalized);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
      }
      targetHost = parsed.host.toLowerCase();
    } catch (err) {
      throw err instanceof Error ? err : new Error(`Invalid URL: ${req.url}`);
    }

    const reuseList =
      req.reuseHosts && req.reuseHosts.length > 0
        ? req.reuseHosts
        : targetHost
          ? [targetHost]
          : [];

    const matchesExistingTab = (tab: ManagedTab): boolean => {
      const wc = liveWebContents(tab.view);
      if (!wc) return false;
      const liveUrl = wc.getURL() || tab.summary.url;
      return hostMatchesReuseList(liveUrl, reuseList);
    };

    // 1. Prefer a matching tab already inside target session.
    const targetData = this.sessions.get(req.sessionId);
    const sameSessionMatch = targetData?.tabs.find(matchesExistingTab) ?? null;
    if (sameSessionMatch) {
      if (req.focus !== false) {
        await this.switchTab(req.sessionId, sameSessionMatch.id);
      }
      if (req.reveal !== false) {
        this.deps.onReveal?.({ sessionId: req.sessionId, tabId: sameSessionMatch.id });
      }
      const wc = liveWebContents(sameSessionMatch.view);
      return {
        ok: true,
        sessionId: req.sessionId,
        tabId: sameSessionMatch.id,
        url: (wc ? wc.getURL() : "") || sameSessionMatch.summary.url,
        reused: true,
      };
    }

    // 2. Reuse a matching tab from another session by reparenting it without reloading.
    for (const [otherSessionId, otherData] of this.sessions.entries()) {
      if (otherSessionId === req.sessionId) continue;
      const match = otherData.tabs.find(matchesExistingTab);
      if (!match) continue;
      const moved = this.moveTabToSession(otherSessionId, match.id, req.sessionId);
      if (moved) {
        if (req.reveal !== false) {
          this.deps.onReveal?.({ sessionId: req.sessionId, tabId: match.id });
        }
        const wc = liveWebContents(match.view);
        return {
          ok: true,
          sessionId: req.sessionId,
          tabId: match.id,
          url: (wc ? wc.getURL() : "") || moved.url,
          reused: true,
          movedFromSessionId: otherSessionId,
        };
      }
    }

    // 3. Otherwise open a brand-new tab in the target session.
    const created = await this.openTab(req.sessionId, {
      url: normalized,
      activate: req.focus !== false,
      revealPane: req.reveal !== false,
    });
    return {
      ok: true,
      sessionId: req.sessionId,
      tabId: created.id,
      url: created.url,
      reused: false,
    };
  }

  async sendPluginSignalCommand(
    pluginDir: string,
    req: PluginBrowserSendSignalRequest,
  ): Promise<PluginBrowserSendSignalResult> {
    if (this.disposed) {
      throw new Error("Built-in browser manager is disposed.");
    }
    const key = `${pluginDir}:${req.injectionId}`;

    const hasInjection = (tab: ManagedTab): boolean => {
      const wc = liveWebContents(tab.view);
      if (!wc) return false;
      return Boolean(this.injectedByWcId.get(wc.id)?.has(key));
    };

    let targetTab: ManagedTab | null = null;
    const embedded = this.embeddedPluginViews.get(pluginDir);
    if (req.tabId) {
      if (embedded && embedded.tab.id === req.tabId) {
        targetTab = embedded.tab;
      } else if (req.sessionId) {
        targetTab =
          this.sessions.get(req.sessionId)?.tabs.find((t) => t.id === req.tabId) ?? null;
      } else {
        for (const data of this.sessions.values()) {
          const found = data.tabs.find((t) => t.id === req.tabId);
          if (found) {
            targetTab = found;
            break;
          }
        }
      }
    } else {
      if (embedded && hasInjection(embedded.tab)) {
        targetTab = embedded.tab;
      }
      const preferredOrder: string[] = [];
      if (req.sessionId) preferredOrder.push(req.sessionId);
      if (this.attachedSessionId && !preferredOrder.includes(this.attachedSessionId)) {
        preferredOrder.push(this.attachedSessionId);
      }
      if (!targetTab) {
        for (const sid of preferredOrder) {
          const found = this.sessions.get(sid)?.tabs.find(hasInjection);
          if (found) {
            targetTab = found;
            break;
          }
        }
      }
      if (!targetTab) {
        for (const data of this.sessions.values()) {
          const found = data.tabs.find(hasInjection);
          if (found) {
            targetTab = found;
            break;
          }
        }
      }
    }

    if (!targetTab) {
      throw new Error(
        `No open browser tab found with active injection "${req.injectionId}".`,
      );
    }
    const wc = liveWebContents(targetTab.view);
    if (!wc) {
      throw new Error("Target browser tab is closed.");
    }
    if (!this.injectedByWcId.get(wc.id)?.has(key)) {
      throw new Error(
        `Injection "${req.injectionId}" is not active on tab "${targetTab.id}".`,
      );
    }

    const requestId = `pcmd_${randomUUID()}`;
    const timeoutMs = Math.max(
      500,
      Math.min(30_000, Math.round(req.timeoutMs ?? 8_000)),
    );
    const resolvedTab = targetTab;

    return await new Promise<PluginBrowserSendSignalResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        const pending = this.pendingPluginCommands.get(requestId);
        if (!pending) return;
        this.pendingPluginCommands.delete(requestId);
        reject(
          new Error(
            `Browser signal command "${req.command}" timed out after ${timeoutMs}ms.`,
          ),
        );
      }, timeoutMs);

      this.pendingPluginCommands.set(requestId, {
        wcId: wc.id,
        pluginDir,
        injectionId: req.injectionId,
        timer,
        resolve: (result) => {
          resolve({
            ok: true,
            tabId: resolvedTab.id,
            sessionId: resolvedTab.sessionId,
            result,
          });
        },
        reject,
      });

      const cmdPayload: BrowserTabPluginCommandPayload = {
        pluginDir,
        injectionId: req.injectionId,
        requestId,
        command: req.command,
        ...(req.payload !== undefined ? { payload: req.payload } : {}),
      };
      try {
        wc.send(BROWSER_TAB_PLUGIN_COMMAND_CHANNEL, cmdPayload);
      } catch (err) {
        this.pendingPluginCommands.delete(requestId);
        clearTimeout(timer);
        reject(
          err instanceof Error
            ? err
            : new Error("Failed to dispatch command to browser tab."),
        );
      }
    });
  }

  // ------------------------------------------------------------------ Renderer IPC API

  setViewport(sessionId: string | null, bounds: BrowserViewportBounds): void {
    this.attachedSessionId = sessionId;
    this.viewport = { ...bounds };
    if (bounds.theme) {
      this.theme = bounds.theme;
    }
    if (bounds.lang) {
      this.lang = bounds.lang;
    }
    this.syncNativeViews();
  }

  listTabs(sessionId: string): BrowserSessionState {
    const data = this.getOrCreateSession(sessionId);
    return this.toState(data);
  }

  async openTab(
    sessionId: string,
    input: { url?: string; activate?: boolean; revealPane?: boolean } = {},
  ): Promise<BrowserTabSummary> {
    const data = this.getOrCreateSession(sessionId);
    let targetUrl = "about:blank";
    if (input.url && input.url.trim()) {
      const normalized = normalizeBrowserInputUrl(input.url);
      if (!normalized) {
        throw new Error(`Disallowed or invalid URL: ${input.url}`);
      }
      targetUrl = normalized;
    }
    const tab = this.createManagedTab(sessionId, targetUrl);
    data.tabs.push(tab);
    if (input.activate !== false || !data.activeTabId) {
      data.activeTabId = tab.id;
    }
    this.emitState(data);
    this.syncNativeViews();
    if (input.revealPane) {
      this.deps.onReveal?.({ sessionId, tabId: tab.id });
    }
    if (targetUrl !== "about:blank") {
      try {
        await tab.view.webContents.loadURL(targetUrl);
      } catch {
        // did-fail-load updates summary.lastError
      }
    }
    return { ...tab.summary };
  }

  async switchTab(sessionId: string, tabId: string): Promise<BrowserTabSummary> {
    const data = this.getOrCreateSession(sessionId);
    const tab = data.tabs.find((t) => t.id === tabId);
    if (!tab) throw new Error(`Browser tab not found: ${tabId}`);
    if (data.control.mode === "annotate" && data.annotation.tabId !== tabId) {
      this.exitAnnotationMode(data);
    }
    data.activeTabId = tab.id;
    this.emitState(data);
    this.syncNativeViews();
    return { ...tab.summary };
  }

  async closeTab(
    sessionId: string,
    tabId: string,
  ): Promise<{ closed: boolean; activeTabId: string | null }> {
    const data = this.getOrCreateSession(sessionId);
    const idx = data.tabs.findIndex((t) => t.id === tabId);
    if (idx < 0) return { closed: false, activeTabId: data.activeTabId };
    const [removed] = data.tabs.splice(idx, 1);
    if (removed) {
      if (data.control.activeTabId === removed.id) {
        this.stopAgentControl(sessionId);
      }
      if (data.annotation.tabId === removed.id) {
        this.exitAnnotationMode(data);
      }
      if (this.mountedTabView === removed.view) {
        const win = this.deps.getMainWindow();
        if (win && !win.isDestroyed()) {
          try {
            win.contentView.removeChildView(removed.view);
          } catch {
          }
        }
        this.mountedTabView = null;
      }
      closeViewSafely(removed.view);
    }
    if (data.activeTabId === tabId) {
      const fallback = data.tabs[Math.min(idx, data.tabs.length - 1)] ?? null;
      data.activeTabId = fallback?.id ?? null;
    }
    this.emitState(data);
    this.syncNativeViews();
    return { closed: true, activeTabId: data.activeTabId };
  }

  async navigateFromUi(
    sessionId: string,
    input: { tabId?: string; action: BrowserNavigateAction; url?: string },
  ): Promise<BrowserTabSummary | null> {
    const data = this.getOrCreateSession(sessionId);
    if (data.control.mode === "agent") return null;
    let tab = this.resolveTab(data, input.tabId);
    if (!tab && input.action === "goto" && input.url) {
      return this.openTab(sessionId, { url: input.url, activate: true });
    }
    if (!tab) return null;
    const wc = liveWebContents(tab.view);
    if (!wc) return null;

    if (input.action === "goto") {
      if (!input.url) return { ...tab.summary };
      const normalized = normalizeBrowserInputUrl(input.url);
      if (!normalized) throw new Error(`Invalid URL: ${input.url}`);
      try {
        await wc.loadURL(normalized);
      } catch {
      }
    } else if (input.action === "back" && wc.navigationHistory.canGoBack()) {
      wc.navigationHistory.goBack();
    } else if (input.action === "forward" && wc.navigationHistory.canGoForward()) {
      wc.navigationHistory.goForward();
    } else if (input.action === "reload") {
      wc.reload();
    }
    return { ...tab.summary };
  }

  openDevTools(sessionId: string, tabId?: string): boolean {
    const data = this.sessions.get(sessionId);
    if (!data) return false;
    const tab = this.resolveTab(data, tabId);
    const wc = tab ? liveWebContents(tab.view) : null;
    if (!wc) return false;
    if (wc.isDevToolsOpened()) {
      wc.closeDevTools();
    } else {
      wc.openDevTools({ mode: "detach" });
    }
    return true;
  }

  async clearBrowsingData(scope: BrowserClearDataScope): Promise<void> {
    const ses = this.browserPartitionSession();
    await ses.clearCache();
    if (scope === "all") {
      await ses.clearStorageData();
    }
  }

  async listHistory(): Promise<BrowserHistoryEntry[]> {
    if (!this.historyStore) return [];
    return this.historyStore.list();
  }

  async removeHistoryEntry(url: string): Promise<BrowserHistoryRemoveResult> {
    if (!this.historyStore) return { removed: false, entries: [] };
    return this.historyStore.remove(url);
  }

  async clearHistory(): Promise<BrowserHistoryClearResult> {
    if (!this.historyStore) return { clearedCount: 0, entries: [] };
    return this.historyStore.clear();
  }

  async autofillLoginFromUi(
    sessionId: string,
    input: { tabId?: string; account: string; submit?: boolean },
  ): Promise<{ ok: boolean; error?: string; detail?: string }> {
    const data = this.sessions.get(sessionId);
    if (!data) return { ok: false, error: "Browser session not found." };
    if (data.control.mode === "agent") {
      return { ok: false, error: "Browser is currently controlled by agent." };
    }
    const tab = this.resolveTab(data, input.tabId);
    const wc = tab ? liveWebContents(tab.view) : null;
    if (!tab || !wc) return { ok: false, error: "No active browser tab." };
    const vault = this.deps.handoffLogins;
    if (!vault || !(await vault.available())) {
      return { ok: false, error: "Saved login vault is unavailable." };
    }
    const origin = normalizeSavedLoginOrigin(wc.getURL());
    if (!origin) {
      return { ok: false, error: "Saved logins are not allowed on this URL." };
    }
    const account = input.account.trim();
    const accounts = await vault.accounts(origin);
    if (!account || !accounts.includes(account)) {
      return { ok: false, error: "Saved login account not found for this site." };
    }
    let fillResult: { ok: boolean; error?: string; detail?: string } = {
      ok: false,
      error: "Could not decrypt or fill saved login.",
    };
    const used = await vault.use(origin, account, async (password) => {
      const res = await fillBrowserLoginViaCdp(wc, {
        expectedOrigin: origin,
        account,
        password,
        submit: input.submit === true,
      });
      fillResult = res.ok
        ? { ok: true, detail: res.detail }
        : { ok: false, error: res.error };
      return res.ok;
    });
    if (!used && fillResult.ok) {
      return { ok: false, error: "Could not decrypt or fill saved login." };
    }
    return fillResult;
  }

  async captureCleanViewport(
    sessionId: string,
    tabId?: string,
  ): Promise<string | null> {
    const data = this.sessions.get(sessionId);
    if (!data) return null;
    const tab = this.resolveTab(data, tabId);
    const wc = tab ? liveWebContents(tab.view) : null;
    if (!wc) return null;
    return captureCleanPagePngDataUrl(wc);
  }

  // ------------------------------------------------------------------ Control Lock & Stop

  private beginAgentControl(
    data: SessionBrowserData,
    tabId: string,
    statusText: string,
  ): AbortController {
    if (data.control.mode === "annotate") {
      this.exitAnnotationMode(data);
    }
    data.activeTabId = tabId;
    data.stoppedByUser = false;
    if (!data.stopController || data.stopController.signal.aborted) {
      data.stopController = new AbortController();
    }
    data.control = {
      mode: "agent",
      activeTabId: tabId,
      statusText,
      updatedAt: Date.now(),
    };
    this.emitState(data);
    this.deps.onReveal?.({ sessionId: data.sessionId, tabId });
    this.syncNativeViews();
    this.pushOverlayState(data);
    return data.stopController;
  }

  private updateAgentStatus(data: SessionBrowserData, statusText: string): void {
    if (data.control.mode !== "agent") return;
    data.control = {
      ...data.control,
      statusText,
      updatedAt: Date.now(),
    };
    this.emitState(data);
    this.pushOverlayState(data);
  }

  stopAgentControl(sessionId: string): boolean {
    const data = this.sessions.get(sessionId);
    if (!data) return false;
    const wasControlled =
      data.control.mode === "agent" || data.control.mode === "handoff";
    data.stoppedByUser = true;
    if (data.pendingHandoff) {
      const pending = data.pendingHandoff;
      data.pendingHandoff = null;
      if (pending.timer) clearTimeout(pending.timer);
      pending.resolve("stop");
    }
    if (data.stopController && !data.stopController.signal.aborted) {
      data.stopController.abort();
    }
    data.stopController = null;
    data.cursor = null;
    data.control = makeIdleControl(data.activeTabId);
    this.emitState(data);
    this.syncNativeViews();
    return wasControlled;
  }

  resolveHandoff(sessionId: string, action: "resume" | "stop"): boolean {
    const data = this.sessions.get(sessionId);
    if (!data || !data.pendingHandoff) return false;
    const pending = data.pendingHandoff;
    data.pendingHandoff = null;
    if (pending.timer) clearTimeout(pending.timer);
    if (action === "stop") {
      data.stoppedByUser = true;
      data.control = makeIdleControl(data.activeTabId);
      this.emitState(data);
      this.syncNativeViews();
    }
    pending.resolve(action);
    return true;
  }

  releaseControlForSession(sessionId: string): void {
    const data = this.sessions.get(sessionId);
    if (!data) return;
    if (data.control.mode !== "agent" && data.control.mode !== "handoff") return;
    if (data.pendingHandoff) {
      const pending = data.pendingHandoff;
      data.pendingHandoff = null;
      if (pending.timer) clearTimeout(pending.timer);
      pending.resolve("stop");
    }
    data.stopController = null;
    data.cursor = null;
    data.control = makeIdleControl(data.activeTabId);
    this.emitState(data);
    this.syncNativeViews();
  }

  // ------------------------------------------------------------------ BrowserToolPort (Agent API)

  formatSessionContextNote(sessionId: string): string | null {
    const data = this.sessions.get(sessionId);
    if (!data || data.tabs.length === 0) return null;
    const active = data.tabs.find((t) => t.id === data.activeTabId) ?? data.tabs[0]!;
    const others = data.tabs
      .filter((t) => t.id !== active.id)
      .slice(0, 4)
      .map((t) => `${t.id} "${t.summary.title.slice(0, 40)}" (${t.summary.url.slice(0, 80)})`);
    const otherSuffix = others.length > 0 ? ` · other tabs: ${others.join("; ")}` : "";
    return `- Built-in Browser (${data.tabs.length} open tab${data.tabs.length === 1 ? "" : "s"}): active ${active.id} "${active.summary.title.slice(0, 60)}" ${active.summary.url}${otherSuffix}. Use browser_snapshot / browser_batch to read or assist on this page.`;
  }

  async navigate(
    sessionId: string,
    input: {
      tabId?: string;
      action: BrowserNavigateAction;
      url?: string;
      timeoutMs?: number;
      includeScreenshot?: boolean;
      maxElements?: number;
    },
    signal?: AbortSignal,
  ): Promise<{
    tab: BrowserTabSummary;
    snapshot: BrowserPageSnapshot;
    stoppedByUser?: boolean;
  }> {
    const data = this.getOrCreateSession(sessionId);
    let tab = this.resolveTab(data, input.tabId);
    if (!tab) {
      if (input.action === "goto" && input.url) {
        const created = await this.openTab(sessionId, {
          url: "about:blank",
          activate: true,
          revealPane: true,
        });
        tab = this.resolveTab(data, created.id);
      }
      if (!tab) {
        throw new Error("No open browser tab. Use browser_tabs action=open or pass a URL to browser_navigate.");
      }
    }

    const label =
      input.action === "goto"
        ? `Navigating to ${input.url ?? ""}…`
        : input.action === "reload"
          ? "Reloading page…"
          : input.action === "back"
            ? "Navigating back…"
            : "Navigating forward…";
    const stopCtrl = this.beginAgentControl(data, tab.id, label);
    const linked = linkAbortSignals(signal, stopCtrl.signal);
    const wc = liveWebContents(tab.view);
    if (!wc) {
      linked.dispose();
      throw new Error("Browser tab is closed.");
    }

    try {
      if (input.action === "goto") {
        if (!input.url?.trim()) throw new Error("url is required for goto");
        const normalized = normalizeBrowserInputUrl(input.url);
        if (!normalized) throw new Error(`Disallowed or invalid URL: ${input.url}`);
        const loadPromise = wc.loadURL(normalized).catch(() => {});
        await Promise.race([
          loadPromise,
          this.waitForLoadSettle(tab, input.timeoutMs ?? DEFAULT_NAV_TIMEOUT_MS, linked.signal),
        ]);
        if (!linked.signal.aborted) {
          await this.waitForLoadSettle(tab, 2500, linked.signal);
        }
      } else if (input.action === "back") {
        if (wc.navigationHistory.canGoBack()) {
          wc.navigationHistory.goBack();
          await this.waitForLoadSettle(tab, input.timeoutMs ?? DEFAULT_NAV_TIMEOUT_MS, linked.signal);
        }
      } else if (input.action === "forward") {
        if (wc.navigationHistory.canGoForward()) {
          wc.navigationHistory.goForward();
          await this.waitForLoadSettle(tab, input.timeoutMs ?? DEFAULT_NAV_TIMEOUT_MS, linked.signal);
        }
      } else if (input.action === "reload") {
        wc.reload();
        await this.waitForLoadSettle(tab, input.timeoutMs ?? DEFAULT_NAV_TIMEOUT_MS, linked.signal);
      }

      const tableId = `br_${++data.tableSeq}`;
      const rawSnapshot = await captureBrowserSnapshot(wc, {
        tabId: tab.id,
        tableId,
        ...(input.maxElements !== undefined ? { maxElements: input.maxElements } : {}),
        ...(input.includeScreenshot ? { includeScreenshot: true, screenshotCacheDir: this.screenshotCacheDir } : {}),
      });
      const snapshot = await this.attachSavedAccountsToSnapshot(rawSnapshot);
      return { tab: { ...tab.summary }, snapshot };
    } catch (err) {
      if (data.stoppedByUser) {
        const tableId = `br_${++data.tableSeq}`;
        const snapshot = await captureBrowserSnapshot(wc, {
          tabId: tab.id,
          tableId,
          ...(input.maxElements !== undefined ? { maxElements: input.maxElements } : {}),
        }).catch(() => ({
          tabId: tab.id,
          tableId,
          url: wc.getURL(),
          title: wc.getTitle(),
          viewport: { width: 0, height: 0 },
          scroll: { x: 0, y: 0, maxY: 0 },
          elements: [],
          totalFound: 0,
          truncated: false,
          textDigest: "",
          durationMs: 0,
        }));
        return { tab: { ...tab.summary }, snapshot, stoppedByUser: true };
      }
      throw err;
    } finally {
      linked.dispose();
    }
  }

  async snapshot(
    sessionId: string,
    input: {
      tabId?: string;
      includeScreenshot?: boolean;
      maxElements?: number;
      maxTextChars?: number;
    },
    signal?: AbortSignal,
  ): Promise<BrowserPageSnapshot> {
    if (signal?.aborted) throw createAbortError();
    const data = this.getOrCreateSession(sessionId);
    const tab = this.resolveTab(data, input.tabId);
    const wc = tab ? liveWebContents(tab.view) : null;
    if (!tab || !wc) {
      throw new Error("No open browser tab in this conversation. Open a URL first with browser_navigate or browser_tabs.");
    }
    const tableId = `br_${++data.tableSeq}`;
    const rawSnapshot = await captureBrowserSnapshot(wc, {
      tabId: tab.id,
      tableId,
      ...(input.maxElements !== undefined ? { maxElements: input.maxElements } : {}),
      ...(input.maxTextChars !== undefined ? { maxTextChars: input.maxTextChars } : {}),
      ...(input.includeScreenshot
        ? { includeScreenshot: true, screenshotCacheDir: this.screenshotCacheDir }
        : {}),
    });
    return this.attachSavedAccountsToSnapshot(rawSnapshot);
  }

  async runBatch(
    sessionId: string,
    input: {
      tabId?: string;
      steps: BrowserBatchStep[];
      includeScreenshot?: boolean;
      maxElements?: number;
    },
    options: BrowserBatchExecutionOptions,
  ): Promise<BrowserBatchResult> {
    const data = this.getOrCreateSession(sessionId);
    const tab = this.resolveTab(data, input.tabId);
    const wc = tab ? liveWebContents(tab.view) : null;
    if (!tab || !wc) {
      throw new Error("No open browser tab in this conversation. Open a URL first with browser_navigate or browser_tabs.");
    }
    const stopCtrl = this.beginAgentControl(
      data,
      tab.id,
      `Larry is operating ${formatBrowserTabLabel(tab.summary.title, tab.summary.url)}…`,
    );
    const linked = linkAbortSignals(options.signal, stopCtrl.signal);
    const completed: BrowserBatchStepOutcome[] = [];
    let stoppedReason: BrowserBatchResult["stoppedReason"] = "completed";
    let errorMessage: string | undefined;

    try {
      for (let i = 0; i < input.steps.length; i += 1) {
        if (linked.signal.aborted) {
          stoppedReason = data.stoppedByUser ? "stopped_by_user" : "aborted";
          break;
        }
        const step = input.steps[i]!;
        if (step.action === "handoff") {
          // Unlock browser so the user can interact directly with the webpage
          const timeoutMs = Math.max(10_000, Math.min(600_000, Math.round((step.timeout_s ?? 300) * 1000)));
          data.cursor = null;
          data.control = {
            mode: "handoff",
            activeTabId: tab.id,
            statusText: step.message,
            handoffReason: step.reason ?? "user_action",
            handoffMessage: step.message,
            updatedAt: Date.now(),
          };
          this.emitState(data);
          this.syncNativeViews();
          options.onProgress?.(`Waiting for user: ${step.message}`);

          const outcome = await new Promise<"resume" | "stop" | "timeout">((resolve) => {
            const onAbort = (): void => {
              if (data.pendingHandoff) {
                if (data.pendingHandoff.timer) clearTimeout(data.pendingHandoff.timer);
                data.pendingHandoff = null;
              }
              resolve("stop");
            };
            linked.signal.addEventListener("abort", onAbort, { once: true });
            const timer = setTimeout(() => {
              linked.signal.removeEventListener("abort", onAbort);
              data.pendingHandoff = null;
              resolve("timeout");
            }, timeoutMs);
            data.pendingHandoff = {
              timer,
              resolve: (val) => {
                linked.signal.removeEventListener("abort", onAbort);
                resolve(val);
              },
            };
          });

          if (outcome === "resume") {
            completed.push({ index: i, action: "handoff", ok: true, detail: "resumed by user" });
            this.beginAgentControl(data, tab.id, "Resuming browser actions…");
            continue;
          }
          completed.push({ index: i, action: "handoff", ok: false, detail: outcome });
          stoppedReason = outcome === "timeout" ? "handoff_timeout" : "handoff_stopped";
          break;
        }

        if (step.action === "fill_login") {
          const stepLabel = step.account
            ? `Signing in as ${step.account}…`
            : "Signing in with saved login…";
          this.updateAgentStatus(data, stepLabel);
          options.onProgress?.(stepLabel);

          const vault = this.deps.handoffLogins;
          const origin = normalizeSavedLoginOrigin(wc.getURL());
          type FillLoginOutcome = { ok: true; detail: string; x?: number; y?: number };
          let fillError: string | null = null;
          const fillResultRef: { value: FillLoginOutcome | null } = { value: null };

          if (!vault || !(await vault.available())) {
            fillError =
              "Saved login storage is unavailable. Use a handoff step so the user can sign in directly.";
          } else if (!origin) {
            fillError =
              "Saved logins are only available on HTTPS or localhost pages. Use a handoff step instead.";
          } else {
            const accounts = await vault.accounts(origin);
            let chosenAccount: string | null = null;
            if (step.account) {
              if (accounts.includes(step.account)) {
                chosenAccount = step.account;
              } else {
                fillError =
                  accounts.length > 0
                    ? `No saved login found for account "${step.account}" on ${origin}. Available saved accounts: ${accounts.join(", ")}.`
                    : `No saved login found for ${origin}. Use a handoff step so the user can sign in (credentials will be saved automatically).`;
              }
            } else if (accounts.length === 1) {
              chosenAccount = accounts[0]!;
            } else if (accounts.length === 0) {
              fillError = `No saved login found for ${origin}. Use a handoff step so the user can sign in (credentials will be saved automatically).`;
            } else {
              fillError = `Multiple saved logins exist for ${origin} (${accounts.join(", ")}). Specify the account parameter or ask the user which account to use.`;
            }

            if (chosenAccount) {
              const used = await vault.use(origin, chosenAccount, async (password) => {
                const res = await fillBrowserLoginViaCdp(wc, {
                  expectedOrigin: origin,
                  account: chosenAccount!,
                  password,
                  ...(step.account_ref ? { accountRef: step.account_ref } : {}),
                  ...(step.account_selector ? { accountSelector: step.account_selector } : {}),
                  ...(step.password_ref ? { passwordRef: step.password_ref } : {}),
                  ...(step.password_selector ? { passwordSelector: step.password_selector } : {}),
                  ...(step.submit !== undefined ? { submit: step.submit } : {}),
                  signal: linked.signal,
                  onVisual: (vis) => {
                    const clickSeq = vis.clicking ? ++this.cursorClickSeq : this.cursorClickSeq;
                    data.cursor = {
                      x: vis.x,
                      y: vis.y,
                      ...(vis.clicking !== undefined ? { clicking: vis.clicking } : {}),
                      clickSeq,
                      ...(vis.label ? { label: vis.label } : {}),
                    };
                    this.pushOverlayState(data);
                  },
                });
                if (res.ok) {
                  fillResultRef.value = {
                    ok: true,
                    detail: res.detail,
                    ...(res.x !== undefined ? { x: res.x } : {}),
                    ...(res.y !== undefined ? { y: res.y } : {}),
                  };
                  return true;
                }
                fillError = res.error;
                return false;
              });
              if (!used && !fillError) {
                fillError = `Failed to load saved login for ${chosenAccount} on ${origin}.`;
              }
            }
          }

          const fillOutcome = fillResultRef.value;
          if (!fillOutcome) {
            if (data.stoppedByUser) {
              stoppedReason = "stopped_by_user";
            } else if (linked.signal.aborted) {
              stoppedReason = "aborted";
            } else {
              stoppedReason = "error";
              errorMessage = fillError ?? "Could not fill saved login.";
              completed.push({ index: i, action: "fill_login", ok: false, detail: errorMessage });
            }
            break;
          }

          completed.push({
            index: i,
            action: "fill_login",
            ok: true,
            detail: fillOutcome.detail,
            ...(fillOutcome.x !== undefined ? { x: fillOutcome.x } : {}),
            ...(fillOutcome.y !== undefined ? { y: fillOutcome.y } : {}),
          });

          if (i < input.steps.length - 1) {
            await new Promise<void>((resolve) => {
              let done = false;
              const finish = (): void => {
                if (done) return;
                done = true;
                linked.signal.removeEventListener("abort", finish);
                clearTimeout(timer);
                resolve();
              };
              const timer = setTimeout(finish, STEP_SETTLE_MS);
              linked.signal.addEventListener("abort", finish, { once: true });
            });
          }
          continue;
        }

        const stepLabel = describeStepForOverlay(step);
        this.updateAgentStatus(data, stepLabel);
        options.onProgress?.(stepLabel);

        const res = await executeBrowserStep(wc, step, {
          signal: linked.signal,
          onVisual: (vis) => {
            const clickSeq = vis.clicking ? ++this.cursorClickSeq : this.cursorClickSeq;
            data.cursor = {
              x: vis.x,
              y: vis.y,
              ...(vis.clicking !== undefined ? { clicking: vis.clicking } : {}),
              clickSeq,
              ...(vis.label ? { label: vis.label } : {}),
            };
            this.pushOverlayState(data);
          },
        });

        if (!res.ok) {
          if (data.stoppedByUser) {
            stoppedReason = "stopped_by_user";
          } else if (linked.signal.aborted) {
            stoppedReason = "aborted";
          } else {
            stoppedReason = "error";
            errorMessage = res.error;
            completed.push({ index: i, action: step.action, ok: false, detail: res.error });
          }
          break;
        }

        completed.push({
          index: i,
          action: step.action,
          ok: true,
          ...(res.detail ? { detail: res.detail } : {}),
          ...(res.x !== undefined ? { x: res.x } : {}),
          ...(res.y !== undefined ? { y: res.y } : {}),
        });

        // Brief settle between mutating steps
        if (i < input.steps.length - 1 && step.action !== "wait_for") {
          await new Promise<void>((resolve) => {
            let done = false;
            const finish = (): void => {
              if (done) return;
              done = true;
              linked.signal.removeEventListener("abort", finish);
              clearTimeout(timer);
              resolve();
            };
            const timer = setTimeout(finish, STEP_SETTLE_MS);
            linked.signal.addEventListener("abort", finish, { once: true });
          });
        }
      }
    } catch (err) {
      if (data.stoppedByUser) {
        stoppedReason = "stopped_by_user";
      } else if (isAbortLike(err) || linked.signal.aborted) {
        stoppedReason = "aborted";
      } else {
        stoppedReason = "error";
        errorMessage = err instanceof Error ? err.message : String(err);
      }
    } finally {
      linked.dispose();
      if (stoppedReason === "stopped_by_user" || stoppedReason === "handoff_stopped" || stoppedReason === "handoff_timeout") {
        data.control = makeIdleControl(data.activeTabId);
        this.emitState(data);
        this.syncNativeViews();
      } else {
        this.pushOverlayState(data);
      }
    }

    const skipped = Math.max(0, input.steps.length - completed.length);
    const tableId = `br_${++data.tableSeq}`;
    const rawSnapshot = await captureBrowserSnapshot(wc, {
      tabId: tab.id,
      tableId,
      ...(input.maxElements !== undefined ? { maxElements: input.maxElements } : {}),
      ...(input.includeScreenshot
        ? { includeScreenshot: true, screenshotCacheDir: this.screenshotCacheDir }
        : {}),
    }).catch(() => undefined);
    const snapshot = rawSnapshot
      ? await this.attachSavedAccountsToSnapshot(rawSnapshot)
      : undefined;

    return {
      tabId: tab.id,
      url: wc.isDestroyed() ? tab.summary.url : wc.getURL(),
      title: wc.isDestroyed() ? tab.summary.title : wc.getTitle(),
      completed,
      skipped,
      stoppedReason,
      ...(errorMessage ? { error: errorMessage } : {}),
      ...(snapshot ? { snapshot } : {}),
    };
  }

  async evalScript(
    sessionId: string,
    input: { tabId?: string; expression: string; timeoutMs?: number },
    signal?: AbortSignal,
  ): Promise<BrowserEvalResult> {
    if (signal?.aborted) throw createAbortError();
    const data = this.getOrCreateSession(sessionId);
    const tab = this.resolveTab(data, input.tabId);
    const wc = tab ? liveWebContents(tab.view) : null;
    if (!tab || !wc) {
      throw new Error("No open browser tab in this conversation.");
    }
    return evalBrowserExpression(
      wc,
      tab.id,
      input.expression,
      input.timeoutMs ?? 5000,
    );
  }

  // ------------------------------------------------------------------ Real Webpage Annotation Mode

  async setAnnotateMode(
    sessionId: string,
    input: {
      enabled: boolean;
      tabId?: string;
      marks?: BrowserOverlayMark[];
      selectedId?: string | null;
    },
  ): Promise<BrowserSessionState> {
    const data = this.getOrCreateSession(sessionId);
    if (data.control.mode === "agent") {
      return this.toState(data);
    }
    if (!input.enabled) {
      this.exitAnnotationMode(data);
      return this.toState(data);
    }
    const tab = this.resolveTab(data, input.tabId);
    if (!tab) return this.toState(data);

    data.activeTabId = tab.id;
    data.control = {
      mode: "annotate",
      activeTabId: tab.id,
      updatedAt: Date.now(),
    };
    data.annotation.tabId = tab.id;
    data.annotation.selectedId = input.selectedId ?? null;
    data.annotation.hover = null;
    data.annotation.editing = null;
    data.annotation.pendingPick = null;
    data.annotation.marks = await this.enrichMarkViewportRects(tab, input.marks ?? [], data.annotation.selectedId);

    this.emitState(data);
    this.syncNativeViews();
    this.pushOverlayState(data);
    return this.toState(data);
  }

  async syncAnnotations(
    sessionId: string,
    input: { tabId: string; marks: BrowserOverlayMark[]; selectedId: string | null },
  ): Promise<void> {
    const data = this.sessions.get(sessionId);
    if (!data) return;
    const tab = data.tabs.find((t) => t.id === input.tabId);
    if (!tab) return;
    data.annotation.tabId = input.tabId;
    data.annotation.selectedId = input.selectedId;
    data.annotation.marks = await this.enrichMarkViewportRects(tab, input.marks, input.selectedId);
    if (data.control.mode === "annotate") {
      this.pushOverlayState(data);
    }
  }

  async focusAnnotation(
    sessionId: string,
    input: { tabId: string; selector?: string; rect: BrowserRect },
  ): Promise<void> {
    const data = this.sessions.get(sessionId);
    if (!data) return;
    const tab = data.tabs.find((t) => t.id === input.tabId);
    const wc = tab ? liveWebContents(tab.view) : null;
    if (!tab || !wc) return;
    if (data.activeTabId !== tab.id) {
      data.activeTabId = tab.id;
      this.emitState(data);
      this.syncNativeViews();
    }
    const vpRect = await scrollToWebAnnotation(wc, {
      ...(input.selector ? { selector: input.selector } : {}),
      rect: input.rect,
    });
    if (!vpRect) return;

    if (data.control.mode === "annotate") {
      data.annotation.marks = await this.enrichMarkViewportRects(
        tab,
        data.annotation.marks,
        data.annotation.selectedId,
      );
      this.pushOverlayState(data);
      return;
    }

    if (this.flashTimer) clearTimeout(this.flashTimer);
    data.flashRect = vpRect;
    this.syncNativeViews();
    this.pushOverlayState(data);
    this.flashTimer = setTimeout(() => {
      this.flashTimer = null;
      data.flashRect = null;
      this.syncNativeViews();
    }, FLASH_DURATION_MS);
  }

  private async enrichMarkViewportRects(
    tab: ManagedTab,
    marks: BrowserOverlayMark[],
    selectedId: string | null,
  ): Promise<BrowserOverlayMark[]> {
    if (marks.length === 0) return [];
    const wc = liveWebContents(tab.view);
    if (!wc) return marks;
    const resolved = await resolveAnnotationViewportRects(
      wc,
      marks.map((m) => ({ id: m.id, selector: m.selector, rect: m.rect })),
    );
    return marks.map((m) => ({
      ...m,
      viewportRect: resolved.get(m.id) ?? m.viewportRect ?? m.rect,
      selected: m.id === selectedId,
    }));
  }

  private exitAnnotationMode(data: SessionBrowserData): void {
    const prevTabId = data.annotation.tabId ?? data.activeTabId;
    data.annotation.hover = null;
    data.annotation.editing = null;
    data.annotation.pendingPick = null;
    if (data.control.mode === "annotate") {
      data.control = makeIdleControl(data.activeTabId);
      this.emitState(data);
      this.syncNativeViews();
      if (prevTabId) {
        this.deps.onAnnotationEvent?.({
          type: "exit_annotate",
          sessionId: data.sessionId,
          tabId: prevTabId,
        });
      }
    }
  }

  private async processOverlayEvent(ev: BrowserOverlayEvent): Promise<void> {
    if (ev.event === "ready") {
      this.overlayReady = true;
      const data = this.attachedSessionId
        ? this.sessions.get(this.attachedSessionId) ?? null
        : null;
      this.pushOverlayState(data);
      return;
    }
    const sessionId = this.attachedSessionId;
    if (!sessionId) return;
    const data = this.sessions.get(sessionId);
    if (!data) return;

    if (ev.event === "stop_control") {
      this.stopAgentControl(sessionId);
      return;
    }

    if (data.control.mode !== "annotate") return;
    const tab = this.resolveTab(data, data.annotation.tabId ?? undefined);
    const tabWc = tab ? liveWebContents(tab.view) : null;
    if (!tab || !tabWc) return;

    switch (ev.event) {
      case "anno_escape": {
        this.exitAnnotationMode(data);
        return;
      }
      case "anno_hover_clear": {
        data.annotation.hover = null;
        this.pushOverlayState(data);
        return;
      }
      case "anno_hover": {
        const seq = ++this.hoverSeq;
        const hit = await inspectWebHoverPoint(tabWc, ev.x, ev.y);
        if (seq !== this.hoverSeq || data.control.mode !== "annotate") return;
        data.annotation.hover = hit;
        this.pushOverlayState(data);
        return;
      }
      case "anno_pick_point": {
        const [pick, baseDataUrl] = await Promise.all([
          inspectWebPickPoint(tabWc, tab.id, ev.x, ev.y),
          captureCleanPagePngDataUrl(tabWc),
        ]);
        if (!pick || data.control.mode !== "annotate") return;
        pick.baseDataUrl = baseDataUrl;
        data.annotation.pendingPick = pick;
        data.annotation.hover = null;
        data.annotation.editing = {
          markId: null,
          isNew: true,
          label: pick.label,
          selector: pick.selector,
          comment: "",
          viewportRect: pick.viewportRect,
        };
        this.pushOverlayState(data);
        return;
      }
      case "anno_pick_region": {
        const [pick, baseDataUrl] = await Promise.all([
          inspectWebPickRegion(tabWc, tab.id, ev.rect),
          captureCleanPagePngDataUrl(tabWc),
        ]);
        if (!pick || data.control.mode !== "annotate") return;
        pick.baseDataUrl = baseDataUrl;
        data.annotation.pendingPick = pick;
        data.annotation.hover = null;
        data.annotation.editing = {
          markId: null,
          isNew: true,
          label: pick.label,
          selector: pick.selector,
          comment: "",
          viewportRect: pick.viewportRect,
        };
        this.pushOverlayState(data);
        return;
      }
      case "anno_pin_click": {
        const mark = data.annotation.marks.find((m) => m.id === ev.markId);
        if (!mark) return;
        data.annotation.pendingPick = null;
        data.annotation.selectedId = mark.id;
        data.annotation.editing = {
          markId: mark.id,
          isNew: false,
          label: mark.label,
          selector: mark.selector,
          comment: mark.comment,
          viewportRect: mark.viewportRect ?? mark.rect,
        };
        this.deps.onAnnotationEvent?.({
          type: "mark_selected",
          sessionId,
          tabId: tab.id,
          markId: mark.id,
        });
        this.pushOverlayState(data);
        return;
      }
      case "anno_comment_save": {
        const editing = data.annotation.editing;
        const pending = data.annotation.pendingPick;
        data.annotation.editing = null;
        data.annotation.pendingPick = null;
        if (editing?.isNew && pending) {
          this.deps.onAnnotationEvent?.({
            type: "picked",
            sessionId,
            tabId: tab.id,
            pick: pending,
            comment: ev.comment,
          });
        } else if (ev.markId) {
          this.deps.onAnnotationEvent?.({
            type: "comment_updated",
            sessionId,
            tabId: tab.id,
            markId: ev.markId,
            comment: ev.comment,
          });
        }
        this.pushOverlayState(data);
        return;
      }
      case "anno_comment_delete": {
        data.annotation.editing = null;
        data.annotation.pendingPick = null;
        this.deps.onAnnotationEvent?.({
          type: "mark_deleted",
          sessionId,
          tabId: tab.id,
          markId: ev.markId,
        });
        this.pushOverlayState(data);
        return;
      }
      case "anno_popover_cancel": {
        data.annotation.editing = null;
        data.annotation.pendingPick = null;
        this.pushOverlayState(data);
        return;
      }
      case "anno_wheel": {
        await dispatchCdpWheel(tabWc, ev.x, ev.y, ev.deltaX, ev.deltaY).catch(() => {});
        if (this.wheelResyncTimer) clearTimeout(this.wheelResyncTimer);
        this.wheelResyncTimer = setTimeout(() => {
          this.wheelResyncTimer = null;
          if (data.control.mode !== "annotate") return;
          void this.enrichMarkViewportRects(tab, data.annotation.marks, data.annotation.selectedId).then((updated) => {
            data.annotation.marks = updated;
            this.pushOverlayState(data);
          });
        }, WHEEL_RESYNC_DEBOUNCE_MS);
        return;
      }
    }
  }

  // ------------------------------------------------------------------ Cleanup

  destroySession(sessionId: string): void {
    const data = this.sessions.get(sessionId);
    if (!data) return;
    this.stopAgentControl(sessionId);
    for (const popup of [...data.popups]) {
      try {
        if (popup && !popup.isDestroyed()) {
          popup.close();
        }
      } catch {
      }
    }
    data.popups.clear();
    const win = this.deps.getMainWindow();
    for (const tab of data.tabs) {
      if (this.mountedTabView === tab.view) {
        if (win && !win.isDestroyed()) {
          try {
            win.contentView.removeChildView(tab.view);
          } catch {
          }
        }
        this.mountedTabView = null;
      }
      closeViewSafely(tab.view);
    }
    this.sessions.delete(sessionId);
    if (this.attachedSessionId === sessionId) {
      this.attachedSessionId = null;
      this.syncNativeViews();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    ipcMain.removeListener(BROWSER_OVERLAY_TO_MAIN_CHANNEL, this.handleOverlayIpc);
    ipcMain.removeListener(BROWSER_TAB_LOGIN_EVENT_CHANNEL, this.handleTabLoginIpc);
    ipcMain.removeHandler(BROWSER_TAB_NOTIFICATION_CHANNEL);
    ipcMain.removeListener(
      BROWSER_TAB_NOTIFICATION_EVENT_CHANNEL,
      this.handleTabNotificationEventIpc,
    );
    ipcMain.removeListener(
      BROWSER_TAB_PLUGIN_SIGNAL_CHANNEL,
      this.handleTabPluginSignalIpc,
    );
    ipcMain.removeListener(
      BROWSER_TAB_PLUGIN_COMMAND_RESULT_CHANNEL,
      this.handleTabPluginCommandResultIpc,
    );
    for (const [reqId, pending] of [...this.pendingPluginCommands.entries()]) {
      this.pendingPluginCommands.delete(reqId);
      clearTimeout(pending.timer);
      pending.reject(new Error("Built-in browser manager disposed."));
    }
    this.injectedByWcId.clear();
    this.pluginInjections = [];
    this.loginCapture.dispose();
    this.tabByWebContentsId.clear();
    this.popupWebContentsIds.clear();
    void this.historyStore?.flush();
    if (this.flashTimer) clearTimeout(this.flashTimer);
    if (this.wheelResyncTimer) clearTimeout(this.wheelResyncTimer);
    for (const sessionId of [...this.sessions.keys()]) {
      this.destroySession(sessionId);
    }
    for (const popup of [...this.embeddedPopups]) {
      try {
        if (popup && !popup.isDestroyed()) popup.close();
      } catch {
      }
    }
    this.embeddedPopups.clear();
    for (const pluginDir of [...this.embeddedPluginViews.keys()]) {
      this.destroyPluginEmbeddedView(pluginDir);
    }
    if (this.overlayView) {
      const win = this.deps.getMainWindow();
      if (this.overlayMounted && win && !win.isDestroyed()) {
        try {
          win.contentView.removeChildView(this.overlayView);
        } catch {
        }
      }
      closeViewSafely(this.overlayView);
      this.overlayView = null;
      this.overlayMounted = false;
    }
  }
}

function describeStepForOverlay(step: Exclude<BrowserBatchStep, { action: "handoff" | "fill_login" }>): string {
  switch (step.action) {
    case "click":
      return step.ref
        ? `Clicking element #${step.ref.id}…`
        : step.selector
          ? `Clicking ${step.selector.slice(0, 36)}…`
          : "Clicking on page…";
    case "type":
      return step.ref ? `Typing into #${step.ref.id}…` : "Typing text…";
    case "press":
      return `Pressing ${step.modifiers?.length ? `${step.modifiers.join("+")}+` : ""}${step.key}…`;
    case "select":
      return `Selecting option…`;
    case "hover":
      return step.ref ? `Hovering #${step.ref.id}…` : "Hovering element…";
    case "scroll":
      return "Scrolling page…";
    case "wait_for":
      return `Waiting for ${step.until}…`;
    case "upload_file":
      return "Attaching file…";
  }
}
