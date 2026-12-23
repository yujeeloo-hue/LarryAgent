import type { RemoteCocoAvatarImages } from "../../../src/remote/cocoAvatars.js";
import type { PeerAvatar } from "../../../src/network/types.js";
import type {
  CocoProfile,
  CocoProfileSaveInput,
} from "../../../src/coco/profile.js";
import type {
  CocoChatControl,
  CocoCriterion,
  CocoMessage,
  CocoReport,
  CocoSettings,
  CocoSnapshot as DeviceCocoSnapshot,
  CocoTeamChatMessage,
  CocoTeammate,
  CocoTeammateAgentPromptReadResult,
  CocoTeammateSaveInput,
  CocoTimelineEntry,
  CocoWorkResult,
  CocoWorkStatus,
} from "../../../src/coco/types.js";

import type { CliAgentId, Session as StoredSession, SessionStatus, Message, MessagePart, ToolResultPart } from "../../../src/session/types.js";
import type { SessionSummary, StartTurnResponse, QueuedPrompt, QueuedPromptMode, EnqueuePromptResponse, PromptQueueMutationResponse } from "../../../src/agent/ipcTypes.js";
import type { StreamEvent } from "../../../src/llm/streamEvents.js";
import type { UserAskAnswer } from "../../../src/tools/types.js";
import type { ReasoningEffort } from "../../../src/llm/reasoningEffort.js";

export type { CliAgentId, SessionStatus, Message, MessagePart, ToolResultPart, SessionSummary, StartTurnResponse, QueuedPrompt, QueuedPromptMode, EnqueuePromptResponse, PromptQueueMutationResponse, StreamEvent, UserAskAnswer, ReasoningEffort };

export type RemoteCliAgentProject = {
  id: string;
  agentId: CliAgentId;
  name: string;
  path: string;
};

export type RemoteCliAgentEntry = {
  agentId: CliAgentId;
  probe: {
    status: "ready" | "auth_required" | "missing" | "error";
    models: Array<{
      id: string;
      label: string;
      isDefault?: boolean;
      reasoningLevels?: ComposerReasoningEffort[];
      defaultReasoningEffort?: ComposerReasoningEffort;
    }>;
    defaultModel?: string;
  };
  config: {
    enabled: boolean;
    defaultFullPermissions: boolean;
    defaultModel?: string;
    modelReasoningEfforts?: Record<string, ComposerReasoningEffort>;
  };
  projects: RemoteCliAgentProject[];
};

export type RemoteCliAgentsSnapshot = {
  agents: RemoteCliAgentEntry[];
  sessions: SessionSummary[];
  sidebarCollapsedAgents?: CliAgentId[];
};

export type RemoteToolApprovalPayload = {
  requestId: string;
  sessionId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  expiresAt: number;
};

export type Session = StoredSession & {
  pendingUserAsk?: (NonNullable<StoredSession["pendingUserAsk"]> & { handoffQrPng?: string }) | null;
};

export type SessionMessageWindowInfo = {
  firstMessageId: string | null;
  hasMore: boolean;
  remainingTurns: number;
};

export type SessionTailResult = {
  session: Session;
  window: SessionMessageWindowInfo;
};

export type SessionMessageWindow = SessionMessageWindowInfo & {
  messages: Message[];
};

export type ComposerReasoningEffort = ReasoningEffort;

export const COMPOSER_EFFORT_LEVELS: ReadonlyArray<{
  id: ComposerReasoningEffort;
  short: string;
  name: string;
}> = [
  { id: "off", short: "OFF", name: "Off" },
  { id: "minimal", short: "MIN", name: "Minimal" },
  { id: "low", short: "LOW", name: "Low" },
  { id: "medium", short: "MED", name: "Medium" },
  { id: "high", short: "HIGH", name: "High" },
  { id: "xhigh", short: "XHIGH", name: "Extra high" },
  { id: "max", short: "MAX", name: "Max" },
];

export const DEFAULT_EFFORT_LEVELS: readonly ComposerReasoningEffort[] = [
  "off",
  "low",
  "medium",
  "high",
  "max",
];

