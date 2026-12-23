import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import {
  configureApprovalPolicy,
  getApprovalPolicy,
  resetApprovalPolicyForTests,
} from "./approvalPolicy.js";

beforeEach(() => {
  resetApprovalPolicyForTests();
});

describe("approvalPolicy", () => {
  it("defaults to auto-decide off with the standard strictness", () => {
    assert.deepEqual(getApprovalPolicy(), {
      autoDecide: false,
      strictness: "standard",
    });
  });

  it("enables only on an explicit true", () => {
    configureApprovalPolicy({ autoDecide: "true" });
    assert.equal(getApprovalPolicy().autoDecide, false);
    configureApprovalPolicy({ autoDecide: 1 });
    assert.equal(getApprovalPolicy().autoDecide, false);
    configureApprovalPolicy({ autoDecide: true });
    assert.equal(getApprovalPolicy().autoDecide, true);
  });

  it("keeps known strictness values and falls back to standard", () => {
    configureApprovalPolicy({ autoDecide: true, strictness: "cautious" });
    assert.equal(getApprovalPolicy().strictness, "cautious");
    configureApprovalPolicy({ autoDecide: true, strictness: "aggressive" });
    assert.equal(getApprovalPolicy().strictness, "aggressive");
    configureApprovalPolicy({ autoDecide: true, strictness: "reckless" });
    assert.equal(getApprovalPolicy().strictness, "standard");
    configureApprovalPolicy({ autoDecide: true, strictness: undefined });
    assert.equal(getApprovalPolicy().strictness, "standard");
  });

  it("replaces the previous value instead of merging it", () => {
    configureApprovalPolicy({ autoDecide: true, strictness: "cautious" });
    configureApprovalPolicy({ autoDecide: false });
    assert.deepEqual(getApprovalPolicy(), {
      autoDecide: false,
      strictness: "standard",
    });
  });
});
