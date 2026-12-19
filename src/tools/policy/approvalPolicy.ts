import {
  normalizeAutoDecideStrictness,
  type AutoDecideStrictness,
} from "../../settings/types.js";

export type ApprovalPolicy = {
  autoDecide: boolean;
  strictness: AutoDecideStrictness;
};

const DEFAULTS: ApprovalPolicy = { autoDecide: false, strictness: "standard" };

let current: ApprovalPolicy = { ...DEFAULTS };

export function getApprovalPolicy(): ApprovalPolicy {
  return current;
}

export function configureApprovalPolicy(input: {
  autoDecide?: unknown;
  strictness?: unknown;
}): void {
  current = {
    autoDecide: input.autoDecide === true,
    strictness: normalizeAutoDecideStrictness(input.strictness),
  };
}

export function resetApprovalPolicyForTests(): void {
  current = { ...DEFAULTS };
}
