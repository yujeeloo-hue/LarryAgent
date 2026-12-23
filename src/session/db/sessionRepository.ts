import type { SessionDatabase } from "./openDb.js";
import { parseContextInputTokens, parseContextUsageBreakdown } from "../../shared/contextUsageBreakdown.js";
import { parseSessionPlanJson } from "../plan.js";
import { parseSessionPlanDocJson } from "../planDoc.js";
import { parsePhase } from "../phase.js";
import {
  getSessionPhase,
  mergeLegacyPhaseColumnIntoBlackboard,
  SESSION_PHASE_BLACKBOARD_KEY,
} from "../sessionPhase.js";
import { parseSessionPendingUserAsk } from "../pendingUserAsk.js";
import { isReasoningEffort, type ReasoningEffort } from "../../shared/reasoningEffort.js";
import type {
  AttachmentPart,
  Message,
  MessagePart,
  MessageRole,
  ModelResponsePart,
  Session,
  SessionAcpMeta,
  SessionContextBuckets,
  SessionEngineId,
  SessionSource,
  SessionStatus,
  SessionType,
  TextPart,
} from "../types.js";
import { isCliAgentId, isSessionEngineId, isSessionSource } from "../types.js";
import {
  parseStoredMessageParts,
  serializeStoredMessageParts,
} from "./sanitizeMessageParts.js";

type SessionRow = {
  id: string;
  type: string;
  source?: string;
  title: string;
  created_at: number;
  updated_at: number;
  status: string;
  progress_text: string;
  model: string;
  provider_id: string;
  workspace_id: string;
  workspace_path: string;
  pinned: number;
  archived: number;
  archived_at: number | null;
  context_usage: string;
  plan: string | null;
  plan_doc: string | null;
  phase: string | null;
  pending_user_ask: string | null;
  run_mode: string | null;
  infinite: number | null;
  reasoning_max: number | null;
  reasoning_effort: string | null;
  fsm_last_graph_mode: string | null;
  fsm_last_node_id: string | null;
  fsm_last_node_at: number | null;
  fsm_graph_id: string | null;
  fsm_last_graph_id: string | null;
  fsm_blackboard: string | null;
  engine?: string | null;
  acp_json?: string | null;
};

type MessageRow = {
  id: string;
  session_id: string;
  role: string;
  created_at: number;
  tool_call_id: string | null;
  parts: string;
  position: number;
};

function rowToMessage(row: MessageRow): Message {
  const parts = parseStoredMessageParts(row.parts);
  const role = row.role as MessageRole;
  const base = {
    id: row.id,
    parts,
    createdAt: row.created_at,
  };

  if (role === "tool") {
    if (!row.tool_call_id) {
      throw new Error(`Tool message ${row.id} missing tool_call_id`);
    }
    return { ...base, role: "tool", toolCallId: row.tool_call_id };
  }

  if (role === "assistant") {
    if (row.tool_call_id) {
      return { ...base, role: "assistant", toolCallId: row.tool_call_id };
    }
    return { ...base, role: "assistant" };
  }

  if (role === "user") {
    return { ...base, role: "user" };
  }

  return { ...base, role: "system" };
}

