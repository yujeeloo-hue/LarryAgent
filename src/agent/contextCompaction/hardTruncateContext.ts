import type {
  OpenAiChatMessage,
  OpenAiContentPart,
  OpenAiToolDefinition,
} from "../../llm/types.js";
import type { JsonObject, JsonValue } from "../../session/types.js";
import { wrapWireOverlayBody } from "../../session/wireOverlay.js";
import {
  FILE_CONTENT_WIRE_STUB_TOOLS,
  stubFileContentArgsForWire,
  stubPatchArgsForWire,
} from "../../tools/fileWriteLimits.js";
import { FORCED_OFFER_TOOL_NAMES } from "../../tools/offerSet.js";
import { parseToolArgumentsRaw } from "../../tools/validateToolArguments.js";
import {
  categorizeContextMessage,
  clippedWireMessages,
  copyWireMessageMeta,
  overlaySectionsMeta,
  recordToolCallArguments,
  systemPrefixSlots,
  toolCallArgumentsMeta,
  type OverlaySection,
  type OverlaySectionKind,
  type SystemPrefixSlot,
} from "../contextMessageCategory.js";
import {
  estimateTokensForMessage,
  estimateTokensForMessages,
  estimateTokensForTools,
  estimateTokensFromText,
} from "../estimateTokens.js";
import { buildOverlaySections, ensureWireUserMessage } from "../turnHost/phaseOverlayWire.js";
import {
  ensurePlanPinOnWire,
  isPlanPinSatisfiedOnWire,
  type PlanPin,
  type PlanPinLevel,
} from "./planPin.js";
import { clipHeadTailWithinTokens, clipPrefixWithinTokens } from "./textBudgetClip.js";

type OpenAiToolCall = NonNullable<OpenAiChatMessage["tool_calls"]>[number];

const SUMMARY_PREFIX = "Previous conversation summary:";
const MAX_TOOL_DESC_SLIM_CHARS = 80;
const PRIORITY_ARG_KEYS = new Set([
  "path",
  "file",
  "output",
  "cwd",
  "command",
  "id",
  "name",
  "query",
  "pattern",
  "offset",
  "limit",
  "action",
  "op",
  "route",
  "status",
  "title",
  "mode",
  "batch_id",
]);

const CORE_ESSENTIAL_TOOLS = new Set<string>([
  "read_file",
  "write_file",
  "patch",
  "edit_file",
  "grep",
  "glob",
  "list_dir",
  "run_shell",
  "exec_command",
  "create_plan",
  "update_plan",
  "complete_plan",
  "submit_coco_result",
  "coco_job_input",
]);

const S3_SLOTS: readonly { slot: SystemPrefixSlot; stub: string }[] = [
  {
    slot: "skill_catalog",
    stub: "[Installed skills omitted due to context limit — use search_skills to find skills]",
  },
  {
    slot: "knowledge_catalog",
    stub: "[Knowledge base index omitted due to context limit — use search_knowledge]",
  },
  {
    slot: "persona_roster",
    stub: "[Team roster omitted due to context limit]",
  },
  {
    slot: "collaborative",
    stub: "[Collaborative branch notes omitted due to context limit]",
  },
];

const S2_SLOTS: readonly { slot: SystemPrefixSlot; softMax: number; hardMax: number; stub?: string }[] = [
  { slot: "hook_context", softMax: 1_000, hardMax: 256, stub: "[Hook context omitted due to context limit]" },
  { slot: "user", softMax: 800, hardMax: 256 },
  { slot: "persona_memory", softMax: 800, hardMax: 256 },
  { slot: "project", softMax: 600, hardMax: 256 },
  { slot: "persona_scenario", softMax: 600, hardMax: 180, stub: "[Scenario notes omitted due to context limit]" },
  { slot: "soul", softMax: 400, hardMax: 120, stub: "[SOUL omitted due to context limit]" },
  { slot: "identity", softMax: 256, hardMax: 80, stub: "[IDENTITY omitted due to context limit]" },
];

const S1_SLOTS: readonly { slot: SystemPrefixSlot; softMax: number; hardMax: number }[] = [
  { slot: "extra_system", softMax: 800, hardMax: 256 },
  { slot: "rules", softMax: 1_200, hardMax: 320 },
  { slot: "agent", softMax: 1_500, hardMax: 400 },
  { slot: "subagent", softMax: 1_500, hardMax: 400 },
];

const OVERLAY_SHED_ORDER: readonly { kind: OverlaySectionKind; softMax: number; hardMax: number }[] = [
  { kind: "skillReflectDigest", softMax: 600, hardMax: 0 },
  { kind: "blackboard", softMax: 400, hardMax: 0 },
  { kind: "wireTrailingNote", softMax: 800, hardMax: 256 },
  { kind: "note", softMax: 300, hardMax: 0 },
  { kind: "pendingPlanDraft", softMax: 250, hardMax: 100 },
  { kind: "planDoc", softMax: 200, hardMax: 80 },
  { kind: "plan", softMax: 150, hardMax: 80 },
  { kind: "bareReplyNudge", softMax: 120, hardMax: 80 },
];

export type HardTruncateTier =
  | "tier1_conversation"
  | "tier2_system_s3"
  | "tier2_system_s2"
  | "tier2_system_s1"
  | "tier2_system_s0"
  | "tier3_overlay"
  | "tier4_plan_pin"
  | "tier5a_tools_slim"
  | "tier5b_tools_demote"
  | "tier6_conversation_extreme";

export type HardTruncateWindowInput = {
  systemPrefix: OpenAiChatMessage[];
  conversation: OpenAiChatMessage[];
  phaseOverlay: OpenAiChatMessage[];
  tools: OpenAiToolDefinition[];
  hostedTools?: JsonObject[];
  planPin: PlanPin | null;
  totalBudgetTokens: number;
};

export type HardTruncateWindowResult = {
  messages: OpenAiChatMessage[];
  tools: OpenAiToolDefinition[];
  demotedToolNames: string[];
  truncated: boolean;
  tiersApplied: HardTruncateTier[];
  planPinLevel: PlanPinLevel;
  keptMessageCount: number;
  droppedMessageCount: number;
  keptTokens: number;
  finalTotalTokens: number;
};

