import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { TurnHost } from "../turnHost/types.js";
import type { RunAgentTurnInput } from "../types.js";
import type { Session } from "../../session/types.js";
import {
  getWorkflowStepLabel,
  isWorkflowStepMessage,
  markPartsAsWorkflowStep,
} from "../turnContinuations.js";
import { createDefaultActionRegistry } from "./actions/createDefaultActionRegistry.js";
import { NodeActionStubBase } from "./actions/NodeActionStubBase.js";
import { configureUserMemoryRoot } from "../../memory/store.js";
import { configureSettingsRoot } from "../../settings/settingsRoot.js";
import {
  DEFAULT_COMPACT_TRIGGER_RATIO,
  DEFAULT_CONTEXT_LIMIT_TOKENS,
  DEFAULT_ITERATION_PROTECT_RAW_ITERATION_COUNT,
  DEFAULT_ITERATION_PROTECT_TOKEN_RATIO,
  WORKSPACE_SETTINGS_FILE,
} from "../../settings/types.js";
import {
  computeFsmEditorDiff,
  createEditorAssistantGraphConfig,
  createFsmEditorAssistant,
  sanitizeAssistantSummary,
} from "../../main/fsmEditorAssistant.js";
import {
  disposeEphemeralGraphContext,
  listGraphDrafts,
  readEphemeralGraphContext,
  syncEphemeralGraphContext,
} from "./authoring/contexts.js";
import { analyzeGraph } from "./authoring/diagnostics.js";
import { FSMConfigError } from "./FSMConfigError.js";
import { FSMGraph } from "./FSMGraph.js";
import { FsmGraphWorkflow } from "../workflow/FsmGraphWorkflow.js";
import { createDefaultWorkflowGraphConfig } from "./graphLibrary/defaultGraph.js";
import {
  configureFsmGraphsRoot,
  createNewGraphRecord,
  listFsmGraphs,
} from "./graphLibrary/manager.js";
import type { FSMGraphConfig } from "./types.js";
import { validateFSMGraphConfig } from "./validateFSMGraphConfig.js";
import { WORKFLOW_CHECKPOINT_BLACKBOARD_KEY } from "./workflowCheckpoint.js";

function makeMinimalSession(): Session {
  const now = Date.now();
  return {
    id: "sess-wf-test",
    type: "agent",
    title: "Workflow test",
    createdAt: now,
    updatedAt: now,
    status: "idle",
    progressText: "",
    messages: [],
    model: "test-model",
    providerId: "test-provider",
    workspaceId: "ws-1",
    workspacePath: "/tmp/ws",
    pinned: false,
    archived: false,
    archivedAt: null,
    contextUsage: { usedTokens: 0 },
    plan: null,
    fsmBlackboard: null,
  };
}

function makeFakeHost(session: Session) {
  const blackboard = new Map<string, unknown>();
  const injected: Array<{ text: string; nodeId?: string; label?: string }> = [];
  const startTurnCalls: Array<Record<string, unknown>> = [];
  let resetBudgetCount = 0;

  const host = {
    session,
    startTurn: async (args: Record<string, unknown>) => {
      startTurnCalls.push(args);
      session.status = "running";
      return "ok" as const;
    },
    appendWorkflowUserPrompt: async (args: {
      text: string;
      nodeId?: string;
      label?: string;
    }) => {
      injected.push(args);
    },
    resetTurnBudgets: () => {
      resetBudgetCount += 1;
    },
    blackboardGet: (key: string) => blackboard.get(key),
    blackboardSet: (key: string, value: unknown) => {
      if (value === null || value === undefined) {
        blackboard.delete(key);
      } else {
        blackboard.set(key, structuredClone(value));
      }
      return { ok: true as const };
    },
    getCounters: () => ({ modelIterations: 0, totalTokens: 0 }),
    emit: () => {},
    emitError: () => {},
    finish: async (status: Session["status"], progressText: string, _reason: string, modelIterations: number) => {
      const effective = session.pendingUserAsk ? "paused" : status;
      session.status = effective;
      session.progressText = progressText;
      return { status: effective, modelIterations };
    },
    dispose: () => {},
  } as unknown as TurnHost;

  return {
    host,
    blackboard,
    injected,
    startTurnCalls,
    getResetBudgetCount: () => resetBudgetCount,
  };
}

