import type {
  OpenAiChatMessage,
  OpenAiToolDefinition,
  StreamChatOptions,
} from "../../llm/types.js";
import type { StreamEvent } from "../../llm/streamEvents.js";
import { reasoningScopeForClient } from "../../llm/contextScope.js";
import { dispatchLlmApi } from "../../llm/apiDispatch.js";
import {
  ResponseResourceError,
  applyResponsesOutput,
  canApproveHostedMcp,
  canReplayResponsesInput,
  classifyResponsesRequestSafety,
  denyApprovals,
  denyUnansweredApprovals,
  hasUnsupportedResponsesCall,
  responsesInputForClient,
  retrieveResponse,
  sealHostedToolProgress,
  sealResponsesContext,
  upsertHostedTool,
} from "../../llm/responsesRuntime.js";
import { adoptPlanDocFromDisk } from "../../session/planDocAdopt.js";
import { existsSync, unlinkSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { buildKnowledgeCatalogNote } from "../../knowledge/catalogNote.js";
import { recordUserPrompt } from "../../llm/llmTimeline/recorder.js";
import {
  agentLogError,
  agentLogInfo,
  agentLogWarn,
  truncateForLog,
} from "../../logging/agentLog.js";
import type {
  AssistantMessage,
  Message,
  MessagePart,
  ModelResponsePart,
  HostedToolPart,
  JsonObject,
  SessionStatus,
  TextPart,
  ToolCallPart,
  UserMessage,
} from "../../session/types.js";
import {
  DEFAULT_COMPACT_TRIGGER_RATIO,
  DEFAULT_CONTEXT_LIMIT_TOKENS,
  DEFAULT_HARD_TRUNCATE_RATIO,
  DEFAULT_MAX_MODEL_ITERATIONS,
  DEFAULT_MAX_TURN_TOKENS,
  DEFAULT_ITERATION_PROTECT_RAW_ITERATION_COUNT,
  DEFAULT_ITERATION_PROTECT_TOKEN_RATIO,
} from "../../settings/types.js";
import { createOfferToolPredicate } from "../../tools/offerSet.js";
import { toolPreparingProgressText } from "../../tools/displayMeta.js";
import { loadUserMemory } from "../../memory/store.js";
import { loadProjectMemory } from "../../projectMemory/store.js";
import { getCompactionStrategy } from "../contextCompaction/registry.js";
import {
  findLatestModelWindowFloor,
  measureDesktopAxWireInflation,
  messagesAfterModelWindowFloor,
} from "../contextCompaction/messagesToOpenAi.js";
import { hardTruncateModelWindow } from "../contextCompaction/hardTruncateContext.js";
import {
  activePlanPinForHardTruncate,
  type PlanPin,
} from "../contextCompaction/planPin.js";
import { tagSystemPrefixMessage } from "../contextMessageCategory.js";
import { isContextCapacityError } from "../../coco/contextErrors.js";
import type { ToolBridgeScope } from "../../tools/toolBridge.js";
import { recentConversationTurns } from "../contextCompaction/conversationTurns.js";
import {
  estimateTokensForRequest,
  estimateTokensForUserParts,
  estimateTokensFromText,
  resolveDecisionTokens,
} from "../estimateTokens.js";
import { executeStandaloneToolCall, runTools } from "../runTools.js";
import { resolveSkillRef } from "../../skills/toolHelpers.js";
import { runSkillRoutine as runSkillRoutineRuntime } from "../../skillRoutines/runner.js";
import {
  FILE_WRITE_TOOL_NAMES,
  extractPartialPath,
  fileLockToken,
  rekeyStreamingReservation,
  releaseStreamingReservation,
  reserveStreamingWrite,
  sweepTurnFileLocks,
} from "../../tools/fileLock.js";
import {
  sealOrphanToolCallsInSession,
  sealToolCallsWithCancelledResults,
} from "../sealOrphanToolCalls.js";
import {
  findAssistantMessage,
  toolCallsByIds,
} from "../../session/pendingUserAsk.js";
import {
  bridgeScopeForSubagent,
  createSubagentManager,
  injectSubagentBatchResults,
  type SubagentManager,
} from "../subagents/index.js";
import {
  createBackgroundTaskEventParts,
  createBackgroundTaskNoticeParts,
  createBackgroundTaskWirePart,
} from "../backgroundTaskEvents.js";
import {
  createPluginCallbackEventParts,
  createPluginCallbackNoticeParts,
  createPluginCallbackWirePart,
} from "../pluginCallbackEvents.js";
import { describeWithKnowledgeGuide, knowledgeGuideFor } from "../../knowledge/toolGuides.js";
import { resolveEffectiveToolDefinition } from "../../tools/effectiveDoc.js";
import { toolsToOpenAi } from "../toolsToOpenAi.js";
import {
  isRetryContinuation,
  isSteerContinuation,
  markPartsAsRetryContinuation,
  markPartsAsSteerContinuation,
  markPartsAsWorkflowStep,
} from "../turnContinuations.js";
import { isWireOverlayTranscriptMessage } from "../../session/wireOverlay.js";
import {
  acknowledgeTurnRevertNotices,
  createConfiguredTurnCheckpointRecorder,
  getTurnCheckpointConfig,
  listPendingTurnRevertNotices,
} from "../../turnCheckpoints/index.js";
import type { RunAgentTurnInput, RunAgentTurnResult } from "../types.js";
import type { SessionPatch } from "../contracts/index.js";
import {
  getSessionPhase,
  SESSION_PHASE_BLACKBOARD_KEY,
  setSessionPhaseInMemory,
} from "../../session/sessionPhase.js";
import { planStepStatusesKey } from "../../session/plan.js";
import { buildSystemPrefix } from "./buildSystemPrefix.js";
import {
  assembleModelFacingMessages,
  buildOverlaySections,
  joinOverlayParts,
  phaseOverlayMessages,
} from "./phaseOverlayWire.js";
import {
  applyUsageToSession,
  setEstimatedContextDisplay,
} from "./contextDisplay.js";
import { emit } from "./emit.js";
import { decideEmptyAssistant } from "./emptyAssistant.js";
import { finishTurn } from "./finishTurn.js";
import { buildUserParts, combineToolPredicates } from "./helpers.js";
import { handleTurnLimit, type TurnLimitKind } from "./turnBudget.js";
import { touch } from "./touch.js";
import {
  createToolOutcomeTally,
  tallySkillToolReceipts,
} from "./toolOutcomeTally.js";
import { applyNewTaskBoundary, judgeTopicBoundary } from "../topicBoundary.js";
import {
  finalizeTurnSkillUsage,
  getSkillUsageStats,
  recordSkillRead,
  recordSkillRoutineRun,
  type TurnOutcomeCounters,
} from "../../skills/usage.js";
import type { SkillActor } from "../../skills/types.js";
import { skillManager } from "../../skills/manager.js";
import { SKILL_WRITE_RECEIPT_KIND } from "../../tools/types.js";
import { rankBySimilarity, skillSimilarityText } from "../../skills/similarity.js";
import {
  buildSkillReflectDigest,
  currentTurnMessages,
  skillReflectQuery,
} from "../../skills/reflectDigest.js";
import { resolvePermissionLevel } from "../../tools/config.js";
import { getComputerUseToolsIncluded } from "../../tools/offerConfig.js";
import type { ToolExecuteContext } from "../../tools/types.js";
import { recordContextInflationEvent } from "../../tools/computerUse/axTelemetry.js";
import { computerUseJevClient } from "../../tools/computerUse/jevAccess.js";
import { ComputerUseService } from "../../tools/computerUse/service.js";
import { collectAndMaybeCompileShortcut } from "../../tools/computerUse/shortcutCompiler.js";
import { matchComputerShortcut } from "../../tools/computerUse/shortcutMatcher.js";
import { runComputerShortcut } from "../../tools/computerUse/shortcutRunner.js";
import {
  isComputerShortcutsEnabled,
  listStoredComputerShortcuts,
} from "../../tools/computerUse/shortcutStore.js";
import { awaitPointerTakeover } from "../../tools/computerUse/takeover.js";
import {
  computerUsePlatform,
  getComputerUseBackend,
} from "../../tools/computerUse/worker.js";
import type {
  AwaitSubagentResult,
  ComputerShortcutFastPathResult,
  CreateTurnHostConfig,
  ModelRoundResult,
  PrepareModelWindowInput,
  PrepareModelWindowResult,
  PrepareToolsInput,
  PrepareToolsResult,
  ToolsPhaseResult,
  TurnHost,
  TurnHostCounters,
  TurnRunResult,
  TurnStartOptions,
} from "./types.js";

export const RESPONSES_RECOVERY_GIVE_UP_MS = 15 * 60_000;
const COMPACT_MERGE_FAIL_COOLDOWN_ITERATIONS = 2;
const GATEWAY_OVERFLOW_FALLBACK_SHRINK_RATIO = 0.65;
const INTERRUPTED_RESPONSE_NOTE =
  "[This response was interrupted before it finished. Any hosted tool actions it started " +
  "(MCP, code interpreter, image generation) have an unknown outcome and were not retried automatically.]";

export function parseGatewayContextLimitFromError(message: string): number | null {
  const patterns = [
    /maximum context (?:length|window)\s*(?:is|of|:|=)?\s*(\d[\d,]*)/i,
    /exceeds? (?:the )?(?:maximum|max)(?: number of)?(?: input)? tokens(?: allowed)?\s*\(?(\d[\d,]*)\)?/i,
    /tokens\s*>\s*(\d[\d,]*)\s*maximum/i,
    /context(?:_| )?(?:window|length|limit)\s*(?:is|of|:|=)?\s*(\d[\d,]*)\s*tokens?/i,
    /limit\s*(?:is|of|:|=)\s*(\d[\d,]*)\s*tokens?/i,
  ];
  for (const re of patterns) {
    const m = re.exec(message);
    if (m?.[1]) {
      const value = Number(m[1].replace(/,/g, ""));
      if (Number.isFinite(value) && value >= 1_024) {
        return Math.floor(value);
      }
    }
  }
  return null;
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => { reject(signal.reason ?? new Error("Request cancelled")); };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => { signal.removeEventListener("abort", onAbort); resolve(value); },
      (error: unknown) => { signal.removeEventListener("abort", onAbort); reject(error); },
    );
  });
}

function ensureTextPart(parts: MessagePart[]): TextPart {
  const existing = parts.find((p): p is TextPart => p.type === "text");
  if (existing) return existing;
  const part: TextPart = { type: "text", text: "" };
  parts.push(part);
  return part;
}

export type CreateTurnHostInput = CreateTurnHostConfig & {
  runChildTurn: (input: RunAgentTurnInput) => Promise<RunAgentTurnResult>;
};

