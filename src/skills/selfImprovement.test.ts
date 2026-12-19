import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { configureSkillPersistence, configureSkillsRoot, skillManager } from "./manager.js";
import {
  autoResolvePendingSkillProposals,
  createSkillProposal,
  describeSkillProposal,
  isSkillAutoApproveEnabled,
  listSkillProposals,
  resolveSkillProposal,
  setSkillAutoApprove,
} from "./proposals.js";
import { mustPropose } from "../tools/builtin/skillWrite.js";
import {
  ACTIVE_STALE_MAX_MS,
  applyCurationDecision,
  curationTrigger,
  decisionPayload,
  evaluateObservingSkill,
  parseCurationDecision,
  preselectCurationItems,
  PROBATION_ZERO_USE_MAX_MS,
  runDeterministicSkillMaintenance,
  type CurationState,
} from "./curation.js";
import { similarityClusters } from "./similarity.js";
import { buildSkillReflectDigest, SKILL_REFLECT_DIGEST_MAX_CHARS } from "./reflectDigest.js";
import { normalizeSkills } from "../toolsConfig/types.js";
import { configureToolsConfigRoot, patchToolsConfig } from "../toolsConfig/store.js";
import { patchSkillHandler, applySkillBodyEdits } from "../tools/builtin/patchSkill.js";
import { mergeSkillsHandler } from "../tools/builtin/mergeSkills.js";
import { deleteSkillHandler } from "../tools/builtin/deleteSkill.js";
import { searchSkillsHandler } from "../tools/builtin/searchSkills.js";
import type { ToolExecuteContext } from "../tools/types.js";
import type { SkillMutationContext } from "./types.js";
import type { SkillUsageStatsRow } from "./usage.js";
import type { Message } from "../session/types.js";

const ROOTS: string[] = [];

async function freshManager(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "jb-skill-self-"));
  ROOTS.push(root);
  configureToolsConfigRoot(root);
  configureSkillsRoot(join(root, "skills"));
  configureSkillPersistence(async (skills) => {
    await patchToolsConfig({ skills });
  });
  await skillManager.startFromSettings([]);
  return join(root, "skills");
}

afterEach(async () => {
  for (const root of ROOTS.splice(0)) {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
});

const AUTO: SkillMutationContext = { actor: "reflector", reason: "test" };

function ctx(extra: Partial<ToolExecuteContext> = {}): ToolExecuteContext {
  return { workspacePath: tmpdir(), ...extra } as ToolExecuteContext;
}

const REFLECTOR = { skillActor: "reflector", skillWritePolicy: "auto_owned_only" } as const;

function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.map((p) => p.text ?? "").join("\n");
}

function emptyState(): CurationState {
  return { autoWritesSinceRun: 0, skills: {}, touched: {} };
}

function makeStats(
  skillId: string,
  overrides: Partial<SkillUsageStatsRow> = {},
): SkillUsageStatsRow {
  return {
    skillId,
    uses: 0,
    finished: 0,
    successes: 0,
    corrected: 0,
    misrecalls: 0,
    helpedCount: 0,
    partialCount: 0,
    misledCount: 0,
    pendingCount: 0,
    allTimeUses: 0,
    consecutiveWorkflowFailures: 0,
    lastUsedAt: 0,
    ...overrides,
  };
}

describe("skill metadata defaults", () => {
  it("legacy tools.json entries load as active propose_only user skills at revision 1", async () => {
    const [legacy] = normalizeSkills([{ id: "a", name: "legacy", enabled: true }]);
    assert.equal(legacy?.origin, undefined);
    await freshManager();
    await skillManager.upsertSkill({ name: "legacy", description: "Legacy.", body: "x", enabled: true });
    const record = skillManager.listRecords()[0]!;
    assert.equal(record.origin, "user");
    assert.equal(record.status, "active");
    assert.equal(record.lifecycle, "active");
    assert.equal(record.governance, "propose_only");
    assert.equal(record.revision, 1);
  });

  it("auto-owned newly created skills start in probation with governance auto", async () => {
    await freshManager();
    const rec = await skillManager.upsertSkill(
      { name: "auto-new", description: "Auto.", body: "x", enabled: true },
      AUTO,
    );
    assert.equal(rec.origin, "reflector");
    assert.equal(rec.governance, "auto");
    assert.equal(rec.lifecycle, "probation");
  });

  it("ignores unknown origins and status values", () => {
    const [skill] = normalizeSkills([{ id: "a", name: "x", enabled: true, origin: "robot", status: "gone", revision: 0 }]);
    assert.equal(skill?.origin, undefined);
    assert.equal(skill?.status, undefined);
    assert.equal(skill?.revision, undefined);
  });
});

