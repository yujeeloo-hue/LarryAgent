import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  powerMonitor,
  safeStorage,
  session,
  shell,
} from "electron";
import { basename, dirname, extname, isAbsolute, join } from "node:path";
import { stopBackgroundExtractQueue } from "../memory/backgroundExtractQueue.js";
import { waitWithTimeout } from "../shared/asyncTimeout.js";
import { configureKnowledgeBase, knowledgeBase } from "../knowledge/store.js";
import { toKnowledgeDocView, type KnowledgeDocView } from "../knowledge/views.js";
import type { KnowledgeImportRequest, KnowledgeImportResult, KnowledgeListSnapshot } from "../knowledge/types.js";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  destroyResidentTray,
  notifyHiddenToTrayOnce,
  refreshResidentTrayMenu,
  setupResidentTray,
} from "./appTray.js";
import { MENUBAR_ACTION_CHANNEL, setupMenuBarBrandItem } from "./menuBarIcon.js";
import { setupUsagePopup } from "./usagePopup.js";
import type { TrayHostDeps } from "./usagePopup.js";
import { setupAppNotify, appNotify } from "./appNotify.js";
import { setNotifyToolPort } from "./notifyToolAccess.js";
import { BuiltInBrowserManager } from "./browser/manager.js";
import { registerBrowserIpcHandlers } from "./browser/ipc.js";
import { dispatchBrowserWebNotification } from "./browser/notificationCapture.js";
import { pluginRuntime } from "../plugins/runtime.js";
import {
  setBrowserSessionDestroyer,
  setBrowserToolPort,
} from "./browser/toolAccess.js";
import { setDesktopNotifySink } from "./desktopNotify.js";
import {
  registerPluginIpc,
  shutdownPluginsRuntime,
  startPluginsRuntime,
} from "./pluginIpc.js";
import {
  createHandoffLoginStore,
  createSafeStorageHandoffCipher,
  type HandoffLoginStore,
} from "./handoffLoginStore.js";
import type { HandoffPasswordSubmission } from "../shared/askUser.js";
import type { WorkspaceSessionPageRequest } from "../shared/workspaceSessionPages.js";
import type { AttachmentDraft, EnqueuePromptRequest } from "../agent/ipcTypes.js";
import { PASTED_IMAGES_DIR_NAME, savePastedImageBytes, toUint8Array } from "./pastedImages.js";
import { abortToolCall } from "../agent/toolCallAbort.js";
import { sessionForPresentation, sessionTailForPresentation, messageWindowForPresentation, subagentDetailForPresentation, messagesForPresentation } from "../session/presentation.js";
import { createRemoteBridge, ensureDeviceId, type RemoteCocoEngine } from "../remote/remoteBridge.js";
import { saveRemoteUploadFile } from "../remote/saveRemoteUpload.js";
import { compareVersions, createDesktopMaintenance } from "./desktopMaintenance.js";
import {
  exportSyncProvider,
  listSyncProviders,
  removeSyncProvider,
  removeSyncProviderById,
  upsertSyncProvider,
} from "../remote/providerSync.js";
import {
  exportSyncMcpServer,
  listSyncMcpServers,
  removeSyncMcpServer,
  upsertSyncMcpServer,
} from "../remote/mcpSync.js";
import {
  exportSyncSkill,
  listSyncSkills,
  removeSyncSkill,
  upsertSyncSkill,
} from "../remote/skillSync.js";
import {
  exportSyncObjectStorage,
  listSyncObjectStorage,
  removeSyncObjectStorage,
  upsertSyncObjectStorage,
} from "../remote/objectStorageSync.js";
import {
  exportSyncDecisionModel,
  listSyncDecisionModel,
  removeSyncDecisionModel,
  upsertSyncDecisionModel,
} from "../remote/decisionModelSync.js";
import {
  exportSyncImageGenProvider,
  listSyncImageGenProviders,
  removeSyncImageGenProvider,
  removeSyncImageGenProviderById,
  setActiveSyncImageGenProvider,
  upsertSyncImageGenProvider,
} from "../remote/imageGenSync.js";
import { addAgentStreamSink, removeAgentStreamSink } from "./sessionRuntime.js";
import { cancelWorkspaceTemplateInit } from "./workspaceInit.js";
import { isWorkspaceTemplateId, type WorkspaceTemplateId } from "../workspace/templates.js";
import { deleteApiKeyFromKeychain, readApiKeyFromKeychain } from "../llm/keychain.js";
import type { RemoteRelaySettings, WorkspaceSettings } from "../settings/types.js";
import os from "node:os";
import { LogBuffer } from "../logging/logBuffer.js";
import { installConsoleCapture } from "../logging/installConsoleCapture.js";
import {
  agentLogInfo,
  agentLogWarn,
  configureAgentLog,
  getAgentLogsDir,
  setFullLlmRequestLog,
  isFullLlmRequestLogEnabled,
} from "../logging/agentLog.js";
import type { LogEntry, ProcessMetrics } from "../logging/types.js";
import {
  dumpMemoryGraphs,
  formatDumpStamp,
  formatMemoryDumpLog,
  withHeapSnapshotExtension,
  type HeapDebugger,
  type RendererHeapTarget,
} from "./memoryDump.js";
import {
  getToolStatsDb,
  getToolStatsInvocation,
  getToolStatsSummary,
  getToolStatsDaily,
  isToolStatsEnabled,
  listToolStatsInvocations,
  resetToolStats,
  setToolStatsEnabled,
} from "../toolStats/index.js";
import { configureToolDocOverridesRoot } from "../toolDocOptimization/index.js";
import { registerCocoInternalToolDefinitions } from "../coco/toolDefinitions.js";
import {
  createToolDocOptimization,
  type ToolDocOptimizationService,
} from "./toolDocOptimization.js";
import {
  listLlmTimeline,
  subscribeLlmTimeline,
} from "../llm/llmTimeline/recorder.js";
import {
  clearLlmUsage,
  llmUsageSession,
  llmUsageSnapshot,
  subscribeLlmUsage,
} from "../llm/llmUsage/ledger.js";
import {
  configureCredentialsRoot,
  deleteApiKeyFromStore,
  hasApiKeyInStore,
  readApiKeyFromStore,
  writeApiKeyToStore,
} from "../llm/credentials.js";
import { getProviderBalance, getProviderUsage } from "./providerFunds.js";
import { llmEndpointKey } from "../llm/openaiCompatibleClient.js";
import { runInlineCompletion } from "../llm/runInlineCompletion.js";
import { geminiModelEndpoint, modelEndpoint, normalizeLlmProviderOptions, providerApiEndpoint, resolveLlmApiProtocol } from "../llm/apiProtocol.js";
import { reasoningScopeForClient } from "../llm/contextScope.js";
import { downloadResponseFile } from "../llm/adapters/responses/files.js";
import {
  findResponseFileReference,
  type ResponseFileDownloadRequest,
  type ResponseFileDownloadResult,
} from "../llm/adapters/responses/fileReferences.js";
import {
  hasUsableLlmProvider,
  isLocalLlmBaseUrl,
  probeLlmModels,
  type ProbeModelsResult,
} from "../llm/providerSetup.js";
import {
  defaultReasoningLevelFor,
  isReasoningEffort,
  reasoningLevelsFor,
  type ReasoningEffort,
} from "../llm/reasoningEffort.js";
import { checkLlmHealthGated } from "./llmHealthGate.js";
import { buildLlmRequestHeaders } from "../llm/requestHeaders.js";
import {
  installLlmUserAgent,
  LLM_USER_AGENT_APP_NAME,
} from "../llm/userAgent.js";
import {
  OBJECT_STORAGE_CREDENTIAL_ID,
  JEV_PROVIDER_ID,
  configurePromptDefaults,
  getPromptDefaults,
  normalizeObjectStorageConfig,
  readWorkspaceSettings,
  resolveActiveProvider,
  resolveJevProvider,
  withSettingsDefaults,
  patchWorkspaceSettings,
  DEFAULT_UPDATE_SERVER_URL,
  normalizeUpdateServerUrl,
  type ObjectStorageConfig,
} from "../settings/index.js";
import { setUiLanguage } from "../i18n/t.js";
import { installApplicationMenu } from "./applicationMenu.js";
import { resolveWindowBackground } from "./windowTheme.js";
import {
  S3Error,
  testConnection,
} from "../objectStorage/s3Client.js";
import type {
  McpServerConfig,
  ShellSafetyOptions,
  SkillConfig,
} from "../toolsConfig/index.js";
import { addNotificationListener } from "../events/notificationCenter.js";
import { attachNotificationCenterRendererBridge } from "../events/rendererBridge.js";
import {
  configureToolsConfigRoot,
  getToolsConfigCached,
  migrateToolsConfigFromSettings,
  patchToolsConfig,
  postToolsConfigChanged,
  readToolsConfig,
} from "../toolsConfig/index.js";
import {
  BUNDLE_FILE_EXTENSION,
  buildBackupBundle,
  openBackupPayload,
  payloadSections,
  readBackupHeader,
} from "../settings/backup/bundle.js";
import { collectBackup } from "../settings/backup/collectBackup.js";
import { applyBackup } from "../settings/backup/applyBackup.js";
import { loadShellSafetyConfig } from "../tools/policy/shellSafetyConfig.js";
import { configureApprovalPolicy } from "../tools/policy/approvalPolicy.js";
import { migrateLegacyCwdData } from "../session/db/migrateLegacy.js";
import { optimizeUserPromptOnce } from "../agent/sessionServices/optimizePrompt.js";
import { buildAttachmentDrafts } from "../tools/attachmentDrafts.js";
import {
  listToolCatalogGrouped,
  registerBuiltins,
  setToolCatalogPermission,
  setToolCatalogOffer,
  setToolCatalogDisplay,
  autoOrganizeToolOffers,
  getAllToolPermissionOverrides,
  loadToolPermissionOverrides,
  clearToolPermissionOverridesWithPrefix,
  clearToolOfferOverride,
  clearToolOfferOverridesWithPrefix,
  COMPUTER_USE_TOOL_NAMES,
  getAllToolOfferOverrides,
  getToolOfferAutoBaseline,
  loadToolOfferOverrides,
  loadToolOfferAutoBaseline,
  setComputerUseToolsIncluded,
  loadToolDisplayOverrides,
  listHiddenToolCards,
  isToolCardVisible,
  ALWAYS_VISIBLE_TOOLS,
  getAllToolDisplayOverrides,
  setToolDisplayOverride,
  clearToolDisplayOverride,
} from "../tools/index.js";
import type { PermissionLevel } from "../tools/types.js";
import {
  clearAllComputerShortcuts,
  getComputerUseAccelerationStatus,
  removeComputerShortcut,
  setComputerShortcutsEnabled,
} from "../tools/computerUse/shortcutStore.js";
import {
  mcpManager,
  configureMcpPersistence,
  mcpToolNamePrefixForServer,
} from "../mcp/index.js";
import { installUnrealEditorMcp } from "../unreal/editorInstall.js";
import { isUnrealEditorMcpConnected, onUnrealEditorBindingsChanged } from "../unreal/editorBinding.js";
import type { McpServerUpsertInput } from "../mcp/types.js";
import {
  skillManager,
  configureSkillPersistence,
  configureSkillsRoot,
} from "../skills/index.js";
import type {
  SkillInstallConflict,
  SkillInstallResult,
  SkillUpsertInput,
} from "../skills/types.js";
import {
  configureUserMemoryRoot,
  clearUserMemory,
  loadUserMemory,
  setUserMemoryProfile,
} from "../memory/index.js";
import type { UserMemorySnapshot } from "../memory/index.js";
import {
  configureAgentRulesRoot,
  loadAgentRules,
  saveAgentRules,
} from "../rules/index.js";
import type { AgentRulesSnapshot } from "../rules/index.js";
import {
  clearProjectMemory,
  loadProjectMemory,
  setProjectMemoryBody,
} from "../projectMemory/index.js";
import type { ProjectMemorySnapshot } from "../projectMemory/index.js";
import {
  installLocalFileProtocolHandler,
  registerLocalFileSchemePrivileged,
  setLocalFileDemoWorkspaceRootsResolver,
} from "./localFileProtocol.js";
import { installMcpAppProtocolHandler } from "./mcpAppProtocol.js";
import { cocoHomePath } from "./cocoHome.js";
import { registerTerminalIpc } from "./terminalIpc.js";
import { registerDevTaskIpc } from "./devTasks.js";
import { registerUnrealWorkspaceIpc } from "./unrealWorkspaceIpc.js";
import { configureMainWindowProvider, createDevTaskRunnerPort } from "./devTaskRunner.js";
import { configureDevTaskRunner } from "../tools/devTaskRunnerPort.js";
import { createWorkspaceManagerPort } from "./workspaceManagerToolPort.js";
import { configureWorkspaceManager } from "../tools/workspaceManagerPort.js";
import {
  registerDebugAdapterIpc,
  getDebugSessionManager,
  syncDebugSkipAsserts,
} from "./debugAdapterIpc.js";
import { createDebugToolPort, isSessionAwaitingDebugTool } from "./debugToolPort.js";
import {
  armBreakpointCallbackWatcher,
  formatBreakpointHit,
  unbindBreakpointCallbacksForOwner,
} from "./debugBreakpointCallback.js";
import {
  armStartCallbackWatcher,
  formatLifecycleNotice,
  unbindStartCallbacksForOwner,
} from "./debugLifecycleCallback.js";
import { registerDevModeReplyChannel } from "./devModeRequestBridge.js";
import { registerCollaborativeIpc } from "./collaborativeIpc.js";
import { configureDebugControl } from "../tools/debugControlPort.js";
import { configureComputerUseCache } from "../tools/computerUse/cache.js";
import {
  configureSkillRoutineCache,
  configureSkillRoutineTsc,
} from "../skillRoutines/config.js";
import { configureComputerUseJev } from "../tools/computerUse/jevAccess.js";
import { configureDecisionModel } from "../tools/decisionModel/access.js";
import { askDecision } from "../llm/decision/index.js";
import { configureComputerUseWindows } from "../tools/computerUse/windowAvoidance.js";
import { configureComputerUseSoundPublisher } from "../tools/computerUse/sound.js";
import { setPointerTakeoverEnabled } from "../tools/computerUse/takeover.js";
import {
  configureCursorOverlay,
  configureOverlayChannel,
  cursorOverlay,
  disposeCursorOverlay,
  disposeTipsOverlay,
  setCursorOverlayEnabled,
  setCursorOverlayTheme,
  DEFAULT_CURSOR_THEME,
} from "../tools/computerUse/cursorOverlay.js";
import { createComputerUseWindowHost } from "./computerUseWindowHost.js";
import { createElectronOverlayChannel } from "./computerUseOverlay/electronOverlayChannel.js";
import { fsmGraphViewForMode, fsmGraphViewFromConfig, parseFsmGraphMode } from "./fsmGraphView.js";
import {
  configureFsmGraphsRoot,
  createNewGraphRecord,
  createForkFromBuiltin,
  deleteFsmGraph,
  getFsmGraph,
  listActionCatalog,
  listBuiltinTemplates,
  listComposerGraphs,
  listComposerWorkflows,
  listFsmGraphs,
  saveFsmGraph,
  setFsmGraphEnabled,
  validateGraphConfig,
} from "../agent/fsm/graphLibrary/manager.js";
import { listGraphDrafts, getGraphDraft, saveGraphDraftFromEditor, discardGraphDraft } from "../agent/fsm/authoring/contexts.js";
import type { FsmEditorAiEditRequest } from "../agent/fsm/authoring/editorAiTypes.js";
import { analyzeGraph } from "../agent/fsm/authoring/diagnostics.js";
import { createFsmEditorAssistant } from "./fsmEditorAssistant.js";
import { registerSpeechTranscriptionIpc } from "./speechTranscription.js";
import {
  cleanupStorage,
  scanStorageUsage,
  type CleanupResult,
  type StorageUsage,
} from "./storageCleanup.js";
import { AcpAgentManager } from "../acp/manager.js";
import { isCliAgentId } from "../acp/types.js";
import { LarryMemoryMcpServer } from "../mcp/memoryServer/index.js";
import { createSessionStore, resolveClient } from "./sessionRuntime.js";
import {
  createSkillCuration,
  onSkillCurationProgress,
  type SkillCuration,
} from "./skillCuration.js";
import {
  autoResolvePendingSkillProposals,
  describeSkillProposal,
  listSkillProposals,
  resolveSkillProposal,
  setSkillAutoApprove,
} from "../skills/proposals.js";
import { getSkillUsageStats } from "../skills/usage.js";
import {
  listSkillRoutines as discoverSkillRoutines,
  loadRoutineCompileState,
  pruneRoutineCompileState,
  runSkillRoutineTests,
  saveRoutineCompileState,
} from "../skillRoutines/index.js";

let skillCuration: SkillCuration | null = null;
let toolDocOptimization: ToolDocOptimizationService | null = null;
let builtInBrowser: BuiltInBrowserManager | null = null;
let handoffLoginsRef: HandoffLoginStore | null = null;
let latestBrowserAutoSaveLogins = true;
let latestBrowserAppearance: { dark: boolean; accent: string } | null = null;
let sessionLookupForCuration: ((id: string) => import("../session/types.js").Session | undefined) | null = null;

function startSkillCuration(): void {
  if (skillCuration) return;
  const root = resolveAppDataRoot();
  skillCuration = createSkillCuration({
    skillsRoot: join(root, "skills"),
    // Core skills lifecycle/curation runs by default (decoupled from autoSkillSummarizeDefault).
    isEnabled: async () => true,
    resolveClient: () => resolveClient(root, "", undefined, { fallbackIfMissing: true }),
    getSession: (id) => sessionLookupForCuration?.(id),
  });
  skillCuration.start();
}

function startToolDocOptimization(): void {
  if (toolDocOptimization) return;
  const root = resolveAppDataRoot();
  toolDocOptimization = createToolDocOptimization({
    toolDocsRoot: join(root, "tool-docs"),
    getDb: () => getToolStatsDb(),
    isEnabled: async () => isToolStatsEnabled(),
    resolveClient: () => resolveClient(root, "", undefined, { fallbackIfMissing: true }),
  });
  toolDocOptimization.start();
}
import { configureHostAdapter } from "../host/adapter.js";
import { createDesktopHost } from "../host/desktop.js";
import { createCocoService } from "./cocoService.js";
import { formatStrictEventSummary } from "../coco/pluginSafety.js";
import { CocoStartup } from "../coco/startup.js";
import { retireLoopsDaemon } from "./loops/daemonControl.js";
import type { CocoCommand, CocoSettings } from "../coco/types.js";
import { cocoAvatarToPeerAvatar } from "../remote/cocoAvatars.js";
import { NetworkDevicesManager } from "../network/networkDevices.js";
import { convIdForPeer, PeerChannels } from "../network/peerChannels.js";
import type { PeerAvatar } from "../network/types.js";
import { CocoPeerBridge } from "../coco/peerBridge.js";
import { setLoopsToolPort } from "./loops/toolAccess.js";
import {
  createHooksService,
  isHookEventName,
  normalizeHookHandler,
  parseHooksFile,
  type HookTestRequest,
} from "../hooks/index.js";
import {
  abortMerge,
  backgroundFetch,
  fallbackCommitMessage,
  finishMerge,
  generateCommitMessage,
  getBranchInfo,
  getGitBehindCount,
  getPullPreview,
  pullLatest,
  pushToRemote,
  resolveMergeConflict,
  type BranchInfo,
  type CommitResult,
  type FinishMergeResult,
  type GitAbortMergeResult,
  type GitPullResult,
  type PathDiffStats,
  type PrepareCommitResult,
  type PullPreview,
  type ResolveConflictResult,
  type WorkingTreeChangesResult,
  type WorkingTreePathDiff,
  type WorkingTreeStats,
} from "../git/index.js";
import {
  collectCommitContext,
  commitPaths,
  getPathsDiffStats,
  getWorkingTreePathDiff,
  getWorkingTreeStats,
  listWorkingTreeChanges,
} from "../vcs/index.js";
import { resolveFooterVcsTargets } from "../vcs/footerTargets.js";
import { isSvnUpdateAvailable, resolveSvnConflict, startSvnUpdate } from "../svn/index.js";
import {
  resolveVcsAuthResponse,
  setVcsAuthBroadcastSink,
  type VcsAuthResponse,
} from "../vcs/vcsAuth.js";
import {
  filterExistingDirectoryPaths,
  filterExistingFilePaths,
  readTextFilePreview,
  type TextFilePreviewResult,
} from "./filePreview.js";
import {
  closeWorkspaceChangesWindow,
  openWorkspaceChangesWindow,
  type OpenWorkspaceChangesCheckpoint,
} from "./workspaceChangesWindow.js";
import {
  applyTurnCheckpoint,
  getTurnCheckpointConfig,
  getTurnCheckpointFileDiff,
  getTurnCheckpointSummary,
  listTurnCheckpointsForSession,
  turnCheckpointBlobRoot,
} from "../turnCheckpoints/index.js";
import type { TurnCheckpointApplyRequest } from "../shared/turnCheckpoints.js";
import { registerDirectoryHistoryIpc, sendDirectoryHistoryAuthRequest } from "./directoryHistoryWindow.js";
import { openFileReaderWindow } from "./fileReaderWindow.js";
import {
  cancelDevModeWalk,
  listDevModeDir,
  readFileForEditor,
  readProjectFile,
  resolveDevModeSourcePath,
  resolveUeEngineSourceRoot,
  searchDevModeFiles,
  startDevModeWatch,
  stopAllDevModeWatches,
  stopDevModeWatch,
  writeTextFileGuarded,
  type DevModeSearchOptions,
} from "./devModeFs.js";
import { listDevModeFileExtensions, mutateDevModeFiles, regenerateDevModeProjectFiles, unrealClassParents } from "./devModeFileOperations.js";
import { syncDevModeProjectFiles } from "./devModeProjectFileSync.js";
import { cancelDevModeTextSearch, startDevModeTextSearch } from "./devModeTextSearch.js";
import {
  DEVMODE_TEXT_SEARCH_CANCEL_CHANNEL,
  DEVMODE_TEXT_SEARCH_CHANNEL,
  DEVMODE_TEXT_SEARCH_CHUNK_CHANNEL,
  type DevModeTextSearchOptions,
} from "./devModeTextSearchTypes.js";
import { runDevModeExecutable } from "./devmodeRun.js";
import { CppSymbolIndexService } from "./cppSymbols/service.js";
import { ClangdService } from "./clangd/service.js";
import { registerClangdIpc } from "./clangd/clangdIpc.js";
import { LuaLanguageService } from "./luaLs/service.js";
import { findLuaServer } from "./luaLs/locate.js";
import { registerLuaLsIpc } from "./luaLs/luaLsIpc.js";
import { LANGUAGE_SERVER_PROGRESS_CHANNEL } from "./lsp/progressTypes.js";
import { TypeScriptLanguageService } from "./tsLs/service.js";
import { findTypeScriptServer } from "./tsLs/locate.js";
import { registerTsLsIpc } from "./tsLs/tsLsIpc.js";
import { CLANGD_PROGRESS_CHANNEL } from "./clangd/types.js";
import { configureSymbolIndexService } from "../tools/builtin/symbols.js";
import { configureClangdService } from "../tools/builtin/findCxxReferences.js";
import {
  CPP_SYMBOL_ADD_ROOT_CHANNEL,
  CPP_SYMBOL_COMPLETE_CHANNEL,
  CPP_SYMBOL_LOOKUP_CHANNEL,
  CPP_SYMBOL_PROGRESS_CHANNEL,
  CPP_SYMBOL_REMOVE_ROOT_CHANNEL,
  CPP_SYMBOL_ROOTS_CHANNEL,
  CPP_SYMBOL_SEARCH_CHANNEL,
  parseCompletionChain,
} from "./cppSymbols/types.js";
import {
  attachWindowControlsEvents,
  bringWindowToFront,
  focusWebContents,
  registerWindowControlsIpc,
  showWhenReady,
  WINDOW_CLOSE_REQUEST_CHANNEL,
} from "./windowControls.js";
import { classifyF12Shortcut } from "./f12Shortcut.js";
import {
  invalidateVcsStatusCache,
  registerVcsIpc,
  startVcsChangeWatch,
  stopVcsChangeWatch,
} from "./vcsStatus.js";
import { IS_WINDOWS } from "../platformCaps.js";
import { applyScrollbarPresentationSwitches } from "./scrollbarPresentation.js";
import { t } from "../i18n/t.js";

registerLocalFileSchemePrivileged();

applyScrollbarPresentationSwitches();

const mainLogBuffer = new LogBuffer(500);

function ignoreBrokenStdioPipe(): void {
  for (const stream of [process.stdout, process.stderr]) {
    stream.on("error", () => {
    });
  }
}

ignoreBrokenStdioPipe();

function broadcastDiagnosticLog(entry: LogEntry): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    const wc = win.webContents;
    if (wc.isDestroyed()) continue;
    try {
      wc.send("diagnostics:log", entry);
    } catch {
    }
  }
}

function readProcessMetrics(): ProcessMetrics {
  const metrics = app.getAppMetrics();
  let cpuPercent = 0;
  let workingSetKb = 0;
  for (const metric of metrics) {
    cpuPercent += metric.cpu.percentCPUUsage;
    workingSetKb += metric.memory.workingSetSize;
  }
  return {
    cpuPercent,
    memoryMB: workingSetKb / 1024,
  };
}


function resolveAppIconPath(): string | undefined {
  if (app.isPackaged && process.platform === "darwin") return undefined;
  const base = app.isPackaged
    ? process.resourcesPath
    : join(app.getAppPath(), "resources");
  return join(base, process.platform === "win32" ? "icon.ico" : "icon.png");
}

function resolvePromptsDir(): string {
  if (app.isPackaged) {
    return join(process.resourcesPath, "prompts");
  }
  return join(app.getAppPath(), "resources", "prompts");
}

