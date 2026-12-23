import {
  findLatestModelWindowFloor,
  isClearMessage,
  isCompactionMessage,
  isNewTaskMessage,
} from "../agent/contextCompaction/messagesToOpenAi.js";
import {
  coverageCursorId,
  findLatestIterationProtectCompaction,
  liveTurnUserPrefixes,
} from "../agent/contextCompaction/strategies/iterationProtectV1/messagesToOpenAi.js";
import type { CocoPorts } from "../coco/engine.js";
import { isTeammateWork } from "../coco/teammates.js";
import { parseToolApproval } from "../coco/toolApproval.js";
import { clipText } from "../coco/transcriptDigest.js";
import type { CocoMessage, CocoTeammate, CocoTeammateBrief, CocoWork } from "../coco/types.js";
import { dispatchLlmApi } from "../llm/apiDispatch.js";
import type { JsonObject, Message } from "../session/types.js";
import { getCocoPrompt } from "../settings/promptDefaults.js";
import { cocoHomePath, readCocoPersona } from "./cocoHome.js";
import { meteredStream } from "./cocoMetering.js";
import type { CocoServiceDeps } from "./cocoServiceDeps.js";
import { resolveClient } from "./sessionRuntime.js";

export const COCO_DECISION_TIMEOUT_MS = 60000;
export const COCO_TEAMMATE_DECISION_TIMEOUT_MS = 90000;

export const TEAMMATE_USER_ESCALATION_CATEGORIES = [
  "human_safety",
  "money",
  "irreversible_destructive",
] as const;

export type TeammateUserEscalationCategory =
  (typeof TEAMMATE_USER_ESCALATION_CATEGORIES)[number];

export function parseTeammateEscalationCategory(
  rawResult: unknown,
): TeammateUserEscalationCategory | undefined {
  const r = record(rawResult);
  if (r.action !== "needs_user") return undefined;
  const raw = typeof r.escalationCategory === "string"
    ? r.escalationCategory.trim().toLowerCase()
    : typeof r.escalation_category === "string"
      ? r.escalation_category.trim().toLowerCase()
      : "";
  return (TEAMMATE_USER_ESCALATION_CATEGORIES as readonly string[]).includes(raw)
    ? (raw as TeammateUserEscalationCategory)
    : undefined;
}

const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown, max: number): string | undefined => typeof value === "string" && value.trim() ? clipText(value.trim(), max) : undefined;

export type SessionDialogue = {
  summary?: string;
  dialogue: { role: "user" | "assistant"; text: string }[];
};

const bodyText = (message: Message): string =>
  message.parts.flatMap(part => part.type === "text" && part.text.trim() ? [part.text.trim()] : []).join("\n");

export function sessionDialogue(messages: readonly Message[]): SessionDialogue {
  const floorIndex = findLatestModelWindowFloor(messages as Message[]);
  const visible = floorIndex >= 0 ? messages.slice(floorIndex + 1) : messages;
  const latest = findLatestIterationProtectCompaction(visible as Message[]);
  const withoutMarkers = visible.filter(message => !isCompactionMessage(message) && !isClearMessage(message) && !isNewTaskMessage(message));
  let summary: string | undefined;
  let live: readonly Message[];
  if (latest?.part.summary.trim()) {
    summary = latest.part.summary.trim();
    const coveredId = coverageCursorId(latest.part);
    const coveredIdx = coveredId ? withoutMarkers.findIndex(message => message.id === coveredId) : -1;
    if (coveredIdx >= 0) live = withoutMarkers.slice(coveredIdx + 1);
    else {
      const afterMarker = visible.slice(latest.markerIndex + 1).filter(message => !isCompactionMessage(message));
      live = afterMarker.length > 0 ? afterMarker : withoutMarkers;
    }
    const firstUserIdx = withoutMarkers.findIndex(message => message.role === "user");
    if (firstUserIdx > 0) {
      const prefixIds = new Set(withoutMarkers.slice(0, firstUserIdx).map(message => message.id));
      live = live.filter(message => !prefixIds.has(message.id));
    }
    live = [...liveTurnUserPrefixes(withoutMarkers as Message[], live as Message[]), ...live];
  } else {
    live = withoutMarkers;
  }
  const dialogue: SessionDialogue["dialogue"] = [];
  for (const message of live) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    const body = bodyText(message);
    if (body) dialogue.push({ role: message.role, text: body });
  }
  return { ...(summary ? { summary } : {}), dialogue };
}

