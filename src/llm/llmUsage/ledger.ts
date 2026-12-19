/**
 * In-memory token accounting for every LLM request JellyBot makes.
 *
 * Two numbers per session, on purpose:
 *  - `live`     : estimated tokens/second for the running stream. Providers only
 *                 report usage at the end of a stream, so this is counted from
 *                 the deltas themselves (BPE) over a short sliding window.
 *  - `totals`   : provider-reported token counters per request and per turn.
 *                 Requests whose provider never sent usage fall back to the delta
 *                 estimate and are flagged `estimated`, so authoritative and
 *                 estimated numbers are never mixed silently.
 *
 * Subagent sessions are recorded twice: as their own detail entry and rolled
 * into the parent session's turn/total, because a subagent only ever runs
 * inside a parent turn.
 *
 * Everything is process-lifetime (no DB writes); the ledger is meant to answer
 * "how fast is this session going right now" and "what did this run cost".
 */
import { countTokens } from "gpt-tokenizer";

import { costOfTokens, pricingForModel } from "./pricing.js";

const WINDOW_MS = 3_000;
const MIN_SPAN_MS = 500;
const ACTIVE_MS = 1_500;
const EMIT_INTERVAL_MS = 400;
const FALLBACK_TOKENS_PER_CHAR = 0.3;
const MAX_SAMPLES = 4_000;

export type LlmUsageTotals = {
  requests: number;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  /** USD estimate; null when the model has no known price. */
  costUsd: number | null;
  /** True when at least one included request had no provider usage. */
  estimated: boolean;
};

export type LlmLiveRate = {
  /** Estimated output tokens per second over the sliding window. */
  tokensPerSecond: number;
  charactersPerSecond: number;
  /** False once the stream has been quiet for a moment. */
  active: boolean;
  windowMs: number;
  /** Live numbers are always derived from deltas, never provider usage. */
  estimated: true;
  updatedAt: number;
};

export type LlmAgentUsage = {
  sessionId: string;
  subagentId?: string;
  live: LlmLiveRate;
  lastRequest: LlmUsageTotals | null;
  /** Since the current/most recent turn started (includes subagents). */
  turn: LlmUsageTotals;
  /** Process-lifetime totals for this session's own requests. */
  totals: LlmUsageTotals;
  updatedAt: number;
};

export type LlmSessionUsage = LlmAgentUsage & {
  /** Per-subagent detail, already included in `turn` and `total`. */
  children: LlmAgentUsage[];
  /** `totals` plus every child's totals. */
  total: LlmUsageTotals;
};

export type LlmUsageSnapshot = {
  sessions: LlmSessionUsage[];
  global: LlmUsageTotals;
  updatedAt: number;
};

type Mutable = {
  requests: number;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  estimatedRequests: number;
  costUsd: number;
  costUnknownRequests: number;
};

type DeltaSample = { at: number; tokens: number; characters: number };

type SessionState = {
  sessionId: string;
  subagentId?: string;
  parentSessionId?: string;
  self: Mutable;
  turn: Mutable;
  lastRequest: Mutable | null;
  children: Map<string, SessionState>;
  samples: DeltaSample[];
  lastDeltaAt: number;
  turnStartedAt: number;
  updatedAt: number;
};

type RequestProviderUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
  costUsd?: number;
  reported: boolean;
};

type RequestEntry = {
  requestId: string;
  sessionId: string;
  parentSessionId?: string;
  subagentId?: string;
  model?: string;
  startedAt: number;
  sealed: boolean;
  provider: RequestProviderUsage;
  estimatedCompletionTokens: number;
  estimatedCharacters: number;
  /** What is currently counted in the aggregates for this request. */
  applied: Mutable;
};

const sessions = new Map<string, SessionState>();
const requests = new Map<string, RequestEntry>();
const listeners = new Set<() => void>();
let globalTotals: Mutable = emptyMutable();
let emitTimer: ReturnType<typeof setTimeout> | undefined;
let liveExpiryTimer: ReturnType<typeof setTimeout> | undefined;
let lastEmitAt = 0;