export function isComposerReasoningEffort(
  value: unknown,
): value is ComposerReasoningEffort {
  return COMPOSER_EFFORT_LEVELS.some((level) => level.id === value);
}

export type ConsoleStreamEvent =
  | StreamEvent
  | {
      type: "user_ask";
      ask: {
        requestId: string;
        sessionId: string;
        toolCallId: string;
        question: string;
        detail?: string;
        options: string[];
        optionDetails?: import("../../../src/shared/askUser.js").UserAskOption[];
        allowCustom: boolean;
        allowMultiple: boolean;
        handoffQrPng?: string;
      };
    }
  | {
      type: "user_ask_dismiss";
      requestId: string;
      sessionId: string;
      toolCallId: string;
    }
  | {
      type: "tool_approval";
      approval: RemoteToolApprovalPayload;
    }
  | {
      type: "tool_approval_dismiss";
      requestId: string;
      sessionId: string;
    }
  | {
      type: "session_deleted";
      sessionId: string;
    }
  | {
      type: "providers_changed";
    };

export interface DeviceSummary {
  deviceId: string;
  name: string;
  platform: string;
  version: string;
  avatar?: PeerAvatar | undefined;
  online: boolean;
  firstSeen: number;
  lastSeen: number;
  blocked: boolean;
  keyId?: string;
  keyName?: string;
  runningSessions?: number;
  ip?: string;
  ua?: string;
  ipHistory?: Array<{ ip: string; ts: number }>;
  caps?: string[];
  maintenance?: DeviceMaintenanceState;
}

export interface DeviceMaintenanceState {
  phase: "idle" | "queued" | "running" | "done" | "failed";
  id?: string;
  source?: string;
  version?: string;
  error?: string;
  logTail?: string;
  step?: "download" | "verify" | "extract" | "smoke" | "install" | "switch" | "units" | "restart";
  progress?: {
    receivedBytes: number;
    totalBytes?: number;
    bytesPerSec?: number;
    pct?: number;
  };
  ts: number;
}

export interface DeviceExecResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
  durationMs: number;
}

export interface KeySummary {
  id: string;
  name: string;
  keyTail: string;
  createdAt: number;
  deviceCount: number;
}

export interface AuditEntry {
  ts: number;
  actor: string;
  action: string;
  detail?: string;
}

export interface PromptLogEntry {
  ts: number;
  deviceId: string;
  deviceName: string;
  keyId: string;
  keyName: string;
  actor: string;
  action: string;
  sessionId?: string;
  text: string;
}

export interface ServerInfo {
  version: string;
  uptimeSec: number;
  devicesOnline: number;
  devicesRegistered: number;
  viewers: number;
  rssMB: number;
}

export type DeviceAction =
  | "listSessions"
  | "listWorkspaceSessionPages"
  | "listWorkspaces"
  | "browseDir"
  | "createWorkspace"
  | "getSession"
  | "getSessionTail"
  | "getMessagesBefore"
  | "deleteSession"
  | "getHiddenToolCards"
  | "listComposerOptions"
  | "listPromptQueue"
  | "startTurn"
  | "cancelTurn"
  | "takePromptRestore"
  | "pauseTurn"
  | "resumeTurn"
  | "enqueuePrompt"
  | "promoteQueuedPrompt"
  | "deferQueuedPrompt"
  | "removeQueuedPrompt"
  | "updateQueuedPromptText"
  | "moveQueuedPromptToFront"
  | "uploadAttachment"
  | "setSessionProvider"
  | "setComposerPrefs"
  | "respondUserAsk"
  | "respondToolApproval"
  | "listPendingToolApprovals"
  | "listCliAgents"
  | "approvePlan"
  | "discardPlan"
  | "readTextFile"
  | "filterExistingFiles"
  | "getPathsDiffStats"
  | "deviceStatus"
  | "restartDevice"
  | "updateDevice"
  | "rebootDevice"
  | "checkUpdate"
  | "setUpdateServerUrl"
  | "deviceExec"
  | "listSyncProviders"
  | "exportSyncProvider"
  | "upsertSyncProvider"
  | "removeSyncProvider"
  | "listSyncMcpServers"
  | "exportSyncMcpServer"
  | "upsertSyncMcpServer"
  | "removeSyncMcpServer"
  | "listSyncSkills"
  | "exportSyncSkill"
  | "upsertSyncSkill"
  | "removeSyncSkill"
  | "listSyncDecisionModel"
  | "exportSyncDecisionModel"
  | "upsertSyncDecisionModel"
  | "removeSyncDecisionModel"
  | "listSyncImageGenProviders"
  | "exportSyncImageGenProvider"
  | "upsertSyncImageGenProvider"
  | "setActiveSyncImageGenProvider"
  | "removeSyncImageGenProvider"
  | "cocoSnapshot"
  | "cocoCommand"
  | "cocoReadProfile"
  | "cocoSaveProfile"
  | "cocoReadTeammateAgentPrompt"
  | "cocoWorkResults"
  | "peerMessage";

