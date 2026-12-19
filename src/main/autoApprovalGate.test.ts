import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type * as AssessApprovalModule from "../tools/decisionModel/assessApproval.js";
import type { AssessApprovalInput, AssessApprovalResult } from "../tools/decisionModel/assessApproval.js";
import { resolveAutoApproval } from "./autoApprovalGate.js";

type AssessFn = typeof AssessApprovalModule.assessApproval;

function stubAssess(
  result: AssessApprovalResult | ((input: AssessApprovalInput) => AssessApprovalResult),
) {
  const calls: AssessApprovalInput[] = [];
  const assess = (async (input: AssessApprovalInput) => {
    calls.push(input);
    return typeof result === "function" ? result(input) : result;
  }) as unknown as AssessFn;
  return { assess, calls };
}

const on = { autoDecide: true, strictness: "standard" } as const;
const decided = (verdict: AssessApprovalResult["verdict"]): AssessApprovalResult => ({
  verdict,
  reason: "r",
  model: "m",
  elapsedMs: 1,
});

describe("resolveAutoApproval gating", () => {
  it("does nothing when the switch is off", async () => {
    const { assess, calls } = stubAssess(decided("approve"));
    const auto = await resolveAutoApproval(
      { toolName: "exec_command", args: {} },
      { fullPermissionsEnabled: false, policy: { autoDecide: false, strictness: "standard" }, assess },
    );
    assert.equal(auto, null);
    assert.equal(calls.length, 0);
  });

  it("does nothing under Bypass permissions", async () => {
    const { assess, calls } = stubAssess(decided("approve"));
    const auto = await resolveAutoApproval(
      { toolName: "exec_command" },
      { fullPermissionsEnabled: true, policy: on, assess },
    );
    assert.equal(auto, null);
    assert.equal(calls.length, 0);
  });

  it("does nothing in a headless run", async () => {
    const { assess, calls } = stubAssess(decided("approve"));
    const auto = await resolveAutoApproval(
      { toolName: "exec_command" },
      { fullPermissionsEnabled: false, headless: true, policy: on, assess },
    );
    assert.equal(auto, null);
    assert.equal(calls.length, 0);
  });

  it("stays active when Shell Safe Mode is off (independent switch)", async () => {
    const { assess, calls } = stubAssess(decided("approve"));
    const auto = await resolveAutoApproval(
      { toolName: "exec_command" },
      { fullPermissionsEnabled: false, policy: on, assess },
    );
    assert.equal(auto?.verdict, "approve");
    assert.equal(calls.length, 1);
  });
});

describe("resolveAutoApproval results", () => {
  it("passes the tool, risk, goal and workspace through", async () => {
    const { assess, calls } = stubAssess(decided("approve"));
    await resolveAutoApproval(
      {
        toolName: "exec_command",
        args: { command: "rm -rf build" },
        risk: { fatal: false, reason: "delete" },
        source: "shell_risk",
      },
      {
        fullPermissionsEnabled: false,
        policy: on,
        goal: "clean the build dir",
        workspacePath: "E:/work/repo",
        assess,
      },
    );
    assert.deepEqual(calls[0], {
      toolName: "exec_command",
      args: { command: "rm -rf build" },
      risk: { fatal: false, reason: "delete" },
      source: "shell_risk",
      goal: "clean the build dir",
      workspacePath: "E:/work/repo",
      strictness: "standard",
    });
  });

  it("returns the verdict for a decided call", async () => {
    const denied = stubAssess(decided("deny"));
    assert.equal(
      (await resolveAutoApproval({ toolName: "exec_command" }, {
        fullPermissionsEnabled: false,
        policy: on,
        assess: denied.assess,
      }))?.verdict,
      "deny",
    );
  });

  it("falls back to the approval card when the model is unsure", async () => {
    const { assess } = stubAssess(decided("unsure"));
    const auto = await resolveAutoApproval(
      { toolName: "exec_command" },
      { fullPermissionsEnabled: false, policy: on, assess },
    );
    assert.equal(auto, null);
  });
});
