import type { CocoProjectLockManager } from "../coco/projectLock.js";
import { formatProjectLockHolder, projectLockedMessage } from "../coco/projectLock.js";
import { COCO_PROJECT_LOCK_DEFINITION } from "../coco/toolDefinitions.js";
import { ToolReturnCode } from "../session/returnCodes.js";
import type { RegisteredTool } from "../tools/types.js";

export type CocoLockableWorkspace = {
  id: string;
  name: string;
  path: string;
};

export function createCocoProjectLockTool(input: {
  locks: CocoProjectLockManager;
  workspaces(): readonly CocoLockableWorkspace[];
  owner(): {
    sessionId: string | undefined;
    ownerId: string;
    ownerName: string;
    workId?: string;
  };
  hasOtherActiveSession?(workspaceId: string, selfSessionId?: string): boolean;
  valid(): boolean;
}): RegisteredTool {
  const resolveWorkspace = (raw: unknown): CocoLockableWorkspace | undefined => {
    if (typeof raw !== "string") return undefined;
    const needle = raw.trim();
    if (!needle) return undefined;
    const lower = needle.toLowerCase();
    return input.workspaces().find(
      w => w.id === needle || w.name.trim().toLowerCase() === lower,
    );
  };

  const jsonResult = (payload: unknown, returnCode = ToolReturnCode.Success) => ({
    returnCode,
    content: [{ type: "text" as const, text: JSON.stringify(payload) }],
  });

  return {
    definition: COCO_PROJECT_LOCK_DEFINITION,
    execute: async args => {
      if (!input.valid()) {
        return {
          returnCode: ToolReturnCode.Cancelled,
          content: [{ type: "text", text: "This execution is no longer active." }],
        };
      }
      const action = typeof args.action === "string" && args.action.trim() ? args.action.trim() : "status";
      if (!["status", "lock", "unlock"].includes(action)) {
        return {
          returnCode: ToolReturnCode.InvalidArguments,
          content: [{ type: "text", text: 'action must be one of "status", "lock", "unlock".' }],
        };
      }

      const owner = input.owner();
      const rawWs = typeof args.workspace_id === "string" ? args.workspace_id.trim() : "";

      if (action === "status") {
        if (rawWs) {
          const project = resolveWorkspace(rawWs);
          if (!project) {
            return {
              returnCode: ToolReturnCode.NotFound,
              content: [{ type: "text", text: `Workspace "${rawWs}" is excluded or unavailable.` }],
            };
          }
          const lock = input.locks.get(project.id);
          return jsonResult({
            workspaceId: project.id,
            workspaceName: project.name,
            locked: Boolean(lock),
            ...(lock ? { lock, holder: formatProjectLockHolder(lock) } : {}),
          });
        }
        const allowed = new Set(input.workspaces().map(w => w.id));
        const locks = input.locks.list().filter(lock => allowed.has(lock.workspaceId));
        return jsonResult({
          locks: locks.map(lock => ({ ...lock, holder: formatProjectLockHolder(lock) })),
        });
      }

      if (!owner.sessionId) {
        return {
          returnCode: ToolReturnCode.GenericFailure,
          content: [{ type: "text", text: "No active session is bound to acquire or release a project lock." }],
        };
      }

      if (action === "lock") {
        if (!rawWs) {
          return {
            returnCode: ToolReturnCode.InvalidArguments,
            content: [{ type: "text", text: "action=lock requires workspace_id." }],
          };
        }
        const project = resolveWorkspace(rawWs);
        if (!project) {
          return {
            returnCode: ToolReturnCode.NotFound,
            content: [{ type: "text", text: `Workspace "${rawWs}" is excluded or unavailable.` }],
          };
        }
        if (input.hasOtherActiveSession?.(project.id, owner.sessionId)) {
          return {
            returnCode: ToolReturnCode.PermissionDenied,
            content: [{ type: "text", text: `Project "${project.name}" currently has another active session running.` }],
          };
        }
        const reason = typeof args.reason === "string" && args.reason.trim() ? args.reason.trim().slice(0, 200) : "manual_lock";
        const acquired = input.locks.acquire({
          workspaceId: project.id,
          workspaceName: project.name,
          ownerSessionId: owner.sessionId,
          ownerId: owner.ownerId,
          ownerName: owner.ownerName,
          ...(owner.workId ? { workId: owner.workId } : {}),
          reason,
        });
        if (!acquired.ok) {
          return {
            returnCode: ToolReturnCode.PermissionDenied,
            content: [{ type: "text", text: projectLockedMessage(acquired.holder) }],
          };
        }
        return jsonResult({
          locked: true,
          reentrant: acquired.reentrant,
          lock: acquired.lock,
          holder: formatProjectLockHolder(acquired.lock),
        });
      }

      if (!rawWs) {
        const released = input.locks.releaseBySession(owner.sessionId);
        return jsonResult({
          released: released.map(lock => ({
            workspaceId: lock.workspaceId,
            workspaceName: lock.workspaceName,
          })),
          count: released.length,
        });
      }

      const project = resolveWorkspace(rawWs);
      if (!project) {
        return {
          returnCode: ToolReturnCode.NotFound,
          content: [{ type: "text", text: `Workspace "${rawWs}" is excluded or unavailable.` }],
        };
      }
      const outcome = input.locks.release(project.id, owner.sessionId);
      if (outcome.holder) {
        return {
          returnCode: ToolReturnCode.PermissionDenied,
          content: [{ type: "text", text: `Cannot unlock "${project.name}" — it is currently locked by ${formatProjectLockHolder(outcome.holder)}.` }],
        };
      }
      return jsonResult({
        workspaceId: project.id,
        workspaceName: project.name,
        released: outcome.released,
        ...(outcome.autoCleared ? { autoCleared: true } : {}),
      });
    },
  };
}
