import { chatCompletionOnce, streamChatCompletion } from "../llm/openaiCompatibleClient.js";
import type {
  ChatResponseFormat,
  OpenAiChatMessage,
  OpenAiCompatibleClientConfig,
  OpenAiContentPart,
  OpenAiToolDefinition,
} from "../llm/types.js";
import type { JsonObject } from "../shared/jsonTypes.js";
import type {
  PluginLlmCompleteRequest,
  PluginLlmCompleteResponse,
  PluginLlmContentPart,
  PluginLlmMessage,
  PluginLlmResponseFormat,
  PluginLlmToolCallResult,
  PluginLlmToolDefinition,
  PluginLlmUsage,
} from "./types.js";

const DEFAULT_TIMEOUT_MS = 60_000;
const MIN_TIMEOUT_MS = 5_000;
const MAX_TIMEOUT_MS = 180_000;
const MAX_TOKENS_CAP = 32_768;
const MAX_MESSAGES = 128;
const MAX_TOOLS = 64;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseContentParts(raw: unknown): PluginLlmContentPart[] | null {
  if (!Array.isArray(raw)) return null;
  const out: PluginLlmContentPart[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    if (item.type === "text" && typeof item.text === "string") {
      out.push({ type: "text", text: item.text });
    } else if (
      item.type === "image_url" &&
      isRecord(item.image_url) &&
      typeof item.image_url.url === "string" &&
      item.image_url.url.trim()
    ) {
      const detail =
        item.image_url.detail === "low" ||
        item.image_url.detail === "high" ||
        item.image_url.detail === "auto"
          ? item.image_url.detail
          : undefined;
      out.push({
        type: "image_url",
        image_url: {
          url: item.image_url.url.trim(),
          ...(detail ? { detail } : {}),
        },
      });
    }
  }
  return out.length > 0 ? out : null;
}

function parseMessage(raw: unknown): PluginLlmMessage | null {
  if (!isRecord(raw)) return null;
  const role = raw.role;
  if (
    role !== "system" &&
    role !== "user" &&
    role !== "assistant" &&
    role !== "tool"
  ) {
    return null;
  }

  let content: string | PluginLlmContentPart[] | null = null;
  if (typeof raw.content === "string") {
    content = raw.content;
  } else if (raw.content === null) {
    content = null;
  } else {
    const parts = parseContentParts(raw.content);
    if (parts) content = parts;
  }

  const msg: PluginLlmMessage = { role, content };
  if (typeof raw.name === "string" && raw.name.trim()) {
    msg.name = raw.name.trim();
  }
  if (typeof raw.tool_call_id === "string" && raw.tool_call_id.trim()) {
    msg.tool_call_id = raw.tool_call_id.trim();
  }
  if (Array.isArray(raw.tool_calls)) {
    const calls: NonNullable<PluginLlmMessage["tool_calls"]> = [];
    for (const tc of raw.tool_calls) {
      if (!isRecord(tc) || !isRecord(tc.function)) continue;
      const id = typeof tc.id === "string" ? tc.id.trim() : "";
      const name = typeof tc.function.name === "string" ? tc.function.name.trim() : "";
      const args =
        typeof tc.function.arguments === "string"
          ? tc.function.arguments
          : JSON.stringify(tc.function.arguments ?? {});
      if (!id || !name) continue;
      calls.push({
        id,
        type: "function",
        function: { name, arguments: args },
      });
    }
    if (calls.length > 0) msg.tool_calls = calls;
  }

  if (content === null && !msg.tool_calls) return null;
  return msg;
}

function parseTools(raw: unknown): PluginLlmToolDefinition[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: PluginLlmToolDefinition[] = [];
  for (const item of raw.slice(0, MAX_TOOLS)) {
    if (!isRecord(item)) continue;
    const fn = isRecord(item.function) ? item.function : item;
    const name = typeof fn.name === "string" ? fn.name.trim() : "";
    if (!name) continue;
    out.push({
      type: "function",
      function: {
        name,
        ...(typeof fn.description === "string" && fn.description.trim()
          ? { description: fn.description.trim() }
          : {}),
        ...(isRecord(fn.parameters) ? { parameters: fn.parameters } : {}),
        ...(typeof fn.strict === "boolean" ? { strict: fn.strict } : {}),
      },
    });
  }
  return out.length > 0 ? out : undefined;
}

