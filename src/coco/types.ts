import type { Cadence } from "../loops/schedule.js";
import type { ReasoningEffort } from "../llm/reasoningEffort.js";
import type { JsonObject } from "../session/types.js";
import type { CocoDecisionPrompt } from "./decisionPrompt.js";
import type { CocoProfileAvatar } from "./profile.js";
import type { CocoPluginWakeRules, CocoWakeSettings } from "./wakeSettings.js";
import type {
  PluginCocoContextHints,
  PluginCocoReplyHint,
  PluginCocoWakeOption,
  PluginCocoWakeUrgency,
} from "../plugins/types.js";
export type { CocoDecisionPrompt } from "./decisionPrompt.js";

export type CocoToolApproval = { id: string; workId: string; revision: number; scope: string; toolName: string; arguments: JsonObject; reason: string; at: number; status: "pending" | "approved" | "denied" | "consumed" };

export type CocoScope = { all: boolean; workspaceIds: string[]; excludedWorkspaceIds: string[] };
export type CocoSettings = {
  enabled: boolean;
  providerId: string;
  fastProviderId?: string | undefined;
  dailyTokens: number;
  timezone: string;
  excludedWorkspaceIds: string[];
  fullPermissions: boolean;
  /** Fail CoCo Shell instead of running unscoped on platforms without an exclusion backend. */
  strictShellExclusions?: boolean | undefined;
  heartbeatMinutes: number;
  wakeEvents?: CocoWakeSettings;
  pluginWakeRules?: CocoPluginWakeRules;
  repairLimit: number;
  reportTime: string;
  historyRetentionDays: number;
  compactTriggerRatio?: number | undefined;
  iterationProtectTokenRatio?: number | undefined;
};
export type CocoWorkStatus = "draft" | "queued" | "executing" | "recovering" | "verifying" | "waiting" | "to_decide" | "completed" | "cancelled";
export type CocoTimelineEntry = { at: number; text: string; status?: CocoWorkStatus; revision?: number };
export type CocoWorkResult = {
  id: string; workId: string; revision: number; attemptId?: string; sessionId?: string;
  at: number; capturedAt: number; title: string; markdown: string;
  source: "report" | "file" | "message"; path?: string; messageId?: string; imported?: boolean;
};
export type CocoCriterion = { id: string; description: string; kind: "review" | "file_exists" | "file_contains" | "command_succeeded"; path?: string | undefined; text?: string | undefined; command?: string | undefined };
export type CocoTeammateAvatar = {
  hash: string;
  fileName: string;
  path?: string | undefined;
  mimeType: "image/webp";
  width: number;
  height: number;
  updatedAt: number;
};

export type CocoTeammate = {
  id: string;
  name: string;
  duty: string;
  dutyVersion: number;
  enabled: boolean;
  providerId?: string | undefined;
  turnTokenLimit?: number | undefined;
  avatar?: CocoTeammateAvatar | undefined;
  presetAvatarId?: string | undefined;
  createdAt: number;
  updatedAt: number;
};

export type CocoTeammateBrief = {
  id: string;
  name: string;
  duty: string;
  enabled: boolean;
  busy: boolean;
  memory?: string | undefined;
};

export type CocoWorkAssignee = {
  memberId: string;
  memberName: string;
  dutyVersion: number;
  reason: string;
  assignedAt: number;
  explicit?: boolean | undefined;
  rosterSignature?: string | undefined;
};

export type CocoPeerOrigin = {
  shortId: string;
  fromName: string;
  senderRole: "coco" | "user";
  messageId: string;
  hop: number;
};

export type CocoPluginOrigin = {
  pluginDir: string;
  pluginName?: string | undefined;
  event: string;
  eventId?: string | undefined;
  conversationId: string;
  replyToMessageId?: string | undefined;
  senderName?: string | undefined;
};

export type CocoSessionHandover = {
  id: string;
  generation: number;
  status: "pending_turn" | "active" | "released";
  assignee?: CocoWorkAssignee | undefined;
  lastHandledTurnId?: string | undefined;
  updatedAt: number;
  releasedAt?: number | undefined;
};

export type CocoTeamEventKind = "assign" | "update" | "ask" | "answer" | "result";

export type CocoTeamEvent = {
  version: 1;
  id: string;
  kind: CocoTeamEventKind;
  workId: string;
  workRevision: number;
  attemptId: string;
  sequence: number;
  at: number;
  from: string;
  to: string;
  payload: JsonObject;
  ack?: { at: number; ok: boolean; note?: string | undefined } | undefined;
};

export type CocoTeamChatMessageKind = "user" | "coco" | "mention_reply" | "peer" | "progress" | "result" | "wake" | "error";

