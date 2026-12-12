import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import type { StreamChatFn } from "../agent/types.js";
import type { OpenAiCompatibleClientConfig } from "../llm/types.js";
import type { StreamEvent } from "../llm/streamEvents.js";
import { CocoBudgetManager } from "../coco/budgetManager.js";
import { CocoRepository } from "../coco/repository.js";
import { defaultSettings } from "../coco/validation.js";
import { meteredStream } from "./cocoMetering.js";

const client: OpenAiCompatibleClientConfig = {
  baseUrl: "http://127.0.0.1:1/v1",
  model: "test-model",
  apiKey: "test-key",
};

function fakeStream(events: StreamEvent[], fail?: Error): StreamChatFn {
  return async function* () {
    for (const event of events) yield event;
    if (fail) throw fail;
  };
}

test("provider-reported usage advances budget monotonically without pre-flight estimate spikes", async () => {
  const db = new DatabaseSync(":memory:");
  const repository = new CocoRepository(db);
  const now = Date.UTC(2026, 9, 28, 2, 10);
  const settings = { ...defaultSettings(), enabled: true, timezone: "Asia/Shanghai", dailyTokens: 50000 };
  const budget = new CocoBudgetManager(repository, () => settings, () => now);
  const dailyHistory: number[] = [];
  const exhausted: number[] = [];
  budget.on("changed", state => dailyHistory.push(state.daily));
  budget.on("exhausted", state => exhausted.push(state.daily));
  budget.start();

  const largePrompt = "hello world ".repeat(4000);
  const stream = meteredStream(
    new AbortController().signal,
    (tokens, estimated, requestId) => budget.record({ id: requestId, tokens, estimated, purpose: "execute" }),
    fakeStream([
      { type: "text_delta", text: "Working on it." },
      { type: "usage", promptTokens: 1200, completionTokens: 80, totalTokens: 1280 },
      { type: "done", reason: "completed" },
    ]),
  );

  for await (const _ of stream(client, { messages: [{ role: "user", content: largePrompt }] })) {
  }

  assert.deepEqual(dailyHistory, [0, 1280]);
  assert.deepEqual(exhausted, []);
  assert.equal(budget.state().estimated, false);
  budget.stop();
  db.close();
});

test("split usage chunks accumulate prompt and completion tokens monotonically", async () => {
  const calls: Array<{ tokens: number; estimated: boolean; id: string }> = [];
  const stream = meteredStream(
    new AbortController().signal,
    (tokens, estimated, id) => calls.push({ tokens, estimated, id }),
    fakeStream([
      { type: "usage", promptTokens: 1000 },
      { type: "text_delta", text: "done" },
      { type: "usage", completionTokens: 250 },
      { type: "done", reason: "completed" },
    ]),
  );

  for await (const _ of stream(client, { messages: [{ role: "user", content: "hi" }] })) {
  }

  assert.deepEqual(calls.map(c => [c.tokens, c.estimated]), [
    [1000, false],
    [1250, false],
  ]);
  assert.equal(calls[0]!.id, calls[1]!.id);
});

test("streams without provider usage record one BPE estimate on finish", async () => {
  const calls: Array<{ tokens: number; estimated: boolean; id: string }> = [];
  const stream = meteredStream(
    new AbortController().signal,
    (tokens, estimated, id) => calls.push({ tokens, estimated, id }),
    fakeStream([
      { type: "text_delta", text: "Hello from a model without usage stats." },
      { type: "tool_call_delta", id: "call-1", name: "read_file", argumentsRawDelta: '{"path":"/tmp/a.txt"}' },
      { type: "done", reason: "completed" },
    ]),
  );

  for await (const _ of stream(client, { messages: [{ role: "user", content: "Read /tmp/a.txt" }] })) {
  }

  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.estimated, true);
  assert.ok(calls[0]!.tokens > 0 && calls[0]!.tokens < 200);
});

test("requests failing before producing any response do not bill phantom tokens", async () => {
  const calls: Array<{ tokens: number; estimated: boolean; id: string }> = [];
  const stream = meteredStream(
    new AbortController().signal,
    (tokens, estimated, id) => calls.push({ tokens, estimated, id }),
    fakeStream([], new Error("HTTP 429")),
  );

  await assert.rejects(async () => {
    for await (const _ of stream(client, { messages: [{ role: "user", content: "hi" }] })) {
    }
  }, /429/);

  assert.deepEqual(calls, []);
});

test("streams aborted after partial output still record a fallback estimate once", async () => {
  const calls: Array<{ tokens: number; estimated: boolean; id: string }> = [];
  const stream = meteredStream(
    new AbortController().signal,
    (tokens, estimated, id) => calls.push({ tokens, estimated, id }),
    fakeStream([{ type: "text_delta", text: "partial reply" }], new Error("aborted")),
  );

  await assert.rejects(async () => {
    for await (const _ of stream(client, { messages: [{ role: "user", content: "hi" }] })) {
    }
  }, /aborted/);

  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.estimated, true);
  assert.ok(calls[0]!.tokens > 0);
});
