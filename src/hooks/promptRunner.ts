import { chatCompletionOnce } from "../llm/openaiCompatibleClient.js";
import { noReasoningExtraBody } from "../llm/reasoningDisable.js";
import type { OpenAiCompatibleClientConfig } from "../llm/types.js";
import type {
  HookEventName,
  HookJsonOutput,
  HookLlmCompleteFn,
  HookPayload,
  HookPromptHandler,
} from "./types.js";

const DEFAULT_PROMPT_TIMEOUT_SEC = 30;

export type PromptVerdict = {
  ok: boolean;
  reason?: string;
};

export type PromptHookOutcome =
  | { kind: "ok"; output: HookJsonOutput }
  | { kind: "blocked"; reason: string }
  | { kind: "error"; message: string; timedOut?: boolean };

export function interpolateHookPrompt(
  template: string,
  payload: HookPayload,
): string {
  const serialized = JSON.stringify(payload, null, 2);
  if (template.includes("$ARGUMENTS")) {
    return template.replace(/\$ARGUMENTS/g, serialized);
  }
  return `${template.trim()}\n\nHook event payload:\n${serialized}`;
}

export function parseVerdictJson(rawText: string): PromptVerdict | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [fenced?.[1]?.trim(), trimmed].filter(
    (s): s is string => typeof s === "string" && s.length > 0,
  );
  const braceStart = trimmed.indexOf("{");
  const braceEnd = trimmed.lastIndexOf("}");
  if (braceStart >= 0 && braceEnd > braceStart) {
    candidates.push(trimmed.slice(braceStart, braceEnd + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        continue;
      }
      const obj = parsed as Record<string, unknown>;
      if (typeof obj.ok === "boolean") {
        return {
          ok: obj.ok,
          ...(typeof obj.reason === "string" && obj.reason.trim()
            ? { reason: obj.reason.trim() }
            : {}),
        };
      }
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

export function verdictToHookOutcome(
  event: HookEventName,
  verdict: PromptVerdict,
): PromptHookOutcome {
  if (verdict.ok) {
    return { kind: "ok", output: {} };
  }
  return {
    kind: "blocked",
    reason: verdict.reason || `Blocked by ${event} hook`,
  };
}

export const HOOK_VERDICT_SYSTEM_PROMPT = [
  "You are evaluating a lifecycle hook condition for an AI coding agent.",
  "Respond with ONLY a single JSON object matching this exact schema:",
  '{"ok": true} or {"ok": false, "reason": "concise explanation"}',
  "Do not include markdown prose outside the JSON object.",
].join("\n");

export async function runPromptHook(input: {
  event: HookEventName;
  handler: HookPromptHandler;
  payload: HookPayload;
  llmClient?: OpenAiCompatibleClientConfig;
  completePrompt?: HookLlmCompleteFn;
  signal?: AbortSignal;
}): Promise<PromptHookOutcome> {
  const client = input.llmClient;
  if (!client) {
    return {
      kind: "error",
      message: "Prompt hook requires an active LLM provider client",
    };
  }

  const timeoutSec =
    typeof input.handler.timeout === "number" && input.handler.timeout > 0
      ? input.handler.timeout
      : DEFAULT_PROMPT_TIMEOUT_SEC;
  const timeoutMs = timeoutSec * 1000;
  const effectiveClient: OpenAiCompatibleClientConfig = input.handler.model
    ? { ...client, model: input.handler.model }
    : client;
  const userPrompt = interpolateHookPrompt(input.handler.prompt, input.payload);

  try {
    const content = input.completePrompt
      ? await input.completePrompt({
          client: effectiveClient,
          systemPrompt: HOOK_VERDICT_SYSTEM_PROMPT,
          userPrompt,
          ...(input.handler.model ? { model: input.handler.model } : {}),
          timeoutMs,
          ...(input.signal ? { signal: input.signal } : {}),
        })
      : (
          await chatCompletionOnce(effectiveClient, {
            messages: [
              { role: "system", content: HOOK_VERDICT_SYSTEM_PROMPT },
              { role: "user", content: userPrompt },
            ],
            timeoutMs,
            extraBody: noReasoningExtraBody(effectiveClient),
            ...(input.signal ? { signal: input.signal } : {}),
          })
        ).content;

    const verdict = parseVerdictJson(content);
    if (!verdict) {
      return {
        kind: "error",
        message: "Prompt hook returned invalid verdict JSON",
      };
    }
    return verdictToHookOutcome(input.event, verdict);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const timedOut = /timed out/i.test(message);
    return { kind: "error", message, ...(timedOut ? { timedOut: true } : {}) };
  }
}
