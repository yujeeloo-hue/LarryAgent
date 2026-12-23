import { randomUUID } from "node:crypto";
import { CocoEngine, type CocoContext } from "../coco/engine.js";
import { gitHeadFact } from "../coco/gitFacts.js";
import { CocoProjectLockManager } from "../coco/projectLock.js";
import { CocoRepository } from "../coco/repository.js";
import { inCocoScope, sameExecutionAuthority } from "../coco/scope.js";
import { isGlobalCocoWorkspace, isTeammateWork } from "../coco/teammates.js";
import { isTeammateWorkspaceId } from "../workspace/types.js";
import { CocoToolRuntime } from "../coco/toolRuntime.js";
import { validateSettings } from "../coco/validation.js";
import type { CocoCommand, CocoMcpEvent, CocoSchedule, CocoSettings, CocoSnapshot, CocoWork } from "../coco/types.js";
import type { ToolApprovalRequestPayload, UserAskRequestPayload } from "../agent/ipcTypes.js";
import type { UserAskAnswer } from "../shared/askUser.js";
import { mcpManager } from "../mcp/manager.js";
import { addNotificationListener } from "../events/notificationCenter.js";
import { pluginRuntime } from "../plugins/runtime.js";
import type {
  PluginCocoReplyRequest,
  PluginCocoReplyResult,
  PluginCocoWakeOption,
} from "../plugins/types.js";
import { getCocoPrompt } from "../settings/promptDefaults.js";
import {
  createCocoPluginBridge,
  type CocoPluginGuardEvaluator,
  type CocoPluginStrictConfirmer,
} from "./cocoPluginBridge.js";
import { runCocoBackground } from "./cocoBackground.js";
import { cocoBackgroundTasks, pruneFinishedBackgroundSessions } from "./cocoBackgroundTasks.js";
import { createCocoAwareness } from "./cocoAwareness.js";
import { createCocoConversation, type CocoNetworkAccess } from "./cocoConversation.js";
import { createCocoAssign } from "./cocoAssign.js";
import { createCocoMentionReply } from "./cocoMention.js";
import { COCO_DECISION_TIMEOUT_MS, COCO_TEAMMATE_DECISION_TIMEOUT_MS, createCocoDecide, resolveTeammateApproval, resolveTeammateAskAnswer } from "./cocoDecide.js";
import { TOOL_APPROVAL_OPTIONS, parseToolApproval, requiresUserApproval, toolApprovalQuestion } from "../coco/toolApproval.js";
import { createCocoEventSources } from "./cocoEventSources.js";
import { createCocoMemory, ensureCocoHome, ensureTeammateWorkspace, resetCocoAutonomousPrompt } from "./cocoHome.js";
import { createCocoProfile } from "./cocoProfile.js";
import { createCocoTeammateStore } from "./cocoTeammates.js";
import { createCocoExecution } from "./cocoExecution.js";
import { createCocoWorkResults } from "./cocoWorkResults.js";
import { backfillCocoSessionSources } from "./cocoSessionSource.js";
import { createCocoWakeSources } from "./cocoWakeSources.js";
import { projectVcsFact } from "../coco/vcsFacts.js";
import { migrateLegacyLoops } from "./cocoLegacyMigration.js";
import { meteredStream } from "./cocoMetering.js";
import { createCocoModel } from "./cocoModel.js";
import { createCocoRecover } from "./cocoRecovery.js";
import { retainCocoHistory } from "./cocoRetention.js";
import type { CocoServiceDeps } from "./cocoServiceDeps.js";
import { addAgentStreamSink, removeAgentStreamSink, type SessionStore } from "./sessionRuntime.js";
import { createCocoActivityFeed, trailing } from "./cocoActivityFeed.js";
import type { CocoActivity } from "../coco/activity.js";

const STREAM_NOISE = new Set(["text_delta", "reasoning_delta", "tool_call_delta", "usage", "context_display", "progress", "subagent_live", "tool_live"]);

