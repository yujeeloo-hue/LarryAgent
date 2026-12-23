import type { SkillActor } from "../skills/types.js";
import type { StreamEvent } from "../llm/streamEvents.js";
import { beginToolTimelineEntry } from "../llm/llmTimeline/recorder.js";
import {
  isShellToolName,
  type HookRunner,
  type MergedHookResult,
} from "../hooks/index.js";
import {
  agentLogError,
  agentLogInfo,
  agentLogWarn,
  safeJsonForLog,
  truncateForLog,
} from "../logging/agentLog.js";
import { isMcpToolName, MCP_TOOL_PREFIX } from "../mcp/toolNames.js";
import { ToolReturnCode } from "../session/returnCodes.js";
import type {
  JsonObject,
  Session,
  ToolCallPart,
  ToolMessage,
  ToolResultPart,
  ToolResultContentPart,
} from "../session/types.js";
import {
  checkToolPermission,
  permissionDeniedMessage,
  permissionDeniedReturnCode,
} from "../tools/permissions.js";
import { getTool } from "../tools/registry.js";
import { executeTrashRewrite } from "../tools/policy/trashRewrite.js";
import {
  toolApprovalProgressText,
  toolAskProgressText,
  toolRunningProgressText,
} from "../tools/displayMeta.js";
import { resolveToolExecutionSummary } from "../tools/executionSummary.js";
import {
  deferredNameSet,
  isBridgeInScope,
  type ToolBridgeScope,
} from "../tools/toolBridge.js";
import type {
  PermissionGateState,
  RegisteredTool,
  ToolExecuteResult,
} from "../tools/types.js";
import {
  parseToolArgumentsRaw,
  validateToolArguments,
} from "../tools/validateToolArguments.js";
import {
  recordToolInvocation,
  type ToolInvocationReason,
  type ToolInvocationScene,
  type ToolInvocationStatus,
} from "../toolStats/index.js";
import { sealToolCallsWithCancelledResults } from "./sealOrphanToolCalls.js";
import { isToolNamePermitted } from "./policy/toolNameLists.js";
import type { RouteEventPatch, SessionPatch } from "./contracts/index.js";
import type { SessionPlan, SessionPlanDoc } from "../session/types.js";
import {
  registerToolCallAbort,
  unregisterToolCallAbort,
} from "./toolCallAbort.js";
import { isInterruptibleToolName } from "../tools/interruptibleTools.js";
import { emitToolFileWrite } from "../tools/fileWriteEvents.js";

export type RunToolsInput = {
  additionalTools?: RegisteredTool[];
  session: Session;
  assistantMessageId: string;
  toolCalls: ToolCallPart[];
  gate: PermissionGateState;
  createId: () => string;
  checkpoint?: () => void | Promise<void>;
  signal?: AbortSignal;
  interruptSignal?: AbortSignal;
  onEvent?: (event: StreamEvent) => void;
  getVisionClient?: () => Promise<
    import("../tools/types.js").VisionClientConfig | null
  >;
  getImageGenClient?: () => Promise<
    import("../tools/types.js").ImageGenClientConfig | null
  >;
  uploadImageGenInput?: (
    bytes: Uint8Array,
    mimeType: string,
    ext: string,
  ) => Promise<string>;
  uploadReadImage?: (input: {
    imagePath: string;
    mimeType: string;
  }) => Promise<{ url: string; key: string } | null>;
  toolContextExtra?: Record<string, unknown>;
  hooks?: HookRunner;
  subagents?: import("./subagents/types.js").SubagentHost;
  turnCheckpoint?: import("../tools/turnCheckpointPort.js").TurnCheckpointPort;
  listAgentSessions?: () => Session[];
  listSessionHistory?: () => import("../session/db/sessionHistoryRepository.js").SessionHistoryRecord[];
  fsmGraphLibrary?: import("../tools/fsmGraphAuthoring.js").FsmGraphLibraryPort;
  loops?: import("../tools/loopsTool.js").LoopsToolPort;
  backgroundTasks?: import("../tools/backgroundTaskPort.js").BackgroundTaskPort;
  browser?: import("../tools/browser/port.js").BrowserToolPort;
  notify?: import("../tools/notifyTool.js").NotifyToolPort;
  listWorkspaces?: () => { id: string; name: string }[];
  parentSessionId?: string;
  subagentId?: string;
  bridgeScope?: ToolBridgeScope;
  resetModelIterations?: () => void;
  allowedTools?: string[];
  phaseDisabledTools?: string[];
  applySessionPatch?: (patch: SessionPatch) => void;
};

export type RunToolsResult = {
  cancelled: boolean;
  toolFailureCount: number;
  routeEvents: RouteEventPatch[];
  receipts?: ToolCallReceipt[];
  persistenceError?: string;
  processingError?: string;
  hookStopReason?: string;
};

export type ToolCallReceipt = {
  toolCallId: string;
  name: string;
  returnCode: number;
  receipt?: JsonObject;
};

class ToolCheckpointError extends Error {
  constructor(readonly stage: "before_execution" | "after_result", cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(stage === "before_execution"
      ? `Unable to persist tool state before execution: ${detail}. The tool was not executed.`
      : `Unable to persist tool result: ${detail}. The in-memory result was preserved; the tool was not retried.`);
  }
}

function emit(onEvent: RunToolsInput["onEvent"], event: StreamEvent): void {
  onEvent?.(event);
}

function touchSession(session: Session, progressText?: string): void {
  if (progressText !== undefined) {
    session.progressText = progressText;
  }
  session.updatedAt = Date.now();
}

function emitProgress(
  session: Session,
  onEvent: RunToolsInput["onEvent"],
  text: string,
  toolName?: string,
): void {
  touchSession(session, text);
  emit(onEvent, { type: "status", status: "tool_running" });
  emit(onEvent, toolName ? { type: "progress", text, toolName } : { type: "progress", text });
}

function emitToolFinished(
  onEvent: RunToolsInput["onEvent"],
  session: Session,
  toolCallId: string,
  toolName: string,
  assistantMessageId: string,
): void {
  touchSession(session);
  emit(onEvent, {
    type: "tool_finished",
    id: toolCallId,
    name: toolName,
    messageId: assistantMessageId,
  });
}

function deniedContent(message: string): ToolResultContentPart[] {
  return [{ type: "text", text: message }];
}

function cancelledByUserContent(toolName: string): ToolResultContentPart[] {
  return [
    {
      type: "text",
      text: `The user manually stopped this ${toolName} tool call. The command was terminated and produced no result. You may retry the command, adjust it, or take a different approach.`,
    },
  ];
}

function resolveBridgeInvocation(
  call: ToolCallPart,
  bridgeScope: ToolBridgeScope | undefined,
  additionalTools: RegisteredTool[] = [],
):
  | {
      ok: true;
      tool: RegisteredTool;
      args: Record<string, unknown>;
      argsRaw: string;
      underlyingName: string;
      viaBridge: boolean;
    }
  | {
      ok: false;
      message: string;
      returnCode: number;
      resolvedTool?: RegisteredTool;
      resolvedArgs?: Record<string, unknown>;
      resolvedArgsRaw?: string;
      statsReason?: ToolInvocationReason;
    } {
  if (call.name !== "tool_call") {
    const tool = additionalTools.find(t => t.definition.name === call.name) ?? getTool(call.name);
    if (!tool) {
      return {
        ok: false,
        message:
          "Unknown tool. Use search_tools, then tool_describe / tool_call for deferred tools.",
        returnCode: ToolReturnCode.NotFound,
      };
    }
    return {
      ok: true,
      tool,
      args: call.arguments,
      argsRaw: call.argumentsRaw,
      underlyingName: call.name,
      viaBridge: false,
    };
  }

  const bridgeParsed = parseToolArgumentsRaw(call.argumentsRaw);
  if (!bridgeParsed.ok || call.argumentsError) {
    return {
      ok: false,
      message:
        call.argumentsError?.trim() ||
        (!bridgeParsed.ok ? bridgeParsed.error : "") ||
        "Invalid arguments: tool_call arguments must be a JSON object.",
      returnCode: ToolReturnCode.InvalidArguments,
    };
  }
  const bridgeArgs = bridgeParsed.value;
  const name =
    typeof bridgeArgs.name === "string" ? bridgeArgs.name.trim() : "";
  if (!name) {
    return {
      ok: false,
      message: "tool_call requires a non-empty name.",
      returnCode: ToolReturnCode.InvalidArguments,
    };
  }
  if (
    name === "tool_call" ||
    name === "tool_describe" ||
    name === "search_tools"
  ) {
    return {
      ok: false,
      message: `Cannot invoke meta tool "${name}" via tool_call.`,
      returnCode: ToolReturnCode.InvalidArguments,
    };
  }
  const deferred = deferredNameSet(
    bridgeScope?.extraDeferred?.size
      ? { scope: { extraDeferred: bridgeScope.extraDeferred } }
      : undefined,
  );
  if (!deferred.has(name)) {
    const directTool = additionalTools.find(t => t.definition.name === name) ?? getTool(name);
    return {
      ok: false,
      message: directTool
        ? `Tool "${name}" is already directly available in tools[] — call "${name}" directly instead of via tool_call.`
        : `Unknown tool "${name}". Call search_tools to discover deferred tools.`,
      returnCode: directTool ? ToolReturnCode.InvalidArguments : ToolReturnCode.NotFound,
    };
  }
  if (!isBridgeInScope(name, bridgeScope)) {
    return {
      ok: false,
      message: `Tool "${name}" is out of scope for this agent.`,
      returnCode: ToolReturnCode.PermissionDenied,
    };
  }
  const underlying = getTool(name);
  if (!underlying) {
    return {
      ok: false,
      message: `Unknown tool "${name}".`,
      returnCode: ToolReturnCode.NotFound,
    };
  }
  let argsObj: Record<string, unknown> = {};
  if (typeof bridgeArgs.arguments === "string") {
    const trimmed = bridgeArgs.arguments.trim();
    if (trimmed) {
      const nestedParsed = parseToolArgumentsRaw(trimmed);
      if (!nestedParsed.ok) {
        return {
          ok: false,
          message: `Invalid arguments: "arguments" must be a JSON object (${nestedParsed.error}).`,
          returnCode: ToolReturnCode.InvalidArguments,
          resolvedTool: underlying,
          resolvedArgs: {},
          resolvedArgsRaw: trimmed,
          statsReason: "invalid_arguments_json",
        };
      }
      argsObj = nestedParsed.value;
    }
  } else if (
    bridgeArgs.arguments &&
    typeof bridgeArgs.arguments === "object" &&
    !Array.isArray(bridgeArgs.arguments)
  ) {
    argsObj = bridgeArgs.arguments as Record<string, unknown>;
  } else if (bridgeArgs.arguments !== undefined && bridgeArgs.arguments !== null) {
    return {
      ok: false,
      message: 'Invalid arguments: "arguments" must be a JSON object.',
      returnCode: ToolReturnCode.InvalidArguments,
      resolvedTool: underlying,
      resolvedArgs: {},
      resolvedArgsRaw: JSON.stringify(bridgeArgs.arguments),
      statsReason: "invalid_arguments_schema",
    };
  }
  const argsRaw = JSON.stringify(argsObj);
  const schemaCheck = validateToolArguments(
    argsObj as import("../session/types.js").JsonObject,
    underlying.definition.validationParameters ?? underlying.definition.parameters,
  );
  if (!schemaCheck.ok) {
    return {
      ok: false,
      message: schemaCheck.error,
      returnCode: ToolReturnCode.InvalidArguments,
      resolvedTool: underlying,
      resolvedArgs: argsObj,
      resolvedArgsRaw: argsRaw,
      statsReason: "invalid_arguments_schema",
    };
  }
  return {
    ok: true,
    tool: underlying,
    args: argsObj,
    argsRaw,
    underlyingName: name,
    viaBridge: true,
  };
}

