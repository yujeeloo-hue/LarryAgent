import type { OpenAiChatMessage } from "../../llm/types.js";
import {
  categorizeContextMessage,
  clippedWireMessages,
} from "../contextMessageCategory.js";
import type { Message, SessionPlan } from "../../session/types.js";
import {
  formatPlanSummary,
  isActivePlan,
  planStepStatusesKey,
} from "../../session/plan.js";
import { planFrontierLines } from "../roles/overlays.js";
import { isClearMessage, isNewTaskMessage } from "./messagesToOpenAi.js";

export const PLAN_PIN_HEADER =
  "In-progress plan (kept verbatim across context compaction; any plan tool result after this point supersedes it):";

const PLAN_JSON_PREFIX = "plan_json:";
const PLAN_RESULT_EXTRA_TEXT_SLACK = 400;

export type PlanPinLevel = "full" | "compact" | "frontier";

export type PlanPin = {
  toolCallId: string;
  text: string;
  plan?: SessionPlan;
};

type PlanToolResult = PlanPin & {
  planId: string | null;
  statusesKey: string;
};

function withoutPlanJson(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => !line.startsWith(PLAN_JSON_PREFIX))
    .join("\n")
    .trim();
}

function parsePlanResult(message: Message): PlanToolResult | null {
  if (message.role !== "tool" || !message.toolCallId) return null;
  for (const part of message.parts) {
    if (part.type !== "tool_result" || part.returnCode !== 0) continue;
    const text = part.content
      .filter((p): p is Extract<typeof p, { type: "text" }> => p.type === "text")
      .map((p) => p.text)
      .join("\n");
    const jsonLine = text
      .split(/\r?\n/)
      .find((line) => line.startsWith(PLAN_JSON_PREFIX));
    if (!jsonLine) continue;
    let planId: string | null = null;
    let statusesKey = "";
    let parsedPlan: SessionPlan | undefined;
    try {
      const parsed = JSON.parse(jsonLine.slice(PLAN_JSON_PREFIX.length)) as SessionPlan;
      planId = typeof parsed.id === "string" ? parsed.id : null;
      statusesKey = planStepStatusesKey(parsed);
      if (planId && Array.isArray(parsed.steps)) {
        parsedPlan = parsed;
      }
    } catch {
    }
    let kept = withoutPlanJson(text);
    if (!kept) return null;
    if (parsedPlan) {
      const canonical = withoutPlanJson(formatPlanSummary(parsedPlan));
      // Guard against bloated tool outputs wrapping extra noise around a plan summary.
      if (canonical && kept.length > canonical.length + PLAN_RESULT_EXTRA_TEXT_SLACK) {
        kept = canonical;
      }
    }
    return {
      toolCallId: message.toolCallId,
      text: kept,
      ...(parsedPlan ? { plan: parsedPlan } : {}),
      planId,
      statusesKey,
    };
  }
  return null;
}

function newestResultOf(
  messages: Message[],
  planId: string,
): PlanToolResult | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]!;
    if (isClearMessage(message) || isNewTaskMessage(message)) return null;
    const result = parsePlanResult(message);
    if (result?.planId === planId) return result;
  }
  return null;
}

export function activePlanPin(
  scope: Message[],
  plan: SessionPlan | null | undefined,
  transcript: Message[] = scope,
): PlanPin | null {
  if (!isActivePlan(plan)) return null;
  const inScope = newestResultOf(scope, plan.id);
  if (!inScope) return null;
  const isNewest = newestResultOf(transcript, plan.id)?.toolCallId === inScope.toolCallId;
  if (isNewest && inScope.statusesKey !== planStepStatusesKey(plan)) {
    return {
      toolCallId: inScope.toolCallId,
      text: withoutPlanJson(formatPlanSummary(plan)),
      plan,
    };
  }
  return {
    toolCallId: inScope.toolCallId,
    text: inScope.text,
    plan: isNewest ? plan : (inScope.plan ?? plan),
  };
}

/**
 * Fallback pin directly from live Session.plan when hard-truncating a sliced window
 * that no longer contains the original create_plan/update_plan tool result.
 */
export function activePlanPinForHardTruncate(
  scope: Message[],
  plan: SessionPlan | null | undefined,
  transcript: Message[] = scope,
): PlanPin | null {
  if (!isActivePlan(plan)) return null;
  const found = activePlanPin(scope, plan, transcript);
  if (found) return found;
  return {
    toolCallId: plan.createToolCallId || "",
    text: withoutPlanJson(formatPlanSummary(plan)),
    plan,
  };
}

export function formatCompactPlanSummary(plan: SessionPlan): string {
  const completed = plan.steps.filter((s) => s.status === "completed");
  const cancelled = plan.steps.filter((s) => s.status === "cancelled");
  const active = plan.steps.filter((s) => s.status === "in_progress" || s.status === "pending");
  const lines = [
    `Plan "${plan.title}" [${plan.status}] ${completed.length}/${plan.steps.length} done`,
  ];
  if (completed.length > 0) {
    lines.push(`- [completed ×${completed.length}] ${completed.map((s) => s.id).join(", ")}`);
  }
  if (cancelled.length > 0) {
    lines.push(`- [cancelled ×${cancelled.length}] ${cancelled.map((s) => s.id).join(", ")}`);
  }
  for (const step of active) {
    lines.push(`- [${step.status}] ${step.id}: ${step.title}`);
  }
  return lines.join("\n");
}

export function formatPlanPin(pin: PlanPin, level: PlanPinLevel = "full"): string {
  if (level === "compact" && pin.plan) {
    return `${PLAN_PIN_HEADER}\n${formatCompactPlanSummary(pin.plan)}`;
  }
  if (level === "frontier" && pin.plan) {
    const frontier = planFrontierLines(pin.plan).join("\n");
    if (frontier) return `${PLAN_PIN_HEADER}\n${frontier}`;
  }
  return `${PLAN_PIN_HEADER}\n${pin.text}`;
}

function wireText(content: OpenAiChatMessage["content"]): string {
  if (typeof content === "string") return content;
  if (!content) return "";
  return content
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("\n");
}

export function isPlanPinSatisfiedOnWire(
  messages: readonly OpenAiChatMessage[],
  pin: PlanPin,
  level: PlanPinLevel = "full",
): boolean {
  const pinText = formatPlanPin(pin, level);
  const fullText = level === "full" ? pinText : formatPlanPin(pin, "full");
  const frontierBody =
    level === "frontier" && pin.plan
      ? planFrontierLines(pin.plan).join("\n")
      : "";

  return messages.some((m) => {
    if (
      pin.toolCallId &&
      m.role === "tool" &&
      m.tool_call_id === pin.toolCallId &&
      !clippedWireMessages.has(m)
    ) {
      return true;
    }
    const text = wireText(m.content);
    if (m.role === "system" && (text.includes(pinText) || text.includes(fullText))) {
      return true;
    }
    if (frontierBody && m.role === "user" && text.includes(frontierBody)) {
      return true;
    }
    return false;
  });
}

export function ensurePlanPinOnWire(
  messages: OpenAiChatMessage[],
  insertAt: number,
  pin: PlanPin | null,
  level: PlanPinLevel = "full",
): OpenAiChatMessage[] {
  if (!pin) return messages;
  if (isPlanPinSatisfiedOnWire(messages, pin, level)) return messages;
  const pinText = formatPlanPin(pin, level);
  const at = Math.max(0, Math.min(insertAt, messages.length));
  return [
    ...messages.slice(0, at),
    categorizeContextMessage({ role: "system", content: pinText }, "compactedHistory"),
    ...messages.slice(at),
  ];
}
