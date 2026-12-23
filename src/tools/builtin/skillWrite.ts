import { skillManager } from "../../skills/manager.js";
import { normalizeSkillProject, skillProjectKey } from "../../skills/projectScope.js";
import {
  createSkillProposal,
  isSkillAutoApproveEnabled,
  type SkillProposalPayload,
} from "../../skills/proposals.js";
import {
  isAutoGoverned,
  type SkillMutationContext,
  type SkillRecord,
} from "../../skills/types.js";
import { isCocoInternalWorkspaceId } from "../../workspace/index.js";
import { ToolReturnCode } from "../../session/returnCodes.js";
import { textResult } from "../pathUtil.js";
import {
  SKILL_WRITE_RECEIPT_KIND,
  type ToolExecuteContext,
  type ToolExecuteResult,
} from "../types.js";

const REASON_MAX = 300;

export type SkillWriteAction =
  | "create"
  | "update"
  | "patch"
  | "merge"
  | "deprecate"
  | "write_file"
  | "delete";

export const reasonParameter = {
  type: "string",
  description:
    "One sentence on why (cite the concrete fact: failure, correction, overlap). Stored in the skill's version history.",
} as const;

export function parseReason(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const one = raw.replace(/\s+/g, " ").trim();
  return one ? one.slice(0, REASON_MAX) : undefined;
}

export const projectParameter = {
  type: "string",
  description:
    'Owning project scope: a workspace folder slug (e.g. "jellybot"). Omit to keep the skill in the current project; "*" makes it universal (every project).',
} as const;

function isCocoInternalWorkspacePath(workspacePath: string | undefined): boolean {
  if (!workspacePath) return false;
  const normalized = workspacePath.trim().replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  if (!normalized) return false;
  if (normalized.endsWith("/coco")) return true;
  return /\/coco\/teammates\/[^/]+\/workspace$/.test(normalized);
}

export function resolveNewSkillProject(
  raw: unknown,
  context: ToolExecuteContext,
): string | undefined {
  if (typeof raw === "string") return normalizeSkillProject(raw);
  if (
    (context.workspaceId !== undefined &&
      isCocoInternalWorkspaceId(context.workspaceId)) ||
    isCocoInternalWorkspacePath(context.workspacePath)
  ) {
    return undefined;
  }
  return skillProjectKey(context.workspacePath) || undefined;
}

export function skillMutationContext(
  context: ToolExecuteContext,
  reason: string | undefined,
): SkillMutationContext {
  const actor = context.skillActor ?? "agent";
  return {
    actor,
    ...(reason ? { reason } : {}),
    ...(context.sessionId ? { sessionId: context.sessionId } : {}),
    ...(actor === "reflector" || actor === "coco" ? { preserveGovernance: true } : {}),
  };
}

export function mustPropose(context: ToolExecuteContext, targets: SkillRecord[]): boolean {
  if (context.skillWritePolicy !== "auto_owned_only") return false;
  if (targets.some((t) => t.governance === "locked")) return true;
  if (isSkillAutoApproveEnabled()) return false;
  return targets.some((t) => !isAutoGoverned(t));
}

export function skillWriteResult(
  text: string,
  facts: {
    action: SkillWriteAction;
    skills: Array<Pick<SkillRecord, "id" | "name">>;
    reason?: string | undefined;
    proposalId?: string;
  },
): ToolExecuteResult {
  return {
    ...textResult(text, ToolReturnCode.Success),
    receipt: {
      kind: SKILL_WRITE_RECEIPT_KIND,
      action: facts.action,
      skillIds: facts.skills.map((s) => s.id),
      skillNames: facts.skills.map((s) => s.name),
      ...(facts.reason ? { reason: facts.reason } : {}),
      ...(facts.proposalId ? { proposalId: facts.proposalId } : {}),
    },
  };
}

export async function proposeSkillChange(
  context: ToolExecuteContext,
  input: {
    action: SkillWriteAction;
    payload: SkillProposalPayload;
    targets: SkillRecord[];
    reason: string | undefined;
  },
): Promise<ToolExecuteResult> {
  const proposal = await createSkillProposal({
    payload: input.payload,
    targets: input.targets,
    reason: input.reason ?? "(no reason given)",
    actor: context.skillActor ?? "agent",
    ...(context.sessionId ? { sessionId: context.sessionId } : {}),
  });
  const owners = [...new Set(input.targets.map((t) => t.origin))].join(", ");
  return skillWriteResult(
    `Saved as a suggestion for user review (skill is ${owners}-owned). Proposal id: ${proposal.id}. Do not retry the edit.`,
    {
      action: input.action,
      skills: input.targets,
      reason: input.reason,
      proposalId: proposal.id,
    },
  );
}

export async function reloadSkillsAfterWrite(label: string): Promise<void> {
  try {
    await skillManager.reloadFromDisk();
  } catch (err) {
    console.error(`[skills] reloadFromDisk failed after ${label}`, err);
  }
}
