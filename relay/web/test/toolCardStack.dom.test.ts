import { parseHTML } from "linkedom";
import test from "node:test";
import assert from "node:assert/strict";

const dom = parseHTML("<!doctype html><html><body></body></html>");
(Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
  Event: dom.window.Event,
  HTMLDetailsElement: class HTMLDetailsElement extends dom.HTMLElement {},
}));

const { ChatLiveStream, renderChatStream } = await import("../src/chat.js");
import type { Session, StreamEvent } from "../src/types.js";

const diffJson = JSON.stringify({
  lines: [
    { kind: "equal", text: "keep", oldLine: 1, newLine: 1 },
    { kind: "del", text: "old line", oldLine: 2 },
    { kind: "add", text: "new line", newLine: 2 },
  ],
});

const patchArgs = {
  mode: "patch",
  patch: "*** Begin Patch\n*** Update File: a.ts\n@@\n-old line\n+new line\n*** End Patch",
};

const patchPart = (id: string) => ({
  type: "tool_call",
  id,
  name: "patch",
  status: "done",
  arguments: patchArgs,
  argumentsRaw: "",
});

const writePart = (id: string) => ({
  type: "tool_call",
  id,
  name: "write_file",
  status: "done",
  arguments: { path: "src/b.ts", content: "export const b = 2;\n" },
  argumentsRaw: "",
});

const okResult = (callId: string, extra: Array<Record<string, string>> = []) => ({
  type: "tool_result",
  toolCallId: callId,
  returnCode: 0,
  executionSummary: "ok",
  content: [{ type: "text", text: "done" }, ...extra],
});

const diff = [{ type: "text", id: "file_diff", text: diffJson }];

/** Three consecutive cards inside one assistant message. */
function adjacentRunSession(): Session {
  return {
    id: "s1",
    title: "adjacent",
    status: "done",
    messages: [
      { id: "m0", role: "user", createdAt: 1, parts: [{ type: "text", text: "fix the file" }] },
      {
        id: "m1",
        role: "assistant",
        createdAt: 2,
        parts: [
          { type: "reasoning", text: "Thinking before the edits." },
          patchPart("c1"),
          patchPart("c2"),
          writePart("c3"),
        ],
      },
      {
        id: "m2",
        role: "tool",
        createdAt: 3,
        parts: [okResult("c1", diff), okResult("c2", diff), okResult("c3")],
      },
    ],
  } as unknown as Session;
}

/** One patch per assistant message, a thinking block between them. */
function alternatingSession(): Session {
  return {
    id: "s2",
    title: "alternating",
    status: "done",
    messages: [
      { id: "m0", role: "user", createdAt: 1, parts: [{ type: "text", text: "fix the file" }] },
      { id: "m1", role: "assistant", createdAt: 2, parts: [{ type: "reasoning", text: "First thought." }, patchPart("c1")] },
      { id: "m2", role: "tool", createdAt: 3, parts: [okResult("c1", diff)] },
      { id: "m3", role: "assistant", createdAt: 4, parts: [{ type: "reasoning", text: "Second thought." }, patchPart("c2")] },
      { id: "m4", role: "tool", createdAt: 5, parts: [okResult("c2", diff)] },
    ],
  } as unknown as Session;
}

test("consecutive write/patch cards collapse into one stacked row", () => {
  const flow = renderChatStream(adjacentRunSession());
  const stacks = flow.querySelectorAll(".conversation-tool-stack");
  assert.equal(stacks.length, 1, "one merged row for the run");
  assert.equal(
    stacks[0]!.querySelector(".content-card-tool-name")?.textContent,
    "3 file changes",
  );
  assert.match(
    stacks[0]!.querySelector(".content-card-tool-result-hint")?.textContent ?? "",
    /Patch[\s\S]*Write file/,
    "the hint names both tool families",
  );
  assert.match(
    stacks[0]!.querySelector(".content-card-tool-result-changes")?.textContent ?? "",
    /\+2[\s\S]*−2/,
    "line counts are summed across members",
  );

  const slots = [...flow.querySelectorAll<HTMLElement>(".conversation-tool-slot")];
  assert.deepEqual(
    slots.map((slot) => slot.dataset.toolStack),
    ["hidden", "hidden", "hidden"],
    "collapsed by default",
  );
  assert.equal(flow.querySelectorAll(".content-card-tool-invocation").length, 3, "cards stay mounted");
});

test("expanding the stacked row reveals its member cards", () => {
  const flow = renderChatStream(adjacentRunSession());
  const button = flow.querySelector<HTMLElement>(".conversation-tool-stack")!;
  button.dispatchEvent(new dom.window.Event("click"));
  const slots = [...flow.querySelectorAll<HTMLElement>(".conversation-tool-slot")];
  assert.deepEqual(
    slots.map((slot) => slot.dataset.toolStack),
    ["row", "row", "last"],
  );
  assert.equal(button.getAttribute("aria-expanded"), "true");
  button.dispatchEvent(new dom.window.Event("click"));
  assert.equal(slots[0]!.dataset.toolStack, "hidden", "collapses again");
});

