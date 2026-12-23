import type {
  OpenAiChatMessage,
  OpenAiContentPart,
} from "../../llm/types.js";
import {
  categorizeContextMessage,
  recordToolCallArguments,
} from "../contextMessageCategory.js";
import type {
  JsonObject,
  Message,
  MessagePart,
  ModelResponsePart,
  ToolResultContentPart,
  ToolCallPart,
  ToolResultPart,
} from "../../session/types.js";
import { ToolReturnCode } from "../../session/returnCodes.js";
import { parseToolArgumentsRaw } from "../../tools/validateToolArguments.js";
import { isVisionImageRef } from "../../tools/fileMeta.js";
import { isShellToolName } from "../../tools/shellToolName.js";
import {
  formatAttachmentImagePathHint,
  formatAttachmentWireStub,
} from "../attachmentWireText.js";
import { estimateTokensFromText } from "../estimateTokens.js";
import { formatTurnContextForWire } from "../turnContextWire.js";
import { DESKTOP_AX_SNAPSHOT_PART_ID } from "../../tools/computerUse/axSnapshot.js";
import { BROWSER_SNAPSHOT_PART_ID } from "../../tools/browser/types.js";
import {
  prepareUserTextForWire,
  type UserPromptCacheOptions,
} from "./userPromptCache.js";

export const REASONING_ONLY_ASSISTANT_CONTENT =
  "[Assistant response ended before producing a final answer]";
export const DEFAULT_MAX_DESKTOP_TOOL_IMAGES = 3;
export const DEFAULT_MAX_DESKTOP_AX_TABLES = 1;

const DESKTOP_IMAGE_TOOL_NAMES = new Set([
  "computer_screen",
  "computer_batch",
  "computer_mouse",
  "computer_keyboard",
  "computer_ui",
  "capture_app_window",
  "browser_snapshot",
  "browser_navigate",
  "browser_batch",
]);

export type MessagesToOpenAiOptions = {
  reasoningScope?: string;
  imageUrls?: boolean;
  toolRoleImages?: boolean;
  maxDesktopToolImages?: number;
  maxDesktopAxTables?: number;
  userPromptCache?: UserPromptCacheOptions;
  revivedAfterSummary?: boolean;
};

export type DesktopAxWireInflation = {
  rawAxTables: number;
  keptAxTables: number;
  foldedAxTables: number;
  rawAxChars: number;
  wireAxChars: number;
  rawAxTokens: number;
  wireAxTokens: number;
  savedAxTokens: number;
  totalWireTokens: number;
  axSharePct: number;
};

function textFromParts(parts: MessagePart[]): string {
  const context: string[] = [];
  const chunks: string[] = [];
  for (const part of parts) {
    if (part.type === "text") {
      if (part.id === "file_body" || part.id === "file_diff") continue;
      chunks.push(part.text);
    } else if (part.type === "attachment") {
      chunks.push(formatAttachmentWireStub(part));
    } else if (part.type === "hosted_tool") {
      chunks.push(`[Hosted ${part.name}: ${part.status}]`);
    } else if (part.type === "turn_context" && part.text.trim()) {
      context.push(formatTurnContextForWire(part));
    }
  }
  return [context.join("\n\n"), chunks.join("\n")]
    .filter((block) => block.length > 0)
    .join("\n\n");
}

function multimodalContentFromParts(
  messageId: string,
  parts: MessagePart[],
  options?: Pick<MessagesToOpenAiOptions, "userPromptCache" | "revivedAfterSummary">,
): OpenAiContentPart[] | null {
  const s3Images = parts.filter(
    (p): p is Extract<MessagePart, { type: "attachment" }> =>
      p.type === "attachment" &&
      p.kind === "image" &&
      !!p.s3?.url?.trim() &&
      isVisionImageRef(p.uri, p.mimeType),
  );
  if (s3Images.length === 0) return null;
  const s3Set = new Set<MessagePart>(s3Images);
  const textParts = parts.filter((p) => !s3Set.has(p));
  const rawText = textFromParts(textParts);
  const text = prepareUserTextForWire({
    messageId,
    text: rawText,
    ...(options?.userPromptCache ? { options: options.userPromptCache } : {}),
    ...(options?.revivedAfterSummary ? { revivedAfterSummary: true } : {}),
  });
  const imageHints = s3Images.map((p) => formatAttachmentImagePathHint(p));
  const body: OpenAiContentPart[] = [];
  const textBody = [text, ...imageHints].filter(Boolean).join("\n");
  if (textBody.length > 0) {
    body.push({ type: "text", text: textBody });
  }
  for (const part of s3Images) {
    body.push({
      type: "image_url",
      image_url: { url: part.s3!.url!.trim() },
    });
  }
  return body;
}