function emptyMutable(): Mutable {
  return {
    requests: 0,
    promptTokens: 0,
    completionTokens: 0,
    cachedTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
    estimatedRequests: 0,
    costUsd: 0,
    costUnknownRequests: 0,
  };
}

function cloneMutable(value: Mutable): Mutable {
  return { ...value };
}

function addMutable(target: Mutable, source: Mutable, sign: 1 | -1): void {
  target.requests += sign * source.requests;
  target.promptTokens += sign * source.promptTokens;
  target.completionTokens += sign * source.completionTokens;
  target.cachedTokens += sign * source.cachedTokens;
  target.cacheWriteTokens += sign * source.cacheWriteTokens;
  target.totalTokens += sign * source.totalTokens;
  target.estimatedRequests += sign * source.estimatedRequests;
  target.costUsd += sign * source.costUsd;
  target.costUnknownRequests += sign * source.costUnknownRequests;
}

function toTotals(value: Mutable): LlmUsageTotals {
  return {
    requests: Math.max(0, value.requests),
    promptTokens: Math.max(0, value.promptTokens),
    completionTokens: Math.max(0, value.completionTokens),
    cachedTokens: Math.max(0, value.cachedTokens),
    cacheWriteTokens: Math.max(0, value.cacheWriteTokens),
    totalTokens: Math.max(0, value.totalTokens),
    costUsd:
      value.requests > 0 && value.costUnknownRequests <= 0
        ? Math.round(value.costUsd * 1_000_000) / 1_000_000
        : null,
    estimated: value.estimatedRequests > 0,
  };
}

function sumTotals(parts: readonly Mutable[]): LlmUsageTotals {
  const merged = emptyMutable();
  for (const part of parts) addMutable(merged, part, 1);
  return toTotals(merged);
}

function ensureSession(
  sessionId: string,
  meta?: { parentSessionId?: string; subagentId?: string },
): SessionState {
  const existing = sessions.get(sessionId);
  if (existing) {
    if (meta?.parentSessionId && !existing.parentSessionId) {
      existing.parentSessionId = meta.parentSessionId;
    }
    if (meta?.subagentId && !existing.subagentId) {
      existing.subagentId = meta.subagentId;
    }
    return existing;
  }
  const now = Date.now();
  const created: SessionState = {
    sessionId,
    ...(meta?.subagentId ? { subagentId: meta.subagentId } : {}),
    ...(meta?.parentSessionId ? { parentSessionId: meta.parentSessionId } : {}),
    self: emptyMutable(),
    turn: emptyMutable(),
    lastRequest: null,
    children: new Map(),
    samples: [],
    lastDeltaAt: 0,
    turnStartedAt: now,
    updatedAt: now,
  };
  sessions.set(sessionId, created);
  return created;
}

function childState(
  parent: SessionState,
  childSessionId: string,
  subagentId?: string,
): SessionState {
  const child = ensureSession(childSessionId, {
    parentSessionId: parent.sessionId,
    ...(subagentId ? { subagentId } : {}),
  });
  if (!parent.children.has(childSessionId)) parent.children.set(childSessionId, child);
  return child;
}

function trimSamples(state: SessionState, at: number): void {
  const cutoff = at - WINDOW_MS;
  let drop = 0;
  while (drop < state.samples.length && state.samples[drop]!.at <= cutoff) drop += 1;
  if (drop > 0) state.samples.splice(0, drop);
  if (state.samples.length > MAX_SAMPLES) {
    state.samples.splice(0, state.samples.length - MAX_SAMPLES);
  }
}

function pushSample(
  state: SessionState,
  at: number,
  tokens: number,
  characters: number,
): void {
  state.samples.push({ at, tokens, characters });
  state.lastDeltaAt = at;
  state.updatedAt = at;
  trimSamples(state, at);
}

function liveRate(state: SessionState, at: number): LlmLiveRate {
  trimSamples(state, at);
  let tokens = 0;
  let characters = 0;
  for (const sample of state.samples) {
    tokens += sample.tokens;
    characters += sample.characters;
  }
  const oldest = state.samples[0]?.at;
  const span =
    oldest === undefined
      ? MIN_SPAN_MS
      : Math.min(WINDOW_MS, Math.max(MIN_SPAN_MS, at - oldest + 250));
  const seconds = span / 1_000;
  const active = state.lastDeltaAt > 0 && at - state.lastDeltaAt <= ACTIVE_MS;
  return {
    tokensPerSecond: active ? Math.round((tokens / seconds) * 10) / 10 : 0,
    charactersPerSecond: active ? Math.round((characters / seconds) * 10) / 10 : 0,
    active,
    windowMs: WINDOW_MS,
    estimated: true,
    updatedAt: state.lastDeltaAt || state.updatedAt,
  };
}