function parseResponseFormat(raw: unknown): PluginLlmResponseFormat | undefined {
  if (!isRecord(raw)) return undefined;
  if (raw.type === "json_object") {
    return { type: "json_object" };
  }
  if (raw.type === "json_schema" && isRecord(raw.json_schema)) {
    const js = raw.json_schema;
    const name = typeof js.name === "string" && js.name.trim() ? js.name.trim() : "";
    if (!name || !isRecord(js.schema)) return undefined;
    return {
      type: "json_schema",
      json_schema: {
        name,
        ...(typeof js.strict === "boolean" ? { strict: js.strict } : {}),
        schema: js.schema,
      },
    };
  }
  return undefined;
}

/**
 * Validates and normalizes a Host RPC `llm.complete` params object.
 * Accepts either convenience `{ prompt, system? }` or chat `{ messages, system? }`.
 * Deliberately ignores any model/provider/apiKey/baseUrl hints from plugins.
 */
export function parsePluginLlmCompleteRequest(
  params: Record<string, unknown>,
): PluginLlmCompleteRequest {
  const messages: PluginLlmMessage[] = [];

  if (typeof params.system === "string" && params.system.trim()) {
    messages.push({ role: "system", content: params.system.trim() });
  }

  if (Array.isArray(params.messages) && params.messages.length > 0) {
    for (const raw of params.messages.slice(0, MAX_MESSAGES)) {
      const parsed = parseMessage(raw);
      if (parsed) messages.push(parsed);
    }
  } else if (typeof params.prompt === "string" && params.prompt.trim()) {
    messages.push({ role: "user", content: params.prompt.trim() });
  }

  const hasNonSystem = messages.some((m) => m.role !== "system");
  if (!hasNonSystem) {
    throw new Error("llm.complete requires a non-empty prompt or at least one non-system message.");
  }

  const tools = parseTools(params.tools);
  const responseFormat = parseResponseFormat(params.responseFormat);

  let temperature: number | undefined;
  if (typeof params.temperature === "number" && Number.isFinite(params.temperature)) {
    temperature = Math.max(0, Math.min(2, params.temperature));
  }

  let maxTokens: number | undefined;
  if (typeof params.maxTokens === "number" && Number.isFinite(params.maxTokens)) {
    maxTokens = Math.max(1, Math.min(MAX_TOKENS_CAP, Math.floor(params.maxTokens)));
  }

  let timeoutMs: number | undefined;
  if (typeof params.timeoutMs === "number" && Number.isFinite(params.timeoutMs)) {
    timeoutMs = Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.floor(params.timeoutMs)));
  }

  return {
    messages,
    ...(tools ? { tools } : {}),
    ...(responseFormat ? { responseFormat } : {}),
    ...(temperature !== undefined ? { temperature } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  };
}

/**
 * Strips any API keys, bearer tokens, provider endpoints, and provider/model identifiers
 * before returning an error message to a plugin.
 */
export function sanitizePluginLlmError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  if (/missing api key|no usable|unknown llm provider|no provider/i.test(raw)) {
    return "Assigned LLM is not configured or ready. Please configure an LLM provider in Larry Agent Settings.";
  }
  if (/abort|timed?\s*out|timeout/i.test(raw)) {
    return "Assigned LLM request timed out.";
  }
  if (/\b429\b|rate.?limit/i.test(raw)) {
    return "Assigned LLM is temporarily rate-limited. Please retry shortly.";
  }
  if (/\b(401|403)\b|unauthorized|invalid.?api.?key|authentication/i.test(raw)) {
    return "Assigned LLM authentication failed. Please check credentials in Larry Agent Settings.";
  }
  const scrubbed = raw
    .replace(/https?:\/\/[^\s"'<>]+/gi, "[endpoint]")
    .replace(/\b(?:Bearer\s+)?(?:sk-|rk-|pk-|AIza|xai-|gsk_|ant-)[A-Za-z0-9._-]{6,}/gi, "[redacted]")
    .replace(/\s+/g, " ")
    .trim();
  if (!scrubbed) return "Assigned LLM request failed.";
  return `Assigned LLM request failed: ${scrubbed.slice(0, 240)}`;
}

function toOpenAiMessages(messages: readonly PluginLlmMessage[]): OpenAiChatMessage[] {
  return messages.map((m) => ({
    role: m.role,
    content: Array.isArray(m.content)
      ? (m.content as OpenAiContentPart[])
      : m.content,
    ...(m.name ? { name: m.name } : {}),
    ...(m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}),
    ...(m.tool_calls ? { tool_calls: m.tool_calls } : {}),
  }));
}