function reasoningFromParts(parts: MessagePart[], scope?: string): string {
  const chunks: string[] = [];
  for (const part of parts) {
    if (part.type === "reasoning" && part.text.length > 0 &&
        (scope === undefined || part.providerScope === scope)) {
      chunks.push(part.text);
    }
  }
  return chunks.join("");
}

function thinkingBlocksFromParts(
  parts: MessagePart[],
  scope?: string,
): JsonObject[] {
  const blocks: JsonObject[] = [];
  for (const part of parts) {
    if (
      part.type === "reasoning" &&
      Array.isArray(part.thinkingBlocks) &&
      part.thinkingBlocks.length > 0 &&
      (scope === undefined || part.providerScope === scope)
    ) {
      blocks.push(...part.thinkingBlocks);
    }
  }
  return blocks;
}

function toolResultText(part: ToolResultPart): string {
  const body = textFromParts(part.content);
  return body.length > 0 ? body : `returnCode=${part.returnCode}`;
}

function toolArgumentsForWire(
  tc: ToolCallPart,
): { raw: string; structured?: JsonObject } {
  const parsed = parseToolArgumentsRaw(tc.argumentsRaw);
  if (parsed.ok) {
    const trimmed = tc.argumentsRaw.trim();
    return {
      raw: trimmed.length > 0 ? trimmed : "{}",
      structured: parsed.value,
    };
  }
  if (tc.arguments && typeof tc.arguments === "object") {
    try {
      return {
        raw: JSON.stringify(tc.arguments),
        structured: tc.arguments as JsonObject,
      };
    } catch {
      return { raw: "{}", structured: {} };
    }
  }
  return { raw: "{}", structured: {} };
}

function toolCallsFromParts(
  parts: MessagePart[],
  reasoningScope?: string,
): OpenAiChatMessage["tool_calls"] {
  const calls: NonNullable<OpenAiChatMessage["tool_calls"]> = [];
  for (const part of parts) {
    if (part.type !== "tool_call") continue;
    const tc = part as ToolCallPart;
    const keepSignature =
      typeof tc.thoughtSignature === "string" &&
      tc.thoughtSignature.length > 0 &&
      (reasoningScope === undefined ||
        tc.thoughtSignatureScope === undefined ||
        tc.thoughtSignatureScope === reasoningScope);
    const wireArgs = toolArgumentsForWire(tc);
    const wireCall: NonNullable<OpenAiChatMessage["tool_calls"]>[number] = {
      id: tc.id,
      type: "function",
      function: {
        name: tc.name,
        arguments: wireArgs.raw,
      },
      ...(keepSignature ? { thoughtSignature: tc.thoughtSignature! } : {}),
    };
    if (wireArgs.structured) {
      recordToolCallArguments(wireCall, wireArgs.structured);
    }
    calls.push(wireCall);
  }
  return calls.length > 0 ? calls : undefined;
}

export function isCompactionMessage(message: Message): boolean {
  return (
    message.role === "system" &&
    message.parts.some((p) => p.type === "context_compaction")
  );
}

export function isClearMessage(message: Message): boolean {
  return (
    message.role === "system" &&
    message.parts.some((p) => p.type === "context_clear")
  );
}

export function isNewTaskMessage(message: Message): boolean {
  return (
    message.role === "system" &&
    message.parts.some((p) => p.type === "context_new_task")
  );
}

export function isBackgroundTaskNoticeMessage(message: Message): boolean {
  return (
    message.role === "system" &&
    message.parts.length > 0 &&
    message.parts.every(
      (p) =>
        p.type === "background_task_notice" ||
        p.type === "plugin_callback_notice",
    )
  );
}

export function findLatestModelWindowFloor(messages: Message[]): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]!;
    if (isClearMessage(message) || isNewTaskMessage(message)) return i;
  }
  return -1;
}

export function messagesAfterModelWindowFloor(messages: Message[]): Message[] {
  const floor = findLatestModelWindowFloor(messages);
  return floor >= 0 ? messages.slice(floor + 1) : messages;
}

function resolveUnderlyingToolName(tc: ToolCallPart): string {
  if (tc.name === "tool_call" && tc.arguments && typeof tc.arguments === "object") {
    const inner = (tc.arguments as Record<string, unknown>).name;
    if (typeof inner === "string" && inner.trim()) return inner.trim();
  }
  return tc.name;
}

