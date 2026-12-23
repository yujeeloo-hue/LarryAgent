import {
  askDecision,
  choiceProbability,
  type DecisionClientConfig,
  type DecisionQuestion,
} from "../../llm/decision/index.js";
import type { ComputerShortcutRecord } from "./shortcutTypes.js";
import type { ComputerUsePlatform } from "./types.js";

const JEV_INTENT_THRESHOLD = 0.9;
const JEV_CHOICE_PROB_THRESHOLD = 0.85;
const JEV_CHOICE_CONF_THRESHOLD = 0.7;
const MAX_PARAM_LEN = 120;

const COMPOUND_INTENT_RE =
  /[\r\n;；]|(?:然后再|然后帮我|然后把|接着再|接着帮我|顺便再|顺便帮我|并且把|并且帮我|并整理|之后再|同时帮我)|\b(?:and\s+then|then\s+also|after\s+that)\b/i;

const TRIGGER_SLOT_RE = /\{\{?\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}?\}/g;

export type ShortcutMatchResult =
  | {
      matched: true;
      shortcut: ComputerShortcutRecord;
      params: Record<string, string>;
      matchedBy: "template" | "jev";
    }
  | { matched: false; reason: string };

export function hasCompoundIntent(prompt: string): boolean {
  return COMPOUND_INTENT_RE.test(prompt.trim());
}

function escapeRegex(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizePromptForMatch(prompt: string): string {
  return prompt.replace(/\s+/g, " ").trim();
}

function stripOuterQuotes(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if (
      (first === '"' && last === '"') ||
      (first === "'" && last === "'") ||
      (first === "“" && last === "”") ||
      (first === "《" && last === "》") ||
      (first === "「" && last === "」")
    ) {
      return trimmed.slice(1, -1).trim();
    }
  }
  return trimmed;
}

export function matchTriggerTemplate(
  prompt: string,
  trigger: string,
  shortcut: ComputerShortcutRecord,
): Record<string, string> | null {
  const normalizedPrompt = normalizePromptForMatch(prompt);
  const normalizedTrigger = normalizePromptForMatch(trigger);
  if (!normalizedPrompt || !normalizedTrigger) return null;

  const slotNames: string[] = [];
  let pattern = "";
  let cursor = 0;
  for (const match of normalizedTrigger.matchAll(TRIGGER_SLOT_RE)) {
    const idx = match.index ?? 0;
    const literal = normalizedTrigger.slice(cursor, idx);
    if (literal) {
      pattern += escapeRegex(literal).replace(/\\ /g, "\\s*");
    }
    const slot = match[1]!;
    slotNames.push(slot);
    // Capture a non-empty slot value; non-greedy unless at the end.
    const isTail = idx + match[0].length === normalizedTrigger.length;
    pattern += isTail ? "(.+?)" : "(.+?)";
    cursor = idx + match[0].length;
  }
  const tail = normalizedTrigger.slice(cursor);
  if (tail) {
    pattern += escapeRegex(tail).replace(/\\ /g, "\\s*");
  }

  // Optional polite lead-in ("请帮我" / "帮我" / "please") and trailing punctuation.
  const full = new RegExp(
    `^(?:(?:请|请帮我|帮我|帮忙|麻烦|please\\s+)\\s*)?${pattern}\\s*[。！!？?.]*$`,
    "i",
  );
  const m = normalizedPrompt.match(full);
  if (!m) return null;

  const extracted: Record<string, string> = {};
  for (let i = 0; i < slotNames.length; i += 1) {
    const key = slotNames[i]!;
    const rawVal = stripOuterQuotes(m[i + 1] ?? "");
    if (!rawVal || rawVal.length > MAX_PARAM_LEN || hasCompoundIntent(rawVal)) {
      return null;
    }
    extracted[key] = rawVal;
  }

  for (const [paramName, spec] of Object.entries(shortcut.params)) {
    if (spec.required && !extracted[paramName]) {
      return null;
    }
  }
  return extracted;
}

function keywordOverlapScore(promptLower: string, shortcut: ComputerShortcutRecord): number {
  const tokens = new Set<string>(shortcut.keywords.map((k) => k.toLowerCase()).filter(Boolean));
  if (tokens.size === 0) return 0;
  let matched = 0;
  for (const token of tokens) {
    if (promptLower.includes(token)) matched += 1;
  }
  return matched / tokens.size;
}

