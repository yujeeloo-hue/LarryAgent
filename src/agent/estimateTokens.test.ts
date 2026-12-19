import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  estimateTokensForRequest,
  estimateTokensFromText,
  resolveDecisionTokens,
} from "./estimateTokens.js";

describe("resolveDecisionTokens", () => {
  it("prefers provider usedTokens when source is provider", () => {
    const result = resolveDecisionTokens(
      { usedTokens: 50_000, source: "provider" },
      80_000,
    );
    assert.deepEqual(result, {
      decisionTokens: 50_000,
      source: "provider",
    });
  });

  it("falls back to estimate when source is estimate", () => {
    const result = resolveDecisionTokens(
      { usedTokens: 12_000, source: "estimate" },
      15_000,
    );
    assert.deepEqual(result, {
      decisionTokens: 15_000,
      source: "estimate",
    });
  });

  it("falls back to estimate when provider usedTokens is 0", () => {
    const result = resolveDecisionTokens(
      { usedTokens: 0, source: "provider" },
      9_000,
    );
    assert.deepEqual(result, {
      decisionTokens: 9_000,
      source: "estimate",
    });
  });

  it("falls back to estimate when source is missing", () => {
    const result = resolveDecisionTokens({ usedTokens: 1_000 }, 2_000);
    assert.deepEqual(result, {
      decisionTokens: 2_000,
      source: "estimate",
    });
  });

  it("adds window growth since the measured request on top of the provider reading", () => {
    const result = resolveDecisionTokens(
      { usedTokens: 24_474, source: "provider", requestEstimateTokens: 29_478 },
      1_353_733,
    );
    assert.deepEqual(result, {
      decisionTokens: 24_474 + (1_353_733 - 29_478),
      source: "provider",
    });
  });

  it("keeps the provider reading when the window has not grown", () => {
    const result = resolveDecisionTokens(
      { usedTokens: 50_000, source: "provider", requestEstimateTokens: 70_000 },
      68_000,
    );
    assert.deepEqual(result, { decisionTokens: 50_000, source: "provider" });
  });

  it("uses the estimate for a legacy provider reading far below the window", () => {
    const result = resolveDecisionTokens(
      { usedTokens: 24_474, source: "provider" },
      1_353_733,
    );
    assert.deepEqual(result, { decisionTokens: 1_353_733, source: "estimate" });
  });
});

describe("estimateTokensForRequest breakdown", () => {
  it("attributes replayed reasoning_content to thinking instead of conversation", () => {
    const reasoning = "Let me carefully analyze every step of the context usage calculation before editing.";
    const withReasoning = estimateTokensForRequest(
      [
        { role: "system", content: "You are a helpful assistant." },
        { role: "user", content: "Explain the bug." },
        {
          role: "assistant",
          content: "Here is the root cause.",
          reasoning_content: reasoning,
        },
      ],
      undefined,
      true,
    );
    const withoutReasoning = estimateTokensForRequest(
      [
        { role: "system", content: "You are a helpful assistant." },
        { role: "user", content: "Explain the bug." },
        {
          role: "assistant",
          content: "Here is the root cause.",
        },
      ],
      undefined,
      true,
    );

    assert.ok(withReasoning.breakdown);
    assert.ok(withoutReasoning.breakdown);
    assert.equal(withReasoning.breakdown.thinking, estimateTokensFromText(reasoning));
    assert.equal(withReasoning.breakdown.conversation, withoutReasoning.breakdown.conversation);
    assert.equal(withoutReasoning.breakdown.thinking, undefined);
    assert.equal(
      Object.values(withReasoning.breakdown).reduce((sum, count) => sum + count, 0),
      withReasoning.raw,
    );
  });

  it("attributes native Responses reasoning items to thinking without double counting", () => {
    const encryptedItem = {
      type: "reasoning",
      id: "rs_1",
      summary: [],
      encrypted_content: "x".repeat(400),
    };
    const callItem = {
      type: "function_call",
      call_id: "call_1",
      name: "read_file",
      arguments: '{"path":"a.ts"}',
    };
    const encryptedOnly = estimateTokensForRequest(
      [
        { role: "user", content: "Check a.ts" },
        {
          role: "assistant",
          content: null,
          reasoning_content: "",
          tool_calls: [{ id: "call_1", type: "function", function: { name: "read_file", arguments: '{"path":"a.ts"}' } }],
          responsesOutput: {
            providerScope: "scope",
            responseId: "resp_1",
            status: "completed",
            stored: false,
            output: [encryptedItem, callItem],
          },
        },
      ],
      undefined,
      true,
    );
    const expectedNativeThinking = Math.ceil(JSON.stringify(encryptedItem).length / 4);
    assert.equal(encryptedOnly.breakdown?.thinking, expectedNativeThinking);
    assert.ok((encryptedOnly.breakdown?.toolActivity ?? 0) > 0);

    const plaintext = "Detailed chain of thought explaining every trade-off ".repeat(30);
    const withPlaintext = estimateTokensForRequest(
      [
        { role: "user", content: "Check a.ts" },
        {
          role: "assistant",
          content: "Done.",
          reasoning_content: plaintext,
          responsesOutput: {
            providerScope: "scope",
            responseId: "resp_2",
            status: "completed",
            stored: false,
            output: [{ type: "reasoning", id: "rs_2", summary: [{ type: "summary_text", text: "short" }] }],
          },
        },
      ],
      undefined,
      true,
    );
    assert.equal(withPlaintext.breakdown?.thinking, estimateTokensFromText(plaintext));
    assert.equal(
      Object.values(encryptedOnly.breakdown ?? {}).reduce((sum, n) => sum + n, 0),
      encryptedOnly.raw,
      "Responses API raw total must equal breakdown sum with zero double counting",
    );
    assert.equal(
      Object.values(withPlaintext.breakdown ?? {}).reduce((sum, n) => sum + n, 0),
      withPlaintext.raw,
    );
  });

  it("accounts for multimodal image_url parts and Anthropic thinking_blocks", () => {
    const imageMsg = estimateTokensForRequest(
      [
        {
          role: "user",
          content: [
            { type: "text", text: "Describe." },
            { type: "image_url", image_url: { url: "https://example.com/a.png" } },
            { type: "image_url", image_url: { url: "https://example.com/b.png", detail: "low" } },
          ],
        },
      ],
      undefined,
      true,
    );
    const textOnly = estimateTokensForRequest(
      [{ role: "user", content: "Describe." }],
      undefined,
      true,
    );
    assert.equal(imageMsg.raw - textOnly.raw, 1_300);

    const thinkingText = "Step-by-step analysis of cache invariants ".repeat(40);
    const anthropicThinking = estimateTokensForRequest(
      [
        {
          role: "assistant",
          content: "Done.",
          thinking_blocks: [
            { type: "thinking", thinking: thinkingText, signature: "sig" },
          ],
        },
      ],
      undefined,
      true,
    );
    assert.equal(anthropicThinking.breakdown?.thinking, estimateTokensFromText(thinkingText));
    assert.equal(
      Object.values(anthropicThinking.breakdown ?? {}).reduce((sum, n) => sum + n, 0),
      anthropicThinking.raw,
    );
  });
});