export function createTurnHost(opts: CreateTurnHostInput): TurnHost {
  const { runChildTurn, ...input } = opts;
  const {
    session,
    client,
    gate,
    createId,
    signal,
    interruptPort,
    onEvent,
    desktopNotify,
    requestComposerRunMode,
    runShell,
    blackboardGet,
    blackboardSet,
    hooks,
  } = input;

  let unlimitedTurnBudgets = input.unlimitedTurnBudgets === true;
  let maxModelIterations = unlimitedTurnBudgets
    ? Number.POSITIVE_INFINITY
    : (input.maxModelIterations ?? DEFAULT_MAX_MODEL_ITERATIONS);
  let maxTurnTokens = unlimitedTurnBudgets
    ? Number.POSITIVE_INFINITY
    : (input.maxTurnTokens ?? DEFAULT_MAX_TURN_TOKENS);
  const isSubagentTurn = input.isSubagentTurn === true;
  const knowledgeCatalog =
    input.knowledgeCatalogPrompt ?? (isSubagentTurn ? buildKnowledgeCatalogNote() ?? undefined : undefined);
  const contextLimitTokens =
    input.contextLimitTokens ?? DEFAULT_CONTEXT_LIMIT_TOKENS;
  const compactTriggerRatio =
    input.compactTriggerRatio ?? DEFAULT_COMPACT_TRIGGER_RATIO;
  const iterationProtectRawIterationCount =
    input.iterationProtectRawIterationCount ??
    DEFAULT_ITERATION_PROTECT_RAW_ITERATION_COUNT;
  const iterationProtectTokenRatio =
    input.iterationProtectTokenRatio ?? DEFAULT_ITERATION_PROTECT_TOKEN_RATIO;
  const strategy = getCompactionStrategy();
  const buildConfig = {
    contextLimitTokens,
    iterationProtectRawIterationCount,
    iterationProtectTokenRatio,
    ...(input.imageUrls === true ? { imageUrls: true } : {}),
    ...(input.toolRoleImages === true ? { toolRoleImages: true } : {}),
  };
  const turnStartedAt = Date.now();
  const ownsTurnCheckpoint = !isSubagentTurn && !input.turnCheckpointRecorder;
  const turnCheckpointRecorder =
    input.turnCheckpointRecorder ??
    (!isSubagentTurn ? createConfiguredTurnCheckpointRecorder(session.id) : undefined);

  const resolveCurrentTurnAnchorId = (fallbackId?: string): string | null => {
    const turnStartIds = input.conversationTurnStartIds?.();
    let currentAnchor: string | null = null;
    for (const msg of session.messages) {
      if (isWireOverlayTranscriptMessage(msg)) continue;
      if (turnStartIds?.size && turnStartIds.has(msg.id) && msg.role !== "user") {
        currentAnchor = msg.id;
        continue;
      }
      if (msg.role === "system") {
        if (msg.parts.some((part) => part.type === "context_new_task")) {
          currentAnchor = msg.id;
        }
        continue;
      }
      const continuesTurn =
        msg.role === "user" &&
        (isSteerContinuation(msg) || isRetryContinuation(msg));
      if (msg.role === "user" && !continuesTurn) {
        currentAnchor = msg.id;
        continue;
      }
      if (currentAnchor === null) currentAnchor = msg.id;
    }
    return currentAnchor ?? fallbackId ?? null;
  };

  let subagentManager: SubagentManager | undefined;
  if (!isSubagentTurn) {
    subagentManager = createSubagentManager({
      ...(turnCheckpointRecorder ? { turnCheckpointRecorder } : {}),
      parentSession: session,
      ...(signal ? { parentSignal: signal } : {}),
      client,
      gate,
      createId,
      maxModelIterations,
      maxTurnTokens,
      ...(unlimitedTurnBudgets ? { unlimitedTurnBudgets: true } : {}),
      contextLimitTokens,
      compactTriggerRatio,
      iterationProtectRawIterationCount,
      iterationProtectTokenRatio,
      ...(input.environmentContext
        ? { environmentContext: input.environmentContext }
        : {}),
      ...(input.getVisionClient
        ? { getVisionClient: input.getVisionClient }
        : {}),
      ...(input.getImageGenClient
        ? { getImageGenClient: input.getImageGenClient }
        : {}),
      ...(input.uploadImageGenInput
        ? { uploadImageGenInput: input.uploadImageGenInput }
        : {}),
      ...(input.uploadReadImage
        ? { uploadReadImage: input.uploadReadImage }
        : {}),
      ...(hooks ? { hooks } : {}),
      ...(input.streamChat ? { streamChat: input.streamChat } : {}),
      ...(input.summarize ? { summarize: input.summarize } : {}),
      ...(onEvent ? { onParentEvent: onEvent } : {}),
      ...(input.sessionDb ? { db: input.sessionDb } : {}),
      ...(input.llmBundle ? { llmBundle: input.llmBundle } : {}),
      ...(input.listAgentSessions
        ? { listAgentSessions: input.listAgentSessions }
        : {}),
      ...(input.listSessionHistory
        ? { listSessionHistory: input.listSessionHistory }
        : {}),
      ...(input.listWorkspaces
        ? { listWorkspaces: input.listWorkspaces }
        : {}),
      ...(input.fsmGraphLibrary
        ? { fsmGraphLibrary: input.fsmGraphLibrary }
        : {}),
      ...(input.loops ? { loops: input.loops } : {}),
      ...(input.notify ? { notify: input.notify } : {}),
      runTurn: (childInput) => runChildTurn(childInput),
    });
  }

  let modelIterations = 0;
  const recoveredReasoningScopes = new Set<string>();
  let compactCooldownIterations = 0;
  let activeDemotedToolNames = new Set<string>();
  let lastPreparedWindow: {
    systemPrefix: OpenAiChatMessage[];
    conversation: OpenAiChatMessage[];
    overlayMsgs: OpenAiChatMessage[];
    planPin: PlanPin | null;
    hostedTools: JsonObject[];
    skipHardTruncate: boolean;
  } | null = null;
  let turnModelIterations = 0;
  let turnBillableTokens = 0;
  let toolFailureCount = 0;
  const toolOutcomes = createToolOutcomeTally();
  const routineUsageIds: string[] = [];
  let steersApplied = 0;
  let cachedSkillReflectDigest: string | null = null;
  const outcomeCounters = (): TurnOutcomeCounters => ({
    errors: toolOutcomes.errors,
    recoveries: toolOutcomes.recoveries,
    corrections: steersApplied + toolOutcomes.denials,
  });
  const usageSessionId = input.parentSessionId ?? session.id;
  const defaultSkillActor: SkillActor =
    session.source === "coco" || session.source === "coco_chat" || session.source === "coco_internal"
      ? "coco"
      : "agent";
  let turnHookContext = input.initialHookContext?.trim() ?? "";
  let stopHookContinuations = 0;
  let pendingUserPromptTokens = 0;
  let pendingStreamTokens = 0;
  let streamTextBuf = "";
  let streamToolBuf = "";
  let streamReasoningBuf = "";
  let lastDisplayEmitAt = 0;
  let displayFlushTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const configuredToolPredicate = input.toolPredicate;
  const baseToolPredicate: (name: string) => boolean = (name) => {
    return configuredToolPredicate ? configuredToolPredicate(name) : true;
  };
  let startLogged = false;
  let repositorySnapshotAttached = false;
  let workflowStepsInjected = 0;

  const clearDisplayFlushTimer = (): void => {
    if (displayFlushTimer === undefined) return;
    clearTimeout(displayFlushTimer);
    displayFlushTimer = undefined;
  };

  const refreshContextDisplay = (force = false): void => {
    pendingStreamTokens =
      Math.ceil(streamTextBuf.length / 4) +
      Math.ceil(streamToolBuf.length / 4) +
      Math.ceil(streamReasoningBuf.length / 4);
    const display = Math.max(
      0,
      Math.round(
        session.contextUsage.usedTokens +
          pendingUserPromptTokens +
          pendingStreamTokens,
      ),
    );
    const now = Date.now();
    if (!force && now - lastDisplayEmitAt < 100) {
      if (session.contextUsage.displayUsedTokens !== display) {
        session.contextUsage = {
          ...session.contextUsage,
          displayUsedTokens: display,
        };
      }
      if (displayFlushTimer === undefined && !disposed) {
        displayFlushTimer = setTimeout(() => {
          displayFlushTimer = undefined;
          if (disposed) return;
          refreshContextDisplay(true);
        }, 100);

      }
      return;
    }
    if (displayFlushTimer !== undefined) {
      clearDisplayFlushTimer();
    }
    lastDisplayEmitAt = now;
  };

  const resetTurnBudgets = (reason: string): void => {
    if (unlimitedTurnBudgets) return;
    const previousModelIterations = modelIterations;
    const previousTurnBillableTokens = turnBillableTokens;
    modelIterations = 0;
    turnBillableTokens = 0;
    agentLogInfo("turn.budget_reset", {
      sessionId: session.id,
      reason,
      previousModelIterations,
      previousTurnBillableTokens,
    });
  };

  const finish = async (
    status: SessionStatus,
    progressText: string,
    doneReason: "completed" | "cancelled" | "paused" | "error",
    iterations = modelIterations,
  ): Promise<TurnRunResult> => {
    clearDisplayFlushTimer();
    if (ownsTurnCheckpoint && turnCheckpointRecorder) {
      const anchor = resolveCurrentTurnAnchorId();
      if (anchor) turnCheckpointRecorder.setAnchorMessageId(anchor);
      try {
        await turnCheckpointRecorder.finalize();
      } catch (err) {
        agentLogWarn("turn_checkpoint.finalize_failed", {
          sessionId: session.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    const finalizedReadIds = isSubagentTurn
      ? []
      : finalizeTurnSkillUsage({
          sessionId: usageSessionId,
          turnStartedAt,
          outcome: status,
          counters: outcomeCounters(),
          verdict: status === "idle" ? "pending" : "excluded",
        });
    if (!isSubagentTurn && input.onTurnSettledForSkills) {
      try {
        input.onTurnSettledForSkills({
          sessionId: session.id,
          ...(session.workspaceId ? { workspaceId: session.workspaceId } : {}),
          workspacePath: session.workspacePath ?? "",
          ...(session.source ? { sessionSource: session.source } : {}),
          autoSkillSummarize: input.autoSkillSummarize === true,
          outcome: status,
          turnModelIterations,
          turnMessages: currentTurnMessages(session.messages),
          readUsageIds: finalizedReadIds,
          routineUsageIds: [...routineUsageIds],
          steersApplied,
          denials: toolOutcomes.denials,
          skillActor: defaultSkillActor,
        });
      } catch (err) {
        agentLogWarn("skill.post_turn_hook_failed", {
          sessionId: session.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return finishTurn({
      session,
      status,
      progressText,
      ...(onEvent ? { onEvent } : {}),
      doneReason,
      modelIterations: iterations,
      turnStartedAt,
      ...(hooks ? { hooks } : {}),
      strategy,
      buildConfig,
    });
  };

  const reconcileResponsesRequests = async (
    additionalClients: import("../../llm/types.js").OpenAiCompatibleClientConfig[] = [],
  ): Promise<TurnRunResult | undefined> => {
    const recoveryClients = [client, ...additionalClients, ...Object.values(input.llmBundle?.byProviderId ?? {}).map((binding) => binding.client)];
    const floorIndex = findLatestModelWindowFloor(session.messages);
    const tail = session.messages.slice(floorIndex + 1);
    const nativeParts = (): Array<{ message: (typeof tail)[number]; part: ModelResponsePart }> => tail.flatMap((message) =>
      message.parts.filter((part): part is ModelResponsePart => part.type === "model_response").map((part) => ({ message, part })));

    let migrated = false;
    for (const { part } of nativeParts()) {
      if (!part.contextReplayBlocked || part.status === "completed") continue;
      for (const { part: other } of nativeParts()) {
        if (other.providerScope !== part.providerScope || other.status !== "completed") continue;
        other.contextReplayBlocked = true;
        other.stored = false;
      }
      delete part.contextReplayBlocked;
      migrated = true;
    }
    if (migrated) { touch(session); await input.checkpoint?.(); }

    const latestByScope = new Map<string, ModelResponsePart>();
    for (const { part } of nativeParts()) latestByScope.set(part.providerScope, part);

    const settleLostResponse = async (message: (typeof tail)[number], part: ModelResponsePart, reason: string): Promise<void> => {
      const effects = part.requestSafety === "effects_possible" || part.hostedEffects === true;
      let settled: ModelResponsePart;
      if (part.resumeFrom) {
        const { continuationInput, ...prior } = part.resumeFrom;
        const answers = denyApprovals(continuationInput);
        settled = { type: "model_response", ...prior, ...(answers ? { continuationInput: answers } : {}) };
      } else {
        const { contextHash: _hash, contextLength: _length, continuationInput: _answers, ...rest } = part;
        settled = { ...rest, status: "outcome_unknown", stored: false };
        let predecessor: ModelResponsePart | undefined;
        for (const { part: other } of nativeParts()) {
          if (other === part) break;
          if (other.providerScope === part.providerScope && other.status === "completed") predecessor = other;
        }
        const denied = denyApprovals(predecessor?.continuationInput);
        if (predecessor && denied) predecessor.continuationInput = denied;
      }
      message.parts[message.parts.indexOf(part)] = settled;
      const activities = sealHostedToolProgress(message as AssistantMessage);
      if (effects) message.parts.push({ type: "text", text: INTERRUPTED_RESPONSE_NOTE });
      agentLogWarn("responses.outcome_unknown", { sessionId: session.id, responseId: part.responseId || null,
        status: part.status, restored: Boolean(part.resumeFrom), reason });
      touch(session);
      await input.checkpoint?.();
      for (const activity of activities) emit(onEvent, { ...activity, messageId: message.id });
      emit(onEvent, { type: "response_state", responseId: settled.responseId, status: settled.status, stored: settled.stored, messageId: message.id });
    };

    for (const { message, part } of nativeParts()) {
      if (message.role !== "assistant") continue;
      if (part.status === "completed") {
        const before = JSON.stringify(message.parts);
        if (hasUnsupportedResponsesCall(part.output)) {
          part.status = "invalid";
          part.stored = false;
          delete part.contextHash;
          delete part.contextLength;
        } else {
          applyResponsesOutput(message, part.output, true);
          if (latestByScope.get(part.providerScope) === part) {
            const answers = denyUnansweredApprovals(part.output, part.continuationInput);
            if (answers) part.continuationInput = answers;
          }
        }
        if (JSON.stringify(message.parts) !== before) { touch(session); await input.checkpoint?.(); }
        continue;
      }
      if (part.status === "rejected" && part.resumeFrom) {
        await settleLostResponse(message, part, "continuation_rejected");
        continue;
      }
      if (!["submitting", "queued", "in_progress"].includes(part.status)) continue;
      const hasApproval = part.continuationInput?.some((item) => item.type === "mcp_approval_response" && item.approve === true)
        || part.output.some((item) => item.type === "mcp_approval_response" && item.approve === true);
      const readOnly = !hasApproval && (part.requestSafety === "read_only"
        || (part.requestSafety === undefined && part.hostedEffects === false));
      if (part.resumeFrom && (readOnly || !part.responseId)) {
        await settleLostResponse(message, part, readOnly ? "read_only_continuation" : "missing_response_id");
        continue;
      }
      if (readOnly) {
        part.status = "abandoned_local";
        part.stored = false;
        delete part.contextHash;
        delete part.contextLength;
        const activities = sealHostedToolProgress(message as AssistantMessage);
        touch(session);
        await input.checkpoint?.();
        for (const activity of activities) emit(onEvent, { ...activity, messageId: message.id });
        emit(onEvent, { type: "response_state", responseId: part.responseId, status: part.status, stored: false, messageId: message.id });
        continue;
      }
      if (!part.responseId) {
        await settleLostResponse(message, part, "missing_response_id");
        continue;
      }
      const expired = Date.now() - message.createdAt >= RESPONSES_RECOVERY_GIVE_UP_MS;
      const sourceClient = recoveryClients.map((candidate) => part.model ? { ...candidate, model: part.model } : candidate)
        .find((candidate) => dispatchLlmApi(candidate).matchesReplayScope(candidate, part.providerScope));
      if (!sourceClient) {
        if (expired) { await settleLostResponse(message, part, "provider_binding_unavailable"); continue; }
        return finish("error", "The previous hosted-tool request belongs to an unavailable provider binding. Restore that provider to recover it, or send again later to continue without it; it was not submitted again.", "error");
      }
      try {
        signal?.throwIfAborted();
        const recovered = await retrieveResponse(sourceClient, part.responseId, signal);
        signal?.throwIfAborted();
        if (["queued", "in_progress"].includes(String(recovered.status))) {
          if (expired) { await settleLostResponse(message, part, "still_running"); continue; }
          return finish("error", "The previous Responses request is still running on the provider. Wait for it to finish before continuing; it was not submitted again.", "error");
        }
        if (recovered.id !== part.responseId || !["completed", "failed", "incomplete", "cancelled"].includes(String(recovered.status))
          || !Array.isArray(recovered.output)) throw new ResponseResourceError("Invalid stored response", 200);
        const recoveredOutput = recovered.output.filter(
          (item): item is JsonObject => !!item && typeof item === "object" && !Array.isArray(item),
        );
        if (recovered.status !== "completed" && part.resumeFrom) {
          await settleLostResponse(message, part, `continuation_${String(recovered.status)}`);
          continue;
        }
        part.status = String(recovered.status);
        part.stored = part.stored && recovered.store !== false;
        part.output = [...part.output, ...(part.continuationInput ?? []), ...recoveredOutput];
        delete part.continuationInput;
        delete part.resumeFrom;
        if (part.status === "completed" && hasUnsupportedResponsesCall(part.output)) {
          part.status = "invalid";
          part.stored = false;
        }
        sealResponsesContext(part);
        applyResponsesOutput(message, part.output, true);
        await input.checkpoint?.();
        for (const activity of message.parts) {
          if (activity.type === "hosted_tool") emit(onEvent, { ...activity, messageId: message.id });
        }
        emit(onEvent, { type: "response_state", responseId: part.responseId, status: part.status, stored: part.stored, messageId: message.id });
      } catch (error) {
        if (signal?.aborted) return finish("cancelled", "Cancelled", "cancelled");
        const definite = error instanceof ResponseResourceError && error.status !== undefined && error.status < 500;
        if (definite || expired) {
          await settleLostResponse(message, part, error instanceof Error ? error.message : String(error));
          continue;
        }
        const detail = error instanceof Error ? error.message : String(error);
        return finish("error", `Unable to reach the provider to recover the previous Responses request: ${detail}. Send again to retry; it was not submitted again.`, "error");
      }
    }
    return undefined;
  };

  const applySessionPatchToSession = (patch: SessionPatch): void => {
    const statusesBefore =
      "plan" in patch ? planStepStatusesKey(session.plan) : undefined;
    if ("plan" in patch) {
      session.plan = patch.plan ?? null;
      emit(onEvent, { type: "plan", plan: session.plan });
    }
    if ("planDoc" in patch) {
      session.planDoc = patch.planDoc ?? null;
      emit(onEvent, {
        type: "plan_approval",
        pending: session.planDoc?.approvalPending === true,
      });
    }
    if ("phase" in patch) {
      const phase = patch.phase ?? null;
      if (blackboardSet) {
        const out = blackboardSet(SESSION_PHASE_BLACKBOARD_KEY, phase);
        if (!out.ok) {
          agentLogWarn("session.phase_blackboard_write_failed", {
            sessionId: session.id,
            error: out.error,
          });
          setSessionPhaseInMemory(session, phase);
        } else {
          session.phase = phase;
        }
      } else {
        setSessionPhaseInMemory(session, phase);
      }
      emit(onEvent, {
        type: "phase",
        phase: getSessionPhase(session),
      });
    }
    touch(session);
    if (
      "plan" in patch &&
      statusesBefore !== undefined &&
      planStepStatusesKey(session.plan) !== statusesBefore
    ) {
      resetTurnBudgets("plan_step_status_changed");
    }
  };

  let interruptController: AbortController | null = new AbortController();
  const requestInterrupt = (): boolean => {
    const controller = interruptController;
    if (!controller || controller.signal.aborted) return false;
    controller.abort();
    return true;
  };
  if (interruptPort) {
    interruptPort.fire = requestInterrupt;
  }

  const host: TurnHost = {
    session,
    gate,
    createId,
    ...(signal ? { signal } : {}),
    requestInterrupt,
    ...(onEvent ? { onEvent } : {}),
    ...(desktopNotify ? { desktopNotify } : {}),
    ...(requestComposerRunMode ? { requestComposerRunMode } : {}),
    ...(runShell ? { runShell } : {}),
    async runSkillRoutine(rtInput) {
      const startedAt = Date.now();
      const resolved = resolveSkillRef(rtInput.skill);
      if (!resolved.ok) {
        return {
          ok: false,
          skill: rtInput.skill,
          routine: rtInput.routine ?? "",
          errorCode: "SKILL_NOT_FOUND",
          errorMessage: resolved.message,
          completedSteps: [],
          steps: [],
          toolCalls: [],
          logs: [],
          durationMs: Date.now() - startedAt,
        };
      }
      return runSkillRoutineRuntime({
        skill: resolved.record,
        ...(rtInput.routine ? { routineId: rtInput.routine } : {}),
        ...(rtInput.inputs ? { inputs: rtInput.inputs } : {}),
        workspacePath: session.workspacePath,
        ...(rtInput.signal ?? signal ? { signal: rtInput.signal ?? signal } : {}),
        executeTool: (toolName, toolArgs, opts) =>
          executeStandaloneToolCall({
            session,
            gate,
            createId,
            toolName,
            arguments: toolArgs,
            ...(input.additionalTools ? { additionalTools: input.additionalTools } : {}),
            ...(opts?.signal ?? rtInput.signal ?? signal
              ? { signal: opts?.signal ?? rtInput.signal ?? signal }
              : {}),
            ...(onEvent ? { onEvent } : {}),
            ...(hooks ? { hooks } : {}),
            ...(input.getVisionClient ? { getVisionClient: input.getVisionClient } : {}),
            ...(input.getImageGenClient ? { getImageGenClient: input.getImageGenClient } : {}),
            ...(input.listAgentSessions ? { listAgentSessions: input.listAgentSessions } : {}),
            ...(input.listSessionHistory ? { listSessionHistory: input.listSessionHistory } : {}),
            ...(input.listWorkspaces ? { listWorkspaces: input.listWorkspaces } : {}),
            ...(input.loops ? { loops: input.loops } : {}),
            ...(input.notify ? { notify: input.notify } : {}),
            ...(input.parentSessionId ? { parentSessionId: input.parentSessionId } : {}),
            ...(input.subagentId ? { subagentId: input.subagentId } : {}),
            ...(turnCheckpointRecorder ? { turnCheckpoint: turnCheckpointRecorder } : {}),
          }),
      });
    },
    ...(blackboardGet ? { blackboardGet } : {}),
    ...(blackboardSet ? { blackboardSet } : {}),
    isSubagentTurn,

    buildSkillReflectDigest(): string {
      if (cachedSkillReflectDigest !== null) return cachedSkillReflectDigest;
      const turnMessages = currentTurnMessages(session.messages);
      const all = skillManager.listRecords();
      const byId = new Map(all.map((r) => [r.id, r]));
      const readIds = [...toolOutcomes.skillsRead];
      const stats = new Map(getSkillUsageStats().map((row) => [row.skillId, row]));
      const skillsRead = readIds.map((id) => {
        const record = byId.get(id);
        const row = stats.get(id);
        return {
          name: record?.name ?? id,
          ...(record ? { revision: record.revision, origin: record.origin, status: record.status } : {}),
          ...(row
            ? { uses: row.uses, successRate: row.finished > 0 ? row.successes / row.finished : null }
            : {}),
        };
      });
      const query = skillReflectQuery(
        turnMessages,
        readIds.map((id) => byId.get(id)?.description ?? ""),
      );
      const candidates = all.filter((r) => !toolOutcomes.skillsRead.has(r.id));
      const similar = rankBySimilarity(
        query,
        candidates.map((r) => ({ id: r.id, text: skillSimilarityText(r) })),
        5,
      ).flatMap((hit) => {
        const r = byId.get(hit.id);
        return r
          ? [{
              name: r.name,
              origin: r.origin,
              status: r.status,
              enabled: r.enabled,
              ...(r.supersededByName ? { supersededByName: r.supersededByName } : {}),
              description: r.description,
            }]
          : [];
      });
      cachedSkillReflectDigest = buildSkillReflectDigest({
        turnMessages,
        counters: {
          turnModelIterations,
          toolErrorCount: toolOutcomes.errors,
          toolRecoveryCount: toolOutcomes.recoveries,
        },
        skillsRead,
        similar,
      });
      return cachedSkillReflectDigest;
    },

    async runComputerShortcutFastPath(fastInput: {
      userText: string;
    }): Promise<ComputerShortcutFastPathResult> {
      if (
        isSubagentTurn ||
        session.source === "coco_internal" ||
        gate.headless === true ||
        !isComputerShortcutsEnabled() ||
        !getComputerUseToolsIncluded() ||
        getSessionPhase(session) !== null ||
        !gate.fullPermissionsEnabled
      ) {
        return { kind: "miss" };
      }
      if (input.toolPredicate && !input.toolPredicate("computer_batch")) {
        return { kind: "miss" };
      }
      if (
        resolvePermissionLevel("computer_batch", 1) > 1 ||
        resolvePermissionLevel("computer_mouse", 1) > 1 ||
        resolvePermissionLevel("computer_keyboard", 1) > 1 ||
        resolvePermissionLevel("computer_ui", 1) > 1
      ) {
        return { kind: "miss" };
      }
      try {
        gate.authorizeTool?.("computer_batch", {});
      } catch {
        return { kind: "miss" };
      }
      const platform = computerUsePlatform();
      if (!platform) return { kind: "miss" };
      const trimmed = fastInput.userText.trim();
      if (!trimmed) return { kind: "miss" };

      const shortcuts = listStoredComputerShortcuts({ platform, status: "active" });
      if (shortcuts.length === 0) return { kind: "miss" };

      const hasParameterlessSafe = shortcuts.some(
        (s) => s.status === "active" && s.risk === "safe" && Object.keys(s.params).length === 0,
      );
      const jevClient = hasParameterlessSafe
        ? await computerUseJevClient().catch(() => null)
        : null;

      if (signal?.aborted) return { kind: "cancelled" };

      const matched = await matchComputerShortcut({
        prompt: trimmed,
        platform,
        shortcuts,
        ...(jevClient ? { jevClient } : {}),
        ...(signal ? { signal } : {}),
      });
      if (signal?.aborted) return { kind: "cancelled" };
      if (!matched.matched) return { kind: "miss" };

      const svc = new ComputerUseService(getComputerUseBackend());
      const toolCallId = createId();
      const toolCtx: ToolExecuteContext = {
        workspacePath: session.workspacePath,
        sessionId: session.id,
        workspaceId: session.workspaceId,
        fullPermissionsEnabled: gate.fullPermissionsEnabled,
        headlessMode: false,
        toolCallId,
        ...(signal ? { signal } : {}),
        ...(input.uploadReadImage ? { uploadReadImage: input.uploadReadImage } : {}),
        ...(input.getVisionClient ? { getVisionClient: input.getVisionClient } : {}),
        ...(gate.trySavedHandoffPassword
          ? { trySavedHandoffPassword: gate.trySavedHandoffPassword }
          : {}),
      };

      host.emitProgress(`Running shortcut: ${matched.shortcut.title}…`);
      const result = await runComputerShortcut({
        shortcut: matched.shortcut,
        params: matched.params,
        service: svc,
        context: toolCtx,
        detectTakeover: () => awaitPointerTakeover(svc, toolCtx, {}),
        emitProgress: (text) => host.emitProgress(text),
      });

      if (result.ok) {
        const paramPairs = Object.entries(result.params).map(([k, v]) => `${k}=${v}`);
        const durationText = `${(result.durationMs / 1000).toFixed(1)}s`;
        const replyText = [
          `已通过桌面捷径「${result.title}」直接执行完成（0 轮 LLM 决策，${result.completedSteps.length} 步，耗时 ${durationText}${paramPairs.length > 0 ? `，参数：${paramPairs.join(", ")}` : ""}）。`,
          result.completedSteps.length > 0
            ? `执行步骤：${result.completedSteps.join(" → ")}`
            : "",
        ]
          .filter(Boolean)
          .join("\n");
        const assistant: AssistantMessage = {
          id: createId(),
          role: "assistant",
          createdAt: Date.now(),
          parts: [
            { type: "text", text: replyText },
            ...(result.observation.image ? [result.observation.image] : []),
          ],
        };
        session.messages.push(assistant);
        touch(session);
        await input.checkpoint?.();
        emit(onEvent, { type: "text_delta", text: replyText, messageId: assistant.id });
        emit(onEvent, { type: "transcript_changed" });
        agentLogInfo("computer_shortcut.completed", {
          sessionId: session.id,
          shortcutId: result.shortcutId,
          title: result.title,
          steps: result.completedSteps.length,
          durationMs: result.durationMs,
          matchedBy: matched.matchedBy,
        });
        return {
          kind: "completed",
          shortcutId: result.shortcutId,
          title: result.title,
        };
      }

      if (result.cancelled) {
        return { kind: "cancelled" };
      }

      const fallbackText = [
        `An automatic Computer Use shortcut "${result.title}" (${result.shortcutId}) matched this request and ran before the model loop, but stopped mid-way.`,
        `Do NOT repeat steps that already succeeded unless the current screen shows they did not take effect.`,
        `Completed steps (${result.completedSteps.length}): ${result.completedSteps.length > 0 ? result.completedSteps.join(" -> ") : "(none)"}`,
        `Failed step: ${result.failedStep}`,
        `Failure reason: ${result.error}`,
        `Current screen observation: ${JSON.stringify(result.observation.screenshot)}`,
      ].join("\n");

      let targetUserMsg: UserMessage | undefined;
      for (let i = session.messages.length - 1; i >= 0; i -= 1) {
        const msg = session.messages[i];
        if (msg?.role === "user") {
          targetUserMsg = msg;
          break;
        }
      }
      if (targetUserMsg) {
        targetUserMsg.parts.push({
          type: "turn_context",
          source: "computer_shortcut_fallback",
          text: fallbackText,
        });
        if (result.observation.image?.s3?.url) {
          targetUserMsg.parts.push(result.observation.image);
        }
      } else {
        session.messages.push({
          id: createId(),
          role: "user",
          createdAt: Date.now(),
          parts: [
            {
              type: "turn_context",
              source: "computer_shortcut_fallback",
              text: fallbackText,
            },
            ...(result.observation.image?.s3?.url ? [result.observation.image] : []),
          ],
        });
      }
      touch(session, "Shortcut stopped, handing off to agent…");
      await input.checkpoint?.();
      emit(onEvent, { type: "transcript_changed" });
      agentLogWarn("computer_shortcut.fallback", {
        sessionId: session.id,
        shortcutId: result.shortcutId,
        title: result.title,
        failedStep: result.failedStep,
        error: result.error,
        staleDemoted: result.staleDemoted === true,
      });
      return {
        kind: "fallback",
        shortcutId: result.shortcutId,
        title: result.title,
      };
    },

    collectComputerShortcut(collectOpts?: { skipped?: boolean }): void {
      if (
        collectOpts?.skipped === true ||
        isSubagentTurn ||
        session.source === "coco_internal" ||
        !isComputerShortcutsEnabled() ||
        toolOutcomes.errors > toolOutcomes.recoveries
      ) {
        return;
      }
      const platform = computerUsePlatform();
      if (!platform) return;
      const turnMessages = currentTurnMessages(session.messages);
      if (turnMessages.some((m) => m.role === "user" && isSteerContinuation(m))) {
        return;
      }
      try {
        const collected = collectAndMaybeCompileShortcut({
          turnMessages,
          sessionId: session.id,
          platform,
          client,
        });
        if (collected.compilePromise) {
          void collected.compilePromise
            .then((record) => {
              if (record) {
                agentLogInfo("computer_shortcut.compiled", {
                  sessionId: session.id,
                  fingerprint: collected.fingerprint,
                  shortcutId: record.id,
                  title: record.title,
                  risk: record.risk,
                  status: record.status,
                });
              }
            })
            .catch((err: unknown) => {
              agentLogWarn("computer_shortcut.compile_error", {
                sessionId: session.id,
                fingerprint: collected.fingerprint,
                error: err instanceof Error ? err.message : String(err),
              });
            });
        }
      } catch (err) {
        agentLogWarn("computer_shortcut.collect_error", {
          sessionId: session.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },

    getCounters(): TurnHostCounters {
      return {
        modelIterations,
        turnBillableTokens,
        toolFailureCount,
        turnModelIterations,
        toolErrorCount: toolOutcomes.errors,
        toolRecoveryCount: toolOutcomes.recoveries,
        skillsReadCount: isSubagentTurn ? 0 : toolOutcomes.skillsRead.size,
      };
    },
    setCounters(next: Partial<TurnHostCounters>): void {
      if (typeof next.modelIterations === "number") {
        modelIterations = next.modelIterations;
      }
      if (typeof next.turnBillableTokens === "number") {
        turnBillableTokens = next.turnBillableTokens;
      }
      if (typeof next.toolFailureCount === "number") {
        toolFailureCount = next.toolFailureCount;
      }
    },
    resetTurnBudgets,
    applySessionPatch: applySessionPatchToSession,
    planDocExists(path: string): boolean {
      try { gate.assertPath?.(path); } catch { return false; }
      const trimmed = path.trim();
      return trimmed.length > 0 && existsSync(trimmed);
    },
    async readPlanDocContent(path: string): Promise<string | null> {
      gate.assertPath?.(path);
      try { return await readFile(path, "utf8"); } catch { return null; }
    },
    async adoptPlanDoc(path: string, executionRequested: boolean) {
      gate.assertPath?.(path);
      const outcome = await adoptPlanDocFromDisk({
        workspacePath: session.workspacePath ?? "",
        path,
        executionRequested,
        planDocSnapshot: session.planDoc ?? null,
        ...(signal ? { signal } : {}),
      });
      return outcome.ok ? outcome.doc : null;
    },
    deletePlanDoc(path: string): void {
      gate.authorizeTool?.("write_file", { path, content: "" });
      gate.assertPath?.(path);
      const trimmed = path.trim();
      if (!trimmed) return;
      try {
        unlinkSync(trimmed);
      } catch {
      }
    },

    async startTurn(startInput: TurnStartOptions): Promise<"ok" | TurnRunResult> {
      let effectiveUserText = startInput.userText;

      const recovery = await reconcileResponsesRequests();
      if (recovery) return recovery;

      if (hooks && !startInput.suppressUserMessage && !startInput.skipPromptHook) {
        const submit = await hooks.run("UserPromptSubmit", {
          session_id: session.id,
          cwd: session.workspacePath,
          prompt: effectiveUserText,
        });
        for (const msg of submit.systemMessages) {
          emit(onEvent, { type: "progress", text: msg });
        }
        if (submit.continue === false || submit.decision === "block") {
          const reason =
            submit.stopReason?.trim() ||
            submit.reason?.trim() ||
            "Hook blocked prompt";
          emit(onEvent, {
            type: "progress",
            text: reason,
          });
          return finish(
            "cancelled",
            reason,
            "cancelled",
            0,
          );
        }
        if (submit.additionalContext?.trim()) {
          turnHookContext = turnHookContext
            ? `${turnHookContext}\n${submit.additionalContext.trim()}`
            : submit.additionalContext.trim();
        }
      }

      const wireTurnContext =
        startInput.suppressUserMessage &&
        input.wireTurnContext &&
        input.wireTurnContext.text.trim().length > 0
          ? {
              source: input.wireTurnContext.source,
              text: input.wireTurnContext.text.trim(),
            }
          : null;
      const userMessage: UserMessage | null = startInput.suppressUserMessage
        ? wireTurnContext
          ? {
              id: createId(),
              role: "user",
              createdAt: Date.now(),
              parts: [
                {
                  type: "turn_context",
                  source: wireTurnContext.source,
                  text: wireTurnContext.text,
                },
              ],
            }
          : null
        : {
            id: createId(),
            role: "user",
            createdAt: Date.now(),
            parts: buildUserParts(
              effectiveUserText,
              startInput.attachments,
              createId,
            ),
          };
      if (userMessage && startInput.continuation === "retry") {
        markPartsAsRetryContinuation(userMessage.parts);
      }
      const judgesBoundary =
        userMessage !== null &&
        !isSubagentTurn &&
        input.topicBoundaryComplete !== undefined &&
        startInput.skipTopicBoundary !== true &&
        startInput.suppressUserMessage !== true &&
        session.source !== "coco_internal" &&
        startInput.continuation === undefined &&
        startInput.parentSessionId === undefined &&
        startInput.subagentId === undefined;
      let newTaskBoundary = false;
      if (judgesBoundary && userMessage) {
        const progressText = "Checking if this continues the task…";
        touch(session, progressText);
        emit(onEvent, { type: "progress", text: progressText });
        const decision = await judgeTopicBoundary({
          session,
          client,
          userText: effectiveUserText,
          hasAttachments: (startInput.attachments?.length ?? 0) > 0,
          ...(signal ? { signal } : {}),
          complete: input.topicBoundaryComplete!,
        });
        if (decision.split) {
          applyNewTaskBoundary({ session, createId });
          newTaskBoundary = true;
        }
      }
      if (
        userMessage !== null &&
        !isSubagentTurn &&
        startInput.suppressUserMessage !== true &&
        startInput.skipTopicBoundary !== true &&
        startInput.continuation === undefined &&
        input.resumeAfterUserAsk !== true &&
        session.source !== "coco_internal" &&
        effectiveUserText.trim().length > 0
      ) {
        input.onUserFollowUpForSkills?.({
          sessionId: session.id,
          userText: effectiveUserText,
          topicSwitched: newTaskBoundary,
        });
      }
      const repositorySnapshot = input.turnContext?.trim();
      if (
        userMessage &&
        !startInput.suppressUserMessage &&
        repositorySnapshot &&
        !isSubagentTurn
      ) {
        userMessage.parts.push({
          type: "turn_context",
          source: "repository_snapshot",
          text: repositorySnapshot,
        });
        repositorySnapshotAttached = true;
      }
      const revertNoticeDb =
        userMessage && !isSubagentTurn
          ? (input.sessionDb ?? getTurnCheckpointConfig()?.db)
          : undefined;
      const pendingRevertNotice = revertNoticeDb
        ? listPendingTurnRevertNotices(revertNoticeDb, session.id, session.workspacePath)
        : null;
      if (userMessage && pendingRevertNotice) {
        userMessage.parts.push({
          type: "turn_context",
          source: "turn_revert",
          text: pendingRevertNotice.text,
        });
      }
      const sealedOrphans = sealOrphanToolCallsInSession(session, createId,
        startInput.resumeToolBatch ? { resumeToolBatch: startInput.resumeToolBatch } : undefined);
      if (sealedOrphans > 0) {
        agentLogWarn("tool.orphan_tool_calls_sealed", {
          sessionId: session.id,
          sealed: sealedOrphans,
        });
      }
      const pendingBgEvents = !isSubagentTurn
        ? (input.takePendingBackgroundTaskEvents?.() ?? [])
        : [];
      const bgWirePart =
        pendingBgEvents.length > 0
          ? createBackgroundTaskWirePart(pendingBgEvents)
          : null;
      const existingBgNoticeIds = new Set<string>();
      if (pendingBgEvents.length > 0) {
        for (const msg of session.messages) {
          for (const part of msg.parts) {
            if (part.type === "background_task_notice") {
              existingBgNoticeIds.add(part.taskId);
            }
          }
        }
      }
      const unemittedBgEvents = pendingBgEvents.filter(
        (ev) => !existingBgNoticeIds.has(ev.taskId),
      );
      const unemittedBgNotices =
        unemittedBgEvents.length > 0
          ? createBackgroundTaskNoticeParts(unemittedBgEvents)
          : [];
      const pendingPluginCallbacks = !isSubagentTurn
        ? (input.takePendingPluginCallbacks?.() ?? [])
        : [];
      const pluginCbWirePart =
        pendingPluginCallbacks.length > 0
          ? createPluginCallbackWirePart(pendingPluginCallbacks)
          : null;
      const existingPluginCbIds = new Set<string>();
      if (pendingPluginCallbacks.length > 0) {
        for (const msg of session.messages) {
          for (const part of msg.parts) {
            if (part.type === "plugin_callback_notice") {
              existingPluginCbIds.add(`${part.pluginDir}:${part.callbackId}`);
            }
          }
        }
      }
      const unemittedPluginCallbacks = pendingPluginCallbacks.filter(
        (ev) => !existingPluginCbIds.has(`${ev.pluginDir}:${ev.callbackId}`),
      );
      const unemittedPluginCbNotices =
        unemittedPluginCallbacks.length > 0
          ? createPluginCallbackNoticeParts(unemittedPluginCallbacks)
          : [];
      if (userMessage) {
        if (unemittedBgNotices.length > 0) {
          session.messages.push({
            id: createId(),
            role: "system",
            createdAt: Date.now(),
            parts: unemittedBgNotices,
          });
        }
        if (unemittedPluginCbNotices.length > 0) {
          session.messages.push({
            id: createId(),
            role: "system",
            createdAt: Date.now(),
            parts: unemittedPluginCbNotices,
          });
        }
        if (pluginCbWirePart) {
          userMessage.parts.unshift(pluginCbWirePart);
        }
        if (bgWirePart) {
          userMessage.parts.unshift(bgWirePart);
        }
        session.messages.push(userMessage);
        if (revertNoticeDb && pendingRevertNotice) {
          acknowledgeTurnRevertNotices(revertNoticeDb, pendingRevertNotice.ackKeys);
        }
      } else if (bgWirePart || pluginCbWirePart) {
        const parts = [
          ...(bgWirePart ? [bgWirePart, ...unemittedBgNotices] : []),
          ...(pluginCbWirePart ? [pluginCbWirePart, ...unemittedPluginCbNotices] : []),
        ];
        session.messages.push({
          id: createId(),
          role: "user",
          createdAt: Date.now(),
          parts,
        });
      }
      if (ownsTurnCheckpoint && turnCheckpointRecorder) {
        const anchor = resolveCurrentTurnAnchorId();
        if (anchor) turnCheckpointRecorder.setAnchorMessageId(anchor);
      }
      if (newTaskBoundary) {
        input.onNewTaskBoundary?.();
        await input.checkpoint?.();
        emit(onEvent, { type: "new_task_boundary" });
      }
      if (bgWirePart) {
        touch(session);
        emit(onEvent, { type: "transcript_changed" });
      }
      if (!startInput.suppressUserMessage && !startInput.continuation) {
        recordUserPrompt({
          sessionId: session.id,
          label: effectiveUserText.trim().slice(0, 80) || "(no text)",
          promptRaw: effectiveUserText,
        });
      }
      session.status = "running";
      touch(session, "Waiting for model…");
      emit(onEvent, { type: "status", status: "running" });

      pendingUserPromptTokens = userMessage
        ? estimateTokensForUserParts(userMessage.parts)
        : 0;
      pendingStreamTokens = 0;
      streamTextBuf = "";
      streamToolBuf = "";
      streamReasoningBuf = "";
      lastDisplayEmitAt = 0;
      refreshContextDisplay(true);

      if (!startLogged) {
        startLogged = true;
        agentLogInfo("turn.start", {
          sessionId: session.id,
          model: session.model || client.model,
          providerId: session.providerId,
          fullPermissions: gate.fullPermissionsEnabled,
          attachmentCount: startInput.attachments?.length ?? 0,
          userTextChars: effectiveUserText.trim().length,
          unlimitedTurnBudgets,
          maxModelIterations: Number.isFinite(maxModelIterations)
            ? maxModelIterations
            : null,
          maxTurnTokens: Number.isFinite(maxTurnTokens) ? maxTurnTokens : null,
          contextLimitTokens,
        });
      }

      await loadUserMemory();
      if (session.workspacePath?.trim()) {
        await loadProjectMemory(session.workspacePath);
      }

      const resumeBatch = startInput.resumeToolBatch;
      if (resumeBatch && resumeBatch.toolCallIds.length > 0) {
        const assistant = findAssistantMessage(
          session,
          resumeBatch.assistantMessageId,
        );
        if (!assistant) {
          return finish(
            "error",
            "Missing assistant message for resumed tool batch",
            "error",
          );
        }
        const calls = toolCallsByIds(assistant, resumeBatch.toolCallIds);
        if (calls.length === 0) {
          return finish(
            "error",
            "Missing tool calls for resumed tool batch",
            "error",
          );
        }
        const resumed = await host.runToolsPhase(assistant, calls);
        if (resumed.kind === "cancelled" || resumed.kind === "error") {
          return resumed.result;
        }
      }

      return "ok";
    },

    async appendWorkflowUserPrompt(step: {
      text: string;
      nodeId?: string;
      label?: string;
    }): Promise<void> {
      const effectiveText = step.text.trim();
      const label = step.label?.trim() || step.nodeId?.trim() || "";
      const userMessage: UserMessage = {
        id: createId(),
        role: "user",
        createdAt: Date.now(),
        parts: buildUserParts(effectiveText, undefined, createId),
      };
      markPartsAsWorkflowStep(userMessage.parts, label);
      const repositorySnapshot = input.turnContext?.trim();
      if (!repositorySnapshotAttached && repositorySnapshot && !isSubagentTurn) {
        userMessage.parts.push({
          type: "turn_context",
          source: "repository_snapshot",
          text: repositorySnapshot,
        });
        repositorySnapshotAttached = true;
      }
      session.messages.push(userMessage);
      workflowStepsInjected += 1;
      recordUserPrompt({
        sessionId: session.id,
        label: `workflow${label ? ` · ${label}` : ""} · ${effectiveText.slice(0, 60) || "(no text)"}`,
        promptRaw: effectiveText,
        clearPrevious: workflowStepsInjected === 1,
      });
      pendingUserPromptTokens += estimateTokensForUserParts(userMessage.parts);
      touch(session, label ? `Running ${label}…` : "Running workflow…");
      await input.checkpoint?.();
      emit(onEvent, { type: "transcript_changed" });
      refreshContextDisplay(true);
      agentLogInfo("workflow.user_prompt_injected", {
        sessionId: session.id,
        ...(step.nodeId ? { nodeId: step.nodeId } : {}),
        ...(label ? { label } : {}),
        chars: effectiveText.length,
      });
    },

    checkAbort(): boolean {
      return signal?.aborted === true;
    },

    async enforceBudget(): Promise<"resume" | TurnRunResult> {
      if (input.takePauseRequested?.() === true) {
        agentLogInfo("turn.pause", {
          sessionId: session.id,
          modelIterations,
          turnBillableTokens,
        });
        return finish("paused", "Paused", "paused");
      }
      const tokensExceeded = turnBillableTokens >= maxTurnTokens;
      const iterationsExceeded = modelIterations >= maxModelIterations;
      if (!tokensExceeded && !iterationsExceeded) {
        return "resume";
      }
      const kind: TurnLimitKind = tokensExceeded ? "tokens" : "iterations";
      return handleTurnLimit({
        kind,
        session,
        gate,
        createId,
        ...(onEvent ? { onEvent } : {}),
        ...(signal ? { signal } : {}),
        isSubagentTurn,
        maxTurnTokens,
        turnBillableTokens,
        maxModelIterations,
        modelIterations,
        resetIterations: () => {
          modelIterations = 0;
        },
        resetTokens: () => {
          turnBillableTokens = 0;
        },
        enableUnlimited: () => {
          unlimitedTurnBudgets = true;
          maxModelIterations = Number.POSITIVE_INFINITY;
          maxTurnTokens = Number.POSITIVE_INFINITY;
        },
        finish: (status, progressText, doneReason) =>
          finish(status, progressText, doneReason),
      }) as Promise<"resume" | TurnRunResult>;
    },

    async drainPendingSteer(): Promise<boolean> {
      const drained = input.takePendingSteer?.() ?? [];
      if (interruptController?.signal.aborted) {
        interruptController = new AbortController();
      }
      const bgEvents = !isSubagentTurn
        ? (input.takePendingBackgroundTaskEvents?.() ?? [])
        : [];
      const pluginCallbacks = !isSubagentTurn
        ? (input.takePendingPluginCallbacks?.() ?? [])
        : [];
      if (drained.length === 0) {
        if (bgEvents.length === 0 && pluginCallbacks.length === 0) return false;
        if (bgEvents.length > 0) {
          session.messages.push({
            id: createId(),
            role: "user",
            createdAt: Date.now(),
            parts: createBackgroundTaskEventParts(bgEvents),
          });
        }
        if (pluginCallbacks.length > 0) {
          session.messages.push({
            id: createId(),
            role: "user",
            createdAt: Date.now(),
            parts: createPluginCallbackEventParts(pluginCallbacks),
          });
        }
        touch(
          session,
          pluginCallbacks.length > 0
            ? "Plugin callback received…"
            : "Background task update received…",
        );
        emit(onEvent, { type: "transcript_changed" });
        return true;
      }
      if (bgEvents.length > 0) {
        session.messages.push({
          id: createId(),
          role: "user",
          createdAt: Date.now(),
          parts: createBackgroundTaskEventParts(bgEvents),
        });
        emit(onEvent, { type: "transcript_changed" });
      }
      if (pluginCallbacks.length > 0) {
        session.messages.push({
          id: createId(),
          role: "user",
          createdAt: Date.now(),
          parts: createPluginCallbackEventParts(pluginCallbacks),
        });
        emit(onEvent, { type: "transcript_changed" });
      }

      const mergedText = drained
        .map((item) => item.userText.trim())
        .filter(Boolean)
        .join("\n\n");
      const mergedAttachments = drained.flatMap((item) => item.attachments);
      const drainedIds = drained.map((item) => item.id);

      let effectiveUserText = mergedText;
      if (hooks) {
        const submit = await hooks.run("UserPromptSubmit", {
          session_id: session.id,
          cwd: session.workspacePath,
          prompt: effectiveUserText,
        });
        for (const msg of submit.systemMessages) {
          emit(onEvent, { type: "progress", text: msg });
        }
        if (submit.continue === false || submit.decision === "block") {
          const text =
            submit.stopReason?.trim() ||
            submit.reason?.trim() ||
            "Hook blocked correction";
          touch(session, text);
          emit(onEvent, { type: "progress", text });
          for (const id of drainedIds) {
            emit(onEvent, { type: "steer_consumed", id, applied: false });
          }
          agentLogWarn("turn.steer_blocked", {
            sessionId: session.id,
            steerIds: drainedIds,
          });
          return true;
        }
        if (submit.additionalContext?.trim()) {
          turnHookContext = turnHookContext
            ? `${turnHookContext}\n${submit.additionalContext.trim()}`
            : submit.additionalContext.trim();
        }
      }

      const preparedAttachments =
        mergedAttachments.length > 0 && input.prepareUserAttachments
          ? await input.prepareUserAttachments(mergedAttachments)
          : mergedAttachments;

      const userMessage: UserMessage = {
        id: createId(),
        role: "user",
        createdAt: Date.now(),
        parts: buildUserParts(
          effectiveUserText,
          preparedAttachments,
          createId,
        ),
      };
      markPartsAsSteerContinuation(userMessage.parts);
      session.messages.push(userMessage);
      steersApplied += 1;
      recordUserPrompt({
        sessionId: session.id,
        label: `steer · ${effectiveUserText.trim().slice(0, 80) || "(no text)"}`,
        promptRaw: effectiveUserText,
        clearPrevious: false,
      });
      pendingUserPromptTokens += estimateTokensForUserParts(userMessage.parts);
      touch(session, "Applying your correction…");
      for (const id of drainedIds) {
        emit(onEvent, { type: "steer_consumed", id, applied: true });
      }
      emit(onEvent, {
        type: "progress",
        text: "Applying your correction…",
      });
      refreshContextDisplay(true);
      agentLogInfo("turn.steer_applied", {
        sessionId: session.id,
        steerIds: drainedIds,
        mergedCount: drainedIds.length,
        attachmentCount: mergedAttachments.length,
      });
      return true;
    },

    hasPendingSteer(): boolean {
      return input.hasPendingSteer?.() === true;
    },

    prepareTools(prep: PrepareToolsInput = {}): PrepareToolsResult {
      const useOfferSet =
        typeof prep.useOfferSet === "boolean"
          ? prep.useOfferSet
          : !isSubagentTurn;
      const offerPredicate = useOfferSet
        ? (() => {
            const baseOffer = createOfferToolPredicate();
            const dynamicNames: string[] = [...(prep.includeTools ?? [])];
            if (!isSubagentTurn && input.hasSessionBackgroundTasks?.()) {
              dynamicNames.push("background_task");
            }
            const extra = dynamicNames.length > 0 ? new Set(dynamicNames) : null;
            return extra
              ? (name: string) => baseOffer(name) || extra.has(name)
              : baseOffer;
          })()
        : undefined;
      const iterationToolPredicate = combineToolPredicates(
        baseToolPredicate,
        prep.toolPredicate,
        offerPredicate,
      );
      const localPredicate = combineToolPredicates(baseToolPredicate, prep.toolPredicate);
      const local = (input.additionalTools ?? [])
        .filter((t) => localPredicate?.(t.definition.name) !== false)
        .map((t) => {
          const effective = resolveEffectiveToolDefinition(t.definition);
          const description = describeWithKnowledgeGuide(
            effective.description ?? "",
            knowledgeGuideFor(effective.name),
          );
          return {
            type: "function" as const,
            function: {
              name: effective.name,
              ...(description ? { description } : {}),
              parameters: effective.parameters,
              strict: false,
            },
          };
        });
      return { tools: [...toolsToOpenAi(iterationToolPredicate), ...local] };
    },

    async prepareModelWindow(
      prep: PrepareModelWindowInput,
    ): Promise<PrepareModelWindowResult> {
      const recovery = await reconcileResponsesRequests();
      if (recovery) return { ok: false, result: recovery };
      const windowBuildConfig = {
        ...buildConfig,
        reasoningScope: prep.reasoningScope ?? reasoningScopeForClient(client),
        activePlan: session.plan,
      };
      const turnLimit = input.conversationTurnLimit;
      const turnStartIds = turnLimit ? input.conversationTurnStartIds?.() : undefined;
      const latestUserOnly = prep.latestUserOnly === true;
      let useTurnLimit = !latestUserOnly && turnLimit !== undefined;
      const windowSource = (): Message[] => {
        const base = messagesAfterModelWindowFloor(session.messages);
        if (latestUserOnly) {
          for (let index = base.length - 1; index >= 0; index -= 1) {
            const message = base[index]!;
            if (message.role === "user") return [message];
          }
          return [];
        }
        return useTurnLimit && turnLimit
          ? recentConversationTurns(base, turnLimit, turnStartIds)
          : base;
      };
      let skipCompact = latestUserOnly || prep.skipCompact === true;

      if (hooks) {
        for (const delivery of hooks.drainAsyncDeliveries()) {
          if (delivery.systemMessage) {
            emit(onEvent, { type: "progress", text: delivery.systemMessage });
          }
          if (delivery.additionalContext) {
            turnHookContext = turnHookContext
              ? `${turnHookContext}\n${delivery.additionalContext}`
              : delivery.additionalContext;
          }
        }
      }

      if (prep.progressLabel) {
        touch(session, prep.progressLabel);
        emit(onEvent, { type: "progress", text: prep.progressLabel });
      }

      const iterationTools = prep.tools;
      const hostedTools = prep.hostedTools ?? [];
      const estimateTools = [...iterationTools, ...hostedTools];
      const canReadCachedPrompt =
        !latestUserOnly &&
        Boolean(session.workspacePath?.trim()) &&
        iterationTools.some((t) => t.function.name === "read_file");
      const userPromptCache = canReadCachedPrompt
        ? {
            sessionId: session.id,
            workspacePath: session.workspacePath,
            canReadCachedFile: true,
            ...(gate.assertPath ? { assertPath: gate.assertPath } : {}),
            contextLimitTokens,
          }
        : undefined;
      const effectiveWindowBuildConfig = {
        ...windowBuildConfig,
        ...(userPromptCache ? { userPromptCache } : {}),
      };

      const phaseOverlay = joinOverlayParts(prep.trailingOverlay, latestUserOnly ? undefined : input.wireTrailingNote);
      const phaseOverlaySections = [
        ...(prep.overlaySections && prep.overlaySections.length > 0
          ? prep.overlaySections
          : buildOverlaySections({ trailingOverlay: prep.trailingOverlay })),
        ...(!latestUserOnly && input.wireTrailingNote?.trim()
          ? [{ kind: "wireTrailingNote" as const, text: input.wireTrailingNote.trim() }]
          : []),
      ];
      const overlayMsgs = phaseOverlayMessages(phaseOverlay, phaseOverlaySections);
      const nodePrompt = prep.roleSystemPrompt || prep.agentTemplateOverride;
      const systemPrefix: OpenAiChatMessage[] = latestUserOnly
        ? nodePrompt
          ? [tagSystemPrefixMessage({ role: "system", content: nodePrompt }, "plan_role")]
          : []
        : buildSystemPrefix({
        session,
        personaSlot: isSubagentTurn ? "subagent" : "agent",
        ...(prep.personaLabel ? { personaLabel: prep.personaLabel } : {}),
        ...(prep.agentTemplateOverride
          ? { roleTemplate: prep.agentTemplateOverride }
          : {}),
        ...(prep.roleSystemPrompt
          ? { roleSystemPrompt: prep.roleSystemPrompt }
          : {}),
        ...(input.environmentContext
          ? { environmentContext: input.environmentContext }
          : {}),
        ...(!isSubagentTurn && input.browser
          ? { browserContextNote: input.browser.formatSessionContextNote(session.id) }
          : {}),
        ...(turnHookContext ? { turnHookContext } : {}),
        ...(input.extraSystemPrompt
          ? { extraSystemPrompt: input.extraSystemPrompt }
          : {}),
        ...(input.skillCatalogPrompt && !isSubagentTurn
          ? { skillCatalog: input.skillCatalogPrompt }
          : {}),
        ...(knowledgeCatalog ? { knowledgeCatalog } : {}),
        ...(input.collaborativePrompt && !isSubagentTurn
          ? { collaborative: input.collaborativePrompt }
          : {}),
        ...(input.resolvePersona && !isSubagentTurn
          ? { persona: input.resolvePersona() }
          : {}),
      });
      const prefixAndOverlayTokens = estimateTokensForRequest(
        [...systemPrefix, ...overlayMsgs],
        hostedTools,
      ).decision;
      const buildWindow = () => {
        const conversation = strategy.buildModelMessages(
          windowSource(),
          effectiveWindowBuildConfig,
        );
        const messages = assembleModelFacingMessages({
          systemPrefix,
          conversation,
          phaseOverlay,
          phaseOverlaySections,
        });
        return { conversation, messages, estimate: estimateTokensForRequest(messages, estimateTools) };
      };
      let preCompactWindow = buildWindow();
      const compactTrigger = Math.floor(contextLimitTokens * compactTriggerRatio);
      if (useTurnLimit && preCompactWindow.estimate.decision >= compactTrigger) {
        agentLogInfo("context.turn_limit_overflow", {
          sessionId: session.id,
          turnLimit,
          limitedTokens: preCompactWindow.estimate.decision,
          triggerTokens: compactTrigger,
        });
        useTurnLimit = false;
        preCompactWindow = buildWindow();
      }
      const preCompactConversation = preCompactWindow.conversation;
      const preCompactMessages = preCompactWindow.messages;
      const preCompactEstimate = preCompactWindow.estimate;
      const windowEstimateTokens = preCompactEstimate.decision;
      const transcriptLengthBefore = session.messages.length;
      const transcriptTailBefore = session.messages.at(-1);

      const decisionTokensBeforeCompact = resolveDecisionTokens(
        session.contextUsage,
        windowEstimateTokens,
      ).decisionTokens;
      let skippedByCooldown = false;
      if (!skipCompact && !useTurnLimit && compactCooldownIterations > 0) {
        compactCooldownIterations -= 1;
        skippedByCooldown = true;
        agentLogInfo("compact.cooldown_skip", {
          sessionId: session.id,
          remainingCooldown: compactCooldownIterations,
          decisionTokens: decisionTokensBeforeCompact,
        });
      }
      if (
        hooks &&
        !skipCompact &&
        !skippedByCooldown &&
        !useTurnLimit &&
        decisionTokensBeforeCompact >= compactTrigger
      ) {
        const preCompact = await hooks.run("PreCompact", {
          session_id: session.id,
          cwd: session.workspacePath,
          trigger: "auto",
          custom_instructions: "",
        });
        for (const msg of preCompact.systemMessages) {
          emit(onEvent, { type: "progress", text: msg });
        }
        if (preCompact.decision === "block" || preCompact.continue === false) {
          skipCompact = true;
        }
      }

      const compactResult = skipCompact || skippedByCooldown || useTurnLimit
        ? {
            compacted: false as const,
            estimatedTokens: useTurnLimit
              ? windowEstimateTokens
              : decisionTokensBeforeCompact,
          }
        : await strategy.maybeCompactBeforeIteration({
            session,
            client,
            createId,
            contextLimitTokens,
            compactTriggerRatio,
            iterationProtectRawIterationCount,
            iterationProtectTokenRatio,
            tools: iterationTools,
            windowEstimateTokens,
            prefixAndOverlayTokens,
            ...(userPromptCache ? { userPromptCache } : {}),
            ...(signal ? { signal } : {}),
            ...(onEvent ? { onEvent } : {}),
            ...(input.summarize ? { summarize: input.summarize } : {}),
          });

      if (compactResult.compacted) {
        compactCooldownIterations = 0;
        clearDisplayFlushTimer();
        pendingUserPromptTokens = 0;
        pendingStreamTokens = 0;
        streamTextBuf = "";
        streamToolBuf = "";
        streamReasoningBuf = "";
        if (hooks) {
          const latestCompactSummary = [...session.messages]
            .reverse()
            .flatMap((m) => m.parts)
            .find((p) => p.type === "context_compaction");
          const postCompact = await hooks.run("PostCompact", {
            session_id: session.id,
            cwd: session.workspacePath,
            trigger: "auto",
            compact_summary:
              latestCompactSummary && latestCompactSummary.type === "context_compaction"
                ? latestCompactSummary.summary
                : "",
          });
          for (const msg of postCompact.systemMessages) {
            emit(onEvent, { type: "progress", text: msg });
          }
        }
      } else if ("summarizeFailed" in compactResult && compactResult.summarizeFailed) {
        compactCooldownIterations = COMPACT_MERGE_FAIL_COOLDOWN_ITERATIONS;
      }

      if ("error" in compactResult && compactResult.error) {
        const cancelled =
          compactResult.error === "Cancelled" || signal?.aborted;
        emit(onEvent, {
          type: "error",
          message: compactResult.error,
        });
        if (!cancelled) {
          agentLogError("compact.error", {
            sessionId: session.id,
            message: compactResult.error,
            estimatedTokens: compactResult.estimatedTokens,
          });
        }
        return {
          ok: false,
          result: await finish(
            cancelled ? "cancelled" : "error",
            compactResult.error,
            cancelled ? "cancelled" : "error",
          ),
        };
      }

      const midSealed = sealOrphanToolCallsInSession(session, createId);
      if (midSealed > 0) {
        agentLogWarn("tool.orphan_tool_calls_sealed", {
          sessionId: session.id,
          sealed: midSealed,
          phase: "before_model_round",
        });
      }

      modelIterations += 1;
      turnModelIterations += 1;

      const transcriptUnchanged =
        !compactResult.compacted &&
        midSealed === 0 &&
        session.messages.length === transcriptLengthBefore &&
        session.messages.at(-1) === transcriptTailBefore;
      const conversationMessages = transcriptUnchanged
        ? preCompactConversation
        : strategy.buildModelMessages(windowSource(), effectiveWindowBuildConfig);
      let modelMessages = transcriptUnchanged
        ? preCompactMessages
        : assembleModelFacingMessages({
            systemPrefix,
            conversation: conversationMessages,
            phaseOverlay,
            phaseOverlaySections,
          });
      let activeTools: OpenAiToolDefinition[] = iterationTools;
      let demotedToolNames: string[] = [];
      let didHardTruncate = false;
      const preTruncateEstimate = transcriptUnchanged
        ? preCompactEstimate
        : estimateTokensForRequest(modelMessages, estimateTools);
      const planPin = latestUserOnly
        ? null
        : activePlanPinForHardTruncate(
            windowSource(),
            session.plan,
            messagesAfterModelWindowFloor(session.messages),
          );
      lastPreparedWindow = latestUserOnly
        ? null
        : {
            systemPrefix,
            conversation: conversationMessages,
            overlayMsgs,
            planPin,
            hostedTools,
            skipHardTruncate: prep.skipHardTruncate === true,
          };
      {
        const hardTargetBudget = Math.floor(
          contextLimitTokens * DEFAULT_HARD_TRUNCATE_RATIO,
        );
        // Decoupled from compactTriggerRatio so primary compaction always gets first
        // chance at compactTriggerRatio (including 0.7 / 0.8 / 0.85+) and hard-truncate
        // only fires when total decisionTokens still exceed the ceiling afterwards.
        const hardTruncateGate = Math.max(hardTargetBudget, compactTrigger);
        const { decisionTokens, source: decisionSource } = useTurnLimit || latestUserOnly
          ? { decisionTokens: preTruncateEstimate.decision, source: "estimate" as const }
          : resolveDecisionTokens(session.contextUsage, preTruncateEstimate.decision);
        const shouldHardTruncate =
          compactTrigger > hardTargetBudget
            ? decisionTokens >= hardTruncateGate
            : decisionTokens > hardTargetBudget;
        if (shouldHardTruncate && prep.skipHardTruncate !== true) {
          const providerScale =
            decisionSource === "provider" && preTruncateEstimate.decision > 0
              ? Math.min(2.5, Math.max(0.5, decisionTokens / preTruncateEstimate.decision))
              : 1;
          const localTotalBudget = Math.max(
            128,
            Math.floor(hardTargetBudget / providerScale),
          );
          const truncated = hardTruncateModelWindow({
            systemPrefix,
            conversation: conversationMessages,
            phaseOverlay: overlayMsgs,
            tools: iterationTools,
            hostedTools,
            planPin,
            totalBudgetTokens: localTotalBudget,
          });
          if (truncated.truncated) {
            modelMessages = truncated.messages;
            activeTools = truncated.tools;
            demotedToolNames = truncated.demotedToolNames;
            didHardTruncate = true;
            emit(onEvent, {
              type: "progress",
              text: "Context hard-truncated",
            });
            agentLogWarn("context.hard_truncate", {
              sessionId: session.id,
              iteration: modelIterations,
              decisionTokens,
              decisionSource,
              providerScale,
              beforeTokens: preTruncateEstimate.decision,
              finalTotalTokens: truncated.finalTotalTokens,
              keptTokens: truncated.keptTokens,
              budgetTokens: hardTargetBudget,
              localBudgetTokens: localTotalBudget,
              tiersApplied: truncated.tiersApplied,
              planPinLevel: truncated.planPinLevel,
              demotedToolCount: truncated.demotedToolNames.length,
              droppedMessageCount: truncated.droppedMessageCount,
              keptMessageCount: truncated.keptMessageCount,
              contextLimitTokens,
              afterCompact: compactResult.compacted,
            });
          }
        }
      }
      activeDemotedToolNames = new Set(demotedToolNames);

      const finalEstimateTools = [...activeTools, ...hostedTools];
      const tokenEstimate = didHardTruncate
        ? estimateTokensForRequest(modelMessages, finalEstimateTools)
        : preTruncateEstimate;
      const estimatedTokens = tokenEstimate.decision;

      if (!latestUserOnly && (compactResult.compacted || didHardTruncate)) {
        const { breakdown } = estimateTokensForRequest(modelMessages, finalEstimateTools, true);
        setEstimatedContextDisplay(session, onEvent, estimatedTokens, breakdown);
      }

      agentLogInfo("iteration.start", {
        sessionId: session.id,
        iteration: modelIterations,
        estimatedTokens,
        estimateRaw: tokenEstimate.raw,
        estimateMessages: tokenEstimate.messages,
        estimateTools: tokenEstimate.tools,
        lastKnownUsedTokens: session.contextUsage.usedTokens,
        lastKnownSource: session.contextUsage.source ?? null,
        displayUsedTokens: session.contextUsage.displayUsedTokens ?? null,
        messageCount: modelMessages.length,
      });

      return {
        ok: true,
        reasoningScope: effectiveWindowBuildConfig.reasoningScope,
        messages: modelMessages,
        tools: activeTools,
        ...(demotedToolNames.length > 0 ? { demotedToolNames } : {}),
        estimatedTokens,
        compacted: compactResult.compacted,
      };
    },

    async streamModelRound(roundInput: {
      llm: import("./types.js").TurnStreamLlm;
      messages: import("../../llm/types.js").OpenAiChatMessage[];
      tools: import("../../llm/types.js").OpenAiToolDefinition[];
      hostedTools?: JsonObject[];
      builtScope?: string;
      latestUserOnly?: boolean;
      standaloneToolReplay?: import("../../llm/types.js").StandaloneToolReplayConfig;
      progressText: string;
    }): Promise<ModelRoundResult> {
      const recovery = await reconcileResponsesRequests([roundInput.llm.client]);
      if (recovery) return { kind: recovery.status === "cancelled" ? "cancelled" : "error", result: recovery };
      touch(session, roundInput.progressText || "Waiting for model…");

      const assistant: AssistantMessage = {
        id: createId(),
        role: "assistant",
        createdAt: Date.now(),
        parts: [],
      };
      session.messages.push(assistant);
      touch(session);

      const toolCalls: ToolCallPart[] = [];
      let roundError: string | undefined;
      let streamDoneReason:
        | "completed"
        | "cancelled"
        | "paused"
        | "error"
        | undefined;
      let sawUsage = false;
      const announcedToolPrep = new Set<string>();
      const streamWriteReservations = new Map<
        string,
        { token: string; path: string; materialized: boolean }
      >();
      const streamWriteArgs = new Map<string, string>();
      let reasoningBuf = "";
      const thinkingBlocks: JsonObject[] = [];
      let sawReasoningDelta = false;
      let textLedRound = false;
      let reasoningStartedAt = 0;
      let reasoningLastAt = 0;
      let roundBillableTokens = 0;

      const chatOptions: StreamChatOptions = {
        messages: roundInput.messages,
        tools: roundInput.tools,
        ...(roundInput.hostedTools?.length ? { nativeTools: roundInput.hostedTools } : {}),
        meta: {
          sessionId: session.id,
          ...(input.parentSessionId ? { parentSessionId: input.parentSessionId } : {}),
          ...(input.subagentId ? { subagentId: input.subagentId } : {}),
          iteration: modelIterations,
          purpose: "chat",
        },
      };
      const roundInterruptSignal = interruptController?.signal;
      if (signal || roundInterruptSignal) {
        const roundSignal =
          signal && roundInterruptSignal
            ? AbortSignal.any([signal, roundInterruptSignal])
            : (signal ?? roundInterruptSignal);
        if (roundSignal) {
          chatOptions.signal = roundSignal;
        }
      }

      const activeLlm = roundInput.llm;
      const modelConfig = activeLlm.client;
      const roundStream = activeLlm.stream;
      const disableResponsesState = async (
        reason: "store_rejected" | "previous_response_id_rejected",
      ): Promise<void> => {
        if (modelConfig.responsesStateful !== true) return;
        modelConfig.responsesStateful = false;
        agentLogInfo("responses.stateful_disabled", {
          sessionId: session.id,
          model: modelConfig.model,
          reason,
        });
        try {
          await modelConfig.onResponsesStatefulDisabled?.(reason);
        } catch (error) {
          agentLogWarn("responses.stateful_disable_persist_failed", {
            sessionId: session.id,
            model: modelConfig.model,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      };
      let approvalsChanged = false;
      for (const message of roundInput.messages) {
        const state = message.responsesOutput;
        if (!state?.continuationInput || state.providerScope !== reasoningScopeForClient(modelConfig)) continue;
        let changed = false;
        const answers = state.continuationInput.map((answer) => {
          if (answer.type !== "mcp_approval_response" || answer.approve !== true) return answer;
          const approval = state.output.find((item) => item.type === "mcp_approval_request" && item.id === answer.approval_request_id);
          if (canApproveHostedMcp(approval, roundInput.hostedTools ?? [], state.output)) return answer;
          changed = true;
          return { ...answer, approve: false };
        });
        if (!changed) continue;
        message.responsesOutput = { ...state, continuationInput: answers };
        for (const source of session.messages) {
          for (const part of source.parts) {
            if (part.type === "model_response" && part.providerScope === state.providerScope && part.responseId === state.responseId) {
              part.continuationInput = answers;
            }
          }
        }
        approvalsChanged = true;
      }
      if (approvalsChanged) await input.checkpoint?.();
      const apiAdapter = dispatchLlmApi(modelConfig);
      const modelScope = reasoningScopeForClient(modelConfig);
      let currentRoundMessages = roundInput.messages;
      let currentRoundTools = roundInput.tools;
      let boundMessages = apiAdapter.messagesForBinding(
        currentRoundMessages,
        roundInput.builtScope,
        modelConfig,
      );
      chatOptions.messages = boundMessages;
      chatOptions.tools = currentRoundTools;
      let estimateTools = [...currentRoundTools, ...(roundInput.hostedTools ?? [])];
      let requestEstimate = estimateTokensForRequest(boundMessages, estimateTools, !roundInput.latestUserOnly);
      const axInflation = measureDesktopAxWireInflation(
        messagesAfterModelWindowFloor(session.messages),
        requestEstimate.decision,
      );
      if (axInflation.rawAxTables > 0) {
        recordContextInflationEvent({
          sessionId: session.id,
          ...axInflation,
        });
      }
      let nativeContext = apiAdapter.prepareServerContext(
        boundMessages,
        modelConfig,
        roundInput.standaloneToolReplay
          ? { standaloneToolReplay: roundInput.standaloneToolReplay }
          : undefined,
      );
      let recoveredInput = nativeContext && recoveredReasoningScopes.has(modelScope)
        ? responsesInputForClient(boundMessages, modelConfig, true, roundInput.standaloneToolReplay)
        : undefined;
      if (nativeContext) {
        chatOptions.responses = {
          input: recoveredInput ?? nativeContext.input,
          ...(!recoveredInput && nativeContext.previousResponseId ? { previousResponseId: nativeContext.previousResponseId } : {}),
          ...(roundInput.standaloneToolReplay ? { standaloneToolReplay: roundInput.standaloneToolReplay } : {}),
        };
      }
      let nativePart: ModelResponsePart | undefined;
      let beforeRequestPart: ModelResponsePart | undefined;
      let restoredUnsubmittedRequest = false;
      let rejectedReplayBlocked = false;
      let sealBaseInput = recoveredInput ?? nativeContext?.fullInput;

      streamTextBuf = "";
      streamToolBuf = "";
      streamReasoningBuf = "";
      pendingStreamTokens = 0;

      const roundStartedAt = Date.now();
      const roundEvents = async function* (): AsyncGenerator<StreamEvent> {
        try {
          let requestOptions = chatOptions;
          let fullRequestInput = sealBaseInput;
          let cursorFallbackUsed = false;
          const accumulated: JsonObject[] = [];
          for (let approvalRound = 0; ; approvalRound += 1) {
            let currentOutput: JsonObject[] = [];
            let finalState: Extract<StreamEvent, { type: "response_state" }> | undefined;
            let terminal: Extract<StreamEvent, { type: "done" }> | undefined;
            let rejectedCursor: string | undefined;
            let rejectedStore = false;
            let rejectedReasoningReplay = false;
            let rejectionError: Extract<StreamEvent, { type: "error" }> | undefined;
            let acceptedResponse = false;
            for await (const event of roundStream(modelConfig, requestOptions)) {
              if (event.type === "response_state") {
                if (event.rejectedPreviousResponseId === requestOptions.responses?.previousResponseId
                  && event.rejectedPreviousResponseId) {
                  rejectedCursor = event.rejectedPreviousResponseId;
                  rejectedReplayBlocked = !fullRequestInput || !canReplayResponsesInput(fullRequestInput);
                  await disableResponsesState("previous_response_id_rejected");
                }
                if (event.rejectedStore === true) {
                  rejectedStore = true;
                  rejectedReplayBlocked = !fullRequestInput || !canReplayResponsesInput(fullRequestInput);
                  await disableResponsesState("store_rejected");
                }
                if (event.rejectedReasoningReplay) rejectedReasoningReplay = true;
                if (event.responseId) acceptedResponse = true;
                finalState = event;
                if (event.output) currentOutput = event.output;
                yield { ...event,
                  ...(event.status === "submitting" && !event.requestSafety
                    ? { requestSafety: classifyResponsesRequestSafety(requestOptions.nativeTools, requestOptions.responses?.input) } : {}),
                  ...(event.output ? { output: [...accumulated, ...event.output] } : {}) };
              } else if (event.type === "error" && (rejectedCursor || rejectedStore || rejectedReasoningReplay)) {
                rejectionError = event;
              } else if (event.type === "done") terminal = event;
              else yield event;
            }
            if (rejectedCursor || rejectedStore) {
              if (!cursorFallbackUsed && !acceptedResponse && terminal?.reason === "error"
                && !chatOptions.signal?.aborted) {
                cursorFallbackUsed = true;
                if (rejectedReplayBlocked || !fullRequestInput) {
                  const scope = reasoningScopeForClient(modelConfig);
                  fullRequestInput = responsesInputForClient(currentRoundMessages.map((message) => {
                    if (message.responsesOutput?.providerScope !== scope) return message;
                    const { responsesOutput: _native, ...visible } = message;
                    return visible;
                  }), modelConfig, false, roundInput.standaloneToolReplay);
                  sealBaseInput = fullRequestInput;
                  accumulated.length = 0;
                }
                if (rejectedStore) {
                  agentLogInfo("responses.store_fallback", {
                    sessionId: session.id,
                    replayBlocked: rejectedReplayBlocked === true,
                  });
                } else {
                  agentLogInfo("responses.cursor_fallback", {
                    sessionId: session.id,
                    responseId: rejectedCursor,
                    replayBlocked: rejectedReplayBlocked === true,
                  });
                }
                requestOptions = { ...requestOptions, responses: { input: fullRequestInput, noRetry: true } };
                continue;
              }
              yield rejectionError ?? { type: "error", message: "The saved server context is unavailable." };
              if (terminal) yield terminal;
              break;
            }
            if (rejectedReasoningReplay) {
              if (!recoveredReasoningScopes.has(modelScope) && nativeContext && !acceptedResponse &&
                  terminal?.reason === "error" && !chatOptions.signal?.aborted &&
                  !requestOptions.responses?.previousResponseId && !accumulated.length) {
                const repaired = responsesInputForClient(
                  boundMessages,
                  modelConfig,
                  true,
                  roundInput.standaloneToolReplay,
                );
                if (JSON.stringify(repaired) !== JSON.stringify(fullRequestInput)) {
                  recoveredReasoningScopes.add(modelScope);
                  fullRequestInput = sealBaseInput = repaired;
                  requestOptions = { ...requestOptions, responses: { input: repaired, noRetry: true } };
                  agentLogInfo("responses.reasoning_replay_fallback", { sessionId: session.id, iteration: modelIterations });
                  continue;
                }
              }
              if (rejectionError) yield rejectionError;
              if (terminal) yield terminal;
              break;
            }
            const approvals = currentOutput.filter((item) => item.type === "mcp_approval_request" && typeof item.id === "string");
            if (!nativeContext || terminal?.reason !== "completed" || !approvals.length) {
              if (terminal) yield terminal;
              break;
            }
            if (approvalRound >= 8) throw new Error("Too many consecutive hosted MCP approval requests");
            const answers: JsonObject[] = [];
            try {
              for (const approval of approvals) {
                chatOptions.signal?.throwIfAborted();
                let toolArguments: JsonObject = {};
                try {
                  const parsed = typeof approval.arguments === "string" ? JSON.parse(approval.arguments) : approval.arguments;
                  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) toolArguments = parsed;
                } catch { toolArguments = { arguments: String(approval.arguments ?? "") }; }
                const approve = canApproveHostedMcp(approval, roundInput.hostedTools ?? [], [...accumulated, ...currentOutput])
                  && gate.headless !== true && typeof gate.requestConfirmation === "function"
                  ? await abortable(gate.requestConfirmation({ toolName: `MCP ${String(approval.server_label ?? "")}/${String(approval.name ?? "tool")}`,
                      arguments: toolArguments }), chatOptions.signal) : false;
                chatOptions.signal?.throwIfAborted();
                answers.push({ type: "mcp_approval_response", approval_request_id: approval.id!, approve });
              }
            } catch (error) {
              if (nativePart && chatOptions.signal?.aborted) {
                nativePart.continuationInput = approvals.map((approval): JsonObject => (
                  { type: "mcp_approval_response", approval_request_id: approval.id!, approve: false }));
                await input.checkpoint?.();
              }
              throw error;
            }
            if (currentOutput.some((item) => item.type === "function_call")) {
              if (nativePart) { nativePart.continuationInput = answers; await input.checkpoint?.(); }
              if (terminal) yield terminal;
              break;
            }
            accumulated.push(...currentOutput, ...answers);
            if (nativePart) { nativePart.continuationInput = answers; await input.checkpoint?.(); }
            fullRequestInput = [...(sealBaseInput ?? nativeContext.fullInput), ...accumulated];
            requestOptions = { ...chatOptions, responses: !cursorFallbackUsed && !recoveredReasoningScopes.has(modelScope) && finalState?.stored && finalState.responseId
              ? { input: answers, previousResponseId: finalState.responseId }
              : { input: fullRequestInput, ...(cursorFallbackUsed ? { noRetry: true } : {}) } };
          }
        } catch (err) {
          if (!chatOptions.signal?.aborted) throw err;
          yield { type: "done", reason: "cancelled" };
        }
      };

      let emittedAnyOutput = false;
      let sawAcceptedServerResponse = false;
      let deferredCapacityError: Extract<StreamEvent, { type: "error" }> | undefined;

      for (let gatewayAttempt = 0; gatewayAttempt < 2; gatewayAttempt += 1) {
        deferredCapacityError = undefined;
        for await (const event of roundEvents()) {
        if (event.type === "response_state") {
          if (event.responseId) sawAcceptedServerResponse = true;
          if (event.status === "submitting") {
            restoredUnsubmittedRequest = false;
            beforeRequestPart = nativePart?.status === "completed" ? structuredClone(nativePart) : undefined;
          }
          if (event.status === "not_submitted" && nativePart && beforeRequestPart) {
            const index = assistant.parts.indexOf(nativePart);
            nativePart = beforeRequestPart;
            assistant.parts[index] = nativePart;
            restoredUnsubmittedRequest = true;
            touch(session);
            await input.checkpoint?.();
            emit(onEvent, { type: "response_state", responseId: nativePart.responseId, status: nativePart.status,
              stored: nativePart.stored, messageId: assistant.id });
            continue;
          }
          if (event.rejectedPreviousResponseId) {
            const scope = reasoningScopeForClient(modelConfig);
            for (const message of session.messages) {
              for (const part of message.parts) {
                if (part.type !== "model_response" || part.providerScope !== scope) continue;
                part.stored = false;
                if (part.resumeFrom) part.resumeFrom.stored = false;
                if (rejectedReplayBlocked && part !== nativePart) {
                  if (part.status === "completed") part.contextReplayBlocked = true;
                  if (part.resumeFrom) part.resumeFrom.contextReplayBlocked = true;
                }
              }
            }
            for (const message of currentRoundMessages) {
              if (message.responsesOutput?.providerScope === scope) message.responsesOutput.stored = false;
            }
          }
          if (!nativePart) {
            nativePart = { type: "model_response", providerScope: modelScope,
              responseId: event.responseId, status: event.status, stored: event.stored === true, output: [],
              ...(modelConfig.disableReasoning || modelConfig.reasoningEffort === "off" ? { reasoningDisabled: true } : {}),
              model: modelConfig.model, hostedEffects: Boolean(roundInput.hostedTools?.length) };
            assistant.parts.push(nativePart);
          }
          nativePart.responseId = event.responseId;
          nativePart.status = event.status;
          if (event.requestSafety) {
            nativePart.requestSafety = event.requestSafety;
            nativePart.hostedEffects = event.requestSafety === "effects_possible";
          }
          if (event.rejectedPreviousResponseId) nativePart.stored = false;
          else if (event.stored !== undefined) nativePart.stored = event.stored;
          if (event.status === "submitting" && beforeRequestPart) {
            const { type: _type, resumeFrom: _prior, ...prior } = beforeRequestPart;
            nativePart.resumeFrom = prior;
          }
          if (event.output) {
            emittedAnyOutput = true;
            nativePart.output = event.output;
            delete nativePart.continuationInput;
            delete nativePart.resumeFrom;
          }
          sealResponsesContext(nativePart, sealBaseInput);
          touch(session);
          await input.checkpoint?.();
          emit(onEvent, { type: "response_state", responseId: event.responseId, status: event.status,
            stored: nativePart.stored, messageId: assistant.id });
          continue;
        }
        if (event.type === "hosted_tool") {
          emittedAnyOutput = true;
          upsertHostedTool(assistant, { id: event.id, name: event.name, status: event.status,
            ...(event.item ? { item: event.item } : {}) });
          touch(session);
          await input.checkpoint?.();
          emit(onEvent, { ...event, messageId: assistant.id });
          continue;
        }
        if (event.type === "text_delta") {
          emittedAnyOutput = true;
          const hadTextPart = assistant.parts.some((p) => p.type === "text");
          const textPart = ensureTextPart(assistant.parts);
          if (!hadTextPart && !sawReasoningDelta) textLedRound = true;
          textPart.text += event.text;
          streamTextBuf += event.text;
          touch(session);
          emit(onEvent, { ...event, messageId: assistant.id });
          refreshContextDisplay();
          continue;
        }

        if (event.type === "reasoning_delta") {
          emittedAnyOutput = true;
          const now = Date.now();
          sawReasoningDelta = true;
          if (!reasoningStartedAt) reasoningStartedAt = now;
          reasoningLastAt = now;
          reasoningBuf += event.text;
          streamReasoningBuf += event.text;
          touch(session);
          emit(onEvent, { ...event, messageId: assistant.id });
          refreshContextDisplay();
          continue;
        }

        if (event.type === "thinking_block") {
          emittedAnyOutput = true;
          thinkingBlocks.push(event.block);
          continue;
        }

        if (event.type === "tool_call") {
          emittedAnyOutput = true;
          if (FILE_WRITE_TOOL_NAMES.has(event.name)) {
            const finalPath =
              extractPartialPath(event.argumentsRaw ?? "") ??
              (typeof event.arguments?.path === "string" &&
              event.arguments.path.trim().startsWith("/")
                ? event.arguments.path.trim()
                : null);
            if (finalPath) {
              for (const [key, rec] of [...streamWriteReservations]) {
                if (rec.materialized || rec.path !== finalPath) continue;
                const realToken = fileLockToken(session.id, event.id);
                if (key !== event.id) {
                  rekeyStreamingReservation(rec.path, rec.token, realToken);
                  streamWriteReservations.delete(key);
                }
                streamWriteReservations.set(event.id, {
                  token: realToken,
                  path: rec.path,
                  materialized: true,
                });
                break;
              }
            }
          }
          const part: ToolCallPart = {
            type: "tool_call",
            id: event.id,
            name: event.name,
            status: "pending",
            arguments: event.arguments,
            argumentsRaw: event.argumentsRaw,
            ...(typeof event.argumentsError === "string"
              ? { argumentsError: event.argumentsError }
              : {}),
            ...(typeof event.thoughtSignature === "string" &&
            event.thoughtSignature.length > 0
              ? {
                  thoughtSignature: event.thoughtSignature,
                  thoughtSignatureScope: modelScope,
                }
              : {}),
          };
          assistant.parts.push(part);
          toolCalls.push(part);
          touch(session);
          emit(onEvent, { ...event, messageId: assistant.id });
          continue;
        }

        if (event.type === "tool_call_delta") {
          if (event.argumentsRawDelta) {
            streamToolBuf += event.argumentsRawDelta;
            const streamKey = event.id;
            const streamName =
              typeof event.name === "string" ? event.name.trim() : "";
            if (streamKey) {
              const next =
                (streamWriteArgs.get(streamKey) ?? "") +
                event.argumentsRawDelta;
              streamWriteArgs.set(streamKey, next);
              if (streamName && FILE_WRITE_TOOL_NAMES.has(streamName)) {
                const partial = extractPartialPath(next);
                if (partial) {
                  for (const [otherKey, rec] of [...streamWriteReservations]) {
                    if (
                      rec.path === partial &&
                      otherKey !== streamKey &&
                      !rec.materialized
                    ) {
                      const rekeyedToken = fileLockToken(session.id, streamKey);
                      rekeyStreamingReservation(
                        rec.path,
                        rec.token,
                        rekeyedToken,
                      );
                      streamWriteReservations.delete(otherKey);
                      streamWriteReservations.set(streamKey, {
                        ...rec,
                        token: rekeyedToken,
                      });
                    }
                  }
                  if (!streamWriteReservations.has(streamKey)) {
                    const token = fileLockToken(session.id, streamKey);
                    reserveStreamingWrite(partial, token);
                    streamWriteReservations.set(streamKey, {
                      token,
                      path: partial,
                      materialized: false,
                    });
                  }
                }
              }
            }
          }
          if (typeof event.name === "string" && event.name.length > 0) {
            streamToolBuf += event.name;
          }
          emit(onEvent, { ...event, messageId: assistant.id });
          const toolName =
            typeof event.name === "string" ? event.name.trim() : "";
          const prepKey = event.id || toolName;
          if (toolName && prepKey && !announcedToolPrep.has(prepKey)) {
            announcedToolPrep.add(prepKey);
            const text = toolPreparingProgressText(toolName);
            touch(session, text);
            emit(onEvent, { type: "progress", text, toolName });
          }
          refreshContextDisplay();
          continue;
        }

        if (event.type === "usage") {
          const applied = roundInput.latestUserOnly || applyUsageToSession(
            session,
            event,
            requestEstimate.decision,
            onEvent,
            requestEstimate.breakdown,
          );
          sawUsage ||= applied;
          if (applied) {
            clearDisplayFlushTimer();
            pendingUserPromptTokens = 0;
            pendingStreamTokens = 0;
            streamTextBuf = "";
            streamToolBuf = "";
            streamReasoningBuf = "";
            lastDisplayEmitAt = Date.now();
            const total =
              typeof event.totalTokens === "number" && event.totalTokens > 0
                ? event.totalTokens
                : (typeof event.promptTokens === "number"
                    ? event.promptTokens
                    : 0) +
                  (typeof event.completionTokens === "number"
                    ? event.completionTokens
                    : 0);
            if (total > 0) {
              roundBillableTokens = total;
            }
          }
          emit(onEvent, { ...event, contextDisplayHandled: true });
          continue;
        }

        if (event.type === "status" || event.type === "progress") {
          if (event.type === "progress") {
            touch(session, event.text);
          }
          emit(onEvent, event);
          continue;
        }

        if (event.type === "error") {
          roundError = event.message;
          const canRetryCapacity =
            gatewayAttempt === 0 &&
            !emittedAnyOutput &&
            !sawAcceptedServerResponse &&
            !roundInput.latestUserOnly &&
            !signal?.aborted &&
            !roundInterruptSignal?.aborted &&
            isContextCapacityError(event.message) &&
            lastPreparedWindow !== null &&
            !lastPreparedWindow.skipHardTruncate;
          if (canRetryCapacity) {
            deferredCapacityError = event;
          } else if (!roundInterruptSignal?.aborted || signal?.aborted) {
            emit(onEvent, event);
          }
          continue;
        }

        if (event.type === "done") {
          streamDoneReason = event.reason;
          continue;
        }
        }

        if (
          gatewayAttempt === 0 &&
          deferredCapacityError &&
          !emittedAnyOutput &&
          !sawAcceptedServerResponse &&
          !signal?.aborted &&
          !roundInterruptSignal?.aborted &&
          lastPreparedWindow &&
          !lastPreparedWindow.skipHardTruncate
        ) {
          const parsedLimit = parseGatewayContextLimitFromError(deferredCapacityError.message);
          const byGatewayLimit =
            parsedLimit !== null
              ? Math.floor(parsedLimit * DEFAULT_HARD_TRUNCATE_RATIO)
              : Number.POSITIVE_INFINITY;
          const byCurrentRequest = Math.floor(
            requestEstimate.decision * GATEWAY_OVERFLOW_FALLBACK_SHRINK_RATIO,
          );
          const emergencyBudget = Math.max(256, Math.min(byGatewayLimit, byCurrentRequest));
          const emergency = hardTruncateModelWindow({
            systemPrefix: lastPreparedWindow.systemPrefix,
            conversation: lastPreparedWindow.conversation,
            phaseOverlay: lastPreparedWindow.overlayMsgs,
            tools: currentRoundTools,
            hostedTools: roundInput.hostedTools ?? lastPreparedWindow.hostedTools,
            planPin: lastPreparedWindow.planPin,
            totalBudgetTokens: emergencyBudget,
          });
          if (emergency.finalTotalTokens < requestEstimate.decision) {
            if (nativePart && !nativePart.responseId) {
              const partIdx = assistant.parts.indexOf(nativePart);
              if (partIdx >= 0) assistant.parts.splice(partIdx, 1);
              nativePart = undefined;
            }
            const beforeRetryTokens = requestEstimate.decision;
            currentRoundMessages = emergency.messages;
            currentRoundTools = emergency.tools;
            activeDemotedToolNames = new Set(emergency.demotedToolNames);
            boundMessages = apiAdapter.messagesForBinding(
              currentRoundMessages,
              roundInput.builtScope,
              modelConfig,
            );
            chatOptions.messages = boundMessages;
            chatOptions.tools = currentRoundTools;
            estimateTools = [...currentRoundTools, ...(roundInput.hostedTools ?? [])];
            requestEstimate = estimateTokensForRequest(boundMessages, estimateTools, !roundInput.latestUserOnly);
            nativeContext = apiAdapter.prepareServerContext(
              boundMessages,
              modelConfig,
              roundInput.standaloneToolReplay
                ? { standaloneToolReplay: roundInput.standaloneToolReplay }
                : undefined,
            );
            recoveredInput = nativeContext && recoveredReasoningScopes.has(modelScope)
              ? responsesInputForClient(boundMessages, modelConfig, true, roundInput.standaloneToolReplay)
              : undefined;
            if (nativeContext) {
              chatOptions.responses = {
                input: recoveredInput ?? nativeContext.input,
                ...(!recoveredInput && nativeContext.previousResponseId
                  ? { previousResponseId: nativeContext.previousResponseId }
                  : {}),
                ...(roundInput.standaloneToolReplay
                  ? { standaloneToolReplay: roundInput.standaloneToolReplay }
                  : {}),
              };
            } else {
              delete chatOptions.responses;
            }
            sealBaseInput = recoveredInput ?? nativeContext?.fullInput;
            roundError = undefined;
            streamDoneReason = undefined;
            sawUsage = false;
            setEstimatedContextDisplay(
              session,
              onEvent,
              requestEstimate.decision,
              requestEstimate.breakdown,
            );
            emit(onEvent, {
              type: "progress",
              text: "Context exceeded gateway limit — compacting and retrying…",
            });
            agentLogWarn("context.gateway_overflow_retry", {
              sessionId: session.id,
              iteration: modelIterations,
              gatewayError: deferredCapacityError.message,
              parsedGatewayLimit: parsedLimit,
              emergencyBudget,
              beforeTokens: beforeRetryTokens,
              afterTokens: requestEstimate.decision,
              tiersApplied: emergency.tiersApplied,
              demotedToolCount: emergency.demotedToolNames.length,
            });
            continue;
          }
          if (!roundInterruptSignal?.aborted || signal?.aborted) {
            emit(onEvent, deferredCapacityError);
          }
        }
        break;
      }

      for (const [key, rec] of [...streamWriteReservations]) {
        if (!rec.materialized) {
          releaseStreamingReservation(rec.path, rec.token);
          streamWriteReservations.delete(key);
        }
      }
      streamWriteArgs.clear();

      if (!sawUsage && !roundInput.latestUserOnly) {
        if (session.contextUsage.source !== "provider") {
          clearDisplayFlushTimer();
          pendingUserPromptTokens = 0;
          pendingStreamTokens = 0;
          streamTextBuf = "";
          streamToolBuf = "";
          streamReasoningBuf = "";
          setEstimatedContextDisplay(session, onEvent, requestEstimate.decision, requestEstimate.breakdown);
          touch(session);
        } else {
          refreshContextDisplay(true);
        }
      }

      if (nativePart?.output.length) {
        if (!restoredUnsubmittedRequest && nativePart.status === "completed" && (roundError || streamDoneReason === "error")) {
          nativePart.status = "invalid";
          delete nativePart.contextHash;
          delete nativePart.contextLength;
        }
        applyResponsesOutput(assistant, nativePart.output);
        touch(session);
        await input.checkpoint?.();
      }
      const interruptedActivities = sealHostedToolProgress(assistant);
      if (interruptedActivities.length) {
        touch(session);
        await input.checkpoint?.();
        for (const activity of interruptedActivities) {
          emit(onEvent, { ...activity, messageId: assistant.id });
        }
      }
      const textPart = assistant.parts.find(
        (p): p is TextPart => p.type === "text",
      );
      if (reasoningBuf.trim() || thinkingBlocks.length > 0 || toolCalls.length > 0) {
        const durationMs =
          reasoningStartedAt > 0
            ? Math.max(0, (reasoningLastAt || Date.now()) - reasoningStartedAt)
            : undefined;
        const tokenCount = reasoningBuf
          ? estimateTokensFromText(reasoningBuf)
          : 0;
        const reasoningPart: {
          type: "reasoning";
          text: string;
          providerScope: string;
          durationMs?: number;
          tokenCount?: number;
          thinkingBlocks?: JsonObject[];
        } = {
          type: "reasoning",
          text: reasoningBuf,
          providerScope: reasoningScopeForClient(modelConfig),
        };
        if (durationMs !== undefined) reasoningPart.durationMs = durationMs;
        if (tokenCount > 0) reasoningPart.tokenCount = tokenCount;
        if (thinkingBlocks.length > 0) reasoningPart.thinkingBlocks = [...thinkingBlocks];
        const firstToolIdx = assistant.parts.findIndex(
          (p) => p.type === "tool_call",
        );
        const textIdx = textLedRound
          ? -1
          : assistant.parts.findIndex((p) => p.type === "text");
        const insertAt =
          textIdx >= 0 && (firstToolIdx < 0 || textIdx < firstToolIdx)
            ? textIdx
            : firstToolIdx;
        if (insertAt >= 0) {
          assistant.parts.splice(insertAt, 0, reasoningPart);
        } else {
          assistant.parts.push(reasoningPart);
        }
        if (reasoningBuf.trim()) {
          console.warn(
            `[agent] reasoning (iteration ${modelIterations}, ${reasoningBuf.length} chars):\n` +
              truncateForLog(reasoningBuf, 2_000),
          );
        }
      }
      agentLogInfo("iteration.end", {
        sessionId: session.id,
        iteration: modelIterations,
        durationMs: Date.now() - roundStartedAt,
        textChars: textPart?.text.length ?? 0,
        reasoningChars: reasoningBuf.length,
        ...(reasoningBuf
          ? { reasoningPreview: truncateForLog(reasoningBuf, 8_000) }
          : {}),
        toolCallCount: toolCalls.length,
        toolNames: toolCalls.map((c) => c.name),
        streamDoneReason: streamDoneReason ?? null,
        ...(roundError ? { error: roundError } : {}),
        usedTokens: session.contextUsage.usedTokens,
      });

      if (roundBillableTokens > 0) {
        turnBillableTokens += roundBillableTokens;
      }

      if (signal?.aborted || roundInterruptSignal?.aborted || streamDoneReason === "cancelled") {
        if (
          roundInterruptSignal?.aborted === true &&
          signal?.aborted !== true
        ) {
          if (textPart) {
            if (textPart.text.trim()) {
              textPart.text += "\n\n(interrupted)";
            } else {
              const textIdx = assistant.parts.indexOf(textPart);
              if (textIdx >= 0) assistant.parts.splice(textIdx, 1);
            }
          }
          const sealed = sealToolCallsWithCancelledResults(
            session,
            createId,
            toolCalls,
            "Interrupted by user message — not executed",
            assistant.id,
          );
          for (const call of sealed) {
            emit(onEvent, {
              type: "tool_finished", id: call.id, name: call.name,
              messageId: assistant.id,
            });
          }
          for (const rec of streamWriteReservations.values()) {
            if (rec.materialized) {
              releaseStreamingReservation(rec.path, rec.token);
            }
          }
          streamWriteReservations.clear();
          if (assistant.parts.length === 0 && sealed.length === 0) {
            session.messages.pop();
          }
          agentLogInfo("turn.round_interrupted", {
            sessionId: session.id,
            iteration: modelIterations,
            sealedToolCalls: sealed.length,
            textChars: textPart?.text.length ?? 0,
          });
          emit(onEvent, {
            type: "round_interrupted",
            messageId: assistant.id,
          });
          emit(onEvent, {
            type: "progress",
            text: "Interrupted — applying your message…",
          });
          return {
            kind: "interrupted",
            assistant,
            reasoningBuf,
            roundBillableTokens,
            sealedToolCalls: sealed.length,
          };
        }
        return {
          kind: "cancelled",
          result: await finish("cancelled", "Cancelled", "cancelled"),
        };
      }

      if (roundError || streamDoneReason === "error") {
        const errText = roundError ?? "Model error";
        return {
          kind: "error",
          result: await finish("error", errText, "error"),
        };
      }

      return {
        kind: "ok",
        assistant,
        toolCalls,
        ...(textPart ? { textPart } : {}),
        reasoningBuf,
        roundBillableTokens,
      };
    },

    async runToolsPhase(
      assistant: AssistantMessage,
      toolCalls: ToolCallPart[],
      options?: {
        disabledTools?: string[];
        allowedTools?: string[];
        extra?: Record<string, unknown>;
      },
    ): Promise<ToolsPhaseResult> {
      const phaseDisabledTools =
        options?.disabledTools && options.disabledTools.length > 0
          ? options.disabledTools
          : undefined;
      const allowedTools =
        options?.allowedTools && options.allowedTools.length > 0
          ? options.allowedTools
          : undefined;
      if (ownsTurnCheckpoint && turnCheckpointRecorder) {
        const anchor = resolveCurrentTurnAnchorId(assistant.id);
        if (anchor) turnCheckpointRecorder.setAnchorMessageId(anchor);
      }
      const baseBridgeScope: ToolBridgeScope | undefined = isSubagentTurn
        ? bridgeScopeForSubagent(input.subagentRoleKind ?? "general")
        : undefined;
      const effectiveBridgeScope: ToolBridgeScope | undefined =
        activeDemotedToolNames.size > 0
          ? {
              ...(baseBridgeScope ?? {}),
              extraDeferred: new Set(activeDemotedToolNames),
            }
          : baseBridgeScope;
      const toolsResult = await runTools({
        session,
        assistantMessageId: assistant.id,
        toolCalls,
        ...(turnCheckpointRecorder ? { turnCheckpoint: turnCheckpointRecorder } : {}),
        ...(input.additionalTools ? { additionalTools: input.additionalTools } : {}),
        gate,
        createId,
        ...(input.checkpoint ? { checkpoint: input.checkpoint } : {}),
        applySessionPatch: applySessionPatchToSession,
        ...(phaseDisabledTools ? { phaseDisabledTools } : {}),
        ...(allowedTools ? { allowedTools } : {}),
        toolContextExtra: { skillActor: defaultSkillActor, ...(options?.extra ?? {}) },
        ...(signal ? { signal } : {}),
        ...(interruptController
          ? { interruptSignal: interruptController.signal }
          : {}),
        ...(onEvent ? { onEvent } : {}),
        ...(input.getVisionClient
          ? { getVisionClient: input.getVisionClient }
          : {}),
        ...(input.getImageGenClient
          ? { getImageGenClient: input.getImageGenClient }
          : {}),
        ...(input.uploadImageGenInput
          ? { uploadImageGenInput: input.uploadImageGenInput }
          : {}),
        ...(hooks ? { hooks } : {}),
        ...(subagentManager ? { subagents: subagentManager.asHost() } : {}),
        ...(input.parentSessionId
          ? { parentSessionId: input.parentSessionId }
          : {}),
        ...(input.subagentId ? { subagentId: input.subagentId } : {}),
        ...(effectiveBridgeScope ? { bridgeScope: effectiveBridgeScope } : {}),
        ...(input.listAgentSessions
          ? { listAgentSessions: input.listAgentSessions }
          : {}),
        ...(input.listSessionHistory
          ? { listSessionHistory: input.listSessionHistory }
          : {}),
        ...(input.listWorkspaces
          ? { listWorkspaces: input.listWorkspaces }
          : {}),
        ...(input.fsmGraphLibrary
          ? { fsmGraphLibrary: input.fsmGraphLibrary }
          : {}),
          ...(input.loops ? { loops: input.loops } : {}),
        ...(input.backgroundTasks ? { backgroundTasks: input.backgroundTasks } : {}),
        ...(input.browser ? { browser: input.browser } : {}),
        ...(input.notify ? { notify: input.notify } : {}),
        ...(!isSubagentTurn
          ? {
              resetModelIterations: () => {
                if (unlimitedTurnBudgets) return;
                const previous = modelIterations;
                modelIterations = 0;
                agentLogInfo("turn.budget_reset_ask_user", {
                  sessionId: session.id,
                  previousModelIterations: previous,
                });
              },
            }
          : {}),
      });

      sweepTurnFileLocks(session.id);

      const toolBatchError = toolsResult.persistenceError ?? toolsResult.processingError;
      if (toolBatchError) {
        return {
          kind: "error",
          result: await finish("error", toolBatchError, "error"),
        };
      }

      if (toolsResult.cancelled || signal?.aborted) {
        return {
          kind: "cancelled",
          result: await finish("cancelled", "Cancelled", "cancelled"),
        };
      }

      if (toolsResult.hookStopReason) {
        return {
          kind: "cancelled",
          result: await finish("idle", toolsResult.hookStopReason, "completed"),
        };
      }

      toolFailureCount += toolsResult.toolFailureCount;
      const writeActor = options?.extra?.skillActor ?? defaultSkillActor;
      for (const r of toolsResult.receipts ?? []) {
        const facts = r.receipt;
        if (r.returnCode !== 0 || facts?.kind !== SKILL_WRITE_RECEIPT_KIND) continue;
        agentLogInfo(writeActor === "reflector" ? "skill.reflect.decision" : "skill.write", {
          sessionId: session.id,
          actor: writeActor,
          decision: facts.action,
          skillIds: facts.skillIds,
          ...(facts.reason ? { reason: facts.reason } : {}),
          ...(facts.proposalId ? { proposalId: facts.proposalId } : {}),
        });
      }
      if (writeActor !== "reflector") {
        const tallied = tallySkillToolReceipts(toolOutcomes, toolsResult.receipts);
        if (!isSubagentTurn) {
          for (const read of tallied.reads) {
            recordSkillRead({
              skillId: read.skillId,
              skillName: read.skillName,
              ...(read.revision !== undefined ? { skillRevision: read.revision } : {}),
              sessionId: usageSessionId,
              counters: outcomeCounters(),
            });
          }
          for (const rt of tallied.routines) {
            const rtRowId = recordSkillRoutineRun({
              skillId: rt.skillId,
              skillName: rt.skillName,
              ...(rt.revision !== undefined ? { skillRevision: rt.revision } : {}),
              sessionId: usageSessionId,
              verdict: rt.verdict,
              ...(rt.diagnosis ? { diagnosis: rt.diagnosis } : {}),
            });
            if (rtRowId && rt.verdict !== "excluded") {
              routineUsageIds.push(rtRowId);
            }
          }
        }
      }

      return {
        kind: "ok",
        cancelled: false,
        toolFailureCount: toolsResult.toolFailureCount,
        routeEvents: toolsResult.routeEvents,
        ...(toolsResult.receipts ? { receipts: toolsResult.receipts } : {}),
      };
    },

    appendSyntheticToolRound(roundInput: {
      toolCalls: ToolCallPart[];
      progressText?: string;
    }): AssistantMessage {
      const assistant: AssistantMessage = {
        id: createId(),
        role: "assistant",
        createdAt: Date.now(),
        ...(roundInput.toolCalls[0] ? { toolCallId: roundInput.toolCalls[0].id } : {}),
        parts: [{ type: "reasoning", text: "" }, ...roundInput.toolCalls],
      };
      session.messages.push(assistant);
      touch(session, roundInput.progressText);
      for (const call of roundInput.toolCalls) {
        emit(onEvent, {
          type: "tool_call",
          id: call.id,
          name: call.name,
          arguments: call.arguments,
          argumentsRaw: call.argumentsRaw,
          messageId: assistant.id,
        });
      }
      return assistant;
    },

    async awaitSubagentBatches(options?: {
      waitIfIncomplete?: boolean;
    }): Promise<AwaitSubagentResult> {
      let injectedAny = false;
      if (subagentManager) {
        subagentManager.sealOpenBatches();
        if (options?.waitIfIncomplete && subagentManager.hasIncompleteBatches()) {
          emit(onEvent, {
            type: "progress",
            text: "Waiting for subagents…",
          });
          touch(session, "Waiting for subagents…");
          try {
            await subagentManager.waitForIncompleteBatches(signal);
          } catch {
            return "cancelled";
          }
          if (signal?.aborted) {
            return "cancelled";
          }
        }
        const pending = subagentManager.drainInbox();
        if (pending.length > 0) {
          injectSubagentBatchResults({
            sessionMessages: session.messages,
            batches: pending,
            createId,
          });
          touch(session);
          injectedAny = true;
        }
      }
      if (!isSubagentTurn) {
        const bgEvents = input.takePendingBackgroundTaskEvents?.() ?? [];
        if (bgEvents.length > 0) {
          session.messages.push({
            id: createId(),
            role: "user",
            createdAt: Date.now(),
            parts: createBackgroundTaskEventParts(bgEvents),
          });
          touch(session);
          emit(onEvent, { type: "transcript_changed" });
          injectedAny = true;
        }
        const pluginCallbacks = input.takePendingPluginCallbacks?.() ?? [];
        if (pluginCallbacks.length > 0) {
          session.messages.push({
            id: createId(),
            role: "user",
            createdAt: Date.now(),
            parts: createPluginCallbackEventParts(pluginCallbacks),
          });
          touch(session);
          emit(onEvent, { type: "transcript_changed" });
          injectedAny = true;
        }
      }
      return injectedAny ? "injected" : "none";
    },

    dropMessage(id: string): void {
      const idx = session.messages.findIndex((m) => m.id === id);
      if (idx >= 0) session.messages.splice(idx, 1);
    },

    finalizeEmptyAssistant(finalizeInput: {
      assistant: AssistantMessage;
      textPart?: TextPart;
      reasoningBuf: string;
    }): void {
      const hasText = (finalizeInput.textPart?.text.trim().length ?? 0) > 0;
      if (hasText) return;
      const reasoningText = finalizeInput.reasoningBuf.trim();
      const action = decideEmptyAssistant({
        messages: session.messages,
        assistant: finalizeInput.assistant,
        reasoningText,
      });
      if (action === "keep") return;
      if (action === "surface_reasoning") {
        const notice =
          "The model returned only internal reasoning (no final reply). Showing that reasoning below:";
        const surfaced = ensureTextPart(finalizeInput.assistant.parts);
        surfaced.text = `${notice}\n\n${reasoningText}`;
        touch(session);
        agentLogWarn("round.reasoning_as_text", {
          sessionId: session.id,
          iteration: modelIterations,
          reasoningChars: reasoningText.length,
          reasoningPreview: truncateForLog(reasoningText, 8_000),
        });
      } else {
        host.dropMessage(finalizeInput.assistant.id);
        agentLogWarn("round.empty_assistant", {
          sessionId: session.id,
          iteration: modelIterations,
          reasoningChars: 0,
          reasoningPreview: "",
        });
      }
    },

    async evaluateStopHook() {
      if (!hooks || isSubagentTurn) return { action: "allow" as const };
      let lastAssistantMessage = "";
      for (let i = session.messages.length - 1; i >= 0; i -= 1) {
        const msg = session.messages[i]!;
        if (msg.role !== "assistant") continue;
        lastAssistantMessage = msg.parts
          .filter((p): p is TextPart => p.type === "text")
          .map((p) => p.text)
          .join("\n")
          .trim();
        break;
      }
      const stopHookActive = stopHookContinuations > 0;
      const stopResult = await hooks.run("Stop", {
        session_id: session.id,
        cwd: session.workspacePath,
        stop_hook_active: stopHookActive,
        last_assistant_message: lastAssistantMessage,
      });
      for (const msg of stopResult.systemMessages) {
        emit(onEvent, { type: "progress", text: msg });
      }
      if (stopResult.continue === false) {
        return {
          action: "stop" as const,
          ...(stopResult.stopReason ? { stopReason: stopResult.stopReason } : {}),
        };
      }
      if (stopResult.decision === "block" && stopHookContinuations < 10) {
        stopHookContinuations += 1;
        const reason =
          stopResult.reason?.trim() ||
          "Stop hook requested continuation before finishing.";
        session.messages.push({
          id: createId(),
          role: "user",
          createdAt: Date.now(),
          parts: [
            {
              type: "turn_context",
              source: "hook_feedback",
              text: reason,
            },
          ],
        });
        touch(session, reason);
        emit(onEvent, { type: "progress", text: reason });
        await input.checkpoint?.();
        return { action: "continue" as const, reason };
      }
      return { action: "allow" as const };
    },

    finish,
    emitProgress(text: string): void {
      touch(session, text);
      emit(onEvent, { type: "progress", text });
    },
    emitError(message: string): void {
      emit(onEvent, { type: "error", message });
    },
    touchSession(progressText?: string): void {
      touch(session, progressText);
    },

    dispose(): void {
      disposed = true;
      clearDisplayFlushTimer();
      if (interruptPort) interruptPort.fire = null;
      interruptController = null;
      sweepTurnFileLocks(session.id, { force: true });
      if (!subagentManager) return;
      const remaining = subagentManager.list(false);
      if (remaining.length > 0) {
        agentLogWarn("subagent.cleanup", {
          sessionId: session.id,
          runningCount: remaining.length,
          ids: remaining.map((r) => r.id),
        });
      }
      subagentManager.dispose();
      subagentManager = undefined;
    },
  };

  return host;
}
