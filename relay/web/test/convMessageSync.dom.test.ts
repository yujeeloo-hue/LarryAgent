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

const { buildChatStream, ChatLiveStream } = await import("../src/chat.js");
import type { Session } from "../src/types.js";

type Msg = Session["messages"][number];

const user = (id: string, text: string): Msg => ({
  id,
  role: "user",
  parts: [{ type: "text", text }],
  createdAt: 0,
}) as Msg;
const assistant = (id: string, text: string): Msg => ({
  id,
  role: "assistant",
  parts: [{ type: "text", text }],
  createdAt: 0,
}) as Msg;
const toolCall = (id: string, messageId: string): Msg => ({
  id: messageId,
  role: "assistant",
  parts: [{ type: "tool_call", id, name: "write_file", status: "completed", arguments: { path: "a.md", content: "x" }, argumentsRaw: "" }],
  createdAt: 0,
}) as Msg;
const toolResult = (callId: string, messageId: string): Msg => ({
  id: messageId,
  role: "tool",
  toolCallId: callId,
  parts: [{ type: "tool_result", toolCallId: callId, content: [{ type: "text", text: "ok" }], returnCode: 0 }],
  createdAt: 0,
}) as Msg;

function makeSession(messages: Msg[], over: Partial<Session> = {}): Session {
  return {
    id: "s1",
    type: "agent",
    title: "Test session",
    createdAt: 0,
    updatedAt: 0,
    status: "idle",
    progressText: "",
    messages,
    model: "test-model",
    providerId: "p1",
    workspaceId: "w1",
    workspacePath: "/w",
    pinned: false,
    archived: false,
    archivedAt: null,
    contextUsage: { usedTokens: 0 },
    plan: null,
    ...over,
  } as Session;
}

function mount(session: Session): { stream: InstanceType<typeof ChatLiveStream>; flow: HTMLElement } {
  const { flow, groups } = buildChatStream(session);
  const scroller = document.createElement("div");
  scroller.append(flow);
  document.body.append(scroller);
  return { stream: new ChatLiveStream(flow, scroller, true, undefined, groups), flow };
}

test("appending a message keeps the already rendered nodes untouched", () => {
  const base = makeSession([user("m1", "hi"), assistant("m2", "hello")]);
  const { stream, flow } = mount(base);
  const before = [...flow.children] as HTMLElement[];
  assert.equal(before.length, 2);

  const grown = makeSession([user("m1", "hi"), assistant("m2", "hello"), user("m3", "next"), assistant("m4", "answer")]);
  assert.equal(stream.syncMessages(grown), "tail");

  const after = [...flow.children] as HTMLElement[];
  assert.equal(after.length, 4, "two new messages are appended");
  assert.equal(after[0], before[0], "first node reused, not re-created");
  assert.equal(after[1], before[1], "assistant node reused, not re-created");
  assert.match(after[2]!.textContent ?? "", /next/);
  assert.match(after[3]!.textContent ?? "", /answer/);
});

test("an identical snapshot does nothing at all", () => {
  const session = makeSession([user("m1", "hi"), assistant("m2", "hello")]);
  const { stream, flow } = mount(session);
  const before = [...flow.children] as HTMLElement[];
  assert.equal(stream.syncMessages(makeSession([user("m1", "hi"), assistant("m2", "hello")])), "same");
  const after = [...flow.children] as HTMLElement[];
  assert.deepEqual(after, before, "no node was created or replaced");
});

test("a tool result landing later only re-renders the affected tail", () => {
  const base = makeSession([user("m1", "hi"), toolCall("t1", "m2")]);
  const { stream, flow } = mount(base);
  const firstNode = flow.children[0] as HTMLElement;
  assert.equal(flow.querySelectorAll(".content-card-tool-invocation").length, 1);
  assert.equal(flow.querySelector(".content-card-tool-outcome"), null, "card starts without an outcome");

  const settled = makeSession([user("m1", "hi"), toolCall("t1", "m2"), toolResult("t1", "m3")]);
  assert.equal(stream.syncMessages(settled), "tail");
  assert.equal(flow.children[0], firstNode, "the prompt bubble is reused");
  assert.ok(flow.querySelector(".content-card-tool-outcome"), "card is re-rendered with its outcome");
});

