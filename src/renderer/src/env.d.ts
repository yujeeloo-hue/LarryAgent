/// <reference types="vite/client" />

type SessionStatus =
  | "idle"
  | "running"
  | "paused"
  | "completed"
  | "error"
  | "cancelled";

type SpeechHelperEvent =
  | { type: "waiting"; message: string }
  | { type: "ready" }
  | { type: "partial"; text: string; lang: "ZH" | "EN" }
  | { type: "level"; value: number }
  | { type: "final"; text: string; lang: "ZH" | "EN" }
  | { type: "error"; message: string };

type SvnUpdateEventPayload = {
  runId: string;
  event:
    | { type: "start"; fromRevision: string | null }
    | { type: "reset" }
    | { type: "line"; letter: string; path: string; bytes: number }
    | { type: "progress"; paths: number; bytes: number; elapsedMs: number }
    | { type: "checking" }
    | {
        type: "done";
        revision: string | null;
        alreadyCurrent: boolean;
        paths: number;
        bytes: number;
        conflicts: { path: string; kind: "text" | "tree" }[];
        conflictError?: string;
      }
    | { type: "stopped"; fromRevision: string | null; paths: number; bytes: number }
    | { type: "error"; message: string };
};

type RemoteMemorySyncConfig = {
  enabled: boolean;
  sessionArchive: boolean;
  projectDocs: boolean;
};
type RemoteRelayConfig = {
  enabled: boolean;
  serverUrl: string;
  deviceId: string;
  deviceName: string;
  mode: "readonly" | "full";
  pushActivity: "all" | "active" | "off";
  memorySync?: RemoteMemorySyncConfig;
};
type UpdateMaintenanceState = {
  phase: "idle" | "queued" | "running" | "done" | "failed";
  id?: string;
  version?: string;
  error?: string;
  step?: "download" | "verify" | "extract" | "smoke" | "install" | "switch" | "units" | "restart";
  progress?: { receivedBytes: number; totalBytes?: number; bytesPerSec?: number; pct?: number };
  ts: number;
};
type MemorySyncStatusSnapshot = {
  lastRunAt: number | null;
  lastResult: "ok" | "error" | "off" | null;
  lastError: string | null;
  pushed: number;
  inserted: number;
  updated: number;
  cursor: number;
  pendingPush: number;
};
type MemorySyncOutcomeSnapshot = {
  kind: "ok" | "error" | "off";
  reason?: string;
  pushed: number;
  inserted: number;
  updated: number;
  skipped: number;
  badRows: number;
  nextSince: number;
  ranAt: number;
};

interface LlmProvider {
  id: string;
  name: string;
  baseUrl: string;
  modelId: string;
  rawEndpoint?: boolean;
  apiProtocol?: "auto" | "chat_completions" | "responses" | "gemini" | "anthropic";
  responsesTools?: import("../../session/types.js").JsonObject[];
  responsesStateful?: boolean;
  supportsMultimodal?: boolean;
  imageInput?: "url" | "base64" | "file";
  toolRoleImages?: boolean;
}

type ReasoningEffort =
  | "off"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

interface ObjectStorageConfig {
  provider: "amazon" | "tencent" | "azure" | "gcs" | "firebase" | "volcengine";
  region: string;
  bucket: string;
  accessKeyId: string;
  endpoint?: string;
  keyPrefix?: string;
  urlMode?: "presigned" | "public";
  enabled?: boolean;
}

type ImageGenApiProtocol = "auto" | "openai_images" | "gemini";

interface ImageGenProvider {
  id: string;
  name: string;
  baseUrl: string;
  modelId: string;
  apiProtocol?: ImageGenApiProtocol;
  rawEndpoint?: boolean;
  watermark?: boolean;
  imageInput?: "base64" | "url";
}

type DecisionApiProtocol = "auto" | "systemone" | "gemini";

interface JevProvider {
  id: string;
  name: string;
  baseUrl: string;
  modelId: string;
  apiProtocol?: DecisionApiProtocol;
}

interface ResolvedWorkspaceSettings {
  providers: LlmProvider[];
  activeProviderId: string;
  visionProviderId: string | null;
  inlineCompletionProviderId: string | null;
  imageGenProviders: ImageGenProvider[];
  activeImageGenProviderId: string;
  jevProvider: JevProvider | null;
  objectStorage: ObjectStorageConfig | null;
  fullPermissionsDefault: boolean;
  autoSkillSummarizeDefault: boolean;
  autoApproveSkillUpdates: boolean;
  autoDecideApprovals: boolean;
  autoDecideStrictness: "cautious" | "standard" | "aggressive";
  composerRunMode: "agent" | "ask" | "plan";
  composerInfinite: boolean;
  reasoningEffort: ReasoningEffort;
  composerVoiceMode: boolean;
  contextLimitTokens: number;
  compactTriggerRatio: number;
  iterationProtectRawIterationCount: number;
  iterationProtectTokenRatio: number;
  maxModelIterations: number;
  maxTurnTokens: number;
  llmRequestTimeoutMs: number;
  llmUserAgentName: string;
  activeWorkspaceId: string | null;
  debugAdapterPath: string | null;
  environmentContext: EnvironmentContextFlags;
  userMemoryAutoExtract: boolean;
  projectMemoryAutoExtract: boolean;
  toolStatsEnabled: boolean;
  virtualCursorEnabled: boolean;
  pointerTakeoverEnabled: boolean;
  computerUseToolsIncluded: boolean;
  computerUseShortcutsEnabled: boolean;
  browserAutoSaveLogins: boolean;
  devMode: import("../../settings/devModePreferences.js").DevModePreferences;
  themeId: "dark" | "light";
  uiLanguage: "en" | "zh";
  accentColor?: string | null;
  uiFontScale: number;
  chatFontScale: number;
  sidebarNav: import("../../settings/sidebarNav.js").SidebarNavConfig;
}

interface EnvironmentContextFlags {
  workspace: boolean;
  timezone: boolean;
  locale: boolean;
  location: boolean;
  repository: boolean;
}

