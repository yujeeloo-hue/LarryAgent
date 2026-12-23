import type { JsonObject, JsonValue } from "../../../shared/jsonTypes.js";
import { parseToolArgumentsRaw } from "../../../shared/validateToolArguments.js";
import { normalizeGeminiModelId } from "../../apiProtocol.js";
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

export const GEMINI_SKIP_THOUGHT_SIGNATURE = "skip_thought_signature_validator";

export type BuildGeminiBodyOptions = {
  messages: OpenAiChatMessage[];
  tools?: OpenAiToolDefinition[];
  nativeTools?: JsonObject[];
  extraBody?: JsonObject;
  responseFormat?: ChatResponseFormat;
};

const GEMINI_WEB_SEARCH_TYPES = new Set([
  "web_search",
  "web_search_preview",
  "google_search",
]);
const GEMINI_URL_CONTEXT_TYPES = new Set(["url_context"]);
const GEMINI_CODE_EXECUTION_TYPES = new Set([
  "code_interpreter",
  "code_execution",
]);
const OPENAI_WEB_SEARCH_ONLY_KEYS = new Set([
  "search_context_size",
  "user_location",
  "filters",
  "external_web_access",
]);

function cloneJsonObject(value: JsonObject): JsonObject {
  return JSON.parse(JSON.stringify(value)) as JsonObject;
}

function geminiToolConfigOf(
  tool: JsonObject,
  nestedKeys: readonly string[],
  omitKeys: ReadonlySet<string>,
): JsonObject {
  for (const key of nestedKeys) {
    const nested = tool[key];
    if (isPlainObject(nested)) return cloneJsonObject(nested);
  }
  const out: JsonObject = {};
  for (const [key, value] of Object.entries(tool)) {
    if (key === "type" || nestedKeys.includes(key) || omitKeys.has(key)) continue;
    out[key] = JSON.parse(JSON.stringify(value)) as JsonValue;
  }
  return out;
}

export function filterGeminiHostedTools(
  tools: readonly JsonObject[] | undefined,
): JsonObject[] {
  if (!Array.isArray(tools) || tools.length === 0) return [];
  const out: JsonObject[] = [];
  for (const tool of tools) {
    if (!isPlainObject(tool)) continue;
    const type = typeof tool.type === "string" ? tool.type.trim() : "";
    if (
      GEMINI_WEB_SEARCH_TYPES.has(type) ||
      GEMINI_URL_CONTEXT_TYPES.has(type) ||
      GEMINI_CODE_EXECUTION_TYPES.has(type)
    ) {
      out.push(cloneJsonObject(tool));
    }
  }
  return out;
}

export function geminiHostedToolsToWire(
  tools: readonly JsonObject[] | undefined,
): JsonObject[] {
  if (!Array.isArray(tools) || tools.length === 0) return [];
  const out: JsonObject[] = [];
  const seen = new Set<"googleSearch" | "urlContext" | "codeExecution">();
  for (const tool of tools) {
    if (!isPlainObject(tool)) continue;
    const type = typeof tool.type === "string" ? tool.type.trim() : "";
    if (
      GEMINI_WEB_SEARCH_TYPES.has(type) ||
      (!type && (isPlainObject(tool.googleSearch) || isPlainObject(tool.google_search)))
    ) {
      if (seen.has("googleSearch")) continue;
      seen.add("googleSearch");
      const omit =
        type === "web_search" || type === "web_search_preview"
          ? OPENAI_WEB_SEARCH_ONLY_KEYS
          : new Set<string>();
      out.push({
        googleSearch: geminiToolConfigOf(tool, ["googleSearch", "google_search"], omit),
      });
      continue;
    }
    if (
      GEMINI_URL_CONTEXT_TYPES.has(type) ||
      (!type && (isPlainObject(tool.urlContext) || isPlainObject(tool.url_context)))
    ) {
      if (seen.has("urlContext")) continue;
      seen.add("urlContext");
      out.push({
        urlContext: geminiToolConfigOf(tool, ["urlContext", "url_context"], new Set()),
      });
      continue;
    }
    if (
      GEMINI_CODE_EXECUTION_TYPES.has(type) ||
      (!type && (isPlainObject(tool.codeExecution) || isPlainObject(tool.code_execution)))
    ) {
      if (seen.has("codeExecution")) continue;
      seen.add("codeExecution");
      out.push({ codeExecution: {} });
    }
  }
  return out;
}

export function hostedToolNameForGeminiWireEntry(entry: JsonObject): string | null {
  if ("googleSearch" in entry || "google_search" in entry) return "web_search_call";
  if ("urlContext" in entry || "url_context" in entry) return "url_context_call";
  if ("codeExecution" in entry || "code_execution" in entry) return "code_interpreter_call";
  return null;
}

