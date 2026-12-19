import type { OpenAiChatMessage } from "../../llm/types.js";
import { wrapWireOverlayBody } from "../../session/wireOverlay.js";
import {
  categorizeContextMessage,
  overlaySectionsMeta,
  type OverlaySection,
  type OverlaySectionKind,
} from "../contextMessageCategory.js";

export function joinOverlayParts(
  ...parts: Array<string | undefined | null>
): string {
  return parts
    .map((part) => (typeof part === "string" ? part.trim() : ""))
    .filter((part) => part.length > 0)
    .join("\n\n");
}

function classifyOverlayBlock(block: string): OverlaySectionKind {
  const firstLine = block.split(/\r?\n/, 1)[0]?.trim() ?? "";
  if (/^Plan:\s*"/.test(firstLine) && /\nProgress:\s/.test(block)) {
    return "plan";
  }
  if (/^Plan doc:\s/.test(firstLine)) {
    return "planDoc";
  }
  if (/^Cover in the document:\s/.test(firstLine)) {
    return "pendingPlanDraft";
  }
  if (/^\[Blackboard\s*[—-]/.test(firstLine)) {
    return "blackboard";
  }
  if (
    /^\[Skill reflect/i.test(firstLine) ||
    /^##\s*Turn digest/i.test(firstLine) ||
    /^Turn summary:/i.test(firstLine)
  ) {
    return "skillReflectDigest";
  }
  return "note";
}

export function buildOverlaySections(input: {
  trailingOverlay?: string | null | undefined;
  bareReplyNudge?: string | null | undefined;
  wireTrailingNote?: string | null | undefined;
}): OverlaySection[] {
  const sections: OverlaySection[] = [];
  const trailing = typeof input.trailingOverlay === "string" ? input.trailingOverlay.trim() : "";
  if (trailing) {
    for (const chunk of trailing.split(/\n{2,}/)) {
      const text = chunk.trim();
      if (!text) continue;
      sections.push({ kind: classifyOverlayBlock(text), text });
    }
  }
  const nudge = typeof input.bareReplyNudge === "string" ? input.bareReplyNudge.trim() : "";
  if (nudge) {
    sections.push({ kind: "bareReplyNudge", text: nudge });
  }
  const note = typeof input.wireTrailingNote === "string" ? input.wireTrailingNote.trim() : "";
  if (note) {
    sections.push({ kind: "wireTrailingNote", text: note });
  }
  return sections;
}

export function phaseOverlayMessages(
  overlay: string | undefined | null,
  sections?: readonly OverlaySection[],
): OpenAiChatMessage[] {
  const text = typeof overlay === "string" ? overlay.trim() : "";
  if (!text) return [];
  const message = categorizeContextMessage(
    { role: "user", content: wrapWireOverlayBody(text) },
    "turnInjections",
  );
  const resolvedSections =
    sections && sections.length > 0
      ? [...sections]
      : buildOverlaySections({ trailingOverlay: text });
  if (resolvedSections.length > 0) {
    overlaySectionsMeta.set(message, resolvedSections);
  }
  return [message];
}

export function assembleModelFacingMessages(input: {
  systemPrefix: OpenAiChatMessage[];
  conversation: OpenAiChatMessage[];
  phaseOverlay?: string | null;
  phaseOverlaySections?: readonly OverlaySection[];
}): OpenAiChatMessage[] {
  return ensureWireUserMessage([
    ...input.systemPrefix,
    ...input.conversation,
    ...phaseOverlayMessages(input.phaseOverlay, input.phaseOverlaySections),
  ]);
}

export const NO_USER_WINDOW_PLACEHOLDER =
  "[Automatic placeholder, not from the user: this window has no user message yet — proceed per the system instructions.]";

export function ensureWireUserMessage(
  messages: OpenAiChatMessage[],
): OpenAiChatMessage[] {
  if (messages.some((message) => message.role === "user")) return messages;
  const at = messages.findIndex((message) => message.role !== "system");
  const index = at === -1 ? messages.length : at;
  return [
    ...messages.slice(0, index),
    categorizeContextMessage({ role: "user", content: NO_USER_WINDOW_PLACEHOLDER }, "turnInjections"),
    ...messages.slice(index),
  ];
}
