import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import { CodexAppServerClient } from "./codexAppServerClient.js";
import {
  discoverAntigravityPaths,
  discoverCliAgentProjects,
  discoverCodexPaths,
  discoverCursorPaths,
} from "./projectDiscovery.js";
import type { AcpNormalizedUpdate } from "./types.js";
import { decodeFileUriToPath, windowsToWslPath, wslToWindowsPath } from "./wslPath.js";

describe("wslPath helpers", () => {
  it("converts Windows and WSL paths symmetrically", () => {
    assert.equal(windowsToWslPath("E:\\YouYeeOpenSource\\JellyBot"), "/mnt/e/YouYeeOpenSource/JellyBot");
    assert.equal(wslToWindowsPath("/mnt/e/YouYeeOpenSource/JellyBot"), "E:\\YouYeeOpenSource\\JellyBot");
    assert.equal(decodeFileUriToPath("file:///e%3A/YouYeeOpenSource/JellyBot", "win32"), "e:\\YouYeeOpenSource\\JellyBot");
    assert.equal(decodeFileUriToPath("file:///Users/dev/project", "darwin"), "/Users/dev/project");
    assert.equal(decodeFileUriToPath("vscode-remote://wsl+Ubuntu/home/dev", "win32"), null);
  });
});

describe("CodexAppServerClient", () => {
  it("bridges initialize, model/list, thread/start, streaming deltas, approval, and turn/completed", async () => {
    const c2s = new PassThrough();
    const s2c = new PassThrough();
    const client = new CodexAppServerClient({ input: s2c, output: c2s });

    const updates: AcpNormalizedUpdate[] = [];
    client.onUpdate((u) => updates.push(u));
    client.setPermissionHandler(async (req) => {
      assert.equal(req.command, "npm test");
      return { outcome: "selected", optionId: "accept" };
    });

    let approvalReply: unknown = null;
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
          send({ id: msg.id, result: { userAgent: "codex/0.178.0" } });
        } else if (msg.method === "model/list") {
          send({
            id: msg.id,
            result: {
              data: [
                {
                  id: "gpt-6.3-astra",
                  displayName: "GPT-6.3-Astra",
                  isDefault: true,
                  defaultReasoningEffort: "high",
                  supportedReasoningEfforts: [
                    { reasoningEffort: "low" },
                    { reasoningEffort: "medium" },
                    { reasoningEffort: "high" },
                    { reasoningEffort: "xhigh" },
                    { reasoningEffort: "max" },
                  ],
                },
              ],
            },
          });
        } else if (msg.method === "account/read") {
          send({ id: msg.id, result: { account: { type: "chatgpt" }, requiresOpenaiAuth: true } });
        } else if (msg.method === "thread/start") {
          const params = msg.params as { config?: { mcp_servers?: Record<string, unknown> } };
          assert.ok(params.config?.mcp_servers?.["larry-memory"]);
          send({ id: msg.id, result: { thread: { id: "thr-1" }, model: "gpt-6.3-astra" } });
        } else if (msg.method === "turn/start") {
          const params = msg.params as { effort?: string };
          assert.equal(params.effort, "xhigh");
          send({ id: msg.id, result: { turn: { id: "turn-1" } } });
          send({ method: "item/reasoning/textDelta", params: { threadId: "thr-1", delta: "Planning..." } });
          send({
            method: "item/started",
            params: { threadId: "thr-1", item: { id: "fc-1", type: "fileChange", changes: [{ path: "a.ts", diff: "+ok" }] } },
          });
          send({
            id: 77,
            method: "item/commandExecution/requestApproval",
            params: { threadId: "thr-1", itemId: "cmd-1", command: "npm test", cwd: "/repo" },
          });
        } else if (msg.id === 77 && msg.result) {
          approvalReply = msg.result;
          send({ method: "item/agentMessage/delta", params: { threadId: "thr-1", delta: "Done." } });
          send({
            method: "thread/tokenUsage/updated",
            params: {
              threadId: "thr-1",
              turnId: "turn-1",
              tokenUsage: {
                modelContextWindow: 272000,
                last: {
                  inputTokens: 12000,
                  cachedInputTokens: 8000,
                  outputTokens: 400,
                  reasoningOutputTokens: 120,
                  totalTokens: 12400,
                },
                total: {
                  inputTokens: 12000,
                  cachedInputTokens: 8000,
                  outputTokens: 400,
                  reasoningOutputTokens: 120,
                  totalTokens: 12400,
                },
              },
            },
          });
          send({ method: "turn/completed", params: { threadId: "thr-1", turn: { id: "turn-1", status: "completed" } } });
        }
        nl = buf.indexOf("\n");
      }
    });

    await client.initialize();
    assert.equal(client.models[0]?.id, "gpt-6.3-astra");
    assert.deepEqual(client.models[0]?.reasoningLevels, [
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    assert.equal(client.models[0]?.defaultReasoningEffort, "high");

    const sess = await client.newSession({
      cwd: "/repo",
      mcpServers: [{ type: "stdio", name: "larry-memory", command: "node", args: ["mem.js"] }],
    });
    assert.equal(sess.sessionId, "thr-1");

    const res = await client.prompt({
      sessionId: sess.sessionId,
      reasoningEffort: "xhigh",
      prompt: [{ type: "text", text: "Fix bug" }],
    });
    assert.equal(res.stopReason, "end_turn");
    assert.deepEqual(approvalReply, { decision: "accept" });
    assert.equal(updates.some((u) => u.kind === "thought_chunk" && u.text === "Planning..."), true);
    assert.equal(updates.some((u) => u.kind === "tool_call" && u.diffs?.[0]?.path === "a.ts"), true);
    assert.equal(updates.some((u) => u.kind === "message_chunk" && u.text === "Done."), true);
    assert.deepEqual(
      updates.find((u) => u.kind === "context_usage"),
      {
        kind: "context_usage",
        sessionId: "thr-1",
        usedTokens: 12400,
        limitTokens: 272000,
        cachedTokens: 8000,
        inputTokens: 12000,
        outputTokens: 400,
      },
    );
    await client.close();
  });

  it("supports Codex thread/list, turn/plan/updated, thread/name/updated, and thread/resume replay", async () => {
    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();
    const client = new CodexAppServerClient({
      input: serverToClient,
      output: clientToServer,
    });

    const updates: AcpNormalizedUpdate[] = [];
    client.onUpdate((u) => updates.push(u));

    let buf = "";
    clientToServer.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const msg = JSON.parse(line) as { id?: number; method?: string; params?: Record<string, unknown> };
        if (msg.method === "initialize") {
          serverToClient.write(JSON.stringify({ id: msg.id, result: { userAgent: "codex/0.120" } }) + "\n");
        } else if (msg.method === "model/list") {
          serverToClient.write(JSON.stringify({ id: msg.id, result: { data: [] } }) + "\n");
        } else if (msg.method === "account/read") {
          serverToClient.write(JSON.stringify({ id: msg.id, result: { requiresOpenaiAuth: false } }) + "\n");
        } else if (msg.method === "thread/list") {
          serverToClient.write(
            JSON.stringify({
              id: msg.id,
              result: {
                data: [
                  { id: "thr-a", cwd: "/repo", name: "Fix auth", updatedAt: 1700000000 },
                  { id: "thr-b", cwd: "/other", preview: "Other repo", updatedAt: 1700000001 },
                ],
                nextCursor: "cur-2",
              },
            }) + "\n",
          );
        } else if (msg.method === "thread/resume") {
          serverToClient.write(
            JSON.stringify({
              id: msg.id,
              result: {
                model: "gpt-5.4",
                thread: {
                  id: "thr-a",
                  name: "Fix auth",
                  turns: [
                    {
                      items: [
                        { type: "userMessage", content: [{ type: "text", text: "Please fix auth" }] },
                        { type: "reasoning", summary: ["Checking auth module"] },
                        { type: "agentMessage", text: "Fixed auth." },
                      ],
                    },
                  ],
                },
              },
            }) + "\n",
          );
          serverToClient.write(
            JSON.stringify({
              method: "turn/plan/updated",
              params: {
                threadId: "thr-a",
                plan: [
                  { step: "Inspect auth.ts", status: "completed" },
                  { step: "Patch token check", status: "in_progress" },
                ],
              },
            }) + "\n",
          );
          serverToClient.write(
            JSON.stringify({
              method: "thread/name/updated",
              params: { threadId: "thr-a", threadName: "Auth token fix" },
            }) + "\n",
          );
        }
      }
    });

    await client.initialize();
    const listed = await client.listSessions({ cwd: "/repo" });
    assert.equal(listed.sessions.length, 1);
    assert.equal(listed.sessions[0]?.sessionId, "thr-a");
    assert.equal(listed.sessions[0]?.title, "Fix auth");
    assert.equal(listed.nextCursor, "cur-2");

    await client.loadSession("thr-a", "/repo", [], { replayHistory: true });
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(updates.some((u) => u.kind === "user_message_chunk" && u.text === "Please fix auth"), true);
    assert.equal(updates.some((u) => u.kind === "thought_chunk" && u.text === "Checking auth module"), true);
    assert.equal(updates.some((u) => u.kind === "message_chunk" && u.text === "Fixed auth."), true);
    assert.equal(updates.some((u) => u.kind === "plan" && u.entries.length === 2), true);
    assert.equal(updates.some((u) => u.kind === "session_info_update" && u.title === "Auth token fix"), true);
    await client.close();
  });

  it("enables experimentalApi on initialize and toggles Codex collaborationMode for Plan and Auto", async () => {
    const c2s = new PassThrough();
    const s2c = new PassThrough();
    const client = new CodexAppServerClient({ input: s2c, output: c2s });

    let initCaps: Record<string, unknown> | undefined;
    const seenTurns: Array<Record<string, unknown>> = [];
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
          const p = msg.params as { capabilities?: Record<string, unknown> };
          initCaps = p.capabilities;
          send({ id: msg.id, result: { userAgent: "codex/0.178.0" } });
        } else if (msg.method === "model/list") {
          send({
            id: msg.id,
            result: {
              data: [{ id: "gpt-5.4", displayName: "GPT-5.4", isDefault: true }],
            },
          });
        } else if (msg.method === "account/read") {
          send({ id: msg.id, result: { account: { type: "chatgpt" }, requiresOpenaiAuth: true } });
        } else if (msg.method === "thread/start") {
          send({ id: msg.id, result: { thread: { id: "thr-plan" }, model: "gpt-5.4" } });
        } else if (msg.method === "turn/start") {
          const p = msg.params as Record<string, unknown>;
          seenTurns.push(p);
          const turnId = `turn-${seenTurns.length}`;
          send({ id: msg.id, result: { turn: { id: turnId } } });
          send({
            method: "turn/completed",
            params: { threadId: "thr-plan", turn: { id: turnId, status: "completed" } },
          });
        }
        nl = buf.indexOf("\n");
      }
    });

    await client.initialize();
    assert.equal(initCaps?.experimentalApi, true);

    const sess = await client.newSession({ cwd: "/repo" });
    await client.prompt({
      sessionId: sess.sessionId,
      mode: "plan",
      reasoningEffort: "high",
      prompt: [{ type: "text", text: "Design the plan" }],
    });
    await client.prompt({
      sessionId: sess.sessionId,
      mode: "agent",
      reasoningEffort: "medium",
      prompt: [{ type: "text", text: "Execute it" }],
    });

    assert.deepEqual(seenTurns[0]?.collaborationMode, {
      mode: "plan",
      settings: {
        model: "gpt-5.4",
        reasoning_effort: "high",
        developer_instructions: null,
      },
    });
    assert.deepEqual(seenTurns[1]?.collaborationMode, {
      mode: "default",
      settings: {
        model: "gpt-5.4",
        reasoning_effort: "medium",
        developer_instructions: null,
      },
    });
    await client.close();
  });

  it("handles Codex item/tool/requestUserInput, turn/steer with expectedTurnId, and thread/fork", async () => {
    const c2s = new PassThrough();
    const s2c = new PassThrough();
    const client = new CodexAppServerClient({ input: s2c, output: c2s });

    let steerParams: Record<string, unknown> | null = null;
    let forkParams: Record<string, unknown> | null = null;
    let askResponse: Record<string, unknown> | null = null;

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
          send({ id: msg.id, result: { userAgent: "codex/0.178.0" } });
        } else if (msg.method === "model/list") {
          send({ id: msg.id, result: { data: [{ id: "gpt-5.4", displayName: "GPT-5.4", isDefault: true }] } });
        } else if (msg.method === "account/read") {
          send({ id: msg.id, result: { account: { type: "chatgpt" }, requiresOpenaiAuth: true } });
        } else if (msg.method === "thread/start") {
          send({ id: msg.id, result: { thread: { id: "thr-steer" }, model: "gpt-5.4" } });
        } else if (msg.method === "thread/fork") {
          forkParams = msg.params as Record<string, unknown>;
          send({ id: msg.id, result: { thread: { id: "thr-forked" } } });
        } else if (msg.method === "turn/start") {
          send({ id: msg.id, result: { turn: { id: "turn-99" } } });
          // Ask user mid-turn, wait for steer, then complete
          send({
            id: "codex-ask-1",
            method: "item/tool/requestUserInput",
            params: {
              threadId: "thr-steer",
              turnId: "turn-99",
              questions: [
                {
                  id: "q1",
                  question: "Keep strict lint?",
                  options: [{ label: "Yes" }, { label: "No" }],
                },
              ],
            },
          });
        } else if (msg.method === "turn/steer") {
          steerParams = msg.params as Record<string, unknown>;
          send({ id: msg.id, result: { turnId: "turn-99" } });
          send({
            method: "turn/completed",
            params: { threadId: "thr-steer", turn: { id: "turn-99", status: "completed" } },
          });
        } else if (msg.id === "codex-ask-1") {
          askResponse = msg.result as Record<string, unknown>;
        }
        nl = buf.indexOf("\n");
      }
    });

    await client.initialize();
    const { sessionId } = await client.newSession({ cwd: "/repo" });
    assert.equal(sessionId, "thr-steer");

    client.setUserInputHandler(async (req) => {
      assert.equal(req.question, "Keep strict lint?");
      return { answered: true, selectedOptions: ["Yes"] };
    }, "thr-steer");

    const turnPromise = client.prompt({
      sessionId: "thr-steer",
      prompt: [{ type: "text", text: "refactor" }],
    });
    await new Promise((r) => setTimeout(r, 25));
    const steered = await client.steer("thr-steer", [{ type: "text", text: "also update docs" }]);
    assert.equal(steered, true);
    const turnResult = await turnPromise;
    assert.equal(turnResult.stopReason, "end_turn");

    assert.deepEqual(askResponse, { answers: { q1: { answers: ["Yes"] } } });
    assert.equal(steerParams?.["threadId"], "thr-steer");
    assert.equal(steerParams?.["expectedTurnId"], "turn-99");

    const forked = await client.forkSession("thr-steer", "/repo");
    assert.equal(forked.sessionId, "thr-forked");
    assert.equal(forkParams?.["threadId"], "thr-steer");
    await client.close();
  });
});

