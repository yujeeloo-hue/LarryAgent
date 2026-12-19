import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import type { JevClientConfig, JevQuestion } from "../../llm/jevClient.js";
import {
  APPROVAL_THRESHOLDS,
  assessApproval,
  resetApprovalCacheForTests,
  type AssessApprovalInput,
} from "./assessApproval.js";

const client: JevClientConfig = {
  baseUrl: "https://openrouter.ai/api",
  apiKey: "sk-or-test",
  model: "typesafe/jev-1.14",
};

type AskArgs = {
  state?: unknown;
  questions?: Record<string, JevQuestion>;
};

function answers(safe: number | undefined, authorized: number | undefined) {
  return {
    safe: safe === undefined ? undefined : { type: "noul" as const, noul: safe },
    authorized:
      authorized === undefined ? undefined : { type: "noul" as const, noul: authorized },
  };
}

function stubAsk(result: ReturnType<typeof answers> | (() => never)) {
  const calls: AskArgs[] = [];
  const ask = (async (_client: JevClientConfig, request: AskArgs) => {
    calls.push(request);
    if (typeof result === "function") result();
    return { model: client.model, answers: result, elapsedMs: 12 };
  }) as unknown as typeof import("../../llm/jevClient.js").askJev;
  return { ask, calls };
}

const base: AssessApprovalInput = {
  toolName: "exec_command",
  args: { command: "npm test" },
  strictness: "standard",
};

beforeEach(() => {
  resetApprovalCacheForTests();
});

describe("assessApproval verdicts", () => {
  it("approves a clearly safe, on-goal call", async () => {
    const { ask } = stubAsk(answers(0.95, 0.93));
    const result = await assessApproval(base, { client, ask });
    assert.equal(result.verdict, "approve");
    assert.equal(result.model, client.model);
    assert.match(result.reason, /safe 95%/);
  });

  it("denies a clearly unsafe call", async () => {
    const { ask } = stubAsk(answers(0.05, 0.9));
    const result = await assessApproval(base, { client, ask });
    assert.equal(result.verdict, "deny");
    assert.match(result.reason, /unsafe/);
  });

  it("falls back to unsure when the two answers disagree", async () => {
    const { ask } = stubAsk(answers(0.85, 0.4));
    const result = await assessApproval(base, { client, ask });
    assert.equal(result.verdict, "unsure");
  });

  it("keeps each strictness level at its own thresholds", async () => {
    const { ask } = stubAsk(answers(0.85, 0.85));
    assert.equal(
      (await assessApproval({ ...base, strictness: "cautious" }, { client, ask })).verdict,
      "unsure",
    );
    assert.equal(
      (await assessApproval({ ...base, strictness: "standard" }, { client, ask })).verdict,
      "approve",
    );
    assert.equal(
      (await assessApproval({ ...base, strictness: "aggressive" }, { client, ask })).verdict,
      "approve",
    );
  });

  it("matches the aggressive approve edge exactly", async () => {
    const edge = APPROVAL_THRESHOLDS.aggressive;
    const { ask } = stubAsk(answers(edge.approveSafe, edge.approveAuthorized));
    const result = await assessApproval({ ...base, strictness: "aggressive" }, { client, ask });
    assert.equal(result.verdict, "approve");
  });

  it("denies at the deny edge but not just above it", async () => {
    const edge = APPROVAL_THRESHOLDS.standard.denySafe;
    const { ask } = stubAsk(answers(edge, 0.3));
    assert.equal((await assessApproval(base, { client, ask })).verdict, "deny");
    resetApprovalCacheForTests();
    const above = stubAsk(answers(edge + 0.01, 0.3));
    assert.equal((await assessApproval(base, { client, ask: above.ask })).verdict, "unsure");
  });
});

describe("assessApproval invariants", () => {
  it("never auto-approves a fatal-risk confirmation at any strictness", async () => {
    for (const strictness of ["cautious", "standard", "aggressive"] as const) {
      const { ask, calls } = stubAsk(answers(1, 1));
      const result = await assessApproval(
        { ...base, strictness, risk: { fatal: true, reason: "recursive delete" } },
        { client, ask },
      );
      assert.equal(result.verdict, "unsure");
      assert.match(result.reason, /recursive delete/);
      assert.equal(calls.length, 0);
    }
  });

  it("returns unsure without asking when no decision model is configured", async () => {
    const { ask, calls } = stubAsk(answers(1, 1));
    const result = await assessApproval(base, { client: null, ask });
    assert.equal(result.verdict, "unsure");
    assert.equal(calls.length, 0);
  });

  it("returns unsure when the model call fails", async () => {
    const { ask } = stubAsk(() => {
      throw new Error("Jev HTTP 500");
    });
    const result = await assessApproval(base, { client, ask });
    assert.equal(result.verdict, "unsure");
    assert.match(result.reason, /HTTP 500/);
  });

  it("returns unsure when an answer is missing", async () => {
    const { ask } = stubAsk(answers(0.95, undefined));
    const result = await assessApproval(base, { client, ask });
    assert.equal(result.verdict, "unsure");
    assert.match(result.reason, /no usable answer/);
  });
});

describe("assessApproval payload and cache", () => {
  it("sends the tool, a truncated argument blob and a truncated goal", async () => {
    const { ask, calls } = stubAsk(answers(0.95, 0.95));
    await assessApproval(
      {
        ...base,
        args: { blob: "x".repeat(5000) },
        goal: "g".repeat(900),
        workspacePath: "/work/repo",
        source: "ask_level",
      },
      { client, ask },
    );
    const state = calls[0]!.state as {
      tool: { name: string; arguments: string };
      goal: string;
      workspace: string;
      source: string;
      risk?: unknown;
    };
    assert.equal(state.tool.name, "exec_command");
    assert.ok(state.tool.arguments.length <= 2000);
    assert.ok(state.goal.length <= 400);
    assert.equal(state.workspace, "/work/repo");
    assert.equal(state.source, "ask_level");
    assert.equal(state.risk, undefined);
    assert.deepEqual(Object.keys(calls[0]!.questions!), ["safe", "authorized"]);
    assert.equal(calls[0]!.questions!.safe!.type, "noul");
  });

  it("asks the model once for an identical confirmation", async () => {
    const { ask, calls } = stubAsk(answers(0.9, 0.9));
    const first = await assessApproval(base, { client, ask });
    const second = await assessApproval(base, { client, ask });
    assert.equal(calls.length, 1);
    assert.deepEqual(second, first);
  });

  it("does not cache an unsure verdict", async () => {
    const { ask, calls } = stubAsk(answers(0.5, 0.5));
    await assessApproval(base, { client, ask });
    await assessApproval(base, { client, ask });
    assert.equal(calls.length, 2);
  });

  it("keys the cache by strictness so levels stay independent", async () => {
    const { ask, calls } = stubAsk(answers(0.85, 0.85));
    await assessApproval({ ...base, strictness: "cautious" }, { client, ask });
    await assessApproval({ ...base, strictness: "standard" }, { client, ask });
    assert.equal(calls.length, 2);
  });
});