export function createCocoContextBuilder(
  store: SessionStore,
  repository: CocoRepository,
): (settings: CocoSettings, schedule?: CocoSchedule) => CocoContext {
  return (settings, schedule) => {
    const workspaces = store.listWorkspaces().filter(w => inCocoScope(settings, w.id, schedule));
    const sessions = store.listSessions().filter(s => !s.archived && (workspaces.some(w => w.id === s.workspaceId) || (!schedule && isGlobalCocoWorkspace(s.workspaceId) && s.source === "coco"))).map(s => ({ id: s.id, workspaceId: s.workspaceId, title: s.title, status: s.status, updatedAt: s.updatedAt }));
    const mcpEvents = repository.list<CocoMcpEvent>("mcpEvent").slice(-20);
    return { workspaces: workspaces.map(w => ({ id: w.id, name: w.name, path: w.path })), sessions, changes: workspaces.map(w => ({ workspaceId: w.id, git: gitHeadFact(w.path) })), ...(mcpEvents.length ? { mcpEvents } : {}) };
  };
}

const HANDOVER_PLACEHOLDERS = ["title", "status", "workspace", "sessionId"] as const;

function renderCocoHandoverPrompt(values: Record<(typeof HANDOVER_PLACEHOLDERS)[number], string>): string {
  return HANDOVER_PLACEHOLDERS.reduce((text, key) => text.split(`{{${key}}}`).join(values[key]), getCocoPrompt("handover")).trim();
}

export type CocoPluginRuntimePort = {
  listCocoWakePlugins(): PluginCocoWakeOption[];
  hasAllowedPermission(pluginDir: string, permission: "coco.wake"): boolean;
  ensurePluginStartedForCoco(pluginDir: string): Promise<boolean>;
  listPluginRegisteredTools(pluginDir: string): Array<{ name: string; registryName: string; description: string }>;
  sendCocoReplyToPlugin(pluginDir: string, req: PluginCocoReplyRequest, signal?: AbortSignal): Promise<PluginCocoReplyResult>;
};