function makeFakeTurnInput(
  session: Session,
  overrides: Partial<RunAgentTurnInput> = {},
): RunAgentTurnInput {
  return {
    session,
    userText: "should be stripped",
    client: {
      baseUrl: "http://localhost:11434/v1",
      apiKey: "test",
      model: "test-model",
    },
    gate: {
      fullPermissionsEnabled: true,
      enableFullPermissions: () => {},
      requestConfirmation: async () => true,
      requestUserAsk: async () => null,
    },
    createId: () => "id-1",
    ...overrides,
  };
}

describe("workflow FSM graph validation and diagnostics", () => {
  const registry = createDefaultActionRegistry();

  it("accepts the default workflow graph config", () => {
    const config = createDefaultWorkflowGraphConfig();
    assert.equal(config.kind, "workflow");
    assert.doesNotThrow(() => validateFSMGraphConfig(config, registry));
    const report = analyzeGraph(config);
    assert.equal(report.valid, true, JSON.stringify(report.issues));
  });

  it("rejects NodeActionInjectUserPrompt in interactive graphs", () => {
    const config: FSMGraphConfig = {
      version: 2,
      kind: "interactive",
      entryNodeId: "start",
      terminalNodeId: "end",
      nodes: [
        { id: "start", actions: [{ type: "NodeActionStartTurn" }] },
        {
          id: "step",
          actions: [{ type: "NodeActionInjectUserPrompt", params: { text: "Hello" } }],
        },
        { id: "end", actions: [{ type: "NodeActionFinishIdle" }] },
      ],
      edges: [
        { from: "start", to: "step", type: "EdgeAlways" },
        { from: "step", to: "end", type: "EdgeAlways" },
      ],
    };
    assert.throws(
      () => validateFSMGraphConfig(config, registry),
      (err: unknown) =>
        err instanceof FSMConfigError &&
        err.code === "WORKFLOW_ACTION_IN_INTERACTIVE_GRAPH",
    );
    const report = analyzeGraph(config);
    assert.ok(
      report.issues.some((i) => i.code === "WORKFLOW_ACTION_IN_INTERACTIVE_GRAPH"),
    );
  });

  it("rejects NodeActionApplyControlIntent in workflow graphs", () => {
    const config: FSMGraphConfig = {
      version: 2,
      kind: "workflow",
      entryNodeId: "start",
      terminalNodeId: "end",
      nodes: [
        { id: "start", actions: [{ type: "NodeActionStartTurn" }] },
        {
          id: "step",
          pins: [{ name: "discard" }, { name: "reject" }, { name: "approve" }],
          actions: [
            { type: "NodeActionInjectUserPrompt", params: { text: "Run" } },
            {
              type: "NodeActionApplyControlIntent",
              params: { onDiscarded: "discard", onRejected: "reject", onApproved: "approve" },
            },
          ],
        },
        { id: "end", actions: [{ type: "NodeActionFinishIdle" }] },
      ],
      edges: [
        { from: "start", to: "step", type: "EdgeAlways" },
        { from: "step", to: "end", type: "EdgeAlways" },
      ],
    };
    assert.throws(
      () => validateFSMGraphConfig(config, registry),
      (err: unknown) =>
        err instanceof FSMConfigError &&
        err.code === "INTERACTIVE_ACTION_IN_WORKFLOW_GRAPH",
    );
    const report = analyzeGraph(config);
    assert.ok(
      report.issues.some((i) => i.code === "INTERACTIVE_ACTION_IN_WORKFLOW_GRAPH"),
    );
  });

  it("requires a reachable NodeActionInjectUserPrompt when a workflow calls a model", () => {
    const config: FSMGraphConfig = {
      version: 2,
      kind: "workflow",
      entryNodeId: "start",
      terminalNodeId: "end",
      nodes: [
        { id: "start", actions: [{ type: "NodeActionStartTurn" }] },
        {
          id: "agent",
          actions: [{ type: "NodeActionCallModel" }],
        },
        { id: "end", actions: [{ type: "NodeActionFinishIdle" }] },
      ],
      edges: [
        { from: "start", to: "agent", type: "EdgeAlways" },
        { from: "agent", to: "end", type: "EdgeAlways" },
      ],
    };
    assert.throws(
      () => validateFSMGraphConfig(config, registry),
      (err: unknown) =>
        err instanceof FSMConfigError &&
        err.code === "WORKFLOW_MISSING_USER_PROMPT",
    );
  });

  it("warns when a self-loop workflow node injects a prompt on every visit", () => {
    const config: FSMGraphConfig = {
      version: 2,
      kind: "workflow",
      entryNodeId: "start",
      terminalNodeId: "end",
      nodes: [
        { id: "start", actions: [{ type: "NodeActionStartTurn" }] },
        {
          id: "step",
          selfLoop: true,
          actions: [
            {
              type: "NodeActionInjectUserPrompt",
              params: { text: "Loop step", timing: "everyVisit" },
            },
          ],
        },
        { id: "end", actions: [{ type: "NodeActionFinishIdle" }] },
      ],
      edges: [
        { from: "start", to: "step", type: "EdgeAlways" },
        { from: "step", to: "end", type: "EdgeAlways" },
      ],
    };
    const report = analyzeGraph(config);
    assert.ok(
      report.issues.some(
        (i) => i.code === "WORKFLOW_PROMPT_INJECT_EVERY_VISIT" && i.severity === "warning",
      ),
    );
  });
});

