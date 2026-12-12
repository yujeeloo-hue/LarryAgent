import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { upcomingScheduledRuns } from "./upcomingSchedule.js";
import type { CocoSchedule } from "./types.js";

const at = (h: number, m = 0, day = 29): number => new Date(2026, 9, day, h, m).getTime();
const schedule = (patch: Partial<CocoSchedule>): CocoSchedule => ({ id: "r", name: "Scheduled task", objective: "", mode: "fixed", scope: { all: true, workspaceIds: [], excludedWorkspaceIds: [] }, enabled: true, confirmed: true, fullPermissions: true, providerId: "", cadence: { kind: "day", time: "18:00" }, events: [], acceptance: [], nextRunAt: at(18), createdAt: 0, ...patch });

describe("upcomingScheduledRuns", () => {
  it("lists only enabled, confirmed scheduled tasks due within the next 12 hours, soonest first", () => {
    const runs = upcomingScheduledRuns([
      schedule({ id: "evening" }),
      schedule({ id: "noon", cadence: { kind: "day", time: "12:00" }, nextRunAt: at(12) }),
      schedule({ id: "late", cadence: { kind: "day", time: "22:00" }, nextRunAt: at(22) }),
      schedule({ id: "tomorrow", nextRunAt: at(18) + 86_400_000 }),
      schedule({ id: "paused", enabled: false }),
      schedule({ id: "draft", confirmed: false }),
      schedule({ id: "unscheduled", nextRunAt: 0 }),
    ], at(9));
    assert.deepEqual(runs.map(r => [r.scheduleId, r.runsInWindow]), [["noon", 1], ["evening", 1]]);
  });

  it("looks past midnight", () => {
    const runs = upcomingScheduledRuns([
      schedule({ id: "morning", cadence: { kind: "day", time: "06:00" }, nextRunAt: at(6, 0, 30) }),
      schedule({ id: "noon", cadence: { kind: "day", time: "12:00" }, nextRunAt: at(12, 0, 30) }),
    ], at(21));
    assert.deepEqual(runs.map(r => r.scheduleId), ["morning"]);
  });

  it("counts repeated runs in the window and marks overdue scheduled tasks as due now", () => {
    const [hourly] = upcomingScheduledRuns([schedule({ cadence: { kind: "hour", minute: 0 }, nextRunAt: at(22) })], at(21, 30));
    assert.equal(hourly!.runsInWindow, 12);
    const [overdue] = upcomingScheduledRuns([schedule({ cadence: { kind: "minute", n: 30 }, nextRunAt: at(23) })], at(23, 10));
    assert.equal(overdue!.due, true);
    assert.equal(overdue!.at, at(23));
    assert.equal(overdue!.runsInWindow, 24);
  });
});