function contentToText(content: OpenAiChatMessage["content"]): string {
  if (content == null) return "";
  if (typeof content === "string") return content;
  const chunks: string[] = [];
  for (const part of content) {
    if (part.type === "text") chunks.push(part.text);
  }
  return chunks.join("\n");
}

function cloneMessage(message: OpenAiChatMessage): OpenAiChatMessage {
  const cloned: OpenAiChatMessage = {
    ...message,
    ...(Array.isArray(message.content)
      ? { content: message.content.map((p) => (p.type === "image_url" ? { ...p, image_url: { ...p.image_url } } : { ...p })) }
      : {}),
    ...(message.tool_calls
      ? {
          tool_calls: message.tool_calls.map((call) => {
            const copy: OpenAiToolCall = {
              ...call,
              function: { ...call.function },
            };
            const structured = toolCallArgumentsMeta.get(call);
            if (structured) recordToolCallArguments(copy, structured);
            return copy;
          }),
        }
      : {}),
  };
  return copyWireMessageMeta(message, cloned);
}

function isSummaryMessage(message: OpenAiChatMessage | undefined): boolean {
  if (!message || message.role !== "system") return false;
  const text = contentToText(message.content);
  return text.startsWith(SUMMARY_PREFIX);
}

function deepCloneJson<T extends JsonValue>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function findLongestStringLocation(
  root: JsonObject,
): { holder: JsonObject | JsonValue[]; key: string | number; value: string } | null {
  let best: { holder: JsonObject | JsonValue[]; key: string | number; value: string } | null = null;
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        const item = node[i];
        if (typeof item === "string") {
          if (!best || item.length > best.value.length) {
            best = { holder: node, key: i, value: item };
          }
        } else if (item && typeof item === "object") {
          visit(item);
        }
      }
      return;
    }
    if (node && typeof node === "object") {
      const obj = node as JsonObject;
      for (const [key, val] of Object.entries(obj)) {
        if (typeof val === "string") {
          if (!best || val.length > best.value.length) {
            best = { holder: obj, key, value: val };
          }
        } else if (val && typeof val === "object") {
          visit(val);
        }
      }
    }
  };
  visit(root);
  return best;
}

function shrinkLongestArray(root: JsonObject): boolean {
  let best: { holder: JsonObject; key: string; value: JsonValue[] } | null = null;
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) {
        if (item && typeof item === "object") visit(item);
      }
      return;
    }
    if (node && typeof node === "object") {
      const obj = node as JsonObject;
      for (const [key, val] of Object.entries(obj)) {
        if (Array.isArray(val) && val.length > 3) {
          if (!best || val.length > best.value.length) {
            best = { holder: obj, key, value: val };
          }
        }
        if (val && typeof val === "object") visit(val);
      }
    }
  };
  visit(root);
  if (!best) return false;
  const target = best as { holder: JsonObject; key: string; value: JsonValue[] };
  const keepCount = Math.max(1, Math.floor(target.value.length / 2));
  const omitted = target.value.length - keepCount;
  target.holder[target.key] = [
    ...target.value.slice(0, keepCount),
    `[...${omitted} items omitted]`,
  ];
  return true;
}

/**
 * Compresses a tool call's arguments BEFORE JSON serialization by mutating a cloned
 * structured object and calling JSON.stringify at the end. Guarantees syntactically
 * valid JSON on every code path.
 */
export function compressToolCallArgumentsBeforeJson(
  call: OpenAiToolCall,
  maxTokens: number,
): OpenAiToolCall {
  const budget = Math.max(12, Math.floor(maxTokens));
  if (estimateTokensFromText(call.function.arguments) <= budget) {
    return call;
  }

  let structured = toolCallArgumentsMeta.get(call);
  if (!structured) {
    const parsed = parseToolArgumentsRaw(call.function.arguments);
    if (parsed.ok) {
      structured = parsed.value;
    }
  }

  if (!structured) {
    const rawBudget = Math.max(8, budget - 12);
    const clipped = clipPrefixWithinTokens(call.function.arguments, rawBudget);
    const wrapped: JsonObject = { _truncatedRaw: clipped.text };
    let raw = JSON.stringify(wrapped);
    if (estimateTokensFromText(raw) > budget) {
      raw = JSON.stringify({ _truncated: true });
    }
    const next: OpenAiToolCall = {
      ...call,
      function: { ...call.function, arguments: raw },
    };
    return recordToolCallArguments(next, JSON.parse(raw) as JsonObject);
  }

  let working: JsonObject = deepCloneJson(structured);

  // Use existing structured wire stubs for write_file / patch / write_plan_doc first.
  if (FILE_CONTENT_WIRE_STUB_TOOLS.has(call.function.name)) {
    if (call.function.name === "patch" && (typeof working.patch === "string" || typeof working.patch_text === "string")) {
      working = stubPatchArgsForWire(working) as JsonObject;
    } else if (typeof working.content === "string") {
      working = stubFileContentArgsForWire({
        path: working.path,
        content: working.content,
      }) as JsonObject;
    }
    const serialized = JSON.stringify(working);
    if (estimateTokensFromText(serialized) <= budget) {
      const next: OpenAiToolCall = {
        ...call,
        function: { ...call.function, arguments: serialized },
      };
      return recordToolCallArguments(next, working);
    }
  }

  // Iteratively shrink the largest string value or array before JSON.stringify.
  for (let step = 0; step < 32; step += 1) {
    const serialized = JSON.stringify(working);
    const currentTokens = estimateTokensFromText(serialized);
    if (currentTokens <= budget) {
      const next: OpenAiToolCall = {
        ...call,
        function: { ...call.function, arguments: serialized },
      };
      return recordToolCallArguments(next, working);
    }

    const longest = findLongestStringLocation(working);
    if (longest && longest.value.length > 32) {
      const valTokens = estimateTokensFromText(longest.value);
      const excess = currentTokens - budget;
      const nextValBudget = Math.max(8, Math.min(Math.floor(valTokens * 0.5), valTokens - excess));
      const clipped = clipHeadTailWithinTokens(longest.value, nextValBudget, {
        headRatio: 0.6,
        tailRatio: 0.4,
        marker: (omitted) => `…[+${omitted} chars]…`,
      });
      if (clipped.text.length < longest.value.length) {
        if (Array.isArray(longest.holder)) {
          longest.holder[longest.key as number] = clipped.text;
        } else {
          longest.holder[longest.key as string] = clipped.text;
        }
        continue;
      }
    }

    if (shrinkLongestArray(working)) {
      continue;
    }

    // Too many keys: keep priority/short keys and fold the rest into a count.
    const entries = Object.entries(working);
    if (entries.length > 2) {
      const scored = entries.sort(([ka, va], [kb, vb]) => {
        const pa = PRIORITY_ARG_KEYS.has(ka) ? 0 : 1;
        const pb = PRIORITY_ARG_KEYS.has(kb) ? 0 : 1;
        if (pa !== pb) return pa - pb;
        return JSON.stringify(va).length - JSON.stringify(vb).length;
      });
      const keepCount = Math.max(1, Math.floor(scored.length / 2));
      const reduced: JsonObject = {};
      for (const [k, v] of scored.slice(0, keepCount)) {
        reduced[k] = v;
      }
      reduced._truncatedKeys = scored.length - keepCount;
      working = reduced;
      continue;
    }

    break;
  }

  let finalObj: JsonObject = working;
  let finalRaw = JSON.stringify(finalObj);
  if (estimateTokensFromText(finalRaw) > budget) {
    finalObj = { _truncated: true };
    finalRaw = JSON.stringify(finalObj);
  }
  const next: OpenAiToolCall = {
    ...call,
    function: { ...call.function, arguments: finalRaw },
  };
  return recordToolCallArguments(next, finalObj);
}

