import assert from "node:assert/strict";
import Module from "node:module";
import { before, it } from "node:test";
import { parseHTML } from "linkedom";
import type { GraphValidation } from "../../../../agent/fsm/authoring/diagnostics.js";
(Module as unknown as {
  _extensions: Record<string, () => void>;
})._extensions[".css"] = () => {};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request.includes("?raw")) return "";
  if (request.endsWith(".svg")) return request;
  return originalLoad.call(this, request, parent, isMain);
};
const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  Element: dom.Element,
  localStorage: {
    getItem: () => null,
    setItem: () => {}
  },
  ResizeObserver: class {
    observe() {}
    disconnect() {}
  },
  requestAnimationFrame: () => 0,
  cancelAnimationFrame: () => {}
});
let GraphEditorView: typeof import("./GraphEditorView.js").GraphEditorView;
let GraphEditorAiBar: typeof import("./GraphEditorAiBar.js").GraphEditorAiBar;
let GraphsView: typeof import("../graphs/GraphsView.js").GraphsView;
before(async () => {
  ({
    GraphEditorView
  } = await import("./GraphEditorView.js"));
  ({
    GraphEditorAiBar
  } = await import("./GraphEditorAiBar.js"));
  ({
    GraphsView
  } = await import("../graphs/GraphsView.js"));
});
function validation(valid: boolean): GraphValidation {
  return {
    valid,
    fingerprint: "current",
    errors: valid ? 0 : 1,
    warnings: 0,
    scope: "Static validation",
    issues: valid ? [] : [{
      code: "ACTION_PREREQUISITE_MISSING",
      severity: "error",
      stage: "actions",
      path: "nodes[1].actions[2]",
      nodeId: "agent",
      actionId: "call",
      message: "Missing model window",
      suggestion: "Insert BuildModelWindow before CallModel."
    }]
  };
}
it("keeps invalid and draft graph switches disabled after busy-state refreshes", () => {
  const view = new GraphsView();
  view.setGraphs([{
    id: "invalid",
    name: "Needs repair",
    enabled: false,
    origin: "llm",
    updatedAt: 1,
    validation: validation(false)
  }, {
    id: "draft",
    name: "Draft",
    enabled: false,
    origin: "llm",
    updatedAt: 1,
    validation: validation(true),
    draftContextId: "editing"
  }, {
    id: "ready",
    name: "Ready",
    enabled: false,
    origin: "llm",
    updatedAt: 1,
    validation: validation(true)
  }]);
  view.setBusy(true);
  view.setBusy(false);
  const switches = [...view.root.querySelectorAll<HTMLInputElement>('input[role="switch"]')];
  assert.deepEqual(switches.map(input => input.disabled), [true, true, false]);
  assert.match(view.root.textContent!, /Needs fixes/);
  assert.ok(view.root.querySelector<HTMLButtonElement>(".graphs-row-main")?.disabled === false, "invalid graph remains openable for editing");
});
it("keeps Validate in the toolbar and gates draft commit without a status bar", () => {
  const view = new GraphEditorView();
  view.setDraftMode(true);
  view.setCommitEnabled(false);
  const buttons = [...view.root.querySelectorAll<HTMLButtonElement>("button")];
  const commit = buttons.find(button => button.textContent === "Commit draft")!;
  assert.equal(commit.hidden, false);
  assert.equal(commit.disabled, true);
  assert.equal(view.root.querySelector(".graph-editor-validation"), null);
  const validate = buttons.find(button => button.textContent === "Validate")!;
  assert.ok(validate.closest(".graph-editor-toolbar-end"));
  assert.equal(view.root.querySelector(".graph-editor-status"), null);
  let requested = 0;
  view.setCallbacks({ onValidate: () => requested++ });
  validate.click();
  assert.equal(requested, 1);
  view.setValidating(true);
  assert.equal(validate.disabled, true);
  view.setValidating(false);
  assert.equal(validate.disabled, false);
  view.setCommitEnabled(true);
  assert.equal(commit.disabled, false);
  view.setDraftMode(false);
  assert.equal(commit.hidden, true);
  view.destroy();
});
it("wires draggable-title dot-matrix and colorful icon on the Node Actions overlay", () => {
  const view = new GraphEditorView();
  const head = view.root.querySelector<HTMLElement>(".graph-editor-action-overlay-head");
  assert.ok(head, "action overlay header exists");
  assert.ok(head.classList.contains("draggable-title"), "uses shared draggable-title affordance");
  const iconImg = head.querySelector<HTMLImageElement>(".graph-editor-action-overlay-icon img");
  assert.ok(iconImg, "colorful icon img is mounted in the title bar");
  assert.equal(iconImg.width, 18);
  assert.equal(iconImg.height, 18);
  const closeBtn = head.querySelector<HTMLButtonElement>(".graph-editor-action-overlay-close");
  assert.ok(closeBtn, "aligned circular close button exists");
  view.setActionOverlay({
    nodeId: "think_1",
    nodeLabel: "Think & Plan",
    actions: [],
    selectedIndex: null,
    actionCatalog: [{ type: "NodeActionCallModel", label: "Call Model" }],
  });
  const title = head.querySelector<HTMLElement>(".graph-editor-action-overlay-title");
  assert.equal(title?.textContent, "Actions · Think & Plan");
  view.hideActionOverlay();
  assert.equal(view.root.querySelector<HTMLElement>(".graph-editor-action-overlay")?.hidden, true);
  view.destroy();
});
it("keeps targetNodeId without rendering a chip, exposes hover drag dots, and drags within canvas bounds", () => {
  const host = document.createElement("div");
  Object.defineProperty(host, "clientWidth", { value: 1000, configurable: true });
  Object.defineProperty(host, "clientHeight", { value: 700, configurable: true });
  host.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 1000, height: 700, right: 1000, bottom: 700, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  const bar = new GraphEditorAiBar({ onSubmit: () => {}, onStop: () => {} });
  host.append(bar.root);
  const stack = bar.getDockStackElement();
  stack.getBoundingClientRect = () =>
    ({ left: 270, top: 636, width: 460, height: 46, right: 730, bottom: 682, x: 270, y: 636, toJSON: () => ({}) }) as DOMRect;
  const surface = bar.root.querySelector<HTMLElement>(".graph-ai-drag-surface");
  const pill = bar.root.querySelector<HTMLElement>(".graph-ai-bar");
  const textarea = bar.root.querySelector<HTMLTextAreaElement>(".graph-ai-input");
  assert.ok(surface && surface.classList.contains("draggable-title"));
  assert.ok(pill && textarea);
  surface.getBoundingClientRect = stack.getBoundingClientRect;

  bar.setTargetNode("plan_step");
  assert.equal(bar.getTargetNodeId(), "plan_step");
  assert.equal(bar.root.querySelector(".graph-ai-chip"), null);
  assert.equal(bar.root.classList.contains("is-dragged"), false);
  assert.equal(stack.style.transform, "");

  const pointer = (type: string, clientX: number, clientY: number) =>
    Object.assign(new dom.Event(type, { bubbles: true, cancelable: true }), {
      button: 0,
      pointerId: 1,
      clientX,
      clientY,
    });

  // Hovering the pill surface lights up proximity drag dots; hovering textarea clears them and does not drag.
  pill.dispatchEvent(pointer("pointermove", 286, 642));
  assert.equal(surface.dataset.dragHot, "true");
  textarea.dispatchEvent(pointer("pointermove", 360, 658));
  assert.equal(surface.dataset.dragHot, "false");
  textarea.dispatchEvent(pointer("pointerdown", 360, 658));
  assert.equal(bar.root.classList.contains("is-dragged"), false);

  // Dragging from the non-interactive capsule edge updates clamped left/bottom and flips menu below near top.
  pill.dispatchEvent(pointer("pointerdown", 290, 642));
  assert.equal(pill.classList.contains("is-dragging"), true);
  assert.equal(surface.classList.contains("is-dragging"), true);
  pill.dispatchEvent(pointer("pointermove", 120, 90));
  assert.equal(bar.root.classList.contains("is-dragged"), true);
  assert.equal(bar.root.style.left, "100px");
  assert.equal(bar.root.style.bottom, "570px");
  assert.equal(pill.classList.contains("is-menu-below"), true);
  pill.dispatchEvent(pointer("pointerup", 120, 90));
  assert.equal(pill.classList.contains("is-dragging"), false);
  assert.equal(surface.classList.contains("is-dragging"), false);

  // An attached panel shares the stack and dragging its header moves the entire dock together.
  const panel = document.createElement("section");
  const panelHead = document.createElement("div");
  panel.append(panelHead);
  bar.attachPanel(panel);
  assert.equal(panel.parentElement, stack);
  let headDragging = false;
  bar.bindDragHandle(panelHead, {
    activeClassEl: panel,
    dragTitle: {
      setDragging(next) { headDragging = next; },
      syncSafeBand() {},
      destroy() {},
    },
  });
  stack.getBoundingClientRect = () =>
    ({ left: 100, top: 200, width: 460, height: 378, right: 560, bottom: 578, x: 100, y: 200, toJSON: () => ({}) }) as DOMRect;
  panelHead.dispatchEvent(pointer("pointerdown", 160, 214));
  assert.equal(headDragging, true);
  assert.equal(panel.classList.contains("is-dragging"), true);
  panelHead.dispatchEvent(pointer("pointermove", 240, 254));
  assert.equal(bar.root.style.left, "180px");
  assert.equal(bar.root.style.bottom, "82px");
  panelHead.dispatchEvent(pointer("pointerup", 240, 254));
  assert.equal(headDragging, false);
  assert.equal(panel.classList.contains("is-dragging"), false);
  bar.destroy();
});