export interface ComposerWorkflowOption {
  id: string;
  name: string;
  color?: string;
}

export interface ComposerOptions {
  providers: Array<{
    id: string;
    name: string;
    modelId: string;
    reasoningLevels?: ComposerReasoningEffort[];
    reasoningDefaultLevel?: ComposerReasoningEffort;
  }>;
  activeProviderId: string;
  defaults: {
    composerInfinite: boolean;
    reasoningEffort: ComposerReasoningEffort;
    reasoningEffortMax?: boolean;
    contextLimitTokens?: number;
  };
  remoteMode: "readonly" | "full";
  workflows?: ComposerWorkflowOption[];
}

export interface RemoteAttachmentDraft {
  path: string;
  name: string;
  kind: "image" | "file" | "audio" | "video" | "source_code";
  mimeType: string;
  sizeBytes?: number;
}

export interface DeviceEventEnvelope {
  deviceId: string;
  sessionId: string;
  event: ConsoleStreamEvent;
}


export type {
  CocoCriterion,
  CocoProfile,
  CocoProfileSaveInput,
  CocoReport,
  CocoSettings,
  CocoTeamChatMessage,
  CocoTeammate,
  CocoTeammateAgentPromptReadResult,
  CocoTeammateSaveInput,
  CocoTimelineEntry,
  CocoWorkResult,
  CocoWorkStatus,
};

export type CocoWorkSummary = Pick<
  DeviceCocoSnapshot["work"][number],
  "id" | "title" | "status" | "updatedAt" | "revision" | "timeline"
> & Partial<Pick<
  DeviceCocoSnapshot["work"][number],
  "objective" | "summary" | "workspaceId" | "createdAt" | "assignee" | "acceptance" | "sessionId" | "observeSessionId"
>>;

export type CocoVerificationSummary = Pick<
  DeviceCocoSnapshot["verifications"][number],
  "workId" | "revision" | "passed" | "at"
> & Partial<Pick<
  DeviceCocoSnapshot["verifications"][number],
  "id" | "summary" | "checks"
>>;

export type CocoAttemptSummary = Pick<
  DeviceCocoSnapshot["attempts"][number],
  "id" | "workId" | "revision" | "startedAt" | "status"
> & Partial<Pick<
  DeviceCocoSnapshot["attempts"][number],
  "resultRevision" | "endedAt" | "memberId" | "memberName" | "summary"
>>;

export type CocoSnapshot = Pick<DeviceCocoSnapshot,
  "state" | "chat" | "chatJob" | "error" | "busyTeammateIds" | "teamChatMessages" | "teammates" | "mentionPendingIds" | "cocoAvatar" | "cocoName"
> & {
  settings: DeviceCocoSnapshot["settings"];
  messages: CocoMessage[];
  reports: CocoReport[];
  avatarImages?: RemoteCocoAvatarImages;
  work: CocoWorkSummary[];
  verifications?: CocoVerificationSummary[];
  attempts?: CocoAttemptSummary[];
  workspaces?: Array<{ id: string; name: string }>;
};

export type CocoCommand = CocoChatControl
  | { type: "teamChat"; text: string; mentionIds: string[] }
  | { type: "chat"; text: string }
  | { type: "teammate"; action: "save"; teammate: CocoTeammateSaveInput }
  | { type: "teammate"; action: "delete"; id: string }
  | { type: "settings"; settings: CocoSettings };