function resolveAppDataRoot(): string {
  return app.getPath("userData");
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function buildSettingsSnapshot(appDataRoot: string) {
  const settings = await readWorkspaceSettings(appDataRoot);
  const resolved = withSettingsDefaults(settings);
  const apiKeyConfiguredByProviderId: Record<string, boolean> = {};
  await Promise.all(
    resolved.providers.map(async (provider) => {
      apiKeyConfiguredByProviderId[provider.id] = await hasApiKeyInStore(
        provider.id,
      );
    }),
  );
  await Promise.all(
    resolved.imageGenProviders.map(async (provider) => {
      apiKeyConfiguredByProviderId[provider.id] = await hasApiKeyInStore(
        provider.id,
      );
    }),
  );
  apiKeyConfiguredByProviderId[OBJECT_STORAGE_CREDENTIAL_ID] =
    await hasApiKeyInStore(OBJECT_STORAGE_CREDENTIAL_ID);
  apiKeyConfiguredByProviderId[JEV_PROVIDER_ID] =
    await hasApiKeyInStore(JEV_PROVIDER_ID);
  return {
    settings: resolved,
    promptDefaults: getPromptDefaults(),
    apiKeyConfiguredByProviderId,
    appVersion: app.getVersion(),
  };
}

let stopCppSymbolIndex: (() => void) | null = null;
let stopClangd: (() => void) | null = null;

function registerIpc(): () => void {
  registerTerminalIpc();
  registerDevTaskIpc();
  registerUnrealWorkspaceIpc();
  configureMainWindowProvider(() => mainWindow ?? null);
  configureDevTaskRunner(createDevTaskRunnerPort());
  registerDebugAdapterIpc();
  registerDevModeReplyChannel((channel, handler) => {
    ipcMain.on(channel, (event, payload) => handler(event.sender.id, payload));
  });
  configureDebugControl(createDebugToolPort());
  configureComputerUseWindows(createComputerUseWindowHost(() => mainWindow ?? null));
  configureComputerUseSoundPublisher((sound) => {
    const win = mainWindow;
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send("computer-use:sound", sound);
    }
  });
  if (IS_WINDOWS) configureOverlayChannel(createElectronOverlayChannel());
  configureCursorOverlay(null);
  ipcMain.on("appearance:report", (_event, raw: unknown) => {
    const payload = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const hex = (value: unknown, fallback: string) =>
      typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value) ? value.toLowerCase() : fallback;
    const dark = payload.dark !== false;
    const accent = hex(payload.accent, dark ? DEFAULT_CURSOR_THEME.accent : "#006bd6");
    const onAccent = hex(payload.onAccent, DEFAULT_CURSOR_THEME.onAccent);
    const hadPreviousAppearance = latestBrowserAppearance !== null;
    latestBrowserAppearance = { dark, accent };
    setCursorOverlayTheme({
      dark,
      accent,
      onAccent,
    });
    builtInBrowser?.setAppearance({ dark, accent });
    pluginRuntime.setEnvironment(
      {
        theme: dark ? "dark" : "light",
        accent,
        onAccent,
      },
      { emit: hadPreviousAppearance },
    );
  });
  registerSpeechTranscriptionIpc();
  const clangd = new ClangdService((event) =>
    broadcastToRenderer(CLANGD_PROGRESS_CHANNEL, event),
  );
  const languageServerBundle = {
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    devRoots: [app.getAppPath(), process.cwd()],
  };
  const broadcastLanguageServerProgress = (event: unknown) =>
    broadcastToRenderer(LANGUAGE_SERVER_PROGRESS_CHANNEL, event);
  const luaLs = new LuaLanguageService(
    () => findLuaServer(languageServerBundle),
    undefined,
    broadcastLanguageServerProgress,
  );
  const tsLs = new TypeScriptLanguageService(
    () => findTypeScriptServer(languageServerBundle),
    broadcastLanguageServerProgress,
  );
  stopClangd = () => {
    clangd.stop();
    luaLs.stop();
    tsLs.stop();
  };
  registerClangdIpc(clangd);
  registerLuaLsIpc(luaLs);
  registerTsLsIpc(tsLs);
  configureClangdService(clangd);
  registerWindowControlsIpc();
  registerVcsIpc({
    onTreeChanged: (root) => broadcastToRenderer("vcs:changed", { rootPath: root }),
  });
  const appDataRoot = resolveAppDataRoot();
  configureComputerUseCache(appDataRoot);
  configureSkillRoutineCache(appDataRoot);
  configureSkillRoutineTsc(() => findTypeScriptServer(languageServerBundle));
  const resolveJevClient = async () => {
    const provider = resolveJevProvider(await readWorkspaceSettings(appDataRoot));
    if (!provider) return null;
    const apiKey = await readApiKeyFromStore(JEV_PROVIDER_ID);
    return apiKey
      ? {
          baseUrl: provider.baseUrl,
          apiKey,
          model: provider.modelId,
          ...(provider.apiProtocol ? { apiProtocol: provider.apiProtocol } : {}),
        }
      : null;
  };
  configureComputerUseJev(resolveJevClient);
  configureDecisionModel(resolveJevClient);
  installLlmUserAgent(LLM_USER_AGENT_APP_NAME, app.getVersion());
  void readWorkspaceSettings(appDataRoot)
    .then((stored) => {
      const resolved = withSettingsDefaults(stored);
      setCursorOverlayEnabled(resolved.virtualCursorEnabled);
      setPointerTakeoverEnabled(resolved.pointerTakeoverEnabled);
      setComputerUseToolsIncluded(resolved.computerUseToolsIncluded);
      setComputerShortcutsEnabled(resolved.computerUseShortcutsEnabled);
      latestBrowserAutoSaveLogins = resolved.browserAutoSaveLogins;
      builtInBrowser?.setAutoSaveLogins(resolved.browserAutoSaveLogins);
      setUiLanguage(resolved.uiLanguage);
      pluginRuntime.setEnvironment(
        {
          language: resolved.uiLanguage,
          theme: resolved.themeId,
          ...(resolved.accentColor && /^#[0-9a-fA-F]{6}$/.test(resolved.accentColor)
            ? { accent: resolved.accentColor }
            : {}),
        },
        { emit: false },
      );
      installApplicationMenu();
      installLlmUserAgent(resolved.llmUserAgentName, app.getVersion());
      configureApprovalPolicy({
        autoDecide: resolved.autoDecideApprovals,
        strictness: resolved.autoDecideStrictness,
      });
      setSkillAutoApprove(resolved.autoApproveSkillUpdates);
    })
    .catch(() => setCursorOverlayEnabled(true));
  configurePromptDefaults(resolvePromptsDir());
  configureAgentLog(appDataRoot);
  migrateLegacyCwdData(appDataRoot, process.cwd());
  configureCredentialsRoot(appDataRoot);
  void deleteApiKeyFromStore("summary").catch(() => {});
  configureUserMemoryRoot(appDataRoot);
  void loadUserMemory();
  configureAgentRulesRoot(appDataRoot);
  void loadAgentRules();
  configureToolsConfigRoot(appDataRoot);
  configureHostAdapter(createDesktopHost());
  const notifyComputerLoginsChanged = (): void => {
    void builtInBrowser?.refreshSavedAccountsForAllTabs();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("settings:computerLoginsChanged");
    }
  };
  const handoffLogins = createHandoffLoginStore(
    appDataRoot,
    createSafeStorageHandoffCipher(safeStorage),
    { onChanged: notifyComputerLoginsChanged },
  );
  handoffLoginsRef = handoffLogins;
  let storeRefForMcp: ReturnType<typeof createSessionStore> | null = null;
  const memoryMcpServer = new LarryMemoryMcpServer({
    searchHistory: (query, workspacePath) => {
      const s = storeRefForMcp;
      if (!s) return [];
      return s
        .searchSessions(query)
        .filter((h) => !workspacePath || h.workspacePath.toLowerCase() === workspacePath.toLowerCase())
        .map((h) => ({
          sessionId: h.sessionId,
          title: h.sessionTitle,
          engine: s.getSessionSummary(h.sessionId)?.engine ?? "larry",
          updatedAt: h.updatedAt,
          snippet: h.preview,
        }));
    },
  });
  const acpManager = new AcpAgentManager({
    getSettings: async () =>
      withSettingsDefaults(await readWorkspaceSettings(appDataRoot)).cliAgents,
    getLarryWorkspaces: async () => storeRefForMcp?.listWorkspaces() ?? [],
    onDiagnostic: (agentId, rawLine) => {
      const line = rawLine.trim();
      if (!line) return;
      const clipped = line.length > 1_000 ? `${line.slice(0, 1_000)}…` : line;
      const isWarn =
        line.startsWith("[acp]") ||
        /\b(error|err|warn|warning|fatal|failed|timeout|panic|exception|unauthenticated)\b/i.test(
          line,
        );
      if (isWarn) {
        agentLogWarn("acp.cli.stderr", { agentId, line: clipped });
      } else {
        agentLogInfo("acp.cli.stderr", { agentId, line: clipped });
      }
    },
  });
  const store = createSessionStore(appDataRoot, {
    handoffLogins,
    acpManager,
    getAcpMemoryMcpServers: async (cwd, runtime) => {
      const settings = withSettingsDefaults(await readWorkspaceSettings(appDataRoot));
      if (!settings.cliAgents.memoryMcpEnabled) return [];
      return memoryMcpServer.buildAcpMcpServerConfig(cwd, runtime);
    },
  });
  storeRefForMcp = store;
  app.once("before-quit", () => {
    for (const [label, fn] of [
      ["shutdownBackgroundTasks", () => store.shutdownBackgroundTasks()],
      ["acpManager.disposeAll", () => { void acpManager.disposeAll(); }],
      ["memoryMcpServer.close", () => { void memoryMcpServer.close(); }],
      ["shutdownPluginsRuntime", () => { void shutdownPluginsRuntime(); }],
      ["skillPostTurnPipeline.stop", () => store.skillPostTurnPipeline.stop()],
    ] as const) {
      try {
        fn();
      } catch (err) {
        console.error(`[quit] ${label} failed`, err);
      }
    }
  });
  sessionLookupForCuration = (id) => store.getSession(id) ?? undefined;
  configureWorkspaceManager(createWorkspaceManagerPort(store));
  const resumeSessionWith = (sessionId: string, userText: string): void => {
    const live = store.getSession(sessionId);
    if (!live) return;
    try {
      if (live.status === "running") {
        store.enqueuePrompt({ sessionId, userText, mode: "interrupt" });
      } else {
        // Callback turns never escalate permissions: the session keeps whatever
        // the user granted; debug_inspect / debug_step need no approval anyway.
        void store
          .startTurn({ sessionId, userText, fullPermissions: false })
          .catch(() => {});
      }
    } catch {
    }
  };
  const debugManager = getDebugSessionManager();
  if (debugManager) {
    armBreakpointCallbackWatcher({
      manager: debugManager,
      isSessionAwaitingDebugTool,
      notify: ({ sessionId, hit, disarmed }) => {
        resumeSessionWith(sessionId, formatBreakpointHit(hit, { disarmed }));
      },
    });
    armStartCallbackWatcher({
      manager: debugManager,
      isSessionAwaitingDebugTool,
      notify: ({ sessionId, notice, disarmed }) => {
        resumeSessionWith(sessionId, formatLifecycleNotice(notice, { disarmed }));
      },
    });
  }
  registerCollaborativeIpc(appDataRoot, workspace => resolveLlmClientForWorkspace(workspace), workspace => {
    const normalize = (path: string): string => {
      const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "");
      return process.platform === "win32" ? normalized.toLowerCase() : normalized;
    };
    return store.listWorkspaces().find(item => normalize(item.path) === normalize(workspace))?.id;
  });

  const REMOTE_RELAY_CREDENTIAL_ID = "remote-relay";
  const broadcastToRenderer = (
    channel: string,
    payload: unknown,
    options?: { exceptWebContentsId?: number },
  ): void => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (options?.exceptWebContentsId === win.webContents.id) continue;
      win.webContents.send(channel, payload);
    }
  };
  attachNotificationCenterRendererBridge((payload) =>
    broadcastToRenderer("nc:event", payload),
  );
  ipcMain.handle("unreal:editorMcpConnected", (_event, workspaceId: unknown) => {
    if (typeof workspaceId !== "string") return false;
    const workspace = store.listWorkspaces().find((item) => item.id === workspaceId);
    return workspace ? isUnrealEditorMcpConnected(workspace.path) : false;
  });
  onUnrealEditorBindingsChanged(() => {
    broadcastToRenderer("unreal:editorMcpChanged", undefined);
  });
  onSkillCurationProgress((progress) => {
    broadcastToRenderer("skills:curationProgress", progress);
  });
  const cppSymbols = new CppSymbolIndexService((event) =>
    broadcastToRenderer(CPP_SYMBOL_PROGRESS_CHANNEL, event),
  );
  stopCppSymbolIndex = () => cppSymbols.stop();
  configureSymbolIndexService(cppSymbols);
  setVcsAuthBroadcastSink((payload) => {
    if (!sendDirectoryHistoryAuthRequest(payload)) broadcastToRenderer("vcs:authRequest", payload);
  });
  const readRemoteSettings = async (): Promise<RemoteRelaySettings> => {
    const settings = (await readWorkspaceSettings(appDataRoot)) ?? ({} as WorkspaceSettings);
    const remote = settings.remote;
    return {
      enabled: remote?.enabled ?? false,
      serverUrl: remote?.serverUrl?.trim() ?? "",
      deviceId: ensureDeviceId(remote?.deviceId),
      deviceName: remote?.deviceName?.trim() || os.hostname(),
      mode: remote?.mode === "full" ? "full" : "readonly",
      pushActivity: remote?.pushActivity ?? "all",
      memorySync: remote?.memorySync ?? {
        enabled: false,
        sessionArchive: false,
        projectDocs: false,
      },
      ...(remote?.network
        ? {
            network: {
              enabled: remote.network.enabled === true,
              blocked: Array.isArray(remote.network.blocked)
                ? remote.network.blocked.filter((id): id is string => typeof id === "string")
                : [],
            },
          }
        : {}),
    };
  };
  let remoteSettingsCache: RemoteRelaySettings = {
    enabled: false,
    serverUrl: "",
    deviceId: "",
    deviceName: os.hostname(),
    mode: "readonly",
    pushActivity: "all",
  };
  let remoteBridgeRef: { pushMaintenanceState(state: never): void } | null = null;
  let updateCheckCache: { at: number; serverUrl: string; entry: { version: string; url: string; sha256?: string } | null; upToDate: boolean } | null = null;
  const readUpdateServerUrl = async (): Promise<string> =>
    withSettingsDefaults(await readWorkspaceSettings(appDataRoot)).updateServerUrl;
  const saveUpdateServerUrl = async (raw: unknown): Promise<string> => {
    const serverUrl = normalizeUpdateServerUrl(raw ?? "");
    await patchWorkspaceSettings(appDataRoot, { updateServerUrl: serverUrl });
    updateCheckCache = null;
    return serverUrl;
  };
  const desktopMaintenance = createDesktopMaintenance({
    dataDir: resolveAppDataRoot(),
    appVersion: () => app.getVersion(),
    execPath: () => process.execPath,
    platform: process.platform,
    arch: process.arch,
    isBusy: () => {
      try {
        return store.listSessions().filter((session) => session.status === "running").length;
      } catch {
        return 0;
      }
    },
    relaunch: () => app.relaunch(),
    exit: () => {
      try { cocoStartup.stop(); coco.stop(); } catch {  }
      app.exit(0);
    },
    onStateChange: (state) => {
      broadcastToRenderer("update:state", state);
      try {
        remoteBridgeRef?.pushMaintenanceState(state as never);
      } catch {
      }
    },
  });
  let cocoRef: RemoteCocoEngine | null = null;
  let cocoCommandRef: ((command: CocoCommand) => unknown) | null = null;
  let cocoCanWakeRef: (() => { ok: true } | { ok: false; error: string }) | null = null;
  let cocoNoticeRef: ((id: string, text: string) => void) | null = null;
  let getSelfAvatarRef: () => PeerAvatar | undefined = () => undefined;
  let remoteBridgeStatusRef: () => string = () => "stopped";
  const networkManager = new NetworkDevicesManager({
    isEnabled: () => remoteSettingsCache.network?.enabled === true,
    isRelayEnabled: () => remoteSettingsCache.enabled,
    isRelayConnected: () => remoteBridgeStatusRef() === "connected",
    onChanged: () => broadcastToRenderer("network:changed", null),
  });
  const syncNetworkFromSettings = (cfg: RemoteRelaySettings): void => {
    networkManager.setSelf({ deviceId: cfg.deviceId, name: cfg.deviceName });
    networkManager.setBlocked(cfg.network?.blocked ?? []);
    if (cfg.network?.enabled !== true) networkManager.reset();
  };
  syncNetworkFromSettings(remoteSettingsCache);
  const peerChannels = new PeerChannels();
  let peerBridgeRef: CocoPeerBridge | null = null;
  const remoteBridge = createRemoteBridge({
    store,
    getSettings: () => remoteSettingsCache,
    getApiKey: () => readApiKeyFromStore(REMOTE_RELAY_CREDENTIAL_ID),
    appVersion: () => app.getVersion(),
    platform: () => `${process.platform} ${os.arch()}`,
    getDeviceAvatar: () => getSelfAvatarRef(),
    listHiddenToolCards: () => listHiddenToolCards(),
    deviceMaintenance: desktopMaintenance,
    getUpdateServerUrl: readUpdateServerUrl,
    setUpdateServerUrl: saveUpdateServerUrl,
    deviceCaps: ["maintenance", "coco"],
    acpManager,
    getCoco: () => cocoRef,
    network: {
      onPeers: frame => networkManager.onPeersFrame(frame),
      onSelfKeyId: keyId => networkManager.setKeyId(keyId),
      onMessage: async payload => peerBridgeRef?.handleInbound(payload as never) ?? { accepted: false, error: "network disabled" },
      onEvent: frame => peerBridgeRef?.handleEvent(frame as never),
      onDisconnected: () => networkManager.markAllOffline(),
    },
    getComposerSnapshot: async () => {
      const settings = withSettingsDefaults(
        (await readWorkspaceSettings(resolveAppDataRoot())) ?? ({} as WorkspaceSettings),
      );
      const active = resolveActiveProvider(settings);
      const workflows = await listComposerWorkflows().catch(() => []);
      return {
        providers: settings.providers.map((p) => ({
          id: p.id,
          name: p.name,
          modelId: p.modelId,
          reasoningLevels: [...reasoningLevelsFor(p.baseUrl, p.modelId)],
          reasoningDefaultLevel: defaultReasoningLevelFor(p.baseUrl, p.modelId),
        })),
        activeProviderId: active.id,
        composerInfinite: settings.composerInfinite === true,
        reasoningEffort: settings.reasoningEffort,
        contextLimitTokens: settings.contextLimitTokens,
        workflows,
      };
    },
    providerSync: {
      list: () => listSyncProviders(resolveAppDataRoot()),
      exportOne: (providerId) => exportSyncProvider(resolveAppDataRoot(), providerId),
      upsert: (transfer) => upsertSyncProvider(resolveAppDataRoot(), transfer),
      remove: (baseUrl, modelId) => removeSyncProvider(resolveAppDataRoot(), baseUrl, modelId),
      removeById: (providerId) => removeSyncProviderById(resolveAppDataRoot(), providerId),
    },
    mcpSync: {
      list: listSyncMcpServers,
      exportOne: exportSyncMcpServer,
      upsert: upsertSyncMcpServer,
      remove: removeSyncMcpServer,
    },
    skillSync: {
      list: listSyncSkills,
      exportOne: exportSyncSkill,
      upsert: upsertSyncSkill,
      remove: removeSyncSkill,
    },
    objectStorageSync: {
      list: () => listSyncObjectStorage(resolveAppDataRoot()),
      exportOne: () => exportSyncObjectStorage(resolveAppDataRoot()),
      upsert: (transfer) => upsertSyncObjectStorage(resolveAppDataRoot(), transfer),
      remove: () => removeSyncObjectStorage(resolveAppDataRoot()),
    },
    decisionModelSync: {
      list: () => listSyncDecisionModel(resolveAppDataRoot()),
      exportOne: () => exportSyncDecisionModel(resolveAppDataRoot()),
      upsert: (transfer) => upsertSyncDecisionModel(resolveAppDataRoot(), transfer),
      remove: () => removeSyncDecisionModel(resolveAppDataRoot()),
    },
    imageGenSync: {
      list: () => listSyncImageGenProviders(resolveAppDataRoot()),
      exportOne: (providerId) => exportSyncImageGenProvider(resolveAppDataRoot(), providerId),
      upsert: (transfer) => upsertSyncImageGenProvider(resolveAppDataRoot(), transfer),
      setActive: (providerId) => setActiveSyncImageGenProvider(resolveAppDataRoot(), providerId),
      remove: (baseUrl, modelId) => removeSyncImageGenProvider(resolveAppDataRoot(), baseUrl, modelId),
      removeById: (providerId) => removeSyncImageGenProviderById(resolveAppDataRoot(), providerId),
    },
    saveRemoteUpload: ({ name, mimeType, contentBase64 }) =>
      saveRemoteUploadFile({ dir: remoteUploadDir(), name, mimeType, contentBase64 }),
    remoteUploadDir,
    readTextFilePreview,
    filterExistingFiles: filterExistingFilePaths,
    getPathsDiffStats,
    events: {
      onStatusChange: (status, detail) => {
        broadcastToRenderer("remote:status", { status, detail });
        broadcastToRenderer("network:changed", null);
      },
      onActivity: (() => {
        let last = 0;
        return () => {
          const now = Date.now();
          if (now - last < 60) return;
          last = now;
          broadcastToRenderer("remote:activity", {});
        };
      })(),
      onProvidersChanged: (options) => {
        broadcastToRenderer("llm:providersChanged", {}, options);
      },
      onObjectStorageChanged: () => {
        broadcastToRenderer("objectStorage:changed", {});
      },
      onDecisionModelChanged: () => {
        broadcastToRenderer("decisionModel:changed", {});
      },
      onImageGenProvidersChanged: () => {
        broadcastToRenderer("imageGen:providersChanged", {});
      },
    },
  });
  remoteBridgeStatusRef = () => remoteBridge.status();
  remoteBridgeRef = remoteBridge as unknown as { pushMaintenanceState(state: never): void };
  const peerBridge = new CocoPeerBridge({
    manager: networkManager,
    channels: peerChannels,
    send: (target, kind, text, convId) => remoteBridge.requestPeer(target, kind, text, convId),
    sendEvent: (target, event) => remoteBridge.sendPeerEvent(target, event),
    canWake: () => cocoCanWakeRef?.() ?? { ok: false, error: "CoCo is not ready yet." },
    wake: command => {
      if (!cocoCommandRef) throw new Error("CoCo is not ready yet.");
      cocoCommandRef(command);
    },
    onPeerReply: reply => {
      const body = reply.text.trim() || (reply.phase === "failed" ? "Peer request failed." : "Done.");
      if (cocoCommandRef) {
        try {
          cocoCommandRef({
            type: "peerInbound",
            shortId: reply.shortId,
            fromName: reply.fromName,
            fromDeviceId: reply.fromDeviceId,
            senderRole: "coco",
            senderName: "CoCo",
            targetRole: "user",
            hop: 1,
            inReplyTo: reply.messageId,
            kind: "chat",
            text: reply.phase === "failed" ? `Request failed: ${body}` : body,
            convId: convIdForPeer(reply.shortId),
            messageId: `evt-${reply.messageId}-${reply.phase}`,
          });
          return;
        } catch {
        }
      }
      const prefix = reply.phase === "failed"
        ? `[peer ${reply.fromName} (${reply.shortId}) · failed]`
        : `[peer ${reply.fromName} (${reply.shortId}) · reply]`;
      cocoNoticeRef?.(`peer-reply-${reply.messageId}-${reply.phase}`, `${prefix} ${body}`);
    },
    onChanged: () => broadcastToRenderer("network:changed", null),
  });
  peerBridgeRef = peerBridge;
  const remoteStreamSink = (payload: { sessionId: string; event: unknown }) => {
    remoteBridge.handleStreamEvent(payload);
  };
  addAgentStreamSink(remoteStreamSink);
  void desktopMaintenance.reconcile().finally(() => {
    void startRemoteBridgeBoot();
  });
  async function startRemoteBridgeBoot(): Promise<void> {
    remoteSettingsCache = await readRemoteSettings();
    syncNetworkFromSettings(remoteSettingsCache);
    if (!(await hasApiKeyInStore(REMOTE_RELAY_CREDENTIAL_ID))) {
      const legacy = await readApiKeyFromKeychain(REMOTE_RELAY_CREDENTIAL_ID);
      if (legacy) {
        await writeApiKeyToStore(legacy, REMOTE_RELAY_CREDENTIAL_ID);
        await deleteApiKeyFromKeychain(REMOTE_RELAY_CREDENTIAL_ID).catch(() => {});
      }
    }
    if (!remoteSettingsCache.deviceId) return;
    const persisted = ((await readWorkspaceSettings(appDataRoot)) ?? {}).remote;
    if (!persisted || persisted.deviceId !== remoteSettingsCache.deviceId) {
      await patchWorkspaceSettings(appDataRoot, { remote: { ...remoteSettingsCache } });
    }
    if (remoteSettingsCache.enabled) void remoteBridge.start();
  }
  app.once("before-quit", () => {
    for (const [label, fn] of [
      ["removeAgentStreamSink", () => removeAgentStreamSink(remoteStreamSink)],
      ["remoteBridge.stop", () => remoteBridge.stop()],
      ["memorySync.stop", () => store.memorySync.stop()],
    ] as const) {
      try {
        fn();
      } catch (err) {
        console.error(`[quit] ${label} failed`, err);
      }
    }
  });

  ipcMain.handle("remote:getConfig", async () => {
    const cfg = await readRemoteSettings();
    remoteSettingsCache = cfg;
    return { config: cfg, hasKey: await hasApiKeyInStore(REMOTE_RELAY_CREDENTIAL_ID) };
  });

  const UPDATE_CHECK_TTL_MS = 5 * 60_000;
  type UpdateCheckEntry = { version: string; url: string; sha256?: string };
  const messageOf = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);
  const fetchUpdateEntry = async (
    force: boolean,
  ): Promise<{
    serverUrl: string;
    entry: UpdateCheckEntry | null;
    checkedAt: number;
    currentVersion: string;
    upToDate: boolean;
  }> => {
    const serverUrl = await readUpdateServerUrl();
    const currentVersion = app.getVersion();
    const upToDated = (entry: UpdateCheckEntry | null): boolean =>
      !entry || compareVersions(entry.version, currentVersion) <= 0;
    if (
      !force &&
      updateCheckCache &&
      updateCheckCache.serverUrl === serverUrl &&
      Date.now() - updateCheckCache.at < UPDATE_CHECK_TTL_MS
    ) {
      const { entry, at } = updateCheckCache;
      return { serverUrl, entry, checkedAt: at, currentVersion, upToDate: upToDated(entry) };
    }
    const entry = (await desktopMaintenance.checkUpdate(serverUrl)) as UpdateCheckEntry | null;
    updateCheckCache = { at: Date.now(), serverUrl, entry, upToDate: upToDated(entry) };
    return {
      serverUrl,
      entry,
      checkedAt: updateCheckCache.at,
      currentVersion,
      upToDate: updateCheckCache.upToDate,
    };
  };
  ipcMain.handle("update:getState", async () => {
    const serverUrl = await readUpdateServerUrl();
    return {
      currentVersion: app.getVersion(),
      platform: `${process.platform} ${os.arch()}`,
      serverUrl,
      defaultServerUrl: DEFAULT_UPDATE_SERVER_URL,
      maintenance: desktopMaintenance.currentState(),
      check: updateCheckCache?.serverUrl === serverUrl
        ? { at: updateCheckCache.at, entry: updateCheckCache.entry, upToDate: updateCheckCache.upToDate }
        : null,
    };
  });
  ipcMain.handle("update:setConfig", async (_event, input: unknown) => {
    const raw =
      input && typeof input === "object"
        ? (input as { serverUrl?: unknown }).serverUrl
        : undefined;
    try {
      const serverUrl = await saveUpdateServerUrl(raw ?? "");
      return { ok: true, serverUrl, defaultServerUrl: DEFAULT_UPDATE_SERVER_URL };
    } catch (error) {
      return { ok: false, error: messageOf(error) };
    }
  });
  ipcMain.handle("update:check", async (_event, input: unknown) => {
    const force = (input as { force?: boolean } | undefined)?.force !== false;
    try {
      return { ok: true, ...(await fetchUpdateEntry(force)) };
    } catch (error) {
      return { ok: false, error: messageOf(error) };
    }
  });
  ipcMain.handle("update:run", async () => {
    try {
      const { entry } = await fetchUpdateEntry(false);
      if (!entry) return { ok: false, error: "no release channel exists for this platform" };
      if (!/^https:\/\//i.test(entry.url)) {
        return { ok: false, error: "update package URL must use https://" };
      }
      if (compareVersions(entry.version, app.getVersion()) <= 0) {
        return { ok: false, error: "this app is already on the newest release" };
      }
      const queued = await desktopMaintenance.update({
        source: entry.url,
        ...(entry.sha256 ? { sha256: entry.sha256 } : {}),
        version: entry.version,
      });
      return { ok: true, queued };
    } catch (error) {
      return { ok: false, error: messageOf(error) };
    }
  });

  ipcMain.handle(
    "remote:setConfig",
    async (_event, patch: Record<string, unknown>) => {
      const current = await readRemoteSettings();
      const patchMemorySync = (patch: Record<string, unknown>) => {
        const ms = patch.memorySync;
        if (typeof ms !== "object" || ms === null) return current.memorySync;
        const m = ms as Record<string, unknown>;
        const prev = current.memorySync ?? { enabled: false, sessionArchive: false, projectDocs: false };
        return {
          enabled: typeof m.enabled === "boolean" ? m.enabled : prev.enabled,
          sessionArchive: typeof m.sessionArchive === "boolean" ? m.sessionArchive : prev.sessionArchive,
          projectDocs: typeof m.projectDocs === "boolean" ? m.projectDocs : prev.projectDocs,
        };
      };
      const next: RemoteRelaySettings = {
        enabled: typeof patch.enabled === "boolean" ? patch.enabled : current.enabled,
        serverUrl: typeof patch.serverUrl === "string" && patch.serverUrl.trim() ? patch.serverUrl.trim() : current.serverUrl,
        deviceId: current.deviceId,
        deviceName: typeof patch.deviceName === "string" ? patch.deviceName.trim() || current.deviceName : current.deviceName,
        mode: patch.mode === "full" || patch.mode === "readonly" ? patch.mode : current.mode,
        pushActivity:
          patch.pushActivity === "all" || patch.pushActivity === "active" || patch.pushActivity === "off"
            ? patch.pushActivity
            : current.pushActivity,
        memorySync: patchMemorySync(patch),
        ...(current.network ? { network: current.network } : {}),
      };
      await patchWorkspaceSettings(appDataRoot, { remote: next });
      remoteSettingsCache = next;
      syncNetworkFromSettings(next);
      if (next.enabled) await remoteBridge.reconfigure();
      else remoteBridge.stop();
      return { config: next };
    },
  );

  ipcMain.handle("remote:regenerateDeviceId", async () => {
    const current = await readRemoteSettings();
    const next: RemoteRelaySettings = { ...current, deviceId: ensureDeviceId(undefined) };
    await patchWorkspaceSettings(appDataRoot, { remote: next });
    remoteSettingsCache = next;
    syncNetworkFromSettings(next);
    if (next.enabled) await remoteBridge.reconfigure();
    return { config: next };
  });

  ipcMain.handle("remote:saveKey", async (_event, key: unknown) => {
    if (typeof key !== "string" || !key.trim()) return { ok: false, error: "empty key" };
    await writeApiKeyToStore(key.trim(), REMOTE_RELAY_CREDENTIAL_ID);
    if (remoteSettingsCache.enabled) await remoteBridge.reconfigure();
    return { ok: true };
  });

  ipcMain.handle("remote:getStatus", () => ({
    status: remoteBridge.status(),
  }));

  const saveNetworkSettings = async (
    mutate: (network: { enabled: boolean; blocked: string[] }) => { enabled: boolean; blocked: string[] },
  ) => {
    const current = await readRemoteSettings();
    const prevEnabled = current.network?.enabled === true;
    const network = mutate(current.network ?? { enabled: false, blocked: [] });
    const next: RemoteRelaySettings = { ...current, network };
    await patchWorkspaceSettings(appDataRoot, { remote: next });
    remoteSettingsCache = next;
    networkManager.setBlocked(network.blocked);
    if (!network.enabled) networkManager.reset();
    if (next.enabled && prevEnabled !== network.enabled) await remoteBridge.reconfigure();
    broadcastToRenderer("network:changed", null);
    return networkManager.snapshot();
  };

  ipcMain.handle("network:snapshot", () => networkManager.snapshot());

  ipcMain.handle("network:setEnabled", (_event, enabled: unknown) =>
    saveNetworkSettings(network => ({ ...network, enabled: enabled === true })));

  ipcMain.handle("network:setBlocked", async (_event, request: { shortId?: unknown; blocked?: unknown }) => {
    const shortId = typeof request?.shortId === "string" ? request.shortId : "";
    if (!shortId) throw new Error("Missing device short id");
    const resolved = networkManager.resolve(shortId);
    if (!resolved.ok) throw new Error(resolved.error);
    const deviceId = resolved.peer.deviceId;
    return saveNetworkSettings(network => ({
      ...network,
      blocked: request.blocked === true
        ? [...new Set([...network.blocked, deviceId])]
        : network.blocked.filter(id => id !== deviceId),
    }));
  });

  ipcMain.handle("memorySync:syncNow", async () => {
    const outcome = await store.memorySync.syncOnce("manual");
    return { outcome, status: store.memorySync.status() };
  });
  ipcMain.handle("memorySync:fullResync", async () => {
    const outcome = await store.memorySync.fullResync();
    return { outcome, status: store.memorySync.status() };
  });
  ipcMain.handle("memorySync:getStatus", () => ({
    status: store.memorySync.status(),
  }));

  app.once("before-quit", () => {
    try {
      store.persistRunningSessionsOnQuit();
    } catch (err) {
      console.error("[quit] persistRunningSessionsOnQuit failed", err);
    }
  });
  setLoopsToolPort(null);
  const pendingCocoPluginConfirms = new Map<string, (approved: boolean) => void>();
  const coco = createCocoService(appDataRoot, store, (title, body) => appNotify({ title, body, inbox: true }), undefined, {
    onActivity: activity => broadcastToRenderer("coco:activity", activity),
    onChanged: () => broadcastToRenderer("coco:changed", null),
    network: {
      enabled: () => remoteSettingsCache.enabled && remoteSettingsCache.network?.enabled === true,
      self: () => networkManager.getSelf(),
      send: (peer, kind, text, meta) => peerBridge.sendMessage(peer, kind, text, meta),
      peers: () => networkManager.resolveForAgent(),
    },
    peerInboundDone: outcome => peerBridge.finishInbound(outcome),
    confirmPluginWakeEvent: async ({ pluginDir, pluginDisplayName, events }) => {
      const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
      if (!win || win.webContents.isDestroyed() || win.webContents.isLoadingMainFrame()) {
        return false;
      }
      const { summary, detail } = formatStrictEventSummary(pluginDisplayName, events);
      const requestId = randomUUID();
      const releaseNativeViews = builtInBrowser?.suspendNativeViews() ?? (() => {});
      try {
        if (win.isMinimized()) win.restore();
        if (!win.isVisible()) win.show();
        win.focus();
        return await new Promise<boolean>((resolve) => {
          let settled = false;
          const finish = (approved: boolean): void => {
            if (settled) return;
            settled = true;
            pendingCocoPluginConfirms.delete(requestId);
            win.off("closed", onAbort);
            if (!win.webContents.isDestroyed()) {
              win.webContents.off("destroyed", onAbort);
              win.webContents.off("did-start-navigation", onNavigate);
            }
            resolve(approved);
          };
          const onAbort = (): void => finish(false);
          const onNavigate = (
            _ev: unknown,
            _url: string,
            _isInPlace: boolean,
            isMainFrame: boolean,
          ): void => {
            if (isMainFrame) finish(false);
          };
          pendingCocoPluginConfirms.set(requestId, finish);
          win.once("closed", onAbort);
          win.webContents.once("destroyed", onAbort);
          win.webContents.on("did-start-navigation", onNavigate);
          try {
            win.webContents.send("coco:pluginConfirmRequest", {
              requestId,
              pluginDir,
              pluginDisplayName,
              summary,
              detail,
              eventCount: events.length,
            });
          } catch {
            finish(false);
          }
        });
      } finally {
        releaseNativeViews();
      }
    },
  });
  cocoCommandRef = command => coco.engine.command(command);
  cocoCanWakeRef = () => {
    if (!coco.engine.ownsExecution()) return { ok: false, error: "CoCo is initializing or stopping." };
    if (!coco.engine.settings().enabled) return { ok: false, error: "Enable CoCo before peer messages are processed." };
    return { ok: true };
  };
  cocoNoticeRef = (id, text) => coco.notice(id, text);
  registerPluginIpc({
    appDataRoot,
    store,
    getMainWindow: () => mainWindow ?? null,
    getBuiltInBrowser: () => builtInBrowser,
    getUpdateServerUrl: readUpdateServerUrl,
    broadcast: (channel, payload) => broadcastToRenderer(channel, payload),
    resumeSessionWith,
    cocoNotice: (id, text) => cocoNoticeRef?.(id, text),
    emitCocoEvent: event => coco.emitPluginEvent(event),
  });
  getSelfAvatarRef = () => cocoAvatarToPeerAvatar(coco.profileAvatar());
  networkManager.setSelfAvatar(getSelfAvatarRef());
  remoteBridge.pushAvatar(getSelfAvatarRef());
  ipcMain.handle("coco:snapshot", () => coco.snapshotWithProfile());
  ipcMain.handle("coco:readProfile", () => coco.readProfile());
  ipcMain.handle("coco:saveProfile", async (_event, input: unknown) => {
    const snapshot = await coco.saveProfile(input);
    const avatar = getSelfAvatarRef();
    networkManager.setSelfAvatar(avatar);
    remoteBridge.pushAvatar(avatar);
    return snapshot;
  });
  ipcMain.handle("coco:workResults", (_event, workId: string) => coco.workResults(workId));
  ipcMain.handle("coco:readTeammateMemory", (_event, memberId: unknown) => {
    if (typeof memberId !== "string" || !memberId.trim()) throw new Error("Missing teammate id");
    return coco.readTeammateMemory(memberId);
  });
  ipcMain.handle("coco:readTeammateAgentPrompt", (_event, memberId?: unknown) => {
    if (memberId !== undefined && (typeof memberId !== "string" || !memberId.trim())) {
      throw new Error("Invalid teammate id");
    }
    return coco.readTeammateAgentPrompt(typeof memberId === "string" ? memberId : undefined);
  });
  ipcMain.handle("coco:activity", () => coco.activity());
  ipcMain.handle("coco:history", (_event, request: { scheduleId: string; cursor?: { at: number; id: string } }) => coco.engine.repository.history(request?.scheduleId, request?.cursor));
  ipcMain.handle("coco:command", async (_event, command: CocoCommand) => coco.snapshotWithProfile(await coco.executeCommand(command)));
  ipcMain.handle("coco:respondPluginConfirm", (_event, payload: unknown) => {
    if (!payload || typeof payload !== "object") return false;
    const rec = payload as { requestId?: unknown; approved?: unknown };
    const requestId = typeof rec.requestId === "string" ? rec.requestId.trim() : "";
    if (!requestId) return false;
    const resolve = pendingCocoPluginConfirms.get(requestId);
    if (!resolve) return false;
    resolve(rec.approved === true);
    return true;
  });
  ipcMain.handle("coco:handoverSession", (_event, sessionId: unknown) => {
    if (typeof sessionId !== "string" || !sessionId.trim()) return { ok: false, error: "Missing session id" };
    return coco.handoverSession(sessionId);
  });
  ipcMain.handle("coco:takeBackSession", (_event, sessionId: unknown) => {
    if (typeof sessionId !== "string" || !sessionId.trim()) return { ok: false, error: "Missing session id" };
    const result = store.reclaimCocoSession(sessionId);
    if (result.ok) coco.releaseSession(sessionId);
    return result;
  });
  cocoRef = {
    snapshot: () => coco.snapshotWithProfile(),
    command: async (command) => coco.snapshotWithProfile(await coco.executeCommand(command)),
    readProfile: () => coco.readProfile(),
    saveProfile: async (input) => {
      const snapshot = await coco.saveProfile(input);
      const avatar = getSelfAvatarRef();
      networkManager.setSelfAvatar(avatar);
      remoteBridge.pushAvatar(avatar);
      return snapshot;
    },
    readTeammateAgentPrompt: (memberId) => coco.readTeammateAgentPrompt(memberId),
    workResults: (workId) => coco.workResults(workId),
  };
  let cocoQuitting = false;
  const cocoStartup = new CocoStartup({
    verify: retireLoopsDaemon,
    blocked: message => coco.engine.setBlocked(message),
    start: () => { if (!cocoQuitting) coco.start(); },
  });
  coco.engine.setBlocked("Checking that the previous scheduler has stopped…");
  const startCoco = (): void => { void cocoStartup.run(); };
  let cocoDrained = false;
  app.on("before-quit", event => {
    if (cocoDrained) return;
    event.preventDefault();
    if (cocoQuitting) return;
    cocoQuitting = true;
    for (const resolve of [...pendingCocoPluginConfirms.values()]) {
      resolve(false);
    }
    pendingCocoPluginConfirms.clear();
    try {
      cocoStartup.stop();
    } catch (err) {
      console.error("[quit] cocoStartup.stop failed", err);
    }
    try {
      coco.stop();
    } catch (err) {
      console.error("[quit] coco.stop failed", err);
    }
    void waitWithTimeout(
      Promise.allSettled([coco.shutdown(), mcpManager.reconcile([])]),
      5000,
    ).finally(() => {
      cocoDrained = true;
      app.quit();
      const forceExit = setTimeout(() => {
        destroyResidentTray();
        app.exit(0);
      }, 2000);
      forceExit.unref?.();
    });
  });
  powerMonitor.on("shutdown", () => { cocoStartup.stop(); coco.stop(); void coco.shutdown(); });
  const hooksService = createHooksService(appDataRoot);

  async function resolveActiveWorkspacePath(): Promise<string> {
    const workspaceId = await store.getActiveWorkspaceId();
    if (!workspaceId) return "";
    const workspaces = store.listWorkspaces();
    return workspaces.find((w) => w.id === workspaceId)?.path ?? "";
  }
  setLocalFileDemoWorkspaceRootsResolver(async () => [
    ...store.listWorkspaces().map((w) => w.path),
    cocoHomePath(appDataRoot),
  ]);

  async function persistMcpServers(servers: McpServerConfig[]): Promise<void> {
    await patchToolsConfig({ mcpServers: servers });
    postToolsConfigChanged("mcpServers");
  }

  async function persistSkills(skills: SkillConfig[]): Promise<void> {
    await patchToolsConfig({ skills });
    postToolsConfigChanged("skills");
  }

  async function persistToolPermissionOverrides(): Promise<void> {
    await patchToolsConfig({
      toolPermissionOverrides: getAllToolPermissionOverrides(),
      toolOfferOverrides: getAllToolOfferOverrides(),
      toolDisplayOverrides: getAllToolDisplayOverrides(),
      toolOfferAutoBaseline: getToolOfferAutoBaseline() ?? [],
    });
  }

  async function persistToolOfferState(): Promise<void> {
    await patchToolsConfig({
      toolPermissionOverrides: getAllToolPermissionOverrides(),
      toolOfferOverrides: getAllToolOfferOverrides(),
      toolDisplayOverrides: getAllToolDisplayOverrides(),
      toolOfferAutoBaseline: getToolOfferAutoBaseline() ?? [],
    });
  }

  configureMcpPersistence(persistMcpServers);
  installUnrealEditorMcp();
  configureSkillsRoot(join(appDataRoot, "skills"));
  configureKnowledgeBase({
    builtinDir: join(dirname(resolvePromptsDir()), "knowledge"),
    userDir: join(appDataRoot, "knowledge"),
  });
  configureToolDocOverridesRoot(join(appDataRoot, "tool-docs"));
  registerCocoInternalToolDefinitions();
  configureSkillPersistence(persistSkills);
  configureFsmGraphsRoot(join(appDataRoot, "fsm-graphs"));

  ipcMain.handle("settings:getWorkspace", async () => {
    const settings = await readWorkspaceSettings(appDataRoot);
    return withSettingsDefaults(settings);
  });

  ipcMain.handle("settings:getSnapshot", async () => {
    return buildSettingsSnapshot(appDataRoot);
  });

  const canManageComputerLogins = (event: Electron.IpcMainInvokeEvent): boolean =>
    event.sender === mainWindow?.webContents && event.senderFrame === event.sender.mainFrame;
  const listComputerLoginsSnapshot = async () => {
    if (!(await handoffLogins.available())) return { available: false, entries: [] };
    return { available: true, entries: await handoffLogins.list() };
  };
  ipcMain.handle("settings:listComputerLogins", async (event) => {
    if (!canManageComputerLogins(event)) return { available: false, entries: [] };
    return listComputerLoginsSnapshot();
  });
  ipcMain.handle("settings:removeComputerLogin", async (event, origin: unknown, account: unknown) => {
    if (!canManageComputerLogins(event) || typeof origin !== "string" || origin.length > 2048 ||
        typeof account !== "string" || account.length > 512) {
      return { removed: false, list: await listComputerLoginsSnapshot() };
    }
    const removed = await handoffLogins.remove(origin, account);
    return { removed, list: await listComputerLoginsSnapshot() };
  });
  ipcMain.handle("settings:clearComputerLogins", async (event) => {
    if (!canManageComputerLogins(event)) {
      return { clearedCount: 0, list: await listComputerLoginsSnapshot() };
    }
    const clearedCount = await handoffLogins.clear();
    return { clearedCount, list: await listComputerLoginsSnapshot() };
  });

  ipcMain.handle("computerUse:getAccelerationStatus", (event) => {
    if (!canManageComputerLogins(event)) {
      return getComputerUseAccelerationStatus();
    }
    return getComputerUseAccelerationStatus();
  });
  ipcMain.handle("computerUse:clearShortcuts", (event) => {
    if (!canManageComputerLogins(event)) {
      return { clearedShortcuts: 0, clearedTraces: 0, status: getComputerUseAccelerationStatus() };
    }
    const { clearedShortcuts, clearedTraces } = clearAllComputerShortcuts();
    return { clearedShortcuts, clearedTraces, status: getComputerUseAccelerationStatus() };
  });
  ipcMain.handle("computerUse:deleteShortcut", (event, id: unknown) => {
    if (!canManageComputerLogins(event) || typeof id !== "string" || !id.trim() || id.length > 128) {
      return { removed: false, status: getComputerUseAccelerationStatus() };
    }
    const removed = removeComputerShortcut(id.trim());
    return { removed, status: getComputerUseAccelerationStatus() };
  });

  ipcMain.handle(
    "settings:saveWorkspace",
    async (_event, raw: unknown) => {
      const rawRec =
        raw && typeof raw === "object" && !Array.isArray(raw)
          ? (raw as Record<string, unknown>)
          : {};
      const resolved = await patchWorkspaceSettings(appDataRoot, rawRec);
      installLlmUserAgent(resolved.llmUserAgentName, app.getVersion());
      setToolStatsEnabled(resolved.toolStatsEnabled);
      configureApprovalPolicy({
        autoDecide: resolved.autoDecideApprovals,
        strictness: resolved.autoDecideStrictness,
      });
      setSkillAutoApprove(resolved.autoApproveSkillUpdates);
      if (resolved.autoApproveSkillUpdates) {
        void autoResolvePendingSkillProposals(skillManager).catch(() => 0);
      }
      setCursorOverlayEnabled(resolved.virtualCursorEnabled);
      setPointerTakeoverEnabled(resolved.pointerTakeoverEnabled);
      setComputerUseToolsIncluded(resolved.computerUseToolsIncluded);
      setComputerShortcutsEnabled(resolved.computerUseShortcutsEnabled);
      latestBrowserAutoSaveLogins = resolved.browserAutoSaveLogins;
      builtInBrowser?.setAutoSaveLogins(resolved.browserAutoSaveLogins);
      if ("computerUseToolsIncluded" in rawRec) {
        for (const name of COMPUTER_USE_TOOL_NAMES) clearToolOfferOverride(name);
        await persistToolOfferState();
      }
      if ("devMode" in rawRec) {
        syncDebugSkipAsserts(resolved.devMode.skipAsserts);
      }
      if ("uiLanguage" in rawRec) {
        setUiLanguage(resolved.uiLanguage);
        pluginRuntime.setEnvironment({ language: resolved.uiLanguage });
        installApplicationMenu();
        refreshResidentTrayMenu();
        for (const win of BrowserWindow.getAllWindows()) {
          if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
          if (win.webContents.id === _event.sender.id) continue;
          win.webContents.reload();
        }
      }
      if (
        "themeId" in rawRec ||
        "accentColor" in rawRec ||
        "uiFontScale" in rawRec ||
        "chatFontScale" in rawRec
      ) {
        broadcastToRenderer(
          "settings:appearanceChanged",
          {
            themeId: resolved.themeId,
            accentColor: resolved.accentColor ?? null,
            uiFontScale: resolved.uiFontScale,
            chatFontScale: resolved.chatFontScale,
          },
          { exceptWebContentsId: _event.sender.id },
        );
      }
      store.retryArchiveQueue();
      if ("providers" in rawRec || "activeProviderId" in rawRec) {
        remoteBridge.notifyProvidersChanged({
          exceptWebContentsId: _event.sender.id,
        });
      }
      return resolved;
    },
  );


  ipcMain.handle(
    "settings:exportBackup",
    async (event, raw: unknown) => {
      const passphrase =
        raw &&
        typeof raw === "object" &&
        typeof (raw as { passphrase?: unknown }).passphrase === "string"
          ? (raw as { passphrase: string }).passphrase
          : "";
      if (!passphrase) {
        return { ok: false, error: "Passphrase is required." };
      }
      const win = BrowserWindow.fromWebContents(event.sender);
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      const dialogOpts: Electron.SaveDialogOptions = {
        title: t("Export settings backup"),
        defaultPath: `jellybot-backup-${stamp}${BUNDLE_FILE_EXTENSION}`,
        filters: [{ name: t("Larry Agent backup"), extensions: ["jbbundle"] }],
      };
      const result = win
        ? await dialog.showSaveDialog(win, dialogOpts)
        : await dialog.showSaveDialog(dialogOpts);
      if (result.canceled || !result.filePath) {
        return { ok: false, canceled: true };
      }
      try {
        const payload = await collectBackup({
          userDataRoot: appDataRoot,
          readCocoSettings: () => coco.engine.settings(),
        });
        const bytes = buildBackupBundle(payload, passphrase, app.getVersion());
        await writeFile(result.filePath, bytes);
        return {
          ok: true,
          path: result.filePath,
          sections: payloadSections(payload),
        };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  );

  ipcMain.handle(
    "settings:importBackupSummary",
    async (event) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      const dialogOpts: Electron.OpenDialogOptions = {
        title: t("Import settings backup"),
        properties: ["openFile"],
        filters: [{ name: t("Larry Agent backup"), extensions: ["jbbundle"] }],
      };
      const result = win
        ? await dialog.showOpenDialog(win, dialogOpts)
        : await dialog.showOpenDialog(dialogOpts);
      if (result.canceled || result.filePaths.length === 0) {
        return { ok: false, canceled: true };
      }
      const backupPath = result.filePaths[0]!;
      try {
        const header = readBackupHeader(await readFile(backupPath));
        return {
          ok: true,
          path: backupPath,
          version: header.version,
          sections: header.sections,
          exportedAt: header.exportedAt,
          appVersion: header.appVersion,
        };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  );

  ipcMain.handle("settings:applyBackup", async (_event, raw: unknown) => {
    const input =
      raw && typeof raw === "object" && !Array.isArray(raw)
        ? (raw as { path?: unknown; passphrase?: unknown })
        : {};
    const backupPath = typeof input.path === "string" ? input.path.trim() : "";
    const passphrase =
      typeof input.passphrase === "string" ? input.passphrase : "";
    if (!backupPath || !passphrase) {
      return { ok: false, error: "Backup path and passphrase are required." };
    }
    try {
      const payload = openBackupPayload(
        await readFile(backupPath),
        passphrase,
      );
      const result = await applyBackup(payload, {
        userDataRoot: appDataRoot,
        writeCocoSettings: async (settings) => {
          coco.engine.repository.setMeta(
            "settingsBackup",
            coco.engine.settings(),
          );
          await coco.executeCommand({
            type: "settings",
            settings: settings as CocoSettings,
            stopRunning: true,
          });
        },
      });
      remoteBridge.notifyProvidersChanged();

      const warnings: string[] = [];
      try {
        const settings = await readWorkspaceSettings(appDataRoot);
        if (settings) {
          const resolved = withSettingsDefaults(settings);
          installLlmUserAgent(resolved.llmUserAgentName, app.getVersion());
          setToolStatsEnabled(resolved.toolStatsEnabled);
          configureApprovalPolicy({
            autoDecide: resolved.autoDecideApprovals,
            strictness: resolved.autoDecideStrictness,
          });
          setSkillAutoApprove(resolved.autoApproveSkillUpdates);
          setCursorOverlayEnabled(resolved.virtualCursorEnabled);
          setPointerTakeoverEnabled(resolved.pointerTakeoverEnabled);
          setComputerUseToolsIncluded(resolved.computerUseToolsIncluded);
          setComputerShortcutsEnabled(resolved.computerUseShortcutsEnabled);
          latestBrowserAutoSaveLogins = resolved.browserAutoSaveLogins;
          builtInBrowser?.setAutoSaveLogins(resolved.browserAutoSaveLogins);
          syncDebugSkipAsserts(resolved.devMode.skipAsserts);
        }
      } catch (err) {
        warnings.push(`settings re-sync failed: ${errText(err)}`);
      }
      try {
        const tools = await readToolsConfig();
        loadToolPermissionOverrides(tools.toolPermissionOverrides);
        loadToolOfferOverrides(tools.toolOfferOverrides);
        loadToolOfferAutoBaseline(tools.toolOfferAutoBaseline);
        loadToolDisplayOverrides(tools.toolDisplayOverrides);
        loadShellSafetyConfig(tools.shellSafety);
        await mcpManager.startFromSettings(tools.mcpServers);
        await skillManager.startFromSettings(tools.skills);
        try {
          await skillManager.reconcileOrphans();
        } catch (err) {
          warnings.push(`skills reconcile failed: ${errText(err)}`);
        }
      } catch (err) {
        warnings.push(`tools/mcp/skills re-sync failed: ${errText(err)}`);
      }

      return {
        ok: true,
        applied: result.applied,
        backups: result.backups,
        warnings,
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  ipcMain.handle(
    "settings:setActiveProvider",
    async (_event, providerId: string) => {
      if (typeof providerId !== "string" || !providerId.trim()) {
        throw new Error("providerId is required");
      }
      const current = withSettingsDefaults(
        await readWorkspaceSettings(appDataRoot),
      );
      if (!current.providers.some((p) => p.id === providerId)) {
        throw new Error(`Unknown provider: ${providerId}`);
      }
      return patchWorkspaceSettings(appDataRoot, {
        activeProviderId: providerId,
      });
    },
  );

  ipcMain.handle(
    "settings:setComposerRunMode",
    async (_event, runMode: unknown) => {
      if (runMode !== "agent" && runMode !== "ask" && runMode !== "plan") {
        throw new Error("composerRunMode must be agent, ask, or plan");
      }
      return patchWorkspaceSettings(appDataRoot, {
        composerRunMode: runMode,
      });
    },
  );

  ipcMain.handle(
    "settings:setComposerInfinite",
    async (_event, enabled: unknown) => {
      if (typeof enabled !== "boolean") {
        throw new Error("composerInfinite must be a boolean");
      }
      return patchWorkspaceSettings(appDataRoot, {
        composerInfinite: enabled,
      });
    },
  );

  ipcMain.handle(
    "settings:setReasoningEffort",
    async (_event, level: unknown) => {
      if (!isReasoningEffort(level)) {
        throw new Error("reasoningEffort must be off|low|medium|high|max");
      }
      return patchWorkspaceSettings(appDataRoot, {
        reasoningEffort: level,
      });
    },
  );

  ipcMain.handle(
    "settings:setComposerVoiceMode",
    async (_event, enabled: unknown) => {
      if (typeof enabled !== "boolean") {
        throw new Error("composerVoiceMode must be a boolean");
      }
      return patchWorkspaceSettings(appDataRoot, {
        composerVoiceMode: enabled,
      });
    },
  );

  ipcMain.handle(
    "settings:setComposerPowerCombo",
    async (
      _event,
      raw: unknown,
    ) => {
      const rec =
        raw && typeof raw === "object" && !Array.isArray(raw)
          ? (raw as Record<string, unknown>)
          : {};
      const infinite = rec.composerInfinite;
      const reasoningEffort = rec.reasoningEffort;
      if (typeof infinite !== "boolean") {
        throw new Error("composerInfinite must be a boolean");
      }
      if (!isReasoningEffort(reasoningEffort)) {
        throw new Error("reasoningEffort must be off|low|medium|high|max");
      }
      return patchWorkspaceSettings(appDataRoot, {
        composerInfinite: infinite,
        reasoningEffort,
      });
    },
  );

  ipcMain.handle(
    "settings:setApiKey",
    async (
      _event,
      req: { providerId?: string; apiKey?: string; copyFromProviderId?: string; clear?: boolean },
    ) => {
      const settings = withSettingsDefaults(
        await readWorkspaceSettings(appDataRoot),
      );
      const providerId =
        typeof req.providerId === "string" && req.providerId.trim()
          ? req.providerId.trim()
          : settings.activeProviderId;
      const known =
        settings.imageGenProviders.some((p) => p.id === providerId) ||
        providerId === OBJECT_STORAGE_CREDENTIAL_ID ||
        providerId === JEV_PROVIDER_ID ||
        settings.providers.some((p) => p.id === providerId);
      if (!known) {
        throw new Error(`Unknown provider: ${providerId}`);
      }
      if (req.clear === true) {
        await deleteApiKeyFromStore(providerId);
        return { apiKeyConfigured: false };
      }
      if (typeof req.copyFromProviderId === "string" && req.copyFromProviderId.trim()) {
        const sourceId = req.copyFromProviderId.trim();
        const sourceKnown = settings.providers.some((p) => p.id === sourceId);
        if (!sourceKnown) {
          throw new Error(`Unknown source provider: ${sourceId}`);
        }
        const sourceKey = (await readApiKeyFromStore(sourceId))?.trim() ?? "";
        if (!sourceKey) {
          return { apiKeyConfigured: false };
        }
        await writeApiKeyToStore(sourceKey, providerId);
        return { apiKeyConfigured: true };
      }
      if (typeof req.apiKey !== "string") {
        throw new Error("API key is required");
      }
      await writeApiKeyToStore(req.apiKey, providerId);
      return { apiKeyConfigured: true };
    },
  );

  ipcMain.handle(
    "settings:testJev",
    async (): Promise<{ ok: boolean; message: string }> => {
      const provider = resolveJevProvider(await readWorkspaceSettings(appDataRoot));
      if (!provider) return { ok: false, message: "Add a decision model first." };
      const apiKey = await readApiKeyFromStore(JEV_PROVIDER_ID).catch(() => null);
      if (!apiKey) return { ok: false, message: "API key is not set — paste it in the card first." };
      try {
        const result = await askDecision(
          {
            baseUrl: provider.baseUrl,
            apiKey,
            model: provider.modelId,
            ...(provider.apiProtocol ? { apiProtocol: provider.apiProtocol } : {}),
          },
          {
            state: "A dialog shows one button labeled Save.",
            questions: { save: { type: "noul", instructions: "Does the dialog show a Save button?" } },
          },
          { purpose: "settings_test" },
        );
        if (!result.answers.save) return { ok: false, message: "The model answered, but not with a typed decision." };
        return { ok: true, message: `Connected — ${result.model} answered in ${result.elapsedMs} ms` };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    },
  );

  ipcMain.handle(
    "llm:checkHealth",
    async (_event, req: { providerId?: string }) => {
      const settings = withSettingsDefaults(
        await readWorkspaceSettings(appDataRoot),
      );
      const providerId =
        typeof req?.providerId === "string" && req.providerId.trim()
          ? req.providerId.trim()
          : settings.activeProviderId;
      const provider =
        settings.providers.find((p) => p.id === providerId) ??
        resolveActiveProvider(settings);
      const apiKey =
        (await readApiKeyFromStore(provider.id)) ??
        (isLocalLlmBaseUrl(provider.baseUrl) ? "local" : null);
      if (!apiKey) {
        return { ok: false, providerId: provider.id, reason: "missing_key" };
      }
      const protocol = resolveLlmApiProtocol(provider);
      const authStyle =
        protocol === "gemini"
          ? "google_api_key"
          : protocol === "anthropic"
            ? "anthropic"
            : "bearer";
      const probeChatEndpoint = async (): Promise<
        { ok: true; providerId: string } | { ok: false; providerId: string; reason: string }
      > => {
        const endpointConfig = { ...provider, model: provider.modelId };
        const chatUrl = protocol === "gemini"
          ? geminiModelEndpoint(endpointConfig, true)
          : modelEndpoint(endpointConfig, protocol);
        const response = await fetch(chatUrl, {
          method: "POST",
          headers: buildLlmRequestHeaders({
            url: chatUrl,
            apiKey,
            authStyle,
            contentType: "application/json",
            accept: "text/event-stream",
          }),
          body: JSON.stringify(protocol === "responses" ? {
            model: provider.modelId,
            max_output_tokens: 16,
            stream: true,
            store: false,
            input: [{ role: "user", content: "ping" }],
          } : protocol === "gemini" ? {
            contents: [{ role: "user", parts: [{ text: "ping" }] }],
            generationConfig: { maxOutputTokens: 1 },
          } : {
            model: provider.modelId,
            max_tokens: 1,
            stream: true,
            messages: [{ role: "user", content: "ping" }],
          }),
          signal: AbortSignal.timeout(8_000),
        });
        try {
          await response.body?.cancel();
        } catch {
        }
        if (!response.ok) {
          return {
            ok: false,
            providerId: provider.id,
            reason: `http_${response.status}`,
          };
        }
        return { ok: true, providerId: provider.id };
      };

      const healthIdentity = llmEndpointKey({
        baseUrl: provider.baseUrl,
        apiKey,
        model: provider.modelId,
        ...(provider.apiProtocol ? { apiProtocol: provider.apiProtocol } : {}),
        ...(provider.rawEndpoint === true ? { rawEndpoint: true } : {}),
      });

      try {
        return await checkLlmHealthGated(
          { identity: healthIdentity },
          {
            probe: async () => {
              if (provider.rawEndpoint === true) {
                return await probeChatEndpoint();
              }
              const modelsUrl = providerApiEndpoint(provider.baseUrl, "models");
              const response = await fetch(
                modelsUrl,
                {
                  method: "GET",
                  headers: buildLlmRequestHeaders({
                    url: modelsUrl,
                    apiKey,
                    authStyle,
                    accept: "application/json",
                  }),
                  signal: AbortSignal.timeout(8_000),
                },
              );
              if (response.ok) {
                return { ok: true, providerId: provider.id };
              }
              if (response.status === 404 || response.status === 405) {
                return await probeChatEndpoint();
              }
              return {
                ok: false,
                providerId: provider.id,
                reason: `http_${response.status}`,
              };
            },
          },
        );
      } catch {
        return { ok: false, providerId: provider.id, reason: "network" };
      }
    },
  );

  ipcMain.handle(
    "llm:probeModels",
    async (
      _event,
      req: { baseUrl?: unknown; apiKey?: unknown; apiProtocol?: unknown; providerId?: unknown },
    ): Promise<ProbeModelsResult> => {
      const apiProtocol = normalizeLlmProviderOptions({
        apiProtocol: req?.apiProtocol,
      }).apiProtocol;
      const baseUrl = typeof req?.baseUrl === "string" ? req.baseUrl : "";
      let apiKey = typeof req?.apiKey === "string" ? req.apiKey.trim() : "";
      if (!apiKey && typeof req?.providerId === "string" && req.providerId.trim()) {
        const providerId = req.providerId.trim();
        const settings = withSettingsDefaults(
          await readWorkspaceSettings(appDataRoot),
        );
        const source = settings.providers.find((p) => p.id === providerId);
        if (source) {
          apiKey = (await readApiKeyFromStore(source.id).catch(() => null))?.trim() ?? "";
        }
      }
      return probeLlmModels({
        baseUrl,
        apiKey,
        ...(apiProtocol ? { apiProtocol } : {}),
      });
    },
  );

  ipcMain.handle(
    "llm:hasUsableProvider",
    async (): Promise<{ usable: boolean }> => {
      const settings = withSettingsDefaults(
        await readWorkspaceSettings(appDataRoot),
      );
      let envApiKey = process.env.JELLYBOT_API_KEY?.trim() ?? "";
      if (!envApiKey) {
        try {
          const activeId = await store.getActiveWorkspaceId();
          const ws = activeId
            ? store.listWorkspaces().find((w) => w.id === activeId)
            : undefined;
          if (ws) {
            const raw = readFileSync(
              join(assertWorkspacePath(ws.path), ".env"),
              "utf8",
            );
            for (const line of raw.split("\n")) {
              const trimmed = line.trim();
              if (!trimmed || trimmed.startsWith("#")) continue;
              const eq = trimmed.indexOf("=");
              if (eq < 0) continue;
              if (trimmed.slice(0, eq) === "JELLYBOT_API_KEY") {
                const value = trimmed.slice(eq + 1).trim();
                if (value) envApiKey = value;
                break;
              }
            }
          }
        } catch {
        }
      }
      return {
        usable: await hasUsableLlmProvider({
          providers: settings.providers,
          hasKeyInStore: (providerId) => hasApiKeyInStore(providerId),
          envApiKey: envApiKey || null,
        }),
      };
    },
  );

  ipcMain.handle(
    "llm:getProviderBalance",
    (_event, req: { providerId?: string }) =>
      getProviderBalance(
        appDataRoot,
        typeof req?.providerId === "string" ? req.providerId : undefined,
      ),
  );

  ipcMain.handle(
    "llm:getProviderUsage",
    (_event, req: { force?: boolean }) =>
      getProviderUsage(appDataRoot, { force: req?.force === true }),
  );

  ipcMain.handle(
    "llm:optimizePrompt",
    async (
      _event,
      req: { text?: string; sessionId?: string; providerId?: string },
    ): Promise<{ text: string } | { error: string }> => {
      try {
        const text = typeof req?.text === "string" ? req.text : "";
        if (!text.trim()) return { error: "Empty prompt" };
        let providerId =
          typeof req?.providerId === "string" ? req.providerId.trim() : "";
        if (!providerId) {
          const sessionId =
            typeof req?.sessionId === "string" ? req.sessionId.trim() : "";
          const session = sessionId ? store.getSession(sessionId) : null;
          providerId = session?.providerId?.trim() ?? "";
        }
        const settings = withSettingsDefaults(
          await readWorkspaceSettings(appDataRoot),
        );
        const provider =
          (providerId
            ? settings.providers.find((p) => p.id === providerId)
            : undefined) ?? resolveActiveProvider(settings);
        const apiKey =
          (await readApiKeyFromStore(provider.id)) ??
          (isLocalLlmBaseUrl(provider.baseUrl) ? "local" : "");
        if (!apiKey) {
          return { error: `Missing API key for provider "${provider.name}"` };
        }
        const optimized = await optimizeUserPromptOnce({
          text,
          client: {
            baseUrl: provider.baseUrl,
            apiKey,
            model: provider.modelId,
            ...(provider.apiProtocol ? { apiProtocol: provider.apiProtocol } : {}),
            ...(provider.rawEndpoint === true ? { rawEndpoint: true } : {}),
          },
          ...(req?.sessionId ? { sessionId: req.sessionId } : {}),
        });
        if (!optimized) return { error: "Optimization failed" };
        return { text: optimized };
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
      }
    },
  );

  async function resolveInlineClient(providerId: string) {
    const settings = withSettingsDefaults(await readWorkspaceSettings(appDataRoot));
    const provider =
      (providerId
        ? settings.providers.find((item) => item.id === providerId)
        : undefined) ?? resolveActiveProvider(settings);
    const apiKey =
      (await readApiKeyFromStore(provider.id)) ??
      (isLocalLlmBaseUrl(provider.baseUrl) ? "local" : "");
    if (!apiKey) {
      throw new Error(`Missing API key for provider "${provider.name}"`);
    }
    return {
      baseUrl: provider.baseUrl,
      apiKey,
      model: provider.modelId,
      ...(provider.apiProtocol ? { apiProtocol: provider.apiProtocol } : {}),
      ...(provider.rawEndpoint === true ? { rawEndpoint: true } : {}),
    };
  }
  const inlineCompleteAborts = new Map<string, AbortController>();
  ipcMain.on("llm:inlineCompleteCancel", (_event, requestId: unknown) => {
    if (typeof requestId !== "string" || !requestId) return;
    inlineCompleteAborts.get(requestId)?.abort();
  });
  ipcMain.handle(
    "llm:inlineComplete",
    async (
      _event,
      req: {
        requestId?: string;
        sessionId?: string;
        providerId?: string;
        workspacePath?: string;
        languageId?: string;
        fileName?: string;
        prefix?: string;
        suffix?: string;
      },
    ): Promise<{ text: string }> => {
      const requestId =
        typeof req?.requestId === "string" && req.requestId.trim()
          ? req.requestId.trim()
          : randomUUID();
      const abort = new AbortController();
      inlineCompleteAborts.set(requestId, abort);
      try {
        if (typeof req?.prefix !== "string" || typeof req?.suffix !== "string") {
          return { text: "" };
        }
        const sessionId =
          typeof req.sessionId === "string" ? req.sessionId.trim() : "";
        const settings = withSettingsDefaults(
          await readWorkspaceSettings(appDataRoot),
        );
        const providerId = settings.inlineCompletionProviderId ?? "";
        const workspacePath =
          typeof req.workspacePath === "string" ? req.workspacePath.trim() : "";
        const client =
          workspacePath && isAbsolute(workspacePath)
            ? providerId
              ? await resolveLlmClientForWorkspace(workspacePath, providerId)
              : await resolveLlmClientForWorkspace(workspacePath)
            : await resolveInlineClient(providerId);
        if (abort.signal.aborted) return { text: "" };
        const text = await runInlineCompletion({
          client,
          prefix: req.prefix,
          suffix: req.suffix,
          languageId: typeof req.languageId === "string" ? req.languageId : "",
          fileName: typeof req.fileName === "string" ? req.fileName : "",
          signal: abort.signal,
          ...(sessionId ? { sessionId } : {}),
        });
        return { text: text ?? "" };
      } catch (err) {
        agentLogWarn("inlineCompletion.error", {
          message: err instanceof Error ? err.message : String(err),
        });
        return { text: "" };
      } finally {
        if (inlineCompleteAborts.get(requestId) === abort) {
          inlineCompleteAborts.delete(requestId);
        }
      }
    },
  );

  ipcMain.handle("agent:listSessions", async (_event, filter?: { workspaceId?: string; archived?: boolean }) =>
    store.listSessions(false, filter),
  );

  const bgLogSubscriptions = new Map<Electron.WebContents, Set<string>>();
  store.addBackgroundTaskLogListener((chunk) => {
    for (const [wc, taskIds] of bgLogSubscriptions) {
      if (wc.isDestroyed()) {
        bgLogSubscriptions.delete(wc);
        continue;
      }
      if (!taskIds.has(chunk.taskId)) continue;
      try {
        wc.send("bgTask:logChunk", chunk);
      } catch {
      }
    }
  });
  ipcMain.handle("bgTask:list", (_event, sessionId: unknown) => {
    if (typeof sessionId !== "string" || !sessionId.trim()) return [];
    return store.listBackgroundTasks(sessionId.trim());
  });
  ipcMain.handle(
    "bgTask:readLog",
    (
      _event,
      req: {
        taskId?: unknown;
        offsetBytes?: unknown;
        limitBytes?: unknown;
        tailLines?: unknown;
      } | null,
    ) => {
      const taskId = typeof req?.taskId === "string" ? req.taskId.trim() : "";
      if (!taskId) {
        return {
          ok: false as const,
          message: "Invalid background task id.",
        };
      }
      return store.readBackgroundTaskLog(taskId, {
        ...(typeof req?.offsetBytes === "number" && Number.isFinite(req.offsetBytes)
          ? { offsetBytes: req.offsetBytes }
          : {}),
        ...(typeof req?.limitBytes === "number" && Number.isFinite(req.limitBytes)
          ? { limitBytes: req.limitBytes }
          : {}),
        ...(typeof req?.tailLines === "number" && Number.isFinite(req.tailLines)
          ? { tailLines: req.tailLines }
          : {}),
      });
    },
  );
  ipcMain.handle("bgTask:stop", async (_event, taskId: unknown) => {
    if (typeof taskId !== "string" || !taskId.trim()) {
      return { ok: false, error: "Invalid background task id." };
    }
    return store.stopBackgroundTask(taskId.trim());
  });
  ipcMain.handle(
    "bgTask:stopAll",
    (
      _event,
      req: {
        sessionId?: unknown;
        kind?: unknown;
        cleanup?: unknown;
      } | null,
    ) => {
      const sessionId =
        typeof req?.sessionId === "string" ? req.sessionId.trim() : "";
      if (!sessionId) return { ok: false, stopped: 0 };
      const kind =
        req?.kind === "job" || req?.kind === "daemon" ? req.kind : undefined;
      const cleanup =
        req?.cleanup === "session" || req?.cleanup === "turn"
          ? req.cleanup
          : undefined;
      const stopped = store.stopSessionBackgroundTasks(sessionId, {
        ...(kind ? { kind } : {}),
        ...(cleanup ? { cleanup } : {}),
      });
      return { ok: true, stopped };
    },
  );
  ipcMain.handle(
    "bgTask:sendInput",
    (
      _event,
      req: {
        taskId?: unknown;
        input?: unknown;
        appendNewline?: unknown;
        signal?: unknown;
      } | null,
    ) => {
      const taskId = typeof req?.taskId === "string" ? req.taskId.trim() : "";
      if (!taskId) return { ok: false, error: "Invalid background task id." };
      const signal =
        req?.signal === "SIGINT" || req?.signal === "EOF"
          ? req.signal
          : undefined;
      const inputText = typeof req?.input === "string" ? req.input : "";
      return store.sendBackgroundTaskInput(taskId, inputText, {
        ...(typeof req?.appendNewline === "boolean"
          ? { appendNewline: req.appendNewline }
          : {}),
        ...(signal ? { signal } : {}),
      });
    },
  );
  ipcMain.handle("bgTask:remove", (_event, taskId: unknown) => {
    if (typeof taskId !== "string" || !taskId.trim()) {
      return { ok: false, error: "Invalid background task id." };
    }
    return store.removeBackgroundTask(taskId.trim());
  });
  ipcMain.handle("bgTask:revealLog", (_event, taskId: unknown) => {
    if (typeof taskId !== "string" || !taskId.trim()) {
      return { ok: false, error: "Invalid background task id." };
    }
    const task = store.getBackgroundTask(taskId.trim());
    if (!task?.logPath) {
      return { ok: false, error: "Log file is unavailable." };
    }
    shell.showItemInFolder(task.logPath);
    return { ok: true };
  });
  ipcMain.handle("bgTask:subscribeLog", (event, taskId: unknown) => {
    if (typeof taskId !== "string" || !taskId.trim()) return { ok: false };
    const sender = event.sender;
    let set = bgLogSubscriptions.get(sender);
    if (!set) {
      set = new Set<string>();
      bgLogSubscriptions.set(sender, set);
      sender.once("destroyed", () => {
        bgLogSubscriptions.delete(sender);
      });
    }
    set.add(taskId.trim());
    return { ok: true };
  });
  ipcMain.handle("bgTask:unsubscribeLog", (event, taskId: unknown) => {
    const sender = event.sender;
    const set = bgLogSubscriptions.get(sender);
    if (!set) return { ok: true };
    if (typeof taskId === "string" && taskId.trim()) {
      set.delete(taskId.trim());
      if (set.size === 0) bgLogSubscriptions.delete(sender);
    } else {
      bgLogSubscriptions.delete(sender);
    }
    return { ok: true };
  });
  ipcMain.handle("cliAgents:list", async (_event, req?: { forceProbe?: boolean }) => {
    const [settings, agents] = await Promise.all([
      readWorkspaceSettings(appDataRoot).then((raw) => withSettingsDefaults(raw).cliAgents),
      acpManager.listAgentsSnapshot({ forceProbe: req?.forceProbe === true }),
    ]);
    const sessions = store
      .listSessions(false, { archived: false })
      .filter((s) => s.engine && s.engine !== "larry");
    return {
      memoryMcpEnabled: settings.memoryMcpEnabled,
      ...(settings.sidebarCollapsedAgents !== undefined
        ? { sidebarCollapsedAgents: settings.sidebarCollapsedAgents }
        : {}),
      ...(settings.sidebarCollapsedProjects !== undefined
        ? { sidebarCollapsedProjects: settings.sidebarCollapsedProjects }
        : {}),
      agents,
      sessions,
    };
  });
  ipcMain.handle("cliAgents:probe", async (_event, agentId: unknown) => {
    if (!isCliAgentId(agentId)) throw new Error("Invalid CLI agent id");
    const result = await acpManager.probe(agentId, { force: true });
    broadcastToRenderer("cliAgents:changed", null);
    return result;
  });
  ipcMain.handle(
    "cliAgents:listRemoteSessions",
    async (_event, req?: { agentId?: unknown; cwd?: unknown; cursor?: unknown }) => {
      const agentId = req?.agentId;
      if (!isCliAgentId(agentId)) throw new Error("Invalid CLI agent id");
      const cwd =
        typeof req?.cwd === "string" && req.cwd.trim() ? req.cwd.trim() : undefined;
      const cursor =
        typeof req?.cursor === "string" && req.cursor.trim() ? req.cursor.trim() : undefined;
      return acpManager.listRemoteSessions(agentId, {
        ...(cwd ? { cwd } : {}),
        ...(cursor ? { cursor } : {}),
      });
    },
  );
  ipcMain.handle(
    "cliAgents:importSession",
    async (
      _event,
      req?: {
        agentId?: unknown;
        remoteSessionId?: unknown;
        cwd?: unknown;
        title?: unknown;
        workspaceId?: unknown;
        updatedAt?: unknown;
      },
    ) => {
      const agentId = req?.agentId;
      if (!isCliAgentId(agentId)) throw new Error("Invalid CLI agent id");
      const remoteSessionId =
        typeof req?.remoteSessionId === "string" ? req.remoteSessionId.trim() : "";
      const cwd = typeof req?.cwd === "string" ? req.cwd.trim() : "";
      if (!remoteSessionId || !cwd) {
        throw new Error("remoteSessionId and cwd are required");
      }
      const title =
        typeof req?.title === "string" && req.title.trim() ? req.title.trim() : undefined;
      const workspaceId =
        typeof req?.workspaceId === "string" && req.workspaceId.trim()
          ? req.workspaceId.trim()
          : undefined;
      const updatedAt =
        typeof req?.updatedAt === "number" && Number.isFinite(req.updatedAt)
          ? req.updatedAt
          : undefined;
      const imported = await store.importCliSession({
        agentId,
        remoteSessionId,
        cwd,
        ...(title ? { title } : {}),
        ...(workspaceId ? { workspaceId } : {}),
        ...(updatedAt !== undefined ? { updatedAt } : {}),
      });
      return sessionForPresentation(imported);
    },
  );
  ipcMain.handle("cliAgents:forkSession", async (_event, sessionId: unknown) => {
    if (typeof sessionId !== "string" || !sessionId.trim()) {
      throw new Error("sessionId is required");
    }
    const forked = await store.forkCliSession(sessionId.trim());
    return sessionForPresentation(forked);
  });
  ipcMain.handle("cliAgents:updateConfig", async (_event, patch: unknown) => {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      throw new Error("Invalid CLI agents config patch");
    }
    const prev = withSettingsDefaults(await readWorkspaceSettings(appDataRoot)).cliAgents;
    const saved = await patchWorkspaceSettings(appDataRoot, { cliAgents: patch });
    for (const id of ["antigravity", "cursor", "codex"] as const) {
      if (
        prev.agents[id].runtime !== saved.cliAgents.agents[id].runtime ||
        prev.agents[id].executablePath !== saved.cliAgents.agents[id].executablePath
      ) {
        await acpManager.resetAgent(id);
      }
    }
    const patchRecord = patch as Record<string, unknown>;
    const sidebarOnlyPatch = Object.keys(patchRecord).every(
      (k) => k === "sidebarCollapsedAgents" || k === "sidebarCollapsedProjects",
    );
    if (!sidebarOnlyPatch) {
      broadcastToRenderer("cliAgents:changed", null);
    }
    return saved.cliAgents;
  });
  ipcMain.handle("agent:listWorkspaceSessionPages", async (_event, request: WorkspaceSessionPageRequest, cocoSessionIds?: string[]) =>
    store.listWorkspaceSessionPages(request, cocoSessionIds),
  );
  ipcMain.handle("agent:getSessionSummary", async (_event, sessionId: string) => store.getSessionSummary(sessionId));

  ipcMain.handle("agent:getSession", async (_event, sessionId: string) => {
    return sessionForPresentation(store.getSession(sessionId));
  });

  ipcMain.handle("agent:downloadResponseFile", async (_event, request: ResponseFileDownloadRequest): Promise<ResponseFileDownloadResult> => {
    try {
      if (!request || typeof request.sessionId !== "string" || typeof request.messageId !== "string" || typeof request.fileId !== "string") {
        return { ok: false, error: "Invalid file reference" };
      }
      const current = store.getSession(request.sessionId);
      const reference = current ? findResponseFileReference(current, request) : null;
      if (!current || !reference) return { ok: false, error: "This file is not referenced by the selected response" };
      const settings = withSettingsDefaults(await readWorkspaceSettings(appDataRoot));
      let sourceClient: import("../llm/types.js").OpenAiCompatibleClientConfig | undefined;
      for (const provider of settings.providers) {
        try {
          const candidate = await resolveLlmClientForWorkspace(current.workspacePath, provider.id);
          if (reference.model) candidate.model = reference.model;
          if (reasoningScopeForClient(candidate) === reference.providerScope) { sourceClient = candidate; break; }
        } catch {  }
      }
      if (!sourceClient) return { ok: false, error: "The original provider configuration is needed to download this file" };
      const filename = (reference.filename.replace(/\\/g, "/").split("/").at(-1) ?? "")
        .replace(/[\u0000-\u001f<>:"|?*]/g, "_").replace(/[. ]+$/, "").slice(0, 180) || "response-file";
      const save = await dialog.showSaveDialog({ title: t("Save response file"), defaultPath: join(app.getPath("downloads"), filename) });
      if (save.canceled || !save.filePath) return { ok: false, cancelled: true };
      const downloaded = await downloadResponseFile(sourceClient, reference);
      await writeFile(save.filePath, downloaded.bytes);
      return { ok: true, path: save.filePath };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle(
    "agent:getSessionTail",
    async (_event, sessionId: string, opts?: { turns?: number }) => {
      return sessionTailForPresentation(store.getSessionTail(sessionId, opts));
    },
  );

  ipcMain.handle(
    "agent:getMessagesBefore",
    async (
      _event,
      sessionId: string,
      beforeMessageId: string,
      opts?: { turns?: number },
    ) => {
      return messageWindowForPresentation(store.getMessagesBefore(sessionId, beforeMessageId, opts));
    },
  );

  ipcMain.handle(
    "settings:testObjectStorage",
    async (
      _event,
      req?: { objectStorage?: ObjectStorageConfig },
    ): Promise<
      { ok: true; message: string } | { ok: false; message: string }
    > => {
      const settings = withSettingsDefaults(
        await readWorkspaceSettings(appDataRoot),
      );
      const candidate = normalizeObjectStorageConfig(
        req?.objectStorage ?? settings.objectStorage ?? null,
      );
      if (!candidate) {
        return { ok: false, message: "Object storage config is incomplete" };
      }
      const secretAccessKey = await readApiKeyFromStore(
        OBJECT_STORAGE_CREDENTIAL_ID,
      ).catch(() => null);
      if (!secretAccessKey) {
        return {
          ok: false,
          message:
            candidate.provider === "azure"
              ? "Account Key / SAS is not set — paste it in the card first"
              : candidate.provider === "gcs" || candidate.provider === "firebase"
                ? "HMAC Secret / Service Account JSON is not set — paste it in the card first"
                : "Secret Access Key is not set — paste it in the card first",
        };
      }
      try {
        await testConnection({
          config: candidate,
          secretAccessKey,
        });
        return {
          ok: true,
          message:
            candidate.provider === "azure"
              ? "Connection OK — container is writable"
              : "Connection OK — bucket is writable",
        };
      } catch (err) {
        if (err instanceof S3Error) {
          const hint =
            candidate.provider === "azure"
              ? err.status === 403
                ? " (check account name / key / SAS permissions)"
                : err.status === 404
                  ? " (check container name / storage account / endpoint)"
                  : ""
              : candidate.provider === "gcs" || candidate.provider === "firebase"
                ? err.status === 403
                  ? " (check HMAC keys / service account IAM roles)"
                  : err.status === 404
                    ? " (check bucket name / endpoint)"
                    : ""
                : err.status === 403
                  ? " (check keys / bucket permissions)"
                  : err.status === 404
                    ? " (check bucket name / region / endpoint)"
                    : "";
          return { ok: false, message: `${err.message}${hint}` };
        }
        return {
          ok: false,
          message: err instanceof Error ? err.message : String(err),
        };
      }
    },
  );

  ipcMain.handle(
    "agent:getSubagent",
    async (_event, sessionId: string, subagentId: string) => {
      return subagentDetailForPresentation(store.getSubagent(sessionId, subagentId));
    },
  );

  ipcMain.handle(
    "agent:listRunningSubagents",
    async (_event, sessionId: string) => {
      return store.listRunningSubagents(sessionId);
    },
  );

  ipcMain.handle("agent:listSubagents", async (_event, sessionId: string) => {
    return store.listSubagents(sessionId);
  });

  ipcMain.handle(
    "agent:getSubagentTranscript",
    async (_event, sessionId: string, subagentId: string) => {
      const transcript = store.getSubagentTranscript(sessionId, subagentId);
      if (!transcript) return null;
      return {
        run: transcript.run,
        messages: messagesForPresentation(transcript.messages),
      };
    },
  );

  ipcMain.handle(
    "agent:stopSubagent",
    async (_event, sessionId: unknown, subagentId: unknown): Promise<{ ok: boolean }> => {
      if (typeof sessionId !== "string" || !sessionId.trim()) {
        throw new Error("sessionId must be a non-empty string");
      }
      if (typeof subagentId !== "string" || !subagentId.trim()) {
        throw new Error("subagentId must be a non-empty string");
      }
      return { ok: store.stopSubagent(sessionId, subagentId) };
    },
  );

  ipcMain.handle("agent:searchSessions", async (_event, query: string) => {
    return store.searchSessions(typeof query === "string" ? query : "");
  });

  ipcMain.handle("fsm:graphConfig", (_event, mode: unknown) => {
    const parsed = parseFsmGraphMode(mode);
    return parsed ? fsmGraphViewForMode(parsed) : null;
  });

  ipcMain.handle("fsm:graphViewById", async (_event, id: unknown) => {
    if (typeof id !== "string" || !id.trim()) return null;
    const record = await getFsmGraph(id.trim());
    if (!record) return null;
    return {
      ...fsmGraphViewFromConfig(record.config),
      mode: "custom",
      graphId: record.id,
      name: record.name,
    };
  });

  ipcMain.handle("fsm:listGraphs", async () => {
    const graphs = await listFsmGraphs();
    for (const graph of graphs) if (!graph.enabled) store.detachFsmGraphFromSessions(graph.id);
    return [...graphs, ...await listGraphDrafts()];
  });

  ipcMain.handle("fsm:listComposerGraphs", async () => {
    for (const graph of await listFsmGraphs()) if (!graph.enabled) store.detachFsmGraphFromSessions(graph.id);
    return listComposerGraphs();
  });

  ipcMain.handle("fsm:getGraph", async (_event, id: unknown) => {
    if (typeof id !== "string" || !id.trim()) return null;
    return id.startsWith("draft:") ? getGraphDraft(id) : getFsmGraph(id.trim());
  });

  ipcMain.handle("fsm:saveGraph", async (_event, raw: unknown) => {
    try {
      const input = raw as import("../agent/fsm/graphLibrary/types.js").FsmGraphLibraryRecord;
      if (input.id?.startsWith("draft:")) return await saveGraphDraftFromEditor(input);
      const saved = await saveFsmGraph(input);
      if (!saved.enabled) store.detachFsmGraphFromSessions(saved.id);
      return saved;
    } catch (err) {
      throw new Error(
        err instanceof Error ? err.message : "Failed to save FSM graph",
      );
    }
  });

  ipcMain.handle("fsm:deleteGraph", async (_event, id: unknown) => {
    if (typeof id !== "string" || !id.trim()) return;
    const graphId = id.trim();
    if (graphId.startsWith("draft:")) return discardGraphDraft(graphId);
    store.detachFsmGraphFromSessions(graphId);
    await deleteFsmGraph(graphId);
  });

  ipcMain.handle(
    "fsm:setGraphEnabled",
    async (_event, id: unknown, enabled: unknown) => {
      if (typeof id !== "string" || !id.trim()) return null;
      const graphId = id.trim();
      if (enabled !== true) {
        store.detachFsmGraphFromSessions(graphId);
      }
      try {
        return await setFsmGraphEnabled(graphId, enabled === true);
      } catch (err) {
        throw new Error(
          err instanceof Error ? err.message : "Failed to update FSM graph",
        );
      }
    },
  );

  ipcMain.handle("fsm:createGraph", async (_event, name: unknown, options: unknown) => {
    const rawKind =
      options && typeof options === "object"
        ? (options as { kind?: unknown }).kind
        : undefined;
    const kind = rawKind === "workflow" ? "workflow" : "interactive";
    const record = createNewGraphRecord(
      typeof name === "string"
        ? name
        : kind === "workflow"
          ? "Untitled workflow"
          : "Untitled graph",
      { kind },
    );
    try {
      return await saveFsmGraph(record);
    } catch (err) {
      throw new Error(
        err instanceof Error ? err.message : "Failed to create graph",
      );
    }
  });

  ipcMain.handle(
    "fsm:forkBuiltinGraph",
    async (_event, mode: unknown, name: unknown) => {
      const parsed =
        mode === "react" ||
        mode === "react_v2" ||
        mode === "ask" ||
        mode === "plan_execute" ||
        mode === "subagent"
          ? mode
          : null;
      if (!parsed) {
        throw new Error("Invalid built-in graph mode");
      }
      const record = createForkFromBuiltin(
        parsed,
        typeof name === "string" ? name : undefined,
      );
      try {
        return await saveFsmGraph(record);
      } catch (err) {
        throw new Error(
          err instanceof Error ? err.message : "Failed to fork built-in graph",
        );
      }
    },
  );

  ipcMain.handle("fsm:builtinTemplates", () => listBuiltinTemplates());

  ipcMain.handle("fsm:analyzeGraph", (_event, config: unknown) => analyzeGraph(config));
  ipcMain.handle("fsm:commitDraft", async (_event, record: import("../agent/fsm/graphLibrary/types.js").FsmGraphLibraryRecord) => saveGraphDraftFromEditor(record, true));

  ipcMain.handle("fsm:validateGraph", (_event, config: unknown) => {
    try {
      validateGraphConfig(config as Parameters<typeof validateGraphConfig>[0]);
      return { ok: true as const };
    } catch (err) {
      throw new Error(
        err instanceof Error ? err.message : "Graph validation failed",
      );
    }
  });

  ipcMain.handle("fsm:graphView", (_event, config: unknown) => {
    if (!config || typeof config !== "object") return null;
    return fsmGraphViewFromConfig(
      config as Parameters<typeof fsmGraphViewFromConfig>[0],
    );
  });

  ipcMain.handle("fsm:actionCatalog", () => listActionCatalog());

  const fsmEditorAssistant = createFsmEditorAssistant({
    appDataRoot,
    getWorkspacePath: resolveActiveWorkspacePath,
    resolveClient,
    onStream: (payload) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
          win.webContents.send("fsm:aiEditStream", payload);
        }
      }
    },
  });
  app.once("before-quit", () => {
    try {
      void fsmEditorAssistant.disposeAll();
    } catch (err) {
      console.error("[quit] fsmEditorAssistant.disposeAll failed", err);
    }
  });

  ipcMain.handle("fsm:aiEdit", async (_event, raw: unknown) => {
    try {
      return await fsmEditorAssistant.edit(raw as FsmEditorAiEditRequest);
    } catch (err) {
      throw new Error(
        err instanceof Error ? err.message : "Failed to edit FSM graph",
      );
    }
  });

  ipcMain.handle("fsm:aiEditTranscript", (_event, editorSessionId: unknown) => {
    if (typeof editorSessionId === "string" && editorSessionId.trim()) {
      return fsmEditorAssistant.getTranscript(editorSessionId);
    }
    return { status: "idle", messages: [] };
  });

  ipcMain.handle("fsm:aiEditRespondUserAsk", (_event, raw: unknown) => {
    if (
      raw &&
      typeof raw === "object" &&
      typeof (raw as { requestId?: unknown }).requestId === "string"
    ) {
      return fsmEditorAssistant.respondUserAsk(
        raw as import("../agent/ipcTypes.js").UserAskResponseRequest,
      );
    }
    return false;
  });

  ipcMain.handle("fsm:aiEditCancel", (_event, editorSessionId: unknown) => {
    if (typeof editorSessionId === "string" && editorSessionId.trim()) {
      fsmEditorAssistant.cancel(editorSessionId);
    }
  });

  ipcMain.handle("fsm:aiEditDispose", async (_event, editorSessionId: unknown) => {
    if (typeof editorSessionId === "string" && editorSessionId.trim()) {
      await fsmEditorAssistant.dispose(editorSessionId);
    }
  });

  ipcMain.handle(
    "agent:startTurn",
    async (
      event,
      req: {
        sessionId?: string;
        workspaceId?: string;
        providerId?: string;
        userText: string;
        fullPermissions: boolean;
        autoSkillSummarize?: boolean;
        runMode?: "agent" | "ask" | "plan";
        planMode?: boolean;
        reasoningEffort?: ReasoningEffort;
        composerInfinite?: boolean;
        attachments?: AttachmentDraft[];
      },
    ) => {
      if ("cocoExecutionId" in req) throw new Error("Internal execution capability cannot be supplied through IPC");
      return store.startTurn(req, {
        desktopInitiated: event.sender === mainWindow?.webContents && event.senderFrame === event.sender.mainFrame,
      });
    },
  );

  ipcMain.handle("agent:cancelTurn", async (_event, sessionId: string) => {
    return store.cancelTurn(sessionId);
  });

  ipcMain.handle(
    "agent:takePromptRestore",
    async (_event, sessionId: string) => {
      return store.takePromptRestore(sessionId);
    },
  );

  ipcMain.handle("agent:pauseTurn", async (_event, sessionId: string) => {
    return store.pauseTurn(sessionId);
  });

  ipcMain.handle(
    "agent:resumeTurn",
    async (
      _event,
      req: {
        sessionId: string;
        fullPermissions: boolean;
        autoSkillSummarize?: boolean;
      },
    ) => {
      return store.resumeTurn(req);
    },
  );

  ipcMain.handle(
    "agent:compactSession",
    async (
      _event,
      sessionId: string,
      options?: { protectTokenRatio?: number },
    ) => {
      return store.compactSession(sessionId, undefined, options);
    },
  );

  ipcMain.handle("agent:clearSession", async (_event, sessionId: string) => {
    return store.clearSession(sessionId);
  });

  ipcMain.handle("agent:endSession", async (_event, sessionId: string) => {
    return store.endSession(sessionId);
  });

  ipcMain.handle(
    "agent:abortToolCall",
    async (
      _event,
      req: { sessionId: string; toolCallId: string },
    ): Promise<{ stopped: boolean }> => {
      return {
        stopped: abortToolCall(req.sessionId, req.toolCallId),
      };
    },
  );

  ipcMain.handle(
    "agent:enqueuePrompt",
    async (_event, req: EnqueuePromptRequest) => store.enqueuePrompt(req),
  );

  ipcMain.handle("agent:listPromptQueue", async (_event, sessionId: string) => {
    return store.listPromptQueue(sessionId);
  });

  ipcMain.handle(
    "agent:removeQueuedPrompt",
    async (_event, sessionId: string, promptId: string) => {
      return store.removeQueuedPrompt(sessionId, promptId);
    },
  );

  ipcMain.handle(
    "agent:updateQueuedPromptText",
    async (_event, sessionId: string, promptId: string, text: string) => {
      return store.updateQueuedPromptText(sessionId, promptId, text);
    },
  );

  ipcMain.handle(
    "agent:removeTurnError",
    async (_event, sessionId: string, messageId: string) => {
      return store.removeTurnError(sessionId, messageId);
    },
  );

  ipcMain.handle(
    "agent:promoteQueuedPrompt",
    async (_event, sessionId: string, promptId: string) => {
      return store.promoteQueuedPrompt(sessionId, promptId);
    },
  );

  ipcMain.handle(
    "agent:deferQueuedPrompt",
    async (_event, sessionId: string, promptId: string) => {
      return store.deferQueuedPrompt(sessionId, promptId);
    },
  );

  ipcMain.handle(
    "agent:moveQueuedPromptToFront",
    async (_event, sessionId: string, promptId: string) => {
      return store.moveQueuedPromptToFront(sessionId, promptId);
    },
  );

  ipcMain.handle(
    "agent:setSessionProvider",
    async (_event, sessionId: string, providerId: string) => {
      return sessionForPresentation(await store.setSessionProvider(sessionId, providerId));
    },
  );

  ipcMain.handle(
    "agent:setComposerPrefs",
    async (
      _event,
      sessionId: string,
      patch: {
        runMode?: "agent" | "ask" | "plan" | "custom" | null;
        fsmGraphId?: string | null;
        infinite?: boolean | null;
        reasoningEffort?: ReasoningEffort | null;
      },
    ) => {
      return sessionForPresentation(await store.setComposerPrefs(sessionId, patch ?? {}));
    },
  );

  ipcMain.handle("agent:deleteSession", async (_event, sessionId: string) => {
    const deleted = store.deleteSession(sessionId);
    if (deleted) {
      coco.releaseSession(sessionId);
      void acpManager.releaseSession(sessionId).catch(() => {});
    }
    return deleted;
  });

  ipcMain.handle(
    "session:setArchived",
    async (
      _event,
      req: { sessionId: string; archived: boolean },
    ) => {
      if (
        !req ||
        typeof req.sessionId !== "string" ||
        typeof req.archived !== "boolean"
      ) {
        throw new Error("session:setArchived requires {sessionId, archived}");
      }
      const ok = store.setSessionArchived(req.sessionId, req.archived);
      if (ok && req.archived) {
        coco.releaseSession(req.sessionId);
        void acpManager.releaseSession(req.sessionId).catch(() => {});
      }
      return ok;
    },
  );

  ipcMain.handle(
    "agent:respondToolApproval",
    async (
      _event,
      req: { requestId: string; approved: boolean },
    ) => {
      return store.respondToolApproval(req);
    },
  );

  ipcMain.handle("agent:explainToolApproval", (_event, req: unknown) => {
    if (!req || typeof req !== "object" || !("requestId" in req) || !("sessionId" in req) ||
      typeof req.requestId !== "string" || typeof req.sessionId !== "string") return null;
    return store.explainToolApproval({ requestId: req.requestId, sessionId: req.sessionId });
  });

  ipcMain.handle("vcs:authRespond", async (_event, req: VcsAuthResponse) => {
    if (!req || typeof req.requestId !== "string" || !req.requestId) {
      throw new Error("vcs:authRespond requires {requestId, credentials}");
    }
    const accepted = resolveVcsAuthResponse(req);
    return { ok: accepted };
  });

  ipcMain.handle(
    "agent:respondUserAsk",
    async (
      _event,
      req: import("../agent/ipcTypes.js").UserAskResponseRequest,
    ) => {
      return store.respondUserAsk(req);
    },
  );

  ipcMain.handle("agent:respondHandoffPassword", async (event, requestId: unknown, raw: unknown) => {
    if (
      event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame ||
      typeof requestId !== "string" || !raw || typeof raw !== "object"
    ) return "expired";
    const value = raw as Record<string, unknown>;
    let submission: HandoffPasswordSubmission;
    if (value.kind === "saved" && typeof value.account === "string") {
      submission = { kind: "saved", account: value.account };
    } else if (value.kind === "manual" && typeof value.password === "string" &&
               (value.rememberAccount === undefined || typeof value.rememberAccount === "string")) {
      submission = {
        kind: "manual", password: value.password,
        ...(typeof value.rememberAccount === "string" ? { rememberAccount: value.rememberAccount } : {}),
      };
    } else return "unavailable";
    const status = await store.respondHandoffPassword(requestId, submission);
    if (status === "filled_not_saved") {
      appNotify({ title: t("Password filled"), body: t("The password could not be saved on this device."), inbox: false });
    }
    return status;
  });

  ipcMain.handle(
    "agent:approvePlan",
    async (_event, sessionId: string) => {
      if (typeof sessionId !== "string" || !sessionId.trim()) {
        return { ok: false as const, error: "Missing session id." };
      }
      return store.approvePlan(sessionId.trim());
    },
  );

  ipcMain.handle(
    "agent:discardPlan",
    async (_event, sessionId: string) => {
      if (typeof sessionId !== "string" || !sessionId.trim()) {
        return { ok: false as const, error: "Missing session id." };
      }
      return store.discardPlan(sessionId.trim());
    },
  );

  ipcMain.handle(
    "agent:listPendingToolApprovals",
    async (_event, sessionId: string) => {
      if (typeof sessionId !== "string" || !sessionId.trim()) return [];
      return store.listPendingToolApprovals(sessionId.trim());
    },
  );

  ipcMain.handle(
    "agent:listPendingUserAsks",
    async (_event, sessionId: string) => {
      if (typeof sessionId !== "string" || !sessionId.trim()) return [];
      return store.listPendingUserAsks(sessionId.trim());
    },
  );

  ipcMain.handle("workspace:list", async () => store.listWorkspaces());

  ipcMain.handle(
    "workspace:create",
    async (_event, req: { name: string; path: string }) => {
      return store.createWorkspace({ name: req.name, path: req.path });
    },
  );

  ipcMain.handle("workspace:listTemplates", async () =>
    store.listWorkspaceTemplates(),
  );

  ipcMain.handle(
    "workspace:inspectTemplateInit",
    async (
      _event,
      req: { path: string; templateId: WorkspaceTemplateId },
    ) => {
      if (
        !req ||
        typeof req.path !== "string" ||
        !req.path.trim() ||
        !isWorkspaceTemplateId(req.templateId)
      ) {
        throw new Error(
          "workspace:inspectTemplateInit requires {path, templateId}",
        );
      }
      return store.inspectWorkspaceInit(req);
    },
  );

  ipcMain.handle("workspace:createFromTemplate", (event, req: unknown) =>
    store.createWorkspaceFromTemplate(req, (progress) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send("workspace:initProgress", progress);
      }
    }),
  );

  ipcMain.handle("workspace:cancelTemplateInit", (_event, runId: unknown) => {
    if (typeof runId !== "string" || !runId) {
      throw new Error("workspace:cancelTemplateInit requires a runId");
    }
    return cancelWorkspaceTemplateInit(runId);
  });

  ipcMain.handle(
    "workspace:update",
    async (_event, req: { id: string; name?: string; path?: string }) => {
      return store.updateWorkspace(req);
    },
  );

  ipcMain.handle("workspace:delete", async (_event, workspaceId: string) => {
    return store.deleteWorkspace(workspaceId);
  });

  ipcMain.handle("workspace:listArchived", async () =>
    store.listArchivedWorkspaces(),
  );

  ipcMain.handle(
    "workspace:setArchived",
    async (
      _event,
      req: { workspaceId: string; archived: boolean },
    ) => {
      if (
        !req ||
        typeof req.workspaceId !== "string" ||
        typeof req.archived !== "boolean"
      ) {
        throw new Error("workspace:setArchived requires {workspaceId, archived}");
      }
      return store.setWorkspaceArchived(req.workspaceId, req.archived);
    },
  );

  ipcMain.handle("workspace:getActive", async () => {
    return store.getActiveWorkspaceId();
  });

  ipcMain.handle(
    "workspace:setActive",
    async (_event, workspaceId: string) => {
      return store.setActiveWorkspaceId(workspaceId);
    },
  );

  ipcMain.handle("workspace:pickFolder", async () => {
    const result = await dialog.showOpenDialog({
      properties: ["openDirectory", "createDirectory"],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0] ?? null;
  });

  for (const channel of ["list", "listRuns", "create", "update", "delete", "setEnabled", "daemonStatus", "installDaemon", "ensureDaemon", "repairDaemon", "stopDaemon", "uninstallDaemon"]) {
    ipcMain.handle(`loops:${channel}`, () => { throw new Error("Loops has been upgraded to Coco. Open Coco to manage your work and rules."); });
  }

  ipcMain.handle("tools:list", async () => {
    registerBuiltins();
    return listToolCatalogGrouped();
  });

  ipcMain.handle(
    "tools:setPermissionLevel",
    async (
      _event,
      req: { name?: unknown; level?: unknown },
    ) => {
      registerBuiltins();
      if (typeof req?.name !== "string" || !req.name.trim()) {
        throw new Error("tool name is required");
      }
      const level = req.level;
      if (level !== 0 && level !== 1 && level !== 2) {
        throw new Error("permission level must be 0, 1, or 2");
      }
      const updated = setToolCatalogPermission(
        req.name,
        level as PermissionLevel,
      );
      await persistToolPermissionOverrides();
      return updated;
    },
  );

  ipcMain.handle("tools:getShellSafety", () => {
    return getToolsConfigCached().shellSafety;
  });

  ipcMain.handle(
    "tools:setShellSafety",
    async (
      _event,
      req: { enabled?: unknown; fatalPolicy?: unknown },
    ) => {
      const patch: ShellSafetyOptions = {
        ...getToolsConfigCached().shellSafety,
      };
      if (req?.enabled !== undefined) {
        if (typeof req.enabled !== "boolean") {
          throw new Error("enabled must be a boolean");
        }
        patch.enabled = req.enabled;
      }
      if (req?.fatalPolicy !== undefined) {
        if (req.fatalPolicy !== "ask" && req.fatalPolicy !== "block") {
          throw new Error("fatalPolicy must be \"ask\" or \"block\"");
        }
        patch.fatalPolicy = req.fatalPolicy;
      }
      const updated = await patchToolsConfig({ shellSafety: patch });
      loadShellSafetyConfig(updated.shellSafety);
      return updated.shellSafety;
    },
  );

  ipcMain.handle(
    "tools:setOffer",
    async (
      _event,
      req: { name?: unknown; include?: unknown },
    ) => {
      registerBuiltins();
      if (typeof req?.name !== "string" || !req.name.trim()) {
        throw new Error("tool name is required");
      }
      if (typeof req?.include !== "boolean") {
        throw new Error("include must be a boolean");
      }
      const updated = setToolCatalogOffer(req.name.trim(), req.include);
      await persistToolOfferState();
      return updated;
    },
  );

  ipcMain.handle("tools:autoOrganizeOffers", async () => {
    registerBuiltins();
    const result = autoOrganizeToolOffers();
    await persistToolOfferState();
    return result;
  });

  ipcMain.handle(
    "tools:setDisplay",
    async (
      _event,
      req: { name?: unknown; visible?: unknown },
    ) => {
      registerBuiltins();
      if (typeof req?.name !== "string" || !req.name.trim()) {
        throw new Error("tool name is required");
      }
      if (typeof req?.visible !== "boolean") {
        throw new Error("visible must be a boolean");
      }
      const updated = setToolCatalogDisplay(req.name.trim(), req.visible);
      await patchToolsConfig({
        toolDisplayOverrides: getAllToolDisplayOverrides(),
      });
      return updated;
    },
  );

  ipcMain.handle("tools:hiddenCards", async () => {
    return listHiddenToolCards();
  });

  ipcMain.handle("mcp:list", async () => {
    return mcpManager.listRuntime();
  });

  ipcMain.handle(
    "mcp:upsert",
    async (_event, raw: unknown) => {
      const input = raw as McpServerUpsertInput;
      if (!input || typeof input !== "object") {
        throw new Error("MCP server payload is required");
      }
      if (typeof input.name !== "string" || !input.name.trim()) {
        throw new Error("MCP server name is required");
      }
      if (!input.transport || typeof input.transport !== "object") {
        throw new Error("MCP transport is required");
      }
      registerBuiltins();
      const upsert: McpServerUpsertInput = {
        name: input.name,
        enabled: input.enabled !== false,
        transport: input.transport,
      };
      if (typeof input.id === "string" && input.id.trim()) {
        upsert.id = input.id.trim();
      }
      const runtime = await mcpManager.upsertServer(upsert);
      return runtime;
    },
  );

  ipcMain.handle(
    "mcp:remove",
    async (_event, serverId: unknown) => {
      if (typeof serverId !== "string" || !serverId.trim()) {
        throw new Error("serverId is required");
      }
      const id = serverId.trim();
      await mcpManager.removeServer(id);
      const prefix = mcpToolNamePrefixForServer(id);
      const removedPerm = clearToolPermissionOverridesWithPrefix(prefix);
      const removedOffer = clearToolOfferOverridesWithPrefix(prefix);
      if (removedPerm.length > 0 || removedOffer.length > 0) {
        await persistToolOfferState();
      }
      return true;
    },
  );

  ipcMain.handle(
    "mcp:setEnabled",
    async (
      _event,
      req: { id?: unknown; enabled?: unknown },
    ) => {
      if (typeof req?.id !== "string" || !req.id.trim()) {
        throw new Error("id is required");
      }
      if (typeof req.enabled !== "boolean") {
        throw new Error("enabled must be a boolean");
      }
      registerBuiltins();
      const runtime = await mcpManager.setEnabled(req.id.trim(), req.enabled);
      return runtime;
    },
  );

  ipcMain.handle(
    "mcp:reconnect",
    async (_event, serverId: unknown) => {
      if (typeof serverId !== "string" || !serverId.trim()) {
        throw new Error("serverId is required");
      }
      registerBuiltins();
      return mcpManager.reconnect(serverId.trim());
    },
  );

  ipcMain.handle("mcp:reload", async () => {
    registerBuiltins();
    await mcpManager.reloadFromDisk();
    return mcpManager.listRuntime();
  });

  ipcMain.handle("skills:list", async () => {
    return skillManager.listRecords();
  });

  ipcMain.handle("skills:usageStats", async () => getSkillUsageStats());

  ipcMain.handle("skills:listRevisions", async (_event, skillId: unknown) => {
    if (typeof skillId !== "string" || !skillId.trim()) throw new Error("skillId is required");
    return skillManager.listRevisions(skillId.trim());
  });

  ipcMain.handle(
    "skills:readRevision",
    async (_event, req: { id?: unknown; revision?: unknown }) => {
      if (typeof req?.id !== "string" || typeof req.revision !== "number") {
        throw new Error("id and revision are required");
      }
      return skillManager.readRevision(req.id, req.revision);
    },
  );

  ipcMain.handle(
    "skills:restoreRevision",
    async (_event, req: { id?: unknown; revision?: unknown }) => {
      if (typeof req?.id !== "string" || typeof req.revision !== "number") {
        throw new Error("id and revision are required");
      }
      return skillManager.restoreRevision(req.id, req.revision);
    },
  );

  ipcMain.handle(
    "skills:setDeprecated",
    async (_event, req: { id?: unknown; deprecated?: unknown }) => {
      if (typeof req?.id !== "string" || typeof req.deprecated !== "boolean") {
        throw new Error("id and deprecated are required");
      }
      return req.deprecated
        ? skillManager.deprecateSkill(req.id, {})
        : skillManager.reactivateSkill(req.id);
    },
  );

  ipcMain.handle("skills:listProposals", async () => {
    const pending = await listSkillProposals({ status: "pending" });
    return pending.map((p) => describeSkillProposal(p, skillManager));
  });

  ipcMain.handle(
    "skills:resolveProposal",
    async (_event, req: { id?: unknown; decision?: unknown }) => {
      if (typeof req?.id !== "string" || (req.decision !== "accept" && req.decision !== "reject")) {
        throw new Error("id and decision (accept | reject) are required");
      }
      const result = await resolveSkillProposal(req.id, req.decision, skillManager);
      return { status: result.proposal.status, applied: result.applied.length };
    },
  );

  ipcMain.handle("skills:curationStatus", async () => {
    return skillCuration ? skillCuration.status() : { running: false };
  });

  ipcMain.handle("skills:curateNow", async () => {
    if (!skillCuration) throw new Error("Skill curation is not available.");
    const result = await skillCuration.runNow();
    return skillCuration.status().then((status) => ({ ...status, ran: result !== null }));
  });

  ipcMain.handle("skills:cancelCuration", async () => {
    return { cancelled: skillCuration ? skillCuration.cancel() : false };
  });

  ipcMain.handle("skills:compileRoutine", async (_event, raw: unknown) => {
    if (!skillCuration) throw new Error("Skill curation is not available.");
    const ref =
      typeof raw === "string"
        ? raw.trim()
        : raw && typeof raw === "object" && typeof (raw as { ref?: unknown }).ref === "string"
          ? (raw as { ref: string }).ref.trim()
          : "";
    if (!ref) throw new Error("Skill id or name is required.");
    return skillCuration.compileRoutineNow(ref);
  });

  ipcMain.handle("skills:listRoutines", async () => {
    const records = skillManager.listRecords();
    const byId = new Map(records.map((r) => [r.id, r]));
    const routines: Array<{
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
    }> = [];

    for (const skill of records) {
      if (skill.status === "deprecated") continue;
      const found = await discoverSkillRoutines(skill);
      for (const entry of found) {
        let source = "";
        try {
          source = (await readFile(entry.absolutePath, "utf8")).slice(0, 64_000);
        } catch {
        }
        let testCount = 0;
        if (entry.testPath) {
          try {
            const parsed = JSON.parse(await readFile(entry.testPath, "utf8")) as {
              cases?: unknown[];
            };
            if (Array.isArray(parsed.cases)) testCount = parsed.cases.length;
          } catch {
          }
        }
        routines.push({
          skillId: skill.id,
          skillName: skill.name,
          ...(skill.project ? { project: skill.project } : {}),
          routineId: entry.id,
          title: entry.meta.title,
          description: entry.meta.description,
          mode: entry.meta.mode,
          relativePath: entry.relativePath,
          hasTests: Boolean(entry.testPath),
          testCount,
          source,
        });
      }
    }

    routines.sort((a, b) =>
      a.skillName.localeCompare(b.skillName) || a.routineId.localeCompare(b.routineId),
    );

    const skillsDir = join(resolveAppDataRoot(), "skills");
    const activeRoutineSkillIds = new Set(routines.map((r) => r.skillId));
    const rawState = await loadRoutineCompileState(skillsDir);
    const pruned = pruneRoutineCompileState(rawState, {
      recordsById: byId,
      activeRoutineSkillIds,
      now: Date.now(),
    });
    if (pruned.removedCount > 0) {
      await saveRoutineCompileState(skillsDir, pruned.state).catch(() => {});
    }
    const evaluated = Object.entries(pruned.state.evaluated)
      .map(([skillId, item]) => {
        const record = byId.get(skillId);
        if (!record) return null;
        return {
          skillId,
          skillName: record.name,
          at: item.at,
          revision: item.revision,
          currentRevision: record.revision,
          status: item.status,
          reason: item.reason,
          ...(item.proposalId ? { proposalId: item.proposalId } : {}),
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .sort((a, b) => b.at - a.at);

    return { routines, evaluated };
  });

  ipcMain.handle("skills:testRoutine", async (_event, raw: unknown) => {
    const req =
      raw && typeof raw === "object"
        ? (raw as { skillId?: unknown; routineId?: unknown })
        : {};
    const skillId = typeof req.skillId === "string" ? req.skillId.trim() : "";
    const routineId =
      typeof req.routineId === "string" ? req.routineId.trim() : undefined;
    if (!skillId) throw new Error("Skill id is required.");
    const skill = skillManager.getRecord(skillId);
    if (!skill) throw new Error(`Skill not found: ${skillId}`);
    const run = await runSkillRoutineTests({
      skill,
      ...(routineId ? { routineId } : {}),
    });
    if (!("results" in run)) {
      return {
        ok: false,
        total: 0,
        passed: 0,
        failed: 0,
        errorMessage: run.errorMessage,
        results: [],
      };
    }
    return {
      ok: run.ok,
      total: run.total,
      passed: run.passed,
      failed: run.failed,
      results: run.results.map((r) => ({
        name: r.name,
        passed: r.passed,
        durationMs: r.durationMs,
        failures: r.failures,
      })),
    };
  });

  ipcMain.handle(
    "skills:upsert",
    async (_event, raw: unknown) => {
      const input = raw as SkillUpsertInput;
      if (!input || typeof input !== "object") {
        throw new Error("Skill payload is required");
      }
      if (typeof input.name !== "string" || !input.name.trim()) {
        throw new Error("Skill name is required");
      }
      if (typeof input.description !== "string" || !input.description.trim()) {
        throw new Error("Skill description is required");
      }
      const upsert: SkillUpsertInput = {
        name: input.name,
        description: input.description,
        body: typeof input.body === "string" ? input.body : "",
        enabled: input.enabled !== false,
      };
      if (typeof input.project === "string") {
        upsert.project = input.project.trim();
      }
      if (typeof input.id === "string" && input.id.trim()) {
        upsert.id = input.id.trim();
      }
      return skillManager.upsertSkill(upsert);
    },
  );

  ipcMain.handle(
    "skills:remove",
    async (_event, skillId: unknown) => {
      if (typeof skillId !== "string" || !skillId.trim()) {
        throw new Error("skillId is required");
      }
      await skillManager.removeSkill(skillId.trim());
      return true;
    },
  );

  ipcMain.handle(
    "skills:setEnabled",
    async (
      _event,
      req: { id?: unknown; enabled?: unknown },
    ) => {
      if (typeof req?.id !== "string" || !req.id.trim()) {
        throw new Error("id is required");
      }
      if (typeof req.enabled !== "boolean") {
        throw new Error("enabled must be a boolean");
      }
      return skillManager.setEnabled(req.id.trim(), req.enabled);
    },
  );

  const pendingSkillZipOverwrites = new Map<string, string>();
  ipcMain.handle(
    "skills:installZip",
    async (
      event,
      raw?: { overwriteToken?: unknown },
    ): Promise<SkillInstallResult | SkillInstallConflict | null> => {
      const token =
        typeof raw?.overwriteToken === "string" ? raw.overwriteToken : "";
      if (token) {
        const pendingPath = pendingSkillZipOverwrites.get(token);
        pendingSkillZipOverwrites.delete(token);
        if (!pendingPath) throw new Error("The skill package is no longer pending. Choose it again.");
        return skillManager.installFromZip(pendingPath, { overwrite: true, enabled: true });
      }
      const win = BrowserWindow.fromWebContents(event.sender);
      const dialogOpts: Electron.OpenDialogOptions = {
        title: t("Install skill package"),
        properties: ["openFile"],
        filters: [{ name: t("Skill package"), extensions: ["zip"] }],
      };
      const result = win
        ? await dialog.showOpenDialog(win, dialogOpts)
        : await dialog.showOpenDialog(dialogOpts);
      if (result.canceled || result.filePaths.length === 0) {
        return null;
      }
      const zipPath = result.filePaths[0]!;
      try {
        return await skillManager.installFromZip(zipPath, {
          overwrite: false,
          enabled: true,
        });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Failed to install skill.";
        if (!/already installed|already exists/i.test(message)) throw err;
        pendingSkillZipOverwrites.clear();
        const conflictToken = randomUUID();
        pendingSkillZipOverwrites.set(conflictToken, zipPath);
        return {
          conflict: true,
          token: conflictToken,
          message: message.replace(/\s*Pass overwrite=true to replace\.?$/, ""),
        };
      }
    },
  );

  async function resolveHooksWorkspacePath(raw?: unknown): Promise<string> {
    if (
      raw &&
      typeof raw === "object" &&
      !Array.isArray(raw) &&
      typeof (raw as Record<string, unknown>).workspacePath === "string"
    ) {
      return ((raw as Record<string, unknown>).workspacePath as string).trim();
    }
    return resolveActiveWorkspacePath();
  }

  ipcMain.handle("hooks:list", async (_event, raw?: unknown) => {
    const workspacePath = await resolveHooksWorkspacePath(raw);
    return hooksService.list(workspacePath);
  });

  ipcMain.handle("hooks:reload", async (_event, raw?: unknown) => {
    const workspacePath = await resolveHooksWorkspacePath(raw);
    return hooksService.reload(workspacePath);
  });

  ipcMain.handle("hooks:saveUser", async (_event, raw: unknown) => {
    const req =
      raw && typeof raw === "object" && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : {};
    const workspacePath = await resolveHooksWorkspacePath(req);
    const config = parseHooksFile(req.config);
    return hooksService.saveUserConfig(workspacePath, config);
  });

  ipcMain.handle("hooks:saveProject", async (_event, raw: unknown) => {
    const req =
      raw && typeof raw === "object" && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : {};
    const workspacePath = await resolveHooksWorkspacePath(req);
    const config = parseHooksFile(req.config);
    return hooksService.saveProjectConfig(workspacePath, config);
  });

  ipcMain.handle("hooks:trustFile", async (_event, raw: unknown) => {
    const req =
      raw && typeof raw === "object" && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : {};
    const filePath =
      typeof req.filePath === "string" ? req.filePath.trim() : "";
    if (!filePath) throw new Error("filePath is required.");
    const workspacePath = await resolveHooksWorkspacePath(req);
    return hooksService.trustFile(workspacePath, filePath);
  });

  ipcMain.handle("hooks:revokeFile", async (_event, raw: unknown) => {
    const req =
      raw && typeof raw === "object" && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : {};
    const filePath =
      typeof req.filePath === "string" ? req.filePath.trim() : "";
    if (!filePath) throw new Error("filePath is required.");
    const workspacePath = await resolveHooksWorkspacePath(req);
    return hooksService.revokeFile(workspacePath, filePath);
  });

  ipcMain.handle("hooks:test", async (_event, raw: unknown) => {
    const req =
      raw && typeof raw === "object" && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : {};
    const event =
      typeof req.event === "string" && isHookEventName(req.event)
        ? req.event
        : null;
    const handler = normalizeHookHandler(req.handler);
    if (!event || !handler) {
      throw new Error("Invalid hook test request.");
    }
    const workspacePath = await resolveHooksWorkspacePath(req);
    let llmClient:
      | Awaited<ReturnType<typeof resolveClient>>
      | undefined;
    if (handler.type === "prompt" || handler.type === "agent") {
      try {
        llmClient = await resolveClient(appDataRoot, workspacePath, undefined, {
          fallbackIfMissing: true,
        });
      } catch {
        llmClient = undefined;
      }
    }
    const testRequest: HookTestRequest = {
      event,
      handler,
      workspacePath,
      ...(typeof req.matcher === "string" && req.matcher.trim()
        ? { matcher: req.matcher.trim() }
        : {}),
      ...(typeof req.if === "string" && req.if.trim()
        ? { if: req.if.trim() }
        : {}),
      ...(req.samplePayload &&
      typeof req.samplePayload === "object" &&
      !Array.isArray(req.samplePayload)
        ? { samplePayload: req.samplePayload as Record<string, unknown> }
        : {}),
    };
    return hooksService.testHook(testRequest, {
      ...(llmClient ? { llmClient } : {}),
    });
  });

  ipcMain.handle("memory:get", async (): Promise<UserMemorySnapshot> => {
    return loadUserMemory();
  });

  ipcMain.handle("knowledge:list", async (): Promise<KnowledgeListSnapshot> => knowledgeBase.snapshot());

  ipcMain.handle("knowledge:import", async (_event, raw: unknown): Promise<KnowledgeImportResult> => {
    const request = raw as Partial<KnowledgeImportRequest> | null;
    if (typeof request?.category !== "string" || !Array.isArray(request.files) ||
        request.files.some((file) => typeof file?.name !== "string" || typeof file?.content !== "string")) {
      throw new Error("Invalid knowledge import request.");
    }
    return knowledgeBase.importDocuments({ category: request.category, files: request.files });
  });

  ipcMain.handle("knowledge:read", async (_event, raw: unknown): Promise<KnowledgeDocView | null> => {
    const id = raw && typeof raw === "object" ? (raw as { id?: unknown }).id : undefined;
    if (typeof id !== "string") throw new Error("id must be a string");
    const doc = knowledgeBase.getDoc(id);
    return doc ? toKnowledgeDocView(doc) : null;
  });

  ipcMain.handle("knowledge:revert", async (_event, raw: unknown): Promise<KnowledgeListSnapshot> => {
    const id = raw && typeof raw === "object" ? (raw as { id?: unknown }).id : undefined;
    if (typeof id !== "string") throw new Error("id must be a string");
    const result = knowledgeBase.revertToBuiltin(id);
    if (!result.ok) throw new Error(result.message);
    return knowledgeBase.snapshot();
  });

  ipcMain.handle(
    "memory:save",
    async (_event, raw: unknown): Promise<UserMemorySnapshot> => {
      const profile =
        raw && typeof raw === "object" && !Array.isArray(raw)
          ? (raw as { profile?: unknown }).profile
          : undefined;
      if (typeof profile !== "string") {
        throw new Error("profile must be a string");
      }
      return setUserMemoryProfile(profile);
    },
  );

  ipcMain.handle("memory:clear", async (): Promise<UserMemorySnapshot> => {
    return clearUserMemory();
  });

  ipcMain.handle("agentRules:list", async (): Promise<AgentRulesSnapshot> => {
    return loadAgentRules();
  });

  ipcMain.handle(
    "agentRules:save",
    async (_event, raw: unknown): Promise<AgentRulesSnapshot> => {
      const rules =
        raw && typeof raw === "object" && !Array.isArray(raw)
          ? (raw as { rules?: unknown }).rules
          : undefined;
      if (!Array.isArray(rules)) {
        throw new Error("rules must be an array");
      }
      return saveAgentRules(rules);
    },
  );

  async function resolveProjectMemoryWorkspacePath(
    raw: unknown,
  ): Promise<string> {
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      const rec = raw as { workspacePath?: unknown; workspaceId?: unknown };
      if (typeof rec.workspacePath === "string" && rec.workspacePath.trim()) {
        return assertWorkspacePath(rec.workspacePath);
      }
      if (typeof rec.workspaceId === "string" && rec.workspaceId.trim()) {
        const workspaceId = rec.workspaceId.trim();
        const ws = store.listWorkspaces().find((w) => w.id === workspaceId);
        if (!ws) throw new Error(`Unknown workspace: ${workspaceId}`);
        return assertWorkspacePath(ws.path);
      }
    }
    const activeId = await store.getActiveWorkspaceId();
    if (!activeId) throw new Error("No active workspace");
    const ws = store.listWorkspaces().find((w) => w.id === activeId);
    if (!ws) throw new Error("Active workspace not found");
    return assertWorkspacePath(ws.path);
  }

  ipcMain.handle(
    "projectMemory:get",
    async (_event, raw: unknown): Promise<ProjectMemorySnapshot> => {
      const workspacePath = await resolveProjectMemoryWorkspacePath(raw ?? {});
      return loadProjectMemory(workspacePath);
    },
  );

  ipcMain.handle(
    "projectMemory:save",
    async (_event, raw: unknown): Promise<ProjectMemorySnapshot> => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new Error("Invalid project memory save payload");
      }
      const rec = raw as { body?: unknown; workspacePath?: unknown; workspaceId?: unknown };
      if (typeof rec.body !== "string") {
        throw new Error("body must be a string");
      }
      const workspacePath = await resolveProjectMemoryWorkspacePath(rec);
      return setProjectMemoryBody(workspacePath, rec.body);
    },
  );

  ipcMain.handle(
    "projectMemory:clear",
    async (_event, raw: unknown): Promise<ProjectMemorySnapshot> => {
      const workspacePath = await resolveProjectMemoryWorkspacePath(raw ?? {});
      return clearProjectMemory(workspacePath);
    },
  );

  function assertWorkspacePath(raw: unknown): string {
    if (typeof raw !== "string" || !raw.trim()) {
      throw new Error("workspacePath is required");
    }
    const cwd = raw.trim();
    if (!isAbsolute(cwd)) {
      throw new Error("workspacePath must be absolute");
    }
    return cwd;
  }

  function normalizeCommitPaths(raw: unknown): string[] | undefined {
    if (!Array.isArray(raw)) return undefined;
    const paths = raw
      .filter((entry): entry is string => typeof entry === "string")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0 && !entry.startsWith("-"));
    return paths.length > 0 ? paths : undefined;
  }

  async function resolveLlmClientForWorkspace(
    workspacePath: string,
    providerId?: string,
  ): Promise<import("../llm/types.js").OpenAiCompatibleClientConfig> {
    const settings = withSettingsDefaults(
      await readWorkspaceSettings(appDataRoot),
    );
    const wanted = providerId?.trim();
    const fromSession = wanted
      ? settings.providers.find((p) => p.id === wanted)
      : undefined;
    const provider = fromSession ?? resolveActiveProvider(settings);
    let envKey: string | null = null;
    try {
      const raw = readFileSync(join(workspacePath, ".env"), "utf8");
      for (const line of raw.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const eq = trimmed.indexOf("=");
        if (eq < 0) continue;
        if (trimmed.slice(0, eq) === "JELLYBOT_API_KEY") {
          const value = trimmed.slice(eq + 1).trim();
          envKey = value.length > 0 ? value : null;
          break;
        }
      }
    } catch {
    }
    const apiKey =
      (await readApiKeyFromStore(provider.id)) ??
      envKey ??
      process.env.JELLYBOT_API_KEY?.trim() ??
      "";
    if (!apiKey) {
      throw new Error(
        `Missing API key for provider "${provider.name}". Add it in Setting.`,
      );
    }
    return {
      baseUrl: provider.baseUrl,
      apiKey,
      model: provider.modelId,
      ...(provider.apiProtocol ? { apiProtocol: provider.apiProtocol } : {}),
      ...(provider.rawEndpoint === true ? { rawEndpoint: true } : {}),
    };
  }

  ipcMain.handle(
    "git:workingTreeStats",
    async (_event, workspacePath: unknown): Promise<WorkingTreeStats> => {
      const cwd = assertWorkspacePath(workspacePath);
      return getWorkingTreeStats(cwd);
    },
  );

  ipcMain.handle(
    "git:pathsDiffStats",
    async (_event, paths: unknown): Promise<PathDiffStats[]> => {
      if (!Array.isArray(paths)) return [];
      const absolutePaths = paths.filter(
        (p): p is string => typeof p === "string" && p.trim().length > 0,
      );
      return getPathsDiffStats(absolutePaths);
    },
  );

  ipcMain.handle(
    "git:listChanges",
    async (_event, workspacePath: unknown): Promise<WorkingTreeChangesResult> => {
      const cwd = assertWorkspacePath(workspacePath);
      return listWorkingTreeChanges(cwd);
    },
  );

  ipcMain.handle(
    "git:pathDiff",
    async (
      _event,
      workspacePath: unknown,
      relativePath: unknown,
    ): Promise<WorkingTreePathDiff> => {
      const cwd = assertWorkspacePath(workspacePath);
      if (typeof relativePath !== "string" || !relativePath.trim()) {
        throw new Error("relativePath must be a non-empty string");
      }
      return getWorkingTreePathDiff(cwd, relativePath);
    },
  );

  ipcMain.handle(
    "workspaceChanges:open",
    async (
      event,
      workspacePath: unknown,
      relativePath?: unknown,
      rawCheckpoint?: unknown,
    ): Promise<{ ok: true }> => {
      const cwd = assertWorkspacePath(workspacePath);
      const owner = BrowserWindow.fromWebContents(event.sender);
      let checkpoint: OpenWorkspaceChangesCheckpoint | undefined;
      if (rawCheckpoint && typeof rawCheckpoint === "object") {
        const rec = rawCheckpoint as Record<string, unknown>;
        const sessionId = typeof rec.sessionId === "string" ? rec.sessionId.trim() : "";
        const turnAnchorMessageId =
          typeof rec.turnAnchorMessageId === "string"
            ? rec.turnAnchorMessageId.trim()
            : "";
        const pathKey = typeof rec.pathKey === "string" ? rec.pathKey.trim() : "";
        if (sessionId && turnAnchorMessageId) {
          checkpoint = {
            sessionId,
            turnAnchorMessageId,
            ...(pathKey ? { pathKey } : {}),
          };
        }
      }
      openWorkspaceChangesWindow({
        workspacePath: cwd,
        relativePath:
          typeof relativePath === "string" && relativePath.trim()
            ? relativePath.trim()
            : undefined,
        checkpoint,
        owner,
        iconPath: resolveAppIconPath(),
      });
      return { ok: true };
    },
  );

  ipcMain.handle(
    "turnCheckpoint:listForSession",
    async (_event, sessionId: unknown) => {
      if (typeof sessionId !== "string" || !sessionId.trim()) return [];
      const id = sessionId.trim();
      const session = store.getSession(id);
      const blobRoot =
        getTurnCheckpointConfig()?.blobRoot ?? turnCheckpointBlobRoot(appDataRoot);
      return listTurnCheckpointsForSession(
        store.database,
        blobRoot,
        id,
        session?.workspacePath,
      );
    },
  );

  ipcMain.handle(
    "turnCheckpoint:get",
    async (_event, sessionId: unknown, turnAnchorMessageId: unknown) => {
      if (
        typeof sessionId !== "string" ||
        !sessionId.trim() ||
        typeof turnAnchorMessageId !== "string" ||
        !turnAnchorMessageId.trim()
      ) {
        return null;
      }
      const id = sessionId.trim();
      const anchor = turnAnchorMessageId.trim();
      const session = store.getSession(id);
      const blobRoot =
        getTurnCheckpointConfig()?.blobRoot ?? turnCheckpointBlobRoot(appDataRoot);
      return getTurnCheckpointSummary(
        store.database,
        blobRoot,
        id,
        anchor,
        session?.workspacePath,
      );
    },
  );

  ipcMain.handle(
    "turnCheckpoint:getDiff",
    async (
      _event,
      sessionId: unknown,
      turnAnchorMessageId: unknown,
      pathKey: unknown,
    ) => {
      if (
        typeof sessionId !== "string" ||
        !sessionId.trim() ||
        typeof turnAnchorMessageId !== "string" ||
        !turnAnchorMessageId.trim() ||
        typeof pathKey !== "string" ||
        !pathKey.trim()
      ) {
        return { before: "", after: "", binary: false, truncated: false, missing: true };
      }
      const blobRoot =
        getTurnCheckpointConfig()?.blobRoot ?? turnCheckpointBlobRoot(appDataRoot);
      return getTurnCheckpointFileDiff(
        store.database,
        blobRoot,
        sessionId.trim(),
        turnAnchorMessageId.trim(),
        pathKey.trim(),
      );
    },
  );

  ipcMain.handle("turnCheckpoint:apply", async (_event, raw: unknown) => {
    const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
    const sessionId = typeof rec?.sessionId === "string" ? rec.sessionId.trim() : "";
    const turnAnchorMessageId =
      typeof rec?.turnAnchorMessageId === "string"
        ? rec.turnAnchorMessageId.trim()
        : "";
    const direction = rec?.direction === "reapply" ? "reapply" : rec?.direction === "revert" ? "revert" : null;
    const conflictPolicy =
      rec?.conflictPolicy === "abort" ||
      rec?.conflictPolicy === "skip" ||
      rec?.conflictPolicy === "cascade" ||
      rec?.conflictPolicy === "overwrite"
        ? rec.conflictPolicy
        : null;
    if (!sessionId || !turnAnchorMessageId || !direction || !conflictPolicy) {
      throw new Error("Invalid turnCheckpoint:apply request");
    }
    if (store.isTurnActive(sessionId)) {
      return {
        ok: false,
        appliedCount: 0,
        skippedAlreadyCount: 0,
        skippedTooLargeCount: 0,
        skippedMissingBlobCount: 0,
        skippedConflictCount: 0,
        trashedCount: 0,
        conflicts: [],
        checkpoint: null,
        affectedPaths: [],
        error: "Wait for the current turn to finish.",
      };
    }
    const session = store.getSession(sessionId);
    if (!session) {
      return {
        ok: false,
        appliedCount: 0,
        skippedAlreadyCount: 0,
        skippedTooLargeCount: 0,
        skippedMissingBlobCount: 0,
        skippedConflictCount: 0,
        trashedCount: 0,
        conflicts: [],
        checkpoint: null,
        affectedPaths: [],
        error: "Session not found.",
      };
    }
    const settings = withSettingsDefaults(await readWorkspaceSettings(appDataRoot));
    const pathKeys = Array.isArray(rec?.pathKeys)
      ? rec.pathKeys.filter((k): k is string => typeof k === "string" && k.length > 0)
      : undefined;
    const dirtyPaths = Array.isArray(rec?.dirtyPaths)
      ? rec.dirtyPaths.filter((p): p is string => typeof p === "string" && p.length > 0)
      : undefined;
    const request: TurnCheckpointApplyRequest = {
      sessionId,
      turnAnchorMessageId,
      direction,
      conflictPolicy,
      ...(pathKeys && pathKeys.length > 0 ? { pathKeys } : {}),
      ...(dirtyPaths && dirtyPaths.length > 0 ? { dirtyPaths } : {}),
    };
    const cfg = getTurnCheckpointConfig();
    const blobRoot = cfg?.blobRoot ?? turnCheckpointBlobRoot(appDataRoot);
    return applyTurnCheckpoint({
      db: store.database,
      blobRoot,
      workspacePath: session.workspacePath,
      fullPermissionsEnabled: settings.fullPermissionsDefault,
      request,
      trashItem: (abs) => shell.trashItem(abs),
      ...(cfg?.onChanged ? { onChanged: cfg.onChanged } : {}),
    });
  });

  ipcMain.handle("workspaceChanges:close", async (): Promise<{ ok: true }> => {
    closeWorkspaceChangesWindow();
    return { ok: true };
  });

  registerDirectoryHistoryIpc(resolveAppIconPath);

  ipcMain.handle(
    "fileReader:open",
    async (event, targetPath: unknown): Promise<{ ok: true }> => {
      if (typeof targetPath !== "string" || !targetPath.trim()) {
        throw new Error("targetPath must be a non-empty string");
      }
      const owner = BrowserWindow.fromWebContents(event.sender);
      openFileReaderWindow({
        path: targetPath,
        owner,
        iconPath: resolveAppIconPath(),
      });
      return { ok: true };
    },
  );

  ipcMain.handle(
    "git:prepareCommit",
    async (
      _event,
      workspacePath: unknown,
      providerId: unknown,
      paths: unknown,
    ): Promise<PrepareCommitResult> => {
      const cwd = assertWorkspacePath(workspacePath);
      const scope = normalizeCommitPaths(paths);
      const context = await collectCommitContext(cwd, scope);
      if (!context) {
        throw new Error("No changes to commit");
      }
      const stats: WorkingTreeStats = {
        isRepo: true,
        insertions: context.insertions,
        deletions: context.deletions,
        dirtyFileCount: context.dirtyFileCount,
        aheadCount: 0,
        behindCount: 0,
      };
      try {
        const client = await resolveLlmClientForWorkspace(
          cwd,
          typeof providerId === "string" ? providerId : undefined,
        );
        const generated = await generateCommitMessage({
          workspacePath: cwd,
          context,
          client,
        });
        return {
          draftMessage: generated.message,
          messageSource: generated.source,
          stats,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        agentLogWarn("git.commit_message.unavailable", {
          workspacePath: cwd,
          message,
        });
        return {
          draftMessage: fallbackCommitMessage(stats),
          messageSource: "fallback",
          stats,
        };
      }
    },
  );

  ipcMain.handle(
    "git:commit",
    async (_event, req: unknown): Promise<CommitResult> => {
      if (!req || typeof req !== "object" || Array.isArray(req)) {
        throw new Error("Invalid commit request");
      }
      const body = req as {
        workspacePath?: unknown;
        message?: unknown;
        paths?: unknown;
      };
      const cwd = assertWorkspacePath(body.workspacePath);
      if (typeof body.message !== "string") {
        throw new Error("message must be a string");
      }
      const scope = normalizeCommitPaths(body.paths);
      const created = await commitPaths(cwd, body.message, scope);
      invalidateVcsStatusCache(cwd);
      broadcastToRenderer("vcs:changed", { rootPath: cwd });
      return {
        ok: true,
        hash: created.hash,
        shortHash: created.shortHash,
        message: created.message,
        subject: created.subject,
        vcs: created.vcs,
      };
    },
  );

  ipcMain.handle(
    "git:push",
    async (
      _event,
      workspacePath: unknown,
    ): Promise<{ ok: boolean; message?: string; output?: string }> => {
      const cwd = assertWorkspacePath(workspacePath);
      const result = await pushToRemote(cwd);
      if (result.ok) {
        broadcastToRenderer("vcs:changed", { rootPath: cwd });
      }
      return result;
    },
  );

  ipcMain.handle(
    "git:pull",
    async (_event, workspacePath: unknown): Promise<GitPullResult> => {
      const cwd = assertWorkspacePath(workspacePath);
      const result = await pullLatest(cwd);
      if (result.ok || "conflicts" in result) {
        invalidateVcsStatusCache(cwd);
        broadcastToRenderer("vcs:changed", { rootPath: cwd });
      }
      return result;
    },
  );

  ipcMain.handle(
    "git:abortMerge",
    async (
      _event,
      workspacePath: unknown,
    ): Promise<GitAbortMergeResult> => {
      const cwd = assertWorkspacePath(workspacePath);
      const result = await abortMerge(cwd);
      if (result.ok) {
        invalidateVcsStatusCache(cwd);
        broadcastToRenderer("vcs:changed", { rootPath: cwd });
      }
      return result;
    },
  );

  ipcMain.handle(
    "git:branchInfo",
    async (_event, workspacePath: unknown): Promise<BranchInfo> => {
      const cwd = assertWorkspacePath(workspacePath);
      return getBranchInfo(cwd);
    },
  );

  ipcMain.handle(
    "git:pullPreview",
    async (_event, workspacePath: unknown): Promise<PullPreview> => {
      const cwd = assertWorkspacePath(workspacePath);
      return getPullPreview(cwd);
    },
  );

  ipcMain.handle(
    "git:resolveConflict",
    async (
      _event,
      req: unknown,
    ): Promise<ResolveConflictResult> => {
      if (!req || typeof req !== "object" || Array.isArray(req)) {
        throw new Error("Invalid conflict request");
      }
      const body = req as {
        workspacePath?: unknown;
        path?: unknown;
        choice?: unknown;
      };
      const cwd = assertWorkspacePath(body.workspacePath);
      if (typeof body.path !== "string" || !body.path.trim()) {
        throw new Error("path must be a non-empty string");
      }
      const choice = body.choice;
      if (choice !== "mine" && choice !== "theirs" && choice !== "both") {
        throw new Error("choice must be mine, theirs or both");
      }
      const result = await resolveMergeConflict(cwd, body.path, choice);
      invalidateVcsStatusCache(cwd);
      broadcastToRenderer("vcs:changed", { rootPath: cwd });
      return result;
    },
  );

  ipcMain.handle(
    "git:finishMerge",
    async (_event, workspacePath: unknown): Promise<FinishMergeResult> => {
      const cwd = assertWorkspacePath(workspacePath);
      const result = await finishMerge(cwd);
      if (result.ok) {
        invalidateVcsStatusCache(cwd);
        broadcastToRenderer("vcs:changed", { rootPath: cwd });
      }
      return result;
    },
  );

  ipcMain.handle(
    "git:backgroundFetch",
    async (_event, workspacePath: unknown): Promise<{ ok: boolean }> => {
      const cwd = assertWorkspacePath(workspacePath);
      const ok = await backgroundFetch(cwd);
      if (ok) {
        invalidateVcsStatusCache(cwd);
        broadcastToRenderer("vcs:changed", { rootPath: cwd });
      }
      return { ok };
    },
  );

  ipcMain.handle(
    "vcs:footerTargets",
    async (
      _event,
      workspacePath: unknown,
    ): Promise<{ svn: boolean; gitRoot: string | null }> => {
      const cwd = assertWorkspacePath(workspacePath);
      return resolveFooterVcsTargets(cwd);
    },
  );

  ipcMain.handle(
    "git:behindCount",
    async (
      _event,
      workspacePath: unknown,
    ): Promise<{ behindCount: number }> => {
      const cwd = assertWorkspacePath(workspacePath);
      return { behindCount: await getGitBehindCount(cwd) };
    },
  );

  ipcMain.handle(
    "svn:updateAvailable",
    async (
      _event,
      workspacePath: unknown,
    ): Promise<{ available: boolean }> => {
      const cwd = assertWorkspacePath(workspacePath);
      return { available: await isSvnUpdateAvailable(cwd) };
    },
  );

  /**
   * Streaming `svn update`: progress is pushed on SVN_UPDATE_EVENT so the panel
   * can list every path as it lands, and Stop can kill the child mid-run.
   */
  const SVN_UPDATE_EVENT = "vcs:svnUpdate:event";
  const activeSvnUpdates = new Map<string, { cancel: () => void }>();

  const normalizeSvnUpdatePaths = (raw: unknown): string[] => {
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((entry): entry is string => typeof entry === "string")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0 && !entry.startsWith("-"));
  };

  ipcMain.handle(
    "vcs:svnUpdate:start",
    async (
      _event,
      req: unknown,
    ): Promise<{ ok: boolean; message?: string }> => {
      const body = req as {
        rootPath?: unknown;
        runId?: unknown;
        paths?: unknown;
      };
      const cwd = assertWorkspacePath(body.rootPath);
      const runId = typeof body.runId === "string" ? body.runId.trim() : "";
      if (!runId) throw new Error("runId must be a non-empty string");
      if (activeSvnUpdates.has(runId)) {
        return { ok: false, message: "This update is already running." };
      }

      const run = startSvnUpdate({
        root: cwd,
        paths: normalizeSvnUpdatePaths(body.paths),
        onEvent: (event) => {
          broadcastToRenderer(SVN_UPDATE_EVENT, { runId, event });
          if (event.type === "done" || event.type === "error" || event.type === "stopped") {
            invalidateVcsStatusCache(cwd);
            broadcastToRenderer("vcs:changed", { rootPath: cwd });
          }
        },
      });
      activeSvnUpdates.set(runId, { cancel: run.cancel });
      void run.finished.then(() => {
        activeSvnUpdates.delete(runId);
      });
      return { ok: true };
    },
  );

  ipcMain.handle(
    "vcs:svnUpdate:cancel",
    async (_event, runId: unknown): Promise<{ ok: boolean }> => {
      if (typeof runId !== "string" || !runId.trim()) return { ok: false };
      const active = activeSvnUpdates.get(runId.trim());
      if (!active) return { ok: false };
      active.cancel();
      return { ok: true };
    },
  );

  ipcMain.handle(
    "vcs:svnUpdate:resolveConflict",
    async (
      _event,
      req: unknown,
    ): Promise<{ ok: true; remaining: string[] } | { ok: false; message: string }> => {
      const body = req as {
        rootPath?: unknown;
        path?: unknown;
        choice?: unknown;
      };
      const cwd = assertWorkspacePath(body.rootPath);
      if (typeof body.path !== "string" || !body.path.trim()) {
        throw new Error("path must be a non-empty string");
      }
      const choice = body.choice;
      if (
        choice !== "mine" &&
        choice !== "theirs" &&
        choice !== "both" &&
        choice !== "working"
      ) {
        throw new Error("choice must be mine, theirs, both or working");
      }
      const result = await resolveSvnConflict(cwd, body.path, choice);
      invalidateVcsStatusCache(cwd);
      broadcastToRenderer("vcs:changed", { rootPath: cwd });
      return result;
    },
  );

  ipcMain.handle(
    "attachments:pickFiles",
    async (
      _event,
      mode: "images" | "files" = "files",
    ): Promise<AttachmentDraft[]> => {
      const pickMode = mode === "images" ? "images" : "files";
      const filters =
        pickMode === "images"
          ? [
              {
                name: t("Images"),
                extensions: ["png", "jpg", "jpeg", "gif", "webp", "svg"],
              },
            ]
          : [
              { name: t("All Files"), extensions: ["*"] },
              {
                name: t("Documents"),
                extensions: ["pdf", "txt", "md", "csv", "json", "xml"],
              },
              {
                name: t("Source"),
                extensions: [
                  "ts",
                  "tsx",
                  "js",
                  "jsx",
                  "py",
                  "rs",
                  "go",
                  "java",
                  "c",
                  "cpp",
                  "h",
                  "swift",
                  "kt",
                ],
              },
            ];
      const result = await dialog.showOpenDialog({
        properties: ["openFile", "multiSelections"],
        filters,
      });
      if (result.canceled || result.filePaths.length === 0) {
        return [];
      }

      let drafts: AttachmentDraft[] = [];
      try {
        drafts = await buildAttachmentDrafts(result.filePaths);
        if (pickMode === "images") {
          drafts = drafts.filter((draft) => draft.kind === "image");
        }
      } catch {
        drafts = [];
      }
      return drafts;
    },
  );

  ipcMain.handle(
    "attachments:resolvePaths",
    async (_event, rawPaths: unknown): Promise<AttachmentDraft[]> => {
      if (!Array.isArray(rawPaths)) return [];
      const paths = rawPaths.filter(
        (item): item is string => typeof item === "string" && !!item.trim(),
      );
      if (paths.length === 0) return [];
      try {
        return await buildAttachmentDrafts(paths);
      } catch {
        return [];
      }
    },
  );

  ipcMain.handle(
    "attachments:savePastedImage",
    async (_event, raw: unknown): Promise<AttachmentDraft | null> => {
      if (!raw || typeof raw !== "object") return null;
      const payload = raw as {
        data?: unknown;
        mimeType?: unknown;
        name?: unknown;
      };
      const bytes = toUint8Array(payload.data);
      if (!bytes) return null;
      try {
        return await savePastedImageBytes({
          dir: join(resolveAppDataRoot(), PASTED_IMAGES_DIR_NAME),
          bytes,
          ...(typeof payload.mimeType === "string"
            ? { mimeType: payload.mimeType }
            : {}),
          ...(typeof payload.name === "string" ? { name: payload.name } : {}),
        });
      } catch {
        return null;
      }
    },
  );

  ipcMain.handle(
    "attachments:readClipboardImage",
    async (): Promise<AttachmentDraft | null> => {
      try {
        const image = clipboard.readImage();
        if (image.isEmpty()) return null;
        const png = image.toPNG();
        if (png.byteLength === 0) return null;
        return await savePastedImageBytes({
          dir: join(resolveAppDataRoot(), PASTED_IMAGES_DIR_NAME),
          bytes: png,
          mimeType: "image/png",
        });
      } catch {
        return null;
      }
    },
  );

  ipcMain.handle(
    "demo:capturePreviewRect",
    async (
      event,
      raw: unknown,
    ): Promise<{ pngBase64: string; width: number; height: number } | null> => {
      if (!raw || typeof raw !== "object") return null;
      const rec = raw as Record<string, unknown>;
      const x = Math.round(Number(rec.x));
      const y = Math.round(Number(rec.y));
      const width = Math.round(Number(rec.width));
      const height = Math.round(Number(rec.height));
      if (
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        width < 16 ||
        height < 16
      ) {
        return null;
      }
      try {
        const image = await event.sender.capturePage({
          x: Math.max(0, x),
          y: Math.max(0, y),
          width: Math.min(4096, width),
          height: Math.min(4096, height),
        });
        if (image.isEmpty()) return null;
        const png = image.toPNG();
        if (png.byteLength === 0) return null;
        const size = image.getSize();
        return {
          pngBase64: png.toString("base64"),
          width: size.width,
          height: size.height,
        };
      } catch {
        return null;
      }
    },
  );

  ipcMain.handle("shell:openPath", async (_event, targetPath: string) => {
    if (typeof targetPath !== "string" || !targetPath.trim()) {
      return "Invalid path";
    }
    return shell.openPath(targetPath.trim());
  });

  ipcMain.handle(
    "shell:saveFileAs",
    async (
      _event,
      sourcePath: unknown,
    ): Promise<{
      ok: boolean;
      canceled?: boolean;
      path?: string;
      error?: string;
    }> => {
      if (typeof sourcePath !== "string" || !sourcePath.trim()) {
        return { ok: false, error: "Invalid source path." };
      }
      const source = sourcePath.trim();
      try {
        const info = await stat(source);
        if (!info.isFile()) {
          return { ok: false, error: "Source is not a file." };
        }
      } catch {
        return { ok: false, error: "Source file not found." };
      }
      const name = basename(source);
      const ext = extname(name).replace(/^\./, "").toLowerCase();
      const filters = ext
        ? [
            { name: t("Files"), extensions: [ext] },
            { name: t("All Files"), extensions: ["*"] },
          ]
        : [{ name: t("All Files"), extensions: ["*"] }];
      const result = await dialog.showSaveDialog({
        title: t("Save File"),
        defaultPath: name,
        filters,
      });
      if (result.canceled || !result.filePath) {
        return { ok: false, canceled: true };
      }
      try {
        await mkdir(dirname(result.filePath), { recursive: true });
        await copyFile(source, result.filePath);
        return { ok: true, path: result.filePath };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false, error: message };
      }
    },
  );

  ipcMain.handle("shell:openExternal", async (_event, url: unknown) => {
    if (typeof url !== "string" || !isSafeExternalHttpUrl(url)) {
      return false;
    }
    openExternalHttpUrl(url);
    return true;
  });

  ipcMain.handle("shell:showItemInFolder", async (_event, targetPath: string) => {
    if (typeof targetPath !== "string" || !targetPath.trim()) {
      return false;
    }
    shell.showItemInFolder(targetPath.trim());
    return true;
  });

  ipcMain.handle(
    "shell:trashItem",
    async (
      _event,
      targetPath: string,
    ): Promise<{ ok: true } | { ok: false; message: string }> => {
      if (typeof targetPath !== "string" || !targetPath.trim()) {
        return { ok: false, message: "Invalid path" };
      }
      try {
        await shell.trashItem(targetPath);
        return { ok: true };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false, message };
      }
    },
  );

  ipcMain.handle(
    "fs:readTextFile",
    (_event, targetPath: string): Promise<TextFilePreviewResult> =>
      readTextFilePreview(targetPath),
  );

  ipcMain.handle(
    "fs:filterExistingFiles",
    (_event, paths: unknown): Promise<string[]> =>
      filterExistingFilePaths(paths),
  );
  ipcMain.handle("fs:filterExistingDirectories", (_event, paths: unknown) =>
    filterExistingDirectoryPaths(paths),
  );

  ipcMain.handle("devmode:listDir", (_event, targetPath: unknown) =>
    listDevModeDir(targetPath),
  );

  ipcMain.handle("devmode:runExecutable", (_event, targetPath: unknown) =>
    runDevModeExecutable(targetPath),
  );

  ipcMain.handle("devmode:readProjectFile", (_event, targetPath: unknown) =>
    readProjectFile(targetPath),
  );

  ipcMain.handle(
    "devmode:engineRoot",
    async (_event, rootPath: unknown): Promise<string | null> => {
      if (typeof rootPath !== "string" || !rootPath.trim()) return null;
      try {
        return await resolveUeEngineSourceRoot(rootPath.trim());
      } catch {
        return null;
      }
    },
  );

  ipcMain.handle(
    "devmode:resolveSourcePath",
    (_event, rootPath: unknown, sourcePath: unknown) =>
      resolveDevModeSourcePath(rootPath, sourcePath),
  );

  ipcMain.handle(
    "devmode:searchFiles",
    (
      _event,
      rootPath: unknown,
      query: unknown,
      options?: DevModeSearchOptions | null,
    ) => searchDevModeFiles(rootPath, query, options ?? undefined),
  );

  ipcMain.handle(
    "devmode:indexFiles",
    async (
      event,
      rootPath: unknown,
      requestId: unknown,
      options?: DevModeSearchOptions | null,
    ): Promise<{ ok: boolean; message?: string }> => {
      if (typeof rootPath !== "string" || !rootPath.trim()) {
        return { ok: false, message: "Invalid path" };
      }
      if (!Number.isInteger(requestId)) {
        return { ok: false, message: "A request id is required" };
      }
      const sender = event.sender;
      const id = requestId as number;
      const cancelKey = `devmode-index:${sender.id}`;
      const post = (payload: {
        requestId: number;
        files: Array<{ path: string; rel: string }>;
        done: boolean;
        truncated: boolean;
      }): void => {
        if (sender.isDestroyed()) return;
        sender.send("devmode:indexChunk", payload);
      };
      const result = await searchDevModeFiles(
        rootPath,
        "",
        { ...(options ?? {}), listAll: true, background: true },
        {
          cancelKey,
          onBatch: (files) =>
            post({ requestId: id, files, done: false, truncated: false }),
        },
      );
      if (!result.ok) return { ok: false, message: result.message };
      post({ requestId: id, files: [], done: true, truncated: result.truncated });
      return { ok: true };
    },
  );

  ipcMain.handle("devmode:indexCancel", (event) => {
    cancelDevModeWalk(`devmode-index:${event.sender.id}`);
  });

  ipcMain.handle(
    DEVMODE_TEXT_SEARCH_CHANNEL,
    (
      event,
      rootPath: unknown,
      requestId: unknown,
      query: unknown,
      options?: DevModeTextSearchOptions | null,
    ) => {
      const sender = event.sender;
      return startDevModeTextSearch({
        ownerId: sender.id,
        rootPath,
        requestId,
        query,
        options: options ?? null,
        post: (chunk) => {
          if (!sender.isDestroyed()) sender.send(DEVMODE_TEXT_SEARCH_CHUNK_CHANNEL, chunk);
        },
      });
    },
  );

  ipcMain.handle(DEVMODE_TEXT_SEARCH_CANCEL_CHANNEL, (event) => {
    cancelDevModeTextSearch(event.sender.id);
  });

  ipcMain.handle("devmode:watch", (_event, rootPath: unknown) => {
    const result = startDevModeWatch(rootPath, (payload) => {
      broadcastToRenderer("devmode:fsEvent", payload);
      cppSymbols.onFsEvents(payload);
    });
    if (result.ok && typeof rootPath === "string" && rootPath.trim()) {
      cppSymbols.start(rootPath);
      startVcsChangeWatch(rootPath, (root) =>
        broadcastToRenderer("vcs:changed", { rootPath: root }),
      );
    }
    return result;
  });

  ipcMain.handle("devmode:unwatch", (_event, rootPath: unknown) => {
    stopDevModeWatch(rootPath);
    if (typeof rootPath === "string" && rootPath.trim()) {
      stopVcsChangeWatch(rootPath);
      cppSymbols.stopIfRoot(rootPath);
      clangd.stopIfRoot(rootPath);
      luaLs.stopIfRoot(rootPath);
      tsLs.stopIfRoot(rootPath);
    }
    return { ok: true };
  });

  ipcMain.handle(
    CPP_SYMBOL_LOOKUP_CHANNEL,
    (_event, rootPath: unknown, word: unknown) => {
      if (typeof rootPath !== "string" || typeof word !== "string") return [];
      return cppSymbols.lookup(rootPath, word);
    },
  );
  ipcMain.handle(
    CPP_SYMBOL_SEARCH_CHANNEL,
    (_event, rootPath: unknown, query: unknown, limit: unknown) => {
      if (typeof rootPath !== "string" || typeof query !== "string") return [];
      const max = typeof limit === "number" && Number.isFinite(limit) ? Math.min(Math.max(1, limit), 2000) : 500;
      return cppSymbols.search(rootPath, query, max);
    },
  );
  ipcMain.handle(
    CPP_SYMBOL_COMPLETE_CHANNEL,
    (_event, rootPath: unknown, request: unknown) => {
      if (typeof rootPath !== "string" || !request || typeof request !== "object") return [];
      const req = request as Record<string, unknown>;
      if (typeof req.prefix !== "string") return [];
      const str = (value: unknown) =>
        typeof value === "string" && /^[A-Za-z_]\w*$/.test(value) ? value : undefined;
      const container = str(req.container);
      const memberOf = str(req.memberOf);
      const receiver = str(req.receiver);
      const chain = parseCompletionChain(req.chain);
      return cppSymbols.complete(rootPath, {
        prefix: req.prefix,
        ...(container ? { container } : {}),
        ...(memberOf ? { memberOf } : {}),
        ...(receiver ? { receiver } : {}),
        ...(chain ? { chain } : {}),
        ...(typeof req.limit === "number" ? { limit: req.limit } : {}),
      });
    },
  );
  ipcMain.handle(
    CPP_SYMBOL_ROOTS_CHANNEL,
    (_event, rootPath: unknown) => {
      if (typeof rootPath !== "string") {
        return { ok: false as const, message: "Missing workspace path." };
      }
      return cppSymbols.extraRootsOf(rootPath);
    },
  );
  ipcMain.handle(
    CPP_SYMBOL_ADD_ROOT_CHANNEL,
    (_event, rootPath: unknown, dir: unknown) => {
      if (typeof rootPath !== "string" || typeof dir !== "string") {
        return {
          ok: false as const,
          message: "Expected workspace and directory paths.",
        };
      }
      return cppSymbols.addExtraRoot(rootPath, dir);
    },
  );
  ipcMain.handle(
    CPP_SYMBOL_REMOVE_ROOT_CHANNEL,
    (_event, rootPath: unknown, dir: unknown) => {
      if (typeof rootPath !== "string" || typeof dir !== "string") {
        return {
          ok: false as const,
          message: "Expected workspace and directory paths.",
        };
      }
      return cppSymbols.removeExtraRoot(rootPath, dir);
    },
  );

  ipcMain.handle("fs:readFileForEditor", (_event, targetPath: unknown) =>
    readFileForEditor(targetPath),
  );

  ipcMain.handle(
    "fs:writeTextFile",
    async (
      _event,
      raw: unknown,
    ): Promise<{ ok: true } | { ok: false; message: string }> => {
      if (!raw || typeof raw !== "object") {
        return { ok: false, message: "Invalid request" };
      }
      const req = raw as {
        path?: unknown;
        content?: unknown;
        addBom?: unknown;
      };
      return writeTextFileGuarded(
        req.path,
        req.content,
        req.addBom === true,
        store.listWorkspaces().map((w) => w.path),
      );
    },
  );

  ipcMain.handle("devmode:file-extensions", (_event, root: unknown, directory: unknown) =>
    listDevModeFileExtensions(root, directory, store.listWorkspaces().map(workspace => workspace.path)),
  );

  ipcMain.handle("devmode:unreal-class-parents", (_event, root: unknown, directory: unknown) =>
    unrealClassParents(root, directory, store.listWorkspaces().map(workspace => workspace.path)),
  );

  ipcMain.handle("devmode:mutate-file", (event, root: unknown, request: unknown) =>
    mutateDevModeFiles(root, request, store.listWorkspaces().map(workspace => workspace.path),
      (project, workspace) => syncDevModeProjectFiles(event.sender, workspace, project)),
  );

  ipcMain.handle("devmode:regenerate-project-files", (event, root: unknown, directory: unknown) =>
    regenerateDevModeProjectFiles(root, directory, store.listWorkspaces().map(workspace => workspace.path),
      (project, workspace) => syncDevModeProjectFiles(event.sender, workspace, project)),
  );

  ipcMain.handle("diagnostics:getProcessMetrics", async (): Promise<ProcessMetrics> => {
    return readProcessMetrics();
  });

  ipcMain.handle("diagnostics:getRecentLogs", async (): Promise<LogEntry[]> => {
    return mainLogBuffer.snapshot();
  });

  ipcMain.on("diagnostics:editorContextMenu", (_event, raw: unknown) => {
    if (!raw || typeof raw !== "object") return;
    const fields: Record<string, string | number | boolean | null> = {};
    for (const [key, value] of Object.entries(raw).slice(0, 24)) {
      if (
        value === null ||
        typeof value === "number" ||
        typeof value === "boolean"
      ) {
        fields[key] = value;
      } else if (typeof value === "string") {
        fields[key] = value.slice(0, 120);
      }
    }
    const log =
      fields.menuExpected === true &&
      (fields.menuShown === false || fields.menuHiddenAfterMs !== null)
        ? agentLogWarn
        : agentLogInfo;
    log("devmode.editor_contextmenu", fields);
  });

  const sessionIdFromRaw = (raw: unknown): string | undefined =>
    raw &&
    typeof raw === "object" &&
    "sessionId" in raw &&
    typeof (raw as { sessionId?: unknown }).sessionId === "string" &&
    (raw as { sessionId: string }).sessionId.trim()
      ? (raw as { sessionId: string }).sessionId.trim()
      : undefined;

  ipcMain.handle("toolStats:getSummary", async (_event, raw?: unknown) => {
    const sessionId = sessionIdFromRaw(raw);
    return getToolStatsSummary(sessionId ? { sessionId } : undefined);
  });

  ipcMain.handle("toolStats:getDaily", async (_event, raw?: unknown) => {
    const name =
      raw &&
      typeof raw === "object" &&
      typeof (raw as { name?: unknown }).name === "string" &&
      (raw as { name: string }).name.trim()
        ? (raw as { name: string }).name.trim()
        : undefined;
    const sessionId = sessionIdFromRaw(raw);
    return getToolStatsDaily({
      ...(name ? { name } : {}),
      ...(sessionId ? { sessionId } : {}),
    });
  });

  ipcMain.handle(
    "toolStats:listFailures",
    async (
      _event,
      raw?: { name?: string; limit?: number; offset?: number },
    ) => {
      const name =
        raw && typeof raw.name === "string" && raw.name.trim()
          ? raw.name.trim()
          : undefined;
      const limit =
        raw && typeof raw.limit === "number" ? Math.floor(raw.limit) : 50;
      const offset =
        raw && typeof raw.offset === "number" ? Math.floor(raw.offset) : 0;
      const sessionId = sessionIdFromRaw(raw);
      return listToolStatsInvocations({
        status: "failure",
        ...(name ? { name } : {}),
        ...(sessionId ? { sessionId } : {}),
        limit,
        offset,
      });
    },
  );

  ipcMain.handle(
    "toolStats:listInvocations",
    async (
      _event,
      raw?: { name?: string; limit?: number; offset?: number },
    ) => {
      const name =
        raw && typeof raw.name === "string" && raw.name.trim()
          ? raw.name.trim()
          : undefined;
      const limit =
        raw && typeof raw.limit === "number" ? Math.floor(raw.limit) : 100;
      const offset =
        raw && typeof raw.offset === "number" ? Math.floor(raw.offset) : 0;
      const sessionId = sessionIdFromRaw(raw);
      return listToolStatsInvocations({
        ...(name ? { name } : {}),
        ...(sessionId ? { sessionId } : {}),
        limit,
        offset,
      });
    },
  );

  ipcMain.handle(
    "toolStats:getInvocation",
    async (_event, id: unknown) => {
      if (typeof id !== "string" || !id.trim()) return null;
      return getToolStatsInvocation(id.trim());
    },
  );

  ipcMain.handle("toolStats:getEnabled", async () => {
    return isToolStatsEnabled();
  });

  ipcMain.handle("toolStats:reset", async () => {
    const removed = resetToolStats();
    console.log(`[tool-stats] reset removed ${removed} invocation rows`);
    return removed;
  });

  ipcMain.handle("toolStats:getOptimizationSnapshot", async () => {
    if (!toolDocOptimization) {
      return {
        running: false,
        enabled: isToolStatsEnabled(),
        canRunNow: false,
        summary: {
          improving: 0,
          watching: 0,
          needsAttention: 0,
          activeOverrides: 0,
        },
        items: [],
      };
    }
    return toolDocOptimization.getMonitorSnapshot();
  });

  ipcMain.handle("toolStats:runOptimizationNow", async () => {
    if (!toolDocOptimization) return null;
    await toolDocOptimization.runNow();
    return toolDocOptimization.getMonitorSnapshot();
  });

  ipcMain.handle(
    "toolStats:revertToolOptimization",
    async (_event, toolName: unknown) => {
      if (!toolDocOptimization || typeof toolName !== "string" || !toolName.trim()) {
        return { reverted: false };
      }
      const reverted = await toolDocOptimization.revertTool(toolName.trim());
      const snapshot = await toolDocOptimization.getMonitorSnapshot();
      return { reverted, snapshot };
    },
  );

  ipcMain.handle("llmTimeline:list", async (_event, sessionId: unknown) => {
    if (typeof sessionId !== "string" || !sessionId.trim()) {
      return { records: [], truncatedCount: 0 };
    }
    return listLlmTimeline(sessionId.trim());
  });

  subscribeLlmTimeline((sessionId) => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send("llmTimeline:updated", { sessionId });
    }
  });

  ipcMain.handle("llmUsage:session", (_event, sessionId: unknown) => {
    if (typeof sessionId !== "string" || !sessionId.trim()) return null;
    return llmUsageSession(sessionId.trim());
  });

  ipcMain.handle("llmUsage:all", () => llmUsageSnapshot());

  ipcMain.handle("llmUsage:clear", (_event, sessionId: unknown) => {
    clearLlmUsage(typeof sessionId === "string" && sessionId.trim() ? sessionId.trim() : undefined);
    return llmUsageSnapshot();
  });

  subscribeLlmUsage(() => {
    const snapshot = llmUsageSnapshot();
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue;
      win.webContents.send("llmUsage:updated", snapshot);
    }
  });

  ipcMain.handle(
    "diagnostics:getFullRequestLog",
    async (): Promise<boolean> => {
      return isFullLlmRequestLogEnabled();
    },
  );

  ipcMain.handle(
    "diagnostics:setFullRequestLog",
    async (_event, enabled: unknown): Promise<boolean> => {
      setFullLlmRequestLog(enabled === true);
      return isFullLlmRequestLogEnabled();
    },
  );

  let memoryDumpInFlight = false;
  ipcMain.handle("diagnostics:dumpMemory", async (event) => {
    if (memoryDumpInFlight) {
      return {
        ok: false,
        files: [],
        errors: ["A memory snapshot is already being saved."],
      };
    }
    memoryDumpInFlight = true;
    try {
      const owner = BrowserWindow.fromWebContents(event.sender);
      const options = {
        title: t("Save Heap Snapshot"),
        defaultPath: `heap-${formatDumpStamp(new Date())}.heapsnapshot`,
        filters: [
          { name: t("Heap snapshot"), extensions: ["heapsnapshot"] },
          { name: t("All Files"), extensions: ["*"] },
        ],
      };
      const picked =
        owner && !owner.isDestroyed()
          ? await dialog.showSaveDialog(owner, options)
          : await dialog.showSaveDialog(options);
      if (picked.canceled || !picked.filePath) {
        return { ok: false, canceled: true, files: [], errors: [] };
      }
      const renderers: RendererHeapTarget[] = [];
      for (const win of BrowserWindow.getAllWindows()) {
        if (win.isDestroyed()) continue;
        const contents = win.webContents;
        if (contents.isDestroyed()) continue;
        renderers.push({
          id: contents.id,
          title: win.getTitle(),
          debugger: contents.debugger as unknown as HeapDebugger,
        });
      }
      const result = await dumpMemoryGraphs({
        filePath: withHeapSnapshotExtension(picked.filePath),
        renderers,
      });
      const line = formatMemoryDumpLog(result);
      if (result.ok) console.info(line);
      else console.error(line);
      if (result.ok) {
        for (const error of result.errors) console.warn(`[memory] ${error}`);
      }
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[memory] Heap snapshot failed. ${message}`);
      return { ok: false, files: [], errors: [message] };
    } finally {
      memoryDumpInFlight = false;
    }
  });

  ipcMain.handle(
    "diagnostics:openLogsFolder",
    async (): Promise<{ ok: boolean; path?: string; error?: string }> => {
      const logsDir = getAgentLogsDir();
      if (!logsDir) {
        return { ok: false, error: "Log directory is not configured." };
      }
      try {
        await mkdir(logsDir, { recursive: true });
        const openError = await shell.openPath(logsDir);
        if (openError) {
          return { ok: false, path: logsDir, error: openError };
        }
        return { ok: true, path: logsDir };
      } catch (err) {
        return {
          ok: false,
          path: logsDir,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  );

  ipcMain.handle(
    "diagnostics:saveLogs",
    async (
      _event,
      content: unknown,
    ): Promise<{ ok: boolean; canceled?: boolean; path?: string; error?: string }> => {
      if (typeof content !== "string") {
        return { ok: false, error: "Invalid log content." };
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const result = await dialog.showSaveDialog({
        title: t("Save Logs"),
        defaultPath: `app-logs-${stamp}.log`,
        filters: [
          { name: t("Log files"), extensions: ["log", "txt"] },
          { name: t("All Files"), extensions: ["*"] },
        ],
      });
      if (result.canceled || !result.filePath) {
        return { ok: false, canceled: true };
      }
      try {
        await writeFile(result.filePath, content, "utf8");
        return { ok: true, path: result.filePath };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false, error: message };
      }
    },
  );

  ipcMain.handle(
    "storage:getUsage",
    async (): Promise<StorageUsage> => {
      return scanStorageUsage(resolveAppDataRoot());
    },
  );

  ipcMain.handle(
    "storage:cleanup",
    async (): Promise<CleanupResult> => {
      try {
        await session.defaultSession.clearCache();
      } catch (err) {
        console.warn("[storage-cleanup] clearCache failed", err);
      }
      return cleanupStorage(resolveAppDataRoot());
    },
  );

  return startCoco;
}

function remoteUploadDir(): string {
  return join(app.getPath("temp"), "jellybot-remote-uploads");
}

function isSafeExternalHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function openExternalHttpUrl(url: string): void {
  if (!isSafeExternalHttpUrl(url)) return;
  setImmediate(() => {
    void shell.openExternal(url).catch((err) => {
      console.error("[shell] openExternal failed", err);
    });
  });
}

function isAllowedInAppNavigation(url: string): boolean {
  if (url === "about:blank") return true;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "file:") return true;
    if (parsed.protocol === "jellybot-file:") return true;
    const dev = process.env.ELECTRON_RENDERER_URL;
    if (dev) {
      const allowed = new URL(dev);
      if (parsed.origin === allowed.origin) return true;
    }
    return false;
  } catch {
    return false;
  }
}

let mainWindow: BrowserWindow | undefined;
let residentTrayReady = false;
let isQuitting = false;
let usagePopupPrewarmTimer: ReturnType<typeof setTimeout> | null = null;

async function createWindow(iconPath: string | undefined): Promise<void> {
  const isMac = process.platform === "darwin";
  const backgroundColor = await resolveWindowBackground();

  const win = new BrowserWindow({
    width: 1400,
    height: 930,
    minWidth: 800,
    minHeight: 560,
    title: t("Larry Agent"),
    ...(iconPath ? { icon: iconPath } : {}),
    show: false,
    backgroundColor: isMac ? "#00000000" : backgroundColor,
    titleBarStyle: "hidden",
    trafficLightPosition: { x: 14, y: 10 },
    roundedCorners: true,
    ...(isMac
      ? {
          vibrancy: "sidebar" as const,
          visualEffectState: "active" as const,
        }
      : {}),
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const webContentsId = win.webContents.id;
  attachWindowControlsEvents(win);
  mainWindow = win;

  // Windows: after an external process dialog (Unreal/UBT error boxes, etc.) closes, the window can land in
  // a state where the OS considers it active but webContents still reports unfocused — clicks dispatch normally
  // (buttons react), but text fields cannot receive focus or accept typing until a real activation cycle
  // (Alt+Tab / opening DevTools) restores it. Hand focus back to the page on every window focus event.
  const reassertPageFocus = (): void => {
    focusWebContents(win);
  };
  win.on("focus", reassertPageFocus);
  win.on("show", reassertPageFocus);
  win.on("restore", reassertPageFocus);
  win.webContents.on("did-finish-load", reassertPageFocus);

  win.webContents.on("will-prevent-unload", (event) => {
    if (isQuitting) event.preventDefault();
  });

  win.on("close", (event) => {
    if (!residentTrayReady || isQuitting) return;
    event.preventDefault();
    win.hide();
    notifyHiddenToTrayOnce();
  });

  const reveal = showWhenReady(win);

  win.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    // Reserve the F12 keys from the native menu while letting the renderer receive them.
    win.webContents.setIgnoreMenuShortcuts(classifyF12Shortcut(input) !== null);
    const matches =
      process.platform === "darwin"
        ? input.meta &&
          !input.control &&
          !input.alt &&
          !input.shift &&
          input.key.toLowerCase() === "w"
        : input.control &&
          !input.meta &&
          !input.alt &&
          !input.shift &&
          input.key === "F4";
    if (!matches) return;
    event.preventDefault();
    if (input.isAutoRepeat || win.isDestroyed()) return;
    win.webContents.send(WINDOW_CLOSE_REQUEST_CHANNEL);
  });

  const loadRenderer = (): void => {
    if (win.isDestroyed()) return;
    if (process.env.ELECTRON_RENDERER_URL) {
      void win.loadURL(process.env.ELECTRON_RENDERER_URL);
    } else {
      void win.loadFile(join(__dirname, "../renderer/index.html"));
    }
  };

  let loadAttempts = 0;
  let retryTimer: NodeJS.Timeout | undefined;

  win.webContents.on("did-finish-load", () => {
    loadAttempts = 0;
  });

  win.webContents.on("did-fail-load", (_e, code, desc, url, isMainFrame) => {
    console.error("[window] did-fail-load", { code, desc, url });
    reveal();
    if (!isMainFrame || code === -3) return;
    if (loadAttempts >= 5) {
      console.error("[window] giving up reloading renderer");
      return;
    }
    loadAttempts += 1;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(loadRenderer, 400 * 2 ** (loadAttempts - 1));
  });

  win.webContents.on("render-process-gone", (_e, details) => {
    console.error("[window] render-process-gone", details);
    if (details.reason === "clean-exit") return;
    loadAttempts = 0;
    loadRenderer();
  });

  win.webContents.on("unresponsive", () => {
    console.error("[window] renderer unresponsive");
  });

  win.on("closed", () => {
    clearTimeout(retryTimer);
    unbindBreakpointCallbacksForOwner(webContentsId);
    unbindStartCallbacksForOwner(webContentsId);
    if (mainWindow === win) mainWindow = undefined;
  });

  win.webContents.on("will-navigate", (event, url) => {
    if (isAllowedInAppNavigation(url)) return;
    event.preventDefault();
    openExternalHttpUrl(url);
  });
  win.webContents.on("will-redirect", (event, url) => {
    if (isAllowedInAppNavigation(url)) return;
    event.preventDefault();
    openExternalHttpUrl(url);
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternalHttpUrl(url);
    return { action: "deny" };
  });

  loadRenderer();
}

const isDebuggee = process.env.JELLYBOT_DEBUGGEE === "1";
app.setPath(
  "userData",
  join(app.getPath("appData"), isDebuggee ? "jellybot-debug" : "jellybot"),
);
app.setName("Larry Agent");

if (IS_WINDOWS && !isDebuggee && !app.requestSingleInstanceLock()) {
  app.quit();
} else if (IS_WINDOWS && !isDebuggee) {
  app.on("second-instance", () => {
    const [existing] = BrowserWindow.getAllWindows();
    if (!existing || existing.isDestroyed()) return;
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
  });
}

app.whenReady().then(async () => {
  installApplicationMenu();
  installConsoleCapture(mainLogBuffer, "main", (entry) => {
    broadcastDiagnosticLog(entry);
  });
  installLocalFileProtocolHandler();
  installMcpAppProtocolHandler();
  const startCoco = registerIpc();

  registerBuiltins();
  try {
    const tools = await migrateToolsConfigFromSettings();
    loadToolPermissionOverrides(tools.toolPermissionOverrides);
    loadToolOfferOverrides(tools.toolOfferOverrides);
    loadToolOfferAutoBaseline(tools.toolOfferAutoBaseline);
    loadToolDisplayOverrides(tools.toolDisplayOverrides);
    loadShellSafetyConfig(tools.shellSafety);
    await mcpManager.startFromSettings(tools.mcpServers);
    await skillManager.startFromSettings(tools.skills);
    try {
      await startPluginsRuntime();
    } catch (err) {
      console.error("[plugins] startup failed", err);
    }
    try {
      const recovered = await skillManager.reconcileOrphans();
      if (recovered.length > 0) {
        console.warn(
          `[skills] re-registered ${recovered.length} orphaned skill package(s): ${recovered
            .map((s) => s.name)
            .join(", ")}`,
        );
      }
    } catch (err) {
      console.error("[skills] orphan reconciliation failed", err);
    }
    try {
      const pruned = await skillManager.pruneDeletedHistory();
      if (pruned.length > 0) {
        console.log(`[skills] pruned history of ${pruned.length} deleted skill(s)`);
      }
    } catch (err) {
      console.warn("[skills] history pruning failed", err);
    }
    startSkillCuration();
    startToolDocOptimization();
  } catch (err) {
    console.error("[tools-config] failed to migrate/start MCP/skills", err);
  }

  const iconPath = resolveAppIconPath();

  if (process.platform === "darwin" && iconPath) {
    try {
      app.dock?.setIcon(iconPath);
    } catch (err) {
      console.error("[app] dock.setIcon failed", err);
    }
  }

  await createWindow(iconPath);

  let recreateMainWindowIfNeeded: Promise<void> | null = null;

  const revealMainWindow = async (
    deliver?: (win: BrowserWindow) => void,
  ): Promise<void> => {
    let win = mainWindow;
    const recreated = !win || win.isDestroyed();
    if (recreated) {
      recreateMainWindowIfNeeded ??= createWindow(iconPath).finally(() => {
        recreateMainWindowIfNeeded = null;
      });
      try {
        await recreateMainWindowIfNeeded;
      } catch (err) {
        console.error("[window] recreate failed", err);
        return;
      }
      win = mainWindow;
    }
    if (!win || win.isDestroyed()) return;
    const target = win;
    if (target.isMinimized()) target.restore();
    if (!target.isVisible()) target.show();
    target.focus();
    if (!deliver) return;
    if (recreated) {
      target.once("ready-to-show", () => deliver(target));
    } else {
      deliver(target);
    }
  };

  const isMainWindowOpen = (): boolean => {
    const win = mainWindow;
    return !!win && !win.isDestroyed() && win.isVisible();
  };
  const openMainWindow = (): void => {
    void revealMainWindow();
  };

  const isMainWindowForeground = (): boolean => {
    const win = mainWindow;
    return !!win && !win.isDestroyed() && win.isVisible() && win.isFocused();
  };
  const focusMainWindow = (): void => {
    if (mainWindow) bringWindowToFront(mainWindow);
  };

  const usagePopup = setupUsagePopup({
    getMainWindow: () => mainWindow,
    onNewTask: () => {
      void revealMainWindow((win) =>
        win.webContents.send(MENUBAR_ACTION_CHANNEL, { action: "new-task" }),
      );
    },
    onSettings: () => {
      void revealMainWindow((win) =>
        win.webContents.send(MENUBAR_ACTION_CHANNEL, { action: "settings" }),
      );
    },
  });

  const trayDeps: TrayHostDeps = {
    isMainWindowOpen,
    openMainWindow,
    isMainWindowForeground,
    focusMainWindow,
  };
  residentTrayReady = setupResidentTray(trayDeps, iconPath, usagePopup);

  setupMenuBarBrandItem(trayDeps, usagePopup);

  usagePopupPrewarmTimer = setTimeout(() => {
    usagePopupPrewarmTimer = null;
    if (!isQuitting) usagePopup.prewarm();
  }, 2_000);
  usagePopupPrewarmTimer.unref?.();

  setupAppNotify(() => mainWindow);
  setNotifyToolPort(appNotify);
  setDesktopNotifySink(appNotify);

  builtInBrowser = new BuiltInBrowserManager({
    getMainWindow: () => mainWindow ?? null,
    preloadOverlayPath: join(__dirname, "../preload/browserOverlay.js"),
    preloadTabPath: join(__dirname, "../preload/browserTab.js"),
    screenshotCacheDir: join(app.getPath("userData"), "browser-screenshots"),
    historyFilePath: join(app.getPath("userData"), "browser-history.json"),
    ...(handoffLoginsRef ? { handoffLogins: handoffLoginsRef } : {}),
    autoSaveLogins: latestBrowserAutoSaveLogins,
    onStateChanged: (state) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("browser:state", state);
      }
    },
    onReveal: (event) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("browser:reveal", event);
      }
    },
    onAnnotationEvent: (event) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("browser:annotationEvent", event);
      }
    },
    onHistoryChanged: (entries) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("browser:historyChanged", entries);
      }
    },
    onPageNavigated: (event) => {
      const sess = sessionLookupForCuration?.(event.sessionId);
      void pluginRuntime
        .dispatchEvent({
          topic: "browser.page.opened",
          sessionId: event.sessionId,
          ...(sess?.workspaceId ? { workspaceId: sess.workspaceId } : {}),
          payload: {
            url: event.url,
            origin: event.origin,
            host: event.host,
            title: event.title,
            tabId: event.tabId,
            isInPage: event.isInPage,
            timestamp: event.timestamp,
          },
        })
        .catch(() => undefined);
    },
    onWebNotification: async (event) => {
      const sess = event.sessionId
        ? sessionLookupForCuration?.(event.sessionId)
        : undefined;
      return dispatchBrowserWebNotification({
        event,
        userDataRoot: resolveAppDataRoot(),
        workspacePath: sess?.workspacePath ?? "",
        workspaceId: sess?.workspaceId ?? null,
        dispatchPluginEvent: (pluginEvent) => pluginRuntime.dispatchEvent(pluginEvent),
      });
    },
    onPluginBrowserSignal: (event) => {
      const sess = sessionLookupForCuration?.(event.sessionId);
      void pluginRuntime
        .dispatchEventToPlugin(event.pluginDir, {
          topic: "browser.signal",
          sessionId: event.sessionId,
          ...(sess?.workspaceId ? { workspaceId: sess.workspaceId } : {}),
          payload: {
            injectionId: event.injectionId,
            kind: event.kind,
            ...(event.data !== undefined ? { data: event.data } : {}),
            url: event.url,
            origin: event.origin,
            host: event.host,
            pageTitle: event.pageTitle,
            tabId: event.tabId,
            timestamp: event.timestamp,
          },
        })
        .catch(() => undefined);
    },
  });
  builtInBrowser.setPluginBrowserInjections(
    pluginRuntime.getActiveBrowserInjections(),
  );
  if (latestBrowserAppearance) {
    builtInBrowser.setAppearance(latestBrowserAppearance);
  }
  registerBrowserIpcHandlers(builtInBrowser, {
    canManageHistory: (event) =>
      event.sender === mainWindow?.webContents &&
      event.senderFrame === event.sender.mainFrame,
  });
  setBrowserToolPort(builtInBrowser);
  setBrowserSessionDestroyer((sid) => builtInBrowser?.destroySession(sid));
  startCoco();

  powerMonitor.on("shutdown", () => {
    isQuitting = true;
  });

  app.on("activate", () => {
    const win = mainWindow;
    if (win && !win.isDestroyed() && win.isVisible() && !win.isMinimized()) return;
    void revealMainWindow();
  });
});

app.once("before-quit", () => {
  isQuitting = true;
  if (usagePopupPrewarmTimer) {
    clearTimeout(usagePopupPrewarmTimer);
    usagePopupPrewarmTimer = null;
  }
  for (const [label, fn] of [
    ["stopBackgroundExtractQueue", () => stopBackgroundExtractQueue()],
    ["configureComputerUseSoundPublisher", () => configureComputerUseSoundPublisher(null)],
    ["disposeCursorOverlay", () => disposeCursorOverlay()],
    ["disposeTipsOverlay", () => disposeTipsOverlay()],
    ["stopCppSymbolIndex", () => stopCppSymbolIndex?.()],
    ["stopClangd", () => stopClangd?.()],
    ["stopAllDevModeWatches", () => stopAllDevModeWatches()],
    ["builtInBrowser.dispose", () => {
      setBrowserToolPort(null);
      setBrowserSessionDestroyer(null);
      builtInBrowser?.dispose();
      builtInBrowser = null;
    }],
    ["toolDocOptimization.stop", () => toolDocOptimization?.stop()],
    ["skillCuration.stop", () => skillCuration?.stop()],
  ] as const) {
    try {
      fn();
    } catch (err) {
      console.error(`[quit] ${label} failed`, err);
    }
  }
});

app.on("window-all-closed", () => {
  if (residentTrayReady && !isQuitting) return;
  if (process.platform !== "darwin") {
    app.quit();
  }
});
