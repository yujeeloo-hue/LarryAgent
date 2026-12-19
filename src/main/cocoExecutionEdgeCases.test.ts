import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getCocoExecution } from "../coco/executionAccess.js";
import { CocoProjectLockManager } from "../coco/projectLock.js";
import { CocoRepository } from "../coco/repository.js";
import { CocoToolRuntime } from "../coco/toolRuntime.js";
import { defaultSettings } from "../coco/validation.js";
import type { CocoEngine } from "../coco/engine.js";
import type { CocoWork } from "../coco/types.js";
import { openSessionDb } from "../session/db/openDb.js";
import { teammateWorkspaceId } from "../workspace/types.js";
import { createCocoExecution } from "./cocoExecution.js";
import { createCocoModel } from "./cocoModel.js";
import { runCocoBackground } from "./cocoBackground.js";
import { createCocoWorkResults } from "./cocoWorkResults.js";
import { createCocoService } from "./cocoService.js";
import { createCocoRecover } from "./cocoRecovery.js";
import { createSessionStore, type SessionStore } from "./sessionRuntime.js";
import type { CocoServiceDeps } from "./cocoServiceDeps.js";
import { configureCredentialsRoot, configureLegacyKeyBridgeForTests } from "../llm/credentials.js";
import { configureUserMemoryRoot } from "../memory/store.js";
import { configurePromptDefaults } from "../settings/promptDefaults.js";
import { registerBuiltins } from "../tools/index.js";

