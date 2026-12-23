import test from "node:test";
import assert from "node:assert/strict";
import { validateToolArguments } from "../tools/validateToolArguments.js";
import { cocoAutonomousPlanSchema, cocoPlanSchema } from "./planSchema.js";
import { COCO_WORK_AUTONOMOUS_DEFINITION, COCO_WORK_CHAT_DEFINITION } from "./toolDefinitions.js";
import { checkScheduleRunBrief, SCHEDULE_RUN_BRIEF_LIMITS, validatePlan, validateSchedule } from "./validation.js";

const weekSchedule = (cadence: unknown) => ({ id: "r1", name: "Weekly git report", objective: "Generate the weekly report", mode: "fixed", scope: { all: false, workspaceIds: ["p"], excludedWorkspaceIds: [] }, enabled: true, confirmed: true, providerId: "", cadence, events: [], acceptance: [], nextRunAt: 0, createdAt: 0 });

test("scheduled task validation canonicalizes unsorted/duplicated week weekdays", () => {
  const schedule = validateSchedule(weekSchedule({ kind: "week", weekdays: [5, 1, 5], time: "16:00" }));
  assert.deepEqual(schedule.cadence, { kind: "week", weekdays: [1, 5], time: "16:00" });
});

test("scheduled task schedule errors name the accepted cadence shapes (dayOfWeek production failure)", () => {
  assert.throws(() => validateSchedule(weekSchedule({ kind: "week", dayOfWeek: 5, time: "16:00" })), /weekdays:\[0-6\].*0=Sun\.\.6=Sat/s);
  assert.throws(() => validateSchedule(weekSchedule({ kind: "weekly", time: "16:00" })), /Invalid schedule\. Supported cadence shapes:/);
});

test("plan scheduleSuggestions go through the same cadence canonicalization", () => {
  const work = [{ key: "w", title: "T", objective: "o", workspaceId: "p", steps: ["s"], acceptance: [{ description: "d", kind: "review" }] }];
  const bad = validatePlan({ reply: "ok", work, scheduleSuggestions: [{ ...weekSchedule({ kind: "week", weekdays: [4, 0, 4], time: "09:30" }) }] }, new Set(["p"]), new Set());
  assert.deepEqual(bad.scheduleSuggestions[0]?.cadence, { kind: "week", weekdays: [0, 4], time: "09:30" });
  assert.throws(() => validatePlan({ reply: "ok", work, scheduleSuggestions: [{ ...weekSchedule({ kind: "week", dayOfWeek: 5, time: "16:00" }) }] }, new Set(["p"]), new Set()), /weekdays/);
});


test("plan validation treats null optional fields as absent", () => {
  const plan = validatePlan({ reply: "ok", changes: null, scheduleSuggestions: null, work: [{ key: "w", title: "Audit", objective: "Check fonts", workspaceId: "p", priority: 50, deadlineAt: null, userPriority: null, sessionStrategy: null, steps: ["Scan"], acceptance: [{ description: "Scanned", kind: "review" }] }] }, new Set(["p"]), new Set());
  assert.equal(plan.work[0]?.deadlineAt, undefined);
  assert.equal(plan.work[0]?.userPriority, undefined);
  assert.deepEqual(plan.changes, []);
  assert.throws(() => validatePlan({ reply: "ok", work: [{ key: "w", title: "Audit", objective: "o", workspaceId: "p", deadlineAt: "tomorrow", steps: ["s"], acceptance: [{ description: "d", kind: "review" }] }] }, new Set(["p"]), new Set()), /integer/);
});

test("schedule-run briefs pass when short and name every oversized field otherwise", () => {
  const L = SCHEDULE_RUN_BRIEF_LIMITS;
  const brief = (over: Record<string, unknown> = {}) => ({ reply: "ok", work: [{ key: "w", title: "Full test", objective: "Run the commit-gated full test suite.", workspaceId: "p", steps: ["Check the gate", "Run npm test"], acceptance: [{ description: "Entry recorded", kind: "review" }], ...over }] });
  checkScheduleRunBrief(brief());
  checkScheduleRunBrief({ reply: "no action", work: [] });
  const error = (() => { try { checkScheduleRunBrief(brief({ objective: "x".repeat(L.objective + 1), steps: ["s", "y".repeat(L.step + 1), "s", "s", "s", "s"], acceptance: Array.from({ length: L.acceptance + 1 }, () => ({ description: "d", kind: "review" })) })); } catch (e) { return String(e); } return ""; })();
  assert.match(error, new RegExp(`objective is ${L.objective + 1} characters`));
  assert.match(error, /work\[0\] has 6 steps/);
  assert.match(error, /steps\[1\] is \d+ characters/);
  assert.match(error, /acceptance criteria \(max 3\)/);
  assert.match(error, /submit_coco_result again/);
});