function wireEligibleToolImages(
  resultPart: ToolResultPart,
): Extract<ToolResultContentPart, { type: "attachment" }>[] {
  return resultPart.content.filter(
    (p): p is Extract<ToolResultContentPart, { type: "attachment" }> =>
      p.type === "attachment" &&
      p.kind === "image" &&
      !!p.s3?.url?.trim() &&
      isVisionImageRef(p.uri, p.mimeType),
  );
}

function collectKeptDesktopImageCallIds(
  messages: Message[],
  underlyingToolByCallId: Map<string, string>,
  maxDesktopImages: number,
): Set<string> {
  const kept = new Set<string>();
  if (maxDesktopImages <= 0) return kept;
  for (let i = messages.length - 1; i >= 0 && kept.size < maxDesktopImages; i -= 1) {
    const message = messages[i]!;
    if (message.role !== "tool") continue;
    const underlying = underlyingToolByCallId.get(message.toolCallId);
    if (!underlying || !DESKTOP_IMAGE_TOOL_NAMES.has(underlying)) continue;
    const resultPart = message.parts.find(
      (p): p is ToolResultPart => p.type === "tool_result",
    );
    if (!resultPart) continue;
    if (wireEligibleToolImages(resultPart).length > 0) {
      kept.add(message.toolCallId);
    }
  }
  return kept;
}

function axSnapshotParts(
  resultPart: ToolResultPart,
): Extract<ToolResultContentPart, { type: "text" }>[] {
  return resultPart.content.filter(
    (p): p is Extract<ToolResultContentPart, { type: "text" }> =>
      p.type === "text" &&
      (p.id === DESKTOP_AX_SNAPSHOT_PART_ID || p.id === BROWSER_SNAPSHOT_PART_ID) &&
      p.text.length > 0,
  );
}

function foldedDesktopAxStub(maxDesktopAxTables: number): string {
  return `[Earlier single-window AX element table omitted from wire context to keep focus on the latest ${maxDesktopAxTables} frame(s)]`;
}

function collectKeptDesktopAxCallIds(
  messages: Message[],
  maxDesktopAxTables: number,
): Set<string> {
  const kept = new Set<string>();
  if (maxDesktopAxTables <= 0) return kept;
  for (let i = messages.length - 1; i >= 0 && kept.size < maxDesktopAxTables; i -= 1) {
    const message = messages[i]!;
    if (message.role !== "tool") continue;
    const resultPart = message.parts.find(
      (p): p is ToolResultPart => p.type === "tool_result",
    );
    if (!resultPart) continue;
    if (axSnapshotParts(resultPart).length > 0) {
      kept.add(message.toolCallId);
    }
  }
  return kept;
}

function resolveMaxDesktopAxTables(options?: Pick<MessagesToOpenAiOptions, "maxDesktopAxTables">): number {
  return typeof options?.maxDesktopAxTables === "number" &&
    Number.isFinite(options.maxDesktopAxTables)
    ? Math.max(0, Math.floor(options.maxDesktopAxTables))
    : DEFAULT_MAX_DESKTOP_AX_TABLES;
}

function applyDesktopAxFolding(
  resultPart: ToolResultPart,
  pruneAxTables: boolean,
  maxDesktopAxTables: number,
): ToolResultPart {
  if (!pruneAxTables) return resultPart;
  const stub = foldedDesktopAxStub(maxDesktopAxTables);
  return {
    ...resultPart,
    content: resultPart.content.map((p) =>
      p.type === "text" &&
      (p.id === DESKTOP_AX_SNAPSHOT_PART_ID || p.id === BROWSER_SNAPSHOT_PART_ID) &&
      p.text.length > 0
        ? { ...p, text: stub }
        : p,
    ),
  };
}