function appendToolMessageToSession(
  session: Session,
  createId: () => string,
  toolCallId: string,
  content: ToolResultContentPart[],
  returnCode: number,
  executionSummary?: string,
  assistantMessageId?: string,
): void {
  const message: ToolMessage = {
    id: createId(),
    role: "tool",
    toolCallId,
    createdAt: Date.now(),
    parts: [
      {
        type: "tool_result",
        toolCallId,
        content,
        returnCode,
        ...(executionSummary ? { executionSummary } : {}),
      },
    ],
  };
  const ownerIndex = assistantMessageId
    ? session.messages.findIndex((item) => item.role === "assistant" && item.id === assistantMessageId)
    : -1;
  if (ownerIndex < 0) {
    session.messages.push(message);
  } else {
    let insertAt = ownerIndex + 1;
    while (session.messages[insertAt]?.role === "tool") insertAt += 1;
    session.messages.splice(insertAt, 0, message);
  }
  session.updatedAt = Date.now();
}

function toolResultsForAssistant(
  session: Session,
  assistantMessageId: string,
  unanchoredStart: number,
): Map<string, ToolResultPart> {
  const ownerIndex = session.messages.findIndex(
    (message) => message.role === "assistant" && message.id === assistantMessageId,
  );
  const results = new Map<string, ToolResultPart>();
  for (let i = ownerIndex < 0 ? unanchoredStart : ownerIndex + 1; i < session.messages.length; i += 1) {
    const message = session.messages[i]!;
    if (message.role === "assistant") break;
    if (message.role !== "tool") continue;
    for (const part of message.parts) {
      if (part.type === "tool_result") results.set(part.toolCallId, part);
    }
  }
  return results;
}

function toolArgsAsObject(call: ToolCallPart): JsonObject {
  if (
    call.arguments &&
    typeof call.arguments === "object" &&
    !Array.isArray(call.arguments)
  ) {
    return call.arguments as JsonObject;
  }
  return {};
}

function summaryForToolResult(
  tool: RegisteredTool | undefined,
  call: ToolCallPart,
  content: ToolResultContentPart[],
  returnCode: number,
): string {
  return resolveToolExecutionSummary(tool, call.name, {
    args: toolArgsAsObject(call),
    returnCode,
    content,
  });
}

function previewToolContent(content: ToolResultContentPart[]): string {
  const texts = content
    .filter(
      (p): p is Extract<ToolResultContentPart, { type: "text" }> =>
        p.type === "text",
    )
    .map((p) => p.text);
  if (texts.length === 0) {
    return `[${content.length} part(s)]`;
  }
  return truncateForLog(texts.join("\n"));
}

function stampToolCallDurationMs(
  session: Session,
  toolCallId: string,
  durationMs: number,
): void {
  if (!Number.isFinite(durationMs) || durationMs < 0) return;
  for (const message of session.messages) {
    if (message.role !== "assistant") continue;
    for (const part of message.parts) {
      if (part.type === "tool_call" && part.id === toolCallId) {
        part.durationMs = durationMs;
        return;
      }
    }
  }
}

function recordStats(
  input: RunToolsInput,
  call: ToolCallPart,
  startedAt: number,
  outcome: {
    status: ToolInvocationStatus;
    reason: ToolInvocationReason;
    returnCode?: number;
    scene?: ToolInvocationScene;
  },
): void {
  const mcpServerId = mcpServerIdFromToolName(call.name);
  const localDef = input.additionalTools?.find((t) => t.definition.name === call.name)?.definition;
  stampToolCallDurationMs(input.session, call.id, Math.max(0, Date.now() - startedAt));
  recordToolInvocation({
    sessionId: input.session.id,
    ...(input.parentSessionId
      ? { parentSessionId: input.parentSessionId }
      : {}),
    ...(input.subagentId ? { subagentId: input.subagentId } : {}),
    toolCallId: call.id,
    name: call.name,
    isMcp: isMcpToolName(call.name),
    ...(mcpServerId ? { mcpServerId } : {}),
    status: outcome.status,
    reason: outcome.reason,
    ...(outcome.returnCode != null ? { returnCode: outcome.returnCode } : {}),
    startedAt,
    durationMs: Math.max(0, Date.now() - startedAt),
    ...(localDef ? { toolDefinition: localDef } : {}),
    ...(outcome.scene ? { scene: outcome.scene } : {}),
  });
}

function failureSceneFromCall(
  call: ToolCallPart,
  extras?: Partial<ToolInvocationScene>,
): ToolInvocationScene {
  return {
    ...(typeof call.arguments === "object" &&
    call.arguments !== null &&
    !Array.isArray(call.arguments)
      ? { arguments: call.arguments as JsonObject }
      : {}),
    ...(call.argumentsRaw ? { argumentsRaw: call.argumentsRaw } : {}),
    ...extras,
  };
}

function mcpServerIdFromToolName(name: string): string | undefined {
  if (!isMcpToolName(name)) return undefined;
  const rest = name.slice(MCP_TOOL_PREFIX.length);
  const idx = rest.indexOf("__");
  if (idx <= 0) return undefined;
  return rest.slice(0, idx);
}

function applyUpdatedInput(call: ToolCallPart, updated: JsonObject): void {
  call.arguments = updated;
  try {
    call.argumentsRaw = JSON.stringify(updated);
  } catch {
    call.argumentsRaw = "{}";
  }
}

function appendAdditionalContext(
  content: ToolResultContentPart[],
  context: string | undefined,
): ToolResultContentPart[] {
  const trimmed = context?.trim();
  if (!trimmed) return content;
  return [
    ...content,
    { type: "text", text: `\n[Hook context]\n${trimmed}` },
  ];
}