test("a natural-English brief with long sentences passes the whole-brief budget", () => {
  const L = SCHEDULE_RUN_BRIEF_LIMITS;
  const sentence = (seed: string) => `${seed} `.padEnd(270, "with the saved evidence on disk").slice(0, 270).trim();
  const brief = { reply: "ok", work: [{ key: "w", title: "Full test", objective: sentence("Run the commit-gated suite"), workspaceId: "p",
    steps: [sentence("Check the gate"), sentence("Run the suites"), sentence("Record the entry")],
    acceptance: [{ description: sentence("Entry recorded"), kind: "review" }] }] };
  checkScheduleRunBrief(brief);
  assert.ok(JSON.stringify(brief.work[0]?.steps).length > 0);
  assert.equal(L.total, 2600);
});

test("an over-budget brief reports the whole-brief overage with the exact cut", () => {
  const L = SCHEDULE_RUN_BRIEF_LIMITS;
  const steps = Array.from({ length: L.steps }, (_, i) => `${i}`.padEnd(L.step, "detail"));
  const error = (() => { try { checkScheduleRunBrief({ reply: "ok", work: [{ key: "w", title: "T", objective: "d".repeat(L.objective), workspaceId: "p", steps, acceptance: [{ description: "a".repeat(L.criterion), kind: "review" }] }] }); } catch (e) { return String(e); } return ""; })();
  const total = L.objective + L.steps * L.step + L.criterion;
  assert.match(error, new RegExp(`brief is ${total} characters in total \\(max ${L.total}\\): cut at least ${total - L.total}`));
  assert.match(error, /keeping every requirement, step and acceptance criterion/);
});

test("changes-only submissions need no work array", () => {
  const change = { workId: "w1", action: "revise" as const, objective: "Restarted with the corrected scope" };
  const plan = validatePlan({ reply: "ok", changes: [change] }, new Set(["p"]), new Set(), new Set(["w1"]));
  assert.deepEqual(plan.work, []);
  assert.equal(plan.changes[0]?.action, "revise");
  assert.throws(() => validatePlan({ reply: "ok", work: "nope" }, new Set(["p"]), new Set()), /at most 20 work items/);
});

test("plan validation supports global coco-home tasks and validates explicit teammate assignment", () => {
  const teammates = new Map([
    ["tm-skill", { id: "tm-skill", name: "Skill Steward", enabled: true }],
    ["tm-paused", { id: "tm-paused", name: "Paused Bot", enabled: false }],
  ]);
  const plan = validatePlan({
    reply: "Assigned to Skill Steward.",
    work: [{
      key: "skills",
      title: "Curate skills",
      objective: "Audit and tidy installed skills",
      workspaceId: "coco-home",
      assigneeMemberId: "tm-skill",
      assigneeReason: "Matches Skill Steward duty",
      steps: ["Audit skills", "Tidy duplicates"],
      acceptance: [{ description: "Skills audited", kind: "review" }],
    }],
  }, new Set(["p"]), new Set(), undefined, undefined, teammates);
  assert.equal(plan.work[0]?.workspaceId, "coco-home");
  assert.equal(plan.work[0]?.assigneeMemberId, "tm-skill");
  assert.equal(plan.work[0]?.assigneeReason, "Matches Skill Steward duty");

  const cocoAssigned = validatePlan({
    reply: "CoCo handles this.",
    work: [{
      key: "self",
      title: "Quick check",
      objective: "Check status",
      workspaceId: "coco-home",
      assigneeMemberId: "coco",
      steps: ["Check"],
      acceptance: [{ description: "Checked", kind: "review" }],
    }],
  }, new Set(["p"]), new Set(), undefined, undefined, teammates);
  assert.equal(cocoAssigned.work[0]?.assigneeMemberId, "coco");

  assert.throws(
    () => validatePlan({
      reply: "bad",
      work: [{
        key: "bad-name",
        title: "Curate skills",
        objective: "Audit skills",
        workspaceId: "coco-home",
        assigneeMemberId: "Skill Steward",
        steps: ["Audit"],
        acceptance: [{ description: "Done", kind: "review" }],
      }],
    }, new Set(["p"]), new Set(), undefined, undefined, teammates),
    /use "tm-skill"/i,
  );

  assert.throws(
    () => validatePlan({
      reply: "bad",
      work: [{
        key: "bad-paused",
        title: "Curate skills",
        objective: "Audit skills",
        workspaceId: "coco-home",
        assigneeMemberId: "tm-paused",
        steps: ["Audit"],
        acceptance: [{ description: "Done", kind: "review" }],
      }],
    }, new Set(["p"]), new Set(), undefined, undefined, teammates),
    /paused/,
  );
});

