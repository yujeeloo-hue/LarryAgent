import { randomUUID } from "node:crypto";
import { runAgentTurn } from "../agent/runAgentTurn.js";
import type { StreamChatFn } from "../agent/types.js";
import {
  disposeEphemeralGraphContext,
  executeGraphAuthoring,
  readEphemeralGraphContext,
  syncEphemeralGraphContext,
} from "../agent/fsm/authoring/contexts.js";
import type {
  FsmEditorAiDiff,
  FsmEditorAiEditRequest,
  FsmEditorAiEditResult,
  FsmEditorAiStreamPayload,
  FsmEditorAiTraceStatus,
  FsmEditorAiTranscript,
} from "../agent/fsm/authoring/editorAiTypes.js";
import type { StreamEvent } from "../llm/streamEvents.js";
import { isBuiltinGraphId } from "../agent/fsm/graphLibrary/manager.js";
import type { FsmGraphLibraryRecord } from "../agent/fsm/graphLibrary/types.js";
import {
  createFSMGraphConfig,
  normalizeFSMGraphKind,
  type FSMGraphConfig,
} from "../agent/fsm/types.js";
import type { OpenAiCompatibleClientConfig } from "../llm/types.js";
import type { Message, Session } from "../session/types.js";
import {
  readWorkspaceSettings,
  resolveCompactTriggerRatio,
  resolveContextLimitTokens,
  resolveIterationProtectRawIterationCount,
  resolveIterationProtectTokenRatio,
} from "../settings/index.js";
import type {
  UserAskRequestPayload,
  UserAskResponseRequest,
} from "../agent/ipcTypes.js";
import { parseUserAskAnswer } from "../shared/askUser.js";
import type { FsmGraphLibraryPort } from "../tools/fsmGraphAuthoring.js";
import type { PermissionGateState, UserAskAnswer } from "../tools/types.js";

const ALLOWED_TOOL_LIST = [
  "fsm_graph_context",
  "fsm_graph_node",
  "fsm_graph_connection",
  "fsm_graph_action",
  "search_knowledge",
  "read_knowledge",
  "ask_user",
] as const;

const ALLOWED_TOOL_NAMES = new Set<string>(ALLOWED_TOOL_LIST);

const ALLOWED_CONTEXT_OPERATIONS = new Set([
  "guide",
  "inspect",
  "validate",
  "set_meta",
  "undo",
]);

const MAX_IDLE_SESSIONS = 20;
const TRACE_SNAPSHOT_THROTTLE_MS = 220;
const EDITOR_STATE_PREFIX_RE = /^\[Editor State\][\s\S]*?\n\n\[Request\]\n/;

const EDITOR_AI_SYSTEM_PROMPT = [
  "You are an in-editor FSM graph editing assistant for JellyBot.",
  "You have full in-memory FSM graph editing access via fsm_graph_context, fsm_graph_node, fsm_graph_connection, and fsm_graph_action (plus read-only search_knowledge / read_knowledge for guideDoc references such as fsm-graph/authoring-guide and fsm-graph/routing-and-edges) for the single ephemeral editing context provided in each message.",
  "Capabilities on the open graph: inspect (full or summary), guide, validate, undo, set_meta (name, description, color, kind, entryNodeId, terminalNodeId), node (add, inspect, update, remove, add_pin, remove_pin), connection (catalog, describe, connect, update, disconnect), and action (catalog, describe, add with optional beforeActionId, update, move, remove).",
  "Rules:",
  "- Apply the requested changes directly with the tools right away. Do NOT reply with a plan, manual instructions, or raw JSON instead of editing.",
  "- Only call `ask_user` (with concise options) when a key requirement is genuinely ambiguous and cannot be safely inferred; otherwise apply sensible defaults and edit directly.",
  "- Never try to list, open, create, commit, discard, or delete saved graphs; edits stay unsaved in memory until the user clicks Save.",
  "- Start from the contextId and expectedRevision in the latest user message. Use catalog/describe/guide when you need exact action schemas, and pass the updated expectedRevision returned by each mutation on the next mutation (avoid issuing multiple mutating tool calls with the same expectedRevision).",
  "- Give newly added nodes short, clear human-readable `name` labels matching the user's language, and preserve existing node IDs when modifying existing stages so manual layout stays intact.",
  "- Preserve the graph's `kind` (`interactive` vs `workflow`) unless the user explicitly asks for an automated self-prompting workflow (in which case set `kind` to `workflow` via `set_meta`).",
  "- In `workflow` graphs, drive agent stages with `NodeActionInjectUserPrompt` (`timing: \"onEnter\"` on `selfLoop: true` nodes unless requested otherwise) and never add `NodeActionApplyControlIntent`. In `interactive` graphs, never add `NodeActionInjectUserPrompt`.",
  "- Finish by checking `fsm_graph_context` with `operation: \"validate\"` (or reviewing the latest mutation's validation report) and fix blocking errors when feasible.",
  "- Final reply style: write ONE short, plain-language sentence in the same language as the user's request (at most ~35 Chinese characters or ~18 English words) aimed at a non-technical user.",
  "- NEVER include internal action/edge class names (e.g. NodeAction*, EdgeWhen, EdgeAlways), tool names, JSON/braces, parameter keys or values, pin names, contextId, revision numbers, arrows (`->`), or markdown in the final reply.",
].join("\n");

