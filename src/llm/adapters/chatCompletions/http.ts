import {
  agentLogError,
  agentLogFullRequest,
  agentLogInfo,
  agentLogWarn,
  isFullLlmRequestLogEnabled,
  truncateForLog,
} from "../../../logging/agentLog.js";
import { summarizeRequestPrefix } from "../../../logging/requestPrefixHash.js";
import type { JsonObject } from "../../../shared/jsonTypes.js";
import { parseToolArgumentsRaw } from "../../../shared/validateToolArguments.js";
import { modelEndpoint } from "../../apiProtocol.js";
import {
  appendToolCallArguments,
  toolCallArgumentsDeltaToString,
} from "../../appendToolCallArguments.js";
import { glmToolStreamBody } from "../../glmToolStream.js";
import { llmActivityKey, recordLlmEndpointActivity } from "../../healthActivity.js";
import {
  HUNYUAN_RATE_LIMIT_MAX_ATTEMPTS,
  HUNYUAN_RETRY_AFTER_CAP_MS,
  hunyuanBackoffMs,
  hunyuanCooldownRemaining,
  isHunyuanRateLimitClient,
  noteHunyuanRateLimit,
} from "./hunyuanRateLimit.js";
import {
  beginLlmTimelineEntry,
  type LlmTimelineEntry,
} from "../../llmTimeline/recorder.js";
import type { StreamEvent, StreamToolCallDeltaEvent } from "../../streamEvents.js";
import { parseOpenAiUsage } from "../../parseUsage.js";
import {
  buildLlmRequestHeaders,
  resolvePromptCacheKey,
} from "../../requestHeaders.js";
import type {
  ChatResponseFormat,
  LlmRequestMeta,
  OpenAiChatMessage,
  OpenAiCompatibleClientConfig,
  OpenAiToolDefinition,
  StreamChatOptions,
} from "../../types.js";
import { DEFAULT_LLM_REQUEST_TIMEOUT_MS } from "../../types.js";
import type {
  LlmCompleteOptions,
  LlmCompleteResult,
} from "../../canonicalTypes.js";

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

function isJsonSchemaResponseFormatUnsupported(
  httpStatus: number,
  message: string,
): boolean {
  if (httpStatus !== 400 && httpStatus !== 422) return false;
  const lower = message.toLowerCase();
  return (
    lower.includes("response_format") &&
    (lower.includes("unavailable") ||
      lower.includes("json_schema") ||
      lower.includes("not support"))
  );
}

function isNonStreamUnsupported(
  httpStatus: number,
  message: string,
): boolean {
  if (httpStatus !== 400 && httpStatus !== 422) return false;
  const lower = message.toLowerCase();
  return (
    lower.includes("non-stream") ||
    lower.includes("nonstream") ||
    lower.includes("stream is required") ||
    lower.includes("streaming is required") ||
    lower.includes("stream must be") ||
    (lower.includes("stream") &&
      (lower.includes("not supported") || lower.includes("unsupported")))
  );
}

function truncateJson(value: unknown): string {
  try {
    return truncateForLog(JSON.stringify(value));
  } catch {
    return truncateForLog(String(value));
  }
}

function safeTimelineReqRaw(payload: Record<string, unknown>): string {
  try {
    return JSON.stringify(payload);
  } catch {
    return '{"error":"request payload not serializable"}';
  }
}

function withPromptCacheBody(
  body: JsonObject,
  promptCacheKey: string | undefined,
  extraBody: JsonObject | undefined,
): JsonObject {
  return {
    ...body,
    ...(promptCacheKey ? { prompt_cache_key: promptCacheKey } : {}),
    ...(extraBody ?? {}),
  };
}

function llmFields(
  config: OpenAiCompatibleClientConfig,
  meta: LlmRequestMeta | undefined,
  extra?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    model: config.model,
    host: hostOf(config.baseUrl),
    ...(meta?.sessionId ? { sessionId: meta.sessionId } : {}),
    ...(meta?.iteration !== undefined ? { iteration: meta.iteration } : {}),
    ...(meta?.purpose ? { purpose: meta.purpose } : {}),
    ...extra,
  };
}

function logFullLlmRequestIfEnabled(
  config: OpenAiCompatibleClientConfig,
  meta: LlmRequestMeta | undefined,
  messages: OpenAiChatMessage[],
  tools?: OpenAiToolDefinition[],
): void {
  if (!isFullLlmRequestLogEnabled()) return;

  const prefix = summarizeRequestPrefix(messages, tools);
  const segmentMap: Record<string, { present: boolean; hash: string | null; charLen: number }> =
    {};
  for (const seg of prefix.segments) {
    segmentMap[seg.id] = {
      present: seg.present,
      hash: seg.hash,
      charLen: seg.charLen,
    };
  }

  agentLogInfo(
    "llm.request.prefix",
    llmFields(config, meta, {
      messageCount: prefix.messageCount,
      toolDefCount: prefix.toolDefCount,
      toolsHash: prefix.toolsHash,
      toolsNames: prefix.toolsNames,
      transcriptStartIndex: prefix.transcriptStartIndex,
      segments: segmentMap,
    }),
  );

  agentLogFullRequest(
    "llm.request.full",
    llmFields(config, meta, {
      messageCount: messages.length,
      toolDefCount: tools?.length ?? 0,
      prefix: segmentMap,
      toolsHash: prefix.toolsHash,
      toolsNames: prefix.toolsNames,
      messages,
      ...(tools && tools.length > 0 ? { tools } : {}),
    }),
  );
}

