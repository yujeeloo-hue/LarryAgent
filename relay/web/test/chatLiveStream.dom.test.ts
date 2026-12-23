import { parseHTML } from "linkedom";
import test from "node:test";
import assert from "node:assert/strict";

const dom = parseHTML("<!doctype html><html><body></body></html>");
(Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
  HTMLDetailsElement: class HTMLDetailsElement extends dom.HTMLElement {},
}));

const { ChatLiveStream, renderChatStream } = await import("../src/chat.js");
import type { Session, StreamEvent } from "../src/types.js";

function live(): { stream: InstanceType<typeof ChatLiveStream>; flow: HTMLElement } {
  const flow = document.createElement("div");
  const scroller = document.createElement("div");
  scroller.append(flow);
  document.body.append(scroller);
  return { stream: new ChatLiveStream(flow, scroller), flow };
}

const delta = (type: "reasoning_delta" | "text_delta", text: string) => ({ type, text }) as StreamEvent;
const cardCall = (id: string) => ({
  type: "tool_call",
  id,
  name: "write_file",
  arguments: { path: "out/report.md", content: "hello" },
  argumentsRaw: "",
}) as StreamEvent;
const shellCall = (id: string) => ({
  type: "tool_call",
  id,
  name: "run_shell",
  arguments: { command: "npm test" },
  argumentsRaw: "",
}) as StreamEvent;
const replyDelta = (text: string) => delta("text_delta", `${text}\n\nMore detail follows.`);

test("reply text paints in place; hidden tools take their own Thinking blocks", () => {
  const { stream, flow } = live();
  stream.apply(delta("reasoning_delta", "first thought"));
  stream.apply(delta("text_delta", "running the tests"));
  stream.apply(shellCall("t0"));
  stream.apply(delta("reasoning_delta", " then more"));
  let blocks = [...flow.querySelectorAll(".conversation-reasoning")];
  assert.equal(blocks.length, 2, "hidden tool after painted text opens its own block");
  assert.equal(flow.querySelectorAll(".content-card-tool-invocation").length, 0, "plain shell call paints no card");
  assert.match(
    blocks[1]!.querySelector(".conversation-reasoning-chip")?.getAttribute("title") ?? "",
    /^Shell npm test$/,
    "hidden call leaves a title chip hint",
  );

  stream.apply(replyDelta("Applying the fix now."));
  stream.apply(cardCall("t1"));
  stream.apply(delta("reasoning_delta", " verify"));
  stream.apply(replyDelta("All set."));
  stream.finish();

  blocks = [...flow.querySelectorAll(".conversation-reasoning")];
  assert.equal(blocks.length, 3, "thought after pinned reply text opens a fresh block");
  const body = flow.querySelector(".conversation-msg-body")!;
  const children = [...body.children];
  const hosts = [...body.querySelectorAll(".message-part-text")].filter(
    (host) => (host.textContent ?? "").length > 0,
  );
  assert.equal(hosts.length, 3, "reply text interrupted by thinking = per-segment hosts");
  assert.ok(children.indexOf(blocks[0]!) < children.indexOf(hosts[0]!), "block 1 above the first reply");
  assert.ok(children.indexOf(hosts[0]!) < children.indexOf(blocks[1]!), "presented reply stays above the new block");
  assert.ok(children.indexOf(blocks[1]!) < children.indexOf(hosts[1]!), "new block above the second reply");
  assert.equal(hosts[0]!.textContent ?? "", "running the tests", "narration paints, never folds");
  assert.match(hosts[1]!.textContent ?? "", /Applying the fix now\./);
  assert.ok(children.indexOf(blocks[2]!) < children.indexOf(hosts[2]!), "third block above the last reply");
  assert.match(hosts[2]!.textContent ?? "", /All set\./);

  const cotOf = (b: Element) => b.querySelector(".conversation-reasoning-cot")!.textContent;
  assert.deepEqual(blocks.map(cotOf), ["first thought", " then more", " verify"]);
  const toollogs = blocks.map((b) => b.querySelector(".conversation-reasoning-toollog"));
  assert.ok(toollogs[1], "hidden tool record lives in the expanded body");
  assert.equal(
    toollogs[1]!.querySelector(".conversation-reasoning-toollog-name")!.textContent,
    "Shell",
  );
  assert.equal(
    toollogs[1]!.querySelector(".conversation-reasoning-toollog-detail")!.textContent,
    "npm test",
  );
  assert.ok(!toollogs[1]!.querySelector(".conversation-reasoning-toollog-dur"), "no duration until the snapshot stamps it");
  assert.ok(!toollogs[0], "pure-CoT block has no tool record");
  for (const b of blocks) {
    assert.equal(b.dataset.mode, "collapsed", "collapsed to Thought once the reply began");
    assert.ok(!b.classList.contains("is-open"));
  }
});