export function measureDesktopAxWireInflation(
  rawMessages: Message[],
  totalWireTokens: number,
  options?: Pick<MessagesToOpenAiOptions, "maxDesktopAxTables">,
): DesktopAxWireInflation {
  const maxDesktopAxTables = resolveMaxDesktopAxTables(options);
  const keptCallIds = collectKeptDesktopAxCallIds(rawMessages, maxDesktopAxTables);
  const stub = foldedDesktopAxStub(maxDesktopAxTables);
  const stubChars = stub.length;
  const stubTokens = estimateTokensFromText(stub);

  let rawAxTables = 0;
  let keptAxTables = 0;
  let foldedAxTables = 0;
  let rawAxChars = 0;
  let wireAxChars = 0;
  let rawAxTokens = 0;
  let wireAxTokens = 0;

  for (const message of rawMessages) {
    if (message.role !== "tool") continue;
    const resultPart = message.parts.find(
      (p): p is ToolResultPart => p.type === "tool_result",
    );
    if (!resultPart) continue;
    const parts = axSnapshotParts(resultPart);
    if (parts.length === 0) continue;
    const isKept = keptCallIds.has(message.toolCallId);
    for (const part of parts) {
      const chars = part.text.length;
      const tokens = estimateTokensFromText(part.text);
      rawAxTables += 1;
      rawAxChars += chars;
      rawAxTokens += tokens;
      if (isKept) {
        keptAxTables += 1;
        wireAxChars += chars;
        wireAxTokens += tokens;
      } else {
        foldedAxTables += 1;
        wireAxChars += stubChars;
        wireAxTokens += stubTokens;
      }
    }
  }

  const savedAxTokens = Math.max(0, rawAxTokens - wireAxTokens);
  const axSharePct = totalWireTokens > 0 ? (wireAxTokens / totalWireTokens) * 100 : 0;
  return {
    rawAxTables,
    keptAxTables,
    foldedAxTables,
    rawAxChars,
    wireAxChars,
    rawAxTokens,
    wireAxTokens,
    savedAxTokens,
    totalWireTokens,
    axSharePct,
  };
}