function stripImagesFromContent(
  content: OpenAiChatMessage["content"],
  placeholder = "[Image omitted due to context limit]",
): { content: OpenAiChatMessage["content"]; changed: boolean } {
  if (!Array.isArray(content)) return { content, changed: false };
  let changed = false;
  const textChunks: string[] = [];
  for (const part of content) {
    if (part.type === "text") {
      if (part.text.length > 0) textChunks.push(part.text);
    } else if (part.type === "image_url") {
      changed = true;
      textChunks.push(placeholder);
    }
  }
  if (!changed) return { content, changed: false };
  return { content: textChunks.join("\n"), changed: true };
}

function replaceTextPreservingImages(
  content: OpenAiChatMessage["content"],
  nextText: string,
): OpenAiChatMessage["content"] {
  if (!Array.isArray(content)) return nextText;
  const images = content.filter(
    (part): part is Extract<OpenAiContentPart, { type: "image_url" }> =>
      part.type === "image_url",
  );
  if (images.length === 0) return nextText;
  return [
    ...(nextText.length > 0 ? [{ type: "text" as const, text: nextText }] : []),
    ...images,
  ];
}

function clipSummaryKeepingPrioritySections(text: string, maxTokens: number): string {
  if (estimateTokensFromText(text) <= maxTokens) return text;
  const priorityHeadings = new Set([
    "## active task",
    "## active state",
    "## blocked",
    "## remaining work",
    "## key decisions",
    "## pending user asks",
  ]);
  const lines = text.split(/\r?\n/);
  const blocks: Array<{ heading: string; lines: string[]; priority: number }> = [];
  let current: { heading: string; lines: string[]; priority: number } = {
    heading: "",
    lines: [],
    priority: 0,
  };
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^##\s+/.test(trimmed) || trimmed.startsWith("In-progress plan (")) {
      if (current.lines.length > 0) blocks.push(current);
      const lower = trimmed.toLowerCase();
      const priority =
        trimmed.startsWith("In-progress plan (")
          ? 0
          : priorityHeadings.has(lower)
            ? 1
            : 2;
      current = { heading: trimmed, lines: [line], priority };
    } else {
      current.lines.push(line);
    }
  }
  if (current.lines.length > 0) blocks.push(current);

  const nonLow = blocks.filter((b) => b.priority <= 1).map((b) => b.lines.join("\n")).join("\n\n");
  if (nonLow.length > 0 && estimateTokensFromText(nonLow) <= maxTokens) {
    return `${nonLow}\n\n[…earlier summary sections omitted due to context limit]`;
  }
  const source = nonLow.length > 0 ? nonLow : text;
  return clipHeadTailWithinTokens(source, maxTokens, {
    headRatio: 0.45,
    tailRatio: 0.55,
    marker: (omitted) => `\n…[summary truncated +${omitted} chars]…\n`,
  }).text;
}

type AtomicGroup = {
  messages: OpenAiChatMessage[];
  tokens: number;
};

function groupConversationAtoms(messages: OpenAiChatMessage[]): {
  groups: AtomicGroup[];
  droppedLeadingOrphans: number;
} {
  let idx = 0;
  let droppedLeadingOrphans = 0;
  while (idx < messages.length && messages[idx]!.role === "tool") {
    idx += 1;
    droppedLeadingOrphans += 1;
  }

  const groups: AtomicGroup[] = [];
  while (idx < messages.length) {
    const msg = messages[idx]!;
    if (msg.role === "assistant" && msg.tool_calls && msg.tool_calls.length > 0) {
      const expectedIds = new Set(msg.tool_calls.map((c) => c.id));
      const slice: OpenAiChatMessage[] = [msg];
      let j = idx + 1;
      while (j < messages.length && messages[j]!.role === "tool") {
        const toolMsg = messages[j]!;
        if (!toolMsg.tool_call_id || expectedIds.has(toolMsg.tool_call_id)) {
          slice.push(toolMsg);
        }
        j += 1;
      }
      const tokens = slice.reduce((sum, m) => sum + estimateTokensForMessage(m), 0);
      groups.push({ messages: slice, tokens });
      idx = j;
      continue;
    }
    if (msg.role === "tool") {
      // Unexpected mid-stream orphan tool without preceding assistant call: drop safely.
      droppedLeadingOrphans += 1;
      idx += 1;
      continue;
    }
    groups.push({
      messages: [msg],
      tokens: estimateTokensForMessage(msg),
    });
    idx += 1;
  }
  return { groups, droppedLeadingOrphans };
}

