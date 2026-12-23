import {
  geminiDecisionEndpoint,
  normalizeGeminiModelId,
} from "../../apiProtocol.js";
import {
  DecisionError,
  type DecisionClientConfig,
  type DecisionInputContent,
  type DecisionProtocolAdapter,
  type DecisionQuestion,
  type DecisionRequest,
  type DecisionWireRequest,
  type DecisionWireResponse,
} from "../types.js";

const GEMINI_INPUT_BLOCK_TYPES = new Set([
  "text",
  "image",
  "audio",
  "video",
  "document",
]);

const GEMINI_MIN_CHOICE_OPTIONS = 2;
const GEMINI_MAX_CHOICE_OPTIONS = 255;

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDecisionInputBlock(value: unknown): value is DecisionInputContent {
  if (!isPlainObject(value) || typeof value.type !== "string") return false;
  if (!GEMINI_INPUT_BLOCK_TYPES.has(value.type)) return false;
  if (value.type === "text") return typeof value.text === "string";
  return typeof value.mime_type === "string" && (typeof value.data === "string" || typeof value.uri === "string");
}

function encodeGeminiInput(
  state: unknown,
): string | DecisionInputContent | DecisionInputContent[] {
  if (typeof state === "string") {
    return state.length > 0 ? state : " ";
  }
  if (isDecisionInputBlock(state)) {
    return state;
  }
  if (Array.isArray(state) && state.length > 0 && state.every(isDecisionInputBlock)) {
    return state;
  }
  try {
    const serialized = JSON.stringify(state);
    return serialized && serialized.length > 0 ? serialized : " ";
  } catch {
    const fallback = String(state);
    return fallback.length > 0 ? fallback : " ";
  }
}

function encodeGeminiQuestion(
  key: string,
  question: DecisionQuestion,
): Record<string, unknown> {
  if (question.type === "noul") {
    const encoded: Record<string, unknown> = {
      type: "noul",
      instructions: question.instructions,
    };
    if (question.criteria) {
      const criteria: Record<string, string> = {};
      if (typeof question.criteria.true === "string") {
        criteria.true_description = question.criteria.true;
      }
      if (typeof question.criteria.false === "string") {
        criteria.false_description = question.criteria.false;
      }
      if (Object.keys(criteria).length > 0) encoded.criteria = criteria;
    }
    return encoded;
  }
  if (question.type === "choice") {
    const entries = Object.entries(question.criteria);
    if (
      entries.length < GEMINI_MIN_CHOICE_OPTIONS ||
      entries.length > GEMINI_MAX_CHOICE_OPTIONS
    ) {
      throw new DecisionError(
        `Gemini Decisions choice question "${key}" requires ${GEMINI_MIN_CHOICE_OPTIONS} to ${GEMINI_MAX_CHOICE_OPTIONS} options (got ${entries.length}).`,
      );
    }
    const criteria: Record<string, string> = {};
    for (const [optionId, description] of entries) {
      criteria[optionId] = typeof description === "string" ? description : "";
    }
    return {
      type: "choice",
      instructions: question.instructions,
      criteria,
    };
  }
  const levels = question.criteria
    .map((level) => level.trim())
    .filter((level) => level.length > 0);
  if (
    levels.length < GEMINI_MIN_CHOICE_OPTIONS ||
    levels.length > GEMINI_MAX_CHOICE_OPTIONS
  ) {
    throw new DecisionError(
      `Gemini Decisions score question "${key}" requires ${GEMINI_MIN_CHOICE_OPTIONS} to ${GEMINI_MAX_CHOICE_OPTIONS} non-empty levels (got ${levels.length}).`,
    );
  }
  return {
    type: "score",
    instructions: question.instructions,
    criteria: levels,
  };
}

function computeSeparationConfidence(
  choiceId: string,
  probabilities: Record<string, unknown>,
  fallback: number | undefined,
): number | undefined {
  const top = finite(probabilities[choiceId]);
  if (top === undefined) return fallback;
  let runnerUp: number | undefined;
  let count = 0;
  for (const [key, value] of Object.entries(probabilities)) {
    const p = finite(value);
    if (p === undefined) continue;
    count += 1;
    if (key !== choiceId && (runnerUp === undefined || p > runnerUp)) {
      runnerUp = p;
    }
  }
  const second = count >= 2 ? (runnerUp ?? 0) : Math.max(0, 1 - top);
  return Math.max(0, Math.min(1, top - second));
}

