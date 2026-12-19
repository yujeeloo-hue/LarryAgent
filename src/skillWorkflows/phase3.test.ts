import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { FSMGraph } from "../agent/fsm/FSMGraph.js";
import { createDefaultActionRegistry } from "../agent/fsm/actions/createDefaultActionRegistry.js";
import type { FsmHostCapabilities } from "../agent/fsm/FsmHostCapabilities.js";
import { createFSMGraphConfig } from "../agent/fsm/types.js";
import type { Session } from "../session/types.js";
import {
  configureSkillPersistence,
  configureSkillsRoot,
  skillManager,
} from "../skills/manager.js";
import {
  configureSkillProposalsRoot,
  describeSkillProposal,
  listSkillProposals,
  resolveSkillProposal,
} from "../skills/proposals.js";
import type { SkillUsageRow } from "../skills/usage.js";
import { configureToolsConfigRoot } from "../toolsConfig/store.js";
import type { ToolDefinition } from "../tools/types.js";
import {
  WORKFLOW_COMPILE_COOLDOWN_MS,
  compileSkillToWorkflowProposal,
  configureSkillWorkflowCache,
  extractSkillSessionTraces,
  listSkillWorkflows,
  pruneWorkflowCompileState,
  selectWorkflowCandidates,
} from "./index.js";

const DEFS: ToolDefinition[] = [
  {
    name: "read_file",
    description: "Read a file.",
    parameters: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
      additionalProperties: false,
    },
    defaultPermissionLevel: 0,
  },
  {
    name: "run_shell",
    description: "Run a shell command.",
    parameters: {
      type: "object",
      properties: { command: { type: "string" } },
      required: ["command"],
      additionalProperties: false,
    },
    defaultPermissionLevel: 1,
  },
];

function makeSessionWithTrace(sessionId: string, skillName: string): Session {
  return {
    id: sessionId,
    type: "agent",
    title: "Inspect",
    createdAt: 1,
    updatedAt: 2,
    status: "idle",
    progressText: "",
    model: "m",
    providerId: "p",
    workspaceId: "w",
    workspacePath: "/ws",
    pinned: false,
    contextUsage: { usedTokens: 0 },
    plan: null,
    messages: [
      {
        id: "m1",
        role: "assistant",
        createdAt: 1,
        parts: [
          {
            type: "tool_call",
            id: "c0",
            name: "read_skill",
            status: "done",
            arguments: { name: skillName },
            argumentsRaw: JSON.stringify({ name: skillName }),
          },
          {
            type: "tool_call",
            id: "c1",
            name: "read_file",
            status: "done",
            arguments: { path: "/ws/PROJECT.md" },
            argumentsRaw: JSON.stringify({ path: "/ws/PROJECT.md" }),
          },
          {
            type: "tool_call",
            id: "c2",
            name: "tool_call",
            status: "done",
            arguments: { name: "run_shell", arguments: { command: "echo ok" } },
            argumentsRaw: JSON.stringify({ name: "run_shell", arguments: { command: "echo ok" } }),
          },
          {
            type: "tool_call",
            id: "c3",
            name: "update_plan",
            status: "done",
            arguments: { updates: [] },
            argumentsRaw: "{}",
          },
        ],
      },
      {
        id: "m2",
        role: "tool",
        toolCallId: "c1",
        createdAt: 2,
        parts: [
          {
            type: "tool_result",
            toolCallId: "c1",
            returnCode: 0,
            content: [{ type: "text", text: "# Project" }],
          },
        ],
      },
      {
        id: "m3",
        role: "tool",
        toolCallId: "c2",
        createdAt: 3,
        parts: [
          {
            type: "tool_result",
            toolCallId: "c2",
            returnCode: 0,
            content: [{ type: "text", text: "ok" }],
          },
        ],
      },
    ],
  };
}

