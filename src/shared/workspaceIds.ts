export const COCO_HOME_WORKSPACE_ID = "coco-home";
export const COCO_TEAMMATE_WORKSPACE_PREFIX = "coco-teammate:";

export function teammateWorkspaceId(memberId: string): string {
  return `${COCO_TEAMMATE_WORKSPACE_PREFIX}${memberId}`;
}

export function teammateIdFromWorkspaceId(workspaceId: string): string | undefined {
  if (!workspaceId.startsWith(COCO_TEAMMATE_WORKSPACE_PREFIX)) return undefined;
  const id = workspaceId.slice(COCO_TEAMMATE_WORKSPACE_PREFIX.length);
  return id || undefined;
}

export function isTeammateWorkspaceId(workspaceId: string): boolean {
  return teammateIdFromWorkspaceId(workspaceId) !== undefined;
}

export function isCocoInternalWorkspaceId(workspaceId: string): boolean {
  return workspaceId === COCO_HOME_WORKSPACE_ID || isTeammateWorkspaceId(workspaceId);
}
