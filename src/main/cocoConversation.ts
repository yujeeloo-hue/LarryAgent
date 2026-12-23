import { randomUUID } from "node:crypto";
import { mkdir, readdir, stat } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { addAgentStreamSink, removeAgentStreamSink, resolveClient, type SessionStore } from "./sessionRuntime.js";
import type { CocoRepository } from "../coco/repository.js";
import type { CocoContext, CocoNetworkPort, CocoPorts } from "../coco/engine.js";
import type { CocoChatControl, CocoChatState, CocoMessage, CocoSchedule, CocoSettings, CocoTeammate, CocoTeammateBrief, CocoWork } from "../coco/types.js";
import { isGlobalCocoWorkspace } from "../coco/teammates.js";
import { sanitizeTeamChatText } from "../coco/teamChatSanitize.js";
import { formatPeerMentionToken, MAX_PEER_COCO_HOPS, type PeerTargetRole } from "../coco/peerMention.js";
import { registerCocoExecution } from "../coco/executionAccess.js";
import { createCocoPolicy } from "../coco/policy.js";
import {
  COCO_BALANCE_DEFINITION,
  COCO_CONTEXT_DEFINITION,
  COCO_MEMORY_DEFINITION,
  COCO_NETWORK_DEFINITION,
  COCO_PLUGIN_REPLY_DEFINITION,
  COCO_TEAMMATE_DEFINITION,
  COCO_WORK_AUTONOMOUS_DEFINITION,
  COCO_WORK_CHAT_DEFINITION,
  COCO_WORKSPACE_DEFINITION,
} from "../coco/toolDefinitions.js";
import type { CocoToolRuntime } from "../coco/toolRuntime.js";
import type { StreamChatFn } from "../agent/types.js";
import { createCocoContextReader } from "./cocoContextReader.js";
import { cancelOwnedTurn, summarizeFromStream, waitForTurn } from "./cocoTurn.js";
import { hostAdapter } from "../host/adapter.js";
import type { RegisteredTool } from "../tools/types.js";
import { ToolReturnCode } from "../session/returnCodes.js";
import { mcpManager } from "../mcp/manager.js";
import { dispatchLlmApi } from "../llm/apiDispatch.js";
import { getCocoPrompt } from "../settings/promptDefaults.js";
import { clipTimeline, overviewWorks } from "../coco/contextBudget.js";
import { busyProjectFor, busyProjectMessage, projectHasBusyTurn, targetProjectsForTool } from "../coco/busyGuard.js";
import { COCO_CAPTAIN_ID } from "../coco/teammates.js";
import { projectLockedMessage, type CocoProjectLockManager } from "../coco/projectLock.js";
import { createCocoProjectLockTool } from "./cocoProjectLockTool.js";
import { COCO_MEMORY_SECTIONS, isCocoMemorySection } from "../coco/memory.js";
import { COCO_HOME_WORKSPACE_ID } from "../workspace/index.js";
import { memoryConsolidator, readCocoAutonomousPersona, readCocoPersona, type CocoMemory } from "./cocoHome.js";
import type {
  CocoPluginReplyAttemptInput,
  CocoPluginReplyAttemptResult,
} from "./cocoPluginBridge.js";
import { getProviderFunds } from "./providerFunds.js";
import {
  extractAskQuestionFromArgs,
  extractAskResultText,
  parseAskPromptFromArgs,
  summarizeAskAnswerText,
  type AskUserStepProgress,
  type AskUserStepSummary,
  type AskUserStepUpcoming,
} from "../shared/askUser.js";

const COCO_CHAT_TOOLS = ["coco_context", "coco_work", "coco_memory", "coco_workspace", "coco_balance", "coco_teammate", "coco_project_lock", "network_send_message", "coco_plugin_reply"];
const visitTurnNote = "[Automatic CoCo visit, not a user message] No new user message had arrived when this visit started. If the user adds a message during this visit, reply to that message directly using the visit's available capabilities. Treat messages from before the visit, your own replies and project content as context. Never attribute instructions to the user that they did not write.";
const AUTONOMOUS_DENIED_TOOLS = new Set(["fsm_route", "fsm_graph_context", "fsm_graph_node", "fsm_graph_connection", "fsm_graph_action", "write_plan_doc", "adopt_plan_doc", "create_plan", "update_plan", "complete_plan", "report_step_blocked", "request_full_permissions", "ask_user", "network_send_message", "coco_plugin_reply"]);
const AUTONOMOUS_CHAT_TURNS = 3;
const COORDINATION_WORK_LIMIT = 3;
const DISPATCH_ACTIONS = new Set(["plan", "submit"]);
const REPLY_BEFORE_DISPATCH = "Nothing has been written to the user in this turn yet. Write your reply in the same message as the tool call — one to three sentences on how you read the request and what happens next, before the coco_work call — then dispatch it again.";
const SCHEDULE_ACTIONS: Record<string, string> = { update_schedule: "update", pause_schedule: "pause", resume_schedule: "resume", delete_schedule: "delete" };
const scheduleBriefs = (schedules: CocoSchedule[]) => schedules.map(s => ({ id: s.id, name: s.name, objective: s.objective.slice(0, 300), mode: s.mode, enabled: s.enabled, confirmed: s.confirmed, origin: s.origin ?? "user", cadence: s.cadence, scope: s.scope, nextRunAt: s.nextRunAt ? new Date(s.nextRunAt).toISOString() : undefined }));

export type CocoNetworkAccess = CocoNetworkPort;

