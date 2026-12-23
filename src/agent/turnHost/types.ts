
import type { BuiltinComposerRunMode } from "../../shared/runModes.js";
import type { StreamEvent } from "../../llm/streamEvents.js";
import type {
  OpenAiChatMessage,
  OpenAiCompatibleClientConfig,
  OpenAiToolDefinition,
  StandaloneToolReplayConfig,
} from "../../llm/types.js";
import type { OverlaySection } from "../contextMessageCategory.js";
import type { AttachmentDraft, PendingSteer } from "../ipcTypes.js";
import type {
  AssistantMessage,
  Session,
  SessionStatus,
  TextPart,
  ToolCallPart,
} from "../../session/types.js";
import type { PermissionGateState } from "../../tools/types.js";
import type { SessionPatch } from "../contracts/index.js";
import type {
  DesktopNotifyInput,
  FsmRunShellInput,
  FsmRunShellResult,
  PersonaOverride,
  RunAgentTurnInput,
  RunAgentTurnResult,
  StreamChatFn,
  SummarizeFn,
} from "../types.js";

export type TurnRunResult = RunAgentTurnResult;

export type TurnStreamLlm = {
  client: OpenAiCompatibleClientConfig;
  stream: StreamChatFn;
};

export type TurnStartOptions = {
  userText: string;
  attachments?: AttachmentDraft[];
  continuation?: "retry";
  suppressUserMessage?: boolean;
  skipTopicBoundary?: boolean;
  resumeToolBatch?: {
    assistantMessageId: string;
    toolCallIds: string[];
  };
  parentSessionId?: string;
  subagentId?: string;
  skipPromptHook?: boolean;
};

export type PrepareToolsInput = {
  toolPredicate?: (name: string) => boolean;
  useOfferSet?: boolean;
  includeTools?: readonly string[];
};

export type PrepareToolsResult = {
  tools: OpenAiToolDefinition[];
};

export type PrepareModelWindowInput = {
  reasoningScope?: string;
  personaLabel?: string;
  agentTemplateOverride?: string;
  roleSystemPrompt?: string;
  trailingOverlay?: string;
  overlaySections?: OverlaySection[];
  skipCompact?: boolean;
  skipHardTruncate?: boolean;
  latestUserOnly?: boolean;
  tools: OpenAiToolDefinition[];
  hostedTools?: import("../../session/types.js").JsonObject[];
  progressLabel?: string;
};

export type PrepareModelWindowOk = {
  ok: true;
  reasoningScope?: string;
  messages: OpenAiChatMessage[];
  tools?: OpenAiToolDefinition[];
  demotedToolNames?: string[];
  estimatedTokens: number;
  compacted: boolean;
};

export type PrepareModelWindowResult =
  | PrepareModelWindowOk
  | { ok: false; result: TurnRunResult };

export type ModelRoundResult =
  | {
      kind: "ok";
      assistant: AssistantMessage;
      toolCalls: ToolCallPart[];
      textPart?: TextPart;
      reasoningBuf: string;
      roundBillableTokens: number;
    }
  | {
      kind: "interrupted";
      assistant: AssistantMessage;
      reasoningBuf: string;
      roundBillableTokens: number;
      sealedToolCalls: number;
    }
  | { kind: "cancelled"; result: TurnRunResult }
  | { kind: "error"; result: TurnRunResult };

export type ToolsPhaseResult =
  | {
      kind: "ok";
      cancelled: false;
      toolFailureCount: number;
      routeEvents?: import("../contracts/index.js").RouteEventPatch[];
      receipts?: import("../runTools.js").ToolCallReceipt[];
    }
  | { kind: "cancelled"; result: TurnRunResult }
  | { kind: "error"; result: TurnRunResult };

export type AwaitSubagentResult =
  | "injected"
  | "none"
  | "cancelled";

export type ComputerShortcutFastPathResult =
  | { kind: "miss" }
  | { kind: "completed"; shortcutId: string; title: string }
  | { kind: "fallback"; shortcutId: string; title: string }
  | { kind: "cancelled" };

export type TurnHostCounters = {
  modelIterations: number;
  turnBillableTokens: number;
  toolFailureCount: number;
  turnModelIterations: number;
  toolErrorCount: number;
  toolRecoveryCount: number;
  skillsReadCount: number;
};

