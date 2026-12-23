import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createHostPluginLlmCompleter,
  parsePluginLlmCompleteRequest,
  sanitizePluginLlmError,
} from "./llmBridge.js";

describe("plugin opaque LLM bridge", () => {
  it("normalizes prompt + system convenience requests and clamps numeric bounds", () => {
    const req = parsePluginLlmCompleteRequest({
      system: "  You classify tickets. ",
      prompt: "Crash on launch",
      temperature: 5,
      maxTokens: 999_999,
      timeoutMs: 100,
      model: "gpt-4o-should-be-ignored",
      apiKey: "sk-should-be-ignored",
      providerId: "should-be-ignored",
    });

    assert.deepEqual(req.messages, [
      { role: "system", content: "You classify tickets." },
      { role: "user", content: "Crash on launch" },
    ]);
    assert.equal(req.temperature, 2);
    assert.equal(req.maxTokens, 32_768);
    assert.equal(req.timeoutMs, 5_000);
    assert.equal("model" in req, false);
    assert.equal("apiKey" in req, false);
    assert.equal("providerId" in req, false);
  });

  it("supports multi-turn messages, structured responseFormat, and plugin-local tool definitions", () => {
    const req = parsePluginLlmCompleteRequest({
      messages: [
        { role: "user", content: "Analyze screenshot" },
        {
          role: "user",
          content: [
            { type: "text", text: "What is shown?" },
            { type: "image_url", image_url: { url: "data:image/png;base64,AAAA", detail: "low" } },
          ],
        },
      ],
      responseFormat: {
        type: "json_schema",
        json_schema: {
          name: "Ticket",
          schema: { type: "object", properties: { severity: { type: "string" } } },
        },
      },
      tools: [
        {
          type: "function",
          function: {
            name: "lookup_local_db",
            description: "Query plugin SQLite DB",
            parameters: { type: "object", properties: { id: { type: "string" } } },
          },
        },
      ],
    });

    assert.equal(req.messages.length, 2);
    assert.equal(req.responseFormat?.type, "json_schema");
    assert.equal(req.tools?.[0]?.function.name, "lookup_local_db");
  });

  it("rejects empty or system-only requests", () => {
    assert.throws(() => parsePluginLlmCompleteRequest({}), /non-empty prompt/i);
    assert.throws(
      () => parsePluginLlmCompleteRequest({ system: "Only system" }),
      /non-empty prompt/i,
    );
  });

  it("sanitizes upstream errors so API keys, endpoints, and provider details never leak", () => {
    const secretLeak = sanitizePluginLlmError(
      new Error("POST https://api.secret-provider.internal/v1/chat failed with Bearer sk-proj-1234567890abcdef"),
    );
    assert.equal(secretLeak.includes("secret-provider.internal"), false);
    assert.equal(secretLeak.includes("sk-proj-1234567890abcdef"), false);
    assert.ok(secretLeak.includes("[endpoint]"));
    assert.ok(secretLeak.includes("[redacted]"));

    const missingKey = sanitizePluginLlmError(
      new Error('Missing API key for provider "MyPrivateOpenAI". Add it in Setting.'),
    );
    assert.equal(missingKey.includes("MyPrivateOpenAI"), false);
    assert.match(missingKey, /Assigned LLM is not configured/i);

    const authErr = sanitizePluginLlmError(new Error("HTTP 401 Unauthorized: invalid_api_key"));
    assert.match(authErr, /authentication failed/i);
  });

  it("sanitizes provider resolution errors inside createHostPluginLlmCompleter", async () => {
    const complete = createHostPluginLlmCompleter({
      resolveClientForPlugin: async () => {
        throw new Error('Unknown LLM provider "corp-internal-gpt".');
      },
    });
    await assert.rejects(
      () =>
        complete({
          pluginDir: "demo",
          llmProviderId: "corp-internal-gpt",
          request: { messages: [{ role: "user", content: "hi" }] },
        }),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.equal(msg.includes("corp-internal-gpt"), false);
        assert.match(msg, /Assigned LLM is not configured/i);
        return true;
      },
    );
  });
});
