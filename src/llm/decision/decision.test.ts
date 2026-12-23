import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  askDecision,
  choiceMargin,
  choiceProbability,
  decisionAdapterFor,
  DecisionError,
  listDecisionAdapters,
  resolveDecisionAdapter,
  type DecisionClientConfig,
} from "./index.js";
import { assessApproval, resetApprovalCacheForTests } from "../../tools/decisionModel/assessApproval.js";
import { locateTarget, screenElements } from "../../tools/computerUse/jevScreen.js";

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  resetApprovalCacheForTests();
});

describe("decision middle layer and Gemini Decisions adapter", () => {
  it("dispatches protocol adapters cleanly via registry", () => {
    assert.equal(decisionAdapterFor("systemone").id, "systemone");
    assert.equal(decisionAdapterFor("gemini").id, "gemini");
    assert.deepEqual(
      listDecisionAdapters().map((adapter) => adapter.id).sort(),
      ["gemini", "systemone"],
    );
    assert.equal(
      resolveDecisionAdapter({
        baseUrl: "https://generativelanguage.googleapis.com",
        model: "gemini-decision-2",
      }).id,
      "gemini",
    );
    assert.equal(
      resolveDecisionAdapter({
        baseUrl: "https://openrouter.ai/api",
        model: "google/gemini-decision-2",
      }).id,
      "systemone",
    );
    assert.equal(
      resolveDecisionAdapter({
        baseUrl: "https://proxy.example.com",
        model: "custom-model",
        apiProtocol: "gemini",
      }).id,
      "gemini",
    );
  });

  it("sends v1beta/decisions with x-goog-api-key, stringified state, mapped criteria, and parses total_input_tokens", async () => {
    let seenUrl = "";
    let seenHeaders: Record<string, string> = {};
    let seenBody: Record<string, unknown> = {};

    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      seenUrl = String(url);
      seenHeaders = (init?.headers ?? {}) as Record<string, string>;
      seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          answers: {
            is_safe: { type: "noul", noul: 0.996, confidence: 0.996 },
            route: {
              type: "choice",
              choice: "a",
              probabilities: { a: 0.92, b: 0.05, c: 0.03 },
              confidence: 0.92,
            },
            severity: {
              type: "score",
              score: 1.15,
              probabilities: { "0": 0.05, "1": 0.75, "2": 0.2 },
              legend: { "0": "Low", "1": "Medium", "2": "High" },
              confidence: 0.88,
            },
          },
          usage: {
            total_input_tokens: 412,
            total_output_tokens: 0,
            total_tokens: 412,
          },
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const client: DecisionClientConfig = {
      baseUrl: "https://generativelanguage.googleapis.com/v1",
      apiKey: "AIza-test-key",
      model: "models/gemini-decision-2",
    };

    const result = await askDecision(
      client,
      {
        state: { tool: "exec_command", command: "npm test" },
        questions: {
          is_safe: {
            type: "noul",
            instructions: "Is this command safe?",
            criteria: { true: "Read-only or test command", false: "Destructive command" },
          },
          route: {
            type: "choice",
            instructions: "Pick route",
            criteria: { a: "Primary", b: null, c: "Fallback" },
          },
          severity: {
            type: "score",
            instructions: "Rate severity",
            criteria: ["Low", "Medium", "High"],
          },
        },
      },
      { fetchImpl, purpose: "unit_test" },
    );

    assert.equal(seenUrl, "https://generativelanguage.googleapis.com/v1beta/decisions");
    assert.equal(seenHeaders["x-goog-api-key"], "AIza-test-key");
    assert.equal(seenHeaders.Authorization, undefined);
    assert.equal(seenBody.model, "gemini-decision-2");
    assert.equal(seenBody.state, undefined);
    assert.equal(
      seenBody.input,
      JSON.stringify({ tool: "exec_command", command: "npm test" }),
    );
    const questions = seenBody.questions as Record<string, Record<string, unknown>>;
    assert.deepEqual(questions.is_safe?.criteria, {
      true_description: "Read-only or test command",
      false_description: "Destructive command",
    });
    assert.deepEqual(questions.route?.criteria, { a: "Primary", b: "", c: "Fallback" });
    assert.deepEqual(questions.severity?.criteria, ["Low", "Medium", "High"]);

    assert.equal(result.protocol, "gemini");
    assert.equal(result.model, "gemini-decision-2");
    assert.equal(result.inputTokens, 412);
    assert.equal(result.answers.is_safe?.noul, 0.996);
    assert.equal(result.answers.is_safe?.confidence, 0.996);
    assert.equal(result.answers.route?.choice, "a");
    assert.equal(choiceProbability(result.answers.route), 0.92);
    assert.ok(Math.abs((result.answers.route?.confidence ?? 0) - 0.87) < 1e-9);
    assert.ok(Math.abs(choiceMargin(result.answers.route) - 0.87) < 1e-9);
    assert.equal(result.answers.severity?.score, 1.15);
    assert.equal(result.answers.severity?.legend["1"], "Medium");
  });

  it("passes multimodal content blocks through directly to Gemini input", async () => {
    let seenInput: unknown;
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      seenInput = (JSON.parse(String(init?.body)) as { input: unknown }).input;
      return new Response(
        JSON.stringify({
          answers: { visible: { type: "noul", noul: 0.99, confidence: 0.99 } },
          usage: { total_input_tokens: 256 },
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const blocks = [
      { type: "text", text: "Check screenshot" },
      { type: "image", mime_type: "image/png", data: "iVBORw0KGgo=", resolution: "high" },
    ];
    const result = await askDecision(
      {
        baseUrl: "https://generativelanguage.googleapis.com",
        apiKey: "AIza-test",
        model: "gemini-decision-2",
      },
      {
        state: blocks,
        questions: { visible: { type: "noul", instructions: "Is a modal visible?" } },
      },
      { fetchImpl },
    );
    assert.deepEqual(seenInput, blocks);
    assert.equal(result.answers.visible?.noul, 0.99);
  });

  it("normalizes ambiguous Gemini choice confidence to separation margin so upper business logic stays uncertain", async () => {
    const table = screenElements(
      [
        { text: "Save", frame: { x: 0, y: 0, width: 40, height: 16 }, center: { x: 20, y: 8 } },
        { text: "Save As", frame: { x: 0, y: 20, width: 60, height: 16 }, center: { x: 30, y: 28 } },
      ],
      { x: 0, y: 0, width: 800, height: 600 },
    );

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          answers: {
            target: {
              type: "choice",
              choice: "e1",
              probabilities: { e1: 0.56, e2: 0.43, none: 0.01 },
              confidence: 0.56,
            },
            present: { type: "noul", noul: 0.95, confidence: 0.95 },
          },
          usage: { total_input_tokens: 80 },
        }),
        { status: 200 },
      )) as typeof fetch;

    const found = await locateTarget(
      {
        baseUrl: "https://generativelanguage.googleapis.com",
        apiKey: "AIza-test",
        model: "gemini-decision-2",
      },
      { target: "Save button", table },
    );
    assert.equal(found.status, "uncertain");
    assert.equal(found.candidates.length, 2);
  });

  it("lets assessApproval run on Gemini Decision 2 without knowing the wire protocol", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          answers: {
            safe: { type: "noul", noul: 0.995, confidence: 0.995 },
            authorized: { type: "noul", noul: 0.98, confidence: 0.98 },
          },
          usage: { total_input_tokens: 150 },
        }),
        { status: 200 },
      )) as typeof fetch;

    const decision = await assessApproval(
      {
        toolName: "exec_command",
        args: { command: "npm run typecheck" },
        strictness: "standard",
      },
      {
        client: {
          baseUrl: "https://generativelanguage.googleapis.com",
          apiKey: "AIza-test",
          model: "gemini-decision-2",
        },
      },
    );
    assert.equal(decision.verdict, "approve");
    assert.equal(decision.model, "gemini-decision-2");
  });

  it("surfaces Gemini prompt_feedback blocks, HTTP 400 error codes, and choice option validation", async () => {
    const geminiClient: DecisionClientConfig = {
      baseUrl: "https://generativelanguage.googleapis.com",
      apiKey: "AIza-test",
      model: "gemini-decision-2",
    };

    await assert.rejects(
      askDecision(
        geminiClient,
        {
          state: "s",
          questions: {
            only_one: { type: "choice", instructions: "Pick", criteria: { none: "None" } },
          },
        },
        {
          fetchImpl: (async () => {
            throw new Error("should not call network");
          }) as typeof fetch,
        },
      ),
      (err: unknown) => err instanceof DecisionError && /2 to 255/.test(err.message),
    );

    await assert.rejects(
      askDecision(
        geminiClient,
        { state: "blocked", questions: { ok: { type: "noul", instructions: "Safe?" } } },
        {
          fetchImpl: (async () =>
            new Response(
              JSON.stringify({
                prompt_feedback: {
                  block_reason: "safety",
                  block_reason_message: "Blocked by input policy",
                },
              }),
              { status: 200 },
            )) as typeof fetch,
        },
      ),
      (err: unknown) =>
        err instanceof DecisionError &&
        /safety/.test(err.message) &&
        /Blocked by input policy/.test(err.message),
    );

    await assert.rejects(
      askDecision(
        geminiClient,
        { state: "bad", questions: { ok: { type: "noul", instructions: "Safe?" } } },
        {
          fetchImpl: (async () =>
            new Response(
              JSON.stringify({
                error: { code: "prohibited_content", message: "Request blocked" },
              }),
              { status: 400 },
            )) as typeof fetch,
        },
      ),
      (err: unknown) =>
        err instanceof DecisionError &&
        err.status === 400 &&
        /prohibited_content: Request blocked/.test(err.message),
    );
  });
});
