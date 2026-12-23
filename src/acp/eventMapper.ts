import { randomUUID } from "node:crypto";
import type { StreamEvent } from "../llm/streamEvents.js";
import type {
  AssistantMessage,
  AttachmentPart,
  JsonObject,
  Message,
  PlanStatus,
  PlanStep,
  PlanStepStatus,
  ReasoningPart,
  SessionPlan,
  TextPart,
  ToolCallPart,
  ToolCallStatus,
  ToolMessage,
  UserMessage,
} from "../session/types.js";
import {
  appendUniqueAttachments,
  attachmentDedupeKey,
  extractImageAttachmentsFromLocations,
  extractImageAttachmentsFromRawOutput,
  isImageCardToolName,
  isImageDisplayToolTitle,
  isImageGenerationToolTitle,
} from "./imageAttachments.js";
import type {
  AcpMediaAttachment,
  AcpNormalizedUpdate,
  AcpToolCallDiff,
  AcpToolCallLocation,
} from "./types.js";

function mapToolStatus(
  status?: "pending" | "in_progress" | "completed" | "failed" | "cancelled",
): ToolCallStatus {
  if (!status || status === "pending") return "pending";
  if (status === "in_progress") return "running";
  if (status === "completed") return "done";
  if (status === "cancelled") return "cancelled";
  return "error";
}

function inferLarryToolName(
  title: string,
  toolKind?: string,
  hasDiffs?: boolean,
): string {
  if (hasDiffs) return "edit_file";
  if (isImageGenerationToolTitle(title, toolKind)) return "generate_image";
  if (isImageDisplayToolTitle(title, toolKind)) return "display_image";
  const k = (toolKind ?? "").toLowerCase();
  if (k === "execute" || k === "shell" || k === "command") return "run_shell";
  if (k === "read") return "read_file";
  if (k === "edit" || k === "write") return "edit_file";
  if (k === "search") return "search_text";
  const clean = title.trim();
  return clean || "cli_tool";
}

function baseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  return trimmed.split(/[\\/]/).pop() || trimmed;
}

function clipLabel(text: string, max = 44): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

export function formatAcpToolProgressText(
  toolName: string,
  title: string,
  args: JsonObject,
): string {
  const rawPath =
    typeof args.path === "string" && args.path.trim() ? baseName(args.path.trim()) : "";
  if (toolName === "read_file") {
    return rawPath ? `Reading ${clipLabel(rawPath, 36)}…` : "Reading file…";
  }
  if (toolName === "edit_file") {
    return rawPath ? `Editing ${clipLabel(rawPath, 36)}…` : "Editing file…";
  }
  if (toolName === "generate_image") {
    return "Generating image…";
  }
  if (toolName === "display_image") {
    return "Loading image…";
  }
  if (toolName === "search_text") {
    return "Searching…";
  }
  if (toolName === "run_shell") {
    const cmd =
      typeof args.command === "string" && args.command.trim()
        ? args.command.trim()
        : title.trim();
    return cmd && cmd !== "run_shell"
      ? `Running ${clipLabel(cmd, 38)}…`
      : "Running command…";
  }
  const cleanTitle = title.trim();
  return cleanTitle ? `Running ${clipLabel(cleanTitle, 38)}…` : "Running tool…";
}

function toJsonObject(value: unknown): JsonObject {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as JsonObject;
  }
  return {};
}

function mapPlanStepStatus(raw: string): PlanStepStatus {
  const s = raw.trim().toLowerCase();
  if (s === "completed" || s === "complete" || s === "done" || s === "success") {
    return "completed";
  }
  if (s === "in_progress" || s === "inprogress" || s === "running" || s === "active") {
    return "in_progress";
  }
  if (s === "cancelled" || s === "canceled" || s === "skipped" || s === "failed") {
    return "cancelled";
  }
  return "pending";
}

function toAttachmentPart(att: AcpMediaAttachment): AttachmentPart {
  return {
    type: "attachment",
    id: `att-${randomUUID()}`,
    kind:
      att.kind === "image"
        ? "image"
        : att.kind === "audio"
          ? "audio"
          : att.kind === "video"
            ? "video"
            : "file",
    uri: att.uri,
    mimeType: att.mimeType,
    ...(att.name ? { name: att.name } : {}),
    ...(att.sizeBytes !== undefined ? { sizeBytes: att.sizeBytes } : {}),
  };
}

