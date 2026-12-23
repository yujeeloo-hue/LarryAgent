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
import { anthropicModelEndpoint } from "../../apiProtocol.js";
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
  type AnthropicUsageAccumulator,
  anthropicErrorMessage,
  anthropicIncompleteReason,
  buildAnthropicBody,
  hostedToolNameForAnthropicWireEntry,
  isAnthropicCacheControlRejected,
  isAnthropicHostedToolsRejected,
  isAnthropicOutputFormatRejected,
  isAnthropicThinkingConfigRejected,
  isAnthropicThinkingSignatureRejected,
  mergeAnthropicUsage,
  parseAnthropicUsage,
  stripAnthropicCacheControl,
  stripAnthropicHistoryThinkingBlocks,
} from "./wire.js";

const MAX_ATTEMPTS = 3;
const RETRYABLE_STATUS = new Set([429, 502, 503, 504, 529]);
const RETRY_AFTER_CAP_MS = 10_000;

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
    protocol: "anthropic",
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
  let changed = false;
  if (body.thinking !== undefined) {
    delete body.thinking;
    changed = true;
  }
  if (isPlainObject(body.output_config) && body.output_config.effort !== undefined) {
    const nextConfig: JsonObject = { ...body.output_config };
    delete nextConfig.effort;
    if (Object.keys(nextConfig).length > 0) {
      body.output_config = nextConfig;
    } else {
      delete body.output_config;
    }
    changed = true;
  }
  return changed;
}

function applySignatureFallback(body: JsonObject): boolean {
  const strippedHistory = stripAnthropicHistoryThinkingBlocks(body);
  const strippedThinking = applyThinkingFallback(body);
  return strippedHistory || strippedThinking;
}

function applyOutputFormatFallback(body: JsonObject): boolean {
  if (!isPlainObject(body.output_config) || body.output_config.format === undefined) {
    return false;
  }
  const nextConfig: JsonObject = { ...body.output_config };
  delete nextConfig.format;
  if (Object.keys(nextConfig).length > 0) {
    body.output_config = nextConfig;
  } else {
    delete body.output_config;
  }
  const hint = "Respond with valid JSON only. Do not include markdown fences or extra text.";
  if (Array.isArray(body.system)) {
    const exists = body.system.some(
      (block) => isPlainObject(block) && block.text === hint,
    );
    if (!exists) {
      body.system = [...body.system, { type: "text", text: hint }];
    }
  } else {
    body.system = [{ type: "text", text: hint }];
  }
  return true;
}

