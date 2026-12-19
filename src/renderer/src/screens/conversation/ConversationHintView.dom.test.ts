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

type ConversationHintViewT =
  typeof import("./ConversationHintView.js")["ConversationHintView"];
let ConversationHintView: ConversationHintViewT;

before(async () => {
  ({ ConversationHintView } = await import("./ConversationHintView.js"));
});

test("starts hidden and ignores blank messages", () => {
  const hint = new ConversationHintView();
  assert.ok(hint.root.hidden);
  hint.show("   ");
  assert.ok(hint.root.hidden);
  hint.destroy();
});

test("shows transient text with optional spinner and auto-hides", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const hint = new ConversationHintView();
  document.body.append(hint.root);

  hint.show("Optimising prompt…", 600, { spinner: true });
  assert.equal(hint.root.hidden, false);
  assert.ok(hint.root.classList.contains("is-spinning"));
  assert.equal(
    hint.root.querySelector<HTMLElement>(".conversation-hint-text")!.textContent,
    "Optimising prompt…",
  );
  assert.equal(hint.root.title, "Optimising prompt…");

  mock.timers.tick(600);
  assert.ok(hint.root.hidden);
  assert.ok(!hint.root.classList.contains("is-spinning"));
  mock.timers.reset();
  hint.destroy();
});

test("subsequent show replaces previous text, spinner, and timer", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const hint = new ConversationHintView();

  hint.show("Optimising prompt…", 600, { spinner: true });
  mock.timers.tick(400);
  hint.show("Prompt optimised", 600);
  assert.equal(hint.root.hidden, false);
  assert.ok(!hint.root.classList.contains("is-spinning"));
  assert.equal(
    hint.root.querySelector<HTMLElement>(".conversation-hint-text")!.textContent,
    "Prompt optimised",
  );

  mock.timers.tick(300);
  assert.equal(hint.root.hidden, false, "old timer was cancelled");
  mock.timers.tick(300);
  assert.ok(hint.root.hidden, "new timer hides the hint");
  mock.timers.reset();
  hint.destroy();
});

test("destroy cancels pending timer and detaches DOM node", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const hint = new ConversationHintView();
  document.body.append(hint.root);
  hint.show("Context cleared", 600);
  assert.equal(hint.root.parentElement, document.body);

  hint.destroy();
  assert.equal(hint.root.parentElement, null);
  assert.ok(hint.root.hidden);
  mock.timers.tick(2000);
  mock.timers.reset();
});