export function createCocoService(root: string, store: SessionStore, notify?: (title: string, text: string) => void, tools = new CocoToolRuntime(), options: { proactive?: boolean; projectAwareness?: boolean; onActivity?: (activity: CocoActivity) => void; onChanged?: () => void; network?: CocoNetworkAccess; peerInboundDone?: import("../coco/engine.js").CocoPorts["peerInboundDone"]; confirmPluginWakeEvent?: CocoPluginStrictConfirmer; evaluatePluginGuard?: CocoPluginGuardEvaluator; pluginWakeCoalesceMs?: number; pluginRuntimePort?: CocoPluginRuntimePort } = {}) {
  const repository = new CocoRepository(store.database);
  backfillCocoSessionSources(store, repository);
  let alive = true;
  const context = createCocoContextBuilder(store, repository);
  const home = ensureCocoHome(root, store.database);
  const teammateStore = createCocoTeammateStore(home);
  let engineRef: CocoEngine | undefined;
  const projectLocks = new CocoProjectLockManager({
    isSessionRunning: sessionId =>
      store.isTurnActive(sessionId) && !(engineRef?.decisionParkedSessionIds().has(sessionId) ?? false),
    onReleased: () => {
      if (alive && engineRef) engineRef.notifyWorkspaceUnlocked();
    },
  });
  const deps: CocoServiceDeps = { root, store, repository, tools, teammates: teammateStore, cocoName: () => profile.name(), projectLocks, onChanged: () => notifyChanged(), alive: () => alive, engine: () => engine, context };
  const model = createCocoModel(deps);
  const { execute, followup } = createCocoExecution(deps);
  const workResults = createCocoWorkResults(deps);
  const sources = createCocoEventSources(deps);
  const memory = createCocoMemory({ home, repository, timezone: () => engine.settings().timezone });
  const profile = createCocoProfile(
    home,
    repository,
    memory,
    teammateStore,
    () => (engineRef?.snapshot().teammates ?? []).map(member => member.name),
  );
  const awareness = createCocoAwareness({ ...deps, memory, home });
  const awarenessOn = options.proactive !== false && options.projectAwareness !== false;
  const deferredTimers = new Set<ReturnType<typeof setTimeout>>();
  const clearDeferredTimers = (): void => {
    for (const timer of deferredTimers) clearTimeout(timer);
    deferredTimers.clear();
  };
  const scheduleDeferred = (fn: () => void): void => {
    if (!alive) return;
    const timer = setTimeout(() => {
      deferredTimers.delete(timer);
      if (!alive) return;
      fn();
    }, 0);
    timer.unref?.();
    deferredTimers.add(timer);
  };
  const syncAwareness = (): void => {
    if (!awarenessOn || !alive) return;
    scheduleDeferred(() => {
      void awareness.sync().catch(error => console.warn("[coco] project awareness sync failed", error));
    });
  };
  const pluginPort: CocoPluginRuntimePort = options.pluginRuntimePort ?? pluginRuntime;
  const pluginBridge = createCocoPluginBridge({
    appDataRoot: root,
    isAlive: () => alive && Boolean(engineRef?.ownsExecution()),
    getSettings: () => engine.settings(),
    isBudgetCooling: () => engine.budget.cooling(),
    recordUsage: (tokens, estimated, purpose, requestId) => {
      if (!Number.isFinite(tokens) || tokens < 0) return;
      engine.budget.record({
        id: `${purpose}:${requestId}`,
        tokens,
        estimated,
        purpose,
      });
    },
    recordWake: (entry, wake) => engine.recordWake(entry, wake),
    getPluginDisplayName: (pluginDir) =>
      pluginPort.listCocoWakePlugins().find((p) => p.dir === pluginDir)?.displayName ?? pluginDir,
    hasPluginWakeAllowed: (pluginDir) => pluginPort.hasAllowedPermission(pluginDir, "coco.wake"),
    sendPluginReply: (pluginDir, req, sig) => pluginPort.sendCocoReplyToPlugin(pluginDir, req, sig),
    ...(options.confirmPluginWakeEvent ? { confirmStrictEvent: options.confirmPluginWakeEvent } : {}),
    ...(options.evaluatePluginGuard ? { evaluateGuard: options.evaluatePluginGuard } : {}),
    ...(options.pluginWakeCoalesceMs !== undefined ? { coalesceMs: options.pluginWakeCoalesceMs } : {}),
  });
  const unsubPluginRegistry = addNotificationListener((event) => {
    if (!alive) return;
    if (event.eventName === "plugin/registry_changed" || event.eventName === "plugin/status_changed") {
      notifyChanged();
    }
  });
  const wakeSources = createCocoWakeSources({ alive: () => alive, engine: () => engine, context, onWorkspaceChanged: syncAwareness });
  const chat = createCocoConversation({ root, store, repository, tools, home, memory, projectLocks, settings: () => engine.settings(), context: () => context(engine.settings()), teammates: () => engine.teammateBriefs(), ownsExecution: () => alive && engine.ownsExecution(), cocoName: () => profile.name(), pluginReply: { send: pluginBridge.sendReply }, decisionParkedSessionIds: () => engine.decisionParkedSessionIds(), budget: () => engine.budget.state(), stream: meteredStream, ...(options.network ? { network: options.network } : {}) });
  const decide = createCocoDecide(deps);
  const assign = createCocoAssign(deps);
  const mentionReply = createCocoMentionReply(deps);
  const pendingHandovers = new Set<string>();
  const handoverMessages = new Map<string, string>();
  const clearStartedHandovers = (): void => {
    if (!handoverMessages.size && !pendingHandovers.size) return;
    if (!engine.settings().enabled) {
      handoverMessages.clear();
      pendingHandovers.clear();
      return;
    }
    const activeChatMessageId = engine.snapshot().chatJob?.messageId;
    const queuedChatMessageIds = new Set(
      repository
        .pending<{ kind?: string; status?: string; messageId?: string }>("job")
        .filter(job => job.kind === "chat" && job.status === "queued" && typeof job.messageId === "string")
        .map(job => job.messageId!),
    );
    for (const [msgId, sessionId] of [...handoverMessages.entries()]) {
      if (activeChatMessageId === msgId || !queuedChatMessageIds.has(msgId)) {
        handoverMessages.delete(msgId);
        pendingHandovers.delete(sessionId);
      }
    }
  };
  const engine: CocoEngine = new CocoEngine(repository, {
    cleanup: async (settings, signal, usage) => {
      const unchanged = (): boolean => alive && engine.ownsExecution() && !signal.aborted && engine.settings().historyRetentionDays === settings.historyRetentionDays;
      const canContinue = (): boolean => unchanged() && engine.settings().enabled && !engine.budget.cooling();
      await retainCocoHistory({ store, repository, settings, signal, now: Date.now(), canContinue, summarize: async (slice, operationId) => {
        const value = await runCocoBackground({ root, store, repository, purpose: "retention", operationId, workspaceId: slice.workspaceId, providerId: settings.providerId, signal,
          valid: () => unchanged() && sameExecutionAuthority(engine.settings(), settings),
          stream: meteredStream(signal, usage), requireReadField: "retentionSource",
          input: { sessionId: slice.sessionId, cutoff: slice.cutoff, retentionSource: JSON.stringify({ messages: slice.messages, previousSummary: slice.previousSummary }) },
          prompt: getCocoPrompt("retention") }) as { summary?: unknown };
        if (typeof value?.summary !== "string") throw new Error("No reliable history summary was produced; original details were kept.");
        return { summary: value.summary };
      } });
    },
    ...(awarenessOn ? { project: { pending: awareness.pending, nextReadyAt: awareness.nextReadyAt, run: awareness.run } } : {}),
    vcs: async projects => Object.fromEntries(await Promise.all(projects.map(async p => [p.id, await projectVcsFact(p.path)] as const))),
    projectDocNote: entry => entry.doc === "PROJECT.md" ? awareness.docNote(entry.workspaceId, entry.at) : undefined,
    resetAutonomousPrompt: () => resetCocoAutonomousPrompt(home),
    scopeChanged: syncAwareness,
    conversation: chat.converse, chatState: chat.state, chatStatus: chat.status, chatControl: chat.control, notice: chat.notice,
    ...(options.network ? { network: options.network } : {}),
    ...(options.peerInboundDone ? { peerInboundDone: options.peerInboundDone } : {}),
    changed: () => { activity.schedule(); notifyChanged(); clearStartedHandovers(); ensureChatSession(); },
    ensurePluginsReady: async (dirs) => {
      await Promise.all(dirs.map((dir) => pluginPort.ensurePluginStartedForCoco(dir).catch(() => false)));
    },
    pluginToolsForBriefing: (dir) => pluginPort.listPluginRegisteredTools(dir),
    backgroundTasks: () => cocoBackgroundTasks(repository, store, store.listWorkspaces().filter(workspace => inCocoScope(engine.settings(), workspace.id)).map(workspace => workspace.id)),
    settingsOptions: () => ({ mcpOptions: mcpManager.listToolOptions(), workspaceOptions: store.listWorkspaces().map(w => ({ id: w.id, name: w.name })), pluginWakeOptions: pluginPort.listCocoWakePlugins() }),
    context, model, decide, assign, mentionReply, execute, followup,
    isWorkspaceLocked: (workspaceId, exclude) => projectLocks.isLockedByOther(workspaceId, exclude),
    captureResults: async workId => { await workResults.capture(workId); },
    resumeBudgetHold: async sessionId => {
      const session = store.listSessions().find(s => s.id === sessionId);
      if (!session || session.status !== "paused") return;
      const result = await store.resumeTurn({
        sessionId,
        fullPermissions: true,
        note: "Continuing after automation budget reset.",
        startContinuation: false,
      });
      if (!result.ok && result.reason !== "not_paused") throw new Error(result.reason ?? "Could not clear the budget pause");
    },
    recover: createCocoRecover(deps, { model }),
    teammateStore: {
      ...teammateStore,
      ensureWorkspace: (memberId, name) => { ensureTeammateWorkspace(root, store.database, memberId, name); },
    },
    ...(notify ? { notify } : {}),
  });
  engineRef = engine;
  const activity = createCocoActivityFeed(() => engine.activity(), next => options.onActivity?.(next));
  const notifyChanged = trailing(() => options.onChanged?.(), 200);
  const supervisedSession = (sessionId: string) => {
    if (!alive || !engine.ownsExecution() || !engine.settings().enabled || pendingHandovers.has(sessionId)) return undefined;
    const row = store.listSessions().find(s => s.id === sessionId);
    return row && !row.archived && row.source === "coco" ? row : undefined;
  };
  const findSessionTeammateWork = (sessionId: string): CocoWork | undefined =>
    repository.list<CocoWork>("work").find(work => work.sessionId === sessionId && isTeammateWork(work));
  const isTeammateSession = (sessionId: string, row: { workspaceId: string }): boolean =>
    isTeammateWorkspaceId(row.workspaceId) || Boolean(findSessionTeammateWork(sessionId));
  const decideForSession = (
    row: { workspaceId: string },
    sessionId: string,
    question: unknown,
    viaCoco = false,
  ): Promise<unknown> => {
    const matched = viaCoco ? findSessionTeammateWork(sessionId) : undefined;
    const work = matched ?? ({ workspaceId: row.workspaceId, sessionId } as CocoWork);
    const settings = engine.settings();
    const providerId = viaCoco ? settings.providerId : (settings.fastProviderId || settings.providerId);
    const timeoutMs = viaCoco ? COCO_TEAMMATE_DECISION_TIMEOUT_MS : COCO_DECISION_TIMEOUT_MS;
    const usage = (tokens: number, estimated: boolean, requestId: string): void => {
      if (!Number.isFinite(tokens) || tokens < 0) return;
      engine.budget.record({
        id: `supervise:${sessionId}:${requestId}`,
        tokens,
        estimated,
        purpose: "decision",
        ...(matched?.id ? { workId: matched.id } : {}),
      });
    };
    return decide(
      { work, question, ...(viaCoco ? { viaCoco: true } : {}) },
      AbortSignal.timeout(timeoutMs),
      usage,
      providerId,
    );
  };
  const needsUser = (): "needs-user" => {
    scheduleDeferred(() => { activity.schedule(); notifyChanged(); });
    return "needs-user";
  };
  const superviseDecide = async (sessionId: string, payload: UserAskRequestPayload): Promise<UserAskAnswer | "needs-user" | null> => {
    const row = supervisedSession(sessionId);
    if (!row) return null;
    const teammateTurn = isTeammateSession(sessionId, row);
    if (teammateTurn) {
      let rawResult: unknown;
      try {
        rawResult = await decideForSession(row, sessionId, { ...payload, sessionId, requestKind: "ask_user" }, true);
      } catch (error) {
        rawResult = { action: "needs_user", decisionFailed: true, reason: error instanceof Error ? error.message : String(error) };
      }
      const resolved = resolveTeammateAskAnswer(payload, rawResult);
      if (resolved.kind === "escalate_user") {
        repository.put("supervision", {
          id: randomUUID(),
          at: Date.now(),
          sessionId,
          question: payload,
          action: "needs_user",
          answer: null,
          reason: `[${resolved.category}] ${resolved.reason}`.slice(0, 4000),
        });
        return needsUser();
      }
      repository.put("supervision", {
        id: randomUUID(),
        at: Date.now(),
        sessionId,
        question: payload,
        action: "answer",
        answer: resolved.selected.slice(0, 12000),
        reason: resolved.reason.slice(0, 4000),
      });
      return {
        selected: resolved.selected,
        custom: resolved.custom,
        ...(resolved.selections ? { selections: resolved.selections } : {}),
      };
    }
    let result: { action?: unknown; answer?: unknown; selections?: unknown; reason?: unknown };
    try { result = await decideForSession(row, sessionId, payload) as typeof result; } catch { return needsUser(); }
    const options = Array.isArray(result.selections) ? result.selections.filter((v): v is string => typeof v === "string") : typeof result.answer === "string" ? [result.answer] : [];
    const custom = options.some(value => !payload.options.includes(value));
    const answer = options.join(", ");
    const accepted = result.action === "answer" && options.length > 0 && answer.length <= 12000 && (payload.allowMultiple || options.length === 1) && (!custom || payload.allowCustom);
    repository.put("supervision", { id: randomUUID(), at: Date.now(), sessionId, question: payload, action: accepted ? "answer" : "needs_user", answer: accepted ? answer : null, reason: typeof result.reason === "string" ? result.reason.slice(0, 4000) : "No reliable supervisory answer" });
    return accepted ? { selected: answer, custom, ...(options.length > 1 ? { selections: options } : {}) } : needsUser();
  };
  const superviseApprove = async (sessionId: string, payload: ToolApprovalRequestPayload): Promise<boolean | "needs-user" | null> => {
    const row = supervisedSession(sessionId);
    if (!row) return null;
    const recorded = { question: `Tool approval: ${payload.toolName}`, options: [...TOOL_APPROVAL_OPTIONS], allowCustom: false };
    const teammateTurn = isTeammateSession(sessionId, row);
    if (teammateTurn) {
      let rawResult: unknown;
      try {
        rawResult = await decideForSession(
          row,
          sessionId,
          {
            question: toolApprovalQuestion(payload),
            options: [...TOOL_APPROVAL_OPTIONS],
            allowCustom: false,
            sessionId,
            requestKind: "tool_approval",
            toolName: payload.toolName,
            toolArgs: payload.arguments,
            ...(payload.risk ? { risk: payload.risk } : {}),
            ...(payload.source ? { source: payload.source } : {}),
          },
          true,
        );
      } catch (error) {
        rawResult = { action: "needs_user", reason: String(error) };
      }
      const resolved = resolveTeammateApproval(rawResult);
      if (resolved.kind === "escalate_user") {
        repository.put("supervision", {
          id: randomUUID(),
          at: Date.now(),
          sessionId,
          question: recorded,
          action: "needs_user",
          answer: null,
          reason: `[${resolved.category}] ${resolved.reason}`.slice(0, 4000),
        });
        return needsUser();
      }
      repository.put("supervision", {
        id: randomUUID(),
        at: Date.now(),
        sessionId,
        question: recorded,
        action: "answer",
        answer: resolved.approved ? "Approve" : "Deny",
        reason: resolved.reason.slice(0, 4000),
      });
      return resolved.approved;
    }
    if (requiresUserApproval(payload)) {
      repository.put("supervision", { id: randomUUID(), at: Date.now(), sessionId, question: recorded, action: "needs_user", answer: null, reason: `Fatal risk always goes to the user: ${payload.risk?.reason ?? payload.toolName}` });
      return needsUser();
    }
    let result: { action?: unknown; answer?: unknown; selections?: unknown; reason?: unknown };
    try { result = await decideForSession(row, sessionId, { question: toolApprovalQuestion(payload), options: [...TOOL_APPROVAL_OPTIONS], allowCustom: false }) as typeof result; } catch { return needsUser(); }
    const verdict = parseToolApproval(result);
    repository.put("supervision", { id: randomUUID(), at: Date.now(), sessionId, question: recorded, action: verdict === "needs-user" ? "needs_user" : "answer", answer: verdict === "needs-user" ? null : verdict ? "Approve" : "Deny", reason: typeof result.reason === "string" ? result.reason.slice(0, 4000) : "No reliable supervisory answer" });
    return verdict === "needs-user" ? needsUser() : verdict;
  };
  let releaseSupervision: (() => void) | undefined;
  const bindSupervision = (): void => {
    releaseSupervision?.();
    releaseSupervision = store.setCocoSessionSupervisionHandler({ decide: superviseDecide, approve: superviseApprove, supervises: sessionId => supervisedSession(sessionId) !== undefined });
  };
  let releaseChatQueue: (() => void) | undefined;
  let unsubSessions: (() => void) | undefined;
  const unbindSessions = (): void => { unsubSessions?.(); unsubSessions = undefined; };
  const bindChatQueue = (): void => {
    releaseChatQueue?.();
    releaseChatQueue = store.setCocoChatPromptHandler({
      start: (sessionId, prompt) => {
        if (!alive || !engine.ownsExecution() || !engine.settings().enabled || chat.status()?.sessionId !== sessionId || prompt.attachments.length) return false;
        if (prompt.cocoTeamChatMentionIds) {
          engine.command({ type: "teamChat", text: prompt.userText, mentionIds: prompt.cocoTeamChatMentionIds, workId: prompt.cocoWorkId });
        } else {
          engine.command({ type: "chat", text: prompt.userText, ...(prompt.cocoWorkId ? { workId: prompt.cocoWorkId } : {}), ...(prompt.continuation ? { continuation: prompt.continuation } : {}) });
        }
        return true;
      },
      canInsert: sessionId => alive && chat.status()?.sessionId === sessionId && Boolean(engine.snapshot().chatJob),
      stop: sessionId => {
        if (!alive || chat.status()?.sessionId !== sessionId || !engine.snapshot().chatJob) return false;
        engine.command({ type: "chatControl", action: "stop" });
        return true;
      },
    });
  };
  const ensureChatSession = (): void => {
    if (!alive || !engine.ownsExecution()) return;
    void chat.ensureSession().then(created => { if (created) notifyChanged(); }).catch(error => console.warn("[coco] chat session setup failed", error));
  };
  const watchManagedSession = (sessionId: string): void => {
    if (!alive) return;
    const row = store.listSessions().find(s => s.id === sessionId);
    if (!row || row.archived || row.source !== "coco" || !["idle", "running"].includes(row.status)) return;
    const session = store.getSessionTail(sessionId, { turns: 1 })?.session;
    if (!session || session.pendingUserAsk) return;
    const mode = session.composerRunMode;
    try {
      engine.watchSession({ sessionId, workspaceId: row.workspaceId, title: row.title, providerId: session.providerId, runMode: mode === "plan" || mode === "ask" ? mode : "agent", ...(session.reasoningEffort ? { reasoningEffort: session.reasoningEffort } : {}) });
    } catch (error) { console.warn("[coco] hand-over watch failed", error); }
  };
  const handleManagedSessionCompleted = (sessionId: string): void => {
    if (!alive) return;
    const row = store.listSessions().find(s => s.id === sessionId);
    if (!row || row.archived || row.source !== "coco" || row.status !== "idle") return;
    const session = store.getSessionTail(sessionId, { turns: 1 })?.session;
    if (!session || session.pendingUserAsk) return;
    const lifecycle = store.getTurnLifecycle(sessionId);
    if (lifecycle?.owner === "user" && lifecycle.state === "completed") {
      try {
        if (engine.noteSessionTurnCompleted(sessionId, { startedAt: lifecycle.startedAt, endedAt: lifecycle.endedAt })) return;
      } catch (error) { console.warn("[coco] manual session completion follow-up failed", error); }
    }
    watchManagedSession(sessionId);
  };
  const activitySink = (payload: { sessionId?: string; event: unknown }): void => {
    const event = payload.event as { type?: unknown; reason?: unknown } | null;
    const type = event?.type;
    if (typeof type === "string" && !STREAM_NOISE.has(type)) { activity.schedule(); clearStartedHandovers(); }
    if (type === "user_ask" || type === "user_ask_dismiss") notifyChanged();
    if (type === "done" && event?.reason === "completed" && payload.sessionId) {
      const sessionId = payload.sessionId;
      scheduleDeferred(() => handleManagedSessionCompleted(sessionId));
    }
  };
  const handoverSession = (sessionId: string): { ok: true } | { ok: false; error: string } => {
    if (!alive || !engine.ownsExecution()) return { ok: false, error: "CoCo is initializing or stopping; try again in a moment." };
    if (!engine.settings().enabled) return { ok: false, error: "Enable CoCo before handing over a session." };
    const blocked = engine.snapshot().error;
    if (blocked) return { ok: false, error: blocked };
    if (engine.snapshot().chat?.question) return { ok: false, error: "CoCo Chat is waiting for an answer; reply there first." };
    const row = store.listSessions().find(s => s.id === sessionId);
    if (!row) return { ok: false, error: "Unknown session." };
    if (row.archived) return { ok: false, error: "This session is archived." };
    if (row.source === "coco") { watchManagedSession(sessionId); return { ok: true }; }
    const workspace = store.listWorkspaces().find(w => w.id === row.workspaceId);
    const instruction = renderCocoHandoverPrompt({ title: row.title, status: row.status, workspace: workspace?.name ?? "unknown", sessionId });
    const marker = `Session handed over: ${row.title} (${sessionId}) — project ${workspace?.name ?? "unknown"}`;
    pendingHandovers.add(sessionId);
    try {
      engine.command({ type: "chat", text: marker, handoverInstruction: instruction, ...(workspace ? { workspaceId: workspace.id } : {}) });
    } catch (error) {
      pendingHandovers.delete(sessionId);
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    if (!store.setSessionSource(sessionId, "coco")) {
      pendingHandovers.delete(sessionId);
      return { ok: false, error: "Unknown session." };
    }
    const published = engine.snapshot().messages.filter(m => m.role === "user" && m.text === marker).at(-1);
    if (published) {
      handoverMessages.set(published.id, sessionId);
      clearStartedHandovers();
    } else {
      pendingHandovers.delete(sessionId);
    }
    watchManagedSession(sessionId);
    return { ok: true };
  };
  const releaseSession = (sessionId: string): void => {
    pendingHandovers.delete(sessionId);
    for (const [msgId, sid] of handoverMessages) {
      if (sid === sessionId) handoverMessages.delete(msgId);
    }
    try { engine.releaseSession(sessionId); } catch (error) { console.warn("[coco] hand-over release failed", error); }
  };
  const snapshotWithProfile = (snapshot: CocoSnapshot = engine.snapshot()): CocoSnapshot =>
    ({ ...snapshot, cocoAvatar: profile.avatar(), cocoName: profile.name() });
  const executeCommand = async (command: CocoCommand): Promise<CocoSnapshot> => {
    if (command.type === "stopAll") {
      return engine.stopAndRun(
        { workspaceIds: command.workspaceIds, scheduleId: command.scheduleId, reason: command.reason },
        () => engine.snapshot(),
      );
    }
    if (command.type === "settings" && command.stopRunning === true) {
      const previous = engine.settings();
      const validated = validateSettings(command.settings);
      const disabling = previous.enabled && !validated.enabled;
      const newlyExcluded = validated.excludedWorkspaceIds.filter(id => !previous.excludedWorkspaceIds.includes(id));
      if (disabling) {
        return engine.stopAndRun(
          { reason: "CoCo automation was stopped before disabling CoCo." },
          () => engine.command(command),
        );
      }
      if (newlyExcluded.length > 0) {
        return engine.stopAndRun(
          { workspaceIds: newlyExcluded, reason: "Project access changed; task was stopped before excluding this project." },
          () => engine.command(command),
        );
      }
    }
    if (command.type === "schedule" && command.stopRunning === true) {
      const scheduleId = command.action === "save" ? command.schedule?.id : command.id;
      if (scheduleId) {
        const reason = command.action === "delete"
          ? "The source scheduled task was deleted; this task was stopped."
          : "The source scheduled task changed; review this task before continuing.";
        return engine.stopAndRun(
          { scheduleId, reason },
          () => engine.command(command),
        );
      }
    }
    return engine.command(command);
  };
  return {
    engine,
    executeCommand,
    snapshotWithProfile,
    profileAvatar: profile.avatar,
    workResults: workResults.read,
    readProfile: profile.read,
    saveProfile: async (input: unknown) => {
      await profile.save(input, () => {
        if (!alive || !engine.ownsExecution()) throw new Error("CoCo is initializing or stopping; retry when it is ready");
      });
      notifyChanged();
      return snapshotWithProfile();
    },
    readTeammateMemory: (memberId: string) => teammateStore.readMemory(memberId),
    readTeammateAgentPrompt: (memberId?: string) => {
      const defaultContent = teammateStore.defaultAgentPrompt();
      const raw = memberId ? teammateStore.readAgentPrompt(memberId) : "";
      const customized = Boolean(raw.trim());
      return {
        content: customized ? raw : defaultContent,
        defaultContent,
        customized,
      };
    },
    home,
    memory,
    notice: chat.notice,
    emitPluginEvent: pluginBridge.emitEvent,
    activity: activity.current,
    handoverSession,
    releaseSession,
    handoverPending: (sessionId: string) => pendingHandovers.has(sessionId),
    start: () => {
      alive = true;
      bindChatQueue();
      bindSupervision();
      addAgentStreamSink(activitySink); activity.start();
      if (!engine.snapshot().error) migrateLegacyLoops(root, repository);
      for (const member of repository.list<{ id: string; name: string }>("teammate")) {
        try { ensureTeammateWorkspace(root, store.database, member.id, member.name); } catch (error) { console.warn("[coco] teammate workspace setup failed", member.id, error); }
      }
      try { pruneFinishedBackgroundSessions(repository, store, Date.now()); } catch (error) { console.warn("[coco] background session prune failed", error); }
      unbindSessions();
      unsubSessions = store.onSessionUpdated(session => {
        if (alive && (session.source === "coco_chat" || session.source === "coco")) activity.schedule();
        if (alive && engine.ownsExecution()) engine.noteSessionsChanged(session.status);
      });
      engine.start();
      ensureChatSession();
      wakeSources.start();
      if (awarenessOn) awareness.start();
      syncAwareness();
    },
    shutdown: async () => { alive = false; pluginBridge.stop(); unsubPluginRegistry(); clearDeferredTimers(); unbindSessions(); releaseChatQueue?.(); releaseSupervision?.(); wakeSources.stop(); engine.stop(); activity.current(); activity.stop(); await Promise.allSettled([tools.close(), engine.settled()]); },
    stop: () => { alive = false; pluginBridge.stop(); unsubPluginRegistry(); clearDeferredTimers(); unbindSessions(); releaseChatQueue?.(); releaseSupervision?.(); wakeSources.stop(); sources.stop(); awareness.stop(); removeAgentStreamSink(activitySink); engine.stop(); activity.current(); activity.stop(); },
  };
}
