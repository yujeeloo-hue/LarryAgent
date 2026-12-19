import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { configureUserMemoryRoot } from "../../memory/store.js";
import type { Session } from "../../session/types.js";
import { configurePromptDefaults } from "../../settings/promptDefaults.js";
import { registerBuiltins } from "../../tools/index.js";
import type { PermissionGateState } from "../../tools/types.js";
import { createTurnHost } from "./createTurnHost.js";
import {
  TURN_LIMIT_CONTINUE_OPTION,
  TURN_LIMIT_STOP_OPTION,
  TURN_LIMIT_UNLIMITED_OPTION,
  handleTurnLimit,
  type TurnLimitKind,
} from "./turnBudget.js";

let userDataDir = "";

before(async () => {
  userDataDir = await mkdtemp(join(tmpdir(), "turn-budget-"));
  configureUserMemoryRoot(userDataDir);
  configurePromptDefaults(join(process.cwd(), "resources", "prompts"));
  registerBuiltins();
});

after(async () => {
  if (userDataDir) {
    await rm(userDataDir, { recursive: true, force: true });
  }
});

function makeSession(): Session {
  const now = Date.now();
  return {
    id: "turn-budget-sess",
    type: "agent",
    title: "Budget test",
    createdAt: now,
    updatedAt: now,
    status: "running",
    progressText: "Working…",
    messages: [],
    model: "mock-model",
    providerId: "mock",
    workspaceId: "ws1",
    workspacePath: "",
    pinned: false,
    archived: false,
    archivedAt: null,
    contextUsage: { usedTokens: 0 },
    plan: null,
    planDoc: null,
  };
}

function makeGate(
  selected: string | null,
  seenOptions: string[][],
): PermissionGateState {
  return {
    fullPermissionsEnabled: false,
    enableFullPermissions: () => {},
    requestConfirmation: async () => false,
    requestUserAsk: async (req) => {
      seenOptions.push([...req.options]);
      assert.equal(req.allowCustom, false);
      return selected === null ? null : { selected, custom: false };
    },
  };
}

describe("handleTurnLimit options", () => {
  it("resets only the triggered slice when Continue is chosen", async () => {
    const seenOptions: string[][] = [];
    const calls: string[] = [];
    const session = makeSession();
    let seq = 0;

    const result = await handleTurnLimit({
      kind: "tokens",
      session,
      gate: makeGate(TURN_LIMIT_CONTINUE_OPTION, seenOptions),
      createId: () => `id-${++seq}`,
      isSubagentTurn: false,
      maxTurnTokens: 3_000_000,
      turnBillableTokens: 3_100_000,
      maxModelIterations: 40,
      modelIterations: 12,
      resetIterations: () => calls.push("resetIterations"),
      resetTokens: () => calls.push("resetTokens"),
      enableUnlimited: () => calls.push("enableUnlimited"),
      finish: async (status) => ({ status, modelIterations: 12 }),
    });

    assert.equal(result, "resume");
    assert.deepEqual(seenOptions, [
      [
        TURN_LIMIT_CONTINUE_OPTION,
        TURN_LIMIT_UNLIMITED_OPTION,
        TURN_LIMIT_STOP_OPTION,
      ],
    ]);
    assert.deepEqual(calls, ["resetTokens"]);
  });

  for (const kind of ["tokens", "iterations"] as const satisfies readonly TurnLimitKind[]) {
    it(`enables unlimited mode for the rest of the turn when Continue without limits is chosen (${kind})`, async () => {
      const seenOptions: string[][] = [];
      const calls: string[] = [];
      const session = makeSession();
      let seq = 0;

      const result = await handleTurnLimit({
        kind,
        session,
        gate: makeGate(TURN_LIMIT_UNLIMITED_OPTION, seenOptions),
        createId: () => `id-${++seq}`,
        isSubagentTurn: false,
        maxTurnTokens: 3_000_000,
        turnBillableTokens: 3_100_000,
        maxModelIterations: 40,
        modelIterations: 40,
        resetIterations: () => calls.push("resetIterations"),
        resetTokens: () => calls.push("resetTokens"),
        enableUnlimited: () => calls.push("enableUnlimited"),
        finish: async (status) => ({ status, modelIterations: 40 }),
      });

      assert.equal(result, "resume");
      assert.deepEqual(calls, ["enableUnlimited"]);
      const toolMsg = session.messages.find((m) => m.role === "tool");
      assert.ok(toolMsg && toolMsg.parts[0]?.type === "tool_result");
      assert.equal(
        toolMsg.parts[0].content[0]?.type === "text"
          ? toolMsg.parts[0].content[0].text
          : null,
        `Selected: ${TURN_LIMIT_UNLIMITED_OPTION}`,
      );
      const sysMsg = session.messages.at(-1);
      assert.ok(sysMsg && sysMsg.role === "system" && sysMsg.parts[0]?.type === "text");
      assert.match(sysMsg.parts[0].text, /without limits for the rest of this turn/i);
    });
  }

  it("cancels the turn without altering budgets when Stop is chosen", async () => {
    const seenOptions: string[][] = [];
    const calls: string[] = [];
    let seq = 0;

    const result = await handleTurnLimit({
      kind: "tokens",
      session: makeSession(),
      gate: makeGate(TURN_LIMIT_STOP_OPTION, seenOptions),
      createId: () => `id-${++seq}`,
      isSubagentTurn: false,
      maxTurnTokens: 1_000,
      turnBillableTokens: 1_200,
      maxModelIterations: 10,
      modelIterations: 2,
      resetIterations: () => calls.push("resetIterations"),
      resetTokens: () => calls.push("resetTokens"),
      enableUnlimited: () => calls.push("enableUnlimited"),
      finish: async (status) => ({ status, modelIterations: 2 }),
    });

    assert.deepEqual(result, { status: "cancelled", modelIterations: 2 });
    assert.deepEqual(calls, []);
  });
});

describe("createTurnHost.enforceBudget unlimited continuation", () => {
  it("stops prompting on subsequent budget checks after choosing Continue without limits", async () => {
    const seenOptions: string[][] = [];
    let seq = 0;
    const host = createTurnHost({
      session: makeSession(),
      client: {
        baseUrl: "http://127.0.0.1:9",
        apiKey: "test-key",
        model: "mock-model",
      },
      gate: makeGate(TURN_LIMIT_UNLIMITED_OPTION, seenOptions),
      createId: () => `id-${++seq}`,
      unlimitedTurnBudgets: false,
      maxTurnTokens: 0,
      maxModelIterations: 0,
      runChildTurn: async () => ({ status: "idle", modelIterations: 0 }),
    });

    try {
      assert.equal(await host.enforceBudget(), "resume");
      assert.equal(await host.enforceBudget(), "resume");
      assert.equal(seenOptions.length, 1);
    } finally {
      host.dispose();
    }
  });
});
