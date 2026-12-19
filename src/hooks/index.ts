export {
  BLOCKABLE_HOOK_EVENTS,
  HOOK_EVENT_NAMES,
  HOOK_HANDLER_TYPES,
  TOOL_MATCHED_HOOK_EVENTS,
} from "./types.js";
export type {
  HookAgentHandler,
  HookAsyncDelivery,
  HookCommandHandler,
  HookCommonInput,
  HookConfigSource,
  HookEventName,
  HookExecutionStatus,
  HookExecutionTrace,
  HookHandlerCommon,
  HookHandlerConfig,
  HookHandlerType,
  HookHttpHandler,
  HookJsonOutput,
  HookListEntry,
  HookLlmCompleteFn,
  HookMatcherGroup,
  HookPayload,
  HookPermissionMode,
  HookPromptHandler,
  HookRunner,
  HookRunnerOptions,
  HookRunPayloadInput,
  HooksByEvent,
  HooksFileConfig,
  HooksSnapshot,
  HookSourceFileSummary,
  HookSpecificOutput,
  HookTestRequest,
  HookTestResult,
  HookTrustState,
  MergedHookResult,
  PermissionRequestHookDecision,
  PreToolUsePermissionDecision,
} from "./types.js";

export {
  claudeAliasesForTool,
  extractPrimaryToolTarget,
  isFileToolName,
  isShellToolName,
  matcherCandidatesForTool,
  normalizeMcpAlias,
  primaryClaudeToolName,
} from "./aliases.js";

export {
  claudeLocalSettingsPath,
  claudeProjectSettingsPath,
  countHookGroupsAndHandlers,
  emptyHooksFileConfig,
  isHookEventName,
  loadHookConfigs,
  loadedHooksAsListEntries,
  normalizeHookHandler,
  normalizeMatcherGroup,
  parseHooksFile,
  projectHooksPath,
  saveHooksFile,
  userHooksPath,
} from "./config.js";

export {
  matcherCandidatesForEvent,
  matchesHookIfCondition,
  matchesHookMatcher,
} from "./matcher.js";

export {
  applyBlockingHookReason,
  emptyMergedHookResult,
  mergeHookOutput,
  parseHookJsonOutput,
} from "./parseOutput.js";

export {
  createHookRunner,
  createTurnHookRunner,
  describeHookTarget,
  executeSingleHookHandler,
} from "./runner.js";

export { createHooksService, type HooksService } from "./service.js";
export {
  clearRecentHookTraces,
  listRecentHookTraces,
  recordHookTrace,
} from "./traceLog.js";
export {
  computeHooksConfigHash,
  evaluateProjectTrustState,
  hooksTrustStorePath,
  readHookTrustRecords,
  revokeProjectHookFile,
  trustProjectHookFile,
} from "./trust.js";