function normalizeGeminiAnswers(
  rawAnswers: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!rawAnswers) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rawAnswers)) {
    if (!isPlainObject(value)) {
      out[key] = value;
      continue;
    }
    if (
      value.type === "choice" &&
      typeof value.choice === "string" &&
      isPlainObject(value.probabilities)
    ) {
      const separation = computeSeparationConfidence(
        value.choice,
        value.probabilities,
        finite(value.confidence),
      );
      out[key] = {
        ...value,
        ...(separation !== undefined ? { confidence: separation } : {}),
      };
      continue;
    }
    out[key] = value;
  }
  return out;
}

function parseGeminiDecisionErrorDetail(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as unknown;
    const root = Array.isArray(parsed) ? parsed[0] : parsed;
    if (isPlainObject(root)) {
      if (isPlainObject(root.error)) {
        const message =
          typeof root.error.message === "string" ? root.error.message.trim() : "";
        const code =
          typeof root.error.code === "string" ? root.error.code.trim() : "";
        if (message && code) return `${code}: ${message}`;
        if (message) return message;
        if (code) return code;
      } else if (typeof root.error === "string" && root.error.trim()) {
        return root.error.trim();
      }
      if (typeof root.message === "string" && root.message.trim()) {
        return root.message.trim();
      }
    }
  } catch {
    return raw.slice(0, 200);
  }
  return raw.trim().slice(0, 200);
}

export const geminiDecisionAdapter: DecisionProtocolAdapter = {
  id: "gemini",
  label: "Gemini Decisions",
  buildRequest(
    client: DecisionClientConfig,
    request: DecisionRequest,
  ): DecisionWireRequest {
    const entries = Object.entries(request.questions);
    if (entries.length === 0) {
      throw new DecisionError("Gemini Decisions requires at least one question.");
    }
    const questions: Record<string, Record<string, unknown>> = {};
    for (const [key, question] of entries) {
      questions[key] = encodeGeminiQuestion(key, question);
    }
    const model = normalizeGeminiModelId(client.model);
    return {
      endpoint: geminiDecisionEndpoint(client.baseUrl),
      authStyle: "google_api_key",
      body: JSON.stringify({
        model,
        input: encodeGeminiInput(request.state),
        questions,
      }),
    };
  },
  parseResponse(raw: string, client: DecisionClientConfig): DecisionWireResponse {
    let parsed: {
      answers?: Record<string, unknown>;
      prompt_feedback?: { block_reason?: unknown; block_reason_message?: unknown };
      usage?: {
        total_input_tokens?: unknown;
        input_tokens?: unknown;
        total_tokens?: unknown;
      };
    };
    try {
      parsed = JSON.parse(raw) as typeof parsed;
    } catch {
      throw new DecisionError("Decision model returned a response that is not JSON");
    }
    const blockReason =
      typeof parsed.prompt_feedback?.block_reason === "string"
        ? parsed.prompt_feedback.block_reason.trim()
        : "";
    const blockMessage =
      typeof parsed.prompt_feedback?.block_reason_message === "string"
        ? parsed.prompt_feedback.block_reason_message.trim()
        : "";
    const blockedReason = blockReason
      ? blockMessage
        ? `Gemini Decisions blocked the input (${blockReason}): ${blockMessage}`
        : `Gemini Decisions blocked the input (${blockReason})`
      : undefined;
    const inputTokens =
      finite(parsed.usage?.total_input_tokens) ??
      finite(parsed.usage?.input_tokens) ??
      finite(parsed.usage?.total_tokens);
    const rawAnswers =
      parsed.answers && typeof parsed.answers === "object"
        ? normalizeGeminiAnswers(parsed.answers)
        : undefined;
    return {
      model: normalizeGeminiModelId(client.model),
      ...(rawAnswers ? { rawAnswers } : {}),
      ...(inputTokens !== undefined ? { inputTokens } : {}),
      ...(blockedReason ? { blockedReason } : {}),
    };
  },
  parseErrorDetail: parseGeminiDecisionErrorDetail,
};