const TECHNICAL_SUMMARY_RE = new RegExp(
  [
    "```",
    "\\bNodeAction[A-Za-z0-9_]*\\b",
    "\\bEdge(?:Always|When)[A-Za-z0-9_]*\\b",
    "\\bfsm_graph_[a-z_]+\\b",
    "\\b(?:contextId|expectedRevision|turnKey|routeTarget|nodeContext|turnContext|shellExitCode|selfLoop|resetBudgets|beforeActionId|actionId|connectionId|paramsSchema|drainSteer|roleKind|promptPlacement|onEnter|oncePerRun|everyVisit|onDiscarded|onRejected|onApproved|modelBinding|useOfferSet|allowTools|suppressUserMessage)\\b",
    "[{}\\[\\]]",
    "[a-zA-Z_][a-zA-Z0-9_.]*\\s*=\\s*[\"'\\w-]",
    "\\b[a-zA-Z_][a-zA-Z0-9_]*\\s*:\\s*(?:[\"'`\\d]|true\\b|false\\b|null\\b)",
    "[\"'`][a-zA-Z_][a-zA-Z0-9_]*[\"'`]\\s*:",
    "[a-z]+_[a-z0-9_]+(?:_[a-z0-9_]+)+",
    "->",
  ].join("|"),
  "i",
);

const CJK_RE = /[\u4e00-\u9fff]/;

export function createEditorAssistantGraphConfig(): FSMGraphConfig {
  return createFSMGraphConfig({
    entryNodeId: "start",
    terminalNodeId: "end",
    nodes: [
      {
        id: "start",
        name: "Start",
        actions: [{ type: "NodeActionStartTurn", params: {} }],
      },
      {
        id: "editor",
        name: "Editor",
        selfLoop: true,
        pins: [{ name: "editor" }, { name: "done" }],
        actions: [
          { type: "NodeActionRoundGate", params: { drainSteer: false } },
          {
            type: "NodeActionPrepareRole",
            params: {
              roleKind: "agent",
              personaLabel: "FSM_EDITOR",
              promptPlacement: "persona",
              rolePromptInline: EDITOR_AI_SYSTEM_PROMPT,
              includeSkills: false,
              waitingMessage: "Editing graph…",
            },
          },
          {
            // Explicit closed allowlist outside the parent composer's hot offer set.
            type: "NodeActionPrepareTools",
            params: {
              useOfferSet: false,
              allowTools: [...ALLOWED_TOOL_LIST],
            },
          },
          { type: "NodeActionBuildModelWindow", params: {} },
          { type: "NodeActionCallModel", params: {} },
          { type: "NodeActionRunTools", params: {} },
          { type: "NodeActionApplyToolEffects", params: {} },
          { type: "NodeActionEmitRouteEvent", params: {} },
          {
            type: "NodeActionRouteTo",
            params: {
              routes: [
                { event: "stay", to: "editor" },
                { event: "leave", to: "done" },
              ],
            },
          },
        ],
      },
      {
        id: "end",
        name: "End",
        actions: [
          { type: "NodeActionFillEmptyAssistant", params: {} },
          { type: "NodeActionFinishIdle", params: {} },
        ],
      },
    ],
    edges: [
      { from: "start", to: "editor", type: "EdgeAlways" },
      {
        from: "editor",
        to: "end",
        type: "EdgeWhen",
        params: {
          source: "node",
          turnKey: "routeTarget",
          equals: "done",
        },
      },
    ],
  });
}

type EditorAiSession = {
  editorSessionId: string;
  graphId: string;
  contextId: string;
  session: Session;
  traceHistory: Message[];
  status: FsmEditorAiTraceStatus;
  progressText: string;
  activeTurnStartIndex: number | null;
  pendingUserPreview: Message | null;
  snapshotTimer: ReturnType<typeof setTimeout> | null;
  abort: AbortController | null;
  updatedAt: number;
};

