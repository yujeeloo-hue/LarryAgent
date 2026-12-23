import assert from "node:assert/strict";
import Module from "node:module";
import { before, describe, test } from "node:test";
import { parseHTML } from "linkedom";
import type {
  BrowserAnnotationHostEvent,
  BrowserHistoryEntry,
  BrowserSessionState,
  BrowserViewportBounds,
} from "../../../../../shared/browser.js";
import type { SessionArtifactsSnapshot } from "./collectSessionArtifacts.js";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
const { document, window } = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document,
  window,
  HTMLElement: window.HTMLElement,
  HTMLButtonElement: window.HTMLButtonElement,
  HTMLInputElement: window.HTMLInputElement,
  Element: window.Element,
  Node: window.Node,
  Event: window.Event,
  MouseEvent: window.MouseEvent,
  PointerEvent: window.Event,
  CustomEvent: window.CustomEvent,
  requestAnimationFrame: (cb: () => void) => {
    cb();
    return 1;
  },
  cancelAnimationFrame: () => {},
});

let AppShellView: typeof import("../../../shell/AppShellView.js").AppShellView;
let ThirdPaneController: typeof import("./ThirdPaneController.js").ThirdPaneController;
let DemoAnnotationStore: typeof import("../demoAnnotationStore.js").DemoAnnotationStore;
let materializeDemoAnnotationSubmission: typeof import("../demoAnnotationStore.js").materializeDemoAnnotationSubmission;
let createDemoAnnotationCard: typeof import("../cards/DemoAnnotationCardView.js").createDemoAnnotationCard;
let parseDemoAnnotationMessage: typeof import("../../../../../session/demoAnnotations.js").parseDemoAnnotationMessage;

before(async () => {
  ({ AppShellView } = await import("../../../shell/AppShellView.js"));
  ({ ThirdPaneController } = await import("./ThirdPaneController.js"));
  ({ DemoAnnotationStore, materializeDemoAnnotationSubmission } = await import("../demoAnnotationStore.js"));
  ({ createDemoAnnotationCard } = await import("../cards/DemoAnnotationCardView.js"));
  ({ parseDemoAnnotationMessage } = await import("../../../../../session/demoAnnotations.js"));
});