export type CocoTeamChatPeerMeta = {
  direction: "in" | "out";
  deviceName: string;
  shortId: string;
  deviceId?: string | undefined;
  senderRole?: "coco" | "user" | undefined;
  kind?: "chat" | "task" | undefined;
  inReplyTo?: string | undefined;
};

export type CocoTeamChatPluginMeta = {
  direction: "in" | "out";
  pluginDir: string;
  pluginName: string;
  event?: string | undefined;
  conversationId?: string | undefined;
  senderName?: string | undefined;
};

export type CocoTeamChatAskQuote = {
  question: string;
  onBehalfOf?: string | undefined;
  comment?: string | undefined;
};

export type CocoTeamChatMessage = {
  id: string;
  at: number;
  kind: CocoTeamChatMessageKind;
  senderId: string;
  senderNameSnapshot: string;
  mentions?: { memberId: string; name: string }[] | undefined;
  peer?: CocoTeamChatPeerMeta | undefined;
  plugin?: CocoTeamChatPluginMeta | undefined;
  askQuote?: CocoTeamChatAskQuote | undefined;
  text: string;
  workId?: string | undefined;
  artifactRefs?: string[] | undefined;
  eventId?: string | undefined;
  sourceSessionId?: string | undefined;
  sourceMessageId?: string | undefined;
};