function rowToSession(row: SessionRow, messages: Message[]): Session {
  const usageRaw: unknown = JSON.parse(row.context_usage);
  const usageObj =
    typeof usageRaw === "object" && usageRaw !== null
      ? (usageRaw as Record<string, unknown>)
      : null;
  const usedTokens =
    usageObj && typeof usageObj.usedTokens === "number"
      ? usageObj.usedTokens
      : 0;
  const limitTokens =
    usageObj &&
    typeof usageObj.limitTokens === "number" &&
    Number.isFinite(usageObj.limitTokens) &&
    usageObj.limitTokens > 0
      ? usageObj.limitTokens
      : undefined;
  const displayUsedTokens =
    usageObj && typeof usageObj.displayUsedTokens === "number"
      ? usageObj.displayUsedTokens
      : undefined;
  const cachedTokens =
    usageObj && typeof usageObj.cachedTokens === "number"
      ? usageObj.cachedTokens
      : undefined;
  const source =
    usageObj &&
    (usageObj.source === "provider" || usageObj.source === "estimate")
      ? usageObj.source
      : undefined;
  const requestEstimateTokens =
    usageObj && typeof usageObj.requestEstimateTokens === "number"
      ? usageObj.requestEstimateTokens
      : undefined;
  const inputTokens = parseContextInputTokens(usageObj?.inputTokens);
  const breakdown = parseContextUsageBreakdown(usageObj?.breakdown);

  let contextBuckets: SessionContextBuckets | undefined;
  const bucketsRaw = usageObj?.buckets;
  if (bucketsRaw && typeof bucketsRaw === "object" && !Array.isArray(bucketsRaw)) {
    const b = bucketsRaw as Record<string, unknown>;
    if (
      typeof b.hotTurnCount === "number" &&
      typeof b.hot === "number" &&
      typeof b.cold === "number" &&
      typeof b.updatedAt === "number"
    ) {
      contextBuckets = {
        hotTurnCount: b.hotTurnCount,
        warmTurnCount: 0,
        hot: b.hot,
        warm: 0,
        cold: b.cold,
        updatedAt: b.updatedAt,
      };
    }
  }

  return {
    id: row.id,
    type: row.type as SessionType,
    ...(isSessionEngineId(row.engine) && row.engine !== "larry"
      ? { engine: row.engine as SessionEngineId }
      : {}),
    ...(() => {
      const acp = parseSessionAcpMeta(row.acp_json ?? null);
      return acp ? { acp } : {};
    })(),
    ...(isSessionSource(row.source) && row.source !== "app"
      ? { source: row.source as SessionSource }
      : {}),
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    status: row.status as SessionStatus,
    progressText: row.progress_text,
    messages,
    model: row.model,
    providerId: row.provider_id ?? "",
    workspaceId: row.workspace_id ?? "",
    workspacePath: row.workspace_path,
    pinned: row.pinned === 1,
    archived: row.archived === 1,
    archivedAt: row.archived_at,
    contextUsage: {
      usedTokens,
      ...(limitTokens !== undefined ? { limitTokens } : {}),
      ...(displayUsedTokens !== undefined ? { displayUsedTokens } : {}),
      ...(cachedTokens !== undefined ? { cachedTokens } : {}),
      ...(source !== undefined ? { source } : {}),
      ...(requestEstimateTokens !== undefined ? { requestEstimateTokens } : {}),
      ...(inputTokens !== undefined ? { inputTokens } : {}),
      ...(breakdown ? { breakdown } : {}),
    },
    ...(contextBuckets ? { contextBuckets } : {}),
    plan: parseSessionPlanJson(row.plan),
    planDoc: (() => {
      const doc = parseSessionPlanDocJson(row.plan_doc);
      if (
        doc &&
        doc.approvalPending !== true &&
        parsePhase(row.phase) === "review"
      ) {
        return { ...doc, approvalPending: true };
      }
      return doc;
    })(),
    pendingUserAsk: parseSessionPendingUserAsk(row.pending_user_ask),
    composerRunMode:
      row.run_mode === "agent" ||
      row.run_mode === "ask" ||
      row.run_mode === "plan" ||
      row.run_mode === "custom"
        ? row.run_mode
        : null,
    composerFsmGraphId:
      typeof row.fsm_graph_id === "string" && row.fsm_graph_id.trim()
        ? row.fsm_graph_id.trim()
        : null,
    composerInfinite: row.infinite === null ? null : row.infinite === 1,
    reasoningEffort: parseRowReasoningEffort(row),
    fsmLastGraphMode:
      row.fsm_last_graph_mode === "react" ||
      row.fsm_last_graph_mode === "ask" ||
      row.fsm_last_graph_mode === "plan_execute" ||
      row.fsm_last_graph_mode === "subagent"
        ? row.fsm_last_graph_mode
        : null,
    fsmLastGraphId:
      typeof row.fsm_last_graph_id === "string" && row.fsm_last_graph_id.trim()
        ? row.fsm_last_graph_id.trim()
        : null,
    fsmLastNodeId: row.fsm_last_node_id,
    fsmLastNodeAt: row.fsm_last_node_at,
    ...(() => {
      const fsmBlackboard = mergeLegacyPhaseColumnIntoBlackboard(
        parseFsmBlackboard(row.fsm_blackboard),
        row.phase,
      );
      return {
        fsmBlackboard,
        phase: getSessionPhase({ fsmBlackboard, phase: parsePhase(row.phase) }),
      };
    })(),
  };
}

function parseRowReasoningEffort(row: {
  reasoning_effort: string | null;
  reasoning_max: number | null;
}): ReasoningEffort | null {
  if (isReasoningEffort(row.reasoning_effort)) return row.reasoning_effort;
  if (row.reasoning_max === 1) return "max";
  if (row.reasoning_max === 0) return "low";
  return null;
}

function parseFsmBlackboard(
  raw: string | null,
): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function parseSessionAcpMeta(raw: string | null): SessionAcpMeta | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const rec = parsed as Record<string, unknown>;
    if (!isCliAgentId(rec.agentId)) return null;
    if (typeof rec.remoteSessionId !== "string" || !rec.remoteSessionId) return null;
    if (typeof rec.cwd !== "string" || !rec.cwd) return null;
    return {
      agentId: rec.agentId,
      remoteSessionId: rec.remoteSessionId,
      cwd: rec.cwd,
      ...(typeof rec.mode === "string" ? { mode: rec.mode } : {}),
      ...(typeof rec.memoryMcpInjected === "boolean"
        ? { memoryMcpInjected: rec.memoryMcpInjected }
        : {}),
    };
  } catch {
    return null;
  }
}

export function loadSessionRows(db: SessionDatabase): Session[] {
  const sessionRows = db
    .prepare(
      `SELECT id, type, source, title, created_at, updated_at, status, progress_text,
              model, provider_id, workspace_id, workspace_path, pinned, archived, archived_at,
              context_usage, plan, plan_doc, phase, pending_user_ask,
              run_mode, infinite, reasoning_max, reasoning_effort,
              fsm_last_graph_mode, fsm_last_node_id, fsm_last_node_at,
              fsm_graph_id, fsm_last_graph_id, fsm_blackboard, engine, acp_json
       FROM sessions
       ORDER BY updated_at DESC`,
    )
    .all() as SessionRow[];
  return sessionRows.map((row) => rowToSession(row, []));
}

type PersistedToolResultContentSnapshot =
  | {
      kind: "text";
      ref: TextPart;
      text: string;
      annotationsRef: unknown;
      annotationsLen: number;
      id: string | undefined;
      path: string | undefined;
      edited: boolean | undefined;
      error: boolean | undefined;
    }
  | {
      kind: "attachment";
      ref: AttachmentPart;
      attachmentKind: AttachmentPart["kind"];
      uri: string;
      mimeType: string;
      name: string | undefined;
      sizeBytes: number | undefined;
      id: string | undefined;
      s3Ref: AttachmentPart["s3"];
      s3Url: string | undefined;
      s3Key: string | undefined;
      thumbnailBase64: string | undefined;
      thumbnailMimeType: string | undefined;
      htmlBase64: string | undefined;
    };