test("live thinking starts collapsed; expanding mid-stream paints the buffered tail", async () => {
  const { stream, flow } = live();
  stream.apply(delta("reasoning_delta", "plan A"));
  const block = flow.querySelector(".conversation-reasoning") as HTMLElement;
  assert.equal(block.dataset.mode, "streaming", "spinner mode while CoT flows");
  assert.ok(!block.classList.contains("is-open"), "starts collapsed (Mac parity)");
  assert.equal(
    block.querySelector(".conversation-reasoning-body")!.textContent,
    "",
    "no body churn while collapsed",
  );
  assert.match(
    block.querySelector(".conversation-reasoning-title")!.textContent ?? "",
    /^Thinking…$/,
    "streaming title",
  );

  (block.querySelector(".conversation-reasoning-toggle") as HTMLElement).click();
  assert.ok(block.classList.contains("is-open"));
  assert.equal(block.querySelector(".conversation-reasoning-body")!.textContent, "plan A");

  stream.apply(delta("reasoning_delta", " then plan B"));
  await new Promise((resolve) => setTimeout(resolve, 180));
  assert.equal(block.querySelector(".conversation-reasoning-body")!.textContent, "plan A then plan B");

  stream.apply(replyDelta("Here is the answer."));
  assert.equal(block.dataset.mode, "collapsed");
  assert.ok(!block.classList.contains("is-open"));
  assert.equal(block.querySelector(".conversation-reasoning-body")!.textContent, "plan A then plan B");
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.match(
    block.querySelector(".conversation-reasoning-title")!.textContent ?? "",
    /^Thought$/,
    "finalized title",
  );
});

test("expanded thinking body keeps chasing its own bottom while streaming", async () => {
  const { stream, flow } = live();
  stream.apply(delta("reasoning_delta", "step 1"));
  const block = flow.querySelector(".conversation-reasoning") as HTMLElement;
  (block.querySelector(".conversation-reasoning-toggle") as HTMLElement).click();
  const body = block.querySelector(".conversation-reasoning-body") as HTMLElement;
  let scrollTop = 0;
  Object.defineProperty(body, "scrollTop", {
    get: () => scrollTop,
    set: (v: number) => { scrollTop = v; },
    configurable: true,
  });
  Object.defineProperty(body, "scrollHeight", { value: 1000, configurable: true });
  Object.defineProperty(body, "clientHeight", { value: 200, configurable: true });

  stream.apply(delta("reasoning_delta", " step 2"));
  await new Promise((resolve) => setTimeout(resolve, 240));
  assert.ok(body.scrollTop > 0, "body scrolled toward the newest reasoning");
  await new Promise((resolve) => setTimeout(resolve, 520));
  assert.equal(body.scrollTop, 800, "eased chase settles at the bottom");

  const wheel = new dom.window.Event("wheel", { bubbles: true });
  Object.assign(wheel, { deltaY: -100 });
  body.dispatchEvent(wheel);
  body.scrollTop = 200;
  stream.apply(delta("reasoning_delta", " step 3 while reading"));
  await new Promise((resolve) => setTimeout(resolve, 240));
  assert.equal(stream.autoScroll.following, false, "nested wheel pauses the transcript too");
  assert.equal(body.scrollTop, 200, "new reasoning respects the reader's offset");

  stream.autoScroll.follow();
  stream.apply(delta("reasoning_delta", " step 4 after resume"));
  await new Promise((resolve) => setTimeout(resolve, 760));
  assert.equal(body.scrollTop, 800, "explicit resume restores the Thinking chase");

  stream.finish();
  stream.destroy();
});

