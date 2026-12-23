import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  buildCleanChromeClientHints,
  buildCleanChromeUserAgent,
  formatBrowserTabLabel,
  isAllowedBrowserNavigationUrl,
  normalizeBrowserInputUrl,
  shouldAllowBrowserPopupWindow,
  type BrowserSessionState,
  type BrowserTabSummary,
} from "../../shared/browser.js";
import { formatCompactBrowserSnapshot } from "../browser/snapshotFormat.js";
import {
  BROWSER_SNAPSHOT_PART_ID,
  type BrowserBatchResult,
  type BrowserEvalResult,
  type BrowserPageSnapshot,
} from "../browser/types.js";
import type { BrowserToolPort } from "../browser/port.js";
import {
  browserBatchHandler,
  browserEvalHandler,
  browserNavigateHandler,
  browserSnapshotHandler,
  browserTabsHandler,
  browserUseTools,
} from "./browserUse.js";
import { TOOL_CATEGORY_BY_NAME } from "../catalog.js";
import { ToolReturnCode } from "../../session/returnCodes.js";
import { messagesToOpenAi } from "../../agent/contextCompaction/messagesToOpenAi.js";
import { buildEnvironmentContextPrompt } from "../../agent/environmentContext.js";
import {
  parseFrontmatter,
  readKnowledgeFrontmatter,
} from "../../knowledge/parseDoc.js";
import {
  buildDemoAnnotationMessage,
  parseDemoAnnotationMessage,
} from "../../session/demoAnnotations.js";
import type { ToolExecuteContext } from "../types.js";

function makeSnapshot(overrides: Partial<BrowserPageSnapshot> = {}): BrowserPageSnapshot {
  return {
    tabId: "btab_1",
    tableId: "br_1",
    url: "https://example.com/app",
    title: "Example App",
    viewport: { width: 960, height: 720 },
    scroll: { x: 0, y: 120, maxY: 1600 },
    elements: [
      {
        id: 1,
        role: "textbox",
        name: "Search",
        tag: "input",
        center: { x: 240, y: 48 },
        frame: { x: 140, y: 32, width: 200, height: 32 },
        placeholder: "Filter…",
        focused: true,
      },
      {
        id: 2,
        role: "button",
        name: "Submit",
        tag: "button",
        center: { x: 400, y: 48 },
        frame: { x: 360, y: 32, width: 80, height: 32 },
      },
      {
        id: 3,
        role: "textbox",
        name: "Password",
        tag: "input",
        center: { x: 240, y: 120 },
        frame: { x: 140, y: 104, width: 200, height: 32 },
        protected: true,
        passwordPresent: true,
      },
    ],
    totalFound: 3,
    truncated: false,
    textDigest: "## Dashboard\nWelcome back",
    durationMs: 18,
    ...overrides,
  };
}

