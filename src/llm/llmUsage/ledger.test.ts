import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  clearLlmUsage,
  finishLlmUsageRequest,
  llmUsageSession,
  llmUsageSnapshot,
  noteLlmUsageDelta,
  noteLlmUsageTurnStart,
  noteLlmUsageUsage,
  subscribeLlmUsage,
} from "./ledger.js";
import { costOfTokens, pricingForModel } from "./pricing.js";

const PARENT = "session-parent";
const CHILD = "session-child";

function delta(
  at: number,
  text: string,
  extra?: { requestId?: string; sessionId?: string; parentSessionId?: string; subagentId?: string },
) {
  noteLlmUsageDelta({
    requestId: extra?.requestId ?? "req-1",
    sessionId: extra?.sessionId ?? PARENT,
    ...(extra?.parentSessionId ? { parentSessionId: extra.parentSessionId } : {}),
    ...(extra?.subagentId ? { subagentId: extra.subagentId } : {}),
    text,
    at,
  });
}

describe("llm usage ledger", () => {
  it("reports an estimated live rate from streamed deltas", () => {
    clearLlmUsage();
    delta(1_000, "Thinking about the problem. ".repeat(20));
    delta(1_500, "More output text arriving now. ".repeat(20));
    const usage = llmUsageSession(PARENT, 1_600);
    assert.ok(usage);
    assert.equal(usage.live.estimated, true);
    assert.equal(usage.live.active, true);
    assert.ok(usage.live.tokensPerSecond > 0, "estimated tok/s");
    assert.ok(usage.live.charactersPerSecond > 0);
    assert.equal(usage.live.windowMs, 3_000);
  });

  it("drops the live rate once the stream goes quiet", () => {
    clearLlmUsage();
    delta(1_000, "streamed text");
    assert.equal(llmUsageSession(PARENT, 1_200)?.live.active, true);
    const idle = llmUsageSession(PARENT, 10_000);
    assert.equal(idle?.live.active, false);
    assert.equal(idle?.live.tokensPerSecond, 0);
    assert.equal(idle?.live.charactersPerSecond, 0);
  });

  it("publishes the quiet rate even when no further deltas arrive", async () => {
    clearLlmUsage();
    let unsubscribe = (): void => {};
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const seen: boolean[] = [];
    try {
      await new Promise<void>((resolve, reject) => {
        timeout = setTimeout(() => reject(new Error("No quiet-rate update")), 5_000);
        unsubscribe = subscribeLlmUsage(() => {
          const active = llmUsageSession(PARENT)?.live.active;
          if (active === undefined) return;
          seen.push(active);
          if (!active) resolve();
        });
        delta(Date.now(), "The last streamed output");
      });
      assert.deepEqual(seen, [true, false]);
    } finally {
      unsubscribe();
      clearTimeout(timeout);
      clearLlmUsage();
    }
  });

  it("uses provider usage for the authoritative per-request and per-turn totals", () => {
    clearLlmUsage();
    noteLlmUsageTurnStart(PARENT, 1_000);
    delta(1_100, "drafting an answer ".repeat(30));
    noteLlmUsageUsage({
      requestId: "req-1",
      sessionId: PARENT,
      model: "claude-sonnet-4-5",
      promptTokens: 12_000,
      completionTokens: 800,
      totalTokens: 12_800,
      cachedTokens: 4_000,
      at: 2_000,
    });
    finishLlmUsageRequest({ requestId: "req-1", characters: 600, at: 2_100 });

    const usage = llmUsageSession(PARENT, 2_200);
    assert.ok(usage);
    assert.equal(usage.turn.requests, 1);
    assert.equal(usage.turn.promptTokens, 12_000);
    assert.equal(usage.turn.completionTokens, 800);
    assert.equal(usage.turn.cachedTokens, 4_000);
    assert.equal(usage.turn.totalTokens, 12_800);
    assert.equal(usage.turn.estimated, false, "provider usage is not an estimate");
    assert.deepEqual(usage.lastRequest, usage.turn);
    assert.equal(usage.totals.totalTokens, 12_800);
    // 8000 fresh input @3 + 4000 cached @0.3 + 800 output @15 per 1M tokens
    assert.equal(usage.turn.costUsd, 0.0372);
  });

  it("keeps the running maximum when provider usage arrives in chunks", () => {
    clearLlmUsage();
    noteLlmUsageUsage({
      requestId: "req-chunks",
      sessionId: PARENT,
      model: "gpt-5",
      promptTokens: 1_000,
      completionTokens: 100,
      at: 1_000,
    });
    noteLlmUsageUsage({
      requestId: "req-chunks",
      sessionId: PARENT,
      model: "gpt-5",
      promptTokens: 1_000,
      completionTokens: 500,
      at: 1_100,
    });
    const usage = llmUsageSession(PARENT, 1_200);
    assert.equal(usage?.totals.completionTokens, 500);
    assert.equal(usage?.totals.totalTokens, 1_500);
    assert.equal(usage?.totals.requests, 1, "one request, not two");
  });

  it("falls back to the delta estimate and flags it when the provider stays silent", () => {
    clearLlmUsage();
    delta(1_000, "x".repeat(2_000));
    finishLlmUsageRequest({ requestId: "req-1", at: 1_500 });
    const usage = llmUsageSession(PARENT, 1_600);
    assert.ok(usage);
    assert.equal(usage.totals.estimated, true);
    assert.ok(usage.totals.completionTokens > 0);
    assert.equal(usage.totals.promptTokens, 0);
    assert.equal(usage.totals.costUsd, null, "unknown model has no price");
  });

  it("folds subagent usage into the parent turn and keeps the detail separate", () => {
    clearLlmUsage();
    noteLlmUsageTurnStart(PARENT, 1_000);
    noteLlmUsageUsage({
      requestId: "req-parent",
      sessionId: PARENT,
      model: "claude-sonnet-4-5",
      promptTokens: 1_000,
      completionTokens: 100,
      at: 1_100,
    });
    noteLlmUsageUsage({
      requestId: "req-child",
      sessionId: CHILD,
      parentSessionId: PARENT,
      subagentId: "sub-7",
      model: "claude-haiku-4-5",
      promptTokens: 500,
      completionTokens: 50,
      at: 1_200,
    });

    const parent = llmUsageSession(PARENT, 1_300);
    assert.ok(parent);
    assert.equal(parent.totals.totalTokens, 1_100, "own requests only");
    assert.equal(parent.total.totalTokens, 1_650, "own + subagent");
    assert.equal(parent.turn.totalTokens, 1_650, "subagent runs inside the parent turn");
    assert.equal(parent.children.length, 1);
    assert.equal(parent.children[0]?.sessionId, CHILD);
    assert.equal(parent.children[0]?.subagentId, "sub-7");
    assert.equal(parent.children[0]?.totals.totalTokens, 550);

    const snapshot = llmUsageSnapshot(1_300);
    assert.deepEqual(
      snapshot.sessions.map(entry => entry.sessionId),
      [PARENT],
      "subagent sessions are listed under their parent, not at the top level",
    );
    assert.equal(snapshot.global.totalTokens, 1_650, "every request counted once");
  });

  it("restarts the turn on a new prompt but keeps lifetime totals", () => {
    clearLlmUsage();
    noteLlmUsageTurnStart(PARENT, 1_000);
    noteLlmUsageUsage({
      requestId: "req-turn-1",
      sessionId: PARENT,
      model: "claude-sonnet-4-5",
      promptTokens: 1_000,
      completionTokens: 100,
      at: 1_100,
    });
    delta(4_999, "last output", { requestId: "req-turn-1" });
    noteLlmUsageTurnStart(PARENT, 5_000);
    assert.equal(llmUsageSession(PARENT, 5_000)?.live.active, false);
    noteLlmUsageUsage({
      requestId: "req-turn-2",
      sessionId: PARENT,
      model: "claude-sonnet-4-5",
      promptTokens: 2_000,
      completionTokens: 200,
      at: 5_100,
    });
    const usage = llmUsageSession(PARENT, 5_200);
    assert.equal(usage?.turn.totalTokens, 2_200, "current turn only");
    assert.equal(usage?.totals.totalTokens, 3_300, "lifetime keeps both turns");
    assert.equal(usage?.totals.requests, 2);
  });

  it("clears accounting per session", () => {
    clearLlmUsage();
    noteLlmUsageUsage({ requestId: "a", sessionId: PARENT, promptTokens: 10, completionTokens: 1 });
    noteLlmUsageUsage({ requestId: "b", sessionId: "other", promptTokens: 10, completionTokens: 1 });
    clearLlmUsage(PARENT);
    assert.equal(llmUsageSession(PARENT), null);
    assert.ok(llmUsageSession("other"));
    clearLlmUsage();
    assert.equal(llmUsageSnapshot().sessions.length, 0);
    assert.equal(llmUsageSnapshot().global.requests, 0);
  });
});

describe("llm usage pricing", () => {
  it("matches known model families and rejects unknown ones", () => {
    assert.equal(pricingForModel("claude-opus-4-1")?.label, "claude-opus");
    assert.equal(pricingForModel("claude-sonnet-4-5")?.label, "claude-sonnet");
    assert.equal(pricingForModel("my-local-model"), null);
    assert.equal(pricingForModel(undefined), null);
  });

  it("prices cached input separately from fresh input", () => {
    const pricing = pricingForModel("claude-sonnet-4-5");
    const cost = costOfTokens(pricing, {
      promptTokens: 1_000_000,
      cachedTokens: 1_000_000,
      cacheWriteTokens: 0,
      completionTokens: 0,
    });
    assert.equal(cost, 0.3, "fully cached prompt uses the cached rate");
  });
});