function stripHeavyNonTextPayloads(
  messages: OpenAiChatMessage[],
  targetBudget: number,
): { changed: boolean; tokens: number } {
  let changed = false;
  let total = messages.reduce((sum, m) => sum + estimateTokensForMessage(m), 0);
  if (total <= targetBudget) return { changed: false, tokens: total };

  // Pass 1: drop responsesOutput (falls back cleanly to standard wire replay)
  for (let i = 0; i < messages.length && total > targetBudget; i += 1) {
    const msg = messages[i]!;
    if (!msg.responsesOutput) continue;
    const before = estimateTokensForMessage(msg);
    const { responsesOutput: _native, ...visible } = msg;
    const next = copyWireMessageMeta(msg, visible);
    const after = estimateTokensForMessage(next);
    messages[i] = next;
    total = total - before + after;
    changed = true;
  }
  if (total <= targetBudget) return { changed, tokens: total };

  // Pass 2: strip historical thinking_blocks (whole blocks) & reasoning_content
  for (let i = 0; i < messages.length && total > targetBudget; i += 1) {
    const msg = messages[i]!;
    const hasReasoning = typeof msg.reasoning_content === "string" && msg.reasoning_content.length > 0;
    const hasBlocks = Array.isArray(msg.thinking_blocks) && msg.thinking_blocks.length > 0;
    if (!hasReasoning && !hasBlocks) continue;
    const before = estimateTokensForMessage(msg);
    const { thinking_blocks: _tb, reasoning_content: _rc, ...rest } = msg;
    const next = copyWireMessageMeta(
      msg,
      msg.role === "assistant" && msg.tool_calls?.length
        ? { ...rest, reasoning_content: "" }
        : rest,
    );
    const after = estimateTokensForMessage(next);
    messages[i] = next;
    total = total - before + after;
    changed = true;
  }
  if (total <= targetBudget) return { changed, tokens: total };

  // Pass 3: replace image_url parts from oldest to newest
  for (let i = 0; i < messages.length && total > targetBudget; i += 1) {
    const msg = messages[i]!;
    const stripped = stripImagesFromContent(msg.content);
    if (!stripped.changed) continue;
    const before = estimateTokensForMessage(msg);
    const next = copyWireMessageMeta(msg, { ...msg, content: stripped.content });
    const after = estimateTokensForMessage(next);
    messages[i] = next;
    total = total - before + after;
    changed = true;
  }

  return { changed, tokens: total };
}

function clipMessageBodyText(
  message: OpenAiChatMessage,
  targetMessageTokens: number,
  isSummary: boolean,
): { message: OpenAiChatMessage; tokens: number; changed: boolean } {
  const before = estimateTokensForMessage(message);
  if (before <= targetMessageTokens) {
    return { message, tokens: before, changed: false };
  }
  const body = contentToText(message.content);
  if (body.length === 0) {
    return { message, tokens: before, changed: false };
  }
  const withoutBody = estimateTokensForMessage({
    ...message,
    content: replaceTextPreservingImages(message.content, ""),
  });
  const bodyBudget = Math.max(16, targetMessageTokens - withoutBody);
  const nextText = isSummary
    ? clipSummaryKeepingPrioritySections(body, bodyBudget)
    : clipHeadTailWithinTokens(body, bodyBudget, {
        headRatio: 0.45,
        tailRatio: 0.45,
        marker: (omitted) => `\n…[hard-truncated +${omitted} chars]…\n`,
      }).text;
  if (nextText === body) {
    return { message, tokens: before, changed: false };
  }
  const next = copyWireMessageMeta(message, {
    ...message,
    content: replaceTextPreservingImages(message.content, nextText),
  });
  clippedWireMessages.add(next);
  return {
    message: next,
    tokens: estimateTokensForMessage(next),
    changed: true,
  };
}

function shrinkConversationBodiesAndArgs(
  messages: OpenAiChatMessage[],
  targetBudget: number,
): { changed: boolean; tokens: number } {
  let changed = false;
  let total = messages.reduce((sum, m) => sum + estimateTokensForMessage(m), 0);
  if (total <= targetBudget) return { changed: false, tokens: total };

  // Priority A: shrink largest `tool` messages first (never sacrifice assistant tool declarations first).
  const shrinkRole = (
    predicate: (m: OpenAiChatMessage, idx: number) => boolean,
    isSummaryMode = false,
  ): void => {
    for (let pass = 0; pass < 3 && total > targetBudget; pass += 1) {
      const candidates = messages
        .map((m, idx) => ({ idx, tokens: estimateTokensForMessage(m), bodyLen: contentToText(m.content).length }))
        .filter((item) => item.bodyLen > 48 && predicate(messages[item.idx]!, item.idx))
        .sort((a, b) => b.tokens - a.tokens);
      if (candidates.length === 0) break;
      let progressed = false;
      for (const item of candidates) {
        if (total <= targetBudget) break;
        const msg = messages[item.idx]!;
        const before = estimateTokensForMessage(msg);
        const excess = total - targetBudget;
        const floor = pass === 0 ? 128 : 32;
        const targetForMsg = Math.max(floor, before - excess);
        const res = clipMessageBodyText(msg, targetForMsg, isSummaryMode);
        if (res.changed && res.tokens < before) {
          messages[item.idx] = res.message;
          total = total - before + res.tokens;
          changed = true;
          progressed = true;
        }
      }
      if (!progressed) break;
    }
  };

  shrinkRole((m) => m.role === "tool");
  if (total <= targetBudget) return { changed, tokens: total };

  shrinkRole((m) => m.role === "user" || (m.role === "assistant" && !isSummaryMessage(m)));
  if (total <= targetBudget) return { changed, tokens: total };

  shrinkRole((m, idx) => idx === 0 && isSummaryMessage(m), true);
  if (total <= targetBudget) return { changed, tokens: total };

  // Priority B (last resort): compress tool_calls arguments BEFORE JSON serialization.
  const callHolders = messages
    .map((m, idx) => ({ idx, tokens: estimateTokensForMessage(m) }))
    .filter((item) => Boolean(messages[item.idx]!.tool_calls?.length))
    .sort((a, b) => b.tokens - a.tokens);

  for (const item of callHolders) {
    if (total <= targetBudget) break;
    const msg = messages[item.idx]!;
    const calls = msg.tool_calls;
    if (!calls || calls.length === 0) continue;
    const before = estimateTokensForMessage(msg);
    const excess = total - targetBudget;
    const argsTokensTotal = calls.reduce(
      (sum, c) => sum + estimateTokensFromText(c.function.arguments),
      0,
    );
    const desiredArgsTotal = Math.max(calls.length * 16, argsTokensTotal - excess);
    const perCallBudget = Math.max(16, Math.floor(desiredArgsTotal / calls.length));
    const nextCalls = calls.map((call) =>
      compressToolCallArgumentsBeforeJson(call, perCallBudget),
    );
    const nextMsg = copyWireMessageMeta(msg, { ...msg, tool_calls: nextCalls });
    const after = estimateTokensForMessage(nextMsg);
    if (after < before) {
      clippedWireMessages.add(nextMsg);
      messages[item.idx] = nextMsg;
      total = total - before + after;
      changed = true;
    }
  }

  return { changed, tokens: total };
}

