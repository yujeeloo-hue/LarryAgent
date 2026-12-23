import type { ChildProcess } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import type { JsonObject, JsonValue } from "../shared/jsonTypes.js";
import {
  REASONING_LEVEL_ORDER,
  type ReasoningLevelId,
} from "../shared/reasoningEffort.js";
import {
  appendUniqueAttachments,
  extractImageAttachmentsFromRawOutput,
  inferImageMimeFromPath,
  isImageExtensionPath,
} from "./imageAttachments.js";
import { killProcessTree } from "./processTree.js";
import {
  AcpRpcError,
  JsonRpcStdioTransport,
  type IncomingNotification,
  type IncomingRequest,
} from "./transport.js";
import {
  hasAcpSessionCapability,
  type AcpAgentCapabilities,
  type AcpAgentConnection,
  type AcpInitializeResult,
  type AcpMcpServerConfig,
  type AcpMediaAttachment,
  type AcpNormalizedUpdate,
  type AcpPermissionDecision,
  type AcpPermissionHandler,
  type AcpPermissionOption,
  type AcpPermissionRequest,
  type AcpPromptParams,
  type AcpPromptContentBlock,
  type AcpPromptResult,
  type AcpRemoteSessionInfo,
  type AcpSessionListResult,
  type AcpSessionNewParams,
  type AcpSessionNewResult,
  type AcpToolCallDiff,
  type AcpToolCallLocation,
  type AcpUpdateListener,
  type AcpUserInputHandler,
  type AcpUserInputOption,
  type AcpUserInputRequest,
  type CliAgentId,
  type CliAgentModeInfo,
  type CliAgentModelInfo,
} from "./types.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function normalizeStatus(
  raw: unknown,
): "pending" | "in_progress" | "completed" | "failed" | "cancelled" | undefined {
  if (typeof raw !== "string") return undefined;
  const s = raw.toLowerCase();
  if (s === "pending") return "pending";
  if (s === "in_progress" || s === "running" || s === "inprogress") return "in_progress";
  if (s === "completed" || s === "done" || s === "success") return "completed";
  if (s === "failed" || s === "error") return "failed";
  if (s === "cancelled" || s === "canceled") return "cancelled";
  return undefined;
}