function applyLocationsToArgs(
  argsObj: JsonObject,
  locations: readonly AcpToolCallLocation[] | undefined,
): JsonObject {
  if (!locations || locations.length === 0) return argsObj;
  const first = locations[0]!;
  const hasPath =
    typeof argsObj.path === "string" && argsObj.path.trim().length > 0;
  const next: JsonObject = { ...argsObj };
  if (!hasPath && first.path) {
    next.path = first.path;
  }
  if (first.line !== undefined && next.line === undefined) {
    next.line = first.line;
  }
  if (locations.length > 1 && next.locations === undefined) {
    next.locations = locations.map((loc) =>
      loc.line !== undefined ? { path: loc.path, line: loc.line } : { path: loc.path },
    );
  }
  return next;
}

export type AcpTurnMapperCallbacks = {
  onStreamEvent: (event: StreamEvent) => void;
  onMessagesMutated?: () => void;
  onContextUsage?: (usage: {
    usedTokens: number;
    limitTokens?: number;
    cachedTokens?: number;
    cacheWriteTokens?: number;
    inputTokens?: number;
    outputTokens?: number;
    costUsd?: number;
    costCurrency?: string;
  }) => void;
  onPlanUpdate?: (plan: SessionPlan) => void;
  onModeUpdate?: (modeId: string) => void;
  onConfigOptionUpdate?: (
    update: Extract<AcpNormalizedUpdate, { kind: "config_option_update" }>,
  ) => void;
  onSessionInfoUpdate?: (info: { title?: string; updatedAt?: number }) => void;
  initialPlan?: SessionPlan | null;
};

/**
 * Translates a single ACP turn's `AcpNormalizedUpdate` stream into Larry
 * `Message[]` (`AssistantMessage` + `ToolMessage`) and live `StreamEvent`s.
 */
const MAX_INLINE_TOOL_RESULT_CHARS = 65_536;

function clipInlineToolResult(text: string): string {
  if (text.length <= MAX_INLINE_TOOL_RESULT_CHARS) return text;
  return `${text.slice(0, MAX_INLINE_TOOL_RESULT_CHARS)}\n… [truncated for live preview]`;
}

export class AcpTurnEventMapper {
  private readonly callbacks: AcpTurnMapperCallbacks;
  private readonly messages: Message[];
  private currentUser: UserMessage | null = null;
  private currentAssistant: AssistantMessage | null = null;
  private currentPlan: SessionPlan | null = null;
  private readonly toolCallParts = new Map<string, ToolCallPart>();
  private readonly toolCallMessageIds = new Map<string, string>();
  private readonly toolCallStartMs = new Map<string, number>();
  private readonly toolCallTitles = new Map<string, string>();
  private readonly toolCallKinds = new Map<string, string>();
  private readonly toolMessages = new Map<string, ToolMessage>();
  private readonly emittedToolAttachmentUris = new Map<string, Set<string>>();
  private reasoningStartMs: number | null = null;
  private lastProgressText = "";
  private toolCallCount = 0;

  constructor(messages: Message[], callbacks: AcpTurnMapperCallbacks) {
    this.messages = messages;
    this.callbacks = callbacks;
    if (
      callbacks.initialPlan &&
      callbacks.initialPlan.status === "active" &&
      callbacks.initialPlan.createToolCallId.startsWith("acp-plan-")
    ) {
      this.currentPlan = callbacks.initialPlan;
    }
  }

  get totalToolCalls(): number {
    return this.toolCallCount;
  }

  get latestPlan(): SessionPlan | null {
    return this.currentPlan;
  }

  private emitProgress(text: string, toolName?: string): void {
    const trimmed = text.trim();
    if (!trimmed || trimmed === this.lastProgressText) return;
    this.lastProgressText = trimmed;
    this.callbacks.onStreamEvent({
      type: "progress",
      text: trimmed,
      ...(toolName ? { toolName } : {}),
    });
  }

