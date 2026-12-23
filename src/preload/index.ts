import type {
  McpAppResourcePayload,
  OfficialPluginCatalogSnapshot,
  PluginActivationMode,
  PluginEvent,
  PluginInstallCommitRequest,
  PluginInstallPreview,
  PluginInstallPreviewRequest,
  PluginOpenSurfaceRequest,
  PluginPermission,
  PluginPermissionDecision,
  PluginRuntimeSummary,
  PluginUiEntrypoint,
  PluginUpgradeCommitRequest,
  PreparedOfficialPluginInstall,
} from "../plugins/types.js";
import type { DevModeFileRequest, DevModeFileResult, UnrealClassParentsResult } from "../shared/devModeFiles.js";
import type { DirectoryHistoryBridge } from "../shared/directoryHistory.js";
import type { WorkspaceSessionPageRequest, WorkspaceSessionPages } from "../shared/workspaceSessionPages.js";
import type { UnrealWorkspaceResult } from "../unreal/workspaceTypes.js";
import type { ToolOptimizationMonitorSnapshot as ToolDocOptimizationSnapshot } from "../toolDocOptimization/types.js";
import type { UnrealProjectFilesStaleResult } from "../unreal/projectFilesStale.js";
import type {
  UnrealBlueprintOpenResult,
  UnrealBlueprintOpenTarget,
  UnrealBlueprintReferencesResult,
  UnrealBlueprintSelectResult,
  UnrealBlueprintSelectTarget,
  UnrealBlueprintSymbol,
} from "../shared/unrealBlueprintReferences.js";
import type { CollaborativeRequest, CollaborativeResult } from "../shared/collaborative.js";
import {
  MESSAGE_DIALOG_REPLY_CHANNEL,
  MESSAGE_DIALOG_REQUEST_CHANNEL,
  type MessageDialogConfirmRequest,
} from "../shared/messageDialogChannel.js";
import {
  contextBridge,
  ipcRenderer,
  webFrame,
  webUtils,
  type IpcRendererEvent,
} from "electron";
import type {
  AgentStreamPayload,
  AttachmentDraft,
  AutoApprovalDecisionPayload,
  EnqueuePromptRequest,
  EnqueuePromptResponse,
  PromptQueueMutationResponse,
  QueuedPrompt,
  SessionSearchHit,
  SessionSummary,
  StartTurnRequest,
  StartTurnResponse,
  ToolApprovalDismissPayload,
  ToolApprovalExplanation,
  ToolApprovalExplanationRequest,
  ToolApprovalRequestPayload,
  ToolApprovalResponseRequest,
  UserAskDismissPayload,
  UserAskRequestPayload,
  UserAskResponseRequest,
} from "../agent/ipcTypes.js";
import type { LogEntry, ProcessMetrics } from "../logging/types.js";
import type { Session } from "../session/types.js";
import type {
  SessionMessageWindow,
  SessionTailResult,
} from "../session/messageWindow.js";
import type { FsmGraphView } from "../main/fsmGraphView.js";
import type { MemoryDumpResult } from "../main/memoryDump.js";
import type { AppNotifySnapshot } from "../main/appNotify.js";
import type { ComputerUseSound } from "../tools/computerUse/sound.js";
import type {
  DevModeDirEntry,
  DevModeFsEvent,
  DevModeIndexChunk,
  DevModeListResult,
  DevModeSearchOptions,
  DevModeSearchResult,
  EditorFileResult,
  ProjectFileContentResult,
} from "../main/devModeFs.js";
import {
  DEVMODE_TEXT_SEARCH_CANCEL_CHANNEL,
  DEVMODE_TEXT_SEARCH_CHANNEL,
  DEVMODE_TEXT_SEARCH_CHUNK_CHANNEL,
  type DevModeTextSearchChunk,
  type DevModeTextSearchOptions,
} from "../main/devModeTextSearchTypes.js";
import type {
  CppCompletionHit,
  CppCompletionRequest,
  CppSymbolHit,
  CppSymbolProgressEvent,
  CppSymbolRootMutationResult,
  CppSymbolRootsResult,
} from "../main/cppSymbols/types.js";
import {
  CPP_SYMBOL_ADD_ROOT_CHANNEL,
  CPP_SYMBOL_COMPLETE_CHANNEL,
  CPP_SYMBOL_LOOKUP_CHANNEL,
  CPP_SYMBOL_PROGRESS_CHANNEL,
  CPP_SYMBOL_REMOVE_ROOT_CHANNEL,
  CPP_SYMBOL_ROOTS_CHANNEL,
  CPP_SYMBOL_SEARCH_CHANNEL,
} from "../main/cppSymbols/types.js";
import type {
  ClangdCompletionResult,
  ClangdDefinitionResult,
  ClangdHoverResult,
  ClangdIndexProgressEvent,
  ClangdIndexingSpeed,
  ClangdIndexingSpeedResult,
  ClangdIncludeDirsResult,
  ClangdPositionRequest,
  ClangdPrepareRenameResult,
  ClangdReferencesResult,
  ClangdRenameResult,
  ClangdSignatureHelpResult,
  ClangdStatus,
  ClangdWorkspaceSymbolsResult,
} from "../main/clangd/types.js";
import {
  CLANGD_COMPLETION_CHANNEL,
  CLANGD_CANCEL_QUERY_CHANNEL,
  CLANGD_DEFINITION_CHANNEL,
  CLANGD_DOC_CHANGED_CHANNEL,
  CLANGD_DOC_CLOSED_CHANNEL,
  CLANGD_HOVER_CHANNEL,
  CLANGD_INDEX_COMPLETE_CHANNEL,
  CLANGD_PROGRESS_CHANNEL,
  CLANGD_REFERENCES_CHANNEL,
  CLANGD_INCLUDE_DIRS_CHANNEL,
  CLANGD_INCLUDE_LOG_CHANNEL,
  CLANGD_SIGNATURE_HELP_CHANNEL,
  CLANGD_STATUS_CHANNEL,
  CLANGD_WORKSPACE_SYMBOLS_CHANNEL,
  CLANGD_INSTALL_CHANNEL,
  CLANGD_ENSURE_CHANNEL,
  CLANGD_INDEXING_SPEED_CHANNEL,
  CLANGD_PREPARE_RENAME_CHANNEL,
  CLANGD_RENAME_CHANNEL,
} from "../main/clangd/types.js";
import {
  LUA_LS_COMPLETION_CHANNEL,
  LUA_LS_DEFINITION_CHANNEL,
  LUA_LS_DOC_CHANGED_CHANNEL,
  LUA_LS_DOC_CLOSED_CHANNEL,
  LUA_LS_HOVER_CHANNEL,
  LUA_LS_PREPARE_RENAME_CHANNEL,
  LUA_LS_RENAME_CHANNEL,
  LUA_LS_SCRIPT_ROOTS_CHANNEL,
  LUA_LS_SEMANTIC_TOKENS_CHANNEL,
  LUA_LS_SIGNATURE_HELP_CHANNEL,
  type LuaLsSemanticTokensRequest,
  type LuaLsSemanticTokensResult,
  type LuaLsCompletionResult,
  type LuaLsDefinitionResult,
  type LuaLsHoverResult,
  type LuaLsPositionRequest,
  type LuaLsPrepareRenameResult,
  type LuaLsRenameResult,
  type LuaLsSignatureHelpResult,
} from "../main/luaLs/types.js";
import {
  LANGUAGE_SERVER_PROGRESS_CHANNEL,
  type LanguageServerProgressEvent,
} from "../main/lsp/progressTypes.js";
import {
  TS_LS_COMPLETION_CHANNEL,
  TS_LS_DEFINITION_CHANNEL,
  TS_LS_DOC_CHANGED_CHANNEL,
  TS_LS_DOC_CLOSED_CHANNEL,
  TS_LS_HOVER_CHANNEL,
  TS_LS_REFERENCES_CHANNEL,
  TS_LS_RESOLVE_COMPLETION_CHANNEL,
  TS_LS_SIGNATURE_HELP_CHANNEL,
  type TsLsCompletionResult,
  type TsLsHoverResult,
  type TsLsLocationsResult,
  type TsLsPositionRequest,
  type TsLsResolveRequest,
  type TsLsResolveResult,
  type TsLsSignatureHelpResult,
} from "../main/tsLs/types.js";
import type {
  VcsAction,
  VcsFileBaseResult,
  VcsFileDiff,
  VcsStatusResult,
} from "../main/vcsStatus.js";
import type { VcsBlameResult } from "../main/vcsBlame.js";
import type {
  VcsAuthRequestPayload,
  VcsAuthResponse,
} from "../vcs/vcsAuth.js";
import type {
  FsmActionCatalogEntry,
  FsmBuiltinTemplate,
  FsmGraphLibraryEntry,
  FsmGraphLibraryRecord,
} from "../agent/fsm/graphLibrary/types.js";
import type { FSMGraphConfig } from "../agent/fsm/types.js";
import type { SubagentDetailSnapshot } from "../agent/subagents/types.js";
import type { SubagentStatusSnapshot } from "../agent/subagents/types.js";
import type { SubagentRunSummary } from "../agent/subagents/types.js";
import type { SubagentTranscript } from "../agent/subagents/types.js";
import type { LlmProvider, PromptDefaults, ResolvedWorkspaceSettings, EnvironmentContextFlags, ObjectStorageConfig, ImageGenProvider, JevProvider } from "../settings/types.js";
import type { ReasoningEffort } from "../llm/reasoningEffort.js";
import type { Workspace } from "../workspace/types.js";
import type {
  WorkspaceTemplateId,
  WorkspaceTemplateInfo,
} from "../workspace/templates.js";
import type {
  TemplateInitInspection,
  TemplateInitOutcome,
  WorkspaceInitProgress,
} from "../main/workspaceInit.js";
import type { ToolCatalogEntry, ToolCategory } from "../tools/catalog.js";
import type { ToolPermissionUpdate } from "../tools/catalogService.js";
import type { PermissionLevel } from "../tools/types.js";
import type { ShellSafetyOptions as ShellSafety } from "../toolsConfig/types.js";
import type {
  McpServerRuntime,
  McpServerUpsertInput,
} from "../mcp/types.js";
import type {
  SkillInstallConflict,
  SkillInstallResult,
  SkillRecord,
  SkillRevisionContent,
  SkillRevisionEntry,
  SkillUpsertInput,
} from "../skills/types.js";
import type { SkillProposalView } from "../skills/proposals.js";
import type { SkillUsageStatsRow } from "../session/db/skillUsageRepository.js";
import type { SkillCurationProgress, SkillCurationStatus } from "../main/skillCuration.js";
import type {
  SkillRoutinesOverview,
  SkillRoutineTestReport,
  RoutineCompileOutcome as SkillRoutineCompileOutcome,
} from "../skillRoutines/index.js";
import type {
  HooksFileConfig,
  HooksSnapshot,
  HookTestRequest,
  HookTestResult,
} from "../hooks/types.js";
import type { UserMemorySnapshot } from "../memory/types.js";
import type { AgentRule, AgentRulesSnapshot } from "../rules/types.js";
import type { KnowledgeImportRequest, KnowledgeImportResult, KnowledgeListSnapshot } from "../knowledge/types.js";
import type { KnowledgeDocView } from "../knowledge/views.js";
import type { ProjectMemorySnapshot } from "../projectMemory/types.js";
import type { CleanupResult, StorageUsage } from "../main/storageCleanup.js";
import type {
  DevTaskConfigQueryResult,
  DevTaskOutputEvent,
  DevTaskProgressEvent,
  DevTaskRunSnapshot,
  DevTaskStateResult,
  RunDevTaskResult,
} from "../main/devTasks.js";
import type {
  DebugCommand,
  DebugEvaluateResult,
  DebugOutputEvent,
  DebugSnapshot,
  DebugStartRequest,
  DebugStartResult,
  DebugVariablesResult,
} from "../debug/debugSessionManager.js";
import type {
  SpeechHelperEvent,
  SpeechStopResult,
} from "../main/speechTranscription.js";
import type {
  CommitResult,
  PathDiffStats,
  PrepareCommitResult,
  WorkingTreeChangesResult,
  WorkingTreePathDiff,
  WorkingTreeStats,
} from "../git/types.js";
import type {
  ToolInvocationDailyRow,
  ToolInvocationRecord,
  ToolInvocationSummaryRow,
} from "../session/db/toolInvocationRepository.js";
import type { LlmTimelineSnapshot } from "../llm/llmTimeline/recorder.js";
import type {
  LlmSessionUsage,
  LlmUsageSnapshot,
} from "../llm/llmUsage/ledger.js";
import type { LoopRunRecord } from "../loops/db.js";
import type { LoopView, LoopsDaemonView } from "../main/loops/service.js";
import type { Cadence } from "../loops/schedule.js";


export type ToolCatalogGroup = {
  category: ToolCategory;
  tools: ToolCatalogEntry[];
};

export type SettingsSnapshot = {
  settings: ResolvedWorkspaceSettings;
  promptDefaults: PromptDefaults;
  apiKeyConfiguredByProviderId: Record<string, boolean>;
  appVersion: string;
};

export type LlmHealthResult = {
  ok: boolean;
  providerId: string;
  reason?: string;
};

export type LlmProbeModelsResult =
  | { ok: true; models: string[]; decisionModels: string[] }
  | { ok: false; reason: string };

export type ProviderBalanceResult = {
  providerId: string;
  text: string | null;
};


export type UsageProviderKey =
  | "kimi-code"
  | "glm-code"
  | "kimi"
  | "deepseek"
  | "openrouter"
  | "qwen-code";

export type UsageBar = {
  label: string;
  percent: number;
  detail?: string;
};

export type ProviderUsageSnapshot = {
  key: UsageProviderKey;
  title: string;
  badge?: string;
  bars: UsageBar[];
  lines: string[];
  error?: string;
  fetchedAt: number;
};

export type ProviderUsageResult = {
  snapshots: ProviderUsageSnapshot[];
  activeKey: UsageProviderKey | null;
};

export type UsagePopupAction =
  | { type: "close" }
  | { type: "resize"; height: number }
  | { type: "drag-start" }
  | { type: "drag-move" }
  | { type: "drag-end" }
  | { type: "toggle-pin" }
  | { type: "reveal-ready"; seq: number }
  | { type: "new-task" }
  | { type: "settings" };

export type WorkspaceChangedPayload =
  | { type: "created"; workspace: Workspace }
  | { type: "updated"; workspace: Workspace }
  | { type: "deleted"; workspaceId: string }
  | { type: "active"; workspaceId: string | null };

export type LoopInputPayload = {
  name: string;
  prompt: string;
  workspaceId: string;
  runMode: "agent" | "plan" | "ask";
  providerId: string;
  reasoningEffort: ReasoningEffort;
  fullPermissions: boolean;
  cadence: Cadence;
  enabled: boolean;
};

export type RemoteMemorySyncConfig = {
  enabled: boolean;
  sessionArchive: boolean;
  projectDocs: boolean;
};
export type RemoteRelayConfig = {
  enabled: boolean;
  serverUrl: string;
  deviceId: string;
  deviceName: string;
  mode: "readonly" | "full";
  pushActivity: "all" | "active" | "off";
  memorySync?: RemoteMemorySyncConfig;
};

export type MemorySyncStatusSnapshot = {
  lastRunAt: number | null;
  lastResult: "ok" | "error" | "off" | null;
  lastError: string | null;
  pushed: number;
  inserted: number;
  updated: number;
  cursor: number;
  pendingPush: number;
};

export type UpdateMaintenanceState = {
  phase: "idle" | "queued" | "running" | "done" | "failed";
  id?: string;
  version?: string;
  error?: string;
  step?: "download" | "verify" | "extract" | "smoke" | "install" | "switch" | "units" | "restart";
  progress?: { receivedBytes: number; totalBytes?: number; bytesPerSec?: number; pct?: number };
  ts: number;
};