interface McpStdioTransport {
  type: "stdio";
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

interface McpHttpTransport {
  type: "http";
  url: string;
  headers?: Record<string, string>;
}

type McpTransport = McpStdioTransport | McpHttpTransport;

interface McpServerConfig {
  id: string;
  name: string;
  enabled: boolean;
  transport: McpTransport;
}

interface McpDiscoveredTool {
  name: string;
  description: string;
  registryName: string;
  defaultPermissionLevel: 0 | 1 | 2;
  permissionLevel: 0 | 1 | 2;
  offered: boolean;
  offerLocked?: boolean;
  callCount?: number;
}

interface McpServerRuntime {
  id: string;
  name: string;
  enabled: boolean;
  transport: McpTransport;
  status: "disconnected" | "connecting" | "connected" | "error";
  errorMessage?: string;
  tools: McpDiscoveredTool[];
}

interface McpServerUpsertInput {
  id?: string;
  name: string;
  enabled: boolean;
  transport: McpTransport;
}

interface SkillConfig {
  id: string;
  name: string;
  enabled: boolean;
  project?: string;
}

type SkillOrigin = "user" | "installed" | "agent" | "reflector" | "coco";

interface SkillRecord {
  id: string;
  name: string;
  enabled: boolean;
  description: string;
  body: string;
  path: string;
  directory: string;
  files: string[];
  origin: SkillOrigin;
  status: "active" | "deprecated";
  project?: string;
  supersededBy?: string;
  supersededByName?: string;
  createdAt?: number;
  updatedAt?: number;
  createdFrom?: { sessionId: string; userMessageId?: string };
  revision: number;
}

interface SkillUsageStatsRow {
  skillId: string;
  uses: number;
  lastUsedAt: number;
  finished: number;
  successes: number;
  corrected: number;
}

interface SkillRevisionEntry {
  revision: number;
  name: string;
  description: string;
  savedAt: number;
  replacedBy: { actor: SkillOrigin; reason?: string; sessionId?: string };
  current: boolean;
}

interface SkillRevisionContent {
  revision: number;
  name: string;
  description: string;
  body: string;
  skillMd: string;
  files: string[];
}

interface SkillProposalView {
  id: string;
  kind: "patch" | "update" | "merge" | "deprecate";
  status: "pending" | "accepted" | "rejected";
  targetIds: string[];
  reason: string;
  actor: SkillOrigin;
  sessionId?: string;
  createdAt: number;
  stale: boolean;
  changes: { skillId: string | null; name: string; before: string; after: string }[];
}

interface SkillCurationItemResult {
  kind: "cluster" | "stale" | "poor";
  skills: string[];
  decision: "merge" | "patch" | "deprecate" | "keep" | "error";
  applied: boolean;
  proposalId?: string;
  reason: string;
}

interface SkillCurationProgress {
  status: "running" | "completed" | "partial" | "error";
  phase: "scan" | "review" | "routines" | "done";
  percent: number;
  scannedCount?: number;
  index?: number;
  total?: number;
  target?: string;
  routineStage?: "classify" | "generate" | "verify" | "postmortem" | "downgrade_preflight";
  routineMode?: "full" | "preflight";
  attempt?: number;
  maxAttempts?: number;
  appliedCount?: number;
  suggestionCount?: number;
  errorCount?: number;
  stopped?: boolean;
  error?: string;
  jump?: "suggestions" | "routines";
  updatedAt: number;
}

interface SkillCurationStatus {
  running: boolean;
  lastRunAt?: number;
  lastResult?: { at: number; trigger: string; items: SkillCurationItemResult[]; error?: string };
  summary?: string;
  progress?: SkillCurationProgress;
}

interface SkillRoutineOverviewItem {
  skillId: string;
  skillName: string;
  project?: string;
  routineId: string;
  title: string;
  description: string;
  mode: "full" | "preflight";
  relativePath: string;
  hasTests: boolean;
  testCount: number;
  source: string;
}

interface SkillRoutineEvaluationItem {
  skillId: string;
  skillName: string;
  at: number;
  revision: number;
  currentRevision: number;
  status: "skipped" | "proposed" | "failed";
  reason: string;
  proposalId?: string;
}

interface SkillRoutinesOverview {
  routines: SkillRoutineOverviewItem[];
  evaluated: SkillRoutineEvaluationItem[];
}

interface SkillRoutineTestReport {
  ok: boolean;
  total: number;
  passed: number;
  failed: number;
  errorMessage?: string;
  results: Array<{
    name: string;
    passed: boolean;
    durationMs: number;
    failures: string[];
  }>;
}

type SkillRoutineCompileOutcome =
  | { status: "skipped"; skill: string; reason: string }
  | {
      status: "proposed";
      skill: string;
      routineId: string;
      mode: "full" | "preflight";
      proposalId: string;
      attempts: number;
      testsPassed: number;
      reason: string;
    }
  | {
      status: "failed";
      skill: string;
      routineId?: string;
      attempts: number;
      reason: string;
    };

interface SkillUpsertInput {
  id?: string;
  name: string;
  description: string;
  body: string;
  enabled: boolean;
  project?: string;
  files?: { path: string; content: string }[];
  removeFiles?: string[];
}

interface SkillInstallResult {
  installed: SkillRecord[];
  overwritten: string[];
}

interface SkillInstallConflict {
  conflict: true;
  token: string;
  message: string;
}

type HooksSnapshot = import("../../hooks/types.js").HooksSnapshot;
type HooksFileConfig = import("../../hooks/types.js").HooksFileConfig;
type HookTestRequest = import("../../hooks/types.js").HookTestRequest;
type HookTestResult = import("../../hooks/types.js").HookTestResult;

interface UserMemorySnapshot {
  profile: string;
  updatedAt: number;
  empty: boolean;
}

type AgentRuleScope = "global" | "workspace";

interface AgentRule {
  id: string;
  body: string;
  enabled: boolean;
  scope: AgentRuleScope;
  workspaceId?: string;
}

interface AgentRulesSnapshot {
  rules: AgentRule[];
  updatedAt: number;
}

type KnowledgeSourceView = "builtin" | "user" | "override";

interface KnowledgeDocSummaryView {
  id: string;
  category: string;
  title: string;
  fileName?: string;
  summary: string;
  keywords: string[];
  source: KnowledgeSourceView;
  stale: boolean;
  version: number;
  updatedAt: string;
}

interface KnowledgeListSnapshotView {
  categories: Array<{ id: string; title: string; description: string; docs: KnowledgeDocSummaryView[] }>;
}

interface KnowledgeDocDetailView {
  id: string;
  category: string;
  title: string;
  fileName?: string;
  summary: string;
  keywords: string[];
  guideFor: string[];
  source: KnowledgeSourceView;
  stale: boolean;
  version: number;
  builtinVersion?: number;
  updatedAt: string;
  body: string;
}

interface ProjectMemorySnapshot {
  workspacePath: string;
  body: string;
  updatedAt: number;
  empty: boolean;
  filePath: string;
}

interface WorkingTreeStats {
  isRepo: boolean;
  insertions: number;
  deletions: number;
  dirtyFileCount: number;
  aheadCount: number;
  behindCount: number;
}

interface PathDiffStats {
  path: string;
  isRepo: boolean;
  insertions: number;
  deletions: number;
  hasDiff: boolean;
}

type WorkingTreeChangeStatus =
  | "modified"
  | "added"
  | "deleted"
  | "renamed"
  | "copied"
  | "untracked";

interface WorkingTreeChange {
  path: string;
  oldPath?: string;
  status: WorkingTreeChangeStatus;
  conflicted?: boolean;
  insertions: number;
  deletions: number;
  binary: boolean;
}

interface WorkingTreeChangesResult {
  isRepo: boolean;
  files: WorkingTreeChange[];
  vcs?: "git" | "svn";
}

interface WorkingTreePathDiff {
  path: string;
  binary: boolean;
  before: string;
  after: string;
  truncated: boolean;
}

interface PrepareCommitResult {
  draftMessage: string;
  messageSource: "llm" | "fallback";
  stats: WorkingTreeStats;
}

interface CommitResult {
  ok: true;
  hash: string;
  shortHash: string;
  message: string;
  subject: string;
  vcs?: "git" | "svn";
}

interface PromptDefaults {
  userPrompt: string;
  projectPrompt: string;
}

interface SettingsSnapshot {
  settings: ResolvedWorkspaceSettings;
  promptDefaults: PromptDefaults;
  apiKeyConfiguredByProviderId: Record<string, boolean>;
  appVersion: string;
}

interface LlmHealthResult {
  ok: boolean;
  providerId: string;
  reason?: string;
}

type LlmProbeModelsResult =
  | { ok: true; models: string[]; decisionModels?: string[] }
  | { ok: false; reason: string };

interface ProviderBalanceResult {
  providerId: string;
  text: string | null;
}


type UsageProviderKey =
  | "antigravity"
  | "codex"
  | "kimi-code"
  | "glm-code"
  | "kimi"
  | "deepseek"
  | "openrouter"
  | "qwen-code"
  | "minimax";

interface UsageBar {
  label: string;
  percent: number;
  detail?: string;
}

interface ProviderUsageSnapshot {
  key: UsageProviderKey;
  title: string;
  badge?: string;
  bars: UsageBar[];
  lines: string[];
  error?: string;
  fetchedAt: number;
}

interface ProviderUsageResult {
  snapshots: ProviderUsageSnapshot[];
  activeKey: UsageProviderKey | null;
}

type UsagePopupAction =
  | { type: "close" }
  | { type: "resize"; height: number }
  | { type: "drag-start" }
  | { type: "drag-move" }
  | { type: "drag-end" }
  | { type: "toggle-pin" }
  | { type: "reveal-ready"; seq: number }
  | { type: "new-task" }
  | { type: "settings" };

interface Workspace {
  id: string;
  name: string;
  path: string;
  origin: "user" | "coco";
  createdAt: number;
  updatedAt: number;
}


type WorkspaceTemplateId = "web-node" | "electron" | "unreal" | "blank";
type WorkspaceTemplateIconId = "globe" | "atom" | "unreal" | "file";
type WorkspaceTemplateTreeLine = {
  text: string;
  kind: "dir" | "cfg" | "plain" | "note";
};
type WorkspaceTemplateInfo = {
  id: WorkspaceTemplateId;
  name: string;
  desc: string;
  iconId: WorkspaceTemplateIconId;
  stack: string[];
  hasDeps: boolean;
  tree: WorkspaceTemplateTreeLine[];
};

type WorkspaceInitStepId = "folders" | "files" | "git" | "install" | "register";
type WorkspaceInitStepState = "running" | "done" | "skipped" | "failed";
type WorkspaceInitProgress = {
  runId: string;
  step: WorkspaceInitStepId;
  state: WorkspaceInitStepState;
  detail?: string;
};

type WorkspaceInitPlanState = "will-run" | "skip-exists" | "n-a";
type WorkspaceTemplateInitInspection = {
  git: WorkspaceInitPlanState;
  install: WorkspaceInitPlanState;
};
type WorkspaceTemplateInitOutcome = {
  ok: boolean;
  cancelled: boolean;
  workspace: Workspace | null;
  written: string[];
  skipped: string[];
  gitInited: boolean;
  installRan: boolean;
  installFailed: boolean;
  error?: string;
};

type CliAgentId = "antigravity" | "cursor" | "codex";
type SessionEngineId = "larry" | CliAgentId;

interface CliAgentModelInfo {
  id: string;
  label: string;
  isDefault?: boolean;
  reasoningLevels?: ReasoningEffort[];
  defaultReasoningEffort?: ReasoningEffort;
}

interface CliAgentModeInfo {
  id: string;
  label: string;
}

interface CliAgentProject {
  id: string;
  agentId: CliAgentId;
  name: string;
  path: string;
  source: "discovered" | "manual" | "larry";
  lastSeenAt?: number;
}

interface CliAgentProbeResult {
  agentId: CliAgentId;
  status: "ready" | "auth_required" | "missing" | "error";
  version?: string;
  executablePath?: string;
  runtime?: "native" | "wsl";
  models: CliAgentModelInfo[];
  modes: CliAgentModeInfo[];
  defaultModel?: string;
  error?: string;
  checkedAt: number;
}

interface CliAgentConfigSnapshot {
  enabled: boolean;
  executablePath?: string | null;
  defaultFullPermissions: boolean;
  runtime?: "native" | "wsl";
  manualProjects?: string[];
  defaultModel?: string;
  modelReasoningEfforts?: Record<string, ReasoningEffort>;
}

interface CliAgentEntrySnapshot {
  agentId: CliAgentId;
  probe: CliAgentProbeResult;
  config: CliAgentConfigSnapshot;
  projects: CliAgentProject[];
}

interface CliAgentRemoteSessionInfo {
  sessionId: string;
  cwd: string;
  title?: string;
  updatedAt?: number;
}

interface CliAgentRemoteSessionListResponse {
  sessions: CliAgentRemoteSessionInfo[];
  nextCursor?: string;
}

interface CliAgentsListResponse {
  memoryMcpEnabled: boolean;
  sidebarCollapsedAgents?: CliAgentId[];
  sidebarCollapsedProjects?: string[];
  agents: CliAgentEntrySnapshot[];
  sessions: SessionSummary[];
}

interface SessionSummary {
  id: string;
  title: string;
  updatedAt: number;
  status: SessionStatus;
  progressText: string;
  type: "agent";
  messageCount: number;
  workspaceId: string;
  workspacePath?: string;
  archived: boolean;
  archivedAt: number | null;
  source?: "app" | "subagent" | "loop" | "coco" | "coco_chat" | "coco_internal";
  engine?: SessionEngineId;
  remoteSessionId?: string;
}

interface SessionSearchHit {
  sessionId: string;
  sessionTitle: string;
  workspaceId: string;
  workspaceName: string;
  workspacePath: string;
  updatedAt: number;
  matchKind: "title" | "message";
  preview: string;
}

interface StartTurnRequest {
  sessionId?: string;
  workspaceId?: string;
  cliAgent?: CliAgentId;
  cliCwd?: string;
  providerId?: string;
  title?: string;
  userText: string;
  fullPermissions: boolean;
  autoSkillSummarize?: boolean;
  runMode?: "agent" | "ask" | "plan" | "custom";
  fsmGraphId?: string;
  planMode?: boolean;
  reasoningEffort?: ReasoningEffort;
  composerInfinite?: boolean;
  attachments?: AttachmentDraft[];
  editorContext?: { activeFile?: string | null; openFiles?: string[] };
  continuation?: "retry";
}

interface AttachmentDraft {
  path: string;
  name: string;
  kind: string;
  mimeType: string;
  sizeBytes?: number;
}

interface StartTurnResponse {
  sessionId: string;
}

type LoopCadence =
  | { kind: "minute"; n: number }
  | { kind: "hour"; minute: number }
  | { kind: "day"; time: string }
  | { kind: "week"; weekdays: number[]; time: string }
  | { kind: "month"; day: number; time: string }
  | { kind: "year"; month: number; day: number; time: string };

interface LoopView {
  id: string;
  name: string;
  prompt: string;
  workspaceId: string;
  runMode: "agent" | "plan" | "ask";
  providerId: string;
  reasoningEffort: ReasoningEffort;
  fullPermissions: boolean;
  cadenceJson: string;
  cadenceSummary: string;
  enabled: boolean;
  nextRunAt: number | null;
  lastRunAt: number | null;
  runCount: number;
  createdAt: number;
  updatedAt: number;
}

interface LoopRunRecord {
  id: string;
  loopId: string;
  sessionId: string | null;
  status: "running" | "succeeded" | "failed" | "timeout" | "skipped";
  startedAt: number;
  endedAt: number | null;
  error: string | null;
}

interface LoopsDaemonView {
  loaded: boolean;
  state: string | null;
  pid: number | null;
  plistExists: boolean;
  plistStale: boolean;
  lastError: string | null;
  heartbeatAt: number | null;
  heartbeatPid: number | null;
  daemonVersion: string | null;
  heartbeatStale: boolean;
  stoppedByUser: boolean;
  appVersion: string;
  inApp?: boolean;
}

interface LoopInputPayload {
  name: string;
  prompt: string;
  workspaceId: string;
  runMode: "agent" | "plan" | "ask";
  providerId: string;
  reasoningEffort: ReasoningEffort;
  fullPermissions: boolean;
  cadence: LoopCadence;
  enabled: boolean;
}

type QueuedPromptMode = "deferred" | "interrupt";

interface QueuedPrompt {
  id: string;
  sessionId: string;
  userText: string;
  attachments: AttachmentDraft[];
  createdAt: number;
  mode: QueuedPromptMode;
  cocoWorkId?: string;
  cocoTeamChatMentionIds?: string[];
}

interface EnqueuePromptRequest {
  sessionId: string;
  userText: string;
  attachments?: AttachmentDraft[];
  mode?: QueuedPromptMode | "steer";
  cocoWorkId?: string;
  cocoTeamChatMentionIds?: string[];
}

interface EnqueuePromptResponse {
  queued: QueuedPrompt;
  items: QueuedPrompt[];
}

interface PromptQueueMutationResponse {
  ok: boolean;
  reason?: string;
  started?: boolean;
  items: QueuedPrompt[];
}

interface StreamEvent {
  type: string;
  [key: string]: unknown;
}

interface AgentStreamPayload {
  sessionId: string;
  event: StreamEvent;
}

interface ToolApprovalRequestPayload {
  requestId: string;
  sessionId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  expiresAt: number;
  risk?: ToolApprovalRisk;
  source?: import("../../tools/types.js").ToolConfirmationSource;
  canExplain?: true;
}

interface ToolApprovalRisk {
  fatal: boolean;
  reason: string;
  trashRewrite: boolean;
}

interface ToolApprovalDismissPayload {
  requestId: string;
  sessionId: string;
}

interface AutoApprovalDecisionPayload {
  requestId: string;
  sessionId: string;
  toolName: string;
  verdict: "approved" | "denied";
  reason: string;
  model: string;
}

interface ToolApprovalResponseRequest {
  requestId: string;
  approved: boolean;
}

interface UserAskRequestPayload {
  requestId: string;
  sessionId: string;
  toolCallId: string;
  question: string;
  detail?: string;
  options: string[];
  optionDetails?: import("../../shared/askUser.js").UserAskOption[];
  allowCustom: boolean;
  allowMultiple: boolean;
  suppressChime?: boolean;
  passwordDestination?: import("../../shared/askUser.js").HandoffPasswordDestination;
  handoffQrPng?: string;
}

interface UserAskDismissPayload {
  requestId: string;
  sessionId: string;
  toolCallId: string;
}

interface UserAskResponseRequest {
  requestId: string;
  selected?: string | null;
  selections?: string[] | null;
  custom?: boolean;
  comment?: string;
}

interface LogEntry {
  id: string;
  ts: number;
  level: "debug" | "info" | "warn" | "error";
  source: "main" | "renderer";
  message: string;
}

interface ToolInvocationSummaryRow {
  name: string;
  calls: number;
  success: number;
  failure: number;
}

interface ToolInvocationDailyRow {
  day: string;
  revision: number;
  calls: number;
  success: number;
  failure: number;
}

interface ToolInvocationRecord {
  id: string;
  sessionId: string;
  parentSessionId?: string;
  subagentId?: string;
  toolCallId: string;
  name: string;
  isMcp: boolean;
  mcpServerId?: string;
  status: string;
  reason: string;
  returnCode?: number;
  startedAt: number;
  durationMs: number;
  docRevision: number;
  sceneJson?: string;
  createdAt: number;
}

interface ToolDocActionableMetrics {
  docRevision: number;
  actionableCalls: number;
  actionableSuccess: number;
  actionableFailures: number;
  failureRate: number;
  rawCalls?: number;
  rawFailures?: number;
}

type ToolDocOptimizationTrend =
  | "pending"
  | "improving"
  | "watching"
  | "neutral"
  | "degrading"
  | "reverted"
  | "code_issue"
  | "stale";

interface ToolDocOptimizationHistoryItem {
  at: number;
  outcome: string;
  docRevisionBefore?: number;
  docRevisionAfter?: number;
  failureRateBefore?: number;
  failureRateAfter?: number;
  callsBefore?: number;
  callsAfter?: number;
  reason: string;
}

interface ToolDocOptimizationMonitorItem {
  toolName: string;
  trend: ToolDocOptimizationTrend;
  hasActiveOverride: boolean;
  overrideRevision?: number;
  activeDocRevision?: number;
  baseline?: ToolDocActionableMetrics;
  current?: ToolDocActionableMetrics;
  dailyCallRate?: number;
  minObservationCalls?: number;
  rateDelta?: number;
  reason: string;
  diagnosisCategory?: string;
  targetPatterns: string[];
  updatedAt: number;
  descriptionDiff?: { before: string; after: string };
  history: ToolDocOptimizationHistoryItem[];
}

interface ToolDocOptimizationSnapshot {
  running: boolean;
  enabled: boolean;
  canRunNow: boolean;
  lastRunAt?: number;
  nextEligibleAt?: number;
  summary: {
    improving: number;
    watching: number;
    needsAttention: number;
    activeOverrides: number;
  };
  items: ToolDocOptimizationMonitorItem[];
}

interface LlmTimelineRecordBase {
  id: string;
  sessionId: string;
  kind: "llm" | "tool" | "user";
  startedAt: number;
  endedAt: number | null;
  durationMs: number | null;
  error?: string;
}

interface LlmCallTimelineRecord extends LlmTimelineRecordBase {
  kind: "llm";
  purpose?: string;
  iteration?: number;
  parentSessionId?: string;
  subagentId?: string;
  model: string;
  stream: boolean;
  messageCount: number;
  toolDefCount: number;
  attempts: number;
  doneReason?: string;
  httpStatus?: number;
  textChars?: number;
  reasoningChars?: number;
  toolCallCount?: number;
  toolNames?: string[];
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  cachedTokens?: number;
  cacheWriteTokens?: number;
  firstEventAt?: number;
  reasoningStartAt?: number;
  reasoningEndAt?: number;
  contentStartAt?: number;
  contentEndAt?: number;
  reqRaw?: string;
  textRaw?: string;
  reasoningRaw?: string;
}

interface ToolTimelineRecord extends LlmTimelineRecordBase {
  kind: "tool";
  name: string;
  toolCallId?: string;
  status?: string;
  returnCode?: number;
  argsRaw?: string;
  resultRaw?: string;
}

interface UserTimelineRecord extends LlmTimelineRecordBase {
  kind: "user";
  label: string;
  promptRaw?: string;
}

type LlmTimelineRecord =
  | LlmCallTimelineRecord
  | ToolTimelineRecord
  | UserTimelineRecord;

interface LlmTimelineSnapshot {
  records: LlmTimelineRecord[];
  truncatedCount: number;
}

interface LlmUsageTotalsView {
  requests: number;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  costUsd: number | null;
  estimated: boolean;
}

interface LlmLiveRateView {
  tokensPerSecond: number;
  charactersPerSecond: number;
  active: boolean;
  windowMs: number;
  estimated: true;
  updatedAt: number;
}

interface LlmAgentUsageView {
  sessionId: string;
  subagentId?: string;
  live: LlmLiveRateView;
  lastRequest: LlmUsageTotalsView | null;
  turn: LlmUsageTotalsView;
  totals: LlmUsageTotalsView;
  updatedAt: number;
}

interface LlmSessionUsageView extends LlmAgentUsageView {
  children: LlmAgentUsageView[];
  total: LlmUsageTotalsView;
}

interface LlmUsageSnapshotView {
  sessions: LlmSessionUsageView[];
  global: LlmUsageTotalsView;
  updatedAt: number;
}

interface ProcessMetrics {
  cpuPercent: number;
  memoryMB: number;
}

interface SaveLogsResult {
  ok: boolean;
  canceled?: boolean;
  path?: string;
  error?: string;
}

interface MemoryDumpFile {
  role: "main" | "renderer";
  id: string;
  path: string;
  bytes: number;
}

interface MemoryDumpResult {
  ok: boolean;
  canceled?: boolean;
  files: MemoryDumpFile[];
  errors: string[];
}

interface StorageUsageCategory {
  files: number;
  bytes: number;
}

interface StorageUsage {
  logs: StorageUsageCategory;
  backup: StorageUsageCategory;
  caches: StorageUsageCategory;
  tmp: StorageUsageCategory;
  totalBytes: number;
}

interface CleanupResult {
  freedBytes: number;
  removedFiles: number;
  categories: StorageUsage;
}

type WorkspaceChangedPayload =
  | { type: "created"; workspace: Workspace }
  | { type: "updated"; workspace: Workspace }
  | { type: "deleted"; workspaceId: string }
  | { type: "active"; workspaceId: string | null };

interface SubagentDetailSnapshot {
  id: string;
  name: string;
  role: string;
  status: "queued" | "running" | "completed" | "error" | "cancelled";
  progressText: string;
  parentToolCallId: string;
  prompt: string;
  summary?: string;
  errorMessage?: string;
  messages: Array<{ role: string; text: string }>;
}

interface SubagentStatusSnapshot {
  id: string;
  batchId: string;
  name: string;
  role: "general" | "explore" | "worker";
  priority: number;
  status: "queued" | "running" | "completed" | "error" | "cancelled";
  progressText: string;
  parentToolCallId: string;
  summary?: string;
  errorMessage?: string;
}

interface SubagentRunSummary extends SubagentStatusSnapshot {
  createdAt: number;
  updatedAt: number;
}

interface SubagentTranscript {
  run: SubagentRunSummary;
  messages: import("../../session/types.js").Session["messages"];
}

interface SessionMessage {
  id: string;
  role: "user" | "assistant" | "system" | "tool";
  parts: Array<{ type: string; text?: string; name?: string; [key: string]: unknown }>;
  createdAt: number;
  toolCallId?: string;
}

interface SessionMessageWindowInfo {
  firstMessageId: string | null;
  hasMore: boolean;
  remainingTurns: number;
}

interface SessionTailResult {
  session: Session;
  window: SessionMessageWindowInfo;
}

interface SessionMessageWindow extends SessionMessageWindowInfo {
  messages: SessionMessage[];
}

interface Session {
  id: string;
  engine?: SessionEngineId;
  acp?: {
    agentId: CliAgentId;
    remoteSessionId: string;
    cwd: string;
    mode?: string;
    memoryMcpInjected?: boolean;
  } | null;
  model?: string;
  providerId?: string;
  workspaceId?: string;
  workspacePath?: string;
  composerRunMode?: "agent" | "ask" | "plan" | "custom" | null;
  title: string;
  status: SessionStatus;
  progressText: string;
  messages: SessionMessage[];
  updatedAt: number;
  contextUsage: {
    usedTokens: number;
    limitTokens?: number;
    displayUsedTokens?: number;
    cachedTokens?: number;
    inputTokens?: number | null;
    breakdown?: import("../../shared/contextUsageBreakdown.js").ContextUsageBreakdown;
    source?: "provider" | "estimate";
  };
  model?: string;
  providerId?: string;
  workspaceId?: string;
  workspacePath?: string;
  plan?: {
    id: string;
    title: string;
    status: "active" | "completed" | "cancelled";
    steps: Array<{
      id: string;
      title: string;
      status: "pending" | "in_progress" | "completed" | "cancelled";
    }>;
    createdAt: number;
    updatedAt: number;
    createToolCallId: string;
    summary?: string;
    planDoc?: {
      path: string;
      summary: string;
    };
  } | null;
  planDoc?: {
    path: string;
    summary: string;
    updatedAt: number;
    approvalPending?: boolean;
  } | null;
  phase?: string | null;
  composerRunMode?: "agent" | "ask" | "plan" | "custom" | null;
  composerFsmGraphId?: string | null;
  composerInfinite?: boolean | null;
  reasoningEffort?: ReasoningEffort | null;
  fsmLastGraphMode?: "react" | "ask" | "plan_execute" | "subagent" | null;
  fsmLastGraphId?: string | null;
  fsmLastNodeId?: string | null;
  fsmLastNodeAt?: number | null;
}

interface FsmGraphView {
  mode: "react" | "ask" | "plan_execute" | "subagent" | "custom";
  entryNodeId: string;
  terminalNodeId: string;
  nodes: Array<{
    id: string;
    name?: string;
    selfLoop: boolean;
    actionTypes: string[];
  }>;
  edges: Array<{
    from: string;
    to: string;
    type: string;
    when?: string;
  }>;
  graphId?: string;
  name?: string;
}

interface FsmGraphLibraryEntry {
  id: string;
  name: string;
  updatedAt: number;
  origin: "user" | "llm";
  enabled: boolean;
  kind?: "interactive" | "workflow";
  validation?: import("../../agent/fsm/authoring/diagnostics.js").GraphValidation;
  draftContextId?: string;
  color?: string;
}

interface FsmGraphConfigJson {
  version: number;
  kind?: "interactive" | "workflow";
  entryNodeId: string;
  terminalNodeId?: string;
  nodes: Array<{
    id: string;
    name?: string;
    pins?: Array<{ name: string }>;
    actions?: Array<{ type: string; params?: Record<string, unknown> }>;
    selfLoop?: boolean;
  }>;
  edges: Array<{
    id?: string;
    from: string;
    to: string;
    type: string;
    params?: Record<string, unknown>;
  }>;
}

interface FsmGraphLibraryRecord {
  id: string;
  name: string;
  description?: string;
  createdAt: number;
  updatedAt: number;
  config: FsmGraphConfigJson;
  origin: "user" | "llm";
  enabled: boolean;
  color?: string;
  validation?: import("../../agent/fsm/authoring/diagnostics.js").GraphValidation;
  draftContextId?: string;
  draftRevision?: number;
  nodeLayout?: Record<string, { x: number; y: number }>;
}

interface FsmEditorAiDiff {
  addedNodeIds: string[];
  removedNodeIds: string[];
  addedEdges: string[];
  removedEdges: string[];
  netNodes: number;
  netEdges: number;
}

interface FsmEditorAiEditRequest {
  editorSessionId: string;
  graphId: string;
  record: FsmGraphLibraryRecord;
  prompt: string;
  providerId?: string;
  selectedNodeId?: string | null;
}

type FsmEditorAiEditResult =
  | {
      status: "ok";
      changed: boolean;
      record: FsmGraphLibraryRecord;
      validation: import("../../agent/fsm/authoring/diagnostics.js").GraphValidation;
      summary: string;
      diff: FsmEditorAiDiff;
    }
  | {
      status: "cancelled";
    };

type FsmEditorAiTraceStatus = "idle" | "running" | "error" | "cancelled";

interface FsmEditorAiTranscript {
  status: FsmEditorAiTraceStatus;
  messages: SessionMessage[];
  progressText?: string;
  pendingAsks?: UserAskRequestPayload[];
}

type FsmEditorAiStreamPayload =
  | {
      editorSessionId: string;
      kind: "delta";
      channel: "text" | "reasoning";
      text: string;
    }
  | {
      editorSessionId: string;
      kind: "snapshot";
      status: FsmEditorAiTraceStatus;
      messages: SessionMessage[];
      progressText?: string;
      pendingAsks?: UserAskRequestPayload[];
    };

interface FsmBuiltinTemplate {
  mode: "react" | "react_v2" | "ask" | "plan_execute" | "subagent";
  label: string;
  description: string;
}

interface FsmActionCatalogEntry {
  type: string;
  title?: string;
  description?: string;
  paramsSchema: Record<string, unknown>;
}

interface ToolPermissionUpdate {
  name: string;
  displayName: string;
  description: string;
  displayDescription: string;
  defaultPermissionLevel: 0 | 1 | 2;
  permissionLevel: 0 | 1 | 2;
  offered: boolean;
  offerLocked?: boolean;
  visible: boolean;
  displayLocked?: boolean;
  callCount?: number;
}

interface ToolCatalogEntry {
  name: string;
  displayName: string;
  description: string;
  displayDescription: string;
  categoryId: string;
  defaultPermissionLevel: 0 | 1 | 2;
  permissionLevel: 0 | 1 | 2;
  offered: boolean;
  offerLocked?: boolean;
  visible: boolean;
  displayLocked?: boolean;
  callCount?: number;
}

interface ToolCategory {
  id: string;
  label: string;
  description: string;
}

interface ToolCatalogGroup {
  category: ToolCategory;
  tools: ToolCatalogEntry[];
}

interface ShellSafety {
  enabled: boolean;
  fatalPolicy: "ask" | "block";
}

interface DevModeDirEntry {
  name: string;
  path: string;
  kind: "dir" | "file";
  ext: string;
  executable?: boolean;
}

type DevModeListResult =
  | { ok: true; entries: DevModeDirEntry[] }
  | { ok: false; message: string };

type ProjectFileContentResult =
  | { ok: true; content: string; sizeBytes: number }
  | { ok: false; message: string };

type DevModeSearchResult =
  | {
      ok: true;
      files: Array<{ path: string; rel: string }>;
      truncated: boolean;
    }
  | { ok: false; message: string };

interface DevModeSearchOptions {
  limit?: number;
  deadlineMs?: number;
  listAll?: boolean;
  codeOnly?: boolean;
  includeEngine?: boolean;
  engineOnly?: boolean;
}

interface DevModeIndexChunk {
  requestId: number;
  files: Array<{ path: string; rel: string }>;
  done: boolean;
  truncated: boolean;
}

type EditorFileResult =
  | {
      ok: true;
      content: string;
      encoding: "utf8" | "utf8-bom" | "non-utf8";
      sizeBytes: number;
      mtimeMs: number;
    }
  | { ok: false; message: string };

type DevModeFsEvent = {
  rootPath: string;
  events: Array<{ path: string; kind: "add" | "change" | "unlink" }>;
};

type VcsBadge = "M" | "A" | "D" | "U" | "C";

type VcsFileDiff = {
  allAdded: boolean;
  lines: Array<{ line: number; kind: "M" | "A" }>;
  deleted: Array<{ beforeLine: number; count: number }>;
};

type VcsBlameLine = {
  line: number;
  rev: string;
  author: string;
  time: number | null;
  summary: string | null;
};

type VcsBlameResult =
  | { ok: true; kind: "git" | "svn"; lines: VcsBlameLine[] }
  | { ok: false; message: string };

type VcsFileBaseResult =
  | {
      ok: true;
      kind: "git" | "svn";
      content: string;
      tracked: boolean;
    }
  | { ok: false; message: string };

type VcsStatusResult =
  | {
      ok: true;
      vcs: "git" | "svn" | "none";
      entries: Array<{ path: string; status: VcsBadge }>;
      aheadCount: number;
      behindCount: number;
    }
  | { ok: false; message: string };

type VcsActionInput =
  | { kind: "git-stage"; paths: string[] }
  | { kind: "git-unstage"; paths: string[] }
  | { kind: "git-discard"; paths: string[] }
  | { kind: "svn-revert"; paths: string[] }
  | { kind: "svn-update"; paths: string[] };

type DevTaskRunStatus =
  | "running"
  | "done"
  | "failed"
  | "timeout"
  | "cancelled"
  | "spawn-error";

type DevTaskConfigQueryResult =
  | {
      ok: true;
      tasks: Array<{ id: string; command: string; origin?: "file" | "unreal" }>;
      unrealError?: string | null;
      debugSupported?: boolean;
      debugKind?: "unreal" | "electron" | "web" | null;
    }
  | { ok: false; message: string };

type DevTaskRunSnapshot = {
  runId: string;
  task: string;
  workspacePath: string;
  command: string;
  status: DevTaskRunStatus;
  exitCode: number | null;
  startedAt: number;
  durationMs: number | null;
  buffer: string;
  bufferTruncated: boolean;
  progress: DevTaskProgressSnapshot | null;
  failureHint: string | null;
};

type DevTaskOutputEvent = {
  runId: string;
  task: string;
  workspacePath: string;
  command?: string;
  stream: "stdout" | "stderr";
  text: string;
  reveal?: boolean;
};

type UbtBuildPhase = "analyzing" | "generating" | "compiling" | "linking";

type DevTaskProgressSnapshot = {
  phase: UbtBuildPhase;
  totalActions: number | null;
  doneActions: number | null;
  currentAction: string | null;
  actionsPerSecond: number | null;
  etaMs: number | null;
};

type DevTaskProgressEvent = DevTaskProgressSnapshot & {
  runId: string;
  task: string;
  workspacePath: string;
  elapsedMs: number;
};

type DevTaskStateResult = {
  ok: true;
  active: DevTaskRunSnapshot[];
  last: Record<string, DevTaskRunSnapshot>;
  buildGate: { ok: true } | { ok: false; message: string };
};

type RunDevTaskResult =
  | { ok: true; runId: string; command: string }
  | { ok: false; message: string; runId?: string };

type DebugSourceBreakpoint = {
  path: string;
  line: number;
  condition?: string;
};
type DebugLineBreakpoint = { line: number; condition?: string };
type DebugStackFrame = {
  id: number;
  name: string;
  line: number;
  column: number;
  moduleId?: string | number;
  source?: {
    path?: string;
    name?: string;
    sourceReference?: number;
  };
};
type DebugThread = {
  id: number;
  name: string;
};
type DebugTarget = {
  id: string;
  kind: "lldb" | "node" | "chrome";
  label: string;
  status: "starting" | "running" | "stopped" | "ended";
  stoppedReason?: string;
  threadCount?: number;
};
type DebugVariable = {
  name: string;
  value: string;
  type?: string;
  variablesReference: number;
};
type DebugConsoleEntry = {
  timestamp: number;
  direction: "send" | "receive" | "error";
  text: string;
};
type DebugSnapshot = {
  workspacePath: string;
  status: "idle" | "building" | "starting" | "running" | "stopped" | "error";
  recipe?: "unreal" | "electron" | "web";
  adapterPath?: string;
  adapterVersion?: string;
  pdbModuleAllowlist?: string[];
  program?: string;
  stopped?: {
    reason?: string;
    description?: string;
    threadId?: number;
    allThreadsStopped?: boolean;
  };
  threads?: DebugThread[];
  selectedThreadId?: number;
  selectedFrameId?: number;
  stack: DebugStackFrame[];
  locals: DebugVariable[];
  error?: string;
  progressText?: string;
  console?: DebugConsoleEntry[];
  targets?: DebugTarget[];
  selectedTargetId?: string;
  skipAsserts?: boolean;
  skippedAssertCount?: number;
};

interface AppNotifyEntryView {
  id: number;
  title: string;
  body: string;
  sessionId?: string;
  createdAt: number;
  read: boolean;
}

interface AppNotifySnapshotView {
  entries: AppNotifyEntryView[];
  unreadCount: number;
  latestId?: number;
  latest?: AppNotifyEntryView;
  present?: "toast" | "popup";
}

interface JellyBotBridge {
  appName: string;
  platform: string;
  arch: string;
  getWorkspaceSettings: () => Promise<ResolvedWorkspaceSettings>;
  listComputerLogins: () => Promise<import("../../shared/computerLogins.js").ComputerLoginList>;
  removeComputerLogin: (origin: string, account: string) => Promise<import("../../shared/computerLogins.js").ComputerLoginRemoveResult>;
  clearComputerLogins: () => Promise<import("../../shared/computerLogins.js").ComputerLoginClearResult>;
  onComputerLoginsChanged?: (handler: () => void) => () => void;
  getComputerUseAccelerationStatus: () => Promise<import("../../shared/computerUseAcceleration.js").ComputerUseAccelerationStatus>;
  clearComputerUseShortcuts: () => Promise<import("../../shared/computerUseAcceleration.js").ClearComputerUseShortcutsResult>;
  deleteComputerUseShortcut: (id: string) => Promise<import("../../shared/computerUseAcceleration.js").DeleteComputerUseShortcutResult>;
  getRemoteConfig: () => Promise<{ config: RemoteRelayConfig; hasKey: boolean }>;
  setRemoteConfig: (patch: Partial<RemoteRelayConfig>) => Promise<{ config: RemoteRelayConfig }>;
  syncMemoryNow: () => Promise<{ outcome: MemorySyncOutcomeSnapshot; status: MemorySyncStatusSnapshot }>;
  fullResyncMemory: () => Promise<{ outcome: MemorySyncOutcomeSnapshot; status: MemorySyncStatusSnapshot }>;
  getMemorySyncStatus: () => Promise<{ status: MemorySyncStatusSnapshot }>;
  regenerateRemoteDeviceId: () => Promise<{ config: RemoteRelayConfig }>;
  saveRemoteKey: (key: string) => Promise<{ ok: boolean; error?: string }>;
  getRemoteStatus: () => Promise<{ status: string }>;
  onRemoteStatus: (listener: (payload: { status: string; detail?: string }) => void) => () => void;
  onRemoteActivity: (listener: () => void) => () => void;
  getUpdateState: () => Promise<{
    currentVersion: string;
    platform: string;
    serverUrl?: string;
    defaultServerUrl?: string;
    maintenance: UpdateMaintenanceState | null;
    check: { at: number; entry: { version: string; url: string; sha256?: string } | null; upToDate: boolean } | null;
  }>;
  setUpdateConfig: (input: { serverUrl: string }) => Promise<{
    ok: boolean;
    serverUrl?: string;
    defaultServerUrl?: string;
    error?: string;
  }>;
  checkForUpdate: (input?: { force?: boolean }) => Promise<{
    ok: boolean;
    error?: string;
    serverUrl?: string;
    entry?: { version: string; url: string; sha256?: string } | null;
    checkedAt?: number;
    currentVersion?: string;
    upToDate?: boolean;
  }>;
  runUpdate: () => Promise<{ ok: boolean; error?: string }>;
  onUpdateState: (listener: (state: UpdateMaintenanceState) => void) => () => void;
  onLlmProvidersChanged: (listener: () => void) => () => void;
  onObjectStorageChanged: (listener: () => void) => () => void;
  onDecisionModelChanged: (listener: () => void) => () => void;
  onImageGenProvidersChanged: (listener: () => void) => () => void;
  getSettingsSnapshot: () => Promise<SettingsSnapshot>;
  reportAppearance: (appearance: { dark: boolean; accent: string; onAccent: string }) => void;
  saveWorkspaceSettings: (
    settings: {
      providers?: LlmProvider[];
      activeProviderId?: string;
      visionProviderId?: string | null;
      inlineCompletionProviderId?: string | null;
      imageGenProviders?: ImageGenProvider[];
      activeImageGenProviderId?: string;
      jevProvider?: JevProvider | null;
      objectStorage?: ObjectStorageConfig | null;
      fullPermissionsDefault?: boolean;
      autoSkillSummarizeDefault?: boolean;
      autoApproveSkillUpdates?: boolean;
      autoDecideApprovals?: boolean;
      autoDecideStrictness?: "cautious" | "standard" | "aggressive";
      contextLimitTokens?: number;
      compactTriggerRatio?: number;
      iterationProtectRawIterationCount?: number;
      iterationProtectTokenRatio?: number;
      maxModelIterations?: number;
      maxTurnTokens?: number;
      llmRequestTimeoutMs?: number;
      llmUserAgentName?: string;
      environmentContext?: EnvironmentContextFlags;
      activeWorkspaceId?: string;
      userMemoryAutoExtract?: boolean;
      projectMemoryAutoExtract?: boolean;
      toolStatsEnabled?: boolean;
      virtualCursorEnabled?: boolean;
      pointerTakeoverEnabled?: boolean;
      computerUseToolsIncluded?: boolean;
      computerUseShortcutsEnabled?: boolean;
      browserAutoSaveLogins?: boolean;
      devMode?: Partial<import("../../settings/devModePreferences.js").DevModePreferences>;
      themeId?: "dark" | "light";
      uiLanguage?: "en" | "zh";
      accentColor?: string | null;
      uiFontScale?: number;
      chatFontScale?: number;
      sidebarNav?: import("../../settings/sidebarNav.js").SidebarNavConfig;
    },
  ) => Promise<ResolvedWorkspaceSettings>;
  exportSettingsBackup: (passphrase: string) => Promise<{
    ok: boolean;
    canceled?: boolean;
    path?: string;
    sections?: string[];
    error?: string;
  }>;
  importBackupSummary: () => Promise<{
    ok: boolean;
    canceled?: boolean;
    path?: string;
    version?: number;
    sections?: string[];
    exportedAt?: string;
    appVersion?: string;
    error?: string;
  }>;
  applySettingsBackup: (
    path: string,
    passphrase: string,
  ) => Promise<{
    ok: boolean;
    applied?: string[];
    backups?: string[];
    warnings?: string[];
    error?: string;
  }>;
  setActiveProvider: (providerId: string) => Promise<ResolvedWorkspaceSettings>;
  setComposerRunMode: (
    runMode: "agent" | "ask" | "plan",
  ) => Promise<ResolvedWorkspaceSettings>;
  setComposerInfinite: (
    enabled: boolean,
  ) => Promise<ResolvedWorkspaceSettings>;
  setReasoningEffort: (
    level: ReasoningEffort,
  ) => Promise<ResolvedWorkspaceSettings>;
  setComposerVoiceMode: (
    enabled: boolean,
  ) => Promise<ResolvedWorkspaceSettings>;
  setComposerPowerCombo: (req: {
    composerInfinite: boolean;
    reasoningEffort: ReasoningEffort;
  }) => Promise<ResolvedWorkspaceSettings>;
  setApiKey: (req: {
    providerId: string;
    apiKey?: string;
    copyFromProviderId?: string;
    clear?: boolean;
  }) => Promise<{ apiKeyConfigured: boolean }>;
  testObjectStorage: (req?: {
    objectStorage?: ObjectStorageConfig;
  }) => Promise<{ ok: true; message: string } | { ok: false; message: string }>;
  testJevModel: () => Promise<{ ok: boolean; message: string }>;
  checkLlmHealth: (req?: {
    providerId?: string;
  }) => Promise<LlmHealthResult>;
  probeLlmModels: (req: {
    baseUrl: string;
    apiKey?: string;
    providerId?: string;
    apiProtocol?: LlmProvider["apiProtocol"];
  }) => Promise<LlmProbeModelsResult>;
  hasUsableLlmProvider: () => Promise<{ usable: boolean }>;
  getProviderBalance: (req?: {
    providerId?: string;
  }) => Promise<ProviderBalanceResult>;
  getProviderUsage: (req?: {
    force?: boolean;
  }) => Promise<ProviderUsageResult>;
  usagePopupAction: (action: UsagePopupAction) => void;
  onUsagePopupPresent: (
    handler: (payload: {
      theme?: string;
      accentColor?: string | null;
      visible?: boolean;
      pinned?: boolean;
      revealSeq?: number;
    }) => void,
  ) => () => void;
  optimizeUserPrompt: (req: {
    text: string;
    sessionId?: string;
    providerId?: string;
  }) => Promise<{ text: string } | { error: string }>;
  completeInlineCode: (req: {
    requestId: string;
    sessionId?: string;
    providerId?: string;
    workspacePath?: string;
    languageId: string;
    fileName: string;
    prefix: string;
    suffix: string;
  }) => Promise<{ text: string }>;
  cancelInlineCode: (requestId: string) => void;
  listSessions: (filter?: { workspaceId?: string; archived?: boolean }) => Promise<SessionSummary[]>;
  cliAgents?: {
    list: (req?: { forceProbe?: boolean }) => Promise<CliAgentsListResponse>;
    probe: (agentId: CliAgentId) => Promise<CliAgentProbeResult>;
    updateConfig: (patch: Record<string, unknown>) => Promise<unknown>;
    listRemoteSessions?: (req: {
      agentId: CliAgentId;
      cwd?: string;
      cursor?: string;
    }) => Promise<CliAgentRemoteSessionListResponse>;
    importSession?: (req: {
      agentId: CliAgentId;
      remoteSessionId: string;
      cwd: string;
      title?: string;
      workspaceId?: string;
      updatedAt?: number;
    }) => Promise<Session | null>;
    forkSession?: (sessionId: string) => Promise<Session | null>;
    onChanged: (listener: () => void) => () => void;
  };
  listWorkspaceSessionPages: (
    request: import("../../shared/workspaceSessionPages.js").WorkspaceSessionPageRequest,
    cocoSessionIds?: readonly string[],
  ) => Promise<import("../../shared/workspaceSessionPages.js").WorkspaceSessionPages<SessionSummary>>;
  getSessionSummary: (sessionId: string) => Promise<SessionSummary | null>;
  getSession: (sessionId: string) => Promise<Session | null>;
  getSessionTail: (
    sessionId: string,
    opts?: { turns?: number },
  ) => Promise<SessionTailResult | null>;
  getMessagesBefore: (
    sessionId: string,
    beforeMessageId: string,
    opts?: { turns?: number },
  ) => Promise<SessionMessageWindow | null>;
  fsmGraphConfig: (
    mode: "react" | "ask" | "plan_execute" | "subagent",
  ) => Promise<FsmGraphView | null>;
  fsmGraphViewById: (id: string) => Promise<FsmGraphView | null>;
  listFsmGraphs: () => Promise<FsmGraphLibraryEntry[]>;
  listComposerGraphs?: () => Promise<FsmGraphLibraryEntry[]>;
  getFsmGraph: (id: string) => Promise<FsmGraphLibraryRecord | null>;
  createFsmGraph: (
    name: string,
    options?: { kind?: "interactive" | "workflow" },
  ) => Promise<FsmGraphLibraryRecord>;
  forkBuiltinFsmGraph: (
    mode: "react" | "react_v2" | "ask" | "plan_execute" | "subagent",
    name?: string,
  ) => Promise<FsmGraphLibraryRecord>;
  fsmBuiltinTemplates: () => Promise<FsmBuiltinTemplate[]>;
  saveFsmGraph: (record: FsmGraphLibraryRecord) => Promise<FsmGraphLibraryRecord>;
  deleteFsmGraph: (id: string) => Promise<void>;
  setFsmGraphEnabled: (
    id: string,
    enabled: boolean,
  ) => Promise<FsmGraphLibraryRecord | null>;
  analyzeFsmGraph: (config: FsmGraphLibraryRecord["config"]) => Promise<import("../../agent/fsm/authoring/diagnostics.js").GraphValidation>;
  commitFsmGraphDraft: (record: FsmGraphLibraryRecord) => Promise<FsmGraphLibraryRecord>;
  validateFsmGraph: (config: FsmGraphConfigJson) => Promise<{ ok: true }>;
  fsmActionCatalog: () => Promise<FsmActionCatalogEntry[]>;
  aiEditFsmGraph?: (req: FsmEditorAiEditRequest) => Promise<FsmEditorAiEditResult>;
  getFsmGraphAiTranscript?: (editorSessionId: string) => Promise<FsmEditorAiTranscript>;
  onFsmGraphAiStream?: (handler: (payload: FsmEditorAiStreamPayload) => void) => () => void;
  respondFsmGraphAiUserAsk?: (req: UserAskResponseRequest) => Promise<boolean>;
  cancelFsmGraphAiEdit?: (editorSessionId: string) => Promise<void>;
  disposeFsmGraphAiEdit?: (editorSessionId: string) => Promise<void>;
  getSubagent: (
    sessionId: string,
    subagentId: string,
  ) => Promise<SubagentDetailSnapshot | null>;
  listRunningSubagents: (
    sessionId: string,
  ) => Promise<SubagentStatusSnapshot[]>;
  listSubagents: (sessionId: string) => Promise<SubagentRunSummary[]>;
  getSubagentTranscript: (
    sessionId: string,
    subagentId: string,
  ) => Promise<SubagentTranscript | null>;
  stopSubagent: (
    sessionId: string,
    subagentId: string,
  ) => Promise<{ ok: boolean }>;
  searchSessions: (query: string) => Promise<SessionSearchHit[]>;
  startTurn: (req: StartTurnRequest) => Promise<StartTurnResponse>;
  setSessionProvider: (
    sessionId: string,
    providerId: string,
  ) => Promise<Session>;
  setComposerPrefs: (
    sessionId: string,
    patch: {
      runMode?: "agent" | "ask" | "plan" | "custom" | null;
      fsmGraphId?: string | null;
      infinite?: boolean | null;
      reasoningEffort?: ReasoningEffort | null;
    },
  ) => Promise<Session>;
  enqueuePrompt: (req: EnqueuePromptRequest) => Promise<EnqueuePromptResponse>;
  listPromptQueue: (sessionId: string) => Promise<QueuedPrompt[]>;
  removeQueuedPrompt: (
    sessionId: string,
    promptId: string,
  ) => Promise<PromptQueueMutationResponse>;
  updateQueuedPromptText: (
    sessionId: string,
    promptId: string,
    text: string,
  ) => Promise<PromptQueueMutationResponse>;
  removeTurnError: (
    sessionId: string,
    messageId: string,
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  promoteQueuedPrompt: (
    sessionId: string,
    promptId: string,
  ) => Promise<PromptQueueMutationResponse>;
  deferQueuedPrompt: (
    sessionId: string,
    promptId: string,
  ) => Promise<PromptQueueMutationResponse>;
  moveQueuedPromptToFront: (
    sessionId: string,
    promptId: string,
  ) => Promise<PromptQueueMutationResponse>;
  cancelTurn: (sessionId: string) => Promise<boolean>;
  takePromptRestore: (
    sessionId: string,
  ) => Promise<{ text: string; attachments: AttachmentDraft[] } | null>;
  pauseTurn: (sessionId: string) => Promise<{ ok: boolean; reason?: string }>;
  resumeTurn: (req: {
    sessionId: string;
    fullPermissions: boolean;
    autoSkillSummarize?: boolean;
  }) => Promise<{ ok: boolean; reason?: string }>;
  compactSession: (
    sessionId: string,
    options?: { protectTokenRatio?: number },
  ) => Promise<{
    ok: boolean;
    reason?: string;
    compacted?: boolean;
    estimatedTokens?: number;
  }>;
  clearSession: (
    sessionId: string,
  ) => Promise<{ ok: boolean; reason?: string }>;
  endSession: (
    sessionId: string,
  ) => Promise<{
    ok: boolean;
    reason?: string;
    compacted?: boolean;
    estimatedTokens?: number;
  }>;
  abortToolCall: (req: {
    sessionId: string;
    toolCallId: string;
  }) => Promise<{ stopped: boolean }>;
  deleteSession: (sessionId: string) => Promise<boolean>;
  setSessionArchived: (req: {
    sessionId: string;
    archived: boolean;
  }) => Promise<SessionSummary>;
  respondToolApproval: (req: ToolApprovalResponseRequest) => Promise<boolean>;
  explainToolApproval: (req: import("../../agent/ipcTypes.js").ToolApprovalExplanationRequest) =>
    Promise<import("../../agent/ipcTypes.js").ToolApprovalExplanation | null>;
  respondUserAsk: (req: UserAskResponseRequest) => Promise<boolean>;
  respondHandoffPassword: (requestId: string, submission: import("../../shared/askUser.js").HandoffPasswordSubmission) => Promise<import("../../shared/askUser.js").HandoffPasswordStatus>;
  respondVcsAuth: (req: {
    requestId: string;
    credentials: { username: string; password: string } | null;
    remember: boolean;
  }) => Promise<boolean>;
  approvePlan: (
    sessionId: string,
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  discardPlan: (
    sessionId: string,
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  listPendingToolApprovals: (
    sessionId: string,
  ) => Promise<ToolApprovalRequestPayload[]>;
  listPendingUserAsks: (sessionId: string) => Promise<UserAskRequestPayload[]>;
  listWorkspaces: () => Promise<Workspace[]>;
  listArchivedWorkspaces: () => Promise<Workspace[]>;
  setWorkspaceArchived: (req: {
    workspaceId: string;
    archived: boolean;
  }) => Promise<Workspace>;
  createWorkspace: (req: {
    name: string;
    path: string;
  }) => Promise<Workspace>;
  listWorkspaceTemplates: () => Promise<WorkspaceTemplateInfo[]>;
  inspectWorkspaceInit: (req: {
    path: string;
    templateId: WorkspaceTemplateId;
  }) => Promise<WorkspaceTemplateInitInspection>;
  createWorkspaceFromTemplate: (req: {
    templateId: WorkspaceTemplateId;
    name: string;
    path: string;
  }) => Promise<WorkspaceTemplateInitOutcome>;
  cancelWorkspaceInit: (runId: string) => Promise<boolean>;
  onWorkspaceInitProgress: (
    handler: (progress: WorkspaceInitProgress) => void,
  ) => () => void;
  updateWorkspace: (req: {
    id: string;
    name?: string;
    path?: string;
  }) => Promise<Workspace>;
  deleteWorkspace: (workspaceId: string) => Promise<boolean>;
  getActiveWorkspaceId: () => Promise<string | null>;
  setActiveWorkspaceId: (workspaceId: string) => Promise<string>;
  pickWorkspaceFolder: () => Promise<string | null>;
  pickAttachmentFiles: (
    mode?: "images" | "files",
  ) => Promise<AttachmentDraft[]>;
  resolveAttachmentPaths: (paths: string[]) => Promise<AttachmentDraft[]>;
  savePastedImage: (input: {
    data: Uint8Array;
    mimeType?: string;
    name?: string;
  }) => Promise<AttachmentDraft | null>;
  readClipboardImage: () => Promise<AttachmentDraft | null>;
  captureDemoPreviewRect?: (rect: {
    x: number;
    y: number;
    width: number;
    height: number;
  }) => Promise<{ pngBase64: string; width: number; height: number } | null>;
  attachmentPathForFile: (file: File) => string;
  listTools: () => Promise<ToolCatalogGroup[]>;
  getShellSafety: () => Promise<ShellSafety>;
  setShellSafety: (req: {
    enabled?: boolean;
    fatalPolicy?: "ask" | "block";
  }) => Promise<ShellSafety>;
  setToolPermissionLevel: (req: {
    name: string;
    level: 0 | 1 | 2;
  }) => Promise<ToolPermissionUpdate>;
  setToolOffer: (req: {
    name: string;
    include: boolean;
  }) => Promise<ToolPermissionUpdate>;
  setToolDisplay: (req: {
    name: string;
    visible: boolean;
  }) => Promise<ToolPermissionUpdate>;
  getHiddenToolCards: () => Promise<string[]>;
  autoOrganizeToolOffers: () => Promise<{
    baseline: string[];
    offered: string[];
  }>;
  listMcpServers: () => Promise<McpServerRuntime[]>;
  upsertMcpServer: (input: McpServerUpsertInput) => Promise<McpServerRuntime>;
  removeMcpServer: (serverId: string) => Promise<boolean>;
  setMcpServerEnabled: (req: {
    id: string;
    enabled: boolean;
  }) => Promise<McpServerRuntime>;
  reconnectMcpServer: (serverId: string) => Promise<McpServerRuntime>;
  reloadMcpServers: () => Promise<McpServerRuntime[]>;
  listPlugins: () => Promise<import("../../plugins/types.js").PluginRuntimeSummary[]>;
  reloadPlugins: () => Promise<import("../../plugins/types.js").PluginRuntimeSummary[]>;
  listOfficialPluginCatalog: (opts?: {
    force?: boolean;
  }) => Promise<import("../../plugins/types.js").OfficialPluginCatalogSnapshot>;
  prepareOfficialPluginInstall: (req: {
    slug: string;
    upgradeDir?: string;
  }) => Promise<import("../../plugins/types.js").PreparedOfficialPluginInstall>;
  discardPreparedOfficialPluginInstall: (stagePath: string) => Promise<boolean>;
  pickPluginSource: (source: "local" | "linked" | "archive") => Promise<string | null>;
  previewPluginInstall: (
    req: import("../../plugins/types.js").PluginInstallPreviewRequest,
  ) => Promise<import("../../plugins/types.js").PluginInstallPreview>;
  commitPluginInstall: (
    req: import("../../plugins/types.js").PluginInstallCommitRequest,
  ) => Promise<import("../../plugins/types.js").PluginRuntimeSummary>;
  commitPluginUpgrade: (
    req: import("../../plugins/types.js").PluginUpgradeCommitRequest,
  ) => Promise<import("../../plugins/types.js").PluginRuntimeSummary>;
  uninstallPlugin: (req: { dir: string; purgeData?: boolean }) => Promise<boolean>;
  setPluginEnabled: (req: {
    dir: string;
    enabled: boolean;
  }) => Promise<import("../../plugins/types.js").PluginRuntimeSummary>;
  startPlugin: (
    dir: string,
  ) => Promise<import("../../plugins/types.js").PluginRuntimeSummary>;
  stopPlugin: (
    dir: string,
  ) => Promise<import("../../plugins/types.js").PluginRuntimeSummary>;
  restartPlugin: (
    dir: string,
  ) => Promise<import("../../plugins/types.js").PluginRuntimeSummary>;
  setPluginPermission: (req: {
    dir: string;
    permission: import("../../plugins/types.js").PluginPermission;
    decision: import("../../plugins/types.js").PluginPermissionDecision;
  }) => Promise<import("../../plugins/types.js").PluginRuntimeSummary>;
  setPluginActivation: (req: {
    dir: string;
    activation: import("../../plugins/types.js").PluginActivationMode;
  }) => Promise<import("../../plugins/types.js").PluginRuntimeSummary>;
  setPluginLlmProvider: (req: {
    dir: string;
    providerId: string | null;
  }) => Promise<import("../../plugins/types.js").PluginRuntimeSummary>;
  setPluginHookAllowFailClosed: (req: {
    dir: string;
    allowFailClosed: boolean;
  }) => Promise<import("../../plugins/types.js").PluginRuntimeSummary>;
  approvePluginUpdate: (
    dir: string,
  ) => Promise<import("../../plugins/types.js").PluginRuntimeSummary>;
  setPluginSecret: (req: {
    dir: string;
    name: string;
    value: string;
  }) => Promise<import("../../plugins/types.js").PluginRuntimeSummary>;
  updatePluginScope: (req: {
    dir: string;
    workspaceIds: string[];
  }) => Promise<import("../../plugins/types.js").PluginRuntimeSummary>;
  resetPluginHookCircuit: (req: {
    dir: string;
    hookId?: string;
  }) => Promise<import("../../plugins/types.js").PluginRuntimeSummary>;
  openPluginSurface: (
    req: import("../../plugins/types.js").PluginOpenSurfaceRequest,
  ) => Promise<boolean>;
  readPluginAppResource: (req: {
    pluginDir: string;
    serverId: string;
    resourceUri: string;
  }) => Promise<import("../../plugins/types.js").McpAppResourcePayload>;
  callPluginAppTool: (req: {
    pluginDir: string;
    serverId: string;
    toolName: string;
    arguments: Record<string, unknown>;
  }) => Promise<unknown>;
  dispatchPluginEvent: (
    event: import("../../plugins/types.js").PluginEvent,
  ) => Promise<boolean>;
  notifyPluginWorkspaceActivated: (
    workspaceId: string | null,
  ) => Promise<boolean>;
  notifyPluginSessionActivated: (
    sessionId: string | null,
  ) => Promise<boolean>;
  setPluginDockBadge: (req: {
    pluginDir: string;
    count: number;
    entrypointId?: string;
  }) => Promise<import("../../plugins/types.js").PluginSetDockBadgeResult>;
  setPluginEmbeddedBrowserViewport: (
    req: import("../../plugins/types.js").PluginEmbeddedBrowserViewportRequest,
  ) => Promise<import("../../plugins/types.js").PluginEmbeddedBrowserViewportResult>;
  listSkills: () => Promise<SkillRecord[]>;
  upsertSkill: (input: SkillUpsertInput) => Promise<SkillRecord>;
  removeSkill: (skillId: string) => Promise<boolean>;
  setSkillEnabled: (req: {
    id: string;
    enabled: boolean;
  }) => Promise<SkillRecord>;
  installSkillZip: (req?: { overwriteToken?: string }) => Promise<SkillInstallResult | SkillInstallConflict | null>;
  getSkillUsageStats: () => Promise<SkillUsageStatsRow[]>;
  listSkillRevisions: (skillId: string) => Promise<SkillRevisionEntry[]>;
  readSkillRevision: (req: { id: string; revision: number }) => Promise<SkillRevisionContent>;
  restoreSkillRevision: (req: { id: string; revision: number }) => Promise<SkillRecord>;
  setSkillDeprecated: (req: { id: string; deprecated: boolean }) => Promise<SkillRecord>;
  listSkillProposals: () => Promise<SkillProposalView[]>;
  resolveSkillProposal: (req: {
    id: string;
    decision: "accept" | "reject";
  }) => Promise<{ status: string; applied: number }>;
  getSkillCurationStatus: () => Promise<SkillCurationStatus>;
  curateSkillsNow: () => Promise<SkillCurationStatus & { ran: boolean }>;
  cancelSkillCuration: () => Promise<{ cancelled: boolean }>;
  onSkillCurationProgress: (
    handler: (progress: SkillCurationProgress) => void,
  ) => () => void;
  listSkillRoutines: () => Promise<SkillRoutinesOverview>;
  testSkillRoutine: (req: {
    skillId: string;
    routineId: string;
  }) => Promise<SkillRoutineTestReport>;
  compileSkillRoutine: (req: {
    ref: string;
  }) => Promise<SkillRoutineCompileOutcome>;
  listHooks: (req?: { workspacePath?: string }) => Promise<HooksSnapshot>;
  reloadHooks: (req?: { workspacePath?: string }) => Promise<HooksSnapshot>;
  saveUserHooks: (req: {
    workspacePath?: string;
    config: HooksFileConfig;
  }) => Promise<HooksSnapshot>;
  saveProjectHooks: (req: {
    workspacePath?: string;
    config: HooksFileConfig;
  }) => Promise<HooksSnapshot>;
  trustHookFile: (req: {
    workspacePath?: string;
    filePath: string;
  }) => Promise<HooksSnapshot>;
  revokeHookFile: (req: {
    workspacePath?: string;
    filePath: string;
  }) => Promise<HooksSnapshot>;
  testHook: (req: HookTestRequest) => Promise<HookTestResult>;
  listKnowledge: () => Promise<KnowledgeListSnapshotView>;
  importKnowledge: (req: import("../../knowledge/types.js").KnowledgeImportRequest) => Promise<import("../../knowledge/types.js").KnowledgeImportResult>;
  readKnowledge: (req: { id: string }) => Promise<KnowledgeDocDetailView | null>;
  revertKnowledge: (req: { id: string }) => Promise<KnowledgeListSnapshotView>;
  getUserMemory: () => Promise<UserMemorySnapshot>;
  saveUserMemory: (req: { profile: string }) => Promise<UserMemorySnapshot>;
  clearUserMemory: () => Promise<UserMemorySnapshot>;
  listAgentRules: () => Promise<AgentRulesSnapshot>;
  saveAgentRules: (req: { rules: AgentRule[] }) => Promise<AgentRulesSnapshot>;
  getProjectMemory: (req?: {
    workspacePath?: string;
    workspaceId?: string;
  }) => Promise<ProjectMemorySnapshot>;
  saveProjectMemory: (req: {
    body: string;
    workspacePath?: string;
    workspaceId?: string;
  }) => Promise<ProjectMemorySnapshot>;
  clearProjectMemory: (req?: {
    workspacePath?: string;
    workspaceId?: string;
  }) => Promise<ProjectMemorySnapshot>;
  getWorkingTreeStats: (workspacePath: string) => Promise<WorkingTreeStats>;
  getPathsDiffStats: (paths: string[]) => Promise<PathDiffStats[]>;
  listWorkingTreeChanges: (
    workspacePath: string,
  ) => Promise<WorkingTreeChangesResult>;
  getWorkingTreePathDiff: (
    workspacePath: string,
    relativePath: string,
  ) => Promise<WorkingTreePathDiff>;
  openWorkspaceChangesWindow: (
    workspacePath: string,
    relativePath?: string,
    checkpoint?: {
      sessionId: string;
      turnAnchorMessageId: string;
      pathKey?: string;
    },
  ) => Promise<{ ok: true }>;
  listTurnCheckpoints?: (
    sessionId: string,
  ) => Promise<import("../../shared/turnCheckpoints.js").TurnCheckpointSummary[]>;
  getTurnCheckpoint?: (
    sessionId: string,
    turnAnchorMessageId: string,
  ) => Promise<import("../../shared/turnCheckpoints.js").TurnCheckpointSummary | null>;
  getTurnCheckpointDiff?: (
    sessionId: string,
    turnAnchorMessageId: string,
    pathKey: string,
  ) => Promise<import("../../shared/turnCheckpoints.js").TurnCheckpointDiffResult>;
  applyTurnCheckpoint?: (
    request: import("../../shared/turnCheckpoints.js").TurnCheckpointApplyRequest,
  ) => Promise<import("../../shared/turnCheckpoints.js").TurnCheckpointApplyResult>;
  closeWorkspaceChangesWindow: () => Promise<{ ok: true }>;
  directoryHistory?: import("../../shared/directoryHistory.js").DirectoryHistoryBridge;
  openFileReader: (path: string) => Promise<{ ok: true }>;
  onFileReaderDocument: (
    handler: (payload: { path: string }) => void,
  ) => () => void;
  onWorkspaceChangesPath: (
    handler: (
      payload: import("../../shared/turnCheckpoints.js").WorkspaceChangesTarget,
    ) => void,
  ) => () => void;
  prepareCommit: (
    workspacePath: string,
    providerId?: string,
    paths?: string[],
  ) => Promise<PrepareCommitResult>;
  commitWorkspace: (req: {
    workspacePath: string;
    message: string;
    paths?: string[];
  }) => Promise<CommitResult>;
  openPath: (path: string) => Promise<string>;
  openExternal: (url: string) => Promise<boolean>;
  showItemInFolder: (path: string) => Promise<boolean>;
  saveFileAs: (
    path: string,
  ) => Promise<
    { ok: true; path: string } | { ok: false; canceled?: boolean; error?: string }
  >;
  downloadResponseFile: (request: {
    sessionId: string; messageId: string; fileId: string; containerId?: string; filename?: string;
  }) => Promise<{ ok: boolean; cancelled?: boolean; path?: string; error?: string }>;
  trashItem: (
    path: string,
  ) => Promise<{ ok: true } | { ok: false; message: string }>;
  cocoHistory: (scheduleId: string, cursor?: { at: number; id: string }) => Promise<import("../../coco/types.js").CocoHistoryPage>;
  cocoSnapshot: () => Promise<import("../../coco/types.js").CocoSnapshot>;
  cocoReadProfile: () => Promise<import("../../coco/profile.js").CocoProfile>;
  cocoSaveProfile: (input: import("../../coco/profile.js").CocoProfileSaveInput) => Promise<import("../../coco/types.js").CocoSnapshot>;
  cocoWorkResults: (workId: string) => Promise<import("../../coco/types.js").CocoWorkResult[]>;
  cocoReadTeammateMemory: (memberId: string) => Promise<string>;
  cocoReadTeammateAgentPrompt: (memberId?: string) => Promise<import("../../coco/types.js").CocoTeammateAgentPromptReadResult>;
  cocoActivity: () => Promise<import("../../coco/activity.js").CocoActivity>;
  onCocoActivity: (handler: (activity: import("../../coco/activity.js").CocoActivity) => void) => () => void;
  onCocoChanged: (handler: () => void) => () => void;
  onCocoPluginConfirmRequest?: (
    handler: (payload: {
      requestId: string;
      pluginDir: string;
      pluginDisplayName: string;
      summary: string;
      detail: string;
      eventCount: number;
    }) => void,
  ) => () => void;
  cocoRespondPluginConfirm?: (req: {
    requestId: string;
    approved: boolean;
  }) => Promise<boolean>;
  cocoCommand: (command: import("../../coco/types.js").CocoCommand) => Promise<import("../../coco/types.js").CocoSnapshot>;
  cocoHandoverSession: (sessionId: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  cocoTakeBackSession: (sessionId: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  networkSnapshot: () => Promise<import("../../network/types.js").NetworkSnapshot>;
  networkSetEnabled: (enabled: boolean) => Promise<import("../../network/types.js").NetworkSnapshot>;
  networkSetBlocked: (request: { shortId: string; blocked: boolean }) => Promise<import("../../network/types.js").NetworkSnapshot>;
  onNetworkChanged: (handler: () => void) => () => void;
  loopsList: () => Promise<LoopView[]>;
  loopsListRuns: (loopId: string, limit?: number) => Promise<LoopRunRecord[]>;
  loopsCreate: (loop: LoopInputPayload) => Promise<LoopView>;
  loopsUpdate: (loopId: string, loop: LoopInputPayload) => Promise<LoopView>;
  loopsDelete: (loopId: string) => Promise<boolean>;
  loopsSetEnabled: (loopId: string, enabled: boolean) => Promise<LoopView>;
  loopsDaemonStatus: () => Promise<LoopsDaemonView>;
  loopsInstallDaemon: () => Promise<LoopsDaemonView>;
  loopsEnsureDaemon: () => Promise<LoopsDaemonView>;
  loopsRepairDaemon: () => Promise<LoopsDaemonView>;
  loopsStopDaemon: () => Promise<LoopsDaemonView>;
  loopsUninstallDaemon: () => Promise<{
    ok: boolean;
    message?: string;
  }>;
  readTextFile: (
    path: string,
  ) => Promise<{ ok: true; content: string } | { ok: false; message: string }>;
  filterExistingFiles: (paths: string[]) => Promise<string[]>;
  filterExistingDirectories?: (paths: string[]) => Promise<string[]>;
  listDevModeDir: (path: string) => Promise<DevModeListResult>;
  collaborativeBranch: (request: import("../../shared/collaborative.js").CollaborativeRequest) => Promise<import("../../shared/collaborative.js").CollaborativeResult>;
  onCollaborativeChanged: (listener: (payload: { workspacePath: string }) => void) => () => void;
  runDevModeExecutable: (
    path: string,
  ) => Promise<{ ok: true } | { ok: false; message: string }>;
  readDevModeProjectFile: (path: string) => Promise<ProjectFileContentResult>;
  getDevModeEngineRoot: (rootPath: string) => Promise<string | null>;
  resolveDevModeSourcePath?: (
    rootPath: string,
    sourcePath: string,
  ) => Promise<string | null>;
  searchDevModeFiles: (
    rootPath: string,
    query: string,
    options?: DevModeSearchOptions,
  ) => Promise<DevModeSearchResult>;
  startDevModeFileIndex?: (
    rootPath: string,
    requestId: number,
    options?: DevModeSearchOptions,
  ) => Promise<{ ok: boolean; message?: string }>;
  cancelDevModeFileIndex?: () => Promise<void>;
  onDevModeIndexChunk?: (
    listener: (payload: DevModeIndexChunk) => void,
  ) => () => void;
  startDevModeTextSearch?: (
    rootPath: string,
    requestId: number,
    query: string,
    options?: { includeEngine?: boolean; engineOnly?: boolean; limit?: number },
  ) => Promise<{ ok: boolean; message?: string }>;
  cancelDevModeTextSearch?: () => Promise<void>;
  onDevModeTextSearchChunk?: (
    listener: (payload: {
      requestId: number;
      hits: Array<{ path: string; rel: string; line: number; column: number; preview: string }>;
      done: boolean;
      truncated: boolean;
      error?: string;
    }) => void,
  ) => () => void;
  watchDevModePath: (
    rootPath: string,
  ) => Promise<{ ok: true } | { ok: false; message: string }>;
  unwatchDevModePath: (rootPath: string) => Promise<{ ok: true }>;
  lookupCppSymbols: (
    rootPath: string,
    word: string,
  ) => Promise<
    Array<{
      name: string;
      kind:
        | "class"
        | "interface"
        | "struct"
        | "enum"
        | "type"
        | "function"
        | "variable";
      path: string;
      line: number;
      container?: string;
      containerChain?: string;
      params?: string;
      returnType?: string;
      isImpl?: boolean;
    }>
  >;
  searchSymbols: (
    rootPath: string,
    query: string,
    limit: number,
  ) => Promise<
    Array<{
      name: string;
      kind: string;
      path: string;
      line: number;
      container?: string;
    }>
  >;
  completeCppSymbols: (
    rootPath: string,
    request: {
      prefix: string;
      container?: string;
      memberOf?: string;
      receiver?: string;
      chain?: string[];
      limit?: number;
    },
  ) => Promise<
    Array<{
      name: string;
      kind: "class" | "interface" | "struct" | "enum" | "type" | "function" | "variable";
      path: string;
      line: number;
      container?: string;
      params?: string;
      returnType?: string;
      isImpl?: boolean;
      depth?: number;
    }>
  >;
  onClangdProgress: (
    listener: (
      payload:
        | { rootPath: string; phase: "indexing_speed"; speed: "normal" | "full" }
        | { rootPath: string; phase: "indexing" | "idle"; percent?: number; message?: string }
        | {
            rootPath: string;
            phase: "starting" | "ready" | "failed" | "generating" | "warning";
            message?: string;
          }
        | { rootPath: string; phase: "file"; path: string; state: "preamble" | "parsing" | "idle" },
    ) => void,
  ) => () => void;
  clangdStatus: (rootPath: string) => Promise<{
    ok: boolean;
    message?: string;
    indexingSpeed?: "normal" | "full";
    reason?: "invalid-request" | "missing-binary" | "missing-compile-db";
  }>;
  clangdSetIndexingSpeed: (rootPath: string, speed: "normal" | "full") => Promise<
    { ok: true; speed: "normal" | "full" } | { ok: false; message: string }
  >;
  clangdWarmup: (rootPath: string) => Promise<{ ok: boolean; message?: string }>;
  clangdInstallLatest: () => Promise<
    { ok: true; path: string } | { ok: false; message: string }
  >;
  clangdReferences: (
    rootPath: string,
    request: {
      path: string;
      line: number;
      column?: number;
      symbol?: string;
      text?: string;
    },
  ) => Promise<{
    ok: boolean;
    references?: Array<{
      path: string;
      line: number;
      column: number;
      endLine: number;
      endColumn: number;
    }>;
    message?: string;
  }>;
  clangdPrepareRename: (
    rootPath: string,
    request: {
      path: string;
      line: number;
      column?: number;
      text?: string;
    },
  ) => Promise<
    | { ok: true; range: { line: number; column: number; endLine: number; endColumn: number } | null }
    | { ok: false; message: string }
  >;
  clangdRename: (
    rootPath: string,
    request: {
      path: string;
      line: number;
      column?: number;
      text?: string;
    },
    newName: string,
  ) => Promise<
    | {
        ok: true;
        files: Array<{
          path: string;
          edits: Array<{ line: number; column: number; endLine: number; endColumn: number; newText: string }>;
        }>;
      }
    | { ok: false; message: string }
  >;
  clangdDefinition: (
    rootPath: string,
    request: {
      path: string;
      line: number;
      column?: number;
      symbol?: string;
      text?: string;
    },
  ) => Promise<{
    ok: boolean;
    definitions?: Array<{ path: string; line: number; column: number }>;
    message?: string;
  }>;
  clangdHover: (
    rootPath: string,
    request: {
      path: string;
      line: number;
      column?: number;
      symbol?: string;
      text?: string;
    },
  ) => Promise<{ ok: boolean; markdown?: string | null; message?: string }>;
  clangdCompletion: (
    rootPath: string,
    request: {
      path: string;
      line: number;
      column?: number;
      symbol?: string;
      text?: string;
      triggerCharacter?: string;
    },
    queryId?: string,
  ) => Promise<{
    ok: boolean;
    items?: Array<{
      label: string;
      kind: number;
      detail?: string;
      documentation?: string;
      signature?: string;
      insertText?: string;
      isSnippet?: boolean;
      sortText?: string;
      filterText?: string;
    }>;
    isIncomplete?: boolean;
    message?: string;
  }>;
  clangdIndexComplete: (
    rootPath: string,
    request: { prefix: string; container?: string; memberOf?: string; receiver?: string; chain?: string[] },
  ) => Promise<
    Array<{
      name: string;
      kind: "class" | "interface" | "struct" | "enum" | "type" | "function" | "variable";
      path: string;
      line: number;
      container?: string;
      depth?: number;
    }>
  >;
  clangdSignatureHelp: (
    rootPath: string,
    request: {
      path: string;
      line: number;
      column?: number;
      symbol?: string;
      text?: string;
    },
  ) => Promise<{
    ok: boolean;
    signatures?: Array<{
      label: string;
      activeParameter: number;
      parameters: string[];
      documentation?: string;
      parameterDocumentation?: string[];
    }>;
    activeSignature?: number;
    message?: string;
  }>;
  clangdDocChanged: (
    rootPath: string,
    path: string,
    text: string,
  ) => Promise<{ ok: true }>;
  clangdDocClosed: (rootPath: string, path: string) => Promise<{ ok: true }>;
  luaLsCompletion: (
    rootPath: string,
    request: import("../../main/luaLs/types.js").LuaLsPositionRequest,
  ) => Promise<import("../../main/luaLs/types.js").LuaLsCompletionResult>;
  luaLsHover: (
    rootPath: string,
    request: import("../../main/luaLs/types.js").LuaLsPositionRequest,
  ) => Promise<import("../../main/luaLs/types.js").LuaLsHoverResult>;
  luaLsSignatureHelp: (
    rootPath: string,
    request: import("../../main/luaLs/types.js").LuaLsPositionRequest,
  ) => Promise<import("../../main/luaLs/types.js").LuaLsSignatureHelpResult>;
  luaLsDefinition: (
    rootPath: string,
    request: import("../../main/luaLs/types.js").LuaLsPositionRequest,
  ) => Promise<import("../../main/luaLs/types.js").LuaLsDefinitionResult>;
  luaLsPrepareRename: (
    rootPath: string,
    request: import("../../main/luaLs/types.js").LuaLsPositionRequest,
  ) => Promise<import("../../main/luaLs/types.js").LuaLsPrepareRenameResult>;
  luaLsRename: (
    rootPath: string,
    request: import("../../main/luaLs/types.js").LuaLsPositionRequest,
    newName: string,
  ) => Promise<import("../../main/luaLs/types.js").LuaLsRenameResult>;
  luaLsDocChanged: (rootPath: string, path: string, text: string) => Promise<{ ok: true }>;
  luaLsDocClosed: (rootPath: string, path: string) => Promise<{ ok: true }>;
  findLuaScriptRoots: (rootPath: string) => Promise<string[]>;
  luaLsSemanticTokens: (
    rootPath: string,
    request: import("../../main/luaLs/types.js").LuaLsSemanticTokensRequest,
  ) => Promise<import("../../main/luaLs/types.js").LuaLsSemanticTokensResult>;
  onLanguageServerProgress: (
    listener: (payload: import("../../main/lsp/progressTypes.js").LanguageServerProgressEvent) => void,
  ) => () => void;
  tsLsCompletion: (
    rootPath: string,
    request: import("../../main/tsLs/types.js").TsLsPositionRequest,
  ) => Promise<import("../../main/tsLs/types.js").TsLsCompletionResult>;
  tsLsResolveCompletion: (
    rootPath: string,
    request: import("../../main/tsLs/types.js").TsLsResolveRequest,
  ) => Promise<import("../../main/tsLs/types.js").TsLsResolveResult>;
  tsLsHover: (
    rootPath: string,
    request: import("../../main/tsLs/types.js").TsLsPositionRequest,
  ) => Promise<import("../../main/tsLs/types.js").TsLsHoverResult>;
  tsLsSignatureHelp: (
    rootPath: string,
    request: import("../../main/tsLs/types.js").TsLsPositionRequest,
  ) => Promise<import("../../main/tsLs/types.js").TsLsSignatureHelpResult>;
  tsLsDefinition: (
    rootPath: string,
    request: import("../../main/tsLs/types.js").TsLsPositionRequest,
  ) => Promise<import("../../main/tsLs/types.js").TsLsLocationsResult>;
  tsLsReferences: (
    rootPath: string,
    request: import("../../main/tsLs/types.js").TsLsPositionRequest,
  ) => Promise<import("../../main/tsLs/types.js").TsLsLocationsResult>;
  tsLsDocChanged: (rootPath: string, path: string, text: string) => Promise<{ ok: true }>;
  tsLsDocClosed: (rootPath: string, path: string) => Promise<{ ok: true }>;
  clangdIncludeDirs: (
    rootPath: string,
    filePath: string,
  ) => Promise<{ ok: true; dirs: string[] } | { ok: false; message: string }>;
  clangdLogInclude: (entry: Record<string, unknown>) => Promise<{ ok: true }>;
  onCppSymbolProgress: (
    listener: (payload: {
      rootPath: string;
      phase: "scanning" | "idle";
      filesDone: number;
      filesTotal: number;
    }) => void,
  ) => () => void;
  getCppSymbolExtraRoots: (
    rootPath: string,
  ) => Promise<
    { ok: true; extraRoots: string[] } | { ok: false; message: string }
  >;
  addCppSymbolExtraRoot: (
    rootPath: string,
    dirPath: string,
  ) => Promise<
    | { ok: true; extraRoots: string[]; restarted: boolean; message?: string }
    | { ok: false; message: string }
  >;
  removeCppSymbolExtraRoot: (
    rootPath: string,
    dirPath: string,
  ) => Promise<
    | { ok: true; extraRoots: string[]; restarted: boolean; message?: string }
    | { ok: false; message: string }
  >;
  listDevModeFileExtensions?: (root: string, directory: string) => Promise<string[]>;
  mutateDevModeFile?: (root: string, request: import("../../shared/devModeFiles.js").DevModeFileRequest) =>
    Promise<import("../../shared/devModeFiles.js").DevModeFileResult>;
  listUnrealClassParents?: (root: string, directory: string) =>
    Promise<import("../../shared/devModeFiles.js").UnrealClassParentsResult>;
  regenerateDevModeProjectFiles?: (root: string, directory: string) => Promise<string | null>;
  readFileForEditor: (path: string) => Promise<EditorFileResult>;
  writeTextFile: (
    path: string,
    content: string,
    addBom: boolean,
  ) => Promise<{ ok: true } | { ok: false; message: string }>;
  onDevModeFsEvent: (
    listener: (payload: DevModeFsEvent) => void,
  ) => () => void;
  onVcsChanged: (
    listener: (payload: { rootPath: string }) => void,
  ) => () => void;
  onAppearanceChanged: (
    listener: (payload: {
      themeId: string;
      accentColor: string | null;
      uiFontScale?: number;
      chatFontScale?: number;
    }) => void,
  ) => () => void;
  setUiZoomFactor: (factor: number) => void;
  getVcsStatus: (rootPath: string) => Promise<VcsStatusResult>;
  getVcsFileDiff: (
    rootPath: string,
    absPath: string,
  ) => Promise<
    { ok: true; diff: VcsFileDiff } | { ok: false; message: string }
  >;
  getVcsFileBase: (
    rootPath: string,
    absPath: string,
  ) => Promise<VcsFileBaseResult>;
  annotateFile: (
    rootPath: string,
    absPath: string,
  ) => Promise<VcsBlameResult>;
  runVcsAction: (
    rootPath: string,
    action: VcsActionInput,
  ) => Promise<{ ok: boolean; message?: string }>;
  startSvnUpdate: (
    rootPath: string,
    runId: string,
    paths: string[],
  ) => Promise<{ ok: boolean; message?: string }>;
  cancelSvnUpdate: (runId: string) => Promise<{ ok: boolean }>;
  resolveSvnConflict: (
    rootPath: string,
    path: string,
    choice: "mine" | "theirs" | "both" | "working",
  ) => Promise<
    { ok: true; remaining: string[] } | { ok: false; message: string }
  >;
  onSvnUpdateEvent: (listener: (payload: SvnUpdateEventPayload) => void) => () => void;
  revealPath: (path: string) => Promise<{ ok: boolean }>;
  getDevTaskConfig: (
    workspacePath: string,
  ) => Promise<DevTaskConfigQueryResult>;
  getUnrealWorkspace: (workspacePath: string, refresh?: boolean) => Promise<import("../../unreal/workspaceTypes.js").UnrealWorkspaceResult>;
  checkUnrealProjectFilesStale: (workspacePath: string) => Promise<import("../../unreal/projectFilesStale.js").UnrealProjectFilesStaleResult>;
  selectUnrealBuild: (workspacePath: string, id: string) => Promise<import("../../unreal/workspaceTypes.js").UnrealWorkspaceResult>;
  runUnreal: (workspacePath: string, id: string) => Promise<RunDevTaskResult>;
  buildUnreal: (workspacePath: string, id: string, operation?: "build" | "rebuild" | "clean" | "liveCoding") => Promise<RunDevTaskResult>;
  unrealEditorRunning: (workspacePath: string, id: string) => Promise<{ ok: true; running: boolean } | { ok: false; message: string }>;
  getUnrealEditorMcpConnected: (workspaceId: string) => Promise<boolean>;
  onUnrealEditorMcpChanged: (handler: () => void) => () => void;
  unrealBlueprintReferences?: (
    workspacePath: string,
    symbol: import("../../shared/unrealBlueprintReferences.js").UnrealBlueprintSymbol,
  ) => Promise<import("../../shared/unrealBlueprintReferences.js").UnrealBlueprintReferencesResult>;
  openUnrealBlueprintReference?: (
    workspacePath: string,
    target: import("../../shared/unrealBlueprintReferences.js").UnrealBlueprintOpenTarget,
  ) => Promise<import("../../shared/unrealBlueprintReferences.js").UnrealBlueprintOpenResult>;
  selectUnrealBlueprintAsset?: (
    workspacePath: string,
    target: import("../../shared/unrealBlueprintReferences.js").UnrealBlueprintSelectTarget,
  ) => Promise<import("../../shared/unrealBlueprintReferences.js").UnrealBlueprintSelectResult>;
  runDevTask: (
    workspacePath: string,
    task: string,
  ) => Promise<RunDevTaskResult>;
  stopDevTask: (runId: string) => Promise<{ ok: boolean }>;
  getDevTaskState: (workspacePath: string) => Promise<DevTaskStateResult>;
  startDebug: (request: {
    buildId?: string;
    workspacePath: string;
    breakpoints: DebugSourceBreakpoint[];
    autoBuild?: boolean;
  }) => Promise<
    | { ok: true; snapshot: DebugSnapshot }
    | { ok: false; message: string; cancelled?: true; buildFailed?: true; snapshot?: DebugSnapshot }
  >;
  setDebugBreakpoints: (
    path: string,
    breakpoints: DebugLineBreakpoint[],
  ) => Promise<{ ok: boolean; message?: string }>;
  runDebugCommand: (
    command: "pause" | "continue" | "next" | "stepIn" | "stepOut" | "stop",
  ) => Promise<{ ok: boolean; message?: string }>;
  selectDebugThread: (
    threadId: number,
  ) => Promise<{ ok: boolean; message?: string }>;
  selectDebugTarget: (
    targetId: string,
  ) => Promise<{ ok: boolean; message?: string }>;
  selectDebugFrame: (
    frameId: number,
  ) => Promise<{ ok: boolean; message?: string; frame?: DebugStackFrame }>;
  evaluateDebugExpression: (
    expression: string,
    frameId: number,
  ) => Promise<
    | {
        ok: true;
        result: string;
        type?: string;
        variablesReference: number;
      }
    | { ok: false; message: string }
  >;
  getDebugVariables: (
    variablesReference: number,
  ) => Promise<
    | { ok: true; variables: DebugVariable[] }
    | { ok: false; message: string }
  >;
  setDebugSkipAsserts: (
    enabled: boolean,
    options?: { resumeIfPaused?: boolean },
  ) => Promise<
    | { ok: true; enabled: boolean; skippedAssertCount: number; resumed: boolean }
    | { ok: false; message: string }
  >;
  getDebugState: () => Promise<DebugSnapshot>;
  onDebugState: (listener: (snapshot: DebugSnapshot) => void) => () => void;
  onDevModeRequest: (
    listener: (payload: {
      id: number;
      op: string;
      payload: Record<string, unknown>;
    }) => void,
  ) => () => void;
  replyDevModeRequest: (
    id: number,
    result: { ok: boolean; message?: string; data?: unknown },
  ) => void;
  onDebugOutput: (
    listener: (payload: {
      workspacePath: string;
      entries: DebugConsoleEntry[];
    }) => void,
  ) => () => void;
  onDevTaskOutput: (
    listener: (payload: DevTaskOutputEvent) => void,
  ) => () => void;
  onDevTaskProgress: (
    listener: (payload: DevTaskProgressEvent) => void,
  ) => () => void;
  onDevTaskExit: (
    listener: (payload: DevTaskRunSnapshot) => void,
  ) => () => void;
  pushWorkspace: (
    workspacePath: string,
  ) => Promise<{ ok: boolean; message?: string; output?: string }>;
  pullWorkspace: (
    workspacePath: string,
  ) => Promise<{
    ok: boolean;
    updated?: boolean;
    conflicts?: string[];
    message?: string;
    output?: string;
  }>;
  abortWorkspaceMerge: (
    workspacePath: string,
  ) => Promise<{ ok: true } | { ok: false; message: string }>;
  getGitBranchInfo: (workspacePath: string) => Promise<{
    isRepo: boolean;
    branch: string;
    upstream: string;
    ahead: number;
    behind: number;
  }>;
  getPullPreview: (workspacePath: string) => Promise<{
    isRepo: boolean;
    branch: string;
    upstream: string;
    merging: boolean;
    conflicts: string[];
    ahead: number;
    behind: number;
    incoming: {
      path: string;
      status: "modified" | "added" | "deleted" | "renamed" | "copied" | "untracked";
      insertions: number;
      deletions: number;
      binary: boolean;
    }[];
  }>;
  resolveMergeConflict: (
    workspacePath: string,
    path: string,
    choice: "mine" | "theirs" | "both",
  ) => Promise<
    { ok: true; remaining: string[] } | { ok: false; message: string }
  >;
  finishMerge: (
    workspacePath: string,
  ) => Promise<
    | { ok: true; shortHash: string; subject: string }
    | { ok: false; message: string }
  >;
  backgroundFetchWorkspace: (
    workspacePath: string,
  ) => Promise<{ ok: boolean }>;
  getFooterVcsTargets: (
    workspacePath: string,
  ) => Promise<{ svn: boolean; gitRoot: string | null }>;
  getGitBehindCount: (
    workspacePath: string,
  ) => Promise<{ behindCount: number }>;
  svnUpdateAvailable: (
    workspacePath: string,
  ) => Promise<{ available: boolean }>;
  getProcessMetrics: () => Promise<ProcessMetrics>;
  getRecentLogs: () => Promise<LogEntry[]>;
  getToolStatsSummary: (req?: {
    sessionId?: string;
  }) => Promise<ToolInvocationSummaryRow[]>;
  getToolStatsDaily: (req?: {
    name?: string;
    sessionId?: string;
  }) => Promise<ToolInvocationDailyRow[]>;
  listToolStatsFailures: (req?: {
    name?: string;
    sessionId?: string;
    limit?: number;
    offset?: number;
  }) => Promise<ToolInvocationRecord[]>;
  listToolStatsInvocations: (req?: {
    name?: string;
    sessionId?: string;
    limit?: number;
    offset?: number;
  }) => Promise<ToolInvocationRecord[]>;
  getToolStatsInvocation: (id: string) => Promise<ToolInvocationRecord | null>;
  getToolStatsEnabled: () => Promise<boolean>;
  resetToolStats: () => Promise<number>;
  getToolDocOptimizationSnapshot?: () => Promise<ToolDocOptimizationSnapshot>;
  runToolDocOptimizationNow?: () => Promise<ToolDocOptimizationSnapshot | null>;
  revertToolDocOptimization?: (toolName: string) => Promise<{
    reverted: boolean;
    snapshot?: ToolDocOptimizationSnapshot;
  }>;
  getFullRequestLog: () => Promise<boolean>;
  setFullRequestLog: (enabled: boolean) => Promise<boolean>;
  openLogsFolder: () => Promise<{
    ok: boolean;
    path?: string;
    error?: string;
  }>;
  saveLogsToFile: (content: string) => Promise<SaveLogsResult>;
  dumpMemory: () => Promise<MemoryDumpResult>;
  getStorageUsage: () => Promise<StorageUsage>;
  cleanupStorage: () => Promise<CleanupResult>;
  terminalRun: (req: {
    command: string;
    cwd: string;
  }) => Promise<{ runId: string }>;
  terminalCancel: (runId: string) => Promise<{ ok: boolean }>;
  windowControls: {
    minimize: () => Promise<{ ok: boolean }>;
    toggleMaximize: () => Promise<{ ok: boolean; maximized: boolean }>;
    maximize: () => Promise<{ ok: boolean; maximized: boolean }>;
    close: () => Promise<{ ok: boolean }>;
  };
  reassertWindowFocus: () => Promise<{ ok: boolean; refocused: boolean }>;
  onMessageDialogRequest?: (
    handler: (
      request: import("../../shared/messageDialogChannel.js").MessageDialogConfirmRequest,
    ) => Promise<boolean>,
  ) => () => void;
  logEditorContextMenu?: (fields: Record<string, string | number | boolean | null>) => void;
  onWindowMaximizeChanged: (
    handler: (payload: { maximized: boolean }) => void,
  ) => () => void;
  onWindowCloseRequest: (handler: () => void) => () => void;
  speechStart: () => Promise<void>;
  speechStop: () => Promise<{
    text: string;
    lang: "ZH" | "EN" | null;
  }>;
  onSpeechEvent: (
    handler: (event: SpeechHelperEvent) => void,
  ) => () => void;
  onTerminalOutput: (
    handler: (payload: {
      runId: string;
      stream: "stdout" | "stderr";
      text: string;
    }) => void,
  ) => () => void;
  onTerminalDone: (
    handler: (payload: {
      runId: string;
      exitCode: number;
      signal?: string;
      cwd?: string;
    }) => void,
  ) => () => void;
  onDiagnosticLog: (handler: (entry: LogEntry) => void) => () => void;
  onAgentStream: (handler: (payload: AgentStreamPayload) => void) => () => void;
  onSessionUpdated: (handler: (summary: SessionSummary) => void) => () => void;
  onTurnCheckpointChanged?: (
    handler: (
      payload: import("../../shared/turnCheckpoints.js").TurnCheckpointChangedEvent,
    ) => void,
  ) => () => void;
  llmTimelineList: (sessionId: string) => Promise<LlmTimelineSnapshot>;
  onLlmTimelineUpdated: (
    handler: (payload: { sessionId: string }) => void,
  ) => () => void;
  llmUsageSession: (sessionId: string) => Promise<LlmSessionUsageView | null>;
  llmUsageSnapshot: () => Promise<LlmUsageSnapshotView>;
  llmUsageClear: (sessionId?: string) => Promise<LlmUsageSnapshotView>;
  onLlmUsageUpdated: (handler: (payload: LlmUsageSnapshotView) => void) => () => void;
  onNotificationCenterEvent: (
    handler: (payload: { eventName: string; params: unknown }) => void,
  ) => () => void;
  onPluginOpenSurface: (
    handler: (payload: {
      dir: string;
      surfaceType: "aux_pane" | "global";
      entrypoint: import("../../plugins/types.js").PluginUiEntrypoint;
      pluginDisplayName: string;
      toolArgs?: Record<string, unknown>;
    }) => void,
  ) => () => void;
  onPluginCloseSurfaces: (
    handler: (payload: { dir: string }) => void,
  ) => () => void;
  onSessionDeleted: (handler: (payload: { id: string }) => void) => () => void;
  onWorkspaceChanged: (
    handler: (payload: WorkspaceChangedPayload) => void,
  ) => () => void;
  onToolApproval: (
    handler: (payload: ToolApprovalRequestPayload) => void,
  ) => () => void;
  onVcsAuthRequest: (
    handler: (payload: {
      requestId: string;
      vcs: "git" | "svn";
      context: string;
      operation: string;
      detail?: string;
      defaultUsername?: string;
    }) => void,
  ) => () => void;
  onToolApprovalDismiss: (
    handler: (payload: ToolApprovalDismissPayload) => void,
  ) => () => void;
  onAutoApproval: (
    handler: (payload: AutoApprovalDecisionPayload) => void,
  ) => () => void;
  onUserAsk: (handler: (payload: UserAskRequestPayload) => void) => () => void;
  onComputerUseSound: (handler: (sound: import("../../tools/computerUse/sound.js").ComputerUseSound) => void) => () => void;
  onUserAskDismiss: (
    handler: (payload: UserAskDismissPayload) => void,
  ) => () => void;
  onCelebration: (
    handler: (payload: { source: "task" | "f12" }) => void,
  ) => () => void;
  onMenubarAction: (
    handler: (payload: {
      action: "new-task" | "loop" | "settings";
    }) => void,
  ) => () => void;
  onAppNotify: (
    handler: (snapshot: AppNotifySnapshotView) => void,
  ) => () => void;
  appNotify: (req: {
    title: string;
    body: string;
    sessionId?: string;
    inbox?: boolean;
  }) => Promise<void>;
  getNotifyLedger: () => Promise<AppNotifySnapshotView>;
  markNotifyRead: (req: {
    id?: number;
    all?: boolean;
  }) => Promise<AppNotifySnapshotView>;
  clearNotifyLedger: () => Promise<AppNotifySnapshotView>;
  notifyPopupAction: (
    id: number,
    action: "activate" | "dismiss",
  ) => Promise<void>;
  onNotifyActivate: (
    handler: (payload: { sessionId?: string }) => void,
  ) => () => void;
  bgTasks?: {
    list: (
      sessionId: string,
    ) => Promise<
      import("../../shared/backgroundTasks.js").BackgroundTaskSummary[]
    >;
    readLog: (req: {
      taskId: string;
      offsetBytes?: number;
      limitBytes?: number;
      tailLines?: number;
    }) => Promise<
      import("../../shared/backgroundTasks.js").BackgroundTaskLogReadResult
    >;
    stop: (taskId: string) => Promise<{
      ok: boolean;
      task?: import("../../shared/backgroundTasks.js").BackgroundTaskSummary;
      error?: string;
    }>;
    stopAll: (req: {
      sessionId: string;
      kind?: "job" | "daemon";
      cleanup?: "session" | "turn";
    }) => Promise<{ ok: boolean; stopped: number }>;
    sendInput: (req: {
      taskId: string;
      input: string;
      appendNewline?: boolean;
      signal?: "SIGINT" | "EOF";
    }) => Promise<{ ok: boolean; error?: string }>;
    remove: (taskId: string) => Promise<{ ok: boolean; error?: string }>;
    revealLog: (taskId: string) => Promise<{ ok: boolean; error?: string }>;
    subscribeLog: (taskId: string) => Promise<{ ok: boolean }>;
    unsubscribeLog: (taskId?: string) => Promise<{ ok: boolean }>;
    onLogChunk: (
      handler: (
        chunk: import("../../shared/backgroundTasks.js").BackgroundTaskLogChunkEvent,
      ) => void,
    ) => () => void;
  };
  browser?: {
    getState: (
      sessionId: string,
    ) => Promise<import("../../shared/browser.js").BrowserSessionState | null>;
    openTab: (req: {
      sessionId: string;
      url?: string;
      activate?: boolean;
    }) => Promise<import("../../shared/browser.js").BrowserTabSummary | null>;
    switchTab: (req: {
      sessionId: string;
      tabId: string;
    }) => Promise<import("../../shared/browser.js").BrowserTabSummary | null>;
    closeTab: (req: {
      sessionId: string;
      tabId: string;
    }) => Promise<{ closed: boolean; activeTabId: string | null }>;
    navigate: (req: {
      sessionId: string;
      tabId?: string;
      action: import("../../shared/browser.js").BrowserNavigateAction;
      url?: string;
    }) => Promise<import("../../shared/browser.js").BrowserTabSummary | null>;
    setViewport: (req: {
      sessionId: string | null;
      bounds: import("../../shared/browser.js").BrowserViewportBounds;
    }) => void;
    stopControl: (sessionId: string) => Promise<{ ok: boolean }>;
    resolveHandoff: (req: {
      sessionId: string;
      action: "resume" | "stop";
    }) => Promise<{ ok: boolean }>;
    setAnnotateMode: (req: {
      sessionId: string;
      enabled: boolean;
      tabId?: string;
      marks?: import("../../shared/browser.js").BrowserOverlayMark[];
      selectedId?: string | null;
    }) => Promise<import("../../shared/browser.js").BrowserSessionState | null>;
    syncAnnotations: (req: {
      sessionId: string;
      tabId: string;
      marks: import("../../shared/browser.js").BrowserOverlayMark[];
      selectedId: string | null;
    }) => Promise<{ ok: boolean }>;
    focusAnnotation: (req: {
      sessionId: string;
      tabId: string;
      selector?: string;
      rect: import("../../shared/browser.js").BrowserRect;
    }) => Promise<{ ok: boolean }>;
    captureCleanViewport: (req: {
      sessionId: string;
      tabId?: string;
    }) => Promise<string | null>;
    openDevTools: (req: {
      sessionId: string;
      tabId?: string;
    }) => Promise<{ ok: boolean }>;
    clearData: (
      scope: import("../../shared/browser.js").BrowserClearDataScope,
    ) => Promise<{ ok: boolean }>;
    getHistory: () => Promise<
      import("../../shared/browser.js").BrowserHistoryEntry[]
    >;
    removeHistoryEntry: (
      url: string,
    ) => Promise<import("../../shared/browser.js").BrowserHistoryRemoveResult>;
    clearHistory: () => Promise<
      import("../../shared/browser.js").BrowserHistoryClearResult
    >;
    autofillLogin?: (req: {
      sessionId: string;
      tabId?: string;
      account: string;
      submit?: boolean;
    }) => Promise<{ ok: boolean; error?: string; detail?: string }>;
    onHistoryChanged: (
      handler: (
        entries: import("../../shared/browser.js").BrowserHistoryEntry[],
      ) => void,
    ) => () => void;
    onState: (
      handler: (state: import("../../shared/browser.js").BrowserSessionState) => void,
    ) => () => void;
    onReveal: (
      handler: (event: import("../../shared/browser.js").BrowserRevealEvent) => void,
    ) => () => void;
    onAnnotationEvent: (
      handler: (
        event: import("../../shared/browser.js").BrowserAnnotationHostEvent,
      ) => void,
    ) => () => void;
  };
}

interface Window {
  jellybot?: JellyBotBridge;
}

declare module "monaco-editor/languages/definitions/cpp/cpp.js" {
  export const conf: {
    comments: unknown;
    brackets: unknown[];
    autoClosingPairs: unknown[];
    surroundingPairs: unknown[];
    [key: string]: unknown;
  };
  export const language: {
    defaultToken: string;
    tokenPostfix: string;
    brackets: Array<{ open: string; close: string; token: string }>;
    keywords: string[];
    operators: string[];
    symbols: string;
    escapes: string;
    integersuffix: string;
    floatsuffix: string;
    tokenizer: {
      root: unknown[];
      [state: string]: unknown[];
    };
    [key: string]: unknown;
  };
}

declare module "monaco-editor/languages/definitions/lua/lua.js" {
  export const language: {
    keywords: string[];
    tokenizer: {
      root: unknown[];
      [state: string]: unknown[];
    };
    [key: string]: unknown;
  };
}
