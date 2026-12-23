import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import {
  clearLlmUsage,
  finishLlmUsageRequest,
  llmUsageSession,
  noteLlmUsageDelta,
  noteLlmUsageTurnStart,
  noteLlmUsageUsage,
} from "../llm/llmUsage/ledger.js";
import type { StreamEvent } from "../llm/streamEvents.js";
import { openSessionDb } from "../session/db/openDb.js";
import { loadAllSessions, loadSessionRows, upsertSession } from "../session/db/sessionRepository.js";
import type { Session } from "../session/types.js";
import { isVisibleWorkspaceSession } from "../shared/workspaceSessionPages.js";
import {
  AcpStdioClient,
  extractBracketEffort,
  normalizeAcpSessionUpdate,
  resolveAcpWireMode,
} from "./acpClient.js";
import { AcpTurnEventMapper, formatAcpToolProgressText } from "./eventMapper.js";
import { AcpAgentManager } from "./manager.js";
import { createAcpPermissionHandler } from "./permissionBridge.js";
import {
  AcpTurnExecutor,
  buildAcpPromptBlocks,
  executeAcpTurnWithConnection,
} from "./turnExecutor.js";
import { defaultCliAgentsSettings } from "../settings/cliAgentsSettings.js";

function makeAcpSession(id = "sess-acp-1"): Session {
  const now = Date.now();
  return {
    id,
    type: "agent",
    engine: "antigravity",
    acp: {
      agentId: "antigravity",
      remoteSessionId: "rem-1",
      cwd: "/repo",
      mode: "agent",
      memoryMcpInjected: true,
    },
    title: "Test ACP session",
    createdAt: now,
    updatedAt: now,
    status: "idle",
    progressText: "",
    messages: [],
    model: "gemini-4-neon",
    providerId: "gemini-4-neon",
    workspaceId: "cli-antigravity-abc",
    workspacePath: "/repo",
    pinned: false,
    archived: false,
    archivedAt: null,
    contextUsage: { usedTokens: 0 },
    plan: null,
  };
}

describe("Phase 3: SQLite persistence & visibility isolation", () => {
  it("persists and reloads engine & acp metadata in sessions.sqlite", () => {
    const tmp = mkdtempSync(join(tmpdir(), "jb-acp-db-"));
    try {
      const db = openSessionDb(tmp);
      const session = makeAcpSession();
      upsertSession(db, session);

      const rows = loadSessionRows(db);
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.engine, "antigravity");
      assert.deepEqual(rows[0]?.acp, session.acp);

      const full = loadAllSessions(db);
      assert.equal(full[0]?.engine, "antigravity");
      assert.equal(full[0]?.acp?.remoteSessionId, "rem-1");
      assert.equal(full[0]?.acp?.memoryMcpInjected, true);

      // ACP sessions stay isolated from Larry's native workspace session list
      assert.equal(isVisibleWorkspaceSession(rows[0]!, new Set()), false);
      db.close();
    } finally {
      try {
        rmSync(tmp, { recursive: true, force: true });
      } catch {
        // Ignore transient Windows SQLite WAL cleanup lock in temp dir.
      }
    }
  });
});