function makeFakePort(options?: {
  stoppedByUser?: boolean;
  tabs?: BrowserTabSummary[];
}): { port: BrowserToolPort; calls: Array<{ method: string; args: unknown }> } {
  const calls: Array<{ method: string; args: unknown }> = [];
  const tab: BrowserTabSummary = options?.tabs?.[0] ?? {
    id: "btab_1",
    sessionId: "sess-1",
    url: "https://example.com/app",
    title: "Example App",
    loading: false,
    canGoBack: false,
    canGoForward: false,
    createdAt: 1,
  };
  const state: BrowserSessionState = {
    sessionId: "sess-1",
    tabs: options?.tabs ?? [tab],
    activeTabId: tab.id,
    control: { mode: "idle", activeTabId: tab.id, updatedAt: 1 },
  };
  const port: BrowserToolPort = {
    listTabs: (sessionId) => {
      calls.push({ method: "listTabs", args: { sessionId } });
      return state;
    },
    openTab: async (sessionId, input) => {
      calls.push({ method: "openTab", args: { sessionId, input } });
      return { ...tab, id: "btab_new", url: input.url ?? "about:blank" };
    },
    switchTab: async (sessionId, tabId) => {
      calls.push({ method: "switchTab", args: { sessionId, tabId } });
      return { ...tab, id: tabId };
    },
    closeTab: async (sessionId, tabId) => {
      calls.push({ method: "closeTab", args: { sessionId, tabId } });
      return { closed: true, activeTabId: null };
    },
    navigate: async (sessionId, input) => {
      calls.push({ method: "navigate", args: { sessionId, input } });
      return {
        tab,
        snapshot: makeSnapshot({ url: input.url ?? tab.url }),
        ...(options?.stoppedByUser ? { stoppedByUser: true } : {}),
      };
    },
    snapshot: async (sessionId, input) => {
      calls.push({ method: "snapshot", args: { sessionId, input } });
      return makeSnapshot();
    },
    runBatch: async (sessionId, input) => {
      calls.push({ method: "runBatch", args: { sessionId, input } });
      const res: BrowserBatchResult = {
        tabId: tab.id,
        url: tab.url,
        title: tab.title,
        completed: [{ index: 0, action: input.steps[0]!.action, ok: true }],
        skipped: options?.stoppedByUser ? Math.max(0, input.steps.length - 1) : 0,
        stoppedReason: options?.stoppedByUser ? "stopped_by_user" : "completed",
        snapshot: makeSnapshot({ tableId: "br_2" }),
      };
      return res;
    },
    evalScript: async (sessionId, input) => {
      calls.push({ method: "evalScript", args: { sessionId, input } });
      const res: BrowserEvalResult = {
        tabId: tab.id,
        url: tab.url,
        value: { rows: 42 },
      };
      return res;
    },
    releaseControlForSession: (sessionId) => {
      calls.push({ method: "releaseControlForSession", args: { sessionId } });
    },
    formatSessionContextNote: () =>
      '- Built-in Browser (1 open tab): active btab_1 "Example App" https://example.com/app.',
  };
  return { port, calls };
}

function makeCtx(browser?: BrowserToolPort): ToolExecuteContext {
  return {
    workspacePath: "/repo",
    sessionId: "sess-1",
    fullPermissionsEnabled: false,
    ...(browser ? { browser } : {}),
  };
}