export type CocoWork = {
  recoveryAttempts?: number; recoverAt?: number | undefined;
  recovery?: { reason: string; turnId?: string | undefined; uncertainEffects?: boolean | undefined } | undefined;
  budgetHold?: boolean | undefined;
  resumeSession?: boolean; goalIds?: string[]; sessionStrategy?: "continue" | "steer" | "append" | undefined;
  advancePrompt?: string | undefined;
  advanceOnAnswer?: boolean | undefined;
  pendingAnswer?: string | undefined;
  prioritySource?: "user" | "coco" | undefined; deadlineAt?: number | undefined;
  runMode?: "agent" | "plan" | "ask" | undefined; reasoningEffort?: ReasoningEffort | undefined;
  assignee?: CocoWorkAssignee | undefined;
  peerOrigin?: CocoPeerOrigin | undefined;
  pluginOrigin?: CocoPluginOrigin | undefined;
  handoverGeneration?: number | undefined;
  id: string; goalId: string; title: string; objective: string; workspaceId: string;
  status: CocoWorkStatus; priority: number; dependsOn: string[]; steps: string[];
  acceptance: CocoCriterion[]; deliverables: string[]; scheduleIds: string[];
  waitingForSession?: boolean | undefined; sessionId?: string | undefined; observeSessionId?: string | undefined; revision: number; repairs: number;
  handover?: boolean | undefined;
  fullPermissions: boolean; providerId: string; createdAt: number; updatedAt: number;
  summary: string; decision?: string | undefined; decisionPrompt?: CocoDecisionPrompt | undefined; timeline: CocoTimelineEntry[];
};
export type CocoSchedule = {
  origin?: "coco" | "user"; goalId?: string; draftOnly?: boolean;
  runMode?: "agent" | "plan" | "ask" | undefined; reasoningEffort?: ReasoningEffort | undefined;
  id: string; name: string; objective: string; mode: "fixed" | "inspection";
  scope: CocoScope; enabled: boolean; confirmed: boolean; cadence: Cadence;
  fullPermissions: boolean; providerId: string;
  acceptance: CocoCriterion[]; nextRunAt: number; createdAt: number;
  legacyId?: string | undefined; legacyConfig?: unknown;
};
export type CocoWakeEntry = {
  id: string; at: number;
  kind: "project_doc" | "work_status" | "workspace_added" | "workspace_removed" | "skill_library" | "plugin_event";
  workspaceId: string; workspaceName: string; workspacePath: string;
  summary?: string | undefined;
  doc?: "PROJECT.md" | "WORKLOG.md" | undefined;
  workId?: string | undefined; workTitle?: string | undefined;
  outcome?: "completed" | "failed" | "interrupted" | undefined;
  reason?: "app_restart" | "retries_exhausted" | undefined;
  peerOrigin?: CocoPeerOrigin | undefined;
  pluginOrigin?: CocoPluginOrigin | undefined;
  pluginDir?: string | undefined;
  pluginName?: string | undefined;
  pluginEvent?: string | undefined;
  pluginEventId?: string | undefined;
  pluginTitle?: string | undefined;
  pluginText?: string | undefined;
  pluginPayload?: Record<string, unknown> | undefined;
  pluginReply?: PluginCocoReplyHint | undefined;
  pluginContextHints?: PluginCocoContextHints | undefined;
  pluginUrgency?: PluginCocoWakeUrgency | undefined;
  deliveredAt?: number | undefined;
};
export type CocoVcsFact = { kind: "git"; ref: string; commit: string } | { kind: "svn"; revision: string };
export type CocoMcpEvent = { id: string; method: string; serverId: string; serverName: string; at: number };
export type CocoMessage = { origin?: "wake"; status?: "streaming" | "completed" | "stopped" | "error"; id: string; role: "user" | "assistant"; text: string; at: number; workId?: string | undefined; goalId?: string | undefined };
export type CocoLegacyRun = { id: string; scheduleId: string; sessionId: string | null; status: string; startedAt: number; endedAt: number | null; error: string | null };
export type CocoHistoryPage = { runs: CocoLegacyRun[]; nextCursor?: { at: number; id: string } | undefined };
export type CocoVerification = { id: string; workId: string; revision: number; sessionId?: string | undefined; at: number; passed: boolean; summary: string; criteria?: CocoCriterion[]; objective?: string; evidenceDigest?: string; checks: { criterionId: string; passed: boolean; evidence: string }[] };
export type CocoAttempt = { id: string; workId: string; revision: number; resultRevision?: number; startedAt: number; endedAt?: number | undefined; sessionId?: string | undefined; memberId?: string | undefined; memberName?: string | undefined; dutyVersion?: number | undefined; handoverGeneration?: number | undefined; status: "running" | "finished" | "interrupted" | "failed"; summary?: string | undefined };
export type CocoReport = { id: string; at: number; title: string; markdown: string; workIds: string[] };
export type CocoScheduleRun = { id: string; source?: "schedule" | "chat" | undefined; scheduleId: string; scheduleName: string; startedAt: number; endedAt?: number | undefined; status: "running" | "retrying" | "no_action" | "planned" | "failed"; attempts: number; summary?: string | undefined; error?: string | undefined; retryAt?: number | undefined; workIds: string[] };
export type CocoPeerInboundMeta = {
  convId: string;
  replyConvId: string;
  shortId: string;
  fromName: string;
  fromDeviceId?: string | undefined;
  senderRole: "coco" | "user";
  senderName: string;
  targetRole: "coco" | "user";
  kind: "chat" | "task";
  hop: number;
  messageId: string;
  inReplyTo?: string | undefined;
  text: string;
};
export type CocoJob = { wakeFingerprint?: string; id: string; kind: "chat" | "plan" | "execute" | "recover" | "cleanup" | "followup" | "decision" | "verify" | "inspect" | "report" | "greet" | "project" | "autonomous"; status: "queued" | "running" | "done"; at: number; priority: number; workId?: string | undefined; messageId?: string | undefined; planRequestId?: string | undefined; scheduleId?: string | undefined; input?: string | undefined; planOnly?: boolean | undefined; continuation?: "retry"; handoverInstruction?: string | undefined; peerInbound?: CocoPeerInboundMeta | undefined; planPrompt?: string; retryAt?: number; contextRetries?: number; retries?: number };
export type CocoUsage = { id: string; at: number; tokens: number; estimated: boolean; purpose: string; workId?: string | undefined };
export type CocoWorkChange = { workId: string; action: "pause" | "resume" | "cancel" | "priority" | "revise" | "steer"; priority?: number | undefined; objective?: string | undefined; steps?: string[] | undefined; acceptance?: CocoCriterion[] | undefined; answer?: string | undefined; message?: string | undefined };
export type CocoGoalPlan = { activateScheduleIds?: string[]; changes?: CocoWorkChange[] | undefined; reply: string; planOnly: boolean; work: { key: string; title: string; objective: string; workspaceId: string; priority: number; deadlineAt?: number | undefined; userPriority?: boolean | undefined; dependsOn: string[]; steps: string[]; acceptance: CocoCriterion[]; deliverables: string[]; executionSessionId?: string; sessionStrategy?: "continue" | "steer" | "append" | undefined; observeSessionId?: string | undefined; assigneeMemberId?: string | undefined; assigneeReason?: string | undefined }[]; scheduleSuggestions: Omit<CocoSchedule, "id" | "createdAt" | "confirmed" | "nextRunAt" | "legacyId" | "legacyConfig">[] };
export type CocoChatState = {
  textOnlyMessageIds?: string[];
  turnStartMessageIds?: string[];
  sessionId: string; status: string;
  question?: import("../agent/ipcTypes.js").UserAskRequestPayload & { onBehalfOf?: string };
  questionCount?: number;
  questionStep?: import("../shared/askUser.js").AskUserStepProgress;
  approval?: import("../agent/ipcTypes.js").ToolApprovalRequestPayload & { onBehalfOf?: string };
};
export type CocoChatControl =
  | { type: "chatControl"; action: "stop" }
  | { type: "chatControl"; action: "answer"; requestId: string; selected: string; selections?: string[]; custom: boolean; comment?: string }
  | { type: "chatControl"; action: "approval"; requestId: string; approved: boolean };