function applyHostedToolsFallback(body: JsonObject): string[] {
  if (!Array.isArray(body.tools) || body.tools.length === 0) return [];
  const kept: JsonObject[] = [];
  const stripped: string[] = [];
  for (const entry of body.tools) {
    if (!isPlainObject(entry)) continue;
    const hostedName = hostedToolNameForAnthropicWireEntry(entry);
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

function canonicalServerToolName(name: string): string {
  const lower = name.trim().toLowerCase();
  if (lower === "web_search" || lower.startsWith("web_search")) {
    return "web_search_call";
  }
  if (lower === "web_fetch" || lower.startsWith("web_fetch") || lower === "url_context") {
    return "url_context_call";
  }
  if (
    lower === "code_execution" ||
    lower === "bash_code_execution" ||
    lower === "text_editor_code_execution" ||
    lower.includes("code_execution")
  ) {
    return "code_interpreter_call";
  }
  return lower ? `${lower}_call` : "hosted_tool_call";
}

function buildServerToolStartItem(
  canonicalName: string,
  input: JsonObject | undefined,
): JsonObject {
  const item: JsonObject = { type: canonicalName };
  if (!input) return item;
  if (canonicalName === "web_search_call") {
    const query = typeof input.query === "string" ? input.query.trim() : "";
    if (query) {
      item.action = { type: "search", query, queries: [query] };
    }
    return item;
  }
  if (canonicalName === "url_context_call") {
    const url = safeHttpUrl(input.url);
    if (url) {
      item.action = { type: "open_page", url, sources: [{ url }] };
      item.urls = [{ url }];
    }
    return item;
  }
  if (canonicalName === "code_interpreter_call") {
    const code =
      typeof input.code === "string"
        ? input.code
        : typeof input.command === "string"
          ? input.command
          : typeof input.path === "string"
            ? input.path
            : undefined;
    if (code !== undefined) item.code = code;
    return item;
  }
  return item;
}

type TrackedServerTool = {
  id: string;
  rawName: string;
  canonicalName: string;
  inputObj?: JsonObject;
  done: boolean;
};

function createAnthropicHostedTracker() {
  const active = new Map<string, TrackedServerTool>();
  let seq = 0;

  const startServerTool = (
    rawId: unknown,
    rawName: unknown,
    initialInput?: unknown,
  ): { id: string; event: StreamEvent } => {
    seq += 1;
    const id =
      typeof rawId === "string" && rawId.trim().length > 0
        ? rawId.trim()
        : `anthropic_hosted_${seq}`;
    const nameStr = typeof rawName === "string" ? rawName.trim() : "";
    const canonicalName = canonicalServerToolName(nameStr);
    const inputObj =
      isPlainObject(initialInput) && Object.keys(initialInput).length > 0
        ? initialInput
        : undefined;
    const entry: TrackedServerTool = {
      id,
      rawName: nameStr,
      canonicalName,
      ...(inputObj ? { inputObj } : {}),
      done: false,
    };
    active.set(id, entry);
    return {
      id,
      event: {
        type: "hosted_tool",
        id,
        name: canonicalName,
        status: "in_progress",
        item: buildServerToolStartItem(canonicalName, inputObj),
      },
    };
  };

  const updateServerToolInput = (
    id: string,
    input: JsonObject,
  ): StreamEvent | null => {
    const entry = active.get(id);
    if (!entry || entry.done) return null;
    entry.inputObj = input;
    return {
      type: "hosted_tool",
      id: entry.id,
      name: entry.canonicalName,
      status: "in_progress",
      item: buildServerToolStartItem(entry.canonicalName, input),
    };
  };

  const consumeWebSearchResult = (
    toolUseId: unknown,
    content: unknown,
  ): StreamEvent => {
    const id =
      typeof toolUseId === "string" && toolUseId.trim().length > 0
        ? toolUseId.trim()
        : `anthropic_web_search_${++seq}`;
    const entry = active.get(id);
    if (entry) entry.done = true;
    const query =
      entry?.inputObj && typeof entry.inputObj.query === "string"
        ? entry.inputObj.query.trim()
        : "";
    if (
      isPlainObject(content) &&
      typeof content.type === "string" &&
      content.type.endsWith("_error")
    ) {
      const code =
        typeof content.error_code === "string" && content.error_code.trim()
          ? content.error_code.trim()
          : "web_search_error";
      return {
        type: "hosted_tool",
        id,
        name: "web_search_call",
        status: "failed",
        item: {
          type: "web_search_call",
          ...(query ? { action: { type: "search", query, queries: [query] } } : {}),
          error: { code, message: code },
        },
      };
    }
    const sources: JsonObject[] = [];
    const seenUrls = new Set<string>();
    if (Array.isArray(content)) {
      for (const item of content) {
        if (!isPlainObject(item)) continue;
        const url = safeHttpUrl(item.url);
        if (!url || seenUrls.has(url)) continue;
        seenUrls.add(url);
        const title =
          typeof item.title === "string" ? item.title.trim() : "";
        sources.push({ url, ...(title ? { title } : {}) });
      }
    }
    return {
      type: "hosted_tool",
      id,
      name: "web_search_call",
      status: "completed",
      item: {
        type: "web_search_call",
        action: {
          type: "search",
          ...(query ? { query, queries: [query] } : {}),
          ...(sources.length > 0 ? { sources } : {}),
        },
      },
    };
  };

  const consumeWebFetchResult = (
    toolUseId: unknown,
    content: unknown,
  ): StreamEvent => {
    const id =
      typeof toolUseId === "string" && toolUseId.trim().length > 0
        ? toolUseId.trim()
        : `anthropic_web_fetch_${++seq}`;
    const entry = active.get(id);
    if (entry) entry.done = true;
    const fallbackUrl =
      entry?.inputObj ? safeHttpUrl(entry.inputObj.url) : null;
    if (
      isPlainObject(content) &&
      typeof content.type === "string" &&
      content.type.endsWith("_error")
    ) {
      const code =
        typeof content.error_code === "string" && content.error_code.trim()
          ? content.error_code.trim()
          : "web_fetch_error";
      return {
        type: "hosted_tool",
        id,
        name: "url_context_call",
        status: "failed",
        item: {
          type: "url_context_call",
          ...(fallbackUrl
            ? {
                action: {
                  type: "open_page",
                  url: fallbackUrl,
                  sources: [{ url: fallbackUrl }],
                },
                urls: [{ url: fallbackUrl, status: code }],
              }
            : {}),
          error: { code, message: code },
        },
      };
    }
    const url =
      (isPlainObject(content) ? safeHttpUrl(content.url) : null) ?? fallbackUrl;
    const doc =
      isPlainObject(content) && isPlainObject(content.content)
        ? content.content
        : undefined;
    const title =
      doc && typeof doc.title === "string" ? doc.title.trim() : "";
    const sources: JsonObject[] = url
      ? [{ url, ...(title ? { title } : {}) }]
      : [];
    return {
      type: "hosted_tool",
      id,
      name: "url_context_call",
      status: "completed",
      item: {
        type: "url_context_call",
        ...(url
          ? {
              action: { type: "open_page", url, sources },
              urls: [{ url, status: "ok" }],
            }
          : {}),
      },
    };
  };

  const consumeCodeExecutionResult = (
    toolUseId: unknown,
    content: unknown,
  ): StreamEvent => {
    const id =
      typeof toolUseId === "string" && toolUseId.trim().length > 0
        ? toolUseId.trim()
        : `anthropic_code_exec_${++seq}`;
    const entry = active.get(id);
    if (entry) entry.done = true;
    const code =
      entry?.inputObj && typeof entry.inputObj.code === "string"
        ? entry.inputObj.code
        : entry?.inputObj && typeof entry.inputObj.command === "string"
          ? entry.inputObj.command
          : undefined;
    if (
      isPlainObject(content) &&
      typeof content.type === "string" &&
      content.type.endsWith("_error")
    ) {
      const errorCode =
        typeof content.error_code === "string" && content.error_code.trim()
          ? content.error_code.trim()
          : "code_execution_error";
      return {
        type: "hosted_tool",
        id,
        name: "code_interpreter_call",
        status: "failed",
        item: {
          type: "code_interpreter_call",
          ...(code !== undefined ? { code } : {}),
          error: { code: errorCode, message: errorCode },
        },
      };
    }
    const stdout =
      isPlainObject(content) && typeof content.stdout === "string"
        ? content.stdout
        : "";
    const stderr =
      isPlainObject(content) && typeof content.stderr === "string"
        ? content.stderr
        : "";
    const returnCode =
      isPlainObject(content) && typeof content.return_code === "number"
        ? content.return_code
        : undefined;
    const combinedOutput = [stdout, stderr].filter((s) => s.length > 0).join("\n");
    const failed = returnCode !== undefined && returnCode !== 0;
    return {
      type: "hosted_tool",
      id,
      name: "code_interpreter_call",
      status: failed ? "failed" : "completed",
      item: {
        type: "code_interpreter_call",
        ...(code !== undefined ? { code } : {}),
        ...(combinedOutput ? { output: combinedOutput } : {}),
        ...(returnCode !== undefined ? { return_code: returnCode } : {}),
        ...(failed
          ? {
              error: {
                message: stderr.trim() || `Exited with code ${returnCode}`,
              },
            }
          : {}),
      },
    };
  };

  const finalize = (sawError: boolean): StreamEvent[] => {
    const out: StreamEvent[] = [];
    for (const entry of active.values()) {
      if (entry.done) continue;
      entry.done = true;
      out.push({
        type: "hosted_tool",
        id: entry.id,
        name: entry.canonicalName,
        status: sawError ? "incomplete" : "completed",
        item: buildServerToolStartItem(entry.canonicalName, entry.inputObj),
      });
    }
    return out;
  };

  return {
    startServerTool,
    updateServerToolInput,
    consumeWebSearchResult,
    consumeWebFetchResult,
    consumeCodeExecutionResult,
    finalize,
  };
}

function serializeToolArgs(raw: string, initialInput?: JsonObject): {
  argumentsRaw: string;
  argumentsObj: JsonObject;
  argumentsError?: string;
} {
  const trimmed = raw.trim();
  if (trimmed.length > 0) {
    const parsed = parseToolArgumentsRaw(trimmed);
    if (parsed.ok) {
      return { argumentsRaw: trimmed, argumentsObj: parsed.value };
    }
    return {
      argumentsRaw: trimmed,
      argumentsObj: {},
      argumentsError: parsed.error,
    };
  }
  if (initialInput && Object.keys(initialInput).length > 0) {
    try {
      const serialized = JSON.stringify(initialInput);
      return { argumentsRaw: serialized, argumentsObj: initialInput };
    } catch {
      return { argumentsRaw: "{}", argumentsObj: {} };
    }
  }
  return { argumentsRaw: "{}", argumentsObj: {} };
}

type ActiveBlock =
  | { kind: "text" }
  | { kind: "thinking"; thinking: string; signature: string }
  | { kind: "redacted_thinking"; data: string }
  | { kind: "tool_use"; id: string; name: string; rawArgs: string; initialInput?: JsonObject }
  | { kind: "server_tool_use"; id: string; rawArgs: string; initialInput?: JsonObject }
  | { kind: "other" };

function* consumeAnthropicResponseObject(
  data: unknown,
  signal?: AbortSignal,
): Generator<StreamEvent, void, undefined> {
  if (!isPlainObject(data)) {
    yield { type: "error", message: "Invalid JSON response from model" };
    yield { type: "done", reason: "error" };
    return;
  }
  if (data.type === "error" || isPlainObject(data.error)) {
    const msg = anthropicErrorMessage(200, JSON.stringify(data));
    yield { type: "error", message: msg };
    yield { type: "done", reason: "error" };
    return;
  }

  const hostedTracker = createAnthropicHostedTracker();
  const usageAcc: AnthropicUsageAccumulator = {};
  mergeAnthropicUsage(usageAcc, data.usage);
  const pendingToolCalls: Extract<StreamEvent, { type: "tool_call" }>[] = [];
  let callSeq = 0;

  const content = Array.isArray(data.content) ? data.content : [];
  for (const block of content) {
    if (signal?.aborted) break;
    if (!isPlainObject(block)) continue;
    const type = typeof block.type === "string" ? block.type : "";
    if (type === "text" && typeof block.text === "string" && block.text.length > 0) {
      yield { type: "text_delta", text: block.text };
    } else if (type === "thinking") {
      const thinking = typeof block.thinking === "string" ? block.thinking : "";
      const signature = typeof block.signature === "string" ? block.signature : "";
      if (thinking.length > 0) {
        yield { type: "reasoning_delta", text: thinking };
      }
      if (signature.length > 0) {
        yield {
          type: "thinking_block",
          block: { type: "thinking", thinking, signature },
        };
      }
    } else if (
      type === "redacted_thinking" &&
      typeof block.data === "string" &&
      block.data.length > 0
    ) {
      yield {
        type: "thinking_block",
        block: { type: "redacted_thinking", data: block.data },
      };
    } else if (type === "tool_use") {
      const name = typeof block.name === "string" ? block.name.trim() : "";
      if (!name) continue;
      callSeq += 1;
      const id =
        typeof block.id === "string" && block.id.trim().length > 0
          ? block.id.trim()
          : `toolu_${callSeq}`;
      const initialInput = isPlainObject(block.input) ? block.input : undefined;
      const { argumentsRaw, argumentsObj, argumentsError } = serializeToolArgs(
        "",
        initialInput,
      );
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
      });
    } else if (type === "server_tool_use") {
      yield hostedTracker.startServerTool(block.id, block.name, block.input).event;
    } else if (type === "web_search_tool_result") {
      yield hostedTracker.consumeWebSearchResult(block.tool_use_id, block.content);
    } else if (type === "web_fetch_tool_result") {
      yield hostedTracker.consumeWebFetchResult(block.tool_use_id, block.content);
    } else if (
      type === "code_execution_tool_result" ||
      type === "bash_code_execution_tool_result" ||
      type === "text_editor_code_execution_tool_result"
    ) {
      yield hostedTracker.consumeCodeExecutionResult(block.tool_use_id, block.content);
    }
  }

  let sawError = false;
  const incomplete = anthropicIncompleteReason(data.stop_reason);
  if (incomplete) {
    sawError = true;
    yield { type: "error", message: incomplete };
  }

  const usageEvent = parseAnthropicUsage(usageAcc);
  if (usageEvent) yield usageEvent;

  for (const trailing of hostedTracker.finalize(sawError)) {
    yield trailing;
  }

  if (!sawError && !signal?.aborted) {
    for (const tc of pendingToolCalls) {
      yield tc;
    }
  }

  if (signal?.aborted) {
    yield { type: "error", message: "Request cancelled" };
    yield { type: "done", reason: "cancelled" };
  } else {
    yield { type: "done", reason: sawError ? "error" : "completed" };
  }
}

