export type TimestampMs = number;

export type Workspace = {
  id: string;
  name: string;
  path: string;
  origin: "user" | "coco";
  createdAt: TimestampMs;
  updatedAt: TimestampMs;
};

export {
  COCO_HOME_WORKSPACE_ID,
  COCO_TEAMMATE_WORKSPACE_PREFIX,
  teammateWorkspaceId,
  teammateIdFromWorkspaceId,
  isTeammateWorkspaceId,
  isCocoInternalWorkspaceId,
} from "../shared/workspaceIds.js";


export type CreateWorkspaceInput = {
  name: string;
  path: string;
};

export type UpdateWorkspaceInput = {
  id: string;
  name?: string;
  path?: string;
};