export function messagesToOpenAi(
  messages: Message[],
  options?: MessagesToOpenAiOptions,
): OpenAiChatMessage[] {
  const maxDesktopImages =
    typeof options?.maxDesktopToolImages === "number" &&
    Number.isFinite(options.maxDesktopToolImages)
      ? Math.max(0, Math.floor(options.maxDesktopToolImages))
      : DEFAULT_MAX_DESKTOP_TOOL_IMAGES;
  const maxDesktopAxTables = resolveMaxDesktopAxTables(options);
  const out: OpenAiChatMessage[] = [];
  const toolNameByCallId = new Map<string, string>();
  const underlyingToolByCallId = new Map<string, string>();
  const localShellCalls = new Map<string, ToolCallPart>();

  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const part of message.parts) {
      if (part.type !== "tool_call") continue;
      underlyingToolByCallId.set(part.id, resolveUnderlyingToolName(part));
    }
  }
  const keptDesktopImageCallIds =
    options?.toolRoleImages === true
      ? collectKeptDesktopImageCallIds(
          messages,
          underlyingToolByCallId,
          maxDesktopImages,
        )
      : new Set<string>();
  const keptDesktopAxCallIds = collectKeptDesktopAxCallIds(messages, maxDesktopAxTables);

  for (const message of messages) {
    if (
      isCompactionMessage(message) ||
      isClearMessage(message) ||
      isNewTaskMessage(message) ||
      isBackgroundTaskNoticeMessage(message)
    ) {
      continue;
    }

    if (message.role === "system" || message.role === "user") {
      const allowUserImages =
        message.role === "user" &&
        options?.imageUrls === true &&
        options?.revivedAfterSummary !== true;
      const multimodal = allowUserImages
        ? multimodalContentFromParts(message.id, message.parts, options)
        : null;
      const textContent = multimodal
        ? null
        : message.role === "user"
          ? prepareUserTextForWire({
              messageId: message.id,
              text: textFromParts(message.parts),
              ...(options?.userPromptCache ? { options: options.userPromptCache } : {}),
              ...(options?.revivedAfterSummary ? { revivedAfterSummary: true } : {}),
            })
          : textFromParts(message.parts);
      out.push({
        role: message.role,
        content: multimodal ?? textContent ?? "",
      });
      continue;
    }

    if (message.role === "assistant") {
      // EDG records its local shell calls under assistant.toolCallId for the
      // transcript and recovery. Only the original call came from the model.
      const localShellCall = message.toolCallId && message.parts.find(
        (part): part is ToolCallPart =>
          part.type === "tool_call" && part.id === message.toolCallId && isShellToolName(part.name),
      );
      if (localShellCall) {
        localShellCalls.set(localShellCall.id, localShellCall);
        continue;
      }
      const toolCalls = toolCallsFromParts(
        message.parts,
        options?.reasoningScope,
      );
      if (toolCalls) {
        for (const call of toolCalls) {
          toolNameByCallId.set(call.id, call.function.name);
        }
      }
      const text = textFromParts(message.parts);
      const reasoning = reasoningFromParts(message.parts, options?.reasoningScope);
      const thinkingBlocks = thinkingBlocksFromParts(
        message.parts,
        options?.reasoningScope,
      );
      const native = options?.reasoningScope
        ? message.parts.find((part): part is ModelResponsePart => part.type === "model_response"
          && part.providerScope === options.reasoningScope && part.status === "completed" && part.output.length > 0
          && part.contextReplayBlocked !== true)
        : undefined;
      if (
        !toolCalls &&
        !native &&
        text.trim().length === 0 &&
        reasoning.trim().length === 0 &&
        thinkingBlocks.length === 0
      ) {
        continue;
      }
      const wire: OpenAiChatMessage = {
        role: "assistant",
        content:
          text.trim().length > 0
            ? text
            : toolCalls
              ? null
              : REASONING_ONLY_ASSISTANT_CONTENT,
      };
      if (native) {
        const { type: _type, ...state } = native;
        wire.responsesOutput = state;
      }
      if (thinkingBlocks.length > 0) {
        wire.thinking_blocks = thinkingBlocks;
      }
      if (toolCalls) {
        wire.tool_calls = toolCalls;
        wire.reasoning_content = reasoning;
      } else if (reasoning.length > 0) {
        wire.reasoning_content = reasoning;
      }
      out.push(wire);
      continue;
    }

    const resultPart = message.parts.find(
      (p): p is ToolResultPart => p.type === "tool_result",
    );
    const localShellCall = localShellCalls.get(message.toolCallId);
    if (localShellCall) {
      if (!resultPart) continue;
      const output = toolResultText(resultPart);
      const command = JSON.stringify(localShellCall.arguments.command);
      const label = `Local shell follow-up ${command} (returnCode=${resultPart.returnCode})`;
      const previous = out.at(-1);
      if (previous?.role === "tool" && typeof previous.content === "string" &&
          previous.tool_call_id && toolNameByCallId.get(previous.tool_call_id) === localShellCall.name) {
        previous.content += `\n\n${label}:\n${output}`;
      } else {
        // A compacted window can begin after the original call.
        out.push(categorizeContextMessage({
          role: "user",
          content: `${label}. Recorded tool output for context:\n${JSON.stringify(output)}`,
        }, "toolActivity"));
      }
      continue;
    }
    const toolName = toolNameByCallId.get(message.toolCallId);
    const underlyingToolName = underlyingToolByCallId.get(message.toolCallId) ?? toolName;
    const eligibleImages =
      options?.toolRoleImages === true && resultPart
        ? wireEligibleToolImages(resultPart)
        : [];
    const isDesktopImageTool =
      underlyingToolName !== undefined &&
      DESKTOP_IMAGE_TOOL_NAMES.has(underlyingToolName);
    const prunedDesktopImages =
      isDesktopImageTool &&
      eligibleImages.length > 0 &&
      !keptDesktopImageCallIds.has(message.toolCallId);
    const wireImages = prunedDesktopImages ? [] : eligibleImages;
    const axParts = resultPart ? axSnapshotParts(resultPart) : [];
    const pruneAxTables = axParts.length > 0 && !keptDesktopAxCallIds.has(message.toolCallId);
    const wireResultPart = resultPart
      ? applyDesktopAxFolding(resultPart, pruneAxTables, maxDesktopAxTables)
      : undefined;
    const wire: OpenAiChatMessage = {
      role: "tool",
      tool_call_id: message.toolCallId,
      content: wireImages.length > 0 && wireResultPart
        ? [
            {
              type: "text" as const,
              text: toolResultText({
                ...wireResultPart,
                content: wireResultPart.content.filter(
                  (p) => !wireImages.some((w) => w === p),
                ),
              }),
            },
            ...wireImages.map((p): OpenAiContentPart => ({
              type: "image_url",
              image_url: { url: p.s3!.url!.trim() },
            })),
          ]
        : prunedDesktopImages && wireResultPart
        ? [
            toolResultText({
              ...wireResultPart,
              content: wireResultPart.content.filter(
                (p) => !eligibleImages.some((e) => e === p),
              ),
            }),
            ...eligibleImages.map(
              (p) =>
                `[Earlier desktop screenshot "${p.name || p.uri}" omitted from wire context to keep focus on the latest ${maxDesktopImages} frame(s)]`,
            ),
          ]
            .filter(Boolean)
            .join("\n")
        : wireResultPart
        ? toolResultText(wireResultPart)
        : "",
    };
    if (toolName === "read_skill" && resultPart?.returnCode === ToolReturnCode.Success) {
      categorizeContextMessage(wire, "skillPrompts");
    }
    out.push(wire);
  }

  return out;
}