describe("skill history", () => {
  it("snapshots before each change and restores a revision (restore is undoable)", async () => {
    await freshManager();
    const v1 = await skillManager.upsertSkill({ name: "deploy", description: "Deploy app.", body: "one", enabled: true }, AUTO);
    assert.equal(v1.origin, "reflector");
    const v2 = await skillManager.upsertSkill({ id: v1.id, name: "deploy", description: "Deploy app.", body: "two", enabled: true }, AUTO);
    assert.equal(v2.revision, 2);

    const revisions = await skillManager.listRevisions(v1.id);
    assert.deepEqual(revisions.map((r) => [r.revision, r.current]), [[2, true], [1, false]]);
    assert.equal(revisions[1]!.replacedBy.actor, "reflector");
    assert.equal((await skillManager.readRevision(v1.id, 1)).body.trim(), "one");

    const restored = await skillManager.restoreRevision(v1.id, 1);
    assert.equal(restored.body.trim(), "one");
    assert.equal(restored.revision, 3);
    assert.equal(restored.origin, "user", "a UI restore takes ownership");
    assert.equal((await skillManager.readRevision(v1.id, 2)).body.trim(), "two");
    await assert.rejects(() => skillManager.restoreRevision(v1.id, 3), /already the live version/);
  });

  it("keeps history for deleted skills until the prune window passes", async () => {
    const skillsRoot = await freshManager();
    const record = await skillManager.upsertSkill({ name: "gone", description: "Gone.", body: "b", enabled: true });
    await skillManager.removeSkill(record.id);
    assert.equal((await skillManager.pruneDeletedHistory()).length, 0);
    const pruned = await skillManager.pruneDeletedHistory(Date.now() + 31 * 86_400_000);
    assert.deepEqual(pruned, [record.id]);
    const left: string[] = await readdir(join(skillsRoot, ".history")).catch(() => []);
    assert.equal(left.includes(record.id), false);
  });
});

describe("deprecate / merge", () => {
  it("merge into a new skill deprecates every source as superseded by it", async () => {
    await freshManager();
    const a = await skillManager.upsertSkill({ name: "a-one", description: "A.", body: "a", enabled: true }, AUTO);
    const b = await skillManager.upsertSkill({ name: "b-two", description: "B.", body: "b", enabled: true }, AUTO);
    const merged = await skillManager.mergeSkills({ target: "ab", sources: [a.id, b.id], description: "AB.", body: "ab" }, AUTO);
    assert.equal(merged.created, true);
    assert.equal(merged.deprecated.length, 2);
    for (const source of merged.deprecated) {
      assert.equal(source.status, "deprecated");
      assert.equal(source.lifecycle, "deprecated");
      assert.equal(source.enabled, false);
      assert.equal(source.supersededBy, merged.target.id);
    }
    const catalog = skillManager.listEnabledCatalog();
    assert.deepEqual(catalog.map((c) => c.name), ["ab"]);
    const all = skillManager.listEnabledCatalog({ includeInactive: true });
    assert.equal(all.find((c) => c.name === "a-one")?.supersededByName, "ab");
  });

  it("merge into an existing source keeps it active", async () => {
    await freshManager();
    const a = await skillManager.upsertSkill({ name: "keep", description: "K.", body: "k", enabled: true }, AUTO);
    const b = await skillManager.upsertSkill({ name: "drop", description: "D.", body: "d", enabled: true }, AUTO);
    const merged = await skillManager.mergeSkills({ target: a.id, sources: [a.id, b.id], description: "K2.", body: "k2" }, AUTO);
    assert.equal(merged.created, false);
    assert.equal(merged.target.id, a.id);
    assert.equal(merged.target.status, "active");
    assert.deepEqual(merged.deprecated.map((r) => r.id), [b.id]);
  });

  it("reactivate clears the successor and restores active lifecycle", async () => {
    await freshManager();
    const a = await skillManager.upsertSkill({ name: "old", description: "O.", body: "o", enabled: true });
    const b = await skillManager.upsertSkill({ name: "new", description: "N.", body: "n", enabled: true });
    await skillManager.deprecateSkill(a.id, { supersededBy: b.id });
    const back = await skillManager.reactivateSkill(a.id);
    assert.equal(back.status, "active");
    assert.equal(back.lifecycle, "active");
    assert.equal(back.enabled, true);
    assert.equal(back.supersededBy, undefined);
  });
});

