import type { CocoSettings, CocoUsage } from "./types.js";
import type { CocoRepository } from "./repository.js";

type BudgetTotals = { daily: number; estimated: boolean; resumeAt?: number };
export type CocoBudgetState = BudgetTotals & { cooling: boolean };
export type CocoBudgetEvents = {
  changed: CocoBudgetState;
  exhausted: CocoBudgetState;
  reset: CocoBudgetState;
};
type Listener<K extends keyof CocoBudgetEvents> = (state: CocoBudgetEvents[K]) => void;

const USAGE_LOOKBACK_MS = 172800000;
const MAX_TIMER_MS = 60000;

const dayFormatters = new Map<string, Intl.DateTimeFormat>();
export function cocoDayKey(at: number, timezone: string): string {
  let formatter = dayFormatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" });
    dayFormatters.set(timezone, formatter);
  }
  const parts = Object.fromEntries(formatter.formatToParts(at).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

type DayBounds = { start: number; end: number };
const MINUTE_MS = 60000;
const DAY_SEARCH_MINUTES = 48 * 60;
const boundsCache = new Map<string, DayBounds>();

function dayBounds(now: number, timezone: string): DayBounds {
  const cached = boundsCache.get(timezone);
  if (cached && now >= cached.start && now < cached.end) return cached;
  const minute = Math.floor(now / MINUTE_MS) * MINUTE_MS;
  const day = cocoDayKey(minute, timezone);
  const sameDay = (offset: number): boolean => cocoDayKey(minute + offset * MINUTE_MS, timezone) === day;
  let low = -DAY_SEARCH_MINUTES, high = 0;
  while (high - low > 1) { const mid = Math.floor((low + high) / 2); if (sameDay(mid)) high = mid; else low = mid; }
  const start = minute + high * MINUTE_MS;
  low = 0; high = DAY_SEARCH_MINUTES;
  while (high - low > 1) { const mid = Math.floor((low + high) / 2); if (sameDay(mid)) low = mid; else high = mid; }
  const bounds = { start, end: minute + high * MINUTE_MS };
  boundsCache.set(timezone, bounds);
  return bounds;
}

export function budgetState(usage: CocoUsage[], settings: CocoSettings, now: number): BudgetTotals {
  const { start, end } = dayBounds(now, settings.timezone);
  let daily = 0, estimated = false;
  for (const u of usage) {
    if (u.at < start || u.at >= end) continue;
    daily += u.tokens;
    if (u.estimated) estimated = true;
  }
  return { daily, estimated, ...(daily >= settings.dailyTokens ? { resumeAt: end } : {}) };
}

export class CocoBudgetManager {
  private listeners: { [K in keyof CocoBudgetEvents]: Set<Listener<K>> } = { changed: new Set(), exhausted: new Set(), reset: new Set() };
  private current: CocoBudgetState | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running = false;

  constructor(private repository: CocoRepository, private settings: () => CocoSettings, private now: () => number = Date.now) {}

  on<K extends keyof CocoBudgetEvents>(event: K, listener: Listener<K>): () => void {
    this.listeners[event].add(listener);
    return () => { this.listeners[event].delete(listener); };
  }
  start(): void {
    if (this.running) return;
    this.running = true;
    this.refresh();
  }
  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
  state(): CocoBudgetState { return this.current ?? this.compute(); }
  cooling(): boolean { return this.state().cooling; }

  record(input: Omit<CocoUsage, "at"> & { at?: number }): void {
    const previous = this.repository.get<CocoUsage>("usage", input.id);
    this.repository.put("usage", {
      ...input,
      at: previous?.at ?? input.at ?? this.now(),
      tokens: !input.estimated && previous?.estimated ? Math.ceil(input.tokens) : Math.max(previous?.tokens ?? 0, Math.ceil(input.tokens)),
      estimated: previous?.estimated === false ? false : input.estimated,
    });
    this.refresh();
  }

  clearCurrentWindow(): CocoBudgetState {
    const now = this.now();
    const { start, end } = dayBounds(now, this.settings().timezone);
    for (const usage of this.repository.since<CocoUsage>("usage", now - USAGE_LOOKBACK_MS)) {
      if (usage.at < start || usage.at >= end) continue;
      this.repository.remove("usage", usage.id);
    }
    return this.refresh();
  }

  refresh(): CocoBudgetState {
    const now = this.now(), settings = this.settings();
    const previous = this.current, next = this.compute(now, settings);
    this.current = next;
    if (!previous || previous.daily !== next.daily || previous.estimated !== next.estimated || previous.resumeAt !== next.resumeAt) this.dispatch("changed", next);
    if (next.cooling && !previous?.cooling) this.dispatch("exhausted", next);
    else if (!next.cooling && previous?.cooling) this.dispatch("reset", next);
    this.schedule(next.daily > 0 ? dayBounds(now, settings.timezone).end : undefined);
    return next;
  }

  private compute(now = this.now(), settings = this.settings()): CocoBudgetState {
    const base = budgetState(this.repository.since("usage", now - USAGE_LOOKBACK_MS), settings, now);
    return { ...base, cooling: base.resumeAt !== undefined };
  }
  private schedule(rolloverAt: number | undefined): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.running || rolloverAt === undefined) return;
    const delay = Math.min(MAX_TIMER_MS, Math.max(0, rolloverAt - this.now()));
    this.timer = setTimeout(() => { this.timer = undefined; this.refresh(); }, delay);
    this.timer.unref?.();
  }
  private dispatch<K extends keyof CocoBudgetEvents>(event: K, state: CocoBudgetEvents[K]): void {
    for (const listener of [...this.listeners[event]]) {
      try { listener(state); } catch {  }
    }
  }
}