type ToolCallAcc = {
  id: string;
  name: string;
  argumentsRaw: string;
};

const MAX_ATTEMPTS = 3;

const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);
const RETRY_AFTER_CAP_MS = 10_000;
export const DEFAULT_LLM_COMPACT_TIMEOUT_MS = 120_000;

function createRequestAbort(input: {
  signal?: AbortSignal;
  timeoutMs?: number;
}): {
  signal: AbortSignal;
  clearTimeout: () => void;
  dispose: () => void;
  didTimeout: () => boolean;
  timeoutMs: number;
} {
  const timeoutMs =
    typeof input.timeoutMs === "number" && Number.isFinite(input.timeoutMs)
      ? Math.floor(input.timeoutMs)
      : DEFAULT_LLM_REQUEST_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;

  const onCallerAbort = (): void => {
    controller.abort();
  };
  if (input.signal) {
    if (input.signal.aborted) {
      if (timer) clearTimeout(timer);
      controller.abort();
    } else {
      input.signal.addEventListener("abort", onCallerAbort, { once: true });
    }
  }

  const clearTimer = (): void => {
    if (timer) clearTimeout(timer);
  };

  return {
    signal: controller.signal,
    clearTimeout: clearTimer,
    dispose: () => {
      clearTimer();
      input.signal?.removeEventListener("abort", onCallerAbort);
    },
    didTimeout: () => timedOut,
    timeoutMs,
  };
}

function ensureRequestActive(
  requestAbort: ReturnType<typeof createRequestAbort>,
  callerSignal: AbortSignal | undefined,
  response: Response,
): void {
  const timedOut = requestAbort.didTimeout();
  if (!callerSignal?.aborted && !requestAbort.signal.aborted && !timedOut) return;
  void response.body?.cancel().catch(() => {});
  if (callerSignal?.aborted || !timedOut) throw new Error("Request cancelled");
  throw new Error(`Request timed out after ${requestAbort.timeoutMs}ms`);
}

function chatCompletionsUrl(config: OpenAiCompatibleClientConfig): string {
  return modelEndpoint(config, "chat_completions");
}

export function llmEndpointKey(config: {
  baseUrl: string;
  apiKey: string;
  model?: string;
  rawEndpoint?: boolean;
  apiProtocol?: NonNullable<OpenAiCompatibleClientConfig["apiProtocol"]>;
}): string {
  return llmActivityKey({
    endpointUrl: modelEndpoint(config),
    apiKey: config.apiKey,
    ...(config.model !== undefined ? { model: config.model } : {}),
  });
}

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

function backoffMs(attempt: number): number {
  return 500 * 2 ** (attempt - 1);
}

function retryAfterMs(response: Response, capMs = RETRY_AFTER_CAP_MS): number | null {
  const raw = response.headers.get("retry-after");
  if (!raw) return null;
  const asSeconds = Number(raw);
  if (Number.isFinite(asSeconds) && asSeconds >= 0) {
    return Math.min(asSeconds * 1000, capMs);
  }
  const asDate = Date.parse(raw);
  if (!Number.isNaN(asDate)) {
    return Math.min(Math.max(0, asDate - Date.now()), capMs);
  }
  return null;
}

function resolveAttemptLimit(hunyuan: boolean, requested: number | undefined): number {
  const cap = hunyuan ? HUNYUAN_RATE_LIMIT_MAX_ATTEMPTS : MAX_ATTEMPTS;
  if (requested === undefined || !Number.isFinite(requested)) return cap;
  return Math.max(1, Math.min(cap, Math.floor(requested)));
}

function applyHttpRetry(
  response: Response,
  attempt: number,
  hunyuan: boolean,
  attemptLimit: number,
  endpointKey: string,
): { retry: boolean; waitMs: number } {
  const rateLimited = hunyuan && response.status === 429;
  const waitMs = rateLimited
    ? (retryAfterMs(response, HUNYUAN_RETRY_AFTER_CAP_MS) ?? hunyuanBackoffMs(attempt))
    : (retryAfterMs(response) ?? backoffMs(attempt));
  if (rateLimited) noteHunyuanRateLimit(endpointKey, waitMs);
  const limit = rateLimited ? attemptLimit : Math.min(attemptLimit, MAX_ATTEMPTS);
  return {
    retry: RETRYABLE_STATUS.has(response.status) && attempt < limit,
    waitMs,
  };
}

function httpErrorMessage(status: number, raw: string): string {
  let message = `HTTP ${status}`;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "error" in parsed &&
      typeof (parsed as { error?: { message?: unknown } }).error?.message ===
        "string"
    ) {
      message = (parsed as { error: { message: string } }).error.message;
    } else if (raw.trim()) {
      message = raw.trim().slice(0, 500);
    }
  } catch {
    if (raw.trim()) message = raw.trim().slice(0, 500);
  }
  return message;
}

function usageFromChunk(
  data: unknown,
): { event: StreamEvent; raw: unknown } | null {
  if (typeof data !== "object" || data === null || !("usage" in data)) {
    return null;
  }
  const raw = (data as { usage?: unknown }).usage;
  const event = parseOpenAiUsage(raw);
  if (!event) return null;
  return { event, raw };
}

function incompleteCompletionMessage(finishReason: unknown): string | undefined {
  if (finishReason === "length" || finishReason === "content_filter") {
    return `Model response is incomplete (finish_reason: ${finishReason})`;
  }
  return undefined;
}