test("extractSkillSessionTraces unwraps tool_call bridge and skips forbidden tools", () => {
  const s = makeSessionWithTrace("s1", "audit-skill");
  const rows: SkillUsageRow[] = [
    {
      id: 1,
      skillId: "sk1",
      skillName: "audit-skill",
      revision: 1,
      sessionId: "s1",
      readAt: 100,
      outcome: "idle",
      errorsAfter: 0,
    },
  ];
  const traces = extractSkillSessionTraces("audit-skill", rows, (id) =>
    id === "s1" ? s : undefined,
  );
  assert.equal(traces.length, 1);
  assert.deepEqual(
    traces[0]!.calls.map((c) => c.tool),
    ["read_file", "run_shell"],
  );
  assert.equal(traces[0]!.calls[1]!.resultPreview, "ok");
});

test("compileSkillToWorkflowProposal skips knowledge skills and self-heals compilable skills into proposals", async () => {
  const root = await mkdtemp(join(tmpdir(), "jb-wf-p3-"));
  const cacheRoot = await mkdtemp(join(tmpdir(), "jb-wf-p3-cache-"));
  configureSkillWorkflowCache(cacheRoot);
  configureToolsConfigRoot(root);
  const skillsDir = join(root, "skills");
  configureSkillsRoot(skillsDir);
  configureSkillProposalsRoot(skillsDir);
  configureSkillPersistence(async () => {});
  await skillManager.startFromSettings([]);

  try {
    const knowledgeSkill = await skillManager.upsertSkill({
      name: "css-tips",
      description: "CSS styling conventions",
      body: "# CSS tips\nUse CSS custom properties.",
      enabled: true,
    });
    const auditSkill = await skillManager.upsertSkill({
      name: "repo-health-check",
      description: "Check repo status and report fastPath",
      body: "# Repo Health\nRun git status and return clean or dirty.",
      enabled: true,
    });

    const skipOutcome = await compileSkillToWorkflowProposal({
      skill: knowledgeSkill,
      traces: [],
      classifySystemPrompt: "classify",
      generateSystemPrompt: "generate",
      definitions: DEFS,
      completeJson: async () =>
        JSON.stringify({ decision: "skip", reason: "Pure CSS guidance, no fixed tool steps." }),
    });
    assert.equal(skipOutcome.status, "skipped");
    assert.equal((await listSkillProposals({ status: "pending" })).length, 0);

    const validTs = [
      'export const meta = { id: "preflight", title: "Repo preflight", description: "Check git status", mode: "preflight" as const };',
      "export async function run(ctx: WorkflowContext) {",
      '  const res = await ctx.step("Check status", async () => {',
      '    const r = await ctx.tools.run_shell({ command: "git status --porcelain" });',
      '    if (!r.ok) throw ctx.fail("GIT_FAILED", r.text);',
      "    return r.text.trim();",
      "  });",
      '  return { fastPath: res.length === 0 ? "clean" : "dirty", raw: res };',
      "}",
    ].join("\n");

    const validTests = JSON.stringify({
      version: 1,
      cases: [
        {
          name: "clean repo",
          mocks: [{ tool: "run_shell", text: "" }],
          expect: { ok: true, outputContains: { fastPath: "clean" }, stepsInclude: ["Check status"] },
        },
        {
          name: "git error",
          mocks: [{ tool: "run_shell", returnCode: 1, text: "fatal: not a git repo" }],
          expect: { ok: false, errorCode: "GIT_FAILED" },
        },
      ],
    });

    let genCalls = 0;
    const seenFeedback: string[] = [];
    const proposed = await compileSkillToWorkflowProposal({
      skill: auditSkill,
      traces: [],
      classifySystemPrompt: "classify",
      generateSystemPrompt: "generate",
      definitions: DEFS,
      completeJson: async ({ purpose, userPrompt }) => {
        if (purpose === "skill_workflow_classify") {
          return JSON.stringify({
            decision: "preflight",
            workflowId: "preflight",
            title: "Repo preflight",
            reason: "Deterministic git status preflight.",
            toolsUsed: ["run_shell"],
            plan: "Run git status --porcelain and classify clean vs dirty.",
          });
        }
        genCalls += 1;
        if (userPrompt.includes("Previous attempt failed")) {
          seenFeedback.push(userPrompt);
        }
        if (genCalls === 1) {
          return JSON.stringify({
            workflowTs:
              'export const meta = { id: "preflight", title: "Bad", description: "", mode: "preflight" as const }; export async function run(ctx: WorkflowContext) { await ctx.tools.run_shell({ command: 123 }); return true; }',
            testSuiteJson: validTests,
            summary: "broken types",
          });
        }
        if (genCalls === 2) {
          return JSON.stringify({
            workflowTs: validTs,
            testSuiteJson: JSON.stringify({
              version: 1,
              cases: [
                { name: "only one case", mocks: [{ tool: "run_shell", text: "" }], expect: { ok: true } },
              ],
            }),
            summary: "too few tests",
          });
        }
        return JSON.stringify({
          workflowTs: validTs,
          testSuiteJson: validTests,
          summary: "Add git status preflight workflow",
        });
      },
    });

    assert.equal(proposed.status, "proposed");
    if (proposed.status === "proposed") {
      assert.equal(proposed.attempts, 3);
      assert.equal(proposed.testsPassed, 2);
      assert.equal(seenFeedback.length, 2);
      assert.match(seenFeedback[0]!, /TypeScript compilation failed/);
      assert.match(seenFeedback[1]!, /at least 2 test cases/);

      const pending = await listSkillProposals({ status: "pending" });
      assert.equal(pending.length, 1);
      const view = describeSkillProposal(pending[0]!, skillManager);
      assert.ok(view.changes.some((c) => c.name === "repo-health-check/workflows/preflight.ts"));
      assert.ok(view.changes.some((c) => c.name === "repo-health-check/workflows/preflight.test.json"));

      await resolveSkillProposal(pending[0]!.id, "accept", skillManager);
      const updated = skillManager.getRecord(auditSkill.id)!;
      const workflows = await listSkillWorkflows(updated);
      assert.equal(workflows.length, 1);
      assert.equal(workflows[0]!.id, "preflight");
    }

    const candidates = await selectWorkflowCandidates({
      records: skillManager.listRecords(),
      recentUsage: () => [
        { id: 1, skillId: knowledgeSkill.id, skillName: "css-tips", revision: 1, sessionId: "s1", readAt: 1, outcome: "idle", errorsAfter: 0 },
        { id: 2, skillId: knowledgeSkill.id, skillName: "css-tips", revision: 1, sessionId: "s2", readAt: 2, outcome: "idle", errorsAfter: 0 },
        { id: 3, skillId: knowledgeSkill.id, skillName: "css-tips", revision: 1, sessionId: "s3", readAt: 3, outcome: "idle", errorsAfter: 0 },
      ],
      openReads: new Set(),
      state: { evaluated: {} },
      now: Date.now(),
    });
    assert.deepEqual(candidates.map((c) => c.name), ["css-tips"]);
  } finally {
    await skillManager.startFromSettings([]);
    configureSkillWorkflowCache(null);
    await rm(root, { recursive: true, force: true });
    await rm(cacheRoot, { recursive: true, force: true });
  }
});

