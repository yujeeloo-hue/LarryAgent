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
import { geminiModelEndpoint } from "../../apiProtocol.js";
import type {
  LlmCompleteOptions,
  LlmCompleteResult,
} from "../../canonicalTypes.js";
import { llmActivityKey, recordLlmEndpointActivity } from "../../healthActivity.js";
import {
  beginLlmTimelineEntry,
  type LlmTimelineEntry,
} from "../../llmTimeline/recorder.js";
import {
  buildLlmRequestHeaders,
  resolvePromptCacheKey,
} from "../../requestHeaders.js";
import type { StreamEvent } from "../../streamEvents.js";
import {
  DEFAULT_LLM_REQUEST_TIMEOUT_MS,
  type LlmRequestMeta,
  type OpenAiChatMessage,
  type OpenAiCompatibleClientConfig,
  type OpenAiToolDefinition,
  type StreamChatOptions,
} from "../../types.js";
import {
  buildGeminiBody,
  geminiBlockedPromptMessage,
  geminiErrorMessage,
  geminiIncompleteReason,
  hostedToolNameForGeminiWireEntry,
  isGeminiHostedToolsRejected,
  isGeminiIncludeServerSideToolsRejected,
  isGeminiJsonSchemaRejected,
  isGeminiThinkingConfigRejected,
  parseGeminiUsage,
} from "./wire.js";

const MAX_ATTEMPTS = 3;
const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);
const RETRY_AFTER_CAP_MS = 10_000;

type GeminiPart = {
  text?: unknown;
  thought?: unknown;
  thoughtSignature?: unknown;
  functionCall?: {
    id?: unknown;
    name?: unknown;
    args?: unknown;
  };
  executableCode?: {
    language?: unknown;
    code?: unknown;
  };
  codeExecutionResult?: {
    outcome?: unknown;
    output?: unknown;
  };
};

type GeminiCandidate = {
  content?: {
    parts?: GeminiPart[];
  };
  finishReason?: unknown;
  groundingMetadata?: unknown;
  urlContextMetadata?: unknown;
};

type GeminiResponseChunk = {
  candidates?: GeminiCandidate[];
  usageMetadata?: unknown;
  promptFeedback?: unknown;
  error?: unknown;
};

function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

function truncateJson(value: unknown): string {
  try {
    return truncateForLog(JSON.stringify(value));
  } catch {
    return truncateForLog(String(value));
  }
}

function safeTimelineReqRaw(payload: unknown): string {
  try {
    return JSON.stringify(payload);
  } catch {
    return '{"error":"request payload not serializable"}';
  }
}