describe("Phase 3: AcpTurnEventMapper & PermissionBridge", () => {
  it("maps thought, diff edit, shell tool, and text into Larry messages and StreamEvents", () => {
    const messages: Session["messages"] = [];
    const events: StreamEvent[] = [];
    const mapper = new AcpTurnEventMapper(messages, {
      onStreamEvent: (e) => events.push(e),
    });

    mapper.apply({ kind: "thought_chunk", sessionId: "r1", text: "Checking..." });
    mapper.apply({
      kind: "tool_call",
      sessionId: "r1",
      toolCallId: "tc-1",
      title: "Edit file",
      toolKind: "edit",
      status: "completed",
      diffs: [{ path: "src/a.ts", oldText: "old", newText: "new" }],
    });
    mapper.apply({ kind: "message_chunk", sessionId: "r1", text: "Updated." });

    assert.equal(messages.length, 3); // assistant (thought+tool_call), tool (tool_result), assistant (text)
    assert.equal(messages[0]?.parts[0]?.type, "reasoning");
    const tc = messages[0]?.parts[1];
    assert.equal(tc?.type, "tool_call");
    if (tc?.type === "tool_call") {
      assert.equal(tc.name, "edit_file");
      assert.equal(tc.arguments.path, "src/a.ts");
      assert.equal(tc.arguments.old_string, "old");
      assert.equal(tc.arguments.new_string, "new");
    }
    assert.equal(messages[1]?.role, "tool");
    assert.equal(messages[2]?.parts[0]?.type, "text");
    assert.ok(events.some((e) => e.type === "reasoning_delta"));
    assert.ok(events.some((e) => e.type === "progress" && e.text === "Thinking…"));
    assert.ok(events.some((e) => e.type === "tool_call" && e.name === "edit_file"));
    assert.ok(events.some((e) => e.type === "tool_finished"));
    assert.ok(events.some((e) => e.type === "text_delta" && e.text === "Updated."));
  });

  it("emits animated progress labels for thinking and active ACP tool calls", () => {
    const messages: Session["messages"] = [];
    const progressTexts: string[] = [];
    const mapper = new AcpTurnEventMapper(messages, {
      onStreamEvent: (e) => {
        if (e.type === "progress") progressTexts.push(e.text);
      },
    });

    mapper.apply({ kind: "thought_chunk", sessionId: "r1", text: "Inspecting..." });
    mapper.apply({
      kind: "tool_call",
      sessionId: "r1",
      toolCallId: "tc-read",
      title: "Read file",
      toolKind: "read",
      status: "in_progress",
      rawInput: { path: "src/acp/eventMapper.ts" },
    });
    mapper.apply({
      kind: "tool_call_update",
      sessionId: "r1",
      toolCallId: "tc-read",
      status: "completed",
      textOutput: "ok",
    });

    assert.deepEqual(progressTexts, [
      "Thinking…",
      "Reading eventMapper.ts…",
      "Thinking…",
    ]);
    assert.equal(
      formatAcpToolProgressText("run_shell", "run_shell", { command: "npm test" }),
      "Running npm test…",
    );
    assert.equal(
      formatAcpToolProgressText("edit_file", "Edit", { path: "E:\\repo\\foo.ts" }),
      "Editing foo.ts…",
    );
  });

  it("bridges Safe mode approvals and auto-approves in Bypass mode", async () => {
    const req = {
      sessionId: "r1",
      toolCallId: "tc-shell",
      title: "Run tests",
      toolKind: "execute",
      command: "npm test",
      options: [
        { optionId: "opt-allow", name: "Allow", kind: "allow_once" },
        { optionId: "opt-always", name: "Always", kind: "allow_always" },
        { optionId: "opt-deny", name: "Deny", kind: "reject_once" },
      ],
    };

    const bypassHandler = createAcpPermissionHandler({
      fullPermissions: true,
      requestConfirmation: async () => {
        throw new Error("should not prompt in bypass");
      },
    });
    assert.deepEqual(await bypassHandler(req), { outcome: "selected", optionId: "opt-always" });

    const denyHandler = createAcpPermissionHandler({
      fullPermissions: false,
      requestConfirmation: async (input) => {
        assert.equal(input.toolName, "run_shell");
        assert.equal(input.command, "npm test");
        return false;
      },
    });
    assert.deepEqual(await denyHandler(req), { outcome: "selected", optionId: "opt-deny" });
  });

  it("executes a full ACP turn end-to-end with approval pause and Memory MCP injection", async () => {
    const c2s = new PassThrough();
    const s2c = new PassThrough();
    const client = new AcpStdioClient({ agentId: "cursor", input: s2c, output: c2s });

    let mcpInjectedName = "";
    let buf = "";
    c2s.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let nl = buf.indexOf("\n");
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) {
          nl = buf.indexOf("\n");
          continue;
        }
        const msg = JSON.parse(line) as Record<string, unknown>;
        const send = (p: unknown) => s2c.write(`${JSON.stringify(p)}\n`);

        if (msg.method === "initialize") {
          send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
        } else if (msg.method === "session/new") {
          const p = msg.params as { mcpServers: Array<{ name: string }> };
          mcpInjectedName = p.mcpServers[0]?.name ?? "";
          send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "cur-1" } });
        } else if (msg.method === "session/prompt") {
          const promptId = msg.id;
          send({
            jsonrpc: "2.0",
            id: 500,
            method: "session/request_permission",
            params: {
              sessionId: "cur-1",
              toolCall: { toolCallId: "t1", title: "Run build", kind: "execute", rawInput: { command: "npm run build" } },
              options: [{ optionId: "ok", name: "Allow", kind: "allow_once" }],
            },
          });
          setTimeout(() => {
            send({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId: "cur-1",
                update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Build succeeded." } },
              },
            });
            send({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn" } });
          }, 15);
        }
        nl = buf.indexOf("\n");
      }
    });

    await client.initialize();
    const session = makeAcpSession("sess-cur-1");
    session.engine = "cursor";
    session.acp = null;

    let promptedCommand = "";
    const events: StreamEvent[] = [];
    const res = await executeAcpTurnWithConnection(client, "native", {
      session,
      agentId: "cursor",
      cwd: "/repo",
      userText: "Run build",
      fullPermissions: false,
      signal: new AbortController().signal,
      getMcpServers: async () => [
        { type: "stdio", name: "larry-memory", command: "node", args: ["mem.js"] },
      ],
      requestConfirmation: async (input) => {
        promptedCommand = input.command ?? "";
        return true;
      },
      onStreamEvent: (e) => events.push(e),
      onSessionMutated: () => {},
    });

    assert.equal(res.stopReason, "completed");
    assert.equal(mcpInjectedName, "larry-memory");
    assert.equal(promptedCommand, "npm run build");
    const acpAfter = session.acp as Session["acp"];
    assert.equal(acpAfter?.remoteSessionId, "cur-1");
    assert.equal(acpAfter?.memoryMcpInjected, true);
    assert.ok(events.some((e) => e.type === "text_delta" && e.text === "Build succeeded."));
    await client.close();
  });

  it("maps Antigravity and Cursor wire modes accurately", () => {
    assert.equal(resolveAcpWireMode("antigravity", "agent", false), "default");
    assert.equal(resolveAcpWireMode("antigravity", "agent", true), "auto");
    assert.equal(resolveAcpWireMode("antigravity", "plan", false), "plan");
    assert.equal(resolveAcpWireMode("antigravity", "ask", false), undefined);
    assert.equal(resolveAcpWireMode("cursor", "agent", false), "agent");
    assert.equal(resolveAcpWireMode("cursor", "plan", false), "plan");
    assert.equal(resolveAcpWireMode("cursor", "ask", false), "ask");
  });

  it("extracts fixed reasoning effort from Cursor bracketed model IDs and parses ACP usage_update", () => {
    assert.equal(
      extractBracketEffort("grok-4.7[context=256k,reasoning_effort=high,fast=true]"),
      "high",
    );
    assert.equal(extractBracketEffort("grok-4.6[effort=high,fast=true]"), "high");
    assert.equal(
      extractBracketEffort("gpt-6.1-sol[context=272k,reasoning=medium,fast=false]"),
      "medium",
    );
    assert.equal(extractBracketEffort("kimi-k3[reasoning=max]"), "max");
    assert.equal(extractBracketEffort("auto-smart[optimize_for=balanced]"), undefined);
    assert.equal(extractBracketEffort("gemini-3.1-pro[]"), undefined);

    const parsed = normalizeAcpSessionUpdate({
      sessionId: "s-1",
      update: {
        sessionUpdate: "usage_update",
        used: 9345,
        size: 1048576,
        _meta: {
          antigravity: {
            turnUsage: {
              inputTokens: 9318,
              outputTokens: 27,
              cachedReadTokens: 1200,
              totalTokens: 9345,
            },
          },
        },
      },
    });
    assert.deepEqual(parsed, {
      kind: "context_usage",
      sessionId: "s-1",
      usedTokens: 9345,
      limitTokens: 1048576,
      cachedTokens: 1200,
      inputTokens: 9318,
      outputTokens: 27,
    });

    const parsedCost = normalizeAcpSessionUpdate({
      sessionId: "s-1",
      update: {
        sessionUpdate: "usage_update",
        used: 12000,
        size: 200000,
        cost: { amount: 0.042, currency: "USD" },
      },
    });
    assert.deepEqual(parsedCost, {
      kind: "context_usage",
      sessionId: "s-1",
      usedTokens: 12000,
      limitTokens: 200000,
      costUsd: 0.042,
      costCurrency: "USD",
    });
  });

  it("builds native ACP image blocks and attached file path blocks (including WSL)", () => {
    const tmp = mkdtempSync(join(tmpdir(), "jb-acp-att-"));
    try {
      const pngPath = join(tmp, "shot.png");
      const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      writeFileSync(pngPath, pngBytes);
      const docPath = "E:\\Work\\spec.md";

      const nativeBlocks = buildAcpPromptBlocks(
        "Check this",
        [
          { path: pngPath, name: "shot.png", kind: "image", mimeType: "image/png" },
          { path: docPath, name: "spec.md", kind: "file", mimeType: "text/markdown" },
        ],
        "native",
        "win32",
      );
      assert.equal(nativeBlocks.length, 2);
      assert.equal(nativeBlocks[0]?.type, "text");
      if (nativeBlocks[0]?.type === "text") {
        assert.ok(nativeBlocks[0].text.includes("Check this"));
        assert.ok(nativeBlocks[0].text.includes("<attached_files>"));
        assert.ok(nativeBlocks[0].text.includes("E:\\Work\\spec.md"));
      }
      assert.deepEqual(nativeBlocks[1], {
        type: "image",
        data: pngBytes.toString("base64"),
        mimeType: "image/png",
      });

      const wslBlocks = buildAcpPromptBlocks(
        "",
        [{ path: docPath, name: "spec.md", kind: "file", mimeType: "text/markdown" }],
        "wsl",
        "win32",
      );
      assert.equal(wslBlocks.length, 1);
      assert.equal(wslBlocks[0]?.type, "text");
      if (wslBlocks[0]?.type === "text") {
        assert.ok(wslBlocks[0].text.includes("/mnt/e/Work/spec.md"));
      }

      const imageOnlyBlocks = buildAcpPromptBlocks(
        "",
        [{ path: pngPath, name: "shot.png", kind: "image", mimeType: "image/png" }],
        "native",
        "win32",
      );
      assert.deepEqual(imageOnlyBlocks, [
        { type: "image", data: pngBytes.toString("base64"), mimeType: "image/png" },
      ]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("persists and reloads ACP contextUsage.limitTokens through SQLite", () => {
    const tmp = mkdtempSync(join(tmpdir(), "acp-ctx-limit-"));
    try {
      const db = openSessionDb(join(tmp, "sessions.sqlite"));
      const s = makeAcpSession("sess-ctx-limit");
      s.contextUsage = {
        usedTokens: 9345,
        limitTokens: 1_048_576,
        cachedTokens: 2048,
        inputTokens: 9318,
        source: "provider",
      };
      upsertSession(db, s);

      const loadedAll = loadAllSessions(db);
      const reloaded = loadedAll.find((x) => x.id === "sess-ctx-limit");
      assert.ok(reloaded);
      assert.equal(reloaded.contextUsage.usedTokens, 9345);
      assert.equal(reloaded.contextUsage.limitTokens, 1_048_576);
      assert.equal(reloaded.contextUsage.cachedTokens, 2048);
      assert.equal(reloaded.contextUsage.inputTokens, 9318);
      assert.equal(reloaded.contextUsage.source, "provider");

      const rowOnly = loadSessionRows(db).find((x) => x.id === "sess-ctx-limit");
      assert.equal(rowOnly?.contextUsage.limitTokens, 1_048_576);
      db.close();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("captures early usage_update size during session/new and applies result.usage when initial used is 0", async () => {
    const session = makeAcpSession("sess-early-ctx");
    session.acp = null;
    const events: StreamEvent[] = [];
    let updateHandler: ((u: import("./types.js").AcpNormalizedUpdate) => void) | null = null;
    const fakeConn: import("./types.js").AcpAgentConnection = {
      agentId: "antigravity",
      capabilities: null,
      isAlive: true,
      initialize: async () => ({ protocolVersion: 1, agentCapabilities: {}, raw: {} }),
      newSession: async () => {
        updateHandler?.({
          kind: "context_usage",
          sessionId: "rem-early",
          usedTokens: 0,
          limitTokens: 1_048_576,
        });
        return { sessionId: "rem-early", models: [], modes: [] };
      },
      setModel: async () => {},
      setMode: async () => {},
      prompt: async () => ({
        stopReason: "end_turn",
        usage: { inputTokens: 8100, outputTokens: 120, cachedTokens: 400, totalTokens: 8220 },
      }),
      cancel: async () => {},
      onUpdate: (h) => {
        updateHandler = h;
        return () => {
          if (updateHandler === h) updateHandler = null;
        };
      },
      setPermissionHandler: () => {},
      onExit: () => () => {},
      close: async () => {},
    };

    const res = await executeAcpTurnWithConnection(fakeConn, "native", {
      session,
      agentId: "antigravity",
      cwd: "/repo",
      userText: "hello",
      fullPermissions: true,
      signal: new AbortController().signal,
      requestConfirmation: async () => true,
      onStreamEvent: (ev) => events.push(ev),
      onSessionMutated: () => {},
    });

    assert.equal(res.stopReason, "completed");
    assert.equal(session.contextUsage.usedTokens, 8220);
    assert.equal(session.contextUsage.limitTokens, 1_048_576);
    assert.equal(session.contextUsage.cachedTokens, 400);
    assert.equal(session.contextUsage.inputTokens, 8100);
    const ctxEvents = events.filter((e) => e.type === "context_display");
    assert.equal(ctxEvents.length, 2);
    assert.equal(ctxEvents[1]?.limitTokens, 1_048_576);
    assert.equal(ctxEvents[1]?.usedTokens, 8220);
  });

  it("omits reasoning durationMs when buffered thought chunks arrive without measurable elapsed time", () => {
    const messages: Session["messages"] = [];
    const mapper = new AcpTurnEventMapper(messages, {
      onStreamEvent: () => {},
    });

    mapper.apply({ kind: "thought_chunk", sessionId: "r1", text: "Part 1. " });
    mapper.apply({ kind: "thought_chunk", sessionId: "r1", text: "Part 2." });

    const reasoning = messages[0]?.parts[0];
    assert.equal(reasoning?.type, "reasoning");
    if (reasoning?.type === "reasoning") {
      assert.equal(reasoning.text, "Part 1. Part 2.");
      assert.equal(reasoning.durationMs, undefined);
    }
  });

  it("emits inline toolCall + toolResult with consistent messageId on multi-chunk tool_finished for zero-redraw incremental UI", () => {
    const messages: Session["messages"] = [];
    const events: StreamEvent[] = [];
    const mapper = new AcpTurnEventMapper(messages, {
      onStreamEvent: (e) => events.push(e),
    });

    mapper.apply({
      kind: "tool_call",
      sessionId: "r1",
      toolCallId: "tc-shell",
      title: "Run tests",
      toolKind: "execute",
      status: "in_progress",
      rawInput: { command: "npm test" },
    });
    mapper.apply({
      kind: "tool_call_update",
      sessionId: "r1",
      toolCallId: "tc-shell",
      status: "in_progress",
      textOutput: "line 1\n",
    });
    mapper.apply({
      kind: "tool_call_update",
      sessionId: "r1",
      toolCallId: "tc-shell",
      status: "completed",
      textOutput: "line 1\npass\n",
    });

    const callEv = events.find((e) => e.type === "tool_call");
    const finEv = events.find((e) => e.type === "tool_finished");
    assert.ok(callEv && callEv.type === "tool_call");
    assert.ok(finEv && finEv.type === "tool_finished");
    assert.equal(finEv.messageId, callEv.messageId);
    assert.equal(finEv.toolCall?.name, "run_shell");
    assert.equal(finEv.toolCall?.status, "done");
    assert.equal(finEv.toolResult?.returnCode, 0);
    const firstContent = finEv.toolResult?.content[0];
    assert.equal(firstContent?.type === "text" ? firstContent.text : undefined, "line 1\npass\n");
    assert.equal(mapper.totalToolCalls, 1);
  });

  it("skips loadSession on warm connection, warns on load failure, and isolates concurrent sessions in AcpAgentManager", async () => {
    let spawnCount = 0;
    const closedIds: number[] = [];

    const makeFakeConn = (connId: number): import("./types.js").AcpAgentConnection & {
      loadCalls: number;
      newCalls: number;
      failNextLoad: boolean;
    } => {
      const loaded = new Set<string>();
      const listeners = new Set<import("./types.js").AcpUpdateListener>();
      const exitListeners = new Set<(info: { code: number | null; signal: string | null }) => void>();
      let alive = true;
      const conn = {
        agentId: "antigravity" as const,
        capabilities: { loadSession: true },
        get isAlive() {
          return alive;
        },
        loadCalls: 0,
        newCalls: 0,
        failNextLoad: false,
        initialize: async () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true }, raw: {} }),
        hasLoadedSession: (id: string) => alive && loaded.has(id),
        newSession: async () => {
          conn.newCalls += 1;
          const sid = `rem-${connId}-${conn.newCalls}`;
          loaded.add(sid);
          return { sessionId: sid, models: [], modes: [] };
        },
        loadSession: async (sid: string) => {
          conn.loadCalls += 1;
          if (conn.failNextLoad) {
            conn.failNextLoad = false;
            throw new Error("session expired");
          }
          loaded.add(sid);
        },
        prompt: async (p: import("./types.js").AcpPromptParams) => {
          for (const l of listeners) {
            l({ kind: "message_chunk", sessionId: p.sessionId, text: "ok" });
          }
          return { stopReason: "end_turn", configMs: 0 };
        },
        cancel: async () => {},
        onUpdate: (l: import("./types.js").AcpUpdateListener) => {
          listeners.add(l);
          return () => listeners.delete(l);
        },
        setPermissionHandler: () => {},
        onExit: (l: (info: { code: number | null; signal: string | null }) => void) => {
          exitListeners.add(l);
          return () => exitListeners.delete(l);
        },
        close: async () => {
          if (!alive) return;
          alive = false;
          closedIds.push(connId);
          for (const l of exitListeners) l({ code: 0, signal: null });
        },
      };
      return conn;
    };

    const spawned: Array<ReturnType<typeof makeFakeConn>> = [];
    const manager = new AcpAgentManager({
      getSettings: async () => defaultCliAgentsSettings(),
      spawnConnection: () => {
        spawnCount += 1;
        const c = makeFakeConn(spawnCount);
        spawned.push(c);
        return {
          connection: c,
          launch: {
            command: "agy",
            args: ["acp"],
            displayPath: "agy",
            protocol: "acp",
            runtime: "native",
          },
        };
      },
    });

    try {
      // Concurrent acquisitions for two different sessions on the same cwd get isolated connections
      const [acqA, acqB] = await Promise.all([
        manager.acquireConnection("antigravity", "/repo", { sessionId: "sess-a" }),
        manager.acquireConnection("antigravity", "/repo", { sessionId: "sess-b" }),
      ]);
      assert.notEqual(acqA.connection, acqB.connection);
      assert.equal(acqA.reused, false);
      assert.equal(acqB.reused, false);
      assert.equal(spawnCount, 2);
      acqA.release();
      acqB.release();

      // Re-acquiring sess-a reuses its exact warm connection (zero new spawn)
      const acqA2 = await manager.acquireConnection("antigravity", "/repo", { sessionId: "sess-a" });
      assert.equal(acqA2.connection, acqA.connection);
      assert.equal(acqA2.reused, true);
      assert.equal(spawnCount, 2);
      acqA2.release();

      // Turn 1 -> Turn 2 via AcpTurnExecutor reuses warm process and skips loadSession
      const executor = new AcpTurnExecutor("antigravity", manager);
      const sessA = makeAcpSession("sess-a");
      sessA.acp = null;
      const warnings: Array<{ event: string; fields: Record<string, unknown> }> = [];

      const turn1 = await executor.execute({
        session: sessA,
        agentId: "antigravity",
        cwd: "/repo",
        userText: "turn 1",
        fullPermissions: true,
        signal: new AbortController().signal,
        requestConfirmation: async () => true,
        onStreamEvent: () => {},
        onSessionMutated: () => {},
        onWarn: (event, fields) => warnings.push({ event, fields }),
      });
      assert.equal(turn1.stopReason, "completed");
      assert.equal(turn1.metrics?.sessionAction, "created");
      assert.equal(turn1.metrics?.connectionReused, true);
      assert.equal(spawned[0]?.loadCalls, 0);

      const turn2 = await executor.execute({
        session: sessA,
        agentId: "antigravity",
        cwd: "/repo",
        userText: "turn 2",
        fullPermissions: true,
        signal: new AbortController().signal,
        requestConfirmation: async () => true,
        onStreamEvent: () => {},
        onSessionMutated: () => {},
        onWarn: (event, fields) => warnings.push({ event, fields }),
      });
      assert.equal(turn2.stopReason, "completed");
      assert.equal(turn2.metrics?.sessionAction, "reused");
      assert.equal(turn2.metrics?.connectionReused, true);
      assert.equal(spawned[0]?.loadCalls, 0);

      // Releasing sess-a closes only sess-a's process, then next turn spawns fresh and logs load failure
      await manager.releaseSession("sess-a");
      assert.ok(closedIds.includes(1));
      assert.equal(closedIds.includes(2), false);

      // Force the fresh connection's loadSession to fail and verify onWarn fires
      const origSpawn = spawnCount;
      const turn3ConnPromise = manager.acquireConnection("antigravity", "/repo", { sessionId: "sess-a" });
      const acqA3 = await turn3ConnPromise;
      assert.equal(spawnCount, origSpawn + 1);
      (acqA3.connection as ReturnType<typeof makeFakeConn>).failNextLoad = true;
      acqA3.release();

      const turn3 = await executor.execute({
        session: sessA,
        agentId: "antigravity",
        cwd: "/repo",
        userText: "turn 3",
        fullPermissions: true,
        signal: new AbortController().signal,
        requestConfirmation: async () => true,
        onStreamEvent: () => {},
        onSessionMutated: () => {},
        onWarn: (event, fields) => warnings.push({ event, fields }),
      });
      assert.equal(turn3.stopReason, "completed");
      assert.equal(turn3.metrics?.sessionAction, "recreated");
      assert.equal(warnings.length, 1);
      assert.equal(warnings[0]?.event, "acp.session.load_failed");
    } finally {
      await manager.disposeAll();
    }
  });

  it("maps ACP plan, current_mode_update, config_option_update, and session_info_update into Larry session state", async () => {
    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();
    const client = new AcpStdioClient({
      agentId: "antigravity",
      input: serverToClient,
      output: clientToServer,
    });

    let buf = "";
    clientToServer.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const msg = JSON.parse(line) as { id?: number; method?: string };
        if (msg.method === "initialize") {
          serverToClient.write(
            JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } }) + "\n",
          );
        } else if (msg.method === "session/new") {
          serverToClient.write(
            JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "rem-p0" } }) + "\n",
          );
        } else if (msg.method === "session/prompt") {
          serverToClient.write(
            JSON.stringify({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId: "rem-p0",
                update: {
                  sessionUpdate: "plan",
                  entries: [
                    { content: "Read config", status: "in_progress" },
                    { content: "Apply patch", status: "pending" },
                  ],
                },
              },
            }) + "\n",
          );
          serverToClient.write(
            JSON.stringify({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId: "rem-p0",
                update: {
                  sessionUpdate: "plan",
                  entries: [
                    { content: "Read config", status: "completed" },
                    { content: "Apply patch", status: "completed" },
                  ],
                },
              },
            }) + "\n",
          );
          serverToClient.write(
            JSON.stringify({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId: "rem-p0",
                update: { sessionUpdate: "current_mode_update", currentModeId: "plan" },
              },
            }) + "\n",
          );
          serverToClient.write(
            JSON.stringify({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId: "rem-p0",
                update: {
                  sessionUpdate: "config_option_update",
                  configOptions: [
                    {
                      id: "model",
                      category: "model",
                      currentValue: "gemini-4-carbon",
                      options: [
                        { value: "gemini-4-neon", name: "Gemini 4 Neon" },
                        { value: "gemini-4-carbon", name: "Gemini 4 Carbon" },
                      ],
                    },
                    {
                      id: "thought_level",
                      category: "thought_level",
                      currentValue: "high",
                      options: [
                        { value: "low", name: "Low" },
                        { value: "high", name: "High" },
                      ],
                    },
                  ],
                },
              },
            }) + "\n",
          );
          serverToClient.write(
            JSON.stringify({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId: "rem-p0",
                update: { sessionUpdate: "session_info_update", title: "Refactored ACP config" },
              },
            }) + "\n",
          );
          serverToClient.write(
            JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                stopReason: "end_turn",
                usage: {
                  inputTokens: 1500,
                  outputTokens: 320,
                  cachedReadTokens: 400,
                  totalTokens: 1820,
                  cost: { amount: 0.015, currency: "USD" },
                },
              },
            }) + "\n",
          );
        }
      }
    });

    await client.initialize();
    const session = makeAcpSession("sess-p0-all");
    session.acp = null;
    const events: StreamEvent[] = [];
    const usageReports: Array<Record<string, unknown>> = [];
    let infoChangedCount = 0;

    const res = await executeAcpTurnWithConnection(client, "native", {
      session,
      agentId: "antigravity",
      cwd: "/repo",
      userText: "Refactor ACP",
      fullPermissions: true,
      signal: new AbortController().signal,
      requestConfirmation: async () => true,
      onStreamEvent: (e) => events.push(e),
      onSessionMutated: () => {},
      onSessionInfoChanged: () => {
        infoChangedCount += 1;
      },
      onUsage: (u) => usageReports.push(u),
    });

    assert.equal(res.stopReason, "completed");
    assert.ok(session.plan);
    assert.equal(session.plan?.status, "completed");
    assert.equal(session.plan?.steps.length, 2);
    assert.equal(session.plan?.steps[0]?.status, "completed");
    assert.equal(
      events.filter((e) => e.type === "plan").length,
      2,
    );
    assert.equal(
      session.messages.some(
        (m) =>
          m.role === "assistant" &&
          m.parts.some(
            (p) => p.type === "tool_call" && p.name === "create_plan" && p.id === session.plan?.createToolCallId,
          ),
      ),
      true,
    );
    assert.equal(session.composerRunMode, "plan");
    assert.equal(session.model, "gemini-4-carbon");
    assert.equal(session.reasoningEffort, "high");
    assert.equal(session.title, "Refactored ACP config");
    assert.ok(infoChangedCount >= 2);
    assert.equal(usageReports.length, 1);
    assert.equal(usageReports[0]?.costUsd, 0.015);
    assert.equal(usageReports[0]?.outputTokens, 320);

    // Verify llmUsage ledger records authoritative provider costUsd even for unknown CLI models
    const ledgerSessionId = "sess-acp-ledger-test";
    clearLlmUsage(ledgerSessionId);
    try {
      noteLlmUsageTurnStart(ledgerSessionId);
      noteLlmUsageDelta({
        requestId: "req-acp-1",
        sessionId: ledgerSessionId,
        model: "unknown-cli-model-xyz",
        text: "Hello from ACP",
      });
      noteLlmUsageUsage({
        requestId: "req-acp-1",
        sessionId: ledgerSessionId,
        model: "unknown-cli-model-xyz",
        promptTokens: 1500,
        completionTokens: 320,
        cachedTokens: 400,
        totalTokens: 1820,
        costUsd: 0.015,
      });
      finishLlmUsageRequest({ requestId: "req-acp-1" });
      const snap = llmUsageSession(ledgerSessionId);
      assert.ok(snap);
      assert.equal(snap?.totals.promptTokens, 1500);
      assert.equal(snap?.totals.completionTokens, 320);
      assert.equal(snap?.totals.costUsd, 0.015);
    } finally {
      clearLlmUsage(ledgerSessionId);
    }

    await client.close();
  });

  it("maps tool locations, multi-file diffs, and image/resource_link content blocks", () => {
    const messages: Session["messages"] = [];
    const events: StreamEvent[] = [];
    const mapper = new AcpTurnEventMapper(messages, {
      onStreamEvent: (e) => events.push(e),
    });

    // 1) Tool call with locations but no rawInput.path populates path/line and progress filename
    const readUpdate = normalizeAcpSessionUpdate({
      sessionId: "s-1",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "tc-loc",
        kind: "read",
        title: "Read file",
        status: "in_progress",
        locations: [{ path: "src/acp/acpClient.ts", line: 42 }],
      },
    });
    assert.ok(readUpdate);
    mapper.apply(readUpdate!);
    const progressEv = events.find((e) => e.type === "progress");
    assert.equal(progressEv?.type === "progress" ? progressEv.text : "", "Reading acpClient.ts…");

    // 2) Multi-file diff splits into distinct edit_file tool calls so every file renders a diff card
    const multiDiff = normalizeAcpSessionUpdate({
      sessionId: "s-1",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "tc-multi",
        kind: "edit",
        title: "Patch 2 files",
        status: "completed",
        content: [
          { type: "diff", path: "src/a.ts", oldText: "a1", newText: "a2" },
          { type: "diff", path: "src/b.ts", oldText: "b1", newText: "b2" },
        ],
      },
    });
    assert.ok(multiDiff);
    mapper.apply(multiDiff!);
    const editCalls = messages
      .flatMap((m) => m.parts)
      .filter((p) => p.type === "tool_call" && p.name === "edit_file");
    assert.equal(editCalls.length, 2);
    assert.equal(editCalls[0]?.type === "tool_call" ? editCalls[0].arguments.path : "", "src/a.ts");
    assert.equal(editCalls[1]?.type === "tool_call" ? editCalls[1].arguments.path : "", "src/b.ts");

    // 3) Image and resource_link content blocks in tool_call & agent_message_chunk become AttachmentParts
    const imgTool = normalizeAcpSessionUpdate({
      sessionId: "s-1",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "tc-img",
        title: "Screenshot",
        status: "completed",
        content: [
          {
            type: "content",
            content: { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
          },
          {
            type: "resource_link",
            uri: "file:///repo/report.pdf",
            name: "report.pdf",
            mimeType: "application/pdf",
          },
        ],
      },
    });
    assert.ok(imgTool);
    mapper.apply(imgTool!);

    const msgChunkWithLink = normalizeAcpSessionUpdate({
      sessionId: "s-1",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "resource_link",
          uri: "file:///repo/summary.md",
          name: "summary.md",
          mimeType: "text/markdown",
        },
      },
    });
    assert.ok(msgChunkWithLink);
    mapper.apply(msgChunkWithLink!);

    const attachments = messages
      .flatMap((m) => (m.role === "assistant" ? m.parts : []))
      .filter((p) => p.type === "attachment");
    assert.equal(attachments.length, 3);
    assert.equal(attachments[0]?.type === "attachment" ? attachments[0].kind : "", "image");
    assert.ok(attachments[0]?.type === "attachment" && attachments[0].uri.startsWith("data:image/png;base64,"));
    assert.equal(attachments[1]?.type === "attachment" ? attachments[1].name : "", "report.pdf");
    assert.equal(attachments[2]?.type === "attachment" ? attachments[2].name : "", "summary.md");
  });

  it("lists remote ACP sessions via session/list and imports history via user_message_chunk replay", async () => {
    const settings = defaultCliAgentsSettings();
    const manager = new AcpAgentManager({
      getSettings: async () => settings,
      spawnConnection: () => {
        const clientToServer = new PassThrough();
        const serverToClient = new PassThrough();
        const client = new AcpStdioClient({
          agentId: "antigravity",
          input: serverToClient,
          output: clientToServer,
        });

        let buf = "";
        clientToServer.on("data", (chunk: Buffer) => {
          buf += chunk.toString("utf8");
          const lines = buf.split("\n");
          buf = lines.pop() ?? "";
          for (const line of lines) {
            if (!line.trim()) continue;
            const msg = JSON.parse(line) as { id?: number; method?: string };
            if (msg.method === "initialize") {
              serverToClient.write(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id: msg.id,
                  result: {
                    protocolVersion: 1,
                    agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
                  },
                }) + "\n",
              );
            } else if (msg.method === "session/list") {
              serverToClient.write(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id: msg.id,
                  result: {
                    sessions: [
                      {
                        sessionId: "rem-old-1",
                        cwd: "/repo",
                        title: "Existing Antigravity task",
                        updatedAt: "2026-12-18T00:00:00.000Z",
                      },
                    ],
                  },
                }) + "\n",
              );
            } else if (msg.method === "session/load") {
              serverToClient.write(
                JSON.stringify({
                  jsonrpc: "2.0",
                  method: "session/update",
                  params: {
                    sessionId: "rem-old-1",
                    update: {
                      sessionUpdate: "user_message_chunk",
                      content: { type: "text", text: "Explain ACP" },
                    },
                  },
                }) + "\n",
              );
              serverToClient.write(
                JSON.stringify({
                  jsonrpc: "2.0",
                  method: "session/update",
                  params: {
                    sessionId: "rem-old-1",
                    update: {
                      sessionUpdate: "agent_message_chunk",
                      content: { type: "text", text: "ACP is Agent Client Protocol." },
                    },
                  },
                }) + "\n",
              );
              serverToClient.write(
                JSON.stringify({
                  jsonrpc: "2.0",
                  method: "session/update",
                  params: {
                    sessionId: "rem-old-1",
                    update: {
                      sessionUpdate: "session_info_update",
                      title: "ACP Overview",
                    },
                  },
                }) + "\n",
              );
              serverToClient.write(
                JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }) + "\n",
              );
            }
          }
        });

        return {
          connection: client,
          launch: {
            command: "agy",
            args: ["acp"],
            displayPath: "agy",
            protocol: "acp",
            runtime: "native",
          },
        };
      },
    });

    try {
      const listed = await manager.listRemoteSessions("antigravity", { cwd: "/repo" });
      assert.equal(listed.sessions.length, 1);
      assert.equal(listed.sessions[0]?.sessionId, "rem-old-1");
      assert.equal(listed.sessions[0]?.title, "Existing Antigravity task");

      const transcript = await manager.loadRemoteSessionTranscript(
        "antigravity",
        "rem-old-1",
        "/repo",
        { localSessionId: "sess-imported-1" },
      );
      assert.equal(transcript.title, "ACP Overview");
      assert.equal(transcript.messages.length, 2);
      assert.equal(transcript.messages[0]?.role, "user");
      assert.equal(
        transcript.messages[0]?.parts[0]?.type === "text" ? transcript.messages[0].parts[0].text : "",
        "Explain ACP",
      );
      assert.equal(transcript.messages[1]?.role, "assistant");
      assert.equal(
        transcript.messages[1]?.parts[0]?.type === "text" ? transcript.messages[1].parts[0].text : "",
        "ACP is Agent Client Protocol.",
      );
    } finally {
      await manager.disposeAll();
    }
  });

  it("prefers session/resume when advertised, falls back to session/load on resume failure, and sends graceful session/close on release/dispose", async () => {
    const rpcLog: Array<{ method: string; sessionId?: string }> = [];
    let failResume = false;

    const createClientWithCaps = (sessionCapabilities: Record<string, unknown>) => {
      const clientToServer = new PassThrough();
      const serverToClient = new PassThrough();
      const client = new AcpStdioClient({
        agentId: "antigravity",
        input: serverToClient,
        output: clientToServer,
      });

      let buf = "";
      clientToServer.on("data", (chunk: Buffer) => {
        buf += chunk.toString("utf8");
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const msg = JSON.parse(line) as {
            id?: number;
            method?: string;
            params?: { sessionId?: string };
          };
          if (msg.method) {
            rpcLog.push({
              method: msg.method,
              ...(msg.params?.sessionId ? { sessionId: msg.params.sessionId } : {}),
            });
          }
          if (msg.method === "initialize") {
            serverToClient.write(
              JSON.stringify({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  protocolVersion: 1,
                  agentCapabilities: { loadSession: true, sessionCapabilities },
                },
              }) + "\n",
            );
          } else if (msg.method === "session/resume") {
            if (failResume) {
              serverToClient.write(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id: msg.id,
                  error: { code: -32601, message: "session/resume unsupported" },
                }) + "\n",
              );
            } else {
              serverToClient.write(
                JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }) + "\n",
              );
            }
          } else if (msg.method === "session/load") {
            serverToClient.write(
              JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }) + "\n",
            );
          } else if (msg.method === "session/prompt") {
            serverToClient.write(
              JSON.stringify({
                jsonrpc: "2.0",
                id: msg.id,
                result: { stopReason: "end_turn" },
              }) + "\n",
            );
          } else if (msg.method === "session/close") {
            serverToClient.write(
              JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }) + "\n",
            );
          }
        }
      });

      return client;
    };

    // 1) Agent advertises resume + close -> cold turn uses session/resume (no session/load), close sends session/close
    const client1 = createClientWithCaps({ resume: {}, close: {} });
    await client1.initialize();
    const sess1 = makeAcpSession("sess-resume-ok");
    const warnings1: Array<{ event: string; fields: Record<string, unknown> }> = [];
    const res1 = await executeAcpTurnWithConnection(client1, "native", {
      session: sess1,
      agentId: "antigravity",
      cwd: "/repo",
      userText: "continue",
      fullPermissions: true,
      signal: new AbortController().signal,
      requestConfirmation: async () => true,
      onStreamEvent: () => {},
      onSessionMutated: () => {},
      onWarn: (event, fields) => warnings1.push({ event, fields }),
    });
    assert.equal(res1.stopReason, "completed");
    assert.equal(res1.metrics?.sessionAction, "resumed");
    assert.equal(warnings1.length, 0);
    assert.equal(rpcLog.some((r) => r.method === "session/resume" && r.sessionId === "rem-1"), true);
    assert.equal(rpcLog.some((r) => r.method === "session/load"), false);

    // Graceful close sends session/close for the active remote session before closing transport
    await client1.close();
    assert.equal(rpcLog.some((r) => r.method === "session/close" && r.sessionId === "rem-1"), true);

    // 2) Agent advertises resume, but resume fails -> warns & seamlessly falls back to session/load
    rpcLog.length = 0;
    failResume = true;
    const client2 = createClientWithCaps({ resume: {}, close: {} });
    await client2.initialize();
    const sess2 = makeAcpSession("sess-resume-fallback");
    const warnings2: Array<{ event: string; fields: Record<string, unknown> }> = [];
    const res2 = await executeAcpTurnWithConnection(client2, "native", {
      session: sess2,
      agentId: "antigravity",
      cwd: "/repo",
      userText: "fallback test",
      fullPermissions: true,
      signal: new AbortController().signal,
      requestConfirmation: async () => true,
      onStreamEvent: () => {},
      onSessionMutated: () => {},
      onWarn: (event, fields) => warnings2.push({ event, fields }),
    });
    assert.equal(res2.stopReason, "completed");
    assert.equal(res2.metrics?.sessionAction, "loaded");
    assert.equal(warnings2.length, 1);
    assert.equal(warnings2[0]?.event, "acp.session.resume_failed");
    assert.equal(rpcLog.some((r) => r.method === "session/resume"), true);
    assert.equal(rpcLog.some((r) => r.method === "session/load" && r.sessionId === "rem-1"), true);
    await client2.close();
    assert.equal(rpcLog.some((r) => r.method === "session/close" && r.sessionId === "rem-1"), true);

    // 3) Agent does NOT advertise resume or close -> skips session/resume & skips session/close cleanly
    rpcLog.length = 0;
    const client3 = createClientWithCaps({});
    await client3.initialize();
    const sess3 = makeAcpSession("sess-no-resume");
    const res3 = await executeAcpTurnWithConnection(client3, "native", {
      session: sess3,
      agentId: "antigravity",
      cwd: "/repo",
      userText: "load only",
      fullPermissions: true,
      signal: new AbortController().signal,
      requestConfirmation: async () => true,
      onStreamEvent: () => {},
      onSessionMutated: () => {},
    });
    assert.equal(res3.stopReason, "completed");
    assert.equal(res3.metrics?.sessionAction, "loaded");
    assert.equal(rpcLog.some((r) => r.method === "session/resume"), false);
    assert.equal(rpcLog.some((r) => r.method === "session/load"), true);
    await client3.close();
    assert.equal(rpcLog.some((r) => r.method === "session/close"), false);
  });

  it("encodes native audio and resource_link prompt blocks based on ACP promptCapabilities", () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "jb-acp-p2-media-"));
    try {
      const audioPath = join(tmpDir, "voice.mp3");
      const videoPath = join(tmpDir, "demo.mp4");
      writeFileSync(audioPath, Buffer.from("ID3-fake-mp3-bytes"));
      writeFileSync(videoPath, Buffer.from("ftyp-fake-mp4-bytes"));

      const attachments = [
        { path: audioPath, name: "voice.mp3", kind: "audio" as const, mimeType: "audio/mpeg" },
        { path: videoPath, name: "demo.mp4", kind: "video" as const, mimeType: "video/mp4" },
      ];

      // With promptCapabilities.audio + embeddedContext enabled:
      const richBlocks = buildAcpPromptBlocks(
        "Analyze these",
        attachments,
        "native",
        undefined,
        { audio: true, embeddedContext: true },
      );
      const audioBlock = richBlocks.find((b) => b.type === "audio");
      assert.ok(audioBlock && audioBlock.type === "audio");
      assert.equal(audioBlock.mimeType, "audio/mpeg");
      assert.equal(
        Buffer.from(audioBlock.data, "base64").toString("utf8"),
        "ID3-fake-mp3-bytes",
      );
      const linkBlock = richBlocks.find((b) => b.type === "resource_link");
      assert.ok(linkBlock && linkBlock.type === "resource_link");
      assert.equal(linkBlock.name, "demo.mp4");
      assert.equal(linkBlock.mimeType, "video/mp4");
      assert.ok(linkBlock.uri.startsWith("file://"));

      // Without audio/embeddedContext capabilities: falls back to text path note
      const fallbackBlocks = buildAcpPromptBlocks(
        "Analyze these",
        attachments,
        "native",
        undefined,
        {},
      );
      assert.equal(fallbackBlocks.some((b) => b.type === "audio"), false);
      assert.equal(fallbackBlocks.some((b) => b.type === "resource_link"), false);
      assert.equal(fallbackBlocks.length, 1);
      assert.ok(
        fallbackBlocks[0]?.type === "text" &&
          fallbackBlocks[0].text.includes("voice.mp3") &&
          fallbackBlocks[0].text.includes("demo.mp4"),
      );
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("handles ACP elicitation/create user input, session/steer, and session/fork", async () => {
    const c2s = new PassThrough();
    const s2c = new PassThrough();
    const client = new AcpStdioClient({ agentId: "antigravity", input: s2c, output: c2s });

    const seen: Array<{ method: string; params: Record<string, unknown> }> = [];
    let elicitationResponse: Record<string, unknown> | null = null;
    let rejectSteer = false;

    let buf = "";
    c2s.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let nl = buf.indexOf("\n");
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) {
          nl = buf.indexOf("\n");
          continue;
        }
        const msg = JSON.parse(line) as Record<string, unknown>;
        const send = (p: unknown) => s2c.write(`${JSON.stringify(p)}\n`);

        if (typeof msg.method === "string") {
          const params = (msg.params as Record<string, unknown>) ?? {};
          seen.push({ method: msg.method, params });
          if (msg.method === "initialize") {
            send({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocolVersion: 1,
                agentCapabilities: {
                  sessionCapabilities: { fork: {} },
                },
              },
            });
          } else if (msg.method === "session/fork") {
            send({
              jsonrpc: "2.0",
              id: msg.id,
              result: { sessionId: "rem-forked-2" },
            });
          } else if (msg.method === "session/steer") {
            if (rejectSteer) {
              send({
                jsonrpc: "2.0",
                id: msg.id,
                error: { code: -32601, message: "Method not found" },
              });
            } else {
              send({ jsonrpc: "2.0", id: msg.id, result: {} });
            }
          }
        } else if (msg.id === "srv-elicit-1") {
          elicitationResponse = msg.result as Record<string, unknown>;
        }
        nl = buf.indexOf("\n");
      }
    });

    await client.initialize();
    const receivedQuestions: string[] = [];
    client.setUserInputHandler(async (req) => {
      receivedQuestions.push(req.question);
      return { answered: true, selectedOptions: ["PostgreSQL"] };
    }, "rem-1");

    // Server sends elicitation/create reverse RPC
    s2c.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: "srv-elicit-1",
        method: "elicitation/create",
        params: {
          sessionId: "rem-1",
          message: "Which database engine?",
          requestedSchema: {
            type: "object",
            properties: {
              db: { type: "string", enum: ["PostgreSQL", "SQLite"] },
            },
          },
        },
      }) + "\n",
    );
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(receivedQuestions, ["Which database engine?"]);
    assert.deepEqual(elicitationResponse, {
      action: "accept",
      content: {
        db: "PostgreSQL",
        answer: "PostgreSQL",
        selectedOptions: ["PostgreSQL"],
      },
    });

    // session/fork
    const forked = await client.forkSession("rem-1", "/repo");
    assert.equal(forked.sessionId, "rem-forked-2");

    // session/steer: succeeds then gracefully returns false on -32601
    const okSteer = await client.steer("rem-1", [{ type: "text", text: "focus on tests" }]);
    assert.equal(okSteer, true);
    rejectSteer = true;
    const unsupportedSteer = await client.steer("rem-1", [{ type: "text", text: "another" }]);
    assert.equal(unsupportedSteer, false);

    assert.equal(seen.some((m) => m.method === "session/fork"), true);
    assert.equal(seen.some((m) => m.method === "session/steer"), true);
    await client.close();
  });
});