type PersistedPartSnapshot =
  | { kind: "unknown" }
  | {
      kind: "text";
      ref: TextPart;
      text: string;
      annotationsRef: unknown;
      annotationsLen: number;
      id: string | undefined;
      path: string | undefined;
      edited: boolean | undefined;
      error: boolean | undefined;
    }
  | {
      kind: "reasoning";
      ref: MessagePart;
      text: string;
      providerScope: string | undefined;
      id: string | undefined;
      durationMs: number | undefined;
      tokenCount: number | undefined;
      thinkingBlocksRef: unknown;
      thinkingBlocksLen: number;
    }
  | {
      kind: "hosted_tool";
      ref: MessagePart;
      id: string;
      name: string;
      status: string;
      itemRef: unknown;
      itemKeys: number;
    }
  | {
      kind: "model_response";
      ref: ModelResponsePart;
      providerScope: string;
      model: string | undefined;
      responseId: string;
      status: string;
      stored: boolean;
      outputRef: unknown;
      outputLen: number;
      reasoningDisabled: true | undefined;
      contextHash: string | undefined;
      contextLength: number | undefined;
      requestItemHashesRef: unknown;
      requestItemHashesLen: number;
      continuationInputRef: unknown;
      continuationInputLen: number;
      hostedEffects: boolean | undefined;
      requestSafety: ModelResponsePart["requestSafety"];
      contextReplayBlocked: boolean | undefined;
      resumeFromRef: ModelResponsePart["resumeFrom"];
      resumeFromStored: boolean | undefined;
      resumeFromBlocked: boolean | undefined;
      resumeFromStatus: string | undefined;
      resumeFromResponseId: string | undefined;
    }
  | {
      kind: "tool_call";
      ref: MessagePart;
      id: string;
      name: string;
      status: string;
      argumentsRef: unknown;
      argumentsKeys: number;
      argumentsRaw: string;
      argumentsError: string | undefined;
      thoughtSignature: string | undefined;
      thoughtSignatureScope: string | undefined;
      durationMs: number | undefined;
    }
  | {
      kind: "tool_result";
      ref: MessagePart;
      toolCallId: string;
      returnCode: number;
      executionSummary: string | undefined;
      contentRef: unknown;
      content: PersistedToolResultContentSnapshot[];
    }
  | {
      kind: "attachment";
      ref: AttachmentPart;
      attachmentKind: AttachmentPart["kind"];
      uri: string;
      mimeType: string;
      name: string | undefined;
      sizeBytes: number | undefined;
      id: string | undefined;
      s3Ref: AttachmentPart["s3"];
      s3Url: string | undefined;
      s3Key: string | undefined;
      thumbnailBase64: string | undefined;
      thumbnailMimeType: string | undefined;
      htmlBase64: string | undefined;
    }
  | {
      kind: "context_compaction";
      ref: MessagePart;
      id: string;
      summary: string;
      fromMessageId: string;
      toMessageId: string;
      usedTokensBefore: number;
      usedTokensAfter: number;
      coveredThroughUserMessageId: string | undefined;
      coveredThroughMessageId: string | undefined;
      coldTurnCount: number | undefined;
      warmFoldsRef: unknown;
      warmFoldsLen: number;
      demoVerbatim: string | undefined;
    }
  | {
      kind: "context_clear";
      ref: MessagePart;
      id: string;
      clearedMessageCount: number;
    }
  | {
      kind: "context_new_task";
      ref: MessagePart;
      id: string;
      reason: string | undefined;
      hiddenMessageCount: number;
    }
  | {
      kind: "turn_context";
      ref: MessagePart;
      source: string;
      text: string;
    }
  | {
      kind: "background_task_notice";
      ref: MessagePart;
      taskId: string;
      label: string;
      status: string;
      exitCode: number | null;
      durationMs: number;
    };

type PersistedMessageSnapshot = {
  messageRef: Message;
  role: MessageRole;
  createdAt: number;
  toolCallId: string | null;
  position: number;
  partsRef: MessagePart[];
  parts: PersistedPartSnapshot[];
};

type PersistedSessionMessages = {
  count: number;
  byId: Map<string, PersistedMessageSnapshot>;
};

const persistedMessagesByDb = new WeakMap<
  SessionDatabase,
  Map<string, PersistedSessionMessages>
>();

function getPersistedSessionCache(
  db: SessionDatabase,
): Map<string, PersistedSessionMessages> {
  let map = persistedMessagesByDb.get(db);
  if (!map) {
    map = new Map();
    persistedMessagesByDb.set(db, map);
  }
  return map;
}

function messageToolCallId(message: Message): string | null {
  return message.role === "tool"
    ? message.toolCallId
    : message.role === "assistant" && message.toolCallId
      ? message.toolCallId
      : null;
}

function objectKeyCount(value: unknown): number {
  return value && typeof value === "object" ? Object.keys(value).length : -1;
}

function snapshotTextPart(part: TextPart): Extract<PersistedToolResultContentSnapshot, { kind: "text" }> {
  return {
    kind: "text",
    ref: part,
    text: part.text,
    annotationsRef: part.annotations,
    annotationsLen: part.annotations ? part.annotations.length : -1,
    id: part.id,
    path: part.path,
    edited: part.edited,
    error: part.error,
  };
}