async function* consumeAnthropicStream(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<StreamEvent, void, undefined> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let currentEventName = "";
  let sawError = false;
  let sawCompletionMarker = false;
  let emittedUsage = false;
  let callSeq = 0;

  const usageAcc: AnthropicUsageAccumulator = {};
  const blocks = new Map<number, ActiveBlock>();
  const pendingToolCalls: Extract<StreamEvent, { type: "tool_call" }>[] = [];
  const hostedTracker = createAnthropicHostedTracker();

  const cancelReader = (): void => {
    void reader.cancel().catch(() => {});
  };
  if (signal) {
    if (signal.aborted) {
      cancelReader();
      reader.releaseLock();
      yield { type: "error", message: "Request cancelled" };
      yield { type: "done", reason: "cancelled" };
      return;
    }
    signal.addEventListener("abort", cancelReader, { once: true });
  }

  const processEvent = function* (
    data: unknown,
    sseEvent: string,
  ): Generator<StreamEvent, void, undefined> {
    if (!isPlainObject(data)) return;
    const type =
      typeof data.type === "string" && data.type.length > 0
        ? data.type
        : sseEvent;

    if (type === "ping") return;

    if (type === "error") {
      sawError = true;
      const errObj = isPlainObject(data.error) ? data.error : undefined;
      const message =
        errObj && typeof errObj.message === "string" && errObj.message.trim()
          ? errObj.message.trim()
          : typeof data.message === "string" && data.message.trim()
            ? data.message.trim()
            : "Anthropic stream error";
      yield { type: "error", message };
      return;
    }

    if (type === "message_start") {
      const msg = isPlainObject(data.message) ? data.message : undefined;
      if (msg) mergeAnthropicUsage(usageAcc, msg.usage);
      return;
    }

    if (type === "content_block_start") {
      const index = typeof data.index === "number" ? data.index : blocks.size;
      const block = isPlainObject(data.content_block)
        ? data.content_block
        : undefined;
      if (!block) return;
      const blockType = typeof block.type === "string" ? block.type : "";

      if (blockType === "text") {
        blocks.set(index, { kind: "text" });
        if (typeof block.text === "string" && block.text.length > 0) {
          yield { type: "text_delta", text: block.text };
        }
        return;
      }

      if (blockType === "thinking") {
        const thinking = typeof block.thinking === "string" ? block.thinking : "";
        const signature = typeof block.signature === "string" ? block.signature : "";
        blocks.set(index, { kind: "thinking", thinking, signature });
        if (thinking.length > 0) {
          yield { type: "reasoning_delta", text: thinking };
        }
        return;
      }

      if (blockType === "redacted_thinking") {
        const redactedData = typeof block.data === "string" ? block.data : "";
        blocks.set(index, { kind: "redacted_thinking", data: redactedData });
        return;
      }

      if (blockType === "tool_use") {
        callSeq += 1;
        const id =
          typeof block.id === "string" && block.id.trim().length > 0
            ? block.id.trim()
            : `toolu_${callSeq}`;
        const name = typeof block.name === "string" ? block.name.trim() : "";
        const initialInput =
          isPlainObject(block.input) && Object.keys(block.input).length > 0
            ? block.input
            : undefined;
        blocks.set(index, {
          kind: "tool_use",
          id,
          name,
          rawArgs: "",
          ...(initialInput ? { initialInput } : {}),
        });
        return;
      }

      if (blockType === "server_tool_use") {
        const initialInput =
          isPlainObject(block.input) && Object.keys(block.input).length > 0
            ? block.input
            : undefined;
        const started = hostedTracker.startServerTool(
          block.id,
          block.name,
          initialInput,
        );
        blocks.set(index, {
          kind: "server_tool_use",
          id: started.id,
          rawArgs: "",
          ...(initialInput ? { initialInput } : {}),
        });
        yield started.event;
        return;
      }

      if (blockType === "web_search_tool_result") {
        blocks.set(index, { kind: "other" });
        yield hostedTracker.consumeWebSearchResult(
          block.tool_use_id,
          block.content,
        );
        return;
      }

      if (blockType === "web_fetch_tool_result") {
        blocks.set(index, { kind: "other" });
        yield hostedTracker.consumeWebFetchResult(
          block.tool_use_id,
          block.content,
        );
        return;
      }

      if (
        blockType === "code_execution_tool_result" ||
        blockType === "bash_code_execution_tool_result" ||
        blockType === "text_editor_code_execution_tool_result"
      ) {
        blocks.set(index, { kind: "other" });
        yield hostedTracker.consumeCodeExecutionResult(
          block.tool_use_id,
          block.content,
        );
        return;
      }

      blocks.set(index, { kind: "other" });
      return;
    }

    if (type === "content_block_delta") {
      const index = typeof data.index === "number" ? data.index : -1;
      const active = blocks.get(index);
      const delta = isPlainObject(data.delta) ? data.delta : undefined;
      if (!delta) return;
      const deltaType = typeof delta.type === "string" ? delta.type : "";

      if (deltaType === "text_delta" && typeof delta.text === "string" && delta.text.length > 0) {
        yield { type: "text_delta", text: delta.text };
        return;
      }

      if (deltaType === "thinking_delta" && typeof delta.thinking === "string") {
        if (active?.kind === "thinking") {
          active.thinking += delta.thinking;
        }
        if (delta.thinking.length > 0) {
          yield { type: "reasoning_delta", text: delta.thinking };
        }
        return;
      }

      if (deltaType === "signature_delta" && typeof delta.signature === "string") {
        if (active?.kind === "thinking") {
          active.signature += delta.signature;
        }
        return;
      }

      if (deltaType === "input_json_delta" && typeof delta.partial_json === "string") {
        if (active?.kind === "tool_use") {
          active.rawArgs += delta.partial_json;
          if (delta.partial_json.length > 0) {
            yield {
              type: "tool_call_delta",
              id: active.id,
              name: active.name,
              argumentsRawDelta: delta.partial_json,
            };
          }
        } else if (active?.kind === "server_tool_use") {
          active.rawArgs += delta.partial_json;
        }
        return;
      }
      return;
    }

    if (type === "content_block_stop") {
      const index = typeof data.index === "number" ? data.index : -1;
      const active = blocks.get(index);
      if (!active) return;
      blocks.delete(index);

      if (active.kind === "thinking") {
        if (active.signature.length > 0) {
          yield {
            type: "thinking_block",
            block: {
              type: "thinking",
              thinking: active.thinking,
              signature: active.signature,
            },
          };
        }
        return;
      }

      if (active.kind === "redacted_thinking") {
        if (active.data.length > 0) {
          yield {
            type: "thinking_block",
            block: { type: "redacted_thinking", data: active.data },
          };
        }
        return;
      }

      if (active.kind === "tool_use") {
        if (!active.name) return;
        const { argumentsRaw, argumentsObj, argumentsError } = serializeToolArgs(
          active.rawArgs,
          active.initialInput,
        );
        if (active.rawArgs.length === 0 && argumentsRaw.length > 0) {
          yield {
            type: "tool_call_delta",
            id: active.id,
            name: active.name,
            argumentsRawDelta: argumentsRaw,
          };
        }
        pendingToolCalls.push({
          type: "tool_call",
          id: active.id,
          name: active.name,
          arguments: argumentsObj,
          argumentsRaw,
          ...(argumentsError ? { argumentsError } : {}),
        });
        return;
      }

      if (active.kind === "server_tool_use") {
        const { argumentsObj } = serializeToolArgs(
          active.rawArgs,
          active.initialInput,
        );
        if (Object.keys(argumentsObj).length > 0) {
          const updated = hostedTracker.updateServerToolInput(
            active.id,
            argumentsObj,
          );
          if (updated) yield updated;
        }
      }
      return;
    }

    if (type === "message_delta") {
      mergeAnthropicUsage(usageAcc, data.usage);
      const usageEvent = parseAnthropicUsage(usageAcc);
      if (usageEvent) {
        emittedUsage = true;
        yield usageEvent;
      }
      const delta = isPlainObject(data.delta) ? data.delta : undefined;
      if (delta && typeof delta.stop_reason === "string" && delta.stop_reason) {
        sawCompletionMarker = true;
        const incomplete = anthropicIncompleteReason(delta.stop_reason);
        if (incomplete) {
          sawError = true;
          yield { type: "error", message: incomplete };
        }
      }
      return;
    }

    if (type === "message_stop") {
      sawCompletionMarker = true;
      if (!emittedUsage) {
        const usageEvent = parseAnthropicUsage(usageAcc);
        if (usageEvent) {
          emittedUsage = true;
          yield usageEvent;
        }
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
      line = line.replace(/\r$/, "");
      if (!line) {
        currentEventName = "";
        continue;
      }
      if (line.startsWith(":")) continue;
      if (line.startsWith("event:")) {
        currentEventName = line.slice(6).trim();
        continue;
      }
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload) continue;
      if (payload === "[DONE]") {
        sawCompletionMarker = true;
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(payload);
      } catch {
        sawError = true;
        yield { type: "error", message: "Invalid JSON in model stream" };
        continue;
      }
      yield* processEvent(parsed, currentEventName);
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
      if (!emittedUsage) {
        const usageEvent = parseAnthropicUsage(usageAcc);
        if (usageEvent) yield usageEvent;
      }
      for (const trailing of hostedTracker.finalize(sawError)) {
        yield trailing;
      }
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

export async function* streamAnthropic(
  config: OpenAiCompatibleClientConfig,
  options: StreamChatOptions,
): AsyncGenerator<StreamEvent, void, undefined> {
  const meta = options.meta;
  const body = buildAnthropicBody(config, {
    messages: options.messages,
    ...(options.tools ? { tools: options.tools } : {}),
    ...(options.nativeTools ? { nativeTools: options.nativeTools } : {}),
    ...(options.extraBody ? { extraBody: options.extraBody } : {}),
    stream: true,
  });
  if (!meta?.sessionId) {
    yield* streamAnthropicImpl(config, options, body);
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
    yield* streamAnthropicImpl(config, options, body);
    return;
  }
  try {
    for await (const event of streamAnthropicImpl(config, options, body, timeline)) {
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

async function* streamAnthropicImpl(
  config: OpenAiCompatibleClientConfig,
  options: StreamChatOptions,
  body: JsonObject,
  timeline?: LlmTimelineEntry,
): AsyncGenerator<StreamEvent, void, undefined> {
  const url = anthropicModelEndpoint(config);
  const meta = options.meta;
  const sessionId = resolvePromptCacheKey(options.promptCacheKey, meta);
  const startedAt = Date.now();
  const attemptLimit = resolveAttemptLimit(options.maxAttempts);
  let signatureFallbackDone = false;
  let thinkingFallbackDone = false;
  let outputFormatFallbackDone = false;
  let cacheControlFallbackDone = false;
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
          authStyle: "anthropic",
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
          endpointUrl: url,
          apiKey: config.apiKey,
          model: config.model,
        }),
      );
      timeline?.noteHttpStatus(response.status);
      const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
      try {
        if (contentType.includes("application/json")) {
          const parsed: unknown = await response.json();
          requestAbort.dispose();
          yield* consumeAnthropicResponseObject(parsed, options.signal);
          return;
        }
        if (!response.body) {
          requestAbort.dispose();
          yield { type: "error", message: "Empty response stream from model" };
          yield { type: "done", reason: "error" };
          return;
        }
        for await (const event of consumeAnthropicStream(
          response.body,
          options.signal,
        )) {
          yield event;
        }
        requestAbort.dispose();
        return;
      } catch (err) {
        requestAbort.dispose();
        const cancelled = options.signal?.aborted === true;
        const message = err instanceof Error ? err.message : String(err);
        yield {
          type: "error",
          message: cancelled ? "Request cancelled" : message,
        };
        yield { type: "done", reason: cancelled ? "cancelled" : "error" };
        return;
      }
    }

    let raw = "";
    try {
      raw = await response.text();
    } catch {
      raw = "";
    } finally {
      requestAbort.dispose();
    }
    const message = anthropicErrorMessage(response.status, raw);

    if (
      !signatureFallbackDone &&
      isAnthropicThinkingSignatureRejected(response.status, message) &&
      applySignatureFallback(body)
    ) {
      signatureFallbackDone = true;
      thinkingFallbackDone = true;
      agentLogWarn(
        "llm.thinking_signature_fallback",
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
      !cacheControlFallbackDone &&
      isAnthropicCacheControlRejected(response.status, message) &&
      stripAnthropicCacheControl(body)
    ) {
      cacheControlFallbackDone = true;
      agentLogWarn(
        "llm.cache_control_fallback",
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
      !thinkingFallbackDone &&
      isAnthropicThinkingConfigRejected(response.status, message) &&
      applyThinkingFallback(body)
    ) {
      thinkingFallbackDone = true;
      agentLogWarn(
        "llm.thinking_fallback",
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
      !outputFormatFallbackDone &&
      isAnthropicOutputFormatRejected(response.status, message) &&
      applyOutputFormatFallback(body)
    ) {
      outputFormatFallbackDone = true;
      agentLogWarn(
        "llm.response_format_fallback",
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
      !hostedToolsFallbackDone &&
      isAnthropicHostedToolsRejected(response.status, message)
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
            id: `anthropic_hosted_fallback_${i + 1}`,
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

export async function anthropicOnce(
  config: OpenAiCompatibleClientConfig,
  options: LlmCompleteOptions,
): Promise<LlmCompleteResult> {
  const meta = options.meta;
  const body = buildAnthropicBody(config, {
    messages: options.messages,
    ...(options.extraBody ? { extraBody: options.extraBody } : {}),
    ...(options.responseFormat ? { responseFormat: options.responseFormat } : {}),
    stream: false,
  });
  if (!meta?.sessionId) {
    return anthropicOnceImpl(config, options, body);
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
    return anthropicOnceImpl(config, options, body);
  }
  try {
    const result = await anthropicOnceImpl(config, options, body, timeline);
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

async function anthropicOnceImpl(
  config: OpenAiCompatibleClientConfig,
  options: LlmCompleteOptions,
  body: JsonObject,
  timeline?: LlmTimelineEntry,
): Promise<LlmCompleteResult> {
  const url = anthropicModelEndpoint(config);
  const meta = options.meta;
  const sessionId = resolvePromptCacheKey(options.promptCacheKey, meta);
  const startedAt = Date.now();
  let signatureFallbackDone = false;
  let thinkingFallbackDone = false;
  let outputFormatFallbackDone = false;
  let cacheControlFallbackDone = false;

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
          authStyle: "anthropic",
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
      let data: unknown;
      try {
        data = await response.json();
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
      } finally {
        requestAbort.dispose();
      }

      if (!isPlainObject(data)) {
        throw new Error("Invalid JSON response from model");
      }
      if (data.type === "error" || isPlainObject(data.error)) {
        throw new Error(anthropicErrorMessage(response.status, JSON.stringify(data)));
      }
      const usageAcc: AnthropicUsageAccumulator = {};
      mergeAnthropicUsage(usageAcc, data.usage);
      const usageEvent = parseAnthropicUsage(usageAcc);
      if (usageEvent) timeline?.observe(usageEvent);

      const texts: string[] = [];
      const content = Array.isArray(data.content) ? data.content : [];
      for (const block of content) {
        if (
          isPlainObject(block) &&
          block.type === "text" &&
          typeof block.text === "string"
        ) {
          texts.push(block.text);
        }
      }
      const text = texts.join("");
      agentLogInfo(
        "llm.complete",
        llmFields(config, meta, {
          chars: text.length,
          durationMs: Date.now() - startedAt,
          preview: truncateForLog(text, 300),
        }),
      );
      return { content: text };
    }

    let raw = "";
    try {
      raw = await response.text();
    } catch {
      raw = "";
    } finally {
      requestAbort.dispose();
    }
    const message = anthropicErrorMessage(response.status, raw);

    if (
      !signatureFallbackDone &&
      isAnthropicThinkingSignatureRejected(response.status, message) &&
      applySignatureFallback(body)
    ) {
      signatureFallbackDone = true;
      thinkingFallbackDone = true;
      attempt -= 1;
      timeline?.noteRetry(attempt + 1);
      continue;
    }

    if (
      !cacheControlFallbackDone &&
      isAnthropicCacheControlRejected(response.status, message) &&
      stripAnthropicCacheControl(body)
    ) {
      cacheControlFallbackDone = true;
      attempt -= 1;
      timeline?.noteRetry(attempt + 1);
      continue;
    }

    if (
      !thinkingFallbackDone &&
      isAnthropicThinkingConfigRejected(response.status, message) &&
      applyThinkingFallback(body)
    ) {
      thinkingFallbackDone = true;
      attempt -= 1;
      timeline?.noteRetry(attempt + 1);
      continue;
    }

    if (
      !outputFormatFallbackDone &&
      isAnthropicOutputFormatRejected(response.status, message) &&
      applyOutputFormatFallback(body)
    ) {
      outputFormatFallbackDone = true;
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

  throw new Error("Anthropic request failed after retries");
}