test("thinking blocks between stacked cards merge into one block", () => {
  const flow = renderChatStream(alternatingSession());
  assert.equal(flow.querySelectorAll(".conversation-tool-stack").length, 1);
  const visible = [...flow.querySelectorAll<HTMLElement>(".conversation-reasoning")]
    .filter((block) => block.dataset.toolStack !== "hidden");
  const originals = [...flow.querySelectorAll<HTMLElement>(".conversation-reasoning")]
    .filter((block) => block.dataset.toolStack === "hidden");
  assert.equal(visible.length, 1, "one merged block remains visible");
  assert.equal(originals.length, 2, "both source blocks are hidden");
  const merged = visible.find((block) => block.classList.contains("conversation-tool-stack-reasoning"));
  assert.ok(merged, "a dedicated merged block is created");
  assert.equal(
    merged!.querySelector(".conversation-reasoning-cot")?.textContent,
    "First thought.\n\nSecond thought.",
  );
  assert.equal(merged!.dataset.toolStackReasoning, "1");
});

test("a lone write/patch card never becomes a stack", () => {
  const session = {
    id: "s3",
    title: "single",
    status: "done",
    messages: [
      { id: "m1", role: "assistant", createdAt: 1, parts: [patchPart("c1")] },
      { id: "m2", role: "tool", createdAt: 2, parts: [okResult("c1", diff)] },
    ],
  } as unknown as Session;
  const flow = renderChatStream(session);
  assert.equal(flow.querySelectorAll(".conversation-tool-stack").length, 0);
  const slot = flow.querySelector<HTMLElement>(".conversation-tool-slot")!;
  assert.equal(slot.dataset.toolStack, undefined);
});

test("a failed patch never joins the stack", () => {
  const session = {
    id: "s4",
    title: "failure",
    status: "done",
    messages: [
      {
        id: "m1",
        role: "assistant",
        createdAt: 1,
        parts: [patchPart("c1"), patchPart("c2"), patchPart("c3")],
      },
      {
        id: "m2",
        role: "tool",
        createdAt: 2,
        parts: [
          okResult("c1", diff),
          { type: "tool_result", toolCallId: "c2", returnCode: 1, executionSummary: "failed", content: [{ type: "text", text: "boom" }] },
          okResult("c3", diff),
        ],
      },
    ],
  } as unknown as Session;
  const flow = renderChatStream(session);
  const slots = [...flow.querySelectorAll<HTMLElement>(".conversation-tool-slot")];
  assert.equal(slots[1]!.dataset.toolStack, undefined, "the failed card stays on its own");
  assert.equal(flow.querySelectorAll(".conversation-tool-stack").length, 0, "no stack spans the failure");
});

test("live run stacks the cards once their results land", () => {
  const flow = document.createElement("div");
  const scroller = document.createElement("div");
  scroller.append(flow);
  document.body.append(scroller);
  const stream = new ChatLiveStream(flow, scroller);

  stream.apply({ type: "reasoning_delta", text: "Live first thought." } as StreamEvent);
  stream.apply({ type: "tool_call", id: "c1", name: "patch", arguments: patchArgs, argumentsRaw: "" } as StreamEvent);
  stream.apply({ type: "reasoning_delta", text: " Live second thought." } as StreamEvent);
  stream.apply({ type: "tool_call", id: "c2", name: "patch", arguments: patchArgs, argumentsRaw: "" } as StreamEvent);

  stream.refreshToolCards({
    id: "s5",
    title: "live",
    status: "running",
    messages: [
      { role: "assistant", parts: [patchPart("c1"), patchPart("c2")] },
      { role: "tool", parts: [okResult("c1", diff), okResult("c2", diff)] },
    ],
  } as unknown as Session);

  const stacks = flow.querySelectorAll(".conversation-tool-stack");
  assert.equal(stacks.length, 1, "live cards collapse into one row");
  assert.equal(stacks[0]!.querySelector(".content-card-tool-name")?.textContent, "2 file changes");
  assert.deepEqual(
    [...flow.querySelectorAll<HTMLElement>(".conversation-tool-slot")].map((slot) => slot.dataset.toolStack),
    ["hidden", "hidden"],
  );

  stream.finish();
  assert.equal(
    [...flow.querySelectorAll<HTMLElement>(".conversation-reasoning")]
      .filter((block) => block.dataset.toolStack !== "hidden").length,
    1,
    "the turn keeps one visible thinking block",
  );
  stream.destroy();
});