describe("NodeActionInjectUserPrompt timing and workflow checkpoint resume", () => {
  it("handles onEnter self-loop skipping, re-entry from another node, oncePerRun, everyVisit, and resetBudgets", async () => {
    const session = makeMinimalSession();
    const fake = makeFakeHost(session);
    const registry = createDefaultActionRegistry();
    let visits = 0;

    class TestCounterAction extends NodeActionStubBase {
      readonly type = "TestCounter";
      async Exec({ nodeContext }: { nodeContext: Record<string, unknown> }) {
        visits += 1;
        nodeContext.routeTarget =
          visits === 1 ? "stay" : visits === 2 ? "bounce" : "done";
        return { status: "continue" as const };
      }
    }
    registry.registerAction("TestCounter", () => new TestCounterAction({}));

    const config: FSMGraphConfig = {
      version: 2,
      kind: "workflow",
      entryNodeId: "step_a",
      terminalNodeId: "end",
      nodes: [
        {
          id: "step_a",
          name: "Step A",
          selfLoop: true,
          actions: [
            {
              type: "NodeActionInjectUserPrompt",
              params: { text: "Enter prompt", timing: "onEnter", resetBudgets: true },
            },
            {
              type: "NodeActionInjectUserPrompt",
              params: { text: "Once prompt", timing: "oncePerRun" },
            },
            {
              type: "NodeActionInjectUserPrompt",
              params: { text: "Every prompt", timing: "everyVisit" },
            },
            { type: "TestCounter" },
          ],
        },
        { id: "step_b", name: "Step B", actions: [] },
        { id: "end", name: "End", actions: [] },
      ],
      edges: [
        {
          from: "step_a",
          to: "step_a",
          type: "EdgeWhen",
          params: { source: "node", turnKey: "routeTarget", equals: "stay" },
        },
        {
          from: "step_a",
          to: "step_b",
          type: "EdgeWhen",
          params: { source: "node", turnKey: "routeTarget", equals: "bounce" },
        },
        {
          from: "step_a",
          to: "end",
          type: "EdgeWhen",
          params: { source: "node", turnKey: "routeTarget", equals: "done" },
        },
        { from: "step_b", to: "step_a", type: "EdgeAlways" },
      ],
    };

    const result = await FSMGraph.run(config, {}, {
      registries: registry,
      host: fake.host,
    });
    assert.equal(result.reason, "end_node");

    const texts = fake.injected.map((item) => item.text);
    // Visit 1 (initial enter): Enter, Once, Every
    // Visit 2 (self-loop): Every only
    // Visit 3 (from step_b): Enter, Every
    assert.deepEqual(texts, [
      "Enter prompt",
      "Once prompt",
      "Every prompt",
      "Every prompt",
      "Enter prompt",
      "Every prompt",
    ]);
    assert.equal(fake.getResetBudgetCount(), 2);
  });

  it("saves checkpoint on pendingUserAsk and resumes on the interrupted node without duplicating the step prompt", async () => {
    const session = makeMinimalSession();
    const fake = makeFakeHost(session);

    const config: FSMGraphConfig = {
      version: 2,
      id: "wf-resume",
      kind: "workflow",
      entryNodeId: "start",
      terminalNodeId: "end",
      nodes: [
        { id: "start", name: "Start", actions: [{ type: "NodeActionStartTurn" }] },
        {
          id: "ask_step",
          name: "Clarify",
          actions: [
            {
              type: "NodeActionInjectUserPrompt",
              params: { text: "Ask the user for deployment target.", timing: "onEnter" },
            },
            { type: "NodeActionFinishIdle" },
          ],
        },
        { id: "end", name: "End", actions: [{ type: "NodeActionFinishIdle" }] },
      ],
      edges: [
        { from: "start", to: "ask_step", type: "EdgeAlways" },
        { from: "ask_step", to: "end", type: "EdgeAlways" },
      ],
    };

    // Simulate the turn ending while waiting for ask_user response
    session.pendingUserAsk = {
      requestId: "req-1",
      toolCallId: "tc-1",
      assistantMessageId: "asst-1",
      question: "Target env?",
      options: ["staging"],
      allowCustom: false,
      allowMultiple: false,
      remainingToolCallIds: [],
      runMode: "custom",
      fullPermissions: true,
      autoSkillSummarize: false,
      createdAt: Date.now(),
    };

    const workflow = new FsmGraphWorkflow({ mode: "react", graphConfig: config });
    await workflow.run(fake.host, makeFakeTurnInput(session, { fsmGraphId: "wf-resume" }));

    assert.equal(fake.injected.length, 1);
    assert.equal(fake.startTurnCalls.length, 1);
    assert.equal(fake.startTurnCalls[0]?.suppressUserMessage, true);
    assert.equal(fake.startTurnCalls[0]?.userText, "");
    const saved = fake.blackboard.get(WORKFLOW_CHECKPOINT_BLACKBOARD_KEY) as {
      nodeId: string;
      graphId?: string;
    };
    assert.equal(saved?.nodeId, "ask_step");

    // Resume after user answers: should jump directly into ask_step without re-injecting its prompt and clear checkpoint
    session.pendingUserAsk = null;
    await workflow.run(
      fake.host,
      makeFakeTurnInput(session, {
        fsmGraphId: "wf-resume",
        resumeAfterUserAsk: true,
        resumeToolBatch: { assistantMessageId: "asst-1", toolCallIds: ["tc-1"] },
      }),
    );

    assert.equal(fake.injected.length, 1);
    assert.equal(fake.startTurnCalls.length, 2);
    assert.deepEqual(fake.startTurnCalls[1]?.resumeToolBatch, {
      assistantMessageId: "asst-1",
      toolCallIds: ["tc-1"],
    });
    assert.equal(fake.blackboard.has(WORKFLOW_CHECKPOINT_BLACKBOARD_KEY), false);
  });

  it("round-trips workflow step markers and optional labels on user messages", () => {
    const parts: Session["messages"][number]["parts"] = [
      { type: "text", text: "Run checks" },
    ];
    markPartsAsWorkflowStep(parts, "Run Tests");
    const message = {
      id: "m-1",
      role: "user" as const,
      createdAt: 1,
      parts,
    };
    assert.equal(isWorkflowStepMessage(message), true);
    assert.equal(getWorkflowStepLabel(parts), "Run Tests");
  });
});