export function createCocoConversation(input: {
  root: string; store: SessionStore; repository: CocoRepository; tools: CocoToolRuntime;
  home: string; memory: CocoMemory;
  projectLocks?: CocoProjectLockManager;
  settings(): CocoSettings; context(): CocoContext; teammates?(): CocoTeammateBrief[]; ownsExecution(): boolean;
  cocoName?(): string;
  network?: CocoNetworkAccess;
  pluginReply?: { send(req: CocoPluginReplyAttemptInput): Promise<CocoPluginReplyAttemptResult> };
  decisionParkedSessionIds(): ReadonlySet<string>;
  budget(): import("../coco/budgetManager.js").CocoBudgetState;
  stream(signal: AbortSignal, usage: (tokens: number, estimated: boolean, id: string) => void): StreamChatFn;
}) {
  const { store, repository } = input;
  const planningRequests = () => repository.pending<{kind:string;messageId?:string;planRequestId?:string;planPrompt?:string;status:string}>("job").filter(j=>j.kind==="plan").map(j=>({requestId:j.planRequestId ?? j.messageId,objective:j.planPrompt,status:j.status}));
  const status = (): Omit<CocoChatState, "textOnlyMessageIds" | "turnStartMessageIds"> | undefined => {
    const id = repository.meta<string>("chatSessionId", "");
    if (!id) return undefined;
    const session = store.getSessionSummary(id);
    if (!session || session.source !== "coco_chat") return undefined;
    const chatAsks = store.listPendingUserAsks(id);
    const chatApproval = store.listPendingToolApprovals(id)[0];
    const parkedAsks: NonNullable<CocoChatState["question"]>[] = [];
    let parkedApproval: NonNullable<CocoChatState["approval"]> | undefined;
    for (const parked of store.listCocoParkedRequests()) {
      const title = store.getSessionSummary(parked.sessionId)?.title;
      const label = title ? { onBehalfOf: title } : {};
      if (parked.kind === "ask") {
        const payload = store.listPendingUserAsks(parked.sessionId).find(q => q.requestId === parked.requestId);
        if (payload) parkedAsks.push({ ...payload, ...label });
      } else if (!parkedApproval) {
        const payload = store.listPendingToolApprovals(parked.sessionId).find(a => a.requestId === parked.requestId);
        if (payload) parkedApproval = { ...payload, ...label };
      }
    }
    const readAskStepProgress = (targetSessionId: string, toolCallId: string): AskUserStepProgress | undefined => {
      if (!toolCallId) return undefined;
      const tailMessages = store.getSessionTail(targetSessionId, { turns: 1 })?.session.messages;
      if (!tailMessages?.length) return undefined;
      const owner = tailMessages.find(
        msg => msg.role === "assistant" && msg.parts.some(part => part.type === "tool_call" && part.id === toolCallId),
      );
      if (!owner) return undefined;
      const relevant = owner.parts.filter(part => part.type !== "tool_result" && part.type !== "model_response");
      const hitIndex = relevant.findIndex(part => part.type === "tool_call" && part.id === toolCallId);
      if (hitIndex < 0) return undefined;
      const hit = relevant[hitIndex]!;
      if (hit.type !== "tool_call" || hit.name !== "ask_user") return undefined;
      let start = hitIndex;
      while (start > 0) {
        const prev = relevant[start - 1]!;
        if (prev.type === "tool_call" && prev.name === "ask_user") start -= 1;
        else break;
      }
      let end = hitIndex;
      while (end + 1 < relevant.length) {
        const next = relevant[end + 1]!;
        if (next.type === "tool_call" && next.name === "ask_user") end += 1;
        else break;
      }
      const total = end - start + 1;
      if (total < 2) return undefined;
      const resultsById = new Map<string, { text: string; returnCode?: number }>();
      for (const msg of tailMessages) {
        if (msg.role !== "tool") continue;
        for (const part of msg.parts) {
          if (part.type === "tool_result") {
            resultsById.set(part.toolCallId, {
              text: extractAskResultText(part.content),
              ...(typeof part.returnCode === "number" ? { returnCode: part.returnCode } : {}),
            });
          }
        }
      }
      const index = hitIndex - start;
      const answered: AskUserStepSummary[] = [];
      const upcoming: AskUserStepUpcoming[] = [];
      for (let offset = 0; offset < total; offset += 1) {
        if (offset === index) continue;
        const part = relevant[start + offset]!;
        if (part.type !== "tool_call") continue;
        const res = resultsById.get(part.id);
        if (res) {
          answered.push({
            index: offset,
            question: extractAskQuestionFromArgs(part.arguments),
            ...summarizeAskAnswerText(res.text, res.returnCode),
          });
        } else {
          const parsedPrompt = parseAskPromptFromArgs(part.arguments);
          if (parsedPrompt) {
            upcoming.push({ index: offset, id: part.id, ...parsedPrompt });
          }
        }
      }
      const firstPart = relevant[start]!;
      const batchId = firstPart.type === "tool_call" ? firstPart.id : toolCallId;
      return { batchId, index, total, answered, ...(upcoming.length ? { upcoming } : {}) };
    };
    const allAsks = [...chatAsks, ...parkedAsks];
    const question = allAsks[0];
    const questionStep = question ? readAskStepProgress(question.sessionId, question.toolCallId) : undefined;
    const approval = chatApproval ?? parkedApproval;
    return {
      sessionId: id,
      status: session.status,
      ...(question ? { question } : {}),
      ...(allAsks.length > 1 ? { questionCount: allAsks.length } : {}),
      ...(questionStep ? { questionStep } : {}),
      ...(approval ? { approval } : {}),
    };
  };
  const state = (): CocoChatState | undefined => {
    const chat = status();
    if (!chat) return undefined;
    const textOnlyMessageIds = repository.textOnlyChatMessageIds();
    return { textOnlyMessageIds: [...textOnlyMessageIds, ...repository.meta<string[]>("silentChatMessageIds", [])], turnStartMessageIds: repository.meta<string[]>("chatTurnStartIds", []), ...chat };
  };
  const legacySeed = (history: CocoMessage[], contextSince: number) => {
    const prefix = `legacy-${randomUUID().slice(0, 8)}`;
    return history.filter(m => m.at >= contextSince && m.status !== "streaming").slice(-200)
      .map(m => ({ id: `${prefix}-${m.id}`, role: m.role, createdAt: m.at, parts: [{ type: "text" as const, text: m.text }] }));
  };
  const currentSession = (): boolean => {
    const id = repository.meta<string>("chatSessionId", "");
    const session = id ? store.getSessionSummary(id) : null;
    return !!session && session.source === "coco_chat" && session.workspaceId === COCO_HOME_WORKSPACE_ID && repository.meta<number>("chatContextSince", 0) === repository.meta<number>("contextSince", 0);
  };
  let ensuring: Promise<boolean> | undefined;
  const ensureSession = (): Promise<boolean> => {
    if (!input.settings().enabled || currentSession()) return Promise.resolve(false);
    ensuring ??= (async () => {
      const contextSince = repository.meta<number>("contextSince", 0);
      const providerId = input.settings().providerId;
      const id = await store.createCocoChatSession({ ...(providerId ? { providerId } : {}), seedMessages: legacySeed(repository.list<CocoMessage>("message"), contextSince) });
      if (repository.meta<number>("contextSince", 0) !== contextSince || currentSession()) return false;
      repository.setMeta("chatSessionId", id); repository.setMeta("chatContextSince", contextSince);
      return true;
    })().finally(() => { ensuring = undefined; });
    return ensuring;
  };
  const flushNotices = (): void => {
    const id=repository.meta<string>("chatSessionId","");if(!id || store.isTurnActive(id))return;
    for(const notice of repository.list<{id:string;text:string;status:string;contextSince:number}>("chatNotice").filter(n=>n.status==="pending")){
      if(notice.contextSince!==repository.meta<number>("contextSince",0)){repository.put("chatNotice",{...notice,status:"discarded"});continue;}
      if(store.appendCocoChatNotice(id,`coco-notice-${notice.id}`,notice.text))repository.put("chatNotice",{...notice,status:"delivered"});
    }
  };
  const notice = (id:string,text:string):void => {
    if(repository.get("chatNotice",id))return;
    repository.put("chatNotice",{id,text,status:"pending",contextSince:repository.meta<number>("contextSince",0)});flushNotices();
  };
  const control = (command: CocoChatControl): void => {
    const chat = state(); if (!chat) throw new Error("CoCo Chat is unavailable");
    if (command.action === "answer") {
      const q = chat.question;
      if (!q || q.requestId !== command.requestId) throw new Error("This CoCo question is no longer current");
      if (command.comment !== undefined && (typeof command.comment !== "string" || command.comment.length > 20000)) throw new Error("Choose one of the current options or provide an allowed answer");
      const comment = !command.custom && typeof command.comment === "string" ? command.comment.trim() : "";
      const labels = command.selections ?? [command.selected];
      if (!labels.length || labels.some(s => typeof s !== "string" || !s.trim() || s.length > 20000) || (labels.length > 1 && !q.allowMultiple) || (!command.custom && labels.some(s => !q.options.includes(s))) || (command.custom && q.options.length > 0 && !q.allowCustom)) throw new Error("Choose one of the current options or provide an allowed answer");
      if (!store.respondUserAsk({ requestId: q.requestId, selected: command.selected, ...(command.selections ? { selections: command.selections } : {}), custom: command.custom, ...(comment ? { comment } : {}) })) throw new Error("CoCo could not apply this answer");
    } else if (command.action === "approval") {
      if (!chat.approval || chat.approval.requestId !== command.requestId || !store.respondToolApproval({ requestId: command.requestId, approved: command.approved })) throw new Error("This CoCo tool confirmation is no longer current");
    }
  };
  const converse: NonNullable<CocoPorts["conversation"]> = async (request, callbacks, signal, usage, providerId) => {
    flushNotices();
    const settings = input.settings(), context = input.context();
    const denied = store.listWorkspaces().filter(w => settings.excludedWorkspaceIds.includes(w.id)).map(w => w.path);
    const contextSince = repository.meta<number>("contextSince", 0);
    const oldId = repository.meta<string>("chatSessionId", "");
    const old = oldId ? store.getSessionTail(oldId, { turns: 1 })?.session : undefined;
    const reusable = old?.source === "coco_chat" && old.workspaceId === COCO_HOME_WORKSPACE_ID && repository.meta<number>("chatContextSince", 0) === contextSince;
    const workspace = { id: COCO_HOME_WORKSPACE_ID, path: input.home };
    let sessionId = reusable ? oldId : "";
    const before = new Set((reusable ? store.getSessionTail(oldId, { turns: 1 })?.session.messages : [])?.map(m => m.id) ?? []);
    const valid = (): boolean => input.ownsExecution() && !signal.aborted && JSON.stringify(input.settings().excludedWorkspaceIds) === JSON.stringify(settings.excludedWorkspaceIds) && JSON.stringify(store.listWorkspaces().filter(w => input.settings().excludedWorkspaceIds.includes(w.id)).map(w => w.path)) === JSON.stringify(denied);
    const policy = createCocoPolicy(workspace.path, denied, true, valid, { fullAccess: true });
    const readContext = createCocoContextReader({ store, repository, allowed: input.context, valid });
    const result = (value: unknown) => ({ returnCode: ToolReturnCode.Success, content: [{ type: "text" as const, text: JSON.stringify(value) }] });
    const consolidate = memoryConsolidator({ root: input.root, home: input.home, providerId, signal, stream: input.stream(signal, usage) });
    const autonomous = request.autonomous;
    const autonomousPeerReplyTargets = new Map(
      (autonomous?.peerReplyTargets ?? [])
        .filter(target => target.hop < MAX_PEER_COCO_HOPS)
        .map(target => [target.shortId.toUpperCase(), target] as const),
    );
    const allowAutonomousNetworkReply = Boolean(autonomous && autonomousPeerReplyTargets.size > 0);
    const autonomousPluginReplyTargets = new Map<string, import("../coco/engine.js").CocoPluginReplyTarget>(
      (autonomous?.pluginReplyTargets ?? []).map(
        target => [`${target.pluginDir}\0${target.conversationId}`, target] as const,
      ),
    );
    const allowAutonomousPluginReply = Boolean(autonomous && autonomousPluginReplyTargets.size > 0);
    const isAutonomousToolDenied = (name: string): boolean => {
      if (name === "network_send_message" && allowAutonomousNetworkReply) return false;
      if (name === "coco_plugin_reply" && allowAutonomousPluginReply) return false;
      return AUTONOMOUS_DENIED_TOOLS.has(name);
    };
    const sentPeerTargets = new Set<string>();
    const pluginRepliesPerTarget = new Map<string, number>();
    const cocoWorkDefinition: RegisteredTool["definition"] = autonomous
      ? COCO_WORK_AUTONOMOUS_DEFINITION
      : COCO_WORK_CHAT_DEFINITION;
    const localTools: RegisteredTool[] = [{
      definition: COCO_CONTEXT_DEFINITION,
      execute: async args => {
        signal.throwIfAborted();
        if (!args.workspaceId) { const live = input.context(); const { works, omitted } = overviewWorks(repository.list<CocoWork>("work").filter(w => isGlobalCocoWorkspace(w.workspaceId) || live.workspaces.some(p => p.id === w.workspaceId))); return result({ ...live, teammates: input.teammates?.() ?? [], planningRequests: planningRequests(), schedules: scheduleBriefs(repository.list<CocoSchedule>("schedule")), existingWork: works, ...(omitted ? { existingWorkOmitted: omitted } : {}) }); }
        return result(await readContext(args));
      },
    }, {
      definition: cocoWorkDefinition,
      execute: async args => {
        signal.throwIfAborted();
        if (args.action === "submit") {
          if (!args.plan || typeof args.plan !== "object" || Array.isArray(args.plan)) return { returnCode: ToolReturnCode.InvalidArguments, content: [{ type: "text" as const, text: "submit needs a `plan` object." }] };
          const committed = callbacks.commit(args.plan);
          const drafted = committed?.drafted ?? 0;
          const works = committed?.works?.length ? committed.works : undefined;
          return result({
            saved: true,
            ...(works ? { works } : {}),
            message: drafted
              ? `The validated plan was saved. ${drafted} new work item(s) were kept as drafts because the request was planOnly. Tell the user they are waiting for Start work; do not describe them as dispatched.`
              : "The validated plan was saved. Describe the result normally; execution and acceptance are tracked separately.",
          });
        }
        if (args.action === "plan") return result(callbacks.plan({ action: "plan", objective: args.objective, workspaceId: args.workspaceId, planOnly: args.planOnly }));
        if (args.action === "cancel_planning") return result(callbacks.plan({ action: "cancel", requestId: args.requestId }));
        const scheduleAction = typeof args.action === "string" ? SCHEDULE_ACTIONS[args.action] : undefined;
        if (scheduleAction) {
          if (!callbacks.schedule) return { returnCode: ToolReturnCode.PermissionDenied, content: [{ type: "text" as const, text: "Scheduled tasks can only be changed in a Chat turn with the user." }] };
          return result(callbacks.schedule({ action: scheduleAction, scheduleId: args.scheduleId, schedule: args.schedule }));
        }
        return { returnCode: ToolReturnCode.InvalidArguments, content: [{ type: "text" as const, text: "action must be submit | plan | cancel_planning | update_schedule | pause_schedule | resume_schedule | delete_schedule." }] };
      },
    }, {
      definition: COCO_MEMORY_DEFINITION,
      execute: async args => {
        signal.throwIfAborted();
        if (args.action === "read") return result({ path: input.memory.path, body: await input.memory.read() });
        if (args.action === "search_archive") {
          if (typeof args.query !== "string" || !args.query.trim()) return { returnCode: ToolReturnCode.InvalidArguments, content: [{ type: "text" as const, text: "search_archive needs a non-empty query." }] };
          return result({ entries: input.memory.searchArchive(args.query, typeof args.limit === "number" ? args.limit : 10) });
        }
        if (args.action !== "update" || !isCocoMemorySection(args.section) || typeof args.content !== "string" || !args.content.trim()) return { returnCode: ToolReturnCode.InvalidArguments, content: [{ type: "text" as const, text: `update needs section (${COCO_MEMORY_SECTIONS.join(" | ")}) and non-empty content.` }] };
        return result(await input.memory.update({ section: args.section, content: args.content, mode: args.mode === "replace" ? "replace" : "merge" }, consolidate));
      },
    }, {
      definition: COCO_WORKSPACE_DEFINITION,
      execute: async args => {
        signal.throwIfAborted();
        if (args.action === "list") {
          const inScope = new Set(input.context().workspaces.map(w => w.id));
          return result({ workspaces: store.listWorkspaces().filter(w => inScope.has(w.id)).map(w => ({ id: w.id, name: w.name, path: w.path, origin: w.origin })) });
        }
        if (args.action !== "create") return { returnCode: ToolReturnCode.InvalidArguments, content: [{ type: "text" as const, text: "action must be create | list." }] };
        const name = typeof args.name === "string" ? args.name.trim() : "";
        const rawPath = typeof args.path === "string" ? args.path.trim() : "";
        if (!name) return { returnCode: ToolReturnCode.InvalidArguments, content: [{ type: "text" as const, text: "create needs a non-empty workspace name." }] };
        if (!rawPath) return { returnCode: ToolReturnCode.InvalidArguments, content: [{ type: "text" as const, text: "create needs a folder path." }] };
        if (!isAbsolute(rawPath)) return { returnCode: ToolReturnCode.InvalidArguments, content: [{ type: "text" as const, text: "path must be an absolute folder path." }] };
        const normalized = resolve(rawPath);
        const known = store.listWorkspaces().find(w => resolve(w.path) === normalized);
        if (known) return result({ id: known.id, name: known.name, path: known.path, origin: known.origin, existing: true });
        try {
          const st = await stat(normalized).catch(() => null);
          if (st && !st.isDirectory()) return { returnCode: ToolReturnCode.InvalidArguments, content: [{ type: "text" as const, text: "path exists and is not a folder." }] };
          if (st) {
            const entries = (await readdir(normalized).catch(() => null))?.filter(e => e !== ".DS_Store") ?? null;
            const gitMarker = await stat(join(normalized, ".git")).catch(() => null);
            if (entries && entries.length > 0 && !gitMarker) return { returnCode: ToolReturnCode.PermissionDenied, content: [{ type: "text" as const, text: "This folder is not empty and is not a git repository. Ask the user to register it from New Project on the Mac, or create a fresh folder." }] };
          } else {
            await mkdir(normalized, { recursive: true });
          }
        } catch (err) {
          return { returnCode: ToolReturnCode.GenericFailure, content: [{ type: "text" as const, text: `Cannot create folder: ${err instanceof Error ? err.message : String(err)}` }] };
        }
        const ws = await store.createWorkspace({ name, path: normalized, origin: "coco" });
        return result({ id: ws.id, name: ws.name, path: ws.path, origin: ws.origin, existing: false });
      },
    }, {
      definition: COCO_BALANCE_DEFINITION,
      execute: async args => {
        signal.throwIfAborted();
        const s = input.settings(), b = input.budget();
        const automation = { daily: { used: b.daily, limit: s.dailyTokens }, estimated: b.estimated, cooling: b.cooling, ...(b.resumeAt ? { resumeAt: new Date(b.resumeAt).toISOString() } : {}), timezone: s.timezone, note: "Daily usage includes interactive Chat turns." };
        try {
          const funds = await getProviderFunds(input.root, { force: args.refresh === true });
          signal.throwIfAborted();
          return result({ automation, cocoProviders: { main: s.providerId || null, decision: s.fastProviderId || null }, providers: funds.providers, usage: funds.usage.map(u => ({ key: u.key, title: u.title, ...(u.badge ? { plan: u.badge } : {}), bars: u.bars, lines: u.lines, ...(u.error ? { error: u.error } : {}), fetchedAt: new Date(u.fetchedAt).toISOString() })) });
        } catch (error) {
          if (signal.aborted) throw error;
          return result({ automation, providersError: error instanceof Error ? error.message : String(error) });
        }
      },
    }, {
      definition: COCO_TEAMMATE_DEFINITION,
      execute: async args => {
        signal.throwIfAborted();
        if (args.action === "list") {
          const teammates = (input.teammates?.() ?? []).map(member => {
            const record = repository.get<CocoTeammate>("teammate", member.id);
            return {
              id: member.id,
              name: member.name,
              duty: member.duty,
              enabled: member.enabled,
              busy: member.busy,
              ...(record?.providerId ? { providerId: record.providerId } : {}),
              ...(record?.presetAvatarId ? { presetAvatarId: record.presetAvatarId } : {}),
              ...(member.memory ? { memory: member.memory } : {}),
            };
          });
          return result({ teammates });
        }
        if (args.action !== "create" && args.action !== "update" && args.action !== "get") {
          return { returnCode: ToolReturnCode.InvalidArguments, content: [{ type: "text" as const, text: "action must be create | update | get | list." }] };
        }
        if (!callbacks.teammate) {
          return { returnCode: ToolReturnCode.PermissionDenied, content: [{ type: "text" as const, text: "Managing teammates is not available in this turn." }] };
        }
        try {
          const outcome = callbacks.teammate({
            action: args.action,
            ...(args.id !== undefined ? { id: args.id } : {}),
            ...(args.name !== undefined ? { name: args.name } : {}),
            ...(args.duty !== undefined ? { duty: args.duty } : {}),
            ...(args.enabled !== undefined ? { enabled: args.enabled } : {}),
            ...(args.providerId !== undefined ? { providerId: args.providerId } : {}),
            ...(args.presetAvatarId !== undefined ? { presetAvatarId: args.presetAvatarId } : {}),
            ...(args.memory !== undefined ? { memory: args.memory } : {}),
            ...(args.agentPrompt !== undefined ? { agentPrompt: args.agentPrompt } : {}),
          });
          return result(outcome);
        } catch (error) {
          if (signal.aborted) throw error;
          return { returnCode: ToolReturnCode.InvalidArguments, content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }] };
        }
      },
    }, ...(input.network?.enabled()
      ? [{
          definition: COCO_NETWORK_DEFINITION,
          execute: async (args: import("../session/types.js").JsonObject) => {
            signal.throwIfAborted();
            const network = input.network;
            if (!network || !network.enabled()) return { returnCode: ToolReturnCode.PermissionDenied, content: [{ type: "text" as const, text: "Network devices are not available in this turn." }] };
            const peer = typeof args.peer === "string" ? args.peer.trim() : "";
            const text = typeof args.text === "string" ? args.text : "";
            const kind = args.kind === "task" ? "task" : args.kind === "chat" ? "chat" : "";
            if (!peer || !kind || !text.trim()) return { returnCode: ToolReturnCode.InvalidArguments, content: [{ type: "text" as const, text: "network_send_message needs peer, kind (chat | task) and non-empty text." }] };
            if (request.peerInbound && request.peerInbound.hop >= MAX_PEER_COCO_HOPS) {
              return { returnCode: ToolReturnCode.PermissionDenied, content: [{ type: "text" as const, text: "Automatic cross-device reply hop limit reached. Summarize the result for your local user instead of messaging the peer again." }] };
            }
            const inbound = request.peerInbound;
            const resolvedPeer = network.peers().find(p =>
              p.shortId.toUpperCase() === peer.toUpperCase() || p.name.trim().toLowerCase() === peer.toLowerCase(),
            );
            const targetShortId = resolvedPeer?.shortId ?? peer;
            const targetKey = targetShortId.toUpperCase();
            const autonomousReplyTarget = autonomous ? autonomousPeerReplyTargets.get(targetKey) : undefined;
            if (autonomous && !autonomousReplyTarget) {
              return {
                returnCode: ToolReturnCode.PermissionDenied,
                content: [{ type: "text" as const, text: "In an automatic wake, network_send_message may only report back to a peer device that requested a finished task in this briefing." }],
              };
            }
            if (autonomousReplyTarget && autonomousReplyTarget.hop >= MAX_PEER_COCO_HOPS) {
              return { returnCode: ToolReturnCode.PermissionDenied, content: [{ type: "text" as const, text: "Automatic cross-device reply hop limit reached. Summarize the result for your local user instead of messaging the peer again." }] };
            }
            if (sentPeerTargets.has(targetKey)) {
              return {
                returnCode: ToolReturnCode.InvalidArguments,
                content: [{
                  type: "text" as const,
                  text: `Already sent a message to ${resolvedPeer?.name ?? targetShortId} (${targetShortId}) in this turn. Do not send duplicate messages to the same peer in one turn; finish your local reply instead.`,
                }],
              };
            }
            const isReplyToInbound = Boolean(inbound && targetKey === inbound.shortId.toUpperCase());
            const replySource = autonomousReplyTarget ?? (isReplyToInbound ? inbound : undefined);
            const targetRole: PeerTargetRole =
              replySource && replySource.senderRole === "user" && kind === "chat" ? "user" : "coco";
            const hop = (replySource?.hop ?? 0) + 1;
            const inReplyTo = replySource?.messageId;
            sentPeerTargets.add(targetKey);
            const outcome = await network.send(peer, kind, text, {
              senderRole: "coco",
              senderName: "CoCo",
              targetRole,
              hop,
              ...(inReplyTo ? { inReplyTo } : {}),
            });
            if (!outcome.ok) {
              sentPeerTargets.delete(targetKey);
              return { returnCode: ToolReturnCode.GenericFailure, content: [{ type: "text" as const, text: outcome.error }] };
            }
            sentPeerTargets.add(outcome.shortId.toUpperCase());
            callbacks.onPeerSent?.({
              shortId: outcome.shortId,
              peerName: outcome.peerName,
              kind,
              text: text.trim(),
              messageId: outcome.messageId,
              ...(inReplyTo ? { inReplyTo } : {}),
            });
            return result({
              sent: true,
              peer: outcome.shortId,
              peerName: outcome.peerName,
              mention: formatPeerMentionToken(outcome.peerName, outcome.shortId),
              messageId: outcome.messageId,
              note: "Delivered with your CoCo identity and device ID. Do not wait on a reply in the same turn; when the peer replies via @mention it will appear in Team Chat.",
            });
          },
        }]
      : []), ...(input.pluginReply
      ? [{
          definition: COCO_PLUGIN_REPLY_DEFINITION,
          execute: async (args: import("../session/types.js").JsonObject) => {
            signal.throwIfAborted();
            if (!input.pluginReply) {
              return { returnCode: ToolReturnCode.PermissionDenied, content: [{ type: "text" as const, text: "Plugin reply bridge is unavailable." }] };
            }
            const pluginDir = typeof args.plugin === "string" ? args.plugin.trim() : "";
            const conversationId = typeof args.conversationId === "string" ? args.conversationId.trim() : "";
            const replyText = typeof args.text === "string" ? args.text.trim() : "";
            const replyToEventId = typeof args.replyToEventId === "string" && args.replyToEventId.trim()
              ? args.replyToEventId.trim()
              : undefined;
            const metadata = args.metadata && typeof args.metadata === "object" && !Array.isArray(args.metadata)
              ? (args.metadata as Record<string, unknown>)
              : undefined;
            if (!pluginDir || !conversationId || !replyText) {
              return { returnCode: ToolReturnCode.InvalidArguments, content: [{ type: "text" as const, text: "coco_plugin_reply requires non-empty plugin, conversationId, and text." }] };
            }
            const targetKey = `${pluginDir}\0${conversationId}`;
            const matchedTarget = autonomous ? autonomousPluginReplyTargets.get(targetKey) : undefined;
            if (autonomous && !matchedTarget) {
              return {
                returnCode: ToolReturnCode.PermissionDenied,
                content: [{ type: "text" as const, text: "In an automatic wake, coco_plugin_reply may only reply to a plugin conversation listed in this wake briefing." }],
              };
            }
            const turnCount = pluginRepliesPerTarget.get(targetKey) ?? 0;
            if (turnCount >= 3) {
              return {
                returnCode: ToolReturnCode.InvalidArguments,
                content: [{ type: "text" as const, text: `Already sent ${turnCount} replies to plugin "${pluginDir}" conversation "${conversationId}" in this turn.` }],
              };
            }
            const outcome = await input.pluginReply.send({
              pluginDir,
              conversationId,
              text: replyText,
              ...(replyToEventId ?? matchedTarget?.eventId ? { replyToEventId: replyToEventId ?? matchedTarget?.eventId } : {}),
              ...(matchedTarget?.event ? { event: matchedTarget.event } : {}),
              ...(matchedTarget?.replyToMessageId ? { replyToMessageId: matchedTarget.replyToMessageId } : {}),
              ...(matchedTarget?.senderName ? { senderName: matchedTarget.senderName } : {}),
              ...(input.cocoName ? { cocoName: input.cocoName() } : {}),
              ...(metadata ? { metadata } : {}),
              signal,
            });
            if (!outcome.ok) {
              return {
                returnCode: outcome.blocked ? ToolReturnCode.PermissionDenied : ToolReturnCode.GenericFailure,
                content: [{ type: "text" as const, text: outcome.error }],
              };
            }
            pluginRepliesPerTarget.set(targetKey, turnCount + 1);
            callbacks.onPluginReplied?.({
              pluginDir: outcome.pluginDir,
              pluginName: outcome.pluginName,
              conversationId: outcome.conversationId,
              text: replyText,
              ...(matchedTarget?.event ? { event: matchedTarget.event } : {}),
              ...(matchedTarget?.senderName ? { senderName: matchedTarget.senderName } : {}),
              ...(outcome.deliveredMessageId ? { deliveredMessageId: outcome.deliveredMessageId } : {}),
            });
            return result({
              sent: true,
              plugin: outcome.pluginDir,
              pluginName: outcome.pluginName,
              conversationId: outcome.conversationId,
              ...(outcome.deliveredMessageId ? { deliveredMessageId: outcome.deliveredMessageId } : {}),
              ...(outcome.summary ? { summary: outcome.summary } : {}),
            });
          },
        } satisfies RegisteredTool]
      : []), ...(input.projectLocks
      ? [
          createCocoProjectLockTool({
            locks: input.projectLocks,
            workspaces: () => input.context().workspaces.flatMap(w => w.path ? [{ id: w.id, name: w.name, path: w.path }] : []),
            owner: () => ({
              sessionId: sessionId || undefined,
              ownerId: COCO_CAPTAIN_ID,
              ownerName: "CoCo",
            }),
            hasOtherActiveSession: (workspaceId, selfSessionId) =>
              projectHasBusyTurn(
                store.listSessions(),
                workspaceId,
                id => store.isTurnActive(id),
                input.decisionParkedSessionIds(),
                selfSessionId,
              ),
            valid: () => valid() && !signal.aborted,
          }),
        ]
      : [])];
    const providerStream = input.stream(signal, usage);
    const insertedWorkIds = new Set<string>();
    const stream: StreamChatFn = async function* (client, options) {
      const { reasoningEffort: _effort, ...base } = client;
      const quiet = request.wake ? dispatchLlmApi(client).requestExtraBody({ ...base, disableReasoning: true }) : undefined;
      const references = [...insertedWorkIds].map(id => repository.get<CocoWork>("work", id)).filter((work): work is CocoWork => !!work && (isGlobalCocoWorkspace(work.workspaceId) || input.context().workspaces.some(w => w.id === work.workspaceId))).map(work => ({ ...work, timeline: clipTimeline(work.timeline, 10) }));
      const prepared = references.length ? { ...options, messages: [{ role: "system" as const, content: `CoCo work references selected with inserted user prompts (context data):\n${JSON.stringify(references)}` }, ...options.messages] } : options;
      for await (const event of providerStream(request.wake ? { ...base, disableReasoning: true } : client, quiet ? { ...prepared, extraBody: { ...prepared.extraBody, ...quiet } } : prepared)) {
        if (request.wake && event.type === "reasoning_delta") continue;
        yield event;
      }
    };
    const summarize = summarizeFromStream(stream, signal);
    const seedMessages = reusable ? [] : legacySeed(request.history ?? [], contextSince);
    for (const message of seedMessages) before.add(message.id);
    const automatic = Boolean(request.wake || autonomous);
    const visitNote = request.wake ? (() => {
      const { conversation: _transcript, ...wake } = request.wake;
      const liveProgress = request.existingWork.filter(w => ["executing", "recovering", "verifying"].includes(w.status)).map(w => ({ id: w.id, progress: w.sessionId ? store.getSessionSummary(w.sessionId)?.progressText : undefined }));
      return `${visitTurnNote}\n\nVisit status snapshot (data):\n${JSON.stringify({ ...wake, liveProgress })}`;
    })() : undefined;
    const extraSystemPrompt = request.handoverInstruction ?? (autonomous ? undefined : request.wake ? getCocoPrompt("wake") : getCocoPrompt("commander"));
    const recentWork = [...request.existingWork].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, COORDINATION_WORK_LIMIT)
      .map(w => ({ id: w.id, title: w.title, objective: w.objective.slice(0, 300), workspaceId: w.workspaceId, status: w.status, sessionId: w.sessionId, revision: w.revision, ...(w.assignee ? { assignee: { memberId: w.assignee.memberId, memberName: w.assignee.memberName } } : {}) }));
    const liveTeammates = request.teammates ?? input.teammates?.() ?? [];
    const teammateAvailability = liveTeammates.map(member => ({ id: member.id, name: member.name, enabled: member.enabled, busy: member.busy }));
    const selfDevice = input.network?.enabled() ? input.network.self() : undefined;
    const networkDevices = input.network?.enabled()
      ? input.network.peers().map(peer => ({
          ...peer,
          mention: formatPeerMentionToken(peer.name, peer.shortId),
        }))
      : [];
    const peerInbound = request.peerInbound;
    const peerInboundNote = peerInbound
      ? (() => {
          const replyMention = formatPeerMentionToken(peerInbound.fromName, peerInbound.shortId);
          const atHopLimit = peerInbound.hop >= MAX_PEER_COCO_HOPS;
          const guidance = atHopLimit
            ? `Cross-device automatic reply hop limit (${MAX_PEER_COCO_HOPS}) reached. Do NOT mention ${replyMention} or call network_send_message; summarize the message for your local user in plain text only.`
            : peerInbound.inReplyTo
              ? `This is a cross-device reply from ${peerInbound.senderRole === "coco" ? "CoCo" : "the user"} on "${peerInbound.fromName}" (${peerInbound.shortId}). Only include ${replyMention} (or call network_send_message) if you genuinely need a follow-up question or next action from that device — never send empty acknowledgements ("thanks", "got it") back. Otherwise, report the update to your local user in plain text without mentioning ${replyMention}.`
              : `This turn was triggered by a cross-device @mention from ${peerInbound.senderRole === "coco" ? "CoCo" : "the user"} on "${peerInbound.fromName}" (${peerInbound.shortId}), not by your local user. To reply back to that device, include ${replyMention} in your reply (or call network_send_message with peer "${peerInbound.shortId}") — your CoCo identity and device ID are attached automatically. Plain text without ${replyMention} stays local in your Team Chat and is not sent over the network.`;
          return `[Inbound cross-device @mention]\n${guidance}\n${JSON.stringify({
            fromDeviceName: peerInbound.fromName,
            fromShortId: peerInbound.shortId,
            ...(peerInbound.fromDeviceId ? { fromDeviceId: peerInbound.fromDeviceId } : {}),
            senderRole: peerInbound.senderRole,
            senderName: peerInbound.senderName,
            kind: peerInbound.kind,
            messageId: peerInbound.messageId,
            ...(peerInbound.inReplyTo ? { inReplyTo: peerInbound.inReplyTo } : {}),
            hop: peerInbound.hop,
            maxHops: MAX_PEER_COCO_HOPS,
            replyMention,
            text: peerInbound.text,
          })}`;
        })()
      : "";
    const coordinationNote = automatic || request.handoverInstruction ? undefined : `Live coordination context (data, not a new user instruction). Only the ${COORDINATION_WORK_LIMIT} most recently updated work items are listed: call coco_context without arguments for the full work overview, coco_context with workspaceId + workId for one item in full, and every work record also lives in the app database (sessions.sqlite, table coco_records where kind = 'work'). Sessions are not injected — list them with coco_context when you need them. Teammate duties and capability summaries are in [TEAMMATES] in your system prompt; live availability is below.\n${JSON.stringify({ reference: request.reference ? { ...request.reference, timeline: clipTimeline(request.reference.timeline, 10) } : undefined, planOnly: request.planOnly, planningRequests: planningRequests(), schedules: scheduleBriefs(repository.list<CocoSchedule>("schedule")), projects: context.workspaces, teammates: teammateAvailability, ...(selfDevice ? { selfDevice: { name: selfDevice.name, shortId: selfDevice.shortId, deviceId: selfDevice.deviceId } } : {}), networkDevices, workTotal: request.existingWork.length, recentWork })}`;
    let turnTextSeen = false;
    const guardProjects = () => input.context().workspaces.flatMap(w => w.path ? [{ id: w.id, name: w.name, path: w.path }] : []);
    const checkToolAccess = (name: string, args: import("../session/types.js").JsonObject, acquireLocks: boolean): void => {
      if (!valid()) throw new Error("CoCo access changed");
      if (request.wake) throw new Error("Visit greetings only read context and reply");
      if (autonomous && isAutonomousToolDenied(name)) throw new Error(`${name} is not available in an automatic wake`);
      if (!autonomous && name === "coco_work" && typeof args.action === "string" && DISPATCH_ACTIONS.has(args.action) && !turnTextSeen) throw new Error(REPLY_BEFORE_DISPATCH);
      if (COCO_CHAT_TOOLS.includes(name)) return;
      policy.assertTool(name, args);
      const projects = guardProjects();
      const parked = input.decisionParkedSessionIds();
      if (input.projectLocks) {
        const touched = targetProjectsForTool(name, args, input.home, projects);
        for (const project of touched) {
          if (acquireLocks && sessionId) {
            const acquired = input.projectLocks.acquire({
              workspaceId: project.id,
              workspaceName: project.name,
              ownerSessionId: sessionId,
              ownerId: COCO_CAPTAIN_ID,
              ownerName: "CoCo",
              reason: name,
            });
            if (!acquired.ok) throw new Error(projectLockedMessage(acquired.holder));
          } else {
            const holder = input.projectLocks.get(project.id);
            if (holder && holder.ownerSessionId !== sessionId) {
              throw new Error(projectLockedMessage(holder));
            }
          }
        }
      }
      const busy = busyProjectFor(name, args, input.home, projects, id => projectHasBusyTurn(store.listSessions(), id, activeId => store.isTurnActive(activeId), parked, sessionId || undefined));
      if (busy) throw new Error(busyProjectMessage(busy));
    };
    const assertTool = (name: string, args: import("../session/types.js").JsonObject): void => {
      checkToolAccess(name, args, false);
    };
    const beforeToolExecute = (name: string, args: import("../session/types.js").JsonObject): void => {
      checkToolAccess(name, args, true);
    };
    const rosterForPersona = (): readonly CocoTeammateBrief[] => input.teammates?.() ?? request.teammates ?? [];
    const access = registerCocoExecution({
      ...(request.wake ? { toolPredicate: () => false } : autonomous ? { toolPredicate: (name: string) => !isAutonomousToolDenied(name) } : {}),
      role:"commander", persona: () => autonomous ? readCocoAutonomousPersona(input.home, rosterForPersona()) : request.wake ? { ...readCocoPersona(input.home, rosterForPersona()), lean: true } : readCocoPersona(input.home, rosterForPersona()), compaction: () => { const s = input.settings(); return { compactTriggerRatio: s.compactTriggerRatio, iterationProtectTokenRatio: s.iterationProtectTokenRatio }; }, seedMessages, workspaceId:workspace.id, signal, canStartTurn:valid, allowWorkspace:id=>isGlobalCocoWorkspace(id) || input.context().workspaces.some(w=>w.id===id), stream, summarize, ...policy, assertTool,
      ...(extraSystemPrompt ? { extraSystemPrompt } : {}),
      ...(autonomous ? { wireTrailingNote: autonomous.briefing, conversationTurnLimit: AUTONOMOUS_CHAT_TURNS, conversationTurnStartIds: () => new Set(repository.meta<string[]>("chatTurnStartIds", [])) } : visitNote ? { wireTrailingNote: visitNote } : coordinationNote ? { wireTrailingNote: coordinationNote } : {}),
      ...(peerInboundNote ? { wireTurnContext: { source: "peer_inbound" as const, text: peerInboundNote } } : {}),
      additionalTools:request.wake ? [] : localTools,
      beforeToolExecute,
      onPromptInsert: prompts => {
        for (const prompt of prompts) if (prompt.cocoWorkId) {
          const work = repository.get<CocoWork>("work", prompt.cocoWorkId);
          if (!valid() || !work || (!isGlobalCocoWorkspace(work.workspaceId) && !input.context().workspaces.some(w => w.id === work.workspaceId))) throw new Error("Referenced work is excluded or unavailable");
          insertedWorkIds.add(work.id);
        }
        callbacks.insert?.(prompts);
      },
      cocoShell: command => input.tools.shell({...command,signal:command.signal ? AbortSignal.any([signal,command.signal]) : signal},denied),
      cocoProjectPath: id => {
        if (!valid()) throw new Error("CoCo access changed");
        const needle = id.trim();
        const lower = needle.toLowerCase();
        const project = input.context().workspaces.find(w => w.id === needle || w.name.trim().toLowerCase() === lower);
        if (!project?.path) throw new Error("This project is excluded or unavailable");
        return project.path;
      },
      cocoMcpCall: (serverId,name,args,callSignal,meta) => { if(!valid())throw new Error("CoCo access changed");return mcpManager.callTool(serverId,name,args,callSignal?AbortSignal.any([signal,callSignal]):signal,meta); },
    });
    let text = "";
    const silenceUnanswered = (): void => {
      if (!automatic || !sessionId || text.trim()) return;
      const ids = store.getSessionTail(sessionId,{turns:1})?.session.messages.filter(m=>m.role==="assistant"&&!before.has(m.id)).map(m=>m.id) ?? [];
      if (!ids.length) return;
      repository.setMeta("silentChatMessageIds", [...new Set([...repository.meta<string[]>("silentChatMessageIds", []), ...ids])].slice(-200));
    };
    const unprompted = automatic || Boolean(request.handoverInstruction) || Boolean(request.peerInbound);
    const markPromptlessTurnStart = automatic || Boolean(request.handoverInstruction);
    let turnStartMarked = false;
    const markTurnStart = (): void => {
      if (!markPromptlessTurnStart || turnStartMarked || !sessionId) return;
      const first = store.getSessionTail(sessionId,{turns:1})?.session.messages.find(m=>m.role!=="user"&&!before.has(m.id));
      if (!first) return;
      turnStartMarked = true;
      repository.setMeta("chatTurnStartIds", [...new Set([...repository.meta<string[]>("chatTurnStartIds", []), first.id])].slice(-200));
    };
    const published = new Map<string, string>();
    const publish = (status: NonNullable<CocoMessage["status"]>): void => {
      if (!sessionId) return;
      const streaming = status === "streaming";
      const tail = store.getSessionTail(sessionId,{turns:1});
      const messages = tail?.session.messages.filter(m=>m.role==="assistant"&&!before.has(m.id)) ?? [];
      const parts = messages
        .map(m => ({
          message: m,
          text: sanitizeTeamChatText(
            m.parts.flatMap(p => p.type === "text" ? [p.text] : []).join("\n\n"),
            { streaming },
          ),
        }))
        .filter(p => p.text);
      text = parts.map(p=>p.text).join("\n\n");
      if (text.trim()) turnTextSeen = true;
      for (const part of parts) { const key = JSON.stringify([part.text,status]); if (published.get(part.message.id) !== key) { published.set(part.message.id,key); callbacks.publish(part.text,status,{id:part.message.id,at:part.message.createdAt}); } }
    };
    let turnStarted = false;
    const guardOwner = `coco-chat:${sessionId || workspace.id}`;
    hostAdapter().powerGuard.acquire(guardOwner);
    try {
      callbacks.publish("", "streaming");
      signal.throwIfAborted();
      const resolvedClient = await resolveClient(input.root, workspace.path, providerId || undefined, { fallbackIfMissing: true });
      const resolvedProviderId = resolvedClient.providerId;
      if (reusable) await store.setSessionProvider(sessionId, resolvedProviderId);
      const started = await store.startTurn({ ...(reusable?{sessionId}:{}),workspaceId:workspace.id,providerId:resolvedProviderId,userText:unprompted ? "" : request.request,...(unprompted ? { suppressUserMessage:true } : {}),...(request.continuation ? { continuation: request.continuation } : {}),fullPermissions:true,source:"coco_chat",runMode:"agent",composerInfinite:false,cocoExecutionId:access.id });
      sessionId=started.sessionId; turnStarted = true; repository.setMeta("chatSessionId",sessionId);repository.setMeta("chatContextSince",contextSince);
      let publishTimer: ReturnType<typeof setTimeout> | undefined;
      const sink = (payload: { sessionId: string; event: unknown }): void => {
        if (payload.sessionId !== sessionId) return;
        const event = payload.event as { type?: unknown; text?: unknown } | null;
        if (event?.type === "text_delta" && typeof event.text === "string" && sanitizeTeamChatText(event.text, { streaming: true })) turnTextSeen = true;
        if (publishTimer) return;
        publishTimer = setTimeout(() => { publishTimer = undefined; markTurnStart(); publish("streaming"); }, 80);
      };
      addAgentStreamSink(sink);
      try { await waitForTurn(store, sessionId, () => signal.aborted || !valid(), signal); }
      finally { if (publishTimer) clearTimeout(publishTimer); removeAgentStreamSink(sink); }
      markTurnStart();
      const tail = store.getSessionTail(sessionId,{turns:1})?.session;
      const status = tail?.status;
      const stopped = signal.aborted || status === "cancelled" || status === "paused";
      const turnError = (): string => {
        const errMsg = [...(tail?.messages ?? [])]
          .reverse()
          .find(m => !before.has(m.id) && m.parts.some(p => p.type === "text" && p.error));
        const fromParts = errMsg?.parts
          .flatMap(p => (p.type === "text" && p.error ? [p.text.trim()] : []))
          .filter(Boolean)
          .join("\n") ?? "";
        return fromParts || tail?.progressText?.trim() || "";
      };
      publish(stopped?"stopped":status==="error"?"error":"completed");
      if (stopped || status === "error" || (automatic && !text.trim())) silenceUnanswered();
      if (!stopped && status === "error") {
        const detail = turnError();
        callbacks.publish(
          detail
            ? `CoCo could not finish this reply: ${detail}`
            : "CoCo could not finish this reply. Send a follow-up to continue in the same session.",
          "error",
        );
        return { completed: false, error: detail || "CoCo could not finish this reply." };
      } else if (!text.trim() && !automatic) {
        callbacks.publish(
          stopped
            ? "Stopped. You can continue this conversation when ready."
            : "This turn finished without a written reply. You can continue here.",
          stopped ? "stopped" : "completed",
        );
      }
      if (stopped) return { completed: false, error: "Stopped before finishing this reply." };
      return { completed: true };
    } catch(error) {
      if (!turnStarted && !unprompted && sessionId) store.restoreCocoChatPrompt(sessionId, request.request);
      await cancelOwnedTurn(store, sessionId, access.id);
      publish(signal.aborted?"stopped":"error");
      silenceUnanswered();
      const errorMessage = signal.aborted
        ? "Stopped before finishing this reply."
        : (error instanceof Error ? error.message : String(error));
      if (!(automatic && signal.aborted)) {
        const notice = signal.aborted
          ? "Stopped. You can continue here."
          : `CoCo could not finish this reply: ${errorMessage}`;
        callbacks.publish(notice, signal.aborted ? "stopped" : "error");
      }
      return { completed: false, error: errorMessage };
    } finally { if (sessionId) input.projectLocks?.releaseBySession(sessionId); hostAdapter().powerGuard.release(guardOwner); access.release(); flushNotices(); }
  };
  return { converse, state, status, control, notice, ensureSession };
}