async function* parseSseStream(
  response: Response,
  signal?: AbortSignal,
  onUsageRaw?: (raw: unknown) => void,
): AsyncGenerator<StreamEvent, void, undefined> {
  if (!response.body) {
    yield { type: "error", message: "Response body is empty" };
    yield { type: "done", reason: "error" };
    return;
  }

  const toolCalls = new Map<number, ToolCallAcc>();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let sawError = false;
  let sawCompletionMarker = false;
  let sawDone = false;

  const cancelReader = (): void => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", cancelReader, { once: true });
  if (signal?.aborted) cancelReader();

  const flushToolCalls = function* (): Generator<StreamEvent, void, undefined> {
    for (const call of toolCalls.values()) {
      if (signal?.aborted) return;
      if (!call.id || !call.name) continue;
      const parsed = parseToolArgumentsRaw(call.argumentsRaw);
      const event: Extract<StreamEvent, { type: "tool_call" }> = {
        type: "tool_call",
        id: call.id,
        name: call.name,
        argumentsRaw: call.argumentsRaw,
        arguments: parsed.value,
      };
      if (!parsed.ok) {
        event.argumentsError = parsed.error;
      }
      yield event;
    }
  };

  const consumeLines = function* (atEof: boolean): Generator<StreamEvent, void, undefined> {
    while (buffer.length > 0 && !sawDone && !signal?.aborted) {
      const sep = buffer.indexOf("\n");
      if (sep < 0 && !atEof) break;
      let line = sep < 0 ? buffer : buffer.slice(0, sep);
      buffer = sep < 0 ? "" : buffer.slice(sep + 1);
      line = line.replace(/\r$/, "").trim();
      if (!line || line.startsWith(":")) continue;
      if (!line.startsWith("data:")) continue;

      const payload = line.slice(5).trim();
      if (!payload) continue;
      if (payload === "[DONE]") {
        sawDone = true;
        sawCompletionMarker = true;
        return;
      }

      let data: unknown;
      try {
        data = JSON.parse(payload);
      } catch {
        sawError = true;
        yield { type: "error", message: "Invalid JSON in model stream" };
        continue;
      }

      if (typeof data !== "object" || data === null) {
        sawError = true;
        yield { type: "error", message: "Invalid model stream payload" };
        continue;
      }

      if ("error" in data && data.error !== null && data.error !== undefined) {
        const error = data.error;
        const message = typeof error === "string"
          ? error
          : typeof error === "object" && "message" in error && typeof error.message === "string"
            ? error.message
            : "";
        sawError = true;
        yield {
          type: "error",
          message: message.trim() ? message : "Model stream reported an error",
        };
        continue;
      }

      const parsedUsage = usageFromChunk(data);
      if (parsedUsage) {
        onUsageRaw?.(parsedUsage.raw);
        yield parsedUsage.event;
      }

      const choice = (
        data as {
          choices?: Array<{
            finish_reason?: string | null;
            delta?: {
              content?: string | null;
              reasoning_content?: string | null;
              reasoning?: string | null;
              tool_calls?: Array<{
                index?: number;
                id?: string;
                function?: { name?: string; arguments?: unknown };
              }>;
            };
          }>;
        }
      ).choices?.[0];
      if (typeof choice?.finish_reason === "string" && choice.finish_reason) {
        sawCompletionMarker = true;
        const message = incompleteCompletionMessage(choice.finish_reason);
        if (message) {
          sawError = true;
          yield { type: "error", message };
        }
      }
      const delta = choice?.delta;
      if (!delta) continue;

      if (typeof delta.content === "string" && delta.content.length > 0) {
        yield { type: "text_delta", text: delta.content };
      }

      const reasoningDelta =
        typeof delta.reasoning_content === "string" &&
        delta.reasoning_content.length > 0
          ? delta.reasoning_content
          : typeof delta.reasoning === "string" && delta.reasoning.length > 0
            ? delta.reasoning
            : null;
      if (reasoningDelta) {
        yield { type: "reasoning_delta", text: reasoningDelta };
      }

      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const index = tc.index ?? 0;
          const current = toolCalls.get(index) ?? {
            id: "",
            name: "",
            argumentsRaw: "",
          };
          if (typeof tc.id === "string" && tc.id.length > 0) {
            current.id = tc.id;
          }
          const nameDelta = tc.function?.name;
          if (typeof nameDelta === "string" && nameDelta.length > 0) {
            current.name += nameDelta;
            yield {
              type: "tool_call_delta",
              id: current.id || `pending-${index}`,
              name: current.name,
              argumentsRawDelta: "",
            } satisfies StreamToolCallDeltaEvent;
          }
          const argsDelta = toolCallArgumentsDeltaToString(
            tc.function?.arguments,
          );
          if (argsDelta.length > 0) {
            current.argumentsRaw = appendToolCallArguments(
              current.argumentsRaw,
              argsDelta,
            );
            const deltaEvent: StreamToolCallDeltaEvent = current.name
              ? {
                  type: "tool_call_delta",
                  id: current.id || `pending-${index}`,
                  name: current.name,
                  argumentsRawDelta: argsDelta,
                }
              : {
                  type: "tool_call_delta",
                  id: current.id || `pending-${index}`,
                  argumentsRawDelta: argsDelta,
                };
            yield deltaEvent;
          }
          toolCalls.set(index, current);
        }
      }
    }
  };

  try {
    while (!sawDone && !signal?.aborted) {
      const { done, value } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        yield* consumeLines(true);
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      yield* consumeLines(false);
    }

    if (signal?.aborted) {
      yield { type: "error", message: "Request cancelled" };
      yield { type: "done", reason: "cancelled" };
    } else {
      if (!sawCompletionMarker && !sawError) {
        sawError = true;
        yield { type: "error", message: "Model stream ended before completion" };
      }
      if (!sawError) yield* flushToolCalls();
      yield {
        type: "done",
        reason: signal?.aborted ? "cancelled" : sawError ? "error" : "completed",
      };
    }
  } catch (err) {
    const cancelled = signal?.aborted === true;
    const message = err instanceof Error ? err.message : String(err);
    yield {
      type: "error",
      message: cancelled ? "Request cancelled" : message,
    };
    yield { type: "done", reason: cancelled ? "cancelled" : "error" };
  } finally {
    signal?.removeEventListener("abort", cancelReader);
    cancelReader();
    reader.releaseLock();
  }
}