function truncateConversationToBudget(
  conversation: OpenAiChatMessage[],
  budgetTokens: number,
  options?: { allowDropSummary?: boolean },
): {
  kept: OpenAiChatMessage[];
  truncated: boolean;
  droppedMessageCount: number;
  keptTokens: number;
} {
  const budget = Math.max(32, Math.floor(budgetTokens));
  if (conversation.length === 0) {
    return { kept: [], truncated: false, droppedMessageCount: 0, keptTokens: 0 };
  }

  const totalBefore = conversation.reduce((sum, m) => sum + estimateTokensForMessage(m), 0);
  const leadingOrphan = conversation[0]!.role === "tool";
  if (totalBefore <= budget && !leadingOrphan) {
    return {
      kept: conversation.map(cloneMessage),
      truncated: false,
      droppedMessageCount: 0,
      keptTokens: totalBefore,
    };
  }

  const hasSummary = isSummaryMessage(conversation[0]);
  const summaryMsg = hasSummary ? cloneMessage(conversation[0]!) : null;
  const rawSource = hasSummary ? conversation.slice(1) : conversation;
  const { groups, droppedLeadingOrphans } = groupConversationAtoms(rawSource);

  let droppedCount = droppedLeadingOrphans;
  const keptGroups: AtomicGroup[] = [];
  const summaryTokens = summaryMsg ? estimateTokensForMessage(summaryMsg) : 0;

  if (groups.length > 0) {
    // Always keep at least the newest atomic group; keep summary + as many recent groups as fit.
    let tailBudget = summaryMsg ? Math.max(0, budget - summaryTokens) : budget;
    let used = 0;
    let firstKeptGroup = groups.length;
    for (let i = groups.length - 1; i >= 0; i -= 1) {
      const g = groups[i]!;
      if (used + g.tokens > tailBudget && firstKeptGroup < groups.length) {
        break;
      }
      used += g.tokens;
      firstKeptGroup = i;
    }
    for (let i = 0; i < firstKeptGroup; i += 1) {
      droppedCount += groups[i]!.messages.length;
    }
    for (let i = firstKeptGroup; i < groups.length; i += 1) {
      keptGroups.push(groups[i]!);
    }
  }

  let working: OpenAiChatMessage[] = [
    ...(summaryMsg ? [summaryMsg] : []),
    ...keptGroups.flatMap((g) => g.messages.map(cloneMessage)),
  ];

  // Step 1b: strip heavy non-text payloads
  const payloadRes = stripHeavyNonTextPayloads(working, budget);
  let workingTokens = payloadRes.tokens;

  // Step 1c: clip largest tool/user/assistant/summary bodies & compress tool_calls args before JSON
  if (workingTokens > budget) {
    const bodyRes = shrinkConversationBodiesAndArgs(working, budget);
    workingTokens = bodyRes.tokens;
  }

  // Optional extreme fallback: drop summary or older kept groups if still over budget.
  if (workingTokens > budget && options?.allowDropSummary && hasSummary && working.length > 1 && isSummaryMessage(working[0])) {
    working = working.slice(1);
    droppedCount += 1;
    workingTokens = working.reduce((sum, m) => sum + estimateTokensForMessage(m), 0);
    if (workingTokens > budget) {
      const retry = shrinkConversationBodiesAndArgs(working, budget);
      workingTokens = retry.tokens;
    }
  }

  const truncated =
    droppedCount > 0 ||
    payloadRes.changed ||
    workingTokens < totalBefore ||
    working.some((m) => clippedWireMessages.has(m));

  return {
    kept: working,
    truncated,
    droppedMessageCount: droppedCount,
    keptTokens: workingTokens,
  };
}

function extractPreservedLines(text: string, patterns: RegExp[]): string[] {
  const kept: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (patterns.some((re) => re.test(line))) {
      kept.push(line);
    }
  }
  return kept;
}

