export type TurnCheckpointFileAction = "added" | "edited" | "deleted" | "moved";

export type TurnCheckpointFileStatus = "active" | "reverted";

export type TurnCheckpointSkipReason = "too_large";

export type TurnCheckpointConflictReason =
  | "modified"
  | "deleted"
  | "created"
  | "unsaved";

export type TurnCheckpointDirection = "revert" | "reapply";

export type TurnCheckpointConflictPolicy = "abort" | "skip" | "overwrite";

export type TurnCheckpointFileSummary = {
  pathKey: string;
  displayPath: string;
  relativePath: string;
  name: string;
  movedFromKey?: string;
  movedFromDisplay?: string;
  movedFromRelative?: string;
  action: TurnCheckpointFileAction;
  status: TurnCheckpointFileStatus;
  insertions: number;
  deletions: number;
  binary: boolean;
  skipReason?: TurnCheckpointSkipReason;
  canReapply: boolean;
  existsOnDisk: boolean;
  companionKeys?: string[];
};

export type TurnCheckpointSummary = {
  id: string;
  sessionId: string;
  turnAnchorMessageId: string;
  ranShell: boolean;
  createdAt: number;
  updatedAt: number;
  files: TurnCheckpointFileSummary[];
};

export type TurnCheckpointApplyRequest = {
  sessionId: string;
  turnAnchorMessageId: string;
  pathKeys?: string[];
  direction: TurnCheckpointDirection;
  conflictPolicy: TurnCheckpointConflictPolicy;
  dirtyPaths?: string[];
};

export type TurnCheckpointConflict = {
  pathKey: string;
  displayPath: string;
  relativePath: string;
  reason: TurnCheckpointConflictReason;
};

export type TurnCheckpointApplyResult = {
  ok: boolean;
  abortedForConflicts?: boolean;
  appliedCount: number;
  skippedAlreadyCount: number;
  skippedTooLargeCount: number;
  skippedMissingBlobCount: number;
  skippedConflictCount: number;
  trashedCount: number;
  conflicts: TurnCheckpointConflict[];
  checkpoint: TurnCheckpointSummary | null;
  affectedPaths: string[];
  error?: string;
};

export type TurnCheckpointDiffResult = {
  before: string;
  after: string;
  binary: boolean;
  tooLarge?: boolean;
  truncated: boolean;
  missing?: boolean;
};

export type TurnCheckpointChangedEvent = {
  sessionId: string;
  turnAnchorMessageId: string;
};

export type WorkspaceChangesTarget = {
  workspacePath: string;
  relativePath?: string;
  sessionId?: string;
  turnAnchorMessageId?: string;
  pathKey?: string;
};