function textPartUnchanged(
  snap: Extract<PersistedToolResultContentSnapshot, { kind: "text" }>,
  part: MessagePart,
): boolean {
  if (part.type !== "text" || snap.ref !== part) return false;
  return (
    snap.text === part.text &&
    snap.annotationsRef === part.annotations &&
    snap.annotationsLen === (part.annotations ? part.annotations.length : -1) &&
    snap.id === part.id &&
    snap.path === part.path &&
    snap.edited === part.edited &&
    snap.error === part.error
  );
}

function snapshotAttachmentPart(
  part: AttachmentPart,
): Extract<PersistedToolResultContentSnapshot, { kind: "attachment" }> {
  return {
    kind: "attachment",
    ref: part,
    attachmentKind: part.kind,
    uri: part.uri,
    mimeType: part.mimeType,
    name: part.name,
    sizeBytes: part.sizeBytes,
    id: part.id,
    s3Ref: part.s3,
    s3Url: part.s3?.url,
    s3Key: part.s3?.key,
    thumbnailBase64: part.thumbnailBase64,
    thumbnailMimeType: part.thumbnailMimeType,
    htmlBase64: part.htmlBase64,
  };
}

function attachmentPartUnchanged(
  snap: Extract<PersistedToolResultContentSnapshot, { kind: "attachment" }>,
  part: MessagePart,
): boolean {
  if (part.type !== "attachment" || snap.ref !== part) return false;
  return (
    snap.attachmentKind === part.kind &&
    snap.uri === part.uri &&
    snap.mimeType === part.mimeType &&
    snap.name === part.name &&
    snap.sizeBytes === part.sizeBytes &&
    snap.id === part.id &&
    snap.s3Ref === part.s3 &&
    snap.s3Url === part.s3?.url &&
    snap.s3Key === part.s3?.key &&
    snap.thumbnailBase64 === part.thumbnailBase64 &&
    snap.thumbnailMimeType === part.thumbnailMimeType &&
    snap.htmlBase64 === part.htmlBase64
  );
}

function snapshotPart(part: MessagePart): PersistedPartSnapshot {
  switch (part.type) {
    case "text":
      return snapshotTextPart(part);
    case "reasoning":
      return {
        kind: "reasoning",
        ref: part,
        text: part.text,
        providerScope: part.providerScope,
        id: part.id,
        durationMs: part.durationMs,
        tokenCount: part.tokenCount,
        thinkingBlocksRef: part.thinkingBlocks,
        thinkingBlocksLen: part.thinkingBlocks ? part.thinkingBlocks.length : -1,
      };
    case "hosted_tool":
      return {
        kind: "hosted_tool",
        ref: part,
        id: part.id,
        name: part.name,
        status: part.status,
        itemRef: part.item,
        itemKeys: objectKeyCount(part.item),
      };
    case "model_response":
      return {
        kind: "model_response",
        ref: part,
        providerScope: part.providerScope,
        model: part.model,
        responseId: part.responseId,
        status: part.status,
        stored: part.stored,
        outputRef: part.output,
        outputLen: part.output.length,
        reasoningDisabled: part.reasoningDisabled,
        contextHash: part.contextHash,
        contextLength: part.contextLength,
        requestItemHashesRef: part.requestItemHashes,
        requestItemHashesLen: part.requestItemHashes ? part.requestItemHashes.length : -1,
        continuationInputRef: part.continuationInput,
        continuationInputLen: part.continuationInput ? part.continuationInput.length : -1,
        hostedEffects: part.hostedEffects,
        requestSafety: part.requestSafety,
        contextReplayBlocked: part.contextReplayBlocked,
        resumeFromRef: part.resumeFrom,
        resumeFromStored: part.resumeFrom?.stored,
        resumeFromBlocked: part.resumeFrom?.contextReplayBlocked,
        resumeFromStatus: part.resumeFrom?.status,
        resumeFromResponseId: part.resumeFrom?.responseId,
      };
    case "tool_call":
      return {
        kind: "tool_call",
        ref: part,
        id: part.id,
        name: part.name,
        status: part.status,
        argumentsRef: part.arguments,
        argumentsKeys: objectKeyCount(part.arguments),
        argumentsRaw: part.argumentsRaw,
        argumentsError: part.argumentsError,
        thoughtSignature: part.thoughtSignature,
        thoughtSignatureScope: part.thoughtSignatureScope,
        durationMs: part.durationMs,
      };
    case "tool_result":
      return {
        kind: "tool_result",
        ref: part,
        toolCallId: part.toolCallId,
        returnCode: part.returnCode,
        executionSummary: part.executionSummary,
        contentRef: part.content,
        content: part.content.map((item) =>
          item.type === "text"
            ? snapshotTextPart(item)
            : snapshotAttachmentPart(item),
        ),
      };
    case "attachment":
      return snapshotAttachmentPart(part);
    case "context_compaction":
      return {
        kind: "context_compaction",
        ref: part,
        id: part.id,
        summary: part.summary,
        fromMessageId: part.fromMessageId,
        toMessageId: part.toMessageId,
        usedTokensBefore: part.usedTokensBefore,
        usedTokensAfter: part.usedTokensAfter,
        coveredThroughUserMessageId: part.coveredThroughUserMessageId,
        coveredThroughMessageId: part.coveredThroughMessageId,
        coldTurnCount: part.coldTurnCount,
        warmFoldsRef: part.warmFolds,
        warmFoldsLen: part.warmFolds ? part.warmFolds.length : -1,
        demoVerbatim: part.demoVerbatim,
      };
    case "context_clear":
      return {
        kind: "context_clear",
        ref: part,
        id: part.id,
        clearedMessageCount: part.clearedMessageCount,
      };
    case "context_new_task":
      return {
        kind: "context_new_task",
        ref: part,
        id: part.id,
        reason: part.reason,
        hiddenMessageCount: part.hiddenMessageCount,
      };
    case "turn_context":
      return {
        kind: "turn_context",
        ref: part,
        source: part.source,
        text: part.text,
      };
    case "background_task_notice":
      return {
        kind: "background_task_notice",
        ref: part,
        taskId: part.taskId,
        label: part.label,
        status: part.status,
        exitCode: part.exitCode,
        durationMs: part.durationMs,
      };
    default:
      return { kind: "unknown" };
  }
}