export type MemorySyncOutcomeSnapshot = {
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

export type SvnUpdateEventPayload = {
  runId: string;
  event: import("../svn/updateStream.js").SvnUpdateEvent;
};

export type JellyBotBridge = {
  appName: string;
  platform: NodeJS.Platform;
  arch: string;
  getWorkspaceSettings: () => Promise<ResolvedWorkspaceSettings>;
  listComputerLogins: () => Promise<import("../shared/computerLogins.js").ComputerLoginList>;
  removeComputerLogin: (origin: string, account: string) => Promise<import("../shared/computerLogins.js").ComputerLoginRemoveResult>;
  clearComputerLogins: () => Promise<import("../shared/computerLogins.js").ComputerLoginClearResult>;
  onComputerLoginsChanged: (handler: () => void) => () => void;
  getComputerUseAccelerationStatus: () => Promise<import("../shared/computerUseAcceleration.js").ComputerUseAccelerationStatus>;
  clearComputerUseShortcuts: () => Promise<import("../shared/computerUseAcceleration.js").ClearComputerUseShortcutsResult>;
  deleteComputerUseShortcut: (id: string) => Promise<import("../shared/computerUseAcceleration.js").DeleteComputerUseShortcutResult>;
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
      fullPermissionsDefault?: boolean;
      autoSkillSummarizeDefault?: boolean;
      autoApproveSkillUpdates?: boolean;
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
      devMode?: Partial<import("../settings/devModePreferences.js").DevModePreferences>;
      themeId?: "dark" | "light";
      uiLanguage?: "en" | "zh";
      accentColor?: string | null;
      uiFontScale?: number;
      chatFontScale?: number;
      sidebarNav?: import("../settings/sidebarNav.js").SidebarNavConfig;
    },
  ) => Promise<ResolvedWorkspaceSettings>;
  getRemoteConfig: () => Promise<{ config: RemoteRelayConfig; hasKey: boolean }>;
  setRemoteConfig: (patch: Partial<RemoteRelayConfig>) => Promise<{ config: RemoteRelayConfig }>;
  regenerateRemoteDeviceId: () => Promise<{ config: RemoteRelayConfig }>;
  saveRemoteKey: (key: string) => Promise<{ ok: boolean; error?: string }>;
  getRemoteStatus: () => Promise<{ status: string }>;
  syncMemoryNow: () => Promise<{ outcome: MemorySyncOutcomeSnapshot; status: MemorySyncStatusSnapshot }>;
  fullResyncMemory: () => Promise<{ outcome: MemorySyncOutcomeSnapshot; status: MemorySyncStatusSnapshot }>;
  getMemorySyncStatus: () => Promise<{ status: MemorySyncStatusSnapshot }>;
  onRemoteStatus: (
    listener: (payload: { status: string; detail?: string }) => void,
  ) => () => void;
  onRemoteActivity: (listener: () => void) => () => void;
  getUpdateState: () => Promise<{
    currentVersion: string;
    platform: string;
    serverUrl?: string;
    defaultServerUrl?: string;
    maintenance: UpdateMaintenanceState | null;
    check: {
      at: number;
      entry: { version: string; url: string; sha256?: string } | null;
      upToDate: boolean;
    } | null;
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
  setActiveProvider: (
    providerId: string,
  ) => Promise<ResolvedWorkspaceSettings>;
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
  }) => Promise<
    { ok: true; message: string } | { ok: false; message: string }
  >;
  testJevModel: () => Promise<{ ok: boolean; message: string }>;
  checkLlmHealth: (req?: {
    providerId?: string;
  }) => Promise<LlmHealthResult>;
  probeLlmModels: (req: {
    baseUrl: string;
    apiKey?: string;
    providerId?: string;
    apiProtocol?: "auto" | "chat_completions" | "responses" | "gemini" | "anthropic";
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
  optimizeUserPrompt: (req?: {
    text?: string;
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
  cliAgents: {
    list: (req?: { forceProbe?: boolean }) => Promise<unknown>;
    probe: (agentId: "antigravity" | "cursor" | "codex") => Promise<unknown>;
    updateConfig: (patch: Record<string, unknown>) => Promise<unknown>;
    listRemoteSessions: (req: {
      agentId: "antigravity" | "cursor" | "codex";
      cwd?: string;
      cursor?: string;
    }) => Promise<unknown>;
    importSession: (req: {
      agentId: "antigravity" | "cursor" | "codex";
      remoteSessionId: string;
      cwd: string;
      title?: string;
      workspaceId?: string;
      updatedAt?: number;
    }) => Promise<Session | null>;
    forkSession: (sessionId: string) => Promise<Session | null>;
    onChanged: (listener: () => void) => () => void;
  };
  listWorkspaceSessionPages: (request: WorkspaceSessionPageRequest, cocoSessionIds?: readonly string[]) => Promise<WorkspaceSessionPages<SessionSummary>>;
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
  listComposerGraphs: () => Promise<FsmGraphLibraryEntry[]>;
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
  analyzeFsmGraph: (config: FsmGraphLibraryRecord["config"]) => Promise<import("../agent/fsm/authoring/diagnostics.js").GraphValidation>;
  commitFsmGraphDraft: (record: FsmGraphLibraryRecord) => Promise<FsmGraphLibraryRecord>;
  validateFsmGraph: (config: FSMGraphConfig) => Promise<{ ok: true }>;
  fsmActionCatalog: () => Promise<FsmActionCatalogEntry[]>;
  aiEditFsmGraph: (
    req: import("../agent/fsm/authoring/editorAiTypes.js").FsmEditorAiEditRequest,
  ) => Promise<import("../agent/fsm/authoring/editorAiTypes.js").FsmEditorAiEditResult>;
  getFsmGraphAiTranscript: (
    editorSessionId: string,
  ) => Promise<import("../agent/fsm/authoring/editorAiTypes.js").FsmEditorAiTranscript>;
  onFsmGraphAiStream: (
    handler: (
      payload: import("../agent/fsm/authoring/editorAiTypes.js").FsmEditorAiStreamPayload,
    ) => void,
  ) => () => void;
  respondFsmGraphAiUserAsk: (
    req: import("../agent/ipcTypes.js").UserAskResponseRequest,
  ) => Promise<boolean>;
  cancelFsmGraphAiEdit: (editorSessionId: string) => Promise<void>;
  disposeFsmGraphAiEdit: (editorSessionId: string) => Promise<void>;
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
  explainToolApproval: (req: ToolApprovalExplanationRequest) => Promise<ToolApprovalExplanation | null>;
  respondUserAsk: (req: UserAskResponseRequest) => Promise<boolean>;
  respondHandoffPassword: (requestId: string, submission: import("../shared/askUser.js").HandoffPasswordSubmission) => Promise<import("../shared/askUser.js").HandoffPasswordStatus>;
  respondVcsAuth: (req: VcsAuthResponse) => Promise<boolean>;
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
  }) => Promise<TemplateInitInspection>;
  createWorkspaceFromTemplate: (req: {
    templateId: WorkspaceTemplateId;
    name: string;
    path: string;
  }) => Promise<TemplateInitOutcome>;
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
  captureDemoPreviewRect: (rect: {
    x: number;
    y: number;
    width: number;
    height: number;
  }) => Promise<{ pngBase64: string; width: number; height: number } | null>;
  attachmentPathForFile: (file: File) => string;
  listTools: () => Promise<ToolCatalogGroup[]>;
  getShellSafety: () => Promise<ShellSafety>;
  setShellSafety: (req?: {
    enabled?: boolean;
    fatalPolicy?: "ask" | "block";
  }) => Promise<ShellSafety>;
  setToolPermissionLevel: (req: {
    name: string;
    level: PermissionLevel;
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
  listPlugins: () => Promise<PluginRuntimeSummary[]>;
  reloadPlugins: () => Promise<PluginRuntimeSummary[]>;
  listOfficialPluginCatalog: (opts?: {
    force?: boolean;
  }) => Promise<OfficialPluginCatalogSnapshot>;
  prepareOfficialPluginInstall: (req: {
    slug: string;
    upgradeDir?: string;
  }) => Promise<PreparedOfficialPluginInstall>;
  discardPreparedOfficialPluginInstall: (stagePath: string) => Promise<boolean>;
  pickPluginSource: (source: "local" | "linked" | "archive") => Promise<string | null>;
  previewPluginInstall: (req: PluginInstallPreviewRequest) => Promise<PluginInstallPreview>;
  commitPluginInstall: (req: PluginInstallCommitRequest) => Promise<PluginRuntimeSummary>;
  commitPluginUpgrade: (req: PluginUpgradeCommitRequest) => Promise<PluginRuntimeSummary>;
  uninstallPlugin: (req: { dir: string; purgeData?: boolean }) => Promise<boolean>;
  setPluginEnabled: (req: { dir: string; enabled: boolean }) => Promise<PluginRuntimeSummary>;
  startPlugin: (dir: string) => Promise<PluginRuntimeSummary>;
  stopPlugin: (dir: string) => Promise<PluginRuntimeSummary>;
  restartPlugin: (dir: string) => Promise<PluginRuntimeSummary>;
  setPluginPermission: (req: {
    dir: string;
    permission: PluginPermission;
    decision: PluginPermissionDecision;
  }) => Promise<PluginRuntimeSummary>;
  setPluginActivation: (req: {
    dir: string;
    activation: PluginActivationMode;
  }) => Promise<PluginRuntimeSummary>;
  setPluginLlmProvider: (req: {
    dir: string;
    providerId: string | null;
  }) => Promise<PluginRuntimeSummary>;
  setPluginHookAllowFailClosed: (req: {
    dir: string;
    allowFailClosed: boolean;
  }) => Promise<PluginRuntimeSummary>;
  approvePluginUpdate: (dir: string) => Promise<PluginRuntimeSummary>;
  setPluginSecret: (req: {
    dir: string;
    name: string;
    value: string;
  }) => Promise<PluginRuntimeSummary>;
  updatePluginScope: (req: {
    dir: string;
    workspaceIds: string[];
  }) => Promise<PluginRuntimeSummary>;
  resetPluginHookCircuit: (req: {
    dir: string;
    hookId?: string;
  }) => Promise<PluginRuntimeSummary>;
  openPluginSurface: (req: PluginOpenSurfaceRequest) => Promise<boolean>;
  readPluginAppResource: (req: {
    pluginDir: string;
    serverId: string;
    resourceUri: string;
  }) => Promise<McpAppResourcePayload>;
  callPluginAppTool: (req: {
    pluginDir: string;
    serverId: string;
    toolName: string;
    arguments: Record<string, unknown>;
  }) => Promise<unknown>;
  dispatchPluginEvent: (event: PluginEvent) => Promise<boolean>;
  notifyPluginWorkspaceActivated: (workspaceId: string | null) => Promise<boolean>;
  notifyPluginSessionActivated: (sessionId: string | null) => Promise<boolean>;
  setPluginDockBadge: (req: {
    pluginDir: string;
    count: number;
    entrypointId?: string;
  }) => Promise<import("../plugins/types.js").PluginSetDockBadgeResult>;
  setPluginEmbeddedBrowserViewport: (
    req: import("../plugins/types.js").PluginEmbeddedBrowserViewportRequest,
  ) => Promise<import("../plugins/types.js").PluginEmbeddedBrowserViewportResult>;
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
  listKnowledge: () => Promise<KnowledgeListSnapshot>;
  importKnowledge: (req: KnowledgeImportRequest) => Promise<KnowledgeImportResult>;
  readKnowledge: (req: { id: string }) => Promise<KnowledgeDocView | null>;
  revertKnowledge: (req: { id: string }) => Promise<KnowledgeListSnapshot>;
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
  listTurnCheckpoints: (
    sessionId: string,
  ) => Promise<import("../shared/turnCheckpoints.js").TurnCheckpointSummary[]>;
  getTurnCheckpoint: (
    sessionId: string,
    turnAnchorMessageId: string,
  ) => Promise<import("../shared/turnCheckpoints.js").TurnCheckpointSummary | null>;
  getTurnCheckpointDiff: (
    sessionId: string,
    turnAnchorMessageId: string,
    pathKey: string,
  ) => Promise<import("../shared/turnCheckpoints.js").TurnCheckpointDiffResult>;
  applyTurnCheckpoint: (
    request: import("../shared/turnCheckpoints.js").TurnCheckpointApplyRequest,
  ) => Promise<import("../shared/turnCheckpoints.js").TurnCheckpointApplyResult>;
  closeWorkspaceChangesWindow: () => Promise<{ ok: true }>;
  directoryHistory: DirectoryHistoryBridge;
  openFileReader: (path: string) => Promise<{ ok: true }>;
  onFileReaderDocument: (
    handler: (payload: { path: string }) => void,
  ) => () => void;
  onWorkspaceChangesPath: (
    handler: (
      payload: import("../shared/turnCheckpoints.js").WorkspaceChangesTarget,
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
  cocoHistory: (scheduleId: string, cursor?: { at: number; id: string }) => Promise<import("../coco/types.js").CocoHistoryPage>;
  cocoSnapshot: () => Promise<import("../coco/types.js").CocoSnapshot>;
  cocoReadProfile: () => Promise<import("../coco/profile.js").CocoProfile>;
  cocoSaveProfile: (input: import("../coco/profile.js").CocoProfileSaveInput) => Promise<import("../coco/types.js").CocoSnapshot>;
  cocoWorkResults: (workId: string) => Promise<import("../coco/types.js").CocoWorkResult[]>;
  cocoReadTeammateMemory: (memberId: string) => Promise<string>;
  cocoReadTeammateAgentPrompt: (memberId?: string) => Promise<import("../coco/types.js").CocoTeammateAgentPromptReadResult>;
  cocoActivity: () => Promise<import("../coco/activity.js").CocoActivity>;
  onCocoActivity: (handler: (activity: import("../coco/activity.js").CocoActivity) => void) => () => void;
  onCocoChanged: (handler: () => void) => () => void;
  onCocoPluginConfirmRequest: (
    handler: (payload: {
      requestId: string;
      pluginDir: string;
      pluginDisplayName: string;
      summary: string;
      detail: string;
      eventCount: number;
    }) => void,
  ) => () => void;
  cocoRespondPluginConfirm: (req: {
    requestId: string;
    approved: boolean;
  }) => Promise<boolean>;
  cocoCommand: (command: import("../coco/types.js").CocoCommand) => Promise<import("../coco/types.js").CocoSnapshot>;
  cocoHandoverSession: (sessionId: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  cocoTakeBackSession: (sessionId: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  networkSnapshot: () => Promise<import("../network/types.js").NetworkSnapshot>;
  networkSetEnabled: (enabled: boolean) => Promise<import("../network/types.js").NetworkSnapshot>;
  networkSetBlocked: (request: { shortId: string; blocked: boolean }) => Promise<import("../network/types.js").NetworkSnapshot>;
  onNetworkChanged: (handler: () => void) => () => void;
  loopsList: () => Promise<LoopView[]>;
  loopsListRuns: (
    loopId: string,
    limit?: number,
  ) => Promise<LoopRunRecord[]>;
  loopsCreate: (loop: LoopInputPayload) => Promise<LoopView>;
  loopsUpdate: (
    loopId: string,
    loop: LoopInputPayload,
  ) => Promise<LoopView>;
  loopsDelete: (loopId: string) => Promise<boolean>;
  loopsSetEnabled: (
    loopId: string,
    enabled: boolean,
  ) => Promise<LoopView>;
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
  filterExistingDirectories: (paths: string[]) => Promise<string[]>;
  listDevModeDir: (path: string) => Promise<DevModeListResult>;
  collaborativeBranch: (request: CollaborativeRequest) => Promise<CollaborativeResult>;
  onCollaborativeChanged: (listener: (payload: { workspacePath: string }) => void) => () => void;
  runDevModeExecutable: (
    path: string,
  ) => Promise<{ ok: true } | { ok: false; message: string }>;
  readDevModeProjectFile: (
    path: string,
  ) => Promise<ProjectFileContentResult>;
  getDevModeEngineRoot: (rootPath: string) => Promise<string | null>;
  resolveDevModeSourcePath: (
    rootPath: string,
    sourcePath: string,
  ) => Promise<string | null>;
  searchDevModeFiles: (
    rootPath: string,
    query: string,
    options?: DevModeSearchOptions,
  ) => Promise<DevModeSearchResult>;
  startDevModeFileIndex: (
    rootPath: string,
    requestId: number,
    options?: DevModeSearchOptions,
  ) => Promise<{ ok: boolean; message?: string }>;
  cancelDevModeFileIndex: () => Promise<void>;
  onDevModeIndexChunk: (
    listener: (payload: DevModeIndexChunk) => void,
  ) => () => void;
  startDevModeTextSearch: (
    rootPath: string,
    requestId: number,
    query: string,
    options?: DevModeTextSearchOptions,
  ) => Promise<{ ok: boolean; message?: string }>;
  cancelDevModeTextSearch: () => Promise<void>;
  onDevModeTextSearchChunk: (
    listener: (payload: DevModeTextSearchChunk) => void,
  ) => () => void;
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
    action: VcsAction,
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
  getUnrealWorkspace: (workspacePath: string, refresh?: boolean) => Promise<UnrealWorkspaceResult>;
  checkUnrealProjectFilesStale: (workspacePath: string) => Promise<UnrealProjectFilesStaleResult>;
  selectUnrealBuild: (workspacePath: string, id: string) => Promise<UnrealWorkspaceResult>;
  runUnreal: (workspacePath: string, id: string) => Promise<RunDevTaskResult>;
  buildUnreal: (workspacePath: string, id: string, operation?: "build" | "rebuild" | "clean" | "liveCoding") => Promise<RunDevTaskResult>;
  unrealEditorRunning: (workspacePath: string, id: string) => Promise<{ ok: true; running: boolean } | { ok: false; message: string }>;
  getUnrealEditorMcpConnected: (workspaceId: string) => Promise<boolean>;
  onUnrealEditorMcpChanged: (handler: () => void) => () => void;
  unrealBlueprintReferences: (workspacePath: string, symbol: UnrealBlueprintSymbol) => Promise<UnrealBlueprintReferencesResult>;
  openUnrealBlueprintReference: (workspacePath: string, target: UnrealBlueprintOpenTarget) => Promise<UnrealBlueprintOpenResult>;
  selectUnrealBlueprintAsset: (workspacePath: string, target: UnrealBlueprintSelectTarget) => Promise<UnrealBlueprintSelectResult>;
  runDevTask: (
    workspacePath: string,
    task: string,
  ) => Promise<RunDevTaskResult>;
  stopDevTask: (runId: string) => Promise<{ ok: boolean }>;
  getDevTaskState: (workspacePath: string) => Promise<DevTaskStateResult>;
  startDebug: (request: DebugStartRequest) => Promise<DebugStartResult>;
  setDebugBreakpoints: (
    path: string,
    breakpoints: Array<{ line: number; condition?: string }>,
  ) => Promise<{ ok: boolean; message?: string }>;
  runDebugCommand: (
    command: DebugCommand,
  ) => Promise<{ ok: boolean; message?: string }>;
  selectDebugThread: (
    threadId: number,
  ) => Promise<{ ok: boolean; message?: string }>;
  selectDebugTarget: (
    targetId: string,
  ) => Promise<{ ok: boolean; message?: string }>;
  selectDebugFrame: (
    frameId: number,
  ) => Promise<{
    ok: boolean;
    message?: string;
    frame?: DebugSnapshot["stack"][number];
  }>;
  evaluateDebugExpression: (
    expression: string,
    frameId: number,
  ) => Promise<DebugEvaluateResult>;
  getDebugVariables: (
    variablesReference: number,
  ) => Promise<DebugVariablesResult>;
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
  onDebugOutput: (listener: (payload: DebugOutputEvent) => void) => () => void;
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
  watchDevModePath: (
    rootPath: string,
  ) => Promise<{ ok: true } | { ok: false; message: string }>;
  unwatchDevModePath: (rootPath: string) => Promise<{ ok: true }>;
  lookupCppSymbols: (
    rootPath: string,
    word: string,
  ) => Promise<CppSymbolHit[]>;
  searchSymbols: (
    rootPath: string,
    query: string,
    limit: number,
  ) => Promise<CppSymbolHit[]>;
  completeCppSymbols: (
    rootPath: string,
    request: CppCompletionRequest,
  ) => Promise<CppCompletionHit[]>;
  clangdStatus: (rootPath: string) => Promise<ClangdStatus>;
  clangdWarmup: (rootPath: string) => Promise<ClangdStatus>;
  clangdSetIndexingSpeed: (rootPath: string, speed: ClangdIndexingSpeed) => Promise<ClangdIndexingSpeedResult>;
  clangdInstallLatest: () => Promise<{ ok: true; path: string } | { ok: false; message: string }>;
  clangdReferences: (
    rootPath: string,
    request: ClangdPositionRequest,
  ) => Promise<ClangdReferencesResult>;
  clangdPrepareRename: (
    rootPath: string,
    request: ClangdPositionRequest,
  ) => Promise<ClangdPrepareRenameResult>;
  clangdRename: (
    rootPath: string,
    request: ClangdPositionRequest,
    newName: string,
  ) => Promise<ClangdRenameResult>;
  clangdDefinition: (
    rootPath: string,
    request: ClangdPositionRequest,
    queryId?: string,
  ) => Promise<ClangdDefinitionResult>;
  clangdCancelQuery: (queryId: string) => Promise<boolean>;
  clangdWorkspaceSymbols: (
    rootPath: string,
    query: string,
  ) => Promise<ClangdWorkspaceSymbolsResult>;
  clangdHover: (
    rootPath: string,
    request: ClangdPositionRequest,
  ) => Promise<ClangdHoverResult>;
  clangdCompletion: (
    rootPath: string,
    request: ClangdPositionRequest,
    queryId?: string,
  ) => Promise<ClangdCompletionResult>;
  clangdIndexComplete: (
    rootPath: string,
    request: CppCompletionRequest,
  ) => Promise<CppCompletionHit[]>;
  clangdSignatureHelp: (
    rootPath: string,
    request: ClangdPositionRequest,
  ) => Promise<ClangdSignatureHelpResult>;
  clangdIncludeDirs: (
    rootPath: string,
    filePath: string,
  ) => Promise<ClangdIncludeDirsResult>;
  clangdLogInclude: (entry: Record<string, unknown>) => Promise<{ ok: true }>;
  clangdDocChanged: (
    rootPath: string,
    path: string,
    text: string,
  ) => Promise<{ ok: true }>;
  clangdDocClosed: (rootPath: string, path: string) => Promise<{ ok: true }>;
  luaLsCompletion: (rootPath: string, request: LuaLsPositionRequest) => Promise<LuaLsCompletionResult>;
  luaLsHover: (rootPath: string, request: LuaLsPositionRequest) => Promise<LuaLsHoverResult>;
  luaLsSignatureHelp: (rootPath: string, request: LuaLsPositionRequest) => Promise<LuaLsSignatureHelpResult>;
  luaLsDefinition: (rootPath: string, request: LuaLsPositionRequest) => Promise<LuaLsDefinitionResult>;
  luaLsPrepareRename: (rootPath: string, request: LuaLsPositionRequest) => Promise<LuaLsPrepareRenameResult>;
  luaLsRename: (rootPath: string, request: LuaLsPositionRequest, newName: string) => Promise<LuaLsRenameResult>;
  luaLsDocChanged: (rootPath: string, path: string, text: string) => Promise<{ ok: true }>;
  luaLsDocClosed: (rootPath: string, path: string) => Promise<{ ok: true }>;
  findLuaScriptRoots: (rootPath: string) => Promise<string[]>;
  luaLsSemanticTokens: (rootPath: string, request: LuaLsSemanticTokensRequest) => Promise<LuaLsSemanticTokensResult>;
  onLanguageServerProgress: (listener: (payload: LanguageServerProgressEvent) => void) => () => void;
  tsLsCompletion: (rootPath: string, request: TsLsPositionRequest) => Promise<TsLsCompletionResult>;
  tsLsResolveCompletion: (rootPath: string, request: TsLsResolveRequest) => Promise<TsLsResolveResult>;
  tsLsHover: (rootPath: string, request: TsLsPositionRequest) => Promise<TsLsHoverResult>;
  tsLsSignatureHelp: (rootPath: string, request: TsLsPositionRequest) => Promise<TsLsSignatureHelpResult>;
  tsLsDefinition: (rootPath: string, request: TsLsPositionRequest) => Promise<TsLsLocationsResult>;
  tsLsReferences: (rootPath: string, request: TsLsPositionRequest) => Promise<TsLsLocationsResult>;
  tsLsDocChanged: (rootPath: string, path: string, text: string) => Promise<{ ok: true }>;
  tsLsDocClosed: (rootPath: string, path: string) => Promise<{ ok: true }>;
  getCppSymbolExtraRoots: (rootPath: string) => Promise<CppSymbolRootsResult>;
  addCppSymbolExtraRoot: (
    rootPath: string,
    dirPath: string,
  ) => Promise<CppSymbolRootMutationResult>;
  removeCppSymbolExtraRoot: (
    rootPath: string,
    dirPath: string,
  ) => Promise<CppSymbolRootMutationResult>;
  onCppSymbolProgress: (
    listener: (payload: CppSymbolProgressEvent) => void,
  ) => () => void;
  onClangdProgress: (
    listener: (payload: ClangdIndexProgressEvent) => void,
  ) => () => void;
  listDevModeFileExtensions: (workspace: string, directory: string) => Promise<string[]>;
  mutateDevModeFile: (workspace: string, request: DevModeFileRequest) => Promise<DevModeFileResult>;
  listUnrealClassParents: (workspace: string, directory: string) => Promise<UnrealClassParentsResult>;
  regenerateDevModeProjectFiles: (workspace: string, directory: string) => Promise<string | null>;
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
  getToolDocOptimizationSnapshot: () => Promise<ToolDocOptimizationSnapshot>;
  runToolDocOptimizationNow: () => Promise<ToolDocOptimizationSnapshot | null>;
  revertToolDocOptimization: (toolName: string) => Promise<{
    reverted: boolean;
    snapshot?: ToolDocOptimizationSnapshot;
  }>;
  llmTimelineList: (sessionId: string) => Promise<LlmTimelineSnapshot>;
  onLlmTimelineUpdated: (
    handler: (payload: { sessionId: string }) => void,
  ) => () => void;
  llmUsageSession: (sessionId: string) => Promise<LlmSessionUsage | null>;
  llmUsageSnapshot: () => Promise<LlmUsageSnapshot>;
  llmUsageClear: (sessionId?: string) => Promise<LlmUsageSnapshot>;
  onLlmUsageUpdated: (handler: (payload: LlmUsageSnapshot) => void) => () => void;
  onNotificationCenterEvent: (
    handler: (payload: { eventName: string; params: unknown }) => void,
  ) => () => void;
  onPluginOpenSurface: (
    handler: (payload: {
      dir: string;
      surfaceType: "aux_pane" | "global";
      entrypoint: PluginUiEntrypoint;
      pluginDisplayName: string;
      toolArgs?: Record<string, unknown>;
    }) => void,
  ) => () => void;
  onPluginCloseSurfaces: (
    handler: (payload: { dir: string }) => void,
  ) => () => void;
  getFullRequestLog: () => Promise<boolean>;
  setFullRequestLog: (enabled: boolean) => Promise<boolean>;
  openLogsFolder: () => Promise<{
    ok: boolean;
    path?: string;
    error?: string;
  }>;
  saveLogsToFile: (
    content: string,
  ) => Promise<{
    ok: boolean;
    canceled?: boolean;
    path?: string;
    error?: string;
  }>;
  dumpMemory: () => Promise<MemoryDumpResult>;
  getStorageUsage: () => Promise<StorageUsage>;
  cleanupStorage: () => Promise<CleanupResult>;
  terminalRun: (req: {
    command: string;
    cwd: string;
  }) => Promise<{ runId: string }>;
  terminalCancel: (runId: string) => Promise<{ ok: boolean }>;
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
  windowControls: {
    minimize: () => Promise<{ ok: boolean }>;
    toggleMaximize: () => Promise<{ ok: boolean; maximized: boolean }>;
    maximize: () => Promise<{ ok: boolean; maximized: boolean }>;
    close: () => Promise<{ ok: boolean }>;
  };
  reassertWindowFocus: () => Promise<{ ok: boolean; refocused: boolean }>;
  onMessageDialogRequest: (
    handler: (request: MessageDialogConfirmRequest) => Promise<boolean>,
  ) => () => void;
  logEditorContextMenu: (fields: Record<string, string | number | boolean | null>) => void;
  onWindowMaximizeChanged: (
    handler: (payload: { maximized: boolean }) => void,
  ) => () => void;
  onWindowCloseRequest: (handler: () => void) => () => void;
  speechStart: () => Promise<void>;
  speechStop: () => Promise<SpeechStopResult>;
  onSpeechEvent: (
    handler: (event: SpeechHelperEvent) => void,
  ) => () => void;
  onDiagnosticLog: (handler: (entry: LogEntry) => void) => () => void;
  onAgentStream: (
    handler: (payload: AgentStreamPayload) => void,
  ) => () => void;
  onSessionUpdated: (handler: (summary: SessionSummary) => void) => () => void;
  onTurnCheckpointChanged: (
    handler: (
      payload: import("../shared/turnCheckpoints.js").TurnCheckpointChangedEvent,
    ) => void,
  ) => () => void;
  onSessionDeleted: (handler: (payload: { id: string }) => void) => () => void;
  onWorkspaceChanged: (
    handler: (payload: WorkspaceChangedPayload) => void,
  ) => () => void;
  onToolApproval: (
    handler: (payload: ToolApprovalRequestPayload) => void,
  ) => () => void;
  onVcsAuthRequest: (
    handler: (payload: VcsAuthRequestPayload) => void,
  ) => () => void;
  onToolApprovalDismiss: (
    handler: (payload: ToolApprovalDismissPayload) => void,
  ) => () => void;
  onAutoApproval: (
    handler: (payload: AutoApprovalDecisionPayload) => void,
  ) => () => void;
  onUserAsk: (handler: (payload: UserAskRequestPayload) => void) => () => void;
  onComputerUseSound: (handler: (sound: ComputerUseSound) => void) => () => void;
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
    handler: (snapshot: AppNotifySnapshot) => void,
  ) => () => void;
  appNotify: (req: {
    title: string;
    body: string;
    sessionId?: string;
    inbox?: boolean;
  }) => Promise<void>;
  getNotifyLedger: () => Promise<AppNotifySnapshot>;
  markNotifyRead: (req: {
    id?: number;
    all?: boolean;
  }) => Promise<AppNotifySnapshot>;
  clearNotifyLedger: () => Promise<AppNotifySnapshot>;
  notifyPopupAction: (
    id: number,
    action: "activate" | "dismiss",
  ) => Promise<void>;
  onNotifyActivate: (
    handler: (payload: { sessionId?: string }) => void,
  ) => () => void;
  bgTasks: {
    list: (
      sessionId: string,
    ) => Promise<
      import("../shared/backgroundTasks.js").BackgroundTaskSummary[]
    >;
    readLog: (req: {
      taskId: string;
      offsetBytes?: number;
      limitBytes?: number;
      tailLines?: number;
    }) => Promise<
      import("../shared/backgroundTasks.js").BackgroundTaskLogReadResult
    >;
    stop: (taskId: string) => Promise<{
      ok: boolean;
      task?: import("../shared/backgroundTasks.js").BackgroundTaskSummary;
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
        chunk: import("../shared/backgroundTasks.js").BackgroundTaskLogChunkEvent,
      ) => void,
    ) => () => void;
  };
  browser: {
    getState: (
      sessionId: string,
    ) => Promise<import("../shared/browser.js").BrowserSessionState | null>;
    openTab: (req: {
      sessionId: string;
      url?: string;
      activate?: boolean;
    }) => Promise<import("../shared/browser.js").BrowserTabSummary | null>;
    switchTab: (req: {
      sessionId: string;
      tabId: string;
    }) => Promise<import("../shared/browser.js").BrowserTabSummary | null>;
    closeTab: (req: {
      sessionId: string;
      tabId: string;
    }) => Promise<{ closed: boolean; activeTabId: string | null }>;
    navigate: (req: {
      sessionId: string;
      tabId?: string;
      action: import("../shared/browser.js").BrowserNavigateAction;
      url?: string;
    }) => Promise<import("../shared/browser.js").BrowserTabSummary | null>;
    setViewport: (req: {
      sessionId: string | null;
      bounds: import("../shared/browser.js").BrowserViewportBounds;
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
      marks?: import("../shared/browser.js").BrowserOverlayMark[];
      selectedId?: string | null;
    }) => Promise<import("../shared/browser.js").BrowserSessionState | null>;
    syncAnnotations: (req: {
      sessionId: string;
      tabId: string;
      marks: import("../shared/browser.js").BrowserOverlayMark[];
      selectedId: string | null;
    }) => Promise<{ ok: boolean }>;
    focusAnnotation: (req: {
      sessionId: string;
      tabId: string;
      selector?: string;
      rect: import("../shared/browser.js").BrowserRect;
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
      scope: import("../shared/browser.js").BrowserClearDataScope,
    ) => Promise<{ ok: boolean }>;
    getHistory: () => Promise<
      import("../shared/browser.js").BrowserHistoryEntry[]
    >;
    removeHistoryEntry: (
      url: string,
    ) => Promise<import("../shared/browser.js").BrowserHistoryRemoveResult>;
    clearHistory: () => Promise<
      import("../shared/browser.js").BrowserHistoryClearResult
    >;
    autofillLogin: (req: {
      sessionId: string;
      tabId?: string;
      account: string;
      submit?: boolean;
    }) => Promise<{ ok: boolean; error?: string; detail?: string }>;
    onHistoryChanged: (
      handler: (
        entries: import("../shared/browser.js").BrowserHistoryEntry[],
      ) => void,
    ) => () => void;
    onState: (
      handler: (state: import("../shared/browser.js").BrowserSessionState) => void,
    ) => () => void;
    onReveal: (
      handler: (event: import("../shared/browser.js").BrowserRevealEvent) => void,
    ) => () => void;
    onAnnotationEvent: (
      handler: (
        event: import("../shared/browser.js").BrowserAnnotationHostEvent,
      ) => void,
    ) => () => void;
  };
};

const bridge: JellyBotBridge = {
  appName: "Larry Agent",
  platform: process.platform,
  arch: process.arch,
  getWorkspaceSettings: () =>
    ipcRenderer.invoke(
      "settings:getWorkspace",
    ) as Promise<ResolvedWorkspaceSettings>,
  listComputerLogins: () => ipcRenderer.invoke("settings:listComputerLogins"),
  removeComputerLogin: (origin, account) => ipcRenderer.invoke("settings:removeComputerLogin", origin, account),
  clearComputerLogins: () => ipcRenderer.invoke("settings:clearComputerLogins"),
  onComputerLoginsChanged: (handler) => {
    const listener = () => handler();
    ipcRenderer.on("settings:computerLoginsChanged", listener);
    return () => {
      ipcRenderer.removeListener("settings:computerLoginsChanged", listener);
    };
  },
  getComputerUseAccelerationStatus: () => ipcRenderer.invoke("computerUse:getAccelerationStatus"),
  clearComputerUseShortcuts: () => ipcRenderer.invoke("computerUse:clearShortcuts"),
  deleteComputerUseShortcut: (id) => ipcRenderer.invoke("computerUse:deleteShortcut", id),
  getSettingsSnapshot: () =>
    ipcRenderer.invoke("settings:getSnapshot") as Promise<SettingsSnapshot>,
  reportAppearance: (appearance) => {
    ipcRenderer.send("appearance:report", appearance);
  },
  saveWorkspaceSettings: (settings) =>
    ipcRenderer.invoke(
      "settings:saveWorkspace",
      settings,
    ) as Promise<ResolvedWorkspaceSettings>,
  getRemoteConfig: () =>
    ipcRenderer.invoke("remote:getConfig") as Promise<{
      config: RemoteRelayConfig;
      hasKey: boolean;
    }>,
  setRemoteConfig: (patch: Partial<RemoteRelayConfig>) =>
    ipcRenderer.invoke("remote:setConfig", patch) as Promise<{
      config: RemoteRelayConfig;
    }>,
  regenerateRemoteDeviceId: () =>
    ipcRenderer.invoke("remote:regenerateDeviceId") as Promise<{
      config: RemoteRelayConfig;
    }>,
  saveRemoteKey: (key: string) =>
    ipcRenderer.invoke("remote:saveKey", key) as Promise<{
      ok: boolean;
      error?: string;
    }>,
  getRemoteStatus: () =>
    ipcRenderer.invoke("remote:getStatus") as Promise<{
      status: string;
    }>,
  syncMemoryNow: () =>
    ipcRenderer.invoke("memorySync:syncNow") as Promise<{
      outcome: MemorySyncOutcomeSnapshot;
      status: MemorySyncStatusSnapshot;
    }>,
  fullResyncMemory: () =>
    ipcRenderer.invoke("memorySync:fullResync") as Promise<{
      outcome: MemorySyncOutcomeSnapshot;
      status: MemorySyncStatusSnapshot;
    }>,
  getMemorySyncStatus: () =>
    ipcRenderer.invoke("memorySync:getStatus") as Promise<{
      status: MemorySyncStatusSnapshot;
    }>,
  onRemoteStatus: (listener: (payload: { status: string; detail?: string }) => void) => {
    const wrapped = (_event: unknown, payload: { status: string; detail?: string }) => listener(payload);
    ipcRenderer.on("remote:status", wrapped as never);
    return () => ipcRenderer.removeListener("remote:status", wrapped as never);
  },
  onRemoteActivity: (listener: () => void) => {
    const wrapped = () => listener();
    ipcRenderer.on("remote:activity", wrapped as never);
    return () => ipcRenderer.removeListener("remote:activity", wrapped as never);
  },
  getUpdateState: () =>
    ipcRenderer.invoke("update:getState") as ReturnType<JellyBotBridge["getUpdateState"]>,
  setUpdateConfig: (input: { serverUrl: string }) =>
    ipcRenderer.invoke("update:setConfig", input) as ReturnType<JellyBotBridge["setUpdateConfig"]>,
  checkForUpdate: (input?: { force?: boolean }) =>
    ipcRenderer.invoke("update:check", input) as ReturnType<JellyBotBridge["checkForUpdate"]>,
  runUpdate: () =>
    ipcRenderer.invoke("update:run") as ReturnType<JellyBotBridge["runUpdate"]>,
  onUpdateState: (listener: (state: never) => void) => {
    const wrapped = (_event: unknown, state: never) => listener(state);
    ipcRenderer.on("update:state", wrapped as never);
    return () => ipcRenderer.removeListener("update:state", wrapped as never);
  },
  onLlmProvidersChanged: (listener: () => void) => {
    const wrapped = () => listener();
    ipcRenderer.on("llm:providersChanged", wrapped as never);
    return () => ipcRenderer.removeListener("llm:providersChanged", wrapped as never);
  },
  onObjectStorageChanged: (listener: () => void) => {
    const wrapped = () => listener();
    ipcRenderer.on("objectStorage:changed", wrapped as never);
    return () => ipcRenderer.removeListener("objectStorage:changed", wrapped as never);
  },
  onDecisionModelChanged: (listener: () => void) => {
    const wrapped = () => listener();
    ipcRenderer.on("decisionModel:changed", wrapped as never);
    return () => ipcRenderer.removeListener("decisionModel:changed", wrapped as never);
  },
  onImageGenProvidersChanged: (listener: () => void) => {
    const wrapped = () => listener();
    ipcRenderer.on("imageGen:providersChanged", wrapped as never);
    return () => ipcRenderer.removeListener("imageGen:providersChanged", wrapped as never);
  },
  exportSettingsBackup: (passphrase) =>
    ipcRenderer.invoke("settings:exportBackup", {
      passphrase,
    }) as ReturnType<JellyBotBridge["exportSettingsBackup"]>,
  importBackupSummary: () =>
    ipcRenderer.invoke(
      "settings:importBackupSummary",
    ) as ReturnType<JellyBotBridge["importBackupSummary"]>,
  applySettingsBackup: (path, passphrase) =>
    ipcRenderer.invoke("settings:applyBackup", {
      path,
      passphrase,
    }) as ReturnType<JellyBotBridge["applySettingsBackup"]>,
  setActiveProvider: (providerId) =>
    ipcRenderer.invoke(
      "settings:setActiveProvider",
      providerId,
    ) as Promise<ResolvedWorkspaceSettings>,
  setComposerRunMode: (runMode) =>
    ipcRenderer.invoke(
      "settings:setComposerRunMode",
      runMode,
    ) as Promise<ResolvedWorkspaceSettings>,
  setComposerInfinite: (enabled) =>
    ipcRenderer.invoke(
      "settings:setComposerInfinite",
      enabled,
    ) as Promise<ResolvedWorkspaceSettings>,
  setReasoningEffort: (level) =>
    ipcRenderer.invoke(
      "settings:setReasoningEffort",
      level,
    ) as Promise<ResolvedWorkspaceSettings>,
  setComposerVoiceMode: (enabled) =>
    ipcRenderer.invoke(
      "settings:setComposerVoiceMode",
      enabled,
    ) as Promise<ResolvedWorkspaceSettings>,
  setComposerPowerCombo: (req) =>
    ipcRenderer.invoke(
      "settings:setComposerPowerCombo",
      req,
    ) as Promise<ResolvedWorkspaceSettings>,
  setApiKey: (req) =>
    ipcRenderer.invoke("settings:setApiKey", req) as Promise<{
      apiKeyConfigured: boolean;
    }>,
  testJevModel: () =>
    ipcRenderer.invoke("settings:testJev") as Promise<{ ok: boolean; message: string }>,
  testObjectStorage: (req?: {
    objectStorage?: ObjectStorageConfig;
  }) =>
    ipcRenderer.invoke("settings:testObjectStorage", req) as Promise<
      { ok: true; message: string } | { ok: false; message: string }
    >,
  checkLlmHealth: (req) =>
    ipcRenderer.invoke("llm:checkHealth", req ?? {}) as Promise<LlmHealthResult>,
  probeLlmModels: (req) =>
    ipcRenderer.invoke(
      "llm:probeModels",
      req,
    ) as Promise<LlmProbeModelsResult>,
  hasUsableLlmProvider: () =>
    ipcRenderer.invoke("llm:hasUsableProvider") as Promise<{
      usable: boolean;
    }>,
  getProviderBalance: (req) =>
    ipcRenderer.invoke("llm:getProviderBalance", req ?? {}) as Promise<ProviderBalanceResult>,
  getProviderUsage: (req) =>
    ipcRenderer.invoke("llm:getProviderUsage", req ?? {}) as Promise<ProviderUsageResult>,
  usagePopupAction: (action) => {
    ipcRenderer.send("usagePopup:action", action);
  },
  onUsagePopupPresent: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: {
        theme?: string;
        accentColor?: string | null;
        visible?: boolean;
        pinned?: boolean;
        revealSeq?: number;
      },
    ) => handler(payload);
    ipcRenderer.on("usagePopup:present", listener);
    return () => ipcRenderer.removeListener("usagePopup:present", listener);
  },
  optimizeUserPrompt: (req) =>
    ipcRenderer.invoke("llm:optimizePrompt", req ?? {}) as Promise<
      { text: string } | { error: string }
    >,
  completeInlineCode: (req) =>
    ipcRenderer.invoke("llm:inlineComplete", req) as Promise<{ text: string }>,
  cancelInlineCode: (requestId) => {
    ipcRenderer.send("llm:inlineCompleteCancel", requestId);
  },
  listSessions: (filter) =>
    ipcRenderer.invoke("agent:listSessions", filter) as Promise<SessionSummary[]>,
  cliAgents: {
    list: (req) => ipcRenderer.invoke("cliAgents:list", req ?? {}),
    probe: (agentId) => ipcRenderer.invoke("cliAgents:probe", agentId),
    updateConfig: (patch) => ipcRenderer.invoke("cliAgents:updateConfig", patch),
    listRemoteSessions: (req) => ipcRenderer.invoke("cliAgents:listRemoteSessions", req),
    importSession: (req) =>
      ipcRenderer.invoke("cliAgents:importSession", req) as Promise<Session | null>,
    forkSession: (sessionId) =>
      ipcRenderer.invoke("cliAgents:forkSession", sessionId) as Promise<Session | null>,
    onChanged: (listener) => {
      const wrapped = () => listener();
      ipcRenderer.on("cliAgents:changed", wrapped);
      return () => {
        ipcRenderer.removeListener("cliAgents:changed", wrapped);
      };
    },
  },
  listWorkspaceSessionPages: (request, cocoSessionIds) =>
    ipcRenderer.invoke("agent:listWorkspaceSessionPages", request, cocoSessionIds),
  getSessionSummary: (sessionId) => ipcRenderer.invoke("agent:getSessionSummary", sessionId),
  getSession: (sessionId) =>
    ipcRenderer.invoke("agent:getSession", sessionId) as Promise<Session | null>,
  getSessionTail: (sessionId, opts) =>
    ipcRenderer.invoke("agent:getSessionTail", sessionId, opts) as Promise<
      SessionTailResult | null
    >,
  getMessagesBefore: (sessionId, beforeMessageId, opts) =>
    ipcRenderer.invoke(
      "agent:getMessagesBefore",
      sessionId,
      beforeMessageId,
      opts,
    ) as Promise<SessionMessageWindow | null>,
  fsmGraphConfig: (mode) =>
    ipcRenderer.invoke("fsm:graphConfig", mode) as Promise<
      FsmGraphView | null
    >,
  fsmGraphViewById: (id) =>
    ipcRenderer.invoke("fsm:graphViewById", id) as Promise<FsmGraphView | null>,
  listFsmGraphs: () =>
    ipcRenderer.invoke("fsm:listGraphs") as Promise<FsmGraphLibraryEntry[]>,
  listComposerGraphs: () =>
    ipcRenderer.invoke("fsm:listComposerGraphs") as Promise<FsmGraphLibraryEntry[]>,
  getFsmGraph: (id) =>
    ipcRenderer.invoke("fsm:getGraph", id) as Promise<FsmGraphLibraryRecord | null>,
  createFsmGraph: (name, options) =>
    ipcRenderer.invoke("fsm:createGraph", name, options) as Promise<FsmGraphLibraryRecord>,
  forkBuiltinFsmGraph: (mode, name) =>
    ipcRenderer.invoke("fsm:forkBuiltinGraph", mode, name) as Promise<FsmGraphLibraryRecord>,
  fsmBuiltinTemplates: () =>
    ipcRenderer.invoke("fsm:builtinTemplates") as Promise<FsmBuiltinTemplate[]>,
  saveFsmGraph: (record) =>
    ipcRenderer.invoke("fsm:saveGraph", record) as Promise<FsmGraphLibraryRecord>,
  deleteFsmGraph: (id) =>
    ipcRenderer.invoke("fsm:deleteGraph", id) as Promise<void>,
  setFsmGraphEnabled: (id, enabled) =>
    ipcRenderer.invoke("fsm:setGraphEnabled", id, enabled) as Promise<FsmGraphLibraryRecord | null>,
  analyzeFsmGraph: (config) => ipcRenderer.invoke("fsm:analyzeGraph", config),
  commitFsmGraphDraft: (record) => ipcRenderer.invoke("fsm:commitDraft", record),
  validateFsmGraph: (config) =>
    ipcRenderer.invoke("fsm:validateGraph", config) as Promise<{ ok: true }>,
  fsmActionCatalog: () =>
    ipcRenderer.invoke("fsm:actionCatalog") as Promise<FsmActionCatalogEntry[]>,
  aiEditFsmGraph: (req) => ipcRenderer.invoke("fsm:aiEdit", req),
  getFsmGraphAiTranscript: (editorSessionId) =>
    ipcRenderer.invoke("fsm:aiEditTranscript", editorSessionId),
  onFsmGraphAiStream: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: import("../agent/fsm/authoring/editorAiTypes.js").FsmEditorAiStreamPayload,
    ) => {
      handler(payload);
    };
    ipcRenderer.on("fsm:aiEditStream", listener);
    return () => {
      ipcRenderer.removeListener("fsm:aiEditStream", listener);
    };
  },
  respondFsmGraphAiUserAsk: (req) =>
    ipcRenderer.invoke("fsm:aiEditRespondUserAsk", req) as Promise<boolean>,
  cancelFsmGraphAiEdit: (editorSessionId) =>
    ipcRenderer.invoke("fsm:aiEditCancel", editorSessionId) as Promise<void>,
  disposeFsmGraphAiEdit: (editorSessionId) =>
    ipcRenderer.invoke("fsm:aiEditDispose", editorSessionId) as Promise<void>,
  getSubagent: (sessionId, subagentId) =>
    ipcRenderer.invoke(
      "agent:getSubagent",
      sessionId,
      subagentId,
    ) as Promise<SubagentDetailSnapshot | null>,
  listRunningSubagents: (sessionId) =>
    ipcRenderer.invoke(
      "agent:listRunningSubagents",
      sessionId,
    ) as Promise<SubagentStatusSnapshot[]>,
  listSubagents: (sessionId) =>
    ipcRenderer.invoke(
      "agent:listSubagents",
      sessionId,
    ) as Promise<SubagentRunSummary[]>,
  getSubagentTranscript: (sessionId, subagentId) =>
    ipcRenderer.invoke(
      "agent:getSubagentTranscript",
      sessionId,
      subagentId,
    ) as Promise<SubagentTranscript | null>,
  stopSubagent: (sessionId, subagentId) =>
    ipcRenderer.invoke(
      "agent:stopSubagent",
      sessionId,
      subagentId,
    ) as Promise<{ ok: boolean }>,
  searchSessions: (query) =>
    ipcRenderer.invoke("agent:searchSessions", query) as Promise<
      SessionSearchHit[]
    >,
  startTurn: (req) =>
    ipcRenderer.invoke("agent:startTurn", req) as Promise<StartTurnResponse>,
  setSessionProvider: (sessionId, providerId) =>
    ipcRenderer.invoke(
      "agent:setSessionProvider",
      sessionId,
      providerId,
    ) as Promise<Session>,
  setComposerPrefs: (sessionId, patch) =>
    ipcRenderer.invoke(
      "agent:setComposerPrefs",
      sessionId,
      patch,
    ) as Promise<Session>,
  enqueuePrompt: (req) =>
    ipcRenderer.invoke(
      "agent:enqueuePrompt",
      req,
    ) as Promise<EnqueuePromptResponse>,
  listPromptQueue: (sessionId) =>
    ipcRenderer.invoke(
      "agent:listPromptQueue",
      sessionId,
    ) as Promise<QueuedPrompt[]>,
  removeQueuedPrompt: (sessionId, promptId) =>
    ipcRenderer.invoke(
      "agent:removeQueuedPrompt",
      sessionId,
      promptId,
    ) as Promise<PromptQueueMutationResponse>,
  updateQueuedPromptText: (sessionId, promptId, text) =>
    ipcRenderer.invoke(
      "agent:updateQueuedPromptText",
      sessionId,
      promptId,
      text,
    ) as Promise<PromptQueueMutationResponse>,
  removeTurnError: (sessionId, messageId) =>
    ipcRenderer.invoke(
      "agent:removeTurnError",
      sessionId,
      messageId,
    ) as Promise<{ ok: true } | { ok: false; error: string }>,
  promoteQueuedPrompt: (sessionId, promptId) =>
    ipcRenderer.invoke(
      "agent:promoteQueuedPrompt",
      sessionId,
      promptId,
    ) as Promise<PromptQueueMutationResponse>,
  deferQueuedPrompt: (sessionId, promptId) =>
    ipcRenderer.invoke(
      "agent:deferQueuedPrompt",
      sessionId,
      promptId,
    ) as Promise<PromptQueueMutationResponse>,
  moveQueuedPromptToFront: (sessionId, promptId) =>
    ipcRenderer.invoke(
      "agent:moveQueuedPromptToFront",
      sessionId,
      promptId,
    ) as Promise<PromptQueueMutationResponse>,
  cancelTurn: (sessionId) =>
    ipcRenderer.invoke("agent:cancelTurn", sessionId) as Promise<boolean>,
  takePromptRestore: (sessionId) =>
    ipcRenderer.invoke(
      "agent:takePromptRestore",
      sessionId,
    ) as Promise<{ text: string; attachments: AttachmentDraft[] } | null>,
  pauseTurn: (sessionId) =>
    ipcRenderer.invoke("agent:pauseTurn", sessionId) as Promise<{
      ok: boolean;
      reason?: string;
    }>,
  resumeTurn: (req) =>
    ipcRenderer.invoke("agent:resumeTurn", req) as Promise<{
      ok: boolean;
      reason?: string;
    }>,
  compactSession: (sessionId, options) =>
    ipcRenderer.invoke("agent:compactSession", sessionId, options) as Promise<{
      ok: boolean;
      reason?: string;
      compacted?: boolean;
      estimatedTokens?: number;
    }>,
  clearSession: (sessionId) =>
    ipcRenderer.invoke("agent:clearSession", sessionId) as Promise<{
      ok: boolean;
      reason?: string;
    }>,
  endSession: (sessionId) =>
    ipcRenderer.invoke("agent:endSession", sessionId) as Promise<{
      ok: boolean;
      reason?: string;
      compacted?: boolean;
      estimatedTokens?: number;
    }>,
  abortToolCall: (req) =>
    ipcRenderer.invoke("agent:abortToolCall", req) as Promise<{
      stopped: boolean;
    }>,
  deleteSession: (sessionId) =>
    ipcRenderer.invoke("agent:deleteSession", sessionId) as Promise<boolean>,
  setSessionArchived: (req) =>
    ipcRenderer.invoke("session:setArchived", req) as Promise<SessionSummary>,
  respondToolApproval: (req) =>
    ipcRenderer.invoke("agent:respondToolApproval", req) as Promise<boolean>,
  explainToolApproval: (req) =>
    ipcRenderer.invoke("agent:explainToolApproval", req) as Promise<ToolApprovalExplanation | null>,
  respondUserAsk: (req) =>
    ipcRenderer.invoke("agent:respondUserAsk", req) as Promise<boolean>,
  respondHandoffPassword: (requestId, submission) =>
    ipcRenderer.invoke("agent:respondHandoffPassword", requestId, submission),
  approvePlan: (sessionId) =>
    ipcRenderer.invoke("agent:approvePlan", sessionId) as Promise<
      { ok: true } | { ok: false; error: string }
    >,
  discardPlan: (sessionId) =>
    ipcRenderer.invoke("agent:discardPlan", sessionId) as Promise<
      { ok: true } | { ok: false; error: string }
    >,
  listPendingToolApprovals: (sessionId) =>
    ipcRenderer.invoke("agent:listPendingToolApprovals", sessionId) as Promise<
      ToolApprovalRequestPayload[]
    >,
  listPendingUserAsks: (sessionId) =>
    ipcRenderer.invoke("agent:listPendingUserAsks", sessionId) as Promise<
      UserAskRequestPayload[]
    >,
  listWorkspaces: () =>
    ipcRenderer.invoke("workspace:list") as Promise<Workspace[]>,
  listArchivedWorkspaces: () =>
    ipcRenderer.invoke("workspace:listArchived") as Promise<Workspace[]>,
  setWorkspaceArchived: (req) =>
    ipcRenderer.invoke("workspace:setArchived", req) as Promise<Workspace>,
  createWorkspace: (req) =>
    ipcRenderer.invoke("workspace:create", req) as Promise<Workspace>,
  updateWorkspace: (req) =>
    ipcRenderer.invoke("workspace:update", req) as Promise<Workspace>,
  deleteWorkspace: (workspaceId) =>
    ipcRenderer.invoke("workspace:delete", workspaceId) as Promise<boolean>,
  getActiveWorkspaceId: () =>
    ipcRenderer.invoke("workspace:getActive") as Promise<string | null>,
  setActiveWorkspaceId: (workspaceId) =>
    ipcRenderer.invoke("workspace:setActive", workspaceId) as Promise<string>,
  pickWorkspaceFolder: () =>
    ipcRenderer.invoke("workspace:pickFolder") as Promise<string | null>,
  listWorkspaceTemplates: () =>
    ipcRenderer.invoke("workspace:listTemplates") as Promise<
      WorkspaceTemplateInfo[]
    >,
  inspectWorkspaceInit: (req) =>
    ipcRenderer.invoke(
      "workspace:inspectTemplateInit",
      req,
    ) as Promise<TemplateInitInspection>,
  createWorkspaceFromTemplate: (req) =>
    ipcRenderer.invoke(
      "workspace:createFromTemplate",
      req,
    ) as Promise<TemplateInitOutcome>,
  cancelWorkspaceInit: (runId) =>
    ipcRenderer.invoke(
      "workspace:cancelTemplateInit",
      runId,
    ) as Promise<boolean>,
  onWorkspaceInitProgress: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: WorkspaceInitProgress,
    ): void => {
      handler(payload);
    };
    ipcRenderer.on("workspace:initProgress", listener);
    return () => {
      ipcRenderer.removeListener("workspace:initProgress", listener);
    };
  },
  pickAttachmentFiles: (mode) =>
    ipcRenderer.invoke(
      "attachments:pickFiles",
      mode ?? "files",
    ) as Promise<AttachmentDraft[]>,
  resolveAttachmentPaths: (paths) =>
    ipcRenderer.invoke(
      "attachments:resolvePaths",
      paths,
    ) as Promise<AttachmentDraft[]>,
  savePastedImage: (input) =>
    ipcRenderer.invoke(
      "attachments:savePastedImage",
      input,
    ) as Promise<AttachmentDraft | null>,
  readClipboardImage: () =>
    ipcRenderer.invoke(
      "attachments:readClipboardImage",
    ) as Promise<AttachmentDraft | null>,
  captureDemoPreviewRect: (rect) =>
    ipcRenderer.invoke("demo:capturePreviewRect", rect) as Promise<{
      pngBase64: string;
      width: number;
      height: number;
    } | null>,
  attachmentPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return "";
    }
  },
  listTools: () =>
    ipcRenderer.invoke("tools:list") as Promise<ToolCatalogGroup[]>,
  getShellSafety: () =>
    ipcRenderer.invoke("tools:getShellSafety") as Promise<ShellSafety>,
  setShellSafety: (req) =>
    ipcRenderer.invoke("tools:setShellSafety", req) as Promise<ShellSafety>,
  setToolPermissionLevel: (req) =>
    ipcRenderer.invoke(
      "tools:setPermissionLevel",
      req,
    ) as Promise<ToolPermissionUpdate>,
  setToolOffer: (req) =>
    ipcRenderer.invoke("tools:setOffer", req) as Promise<ToolPermissionUpdate>,
  setToolDisplay: (req) =>
    ipcRenderer.invoke(
      "tools:setDisplay",
      req,
    ) as Promise<ToolPermissionUpdate>,
  getHiddenToolCards: () =>
    ipcRenderer.invoke("tools:hiddenCards") as Promise<string[]>,
  autoOrganizeToolOffers: () =>
    ipcRenderer.invoke("tools:autoOrganizeOffers") as Promise<{
      baseline: string[];
      offered: string[];
    }>,
  listMcpServers: () =>
    ipcRenderer.invoke("mcp:list") as Promise<McpServerRuntime[]>,
  upsertMcpServer: (input) =>
    ipcRenderer.invoke("mcp:upsert", input) as Promise<McpServerRuntime>,
  removeMcpServer: (serverId) =>
    ipcRenderer.invoke("mcp:remove", serverId) as Promise<boolean>,
  setMcpServerEnabled: (req) =>
    ipcRenderer.invoke("mcp:setEnabled", req) as Promise<McpServerRuntime>,
  reconnectMcpServer: (serverId) =>
    ipcRenderer.invoke("mcp:reconnect", serverId) as Promise<McpServerRuntime>,
  reloadMcpServers: () =>
    ipcRenderer.invoke("mcp:reload") as Promise<McpServerRuntime[]>,
  listPlugins: () =>
    ipcRenderer.invoke("plugins:list") as Promise<PluginRuntimeSummary[]>,
  reloadPlugins: () =>
    ipcRenderer.invoke("plugins:reload") as Promise<PluginRuntimeSummary[]>,
  listOfficialPluginCatalog: (opts) =>
    ipcRenderer.invoke(
      "plugins:listOfficialCatalog",
      opts,
    ) as Promise<OfficialPluginCatalogSnapshot>,
  prepareOfficialPluginInstall: (req) =>
    ipcRenderer.invoke(
      "plugins:prepareOfficialInstall",
      req,
    ) as Promise<PreparedOfficialPluginInstall>,
  discardPreparedOfficialPluginInstall: (stagePath) =>
    ipcRenderer.invoke(
      "plugins:discardPreparedOfficialInstall",
      stagePath,
    ) as Promise<boolean>,
  pickPluginSource: (source) =>
    ipcRenderer.invoke("plugins:pickSource", source) as Promise<string | null>,
  previewPluginInstall: (req) =>
    ipcRenderer.invoke("plugins:previewInstall", req) as Promise<PluginInstallPreview>,
  commitPluginInstall: (req) =>
    ipcRenderer.invoke("plugins:commitInstall", req) as Promise<PluginRuntimeSummary>,
  commitPluginUpgrade: (req) =>
    ipcRenderer.invoke("plugins:commitUpgrade", req) as Promise<PluginRuntimeSummary>,
  uninstallPlugin: (req) =>
    ipcRenderer.invoke("plugins:uninstall", req) as Promise<boolean>,
  setPluginEnabled: (req) =>
    ipcRenderer.invoke("plugins:setEnabled", req) as Promise<PluginRuntimeSummary>,
  startPlugin: (dir) =>
    ipcRenderer.invoke("plugins:start", dir) as Promise<PluginRuntimeSummary>,
  stopPlugin: (dir) =>
    ipcRenderer.invoke("plugins:stop", dir) as Promise<PluginRuntimeSummary>,
  restartPlugin: (dir) =>
    ipcRenderer.invoke("plugins:restart", dir) as Promise<PluginRuntimeSummary>,
  setPluginPermission: (req) =>
    ipcRenderer.invoke("plugins:setPermission", req) as Promise<PluginRuntimeSummary>,
  setPluginActivation: (req) =>
    ipcRenderer.invoke("plugins:setActivation", req) as Promise<PluginRuntimeSummary>,
  setPluginLlmProvider: (req) =>
    ipcRenderer.invoke("plugins:setLlmProvider", req) as Promise<PluginRuntimeSummary>,
  setPluginHookAllowFailClosed: (req) =>
    ipcRenderer.invoke("plugins:setHookAllowFailClosed", req) as Promise<PluginRuntimeSummary>,
  approvePluginUpdate: (dir) =>
    ipcRenderer.invoke("plugins:approveUpdate", dir) as Promise<PluginRuntimeSummary>,
  setPluginSecret: (req) =>
    ipcRenderer.invoke("plugins:setSecret", req) as Promise<PluginRuntimeSummary>,
  updatePluginScope: (req) =>
    ipcRenderer.invoke("plugins:updateScope", req) as Promise<PluginRuntimeSummary>,
  resetPluginHookCircuit: (req) =>
    ipcRenderer.invoke("plugins:resetHookCircuit", req) as Promise<PluginRuntimeSummary>,
  openPluginSurface: (req) =>
    ipcRenderer.invoke("plugins:openSurface", req) as Promise<boolean>,
  readPluginAppResource: (req) =>
    ipcRenderer.invoke("plugins:readAppResource", req) as Promise<McpAppResourcePayload>,
  callPluginAppTool: (req) =>
    ipcRenderer.invoke("plugins:callAppTool", req) as Promise<unknown>,
  dispatchPluginEvent: (event) =>
    ipcRenderer.invoke("plugins:dispatchEvent", event) as Promise<boolean>,
  notifyPluginWorkspaceActivated: (workspaceId) =>
    ipcRenderer.invoke("plugins:notifyWorkspaceActivated", workspaceId) as Promise<boolean>,
  notifyPluginSessionActivated: (sessionId) =>
    ipcRenderer.invoke("plugins:notifySessionActivated", sessionId) as Promise<boolean>,
  setPluginDockBadge: (req) =>
    ipcRenderer.invoke("plugins:setDockBadge", req) as Promise<
      import("../plugins/types.js").PluginSetDockBadgeResult
    >,
  setPluginEmbeddedBrowserViewport: (req) =>
    ipcRenderer.invoke("plugins:setEmbeddedBrowserViewport", req) as Promise<
      import("../plugins/types.js").PluginEmbeddedBrowserViewportResult
    >,
  listSkills: () =>
    ipcRenderer.invoke("skills:list") as Promise<SkillRecord[]>,
  upsertSkill: (input) =>
    ipcRenderer.invoke("skills:upsert", input) as Promise<SkillRecord>,
  removeSkill: (skillId) =>
    ipcRenderer.invoke("skills:remove", skillId) as Promise<boolean>,
  setSkillEnabled: (req) =>
    ipcRenderer.invoke("skills:setEnabled", req) as Promise<SkillRecord>,
  installSkillZip: (req) =>
    ipcRenderer.invoke("skills:installZip", req) as Promise<
      SkillInstallResult | SkillInstallConflict | null
    >,
  getSkillUsageStats: () =>
    ipcRenderer.invoke("skills:usageStats") as Promise<SkillUsageStatsRow[]>,
  listSkillRevisions: (skillId) =>
    ipcRenderer.invoke("skills:listRevisions", skillId) as Promise<SkillRevisionEntry[]>,
  readSkillRevision: (req) =>
    ipcRenderer.invoke("skills:readRevision", req) as Promise<SkillRevisionContent>,
  restoreSkillRevision: (req) =>
    ipcRenderer.invoke("skills:restoreRevision", req) as Promise<SkillRecord>,
  setSkillDeprecated: (req) =>
    ipcRenderer.invoke("skills:setDeprecated", req) as Promise<SkillRecord>,
  listSkillProposals: () =>
    ipcRenderer.invoke("skills:listProposals") as Promise<SkillProposalView[]>,
  resolveSkillProposal: (req) =>
    ipcRenderer.invoke("skills:resolveProposal", req) as Promise<{ status: string; applied: number }>,
  getSkillCurationStatus: () =>
    ipcRenderer.invoke("skills:curationStatus") as Promise<SkillCurationStatus>,
  curateSkillsNow: () =>
    ipcRenderer.invoke("skills:curateNow") as Promise<SkillCurationStatus & { ran: boolean }>,
  cancelSkillCuration: () =>
    ipcRenderer.invoke("skills:cancelCuration") as Promise<{ cancelled: boolean }>,
  onSkillCurationProgress: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: SkillCurationProgress,
    ): void => {
      handler(payload);
    };
    ipcRenderer.on("skills:curationProgress", listener);
    return () => {
      ipcRenderer.removeListener("skills:curationProgress", listener);
    };
  },
  listSkillRoutines: () =>
    ipcRenderer.invoke("skills:listRoutines") as Promise<SkillRoutinesOverview>,
  testSkillRoutine: (req) =>
    ipcRenderer.invoke("skills:testRoutine", req) as Promise<SkillRoutineTestReport>,
  compileSkillRoutine: (req) =>
    ipcRenderer.invoke("skills:compileRoutine", req) as Promise<SkillRoutineCompileOutcome>,
  listHooks: (req) =>
    ipcRenderer.invoke("hooks:list", req ?? {}) as Promise<HooksSnapshot>,
  reloadHooks: (req) =>
    ipcRenderer.invoke("hooks:reload", req ?? {}) as Promise<HooksSnapshot>,
  saveUserHooks: (req) =>
    ipcRenderer.invoke("hooks:saveUser", req) as Promise<HooksSnapshot>,
  saveProjectHooks: (req) =>
    ipcRenderer.invoke("hooks:saveProject", req) as Promise<HooksSnapshot>,
  trustHookFile: (req) =>
    ipcRenderer.invoke("hooks:trustFile", req) as Promise<HooksSnapshot>,
  revokeHookFile: (req) =>
    ipcRenderer.invoke("hooks:revokeFile", req) as Promise<HooksSnapshot>,
  testHook: (req) =>
    ipcRenderer.invoke("hooks:test", req) as Promise<HookTestResult>,
  listKnowledge: () =>
    ipcRenderer.invoke("knowledge:list") as Promise<KnowledgeListSnapshot>,
  importKnowledge: (req) =>
    ipcRenderer.invoke("knowledge:import", req) as Promise<KnowledgeImportResult>,
  readKnowledge: (req) =>
    ipcRenderer.invoke("knowledge:read", req) as Promise<KnowledgeDocView | null>,
  revertKnowledge: (req) =>
    ipcRenderer.invoke("knowledge:revert", req) as Promise<KnowledgeListSnapshot>,
  getUserMemory: () =>
    ipcRenderer.invoke("memory:get") as Promise<UserMemorySnapshot>,
  saveUserMemory: (req) =>
    ipcRenderer.invoke("memory:save", req) as Promise<UserMemorySnapshot>,
  clearUserMemory: () =>
    ipcRenderer.invoke("memory:clear") as Promise<UserMemorySnapshot>,
  listAgentRules: () =>
    ipcRenderer.invoke("agentRules:list") as Promise<AgentRulesSnapshot>,
  saveAgentRules: (req) =>
    ipcRenderer.invoke("agentRules:save", req) as Promise<AgentRulesSnapshot>,
  getProjectMemory: (req) =>
    ipcRenderer.invoke("projectMemory:get", req ?? {}) as Promise<ProjectMemorySnapshot>,
  saveProjectMemory: (req) =>
    ipcRenderer.invoke("projectMemory:save", req) as Promise<ProjectMemorySnapshot>,
  clearProjectMemory: (req) =>
    ipcRenderer.invoke(
      "projectMemory:clear",
      req ?? {},
    ) as Promise<ProjectMemorySnapshot>,
  getWorkingTreeStats: (workspacePath) =>
    ipcRenderer.invoke(
      "git:workingTreeStats",
      workspacePath,
    ) as Promise<WorkingTreeStats>,
  getPathsDiffStats: (paths) =>
    ipcRenderer.invoke("git:pathsDiffStats", paths) as Promise<PathDiffStats[]>,
  listWorkingTreeChanges: (workspacePath) =>
    ipcRenderer.invoke(
      "git:listChanges",
      workspacePath,
    ) as Promise<WorkingTreeChangesResult>,
  getWorkingTreePathDiff: (workspacePath, relativePath) =>
    ipcRenderer.invoke(
      "git:pathDiff",
      workspacePath,
      relativePath,
    ) as Promise<WorkingTreePathDiff>,
  openWorkspaceChangesWindow: (workspacePath, relativePath, checkpoint) =>
    ipcRenderer.invoke(
      "workspaceChanges:open",
      workspacePath,
      relativePath,
      checkpoint,
    ) as Promise<{ ok: true }>,
  listTurnCheckpoints: (sessionId) =>
    ipcRenderer.invoke("turnCheckpoint:listForSession", sessionId) as Promise<
      import("../shared/turnCheckpoints.js").TurnCheckpointSummary[]
    >,
  getTurnCheckpoint: (sessionId, turnAnchorMessageId) =>
    ipcRenderer.invoke(
      "turnCheckpoint:get",
      sessionId,
      turnAnchorMessageId,
    ) as Promise<import("../shared/turnCheckpoints.js").TurnCheckpointSummary | null>,
  getTurnCheckpointDiff: (sessionId, turnAnchorMessageId, pathKey) =>
    ipcRenderer.invoke(
      "turnCheckpoint:getDiff",
      sessionId,
      turnAnchorMessageId,
      pathKey,
    ) as Promise<import("../shared/turnCheckpoints.js").TurnCheckpointDiffResult>,
  applyTurnCheckpoint: (request) =>
    ipcRenderer.invoke("turnCheckpoint:apply", request) as Promise<
      import("../shared/turnCheckpoints.js").TurnCheckpointApplyResult
    >,
  closeWorkspaceChangesWindow: () =>
    ipcRenderer.invoke("workspaceChanges:close") as Promise<{ ok: true }>,
  directoryHistory: {
    detect: (directory) => ipcRenderer.invoke("directoryHistory:detect", directory),
    open: (directory) => ipcRenderer.invoke("directoryHistory:open", directory),
    info: () => ipcRenderer.invoke("directoryHistory:info"),
    page: (cursor, refresh) => ipcRenderer.invoke("directoryHistory:page", cursor, refresh),
    details: (revision) => ipcRenderer.invoke("directoryHistory:details", revision),
    diff: (revision, index) => ipcRenderer.invoke("directoryHistory:diff", revision, index),
  },
  openFileReader: (path) =>
    ipcRenderer.invoke("fileReader:open", path) as Promise<{ ok: true }>,
  onFileReaderDocument: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: { path: string },
    ) => {
      handler(payload);
    };
    ipcRenderer.on("file-reader:setDocument", listener);
    return () => {
      ipcRenderer.removeListener(
        "file-reader:setDocument",
        listener,
      );
    };
  },
  onWorkspaceChangesPath: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: import("../shared/turnCheckpoints.js").WorkspaceChangesTarget,
    ) => {
      handler(payload);
    };
    ipcRenderer.on("workspace-changes:setWorkspacePath", listener);
    return () => {
      ipcRenderer.removeListener(
        "workspace-changes:setWorkspacePath",
        listener,
      );
    };
  },
  prepareCommit: (workspacePath, providerId, paths) =>
    ipcRenderer.invoke(
      "git:prepareCommit",
      workspacePath,
      providerId,
      paths,
    ) as Promise<PrepareCommitResult>,
  commitWorkspace: (req) =>
    ipcRenderer.invoke("git:commit", req) as Promise<CommitResult>,
  openPath: (path) =>
    ipcRenderer.invoke("shell:openPath", path) as Promise<string>,
  openExternal: (url) =>
    ipcRenderer.invoke("shell:openExternal", url) as Promise<boolean>,
  showItemInFolder: (path) =>
    ipcRenderer.invoke("shell:showItemInFolder", path) as Promise<boolean>,
  saveFileAs: (path) =>
    ipcRenderer.invoke("shell:saveFileAs", path) as Promise<
      { ok: true; path: string } | { ok: false; canceled?: boolean; error?: string }
    >,
  downloadResponseFile: (request) =>
    ipcRenderer.invoke("agent:downloadResponseFile", request) as Promise<{
      ok: boolean; cancelled?: boolean; path?: string; error?: string;
    }>,
  trashItem: (path) =>
    ipcRenderer.invoke("shell:trashItem", path) as Promise<
      { ok: true } | { ok: false; message: string }
    >,
  cocoHistory: (scheduleId, cursor) => ipcRenderer.invoke("coco:history", { scheduleId, cursor }),
  cocoSnapshot: () => ipcRenderer.invoke("coco:snapshot"),
  cocoReadProfile: () => ipcRenderer.invoke("coco:readProfile"),
  cocoSaveProfile: (input) => ipcRenderer.invoke("coco:saveProfile", input),
  cocoWorkResults: (workId) => ipcRenderer.invoke("coco:workResults", workId),
  cocoReadTeammateMemory: (memberId) => ipcRenderer.invoke("coco:readTeammateMemory", memberId),
  cocoReadTeammateAgentPrompt: (memberId) => ipcRenderer.invoke("coco:readTeammateAgentPrompt", memberId),
  cocoActivity: () => ipcRenderer.invoke("coco:activity"),
  onCocoActivity: (handler) => {
    const listener = (_event: IpcRendererEvent, activity: import("../coco/activity.js").CocoActivity) => handler(activity);
    ipcRenderer.on("coco:activity", listener);
    return () => { ipcRenderer.removeListener("coco:activity", listener); };
  },
  onCocoChanged: (handler) => {
    const listener = () => handler();
    ipcRenderer.on("coco:changed", listener);
    return () => { ipcRenderer.removeListener("coco:changed", listener); };
  },
  onCocoPluginConfirmRequest: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: {
        requestId: string;
        pluginDir: string;
        pluginDisplayName: string;
        summary: string;
        detail: string;
        eventCount: number;
      },
    ) => handler(payload);
    ipcRenderer.on("coco:pluginConfirmRequest", listener);
    return () => {
      ipcRenderer.removeListener("coco:pluginConfirmRequest", listener);
    };
  },
  cocoRespondPluginConfirm: (req) =>
    ipcRenderer.invoke("coco:respondPluginConfirm", req) as Promise<boolean>,
  cocoCommand: (command) => ipcRenderer.invoke("coco:command", command),
  cocoHandoverSession: (sessionId) => ipcRenderer.invoke("coco:handoverSession", sessionId),
  cocoTakeBackSession: (sessionId) => ipcRenderer.invoke("coco:takeBackSession", sessionId),
  networkSnapshot: () => ipcRenderer.invoke("network:snapshot") as Promise<import("../network/types.js").NetworkSnapshot>,
  networkSetEnabled: (enabled: boolean) => ipcRenderer.invoke("network:setEnabled", enabled),
  networkSetBlocked: (request: { shortId: string; blocked: boolean }) => ipcRenderer.invoke("network:setBlocked", request),
  onNetworkChanged: (handler: () => void) => {
    const listener = () => handler();
    ipcRenderer.on("network:changed", listener);
    return () => { ipcRenderer.removeListener("network:changed", listener); };
  },
  loopsList: () =>
    ipcRenderer.invoke("loops:list") as Promise<LoopView[]>,
  loopsListRuns: (loopId, limit) =>
    ipcRenderer.invoke("loops:listRuns", {
      loopId,
      limit,
    }) as Promise<LoopRunRecord[]>,
  loopsCreate: (loop) =>
    ipcRenderer.invoke("loops:create", loop) as Promise<LoopView>,
  loopsUpdate: (loopId, loop) =>
    ipcRenderer.invoke("loops:update", { loopId, loop }) as Promise<LoopView>,
  loopsDelete: (loopId) =>
    ipcRenderer.invoke("loops:delete", { loopId }) as Promise<boolean>,
  loopsSetEnabled: (loopId, enabled) =>
    ipcRenderer.invoke("loops:setEnabled", { loopId, enabled }) as Promise<
      LoopView
    >,
  loopsDaemonStatus: () =>
    ipcRenderer.invoke("loops:daemonStatus") as Promise<LoopsDaemonView>,
  loopsInstallDaemon: () =>
    ipcRenderer.invoke("loops:installDaemon") as Promise<LoopsDaemonView>,
  loopsEnsureDaemon: () =>
    ipcRenderer.invoke("loops:ensureDaemon") as Promise<LoopsDaemonView>,
  loopsRepairDaemon: () =>
    ipcRenderer.invoke("loops:repairDaemon") as Promise<LoopsDaemonView>,
  loopsStopDaemon: () =>
    ipcRenderer.invoke("loops:stopDaemon") as Promise<LoopsDaemonView>,
  loopsUninstallDaemon: () =>
    ipcRenderer.invoke("loops:uninstallDaemon") as Promise<{
      ok: boolean;
      message?: string;
    }>,
  readTextFile: (path) =>
    ipcRenderer.invoke("fs:readTextFile", path) as Promise<
      { ok: true; content: string } | { ok: false; message: string }
    >,
  filterExistingFiles: (paths) =>
    ipcRenderer.invoke("fs:filterExistingFiles", paths) as Promise<string[]>,
  filterExistingDirectories: (paths) =>
    ipcRenderer.invoke("fs:filterExistingDirectories", paths) as Promise<string[]>,
  collaborativeBranch: (request) => ipcRenderer.invoke("devmode:collaborative", request),
  onCollaborativeChanged: (handler) => {
    const listener = (_event: IpcRendererEvent, payload: { workspacePath: string }): void => handler(payload);
    ipcRenderer.on("devmode:collaborativeChanged", listener);
    return () => ipcRenderer.removeListener("devmode:collaborativeChanged", listener);
  },
  listDevModeDir: (path) =>
    ipcRenderer.invoke("devmode:listDir", path) as Promise<DevModeListResult>,
  runDevModeExecutable: (path) =>
    ipcRenderer.invoke("devmode:runExecutable", path) as Promise<
      { ok: true } | { ok: false; message: string }
    >,
  readDevModeProjectFile: (path) =>
    ipcRenderer.invoke("devmode:readProjectFile", path) as Promise<
      ProjectFileContentResult
    >,
  getDevModeEngineRoot: (rootPath) =>
    ipcRenderer.invoke("devmode:engineRoot", rootPath) as Promise<string | null>,
  resolveDevModeSourcePath: (rootPath, sourcePath) =>
    ipcRenderer.invoke(
      "devmode:resolveSourcePath",
      rootPath,
      sourcePath,
    ) as Promise<string | null>,
  searchDevModeFiles: (
    rootPath: string,
    query: string,
    options?: DevModeSearchOptions,
  ) =>
    ipcRenderer.invoke(
      "devmode:searchFiles",
      rootPath,
      query,
      options,
    ) as Promise<DevModeSearchResult>,
  startDevModeFileIndex: (
    rootPath: string,
    requestId: number,
    options?: DevModeSearchOptions,
  ) =>
    ipcRenderer.invoke(
      "devmode:indexFiles",
      rootPath,
      requestId,
      options,
    ) as Promise<{ ok: boolean; message?: string }>,
  cancelDevModeFileIndex: () =>
    ipcRenderer.invoke("devmode:indexCancel") as Promise<void>,
  onDevModeIndexChunk: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: DevModeIndexChunk,
    ): void => {
      handler(payload);
    };
    ipcRenderer.on("devmode:indexChunk", listener);
    return () => {
      ipcRenderer.removeListener("devmode:indexChunk", listener);
    };
  },
  startDevModeTextSearch: (rootPath, requestId, query, options) =>
    ipcRenderer.invoke(
      DEVMODE_TEXT_SEARCH_CHANNEL,
      rootPath,
      requestId,
      query,
      options,
    ) as Promise<{ ok: boolean; message?: string }>,
  cancelDevModeTextSearch: () =>
    ipcRenderer.invoke(DEVMODE_TEXT_SEARCH_CANCEL_CHANNEL) as Promise<void>,
  onDevModeTextSearchChunk: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: DevModeTextSearchChunk,
    ): void => {
      handler(payload);
    };
    ipcRenderer.on(DEVMODE_TEXT_SEARCH_CHUNK_CHANNEL, listener);
    return () => {
      ipcRenderer.removeListener(DEVMODE_TEXT_SEARCH_CHUNK_CHANNEL, listener);
    };
  },
  getVcsStatus: (rootPath) =>
    ipcRenderer.invoke("vcs:status", rootPath) as Promise<VcsStatusResult>,
  getVcsFileDiff: (rootPath, absPath) =>
    ipcRenderer.invoke("vcs:fileDiff", rootPath, absPath) as Promise<
      { ok: true; diff: VcsFileDiff } | { ok: false; message: string }
    >,
  getVcsFileBase: (rootPath, absPath) =>
    ipcRenderer.invoke(
      "vcs:fileBase",
      rootPath,
      absPath,
    ) as Promise<VcsFileBaseResult>,
  annotateFile: (rootPath, absPath) =>
    ipcRenderer.invoke("vcs:blame", rootPath, absPath) as Promise<VcsBlameResult>,
  runVcsAction: (rootPath, action) =>
    ipcRenderer.invoke("vcs:action", rootPath, action) as Promise<{
      ok: boolean;
      message?: string;
    }>,
  startSvnUpdate: (rootPath, runId, paths) =>
    ipcRenderer.invoke("vcs:svnUpdate:start", {
      rootPath,
      runId,
      paths,
    }) as Promise<{ ok: boolean; message?: string }>,
  cancelSvnUpdate: (runId) =>
    ipcRenderer.invoke("vcs:svnUpdate:cancel", runId) as Promise<{ ok: boolean }>,
  resolveSvnConflict: (rootPath, path, choice) =>
    ipcRenderer.invoke("vcs:svnUpdate:resolveConflict", {
      rootPath,
      path,
      choice,
    }) as Promise<
      { ok: true; remaining: string[] } | { ok: false; message: string }
    >,
  onSvnUpdateEvent: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: SvnUpdateEventPayload,
    ): void => {
      handler(payload);
    };
    ipcRenderer.on("vcs:svnUpdate:event", listener);
    return () => {
      ipcRenderer.removeListener("vcs:svnUpdate:event", listener);
    };
  },
  revealPath: (path) =>
    ipcRenderer.invoke("vcs:reveal", path) as Promise<{ ok: boolean }>,
  getUnrealWorkspace: (workspacePath, refresh) => ipcRenderer.invoke("unreal:workspace", workspacePath, refresh),
  checkUnrealProjectFilesStale: (workspacePath) => ipcRenderer.invoke("unreal:projectFilesStale", workspacePath),
  selectUnrealBuild: (workspacePath, id) => ipcRenderer.invoke("unreal:select", workspacePath, id),
  runUnreal: (workspacePath, id) => ipcRenderer.invoke("unreal:run", workspacePath, id),
  buildUnreal: (workspacePath, id, operation) => ipcRenderer.invoke("unreal:build", workspacePath, id, operation),
  unrealEditorRunning: (workspacePath, id) => ipcRenderer.invoke("unreal:editorRunning", workspacePath, id),
  getUnrealEditorMcpConnected: (workspaceId) => ipcRenderer.invoke("unreal:editorMcpConnected", workspaceId),
  onUnrealEditorMcpChanged: (handler) => {
    const listener = () => handler();
    ipcRenderer.on("unreal:editorMcpChanged", listener);
    return () => { ipcRenderer.removeListener("unreal:editorMcpChanged", listener); };
  },
  unrealBlueprintReferences: (workspacePath, symbol) => ipcRenderer.invoke("unreal:blueprintReferences", workspacePath, symbol),
  openUnrealBlueprintReference: (workspacePath, target) => ipcRenderer.invoke("unreal:openBlueprintReference", workspacePath, target),
  selectUnrealBlueprintAsset: (workspacePath, target) => ipcRenderer.invoke("unreal:selectBlueprintAsset", workspacePath, target),
  getDevTaskConfig: (workspacePath) =>
    ipcRenderer.invoke(
      "devtask:config",
      workspacePath,
    ) as Promise<DevTaskConfigQueryResult>,
  runDevTask: (workspacePath, task) =>
    ipcRenderer.invoke(
      "devtask:run",
      workspacePath,
      task,
    ) as Promise<RunDevTaskResult>,
  stopDevTask: (runId) =>
    ipcRenderer.invoke("devtask:stop", runId) as Promise<{ ok: boolean }>,
  getDevTaskState: (workspacePath) =>
    ipcRenderer.invoke(
      "devtask:state",
      workspacePath,
    ) as Promise<DevTaskStateResult>,
  startDebug: (request) =>
    ipcRenderer.invoke("debug:start", request) as Promise<DebugStartResult>,
  setDebugBreakpoints: (path, breakpoints) =>
    ipcRenderer.invoke("debug:setBreakpoints", path, breakpoints) as Promise<{
      ok: boolean;
      message?: string;
    }>,
  runDebugCommand: (command) =>
    ipcRenderer.invoke("debug:command", command) as Promise<{
      ok: boolean;
      message?: string;
    }>,
  selectDebugThread: (threadId) =>
    ipcRenderer.invoke("debug:selectThread", threadId) as Promise<{
      ok: boolean;
      message?: string;
    }>,
  selectDebugTarget: (targetId) =>
    ipcRenderer.invoke("debug:selectTarget", targetId) as Promise<{
      ok: boolean;
      message?: string;
    }>,
  selectDebugFrame: (frameId) =>
    ipcRenderer.invoke("debug:selectFrame", frameId) as Promise<{
      ok: boolean;
      message?: string;
      frame?: DebugSnapshot["stack"][number];
    }>,
  evaluateDebugExpression: (expression, frameId) =>
    ipcRenderer.invoke(
      "debug:evaluate",
      expression,
      frameId,
    ) as Promise<DebugEvaluateResult>,
  getDebugVariables: (variablesReference) =>
    ipcRenderer.invoke(
      "debug:variables",
      variablesReference,
    ) as Promise<DebugVariablesResult>,
  setDebugSkipAsserts: (enabled, options) =>
    ipcRenderer.invoke("debug:setSkipAsserts", enabled, options) as Promise<
      | { ok: true; enabled: boolean; skippedAssertCount: number; resumed: boolean }
      | { ok: false; message: string }
    >,
  getDebugState: () =>
    ipcRenderer.invoke("debug:state") as Promise<DebugSnapshot>,
  onDebugState: (handler) => {
    const listener = (_event: IpcRendererEvent, snapshot: DebugSnapshot): void => {
      handler(snapshot);
    };
    ipcRenderer.on("debug:state", listener);
    return () => ipcRenderer.removeListener("debug:state", listener);
  },
  onDebugOutput: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: DebugOutputEvent,
    ): void => {
      handler(payload);
    };
    ipcRenderer.on("debug:output", listener);
    return () => ipcRenderer.removeListener("debug:output", listener);
  },
  onDevModeRequest: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: { id: number; op: string; payload: Record<string, unknown> },
    ): void => {
      handler(payload);
    };
    ipcRenderer.on("devmode:request", listener);
    return () => ipcRenderer.removeListener("devmode:request", listener);
  },
  replyDevModeRequest: (id, result) =>
    ipcRenderer.send("devmode:reply", { id, result }),
  onDevTaskOutput: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: DevTaskOutputEvent,
    ): void => {
      handler(payload);
    };
    ipcRenderer.on("devtask:output", listener);
    return () => {
      ipcRenderer.removeListener("devtask:output", listener);
    };
  },
  onDevTaskProgress: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: DevTaskProgressEvent,
    ): void => {
      handler(payload);
    };
    ipcRenderer.on("devtask:progress", listener);
    return () => {
      ipcRenderer.removeListener("devtask:progress", listener);
    };
  },
  onDevTaskExit: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: DevTaskRunSnapshot,
    ): void => {
      handler(payload);
    };
    ipcRenderer.on("devtask:exit", listener);
    return () => {
      ipcRenderer.removeListener("devtask:exit", listener);
    };
  },
  pushWorkspace: (workspacePath) =>
    ipcRenderer.invoke("git:push", workspacePath) as Promise<{
      ok: boolean;
      message?: string;
      output?: string;
    }>,
  pullWorkspace: (workspacePath) =>
    ipcRenderer.invoke("git:pull", workspacePath) as Promise<{
      ok: boolean;
      updated?: boolean;
      conflicts?: string[];
      message?: string;
      output?: string;
    }>,
  abortWorkspaceMerge: (workspacePath) =>
    ipcRenderer.invoke("git:abortMerge", workspacePath) as Promise<
      { ok: true } | { ok: false; message: string }
    >,
  getGitBranchInfo: (workspacePath) =>
    ipcRenderer.invoke("git:branchInfo", workspacePath) as Promise<{
      isRepo: boolean;
      branch: string;
      upstream: string;
      ahead: number;
      behind: number;
    }>,
  getPullPreview: (workspacePath) =>
    ipcRenderer.invoke("git:pullPreview", workspacePath) as Promise<{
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
    }>,
  resolveMergeConflict: (workspacePath, path, choice) =>
    ipcRenderer.invoke("git:resolveConflict", {
      workspacePath,
      path,
      choice,
    }) as Promise<
      { ok: true; remaining: string[] } | { ok: false; message: string }
    >,
  finishMerge: (workspacePath) =>
    ipcRenderer.invoke("git:finishMerge", workspacePath) as Promise<
      | { ok: true; shortHash: string; subject: string }
      | { ok: false; message: string }
    >,
  backgroundFetchWorkspace: (workspacePath) =>
    ipcRenderer.invoke("git:backgroundFetch", workspacePath) as Promise<{
      ok: boolean;
    }>,
  getFooterVcsTargets: (workspacePath) =>
    ipcRenderer.invoke("vcs:footerTargets", workspacePath) as Promise<{
      svn: boolean;
      gitRoot: string | null;
    }>,
  getGitBehindCount: (workspacePath) =>
    ipcRenderer.invoke("git:behindCount", workspacePath) as Promise<{
      behindCount: number;
    }>,
  svnUpdateAvailable: (workspacePath) =>
    ipcRenderer.invoke("svn:updateAvailable", workspacePath) as Promise<{
      available: boolean;
    }>,
  watchDevModePath: (rootPath) =>
    ipcRenderer.invoke("devmode:watch", rootPath) as Promise<
      { ok: true } | { ok: false; message: string }
    >,
  unwatchDevModePath: (rootPath) =>
    ipcRenderer.invoke("devmode:unwatch", rootPath) as Promise<{ ok: true }>,
  lookupCppSymbols: (rootPath, word) =>
    ipcRenderer.invoke(
      CPP_SYMBOL_LOOKUP_CHANNEL,
      rootPath,
      word,
    ) as Promise<CppSymbolHit[]>,
  searchSymbols: (rootPath, query, limit) =>
    ipcRenderer.invoke(
      CPP_SYMBOL_SEARCH_CHANNEL,
      rootPath,
      query,
      limit,
    ) as Promise<CppSymbolHit[]>,
  completeCppSymbols: (rootPath, request) =>
    ipcRenderer.invoke(
      CPP_SYMBOL_COMPLETE_CHANNEL,
      rootPath,
      request,
    ) as Promise<CppCompletionHit[]>,
  clangdStatus: (rootPath) =>
    ipcRenderer.invoke(CLANGD_STATUS_CHANNEL, rootPath) as Promise<ClangdStatus>,
  clangdWarmup: (rootPath) =>
    ipcRenderer.invoke(CLANGD_ENSURE_CHANNEL, rootPath) as Promise<ClangdStatus>,
  clangdSetIndexingSpeed: (rootPath, speed) =>
    ipcRenderer.invoke(CLANGD_INDEXING_SPEED_CHANNEL, rootPath, speed) as Promise<ClangdIndexingSpeedResult>,
  clangdInstallLatest: () =>
    ipcRenderer.invoke(CLANGD_INSTALL_CHANNEL) as Promise<
      { ok: true; path: string } | { ok: false; message: string }
    >,
  clangdReferences: (rootPath, request) =>
    ipcRenderer.invoke(
      CLANGD_REFERENCES_CHANNEL,
      rootPath,
      request,
    ) as Promise<ClangdReferencesResult>,
  clangdPrepareRename: (rootPath, request) =>
    ipcRenderer.invoke(
      CLANGD_PREPARE_RENAME_CHANNEL,
      rootPath,
      request,
    ) as Promise<ClangdPrepareRenameResult>,
  clangdRename: (rootPath, request, newName) =>
    ipcRenderer.invoke(
      CLANGD_RENAME_CHANNEL,
      rootPath,
      request,
      newName,
    ) as Promise<ClangdRenameResult>,
  clangdDefinition: (rootPath, request, queryId) =>
    ipcRenderer.invoke(
      CLANGD_DEFINITION_CHANNEL,
      rootPath,
      request,
      queryId,
    ) as Promise<ClangdDefinitionResult>,
  clangdCancelQuery: (queryId) =>
    ipcRenderer.invoke(CLANGD_CANCEL_QUERY_CHANNEL, queryId) as Promise<boolean>,
  clangdWorkspaceSymbols: (rootPath, query) =>
    ipcRenderer.invoke(
      CLANGD_WORKSPACE_SYMBOLS_CHANNEL,
      rootPath,
      query,
    ) as Promise<ClangdWorkspaceSymbolsResult>,
  clangdHover: (rootPath, request) =>
    ipcRenderer.invoke(
      CLANGD_HOVER_CHANNEL,
      rootPath,
      request,
    ) as Promise<ClangdHoverResult>,
  clangdCompletion: (rootPath, request, queryId) =>
    ipcRenderer.invoke(
      CLANGD_COMPLETION_CHANNEL,
      rootPath,
      request,
      queryId,
    ) as Promise<ClangdCompletionResult>,
  clangdIndexComplete: (rootPath, request) =>
    ipcRenderer.invoke(
      CLANGD_INDEX_COMPLETE_CHANNEL,
      rootPath,
      request,
    ) as Promise<CppCompletionHit[]>,
  clangdSignatureHelp: (rootPath, request) =>
    ipcRenderer.invoke(
      CLANGD_SIGNATURE_HELP_CHANNEL,
      rootPath,
      request,
    ) as Promise<ClangdSignatureHelpResult>,
  clangdIncludeDirs: (rootPath, filePath) =>
    ipcRenderer.invoke(
      CLANGD_INCLUDE_DIRS_CHANNEL,
      rootPath,
      filePath,
    ) as Promise<ClangdIncludeDirsResult>,
  clangdLogInclude: (entry) =>
    ipcRenderer.invoke(CLANGD_INCLUDE_LOG_CHANNEL, entry) as Promise<{ ok: true }>,
  clangdDocChanged: (rootPath, path, text) =>
    ipcRenderer.invoke(
      CLANGD_DOC_CHANGED_CHANNEL,
      rootPath,
      path,
      text,
    ) as Promise<{ ok: true }>,
  clangdDocClosed: (rootPath, path) =>
    ipcRenderer.invoke(
      CLANGD_DOC_CLOSED_CHANNEL,
      rootPath,
      path,
    ) as Promise<{ ok: true }>,
  luaLsCompletion: (rootPath, request) =>
    ipcRenderer.invoke(LUA_LS_COMPLETION_CHANNEL, rootPath, request) as Promise<LuaLsCompletionResult>,
  luaLsHover: (rootPath, request) =>
    ipcRenderer.invoke(LUA_LS_HOVER_CHANNEL, rootPath, request) as Promise<LuaLsHoverResult>,
  luaLsSignatureHelp: (rootPath, request) =>
    ipcRenderer.invoke(LUA_LS_SIGNATURE_HELP_CHANNEL, rootPath, request) as Promise<LuaLsSignatureHelpResult>,
  luaLsDefinition: (rootPath, request) =>
    ipcRenderer.invoke(LUA_LS_DEFINITION_CHANNEL, rootPath, request) as Promise<LuaLsDefinitionResult>,
  luaLsPrepareRename: (rootPath, request) =>
    ipcRenderer.invoke(LUA_LS_PREPARE_RENAME_CHANNEL, rootPath, request) as Promise<LuaLsPrepareRenameResult>,
  luaLsRename: (rootPath, request, newName) =>
    ipcRenderer.invoke(LUA_LS_RENAME_CHANNEL, rootPath, request, newName) as Promise<LuaLsRenameResult>,
  luaLsDocChanged: (rootPath, path, text) =>
    ipcRenderer.invoke(LUA_LS_DOC_CHANGED_CHANNEL, rootPath, path, text) as Promise<{ ok: true }>,
  luaLsDocClosed: (rootPath, path) =>
    ipcRenderer.invoke(LUA_LS_DOC_CLOSED_CHANNEL, rootPath, path) as Promise<{ ok: true }>,
  findLuaScriptRoots: (rootPath) =>
    ipcRenderer.invoke(LUA_LS_SCRIPT_ROOTS_CHANNEL, rootPath) as Promise<string[]>,
  luaLsSemanticTokens: (rootPath, request) =>
    ipcRenderer.invoke(LUA_LS_SEMANTIC_TOKENS_CHANNEL, rootPath, request) as Promise<LuaLsSemanticTokensResult>,
  onLanguageServerProgress: (handler) => {
    const listener = (_event: IpcRendererEvent, payload: LanguageServerProgressEvent): void => handler(payload);
    ipcRenderer.on(LANGUAGE_SERVER_PROGRESS_CHANNEL, listener);
    return () => {
      ipcRenderer.removeListener(LANGUAGE_SERVER_PROGRESS_CHANNEL, listener);
    };
  },
  tsLsCompletion: (rootPath, request) =>
    ipcRenderer.invoke(TS_LS_COMPLETION_CHANNEL, rootPath, request) as Promise<TsLsCompletionResult>,
  tsLsResolveCompletion: (rootPath, request) =>
    ipcRenderer.invoke(TS_LS_RESOLVE_COMPLETION_CHANNEL, rootPath, request) as Promise<TsLsResolveResult>,
  tsLsHover: (rootPath, request) =>
    ipcRenderer.invoke(TS_LS_HOVER_CHANNEL, rootPath, request) as Promise<TsLsHoverResult>,
  tsLsSignatureHelp: (rootPath, request) =>
    ipcRenderer.invoke(TS_LS_SIGNATURE_HELP_CHANNEL, rootPath, request) as Promise<TsLsSignatureHelpResult>,
  tsLsDefinition: (rootPath, request) =>
    ipcRenderer.invoke(TS_LS_DEFINITION_CHANNEL, rootPath, request) as Promise<TsLsLocationsResult>,
  tsLsReferences: (rootPath, request) =>
    ipcRenderer.invoke(TS_LS_REFERENCES_CHANNEL, rootPath, request) as Promise<TsLsLocationsResult>,
  tsLsDocChanged: (rootPath, path, text) =>
    ipcRenderer.invoke(TS_LS_DOC_CHANGED_CHANNEL, rootPath, path, text) as Promise<{ ok: true }>,
  tsLsDocClosed: (rootPath, path) =>
    ipcRenderer.invoke(TS_LS_DOC_CLOSED_CHANNEL, rootPath, path) as Promise<{ ok: true }>,
  getCppSymbolExtraRoots: (rootPath) =>
    ipcRenderer.invoke(
      CPP_SYMBOL_ROOTS_CHANNEL,
      rootPath,
    ) as Promise<CppSymbolRootsResult>,
  addCppSymbolExtraRoot: (rootPath, dirPath) =>
    ipcRenderer.invoke(
      CPP_SYMBOL_ADD_ROOT_CHANNEL,
      rootPath,
      dirPath,
    ) as Promise<CppSymbolRootMutationResult>,
  removeCppSymbolExtraRoot: (rootPath, dirPath) =>
    ipcRenderer.invoke(
      CPP_SYMBOL_REMOVE_ROOT_CHANNEL,
      rootPath,
      dirPath,
    ) as Promise<CppSymbolRootMutationResult>,
  onCppSymbolProgress: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: CppSymbolProgressEvent,
    ): void => {
      handler(payload);
    };
    ipcRenderer.on(CPP_SYMBOL_PROGRESS_CHANNEL, listener);
    return () => {
      ipcRenderer.removeListener(CPP_SYMBOL_PROGRESS_CHANNEL, listener);
    };
  },
  onClangdProgress: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: ClangdIndexProgressEvent,
    ): void => {
      handler(payload);
    };
    ipcRenderer.on(CLANGD_PROGRESS_CHANNEL, listener);
    return () => {
      ipcRenderer.removeListener(CLANGD_PROGRESS_CHANNEL, listener);
    };
  },
  listDevModeFileExtensions: (workspace, directory) =>
    ipcRenderer.invoke("devmode:file-extensions", workspace, directory),
  mutateDevModeFile: (workspace, request) =>
    ipcRenderer.invoke("devmode:mutate-file", workspace, request),
  listUnrealClassParents: (workspace, directory) =>
    ipcRenderer.invoke("devmode:unreal-class-parents", workspace, directory),
  regenerateDevModeProjectFiles: (workspace, directory) =>
    ipcRenderer.invoke("devmode:regenerate-project-files", workspace, directory),
  readFileForEditor: (path) =>
    ipcRenderer.invoke("fs:readFileForEditor", path) as Promise<EditorFileResult>,
  writeTextFile: (path, content, addBom) =>
    ipcRenderer.invoke("fs:writeTextFile", {
      path,
      content,
      addBom,
    }) as Promise<{ ok: true } | { ok: false; message: string }>,
  onDevModeFsEvent: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: DevModeFsEvent,
    ): void => {
      handler(payload);
    };
    ipcRenderer.on("devmode:fsEvent", listener);
    return () => {
      ipcRenderer.removeListener("devmode:fsEvent", listener);
    };
  },
  onVcsChanged: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: { rootPath: string },
    ): void => {
      handler(payload);
    };
    ipcRenderer.on("vcs:changed", listener);
    return () => {
      ipcRenderer.removeListener("vcs:changed", listener);
    };
  },
  onAppearanceChanged: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: {
        themeId: string;
        accentColor: string | null;
        uiFontScale?: number;
        chatFontScale?: number;
      },
    ): void => {
      handler(payload);
    };
    ipcRenderer.on("settings:appearanceChanged", listener);
    return () => {
      ipcRenderer.removeListener("settings:appearanceChanged", listener);
    };
  },
  setUiZoomFactor: (factor) => {
    if (typeof factor !== "number" || !Number.isFinite(factor)) return;
    webFrame.setZoomFactor(Math.min(1.5, Math.max(0.8, factor)));
  },
  getProcessMetrics: () =>
    ipcRenderer.invoke(
      "diagnostics:getProcessMetrics",
    ) as Promise<ProcessMetrics>,
  getRecentLogs: () =>
    ipcRenderer.invoke("diagnostics:getRecentLogs") as Promise<LogEntry[]>,
  getToolStatsSummary: (req) =>
    ipcRenderer.invoke(
      "toolStats:getSummary",
      req ?? {},
    ) as Promise<ToolInvocationSummaryRow[]>,
  getToolStatsDaily: (req) =>
    ipcRenderer.invoke(
      "toolStats:getDaily",
      req ?? {},
    ) as Promise<ToolInvocationDailyRow[]>,
  listToolStatsFailures: (req) =>
    ipcRenderer.invoke(
      "toolStats:listFailures",
      req ?? {},
    ) as Promise<ToolInvocationRecord[]>,
  listToolStatsInvocations: (req) =>
    ipcRenderer.invoke(
      "toolStats:listInvocations",
      req ?? {},
    ) as Promise<ToolInvocationRecord[]>,
  getToolStatsInvocation: (id) =>
    ipcRenderer.invoke(
      "toolStats:getInvocation",
      id,
    ) as Promise<ToolInvocationRecord | null>,
  getToolStatsEnabled: () =>
    ipcRenderer.invoke("toolStats:getEnabled") as Promise<boolean>,
  resetToolStats: () =>
    ipcRenderer.invoke("toolStats:reset") as Promise<number>,
  getToolDocOptimizationSnapshot: () =>
    ipcRenderer.invoke("toolStats:getOptimizationSnapshot") as Promise<ToolDocOptimizationSnapshot>,
  runToolDocOptimizationNow: () =>
    ipcRenderer.invoke("toolStats:runOptimizationNow") as Promise<ToolDocOptimizationSnapshot | null>,
  revertToolDocOptimization: (toolName: string) =>
    ipcRenderer.invoke("toolStats:revertToolOptimization", toolName) as Promise<{
      reverted: boolean;
      snapshot?: ToolDocOptimizationSnapshot;
    }>,
  llmTimelineList: (sessionId) =>
    ipcRenderer.invoke(
      "llmTimeline:list",
      sessionId,
    ) as Promise<LlmTimelineSnapshot>,
  onLlmTimelineUpdated: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: { sessionId: string },
    ) => {
      handler(payload);
    };
    ipcRenderer.on("llmTimeline:updated", listener);
    return () => {
      ipcRenderer.removeListener("llmTimeline:updated", listener);
    };
  },
  llmUsageSession: (sessionId) =>
    ipcRenderer.invoke("llmUsage:session", sessionId) as Promise<LlmSessionUsage | null>,
  llmUsageSnapshot: () =>
    ipcRenderer.invoke("llmUsage:all") as Promise<LlmUsageSnapshot>,
  llmUsageClear: (sessionId) =>
    ipcRenderer.invoke("llmUsage:clear", sessionId) as Promise<LlmUsageSnapshot>,
  onLlmUsageUpdated: (handler) => {
    const listener = (_event: IpcRendererEvent, payload: LlmUsageSnapshot) => {
      handler(payload);
    };
    ipcRenderer.on("llmUsage:updated", listener);
    return () => {
      ipcRenderer.removeListener("llmUsage:updated", listener);
    };
  },
  onNotificationCenterEvent: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: { eventName: string; params: unknown },
    ) => {
      handler(payload);
    };
    ipcRenderer.on("nc:event", listener);
    return () => {
      ipcRenderer.removeListener("nc:event", listener);
    };
  },
  onPluginOpenSurface: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: {
        dir: string;
        surfaceType: "aux_pane" | "global";
        entrypoint: PluginUiEntrypoint;
        pluginDisplayName: string;
        toolArgs?: Record<string, unknown>;
      },
    ) => {
      handler(payload);
    };
    ipcRenderer.on("plugin:openSurface", listener);
    return () => {
      ipcRenderer.removeListener("plugin:openSurface", listener);
    };
  },
  onPluginCloseSurfaces: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: { dir: string },
    ) => {
      handler(payload);
    };
    ipcRenderer.on("plugin:closeSurfaces", listener);
    return () => {
      ipcRenderer.removeListener("plugin:closeSurfaces", listener);
    };
  },
  getFullRequestLog: () =>
    ipcRenderer.invoke("diagnostics:getFullRequestLog") as Promise<boolean>,
  setFullRequestLog: (enabled) =>
    ipcRenderer.invoke(
      "diagnostics:setFullRequestLog",
      enabled,
    ) as Promise<boolean>,
  openLogsFolder: () =>
    ipcRenderer.invoke("diagnostics:openLogsFolder") as Promise<{
      ok: boolean;
      path?: string;
      error?: string;
    }>,
  saveLogsToFile: (content) =>
    ipcRenderer.invoke("diagnostics:saveLogs", content) as Promise<{
      ok: boolean;
      canceled?: boolean;
      path?: string;
      error?: string;
    }>,
  dumpMemory: () =>
    ipcRenderer.invoke("diagnostics:dumpMemory") as Promise<MemoryDumpResult>,
  getStorageUsage: () =>
    ipcRenderer.invoke("storage:getUsage") as Promise<StorageUsage>,
  cleanupStorage: () =>
    ipcRenderer.invoke("storage:cleanup") as Promise<CleanupResult>,
  terminalRun: (req) =>
    ipcRenderer.invoke("terminal:run", req) as Promise<{ runId: string }>,
  terminalCancel: (runId) =>
    ipcRenderer.invoke("terminal:cancel", { runId }) as Promise<{
      ok: boolean;
    }>,
  windowControls: {
    minimize: () =>
      ipcRenderer.invoke("window:minimize") as Promise<{ ok: boolean }>,
    toggleMaximize: () =>
      ipcRenderer.invoke("window:toggleMaximize") as Promise<{
        ok: boolean;
        maximized: boolean;
      }>,
    maximize: () =>
      ipcRenderer.invoke("window:maximize") as Promise<{
        ok: boolean;
        maximized: boolean;
      }>,
    close: () =>
      ipcRenderer.invoke("window:close") as Promise<{ ok: boolean }>,
  },
  reassertWindowFocus: () =>
    ipcRenderer.invoke("window:reassertFocus") as Promise<{
      ok: boolean;
      refocused: boolean;
    }>,
  onMessageDialogRequest: (handler) => {
    const listener = (_event: IpcRendererEvent, request: MessageDialogConfirmRequest): void => {
      void handler(request).then(
        (ok) => ipcRenderer.send(MESSAGE_DIALOG_REPLY_CHANNEL, request.id, ok),
        () => ipcRenderer.send(MESSAGE_DIALOG_REPLY_CHANNEL, request.id, false),
      );
    };
    ipcRenderer.on(MESSAGE_DIALOG_REQUEST_CHANNEL, listener);
    return () => {
      ipcRenderer.removeListener(MESSAGE_DIALOG_REQUEST_CHANNEL, listener);
    };
  },
  logEditorContextMenu: (fields) => {
    ipcRenderer.send("diagnostics:editorContextMenu", fields);
  },
  onWindowMaximizeChanged: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: { maximized: boolean },
    ) => {
      handler(payload);
    };
    ipcRenderer.on("window:maximizeChanged", listener);
    return () => {
      ipcRenderer.removeListener("window:maximizeChanged", listener);
    };
  },
  onWindowCloseRequest: (handler) => {
    const listener = (): void => handler();
    ipcRenderer.on("window:closeRequest", listener);
    return () => {
      ipcRenderer.removeListener("window:closeRequest", listener);
    };
  },
  speechStart: () =>
    ipcRenderer.invoke("speech:start").then(() => undefined),
  speechStop: () =>
    ipcRenderer.invoke("speech:stop") as Promise<SpeechStopResult>,
  onSpeechEvent: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      event: SpeechHelperEvent,
    ) => {
      handler(event);
    };
    ipcRenderer.on("speech:event", listener);
    return () => {
      ipcRenderer.removeListener("speech:event", listener);
    };
  },
  onTerminalOutput: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: { runId: string; stream: "stdout" | "stderr"; text: string },
    ) => {
      handler(payload);
    };
    ipcRenderer.on("terminal:output", listener);
    return () => {
      ipcRenderer.removeListener("terminal:output", listener);
    };
  },
  onTerminalDone: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: {
        runId: string;
        exitCode: number;
        signal?: string;
        cwd?: string;
      },
    ) => {
      handler(payload);
    };
    ipcRenderer.on("terminal:done", listener);
    return () => {
      ipcRenderer.removeListener("terminal:done", listener);
    };
  },
  onDiagnosticLog: (handler) => {
    const listener = (_event: IpcRendererEvent, entry: LogEntry) => {
      handler(entry);
    };
    ipcRenderer.on("diagnostics:log", listener);
    return () => {
      ipcRenderer.removeListener("diagnostics:log", listener);
    };
  },
  onAgentStream: (handler) => {
    const listener = (_event: IpcRendererEvent, payload: AgentStreamPayload) => {
      handler(payload);
    };
    ipcRenderer.on("agent:stream", listener);
    return () => {
      ipcRenderer.removeListener("agent:stream", listener);
    };
  },
  onSessionUpdated: (handler) => {
    const listener = (_event: IpcRendererEvent, summary: SessionSummary) => {
      handler(summary);
    };
    ipcRenderer.on("agent:sessionUpdated", listener);
    return () => {
      ipcRenderer.removeListener("agent:sessionUpdated", listener);
    };
  },
  onTurnCheckpointChanged: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: import("../shared/turnCheckpoints.js").TurnCheckpointChangedEvent,
    ) => {
      handler(payload);
    };
    ipcRenderer.on("agent:turnCheckpointChanged", listener);
    return () => {
      ipcRenderer.removeListener("agent:turnCheckpointChanged", listener);
    };
  },
  onSessionDeleted: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: { id: string },
    ) => {
      handler(payload);
    };
    ipcRenderer.on("agent:sessionDeleted", listener);
    return () => {
      ipcRenderer.removeListener("agent:sessionDeleted", listener);
    };
  },
  onWorkspaceChanged: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: WorkspaceChangedPayload,
    ) => {
      handler(payload);
    };
    ipcRenderer.on("workspace:changed", listener);
    return () => {
      ipcRenderer.removeListener("workspace:changed", listener);
    };
  },
  onToolApproval: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: ToolApprovalRequestPayload,
    ) => {
      handler(payload);
    };
    ipcRenderer.on("agent:toolApproval", listener);
    return () => {
      ipcRenderer.removeListener("agent:toolApproval", listener);
    };
  },
  onVcsAuthRequest: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: VcsAuthRequestPayload,
    ) => {
      handler(payload);
    };
    ipcRenderer.on("vcs:authRequest", listener);
    return () => {
      ipcRenderer.removeListener("vcs:authRequest", listener);
    };
  },
  respondVcsAuth: (response: VcsAuthResponse) =>
    ipcRenderer.invoke("vcs:authRespond", response) as Promise<boolean>,
  onToolApprovalDismiss: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: ToolApprovalDismissPayload,
    ) => {
      handler(payload);
    };
    ipcRenderer.on("agent:toolApprovalDismiss", listener);
    return () => {
      ipcRenderer.removeListener("agent:toolApprovalDismiss", listener);
    };
  },
  onAutoApproval: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: AutoApprovalDecisionPayload,
    ) => {
      handler(payload);
    };
    ipcRenderer.on("agent:autoApproval", listener);
    return () => {
      ipcRenderer.removeListener("agent:autoApproval", listener);
    };
  },
  onUserAsk: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: UserAskRequestPayload,
    ) => {
      handler(payload);
    };
    ipcRenderer.on("agent:userAsk", listener);
    return () => {
      ipcRenderer.removeListener("agent:userAsk", listener);
    };
  },
  onUserAskDismiss: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: UserAskDismissPayload,
    ) => {
      handler(payload);
    };
    ipcRenderer.on("agent:userAskDismiss", listener);
    return () => {
      ipcRenderer.removeListener("agent:userAskDismiss", listener);
    };
  },
  onComputerUseSound: (handler) => {
    const channel = "computer-use:sound";
    const listener = (_event: IpcRendererEvent, sound: ComputerUseSound) => handler(sound);
    ipcRenderer.on(channel, listener);
    return () => { ipcRenderer.removeListener(channel, listener); };
  },
  onCelebration: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: { source: "task" | "f12" },
    ) => {
      handler(payload);
    };
    ipcRenderer.on("agent:celebrate", listener);
    return () => {
      ipcRenderer.removeListener("agent:celebrate", listener);
    };
  },
  onMenubarAction: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: { action: "new-task" | "loop" | "settings" },
    ) => {
      handler(payload);
    };
    ipcRenderer.on("menubar:action", listener);
    return () => {
      ipcRenderer.removeListener("menubar:action", listener);
    };
  },
  onAppNotify: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      snapshot: AppNotifySnapshot,
    ) => {
      handler(snapshot);
    };
    ipcRenderer.on("app:notify", listener);
    return () => {
      ipcRenderer.removeListener("app:notify", listener);
    };
  },
  appNotify: (req) =>
    ipcRenderer.invoke("appnotify:post", req) as Promise<void>,
  getNotifyLedger: () =>
    ipcRenderer.invoke("appnotify:getLedger") as Promise<AppNotifySnapshot>,
  markNotifyRead: (req) =>
    ipcRenderer.invoke(
      "appnotify:markRead",
      req,
    ) as Promise<AppNotifySnapshot>,
  clearNotifyLedger: () =>
    ipcRenderer.invoke("appnotify:clear") as Promise<AppNotifySnapshot>,
  notifyPopupAction: (id, action) =>
    ipcRenderer.invoke("appnotify:popupAction", {
      id,
      action,
    }) as Promise<void>,
  onNotifyActivate: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      payload: { sessionId?: string },
    ) => {
      handler(payload);
    };
    ipcRenderer.on("appnotify:activate", listener);
    return () => {
      ipcRenderer.removeListener("appnotify:activate", listener);
    };
  },
  bgTasks: {
    list: (sessionId) =>
      ipcRenderer.invoke("bgTask:list", sessionId) as Promise<
        import("../shared/backgroundTasks.js").BackgroundTaskSummary[]
      >,
    readLog: (req) =>
      ipcRenderer.invoke("bgTask:readLog", req) as Promise<
        import("../shared/backgroundTasks.js").BackgroundTaskLogReadResult
      >,
    stop: (taskId) =>
      ipcRenderer.invoke("bgTask:stop", taskId) as Promise<{
        ok: boolean;
        task?: import("../shared/backgroundTasks.js").BackgroundTaskSummary;
        error?: string;
      }>,
    stopAll: (req) =>
      ipcRenderer.invoke("bgTask:stopAll", req) as Promise<{
        ok: boolean;
        stopped: number;
      }>,
    sendInput: (req) =>
      ipcRenderer.invoke("bgTask:sendInput", req) as Promise<{
        ok: boolean;
        error?: string;
      }>,
    remove: (taskId) =>
      ipcRenderer.invoke("bgTask:remove", taskId) as Promise<{
        ok: boolean;
        error?: string;
      }>,
    revealLog: (taskId) =>
      ipcRenderer.invoke("bgTask:revealLog", taskId) as Promise<{
        ok: boolean;
        error?: string;
      }>,
    subscribeLog: (taskId) =>
      ipcRenderer.invoke("bgTask:subscribeLog", taskId) as Promise<{
        ok: boolean;
      }>,
    unsubscribeLog: (taskId) =>
      ipcRenderer.invoke("bgTask:unsubscribeLog", taskId) as Promise<{
        ok: boolean;
      }>,
    onLogChunk: (handler) => {
      const listener = (
        _event: IpcRendererEvent,
        chunk: import("../shared/backgroundTasks.js").BackgroundTaskLogChunkEvent,
      ) => {
        handler(chunk);
      };
      ipcRenderer.on("bgTask:logChunk", listener);
      return () => {
        ipcRenderer.removeListener("bgTask:logChunk", listener);
      };
    },
  },
  browser: {
    getState: (sessionId) =>
      ipcRenderer.invoke("browser:getState", sessionId) as Promise<
        import("../shared/browser.js").BrowserSessionState | null
      >,
    openTab: (req) =>
      ipcRenderer.invoke("browser:openTab", req) as Promise<
        import("../shared/browser.js").BrowserTabSummary | null
      >,
    switchTab: (req) =>
      ipcRenderer.invoke("browser:switchTab", req) as Promise<
        import("../shared/browser.js").BrowserTabSummary | null
      >,
    closeTab: (req) =>
      ipcRenderer.invoke("browser:closeTab", req) as Promise<{
        closed: boolean;
        activeTabId: string | null;
      }>,
    navigate: (req) =>
      ipcRenderer.invoke("browser:navigate", req) as Promise<
        import("../shared/browser.js").BrowserTabSummary | null
      >,
    setViewport: (req) => {
      ipcRenderer.send("browser:setViewport", req);
    },
    stopControl: (sessionId) =>
      ipcRenderer.invoke("browser:stopControl", sessionId) as Promise<{
        ok: boolean;
      }>,
    resolveHandoff: (req) =>
      ipcRenderer.invoke("browser:resolveHandoff", req) as Promise<{
        ok: boolean;
      }>,
    setAnnotateMode: (req) =>
      ipcRenderer.invoke("browser:setAnnotateMode", req) as Promise<
        import("../shared/browser.js").BrowserSessionState | null
      >,
    syncAnnotations: (req) =>
      ipcRenderer.invoke("browser:syncAnnotations", req) as Promise<{
        ok: boolean;
      }>,
    focusAnnotation: (req) =>
      ipcRenderer.invoke("browser:focusAnnotation", req) as Promise<{
        ok: boolean;
      }>,
    captureCleanViewport: (req) =>
      ipcRenderer.invoke("browser:captureCleanViewport", req) as Promise<
        string | null
      >,
    openDevTools: (req) =>
      ipcRenderer.invoke("browser:openDevTools", req) as Promise<{
        ok: boolean;
      }>,
    clearData: (scope) =>
      ipcRenderer.invoke("browser:clearData", scope) as Promise<{
        ok: boolean;
      }>,
    getHistory: () =>
      ipcRenderer.invoke("browser:getHistory") as Promise<
        import("../shared/browser.js").BrowserHistoryEntry[]
      >,
    removeHistoryEntry: (url) =>
      ipcRenderer.invoke("browser:removeHistoryEntry", url) as Promise<
        import("../shared/browser.js").BrowserHistoryRemoveResult
      >,
    clearHistory: () =>
      ipcRenderer.invoke("browser:clearHistory") as Promise<
        import("../shared/browser.js").BrowserHistoryClearResult
      >,
    autofillLogin: (req) =>
      ipcRenderer.invoke("browser:autofillLogin", req) as Promise<{
        ok: boolean;
        error?: string;
        detail?: string;
      }>,
    onHistoryChanged: (handler) => {
      const listener = (
        _event: IpcRendererEvent,
        entries: import("../shared/browser.js").BrowserHistoryEntry[],
      ) => handler(entries);
      ipcRenderer.on("browser:historyChanged", listener);
      return () => {
        ipcRenderer.removeListener("browser:historyChanged", listener);
      };
    },
    onState: (handler) => {
      const listener = (
        _event: IpcRendererEvent,
        state: import("../shared/browser.js").BrowserSessionState,
      ) => handler(state);
      ipcRenderer.on("browser:state", listener);
      return () => {
        ipcRenderer.removeListener("browser:state", listener);
      };
    },
    onReveal: (handler) => {
      const listener = (
        _event: IpcRendererEvent,
        ev: import("../shared/browser.js").BrowserRevealEvent,
      ) => handler(ev);
      ipcRenderer.on("browser:reveal", listener);
      return () => {
        ipcRenderer.removeListener("browser:reveal", listener);
      };
    },
    onAnnotationEvent: (handler) => {
      const listener = (
        _event: IpcRendererEvent,
        ev: import("../shared/browser.js").BrowserAnnotationHostEvent,
      ) => handler(ev);
      ipcRenderer.on("browser:annotationEvent", listener);
      return () => {
        ipcRenderer.removeListener("browser:annotationEvent", listener);
      };
    },
  },
};

contextBridge.exposeInMainWorld("jellybot", bridge);
