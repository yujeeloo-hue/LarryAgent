import { isVisibleWorkspaceSession } from "../../../shared/workspaceSessionPages.js";
import type { SessionListItem } from "../navigation/types.js";

function canCacheDevWorkspaceSession(
  summary: SessionListItem,
  workspaceId: string,
): boolean {
  return (
    !summary.archived &&
    summary.workspaceId === workspaceId &&
    (summary.type ?? "agent") === "agent" &&
    summary.source !== "coco_chat" &&
    summary.source !== "coco_internal"
  );
}

export class DevModeWorkspaceSessionStore {
  private readonly byWorkspace = new Map<string, SessionListItem[]>();

  setWorkspaceSessions(
    workspaceId: string,
    rows: readonly SessionListItem[],
  ): void {
    this.byWorkspace.set(
      workspaceId,
      rows.filter((row) => canCacheDevWorkspaceSession(row, workspaceId)),
    );
  }

  applySessionUpdated(summary: SessionListItem): void {
    for (const [workspaceId, rows] of this.byWorkspace) {
      const next = rows.filter((row) => row.id !== summary.id);
      if (canCacheDevWorkspaceSession(summary, workspaceId)) {
        next.push(summary);
      }
      if (next.length !== rows.length || next.at(-1) === summary) {
        next.sort((a, b) => b.updatedAt - a.updatedAt);
        this.byWorkspace.set(workspaceId, next);
      }
    }
  }

  applySessionDeleted(sessionId: string): void {
    for (const [workspaceId, rows] of this.byWorkspace) {
      this.byWorkspace.set(
        workspaceId,
        rows.filter((row) => row.id !== sessionId),
      );
    }
  }

  findById(sessionId: string): SessionListItem | undefined {
    for (const rows of this.byWorkspace.values()) {
      const found = rows.find((row) => row.id === sessionId);
      if (found) return found;
    }
    return undefined;
  }

  getVisibleSessions(
    workspaceId: string,
    fallbackRows: readonly SessionListItem[],
    cocoHandoverIds: ReadonlySet<string>,
  ): SessionListItem[] {
    const rows = this.byWorkspace.get(workspaceId) ?? fallbackRows;
    return rows.filter(
      (s) =>
        s.workspaceId === workspaceId &&
        isVisibleWorkspaceSession(s, cocoHandoverIds),
    );
  }
}

export function selectDevModeDeleteSuccessor(
  rows: readonly SessionListItem[],
  deletedSessionId: string,
  cocoHandoverIds: ReadonlySet<string>,
): string | undefined {
  const visible = rows.filter((s) =>
    isVisibleWorkspaceSession(s, cocoHandoverIds),
  );
  const index = visible.findIndex((s) => s.id === deletedSessionId);
  return index >= 0
    ? visible[index + 1]?.id ?? visible[index - 1]?.id
    : undefined;
}