describe("ephemeral FSM graph authoring context", () => {
  it("stays isolated from saved graphs and visible drafts while preserving workflow kind", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jellybot-ephemeral-fsm-"));
    try {
      configureFsmGraphsRoot(dir);
      const record = createNewGraphRecord("Release Flow", { kind: "workflow" });
      const synced = await syncEphemeralGraphContext({
        record,
        workspacePath: dir,
      });

      assert.equal((await listFsmGraphs()).length, 0);
      assert.equal((await listGraphDrafts()).length, 0);

      const loaded = await readEphemeralGraphContext(synced.contextId);
      assert.equal(loaded.record.config.kind, "workflow");
      assert.equal(loaded.validation.valid, true);

      const resynced = await syncEphemeralGraphContext({
        contextId: synced.contextId,
        record: { ...record, name: "Release Flow v2" },
        workspacePath: dir,
      });
      assert.equal(resynced.contextId, synced.contextId);
      assert.equal(resynced.revision, synced.revision + 1);

      await disposeEphemeralGraphContext(synced.contextId);
      await assert.rejects(() => readEphemeralGraphContext(synced.contextId));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("computes added, removed, and net node/edge counts for editor AI diffs", () => {
    const prev: FSMGraphConfig = {
      version: 2,
      kind: "workflow",
      entryNodeId: "start",
      terminalNodeId: "end",
      nodes: [{ id: "start" }, { id: "review" }, { id: "end" }],
      edges: [
        { from: "start", to: "review", type: "EdgeAlways" },
        { from: "review", to: "end", type: "EdgeAlways" },
      ],
    };
    const next: FSMGraphConfig = {
      ...prev,
      nodes: [{ id: "start" }, { id: "test" }, { id: "review" }, { id: "end" }],
      edges: [
        { from: "start", to: "test", type: "EdgeAlways" },
        { from: "test", to: "review", type: "EdgeAlways" },
        { from: "review", to: "end", type: "EdgeAlways" },
      ],
    };
    const diff = computeFsmEditorDiff(prev, next);
    assert.deepEqual(diff.addedNodeIds, ["test"]);
    assert.deepEqual(diff.removedNodeIds, []);
    assert.deepEqual(diff.addedEdges, ["start->test", "test->review"]);
    assert.deepEqual(diff.removedEdges, ["start->review"]);
    assert.equal(diff.netNodes, 1);
    assert.equal(diff.netEdges, 1);
  });

  it("exposes all four fsm_graph_* tools, applies edits in memory, detects no-op turns, and sanitizes technical summaries", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jellybot-editor-ai-"));
    try {
      configureFsmGraphsRoot(dir);
      configureUserMemoryRoot(dir);
      const registry = createDefaultActionRegistry();
      const editorConfig = createEditorAssistantGraphConfig();
      assert.doesNotThrow(() => validateFSMGraphConfig(editorConfig, registry));

      const seenToolNames: string[][] = [];
      const streamEvents: Array<{ kind: string; status?: string; channel?: string }> = [];
      let callCount = 0;
      const assistant = createFsmEditorAssistant({
        appDataRoot: dir,
        getWorkspacePath: async () => dir,
        resolveClient: async () => ({
          providerId: "test",
          baseUrl: "http://127.0.0.1:9/v1",
          apiKey: "test",
          model: "test-model",
        }),
        onStream: (payload) => {
          streamEvents.push(
            payload.kind === "delta"
              ? { kind: payload.kind, channel: payload.channel }
              : { kind: payload.kind, status: payload.status },
          );
        },
        streamChat: async function* (_client, options) {
          const names = (options.tools ?? [])
            .map((tool) => tool.function.name)
            .sort();
          seenToolNames.push(names);
          callCount += 1;

          if (callCount === 1) {
            const addArgs = {
              operation: "add",
              contextId: "ignored-and-overridden",
              expectedRevision: 0,
              nodeId: "run_tests",
              name: "运行测试",
            };
            const metaArgs = {
              operation: "set_meta",
              contextId: "ignored-and-overridden",
              expectedRevision: 1,
              color: "#34d399",
            };
            yield {
              type: "tool_call",
              id: "tc-add-node",
              name: "fsm_graph_node",
              arguments: addArgs,
              argumentsRaw: JSON.stringify(addArgs),
            };
            yield {
              type: "tool_call",
              id: "tc-set-color",
              name: "fsm_graph_context",
              arguments: metaArgs,
              argumentsRaw: JSON.stringify(metaArgs),
            };
            return;
          }

          if (callCount === 2) {
            yield {
              type: "text_delta",
              text: "Added `run_tests` with NodeActionRunShell (command: \"npm test\", onError: \"continue\") and EdgeWhen { source: \"node\", turnKey: \"shellExitCode\" }.",
            };
            return;
          }

          yield {
            type: "text_delta",
            text: "请告诉我具体需要哪几个步骤。",
          };
        },
      });

      try {
        const record = createNewGraphRecord("CI Flow", { kind: "workflow" });
        const edited = await assistant.edit({
          editorSessionId: "editor-1",
          graphId: record.id,
          record,
          prompt: "帮我加一个运行测试步骤",
        });

        assert.equal(edited.status, "ok");
        assert.equal(edited.changed, true);
        assert.deepEqual(seenToolNames[0], [
          "ask_user",
          "fsm_graph_action",
          "fsm_graph_connection",
          "fsm_graph_context",
          "fsm_graph_node",
          "read_knowledge",
          "search_knowledge",
        ]);
        assert.ok(edited.record.config.nodes.some((node) => node.id === "run_tests"));
        assert.equal(edited.record.color, "#34d399");
        assert.equal(edited.summary, "已新增「运行测试」。");
        assert.equal((await listFsmGraphs()).length, 0);

        const transcript = assistant.getTranscript("editor-1");
        assert.equal(transcript.status, "idle");
        const firstUserText = transcript.messages
          .find((m) => m.role === "user")
          ?.parts.find((p) => p.type === "text");
        assert.equal(
          firstUserText && "text" in firstUserText ? firstUserText.text : "",
          "帮我加一个运行测试步骤",
        );
        assert.ok(
          transcript.messages.some((m) =>
            m.parts.some((p) => p.type === "tool_call" && p.name === "fsm_graph_node"),
          ),
        );
        assert.ok(streamEvents.some((e) => e.kind === "snapshot" && e.status === "running"));
        assert.ok(streamEvents.some((e) => e.kind === "delta" && e.channel === "text"));
        assert.ok(streamEvents.some((e) => e.kind === "snapshot" && e.status === "idle"));

        const noop = await assistant.edit({
          editorSessionId: "editor-1",
          graphId: record.id,
          record: edited.record,
          prompt: "再帮我优化一下",
        });
        assert.equal(noop.status, "ok");
        assert.equal(noop.changed, false);
        assert.equal(noop.summary, "请告诉我具体需要哪几个步骤。");
      } finally {
        await assistant.disposeAll();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps concise plain-language summaries untouched and replaces verbose param dumps", () => {
    const prev: FSMGraphConfig = {
      version: 2,
      kind: "workflow",
      entryNodeId: "start",
      terminalNodeId: "end",
      nodes: [{ id: "start" }, { id: "end" }],
      edges: [{ from: "start", to: "end", type: "EdgeAlways" }],
    };
    const next: FSMGraphConfig = {
      ...prev,
      nodes: [
        { id: "start" },
        { id: "fetch", name: "Fetch PR" },
        { id: "review", name: "Review diff" },
        { id: "end" },
      ],
      edges: [
        { from: "start", to: "fetch", type: "EdgeAlways" },
        { from: "fetch", to: "review", type: "EdgeAlways" },
        { from: "review", to: "end", type: "EdgeAlways" },
      ],
    };
    const diff = computeFsmEditorDiff(prev, next);

    assert.equal(
      sanitizeAssistantSummary({
        rawText: "已添加拉取 PR 和代码审查两个步骤。",
        userPrompt: "帮我建一个审查工作流",
        prevConfig: prev,
        nextConfig: next,
        diff,
        changed: true,
      }),
      "已添加拉取 PR 和代码审查两个步骤。",
    );

    assert.equal(
      sanitizeAssistantSummary({
        rawText: "Updated contextId=abc expectedRevision=4 start->fetch->review->end.",
        userPrompt: "Build a review workflow",
        prevConfig: prev,
        nextConfig: next,
        diff,
        changed: true,
      }),
      "Added Fetch PR and Review diff and updated connections.",
    );
  });

  it("forwards workspace context and compaction settings to runAgentTurn and falls back to defaults when unset", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jellybot-editor-ai-settings-"));
    try {
      configureFsmGraphsRoot(dir);
      configureSettingsRoot(null);
      const captured: RunAgentTurnInput[] = [];
      const assistant = createFsmEditorAssistant({
        appDataRoot: dir,
        getWorkspacePath: async () => join(dir, "workspace"),
        resolveClient: async () => ({
          providerId: "test",
          baseUrl: "http://127.0.0.1:9/v1",
          apiKey: "test",
          model: "test-model",
        }),
        runAgentTurn: async (turnInput) => {
          captured.push(turnInput);
          return { status: "idle", modelIterations: 1 };
        },
      });

      try {
        const record = createNewGraphRecord("Settings Flow", { kind: "interactive" });
        await assistant.edit({
          editorSessionId: "editor-settings",
          graphId: record.id,
          record,
          prompt: "检查当前图",
        });

        assert.equal(captured.length, 1);
        assert.equal(captured[0]!.unlimitedTurnBudgets, true);
        assert.equal(captured[0]!.contextLimitTokens, DEFAULT_CONTEXT_LIMIT_TOKENS);
        assert.equal(captured[0]!.compactTriggerRatio, DEFAULT_COMPACT_TRIGGER_RATIO);
        assert.equal(
          captured[0]!.iterationProtectRawIterationCount,
          DEFAULT_ITERATION_PROTECT_RAW_ITERATION_COUNT,
        );
        assert.equal(
          captured[0]!.iterationProtectTokenRatio,
          DEFAULT_ITERATION_PROTECT_TOKEN_RATIO,
        );

        await writeFile(
          join(dir, WORKSPACE_SETTINGS_FILE),
          JSON.stringify({
            providers: [
              {
                id: "test",
                name: "Test",
                baseUrl: "http://127.0.0.1:9/v1",
                modelId: "test-model",
              },
            ],
            activeProviderId: "test",
            contextLimitTokens: 256_000,
            compactTriggerRatio: 0.75,
            iterationProtectRawIterationCount: 12,
            iterationProtectTokenRatio: 0.35,
          }),
          "utf8",
        );

        await assistant.edit({
          editorSessionId: "editor-settings",
          graphId: record.id,
          record,
          prompt: "再次检查当前图",
        });

        assert.equal(captured.length, 2);
        assert.equal(captured[1]!.unlimitedTurnBudgets, true);
        assert.equal(captured[1]!.contextLimitTokens, 256_000);
        assert.equal(captured[1]!.compactTriggerRatio, 0.75);
        assert.equal(captured[1]!.iterationProtectRawIterationCount, 12);
        assert.equal(captured[1]!.iterationProtectTokenRatio, 0.35);
      } finally {
        await assistant.disposeAll();
      }
    } finally {
      configureSettingsRoot(null);
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("exposes ask_user interactively through stream snapshots, transcript, respondUserAsk, and cancel", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jellybot-editor-ai-ask-"));
    try {
      configureFsmGraphsRoot(join(dir, "graphs"));
      configureUserMemoryRoot(join(dir, "memory"));
      configureSettingsRoot(dir);
      const record = createNewGraphRecord("Interactive Ask Graph", { kind: "workflow" });
      const snapshots: Array<{
        status: string;
        pendingAsks?: Array<{ requestId: string; toolCallId: string; question: string; options: string[] }>;
      }> = [];
      const resolvedAnswers: Array<unknown> = [];
      let capturedHeadless: boolean | undefined;
      let capturedAllowsAskUser = false;
      let mode: "answer" | "cancel" = "answer";
      let notifyAskStarted: (() => void) | null = null;

      const assistant = createFsmEditorAssistant({
        appDataRoot: dir,
        getWorkspacePath: async () => dir,
        resolveClient: async () => ({
          providerId: "test",
          baseUrl: "http://127.0.0.1:9/v1",
          apiKey: "local",
          model: "test-model",
        }),
        onStream: (payload) => {
          if (payload.kind === "snapshot") {
            snapshots.push({
              status: payload.status,
              ...(payload.pendingAsks ? { pendingAsks: payload.pendingAsks } : {}),
            });
          }
        },
        runAgentTurn: async (input) => {
          capturedHeadless = input.gate.headless;
          capturedAllowsAskUser = input.toolPredicate?.("ask_user") === true;
          const toolCallId = mode === "answer" ? "tc-ask-1" : "tc-ask-2";
          input.session.messages.push({
            id: `m-${toolCallId}`,
            role: "assistant",
            createdAt: Date.now(),
            parts: [
              {
                type: "tool_call",
                id: toolCallId,
                name: "ask_user",
                status: "running",
                arguments: { question: "Include approval step?", options: ["Yes", "No"] },
                argumentsRaw: "{}",
              },
            ],
          });
          const askPromise = input.gate.requestUserAsk({
            toolCallId,
            question: "Include approval step?",
            options: ["Yes", "No"],
            allowCustom: true,
            allowMultiple: false,
          });
          notifyAskStarted?.();
          const answer = await askPromise;
          resolvedAnswers.push(answer);
          if (input.signal?.aborted) {
            input.session.status = "cancelled";
            return { status: "cancelled", modelIterations: 1 };
          }
          input.session.status = "idle";
          return { status: "idle", modelIterations: 1 };
        },
      });

      try {
        const firstAskReady = new Promise<void>((resolve) => {
          notifyAskStarted = resolve;
        });
        const editPromise = assistant.edit({
          editorSessionId: "editor-ask",
          graphId: record.id,
          record,
          prompt: "搭建部署流程",
        });
        await firstAskReady;

        assert.notEqual(capturedHeadless, true);
        assert.equal(capturedAllowsAskUser, true);
        const transcript = assistant.getTranscript("editor-ask");
        assert.equal(transcript.pendingAsks?.length, 1);
        const requestId = transcript.pendingAsks![0]!.requestId;
        assert.equal(transcript.pendingAsks![0]!.toolCallId, "tc-ask-1");
        assert.equal(
          snapshots.some((snap) => snap.pendingAsks?.[0]?.requestId === requestId),
          true,
        );

        assert.equal(
          assistant.respondUserAsk({ requestId, selected: "Yes", custom: false, comment: "Before prod" }),
          true,
        );
        assert.equal(assistant.respondUserAsk({ requestId, selected: "No", custom: false }), false);

        const result = await editPromise;
        assert.equal(result.status, "ok");
        assert.deepEqual(resolvedAnswers[0], {
          selected: "Yes",
          custom: false,
          comment: "Before prod",
        });
        assert.equal(assistant.getTranscript("editor-ask").pendingAsks, undefined);

        mode = "cancel";
        const secondAskReady = new Promise<void>((resolve) => {
          notifyAskStarted = resolve;
        });
        const cancelledPromise = assistant.edit({
          editorSessionId: "editor-ask",
          graphId: record.id,
          record,
          prompt: "再加一个分支",
        });
        await secondAskReady;
        assert.equal(assistant.getTranscript("editor-ask").pendingAsks?.length, 1);
        assistant.cancel("editor-ask");
        const cancelResult = await cancelledPromise;
        assert.equal(cancelResult.status, "cancelled");
        assert.equal(resolvedAnswers[1], null);
        assert.equal(assistant.getTranscript("editor-ask").pendingAsks, undefined);
      } finally {
        await assistant.disposeAll();
      }
    } finally {
      configureSettingsRoot(null);
      await rm(dir, { recursive: true, force: true });
    }
  });
});
