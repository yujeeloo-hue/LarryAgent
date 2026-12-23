import assert from "node:assert/strict";
import { test } from "node:test";
import type { Message } from "../../../../session/types.js";
import { splitGlobalProtectIterations, walkProtectBoundary } from "./splitIterations.js";

const SCOPE = "scope-a";

function nativeTurn(i: number): Message[] {
  return [
    { id: `u${i}`, role: "user", createdAt: i, parts: [{ type: "text", text: `question ${i}` }] },
    { id: `a${i}`, role: "assistant", createdAt: i, parts: [
      { type: "text", text: `answer ${i}` },
      { type: "model_response", providerScope: SCOPE, responseId: `r${i}`, status: "completed", stored: true, output: [
        { type: "reasoning", encrypted_content: "x".repeat(40_000) },
      ] },
    ] },
  ];
}

test("protect estimate counts replayed native model_response when the wire scope is supplied", () => {
  const messages = [1, 2, 3].flatMap(nativeTurn);
  const without = splitGlobalProtectIterations(messages)[0]!.tokens;
  const withScope = splitGlobalProtectIterations(messages, { reasoningScope: SCOPE })[0]!.tokens;
  assert.ok(withScope > without + 9_000, `expected native replay in estimate (${without} → ${withScope})`);
});

test("iterations before the first user message are split like any other iteration", () => {
  const messages: Message[] = [
    { id: "w1", role: "assistant", createdAt: 1, parts: [{ type: "text", text: "wake 1" }] },
    { id: "w2", role: "assistant", createdAt: 2, parts: [{ type: "text", text: "wake 2" }] },
    { id: "u1", role: "user", createdAt: 3, parts: [{ type: "text", text: "question" }] },
    { id: "a1", role: "assistant", createdAt: 4, parts: [{ type: "text", text: "answer" }] },
  ];
  const ids = splitGlobalProtectIterations(messages).map(round => round.messages.map(m => m.id).join(","));
  assert.deepEqual(ids, ["a1", "w2", "w1"]);
  const allLeading = splitGlobalProtectIterations(messages.slice(0, 2));
  assert.equal(allLeading.length, 2, "a session without any user message still has iterations");
});

test("protect walk with wire scope stops at the real budget instead of protecting everything", () => {
  const messages = [1, 2, 3].flatMap(nativeTurn);
  const options = { contextLimitTokens: 50_000, rawIterationCount: 10, tokenRatio: 0.35 };
  assert.equal(walkProtectBoundary(messages, options).boundary, undefined);
  const scoped = walkProtectBoundary(messages, { ...options, reasoningScope: SCOPE });
  assert.ok(scoped.boundary, "native-heavy iterations must exceed the protect budget");
  assert.ok(scoped.protectedTokens < scoped.protectBudget);
});

test("walkProtectBoundary always keeps newest iteration (age=1) even when a single tool result exceeds protectBudget", () => {
  const messages: Message[] = [
    { id: "u1", role: "user", createdAt: 1, parts: [{ type: "text", text: "old task" }] },
    { id: "a1", role: "assistant", createdAt: 2, parts: [{ type: "text", text: "old answer" }] },
    {
      id: "a2",
      role: "assistant",
      createdAt: 3,
      parts: [{ type: "tool_call", id: "c_big", name: "read_file", status: "done", arguments: { path: "/big.ts" }, argumentsRaw: '{"path":"/big.ts"}' }],
    },
    {
      id: "t2",
      role: "tool",
      toolCallId: "c_big",
      createdAt: 4,
      parts: [{ type: "tool_result", toolCallId: "c_big", returnCode: 0, content: [{ type: "text", text: "export const data = 1;\n".repeat(4_000) }] }],
    },
  ];
  // protectBudget = 20_000 * 0.2 = 4_000, while age=1 tool result is ~20k tokens
  const walk = walkProtectBoundary(messages, {
    contextLimitTokens: 20_000,
    rawIterationCount: 20,
    tokenRatio: 0.2,
  });
  assert.equal(walk.protectedIterations.length, 1);
  assert.equal(walk.protectedIterations[0]?.age, 1);
  assert.equal(walk.boundary?.age, 2, "boundary must push to age=2 so freshly returned tool output is not evaporated");

  // Explicit zero-protect (/end) still folds everything including age=1
  const endWalk = walkProtectBoundary(messages, {
    contextLimitTokens: 20_000,
    rawIterationCount: 0,
    tokenRatio: 0,
  });
  assert.equal(endWalk.protectedIterations.length, 0);
  assert.equal(endWalk.boundary?.age, 1);
});