function toOpenAiTools(
  tools: readonly PluginLlmToolDefinition[],
): OpenAiToolDefinition[] {
  return tools.map((tool) => ({
    type: "function",
    function: {
      name: tool.function.name,
      ...(tool.function.description ? { description: tool.function.description } : {}),
      ...(tool.function.parameters
        ? { parameters: tool.function.parameters as JsonObject }
        : {}),
      ...(tool.function.strict !== undefined ? { strict: tool.function.strict } : {}),
    },
  }));
}

function toChatResponseFormat(
  fmt: PluginLlmResponseFormat,
): ChatResponseFormat {
  if (fmt.type === "json_object") return { type: "json_object" };
  return {
    type: "json_schema",
    json_schema: {
      name: fmt.json_schema.name,
      strict: fmt.json_schema.strict ?? true,
      schema: fmt.json_schema.schema as JsonObject,
    },
  };
}

export async function executePluginLlmComplete(input: {
  client: OpenAiCompatibleClientConfig;
  pluginDir: string;
  request: PluginLlmCompleteRequest;
  signal?: AbortSignal;
}): Promise<PluginLlmCompleteResponse> {
  const { client, pluginDir, request } = input;
  const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const messages = toOpenAiMessages(request.messages);
  const extraBody: JsonObject = {};
  if (request.temperature !== undefined) extraBody.temperature = request.temperature;
  if (request.maxTokens !== undefined) extraBody.max_tokens = request.maxTokens;
  const hasExtraBody = Object.keys(extraBody).length > 0;
  const meta = {
    sessionId: `plugin:${pluginDir}`,
    purpose: "plugin_llm" as const,
  };

  try {
    if (request.tools && request.tools.length > 0) {
      let content = "";
      const toolCalls: PluginLlmToolCallResult[] = [];
      let usage: PluginLlmUsage | undefined;
      let streamError: string | null = null;

      for await (const ev of streamChatCompletion(client, {
        messages,
        tools: toOpenAiTools(request.tools),
        timeoutMs,
        meta,
        ...(hasExtraBody ? { extraBody } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
      })) {
        if (ev.type === "text_delta") {
          content += ev.text;
        } else if (ev.type === "tool_call") {
          toolCalls.push({
            id: ev.id,
            name: ev.name,
            arguments: ev.arguments as Record<string, unknown>,
            argumentsRaw: ev.argumentsRaw,
          });
        } else if (ev.type === "usage") {
          usage = {
            ...(ev.promptTokens !== undefined ? { promptTokens: ev.promptTokens } : {}),
            ...(ev.completionTokens !== undefined
              ? { completionTokens: ev.completionTokens }
              : {}),
            ...(ev.totalTokens !== undefined ? { totalTokens: ev.totalTokens } : {}),
          };
        } else if (ev.type === "error") {
          streamError = ev.message;
        }
      }

      if (streamError && !content && toolCalls.length === 0) {
        throw new Error(streamError);
      }

      return {
        content,
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
        ...(usage && Object.keys(usage).length > 0 ? { usage } : {}),
      };
    }

    const res = await chatCompletionOnce(client, {
      messages,
      timeoutMs,
      meta,
      ...(hasExtraBody ? { extraBody } : {}),
      ...(request.responseFormat
        ? { responseFormat: toChatResponseFormat(request.responseFormat) }
        : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });

    return { content: res.content };
  } catch (err) {
    throw new Error(sanitizePluginLlmError(err));
  }
}

export function createHostPluginLlmCompleter(deps: {
  resolveClientForPlugin: (
    pluginDir: string,
    llmProviderId: string | null,
  ) => Promise<OpenAiCompatibleClientConfig>;
}): (params: {
  pluginDir: string;
  llmProviderId: string | null;
  request: PluginLlmCompleteRequest;
}) => Promise<PluginLlmCompleteResponse> {
  return async ({ pluginDir, llmProviderId, request }) => {
    let client: OpenAiCompatibleClientConfig;
    try {
      client = await deps.resolveClientForPlugin(pluginDir, llmProviderId);
    } catch (err) {
      throw new Error(sanitizePluginLlmError(err));
    }
    return executePluginLlmComplete({ client, pluginDir, request });
  };
}