export type CocoBackgroundTask = {
  id: string; sessionId: string; purpose: string; title: string; workId?: string | undefined;
  status: "running" | "completed" | "error" | "interrupted";
  startedAt: number; updatedAt: number; progress: string; summary: string;
};
export type CocoSnapshot = {
  backgroundTasks?: CocoBackgroundTask[];
  activationSeen?: boolean;
  chat?: CocoChatState | undefined;
  settings: CocoSettings; state: "idle" | "working" | "paused" | "cooldown" | "blocked" | "stopping";
  pendingPlans?: { requestId: string; title: string; status: "queued" | "running" }[];
  chatJob?: CocoJob | undefined; planningJob?: CocoJob | undefined; executionJob?: CocoJob | undefined;
  reportJob?: CocoJob | undefined;
  runningScheduleIds?: string[] | undefined;
  activeJob?: CocoJob | undefined; error?: string | undefined; resumeAt?: number | undefined;
  budget: { daily: number; estimated: boolean };
  work: CocoWork[]; schedules: CocoSchedule[]; messages: CocoMessage[]; reports: CocoReport[];
  verifications: CocoVerification[]; attempts: CocoAttempt[];
  scheduleRuns?: CocoScheduleRun[];
  workspaces: { id: string; name: string }[];
  legacyRuns: CocoLegacyRun[];
  legacyCursors?: Record<string, { at: number; id: string } | undefined> | undefined;
  workspaceOptions?: { id: string; name: string }[] | undefined;
  pluginWakeOptions?: PluginCocoWakeOption[] | undefined;
  toolApprovals?: CocoToolApproval[];
  mcpOptions?: { serverId: string; serverName: string; toolName: string; name: string; transport: "http" | "stdio" }[];
  teammates?: CocoTeammate[];
  cocoAvatar?: CocoProfileAvatar | undefined;
  cocoName?: string | undefined;
  busyTeammateIds?: string[];
  parkedWorkIds?: string[];
  sessionHandovers?: CocoSessionHandover[];
  teamChatMessages?: CocoTeamChatMessage[];
  mentionPendingIds?: string[];
};
export type CocoTeammateAgentPromptReadResult = {
  content: string;
  defaultContent: string;
  customized: boolean;
};
export type CocoTeammateSaveInput = {
  id?: string | undefined;
  name: string;
  duty: string;
  enabled: boolean;
  providerId?: string | null | undefined;
  turnTokenLimit?: number | null | undefined;
  avatarDataUrl?: string | null | undefined;
  presetAvatarId?: string | null | undefined;
  memory?: string | undefined;
  agentPrompt?: string | undefined;
};
export type CocoCommand =
  | CocoChatControl
  | { type: "wake" }
  | { type: "activation"; action: "visit" | "enable" }
  | { type: "toolApproval"; id: string; action: "approve" | "deny" }
  | { type: "goal"; id: string; action: "start" | "cancel" }
  | { type: "chat"; text: string; workId?: string | undefined; workspaceId?: string | undefined; planOnly?: boolean | undefined; continuation?: "retry"; handoverInstruction?: string | undefined }
  | { type: "teamChat"; text: string; mentionIds: string[]; workId?: string | undefined }
  | { type: "peerInbound"; shortId: string; fromName: string; fromDeviceId?: string | undefined; senderRole?: "coco" | "user" | undefined; senderName?: string | undefined; targetRole?: "coco" | "user" | undefined; hop?: number | undefined; inReplyTo?: string | undefined; kind: "chat" | "task"; text: string; convId: string; messageId?: string | undefined; replyConvId?: string | undefined }
  | { type: "teammate"; action: "save"; teammate: CocoTeammateSaveInput }
  | { type: "teammate"; action: "delete"; id: string }
  | { type: "work"; id: string; action: "start" | "pause" | "resume" | "cancel" | "priority"; priority?: number | undefined; answer?: string | undefined }
  | { type: "schedule"; action: "save"; schedule: CocoSchedule; stopRunning?: boolean | undefined }
  | { type: "schedule"; action: "confirm" | "toggle" | "delete" | "run"; id: string; stopRunning?: boolean | undefined }
  | { type: "settings"; settings: CocoSettings; stopRunning?: boolean | undefined }
  | { type: "stopAll"; workspaceIds?: readonly string[] | undefined; scheduleId?: string | undefined; reason?: string | undefined }
  | { type: "wakeSettings"; events?: CocoWakeSettings; pluginRules?: CocoPluginWakeRules }
  | { type: "budget"; action: "reset" }
  | { type: "autonomousPrompt"; action: "reset" }
  | { type: "report" };