function createMockBrowserBridge(sessionId: string) {
  let state: BrowserSessionState = {
    sessionId,
    tabs: [
      {
        id: "btab_1",
        sessionId,
        url: "https://example.com/dashboard",
        title: "Dashboard",
        loading: false,
        canGoBack: true,
        canGoForward: false,
        createdAt: 1,
      },
      {
        id: "btab_2",
        sessionId,
        url: "http://localhost:3000",
        title: "Local App",
        loading: false,
        canGoBack: false,
        canGoForward: false,
        createdAt: 2,
      },
    ],
    activeTabId: "btab_1",
    control: { mode: "idle", activeTabId: "btab_1", updatedAt: 1 },
  };
  const stateListeners = new Set<(s: BrowserSessionState) => void>();
  const revealListeners = new Set<(e: { sessionId: string; tabId: string }) => void>();
  const annoListeners = new Set<(e: BrowserAnnotationHostEvent) => void>();
  const historyListeners = new Set<(entries: BrowserHistoryEntry[]) => void>();
  let history: BrowserHistoryEntry[] = [
    {
      url: "https://github.com/org/repo",
      title: "Repo",
      visitCount: 4,
      lastVisitedAt: 300,
    },
    {
      url: "https://docs.example.com/start",
      title: "Docs",
      visitCount: 2,
      lastVisitedAt: 200,
    },
    {
      url: "https://example.com/dashboard",
      title: "Dashboard",
      visitCount: 5,
      lastVisitedAt: 400,
    },
  ];
  const calls: Array<{ name: string; args: unknown }> = [];
  const viewportHistory: Array<{ sessionId: string | null; bounds: BrowserViewportBounds }> = [];

  const emitState = (next: BrowserSessionState): void => {
    state = next;
    for (const fn of stateListeners) fn(state);
  };
  const emitHistory = (next: BrowserHistoryEntry[]): void => {
    history = next;
    for (const fn of historyListeners) fn(history.map((e) => ({ ...e })));
  };

  const api = {
    getState: async () => state,
    openTab: async (req: { sessionId: string; url?: string }) => {
      calls.push({ name: "openTab", args: req });
      const created = {
        id: `btab_${state.tabs.length + 1}`,
        sessionId,
        url: req.url ?? "about:blank",
        title: req.url ?? "New Tab",
        loading: false,
        canGoBack: false,
        canGoForward: false,
        createdAt: Date.now(),
      };
      emitState({ ...state, tabs: [...state.tabs, created], activeTabId: created.id });
      return created;
    },
    switchTab: async (req: { sessionId: string; tabId: string }) => {
      calls.push({ name: "switchTab", args: req });
      emitState({ ...state, activeTabId: req.tabId });
      return state.tabs.find((t) => t.id === req.tabId) ?? null;
    },
    closeTab: async (req: { sessionId: string; tabId: string }) => {
      calls.push({ name: "closeTab", args: req });
      const remaining = state.tabs.filter((t) => t.id !== req.tabId);
      const nextActive = remaining[0]?.id ?? null;
      emitState({ ...state, tabs: remaining, activeTabId: nextActive });
      return { closed: true, activeTabId: nextActive };
    },
    navigate: async (req: unknown) => {
      calls.push({ name: "navigate", args: req });
      return state.tabs[0] ?? null;
    },
    setViewport: (req: { sessionId: string | null; bounds: BrowserViewportBounds }) => {
      viewportHistory.push(req);
    },
    stopControl: async (sid: string) => {
      calls.push({ name: "stopControl", args: sid });
      emitState({ ...state, control: { mode: "idle", activeTabId: state.activeTabId, updatedAt: Date.now() } });
      return { ok: true };
    },
    resolveHandoff: async (req: { sessionId: string; action: "resume" | "stop" }) => {
      calls.push({ name: "resolveHandoff", args: req });
      emitState({ ...state, control: { mode: "idle", activeTabId: state.activeTabId, updatedAt: Date.now() } });
      return { ok: true };
    },
    setAnnotateMode: async (req: { sessionId: string; enabled: boolean; tabId?: string }) => {
      calls.push({ name: "setAnnotateMode", args: req });
      emitState({
        ...state,
        control: {
          mode: req.enabled ? "annotate" : "idle",
          activeTabId: req.tabId ?? state.activeTabId,
          updatedAt: Date.now(),
        },
      });
      return state;
    },
    syncAnnotations: async (req: unknown) => {
      calls.push({ name: "syncAnnotations", args: req });
      return { ok: true };
    },
    focusAnnotation: async (req: unknown) => {
      calls.push({ name: "focusAnnotation", args: req });
      return { ok: true };
    },
    captureCleanViewport: async () => null,
    openDevTools: async (req: unknown) => {
      calls.push({ name: "openDevTools", args: req });
      return { ok: true };
    },
    clearData: async (scope: string) => {
      calls.push({ name: "clearData", args: scope });
      return { ok: true };
    },
    getHistory: async () => history.map((e) => ({ ...e })),
    removeHistoryEntry: async (url: string) => {
      calls.push({ name: "removeHistoryEntry", args: url });
      const before = history.length;
      const next = history.filter((e) => e.url !== url);
      emitHistory(next);
      return { removed: next.length < before, entries: next.map((e) => ({ ...e })) };
    },
    clearHistory: async () => {
      calls.push({ name: "clearHistory", args: null });
      const clearedCount = history.length;
      emitHistory([]);
      return { clearedCount, entries: [] };
    },
    autofillLogin: async (req: unknown) => {
      calls.push({ name: "autofillLogin", args: req });
      return { ok: true, detail: "filled login" };
    },
    onHistoryChanged: (fn: (entries: BrowserHistoryEntry[]) => void) => {
      historyListeners.add(fn);
      return () => historyListeners.delete(fn);
    },
    onState: (fn: (s: BrowserSessionState) => void) => {
      stateListeners.add(fn);
      return () => stateListeners.delete(fn);
    },
    onReveal: (fn: (e: { sessionId: string; tabId: string }) => void) => {
      revealListeners.add(fn);
      return () => revealListeners.delete(fn);
    },
    onAnnotationEvent: (fn: (e: BrowserAnnotationHostEvent) => void) => {
      annoListeners.add(fn);
      return () => annoListeners.delete(fn);
    },
  };

  return {
    api,
    calls,
    viewportHistory,
    emitState,
    emitHistory,
    emitReveal: (tabId: string) => {
      for (const fn of revealListeners) fn({ sessionId, tabId });
    },
    emitAnnotation: (ev: BrowserAnnotationHostEvent) => {
      for (const fn of annoListeners) fn(ev);
    },
  };
}