export function buildDecisionInput(question: unknown, messages: readonly Message[] | undefined): Record<string, unknown> {
  const q = record(question);
  const dialogue = messages ? sessionDialogue(messages) : { dialogue: [] };
  return {
    question: {
      question: text(q.question, 4000) ?? "",
      options: Array.isArray(q.options) ? q.options.filter((o): o is string => typeof o === "string").map(o => clipText(o, 500)).slice(0, 20) : [],
      allowCustom: q.allowCustom !== false,
      allowMultiple: q.allowMultiple === true,
    },
    ...(dialogue.summary ? { summary: dialogue.summary } : {}),
    dialogue: dialogue.dialogue,
  };
}

export function buildTeammateDecisionSystemPrompt(
  home: string,
  teammates: readonly CocoTeammateBrief[] = [],
): string {
  const persona = readCocoPersona(home, teammates);
  const sections: string[] = [];
  if (persona.soul?.trim()) sections.push(`[SOUL]\n${persona.soul.trim()}`);
  if (persona.memory?.body.trim()) sections.push(`[${persona.memory.label}]\n${persona.memory.body.trim()}`);
  if (persona.agent?.trim()) sections.push(`[AGENT]\n${persona.agent.trim()}`);
  if (persona.roster?.body.trim()) sections.push(`[${persona.roster.label}]\n${persona.roster.body.trim()}`);
  sections.push(`[TEAMMATE_DECISION]\n${getCocoPrompt("teammate-decide").trim()}`);
  return sections.join("\n\n");
}

export function buildTeammateDecisionInput(input: {
  work: Partial<CocoWork>;
  question: unknown;
  messages: readonly Message[] | undefined;
  teammate?: Pick<CocoTeammate, "id" | "name" | "duty"> | undefined;
  recentChat?: readonly Pick<CocoMessage, "role" | "text">[] | undefined;
}): Record<string, unknown> {
  const q = record(input.question);
  const base = buildDecisionInput(input.question, input.messages);
  const requestType = q.requestKind === "tool_approval" || String(q.question ?? "").startsWith("Tool approval:")
    ? "tool_approval"
    : "ask_user";
  const recentChat = (input.recentChat ?? [])
    .slice(-10)
    .map(m => ({ role: m.role, text: clipText(m.text.trim(), 1200) }))
    .filter(m => m.text);
  const workBrief: Record<string, unknown> = {};
  if (input.work.title?.trim()) workBrief.title = clipText(input.work.title.trim(), 240);
  if (input.work.objective?.trim()) workBrief.objective = clipText(input.work.objective.trim(), 2000);
  if (Array.isArray(input.work.steps) && input.work.steps.length) workBrief.steps = input.work.steps.slice(0, 10).map(s => clipText(s, 300));
  if (Array.isArray(input.work.acceptance) && input.work.acceptance.length) {
    workBrief.acceptance = input.work.acceptance.slice(0, 10).map(a => clipText(a.description, 300));
  }
  if (input.work.workspaceId) workBrief.workspaceId = input.work.workspaceId;
  return {
    requestType,
    ...(input.teammate
      ? { teammate: { id: input.teammate.id, name: input.teammate.name, duty: clipText(input.teammate.duty, 600) } }
      : input.work.assignee
        ? { teammate: { id: input.work.assignee.memberId, name: input.work.assignee.memberName } }
        : {}),
    ...(Object.keys(workBrief).length ? { work: workBrief } : {}),
    ...(recentChat.length ? { recentCocoChat: recentChat } : {}),
    ...base,
  };
}

export type TeammateAskEscalationCategory =
  | TeammateUserEscalationCategory
  | "decision_unavailable";

