import {
  assessApproval,
  type AssessApprovalResult,
} from "../tools/decisionModel/assessApproval.js";
import {
  getApprovalPolicy,
  type ApprovalPolicy,
} from "../tools/policy/approvalPolicy.js";

export type AutoApprovalPrompt = {
  toolName: string;
  args?: unknown;
  risk?: { fatal?: boolean; reason?: string; hint?: string };
  source?: string;
};

export type AutoApprovalContext = {
  /** True when the turn runs with Bypass permissions — nothing would ask anyway. */
  fullPermissionsEnabled: boolean;
  /** Headless runs have no approval card; their deny-by-default stays untouched. */
  headless?: boolean;
  policy?: ApprovalPolicy;
  goal?: string | null;
  workspacePath?: string | null;
  assess?: typeof assessApproval;
};

export type AutoApprovalDecision = {
  verdict: "approve" | "deny";
  result: AssessApprovalResult;
};

/**
 * Decide a pending confirmation without the human approval card.
 * Returns null whenever the confirmation must fall back to the card (feature off,
 * Bypass on, headless, or the model was not sure).
 */
export async function resolveAutoApproval(
  prompt: AutoApprovalPrompt,
  context: AutoApprovalContext,
): Promise<AutoApprovalDecision | null> {
  if (prompt.source === "force_ask") return null;
  const policy = context.policy ?? getApprovalPolicy();
  if (!policy.autoDecide) return null;
  if (context.fullPermissionsEnabled) return null;
  if (context.headless === true) return null;

  const result = await (context.assess ?? assessApproval)(
    {
      toolName: prompt.toolName,
      ...(prompt.args !== undefined ? { args: prompt.args } : {}),
      ...(prompt.risk ? { risk: prompt.risk } : {}),
      ...(prompt.source ? { source: prompt.source } : {}),
      ...(context.goal ? { goal: context.goal } : {}),
      ...(context.workspacePath ? { workspacePath: context.workspacePath } : {}),
      strictness: policy.strictness,
    },
    {},
  );
  if (result.verdict === "unsure") return null;
  return { verdict: result.verdict, result };
}
