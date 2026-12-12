import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { CocoRepository } from "./repository.js";
import { budgetState, CocoBudgetManager, cocoDayKey } from "./budgetManager.js";
import { defaultSettings } from "./validation.js";
import type { CocoSettings } from "./types.js";

function fixture(overrides: Partial<CocoSettings> = {}) {
  const db = new DatabaseSync(":memory:"), repository = new CocoRepository(db);
  let now = Date.UTC(2026, 9, 28, 2, 10);
  let settings: CocoSettings = { ...defaultSettings(), enabled: true, timezone: "Asia/Shanghai", dailyTokens: 1000, ...overrides };
  const manager = new CocoBudgetManager(repository, () => settings, () => now);
  const events: string[] = [];
  manager.on("exhausted", () => events.push("exhausted"));
  manager.on("reset", () => events.push("reset"));
  return {
    manager, repository, events, db,
    advance: (ms: number) => { now += ms; },
    setSettings: (next: Partial<CocoSettings>) => { settings = { ...settings, ...next }; },
    close: () => { manager.stop(); db.close(); },
  };
}

test("usage accumulates across hours and only the daily ceiling triggers cooldown", () => {
  const f = fixture();
  f.manager.start();
  f.manager.record({ id: "a", tokens: 60, estimated: false, purpose: "execute" });
  assert.deepEqual(f.events, []);
  assert.equal(f.manager.cooling(), false);
  f.manager.record({ id: "b", tokens: 200, estimated: false, purpose: "execute" });
  assert.deepEqual(f.events, []);
  f.advance(50 * 60000);
  assert.equal(f.manager.refresh().daily, 260);
  f.manager.record({ id: "daily-limit", tokens: 740, estimated: false, purpose: "execute" });
  assert.deepEqual(f.events, ["exhausted"]);
  const state = f.manager.state();
  assert.equal(state.cooling, true);
  assert.equal(state.resumeAt, Date.UTC(2026, 9, 28, 16));
  f.manager.record({ id: "c", tokens: 10, estimated: false, purpose: "verify" });
  f.manager.refresh();
  assert.deepEqual(f.events, ["exhausted"], "already cooling: no duplicate edge");
  f.advance(3_600_000);
  assert.equal(f.manager.refresh().cooling, true, "the next hour does not reset the budget");
  f.advance(12 * 3_600_000);
  f.manager.refresh();
  assert.deepEqual(f.events, ["exhausted", "reset"]);
  assert.equal(f.manager.cooling(), false);
  assert.equal(f.manager.state().daily, 0);
  f.manager.refresh();
  assert.deepEqual(f.events, ["exhausted", "reset"], "no duplicate reset");
  f.close();
});

test("clearing the current window lifts cooldown and keeps only older usage", () => {
  const f = fixture();
  f.manager.start();
  f.manager.record({ id: "today", tokens: 800, estimated: false, purpose: "execute" });
  f.manager.record({ id: "chat", tokens: 200, estimated: false, purpose: "chat" });
  f.manager.record({ id: "yesterday", at: Date.UTC(2026, 9, 27, 2, 10), tokens: 40, estimated: false, purpose: "execute" });
  assert.equal(f.manager.cooling(), true);
  const cleared = f.manager.clearCurrentWindow();
  assert.equal(cleared.cooling, false);
  assert.equal(cleared.daily, 0);
  assert.equal(cleared.resumeAt, undefined);
  assert.deepEqual(f.events, ["exhausted", "reset"]);
  assert.equal(f.repository.get<{ tokens: number }>("usage", "yesterday")?.tokens, 40);
  assert.equal(f.repository.get("usage", "today"), undefined);
  assert.equal(f.repository.get("usage", "chat"), undefined, "current-window chat usage is cleared with the reset");
  f.close();
});

test("the displayed daily total rolls over at midnight even below the limit", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  try {
    f.advance(13 * 3_600_000 + 50 * 60000 - 1000);
    f.manager.start();
    f.manager.record({ id: "today", tokens: 200, estimated: false, purpose: "execute" });
    assert.equal(f.manager.state().daily, 200);
    f.advance(1000);
    t.mock.timers.tick(1000);
    assert.equal(f.manager.state().daily, 0);
    assert.deepEqual(f.events, []);
  } finally {
    f.close();
  }
});

test("interactive chat usage counts toward the shared ceiling", () => {
  const f = fixture();
  f.manager.start();
  f.manager.record({ id: "chat", tokens: 1000, estimated: false, purpose: "chat" });
  assert.equal(f.manager.state().daily, 1000);
  assert.deepEqual(f.events, ["exhausted"], "chat alone can trip the cooldown");
  f.close();
});

test("raising the ceiling while cooling emits reset on the next refresh", () => {
  const f = fixture();
  f.manager.start();
  f.manager.record({ id: "a", tokens: 1200, estimated: false, purpose: "execute" });
  assert.deepEqual(f.events, ["exhausted"]);
  f.setSettings({ dailyTokens: 1500 });
  f.manager.refresh();
  assert.deepEqual(f.events, ["exhausted", "reset"]);
  f.close();
});

test("the same request id upserts instead of double-counting", () => {
  const f = fixture();
  let changes = 0;
  f.manager.on("changed", () => { changes++; });
  f.manager.start();
  f.manager.record({ id: "r", tokens: 40, estimated: true, purpose: "execute" });
  f.manager.record({ id: "r", tokens: 30, estimated: false, purpose: "execute" });
  assert.equal(f.manager.state().daily, 30, "a provider count replaces the estimate");
  assert.equal(f.manager.state().estimated, false);
  assert.ok(changes >= 2);
  f.close();
});

test("starting while already over budget reports cooling and emits exhausted on first evaluation", () => {
  const f = fixture();
  f.manager.record({ id: "old", tokens: 1200, estimated: false, purpose: "execute" });
  const fresh = new CocoBudgetManager(f.repository, () => ({ ...defaultSettings(), timezone: "Asia/Shanghai", dailyTokens: 1000 }), () => Date.UTC(2026, 9, 28, 2, 20));
  const seen: string[] = [];
  fresh.on("exhausted", () => seen.push("exhausted"));
  fresh.start();
  assert.equal(fresh.cooling(), true);
  assert.deepEqual(seen, ["exhausted"], "first evaluation of an over-budget window is an exhausted edge");
  fresh.stop();
  f.close();
});

test("daily bounds match per-row dates across DST transitions", () => {
  const timezone = "America/New_York";
  const settings: CocoSettings = { ...defaultSettings(), timezone, dailyTokens: 1 };
  const resets = new Map<string, number>();
  for (const startUtc of [Date.UTC(2026, 2, 7, 22), Date.UTC(2026, 10, 0, 22)]) {
    for (let now = startUtc; now < startUtc + 36 * 3600000; now += 20 * 60000) {
      const usage = Array.from({ length: 60 }, (_, i) => ({ id: `u${i}`, at: now - 30 * 3600000 + i * 3600000 + 1234, tokens: 1, estimated: false, purpose: "execute" as const }));
      const key = cocoDayKey(now, timezone);
      const day = usage.filter(u => cocoDayKey(u.at, timezone) === key);
      let resumeAt = resets.get(key);
      if (resumeAt === undefined) {
        resumeAt = now + 60000;
        while (cocoDayKey(resumeAt, timezone) === key) resumeAt += 60000;
        resets.set(key, resumeAt);
      }
      const state = budgetState(usage, settings, now);
      assert.equal(state.daily, day.length, new Date(now).toISOString());
      assert.equal(state.resumeAt, resumeAt, new Date(now).toISOString());
    }
  }
});
