import { randomUUID } from "node:crypto";
import type { CocoRepository } from "./repository.js";
import { sanitizeTeamChatText } from "./teamChatSanitize.js";
import { nextEventSequence } from "./teammates.js";
import type {
  CocoTeamChatAskQuote,
  CocoTeamChatMessage,
  CocoTeamChatMessageKind,
  CocoTeamChatPeerMeta,
  CocoTeamChatPluginMeta,
  CocoTeamEvent,
  CocoTeamEventKind,
  CocoWorkResult,
} from "./types.js";
import type { JsonObject } from "../session/types.js";

const MAX_ARTIFACT_INLINE_CHARS = 1500;
const PROGRESS_DEDUP_WINDOW_MS = 3000;

export function recordTeamEvent(
  repository: CocoRepository,
  input: {
    id?: string | undefined;
    kind: CocoTeamEventKind;
    workId: string;
    workRevision: number;
    attemptId: string;
    at: number;
    from: string;
    to: string;
    payload: JsonObject;
    ackNote?: string | undefined;
  },
): { event: CocoTeamEvent; duplicate: boolean } {
  const eventId = input.id?.trim() || `ev-${randomUUID().slice(0, 12)}`;
  const existing = repository.get<CocoTeamEvent>("teamEvent", eventId);
  if (existing) return { event: existing, duplicate: true };
  const workEvents = repository.forWork<CocoTeamEvent>("teamEvent", input.workId);
  const sequence = nextEventSequence(workEvents, input.workId, input.attemptId);
  const event: CocoTeamEvent = {
    version: 1,
    id: eventId,
    kind: input.kind,
    workId: input.workId,
    workRevision: input.workRevision,
    attemptId: input.attemptId,
    sequence,
    at: input.at,
    from: input.from,
    to: input.to,
    payload: input.payload,
    ack: { at: input.at, ok: true, ...(input.ackNote ? { note: input.ackNote } : {}) },
  };
  repository.put("teamEvent", event);
  return { event, duplicate: false };
}

export function appendTeamChatMessage(
  repository: CocoRepository,
  input: {
    id?: string | undefined;
    at: number;
    kind: CocoTeamChatMessageKind;
    senderId: string;
    senderNameSnapshot: string;
    mentions?: { memberId: string; name: string }[] | undefined;
    peer?: CocoTeamChatPeerMeta | undefined;
    plugin?: CocoTeamChatPluginMeta | undefined;
    askQuote?: CocoTeamChatAskQuote | undefined;
    text: string;
    workId?: string | undefined;
    artifactRefs?: string[] | undefined;
    eventId?: string | undefined;
    sourceSessionId?: string | undefined;
    sourceMessageId?: string | undefined;
  },
): CocoTeamChatMessage | undefined {
  const text = input.kind === "user" || input.kind === "peer" ? input.text.trim() : sanitizeTeamChatText(input.text);
  if (!text) return undefined;
  const id = input.id?.trim() || `tcm-${randomUUID().slice(0, 12)}`;
  const existing = repository.get<CocoTeamChatMessage>("teamChatMessage", id);
  if (existing) return existing;
  if (input.kind === "progress" && input.workId) {
    const recent = repository.latestForWork<CocoTeamChatMessage>("teamChatMessage", input.workId);
    if (
      recent &&
      recent.kind === "progress" &&
      recent.senderId === input.senderId &&
      recent.text === text &&
      input.at - recent.at < PROGRESS_DEDUP_WINDOW_MS
    ) {
      return recent;
    }
  }
  const message: CocoTeamChatMessage = {
    id,
    at: input.at,
    kind: input.kind,
    senderId: input.senderId,
    senderNameSnapshot: input.senderNameSnapshot,
    text,
    ...(input.mentions?.length ? { mentions: input.mentions } : {}),
    ...(input.peer ? { peer: input.peer } : {}),
    ...(input.plugin ? { plugin: input.plugin } : {}),
    ...(input.askQuote ? { askQuote: input.askQuote } : {}),
    ...(input.workId ? { workId: input.workId } : {}),
    ...(input.artifactRefs?.length ? { artifactRefs: input.artifactRefs } : {}),
    ...(input.eventId ? { eventId: input.eventId } : {}),
    ...(input.sourceSessionId ? { sourceSessionId: input.sourceSessionId } : {}),
    ...(input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}),
  };
  repository.put("teamChatMessage", message);
  return message;
}

export function formatUpstreamArtifactsBrief(results: readonly CocoWorkResult[]): string {
  if (!results.length) return "";
  const lines: string[] = ["Upstream artifacts (use read_coco_artifact with ref to read full contents):"];
  for (const item of results.slice(0, 12)) {
    const trimmed = item.markdown.trim();
    const header = `- ref: \`${item.id}\` · title: ${item.title} (work ${item.workId}, rev ${item.revision})`;
    if (trimmed.length <= MAX_ARTIFACT_INLINE_CHARS) {
      lines.push(header, `  Summary:\n${trimmed.split("\n").map(line => `  > ${line}`).join("\n")}`);
    } else {
      const preview = `${trimmed.slice(0, 320).replace(/\s+/g, " ")}…`;
      lines.push(`${header} · ${trimmed.length} chars — preview: ${preview}`);
    }
  }
  return lines.join("\n");
}
