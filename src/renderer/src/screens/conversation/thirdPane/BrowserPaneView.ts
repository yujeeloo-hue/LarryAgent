import {
  ArrowLeft,
  ArrowRight,
  Clock,
  ExternalLink,
  Globe,
  KeyRound,
  Monitor,
  MoreHorizontal,
  PenTool,
  Plus,
  RotateCw,
  Terminal,
  Trash2,
  X,
} from "lucide";
import { getUiLanguage, t } from "../../../../../i18n/t.js";
import type { BackgroundTaskSummary } from "../../../../../shared/backgroundTasks.js";
import {
  DEFAULT_BROWSER_VIEW_RADIUS,
  filterBrowserHistory,
  formatBrowserHistoryUrlDisplay,
  formatBrowserTabLabel,
  type BrowserAnnotationHostEvent,
  type BrowserHistoryEntry,
  type BrowserOverlayMark,
  type BrowserSessionState,
  type BrowserTabSummary,
} from "../../../../../shared/browser.js";
import type {
  DemoCardState,
  DemoCardValues,
  DemoSettled,
  DemoSubmitReceipt,
} from "../../../../../session/demoCardState.js";
import { reconcileKeyedChildren } from "../../../ui/reconcileKeyedChildren.js";
import { createLucideIcon } from "../../../ui/originalIcons.js";
import { createDemoCardPanel } from "../cards/DemoCardView.js";
import {
  currentAnnotationTheme,
  type DemoAnnotationStore,
} from "../demoAnnotationStore.js";
import type { ArtifactDemoItem } from "./collectSessionArtifacts.js";

export type BrowserPaneCallbacks = {
  sessionId?: string;
  getDemoState: (toolCallId: string, settled: DemoSettled | null) => DemoCardState;
  getDemoAnnotationStore?: () => DemoAnnotationStore | undefined;
  onSubmitDemoParams: (
    toolCallId: string,
    values: DemoCardValues,
    note?: string,
  ) => void | Promise<void | DemoSubmitReceipt>;
  onOpenUrl: (url: string) => void;
  onBrowserStateChange?: (state: BrowserSessionState) => void;
  onRequestReveal?: () => void;
};

type UnifiedTabEntry =
  | { kind: "web"; key: string; tab: BrowserTabSummary }
  | { kind: "demo"; key: string; demo: ArtifactDemoItem };

const HISTORY_SUGGESTION_LIMIT = 8;
const START_RECENT_LIMIT = 6;
let nextHistoryListId = 1;

function icon(def: Parameters<typeof createLucideIcon>[0], size = 14): SVGElement {
  return createLucideIcon(def, { size, strokeWidth: 1.8 });
}

function createHistoryEntryIcon(favicon?: string): HTMLElement {
  const slot = document.createElement("span");
  slot.className = "tp-browser-history-icon";
  if (favicon) {
    const img = document.createElement("img");
    img.src = favicon;
    img.alt = "";
    img.className = "tp-browser-favicon";
    img.onerror = () => {
      slot.replaceChildren(icon(Globe, 12.5));
    };
    slot.append(img);
  } else {
    slot.append(icon(Clock, 12.5));
  }
  return slot;
}

function webAnnoTargetId(tabId: string): string {
  return `web:${tabId}`;
}

function hasBlockingDocumentOverlay(): boolean {
  if (typeof document === "undefined" || !document.body) return false;
  return Boolean(
    document.body.querySelector(
      ".demo-anno-lightbox, .modal-backdrop, .confirm-modal-backdrop, .dialog-backdrop, .settings-overlay, [data-blocks-native-views='1']",
    ),
  );
}

export class BrowserPaneView {
  readonly root: HTMLDivElement;

  private readonly tabStripRow: HTMLDivElement;
  private readonly tabListEl: HTMLDivElement;
  private readonly newTabBtn: HTMLButtonElement;

  private readonly toolbarEl: HTMLDivElement;
  private readonly backBtn: HTMLButtonElement;
  private readonly forwardBtn: HTMLButtonElement;
  private readonly reloadBtn: HTMLButtonElement;
  private readonly urlForm: HTMLFormElement;
  private readonly urlInput: HTMLInputElement;
  private readonly annotateBtn: HTMLButtonElement;
  private readonly annotateCountEl: HTMLSpanElement;
  private readonly moreBtn: HTMLButtonElement;

  private readonly historyPanelEl: HTMLDivElement;
  private readonly toolsDrawerEl: HTMLDivElement;
  private readonly autofillBannerEl: HTMLDivElement;
  private readonly autofillAccountsEl: HTMLDivElement;
  private readonly autofillDismissBtn: HTMLButtonElement;
  private readonly openExternalBtn: HTMLButtonElement;
  private readonly devToolsBtn: HTMLButtonElement;
  private readonly clearCacheBtn: HTMLButtonElement;
  private readonly clearAllBtn: HTMLButtonElement;

  private readonly handoffBannerEl: HTMLDivElement;
  private readonly handoffTextEl: HTMLSpanElement;
  private readonly handoffContinueBtn: HTMLButtonElement;
  private readonly handoffStopBtn: HTMLButtonElement;

  private readonly stageHost: HTMLDivElement;
  private readonly webFrameEl: HTMLDivElement;
  private readonly webHostEl: HTMLDivElement;
  private readonly startHostEl: HTMLDivElement;
  private readonly startLocalhostRow: HTMLDivElement;
  private readonly startRecentSection: HTMLDivElement;
  private readonly startRecentList: HTMLDivElement;
  private readonly demoHostEl: HTMLDivElement;

  private readonly mountedDemos = new Map<string, { el: HTMLElement; key: string }>();
  private readonly registeredWebAnnoHandlers = new Map<string, () => void>();

  private sessionId: string | null;
  private browserState: BrowserSessionState;
  private historyEntries: BrowserHistoryEntry[] = [];
  private visibleHistoryMatches: BrowserHistoryEntry[] = [];
  private historyFilterActive = false;
  private historyDismissed = false;
  private historyHighlightedIndex = -1;
  private readonly dismissedAutofillKeys = new Set<string>();
  private autofillBusy = false;
  private demos: readonly ArtifactDemoItem[] = [];
  private bgTasks: readonly BackgroundTaskSummary[] = [];
  private activeKind: "web" | "demo" = "web";
  private userRequestedBlankWeb = false;
  private selectedDemoId: string | null = null;
  private isVisible = false;
  private toolsDrawerOpen = false;
  private urlInputFocused = false;
  private lastViewportSig = "";
  private viewportRaf: number | null = null;
  private destroyed = false;

  private readonly unsubs: Array<() => void> = [];
  private annotationStoreUnsub: (() => void) | null = null;
  private hydrateSeq = 0;
  private resizeObserver: ResizeObserver | null = null;
  private bodyOverlayObserver: MutationObserver | null = null;

