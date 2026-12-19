import type { JsonObject, JsonValue } from "../../../shared/jsonTypes.js";
import { parseToolArgumentsRaw } from "../../../shared/validateToolArguments.js";
import { isReasoningEffort } from "../../reasoningEffort.js";
import type { ReasoningLevelId } from "../../reasoningCapability.js";
import type { StreamUsageEvent } from "../../streamEvents.js";
import type {
  ChatResponseFormat,
  OpenAiChatMessage,
  OpenAiCompatibleClientConfig,
  OpenAiContentPart,
  OpenAiToolDefinition,
} from "../../types.js";

export const ANTHROPIC_DEFAULT_WEB_SEARCH_TYPE = "web_search_20250305";
export const ANTHROPIC_DEFAULT_WEB_FETCH_TYPE = "web_fetch_20250910";
export const ANTHROPIC_DEFAULT_CODE_EXECUTION_TYPE = "code_execution_20250825";

const DEFAULT_MAX_TOKENS = 16_384;
const LEGACY_CLAUDE_MAX_TOKENS = 8_192;
const MAX_TOKENS_CAP = 64_000;
const MAX_CACHE_BREAKPOINTS = 4;

const WEB_SEARCH_ALIASES = new Set([
  "web_search",
  "web_search_preview",
  "google_search",
]);
const WEB_FETCH_ALIASES = new Set(["url_context", "web_fetch"]);
const CODE_EXECUTION_ALIASES = new Set(["code_interpreter", "code_execution"]);

const VERSIONED_WEB_SEARCH_RE = /^web_search_\d{8}$/;
const VERSIONED_WEB_FETCH_RE = /^web_fetch_\d{8}$/;
const VERSIONED_CODE_EXECUTION_RE = /^code_execution_\d{8}$/;
const ANY_VERSIONED_SERVER_TOOL_RE = /^[a-z][a-z0-9_]*_\d{8}$/;

const OPENAI_WEB_SEARCH_ONLY_KEYS = new Set([
  "search_context_size",
  "filters",
  "external_web_access",
]);
const OPENAI_CODE_EXEC_ONLY_KEYS = new Set(["container"]);

export type BuildAnthropicBodyOptions = {
  messages: OpenAiChatMessage[];
  tools?: OpenAiToolDefinition[];
  nativeTools?: JsonObject[];
  extraBody?: JsonObject;
  responseFormat?: ChatResponseFormat;
  stream?: boolean;
};

export type AnthropicUsageAccumulator = {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
};

function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function cloneJsonObject(value: JsonObject): JsonObject {
  return JSON.parse(JSON.stringify(value)) as JsonObject;
}

function isWebSearchType(type: string): boolean {
  return WEB_SEARCH_ALIASES.has(type) || VERSIONED_WEB_SEARCH_RE.test(type);
}

function isWebFetchType(type: string): boolean {
  return WEB_FETCH_ALIASES.has(type) || VERSIONED_WEB_FETCH_RE.test(type);
}

function isCodeExecutionType(type: string): boolean {
  return (
    CODE_EXECUTION_ALIASES.has(type) || VERSIONED_CODE_EXECUTION_RE.test(type)
  );
}

export function filterAnthropicHostedTools(
  tools: readonly JsonObject[] | undefined,
): JsonObject[] {
  if (!Array.isArray(tools) || tools.length === 0) return [];
  const out: JsonObject[] = [];
  for (const tool of tools) {
    if (!isPlainObject(tool)) continue;
    const type = typeof tool.type === "string" ? tool.type.trim() : "";
    if (!type) continue;
    if (
      isWebSearchType(type) ||
      isWebFetchType(type) ||
      isCodeExecutionType(type) ||
      (ANY_VERSIONED_SERVER_TOOL_RE.test(type) &&
        typeof tool.name === "string" &&
        tool.name.trim().length > 0)
    ) {
      out.push(cloneJsonObject(tool));
    }
  }
  return out;
}

function copyToolExtras(
  tool: JsonObject,
  omitKeys: ReadonlySet<string>,
): JsonObject {
  const out: JsonObject = {};
  for (const [key, value] of Object.entries(tool)) {
    if (key === "type" || key === "name" || omitKeys.has(key)) continue;
    out[key] = JSON.parse(JSON.stringify(value)) as JsonValue;
  }
  return out;
}