type ResolveClientFn = (
  appDataRoot: string,
  projectPath: string,
  providerId?: string,
  options?: { fallbackIfMissing?: boolean },
) => Promise<OpenAiCompatibleClientConfig & { providerId: string }>;

type PendingEditorAsk = {
  editorSessionId: string;
  payload: UserAskRequestPayload;
  resolve: (answer: UserAskAnswer | null) => void;
};

export type FsmEditorAssistant = {
  edit: (req: FsmEditorAiEditRequest) => Promise<FsmEditorAiEditResult>;
  getTranscript: (editorSessionId: string) => FsmEditorAiTranscript;
  respondUserAsk: (req: UserAskResponseRequest) => boolean;
  cancel: (editorSessionId: string) => void;
  dispose: (editorSessionId: string) => Promise<void>;
  disposeAll: () => Promise<void>;
};

function toDisplayMessage(message: Message): Message {
  const cloned = structuredClone(message);
  if (cloned.role === "user") {
    for (const part of cloned.parts) {
      if (part.type === "text" && EDITOR_STATE_PREFIX_RE.test(part.text)) {
        part.text = part.text.replace(EDITOR_STATE_PREFIX_RE, "");
      }
    }
  }
  return cloned;
}

function buildTraceMessages(entry: EditorAiSession): Message[] {
  const out = entry.traceHistory.map((msg) => structuredClone(msg));
  if (entry.activeTurnStartIndex !== null) {
    const liveSlice = entry.session.messages.slice(entry.activeTurnStartIndex);
    if (liveSlice.length > 0) {
      for (const msg of liveSlice) out.push(toDisplayMessage(msg));
    } else if (entry.pendingUserPreview) {
      out.push(structuredClone(entry.pendingUserPreview));
    }
  }
  return out;
}

function clearSnapshotTimer(entry: EditorAiSession): void {
  if (entry.snapshotTimer) {
    clearTimeout(entry.snapshotTimer);
    entry.snapshotTimer = null;
  }
}

function shouldSnapshotOnEvent(event: StreamEvent): boolean {
  const type = event.type;
  return (
    type === "transcript_changed" ||
    type === "tool_call" ||
    type === "tool_finished" ||
    type === "error" ||
    type === "status" ||
    type === "progress"
  );
}

function createEphemeralSession(
  graphId: string,
  workspacePath: string,
  providerId: string,
  model: string,
): Session {
  const now = Date.now();
  return {
    id: `fsm-editor-ai:${randomUUID()}`,
    type: "agent",
    title: `FSM Editor (${graphId})`,
    createdAt: now,
    updatedAt: now,
    status: "idle",
    progressText: "",
    messages: [],
    model,
    providerId,
    workspaceId: "",
    workspacePath,
    pinned: false,
    archived: false,
    archivedAt: null,
    contextUsage: { usedTokens: 0 },
    plan: null,
    composerInfinite: true,
    fsmBlackboard: null,
  };
}

function createScopedGraphLibraryPort(
  contextId: string,
  workspacePath: string,
  sessionId: string,
): FsmGraphLibraryPort {
  const owner = { workspacePath, sessionId };
  let queue: Promise<unknown> = Promise.resolve();

  const run = async (
    family: Parameters<FsmGraphLibraryPort["execute"]>[0],
    rawInput: Parameters<FsmGraphLibraryPort["execute"]>[1],
  ) => {
    const input: Record<string, unknown> =
      rawInput && typeof rawInput === "object" ? { ...rawInput } : {};
    const operation =
      typeof input.operation === "string" ? input.operation.trim() : "";

    if (family === "context") {
      if (!ALLOWED_CONTEXT_OPERATIONS.has(operation)) {
        return {
          ok: false,
          code: "FORBIDDEN_OPERATION",
          error:
            "Only in-memory edits to the currently open graph are allowed here.",
        };
      }
      if (operation !== "guide") {
        input.contextId = contextId;
      }
    } else {
      const needsNoContext =
        operation === "catalog" ||
        (operation === "describe" &&
          (typeof input.nodeId !== "string" || !input.nodeId.trim()));
      if (needsNoContext) {
        delete input.contextId;
      } else {
        input.contextId = contextId;
      }
    }

    return executeGraphAuthoring(family, input, owner);
  };

  return {
    execute: (family, rawInput) => {
      const next = queue.then(
        () => run(family, rawInput),
        () => run(family, rawInput),
      );
      queue = next;
      return next;
    },
  };
}