function isEligibleForZeroRound(
  shortcut: ComputerShortcutRecord,
  platform: ComputerUsePlatform,
): boolean {
  return (
    shortcut.platform === platform &&
    shortcut.status === "active" &&
    shortcut.risk === "safe" &&
    shortcut.consecutiveFailures < 2 &&
    shortcut.steps.length >= 2
  );
}

export async function matchComputerShortcut(input: {
  prompt: string;
  platform: ComputerUsePlatform;
  shortcuts: readonly ComputerShortcutRecord[];
  jevClient?: DecisionClientConfig | null;
  signal?: AbortSignal;
}): Promise<ShortcutMatchResult> {
  const prompt = normalizePromptForMatch(input.prompt);
  if (!prompt || prompt.length > 260) {
    return { matched: false, reason: "prompt_length" };
  }
  if (hasCompoundIntent(prompt)) {
    return { matched: false, reason: "compound_intent" };
  }

  const candidates = input.shortcuts.filter((s) => isEligibleForZeroRound(s, input.platform));
  if (candidates.length === 0) {
    return { matched: false, reason: "no_eligible_shortcuts" };
  }

  // Tier 1: Deterministic anchored template matching (0 model calls, supports parameterized shortcuts).
  const ordered = [...candidates].sort((a, b) => b.runs - a.runs || b.updatedAt - a.updatedAt);
  for (const shortcut of ordered) {
    for (const trigger of shortcut.triggers) {
      const params = matchTriggerTemplate(prompt, trigger, shortcut);
      if (params !== null) {
        return { matched: true, shortcut, params, matchedBy: "template" };
      }
    }
  }

  // Tier 2: Parameterless shortcuts confirmed by System One Jev model (fast, high threshold).
  if (!input.jevClient) {
    return { matched: false, reason: "no_template_match" };
  }
  const promptLower = prompt.toLowerCase();
  const parameterless = ordered
    .filter((s) => Object.values(s.params).every((p) => !p.required))
    .map((s) => ({ shortcut: s, score: keywordOverlapScore(promptLower, s) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);

  if (parameterless.length === 0) {
    return { matched: false, reason: "no_keyword_candidate" };
  }

  const byId = new Map<string, ComputerShortcutRecord>();
  const criteria: Record<string, string> = { none: "No listed shortcut matches the user's complete request." };
  parameterless.forEach(({ shortcut }, i) => {
    const id = `s${i + 1}`;
    byId.set(id, shortcut);
    criteria[id] = `${shortcut.title} (examples: ${shortcut.triggers.slice(0, 2).join(" / ")})`;
  });

  const questions = {
    shortcut: {
      type: "choice",
      instructions: "Which listed desktop shortcut accomplishes the exact user request? Choose none if uncertain.",
      criteria,
    },
    exact_intent: {
      type: "noul",
      instructions: "Does the chosen shortcut match the user's exact intended action?",
    },
    no_extra_goal: {
      type: "noul",
      instructions: "Does the chosen shortcut fully cover the user's request with no extra unaddressed steps or constraints?",
    },
  } satisfies Record<string, DecisionQuestion>;

  try {
    const result = await askDecision(
      input.jevClient,
      { state: { userRequest: prompt }, questions },
      { purpose: "computer_shortcut_match", ...(input.signal ? { signal: input.signal } : {}) },
    );
    const chosen = result.answers.shortcut;
    const exact = result.answers.exact_intent?.noul ?? 0;
    const complete = result.answers.no_extra_goal?.noul ?? 0;
    const hit = chosen && chosen.choice !== "none" ? byId.get(chosen.choice) : undefined;
    if (
      hit &&
      choiceProbability(chosen!) >= JEV_CHOICE_PROB_THRESHOLD &&
      chosen!.confidence >= JEV_CHOICE_CONF_THRESHOLD &&
      exact >= JEV_INTENT_THRESHOLD &&
      complete >= JEV_INTENT_THRESHOLD
    ) {
      return { matched: true, shortcut: hit, params: {}, matchedBy: "jev" };
    }
  } catch (err) {
    if (input.signal?.aborted) throw err;
  }

  return { matched: false, reason: "below_threshold" };
}
