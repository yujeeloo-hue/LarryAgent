import type { MessagePart, Session, SessionMessageWindowInfo, SessionSummary } from "./types.js";

const PREFIX = "larryRemote.cache";
const SESSIONS_LIMIT = 80;
const SESSION_ENTRY_LIMIT = 6;
const SESSION_CHARS_LIMIT = 400_000;
const TRIM_MESSAGE_LIMIT = 60;
const TRIM_TEXT_CHARS = 8_000;
const TRIM_REASONING_CHARS = 2_000;
const TRIM_ARGS_CHARS = 4_000;
const TRIM_RESULT_CHARS = 4_000;

export const VIEW_CACHE_LIMITS = {
  sessions: SESSIONS_LIMIT,
  sessionEntries: SESSION_ENTRY_LIMIT,
  sessionChars: SESSION_CHARS_LIMIT,
  trimmedMessages: TRIM_MESSAGE_LIMIT,
} as const;

type StorageLike = {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

function storage(): StorageLike | null {
  try {
    const candidate = (globalThis as { localStorage?: StorageLike | null }).localStorage;
    return candidate ?? null;
  } catch {
    return null;
  }
}

const sessionsKey = (deviceId: string) => `${PREFIX}.sessions.${deviceId}`;
const workspacesKey = (deviceId: string) => `${PREFIX}.workspaces.${deviceId}`;
const indexKey = (deviceId: string) => `${PREFIX}.index.${deviceId}`;
const sessionKey = (deviceId: string, sessionId: string) => `${PREFIX}.session.${deviceId}.${sessionId}`;

function readJson<T>(key: string): T | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as T) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): boolean {
  const store = storage();
  if (!store) return false;
  try {
    store.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function removeKey(key: string): void {
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(key);
  } catch {
    return;
  }
}

function measure(value: unknown): number {
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function isSummary(value: unknown): value is SessionSummary {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.id === "string" &&
    row.id.length > 0 &&
    typeof row.title === "string" &&
    typeof row.updatedAt === "number"
  );
}

function compactSummary(summary: SessionSummary): SessionSummary {
  return {
    id: summary.id,
    title: summary.title,
    updatedAt: summary.updatedAt,
    status: summary.status,
    progressText: summary.progressText ?? "",
    type: summary.type,
    messageCount: summary.messageCount,
    workspaceId: summary.workspaceId,
    archived: summary.archived,
    archivedAt: summary.archivedAt,
    ...(summary.source ? { source: summary.source } : {}),
  };
}

export interface CachedWorkspace {
  id: string;
  name: string;
  path: string;
}

function isWorkspace(value: unknown): value is CachedWorkspace {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.id === "string" &&
    row.id.length > 0 &&
    typeof row.name === "string" &&
    row.name.length > 0 &&
    typeof row.path === "string"
  );
}

function compactWorkspace(workspace: CachedWorkspace): CachedWorkspace {
  return {
    id: workspace.id,
    name: workspace.name,
    path: workspace.path,
  };
}

export function readCachedWorkspaces(deviceId: string): CachedWorkspace[] | null {
  const payload = readJson<{ list?: unknown }>(workspacesKey(deviceId));
  if (!payload || !Array.isArray(payload.list)) return null;
  const list = payload.list.filter(isWorkspace).map(compactWorkspace);
  return list.length > 0 ? list : null;
}

export function writeCachedWorkspaces(deviceId: string, list: readonly CachedWorkspace[]): void {
  writeJson(workspacesKey(deviceId), {
    savedAt: Date.now(),
    list: list.filter(isWorkspace).map(compactWorkspace),
  });
}

export function readCachedSessions(deviceId: string): SessionSummary[] | null {
  const payload = readJson<{ list?: unknown }>(sessionsKey(deviceId));
  if (!payload || !Array.isArray(payload.list)) return null;
  const list = payload.list.filter(isSummary).map(compactSummary);
  return list.length > 0 ? list : null;
}

export function writeCachedSessions(deviceId: string, list: SessionSummary[]): void {
  writeJson(sessionsKey(deviceId), {
    savedAt: Date.now(),
    list: list.slice(0, SESSIONS_LIMIT).map(compactSummary),
  });
}

export interface CachedSessionEntry {
  session: Session;
  window: SessionMessageWindowInfo | null;
  trimmed: boolean;
}

function sanitizeWindow(value: unknown): SessionMessageWindowInfo | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (typeof row.hasMore !== "boolean") return null;
  const firstMessageId =
    typeof row.firstMessageId === "string" && row.firstMessageId.length > 0
      ? row.firstMessageId
      : null;
  const remainingTurns =
    typeof row.remainingTurns === "number" &&
    Number.isFinite(row.remainingTurns) &&
    row.remainingTurns >= 0
      ? Math.floor(row.remainingTurns)
      : 0;
  return { firstMessageId, hasMore: row.hasMore, remainingTurns };
}

