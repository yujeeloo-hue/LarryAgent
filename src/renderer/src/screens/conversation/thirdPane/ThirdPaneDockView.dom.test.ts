import assert from "node:assert/strict";
import Module from "node:module";
import { before, describe, test } from "node:test";
import { parseHTML } from "linkedom";
import type { BrowserSessionState } from "../../../../../shared/browser.js";
import type { SessionPlan } from "../../../../../session/types.js";
import type { SessionArtifactsSnapshot } from "./collectSessionArtifacts.js";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
const { document, window } = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document,
  window,
  HTMLElement: window.HTMLElement,
  Element: window.Element,
  Node: window.Node,
  Event: window.Event,
});

let ThirdPaneDockView: typeof import("./ThirdPaneDockView.js").ThirdPaneDockView;

before(async () => {
  ({ ThirdPaneDockView } = await import("./ThirdPaneDockView.js"));
});

function makeSnapshot(): SessionArtifactsSnapshot {
  return {
    sessionId: "sess-1",
    workspacePath: "/repo",
    sessionRunning: false,
    changes: [],
    changeTotals: { totalCount: 0, activeCount: 0, insertions: 0, deletions: 0 },
    codeFiles: [],
    markdownDocs: [],
    images: [],
    demos: [],
    references: [
      {
        id: "ref::https://example.com/spec",
        url: "https://example.com/spec",
        title: "Spec Document",
        domain: "example.com",
      },
    ],
  };
}

