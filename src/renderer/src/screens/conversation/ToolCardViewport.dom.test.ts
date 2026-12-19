import assert from "node:assert/strict";
import Module from "node:module";
import { afterEach, before, describe, it, mock } from "node:test";
import { parseHTML } from "linkedom";
import hljs from "highlight.js/lib/core";

(Module as unknown as { _extensions: Record<string, () => void> })
  ._extensions[".css"] = () => {};

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
  MutationObserver: dom.window.MutationObserver,
  requestAnimationFrame: () => 0,
  cancelAnimationFrame: () => {},
});

let cards: typeof import("./cards/virtualToolCard.js");
let reasoning: typeof import("./cards/ReasoningBlockView.js");
let createToolInvocationCard: typeof import("./cards/ToolInvocationCardView.js")["createToolInvocationCard"];
let updateStreamingWritePreviewCard: typeof import("./cards/streamingWritePreview.js")["updateStreamingWritePreviewCard"];
let ToolCardViewport: typeof import("./ToolCardViewport.js")["ToolCardViewport"];
let buildMessageRenderContext: typeof import("./buildMessageRenderContext.js")["buildMessageRenderContext"];
let createMessageView: typeof import("./message/MessageView.js")["createMessageView"];
let onCardDispose: typeof import("./cards/cardResources.js")["onCardDispose"];
const viewports: InstanceType<typeof ToolCardViewport>[] = [];

before(async () => {
  cards = await import("./cards/virtualToolCard.js");
  reasoning = await import("./cards/ReasoningBlockView.js");
  ({ createToolInvocationCard } = await import("./cards/ToolInvocationCardView.js"));
  ({ updateStreamingWritePreviewCard } = await import("./cards/streamingWritePreview.js"));
  ({ ToolCardViewport } = await import("./ToolCardViewport.js"));
  ({ buildMessageRenderContext } = await import("./buildMessageRenderContext.js"));
  ({ createMessageView } = await import("./message/MessageView.js"));
  ({ onCardDispose } = await import("./cards/cardResources.js"));
});

afterEach(() => {
  for (const viewport of viewports.splice(0)) viewport.destroy();
  document.body.replaceChildren();
  mock.restoreAll();
});

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const content = "const value = 1;";
function input(id: string, name = "write_file") {
  return {
    id, name, status: "done", argumentsRaw: "{}",
    arguments: { path: `/tmp/${id}.ts`, content, old_string: "old", new_string: content },
    result: { returnCode: 0, content: [{ type: "text", text: `Updated /tmp/${id}.ts` }] },
  };
}

function transcript(isParked?: (node: Node) => boolean) {
  const list = document.createElement("div");
  document.body.append(list);
  const viewport = new ToolCardViewport(list, list, isParked);
  viewports.push(viewport);
  return { list, viewport };
}

function openIds(list: HTMLElement) {
  return Array.from(list.querySelectorAll<HTMLElement>(".conversation-tool-slot"))
    .filter((slot) => cards.getVirtualToolCardOpen(slot))
    .map((slot) => slot.dataset.toolCallId);
}