export function readCachedSessionEntry(deviceId: string, sessionId: string): CachedSessionEntry | null {
  const payload = readJson<{ session?: unknown; window?: unknown; trimmed?: unknown }>(sessionKey(deviceId, sessionId));
  const session = payload?.session;
  if (!session || typeof session !== "object") return null;
  const candidate = session as Session;
  if (candidate.id !== sessionId) return null;
  if (!Array.isArray(candidate.messages)) return null;
  const trimmed = payload?.trimmed === true;
  return {
    session: candidate,
    window: trimmed ? null : sanitizeWindow(payload?.window),
    trimmed,
  };
}

export function readCachedSession(deviceId: string, sessionId: string): Session | null {
  return readCachedSessionEntry(deviceId, sessionId)?.session ?? null;
}

export function writeCachedSession(
  deviceId: string,
  session: Session,
  window: SessionMessageWindowInfo | null = null,
): void {
  if (!session?.id) return;
  const key = sessionKey(deviceId, session.id);
  const payload = sessionPayload(session);
  const index = readJson<Record<string, number>>(indexKey(deviceId)) ?? {};
  const body = {
    savedAt: Date.now(),
    trimmed: payload.trimmed,
    window: payload.trimmed ? null : sanitizeWindow(window),
    session: payload.session,
  };
  if (!writeJson(key, body)) {
    evict(deviceId, index, session.id, 1);
    if (!writeJson(key, body)) return;
  }
  index[session.id] = Date.now();
  prune(deviceId, index, session.id);
}

export function dropCachedSession(deviceId: string, sessionId: string): void {
  removeKey(sessionKey(deviceId, sessionId));
  const index = readJson<Record<string, number>>(indexKey(deviceId));
  if (!index || !(sessionId in index)) return;
  delete index[sessionId];
  writeJson(indexKey(deviceId), index);
}

export function clearViewCache(): void {
  const store = storage();
  if (!store) return;
  const keys: string[] = [];
  try {
    for (let i = 0; i < store.length; i += 1) {
      const key = store.key(i);
      if (key && key.startsWith(PREFIX)) keys.push(key);
    }
  } catch {
    return;
  }
  for (const key of keys) removeKey(key);
}

function sessionPayload(session: Session): { session: Session; trimmed: boolean } {
  if (measure(session) <= SESSION_CHARS_LIMIT) return { session, trimmed: false };
  return { session: trimSession(session), trimmed: true };
}

function clip(value: unknown, limit: number): unknown {
  return typeof value === "string" && value.length > limit ? `${value.slice(0, limit)}…` : value;
}

function trimSession(session: Session): Session {
  const trimmed: Session = {
    ...session,
    messages: session.messages.slice(-TRIM_MESSAGE_LIMIT).map((message) => ({
      ...message,
      parts: message.parts.map(trimPart),
    })),
  };
  if (session.pendingUserAsk) {
    const ask = { ...session.pendingUserAsk };
    delete (ask as { handoffQrPng?: string }).handoffQrPng;
    trimmed.pendingUserAsk = ask;
  }
  return trimmed;
}

function trimPart(part: MessagePart): MessagePart {
  const copy: Record<string, unknown> = { ...(part as unknown as Record<string, unknown>) };
  switch (copy.type) {
    case "text":
      copy.text = clip(copy.text, TRIM_TEXT_CHARS);
      break;
    case "reasoning":
      copy.text = clip(copy.text, TRIM_REASONING_CHARS);
      break;
    case "tool_call":
      copy.argumentsRaw = clip(copy.argumentsRaw, TRIM_ARGS_CHARS);
      if (measure(copy.arguments) > TRIM_ARGS_CHARS) copy.arguments = {};
      break;
    case "tool_result":
      copy.content = trimContent(copy.content);
      break;
    default:
      break;
  }
  return copy as unknown as MessagePart;
}

function trimContent(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((item) => {
    if (!item || typeof item !== "object") return item;
    const copy: Record<string, unknown> = { ...(item as Record<string, unknown>) };
    for (const field of ["text", "content"]) {
      if (typeof copy[field] === "string") copy[field] = clip(copy[field], TRIM_RESULT_CHARS);
    }
    if (typeof copy.data === "string") copy.data = "";
    return copy;
  });
}

function orderedIds(index: Record<string, number>): string[] {
  return Object.keys(index).sort((a, b) => (index[a] ?? 0) - (index[b] ?? 0));
}

function evict(deviceId: string, index: Record<string, number>, keepId: string, count: number): void {
  const victims = orderedIds(index).filter((id) => id !== keepId).slice(0, count);
  if (victims.length === 0) return;
  for (const id of victims) {
    removeKey(sessionKey(deviceId, id));
    delete index[id];
  }
  writeJson(indexKey(deviceId), index);
}

function prune(deviceId: string, index: Record<string, number>, keepId: string): void {
  const others = orderedIds(index).filter((id) => id !== keepId).reverse();
  const stale = others.slice(Math.max(0, SESSION_ENTRY_LIMIT - 1));
  for (const id of stale) {
    removeKey(sessionKey(deviceId, id));
    delete index[id];
  }
  writeJson(indexKey(deviceId), index);
}