describe("skill write tools", () => {
  it("applySkillBodyEdits requires a unique exact match", () => {
    assert.deepEqual(applySkillBodyEdits("a b c", [{ oldString: "b", newString: "B" }]), {
      ok: true,
      body: "a B c",
      fuzzyEdits: 0,
    });
    const none = applySkillBodyEdits("a b c", [{ oldString: "z", newString: "Z" }]);
    assert.equal(none.ok, false);
    const many = applySkillBodyEdits("b b", [{ oldString: "b", newString: "B" }]);
    assert.equal(many.ok, false);
    assert.match(many.ok ? "" : many.message, /more than once/);
  });

  it("reflector patch of an auto-governed skill writes directly", async () => {
    await freshManager();
    const record = await skillManager.upsertSkill({ name: "auto", description: "Auto.", body: "step one", enabled: true }, AUTO);
    const result = await patchSkillHandler(
      { id: record.id, edits: [{ old_string: "one", new_string: "two" }], reason: "fix step" },
      ctx(REFLECTOR),
    );
    assert.equal(result.returnCode ?? 0, 0, text(result));
    assert.equal(skillManager.getRecord(record.id)?.body.trim(), "step two");
    assert.equal(result.receipt?.kind, "skill_write");
    assert.equal((await listSkillProposals()).length, 0);
  });

  it("reflector patch of a propose_only user skill becomes a proposal; accept preserves governance", async () => {
    await freshManager();
    const record = await skillManager.upsertSkill({ name: "mine", description: "Mine.", body: "step one", enabled: true });
    const result = await patchSkillHandler(
      { id: record.id, edits: [{ old_string: "one", new_string: "two" }], reason: "fix step" },
      ctx(REFLECTOR),
    );
    assert.equal(result.returnCode ?? 0, 0);
    assert.match(text(result), /suggestion/i);
    assert.equal(skillManager.getRecord(record.id)?.body.trim(), "step one");
    const [proposal] = await listSkillProposals({ status: "pending" });
    assert.ok(proposal);
    const view = describeSkillProposal(proposal, skillManager);
    assert.equal(view.stale, false);
    assert.match(view.changes[0]!.after, /step two/);

    const resolved = await resolveSkillProposal(proposal.id, "accept", skillManager);
    assert.equal(resolved.proposal.status, "accepted");
    const after = skillManager.getRecord(record.id)!;
    assert.equal(after.body.trim(), "step two");
    assert.equal(after.governance, "propose_only");
  });

  it("a proposal goes stale when the skill changes first", async () => {
    await freshManager();
    const record = await skillManager.upsertSkill({ name: "mine", description: "Mine.", body: "step one", enabled: true });
    await patchSkillHandler({ id: record.id, edits: [{ old_string: "one", new_string: "two" }], reason: "r" }, ctx(REFLECTOR));
    await skillManager.upsertSkill({ id: record.id, name: "mine", description: "Mine.", body: "step one!", enabled: true });
    const [proposal] = await listSkillProposals({ status: "pending" });
    assert.equal(describeSkillProposal(proposal!, skillManager).stale, true);
    await assert.rejects(() => resolveSkillProposal(proposal!.id, "accept", skillManager), /out of date/);
    const rejected = await resolveSkillProposal(proposal!.id, "reject", skillManager);
    assert.equal(rejected.proposal.status, "rejected");
  });

  it("keeps at most 3 pending proposals per skill (oldest auto-rejected)", async () => {
    await freshManager();
    const record = await skillManager.upsertSkill({ name: "mine", description: "Mine.", body: "s1 s2 s3 s4", enabled: true });
    for (const n of [1, 2, 3, 4]) {
      await patchSkillHandler({ id: record.id, edits: [{ old_string: `s${n}`, new_string: `S${n}` }], reason: `r${n}` }, ctx(REFLECTOR));
    }
    const all = await listSkillProposals();
    assert.equal(all.filter((p) => p.status === "pending").length, 3);
    const rejected = all.filter((p) => p.status === "rejected");
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0]!.reason, "r1");
  });

  it("reflector merge_skills deprecates sources; delete is refused", async () => {
    await freshManager();
    const a = await skillManager.upsertSkill({ name: "x-one", description: "X.", body: "x", enabled: true }, AUTO);
    const b = await skillManager.upsertSkill({ name: "x-two", description: "X2.", body: "x2", enabled: true }, AUTO);
    const merged = await mergeSkillsHandler(
      { source_ids: [a.id, b.id], target: { name: "x-all", description: "All X.", body: "all" }, reason: "duplicates" },
      ctx(REFLECTOR),
    );
    assert.equal(merged.returnCode ?? 0, 0, text(merged));
    assert.equal(skillManager.getRecord(a.id)?.status, "deprecated");

    const deleted = await deleteSkillHandler({ id: b.id }, ctx(REFLECTOR));
    assert.notEqual(deleted.returnCode ?? 0, 0);
    assert.ok(skillManager.getRecord(b.id));
  });

  it("search_skills hides deprecated skills unless include_inactive", async () => {
    await freshManager();
    const a = await skillManager.upsertSkill({ name: "pdf-export", description: "Export PDF files.", body: "x", enabled: true });
    await skillManager.deprecateSkill(a.id, {});
    const hidden = text(await searchSkillsHandler({ query: "pdf" }, ctx()));
    assert.doesNotMatch(hidden, /pdf-export/);
    const shown = text(await searchSkillsHandler({ query: "pdf", include_inactive: true }, ctx()));
    assert.match(shown, /pdf-export/);
    assert.match(shown, /deprecated/);
  });
});

