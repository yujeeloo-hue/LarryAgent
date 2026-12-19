import assert from "node:assert/strict";
import { before, mock, test } from "node:test";
import { parseHTML } from "linkedom";

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  window: dom.window,
  document: dom.document,
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
});

type EditorStatusPillControllerT =
  typeof import("./editorStatusPill.js")["EditorStatusPillController"];
type EditorStatusSnapshotT =
  import("./editorStatusPill.js")["EditorStatusSnapshot"];
let EditorStatusPillController: EditorStatusPillControllerT;

before(async () => {
  ({ EditorStatusPillController } = await import("./editorStatusPill.js"));
});

function snapshot(
  overrides: Partial<EditorStatusSnapshotT> = {},
): EditorStatusSnapshotT {
  return {
    running: false,
    progressText: "",
    ...overrides,
  };
}

function makeStatusPill() {
  const pill = new EditorStatusPillController();
  const host = document.createElement("div");
  pill.mount(host);
  const root = host.querySelector<HTMLElement>(".devmode-ctxpill")!;
  return { pill, root, host };
}

function fireAnimationEnd(root: HTMLElement): void {
  const end = new dom.window.Event("animationend", { bubbles: true });
  Object.defineProperty(end, "animationName", {
    value: "devmode-ctxpill-leave",
  });
  root.dispatchEvent(end);
}

function pillText(root: HTMLElement): string {
  return root.querySelector<HTMLElement>(".ctxpill-text")!.textContent ?? "";
}

test("editor status pill: spinner + progress text, gated by chat collapse", () => {
  const { pill, root } = makeStatusPill();
  assert.ok(root.hidden);

  pill.update(snapshot({ running: true, progressText: "read_file main.ts" }));
  assert.equal(root.hidden, false);
  assert.ok(root.classList.contains("is-status"));
  assert.ok(root.classList.contains("is-running"));
  assert.equal(pillText(root), "read_file main.ts");

  pill.setGate(false);
  assert.ok(root.hidden);
  pill.setGate(true);
  assert.equal(root.hidden, false);

  pill.reset();
  assert.ok(root.hidden);
  pill.destroy();
});

test("doneFade: turn end dwells on Done, then leaves via the animation", () => {
  const { pill, root } = makeStatusPill();
  mock.timers.enable({ apis: ["setTimeout"] });
  pill.update(snapshot({ running: true, progressText: "Editing a.ts" }));
  assert.ok(!root.hidden && root.classList.contains("is-status"));

  pill.update(snapshot({ running: false, progressText: "" }));
  assert.ok(!root.hidden, "dwell keeps the strip visible");
  assert.ok(root.classList.contains("is-done"), "done state is set");
  assert.ok(!root.classList.contains("is-leaving"), "still dwelling");
  assert.ok(root.querySelector(".ctxpill-check") !== null, "check badge exists");
  assert.equal(pillText(root), "Done");

  mock.timers.tick(3000);
  assert.ok(root.classList.contains("is-leaving"), "3s → leave animation");

  fireAnimationEnd(root);
  assert.ok(root.hidden, "animationend hides the strip");
  assert.ok(!root.classList.contains("is-done"));
  mock.timers.reset();
  pill.destroy();
});

test("doneFade: a new turn during the dwell cancels it cleanly", () => {
  const { pill, root } = makeStatusPill();
  mock.timers.enable({ apis: ["setTimeout"] });
  pill.update(snapshot({ running: true, progressText: "step 1" }));
  pill.update(snapshot({ running: false, progressText: "" }));
  assert.ok(root.classList.contains("is-done"));

  pill.update(snapshot({ running: true, progressText: "step 2" }));
  assert.ok(!root.classList.contains("is-done"), "dwell cancelled");
  assert.ok(!root.classList.contains("is-leaving"));
  assert.equal(pillText(root), "step 2");
  mock.timers.tick(4000);
  assert.ok(!root.hidden && !root.classList.contains("is-leaving"));
  mock.timers.reset();
  pill.destroy();
});

test("doneFade: gate-off (chat pane expanded) yanks the strip immediately", () => {
  const { pill, root } = makeStatusPill();
  mock.timers.enable({ apis: ["setTimeout"] });
  pill.update(snapshot({ running: true, progressText: "work" }));
  pill.update(snapshot({ running: false, progressText: "" }));
  assert.ok(root.classList.contains("is-done"));

  pill.setGate(false);
  assert.ok(root.hidden, "gate-off hides without lingering on Done");
  assert.ok(!root.classList.contains("is-done"));
  mock.timers.reset();
  pill.destroy();
});