describe("Shared browser URL normalization and security guards", () => {
  it("allows http, https, localhost, bare domains, and search queries while rejecting unsafe schemes", () => {
    assert.equal(isAllowedBrowserNavigationUrl("https://github.com/org/repo"), true);
    assert.equal(isAllowedBrowserNavigationUrl("http://localhost:3000/test"), true);
    assert.equal(isAllowedBrowserNavigationUrl("about:blank"), true);
    assert.equal(isAllowedBrowserNavigationUrl("file:///etc/passwd"), false);
    assert.equal(isAllowedBrowserNavigationUrl("javascript:alert(1)"), false);
    assert.equal(isAllowedBrowserNavigationUrl("jellybot-file://local?path=/a"), false);
    assert.equal(isAllowedBrowserNavigationUrl("chrome://settings"), false);

    assert.equal(normalizeBrowserInputUrl("localhost:5173/demo"), "http://localhost:5173/demo");
    assert.equal(normalizeBrowserInputUrl("127.0.0.1:8080"), "http://127.0.0.1:8080/");
    assert.equal(normalizeBrowserInputUrl("example.com/docs"), "https://example.com/docs");
    assert.equal(normalizeBrowserInputUrl("electron webcontentsview"), "https://www.google.com/search?q=electron%20webcontentsview");
    assert.equal(normalizeBrowserInputUrl("file:///tmp/secret.txt"), null);
    assert.equal(normalizeBrowserInputUrl("javascript:void(0)"), null);
    assert.equal(formatBrowserTabLabel("", "https://example.com/path"), "example.com");
  });

  it("strips Electron/app tokens from Chrome User-Agent & Client Hints and preserves OAuth popups", () => {
    const rawMacUa =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) JellyBot/1.7.9 Chrome/146.0.7680.10 Electron/43.1.1 Safari/537.36";
    const cleanUa = buildCleanChromeUserAgent(rawMacUa, "146.0.7680.10");
    assert.equal(
      cleanUa,
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.7680.10 Safari/537.36",
    );
    assert.equal(cleanUa.includes("Electron"), false);
    assert.equal(cleanUa.includes("JellyBot"), false);

    const hints = buildCleanChromeClientHints("146.0.7680.10");
    assert.match(hints.secChUa, /"Google Chrome";v="146"/);
    assert.match(hints.secChUaFullVersionList, /"Google Chrome";v="146\.0\.7680\.10"/);

    // Firebase / Google OAuth popup flows must be allowed as native popups (preserving window.opener)
    assert.equal(shouldAllowBrowserPopupWindow({ url: "", disposition: "new-window" }), true);
    assert.equal(shouldAllowBrowserPopupWindow({ url: "about:blank", disposition: "foreground-tab" }), true);
    assert.equal(
      shouldAllowBrowserPopupWindow({
        url: "https://larryagentnet.firebaseapp.com/__/auth/handler?apiKey=test",
        disposition: "foreground-tab",
      }),
      true,
    );
    assert.equal(
      shouldAllowBrowserPopupWindow({
        url: "https://accounts.google.com/o/oauth2/v2/auth",
        disposition: "foreground-tab",
      }),
      true,
    );
    assert.equal(
      shouldAllowBrowserPopupWindow({
        url: "https://larryagent.net/admin/login",
        features: "width=500,height=650",
      }),
      true,
    );
    assert.equal(
      shouldAllowBrowserPopupWindow({
        url: "https://custom-sso.example.com/auth",
        frameName: "oauthPopup",
        disposition: "foreground-tab",
      }),
      true,
    );

    // Regular _blank links stay inside Larry's Browser sub-tabs
    assert.equal(
      shouldAllowBrowserPopupWindow({
        url: "https://github.com/org/repo/issues/1",
        disposition: "foreground-tab",
        frameName: "_blank",
        features: "",
      }),
      false,
    );

    // Unsafe schemes are never allowed as popups
    assert.equal(
      shouldAllowBrowserPopupWindow({
        url: "javascript:alert(1)",
        disposition: "new-window",
      }),
      false,
    );
    assert.equal(
      shouldAllowBrowserPopupWindow({
        url: "file:///etc/passwd",
        disposition: "new-window",
      }),
      false,
    );
  });
});