function makeSnapshotWithDemo(sessionId: string): SessionArtifactsSnapshot {
  return {
    sessionId,
    workspacePath: "/repo",
    sessionRunning: false,
    changes: [],
    changeTotals: { totalCount: 0, activeCount: 0, insertions: 0, deletions: 0 },
    codeFiles: [],
    markdownDocs: [],
    images: [],
    demos: [
      {
        id: "demo-1",
        path: "/repo/demos/preview.html",
        relativePath: "demos/preview.html",
        title: "Card Demo",
        params: [],
        hasResult: true,
        ok: true,
        settled: null,
        status: "pending",
      },
    ],
    references: [],
  };
}

describe("Third Pane Unified Browser Tab (Multi-Tab, Control Lock / Stop, Handoff, Real Webpage Annotations)", () => {
  test("renders multi-tab Web + Demo strip, locks toolbar with Stop during Agent control, handles Handoff, and supports single-tab real webpage annotations", async (ctx) => {
    const sessionId = "sess-browser-1";
    const mock = createMockBrowserBridge(sessionId);
    (window as unknown as { jellybot?: { browser?: unknown } }).jellybot = {
      browser: mock.api,
    };
    ctx.after(() => {
      delete (window as unknown as { jellybot?: unknown }).jellybot;
    });

    const shell = new AppShellView();
    const convRoot = document.createElement("div");
    shell.mainSlot.append(convRoot);
    document.body.append(shell.root);

    const annoStore = new DemoAnnotationStore();
    const controller = new ThirdPaneController(shell, convRoot, {
      sessionId,
      browserAvailable: true,
      loadChangeDiff: async () => null,
      onApplyCheckpoint: async () => {},
      loadTextFile: async () => ({ ok: false, message: "n/a" }),
      getDemoState: () => ({ values: {}, note: "" }),
      getDemoAnnotationStore: () => annoStore,
      onSubmitDemoParams: async () => {},
      onRevealFile: () => {},
      onSaveFile: () => {},
      onOpenUrl: () => {},
    });
    ctx.after(() => {
      controller.destroy();
      shell.root.remove();
    });

    await new Promise((r) => setTimeout(r, 15));
    controller.updateSnapshot(makeSnapshotWithDemo(sessionId));

    // Dock shows unified Browser icon with badge count = 2 web tabs + 1 demo = 3
    const dock = convRoot.querySelector<HTMLElement>(".tp-inline-dock")!;
    const browserDockBtn = dock.querySelector<HTMLButtonElement>('[data-tp-dock-id="browser"]')!;
    assert.equal(browserDockBtn.hidden, false);
    assert.equal(browserDockBtn.querySelector(".tp-dock-badge")!.textContent, "3");

    // Expand to Browser tab
    controller.expand("browser");
    const browserView = shell.thirdPaneSlot.querySelector<HTMLElement>('[data-tp-view="browser"]')!;
    assert.ok(browserView.classList.contains("is-active"));

    // Empty start card does not render a duplicate URL input form
    const startCard = browserView.querySelector<HTMLElement>(".tp-browser-start-card")!;
    assert.ok(startCard);
    assert.equal(startCard.querySelector("input"), null);
    assert.equal(startCard.querySelector("form"), null);

    // Unified strip displays 2 web tabs + 1 demo tab = 3 tabs
    const tabs = browserView.querySelectorAll<HTMLElement>(".tp-browser-tab");
    assert.equal(tabs.length, 3);
    assert.equal(tabs[0]!.textContent?.trim(), "Dashboard");
    assert.equal(tabs[1]!.textContent?.trim(), "Local App");
    assert.equal(tabs[2]!.textContent?.trim(), "Card Demo");

    // Switching to Demo hides native WebContentsView and mounts live DemoCardPanel
    tabs[2]!.click();
    assert.ok(browserView.querySelector(".content-card-demo"));
    const lastAfterDemo = mock.viewportHistory[mock.viewportHistory.length - 1];
    assert.equal(lastAfterDemo?.bounds.visible, false);

    // Switching back to Web tab 1 re-enables toolbar and frames native viewport with concentric radius
    tabs[0]!.click();
    const urlInput = browserView.querySelector<HTMLInputElement>(".tp-browser-url-input")!;
    assert.equal(urlInput.value, "https://example.com/dashboard");
    const lastAfterWeb = mock.viewportHistory[mock.viewportHistory.length - 1];
    assert.equal(lastAfterWeb?.bounds.borderRadius, 6);
    assert.ok(browserView.querySelector(".tp-browser-web-frame"));

    // Agent Control mode locks URL bar & keeps only the bottom overlay Stop button (no duplicate toolbar Stop)
    mock.emitState({
      sessionId,
      tabs: (await mock.api.getState()).tabs,
      activeTabId: "btab_1",
      control: {
        mode: "agent",
        activeTabId: "btab_1",
        statusText: "Clicking Submit…",
        updatedAt: Date.now(),
      },
    });
    assert.equal(urlInput.disabled, true);
    assert.equal(browserView.querySelector(".tp-browser-stop-btn"), null);
    assert.equal(lastAfterWeb?.bounds.lang, "en");
    mock.emitState({
      sessionId,
      tabs: (await mock.api.getState()).tabs,
      activeTabId: "btab_1",
      control: {
        mode: "idle",
        activeTabId: "btab_1",
        updatedAt: Date.now(),
      },
    });
    assert.equal(urlInput.disabled, false);

    // Handoff mode reveals banner with Continue & Stop
    mock.emitState({
      sessionId,
      tabs: (await mock.api.getState()).tabs,
      activeTabId: "btab_1",
      control: {
        mode: "handoff",
        activeTabId: "btab_1",
        handoffReason: "login",
        handoffMessage: "Please finish sign-in",
        updatedAt: Date.now(),
      },
    });
    const handoffBanner = browserView.querySelector<HTMLElement>(".tp-browser-handoff-banner")!;
    assert.equal(handoffBanner.hidden, false);
    assert.equal(handoffBanner.querySelector(".tp-browser-handoff-text")!.textContent, "Please finish sign-in");
    handoffBanner.querySelector<HTMLButtonElement>(".is-primary")!.click();
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(
      mock.calls.some(
        (c) =>
          c.name === "resolveHandoff" &&
          (c.args as { action: string }).action === "resume",
      ),
    );

    // Real webpage annotation: toggle Annotate -> receive picked event -> single-tab enforcement -> render Page annotations card
    const annoBtn = browserView.querySelector<HTMLButtonElement>(".tp-browser-action-btn")!;
    annoBtn.click();
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(mock.calls.some((c) => c.name === "setAnnotateMode"));

    mock.emitAnnotation({
      type: "picked",
      sessionId,
      tabId: "btab_1",
      comment: "Make header sticky",
      pick: {
        kind: "element",
        tabId: "btab_1",
        url: "https://example.com/dashboard",
        title: "Dashboard",
        rect: { x: 20, y: 40, w: 300, h: 48 },
        viewportRect: { x: 20, y: 40, w: 300, h: 48 },
        scrollTop: 0,
        viewportW: 900,
        viewportH: 700,
        selector: "header.top-nav",
        label: "header.top-nav",
        tag: "header",
        baseDataUrl: null,
      },
    });
    assert.equal(annoStore.getDraft().items.length, 1);
    assert.equal(annoStore.getDraft().demo?.kind, "web");
    assert.equal(browserView.querySelector(".tp-browser-anno-badge")!.textContent, "1");

    // Picking on a second tab enforces single-target draft (no cross-tab mixing)
    mock.emitAnnotation({
      type: "picked",
      sessionId,
      tabId: "btab_2",
      comment: "Fix button color",
      pick: {
        kind: "element",
        tabId: "btab_2",
        url: "http://localhost:3000",
        title: "Local App",
        rect: { x: 60, y: 120, w: 110, h: 36 },
        viewportRect: { x: 60, y: 120, w: 110, h: 36 },
        scrollTop: 0,
        viewportW: 900,
        viewportH: 700,
        selector: "button.cta",
        label: "button.cta",
        tag: "button",
        baseDataUrl: null,
      },
    });
    const draftAfterSwitch = annoStore.getDraft();
    assert.equal(draftAfterSwitch.items.length, 1);
    assert.equal(draftAfterSwitch.demo?.tabId, "btab_2");

    const submitted = annoStore.takeForSubmit()!;
    const materialized = await materializeDemoAnnotationSubmission({
      snapshot: submitted,
      userText: "Please update this button",
    });
    const parsed = parseDemoAnnotationMessage(materialized.text)!;
    assert.ok(parsed);
    assert.equal(parsed.payload.demo.kind, "web");
    const card = createDemoAnnotationCard(parsed);
    assert.match(card.textContent || "", /Page annotations · 1 item/);
    assert.match(card.textContent || "", /localhost:3000/);

    // Saved URL history: Start card lists recent URLs, URL bar shows inline suggestions with filtering + keyboard nav, and clearing history hides both
    const recentSection = browserView.querySelector<HTMLElement>(".tp-browser-start-recent")!;
    assert.equal(recentSection.hidden, false);
    assert.equal(recentSection.querySelectorAll(".tp-browser-start-recent-item").length, 3);

    tabs[0]!.click();
    urlInput.select = () => {};
    urlInput.blur = () => {
      urlInput.dispatchEvent(new window.Event("blur"));
    };
    urlInput.dispatchEvent(new window.Event("focus"));
    const historyPanel = browserView.querySelector<HTMLElement>(".tp-browser-history-panel")!;
    assert.equal(historyPanel.hidden, false);
    // Excludes active tab URL (https://example.com/dashboard) when freshly focused without typing
    assert.equal(historyPanel.querySelectorAll(".tp-browser-history-item").length, 2);

    // Escape dismisses inline history panel while keeping input focused
    const escapeEv = new window.Event("keydown", { cancelable: true }) as Event & { key: string };
    escapeEv.key = "Escape";
    urlInput.dispatchEvent(escapeEv);
    assert.equal(historyPanel.hidden, true);

    // Re-open with ArrowDown and remove an individual entry via inline remove button
    const reopenDown = new window.Event("keydown", { cancelable: true }) as Event & { key: string };
    reopenDown.key = "ArrowDown";
    urlInput.dispatchEvent(reopenDown);
    assert.equal(historyPanel.hidden, false);
    const removeInlineBtn = historyPanel.querySelector<HTMLButtonElement>(
      '.tp-browser-history-item[data-history-url="https://docs.example.com/start"] .tp-browser-history-remove',
    )!;
    assert.ok(removeInlineBtn);
    removeInlineBtn.click();
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(
      mock.calls.some(
        (c) => c.name === "removeHistoryEntry" && c.args === "https://docs.example.com/start",
      ),
    );
    assert.equal(historyPanel.querySelectorAll(".tp-browser-history-item").length, 1);

    // Typing filters suggestions and ArrowDown + Enter navigates to the highlighted entry
    urlInput.value = "git";
    urlInput.dispatchEvent(new window.Event("input"));
    const filteredItems = historyPanel.querySelectorAll<HTMLElement>(".tp-browser-history-item");
    assert.equal(filteredItems.length, 1);
    assert.equal(filteredItems[0]!.dataset.historyUrl, "https://github.com/org/repo");

    const arrowDown = new window.Event("keydown", { cancelable: true }) as Event & { key: string };
    arrowDown.key = "ArrowDown";
    urlInput.dispatchEvent(arrowDown);
    assert.ok(filteredItems[0]!.classList.contains("is-active"));

    const enterEv = new window.Event("keydown", { cancelable: true }) as Event & { key: string };
    enterEv.key = "Enter";
    urlInput.dispatchEvent(enterEv);
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(
      mock.calls.some(
        (c) =>
          c.name === "navigate" &&
          (c.args as { action: string; url?: string }).action === "goto" &&
          (c.args as { action: string; url?: string }).url === "https://github.com/org/repo",
      ),
    );
    assert.equal(historyPanel.hidden, true);

    // Clearing history updates both Start card and URL suggestions immediately
    urlInput.dispatchEvent(new window.Event("focus"));
    assert.equal(historyPanel.hidden, false);
    mock.emitHistory([]);
    assert.equal(recentSection.hidden, true);
    assert.equal(historyPanel.hidden, true);

    // Inline saved-login autofill bar appears on login forms with saved accounts and fills via main process
    const autofillBanner = browserView.querySelector<HTMLElement>(".tp-browser-autofill-banner")!;
    assert.equal(autofillBanner.hidden, true);
    mock.emitState({
      sessionId,
      tabs: (await mock.api.getState()).tabs.map((tItem) =>
        tItem.id === "btab_1"
          ? { ...tItem, hasLoginForm: true, savedAccounts: ["alice@example.com"] }
          : tItem,
      ),
      activeTabId: "btab_1",
      control: { mode: "idle", activeTabId: "btab_1", updatedAt: Date.now() },
    });
    assert.equal(autofillBanner.hidden, false);
    const fillChip = autofillBanner.querySelector<HTMLButtonElement>(
      'button[data-autofill-account="alice@example.com"]',
    )!;
    assert.ok(fillChip);
    fillChip.click();
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(
      mock.calls.some(
        (c) =>
          c.name === "autofillLogin" &&
          (c.args as { account: string; tabId?: string }).account === "alice@example.com" &&
          (c.args as { account: string; tabId?: string }).tabId === "btab_1",
      ),
    );
    assert.equal(autofillBanner.hidden, true);
  });

  test("switchSession hides old browser viewport, resets annotation subscription, ignores stale getState, and hydrates new session", async (ctx) => {
    const mockA = createMockBrowserBridge("sess-a");
    let resolveStateA: ((s: BrowserSessionState) => void) | null = null;
    const viewportCalls: Array<{ sessionId: string | null; visible: boolean }> = [];
    const stateB: BrowserSessionState = {
      sessionId: "sess-b",
      tabs: [
        {
          id: "btab_b1",
          sessionId: "sess-b",
          url: "https://example.org/b",
          title: "Session B Tab",
          loading: false,
          canGoBack: false,
          canGoForward: false,
          createdAt: 10,
        },
      ],
      activeTabId: "btab_b1",
      control: { mode: "idle", activeTabId: "btab_b1", updatedAt: 10 },
    };

    const prevJellybot = (window as unknown as { jellybot?: unknown }).jellybot;
    (window as unknown as { jellybot: unknown }).jellybot = {
      browser: {
        ...mockA.api,
        getState: (sid?: string) => {
          if (sid === "sess-b") return Promise.resolve(stateB);
          return new Promise<BrowserSessionState>((resolve) => {
            resolveStateA = resolve;
          });
        },
        setViewport: (args: { sessionId: string | null; bounds: BrowserViewportBounds }) => {
          viewportCalls.push({ sessionId: args.sessionId, visible: args.bounds.visible });
        },
      },
    };

    const shell = new AppShellView();
    const convA = document.createElement("div");
    convA.className = "conversation-screen";
    shell.mainSlot.append(convA);
    document.body.append(shell.root);

    const storeA = new DemoAnnotationStore();
    const storeB = new DemoAnnotationStore();
    const controller = new ThirdPaneController(shell, convA, {
      sessionId: "sess-a",
      browserAvailable: true,
      loadChangeDiff: async () => null,
      onApplyCheckpoint: async () => {},
      loadTextFile: async () => ({ ok: true, content: "" }),
      getDemoState: () => ({ values: {}, note: "" }),
      getDemoAnnotationStore: () => storeA,
      onSubmitDemoParams: async () => ({ enqueued: false }),
      onRevealFile: () => {},
      onSaveFile: () => {},
      onOpenUrl: () => {},
    });

    ctx.after(() => {
      controller.destroy();
      shell.root.remove();
      (window as unknown as { jellybot?: unknown }).jellybot = prevJellybot;
    });

    controller.expand("browser");
    assert.equal(controller.isExpanded(), true);

    const convB = document.createElement("div");
    convB.className = "conversation-screen";
    shell.mainSlot.replaceChildren(convB);
    controller.switchSession(convB, {
      sessionId: "sess-b",
      browserAvailable: true,
      loadChangeDiff: async () => null,
      onApplyCheckpoint: async () => {},
      loadTextFile: async () => ({ ok: true, content: "" }),
      getDemoState: () => ({ values: {}, note: "" }),
      getDemoAnnotationStore: () => storeB,
      onSubmitDemoParams: async () => ({ enqueued: false }),
      onRevealFile: () => {},
      onSaveFile: () => {},
      onOpenUrl: () => {},
    });

    assert.equal(controller.isExpanded(), true);
    assert.ok(
      viewportCalls.some((c) => c.sessionId === "sess-a" && c.visible === false),
      "switching session hides the previous session viewport",
    );

    // Late getState response from session A must not overwrite session B
    resolveStateA?.({
      sessionId: "sess-a",
      tabs: [
        {
          id: "btab_stale",
          sessionId: "sess-a",
          url: "https://stale.example",
          title: "Stale A",
          loading: false,
          canGoBack: false,
          canGoForward: false,
          createdAt: 1,
        },
      ],
      activeTabId: "btab_stale",
      control: { mode: "idle", activeTabId: "btab_stale", updatedAt: 1 },
    });
    await new Promise((r) => setTimeout(r, 20));

    const tabTitles = Array.from(
      shell.thirdPaneSlot.querySelectorAll(".tp-browser-tab-title"),
    ).map((el) => el.textContent);
    assert.deepEqual(tabTitles, ["Session B Tab"]);
    assert.equal(
      shell.thirdPaneSlot.querySelector<HTMLInputElement>(".tp-browser-url-input")?.value,
      "https://example.org/b",
    );
  });
});
