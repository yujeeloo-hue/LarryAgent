export type TurnCheckpointFileAction = "added" | "edited" | "deleted" | "moved";

export type TurnCheckpointFileStatus = "active" | "reverted";

export type TurnCheckpointSkipReason = "too_large";

export type TurnCheckpointConflictReason =
  | "modified"
  | "deleted"
  | "created"
  | "unsaved"
  | "later_turn"
  | "earlier_turn";

export type TurnCheckpointDirection = "revert" | "reapply";

export type TurnCheckpointConflictPolicy =
  | "abort"
  | "skip"
  | "cascade"
  | "overwrite";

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
  cascadeTurnCount?: number;
  cascadeAnchorIds?: string[];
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
  cleanCount?: number;
  cascadeTurnCount?: number;
  conflicts: TurnCheckpointConflict[];
  checkpoint: TurnCheckpointSummary | null;
  updatedCheckpoints?: TurnCheckpointSummary[];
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