export function computeFsmEditorDiff(
  prevConfig: FSMGraphConfig,
  nextConfig: FSMGraphConfig,
): FsmEditorAiDiff {
  const prevNodes = new Set(prevConfig.nodes.map((node) => node.id));
  const nextNodes = new Set(nextConfig.nodes.map((node) => node.id));
  const addedNodeIds = [...nextNodes].filter((id) => !prevNodes.has(id));
  const removedNodeIds = [...prevNodes].filter((id) => !nextNodes.has(id));

  const prevEdgeKeys = new Set(
    prevConfig.edges.map((edge) => `${edge.from}->${edge.to}`),
  );
  const nextEdgeKeys = new Set(
    nextConfig.edges.map((edge) => `${edge.from}->${edge.to}`),
  );
  const addedEdges = [...nextEdgeKeys].filter((key) => !prevEdgeKeys.has(key));
  const removedEdges = [...prevEdgeKeys].filter((key) => !nextEdgeKeys.has(key));

  return {
    addedNodeIds,
    removedNodeIds,
    addedEdges,
    removedEdges,
    netNodes: nextConfig.nodes.length - prevConfig.nodes.length,
    netEdges: nextConfig.edges.length - prevConfig.edges.length,
  };
}

function hasRecordChanged(
  prev: FsmGraphLibraryRecord,
  next: FsmGraphLibraryRecord,
): boolean {
  if ((prev.name ?? "") !== (next.name ?? "")) return true;
  if ((prev.description ?? "") !== (next.description ?? "")) return true;
  if ((prev.color ?? "") !== (next.color ?? "")) return true;
  return JSON.stringify(prev.config) !== JSON.stringify(next.config);
}

function nodeDisplayLabel(config: FSMGraphConfig, nodeId: string): string {
  const match = config.nodes.find((node) => node.id === nodeId);
  const name = match?.name?.trim();
  return name || nodeId;
}

function formatNameList(names: string[], preferZh: boolean): string {
  const shown = names.slice(0, 3);
  if (preferZh) {
    const joined = shown.map((name) => `「${name}」`).join("");
    return names.length > 3 ? `${joined}等 ${names.length} 个步骤` : joined;
  }
  if (names.length > 3) {
    return `${shown.join(", ")}, and ${names.length - 3} more`;
  }
  if (shown.length === 1) return shown[0]!;
  if (shown.length === 2) return `${shown[0]} and ${shown[1]}`;
  return `${shown[0]}, ${shown[1]}, and ${shown[2]}`;
}

function buildHumanFallbackSummary(
  prevConfig: FSMGraphConfig,
  nextConfig: FSMGraphConfig,
  diff: FsmEditorAiDiff,
  changed: boolean,
  preferZh: boolean,
): string {
  if (!changed) {
    return preferZh
      ? "未对当前图做任何修改，请更具体地描述要添加或调整的步骤。"
      : "No edits were applied. Try describing the specific steps to add or update.";
  }

  const addedCount = diff.addedNodeIds.length;
  const removedCount = diff.removedNodeIds.length;
  const edgesChanged =
    diff.addedEdges.length > 0 ||
    diff.removedEdges.length > 0 ||
    diff.netEdges !== 0;

  if (addedCount > 0 && removedCount > 0) {
    return preferZh
      ? `已新增 ${addedCount} 个步骤、移除 ${removedCount} 个步骤。`
      : `Added ${addedCount} ${addedCount === 1 ? "step" : "steps"} and removed ${removedCount}.`;
  }
  if (addedCount > 0) {
    const names = diff.addedNodeIds.map((id) => nodeDisplayLabel(nextConfig, id));
    const list = formatNameList(names, preferZh);
    if (preferZh) {
      return edgesChanged ? `已新增${list}并更新连线。` : `已新增${list}。`;
    }
    return edgesChanged
      ? `Added ${list} and updated connections.`
      : `Added ${list}.`;
  }
  if (removedCount > 0) {
    const names = diff.removedNodeIds.map((id) => nodeDisplayLabel(prevConfig, id));
    const list = formatNameList(names, preferZh);
    if (preferZh) {
      return edgesChanged ? `已移除${list}并更新连线。` : `已移除${list}。`;
    }
    return edgesChanged
      ? `Removed ${list} and updated connections.`
      : `Removed ${list}.`;
  }
  if (edgesChanged) {
    return preferZh
      ? "已调整步骤之间的流转连线。"
      : "Updated connections between steps.";
  }
  return preferZh ? "已更新现有步骤配置。" : "Updated existing step settings.";
}

function firstReadableSentence(text: string): string {
  const cleaned = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  const match = cleaned.match(/^.+?(?:[。！？]|[.!?](?=\s|$))/);
  return (match ? match[0] : cleaned).trim();
}