function isPartUnchanged(snap: PersistedPartSnapshot, part: MessagePart): boolean {
  if (snap.kind === "unknown") return false;
  switch (snap.kind) {
    case "text":
      return textPartUnchanged(snap, part);
    case "reasoning":
      return (
        part.type === "reasoning" &&
        snap.ref === part &&
        snap.text === part.text &&
        snap.providerScope === part.providerScope &&
        snap.id === part.id &&
        snap.durationMs === part.durationMs &&
        snap.tokenCount === part.tokenCount &&
        snap.thinkingBlocksRef === part.thinkingBlocks &&
        snap.thinkingBlocksLen ===
          (part.thinkingBlocks ? part.thinkingBlocks.length : -1)
      );
    case "hosted_tool":
      return (
        part.type === "hosted_tool" &&
        snap.ref === part &&
        snap.id === part.id &&
        snap.name === part.name &&
        snap.status === part.status &&
        snap.itemRef === part.item &&
        snap.itemKeys === objectKeyCount(part.item)
      );
    case "model_response":
      return (
        part.type === "model_response" &&
        snap.ref === part &&
        snap.providerScope === part.providerScope &&
        snap.model === part.model &&
        snap.responseId === part.responseId &&
        snap.status === part.status &&
        snap.stored === part.stored &&
        snap.outputRef === part.output &&
        snap.outputLen === part.output.length &&
        snap.reasoningDisabled === part.reasoningDisabled &&
        snap.contextHash === part.contextHash &&
        snap.contextLength === part.contextLength &&
        snap.requestItemHashesRef === part.requestItemHashes &&
        snap.requestItemHashesLen ===
          (part.requestItemHashes ? part.requestItemHashes.length : -1) &&
        snap.continuationInputRef === part.continuationInput &&
        snap.continuationInputLen ===
          (part.continuationInput ? part.continuationInput.length : -1) &&
        snap.hostedEffects === part.hostedEffects &&
        snap.requestSafety === part.requestSafety &&
        snap.contextReplayBlocked === part.contextReplayBlocked &&
        snap.resumeFromRef === part.resumeFrom &&
        snap.resumeFromStored === part.resumeFrom?.stored &&
        snap.resumeFromBlocked === part.resumeFrom?.contextReplayBlocked &&
        snap.resumeFromStatus === part.resumeFrom?.status &&
        snap.resumeFromResponseId === part.resumeFrom?.responseId
      );
    case "tool_call":
      return (
        part.type === "tool_call" &&
        snap.ref === part &&
        snap.id === part.id &&
        snap.name === part.name &&
        snap.status === part.status &&
        snap.argumentsRef === part.arguments &&
        snap.argumentsKeys === objectKeyCount(part.arguments) &&
        snap.argumentsRaw === part.argumentsRaw &&
        snap.argumentsError === part.argumentsError &&
        snap.thoughtSignature === part.thoughtSignature &&
        snap.thoughtSignatureScope === part.thoughtSignatureScope &&
        snap.durationMs === part.durationMs
      );
    case "tool_result": {
      if (
        part.type !== "tool_result" ||
        snap.ref !== part ||
        snap.toolCallId !== part.toolCallId ||
        snap.returnCode !== part.returnCode ||
        snap.executionSummary !== part.executionSummary ||
        snap.contentRef !== part.content ||
        snap.content.length !== part.content.length
      ) {
        return false;
      }
      for (let i = 0; i < snap.content.length; i++) {
        const itemSnap = snap.content[i]!;
        const item = part.content[i]!;
        if (
          itemSnap.kind === "text"
            ? !textPartUnchanged(itemSnap, item)
            : !attachmentPartUnchanged(itemSnap, item)
        ) {
          return false;
        }
      }
      return true;
    }
    case "attachment":
      return attachmentPartUnchanged(snap, part);
    case "context_compaction":
      return (
        part.type === "context_compaction" &&
        snap.ref === part &&
        snap.id === part.id &&
        snap.summary === part.summary &&
        snap.fromMessageId === part.fromMessageId &&
        snap.toMessageId === part.toMessageId &&
        snap.usedTokensBefore === part.usedTokensBefore &&
        snap.usedTokensAfter === part.usedTokensAfter &&
        snap.coveredThroughUserMessageId === part.coveredThroughUserMessageId &&
        snap.coveredThroughMessageId === part.coveredThroughMessageId &&
        snap.coldTurnCount === part.coldTurnCount &&
        snap.warmFoldsRef === part.warmFolds &&
        snap.warmFoldsLen === (part.warmFolds ? part.warmFolds.length : -1) &&
        snap.demoVerbatim === part.demoVerbatim
      );
    case "context_clear":
      return (
        part.type === "context_clear" &&
        snap.ref === part &&
        snap.id === part.id &&
        snap.clearedMessageCount === part.clearedMessageCount
      );
    case "context_new_task":
      return (
        part.type === "context_new_task" &&
        snap.ref === part &&
        snap.id === part.id &&
        snap.reason === part.reason &&
        snap.hiddenMessageCount === part.hiddenMessageCount
      );
    case "turn_context":
      return (
        part.type === "turn_context" &&
        snap.ref === part &&
        snap.source === part.source &&
        snap.text === part.text
      );
    case "background_task_notice":
      return (
        part.type === "background_task_notice" &&
        snap.ref === part &&
        snap.taskId === part.taskId &&
        snap.label === part.label &&
        snap.status === part.status &&
        snap.exitCode === part.exitCode &&
        snap.durationMs === part.durationMs
      );
  }
}