describe("similarity", () => {
  it("clusters near-duplicate skills and leaves unrelated ones out", () => {
    const clusters = similarityClusters(
      [
        { id: "a", text: "deploy the web app to production with docker compose" },
        { id: "b", text: "deploy web app production docker compose rollout" },
        { id: "c", text: "write unit tests for the parser module" },
      ],
      0.3,
    );
    assert.deepEqual(clusters, [["a", "b"]]);
  });
});

describe("reflect digest", () => {
  const counters = { turnModelIterations: 12, toolErrorCount: 30, toolRecoveryCount: 0 };

  it("is empty-safe and deterministic", () => {
    const input = { turnMessages: [], counters, skillsRead: [], similar: [] };
    const first = buildSkillReflectDigest(input);
    assert.match(first, /^\[SKILL_REFLECT_DIGEST\]/);
    assert.equal(buildSkillReflectDigest(input), first);
  });

  it("caps failures and total size", () => {
    const turnMessages: Message[] = [
      { id: "u", role: "user", createdAt: 1, parts: [{ type: "text", text: "do it" }] },
    ];
    for (let i = 0; i < 30; i++) {
      turnMessages.push(
        {
          id: `a${i}`,
          role: "assistant",
          createdAt: 2 + i,
          parts: [{ type: "tool_call", id: `c${i}`, name: "run_shell", status: "error", arguments: { command: `cmd ${i} ${"x".repeat(500)}` }, argumentsRaw: "{}" }],
        },
        {
          id: `t${i}`,
          role: "tool",
          toolCallId: `c${i}`,
          createdAt: 2 + i,
          parts: [{ type: "tool_result", toolCallId: `c${i}`, returnCode: 1, content: [{ type: "text", text: "E".repeat(2000) }] }],
        },
      );
    }
    const digest = buildSkillReflectDigest({
      turnMessages,
      counters,
      skillsRead: Array.from({ length: 40 }, (_, i) => ({ name: `skill-${i}-${"n".repeat(80)}` })),
      similar: [],
    });
    assert.ok(digest.length <= SKILL_REFLECT_DIGEST_MAX_CHARS, `digest is ${digest.length} chars`);
    assert.ok((digest.match(/run_shell/g) ?? []).length <= 8);
  });
});

