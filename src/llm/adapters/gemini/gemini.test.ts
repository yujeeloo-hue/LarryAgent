import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { chatCompletionOnce, streamChatCompletion } from "../../openaiCompatibleClient.js";
import type { StreamEvent } from "../../streamEvents.js";
import type { OpenAiCompatibleClientConfig } from "../../types.js";
import { geminiAdapter } from "./adapter.js";
import {
  buildGeminiBody,
  GEMINI_SKIP_THOUGHT_SIGNATURE,
  geminiErrorMessage,
  geminiThinkingConfigFor,
  parseGeminiUsage,
} from "./wire.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

const BASE: OpenAiCompatibleClientConfig = {
  baseUrl: "https://generativelanguage.googleapis.com/v1beta",
  apiKey: "AQ.test-key",
  model: "gemini-3-flash-preview",
};

function sse(frames: unknown[]): Response {
  const body = frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("");
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

async function collect(
  config: OpenAiCompatibleClientConfig,
  options: Parameters<typeof streamChatCompletion>[1],
): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of streamChatCompletion(config, options)) {
    events.push(event);
  }
  return events;
}

describe("Gemini wire serialization", () => {
  it("maps leading system messages to systemInstruction and preserves mid-conversation system notes in user order", () => {
    const body = buildGeminiBody(BASE, {
      messages: [
        { role: "system", content: "Sys A" },
        { role: "system", content: "Sys B" },
        { role: "user", content: "Hello" },
        { role: "assistant", content: "Hi" },
        { role: "system", content: "Mid note" },
        { role: "user", content: "Next" },
      ],
    });
    assert.deepEqual(body.systemInstruction, {
      parts: [{ text: "Sys A" }, { text: "Sys B" }],
    });
    assert.deepEqual(body.contents, [
      { role: "user", parts: [{ text: "Hello" }] },
      { role: "model", parts: [{ text: "Hi" }] },
      { role: "user", parts: [{ text: "Mid note" }, { text: "Next" }] },
    ]);
  });

  it("merges parallel tool results and trailing user overlay into one user turn and maps tool names", () => {
    const body = buildGeminiBody(BASE, {
      messages: [
        { role: "user", content: "Check two zones" },
        {
          role: "assistant",
          content: null,
          reasoning_content: "internal thought should not leak as text",
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              function: { name: "get_time", arguments: '{"tz":"UTC"}' },
              thoughtSignature: "sig-first",
            },
            {
              id: "call_2",
              type: "function",
              function: { name: "get_time", arguments: '{"tz":"Asia/Shanghai"}' },
            },
          ],
        },
        { role: "tool", tool_call_id: "call_1", content: "01:00Z" },
        { role: "tool", tool_call_id: "call_2", content: "09:00+08" },
        { role: "user", content: "[phase overlay]" },
      ],
    });
    assert.deepEqual(body.contents, [
      { role: "user", parts: [{ text: "Check two zones" }] },
      {
        role: "model",
        parts: [
          {
            functionCall: { id: "call_1", name: "get_time", args: { tz: "UTC" } },
            thoughtSignature: "sig-first",
          },
          {
            functionCall: { id: "call_2", name: "get_time", args: { tz: "Asia/Shanghai" } },
          },
        ],
      },
      {
        role: "user",
        parts: [
          { functionResponse: { id: "call_1", name: "get_time", response: { output: "01:00Z" } } },
          { functionResponse: { id: "call_2", name: "get_time", response: { output: "09:00+08" } } },
          { text: "[phase overlay]" },
        ],
      },
    ]);
  });

  it("adds skip_thought_signature_validator on the first call when replaying unsigned tool history", () => {
    const body = buildGeminiBody(BASE, {
      messages: [
        { role: "user", content: "Run tools" },
        {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "c1", type: "function", function: { name: "a", arguments: "{}" } },
            { id: "c2", type: "function", function: { name: "b", arguments: "{}" } },
          ],
        },
        { role: "tool", tool_call_id: "c1", content: "ok1" },
        { role: "tool", tool_call_id: "c2", content: "ok2" },
      ],
    });
    const modelTurn = (body.contents as Array<{ parts: Array<Record<string, unknown>> }>)[1]!;
    assert.equal(modelTurn.parts[0]!.thoughtSignature, GEMINI_SKIP_THOUGHT_SIGNATURE);
    assert.equal(modelTurn.parts[1]!.thoughtSignature, undefined);
  });

  it("converts base64 data URIs to inlineData and remote URLs to fileData", () => {
    const body = buildGeminiBody(BASE, {
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Describe" },
            { type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } },
            { type: "image_url", image_url: { url: "https://cdn.example/shot.webp?v=1" } },
          ],
        },
      ],
    });
    assert.deepEqual(body.contents, [
      {
        role: "user",
        parts: [
          { text: "Describe" },
          { inlineData: { mimeType: "image/png", data: "QUJD" } },
          { fileData: { fileUri: "https://cdn.example/shot.webp?v=1", mimeType: "image/webp" } },
        ],
      },
    ]);
  });

  it("emits tool declarations via parametersJsonSchema and generationConfig fields", () => {
    const schema = {
      type: "object",
      properties: { args: { type: ["array", "string"] } },
      additionalProperties: false,
    };
    const body = buildGeminiBody(
      { ...BASE, reasoningEffort: "high" },
      {
        messages: [{ role: "user", content: "hi" }],
        tools: [
          {
            type: "function",
            function: { name: "custom_tool", description: "desc", parameters: schema, strict: false },
          },
        ],
        responseFormat: {
          type: "json_schema",
          json_schema: { name: "out", strict: false, schema: { type: "object", properties: { ok: { type: "boolean" } } } },
        },
        extraBody: { max_tokens: 256, temperature: 0.2, top_p: 0.9, stop: ["END"] },
      },
    );
    assert.deepEqual(body.tools, [
      { functionDeclarations: [{ name: "custom_tool", description: "desc", parametersJsonSchema: schema }] },
    ]);
    assert.deepEqual(body.generationConfig, {
      maxOutputTokens: 256,
      temperature: 0.2,
      topP: 0.9,
      stopSequences: ["END"],
      responseMimeType: "application/json",
      responseJsonSchema: { type: "object", properties: { ok: { type: "boolean" } } },
      thinkingConfig: { thinkingLevel: "HIGH", includeThoughts: true },
    });
  });

  it("maps thinkingConfig safely per Gemini model family", () => {
    assert.deepEqual(geminiThinkingConfigFor("gemini-4-neon", "xhigh"), {
      thinkingLevel: "XHIGH",
      includeThoughts: true,
    });
    assert.deepEqual(geminiThinkingConfigFor("gemini-4-hydrogen", "max"), {
      thinkingLevel: "XHIGH",
      includeThoughts: true,
    });
    assert.deepEqual(geminiThinkingConfigFor("gemini-4-neon", "off"), {
      thinkingLevel: "LOW",
    });
    assert.deepEqual(geminiThinkingConfigFor("gemini-4-neon", "minimal"), {
      thinkingLevel: "LOW",
      includeThoughts: true,
    });
    assert.deepEqual(geminiThinkingConfigFor("gemini-4-carbon", "xhigh"), {
      thinkingLevel: "HIGH",
      includeThoughts: true,
    });
    assert.deepEqual(geminiThinkingConfigFor("gemini-4-argon", "off"), {
      thinkingLevel: "LOW",
    });
    assert.deepEqual(geminiThinkingConfigFor("gemini-3-pro-preview", "medium"), {
      thinkingLevel: "HIGH",
      includeThoughts: true,
    });
    assert.deepEqual(geminiThinkingConfigFor("gemini-3.1-pro-preview", "off"), {
      thinkingLevel: "LOW",
    });
    assert.deepEqual(geminiThinkingConfigFor("gemini-pro-latest", "minimal"), {
      thinkingLevel: "LOW",
      includeThoughts: true,
    });
    assert.deepEqual(geminiThinkingConfigFor("gemini-3.5-flash-lite", "off"), {
      thinkingLevel: "MINIMAL",
    });
    assert.deepEqual(geminiThinkingConfigFor("gemini-3-flash-preview", "off"), {
      thinkingLevel: "MINIMAL",
    });
    assert.deepEqual(geminiThinkingConfigFor("gemini-3.6-flash", "minimal"), {
      thinkingLevel: "MINIMAL",
    });
    assert.deepEqual(geminiThinkingConfigFor("gemini-3.8-flash", "minimal"), {
      thinkingLevel: "LOW",
      includeThoughts: true,
    });
    assert.deepEqual(geminiThinkingConfigFor("gemini-3.8-flash", "off"), {
      thinkingLevel: "LOW",
    });
    assert.deepEqual(geminiThinkingConfigFor("gemini-2.5-flash", "off"), {
      thinkingBudget: 0,
    });
    assert.deepEqual(geminiThinkingConfigFor("gemini-2.5-flash", "medium"), {
      thinkingBudget: 8192,
      includeThoughts: true,
    });
    assert.deepEqual(geminiThinkingConfigFor("gemini-2.5-pro", "off"), {
      thinkingBudget: 128,
    });
    assert.equal(geminiThinkingConfigFor("gemini-2.0-flash", "low"), undefined);
    assert.equal(geminiThinkingConfigFor("gemma-4-31b-it", "medium"), undefined);
  });

  it("parses usageMetadata including thoughtsTokenCount and cachedContentTokenCount", () => {
    assert.deepEqual(
      parseGeminiUsage({
        promptTokenCount: 94,
        candidatesTokenCount: 19,
        thoughtsTokenCount: 29,
        totalTokenCount: 142,
        cachedContentTokenCount: 40,
      }),
      {
        type: "usage",
        promptTokens: 94,
        completionTokens: 48,
        totalTokens: 142,
        cachedTokens: 40,
      },
    );
  });

  it("unwraps both object and array Google error envelopes", () => {
    assert.equal(
      geminiErrorMessage(400, JSON.stringify({ error: { message: "bad field" } })),
      "bad field",
    );
    assert.equal(
      geminiErrorMessage(400, JSON.stringify([{ error: { message: "array error" } }])),
      "array error",
    );
  });
});