test("P0-1 & P1-7 & P1-12: parked ask_user yields projectLocks and re-acquires on resume, early followup flushes after session claim, and ask rejection escalates", async () => {
  const root = mkdtempSync(join(tmpdir(), "coco-exec-edge-"));
  const projectPath = join(root, "proj");
  mkdirSync(projectPath);
  const db = openSessionDb(root);
  const repository = new CocoRepository(db);
  const settings = { ...defaultSettings(), enabled: true, providerId: "local" };
  const activeSessions = new Set<string>();
  const parkedSessions = new Set<string>();
  const enqueuedPrompts: string[] = [];

  const projectLocks = new CocoProjectLockManager({
    isSessionRunning: id => activeSessions.has(id) && !parkedSessions.has(id),
  });

  let lockWhileParked: unknown = "unset";
  let lockAfterResume: string | undefined;
  let askResult: { selected: string } | null = null as { selected: string } | null;
  let releaseStartTurn!: () => void;
  const startTurnGate = new Promise<void>(resolve => { releaseStartTurn = resolve; });

  const store = {
    database: db,
    listWorkspaces: () => [{ id: "ws-1", name: "Proj", path: projectPath }],
    listSessions: () => [],
    isTurnActive: (id: string) => activeSessions.has(id),
    isCocoTurnActive: (id: string) => activeSessions.has(id),
    hasCocoPrompts: () => false,
    onTurnActivity: () => () => {},
    pauseTurn: () => ({ ok: false }),
    cancelTurn: () => ({ ok: true }),
    clearCocoPrompts: () => {},
    getTurnLifecycle: () => undefined,
    getSessionTail: () => ({ session: { id: "s-exec-1", status: "idle", progressText: "", messages: [] } }),
    superviseCocoSession: () => () => {},
    enqueueCocoPrompt: (req: { userText: string }) => {
      enqueuedPrompts.push(req.userText);
      return { queued: { id: "q-1" }, items: [] };
    },
    startTurn: async (req: { cocoExecutionId?: string }) => {
      await startTurnGate;
      const access = getCocoExecution(req.cocoExecutionId);
      assert.ok(access);
      activeSessions.add("s-exec-1");
      access.onSessionClaim?.("s-exec-1");
      assert.equal(projectLocks.get("ws-1")?.ownerSessionId, "s-exec-1");

      askResult = await access.ask!({
        question: "Proceed with option A?",
        options: ["A", "B"],
        allowCustom: false,
      });
      lockAfterResume = projectLocks.get("ws-1")?.ownerSessionId;
      activeSessions.delete("s-exec-1");
      return { sessionId: "s-exec-1" };
    },
  } as unknown as SessionStore;

  const engine = {
    budget: { cooling: () => false, on: () => () => {} },
    canContinueWork: () => true,
    ownsExecution: () => true,
    settings: () => settings,
    decisionParkedSessionIds: () => parkedSessions,
    ask: async () => {
      throw new Error("Decision model HTTP 500");
    },
    awaitWorkAnswer: async () => {
      parkedSessions.add("s-exec-1");
      lockWhileParked = projectLocks.get("ws-1");
      parkedSessions.delete("s-exec-1");
      return "A";
    },
  } as unknown as CocoEngine;

  const work: CocoWork = {
    id: "work-1",
    goalId: "goal-1",
    title: "Test task",
    objective: "Run task",
    workspaceId: "ws-1",
    status: "queued",
    priority: 50,
    dependsOn: [],
    steps: ["Run"],
    acceptance: [{ id: "c1", description: "Done", kind: "review" }],
    deliverables: [],
    scheduleIds: [],
    revision: 1,
    repairs: 0,
    fullPermissions: true,
    providerId: "",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    summary: "",
    timeline: [],
  };
  repository.put("work", work);

  const { execute, followup } = createCocoExecution({
    root,
    store,
    repository,
    tools: new CocoToolRuntime(),
    projectLocks,
    alive: () => true,
    engine: () => engine,
    context: () => ({ workspaces: [{ id: "ws-1", name: "Proj", path: projectPath }], sessions: [] }),
  } as unknown as CocoServiceDeps);

  try {
    const execPromise = execute(work, settings, new AbortController().signal, () => {}, () => {});
    await new Promise(resolve => setTimeout(resolve, 15));
    await followup(work, "steer", "Early steer before session claim");
    releaseStartTurn();
    await execPromise;

    assert.equal(lockWhileParked, undefined, "project lock must be released while parked on ask_user");
    assert.equal(lockAfterResume, "s-exec-1", "project lock must be re-acquired when user answers");
    assert.equal(askResult?.selected, "A", "failed decision model escalates to awaitWorkAnswer instead of throwing");
    assert.deepEqual(enqueuedPrompts, ["Early steer before session claim"]);
    assert.equal(projectLocks.get("ws-1"), undefined);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("P1-8: global/teammate work allows publishing reports from authorized projects and verifying files across authorized workspaces", async () => {
  const root = mkdtempSync(join(tmpdir(), "coco-global-verify-"));
  const authPath = join(root, "auth");
  const exclPath = join(root, "excl");
  const outsidePath = join(root, "outside");
  mkdirSync(authPath);
  mkdirSync(exclPath);
  mkdirSync(outsidePath);
  writeFileSync(join(authPath, "deliverable.md"), "# Auth Report\n\nVerified content.");
  writeFileSync(join(exclPath, "secret.md"), "# Secret\n\nDo not leak.");
  writeFileSync(join(outsidePath, "unmanaged.md"), "# Outside\n\nNot authorized.");

  const db = openSessionDb(root);
  const repository = new CocoRepository(db);
  const settings = { ...defaultSettings(), enabled: true, excludedWorkspaceIds: ["ws-excl"] };
  const tmWs = teammateWorkspaceId("tm-1");
  const now = Date.now();
  const work: CocoWork = {
    id: "work-global",
    goalId: "g-global",
    title: "Cross-project audit",
    objective: "Audit auth project",
    workspaceId: tmWs,
    status: "verifying",
    priority: 50,
    dependsOn: [],
    steps: ["Audit"],
    acceptance: [{ id: "c1", description: "Report published", kind: "review" }],
    deliverables: [],
    scheduleIds: [],
    revision: 1,
    repairs: 0,
    fullPermissions: true,
    providerId: "",
    createdAt: now,
    updatedAt: now,
    summary: "",
    timeline: [],
  };
  repository.put("work", work);
  repository.put("attempt", { id: "att-1", workId: work.id, revision: 1, startedAt: now, status: "running" });

  const store = {
    database: db,
    listWorkspaces: () => [
      { id: "ws-auth", name: "Auth", path: authPath },
      { id: "ws-excl", name: "Excluded", path: exclPath },
    ],
    getSession: () => undefined,
  } as unknown as SessionStore;

  const deps = {
    root,
    store,
    repository,
    alive: () => true,
    engine: () => ({ settings: () => settings, ownsExecution: () => true }),
    context: () => ({ workspaces: [{ id: "ws-auth", name: "Auth", path: authPath }], sessions: [] }),
  } as unknown as CocoServiceDeps;

  try {
    const results = createCocoWorkResults(deps);
    const tool = results.tool(work.id, () => "s-tm", () => true);
    const okRes = await tool.execute({ title: "Auth report", path: join(authPath, "deliverable.md") }, {} as never);
    assert.equal(okRes.returnCode, 0);
    await assert.rejects(tool.execute({ title: "Secret", path: join(exclPath, "secret.md") }, {} as never), /excluded/i);
    await assert.rejects(tool.execute({ title: "Outside", path: join(outsidePath, "unmanaged.md") }, {} as never), /authorized project/i);

    const modelRoot = mkdtempSync(join(tmpdir(), "coco-global-verify-store-"));
    configureCredentialsRoot(modelRoot);
    configureLegacyKeyBridgeForTests(null);
    configureUserMemoryRoot(modelRoot);
    configurePromptDefaults(join(process.cwd(), "resources/prompts"));
    registerBuiltins();

    let readResult = "";
    const realStore = createSessionStore(modelRoot, {
      startBackgroundServices: false,
      runAgentTurn: async input => {
        const readTool = input.additionalTools?.find(t => t.definition.name === "read_coco_context");
        const submitTool = input.additionalTools?.find(t => t.definition.name === "submit_coco_result");
        assert.ok(readTool && submitTool);
        const fileRes = await readTool.execute({ workspaceId: wsAuth.id, path: "deliverable.md" }, {} as never);
        readResult = fileRes.content.map(p => (p.type === "text" ? p.text : "")).join("");
        const ownRes = await readTool.execute({ workspaceId: tmWs, path: "." }, {} as never);
        assert.match(ownRes.content.map(p => (p.type === "text" ? p.text : "")).join(""), /entries/);
        await submitTool.execute({ result: { action: "complete", reason: "Verified deliverable" } }, {} as never);
        input.session.status = "idle";
        return { status: "idle", modelIterations: 1 };
      },
    });
    const wsAuth = await realStore.createWorkspace({ name: "Auth", path: authPath });
    const wsExcl = await realStore.createWorkspace({ name: "Excluded", path: exclPath });
    writeFileSync(join(modelRoot, "settings.json"), JSON.stringify({
      providers: [{ id: "local", name: "Local", baseUrl: "http://127.0.0.1:9/v1", modelId: "m" }],
      activeProviderId: "local",
    }));
    const modelRepo = new CocoRepository(realStore.database);
    const modelSettings = { ...defaultSettings(), enabled: true, providerId: "local", excludedWorkspaceIds: [wsExcl.id] };
    const model = createCocoModel({
      root: modelRoot,
      store: realStore,
      repository: modelRepo,
      alive: () => true,
      engine: () => ({ settings: () => modelSettings, ownsExecution: () => true }) as unknown as CocoEngine,
      context: () => ({ workspaces: [{ id: wsAuth.id, name: wsAuth.name, path: wsAuth.path }], sessions: [] }),
    } as unknown as CocoServiceDeps);

    try {
      const decision = await model("verify", { work: { ...work, workspaceId: tmWs } }, new AbortController().signal, () => {}, "local", "op-1");
      assert.deepEqual(decision, { action: "complete", reason: "Verified deliverable" });
      assert.match(readResult, /Verified content/);
    } finally {
      realStore.memorySync.stop();
      realStore.database.close();
      rmSync(modelRoot, { recursive: true, force: true });
    }
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("P2-18 & P2-19: runCocoBackground times out non-recover jobs and superviseDecide meters usage while releaseSession clears pendingHandovers", { timeout: 20000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "coco-bg-timeout-"));
  configureCredentialsRoot(root);
  configureLegacyKeyBridgeForTests(null);
  configureUserMemoryRoot(root);
  configurePromptDefaults(join(process.cwd(), "resources/prompts"));
  registerBuiltins();

  const server = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += String(part);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: JSON.stringify({ action: "answer", answer: "Yes", reason: "Safe" }) }, finish_reason: null }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 40, completion_tokens: 15, total_tokens: 55 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  writeFileSync(join(root, "settings.json"), JSON.stringify({
    providers: [{ id: "local", name: "Local", baseUrl: `http://127.0.0.1:${address.port}/v1`, modelId: "m" }],
    activeProviderId: "local",
    composerRunMode: "agent",
    userMemoryAutoExtract: false,
    projectMemoryAutoExtract: false,
    topicBoundaryEnabled: false,
  }));

  let askAnswered = false;
  const store = createSessionStore(root, {
    startBackgroundServices: false,
    runAgentTurn: async input => {
      if (input.session.source === "coco_internal") {
        await new Promise<void>(resolve => input.signal?.addEventListener("abort", () => resolve(), { once: true }));
        input.session.status = "cancelled";
        return { status: "cancelled", modelIterations: 0 };
      }
      if (input.session.source === "coco" && !askAnswered) {
        askAnswered = true;
        const ans = await input.gate.requestUserAsk({
          toolCallId: "q-1",
          question: "Continue?",
          options: ["Yes", "No"],
          allowCustom: false,
        });
        assert.equal(ans?.selected, "Yes");
      }
      input.session.status = "idle";
      return { status: "idle", modelIterations: 1 };
    },
  });
  const ws = await store.createWorkspace({ name: "App", path: root });
  const coco = createCocoService(root, store, undefined, undefined, { projectAwareness: false });
  coco.start();
  coco.engine.command({ type: "activation", action: "enable" });
  coco.engine.command({ type: "settings", settings: { ...coco.engine.settings(), providerId: "local" } });

  try {
    await assert.rejects(
      runCocoBackground({
        root,
        store,
        repository: coco.engine.repository,
        purpose: "verify",
        operationId: "timeout-op",
        workspaceId: ws.id,
        providerId: "local",
        signal: new AbortController().signal,
        timeoutMs: 40,
        valid: () => true,
        stream: async function* () {},
        input: { work: { id: "w" } },
        prompt: "Verify",
      }),
      /Background verify timed out/,
    );

    const started = await store.startTurn({ workspaceId: ws.id, providerId: "local", userText: "Hello", fullPermissions: false });
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(coco.handoverSession(started.sessionId).ok, true);
    coco.releaseSession(started.sessionId);
    assert.equal(coco.handoverPending(started.sessionId), false, "releaseSession clears pendingHandovers");

    assert.equal(store.setSessionSource(started.sessionId, "coco"), true);
    const beforeDaily = coco.engine.snapshot().budget.daily;
    await store.startTurn({ sessionId: started.sessionId, userText: "Ask supervised", fullPermissions: true });
    for (let i = 0; i < 200 && store.isTurnActive(started.sessionId); i++) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(askAnswered, true);
    assert.ok(coco.engine.snapshot().budget.daily > beforeDaily, "superviseDecide records token usage into CoCo budget");
  } finally {
    coco.stop();
    await coco.shutdown();
    store.memorySync.stop();
    store.database.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
});

test("Audit P0-2 & P0-3: teammate ask_user escalates to user on decision failure and adding an unrelated workspace does not abort running execution", async () => {
  const root = mkdtempSync(join(tmpdir(), "coco-p0-2-3-"));
  const projA = join(root, "proj-a");
  const projB = join(root, "proj-b");
  mkdirSync(projA);
  mkdirSync(projB);
  const db = openSessionDb(root);
  const repository = new CocoRepository(db);
  const settings = { ...defaultSettings(), enabled: true, providerId: "local" };
  const activeSessions = new Set<string>();
  const workspaces = [{ id: "ws-a", name: "Proj A", path: projA }];
  let escalatedPrompt: string | undefined;
  let askOutcome: { selected: string } | null | undefined;
  let toolAllowedAfterNewWorkspace = false;

  const store = {
    database: db,
    listWorkspaces: () => workspaces,
    listSessions: () => [],
    isTurnActive: (id: string) => activeSessions.has(id),
    isCocoTurnActive: (id: string) => activeSessions.has(id),
    hasCocoPrompts: () => false,
    onTurnActivity: () => () => {},
    pauseTurn: () => ({ ok: false }),
    cancelTurn: () => ({ ok: true }),
    clearCocoPrompts: () => {},
    getTurnLifecycle: () => undefined,
    getSessionTail: () => ({ session: { id: "s-tm-exec", status: "idle", progressText: "", messages: [] } }),
    superviseCocoSession: () => () => {},
    startTurn: async (req: { cocoExecutionId?: string }) => {
      const access = getCocoExecution(req.cocoExecutionId);
      assert.ok(access);
      activeSessions.add("s-tm-exec");
      access.onSessionClaim?.("s-tm-exec");

      workspaces.push({ id: "ws-b", name: "Proj B", path: projB });
      workspaces[0] = { id: "ws-a", name: "Proj A Renamed", path: projA };
      access.assertTool("read_file", { path: "README.md" });
      toolAllowedAfterNewWorkspace = true;

      askOutcome = await access.ask!({
        question: "Drop staging data before migration?",
        options: ["Yes, drop it", "No, keep it"],
        allowCustom: false,
      });

      activeSessions.delete("s-tm-exec");
      return { sessionId: "s-tm-exec" };
    },
  } as unknown as SessionStore;

  const engine = {
    budget: { cooling: () => false, on: () => () => {} },
    canContinueWork: () => true,
    ownsExecution: () => true,
    settings: () => settings,
    decisionParkedSessionIds: () => new Set<string>(),
    ask: async () => {
      throw new Error("Decision model HTTP 500");
    },
    awaitWorkAnswer: async (_workId: string, text: string) => {
      escalatedPrompt = text;
      return "No, keep it";
    },
  } as unknown as CocoEngine;

  repository.put("teammate", {
    id: "tm-safe",
    name: "SafeBot",
    duty: "Database migrations",
    dutyVersion: 1,
    enabled: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  const work: CocoWork = {
    id: "work-p0-2-3",
    goalId: "goal-p0-2-3",
    title: "Run migration",
    objective: "Safely migrate schema",
    workspaceId: "ws-a",
    assignee: {
      memberId: "tm-safe",
      memberName: "SafeBot",
      dutyVersion: 1,
      reason: "Matches duty",
      assignedAt: Date.now(),
    },
    status: "queued",
    priority: 50,
    dependsOn: [],
    steps: ["Migrate"],
    acceptance: [{ id: "c1", description: "Done", kind: "review" }],
    deliverables: [],
    scheduleIds: [],
    revision: 1,
    repairs: 0,
    fullPermissions: true,
    providerId: "",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    summary: "",
    timeline: [],
  };
  repository.put("work", work);

  const { execute } = createCocoExecution({
    root,
    store,
    repository,
    tools: new CocoToolRuntime(),
    alive: () => true,
    engine: () => engine,
    context: () => ({ workspaces, sessions: [] }),
  } as unknown as CocoServiceDeps);

  try {
    const result = await execute(work, settings, new AbortController().signal, () => {}, () => {});
    assert.equal(toolAllowedAfterNewWorkspace, true, "creating an unrelated workspace or renaming own workspace must not revoke execution");
    assert.equal(result.waiting, undefined, "execution must not abort into to_decide when unrelated workspace is added");
    assert.match(escalatedPrompt ?? "", /decision_unavailable/);
    assert.equal(askOutcome?.selected, "No, keep it", "failed teammate ask decision must escalate to user instead of selecting options[0]");
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("Upper-layer guard: cocoService.executeCommand stops and settles active turn before disabling CoCo", { timeout: 20000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "coco-stop-before-disable-"));
  configureCredentialsRoot(root);
  configureLegacyKeyBridgeForTests(null);
  configureUserMemoryRoot(root);
  configurePromptDefaults(join(process.cwd(), "resources/prompts"));
  registerBuiltins();

  writeFileSync(join(root, "settings.json"), JSON.stringify({
    providers: [{ id: "local", name: "Local", baseUrl: "http://127.0.0.1:9/v1", modelId: "m" }],
    activeProviderId: "local",
    composerRunMode: "agent",
    userMemoryAutoExtract: false,
    projectMemoryAutoExtract: false,
    topicBoundaryEnabled: false,
  }));

  let turnStarted = false;
  let turnFinished = false;
  const store = createSessionStore(root, {
    startBackgroundServices: false,
    runAgentTurn: async input => {
      turnStarted = true;
      await new Promise<void>(resolve => {
        if (input.signal?.aborted) { resolve(); return; }
        input.signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      await new Promise(resolve => setTimeout(resolve, 40));
      turnFinished = true;
      input.session.status = "cancelled";
      return { status: "cancelled", modelIterations: 0 };
    },
  });
  const ws = await store.createWorkspace({ name: "App", path: root });
  const coco = createCocoService(root, store, undefined, undefined, { projectAwareness: false });
  coco.start();
  coco.engine.command({ type: "activation", action: "enable" });
  coco.engine.command({ type: "settings", settings: { ...coco.engine.settings(), providerId: "local" } });

  try {
    const now = Date.now();
    coco.engine.repository.put<CocoWork>("work", {
      id: "w-live-stop",
      goalId: "g-live",
      title: "Live work",
      objective: "Hold open until stopped",
      workspaceId: ws.id,
      status: "queued",
      priority: 50,
      dependsOn: [],
      steps: ["Run"],
      acceptance: [{ id: "c1", description: "Done", kind: "review" }],
      deliverables: [],
      scheduleIds: [],
      revision: 1,
      repairs: 0,
      fullPermissions: true,
      providerId: "local",
      createdAt: now,
      updatedAt: now,
      summary: "Queued",
      timeline: [],
    });
    void coco.engine.tick();
    for (let i = 0; i < 200 && !turnStarted; i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(turnStarted, true);

    await assert.rejects(
      coco.executeCommand({ type: "settings", settings: { ...coco.engine.settings(), enabled: false } }),
      /Stop all running CoCo tasks/,
    );
    assert.equal(coco.engine.settings().enabled, true);

    const after = await coco.executeCommand({
      type: "settings",
      settings: { ...coco.engine.settings(), enabled: false },
      stopRunning: true,
    });
    assert.equal(turnFinished, true, "running turn must fully finish winding down before disable completes");
    assert.equal(after.settings.enabled, false);
    assert.equal(after.work.find(w => w.id === "w-live-stop")?.status, "waiting");
  } finally {
    coco.stop();
    await coco.shutdown();
    store.memorySync.stop();
    store.database.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("Audit P2-11 & P2-15a & P2-15c: handoverPending never leaks on fast-fail chat, deleted provider falls back in background/chat, and superseded shell timeout does not block recovery", { timeout: 20000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "coco-p2-11-15-"));
  configureCredentialsRoot(root);
  configureLegacyKeyBridgeForTests(null);
  configureUserMemoryRoot(root);
  configurePromptDefaults(join(process.cwd(), "resources/prompts"));
  registerBuiltins();

  writeFileSync(join(root, "settings.json"), JSON.stringify({
    providers: [{ id: "active-fallback", name: "Active", baseUrl: "http://127.0.0.1:9/v1", modelId: "m-active" }],
    activeProviderId: "active-fallback",
    composerRunMode: "agent",
    userMemoryAutoExtract: false,
    projectMemoryAutoExtract: false,
    topicBoundaryEnabled: false,
  }));

  const seenProviders: string[] = [];
  let failHandoverChat = true;
  const store = createSessionStore(root, {
    startBackgroundServices: false,
    runAgentTurn: async input => {
      seenProviders.push(input.session.providerId);
      if (input.session.source === "coco_chat" && failHandoverChat) {
        failHandoverChat = false;
        throw new Error("Immediate provider failure");
      }
      if (input.session.source === "coco_internal") {
        const submit = input.additionalTools?.find(t => t.definition.name === "submit_coco_result");
        await submit?.execute({ result: { action: "complete", reason: "OK" } }, {} as never);
      }
      input.session.status = "idle";
      return { status: "idle", modelIterations: 1 };
    },
  });
  const ws = await store.createWorkspace({ name: "App", path: root });
  const coco = createCocoService(root, store, undefined, undefined, { projectAwareness: false });
  coco.start();
  coco.engine.command({ type: "activation", action: "enable" });
  coco.engine.command({ type: "settings", settings: { ...coco.engine.settings(), providerId: "deleted-provider-id" } });

  try {
    const started = await store.startTurn({ workspaceId: ws.id, providerId: "active-fallback", userText: "Hi", fullPermissions: false });
    for (let i = 0; i < 100 && store.isTurnActive(started.sessionId); i++) await new Promise(resolve => setTimeout(resolve, 10));

    assert.equal(coco.handoverSession(started.sessionId).ok, true);
    await coco.engine.settled();
    assert.equal(coco.handoverPending(started.sessionId), false, "pendingHandovers must not leak after fast handover chat failure");

    const bgOutcome = await runCocoBackground({
      root,
      store,
      repository: coco.engine.repository,
      purpose: "verify",
      operationId: "deleted-provider-bg",
      workspaceId: ws.id,
      providerId: "deleted-provider-id",
      signal: new AbortController().signal,
      valid: () => true,
      stream: async function* () {},
      input: { work: { id: "w" } },
      prompt: "Verify",
    });
    assert.deepEqual(bgOutcome, { action: "complete", reason: "OK" });
    assert.ok(seenProviders.includes("active-fallback"), "background/chat fell back to active provider");

    const recRepo = coco.engine.repository;
    const now = Date.now();
    const mkMockDeps = (assistantAfterTimeout: boolean) => ({
      root,
      repository: recRepo,
      alive: () => true,
      engine: () => coco.engine,
      context: () => ({ workspaces: [{ id: ws.id, name: "App", path: root }], sessions: [] }),
      store: {
        getSessionTail: () => ({
          session: {
            id: "s-rec",
            workspaceId: ws.id,
            status: "cancelled",
            messages: [
              { id: "u1", role: "user", createdAt: now - 5000, parts: [{ type: "text", text: "Run" }] },
              ...(assistantAfterTimeout
                ? [{ id: "a2", role: "assistant", createdAt: now - 1000, parts: [{ type: "text", text: "Handled timeout and moved on" }] }]
                : []),
            ],
          },
        }),
        getTurnLifecycle: () => ({
          sessionId: "s-rec",
          turnId: "turn-rec-1",
          owner: "coco",
          startedAt: now - 5000,
          state: "interrupted",
          pendingEffects: [],
        }),
        isTurnActive: () => false,
        normalizeInterruptedTurn: () => true,
      } as unknown as SessionStore,
    } as unknown as CocoServiceDeps);

    recRepo.put("toolInvocation", {
      id: "inv-timeout-1",
      workId: "w-rec-timeout",
      turnId: "turn-rec-1",
      at: now - 3000,
      status: "timeout",
      toolName: "run_shell",
    });
    const recWork: CocoWork = {
      id: "w-rec-timeout",
      goalId: "g-rec",
      title: "Recovery timeout check",
      objective: "Continue",
      workspaceId: ws.id,
      sessionId: "s-rec",
      status: "recovering",
      priority: 50,
      dependsOn: [],
      steps: ["Run"],
      acceptance: [{ id: "c1", description: "Done", kind: "review" }],
      deliverables: [],
      scheduleIds: [],
      revision: 1,
      repairs: 0,
      fullPermissions: true,
      providerId: "",
      createdAt: now - 6000,
      updatedAt: now,
      summary: "Recovering",
      timeline: [],
    };
    const dummyModel = async () => ({ action: "resume", summary: "ok" });
    const handledRecovery = await createCocoRecover(mkMockDeps(true), { model: dummyModel })(recWork, coco.engine.settings(), new AbortController().signal, () => {});
    assert.equal(handledRecovery.action, "resume", "earlier shell timeout superseded by later assistant message resumes cleanly");
    assert.equal(handledRecovery.uncertainEffects, false);

    const unresolvedRecovery = await createCocoRecover(mkMockDeps(false), { model: dummyModel })(recWork, coco.engine.settings(), new AbortController().signal, () => {});
    assert.equal(unresolvedRecovery.action, "needs_user", "shell timeout with no subsequent assistant reply remains uncertain");
    assert.equal(unresolvedRecovery.uncertainEffects, true);
  } finally {
    coco.stop();
    await coco.shutdown();
    store.memorySync.stop();
    store.database.close();
    rmSync(root, { recursive: true, force: true });
  }
});