describe("Compact CDP browser snapshot formatting & folding", () => {
  it("formats compact #N element table with password protection, saved_logins hint, and visible page text", () => {
    const formatted = formatCompactBrowserSnapshot(
      makeSnapshot({ savedAccounts: ["alice@example.com"] }),
    );
    assert.match(formatted, /\[Built-in Browser Snapshot \| tab=btab_1 \| table=br_1/);
    assert.match(formatted, /\[Saved logins for this origin: "alice@example\.com"/);
    assert.match(formatted, /#1 textbox "Search" @\(240,48\) \[focused\]/);
    assert.match(formatted, /#2 button "Submit" @\(400,48\)/);
    assert.match(formatted, /#3 textbox "Password" @\(240,120\) \[password, filled\]/);
    assert.match(formatted, /\[Visible Page Text\]\n## Dashboard\nWelcome back/);
  });

  it("folds older BROWSER_SNAPSHOT_PART_ID tables in messagesToOpenAi while keeping latest live", () => {
    const snap1 = formatCompactBrowserSnapshot(makeSnapshot({ tableId: "br_1" }));
    const snap2 = formatCompactBrowserSnapshot(makeSnapshot({ tableId: "br_2" }));
    const wire = messagesToOpenAi([
      {
        id: "m1",
        role: "user",
        createdAt: 1,
        parts: [{ type: "text", text: "Check the page" }],
      },
      {
        id: "m2",
        role: "assistant",
        createdAt: 2,
        parts: [
          {
            type: "tool_call",
            id: "tc1",
            name: "browser_snapshot",
            arguments: {},
            argumentsRaw: "{}",
            status: "done",
          },
        ],
      },
      {
        id: "m3",
        role: "tool",
        toolCallId: "tc1",
        createdAt: 3,
        parts: [
          {
            type: "tool_result",
            toolCallId: "tc1",
            returnCode: 0,
            content: [
              { type: "text", text: '{"table_id":"br_1"}' },
              { type: "text", id: BROWSER_SNAPSHOT_PART_ID, text: snap1 },
            ],
          },
        ],
      },
      {
        id: "m4",
        role: "assistant",
        createdAt: 4,
        parts: [
          {
            type: "tool_call",
            id: "tc2",
            name: "browser_snapshot",
            arguments: {},
            argumentsRaw: "{}",
            status: "done",
          },
        ],
      },
      {
        id: "m5",
        role: "tool",
        toolCallId: "tc2",
        createdAt: 5,
        parts: [
          {
            type: "tool_result",
            toolCallId: "tc2",
            returnCode: 0,
            content: [
              { type: "text", text: '{"table_id":"br_2"}' },
              { type: "text", id: BROWSER_SNAPSHOT_PART_ID, text: snap2 },
            ],
          },
        ],
      },
    ]);

    const toolMsgs = wire.filter((m) => m.role === "tool");
    assert.equal(toolMsgs.length, 2);
    assert.match(String(toolMsgs[0]!.content), /omitted from wire context/);
    assert.match(String(toolMsgs[1]!.content), /table=br_2/);
  });
});

describe("Browser Use tools and registration", () => {
  it("executes browser_tabs, browser_navigate, browser_snapshot, browser_batch (including stopped_by_user), and browser_eval", async () => {
    const { port, calls } = makeFakePort();
    const ctx = makeCtx(port);

    const listRes = await browserTabsHandler({ action: "list" }, ctx);
    assert.equal(listRes.returnCode, ToolReturnCode.Success);

    const openRes = await browserTabsHandler({ action: "open", url: "https://example.com" }, ctx);
    assert.equal(openRes.returnCode, ToolReturnCode.Success);

    const navRes = await browserNavigateHandler({ url: "https://example.com/docs" }, ctx);
    assert.equal(navRes.returnCode, ToolReturnCode.Success);
    assert.equal(
      navRes.content.some((p) => p.type === "text" && p.id === BROWSER_SNAPSHOT_PART_ID),
      true,
    );

    const snapRes = await browserSnapshotHandler({}, ctx);
    assert.equal(snapRes.returnCode, ToolReturnCode.Success);
    assert.equal(
      snapRes.content.some((p) => p.type === "text" && p.id === BROWSER_SNAPSHOT_PART_ID),
      true,
    );

    const batchRes = await browserBatchHandler(
      {
        steps: [
          { action: "type", ref: { table_id: "br_1", id: 1 }, text: "hello", clear: true, submit: true },
          { action: "fill_login", account: "alice@example.com", submit: true },
          { action: "wait_for", until: "text", text: "Results", timeout_s: 3 },
          { action: "handoff", reason: "login", message: "Please sign in" },
        ],
      },
      ctx,
    );
    assert.equal(batchRes.returnCode, ToolReturnCode.Success);
    assert.equal(batchRes.receipt?.kind, "browser_batch");
    const batchCall = calls.find((c) => c.method === "runBatch");
    const batchSteps = (batchCall?.args as { input: { steps: Array<{ action: string; account?: string; submit?: boolean }> } }).input.steps;
    assert.equal(batchSteps[1]?.action, "fill_login");
    assert.equal(batchSteps[1]?.account, "alice@example.com");
    assert.equal(batchSteps[1]?.submit, true);

    const evalRes = await browserEvalHandler({ expression: "document.title" }, ctx);
    assert.equal(evalRes.returnCode, ToolReturnCode.Success);
    assert.ok(calls.some((c) => c.method === "evalScript"));

    // User clicking Stop surfaces stopped_by_user: true cleanly
    const stoppedFake = makeFakePort({ stoppedByUser: true });
    const stoppedRes = await browserBatchHandler(
      { steps: [{ action: "click", ref: { table_id: "br_1", id: 2 } }] },
      makeCtx(stoppedFake.port),
    );
    assert.equal(stoppedRes.returnCode, ToolReturnCode.Success);
    const summaryText = stoppedRes.content[0]?.type === "text" ? stoppedRes.content[0].text : "";
    assert.equal(JSON.parse(summaryText).stopped_by_user, true);
  });

  it("wires all 5 browser_* tools into every registry, metadata catalog, and knowledge guide", () => {
    const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
    assert.equal(browserUseTools.length, 5);
    for (const { definition } of browserUseTools) {
      const name = definition.name;
      assert.equal(TOOL_CATEGORY_BY_NAME[name as keyof typeof TOOL_CATEGORY_BY_NAME], "computer-use");
      assert.match(read("../types.ts"), new RegExp(`\\| "${name}"`));
      assert.match(read("../displayMeta.ts"), new RegExp(`${name}: \\{`));
      assert.match(read("../executionSummaries.ts"), new RegExp(`${name}:`));
      assert.match(read("../uiDescriptions.ts"), new RegExp(`${name}:`));
      assert.match(read("../../shared/icons/toolIconCatalog.ts"), new RegExp(`"${name}": \\{`));
    }

    const kbRaw = read("../../../resources/knowledge/computer-use/browser-use.md");
    const parsedKb = readKnowledgeFrontmatter(parseFrontmatter(kbRaw).fields);
    assert.equal(parsedKb.category, "computer-use");
    assert.deepEqual(parsedKb.guideFor, [
      "browser_tabs",
      "browser_navigate",
      "browser_snapshot",
      "browser_batch",
      "browser_eval",
    ]);
  });

  it("injects built-in browser state into environmentContext and round-trips web Page annotations", () => {
    const prompt = buildEnvironmentContextPrompt({
      flags: { workspace: false, repository: false, timezone: false, locale: false, location: false },
      workspace: { id: "w1", name: "Repo", path: "/repo" },
      locale: { preferredLanguages: ["en"], systemLocale: "en-US", appLocale: "en" },
      browserNote: '- Built-in Browser (1 open tab): active btab_1 "GitHub" https://github.com',
    });
    assert.ok(prompt && prompt.includes("Built-in Browser"));

    const msg = buildDemoAnnotationMessage({
      userText: "Fix spacing on #1",
      toolCallId: "web:btab_1",
      kind: "web",
      tabId: "btab_1",
      url: "https://example.com/dashboard",
      title: "Dashboard",
      path: "https://example.com/dashboard",
      screenshots: [{ index: 1, viewport: "900x700", scrollTop: 0, attachment: "demo-annotations-1.png" }],
      annotations: [
        {
          number: 1,
          kind: "element",
          screenshotIndex: 1,
          selector: "button.primary",
          label: "button.primary",
          rect: { x: 100, y: 200, w: 90, h: 32 },
          comment: "Align left",
        },
      ],
    });
    assert.match(msg, /Page annotations \[web:btab_1\]:/);
    const decoded = parseDemoAnnotationMessage(msg);
    assert.ok(decoded);
    assert.equal(decoded!.payload.demo.kind, "web");
    assert.equal(decoded!.payload.demo.tabId, "btab_1");
    assert.equal(decoded!.payload.demo.url, "https://example.com/dashboard");
    assert.equal(decoded!.userText, "Fix spacing on #1");
  });
});