function stripInternalMessageFields(
  messages: readonly OpenAiChatMessage[],
): OpenAiChatMessage[] {
  return messages.map(
    ({ responsesOutput: _native, thinking_blocks: _thinkingBlocks, ...message }) => {
    if (!message.tool_calls?.some((call) => call.thoughtSignature !== undefined)) {
      return message;
    }
    return {
      ...message,
      tool_calls: message.tool_calls.map(
        ({ thoughtSignature: _sig, ...call }) => call,
      ),
    };
  });
}

export async function* streamChatCompletion(
  config: OpenAiCompatibleClientConfig,
  options: StreamChatOptions,
): AsyncGenerator<StreamEvent, void, undefined> {
  options = { ...options, messages: stripInternalMessageFields(options.messages) };
  const meta = options.meta;
  if (!meta?.sessionId) {
    yield* streamChatCompletionImpl(config, options);
    return;
  }
  const timeline = beginLlmTimelineEntry({
    sessionId: meta.sessionId,
    ...(meta.parentSessionId ? { parentSessionId: meta.parentSessionId } : {}),
    ...(meta.subagentId ? { subagentId: meta.subagentId } : {}),
    ...(meta.purpose ? { purpose: meta.purpose } : {}),
    ...(meta.iteration !== undefined ? { iteration: meta.iteration } : {}),
    model: config.model,
    stream: true,
    messageCount: options.messages.length,
    toolDefCount: options.tools?.length ?? 0,
    reqRaw: safeTimelineReqRaw({
      model: config.model,
      stream: true,
      messages: options.messages,
      ...(options.tools?.length ? { tools: options.tools } : {}),
    }),
  });
  if (!timeline) {
    yield* streamChatCompletionImpl(config, options);
    return;
  }
  try {
    for await (
      const event of streamChatCompletionImpl(config, options, timeline)
    ) {
      timeline.observe(event);
      yield event;
    }
    timeline.finish();
  } catch (err) {
    timeline.finish({
      doneReason: "error",
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}

async function* streamChatCompletionImpl(
  config: OpenAiCompatibleClientConfig,
  options: StreamChatOptions,
  timeline?: LlmTimelineEntry,
  allowJsonSchemaFallback = false,
): AsyncGenerator<StreamEvent, void, undefined> {
  const url = chatCompletionsUrl(config);
  const meta = options.meta;
  const promptCacheKey = resolvePromptCacheKey(options.promptCacheKey, meta);
  const hasTools = Boolean(options.tools && options.tools.length > 0);
  const glmToolStream = hasTools
    ? glmToolStreamBody(config.baseUrl, config.model)
    : undefined;
  const body: JsonObject = withPromptCacheBody(
    {
      model: config.model,
      messages: options.messages,
      stream: true,
      stream_options: { include_usage: true },
      ...(hasTools ? { tools: options.tools } : {}),
      ...(glmToolStream ?? {}),
    },
    promptCacheKey,
    options.extraBody,
  );

  const startedAt = Date.now();
  agentLogInfo(
    "llm.request",
    llmFields(config, meta, {
      stream: true,
      ...(glmToolStream ? { toolStream: true } : {}),
      messageCount: options.messages.length,
      toolDefCount: options.tools?.length ?? 0,
      promptCacheKey: promptCacheKey ?? null,
    }),
  );
  logFullLlmRequestIfEnabled(
    config,
    meta,
    options.messages,
    options.tools,
  );

  yield { type: "status", status: "streaming" };
  yield { type: "progress", text: "Waiting for model…" };

  const hunyuan = isHunyuanRateLimitClient(config);
  const endpointKey = llmEndpointKey(config);
  const attemptLimit = resolveAttemptLimit(hunyuan, options.maxAttempts);
  const genericLimit = Math.min(attemptLimit, MAX_ATTEMPTS);
  let jsonSchemaFallbackDone = false;
  for (let attempt = 1; attempt <= attemptLimit; attempt += 1) {
    if (options.signal?.aborted) {
      agentLogWarn(
        "llm.cancelled",
        llmFields(config, meta, { attempt, durationMs: Date.now() - startedAt }),
      );
      yield { type: "error", message: "Request cancelled" };
      yield { type: "done", reason: "cancelled" };
      return;
    }

    if (hunyuan) {
      const cooled = hunyuanCooldownRemaining(endpointKey);
      if (cooled > 0) {
        agentLogWarn(
          "llm.retry",
          llmFields(config, meta, {
            attempt,
            reason: "hunyuan_cooldown",
            waitMs: cooled,
          }),
        );
        yield { type: "progress", text: "Retrying model request…" };
        try {
          await sleep(cooled, options.signal);
        } catch {
          agentLogWarn(
            "llm.cancelled",
            llmFields(config, meta, {
              attempt,
              durationMs: Date.now() - startedAt,
            }),
          );
          yield { type: "error", message: "Request cancelled" };
          yield { type: "done", reason: "cancelled" };
          return;
        }
      }
    }

    let response: Response;
    const requestTimeoutMs = options.timeoutMs ?? config.requestTimeoutMs;
    const requestAbort = createRequestAbort({
      ...(options.signal ? { signal: options.signal } : {}),
      ...(requestTimeoutMs !== undefined
        ? { timeoutMs: requestTimeoutMs }
        : {}),
    });
    try {
      const init: RequestInit = {
        method: "POST",
        headers: buildLlmRequestHeaders({
          url,
          apiKey: config.apiKey,
          contentType: "application/json",
          accept: "text/event-stream",
          sessionId: promptCacheKey,
          extraHeaders: options.extraHeaders,
        }),
        body: JSON.stringify(body),
        signal: requestAbort.signal,
      };
      response = await fetch(url, init);
      ensureRequestActive(requestAbort, options.signal, response);
      requestAbort.clearTimeout();
    } catch (err) {
      const timedOut = requestAbort.didTimeout();
      requestAbort.dispose();
      const cancelled = options.signal?.aborted === true;
      if (cancelled) {
        agentLogWarn(
          "llm.cancelled",
          llmFields(config, meta, {
            attempt,
            durationMs: Date.now() - startedAt,
          }),
        );
        yield { type: "error", message: "Request cancelled" };
        yield { type: "done", reason: "cancelled" };
        return;
      }
      const message = timedOut
        ? `Request timed out after ${requestAbort.timeoutMs}ms`
        : err instanceof Error
          ? err.message
          : String(err);
      if (attempt < genericLimit) {
        agentLogWarn(
          "llm.retry",
          llmFields(config, meta, {
            attempt,
            reason: timedOut ? "timeout" : "transport",
            message,
            nextAttempt: attempt + 1,
          }),
        );
        timeline?.noteRetry(attempt + 1);
        yield { type: "progress", text: timedOut
          ? "Model request timed out — retrying…"
          : "Retrying model request…" };
        try {
          await sleep(backoffMs(attempt), options.signal);
        } catch {
          agentLogWarn(
            "llm.cancelled",
            llmFields(config, meta, {
              attempt,
              durationMs: Date.now() - startedAt,
            }),
          );
          yield { type: "error", message: "Request cancelled" };
          yield { type: "done", reason: "cancelled" };
          return;
        }
        continue;
      }
      agentLogError(
        "llm.error",
        llmFields(config, meta, {
          attempt,
          reason: timedOut ? "timeout" : "transport",
          message,
          durationMs: Date.now() - startedAt,
        }),
      );
      yield { type: "error", message };
      yield { type: "done", reason: "error" };
      return;
    }

    if (response.ok) {
      recordLlmEndpointActivity(llmEndpointKey(config));
      timeline?.noteHttpStatus(response.status);
      let streamError: string | undefined;
      let doneReason:
        | "completed"
        | "cancelled"
        | "paused"
        | "error"
        | undefined;
      let textChars = 0;
      let reasoningChars = 0;
      let toolCallCount = 0;
      const usage: {
        promptTokens?: number;
        completionTokens?: number;
        totalTokens?: number;
        cachedTokens?: number;
        cacheWriteTokens?: number;
      } = {};
      let usageRaw: unknown;

      try {
        for await (const event of parseSseStream(
          response,
          requestAbort.signal,
          (raw) => {
            usageRaw = raw;
          },
        )) {
          if (event.type === "text_delta") {
            textChars += event.text.length;
          } else if (event.type === "reasoning_delta") {
            reasoningChars += event.text.length;
          } else if (event.type === "tool_call") {
            toolCallCount += 1;
          } else if (event.type === "usage") {
            if (typeof event.promptTokens === "number") {
              usage.promptTokens = event.promptTokens;
            }
            if (typeof event.completionTokens === "number") {
              usage.completionTokens = event.completionTokens;
            }
            if (typeof event.totalTokens === "number") {
              usage.totalTokens = event.totalTokens;
            }
            if (typeof event.cachedTokens === "number") {
              usage.cachedTokens = event.cachedTokens;
            }
            if (typeof event.cacheWriteTokens === "number") {
              usage.cacheWriteTokens = event.cacheWriteTokens;
            }
          } else if (event.type === "error") {
            streamError = event.message;
          } else if (event.type === "done") {
            doneReason = event.reason;
          }
          yield event;
        }
      } finally {
        requestAbort.dispose();
      }

      const durationMs = Date.now() - startedAt;
      if (doneReason === "cancelled") {
        agentLogWarn(
          "llm.cancelled",
          llmFields(config, meta, {
            attempt,
            durationMs,
            textChars,
            reasoningChars,
            toolCallCount,
          }),
        );
      } else if (streamError || doneReason === "error") {
        agentLogError(
          "llm.error",
          llmFields(config, meta, {
            attempt,
            reason: "stream",
            message: streamError ?? "Stream error",
            durationMs,
            textChars,
            reasoningChars,
            toolCallCount,
          }),
        );
      } else {
        agentLogInfo(
          "llm.response",
          llmFields(config, meta, {
            attempt,
            durationMs,
            textChars,
            reasoningChars,
            toolCallCount,
            httpStatus: response.status,
            promptCacheKey: promptCacheKey ?? null,
            ...usage,
            ...(usageRaw !== undefined
              ? { usageRaw: truncateJson(usageRaw) }
              : {}),
          }),
        );
      }
      return;
    }

    requestAbort.dispose();
    const raw = await response.text().catch(() => "");
    const message = httpErrorMessage(response.status, raw);
    const wireFormat = body.response_format as ChatResponseFormat | undefined;
    if (
      allowJsonSchemaFallback &&
      !jsonSchemaFallbackDone &&
      wireFormat?.type === "json_schema" &&
      isJsonSchemaResponseFormatUnsupported(response.status, message)
    ) {
      jsonSchemaFallbackDone = true;
      body.response_format = { type: "json_object" };
      agentLogWarn("llm.response_format_fallback", llmFields(config, meta, {
        attempt,
        from: "json_schema",
        to: "json_object",
        httpStatus: response.status,
        message,
      }));
      attempt -= 1;
      timeline?.noteRetry(attempt + 1);
      continue;
    }
    const decision = applyHttpRetry(response, attempt, hunyuan, attemptLimit, endpointKey);

    if (decision.retry) {
      const wait = decision.waitMs;
      agentLogWarn(
        "llm.retry",
        llmFields(config, meta, {
          attempt,
          reason: "http",
          httpStatus: response.status,
          message,
          waitMs: wait,
          nextAttempt: attempt + 1,
        }),
      );
      timeline?.noteRetry(attempt + 1);
      yield { type: "progress", text: "Retrying model request…" };
      try {
        await sleep(wait, options.signal);
      } catch {
        agentLogWarn(
          "llm.cancelled",
          llmFields(config, meta, {
            attempt,
            durationMs: Date.now() - startedAt,
          }),
        );
        yield { type: "error", message: "Request cancelled" };
        yield { type: "done", reason: "cancelled" };
        return;
      }
      continue;
    }

    agentLogError(
      "llm.error",
      llmFields(config, meta, {
        attempt,
        reason: "http",
        httpStatus: response.status,
        message,
        durationMs: Date.now() - startedAt,
      }),
    );
    timeline?.noteHttpStatus(response.status);
    yield { type: "error", message };
    yield { type: "done", reason: "error" };
    return;
  }
}

export async function chatCompletionOnce(
  config: OpenAiCompatibleClientConfig,
  options: LlmCompleteOptions,
): Promise<LlmCompleteResult> {
  options = { ...options, messages: stripInternalMessageFields(options.messages) };
  const meta = options.meta;
  if (!meta?.sessionId) {
    return chatCompletionOnceImpl(config, options);
  }
  const timeline = beginLlmTimelineEntry({
    sessionId: meta.sessionId,
    ...(meta.parentSessionId ? { parentSessionId: meta.parentSessionId } : {}),
    ...(meta.subagentId ? { subagentId: meta.subagentId } : {}),
    ...(meta.purpose ? { purpose: meta.purpose } : {}),
    ...(meta.iteration !== undefined ? { iteration: meta.iteration } : {}),
    model: config.model,
    stream: false,
    messageCount: options.messages.length,
    toolDefCount: 0,
    reqRaw: safeTimelineReqRaw({
      model: config.model,
      stream: false,
      messages: options.messages,
    }),
  });
  if (!timeline) {
    return chatCompletionOnceImpl(config, options);
  }
  try {
    const result = await chatCompletionOnceImpl(config, options, timeline);
    timeline.finish({
      doneReason: "completed",
      textChars: result.content.length,
      textRaw: result.content,
    });
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    timeline.finish({
      doneReason: message === "Request cancelled" ? "cancelled" : "error",
      error: message,
    });
    throw err;
  }
}

async function chatCompletionOnceImpl(
  config: OpenAiCompatibleClientConfig,
  options: LlmCompleteOptions,
  timeline?: LlmTimelineEntry,
): Promise<LlmCompleteResult> {
  const url = chatCompletionsUrl(config);
  const meta = options.meta;
  const promptCacheKey = resolvePromptCacheKey(options.promptCacheKey, meta);
  const body: JsonObject = withPromptCacheBody(
    {
      model: config.model,
      messages: options.messages,
      stream: false,
      ...(options.responseFormat
        ? { response_format: options.responseFormat }
        : {}),
    },
    promptCacheKey,
    options.extraBody,
  );

  const startedAt = Date.now();
  agentLogInfo(
    "llm.request",
    llmFields(config, meta, {
      stream: false,
      messageCount: options.messages.length,
      promptCacheKey: promptCacheKey ?? null,
      hasResponseFormat: Boolean(options.responseFormat),
    }),
  );
  logFullLlmRequestIfEnabled(config, meta, options.messages);

  const hunyuan = isHunyuanRateLimitClient(config);
  const endpointKey = llmEndpointKey(config);
  const attemptLimit = resolveAttemptLimit(hunyuan, undefined);
  const genericLimit = Math.min(attemptLimit, MAX_ATTEMPTS);
  let jsonSchemaFallbackDone = false;
  let streamFallbackDone = false;

  for (let attempt = 1; attempt <= attemptLimit; attempt += 1) {
    if (options.signal?.aborted) {
      agentLogWarn(
        "llm.cancelled",
        llmFields(config, meta, { attempt, durationMs: Date.now() - startedAt }),
      );
      throw new Error("Request cancelled");
    }

    if (hunyuan) {
      const cooled = hunyuanCooldownRemaining(endpointKey);
      if (cooled > 0) {
        agentLogWarn(
          "llm.retry",
          llmFields(config, meta, {
            attempt,
            reason: "hunyuan_cooldown",
            waitMs: cooled,
          }),
        );
        options.onProgress?.("Retrying model request…");
        await sleep(cooled, options.signal);
      }
    }

    let response: Response;
    const requestTimeoutMs = options.timeoutMs ?? config.requestTimeoutMs;
    const requestAbort = createRequestAbort({
      ...(options.signal ? { signal: options.signal } : {}),
      ...(requestTimeoutMs !== undefined
        ? { timeoutMs: requestTimeoutMs }
        : {}),
    });
    try {
      const init: RequestInit = {
        method: "POST",
        headers: buildLlmRequestHeaders({
          url,
          apiKey: config.apiKey,
          contentType: "application/json",
          accept: "application/json",
          sessionId: promptCacheKey,
          extraHeaders: options.extraHeaders,
        }),
        body: JSON.stringify(body),
        signal: requestAbort.signal,
      };
      response = await fetch(url, init);
      ensureRequestActive(requestAbort, options.signal, response);
    } catch (err) {
      const timedOut = requestAbort.didTimeout();
      requestAbort.dispose();
      const cancelled = options.signal?.aborted === true;
      if (cancelled) {
        agentLogWarn(
          "llm.cancelled",
          llmFields(config, meta, {
            attempt,
            durationMs: Date.now() - startedAt,
          }),
        );
        throw new Error("Request cancelled");
      }
      const message = timedOut
        ? `Request timed out after ${requestAbort.timeoutMs}ms`
        : err instanceof Error
          ? err.message
          : String(err);
      if (attempt < genericLimit) {
        agentLogWarn(
          "llm.retry",
          llmFields(config, meta, {
            attempt,
            reason: timedOut ? "timeout" : "transport",
            message,
            nextAttempt: attempt + 1,
          }),
        );
        timeline?.noteRetry(attempt + 1);
        options.onProgress?.(
          timedOut
            ? "Model request timed out — retrying…"
            : "Retrying model request…",
        );
        await sleep(backoffMs(attempt), options.signal);
        continue;
      }
      agentLogError(
        "llm.error",
        llmFields(config, meta, {
          attempt,
          reason: timedOut ? "timeout" : "transport",
          message,
          durationMs: Date.now() - startedAt,
        }),
      );
      throw new Error(message);
    }

    if (response.ok) {
      recordLlmEndpointActivity(llmEndpointKey(config));
      timeline?.noteHttpStatus(response.status);
      let data: unknown;
      try {
        data = await response.json();
        ensureRequestActive(requestAbort, options.signal, response);
      } catch (err) {
        const timedOut = requestAbort.didTimeout();
        requestAbort.dispose();
        const cancelled = options.signal?.aborted === true;
        if (cancelled) {
          agentLogWarn(
            "llm.cancelled",
            llmFields(config, meta, {
              attempt,
              durationMs: Date.now() - startedAt,
            }),
          );
          throw new Error("Request cancelled");
        }
        const message = timedOut
          ? `Request timed out after ${requestAbort.timeoutMs}ms`
          : err instanceof Error
            ? err.message
            : String(err);
        if (attempt < genericLimit) {
          agentLogWarn(
            "llm.retry",
            llmFields(config, meta, {
              attempt,
              reason: timedOut ? "timeout" : "transport",
              message,
              nextAttempt: attempt + 1,
            }),
          );
          options.onProgress?.(
            timedOut
              ? "Model request timed out — retrying…"
              : "Retrying model request…",
          );
          await sleep(backoffMs(attempt), options.signal);
          continue;
        }
        agentLogError(
          "llm.error",
          llmFields(config, meta, {
            attempt,
            reason: timedOut ? "timeout" : "transport",
            message,
            durationMs: Date.now() - startedAt,
          }),
        );
        throw new Error(message);
      }
      requestAbort.dispose();
      const choice = (
        data as {
          choices?: Array<{
            finish_reason?: string | null;
            message?: {
              content?: unknown;
              reasoning_content?: unknown;
              reasoning?: unknown;
            };
          }>;
        }
      ).choices?.[0];
      const incompleteMessage = incompleteCompletionMessage(choice?.finish_reason);
      if (incompleteMessage) {
        agentLogError("llm.error", llmFields(config, meta, {
          attempt,
          reason: "incomplete_response",
          message: incompleteMessage,
          durationMs: Date.now() - startedAt,
          finishReason: choice?.finish_reason,
        }));
        throw new Error(incompleteMessage);
      }
      const message = choice?.message;
      const rawContent = message?.content;
      const rawReasoning =
        message?.reasoning_content ?? message?.reasoning;
      const content =
        typeof rawContent === "string" && rawContent.trim().length > 0
          ? rawContent
          : typeof rawReasoning === "string" && rawReasoning.trim().length > 0
            ? rawReasoning
            : rawContent;
      if (typeof content !== "string" || content.trim().length === 0) {
        agentLogError(
          "llm.error",
          llmFields(config, meta, {
            attempt,
            reason: "empty_response",
            message: "Empty model response",
            durationMs: Date.now() - startedAt,
            finishReason: choice?.finish_reason ?? null,
            contentType: message ? typeof message.content : null,
          }),
        );
        timeline?.noteHttpStatus(response.status);
        throw new Error("Empty model response");
      }
      const trimmed = content.trim();
      const parsedUsage = parseOpenAiUsage(
        (data as { usage?: unknown }).usage,
      );
      if (parsedUsage) {
        timeline?.observe(parsedUsage);
      }
      agentLogInfo(
        "llm.response",
        llmFields(config, meta, {
          attempt,
          durationMs: Date.now() - startedAt,
          textChars: trimmed.length,
          httpStatus: response.status,
          ...(parsedUsage && parsedUsage.type === "usage"
            ? {
                ...(typeof parsedUsage.promptTokens === "number"
                  ? { promptTokens: parsedUsage.promptTokens }
                  : {}),
                ...(typeof parsedUsage.completionTokens === "number"
                  ? { completionTokens: parsedUsage.completionTokens }
                  : {}),
                ...(typeof parsedUsage.totalTokens === "number"
                  ? { totalTokens: parsedUsage.totalTokens }
                  : {}),
                ...(typeof parsedUsage.cachedTokens === "number"
                  ? { cachedTokens: parsedUsage.cachedTokens }
                  : {}),
                ...(typeof parsedUsage.cacheWriteTokens === "number"
                  ? { cacheWriteTokens: parsedUsage.cacheWriteTokens }
                  : {}),
              }
            : {}),
        }),
      );
      return { content: trimmed };
    }

    requestAbort.dispose();
    const raw = await response.text().catch(() => "");
    const message = httpErrorMessage(response.status, raw);

    const wireFormat = body.response_format as ChatResponseFormat | undefined;
    if (
      !jsonSchemaFallbackDone &&
      wireFormat?.type === "json_schema" &&
      isJsonSchemaResponseFormatUnsupported(response.status, message)
    ) {
      jsonSchemaFallbackDone = true;
      body.response_format = { type: "json_object" };
      agentLogWarn(
        "llm.response_format_fallback",
        llmFields(config, meta, {
          attempt,
          from: "json_schema",
          to: "json_object",
          httpStatus: response.status,
          message,
        }),
      );
      attempt -= 1;
      timeline?.noteRetry(attempt + 1);
      continue;
    }

    if (!streamFallbackDone && isNonStreamUnsupported(response.status, message)) {
      streamFallbackDone = true;
      agentLogWarn(
        "llm.stream_fallback",
        llmFields(config, meta, {
          attempt,
          httpStatus: response.status,
          message,
        }),
      );
      return await chatCompletionOnceViaStream(config, {
        ...options,
        ...(wireFormat ? { responseFormat: wireFormat } : {}),
      }, timeline);
    }

    const decision = applyHttpRetry(response, attempt, hunyuan, attemptLimit, endpointKey);
    if (decision.retry) {
      const wait = decision.waitMs;
      agentLogWarn(
        "llm.retry",
        llmFields(config, meta, {
          attempt,
          reason: "http",
          httpStatus: response.status,
          message,
          waitMs: wait,
          nextAttempt: attempt + 1,
        }),
      );
      timeline?.noteRetry(attempt + 1);
      options.onProgress?.("Retrying model request…");
      await sleep(wait, options.signal);
      continue;
    }
    agentLogError(
      "llm.error",
      llmFields(config, meta, {
        attempt,
        reason: "http",
        httpStatus: response.status,
        message,
        durationMs: Date.now() - startedAt,
      }),
    );
    timeline?.noteHttpStatus(response.status);
    throw new Error(message);
  }

  agentLogError(
    "llm.error",
    llmFields(config, meta, {
      reason: "retries_exhausted",
      message: "Model request failed after retries",
      durationMs: Date.now() - startedAt,
    }),
  );
  throw new Error("Model request failed after retries");
}

async function chatCompletionOnceViaStream(
  config: OpenAiCompatibleClientConfig,
  options: LlmCompleteOptions,
  timeline: LlmTimelineEntry | undefined,
): Promise<LlmCompleteResult> {
  const events = streamChatCompletionImpl(
    config,
    {
      messages: options.messages,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.extraBody || options.responseFormat
        ? { extraBody: {
            ...(options.extraBody ?? {}),
            ...(options.responseFormat ? { response_format: options.responseFormat } : {}),
          } }
        : {}),
      ...(options.extraHeaders ? { extraHeaders: options.extraHeaders } : {}),
      ...(options.promptCacheKey ? { promptCacheKey: options.promptCacheKey } : {}),
      ...(options.meta ? { meta: options.meta } : {}),
    },
    timeline,
    true,
  );
  let text = "";
  let reasoning = "";
  let streamError: string | undefined;
  let doneReason: string | undefined;
  for await (const event of events) {
    timeline?.observe(event);
    if (event.type === "text_delta") {
      text += event.text;
    } else if (event.type === "reasoning_delta") {
      reasoning += event.text;
    } else if (event.type === "error") {
      streamError = event.message;
    } else if (event.type === "done") {
      doneReason = event.reason;
    }
  }
  if (doneReason === "cancelled") {
    throw new Error("Request cancelled");
  }
  const trimmed = (text.trim().length > 0 ? text : reasoning).trim();
  if (streamError) {
    throw new Error(streamError);
  }
  if (!trimmed) {
    agentLogError(
      "llm.error",
      llmFields(config, options.meta, {
        reason: "stream_fallback_empty",
        message: "Empty model response",
      }),
    );
    throw new Error("Empty model response");
  }
  return { content: trimmed };
}