function parseTimestampMs(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value < 10_000_000_000 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

function parseCostUsd(rawCost: unknown): { costUsd?: number; costCurrency?: string } {
  if (!isRecord(rawCost)) return {};
  const amount =
    typeof rawCost.amount === "number" && Number.isFinite(rawCost.amount) && rawCost.amount >= 0
      ? rawCost.amount
      : undefined;
  const currency = str(rawCost.currency)?.toUpperCase();
  if (amount === undefined) return {};
  if (!currency || currency === "USD") {
    return { costUsd: amount, costCurrency: "USD" };
  }
  return { costCurrency: currency };
}

function inferAttachmentKindFromMime(
  mimeType: string,
  uri?: string,
): AcpMediaAttachment["kind"] {
  const m = mimeType.toLowerCase();
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("audio/")) return "audio";
  if (m.startsWith("video/")) return "video";
  if (uri && isImageExtensionPath(uri)) return "image";
  if (uri && /\.(mp4|mov|webm|m4v|mkv)(?:[?#].*)?$/i.test(uri)) return "video";
  if (uri && /\.(mp3|wav|m4a|ogg|flac|aac|opus)(?:[?#].*)?$/i.test(uri)) return "audio";
  return "file";
}

function refineAttachmentMimeType(mimeType: string, uri: string): string {
  const lower = mimeType.trim().toLowerCase();
  if (!lower || lower === "application/octet-stream" || lower === "text/plain") {
    const inferred = inferImageMimeFromPath(uri);
    if (inferred) return inferred;
  }
  return mimeType;
}

export function extractContentBlockItem(
  item: Record<string, unknown>,
  textParts: string[],
  attachments: AcpMediaAttachment[],
): void {
  const type = str(item.type);
  if (type === "text" && typeof item.text === "string") {
    textParts.push(item.text);
    return;
  }
  if (type === "image") {
    const mimeType = str(item.mimeType) ?? str(item.mime_type) ?? "image/png";
    const uri = str(item.uri);
    const data = str(item.data);
    const effectiveUri = uri ?? (data ? `data:${mimeType};base64,${data}` : undefined);
    if (effectiveUri) {
      const name = str(item.name) ?? str(item.title);
      attachments.push({
        kind: "image",
        uri: effectiveUri,
        mimeType,
        ...(name ? { name } : {}),
        ...(data ? { sizeBytes: Math.floor((data.length * 3) / 4) } : {}),
      });
    }
    return;
  }
  if (type === "audio") {
    const mimeType = str(item.mimeType) ?? str(item.mime_type) ?? "audio/mpeg";
    const data = str(item.data);
    const uri = str(item.uri) ?? (data ? `data:${mimeType};base64,${data}` : undefined);
    if (uri) {
      const name = str(item.name) ?? str(item.title);
      attachments.push({
        kind: "audio",
        uri,
        mimeType,
        ...(name ? { name } : {}),
      });
    }
    return;
  }
  if (type === "resource_link") {
    const uri = str(item.uri);
    if (!uri) return;
    const rawMime = str(item.mimeType) ?? str(item.mime_type) ?? "application/octet-stream";
    const mimeType = refineAttachmentMimeType(rawMime, uri);
    const name = str(item.name) ?? str(item.title);
    const size =
      typeof item.size === "number" && Number.isFinite(item.size) && item.size >= 0
        ? item.size
        : undefined;
    attachments.push({
      kind: inferAttachmentKindFromMime(mimeType, uri),
      uri,
      mimeType,
      ...(name ? { name } : {}),
      ...(size !== undefined ? { sizeBytes: size } : {}),
    });
    return;
  }
  if (type === "resource" && isRecord(item.resource)) {
    const res = item.resource;
    const uri = str(res.uri);
    const rawMime = str(res.mimeType) ?? str(res.mime_type) ?? "text/plain";
    if (typeof res.text === "string" && res.text.length > 0) {
      textParts.push(res.text);
    }
    if (uri) {
      const mimeType = refineAttachmentMimeType(rawMime, uri);
      const blob = str(res.blob);
      const kind = inferAttachmentKindFromMime(mimeType, uri);
      const name = str(res.name) ?? str(res.title) ?? str(item.name) ?? str(item.title);
      const effectiveUri =
        blob && (kind === "image" || kind === "audio" || kind === "video")
          ? `data:${mimeType};base64,${blob}`
          : uri;
      attachments.push({
        kind,
        uri: effectiveUri,
        mimeType,
        ...(name ? { name } : {}),
        ...(blob ? { sizeBytes: Math.floor((blob.length * 3) / 4) } : {}),
      });
    }
  }
}

function extractDiffsAndText(content: unknown): {
  diffs: AcpToolCallDiff[];
  textParts: string[];
  attachments: AcpMediaAttachment[];
} {
  const diffs: AcpToolCallDiff[] = [];
  const textParts: string[] = [];
  const attachments: AcpMediaAttachment[] = [];
  const list = Array.isArray(content) ? content : content ? [content] : [];

  for (const item of list) {
    if (!isRecord(item)) continue;
    const type = str(item.type);
    if (type === "diff") {
      const path = str(item.path);
      if (path) {
        const diff: AcpToolCallDiff = { path };
        if (typeof item.oldText === "string" || item.oldText === null) {
          diff.oldText = item.oldText;
        } else if (typeof item.old_text === "string" || item.old_text === null) {
          diff.oldText = item.old_text;
        }
        if (typeof item.newText === "string" || item.newText === null) {
          diff.newText = item.newText;
        } else if (typeof item.new_text === "string" || item.new_text === null) {
          diff.newText = item.new_text;
        }
        diffs.push(diff);
      }
      continue;
    }
    if (type === "content" && isRecord(item.content)) {
      extractContentBlockItem(item.content, textParts, attachments);
      continue;
    }
    extractContentBlockItem(item, textParts, attachments);
  }
  return { diffs, textParts, attachments };
}

function extractChunkContent(update: Record<string, unknown>): {
  text: string;
  attachments: AcpMediaAttachment[];
} {
  const rawContent = update.content !== undefined ? update.content : update;
  const list = Array.isArray(rawContent) ? rawContent : isRecord(rawContent) ? [rawContent] : [];
  const textParts: string[] = [];
  const attachments: AcpMediaAttachment[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    if (str(item.type)) {
      extractContentBlockItem(item, textParts, attachments);
    } else if (typeof item.text === "string") {
      textParts.push(item.text);
    }
  }
  return { text: textParts.join(""), attachments };
}

function extractLocations(raw: unknown): AcpToolCallLocation[] {
  if (!Array.isArray(raw)) return [];
  const out: AcpToolCallLocation[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const path = str(item.path);
    if (!path) continue;
    const loc: AcpToolCallLocation = { path };
    if (typeof item.line === "number" && Number.isFinite(item.line)) {
      loc.line = item.line;
    }
    out.push(loc);
  }
  return out;
}

export function normalizeAcpSessionUpdate(params: unknown): AcpNormalizedUpdate | null {
  if (!isRecord(params)) return null;
  const sessionId = str(params.sessionId) ?? str(params.session_id) ?? "";
  const update = isRecord(params.update) ? params.update : params;
  const kind = str(update.sessionUpdate) ?? str(update.session_update) ?? str(update.type);
  if (!kind) return null;

  if (kind === "user_message_chunk") {
    const { text, attachments } = extractChunkContent(update);
    if (!text && attachments.length === 0) return null;
    return {
      kind: "user_message_chunk",
      sessionId,
      text,
      ...(attachments.length > 0 ? { attachments } : {}),
    };
  }

  if (kind === "agent_message_chunk") {
    const { text, attachments } = extractChunkContent(update);
    if (!text && attachments.length === 0) return null;
    return {
      kind: "message_chunk",
      sessionId,
      text,
      ...(attachments.length > 0 ? { attachments } : {}),
    };
  }

  if (kind === "agent_thought_chunk") {
    const content = isRecord(update.content) ? update.content : update;
    const text = typeof content.text === "string" ? content.text : "";
    if (!text) return null;
    return { kind: "thought_chunk", sessionId, text };
  }

  if (kind === "tool_call" || kind === "tool_call_update") {
    const toolCallId =
      str(update.toolCallId) ?? str(update.tool_call_id) ?? str(update.id);
    if (!toolCallId) return null;

    const { diffs, textParts, attachments } = extractDiffsAndText(update.content);
    const locations = extractLocations(update.locations);
    const rawInput = (update.rawInput ?? update.raw_input) as JsonValue | undefined;
    const rawOutput = (update.rawOutput ?? update.raw_output) as JsonValue | undefined;
    const toolKind = str(update.kind);
    const title = str(update.title);
    const status = normalizeStatus(update.status);
    if (rawOutput !== undefined) {
      appendUniqueAttachments(
        attachments,
        extractImageAttachmentsFromRawOutput(rawOutput, {
          ...(title ? { toolTitle: title } : {}),
          ...(toolKind ? { toolKind } : {}),
          extractContentBlock: extractContentBlockItem,
        }),
      );
    }

    if (kind === "tool_call") {
      const normalized: AcpNormalizedUpdate = {
        kind: "tool_call",
        sessionId,
        toolCallId,
        title: title ?? toolKind ?? "tool",
        status: status ?? "pending",
      };
      if (toolKind) normalized.toolKind = toolKind;
      if (rawInput !== undefined) normalized.rawInput = rawInput;
      if (rawOutput !== undefined) normalized.rawOutput = rawOutput;
      if (textParts.length > 0) normalized.textOutput = textParts.join("\n");
      if (diffs.length > 0) normalized.diffs = diffs;
      if (locations.length > 0) normalized.locations = locations;
      if (attachments.length > 0) normalized.attachments = attachments;
      return normalized;
    }

    const normalized: AcpNormalizedUpdate = {
      kind: "tool_call_update",
      sessionId,
      toolCallId,
    };
    if (title) normalized.title = title;
    if (toolKind) normalized.toolKind = toolKind;
    if (status) normalized.status = status;
    if (rawInput !== undefined) normalized.rawInput = rawInput;
    if (rawOutput !== undefined) normalized.rawOutput = rawOutput;
    if (textParts.length > 0) normalized.textOutput = textParts.join("\n");
    if (diffs.length > 0) normalized.diffs = diffs;
    if (locations.length > 0) normalized.locations = locations;
    if (attachments.length > 0) normalized.attachments = attachments;
    return normalized;
  }

  if (kind === "current_mode_update") {
    const modeId = str(update.currentModeId) ?? str(update.current_mode_id) ?? str(update.modeId);
    if (!modeId) return null;
    return { kind: "mode_update", sessionId, modeId };
  }

  if (kind === "config_option_update") {
    const rawOptions = Array.isArray(update.configOptions)
      ? update.configOptions
      : Array.isArray(update.config_options)
        ? update.config_options
        : null;
    if (!rawOptions) return null;
    return buildConfigOptionUpdate(sessionId, rawOptions);
  }

  if (kind === "session_info_update") {
    const title = str(update.title);
    const updatedAt = parseTimestampMs(update.updatedAt ?? update.updated_at);
    if (!title && updatedAt === undefined) return null;
    return {
      kind: "session_info_update",
      sessionId,
      ...(title ? { title } : {}),
      ...(updatedAt !== undefined ? { updatedAt } : {}),
    };
  }

  if (kind === "plan" && Array.isArray(update.entries)) {
    const entries = update.entries
      .filter(isRecord)
      .map((e) => {
        const entry: { content: string; status: string; priority?: string } = {
          content: str(e.content) ?? "",
          status: str(e.status) ?? "pending",
        };
        const priority = str(e.priority);
        if (priority) entry.priority = priority;
        return entry;
      })
      .filter((e) => e.content.length > 0);
    return { kind: "plan", sessionId, entries };
  }

  if (kind === "usage_update") {
    const used =
      typeof update.used === "number" && Number.isFinite(update.used)
        ? Math.max(0, update.used)
        : undefined;
    const size =
      typeof update.size === "number" && Number.isFinite(update.size) && update.size > 0
        ? update.size
        : undefined;
    const meta = isRecord(update._meta) ? update._meta : null;
    const agyMeta = meta && isRecord(meta.antigravity) ? meta.antigravity : null;
    const turnUsage = agyMeta && isRecord(agyMeta.turnUsage) ? agyMeta.turnUsage : null;
    const rawInputTokens =
      turnUsage?.inputTokens ?? update.inputTokens ?? update.input_tokens;
    const inputTokens =
      typeof rawInputTokens === "number" && Number.isFinite(rawInputTokens)
        ? Math.max(0, rawInputTokens)
        : undefined;
    const rawOutputTokens =
      turnUsage?.outputTokens ?? update.outputTokens ?? update.output_tokens;
    const outputTokens =
      typeof rawOutputTokens === "number" && Number.isFinite(rawOutputTokens)
        ? Math.max(0, rawOutputTokens)
        : undefined;
    const rawCachedTokens =
      turnUsage?.cachedReadTokens ??
      update.cachedReadTokens ??
      update.cached_read_tokens ??
      update.cachedTokens;
    const cachedTokens =
      typeof rawCachedTokens === "number" && Number.isFinite(rawCachedTokens)
        ? Math.max(0, rawCachedTokens)
        : undefined;
    const rawCacheWriteTokens =
      turnUsage?.cachedWriteTokens ??
      turnUsage?.cacheWriteTokens ??
      update.cachedWriteTokens ??
      update.cacheWriteTokens;
    const cacheWriteTokens =
      typeof rawCacheWriteTokens === "number" && Number.isFinite(rawCacheWriteTokens)
        ? Math.max(0, rawCacheWriteTokens)
        : undefined;
    const { costUsd, costCurrency } = parseCostUsd(update.cost);
    if (
      used === undefined &&
      size === undefined &&
      inputTokens === undefined &&
      outputTokens === undefined &&
      costUsd === undefined
    ) {
      return null;
    }
    return {
      kind: "context_usage",
      sessionId,
      usedTokens: used ?? 0,
      ...(size !== undefined ? { limitTokens: size } : {}),
      ...(cachedTokens !== undefined ? { cachedTokens } : {}),
      ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
      ...(inputTokens !== undefined ? { inputTokens } : {}),
      ...(outputTokens !== undefined ? { outputTokens } : {}),
      ...(costUsd !== undefined ? { costUsd } : {}),
      ...(costCurrency ? { costCurrency } : {}),
    };
  }

  return null;
}

function parsePermissionRequest(params: unknown): AcpPermissionRequest | null {
  if (!isRecord(params)) return null;
  const sessionId = str(params.sessionId) ?? str(params.session_id) ?? "";
  const toolCall = isRecord(params.toolCall)
    ? params.toolCall
    : isRecord(params.tool_call)
      ? params.tool_call
      : {};
  const toolCallId =
    str(toolCall.toolCallId) ??
    str(toolCall.tool_call_id) ??
    str(toolCall.id) ??
    `perm-${Date.now()}`;
  const title = str(toolCall.title) ?? str(toolCall.kind) ?? "Tool execution";
  const toolKind = str(toolCall.kind);
  const rawInputObj = isRecord(toolCall.rawInput)
    ? (toolCall.rawInput as JsonObject)
    : isRecord(toolCall.raw_input)
      ? (toolCall.raw_input as JsonObject)
      : undefined;
  const locations = extractLocations(toolCall.locations);

  const rawOptions = Array.isArray(params.options) ? params.options : [];
  const options: AcpPermissionOption[] = [];
  for (const opt of rawOptions) {
    if (!isRecord(opt)) continue;
    const optionId = str(opt.optionId) ?? str(opt.option_id) ?? str(opt.id);
    if (!optionId) continue;
    options.push({
      optionId,
      name: str(opt.name) ?? optionId,
      kind: str(opt.kind) ?? "allow_once",
    });
  }

  const command =
    str(rawInputObj?.command) ??
    str(rawInputObj?.cmd) ??
    (Array.isArray(rawInputObj?.argv)
      ? rawInputObj.argv.filter((x): x is string => typeof x === "string").join(" ")
      : undefined);

  const req: AcpPermissionRequest = {
    sessionId,
    toolCallId,
    title,
    options,
  };
  if (toolKind) req.toolKind = toolKind;
  if (rawInputObj) req.rawInput = rawInputObj;
  if (command) req.command = command;
  if (locations.length > 0) req.locations = locations;
  return req;
}

export function normalizeAcpEffortLevel(raw: unknown): ReasoningLevelId | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().toLowerCase();
  if (s === "none" || s === "off") return "off";
  if (s === "minimal" || s === "min") return "minimal";
  if (s === "low") return "low";
  if (s === "medium" || s === "med") return "medium";
  if (s === "high") return "high";
  if (s === "xhigh" || s === "extra" || s === "extra_high") return "xhigh";
  if (s === "max") return "max";
  return null;
}

/**
 * Extracts a fixed reasoning effort parameter encoded in bracketed model IDs,
 * such as Cursor's `grok-4.7[context=256k,reasoning_effort=high,fast=true]`,
 * `grok-4.6[effort=high,fast=true]`, or `gpt-6.2-sol[context=272k,reasoning=high]`.
 */
export function extractBracketEffort(modelId: string): ReasoningLevelId | undefined {
  const start = modelId.indexOf("[");
  const end = modelId.lastIndexOf("]");
  if (start === -1 || end <= start + 1) return undefined;
  const body = modelId.slice(start + 1, end);
  for (const part of body.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim().toLowerCase();
    if (key !== "reasoning_effort" && key !== "effort" && key !== "reasoning") continue;
    const lvl = normalizeAcpEffortLevel(part.slice(eq + 1));
    if (lvl) return lvl;
  }
  return undefined;
}

/**
 * Translates Larry's composer run mode (`agent` | `plan` | `ask`) into the
 * target ACP agent's wire mode identifier.
 *
 * - Antigravity (`agy acp`) advertises `default`, `accept-edits`, `auto`, `plan`
 *   (no `ask` mode): map `agent` -> `auto` when bypassing permissions or `default`
 *   in safe mode, `plan` -> `plan`, and skip `ask`.
 * - Cursor (`agent acp`) advertises `agent`, `plan`, `ask` 1:1.
 */
export function resolveAcpWireMode(
  agentId: CliAgentId,
  mode: string | undefined,
  fullPermissions: boolean,
): string | undefined {
  if (!mode) return undefined;
  if (agentId === "antigravity") {
    if (mode === "agent") return fullPermissions ? "auto" : "default";
    if (mode === "plan") return "plan";
    if (mode === "ask") return undefined;
    if (mode === "default" || mode === "accept-edits" || mode === "auto") return mode;
    return undefined;
  }
  return mode;
}

/**
 * Translates an ACP wire mode identifier back into Larry's composer run mode
 * (`agent` | `plan` | `ask`) for syncing `current_mode_update` / `config_option_update`.
 */
export function resolveLarryRunModeFromAcp(
  agentId: CliAgentId,
  wireMode: string | undefined,
): "agent" | "plan" | "ask" | undefined {
  if (!wireMode) return undefined;
  const m = wireMode.trim().toLowerCase();
  if (m === "plan") return "plan";
  if (m === "ask") return agentId === "antigravity" ? "agent" : "ask";
  if (m === "agent" || m === "default" || m === "auto" || m === "accept-edits" || m === "code") {
    return "agent";
  }
  return undefined;
}

function buildConfigOptionUpdate(
  sessionId: string,
  configOptions: unknown[],
): Extract<AcpNormalizedUpdate, { kind: "config_option_update" }> | null {
  const parsedModels = parseModelsFromSessionResult({ configOptions });
  let modes: CliAgentModeInfo[] | undefined;
  let currentModeId: string | undefined;
  for (const cfg of configOptions) {
    if (!isRecord(cfg)) continue;
    const cat = str(cfg.category);
    const id = str(cfg.id);
    if (cat === "mode" || id === "mode") {
      currentModeId = str(cfg.currentValue) ?? str(cfg.current_value);
      const rawOpts = Array.isArray(cfg.options) ? cfg.options : [];
      const parsedModes: CliAgentModeInfo[] = [];
      for (const o of rawOpts) {
        if (!isRecord(o)) continue;
        const val = str(o.value) ?? str(o.id);
        if (!val) continue;
        parsedModes.push({ id: val, label: str(o.name) ?? str(o.label) ?? val });
      }
      if (parsedModes.length > 0) modes = parsedModes;
      break;
    }
  }
  if (
    parsedModels.models.length === 0 &&
    !parsedModels.currentModelId &&
    !parsedModels.currentThoughtLevel &&
    !modes &&
    !currentModeId
  ) {
    return null;
  }
  return {
    kind: "config_option_update",
    sessionId,
    ...(parsedModels.models.length > 0 ? { models: parsedModels.models } : {}),
    ...(parsedModels.currentModelId ? { currentModelId: parsedModels.currentModelId } : {}),
    ...(parsedModels.currentThoughtLevel
      ? { currentThoughtLevel: parsedModels.currentThoughtLevel }
      : {}),
    ...(modes ? { modes } : {}),
    ...(currentModeId ? { currentModeId } : {}),
  };
}

function sortEffortLevels(levels: Iterable<ReasoningLevelId>): ReasoningLevelId[] {
  const unique = new Set(levels);
  return REASONING_LEVEL_ORDER.filter((lvl) => unique.has(lvl));
}

function parseModelsFromSessionResult(res: Record<string, unknown>): {
  models: CliAgentModelInfo[];
  currentModelId?: string;
  currentThoughtLevel?: ReasoningLevelId;
  hasModelConfigOption: boolean;
  hasConfigOptions: boolean;
  thoughtLevelConfigId?: string;
} {
  const models: CliAgentModelInfo[] = [];
  let currentModelId: string | undefined;
  let hasModelConfigOption = false;
  let thoughtLevelConfigId: string | undefined;

  const configOptions = Array.isArray(res.configOptions) ? res.configOptions : [];
  let modelConfig: Record<string, unknown> | null = null;
  let thoughtConfig: Record<string, unknown> | null = null;

  for (const cfg of configOptions) {
    if (!isRecord(cfg)) continue;
    const cat = str(cfg.category);
    const id = str(cfg.id);
    if (!modelConfig && (cat === "model" || id === "model")) {
      modelConfig = cfg;
    } else if (
      !thoughtConfig &&
      (cat === "thought_level" || id === "thought_level" || id === "reasoning_effort")
    ) {
      thoughtConfig = cfg;
      thoughtLevelConfigId = id ?? "thought_level";
    }
  }

  // Extract global thought_level options advertised for the active model.
  const globalThoughtLevels: ReasoningLevelId[] = [];
  let globalThoughtCurrent: ReasoningLevelId | undefined;
  if (thoughtConfig) {
    const cur = normalizeAcpEffortLevel(
      thoughtConfig.currentValue ?? thoughtConfig.current_value,
    );
    if (cur) globalThoughtCurrent = cur;
    const rawOpts = Array.isArray(thoughtConfig.options) ? thoughtConfig.options : [];
    for (const o of rawOpts) {
      if (!isRecord(o)) continue;
      const lvl = normalizeAcpEffortLevel(o.value ?? o.id);
      if (lvl && !globalThoughtLevels.includes(lvl)) globalThoughtLevels.push(lvl);
    }
  }
  const sortedGlobalThought = sortEffortLevels(globalThoughtLevels);

  // Collect flat availableModels ids (used to infer per-model thought levels on servers
  // like Antigravity where configOptions[model] lists base ids and availableModels lists
  // `<baseId>-<effort>` variants).
  const modelsField = isRecord(res.models) ? res.models : null;
  const flatAvailableIds: string[] = [];
  const flatCurrentModelId = modelsField
    ? str(modelsField.currentModelId) ?? str(modelsField.current_model_id)
    : undefined;
  const flatAvailableRaw = modelsField
    ? modelsField.availableModels ?? modelsField.available_models ?? modelsField.items
    : undefined;
  if (Array.isArray(flatAvailableRaw)) {
    for (const m of flatAvailableRaw) {
      if (!isRecord(m)) continue;
      const id = str(m.modelId) ?? str(m.model_id) ?? str(m.id);
      if (id) flatAvailableIds.push(id);
    }
  }

  // 1) Prefer ACP `configOptions` category === "model" when present:
  //    - Antigravity exposes clean base models here paired with `thought_level`
  //    - Cursor exposes all live models here (identical to availableModels)
  if (modelConfig && Array.isArray(modelConfig.options) && modelConfig.options.length > 0) {
    hasModelConfigOption = true;
    currentModelId = str(modelConfig.currentValue) ?? str(modelConfig.current_value);

    // Pre-scan per-model suffix matches against flat availableModels.
    const perModelLevels = new Map<string, ReasoningLevelId[]>();
    let anySuffixMatched = false;
    for (const o of modelConfig.options) {
      if (!isRecord(o)) continue;
      const baseId = str(o.value) ?? str(o.id);
      if (!baseId) continue;
      const matched: ReasoningLevelId[] = [];
      const prefix = `${baseId}-`;
      for (const flatId of flatAvailableIds) {
        if (!flatId.startsWith(prefix)) continue;
        const suffix = flatId.slice(prefix.length);
        const lvl = normalizeAcpEffortLevel(suffix);
        if (lvl) matched.push(lvl);
      }
      if (matched.length > 0) {
        anySuffixMatched = true;
        perModelLevels.set(baseId, sortEffortLevels(matched));
      }
    }

    for (const o of modelConfig.options) {
      if (!isRecord(o)) continue;
      const id = str(o.value) ?? str(o.id);
      if (!id) continue;
      const isCurrent = id === currentModelId;

      let reasoningLevels: ReasoningLevelId[];
      if (thoughtConfig) {
        if (anySuffixMatched) {
          const matched = perModelLevels.get(id) ?? [];
          reasoningLevels =
            isCurrent && matched.length > 0
              ? sortEffortLevels([...matched, ...sortedGlobalThought])
              : matched;
        } else {
          reasoningLevels = [...sortedGlobalThought];
        }
      } else {
        reasoningLevels = [];
      }

      let defaultReasoningEffort: ReasoningLevelId | undefined;
      if (reasoningLevels.length > 0) {
        if (isCurrent && globalThoughtCurrent && reasoningLevels.includes(globalThoughtCurrent)) {
          defaultReasoningEffort = globalThoughtCurrent;
        } else if (
          isCurrent &&
          flatCurrentModelId &&
          flatCurrentModelId.startsWith(`${id}-`)
        ) {
          const inferred = normalizeAcpEffortLevel(
            flatCurrentModelId.slice(id.length + 1),
          );
          if (inferred && reasoningLevels.includes(inferred)) {
            defaultReasoningEffort = inferred;
          }
        }
        if (!defaultReasoningEffort) {
          defaultReasoningEffort = reasoningLevels.includes("high")
            ? "high"
            : reasoningLevels.includes("medium")
              ? "medium"
              : reasoningLevels[0];
        }
      } else {
        defaultReasoningEffort = extractBracketEffort(id);
      }

      models.push({
        id,
        label: str(o.name) ?? str(o.label) ?? id,
        ...(isCurrent ? { isDefault: true } : {}),
        reasoningLevels,
        ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
      });
    }
  }

  // 2) Fallback: ACP `models.availableModels` when no model configOption exists.
  if (models.length === 0 && modelsField && Array.isArray(flatAvailableRaw)) {
    currentModelId = flatCurrentModelId;
    for (const m of flatAvailableRaw) {
      if (!isRecord(m)) continue;
      const id = str(m.modelId) ?? str(m.model_id) ?? str(m.id);
      if (!id) continue;
      const bracketEffort = !thoughtConfig ? extractBracketEffort(id) : undefined;
      const fallbackDefaultEffort = thoughtConfig ? globalThoughtCurrent : bracketEffort;
      models.push({
        id,
        label: str(m.name) ?? str(m.label) ?? id,
        ...(id === currentModelId ? { isDefault: true } : {}),
        reasoningLevels: thoughtConfig ? [...sortedGlobalThought] : [],
        ...(fallbackDefaultEffort
          ? { defaultReasoningEffort: fallbackDefaultEffort }
          : {}),
      });
    }
  }

  return {
    models,
    ...(currentModelId ? { currentModelId } : {}),
    ...(globalThoughtCurrent ? { currentThoughtLevel: globalThoughtCurrent } : {}),
    hasModelConfigOption,
    hasConfigOptions: configOptions.length > 0,
    ...(thoughtLevelConfigId ? { thoughtLevelConfigId } : {}),
  };
}

function parseModesFromSessionResult(res: Record<string, unknown>): {
  modes: CliAgentModeInfo[];
  currentModeId?: string;
} {
  const modes: CliAgentModeInfo[] = [];
  let currentModeId: string | undefined;
  const modesField = res.modes;
  if (isRecord(modesField)) {
    currentModeId =
      str(modesField.currentModeId) ?? str(modesField.current_mode_id);
    const available = modesField.availableModes ?? modesField.available_modes;
    if (Array.isArray(available)) {
      for (const m of available) {
        if (!isRecord(m)) continue;
        const id = str(m.id);
        if (!id) continue;
        modes.push({ id, label: str(m.name) ?? id });
      }
    }
  }
  return currentModeId ? { modes, currentModeId } : { modes };
}

export type AcpStdioClientOptions = {
  agentId: CliAgentId;
  input: Readable;
  output: Writable;
  child?: ChildProcess;
  clientVersion?: string;
  onDiagnostic?: (line: string) => void;
};

/**
 * Standard ACP JSON-RPC 2.0 client over stdio.
 * Works directly with Antigravity (`agy acp`), Cursor (`agent acp`), and `codex-acp`.
 */
type AcpSessionConfigState = {
  model?: string;
  reasoningEffort?: ReasoningLevelId;
  wireMode?: string;
};

function parseAcpElicitationRequest(
  params: unknown,
): { request: AcpUserInputRequest; primaryField?: string } | null {
  if (!isRecord(params)) return null;
  const sessionId = str(params.sessionId) ?? str(params.session_id) ?? "";
  const toolCallId =
    str(params.toolCallId) ??
    str(params.tool_call_id) ??
    str(params.requestId) ??
    `elicit-${Date.now()}`;
  const question =
    str(params.message) ??
    str(params.question) ??
    str(params.prompt) ??
    str(params.title);
  if (!question) return null;

  const detail = str(params.description) ?? str(params.detail);
  const options: AcpUserInputOption[] = [];
  let allowMultiple = params.allowMultiple === true || params.allow_multiple === true;
  let allowCustom = params.allowCustom !== false && params.allow_custom !== false;
  let primaryField: string | undefined;

  if (Array.isArray(params.options)) {
    for (const opt of params.options) {
      if (typeof opt === "string" && opt.trim()) {
        options.push({ label: opt.trim() });
      } else if (isRecord(opt)) {
        const label = str(opt.label) ?? str(opt.name) ?? str(opt.value);
        if (!label) continue;
        const description = str(opt.description);
        options.push({ label, ...(description ? { description } : {}) });
      }
    }
  }

  // Parse MCP / ACP elicitation `requestedSchema` (JSON Schema object)
  const schema = isRecord(params.requestedSchema)
    ? params.requestedSchema
    : isRecord(params.requested_schema)
      ? params.requested_schema
      : null;
  if (schema && isRecord(schema.properties)) {
    const entries = Object.entries(schema.properties);
    if (entries.length > 0) {
      const [firstKey, firstProp] = entries[0]!;
      primaryField = firstKey;
      if (isRecord(firstProp)) {
        if (Array.isArray(firstProp.enum)) {
          const enumNames = Array.isArray(firstProp.enumNames) ? firstProp.enumNames : [];
          for (let i = 0; i < firstProp.enum.length; i += 1) {
            const val = firstProp.enum[i];
            if (typeof val !== "string" || !val.trim()) continue;
            const desc = typeof enumNames[i] === "string" ? (enumNames[i] as string) : undefined;
            if (!options.some((o) => o.label === val)) {
              options.push({
                label: val,
                ...(desc && desc !== val ? { description: desc } : {}),
              });
            }
          }
          if (firstProp.type === "array") allowMultiple = true;
        } else if (firstProp.type === "boolean" && options.length === 0) {
          options.push({ label: "Yes" }, { label: "No" });
          allowCustom = false;
        }
      }
    }
  }

  return {
    request: {
      sessionId,
      toolCallId,
      question,
      ...(detail ? { detail } : {}),
      options,
      allowCustom,
      allowMultiple,
    },
    ...(primaryField ? { primaryField } : {}),
  };
}

export class AcpStdioClient implements AcpAgentConnection {
  readonly agentId: CliAgentId;
  private readonly transport: JsonRpcStdioTransport;
  private readonly child: ChildProcess | undefined;
  private readonly clientVersion: string;
  private readonly onDiagnostic: ((line: string) => void) | undefined;
  private readonly updateListeners = new Set<AcpUpdateListener>();
  private readonly exitListeners = new Set<
    (info: { code: number | null; signal: string | null }) => void
  >();
  private defaultPermissionHandler: AcpPermissionHandler | null = null;
  private readonly sessionPermissionHandlers = new Map<string, AcpPermissionHandler>();
  private defaultUserInputHandler: AcpUserInputHandler | null = null;
  private readonly sessionUserInputHandlers = new Map<string, AcpUserInputHandler>();
  private readonly sessionStates = new Map<string, AcpSessionConfigState>();
  private _capabilities: AcpAgentCapabilities | null = null;
  private hasModelConfigOption = false;
  private thoughtLevelConfigId: string | undefined;
  private thoughtLevelUnsupported = false;
  private exited = false;

  constructor(options: AcpStdioClientOptions) {
    this.agentId = options.agentId;
    this.child = options.child;
    this.clientVersion = options.clientVersion ?? "1.7.10";
    this.onDiagnostic = options.onDiagnostic;

    this.transport = new JsonRpcStdioTransport({
      input: options.input,
      output: options.output,
      defaultTimeoutMs: 60_000,
      ...(options.onDiagnostic ? { onDiagnosticLine: options.onDiagnostic } : {}),
    });

    this.transport.onNotification((n) => this.handleNotification(n));
    this.transport.setRequestHandler((req) => this.handleReverseRequest(req));
    this.transport.onClose(() => {
      if (!this.child) {
        this.markExited(null, null);
      }
    });

    if (this.child) {
      this.child.once("exit", (code, signal) => {
        this.transport.close(`CLI exited (code=${String(code)}, signal=${String(signal)})`);
        this.markExited(code, signal);
      });
    }
  }

  get isAlive(): boolean {
    return !this.exited && !this.transport.isClosed;
  }

  get capabilities(): AcpAgentCapabilities | null {
    return this._capabilities;
  }

  onUpdate(listener: AcpUpdateListener): () => void {
    this.updateListeners.add(listener);
    return () => {
      this.updateListeners.delete(listener);
    };
  }

  setPermissionHandler(
    handler: AcpPermissionHandler | null,
    sessionId?: string,
  ): void {
    if (sessionId) {
      if (handler) this.sessionPermissionHandlers.set(sessionId, handler);
      else this.sessionPermissionHandlers.delete(sessionId);
      return;
    }
    this.defaultPermissionHandler = handler;
  }

  setUserInputHandler(
    handler: AcpUserInputHandler | null,
    sessionId?: string,
  ): void {
    if (sessionId) {
      if (handler) this.sessionUserInputHandlers.set(sessionId, handler);
      else this.sessionUserInputHandlers.delete(sessionId);
      return;
    }
    this.defaultUserInputHandler = handler;
  }

  onExit(
    listener: (info: { code: number | null; signal: string | null }) => void,
  ): () => void {
    this.exitListeners.add(listener);
    return () => {
      this.exitListeners.delete(listener);
    };
  }

  async initialize(timeoutMs = 10_000): Promise<AcpInitializeResult> {
    const raw = await this.transport.request<unknown>(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: {
          name: "larry-agent",
          title: "Larry Agent",
          version: this.clientVersion,
        },
      },
      { timeoutMs },
    );

    const rec = isRecord(raw) ? raw : {};
    const rawCaps = isRecord(rec.agentCapabilities)
      ? rec.agentCapabilities
      : isRecord(rec.agent_capabilities)
        ? rec.agent_capabilities
        : {};
    const mcpCapsRaw = isRecord(rawCaps.mcpCapabilities)
      ? rawCaps.mcpCapabilities
      : isRecord(rawCaps.mcp_capabilities)
        ? rawCaps.mcp_capabilities
        : {};
    const promptCapsRaw = isRecord(rawCaps.promptCapabilities)
      ? rawCaps.promptCapabilities
      : isRecord(rawCaps.prompt_capabilities)
        ? rawCaps.prompt_capabilities
        : {};
    const sessionCapsRaw = isRecord(rawCaps.sessionCapabilities)
      ? rawCaps.sessionCapabilities
      : isRecord(rawCaps.session_capabilities)
        ? rawCaps.session_capabilities
        : undefined;

    const capabilities: AcpAgentCapabilities = {
      loadSession: rawCaps.loadSession === true || rawCaps.load_session === true,
      mcpCapabilities: {
        http: mcpCapsRaw.http === true,
        sse: mcpCapsRaw.sse === true,
      },
      promptCapabilities: {
        image: promptCapsRaw.image === true,
        audio: promptCapsRaw.audio === true,
        embeddedContext:
          promptCapsRaw.embeddedContext === true ||
          promptCapsRaw.embedded_context === true,
      },
      ...(sessionCapsRaw ? { sessionCapabilities: sessionCapsRaw } : {}),
      raw: rawCaps as JsonObject,
    };
    this._capabilities = capabilities;

    const infoRaw = isRecord(rec.agentInfo)
      ? rec.agentInfo
      : isRecord(rec.agent_info)
        ? rec.agent_info
        : undefined;
    const authRaw = Array.isArray(rec.authMethods)
      ? rec.authMethods
      : Array.isArray(rec.auth_methods)
        ? rec.auth_methods
        : undefined;

    const result: AcpInitializeResult = {
      protocolVersion:
        typeof rec.protocolVersion === "number" ? rec.protocolVersion : 1,
      agentCapabilities: capabilities,
      raw: rec as JsonObject,
    };
    if (infoRaw) {
      result.agentInfo = {
        ...(str(infoRaw.name) ? { name: str(infoRaw.name)! } : {}),
        ...(str(infoRaw.version) ? { version: str(infoRaw.version)! } : {}),
      };
    }
    if (authRaw) {
      result.authMethods = authRaw
        .filter(isRecord)
        .map((m) => ({
          id: str(m.id) ?? "",
          ...(str(m.name) ? { name: str(m.name)! } : {}),
          ...(str(m.description) ? { description: str(m.description)! } : {}),
        }))
        .filter((m) => m.id.length > 0);
    }
    return result;
  }

  async authenticate(methodId: string, timeoutMs = 15_000): Promise<void> {
    await this.transport.request(
      "authenticate",
      { methodId },
      { timeoutMs },
    );
  }

  hasLoadedSession(sessionId: string): boolean {
    return this.isAlive && this.sessionStates.has(sessionId);
  }

  async newSession(params: AcpSessionNewParams): Promise<AcpSessionNewResult> {
    const filteredMcp = this.filterSupportedMcpServers(params.mcpServers ?? []);
    const raw = await this.transport.request<unknown>(
      "session/new",
      {
        cwd: params.cwd,
        mcpServers: filteredMcp,
      },
      { timeoutMs: 25_000 },
    );
    const rec = isRecord(raw) ? raw : {};
    const sessionId = str(rec.sessionId) ?? str(rec.session_id);
    if (!sessionId) {
      throw new Error(`ACP session/new did not return a sessionId`);
    }

    const parsedModels = parseModelsFromSessionResult(rec);
    const { models, currentModelId, currentThoughtLevel } = parsedModels;
    this.hasModelConfigOption = parsedModels.hasModelConfigOption;
    if (parsedModels.thoughtLevelConfigId) {
      this.thoughtLevelConfigId = parsedModels.thoughtLevelConfigId;
      this.thoughtLevelUnsupported = false;
    } else if (parsedModels.hasConfigOptions) {
      this.thoughtLevelUnsupported = true;
    }
    const { modes, currentModeId } = parseModesFromSessionResult(rec);

    const initialState: AcpSessionConfigState = {
      ...(currentModelId ? { model: currentModelId } : {}),
      ...(currentThoughtLevel ? { reasoningEffort: currentThoughtLevel } : {}),
      ...(currentModeId ? { wireMode: currentModeId } : {}),
    };
    this.sessionStates.set(sessionId, initialState);

    await this.applySessionConfig(sessionId, {
      ...(params.model ? { model: params.model } : {}),
      ...(params.reasoningEffort ? { reasoningEffort: params.reasoningEffort } : {}),
      ...(params.mode ? { mode: params.mode } : {}),
      fullPermissions: params.fullPermissions === true,
    });

    return {
      sessionId,
      models,
      modes,
      ...(currentModelId ? { currentModelId } : {}),
      ...(currentModeId ? { currentModeId } : {}),
    };
  }

  async closeSession(sessionId: string, timeoutMs = 5_000): Promise<void> {
    this.sessionStates.delete(sessionId);
    if (!this.isAlive) return;
    await this.transport.request(
      "session/close",
      { sessionId },
      { timeoutMs },
    );
  }

  async listSessions(params?: { cwd?: string; cursor?: string }): Promise<AcpSessionListResult> {
    const raw = await this.transport.request<unknown>(
      "session/list",
      {
        ...(params?.cwd ? { cwd: params.cwd } : {}),
        ...(params?.cursor ? { cursor: params.cursor } : {}),
      },
      { timeoutMs: 15_000 },
    );
    const rec = isRecord(raw) ? raw : {};
    const rawList = Array.isArray(rec.sessions) ? rec.sessions : [];
    const sessions: AcpRemoteSessionInfo[] = [];
    for (const item of rawList) {
      if (!isRecord(item)) continue;
      const sessionId = str(item.sessionId) ?? str(item.session_id) ?? str(item.id);
      if (!sessionId) continue;
      const cwd = str(item.cwd) ?? params?.cwd ?? "";
      const title = str(item.title);
      const updatedAt = parseTimestampMs(item.updatedAt ?? item.updated_at);
      sessions.push({
        sessionId,
        cwd,
        ...(title ? { title } : {}),
        ...(updatedAt !== undefined ? { updatedAt } : {}),
      });
    }
    const nextCursor = str(rec.nextCursor) ?? str(rec.next_cursor);
    return {
      sessions,
      ...(nextCursor ? { nextCursor } : {}),
    };
  }

  private applyAttachedSessionMetadata(sessionId: string, raw: unknown): void {
    const rec = isRecord(raw) ? raw : {};
    const parsedModels = parseModelsFromSessionResult(rec);
    if (parsedModels.hasModelConfigOption) {
      this.hasModelConfigOption = true;
    }
    if (parsedModels.thoughtLevelConfigId) {
      this.thoughtLevelConfigId = parsedModels.thoughtLevelConfigId;
      this.thoughtLevelUnsupported = false;
    } else if (parsedModels.hasConfigOptions) {
      this.thoughtLevelUnsupported = true;
    }
    const { currentModeId } = parseModesFromSessionResult(rec);
    this.sessionStates.set(sessionId, {
      ...(parsedModels.currentModelId ? { model: parsedModels.currentModelId } : {}),
      ...(parsedModels.currentThoughtLevel
        ? { reasoningEffort: parsedModels.currentThoughtLevel }
        : {}),
      ...(currentModeId ? { wireMode: currentModeId } : {}),
    });
  }

  async resumeSession(
    sessionId: string,
    cwd: string,
    mcpServers: AcpMcpServerConfig[] = [],
  ): Promise<void> {
    const raw = await this.transport.request<unknown>(
      "session/resume",
      {
        sessionId,
        cwd,
        mcpServers: this.filterSupportedMcpServers(mcpServers),
      },
      { timeoutMs: 20_000 },
    );
    this.applyAttachedSessionMetadata(sessionId, raw);
  }

  async loadSession(
    sessionId: string,
    cwd: string,
    mcpServers: AcpMcpServerConfig[] = [],
  ): Promise<void> {
    const raw = await this.transport.request<unknown>(
      "session/load",
      {
        sessionId,
        cwd,
        mcpServers: this.filterSupportedMcpServers(mcpServers),
      },
      { timeoutMs: 20_000 },
    );
    this.applyAttachedSessionMetadata(sessionId, raw);
  }

  private async applySessionConfig(
    sessionId: string,
    desired: {
      model?: string;
      reasoningEffort?: ReasoningLevelId;
      mode?: string;
      fullPermissions?: boolean;
    },
  ): Promise<number> {
    const startedAt = Date.now();
    let state = this.sessionStates.get(sessionId);
    if (!state) {
      state = {};
      this.sessionStates.set(sessionId, state);
    }

    let sentRpc = false;
    if (desired.model && desired.model !== state.model) {
      sentRpc = true;
      try {
        await this.setModel(sessionId, desired.model);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.onDiagnostic?.(`[acp] setModel(${desired.model}) failed: ${msg}`);
      }
    }

    if (
      desired.reasoningEffort &&
      !this.thoughtLevelUnsupported &&
      desired.reasoningEffort !== state.reasoningEffort
    ) {
      sentRpc = true;
      try {
        await this.setReasoningEffort(sessionId, desired.reasoningEffort);
      } catch (err) {
        if (err instanceof AcpRpcError) {
          this.thoughtLevelUnsupported = true;
        }
        const msg = err instanceof Error ? err.message : String(err);
        this.onDiagnostic?.(
          `[acp] setReasoningEffort(${desired.reasoningEffort}) failed: ${msg}`,
        );
      }
    }

    const wireMode = resolveAcpWireMode(
      this.agentId,
      desired.mode,
      desired.fullPermissions === true,
    );
    if (wireMode && wireMode !== state.wireMode) {
      sentRpc = true;
      try {
        await this.setMode(sessionId, wireMode);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.onDiagnostic?.(`[acp] setMode(${wireMode}) failed: ${msg}`);
      }
    }

    return sentRpc ? Date.now() - startedAt : 0;
  }

  private handleConfigOptionResponse(sessionId: string, raw: unknown): void {
    const rec = isRecord(raw) ? raw : null;
    if (!rec) return;
    const rawOptions = Array.isArray(rec.configOptions)
      ? rec.configOptions
      : Array.isArray(rec.config_options)
        ? rec.config_options
        : null;
    if (!rawOptions) return;
    const parsed = parseModelsFromSessionResult({ configOptions: rawOptions });
    if (parsed.hasModelConfigOption) this.hasModelConfigOption = true;
    if (parsed.thoughtLevelConfigId) {
      this.thoughtLevelConfigId = parsed.thoughtLevelConfigId;
      this.thoughtLevelUnsupported = false;
    } else if (parsed.hasConfigOptions) {
      this.thoughtLevelUnsupported = true;
    }
    const update = buildConfigOptionUpdate(sessionId, rawOptions);
    if (!update) return;
    this.syncStateFromConfigUpdate(update);
    this.dispatchUpdate(update);
  }

  private syncStateFromConfigUpdate(
    update: Extract<AcpNormalizedUpdate, { kind: "config_option_update" }>,
  ): void {
    const state = this.sessionStates.get(update.sessionId);
    if (!state) return;
    if (update.currentModelId) state.model = update.currentModelId;
    if (update.currentThoughtLevel) state.reasoningEffort = update.currentThoughtLevel;
    if (update.currentModeId) state.wireMode = update.currentModeId;
  }

  async setModel(sessionId: string, modelId: string): Promise<void> {
    if (this.hasModelConfigOption) {
      try {
        const res = await this.transport.request<unknown>(
          "session/set_config_option",
          { sessionId, configId: "model", value: modelId },
          { timeoutMs: 10_000 },
        );
        this.recordModelApplied(sessionId, modelId);
        this.handleConfigOptionResponse(sessionId, res);
        return;
      } catch (err) {
        if (!(err instanceof AcpRpcError)) throw err;
        // Fall through to legacy `session/set_model` on RPC rejection.
      }
    }
    try {
      await this.transport.request(
        "session/set_model",
        { sessionId, modelId },
        { timeoutMs: 10_000 },
      );
      this.recordModelApplied(sessionId, modelId);
    } catch (err) {
      if (!(err instanceof AcpRpcError)) throw err;
      const res = await this.transport.request<unknown>(
        "session/set_config_option",
        { sessionId, configId: "model", value: modelId },
        { timeoutMs: 10_000 },
      );
      this.hasModelConfigOption = true;
      this.recordModelApplied(sessionId, modelId);
      this.handleConfigOptionResponse(sessionId, res);
    }
  }

  private recordModelApplied(sessionId: string, modelId: string): void {
    const state = this.sessionStates.get(sessionId);
    if (!state) return;
    if (state.model && state.model !== modelId) {
      // Changing the model can reset the server-side thought_level back to the new model's default.
      delete state.reasoningEffort;
    }
    state.model = modelId;
  }

  async setReasoningEffort(
    sessionId: string,
    effort: ReasoningLevelId,
  ): Promise<void> {
    const configId = this.thoughtLevelConfigId ?? "thought_level";
    const wireValue = effort === "off" ? "none" : effort;
    const res = await this.transport.request<unknown>(
      "session/set_config_option",
      { sessionId, configId, value: wireValue },
      { timeoutMs: 10_000 },
    );
    const state = this.sessionStates.get(sessionId);
    if (state) state.reasoningEffort = effort;
    this.handleConfigOptionResponse(sessionId, res);
  }

  async setMode(sessionId: string, modeId: string): Promise<void> {
    let configRes: unknown;
    try {
      await this.transport.request(
        "session/set_mode",
        { sessionId, modeId },
        { timeoutMs: 10_000 },
      );
    } catch (err) {
      if (!(err instanceof AcpRpcError)) throw err;
      configRes = await this.transport.request<unknown>(
        "session/set_config_option",
        { sessionId, configId: "mode", value: modeId },
        { timeoutMs: 10_000 },
      );
    }
    const state = this.sessionStates.get(sessionId);
    if (state) state.wireMode = modeId;
    if (configRes !== undefined) {
      this.handleConfigOptionResponse(sessionId, configRes);
    }
  }

  async prompt(params: AcpPromptParams, signal?: AbortSignal): Promise<AcpPromptResult> {
    const configMs = await this.applySessionConfig(params.sessionId, {
      ...(params.model ? { model: params.model } : {}),
      ...(params.reasoningEffort ? { reasoningEffort: params.reasoningEffort } : {}),
      ...(params.mode ? { mode: params.mode } : {}),
      fullPermissions: params.fullPermissions === true,
    });

    const onAbort = () => {
      void this.cancel(params.sessionId);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const raw = await this.transport.request<unknown>(
        "session/prompt",
        {
          sessionId: params.sessionId,
          prompt: params.prompt,
        },
        {
          // Prompts can run for many minutes while tools & approvals execute.
          timeoutMs: 0,
        },
      );
      const rec = isRecord(raw) ? raw : {};
      const stopReason =
        str(rec.stopReason) ?? str(rec.stop_reason) ?? "end_turn";
      const usageRec = isRecord(rec.usage) ? rec.usage : null;
      const costInfo = parseCostUsd(usageRec?.cost ?? rec.cost);
      const rawCacheWrite =
        usageRec?.cachedWriteTokens ??
        usageRec?.cacheWriteTokens ??
        usageRec?.cached_write_tokens;
      const usage =
        usageRec || costInfo.costUsd !== undefined
          ? {
              ...(typeof usageRec?.inputTokens === "number" && Number.isFinite(usageRec.inputTokens)
                ? { inputTokens: Math.max(0, usageRec.inputTokens) }
                : {}),
              ...(typeof usageRec?.outputTokens === "number" &&
              Number.isFinite(usageRec.outputTokens)
                ? { outputTokens: Math.max(0, usageRec.outputTokens) }
                : {}),
              ...(typeof usageRec?.cachedReadTokens === "number" &&
              Number.isFinite(usageRec.cachedReadTokens)
                ? { cachedTokens: Math.max(0, usageRec.cachedReadTokens) }
                : {}),
              ...(typeof rawCacheWrite === "number" && Number.isFinite(rawCacheWrite)
                ? { cacheWriteTokens: Math.max(0, rawCacheWrite) }
                : {}),
              ...(typeof usageRec?.totalTokens === "number" && Number.isFinite(usageRec.totalTokens)
                ? { totalTokens: Math.max(0, usageRec.totalTokens) }
                : {}),
              ...(costInfo.costUsd !== undefined ? { costUsd: costInfo.costUsd } : {}),
              ...(costInfo.costCurrency ? { costCurrency: costInfo.costCurrency } : {}),
            }
          : undefined;
      return {
        stopReason,
        ...(usage && Object.keys(usage).length > 0 ? { usage } : {}),
        ...(configMs > 0 ? { configMs } : {}),
      };
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }

  async forkSession(
    sessionId: string,
    cwd: string,
    mcpServers: AcpMcpServerConfig[] = [],
  ): Promise<{ sessionId: string }> {
    const raw = await this.transport.request<unknown>(
      "session/fork",
      {
        sessionId,
        cwd,
        mcpServers: this.filterSupportedMcpServers(mcpServers),
      },
      { timeoutMs: 20_000 },
    );
    const rec = isRecord(raw) ? raw : {};
    const forkedId = str(rec.sessionId) ?? str(rec.session_id);
    if (!forkedId) {
      throw new Error("ACP session/fork did not return a sessionId");
    }
    this.applyAttachedSessionMetadata(forkedId, raw);
    return { sessionId: forkedId };
  }

  async steer(
    sessionId: string,
    prompt: AcpPromptContentBlock[],
  ): Promise<boolean> {
    if (!this.isAlive) return false;
    try {
      await this.transport.request(
        "session/steer",
        { sessionId, prompt },
        { timeoutMs: 8_000 },
      );
      return true;
    } catch (err) {
      if (err instanceof AcpRpcError) {
        return false;
      }
      throw err;
    }
  }

  async cancel(sessionId: string): Promise<void> {
    if (!this.isAlive) return;
    this.transport.notify("session/cancel", { sessionId });
  }

  async close(): Promise<void> {
    if (
      this.isAlive &&
      this.sessionStates.size > 0 &&
      hasAcpSessionCapability(this._capabilities, "close")
    ) {
      const activeIds = [...this.sessionStates.keys()];
      this.sessionStates.clear();
      await Promise.allSettled(
        activeIds.map((sessionId) =>
          this.transport
            .request("session/close", { sessionId }, { timeoutMs: 1_500 })
            .catch(() => {}),
        ),
      );
    }
    this.transport.close("ACP client closed");
    if (this.child) {
      await killProcessTree(this.child);
    }
    this.markExited(this.child?.exitCode ?? null, null);
  }

  private filterSupportedMcpServers(
    servers: readonly AcpMcpServerConfig[],
  ): AcpMcpServerConfig[] {
    const httpOk = this._capabilities?.mcpCapabilities?.http === true;
    return servers.filter((srv) => {
      if (srv.type === "http") return httpOk;
      // Stdio MCP servers are part of the core ACP specification.
      return true;
    });
  }

  private dispatchUpdate(normalized: AcpNormalizedUpdate): void {
    for (const listener of this.updateListeners) {
      try {
        listener(normalized);
      } catch {
        // Isolate listener failures.
      }
    }
  }

  private handleNotification(notification: IncomingNotification): void {
    if (notification.method !== "session/update") return;
    const normalized = normalizeAcpSessionUpdate(notification.params);
    if (!normalized) return;
    if (normalized.kind === "mode_update") {
      const state = this.sessionStates.get(normalized.sessionId);
      if (state) state.wireMode = normalized.modeId;
    } else if (normalized.kind === "config_option_update") {
      this.syncStateFromConfigUpdate(normalized);
    }
    this.dispatchUpdate(normalized);
  }

  private async handleReverseRequest(req: IncomingRequest): Promise<unknown> {
    if (req.method === "session/request_permission") {
      const parsed = parsePermissionRequest(req.params);
      const handler =
        (parsed?.sessionId
          ? this.sessionPermissionHandlers.get(parsed.sessionId)
          : undefined) ?? this.defaultPermissionHandler;
      if (!parsed || !handler) {
        return { outcome: { outcome: "cancelled" } };
      }
      const decision: AcpPermissionDecision = await handler(parsed);
      if (decision.outcome === "selected") {
        return {
          outcome: {
            outcome: "selected",
            optionId: decision.optionId,
          },
        };
      }
      return { outcome: { outcome: "cancelled" } };
    }

    if (
      req.method === "elicitation/create" ||
      req.method === "elicitation" ||
      req.method === "session/request_user_input"
    ) {
      const parsed = parseAcpElicitationRequest(req.params);
      const handler =
        (parsed?.request.sessionId
          ? this.sessionUserInputHandlers.get(parsed.request.sessionId)
          : undefined) ?? this.defaultUserInputHandler;
      if (!parsed || !handler) {
        return { action: "cancel" };
      }
      const reply = await handler(parsed.request);
      if (!reply.answered) {
        return { action: "decline" };
      }
      const primaryValue =
        reply.customText?.trim() ||
        (parsed.request.allowMultiple
          ? reply.selectedOptions
          : reply.selectedOptions[0] ?? "");
      const content: Record<string, unknown> = {
        ...(parsed.primaryField ? { [parsed.primaryField]: primaryValue } : {}),
        answer: typeof primaryValue === "string" ? primaryValue : primaryValue.join(", "),
        ...(reply.selectedOptions.length > 0 ? { selectedOptions: reply.selectedOptions } : {}),
        ...(reply.customText?.trim() ? { customText: reply.customText.trim() } : {}),
      };
      return { action: "accept", content };
    }

    throw new Error(`Unsupported client RPC method: ${req.method}`);
  }

  private markExited(code: number | null, signal: string | null): void {
    if (this.exited) return;
    this.exited = true;
    this.sessionStates.clear();
    for (const listener of this.exitListeners) {
      try {
        listener({ code, signal });
      } catch {
        // Ignore.
      }
    }
  }
}
