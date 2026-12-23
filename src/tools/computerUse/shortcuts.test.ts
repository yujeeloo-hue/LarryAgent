import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createDefaultActionRegistry } from "../../agent/fsm/actions/createDefaultActionRegistry.js";
import {
  createReactGraphConfig,
  createReactV2GraphConfig,
} from "../../agent/fsm/configs/sampleGraphs.js";
import { FSMGraph } from "../../agent/fsm/FSMGraph.js";
import {
  makeFakeHost,
  makeScope,
  makeSession,
  makeTurnInput,
} from "../../agent/fsm/__testing__/graphScenariosFixtures.js";
import {
  clearComputerShortcutsAndTraces,
  countComputerShortcutTraces,
  deleteComputerShortcut,
  getComputerShortcutByFingerprint,
  insertComputerShortcutTrace,
  listComputerShortcuts,
  recordComputerShortcutRunOutcome,
  upsertComputerShortcut,
} from "../../session/db/computerUseShortcutRepository.js";
import { openSessionDb, sessionDbPath } from "../../session/db/openDb.js";
import { SESSION_DB_SCHEMA_VERSION } from "../../session/db/schema.js";
import type { Message } from "../../session/types.js";
import { configureToolStats, resetToolStats } from "../../toolStats/recorder.js";
import type { ToolExecuteContext } from "../types.js";
import { ComputerUseService } from "./service.js";
import {
  collectAndMaybeCompileShortcut,
  SHORTCUT_AUTO_MIN_TRACES,
  validateCompiledShortcut,
} from "./shortcutCompiler.js";
import {
  hasCompoundIntent,
  matchComputerShortcut,
  matchTriggerTemplate,
} from "./shortcutMatcher.js";
import { interpolateTemplate, runComputerShortcut } from "./shortcutRunner.js";
import {
  clearAllComputerShortcuts,
  getComputerUseAccelerationStatus,
  listStoredComputerShortcuts,
  setComputerShortcutsEnabled,
} from "./shortcutStore.js";
import { extractComputerShortcutTrace } from "./shortcutTrace.js";
import type { ComputerShortcutRecord } from "./shortcutTypes.js";
import { WindowAvoidance } from "./windowAvoidance.js";
import type { ComputerUseBackend } from "./worker.js";

function makeTurnMessages(prompt: string, song: string): Message[] {
  return [
    {
      id: "u1",
      role: "user",
      createdAt: 1,
      parts: [{ type: "text", text: prompt }],
    },
    {
      id: "a1",
      role: "assistant",
      createdAt: 2,
      parts: [
        {
          type: "tool_call",
          id: "c1",
          name: "computer_ui",
          status: "done",
          arguments: { action: "find", app: "NeteaseMusic", name: "搜索", role: "AXTextField" },
          argumentsRaw: "{}",
        },
        {
          type: "tool_call",
          id: "c2",
          name: "computer_mouse",
          status: "done",
          arguments: { action: "click", x: 250, y: 60 },
          argumentsRaw: "{}",
        },
        {
          type: "tool_call",
          id: "c3",
          name: "computer_keyboard",
          status: "done",
          arguments: { action: "type", text: song },
          argumentsRaw: "{}",
        },
        {
          type: "tool_call",
          id: "c4",
          name: "computer_keyboard",
          status: "done",
          arguments: { action: "press", key: "enter" },
          argumentsRaw: "{}",
        },
      ],
    },
    {
      id: "t1",
      role: "tool",
      toolCallId: "c1",
      createdAt: 3,
      parts: [
        {
          type: "tool_result",
          toolCallId: "c1",
          returnCode: 0,
          content: [
            {
              type: "text",
              text: JSON.stringify({
                app: { pid: 42, name: "NeteaseMusic", bundle_id: "com.netease.163music" },
                count: 1,
                matches: [
                  {
                    role: "AXTextField",
                    name: "搜索",
                    center: { x: 250, y: 60 },
                    frame: { x: 200, y: 40, width: 100, height: 40 },
                  },
                ],
              }),
            },
          ],
        },
      ],
    },
    {
      id: "t2",
      role: "tool",
      toolCallId: "c2",
      createdAt: 4,
      parts: [
        {
          type: "tool_result",
          toolCallId: "c2",
          returnCode: 0,
          content: [{ type: "text", text: '{"ok":true}' }],
        },
      ],
    },
    {
      id: "t3",
      role: "tool",
      toolCallId: "c3",
      createdAt: 5,
      parts: [
        {
          type: "tool_result",
          toolCallId: "c3",
          returnCode: 0,
          content: [{ type: "text", text: '{"ok":true}' }],
        },
      ],
    },
    {
      id: "t4",
      role: "tool",
      toolCallId: "c4",
      createdAt: 6,
      parts: [
        {
          type: "tool_result",
          toolCallId: "c4",
          returnCode: 0,
          content: [{ type: "text", text: '{"ok":true}' }],
        },
      ],
    },
  ];
}