function clipSystemMessageWithAnchors(
  message: OpenAiChatMessage,
  maxTokens: number,
  slot: SystemPrefixSlot,
): { message: OpenAiChatMessage; changed: boolean } {
  const text = contentToText(message.content);
  const currentTokens = estimateTokensFromText(text);
  if (currentTokens <= maxTokens) return { message, changed: false };

  let anchors: string[] = [];
  if (slot === "agent") {
    anchors = extractPreservedLines(text, [/^Workspace root\b/i]);
  } else if (slot === "subagent") {
    anchors = extractPreservedLines(text, [/^Workspace root\b/i, /\bresult\b.*\battachment\b.*\btable\b/i]);
  } else if (slot === "plan_role") {
    const lines = text.split(/\r?\n/);
    const routeStart = lines.findIndex((l) => /^##\s*FSM routes\b/i.test(l.trim()));
    if (routeStart >= 0) {
      let routeEnd = lines.length;
      for (let i = routeStart + 1; i < lines.length; i += 1) {
        if (/^##\s+/.test(lines[i]!.trim())) {
          routeEnd = i;
          break;
        }
      }
      anchors.push(...lines.slice(routeStart, routeEnd));
    }
    for (const line of lines) {
      if (/^Phase:\s/i.test(line.trim())) anchors.push(line);
    }
  }

  const anchorBlock = anchors.length > 0 ? `\n\n${anchors.join("\n")}` : "";
  const anchorTokens = anchorBlock ? estimateTokensFromText(anchorBlock) : 0;
  const bodyBudget = Math.max(32, maxTokens - anchorTokens);
  const clippedBody = clipHeadTailWithinTokens(text, bodyBudget, {
    headRatio: 0.7,
    tailRatio: 0.3,
    marker: (omitted) => `\n…[system prompt truncated +${omitted} chars]…\n`,
  }).text;

  const missingAnchor = anchors.some((line) => !clippedBody.includes(line));
  const nextText = missingAnchor && anchorBlock ? `${clippedBody}${anchorBlock}` : clippedBody;
  if (nextText === text) return { message, changed: false };

  const next = copyWireMessageMeta(message, { ...message, content: nextText });
  return { message: next, changed: true };
}

function shedSystemPrefixTier(
  systemPrefix: OpenAiChatMessage[],
  measureTotal: () => number,
  targetTotal: number,
  tier: "s3" | "s2" | "s1" | "s0",
): boolean {
  let changed = false;

  const findSlotIndices = (slot: SystemPrefixSlot): number[] => {
    const indices: number[] = [];
    for (let i = 0; i < systemPrefix.length; i += 1) {
      const tagged = systemPrefixSlots.get(systemPrefix[i]!);
      if (tagged === slot || (!tagged && slot === "extra_system")) {
        indices.push(i);
      }
    }
    return indices;
  };

  if (tier === "s3") {
    for (const entry of S3_SLOTS) {
      if (measureTotal() <= targetTotal) break;
      for (const idx of findSlotIndices(entry.slot)) {
        if (measureTotal() <= targetTotal) break;
        const msg = systemPrefix[idx]!;
        const before = estimateTokensForMessage(msg);
        const clipped = clipSystemMessageWithAnchors(msg, 300, entry.slot);
        if (clipped.changed) {
          systemPrefix[idx] = clipped.message;
          changed = true;
        }
        if (measureTotal() > targetTotal) {
          const stubTokens = estimateTokensFromText(entry.stub) + 4;
          if (stubTokens < before) {
            systemPrefix[idx] = copyWireMessageMeta(msg, { ...msg, content: entry.stub });
            changed = true;
          }
        }
      }
    }
    return changed;
  }

  if (tier === "s2") {
    for (const pass of ["soft", "hard"] as const) {
      for (const entry of S2_SLOTS) {
        if (measureTotal() <= targetTotal) break;
        for (const idx of findSlotIndices(entry.slot)) {
          if (measureTotal() <= targetTotal) break;
          const msg = systemPrefix[idx]!;
          const limit = pass === "soft" ? entry.softMax : entry.hardMax;
          if (pass === "hard" && entry.stub) {
            const before = estimateTokensForMessage(msg);
            if (estimateTokensFromText(entry.stub) + 4 < before) {
              systemPrefix[idx] = copyWireMessageMeta(msg, { ...msg, content: entry.stub });
              changed = true;
              continue;
            }
          }
          const clipped = clipSystemMessageWithAnchors(msg, limit, entry.slot);
          if (clipped.changed) {
            systemPrefix[idx] = clipped.message;
            changed = true;
          }
        }
      }
    }
    return changed;
  }

  if (tier === "s1") {
    for (const pass of ["soft", "hard"] as const) {
      for (const entry of S1_SLOTS) {
        if (measureTotal() <= targetTotal) break;
        for (const idx of findSlotIndices(entry.slot)) {
          if (measureTotal() <= targetTotal) break;
          const msg = systemPrefix[idx]!;
          const limit = pass === "soft" ? entry.softMax : entry.hardMax;
          const clipped = clipSystemMessageWithAnchors(msg, limit, entry.slot);
          if (clipped.changed) {
            systemPrefix[idx] = clipped.message;
            changed = true;
          }
        }
      }
    }
    return changed;
  }

  // S0: never drop environment or FSM routes; only tighten plan_role body if still extreme.
  for (const idx of findSlotIndices("plan_role")) {
    if (measureTotal() <= targetTotal) break;
    const msg = systemPrefix[idx]!;
    const clipped = clipSystemMessageWithAnchors(msg, 350, "plan_role");
    if (clipped.changed) {
      systemPrefix[idx] = clipped.message;
      changed = true;
    }
  }
  return changed;
}

function shedPhaseOverlay(
  overlayMsgs: OpenAiChatMessage[],
  measureTotal: () => number,
  targetTotal: number,
): boolean {
  if (overlayMsgs.length === 0 || measureTotal() <= targetTotal) return false;
  const original = overlayMsgs[0]!;
  const rawSections = overlaySectionsMeta.get(original);
  const sections: OverlaySection[] =
    rawSections && rawSections.length > 0
      ? rawSections.map((s) => ({ ...s }))
      : buildOverlaySections({ trailingOverlay: contentToText(original.content) });
  if (sections.length === 0) return false;

  const rebuild = (): void => {
    const joined = sections
      .map((s) => s.text.trim())
      .filter((t) => t.length > 0)
      .join("\n\n");
    if (!joined) {
      overlayMsgs.length = 0;
      return;
    }
    const next = categorizeContextMessage(
      { role: "user", content: wrapWireOverlayBody(joined) },
      "turnInjections",
    );
    overlaySectionsMeta.set(next, sections.filter((s) => s.text.trim().length > 0));
    overlayMsgs[0] = next;
  };

  let changed = false;
  for (const pass of ["soft", "hard"] as const) {
    for (const rule of OVERLAY_SHED_ORDER) {
      if (measureTotal() <= targetTotal) break;
      for (const section of sections) {
        if (measureTotal() <= targetTotal) break;
        if (section.kind !== rule.kind || !section.text.trim()) continue;
        const cap = pass === "soft" ? rule.softMax : rule.hardMax;
        if (cap === 0) {
          section.text = "";
          changed = true;
          rebuild();
          continue;
        }
        if (cap > 0 && estimateTokensFromText(section.text) > cap) {
          if (section.kind === "planDoc" && pass === "hard") {
            const pathLine = section.text.split(/\r?\n/).find((l) => /^Plan doc:/i.test(l.trim()));
            section.text = pathLine ?? clipPrefixWithinTokens(section.text, cap).text;
          } else {
            section.text = clipHeadTailWithinTokens(section.text, cap, {
              headRatio: 0.6,
              tailRatio: 0.4,
              marker: (omitted) => `\n…[overlay truncated +${omitted} chars]…\n`,
            }).text;
          }
          changed = true;
          rebuild();
        }
      }
    }
  }
  return changed;
}

function slimDescriptionText(raw: string): string {
  const withoutGuide = raw.replace(/\s*Guide:\s*read_knowledge\([^)]*\)\.?/gi, "").trim();
  const firstSentence = withoutGuide.split(/(?<=[.!?。！？])\s+|\r?\n/, 1)[0]?.trim() ?? withoutGuide;
  if (firstSentence.length <= MAX_TOOL_DESC_SLIM_CHARS) return firstSentence;
  return `${firstSentence.slice(0, MAX_TOOL_DESC_SLIM_CHARS - 1)}…`;
}