test("finish() collapses a still-streaming thinking block (done parity)", () => {
  const { stream, flow } = live();
  stream.apply(delta("reasoning_delta", "half a thought"));
  const block = flow.querySelector(".conversation-reasoning") as HTMLElement;
  assert.equal(block.dataset.mode, "streaming");

  stream.finish();
  assert.equal(block.dataset.mode, "collapsed");
  assert.ok(!block.classList.contains("is-open"));
  assert.equal(
    block.querySelector(".conversation-reasoning-body")!.textContent,
    "half a thought",
    "full flush on finalize",
  );
});

test("whitespace-only text between reasoning rounds keeps one Thinking block", () => {
  const { stream, flow } = live();
  stream.apply(delta("reasoning_delta", "round one"));
  stream.apply(delta("text_delta", "\n\n"));
  stream.apply(shellCall("t0"));
  stream.apply(delta("reasoning_delta", " round two"));
  const blocks = flow.querySelectorAll(".conversation-reasoning");
  assert.equal(blocks.length, 1, "blank text does not close the thought");
  assert.equal((blocks[0] as HTMLElement).dataset.mode, "streaming");
  stream.finish();
  assert.equal(blocks[0]!.querySelector(".conversation-reasoning-cot")!.textContent, "round one round two");
});

function runningSnapshot(tail: Array<Record<string, unknown>> = []): Session {
  return {
    id: "s1",
    title: "t",
    status: "running",
    messages: [
      { id: "u1", role: "user", createdAt: 1, parts: [{ type: "text", text: "go" }] },
      { id: "a1", role: "assistant", createdAt: 2, parts: [
        { type: "reasoning", text: "earlier thought", durationMs: 4000 },
        { type: "tool_call", id: "sh1", name: "run_shell", arguments: { command: "ls" }, status: "done", argumentsRaw: "" },
      ] },
      { id: "r1", role: "tool", createdAt: 3, toolCallId: "sh1", parts: [
        { type: "tool_result", toolCallId: "sh1", content: [{ type: "text", text: "ok" }], returnCode: 0 },
      ] },
      ...tail,
    ],
  } as unknown as Session;
}

test("mounts the Handoff QR card while streaming and in a reloaded chat", () => {
  const call = {
    type: "tool_call", name: "computer_handoff", id: "scan", status: "running",
    arguments: { kind: "qr_code", title: "Scan the code" }, argumentsRaw: "",
  } as const;
  const ask = {
    requestId: "r1", toolCallId: call.id, question: "Scan the code",
    options: ["Done", "Skip"], allowCustom: false, allowMultiple: false, handoffQrPng: "dGVzdA==",
  };
  const { stream, flow } = live();
  try {
    stream.apply(call);
    assert.equal(stream.attachPendingAsk(ask), true);
    assert.equal(flow.querySelector(".content-card-handoff-qr")?.getAttribute("src"), "data:image/png;base64,dGVzdA==");
    const reloaded = renderChatStream(runningSnapshot([
      { id: "a2", role: "assistant", createdAt: 4, parts: [call] },
    ]), { pendingAsk: ask });
    assert.equal(reloaded.querySelector(".content-card-handoff-qr")?.getAttribute("src"), "data:image/png;base64,dGVzdA==");
  } finally {
    stream.destroy();
  }
});

