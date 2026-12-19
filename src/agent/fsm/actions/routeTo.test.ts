import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NodeActionRouteTo } from "./NodeActionRouteTo.js";
import { NodeActionEmitRouteEvent } from "./NodeActionEmitRouteEvent.js";
import { NodeActionCheckPlan } from "./NodeActionCheckPlan.js";
import {
  BARE_REPLY_NUDGE_KEY,
  BARE_REPLY_RETRIES_KEY,
  readBareReplyNudge,
} from "./routeAfterCommon.js";

describe("NodeActionRouteTo event subscription", () => {
  it("maps routeEvent to pin via routes", async () => {
    const action = new NodeActionRouteTo({
      routes: {
        stay: "analyser",
        leave: "skill_reflect_gate",
        direct: "agent",
      },
    });
    const result = await action.Exec({
      turnContext: {},
      nodeContext: {
        routeEvent: "direct",
        routeEventSource: "fsm_route",
        toolsRan: true,
      },
    });
    assert.equal(result.status, "continue");
    assert.equal(result.nodeContextPatch?.routeTarget, "agent");
  });

  it("falls back to stay when tools ran and no event", async () => {
    const action = new NodeActionRouteTo({
      routes: { stay: "agent", leave: "skill_reflect_gate" },
    });
    const result = await action.Exec({
      turnContext: {},
      nodeContext: { toolsRan: true },
    });
    assert.equal(result.nodeContextPatch?.routeTarget, "agent");
  });

  it("falls back to leave when no tools", async () => {
    const action = new NodeActionRouteTo({
      routes: { stay: "agent", leave: "skill_reflect_gate" },
    });
    const result = await action.Exec({
      turnContext: {},
      nodeContext: {},
    });
    assert.equal(result.nodeContextPatch?.routeTarget, "skill_reflect_gate");
  });

  it("falls back to stay when the round was interrupted (roundInterrupted)", async () => {
    const action = new NodeActionRouteTo({
      routes: { stay: "agent", leave: "skill_reflect_gate" },
    });
    const result = await action.Exec({
      turnContext: {},
      nodeContext: { roundInterrupted: true },
    });
    assert.equal(result.nodeContextPatch?.routeTarget, "agent");
  });

  it("an interrupt takes precedence over a plan or tool route event", async () => {
    const action = new NodeActionRouteTo({
      routes: { stay: "agent", leave: "end", plan: "planner" },
    });
    const result = await action.Exec({
      turnContext: {},
      nodeContext: { roundInterrupted: true, routeEvent: "plan" },
    });
    assert.equal(result.nodeContextPatch?.routeTarget, "agent");
  });

  it("a prompt queued after stream completion stays for the boundary drain", async () => {
    const action = new NodeActionRouteTo({
      routes: { stay: "agent", leave: "end" },
    });
    const result = await action.Exec({
      turnContext: {},
      nodeContext: {},
      host: { hasPendingSteer: () => true } as never,
    });
    assert.equal(result.nodeContextPatch?.routeTarget, "agent");
  });

  it("stays instead of halting when an fsm_route event is unbound", async () => {
    const action = new NodeActionRouteTo({
      routes: { stay: "analyser", leave: "skill_reflect_gate" },
    });
    const result = await action.Exec({
      turnContext: {},
      nodeContext: {
        routeEvent: "direct",
        routeEventSource: "fsm_route",
        toolsRan: true,
      },
    });
    assert.equal(result.status, "continue");
    assert.equal(result.nodeContextPatch?.routeTarget, "analyser");
  });

  it("reports the routes it binds for fsm_route validation", () => {
    const action = new NodeActionRouteTo({
      routes: { stay: "analyser", leave: "skill_reflect_gate", plan: "plan_writer" },
    });
    assert.deepEqual(action.declaredRouteEvents(), ["stay", "leave", "plan"]);
  });

  it("preserves DetectStepClaim routeTarget", async () => {
    const action = new NodeActionRouteTo({
      routes: { stay: "executor", leave: "skill_reflect_gate" },
    });
    const result = await action.Exec({
      turnContext: {},
      nodeContext: {
        stepClaimed: true,
        routeTarget: "execution_validator",
      },
    });
    assert.equal(result.status, "continue");
    assert.equal(result.nodeContextPatch, undefined);
  });

  it("preserves DetectStepClaim routeTarget even when a steer is pending", async () => {
    const action = new NodeActionRouteTo({
      routes: { stay: "executor", leave: "skill_reflect_gate" },
    });
    const result = await action.Exec({
      turnContext: {},
      nodeContext: {
        stepClaimed: true,
        routeTarget: "execution_validator",
      },
      host: { hasPendingSteer: () => true } as never,
    });
    assert.equal(result.status, "continue");
    assert.equal(result.nodeContextPatch, undefined);
  });

  it("uses steerEvent when configured (e.g. skill_reflector exits to done on steer/interrupt)", async () => {
    const action = new NodeActionRouteTo({
      routes: { stay: "skill_reflector", done: "end" },
      steerEvent: "done",
    });
    const result = await action.Exec({
      turnContext: {},
      nodeContext: { roundInterrupted: true },
    });
    assert.equal(result.nodeContextPatch?.routeTarget, "end");
  });
});

