import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { openSessionDb, type SessionDatabase } from "../session/db/openDb.js";
import {
  configureSkillUsage,
  finalizeTurnSkillUsage,
  getSkillUsageByIds,
  getSkillUsageStats,
  listOpenSkillReads,
  listRecentSkillReads,
  onSkillUsageScored,
  reapStaleSkillReads,
  recordSkillRead,
  recordSkillRoutineRun,
  saveSkillUsageVerdicts,
} from "./usage.js";

const ZERO = { errors: 0, recoveries: 0, corrections: 0 };
const HOUR = 3_600_000;

describe("skill usage ledger (Skills 2.0)", () => {
  let root: string;
  let db: SessionDatabase;

  before(() => {
    root = mkdtempSync(join(tmpdir(), "jb-skill-usage-"));
  });

  beforeEach(() => {
    db = openSessionDb(join(root, String(Math.random())));
    configureSkillUsage({ db });
  });

  afterEach(() => {
    configureSkillUsage({ db: null });
    db.close();
  });

  after(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("is a silent no-op without a database", () => {
    configureSkillUsage({ db: null });
    assert.equal(
      recordSkillRead({ skillId: "a", skillName: "a", sessionId: "s", counters: ZERO }),
      null,
    );
    assert.deepEqual(getSkillUsageStats(), []);
  });

  it("finalizes idle reads to pending, non-idle to excluded, and scores weighted verdicts", () => {
    const t0 = 10 * HOUR;
    const id1 = recordSkillRead({
      skillId: "a",
      skillName: "alpha",
      skillRevision: 1,
      sessionId: "p1",
      at: t0 + 1,
      counters: ZERO,
    });
    const id2 = recordSkillRead({
      skillId: "a",
      skillName: "alpha",
      skillRevision: 1,
      sessionId: "p2",
      at: t0 + 2,
      counters: ZERO,
    });
    const id3 = recordSkillRead({
      skillId: "a",
      skillName: "alpha",
      skillRevision: 1,
      sessionId: "p3",
      at: t0 + 3,
      counters: ZERO,
    });
    assert.ok(id1 && id2 && id3);
    assert.deepEqual([...listOpenSkillReads({ now: t0 + 10 })], ["a"]);

    const fin1 = finalizeTurnSkillUsage({
      sessionId: "p1",
      turnStartedAt: t0,
      outcome: "idle",
      counters: ZERO,
    });
    const fin2 = finalizeTurnSkillUsage({
      sessionId: "p2",
      turnStartedAt: t0,
      outcome: "idle",
      counters: ZERO,
    });
    const fin3 = finalizeTurnSkillUsage({
      sessionId: "p3",
      turnStartedAt: t0,
      outcome: "cancelled",
      counters: ZERO,
    });
    assert.deepEqual(fin1, [id1]);
    assert.deepEqual(fin2, [id2]);
    assert.deepEqual(fin3, [id3]);

    const rows = getSkillUsageByIds([id1, id2, id3]);
    assert.equal(rows.find((r) => r.id === id1)?.verdict, "pending");
    assert.equal(rows.find((r) => r.id === id3)?.verdict, "excluded");

    const scoredEvents: string[][] = [];
    const unsub = onSkillUsageScored((ids) => scoredEvents.push(ids));
    saveSkillUsageVerdicts([
      { id: id1, skillId: "a", verdict: "helped", diagnosis: "worked cleanly" },
      { id: id2, skillId: "a", verdict: "partial", diagnosis: "needed flag tweak" },
    ]);
    unsub();
    assert.deepEqual(scoredEvents, [["a"]]);

    const [stats] = getSkillUsageStats({ skillId: "a" });
    assert.ok(stats);
    assert.equal(stats.finished, 2);
    assert.equal(stats.successes, 1.5); // 1.0 + 0.5
    assert.equal(stats.helpedCount, 1);
    assert.equal(stats.partialCount, 1);
    assert.equal(stats.misledCount, 0);
    assert.equal(stats.allTimeUses, 2); // cancelled/excluded turn not counted
  });

  it("isolates stats by current revision and keeps a recent-20 sliding window while counting misrecalls separately", () => {
    const t0 = 20 * HOUR;
    // Old revision 1 had 3 misled runs
    for (let i = 0; i < 3; i += 1) {
      const id = recordSkillRead({
        skillId: "s1",
        skillName: "deploy",
        skillRevision: 1,
        sessionId: `old-${i}`,
        at: t0 + i * 10,
        counters: ZERO,
      })!;
      finalizeTurnSkillUsage({ sessionId: `old-${i}`, turnStartedAt: t0, outcome: "idle", counters: ZERO });
      saveSkillUsageVerdicts([{ id, skillId: "s1", verdict: "misled", diagnosis: "old bug" }]);
    }

    // New revision 2 has 22 valid runs: first 2 misled (outside window of 20), next 20 helped, plus 2 irrelevant misrecalls
    for (let i = 0; i < 22; i += 1) {
      const id = recordSkillRead({
        skillId: "s1",
        skillName: "deploy",
        skillRevision: 2,
        sessionId: `v2-${i}`,
        at: t0 + 1000 + i * 10,
        counters: ZERO,
      })!;
      finalizeTurnSkillUsage({ sessionId: `v2-${i}`, turnStartedAt: t0, outcome: "idle", counters: ZERO });
      saveSkillUsageVerdicts([
        {
          id,
          skillId: "s1",
          verdict: i < 2 ? "misled" : "helped",
          diagnosis: i < 2 ? "early flake" : "ok",
        },
      ]);
    }
    for (let i = 0; i < 2; i += 1) {
      const id = recordSkillRead({
        skillId: "s1",
        skillName: "deploy",
        skillRevision: 2,
        sessionId: `irrel-${i}`,
        at: t0 + 2000 + i * 10,
        counters: ZERO,
      })!;
      finalizeTurnSkillUsage({ sessionId: `irrel-${i}`, turnStartedAt: t0, outcome: "idle", counters: ZERO });
      saveSkillUsageVerdicts([{ id, skillId: "s1", verdict: "irrelevant", diagnosis: "wrong trigger" }]);
    }

    const [stats] = getSkillUsageStats({
      skillId: "s1",
      revisionBySkillId: new Map([["s1", 2]]),
    });
    assert.ok(stats);
    assert.equal(stats.finished, 20);
    assert.equal(stats.successes, 20);
    assert.equal(stats.misledCount, 0);
    assert.equal(stats.misrecalls, 2);
    assert.equal(stats.allTimeUses, 27);
  });

  it("time-bounds open reads and reaps stale crashed rows", () => {
    const t0 = 50 * HOUR;
    recordSkillRead({
      skillId: "stuck",
      skillName: "stuck",
      skillRevision: 1,
      sessionId: "dead-session",
      at: t0,
      counters: ZERO,
    });
    assert.equal(listOpenSkillReads({ now: t0 + 30 * 60_000 }).has("stuck"), true);
    assert.equal(listOpenSkillReads({ now: t0 + 3 * HOUR }).has("stuck"), false);

    const reaped = reapStaleSkillReads({ now: t0 + 3 * HOUR });
    assert.equal(reaped, 1);
    const [row] = listRecentSkillReads({ skillId: "stuck", limit: 1 });
    assert.equal(row?.outcome, "abandoned");
    assert.equal(row?.verdict, "excluded");
  });

  it("tracks deterministic routine runs, consecutive routine failures, and legacy workflow rows", () => {
    const t0 = 60 * HOUR;
    recordSkillRoutineRun({
      skillId: "rt",
      skillName: "rt-skill",
      skillRevision: 1,
      sessionId: "s1",
      verdict: "helped",
      diagnosis: "ok",
      at: t0 + 1,
    });
    recordSkillRoutineRun({
      skillId: "rt",
      skillName: "rt-skill",
      skillRevision: 1,
      sessionId: "s2",
      verdict: "misled",
      diagnosis: "step 2 crashed",
      at: t0 + 2,
    });
    db.prepare(
      `INSERT INTO skill_usage (
        id, skill_id, skill_name, skill_revision, session_id, source, read_at,
        errors_at_read, recoveries_at_read, corrections_at_read,
        outcome, errors_after, recoveries_after, user_steered,
        verdict, score, diagnosis, created_at
      ) VALUES (?, ?, ?, ?, ?, 'workflow', ?, 0, 0, 0, 'idle', 1, 0, 0, 'misled', 0, 'legacy crash', ?)`,
    ).run("legacy-wf-row", "rt", "rt-skill", 1, "s3", t0 + 3, t0 + 3);

    const [stats] = getSkillUsageStats({
      skillId: "rt",
      revisionBySkillId: new Map([["rt", 1]]),
    });
    assert.ok(stats);
    assert.equal(stats.finished, 3);
    assert.equal(stats.successes, 1);
    assert.equal(stats.consecutiveRoutineFailures, 2);
  });
});