function stripSchemaDescriptions(schema: JsonValue): JsonValue {
  if (Array.isArray(schema)) {
    return schema.map(stripSchemaDescriptions);
  }
  if (!schema || typeof schema !== "object") {
    return schema;
  }
  const out: JsonObject = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === "description" || key === "examples" || key === "$comment") continue;
    out[key] = stripSchemaDescriptions(value);
  }
  return out;
}

/**
 * Tier 5a: Pure deterministic tool definition compression (no LLM).
 * Keeps every tool name and full JSON Schema structural constraints while stripping
 * verbose prose descriptions.
 */
export function slimToolDefinitions(
  tools: readonly OpenAiToolDefinition[],
): OpenAiToolDefinition[] {
  return tools.map((tool) => {
    const slimDesc = tool.function.description
      ? slimDescriptionText(tool.function.description)
      : undefined;
    const slimParams =
      tool.function.parameters && typeof tool.function.parameters === "object"
        ? (stripSchemaDescriptions(tool.function.parameters) as JsonObject)
        : tool.function.parameters;
    return {
      ...tool,
      function: {
        ...tool.function,
        ...(slimDesc ? { description: slimDesc } : {}),
        ...(slimParams !== undefined ? { parameters: slimParams } : {}),
      },
    };
  });
}

/**
 * Tier 5b: Dynamically demotes non-essential eager tools back to deferred bridge tools
 * while preserving forced meta/routing tools, core workspace tools, and every tool name
 * referenced in the surviving conversation history.
 */
export function demoteNonEssentialTools(
  tools: readonly OpenAiToolDefinition[],
  survivingConversation: readonly OpenAiChatMessage[],
): { kept: OpenAiToolDefinition[]; demotedNames: string[] } {
  const referencedInHistory = new Set<string>();
  for (const msg of survivingConversation) {
    for (const call of msg.tool_calls ?? []) {
      if (call.function.name) referencedInHistory.add(call.function.name);
    }
  }
  const kept: OpenAiToolDefinition[] = [];
  const demotedNames: string[] = [];
  for (const tool of tools) {
    const name = tool.function.name;
    if (
      FORCED_OFFER_TOOL_NAMES.has(name) ||
      CORE_ESSENTIAL_TOOLS.has(name) ||
      referencedInHistory.has(name)
    ) {
      kept.push(tool);
    } else {
      demotedNames.push(name);
    }
  }
  return { kept, demotedNames };
}

/**
 * Full-budget cascading hard-truncation across all 6 tiers:
 * Tier 1 (conversation within minConvReserve) ->
 * Tier 2 (systemPrefix S3 -> S2 -> S1 -> S0) ->
 * Tier 3 (phaseOverlay sections) ->
 * Tier 4 (planPin L0 -> L1 -> L2) ->
 * Tier 5 (tools 5a slim -> 5b demote) ->
 * Tier 6 (extreme conversation squeeze to strictly fit totalBudgetTokens).
 */