function liveOver(session: Session): { stream: InstanceType<typeof ChatLiveStream>; flow: HTMLElement } {
  const flow = renderChatStream(session);
  const scroller = document.createElement("div");
  scroller.append(flow);
  document.body.append(scroller);
  return { stream: new ChatLiveStream(flow, scroller), flow };
}

test("mid-turn re-render resumes the snapshot Thought instead of opening a second block", () => {
  const { stream, flow } = liveOver(runningSnapshot());
  assert.equal(flow.querySelectorAll(".conversation-reasoning").length, 1);
  stream.setStatusLine("Waiting for model…", true);
  stream.apply(delta("reasoning_delta", "next thought"));
  const blocks = flow.querySelectorAll<HTMLElement>(".conversation-reasoning");
  assert.equal(blocks.length, 1, "live reasoning joins the trailing Thought");
  assert.equal(blocks[0]!.dataset.mode, "streaming", "Thought reopens as Thinking");
  stream.apply(shellCall("sh2"));
  stream.finish();
  assert.equal(
    blocks[0]!.querySelector(".conversation-reasoning-cot")!.textContent,
    "earlier thought\n\nnext thought",
  );
  assert.match(blocks[0]!.dataset.toolRecords ?? "", /"Shell ls"[\s\S]*"Shell npm test"/);
  stream.destroy();
});

test("re-render keeps a separate block when visible reply text follows the Thought", () => {
  const { stream, flow } = liveOver(runningSnapshot([
    { id: "a2", role: "assistant", createdAt: 4, parts: [{ type: "text", text: "Here is what I found." }] },
  ]));
  stream.apply(delta("reasoning_delta", "follow-up"));
  const blocks = flow.querySelectorAll<HTMLElement>(".conversation-reasoning");
  assert.equal(blocks.length, 2, "text between thoughts keeps them apart");
  assert.equal(blocks[0]!.dataset.mode, "collapsed");
  assert.equal(blocks[1]!.dataset.mode, "streaming");
  stream.finish();
  stream.destroy();
});

test("continuous text deltas within one segment share a single host", async () => {
  const { stream, flow } = live();
  stream.apply(delta("text_delta", "answer "));
  stream.apply(delta("text_delta", "part one. "));
  stream.apply(delta("text_delta", "part two."));
  assert.ok(flow.querySelector(".conversation-msg-body"), "reply paints from the first delta");

  stream.apply(delta("text_delta", "\n\nthat was the run."));
  stream.apply(delta("text_delta", " tail"));
  await new Promise((resolve) => setTimeout(resolve, 220));
  const hosts = [...flow.querySelectorAll(".message-part-text")];
  assert.equal(hosts.length, 1, "no interruption → no host split");
  const text = hosts[0]!.textContent ?? "";
  assert.match(text, /answer part one\. part two\./, "segments concatenate in place");
  assert.match(text, /that was the run\./);
  assert.match(text, /tail$/);
});

test("tool_finished paints no fake Done state on running cards", () => {
  const { stream, flow } = live();
  stream.apply(cardCall("t1"));
  const card = flow.querySelector(".content-card-tool-invocation") as HTMLElement;
  assert.ok(card.classList.contains("content-card-tool-running"));

  stream.apply({ type: "tool_finished", id: "t1", messageId: "m1" } as StreamEvent);
  const after = flow.querySelector(".content-card-tool-invocation") as HTMLElement;
  assert.ok(after.classList.contains("content-card-tool-running"), "stays running until the snapshot lands");
  assert.ok(after.querySelector(".content-card-tool-run-spinner"), "spinner carries the running state");
  assert.equal(after.querySelector(".content-card-tool-outcome"), null, "no outcome badge before the snapshot");
});