  private ensureUserMessage(): UserMessage {
    if (!this.currentUser) {
      this.currentAssistant = null;
      this.reasoningStartMs = null;
      this.currentUser = {
        id: `msg-${randomUUID()}`,
        role: "user",
        createdAt: Date.now(),
        parts: [],
      };
      this.messages.push(this.currentUser);
    }
    return this.currentUser;
  }

  private ensureAssistantMessage(): AssistantMessage {
    this.currentUser = null;
    if (!this.currentAssistant) {
      this.currentAssistant = {
        id: `msg-${randomUUID()}`,
        role: "assistant",
        createdAt: Date.now(),
        parts: [],
      };
      this.messages.push(this.currentAssistant);
    }
    return this.currentAssistant;
  }

  private applyPlanUpdate(
    entries: readonly { content: string; status: string; priority?: string }[],
  ): void {
    this.currentUser = null;
    this.reasoningStartMs = null;
    const now = Date.now();
    const steps: PlanStep[] = entries.map((entry, idx) => ({
      id: `step-${idx + 1}`,
      title: entry.content,
      status: mapPlanStepStatus(entry.status),
    }));
    const status: PlanStatus =
      steps.length > 0 && steps.every((s) => s.status === "completed")
        ? "completed"
        : steps.length > 0 && steps.every((s) => s.status === "cancelled")
          ? "cancelled"
          : "active";

    let isNewPlan = false;
    if (!this.currentPlan) {
      isNewPlan = true;
      const createToolCallId = `acp-plan-${randomUUID()}`;
      this.currentPlan = {
        id: `plan-${randomUUID()}`,
        title: "Plan",
        status,
        steps,
        createdAt: now,
        updatedAt: now,
        createToolCallId,
      };

      const msg = this.ensureAssistantMessage();
      const argsObj: JsonObject = {
        title: this.currentPlan.title,
        steps: steps.map((s) => ({ title: s.title })),
      };
      const argsRaw = JSON.stringify(argsObj);
      const part: ToolCallPart = {
        type: "tool_call",
        id: createToolCallId,
        name: "create_plan",
        status: "done",
        arguments: argsObj,
        argumentsRaw: argsRaw,
      };
      msg.parts.push(part);
      const toolMsg: ToolMessage = {
        id: `tool-${randomUUID()}`,
        role: "tool",
        toolCallId: createToolCallId,
        createdAt: now,
        parts: [
          {
            type: "tool_result",
            toolCallId: createToolCallId,
            returnCode: 0,
            content: [],
          },
        ],
      };
      this.messages.push(toolMsg);
      this.currentAssistant = null;

      this.callbacks.onPlanUpdate?.(this.currentPlan);
      this.callbacks.onStreamEvent({
        type: "plan",
        plan: this.currentPlan,
      });
      this.callbacks.onStreamEvent({
        type: "tool_call",
        id: part.id,
        messageId: msg.id,
        name: part.name,
        arguments: part.arguments,
        argumentsRaw: part.argumentsRaw,
      });
      this.callbacks.onStreamEvent({
        type: "tool_finished",
        id: part.id,
        messageId: msg.id,
        name: part.name,
        toolCall: {
          name: part.name,
          status: "done",
          arguments: part.arguments,
          argumentsRaw: part.argumentsRaw,
        },
        toolResult: {
          returnCode: 0,
          content: [],
        },
      });
    } else {
      this.currentPlan = {
        ...this.currentPlan,
        status,
        steps,
        updatedAt: now,
      };
      this.callbacks.onPlanUpdate?.(this.currentPlan);
      this.callbacks.onStreamEvent({
        type: "plan",
        plan: this.currentPlan,
      });
    }

    if (!isNewPlan || steps.length > 0) {
      const activeStep = steps.find((s) => s.status === "in_progress");
      if (activeStep) {
        this.emitProgress(clipLabel(activeStep.title, 44));
      }
    }
    this.callbacks.onMessagesMutated?.();
  }