export type CreateTurnHostConfig = {
  session: Session;
  client: OpenAiCompatibleClientConfig;
  gate: PermissionGateState;
  createId: () => string;
  signal?: AbortSignal;
  interruptPort?: { fire: (() => boolean) | null };
  onEvent?: (event: StreamEvent) => void;
  checkpoint?: () => void | Promise<void>;
  desktopNotify?: (input: DesktopNotifyInput) => void;
  requestComposerRunMode?: (mode: BuiltinComposerRunMode) => void;
  runShell?: (input: FsmRunShellInput) => Promise<FsmRunShellResult>;
  blackboardGet?: (key: string) => unknown;
  blackboardSet?: (
    key: string,
    value: unknown,
  ) => { ok: true } | { ok: false; error: string };
  hooks?: import("../../hooks/types.js").HookRunner;
  initialHookContext?: string;
  unlimitedTurnBudgets?: boolean;
  maxModelIterations?: number;
  maxTurnTokens?: number;
  isSubagentTurn?: boolean;
  contextLimitTokens?: number;
  compactTriggerRatio?: number;
  iterationProtectRawIterationCount?: number;
  iterationProtectTokenRatio?: number;
  imageUrls?: boolean;
  toolRoleImages?: boolean;
  prepareUserAttachments?: (
    attachments: AttachmentDraft[],
  ) => Promise<AttachmentDraft[]>;
  uploadReadImage?: (input: {
    imagePath: string;
    mimeType: string;
  }) => Promise<{ url: string; key: string } | null>;
  environmentContext?: {
    flags: import("../../settings/types.js").EnvironmentContextFlags;
    workspace: import("../environmentContext.js").EnvironmentWorkspaceSnapshot;
    locale: import("../environmentContext.js").EnvironmentLocaleSnapshot;
  };
  getVisionClient?: () => Promise<
    import("../../tools/types.js").VisionClientConfig | null
  >;
  getImageGenClient?: () => Promise<
    import("../../tools/types.js").ImageGenClientConfig | null
  >;
  uploadImageGenInput?: (
    bytes: Uint8Array,
    mimeType: string,
    ext: string,
  ) => Promise<string>;
  streamChat?: StreamChatFn;
  summarize?: SummarizeFn;
  topicBoundaryComplete?: SummarizeFn;
  sessionDb?: import("../../session/db/openDb.js").SessionDatabase;
  turnCheckpointRecorder?: import("../../tools/turnCheckpointPort.js").TurnCheckpointPort;
  llmBundle?: RunAgentTurnInput["llmBundle"];
  toolPredicate?: (name: string) => boolean;
  additionalTools?: import("../../tools/types.js").RegisteredTool[];
  takePendingSteer?: () => PendingSteer[];
  hasPendingSteer?: () => boolean;
  takePauseRequested?: () => boolean;
  extraSystemPrompt?: string;
  resolvePersona?: () => PersonaOverride;
  wireTrailingNote?: string;
  wireTurnContext?: { source: import("../../session/types.js").TurnContextPart["source"]; text: string };
  skillCatalogPrompt?: string;
  knowledgeCatalogPrompt?: string;
  collaborativePrompt?: string;
  turnContext?: string;
  conversationTurnLimit?: number;
  conversationTurnStartIds?: () => ReadonlySet<string>;
  parentSessionId?: string;
  subagentId?: string;
  subagentRoleKind?: import("../subagents/types.js").SubagentRole;
  listAgentSessions?: () => Session[];
  listSessionHistory?: () => import("../../session/db/sessionHistoryRepository.js").SessionHistoryRecord[];
  listWorkspaces?: () => { id: string; name: string }[];
  fsmGraphLibrary?: import("../../tools/fsmGraphAuthoring.js").FsmGraphLibraryPort;
  loops?: import("../../tools/loopsTool.js").LoopsToolPort;
  backgroundTasks?: import("../../tools/backgroundTaskPort.js").BackgroundTaskPort;
  browser?: import("../../tools/browser/port.js").BrowserToolPort;
  hasSessionBackgroundTasks?: () => boolean;
  takePendingBackgroundTaskEvents?: () => import("../../shared/backgroundTasks.js").BackgroundTaskCompletionEvent[];
  takePendingPluginCallbacks?: () => import("../../plugins/types.js").PluginCallbackEvent[];
  onNewTaskBoundary?: () => void;
  notify?: import("../../tools/notifyTool.js").NotifyToolPort;
  autoSkillSummarize?: boolean;
  resumeAfterUserAsk?: boolean;
  onTurnSettledForSkills?: RunAgentTurnInput["onTurnSettledForSkills"];
  onUserFollowUpForSkills?: RunAgentTurnInput["onUserFollowUpForSkills"];
};

