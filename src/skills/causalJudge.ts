import {
  STEER_CONTINUATION_PART_ID,
  type Message,
  type ToolCallPart,
  type ToolResultPart,
} from "../session/types.js";
import type { SkillUsageVerdict } from "./usage.js";

export type CausalJudgeVerdict = Extract<
  SkillUsageVerdict,
  "helped" | "partial" | "misled" | "irrelevant"
>;

export type CausalJudgment = {
  skill: string;
  verdict: CausalJudgeVerdict;
  diagnosis: string;
};

export type CausalJudgeSkillSnapshot = {
  id: string;
  name: string;
  description: string;
  body: string;
};

export const SKILL_CAUSAL_JUDGE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    judgments: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          skill: { type: "string" },
          verdict: {
            type: "string",
            enum: ["helped", "partial", "misled", "irrelevant"],
          },
          diagnosis: { type: "string" },
        },
        required: ["skill", "verdict", "diagnosis"],
      },
    },
  },
  required: ["judgments"],
} as const;

export const FALLBACK_CAUSAL_JUDGE_PROMPT =
  'Judge each listed skill read in this turn as "helped", "partial", "misled", or "irrelevant" with a concise factual one-sentence diagnosis. Tool errors from unrelated user code do not mean a skill failed. Reply with JSON matching the schema.';

const MAX_TRACE_LINES = 24;
const MAX_SKILL_BODY_CHARS = 2200;
const MAX_PROMPT_CHARS = 10_000;

function isSteerMessage(message: Message): boolean {
  return (
    message.role === "user" &&
    message.parts.some(
      (p) => p.type === "text" && p.id === STEER_CONTINUATION_PART_ID,
    )
  );
}

function clipOneLine(text: string, max: number): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length <= max ? one : `${one.slice(0, max - 1)}…`;
}

function clipTail(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `…${clean.slice(clean.length - (max - 1))}`;
}

function messageText(message: Message): string {
  return message.parts
    .map((p) => (p.type === "text" ? p.text : ""))
    .join(" ")
    .trim();
}

function toolNameOf(call: ToolCallPart): string {
  if (call.name === "tool_call" && typeof call.arguments.name === "string") {
    return call.arguments.name;
  }
  return call.name;
}

function toolArgPreview(call: ToolCallPart): string {
  const args =
    call.name === "tool_call" &&
    call.arguments.arguments &&
    typeof call.arguments.arguments === "object"
      ? (call.arguments.arguments as Record<string, unknown>)
      : (call.arguments as Record<string, unknown>);
  for (const key of ["command", "cmd", "name", "path", "query", "skill"]) {
    const v = args[key];
    if (typeof v === "string" && v.trim()) return clipOneLine(v, 140);
  }
  try {
    return clipOneLine(JSON.stringify(args), 140);
  } catch {
    return "";
  }
}

function resultSummary(part: ToolResultPart): string {
  const raw = part.content
    .map((c) => (c.type === "text" ? c.text : ""))
    .join("\n")
    .trim();
  if (!raw) return "";
  return part.returnCode === 0 ? clipOneLine(raw, 120) : clipTail(raw, 280);
}