describe("NodeActionEmitRouteEvent routeEvent flush", () => {
  it("flushes last queue entry onto routeEvent", () => {
    const action = new NodeActionEmitRouteEvent({});
    const result = action.Exec({
      turnContext: {},
      nodeContext: {
        toolsRan: true,
        routeEventQueue: [
          { event: "doc_written", source: "tool" },
          { event: "plan", source: "fsm_route" },
        ],
      },
    });
    assert.equal(result.nodeContextPatch?.routeEvent, "plan");
    assert.equal(result.nodeContextPatch?.routeEventSource, "fsm_route");
    assert.equal(result.nodeContextPatch?.routeEventQueue, undefined);
  });

  it("clears routeEvent when queue is empty", () => {
    const action = new NodeActionEmitRouteEvent({});
    const result = action.Exec({
      turnContext: {},
      nodeContext: {
        toolsRan: true,
        routeEvent: "stale",
        routeEventQueue: [],
      },
    });
    assert.equal(result.nodeContextPatch?.routeEvent, undefined);
    assert.equal(result.nodeContextPatch?.routeEventSource, undefined);
  });
});

describe("NodeActionCheckPlan", () => {
  it("emits onIncomplete when plan has open steps and no tools", () => {
    const action = new NodeActionCheckPlan({ onIncomplete: "plan_resume" });
    const result = action.Exec({
      turnContext: {},
      nodeContext: {},
      host: {
        session: {
          plan: {
            id: "p1",
            title: "T",
            status: "active",
            steps: [
              { id: "s1", title: "A", status: "in_progress" },
              { id: "s2", title: "B", status: "pending" },
            ],
            createdAt: 1,
            updatedAt: 1,
          },
        },
      } as never,
    });
    assert.equal(result.nodeContextPatch?.routeEvent, "plan_resume");
    assert.equal(result.nodeContextPatch?.routeEventSource, "check_plan");
  });

  it("emits onComplete when plan is finished", () => {
    const action = new NodeActionCheckPlan({
      onIncomplete: "plan_resume",
      onComplete: "done",
    });
    const result = action.Exec({
      turnContext: {},
      nodeContext: {},
      host: {
        session: {
          plan: {
            id: "p1",
            title: "T",
            status: "completed",
            steps: [{ id: "s1", title: "A", status: "completed" }],
            createdAt: 1,
            updatedAt: 1,
          },
        },
      } as never,
    });
    assert.equal(result.nodeContextPatch?.routeEvent, "done");
  });

  it("skips when toolsRan and onlyWhenNoTools default", () => {
    const action = new NodeActionCheckPlan({ onIncomplete: "plan_resume" });
    const result = action.Exec({
      turnContext: {},
      nodeContext: { toolsRan: true },
      host: {
        session: {
          plan: {
            id: "p1",
            title: "T",
            status: "active",
            steps: [{ id: "s1", title: "A", status: "pending" }],
            createdAt: 1,
            updatedAt: 1,
          },
        },
      } as never,
    });
    assert.equal(result.nodeContextPatch, undefined);
  });

  it("does not overwrite an existing routeEvent", () => {
    const action = new NodeActionCheckPlan({ onIncomplete: "plan_resume" });
    const result = action.Exec({
      turnContext: {},
      nodeContext: { routeEvent: "direct" },
      host: {
        session: {
          plan: {
            id: "p1",
            title: "T",
            status: "active",
            steps: [{ id: "s1", title: "A", status: "pending" }],
            createdAt: 1,
            updatedAt: 1,
          },
        },
      } as never,
    });
    assert.equal(result.nodeContextPatch, undefined);
  });
});

