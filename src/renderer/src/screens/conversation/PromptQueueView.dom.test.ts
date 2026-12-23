import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import test from "node:test";
import { parseHTML } from "linkedom";
import type { PromptQueueItem } from "./PromptQueueView.js";
import { buildDemoAnnotationMessage } from "../../../../session/demoAnnotations.js";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, { document: dom.document, window: dom.window });

let PromptQueueView: typeof import("./PromptQueueView.js").PromptQueueView;
test.before(async () => {
  ({ PromptQueueView } = await import("./PromptQueueView.js"));
});

const item = (id: string, text = id): PromptQueueItem => ({
  id, text, attachments: [], mode: "deferred",
});

test("collapsing keeps the count and next prompt available across queue snapshots", () => {
  const view = new PromptQueueView();
  view.setItems([item("first"), item("second")]);
  const toggle = view.root.querySelector<HTMLButtonElement>(".prompt-queue-toggle")!;
  const controlledId = toggle.getAttribute("aria-controls");
  toggle.click();
  assert.equal(view.isOpen(), true);
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(view.root.querySelector<HTMLElement>(".prompt-queue-list")!.inert, true);
  assert.equal(view.root.querySelector<HTMLElement>(".prompt-queue-next")!.hidden, false);
  assert.equal(view.root.querySelector(".prompt-queue-next span")!.textContent, "first");

  view.setItems([item("second"), item("third"), item("fourth")]);
  const updatedToggle = view.root.querySelector<HTMLButtonElement>(".prompt-queue-toggle")!;
  assert.equal(updatedToggle.getAttribute("aria-controls"), controlledId);
  assert.equal(updatedToggle.getAttribute("aria-expanded"), "false");
  assert.equal(view.root.querySelector(".prompt-queue-head-count")!.textContent, "· 3");
  assert.equal(view.root.querySelector(".prompt-queue-next span")!.textContent, "second");
  updatedToggle.click();
  assert.equal(updatedToggle.getAttribute("aria-expanded"), "true");
  assert.equal(view.root.querySelector<HTMLElement>(".prompt-queue-list")!.inert, false);
  assert.equal(view.root.querySelector<HTMLElement>(".prompt-queue-next")!.hidden, true);
  assert.equal(view.root.querySelectorAll(".prompt-queue-row").length, 3);
  view.destroy();
});

test("a new queue expands even when it arrives during the old queue's exit", () => {
  const view = new PromptQueueView();
  view.setItems([item("old")]);
  view.root.querySelector<HTMLButtonElement>(".prompt-queue-toggle")!.click();
  view.setItems([]);
  view.setItems([item("new")]);
  assert.equal(view.isOpen(), true);
  assert.equal(view.root.hidden, false);
  assert.equal(view.root.querySelector(".prompt-queue-toggle")!.getAttribute("aria-expanded"), "true");
  assert.equal(view.root.querySelector(".prompt-queue-row-text")!.textContent, "new");
  view.destroy();
});

test("collapsing an inline edit commits once and keeps queue actions intact", () => {
  const view = new PromptQueueView();
  const updates: Array<[string, string]> = [];
  const removals: string[] = [];
  view.setHandlers({
    onUpdateText: (id, text) => updates.push([id, text]),
    onRemove: (id) => removals.push(id),
    onMoveToFront: () => {}, onPromote: () => {}, onDefer: () => {},
  });
  view.setItems([item("edit")]);
  view.root.querySelector<HTMLButtonElement>(".prompt-queue-row-text")!.click();
  const editor = view.root.querySelector<HTMLTextAreaElement>(".prompt-queue-edit")!;
  editor.setSelectionRange = () => {};
  editor.value = "Updated instructions";
  view.root.querySelector<HTMLButtonElement>(".prompt-queue-toggle")!.click();
  assert.deepEqual(updates, [["edit", "Updated instructions"]]);
  assert.equal(view.root.querySelector(".prompt-queue-toggle")!.getAttribute("aria-expanded"), "false");
  view.root.querySelector<HTMLButtonElement>(".prompt-queue-toggle")!.click();
  view.root.querySelector<HTMLButtonElement>(".is-remove")!.click();
  assert.deepEqual(removals, ["edit"]);
  view.destroy();
});