test("NodeActionRunSkillWorkflow branches to fast-path end or LLM fallback in FSMGraph", async () => {
  const graphConfig = createFSMGraphConfig({
    entryNodeId: "preflight",
    terminalNodeId: "end",
    nodes: [
      {
        id: "preflight",
        pins: [{ name: "fast_exit" }, { name: "fallback_llm" }],
        actions: [
          {
            type: "NodeActionRunSkillWorkflow",
            params: {
              skill: "jellybot-docs-tidy",
              workflow: "preflight",
              outputPrefix: "pf",
              onError: "continue",
            },
          },
          {
            type: "NodeActionCompare",
            params: { source: "blackboard", key: "pf.ok", value: "true", asKey: "pf.isOk" },
          },
          {
            type: "NodeActionCompare",
            params: { source: "blackboard", key: "pf.fastPath", value: "no_action", asKey: "pf.noAction" },
          },
          {
            type: "NodeActionRouteTo",
            params: {
              when: [{ expr: "pf.isOk && pf.noAction", to: "fast_exit" }],
              defaultPin: "fallback_llm",
            },
          },
        ],
      },
      {
        id: "llm_triage",
        actions: [
          {
            type: "NodeActionWriteBlackboard",
            params: { key: "ranLlmTriage", value: true },
          },
        ],
      },
      {
        id: "end",
        actions: [],
      },
    ],
    edges: [
      {
        from: "preflight",
        to: "end",
        type: "EdgeWhen",
        params: { source: "node", turnKey: "routeTarget", equals: "fast_exit" },
      },
      {
        from: "preflight",
        to: "llm_triage",
        type: "EdgeWhen",
        params: { source: "node", turnKey: "routeTarget", equals: "fallback_llm" },
      },
      {
        from: "llm_triage",
        to: "end",
        type: "EdgeAlways",
      },
    ],
  });

  const makeHost = (
    runner: NonNullable<FsmHostCapabilities["runSkillWorkflow"]>,
  ): FsmHostCapabilities => ({
    session: {
      id: "s-fsm",
      type: "agent",
      title: "FSM",
      createdAt: 1,
      updatedAt: 1,
      status: "running",
      progressText: "",
      messages: [],
      model: "m",
      providerId: "p",
      workspaceId: "w",
      workspacePath: "/ws",
      pinned: false,
      contextUsage: { usedTokens: 0 },
      plan: null,
    },
    isSubagentTurn: false,
    createId: () => "id",
    gate: {
      fullPermissionsEnabled: true,
      enableFullPermissions: () => {},
      requestConfirmation: async () => true,
      requestUserAsk: async () => null,
    },
    runSkillWorkflow: runner,
    getCounters: () => ({ modelIterations: 0, turnModelIterations: 0, turnTokens: 0, toolFailureCount: 0, toolErrorCount: 0, toolRecoveryCount: 0, skillsReadCount: 0 }),
    setCounters: () => {},
    resetTurnBudgets: () => {},
    applySessionPatch: () => {},
    planDocExists: () => false,
    deletePlanDoc: () => {},
    startTurn: async () => "ok",
    checkAbort: () => false,
    enforceBudget: async () => "resume",
    drainPendingSteer: async () => false,
    hasPendingSteer: () => false,
    prepareTools: () => ({ tools: [], offeredToolNames: new Set() }),
    prepareModelWindow: async () => ({ messages: [], estimatedTokens: 0 }),
    streamModelRound: async () => ({ kind: "error", result: { status: "error", modelIterations: 0 } }),
    runToolsPhase: async () => ({ kind: "ok", routeEvents: [] }),
    awaitSubagentBatches: async () => ({ kind: "none" }),
    finalizeEmptyAssistant: () => {},
    finish: async () => ({ status: "idle", modelIterations: 0 }),
    emitProgress: () => {},
    emitError: () => {},
  });

  const registry = createDefaultActionRegistry();

  const fastRes = await FSMGraph.run(graphConfig, {}, {
    registries: registry,
    host: makeHost(async () => ({
      ok: true,
      skill: "jellybot-docs-tidy",
      workflow: "preflight",
      output: { fastPath: "no_action" },
      steps: [],
      toolCalls: [],
      logs: [],
      durationMs: 5,
    })),
  });
  assert.equal(fastRes.reason, "end_node");
  assert.deepEqual(fastRes.nodesVisited, ["preflight", "end"]);
  assert.equal(fastRes.turnContext["pf.fastPath"], "no_action");
  assert.equal(fastRes.turnContext["ranLlmTriage"], undefined);

  const trimRes = await FSMGraph.run(graphConfig, {}, {
    registries: registry,
    host: makeHost(async () => ({
      ok: true,
      skill: "jellybot-docs-tidy",
      workflow: "preflight",
      output: { fastPath: "needs_trim" },
      steps: [],
      toolCalls: [],
      logs: [],
      durationMs: 5,
    })),
  });
  assert.equal(trimRes.reason, "end_node");
  assert.deepEqual(trimRes.nodesVisited, ["preflight", "llm_triage", "end"]);
  assert.equal(trimRes.turnContext["ranLlmTriage"], true);

  const errRes = await FSMGraph.run(graphConfig, {}, {
    registries: registry,
    host: makeHost(async () => ({
      ok: false,
      skill: "jellybot-docs-tidy",
      workflow: "preflight",
      errorCode: "SNAPSHOT_FAILED",
      errorMessage: "disk full",
      completedSteps: [],
      steps: [],
      toolCalls: [],
      logs: [],
      durationMs: 2,
    })),
  });
  assert.equal(errRes.reason, "end_node");
  assert.deepEqual(errRes.nodesVisited, ["preflight", "llm_triage", "end"]);
  assert.equal(errRes.turnContext["pf.ok"], false);
  assert.equal(errRes.turnContext["pf.errorCode"], "SNAPSHOT_FAILED");
});

