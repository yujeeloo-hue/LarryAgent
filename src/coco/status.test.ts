import assert from "node:assert/strict";
import { test } from "node:test";
import {
  abnormalInterruption,
  cocoActiveTasksForDisable,
  cocoActiveTasksForSchedule,
  cocoActiveTasksForWorkspaces,
  isWorkPrioritized,
  pausedForBudget,
  stoppedByUser,
  USER_PRIORITY,
} from "./status.js";

test("isWorkPrioritized only settles at the user priority ceiling", () => {
  assert.equal(isWorkPrioritized({ priority: 50 }), false);
  assert.equal(isWorkPrioritized({ priority: USER_PRIORITY, prioritySource: "coco" }), false);
  assert.equal(isWorkPrioritized({ priority: USER_PRIORITY - 1, prioritySource: "user" }), false);
  assert.equal(isWorkPrioritized({ priority: USER_PRIORITY, prioritySource: "user" }), true);
});

test("pausedForBudget is only coco_budget", () => {
  assert.equal(pausedForBudget(undefined), false);
  assert.equal(pausedForBudget({ state: "running" }), false);
  assert.equal(pausedForBudget({ state: "user_paused" }), false);
  assert.equal(pausedForBudget({ state: "user_stopped" }), false);
  assert.equal(pausedForBudget({ state: "coco_budget" }), true);
  assert.equal(pausedForBudget({ state: "completed", requestedStop: "coco_budget" }), true);
  assert.equal(pausedForBudget({ state: "running", requestedStop: "user_paused" }), false);
});

test("abnormalInterruption is a journal fact and ignores a still-active turn", () => {
  assert.equal(abnormalInterruption(undefined), false);
  assert.equal(abnormalInterruption({ state: "interrupted" }), true);
  assert.equal(abnormalInterruption({ state: "failed" }), true);
  assert.equal(abnormalInterruption({ state: "shutdown" }), true);
  assert.equal(abnormalInterruption({ state: "coco_stopped" }), true);
  assert.equal(abnormalInterruption({ state: "running" }), true);
  assert.equal(abnormalInterruption({ state: "running" }, true), false);
  assert.equal(abnormalInterruption({ state: "completed" }), false);
  assert.equal(abnormalInterruption({ state: "user_stopped" }), false);
  assert.equal(abnormalInterruption({ state: "coco_budget" }), false);
});

test("stoppedByUser stays distinct from budget soft-pause", () => {
  assert.equal(stoppedByUser({ state: "user_paused" }), true);
  assert.equal(stoppedByUser({ state: "user_stopped" }), true);
  assert.equal(stoppedByUser({ state: "running", requestedStop: "user_paused" }), true);
  assert.equal(stoppedByUser({ state: "coco_budget" }), false);
  assert.equal(stoppedByUser({ state: "completed", requestedStop: "coco_budget" }), false);
  assert.equal(stoppedByUser({ state: "coco_stopped" }), false);
});

test("active task summaries count in-flight works, parked asks, and non-greet jobs accurately", () => {
  const snapshot = {
    work: [
      { id: "w1", workspaceId: "p1", status: "executing" as const, scheduleIds: ["s1"] },
      { id: "w2", workspaceId: "p2", status: "to_decide" as const, scheduleIds: [] },
      { id: "w3", workspaceId: "p2", status: "to_decide" as const, scheduleIds: [] },
      { id: "w4", workspaceId: "p1", status: "waiting" as const, waitingForSession: true, scheduleIds: [] },
      { id: "w5", workspaceId: "p1", status: "waiting" as const, waitingForSession: false, scheduleIds: ["s1"] },
    ],
    parkedWorkIds: ["w2"],
    chatJob: { id: "g1", kind: "greet" as const, status: "running" as const, at: 0, priority: 0 },
    pendingPlans: [{ requestId: "p-1", title: "Plan", status: "running" as const }],
    runningScheduleIds: ["s2"],
    mentionPendingIds: [],
  } as unknown as import("./types.js").CocoSnapshot;

  const forDisable = cocoActiveTasksForDisable(snapshot);
  assert.equal(forDisable.workCount, 3);
  assert.equal(forDisable.operationCount, 2);
  assert.equal(forDisable.total, 5);

  assert.equal(cocoActiveTasksForWorkspaces(snapshot, ["p1"]).total, 2);
  assert.equal(cocoActiveTasksForWorkspaces(snapshot, ["p2"]).total, 1);
  assert.equal(cocoActiveTasksForSchedule(snapshot, "s1").total, 1);
  assert.equal(cocoActiveTasksForSchedule(snapshot, "s2").total, 1);
});
