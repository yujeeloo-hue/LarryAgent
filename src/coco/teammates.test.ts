import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  COCO_CAPTAIN_ID,
  TEAMMATE_AGENT_PROMPT_MAX_LEN,
  TEAMMATE_DUTY_MAX_LEN,
  TEAMMATE_MEMORY_HARD_CAP,
  TEAMMATE_MEMORY_SOFT_CAP,
  TEAMMATE_NAME_MAX_LEN,
  TEAMMATE_TURN_TOKEN_LIMIT_MAX,
  applyTeammateMemoryUpdate,
  busyTeammateIds,
  captainAssignee,
  isTeammateLocked,
  normalizeTeammateAgentPromptForSave,
  teammateTurnTokenLimit,
  validateTeammateSave,
} from "./teammates.js";
import { parseAvatarWebpDataUrl } from "../main/cocoTeammates.js";
import type { CocoTeammate } from "./types.js";

const TINY_WEBP_DATA_URL =
  "data:image/webp;base64," +
  Buffer.from([
    0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00,
    0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c,
    0x0d, 0x00, 0x00, 0x00, 0x2f, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00,
  ]).toString("base64");

describe("coco teammates domain", () => {
  it("validates teammate creation, uniqueness, reserved name, and dutyVersion bump", () => {
    const first = validateTeammateSave(
      { name: "Scope Reviewer", duty: "Verify release scope and merge state.", enabled: true },
      [],
      1000,
    );
    assert.equal(first.dutyVersion, 1);
    assert.equal(first.name, "Scope Reviewer");

    const roster: CocoTeammate[] = [{ ...first }];
    assert.throws(
      () => validateTeammateSave({ name: "scope reviewer", duty: "Duplicate name", enabled: true }, roster, 2000),
      /already in use/i,
    );
    assert.throws(
      () => validateTeammateSave({ name: "CoCo", duty: "Captain", enabled: true }, roster, 2000),
      /reserved/i,
    );
    assert.throws(
      () => validateTeammateSave({ name: "nimbus", duty: "Captain", enabled: true }, roster, 2000, "Nimbus"),
      /reserved for Nimbus/,
    );
    const namedCaptain = validateTeammateSave({ name: "Nimbus", duty: "Captain", enabled: true }, roster, 2000, "CoCo");
    assert.equal(namedCaptain.name, "Nimbus");

    const sameDuty = validateTeammateSave(
      { id: first.id, name: "Scope Lead", duty: first.duty, enabled: false },
      roster,
      3000,
    );
    assert.equal(sameDuty.dutyVersion, 1);
    assert.equal(sameDuty.enabled, false);

    const newDuty = validateTeammateSave(
      { id: first.id, name: "Scope Lead", duty: "Verify scope and write checklists.", enabled: true },
      roster,
      4000,
    );
    assert.equal(newDuty.dutyVersion, 2);
  });

  it("computes execution lock from active works and handovers", () => {
    const works = [
      { status: "executing" as const, assignee: { memberId: "tm-1", memberName: "A", dutyVersion: 1, reason: "", assignedAt: 1 } },
      { status: "queued" as const, assignee: { memberId: "tm-2", memberName: "B", dutyVersion: 1, reason: "", assignedAt: 1 } },
      { status: "completed" as const, assignee: { memberId: "tm-3", memberName: "C", dutyVersion: 1, reason: "", assignedAt: 1 } },
      { status: "executing" as const, assignee: { memberId: COCO_CAPTAIN_ID, memberName: "CoCo", dutyVersion: 1, reason: "", assignedAt: 1 } },
    ];
    const handovers = [
      { status: "pending_turn" as const, assignee: { memberId: "tm-4", memberName: "D", dutyVersion: 1, reason: "", assignedAt: 1 } },
      { status: "released" as const, assignee: { memberId: "tm-5", memberName: "E", dutyVersion: 1, reason: "", assignedAt: 1 } },
    ];
    assert.deepEqual(busyTeammateIds(works, handovers).sort(), ["tm-1", "tm-4"]);
    assert.equal(isTeammateLocked("tm-1", works, handovers), true);
    assert.equal(isTeammateLocked("tm-2", works, handovers), false);
    assert.equal(isTeammateLocked("tm-4", works, handovers), true);
    assert.equal(isTeammateLocked("tm-5", works, handovers), false);
  });

  it("validates WebP avatar data URLs", () => {
    const parsed = parseAvatarWebpDataUrl(TINY_WEBP_DATA_URL);
    assert.equal(parsed.hash.length, 12);
    assert.ok(parsed.bytes.length > 12);
    assert.throws(() => parseAvatarWebpDataUrl("data:image/png;base64,AAAA"), /WebP/i);
    assert.throws(() => parseAvatarWebpDataUrl("data:image/webp;base64,bm90d2VicA=="), /Invalid WebP/i);
  });

  it("enforces teammate memory merge, replace, soft cap warning, and hard cap rejection", () => {
    const merged = applyTeammateMemoryUpdate("Checklist A", { content: "Checklist B", mode: "merge" });
    assert.equal(merged.body, "Checklist A\n\nChecklist B\n");
    assert.equal(merged.softCapExceeded, false);

    const overSoft = applyTeammateMemoryUpdate("", { content: "x".repeat(TEAMMATE_MEMORY_SOFT_CAP + 10), mode: "replace" });
    assert.equal(overSoft.softCapExceeded, true);

    assert.throws(
      () => applyTeammateMemoryUpdate("", { content: "x".repeat(TEAMMATE_MEMORY_HARD_CAP + 1), mode: "replace" }),
      /hard limit/i,
    );
  });

  it("validates built-in presetAvatarId values", () => {
    const valid = validateTeammateSave(
      { name: "Duck Auditor", duty: "Review changes.", enabled: true, presetAvatarId: "red-panda" },
      [],
      1000,
    );
    assert.equal(valid.presetAvatarId, "red-panda");

    assert.throws(
      () =>
        validateTeammateSave(
          { name: "Bad Avatar", duty: "Review changes.", enabled: true, presetAvatarId: "unknown-animal" },
          [],
          1000,
        ),
      /built-in avatar/i,
    );
  });

  it("enforces relaxed teammate name and duty length limits", () => {
    assert.ok(TEAMMATE_NAME_MAX_LEN >= 48);
    assert.ok(TEAMMATE_DUTY_MAX_LEN >= 480);
    const maxName = "A".repeat(TEAMMATE_NAME_MAX_LEN);
    const maxDuty = "D".repeat(TEAMMATE_DUTY_MAX_LEN);
    const saved = validateTeammateSave({ name: maxName, duty: maxDuty, enabled: true }, [], 1000);
    assert.equal(saved.name.length, TEAMMATE_NAME_MAX_LEN);
    assert.equal(saved.duty.length, TEAMMATE_DUTY_MAX_LEN);

    assert.throws(
      () => validateTeammateSave({ name: `${maxName}X`, duty: maxDuty, enabled: true }, [], 1000),
      new RegExp(`1–${TEAMMATE_NAME_MAX_LEN}`),
    );
    assert.throws(
      () => validateTeammateSave({ name: "Short Name", duty: `${maxDuty}X`, enabled: true }, [], 1000),
      new RegExp(`1–${TEAMMATE_DUTY_MAX_LEN}.*got ${TEAMMATE_DUTY_MAX_LEN + 1}.*shorten by at least 1`),
    );
  });

  it("normalizes and caps teammate AGENT.md content", () => {
    assert.equal(normalizeTeammateAgentPromptForSave("\uFEFF  # Reviewer\nFollow checklist.  "), "# Reviewer\nFollow checklist.\n");
    assert.equal(normalizeTeammateAgentPromptForSave("   \n  "), "");
    assert.equal(
      normalizeTeammateAgentPromptForSave("x".repeat(TEAMMATE_AGENT_PROMPT_MAX_LEN)).length,
      TEAMMATE_AGENT_PROMPT_MAX_LEN + 1,
    );
    assert.throws(
      () => normalizeTeammateAgentPromptForSave("x".repeat(TEAMMATE_AGENT_PROMPT_MAX_LEN + 1)),
      /limit/i,
    );
  });

  it("validates, preserves, updates, and clears optional teammate providerId", () => {
    const created = validateTeammateSave(
      { name: "Model Specialist", duty: "Handle deep reviews.", enabled: true, providerId: "  opus-provider  " },
      [],
      1000,
    );
    assert.equal(created.providerId, "opus-provider");

    const roster: CocoTeammate[] = [{ ...created }];
    const preserved = validateTeammateSave(
      { id: created.id, name: "Model Specialist", duty: "Handle deep reviews.", enabled: true },
      roster,
      2000,
    );
    assert.equal(preserved.providerId, "opus-provider");
    assert.equal(preserved.dutyVersion, 1);

    const clearedByNull = validateTeammateSave(
      { id: created.id, name: "Model Specialist", duty: "Handle deep reviews.", enabled: true, providerId: null },
      roster,
      3000,
    );
    assert.equal(clearedByNull.providerId, undefined);

    const clearedByBlank = validateTeammateSave(
      { id: created.id, name: "Model Specialist", duty: "Handle deep reviews.", enabled: true, providerId: "   " },
      roster,
      4000,
    );
    assert.equal(clearedByBlank.providerId, undefined);

    assert.throws(
      () =>
        validateTeammateSave(
          { name: "Bad Model", duty: "Test", enabled: true, providerId: "x".repeat(129) },
          [],
          5000,
        ),
      /Invalid teammate model/i,
    );
  });

  it("validates, preserves, and clears the per-turn token limit", () => {
    const created = validateTeammateSave(
      { name: "Budget Auditor", duty: "Audit token spend per turn.", enabled: true, turnTokenLimit: 250_000.7 },
      [],
      1000,
    );
    assert.equal(created.turnTokenLimit, 250_000);

    const roster: CocoTeammate[] = [{ ...created }];
    const preserved = validateTeammateSave(
      { id: created.id, name: "Budget Auditor", duty: "Audit token spend per turn.", enabled: true },
      roster,
      2000,
    );
    assert.equal(preserved.turnTokenLimit, 250_000);

    const cleared = validateTeammateSave(
      { id: created.id, name: "Budget Auditor", duty: "Audit token spend per turn.", enabled: true, turnTokenLimit: null },
      roster,
      3000,
    );
    assert.equal(cleared.turnTokenLimit, undefined);

    for (const bad of [0, -5, TEAMMATE_TURN_TOKEN_LIMIT_MAX + 1, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(
        () => validateTeammateSave({ name: "Bad Limit", duty: "Test", enabled: true, turnTokenLimit: bad }, [], 4000),
        /turn token limit/i,
      );
    }
    assert.throws(
      () =>
        validateTeammateSave(
          { name: "Bad Limit", duty: "Test", enabled: true, turnTokenLimit: "500" as unknown as number },
          [],
          5000,
        ),
      /Invalid teammate turn token limit/i,
    );

    assert.equal(teammateTurnTokenLimit({ turnTokenLimit: 20_000 }), 20_000);
    assert.equal(teammateTurnTokenLimit({ turnTokenLimit: 0 }), undefined);
    assert.equal(teammateTurnTokenLimit({ turnTokenLimit: Number.NaN }), undefined);
    assert.equal(teammateTurnTokenLimit(undefined), undefined);
  });
});
  it("stamps the current coordinator name on captain assignments", () => {
    assert.equal(captainAssignee("Handled directly", 1000).memberName, "CoCo");
    assert.equal(captainAssignee("Handled directly", 1000, true, "Nimbus").memberName, "Nimbus");
    assert.equal(captainAssignee("Handled directly", 1000, false, "  ").memberName, "CoCo");
  });