function llmFields(
  config: OpenAiCompatibleClientConfig,
  meta: LlmRequestMeta | undefined,
  extra?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    model: config.model,
    protocol: "gemini",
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
  const segmentMap: Record<
    string,
    { present: boolean; hash: string | null; charLen: number }
  > = {};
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

function createRequestAbort(input: {
  signal?: AbortSignal;
  timeoutMs?: number;
}) {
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

function retryAfterMs(response: Response): number | null {
  const raw = response.headers.get("retry-after");
  if (!raw) return null;
  const asSeconds = Number(raw);
  if (Number.isFinite(asSeconds) && asSeconds >= 0) {
    return Math.min(asSeconds * 1000, RETRY_AFTER_CAP_MS);
  }
  const asDate = Date.parse(raw);
  if (!Number.isNaN(asDate)) {
    return Math.min(Math.max(0, asDate - Date.now()), RETRY_AFTER_CAP_MS);
  }
  return null;
}

function resolveAttemptLimit(requested: number | undefined): number {
  if (requested === undefined || !Number.isFinite(requested)) return MAX_ATTEMPTS;
  return Math.max(1, Math.min(MAX_ATTEMPTS, Math.floor(requested)));
}

function applyThinkingFallback(body: JsonObject): boolean {
  if (!isPlainObject(body.generationConfig)) return false;
  if (body.generationConfig.thinkingConfig === undefined) return false;
  const nextGen: JsonObject = { ...body.generationConfig };
  delete nextGen.thinkingConfig;
  if (Object.keys(nextGen).length > 0) {
    body.generationConfig = nextGen;
  } else {
    delete body.generationConfig;
  }
  return true;
}

function applyJsonSchemaFallback(body: JsonObject): boolean {
  if (!isPlainObject(body.generationConfig)) return false;
  if (body.generationConfig.responseJsonSchema === undefined) return false;
  const nextGen: JsonObject = { ...body.generationConfig };
  delete nextGen.responseJsonSchema;
  nextGen.responseMimeType = "application/json";
  body.generationConfig = nextGen;
  return true;
}

function applyIncludeServerSideToolsFallback(body: JsonObject): boolean {
  if (!isPlainObject(body.toolConfig)) return false;
  if (
    body.toolConfig.includeServerSideToolInvocations === undefined &&
    body.toolConfig.include_server_side_tool_invocations === undefined
  ) {
    return false;
  }
  const nextToolConfig: JsonObject = { ...body.toolConfig };
  delete nextToolConfig.includeServerSideToolInvocations;
  delete nextToolConfig.include_server_side_tool_invocations;
  if (Object.keys(nextToolConfig).length > 0) {
    body.toolConfig = nextToolConfig;
  } else {
    delete body.toolConfig;
  }
  return true;
}

function applyHostedToolsFallback(body: JsonObject): string[] {
  if (!Array.isArray(body.tools) || body.tools.length === 0) return [];
  const kept: JsonObject[] = [];
  const stripped: string[] = [];
  for (const entry of body.tools) {
    if (!isPlainObject(entry)) continue;
    const hostedName = hostedToolNameForGeminiWireEntry(entry);
    if (hostedName) {
      stripped.push(hostedName);
    } else {
      kept.push(entry);
    }
  }
  if (stripped.length === 0) return [];
  if (kept.length > 0) {
    body.tools = kept;
  } else {
    delete body.tools;
  }
  return stripped;
}

function safeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    if (parsed.username || parsed.password) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function createGeminiHostedTracker() {
  const queries: string[] = [];
  const querySet = new Set<string>();
  const searchSources = new Map<string, string>();
  let lastSearchSig = "";

  const urlStatuses = new Map<string, string>();
  let lastUrlSig = "";

  let codeExecSeq = 0;
  let activeCodeExec: { id: string; language?: string; code?: string } | null = null;

  const consumeExecutableCode = (raw: { language?: unknown; code?: unknown }): StreamEvent | null => {
    const language = typeof raw.language === "string" && raw.language.trim() ? raw.language.trim() : undefined;
    const code = typeof raw.code === "string" ? raw.code : undefined;
    if (!language && (code === undefined || code.length === 0)) return null;
    codeExecSeq += 1;
    const id = `gemini_code_exec_${codeExecSeq}`;
    activeCodeExec = { id, ...(language ? { language } : {}), ...(code !== undefined ? { code } : {}) };
    return {
      type: "hosted_tool",
      id,
      name: "code_interpreter_call",
      status: "in_progress",
      item: {
        type: "code_interpreter_call",
        ...(language ? { language } : {}),
        ...(code !== undefined ? { code } : {}),
      },
    };
  };

  const consumeCodeExecutionResult = (raw: { outcome?: unknown; output?: unknown }): StreamEvent | null => {
    const outcome = typeof raw.outcome === "string" && raw.outcome.trim() ? raw.outcome.trim() : undefined;
    const output = typeof raw.output === "string" ? raw.output : undefined;
    if (!outcome && output === undefined && !activeCodeExec) return null;
    const current = activeCodeExec ?? { id: `gemini_code_exec_${++codeExecSeq}` };
    activeCodeExec = null;
    const status = !outcome || outcome === "OUTCOME_OK" ? "completed" : "failed";
    const failureText = output?.trim() || outcome;
    return {
      type: "hosted_tool",
      id: current.id,
      name: "code_interpreter_call",
      status,
      item: {
        type: "code_interpreter_call",
        ...(current.language ? { language: current.language } : {}),
        ...(current.code !== undefined ? { code: current.code } : {}),
        ...(outcome ? { outcome } : {}),
        ...(output !== undefined ? { output } : {}),
        ...(status === "failed" && failureText ? { error: { message: failureText } } : {}),
      },
    };
  };

  const consumeGroundingMetadata = (raw: unknown): StreamEvent | null => {
    if (!isPlainObject(raw)) return null;
    if (Array.isArray(raw.webSearchQueries)) {
      for (const entry of raw.webSearchQueries) {
        if (typeof entry !== "string") continue;
        const query = entry.trim();
        if (!query || querySet.has(query)) continue;
        querySet.add(query);
        queries.push(query);
      }
    }
    if (Array.isArray(raw.groundingChunks)) {
      for (const chunk of raw.groundingChunks) {
        if (!isPlainObject(chunk) || !isPlainObject(chunk.web)) continue;
        const url = safeHttpUrl(chunk.web.uri);
        if (!url) continue;
        const title = typeof chunk.web.title === "string" ? chunk.web.title.trim() : "";
        if (!searchSources.has(url) || (!searchSources.get(url) && title)) {
          searchSources.set(url, title);
        }
      }
    }
    if (queries.length === 0 && searchSources.size === 0) return null;
    const sources: JsonObject[] = [...searchSources.entries()].map(([url, title]) => ({
      url,
      ...(title ? { title } : {}),
    }));
    const sig = JSON.stringify({ queries, sources });
    if (sig === lastSearchSig) return null;
    lastSearchSig = sig;
    return {
      type: "hosted_tool",
      id: "gemini_web_search_1",
      name: "web_search_call",
      status: "completed",
      item: {
        type: "web_search_call",
        action: {
          type: "search",
          ...(queries.length === 1 ? { query: queries[0]! } : {}),
          ...(queries.length > 0 ? { queries: [...queries] } : {}),
          ...(sources.length > 0 ? { sources } : {}),
        },
      },
    };
  };

  const consumeUrlContextMetadata = (raw: unknown): StreamEvent | null => {
    if (!isPlainObject(raw) || !Array.isArray(raw.urlMetadata)) return null;
    for (const entry of raw.urlMetadata) {
      if (!isPlainObject(entry)) continue;
      const url = safeHttpUrl(entry.retrievedUrl);
      if (!url) continue;
      const status = typeof entry.urlRetrievalStatus === "string" ? entry.urlRetrievalStatus.trim() : "";
      if (!urlStatuses.has(url) || status) {
        urlStatuses.set(url, status);
      }
    }
    if (urlStatuses.size === 0) return null;
    const urls = [...urlStatuses.entries()].map(([url, status]) => ({
      url,
      ...(status ? { status } : {}),
    }));
    const sig = JSON.stringify(urls);
    if (sig === lastUrlSig) return null;
    lastUrlSig = sig;
    const allFailed = urls.every(
      (entry) => typeof entry.status === "string" && entry.status.length > 0 && entry.status !== "URL_RETRIEVAL_STATUS_SUCCESS",
    );
    return {
      type: "hosted_tool",
      id: "gemini_url_context_1",
      name: "url_context_call",
      status: allFailed ? "failed" : "completed",
      item: {
        type: "url_context_call",
        action: {
          type: "open_page",
          ...(urls.length === 1 ? { url: urls[0]!.url } : {}),
          sources: urls.map(({ url }) => ({ url })),
        },
        urls,
        ...(allFailed && urls[0]?.status ? { error: { message: urls[0].status } } : {}),
      },
    };
  };

  const finalize = (incomplete: boolean): StreamEvent | null => {
    if (!activeCodeExec) return null;
    const current = activeCodeExec;
    activeCodeExec = null;
    return {
      type: "hosted_tool",
      id: current.id,
      name: "code_interpreter_call",
      status: incomplete ? "incomplete" : "completed",
      item: {
        type: "code_interpreter_call",
        ...(current.language ? { language: current.language } : {}),
        ...(current.code !== undefined ? { code: current.code } : {}),
      },
    };
  };

  return {
    consumeExecutableCode,
    consumeCodeExecutionResult,
    consumeGroundingMetadata,
    consumeUrlContextMetadata,
    finalize,
  };
}

function serializeFunctionArgs(rawArgs: unknown): {
  argumentsRaw: string;
  argumentsObj: JsonObject;
  argumentsError?: string;
} {
  let raw = "{}";
  if (typeof rawArgs === "string") {
    raw = rawArgs.trim() ? rawArgs : "{}";
  } else if (rawArgs !== undefined && rawArgs !== null) {
    try {
      raw = JSON.stringify(rawArgs);
    } catch {
      raw = "{}";
    }
  }
  const parsed = parseToolArgumentsRaw(raw);
  return {
    argumentsRaw: raw,
    argumentsObj: parsed.value,
    ...(parsed.ok ? {} : { argumentsError: parsed.error }),
  };
}

async function* parseGeminiSseStream(
  response: Response,
  signal?: AbortSignal,
  onUsageRaw?: (raw: unknown) => void,
): AsyncGenerator<StreamEvent, void, undefined> {
  if (!response.body) {
    yield { type: "error", message: "Response body is empty" };
    yield { type: "done", reason: "error" };
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let sawError = false;
  let sawCompletionMarker = false;
  let callSeq = 0;
  const pendingToolCalls: Array<Extract<StreamEvent, { type: "tool_call" }>> = [];
  const hostedTracker = createGeminiHostedTracker();

  const cancelReader = (): void => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", cancelReader, { once: true });
  if (signal?.aborted) cancelReader();

  const processChunk = function* (
    data: unknown,
  ): Generator<StreamEvent, void, undefined> {
    if (Array.isArray(data)) {
      for (const item of data) {
        yield* processChunk(item);
      }
      return;
    }
    if (!isPlainObject(data)) {
      sawError = true;
      yield { type: "error", message: "Invalid model stream payload" };
      return;
    }
    const chunk = data as unknown as GeminiResponseChunk;

    if (chunk.error !== null && chunk.error !== undefined) {
      const error = chunk.error;
      const message =
        typeof error === "string"
          ? error
          : isPlainObject(error) && typeof error.message === "string"
            ? error.message
            : "";
      sawError = true;
      yield {
        type: "error",
        message: message.trim() ? message.trim() : "Model stream reported an error",
      };
      return;
    }

    if (chunk.usageMetadata !== undefined) {
      const usageEvent = parseGeminiUsage(chunk.usageMetadata);
      if (usageEvent) {
        onUsageRaw?.(chunk.usageMetadata);
        yield usageEvent;
      }
    }

    const candidates = Array.isArray(chunk.candidates) ? chunk.candidates : [];
    const candidate = candidates[0];
    if (!candidate) {
      const blocked = geminiBlockedPromptMessage(chunk.promptFeedback);
      if (blocked) {
        sawError = true;
        sawCompletionMarker = true;
        yield { type: "error", message: blocked };
      }
      return;
    }

    const parts = Array.isArray(candidate.content?.parts)
      ? candidate.content.parts
      : [];
    for (const part of parts) {
      if (!part || typeof part !== "object") continue;
      if (typeof part.text === "string" && part.text.length > 0) {
        if (part.thought === true) {
          yield { type: "reasoning_delta", text: part.text };
        } else {
          yield { type: "text_delta", text: part.text };
        }
      }
      if (part.executableCode && typeof part.executableCode === "object") {
        const event = hostedTracker.consumeExecutableCode(part.executableCode);
        if (event) yield event;
      }
      if (part.codeExecutionResult && typeof part.codeExecutionResult === "object") {
        const event = hostedTracker.consumeCodeExecutionResult(part.codeExecutionResult);
        if (event) yield event;
      }
      if (part.functionCall && typeof part.functionCall === "object") {
        const name =
          typeof part.functionCall.name === "string"
            ? part.functionCall.name.trim()
            : "";
        if (!name) continue;
        callSeq += 1;
        const id =
          typeof part.functionCall.id === "string" &&
          part.functionCall.id.trim().length > 0
            ? part.functionCall.id.trim()
            : `gemini_call_${callSeq}`;
        const { argumentsRaw, argumentsObj, argumentsError } =
          serializeFunctionArgs(part.functionCall.args);
        const thoughtSignature =
          typeof part.thoughtSignature === "string" &&
          part.thoughtSignature.length > 0
            ? part.thoughtSignature
            : undefined;
        yield {
          type: "tool_call_delta",
          id,
          name,
          argumentsRawDelta: argumentsRaw,
        };
        pendingToolCalls.push({
          type: "tool_call",
          id,
          name,
          arguments: argumentsObj,
          argumentsRaw,
          ...(argumentsError ? { argumentsError } : {}),
          ...(thoughtSignature ? { thoughtSignature } : {}),
        });
      }
    }

    if (candidate.groundingMetadata !== undefined) {
      const event = hostedTracker.consumeGroundingMetadata(candidate.groundingMetadata);
      if (event) yield event;
    }
    if (candidate.urlContextMetadata !== undefined) {
      const event = hostedTracker.consumeUrlContextMetadata(candidate.urlContextMetadata);
      if (event) yield event;
    }

    if (typeof candidate.finishReason === "string" && candidate.finishReason) {
      sawCompletionMarker = true;
      const incomplete = geminiIncompleteReason(candidate.finishReason);
      if (incomplete) {
        sawError = true;
        yield { type: "error", message: incomplete };
      }
    }
  };

  const consumeLines = function* (
    atEof: boolean,
  ): Generator<StreamEvent, void, undefined> {
    while (buffer.length > 0 && !signal?.aborted) {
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
      yield* processChunk(data);
    }
  };

  try {
    while (!signal?.aborted) {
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
      const trailingHosted = hostedTracker.finalize(sawError);
      if (trailingHosted) yield trailingHosted;
      if (!sawError) {
        for (const toolCall of pendingToolCalls) {
          if (signal?.aborted) break;
          yield toolCall;
        }
      }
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

export async function* streamGemini(
  config: OpenAiCompatibleClientConfig,
  options: StreamChatOptions,
): AsyncGenerator<StreamEvent, void, undefined> {
  const meta = options.meta;
  const body = buildGeminiBody(config, {
    messages: options.messages,
    ...(options.tools ? { tools: options.tools } : {}),
    ...(options.nativeTools ? { nativeTools: options.nativeTools } : {}),
    ...(options.extraBody ? { extraBody: options.extraBody } : {}),
  });
  if (!meta?.sessionId) {
    yield* streamGeminiImpl(config, options, body);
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
    reqRaw: safeTimelineReqRaw(body),
  });
  if (!timeline) {
    yield* streamGeminiImpl(config, options, body);
    return;
  }
  try {
    for await (const event of streamGeminiImpl(config, options, body, timeline)) {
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

async function* streamGeminiImpl(
  config: OpenAiCompatibleClientConfig,
  options: StreamChatOptions,
  body: JsonObject,
  timeline?: LlmTimelineEntry,
): AsyncGenerator<StreamEvent, void, undefined> {
  const url = geminiModelEndpoint(config, true);
  const meta = options.meta;
  const sessionId = resolvePromptCacheKey(options.promptCacheKey, meta);
  const startedAt = Date.now();
  const attemptLimit = resolveAttemptLimit(options.maxAttempts);
  let thinkingFallbackDone = false;
  let jsonSchemaFallbackDone = false;
  let includeServerSideFallbackDone = false;
  let hostedToolsFallbackDone = false;

  agentLogInfo(
    "llm.request",
    llmFields(config, meta, {
      stream: true,
      messageCount: options.messages.length,
      toolDefCount: options.tools?.length ?? 0,
    }),
  );
  logFullLlmRequestIfEnabled(config, meta, options.messages, options.tools);

  yield { type: "status", status: "streaming" };
  yield { type: "progress", text: "Waiting for model…" };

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

    let response: Response;
    const requestTimeoutMs = options.timeoutMs ?? config.requestTimeoutMs;
    const requestAbort = createRequestAbort({
      ...(options.signal ? { signal: options.signal } : {}),
      ...(requestTimeoutMs !== undefined ? { timeoutMs: requestTimeoutMs } : {}),
    });
    try {
      response = await fetch(url, {
        method: "POST",
        headers: buildLlmRequestHeaders({
          url,
          apiKey: config.apiKey,
          authStyle: "google_api_key",
          contentType: "application/json",
          accept: "text/event-stream",
          sessionId,
          extraHeaders: options.extraHeaders,
        }),
        body: JSON.stringify(body),
        signal: requestAbort.signal,
      });
      ensureRequestActive(requestAbort, options.signal, response);
      requestAbort.clearTimeout();
    } catch (err) {
      const timedOut = requestAbort.didTimeout();
      requestAbort.dispose();
      if (options.signal?.aborted) {
        agentLogWarn(
          "llm.cancelled",
          llmFields(config, meta, { attempt, durationMs: Date.now() - startedAt }),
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
      if (attempt < attemptLimit) {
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
        yield {
          type: "progress",
          text: timedOut
            ? "Model request timed out — retrying…"
            : "Retrying model request…",
        };
        try {
          await sleep(backoffMs(attempt), options.signal);
        } catch {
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
      recordLlmEndpointActivity(
        llmActivityKey({
          endpointUrl: geminiModelEndpoint(config, false),
          apiKey: config.apiKey,
          model: config.model,
        }),
      );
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
      } = {};
      let usageRaw: unknown;

      try {
        for await (const event of parseGeminiSseStream(
          response,
          requestAbort.signal,
          (raw) => {
            usageRaw = raw;
          },
        )) {
          if (event.type === "text_delta") textChars += event.text.length;
          else if (event.type === "reasoning_delta") reasoningChars += event.text.length;
          else if (event.type === "tool_call") toolCallCount += 1;
          else if (event.type === "usage") {
            if (typeof event.promptTokens === "number") usage.promptTokens = event.promptTokens;
            if (typeof event.completionTokens === "number") usage.completionTokens = event.completionTokens;
            if (typeof event.totalTokens === "number") usage.totalTokens = event.totalTokens;
            if (typeof event.cachedTokens === "number") usage.cachedTokens = event.cachedTokens;
          } else if (event.type === "error") streamError = event.message;
          else if (event.type === "done") doneReason = event.reason;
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
            ...usage,
            ...(usageRaw !== undefined ? { usageRaw: truncateJson(usageRaw) } : {}),
          }),
        );
      }
      return;
    }

    requestAbort.dispose();
    const raw = await response.text().catch(() => "");
    const message = geminiErrorMessage(response.status, raw);

    if (
      !thinkingFallbackDone &&
      isGeminiThinkingConfigRejected(response.status, message) &&
      applyThinkingFallback(body)
    ) {
      thinkingFallbackDone = true;
      agentLogWarn(
        "llm.thinking_config_fallback",
        llmFields(config, meta, {
          attempt,
          httpStatus: response.status,
          message,
        }),
      );
      attempt -= 1;
      timeline?.noteRetry(attempt + 1);
      continue;
    }

    if (
      !jsonSchemaFallbackDone &&
      isGeminiJsonSchemaRejected(response.status, message) &&
      applyJsonSchemaFallback(body)
    ) {
      jsonSchemaFallbackDone = true;
      agentLogWarn(
        "llm.response_format_fallback",
        llmFields(config, meta, {
          attempt,
          from: "responseJsonSchema",
          to: "responseMimeType",
          httpStatus: response.status,
          message,
        }),
      );
      attempt -= 1;
      timeline?.noteRetry(attempt + 1);
      continue;
    }

    if (
      !includeServerSideFallbackDone &&
      isGeminiIncludeServerSideToolsRejected(response.status, message) &&
      applyIncludeServerSideToolsFallback(body)
    ) {
      includeServerSideFallbackDone = true;
      agentLogWarn(
        "llm.tool_config_fallback",
        llmFields(config, meta, {
          attempt,
          stripped: "includeServerSideToolInvocations",
          httpStatus: response.status,
          message,
        }),
      );
      attempt -= 1;
      timeline?.noteRetry(attempt + 1);
      continue;
    }

    if (
      !hostedToolsFallbackDone &&
      isGeminiHostedToolsRejected(response.status, message)
    ) {
      const stripped = applyHostedToolsFallback(body);
      if (stripped.length > 0) {
        hostedToolsFallbackDone = true;
        agentLogWarn(
          "llm.hosted_tools_fallback",
          llmFields(config, meta, {
            attempt,
            stripped,
            httpStatus: response.status,
            message,
          }),
        );
        for (let i = 0; i < stripped.length; i += 1) {
          const name = stripped[i]!;
          yield {
            type: "hosted_tool",
            id: `gemini_hosted_fallback_${i + 1}`,
            name,
            status: "failed",
            item: { type: name, error: { message } },
          };
        }
        attempt -= 1;
        timeline?.noteRetry(attempt + 1);
        continue;
      }
    }

    if (RETRYABLE_STATUS.has(response.status) && attempt < attemptLimit) {
      const wait = retryAfterMs(response) ?? backoffMs(attempt);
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

export async function geminiOnce(
  config: OpenAiCompatibleClientConfig,
  options: LlmCompleteOptions,
): Promise<LlmCompleteResult> {
  const meta = options.meta;
  const body = buildGeminiBody(config, {
    messages: options.messages,
    ...(options.extraBody ? { extraBody: options.extraBody } : {}),
    ...(options.responseFormat ? { responseFormat: options.responseFormat } : {}),
  });
  if (!meta?.sessionId) {
    return geminiOnceImpl(config, options, body);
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
    reqRaw: safeTimelineReqRaw(body),
  });
  if (!timeline) {
    return geminiOnceImpl(config, options, body);
  }
  try {
    const result = await geminiOnceImpl(config, options, body, timeline);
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

async function geminiOnceImpl(
  config: OpenAiCompatibleClientConfig,
  options: LlmCompleteOptions,
  body: JsonObject,
  timeline?: LlmTimelineEntry,
): Promise<LlmCompleteResult> {
  const url = geminiModelEndpoint(config, false);
  const meta = options.meta;
  const sessionId = resolvePromptCacheKey(options.promptCacheKey, meta);
  const startedAt = Date.now();
  let thinkingFallbackDone = false;
  let jsonSchemaFallbackDone = false;

  agentLogInfo(
    "llm.request",
    llmFields(config, meta, {
      stream: false,
      messageCount: options.messages.length,
      hasResponseFormat: Boolean(options.responseFormat),
    }),
  );
  logFullLlmRequestIfEnabled(config, meta, options.messages);

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    if (options.signal?.aborted) {
      agentLogWarn(
        "llm.cancelled",
        llmFields(config, meta, { attempt, durationMs: Date.now() - startedAt }),
      );
      throw new Error("Request cancelled");
    }

    let response: Response;
    const requestTimeoutMs = options.timeoutMs ?? config.requestTimeoutMs;
    const requestAbort = createRequestAbort({
      ...(options.signal ? { signal: options.signal } : {}),
      ...(requestTimeoutMs !== undefined ? { timeoutMs: requestTimeoutMs } : {}),
    });
    try {
      response = await fetch(url, {
        method: "POST",
        headers: buildLlmRequestHeaders({
          url,
          apiKey: config.apiKey,
          authStyle: "google_api_key",
          contentType: "application/json",
          accept: "application/json",
          sessionId,
          extraHeaders: options.extraHeaders,
        }),
        body: JSON.stringify(body),
        signal: requestAbort.signal,
      });
      ensureRequestActive(requestAbort, options.signal, response);
    } catch (err) {
      const timedOut = requestAbort.didTimeout();
      requestAbort.dispose();
      if (options.signal?.aborted) throw new Error("Request cancelled");
      const message = timedOut
        ? `Request timed out after ${requestAbort.timeoutMs}ms`
        : err instanceof Error
          ? err.message
          : String(err);
      if (attempt < MAX_ATTEMPTS) {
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
      recordLlmEndpointActivity(
        llmActivityKey({
          endpointUrl: url,
          apiKey: config.apiKey,
          model: config.model,
        }),
      );
      timeline?.noteHttpStatus(response.status);
      let data: GeminiResponseChunk;
      try {
        data = (await response.json()) as GeminiResponseChunk;
        ensureRequestActive(requestAbort, options.signal, response);
      } catch (err) {
        const timedOut = requestAbort.didTimeout();
        requestAbort.dispose();
        if (options.signal?.aborted) throw new Error("Request cancelled");
        const message = timedOut
          ? `Request timed out after ${requestAbort.timeoutMs}ms`
          : err instanceof Error
            ? err.message
            : String(err);
        if (attempt < MAX_ATTEMPTS) {
          options.onProgress?.(
            timedOut
              ? "Model request timed out — retrying…"
              : "Retrying model request…",
          );
          await sleep(backoffMs(attempt), options.signal);
          continue;
        }
        throw new Error(message);
      }
      requestAbort.dispose();

      const candidate = Array.isArray(data?.candidates) ? data.candidates[0] : undefined;
      if (!candidate) {
        const blocked = geminiBlockedPromptMessage(data?.promptFeedback);
        if (blocked) throw new Error(blocked);
        throw new Error("Empty model response");
      }

      const incomplete = geminiIncompleteReason(candidate.finishReason);
      if (incomplete) {
        agentLogError(
          "llm.error",
          llmFields(config, meta, {
            attempt,
            reason: "incomplete_response",
            message: incomplete,
            durationMs: Date.now() - startedAt,
            finishReason: candidate.finishReason,
          }),
        );
        throw new Error(incomplete);
      }

      const parts = Array.isArray(candidate.content?.parts)
        ? candidate.content.parts
        : [];
      let text = "";
      let thoughts = "";
      for (const part of parts) {
        if (!part || typeof part !== "object" || typeof part.text !== "string") continue;
        if (part.thought === true) thoughts += part.text;
        else text += part.text;
      }
      const trimmed = (text.trim().length > 0 ? text : thoughts).trim();
      if (!trimmed) {
        agentLogError(
          "llm.error",
          llmFields(config, meta, {
            attempt,
            reason: "empty_response",
            message: "Empty model response",
            durationMs: Date.now() - startedAt,
            finishReason: candidate.finishReason ?? null,
          }),
        );
        throw new Error("Empty model response");
      }

      const parsedUsage = parseGeminiUsage(data.usageMetadata);
      if (parsedUsage) timeline?.observe(parsedUsage);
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
              }
            : {}),
        }),
      );
      return { content: trimmed };
    }

    requestAbort.dispose();
    const raw = await response.text().catch(() => "");
    const message = geminiErrorMessage(response.status, raw);

    if (
      !thinkingFallbackDone &&
      isGeminiThinkingConfigRejected(response.status, message) &&
      applyThinkingFallback(body)
    ) {
      thinkingFallbackDone = true;
      agentLogWarn(
        "llm.thinking_config_fallback",
        llmFields(config, meta, {
          attempt,
          httpStatus: response.status,
          message,
        }),
      );
      attempt -= 1;
      timeline?.noteRetry(attempt + 1);
      continue;
    }

    if (
      !jsonSchemaFallbackDone &&
      isGeminiJsonSchemaRejected(response.status, message) &&
      applyJsonSchemaFallback(body)
    ) {
      jsonSchemaFallbackDone = true;
      agentLogWarn(
        "llm.response_format_fallback",
        llmFields(config, meta, {
          attempt,
          from: "responseJsonSchema",
          to: "responseMimeType",
          httpStatus: response.status,
          message,
        }),
      );
      attempt -= 1;
      timeline?.noteRetry(attempt + 1);
      continue;
    }

    if (RETRYABLE_STATUS.has(response.status) && attempt < MAX_ATTEMPTS) {
      const wait = retryAfterMs(response) ?? backoffMs(attempt);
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

  throw new Error("Model request failed after retries");
}