export function buildCausalJudgePrompt(input: {
  turnMessages: readonly Message[];
  skills: readonly CausalJudgeSkillSnapshot[];
  outcome: string;
  userFollowUp?: string;
}): string {
  const lines: string[] = [];
  const firstUser = input.turnMessages.find(
    (m) => m.role === "user" && !isSteerMessage(m),
  );
  lines.push(
    `Turn outcome: ${input.outcome}`,
    `User request: ${firstUser ? clipOneLine(messageText(firstUser), 600) : "(none)"}`,
  );

  const steers = input.turnMessages
    .filter(isSteerMessage)
    .map((m) => clipOneLine(messageText(m), 260))
    .filter(Boolean);
  if (steers.length > 0) {
    lines.push("", "User steers during turn:");
    for (const s of steers.slice(0, 5)) lines.push(`- ${s}`);
  }

  const calls = new Map<string, ToolCallPart>();
  const trace: string[] = [];
  for (const msg of input.turnMessages) {
    for (const part of msg.parts) {
      if (part.type === "tool_call") {
        calls.set(part.id, part);
        continue;
      }
      if (part.type !== "tool_result") continue;
      const call = calls.get(part.toolCallId);
      if (!call) continue;
      const name = toolNameOf(call);
      const args = toolArgPreview(call);
      const rc = part.returnCode;
      const res = resultSummary(part);
      const status =
        rc === 0 ? "ok" : rc === 6 ? "denied/cancelled" : `err(rc=${rc})`;
      trace.push(
        `- ${name}(${args}) -> ${status}${rc !== 0 && res ? `: ${res}` : ""}`,
      );
    }
  }
  if (trace.length > 0) {
    const kept =
      trace.length <= MAX_TRACE_LINES
        ? trace
        : [
            ...trace.slice(0, Math.floor(MAX_TRACE_LINES / 2)),
            `… (${trace.length - MAX_TRACE_LINES} intermediate tool calls omitted)`,
            ...trace.slice(-Math.ceil(MAX_TRACE_LINES / 2)),
          ];
    lines.push("", "Tool execution trace:", ...kept);
  }

  const lastAssistant = [...input.turnMessages]
    .reverse()
    .find((m) => m.role === "assistant" && messageText(m).length > 0);
  if (lastAssistant) {
    lines.push(
      "",
      `Final assistant reply: ${clipOneLine(messageText(lastAssistant), 600)}`,
    );
  }

  if (input.userFollowUp?.trim()) {
    lines.push(
      "",
      "Follow-up user message immediately after this turn (treat explicit error/correction reports as strong causal evidence):",
      clipOneLine(input.userFollowUp, 600),
    );
  }

  lines.push("", "Skills read in this turn (judge each one independently):");
  for (const skill of input.skills) {
    lines.push(
      `## ${skill.name}`,
      `description: ${clipOneLine(skill.description, 320)}`,
      skill.body.length <= MAX_SKILL_BODY_CHARS
        ? skill.body
        : `${skill.body.slice(0, MAX_SKILL_BODY_CHARS)}\n…(clipped)`,
      "",
    );
  }

  const full = lines.join("\n");
  return full.length <= MAX_PROMPT_CHARS
    ? full
    : `${full.slice(0, MAX_PROMPT_CHARS - 12)}\n…(clipped)`;
}

const VALID_VERDICTS = new Set<CausalJudgeVerdict>([
  "helped",
  "partial",
  "misled",
  "irrelevant",
]);

export function parseCausalJudgeReply(text: string): CausalJudgment[] | null {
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
  const list = (raw as { judgments?: unknown }).judgments;
  if (!Array.isArray(list)) return null;
  const out: CausalJudgment[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const skill = typeof row.skill === "string" ? row.skill.trim() : "";
    const verdict = typeof row.verdict === "string" ? row.verdict.trim() : "";
    const diagnosis =
      typeof row.diagnosis === "string"
        ? row.diagnosis.replace(/\s+/g, " ").trim().slice(0, 300)
        : "";
    if (!skill || !VALID_VERDICTS.has(verdict as CausalJudgeVerdict)) continue;
    out.push({
      skill,
      verdict: verdict as CausalJudgeVerdict,
      diagnosis: diagnosis || "(no diagnosis)",
    });
  }
  return out;
}

const NEGATIVE_FOLLOWUP_PATTERNS: readonly RegExp[] = [
  /不对|搞错了|做错了|写错了|发错了|改错了|用错了|弄错了|跑错了|方向错了/,
  /还是报错|仍然报错|依然报错|又报错|报错了|失败了|没生效|不生效|不管用|没用|不行|崩了|挂了/,
  /不是这样|不是这个|不要用这个|别用那个|回滚|撤销|改回去|重来|重新来|重新做/,
  /\b(wrong|broken|didn'?t work|does not work|still fails?|still broken|failed|revert|undo|not what i|incorrect|mistake|bad command|outdated|why did you)\b/i,
];

export function looksLikeNegativeFollowUp(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 2000) return false;
  return NEGATIVE_FOLLOWUP_PATTERNS.some((re) => re.test(trimmed));
}
