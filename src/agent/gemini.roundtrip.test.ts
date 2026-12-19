import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { GEMINI_SKIP_THOUGHT_SIGNATURE } from "../llm/adapters/gemini/wire.js";
import type { OpenAiCompatibleClientConfig } from "../llm/types.js";
import { configureUserMemoryRoot } from "../memory/store.js";
import { loadAllSessions, openSessionDb, upsertSession } from "../session/db/index.js";
import type { Message, Session, ToolCallPart } from "../session/types.js";
import { configurePromptDefaults } from "../settings/promptDefaults.js";
import { ToolReturnCode } from "../session/returnCodes.js";
import { unregisterTool, upsertTool } from "../tools/registry.js";
import type { PermissionGateState } from "../tools/types.js";
import { runAgentTurn } from "./runAgentTurn.js";

const originalFetch = globalThis.fetch;
let root = "";
let seq = 0;

before(async () => {
  root = await mkdtemp(join(tmpdir(), "jellybot-gemini-roundtrip-"));
  configureUserMemoryRoot(root);
  configurePromptDefaults(join(process.cwd(), "resources", "prompts"));
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  unregisterTool("gemini_test_echo");
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

const geminiClient: OpenAiCompatibleClientConfig = {
  baseUrl: "https://generativelanguage.googleapis.com/v1beta",
  apiKey: "AQ.mock-key",
  model: "gemini-3-flash-preview",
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
    id: `gemini-session-${++seq}`,
    type: "agent",
    title: "Gemini test",
    status: "idle",
    progressText: "",
    createdAt: 1,
    updatedAt: 1,
    messages,
    providerId: "gemini",
    model: geminiClient.model,
    workspaceId: "w",
    workspacePath: "",
    pinned: false,
    archived: false,
    archivedAt: null,
    contextUsage: { usedTokens: 0 },
    plan: null,
  };
}

function geminiSse(frames: unknown[]): Response {
  return new Response(
    frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join(""),
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );
}

describe("Gemini native protocol Agent roundtrip", () => {
  it("executes parallel tool calls, replays thoughtSignature on turn 2, and persists it in SQLite", async () => {
    const calls: string[] = [];
    upsertTool(
      {
        name: "gemini_test_echo",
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
        return geminiSse([
          {
            candidates: [
              { content: { role: "model", parts: [{ text: "Calling two tools", thought: true }] } },
            ],
          },
          {
            candidates: [
              {
                content: {
                  role: "model",
                  parts: [
                    {
                      functionCall: { id: "gc_1", name: "gemini_test_echo", args: { label: "one" } },
                      thoughtSignature: "opaque-sig-1",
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
                      functionCall: { id: "gc_2", name: "gemini_test_echo", args: { label: "two" } },
                    },
                  ],
                },
              },
            ],
          },
          {
            candidates: [{ content: { role: "model", parts: [{ text: "" }] }, finishReason: "STOP" }],
            usageMetadata: { promptTokenCount: 30, candidatesTokenCount: 10, thoughtsTokenCount: 5, totalTokenCount: 45 },
          },
        ]);
      }
      return geminiSse([
        {
          candidates: [
            { content: { role: "model", parts: [{ text: "Both echoed." }] }, finishReason: "STOP" },
          ],
          usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 4, totalTokenCount: 54 },
        },
      ]);
    }) as typeof fetch;

    const session = makeSession();
    const result = await runAgentTurn({
      session,
      client: { ...geminiClient },
      userText: "Echo one and two",
      createId: () => `id-${++seq}`,
      gate: { fullPermissionsEnabled: true } as PermissionGateState,
      toolPredicate: (name) => name === "gemini_test_echo",
      unlimitedTurnBudgets: true,
    });

    assert.equal(result.status, "idle");
    assert.deepEqual(calls.sort(), ["one", "two"]);
    assert.equal(requestBodies.length, 2);
    assert.match(
      requestUrls[0]!,
      /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-3-flash-preview:streamGenerateContent\?alt=sse$/,
    );

    const turn2Contents = requestBodies[1]!.contents as Array<{
      role: string;
      parts: Array<Record<string, unknown>>;
    }>;
    const modelTurn = turn2Contents.find((c) => c.role === "model");
    assert.ok(modelTurn);
    assert.equal(modelTurn!.parts[0]!.thoughtSignature, "opaque-sig-1");
    assert.equal(modelTurn!.parts[1]!.thoughtSignature, undefined);

    const toolRespTurn = turn2Contents[turn2Contents.indexOf(modelTurn!) + 1]!;
    assert.equal(toolRespTurn.role, "user");
    const responses = toolRespTurn.parts.filter((p) => "functionResponse" in p);
    assert.equal(responses.length, 2);

    const dbPath = join(root, `sessions-${seq}.sqlite`);
    const db = openSessionDb(dbPath);
    try {
      upsertSession(db, session);
      const loaded = loadAllSessions(db).find((s) => s.id === session.id);
      assert.ok(loaded);
      const persistedCall = loaded!.messages
        .flatMap((m) => m.parts)
        .find((p): p is ToolCallPart => p.type === "tool_call" && p.id === "gc_1");
      assert.equal(persistedCall?.thoughtSignature, "opaque-sig-1");
      assert.ok(persistedCall?.thoughtSignatureScope);
    } finally {
      db.close();
    }

    // Switching from Gemini to Chat Completions must never leak thoughtSignature on tool_calls.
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
      toolPredicate: (name) => name === "gemini_test_echo",
      unlimitedTurnBudgets: true,
    });
    assert.equal(chatResult.status, "idle");
    const chatMessages = chatBody.messages as Array<{ tool_calls?: Array<Record<string, unknown>> }>;
    const leaked = chatMessages.some((m) =>
      (m.tool_calls ?? []).some((tc) => "thoughtSignature" in tc),
    );
    assert.equal(leaked, false);

    // Switching to a different Gemini model drops the old model's scoped signature and uses the skip sentinel.
    let modelBBody: Record<string, unknown> = {};
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      modelBBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return geminiSse([
        {
          candidates: [
            { content: { role: "model", parts: [{ text: "Model B ok." }] }, finishReason: "STOP" },
          ],
        },
      ]);
    }) as typeof fetch;

    const modelBResult = await runAgentTurn({
      session,
      client: { ...geminiClient, model: "gemini-4-neon" },
      userText: "Continue on model B",
      createId: () => `id-${++seq}`,
      gate: { fullPermissionsEnabled: true } as PermissionGateState,
      toolPredicate: (name) => name === "gemini_test_echo",
      unlimitedTurnBudgets: true,
    });
    assert.equal(modelBResult.status, "idle");
    const modelBFirstModelTurn = (
      modelBBody.contents as Array<{ role: string; parts: Array<Record<string, unknown>> }>
    ).find((c) => c.role === "model" && c.parts.some((p) => "functionCall" in p));
    assert.equal(
      modelBFirstModelTurn?.parts[0]?.thoughtSignature,
      GEMINI_SKIP_THOUGHT_SIGNATURE,
    );
  });
});
