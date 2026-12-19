import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FsmGraphWorkflow } from "../workflow/FsmGraphWorkflow.js";
import { createReactGraphConfig } from "./configs/sampleGraphs.js";
import { createDefaultActionRegistry } from "./actions/createDefaultActionRegistry.js";
import { FSMGraph } from "./FSMGraph.js";
import { resolveCustomFsmGraphForTurn } from "./graphLibrary/manager.js";
import type { FsmGraphLibraryRecord } from "./graphLibrary/types.js";
import type { FSMGraphConfig } from "./types.js";
import { createFSMGraphConfig } from "./types.js";
import { createTurnHost } from "../turnHost/createTurnHost.js";
import { makeSession, makeTurnInput } from "./__testing__/graphScenariosFixtures.js";

describe("FsmGraphWorkflow custom config", () => {
  it("runs a v1 configured graph through the compatibility boundary", async () => {
    const session = makeSession();
    const input = makeTurnInput(session);
    const config = { ...createFSMGraphConfig({
      entryNodeId: "review", nodes: [
        { id: "review", actions: [{ type: "NodeActionBumpReplanCount" }] }, { id: "end" },
      ], edges: [{ from: "review", to: "end", type: "EdgeAlways" }],
    }), version: 1 as const };
    const workflow = new FsmGraphWorkflow({ mode: "ask", graphConfig: config });
    const host = createTurnHost({ ...input, runChildTurn: async () => { throw new Error("unexpected child turn"); } });
    assert.deepEqual(await workflow.run(host, input), { status: "idle", modelIterations: 0 });
    assert.equal(config.nodes[0]!.actions![0]!.type, "NodeActionBumpReplanCount");
  });
  it("runs an explicit graphConfig to end (ignores mode builtin)", async () => {
    const config = createReactGraphConfig();
    const workflow = new FsmGraphWorkflow({
      mode: "ask",
      graphConfig: config,
    });
    assert.equal(workflow.mode, "ask");
    const result = await FSMGraph.run(config, {}, {
      registries: createDefaultActionRegistry(),
    });
    assert.equal(result.reason, "end_node");
  });

  it("forwards fsm_node telemetry on normal turns and suppresses it on subagent turns", async () => {
    const config = createFSMGraphConfig({
      entryNodeId: "start",
      nodes: [{ id: "start" }, { id: "end" }],
      edges: [{ from: "start", to: "end", type: "EdgeAlways" }],
    });

    const normalEvents: unknown[] = [];
    const normalSession = makeSession();
    const normalInput = makeTurnInput(normalSession, {
      onEvent: (event: { type: string }) => {
        if (event.type === "fsm_node") normalEvents.push(event);
      },
    });
    const normalHost = createTurnHost({
      ...normalInput,
      runChildTurn: async () => {
        throw new Error("unexpected child turn");
      },
    });
    try {
      await new FsmGraphWorkflow({ mode: "ask", graphConfig: config }).run(
        normalHost,
        normalInput,
      );
      assert.equal(normalEvents.length, 2);
    } finally {
      normalHost.dispose();
    }

    const subagentEvents: unknown[] = [];
    const subagentSession = makeSession();
    const subagentInput = makeTurnInput(subagentSession, {
      isSubagentTurn: true,
      onEvent: (event: { type: string }) => {
        if (event.type === "fsm_node") subagentEvents.push(event);
      },
    });
    const subagentHost = createTurnHost({
      ...subagentInput,
      runChildTurn: async () => {
        throw new Error("unexpected child turn");
      },
    });
    try {
      await new FsmGraphWorkflow({ mode: "subagent", graphConfig: config }).run(
        subagentHost,
        subagentInput,
      );
      assert.deepEqual(subagentEvents, []);
    } finally {
      subagentHost.dispose();
    }
  });

  it("resolves session phase and incomplete plan state for EdgeWhen source=session", async () => {
    const config = createFSMGraphConfig({
      entryNodeId: "start",
      nodes: [
        { id: "start" },
        { id: "executor" },
        { id: "end" },
      ],
      edges: [
        {
          from: "start",
          to: "executor",
          type: "EdgeWhen",
          params: {
            source: "session",
            turnKey: "phase",
            equals: "executing",
            requireIncompletePlan: true,
          },
        },
        { from: "executor", to: "end", type: "EdgeAlways" },
      ],
    });
    const session = makeSession({
      phase: "executing",
      plan: {
        id: "p1",
        title: "Plan",
        status: "active",
        steps: [{ id: "s1", title: "Step 1", status: "pending" }],
        createdAt: 1,
        updatedAt: 1,
        createToolCallId: "tc-plan",
      },
    });
    const visited: string[] = [];
    const input = makeTurnInput(session, {
      onEvent: (event: { type: string; nodeId?: string }) => {
        if (event.type === "fsm_node" && event.nodeId) visited.push(event.nodeId);
      },
    });
    const host = createTurnHost({
      ...input,
      runChildTurn: async () => {
        throw new Error("unexpected child turn");
      },
    });
    try {
      const outcome = await new FsmGraphWorkflow({
        mode: "plan_execute",
        graphConfig: config,
      }).run(host, input);
      assert.equal(outcome.status, "idle");
      assert.deepEqual(visited, ["start", "executor", "end"]);
    } finally {
      host.dispose();
    }
  });
});

describe("resolveCustomFsmGraphForTurn", () => {
  const validConfig = (): FSMGraphConfig => createReactGraphConfig();

  it("rejects missing graph id", async () => {
    await assert.rejects(
      () => resolveCustomFsmGraphForTurn(null, async () => null),
      /requires a saved FSM graph/,
    );
    await assert.rejects(
      () => resolveCustomFsmGraphForTurn("   ", async () => null),
      /requires a saved FSM graph/,
    );
  });

  it("rejects unknown graph id", async () => {
    await assert.rejects(
      () =>
        resolveCustomFsmGraphForTurn("missing-id", async () => null),
      /Custom FSM graph not found: missing-id/,
    );
  });

  it("returns validated config for a known graph", async () => {
    const config = validConfig();
    const record: FsmGraphLibraryRecord = {
      id: "g1",
      name: "Test",
      createdAt: 1,
      updatedAt: 1,
      config,
      origin: "user",
      enabled: true,
    };
    const resolved = await resolveCustomFsmGraphForTurn("g1", async (id) => {
      assert.equal(id, "g1");
      return record;
    });
    assert.equal(resolved.id, "g1");
    assert.ok(resolved.config.nodes.length > 0);
  });
});
