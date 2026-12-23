import type { OpenAiCompatibleClientConfig } from "../llm/types.js";
import type { JsonObject, ToolResultContentPart } from "../session/types.js";

export const HOOK_EVENT_NAMES = [
  "SessionStart",
  "SessionEnd",
  "UserPromptSubmit",
  "PreToolUse",
  "PermissionRequest",
  "PostToolUse",
  "PostToolUseFailure",
  "SubagentStart",
  "SubagentStop",
  "PreCompact",
  "PostCompact",
  "Stop",
  "StopFailure",
  "Notification",
  "BrowserNotification",
  "CwdChanged",
  "ConfigChange",
] as const;

export type HookEventName = (typeof HOOK_EVENT_NAMES)[number];

export const TOOL_MATCHED_HOOK_EVENTS: ReadonlySet<HookEventName> = new Set([
  "PreToolUse",
  "PermissionRequest",
  "PostToolUse",
  "PostToolUseFailure",
]);

export const BLOCKABLE_HOOK_EVENTS: ReadonlySet<HookEventName> = new Set([
  "UserPromptSubmit",
  "PreToolUse",
  "PermissionRequest",
  "PostToolUse",
  "SubagentStop",
  "PreCompact",
  "Stop",
  "BrowserNotification",
  "ConfigChange",
]);

export const HOOK_HANDLER_TYPES = [
  "command",
  "http",
  "prompt",
  "agent",
  "plugin_rpc",
] as const;

export type HookHandlerType = (typeof HOOK_HANDLER_TYPES)[number];

export type HookConfigSource =
  | "user"
  | "project"
  | "claude_project"
  | "claude_local"
  | "plugin";

export type HookPermissionMode =
  | "default"
  | "bypassPermissions"
  | "plan"
  | "ask";

export type HookHandlerCommon = {
  timeout?: number;
  statusMessage?: string;
  if?: string;
  failClosed?: boolean;
  once?: boolean;
  enabled?: boolean;
};

export type HookCommandHandler = HookHandlerCommon & {
  type: "command";
  command: string;
  async?: boolean;
};

export type HookHttpHandler = HookHandlerCommon & {
  type: "http";
  url: string;
  headers?: Record<string, string>;
  allowedEnvVars?: string[];
  async?: boolean;
};

export type HookPromptHandler = HookHandlerCommon & {
  type: "prompt";
  prompt: string;
  model?: string;
};

export type HookAgentHandler = HookHandlerCommon & {
  type: "agent";
  prompt: string;
  model?: string;
};

export type HookPluginRpcHandler = HookHandlerCommon & {
  type: "plugin_rpc";
  id?: string;
  method?: string;
  serverKey?: string;
};

export type HookHandlerConfig =
  | HookCommandHandler
  | HookHttpHandler
  | HookPromptHandler
  | HookAgentHandler
  | HookPluginRpcHandler;

export type HookMatcherGroup = {
  matcher?: string;
  if?: string;
  enabled?: boolean;
  hooks: HookHandlerConfig[];
};

export type HooksByEvent = Partial<Record<HookEventName, HookMatcherGroup[]>>;

export type HooksFileConfig = {
  disableAllHooks?: boolean;
  hooks: HooksByEvent;
};

export type HookCommonInput = {
  session_id: string;
  transcript_path: string;
  cwd: string;
  permission_mode: HookPermissionMode;
  hook_event_name: HookEventName;
};

export type HookPayload = HookCommonInput & Record<string, unknown>;

export type HookRunPayloadInput = Record<string, unknown> &
  Partial<Omit<HookCommonInput, "hook_event_name">>;

export type PreToolUsePermissionDecision =
  | "allow"
  | "deny"
  | "ask"
  | "force_ask"
  | "defer";

export type PermissionRequestHookDecision = {
  behavior: "allow" | "deny";
  updatedInput?: JsonObject;
  message?: string;
  interrupt?: boolean;
};

export type HookSpecificOutput = {
  hookEventName?: HookEventName;
  permissionDecision?: PreToolUsePermissionDecision;
  permissionDecisionReason?: string;
  updatedInput?: JsonObject;
  additionalContext?: string;
  updatedMCPToolOutput?: ToolResultContentPart[] | string;
  decision?: PermissionRequestHookDecision;
};