describe("curation & deterministic lifecycle (Skills 2.0)", () => {
  const day = 86_400_000;

  it("evaluateObservingSkill enforces BOTH sample count AND rate thresholds", () => {
    assert.equal(evaluateObservingSkill({ samples: 1, rate: 1.0, baselineRate: 0.2, patchStreak: 1 }), "pending");
    assert.equal(evaluateObservingSkill({ samples: 2, rate: 1.0, baselineRate: 0.2, patchStreak: 1 }), "pending");
    assert.equal(evaluateObservingSkill({ samples: 2, rate: 0.0, baselineRate: 0.3, patchStreak: 1 }), "regressed");
    assert.equal(evaluateObservingSkill({ samples: 2, rate: 0.0, baselineRate: 0.3, patchStreak: 2 }), "exhausted");
    assert.equal(evaluateObservingSkill({ samples: 3, rate: 0.75, baselineRate: 0.7, patchStreak: 1 }), "improved");
    assert.equal(evaluateObservingSkill({ samples: 3, rate: 0.55, baselineRate: 0.3, patchStreak: 1 }), "improved");
    assert.equal(evaluateObservingSkill({ samples: 3, rate: 0.33, baselineRate: 0.0, patchStreak: 1 }), "neutral");
    assert.equal(evaluateObservingSkill({ samples: 3, rate: 0.33, baselineRate: 0.0, patchStreak: 2 }), "exhausted");
    assert.equal(evaluateObservingSkill({ samples: 3, rate: 0.2, baselineRate: 0.4, patchStreak: 1 }), "regressed");
  });

  it("0-token maintenance handles probation promote/prune, 30d stale prune (auto only), and observing rollback", async () => {
    await freshManager();
    const now = 100 * day;

    // 1. Probation -> promote (>=3 & >=70%)
    const promo = await skillManager.upsertSkill({ name: "p-promote", description: "P.", body: "p", enabled: true }, AUTO);
    // 2. Probation -> 0/2 fast prune
    const zeroFail = await skillManager.upsertSkill({ name: "p-fail", description: "F.", body: "f", enabled: true }, AUTO);
    // 3. Probation -> 7d 0 uses prune
    const unused7d = await skillManager.upsertSkill({ name: "p-unused", description: "U.", body: "u", enabled: true }, AUTO);
    // 4. Active auto -> 30d stale prune; active user -> NEVER auto-pruned
    const staleAuto = await skillManager.upsertSkill({ name: "a-stale", description: "S.", body: "s", enabled: true, lifecycle: "active" }, AUTO);
    const staleUser = await skillManager.upsertSkill({ name: "u-stale", description: "US.", body: "us", enabled: true });

    // Backdate createdAt for unused7d & staleAuto & staleUser via listRecords? No — set via upsert with future `now`!
    const futureNow = Date.now() + ACTIVE_STALE_MAX_MS + PROBATION_ZERO_USE_MAX_MS + day;

    // 5. Observing skill that regresses -> rolls back to rev 1
    const obs = await skillManager.upsertSkill({ name: "obs-skill", description: "O.", body: "v1-good", enabled: true, lifecycle: "active" }, AUTO);
    const obsV2 = await skillManager.upsertSkill({ id: obs.id, name: "obs-skill", description: "O.", body: "v2-bad", enabled: true }, AUTO);
    await skillManager.setLifecycle(obs.id, "observing", AUTO);

    const state = emptyState();
    state.skills[obs.id] = {
      patchStreak: 1,
      observing: {
        previousRevision: 1,
        targetRevision: obsV2.revision,
        baselineRate: 0.4,
        baselineSamples: 5,
        changeKind: "patch",
        changeSummary: "tried bad patch",
        appliedAt: futureNow - day,
      },
      history: [],
    };

    const stats: SkillUsageStatsRow[] = [
      makeStats(promo.id, { uses: 3, allTimeUses: 3, finished: 3, successes: 2.5, helpedCount: 2, partialCount: 1, lastUsedAt: futureNow - 1000 }),
      makeStats(zeroFail.id, { uses: 2, allTimeUses: 2, finished: 2, successes: 0, misledCount: 2, lastUsedAt: futureNow - 1000 }),
      makeStats(unused7d.id, { uses: 0, allTimeUses: 0 }),
      makeStats(staleAuto.id, { uses: 1, allTimeUses: 1, finished: 1, successes: 1, lastUsedAt: now - ACTIVE_STALE_MAX_MS }),
      makeStats(staleUser.id, { uses: 1, allTimeUses: 1, finished: 1, successes: 1, lastUsedAt: now - ACTIVE_STALE_MAX_MS }),
      makeStats(obs.id, { uses: 2, allTimeUses: 7, finished: 2, successes: 0, misledCount: 2, lastUsedAt: futureNow - 1000 }),
    ];

    const res = await runDeterministicSkillMaintenance({
      manager: skillManager,
      state,
      stats,
      openReads: new Set(),
      now: futureNow,
    });

    assert.equal(skillManager.getRecord(promo.id)?.lifecycle, "active");
    assert.equal(skillManager.getRecord(zeroFail.id)?.lifecycle, "deprecated");
    assert.equal(skillManager.getRecord(unused7d.id)?.lifecycle, "deprecated");
    assert.equal(skillManager.getRecord(staleAuto.id)?.lifecycle, "deprecated");
    assert.equal(skillManager.getRecord(staleUser.id)?.lifecycle, "active", "propose_only user skills are never auto-deprecated");

    const obsAfter = skillManager.getRecord(obs.id)!;
    assert.equal(obsAfter.lifecycle, "active");
    assert.equal(obsAfter.body.trim(), "v1-good", "observing regression rolls back content to rev 1");
    assert.equal(state.skills[obs.id]?.observing, undefined);
    assert.equal(state.skills[obs.id]?.history[0]?.outcome, "regressed");
    assert.ok(res.actions.some((a) => a.kind === "observing_rolled_back"));
  });

  it("preselect ranks poor and misrecall skills by risk and respects cooldown/openReads/locked", async () => {
    await freshManager();
    const now = 50 * day;
    const poor = await skillManager.upsertSkill({ name: "poor-skill", description: "P.", body: "p", enabled: true, lifecycle: "active" }, AUTO);
    const misrecall = await skillManager.upsertSkill({ name: "broad-skill", description: "B.", body: "b", enabled: true, lifecycle: "active" }, AUTO);
    const locked = await skillManager.upsertSkill({ name: "locked-skill", description: "L.", body: "l", enabled: true, lifecycle: "active", governance: "locked" }, AUTO);
    const records = skillManager.listRecords();
    const stats = [
      makeStats(poor.id, { finished: 4, successes: 1, misledCount: 3, helpedCount: 1 }),
      makeStats(misrecall.id, { finished: 1, successes: 1, helpedCount: 1, misrecalls: 4 }),
      makeStats(locked.id, { finished: 4, successes: 0, misledCount: 4 }),
    ];

    const items = preselectCurationItems({
      records,
      stats,
      recentUsage: () => [],
      openReads: new Set(),
      state: emptyState(),
      now,
    });
    assert.deepEqual(
      items.map((i) => [i.kind, i.skillIds[0]]),
      [
        ["poor", poor.id],
        ["misrecall", misrecall.id],
      ],
    );
    assert.equal(curationTrigger({ state: emptyState(), now, enabled: true, records, stats, recentUsage: () => [], openReads: new Set() }), "poor_skill");
    assert.equal(curationTrigger({ state: emptyState(), now, enabled: false, records, stats, recentUsage: () => [], openReads: new Set() }), null);

    // Cooldown skips reviewed skills
    const cooledState = emptyState();
    cooledState.skills[poor.id] = { reviewedAt: now - day, patchStreak: 0, history: [] };
    cooledState.skills[misrecall.id] = { reviewedAt: now - day, patchStreak: 0, history: [] };
    assert.equal(
      preselectCurationItems({ records, stats, recentUsage: () => [], openReads: new Set(), state: cooledState, now }).length,
      0,
    );
  });

  it("parses decisions including tighten_description and maps payloads", async () => {
    assert.equal(parseCurationDecision("not json"), null);
    const tighten = parseCurationDecision('```json\n{"action":"tighten_description","description":"Use ONLY for foo.","reason":"high misrecall"}\n```');
    assert.equal(tighten?.action, "tighten_description");
    await freshManager();
    const a = await skillManager.upsertSkill({ name: "a", description: "Broad.", body: "keep body", enabled: true, lifecycle: "active" }, AUTO);
    const mapped = decisionPayload(tighten!, [a], [a]);
    assert.ok(mapped && !("error" in mapped));
    assert.equal(mapped.payload.kind, "patch");
    if (mapped.payload.kind === "patch") {
      assert.equal(mapped.payload.description, "Use ONLY for foo.");
      assert.equal(mapped.payload.body, "keep body");
    }
  });

  it("applies auto patches into observing with baseline, and proposes for propose_only skills", async () => {
    await freshManager();
    const auto = await skillManager.upsertSkill({ name: "auto-x", description: "A.", body: "old body", enabled: true, lifecycle: "active" }, AUTO);
    const user = await skillManager.upsertSkill({ name: "user-x", description: "U.", body: "u", enabled: true });
    const state = emptyState();

    const direct = await applyCurationDecision({
      item: {
        kind: "poor",
        skillIds: [auto.id],
        uses: 4,
        finished: 4,
        successRate: 0.25,
        helpedCount: 1,
        partialCount: 0,
        misledCount: 3,
        misrecalls: 0,
        diagnoses: ["wrong cli flag"],
        failedSessionIds: [],
      },
      decision: { action: "patch", reason: "fix cli flag", description: "A fixed.", body: "new body" },
      manager: skillManager,
      state,
      now: 12345,
    });
    assert.equal(direct.applied, true);
    const autoAfter = skillManager.getRecord(auto.id)!;
    assert.equal(autoAfter.lifecycle, "observing");
    assert.equal(autoAfter.body.trim(), "new body");
    assert.equal(state.skills[auto.id]?.patchStreak, 1);
    assert.equal(state.skills[auto.id]?.observing?.previousRevision, 1);
    assert.equal(state.skills[auto.id]?.observing?.baselineRate, 0.25);

    const proposed = await applyCurationDecision({
      item: {
        kind: "poor",
        skillIds: [user.id],
        uses: 5,
        finished: 5,
        successRate: 0.2,
        helpedCount: 1,
        partialCount: 0,
        misledCount: 4,
        misrecalls: 0,
        diagnoses: ["missing step"],
        failedSessionIds: [],
      },
      decision: { action: "patch", reason: "clarify", description: "U2.", body: "u2" },
      manager: skillManager,
      state,
      now: 12345,
    });
    assert.equal(proposed.applied, false);
    assert.ok(proposed.proposalId);
    assert.equal(skillManager.getRecord(user.id)?.body.trim(), "u");
    const [proposal] = await listSkillProposals({ status: "pending" });
    assert.match(proposal!.reason, /^\[curation\]/);
  });

  it("autoApproveSkillUpdates applies propose_only updates while preserving governance and still protecting locked skills", async () => {
    await freshManager();
    try {
      const userSkill = await skillManager.upsertSkill({
        name: "user-propose",
        description: "User skill",
        body: "v1 body",
        enabled: true,
        lifecycle: "active",
      });
      const lockedSkill = await skillManager.upsertSkill({
        name: "locked-skill",
        description: "Locked skill",
        body: "locked v1",
        enabled: true,
        governance: "locked",
        lifecycle: "active",
      });
      assert.equal(userSkill.governance, "propose_only");
      assert.equal(lockedSkill.governance, "locked");

      const ctx: ToolExecuteContext = {
        workspacePath: "/tmp",
        fullPermissionsEnabled: false,
        skillWritePolicy: "auto_owned_only",
        skillActor: "reflector",
      };
      setSkillAutoApprove(false);
      assert.equal(isSkillAutoApproveEnabled(), false);
      assert.equal(mustPropose(ctx, [userSkill]), true);
      assert.equal(mustPropose(ctx, [lockedSkill]), true);

      setSkillAutoApprove(true);
      assert.equal(isSkillAutoApproveEnabled(), true);
      assert.equal(mustPropose(ctx, [userSkill]), false);
      assert.equal(mustPropose(ctx, [lockedSkill]), true);

      // Curate applies directly to propose_only when autoApprove is true, preserving governance
      const state = emptyState();
      const appliedUser = await applyCurationDecision({
        item: {
          kind: "poor",
          skillIds: [userSkill.id],
          uses: 5,
          finished: 5,
          successRate: 0.2,
          helpedCount: 1,
          partialCount: 0,
          misledCount: 4,
          misrecalls: 0,
          diagnoses: ["outdated command"],
          failedSessionIds: [],
        },
        decision: { action: "patch", reason: "fix command", description: "User fixed", body: "v2 body" },
        manager: skillManager,
        state,
        now: 5000,
        autoApprove: true,
      });
      assert.equal(appliedUser.applied, true);
      const userAfter = skillManager.getRecord(userSkill.id)!;
      assert.equal(userAfter.body.trim(), "v2 body");
      assert.equal(userAfter.governance, "propose_only");
      assert.equal(userAfter.lifecycle, "observing");

      // Curate refuses to touch locked skills even when autoApprove is true
      const lockedResult = await applyCurationDecision({
        item: {
          kind: "poor",
          skillIds: [lockedSkill.id],
          uses: 5,
          finished: 5,
          successRate: 0.2,
          helpedCount: 1,
          partialCount: 0,
          misledCount: 4,
          misrecalls: 0,
          diagnoses: ["bad"],
          failedSessionIds: [],
        },
        decision: { action: "patch", reason: "try locked", description: "Locked 2", body: "locked v2" },
        manager: skillManager,
        state,
        now: 5001,
        autoApprove: true,
      });
      assert.equal(lockedResult.applied, false);
      assert.equal(lockedResult.decision, "keep");
      assert.equal(lockedResult.proposalId, undefined);
      assert.equal(skillManager.getRecord(lockedSkill.id)?.body.trim(), "locked v1");

      // autoResolvePendingSkillProposals applies pending non-stale propose_only proposals, rejects stale ones, skips locked
      const pLocked = await createSkillProposal({
        payload: {
          kind: "patch",
          targetId: lockedSkill.id,
          name: lockedSkill.name,
          description: "Locked v2",
          body: "locked v2",
        },
        targets: [lockedSkill],
        reason: "locked suggestion",
        actor: "reflector",
        now: 5998,
      });
      const pFresh = await createSkillProposal({
        payload: {
          kind: "patch",
          targetId: userAfter.id,
          name: userAfter.name,
          description: "User v3",
          body: "v3 body",
        },
        targets: [userAfter],
        reason: "fresh pending improvement",
        actor: "reflector",
        now: 6000,
      });
      const pStale = await createSkillProposal({
        payload: {
          kind: "patch",
          targetId: userAfter.id,
          name: userAfter.name,
          description: "User stale",
          body: "stale body",
        },
        targets: [{ ...userAfter, revision: 1 }],
        reason: "stale suggestion",
        actor: "reflector",
        now: 5999,
      });

      const resolvedCount = await autoResolvePendingSkillProposals(skillManager);
      assert.equal(resolvedCount, 1);
      const userFinal = skillManager.getRecord(userSkill.id)!;
      assert.equal(userFinal.body.trim(), "v3 body");
      assert.equal(userFinal.governance, "propose_only");
      assert.equal(skillManager.getRecord(lockedSkill.id)?.body.trim(), "locked v1");

      const allProposals = await listSkillProposals();
      assert.equal(allProposals.find((p) => p.id === pFresh.id)?.status, "accepted");
      assert.equal(allProposals.find((p) => p.id === pStale.id)?.status, "rejected");
      assert.equal(allProposals.find((p) => p.id === pLocked.id)?.status, "pending");
    } finally {
      setSkillAutoApprove(false);
    }
  });
});
