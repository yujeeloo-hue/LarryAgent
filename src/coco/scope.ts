import type { CocoSchedule, CocoSettings } from "./types.js";

export function scheduleCovers(schedule: Pick<CocoSchedule, "scope">, workspaceId: string): boolean {
  return !schedule.scope.excludedWorkspaceIds.includes(workspaceId) && (schedule.scope.all || schedule.scope.workspaceIds.includes(workspaceId));
}

export function inCocoScope(settings: Pick<CocoSettings, "excludedWorkspaceIds">, workspaceId: string, schedule?: Pick<CocoSchedule, "scope">): boolean {
  return !settings.excludedWorkspaceIds.includes(workspaceId) && (!schedule || scheduleCovers(schedule, workspaceId));
}

export function schedulesCover(schedules: readonly (CocoSchedule | undefined)[], workspaceId: string): boolean {
  return schedules.every(schedule => schedule !== undefined && scheduleCovers(schedule, workspaceId));
}

export function scheduleAuthorizes(schedule: CocoSchedule | undefined, workspaceId: string): boolean {
  return Boolean(schedule?.enabled && schedule.confirmed && scheduleCovers(schedule, workspaceId));
}

export function executionAuthority(settings: Pick<CocoSettings, "enabled" | "excludedWorkspaceIds">): { enabled: boolean; excludedWorkspaceIds: string[] } {
  return { enabled: settings.enabled, excludedWorkspaceIds: settings.excludedWorkspaceIds };
}
export function sameExecutionAuthority(a: Pick<CocoSettings, "enabled" | "excludedWorkspaceIds">, b: Pick<CocoSettings, "enabled" | "excludedWorkspaceIds">): boolean {
  return JSON.stringify(executionAuthority(a)) === JSON.stringify(executionAuthority(b));
}

export function deniedWorkspacePaths(workspaces: readonly { id: string; path: string }[], settings: Pick<CocoSettings, "excludedWorkspaceIds">, schedules: readonly (CocoSchedule | undefined)[] = []): string[] {
  return workspaces.filter(w => !inCocoScope(settings, w.id) || !schedulesCover(schedules, w.id)).map(w => w.path);
}

export function siblingWorkspacePaths(workspaces: readonly { id: string; path: string }[], ownWorkspaceId: string, settings: Pick<CocoSettings, "excludedWorkspaceIds">, schedules: readonly (CocoSchedule | undefined)[] = []): string[] {
  return workspaces.filter(w => w.id !== ownWorkspaceId && inCocoScope(settings, w.id) && schedulesCover(schedules, w.id)).map(w => w.path);
}
