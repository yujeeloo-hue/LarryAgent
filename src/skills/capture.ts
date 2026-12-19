import type { Message, Session, SessionStatus } from "../session/types.js";
import { isCocoInternalWorkspaceId } from "../workspace/index.js";
import type { SkillManager } from "./manager.js";
import { normalizeSkillProject, skillProjectKey } from "./projectScope.js";
import {
  buildSkillReflectDigest,
  countTargetMatchedRecoveries,
  skillReflectQuery,
} from "./reflectDigest.js";
import { rankBySimilarity, skillSimilarityText } from "./similarity.js";
import type { SkillRecord } from "./types.js";

export const SKILL_CAPTURE_MIN_ITERATIONS = 8;
export const SKILL_CAPTURE_MIN_RECOVERIES = 2;

export const FALLBACK_SKILL_CAPTURE_PROMPT =
  'Decide whether this completed turn uncovered a durable, reusable operational/tooling skill that is NOT covered by existing skills. Default to "skip". Reply with JSON matching the schema.';

export const SKILL_CAPTURE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    action: { type: "string", enum: ["skip", "create"] },
    name: { type: "string" },
    description: { type: "string" },
    body: { type: "string" },
    project: { type: "string" },
    reason: { type: "string" },
  },
  required: ["action", "reason"],
} as const;

export type SkillCaptureDecision =
  | { action: "skip"; reason: string }
  | {
      action: "create";
      name: string;
      description: string;
      body: string;
      project?: string;
      reason: string;
    };

export type ShouldCaptureSkillInput = {
  autoSkillSummarize: boolean;
  outcome: SessionStatus;
  sessionSource?: Session["source"];
  hadEffectiveSkillUse: boolean;
  turnModelIterations: number;
  turnMessages: readonly Message[];
  steersApplied: number;
};

export function shouldCaptureNewSkill(input: ShouldCaptureSkillInput): boolean {
  if (!input.autoSkillSummarize) return false;
  if (input.outcome !== "idle") return false;
  if (input.sessionSource === "coco_internal") return false;
  if (input.hadEffectiveSkillUse) return false;
  if (input.turnModelIterations < SKILL_CAPTURE_MIN_ITERATIONS) return false;
  if (input.steersApplied >= 1) return true;
  return (
    countTargetMatchedRecoveries(input.turnMessages) >=
    SKILL_CAPTURE_MIN_RECOVERIES
  );
}

function isCocoInternalWorkspacePath(workspacePath: string | undefined): boolean {
  if (!workspacePath) return false;
  const normalized = workspacePath
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/+$/, "")
    .toLowerCase();
  if (!normalized) return false;
  if (normalized.endsWith("/coco")) return true;
  return /\/coco\/teammates\/[^/]+\/workspace$/.test(normalized);
}

export function resolveCaptureDefaultProject(input: {
  workspaceId?: string;
  workspacePath?: string;
}): string | undefined {
  if (
    (input.workspaceId && isCocoInternalWorkspaceId(input.workspaceId)) ||
    isCocoInternalWorkspacePath(input.workspacePath)
  ) {
    return undefined;
  }
  return skillProjectKey(input.workspacePath) || undefined;
}

function messageText(message: Message): string {
  return message.parts
    .map((p) => (p.type === "text" ? p.text : ""))
    .join(" ")
    .trim();
}

export function buildSkillCapturePrompt(input: {
  turnMessages: Message[];
  turnModelIterations: number;
  existingSkills: readonly SkillRecord[];
  defaultProject?: string;
}): string {
  const query = skillReflectQuery(input.turnMessages, []);
  const byId = new Map(input.existingSkills.map((s) => [s.id, s]));
  const similar = rankBySimilarity(
    query,
    input.existingSkills.map((s) => ({ id: s.id, text: skillSimilarityText(s) })),
    6,
  )
    .map((hit) => byId.get(hit.id))
    .filter((s): s is SkillRecord => Boolean(s));

  const recoveries = countTargetMatchedRecoveries(input.turnMessages);
  const digest = buildSkillReflectDigest({
    turnMessages: input.turnMessages,
    counters: {
      turnModelIterations: input.turnModelIterations,
      toolErrorCount: recoveries,
      toolRecoveryCount: recoveries,
    },
    skillsRead: [],
    similar: similar.map((s) => {
      const supersededByName = s.supersededBy
        ? byId.get(s.supersededBy)?.name
        : undefined;
      return {
        name: s.name,
        origin: s.origin,
        status: s.status,
        enabled: s.enabled,
        ...(supersededByName ? { supersededByName } : {}),
        description: s.description,
      };
    }),
  });

  const firstUser = input.turnMessages.find((m) => m.role === "user");
  const lastAssistant = [...input.turnMessages]
    .reverse()
    .find((m) => m.role === "assistant" && messageText(m).length > 0);

  const lines: string[] = [
    `Default project scope: ${input.defaultProject ?? "* (universal)"}`,
    `User request: ${firstUser ? messageText(firstUser).replace(/\s+/g, " ").slice(0, 500) : "(none)"}`,
    "",
    digest,
  ];
  if (lastAssistant) {
    lines.push(
      "",
      `Final assistant summary: ${messageText(lastAssistant).replace(/\s+/g, " ").slice(0, 700)}`,
    );
  }
  return lines.join("\n");
}

export function parseSkillCaptureDecision(
  text: string,
): SkillCaptureDecision | null {
  const trimmed = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/, "");
  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const action = typeof obj.action === "string" ? obj.action.trim() : "";
  const reason =
    typeof obj.reason === "string"
      ? obj.reason.replace(/\s+/g, " ").trim().slice(0, 300)
      : "";
  if (action === "skip") {
    return { action: "skip", reason: reason || "not worth capturing" };
  }
  if (action !== "create") return null;
  const name = typeof obj.name === "string" ? obj.name.trim() : "";
  const description =
    typeof obj.description === "string" ? obj.description.trim() : "";
  const body = typeof obj.body === "string" ? obj.body.trim() : "";
  if (!name || !description || !body) return null;
  const project = typeof obj.project === "string" ? obj.project.trim() : undefined;
  return {
    action: "create",
    name,
    description,
    body,
    ...(project ? { project } : {}),
    reason: reason || "captured reusable experience from completed turn",
  };
}

export async function applySkillCaptureDecision(input: {
  decision: SkillCaptureDecision;
  manager: SkillManager;
  defaultProject?: string;
  sessionId?: string;
}): Promise<
  | { status: "skipped"; reason: string }
  | { status: "created"; skillId: string; skillName: string; reason: string }
> {
  if (input.decision.action === "skip") {
    return { status: "skipped", reason: input.decision.reason };
  }
  const existing = input.manager.findSkill(input.decision.name);
  if (existing.record) {
    return {
      status: "skipped",
      reason: `existing skill "${existing.record.name}" already uses this name`,
    };
  }
  const resolvedProject =
    input.decision.project !== undefined
      ? normalizeSkillProject(input.decision.project)
      : input.defaultProject;
  const created = await input.manager.upsertSkill(
    {
      name: input.decision.name,
      description: input.decision.description,
      body: input.decision.body,
      enabled: true,
      ...(resolvedProject !== undefined ? { project: resolvedProject } : {}),
      lifecycle: "probation",
      governance: "auto",
    },
    {
      actor: "reflector",
      reason: input.decision.reason,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    },
  );
  return {
    status: "created",
    skillId: created.id,
    skillName: created.name,
    reason: input.decision.reason,
  };
}
