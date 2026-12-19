import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { chatCompletionOnce, streamChatCompletion } from "../../openaiCompatibleClient.js";
import type { StreamEvent } from "../../streamEvents.js";
import type { OpenAiCompatibleClientConfig } from "../../types.js";
import { anthropicAdapter } from "./adapter.js";
import {
  ANTHROPIC_DEFAULT_CODE_EXECUTION_TYPE,
  ANTHROPIC_DEFAULT_WEB_FETCH_TYPE,
  ANTHROPIC_DEFAULT_WEB_SEARCH_TYPE,
  anthropicHostedToolsToWire,
  anthropicThinkingConfigFor,
  buildAnthropicBody,
  filterAnthropicHostedTools,
  mergeAnthropicUsage,
  parseAnthropicUsage,
} from "./wire.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

const CONFIG: OpenAiCompatibleClientConfig = {
  baseUrl: "https://api.anthropic.com",
  apiKey: "sk-ant-test",
  model: "claude-sonnet-4-5-20250929",
  apiProtocol: "anthropic",
};

function sseResponse(events: Array<{ event?: string; data: unknown }>): Response {
  const payload = events
    .map(
      (entry) =>
        `${entry.event ? `event: ${entry.event}\n` : ""}data: ${JSON.stringify(entry.data)}\n\n`,
    )
    .join("");
  return new Response(payload, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("Anthropic wire body construction", () => {
  it("extracts leading system messages, merges consecutive tool results before user text, and maps images & tools", () => {
    const body = buildAnthropicBody(CONFIG, {
      messages: [
        { role: "system", content: "You are helpful." },
        { role: "system", content: "Be concise." },
        {
          role: "user",
          content: [
            { type: "text", text: "Inspect these" },
            { type: "image_url", image_url: { url: "data:image/jpg;base64,QUJD" } },
            { type: "image_url", image_url: { url: "https://cdn.example.com/pic.png" } },
          ],
        },
        {
          role: "assistant",
          content: "Calling tool.",
          thinking_blocks: [
            { type: "thinking", thinking: "Step 1", signature: "sig-1" },
            { type: "redacted_thinking", data: "opaque-redacted" },
          ],
          tool_calls: [
            {
              id: "toolu_1",
              type: "function",
              function: { name: "read_file", arguments: '{"path":"a.ts"}' },
            },
            {
              id: "toolu_2",
              type: "function",
              function: { name: "capture", arguments: "{}" },
            },
          ],
        },
        { role: "tool", tool_call_id: "toolu_1", content: "file contents" },
        {
          role: "tool",
          tool_call_id: "toolu_2",
          content: [
            { type: "text", text: "captured" },
            { type: "image_url", image_url: { url: "data:image/png;base64,WFlZ" } },
          ],
        },
        { role: "user", content: "Continue" },
      ],
      tools: [
        {
          type: "function",
          function: {
            name: "read_file",
            description: "Read a file",
            parameters: {
              type: "object",
              properties: { path: { type: "string" } },
              required: ["path"],
            },
          },
        },
      ],
      stream: true,
    });

    assert.equal(body.model, CONFIG.model);
    assert.equal(body.stream, true);
    assert.equal(body.max_tokens, 16_384);

    const system = body.system as Array<Record<string, unknown>>;
    assert.equal(system.length, 2);
    assert.equal(system[0]!.text, "You are helpful.");
    assert.equal(system[1]!.text, "Be concise.");
    assert.deepEqual(system[1]!.cache_control, { type: "ephemeral" });

    const tools = body.tools as Array<Record<string, unknown>>;
    assert.equal(tools.length, 1);
    assert.equal(tools[0]!.name, "read_file");
    assert.deepEqual(tools[0]!.input_schema, {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
    });
    assert.deepEqual(tools[0]!.cache_control, { type: "ephemeral" });

    const messages = body.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
    assert.equal(messages.length, 3);
    assert.equal(messages[0]!.role, "user");
    assert.deepEqual(messages[0]!.content[1], {
      type: "image",
      source: { type: "base64", media_type: "image/jpeg", data: "QUJD" },
    });
    assert.deepEqual(messages[0]!.content[2], {
      type: "image",
      source: { type: "url", url: "https://cdn.example.com/pic.png" },
      cache_control: { type: "ephemeral" },
    });

    assert.equal(messages[1]!.role, "assistant");
    assert.deepEqual(messages[1]!.content[0], {
      type: "thinking",
      thinking: "Step 1",
      signature: "sig-1",
    });
    assert.deepEqual(messages[1]!.content[1], {
      type: "redacted_thinking",
      data: "opaque-redacted",
    });
    assert.deepEqual(messages[1]!.content[2], { type: "text", text: "Calling tool." });
    assert.deepEqual(messages[1]!.content[3], {
      type: "tool_use",
      id: "toolu_1",
      name: "read_file",
      input: { path: "a.ts" },
    });

    assert.equal(messages[2]!.role, "user");
    assert.equal(messages[2]!.content[0]!.type, "tool_result");
    assert.equal(messages[2]!.content[0]!.tool_use_id, "toolu_1");
    assert.equal(messages[2]!.content[1]!.type, "tool_result");
    assert.equal(messages[2]!.content[1]!.tool_use_id, "toolu_2");
    assert.deepEqual(messages[2]!.content[1]!.content, [
      { type: "text", text: "captured" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "WFlZ" } },
    ]);
    assert.deepEqual(messages[2]!.content[2], {
      type: "text",
      text: "Continue",
      cache_control: { type: "ephemeral" },
    });

    const totalCacheControls = JSON.stringify(body).match(/"cache_control"/g)?.length ?? 0;
    assert.equal(totalCacheControls, 4);
  });

  it("never places cache_control on thinking or redacted_thinking blocks and respects 4-breakpoint limit", () => {
    const body = buildAnthropicBody(CONFIG, {
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "u1" },
        {
          role: "assistant",
          content: "a1",
          thinking_blocks: [{ type: "thinking", thinking: "t", signature: "s" }],
        },
        { role: "user", content: "u2" },
        { role: "assistant", content: "a2" },
        { role: "user", content: "u3" },
      ],
      tools: [
        { type: "function", function: { name: "t1", parameters: { type: "object", properties: {} } } },
      ],
    });
    const total = JSON.stringify(body).match(/"cache_control"/g)?.length ?? 0;
    assert.ok(total <= 4);
    const messages = body.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
    for (const msg of messages) {
      for (const block of msg.content) {
        if (block.type === "thinking" || block.type === "redacted_thinking") {
          assert.equal(block.cache_control, undefined);
        }
      }
    }
  });

  it("maps thinking configs for Claude 4.6 adaptive, Claude 4.5 budget, and skips Claude 3.5", () => {
    assert.deepEqual(anthropicThinkingConfigFor("claude-opus-4-6", "high"), {
      thinking: { type: "adaptive" },
      effort: "high",
    });
    assert.deepEqual(anthropicThinkingConfigFor("claude-sonnet-4-6", "max"), {
      thinking: { type: "adaptive" },
      effort: "max",
    });
    assert.deepEqual(anthropicThinkingConfigFor("claude-sonnet-4-5-20250929", "medium"), {
      thinking: { type: "enabled", budget_tokens: 8_192 },
    });
    assert.equal(anthropicThinkingConfigFor("claude-3-5-sonnet-20241022", "high"), undefined);
    assert.equal(anthropicThinkingConfigFor("claude-opus-4-6", "off"), undefined);

    const body = buildAnthropicBody(
      { ...CONFIG, reasoningEffort: "max" },
      {
        messages: [{ role: "user", content: "Solve hard problem" }],
        extraBody: { max_tokens: 4096, temperature: 0.4, top_k: 40 },
      },
    );
    assert.deepEqual(body.thinking, { type: "enabled", budget_tokens: 32_768 });
    assert.equal(body.max_tokens, 32_768 + 8_192);
    assert.equal(body.temperature, undefined);
    assert.equal(body.top_k, undefined);
  });

  it("translates Responses/Gemini/Anthropic hosted tools and preserves versioned Anthropic specs", () => {
    const filtered = filterAnthropicHostedTools([
      { type: "web_search", search_context_size: "high", max_uses: 3 },
      { type: "url_context" },
      { type: "code_interpreter", container: { type: "auto" } },
      { type: "image_generation" },
      { type: "web_search_20260209", name: "web_search" },
    ]);
    assert.equal(filtered.length, 4);

    const wire = anthropicHostedToolsToWire([
      { type: "web_search", search_context_size: "high", max_uses: 3 },
      { type: "url_context" },
      { type: "code_interpreter", container: { type: "auto" } },
    ]);
    assert.deepEqual(wire, [
      { max_uses: 3, type: ANTHROPIC_DEFAULT_WEB_SEARCH_TYPE, name: "web_search" },
      { type: ANTHROPIC_DEFAULT_WEB_FETCH_TYPE, name: "web_fetch" },
      { type: ANTHROPIC_DEFAULT_CODE_EXECUTION_TYPE, name: "code_execution" },
    ]);

    const customVersion = anthropicHostedToolsToWire([
      { type: "web_search_20260209", name: "web_search", allowed_domains: ["docs.anthropic.com"] },
    ]);
    assert.deepEqual(customVersion, [
      { type: "web_search_20260209", name: "web_search", allowed_domains: ["docs.anthropic.com"] },
    ]);
  });

  it("normalizes Anthropic usage so promptTokens includes cache read & cache creation tokens", () => {
    const acc = {};
    mergeAnthropicUsage(acc, {
      input_tokens: 120,
      cache_read_input_tokens: 800,
      cache_creation_input_tokens: 200,
      output_tokens: 1,
    });
    mergeAnthropicUsage(acc, { output_tokens: 45 });
    assert.deepEqual(parseAnthropicUsage(acc), {
      type: "usage",
      promptTokens: 1_120,
      completionTokens: 45,
      totalTokens: 1_165,
      cachedTokens: 800,
      cacheWriteTokens: 200,
    });
  });

  it("maps json_schema responseFormat into output_config.format", () => {
    const body = buildAnthropicBody(CONFIG, {
      messages: [{ role: "user", content: "Return JSON" }],
      responseFormat: {
        type: "json_schema",
        json_schema: {
          name: "extract",
          strict: true,
          schema: {
            type: "object",
            properties: { ok: { type: "boolean" } },
            required: ["ok"],
            additionalProperties: false,
          },
        },
      },
    });
    assert.deepEqual(body.output_config, {
      format: {
        type: "json_schema",
        schema: {
          type: "object",
          properties: { ok: { type: "boolean" } },
          required: ["ok"],
          additionalProperties: false,
        },
      },
    });
  });
});