function snapshotMessage(
  message: Message,
  position: number,
  toolCallId: string | null,
): PersistedMessageSnapshot {
  return {
    messageRef: message,
    role: message.role,
    createdAt: message.createdAt,
    toolCallId,
    position,
    partsRef: message.parts,
    parts: message.parts.map((part) => snapshotPart(part)),
  };
}

function isMessageContentUnchanged(
  prev: PersistedMessageSnapshot,
  message: Message,
  toolCallId: string | null,
): boolean {
  if (
    prev.messageRef !== message ||
    prev.role !== message.role ||
    prev.createdAt !== message.createdAt ||
    prev.toolCallId !== toolCallId ||
    prev.partsRef !== message.parts ||
    prev.parts.length !== message.parts.length
  ) {
    return false;
  }
  for (let i = 0; i < prev.parts.length; i++) {
    if (!isPartUnchanged(prev.parts[i]!, message.parts[i]!)) return false;
  }
  return true;
}

function seedSessionMessageCache(
  db: SessionDatabase,
  sessionId: string,
  messages: Message[],
  positions: number[],
): void {
  const cache = getPersistedSessionCache(db);
  if (cache.has(sessionId)) return;
  const byId = new Map<string, PersistedMessageSnapshot>();
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]!;
    byId.set(
      message.id,
      snapshotMessage(message, positions[i]!, messageToolCallId(message)),
    );
  }
  cache.set(sessionId, { count: byId.size, byId });
}

export function loadSessionMessages(
  db: SessionDatabase,
  sessionId: string,
): Message[] {
  const rows = db
    .prepare(
      `SELECT id, session_id, role, created_at, tool_call_id, parts, position
       FROM messages
       WHERE session_id = ?
       ORDER BY position ASC`,
    )
    .all(sessionId) as MessageRow[];
  const messages = rows.map((row) => rowToMessage(row));
  seedSessionMessageCache(
    db,
    sessionId,
    messages,
    rows.map((row) => row.position),
  );
  return messages;
}

export function upsertSessionRow(db: SessionDatabase, session: Session): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    upsertSessionRowInner(db, session);
    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
    }
    throw err;
  }
}

function upsertSessionRowInner(db: SessionDatabase, session: Session): void {
  db.prepare(
    `INSERT INTO sessions (
       id, type, source, title, created_at, updated_at, status, progress_text,
       model, provider_id, workspace_id, workspace_path, pinned, archived, archived_at,
       context_usage, plan, plan_doc, phase, pending_user_ask,
       run_mode, infinite, reasoning_max, reasoning_effort,
       fsm_last_graph_mode, fsm_last_node_id, fsm_last_node_at,
       fsm_graph_id, fsm_last_graph_id, fsm_blackboard, engine, acp_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       type = excluded.type,
       source = excluded.source,
       title = excluded.title,
       created_at = excluded.created_at,
       updated_at = excluded.updated_at,
       status = excluded.status,
       progress_text = excluded.progress_text,
       model = excluded.model,
       provider_id = excluded.provider_id,
       workspace_id = excluded.workspace_id,
       workspace_path = excluded.workspace_path,
       pinned = excluded.pinned,
       archived = excluded.archived,
       archived_at = excluded.archived_at,
       context_usage = excluded.context_usage,
       plan = excluded.plan,
       plan_doc = excluded.plan_doc,
       phase = excluded.phase,
       pending_user_ask = excluded.pending_user_ask,
       -- Unlike composer prefs (preserved by dedicated updateComposerPrefs),
       -- FSM last-state always rides the in-memory session: every upsert of
       -- the same session carries the current telemetry values.
       fsm_last_graph_mode = excluded.fsm_last_graph_mode,
       fsm_last_node_id = excluded.fsm_last_node_id,
       fsm_last_node_at = excluded.fsm_last_node_at,
       fsm_last_graph_id = excluded.fsm_last_graph_id,
       fsm_blackboard = excluded.fsm_blackboard,
       engine = excluded.engine,
       acp_json = excluded.acp_json`,
  ).run(
    session.id,
    session.type,
    session.source ?? "app",
    session.title,
    session.createdAt,
    session.updatedAt,
    session.status,
    session.progressText,
    session.model,
    session.providerId,
    session.workspaceId,
    session.workspacePath,
    session.pinned ? 1 : 0,
    session.archived ? 1 : 0,
    session.archived ? session.archivedAt : null,
    JSON.stringify({
      ...session.contextUsage,
      ...(session.contextBuckets
        ? { buckets: session.contextBuckets }
        : {}),
    }),
    session.plan ? JSON.stringify(session.plan) : null,
    session.planDoc ? JSON.stringify(session.planDoc) : null,
    getSessionPhase(session),
    session.pendingUserAsk ? JSON.stringify(session.pendingUserAsk) : null,
    session.composerRunMode ?? null,
    session.composerInfinite === null || session.composerInfinite === undefined
      ? null
      : session.composerInfinite
        ? 1
        : 0,
    session.reasoningEffort === null || session.reasoningEffort === undefined
      ? null
      : session.reasoningEffort === "max"
        ? 1
        : 0,
    session.reasoningEffort ?? null,
    session.fsmLastGraphMode ?? null,
    session.fsmLastNodeId ?? null,
    session.fsmLastNodeAt ?? null,
    session.composerFsmGraphId ?? null,
    session.fsmLastGraphId ?? null,
    session.fsmBlackboard
      ? JSON.stringify(
          mergeLegacyPhaseColumnIntoBlackboard(
            session.fsmBlackboard,
            getSessionPhase(session),
          ),
        )
      : getSessionPhase(session)
        ? JSON.stringify({
            [SESSION_PHASE_BLACKBOARD_KEY]: getSessionPhase(session),
          })
        : null,
    session.engine && session.engine !== "larry" ? session.engine : null,
    session.acp ? JSON.stringify(session.acp) : null,
  );
}