test("compileSkillToWorkflowProposal catches unknown mock keys, passes previous code+trace, and closes loop via postmortem", async () => {
  const root = await mkdtemp(join(tmpdir(), "jb-wf-pm-"));
  const cacheRoot = await mkdtemp(join(tmpdir(), "jb-wf-pm-cache-"));
  configureSkillWorkflowCache(cacheRoot);
  configureToolsConfigRoot(root);
  const skillsDir = join(root, "skills");
  configureSkillsRoot(skillsDir);
  configureSkillProposalsRoot(skillsDir);
  configureSkillPersistence(async () => {});
  await skillManager.startFromSettings([]);

  try {
    const mailSkill = await skillManager.upsertSkill({
      name: "mail-check-demo",
      description: "Check webmail",
      body: "# Mail check\nCheck permissions then open mail.",
      enabled: true,
    });

    const validPreflightTs = [
      'export const meta = { id: "preflight", title: "Preflight", description: "Check env", mode: "preflight" as const };',
      "export async function run(ctx: WorkflowContext) {",
      '  const r = await ctx.step("Check", async () => ctx.tools.run_shell({ command: "echo ready" }));',
      '  if (!r.ok) throw ctx.fail("ENV_FAIL", r.text);',
      '  return { fastPath: "ready", raw: r.text };',
      "}",
    ].join("\n");

    const validPreflightTests = JSON.stringify({
      version: 1,
      cases: [
        {
          name: "ready",
          mocks: [{ tool: "run_shell", text: "ready" }],
          expect: { ok: true, outputContains: { fastPath: "ready" }, stepsInclude: ["Check"] },
        },
        {
          name: "env fail",
          mocks: [{ tool: "run_shell", returnCode: 1, text: "nope" }],
          expect: { ok: false, errorCode: "ENV_FAIL" },
        },
      ],
    });

    const genPrompts: string[] = [];
    const downgradeOutcome = await compileSkillToWorkflowProposal({
      skill: mailSkill,
      traces: [],
      classifySystemPrompt: "classify",
      generateSystemPrompt: "generate",
      postmortemSystemPrompt: "postmortem",
      definitions: DEFS,
      maxAttempts: 2,
      completeJson: async ({ purpose, userPrompt }) => {
        if (purpose === "skill_workflow_classify") {
          return JSON.stringify({
            decision: "full",
            workflowId: "check",
            title: "Full check",
            reason: "Try full check first.",
            toolsUsed: ["run_shell"],
          });
        }
        if (purpose === "skill_workflow_postmortem") {
          return JSON.stringify({
            action: "downgrade_preflight",
            reason: "Late-stage OCR is fragile; extract environment preflight only.",
            preflightPlan: "Run echo ready check.",
          });
        }
        genPrompts.push(userPrompt);
        if (userPrompt.includes("Target mode: full")) {
          return JSON.stringify({
            workflowTs: validPreflightTs.replace('"preflight"', '"check"'),
            testSuiteJson: JSON.stringify({
              version: 1,
              cases: [
                {
                  name: "bad mock key",
                  mocks: [{ tool: "run_shell", output: "ready" }],
                  expect: { ok: true },
                },
                {
                  name: "fail",
                  mocks: [{ tool: "run_shell", returnCode: 1, text: "err" }],
                  expect: { ok: false, errorCode: "ENV_FAIL" },
                },
              ],
            }),
            summary: "attempt with wrong mock key",
          });
        }
        return JSON.stringify({
          workflowTs: validPreflightTs,
          testSuiteJson: validPreflightTests,
          summary: "Clean preflight workflow",
        });
      },
    });

    assert.equal(downgradeOutcome.status, "proposed");
    if (downgradeOutcome.status === "proposed") {
      assert.equal(downgradeOutcome.mode, "preflight");
      assert.equal(downgradeOutcome.workflowId, "preflight");
    }
    assert.ok(genPrompts[1]?.includes("Previous attempt workflowTs"));
    assert.ok(genPrompts[1]?.includes('unknown key "output"'));

    const uncompilableOutcome = await compileSkillToWorkflowProposal({
      skill: mailSkill,
      traces: [],
      classifySystemPrompt: "classify",
      generateSystemPrompt: "generate",
      postmortemSystemPrompt: "postmortem",
      definitions: DEFS,
      maxAttempts: 1,
      completeJson: async ({ purpose }) => {
        if (purpose === "skill_workflow_classify") {
          return JSON.stringify({
            decision: "full",
            workflowId: "check",
            reason: "Try full.",
            toolsUsed: ["run_shell"],
          });
        }
        if (purpose === "skill_workflow_postmortem") {
          return JSON.stringify({
            action: "skip_uncompilable",
            reason: "Relies on dynamic visual verification that cannot be stabilized deterministically.",
          });
        }
        return JSON.stringify({
          workflowTs: "export const meta = {}; export async function run() { return 1; }",
          testSuiteJson: "{}",
          summary: "bad",
        });
      },
    });
    assert.equal(uncompilableOutcome.status, "skipped");
    assert.match(uncompilableOutcome.reason, /dynamic visual verification/);
  } finally {
    await skillManager.startFromSettings([]);
    configureSkillWorkflowCache(null);
    await rm(root, { recursive: true, force: true });
    await rm(cacheRoot, { recursive: true, force: true });
  }
});

