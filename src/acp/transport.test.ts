import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import { AcpStdioClient, normalizeAcpSessionUpdate } from "./acpClient.js";
import { resolveSpawnCommand } from "./processTree.js";
import { AcpRpcError, AcpTransportClosedError, JsonRpcStdioTransport } from "./transport.js";
import type { AcpNormalizedUpdate, AcpPermissionRequest } from "./types.js";

function createMockPipePair() {
  const clientToServer = new PassThrough();
  const serverToClient = new PassThrough();

  const readServerMessages = (onMsg: (msg: Record<string, unknown>) => void) => {
    let buf = "";
    clientToServer.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let nl = buf.indexOf("\n");
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) onMsg(JSON.parse(line) as Record<string, unknown>);
        nl = buf.indexOf("\n");
      }
    });
  };

  const sendToClient = (payload: unknown) => {
    serverToClient.write(`${JSON.stringify(payload)}\n`);
  };

  return { clientToServer, serverToClient, readServerMessages, sendToClient };
}

describe("JsonRpcStdioTransport", () => {
  it("handles chunked NDJSON, CRLF, diagnostic lines, and responses without jsonrpc field", async () => {
    const { clientToServer, serverToClient, readServerMessages } = createMockPipePair();
    const diagnostics: string[] = [];
    const notifications: string[] = [];

    const transport = new JsonRpcStdioTransport({
      input: serverToClient,
      output: clientToServer,
      onDiagnosticLine: (line) => diagnostics.push(line),
    });
    transport.onNotification((n) => notifications.push(n.method));

    readServerMessages((msg) => {
      if (msg.method === "ping") {
        // Send non-JSON diagnostic noise + notification + split response without jsonrpc field
        serverToClient.write("bootstrapping runtime...\r\n");
        serverToClient.write(JSON.stringify({ method: "status/changed", params: { ok: true } }) + "\r\n");
        const resp = JSON.stringify({ id: msg.id, result: { pong: true } }) + "\r\n";
        serverToClient.write(resp.slice(0, 12));
        serverToClient.write(resp.slice(12));
      }
    });

    const result = await transport.request<{ pong: boolean }>("ping", {});
    assert.deepEqual(result, { pong: true });
    assert.deepEqual(diagnostics, ["bootstrapping runtime..."]);
    assert.deepEqual(notifications, ["status/changed"]);
    transport.close();
  });

  it("rejects with AcpRpcError on JSON-RPC error responses", async () => {
    const { clientToServer, serverToClient, readServerMessages, sendToClient } = createMockPipePair();
    const transport = new JsonRpcStdioTransport({ input: serverToClient, output: clientToServer });

    readServerMessages((msg) => {
      sendToClient({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "AUTH_REQUIRED" } });
    });

    await assert.rejects(
      () => transport.request("session/new", { cwd: "/tmp" }),
      (err: unknown) => err instanceof AcpRpcError && err.code === -32000 && err.message === "AUTH_REQUIRED",
    );
    transport.close();
  });

  it("rejects pending requests cleanly when transport closes", async () => {
    const { clientToServer, serverToClient } = createMockPipePair();
    const transport = new JsonRpcStdioTransport({ input: serverToClient, output: clientToServer });

    const pending = transport.request("slow", {});
    transport.close("eof");

    await assert.rejects(() => pending, (err: unknown) => err instanceof AcpTransportClosedError);
  });
});