export function loadAllSessions(db: SessionDatabase): Session[] {
  const sessionRows = db
    .prepare(
      `SELECT id, type, source, title, created_at, updated_at, status, progress_text,
              model, provider_id, workspace_id, workspace_path, pinned, archived, archived_at,
              context_usage, plan, plan_doc, phase, pending_user_ask,
              run_mode, infinite, reasoning_max, reasoning_effort,
              fsm_last_graph_mode, fsm_last_node_id, fsm_last_node_at,
              fsm_graph_id, fsm_last_graph_id, fsm_blackboard, engine, acp_json
       FROM sessions
       ORDER BY updated_at DESC`,
    )
    .all() as SessionRow[];

  const messageStmt = db.prepare(
    `SELECT id, session_id, role, created_at, tool_call_id, parts, position
     FROM messages
     WHERE session_id = ?
     ORDER BY position ASC`,
  );

  const sessions: Session[] = [];
  for (const row of sessionRows) {
    const messageRows = messageStmt.all(row.id) as MessageRow[];
    const messages = messageRows.map((m) => rowToMessage(m));
    seedSessionMessageCache(
      db,
      row.id,
      messages,
      messageRows.map((m) => m.position),
    );
    sessions.push(rowToSession(row, messages));
  }
  return sessions;
}