test("steer changes require a message and legacy append sessionStrategy normalizes to steer", () => {
  const steered = validatePlan({
    reply: "Sending supplemental context to the running teammate.",
    changes: [{ workId: "w1", action: "steer", message: "Also verify dark mode contrast" }],
  }, new Set(["p"]), new Set(), new Set(["w1"]));
  assert.equal(steered.changes?.[0]?.action, "steer");
  assert.equal(steered.changes?.[0]?.message, "Also verify dark mode contrast");

  const fallback = validatePlan({
    reply: "Sending note.",
    changes: [{ workId: "w1", action: "steer", objective: "Config lives in .env.local" }],
  }, new Set(["p"]), new Set(), new Set(["w1"]));
  assert.equal(fallback.changes?.[0]?.message, "Config lives in .env.local");

  assert.throws(
    () => validatePlan({ reply: "bad", changes: [{ workId: "w1", action: "steer" }] }, new Set(["p"]), new Set(), new Set(["w1"])),
    /requires a non-empty message/i,
  );

  const normalized = validatePlan({
    reply: "Follow up on active session.",
    work: [{
      key: "w",
      title: "Audit",
      objective: "Also check dark mode",
      workspaceId: "p",
      executionSessionId: "s1",
      sessionStrategy: "append",
      steps: ["Check dark mode"],
      acceptance: [{ description: "Dark mode checked", kind: "review" }],
    }],
  }, new Set(["p"]), new Set(["s1"]), undefined, new Map([["s1", "p"]]));
  assert.equal(normalized.work[0]?.sessionStrategy, "steer");
});

test("coco_work schemas and commit validation treat plan.reply as optional while keeping autonomous schema free of changes", () => {
  const withoutReply = {
    changes: [{ workId: "w1", action: "pause" }],
  };
  assert.throws(() => validatePlan(withoutReply, new Set(["p"]), new Set(), new Set(["w1"])), /reply is required/);
  const committed = validatePlan(withoutReply, new Set(["p"]), new Set(), new Set(["w1"]), undefined, undefined, { requireReply: false });
  assert.equal(committed.reply, "");
  assert.equal(committed.changes?.[0]?.action, "pause");

  const emptyReply = validatePlan({ reply: "   ", changes: [{ workId: "w1", action: "pause" }] }, new Set(["p"]), new Set(), new Set(["w1"]), undefined, undefined, { requireReply: false });
  assert.equal(emptyReply.reply, "");

  assert.equal(
    validateToolArguments({ action: "submit", plan: withoutReply }, COCO_WORK_CHAT_DEFINITION.parameters).ok,
    true,
  );
  assert.equal(
    validateToolArguments({
      action: "submit",
      plan: {
        work: [{
          key: "w",
          title: "Follow up",
          objective: "Check build",
          workspaceId: "p",
          steps: ["Run build"],
          acceptance: [{ id: "a1", kind: "review", description: "Build checked" }],
        }],
      },
    }, COCO_WORK_AUTONOMOUS_DEFINITION.parameters).ok,
    true,
  );

  const chatProps = (cocoPlanSchema.properties ?? {}) as Record<string, unknown>;
  const autoProps = (cocoAutonomousPlanSchema.properties ?? {}) as Record<string, unknown>;
  assert.ok("changes" in chatProps && "activateScheduleIds" in chatProps);
  assert.equal("changes" in autoProps, false);
  assert.equal("activateScheduleIds" in autoProps, false);
  assert.equal(COCO_WORK_AUTONOMOUS_DEFINITION.description.includes("merge directly"), false);
});

test("plan validation names the exact missing or oversized field with length limits", () => {
  const baseWork = () => ({
    key: "w",
    title: "Audit",
    objective: "Check build",
    workspaceId: "p",
    steps: ["Run build"],
    acceptance: [{ id: "a1", kind: "review", description: "Build checked" }],
  });

  assert.throws(
    () => validatePlan({ reply: "ok", work: [{ ...baseWork(), assigneeReason: "r".repeat(306) }] }, new Set(["p"]), new Set()),
    /work\[0\]\.assigneeReason is 306 characters \(max 240\): shorten by at least 66/,
  );

  assert.throws(
    () => validatePlan({ reply: "ok", work: [{ ...baseWork(), title: "t".repeat(205) }] }, new Set(["p"]), new Set()),
    /work\[0\]\.title is 205 characters \(max 200\): shorten by at least 5/,
  );

  assert.throws(
    () => validatePlan({ reply: "ok", work: [{ ...baseWork(), key: "k".repeat(101) }] }, new Set(["p"]), new Set()),
    /work\[0\]\.key is 101 characters \(max 100\): shorten by at least 1/,
  );

  assert.throws(
    () => validatePlan({ reply: "ok", work: [{ ...baseWork(), steps: ["Valid step", "   "] }] }, new Set(["p"]), new Set()),
    /work\[0\]\.steps\[1\] is required/,
  );

  assert.throws(
    () => validatePlan({ reply: "ok", work: [{ ...baseWork(), acceptance: [{ id: "a1", kind: "review", description: "" }] }] }, new Set(["p"]), new Set()),
    /work\[0\]\.acceptance\[0\]\.description is required/,
  );
});