test("refreshToolCards swaps running cards for snapshot-built results", () => {
  const { stream, flow } = live();
  stream.apply(cardCall("t1"));
  stream.apply(cardCall("t2"));

  const session = {
    id: "s1",
    title: "t",
    status: "running",
    messages: [
      {
        role: "assistant",
        parts: [
          { type: "tool_call", id: "t1", name: "write_file", status: "error", arguments: { path: "out/report.md", content: "hello" }, argumentsRaw: "" },
          { type: "tool_call", id: "t2", name: "write_file", status: "running", arguments: { path: "out/draft.md", content: "wip" }, argumentsRaw: "" },
        ],
      },
      {
        role: "tool",
        parts: [
          { type: "tool_result", toolCallId: "t1", content: "boom", returnCode: 1, executionSummary: "1 error" },
        ],
      },
    ],
  } as unknown as Session;

  stream.refreshToolCards(session);

  const cards = [...flow.querySelectorAll(".content-card-tool-invocation[data-tool-call-id]")];
  assert.equal(cards.length, 2);
  const byId = new Map(cards.map((c) => [c.dataset.toolCallId, c]));
  const t1 = byId.get("t1")!;
  assert.ok(!t1.classList.contains("content-card-tool-running"));
  assert.ok(t1.classList.contains("is-error"), "error status from returnCode");
  assert.ok(t1.querySelector(".content-card-tool-outcome.is-fail"), "failed exit badge");
  assert.ok(byId.get("t2")!.classList.contains("content-card-tool-running"));
});

test("refreshToolCards preserves the expanded state across the swap", () => {
  const { stream, flow } = live();
  stream.apply(cardCall("t1"));
  const card = flow.querySelector(".content-card-tool-invocation") as HTMLDetailsElement;
  if (card.tagName === "DETAILS") card.open = true;

  const session = {
    id: "s1",
    title: "t",
    status: "running",
    messages: [
      {
        role: "assistant",
        parts: [
          { type: "tool_call", id: "t1", name: "write_file", status: "done", arguments: { path: "out/report.md", content: "hello" }, argumentsRaw: "" },
        ],
      },
      {
        role: "tool",
        parts: [
          { type: "tool_result", toolCallId: "t1", content: "ok", returnCode: 0, executionSummary: "ok" },
        ],
      },
    ],
  } as unknown as Session;

  stream.refreshToolCards(session);
  const fresh = flow.querySelector(".content-card-tool-invocation[data-tool-call-id='t1']") as HTMLDetailsElement;
  if (fresh.tagName === "DETAILS" && card.tagName === "DETAILS") {
    assert.equal(fresh.open, card.open);
  }
});

test("refreshToolCards keeps the reader's diff folds and scroll offsets", () => {
  const { stream, flow } = live();
  // 12 unchanged lines fold into one segment, so the diff view starts collapsed.
  const lines = [];
  for (let i = 1; i <= 12; i += 1) lines.push({ kind: "equal", text: `line ${i}`, oldLine: i, newLine: i });
  lines.push({ kind: "del", text: "old line", oldLine: 13 });
  lines.push({ kind: "add", text: "new line", newLine: 13 });
  const diffJson = JSON.stringify({ lines });

  stream.apply({
    type: "tool_call",
    id: "p1",
    name: "patch",
    arguments: { mode: "patch", patch: "*** Update File: a.ts" },
    argumentsRaw: "",
  } as StreamEvent);

  const session = {
    id: "s1",
    title: "t",
    status: "running",
    messages: [
      {
        role: "assistant",
        parts: [
          {
            type: "tool_call",
            id: "p1",
            name: "patch",
            status: "done",
            arguments: { mode: "patch", patch: "*** Update File: a.ts" },
            argumentsRaw: "",
          },
        ],
      },
      {
        role: "tool",
        parts: [
          {
            type: "tool_result",
            toolCallId: "p1",
            returnCode: 0,
            content: [
              { type: "text", text: "PATCH APPLIED — a.ts" },
              { type: "text", id: "file_diff", text: diffJson },
            ],
          },
        ],
      },
    ],
  } as unknown as Session;

  stream.refreshToolCards(session);
  let card = flow.querySelector(".content-card-tool-invocation") as HTMLDetailsElement;
  if (card.tagName === "DETAILS") card.open = true;
  let fold = card.querySelector<HTMLElement>("[data-diff-fold]");
  assert.ok(fold, "unchanged lines start folded");
  fold.click();
  const scroller = card.querySelector<HTMLElement>(".tool-file-lines")!;
  scroller.scrollTop = 42;

  stream.refreshToolCards(session);
  card = flow.querySelector(".content-card-tool-invocation") as HTMLDetailsElement;
  fold = card.querySelector<HTMLElement>("[data-diff-fold]");
  assert.equal(fold, null, "the expanded fold survives the swap as real rows");
  assert.equal(
    card.querySelectorAll(".tool-file-line").length,
    lines.length,
    "every line is painted once the fold is expanded",
  );
  assert.equal(
    card.querySelector<HTMLElement>(".tool-file-lines")!.scrollTop,
    42,
    "the reader's scroll offset rides along",
  );
});