function rect(top: number, height: number, left = 700, width = 44): DOMRect {
  return {
    top,
    bottom: top + height,
    height,
    left,
    right: left + width,
    width,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function dispatchPointerMove(target: EventTarget, clientX: number, clientY: number): void {
  const ev = new window.Event("pointermove", { bubbles: true, cancelable: true }) as unknown as {
    clientX: number;
    clientY: number;
  };
  ev.clientX = clientX;
  ev.clientY = clientY;
  target.dispatchEvent(ev as unknown as Event);
}

function dispatchPointerEnter(target: EventTarget, clientY: number): void {
  const ev = new window.Event("pointerenter") as unknown as { clientY: number };
  ev.clientY = clientY;
  target.dispatchEvent(ev as unknown as Event);
}

function dispatchPointerLeave(
  target: EventTarget,
  clientX: number,
  clientY: number,
): void {
  const ev = new window.Event("pointerleave") as unknown as {
    clientX: number;
    clientY: number;
  };
  ev.clientX = clientX;
  ev.clientY = clientY;
  target.dispatchEvent(ev as unknown as Event);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makePlan(): SessionPlan {
  return {
    id: "plan-1", createToolCallId: "create-1", title: "Search improvements",
    status: "active", createdAt: 1, updatedAt: 2, summary: "Not part of the peek",
    steps: [
      { id: "a", title: "Read index", status: "completed" },
      { id: "b", title: "Match titles", status: "in_progress" },
      { id: "c", title: "Highlight results", status: "pending" },
      { id: "d", title: "Handle empty results", status: "pending" },
      { id: "e", title: "Run tests", status: "pending" },
      { id: "f", title: "Review changes", status: "pending" },
    ],
  };
}

describe("Current task in the conversation dock", () => {
  test("a plan alone reveals the full list and updates in place without an artifact refresh", (ctx) => {
    const host = document.createElement("div");
    host.getBoundingClientRect = () => rect(0, 700, 0, 800);
    document.body.append(host);
    const view = new ThirdPaneDockView(host, () => assert.fail("task has no expanded tab"));
    ctx.after(() => { view.destroy(); host.remove(); });
    const dock = view.dock;
    const task = dock.querySelector<HTMLButtonElement>('[data-tp-dock-id="task"]')!;
    const peek = dock.querySelector<HTMLElement>(".tp-dock-peek")!;
    const empty = { ...makeSnapshot(), references: [] };
    view.setSnapshot(empty);
    assert.equal(dock.hidden, true);
    const plan = makePlan();
    view.setPlan(plan);
    assert.equal(dock.hidden, false);
    assert.equal(task.hidden, false);
    assert.equal(task.querySelector(".tp-dock-badge"), null);
    assert.equal(dock.querySelector<HTMLElement>('[data-tp-dock-id="overview"]')!.hidden, true);
    assert.equal(dock.querySelector<HTMLElement>(".tp-dock-sep")!.hidden, true);
    assert.equal(dock.classList.contains("is-revealed"), false);
    dispatchPointerMove(host, 790, 300);
    dispatchPointerEnter(task, 300);
    assert.ok(peek.matches(".is-task.is-on"));
    assert.equal(peek.querySelector(".content-card-plan-title")!.textContent, plan.title);
    assert.deepEqual(
      Array.from(peek.querySelectorAll(".content-card-plan-step-title"), (el) => el.textContent),
      plan.steps.map(s => s.title),
    );
    assert.equal(peek.querySelector(".content-card-plan-meta, time, .content-card-plan-summary, [title]"), null);
    assert.equal(peek.querySelectorAll(".is-completed .check-badge").length, 1);
    assert.equal(peek.querySelectorAll(".is-pending").length, 4);
    const spinner = peek.querySelector(".is-in_progress .content-card-plan-step-spinner");
    assert.ok(spinner);
    task.click();
    view.setPlan({ ...plan, updatedAt: 3 });
    assert.equal(peek.querySelector(".content-card-plan-step-spinner"), spinner);
    plan.steps[1]!.status = "completed";
    plan.steps[2]!.status = "in_progress";
    plan.steps[2]!.title = "Highlight all matches";
    view.setPlan(plan);
    assert.equal(peek.querySelector(".is-in_progress")!.textContent, "Highlight all matches");
    assert.equal(peek.querySelectorAll(".is-completed").length, 2);
    view.setPlan({ ...plan, status: "completed" });
    assert.equal(task.hidden, true);
    assert.equal(peek.classList.contains("is-on"), false);
    assert.equal(peek.childElementCount, 0);
    assert.equal(dock.hidden, true);
    assert.equal(dock.classList.contains("is-revealed"), false);
  });

  test("pending plans, other peeks, keyboard access, theme changes and cancellation", (ctx) => {
    const host = document.createElement("div");
    host.getBoundingClientRect = () => rect(0, 700, 0, 800);
    document.body.append(host);
    const view = new ThirdPaneDockView(host, () => {});
    ctx.after(() => { view.destroy(); host.remove(); });
    view.setSnapshot(makeSnapshot());
    const dock = view.dock;
    const task = dock.querySelector<HTMLButtonElement>('[data-tp-dock-id="task"]')!;
    const peek = dock.querySelector<HTMLElement>(".tp-dock-peek")!;
    assert.equal(task.hidden, true);
    assert.equal(task.previousElementSibling?.getAttribute("data-tp-dock-id"), "overview");
    assert.ok(task.nextElementSibling?.matches(".tp-dock-sep"));
    const plan = makePlan();
    plan.steps.forEach(s => { s.status = "pending"; });
    view.setPlan(plan);
    task.dispatchEvent(new window.Event("focus"));
    assert.equal(peek.querySelectorAll(".is-pending").length, 6);
    const glass = task.querySelector<HTMLImageElement>(".tp-glass-artwork")!;
    view.syncTheme("dark");
    const darkSrc = glass.src;
    view.syncTheme("light");
    assert.notEqual(glass.src, darkSrc);
    assert.match(task.querySelector<HTMLImageElement>(".tp-color-artwork")!.src, /^data:image\/svg/);
    const escape = Object.assign(new window.Event("keydown"), { key: "Escape" });
    window.dispatchEvent(escape);
    assert.equal(peek.classList.contains("is-on"), false);
    dispatchPointerEnter(task, 230);
    dispatchPointerEnter(dock.querySelector('[data-tp-dock-id="references"]')!, 310);
    assert.ok(!peek.classList.contains("is-task"));
    assert.match(peek.textContent!, /Spec Document/);
    view.setPlan({ ...plan, status: "cancelled" });
    assert.equal(task.hidden, true);
    assert.equal(dock.hidden, false);
    assert.ok(peek.classList.contains("is-on"));
    view.setPlan(plan);
    dispatchPointerEnter(task, 230);
    assert.equal(peek.querySelectorAll(".content-card-plan-step").length, 6);
    plan.steps.forEach(s => { s.status = "completed"; });
    view.setPlan(plan);
    assert.equal(task.hidden, true);
    assert.ok(!peek.classList.contains("is-on"));
    view.setPlan(makePlan());
    view.setPlan(null);
    assert.equal(task.hidden, true);
    assert.equal(task.hasAttribute("aria-description"), false);
  });
});

describe("ThirdPaneDockView peek vertical placement", () => {
  test("hover positions the summary peek from the pointer Y and clamps it inside the host", () => {
    const host = document.createElement("div");
    host.getBoundingClientRect = () => rect(0, 700, 0, 800);
    document.body.append(host);

    const dockView = new ThirdPaneDockView(host, () => {});
    dockView.setSnapshot(makeSnapshot());

    const dock = host.querySelector<HTMLElement>(".tp-inline-dock")!;
    dock.getBoundingClientRect = () => rect(200, 260);
    const peek = dock.querySelector<HTMLElement>(".tp-dock-peek")!;
    Object.defineProperty(peek, "offsetHeight", { get: () => 120, configurable: true });

    const button = dock.querySelector<HTMLButtonElement>('[data-tp-dock-id="references"]')!;
    Object.defineProperty(button, "offsetTop", { value: 180, configurable: true });

    // Reveal the dock from the right edge above the composer; dock stays fixed vertically.
    dispatchPointerMove(host, 780, 300);
    assert.equal(dock.classList.contains("is-revealed"), true);
    assert.equal(dock.style.top, "");
    assert.equal(dock.style.bottom, "");

    // Pointer at y=300 -> card centred at 300: viewport top 240 -> dock-local 40.
    dispatchPointerEnter(button, 300);
    assert.equal(peek.classList.contains("is-on"), true);
    assert.equal(peek.style.top, "40px");

    // Pointer moves lower -> the peek follows the pointer down.
    dispatchPointerEnter(button, 420);
    assert.equal(peek.style.top, "160px");

    // Pointer near the host bottom -> clamped so the card bottom stays inside.
    dispatchPointerEnter(button, 660);
    assert.equal(peek.style.top, "372px");

    // Keyboard focus (no pointer) keeps the button-anchored placement.
    button.dispatchEvent(new window.Event("focus"));
    assert.equal(peek.style.top, "176px");

    dockView.destroy();
    host.remove();
  });

  test("changes quick-peek marks insertions as add and deletions as del", () => {
    const host = document.createElement("div");
    host.getBoundingClientRect = () => rect(0, 700, 0, 800);
    document.body.append(host);

    const dockView = new ThirdPaneDockView(host, () => {});
    const file = {
      pathKey: "/repo/src/index.ts",
      displayPath: "/repo/src/index.ts",
      relativePath: "src/index.ts",
      name: "index.ts",
      action: "edited" as const,
      status: "active" as const,
      insertions: 7,
      deletions: 2,
      binary: false,
      canReapply: true,
      existsOnDisk: true,
    };
    dockView.setSnapshot({
      ...makeSnapshot(),
      changes: [
        {
          id: "u-1::/repo/src/index.ts",
          checkpoint: {
            id: "cp-1",
            sessionId: "sess-1",
            turnAnchorMessageId: "u-1",
            ranShell: false,
            createdAt: 1000,
            updatedAt: 2000,
            files: [file],
          },
          file,
          path: "/repo/src/index.ts",
          relativePath: "src/index.ts",
          dir: "src/",
          name: "index.ts",
          action: "edited",
          status: "active",
          insertions: 7,
          deletions: 2,
          binary: false,
        },
      ],
      changeTotals: { totalCount: 1, activeCount: 1, insertions: 7, deletions: 2 },
      references: [],
    });

    const dock = host.querySelector<HTMLElement>(".tp-inline-dock")!;
    dispatchPointerMove(host, 780, 300);
    const button = dock.querySelector<HTMLButtonElement>('[data-tp-dock-id="changes"]')!;
    button.dispatchEvent(new window.Event("focus"));

    const peek = dock.querySelector<HTMLElement>(".tp-dock-peek")!;
    const headDelta = peek.querySelector<HTMLElement>(".tp-dock-peek-head .tp-dock-peek-delta")!;
    assert.equal(headDelta.querySelector(".is-add")!.textContent, "+7");
    assert.equal(headDelta.querySelector(".is-del")!.textContent, "−2");
    const rowDelta = peek.querySelector<HTMLElement>(".tp-dock-peek-row .tp-dock-peek-delta")!;
    assert.equal(rowDelta.querySelector(".is-add")!.textContent, "+7");
    assert.equal(rowDelta.querySelector(".is-del")!.textContent, "−2");

    dockView.destroy();
    host.remove();
  });

  test("keeps the dock fixed at CSS default vertical position on both pointer and keyboard reveals", () => {
    const host = document.createElement("div");
    host.getBoundingClientRect = () => rect(0, 700, 0, 800);
    document.body.append(host);

    const dockView = new ThirdPaneDockView(host, () => {});
    dockView.setSnapshot(makeSnapshot());
    const dock = host.querySelector<HTMLElement>(".tp-inline-dock")!;
    dock.getBoundingClientRect = () => rect(0, 260);

    dispatchPointerMove(host, 780, 560);
    assert.equal(dock.classList.contains("is-revealed"), true);
    assert.equal(dock.style.top, "");
    assert.equal(dock.style.bottom, "");

    dockView.setVisible(false);
    assert.equal(dock.style.top, "");
    assert.equal(dock.style.bottom, "");
    dockView.setVisible(true);
    dock.dispatchEvent(new window.Event("focusin", { bubbles: true }));
    assert.equal(dock.classList.contains("is-revealed"), true);
    assert.equal(dock.style.top, "");
    assert.equal(dock.style.bottom, "");

    dockView.destroy();
    host.remove();
  });

  test("extends the hover zone across the right boundary to the window edge", async () => {
    const host = document.createElement("div");
    host.getBoundingClientRect = () => rect(0, 700, 0, 800);
    document.body.append(host);

    const previousInnerWidth = (window as unknown as { innerWidth?: number }).innerWidth;
    Object.defineProperty(window, "innerWidth", {
      value: 900,
      configurable: true,
      writable: true,
    });

    const dockView = new ThirdPaneDockView(host, () => {});
    try {
      dockView.setSnapshot(makeSnapshot());
      const dock = host.querySelector<HTMLElement>(".tp-inline-dock")!;
      dock.getBoundingClientRect = () => rect(200, 260);
      const peek = dock.querySelector<HTMLElement>(".tp-dock-peek")!;
      Object.defineProperty(peek, "offsetHeight", { get: () => 120, configurable: true });
      const button = dock.querySelector<HTMLButtonElement>('[data-tp-dock-id="references"]')!;
      Object.defineProperty(button, "offsetTop", { value: 180, configurable: true });

      // Reveal and hover a button inside the host.
      dispatchPointerMove(host, 780, 300);
      dispatchPointerEnter(button, 300);
      assert.equal(dock.classList.contains("is-revealed"), true);
      assert.equal(peek.classList.contains("is-on"), true);

      // Leaving the dock to the right (past its right edge) keeps the peek.
      dispatchPointerLeave(dock, 760, 300);
      assert.equal(peek.classList.contains("is-on"), true);

      // Crossing the host's right boundary into the window margin (850 <= 900)
      // keeps both the dock and the peek alive.
      dispatchPointerMove(window, 850, 300);
      dispatchPointerLeave(host, 810, 300);
      await sleep(220);
      assert.equal(dock.classList.contains("is-revealed"), true);
      assert.equal(peek.classList.contains("is-on"), true);

      // Leaving the window through the right boundary also keeps it open.
      dispatchPointerMove(window, 899, 300);
      dispatchPointerLeave(document.documentElement, 0, 0);
      await sleep(220);
      assert.equal(dock.classList.contains("is-revealed"), true);
      assert.equal(peek.classList.contains("is-on"), true);

      // Moving back into the conversation area hides it after the delay.
      dispatchPointerMove(window, 400, 300);
      await sleep(220);
      assert.equal(dock.classList.contains("is-revealed"), false);
      assert.equal(peek.classList.contains("is-on"), false);

      // Leaving the dock to the left still hides the peek immediately.
      dispatchPointerMove(host, 780, 300);
      dispatchPointerEnter(button, 300);
      dispatchPointerLeave(dock, 700, 300);
      assert.equal(peek.classList.contains("is-on"), false);
    } finally {
      dockView.destroy();
      Object.defineProperty(window, "innerWidth", {
        value: previousInnerWidth,
        configurable: true,
        writable: true,
      });
      host.remove();
    }
  });
});

describe("Browser dock badge", () => {
  test("shows open page/demo count and hides the badge at zero even while control is live", (ctx) => {
    const host = document.createElement("div");
    host.getBoundingClientRect = () => rect(0, 700, 0, 800);
    document.body.append(host);

    const view = new ThirdPaneDockView(host, () => {}, { browserAvailable: true });
    ctx.after(() => { view.destroy(); host.remove(); });

    const btn = view.dock.querySelector<HTMLButtonElement>('[data-tp-dock-id="browser"]')!;
    const badge = btn.querySelector<HTMLSpanElement>(".tp-dock-badge")!;
    const tab = {
      id: "btab_1",
      sessionId: "sess-1",
      url: "https://example.com",
      title: "Example",
      loading: false,
      canGoBack: false,
      canGoForward: false,
      createdAt: 1,
    };
    const state = (
      tabs: BrowserSessionState["tabs"],
      mode: BrowserSessionState["control"]["mode"],
    ): BrowserSessionState => ({
      sessionId: "sess-1",
      tabs,
      activeTabId: tabs[0]?.id ?? null,
      control: { mode, activeTabId: tabs[0]?.id ?? null, updatedAt: 1 },
    });

    view.setSnapshot({ ...makeSnapshot(), references: [] });
    view.setBrowserState(state([], "idle"));
    assert.equal(btn.hidden, false, "browser button stays available with zero items");
    assert.equal(badge.hidden, true, "no number without open pages or demos");

    view.setBrowserState(state([], "agent"));
    assert.equal(badge.hidden, true, "live control with nothing open still hides the number");

    view.setBrowserState(state([tab], "agent"));
    assert.equal(badge.hidden, false);
    assert.equal(badge.textContent, "1");
    assert.equal(badge.classList.contains("is-bg-live"), true);

    view.setSnapshot({
      ...makeSnapshot(),
      references: [],
      demos: [{
        id: "call-1",
        path: "/repo/demo.html",
        relativePath: "demo.html",
        title: "Demo",
        params: [],
        hasResult: true,
        ok: true,
        settled: null,
        status: "pending",
      }],
    });
    assert.equal(badge.textContent, "2", "counts open browser tabs plus demos");

    // Closing every page/demo clears the number even if control state stays live.
    view.setBrowserState(state([], "agent"));
    view.setSnapshot({ ...makeSnapshot(), references: [] });
    assert.equal(badge.hidden, true);
  });
});

describe("Images quick-peek thumbnails", () => {
  test("requests high-quality downscaled thumbnails from the local file protocol", () => {
    const host = document.createElement("div");
    host.getBoundingClientRect = () => rect(0, 700, 0, 800);
    document.body.append(host);

    const snapshot = makeSnapshot();
    snapshot.images = [1, 2, 3, 4, 5].map((n) => ({
      id: `img-${n}`,
      path: `/repo/out/shot-${n}.png`,
      relativePath: `out/shot-${n}.png`,
      name: `shot-${n}.png`,
      kind: "generated" as const,
      toolName: "generate_image",
    }));

    const dockView = new ThirdPaneDockView(host, () => {});
    try {
      dockView.setSnapshot(snapshot);
      const dock = host.querySelector<HTMLElement>(".tp-inline-dock")!;
      dispatchPointerMove(host, 780, 300);
      const button = dock.querySelector<HTMLButtonElement>('[data-tp-dock-id="docs"]')!;
      dispatchPointerEnter(button, 300);
      const thumbs = Array.from(
        dock.querySelectorAll<HTMLImageElement>(".tp-dock-peek-thumbs img"),
      );
      assert.equal(thumbs.length, 4, "peek caps at four thumbnails");
      for (const thumb of thumbs) {
        const src = thumb.getAttribute("src") ?? "";
        assert.match(src, /[?&]thumb=128\b/, "dock peek asks for 128px hi-DPI thumbnails");
        assert.match(src, /shot-\d\.png/);
      }
    } finally {
      dockView.destroy();
      host.remove();
    }
  });
});

describe("Subagents dock button & pinning", () => {
  test("pins the dock while a subagent is live, shows count badge and peek rows, and swaps glass/color icon", (ctx) => {
    const host = document.createElement("div");
    host.getBoundingClientRect = () => rect(0, 700, 0, 800);
    document.body.append(host);

    const view = new ThirdPaneDockView(host, () => {});
    ctx.after(() => { view.destroy(); host.remove(); });

    const dock = view.dock;
    const btn = dock.querySelector<HTMLButtonElement>('[data-tp-dock-id="subagents"]')!;
    const badge = btn.querySelector<HTMLSpanElement>(".tp-dock-badge")!;
    const peek = dock.querySelector<HTMLElement>(".tp-dock-peek")!;
    assert.equal(btn.previousElementSibling?.getAttribute("data-tp-dock-id"), "background");

    view.setSnapshot({ ...makeSnapshot(), references: [] });
    assert.equal(dock.hidden, true);
    assert.equal(btn.hidden, true);

    const now = Date.now();
    view.setSubagents([
      {
        id: "sa-1",
        batchId: "batch-1",
        priority: 1,
        progressText: "",
        parentToolCallId: "tc-1",
        name: "Explore dock styles",
        role: "explore",
        status: "running",
        createdAt: now - 4_000,
        updatedAt: now,
      },
      {
        id: "sa-2",
        batchId: "batch-1",
        priority: 1,
        progressText: "",
        parentToolCallId: "tc-2",
        name: "Verify types",
        role: "worker",
        status: "completed",
        createdAt: now - 30_000,
        updatedAt: now - 10_000,
      },
    ]);

    assert.equal(dock.hidden, false);
    assert.equal(btn.hidden, false);
    assert.equal(dock.classList.contains("is-revealed"), true, "pinned open while live");
    assert.equal(badge.hidden, false);
    assert.equal(badge.textContent, "1");
    assert.equal(badge.classList.contains("is-bg-live"), true);

    dispatchPointerEnter(btn, 300);
    assert.equal(peek.classList.contains("is-on"), true);
    assert.match(peek.textContent ?? "", /Explore dock styles/);
    assert.match(peek.textContent ?? "", /Verify types/);

    const glass = btn.querySelector<HTMLImageElement>(".tp-glass-artwork")!;
    const color = btn.querySelector<HTMLImageElement>(".tp-color-artwork")!;
    view.syncTheme("dark");
    const darkSrc = glass.src;
    view.syncTheme("light");
    assert.notEqual(glass.src, darkSrc);
    assert.match(color.src, /^data:image\/svg/);

    // Completing all subagents keeps the entry available with total count and unpins the dock.
    view.setSubagents([
      {
        id: "sa-1",
        batchId: "batch-1",
        priority: 1,
        progressText: "",
        parentToolCallId: "tc-1",
        name: "Explore dock styles",
        role: "explore",
        status: "completed",
        createdAt: now - 4_000,
        updatedAt: now,
      },
    ]);
    assert.equal(dock.hidden, false);
    assert.equal(btn.hidden, false);
    assert.equal(badge.textContent, "1");
    assert.equal(badge.classList.contains("is-bg-live"), false);
  });
});

describe("Dynamic plugin aux_pane dock entries", () => {
  test("reveals dock for plugin entries, supports click/peek/logo fallback, and removes synchronously", (ctx) => {
    const host = document.createElement("div");
    host.getBoundingClientRect = () => rect(0, 700, 0, 800);
    document.body.append(host);

    const opened: string[] = [];
    const view = new ThirdPaneDockView(host, () => {}, {
      browserAvailable: false,
      onOpenPluginEntry: (entry) => opened.push(`${entry.dir}:${entry.entrypointId}`),
    });
    ctx.after(() => { view.destroy(); host.remove(); });

    const dock = view.dock;
    const pluginSep = dock.querySelector<HTMLElement>("[data-tp-plugin-sep]")!;
    const peek = dock.querySelector<HTMLElement>(".tp-dock-peek")!;
    view.setSnapshot({ ...makeSnapshot(), references: [] });
    assert.equal(dock.hidden, true);
    assert.equal(pluginSep.hidden, true);

    view.setPluginEntries([
      {
        key: "tapdpurifier:pane",
        dir: "tapdpurifier",
        entrypointId: "pane",
        title: "TAPD Purifier",
        pluginDisplayName: "TAPD Purifier",
        description: "Purify NF TAPD defects.",
        logoDataUri: "data:image/png;base64,iVBORw0KGgo=",
      },
      {
        key: "other:main",
        dir: "other",
        entrypointId: "main",
        title: "Other Tool",
        pluginDisplayName: "Other Plugin",
        logoDataUri: "https://evil.example/icon.png",
      },
    ]);

    assert.equal(dock.hidden, false);
    assert.equal(pluginSep.hidden, true, "separator stays hidden when no built-in dock icons are visible");
    const tpBtn = dock.querySelector<HTMLButtonElement>('[data-tp-plugin-dock-id="tapdpurifier:pane"]')!;
    const otherBtn = dock.querySelector<HTMLButtonElement>('[data-tp-plugin-dock-id="other:main"]')!;
    assert.ok(tpBtn.querySelector("img.tp-dock-plugin-icon"));
    assert.equal(otherBtn.querySelector("img.tp-dock-plugin-icon"), null, "rejects non-data:image URLs");
    assert.ok(otherBtn.querySelector(".tp-dock-plugin-fallback svg"));

    // Adding a built-in artifact makes the divider appear before plugin entries.
    view.setSnapshot(makeSnapshot());
    assert.equal(pluginSep.hidden, false);

    // Reveal, hover peek, and click open.
    dispatchPointerMove(host, 780, 300);
    dispatchPointerEnter(tpBtn, 300);
    assert.equal(peek.classList.contains("is-on"), true);
    assert.match(peek.textContent ?? "", /TAPD Purifier/);
    assert.match(peek.textContent ?? "", /Purify NF TAPD defects/);

    tpBtn.click();
    assert.deepEqual(opened, ["tapdpurifier:pane"]);

    // Updating removes uninstalled/disabled entries and closes an active peek.
    dispatchPointerMove(host, 780, 300);
    dispatchPointerEnter(tpBtn, 300);
    view.setPluginEntries([]);
    assert.equal(dock.querySelector('[data-tp-plugin-dock-id="tapdpurifier:pane"]'), null);
    assert.equal(dock.querySelector('[data-tp-plugin-dock-id="other:main"]'), null);
    assert.equal(pluginSep.hidden, true);
    assert.equal(peek.classList.contains("is-on"), false);
  });

  test("renders dedicated light-glass + hover color plugin dockIcon with live dark/light theme sync", (ctx) => {
    const host = document.createElement("div");
    host.getBoundingClientRect = () => rect(0, 700, 0, 800);
    document.body.append(host);
    document.documentElement.dataset.theme = "dark";

    const view = new ThirdPaneDockView(host, () => {}, { browserAvailable: false });
    ctx.after(() => {
      view.destroy();
      host.remove();
      delete document.documentElement.dataset.theme;
    });

    const glassDark = "data:image/svg+xml,%3Csvg%20id%3D%22gd%22%2F%3E";
    const glassLight = "data:image/svg+xml,%3Csvg%20id%3D%22gl%22%2F%3E";
    const colorDark = "data:image/svg+xml,%3Csvg%20id%3D%22cd%22%2F%3E";
    const colorLight = "data:image/svg+xml,%3Csvg%20id%3D%22cl%22%2F%3E";
    const logoFallback = "data:image/png;base64,iVBORw0KGgo=";

    view.setPluginEntries([
      {
        key: "p1:pane",
        dir: "p1",
        entrypointId: "pane",
        title: "Dual Glass",
        pluginDisplayName: "Dual Glass",
        logoDataUri: logoFallback,
        dockIcon: {
          glass: { dark: glassDark, light: glassLight },
          color: { dark: colorDark, light: colorLight },
        },
      },
      {
        key: "p2:pane",
        dir: "p2",
        entrypointId: "pane",
        title: "Glass + Logo Hover",
        pluginDisplayName: "Glass + Logo Hover",
        logoDataUri: logoFallback,
        dockIcon: {
          glass: { dark: glassDark, light: glassLight },
        },
      },
      {
        key: "p3:pane",
        dir: "p3",
        entrypointId: "pane",
        title: "Glass Only",
        pluginDisplayName: "Glass Only",
        dockIcon: {
          glass: { dark: glassDark, light: glassLight },
        },
      },
      {
        key: "p4:pane",
        dir: "p4",
        entrypointId: "pane",
        title: "Single Dock Color",
        pluginDisplayName: "Single Dock Color",
        logoDataUri: logoFallback,
        dockIcon: {
          color: { dark: colorDark, light: colorLight },
        },
      },
    ]);

    const dock = view.dock;
    const p1Btn = dock.querySelector<HTMLButtonElement>('[data-tp-plugin-dock-id="p1:pane"]')!;
    const p1Wrap = p1Btn.querySelector(".tp-glass-icon.tp-dock-plugin-glass-icon")!;
    assert.ok(p1Wrap, "dual dockIcon uses native .tp-glass-icon crossfade wrapper");
    const p1Glass = p1Wrap.querySelector<HTMLImageElement>("img.tp-glass-artwork")!;
    const p1Color = p1Wrap.querySelector<HTMLImageElement>("img.tp-color-artwork")!;
    assert.equal(p1Glass.getAttribute("src"), glassDark);
    assert.equal(p1Color.getAttribute("src"), colorDark);
    assert.equal(p1Color.classList.contains("is-logo-fallback"), false);

    // Glass-only with logo falls back hover color layer to logoDataUri with rounded fallback class.
    const p2Btn = dock.querySelector<HTMLButtonElement>('[data-tp-plugin-dock-id="p2:pane"]')!;
    const p2Color = p2Btn.querySelector<HTMLImageElement>("img.tp-color-artwork")!;
    assert.equal(p2Color.getAttribute("src"), logoFallback);
    assert.equal(p2Color.classList.contains("is-logo-fallback"), true);

    // Glass-only without color or logo stays visible on hover instead of fading out to blank.
    const p3Btn = dock.querySelector<HTMLButtonElement>('[data-tp-plugin-dock-id="p3:pane"]')!;
    const p3Img = p3Btn.querySelector<HTMLImageElement>("img.tp-dock-plugin-glass-only")!;
    assert.ok(p3Img);
    assert.equal(p3Img.getAttribute("src"), glassDark);
    assert.equal(p3Btn.querySelector("img.tp-glass-artwork"), null);

    // Single color-only dockIcon renders .tp-dock-plugin-icon.is-dock-icon without logo rounding.
    const p4Btn = dock.querySelector<HTMLButtonElement>('[data-tp-plugin-dock-id="p4:pane"]')!;
    const p4Img = p4Btn.querySelector<HTMLImageElement>("img.tp-dock-plugin-icon.is-dock-icon")!;
    assert.ok(p4Img);
    assert.equal(p4Img.getAttribute("src"), colorDark);

    // Live theme switch updates all themed glass & color sources in place.
    view.syncTheme("light");
    assert.equal(p1Glass.getAttribute("src"), glassLight);
    assert.equal(p1Color.getAttribute("src"), colorLight);
    assert.equal(p3Img.getAttribute("src"), glassLight);
    assert.equal(p4Img.getAttribute("src"), colorLight);

    view.syncTheme("dark");
    assert.equal(p1Glass.getAttribute("src"), glassDark);
    assert.equal(p1Color.getAttribute("src"), colorDark);
  });

  test("renders numeric corner badge on plugin dock icons, hides at 0, formats 99+, and updates in place", (ctx) => {
    const host = document.createElement("div");
    host.getBoundingClientRect = () => rect(0, 700, 0, 800);
    document.body.append(host);

    const view = new ThirdPaneDockView(host, () => {}, { browserAvailable: false });
    ctx.after(() => {
      view.destroy();
      host.remove();
    });

    const baseEntry = {
      key: "tapd:pane",
      dir: "tapd",
      entrypointId: "pane",
      title: "TAPD",
      pluginDisplayName: "TAPD",
      dockIcon: {
        glass: {
          dark: "data:image/svg+xml,%3Csvg%20id%3D%22g%22%2F%3E",
          light: "data:image/svg+xml,%3Csvg%20id%3D%22g%22%2F%3E",
        },
        color: {
          dark: "data:image/svg+xml,%3Csvg%20id%3D%22c%22%2F%3E",
          light: "data:image/svg+xml,%3Csvg%20id%3D%22c%22%2F%3E",
        },
      },
    };

    // 0 / omitted -> badge element is hidden
    view.setPluginEntries([{ ...baseEntry, badgeCount: 0 }]);
    const btn = view.dock.querySelector<HTMLButtonElement>('[data-tp-plugin-dock-id="tapd:pane"]')!;
    const iconEl = btn.querySelector(".tp-glass-icon")!;
    const badge = btn.querySelector<HTMLSpanElement>(".tp-dock-badge")!;
    assert.ok(badge);
    assert.equal(badge.hidden, true);

    // Positive count -> visible without recreating icon DOM
    view.setPluginEntries([{ ...baseEntry, badgeCount: 8 }]);
    assert.equal(badge.hidden, false);
    assert.equal(badge.textContent, "8");
    assert.equal(btn.querySelector(".tp-glass-icon"), iconEl, "keeps icon DOM identity on badge updates");

    // >99 -> formatted as 99+
    view.setPluginEntries([{ ...baseEntry, badgeCount: 150 }]);
    assert.equal(badge.hidden, false);
    assert.equal(badge.textContent, "99+");

    // Reset to 0 -> hidden again
    view.setPluginEntries([{ ...baseEntry, badgeCount: 0 }]);
    assert.equal(badge.hidden, true);
  });
});

describe("Background tasks dock pinning & peek freshness", () => {
  test("stays pinned across pointer leave, host leave, document leave, focusout, and blur while a background task is running", async (ctx) => {
    const host = document.createElement("div");
    host.getBoundingClientRect = () => rect(0, 700, 0, 800);
    document.body.append(host);

    const view = new ThirdPaneDockView(host, () => {}, { browserAvailable: false });
    ctx.after(() => {
      view.destroy();
      host.remove();
    });

    const dock = view.dock;
    dock.getBoundingClientRect = () => rect(200, 220);
    const btn = dock.querySelector<HTMLButtonElement>('[data-tp-dock-id="background"]')!;
    const peek = dock.querySelector<HTMLElement>(".tp-dock-peek")!;
    const now = Date.now();
    const runningTask = {
      id: "bg_lint_1",
      sessionId: "sess-1",
      label: "Full lint after all source fixes in repository",
      command: "npm run lint",
      cwd: "/repo",
      kind: "job" as const,
      cleanup: "session" as const,
      notifyOnExit: true,
      status: "running" as const,
      exitCode: null,
      signal: null,
      pid: 4321,
      detectedUrls: [],
      logPath: "/tmp/bg_lint_1.log",
      outputBytes: 64,
      startedAt: now - 70_000,
      endedAt: null,
    };

    view.setBackgroundTasks([runningTask]);
    assert.equal(dock.hidden, false);
    assert.equal(dock.classList.contains("is-revealed"), true);
    assert.equal(dock.classList.contains("is-pinned"), true);
    assert.equal(host.classList.contains("is-tp-dock-pinned"), true);

    // Hover shows the background task row with single-line name + duration meta.
    dispatchPointerEnter(btn, 300);
    assert.equal(peek.classList.contains("is-on"), true);
    assert.equal(peek.querySelector(".tp-dock-peek-name")?.textContent, runningTask.label);
    assert.equal(peek.querySelector(".tp-dock-peek-row .tp-dock-peek-meta")?.textContent, "1m 10s");

    // Leaving the dock, moving into the conversation, leaving the host/document, focusout,
    // and window blur must NOT hide the dock while the background task is running.
    dispatchPointerLeave(dock, 600, 300);
    assert.equal(peek.classList.contains("is-on"), false);
    dispatchPointerMove(host, 200, 300);
    dispatchPointerLeave(host, 100, 300);
    dispatchPointerLeave(document.documentElement, 0, 0);
    dock.dispatchEvent(new window.Event("focusout", { bubbles: true }));
    window.dispatchEvent(new window.Event("blur"));
    await sleep(220);

    assert.equal(dock.classList.contains("is-revealed"), true);
    assert.equal(dock.classList.contains("is-pinned"), true);
    assert.equal(host.classList.contains("is-tp-dock-pinned"), true);

    // Completing the task unpins the dock so it retracts cleanly when idle.
    view.setBackgroundTasks([
      {
        ...runningTask,
        status: "done",
        exitCode: 0,
        endedAt: now,
      },
    ]);
    assert.equal(dock.classList.contains("is-pinned"), false);
    assert.equal(host.classList.contains("is-tp-dock-pinned"), false);
    assert.equal(dock.classList.contains("is-revealed"), false);
  });

  test("refreshes running background task elapsed duration on re-hover", (ctx) => {
    const host = document.createElement("div");
    host.getBoundingClientRect = () => rect(0, 700, 0, 800);
    document.body.append(host);

    const view = new ThirdPaneDockView(host, () => {}, { browserAvailable: false });
    const origNow = Date.now;
    let fakeNow = 1_000_000;
    Date.now = () => fakeNow;
    ctx.after(() => {
      Date.now = origNow;
      view.destroy();
      host.remove();
    });

    const dock = view.dock;
    dock.getBoundingClientRect = () => rect(200, 220);
    const btn = dock.querySelector<HTMLButtonElement>('[data-tp-dock-id="background"]')!;
    const peek = dock.querySelector<HTMLElement>(".tp-dock-peek")!;

    view.setBackgroundTasks([
      {
        id: "bg_live_1",
        sessionId: "sess-1",
        label: "Full lint after all source fixes",
        command: "npm run lint",
        cwd: "/repo",
        kind: "job",
        cleanup: "session",
        notifyOnExit: true,
        status: "running",
        exitCode: null,
        signal: null,
        pid: 1001,
        detectedUrls: [],
        logPath: "/tmp/bg_live_1.log",
        outputBytes: 0,
        startedAt: fakeNow - 5_000,
        endedAt: null,
      },
    ]);

    dispatchPointerEnter(btn, 300);
    assert.equal(peek.querySelector(".tp-dock-peek-row .tp-dock-peek-meta")?.textContent, "5s");
    dispatchPointerLeave(dock, 600, 300);

    fakeNow += 65_000;
    dispatchPointerEnter(btn, 300);
    assert.equal(peek.querySelector(".tp-dock-peek-row .tp-dock-peek-meta")?.textContent, "1m 10s");
  });
});