test("pruneWorkflowCompileState drops expired, revision-changed, deprecated, and active-workflow entries", () => {
  const now = 1_800_000_000_000;
  const makeRec = (id: string, revision: number, status: "active" | "deprecated" = "active") => ({
    id,
    name: id,
    enabled: true,
    description: "",
    body: "",
    path: "",
    directory: "",
    files: [],
    origin: "user" as const,
    status,
    revision,
  });
  const recordsById = new Map([
    ["keep", makeRec("keep", 2)],
    ["expired", makeRec("expired", 1)],
    ["rev-changed", makeRec("rev-changed", 3)],
    ["has-wf", makeRec("has-wf", 1)],
    ["deprecated", makeRec("deprecated", 1, "deprecated")],
  ]);
  const res = pruneWorkflowCompileState(
    {
      evaluated: {
        keep: { at: now - 1000, revision: 2, status: "skipped", reason: "fresh" },
        expired: { at: now - WORKFLOW_COMPILE_COOLDOWN_MS - 1, revision: 1, status: "skipped", reason: "old" },
        "rev-changed": { at: now - 1000, revision: 2, status: "skipped", reason: "stale rev" },
        "has-wf": { at: now - 1000, revision: 1, status: "proposed", reason: "accepted now" },
        deprecated: { at: now - 1000, revision: 1, status: "failed", reason: "old" },
        deleted: { at: now - 1000, revision: 1, status: "failed", reason: "gone" },
      },
    },
    {
      recordsById,
      activeWorkflowSkillIds: new Set(["has-wf"]),
      now,
    },
  );
  assert.equal(res.removedCount, 5);
  assert.deepEqual(Object.keys(res.state.evaluated), ["keep"]);
});