it("collapses streaming reasoning deltas into a reusable ReasoningBlock inside GraphEditorAiTraceOverlay", async () => {
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancel = globalThis.cancelAnimationFrame;
  const prevHtmlEl = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const prevNode = (globalThis as { Node?: unknown }).Node;
  Object.assign(globalThis, {
    HTMLElement: dom.HTMLElement,
    Node: dom.Node,
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) as unknown as number,
    cancelAnimationFrame: (id: number) => clearTimeout(id),
  });
  const { GraphEditorAiTraceOverlay } = await import("./GraphEditorAiTraceOverlay.js");
  const trace = new GraphEditorAiTraceOverlay();
  try {
    document.body.append(trace.root);
    trace.beginRun();
    trace.applyStream({
      editorSessionId: "s1",
      kind: "delta",
      channel: "reasoning",
      text: "Inspecting nodes…",
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    const block = trace.root.querySelector<HTMLElement>(".graph-ai-dialog-tail-reasoning");
    assert.ok(block, "renders reasoning block container");
    assert.equal(block.classList.contains("conversation-reasoning"), true);
    assert.equal(block.dataset.mode, "streaming");
    assert.equal(block.classList.contains("is-open"), false);
    assert.equal(block.querySelector(".conversation-reasoning-cot")?.textContent, "Inspecting nodes…");

    // Expanding manually is preserved and reuses the same DOM node across subsequent deltas.
    block.querySelector<HTMLButtonElement>(".conversation-reasoning-toggle")?.click();
    assert.equal(block.classList.contains("is-open"), true);
    trace.applyStream({
      editorSessionId: "s1",
      kind: "delta",
      channel: "reasoning",
      text: " Done checking.",
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(trace.root.querySelector(".graph-ai-dialog-tail-reasoning"), block);
    assert.equal(block.classList.contains("is-open"), true);
    assert.equal(
      block.querySelector(".conversation-reasoning-cot")?.textContent,
      "Inspecting nodes… Done checking.",
    );

    // Transitioning to answer text finalizes the block out of streaming mode while keeping user's toggle state.
    trace.applyStream({
      editorSessionId: "s1",
      kind: "delta",
      channel: "text",
      text: "Updated the graph.",
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(trace.root.querySelector(".graph-ai-dialog-tail-reasoning"), block);
    assert.notEqual(block.dataset.mode, "streaming");
    assert.equal(block.classList.contains("is-open"), true);
    assert.ok(trace.root.querySelector(".graph-ai-dialog-tail"));
  } finally {
    trace.destroy();
    Object.assign(globalThis, {
      HTMLElement: prevHtmlEl,
      Node: prevNode,
      requestAnimationFrame: prevRaf,
      cancelAnimationFrame: prevCancel,
    });
  }
});
