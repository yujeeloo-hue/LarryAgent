import type { JsonObject } from "../session/types.js";
import type { OpenAiChatMessage } from "../llm/types.js";
import type { ContextUsageCategory } from "../shared/contextUsageBreakdown.js";

export type SystemPrefixSlot =
  | "environment"
  | "identity"
  | "soul"
  | "user"
  | "rules"
  | "project"
  | "persona_memory"
  | "persona_roster"
  | "agent"
  | "subagent"
  | "skill_catalog"
  | "knowledge_catalog"
  | "collaborative"
  | "persona_scenario"
  | "plan_role"
  | "extra_system"
  | "hook_context";

export type OverlaySectionKind =
  | "plan"
  | "planDoc"
  | "bareReplyNudge"
  | "pendingPlanDraft"
  | "note"
  | "blackboard"
  | "skillReflectDigest"
  | "wireTrailingNote";

export type OverlaySection = {
  kind: OverlaySectionKind;
  text: string;
};

type OpenAiToolCall = NonNullable<OpenAiChatMessage["tool_calls"]>[number];

// Keep attribution local so it never enters a provider payload or a replay hash.
export const contextMessageCategories = new WeakMap<OpenAiChatMessage, ContextUsageCategory>();
export const systemPrefixSlots = new WeakMap<OpenAiChatMessage, SystemPrefixSlot>();
export const toolCallArgumentsMeta = new WeakMap<OpenAiToolCall, JsonObject>();
export const overlaySectionsMeta = new WeakMap<OpenAiChatMessage, OverlaySection[]>();
export const clippedWireMessages = new WeakSet<OpenAiChatMessage>();

export function categorizeContextMessage(
  message: OpenAiChatMessage,
  category: ContextUsageCategory,
): OpenAiChatMessage {
  contextMessageCategories.set(message, category);
  return message;
}

export function tagSystemPrefixMessage(
  message: OpenAiChatMessage,
  slot: SystemPrefixSlot,
  category?: ContextUsageCategory,
): OpenAiChatMessage {
  systemPrefixSlots.set(message, slot);
  if (category) {
    contextMessageCategories.set(message, category);
  }
  return message;
}

export function copyWireMessageMeta(
  source: OpenAiChatMessage,
  target: OpenAiChatMessage,
): OpenAiChatMessage {
  const category = contextMessageCategories.get(source);
  if (category) contextMessageCategories.set(target, category);
  const slot = systemPrefixSlots.get(source);
  if (slot) systemPrefixSlots.set(target, slot);
  const sections = overlaySectionsMeta.get(source);
  if (sections) overlaySectionsMeta.set(target, sections);
  if (clippedWireMessages.has(source)) clippedWireMessages.add(target);
  return target;
}

export function recordToolCallArguments(
  call: OpenAiToolCall,
  args: JsonObject,
): OpenAiToolCall {
  toolCallArgumentsMeta.set(call, args);
  return call;
}