test("compileSkillToWorkflowProposal emits progress stages and honors AbortSignal", async () => {
  const skill = {
    id: "sk-prog",
    name: "prog-skill",
    enabled: true,
    description: "test",
    body: "# steps",
    path: "",
    directory: "",
    files: [],
    origin: "user" as const,
    status: "active" as const,
    lifecycle: "active" as const,
    governance: "propose_only" as const,
    revision: 1,
  };
  const seen: string[] = [];
  const abort = new AbortController();
  await assert.rejects(
    compileSkillToWorkflowProposal({
      skill,
      traces: [],
      classifySystemPrompt: "classify",
      generateSystemPrompt: "generate",
      signal: abort.signal,
      onProgress: (ev) => {
        seen.push(ev.stage);
        if (ev.stage === "generate") abort.abort();
      },
      completeJson: async ({ purpose, signal }) => {
        if (signal?.aborted) {
          const err = new Error("Aborted");
          err.name = "AbortError";
          throw err;
        }
        if (purpose === "skill_workflow_classify") {
          return JSON.stringify({
            decision: "full",
            workflowId: "run",
            reason: "Deterministic.",
            toolsUsed: ["run_shell"],
          });
        }
        return "{}";
      },
    }),
    (err: unknown) => err instanceof Error && err.name === "AbortError",
  );
  assert.deepEqual(seen, ["classify", "generate"]);
});

