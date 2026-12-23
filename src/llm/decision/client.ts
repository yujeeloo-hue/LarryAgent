import { agentLogInfo, agentLogWarn } from "../../logging/agentLog.js";
import { buildLlmRequestHeaders } from "../requestHeaders.js";
import { resolveDecisionAdapter } from "./registry.js";
import {
  DecisionError,
  type DecisionAnswer,
  type DecisionAnswers,
  type DecisionChoiceAnswer,
  type DecisionClientConfig,
  type DecisionQuestion,
  type DecisionRequest,
  type DecisionRequestOptions,
  type DecisionResult,
} from "./types.js";

export const DECISION_REQUEST_TIMEOUT_MS = 15_000;
const DECISION_MAX_ATTEMPTS = 3;
const RETRY_AFTER_CAP_MS = 10_000;
const RETRY_STATUSES = new Set([429, 502, 503, 504, 529]);

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function retryAfterMs(response: Response): number | null {
  const raw = response.headers.get("retry-after");
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, RETRY_AFTER_CAP_MS);
  }
  const at = Date.parse(raw);
  return Number.isNaN(at)
    ? null
    : Math.min(Math.max(0, at - Date.now()), RETRY_AFTER_CAP_MS);
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function clampUnit(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function parseCanonicalAnswer(
  question: DecisionQuestion,
  raw: unknown,
): DecisionAnswer | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const answer = raw as Record<string, unknown>;
  if (question.type === "noul") {
    const p = finite(answer.noul);
    if (answer.type !== "noul" || p === null) return undefined;
    const confidence = finite(answer.confidence);
    return {
      type: "noul",
      noul: clampUnit(p),
      ...(confidence !== null ? { confidence: clampUnit(confidence) } : {}),
    };
  }
  if (question.type === "choice") {
    if (
      answer.type !== "choice" ||
      typeof answer.choice !== "string" ||
      !(answer.choice in question.criteria)
    ) {
      return undefined;
    }
    const probabilities: Record<string, number> = {};
    const rawProbabilities =
      answer.probabilities && typeof answer.probabilities === "object"
        ? (answer.probabilities as Record<string, unknown>)
        : {};
    for (const key of Object.keys(question.criteria)) {
      const p = finite(rawProbabilities[key]);
      if (p !== null) probabilities[key] = p;
    }
    if (!(answer.choice in probabilities)) return undefined;
    const confidence = finite(answer.confidence);
    return {
      type: "choice",
      choice: answer.choice,
      probabilities,
      confidence: confidence !== null ? clampUnit(confidence) : 0,
    };
  }
  if (answer.type !== "score") return undefined;
  const score = finite(answer.score);
  if (score === null) return undefined;
  const probabilities: Record<string, number> = {};
  const rawProbabilities =
    answer.probabilities && typeof answer.probabilities === "object"
      ? (answer.probabilities as Record<string, unknown>)
      : {};
  for (let i = 0; i < question.criteria.length; i += 1) {
    const key = String(i);
    const p = finite(rawProbabilities[key]);
    if (p !== null) probabilities[key] = p;
  }
  const legend: Record<string, string> = {};
  const rawLegend =
    answer.legend && typeof answer.legend === "object"
      ? (answer.legend as Record<string, unknown>)
      : {};
  for (let i = 0; i < question.criteria.length; i += 1) {
    const key = String(i);
    const label = rawLegend[key];
    legend[key] = typeof label === "string" ? label : (question.criteria[i] ?? "");
  }
  const confidence = finite(answer.confidence);
  return {
    type: "score",
    score,
    probabilities,
    legend,
    confidence: confidence !== null ? clampUnit(confidence) : 0,
  };
}

