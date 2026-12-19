import assert from "node:assert/strict";
import test from "node:test";
import {
  canDemoCallSupersede,
  demoCardStateFor,
  demoPreviewPathKey,
  findSupersededDemoCallIds,
  normalizeDemoPreviewPathKey,
  restoreDemoDecision,
  submitDemoDecision,
  type DemoCardState,
  type DemoSubmitReceipt,
} from "./demoCardState.js";

function deferred() {
  let resolve!: (receipt: DemoSubmitReceipt) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<DemoSubmitReceipt>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test("pending confirms reject duplicates across card rebuilds, then show a queue receipt", async () => {
  const states = new Map<string, DemoCardState>();
  const state = demoCardStateFor(states, "demo", null);
  state.values = { count: 7 };
  state.note = "keep this";
  const reply = deferred();
  let calls = 0;
  const send = () => { calls += 1; return reply.promise; };
  const pending = submitDemoDecision(state, { ...state.values }, state.note, send);
  assert.equal(state.status, "submitting");
  const rebuilt = demoCardStateFor(states, "demo", null);
  assert.equal(rebuilt, state);
  assert.equal(submitDemoDecision(rebuilt, { count: 1 }, undefined, send), pending);
  assert.equal(calls, 1);
  reply.resolve({ enqueued: true });
  await pending;
  assert.equal(state.status, "queued");
  assert.equal(state.submittedJson, '{"count":7}');
});

test("rejection unlocks the same draft for retry and never claims submission", async () => {
  const state: DemoCardState = { values: { count: 7 }, note: "preserve" };
  await submitDemoDecision(state, { ...state.values }, state.note, async () => { throw new Error("offline"); });
  assert.equal(state.status, undefined);
  assert.equal(state.error, "offline");
  assert.equal(state.submittedJson, undefined);
  assert.deepEqual(state.values, { count: 7 });
  assert.equal(state.note, "preserve");
  await submitDemoDecision(state, { ...state.values }, state.note, async () => ({ enqueued: false }));
  assert.equal(state.status, "submitted");
  assert.equal(state.error, undefined);
});

test("a stale snapshot after acknowledgement cannot reopen Confirm", async () => {
  const states = new Map<string, DemoCardState>();
  const state = demoCardStateFor(states, "demo", null);
  await submitDemoDecision(state, { count: 7 }, undefined, async () => ({ enqueued: false }));
  assert.equal(demoCardStateFor(states, "demo", null).status, "submitted");
  assert.equal(demoCardStateFor(states, "demo", { paramsJson: '{"count":7}' }).status, "submitted");
});

test("restoring a decision populates all parameter types and the optional note", () => {
  const state: DemoCardState = { values: { n: 1 }, note: "old" };
  restoreDemoDecision(state, { paramsJson: '{"n":7,"title":"Saved","enabled":false,"empty":null}', note: "chosen", enqueued: true });
  assert.deepEqual(state.values, { n: 7, title: "Saved", enabled: false, empty: null });
  assert.equal(state.note, "chosen");
  assert.equal(state.status, "queued");
});

test("removing a queued decision unlocks the preserved values on the next snapshot", () => {
  const states = new Map<string, DemoCardState>();
  const first = demoCardStateFor(states, "demo", { paramsJson: '{"count":7}', note: "keep", enqueued: true });
  const next = demoCardStateFor(states, "demo", null);
  assert.equal(next, first);
  assert.equal(next.status, undefined);
  assert.deepEqual(next.values, { count: 7 });
  assert.equal(next.note, "keep");
});

test("state is isolated per demo and callback throws remain retriable", () => {
  const states = new Map<string, DemoCardState>();
  const first = demoCardStateFor(states, "first", null);
  const second = demoCardStateFor(states, "second", null);
  submitDemoDecision(first, {}, undefined, () => { throw new Error("closed"); });
  assert.equal(first.error, "closed");
  assert.equal(first.status, undefined);
  assert.equal(second.error, undefined);
});

test("normalizeDemoPreviewPathKey unifies slashes, case on Windows, dot segments, and file URIs", () => {
  assert.equal(
    normalizeDemoPreviewPathKey("E:\\Work\\Demos\\App\\index.html"),
    normalizeDemoPreviewPathKey("file:///e:/work/demos/other/../app/./index.html"),
  );
  assert.equal(
    normalizeDemoPreviewPathKey("/E:/Work/My App/index.html"),
    normalizeDemoPreviewPathKey("file:///E:/Work/My%20App/index.html"),
  );
  assert.equal(
    normalizeDemoPreviewPathKey("\\\\Server\\Share\\Demos\\index.html"),
    normalizeDemoPreviewPathKey("file://server/share/demos/index.html"),
  );
  assert.equal(
    normalizeDemoPreviewPathKey("/ws/demos/a/../b/index.html"),
    "/ws/demos/b/index.html",
  );
  assert.equal(
    normalizeDemoPreviewPathKey("file:///ws/demos/b/index.html"),
    "/ws/demos/b/index.html",
  );
  assert.notEqual(
    normalizeDemoPreviewPathKey("/ws/demos/A/index.html"),
    normalizeDemoPreviewPathKey("/ws/demos/a/index.html"),
  );
  assert.equal(normalizeDemoPreviewPathKey(""), null);
  assert.equal(normalizeDemoPreviewPathKey("   "), null);
  assert.equal(normalizeDemoPreviewPathKey("/"), null);
});

test("demoPreviewPathKey prefers resolved attachment URI and falls back to args.path", () => {
  assert.equal(
    demoPreviewPathKey(
      { path: "/tmp/link/index.html" },
      [{ type: "attachment", uri: "file:///private/tmp/real/index.html" }],
    ),
    "/private/tmp/real/index.html",
  );
  assert.equal(
    demoPreviewPathKey({ path: "C:\\Demos\\a\\index.html" }),
    "c:/demos/a/index.html",
  );
  assert.equal(demoPreviewPathKey({}), null);
});

test("canDemoCallSupersede requires success when a result exists, or done/completed without one", () => {
  assert.equal(canDemoCallSupersede("done", { returnCode: 0 }), true);
  assert.equal(canDemoCallSupersede("running", { returnCode: 0 }), true);
  assert.equal(canDemoCallSupersede("done", { returnCode: 5 }), false);
  assert.equal(canDemoCallSupersede("error", { returnCode: 1 }), false);
  assert.equal(canDemoCallSupersede("running", undefined), false);
  assert.equal(canDemoCallSupersede("pending", undefined), false);
  assert.equal(canDemoCallSupersede("error", undefined), false);
  assert.equal(canDemoCallSupersede("cancelled", undefined), false);
  assert.equal(canDemoCallSupersede("done", undefined), true);
  assert.equal(canDemoCallSupersede("completed", undefined), true);
});

test("findSupersededDemoCallIds hides only earlier cards pointing to the same preview file", () => {
  const messages = [
    {
      role: "assistant",
      parts: [
        { type: "tool_call", id: "a1", name: "present_demo", status: "done", arguments: { path: "E:\\ws\\demos\\one\\index.html" } },
      ],
    },
    {
      role: "tool",
      parts: [
        { type: "tool_result", toolCallId: "a1", returnCode: 0, content: [{ type: "attachment", uri: "file:///E:/ws/demos/one/index.html" }] },
      ],
    },
    {
      role: "assistant",
      parts: [
        { type: "tool_call", id: "b1", name: "present_demo", status: "done", arguments: { path: "E:\\ws\\demos\\two\\index.html" } },
      ],
    },
    {
      role: "tool",
      parts: [
        { type: "tool_result", toolCallId: "b1", returnCode: 0, content: [{ type: "attachment", uri: "file:///E:/ws/demos/two/index.html" }] },
      ],
    },
    {
      role: "assistant",
      parts: [
        {
          type: "tool_call",
          id: "a2",
          name: "tool_call",
          status: "done",
          arguments: { name: "present_demo", arguments: { path: "e:/ws/demos/one/./index.html" } },
        },
      ],
    },
    {
      role: "tool",
      parts: [
        { type: "tool_result", toolCallId: "a2", returnCode: 0, content: [{ type: "attachment", uri: "file:///e:/ws/demos/one/index.html" }] },
      ],
    },
    {
      role: "assistant",
      parts: [
        { type: "tool_call", id: "empty1", name: "present_demo", status: "done", arguments: {} },
        { type: "tool_call", id: "empty2", name: "present_demo", status: "done", arguments: {} },
      ],
    },
  ];

  const superseded = findSupersededDemoCallIds(messages);
  assert.deepEqual([...superseded], ["a1"]);
});

test("findSupersededDemoCallIds does not let running or failed calls hide a prior working demo, but a later success hides prior failures", () => {
  const whileRunning = findSupersededDemoCallIds([
    { role: "assistant", parts: [{ type: "tool_call", id: "ok1", name: "present_demo", status: "done", arguments: { path: "/ws/demos/a/index.html" } }] },
    { role: "tool", parts: [{ type: "tool_result", toolCallId: "ok1", returnCode: 0, content: [] }] },
    { role: "assistant", parts: [{ type: "tool_call", id: "run2", name: "present_demo", status: "running", arguments: { path: "/ws/demos/a/index.html" } }] },
  ]);
  assert.deepEqual([...whileRunning], []);

  const afterFailure = findSupersededDemoCallIds([
    { role: "assistant", parts: [{ type: "tool_call", id: "ok1", name: "present_demo", status: "done", arguments: { path: "/ws/demos/a/index.html" } }] },
    { role: "tool", parts: [{ type: "tool_result", toolCallId: "ok1", returnCode: 0, content: [] }] },
    { role: "assistant", parts: [{ type: "tool_call", id: "fail2", name: "present_demo", status: "error", arguments: { path: "/ws/demos/a/index.html" } }] },
    { role: "tool", parts: [{ type: "tool_result", toolCallId: "fail2", returnCode: 5, content: [] }] },
  ]);
  assert.deepEqual([...afterFailure], []);

  const recovered = findSupersededDemoCallIds([
    { role: "assistant", parts: [{ type: "tool_call", id: "ok1", name: "present_demo", status: "done", arguments: { path: "/ws/demos/a/index.html" } }] },
    { role: "tool", parts: [{ type: "tool_result", toolCallId: "ok1", returnCode: 0, content: [] }] },
    { role: "assistant", parts: [{ type: "tool_call", id: "fail2", name: "present_demo", status: "error", arguments: { path: "/ws/demos/a/index.html" } }] },
    { role: "tool", parts: [{ type: "tool_result", toolCallId: "fail2", returnCode: 5, content: [] }] },
    { role: "assistant", parts: [{ type: "tool_call", id: "ok3", name: "present_demo", status: "done", arguments: { path: "/ws/demos/a/index.html" } }] },
    { role: "tool", parts: [{ type: "tool_result", toolCallId: "ok3", returnCode: 0, content: [] }] },
  ]);
  assert.deepEqual([...recovered], ["ok1", "fail2"]);
});

test("findSupersededDemoCallIds honors newerDemoPathKeys for paginated earlier turns", () => {
  const superseded = findSupersededDemoCallIds(
    [
      { role: "assistant", parts: [{ type: "tool_call", id: "old_a", name: "present_demo", status: "done", arguments: { path: "/ws/demos/a/index.html" } }] },
      { role: "tool", parts: [{ type: "tool_result", toolCallId: "old_a", returnCode: 0, content: [] }] },
      { role: "assistant", parts: [{ type: "tool_call", id: "old_b", name: "present_demo", status: "done", arguments: { path: "/ws/demos/b/index.html" } }] },
      { role: "tool", parts: [{ type: "tool_result", toolCallId: "old_b", returnCode: 0, content: [] }] },
    ],
    { newerDemoPathKeys: new Set(["/ws/demos/a/index.html"]) },
  );
  assert.deepEqual([...superseded], ["old_a"]);
});