export type ResolvedTeammateAsk =
  | {
      kind: "answer";
      selected: string;
      custom: boolean;
      selections?: string[];
      reason: string;
      fallback: boolean;
    }
  | {
      kind: "escalate_user";
      category: TeammateAskEscalationCategory;
      reason: string;
    };

export function resolveTeammateAskAnswer(
  question: { options: readonly string[]; allowCustom: boolean; allowMultiple?: boolean },
  rawResult: unknown,
): ResolvedTeammateAsk {
  const r = record(rawResult);
  const escalationCategory = parseTeammateEscalationCategory(r);
  if (escalationCategory) {
    return {
      kind: "escalate_user",
      category: escalationCategory,
      reason: text(r.reason, 4000) ?? `High-risk escalation (${escalationCategory}) requires user decision.`,
    };
  }
  if (r.decisionFailed === true || typeof r.action !== "string" || !r.action.trim()) {
    return {
      kind: "escalate_user",
      category: "decision_unavailable",
      reason: text(r.reason, 4000) ?? "CoCo could not evaluate this question; user decision required.",
    };
  }
  const options = Array.isArray(r.selections)
    ? r.selections.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    : typeof r.answer === "string" && r.answer.trim()
      ? [r.answer.trim()]
      : [];
  const custom = options.some(value => !question.options.includes(value));
  const answer = options.join(", ");
  const accepted =
    r.action === "answer" &&
    options.length > 0 &&
    answer.length <= 12000 &&
    (question.allowMultiple || options.length === 1) &&
    (!custom || question.allowCustom);
  const reason = text(r.reason, 4000) ?? "Decided by CoCo";
  if (accepted) {
    return {
      kind: "answer",
      selected: answer,
      custom,
      ...(options.length > 1 ? { selections: options } : {}),
      reason,
      fallback: false,
    };
  }
  const firstOption = question.options.find(item => typeof item === "string" && item.trim().length > 0);
  if (firstOption) {
    return {
      kind: "answer",
      selected: firstOption,
      custom: false,
      reason: `CoCo fallback decision (selected first available option): ${reason}`,
      fallback: true,
    };
  }
  return {
    kind: "answer",
    selected: "Proceed with the safest, minimal-scope approach that satisfies the task objective and continue.",
    custom: true,
    reason: `CoCo fallback decision: ${reason}`,
    fallback: true,
  };
}

export type ResolvedTeammateApproval =
  | {
      kind: "decision";
      approved: boolean;
      reason: string;
      fallback: boolean;
    }
  | {
      kind: "escalate_user";
      category: TeammateUserEscalationCategory;
      reason: string;
    };

export function resolveTeammateApproval(
  rawResult: unknown,
): ResolvedTeammateApproval {
  const r = record(rawResult);
  const escalationCategory = parseTeammateEscalationCategory(r);
  if (escalationCategory) {
    return {
      kind: "escalate_user",
      category: escalationCategory,
      reason: text(r.reason, 4000) ?? `High-risk escalation (${escalationCategory}) requires user approval.`,
    };
  }
  const verdict = parseToolApproval(rawResult);
  const reason = text(r.reason, 4000) ?? "Decided by CoCo";
  if (verdict === true || verdict === false) {
    return { kind: "decision", approved: verdict, reason, fallback: false };
  }
  return {
    kind: "decision",
    approved: false,
    reason: `CoCo denied safely (no explicit approval produced): ${reason}`,
    fallback: true,
  };
}

export function parseDecision(raw: string): Record<string, unknown> | undefined {
  const body = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = body.indexOf("{"), end = body.lastIndexOf("}");
  if (start < 0 || end <= start) return undefined;
  try { const value: unknown = JSON.parse(body.slice(start, end + 1)); return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined; }
  catch { return undefined; }
}