test("a queued demo confirm shows the summary label, never the raw marker/JSON", () => {
  const view = new PromptQueueView();
  const wire = [
    "Demo confirmed [demo:call-1]:",
    "```json",
    '{"count":7,"dense":true}',
    "```",
  ].join("\n");
  view.setItems([item("demo", wire)]);
  assert.equal(
    view.root.querySelector(".prompt-queue-row-text")!.textContent,
    "Demo confirmed · 2 params",
  );
  view.root.querySelector<HTMLButtonElement>(".prompt-queue-toggle")!.click();
  assert.equal(
    view.root.querySelector(".prompt-queue-next span")!.textContent,
    "Demo confirmed · 2 params",
  );
  view.destroy();
});

test("a queued demo annotation shows a clean summary label, never the raw marker/JSON", () => {
  const view = new PromptQueueView();
  const baseArgs = {
    toolCallId: "call-9",
    title: "Usage Overview",
    path: "/ws/demos/usage/index.html",
    screenshots: [],
    annotations: [
      { number: 1, kind: "element" as const, selector: ".cta", rect: { x: 1, y: 2, w: 30, h: 20 }, comment: "Larger font" },
      { number: 2, kind: "region" as const, selector: "(region)", rect: { x: 4, y: 5, w: 40, h: 30 }, comment: "(referenced)" },
    ],
  };
  const wireOnly = buildDemoAnnotationMessage(baseArgs);
  const wireWithText = buildDemoAnnotationMessage({ ...baseArgs, userText: "Please tweak these." });

  view.setItems([item("anno-1", wireOnly), item("anno-2", wireWithText)]);
  const texts = [...view.root.querySelectorAll(".prompt-queue-row-text")].map(
    (el) => el.textContent,
  );
  assert.deepEqual(texts, [
    "Demo annotations · 2 items",
    "Please tweak these.",
  ]);
  view.destroy();
});

test("prompt-queue.css keeps left and right row insets symmetric with or without a scrollbar", () => {
  const css = readFileSync(new URL("./prompt-queue.css", import.meta.url), "utf8");
  const rule = (selector: string): string => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = new RegExp(`(^|\\n)${escaped}\\s*\\{([\\s\\S]*?)\\}`).exec(css);
    assert.ok(match, `missing rule ${selector}`);
    return match[2] ?? "";
  };

  const box = rule(".prompt-queue-box");
  assert.match(box, /padding:\s*6px 0 8px;/);

  const rows = rule(".prompt-queue-rows");
  assert.doesNotMatch(rows, /scrollbar-gutter:\s*stable/, "must not reserve an empty right gutter");
  assert.match(rows, /padding-left:\s*8px;/);

  const row = rule(".prompt-queue-row");
  assert.match(row, /margin-right:\s*max\(0px,\s*8px - var\(--prompt-queue-scrollbar-width,\s*0px\)\);/);

  const head = rule(".prompt-queue-head");
  assert.match(head, /padding:\s*0 14px 3px;/);
  assert.match(head, /padding-right:\s*calc\(14px \+ max\(0px,\s*var\(--prompt-queue-scrollbar-width,\s*0px\) - 8px\)\);/);
});

test("syncs and clears --prompt-queue-scrollbar-width across show and hide", () => {
  const view = new PromptQueueView();
  view.setItems([item("first")]);
  assert.equal(view.root.style.getPropertyValue("--prompt-queue-scrollbar-width"), "0px");
  view.setItems([]);
  assert.equal(view.root.style.getPropertyValue("--prompt-queue-scrollbar-width"), "");
  view.destroy();
});
