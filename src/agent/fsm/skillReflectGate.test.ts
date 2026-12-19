import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createDefaultActionRegistry } from "./actions/createDefaultActionRegistry.js";
import { createReactGraphConfig } from "./configs/sampleGraphs.js";
import { FSMGraph } from "./FSMGraph.js";
import {
  makeFakeHost,
  makeScope,
  makeSession,
  makeTurnInput,
} from "./__testing__/graphScenariosFixtures.js";
import type { TurnHostCounters } from "../turnHost/types.js";

async function visitsReflector(
  counters: Partial<TurnHostCounters>,
  options?: { autoSkillSummarize?: boolean; fullPermissions?: boolean },
): Promise<boolean> {
  const autoSkillSummarize = options?.autoSkillSummarize ?? true;
  const fullPermissions = options?.fullPermissions ?? true;
  const session = makeSession({ id: `gate-${Math.random()}` });
  const { host } = makeFakeHost({
    session,
    rounds: [{ text: "Done." }, { text: "Nothing to save." }],
    counterSeed: counters,
  });
  host.gate.fullPermissionsEnabled = fullPermissions;
  const result = await FSMGraph.run(
    createReactGraphConfig(),
    { turnScope: makeScope(session, "agent") },
    {
      registries: createDefaultActionRegistry(),
      host,
      turnInput: makeTurnInput(session, { autoSkillSummarize }),
    },
  );
  assert.equal(result.reason, "end_node");
  return result.nodesVisited.includes("skill_reflector");
}

describe("skill reflect gate eligibility", () => {
  it("skips an ordinary short turn", async () => {
    assert.equal(await visitsReflector({ turnModelIterations: 3 }), false);
  });

  it("does not require Bypass permissions when eligible", async () => {
    assert.equal(
      await visitsReflector(
        { turnModelIterations: 15, toolErrorCount: 2, toolRecoveryCount: 2 },
        { fullPermissions: false },
      ),
      true,
    );
    assert.equal(
      await visitsReflector(
        { turnModelIterations: 3, skillsReadCount: 1, toolErrorCount: 1 },
        { fullPermissions: false },
      ),
      true,
    );
  });

  it("requires at least 15 iterations and 2 recoveries for new-skill discovery", async () => {
    assert.equal(
      await visitsReflector({ turnModelIterations: 14, toolErrorCount: 2, toolRecoveryCount: 2 }),
      false,
    );
    assert.equal(
      await visitsReflector({ turnModelIterations: 15, toolErrorCount: 1, toolRecoveryCount: 1 }),
      false,
    );
    assert.equal(
      await visitsReflector({ turnModelIterations: 15, toolErrorCount: 2, toolRecoveryCount: 2 }),
      true,
    );
  });

  it("ignores denials and unrecovered errors when no skill was read", async () => {
    assert.equal(
      await visitsReflector({ turnModelIterations: 18, toolFailureCount: 5, toolErrorCount: 2 }),
      false,
    );
  });

  it("uses whole-turn iterations even when the budget counter was reset", async () => {
    assert.equal(
      await visitsReflector({ modelIterations: 1, turnModelIterations: 15, toolRecoveryCount: 2 }),
      true,
    );
    assert.equal(
      await visitsReflector({ modelIterations: 30, turnModelIterations: 5, toolRecoveryCount: 2 }),
      false,
    );
  });

  it("skips a clean long run with zero recoveries", async () => {
    assert.equal(await visitsReflector({ turnModelIterations: 30 }), false);
  });

  it("enters for a read skill only when tool errors occurred", async () => {
    assert.equal(
      await visitsReflector({ turnModelIterations: 4, skillsReadCount: 1, toolErrorCount: 0 }),
      false,
    );
    assert.equal(
      await visitsReflector({ turnModelIterations: 4, skillsReadCount: 1, toolErrorCount: 1 }),
      true,
    );
  });

  it("stays closed when Self-learning is off", async () => {
    assert.equal(
      await visitsReflector(
        { turnModelIterations: 30, toolRecoveryCount: 3, skillsReadCount: 2, toolErrorCount: 2 },
        { autoSkillSummarize: false },
      ),
      false,
    );
  });
});