export async function askDecision<Q extends Record<string, DecisionQuestion>>(
  client: DecisionClientConfig,
  request: DecisionRequest<Q>,
  options: DecisionRequestOptions = {},
): Promise<DecisionResult<Q>> {
  const doFetch = options.fetchImpl ?? fetch;
  const adapter = resolveDecisionAdapter(client);
  const wire = adapter.buildRequest(client, request);
  const timeoutMs = client.timeoutMs ?? DECISION_REQUEST_TIMEOUT_MS;
  const started = performance.now();
  let lastError: DecisionError | null = null;

  for (let attempt = 1; attempt <= DECISION_MAX_ATTEMPTS; attempt += 1) {
    if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    let response: Response;
    try {
      response = await doFetch(wire.endpoint, {
        method: "POST",
        headers: buildLlmRequestHeaders({
          url: wire.endpoint,
          apiKey: client.apiKey,
          authStyle: wire.authStyle,
          contentType: "application/json",
          accept: "application/json",
          ...(wire.extraHeaders ? { extraHeaders: wire.extraHeaders } : {}),
        }),
        body: wire.body,
        signal,
      });
    } catch (error) {
      if (options.signal?.aborted) throw error;
      lastError = new DecisionError(
        timeout.aborted
          ? `Decision request timed out after ${timeoutMs} ms`
          : `Decision request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (attempt < DECISION_MAX_ATTEMPTS) {
        await sleep(500 * 2 ** (attempt - 1), options.signal);
      }
      continue;
    }

    const raw = await response.text();
    if (!response.ok) {
      const detail = adapter.parseErrorDetail(raw);
      lastError = new DecisionError(
        `${adapter.label} HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
        response.status,
      );
      if (RETRY_STATUSES.has(response.status) && attempt < DECISION_MAX_ATTEMPTS) {
        await sleep(
          retryAfterMs(response) ?? 500 * 2 ** (attempt - 1),
          options.signal,
        );
        continue;
      }
      break;
    }

    let parsed;
    try {
      parsed = adapter.parseResponse(raw, client);
    } catch (error) {
      lastError =
        error instanceof DecisionError
          ? error
          : new DecisionError(error instanceof Error ? error.message : String(error));
      break;
    }

    if (parsed.blockedReason) {
      lastError = new DecisionError(parsed.blockedReason);
      break;
    }

    const answers: Record<string, DecisionAnswer> = {};
    for (const [key, question] of Object.entries(request.questions)) {
      const answer = parseCanonicalAnswer(question, parsed.rawAnswers?.[key]);
      if (answer) answers[key] = answer;
    }
    const elapsedMs = Math.round(performance.now() - started);
    const model = parsed.model || client.model;
    agentLogInfo("decision.request", {
      purpose: options.purpose ?? "decision",
      protocol: adapter.id,
      model,
      questions: Object.keys(request.questions).length,
      answered: Object.keys(answers).length,
      elapsedMs,
      attempts: attempt,
      ...(parsed.inputTokens !== undefined ? { inputTokens: parsed.inputTokens } : {}),
    });
    return {
      model,
      protocol: adapter.id,
      answers: answers as DecisionAnswers<Q>,
      elapsedMs,
      ...(parsed.inputTokens !== undefined ? { inputTokens: parsed.inputTokens } : {}),
    };
  }

  const error = lastError ?? new DecisionError("Decision request failed");
  agentLogWarn("decision.request_failed", {
    purpose: options.purpose ?? "decision",
    protocol: adapter.id,
    model: client.model,
    message: error.message,
    ...(error.status !== undefined ? { status: error.status } : {}),
  });
  throw error;
}

export function choiceProbability(answer: DecisionChoiceAnswer | undefined): number {
  return answer ? (answer.probabilities[answer.choice] ?? 0) : 0;
}

export function choiceMargin(answer: DecisionChoiceAnswer | undefined): number {
  if (!answer) return 0;
  const top = answer.probabilities[answer.choice];
  if (typeof top !== "number" || !Number.isFinite(top)) return 0;
  let runnerUp: number | undefined;
  let count = 0;
  for (const [key, value] of Object.entries(answer.probabilities)) {
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    count += 1;
    if (key !== answer.choice && (runnerUp === undefined || value > runnerUp)) {
      runnerUp = value;
    }
  }
  const second = count >= 2 ? (runnerUp ?? 0) : Math.max(0, 1 - top);
  return clampUnit(top - second);
}