describe("Gemini HTTP streaming and completion", () => {
  it("streams SSE with x-goog-api-key, no Authorization or prompt_cache_key, thoughts, and parallel tool calls", async () => {
    let seenUrl = "";
    let seenHeaders: Record<string, string> = {};
    let seenBody: Record<string, unknown> = {};
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      seenUrl = String(input);
      seenHeaders = (init?.headers ?? {}) as Record<string, string>;
      seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return sse([
        {
          candidates: [
            { content: { role: "model", parts: [{ text: "Planning...", thought: true }] } },
          ],
        },
        {
          candidates: [
            {
              content: {
                role: "model",
                parts: [
                  {
                    functionCall: { id: "call_a", name: "get_time", args: { tz: "UTC" } },
                    thoughtSignature: "sig-abc",
                  },
                ],
              },
            },
          ],
        },
        {
          candidates: [
            {
              content: {
                role: "model",
                parts: [
                  {
                    functionCall: { id: "call_b", name: "get_time", args: { tz: "Asia/Shanghai" } },
                  },
                ],
              },
            },
          ],
        },
        {
          candidates: [{ content: { role: "model", parts: [{ text: "" }] }, finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 7, totalTokenCount: 22 },
        },
      ]);
    }) as typeof fetch;

    const events = await collect(
      { ...BASE, model: "models/gemini-3-flash-preview", reasoningEffort: "low" },
      {
        messages: [{ role: "user", content: "Check times" }],
        meta: { sessionId: "sess-42" },
      },
    );

    assert.equal(
      seenUrl,
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:streamGenerateContent?alt=sse",
    );
    assert.equal(seenHeaders["x-goog-api-key"], "AQ.test-key");
    assert.equal(seenHeaders.Authorization, undefined);
    assert.equal(seenHeaders["X-Session-ID"], "sess-42");
    assert.equal("prompt_cache_key" in seenBody, false);

    assert.deepEqual(
      events.filter((e) => e.type === "reasoning_delta").map((e) => e.text),
      ["Planning..."],
    );
    const toolCalls = events.filter((e) => e.type === "tool_call");
    assert.deepEqual(toolCalls, [
      {
        type: "tool_call",
        id: "call_a",
        name: "get_time",
        arguments: { tz: "UTC" },
        argumentsRaw: '{"tz":"UTC"}',
        thoughtSignature: "sig-abc",
      },
      {
        type: "tool_call",
        id: "call_b",
        name: "get_time",
        arguments: { tz: "Asia/Shanghai" },
        argumentsRaw: '{"tz":"Asia/Shanghai"}',
      },
    ]);
    assert.ok(events.some((e) => e.type === "usage" && e.completionTokens === 12 && e.totalTokens === 22));
    assert.deepEqual(events.at(-1), { type: "done", reason: "completed" });
  });

  it("drops pending tool calls when stream ends without finishReason or hits MAX_TOKENS", async () => {
    globalThis.fetch = (async () =>
      sse([
        {
          candidates: [
            { content: { parts: [{ functionCall: { name: "write_file", args: { path: "a" } } }] } },
          ],
        },
      ])) as typeof fetch;
    const eofEvents = await collect(BASE, { messages: [{ role: "user", content: "hi" }] });
    assert.equal(eofEvents.some((e) => e.type === "tool_call"), false);
    assert.ok(eofEvents.some((e) => e.type === "error" && /before completion/i.test(e.message)));
    assert.deepEqual(eofEvents.at(-1), { type: "done", reason: "error" });

    globalThis.fetch = (async () =>
      sse([
        {
          candidates: [
            {
              content: { parts: [{ functionCall: { name: "write_file", args: { path: "a" } } }] },
              finishReason: "MAX_TOKENS",
            },
          ],
        },
      ])) as typeof fetch;
    const truncated = await collect(BASE, { messages: [{ role: "user", content: "hi" }] });
    assert.equal(truncated.some((e) => e.type === "tool_call"), false);
    assert.ok(truncated.some((e) => e.type === "error" && /MAX_TOKENS/.test(e.message)));
    assert.deepEqual(truncated.at(-1), { type: "done", reason: "error" });
  });

  it("retries once without thinkingConfig when a Gemini model rejects it with HTTP 400", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(body);
      if (bodies.length === 1) {
        return new Response(
          JSON.stringify({ error: { code: 400, message: "Thinking level MINIMAL is not supported for this model." } }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }
      return sse([{ candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }] }]);
    }) as typeof fetch;

    const events = await collect(
      { ...BASE, model: "gemini-3.5-flash", reasoningEffort: "minimal" },
      { messages: [{ role: "user", content: "hi" }] },
    );
    assert.equal(bodies.length, 2);
    assert.ok((bodies[0]!.generationConfig as Record<string, unknown>)?.thinkingConfig);
    assert.equal((bodies[1]!.generationConfig as Record<string, unknown> | undefined)?.thinkingConfig, undefined);
    assert.equal(events.filter((e) => e.type === "text_delta").map((e) => e.text).join(""), "ok");
    assert.deepEqual(events.at(-1), { type: "done", reason: "completed" });
  });

  it("completes non-streaming generateContent and falls back from responseJsonSchema on 400", async () => {
    const urls: string[] = [];
    const bodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      urls.push(String(input));
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (bodies.length === 1) {
        return new Response(
          JSON.stringify({ error: { code: 400, message: "responseJsonSchema is not supported" } }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }
      return Response.json({
        candidates: [
          {
            content: {
              role: "model",
              parts: [
                { text: "internal note", thought: true },
                { text: '{"ok":true}' },
              ],
            },
            finishReason: "STOP",
          },
        ],
      });
    }) as typeof fetch;

    const result = await chatCompletionOnce(BASE, {
      messages: [{ role: "user", content: "return json" }],
      responseFormat: {
        type: "json_schema",
        json_schema: { name: "r", strict: false, schema: { type: "object", properties: { ok: { type: "boolean" } } } },
      },
    });
    assert.equal(result.content, '{"ok":true}');
    assert.equal(
      urls[0],
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent",
    );
    assert.ok((bodies[0]!.generationConfig as Record<string, unknown>).responseJsonSchema);
    assert.equal((bodies[1]!.generationConfig as Record<string, unknown>).responseJsonSchema, undefined);
    assert.equal((bodies[1]!.generationConfig as Record<string, unknown>).responseMimeType, "application/json");
  });

  it("respects rawEndpoint verbatim", async () => {
    let seenUrl = "";
    globalThis.fetch = (async (input: string | URL | Request) => {
      seenUrl = String(input);
      return Response.json({
        candidates: [{ content: { parts: [{ text: "raw ok" }] }, finishReason: "STOP" }],
      });
    }) as typeof fetch;

    const result = await chatCompletionOnce(
      {
        baseUrl: "https://proxy.example/custom/gemini-invoke?token=abc",
        apiKey: "k",
        model: "gemini-3-flash-preview",
        apiProtocol: "gemini",
        rawEndpoint: true,
      },
      { messages: [{ role: "user", content: "hi" }] },
    );
    assert.equal(result.content, "raw ok");
    assert.equal(seenUrl, "https://proxy.example/custom/gemini-invoke?token=abc");
  });
});