test("compileSkillToWorkflowProposal auto-applies verified preflight workflow for auto-governed skill and re-selects degraded workflows", async () => {
  const root = await mkdtemp(join(tmpdir(), "jb-wf-auto-"));
  try {
    configureToolsConfigRoot(root);
    configureSkillsRoot(join(root, "skills"));
    configureSkillPersistence(async () => {});
    await skillManager.startFromSettings([]);

    const autoSkill = await skillManager.upsertSkill(
      {
        name: "auto-preflight",
        description: "Check environment before release.",
        body: "Read package.json.",
        enabled: true,
        lifecycle: "active",
        governance: "auto",
      },
      { actor: "reflector", reason: "seed" },
    );

    const validWorkflowTs = [
      'export const meta = { id: "preflight", title: "Preflight Check", description: "Reads package.json.", mode: "preflight" as const };',
      "export async function run(ctx: WorkflowContext) {",
      '  const raw = await ctx.step("read", async () => {',
      '    const r = await ctx.tools.read_file({ path: "package.json" });',
      '    if (!r.ok) throw ctx.fail("NO_PKG", r.text);',
      "    return r.text;",
      "  });",
      "  return { raw };",
      "}",
    ].join("\n");
    const validTestSuite = JSON.stringify({
      version: 1,
      cases: [
        {
          name: "happy",
          mocks: [{ tool: "read_file", text: '{"name":"ok"}' }],
          expect: { ok: true, stepsInclude: ["read"] },
        },
        {
          name: "missing",
          mocks: [{ tool: "read_file", text: "ENOENT", returnCode: 1 }],
          expect: { ok: false, errorCode: "NO_PKG" },
        },
      ],
    });

    const outcome = await compileSkillToWorkflowProposal({
      skill: autoSkill,
      traces: [],
      classifySystemPrompt: "classify",
      generateSystemPrompt: "generate",
      definitions: DEFS,
      manager: skillManager,
      autoApplyPreflight: true,
      completeJson: async ({ purpose }) => {
        if (purpose === "skill_workflow_classify") {
          return JSON.stringify({
            decision: "preflight",
            workflowId: "preflight",
            reason: "Read-only preflight check.",
            toolsUsed: ["read_file"],
          });
        }
        return JSON.stringify({
          workflowTs: validWorkflowTs,
          testSuiteJson: validTestSuite,
          summary: "Added read-only preflight",
        });
      },
    });

    assert.equal(outcome.status, "proposed");
    if (outcome.status === "proposed") {
      assert.equal(outcome.autoApplied, true);
      assert.equal(outcome.proposalId, "");
    }
    const updated = skillManager.getRecord(autoSkill.id)!;
    assert.ok(updated.files.includes("workflows/preflight.ts"));
    assert.equal(updated.governance, "auto");

    // Normally skipped since workflow exists, but re-selected when marked degraded!
    const normalCandidates = await selectWorkflowCandidates({
      records: [updated],
      recentUsage: () => [],
      openReads: new Set(),
      state: { evaluated: {} },
      now: Date.now(),
    });
    assert.equal(normalCandidates.length, 0);

    const degradedCandidates = await selectWorkflowCandidates({
      records: [updated],
      recentUsage: () => [],
      openReads: new Set(),
      degradedSkillIds: new Set([updated.id]),
      state: { evaluated: {} },
      now: Date.now(),
    });
    assert.deepEqual(
      degradedCandidates.map((c) => c.id),
      [updated.id],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("compileSkillToWorkflowProposal with autoApplyAll applies full workflows on propose_only skills and still proposes on locked skills", async () => {
  const root = await mkdtemp(join(tmpdir(), "jb-wf-auto-all-"));
  const cacheRoot = await mkdtemp(join(tmpdir(), "jb-wf-auto-all-cache-"));
  configureSkillWorkflowCache(cacheRoot);
  configureToolsConfigRoot(root);
  const skillsDir = join(root, "skills");
  configureSkillsRoot(skillsDir);
  configureSkillProposalsRoot(skillsDir);
  configureSkillPersistence(async () => {});
  await skillManager.startFromSettings([]);

  try {
    const userSkill = await skillManager.upsertSkill({
      name: "deploy-check",
      description: "Run deploy check",
      body: "# Deploy Check\nRun shell check.",
      enabled: true,
    });
    const lockedSkill = await skillManager.upsertSkill({
      name: "locked-deploy-check",
      description: "Locked deploy check",
      body: "# Locked Deploy Check\nRun shell check.",
      enabled: true,
      governance: "locked",
    });

    const fullWorkflowTs = [
      'export const meta = { id: "run-check", title: "Run Check", description: "Run shell check", mode: "full" as const };',
      "export async function run(ctx: WorkflowContext) {",
      '  const r = await ctx.tools.run_shell({ command: "echo deploy" });',
      '  if (!r.ok) throw ctx.fail("FAIL", r.text);',
      "  return { out: r.text.trim() };",
      "}",
    ].join("\n");

    const fullTests = JSON.stringify({
      version: 1,
      cases: [
        { name: "ok", mocks: [{ tool: "run_shell", text: "deploy" }], expect: { ok: true } },
        { name: "fail", mocks: [{ tool: "run_shell", returnCode: 1, text: "err" }], expect: { ok: false, errorCode: "FAIL" } },
      ],
    });

    const completeJson = async ({ purpose }: { purpose: string }) => {
      if (purpose === "skill_workflow_classify") {
        return JSON.stringify({
          decision: "full",
          workflowId: "run-check",
          reason: "Deterministic full workflow",
          toolsUsed: ["run_shell"],
        });
      }
      return JSON.stringify({
        workflowTs: fullWorkflowTs,
        testSuiteJson: fullTests,
        summary: "Add full workflow",
      });
    };

    const userOutcome = await compileSkillToWorkflowProposal({
      skill: userSkill,
      traces: [],
      classifySystemPrompt: "classify",
      generateSystemPrompt: "generate",
      definitions: DEFS,
      manager: skillManager,
      autoApplyAll: true,
      completeJson,
    });
    assert.equal(userOutcome.status, "proposed");
    if (userOutcome.status === "proposed") {
      assert.equal(userOutcome.autoApplied, true);
    }
    const updatedUser = skillManager.getRecord(userSkill.id)!;
    assert.ok(updatedUser.files.includes("workflows/run-check.ts"));
    assert.equal(updatedUser.governance, "propose_only");
    assert.equal((await listSkillProposals({ status: "pending" })).length, 0);

    const lockedOutcome = await compileSkillToWorkflowProposal({
      skill: lockedSkill,
      traces: [],
      classifySystemPrompt: "classify",
      generateSystemPrompt: "generate",
      definitions: DEFS,
      manager: skillManager,
      autoApplyAll: true,
      completeJson,
    });
    assert.equal(lockedOutcome.status, "proposed");
    if (lockedOutcome.status === "proposed") {
      assert.equal(lockedOutcome.autoApplied, undefined);
      assert.ok(lockedOutcome.proposalId);
    }
    assert.equal(skillManager.getRecord(lockedSkill.id)!.files.includes("workflows/run-check.ts"), false);
    assert.equal((await listSkillProposals({ status: "pending" })).length, 1);
  } finally {
    await skillManager.startFromSettings([]);
    configureSkillWorkflowCache(null);
    await rm(root, { recursive: true, force: true });
    await rm(cacheRoot, { recursive: true, force: true });
  }
});
