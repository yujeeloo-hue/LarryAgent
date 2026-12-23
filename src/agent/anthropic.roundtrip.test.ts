import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import type { OpenAiCompatibleClientConfig } from "../llm/types.js";
import { configureUserMemoryRoot } from "../memory/store.js";
import { loadAllSessions, openSessionDb, upsertSession } from "../session/db/index.js";
import { sessionForPresentation } from "../session/presentation.js";
import { ToolReturnCode } from "../session/returnCodes.js";
import type { Message, ReasoningPart, Session } from "../session/types.js";
import { configurePromptDefaults } from "../settings/promptDefaults.js";
import { unregisterTool, upsertTool } from "../tools/registry.js";
import type { PermissionGateState } from "../tools/types.js";
import { runAgentTurn } from "./runAgentTurn.js";

const originalFetch = globalThis.fetch;
let root = "";
let seq = 0;

before(async () => {
  root = await mkdtemp(join(tmpdir(), "jellybot-anthropic-roundtrip-"));
  configureUserMemoryRoot(root);
  configurePromptDefaults(join(process.cwd(), "resources", "prompts"));
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  unregisterTool("anthropic_test_echo");
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

const anthropicClient: OpenAiCompatibleClientConfig = {
  baseUrl: "https://api.anthropic.com",
  apiKey: "sk-ant-mock",
  model: "claude-sonnet-4-5-20250929",
  reasoningEffort: "low",
};

const chatClient: OpenAiCompatibleClientConfig = {
  baseUrl: "https://chat.example/v1",
  apiKey: "sk-chat",
  model: "chat-model",
  apiProtocol: "chat_completions",
};

function makeSession(messages: Message[] = []): Session {
  return {
    id: `anthropic-session-${++seq}`,
    type: "agent",
    title: "Anthropic test",
    status: "idle",
    progressText: "",
    createdAt: 1,
    updatedAt: 1,
    messages,
    providerId: "anthropic",
    model: anthropicClient.model,
    workspaceId: "w",
    workspacePath: "",
    pinned: false,
    archived: false,
    archivedAt: null,
    contextUsage: { usedTokens: 0 },
    plan: null,
  };
}

function anthropicSse(events: Array<{ event: string; data: unknown }>): Response {
  const payload = events
    .map((entry) => `event: ${entry.event}\ndata: ${JSON.stringify(entry.data)}\n\n`)
    .join("");
  return new Response(payload, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("Anthropic native protocol Agent roundtrip", () => {
  it("replays thinking signature & redacted_thinking across tool loops, persists to SQLite, strips from presentation, and isolates on provider switch", async () => {
    const calls: string[] = [];
    upsertTool(
      {
        name: "anthropic_test_echo",
        description: "Echo label",
        parameters: {
          type: "object",
          properties: { label: { type: "string" } },
          required: ["label"],
        },
        defaultPermissionLevel: 0,
      },
      async (args) => {
        const label = String(args.label ?? "");
        calls.push(label);
        return {
          returnCode: ToolReturnCode.Success,
          content: [{ type: "text", text: `echo:${label}` }],
        };
      },
    );

    const requestUrls: string[] = [];
    const requestBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      requestUrls.push(String(input));
      requestBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (requestBodies.length === 1) {
        return anthropicSse([
          {
            event: "message_start",
            data: {
              type: "message_start",
              message: {
                id: "msg_1",
                usage: {
                  input_tokens: 40,
                  cache_creation_input_tokens: 100,
                  cache_read_input_tokens: 0,
                  output_tokens: 1,
                },
              },
            },
          },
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
              delta: { type: "thinking_delta", thinking: "Need to echo two labels" },
            },
          },
          {
            event: "content_block_delta",
            data: {
              type: "content_block_delta",
              index: 0,
              delta: { type: "signature_delta", signature: "opaque-anthropic-sig-1" },
            },
          },
          { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
          {
            event: "content_block_start",
            data: {
              type: "content_block_start",
              index: 1,
              content_block: { type: "redacted_thinking", data: "opaque-redacted-blob" },
            },
          },
          { event: "content_block_stop", data: { type: "content_block_stop", index: 1 } },
          {
            event: "content_block_start",
            data: {
              type: "content_block_start",
              index: 2,
              content_block: { type: "tool_use", id: "toolu_1", name: "anthropic_test_echo", input: {} },
            },
          },
          {
            event: "content_block_delta",
            data: {
              type: "content_block_delta",
              index: 2,
              delta: { type: "input_json_delta", partial_json: '{"label":"one"}' },
            },
          },
          { event: "content_block_stop", data: { type: "content_block_stop", index: 2 } },
          {
            event: "content_block_start",
            data: {
              type: "content_block_start",
              index: 3,
              content_block: { type: "tool_use", id: "toolu_2", name: "anthropic_test_echo", input: {} },
            },
          },
          {
            event: "content_block_delta",
            data: {
              type: "content_block_delta",
              index: 3,
              delta: { type: "input_json_delta", partial_json: '{"label":"two"}' },
            },
          },
          { event: "content_block_stop", data: { type: "content_block_stop", index: 3 } },
          {
            event: "message_delta",
            data: { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 25 } },
          },
          { event: "message_stop", data: { type: "message_stop" } },
        ]);
      }
      return anthropicSse([
        {
          event: "message_start",
          data: {
            type: "message_start",
            message: {
              id: "msg_2",
              usage: { input_tokens: 20, cache_read_input_tokens: 140, output_tokens: 1 },
            },
          },
        },
        {
          event: "content_block_start",
          data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "Both echoed." } },
        },
        { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
        {
          event: "message_delta",
          data: { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } },
        },
        { event: "message_stop", data: { type: "message_stop" } },
      ]);
    }) as typeof fetch;

    const session = makeSession();
    const result = await runAgentTurn({
      session,
      client: { ...anthropicClient },
      userText: "Echo one and two",
      createId: () => `id-${++seq}`,
      gate: { fullPermissionsEnabled: true } as PermissionGateState,
      toolPredicate: (name) => name === "anthropic_test_echo",
      unlimitedTurnBudgets: true,
    });

    assert.equal(result.status, "idle");
    assert.deepEqual(calls.sort(), ["one", "two"]);
    assert.equal(requestBodies.length, 2);
    assert.equal(requestUrls[0], "https://api.anthropic.com/v1/messages");

    const turn2Messages = requestBodies[1]!.messages as Array<{
      role: string;
      content: Array<Record<string, unknown>>;
    }>;
    const assistantTurn = turn2Messages.find((m) => m.role === "assistant");
    assert.ok(assistantTurn);
    assert.deepEqual(assistantTurn!.content[0], {
      type: "thinking",
      thinking: "Need to echo two labels",
      signature: "opaque-anthropic-sig-1",
    });
    assert.deepEqual(assistantTurn!.content[1], {
      type: "redacted_thinking",
      data: "opaque-redacted-blob",
    });
    assert.equal(assistantTurn!.content[2]!.type, "tool_use");
    assert.equal(assistantTurn!.content[3]!.type, "tool_use");

    const toolRespTurn = turn2Messages[turn2Messages.indexOf(assistantTurn!) + 1]!;
    assert.equal(toolRespTurn.role, "user");
    const results = toolRespTurn.content.filter((b) => b.type === "tool_result");
    assert.equal(results.length, 2);

    const dbPath = join(root, `sessions-${seq}.sqlite`);
    const db = openSessionDb(dbPath);
    try {
      upsertSession(db, session);
      const loaded = loadAllSessions(db).find((s) => s.id === session.id);
      assert.ok(loaded);
      const persistedReasoning = loaded!.messages
        .flatMap((m) => m.parts)
        .find((p): p is ReasoningPart => p.type === "reasoning" && Array.isArray(p.thinkingBlocks));
      assert.ok(persistedReasoning);
      assert.deepEqual(persistedReasoning!.thinkingBlocks, [
        {
          type: "thinking",
          thinking: "Need to echo two labels",
          signature: "opaque-anthropic-sig-1",
        },
        {
          type: "redacted_thinking",
          data: "opaque-redacted-blob",
        },
      ]);
      assert.ok(persistedReasoning!.providerScope);
    } finally {
      db.close();
    }

    const dto = sessionForPresentation(session);
    assert.doesNotMatch(
      JSON.stringify(dto),
      /opaque-anthropic-sig-1|opaque-redacted-blob|thinkingBlocks/,
    );

    // Switching from Anthropic to Chat Completions must never leak thinking_blocks.
    let chatBody: Record<string, unknown> = {};
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      chatBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Continued." }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      );
    }) as typeof fetch;

    const chatResult = await runAgentTurn({
      session,
      client: { ...chatClient },
      userText: "Follow up on Chat",
      createId: () => `id-${++seq}`,
      gate: { fullPermissionsEnabled: true } as PermissionGateState,
      toolPredicate: (name) => name === "anthropic_test_echo",
      unlimitedTurnBudgets: true,
    });
    assert.equal(chatResult.status, "idle");
    assert.equal(JSON.stringify(chatBody).includes("thinking_blocks"), false);
    assert.equal(JSON.stringify(chatBody).includes("opaque-anthropic-sig-1"), false);

    // Switching to another Anthropic model drops old model's scoped thinking_blocks.
    let modelBBody: Record<string, unknown> = {};
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      modelBBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return anthropicSse([
        {
          event: "content_block_start",
          data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "Model B ok." } },
        },
        { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
        {
          event: "message_delta",
          data: { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } },
        },
        { event: "message_stop", data: { type: "message_stop" } },
      ]);
    }) as typeof fetch;

    const modelBResult = await runAgentTurn({
      session,
      client: { ...anthropicClient, model: "claude-opus-4-6" },
      userText: "Continue on Opus",
      createId: () => `id-${++seq}`,
      gate: { fullPermissionsEnabled: true } as PermissionGateState,
      toolPredicate: (name) => name === "anthropic_test_echo",
      unlimitedTurnBudgets: true,
    });
    assert.equal(modelBResult.status, "idle");
    assert.equal(JSON.stringify(modelBBody.messages).includes("opaque-anthropic-sig-1"), false);
    assert.equal(JSON.stringify(modelBBody.messages).includes("opaque-redacted-blob"), false);
  });
});