export function hardTruncateModelWindow(
  input: HardTruncateWindowInput,
): HardTruncateWindowResult {
  const totalBudget = Math.max(128, Math.floor(input.totalBudgetTokens));
  const systemPrefix = input.systemPrefix.map(cloneMessage);
  const overlayMsgs = input.phaseOverlay.map(cloneMessage);
  const hostedTools = input.hostedTools ?? [];
  let tools: OpenAiToolDefinition[] = [...input.tools];
  let demotedToolNames: string[] = [];
  let planPinLevel: PlanPinLevel = "full";
  let conversation = input.conversation.map(cloneMessage);
  let droppedMessageCount = 0;
  let truncated = false;
  const tiersApplied: HardTruncateTier[] = [];
  const markTier = (tier: HardTruncateTier): void => {
    if (!tiersApplied.includes(tier)) tiersApplied.push(tier);
  };

  const assembleCurrent = (): OpenAiChatMessage[] => {
    const withPin = ensurePlanPinOnWire(
      [...systemPrefix, ...conversation, ...overlayMsgs],
      systemPrefix.length,
      input.planPin,
      planPinLevel,
    );
    return ensureWireUserMessage(withPin);
  };

  const measureTotal = (): number => {
    const msgs = assembleCurrent();
    return (
      estimateTokensForMessages(msgs) +
      estimateTokensForTools([...tools, ...hostedTools])
    );
  };

  const initialTotal = measureTotal();
  if (initialTotal <= totalBudget && conversation[0]?.role !== "tool") {
    return {
      messages: assembleCurrent(),
      tools,
      demotedToolNames,
      truncated: false,
      tiersApplied,
      planPinLevel,
      keptMessageCount: conversation.length,
      droppedMessageCount: 0,
      keptTokens: conversation.reduce((sum, m) => sum + estimateTokensForMessage(m), 0),
      finalTotalTokens: initialTotal,
    };
  }

  // Compute minimum protected floor for conversation before shedding fixed overhead.
  const minConvReserve = Math.min(
    16_000,
    Math.max(Math.min(2_000, Math.floor(totalBudget * 0.5)), Math.floor(totalBudget * 0.25)),
  );
  const currentConvTokens = conversation.reduce((sum, m) => sum + estimateTokensForMessage(m), 0);
  const fixedOverhead = Math.max(0, initialTotal - currentConvTokens);
  const tier1ConvBudget = Math.max(minConvReserve, totalBudget - fixedOverhead);

  // Tier 1: Conversation within protected floor
  if (currentConvTokens > tier1ConvBudget || conversation[0]?.role === "tool") {
    const t1 = truncateConversationToBudget(conversation, tier1ConvBudget, {
      allowDropSummary: false,
    });
    if (t1.truncated) {
      conversation = t1.kept;
      droppedMessageCount += t1.droppedMessageCount;
      truncated = true;
      markTier("tier1_conversation");
    }
  }

  // Tier 2: SystemPrefix S3 -> S2 -> S1 -> S0
  if (measureTotal() > totalBudget) {
    if (shedSystemPrefixTier(systemPrefix, measureTotal, totalBudget, "s3")) {
      truncated = true;
      markTier("tier2_system_s3");
    }
  }
  if (measureTotal() > totalBudget) {
    if (shedSystemPrefixTier(systemPrefix, measureTotal, totalBudget, "s2")) {
      truncated = true;
      markTier("tier2_system_s2");
    }
  }
  if (measureTotal() > totalBudget) {
    if (shedSystemPrefixTier(systemPrefix, measureTotal, totalBudget, "s1")) {
      truncated = true;
      markTier("tier2_system_s1");
    }
  }

  // Tier 3: PhaseOverlay sections
  if (measureTotal() > totalBudget) {
    if (shedPhaseOverlay(overlayMsgs, measureTotal, totalBudget)) {
      truncated = true;
      markTier("tier3_overlay");
    }
  }

  // Tier 4: PlanPin L0 -> L1 -> L2
  if (measureTotal() > totalBudget && input.planPin) {
    const before = measureTotal();
    if (!isPlanPinSatisfiedOnWire([...systemPrefix, ...conversation, ...overlayMsgs], input.planPin, "full")) {
      planPinLevel = "compact";
      if (measureTotal() < before) {
        truncated = true;
        markTier("tier4_plan_pin");
      }
      if (measureTotal() > totalBudget) {
        const afterCompact = measureTotal();
        planPinLevel = "frontier";
        if (measureTotal() < afterCompact) {
          truncated = true;
          markTier("tier4_plan_pin");
        }
      }
    }
  }

  // Tier 5a: Pure deterministic tool schema/description slimming
  if (measureTotal() > totalBudget && tools.length > 0) {
    const before = estimateTokensForTools(tools);
    const slimmed = slimToolDefinitions(tools);
    const after = estimateTokensForTools(slimmed);
    if (after < before) {
      tools = slimmed;
      truncated = true;
      markTier("tier5a_tools_slim");
    }
  }

  // Tier 5b: Dynamically demote non-essential eager tools back to bridge deferred set
  if (measureTotal() > totalBudget && tools.length > 0) {
    const { kept, demotedNames } = demoteNonEssentialTools(tools, conversation);
    if (demotedNames.length > 0) {
      tools = kept;
      demotedToolNames = demotedNames;
      truncated = true;
      markTier("tier5b_tools_demote");
    }
  }

  // Tier 2 S0 (last-ditch system tightening, preserving environment + FSM routes)
  if (measureTotal() > totalBudget) {
    if (shedSystemPrefixTier(systemPrefix, measureTotal, totalBudget, "s0")) {
      truncated = true;
      markTier("tier2_system_s0");
    }
  }

  // Tier 6: Extreme conversation squeeze to strictly fit remaining total budget
  if (measureTotal() > totalBudget && conversation.length > 0) {
    const currentTotal = measureTotal();
    const convNow = conversation.reduce((sum, m) => sum + estimateTokensForMessage(m), 0);
    const fixedNow = Math.max(0, currentTotal - convNow);
    const remainingConvBudget = Math.max(32, totalBudget - fixedNow);
    const t6 = truncateConversationToBudget(conversation, remainingConvBudget, {
      allowDropSummary: true,
    });
    if (t6.truncated || t6.keptTokens < convNow) {
      conversation = t6.kept;
      droppedMessageCount += t6.droppedMessageCount;
      truncated = true;
      markTier("tier6_conversation_extreme");
    }
  }

  // Final strict convergence pass: if fixed systemPrefix overhead alone still exceeds
  // totalBudget on tiny windows, trim S2 -> S1 slots by the exact remaining excess
  // while preserving S0 anchors (environment, ## FSM routes, Phase, Workspace root).
  if (measureTotal() > totalBudget) {
    const trimOrder: SystemPrefixSlot[] = [
      ...S2_SLOTS.map((e) => e.slot),
      ...S1_SLOTS.map((e) => e.slot),
    ];
    for (const slot of trimOrder) {
      if (measureTotal() <= totalBudget) break;
      for (let i = 0; i < systemPrefix.length && measureTotal() > totalBudget; i += 1) {
        const msg = systemPrefix[i]!;
        const tagged = systemPrefixSlots.get(msg);
        if (tagged !== slot && !(tagged === undefined && slot === "extra_system")) continue;
        const msgTokens = estimateTokensForMessage(msg);
        if (msgTokens <= 32) continue;
        const excess = measureTotal() - totalBudget;
        const nextCap = Math.max(32, msgTokens - excess - 8);
        const clipped = clipSystemMessageWithAnchors(msg, nextCap, slot);
        if (clipped.changed) {
          systemPrefix[i] = clipped.message;
          truncated = true;
          markTier(S1_SLOTS.some((s) => s.slot === slot) ? "tier2_system_s1" : "tier2_system_s2");
        }
      }
    }
  }

  const finalMessages = assembleCurrent();
  const finalTotalTokens =
    estimateTokensForMessages(finalMessages) +
    estimateTokensForTools([...tools, ...hostedTools]);
  const keptTokens = conversation.reduce((sum, m) => sum + estimateTokensForMessage(m), 0);

  return {
    messages: finalMessages,
    tools,
    demotedToolNames,
    truncated,
    tiersApplied,
    planPinLevel,
    keptMessageCount: conversation.length,
    droppedMessageCount,
    keptTokens,
    finalTotalTokens,
  };
}