describe("Anthropic SSE streaming & HTTP behavior", () => {
  it("streams thinking + signature, redacted_thinking, hosted tools, parallel tool_use, text, and merged usage", async () => {
    let seenUrl = "";
    let seenHeaders: Record<string, string> = {};
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      seenUrl = String(input);
      seenHeaders = (init?.headers ?? {}) as Record<string, string>;
      return sseResponse([
        {
          event: "message_start",
          data: {
            type: "message_start",
            message: {
              id: "msg_1",
              usage: {
                input_tokens: 50,
                cache_read_input_tokens: 300,
                cache_creation_input_tokens: 100,
                output_tokens: 2,
              },
            },
          },
        },
        { event: "ping", data: { type: "ping" } },
        {
          event: "content_block_start",
          data: {
            type: "content_block_start",
            index: 0,
            content_block: { type: "thinking", thinking: "", signature: "" },
          },
        },
        {
          event: "content_block_delta",
          data: {
            type: "content_block_delta",
            index: 0,
            delta: { type: "thinking_delta", thinking: "Plan: " },
          },
        },
        {
          event: "content_block_delta",
          data: {
            type: "content_block_delta",
            index: 0,
            delta: { type: "thinking_delta", thinking: "search then call." },
          },
        },
        {
          event: "content_block_delta",
          data: {
            type: "content_block_delta",
            index: 0,
            delta: { type: "signature_delta", signature: "sig-part-1" },
          },
        },
        {
          event: "content_block_delta",
          data: {
            type: "content_block_delta",
            index: 0,
            delta: { type: "signature_delta", signature: "-part-2" },
          },
        },
        { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
        {
          event: "content_block_start",
          data: {
            type: "content_block_start",
            index: 1,
            content_block: { type: "redacted_thinking", data: "redacted-blob-xyz" },
          },
        },
        { event: "content_block_stop", data: { type: "content_block_stop", index: 1 } },
        {
          event: "content_block_start",
          data: {
            type: "content_block_start",
            index: 2,
            content_block: { type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: {} },
          },
        },
        {
          event: "content_block_delta",
          data: {
            type: "content_block_delta",
            index: 2,
            delta: { type: "input_json_delta", partial_json: '{"query":"claude api"}' },
          },
        },
        { event: "content_block_stop", data: { type: "content_block_stop", index: 2 } },
        {
          event: "content_block_start",
          data: {
            type: "content_block_start",
            index: 3,
            content_block: {
              type: "web_search_tool_result",
              tool_use_id: "srvtoolu_1",
              content: [
                { type: "web_search_result", url: "https://docs.anthropic.com", title: "Anthropic Docs" },
              ],
            },
          },
        },
        { event: "content_block_stop", data: { type: "content_block_stop", index: 3 } },
        {
          event: "content_block_start",
          data: {
            type: "content_block_start",
            index: 4,
            content_block: { type: "text", text: "" },
          },
        },
        {
          event: "content_block_delta",
          data: { type: "content_block_delta", index: 4, delta: { type: "text_delta", text: "Done." } },
        },
        { event: "content_block_stop", data: { type: "content_block_stop", index: 4 } },
        {
          event: "content_block_start",
          data: {
            type: "content_block_start",
            index: 5,
            content_block: { type: "tool_use", id: "toolu_abc", name: "lookup", input: {} },
          },
        },
        {
          event: "content_block_delta",
          data: {
            type: "content_block_delta",
            index: 5,
            delta: { type: "input_json_delta", partial_json: '{"k":' },
          },
        },
        {
          event: "content_block_delta",
          data: {
            type: "content_block_delta",
            index: 5,
            delta: { type: "input_json_delta", partial_json: '"v"}' },
          },
        },
        { event: "content_block_stop", data: { type: "content_block_stop", index: 5 } },
        {
          event: "message_delta",
          data: {
            type: "message_delta",
            delta: { stop_reason: "tool_use" },
            usage: { output_tokens: 30 },
          },
        },
        { event: "message_stop", data: { type: "message_stop" } },
      ]);
    }) as typeof fetch;

    const events: StreamEvent[] = [];
    for await (const event of streamChatCompletion(CONFIG, {
      messages: [{ role: "user", content: "hi" }],
      nativeTools: anthropicAdapter.hostedTools({
        ...CONFIG,
        responsesTools: [{ type: "web_search_20250305", name: "web_search" }],
      }) as Array<Record<string, never>>,
    })) {
      events.push(event);
    }

    assert.equal(seenUrl, "https://api.anthropic.com/v1/messages");
    assert.equal(seenHeaders["x-api-key"], "sk-ant-test");
    assert.equal(seenHeaders["anthropic-version"], "2023-06-01");
    assert.equal(seenHeaders.Authorization, undefined);

    const reasoning = events
      .filter((e): e is Extract<StreamEvent, { type: "reasoning_delta" }> => e.type === "reasoning_delta")
      .map((e) => e.text)
      .join("");
    assert.equal(reasoning, "Plan: search then call.");

    const thinkingBlocks = events
      .filter((e): e is Extract<StreamEvent, { type: "thinking_block" }> => e.type === "thinking_block")
      .map((e) => e.block);
    assert.deepEqual(thinkingBlocks, [
      { type: "thinking", thinking: "Plan: search then call.", signature: "sig-part-1-part-2" },
      { type: "redacted_thinking", data: "redacted-blob-xyz" },
    ]);

    const hostedCompleted = events.find(
      (e): e is Extract<StreamEvent, { type: "hosted_tool" }> =>
        e.type === "hosted_tool" && e.id === "srvtoolu_1" && e.status === "completed",
    );
    assert.ok(hostedCompleted);
    assert.equal(hostedCompleted.name, "web_search_call");
    assert.deepEqual(hostedCompleted.item, {
      type: "web_search_call",
      action: {
        type: "search",
        query: "claude api",
        queries: ["claude api"],
        sources: [{ url: "https://docs.anthropic.com/", title: "Anthropic Docs" }],
      },
    });

    const toolCall = events.find(
      (e): e is Extract<StreamEvent, { type: "tool_call" }> => e.type === "tool_call",
    );
    assert.deepEqual(toolCall, {
      type: "tool_call",
      id: "toolu_abc",
      name: "lookup",
      arguments: { k: "v" },
      argumentsRaw: '{"k":"v"}',
    });

    const usage = events.find(
      (e): e is Extract<StreamEvent, { type: "usage" }> => e.type === "usage",
    );
    assert.deepEqual(usage, {
      type: "usage",
      promptTokens: 450,
      completionTokens: 30,
      totalTokens: 480,
      cachedTokens: 300,
      cacheWriteTokens: 100,
    });
    assert.deepEqual(events.at(-1), { type: "done", reason: "completed" });
  });

  it("handles web_fetch and code_execution server tools and errors cleanly", async () => {
    globalThis.fetch = (async () =>
      sseResponse([
        { event: "message_start", data: { type: "message_start", message: { usage: { input_tokens: 10 } } } },
        {
          event: "content_block_start",
          data: {
            type: "content_block_start",
            index: 0,
            content_block: {
              type: "server_tool_use",
              id: "srv_fetch",
              name: "web_fetch",
              input: { url: "https://example.com/spec" },
            },
          },
        },
        { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
        {
          event: "content_block_start",
          data: {
            type: "content_block_start",
            index: 1,
            content_block: {
              type: "web_fetch_tool_result",
              tool_use_id: "srv_fetch",
              content: {
                type: "web_fetch_result",
                url: "https://example.com/spec",
                content: { type: "document", title: "Spec Page" },
              },
            },
          },
        },
        { event: "content_block_stop", data: { type: "content_block_stop", index: 1 } },
        {
          event: "content_block_start",
          data: {
            type: "content_block_start",
            index: 2,
            content_block: {
              type: "server_tool_use",
              id: "srv_code",
              name: "bash_code_execution",
              input: { command: "python3 -c 'print(42)'" },
            },
          },
        },
        { event: "content_block_stop", data: { type: "content_block_stop", index: 2 } },
        {
          event: "content_block_start",
          data: {
            type: "content_block_start",
            index: 3,
            content_block: {
              type: "bash_code_execution_tool_result",
              tool_use_id: "srv_code",
              content: { type: "bash_code_execution_result", stdout: "42\n", stderr: "", return_code: 0 },
            },
          },
        },
        { event: "content_block_stop", data: { type: "content_block_stop", index: 3 } },
        { event: "message_delta", data: { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } } },
        { event: "message_stop", data: { type: "message_stop" } },
      ])) as typeof fetch;

    const events: StreamEvent[] = [];
    for await (const event of streamChatCompletion(CONFIG, {
      messages: [{ role: "user", content: "fetch and run" }],
    })) {
      events.push(event);
    }

    const fetchDone = events.find(
      (e): e is Extract<StreamEvent, { type: "hosted_tool" }> =>
        e.type === "hosted_tool" && e.id === "srv_fetch" && e.status === "completed",
    );
    assert.ok(fetchDone);
    assert.equal(fetchDone.name, "url_context_call");
    assert.deepEqual(fetchDone.item?.action, {
      type: "open_page",
      url: "https://example.com/spec",
      sources: [{ url: "https://example.com/spec", title: "Spec Page" }],
    });

    const codeDone = events.find(
      (e): e is Extract<StreamEvent, { type: "hosted_tool" }> =>
        e.type === "hosted_tool" && e.id === "srv_code" && e.status === "completed",
    );
    assert.ok(codeDone);
    assert.equal(codeDone.name, "code_interpreter_call");
    assert.equal(codeDone.item?.code, "python3 -c 'print(42)'");
    assert.equal(codeDone.item?.output, "42\n");
  });

  it("falls back automatically when proxy rejects cache_control, thinking, hosted tools, or replayed signature", async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    let step = 0;
    globalThis.fetch = (async (_url, init) => {
      sentBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      step += 1;
      if (step === 1) {
        return new Response(
          JSON.stringify({
            type: "error",
            error: { type: "invalid_request_error", message: "Invalid signature in thinking block" },
          }),
          { status: 400 },
        );
      }
      if (step === 2) {
        return new Response(
          JSON.stringify({
            type: "error",
            error: { type: "invalid_request_error", message: "cache_control is not supported by this proxy" },
          }),
          { status: 400 },
        );
      }
      if (step === 3) {
        return new Response(
          JSON.stringify({
            type: "error",
            error: { type: "invalid_request_error", message: "web_search_20250305 is unsupported on this gateway" },
          }),
          { status: 400 },
        );
      }
      return sseResponse([
        { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "Recovered" } } },
        { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
        { event: "message_delta", data: { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } } },
        { event: "message_stop", data: { type: "message_stop" } },
      ]);
    }) as typeof fetch;

    const events: StreamEvent[] = [];
    for await (const event of streamChatCompletion(
      { ...CONFIG, reasoningEffort: "medium" },
      {
        messages: [
          { role: "user", content: "q1" },
          {
            role: "assistant",
            content: "a1",
            thinking_blocks: [{ type: "thinking", thinking: "old", signature: "stale-sig" }],
          },
          { role: "user", content: "q2" },
        ],
        nativeTools: [{ type: "web_search_20250305", name: "web_search" }],
      },
    )) {
      events.push(event);
    }

    assert.equal(sentBodies.length, 4);
    assert.ok(sentBodies[0]!.thinking);
    assert.equal(sentBodies[1]!.thinking, undefined);
    assert.equal(JSON.stringify(sentBodies[1]!.messages).includes("stale-sig"), false);
    assert.equal(JSON.stringify(sentBodies[2]).includes("cache_control"), false);
    assert.equal(sentBodies[3]!.tools, undefined);
    assert.ok(
      events.some(
        (e) => e.type === "hosted_tool" && e.name === "web_search_call" && e.status === "failed",
      ),
    );
    assert.ok(events.some((e) => e.type === "text_delta" && e.text === "Recovered"));
    assert.deepEqual(events.at(-1), { type: "done", reason: "completed" });
  });

  it("retries HTTP 529 overloaded and strips thinking text from anthropicOnce output", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(
          JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }),
          { status: 529, headers: { "retry-after": "0" } },
        );
      }
      return Response.json({
        id: "msg_once",
        type: "message",
        role: "assistant",
        content: [
          { type: "thinking", thinking: "private thought", signature: "sig" },
          { type: "text", text: '{"ok":true}' },
        ],
        stop_reason: "end_turn",
        usage: { input_tokens: 10, output_tokens: 4 },
      });
    }) as typeof fetch;

    const result = await chatCompletionOnce(CONFIG, {
      messages: [{ role: "user", content: "json please" }],
      responseFormat: { type: "json_object" },
    });
    assert.equal(calls, 2);
    assert.equal(result.content, '{"ok":true}');
  });
});
