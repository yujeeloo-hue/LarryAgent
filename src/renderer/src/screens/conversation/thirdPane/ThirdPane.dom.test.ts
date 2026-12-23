import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { join } from "node:path";
import { before, describe, test } from "node:test";
import { parseHTML } from "linkedom";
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
  MouseEvent: window.MouseEvent,
  KeyboardEvent: window.KeyboardEvent,
});

let AppShellView: typeof import("../../../shell/AppShellView.js").AppShellView;
let ThirdPaneController: typeof import("./ThirdPaneController.js").ThirdPaneController;

before(async () => {
  ({ AppShellView } = await import("../../../shell/AppShellView.js"));
  ({ ThirdPaneController } = await import("./ThirdPaneController.js"));
});

function makeSnapshot(): SessionArtifactsSnapshot {
  const checkpoint = {
    id: "cp-1",
    sessionId: "sess-1",
    turnAnchorMessageId: "u-1",
    ranShell: false,
    createdAt: 1000,
    updatedAt: 2000,
    files: [
      {
        pathKey: "/repo/src/index.ts",
        displayPath: "/repo/src/index.ts",
        relativePath: "src/index.ts",
        name: "index.ts",
        action: "edited" as const,
        status: "active" as const,
        insertions: 12,
        deletions: 4,
        binary: false,
        canReapply: true,
        existsOnDisk: true,
      },
    ],
  };

  return {
    sessionId: "sess-1",
    workspacePath: "/repo",
    sessionRunning: false,
    changes: [
      {
        id: "u-1::/repo/src/index.ts",
        checkpoint,
        file: checkpoint.files[0]!,
        path: "/repo/src/index.ts",
        relativePath: "src/index.ts",
        dir: "src/",
        name: "index.ts",
        action: "edited",
        status: "active",
        insertions: 12,
        deletions: 4,
        binary: false,
      },
    ],
    changeTotals: {
      totalCount: 1,
      activeCount: 1,
      insertions: 12,
      deletions: 4,
    },
    codeFiles: [
      {
        id: "code::/repo/src/index.ts",
        path: "/repo/src/index.ts",
        relativePath: "src/index.ts",
        dir: "src/",
        name: "index.ts",
        kind: "code",
        source: "modified",
      },
    ],
    markdownDocs: [
      {
        id: "markdown::/repo/README.md",
        path: "/repo/README.md",
        relativePath: "README.md",
        dir: "",
        name: "README.md",
        kind: "markdown",
        source: "read",
      },
    ],
    images: [
      {
        id: "img::/repo/out/hero.png",
        path: "/repo/out/hero.png",
        relativePath: "out/hero.png",
        name: "hero.png",
        kind: "generated",
        toolName: "generate_image",
        sizeText: "1024x1024",
      },
      {
        id: "img::/repo/out/shot.png",
        path: "/repo/out/shot.png",
        relativePath: "out/shot.png",
        name: "shot.png",
        kind: "displayed",
        toolName: "display_image",
      },
    ],
    demos: [
      {
        id: "demo-call-1",
        path: "/repo/demos/card.html",
        relativePath: "demos/card.html",
        title: "Card Demo",
        params: [],
        hasResult: true,
        ok: true,
        settled: null,
        status: "pending",
      },
    ],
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

function dispatchPointer(target: EventTarget, type: string, clientX: number, clientY: number, button = 0): void {
  const ev = new window.Event(type, { bubbles: true, cancelable: true }) as unknown as {
    clientX: number;
    clientY: number;
    button: number;
    pointerId: number;
  };
  ev.clientX = clientX;
  ev.clientY = clientY;
  ev.button = button;
  ev.pointerId = 1;
  target.dispatchEvent(ev as unknown as Event);
}

describe("Agent Mode Third Pane DOM & Integration", () => {
  test("dock auto-reveals on right-edge proximity above composer, expands directly to independent pane, and collapses on minimize or <220px drag", async () => {
    const shell = new AppShellView();
    const convRoot = document.createElement("div");
    convRoot.className = "conversation-screen";
    convRoot.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 800, bottom: 700, width: 800, height: 700, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    shell.workspaceRow.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 1000, bottom: 700, width: 1000, height: 700, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    shell.mainSlot.append(convRoot);
    document.body.append(shell.root);

    let appliedDirection = "";
    let openedUrl = "";
    let revealedPath = "";

    const controller = new ThirdPaneController(shell, convRoot, {
      loadChangeDiff: async () => ({
        before: "const a = 1;\n",
        after: "const a = 2;\n",
        binary: false,
        truncated: false,
      }),
      onApplyCheckpoint: async (_item, direction) => {
        appliedDirection = direction;
      },
      loadTextFile: async (path) => ({
        ok: true,
        content: path.endsWith(".md") ? "# Hello Markdown\n\nBody text" : "export const x = 42;\n",
      }),
      getDemoState: () => ({ values: {}, note: "" }),
      onSubmitDemoParams: async () => ({ enqueued: false }),
      onRevealFile: (p) => { revealedPath = p; },
      onSaveFile: () => {},
      onOpenUrl: (u) => { openedUrl = u; },
    });

    const snap = makeSnapshot();
    controller.updateSnapshot(snap);

    // Default state: minimized dock inside conversation, third pane closed (kept mounted for CSS transitions)
    assert.equal(controller.isExpanded(), false);
    assert.equal(shell.thirdPaneSlot.classList.contains("is-open"), false);
    assert.equal(shell.thirdPaneSlot.getAttribute("aria-hidden"), "true");
    assert.equal(shell.thirdPaneSlot.hasAttribute("inert"), true);
    assert.equal(shell.thirdPaneResizeHandle.classList.contains("is-open"), false);
    assert.equal(shell.thirdPaneResizeHandle.getAttribute("aria-hidden"), "true");
    assert.equal(shell.thirdPaneResizeHandle.getAttribute("tabindex"), "-1");
    assert.equal(shell.root.classList.contains("is-third-pane-open"), false);
    assert.ok(convRoot.classList.contains("has-third-pane-dock"));

    const dock = convRoot.querySelector<HTMLElement>(".tp-inline-dock")!;
    assert.ok(dock);
    assert.equal(dock.classList.contains("is-revealed"), false);

    // Numeric badges show file counts (active changes = 1, merged files = code 1 + md 1 + images 2 = 4, demos = 1, refs = 1)
    const changesBadge = dock.querySelector('[data-tp-dock-id="changes"] .tp-dock-badge')!;
    assert.equal(changesBadge.textContent, "1");
    assert.equal(dock.querySelector('[data-tp-dock-id="images"]'), null);
    assert.equal(dock.querySelector('[data-tp-dock-id="docs"] .tp-dock-badge')!.textContent, "4");

    // Pointer near right edge inside bottom composer exclusion zone does NOT reveal dock
    dispatchPointer(convRoot, "pointermove", 780, 650);
    assert.equal(dock.classList.contains("is-revealed"), false);

    // Pointer near right edge above composer DOES reveal dock
    dispatchPointer(convRoot, "pointermove", 780, 300);
    assert.equal(dock.classList.contains("is-revealed"), true);
    assert.equal(convRoot.classList.contains("is-tp-dock-revealed"), true);

    // Clicking Changes dock icon expands directly into independent third pane on Changes tab
    dock.querySelector<HTMLButtonElement>('[data-tp-dock-id="changes"]')!.click();
    assert.equal(controller.isExpanded(), true);
    assert.equal(shell.thirdPaneSlot.classList.contains("is-open"), true);
    assert.equal(shell.thirdPaneSlot.getAttribute("aria-hidden"), "false");
    assert.equal(shell.thirdPaneSlot.hasAttribute("inert"), false);
    assert.equal(shell.thirdPaneResizeHandle.classList.contains("is-open"), true);
    assert.equal(shell.thirdPaneResizeHandle.getAttribute("aria-hidden"), "false");
    assert.equal(shell.thirdPaneResizeHandle.getAttribute("tabindex"), "0");
    assert.equal(shell.root.classList.contains("is-third-pane-open"), true);
    assert.equal(dock.hidden, true);

    // Wait for async diff load & verify vertical Changes list + header + Unified default + Split toggle + Revert wiring
    await new Promise((r) => setTimeout(r, 15));
    const changesList = shell.thirdPaneSlot.querySelector<HTMLElement>('[data-tp-view="changes"] .tp-changes-list')!;
    assert.ok(changesList.classList.contains("scroll-fade"), "Changes list enables top/bottom scroll fades");
    assert.equal(changesList.querySelectorAll(".tp-change-row").length, 1);
    assert.ok(shell.thirdPaneSlot.querySelector('[data-tp-view="changes"] .tp-changes-head-title'));
    assert.ok(shell.thirdPaneSlot.querySelector(".tool-file-lines"), "Unified diff renders by default");
    assert.equal(shell.thirdPaneSlot.querySelector(".tool-file-sbs"), null, "Split diff is not active by default");
    const segBtns = shell.thirdPaneSlot.querySelectorAll<HTMLButtonElement>('[data-tp-view="changes"] .tp-seg-btn');
    segBtns[1]!.click();
    assert.ok(shell.thirdPaneSlot.querySelector(".tool-file-sbs"), "Clicking Split switches to side-by-side diff");
    const revertBtn = shell.thirdPaneSlot.querySelector<HTMLButtonElement>('[data-tp-view="changes"] .tp-action-btn')!;
    revertBtn.click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(appliedDirection, "revert");

    // Verify all three top lists carry scroll-fade and toggle fade classes on scroll
    for (const sel of [".tp-bg-list", ".tp-changes-list", ".tp-files-list"]) {
      const list = shell.thirdPaneSlot.querySelector<HTMLElement>(sel)!;
      assert.ok(list.classList.contains("scroll-fade"), `${sel} uses scroll-fade`);
      Object.defineProperties(list, {
        scrollHeight: { value: 400, configurable: true },
        clientHeight: { value: 180, configurable: true },
        scrollTop: { value: 60, writable: true, configurable: true },
      });
      list.dispatchEvent(new window.Event("scroll"));
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(list.classList.contains("is-fade-top"), true, `${sel} fades top when scrolled`);
      assert.equal(list.classList.contains("is-fade-bottom"), true, `${sel} fades bottom mid-list`);
    }

    // Merged Files tab renders code, markdown, and images via vertical top list
    shell.thirdPaneSlot.querySelector<HTMLButtonElement>('[data-tp-tab="files"]')!.click();
    await new Promise((r) => setTimeout(r, 15));
    const fileRows = shell.thirdPaneSlot.querySelectorAll<HTMLButtonElement>('[data-tp-view="files"] .tp-list-row');
    assert.equal(fileRows.length, 4);
    assert.ok(shell.thirdPaneSlot.querySelector('[data-tp-view="files"] .tool-file-lines'));
    assert.equal(shell.thirdPaneSlot.querySelectorAll('[data-tp-view="files"] .tp-code-surface .tp-action-btn').length, 0);

    // Selecting a markdown row renders Markdown only
    shell.thirdPaneSlot.querySelector<HTMLButtonElement>('[data-tp-view="files"] .tp-list-row[data-file-kind="markdown"]')!.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(shell.thirdPaneSlot.querySelector('[data-tp-view="files"] .tp-md-doc.md-blocks'));
    assert.equal(shell.thirdPaneSlot.querySelectorAll('[data-tp-view="files"] .tp-md-scroll .tp-action-btn').length, 0);

    // Selecting an image row renders the image stage & Reveal action
    shell.thirdPaneSlot.querySelector<HTMLButtonElement>('[data-tp-view="files"] .tp-list-row[data-file-kind="image"]')!.click();
    const imgButtons = shell.thirdPaneSlot.querySelectorAll<HTMLButtonElement>('[data-tp-view="files"] .tp-img-stage .tp-action-btn');
    imgButtons[0]!.click();
    assert.equal(revealedPath, "/repo/out/hero.png");

    // Unified Browser tab mounts live createDemoCardPanel for Demos and preserves exact DOM node across tab switch
    shell.thirdPaneSlot.querySelector<HTMLButtonElement>('[data-tp-tab="browser"]')!.click();
    const demoPanel1 = shell.thirdPaneSlot.querySelector('[data-tp-view="browser"] .content-card-demo');
    assert.ok(demoPanel1);
    assert.ok(demoPanel1!.querySelector("iframe.content-card-demo-iframe"));
    shell.thirdPaneSlot.querySelector<HTMLButtonElement>('[data-tp-tab="overview"]')!.click();
    shell.thirdPaneSlot.querySelector<HTMLButtonElement>('[data-tp-tab="browser"]')!.click();
    const demoPanel2 = shell.thirdPaneSlot.querySelector('[data-tp-view="browser"] .content-card-demo');
    assert.equal(demoPanel1, demoPanel2, "Live demo panel instance should be preserved across tab switches");

    // References tab is no longer shown in the top bar; References live in Overview and open directly
    assert.equal(shell.thirdPaneSlot.querySelector('[data-tp-tab="references"]'), null);
    shell.thirdPaneSlot.querySelector<HTMLButtonElement>('[data-tp-tab="overview"]')!.click();
    assert.equal(shell.thirdPaneSlot.querySelectorAll('[data-tp-view="overview"] .tp-ref-dot').length, 1);
    shell.thirdPaneSlot.querySelector<HTMLButtonElement>('[data-tp-view="overview"] .tp-ref-dot')!.closest("button")!.click();
    assert.equal(openedUrl, "https://example.com/spec");

    // Resize up to exact 1:1 (50%) via pointer drag
    dispatchPointer(shell.thirdPaneResizeHandle, "pointerdown", 560, 200);
    dispatchPointer(window, "pointermove", 400, 200); // 600px -> clamped to 50%
    assert.equal(controller.getBasisPct(), 50);
    assert.equal(shell.thirdPaneSlot.style.getPropertyValue("--third-pane-basis"), "50%");

    // Dragging below 220px collapses straight back to minimized dock
    dispatchPointer(window, "pointermove", 850, 200); // 150px < 220px
    assert.equal(controller.isExpanded(), false);
    assert.equal(shell.thirdPaneSlot.classList.contains("is-open"), false);
    assert.equal(shell.thirdPaneSlot.getAttribute("aria-hidden"), "true");
    assert.equal(shell.thirdPaneSlot.hasAttribute("inert"), true);
    assert.equal(shell.thirdPaneResizeHandle.classList.contains("is-open"), false);
    assert.equal(shell.root.classList.contains("is-third-pane-open"), false);
    assert.equal(shell.root.classList.contains("is-third-pane-resizing"), false);
    assert.equal(dock.hidden, false);

    // Cleanup removes dock, tooltip, and third pane DOM cleanly
    controller.destroy();
    assert.equal(convRoot.querySelector(".tp-inline-dock"), null);
    assert.equal(document.body.querySelector(".tp-path-tooltip"), null);
    shell.root.remove();
  });

  test("Overview scroll fades both edges with the shared scroll-fade utility", async () => {
    const shell = new AppShellView();
    const convRoot = document.createElement("div");
    convRoot.className = "conversation-screen";
    convRoot.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 800, bottom: 700, width: 800, height: 700, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    shell.workspaceRow.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 1000, bottom: 700, width: 1000, height: 700, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    shell.mainSlot.append(convRoot);
    document.body.append(shell.root);

    const controller = new ThirdPaneController(shell, convRoot, {
      loadChangeDiff: async () => null,
      onApplyCheckpoint: async () => {},
      loadTextFile: async () => ({ ok: true, content: "" }),
      getDemoState: () => ({ values: {}, note: "" }),
      onSubmitDemoParams: async () => ({ enqueued: false }),
      onRevealFile: () => {},
      onSaveFile: () => {},
      onOpenUrl: () => {},
    });
    controller.updateSnapshot(makeSnapshot());
    controller.expand("overview");

    const scroll = shell.thirdPaneSlot.querySelector<HTMLElement>(".tp-overview-scroll")!;
    assert.ok(scroll, "overview renders its scroll container");
    assert.equal(scroll.classList.contains("scroll-fade"), true, "overview opts into the shared fade");
    Object.defineProperty(scroll, "scrollHeight", { value: 900, configurable: true });
    Object.defineProperty(scroll, "clientHeight", { value: 400, configurable: true });

    scroll.scrollTop = 0;
    scroll.dispatchEvent(new window.Event("scroll"));
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(scroll.classList.contains("is-fade-bottom"), true, "bottom fades at the top");
    assert.equal(scroll.classList.contains("is-fade-top"), false, "top is clear at the top");

    scroll.scrollTop = 250;
    scroll.dispatchEvent(new window.Event("scroll"));
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(scroll.classList.contains("is-fade-top"), true, "top fades once scrolled");
    assert.equal(scroll.classList.contains("is-fade-bottom"), true, "bottom stays faded mid-list");

    scroll.scrollTop = 500;
    scroll.dispatchEvent(new window.Event("scroll"));
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(scroll.classList.contains("is-fade-top"), true, "top stays faded at the end");
    assert.equal(scroll.classList.contains("is-fade-bottom"), false, "bottom clears at the end");

    controller.destroy();
    assert.equal(scroll.classList.contains("is-fade-top"), false, "destroy clears the top mask");
    assert.equal(scroll.classList.contains("is-fade-bottom"), false, "destroy clears the bottom mask");
    shell.root.remove();
  });

  test("Overview Changes header shows only the +/- line totals without the file count", async () => {
    const shell = new AppShellView();
    const convRoot = document.createElement("div");
    convRoot.className = "conversation-screen";
    shell.mainSlot.append(convRoot);
    document.body.append(shell.root);

    const controller = new ThirdPaneController(shell, convRoot, {
      loadChangeDiff: async () => null,
      onApplyCheckpoint: async () => {},
      loadTextFile: async () => ({ ok: true, content: "" }),
      getDemoState: () => ({ values: {}, note: "" }),
      onSubmitDemoParams: async () => ({ enqueued: false }),
      onRevealFile: () => {},
      onSaveFile: () => {},
      onOpenUrl: () => {},
    });
    controller.updateSnapshot(makeSnapshot());
    controller.expand("overview");

    const changesSection = Array.from(shell.thirdPaneSlot.querySelectorAll<HTMLElement>(".tp-sum-sec")).find(
      (sec) => sec.querySelector(".tp-sum-head")?.textContent?.includes("Changes"),
    );
    assert.ok(changesSection, "overview renders a Changes section");
    const right = changesSection!.querySelector<HTMLElement>(".tp-sum-head-r")!;
    assert.equal(right.querySelector(".tp-sum-row-sub"), null, "file count is gone from the Changes header");
    assert.deepEqual(
      Array.from(right.querySelectorAll(".tp-stats > span")).map((el) => el.textContent),
      ["+12", "−4"],
    );

    controller.destroy();
    shell.root.remove();
  });

  test("Dev Mode strictly disables and force-closes the third pane", () => {
    const shell = new AppShellView();
    const convRoot = document.createElement("div");
    shell.mainSlot.append(convRoot);
    document.body.append(shell.root);

    const controller = new ThirdPaneController(shell, convRoot, {
      loadChangeDiff: async () => null,
      onApplyCheckpoint: async () => {},
      loadTextFile: async () => ({ ok: false, message: "n/a" }),
      getDemoState: () => ({ values: {}, note: "" }),
      onSubmitDemoParams: async () => ({ enqueued: false }),
      onRevealFile: () => {},
      onSaveFile: () => {},
      onOpenUrl: () => {},
    });

    controller.expand("overview");
    assert.equal(shell.thirdPaneSlot.classList.contains("is-open"), true);
    assert.equal(shell.root.classList.contains("is-third-pane-open"), true);

    // Entering Dev Mode force-hides the third pane and prevents re-opening
    shell.setDevModeActive(true);
    assert.equal(shell.thirdPaneSlot.classList.contains("is-open"), false);
    assert.equal(shell.thirdPaneSlot.getAttribute("aria-hidden"), "true");
    assert.equal(shell.thirdPaneResizeHandle.classList.contains("is-open"), false);
    assert.equal(shell.root.classList.contains("is-third-pane-open"), false);
    assert.equal(shell.root.classList.contains("is-third-pane-snap"), false);

    controller.expand("changes");
    assert.equal(shell.thirdPaneSlot.classList.contains("is-open"), false);
    assert.equal(shell.root.classList.contains("is-third-pane-open"), false);

    controller.destroy();
    shell.root.remove();
  });

  test("zero-count category entries are completely hidden on dock and expanded tabs, and empty sessions hide the dock", () => {
    const shell = new AppShellView();
    const convRoot = document.createElement("div");
    convRoot.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 800, bottom: 700, width: 800, height: 700, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    shell.mainSlot.append(convRoot);
    document.body.append(shell.root);

    const controller = new ThirdPaneController(shell, convRoot, {
      loadChangeDiff: async () => null,
      onApplyCheckpoint: async () => {},
      loadTextFile: async () => ({ ok: false, message: "n/a" }),
      getDemoState: () => ({ values: {}, note: "" }),
      onSubmitDemoParams: async () => ({ enqueued: false }),
      onRevealFile: () => {},
      onSaveFile: () => {},
      onOpenUrl: () => {},
    });

    const dock = convRoot.querySelector<HTMLElement>(".tp-inline-dock")!;
    assert.equal(convRoot.querySelector(".tp-dock-edge-hint"), null);

    // All categories 0 -> entire dock hidden, pointer proximity does not reveal it
    const emptySnap: SessionArtifactsSnapshot = {
      sessionId: "sess-empty",
      workspacePath: "/repo",
      sessionRunning: false,
      changes: [],
      changeTotals: { totalCount: 0, activeCount: 0, insertions: 0, deletions: 0 },
      codeFiles: [],
      markdownDocs: [],
      images: [],
      demos: [],
      references: [],
    };
    controller.updateSnapshot(emptySnap);
    assert.equal(dock.hidden, true);
    dispatchPointer(convRoot, "pointermove", 785, 300);
    assert.equal(dock.classList.contains("is-revealed"), false);

    // Partial snapshot: only changes + codeFiles non-zero; demo, images, references are 0
    const full = makeSnapshot();
    controller.updateSnapshot({
      ...full,
      markdownDocs: [],
      images: [],
      demos: [],
      references: [],
    });
    assert.equal(dock.hidden, false);
    assert.equal(dock.querySelector<HTMLElement>('[data-tp-dock-id="overview"]')!.hidden, false);
    assert.equal(dock.querySelector<HTMLElement>('[data-tp-dock-id="changes"]')!.hidden, false);
    assert.equal(dock.querySelector<HTMLElement>('[data-tp-dock-id="docs"]')!.hidden, false);
    assert.equal(dock.querySelector<HTMLElement>('[data-tp-dock-id="browser"]')!.hidden, true);
    assert.equal(dock.querySelector<HTMLElement>('[data-tp-dock-id="images"]'), null);
    assert.equal(dock.querySelector<HTMLElement>('[data-tp-dock-id="references"]')!.hidden, true);

    // Expanded tabs mirror non-zero categories only (Markdown & Images merged into Files; References live in Overview only)
    assert.equal(shell.thirdPaneSlot.querySelector<HTMLElement>('[data-tp-tab="overview"]')!.hidden, false);
    assert.equal(shell.thirdPaneSlot.querySelector<HTMLElement>('[data-tp-tab="changes"]')!.hidden, false);
    assert.equal(shell.thirdPaneSlot.querySelector<HTMLElement>('[data-tp-tab="files"]')!.hidden, false);
    assert.equal(shell.thirdPaneSlot.querySelector<HTMLElement>('[data-tp-tab="markdown"]'), null);
    assert.equal(shell.thirdPaneSlot.querySelector<HTMLElement>('[data-tp-tab="images"]'), null);
    assert.equal(shell.thirdPaneSlot.querySelector<HTMLElement>('[data-tp-tab="browser"]')!.hidden, true);
    assert.equal(shell.thirdPaneSlot.querySelector<HTMLElement>('[data-tp-tab="references"]'), null);

    // Once images & references arrive, merged Files badge updates and Browser/Dock References appear immediately
    controller.updateSnapshot(full);
    assert.equal(dock.querySelector<HTMLElement>('[data-tp-dock-id="browser"]')!.hidden, false);
    assert.equal(dock.querySelector('[data-tp-dock-id="docs"] .tp-dock-badge')!.textContent, "4");
    assert.equal(dock.querySelector<HTMLElement>('[data-tp-dock-id="references"]')!.hidden, false);
    assert.equal(shell.thirdPaneSlot.querySelector<HTMLElement>('[data-tp-tab="references"]'), null);

    controller.destroy();
    shell.root.remove();
  });

  test("top category tabs fade at both horizontal edges while scrolling and clear when everything fits", () => {
    const shell = new AppShellView();
    const convRoot = document.createElement("div");
    shell.mainSlot.append(convRoot);
    document.body.append(shell.root);

    const controller = new ThirdPaneController(shell, convRoot, {
      loadChangeDiff: async () => null,
      onApplyCheckpoint: async () => {},
      loadTextFile: async () => ({ ok: false, message: "n/a" }),
      getDemoState: () => ({ values: {}, note: "" }),
      onSubmitDemoParams: async () => ({ enqueued: false }),
      onRevealFile: () => {},
      onSaveFile: () => {},
      onOpenUrl: () => {},
    });
    const snap = makeSnapshot();
    controller.updateSnapshot(snap);
    controller.expand("overview");

    const tablist = shell.thirdPaneSlot.querySelector<HTMLDivElement>(".tp-tabs")!;
    assert.ok(tablist.classList.contains("tp-scroll-fade-x"));

    const metrics = { scrollWidth: 320, clientWidth: 120, scrollLeft: 0 };
    Object.defineProperty(tablist, "scrollWidth", {
      configurable: true,
      get: () => metrics.scrollWidth,
    });
    Object.defineProperty(tablist, "clientWidth", {
      configurable: true,
      get: () => metrics.clientWidth,
    });
    Object.defineProperty(tablist, "scrollLeft", {
      configurable: true,
      get: () => metrics.scrollLeft,
      set: (value: number) => {
        metrics.scrollLeft = value;
      },
    });

    controller.updateSnapshot(snap);
    assert.equal(tablist.classList.contains("is-fade-left"), false);
    assert.equal(tablist.classList.contains("is-fade-right"), true);

    metrics.scrollLeft = 80;
    tablist.dispatchEvent(new window.Event("scroll"));
    assert.equal(tablist.classList.contains("is-fade-left"), true);
    assert.equal(tablist.classList.contains("is-fade-right"), true);

    metrics.scrollLeft = 200;
    tablist.dispatchEvent(new window.Event("scroll"));
    assert.equal(tablist.classList.contains("is-fade-left"), true);
    assert.equal(tablist.classList.contains("is-fade-right"), false);

    metrics.scrollWidth = 120;
    metrics.scrollLeft = 0;
    controller.updateSnapshot(snap);
    assert.equal(tablist.classList.contains("is-fade-left"), false);
    assert.equal(tablist.classList.contains("is-fade-right"), false);

    controller.destroy();
    shell.root.remove();
  });

  test("CSS compliance: every :hover rule in third-pane.css is inside @media (hover: hover) and Dev Mode hides third pane", () => {
    const thirdPaneCss = readFileSync(
      join(process.cwd(), "src/renderer/src/screens/conversation/thirdPane/third-pane.css"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//g, "");
    const hoverIdx = thirdPaneCss.indexOf("@media (hover: hover)");
    assert.ok(hoverIdx > 0, "third-pane.css must contain @media (hover: hover)");
    const beforeHoverMedia = thirdPaneCss.slice(0, hoverIdx);
    assert.equal(
      /:hover\b/.test(beforeHoverMedia),
      false,
      "No bare :hover selectors allowed outside @media (hover: hover)",
    );
    assert.match(
      thirdPaneCss,
      /\.tp-file-pill\s*>\s*svg\s*\{[^}]*flex:\s*0\s+0\s+auto/,
      "File pill icons must never shrink when filenames overflow",
    );
    assert.match(
      thirdPaneCss,
      /\.tp-dock-badge\[hidden\]\s*\{[^}]*display:\s*none\s*!important/,
      "Hidden dock badges must not be overridden by .tp-dock-badge display",
    );
    assert.match(
      thirdPaneCss,
      /\.tp-dock-peek-delta\s+\.is-add\s*\{[^}]*color:\s*var\(--vcs-added\)/,
      "Changes quick-peek insertions must use the added color",
    );
    assert.match(
      thirdPaneCss,
      /\.tp-dock-peek-delta\s+\.is-del\s*\{[^}]*color:\s*var\(--vcs-deleted\)/,
      "Changes quick-peek deletions must use the deleted color",
    );
    assert.doesNotMatch(
      thirdPaneCss,
      /\.(?:tp-sum-img-btn|tp-film-thumb):hover\s*\{[^}]*border-color\s*:/,
      "Hovered image thumbnails must highlight the image itself rather than a colored border frame",
    );
    assert.match(
      thirdPaneCss.slice(hoverIdx),
      /\.tp-sum-img-btn:hover\s+img[\s\S]*?filter:\s*brightness\(/,
      "Hovered overview image thumbnails must highlight the image itself",
    );
    assert.match(
      thirdPaneCss.slice(hoverIdx),
      /\.tp-film-thumb:hover\s+img[\s\S]*?filter:\s*brightness\(/,
      "Hovered filmstrip image thumbnails must highlight the image itself",
    );
    assert.match(
      thirdPaneCss,
      /\.tp-ref-row\s*>\s*\.tp-ref-dot\s*\{[^}]*margin-top:\s*calc\(\(24px\s*-\s*5px\)\s*\/\s*2\)/,
      "Reference dot must be vertically centered on the 24px title/Open head row",
    );
    assert.match(
      thirdPaneCss,
      /\.tp-detail-chrome\s*\{[^}]*padding:\s*0\s+8px\s+0\s+4\.5px/,
      "Top tab bar left inset must match the tabs' top inset",
    );

    const shellCss = readFileSync(
      join(process.cwd(), "src/renderer/src/styles/shell.css"),
      "utf8",
    );
    assert.match(shellCss, /\.app-shell\.is-dev-mode\s+\.app-shell-third/);
    assert.match(shellCss, /max-width:\s*calc\(\(100%\s*-\s*var\(--devmode-pane-gap\)\)\s*\/\s*2\)/);
    assert.match(
      shellCss,
      /\.app-shell-workspace-row\s*\{[^}]*overflow:\s*clip/,
      "Workspace row must clip the sliding third pane cleanly without scrollbars",
    );
    assert.match(
      shellCss,
      /\.app-shell-third\s*\{[^}]*margin-inline-end:\s*calc\(-1 \* var\(--third-pane-width\)\)[^}]*transition:[^}]*margin-inline-end\s+\d+ms/,
      "Closed third pane must slide out via margin-inline-end transition",
    );
    assert.match(
      shellCss,
      /\.app-shell-third\.is-open\s*\{[^}]*margin-inline-end:\s*0[^}]*transition:[^}]*margin-inline-end\s+\d+ms/,
      "Opened third pane must slide in smoothly via margin-inline-end transition",
    );
    assert.match(
      shellCss,
      /\.app-shell-third-resize\.is-open\s*\{[^}]*flex-basis:\s*var\(--devmode-pane-gap\)[^}]*transition:[^}]*flex-basis\s+\d+ms/,
      "Resize gutter must animate in lockstep with the third pane",
    );
    assert.match(
      shellCss,
      /\.app-shell\.is-third-pane-resizing\s+\.app-shell-third,[\s\S]*?\.app-shell\.is-third-pane-snap\s+\.app-shell-third-resize\s*\{[^}]*transition:\s*none/,
      "Resize drag and immediate snap must disable third-pane transitions",
    );
    assert.match(
      shellCss,
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\.app-shell-third,[\s\S]*?\.app-shell-third\.is-open,[\s\S]*?\.app-shell-third-resize\.is-open\s*\{[^}]*transition:\s*none/,
      "Reduced motion must disable both open and close third-pane transitions",
    );
    assert.match(
      shellCss,
      /\.app-shell\s*\{[^}]*--devmode-pane-gap:\s*8px/,
      "Pane gap token must stay 8px",
    );
    assert.match(
      shellCss,
      /\.app-shell:not\(\.is-dev-mode\) \.app-shell-main-column\s*\{[^}]*padding:\s*0 var\(--devmode-pane-gap\) var\(--devmode-pane-gap\) 0/,
      "Third pane right edge must sit exactly one pane gap from the window right edge",
    );
  });

  test("minimize defers pointer dock reveal during close animation while keeping keyboard reveal immediate", async () => {
    const shell = new AppShellView();
    const convRoot = document.createElement("div");
    convRoot.className = "conversation-screen";
    convRoot.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 800, bottom: 700, width: 800, height: 700, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    shell.mainSlot.append(convRoot);
    document.body.append(shell.root);

    const controller = new ThirdPaneController(shell, convRoot, {
      loadChangeDiff: async () => null,
      onApplyCheckpoint: async () => {},
      loadTextFile: async () => ({ ok: false, message: "n/a" }),
      getDemoState: () => ({ values: {}, note: "" }),
      onSubmitDemoParams: async () => ({ enqueued: false }),
      onRevealFile: () => {},
      onSaveFile: () => {},
      onOpenUrl: () => {},
    });

    controller.updateSnapshot(makeSnapshot());
    controller.expand("overview");
    const dock = convRoot.querySelector<HTMLElement>(".tp-inline-dock")!;
    assert.equal(dock.hidden, true);

    controller.minimize();
    assert.equal(dock.hidden, false);
    assert.equal(shell.thirdPaneSlot.classList.contains("is-open"), false);
    assert.equal(shell.root.classList.contains("is-third-pane-snap"), false);

    // Moving mouse near the right edge during the close animation does not pop the dock over the sliding pane
    dispatchPointer(convRoot, "pointermove", 785, 200);
    assert.equal(dock.classList.contains("is-revealed"), false);

    // Keyboard focus still reveals the dock immediately
    dock.dispatchEvent(new window.Event("focusin", { bubbles: true }));
    assert.equal(dock.classList.contains("is-revealed"), true);

    // After the close transition finishes, pointer proximity reveals the dock again
    controller.expand("overview");
    controller.minimize();
    await new Promise((r) => setTimeout(r, 230));
    dispatchPointer(convRoot, "pointermove", 785, 200);
    assert.equal(dock.classList.contains("is-revealed"), true);

    controller.destroy();
    assert.equal(shell.root.classList.contains("is-third-pane-snap"), false);
    shell.root.remove();
  });

  test("defers heavy renders while collapsed and preserves file/diff DOM across unrelated snapshot refreshes", async () => {
    const shell = new AppShellView();
    const convRoot = document.createElement("div");
    convRoot.className = "conversation-screen";
    shell.mainSlot.append(convRoot);
    document.body.append(shell.root);

    let fileLoadCount = 0;
    let diffLoadCount = 0;

    const controller = new ThirdPaneController(shell, convRoot, {
      loadChangeDiff: async () => {
        diffLoadCount += 1;
        return { before: "a\n", after: "b\n", binary: false, truncated: false };
      },
      onApplyCheckpoint: async () => {},
      loadTextFile: async () => {
        fileLoadCount += 1;
        return { ok: true, content: "export const n = 1;\n" };
      },
      getDemoState: () => ({ values: {}, note: "" }),
      onSubmitDemoParams: async () => ({ enqueued: false }),
      onRevealFile: () => {},
      onSaveFile: () => {},
      onOpenUrl: () => {},
    });

    const snap = makeSnapshot();
    controller.updateSnapshot(snap);
    // Collapsed: overview/files/diff bodies are deferred
    assert.equal(fileLoadCount, 0);
    assert.equal(diffLoadCount, 0);
    assert.equal(shell.thirdPaneSlot.querySelectorAll(".tp-sum-sec").length, 0);

    // Open code file directly -> expands straight to Files tab and loads once
    controller.openFile("/repo/src/index.ts");
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(fileLoadCount, 1);
    const renderedCodeNode = shell.thirdPaneSlot.querySelector('[data-tp-view="files"] .tool-file-lines');
    const renderedRow = shell.thirdPaneSlot.querySelector('[data-tp-view="files"] .tp-list-row');
    assert.ok(renderedCodeNode);
    assert.ok(renderedRow);

    // Unrelated snapshot update (e.g. a new web reference arrives) must NOT re-read file or replace code DOM or row
    controller.updateSnapshot({
      ...snap,
      references: [
        ...snap.references,
        { id: "ref::2", url: "https://example.com/2", title: "Second", domain: "example.com" },
      ],
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(fileLoadCount, 1, "Unchanged code file must not re-fetch or flash Loading");
    assert.equal(
      shell.thirdPaneSlot.querySelector('[data-tp-view="files"] .tool-file-lines'),
      renderedCodeNode,
      "Code view DOM identity must be preserved",
    );
    assert.equal(
      shell.thirdPaneSlot.querySelector('[data-tp-view="files"] .tp-list-row'),
      renderedRow,
      "File row DOM identity must be preserved",
    );

    controller.destroy();
    shell.root.remove();
  });

  test("switchSession keeps an expanded third pane open, re-attaches dock, drops stale loads, and refreshes content", async () => {
    const shell = new AppShellView();
    const convA = document.createElement("div");
    convA.className = "conversation-screen";
    const convB = document.createElement("div");
    convB.className = "conversation-screen";
    shell.mainSlot.append(convA);
    document.body.append(shell.root);

    let resolveStaleFileA: ((v: { ok: true; content: string }) => void) | null = null;
    const unsubscribedBg: Array<string | undefined> = [];
    const stoppedSubagents: string[] = [];

    const controller = new ThirdPaneController(shell, convA, {
      sessionId: "sess-a",
      loadChangeDiff: async () => null,
      onApplyCheckpoint: async () => {},
      loadTextFile: () =>
        new Promise<{ ok: true; content: string }>((resolve) => {
          resolveStaleFileA = resolve;
        }),
      getDemoState: () => ({ values: {}, note: "" }),
      onSubmitDemoParams: async () => ({ enqueued: false }),
      onRevealFile: () => {},
      onSaveFile: () => {},
      onOpenUrl: () => {},
      onUnsubscribeBackgroundTaskLog: (taskId) => unsubscribedBg.push(taskId),
      onStopSubagent: async (id) => {
        stoppedSubagents.push(`a:${id}`);
      },
    });

    const snapA = makeSnapshot();
    controller.updateSnapshot(snapA);
    controller.openFile("/repo/src/index.ts");
    const paneRootNode = shell.thirdPaneSlot.firstElementChild;
    assert.equal(controller.isExpanded(), true);
    assert.equal(shell.thirdPaneSlot.classList.contains("is-open"), true);
    assert.ok(convA.querySelector(".tp-inline-dock"));

    // Switch to session B while still expanded on Files tab and file A load is still in flight
    shell.mainSlot.replaceChildren(convB);
    controller.switchSession(convB, {
      sessionId: "sess-b",
      loadChangeDiff: async () => null,
      onApplyCheckpoint: async () => {},
      loadTextFile: async (path) => ({ ok: true, content: `// session B: ${path}\n` }),
      getDemoState: () => ({ values: {}, note: "" }),
      onSubmitDemoParams: async () => ({ enqueued: false }),
      onRevealFile: () => {},
      onSaveFile: () => {},
      onOpenUrl: () => {},
      onUnsubscribeBackgroundTaskLog: (taskId) => unsubscribedBg.push(taskId),
      onStopSubagent: async (id) => {
        stoppedSubagents.push(`b:${id}`);
      },
    });

    // Third pane stays open with the exact same root node, dock moved to convB
    assert.equal(controller.isExpanded(), true);
    assert.equal(shell.thirdPaneSlot.classList.contains("is-open"), true);
    assert.equal(shell.thirdPaneSlot.firstElementChild, paneRootNode);
    assert.equal(convA.querySelector(".tp-inline-dock"), null);
    assert.ok(convB.querySelector(".tp-inline-dock"));
    assert.equal(convB.querySelector<HTMLElement>(".tp-inline-dock")!.hidden, true);
    // Still on Files tab while session B snapshot is pending
    assert.equal(
      shell.thirdPaneSlot.querySelector('[data-tp-tab="files"]')?.getAttribute("aria-selected"),
      "true",
    );
    assert.equal(
      shell.thirdPaneSlot.querySelector<HTMLButtonElement>('[data-tp-tab="files"]')?.hidden,
      false,
    );

    // Unrelated data arriving before B's snapshot must NOT kick Files back to Overview
    controller.updateBackgroundTasks([]);
    assert.equal(
      shell.thirdPaneSlot.querySelector('[data-tp-tab="files"]')?.getAttribute("aria-selected"),
      "true",
    );

    // Resolve stale file load from session A; it must not overwrite session B
    resolveStaleFileA?.({ ok: true, content: "// stale session A content\n" });

    // Session B snapshot arrives with its own file -> stays on Files and renders session B content
    const snapB: SessionArtifactsSnapshot = {
      ...snapA,
      sessionId: "sess-b",
      changes: [],
      changeTotals: { totalCount: 0, activeCount: 0, insertions: 0, deletions: 0 },
      codeFiles: [
        {
          id: "code::/repo/src/b.ts",
          path: "/repo/src/b.ts",
          relativePath: "src/b.ts",
          dir: "src/",
          name: "b.ts",
          kind: "code",
          source: "modified",
        },
      ],
      markdownDocs: [],
      images: [],
      demos: [],
      references: [],
    };
    controller.updateSnapshot(snapB);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(controller.isExpanded(), true);
    assert.equal(
      shell.thirdPaneSlot.querySelector('[data-tp-tab="files"]')?.getAttribute("aria-selected"),
      "true",
    );
    assert.match(
      shell.thirdPaneSlot.querySelector('[data-tp-view="files"] .tp-code-surface')?.textContent ?? "",
      /session B: \/repo\/src\/b\.ts/,
    );
    assert.doesNotMatch(
      shell.thirdPaneSlot.querySelector('[data-tp-view="files"] .tp-code-surface')?.textContent ?? "",
      /stale session A/,
    );

    // Switch to session C which has NO files -> stays open, falls back to Overview cleanly
    const convC = document.createElement("div");
    convC.className = "conversation-screen";
    shell.mainSlot.replaceChildren(convC);
    controller.switchSession(convC, {
      sessionId: "sess-c",
      loadChangeDiff: async () => null,
      onApplyCheckpoint: async () => {},
      loadTextFile: async () => ({ ok: true, content: "" }),
      getDemoState: () => ({ values: {}, note: "" }),
      onSubmitDemoParams: async () => ({ enqueued: false }),
      onRevealFile: () => {},
      onSaveFile: () => {},
      onOpenUrl: () => {},
    });
    assert.equal(controller.isExpanded(), true);
    assert.equal(shell.thirdPaneSlot.classList.contains("is-open"), true);
    controller.updateSnapshot({
      sessionId: "sess-c",
      workspacePath: "/repo",
      sessionRunning: false,
      changes: [],
      changeTotals: { totalCount: 0, activeCount: 0, insertions: 0, deletions: 0 },
      codeFiles: [],
      markdownDocs: [],
      images: [],
      demos: [],
      references: [],
    });
    assert.equal(
      shell.thirdPaneSlot.querySelector('[data-tp-tab="overview"]')?.getAttribute("aria-selected"),
      "true",
    );
    assert.equal(
      shell.thirdPaneSlot.querySelector<HTMLButtonElement>('[data-tp-tab="files"]')?.hidden,
      true,
    );
    assert.match(
      shell.thirdPaneSlot.querySelector('[data-tp-view="overview"]')?.textContent ?? "",
      /No session artifacts yet/,
    );

    // Collapsing and switching again keeps it collapsed and reveals dock on the new root
    controller.minimize();
    const convD = document.createElement("div");
    convD.className = "conversation-screen";
    shell.mainSlot.replaceChildren(convD);
    controller.switchSession(convD, {
      sessionId: "sess-d",
      loadChangeDiff: async () => null,
      onApplyCheckpoint: async () => {},
      loadTextFile: async () => ({ ok: true, content: "" }),
      getDemoState: () => ({ values: {}, note: "" }),
      onSubmitDemoParams: async () => ({ enqueued: false }),
      onRevealFile: () => {},
      onSaveFile: () => {},
      onOpenUrl: () => {},
    });
    assert.equal(controller.isExpanded(), false);
    assert.equal(shell.thirdPaneSlot.classList.contains("is-open"), false);
    assert.equal(convC.querySelector(".tp-inline-dock"), null);
    assert.equal(convD.querySelector<HTMLElement>(".tp-inline-dock")?.hidden, true);
    controller.updateSnapshot({ ...snapB, sessionId: "sess-d" });
    assert.equal(convD.querySelector<HTMLElement>(".tp-inline-dock")?.hidden, false);

    assert.deepEqual(unsubscribedBg, []);
    assert.deepEqual(stoppedSubagents, []);
    controller.destroy();
    shell.root.remove();
  });
});
