import { ToolReturnCode } from "../../session/returnCodes.js";
import {
  SKILL_READ_RECEIPT_KIND,
  SKILL_WORKFLOW_RECEIPT_KIND,
} from "../../tools/types.js";
import type { ToolCallReceipt } from "../runTools.js";

const ERROR_RETURN_CODES: ReadonlySet<number> = new Set([
  ToolReturnCode.GenericFailure,
  ToolReturnCode.Timeout,
  ToolReturnCode.InvalidArguments,
]);

export type ToolOutcomeTally = {
  errors: number;
  recoveries: number;
  openErrors: Map<string, number>;
  skillsRead: Set<string>;
  denials: number;
};

export type SkillReadFact = { skillId: string; skillName: string; revision?: number };

export type SkillWorkflowFact = {
  skillId: string;
  skillName: string;
  revision?: number;
  workflowId?: string;
  verdict: "helped" | "misled" | "excluded";
  diagnosis?: string;
};

export type TalliedSkillReceipts = {
  reads: SkillReadFact[];
  workflows: SkillWorkflowFact[];
};

export function createToolOutcomeTally(): ToolOutcomeTally {
  return { errors: 0, recoveries: 0, openErrors: new Map(), skillsRead: new Set(), denials: 0 };
}

export function tallyToolReceipts(
  tally: ToolOutcomeTally,
  receipts: readonly ToolCallReceipt[] | undefined,
): SkillReadFact[] {
  return tallySkillToolReceipts(tally, receipts).reads;
}

export function tallySkillToolReceipts(
  tally: ToolOutcomeTally,
  receipts: readonly ToolCallReceipt[] | undefined,
): TalliedSkillReceipts {
  const reads: SkillReadFact[] = [];
  const workflows: SkillWorkflowFact[] = [];
  for (const receipt of receipts ?? []) {
    const facts = receipt.receipt;
    if (
      facts?.kind === SKILL_WORKFLOW_RECEIPT_KIND &&
      typeof facts.skillId === "string" &&
      facts.skillId &&
      (facts.verdict === "helped" ||
        facts.verdict === "misled" ||
        facts.verdict === "excluded")
    ) {
      workflows.push({
        skillId: facts.skillId,
        skillName:
          typeof facts.skillName === "string" ? facts.skillName : facts.skillId,
        ...(typeof facts.revision === "number" ? { revision: facts.revision } : {}),
        ...(typeof facts.workflowId === "string"
          ? { workflowId: facts.workflowId }
          : {}),
        verdict: facts.verdict,
        ...(typeof facts.diagnosis === "string" && facts.diagnosis
          ? { diagnosis: facts.diagnosis }
          : {}),
      });
    }

    if (receipt.returnCode === ToolReturnCode.Cancelled) tally.denials += 1;
    const open = tally.openErrors.get(receipt.name) ?? 0;
    if (ERROR_RETURN_CODES.has(receipt.returnCode)) {
      tally.errors += 1;
      tally.openErrors.set(receipt.name, open + 1);
      continue;
    }
    if (receipt.returnCode !== ToolReturnCode.Success) continue;
    if (open > 0) {
      tally.recoveries += 1;
      tally.openErrors.set(receipt.name, open - 1);
    }
    if (
      facts?.kind === SKILL_READ_RECEIPT_KIND &&
      typeof facts.skillId === "string" &&
      facts.skillId &&
      !tally.skillsRead.has(facts.skillId)
    ) {
      tally.skillsRead.add(facts.skillId);
      reads.push({
        skillId: facts.skillId,
        skillName: typeof facts.skillName === "string" ? facts.skillName : facts.skillId,
        ...(typeof facts.revision === "number" ? { revision: facts.revision } : {}),
      });
    }
  }
  return { reads, workflows };
}