describe("AcpStdioClient", () => {
  it("runs initialize -> session/new -> prompt with streaming thought, diff, text, and permission approval", async () => {
    const { clientToServer, serverToClient, readServerMessages, sendToClient } = createMockPipePair();
    const client = new AcpStdioClient({
      agentId: "antigravity",
      input: serverToClient,
      output: clientToServer,
    });

    const updates: AcpNormalizedUpdate[] = [];
    const seenPermissions: AcpPermissionRequest[] = [];
    let resolvedPermission: unknown = null;

    client.onUpdate((u) => updates.push(u));
    client.setPermissionHandler(async (req) => {
      seenPermissions.push(req);
      return { outcome: "selected", optionId: "allow-once" };
    });

    readServerMessages((msg) => {
      if (msg.method === "initialize") {
        sendToClient({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            protocolVersion: 1,
            agentCapabilities: { loadSession: true, mcpCapabilities: { http: false } },
            agentInfo: { name: "mock-agy", version: "1.0.0" },
          },
        });
        return;
      }
      if (msg.method === "session/new") {
        // Verify HTTP MCP servers were filtered out because mcpCapabilities.http === false
        const params = msg.params as { mcpServers: Array<{ name: string }> };
        assert.equal(params.mcpServers.length, 1);
        assert.equal(params.mcpServers[0]?.name, "larry-memory-stdio");
        sendToClient({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            sessionId: "remote-sess-1",
            models: {
              currentModelId: "gemini-4-neon",
              availableModels: [{ modelId: "gemini-4-neon", name: "Gemini 4 Neon" }],
            },
            modes: {
              currentModeId: "agent",
              availableModes: [{ id: "agent", name: "Auto" }, { id: "plan", name: "Plan" }],
            },
          },
        });
        return;
      }
      if (msg.method === "session/prompt") {
        const promptId = msg.id;
        sendToClient({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: "remote-sess-1",
            update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Checking bridge..." } },
          },
        });
        sendToClient({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: "remote-sess-1",
            update: {
              sessionUpdate: "tool_call",
              toolCallId: "tc-1",
              title: "Edit permissionBridge.ts",
              kind: "edit",
              status: "completed",
              content: [{ type: "diff", path: "src/acp/permissionBridge.ts", oldText: "a", newText: "b" }],
            },
          },
        });
        // Reverse request for permission
        sendToClient({
          jsonrpc: "2.0",
          id: 99,
          method: "session/request_permission",
          params: {
            sessionId: "remote-sess-1",
            toolCall: { toolCallId: "tc-2", title: "Run tests", kind: "execute", rawInput: { command: "npm test" } },
            options: [
              { optionId: "allow-once", name: "Allow", kind: "allow_once" },
              { optionId: "reject-once", name: "Deny", kind: "reject_once" },
            ],
          },
        });
        // Wait for reverse response id 99 before finishing prompt
        const finishCheck = setInterval(() => {
          if (resolvedPermission !== null) {
            clearInterval(finishCheck);
            sendToClient({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId: "remote-sess-1",
                update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "All tests pass." } },
              },
            });
            sendToClient({
              jsonrpc: "2.0",
              id: promptId,
              result: { stopReason: "end_turn" },
            });
          }
        }, 5);
        return;
      }
      if (msg.id === 99 && msg.result) {
        resolvedPermission = msg.result;
      }
    });

    const init = await client.initialize();
    assert.equal(init.protocolVersion, 1);
    assert.equal(init.agentCapabilities.loadSession, true);

    const sess = await client.newSession({
      cwd: "/repo",
      mcpServers: [
        { type: "stdio", name: "larry-memory-stdio", command: "node", args: ["bridge.js"] },
        { type: "http", name: "larry-memory-http", url: "http://127.0.0.1:9999/mcp" },
      ],
    });
    assert.equal(sess.sessionId, "remote-sess-1");
    assert.equal(sess.models[0]?.id, "gemini-4-neon");

    const promptRes = await client.prompt({
      sessionId: sess.sessionId,
      prompt: [{ type: "text", text: "Wire approval" }],
    });
    assert.equal(promptRes.stopReason, "end_turn");
    assert.equal(seenPermissions.length, 1);
    assert.equal(seenPermissions[0]?.command, "npm test");
    assert.deepEqual(resolvedPermission, {
      outcome: { outcome: "selected", optionId: "allow-once" },
    });
    assert.equal(updates.length, 3);
    assert.equal(updates[0]?.kind, "thought_chunk");
    assert.equal(updates[1]?.kind, "tool_call");
    assert.equal(updates[2]?.kind, "message_chunk");

    await client.close();
  });

  it("extracts per-model reasoningLevels from ACP configOptions + availableModels and sends thought_level on prompt", async () => {
    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();
    const client = new AcpStdioClient({
      agentId: "antigravity",
      input: serverToClient,
      output: clientToServer,
    });

    const configCalls: Array<{ configId: string; value: string }> = [];
    const send = (payload: unknown) => serverToClient.write(`${JSON.stringify(payload)}\n`);

    let buf = "";
    clientToServer.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let nl = buf.indexOf("\n");
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) {
          const msg = JSON.parse(line) as Record<string, unknown>;
          if (msg.method === "initialize") {
            send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
          } else if (msg.method === "session/new") {
            send({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                sessionId: "agy-1",
                models: {
                  currentModelId: "gemini-4-neon-high",
                  availableModels: [
                    { modelId: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)" },
                    { modelId: "gemini-4-neon-medium", name: "Gemini 4 Neon (Medium)" },
                    { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
                    { modelId: "gemini-4-neon-xhigh", name: "Gemini 4 Neon (XHigh)" },
                    { modelId: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
                    { modelId: "claude-opus-5-5-low", name: "Claude Opus 5.5 (Low)" },
                    { modelId: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)" },
                  ],
                },
                configOptions: [
                  {
                    id: "model",
                    category: "model",
                    currentValue: "gemini-4-neon",
                    options: [
                      { value: "gemini-4-neon", name: "Gemini 4 Neon" },
                      { value: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
                      { value: "claude-opus-5-5", name: "Claude Opus 5.5" },
                    ],
                  },
                  {
                    id: "thought_level",
                    category: "thought_level",
                    currentValue: "high",
                    options: [
                      { value: "low", name: "Low" },
                      { value: "medium", name: "Medium" },
                      { value: "high", name: "High" },
                      { value: "xhigh", name: "Extra" },
                    ],
                  },
                ],
              },
            });
          } else if (msg.method === "session/set_config_option") {
            const p = msg.params as { configId: string; value: string };
            configCalls.push({ configId: p.configId, value: p.value });
            send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: [] } });
          } else if (msg.method === "session/prompt") {
            send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
          }
        }
        nl = buf.indexOf("\n");
      }
    });

    await client.initialize();
    const sess = await client.newSession({ cwd: "/repo" });
    assert.equal(sess.models.length, 3);
    assert.deepEqual(sess.models[0]?.reasoningLevels, ["low", "medium", "high", "xhigh"]);
    assert.equal(sess.models[0]?.defaultReasoningEffort, "high");
    assert.deepEqual(sess.models[1]?.reasoningLevels, []);
    assert.deepEqual(sess.models[2]?.reasoningLevels, ["low", "high"]);

    await client.prompt({
      sessionId: sess.sessionId,
      model: "claude-opus-5-5",
      reasoningEffort: "low",
      prompt: [{ type: "text", text: "Hi" }],
    });
    assert.deepEqual(configCalls, [
      { configId: "model", value: "claude-opus-5-5" },
      { configId: "thought_level", value: "low" },
    ]);
    await client.close();
  });

  it("normalizes snake_case ACP tool_call_update payloads", () => {
    const norm = normalizeAcpSessionUpdate({
      session_id: "s1",
      update: {
        session_update: "tool_call_update",
        tool_call_id: "tc-9",
        status: "completed",
        content: [{ type: "content", content: { type: "text", text: "ok" } }],
      },
    });
    assert.deepEqual(norm, {
      kind: "tool_call_update",
      sessionId: "s1",
      toolCallId: "tc-9",
      status: "completed",
      textOutput: "ok",
    });
  });

  it("resolves Windows .cmd and .ps1 spawn shims safely", () => {
    assert.deepEqual(resolveSpawnCommand("C:\\bin\\agent.cmd", ["acp"], "win32").args.slice(-2), [
      "C:\\bin\\agent.cmd",
      "acp",
    ]);
    assert.equal(resolveSpawnCommand("C:\\bin\\agent.ps1", ["acp"], "win32").command, "powershell.exe");
    assert.equal(resolveSpawnCommand("/usr/local/bin/agy", ["acp"], "darwin").command, "/usr/local/bin/agy");
  });

  it("isolates per-session permission handlers across concurrent sessions on one pooled connection", async () => {
    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();
    const client = new AcpStdioClient({
      agentId: "antigravity",
      input: serverToClient,
      output: clientToServer,
    });

    const outcomes = new Map<number, unknown>();
    let buf = "";
    clientToServer.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let nl = buf.indexOf("\n");
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) {
          const msg = JSON.parse(line) as { id?: number; result?: unknown };
          if (typeof msg.id === "number") outcomes.set(msg.id, msg.result);
        }
        nl = buf.indexOf("\n");
      }
    });

    const calls: string[] = [];
    client.setPermissionHandler(async (req) => {
      calls.push(`A:${req.sessionId}`);
      return { outcome: "selected", optionId: "allow-a" };
    }, "sess-a");
    client.setPermissionHandler(async (req) => {
      calls.push(`B:${req.sessionId}`);
      return { outcome: "selected", optionId: "allow-b" };
    }, "sess-b");

    // Clearing session A must not affect session B.
    client.setPermissionHandler(null, "sess-a");

    serverToClient.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 101,
        method: "session/request_permission",
        params: {
          sessionId: "sess-b",
          toolCall: { toolCallId: "tc-b", title: "run_shell" },
          options: [{ optionId: "allow-b", name: "Allow", kind: "allow_once" }],
        },
      })}\n`,
    );
    serverToClient.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 102,
        method: "session/request_permission",
        params: {
          sessionId: "sess-a",
          toolCall: { toolCallId: "tc-a", title: "run_shell" },
          options: [{ optionId: "allow-a", name: "Allow", kind: "allow_once" }],
        },
      })}\n`,
    );

    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(calls, ["B:sess-b"]);
    assert.deepEqual(outcomes.get(101), {
      outcome: { outcome: "selected", optionId: "allow-b" },
    });
    assert.deepEqual(outcomes.get(102), {
      outcome: { outcome: "cancelled" },
    });
    await client.close();
  });

  it("caches per-session model/effort/mode so unchanged turns send zero config RPCs and logs failures via onDiagnostic", async () => {
    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();
    const diagnostics: string[] = [];
    const client = new AcpStdioClient({
      agentId: "antigravity",
      input: serverToClient,
      output: clientToServer,
      onDiagnostic: (line) => diagnostics.push(line),
    });

    const rpcLog: string[] = [];
    let failMode = false;
    const send = (payload: unknown) => serverToClient.write(`${JSON.stringify(payload)}\n`);

    let buf = "";
    clientToServer.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let nl = buf.indexOf("\n");
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) {
          const msg = JSON.parse(line) as Record<string, unknown>;
          const method = String(msg.method ?? "");
          rpcLog.push(method);
          if (method === "initialize") {
            send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
          } else if (method === "session/new") {
            send({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                sessionId: "agy-cache-1",
                modes: { currentModeId: "default", availableModes: [{ id: "default" }, { id: "plan" }] },
                configOptions: [
                  { id: "model", category: "model", currentValue: "m1", options: [{ value: "m1" }, { value: "m2" }] },
                  { id: "thought_level", category: "thought_level", currentValue: "medium", options: [{ value: "low" }, { value: "medium" }, { value: "high" }] },
                ],
              },
            });
          } else if (method === "session/set_config_option") {
            const p = msg.params as { configId: string; value: string };
            if (failMode && p.configId === "mode") {
              send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "mode unsupported" } });
            } else {
              send({ jsonrpc: "2.0", id: msg.id, result: {} });
            }
          } else if (method === "session/set_mode") {
            if (failMode) {
              send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "mode unsupported" } });
            } else {
              send({ jsonrpc: "2.0", id: msg.id, result: {} });
            }
          } else if (method === "session/prompt") {
            send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
          }
        }
        nl = buf.indexOf("\n");
      }
    });

    await client.initialize();
    const sess = await client.newSession({
      cwd: "/repo",
      model: "m2",
      reasoningEffort: "high",
      mode: "plan",
    });
    assert.equal(client.hasLoadedSession(sess.sessionId), true);
    const afterNewCount = rpcLog.length;

    // Immediate prompt with identical model/effort/mode sends ONLY session/prompt (zero config RPCs)
    await client.prompt({
      sessionId: sess.sessionId,
      model: "m2",
      reasoningEffort: "high",
      mode: "plan",
      prompt: [{ type: "text", text: "Turn 1" }],
    });
    assert.deepEqual(rpcLog.slice(afterNewCount), ["session/prompt"]);

    // Turn 2 with identical settings again sends ONLY session/prompt
    const beforeTurn2 = rpcLog.length;
    await client.prompt({
      sessionId: sess.sessionId,
      model: "m2",
      reasoningEffort: "high",
      mode: "plan",
      prompt: [{ type: "text", text: "Turn 2" }],
    });
    assert.deepEqual(rpcLog.slice(beforeTurn2), ["session/prompt"]);

    // Turn 3 changing ONLY effort sends only one set_config_option + session/prompt
    const beforeTurn3 = rpcLog.length;
    await client.prompt({
      sessionId: sess.sessionId,
      model: "m2",
      reasoningEffort: "low",
      mode: "plan",
      prompt: [{ type: "text", text: "Turn 3" }],
    });
    assert.deepEqual(rpcLog.slice(beforeTurn3), ["session/set_config_option", "session/prompt"]);

    // Mode change failure surfaces through onDiagnostic instead of silent swallow
    failMode = true;
    await client.prompt({
      sessionId: sess.sessionId,
      model: "m2",
      reasoningEffort: "low",
      mode: "agent",
      prompt: [{ type: "text", text: "Turn 4" }],
    });
    assert.ok(diagnostics.some((d) => d.includes("setMode(default) failed")));

    await client.close();
  });
});