  constructor(private callbacks: BrowserPaneCallbacks) {
    this.sessionId = callbacks.sessionId ?? null;
    this.browserState = {
      sessionId: this.sessionId ?? "",
      tabs: [],
      activeTabId: null,
      control: { mode: "idle", activeTabId: null, updatedAt: 0 },
    };

    this.root = document.createElement("div");
    this.root.className = "tp-browser-root";

    // ── Bar 2: Unified multi-tab strip (Web tabs + Demo items + New Tab button) ──
    this.tabStripRow = document.createElement("div");
    this.tabStripRow.className = "tp-browser-tabs-bar";

    this.tabListEl = document.createElement("div");
    this.tabListEl.className = "tp-browser-tab-list tp-scroll-fade-x";
    this.tabListEl.setAttribute("role", "tablist");
    this.tabListEl.setAttribute("aria-label", t("Browser tabs"));

    this.newTabBtn = document.createElement("button");
    this.newTabBtn.type = "button";
    this.newTabBtn.className = "tp-browser-icon-btn tp-browser-new-tab-btn";
    this.newTabBtn.title = t("New browser tab");
    this.newTabBtn.setAttribute("aria-label", t("New browser tab"));
    this.newTabBtn.append(icon(Plus, 14));
    this.newTabBtn.addEventListener("click", () => {
      void this.handleNewTabClick();
    });

    this.tabStripRow.append(this.tabListEl, this.newTabBtn);

    // ── Bar 3: Web navigation & control toolbar ──
    this.toolbarEl = document.createElement("div");
    this.toolbarEl.className = "tp-browser-toolbar";

    this.backBtn = document.createElement("button");
    this.backBtn.type = "button";
    this.backBtn.className = "tp-browser-icon-btn";
    this.backBtn.title = t("Back");
    this.backBtn.setAttribute("aria-label", t("Back"));
    this.backBtn.append(icon(ArrowLeft, 14));
    this.backBtn.addEventListener("click", () => void this.navigate("back"));

    this.forwardBtn = document.createElement("button");
    this.forwardBtn.type = "button";
    this.forwardBtn.className = "tp-browser-icon-btn";
    this.forwardBtn.title = t("Forward");
    this.forwardBtn.setAttribute("aria-label", t("Forward"));
    this.forwardBtn.append(icon(ArrowRight, 14));
    this.forwardBtn.addEventListener("click", () => void this.navigate("forward"));

    this.reloadBtn = document.createElement("button");
    this.reloadBtn.type = "button";
    this.reloadBtn.className = "tp-browser-icon-btn";
    this.reloadBtn.title = t("Reload");
    this.reloadBtn.setAttribute("aria-label", t("Reload"));
    this.reloadBtn.append(icon(RotateCw, 13.5));
    this.reloadBtn.addEventListener("click", () => void this.navigate("reload"));

    const historyListId = `tp-browser-history-list-${nextHistoryListId++}`;
    this.historyPanelEl = document.createElement("div");
    this.historyPanelEl.id = historyListId;
    this.historyPanelEl.className = "tp-browser-history-panel";
    this.historyPanelEl.setAttribute("role", "listbox");
    this.historyPanelEl.setAttribute("aria-label", t("Browser history"));
    this.historyPanelEl.hidden = true;

    this.urlForm = document.createElement("form");
    this.urlForm.className = "tp-browser-url-form";
    this.urlInput = document.createElement("input");
    this.urlInput.type = "text";
    this.urlInput.className = "tp-browser-url-input";
    this.urlInput.placeholder = t("Enter URL or search…");
    this.urlInput.spellcheck = false;
    this.urlInput.autocomplete = "off";
    this.urlInput.setAttribute("role", "combobox");
    this.urlInput.setAttribute("aria-autocomplete", "list");
    this.urlInput.setAttribute("aria-expanded", "false");
    this.urlInput.setAttribute("aria-controls", historyListId);
    this.urlInput.addEventListener("focus", () => {
      this.urlInputFocused = true;
      this.historyFilterActive = false;
      this.historyDismissed = false;
      this.historyHighlightedIndex = -1;
      this.closeToolsDrawer();
      this.urlInput.select();
      this.renderHistoryPanel();
    });
    this.urlInput.addEventListener("input", () => {
      this.historyFilterActive = true;
      this.historyDismissed = false;
      this.historyHighlightedIndex = -1;
      this.renderHistoryPanel();
    });
    this.urlInput.addEventListener("keydown", (ev) => {
      if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        if (this.historyDismissed) {
          this.historyDismissed = false;
          this.renderHistoryPanel();
        }
        const count = this.visibleHistoryMatches.length;
        if (count === 0) return;
        ev.preventDefault();
        if (ev.key === "ArrowDown") {
          this.historyHighlightedIndex =
            this.historyHighlightedIndex < count - 1
              ? this.historyHighlightedIndex + 1
              : 0;
        } else {
          this.historyHighlightedIndex =
            this.historyHighlightedIndex > 0
              ? this.historyHighlightedIndex - 1
              : count - 1;
        }
        this.syncHistoryHighlight();
        return;
      }
      if (ev.key === "Escape" && !this.historyPanelEl.hidden) {
        ev.preventDefault();
        ev.stopPropagation();
        this.historyDismissed = true;
        this.historyHighlightedIndex = -1;
        this.renderHistoryPanel();
        return;
      }
      if (
        ev.key === "Enter" &&
        !this.historyPanelEl.hidden &&
        this.historyHighlightedIndex >= 0
      ) {
        const picked = this.visibleHistoryMatches[this.historyHighlightedIndex];
        if (!picked) return;
        ev.preventDefault();
        this.historyDismissed = true;
        this.historyHighlightedIndex = -1;
        this.urlInput.blur();
        void this.navigate("goto", picked.url);
      }
    });
    this.urlInput.addEventListener("blur", () => {
      this.urlInputFocused = false;
      this.historyFilterActive = false;
      this.historyDismissed = false;
      this.historyHighlightedIndex = -1;
      this.renderHistoryPanel();
      this.syncUrlInputValue();
    });
    this.urlForm.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const raw = this.urlInput.value.trim();
      if (!raw) return;
      this.historyDismissed = true;
      this.historyHighlightedIndex = -1;
      this.urlInput.blur();
      void this.navigate("goto", raw);
    });
    this.urlForm.append(this.urlInput);

    this.annotateBtn = document.createElement("button");
    this.annotateBtn.type = "button";
    this.annotateBtn.className = "tp-browser-action-btn";
    this.annotateBtn.title = t("Annotate elements on this webpage");
    this.annotateBtn.setAttribute("aria-label", t("Annotate"));
    const annoLabel = document.createElement("span");
    annoLabel.className = "tp-browser-action-label";
    annoLabel.textContent = t("Annotate");
    this.annotateCountEl = document.createElement("span");
    this.annotateCountEl.className = "tp-browser-anno-badge";
    this.annotateCountEl.hidden = true;
    this.annotateBtn.append(icon(PenTool, 13), annoLabel, this.annotateCountEl);
    this.annotateBtn.addEventListener("click", () => {
      void this.toggleAnnotateMode();
    });

    this.moreBtn = document.createElement("button");
    this.moreBtn.type = "button";
    this.moreBtn.className = "tp-browser-icon-btn";
    this.moreBtn.title = t("Browser options");
    this.moreBtn.setAttribute("aria-label", t("Browser options"));
    this.moreBtn.append(icon(MoreHorizontal, 14));
    this.moreBtn.addEventListener("click", () => {
      this.toolsDrawerOpen = !this.toolsDrawerOpen;
      this.toolsDrawerEl.hidden = !this.toolsDrawerOpen;
      this.moreBtn.classList.toggle("is-active", this.toolsDrawerOpen);
      this.syncTopBannerClass();
      this.scheduleViewportSync();
    });

    this.toolbarEl.append(
      this.backBtn,
      this.forwardBtn,
      this.reloadBtn,
      this.urlForm,
      this.annotateBtn,
      this.moreBtn,
    );

    // ── Inline options drawer (never overlaps native WebContentsView!) ──
    this.toolsDrawerEl = document.createElement("div");
    this.toolsDrawerEl.className = "tp-browser-tools-drawer";
    this.toolsDrawerEl.hidden = true;

    this.openExternalBtn = this.makeDrawerButton(ExternalLink, t("Open in system browser"), () => {
      const tab = this.activeWebTab();
      if (tab?.url && tab.url !== "about:blank") {
        this.callbacks.onOpenUrl(tab.url);
      }
      this.closeToolsDrawer();
    });
    this.devToolsBtn = this.makeDrawerButton(Terminal, t("DevTools"), () => {
      const tab = this.activeWebTab();
      if (this.sessionId && tab) {
        void window.jellybot?.browser?.openDevTools({ sessionId: this.sessionId, tabId: tab.id });
      }
      this.closeToolsDrawer();
    });
    this.clearCacheBtn = this.makeDrawerButton(Trash2, t("Clear cache"), () => {
      void window.jellybot?.browser?.clearData("cache");
      this.closeToolsDrawer();
    });
    this.clearAllBtn = this.makeDrawerButton(Trash2, t("Clear cookies & data"), () => {
      void window.jellybot?.browser?.clearData("all");
      this.closeToolsDrawer();
    });
    this.toolsDrawerEl.append(
      this.openExternalBtn,
      this.devToolsBtn,
      this.clearCacheBtn,
      this.clearAllBtn,
    );

    // ── Inline autofill bar (shown above viewport when saved logins exist for current login page) ──
    this.autofillBannerEl = document.createElement("div");
    this.autofillBannerEl.className = "tp-browser-autofill-banner";
    this.autofillBannerEl.hidden = true;

    const autofillLabel = document.createElement("span");
    autofillLabel.className = "tp-browser-autofill-label";
    autofillLabel.append(icon(KeyRound, 13), document.createTextNode(t("Saved login")));

    this.autofillAccountsEl = document.createElement("div");
    this.autofillAccountsEl.className = "tp-browser-autofill-accounts";

    this.autofillDismissBtn = document.createElement("button");
    this.autofillDismissBtn.type = "button";
    this.autofillDismissBtn.className = "tp-browser-autofill-dismiss";
    this.autofillDismissBtn.title = t("Dismiss");
    this.autofillDismissBtn.setAttribute("aria-label", t("Dismiss"));
    this.autofillDismissBtn.append(icon(X, 12));
    this.autofillDismissBtn.addEventListener("click", () => {
      const tab = this.activeWebTab();
      const key = tab ? this.autofillDismissKey(tab) : null;
      if (key) this.dismissedAutofillKeys.add(key);
      this.renderAutofillBanner();
    });

    this.autofillBannerEl.append(
      autofillLabel,
      this.autofillAccountsEl,
      this.autofillDismissBtn,
    );

    // ── Handoff banner (shown above viewport when Agent unlocks page for user action) ──
    this.handoffBannerEl = document.createElement("div");
    this.handoffBannerEl.className = "tp-browser-handoff-banner";
    this.handoffBannerEl.hidden = true;

    const handoffDot = document.createElement("span");
    handoffDot.className = "tp-browser-handoff-dot";
    this.handoffTextEl = document.createElement("span");
    this.handoffTextEl.className = "tp-browser-handoff-text";
    const handoffActions = document.createElement("div");
    handoffActions.className = "tp-browser-handoff-actions";

    this.handoffContinueBtn = document.createElement("button");
    this.handoffContinueBtn.type = "button";
    this.handoffContinueBtn.className = "tp-browser-handoff-btn is-primary";
    this.handoffContinueBtn.textContent = t("Continue");
    this.handoffContinueBtn.addEventListener("click", () => {
      if (!this.sessionId) return;
      void window.jellybot?.browser?.resolveHandoff({
        sessionId: this.sessionId,
        action: "resume",
      });
    });

    this.handoffStopBtn = document.createElement("button");
    this.handoffStopBtn.type = "button";
    this.handoffStopBtn.className = "tp-browser-handoff-btn is-danger";
    this.handoffStopBtn.textContent = t("Stop");
    this.handoffStopBtn.addEventListener("click", () => {
      if (!this.sessionId) return;
      void window.jellybot?.browser?.resolveHandoff({
        sessionId: this.sessionId,
        action: "stop",
      });
    });

    handoffActions.append(this.handoffContinueBtn, this.handoffStopBtn);
    this.handoffBannerEl.append(handoffDot, this.handoffTextEl, handoffActions);

    // ── Stage host (switches cleanly between WebContentsView placeholder, Start View, and Demo Panel) ──
    this.stageHost = document.createElement("div");
    this.stageHost.className = "tp-browser-stage";

    this.webFrameEl = document.createElement("div");
    this.webFrameEl.className = "tp-browser-web-frame";
    this.webFrameEl.hidden = true;

    this.webHostEl = document.createElement("div");
    this.webHostEl.className = "tp-browser-web-host";
    this.webFrameEl.append(this.webHostEl);

    this.startHostEl = document.createElement("div");
    this.startHostEl.className = "tp-browser-start";
    const startCard = document.createElement("div");
    startCard.className = "tp-browser-start-card";
    const startIcon = document.createElement("div");
    startIcon.className = "tp-browser-start-icon";
    startIcon.append(icon(Globe, 24));
    const startTitle = document.createElement("div");
    startTitle.className = "tp-browser-start-title";
    startTitle.textContent = t("Built-in Browser");
    const startDesc = document.createElement("div");
    startDesc.className = "tp-browser-start-desc";
    startDesc.textContent = t(
      "Enter a URL in the address bar above, or ask Larry to open a webpage. Larry can inspect elements directly, assist with actions, and read your page annotations.",
    );

    this.startLocalhostRow = document.createElement("div");
    this.startLocalhostRow.className = "tp-browser-start-chips";
    this.startLocalhostRow.hidden = true;

    this.startRecentSection = document.createElement("div");
    this.startRecentSection.className = "tp-browser-start-recent";
    this.startRecentSection.hidden = true;
    const startRecentLabel = document.createElement("div");
    startRecentLabel.className = "tp-browser-start-recent-label";
    startRecentLabel.textContent = t("Recent");
    this.startRecentList = document.createElement("div");
    this.startRecentList.className = "tp-browser-start-recent-list";
    this.startRecentSection.append(startRecentLabel, this.startRecentList);

    startCard.append(
      startIcon,
      startTitle,
      startDesc,
      this.startLocalhostRow,
      this.startRecentSection,
    );
    this.startHostEl.append(startCard);

    this.demoHostEl = document.createElement("div");
    this.demoHostEl.className = "tp-demo-stage";
    this.demoHostEl.hidden = true;

    this.stageHost.append(this.webFrameEl, this.startHostEl, this.demoHostEl);
    this.root.append(
      this.tabStripRow,
      this.toolbarEl,
      this.historyPanelEl,
      this.toolsDrawerEl,
      this.autofillBannerEl,
      this.handoffBannerEl,
      this.stageHost,
    );

    this.bindBridgeEvents();
    this.bindAnnotationStore();
    this.bindGeometryObservers();
    void this.hydrateFromMain();
  }

  private makeDrawerButton(
    iconDef: Parameters<typeof createLucideIcon>[0],
    label: string,
    onClick: () => void,
  ): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tp-browser-drawer-btn";
    const span = document.createElement("span");
    span.textContent = label;
    btn.append(icon(iconDef, 13), span);
    btn.addEventListener("click", onClick);
    return btn;
  }

  private syncTopBannerClass(): void {
    const hasTopBanner =
      !this.historyPanelEl.hidden ||
      !this.toolsDrawerEl.hidden ||
      !this.autofillBannerEl.hidden ||
      !this.handoffBannerEl.hidden;
    this.root.classList.toggle("has-top-banner", hasTopBanner);
  }

  private autofillDismissKey(tab: BrowserTabSummary): string {
    try {
      const parsed = new URL(tab.url);
      return `${tab.id}|${parsed.origin}`;
    } catch {
      return `${tab.id}|${tab.url}`;
    }
  }

  private closeToolsDrawer(): void {
    if (!this.toolsDrawerOpen) return;
    this.toolsDrawerOpen = false;
    this.toolsDrawerEl.hidden = true;
    this.moreBtn.classList.remove("is-active");
    this.syncTopBannerClass();
    this.scheduleViewportSync();
  }

  private bindBridgeEvents(): void {
    const browserApi = window.jellybot?.browser;
    if (!browserApi) return;

    this.unsubs.push(
      browserApi.onState((state) => {
        if (this.destroyed || !this.sessionId || state.sessionId !== this.sessionId) {
          return;
        }
        const prevCount = this.browserState.tabs.length;
        this.browserState = state;
        if (state.tabs.length > 0 && prevCount === 0 && this.activeKind === "web") {
          this.activeKind = "web";
        }
        if (state.control.mode === "agent" || state.control.mode === "handoff") {
          this.activeKind = "web";
        }
        this.callbacks.onBrowserStateChange?.(state);
        this.render();
      }),
    );

    this.unsubs.push(
      browserApi.onReveal((event) => {
        if (this.destroyed || !this.sessionId || event.sessionId !== this.sessionId) {
          return;
        }
        this.activeKind = "web";
        this.callbacks.onRequestReveal?.();
        this.render();
      }),
    );

    this.unsubs.push(
      browserApi.onAnnotationEvent((ev) => {
        if (this.destroyed || !this.sessionId || ev.sessionId !== this.sessionId) {
          return;
        }
        this.handleAnnotationHostEvent(ev);
      }),
    );

    if (browserApi.onHistoryChanged) {
      this.unsubs.push(
        browserApi.onHistoryChanged((entries) => {
          if (this.destroyed) return;
          this.historyEntries = entries;
          this.renderHistoryPanel();
          this.renderStartRecentHistory();
        }),
      );
    }
  }

  private bindAnnotationStore(): void {
    this.annotationStoreUnsub?.();
    this.annotationStoreUnsub = null;
    const store = this.callbacks.getDemoAnnotationStore?.();
    if (!store) return;
    this.annotationStoreUnsub = store.subscribe(() => {
      if (this.destroyed) return;
      this.syncAnnotateBadgeAndOverlayMarks();
    });
  }

  private bindGeometryObservers(): void {
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        this.scheduleViewportSync();
      });
      this.resizeObserver.observe(this.webHostEl);
      this.resizeObserver.observe(this.root);
    }
    const onWindowResize = (): void => this.scheduleViewportSync();
    window.addEventListener("resize", onWindowResize);
    this.unsubs.push(() => window.removeEventListener("resize", onWindowResize));

    const onTransitionEnd = (ev: Event): void => {
      if (ev.target instanceof Element && ev.target.classList.contains("app-shell-third")) {
        this.scheduleViewportSync();
      }
    };
    window.addEventListener("transitionend", onTransitionEnd);
    this.unsubs.push(() => window.removeEventListener("transitionend", onTransitionEnd));

    if (typeof MutationObserver !== "undefined" && document.body) {
      this.bodyOverlayObserver = new MutationObserver(() => {
        this.scheduleViewportSync();
      });
      this.bodyOverlayObserver.observe(document.body, {
        childList: true,
        subtree: false,
      });
    }
  }

  private async hydrateFromMain(): Promise<void> {
    const browserApi = window.jellybot?.browser;
    if (!browserApi) return;
    if (browserApi.getHistory) {
      void browserApi.getHistory().then(
        (entries) => {
          if (this.destroyed || !Array.isArray(entries)) return;
          this.historyEntries = entries;
          this.renderHistoryPanel();
          this.renderStartRecentHistory();
        },
        () => {},
      );
    }
    await this.hydrateStateFromMain();
  }

  private async hydrateStateFromMain(): Promise<void> {
    const browserApi = window.jellybot?.browser;
    const sessionId = this.sessionId;
    if (!browserApi || !sessionId) return;
    const seq = ++this.hydrateSeq;
    try {
      const state = await browserApi.getState(sessionId);
      if (
        this.destroyed ||
        seq !== this.hydrateSeq ||
        !state ||
        state.sessionId !== this.sessionId
      ) {
        return;
      }
      this.browserState = state;
      this.callbacks.onBrowserStateChange?.(state);
      this.render();
    } catch {
    }
  }

  switchSession(
    sessionId: string | null,
    callbacks: Omit<BrowserPaneCallbacks, "sessionId" | "onBrowserStateChange" | "onRequestReveal">,
  ): void {
    if (this.destroyed) return;
    this.pushViewportBounds(false);
    this.hydrateSeq += 1;
    this.annotationStoreUnsub?.();
    this.annotationStoreUnsub = null;
    for (const unreg of this.registeredWebAnnoHandlers.values()) unreg();
    this.registeredWebAnnoHandlers.clear();

    this.callbacks = {
      ...callbacks,
      ...(sessionId ? { sessionId } : {}),
      ...(this.callbacks.onBrowserStateChange
        ? { onBrowserStateChange: this.callbacks.onBrowserStateChange }
        : {}),
      ...(this.callbacks.onRequestReveal
        ? { onRequestReveal: this.callbacks.onRequestReveal }
        : {}),
    };

    this.mountedDemos.clear();
    this.demoHostEl.replaceChildren();
    this.dismissedAutofillKeys.clear();
    this.autofillBusy = false;
    this.demos = [];
    this.bgTasks = [];
    this.selectedDemoId = null;
    this.activeKind = "web";
    this.userRequestedBlankWeb = false;
    this.closeToolsDrawer();
    this.historyFilterActive = false;
    this.historyDismissed = false;
    this.historyHighlightedIndex = -1;
    this.urlInputFocused = false;
    this.urlInput.value = "";
    this.renderHistoryPanel();

    this.sessionId = sessionId;
    this.browserState = {
      sessionId: sessionId ?? "",
      tabs: [],
      activeTabId: null,
      control: { mode: "idle", activeTabId: null, updatedAt: 0 },
    };
    this.lastViewportSig = "";
    this.bindAnnotationStore();
    this.callbacks.onBrowserStateChange?.(this.browserState);
    this.render();
    void this.hydrateStateFromMain();
  }

  setSessionId(sessionId: string | null): void {
    if (this.sessionId === sessionId) return;
    this.switchSession(sessionId, this.callbacks);
  }

  getBrowserState(): BrowserSessionState {
    return this.browserState;
  }

  setVisible(visible: boolean): void {
    if (this.isVisible === visible) return;
    this.isVisible = visible;
    if (!visible) {
      this.pushViewportBounds(false);
    } else {
      this.render();
      this.scheduleViewportSync();
    }
  }

  syncTheme(): void {
    this.lastViewportSig = "";
    this.scheduleViewportSync();
  }

  setDemos(demos: readonly ArtifactDemoItem[], selectedDemoId?: string | null): void {
    this.demos = demos;
    const liveIds = new Set(demos.map((d) => d.id));
    for (const id of [...this.mountedDemos.keys()]) {
      if (!liveIds.has(id)) this.mountedDemos.delete(id);
    }
    if (selectedDemoId !== undefined) {
      this.selectedDemoId = selectedDemoId;
    }
    if (
      this.selectedDemoId &&
      !demos.some((d) => d.id === this.selectedDemoId)
    ) {
      this.selectedDemoId = demos[0]?.id ?? null;
    }
    if (this.activeKind === "demo" && demos.length === 0) {
      this.activeKind = "web";
    }
    if (this.browserState.tabs.length === 0 && demos.length > 0 && !this.userRequestedBlankWeb) {
      if (!this.selectedDemoId) this.selectedDemoId = demos[0]!.id;
      this.activeKind = "demo";
    }
    this.render();
  }

  setBackgroundTasks(tasks: readonly BackgroundTaskSummary[]): void {
    this.bgTasks = tasks;
    this.renderStartLocalhostChips();
  }

  openDemo(toolCallId: string): void {
    this.userRequestedBlankWeb = false;
    this.selectedDemoId = toolCallId;
    this.activeKind = "demo";
    this.render();
  }

  async openWebUrl(url: string): Promise<void> {
    this.userRequestedBlankWeb = false;
    this.activeKind = "web";
    if (!this.sessionId || !window.jellybot?.browser) return;
    await window.jellybot.browser.openTab({
      sessionId: this.sessionId,
      url,
      activate: true,
    });
    this.render();
  }

  private activeWebTab(): BrowserTabSummary | null {
    if (this.browserState.tabs.length === 0) return null;
    return (
      this.browserState.tabs.find((tItem) => tItem.id === this.browserState.activeTabId) ??
      this.browserState.tabs[0] ??
      null
    );
  }

  private async handleNewTabClick(): Promise<void> {
    this.activeKind = "web";
    if (!this.sessionId || !window.jellybot?.browser) {
      this.userRequestedBlankWeb = true;
      this.render();
      this.urlInput.focus();
      return;
    }
    this.userRequestedBlankWeb = false;
    await window.jellybot.browser.openTab({
      sessionId: this.sessionId,
      activate: true,
    });
    this.render();
    requestAnimationFrame(() => {
      this.urlInput.focus();
      this.urlInput.select();
    });
  }

  private async navigate(
    action: "goto" | "back" | "forward" | "reload",
    url?: string,
  ): Promise<void> {
    if (!this.sessionId || !window.jellybot?.browser) return;
    const tab = this.activeWebTab();
    if (!tab && action === "goto" && url) {
      await this.openWebUrl(url);
      return;
    }
    if (!tab) return;
    await window.jellybot.browser.navigate({
      sessionId: this.sessionId,
      tabId: tab.id,
      action,
      ...(url !== undefined ? { url } : {}),
    });
  }

  private ensureWebAnnoHostRegistered(tab: BrowserTabSummary): void {
    const store = this.callbacks.getDemoAnnotationStore?.();
    if (!store) return;
    const targetId = webAnnoTargetId(tab.id);
    if (this.registeredWebAnnoHandlers.has(targetId)) return;
    const unreg = store.registerHostHandlers(targetId, {
      onFocus: (annotationId) => {
        const items = store.getItemsForDemo(targetId);
        const item = items.find((i) => i.id === annotationId);
        if (!item || !this.sessionId) return;
        this.activeKind = "web";
        this.callbacks.onRequestReveal?.();
        void window.jellybot?.browser?.focusAnnotation({
          sessionId: this.sessionId,
          tabId: tab.id,
          selector: item.selector,
          rect: item.rect,
        });
      },
      onExitAnnotate: () => {
        if (!this.sessionId) return;
        if (this.browserState.control.mode === "annotate") {
          void window.jellybot?.browser?.setAnnotateMode({
            sessionId: this.sessionId,
            enabled: false,
            tabId: tab.id,
          });
        }
      },
    });
    this.registeredWebAnnoHandlers.set(targetId, unreg);
  }

  private buildOverlayMarksForTab(tabId: string): {
    marks: BrowserOverlayMark[];
    selectedId: string | null;
  } {
    const store = this.callbacks.getDemoAnnotationStore?.();
    if (!store) return { marks: [], selectedId: null };
    const targetId = webAnnoTargetId(tabId);
    const items = store.getItemsForDemo(targetId);
    const selectedId = store.getSelectedIdForDemo(targetId);
    return {
      selectedId,
      marks: items.map((item, idx) => ({
        id: item.id,
        number: idx + 1,
        rect: item.rect,
        label: item.label,
        selector: item.selector,
        comment: item.comment,
        selected: item.id === selectedId,
      })),
    };
  }

  private async toggleAnnotateMode(): Promise<void> {
    if (!this.sessionId || !window.jellybot?.browser) return;
    const tab = this.activeWebTab();
    if (!tab) return;
    if (this.browserState.control.mode === "agent") return;
    this.ensureWebAnnoHostRegistered(tab);
    const nextEnabled = this.browserState.control.mode !== "annotate";
    const { marks, selectedId } = this.buildOverlayMarksForTab(tab.id);
    await window.jellybot.browser.setAnnotateMode({
      sessionId: this.sessionId,
      enabled: nextEnabled,
      tabId: tab.id,
      marks,
      selectedId,
    });
  }

  private handleAnnotationHostEvent(ev: BrowserAnnotationHostEvent): void {
    const store = this.callbacks.getDemoAnnotationStore?.();
    if (!store) return;
    const tab = this.browserState.tabs.find((tItem) => tItem.id === ev.tabId);
    if (tab) this.ensureWebAnnoHostRegistered(tab);

    switch (ev.type) {
      case "picked": {
        const pick = ev.pick;
        const targetId = webAnnoTargetId(ev.tabId);
        const title = formatBrowserTabLabel(pick.title, pick.url);
        store.addAnnotation({
          demo: {
            kind: "web",
            toolCallId: targetId,
            tabId: ev.tabId,
            url: pick.url,
            title,
            path: pick.url,
          },
          item: {
            kind: pick.kind,
            rect: pick.rect,
            ...(pick.normRect ? { normRect: pick.normRect } : {}),
            scrollTop: pick.scrollTop,
            selector: pick.selector,
            label: pick.label,
            tag: pick.tag,
            ...(pick.text ? { text: pick.text } : {}),
            ...(pick.outerHtml ? { outerHtml: pick.outerHtml } : {}),
            ...(pick.styles ? { styles: pick.styles } : {}),
            ...(pick.enclosedLabels ? { enclosedLabels: pick.enclosedLabels } : {}),
            comment: ev.comment,
          },
          viewportW: pick.viewportW,
          viewportH: pick.viewportH,
          baseDataUrl: pick.baseDataUrl ?? null,
        });
        break;
      }
      case "comment_updated": {
        store.updateComment(ev.markId, ev.comment);
        break;
      }
      case "mark_deleted": {
        store.removeAnnotation(ev.markId);
        break;
      }
      case "mark_selected": {
        store.setSelectedId(ev.markId);
        break;
      }
      case "exit_annotate": {
        this.renderToolbarState();
        break;
      }
    }
  }

  private syncAnnotateBadgeAndOverlayMarks(): void {
    const tab = this.activeWebTab();
    const store = this.callbacks.getDemoAnnotationStore?.();
    const count = tab && store ? store.getCountForDemo(webAnnoTargetId(tab.id)) : 0;
    this.annotateCountEl.textContent = String(count);
    this.annotateCountEl.hidden = count === 0;

    if (tab && this.sessionId && window.jellybot?.browser) {
      const { marks, selectedId } = this.buildOverlayMarksForTab(tab.id);
      if (this.browserState.control.mode === "annotate") {
        void window.jellybot.browser.syncAnnotations({
          sessionId: this.sessionId,
          tabId: tab.id,
          marks,
          selectedId,
        });
      }
    }
  }

  private syncUrlInputValue(): void {
    if (this.urlInputFocused) return;
    const tab = this.activeWebTab();
    const nextUrl = tab && tab.url !== "about:blank" ? tab.url : "";
    if (this.urlInput.value !== nextUrl) {
      this.urlInput.value = nextUrl;
    }
  }

  private renderTabStrip(): void {
    const entries: UnifiedTabEntry[] = [
      ...this.browserState.tabs.map((tab) => ({
        kind: "web" as const,
        key: `web:${tab.id}`,
        tab,
      })),
      ...this.demos.map((demo) => ({
        kind: "demo" as const,
        key: `demo:${demo.id}`,
        demo,
      })),
    ];

    const activeWebId = this.activeKind === "web" ? this.activeWebTab()?.id ?? null : null;
    const activeDemoId =
      this.activeKind === "demo"
        ? (this.demos.find((d) => d.id === this.selectedDemoId)?.id ?? this.demos[0]?.id ?? null)
        : null;
    const controlMode = this.browserState.control.mode;
    const controlTabId = this.browserState.control.activeTabId;

    reconcileKeyedChildren(this.tabListEl, entries, {
      key: (entry) => entry.key,
      signature: (entry) => {
        if (entry.kind === "web") {
          const isActive = entry.tab.id === activeWebId;
          const isControlled =
            (controlMode === "agent" || controlMode === "handoff") &&
            controlTabId === entry.tab.id;
          return `w|${isActive ? 1 : 0}|${isControlled ? controlMode : 0}|${entry.tab.loading ? 1 : 0}|${entry.tab.title}|${entry.tab.url}|${entry.tab.favicon ?? ""}`;
        }
        const isActive = entry.demo.id === activeDemoId;
        return `d|${isActive ? 1 : 0}|${entry.demo.title}|${entry.demo.status}`;
      },
      create: (entry) => {
        const pill = document.createElement("div");
        pill.className = "tp-browser-tab";
        pill.setAttribute("role", "tab");
        pill.tabIndex = 0;

        const iconSlot = document.createElement("span");
        iconSlot.className = "tp-browser-tab-icon";
        const titleEl = document.createElement("span");
        titleEl.className = "tp-browser-tab-title";
        pill.append(iconSlot, titleEl);

        if (entry.kind === "web") {
          const closeBtn = document.createElement("button");
          closeBtn.type = "button";
          closeBtn.className = "tp-browser-tab-close";
          closeBtn.title = t("Close tab");
          closeBtn.setAttribute("aria-label", t("Close tab"));
          closeBtn.append(icon(X, 11));
          closeBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            if (!this.sessionId) return;
            void window.jellybot?.browser?.closeTab({
              sessionId: this.sessionId,
              tabId: entry.tab.id,
            });
          });
          pill.append(closeBtn);
          pill.addEventListener("click", () => {
            this.activeKind = "web";
            if (this.sessionId && this.browserState.activeTabId !== entry.tab.id) {
              void window.jellybot?.browser?.switchTab({
                sessionId: this.sessionId,
                tabId: entry.tab.id,
              });
            }
            this.render();
          });
        } else {
          pill.addEventListener("click", () => {
            this.selectedDemoId = entry.demo.id;
            this.activeKind = "demo";
            this.render();
          });
        }

        this.patchTabPill(pill, entry, activeWebId, activeDemoId, controlMode, controlTabId);
        return pill;
      },
      update: (pill, entry) => {
        this.patchTabPill(pill, entry, activeWebId, activeDemoId, controlMode, controlTabId);
      },
    });
  }

  private patchTabPill(
    pill: HTMLElement,
    entry: UnifiedTabEntry,
    activeWebId: string | null,
    activeDemoId: string | null,
    controlMode: BrowserSessionState["control"]["mode"],
    controlTabId: string | null,
  ): void {
    const iconSlot = pill.querySelector<HTMLElement>(".tp-browser-tab-icon")!;
    const titleEl = pill.querySelector<HTMLElement>(".tp-browser-tab-title")!;

    if (entry.kind === "web") {
      const isActive = entry.tab.id === activeWebId;
      const isControlled =
        (controlMode === "agent" || controlMode === "handoff") &&
        controlTabId === entry.tab.id;
      pill.classList.toggle("is-active", isActive);
      pill.classList.toggle("is-controlled", isControlled);
      pill.setAttribute("aria-selected", isActive ? "true" : "false");
      const label = formatBrowserTabLabel(entry.tab.title, entry.tab.url);
      if (titleEl.textContent !== label) titleEl.textContent = label;
      pill.title = entry.tab.url !== "about:blank" ? `${label}\n${entry.tab.url}` : label;

      if (isControlled) {
        iconSlot.replaceChildren();
        const dot = document.createElement("span");
        dot.className = `tp-browser-live-dot ${controlMode === "handoff" ? "is-handoff" : ""}`;
        iconSlot.append(dot);
      } else if (entry.tab.favicon) {
        const existing = iconSlot.querySelector<HTMLImageElement>("img");
        if (!existing || existing.src !== entry.tab.favicon) {
          const img = document.createElement("img");
          img.src = entry.tab.favicon;
          img.alt = "";
          img.className = "tp-browser-favicon";
          img.onerror = () => {
            iconSlot.replaceChildren(icon(Globe, 12.5));
          };
          iconSlot.replaceChildren(img);
        }
      } else {
        iconSlot.replaceChildren(icon(Globe, 12.5));
      }
    } else {
      const isActive = entry.demo.id === activeDemoId;
      pill.classList.toggle("is-active", isActive);
      pill.classList.remove("is-controlled");
      pill.setAttribute("aria-selected", isActive ? "true" : "false");
      if (titleEl.textContent !== entry.demo.title) titleEl.textContent = entry.demo.title;
      pill.title = entry.demo.relativePath;
      iconSlot.replaceChildren(icon(Monitor, 12.5));
    }
  }

  private renderToolbarState(): void {
    const showDemo = this.activeKind === "demo" && this.demos.length > 0;
    const tab = this.activeWebTab();
    const control = this.browserState.control;
    const isAgent = control.mode === "agent";
    const isHandoff = control.mode === "handoff";
    const isAnnotate = control.mode === "annotate";

    this.toolbarEl.hidden = showDemo;
    if (showDemo) {
      this.closeToolsDrawer();
    }

    this.backBtn.disabled = !tab || !tab.canGoBack || isAgent;
    this.forwardBtn.disabled = !tab || !tab.canGoForward || isAgent;
    this.reloadBtn.disabled = !tab || isAgent;
    this.reloadBtn.classList.toggle("is-loading", Boolean(tab?.loading));
    this.urlInput.disabled = isAgent;
    this.syncUrlInputValue();

    this.annotateBtn.disabled = !tab || isAgent;
    this.annotateBtn.classList.toggle("is-active", isAnnotate);
    this.syncAnnotateBadgeAndOverlayMarks();

    this.handoffBannerEl.hidden = !isHandoff || showDemo;
    if (isHandoff) {
      this.handoffTextEl.textContent =
        control.handoffMessage || t("Please complete this step in the browser, then click Continue.");
    }
    this.renderHistoryPanel();
    this.renderAutofillBanner();
    this.syncTopBannerClass();
  }

  private renderAutofillBanner(): void {
    const showDemo = this.activeKind === "demo" && this.demos.length > 0;
    const isAgent = this.browserState.control.mode === "agent";
    const tab = this.activeWebTab();
    const accounts = tab?.savedAccounts ?? [];
    const dismissKey = tab ? this.autofillDismissKey(tab) : "";
    const shouldShow = Boolean(
      !showDemo &&
        !isAgent &&
        tab &&
        tab.hasLoginForm === true &&
        accounts.length > 0 &&
        !this.dismissedAutofillKeys.has(dismissKey),
    );

    const wasHidden = this.autofillBannerEl.hidden;
    this.autofillBannerEl.hidden = !shouldShow;
    if (shouldShow && tab) {
      reconcileKeyedChildren(this.autofillAccountsEl, accounts, {
        key: (account) => account,
        signature: (account) => `${account}|${this.autofillBusy ? 1 : 0}`,
        create: (account) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "tp-browser-autofill-btn";
          btn.dataset.autofillAccount = account;
          btn.textContent = account;
          btn.disabled = this.autofillBusy;
          btn.addEventListener("click", () => {
            void this.handleAutofillLogin(tab, account);
          });
          return btn;
        },
        update: (btn, account) => {
          btn.textContent = account;
          (btn as HTMLButtonElement).disabled = this.autofillBusy;
        },
      });
    } else {
      this.autofillAccountsEl.replaceChildren();
    }

    if (wasHidden !== this.autofillBannerEl.hidden) {
      this.syncTopBannerClass();
      this.scheduleViewportSync();
    }
  }

  private async handleAutofillLogin(tab: BrowserTabSummary, account: string): Promise<void> {
    const browserApi = window.jellybot?.browser;
    if (!this.sessionId || !browserApi?.autofillLogin || this.autofillBusy) return;
    this.autofillBusy = true;
    this.renderAutofillBanner();
    try {
      const res = await browserApi.autofillLogin({
        sessionId: this.sessionId,
        tabId: tab.id,
        account,
        submit: false,
      });
      if (!this.destroyed && res.ok) {
        this.dismissedAutofillKeys.add(this.autofillDismissKey(tab));
      }
    } catch {
    } finally {
      this.autofillBusy = false;
      if (!this.destroyed) {
        this.renderAutofillBanner();
      }
    }
  }

  private renderHistoryPanel(): void {
    const showDemo = this.activeKind === "demo" && this.demos.length > 0;
    const isAgent = this.browserState.control.mode === "agent";
    const tab = this.activeWebTab();
    const canShow =
      this.urlInputFocused &&
      !this.historyDismissed &&
      !showDemo &&
      !isAgent &&
      this.historyEntries.length > 0;

    const query = this.historyFilterActive ? this.urlInput.value : "";
    const excludeUrl =
      !this.historyFilterActive && tab && tab.url !== "about:blank"
        ? tab.url
        : undefined;
    const matches = canShow
      ? filterBrowserHistory(this.historyEntries, query, {
          limit: HISTORY_SUGGESTION_LIMIT,
          ...(excludeUrl ? { excludeUrl } : {}),
        })
      : [];

    this.visibleHistoryMatches = matches;
    if (this.historyHighlightedIndex >= matches.length) {
      this.historyHighlightedIndex = matches.length - 1;
    }

    const wasHidden = this.historyPanelEl.hidden;
    const shouldHide = matches.length === 0;
    this.historyPanelEl.hidden = shouldHide;
    this.urlInput.setAttribute("aria-expanded", shouldHide ? "false" : "true");

    reconcileKeyedChildren(this.historyPanelEl, matches, {
      key: (entry) => entry.url,
      signature: (entry) => `${entry.url}|${entry.title}|${entry.favicon ?? ""}`,
      create: (entry) => {
        const row = document.createElement("div");
        row.className = "tp-browser-history-item";
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", "false");
        row.dataset.historyUrl = entry.url;
        row.title = entry.url;

        const textWrap = document.createElement("div");
        textWrap.className = "tp-browser-history-copy";
        const titleEl = document.createElement("span");
        titleEl.className = "tp-browser-history-title";
        titleEl.textContent = formatBrowserTabLabel(entry.title, entry.url);
        const urlEl = document.createElement("span");
        urlEl.className = "tp-browser-history-url";
        urlEl.textContent = formatBrowserHistoryUrlDisplay(entry.url);
        textWrap.append(titleEl, urlEl);

        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "tp-browser-history-remove";
        removeBtn.title = t("Remove from history");
        removeBtn.setAttribute(
          "aria-label",
          t("Remove {url} from history", { url: entry.url }),
        );
        removeBtn.append(icon(X, 11));
        removeBtn.addEventListener("mousedown", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
        });
        removeBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          void this.handleRemoveHistoryEntry(entry.url);
        });

        row.addEventListener("mousedown", (ev) => {
          ev.preventDefault();
        });
        row.addEventListener("click", () => {
          this.historyDismissed = true;
          this.historyHighlightedIndex = -1;
          this.urlInput.blur();
          void this.navigate("goto", entry.url);
        });

        row.append(createHistoryEntryIcon(entry.favicon), textWrap, removeBtn);
        return row;
      },
      update: (row, entry) => {
        row.title = entry.url;
        const titleEl = row.querySelector<HTMLElement>(".tp-browser-history-title");
        const urlEl = row.querySelector<HTMLElement>(".tp-browser-history-url");
        if (titleEl) titleEl.textContent = formatBrowserTabLabel(entry.title, entry.url);
        if (urlEl) urlEl.textContent = formatBrowserHistoryUrlDisplay(entry.url);
        const existingIcon = row.querySelector<HTMLElement>(".tp-browser-history-icon");
        if (existingIcon) {
          existingIcon.replaceWith(createHistoryEntryIcon(entry.favicon));
        }
      },
    });

    this.syncHistoryHighlight();
    if (wasHidden !== shouldHide) {
      this.syncTopBannerClass();
      this.scheduleViewportSync();
    }
  }

  private syncHistoryHighlight(): void {
    const rows = Array.from(this.historyPanelEl.children) as HTMLElement[];
    rows.forEach((row, index) => {
      const active = index === this.historyHighlightedIndex;
      row.classList.toggle("is-active", active);
      row.setAttribute("aria-selected", active ? "true" : "false");
    });
  }

  private async handleRemoveHistoryEntry(url: string): Promise<void> {
    const browserApi = window.jellybot?.browser;
    if (!browserApi?.removeHistoryEntry) return;
    try {
      const res = await browserApi.removeHistoryEntry(url);
      if (this.destroyed) return;
      this.historyEntries = res.entries;
      this.renderHistoryPanel();
      this.renderStartRecentHistory();
    } catch {
    }
  }

  private renderStartRecentHistory(): void {
    const recent = this.historyEntries.slice(0, START_RECENT_LIMIT);
    this.startRecentSection.hidden = recent.length === 0;
    reconcileKeyedChildren(this.startRecentList, recent, {
      key: (entry) => entry.url,
      signature: (entry) => `${entry.url}|${entry.title}|${entry.favicon ?? ""}`,
      create: (entry) => {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "tp-browser-start-recent-item";
        item.title = entry.url;
        const copy = document.createElement("span");
        copy.className = "tp-browser-start-recent-copy";
        const label = document.createElement("span");
        label.className = "tp-browser-start-recent-title";
        label.textContent = formatBrowserTabLabel(entry.title, entry.url);
        const urlEl = document.createElement("span");
        urlEl.className = "tp-browser-start-recent-url";
        urlEl.textContent = formatBrowserHistoryUrlDisplay(entry.url);
        copy.append(label, urlEl);
        item.append(createHistoryEntryIcon(entry.favicon), copy);
        item.addEventListener("click", () => {
          void this.openWebUrl(entry.url);
        });
        return item;
      },
      update: (item, entry) => {
        item.title = entry.url;
        const titleEl = item.querySelector<HTMLElement>(".tp-browser-start-recent-title");
        const urlEl = item.querySelector<HTMLElement>(".tp-browser-start-recent-url");
        if (titleEl) titleEl.textContent = formatBrowserTabLabel(entry.title, entry.url);
        if (urlEl) urlEl.textContent = formatBrowserHistoryUrlDisplay(entry.url);
        const existingIcon = item.querySelector<HTMLElement>(".tp-browser-history-icon");
        if (existingIcon) {
          existingIcon.replaceWith(createHistoryEntryIcon(entry.favicon));
        }
      },
    });
  }

  private renderStartLocalhostChips(): void {
    const urls: string[] = [];
    const seen = new Set<string>();
    for (const task of this.bgTasks) {
      if (task.status !== "running") continue;
      for (const u of task.detectedUrls) {
        if (!seen.has(u)) {
          seen.add(u);
          urls.push(u);
        }
      }
    }
    this.startLocalhostRow.hidden = urls.length === 0;
    reconcileKeyedChildren(this.startLocalhostRow, urls, {
      key: (u) => u,
      signature: (u) => u,
      create: (u) => {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "tp-browser-start-chip";
        chip.append(icon(Globe, 12), document.createTextNode(u));
        chip.addEventListener("click", () => {
          void this.openWebUrl(u);
        });
        return chip;
      },
      update: () => {},
    });
  }

  private renderDemoStage(): void {
    const active: ArtifactDemoItem | null =
      this.demos.find((d) => d.id === this.selectedDemoId) ?? this.demos[0] ?? null;
    if (!active) {
      this.demoHostEl.replaceChildren();
      return;
    }
    this.selectedDemoId = active.id;
    const panelKey = `${active.path}|${active.hasResult ? 1 : 0}|${active.ok ? 1 : 0}|${active.status}`;
    let cached = this.mountedDemos.get(active.id);
    if (!cached || cached.key !== panelKey) {
      const state = this.callbacks.getDemoState(active.id, active.settled);
      const panel = createDemoCardPanel({
        toolCallId: active.id,
        path: active.path,
        title: active.title,
        ...(active.prompt ? { prompt: active.prompt } : {}),
        params: active.params,
        hasResult: active.hasResult,
        ok: active.ok,
        settled: active.settled,
        state,
        ...(this.callbacks.getDemoAnnotationStore?.()
          ? { annotationStore: this.callbacks.getDemoAnnotationStore()! }
          : {}),
        onSubmitDemoParams: (values, note) =>
          this.callbacks.onSubmitDemoParams(active.id, values, note),
      });
      cached = { el: panel, key: panelKey };
      this.mountedDemos.set(active.id, cached);
    }
    if (this.demoHostEl.firstElementChild !== cached.el) {
      this.demoHostEl.replaceChildren(cached.el);
    }
  }

  render(): void {
    if (this.destroyed) return;
    this.renderTabStrip();
    this.renderToolbarState();
    this.renderStartLocalhostChips();
    this.renderStartRecentHistory();

    const showDemo = this.activeKind === "demo" && this.demos.length > 0;
    const tab = this.activeWebTab();
    const showWeb = !showDemo && tab !== null;
    const showStart = !showDemo && tab === null;

    this.root.classList.toggle("is-web-active", showWeb);
    this.demoHostEl.hidden = !showDemo;
    this.webFrameEl.hidden = !showWeb;
    this.startHostEl.hidden = !showStart;

    if (showDemo) {
      this.renderDemoStage();
      this.pushViewportBounds(false);
    } else if (showWeb) {
      this.scheduleViewportSync();
    } else {
      this.pushViewportBounds(false);
    }
  }

  private scheduleViewportSync(): void {
    if (this.destroyed) return;
    if (this.viewportRaf !== null) return;
    if (typeof requestAnimationFrame !== "function") {
      this.pushViewportBounds(true);
      return;
    }
    this.viewportRaf = requestAnimationFrame(() => {
      this.viewportRaf = null;
      this.pushViewportBounds(true);
    });
  }

  private pushViewportBounds(allowVisible: boolean): void {
    const browserApi = window.jellybot?.browser;
    if (!browserApi) return;

    const showDemo = this.activeKind === "demo" && this.demos.length > 0;
    const tab = this.activeWebTab();
    const shouldBeVisible =
      allowVisible &&
      this.isVisible &&
      !showDemo &&
      tab !== null &&
      !this.webFrameEl.hidden &&
      !hasBlockingDocumentOverlay();

    const theme = currentAnnotationTheme();
    const lang = getUiLanguage();
    const parsedRadius =
      typeof getComputedStyle === "function"
        ? Number.parseFloat(getComputedStyle(this.webHostEl).borderRadius || "")
        : Number.NaN;
    const borderRadius =
      Number.isFinite(parsedRadius) && parsedRadius >= 0
        ? Math.round(parsedRadius)
        : DEFAULT_BROWSER_VIEW_RADIUS;
    if (!shouldBeVisible) {
      const sig = `hidden|${this.sessionId ?? ""}|${theme}|${lang}|${borderRadius}`;
      if (sig === this.lastViewportSig) return;
      this.lastViewportSig = sig;
      browserApi.setViewport({
        sessionId: this.sessionId,
        bounds: { x: 0, y: 0, width: 0, height: 0, visible: false, borderRadius, theme, lang },
      });
      return;
    }

    const r = this.webHostEl.getBoundingClientRect();
    const rawRight = Number.isFinite(r.right) ? r.right : r.left + r.width;
    const rawBottom = Number.isFinite(r.bottom) ? r.bottom : r.top + r.height;
    const x = Math.ceil(r.left);
    const y = Math.ceil(r.top);
    const width = Math.max(0, Math.floor(rawRight) - x);
    const height = Math.max(0, Math.floor(rawBottom) - y);
    const visible = width >= 20 && height >= 20;
    const sig = `${visible ? 1 : 0}|${this.sessionId ?? ""}|${x},${y},${width},${height}|${borderRadius}|${theme}|${lang}`;
    if (sig === this.lastViewportSig) return;
    this.lastViewportSig = sig;
    browserApi.setViewport({
      sessionId: this.sessionId,
      bounds: { x, y, width, height, visible, borderRadius, theme, lang },
    });
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.viewportRaf !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.viewportRaf);
      this.viewportRaf = null;
    }
    this.pushViewportBounds(false);
    this.resizeObserver?.disconnect();
    this.bodyOverlayObserver?.disconnect();
    this.annotationStoreUnsub?.();
    this.annotationStoreUnsub = null;
    for (const unsub of this.unsubs) unsub();
    this.unsubs.length = 0;
    for (const unreg of this.registeredWebAnnoHandlers.values()) unreg();
    this.registeredWebAnnoHandlers.clear();
    this.mountedDemos.clear();
    this.root.remove();
  }
}