export function sanitizeAssistantSummary(input: {
  rawText: string;
  userPrompt: string;
  prevConfig: FSMGraphConfig;
  nextConfig: FSMGraphConfig;
  diff: FsmEditorAiDiff;
  changed: boolean;
}): string {
  const preferZh = CJK_RE.test(input.userPrompt);
  const fallback = buildHumanFallbackSummary(
    input.prevConfig,
    input.nextConfig,
    input.diff,
    input.changed,
    preferZh,
  );
  const raw = input.rawText.trim();
  if (!raw || TECHNICAL_SUMMARY_RE.test(raw)) {
    return fallback;
  }
  const sentence = firstReadableSentence(raw);
  if (!sentence || TECHNICAL_SUMMARY_RE.test(sentence)) {
    return fallback;
  }
  const maxLen = CJK_RE.test(sentence) ? 72 : 130;
  if (sentence.length > maxLen) {
    return fallback;
  }
  return sentence;
}

function extractRawAssistantText(
  messages: Message[],
  startIndex: number,
): string {
  for (let i = messages.length - 1; i >= startIndex; i--) {
    const message = messages[i];
    if (!message || message.role !== "assistant") continue;
    const text = message.parts
      .filter(
        (part): part is Extract<Message["parts"][number], { type: "text" }> =>
          part.type === "text",
      )
      .map((part) => part.text)
      .join("\n")
      .trim();
    if (text) return text;
  }
  return "";
}

function summarizeGraphForPrompt(config: FSMGraphConfig): string {
  const nodes = config.nodes.map((node) => {
    const label = node.name && node.name !== node.id ? ` (${node.name})` : "";
    const flags = [
      node.id === config.entryNodeId ? "entry" : "",
      node.id === (config.terminalNodeId ?? "end") ? "terminal" : "",
      node.selfLoop ? "selfLoop" : "",
      `${node.actions?.length ?? 0} actions`,
    ].filter(Boolean);
    return `- ${node.id}${label}: ${flags.join(", ")}`;
  });
  const edges = config.edges.map((edge) => `- ${edge.from} -> ${edge.to} (${edge.type})`);
  return [
    `Nodes (${config.nodes.length}):`,
    ...nodes,
    `Edges (${config.edges.length}):`,
    ...(edges.length > 0 ? edges : ["- (none)"]),
  ].join("\n");
}

function buildTurnUserPrompt(input: {
  contextId: string;
  revision: number;
  graphName: string;
  kind: "interactive" | "workflow";
  config: FSMGraphConfig;
  selectedNodeId: string | null;
  prompt: string;
}): string {
  const header = [
    `contextId: ${input.contextId}`,
    `expectedRevision: ${input.revision}`,
    `graphName: ${input.graphName}`,
    `kind: ${input.kind}`,
  ];
  const focus = input.selectedNodeId?.trim();
  if (focus) {
    header.push(`focusedNodeId: ${focus}`);
  }
  return [
    "[Editor State]",
    ...header,
    summarizeGraphForPrompt(input.config),
    "",
    "[Request]",
    input.prompt,
  ].join("\n");
}

function isAbortError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === "AbortError" || /abort|cancel/i.test(error.message);
}