test("tool_call_delta grows the running write preview in place", () => {
  const { stream, flow } = live();
  const cardOf = () => flow.querySelector(".content-card-tool-invocation") as HTMLElement;
  stream.apply({
    type: "tool_call",
    id: "w1",
    name: "write_file",
    arguments: {},
    argumentsRaw: "",
  } as StreamEvent);

  stream.apply({
    type: "tool_call_delta",
    id: "w1",
    argumentsRawDelta: '{"path":"out/notes.md","content":"# First',
  } as StreamEvent);
  assert.match(
    cardOf().querySelector(".content-card-tool-preview-body")?.textContent ?? "",
    /First/,
    "the streamed argument text paints before the tool result exists",
  );
  const upgraded = cardOf();

  stream.apply({
    type: "tool_call_delta",
    id: "w1",
    argumentsRawDelta: ' draft"}',
  } as StreamEvent);
  const text = cardOf().querySelector(".content-card-tool-preview-body")?.textContent ?? "";
  assert.match(text, /First draft/, "later deltas extend the same preview");
  assert.equal(cardOf(), upgraded, "once the preview exists, deltas patch it in place");
  assert.equal(
    flow.querySelectorAll(".content-card-tool-invocation").length,
    1,
    "deltas never mount a second card",
  );
});

test("success badge is dormant in history, armed on live finish, fades after 3s", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { stream, flow } = live();
  stream.apply(cardCall("t1"));

  const session = (status: string) => ({
    id: "s1",
    title: "t",
    status: "running",
    messages: [
      {
        role: "assistant",
        parts: [
          { type: "tool_call", id: "t1", name: "write_file", status, arguments: { path: "out/report.md", content: "hello" }, argumentsRaw: "" },
        ],
      },
      {
        role: "tool",
        parts: [
          { type: "tool_result", toolCallId: "t1", content: "ok", returnCode: 0, executionSummary: "ok" },
        ],
      },
    ],
  }) as unknown as Session;

  stream.refreshToolCards(session("done"));
  let badge = flow.querySelector(".content-card-tool-outcome.is-ok") as HTMLElement;
  assert.ok(badge, "success badge exists");
  assert.ok(!badge.classList.contains("is-dormant"), "armed — revealed");
  assert.ok(!badge.classList.contains("is-faded"), "still visible right after the finish");

  t.mock.timers.tick(2999);
  assert.ok(!badge.classList.contains("is-faded"), "held for ~3s");
  t.mock.timers.tick(1);
  assert.ok(badge.classList.contains("is-faded"), "faded after the 3s hold");

  stream.refreshToolCards(session("done"));
  badge = flow.querySelector(".content-card-tool-outcome.is-ok") as HTMLElement;
  assert.ok(badge.classList.contains("is-dormant"), "history rebuild keeps the badge dormant");
});