function scheduleEmit(): void {
  if (emitTimer) return;
  const wait = Math.max(0, EMIT_INTERVAL_MS - (Date.now() - lastEmitAt));
  emitTimer = setTimeout(() => {
    emitTimer = undefined;
    lastEmitAt = Date.now();
    for (const listener of listeners) {
      try {
        listener();
      } catch {
      }
    }
    // An output stream can go quiet while its turn is still running.
    if (liveExpiryTimer) clearTimeout(liveExpiryTimer);
    liveExpiryTimer = undefined;
    if (!listeners.size) return;
    let deadline = Infinity;
    for (const { lastDeltaAt } of sessions.values()) {
      const expiresAt = lastDeltaAt + ACTIVE_MS + 1;
      if (lastDeltaAt && expiresAt > lastEmitAt) deadline = Math.min(deadline, expiresAt);
    }
    if (Number.isFinite(deadline)) {
      liveExpiryTimer = setTimeout(scheduleEmit, Math.max(0, deadline - Date.now()));
      liveExpiryTimer.unref?.();
    }
  }, wait);
  emitTimer.unref?.();
}

export function subscribeLlmUsage(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function countDelta(text: string | undefined, characters: number | undefined): {
  tokens: number;
  characters: number;
} {
  if (typeof text === "string" && text.length > 0) {
    let tokens = 0;
    try {
      tokens = countTokens(text);
    } catch {
      tokens = Math.round(text.length * FALLBACK_TOKENS_PER_CHAR);
    }
    return { tokens, characters: text.length };
  }
  const chars = Math.max(0, characters ?? 0);
  return { tokens: Math.round(chars * FALLBACK_TOKENS_PER_CHAR), characters: chars };
}

export type NoteLlmUsageDeltaInput = {
  requestId: string;
  sessionId: string;
  parentSessionId?: string;
  subagentId?: string;
  model?: string;
  /** Streamed text; counted with BPE. */
  text?: string;
  /** Only lengths available (e.g. raw tool-call argument fragments). */
  characters?: number;
  at?: number;
};

/** Feeds one streamed delta into the live rate and the per-request estimate. */
export function noteLlmUsageDelta(input: NoteLlmUsageDeltaInput): void {
  if (!input.sessionId) return;
  const at = input.at ?? Date.now();
  const counted = countDelta(input.text, input.characters);
  if (counted.characters <= 0 && counted.tokens <= 0) return;
  const state = ensureSession(input.sessionId, {
    ...(input.parentSessionId ? { parentSessionId: input.parentSessionId } : {}),
    ...(input.subagentId ? { subagentId: input.subagentId } : {}),
  });
  pushSample(state, at, counted.tokens, counted.characters);
  const parent = input.parentSessionId
    ? sessions.get(input.parentSessionId) ??
      ensureSession(input.parentSessionId, {})
    : undefined;
  if (parent && parent.sessionId !== state.sessionId) {
    childState(parent, state.sessionId, input.subagentId);
    pushSample(parent, at, counted.tokens, counted.characters);
  }
  const entry = requestEntry(input.requestId, input);
  entry.estimatedCompletionTokens += counted.tokens;
  entry.estimatedCharacters += counted.characters;
  scheduleEmit();
}

function requestEntry(
  requestId: string,
  meta: {
    sessionId: string;
    parentSessionId?: string;
    subagentId?: string;
    model?: string;
    at?: number;
  },
): RequestEntry {
  const existing = requests.get(requestId);
  if (existing) {
    if (!existing.model && meta.model) existing.model = meta.model;
    return existing;
  }
  const entry: RequestEntry = {
    requestId,
    sessionId: meta.sessionId,
    ...(meta.parentSessionId ? { parentSessionId: meta.parentSessionId } : {}),
    ...(meta.subagentId ? { subagentId: meta.subagentId } : {}),
    ...(meta.model ? { model: meta.model } : {}),
    startedAt: meta.at ?? Date.now(),
    sealed: false,
    provider: {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      cachedTokens: 0,
      cacheWriteTokens: 0,
      reported: false,
    },
    estimatedCompletionTokens: 0,
    estimatedCharacters: 0,
    applied: emptyMutable(),
  };
  requests.set(requestId, entry);
  return entry;
}

function maxInto(current: number, next: number | undefined): number {
  if (typeof next !== "number" || !Number.isFinite(next) || next <= 0) return current;
  return Math.max(current, next);
}

export type NoteLlmUsageUsageInput = {
  requestId: string;
  sessionId: string;
  parentSessionId?: string;
  subagentId?: string;
  model?: string;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  cachedTokens?: number;
  cacheWriteTokens?: number;
  /** Authoritative USD cost reported directly by the provider/ACP agent. */
  costUsd?: number;
  at?: number;
};

/**
 * Provider-reported counters. Safe to call repeatedly (chunks may resend
 * cumulative values) — the ledger keeps the running maximum per request.
 */
export function noteLlmUsageUsage(input: NoteLlmUsageUsageInput): void {
  if (!input.sessionId) return;
  const entry = requestEntry(input.requestId, input);
  const provider = entry.provider;
  provider.promptTokens = maxInto(provider.promptTokens, input.promptTokens);
  provider.completionTokens = maxInto(provider.completionTokens, input.completionTokens);
  provider.totalTokens = maxInto(provider.totalTokens, input.totalTokens);
  provider.cachedTokens = maxInto(provider.cachedTokens, input.cachedTokens);
  provider.cacheWriteTokens = maxInto(provider.cacheWriteTokens, input.cacheWriteTokens);
  if (
    typeof input.costUsd === "number" &&
    Number.isFinite(input.costUsd) &&
    input.costUsd >= 0
  ) {
    provider.costUsd =
      provider.costUsd === undefined ? input.costUsd : Math.max(provider.costUsd, input.costUsd);
  }
  if (
    provider.promptTokens > 0 ||
    provider.completionTokens > 0 ||
    provider.totalTokens > 0 ||
    provider.costUsd !== undefined
  ) {
    provider.reported = true;
  }
  syncRequest(entry, input.at ?? Date.now());
  scheduleEmit();
}

function targetTotals(entry: RequestEntry): Mutable {
  const target = emptyMutable();
  target.requests = 1;
  const provider = entry.provider;
  if (provider.reported) {
    target.promptTokens = provider.promptTokens;
    target.completionTokens = provider.completionTokens;
    target.cachedTokens = provider.cachedTokens;
    target.cacheWriteTokens = provider.cacheWriteTokens;
    target.totalTokens =
      provider.totalTokens > 0
        ? provider.totalTokens
        : provider.promptTokens + provider.completionTokens;
  } else {
    target.completionTokens = entry.estimatedCompletionTokens;
    target.totalTokens = entry.estimatedCompletionTokens;
    target.estimatedRequests = 1;
  }
  const cost =
    provider.costUsd !== undefined
      ? provider.costUsd
      : costOfTokens(pricingForModel(entry.model), {
          promptTokens: target.promptTokens,
          cachedTokens: target.cachedTokens,
          cacheWriteTokens: target.cacheWriteTokens,
          completionTokens: target.completionTokens,
        });
  if (cost === null) target.costUnknownRequests = 1;
  else target.costUsd = cost;
  return target;
}

function syncRequest(entry: RequestEntry, at: number): void {
  const next = targetTotals(entry);
  const diff = cloneMutable(next);
  addMutable(diff, entry.applied, -1);
  entry.applied = next;
  if (diff.requests === 0 && diff.totalTokens === 0 && diff.promptTokens === 0 &&
      diff.completionTokens === 0 && diff.estimatedRequests === 0 && diff.costUsd === 0) {
    return;
  }
  const state = ensureSession(entry.sessionId, {
    ...(entry.parentSessionId ? { parentSessionId: entry.parentSessionId } : {}),
    ...(entry.subagentId ? { subagentId: entry.subagentId } : {}),
  });
  addMutable(state.self, diff, 1);
  addMutable(state.turn, diff, 1);
  state.lastRequest = cloneMutable(next);
  state.updatedAt = at;
  const parent = entry.parentSessionId
    ? sessions.get(entry.parentSessionId) ?? ensureSession(entry.parentSessionId, {})
    : undefined;
  if (parent && parent.sessionId !== state.sessionId) {
    childState(parent, state.sessionId, entry.subagentId);
    addMutable(parent.turn, diff, 1);
    parent.lastRequest = cloneMutable(next);
    parent.updatedAt = at;
  }
  addMutable(globalTotals, diff, 1);
}

export type FinishLlmUsageRequestInput = {
  requestId: string;
  /** Output characters, used as a fallback when a non-streamed call produced no deltas. */
  characters?: number;
  at?: number;
};

/**
 * Seals a request. When the provider never sent usage, the delta estimate is
 * committed instead and the request is flagged `estimated`.
 */
export function finishLlmUsageRequest(input: FinishLlmUsageRequestInput): void {
  const entry = requests.get(input.requestId);
  if (!entry) return;
  entry.sealed = true;
  const fallbackChars = Math.max(0, input.characters ?? 0);
  if (
    !entry.provider.reported &&
    entry.estimatedCompletionTokens <= 0 &&
    fallbackChars > 0
  ) {
    entry.estimatedCompletionTokens = Math.round(fallbackChars * FALLBACK_TOKENS_PER_CHAR);
    entry.estimatedCharacters = fallbackChars;
  }
  syncRequest(entry, input.at ?? Date.now());
  scheduleEmit();
}

/** Marks the start of a new turn: `turn` restarts, lifetime totals do not. */
export function noteLlmUsageTurnStart(sessionId: string, at = Date.now()): void {
  if (!sessionId) return;
  const state = ensureSession(sessionId);
  state.turn = emptyMutable();
  state.lastRequest = null;
  state.samples.length = 0;
  state.lastDeltaAt = 0;
  state.turnStartedAt = at;
  state.updatedAt = at;
  scheduleEmit();
}

function toAgentUsage(state: SessionState, at: number): LlmAgentUsage {
  return {
    sessionId: state.sessionId,
    ...(state.subagentId ? { subagentId: state.subagentId } : {}),
    live: liveRate(state, at),
    lastRequest: state.lastRequest ? toTotals(state.lastRequest) : null,
    turn: toTotals(state.turn),
    totals: toTotals(state.self),
    updatedAt: state.updatedAt,
  };
}

export function llmUsageSession(sessionId: string, at = Date.now()): LlmSessionUsage | null {
  const state = sessions.get(sessionId);
  if (!state) return null;
  const children = [...state.children.values()]
    .map(child => toAgentUsage(child, at))
    .sort((a, b) => a.sessionId.localeCompare(b.sessionId));
  return {
    ...toAgentUsage(state, at),
    children,
    total: sumTotals([state.self, ...[...state.children.values()].map(child => child.self)]),
  };
}

/**
 * Root sessions (subagent sessions are listed only under their parent) plus the
 * process-wide total, which counts every request exactly once.
 */
export function llmUsageSnapshot(at = Date.now()): LlmUsageSnapshot {
  const roots = [...sessions.values()]
    .filter(state => !state.parentSessionId)
    .map(state => llmUsageSession(state.sessionId, at))
    .filter((entry): entry is LlmSessionUsage => entry !== null)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  return { sessions: roots, global: toTotals(globalTotals), updatedAt: at };
}

export function clearLlmUsage(sessionId?: string): void {
  if (sessionId === undefined) {
    sessions.clear();
    requests.clear();
    globalTotals = emptyMutable();
  } else {
    const state = sessions.get(sessionId);
    if (state) {
      for (const child of state.children.values()) {
        sessions.delete(child.sessionId);
      }
    }
    sessions.delete(sessionId);
    for (const [id, entry] of requests) {
      if (entry.sessionId === sessionId || entry.parentSessionId === sessionId) {
        requests.delete(id);
      }
    }
  }
  scheduleEmit();
}