export type HookJsonOutput = {
  continue?: boolean;
  stopReason?: string;
  suppressOutput?: boolean;
  systemMessage?: string;
  decision?: "block";
  reason?: string;
  hookSpecificOutput?: HookSpecificOutput;
};

export type HookExecutionStatus =
  | "ok"
  | "blocked"
  | "error"
  | "timeout"
  | "async_queued"
  | "skipped_untrusted";

export type HookExecutionTrace = {
  id: string;
  timestamp: number;
  event: HookEventName;
  source: HookConfigSource;
  pluginDir?: string;
  handlerType: HookHandlerType;
  target: string;
  matcher?: string;
  status: HookExecutionStatus;
  durationMs: number;
  exitCode?: number | null;
  httpStatus?: number;
  decisionSummary?: string;
  error?: string;
};

export type HookAsyncDelivery = {
  event: HookEventName;
  handlerType: HookHandlerType;
  target: string;
  additionalContext?: string;
  systemMessage?: string;
  timestamp: number;
};

export type MergedHookResult = {
  continue: boolean;
  stopReason?: string;
  suppressOutput: boolean;
  systemMessages: string[];
  decision?: "block";
  reason?: string;
  permissionDecision?: PreToolUsePermissionDecision;
  permissionDecisionReason?: string;
  allowFromNonPluginHook?: boolean;
  rewrittenInputFields?: string[];
  permissionRequestDecision?: PermissionRequestHookDecision;
  updatedInput?: JsonObject;
  updatedMcpToolOutput?: ToolResultContentPart[] | string;
  additionalContext?: string;
  envExports?: Record<string, string>;
  traces: HookExecutionTrace[];
};

export type HookTrustState =
  | "implicit"
  | "trusted"
  | "untrusted"
  | "changed";

export type HookSourceFileSummary = {
  source: HookConfigSource;
  path: string;
  exists: boolean;
  editable: boolean;
  trustState: HookTrustState;
  sha256: string;
  disableAllHooks: boolean;
  groupCount: number;
  handlerCount: number;
  parseError?: string;
  config: HooksFileConfig;
};

export type HookListEntry = {
  id: string;
  event: HookEventName;
  source: HookConfigSource;
  filePath: string;
  trusted: boolean;
  enabled: boolean;
  matcher?: string;
  if?: string;
  handler: HookHandlerConfig;
};

export type HooksSnapshot = {
  workspacePath: string;
  userConfig: HooksFileConfig;
  projectConfig: HooksFileConfig;
  sources: HookSourceFileSummary[];
  entries: HookListEntry[];
  pendingTrustFiles: HookSourceFileSummary[];
  recentTraces: HookExecutionTrace[];
  paths: {
    user: string;
    project: string;
    claudeProject: string;
    claudeLocal: string;
  };
};

export type HookTestRequest = {
  event: HookEventName;
  handler: HookHandlerConfig;
  matcher?: string;
  if?: string;
  workspacePath?: string;
  samplePayload?: Record<string, unknown>;
};

export type HookTestResult = {
  ok: boolean;
  matched: boolean;
  durationMs: number;
  output?: HookJsonOutput;
  merged?: MergedHookResult;
  trace?: HookExecutionTrace;
  error?: string;
};

export type HookLlmCompleteFn = (input: {
  client: OpenAiCompatibleClientConfig;
  systemPrompt: string;
  userPrompt: string;
  model?: string;
  timeoutMs: number;
  signal?: AbortSignal;
}) => Promise<string>;

export type HookRunnerOptions = {
  userDataRoot: string;
  workspacePath: string;
  sessionId?: string;
  transcriptPath?: string;
  permissionMode?: HookPermissionMode;
  signal?: AbortSignal;
  llmClient?: OpenAiCompatibleClientConfig;
  completePrompt?: HookLlmCompleteFn;
  onStatusMessage?: (message: string, event: HookEventName) => void;
  recordTrace?: (trace: HookExecutionTrace) => void;
};

export type HookRunner = {
  run(
    event: HookEventName,
    payload?: HookRunPayloadInput,
  ): Promise<MergedHookResult>;
  drainAsyncDeliveries(): HookAsyncDelivery[];
  getEnvExports(): Record<string, string>;
  listEntries(): HookListEntry[];
  reload(): Promise<void>;
  setPermissionMode(mode: HookPermissionMode): void;
  paths(): {
    user: string;
    project: string;
    claudeProject: string;
    claudeLocal: string;
  };
};