describe("NodeActionRouteTo bare-reply retry safeguard", () => {
  it("retries via stay up to bareReplyMaxRetries with node-scoped nudge, then leaves", async () => {
    const action = new NodeActionRouteTo({
      routes: [
        { event: "stay", to: "plan_writer" },
        { event: "leave", to: "skill_reflect_gate" },
        { event: "doc_written", to: "plan_reviewer" },
      ],
      bareReplyMaxRetries: 2,
      bareReplyNudge: "Call write_plan_doc now.",
    });

    const turnContext: Record<string, unknown> = {};

    const first = await action.Exec({
      turnContext,
      nodeContext: {},
      nodeId: "plan_writer",
    });
    assert.equal(first.nodeContextPatch?.routeTarget, "plan_writer");
    assert.equal(first.nodeContextPatch?.routeEvent, "stay");
    Object.assign(turnContext, first.turnContextPatch);
    assert.equal(readBareReplyNudge(turnContext, "plan_writer"), "Call write_plan_doc now.");
    assert.equal(readBareReplyNudge(turnContext, "plan_reviewer"), undefined);

    const second = await action.Exec({
      turnContext,
      nodeContext: {},
      nodeId: "plan_writer",
    });
    assert.equal(second.nodeContextPatch?.routeTarget, "plan_writer");
    assert.equal(second.nodeContextPatch?.routeEvent, "stay");
    Object.assign(turnContext, second.turnContextPatch);
    assert.deepEqual(turnContext[BARE_REPLY_RETRIES_KEY], { plan_writer: 2 });

    const third = await action.Exec({
      turnContext,
      nodeContext: {},
      nodeId: "plan_writer",
    });
    assert.equal(third.nodeContextPatch?.routeTarget, "skill_reflect_gate");
    assert.equal(third.nodeContextPatch?.routeEvent, "leave");
    Object.assign(turnContext, third.turnContextPatch);
    assert.equal(turnContext[BARE_REPLY_NUDGE_KEY], undefined);
    assert.equal(readBareReplyNudge(turnContext, "plan_writer"), undefined);
  });

  it("clears bareReplyNudge when tools run, an explicit route fires, or a steer is pending", async () => {
    const action = new NodeActionRouteTo({
      routes: [
        { event: "stay", to: "plan_writer" },
        { event: "leave", to: "skill_reflect_gate" },
        { event: "doc_written", to: "plan_reviewer" },
      ],
      bareReplyMaxRetries: 2,
      bareReplyNudge: "Call write_plan_doc now.",
    });

    const onTool = await action.Exec({
      turnContext: {
        [BARE_REPLY_NUDGE_KEY]: { nodeId: "plan_writer", text: "stale" },
      },
      nodeContext: { toolsRan: true },
      nodeId: "plan_writer",
    });
    assert.equal(onTool.nodeContextPatch?.routeTarget, "plan_writer");
    assert.equal(onTool.turnContextPatch?.[BARE_REPLY_NUDGE_KEY], undefined);

    const onExplicit = await action.Exec({
      turnContext: {
        [BARE_REPLY_NUDGE_KEY]: { nodeId: "plan_writer", text: "stale" },
      },
      nodeContext: { routeEvent: "doc_written", toolsRan: true },
      nodeId: "plan_writer",
    });
    assert.equal(onExplicit.nodeContextPatch?.routeTarget, "plan_reviewer");
    assert.equal(onExplicit.turnContextPatch?.[BARE_REPLY_NUDGE_KEY], undefined);

    const onSteer = await action.Exec({
      turnContext: {
        [BARE_REPLY_NUDGE_KEY]: { nodeId: "plan_writer", text: "stale" },
      },
      nodeContext: {},
      nodeId: "plan_writer",
      host: { hasPendingSteer: () => true } as never,
    });
    assert.equal(onSteer.nodeContextPatch?.routeTarget, "plan_writer");
    assert.equal(onSteer.turnContextPatch?.[BARE_REPLY_NUDGE_KEY], undefined);
    assert.equal(onSteer.turnContextPatch?.[BARE_REPLY_RETRIES_KEY], undefined);
  });
});