describe("conversation code card budget", () => {
  it("stacks consecutive successful Patch and Write cards across assistant messages", async () => {
    const parked = document.createDocumentFragment();
    const { list } = transcript((node) => node.getRootNode() === parked);
    const flow = document.createElement("div");
    flow.className = "conversation-flow";
    list.append(flow);
    const patch = (id: string, counts: string, returnCode = 0) => ({
      ...input(id, "patch"),
      result: { returnCode, content: [{ type: "text", text: counts }] },
      initiallyCollapsed: true,
    });
    const append = (tool: Parameters<typeof createToolInvocationCard>[0]) => {
      const row = document.createElement("article");
      row.className = "conversation-msg-assistant";
      const body = document.createElement("div");
      body.className = "conversation-msg-body";
      const slot = createToolInvocationCard(tool);
      body.append(slot);
      row.append(body);
      flow.append(row);
      return slot;
    };

    const first = append(patch("first", "+12 −4"));
    const write = append({ ...input("write"), initiallyCollapsed: true });
    const last = append(patch("last", "+9 −2"));
    const failed = append(patch("failed", "+50 −40", 1));
    const trailing = append(patch("trailing", "+8 −2"));
    list.append(...["r1", "r2", "r3"].map((id) => createToolInvocationCard(input(id))));
    await flush();

    const stack = list.querySelector<HTMLButtonElement>(".conversation-tool-stack")!;
    assert.equal(list.querySelectorAll(".conversation-tool-stack").length, 1);
    assert.equal(stack.querySelector(".content-card-tool-name")?.textContent, "3 file changes");
    assert.equal(stack.querySelector(".content-card-tool-result-changes")?.textContent, "+21−6");
    assert.equal(first.dataset.toolStack, "hidden");
    assert.equal(failed.dataset.toolStack, undefined);
    assert.equal(trailing.dataset.toolStack, undefined);
    assert.deepEqual(openIds(list), ["r1", "r2", "r3"]);

    stack.click();
    assert.equal(stack.getAttribute("aria-expanded"), "true");
    assert.equal(write.dataset.toolStack, "row");
    assert.equal(last.dataset.toolStack, "last");
    const details = first.firstElementChild as HTMLDetailsElement;
    details.open = true;
    details.dispatchEvent(new dom.window.Event("toggle", { bubbles: true }));
    assert.deepEqual(openIds(list), ["first", "r2", "r3"]);

    const replacement = createToolInvocationCard(patch("first", "+13 −4"));
    cards.transferVirtualToolCardState(first, replacement);
    first.replaceWith(replacement);
    await flush();
    assert.equal(list.querySelector(".conversation-tool-stack"), stack);
    assert.deepEqual(openIds(list), ["first", "r2", "r3"]);
    assert.equal(stack.querySelector(".content-card-tool-result-changes")?.textContent, "+22−6");

    stack.click();
    assert.equal(replacement.dataset.toolStack, "hidden");
    assert.deepEqual(openIds(list), ["r2", "r3"]);

    stack.click();
    parked.append(flow);
    await flush();
    list.prepend(flow);
    await flush();
    assert.equal(list.querySelector(".conversation-tool-stack"), stack);
    assert.equal(stack.getAttribute("aria-expanded"), "true");
  });

  it("shares three slots across Patch/Write families and across turns on history load", () => {
    const cap = cards.MAX_EXPANDED_TOOL_CARDS;
    assert.equal(cap, 3, "Patch/Write expanded-card budget stays at three");
    const names = ["write_file", "patch", "append_file", "edit_file", "write_plan_doc", "patch", "write_file", "patch"];
    const messages = names.flatMap((name, i) => {
      const tool = input(`call-${i}`, name);
      return [
        { role: "user", parts: [{ type: "text", text: "Continue" }] },
        { role: "assistant", parts: [{ type: "tool_call", ...tool }] },
        { role: "tool", parts: [{ type: "tool_result", toolCallId: tool.id, ...tool.result }] },
      ];
    });
    const ctx = buildMessageRenderContext(messages, {
      revealLabel: "Reveal", onOpenFile() {}, onRevealFile() {},
    });
    const { list } = transcript();
    for (const message of messages) {
      const row = createMessageView(message, ctx);
      if (row) list.append(row);
    }
    assert.equal(list.querySelectorAll(".conversation-tool-slot").length, 8);
    assert.deepEqual(
      openIds(list),
      Array.from({ length: cap }, (_, i) => `call-${names.length - cap + i}`),
    );
    for (let i = 0; i < names.length - cap; i += 1) {
      assert.equal(list.querySelector(`[data-tool-call-id='call-${i}'] .content-card-tool-invocation-body`), null);
    }
  });

  it("never highlights older history, even during initial creation", () => {
    const highlight = mock.method(hljs, "highlight");
    const tools = Array.from({ length: 30 }, (_, i) => input(`write-${i}`));
    const messages = tools.flatMap((tool) => [
      { role: "assistant", parts: [{ type: "tool_call", ...tool }] },
      { role: "tool", parts: [{ type: "tool_result", toolCallId: tool.id, ...tool.result }] },
    ]);
    const ctx = buildMessageRenderContext(messages, {
      revealLabel: "Reveal", onOpenFile() {}, onRevealFile() {},
    });
    const { list } = transcript();
    for (const message of messages) {
      const row = createMessageView(message, ctx);
      if (row) list.append(row);
    }
    assert.equal(highlight.mock.callCount(), cards.MAX_EXPANDED_TOOL_CARDS);
    assert.equal(list.querySelectorAll(".tool-file-lines").length, cards.MAX_EXPANDED_TOOL_CARDS);
  });

  it("collapses oldest live cards, releases body work, and allows inspecting an old card within the budget", async () => {
    const { list } = transcript();
    const cap = cards.MAX_EXPANDED_TOOL_CARDS;
    const slots = Array.from({ length: cap }, (_, i) => createToolInvocationCard(input(`live-${i}`, i % 2 ? "patch" : "write_file")));
    list.append(...slots);
    await flush();
    let cleaned = 0;
    onCardDispose(slots[0]!.querySelector<HTMLElement>(".content-card-tool-invocation-body")!, () => { cleaned += 1; });
    list.append(createToolInvocationCard(input(`live-${cap}`, "patch")));
    await flush();
    assert.deepEqual(openIds(list), Array.from({ length: cap }, (_, i) => `live-${i + 1}`));
    assert.equal(cleaned, 1, "body cleanup runs when the overflowing card arrives");
    assert.equal(slots[0]!.querySelector(".content-card-tool-invocation-body"), null);

    const old = slots[0]!.firstElementChild as HTMLDetailsElement;
    old.open = true;
    old.dispatchEvent(new dom.window.Event("toggle", { bubbles: true }));
    assert.deepEqual(openIds(list), ["live-0", ...Array.from({ length: cap - 1 }, (_, i) => `live-${i + 2}`)]);
    assert.equal(list.querySelectorAll(".content-card-tool-invocation-body").length, cap);
  });

  it("does no rendering/highlighting for closed streaming chunks and reopens with the latest text", () => {
    const slot = createToolInvocationCard({
      ...input("stream"), result: undefined, status: "pending", previewContent: content,
    });
    cards.setVirtualToolCardOpen(slot, false);
    const highlight = mock.method(hljs, "highlight");
    for (let i = 0; i < 20; i += 1) {
      assert.equal(updateStreamingWritePreviewCard(slot, {
        name: "write_file", argumentsRaw: "{}",
        arguments: { path: "/tmp/latest.ts", content: `const latest = ${i};` },
        previewContent: `const latest = ${i};`,
      }), true);
    }
    assert.equal(highlight.mock.callCount(), 0);
    assert.equal(slot.querySelector(".content-card-tool-invocation-body"), null);
    assert.match(slot.textContent ?? "", /latest.ts/);
    cards.setVirtualToolCardOpen(slot, true);
    assert.match(slot.querySelector(".tool-file-lines")?.textContent ?? "", /const latest = 19;/);
    assert.equal(highlight.mock.callCount(), 1);
  });

  it("restores a closed offscreen card without rebuilding code and preserves its scroll state", () => {
    const slot = createToolInvocationCard(input("offscreen"));
    slot.querySelector<HTMLElement>(".tool-file-lines")!.scrollTop = 42;
    cards.setVirtualToolCardOpen(slot, false);
    cards.suspendVirtualToolCard(slot, 100);
    const highlight = mock.method(hljs, "highlight");
    cards.resumeVirtualToolCard(slot);
    assert.equal(highlight.mock.callCount(), 0);
    assert.equal(slot.querySelector(".content-card-tool-invocation-body"), null);
    cards.setVirtualToolCardOpen(slot, true);
    assert.equal(slot.querySelector<HTMLElement>(".tool-file-lines")!.scrollTop, 42);
  });

  it("applies the budget to suspended cards so scrolling back cannot reopen old content", async () => {
    const { list } = transcript();
    const cap = cards.MAX_EXPANDED_TOOL_CARDS;
    const slots = Array.from({ length: cap }, (_, i) => createToolInvocationCard(input(`suspended-${i}`)));
    list.append(...slots);
    await flush();
    cards.suspendVirtualToolCard(slots[0]!, 200);
    list.append(createToolInvocationCard(input("newest")));
    await flush();
    assert.equal(cards.getVirtualToolCardOpen(slots[0]!), false);
    cards.resumeVirtualToolCard(slots[0]!);
    assert.equal(slots[0]!.querySelector(".content-card-tool-invocation-body"), null);
    assert.equal(openIds(list).length, cap);
  });

  it("stacks collapsed Patch and Write cards across interspersed Thinking blocks and merges Thinking", async () => {
    const parked = document.createDocumentFragment();
    const { list } = transcript((node) => node.getRootNode() === parked);
    const flow = document.createElement("div");
    flow.className = "conversation-flow";
    list.append(flow);

    const makeRow = (...children: HTMLElement[]) => {
      const row = document.createElement("article");
      row.className = "conversation-msg conversation-msg-assistant";
      const body = document.createElement("div");
      body.className = "conversation-msg-body";
      body.append(...children);
      row.append(body);
      flow.append(row);
      return row;
    };

    const collapsedPatch = (id: string, counts: string) =>
      createToolInvocationCard({
        ...input(id, "patch"),
        result: { returnCode: 0, content: [{ type: "text", text: counts }] },
        initiallyCollapsed: true,
      });

    const leadingThought = reasoning.createReasoningBlock({
      text: "Inspect first.",
      mode: "collapsed",
      stats: { durationMs: 1000, tokenCount: 40 },
      toolRecords: [{ id: "r0", hint: "Read File a.ts", durationMs: 200 }],
    });
    makeRow(leadingThought);

    const first = collapsedPatch("p1", "+10 −2");
    makeRow(first);

    const midThoughtRow = reasoning.createReasoningBlock({
      text: "Run tests after first patch.",
      mode: "collapsed",
      stats: { durationMs: 2500, tokenCount: 60 },
      toolRecords: [{ id: "r1", hint: "Shell npm test", durationMs: 1200, failed: true }],
    });
    makeRow(midThoughtRow);

    const write = createToolInvocationCard({ ...input("w2"), initiallyCollapsed: true });
    makeRow(write);

    const directFlowThought = reasoning.createReasoningBlock({
      text: "Fix test failure.",
      mode: "collapsed",
      stats: { durationMs: 500, tokenCount: 20 },
      toolHints: ["Search useAuth"],
    });
    flow.append(directFlowThought);

    const inlineThought = reasoning.createReasoningBlock({
      text: "Final tweak.",
      mode: "collapsed",
      stats: { durationMs: 1000, tokenCount: 30 },
    });
    const last = collapsedPatch("p3", "+5 −1");
    makeRow(inlineThought, last);

    const trailingThought = reasoning.createReasoningBlock({
      text: "Trailing thought before open card.",
      mode: "collapsed",
      stats: { durationMs: 400, tokenCount: 10 },
    });
    makeRow(trailingThought);

    const openCard = createToolInvocationCard(input("open-1", "patch"));
    makeRow(openCard);
    await flush();

    const stacks = list.querySelectorAll<HTMLButtonElement>(".conversation-tool-stack");
    assert.equal(stacks.length, 1);
    const stack = stacks[0]!;
    assert.equal(stack.querySelector(".content-card-tool-name")?.textContent, "3 file changes");
    assert.equal(stack.querySelector(".content-card-tool-result-hint")?.textContent, "Patch · Write File");
    assert.equal(stack.querySelector(".content-card-tool-result-changes")?.textContent, "+15−3");

    const mergedBlocks = list.querySelectorAll<HTMLElement>(".conversation-tool-stack-reasoning");
    assert.equal(mergedBlocks.length, 1);
    const merged = mergedBlocks[0]!;
    assert.equal(merged.nextElementSibling, stack);
    assert.equal(merged.dataset.toolStackReasoning, "1");
    assert.equal(merged.dataset.turnReasoning, undefined);
    assert.equal(
      merged.querySelector(".conversation-reasoning-cot")?.textContent,
      "Inspect first.\n\nRun tests after first patch.\n\nFix test failure.\n\nFinal tweak.",
    );
    assert.match(merged.querySelector(".conversation-reasoning-meta")?.textContent ?? "", /5s/);
    assert.match(merged.querySelector(".conversation-reasoning-meta")?.textContent ?? "", /150 tokens/);
    const toolRows = Array.from(merged.querySelectorAll<HTMLElement>(".conversation-reasoning-toollog-row"));
    assert.equal(toolRows.length, 3);
    assert.equal(toolRows[1]!.classList.contains("is-failed"), true);

    assert.equal(leadingThought.dataset.toolStack, "hidden");
    assert.equal(midThoughtRow.dataset.toolStack, "hidden");
    assert.equal(directFlowThought.dataset.toolStack, "hidden");
    assert.equal(inlineThought.dataset.toolStack, "hidden");
    assert.equal(trailingThought.dataset.toolStack, undefined);

    merged.querySelector<HTMLButtonElement>(".conversation-reasoning-toggle")!.click();
    assert.equal(merged.classList.contains("is-open"), true);

    stack.click();
    assert.equal(first.dataset.toolStack, "row");
    assert.equal(first.dataset.toolStackJoin, "part");
    assert.equal(write.dataset.toolStack, "row");
    assert.equal(write.dataset.toolStackJoin, "msg");
    assert.equal(last.dataset.toolStack, "last");
    assert.equal(last.dataset.toolStackJoin, "msg");

    reasoning.upsertReasoningToolRecord(midThoughtRow, {
      id: "r1",
      hint: "Shell npm test",
      durationMs: 1800,
      failed: false,
    });
    await flush();
    assert.equal(list.querySelector(".conversation-tool-stack-reasoning"), merged);
    assert.equal(merged.classList.contains("is-open"), true);
    assert.equal(
      merged.querySelectorAll(".conversation-reasoning-toollog-row.is-failed").length,
      0,
    );

    parked.append(flow);
    await flush();
    list.prepend(flow);
    await flush();
    assert.equal(list.querySelector(".conversation-tool-stack"), stack);
    assert.equal(list.querySelector(".conversation-tool-stack-reasoning"), merged);
    assert.equal(merged.classList.contains("is-open"), true);
  });

  it("does not merge across streaming or user-expanded Thinking, and merges once settled", async () => {
    const { list } = transcript();
    const flow = document.createElement("div");
    flow.className = "conversation-flow";
    list.append(flow);

    const appendSlot = (id: string) => {
      const row = document.createElement("article");
      row.className = "conversation-msg conversation-msg-assistant";
      const body = document.createElement("div");
      body.className = "conversation-msg-body";
      const slot = createToolInvocationCard({ ...input(id, "patch"), initiallyCollapsed: true });
      body.append(slot);
      row.append(body);
      flow.append(row);
      return slot;
    };

    appendSlot("s1");
    const liveThought = reasoning.createReasoningBlock({ text: "Still thinking", mode: "streaming" });
    flow.append(liveThought);
    appendSlot("s2");
    await flush();

    assert.equal(list.querySelectorAll(".conversation-tool-stack").length, 0);
    assert.equal(liveThought.dataset.toolStack, undefined);

    reasoning.finalizeReasoningBlock(liveThought, { durationMs: 1200, tokenCount: 25 });
    await flush();

    assert.equal(list.querySelectorAll(".conversation-tool-stack").length, 1);
    assert.equal(list.querySelectorAll(".conversation-tool-stack-reasoning").length, 1);
    assert.equal(liveThought.dataset.toolStack, "hidden");

    const openThought = reasoning.createReasoningBlock({ text: "User reading this", mode: "expanded" });
    flow.append(openThought);
    const s3 = appendSlot("s3");
    await flush();

    assert.equal(s3.dataset.toolStack, undefined);
    assert.equal(openThought.dataset.toolStack, undefined);

    openThought.querySelector<HTMLButtonElement>(".conversation-reasoning-toggle")!.click();
    await flush();

    assert.equal(list.querySelectorAll(".conversation-tool-stack").length, 1);
    assert.equal(
      list.querySelector(".conversation-tool-stack .content-card-tool-name")?.textContent,
      "3 file changes",
    );
    assert.equal(openThought.dataset.toolStack, "hidden");
    assert.equal(
      list.querySelector(".conversation-tool-stack-reasoning .conversation-reasoning-cot")?.textContent,
      "Still thinking\n\nUser reading this",
    );
  });

  it("keeps leading Thinking untouched when no Thinking sits between stacked cards, and restores hidden Thinking when stack dissolves", async () => {
    const { list } = transcript();
    const flow = document.createElement("div");
    flow.className = "conversation-flow";
    list.append(flow);

    const makeRow = (child: HTMLElement) => {
      const row = document.createElement("article");
      row.className = "conversation-msg conversation-msg-assistant";
      const body = document.createElement("div");
      body.className = "conversation-msg-body";
      body.append(child);
      row.append(body);
      flow.append(row);
      return row;
    };

    const leading = reasoning.createReasoningBlock({ text: "Before stack", mode: "collapsed" });
    makeRow(leading);
    const r1 = makeRow(createToolInvocationCard({ ...input("c1", "patch"), initiallyCollapsed: true }));
    const r2 = makeRow(createToolInvocationCard({ ...input("c2", "write_file"), initiallyCollapsed: true }));
    await flush();

    assert.equal(list.querySelectorAll(".conversation-tool-stack").length, 1);
    assert.equal(list.querySelectorAll(".conversation-tool-stack-reasoning").length, 0);
    assert.equal(leading.dataset.toolStack, undefined);

    const mid = reasoning.createReasoningBlock({ text: "Between cards", mode: "collapsed" });
    const midRow = document.createElement("article");
    midRow.className = "conversation-msg conversation-msg-assistant";
    const midBody = document.createElement("div");
    midBody.className = "conversation-msg-body";
    midBody.append(mid);
    midRow.append(midBody);
    r1.after(midRow);
    await flush();

    assert.equal(list.querySelectorAll(".conversation-tool-stack-reasoning").length, 1);
    assert.equal(leading.dataset.toolStack, "hidden");
    assert.equal(mid.dataset.toolStack, "hidden");

    r2.remove();
    await flush();

    assert.equal(list.querySelectorAll(".conversation-tool-stack").length, 0);
    assert.equal(list.querySelectorAll(".conversation-tool-stack-reasoning").length, 0);
    assert.equal(leading.dataset.toolStack, undefined);
    assert.equal(mid.dataset.toolStack, undefined);
  });

  it("still breaks stacks on assistant prose and across turns", async () => {
    const { list } = transcript();
    const makeFlow = () => {
      const flow = document.createElement("div");
      flow.className = "conversation-flow";
      list.append(flow);
      return flow;
    };
    const appendIn = (flow: HTMLElement, child: HTMLElement) => {
      const row = document.createElement("article");
      row.className = "conversation-msg conversation-msg-assistant";
      const body = document.createElement("div");
      body.className = "conversation-msg-body";
      body.append(child);
      row.append(body);
      flow.append(row);
    };

    const flow1 = makeFlow();
    const s1 = createToolInvocationCard({ ...input("t1a", "patch"), initiallyCollapsed: true });
    appendIn(flow1, s1);
    const prose = document.createElement("div");
    prose.className = "message-part message-part-text";
    prose.textContent = "Explaining the change.";
    appendIn(flow1, prose);
    const s2 = createToolInvocationCard({ ...input("t1b", "patch"), initiallyCollapsed: true });
    appendIn(flow1, s2);

    const flow2 = makeFlow();
    const s3 = createToolInvocationCard({ ...input("t2a", "patch"), initiallyCollapsed: true });
    appendIn(flow2, s3);
    await flush();

    assert.equal(list.querySelectorAll(".conversation-tool-stack").length, 0);
    assert.equal(s1.dataset.toolStack, undefined);
    assert.equal(s2.dataset.toolStack, undefined);
    assert.equal(s3.dataset.toolStack, undefined);
  });
});