function makeSampleShortcut(overrides: Partial<ComputerShortcutRecord> = {}): ComputerShortcutRecord {
  const now = Date.now();
  return {
    id: "sc-play-music",
    fingerprint: "fp-play-music",
    title: "网易云播放歌曲",
    platform: "macos",
    triggers: ["在网易云音乐播放{song}", "用网易云听{song}"],
    keywords: ["网易云", "播放"],
    params: {
      song: { type: "string", required: true, description: "歌曲名" },
    },
    steps: [
      { op: "ensure_app", app: "NeteaseMusic" },
      { op: "click", app: "NeteaseMusic", target: { name: "搜索", role: "AXTextField" } },
      { op: "type", text: "{{song}}", submit: true },
    ],
    verify: { until: "appears", app: "NeteaseMusic", target: { name: "播放" }, timeout_s: 2 },
    risk: "safe",
    status: "active",
    runs: 0,
    successes: 0,
    consecutiveFailures: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("Computer Use auto-shortcuts", () => {
  let tmpDir: string;
  let db: ReturnType<typeof openSessionDb>;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "cu-shortcuts-"));
    db = openSessionDb(sessionDbPath(tmpDir));
    configureToolStats({ db, enabled: true });
    setComputerShortcutsEnabled(true);
  });

  afterEach(() => {
    resetToolStats();
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("migrates SQLite to v31 and supports shortcut CRUD, stale auto-demotion, and clear all", () => {
    assert.ok(SESSION_DB_SCHEMA_VERSION >= 31);
    const shortcut = makeSampleShortcut();
    upsertComputerShortcut(db, shortcut);
    insertComputerShortcutTrace(db, {
      id: "tr-1",
      sessionId: "sess-1",
      platform: "macos",
      fingerprint: shortcut.fingerprint,
      userPrompt: "在网易云音乐播放晴天",
      apps: ["NeteaseMusic"],
      steps: shortcut.steps,
      createdAt: Date.now(),
    });

    assert.equal(listComputerShortcuts(db, { platform: "macos", status: "active" }).length, 1);
    assert.equal(countComputerShortcutTraces(db), 1);

    // 1st failure keeps active; 2nd consecutive failure auto-demotes to stale.
    const f1 = recordComputerShortcutRunOutcome(db, shortcut.id, false);
    assert.equal(f1?.status, "active");
    assert.equal(f1?.consecutiveFailures, 1);

    const f2 = recordComputerShortcutRunOutcome(db, shortcut.id, false);
    assert.equal(f2?.status, "stale");
    assert.equal(f2?.consecutiveFailures, 2);

    // A later success resets consecutiveFailures.
    const ok = recordComputerShortcutRunOutcome(db, shortcut.id, true);
    assert.equal(ok?.consecutiveFailures, 0);
    assert.equal(getComputerShortcutByFingerprint(db, "macos", shortcut.fingerprint)?.runs, 3);
    assert.equal(getComputerShortcutByFingerprint(db, "macos", shortcut.fingerprint)?.successes, 1);

    // Single delete + clear all.
    assert.equal(deleteComputerShortcut(db, shortcut.id), true);
    assert.equal(getComputerShortcutByFingerprint(db, "macos", shortcut.fingerprint), null);

    upsertComputerShortcut(db, shortcut);
    const cleared = clearComputerShortcutsAndTraces(db);
    assert.equal(cleared.clearedShortcuts, 1);
    assert.equal(cleared.clearedTraces, 1);
    assert.equal(countComputerShortcutTraces(db), 0);
  });

  it("extracts coordinate-free semantic traces with identical fingerprints across different parameters", () => {
    const t1 = extractComputerShortcutTrace(makeTurnMessages("在网易云音乐播放晴天", "晴天"), "macos");
    const t2 = extractComputerShortcutTrace(makeTurnMessages("在网易云音乐播放稻香", "稻香"), "macos");
    assert.ok(t1);
    assert.ok(t2);
    assert.equal(t1.fingerprint, t2.fingerprint);
    assert.deepEqual(
      t1.steps.map((s) => s.op),
      ["ensure_app", "click", "type"],
    );
    const clickStep = t1.steps[1]!;
    assert.equal(clickStep.op, "click");
    assert.equal(clickStep.target?.name, "搜索");
    const typeStep = t1.steps[2]!;
    assert.equal(typeStep.op, "type");
    assert.equal(typeStep.submit, true);

    // Rejects unanchored raw coordinate clicks.
    const rawOnly: Message[] = [
      { id: "u", role: "user", createdAt: 1, parts: [{ type: "text", text: "点一下左上角" }] },
      {
        id: "a",
        role: "assistant",
        createdAt: 2,
        parts: [
          {
            type: "tool_call",
            id: "c1",
            name: "computer_mouse",
            status: "done",
            arguments: { action: "click", x: 100, y: 120 },
            argumentsRaw: "{}",
          },
        ],
      },
      {
        id: "t",
        role: "tool",
        toolCallId: "c1",
        createdAt: 3,
        parts: [{ type: "tool_result", toolCallId: "c1", returnCode: 0, content: [{ type: "text", text: "ok" }] }],
      },
    ];
    assert.equal(extractComputerShortcutTrace(rawOnly, "macos"), null);

    // Rejects traces containing computer_handoff.
    const withHandoff = makeTurnMessages("在网易云音乐播放晴天", "晴天");
    const assistant = withHandoff[1]!;
    assistant.parts.push({
      type: "tool_call",
      id: "ch",
      name: "computer_handoff",
      status: "done",
      arguments: { kind: "login" },
      argumentsRaw: "{}",
    });
    assert.equal(extractComputerShortcutTrace(withHandoff, "macos"), null);
  });

  it("validates compiled shortcuts strictly and forces consequential risk on dangerous verbs", () => {
    // Rejects undeclared placeholders.
    const undeclared = validateCompiledShortcut({
      title: "播放歌曲",
      triggers: ["播放{song}"],
      params: { song: { type: "string", required: true } },
      steps: [{ op: "type", text: "{{unknown_param}}" }],
      risk: "safe",
    });
    assert.equal(undeclared, null);

    // Rejects raw coordinates.
    const rawCoord = validateCompiledShortcut({
      title: "点击按钮",
      triggers: ["点按钮"],
      params: {},
      steps: [{ op: "click", x: 100, y: 200 }],
      risk: "safe",
    });
    assert.equal(rawCoord, null);

    // Forces consequential risk when dangerous verbs appear even if LLM said safe.
    const dangerous = validateCompiledShortcut({
      title: "清空回收站并删除文件",
      triggers: ["删除桌面文件{name}"],
      params: { name: { type: "string", required: true } },
      steps: [
        { op: "ensure_app", app: "Finder" },
        { op: "click", app: "Finder", text: "{{name}}" },
      ],
      risk: "safe",
    });
    assert.ok(dangerous);
    assert.equal(dangerous.risk, "consequential");
  });

  it("matches Tier-1 templates, rejects compound intents & consequential/stale shortcuts", async () => {
    const safeShortcut = makeSampleShortcut();
    const dangerShortcut = makeSampleShortcut({
      id: "sc-danger",
      title: "删除文件",
      triggers: ["删除{name}"],
      params: { name: { type: "string", required: true } },
      risk: "consequential",
    });
    const staleShortcut = makeSampleShortcut({
      id: "sc-stale",
      triggers: ["打开旧页面"],
      params: {},
      status: "stale",
    });

    assert.equal(hasCompoundIntent("在网易云音乐播放晴天然后再发消息给张三"), true);
    assert.equal(hasCompoundIntent("在网易云音乐播放晴天"), false);

    const extracted = matchTriggerTemplate("在网易云音乐播放晴天", "在网易云音乐播放{song}", safeShortcut);
    assert.deepEqual(extracted, { song: "晴天" });

    const hit = await matchComputerShortcut({
      prompt: "在网易云音乐播放晴天",
      platform: "macos",
      shortcuts: [safeShortcut, dangerShortcut, staleShortcut],
    });
    assert.equal(hit.matched, true);
    if (hit.matched) {
      assert.equal(hit.shortcut.id, safeShortcut.id);
      assert.deepEqual(hit.params, { song: "晴天" });
      assert.equal(hit.matchedBy, "template");
    }

    // Compound prompt blocked.
    const compound = await matchComputerShortcut({
      prompt: "在网易云音乐播放晴天然后再发消息给张三",
      platform: "macos",
      shortcuts: [safeShortcut],
    });
    assert.equal(compound.matched, false);

    // Consequential and stale shortcuts blocked from 0-round execution.
    const blockedDanger = await matchComputerShortcut({
      prompt: "删除报告",
      platform: "macos",
      shortcuts: [dangerShortcut],
    });
    assert.equal(blockedDanger.matched, false);

    const blockedStale = await matchComputerShortcut({
      prompt: "打开旧页面",
      platform: "macos",
      shortcuts: [staleShortcut],
    });
    assert.equal(blockedStale.matched, false);
  });

  it("executes 0-round shortcuts directly and auto-demotes + returns checkpoint screenshot on failure", async () => {
    const shortcut = makeSampleShortcut();
    upsertComputerShortcut(db, shortcut);

    const actionsLog: string[] = [];
    let failClick = false;
    const backend: ComputerUseBackend = {
      platform: "macos",
      async request<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
        actionsLog.push(cmd);
        if (cmd === "screens") {
          return {
            screens: [{ x: 0, y: 0, width: 1440, height: 900, scale: 2, primary: true }],
          } as T;
        }
        if (cmd === "system.info") {
          return {
            frontmost_pid: 42,
            screens: [{ x: 0, y: 0, width: 1440, height: 900, scale: 2, primary: true }],
          } as T;
        }
        if (cmd === "mouse.position") {
          return { x: 100, y: 100 } as T;
        }
        if (cmd === "ui.find_app") {
          return { app: { pid: 42, name: "NeteaseMusic", bundle_id: "com.netease.163music" } } as T;
        }
        if (cmd === "ui.windows") {
          return {
            windows: [
              {
                id: "w1",
                title: "网易云音乐",
                x: 0,
                y: 0,
                width: 1000,
                height: 700,
                active: true,
              },
            ],
          } as T;
        }
        if (cmd === "ui.find") {
          if (failClick && args.name === "搜索") {
            return { matches: [], visited: 5, truncated: false } as T;
          }
          return {
            matches: [
              {
                role: "AXTextField",
                name: String(args.name ?? "搜索"),
                center: { x: 250, y: 60 },
                frame: { x: 200, y: 40, width: 100, height: 40 },
              },
            ],
            visited: 5,
            truncated: false,
          } as T;
        }
        if (cmd === "input.click_at" || cmd === "input.sequence" || cmd === "input.hover") {
          return { delivered: true, events: 1, duration_ms: 1 } as T;
        }
        if (cmd === "ui.batch_state") {
          return {
            pid: 42,
            window: { id: "w1", title: "网易云音乐", frame: { x: 0, y: 0, width: 1000, height: 700 } },
            modal: false,
            focused: { role: "AXTextField", name: "搜索", protected: false },
          } as T;
        }
        if (cmd === "screen.capture") {
          const p = String(args.path);
          writeFileSync(p, Buffer.from("fake-png"));
          return { path: p, width: 1000, height: 700, rect: { x: 0, y: 0, width: 1000, height: 700 } } as T;
        }
        return { ok: true } as T;
      },
    };
    const windows = new WindowAvoidance({ settleMs: 0, idleRestoreMs: 60_000 });
    const service = new ComputerUseService(backend, windows);
    const ctx: ToolExecuteContext = {
      workspacePath: tmpDir,
      sessionId: "sess-run",
      fullPermissionsEnabled: true,
    };

    assert.equal(interpolateTemplate("play {{song}}", { song: "晴天" }), "play 晴天");

    // 1. Happy path: completes all steps + verify.
    const okRes = await runComputerShortcut({
      shortcut,
      params: { song: "晴天" },
      service,
      context: ctx,
      detectTakeover: async () => null,
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.completedSteps.length, 3);
    assert.ok(actionsLog.includes("input.click_at"));
    assert.ok(actionsLog.includes("input.sequence"));
    assert.equal(getComputerShortcutByFingerprint(db, "macos", shortcut.fingerprint)?.successes, 1);

    // 2. Failure path: two consecutive failures auto-demote to stale and return checkpoint observation.
    failClick = true;
    const fail1 = await runComputerShortcut({
      shortcut,
      params: { song: "七里香" },
      service,
      context: ctx,
      detectTakeover: async () => null,
    });
    assert.equal(fail1.ok, false);
    if (!fail1.ok) {
      assert.equal(fail1.completedSteps.length, 1);
      assert.ok(!fail1.staleDemoted);
      assert.ok(fail1.observation.screenshot);
    }

    const fail2 = await runComputerShortcut({
      shortcut,
      params: { song: "七里香" },
      service,
      context: ctx,
      detectTakeover: async () => null,
    });
    assert.equal(fail2.ok, false);
    if (!fail2.ok) {
      assert.equal(fail2.staleDemoted, true);
    }
    assert.equal(getComputerShortcutByFingerprint(db, "macos", shortcut.fingerprint)?.status, "stale");
  });

  it("silently collects trace #1 (0 LLM calls) and auto-compiles on trace #2 in background", async () => {
    assert.equal(SHORTCUT_AUTO_MIN_TRACES, 2);
    let llmRequests = 0;
    const server: Server = createServer((_req, res) => {
      llmRequests += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content: JSON.stringify({
                  title: "网易云播放歌曲",
                  triggers: ["在网易云音乐播放{song}"],
                  keywords: ["网易云", "播放"],
                  params: { song: { type: "string", required: true, description: "歌曲名" } },
                  steps: [
                    { op: "ensure_app", app: "NeteaseMusic" },
                    { op: "click", app: "NeteaseMusic", target: { name: "搜索", role: "AXTextField" } },
                    { op: "type", text: "{{song}}", submit: true },
                  ],
                  risk: "safe",
                }),
              },
            },
          ],
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const client = {
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: "test-key",
      model: "mock-compiler",
    };

    try {
      // 1st run: silent trace recording, zero LLM compilation calls.
      const r1 = collectAndMaybeCompileShortcut({
        turnMessages: makeTurnMessages("在网易云音乐播放晴天", "晴天"),
        sessionId: "sess-1",
        platform: "macos",
        client,
      });
      assert.equal(r1.recorded, true);
      assert.equal(r1.compileTriggered, false);
      assert.equal(llmRequests, 0);

      // 2nd run with same structural skeleton: auto-compiles in background!
      const r2 = collectAndMaybeCompileShortcut({
        turnMessages: makeTurnMessages("在网易云音乐播放稻香", "稻香"),
        sessionId: "sess-2",
        platform: "macos",
        client,
      });
      assert.equal(r2.recorded, true);
      assert.equal(r2.compileTriggered, true);
      assert.ok(r2.compilePromise);

      const compiled = await r2.compilePromise;
      assert.ok(compiled);
      assert.equal(llmRequests, 1);
      assert.equal(compiled.title, "网易云播放歌曲");
      assert.equal(compiled.status, "active");
      assert.equal(compiled.risk, "safe");

      const status = getComputerUseAccelerationStatus();
      assert.equal(status.shortcuts.activeCount, 1);
      assert.equal(status.shortcuts.traceCount, 2);
      assert.equal(listStoredComputerShortcuts({ platform: "macos", status: "active" }).length, 1);

      clearAllComputerShortcuts();
      assert.equal(getComputerUseAccelerationStatus().shortcuts.activeCount, 0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("FSM short-circuits on 0-round shortcut success and routes directly to agent on fallback", async () => {
    const registries = createDefaultActionRegistry();

    // Case A: React V1 0-round completion halts cleanly with modelIterations = 0 and never calls the model.
    {
      const session = makeSession({ id: "sc-v1-hit" });
      let modelCalled = false;
      const { host } = makeFakeHost({
        session,
        rounds: [{ text: "should not be reached" }],
      });
      const origStream = host.streamModelRound.bind(host);
      host.streamModelRound = async (...args) => {
        modelCalled = true;
        return origStream(...args);
      };
      host.runComputerShortcutFastPath = async () => ({
        kind: "completed",
        shortcutId: "sc-1",
        title: "网易云播放歌曲",
      });

      const res = await FSMGraph.run(
        createReactGraphConfig(),
        { turnScope: makeScope(session, "agent") },
        { registries, host, turnInput: makeTurnInput(session, { userText: "在网易云音乐播放晴天" }) },
      );

      assert.equal(modelCalled, false);
      assert.equal(res.reason, "halt");
      assert.equal(res.turnContext["shortcut.ok"], true);
      assert.equal(res.turnContext.modelIterations, 0);
      assert.deepEqual(res.nodesVisited, ["start"]);
    }

    // Case B: React V2 mid-way shortcut fallback skips triage and goes straight to agent; skips trace collection.
    {
      const session = makeSession({ id: "sc-v2-fallback" });
      let collectSkipped: boolean | undefined;
      const { host } = makeFakeHost({
        session,
        rounds: [{ text: "Agent finished the remaining steps." }],
      });
      host.runComputerShortcutFastPath = async () => ({
        kind: "fallback",
        shortcutId: "sc-1",
        title: "网易云播放歌曲",
      });
      host.collectComputerShortcut = (opts) => {
        collectSkipped = opts?.skipped;
      };

      const res = await FSMGraph.run(
        createReactV2GraphConfig(),
        { turnScope: makeScope(session, "agent") },
        { registries, host, turnInput: makeTurnInput(session, { userText: "在网易云音乐播放晴天" }) },
      );

      assert.equal(res.reason, "end_node");
      assert.deepEqual(res.nodesVisited, ["start", "agent", "skill_reflect_gate", "end"]);
      assert.equal(collectSkipped, true);
    }

    // Case C: Normal turn (shortcut miss) runs collector at end with skipped = false.
    {
      const session = makeSession({ id: "sc-v1-miss" });
      let collectCalled = false;
      let collectSkipped: boolean | undefined;
      const { host } = makeFakeHost({
        session,
        rounds: [{ text: "Normal completion." }],
      });
      host.runComputerShortcutFastPath = async () => ({ kind: "miss" });
      host.collectComputerShortcut = (opts) => {
        collectCalled = true;
        collectSkipped = opts?.skipped;
      };

      const res = await FSMGraph.run(
        createReactGraphConfig(),
        { turnScope: makeScope(session, "agent") },
        { registries, host, turnInput: makeTurnInput(session, { userText: "帮我查一下今天天气" }) },
      );

      assert.equal(res.reason, "end_node");
      assert.equal(collectCalled, true);
      assert.equal(collectSkipped, false);
    }
  });
});