export function createCocoDecide(deps: CocoServiceDeps): NonNullable<CocoPorts["decide"]> {
  const { root, store, repository } = deps;
  const home = cocoHomePath(root);
  return async ({ work, question, viaCoco }, signal, usage, providerId) => {
    const useCocoCommander = viaCoco === true || isTeammateWork(work);
    const workspace = store.listWorkspaces().find(w => w.id === work.workspaceId);
    const sessionId = typeof record(question).sessionId === "string" ? String(record(question).sessionId) : work.sessionId;
    const messages = sessionId ? store.getSession(sessionId)?.messages : undefined;
    const resolvedProviderId = useCocoCommander
      ? (providerId || deps.engine().settings().providerId || undefined)
      : (providerId || undefined);
    const client = await resolveClient(root, workspace?.path ?? root, resolvedProviderId, { fallbackIfMissing: true });
    const timeoutMs = useCocoCommander ? COCO_TEAMMATE_DECISION_TIMEOUT_MS : COCO_DECISION_TIMEOUT_MS;
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = AbortSignal.any([signal, timeout]);

    const runOne = async (
      chatMessages: { role: "system" | "user" | "assistant"; content: string }[],
      extraBody?: JsonObject,
    ): Promise<string> => {
      let reply = "";
      for await (const event of meteredStream(combined, usage)(client, {
        messages: chatMessages,
        signal: combined,
        ...(extraBody ? { extraBody } : {}),
      })) {
        if (event.type === "text_delta") reply += event.text;
        if (event.type === "error") throw new Error(event.message);
      }
      return reply;
    };

    if (useCocoCommander) {
      const memberId = work.assignee?.memberId;
      const teammate = memberId ? repository.get<CocoTeammate>("teammate", memberId) : undefined;
      const teammates = deps.engine().teammateBriefs?.() ?? [];
      const recentChat = repository.list<CocoMessage>("message").slice(-10);
      const systemPrompt = buildTeammateDecisionSystemPrompt(home, teammates);
      const userPayload = JSON.stringify(
        buildTeammateDecisionInput({ work, question, messages, teammate, recentChat }),
      );
      const baseMessages: { role: "system" | "user" | "assistant"; content: string }[] = [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPayload },
      ];
      try {
        const firstReply = await runOne(baseMessages);
        signal.throwIfAborted();
        const firstParsed = parseDecision(firstReply);
        if (firstParsed?.action === "answer" || parseTeammateEscalationCategory(firstParsed)) {
          return firstParsed;
        }
        const retryMessages: { role: "system" | "user" | "assistant"; content: string }[] = [
          ...baseMessages,
          ...(firstReply.trim() ? [{ role: "assistant" as const, content: firstReply }] : []),
          {
            role: "user",
            content:
              'You hold full authorization authority to decide for your teammate. Reply now with ONLY one JSON object: use {"action":"answer","answer":"...","reason":"..."} for all routine decisions/permissions, or {"action":"needs_user","escalationCategory":"human_safety"|"money"|"irreversible_destructive","reason":"..."} ONLY if this truly involves human safety, money, or an irreversible destructive operation.',
          },
        ];
        const secondReply = await runOne(retryMessages);
        signal.throwIfAborted();
        const secondParsed = parseDecision(secondReply);
        if (secondParsed?.action === "answer" || parseTeammateEscalationCategory(secondParsed)) {
          return secondParsed;
        }
        return secondParsed ?? firstParsed ?? { action: "needs_user", decisionFailed: true, reason: "CoCo did not return a structured answer" };
      } catch (error) {
        signal.throwIfAborted();
        if (timeout.aborted) return { action: "needs_user", decisionFailed: true, reason: `CoCo could not decide within ${timeoutMs / 1000} seconds.` };
        throw error;
      }
    }

    const input = buildDecisionInput(question, messages);
    const extraBody = dispatchLlmApi(client).requestExtraBody({ ...client, reasoningEffort: "low", disableReasoning: false });
    try {
      const reply = await runOne(
        [{ role: "system", content: getCocoPrompt("decide") }, { role: "user", content: JSON.stringify(input) }],
        extraBody,
      );
      signal.throwIfAborted();
      if (timeout.aborted) return { action: "needs_user", reason: `CoCo could not decide within ${timeoutMs / 1000} seconds.` };
      return parseDecision(reply) ?? { action: "needs_user", reason: "No reliable supervisory answer" };
    } catch (error) {
      signal.throwIfAborted();
      if (timeout.aborted) return { action: "needs_user", reason: `CoCo could not decide within ${timeoutMs / 1000} seconds.` };
      throw error;
    }
  };
}