  private applySingleToolCall(params: {
    toolCallId: string;
    isCreate: boolean;
    title?: string;
    toolKind?: string;
    status?: "pending" | "in_progress" | "completed" | "failed" | "cancelled";
    rawInput?: AcpNormalizedUpdate extends never ? never : unknown;
    rawOutput?: unknown;
    textOutput?: string;
    diff?: AcpToolCallDiff;
    locations?: readonly AcpToolCallLocation[];
    attachments?: readonly AcpMediaAttachment[];
  }): void {
    const { diff } = params;
    const existingPart = this.toolCallParts.get(params.toolCallId);
    const ownerMsgId =
      existingPart !== undefined
        ? (this.toolCallMessageIds.get(params.toolCallId) ?? this.ensureAssistantMessage().id)
        : this.ensureAssistantMessage().id;

    const baseArgsObj: JsonObject = diff
      ? {
          path: diff.path,
          old_string: diff.oldText ?? "",
          new_string: diff.newText ?? "",
        }
      : params.rawInput !== undefined
        ? toJsonObject(params.rawInput)
        : existingPart
          ? existingPart.arguments
          : params.isCreate && params.title
            ? { title: params.title }
            : {};

    const argsObj = diff
      ? baseArgsObj
      : applyLocationsToArgs(baseArgsObj, params.locations);

    const mappedStatus = mapToolStatus(params.status);
    if (params.title !== undefined && params.title.trim()) {
      this.toolCallTitles.set(params.toolCallId, params.title);
    }
    if (params.toolKind !== undefined && params.toolKind.trim()) {
      this.toolCallKinds.set(params.toolCallId, params.toolKind);
    }
    const effectiveTitle = this.toolCallTitles.get(params.toolCallId) ?? params.title;
    const effectiveKind = this.toolCallKinds.get(params.toolCallId) ?? params.toolKind;

    if (!existingPart) {
      const msg = this.ensureAssistantMessage();
      const toolName = inferLarryToolName(
        effectiveTitle ?? "cli_tool",
        effectiveKind,
        Boolean(diff),
      );
      const argsRaw = JSON.stringify(argsObj);
      const part: ToolCallPart = {
        type: "tool_call",
        id: params.toolCallId,
        name: toolName,
        status: mappedStatus,
        arguments: argsObj,
        argumentsRaw: argsRaw,
      };
      msg.parts.push(part);
      this.toolCallParts.set(params.toolCallId, part);
      this.toolCallMessageIds.set(params.toolCallId, msg.id);
      this.toolCallStartMs.set(params.toolCallId, Date.now());
      this.toolCallCount += 1;

      this.callbacks.onStreamEvent({
        type: "tool_call",
        id: part.id,
        messageId: msg.id,
        name: part.name,
        arguments: part.arguments,
        argumentsRaw: part.argumentsRaw,
      });
      if (mappedStatus === "pending" || mappedStatus === "running") {
        this.emitProgress(
          formatAcpToolProgressText(
            part.name,
            effectiveTitle ?? part.name,
            part.arguments,
          ),
          part.name,
        );
      }
    } else {
      if (diff) {
        existingPart.name = "edit_file";
        existingPart.arguments = argsObj;
        existingPart.argumentsRaw = JSON.stringify(argsObj);
      } else {
        if (
          !isImageCardToolName(existingPart.name) &&
          (isImageGenerationToolTitle(effectiveTitle, effectiveKind) ||
            isImageDisplayToolTitle(effectiveTitle, effectiveKind))
        ) {
          existingPart.name = inferLarryToolName(
            effectiveTitle ?? "cli_tool",
            effectiveKind,
            false,
          );
        }
        if (params.rawInput !== undefined || (params.locations && params.locations.length > 0)) {
          existingPart.arguments = argsObj;
          existingPart.argumentsRaw = JSON.stringify(argsObj);
        }
      }
      if (params.status) {
        existingPart.status = mappedStatus;
      }
    }

    const activePart = this.toolCallParts.get(params.toolCallId)!;
    const isImageCardTool = isImageCardToolName(activePart.name);
    const effectiveAttachments: AcpMediaAttachment[] = [];
    if (params.attachments && params.attachments.length > 0) {
      appendUniqueAttachments(effectiveAttachments, params.attachments);
    }
    if (isImageCardTool) {
      if (params.locations && params.locations.length > 0) {
        appendUniqueAttachments(
          effectiveAttachments,
          extractImageAttachmentsFromLocations(params.locations),
        );
      }
      if (params.rawOutput !== undefined) {
        appendUniqueAttachments(
          effectiveAttachments,
          extractImageAttachmentsFromRawOutput(params.rawOutput, {
            ...(effectiveTitle ? { toolTitle: effectiveTitle } : {}),
            ...(effectiveKind ? { toolKind: effectiveKind } : {}),
            allowTextScan: true,
          }),
        );
      }
      if (params.textOutput) {
        appendUniqueAttachments(
          effectiveAttachments,
          extractImageAttachmentsFromRawOutput(params.textOutput, {
            ...(effectiveTitle ? { toolTitle: effectiveTitle } : {}),
            ...(effectiveKind ? { toolKind: effectiveKind } : {}),
            allowTextScan: true,
          }),
        );
      }
    }
    const isTerminal =
      params.status === "completed" ||
      params.status === "failed" ||
      params.status === "cancelled";
    const hasAttachments = effectiveAttachments.length > 0;

    if (isTerminal || params.textOutput || params.rawOutput !== undefined || hasAttachments) {
      const resultText =
        params.textOutput ??
        (typeof params.rawOutput === "string"
          ? params.rawOutput
          : params.rawOutput !== undefined
            ? JSON.stringify(params.rawOutput)
            : diff
              ? `Updated ${diff.path}`
              : "");
      const returnCode =
        params.status === "failed" ? 1 : params.status === "cancelled" ? 130 : 0;

      const newAttachments: AttachmentPart[] = [];
      if (effectiveAttachments.length > 0) {
        let seenUris = this.emittedToolAttachmentUris.get(params.toolCallId);
        if (!seenUris) {
          seenUris = new Set();
          this.emittedToolAttachmentUris.set(params.toolCallId, seenUris);
        }
        for (const att of effectiveAttachments) {
          const dedupeKey = attachmentDedupeKey(att) || att.uri;
          if (seenUris.has(dedupeKey)) continue;
          seenUris.add(dedupeKey);
          newAttachments.push(toAttachmentPart(att));
        }
      }

      let toolMsg = this.toolMessages.get(params.toolCallId);
      if (!toolMsg) {
        toolMsg = {
          id: `tool-${randomUUID()}`,
          role: "tool",
          toolCallId: params.toolCallId,
          createdAt: Date.now(),
          parts: [
            {
              type: "tool_result",
              toolCallId: params.toolCallId,
              returnCode,
              content: [
                ...(resultText ? [{ type: "text" as const, text: resultText }] : []),
                ...newAttachments,
              ],
            },
          ],
        };
        this.toolMessages.set(params.toolCallId, toolMsg);
        this.messages.push(toolMsg);
        // Start a fresh assistant message after tool results so conversation order stays clean.
        this.currentAssistant = null;
      } else {
        const resultPart = toolMsg.parts[0];
        if (resultPart && resultPart.type === "tool_result") {
          if (isTerminal || params.status) {
            resultPart.returnCode = returnCode;
          }
          if (resultText) {
            const firstContent = resultPart.content.find((c) => c.type === "text");
            if (firstContent && firstContent.type === "text") {
              firstContent.text =
                params.status === "in_progress"
                  ? `${firstContent.text}${resultText}`
                  : resultText;
            } else {
              resultPart.content.unshift({ type: "text", text: resultText });
            }
          }
          if (newAttachments.length > 0) {
            resultPart.content.push(...newAttachments);
          }
        }
      }

      // Surface media/resource attachments from non-image-card CLI tools directly as assistant
      // attachment parts (image-card tools like generate_image/display_image already render
      // their result attachments via DisplayImageCard, so duplicating them would show twice).
      if (newAttachments.length > 0 && !diff && !isImageCardTool) {
        const msg = this.ensureAssistantMessage();
        msg.parts.push(...newAttachments);
        for (const attPart of newAttachments) {
          this.callbacks.onStreamEvent({
            type: "attachment",
            messageId: msg.id,
            attachment: attPart,
          });
        }
      }

      const partAlreadyTerminal =
        activePart.status === "done" ||
        activePart.status === "error" ||
        activePart.status === "cancelled";
      const shouldEmitFinished =
        isTerminal || (isImageCardTool && newAttachments.length > 0 && partAlreadyTerminal);

      if (shouldEmitFinished) {
        const startedAt = this.toolCallStartMs.get(params.toolCallId);
        if (startedAt !== undefined && activePart.durationMs === undefined) {
          const elapsed = Date.now() - startedAt;
          if (elapsed > 0) activePart.durationMs = elapsed;
        }
        const finalStatus: "done" | "error" | "cancelled" =
          params.status === "failed" || activePart.status === "error"
            ? "error"
            : params.status === "cancelled" || activePart.status === "cancelled"
              ? "cancelled"
              : "done";
        const resultPart = toolMsg.parts[0];
        const effectiveReturnCode =
          resultPart && resultPart.type === "tool_result"
            ? resultPart.returnCode
            : returnCode;
        const inlineContent: Array<{ type: "text"; text: string } | AttachmentPart> = [];
        if (resultPart && resultPart.type === "tool_result") {
          for (const c of resultPart.content) {
            if (c.type === "text") {
              inlineContent.push({ type: "text", text: clipInlineToolResult(c.text) });
            } else if (c.type === "attachment") {
              inlineContent.push(c);
            }
          }
        }
        this.callbacks.onStreamEvent({
          type: "tool_finished",
          id: activePart.id,
          messageId: ownerMsgId,
          name: activePart.name,
          toolCall: {
            name: activePart.name,
            status: finalStatus,
            arguments: activePart.arguments,
            argumentsRaw: activePart.argumentsRaw,
            ...(activePart.durationMs !== undefined
              ? { durationMs: activePart.durationMs }
              : {}),
          },
          toolResult: {
            returnCode: effectiveReturnCode,
            content: inlineContent,
          },
        });
        if (isTerminal) {
          this.emitProgress("Thinking…");
        }
      }
    }
  }