test("doneFade: idle re-renders after turn end cannot yank the dwell", () => {
  const { pill, root } = makeStatusPill();
  mock.timers.enable({ apis: ["setTimeout"] });
  pill.update(snapshot({ running: true, progressText: "work" }));
  pill.update(snapshot({ running: false, progressText: "" }));
  assert.ok(root.classList.contains("is-done"));

  pill.update(snapshot({ running: false, progressText: "" }));
  assert.ok(!root.hidden, "dwell survives trailing idle snapshots");
  assert.ok(root.classList.contains("is-done"));
  assert.equal(pillText(root), "Done");

  mock.timers.tick(3000);
  assert.ok(root.classList.contains("is-leaving"));
  fireAnimationEnd(root);
  assert.ok(root.hidden);
  mock.timers.reset();
  pill.destroy();
});

test("doneFade: finished leave strips is-leaving so the next turn is visible", () => {
  const { pill, root } = makeStatusPill();
  mock.timers.enable({ apis: ["setTimeout"] });
  pill.update(snapshot({ running: true, progressText: "work" }));
  pill.update(snapshot({ running: false, progressText: "" }));
  mock.timers.tick(3000);
  assert.ok(root.classList.contains("is-leaving"));
  fireAnimationEnd(root);
  assert.ok(root.hidden);
  assert.ok(!root.classList.contains("is-leaving"), "leave class stripped");

  pill.update(snapshot({ running: true, progressText: "round two" }));
  assert.ok(!root.hidden, "second turn shows the strip");
  assert.ok(!root.classList.contains("is-leaving"));
  assert.ok(!root.classList.contains("is-done"));
  mock.timers.reset();
  pill.destroy();
});

test("notice: snapshots during a notice are swallowed; expiry recomputes", () => {
  const { pill, root } = makeStatusPill();
  mock.timers.enable({ apis: ["setTimeout"] });
  pill.update(snapshot({ running: true, progressText: "step 1" }));
  assert.equal(pillText(root), "step 1");

  pill.showNotice("build started", 600);
  pill.update(snapshot({ running: true, progressText: "step 2" }));
  assert.equal(pillText(root), "build started", "mid-notice snapshot is swallowed");

  mock.timers.tick(600);
  assert.equal(pillText(root), "step 2", "expiry recomputes from latest snapshot");
  assert.ok(root.classList.contains("is-running"), "running state restored");
  mock.timers.reset();
  pill.destroy();
});

test("notice: spinner flag drives is-running without a running turn", () => {
  const { pill, root } = makeStatusPill();
  mock.timers.enable({ apis: ["setTimeout"] });

  pill.showNotice("Optimising prompt…", 600, { spinner: true });
  assert.ok(!root.hidden);
  assert.ok(root.classList.contains("is-running"));
  assert.ok(root.classList.contains("is-notice"));

  mock.timers.tick(600);
  assert.ok(root.hidden);
  assert.ok(!root.classList.contains("is-running"));
  mock.timers.reset();
  pill.destroy();
});

test("notice: gate-off hides the mirrored notice; gate-on brings it back", () => {
  const { pill, root } = makeStatusPill();
  mock.timers.enable({ apis: ["setTimeout"] });
  pill.setGate(false);
  pill.showNotice("build started", 600);
  assert.ok(root.hidden, "gated strip stays hidden");

  pill.setGate(true);
  assert.ok(!root.hidden, "notice survives the gate flip");
  assert.ok(root.classList.contains("is-notice"));
  mock.timers.reset();
  pill.destroy();
});

test("notice: reset clears an in-flight notice and empty text is ignored", () => {
  const { pill, root } = makeStatusPill();
  mock.timers.enable({ apis: ["setTimeout"] });
  pill.showNotice("   ");
  assert.ok(root.hidden);

  pill.showNotice("build started", 600);
  assert.ok(!root.hidden);
  pill.reset();
  assert.ok(root.hidden);
  assert.ok(!root.classList.contains("is-notice"));
  mock.timers.tick(5000);
  assert.ok(root.hidden);
  mock.timers.reset();
  pill.destroy();
});

test("destroy removes element from host", () => {
  const { pill, host } = makeStatusPill();
  assert.equal(host.querySelectorAll(".devmode-ctxpill").length, 1);
  pill.destroy();
  assert.equal(host.querySelectorAll(".devmode-ctxpill").length, 0);
});