export interface TurnHost {
  readonly session: Session;
  readonly gate: PermissionGateState;
  readonly createId: () => string;
  readonly signal?: AbortSignal;
  requestInterrupt(): boolean;
  readonly onEvent?: (event: StreamEvent) => void;
  readonly desktopNotify?: (input: DesktopNotifyInput) => void;
  readonly requestComposerRunMode?: (mode: "agent" | "ask" | "plan") => void;
  readonly runShell?: (input: FsmRunShellInput) => Promise<FsmRunShellResult>;
  readonly runSkillRoutine?: (input: {
    skill: string;
    routine?: string;
    inputs?: import("../../session/types.js").JsonObject;
    signal?: AbortSignal;
  }) => Promise<import("../../skillRoutines/types.js").RoutineRunResult>;
  readonly blackboardGet?: (key: string) => unknown;
  readonly blackboardSet?: (
    key: string,
    value: unknown,
  ) => { ok: true } | { ok: false; error: string };
  readonly isSubagentTurn: boolean;

  buildSkillReflectDigest(): string;

  runComputerShortcutFastPath?(input: {
    userText: string;
  }): Promise<ComputerShortcutFastPathResult>;
  collectComputerShortcut?(input?: { skipped?: boolean }): void;

  getCounters(): TurnHostCounters;
  setCounters(next: Partial<TurnHostCounters>): void;
  resetTurnBudgets(reason: string): void;
  applySessionPatch(patch: SessionPatch): void;
  planDocExists(path: string): boolean;
  readPlanDocContent?(path: string): Promise<string | null>;
  adoptPlanDoc?(path: string, executionRequested: boolean): Promise<import("../../session/types.js").SessionPlanDoc | null>;
  deletePlanDoc(path: string): void;

  startTurn(input: TurnStartOptions): Promise<"ok" | TurnRunResult>;
  appendWorkflowUserPrompt(input: {
    text: string;
    nodeId?: string;
    label?: string;
  }): Promise<void>;

  checkAbort(): boolean;
  enforceBudget(): Promise<"resume" | TurnRunResult>;
  drainPendingSteer(): Promise<boolean>;
  hasPendingSteer(): boolean;

  prepareTools(input?: PrepareToolsInput): PrepareToolsResult;

  prepareModelWindow(
    input: PrepareModelWindowInput,
  ): Promise<PrepareModelWindowResult>;

  streamModelRound(input: {
    llm: TurnStreamLlm;
    messages: OpenAiChatMessage[];
    tools: OpenAiToolDefinition[];
    builtScope?: string;
    hostedTools?: import("../../session/types.js").JsonObject[];
    latestUserOnly?: boolean;
    standaloneToolReplay?: StandaloneToolReplayConfig;
    progressText: string;
  }): Promise<ModelRoundResult>;

  runToolsPhase(
    assistant: AssistantMessage,
    toolCalls: ToolCallPart[],
    options?: {
      disabledTools?: string[];
      allowedTools?: string[];
      extra?: Record<string, unknown>;
    },
  ): Promise<ToolsPhaseResult>;

  appendSyntheticToolRound(input: {
    toolCalls: ToolCallPart[];
    progressText?: string;
  }): AssistantMessage;

  awaitSubagentBatches(options?: {
    waitIfIncomplete?: boolean;
  }): Promise<AwaitSubagentResult>;

  dropMessage(id: string): void;
  finalizeEmptyAssistant(input: {
    assistant: AssistantMessage;
    textPart?: TextPart;
    reasoningBuf: string;
  }): void;

  evaluateStopHook?(): Promise<
    | { action: "allow" }
    | { action: "continue"; reason: string }
    | { action: "stop"; stopReason?: string }
  >;

  finish(
    status: SessionStatus,
    progressText: string,
    doneReason: "completed" | "cancelled" | "paused" | "error",
    iterations?: number,
  ): Promise<TurnRunResult>;

  emitProgress(text: string): void;
  emitError(message: string): void;
  touchSession(progressText?: string): void;

  dispose(): void;
}
