import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { clearLlmUsage, llmUsageSession } from "../llmUsage/ledger.js";
import { beginLlmTimelineEntry, recordUserPrompt } from "./recorder.js";

describe("llm timeline feeds the usage ledger", () => {
  it("counts streamed deltas and commits provider usage per request", () => {
    clearLlmUsage();
    const session = "timeline-ledger-session";
    recordUserPrompt({ sessionId: session, label: "turn 1" });
    const entry = beginLlmTimelineEntry({
      sessionId: session,
      model: "claude-sonnet-4-5",
      stream: true,
      messageCount: 3,
      toolDefCount: 2,
    });
    assert.ok(entry);
    entry.observe({ type: "text_delta", text: "hello there ".repeat(20) });
    entry.observe({ type: "reasoning_delta", text: "thinking about it" });
    const live = llmUsageSession(session);
    assert.ok(live);
    assert.equal(live.live.active, true);
    assert.ok(live.live.tokensPerSecond > 0);

    entry.observe({
      type: "usage",
      promptTokens: 900,
      completionTokens: 120,
      totalTokens: 1_020,
      cachedTokens: 0,
    });
    entry.finish({ doneReason: "completed" });

    const usage = llmUsageSession(session);
    assert.ok(usage);
    assert.equal(usage.turn.requests, 1);
    assert.equal(usage.turn.totalTokens, 1_020);
    assert.equal(usage.turn.estimated, false);
    assert.ok(usage.turn.costUsd !== null);
  });

  it("attributes subagent requests to the parent session", () => {
    clearLlmUsage();
    const parent = "timeline-parent";
    const child = "timeline-child";
    const childEntry = beginLlmTimelineEntry({
      sessionId: child,
      parentSessionId: parent,
      subagentId: "explore-1",
      model: "claude-haiku-4-5",
      stream: false,
      messageCount: 2,
      toolDefCount: 0,
    });
    assert.ok(childEntry);
    childEntry.observe({ type: "usage", promptTokens: 400, completionTokens: 40 });
    childEntry.finish({ doneReason: "completed" });

    const parentUsage = llmUsageSession(parent);
    assert.ok(parentUsage);
    assert.equal(parentUsage.turn.totalTokens, 440);
    assert.equal(parentUsage.totals.requests, 0, "parent made no request of its own");
    assert.equal(parentUsage.total.requests, 1, "subagent request rolls into the parent total");
    assert.equal(parentUsage.children[0]?.subagentId, "explore-1");
  });

  it("does not reset the turn counter for a mid-turn steer prompt", () => {
    clearLlmUsage();
    const session = "timeline-steer";
    recordUserPrompt({ sessionId: session, label: "turn 1" });
    const entry = beginLlmTimelineEntry({
      sessionId: session,
      model: "gpt-5",
      stream: false,
      messageCount: 1,
      toolDefCount: 0,
    });
    assert.ok(entry);
    entry.observe({ type: "usage", promptTokens: 100, completionTokens: 10 });
    entry.finish({ doneReason: "completed" });
    recordUserPrompt({ sessionId: session, label: "steer · keep going", clearPrevious: false });
    assert.equal(llmUsageSession(session)?.turn.requests, 1, "steer keeps the turn totals");
  });
});
