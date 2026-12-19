import assert from "node:assert/strict";
import Module from "node:module";
import { before, describe, test } from "node:test";
import { parseHTML } from "linkedom";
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

    // Reveal the dock from the right edge above the composer.
    dispatchPointerMove(host, 780, 300);
    assert.equal(dock.classList.contains("is-revealed"), true);
    // Dock height 260, pointer y=300 -> desired top 170 (fits above the composer).
    assert.equal(dock.style.top, "170px");
    assert.equal(dock.style.bottom, "auto");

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

  test("reveals the dock at the pointer Y and restores default centring for keyboard reveals", () => {
    const host = document.createElement("div");
    host.getBoundingClientRect = () => rect(0, 700, 0, 800);
    document.body.append(host);

    const dockView = new ThirdPaneDockView(host, () => {});
    dockView.setSnapshot(makeSnapshot());
    const dock = host.querySelector<HTMLElement>(".tp-inline-dock")!;
    dock.getBoundingClientRect = () => rect(0, 260);

    // pointer y=560 -> desired top 430; max top = 700 - 104 - 8 - 260 = 328
    dispatchPointerMove(host, 780, 560);
    assert.equal(dock.style.top, "328px");
    assert.equal(dock.style.bottom, "auto");

    // Hidden/reset then reopened via keyboard focus -> CSS default centring (no inline top).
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
      const button = dock.querySelector<HTMLButtonElement>('[data-tp-dock-id="images"]')!;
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
