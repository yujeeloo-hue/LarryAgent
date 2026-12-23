import type { CocoSnapshot, CocoWork, CocoWorkStatus } from "./types.js";

export const TERMINAL_WORK_STATUSES: readonly CocoWorkStatus[] = ["completed", "cancelled"];
export const ACTIVE_WORK_STATUSES: readonly CocoWorkStatus[] = ["executing", "recovering", "verifying"];
export const WORKSPACE_BUSY_STATUSES: readonly CocoWorkStatus[] = ["executing", "recovering", "verifying", "waiting"];

export const USER_PRIORITY = 100;

export const isWorkPrioritized = (work: Pick<CocoWork, "priority" | "prioritySource">): boolean =>
  work.prioritySource === "user" && work.priority >= USER_PRIORITY;

export const isTerminalWork = (status: CocoWorkStatus): boolean => TERMINAL_WORK_STATUSES.includes(status);
export const isActiveWork = (status: CocoWorkStatus): boolean => ACTIVE_WORK_STATUSES.includes(status);
export const occupiesWorkspace = (status: CocoWorkStatus): boolean => WORKSPACE_BUSY_STATUSES.includes(status);

export const isWorkInFlight = (
  work: Pick<CocoWork, "id" | "status" | "waitingForSession">,
  parkedWorkIds?: ReadonlySet<string>,
): boolean =>
  isActiveWork(work.status)
  || (work.status === "waiting" && work.waitingForSession === true)
  || Boolean(parkedWorkIds?.has(work.id));

export function cocoActiveTasksForDisable(
  snapshot: Pick<
    CocoSnapshot,
    "work" | "parkedWorkIds" | "chatJob" | "planningJob" | "executionJob" | "activeJob" | "pendingPlans" | "runningScheduleIds" | "mentionPendingIds"
  >,
): { workCount: number; operationCount: number; total: number } {
  const parked = new Set(snapshot.parkedWorkIds ?? []);
  const activeWorks = snapshot.work.filter(work => isWorkInFlight(work, parked));
  const workIds = new Set(activeWorks.map(work => work.id));
  const chatOp = snapshot.chatJob && snapshot.chatJob.kind !== "greet" ? 1 : 0;
  const planOps = (snapshot.pendingPlans ?? []).length;
  const schedOps = (snapshot.runningScheduleIds ?? []).length;
  const extraExec = snapshot.executionJob?.workId && !workIds.has(snapshot.executionJob.workId) ? 1 : 0;
  const extraActive = snapshot.activeJob
    && !["plan", "inspect"].includes(snapshot.activeJob.kind)
    && (!snapshot.activeJob.workId || !workIds.has(snapshot.activeJob.workId))
    ? 1
    : 0;
  const mentionOps = (snapshot.mentionPendingIds ?? []).length;
  const workCount = activeWorks.length + extraExec;
  const operationCount = chatOp + planOps + schedOps + extraActive + mentionOps;
  return { workCount, operationCount, total: workCount + operationCount };
}

export function cocoActiveTasksForWorkspaces(
  snapshot: Pick<CocoSnapshot, "work" | "parkedWorkIds" | "executionJob" | "activeJob">,
  workspaceIds: readonly string[],
): { workCount: number; total: number } {
  const target = new Set(workspaceIds);
  const parked = new Set(snapshot.parkedWorkIds ?? []);
  const matched = snapshot.work.filter(work =>
    target.has(work.workspaceId)
    && (isWorkInFlight(work, parked) || snapshot.executionJob?.workId === work.id || snapshot.activeJob?.workId === work.id),
  );
  return { workCount: matched.length, total: matched.length };
}

export function cocoActiveTasksForSchedule(
  snapshot: Pick<CocoSnapshot, "work" | "parkedWorkIds" | "runningScheduleIds" | "executionJob" | "activeJob">,
  scheduleId: string,
): { workCount: number; runningInspect: boolean; total: number } {
  const parked = new Set(snapshot.parkedWorkIds ?? []);
  const runningInspect = (snapshot.runningScheduleIds ?? []).includes(scheduleId);
  const matched = snapshot.work.filter(work =>
    work.scheduleIds.includes(scheduleId)
    && (isWorkInFlight(work, parked) || snapshot.executionJob?.workId === work.id || snapshot.activeJob?.workId === work.id),
  );
  return {
    workCount: matched.length,
    runningInspect,
    total: matched.length + (runningInspect ? 1 : 0),
  };
}

export const isCocoUnavailable = (state: CocoSnapshot["state"] | undefined): boolean => state === "blocked" || state === "stopping";

export function stoppedByUser(lifecycle: { state: string; requestedStop?: string | undefined } | undefined): boolean {
  if (!lifecycle) return false;
  return [lifecycle.state, lifecycle.requestedStop].some(state => state === "user_stopped" || state === "user_paused");
}

export function abnormalInterruption(lifecycle: { state: string } | undefined, turnActive = false): boolean {
  if (!lifecycle || turnActive) return false;
  return ["interrupted", "failed", "shutdown", "coco_stopped", "running"].includes(lifecycle.state);
}

export function pausedForBudget(lifecycle: { state: string; requestedStop?: string | undefined } | undefined): boolean {
  if (!lifecycle) return false;
  return [lifecycle.state, lifecycle.requestedStop].some(state => state === "coco_budget");
}

export function workRank(work: Pick<CocoWork, "prioritySource" | "priority" | "deadlineAt">, waitingSince: number, now: number): number {
  const urgent = work.deadlineAt ? Math.max(0, 50 - (work.deadlineAt - now) / 3600000) : 0;
  return (work.prioritySource === "user" ? 1000 : 0) + work.priority + urgent + Math.min(30, (now - waitingSince) / 3600000);
}