export function createFsmEditorAssistant(deps: {
  appDataRoot: string;
  getWorkspacePath: () => Promise<string>;
  resolveClient: ResolveClientFn;
  streamChat?: StreamChatFn;
  runAgentTurn?: typeof runAgentTurn;
  onStream?: (payload: FsmEditorAiStreamPayload) => void;
}): FsmEditorAssistant {
  const executeTurn = deps.runAgentTurn ?? runAgentTurn;
  const sessions = new Map<string, EditorAiSession>();
  const pendingAsks = new Map<string, PendingEditorAsk>();
  const editorGraphConfig = createEditorAssistantGraphConfig();

  function listPendingAsks(editorSessionId: string): UserAskRequestPayload[] {
    const out: UserAskRequestPayload[] = [];
    for (const item of pendingAsks.values()) {
      if (item.editorSessionId === editorSessionId) {
        out.push(structuredClone(item.payload));
      }
    }
    return out;
  }

  function cancelPendingAsks(editorSessionId: string): void {
    const targets: PendingEditorAsk[] = [];
    for (const item of pendingAsks.values()) {
      if (item.editorSessionId === editorSessionId) {
        targets.push(item);
      }
    }
    for (const item of targets) {
      item.resolve(null);
    }
  }

  function createInteractiveEditorGate(
    entry: EditorAiSession,
    turnSignal: AbortSignal,
  ): PermissionGateState {
    return {
      fullPermissionsEnabled: true,
      enableFullPermissions: () => {},
      requestConfirmation: async () => false,
      requestUserAsk: (input) => {
        if (turnSignal.aborted || input.signal?.aborted) {
          return Promise.resolve(null);
        }
        const requestId = randomUUID();
        const payload: UserAskRequestPayload = {
          requestId,
          sessionId: entry.session.id,
          toolCallId: input.toolCallId,
          question: input.question,
          ...(input.detail ? { detail: input.detail } : {}),
          options: [...input.options],
          ...(input.optionDetails ? { optionDetails: input.optionDetails } : {}),
          allowCustom: input.allowCustom,
          allowMultiple: input.allowMultiple === true,
        };
        return new Promise<UserAskAnswer | null>((resolve) => {
          let settled = false;
          const cleanup = (): void => {
            turnSignal.removeEventListener("abort", onAbort);
            input.signal?.removeEventListener("abort", onAbort);
          };
          const finish = (
            answer: UserAskAnswer | null,
            emitUpdate: boolean,
          ): void => {
            if (settled) return;
            settled = true;
            pendingAsks.delete(requestId);
            cleanup();
            if (emitUpdate && sessions.get(entry.editorSessionId) === entry) {
              if (entry.status === "running") {
                entry.progressText = "Editing graph…";
              }
              emitSnapshotNow(entry);
            }
            resolve(answer);
          };
          const onAbort = (): void => finish(null, false);
          turnSignal.addEventListener("abort", onAbort, { once: true });
          input.signal?.addEventListener("abort", onAbort, { once: true });
          pendingAsks.set(requestId, {
            editorSessionId: entry.editorSessionId,
            payload,
            resolve: (answer) => finish(answer, !turnSignal.aborted),
          });
          if (sessions.get(entry.editorSessionId) === entry) {
            emitSnapshotNow(entry);
          }
        });
      },
    };
  }

  function emitSnapshotNow(entry: EditorAiSession): void {
    clearSnapshotTimer(entry);
    const activeAsks = listPendingAsks(entry.editorSessionId);
    deps.onStream?.({
      editorSessionId: entry.editorSessionId,
      kind: "snapshot",
      status: entry.status,
      messages: buildTraceMessages(entry),
      ...(entry.progressText ? { progressText: entry.progressText } : {}),
      ...(activeAsks.length > 0 ? { pendingAsks: activeAsks } : {}),
    });
  }

  function scheduleSnapshot(entry: EditorAiSession): void {
    if (!deps.onStream || entry.snapshotTimer) return;
    entry.snapshotTimer = setTimeout(() => {
      entry.snapshotTimer = null;
      emitSnapshotNow(entry);
    }, TRACE_SNAPSHOT_THROTTLE_MS);
  }

  function commitTurnTrace(entry: EditorAiSession, trailingError?: string): void {
    const combined = buildTraceMessages(entry);
    if (trailingError) {
      const text = `Error: ${trailingError}`;
      const last = combined[combined.length - 1];
      const alreadyShown =
        last &&
        last.parts.some(
          (part) => part.type === "text" && part.text.includes(trailingError),
        );
      if (!alreadyShown) {
        combined.push({
          id: randomUUID(),
          role: "assistant",
          createdAt: Date.now(),
          parts: [{ type: "text", text }],
        });
      }
    }
    entry.traceHistory = combined;
    entry.activeTurnStartIndex = null;
    entry.pendingUserPreview = null;
  }

  async function pruneIdleSessions(keepId: string): Promise<void> {
    if (sessions.size <= MAX_IDLE_SESSIONS) return;
    const candidates = [...sessions.values()]
      .filter((entry) => entry.editorSessionId !== keepId && !entry.abort)
      .sort((a, b) => a.updatedAt - b.updatedAt);
    const excess = sessions.size - MAX_IDLE_SESSIONS;
    for (const stale of candidates.slice(0, excess)) {
      clearSnapshotTimer(stale);
      sessions.delete(stale.editorSessionId);
      await disposeEphemeralGraphContext(stale.contextId);
    }
  }

  return {
    async edit(req: FsmEditorAiEditRequest): Promise<FsmEditorAiEditResult> {
      const editorSessionId = req.editorSessionId?.trim();
      if (!editorSessionId) {
        throw new Error("Missing editorSessionId.");
      }
      const graphId = req.graphId?.trim() || req.record?.id?.trim() || "";
      if (!graphId || !req.record) {
        throw new Error("Missing graph record.");
      }
      if (isBuiltinGraphId(graphId)) {
        throw new Error("Built-in graphs are read-only. Fork it first to edit with AI.");
      }
      const prompt = req.prompt?.trim() ?? "";
      if (!prompt) {
        throw new Error("Prompt is empty.");
      }

      const workspacePath = (await deps.getWorkspacePath()) || "";
      const hasExplicitProvider =
        typeof req.providerId === "string" && req.providerId.trim().length > 0;
      const client = await deps.resolveClient(
        deps.appDataRoot,
        workspacePath,
        hasExplicitProvider ? req.providerId : undefined,
        { fallbackIfMissing: !hasExplicitProvider },
      );
      const settings = await readWorkspaceSettings(deps.appDataRoot);

      let entry = sessions.get(editorSessionId);
      if (entry?.abort) {
        throw new Error("An AI edit is already running for this graph.");
      }
      if (entry && entry.graphId !== graphId) {
        sessions.delete(editorSessionId);
        await disposeEphemeralGraphContext(entry.contextId);
        entry = undefined;
      }

      const synced = await syncEphemeralGraphContext({
        ...(entry?.contextId ? { contextId: entry.contextId } : {}),
        record: req.record,
        workspacePath,
      });
      const baseline = await readEphemeralGraphContext(synced.contextId);

      if (!entry) {
        entry = {
          editorSessionId,
          graphId,
          contextId: synced.contextId,
          session: createEphemeralSession(
            graphId,
            workspacePath,
            client.providerId,
            client.model,
          ),
          traceHistory: [],
          status: "idle",
          progressText: "",
          activeTurnStartIndex: null,
          pendingUserPreview: null,
          snapshotTimer: null,
          abort: null,
          updatedAt: Date.now(),
        };
        sessions.set(editorSessionId, entry);
      } else {
        entry.contextId = synced.contextId;
        entry.session.workspacePath = workspacePath;
        entry.session.providerId = client.providerId;
        entry.session.model = client.model;
        entry.updatedAt = Date.now();
      }

      const abort = new AbortController();
      entry.abort = abort;
      const prevMessageCount = entry.session.messages.length;
      entry.status = "running";
      entry.progressText = "Editing graph…";
      entry.activeTurnStartIndex = prevMessageCount;
      entry.pendingUserPreview = {
        id: randomUUID(),
        role: "user",
        createdAt: Date.now(),
        parts: [{ type: "text", text: prompt }],
      };
      emitSnapshotNow(entry);

      const kind = normalizeFSMGraphKind(baseline.record.config.kind);
      const turnPrompt = buildTurnUserPrompt({
        contextId: synced.contextId,
        revision: synced.revision,
        graphName: baseline.record.name,
        kind,
        config: baseline.record.config,
        selectedNodeId: req.selectedNodeId ?? null,
        prompt,
      });

      const activeEntry = entry;
      try {
        const result = await executeTurn({
          session: entry.session,
          userText: turnPrompt,
          client,
          gate: createInteractiveEditorGate(entry, abort.signal),
          createId: () => randomUUID(),
          signal: abort.signal,
          knowledgeCatalogPrompt: "",
          resolvePersona: () => ({
            soul: "",
            agent: EDITOR_AI_SYSTEM_PROMPT,
            memory: { label: "MEMORY", body: "" },
            lean: true,
          }),
          unlimitedTurnBudgets: true,
          contextLimitTokens: resolveContextLimitTokens(settings),
          compactTriggerRatio: resolveCompactTriggerRatio(settings),
          iterationProtectRawIterationCount:
            resolveIterationProtectRawIterationCount(settings),
          iterationProtectTokenRatio:
            resolveIterationProtectTokenRatio(settings),
          autoSkillSummarize: false,
          runMode: "custom",
          fsmGraphConfig: editorGraphConfig,
          toolPredicate: (name) => ALLOWED_TOOL_NAMES.has(name),
          fsmGraphLibrary: createScopedGraphLibraryPort(
            synced.contextId,
            workspacePath,
            entry.session.id,
          ),
          onEvent: (event) => {
            if (abort.signal.aborted) return;
            if (event.type === "text_delta" && event.text) {
              deps.onStream?.({
                editorSessionId,
                kind: "delta",
                channel: "text",
                text: event.text,
              });
              return;
            }
            if (event.type === "reasoning_delta" && event.text) {
              deps.onStream?.({
                editorSessionId,
                kind: "delta",
                channel: "reasoning",
                text: event.text,
              });
              return;
            }
            if (event.type === "progress" && typeof event.text === "string") {
              activeEntry.progressText = event.text;
            }
            if (shouldSnapshotOnEvent(event)) {
              scheduleSnapshot(activeEntry);
            }
          },
          ...(deps.streamChat ? { streamChat: deps.streamChat } : {}),
        });

        if (abort.signal.aborted || result.status === "cancelled") {
          commitTurnTrace(entry);
          entry.status = "cancelled";
          entry.progressText = "";
          entry.session.messages.length = prevMessageCount;
          entry.session.status = "idle";
          entry.session.progressText = "";
          emitSnapshotNow(entry);
          return { status: "cancelled" };
        }

        if (result.status === "error") {
          const errorDetail =
            entry.session.progressText?.trim() || "Failed to edit graph.";
          commitTurnTrace(entry, errorDetail);
          entry.status = "error";
          entry.progressText = errorDetail;
          entry.session.messages.length = prevMessageCount;
          entry.session.status = "idle";
          entry.session.progressText = "";
          emitSnapshotNow(entry);
          throw new Error(errorDetail);
        }

        const updated = await readEphemeralGraphContext(synced.contextId);
        const changed =
          updated.revision !== synced.revision &&
          hasRecordChanged(baseline.record, updated.record);
        const diff = computeFsmEditorDiff(
          baseline.record.config,
          updated.record.config,
        );
        const rawText = extractRawAssistantText(
          entry.session.messages,
          prevMessageCount,
        );
        const summary = sanitizeAssistantSummary({
          rawText,
          userPrompt: prompt,
          prevConfig: baseline.record.config,
          nextConfig: updated.record.config,
          diff,
          changed,
        });
        commitTurnTrace(entry);
        entry.status = "idle";
        entry.progressText = "";
        entry.updatedAt = Date.now();
        emitSnapshotNow(entry);
        void pruneIdleSessions(editorSessionId);

        return {
          status: "ok",
          changed,
          record: updated.record,
          validation: updated.validation,
          summary,
          diff,
        };
      } catch (error) {
        const cancelled = abort.signal.aborted || isAbortError(error);
        const errMessage =
          error instanceof Error ? error.message : "Failed to edit graph.";
        if (entry.activeTurnStartIndex !== null) {
          commitTurnTrace(entry, cancelled ? undefined : errMessage);
        }
        entry.status = cancelled ? "cancelled" : "error";
        entry.progressText = cancelled ? "" : errMessage;
        entry.session.messages.length = prevMessageCount;
        entry.session.status = "idle";
        entry.session.progressText = "";
        emitSnapshotNow(entry);
        if (cancelled) {
          return { status: "cancelled" };
        }
        throw error instanceof Error ? error : new Error(errMessage);
      } finally {
        cancelPendingAsks(editorSessionId);
        clearSnapshotTimer(entry);
        if (entry.abort === abort) {
          entry.abort = null;
        }
        if (!sessions.has(editorSessionId)) {
          await disposeEphemeralGraphContext(synced.contextId);
        }
      }
    },

    getTranscript(editorSessionId: string): FsmEditorAiTranscript {
      const entry = sessions.get(editorSessionId?.trim());
      if (!entry) {
        return { status: "idle", messages: [] };
      }
      const activeAsks = listPendingAsks(entry.editorSessionId);
      return {
        status: entry.status,
        messages: buildTraceMessages(entry),
        ...(entry.progressText ? { progressText: entry.progressText } : {}),
        ...(activeAsks.length > 0 ? { pendingAsks: activeAsks } : {}),
      };
    },

    respondUserAsk(req: UserAskResponseRequest): boolean {
      const requestId = typeof req?.requestId === "string" ? req.requestId.trim() : "";
      if (!requestId) return false;
      const pending = pendingAsks.get(requestId);
      if (!pending) return false;
      pending.resolve(parseUserAskAnswer(req));
      return true;
    },

    cancel(editorSessionId: string): void {
      const key = editorSessionId?.trim();
      if (!key) return;
      const entry = sessions.get(key);
      entry?.abort?.abort();
      cancelPendingAsks(key);
    },

    async dispose(editorSessionId: string): Promise<void> {
      const key = editorSessionId?.trim();
      if (!key) return;
      const entry = sessions.get(key);
      if (!entry) return;
      clearSnapshotTimer(entry);
      sessions.delete(key);
      entry.abort?.abort();
      cancelPendingAsks(key);
      await disposeEphemeralGraphContext(entry.contextId);
    },

    async disposeAll(): Promise<void> {
      const entries = [...sessions.values()];
      sessions.clear();
      for (const entry of entries) {
        clearSnapshotTimer(entry);
        entry.abort?.abort();
        cancelPendingAsks(entry.editorSessionId);
      }
      await Promise.all(
        entries.map((entry) => disposeEphemeralGraphContext(entry.contextId)),
      );
    },
  };
}