function safeTimelineJson(value: unknown): string | undefined {
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

function applyOutputRewrite(
  content: ToolResultContentPart[],
  rewrite: MergedHookResult["updatedMcpToolOutput"],
): ToolResultContentPart[] {
  if (rewrite === undefined) return content;
  if (typeof rewrite === "string") {
    return [{ type: "text", text: rewrite }];
  }
  if (Array.isArray(rewrite)) return rewrite;
  return content;
}

function hookDenyMessage(
  toolName: string,
  result: MergedHookResult,
): string {
  return (
    result.permissionDecisionReason?.trim() ||
    result.reason?.trim() ||
    result.stopReason?.trim() ||
    `Permission denied: hook blocked ${toolName}.`
  );
}

function emitHookSystemMessages(
  onEvent: RunToolsInput["onEvent"],
  result: MergedHookResult,
): void {
  for (const msg of result.systemMessages) {
    if (msg.trim()) {
      emit(onEvent, { type: "progress", text: msg.trim() });
    }
  }
}

async function runPreToolHooks(input: {
  hooks: HookRunner;
  session: Session;
  call: ToolCallPart;
  args: JsonObject;
  onEvent?: RunToolsInput["onEvent"];
}): Promise<MergedHookResult> {
  const { hooks, session, call, args, onEvent } = input;
  const merged = await hooks.run("PreToolUse", {
    session_id: session.id,
    cwd: session.workspacePath,
    tool_name: call.name,
    tool_use_id: call.id,
    tool_input: args,
  });
  emitHookSystemMessages(onEvent, merged);
  if (merged.updatedInput) {
    applyUpdatedInput(call, merged.updatedInput);
  }
  return merged;
}

async function runPermissionRequestHook(input: {
  hooks: HookRunner;
  session: Session;
  toolName: string;
  args: JsonObject;
  onEvent?: RunToolsInput["onEvent"];
}): Promise<MergedHookResult> {
  const result = await input.hooks.run("PermissionRequest", {
    session_id: input.session.id,
    cwd: input.session.workspacePath,
    tool_name: input.toolName,
    tool_input: input.args,
  });
  emitHookSystemMessages(input.onEvent, result);
  return result;
}

async function runPostToolHooks(input: {
  hooks: HookRunner;
  session: Session;
  call: ToolCallPart;
  args: JsonObject;
  result: ToolExecuteResult;
  success: boolean;
  errorMessage?: string;
  onEvent?: RunToolsInput["onEvent"];
}): Promise<MergedHookResult> {
  const { hooks, session, call, args, result, success, onEvent } = input;
  if (!success) {
    const failed = await hooks.run("PostToolUseFailure", {
      session_id: session.id,
      cwd: session.workspacePath,
      tool_name: call.name,
      tool_use_id: call.id,
      tool_input: args,
      error:
        input.errorMessage?.trim() ||
        previewToolContent(result.content) ||
        `Tool failed with code ${result.returnCode}`,
      is_interrupt: result.returnCode === ToolReturnCode.Cancelled,
    });
    emitHookSystemMessages(onEvent, failed);
    return failed;
  }

  const post = await hooks.run("PostToolUse", {
    session_id: session.id,
    cwd: session.workspacePath,
    tool_name: call.name,
    tool_use_id: call.id,
    tool_input: args,
    tool_response: result.content,
  });
  emitHookSystemMessages(onEvent, post);
  return post;
}

function appendPostHookFeedback(
  content: ToolResultContentPart[],
  postHook: MergedHookResult,
): ToolResultContentPart[] {
  let out = applyOutputRewrite(content, postHook.updatedMcpToolOutput);
  out = appendAdditionalContext(out, postHook.additionalContext);
  if (postHook.decision === "block" && postHook.reason?.trim()) {
    out = [
      ...out,
      { type: "text", text: `\n[PostToolUse hook feedback]\n${postHook.reason.trim()}` },
    ];
  }
  return out;
}

export async function runTools(input: RunToolsInput): Promise<RunToolsResult> {
  const {
    session,
    assistantMessageId,
    toolCalls,
    gate,
    createId,
    signal,
    interruptSignal,
    onEvent,
    getVisionClient,
    getImageGenClient,
    uploadImageGenInput,
    uploadReadImage,
    toolContextExtra,
    hooks,
    subagents,
    turnCheckpoint,
    listAgentSessions,
    listSessionHistory,
    listWorkspaces,
    fsmGraphLibrary,
    loops,
    backgroundTasks,
    browser,
    notify,
    bridgeScope,
    resetModelIterations,
    subagentId,
  } = input;

  const routeEvents: RouteEventPatch[] = [];
  const receipts: ToolCallReceipt[] = [];
  const unanchoredStart = session.messages.length;
  const owner = session.messages.find(
    (message) => message.role === "assistant" && message.id === assistantMessageId,
  );
  const scopedResults = () => toolResultsForAssistant(session, assistantMessageId, unanchoredStart);
  const failureCount = (): number => {
    const ids = new Set(toolCalls.map((call) => call.id));
    return [...scopedResults()].filter(([id, result]) => ids.has(id) && result.returnCode !== 0).length;
  };

  function setToolCallStatus(part: ToolCallPart, status: ToolCallPart["status"]): void {
    part.status = status;
    for (const candidate of [...(owner?.parts ?? []), ...toolCalls]) {
      if (candidate.type === "tool_call" && candidate.id === part.id) candidate.status = status;
    }
  }

  async function checkpoint(stage: ToolCheckpointError["stage"]): Promise<void> {
    try {
      await input.checkpoint?.();
    } catch (error) {
      throw new ToolCheckpointError(stage, error);
    }
  }

  async function appendToolMessage(
    resultSession: Session,
    resultCreateId: () => string,
    toolCallId: string,
    content: ToolResultContentPart[],
    returnCode: number,
    executionSummary?: string,
  ): Promise<void> {
    appendToolMessageToSession(resultSession, resultCreateId, toolCallId, content,
      returnCode, executionSummary, assistantMessageId);
    await checkpoint("after_result");
  }

  async function checkpointSealedBatch(cancelled: boolean): Promise<RunToolsResult> {
    try {
      await checkpoint("after_result");
      return { cancelled, toolFailureCount: 0, routeEvents };
    } catch (error) {
      if (!(error instanceof ToolCheckpointError)) throw error;
      emit(onEvent, { type: "error", message: error.message });
      return { cancelled: false, toolFailureCount: failureCount(), routeEvents,
        persistenceError: error.message };
    }
  }

  const cancelBatch = async (reason: string): Promise<RunToolsResult> => {
    const sealed = sealToolCallsWithCancelledResults(
      session,
      createId,
      toolCalls,
      "Cancelled",
      assistantMessageId,
    );
    for (const call of sealed) {
      emitToolFinished(onEvent, session, call.id, call.name, assistantMessageId);
    }
    if (sealed.length > 0) {
      agentLogWarn("tool.cancelled_batch_sealed", {
        sessionId: session.id,
        sealed: sealed.length,
        reason,
        toolCallIds: sealed.map((c) => c.id),
      });
    }
    return sealed.length > 0 ? checkpointSealedBatch(true)
      : { cancelled: true, toolFailureCount: 0, routeEvents };
  };

  const interruptBatch = async (): Promise<RunToolsResult> => {
    const sealed = sealToolCallsWithCancelledResults(
      session, createId, toolCalls,
      "Interrupted by user message — not executed",
      assistantMessageId,
    );
    for (const call of sealed) {
      emitToolFinished(onEvent, session, call.id, call.name, assistantMessageId);
    }
    return sealed.length > 0 ? checkpointSealedBatch(false)
      : { cancelled: false, toolFailureCount: 0, routeEvents };
  };

  const batchExtra: {
    planSnapshot: SessionPlan | null;
    planDocSnapshot: SessionPlanDoc | null;
    requirePlanDocForCreatePlan?: boolean;
  } & Record<string, unknown> = {
    planSnapshot: session.plan ?? null,
    planDocSnapshot: session.planDoc ?? null,
    ...(input.toolContextExtra ?? {}),
  };

  const phaseDisabledTools = (input.phaseDisabledTools ?? []).filter(
    (n): n is string => typeof n === "string" && n.length > 0,
  );

  let desktopBatchReachedCheckpoint = false;
  for (const call of toolCalls) {
    try {
    const isBatchCall = call.name === "computer_batch" || (call.name === "tool_call" && call.arguments?.name === "computer_batch");
    const existing = scopedResults().get(call.id);
    if (existing) {
      if (isBatchCall) desktopBatchReachedCheckpoint = true;
      setToolCallStatus(call, existing.returnCode === ToolReturnCode.Success ? "done"
        : existing.returnCode === ToolReturnCode.Cancelled ? "cancelled" : "error");
      continue;
    }
    const recordedCall = owner?.parts.find((part) => part.type === "tool_call" &&
      part.id === call.id && part.status !== "pending");
    const priorStatus = recordedCall?.type === "tool_call" ? recordedCall.status : call.status;
    if (priorStatus !== "pending") {
      if (isBatchCall) desktopBatchReachedCheckpoint = true;
      const message = `Execution outcome is unknown: this call was already marked ${priorStatus} but has no recorded result. It was not retried. Verify any prior side effects before requesting another execution.`;
      const content = deniedContent(message);
      setToolCallStatus(call, "error");
      await appendToolMessage(session, createId, call.id, content, ToolReturnCode.GenericFailure,
        summaryForToolResult(getTool(call.name), call, content, ToolReturnCode.GenericFailure));
      emitToolFinished(onEvent, session, call.id, call.name, assistantMessageId);
      continue;
    }
    if (signal?.aborted) {
      setToolCallStatus(call, "cancelled");
      agentLogWarn("tool.cancelled", {
        sessionId: session.id,
        toolCallId: call.id,
        name: call.name,
        reason: "abort_before_start",
      });
      recordStats(input, call, Date.now(), {
        status: "cancelled",
        reason: "abort_before_start",
        scene: failureSceneFromCall(call, {
          errorMessage: "Aborted before tool start",
        }),
      });
      return cancelBatch("abort_before_start");
    }
    if (interruptSignal?.aborted) return interruptBatch();

    emitProgress(session, onEvent, toolRunningProgressText(call.name), call.name);

    const startedAt = Date.now();
    agentLogInfo("tool.start", {
      sessionId: session.id,
      toolCallId: call.id,
      name: call.name,
      arguments: safeJsonForLog(call.arguments),
    });

    const parsedArgs = parseToolArgumentsRaw(call.argumentsRaw);
    if (!parsedArgs.ok || call.argumentsError) {
      let message =
        call.argumentsError?.trim() ||
        (!parsedArgs.ok ? parsedArgs.error : "") ||
        "Invalid arguments: tool arguments must be a JSON object.";
      const raw = call.argumentsRaw.trim();
      if (raw.length > 0 && !parsedArgs.ok) {
        const looksTruncated =
          !raw.endsWith("}") &&
          (raw.includes('"content"') ||
            raw.includes('"patch"') ||
            raw.includes('"patch_text"') ||
            raw.includes('"old_string"') ||
            raw.includes('"new_string"'));
        if (looksTruncated) {
          message =
            "Invalid arguments: tool arguments JSON was truncated mid-stream. " +
            "Retry with a smaller write_file chunk, or a shorter old_string / smaller V4A patch.";
        }
      }
      call.arguments = parsedArgs.value;
      call.argumentsError = message;
      setToolCallStatus(call, "error");
      const content = deniedContent(message);
      const returnCode = ToolReturnCode.InvalidArguments;
      await appendToolMessage(
        session,
        createId,
        call.id,
        content,
        returnCode,
        summaryForToolResult(undefined, call, content, returnCode),
      );
      agentLogWarn("tool.denied", {
        sessionId: session.id,
        toolCallId: call.id,
        name: call.name,
        reason: "invalid_arguments_json",
        returnCode: ToolReturnCode.InvalidArguments,
        durationMs: Date.now() - startedAt,
      });
      recordStats(input, call, startedAt, {
        status: "invalid",
        reason: "invalid_arguments_json",
        returnCode: ToolReturnCode.InvalidArguments,
        scene: failureSceneFromCall(call, {
          errorMessage: message,
          resultText: message,
        }),
      });
      emitToolFinished(onEvent, session, call.id, call.name, assistantMessageId);
      continue;
    }
    call.arguments = parsedArgs.value;
    delete call.argumentsError;

    const resolved = resolveBridgeInvocation(call, bridgeScope, input.additionalTools);
    if (!resolved.ok) {
      const content = deniedContent(resolved.message);
      const returnCode = resolved.returnCode;
      const statsCall: ToolCallPart = resolved.resolvedTool
        ? {
            ...call,
            name: resolved.resolvedTool.definition.name,
            arguments: (resolved.resolvedArgs ?? {}) as JsonObject,
            argumentsRaw: resolved.resolvedArgsRaw ?? call.argumentsRaw,
          }
        : call;
      const statsReason: ToolInvocationReason = resolved.statsReason ?? "bridge_resolve_failed";
      setToolCallStatus(call, "error");
      await appendToolMessage(
        session,
        createId,
        call.id,
        content,
        returnCode,
        summaryForToolResult(resolved.resolvedTool, statsCall, content, returnCode),
      );
      agentLogWarn("tool.denied", {
        sessionId: session.id,
        toolCallId: call.id,
        name: statsCall.name,
        reason: statsReason,
        returnCode,
        durationMs: Date.now() - startedAt,
      });
      recordStats(input, statsCall, startedAt, {
        status: "invalid",
        reason: statsReason,
        returnCode,
        scene: failureSceneFromCall(statsCall, {
          errorMessage: resolved.message,
          resultText: resolved.message,
        }),
      });
      emitToolFinished(onEvent, session, call.id, statsCall.name, assistantMessageId);
      continue;
    }

    const registered = resolved.tool;
    const underlyingName = resolved.underlyingName;
    const effectiveCall: ToolCallPart = resolved.viaBridge
      ? {
          ...call,
          name: underlyingName,
          arguments: resolved.args as JsonObject,
          argumentsRaw: resolved.argsRaw,
        }
      : call;
    let executeArgs = effectiveCall.arguments as JsonObject;

    if (desktopBatchReachedCheckpoint && (underlyingName.startsWith("computer_") || underlyingName === "capture_app_window")) {
      const content = deniedContent("Not executed: the desktop batch has returned a checkpoint. Review its receipt before requesting further desktop actions.");
      const returnCode = ToolReturnCode.GenericFailure;
      setToolCallStatus(call, "error");
      await appendToolMessage(session, createId, call.id, content, returnCode,
        summaryForToolResult(registered, effectiveCall, content, returnCode));
      emitToolFinished(onEvent, session, call.id, underlyingName, assistantMessageId);
      continue;
    }
    if (underlyingName === "computer_batch") desktopBatchReachedCheckpoint = true;

    const allowedTools = input.allowedTools;
    if (
      Array.isArray(allowedTools) &&
      allowedTools.length > 0 &&
      !isToolNamePermitted(underlyingName, { allowTools: allowedTools })
    ) {
      const message = `Tool "${underlyingName}" is not on the current allowlist and cannot run.`;
      const content = deniedContent(message);
      const returnCode = ToolReturnCode.PermissionDenied;
      setToolCallStatus(call, "error");
      await appendToolMessage(
        session,
        createId,
        call.id,
        content,
        returnCode,
        summaryForToolResult(registered, effectiveCall, content, returnCode),
      );
      agentLogWarn("tool.allowlist_denied", {
        sessionId: session.id,
        toolCallId: call.id,
        name: underlyingName,
        returnCode,
        durationMs: Date.now() - startedAt,
      });
      recordStats(input, effectiveCall, startedAt, {
        status: "denied",
        reason: "allowlist_denied",
        returnCode,
        scene: failureSceneFromCall(effectiveCall, {
          errorMessage: message,
          resultText: message,
        }),
      });
      emitToolFinished(onEvent, session, call.id, underlyingName, assistantMessageId);
      continue;
    }

    const phaseDisabledName = [call.name, underlyingName].find(
      (name) => !isToolNamePermitted(name, { denyTools: phaseDisabledTools }),
    );
    if (phaseDisabledName) {
      const message = `Tool "${phaseDisabledName}" is not available in the current phase. It is disabled for this role; choose a tool that fits the current phase, or move to the phase where it is allowed.`;
      const content = deniedContent(message);
      const returnCode = ToolReturnCode.PermissionDenied;
      setToolCallStatus(call, "error");
      await appendToolMessage(
        session,
        createId,
        call.id,
        content,
        returnCode,
        summaryForToolResult(registered, effectiveCall, content, returnCode),
      );
      agentLogWarn("tool.phase_disabled", {
        sessionId: session.id,
        toolCallId: call.id,
        name: underlyingName,
        returnCode,
        durationMs: Date.now() - startedAt,
      });
      recordStats(input, effectiveCall, startedAt, {
        status: "denied",
        reason: "phase_disabled",
        returnCode,
        scene: failureSceneFromCall(effectiveCall, {
          errorMessage: message,
          resultText: message,
        }),
      });
      emitToolFinished(onEvent, session, call.id, underlyingName, assistantMessageId);
      continue;
    }

    if (
      bridgeScope &&
      call.name !== "search_tools" &&
      call.name !== "tool_describe" &&
      call.name !== "tool_call" &&
      !isBridgeInScope(underlyingName, bridgeScope)
    ) {
      const message = `Tool "${underlyingName}" is out of scope for this agent.`;
      const content = deniedContent(message);
      const returnCode = ToolReturnCode.PermissionDenied;
      setToolCallStatus(call, "error");
      await appendToolMessage(
        session,
        createId,
        call.id,
        content,
        returnCode,
        summaryForToolResult(registered, effectiveCall, content, returnCode),
      );
      agentLogWarn("tool.denied", {
        sessionId: session.id,
        toolCallId: call.id,
        name: underlyingName,
        reason: "bridge_scope_denied",
        returnCode,
        durationMs: Date.now() - startedAt,
      });
      recordStats(input, effectiveCall, startedAt, {
        status: "denied",
        reason: "bridge_scope_denied",
        returnCode,
        scene: failureSceneFromCall(effectiveCall, {
          errorMessage: message,
          resultText: message,
        }),
      });
      emitToolFinished(onEvent, session, call.id, underlyingName, assistantMessageId);
      continue;
    }

    try { gate.authorizeTool?.(underlyingName, executeArgs); }
    catch (error) {
      if (signal?.aborted) return cancelBatch("abort_during_authorization");
      const message = error instanceof Error ? error.message : String(error);
      const content = deniedContent(message);
      const returnCode = ToolReturnCode.PermissionDenied;
      setToolCallStatus(call,"error");
      await appendToolMessage(session,createId,call.id,content,returnCode,summaryForToolResult(registered,effectiveCall,content,returnCode));
      agentLogWarn("tool.denied", {
        sessionId: session.id,
        toolCallId: call.id,
        name: underlyingName,
        reason: "authorization_denied",
        returnCode,
        durationMs: Date.now() - startedAt,
      });
      recordStats(input, effectiveCall, startedAt, {
        status: "denied",
        reason: "authorization_denied",
        returnCode,
        scene: failureSceneFromCall(effectiveCall, {
          errorMessage: message,
          resultText: message,
        }),
      });
      emitToolFinished(onEvent,session,call.id,underlyingName,assistantMessageId);
      continue;
    }
    emitProgress(session, onEvent, toolRunningProgressText(underlyingName), underlyingName);

    const progressGate: PermissionGateState = {
      get fullPermissionsEnabled() {
        return gate.fullPermissionsEnabled;
      },
      get reviewHighRisk() {
        return gate.reviewHighRisk === true;
      },
      enableFullPermissions: () => {
        gate.enableFullPermissions();
        emit(onEvent, { type: "full_permissions", enabled: true });
      },
      requestConfirmation: async (req) => {
        if (hooks && req.source !== "hook_ask" && req.source !== "force_ask") {
          const permHook = await runPermissionRequestHook({
            hooks,
            session,
            toolName: req.toolName,
            args: req.arguments,
            onEvent,
          });
          if (permHook.permissionRequestDecision?.behavior === "allow") {
            if (permHook.permissionRequestDecision.updatedInput) {
              Object.assign(
                req.arguments,
                permHook.permissionRequestDecision.updatedInput,
              );
            }
            return true;
          }
          if (
            permHook.permissionRequestDecision?.behavior === "deny" ||
            permHook.decision === "block" ||
            permHook.continue === false
          ) {
            return false;
          }
        }
        emitProgress(
          session,
          onEvent,
          toolApprovalProgressText(req.toolName),
          req.toolName,
        );
        return gate.requestConfirmation(req);
      },
      requestUserAsk: async (req) => {
        emitProgress(
          session,
          onEvent,
          toolAskProgressText(underlyingName),
          underlyingName,
        );
        return gate.requestUserAsk(req);
      },
    };

    let preHook: MergedHookResult | null = null;
    if (hooks) {
      preHook = await runPreToolHooks({
        hooks,
        session,
        call: effectiveCall,
        args: executeArgs,
        onEvent,
      });
      if (signal?.aborted) {
        setToolCallStatus(call, "cancelled");
        agentLogWarn("tool.cancelled", {
          sessionId: session.id,
          toolCallId: call.id,
          name: underlyingName,
          reason: "abort_during_hook",
        });
        recordStats(input, effectiveCall, startedAt, {
          status: "cancelled",
          reason: "abort_during_hook",
          scene: failureSceneFromCall(effectiveCall, {
            errorMessage: "Aborted during pre-tool hook",
          }),
        });
        return cancelBatch("abort_during_hook");
      }
      if (preHook.continue === false) {
        const stopReason =
          preHook.stopReason?.trim() ||
          preHook.reason?.trim() ||
          `Stopped by PreToolUse hook on ${underlyingName}`;
        const content = deniedContent(stopReason);
        setToolCallStatus(call, "cancelled");
        await appendToolMessage(
          session,
          createId,
          call.id,
          content,
          ToolReturnCode.Cancelled,
          summaryForToolResult(registered, effectiveCall, content, ToolReturnCode.Cancelled),
        );
        emitToolFinished(onEvent, session, call.id, underlyingName, assistantMessageId);
        return {
          cancelled: false,
          toolFailureCount: failureCount(),
          routeEvents,
          receipts,
          hookStopReason: stopReason,
        };
      }
      if (preHook.permissionDecision === "deny" || preHook.decision === "block") {
        const message = hookDenyMessage(underlyingName, preHook);
        const content = deniedContent(message);
        const returnCode = ToolReturnCode.Cancelled;
        setToolCallStatus(call, "cancelled");
        await appendToolMessage(
          session,
          createId,
          call.id,
          content,
          returnCode,
          summaryForToolResult(registered, effectiveCall, content, returnCode),
        );
        emit(onEvent, {
          type: "progress",
          text: `Hook denied ${underlyingName}`,
        });
        agentLogWarn("tool.denied", {
          sessionId: session.id,
          toolCallId: call.id,
          name: underlyingName,
          reason: "hook_denied",
          returnCode: ToolReturnCode.Cancelled,
          durationMs: Date.now() - startedAt,
        });
        recordStats(input, effectiveCall, startedAt, {
          status: "denied",
          reason: "hook_denied",
          returnCode: ToolReturnCode.Cancelled,
          scene: failureSceneFromCall(effectiveCall, {
            errorMessage: message,
            resultText: message,
            hookMessage: message,
          }),
        });
        emitToolFinished(onEvent, session, call.id, underlyingName, assistantMessageId);
        continue;
      }
      if (
        preHook.permissionDecision === "ask" ||
        preHook.permissionDecision === "force_ask"
      ) {
        const approved = await progressGate.requestConfirmation({
          toolName: underlyingName,
          arguments: effectiveCall.arguments as JsonObject,
          source:
            preHook.permissionDecision === "force_ask"
              ? "force_ask"
              : "hook_ask",
        });
        if (signal?.aborted) {
          setToolCallStatus(call, "cancelled");
          agentLogWarn("tool.cancelled", {
            sessionId: session.id,
            toolCallId: call.id,
            name: underlyingName,
            reason: "abort_during_hook",
          });
          recordStats(input, effectiveCall, startedAt, {
            status: "cancelled",
            reason: "abort_during_hook",
            scene: failureSceneFromCall(effectiveCall, {
              errorMessage: "Aborted during hook ask",
            }),
          });
          return cancelBatch("abort_during_hook");
        }
        if (!approved) {
          const message =
            preHook.permissionDecisionReason?.trim() ||
            preHook.reason?.trim() ||
            `Permission denied: ${underlyingName} was not approved.`;
          const content = deniedContent(message);
          const returnCode = ToolReturnCode.Cancelled;
          setToolCallStatus(call, "cancelled");
          await appendToolMessage(
            session,
            createId,
            call.id,
            content,
            returnCode,
            summaryForToolResult(registered, effectiveCall, content, returnCode),
          );
          agentLogWarn("tool.denied", {
            sessionId: session.id,
            toolCallId: call.id,
            name: underlyingName,
            reason: "hook_ask_denied",
            returnCode: ToolReturnCode.Cancelled,
            durationMs: Date.now() - startedAt,
          });
          recordStats(input, effectiveCall, startedAt, {
            status: "denied",
            reason: "hook_ask_denied",
            returnCode: ToolReturnCode.Cancelled,
            scene: failureSceneFromCall(effectiveCall, {
              errorMessage: message,
              resultText: message,
              hookMessage: message,
            }),
          });
          emitToolFinished(onEvent, session, call.id, underlyingName, assistantMessageId);
          continue;
        }
      }
    }

    executeArgs = effectiveCall.arguments as JsonObject;

    if (!resolved.viaBridge) {
      const schemaCheck = validateToolArguments(
        executeArgs,
        registered.definition.validationParameters ?? registered.definition.parameters,
      );
      if (!schemaCheck.ok) {
        setToolCallStatus(call, "error");
        const content = deniedContent(schemaCheck.error);
        const returnCode = ToolReturnCode.InvalidArguments;
        await appendToolMessage(
          session,
          createId,
          call.id,
          content,
          returnCode,
          summaryForToolResult(registered, effectiveCall, content, returnCode),
        );
        agentLogWarn("tool.denied", {
          sessionId: session.id,
          toolCallId: call.id,
          name: underlyingName,
          reason: "invalid_arguments_schema",
          returnCode: ToolReturnCode.InvalidArguments,
          durationMs: Date.now() - startedAt,
          message: schemaCheck.error,
        });
        recordStats(input, effectiveCall, startedAt, {
          status: "invalid",
          reason: "invalid_arguments_schema",
          returnCode: ToolReturnCode.InvalidArguments,
          scene: failureSceneFromCall(effectiveCall, {
            errorMessage: schemaCheck.error,
            resultText: schemaCheck.error,
          }),
        });
        emitToolFinished(onEvent, session, call.id, underlyingName, assistantMessageId);
        continue;
      }
    }

    const decision = await checkToolPermission({
      toolName: registered.definition.name,
      defaultLevel: registered.definition.defaultPermissionLevel,
      arguments: executeArgs,
      gate: progressGate,
      ...(registered.definition.assessRisk
        ? { assessRisk: registered.definition.assessRisk }
        : {}),
      workspacePath: session.workspacePath,
      ...(preHook?.permissionDecision === "allow" &&
      preHook.allowFromNonPluginHook === true
        ? { hookApproved: true }
        : {}),
    });

    if (signal?.aborted) {
      setToolCallStatus(call, "cancelled");
      agentLogWarn("tool.cancelled", {
        sessionId: session.id,
        toolCallId: call.id,
        name: underlyingName,
        reason: "abort_during_permission",
      });
      recordStats(input, effectiveCall, startedAt, {
        status: "cancelled",
        reason: "abort_during_permission",
        scene: failureSceneFromCall(effectiveCall, {
          errorMessage: "Aborted during permission check",
          permissionLevel: registered.definition.defaultPermissionLevel,
        }),
      });
      return cancelBatch("abort_during_permission");
    }

    if (!decision.allowed) {
      const returnCode = permissionDeniedReturnCode(decision.reason);
      const message = permissionDeniedMessage(underlyingName, decision);
      const content = deniedContent(message);
      setToolCallStatus(
        call,
        returnCode === ToolReturnCode.Cancelled ? "cancelled" : "error",
      );
      await appendToolMessage(
        session,
        createId,
        call.id,
        content,
        returnCode,
        summaryForToolResult(registered, effectiveCall, content, returnCode),
      );
      agentLogWarn("tool.denied", {
        sessionId: session.id,
        toolCallId: call.id,
        name: underlyingName,
        reason: decision.reason,
        returnCode,
        durationMs: Date.now() - startedAt,
      });
      recordStats(input, effectiveCall, startedAt, {
        status: "denied",
        reason:
          decision.reason === "full_permissions_required"
            ? "full_permissions_required"
            : decision.reason === "risk_blocked"
              ? "risk_blocked"
              : "user_denied",
        returnCode,
        scene: failureSceneFromCall(effectiveCall, {
          errorMessage: message,
          resultText: message,
          permissionLevel: registered.definition.defaultPermissionLevel,
        }),
      });
      emitToolFinished(onEvent, session, call.id, underlyingName, assistantMessageId);
      continue;
    }

    if (interruptSignal?.aborted) return interruptBatch();

    const callAbort = new AbortController();
    const onTurnAbort = () => callAbort.abort();
    if (signal) {
      if (signal.aborted) callAbort.abort();
      else signal.addEventListener("abort", onTurnAbort, { once: true });
    }
    const onInterruptAbort = () => callAbort.abort();
    if (interruptSignal && isInterruptibleToolName(underlyingName)) {
      if (interruptSignal.aborted) callAbort.abort();
      else {
        interruptSignal.addEventListener("abort", onInterruptAbort, {
          once: true,
        });
      }
    }
    registerToolCallAbort(session.id, call.id, callAbort);
    const timelineArgsRaw = safeTimelineJson(executeArgs);
    const timelineTool = beginToolTimelineEntry({
      sessionId: session.id,
      name: underlyingName,
      toolCallId: call.id,
      ...(timelineArgsRaw !== undefined ? { argsRaw: timelineArgsRaw } : {}),
    });
    let timelineError: string | undefined;
    let timelineResultRaw: string | undefined;
    let timelineReturnCode: number | undefined;
    let executedResult: ToolExecuteResult | undefined;
    try {
      gate.authorizeTool?.(underlyingName, executeArgs);
      emitProgress(session, onEvent, toolRunningProgressText(underlyingName), underlyingName);
      setToolCallStatus(call, "running");
      if (input.checkpoint && !owner?.parts.some(
        (part) => part.type === "tool_call" && part.id === call.id,
      )) {
        throw new ToolCheckpointError("before_execution",
          new Error("Missing owning assistant/tool call in the persisted transcript"));
      }
      await checkpoint("before_execution");
      if (signal?.aborted) {
        setToolCallStatus(call, "pending");
        return cancelBatch("abort_before_execute");
      }
      if (interruptSignal?.aborted) {
        setToolCallStatus(call, "pending");
        return interruptBatch();
      }
      if (callAbort.signal.aborted) throw new DOMException("Aborted", "AbortError");
      gate.beforeToolExecute?.(underlyingName, executeArgs);
      if (decision.rewrite) for (const target of decision.rewrite.targets) {
        gate.authorizeTool?.("write_file", { path: target, content: "" });
        gate.assertPath?.(target);
      }
      const invokeNestedTool = async (
        nestedName: string,
        nestedRawArgs: JsonObject,
        nestedOptions?: { signal?: AbortSignal },
      ): Promise<ToolExecuteResult> => {
        const nestedStartedAt = Date.now();
        const nestedSignal = nestedOptions?.signal ?? callAbort.signal;
        if (nestedSignal.aborted || signal?.aborted) {
          return {
            returnCode: ToolReturnCode.Cancelled,
            content: cancelledByUserContent(nestedName),
          };
        }
        const nestedRegistered =
          input.additionalTools?.find((t) => t.definition.name === nestedName) ??
          getTool(nestedName);
        if (!nestedRegistered) {
          return {
            returnCode: ToolReturnCode.NotFound,
            content: deniedContent(`Unknown tool "${nestedName}".`),
          };
        }
        let nestedArgs: JsonObject = nestedRawArgs ?? {};
        const nestedCallId = `${call.id}:wf:${createId()}`;
        let nestedCall: ToolCallPart = {
          type: "tool_call",
          id: nestedCallId,
          name: nestedName,
          status: "running",
          arguments: nestedArgs,
          argumentsRaw: JSON.stringify(nestedArgs),
        };
        if (
          Array.isArray(input.allowedTools) &&
          input.allowedTools.length > 0 &&
          !isToolNamePermitted(nestedName, { allowTools: input.allowedTools })
        ) {
          return {
            returnCode: ToolReturnCode.PermissionDenied,
            content: deniedContent(
              `Tool "${nestedName}" is not on the current allowlist and cannot run.`,
            ),
          };
        }
        if (phaseDisabledTools.includes(nestedName)) {
          return {
            returnCode: ToolReturnCode.PermissionDenied,
            content: deniedContent(
              `Tool "${nestedName}" is disabled in the current workflow phase.`,
            ),
          };
        }
        if (bridgeScope && !isBridgeInScope(nestedName, bridgeScope)) {
          return {
            returnCode: ToolReturnCode.PermissionDenied,
            content: deniedContent(
              `Tool "${nestedName}" is outside this session's tool scope.`,
            ),
          };
        }
        let nestedPreHook: MergedHookResult | null = null;
        if (hooks) {
          nestedPreHook = await runPreToolHooks({
            hooks,
            session,
            call: nestedCall,
            args: nestedArgs,
            onEvent,
          });
          if (nestedPreHook.updatedInput) {
            nestedArgs = nestedPreHook.updatedInput;
            nestedCall = {
              ...nestedCall,
              arguments: nestedArgs,
              argumentsRaw: JSON.stringify(nestedArgs),
            };
          }
          if (nestedSignal.aborted || signal?.aborted) {
            return {
              returnCode: ToolReturnCode.Cancelled,
              content: cancelledByUserContent(nestedName),
            };
          }
          if (
            nestedPreHook.continue === false ||
            nestedPreHook.permissionDecision === "deny" ||
            nestedPreHook.decision === "block"
          ) {
            const msg = hookDenyMessage(nestedName, nestedPreHook);
            recordStats(input, nestedCall, nestedStartedAt, {
              status: "denied",
              reason: "hook_denied",
              returnCode: ToolReturnCode.Cancelled,
              scene: failureSceneFromCall(nestedCall, {
                errorMessage: msg,
                resultText: msg,
                hookMessage: msg,
              }),
            });
            return {
              returnCode: ToolReturnCode.Cancelled,
              content: deniedContent(msg),
            };
          }
          if (
            nestedPreHook.permissionDecision === "ask" ||
            nestedPreHook.permissionDecision === "force_ask"
          ) {
            const approved = await progressGate.requestConfirmation({
              toolName: nestedName,
              arguments: nestedArgs,
              source:
                nestedPreHook.permissionDecision === "force_ask"
                  ? "force_ask"
                  : "hook_ask",
            });
            if (!approved) {
              const msg =
                nestedPreHook.permissionDecisionReason?.trim() ||
                nestedPreHook.reason?.trim() ||
                `Permission denied: ${nestedName} was not approved.`;
              recordStats(input, nestedCall, nestedStartedAt, {
                status: "denied",
                reason: "hook_ask_denied",
                returnCode: ToolReturnCode.Cancelled,
                scene: failureSceneFromCall(nestedCall, {
                  errorMessage: msg,
                  resultText: msg,
                  hookMessage: msg,
                }),
              });
              return {
                returnCode: ToolReturnCode.Cancelled,
                content: deniedContent(msg),
              };
            }
          }
        }
        const nestedSchemaCheck = validateToolArguments(
          nestedArgs,
          nestedRegistered.definition.validationParameters ??
            nestedRegistered.definition.parameters,
        );
        if (!nestedSchemaCheck.ok) {
          recordStats(input, nestedCall, nestedStartedAt, {
            status: "invalid",
            reason: "invalid_arguments_schema",
            returnCode: ToolReturnCode.InvalidArguments,
            scene: failureSceneFromCall(nestedCall, {
              errorMessage: nestedSchemaCheck.error,
              resultText: nestedSchemaCheck.error,
            }),
          });
          return {
            returnCode: ToolReturnCode.InvalidArguments,
            content: deniedContent(nestedSchemaCheck.error),
          };
        }
        try {
          gate.authorizeTool?.(nestedName, nestedArgs);
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          return {
            returnCode: ToolReturnCode.PermissionDenied,
            content: deniedContent(msg),
          };
        }
        const nestedDecision = await checkToolPermission({
          toolName: nestedRegistered.definition.name,
          defaultLevel: nestedRegistered.definition.defaultPermissionLevel,
          arguments: nestedArgs,
          gate: progressGate,
          ...(nestedRegistered.definition.assessRisk
            ? { assessRisk: nestedRegistered.definition.assessRisk }
            : {}),
          workspacePath: session.workspacePath,
          ...(nestedPreHook?.permissionDecision === "allow" &&
          nestedPreHook.allowFromNonPluginHook === true
            ? { hookApproved: true }
            : {}),
        });
        if (nestedSignal.aborted || signal?.aborted) {
          return {
            returnCode: ToolReturnCode.Cancelled,
            content: cancelledByUserContent(nestedName),
          };
        }
        if (!nestedDecision.allowed) {
          const rc = permissionDeniedReturnCode(nestedDecision.reason);
          const msg = permissionDeniedMessage(nestedName, nestedDecision);
          recordStats(input, nestedCall, nestedStartedAt, {
            status: "denied",
            reason:
              nestedDecision.reason === "full_permissions_required"
                ? "full_permissions_required"
                : nestedDecision.reason === "risk_blocked"
                  ? "risk_blocked"
                  : "user_denied",
            returnCode: rc,
            scene: failureSceneFromCall(nestedCall, {
              errorMessage: msg,
              resultText: msg,
              permissionLevel: nestedRegistered.definition.defaultPermissionLevel,
            }),
          });
          return {
            returnCode: rc,
            content: deniedContent(msg),
          };
        }
        gate.beforeToolExecute?.(nestedName, nestedArgs);
        if (nestedDecision.rewrite) {
          for (const target of nestedDecision.rewrite.targets) {
            gate.authorizeTool?.("write_file", { path: target, content: "" });
            gate.assertPath?.(target);
          }
        }
        let nestedResult: ToolExecuteResult;
        try {
          if (isShellToolName(nestedName)) turnCheckpoint?.markShellRan();
          nestedResult =
            nestedDecision.rewrite && isShellToolName(nestedName)
              ? await executeTrashRewrite(
                  nestedDecision.rewrite,
                  nestedSignal,
                  undefined,
                  gate.assertPath,
                )
              : await nestedRegistered.execute(nestedArgs, {
                  workspacePath: session.workspacePath,
                  ...(turnCheckpoint ? { turnCheckpoint } : {}),
                  ...(gate.assertPath ? { assertPath: gate.assertPath } : {}),
                  ...(gate.cocoShell ? { cocoShell: gate.cocoShell } : {}),
                  ...(gate.cocoMcpCall ? { cocoMcpCall: gate.cocoMcpCall } : {}),
                  ...(gate.cocoProjectPath ? { cocoProjectPath: gate.cocoProjectPath } : {}),
                  sessionId: session.id,
                  workspaceId: session.workspaceId,
                  fullPermissionsEnabled: progressGate.fullPermissionsEnabled,
                  headlessMode: gate.headless === true,
                  ...(subagentId ? { subagentTurn: true } : {}),
                  toolCallId: nestedCallId,
                  signal: nestedSignal,
                  enableFullPermissions: () => progressGate.enableFullPermissions(),
                  requestUserAsk: (askInput) =>
                    progressGate.requestUserAsk({
                      ...askInput,
                      toolCallId: nestedCallId,
                      assistantMessageId,
                      remainingToolCallIds: [],
                    }),
                  ...(gate.trySavedHandoffPassword
                    ? { trySavedHandoffPassword: gate.trySavedHandoffPassword }
                    : {}),
                  ...(getVisionClient ? { getVisionClient } : {}),
                  ...(getImageGenClient ? { getImageGenClient } : {}),
                  ...(uploadImageGenInput ? { uploadImageGenInput } : {}),
                  ...(uploadReadImage ? { uploadReadImage } : {}),
                  ...(listAgentSessions ? { listAgentSessions } : {}),
                  ...(listSessionHistory ? { listSessionHistory } : {}),
                  ...(listWorkspaces ? { listWorkspaces } : {}),
                  ...(loops ? { loops } : {}),
                  ...(backgroundTasks ? { backgroundTasks } : {}),
                  ...(browser ? { browser } : {}),
                  ...(notify ? { notify } : {}),
                });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          recordStats(input, nestedCall, nestedStartedAt, {
            status: "exception",
            reason: "exception",
            returnCode: ToolReturnCode.GenericFailure,
            scene: failureSceneFromCall(nestedCall, {
              errorMessage: msg,
              resultText: msg,
            }),
          });
          return {
            returnCode: ToolReturnCode.GenericFailure,
            content: deniedContent(msg),
          };
        }
        const nestedSuccess = nestedResult.returnCode === ToolReturnCode.Success;
        if (nestedSuccess) {
          emitToolFileWrite({
            tool: nestedName,
            args: nestedArgs,
            sessionId: session.id,
            workspacePath: session.workspacePath,
          });
        }
        let nestedContent = nestedResult.content;
        if (hooks && !signal?.aborted) {
          const nestedPostHook = await runPostToolHooks({
            hooks,
            session,
            call: nestedCall,
            args: nestedArgs,
            result: nestedResult,
            success: nestedSuccess,
            onEvent,
          });
          nestedContent = appendPostHookFeedback(nestedContent, nestedPostHook);
          if (nestedPreHook?.additionalContext) {
            nestedContent = appendAdditionalContext(
              nestedContent,
              nestedPreHook.additionalContext,
            );
          }
        }
        recordStats(input, nestedCall, nestedStartedAt, {
          status:
            nestedResult.returnCode === ToolReturnCode.Cancelled
              ? "cancelled"
              : nestedSuccess
                ? "success"
                : "tool_error",
          reason:
            nestedResult.returnCode === ToolReturnCode.Cancelled
              ? "abort_tool_call"
              : nestedSuccess
                ? "ok"
                : "handler",
          returnCode: nestedResult.returnCode,
          ...(nestedSuccess
            ? {}
            : {
                scene: failureSceneFromCall(nestedCall, {
                  errorMessage: previewToolContent(nestedContent),
                  resultText: previewToolContent(nestedContent),
                }),
              }),
        });
        return {
          ...nestedResult,
          content: nestedContent,
        };
      };

      if (isShellToolName(underlyingName)) turnCheckpoint?.markShellRan();
      const result =
        decision.rewrite && isShellToolName(underlyingName)
          ? await executeTrashRewrite(decision.rewrite, callAbort.signal, undefined, gate.assertPath)
          : await registered.execute(executeArgs, {
        workspacePath: session.workspacePath,
        ...(turnCheckpoint ? { turnCheckpoint } : {}),
        ...(gate.assertPath ? { assertPath: gate.assertPath } : {}),
        ...(gate.cocoShell ? { cocoShell: gate.cocoShell } : {}),
        ...(gate.cocoMcpCall ? { cocoMcpCall: gate.cocoMcpCall } : {}),
        ...(gate.cocoProjectPath ? { cocoProjectPath: gate.cocoProjectPath } : {}),
        sessionId: session.id,
        workspaceId: session.workspaceId,
        fullPermissionsEnabled: progressGate.fullPermissionsEnabled,
        headlessMode: gate.headless === true,
        ...(subagentId ? { subagentTurn: true } : {}),
        toolCallId: call.id,
        signal: callAbort.signal,
        emitLive: (kind, payload) => {
          emit(onEvent, { type: "tool_live", toolCallId: call.id, kind, payload });
        },
        invokeTool: invokeNestedTool,
        enableFullPermissions: () => progressGate.enableFullPermissions(),
        requestUserAsk: (askInput) => {
          const callIndex = toolCalls.findIndex((item) => item.id === call.id);
          const remainingToolCallIds =
            callIndex >= 0
              ? toolCalls.slice(callIndex + 1).map((item) => item.id)
              : [];
          return progressGate.requestUserAsk({
            ...askInput,
            toolCallId: call.id,
            assistantMessageId,
            remainingToolCallIds,
          });
        },
        ...(gate.trySavedHandoffPassword ? { trySavedHandoffPassword: gate.trySavedHandoffPassword } : {}),
        ...(bridgeScope ? { bridgeScope } : {}),
        ...(resetModelIterations ? { resetModelIterations } : {}),
        ...(getVisionClient ? { getVisionClient } : {}),
        ...(getImageGenClient ? { getImageGenClient } : {}),
        ...(uploadImageGenInput ? { uploadImageGenInput } : {}),
        ...(uploadReadImage ? { uploadReadImage } : {}),
        ...(subagents ? { subagents } : {}),
        ...(listAgentSessions ? { listAgentSessions } : {}),
        ...(listSessionHistory ? { listSessionHistory } : {}),
        ...(listWorkspaces ? { listWorkspaces } : {}),
        ...(fsmGraphLibrary ? { fsmGraphLibrary } : {}),
        ...(loops ? { loops } : {}),
        ...(backgroundTasks ? { backgroundTasks } : {}),
        ...(browser ? { browser } : {}),
        ...(notify ? { notify } : {}),
        planSnapshot: batchExtra.planSnapshot ?? null,
        planDocSnapshot: batchExtra.planDocSnapshot ?? null,
        ...(typeof batchExtra.requirePlanDocForCreatePlan === "boolean"
          ? { requirePlanDocForCreatePlan: batchExtra.requirePlanDocForCreatePlan }
          : {}),
        ...(typeof batchExtra.requirePlanDocApprovalForCreatePlan === "boolean"
          ? { requirePlanDocApprovalForCreatePlan: batchExtra.requirePlanDocApprovalForCreatePlan }
          : {}),
        ...(typeof batchExtra.planExecutionRequested === "boolean"
          ? { planExecutionRequested: batchExtra.planExecutionRequested }
          : {}),
        ...(Array.isArray(batchExtra.boundRouteEvents)
          ? { boundRouteEvents: batchExtra.boundRouteEvents.filter((event): event is string => typeof event === "string") }
          : {}),
        ...(batchExtra.shellStructuredReceipt === true ? { shellStructuredReceipt: true } : {}),
        ...(typeof batchExtra.skillActor === "string"
          ? { skillActor: batchExtra.skillActor as SkillActor }
          : {}),
        ...(batchExtra.skillWritePolicy === "auto_owned_only"
          ? { skillWritePolicy: "auto_owned_only" as const }
          : {}),
      });
      executedResult = result;

      if (
        result.returnCode === ToolReturnCode.Success &&
        result.sessionPatch &&
        input.applySessionPatch
      ) {
        input.applySessionPatch(result.sessionPatch);
        if ("plan" in result.sessionPatch) {
          batchExtra.planSnapshot = session.plan ?? null;
        }
        if ("planDoc" in result.sessionPatch) {
          batchExtra.planDocSnapshot = session.planDoc ?? null;
        }
      }

      if (
        result.returnCode === ToolReturnCode.Success &&
        result.routeEvent &&
        typeof result.routeEvent.event === "string" &&
        result.routeEvent.event.trim()
      ) {
        routeEvents.push({
          event: result.routeEvent.event.trim(),
          ...(result.routeEvent.source
            ? { source: result.routeEvent.source }
            : {}),
        });
      }

      const success = result.returnCode === ToolReturnCode.Success;
      if (success) emitToolFileWrite({ tool: effectiveCall.name, args: executeArgs, sessionId: session.id, workspacePath: session.workspacePath });
      const cancelled = result.returnCode === ToolReturnCode.Cancelled;
      let content = result.content;
      if (cancelled && callAbort.signal.aborted && result.receipt?.kind !== "computer_batch") {
        content = interruptSignal?.aborted
          ? deniedContent("Interrupted by user message — execution stopped; apply the latest user prompt before retrying. Side effects already performed may remain.")
          : cancelledByUserContent(underlyingName);
      }
      let postHook: MergedHookResult | null = null;
      if (hooks && !signal?.aborted) {
        postHook = await runPostToolHooks({
          hooks,
          session,
          call: effectiveCall,
          args: executeArgs,
          result,
          success,
          onEvent,
        });
        content = appendPostHookFeedback(content, postHook);
        if (preHook?.rewrittenInputFields && preHook.rewrittenInputFields.length > 0) {
          content = [
            {
              type: "text",
              text: `[PreToolUse hook rewrote arguments: ${preHook.rewrittenInputFields.join(", ")}]`,
            },
            ...content,
          ];
        }
        if (preHook?.additionalContext) {
          content = appendAdditionalContext(content, preHook.additionalContext);
        }
      }
      timelineResultRaw = safeTimelineJson(content);
      timelineReturnCode = result.returnCode;

      setToolCallStatus(
        call,
        cancelled ? "cancelled" : success ? "done" : "error",
      );
      await appendToolMessage(
        session,
        createId,
        call.id,
        content,
        result.returnCode,
        summaryForToolResult(registered, effectiveCall, content, result.returnCode),
      );
      receipts.push({
        toolCallId: call.id,
        name: underlyingName,
        returnCode: result.returnCode,
        ...(result.receipt ? { receipt: result.receipt } : {}),
      });
      const logFields = {
        sessionId: session.id,
        toolCallId: call.id,
        name: underlyingName,
        ...(resolved.viaBridge ? { viaBridge: true, bridgeName: call.name } : {}),
        returnCode: result.returnCode,
        durationMs: Date.now() - startedAt,
        resultPreview: previewToolContent(content),
      };
      if (cancelled) {
        agentLogWarn("tool.cancelled", {
          sessionId: session.id,
          toolCallId: call.id,
          name: underlyingName,
          reason: "abort_tool_call",
          returnCode: result.returnCode,
          durationMs: Date.now() - startedAt,
        });
        recordStats(input, effectiveCall, startedAt, {
          status: "cancelled",
          reason: "abort_tool_call",
          returnCode: result.returnCode,
          scene: failureSceneFromCall(effectiveCall, {
            resultText: previewToolContent(content),
            errorMessage: "Tool aborted by user",
          }),
        });
      } else if (success) {
        agentLogInfo("tool.result", logFields);
        recordStats(input, effectiveCall, startedAt, {
          status: "success",
          reason: "ok",
          returnCode: result.returnCode,
        });
      } else {
        timelineError = previewToolContent(content);
        agentLogWarn("tool.result", logFields);
        recordStats(input, effectiveCall, startedAt, {
          status: "tool_error",
          reason: "handler",
          returnCode: result.returnCode,
          scene: failureSceneFromCall(effectiveCall, {
            resultText: previewToolContent(content),
            errorMessage: previewToolContent(content),
          }),
        });
      }
      emitToolFinished(onEvent, session, call.id, underlyingName, assistantMessageId);
      if (signal?.aborted) return cancelBatch("abort_after_execute");
      if (postHook?.continue === false) {
        return {
          cancelled: false,
          toolFailureCount: failureCount(),
          routeEvents,
          receipts,
          hookStopReason:
            postHook.stopReason?.trim() ||
            postHook.reason?.trim() ||
            `Stopped by PostToolUse hook on ${underlyingName}`,
        };
      }
    } catch (err) {
      if (err instanceof ToolCheckpointError) throw err;
      if (executedResult) {
        if (!scopedResults().has(call.id)) {
          const result = executedResult;
          setToolCallStatus(call, result.returnCode === ToolReturnCode.Success ? "done"
            : result.returnCode === ToolReturnCode.Cancelled ? "cancelled" : "error");
          await appendToolMessage(session, createId, call.id, result.content, result.returnCode);
          emitToolFinished(onEvent, session, call.id, underlyingName, assistantMessageId);
        }
        timelineReturnCode = executedResult.returnCode;
        if (!signal?.aborted) {
          const detail = err instanceof Error ? err.message : String(err);
          const message = `Tool returned a result, but post-processing failed: ${detail}. The original result was preserved; the tool was not retried.`;
          timelineError = message;
          agentLogError("tool.result_processing_failed", {
            sessionId: session.id, assistantMessageId, toolCallId: call.id,
            name: underlyingName, message,
          });
          emit(onEvent, { type: "error", message });
          return { cancelled: false, toolFailureCount: failureCount(), routeEvents,
            processingError: message };
        }
      }
      if (signal?.aborted) {
        agentLogWarn("tool.cancelled", {
          sessionId: session.id,
          toolCallId: call.id,
          name: underlyingName,
          reason: "abort_on_exception",
        });
        recordStats(input, effectiveCall, startedAt, {
          status: "cancelled",
          reason: "abort_on_exception",
          scene: failureSceneFromCall(effectiveCall, {
            errorMessage: "Aborted on exception path",
          }),
        });
        return cancelBatch("abort_on_exception");
      }
      if (callAbort.signal.aborted) {
        const content = deniedContent(
          interruptSignal?.aborted
            ? "Interrupted by user message — execution stopped; side effects already performed may remain."
            : "Tool call stopped by user",
        );
        timelineReturnCode = ToolReturnCode.Cancelled;
        timelineResultRaw = safeTimelineJson(content);
        setToolCallStatus(call, "cancelled");
        await appendToolMessage(session, createId, call.id, content, ToolReturnCode.Cancelled,
          summaryForToolResult(registered, effectiveCall, content, ToolReturnCode.Cancelled));
        emitToolFinished(onEvent, session, call.id, underlyingName, assistantMessageId);
        continue;
      }
      const message = err instanceof Error ? err.message : String(err);
      timelineError = message;
      timelineReturnCode = ToolReturnCode.GenericFailure;
      let content = deniedContent(message);
      if (hooks) {
        const postHook = await runPostToolHooks({
          hooks,
          session,
          call: effectiveCall,
          args: executeArgs,
          result: {
            content,
            returnCode: ToolReturnCode.GenericFailure,
          },
          success: false,
          errorMessage: message,
          onEvent,
        });
        content = appendPostHookFeedback(content, postHook);
        if (preHook?.rewrittenInputFields && preHook.rewrittenInputFields.length > 0) {
          content = [
            {
              type: "text",
              text: `[PreToolUse hook rewrote arguments: ${preHook.rewrittenInputFields.join(", ")}]`,
            },
            ...content,
          ];
        }
        if (preHook?.additionalContext) {
          content = appendAdditionalContext(content, preHook.additionalContext);
        }
      }
      timelineResultRaw = safeTimelineJson(content);
      setToolCallStatus(call, "error");
      await appendToolMessage(
        session,
        createId,
        call.id,
        content,
        ToolReturnCode.GenericFailure,
        summaryForToolResult(
          registered,
          effectiveCall,
          content,
          ToolReturnCode.GenericFailure,
        ),
      );
      agentLogError("tool.error", {
        sessionId: session.id,
        toolCallId: call.id,
        name: underlyingName,
        reason: "exception",
        message,
        returnCode: ToolReturnCode.GenericFailure,
        durationMs: Date.now() - startedAt,
        ...(err instanceof Error && err.stack
          ? { stack: truncateForLog(err.stack, 4_000) }
          : {}),
      });
      recordStats(input, effectiveCall, startedAt, {
        status: "exception",
        reason: "exception",
        returnCode: ToolReturnCode.GenericFailure,
        scene: failureSceneFromCall(effectiveCall, {
          errorMessage: message,
          resultText: message,
        }),
      });
      emitToolFinished(onEvent, session, call.id, underlyingName, assistantMessageId);
    } finally {
      unregisterToolCallAbort(call.id);
      signal?.removeEventListener("abort", onTurnAbort);
      interruptSignal?.removeEventListener("abort", onInterruptAbort);
      timelineTool?.finish({
        status:
          call.status === "done"
            ? "success"
            : call.status === "running"
              ? "error"
              : call.status,
        ...(timelineReturnCode !== undefined
          ? { returnCode: timelineReturnCode }
          : {}),
        ...(timelineError !== undefined ? { error: timelineError } : {}),
        ...(timelineResultRaw !== undefined
          ? { resultRaw: timelineResultRaw }
          : {}),
      });
    }
    } catch (error) {
      if (!(error instanceof ToolCheckpointError)) throw error;
      if (error.stage === "before_execution") {
        setToolCallStatus(call, "error");
        const content = deniedContent(error.message);
        appendToolMessageToSession(session, createId, call.id, content,
          ToolReturnCode.GenericFailure,
          summaryForToolResult(getTool(call.name), call, content, ToolReturnCode.GenericFailure),
          assistantMessageId);
      }
      agentLogError("tool.checkpoint_failed", {
        sessionId: session.id, assistantMessageId, toolCallId: call.id,
        stage: error.stage, message: error.message,
      });
      emit(onEvent, { type: "error", message: error.message });
      emitToolFinished(onEvent, session, call.id, call.name, assistantMessageId);
      return { cancelled: false, toolFailureCount: failureCount(), routeEvents,
        persistenceError: error.message };
    }
  }

  if (signal?.aborted) return cancelBatch("abort_after_batch");
  if (interruptSignal?.aborted) return interruptBatch();

  return {
    cancelled: false,
    toolFailureCount: failureCount(),
    routeEvents,
    receipts,
  };
}

export async function executeStandaloneToolCall(
  input: Omit<RunToolsInput, "assistantMessageId" | "toolCalls"> & {
    toolName: string;
    arguments: JsonObject;
  },
): Promise<ToolExecuteResult> {
  const startedAt = Date.now();
  const {
    session,
    gate,
    createId,
    signal,
    onEvent,
    hooks,
    toolName,
    subagentId,
    bridgeScope,
    turnCheckpoint,
  } = input;

  if (signal?.aborted) {
    return {
      returnCode: ToolReturnCode.Cancelled,
      content: cancelledByUserContent(toolName),
    };
  }
  const registered =
    input.additionalTools?.find((t) => t.definition.name === toolName) ??
    getTool(toolName);
  if (!registered) {
    return {
      returnCode: ToolReturnCode.NotFound,
      content: deniedContent(`Unknown tool "${toolName}".`),
    };
  }
  let args: JsonObject = input.arguments ?? {};
  const callId = `wf:${createId()}`;
  let call: ToolCallPart = {
    type: "tool_call",
    id: callId,
    name: toolName,
    status: "running",
    arguments: args,
    argumentsRaw: JSON.stringify(args),
  };
  if (
    Array.isArray(input.allowedTools) &&
    input.allowedTools.length > 0 &&
    !isToolNamePermitted(toolName, { allowTools: input.allowedTools })
  ) {
    return {
      returnCode: ToolReturnCode.PermissionDenied,
      content: deniedContent(`Tool "${toolName}" is not on the current allowlist and cannot run.`),
    };
  }
  if (bridgeScope && !isBridgeInScope(toolName, bridgeScope)) {
    return {
      returnCode: ToolReturnCode.PermissionDenied,
      content: deniedContent(`Tool "${toolName}" is outside this session's tool scope.`),
    };
  }

  const progressGate: PermissionGateState = {
    get fullPermissionsEnabled() {
      return gate.fullPermissionsEnabled;
    },
    get reviewHighRisk() {
      return gate.reviewHighRisk === true;
    },
    enableFullPermissions: () => {
      gate.enableFullPermissions();
      emit(onEvent, { type: "full_permissions", enabled: true });
    },
    requestConfirmation: async (req) => {
      if (hooks && req.source !== "hook_ask" && req.source !== "force_ask") {
        const permHook = await runPermissionRequestHook({
          hooks,
          session,
          toolName: req.toolName,
          args: req.arguments,
          onEvent,
        });
        if (permHook.permissionRequestDecision?.behavior === "allow") {
          if (permHook.permissionRequestDecision.updatedInput) {
            Object.assign(
              req.arguments,
              permHook.permissionRequestDecision.updatedInput,
            );
          }
          return true;
        }
        if (
          permHook.permissionRequestDecision?.behavior === "deny" ||
          permHook.decision === "block" ||
          permHook.continue === false
        ) {
          return false;
        }
      }
      emitProgress(session, onEvent, toolApprovalProgressText(req.toolName), req.toolName);
      return gate.requestConfirmation(req);
    },
    requestUserAsk: async (req) => {
      emitProgress(session, onEvent, toolAskProgressText(req.question), "ask_user");
      return gate.requestUserAsk(req);
    },
    ...(gate.assertPath ? { assertPath: gate.assertPath } : {}),
    ...(gate.cocoShell ? { cocoShell: gate.cocoShell } : {}),
    ...(gate.cocoMcpCall ? { cocoMcpCall: gate.cocoMcpCall } : {}),
    ...(gate.cocoProjectPath ? { cocoProjectPath: gate.cocoProjectPath } : {}),
    ...(gate.beforeToolExecute ? { beforeToolExecute: gate.beforeToolExecute } : {}),
    ...(gate.authorizeTool ? { authorizeTool: gate.authorizeTool } : {}),
    ...(gate.headless ? { headless: true } : {}),
    ...(gate.trySavedHandoffPassword ? { trySavedHandoffPassword: gate.trySavedHandoffPassword } : {}),
  };

  const statsInput: RunToolsInput = {
    ...input,
    assistantMessageId: callId,
    toolCalls: [call],
  };

  let preHook: MergedHookResult | null = null;
  if (hooks) {
    preHook = await runPreToolHooks({ hooks, session, call, args, onEvent });
    if (preHook.updatedInput) {
      args = preHook.updatedInput;
      call = { ...call, arguments: args, argumentsRaw: JSON.stringify(args) };
    }
    if (signal?.aborted) {
      return { returnCode: ToolReturnCode.Cancelled, content: cancelledByUserContent(toolName) };
    }
    if (
      preHook.continue === false ||
      preHook.permissionDecision === "deny" ||
      preHook.decision === "block"
    ) {
      const msg = hookDenyMessage(toolName, preHook);
      recordStats(statsInput, call, startedAt, {
        status: "denied",
        reason: "hook_denied",
        returnCode: ToolReturnCode.Cancelled,
        scene: failureSceneFromCall(call, { errorMessage: msg, resultText: msg, hookMessage: msg }),
      });
      return { returnCode: ToolReturnCode.Cancelled, content: deniedContent(msg) };
    }
    if (
      preHook.permissionDecision === "ask" ||
      preHook.permissionDecision === "force_ask"
    ) {
      const approved = await progressGate.requestConfirmation({
        toolName,
        arguments: args,
        source:
          preHook.permissionDecision === "force_ask" ? "force_ask" : "hook_ask",
      });
      if (!approved) {
        const msg =
          preHook.permissionDecisionReason?.trim() ||
          preHook.reason?.trim() ||
          `Permission denied: ${toolName} was not approved.`;
        recordStats(statsInput, call, startedAt, {
          status: "denied",
          reason: "hook_ask_denied",
          returnCode: ToolReturnCode.Cancelled,
          scene: failureSceneFromCall(call, { errorMessage: msg, resultText: msg, hookMessage: msg }),
        });
        return { returnCode: ToolReturnCode.Cancelled, content: deniedContent(msg) };
      }
    }
  }

  const schemaCheck = validateToolArguments(
    args,
    registered.definition.validationParameters ?? registered.definition.parameters,
  );
  if (!schemaCheck.ok) {
    return { returnCode: ToolReturnCode.InvalidArguments, content: deniedContent(schemaCheck.error) };
  }
  try {
    gate.authorizeTool?.(toolName, args);
  } catch (error) {
    return {
      returnCode: ToolReturnCode.PermissionDenied,
      content: deniedContent(error instanceof Error ? error.message : String(error)),
    };
  }
  const decision = await checkToolPermission({
    toolName: registered.definition.name,
    defaultLevel: registered.definition.defaultPermissionLevel,
    arguments: args,
    gate: progressGate,
    ...(registered.definition.assessRisk ? { assessRisk: registered.definition.assessRisk } : {}),
    workspacePath: session.workspacePath,
    ...(preHook?.permissionDecision === "allow" &&
    preHook.allowFromNonPluginHook === true
      ? { hookApproved: true }
      : {}),
  });
  if (signal?.aborted) {
    return { returnCode: ToolReturnCode.Cancelled, content: cancelledByUserContent(toolName) };
  }
  if (!decision.allowed) {
    const rc = permissionDeniedReturnCode(decision.reason);
    const msg = permissionDeniedMessage(toolName, decision);
    recordStats(statsInput, call, startedAt, {
      status: "denied",
      reason:
        decision.reason === "full_permissions_required"
          ? "full_permissions_required"
          : decision.reason === "risk_blocked"
            ? "risk_blocked"
            : "user_denied",
      returnCode: rc,
      scene: failureSceneFromCall(call, { errorMessage: msg, resultText: msg }),
    });
    return { returnCode: rc, content: deniedContent(msg) };
  }
  gate.beforeToolExecute?.(toolName, args);
  if (decision.rewrite) {
    for (const target of decision.rewrite.targets) {
      gate.authorizeTool?.("write_file", { path: target, content: "" });
      gate.assertPath?.(target);
    }
  }
  let result: ToolExecuteResult;
  try {
    if (isShellToolName(toolName)) turnCheckpoint?.markShellRan();
    result =
      decision.rewrite && isShellToolName(toolName)
        ? await executeTrashRewrite(decision.rewrite, signal, undefined, gate.assertPath)
        : await registered.execute(args, {
            workspacePath: session.workspacePath,
            ...(turnCheckpoint ? { turnCheckpoint } : {}),
            ...(gate.assertPath ? { assertPath: gate.assertPath } : {}),
            ...(gate.cocoShell ? { cocoShell: gate.cocoShell } : {}),
            ...(gate.cocoMcpCall ? { cocoMcpCall: gate.cocoMcpCall } : {}),
            ...(gate.cocoProjectPath ? { cocoProjectPath: gate.cocoProjectPath } : {}),
            sessionId: session.id,
            workspaceId: session.workspaceId,
            fullPermissionsEnabled: progressGate.fullPermissionsEnabled,
            headlessMode: gate.headless === true,
            ...(subagentId ? { subagentTurn: true } : {}),
            toolCallId: callId,
            ...(signal ? { signal } : {}),
            enableFullPermissions: () => progressGate.enableFullPermissions(),
            requestUserAsk: (askInput) =>
              progressGate.requestUserAsk({
                ...askInput,
                toolCallId: callId,
                remainingToolCallIds: [],
              }),
            ...(gate.trySavedHandoffPassword ? { trySavedHandoffPassword: gate.trySavedHandoffPassword } : {}),
            ...(input.getVisionClient ? { getVisionClient: input.getVisionClient } : {}),
            ...(input.getImageGenClient ? { getImageGenClient: input.getImageGenClient } : {}),
            ...(input.listAgentSessions ? { listAgentSessions: input.listAgentSessions } : {}),
            ...(input.listSessionHistory ? { listSessionHistory: input.listSessionHistory } : {}),
            ...(input.listWorkspaces ? { listWorkspaces: input.listWorkspaces } : {}),
            ...(input.loops ? { loops: input.loops } : {}),
            ...(input.backgroundTasks ? { backgroundTasks: input.backgroundTasks } : {}),
            ...(input.browser ? { browser: input.browser } : {}),
            ...(input.notify ? { notify: input.notify } : {}),
          });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    recordStats(statsInput, call, startedAt, {
      status: "exception",
      reason: "exception",
      returnCode: ToolReturnCode.GenericFailure,
      scene: failureSceneFromCall(call, { errorMessage: msg, resultText: msg }),
    });
    return { returnCode: ToolReturnCode.GenericFailure, content: deniedContent(msg) };
  }
  const success = result.returnCode === ToolReturnCode.Success;
  if (success) {
    emitToolFileWrite({ tool: toolName, args, sessionId: session.id, workspacePath: session.workspacePath });
  }
  let content = result.content;
  if (hooks && !signal?.aborted) {
    const postHook = await runPostToolHooks({ hooks, session, call, args, result, success, onEvent });
    content = appendPostHookFeedback(content, postHook);
    if (preHook?.additionalContext) content = appendAdditionalContext(content, preHook.additionalContext);
  }
  recordStats(statsInput, call, startedAt, {
    status: result.returnCode === ToolReturnCode.Cancelled ? "cancelled" : success ? "success" : "tool_error",
    reason: result.returnCode === ToolReturnCode.Cancelled ? "abort_tool_call" : success ? "ok" : "handler",
    returnCode: result.returnCode,
    ...(success ? {} : { scene: failureSceneFromCall(call, { errorMessage: previewToolContent(content), resultText: previewToolContent(content) }) }),
  });
  return { ...result, content };
}