describe("Gemini hosted tools", () => {
  it("filters hosted tools on geminiAdapter and maps them alongside functionDeclarations", () => {
    const exposed = geminiAdapter.hostedTools({
      ...BASE,
      responsesTools: [
        { type: "web_search", search_context_size: "high" },
        { type: "google_search", timeRangeFilter: { startTime: "2026-01-01T00:00:00Z" } },
        { type: "url_context" },
        { type: "code_interpreter", container: { type: "auto" } },
        { type: "file_search", vector_store_ids: ["vs_1"] },
        { type: "image_generation" },
        { type: "mcp", server_label: "docs" },
      ],
    });
    assert.deepEqual(
      exposed.map((tool) => tool.type),
      ["web_search", "google_search", "url_context", "code_interpreter"],
    );

    const body = buildGeminiBody(BASE, {
      messages: [{ role: "user", content: "search news" }],
      tools: [
        {
          type: "function",
          function: {
            name: "read_file",
            description: "Read a file",
            parameters: { type: "object", properties: { path: { type: "string" } } },
          },
        },
      ],
      nativeTools: [...exposed],
    });
    assert.deepEqual(body.tools, [
      {
        functionDeclarations: [
          {
            name: "read_file",
            description: "Read a file",
            parametersJsonSchema: { type: "object", properties: { path: { type: "string" } } },
          },
        ],
      },
      { googleSearch: {} },
      { urlContext: {} },
      { codeExecution: {} },
    ]);
    assert.deepEqual(body.toolConfig, {
      includeServerSideToolInvocations: true,
    });

    const bodyPreservingToolConfig = buildGeminiBody(BASE, {
      messages: [{ role: "user", content: "search news" }],
      tools: [
        {
          type: "function",
          function: {
            name: "read_file",
            parameters: { type: "object" },
          },
        },
      ],
      nativeTools: [{ type: "google_search" }],
      extraBody: {
        toolConfig: {
          functionCallingConfig: { mode: "AUTO" },
        },
      },
    });
    assert.deepEqual(bodyPreservingToolConfig.toolConfig, {
      functionCallingConfig: { mode: "AUTO" },
      includeServerSideToolInvocations: true,
    });

    const bodyExplicitOff = buildGeminiBody(BASE, {
      messages: [{ role: "user", content: "search news" }],
      tools: [{ type: "function", function: { name: "read_file", parameters: { type: "object" } } }],
      nativeTools: [{ type: "google_search" }],
      extraBody: {
        toolConfig: {
          includeServerSideToolInvocations: false,
        },
      },
    });
    assert.deepEqual(bodyExplicitOff.toolConfig, {
      includeServerSideToolInvocations: false,
    });

    const bodyWithGeminiOptions = buildGeminiBody(BASE, {
      messages: [{ role: "user", content: "search news" }],
      nativeTools: [{ type: "google_search", timeRangeFilter: { startTime: "2026-01-01T00:00:00Z" } }],
    });
    assert.deepEqual(bodyWithGeminiOptions.tools, [
      { googleSearch: { timeRangeFilter: { startTime: "2026-01-01T00:00:00Z" } } },
    ]);
    assert.equal(bodyWithGeminiOptions.toolConfig, undefined);
  });

  it("emits hosted_tool events for groundingMetadata, urlContextMetadata, and code execution parts", async () => {
    let sentBody: Record<string, unknown> = {};
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return sse([
        {
          candidates: [
            {
              content: {
                parts: [
                  { executableCode: { language: "PYTHON", code: "print(21 * 2)" } },
                ],
              },
            },
          ],
        },
        {
          candidates: [
            {
              content: {
                parts: [
                  { codeExecutionResult: { outcome: "OUTCOME_OK", output: "42\n" } },
                  { text: "The answer is 42." },
                ],
              },
              groundingMetadata: {
                webSearchQueries: ["answer to everything", "answer to everything"],
                groundingChunks: [
                  { web: { uri: "https://example.com/guide", title: "Guide" } },
                  { web: { uri: "javascript:alert(1)", title: "Bad" } },
                ],
              },
              urlContextMetadata: {
                urlMetadata: [
                  {
                    retrievedUrl: "https://example.com/spec",
                    urlRetrievalStatus: "URL_RETRIEVAL_STATUS_SUCCESS",
                  },
                ],
              },
              finishReason: "STOP",
            },
          ],
        },
      ]);
    }) as typeof fetch;

    const events = await collect(BASE, {
      messages: [{ role: "user", content: "compute and search" }],
      nativeTools: [
        { type: "google_search" },
        { type: "url_context" },
        { type: "code_execution" },
      ],
    });

    assert.deepEqual(sentBody.tools, [
      { googleSearch: {} },
      { urlContext: {} },
      { codeExecution: {} },
    ]);

    const hosted = events.filter((event) => event.type === "hosted_tool");
    assert.equal(hosted.length, 4);
    assert.deepEqual(hosted[0], {
      type: "hosted_tool",
      id: "gemini_code_exec_1",
      name: "code_interpreter_call",
      status: "in_progress",
      item: { type: "code_interpreter_call", language: "PYTHON", code: "print(21 * 2)" },
    });
    assert.deepEqual(hosted[1], {
      type: "hosted_tool",
      id: "gemini_code_exec_1",
      name: "code_interpreter_call",
      status: "completed",
      item: {
        type: "code_interpreter_call",
        language: "PYTHON",
        code: "print(21 * 2)",
        outcome: "OUTCOME_OK",
        output: "42\n",
      },
    });
    assert.deepEqual(hosted[2], {
      type: "hosted_tool",
      id: "gemini_web_search_1",
      name: "web_search_call",
      status: "completed",
      item: {
        type: "web_search_call",
        action: {
          type: "search",
          query: "answer to everything",
          queries: ["answer to everything"],
          sources: [{ url: "https://example.com/guide", title: "Guide" }],
        },
      },
    });
    assert.deepEqual(hosted[3], {
      type: "hosted_tool",
      id: "gemini_url_context_1",
      name: "url_context_call",
      status: "completed",
      item: {
        type: "url_context_call",
        action: {
          type: "open_page",
          url: "https://example.com/spec",
          sources: [{ url: "https://example.com/spec" }],
        },
        urls: [{ url: "https://example.com/spec", status: "URL_RETRIEVAL_STATUS_SUCCESS" }],
      },
    });
  });

  it("drops hosted tools and retries with functionDeclarations when the endpoint rejects combining them", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      if (bodies.length === 1) {
        return Response.json(
          { error: { message: "Tool use with function calling is unsupported" } },
          { status: 400 },
        );
      }
      return sse([
        {
          candidates: [
            {
              content: { parts: [{ text: "fallback reply" }] },
              finishReason: "STOP",
            },
          ],
        },
      ]);
    }) as typeof fetch;

    const events = await collect(BASE, {
      messages: [{ role: "user", content: "hello" }],
      tools: [{ type: "function", function: { name: "get_time", parameters: { type: "object" } } }],
      nativeTools: [{ type: "google_search" }],
    });

    assert.equal(bodies.length, 2);
    assert.equal((bodies[0]!.tools as unknown[]).length, 2);
    assert.deepEqual(bodies[1]!.tools, [
      { functionDeclarations: [{ name: "get_time", parametersJsonSchema: { type: "object" } }] },
    ]);
    const fallbackEvent = events.find((event) => event.type === "hosted_tool");
    assert.deepEqual(fallbackEvent, {
      type: "hosted_tool",
      id: "gemini_hosted_fallback_1",
      name: "web_search_call",
      status: "failed",
      item: {
        type: "web_search_call",
        error: { message: "Tool use with function calling is unsupported" },
      },
    });
    assert.ok(events.some((event) => event.type === "text_delta" && event.text === "fallback reply"));
    assert.ok(events.some((event) => event.type === "done" && event.reason === "completed"));
  });

  it("strips includeServerSideToolInvocations and retries while keeping hosted tools when the endpoint rejects that field", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      if (bodies.length === 1) {
        return Response.json(
          {
            error: {
              message: "Invalid JSON payload received. Unknown name \"includeServerSideToolInvocations\" at 'tool_config': Cannot find field.",
            },
          },
          { status: 400 },
        );
      }
      return sse([
        {
          candidates: [
            {
              content: { parts: [{ text: "vertex ok" }] },
              groundingMetadata: { webSearchQueries: ["latest gemini"] },
              finishReason: "STOP",
            },
          ],
        },
      ]);
    }) as typeof fetch;

    const events = await collect(BASE, {
      messages: [{ role: "user", content: "search" }],
      tools: [{ type: "function", function: { name: "get_time", parameters: { type: "object" } } }],
      nativeTools: [{ type: "google_search" }, { type: "url_context" }],
    });

    assert.equal(bodies.length, 2);
    assert.deepEqual(bodies[0]!.toolConfig, { includeServerSideToolInvocations: true });
    assert.equal(bodies[1]!.toolConfig, undefined);
    assert.deepEqual(bodies[1]!.tools, [
      { functionDeclarations: [{ name: "get_time", parametersJsonSchema: { type: "object" } }] },
      { googleSearch: {} },
      { urlContext: {} },
    ]);
    assert.equal(
      events.some((event) => event.type === "hosted_tool" && event.status === "failed"),
      false,
    );
    assert.ok(
      events.some((event) => event.type === "hosted_tool" && event.name === "web_search_call" && event.status === "completed"),
    );
    assert.ok(events.some((event) => event.type === "text_delta" && event.text === "vertex ok"));
  });
});