export function anthropicHostedToolsToWire(
  tools: readonly JsonObject[] | undefined,
): JsonObject[] {
  if (!Array.isArray(tools) || tools.length === 0) return [];
  const out: JsonObject[] = [];
  const seen = new Set<string>();
  for (const tool of tools) {
    if (!isPlainObject(tool)) continue;
    const type = typeof tool.type === "string" ? tool.type.trim() : "";
    if (!type) continue;
    if (isWebSearchType(type)) {
      if (seen.has("web_search")) continue;
      seen.add("web_search");
      const wireType = VERSIONED_WEB_SEARCH_RE.test(type)
        ? type
        : ANTHROPIC_DEFAULT_WEB_SEARCH_TYPE;
      const omit =
        type === "web_search" || type === "web_search_preview"
          ? OPENAI_WEB_SEARCH_ONLY_KEYS
          : new Set<string>();
      out.push({
        ...copyToolExtras(tool, omit),
        type: wireType,
        name: "web_search",
      });
      continue;
    }
    if (isWebFetchType(type)) {
      if (seen.has("web_fetch")) continue;
      seen.add("web_fetch");
      const wireType = VERSIONED_WEB_FETCH_RE.test(type)
        ? type
        : ANTHROPIC_DEFAULT_WEB_FETCH_TYPE;
      out.push({
        ...copyToolExtras(tool, new Set()),
        type: wireType,
        name: "web_fetch",
      });
      continue;
    }
    if (isCodeExecutionType(type)) {
      if (seen.has("code_execution")) continue;
      seen.add("code_execution");
      const wireType = VERSIONED_CODE_EXECUTION_RE.test(type)
        ? type
        : ANTHROPIC_DEFAULT_CODE_EXECUTION_TYPE;
      const omit =
        type === "code_interpreter"
          ? OPENAI_CODE_EXEC_ONLY_KEYS
          : new Set<string>();
      out.push({
        ...copyToolExtras(tool, omit),
        type: wireType,
        name: "code_execution",
      });
      continue;
    }
    if (
      ANY_VERSIONED_SERVER_TOOL_RE.test(type) &&
      typeof tool.name === "string" &&
      tool.name.trim().length > 0
    ) {
      const key = `custom:${tool.name.trim()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(cloneJsonObject(tool));
    }
  }
  return out;
}

export function hostedToolNameForAnthropicWireEntry(
  entry: JsonObject,
): string | null {
  const type = typeof entry.type === "string" ? entry.type.trim() : "";
  if (!type || type === "custom") return null;
  if (isWebSearchType(type)) return "web_search_call";
  if (isWebFetchType(type)) return "url_context_call";
  if (isCodeExecutionType(type)) return "code_interpreter_call";
  if (ANY_VERSIONED_SERVER_TOOL_RE.test(type)) {
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    return name ? `${name}_call` : `${type}_call`;
  }
  return null;
}

function normalizeImageMediaType(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (lower === "image/jpg") return "image/jpeg";
  return lower || "image/png";
}

function imagePartToAnthropic(url: string): JsonObject {
  const trimmed = url.trim();
  const dataMatch = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(trimmed);
  if (dataMatch) {
    return {
      type: "image",
      source: {
        type: "base64",
        media_type: normalizeImageMediaType(dataMatch[1]!),
        data: dataMatch[2]!.replace(/\s+/g, ""),
      },
    };
  }
  return {
    type: "image",
    source: {
      type: "url",
      url: trimmed,
    },
  };
}

function contentPartsToAnthropic(
  content: string | OpenAiContentPart[] | null,
): JsonObject[] {
  if (typeof content === "string") {
    return content.length > 0 ? [{ type: "text", text: content }] : [];
  }
  if (!Array.isArray(content)) return [];
  const blocks: JsonObject[] = [];
  for (const part of content) {
    if (part.type === "text") {
      if (part.text.length > 0) blocks.push({ type: "text", text: part.text });
    } else if (part.type === "image_url" && part.image_url?.url?.trim()) {
      blocks.push(imagePartToAnthropic(part.image_url.url));
    }
  }
  return blocks;
}

function systemTextFromContent(
  content: string | OpenAiContentPart[] | null,
): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (part): part is Extract<OpenAiContentPart, { type: "text" }> =>
        part.type === "text",
    )
    .map((part) => part.text)
    .filter((text) => text.length > 0)
    .join("\n");
}

function toolResultContentToAnthropic(
  content: string | OpenAiContentPart[] | null,
): string | JsonObject[] {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const hasImage = content.some(
    (part) => part.type === "image_url" && Boolean(part.image_url?.url?.trim()),
  );
  if (!hasImage) {
    return content
      .filter(
        (part): part is Extract<OpenAiContentPart, { type: "text" }> =>
          part.type === "text",
      )
      .map((part) => part.text)
      .filter((text) => text.length > 0)
      .join("\n");
  }
  const blocks: JsonObject[] = [];
  for (const part of content) {
    if (part.type === "text") {
      if (part.text.length > 0) blocks.push({ type: "text", text: part.text });
    } else if (part.type === "image_url" && part.image_url?.url?.trim()) {
      blocks.push(imagePartToAnthropic(part.image_url.url));
    }
  }
  return blocks;
}

function sanitizeThinkingBlocks(
  blocks: readonly JsonObject[] | undefined,
): JsonObject[] {
  if (!Array.isArray(blocks) || blocks.length === 0) return [];
  const out: JsonObject[] = [];
  for (const block of blocks) {
    if (!isPlainObject(block)) continue;
    if (
      block.type === "thinking" &&
      typeof block.thinking === "string" &&
      typeof block.signature === "string" &&
      block.signature.length > 0
    ) {
      out.push({
        type: "thinking",
        thinking: block.thinking,
        signature: block.signature,
      });
    } else if (
      block.type === "redacted_thinking" &&
      typeof block.data === "string" &&
      block.data.length > 0
    ) {
      out.push({
        type: "redacted_thinking",
        data: block.data,
      });
    }
  }
  return out;
}

function requestedReasoningLevel(
  config: OpenAiCompatibleClientConfig,
  extra: JsonObject,
): ReasoningLevelId | undefined {
  if (config.disableReasoning === true) return "off";
  if (
    extra.enableReasoning === false ||
    extra.enable_thinking === false ||
    (isPlainObject(extra.thinking) && extra.thinking.type === "disabled")
  ) {
    return "off";
  }
  if (typeof extra.reasoning_effort === "string") {
    const raw = extra.reasoning_effort.trim().toLowerCase();
    if (raw === "none" || raw === "no_think" || raw === "off") return "off";
    if (isReasoningEffort(raw)) return raw;
  }
  if (isPlainObject(extra.reasoning)) {
    if (extra.reasoning.enabled === false) return "off";
    if (typeof extra.reasoning.effort === "string") {
      const raw = extra.reasoning.effort.trim().toLowerCase();
      if (raw === "none" || raw === "off") return "off";
      if (isReasoningEffort(raw)) return raw;
    }
  }
  return config.reasoningEffort;
}

function isLegacyClaudeModel(modelId: string): boolean {
  const model = modelId.trim().toLowerCase();
  return /claude-3(?:[.-]5|-(?:opus|sonnet|haiku))(?:[.-]|$)/.test(model);
}

function supportsAdaptiveThinking(modelId: string): boolean {
  const model = modelId.trim().toLowerCase();
  return /(?:opus|sonnet|haiku)-4[.-](?:6|7|8|9)|claude-4[.-](?:6|7|8|9)|claude-(?:5|6)(?:[.-]|$)/.test(
    model,
  );
}

export type AnthropicThinkingWireConfig = {
  thinking: JsonObject;
  effort?: "low" | "medium" | "high" | "max";
};

export function anthropicThinkingConfigFor(
  modelId: string,
  level: ReasoningLevelId | undefined,
): AnthropicThinkingWireConfig | undefined {
  if (!level || level === "off") return undefined;
  if (isLegacyClaudeModel(modelId)) return undefined;

  if (supportsAdaptiveThinking(modelId)) {
    const effort: "low" | "medium" | "high" | "max" =
      level === "minimal" || level === "low"
        ? "low"
        : level === "medium"
          ? "medium"
          : level === "high"
            ? "high"
            : "max";
    return {
      thinking: { type: "adaptive" },
      effort,
    };
  }

  const budgetTokens =
    level === "minimal"
      ? 1_024
      : level === "low"
        ? 2_048
        : level === "medium"
          ? 8_192
          : level === "high"
            ? 16_384
            : 32_768;
  return {
    thinking: { type: "enabled", budget_tokens: budgetTokens },
  };
}

function isCacheableBlock(block: JsonObject): boolean {
  const type = block.type;
  if (type === "thinking" || type === "redacted_thinking") return false;
  if (type === "text") {
    return typeof block.text === "string" && block.text.length > 0;
  }
  return true;
}

function countExistingCacheBreakpoints(body: JsonObject): number {
  let count = 0;
  if (Array.isArray(body.tools)) {
    for (const tool of body.tools) {
      if (isPlainObject(tool) && tool.cache_control !== undefined) count += 1;
    }
  }
  if (Array.isArray(body.system)) {
    for (const block of body.system) {
      if (isPlainObject(block) && block.cache_control !== undefined) count += 1;
    }
  }
  if (Array.isArray(body.messages)) {
    for (const msg of body.messages) {
      if (!isPlainObject(msg) || !Array.isArray(msg.content)) continue;
      for (const block of msg.content) {
        if (isPlainObject(block) && block.cache_control !== undefined) {
          count += 1;
        }
      }
    }
  }
  return count;
}

export function applyAnthropicPromptCaching(body: JsonObject): void {
  let remaining = MAX_CACHE_BREAKPOINTS - countExistingCacheBreakpoints(body);
  if (remaining <= 0) return;

  if (Array.isArray(body.tools) && body.tools.length > 0 && remaining > 0) {
    const lastTool = body.tools[body.tools.length - 1];
    if (isPlainObject(lastTool) && lastTool.cache_control === undefined) {
      lastTool.cache_control = { type: "ephemeral" };
      remaining -= 1;
    }
  }

  if (Array.isArray(body.system) && body.system.length > 0 && remaining > 0) {
    for (let i = body.system.length - 1; i >= 0; i -= 1) {
      const block = body.system[i];
      if (
        isPlainObject(block) &&
        isCacheableBlock(block) &&
        block.cache_control === undefined
      ) {
        block.cache_control = { type: "ephemeral" };
        remaining -= 1;
        break;
      }
    }
  }

  if (Array.isArray(body.messages) && remaining > 0) {
    const userLimit = Math.min(2, remaining);
    let placed = 0;
    for (let i = body.messages.length - 1; i >= 0 && placed < userLimit; i -= 1) {
      const msg = body.messages[i];
      if (!isPlainObject(msg) || msg.role !== "user" || !Array.isArray(msg.content)) {
        continue;
      }
      for (let j = msg.content.length - 1; j >= 0; j -= 1) {
        const block = msg.content[j];
        if (!isPlainObject(block) || !isCacheableBlock(block)) continue;
        if (block.cache_control === undefined) {
          block.cache_control = { type: "ephemeral" };
          placed += 1;
          remaining -= 1;
        }
        break;
      }
    }
  }
}

export function stripAnthropicCacheControl(body: JsonObject): boolean {
  let removed = false;
  const stripFromList = (list: unknown): void => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (isPlainObject(item) && item.cache_control !== undefined) {
        delete item.cache_control;
        removed = true;
      }
    }
  };
  stripFromList(body.tools);
  stripFromList(body.system);
  if (Array.isArray(body.messages)) {
    for (const msg of body.messages) {
      if (isPlainObject(msg)) stripFromList(msg.content);
    }
  }
  return removed;
}

export function stripAnthropicHistoryThinkingBlocks(body: JsonObject): boolean {
  if (!Array.isArray(body.messages)) return false;
  let removed = false;
  for (const msg of body.messages) {
    if (!isPlainObject(msg) || msg.role !== "assistant" || !Array.isArray(msg.content)) {
      continue;
    }
    const filtered = msg.content.filter((block) => {
      if (
        isPlainObject(block) &&
        (block.type === "thinking" || block.type === "redacted_thinking")
      ) {
        removed = true;
        return false;
      }
      return true;
    });
    if (filtered.length !== msg.content.length) {
      msg.content = filtered.length > 0 ? filtered : [{ type: "text", text: " " }];
    }
  }
  return removed;
}

function mergeUserBlocks(
  existing: JsonObject[],
  incoming: JsonObject[],
): JsonObject[] {
  const existingToolResults = existing.filter((b) => b.type === "tool_result");
  const existingOther = existing.filter((b) => b.type !== "tool_result");
  const incomingToolResults = incoming.filter((b) => b.type === "tool_result");
  const incomingOther = incoming.filter((b) => b.type !== "tool_result");
  return [
    ...existingToolResults,
    ...incomingToolResults,
    ...existingOther,
    ...incomingOther,
  ];
}

export function buildAnthropicBody(
  config: OpenAiCompatibleClientConfig,
  options: BuildAnthropicBodyOptions,
): JsonObject {
  const systemBlocks: JsonObject[] = [];
  const messages: JsonObject[] = [];
  let sawNonSystem = false;
  let toolCallSeq = 0;

  const pushMessage = (role: "user" | "assistant", blocks: JsonObject[]): void => {
    if (blocks.length === 0) return;
    const previous = messages.at(-1);
    if (previous && previous.role === role && Array.isArray(previous.content)) {
      const existing = previous.content as JsonObject[];
      previous.content =
        role === "user"
          ? mergeUserBlocks(existing, blocks)
          : [...existing, ...blocks];
      return;
    }
    messages.push({ role, content: blocks });
  };

  for (const message of options.messages) {
    if (message.role === "system") {
      if (!sawNonSystem) {
        const text = systemTextFromContent(message.content);
        if (text.length > 0) systemBlocks.push({ type: "text", text });
      } else {
        pushMessage("user", contentPartsToAnthropic(message.content));
      }
      continue;
    }

    sawNonSystem = true;

    if (message.role === "user") {
      pushMessage("user", contentPartsToAnthropic(message.content));
      continue;
    }

    if (message.role === "assistant") {
      const blocks: JsonObject[] = [];
      blocks.push(...sanitizeThinkingBlocks(message.thinking_blocks));
      blocks.push(...contentPartsToAnthropic(message.content));
      for (const call of message.tool_calls ?? []) {
        toolCallSeq += 1;
        const parsed = parseToolArgumentsRaw(call.function.arguments);
        const input: JsonObject = parsed.ok ? parsed.value : {};
        blocks.push({
          type: "tool_use",
          id: call.id?.trim() || `toolu_${toolCallSeq}`,
          name: call.function.name,
          input,
        });
      }
      pushMessage("assistant", blocks);
      continue;
    }

    const toolUseId = message.tool_call_id?.trim() || `toolu_${++toolCallSeq}`;
    const resultContent = toolResultContentToAnthropic(message.content);
    pushMessage("user", [
      {
        type: "tool_result",
        tool_use_id: toolUseId,
        content: resultContent,
      },
    ]);
  }

  if (messages.length === 0) {
    messages.push({ role: "user", content: [{ type: "text", text: " " }] });
  } else if (messages[0]!.role !== "user") {
    messages.unshift({ role: "user", content: [{ type: "text", text: " " }] });
  }

  const extra = options.extraBody ?? {};
  const format = options.responseFormat ?? extra.response_format;
  let outputConfig: JsonObject | undefined = isPlainObject(extra.output_config)
    ? cloneJsonObject(extra.output_config)
    : undefined;

  if (isPlainObject(format)) {
    if (format.type === "json_schema") {
      const jsonSchema = isPlainObject(format.json_schema)
        ? format.json_schema
        : undefined;
      const schema =
        jsonSchema && isPlainObject(jsonSchema.schema)
          ? cloneJsonObject(jsonSchema.schema)
          : undefined;
      if (schema) {
        outputConfig = {
          ...(outputConfig ?? {}),
          format: {
            type: "json_schema",
            schema,
          },
        };
      }
    } else if (format.type === "json_object") {
      systemBlocks.push({
        type: "text",
        text: "Respond with a valid JSON object only. Do not include markdown fences or extra text.",
      });
    }
  }

  let thinking: JsonObject | undefined =
    isPlainObject(extra.thinking) && extra.thinking.type !== "disabled"
      ? cloneJsonObject(extra.thinking)
      : undefined;

  if (thinking === undefined) {
    const level = requestedReasoningLevel(config, extra);
    const resolved = anthropicThinkingConfigFor(config.model, level);
    if (resolved) {
      thinking = resolved.thinking;
      if (resolved.effort && outputConfig?.effort === undefined) {
        outputConfig = {
          ...(outputConfig ?? {}),
          effort: resolved.effort,
        };
      }
    }
  }

  const requestedMaxTokens =
    asFiniteNumber(extra.max_tokens) ??
    asFiniteNumber(extra.max_output_tokens) ??
    asFiniteNumber(extra.max_completion_tokens);
  let maxTokens =
    requestedMaxTokens !== undefined && requestedMaxTokens > 0
      ? Math.floor(requestedMaxTokens)
      : isLegacyClaudeModel(config.model)
        ? LEGACY_CLAUDE_MAX_TOKENS
        : DEFAULT_MAX_TOKENS;

  if (
    thinking &&
    thinking.type === "enabled" &&
    typeof thinking.budget_tokens === "number" &&
    maxTokens <= thinking.budget_tokens
  ) {
    maxTokens = Math.min(MAX_TOKENS_CAP, thinking.budget_tokens + 8_192);
  }

  const body: JsonObject = {
    model: config.model,
    max_tokens: maxTokens,
    messages,
  };

  if (options.stream === true) {
    body.stream = true;
  }

  if (systemBlocks.length > 0) {
    body.system = systemBlocks;
  }

  const wireTools: JsonObject[] = [];
  if (options.tools && options.tools.length > 0) {
    for (const tool of options.tools) {
      wireTools.push({
        name: tool.function.name,
        ...(tool.function.description
          ? { description: tool.function.description }
          : {}),
        input_schema: isPlainObject(tool.function.parameters)
          ? cloneJsonObject(tool.function.parameters)
          : { type: "object", properties: {} },
      });
    }
  }
  wireTools.push(...anthropicHostedToolsToWire(options.nativeTools));
  if (wireTools.length > 0) {
    body.tools = wireTools;
  }

  if (thinking) {
    body.thinking = thinking;
  }
  if (outputConfig && Object.keys(outputConfig).length > 0) {
    body.output_config = outputConfig;
  }

  const temperature = asFiniteNumber(extra.temperature);
  if (temperature !== undefined && (!thinking || temperature === 1)) {
    body.temperature = temperature;
  }

  const topP = asFiniteNumber(extra.top_p);
  if (topP !== undefined && !thinking) {
    body.top_p = topP;
  }

  const topK = asFiniteNumber(extra.top_k);
  if (topK !== undefined && !thinking) {
    body.top_k = Math.floor(topK);
  }

  if (extra.stop !== undefined) {
    if (typeof extra.stop === "string" && extra.stop.length > 0) {
      body.stop_sequences = [extra.stop];
    } else if (Array.isArray(extra.stop)) {
      const stops = extra.stop.filter(
        (item): item is string => typeof item === "string" && item.length > 0,
      );
      if (stops.length > 0) body.stop_sequences = stops;
    }
  } else if (Array.isArray(extra.stop_sequences)) {
    const stops = extra.stop_sequences.filter(
      (item): item is string => typeof item === "string" && item.length > 0,
    );
    if (stops.length > 0) body.stop_sequences = stops;
  }

  if (isPlainObject(extra.tool_choice)) {
    body.tool_choice = cloneJsonObject(extra.tool_choice);
  }
  if (isPlainObject(extra.metadata)) {
    body.metadata = cloneJsonObject(extra.metadata);
  }
  if (typeof extra.service_tier === "string" && extra.service_tier.trim()) {
    body.service_tier = extra.service_tier.trim();
  }

  if (extra.disablePromptCaching !== true) {
    applyAnthropicPromptCaching(body);
  }

  return body;
}

export function mergeAnthropicUsage(
  acc: AnthropicUsageAccumulator,
  raw: unknown,
): void {
  if (!isPlainObject(raw)) return;
  const inputTokens = asFiniteNumber(raw.input_tokens);
  const outputTokens = asFiniteNumber(raw.output_tokens);
  const cacheReadTokens = asFiniteNumber(raw.cache_read_input_tokens);
  const cacheCreationTokens = asFiniteNumber(raw.cache_creation_input_tokens);
  if (inputTokens !== undefined) acc.inputTokens = inputTokens;
  if (outputTokens !== undefined) acc.outputTokens = outputTokens;
  if (cacheReadTokens !== undefined) acc.cacheReadTokens = cacheReadTokens;
  if (cacheCreationTokens !== undefined) {
    acc.cacheCreationTokens = cacheCreationTokens;
  }
}

export function parseAnthropicUsage(
  acc: AnthropicUsageAccumulator,
): StreamUsageEvent | null {
  const hasPrompt =
    acc.inputTokens !== undefined ||
    acc.cacheReadTokens !== undefined ||
    acc.cacheCreationTokens !== undefined;
  const promptTokens = hasPrompt
    ? (acc.inputTokens ?? 0) +
      (acc.cacheReadTokens ?? 0) +
      (acc.cacheCreationTokens ?? 0)
    : undefined;
  const completionTokens = acc.outputTokens;
  const totalTokens =
    promptTokens !== undefined || completionTokens !== undefined
      ? (promptTokens ?? 0) + (completionTokens ?? 0)
      : undefined;

  if (
    promptTokens === undefined &&
    completionTokens === undefined &&
    totalTokens === undefined &&
    acc.cacheReadTokens === undefined &&
    acc.cacheCreationTokens === undefined
  ) {
    return null;
  }

  const event: StreamUsageEvent = { type: "usage" };
  if (promptTokens !== undefined) event.promptTokens = promptTokens;
  if (completionTokens !== undefined) event.completionTokens = completionTokens;
  if (totalTokens !== undefined) event.totalTokens = totalTokens;
  if (acc.cacheReadTokens !== undefined) {
    event.cachedTokens = acc.cacheReadTokens;
  }
  if (acc.cacheCreationTokens !== undefined) {
    event.cacheWriteTokens = acc.cacheCreationTokens;
  }
  return event;
}

const INCOMPLETE_STOP_REASONS = new Set([
  "max_tokens",
  "refusal",
  "model_context_window_exceeded",
]);

export function anthropicIncompleteReason(stopReason: unknown): string | undefined {
  if (typeof stopReason !== "string" || !stopReason) return undefined;
  if (INCOMPLETE_STOP_REASONS.has(stopReason)) {
    return `Model response is incomplete (stop_reason: ${stopReason})`;
  }
  return undefined;
}

export function anthropicErrorMessage(status: number, raw: string): string {
  let message = `HTTP ${status}`;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      isPlainObject(parsed) &&
      isPlainObject(parsed.error) &&
      typeof parsed.error.message === "string" &&
      parsed.error.message.trim()
    ) {
      message = parsed.error.message.trim();
    } else if (
      isPlainObject(parsed) &&
      typeof parsed.message === "string" &&
      parsed.message.trim()
    ) {
      message = parsed.message.trim();
    } else if (raw.trim()) {
      message = raw.trim().slice(0, 500);
    }
  } catch {
    if (raw.trim()) message = raw.trim().slice(0, 500);
  }
  return message;
}

export function isAnthropicThinkingSignatureRejected(
  httpStatus: number,
  message: string,
): boolean {
  if (httpStatus !== 400 && httpStatus !== 422) return false;
  return (
    /invalid.*signature.*thinking|signature.*invalid|thinking.*signature/i.test(
      message,
    ) ||
    /(?:thinking|redacted_thinking)[\s\S]{0,120}(?:modified|must be included|cannot be modified|expected.*thinking|invalid.*block)/i.test(
      message,
    )
  );
}

export function isAnthropicThinkingConfigRejected(
  httpStatus: number,
  message: string,
): boolean {
  if (httpStatus !== 400 && httpStatus !== 422) return false;
  if (isAnthropicThinkingSignatureRejected(httpStatus, message)) return false;
  return /thinking|budget_tokens|adaptive|effort|extended.?thinking/i.test(
    message,
  );
}

export function isAnthropicOutputFormatRejected(
  httpStatus: number,
  message: string,
): boolean {
  if (httpStatus !== 400 && httpStatus !== 422) return false;
  return /output_config|json_schema|structured.?output|response_?format|extra inputs are not permitted[\s\S]{0,60}output_config/i.test(
    message,
  );
}

export function isAnthropicCacheControlRejected(
  httpStatus: number,
  message: string,
): boolean {
  if (httpStatus !== 400 && httpStatus !== 422) return false;
  return /cache_control|prompt.?cach/i.test(message);
}

export function isAnthropicHostedToolsRejected(
  httpStatus: number,
  message: string,
): boolean {
  if (httpStatus !== 400 && httpStatus !== 422) return false;
  return (
    /(?:web_search|web_fetch|code_execution|server_tool)[\s\S]{0,120}(?:unsupported|not supported|invalid|unknown|disabled|not allowed|not available|unrecognized|not permitted|beta)/i.test(
      message,
    ) ||
    /(?:unsupported|invalid|unknown|unrecognized)[\s\S]{0,80}(?:web_search|web_fetch|code_execution|tool type)/i.test(
      message,
    )
  );
}