export function upsertSession(db: SessionDatabase, session: Session): void {
  const cache = getPersistedSessionCache(db);
  db.exec("BEGIN IMMEDIATE");
  try {
    upsertSessionRowInner(db, session);

    const cached = cache.get(session.id);
    const dbCountRow = db
      .prepare("SELECT COUNT(*) AS cnt FROM messages WHERE session_id = ?")
      .get(session.id) as { cnt: number };
    const dbCount = Number(dbCountRow?.cnt ?? 0);

    const nextById = new Map<string, PersistedMessageSnapshot>();

    if (cached && cached.count === dbCount) {
      const toUpsert: Array<{
        message: Message;
        position: number;
        toolCallId: string | null;
      }> = [];
      const toReposition: Array<{ id: string; position: number }> = [];

      for (let position = 0; position < session.messages.length; position++) {
        const message = session.messages[position]!;
        const toolCallId = messageToolCallId(message);
        const prev = cached.byId.get(message.id);
        if (prev && isMessageContentUnchanged(prev, message, toolCallId)) {
          if (prev.position !== position) {
            toReposition.push({ id: message.id, position });
            nextById.set(message.id, { ...prev, position });
          } else {
            nextById.set(message.id, prev);
          }
        } else {
          toUpsert.push({ message, position, toolCallId });
          nextById.set(
            message.id,
            snapshotMessage(message, position, toolCallId),
          );
        }
      }

      const toDelete: string[] = [];
      for (const oldId of cached.byId.keys()) {
        if (!nextById.has(oldId)) toDelete.push(oldId);
      }

      if (toDelete.length > 0) {
        const deleteMessage = db.prepare(
          "DELETE FROM messages WHERE id = ? AND session_id = ?",
        );
        for (const id of toDelete) {
          deleteMessage.run(id, session.id);
        }
      }

      if (toReposition.length > 0) {
        const updatePosition = db.prepare(
          "UPDATE messages SET position = ? WHERE id = ? AND session_id = ?",
        );
        for (const item of toReposition) {
          updatePosition.run(item.position, item.id, session.id);
        }
      }

      if (toUpsert.length > 0) {
        const upsertMessage = db.prepare(
          `INSERT INTO messages (
             id, session_id, role, created_at, tool_call_id, parts, position
           ) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             session_id = excluded.session_id,
             role = excluded.role,
             created_at = excluded.created_at,
             tool_call_id = excluded.tool_call_id,
             parts = excluded.parts,
             position = excluded.position`,
        );
        for (const item of toUpsert) {
          upsertMessage.run(
            item.message.id,
            session.id,
            item.message.role,
            item.message.createdAt,
            item.toolCallId,
            serializeStoredMessageParts(item.message.parts),
            item.position,
          );
        }
      }
    } else {
      if (dbCount > 0) {
        db.prepare("DELETE FROM messages WHERE session_id = ?").run(session.id);
      }

      if (session.messages.length > 0) {
        const insertMessage = db.prepare(
          `INSERT INTO messages (
             id, session_id, role, created_at, tool_call_id, parts, position
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        );

        for (let position = 0; position < session.messages.length; position++) {
          const message = session.messages[position]!;
          const toolCallId = messageToolCallId(message);
          insertMessage.run(
            message.id,
            session.id,
            message.role,
            message.createdAt,
            toolCallId,
            serializeStoredMessageParts(message.parts),
            position,
          );
          nextById.set(
            message.id,
            snapshotMessage(message, position, toolCallId),
          );
        }
      }
    }

    db.exec("COMMIT");
    cache.set(session.id, { count: nextById.size, byId: nextById });
  } catch (err) {
    cache.delete(session.id);
    try {
      db.exec("ROLLBACK");
    } catch {
    }
    throw err;
  }
}

export function deleteSession(db: SessionDatabase, sessionId: string): boolean {
  getPersistedSessionCache(db).delete(sessionId);
  const result = db
    .prepare("DELETE FROM sessions WHERE id = ?")
    .run(sessionId) as { changes: number };
  return result.changes > 0;
}

export function setSessionArchived(
  db: SessionDatabase,
  sessionId: string,
  archived: boolean,
  ts: number,
): boolean {
  const result = db
    .prepare(
      `UPDATE sessions
       SET archived = ?, archived_at = ?
       WHERE id = ? AND archived != ?`,
    )
    .run(archived ? 1 : 0, archived ? ts : null, sessionId, archived ? 1 : 0) as {
    changes: number;
  };
  return result.changes > 0;
}

export type ComposerPrefsPatch = {
  runMode?: "agent" | "ask" | "plan" | "custom" | null;
  fsmGraphId?: string | null;
  infinite?: boolean | null;
  reasoningEffort?: ReasoningEffort | null;
};

export function validateComposerPrefsPatch(
  patch: ComposerPrefsPatch,
): void {
  if (
    patch.runMode !== undefined &&
    patch.runMode !== null &&
    patch.runMode !== "agent" &&
    patch.runMode !== "ask" &&
    patch.runMode !== "plan" &&
    patch.runMode !== "custom"
  ) {
    throw new Error("runMode must be agent, ask, plan, custom, or null");
  }
  if (
    patch.fsmGraphId !== undefined &&
    patch.fsmGraphId !== null &&
    (typeof patch.fsmGraphId !== "string" || !patch.fsmGraphId.trim())
  ) {
    throw new Error("fsmGraphId must be a non-empty string or null");
  }
  if (
    patch.infinite !== undefined &&
    patch.infinite !== null &&
    typeof patch.infinite !== "boolean"
  ) {
    throw new Error("infinite must be a boolean or null");
  }
  if (
    patch.reasoningEffort !== undefined &&
    patch.reasoningEffort !== null &&
    !isReasoningEffort(patch.reasoningEffort)
  ) {
    throw new Error(
      "reasoningEffort must be off|minimal|low|medium|high|xhigh|max or null",
    );
  }
}

export function updateComposerPrefs(
  db: SessionDatabase,
  sessionId: string,
  patch: ComposerPrefsPatch,
): boolean {
  const sets: string[] = [];
  const args: Array<string | number | null> = [];
  if (patch.runMode !== undefined) {
    sets.push("run_mode = ?");
    args.push(patch.runMode ?? null);
  }
  if (patch.fsmGraphId !== undefined) {
    sets.push("fsm_graph_id = ?");
    args.push(
      patch.fsmGraphId === null || patch.fsmGraphId === undefined
        ? null
        : patch.fsmGraphId.trim(),
    );
  }
  if (patch.infinite !== undefined) {
    sets.push("infinite = ?");
    args.push(patch.infinite === null ? null : patch.infinite ? 1 : 0);
  }
  if (patch.reasoningEffort !== undefined) {
    sets.push("reasoning_effort = ?");
    args.push(patch.reasoningEffort ?? null);
    sets.push("reasoning_max = ?");
    args.push(
      patch.reasoningEffort === null || patch.reasoningEffort === undefined
        ? null
        : patch.reasoningEffort === "max"
          ? 1
          : 0,
    );
  }
  if (sets.length === 0) return false;
  args.push(sessionId);
  const result = db
    .prepare(`UPDATE sessions SET ${sets.join(", ")} WHERE id = ?`)
    .run(...args) as { changes: number };
  return result.changes > 0;
}

export const FSM_BLACKBOARD_MAX_BYTES = 64 * 1024;

export function updateFsmBlackboard(
  db: SessionDatabase,
  sessionId: string,
  data: Record<string, unknown> | null,
): boolean {
  const serialized =
    data && Object.keys(data).length > 0 ? JSON.stringify(data) : null;
  const result = db
    .prepare(`UPDATE sessions SET fsm_blackboard = ? WHERE id = ?`)
    .run(serialized, sessionId) as { changes: number };
  return result.changes > 0;
}

export function setAllSessionsArchivedForWorkspace(
  db: SessionDatabase,
  workspaceId: string,
  archived: boolean,
  ts: number,
): number {
  const result = db
    .prepare(
      `UPDATE sessions
       SET archived = ?, archived_at = ?
       WHERE workspace_id = ? AND archived != ?`,
    )
    .run(archived ? 1 : 0, archived ? ts : null, workspaceId, archived ? 1 : 0) as {
    changes: number;
  };
  return result.changes;
}