describe("projectDiscovery", () => {
  it("discovers existing projects from Cursor storage.json and Codex config.toml + sessions", () => {
    const tmp = mkdtempSync(join(tmpdir(), "jb-acp-disc-"));
    try {
      const repoA = join(tmp, "repo-a");
      const repoB = join(tmp, "repo-b");
      const missingRepo = join(tmp, "deleted-repo");
      mkdirSync(repoA, { recursive: true });
      mkdirSync(repoB, { recursive: true });

      // Cursor fixture
      const appData = join(tmp, "AppData");
      const cursorGlobal = join(appData, "Cursor", "User", "globalStorage");
      mkdirSync(cursorGlobal, { recursive: true });
      const uriA = `file:///${repoA.replace(/\\/g, "/")}`;
      const uriMissing = `file:///${missingRepo.replace(/\\/g, "/")}`;
      writeFileSync(
        join(cursorGlobal, "storage.json"),
        JSON.stringify({
          profileAssociations: { workspaces: { [uriA]: "__default__", [uriMissing]: "__default__" } },
        }),
        "utf8",
      );

      const cursorRaw = discoverCursorPaths({
        platform: process.platform,
        homeDir: tmp,
        appDataDir: appData,
      });
      assert.ok(cursorRaw.length >= 1);

      const cursorProjects = discoverCliAgentProjects("cursor", {
        deps: { platform: process.platform, homeDir: tmp, appDataDir: appData },
      });
      assert.equal(cursorProjects.length, 1);
      assert.equal(cursorProjects[0]?.name, "repo-a");

      // Codex fixture
      const codexDir = join(tmp, ".codex");
      const codexSessDir = join(codexDir, "sessions", "2026", "12");
      mkdirSync(codexSessDir, { recursive: true });
      writeFileSync(
        join(codexDir, "config.toml"),
        `[projects.'${repoA}']\ntrust_level = "trusted"\n`,
        "utf8",
      );
      writeFileSync(
        join(codexSessDir, "rollout-1.jsonl"),
        `${JSON.stringify({ type: "session_meta", payload: { cwd: repoB } })}\n`,
        "utf8",
      );

      const codexRaw = discoverCodexPaths({ homeDir: tmp });
      assert.equal(codexRaw.length, 2);

      const codexProjects = discoverCliAgentProjects("codex", {
        larryWorkspaces: [{ id: "w1", name: "Repo A Custom", path: repoA }],
        deps: { platform: process.platform, homeDir: tmp },
      });
      // repoA deduplicated, repoB included
      assert.equal(codexProjects.length, 2);

      // Antigravity conversation_summaries.db fixture
      const agyDir = join(tmp, ".gemini", "antigravity");
      mkdirSync(agyDir, { recursive: true });
      const agyDbPath = join(agyDir, "conversation_summaries.db");
      const agyDb = new DatabaseSync(agyDbPath);
      agyDb.exec(`
        CREATE TABLE conversation_summaries (
          conversation_id TEXT PRIMARY KEY,
          last_modified_time DATETIME NOT NULL,
          workspace_uris TEXT NOT NULL
        );
      `);
      const uriB = `file:///${repoB.replace(/\\/g, "/")}`;
      agyDb
        .prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?)")
        .run("c1", "2026-12-16 04:00:00+00:00", JSON.stringify([uriA]));
      agyDb
        .prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?)")
        .run("c2", "2026-12-17 08:00:00+00:00", JSON.stringify([uriB]));
      agyDb.close();

      const agyRaw = discoverAntigravityPaths({
        platform: process.platform,
        homeDir: tmp,
        appDataDir: appData,
      });
      assert.equal(agyRaw.length, 2);
      const agyProjects = discoverCliAgentProjects("antigravity", {
        deps: { platform: process.platform, homeDir: tmp, appDataDir: appData },
      });
      assert.equal(agyProjects.length, 2);
      // Most recently modified project comes first
      assert.equal(agyProjects[0]?.name, "repo-b");
      assert.equal(agyProjects[1]?.name, "repo-a");
    } finally {
      try {
        rmSync(tmp, { recursive: true, force: true });
      } catch {
        // Ignore transient Windows SQLite lock on temp dir.
      }
    }
  });
});