  apply(update: AcpNormalizedUpdate): void {
    if (update.kind === "context_usage") {
      this.callbacks.onContextUsage?.({
        usedTokens: update.usedTokens,
        ...(update.limitTokens !== undefined ? { limitTokens: update.limitTokens } : {}),
        ...(update.cachedTokens !== undefined ? { cachedTokens: update.cachedTokens } : {}),
        ...(update.cacheWriteTokens !== undefined
          ? { cacheWriteTokens: update.cacheWriteTokens }
          : {}),
        ...(update.inputTokens !== undefined ? { inputTokens: update.inputTokens } : {}),
        ...(update.outputTokens !== undefined ? { outputTokens: update.outputTokens } : {}),
        ...(update.costUsd !== undefined ? { costUsd: update.costUsd } : {}),
        ...(update.costCurrency ? { costCurrency: update.costCurrency } : {}),
      });
      if (update.usedTokens > 0 || update.limitTokens !== undefined) {
        this.callbacks.onStreamEvent({
          type: "context_display",
          usedTokens: update.usedTokens,
          ...(update.limitTokens !== undefined ? { limitTokens: update.limitTokens } : {}),
          ...(update.cachedTokens !== undefined ? { cachedTokens: update.cachedTokens } : {}),
          ...(update.inputTokens !== undefined ? { inputTokens: update.inputTokens } : {}),
          source: "provider",
        });
      }
      return;
    }

    if (update.kind === "mode_update") {
      this.callbacks.onModeUpdate?.(update.modeId);
      return;
    }

    if (update.kind === "config_option_update") {
      this.callbacks.onConfigOptionUpdate?.(update);
      return;
    }

    if (update.kind === "session_info_update") {
      this.callbacks.onSessionInfoUpdate?.({
        ...(update.title ? { title: update.title } : {}),
        ...(update.updatedAt !== undefined ? { updatedAt: update.updatedAt } : {}),
      });
      return;
    }

    if (update.kind === "plan") {
      this.applyPlanUpdate(update.entries);
      return;
    }

    if (update.kind === "user_message_chunk") {
      if (!update.text && (!update.attachments || update.attachments.length === 0)) return;
      const msg = this.ensureUserMessage();
      if (update.text) {
        const last = msg.parts[msg.parts.length - 1];
        if (last && last.type === "text") {
          last.text += update.text;
        } else {
          msg.parts.push({ type: "text", text: update.text });
        }
      }
      if (update.attachments && update.attachments.length > 0) {
        for (const att of update.attachments) {
          msg.parts.push(toAttachmentPart(att));
        }
      }
      this.callbacks.onMessagesMutated?.();
      return;
    }

    if (update.kind === "thought_chunk") {
      if (!update.text) return;
      const msg = this.ensureAssistantMessage();
      const last = msg.parts[msg.parts.length - 1];
      if (last && last.type === "reasoning") {
        last.text += update.text;
        if (this.reasoningStartMs !== null) {
          const elapsed = Date.now() - this.reasoningStartMs;
          if (elapsed >= 500) {
            last.durationMs = elapsed;
          }
        }
      } else {
        this.reasoningStartMs = Date.now();
        const part: ReasoningPart = {
          type: "reasoning",
          text: update.text,
        };
        msg.parts.push(part);
      }
      this.emitProgress("Thinking…");
      this.callbacks.onStreamEvent({
        type: "reasoning_delta",
        text: update.text,
        messageId: msg.id,
      });
      this.callbacks.onMessagesMutated?.();
      return;
    }

    if (update.kind === "message_chunk") {
      const hasAttachments = Boolean(update.attachments && update.attachments.length > 0);
      if (!update.text && !hasAttachments) return;
      this.reasoningStartMs = null;
      this.lastProgressText = "";
      const msg = this.ensureAssistantMessage();
      if (update.text) {
        const last = msg.parts[msg.parts.length - 1];
        if (last && last.type === "text") {
          last.text += update.text;
        } else {
          const part: TextPart = {
            type: "text",
            text: update.text,
          };
          msg.parts.push(part);
        }
        this.callbacks.onStreamEvent({
          type: "text_delta",
          text: update.text,
          messageId: msg.id,
        });
      }
      if (update.attachments && update.attachments.length > 0) {
        for (const att of update.attachments) {
          const attPart = toAttachmentPart(att);
          msg.parts.push(attPart);
          this.callbacks.onStreamEvent({
            type: "attachment",
            messageId: msg.id,
            attachment: attPart,
          });
        }
      }
      this.callbacks.onMessagesMutated?.();
      return;
    }

    if (update.kind === "tool_call" || update.kind === "tool_call_update") {
      this.reasoningStartMs = null;
      const diffs = update.diffs;
      if (diffs && diffs.length > 1) {
        diffs.forEach((diffItem, idx) => {
          const id = idx === 0 ? update.toolCallId : `${update.toolCallId}::diff:${idx}`;
          this.applySingleToolCall({
            toolCallId: id,
            isCreate: update.kind === "tool_call",
            title: `Edit ${diffItem.path}`,
            toolKind: "edit",
            ...(update.status ? { status: update.status } : {}),
            diff: diffItem,
            ...(idx === 0 && update.locations ? { locations: update.locations } : {}),
            ...(idx === 0 && update.attachments ? { attachments: update.attachments } : {}),
          });
        });
      } else {
        this.applySingleToolCall({
          toolCallId: update.toolCallId,
          isCreate: update.kind === "tool_call",
          ...(update.title !== undefined ? { title: update.title } : {}),
          ...(update.toolKind !== undefined ? { toolKind: update.toolKind } : {}),
          ...(update.status !== undefined ? { status: update.status } : {}),
          ...(update.rawInput !== undefined ? { rawInput: update.rawInput } : {}),
          ...(update.rawOutput !== undefined ? { rawOutput: update.rawOutput } : {}),
          ...(update.textOutput !== undefined ? { textOutput: update.textOutput } : {}),
          ...(diffs?.[0] ? { diff: diffs[0] } : {}),
          ...(update.locations ? { locations: update.locations } : {}),
          ...(update.attachments ? { attachments: update.attachments } : {}),
        });
      }
      this.callbacks.onMessagesMutated?.();
    }
  }
}