test("a rewritten prefix falls back to a full repaint", () => {
  const base = makeSession([user("m1", "hi"), assistant("m2", "hello")]);
  const { stream } = mount(base);
  const rewritten = makeSession([user("m9", "other prompt"), assistant("m2", "hello")]);
  assert.equal(stream.syncMessages(rewritten), "replace");
});

test("a stream without recorded groups never claims an incremental sync", () => {
  const session = makeSession([user("m1", "hi"), assistant("m2", "hello")]);
  const { flow } = buildChatStream(session);
  const scroller = document.createElement("div");
  scroller.append(flow);
  const stream = new ChatLiveStream(flow, scroller);
  assert.equal(
    stream.syncMessages(session),
    "replace",
    "without a recorded baseline the caller must repaint",
  );
  assert.equal(
    stream.syncMessages(makeSession([user("m1", "hi"), assistant("m2", "hello"), user("m3", "more")])),
    "replace",
    "unknown baseline must ask for a full render",
  );
});

test("live deltas keep working on the re-rendered tail", () => {
  const base = makeSession([user("m1", "hi")]);
  const { stream, flow } = mount(base);
  const grown = makeSession([user("m1", "hi"), assistant("m2", "first line")]);
  assert.equal(stream.syncMessages(grown), "tail");
  stream.apply({ type: "text_delta", text: "\n\nsecond line" } as never);
  stream.finish();
  assert.match(flow.textContent ?? "", /second line/);
});

test("chrome changes are rejected before any message work happens", async () => {
  const { sessionChromeSignature } = await import("../src/sessionRenderState.js");
  const base = makeSession([user("m1", "hi"), assistant("m2", "hello")]);
  const sameMessages = makeSession([user("m1", "hi"), assistant("m2", "hello")], { status: "running", progressText: "Running tests" });
  assert.notEqual(sessionChromeSignature(base), sessionChromeSignature(sameMessages), "status/progress invalidate the full view");
  const renamed = makeSession([user("m1", "hi"), assistant("m2", "hello")], { title: "Renamed", updatedAt: 99 });
  assert.equal(sessionChromeSignature(base), sessionChromeSignature(renamed), "title/timestamps ride other paths");
});

test("the reload path tries the incremental sync before repainting the view", async () => {
  const { readFileSync } = await import("node:fs");
  const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
  const load = main.slice(main.indexOf("async function loadSession("));
  const syncAt = load.indexOf("applyConvMessageSync(deviceId, session, queueItems)");
  const renderAt = load.indexOf("renderConvView(scrollRestore)");
  assert.ok(syncAt > 0, "loadSession must attempt the incremental sync");
  assert.ok(renderAt > syncAt, "the full repaint must stay the fallback");
  assert.ok(main.includes("rendered.groups"), "the live stream needs the rendered groups as its baseline");
  assert.ok(
    main.includes("if (sig !== sessionColumnSig) {"),
    "the session column must short-circuit on an unchanged signature",
  );
  const matchBlock = load.slice(
    load.indexOf("convRenderRelevance.matches(session)) {"),
    syncAt,
  );
  assert.ok(
    matchBlock.includes("syncConvEarlierRow()"),
    "relevance short-circuit must still sync the Load earlier messages control",
  );
  assert.ok(
    load.includes("if (!composerStale && convRenderRelevance.matches(session)) {") &&
      load.includes("if (!composerStale && applyConvMessageSync(deviceId, session, queueItems)) return;"),
    "a composer placeholder whose probe already settled must bypass both incremental paths",
  );
  const applyBlock = main.slice(
    main.indexOf("function applyConvMessageSync("),
    main.indexOf("async function fetchSessionWindow("),
  );
  assert.ok(
    applyBlock.includes("syncConvEarlierRow()"),
    "incremental message sync must keep the Load earlier messages control in sync",
  );
});