function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function inferImageMimeType(url: string): string | undefined {
  const clean = url.split(/[?#]/, 1)[0]?.toLowerCase() ?? "";
  if (clean.endsWith(".png")) return "image/png";
  if (clean.endsWith(".jpg") || clean.endsWith(".jpeg")) return "image/jpeg";
  if (clean.endsWith(".webp")) return "image/webp";
  if (clean.endsWith(".gif")) return "image/gif";
  if (clean.endsWith(".pdf")) return "application/pdf";
  return undefined;
}

function imagePartToGemini(url: string): JsonObject {
  const trimmed = url.trim();
  const dataMatch = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(trimmed);
  if (dataMatch) {
    return {
      inlineData: {
        mimeType: dataMatch[1]!.trim(),
        data: dataMatch[2]!.replace(/\s+/g, ""),
      },
    };
  }
  const mimeType = inferImageMimeType(trimmed);
  return {
    fileData: {
      fileUri: trimmed,
      ...(mimeType ? { mimeType } : {}),
    },
  };
}

function contentPartsToGemini(
  content: string | OpenAiContentPart[] | null,
): JsonObject[] {
  if (typeof content === "string") {
    return content.length > 0 ? [{ text: content }] : [];
  }
  if (!Array.isArray(content)) return [];
  const parts: JsonObject[] = [];
  for (const part of content) {
    if (part.type === "text") {
      if (part.text.length > 0) parts.push({ text: part.text });
    } else if (part.type === "image_url" && part.image_url?.url?.trim()) {
      parts.push(imagePartToGemini(part.image_url.url));
    }
  }
  return parts;
}

function systemTextFromContent(
  content: string | OpenAiContentPart[] | null,
): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part): part is Extract<OpenAiContentPart, { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .filter((text) => text.length > 0)
    .join("\n");
}

function extractToolResultPayload(
  content: string | OpenAiContentPart[] | null,
): { output: string; extraParts: JsonObject[] } {
  if (typeof content === "string") {
    return { output: content, extraParts: [] };
  }
  if (!Array.isArray(content)) {
    return { output: "", extraParts: [] };
  }
  const texts: string[] = [];
  const extraParts: JsonObject[] = [];
  for (const part of content) {
    if (part.type === "text") {
      if (part.text.length > 0) texts.push(part.text);
    } else if (part.type === "image_url" && part.image_url?.url?.trim()) {
      extraParts.push(imagePartToGemini(part.image_url.url));
    }
  }
  return { output: texts.join("\n"), extraParts };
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

export function geminiThinkingConfigFor(
  modelId: string,
  level: ReasoningLevelId | undefined,
): JsonObject | undefined {
  if (!level) return undefined;
  const model = normalizeGeminiModelId(modelId).toLowerCase();
  if (/^(?:gemini-1\.|gemini-2\.0|gemma-)/.test(model) && !model.includes("thinking")) {
    return undefined;
  }

  const isPro = /gemini-(?:[a-z0-9._-]+-)?pro(?:-|$)/.test(model);
  const isGemini30Pro = /^gemini-3(?:\.0)?-pro(?:-|$)/.test(model);
  const isFlashLite = /flash-lite/.test(model);
  const supportsXhigh = /gemini-4(?:\.[0-9]+)?-(?:neon|hydrogen)(?:-|$)/.test(model);
  const isGemini4 = /^gemini-4(?:[.-]|$)/.test(model);
  const isMinimalFlash =
    isFlashLite || /^gemini-3(?:\.[056])?-flash(?:-|$)/.test(model);
  const isLowFloor =
    isPro ||
    (isGemini4 && !isFlashLite) ||
    /^gemini-3\.[78]-flash(?:-|$)/.test(model);

  if (/^gemini-2\.5/.test(model)) {
    if (level === "off") {
      return isPro
        ? { thinkingBudget: 128 }
        : { thinkingBudget: 0 };
    }
    if (level === "minimal") {
      return { thinkingBudget: isPro ? 1024 : 512, includeThoughts: true };
    }
    if (level === "low") return { thinkingBudget: 1024, includeThoughts: true };
    if (level === "medium") return { thinkingBudget: 8192, includeThoughts: true };
    return { thinkingBudget: 24576, includeThoughts: true };
  }

  if (supportsXhigh && (level === "xhigh" || level === "max")) {
    return { thinkingLevel: "XHIGH", includeThoughts: true };
  }

  if (isGemini30Pro) {
    if (level === "off") return { thinkingLevel: "LOW" };
    if (level === "minimal" || level === "low") {
      return { thinkingLevel: "LOW", includeThoughts: true };
    }
    return { thinkingLevel: "HIGH", includeThoughts: true };
  }

  if (isLowFloor) {
    if (level === "off") return { thinkingLevel: "LOW" };
    if (level === "minimal" || level === "low") {
      return { thinkingLevel: "LOW", includeThoughts: true };
    }
    if (level === "medium") return { thinkingLevel: "MEDIUM", includeThoughts: true };
    return { thinkingLevel: "HIGH", includeThoughts: true };
  }

  if (isMinimalFlash) {
    if (level === "off" || level === "minimal") {
      return { thinkingLevel: "MINIMAL" };
    }
    if (level === "low") return { thinkingLevel: "LOW", includeThoughts: true };
    if (level === "medium") return { thinkingLevel: "MEDIUM", includeThoughts: true };
    return { thinkingLevel: "HIGH", includeThoughts: true };
  }

  if (level === "off") return { thinkingBudget: 0 };
  if (level === "minimal" || level === "low") {
    return { thinkingLevel: "LOW", includeThoughts: true };
  }
  if (level === "medium") return { thinkingLevel: "MEDIUM", includeThoughts: true };
  return { thinkingLevel: "HIGH", includeThoughts: true };
}

function applyResponseFormat(
  generationConfig: JsonObject,
  format: unknown,
): void {
  if (!isPlainObject(format)) return;
  if (format.type === "json_object") {
    generationConfig.responseMimeType = "application/json";
    return;
  }
  if (format.type === "json_schema") {
    generationConfig.responseMimeType = "application/json";
    const jsonSchema = isPlainObject(format.json_schema) ? format.json_schema : undefined;
    const schema = jsonSchema && isPlainObject(jsonSchema.schema) ? jsonSchema.schema : undefined;
    if (schema) {
      generationConfig.responseJsonSchema = schema;
    }
  }
}

export function buildGeminiBody(
  config: OpenAiCompatibleClientConfig,
  options: BuildGeminiBodyOptions,
): JsonObject {
  const systemParts: JsonObject[] = [];
  const contents: JsonObject[] = [];
  const toolNameByCallId = new Map<string, string>();
  let sawNonSystem = false;

  const pushContent = (role: "user" | "model", parts: JsonObject[]): void => {
    if (parts.length === 0) return;
    const previous = contents.at(-1);
    if (previous && previous.role === role && Array.isArray(previous.parts)) {
      previous.parts = [...previous.parts, ...parts];
      return;
    }
    contents.push({ role, parts });
  };

  for (const message of options.messages) {
    if (message.role === "system") {
      if (!sawNonSystem) {
        const text = systemTextFromContent(message.content);
        if (text.length > 0) systemParts.push({ text });
      } else {
        pushContent("user", contentPartsToGemini(message.content));
      }
      continue;
    }

    sawNonSystem = true;

    if (message.role === "user") {
      pushContent("user", contentPartsToGemini(message.content));
      continue;
    }

    if (message.role === "assistant") {
      const parts = contentPartsToGemini(message.content);
      const calls = message.tool_calls ?? [];
      if (calls.length > 0) {
        const hasAnySignature = calls.some(
          (call) =>
            typeof call.thoughtSignature === "string" &&
            call.thoughtSignature.length > 0,
        );
        for (let i = 0; i < calls.length; i += 1) {
          const call = calls[i]!;
          if (call.id) toolNameByCallId.set(call.id, call.function.name);
          const parsed = parseToolArgumentsRaw(call.function.arguments);
          const args: JsonObject = parsed.ok ? parsed.value : {};
          const functionCall: JsonObject = {
            ...(call.id ? { id: call.id } : {}),
            name: call.function.name,
            args,
          };
          const thoughtSignature =
            typeof call.thoughtSignature === "string" &&
            call.thoughtSignature.length > 0
              ? call.thoughtSignature
              : !hasAnySignature && i === 0
                ? GEMINI_SKIP_THOUGHT_SIGNATURE
                : undefined;
          parts.push({
            functionCall,
            ...(thoughtSignature ? { thoughtSignature } : {}),
          });
        }
      }
      pushContent("model", parts);
      continue;
    }

    const toolName =
      message.name?.trim() ||
      (message.tool_call_id ? toolNameByCallId.get(message.tool_call_id) : undefined) ||
      "tool";
    const { output, extraParts } = extractToolResultPayload(message.content);
    const functionResponse: JsonObject = {
      ...(message.tool_call_id ? { id: message.tool_call_id } : {}),
      name: toolName,
      response: { output },
    };
    pushContent("user", [{ functionResponse }, ...extraParts]);
  }

  if (contents.length === 0) {
    contents.push({ role: "user", parts: [{ text: " " }] });
  }

  const extra = options.extraBody ?? {};
  const generationConfig: JsonObject = isPlainObject(extra.generationConfig)
    ? { ...extra.generationConfig }
    : {};

  const maxOutputTokens =
    asFiniteNumber(extra.max_output_tokens) ??
    asFiniteNumber(extra.max_completion_tokens) ??
    asFiniteNumber(extra.max_tokens);
  if (
    maxOutputTokens !== undefined &&
    maxOutputTokens > 0 &&
    generationConfig.maxOutputTokens === undefined
  ) {
    generationConfig.maxOutputTokens = Math.floor(maxOutputTokens);
  }

  const temperature = asFiniteNumber(extra.temperature);
  if (temperature !== undefined && generationConfig.temperature === undefined) {
    generationConfig.temperature = temperature;
  }

  const topP = asFiniteNumber(extra.top_p);
  if (topP !== undefined && generationConfig.topP === undefined) {
    generationConfig.topP = topP;
  }

  const topK = asFiniteNumber(extra.top_k);
  if (topK !== undefined && generationConfig.topK === undefined) {
    generationConfig.topK = Math.floor(topK);
  }

  if (generationConfig.stopSequences === undefined && extra.stop !== undefined) {
    if (typeof extra.stop === "string" && extra.stop.length > 0) {
      generationConfig.stopSequences = [extra.stop];
    } else if (Array.isArray(extra.stop)) {
      const stops = extra.stop.filter(
        (item): item is string => typeof item === "string" && item.length > 0,
      );
      if (stops.length > 0) generationConfig.stopSequences = stops;
    }
  }

  if (
    generationConfig.responseMimeType === undefined &&
    generationConfig.responseJsonSchema === undefined
  ) {
    applyResponseFormat(
      generationConfig,
      options.responseFormat ?? extra.response_format,
    );
  }

  if (generationConfig.thinkingConfig === undefined) {
    const level = requestedReasoningLevel(config, extra);
    const thinkingConfig = geminiThinkingConfigFor(config.model, level);
    if (thinkingConfig) {
      generationConfig.thinkingConfig = thinkingConfig;
    }
  }

  const body: JsonObject = { contents };
  if (systemParts.length > 0) {
    body.systemInstruction = { parts: systemParts };
  }
  const toolEntries: JsonObject[] = [];
  const hasFunctionDeclarations = Boolean(options.tools && options.tools.length > 0);
  if (hasFunctionDeclarations) {
    const functionDeclarations: JsonObject[] = options.tools!.map((tool) => ({
      name: tool.function.name,
      ...(tool.function.description ? { description: tool.function.description } : {}),
      ...(tool.function.parameters ? { parametersJsonSchema: tool.function.parameters } : {}),
    }));
    toolEntries.push({ functionDeclarations });
  }
  const hostedToolEntries = geminiHostedToolsToWire(options.nativeTools);
  toolEntries.push(...hostedToolEntries);
  if (toolEntries.length > 0) {
    body.tools = toolEntries;
  }
  if (Object.keys(generationConfig).length > 0) {
    body.generationConfig = generationConfig;
  }
  for (const key of ["safetySettings", "toolConfig", "cachedContent"] as const) {
    const value = extra[key];
    if (value !== undefined) body[key] = value as JsonValue;
  }
  if (hasFunctionDeclarations && hostedToolEntries.length > 0) {
    const existingToolConfig = isPlainObject(body.toolConfig) ? body.toolConfig : undefined;
    const hasExplicitFlag =
      existingToolConfig !== undefined &&
      ("includeServerSideToolInvocations" in existingToolConfig ||
        "include_server_side_tool_invocations" in existingToolConfig);
    if (!hasExplicitFlag) {
      body.toolConfig = {
        ...(existingToolConfig ? cloneJsonObject(existingToolConfig) : {}),
        includeServerSideToolInvocations: true,
      };
    }
  }
  return body;
}

export function parseGeminiUsage(usageMetadata: unknown): StreamUsageEvent | null {
  if (!isPlainObject(usageMetadata)) return null;
  const promptTokens = asFiniteNumber(usageMetadata.promptTokenCount);
  const candidatesTokens = asFiniteNumber(usageMetadata.candidatesTokenCount);
  const thoughtsTokens = asFiniteNumber(usageMetadata.thoughtsTokenCount);
  const completionTokens =
    candidatesTokens !== undefined || thoughtsTokens !== undefined
      ? (candidatesTokens ?? 0) + (thoughtsTokens ?? 0)
      : undefined;
  const totalTokens = asFiniteNumber(usageMetadata.totalTokenCount);
  const cachedTokens = asFiniteNumber(usageMetadata.cachedContentTokenCount);

  if (
    promptTokens === undefined &&
    completionTokens === undefined &&
    totalTokens === undefined &&
    cachedTokens === undefined
  ) {
    return null;
  }

  const event: StreamUsageEvent = { type: "usage" };
  if (promptTokens !== undefined) event.promptTokens = promptTokens;
  if (completionTokens !== undefined) event.completionTokens = completionTokens;
  if (totalTokens !== undefined) event.totalTokens = totalTokens;
  if (cachedTokens !== undefined) event.cachedTokens = cachedTokens;
  return event;
}

const INCOMPLETE_FINISH_REASONS = new Set([
  "MAX_TOKENS",
  "SAFETY",
  "RECITATION",
  "PROHIBITED_CONTENT",
  "BLOCKLIST",
  "SPII",
  "MALFORMED_FUNCTION_CALL",
  "UNEXPECTED_TOOL_CALL",
  "IMAGE_SAFETY",
  "IMAGE_PROHIBITED_CONTENT",
  "IMAGE_RECITATION",
  "NO_IMAGE",
]);

export function geminiIncompleteReason(finishReason: unknown): string | undefined {
  if (typeof finishReason !== "string" || !finishReason) return undefined;
  if (INCOMPLETE_FINISH_REASONS.has(finishReason)) {
    return `Model response is incomplete (finish_reason: ${finishReason})`;
  }
  return undefined;
}

export function geminiBlockedPromptMessage(promptFeedback: unknown): string | undefined {
  if (!isPlainObject(promptFeedback)) return undefined;
  const reason = promptFeedback.blockReason;
  if (typeof reason === "string" && reason.trim()) {
    const detail =
      typeof promptFeedback.blockReasonMessage === "string" &&
      promptFeedback.blockReasonMessage.trim()
        ? `: ${promptFeedback.blockReasonMessage.trim()}`
        : "";
    return `Model blocked the prompt (${reason.trim()}${detail})`;
  }
  return undefined;
}

export function geminiErrorMessage(status: number, raw: string): string {
  let message = `HTTP ${status}`;
  try {
    const parsed: unknown = JSON.parse(raw);
    const root = Array.isArray(parsed) ? parsed[0] : parsed;
    if (
      isPlainObject(root) &&
      isPlainObject(root.error) &&
      typeof root.error.message === "string" &&
      root.error.message.trim()
    ) {
      message = root.error.message.trim();
    } else if (raw.trim()) {
      message = raw.trim().slice(0, 500);
    }
  } catch {
    if (raw.trim()) message = raw.trim().slice(0, 500);
  }
  return message;
}

export function isGeminiThinkingConfigRejected(
  httpStatus: number,
  message: string,
): boolean {
  if (httpStatus !== 400 && httpStatus !== 422) return false;
  return /thinking|budget\s+0|thinking_?config|thinking_?level|thinking_?budget/i.test(
    message,
  );
}

export function isGeminiJsonSchemaRejected(
  httpStatus: number,
  message: string,
): boolean {
  if (httpStatus !== 400 && httpStatus !== 422) return false;
  return /response_?json_?schema|response_?schema|json_?schema/i.test(message);
}

export function isGeminiIncludeServerSideToolsRejected(
  httpStatus: number,
  message: string,
): boolean {
  if (httpStatus !== 400 && httpStatus !== 422) return false;
  return (
    /include_?server_?side_?tool_?invocations/i.test(message) &&
    /unknown|unrecognized|invalid|unsupported|not supported|only supported|cannot find/i.test(
      message,
    )
  );
}

export function isGeminiHostedToolsRejected(
  httpStatus: number,
  message: string,
): boolean {
  if (httpStatus !== 400 && httpStatus !== 422) return false;
  return (
    /(?:tool use|search|url_?context|code_?execution|grounding|built-?in tools?|multiple tools?)[\s\S]{0,120}(?:function(?:_|\s)?(?:call|decl)|unsupported|not supported|cannot be combined|same time|only when)/i.test(
      message,
    ) ||
    /(?:function(?:_|\s)?(?:call|decl))[\s\S]{0,120}(?:search|url_?context|code_?execution|grounding|built-?in tools?)/i.test(
      message,
    ) ||
    /(?:google_?search(?:_?retrieval)?|url_?context|code_?execution)[\s\S]{0,120}(?:unsupported|not supported|invalid|unknown|disabled|not allowed|not available|unrecognized)/i.test(
      message,
    )
  );
}
