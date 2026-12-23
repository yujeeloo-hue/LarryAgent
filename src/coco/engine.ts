import { SMALL_TALK_INTERVAL, visitWake, type VisitState } from "./visitWake.js";
import { isContextCapacityError } from "./contextErrors.js";
import { randomUUID, createHash } from "node:crypto";
import type { QueuedPrompt } from "../agent/ipcTypes.js";
import { verifyDecision } from "./verifyDecision.js";
import { nextRunAt } from "../loops/schedule.js";
import { CocoRepository } from "./repository.js";
import { defaultSettings, validatePlan, validatePluginWakeRules, validateSchedule, validateSettings, validateWakeSettings } from "./validation.js";
import { inCocoScope, scheduleAuthorizes } from "./scope.js";
import { decisionPromptFor, QUEUED_DECISION_SUMMARY, type CocoDecisionPrompt } from "./decisionPrompt.js";
import { isActiveWork, isTerminalWork, isWorkInFlight, occupiesWorkspace, workRank } from "./status.js";
import { waitWithTimeout } from "../shared/asyncTimeout.js";
import { CocoBudgetManager, cocoDayKey } from "./budgetManager.js";
import { clipTimeline, wakeBackgroundTasks } from "./contextBudget.js";
import { chatRuns, recentRuns } from "./scheduleRuns.js";
import { cocoActivity, type CocoActivity, type CocoActivityInput } from "./activity.js";
import { appendWakeEntry, formatWakeBriefing, isImmediateWakeEntry, isWakeEntryEnabled, markWakeEntriesDelivered, nextVcsBaseline, pruneWakeEntries, seedVcsBaseline, undeliveredWakeEntries, vcsChanges, WAKE_ENTRY_KIND, wakeReasons, type CocoProjectDocNote, type CocoWakeProject } from "./wakeLedger.js";
import { COCO_WAKE_EVENTS, isPluginWakeEnabled } from "./wakeSettings.js";
import { busyTeammateIds, captainAssignee, COCO_CAPTAIN_ID, COCO_CAPTAIN_NAME, isGlobalCocoWorkspace, isTeammateWork, isWorkWorkspaceInScope, normalizeTeammateAgentPromptForSave, normalizeTeammateMemoryForSave, resolveWorkWorkspaceId, teammateAssignee, validateTeammateSave } from "./teammates.js";
import { COCO_NAME_META_KEY, normalizeCocoName } from "./profile.js";
import { enabledRosterSignature, needsAssignmentSelection, selectTeammateFallback } from "./assignTeammate.js";
import { appendTeamChatMessage, recordTeamEvent } from "./teamEvents.js";
import { sanitizeTeamChatText } from "./teamChatSanitize.js";
import {
  ensurePeerMentionPrefix,
  extractPeerMentions,
  formatPeerMentionName,
  formatPeerSenderLabel,
  MAX_PEER_COCO_HOPS,
  parsePeerMemberId,
  peerMemberId,
  type PeerSenderRole,
  type PeerTargetRole,
} from "./peerMention.js";
import { COCO_HOME_WORKSPACE_ID, isTeammateWorkspaceId, teammateWorkspaceId } from "../workspace/types.js";
import type { CocoAttempt, CocoScheduleRun, CocoCommand, CocoGoalPlan, CocoJob, CocoMessage, CocoMcpEvent, CocoPeerInboundMeta, CocoPeerOrigin, CocoPluginOrigin, CocoReport, CocoSchedule, CocoSessionHandover, CocoSettings, CocoSnapshot, CocoTeamChatMessage, CocoTeamChatPeerMeta, CocoTeammate, CocoTeammateAvatar, CocoTeammateBrief, CocoVcsFact, CocoVerification, CocoWakeEntry, CocoWork, CocoWorkAssignee, CocoWorkResult, CocoToolApproval, CocoSnapshot as Snapshot } from "./types.js";

export type CocoContext = { workspaces: { id: string; name: string; path?: string }[]; sessions: { id: string; workspaceId: string; title: string; status: string; updatedAt: number }[]; changes?: unknown;  mcpEvents?: CocoMcpEvent[] };
export type CocoPeerSentNotice = {
  shortId: string;
  peerName: string;
  kind: "chat" | "task";
  text: string;
  messageId: string;
  inReplyTo?: string | undefined;
};
export type CocoCommitSummary = {
  drafted: number;
  works?: { id: string; title: string; status: CocoWork["status"]; workspaceId: string }[];
};
export type CocoPluginReplyTarget = {
  pluginDir: string;
  pluginName?: string | undefined;
  event?: string | undefined;
  eventId?: string | undefined;
  conversationId: string;
  replyToMessageId?: string | undefined;
  senderName?: string | undefined;
};
export type CocoPluginRepliedNotice = {
  pluginDir: string;
  pluginName: string;
  conversationId: string;
  text: string;
  event?: string | undefined;
  senderName?: string | undefined;
  deliveredMessageId?: string | undefined;
};
export type CocoConversationCallbacks = {
  plan(input: unknown): { requestId: string; queued: boolean };
  commit(plan: unknown): CocoCommitSummary | void;
  schedule?(change: unknown): unknown;
  teammate?(input: unknown): unknown;
  insert?(prompts: readonly QueuedPrompt[]): void;
  onPeerSent?(info: CocoPeerSentNotice): void;
  onPluginReplied?(info: CocoPluginRepliedNotice): void;
  publish(text: string, status: NonNullable<CocoMessage["status"]>, source?: { id: string; at: number }): void;
};
export type CocoRecoveryResult = { action: "resume" | "verify" | "wait" | "needs_user"; summary: string; turnId?: string | undefined; uncertainEffects?: boolean | undefined; observeActiveTurn?: boolean | undefined };
export type CocoNetworkPort = {
  enabled(): boolean;
  self(): { deviceId: string; name: string; shortId: string };
  peers(): { shortId: string; name: string; online: boolean; restricted: boolean }[];
  send(
    peer: string,
    kind: "chat" | "task",
    text: string,
    meta?: {
      senderRole?: PeerSenderRole | undefined;
      senderName?: string | undefined;
      targetRole?: PeerTargetRole | undefined;
      hop?: number | undefined;
      inReplyTo?: string | undefined;
    },
  ): Promise<{ ok: true; shortId: string; peerName: string; messageId: string } | { ok: false; error: string }>;
};
export type CocoPorts = {
  recover?(work: CocoWork, settings: CocoSettings, signal: AbortSignal, usage: (tokens: number, estimated: boolean, requestId: string) => void): Promise<CocoRecoveryResult>;
  conversation?(input: { wake?: Record<string, unknown>; autonomous?: { briefing: string; peerReplyTargets?: CocoPeerOrigin[]; pluginReplyTargets?: CocoPluginReplyTarget[] }; handoverInstruction?: string | undefined; peerInbound?: CocoPeerInboundMeta | undefined; request: string; reference?: CocoWork | undefined; context: CocoContext; existingWork: CocoWork[]; teammates?: CocoTeammateBrief[]; planOnly: boolean; preferredWorkspaceId?: string | undefined; history?: CocoMessage[]; continuation?: "retry" | undefined }, callbacks: CocoConversationCallbacks, signal: AbortSignal, usage: (tokens: number, estimated: boolean, requestId: string) => void, providerId: string): Promise<void | { completed: boolean; error?: string | undefined }>;
  peerInboundDone?(outcome: { convId: string; messageId: string; failedError?: string | undefined }): void;
  network?: CocoNetworkPort;
  ensurePluginsReady?(pluginDirs: readonly string[]): Promise<void>;
  pluginToolsForBriefing?(pluginDir: string): Array<{ name: string; registryName: string; description: string }>;
  vcs?(projects: CocoWakeProject[]): Promise<Record<string, CocoVcsFact | null>>;
  projectDocNote?(entry: CocoWakeEntry): CocoProjectDocNote | undefined;
  resetAutonomousPrompt?(): void;
  scopeChanged?(): void;
  chatState?(): CocoSnapshot["chat"];
  chatStatus?(): CocoActivityInput["chat"];
  backgroundTasks?(): NonNullable<CocoSnapshot["backgroundTasks"]>;
  chatControl?(command: Extract<CocoCommand, { type: "chatControl" }>): void;
  settingsOptions?(): { workspaceOptions: { id: string; name: string }[]; mcpOptions?: NonNullable<Snapshot["mcpOptions"]>; pluginWakeOptions?: NonNullable<Snapshot["pluginWakeOptions"]> };
  cleanup?(settings:CocoSettings,signal:AbortSignal,usage:(tokens:number,estimated:boolean,requestId:string)=>void):Promise<void>;
  context(settings: CocoSettings, schedule?: CocoSchedule): CocoContext;
  model(purpose: string, input: unknown, signal: AbortSignal, usage: (tokens: number, estimated: boolean, requestId: string) => void, providerId: string, operationId?: string, check?: (result: unknown) => void): Promise<unknown>;
  decide?(input: { work: CocoWork; question: unknown; viaCoco?: boolean }, signal: AbortSignal, usage: (tokens: number, estimated: boolean, requestId: string) => void, providerId: string): Promise<unknown>;
  assign?(input: { work: CocoWork; teammates: CocoTeammate[]; busyIds: ReadonlySet<string> }, signal: AbortSignal, usage: (tokens: number, estimated: boolean, requestId: string) => void, providerId: string): Promise<CocoWorkAssignee>;
  mentionReply?(input: { teammate: CocoTeammate; userText: string; works: CocoWork[]; recentMessages: CocoTeamChatMessage[]; workId?: string | undefined }, signal: AbortSignal, usage: (tokens: number, estimated: boolean, requestId: string) => void, providerId: string): Promise<string>;
  execute(work: CocoWork, settings: CocoSettings, signal: AbortSignal, usage: (tokens: number, estimated: boolean, requestId: string) => void, session: (id: string) => void, meta?: { attemptId: string }): Promise<{ summary: string; waiting?: string; decisionPrompt?: CocoDecisionPrompt; paused?: string; interrupted?: string; deferred?: boolean; budgetHold?: boolean; evidence: unknown }>;
  followup?(work: CocoWork, mode: "steer" | "append", message?: string): Promise<void>;
  captureResults?(workId: string): Promise<void>;
  resumeBudgetHold?(sessionId: string): Promise<void>;
  isWorkspaceLocked?(workspaceId: string, exclude?: { workId?: string; sessionId?: string }): boolean;
  notice?(id: string, text: string): void;
  project?: {
    pending(now: number): boolean;
    nextReadyAt?(): number | undefined;
    run(signal: AbortSignal, usage: (tokens: number, estimated: boolean, requestId: string) => void, providers: { main: string; fast: string }): Promise<{ notices: string[]; changed: string[] }>;
  };
  changed?(): void;
  notify?(title: string, message: string): void;
  teammateStore?: {
    saveAvatar(memberId: string, dataUrl: string, at?: number): CocoTeammateAvatar;
    deleteAvatar(memberId: string): void;
    avatarPath(fileName: string): string;
    readMemory(memberId: string): string;
    writeMemory(memberId: string, body: string): void;
    defaultAgentPrompt?(): string;
    readAgentPrompt?(memberId: string): string;
    writeAgentPrompt?(memberId: string, body: string): void;
    ensureAgentPrompt?(memberId: string): void;
    ensureWorkspace?(memberId: string, name?: string): void;
    deleteAll(memberId: string): void;
  };
};
export { budgetState } from "./budgetManager.js";

const NO_FIXED_WORK = "Fixed execution produced no executable work";
const SCHEDULE_RETRY_DELAYS_MS = [60000, 300000, 900000];
const MAX_CONTEXT_RETRIES = 5;
const RECENT_SCHEDULE_RUNS = 8, KEPT_SCHEDULE_RUNS = 100;
const WAKE_COALESCE_MS = 3000;
const CONVERSATION_JOBS: readonly CocoJob["kind"][] = ["chat", "greet", "autonomous"];
const MAX_CLOCK_MS = 2_147_483_647;
const HANDOVER_OBJECTIVE = [
  "The user handed this session over to CoCo. Goal: what the user asked for in the conversation below, carried through to an actual result.",
  "A last reply that stops to ask the user to review, confirm or choose a reversible next step (a plan, a proposal, a design option, \"shall I start?\") is not completion: decide it yourself and continue, e.g. \"Proceed with the plan using its recommended defaults.\"",
  "Write the continue prompt in the language of the conversation.",
].join("\n");

type ExecutionLane = { job: CocoJob; abort: AbortController; promise: Promise<void> };

function parseFollowupMessage(input: string | undefined): string | undefined {
  if (!input || input === "steer" || input === "append") return undefined;
  try {
    const parsed = JSON.parse(input) as { message?: unknown };
    return typeof parsed?.message === "string" && parsed.message.trim() ? parsed.message.trim() : undefined;
  } catch {
    return undefined;
  }
}

function zoneOffsetMs(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(instant));
  const value = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find(part => part.type === type)?.value);
  return Date.UTC(value("year"), value("month") - 1, value("day"), value("hour") % 24, value("minute"), value("second")) - instant;
}

function zonedClock(now: number, timeZone: string, hour: number, minute: number, dayOffset: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(now));
  const value = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find(part => part.type === type)?.value);
  const civil = new Date(Date.UTC(value("year"), value("month") - 1, value("day") + dayOffset));
  const guess = Date.UTC(civil.getUTCFullYear(), civil.getUTCMonth(), civil.getUTCDate(), hour, minute, 0);
  const offset = zoneOffsetMs(guess, timeZone);
  const corrected = zoneOffsetMs(guess - offset, timeZone);
  return guess - corrected;
}

export class CocoEngine {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private leaseRetry: ReturnType<typeof setTimeout> | undefined;
  private leaseRenewal: ReturnType<typeof setInterval> | undefined;
  private worker: Promise<void> | undefined;
  private conversation: { job: CocoJob; abort: AbortController; promise: Promise<void> } | undefined;
  private abort: AbortController | undefined;
  private executions = new Map<string, ExecutionLane>();
  private parkedLanes = new Map<string, ExecutionLane>();
  private executionReady = new Set<string>();
  private followups = new Map<string, ExecutionLane>();
  private deciding: { job: CocoJob; abort: AbortController; promise: Promise<void> } | undefined;
  private mentionRuns = new Map<string, { memberId: string; abort: AbortController; promise: Promise<void> }>();
  private peerSends = new Set<Promise<void>>();
  private decisions = new Map<string, { resolve(value: unknown): void; reject(error: unknown): void }>();
  private workAnswers = new Map<string, (answer: string | null) => void>();
  private active: CocoJob | undefined;
  private stopped = true;
  private blocked: string | undefined;
  private owner = randomUUID();
  private lastReportCheck = 0;
  private lastLeaseRenewal = 0;
  private heartbeatAt = 0;
  private wakeAt = 0;
  private heartbeatRunning = false;
  private vcsWakeGeneration = 0;
  private suspendingCount = 0;
  private releasingHolds: Promise<void> | undefined;
  readonly budget: CocoBudgetManager;
  constructor(readonly repository: CocoRepository, private ports: CocoPorts, private now: () => number = Date.now, private leaseRetryMs = 2000, private leaseRenewMs = 5000) {
    this.budget = new CocoBudgetManager(repository, () => this.settings(), now);
    this.budget.on("changed", () => this.emit());
    this.budget.on("reset", () => { if (!this.stopped) void this.releaseBudgetHolds().then(() => this.wake(), () => this.wake()); });
  }
  settings(): CocoSettings { return validateSettings({ ...defaultSettings(), ...this.repository.meta<Partial<CocoSettings>>("settings", {}) }); }
  setBlocked(reason?: string): void { this.blocked = reason; this.emit(); }
  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.acquireLeaseAndBoot();
  }
  private acquireLeaseAndBoot(): void {
    if (this.stopped) return;
    if (!this.repository.acquireLease(this.owner, this.now())) {
      this.blocked = "CoCo is running in another Larry Agent instance. It starts automatically once that instance stops.";
      this.emit();
      if (this.leaseRetry) clearTimeout(this.leaseRetry);
      this.leaseRetry = setTimeout(() => { this.leaseRetry = undefined; this.acquireLeaseAndBoot(); }, this.leaseRetryMs);
      this.leaseRetry.unref?.();
      return;
    }
    this.blocked = undefined;
    this.lastLeaseRenewal = this.now();
    this.startLeaseRenewal();
    this.lastReportCheck = this.now();
    this.heartbeatAt = this.now() + this.settings().heartbeatMinutes * 60000;
    this.wakeAt = 0;
    const enabled = this.settings().enabled;
    this.repository.transaction(() => {
      for (const job of this.jobs()) if (job.kind === "greet") this.repository.put("job", { ...job, status: "done" });
      for (const job of this.jobs()) if (job.status === "running" || job.kind === "decision") {
        this.repository.put("job", { ...job, status: job.workId || job.kind === "chat" ? "done" : "queued" });
      }
      for (const work of this.works()) if (work.status === "to_decide" && /^(?:CoCo|Coco) context is too large; narrow the project scope[.]?$/.test(work.summary.trim())) {
        const last=this.repository.list<CocoJob>("job").filter(j=>j.workId===work.id).at(-1);
        if(last?.kind==="verify")this.update(work,"verifying","Resuming acceptance with automatic session context management.");
        else if(work.sessionId)this.queueRecovery(work,"Recovering a context-capacity interruption automatically.",true);
        else this.update(work,"queued","Resuming work with automatic session context management.");
      }
      for (const work of this.works()) if (work.status === "executing") {
        this.queueRecovery(work,"The application stopped during this task; inspect the saved session and recover it.",true);
        if (enabled) this.ledgerWork(work, "interrupted", "app_restart");
      }
      for (const message of this.repository.list<CocoMessage>("message")) if (message.status === "streaming") this.repository.put("message", { ...message, status: "stopped" });
      for (const attempt of this.repository.list<CocoAttempt>("attempt")) if (attempt.status === "running") this.repository.put("attempt", { ...attempt, status: "interrupted", endedAt: this.now() });
      for (const schedule of this.schedules()) this.repository.put("schedule", { ...this.migrateSchedule(schedule), nextRunAt: this.bootScheduleTime(schedule) });
      for (const run of this.repository.list<CocoScheduleRun>("scheduleRun")) {
        if (run.status !== "running" && run.status !== "retrying") continue;
        const job = this.repository.get<CocoJob>("job", run.id);
        const sched = this.repository.get<CocoSchedule>("schedule", run.scheduleId);
        if (!job || job.status === "done" || !sched?.enabled || !sched.confirmed) {
          this.repository.put<CocoScheduleRun>("scheduleRun", {
            ...run,
            status: "failed",
            error: run.error ?? "Scheduled run did not finish before restart",
            retryAt: undefined,
            endedAt: this.now(),
          });
        }
      }
    });
    if (enabled && this.wakeEntries(this.settings()).some(e => e.reason === "app_restart")) this.wakeAt = this.now() + WAKE_COALESCE_MS;
    this.budget.start();
    if (!this.budget.cooling()) void this.releaseBudgetHolds().then(() => this.wake(), () => this.wake());
    this.wake();
  }
  stop(): void {
    this.stopped = true;
    this.budget.stop();
    this.clearClock();
    this.stopLeaseRenewal();
    if (this.leaseRetry) clearTimeout(this.leaseRetry);
    this.leaseRetry = undefined;
    const runningJobs = this.executionLanes().map(lane => lane.job);
    this.abort?.abort(); this.abortExecutions(); this.conversation?.abort.abort(); this.deciding?.abort.abort();
    for (const lane of this.followups.values()) lane.abort.abort();
    for (const run of this.mentionRuns.values()) run.abort.abort();
    this.mentionRuns.clear();
    for (const pending of this.decisions.values()) pending.reject(new Error("CoCo stopped"));
    this.decisions.clear();
    for (const deliver of [...this.workAnswers.values()]) deliver(null);
    this.workAnswers.clear();
    const interrupted = runningJobs.length ? runningJobs : this.active ? [this.active] : [];
    const ownsAtStop = this.repository.ownsLease(this.owner, this.now()) || (!this.blocked && this.lastLeaseRenewal > 0 && this.repository.renewLease(this.owner, this.now()));
    if (ownsAtStop) {
      for (const job of interrupted) {
        if (!job.workId) continue;
        const work = this.repository.get<CocoWork>("work", job.workId);
        if (work?.status !== "executing") continue;
        this.queueRecovery(work,"The application closed. Recover this task after Larry Agent is reopened.",true);
        if (this.settings().enabled) this.ledgerWork(work, "interrupted", "app_restart");
      }
    }
    this.repository.releaseLease(this.owner);
    this.emit();
  }
  async settled(): Promise<void> { await Promise.all([this.worker, ...this.allLanes().map(lane => lane.promise), ...[...this.followups.values()].map(lane => lane.promise), this.conversation?.promise, this.deciding?.promise, ...[...this.mentionRuns.values()].map(run => run.promise), ...this.peerSends]); }
  awaitWorkAnswer(workId: string, text: string, prompt: CocoDecisionPrompt, signal: AbortSignal): Promise<string | null> {
    const work = this.repository.get<CocoWork>("work", workId);
    if (!work || signal.aborted) return Promise.resolve(null);
    this.update({ ...work, advanceOnAnswer: Boolean(work.sessionId) }, "to_decide", text, prompt, true);
    this.parkExecution(workId);
    return new Promise(resolve => {
      let settled = false;
      const finish = (answer: string | null): void => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        this.workAnswers.delete(workId);
        if (answer !== null) {
          const current = this.repository.get<CocoWork>("work", workId);
          if (current?.status === "to_decide") this.update({ ...current, pendingAnswer: undefined, advanceOnAnswer: false }, "executing", "Continuing with your decision");
        }
        resolve(answer);
      };
      const onAbort = (): void => finish(null);
      signal.addEventListener("abort", onAbort, { once: true });
      this.workAnswers.set(workId, finish);
      this.ports.notify?.("CoCo · To decide", prompt.question);
      this.emit();
      this.wake();
    });
  }
  decisionParkedSessionIds(): ReadonlySet<string> {
    const ids = new Set<string>();
    for (const workId of this.workAnswers.keys()) {
      const sessionId = this.repository.get<CocoWork>("work", workId)?.sessionId;
      if (sessionId) ids.add(sessionId);
    }
    return ids;
  }
  async ask(workId: string, question: unknown, signal: AbortSignal): Promise<unknown> {
    signal.throwIfAborted();
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const abort = (): void => { this.decisions.delete(id); reject(new Error("Decision interrupted")); };
      signal.addEventListener("abort", abort, { once: true });
      this.decisions.set(id, { resolve: value => { signal.removeEventListener("abort", abort); resolve(value); }, reject: error => { signal.removeEventListener("abort", abort); reject(error); } });
      this.repository.put<CocoJob>("job", { id, kind: "decision", status: "queued", at: this.now(), priority: 20000, workId, input: JSON.stringify(question) });
      this.wake();
    });
  }
  private emit(): void { this.ports.changed?.(); }
  ownsExecution(): boolean {
    if (this.stopped || this.blocked) return false;
    const now = this.now();
    if (this.repository.ownsLease(this.owner, now)) return true;
    if (this.lastLeaseRenewal > 0 && this.repository.renewLease(this.owner, now)) {
      this.lastLeaseRenewal = now;
      return true;
    }
    return false;
  }
  private executionLanes(): ExecutionLane[] { return [...this.executions.values()]; }
  private allLanes(): ExecutionLane[] { return [...this.executions.values(), ...this.parkedLanes.values()]; }
  private isJobLive(jobId: string): boolean {
    if (this.active?.id === jobId) return true;
    if (this.conversation?.job.id === jobId) return true;
    if (this.deciding?.job.id === jobId) return true;
    if (this.allLanes().some(lane => lane.job.id === jobId)) return true;
    for (const lane of this.followups.values()) if (lane.job.id === jobId) return true;
    return false;
  }
  private executionJob(): CocoJob | undefined { return this.executionLanes()[0]?.job; }
  private executionForWork(workId: string | undefined): ExecutionLane | undefined {
    if (!workId) return undefined;
    return this.executions.get(workId) ?? this.parkedLanes.get(workId);
  }
  private abortExecutions(): void { for (const lane of this.allLanes()) lane.abort.abort(); }
  private clearExecution(jobId: string): void {
    for (const [workId, lane] of this.executions) {
      if (lane.job.id === jobId) {
        this.executions.delete(workId);
        this.executionReady.delete(workId);
      }
    }
    for (const [workId, lane] of this.parkedLanes) {
      if (lane.job.id === jobId) {
        this.parkedLanes.delete(workId);
        this.executionReady.delete(workId);
      }
    }
  }
  private parkExecution(workId: string): void {
    const lane = this.executions.get(workId);
    if (!lane) return;
    this.executions.delete(workId);
    this.parkedLanes.set(workId, lane);
  }
  private claimParked(work: CocoWork): boolean {
    const lane = this.parkedLanes.get(work.id);
    if (!lane) return true;
    if (this.workspaceOccupied(work.workspaceId, [], candidate => candidate.id === work.id, { workId: work.id, ...(work.sessionId ? { sessionId: work.sessionId } : {}) })) return false;
    const memberId = work.assignee?.memberId;
    if (memberId && this.teammateOccupied(memberId, work.id)) return false;
    this.parkedLanes.delete(work.id);
    this.executions.set(work.id, lane);
    return true;
  }
  private workspaceOccupied(workspaceId: string, sessions: readonly { id?: string; workspaceId: string; status: string }[] = [], ignore: (work: CocoWork) => boolean = () => false, excludeLock?: { workId?: string; sessionId?: string }): boolean {
    if (this.ports.isWorkspaceLocked?.(workspaceId, excludeLock)) return true;
    for (const [workId] of this.executions) {
      const active = this.repository.get<CocoWork>("work", workId);
      if (active && active.workspaceId === workspaceId && !ignore(active)) return true;
    }
    if (this.works().some(work => work.workspaceId === workspaceId && !work.waitingForSession && occupiesWorkspace(work.status) && !ignore(work))) return true;
    const parked = this.decisionParkedSessionIds();
    return sessions.some(
      session =>
        session.workspaceId === workspaceId
        && session.status === "running"
        && !(session.id && (parked.has(session.id) || session.id === excludeLock?.sessionId)),
    );
  }
  private teammateOccupied(memberId: string, ignoreWorkId?: string): boolean {
    if (!memberId || memberId === COCO_CAPTAIN_ID) return false;
    for (const [workId] of this.executions) {
      if (workId === ignoreWorkId) continue;
      const active = this.repository.get<CocoWork>("work", workId);
      if (active?.assignee?.memberId === memberId) return true;
    }
    return this.works().some(work =>
      work.id !== ignoreWorkId
      && work.assignee?.memberId === memberId
      && !work.waitingForSession
      && isActiveWork(work.status),
    );
  }
  private decisionBlocked(work: CocoWork): boolean {
    const checkSessions = work.runMode !== "ask" || (work.scheduleIds.length > 0 && !work.observeSessionId);
    const sessions = checkSessions ? this.ports.context(this.settings()).sessions : [];
    const ownSessionId = work.sessionId ?? work.observeSessionId;
    if (this.workspaceOccupied(work.workspaceId, sessions, candidate => candidate.id === work.id, { workId: work.id, ...(ownSessionId ? { sessionId: ownSessionId } : {}) })) return true;
    const memberId = work.assignee?.memberId;
    if (memberId && this.teammateOccupied(memberId, work.id)) return true;
    return false;
  }
  private queueDecision(work: CocoWork, answer: string): void {
    this.repository.put("work", {
      ...work,
      pendingAnswer: answer.slice(0, 12000),
      summary: QUEUED_DECISION_SUMMARY,
      updatedAt: this.now(),
      timeline: [...work.timeline, { at: this.now(), text: QUEUED_DECISION_SUMMARY, status: "to_decide", revision: work.revision }],
    });
    this.emit();
  }
  private deliverParkedAnswer(work: CocoWork): void {
    const answer = work.pendingAnswer?.trim();
    const deliver = this.workAnswers.get(work.id);
    if (!answer || !deliver || !this.claimParked(work)) return;
    this.repository.put("work", { ...work, pendingAnswer: undefined, updatedAt: this.now() });
    deliver(answer);
  }
  private drainQueuedDecisions(): void {
    const ready = [...this.workAnswers.keys()]
      .map(id => this.repository.get<CocoWork>("work", id))
      .filter((work): work is CocoWork => {
        if (!work?.pendingAnswer?.trim()) return false;
        return !this.decisionBlocked(work);
      })
      .sort((a, b) => a.updatedAt - b.updatedAt);
    const claimed = new Set<string>();
    for (const work of ready) {
      if (claimed.has(work.workspaceId)) continue;
      claimed.add(work.workspaceId);
      this.deliverParkedAnswer(work);
    }
  }
  private promoteSavedAnswers(): void {
    for (const work of this.works()) {
      const answer = work.pendingAnswer?.trim();
      if (work.status !== "to_decide" || !answer || this.workAnswers.has(work.id)) continue;
      const prompt = answer.slice(0, 2000);
      const next: CocoWork = {
        ...work,
        pendingAnswer: undefined,
        advancePrompt: prompt,
        advanceOnAnswer: false,
        resumeSession: true,
        waitingForSession: false,
        recovery: undefined,
        recoverAt: undefined,
        recoveryAttempts: 0,
        objective: work.sessionId ? work.objective : `${work.objective}\nUser decision: ${answer.slice(0, 12000)}`,
      };
      this.update(next, "queued", "Ready to continue");
      this.enqueue({ kind: "execute", priority: work.priority, workId: work.id });
    }
  }
  noteSessionsChanged(status: string): void {
    if (this.stopped || this.blocked || status === "running") return;
    const now = this.now();
    const works = this.works();
    const waiting = works.some(work => work.waitingForSession && work.status === "waiting");
    const queued = works.some(work => work.status === "queued");
    const queuedDecision = [...this.workAnswers.keys()].some(id => Boolean(this.repository.get<CocoWork>("work", id)?.pendingAnswer?.trim()));
    const dueSchedule = this.settings().enabled && this.schedules().some(schedule => schedule.enabled && schedule.confirmed && schedule.nextRunAt <= now);
    if (waiting || queued || queuedDecision || dueSchedule) this.wake();
  }
  notifyWorkspaceUnlocked(): void {
    if (this.stopped || this.blocked) return;
    this.wake();
  }
  reschedule(): void {
    const ready = this.ports.project?.nextReadyAt?.();
    if (ready !== undefined && ready <= this.now()) this.wake();
    else this.armClock();
  }
  private clearClock(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
  private startLeaseRenewal(): void {
    this.stopLeaseRenewal();
    this.leaseRenewal = setInterval(() => {
      if (this.stopped || this.blocked) return;
      if (this.repository.renewLease(this.owner, this.now())) this.lastLeaseRenewal = this.now();
      else this.loseLease();
    }, this.leaseRenewMs);
    this.leaseRenewal.unref?.();
  }
  private stopLeaseRenewal(): void {
    if (this.leaseRenewal) clearInterval(this.leaseRenewal);
    this.leaseRenewal = undefined;
  }
  private loseLease(): void {
    this.stopLeaseRenewal();
    this.abort?.abort(); this.abortExecutions(); this.conversation?.abort.abort();
    for (const run of this.mentionRuns.values()) run.abort.abort();
    this.mentionRuns.clear();
    this.blocked = "CoCo execution ownership expired. Restart to recover safely.";
    this.emit();
  }
  private nextReportAt(now: number): number | undefined {
    if (!this.works().length) return undefined;
    const [hour, minute] = this.settings().reportTime.split(":").map(part => Number(part));
    if (!Number.isInteger(hour) || !Number.isInteger(minute)) return undefined;
    const timezone = this.settings().timezone;
    const today = zonedClock(now, timezone, hour!, minute!, 0);
    const at = today > now ? today : zonedClock(now, timezone, hour!, minute!, 1);
    return at > now ? at : undefined;
  }
  private nextDeadline(now: number): number | undefined {
    let next: number | undefined;
    const consider = (at: number | undefined): void => {
      if (at === undefined || !Number.isFinite(at) || at <= now) return;
      if (next === undefined || at < next) next = at;
    };
    consider(this.lastLeaseRenewal + 5000);
    if (this.wakeAt) consider(this.wakeAt);
    if (!this.settings().enabled) return next;
    consider(this.heartbeatAt);
    for (const schedule of this.schedules()) if (schedule.enabled && schedule.confirmed) consider(schedule.nextRunAt);
    for (const job of this.jobs()) if (job.status === "queued") consider(job.retryAt);
    for (const work of this.works()) if (work.status === "recovering") consider(work.recoverAt);
    if (this.ports.cleanup && this.settings().historyRetentionDays) consider(this.repository.meta("lastHistoryCleanup", 0) + 86400000);
    consider(this.repository.meta("lastWakePrune", 0) + 86400000);
    consider(this.nextReportAt(now));
    consider(this.ports.project?.nextReadyAt?.());
    return next;
  }
  private armClock(): void {
    this.clearClock();
    if (this.stopped || this.blocked) return;
    const now = this.now();
    const at = this.nextDeadline(now);
    if (at === undefined) return;
    const delay = Math.min(MAX_CLOCK_MS, Math.max(1, at - now));
    this.timer = setTimeout(() => { this.timer = undefined; this.wake(); }, delay);
    this.timer.unref?.();
  }
  private wake(): void {
    void this.tick().catch(error => { this.blocked = String(error); this.abort?.abort(); this.abortExecutions(); this.conversation?.abort.abort(); this.deciding?.abort.abort(); this.emit(); }).finally(() => this.armClock());
  }
  private works(): CocoWork[] { return this.repository.list<CocoWork>("work"); }
  private lastInteractionAt(): number {
    return this.repository.list<CocoMessage>("message").reduce((at, m) => m.text.trim() && m.status !== "error" ? Math.max(at, m.at) : at, 0);
  }
  private queueIdleSmallTalk(settings: CocoSettings): void {
    if (settings.wakeEvents?.idle_greeting === false) return;
    if (this.conversation || this.jobs().some(j => CONVERSATION_JOBS.includes(j.kind))) return;
    const lastRemark = this.repository.meta<number>("idleSmallTalkAt", 0);
    const lastUser = this.repository.list<CocoMessage>("message").reduce((at, m) => m.role === "user" ? Math.max(at, m.at) : at, 0);
    if (lastRemark && lastUser <= lastRemark) return;
    const spokenAt = this.repository.meta<VisitState | undefined>("visitState", undefined)?.spokenAt ?? 0;
    if (this.now() - Math.max(this.lastInteractionAt(), spokenAt) < SMALL_TALK_INTERVAL) return;
    this.enqueue({ kind: "greet", priority: 0, input: "smalltalk" });
  }
  private migrateSchedule(schedule: CocoSchedule): CocoSchedule {
    const legacy = schedule as CocoSchedule & { events?: unknown };
    const { events: _events, ...rest } = legacy;
    return (schedule.mode as string) === "checkin" ? { ...rest, mode: "inspection", enabled: false } : rest;
  }
  recordWake(entry: Omit<CocoWakeEntry, "id" | "deliveredAt" | "at">, wake: boolean): void {
    if (!this.ownsExecution()) return;
    const settings = this.settings();
    if (!settings.enabled || !isWakeEntryEnabled(entry, settings)) return;
    appendWakeEntry(this.repository, { ...entry, at: this.now() });
    if (wake) this.scheduleWake();
  }
  private scheduleWake(): void { if (!this.wakeAt) this.wakeAt = this.now() + WAKE_COALESCE_MS; this.armClock(); }
  private ledgerWork(work: CocoWork, outcome: NonNullable<CocoWakeEntry["outcome"]>, reason?: CocoWakeEntry["reason"]): boolean {
    const settings = this.settings();
    if (!settings.enabled || settings.wakeEvents?.work_status === false) return false;
    const workspace = this.ports.context(settings).workspaces.find(w => w.id === work.workspaceId);
    appendWakeEntry(this.repository, {
      at: this.now(), kind: "work_status", workspaceId: work.workspaceId, workspaceName: workspace?.name ?? (isGlobalCocoWorkspace(work.workspaceId) ? "CoCo Team" : work.workspaceId),
      workspacePath: workspace?.path ?? "", workId: work.id, workTitle: work.title, outcome, ...(reason ? { reason } : {}), ...(work.peerOrigin ? { peerOrigin: work.peerOrigin } : {}), ...(work.pluginOrigin ? { pluginOrigin: work.pluginOrigin } : {}),
    });
    return true;
  }
  private wakeEntries(settings: CocoSettings): CocoWakeEntry[] {
    return undeliveredWakeEntries(this.repository).filter(entry => isWakeEntryEnabled(entry, settings));
  }
  private updateWakeSources(previous: CocoSettings, settings: CocoSettings): void {
    const before = previous.wakeEvents, after = settings.wakeEvents;
    if ((before?.vcs === false) !== (after?.vcs === false)) {
      this.vcsWakeGeneration++;
      this.repository.setMeta("vcsBaseline", {});
    }
    const disabledBuiltin = COCO_WAKE_EVENTS.some(event => before?.[event] !== false && after?.[event] === false);
    const disabledPlugin = Object.keys(previous.pluginWakeRules ?? {}).some(
      dir => isPluginWakeEnabled(previous.pluginWakeRules, dir) && !isPluginWakeEnabled(settings.pluginWakeRules, dir),
    );
    if (!disabledBuiltin && !disabledPlugin) return;

    // Disabling a source drops its pending events so re-enabling it starts with new activity.
    const entries = undeliveredWakeEntries(this.repository);
    for (const entry of entries) {
      if (!isWakeEntryEnabled(entry, settings)) this.repository.remove(WAKE_ENTRY_KIND, entry.id);
    }
    const immediate = entries.some(entry => isImmediateWakeEntry(entry) && isWakeEntryEnabled(entry, settings));
    if (!immediate) this.wakeAt = 0;
    for (const job of this.jobs()) {
      if (job.status !== "queued") continue;
      const disabledGreeting = job.kind === "greet" && after?.[job.wakeFingerprint ? "visit" : "idle_greeting"] === false;
      if (disabledGreeting || (job.kind === "autonomous" && job.input === "event" && !immediate)) {
        this.repository.put("job", { ...job, status: "done" });
      }
    }
  }
  private wakeProjects(context: CocoContext): CocoWakeProject[] {
    return context.workspaces.flatMap(w => w.path ? [{ id: w.id, name: w.name, path: w.path }] : []);
  }
  private async readVcs(projects: CocoWakeProject[], settings: CocoSettings): Promise<Record<string, CocoVcsFact | null>> {
    if (settings.wakeEvents?.vcs === false || !this.ports.vcs || !projects.length) return {};
    try { return await this.ports.vcs(projects); } catch (error) { console.warn("[coco] version read failed:", error); return {}; }
  }
  private async heartbeat(): Promise<void> {
    if (this.heartbeatRunning) return;
    this.heartbeatRunning = true;
    try {
      const settingsAtRead = this.settings(), projects = this.wakeProjects(this.ports.context(settingsAtRead));
      const generation = this.vcsWakeGeneration;
      const facts = await this.readVcs(projects, settingsAtRead);
      if (!this.ownsExecution()) return;
      const settings = this.settings();
      if (!settings.enabled) return;
      const current = generation === this.vcsWakeGeneration ? facts : {};
      let baseline = this.repository.meta<Record<string, CocoVcsFact>>("vcsBaseline", {});
      const seeded = seedVcsBaseline(baseline, current);
      if (seeded) { this.repository.setMeta("vcsBaseline", seeded); baseline = seeded; }
      const changed = this.wakeEntries(settings).length > 0 || vcsChanges(projects, baseline, current).length > 0;
      this.repository.transaction(() => {
        if (changed) this.enqueue({ kind: "autonomous", priority: 0, input: "heartbeat" });
        else if (!this.works().some(w => isActiveWork(w.status))) this.queueIdleSmallTalk(settings);
      });
      this.emit(); this.wake();
    } catch (error) { console.warn("[coco] heartbeat failed:", error); }
    finally { this.heartbeatRunning = false; }
  }
  private allowedWorkWorkspaceIds(context: CocoContext, includeGlobal = true): Set<string> {
    const ids = new Set(context.workspaces.map(w => w.id));
    if (includeGlobal) ids.add(COCO_HOME_WORKSPACE_ID);
    return ids;
  }
  private teammateMap(): Map<string, CocoTeammate> {
    return new Map(this.teammates().map(member => [member.id, member]));
  }
  teammateBriefs(): CocoTeammateBrief[] {
    const busy = new Set(busyTeammateIds(this.works(), this.handovers()));
    const store = this.ports.teammateStore;
    return this.teammates().map(member => {
      const rawMemory = store?.readMemory(member.id)?.trim() ?? "";
      const memory = rawMemory ? (rawMemory.length > 320 ? `${rawMemory.slice(0, 320)}…` : rawMemory) : undefined;
      return {
        id: member.id,
        name: member.name,
        duty: member.duty,
        enabled: member.enabled,
        busy: busy.has(member.id),
        ...(memory ? { memory } : {}),
      };
    });
  }
  private commitPlan(job: CocoJob, raw: unknown, pluginOrigin?: CocoPluginOrigin): CocoCommitSummary {
    const live = this.ports.context(this.settings());
    const allowedWorkspaces = this.allowedWorkWorkspaceIds(live, true);
    const plan = validatePlan(raw, allowedWorkspaces, new Set(live.sessions.map(s => s.id)), new Set(this.works().filter(w => isWorkWorkspaceInScope(w.workspaceId, allowedWorkspaces)).map(w => w.id)), new Map(live.sessions.map(s => [s.id, s.workspaceId])), this.teammateMap(), { requireReply: false });
    const before = new Set(this.works().map(w => w.id));
    const ids = this.repository.transaction(() => this.acceptPlan(plan, job, undefined, false, pluginOrigin));
    this.emit(); this.wake();
    const works = ids
      .map(id => this.repository.get<CocoWork>("work", id))
      .filter((w): w is CocoWork => Boolean(w))
      .map(w => ({ id: w.id, title: w.title, status: w.status, workspaceId: w.workspaceId }));
    return { drafted: works.filter(w => !before.has(w.id) && w.status === "draft").length, works };
  }
  private changeSchedule(raw: unknown): { id: string; name: string; enabled?: boolean; nextRunAt?: number; deleted?: true } {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("A scheduled task change must be an object");
    const change = raw as { action?: unknown; scheduleId?: unknown; schedule?: unknown };
    const nested = change.schedule && typeof change.schedule === "object" && !Array.isArray(change.schedule) ? change.schedule as { scheduleId?: unknown; id?: unknown } : {};
    const scheduleId = [change.scheduleId, nested.scheduleId, nested.id].find((v): v is string => typeof v === "string" && v.trim() !== "")?.trim();
    if (!scheduleId) throw new Error("Missing scheduleId: pass the scheduled task's `id` (from the schedules in coco_context) as the top-level `scheduleId` argument, next to `schedule`.");
    const schedule = this.repository.get<CocoSchedule>("schedule", scheduleId);
    if (!schedule) {
      const byName = this.schedules().find(s => s.name.trim().toLowerCase() === scheduleId.toLowerCase());
      throw new Error(byName
        ? `scheduleId must be the scheduled task's id, not its name: use scheduleId "${byName.id}" for "${byName.name}".`
        : `Unknown scheduleId "${scheduleId.slice(0, 120)}". Existing schedule ids are listed in the coordination context and coco_context.`);
    }
    if (change.action === "delete") { this.command({ type: "schedule", action: "delete", id: schedule.id }); return { id: schedule.id, name: schedule.name, deleted: true }; }
    if (change.action === "pause") { if (schedule.enabled) this.command({ type: "schedule", action: "toggle", id: schedule.id }); }
    else if (change.action === "resume") this.command({ type: "schedule", action: "confirm", id: schedule.id });
    else if (change.action === "update") {
      if (!change.schedule || typeof change.schedule !== "object" || Array.isArray(change.schedule)) throw new Error("update needs a `schedule` object with the fields to change");
      const patch = change.schedule as Partial<CocoSchedule>;
      const editable = ["name", "objective", "mode", "enabled", "providerId", "cadence", "acceptance", "runMode", "reasoningEffort"] as const;
      const next: CocoSchedule = { ...schedule, ...Object.fromEntries(editable.filter(key => patch[key] !== undefined).map(key => [key, patch[key]])), ...(patch.scope ? { scope: { ...schedule.scope, ...patch.scope } } : {}) };
      this.command({ type: "schedule", action: "save", schedule: next });
    } else throw new Error("Unknown scheduled task action");
    const saved = this.repository.get<CocoSchedule>("schedule", schedule.id)!;
    return { id: saved.id, name: saved.name, enabled: saved.enabled, nextRunAt: saved.nextRunAt };
  }
  private resolveTeammateById(rawId: unknown): CocoTeammate {
    const id = typeof rawId === "string" ? rawId.trim() : "";
    if (!id) throw new Error("Missing id: pass the teammate's `id` (from [TEAMMATES] or coco_teammate list).");
    const existing = this.teammates().find(member => member.id === id);
    if (!existing) {
      const byName = this.teammates().find(member => member.name.trim().toLowerCase() === id.toLowerCase());
      throw new Error(byName
        ? `id must be the teammate's id, not its name: use id "${byName.id}" for "${byName.name}".`
        : `Unknown teammate id "${id.slice(0, 120)}". Existing teammate ids are listed in [TEAMMATES] and coco_teammate list.`);
    }
    return existing;
  }
  private manageTeammateFromChat(raw: unknown): unknown {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Teammate details must be an object");
    const input = raw as { action?: unknown; id?: unknown; name?: unknown; duty?: unknown; enabled?: unknown; providerId?: unknown; presetAvatarId?: unknown; memory?: unknown; agentPrompt?: unknown };
    const action = input.action === undefined ? "create" : input.action;
    if (action === "get") {
      const member = this.resolveTeammateById(input.id);
      const busy = new Set(busyTeammateIds(this.works(), this.handovers()));
      const store = this.ports.teammateStore;
      const memory = store?.readMemory(member.id) ?? "";
      const rawPrompt = store?.readAgentPrompt?.(member.id) ?? "";
      const defaultPrompt = store?.defaultAgentPrompt?.() ?? "";
      const hasFilePrompt = Boolean(rawPrompt.trim());
      const customized = hasFilePrompt && (!defaultPrompt.trim() || rawPrompt.trim() !== defaultPrompt.trim());
      return {
        id: member.id,
        name: member.name,
        duty: member.duty,
        dutyVersion: member.dutyVersion,
        enabled: member.enabled,
        busy: busy.has(member.id),
        ...(member.providerId ? { providerId: member.providerId } : {}),
        ...(member.presetAvatarId ? { presetAvatarId: member.presetAvatarId } : {}),
        hasCustomAvatar: Boolean(member.avatar),
        memory,
        agentPrompt: hasFilePrompt ? rawPrompt : defaultPrompt,
        agentPromptCustomized: customized,
        createdAt: member.createdAt,
        updatedAt: member.updatedAt,
      };
    }
    if (action === "update") {
      const existing = this.resolveTeammateById(input.id);
      const hasAnyField =
        input.name !== undefined ||
        input.duty !== undefined ||
        input.enabled !== undefined ||
        input.providerId !== undefined ||
        input.presetAvatarId !== undefined ||
        input.memory !== undefined ||
        input.agentPrompt !== undefined;
      if (!hasAnyField) {
        throw new Error("update needs at least one field to change (name, duty, enabled, providerId, presetAvatarId, memory, or agentPrompt).");
      }
      if (input.name !== undefined && typeof input.name !== "string") throw new Error("Invalid teammate name");
      if (input.duty !== undefined && typeof input.duty !== "string") throw new Error("Invalid teammate duties");
      if (input.enabled !== undefined && typeof input.enabled !== "boolean") throw new Error("Invalid teammate availability flag");
      if (input.providerId !== undefined && input.providerId !== null && typeof input.providerId !== "string") {
        throw new Error("Invalid teammate model");
      }
      if (input.presetAvatarId !== undefined && input.presetAvatarId !== null && typeof input.presetAvatarId !== "string") {
        throw new Error("Unknown built-in avatar");
      }
      if (input.memory !== undefined && input.memory !== null && typeof input.memory !== "string") {
        throw new Error("Invalid teammate memory");
      }
      if (input.agentPrompt !== undefined && input.agentPrompt !== null && typeof input.agentPrompt !== "string") {
        throw new Error("Invalid teammate AGENT.md");
      }
      const nextName = input.name !== undefined ? input.name.trim() : existing.name;
      const nextDuty = input.duty !== undefined ? input.duty.trim() : existing.duty;
      const nextEnabled = input.enabled !== undefined ? input.enabled : existing.enabled;
      if (nextName) {
        const normalized = nextName.toLowerCase();
        const duplicate = this.teammates().find(member => member.id !== existing.id && member.name.trim().toLowerCase() === normalized);
        if (duplicate) {
          throw new Error(`Teammate "${duplicate.name}" already exists (id: "${duplicate.id}"). Choose a different name.`);
        }
      }
      const providerIdArg: string | null | undefined =
        input.providerId === undefined
          ? undefined
          : input.providerId === null || !input.providerId.trim()
            ? null
            : input.providerId.trim();
      const presetAvatarArg: string | null | undefined =
        input.presetAvatarId === undefined
          ? undefined
          : input.presetAvatarId === null || !input.presetAvatarId.trim()
            ? null
            : input.presetAvatarId.trim();
      const memoryArg: string | undefined =
        input.memory === undefined ? undefined : input.memory === null ? "" : input.memory;
      const agentPromptArg: string | undefined =
        input.agentPrompt === undefined ? undefined : input.agentPrompt === null ? "" : input.agentPrompt;
      this.command({
        type: "teammate",
        action: "save",
        teammate: {
          id: existing.id,
          name: nextName,
          duty: nextDuty,
          enabled: nextEnabled,
          ...(providerIdArg !== undefined ? { providerId: providerIdArg } : {}),
          ...(presetAvatarArg !== undefined ? { presetAvatarId: presetAvatarArg } : {}),
          ...(memoryArg !== undefined ? { memory: memoryArg } : {}),
          ...(agentPromptArg !== undefined ? { agentPrompt: agentPromptArg } : {}),
        },
      });
      const updated = this.repository.get<CocoTeammate>("teammate", existing.id);
      if (!updated) throw new Error("Could not update teammate");
      return {
        id: updated.id,
        name: updated.name,
        duty: updated.duty,
        dutyVersion: updated.dutyVersion,
        enabled: updated.enabled,
        ...(updated.providerId ? { providerId: updated.providerId } : {}),
        ...(updated.presetAvatarId ? { presetAvatarId: updated.presetAvatarId } : {}),
        updatedAt: updated.updatedAt,
      };
    }
    if (action !== "create") throw new Error("action must be create | update | get | list.");
    const name = typeof input.name === "string" ? input.name.trim() : "";
    const duty = typeof input.duty === "string" ? input.duty.trim() : "";
    const enabled = input.enabled === undefined ? true : input.enabled;
    if (typeof enabled !== "boolean") throw new Error("Invalid teammate availability flag");
    if (input.providerId !== undefined && input.providerId !== null && typeof input.providerId !== "string") {
      throw new Error("Invalid teammate model");
    }
    const providerId = typeof input.providerId === "string" && input.providerId.trim() ? input.providerId.trim() : undefined;
    if (input.presetAvatarId !== undefined && input.presetAvatarId !== null && typeof input.presetAvatarId !== "string") {
      throw new Error("Unknown built-in avatar");
    }
    const presetAvatarId = typeof input.presetAvatarId === "string" && input.presetAvatarId.trim() ? input.presetAvatarId.trim() : undefined;
    if (input.memory !== undefined && input.memory !== null && typeof input.memory !== "string") throw new Error("Invalid teammate memory");
    if (input.agentPrompt !== undefined && input.agentPrompt !== null && typeof input.agentPrompt !== "string") throw new Error("Invalid teammate AGENT.md");
    const memory = typeof input.memory === "string" && input.memory.trim() ? input.memory : undefined;
    const agentPrompt = typeof input.agentPrompt === "string" && input.agentPrompt.trim() ? input.agentPrompt : undefined;
    if (name) {
      const normalized = name.toLowerCase();
      const duplicate = this.teammates().find(member => member.name.trim().toLowerCase() === normalized);
      if (duplicate) {
        throw new Error(`Teammate "${duplicate.name}" already exists (id: "${duplicate.id}"). Reuse that teammate or choose a different name.`);
      }
    }
    const beforeIds = new Set(this.teammates().map(member => member.id));
    this.command({
      type: "teammate",
      action: "save",
      teammate: {
        name,
        duty,
        enabled,
        ...(providerId ? { providerId } : {}),
        ...(presetAvatarId ? { presetAvatarId } : {}),
        ...(memory !== undefined ? { memory } : {}),
        ...(agentPrompt !== undefined ? { agentPrompt } : {}),
      },
    });
    const created = this.teammates().find(member => !beforeIds.has(member.id));
    if (!created) throw new Error("Could not create teammate");
    return {
      id: created.id,
      name: created.name,
      duty: created.duty,
      dutyVersion: created.dutyVersion,
      enabled: created.enabled,
      ...(created.providerId ? { providerId: created.providerId } : {}),
      ...(created.presetAvatarId ? { presetAvatarId: created.presetAvatarId } : {}),
      createdAt: created.createdAt,
    };
  }
  private supersededByRun(schedule: CocoSchedule | undefined): (work: CocoWork) => boolean {
    if (schedule?.mode !== "fixed") return () => false;
    return work => work.status === "to_decide" && work.scheduleIds.includes(schedule.id);
  }
  private modelWork(context: CocoContext): CocoWork[] {
    const live = new Set(context.sessions.map(s => s.id));
    const allowedWorkspaces = this.allowedWorkWorkspaceIds(context, true);
    return this.works().filter(w => isWorkWorkspaceInScope(w.workspaceId, allowedWorkspaces)).map(w => w.sessionId && !live.has(w.sessionId) ? { ...w, sessionId: undefined } : w);
  }
  private recordScheduleRun(job: CocoJob, patch: Partial<Omit<CocoScheduleRun, "id" | "scheduleId">>): void {
    if (job.kind !== "inspect" || !job.scheduleId) return;
    const previous = this.repository.get<CocoScheduleRun>("scheduleRun", job.id);
    const scheduleName = this.repository.get<CocoSchedule>("schedule", job.scheduleId)?.name ?? previous?.scheduleName ?? "Removed scheduled task";
    this.repository.put<CocoScheduleRun>("scheduleRun", { startedAt: this.now(), status: "running", workIds: [], ...previous, ...patch, id: job.id, scheduleId: job.scheduleId, scheduleName, attempts: (job.retries ?? 0) + 1 });
    if (previous) return;
    const runs = this.repository.list<CocoScheduleRun>("scheduleRun");
    for (const old of runs.slice(0, Math.max(0, runs.length - KEPT_SCHEDULE_RUNS))) this.repository.remove("scheduleRun", old.id);
  }
  private jobs(): CocoJob[] { return this.repository.pending<CocoJob>("job"); }
  private schedules(): CocoSchedule[] { return this.repository.list<CocoSchedule>("schedule"); }
  private teammates(): CocoTeammate[] {
    const store = this.ports.teammateStore;
    return this.repository.list<CocoTeammate>("teammate").map(member =>
      member.avatar?.fileName && store
        ? { ...member, avatar: { ...member.avatar, path: store.avatarPath(member.avatar.fileName) } }
        : member,
    );
  }
  private cocoName(): string { return normalizeCocoName(this.repository.meta(COCO_NAME_META_KEY, COCO_CAPTAIN_NAME)); }
  private handovers(): CocoSessionHandover[] { return this.repository.list<CocoSessionHandover>("sessionHandover"); }
  private teamChatMessages(limit = 200): CocoTeamChatMessage[] {
    const out: CocoTeamChatMessage[] = [];
    for (const msg of this.repository.recent<CocoTeamChatMessage>("teamChatMessage", limit)) {
      if (msg.kind === "user") {
        out.push(msg);
        continue;
      }
      const cleaned = sanitizeTeamChatText(msg.text);
      if (!cleaned) continue;
      out.push(cleaned === msg.text ? msg : { ...msg, text: cleaned });
    }
    return out;
  }
  private nextScheduleTime(schedule: Pick<CocoSchedule, "cadence">): number {
    const next = nextRunAt(schedule.cadence, new Date(this.now())).getTime();
    if (!Number.isSafeInteger(next) || next <= this.now()) throw new Error("Schedule exceeds the supported time range");
    return next;
  }
  private bootScheduleTime(schedule: Pick<CocoSchedule, "cadence" | "nextRunAt">): number {
    if (schedule.cadence.kind !== "minute" || !Number.isSafeInteger(schedule.nextRunAt) || schedule.nextRunAt <= 0) return this.nextScheduleTime(schedule);
    const period = schedule.cadence.n * 60000, now = this.now();
    if (schedule.nextRunAt > now) return schedule.nextRunAt - now <= period ? schedule.nextRunAt : this.nextScheduleTime(schedule);
    return schedule.nextRunAt + (Math.floor((now - schedule.nextRunAt) / period) + 1) * period;
  }
  private enqueue(input: Omit<CocoJob, "id" | "status" | "at">): void {
    if (input.kind === "followup") {
      if (!parseFollowupMessage(input.input) && this.jobs().some(j => j.status === "queued" && j.kind === "followup" && j.workId === input.workId && !parseFollowupMessage(j.input))) return;
      this.repository.put("job", { ...input, id: randomUUID(), status: "queued", at: this.now() });
      return;
    }
    if (input.kind === "plan" && input.planRequestId) {
      if (this.jobs().some(j => j.status !== "done" && j.kind === "plan" && (j.planRequestId ?? j.messageId) === input.planRequestId)) return;
      this.repository.put("job", { ...input, id: randomUUID(), status: "queued", at: this.now() });
      return;
    }
    if (this.jobs().some(j => j.status !== "done" && j.kind === input.kind && (input.workId ? j.workId === input.workId : input.scheduleId ? j.scheduleId === input.scheduleId : input.messageId ? j.messageId === input.messageId : input.kind === "inspect" ? !j.scheduleId : true))) return;
    this.repository.put("job", { ...input, id: randomUUID(), status: "queued", at: this.now() });
  }
  private update(work: CocoWork, status: CocoWork["status"], text: string, prompt?: CocoDecisionPrompt | null, liveQuestion = false): CocoWork {
    if (status !== work.status && (status === "completed" || (status === "to_decide" && !liveQuestion))) {
      const exhausted = /^Automatic (?:recovery|continuation) limit reached/.test(text.trim());
      if (this.ledgerWork({ ...work, status }, status === "completed" ? "completed" : "failed", status === "to_decide" && exhausted ? "retries_exhausted" : undefined)) this.scheduleWake();
    }
    return this.repository.put("work", {
      ...work,
      status,
      summary: text,
      updatedAt: this.now(),
      ...(status === "to_decide"
        ? { decision: text, decisionPrompt: decisionPromptFor(text, prompt) }
        : { decision: undefined, decisionPrompt: undefined }),
      timeline: [...work.timeline, { at: this.now(), text, status, revision: work.revision }],
    });
  }
  private runState(settings: CocoSettings, resumeAt: () => number | undefined): CocoSnapshot["state"] {
    return this.blocked ? "blocked" : this.stopped ? "stopping" : !settings.enabled ? "paused" : (this.active || this.executions.size) ? "working" : resumeAt() ? "cooldown" : "idle";
  }
  activity(): CocoActivity {
    const state = this.runState(this.settings(), () => this.budget.state().resumeAt);
    return cocoActivity({ state, chat: this.ports.chatStatus?.() ?? this.ports.chatState?.(), chatJob: this.conversation?.job, planningJob: this.active, executionJob: this.executionJob(), activeJob: this.active ?? this.executionJob(), work: state === "working" ? this.works() : [] });
  }
  private liveBusyTeammateIds(
    works: readonly CocoWork[] = this.works(),
    handovers: readonly CocoSessionHandover[] = this.handovers(),
  ): string[] {
    const ids = new Set(busyTeammateIds(works, handovers));
    for (const lane of this.allLanes()) {
      if (lane.abort.signal.aborted) continue;
      const work = lane.job.workId ? this.repository.get<CocoWork>("work", lane.job.workId) : undefined;
      if (!work || isTerminalWork(work.status) || work.status === "waiting") continue;
      const memberId = work.assignee?.memberId;
      if (memberId && memberId !== COCO_CAPTAIN_ID) ids.add(memberId);
    }
    return [...ids];
  }
  private isTeammateBusy(
    memberId: string,
    works: readonly CocoWork[] = this.works(),
    handovers: readonly CocoSessionHandover[] = this.handovers(),
  ): boolean {
    return this.liveBusyTeammateIds(works, handovers).includes(memberId);
  }
  private hasRunningTasksForDisable(): boolean {
    const parked = new Set(this.parkedLanes.keys());
    if (this.works().some(work => isWorkInFlight(work, parked))) return true;
    if (this.allLanes().length > 0 || this.active || this.deciding || this.followups.size > 0 || this.mentionRuns.size > 0) return true;
    if (this.conversation && this.conversation.job.kind !== "greet") return true;
    if (this.jobs().some(job => job.kind === "plan" || job.kind === "inspect")) return true;
    return false;
  }
  private hasRunningTasksForWorkspaces(workspaceIds: readonly string[]): boolean {
    if (!workspaceIds.length) return false;
    const target = new Set(workspaceIds);
    const parked = new Set(this.parkedLanes.keys());
    return this.works().some(work =>
      target.has(work.workspaceId)
      && (isWorkInFlight(work, parked) || Boolean(this.executionForWork(work.id)) || this.active?.workId === work.id),
    );
  }
  private hasRunningTasksForSchedule(scheduleId: string): boolean {
    if (!scheduleId) return false;
    if (this.active?.kind === "inspect" && this.active.scheduleId === scheduleId) return true;
    if (this.jobs().some(job => job.kind === "inspect" && job.scheduleId === scheduleId && job.status === "running")) return true;
    const parked = new Set(this.parkedLanes.keys());
    return this.works().some(work =>
      work.scheduleIds.includes(scheduleId)
      && (isWorkInFlight(work, parked) || Boolean(this.executionForWork(work.id)) || this.active?.workId === work.id),
    );
  }
  private stopActiveWorkInTx(options: {
    workspaceIds?: readonly string[] | undefined;
    scheduleId?: string | undefined;
    reason?: string | undefined;
    stopConversation?: boolean | undefined;
  } = {}): Promise<void>[] {
    const waited: Promise<void>[] = [];
    const track = (promise: Promise<void> | undefined): void => {
      if (promise) waited.push(promise);
    };
    const isGlobal = !options.workspaceIds && !options.scheduleId;
    const targetWorkspaces = options.workspaceIds ? new Set(options.workspaceIds) : undefined;
    const targetScheduleId = options.scheduleId;
    const matchesWork = (work: CocoWork): boolean =>
      isGlobal
        ? true
        : targetScheduleId
          ? work.scheduleIds.includes(targetScheduleId)
          : targetWorkspaces
            ? targetWorkspaces.has(work.workspaceId)
            : false;
    const defaultReason = options.reason ?? (
      targetScheduleId
        ? "The source scheduled task changed; this task was stopped."
        : targetWorkspaces
          ? "Project access changed; this task was stopped before excluding this project."
          : "CoCo automation was stopped before disabling CoCo."
    );
    const parked = new Set(this.parkedLanes.keys());
    for (const work of this.works()) {
      if (!matchesWork(work)) continue;
      const lane = this.executionForWork(work.id);
      const followup = this.followups.get(work.id);
      const inFlight = Boolean(lane) || Boolean(followup) || isWorkInFlight(work, parked) || this.workAnswers.has(work.id) || this.active?.workId === work.id;
      if (inFlight) {
        if (lane) track(lane.promise);
        if (followup) track(followup.promise);
        if (this.active?.workId === work.id) track(this.worker);
        if (this.deciding?.job.workId === work.id) track(this.deciding.promise);
        const nextStatus: "cancelled" | "waiting" = work.handover ? "cancelled" : "waiting";
        this.haltWork({ ...work, waitingForSession: false }, nextStatus, defaultReason);
      } else if (work.status === "queued" && isGlobal) {
        this.clearQueuedWorkJobs(work.id);
      }
    }
    if (targetScheduleId) {
      for (const pending of this.jobs()) {
        if (pending.kind === "inspect" && pending.scheduleId === targetScheduleId && pending.status === "queued") {
          this.repository.put("job", { ...pending, status: "done" });
        }
      }
      if (this.active?.kind === "inspect" && this.active.scheduleId === targetScheduleId) {
        track(this.worker);
        this.abort?.abort();
      }
      for (const run of this.repository.list<CocoScheduleRun>("scheduleRun")) {
        if (run.scheduleId === targetScheduleId && (run.status === "running" || run.status === "retrying")) {
          this.repository.put<CocoScheduleRun>("scheduleRun", { ...run, status: "failed", error: defaultReason, retryAt: undefined, endedAt: this.now() });
        }
      }
    } else if (isGlobal) {
      for (const pending of this.jobs()) {
        if (pending.status === "queued") this.repository.put("job", { ...pending, status: "done" });
      }
      for (const run of this.repository.list<CocoScheduleRun>("scheduleRun")) {
        if (run.status === "running" || run.status === "retrying") {
          this.repository.put<CocoScheduleRun>("scheduleRun", { ...run, status: "failed", error: defaultReason, retryAt: undefined, endedAt: this.now() });
        }
      }
      for (const lane of this.allLanes()) { track(lane.promise); lane.abort.abort(); }
      for (const lane of this.followups.values()) { track(lane.promise); lane.abort.abort(); }
      for (const run of this.mentionRuns.values()) { track(run.promise); run.abort.abort(); }
      if (this.conversation) { track(this.conversation.promise); this.conversation.abort.abort(); }
      if (this.deciding) { track(this.deciding.promise); this.deciding.abort.abort(); }
      if (this.worker) { track(this.worker); this.abort?.abort(); }
      for (const pending of this.decisions.values()) pending.reject(new Error(defaultReason));
      this.decisions.clear();
      for (const deliver of [...this.workAnswers.values()]) deliver(null);
      this.workAnswers.clear();
    } else if (targetWorkspaces) {
      if (options.stopConversation !== false && this.conversation) {
        track(this.conversation.promise);
        this.conversation.abort.abort();
      }
      for (const pending of this.jobs()) {
        if (pending.kind === "plan" && pending.status === "queued" && pending.input && targetWorkspaces.has(pending.input)) {
          this.repository.put("job", { ...pending, status: "done" });
        }
      }
      if (this.active?.kind === "plan" && this.active.input && targetWorkspaces.has(this.active.input)) {
        this.repository.put("job", { ...this.active, status: "done" });
        track(this.worker);
        this.abort?.abort();
      }
    }
    return waited;
  }
  stopActiveWork(options: {
    workspaceIds?: readonly string[] | undefined;
    scheduleId?: string | undefined;
    reason?: string | undefined;
    stopConversation?: boolean | undefined;
  } = {}): CocoSnapshot {
    if (!this.ownsExecution() || this.blocked) throw new Error(this.blocked ?? "CoCo is initializing or stopping; retry when it is ready");
    this.repository.transaction(() => {
      this.stopActiveWorkInTx(options);
    });
    this.emit();
    return this.snapshot();
  }
  async stopAndRun<T>(
    options: {
      workspaceIds?: readonly string[] | undefined;
      scheduleId?: string | undefined;
      reason?: string | undefined;
      stopConversation?: boolean | undefined;
    },
    fn: () => T,
    timeoutMs = 6000,
  ): Promise<T> {
    if (!this.ownsExecution() || this.blocked) throw new Error(this.blocked ?? "CoCo is initializing or stopping; retry when it is ready");
    this.suspendingCount++;
    try {
      let waited: Promise<void>[] = [];
      this.repository.transaction(() => {
        waited = this.stopActiveWorkInTx(options);
      });
      this.emit();
      if (waited.length > 0) {
        await waitWithTimeout(Promise.allSettled(waited), timeoutMs);
      }
      return fn();
    } finally {
      this.suspendingCount = Math.max(0, this.suspendingCount - 1);
      if (this.suspendingCount === 0 && !this.stopped && !this.blocked) {
        this.wake();
      }
    }
  }
  snapshot(): CocoSnapshot {
    const settings = this.settings(), { daily, estimated, resumeAt } = this.budget.state(), budget = { daily, estimated };
    const schedules = this.schedules(), history = schedules.map(schedule => ({ id:schedule.id, page:this.repository.history(schedule.id) }));
    const state = this.runState(settings, () => resumeAt);
    const works = this.works();
    const teammates = this.teammates();
    const sessionHandovers = this.handovers();
    const recentMessages = this.repository.recent<CocoMessage>("message", 200);
    return { activationSeen: this.repository.meta("activationSeen", false), pendingPlans:this.jobs().filter(j=>j.kind==="plan"&&(j.planRequestId||j.messageId)).map(j=>({requestId:(j.planRequestId??j.messageId)!,title:(j.planPrompt??"").slice(0,180),status:j.status as "queued"|"running"})), backgroundTasks: this.ports.backgroundTasks?.() ?? [], chat: this.ports.chatState?.(), chatJob:this.conversation?.job, planningJob:this.active, executionJob:this.executionJob(), reportJob:this.jobs().find(j=>j.kind==="report"), runningScheduleIds:[...new Set(this.jobs().filter(j=>j.kind==="inspect"&&j.scheduleId).map(j=>j.scheduleId!))], toolApprovals: this.repository.list<CocoToolApproval>("toolApproval").filter(a => ["pending", "approved"].includes(a.status)), settings, state, activeJob: this.active ?? this.executionJob(), error: this.blocked, resumeAt, budget, work: works, schedules, messages: recentMessages, reports: this.repository.list<CocoReport>("report").reverse(), verifications: this.repository.list("verification"), attempts: this.repository.list("attempt"), scheduleRuns: recentRuns([...this.repository.list<CocoScheduleRun>("scheduleRun"), ...chatRuns(works, recentMessages)], RECENT_SCHEDULE_RUNS), legacyRuns: history.flatMap(h=>h.page.runs), legacyCursors: Object.fromEntries(history.map(h=>[h.id,h.page.nextCursor])), workspaces: this.ports.context(settings).workspaces, teammates, busyTeammateIds: this.liveBusyTeammateIds(works, sessionHandovers), parkedWorkIds: [...this.parkedLanes.keys()], sessionHandovers, teamChatMessages: this.teamChatMessages(), mentionPendingIds: [...new Set([...this.mentionRuns.values()].map(run => run.memberId))], ...this.ports.settingsOptions?.() };
  }
  command(command: CocoCommand): CocoSnapshot {
    if (!this.ownsExecution() || this.blocked) throw new Error(this.blocked ?? "CoCo is initializing or stopping; retry when it is ready");
    if (!command || typeof command !== "object") throw new Error("Invalid CoCo command");
    const pendingMentions: Array<{ teammate: CocoTeammate; userMsg: CocoTeamChatMessage; workId?: string | undefined }> = [];
    const pendingPeerMentions: Array<{ shortId: string; name: string; userMsg: CocoTeamChatMessage }> = [];
    const passivePeerDone: Array<{ convId: string; messageId: string }> = [];
    this.repository.transaction(() => {
      switch (command.type) {
        case "wake": {
          const settings = this.settings();
          if (!settings.enabled || settings.wakeEvents?.visit === false) break;
          if (this.conversation || this.jobs().some(j => CONVERSATION_JOBS.includes(j.kind))) break;
          const snapshot = this.snapshot();
          const previous = this.repository.meta<VisitState | undefined>("visitState", undefined);
          const lastInteraction = this.lastInteractionAt();
          const visit = visitWake(snapshot, previous, lastInteraction, this.now());
          if (!visit.mode) {
            this.repository.setMeta("visitState", { fingerprint: visit.fingerprint, spokenAt: previous?.spokenAt ?? 0 });
            break;
          }
          if (visit.mode === "smalltalk" && this.now() - this.repository.meta<number>("lastVisitWake", 0) < 60000) break;
          this.repository.setMeta("lastVisitWake", this.now());
          if (snapshot.resumeAt || !snapshot.workspaces.length) {
            const active = snapshot.work.find(w => snapshot.workspaces.some(p => p.id === w.workspaceId) && isActiveWork(w.status));
            const stage = active ? `“${active.title}” is ${active.status === "verifying" ? "being verified" : active.status === "recovering" ? "recovering" : "in progress"}. ` : "";
            const fallback = snapshot.resumeAt ? `${stage}Automatic work is waiting for its budget to reset; we can still chat.` : "I'm here. Add a project when you're ready, or we can talk first.";
            this.publishNotice(`visit-${this.now()}`, fallback);
            this.repository.setMeta("visitState", { fingerprint: visit.fingerprint, spokenAt: this.now() });
          } else this.enqueue({ kind: "greet", priority: 0, input: visit.mode, wakeFingerprint: visit.fingerprint });
          break;
        }
        case "activation": {
          if (!["visit", "enable"].includes(command.action)) throw new Error("Unknown activation action");
          this.repository.setMeta("activationSeen", true);
          if (command.action === "enable") {
            this.repository.setMeta("settings", { ...this.settings(), enabled: true });
            this.heartbeatAt = this.now() + this.settings().heartbeatMinutes * 60000;
            this.ports.scopeChanged?.();
          }
          break;
        }
        case "chatControl": {
          if (command.action === "stop") { if (!this.conversation) throw new Error("CoCo is not replying"); this.conversation.abort.abort(); }
          else if (!this.ports.chatControl) throw new Error("CoCo Chat is unavailable");
          else {
            const activeQuestion = command.action === "answer" ? this.ports.chatState?.()?.question : undefined;
            this.ports.chatControl(command);
            if (command.action === "answer") {
              const at = this.now();
              const selectedText = (command.selections?.length ? command.selections.join(", ") : command.selected).trim();
              const comment = !command.custom && typeof command.comment === "string" ? command.comment.trim() : "";
              const legacyText = comment ? `${selectedText}\n${comment}` : selectedText;
              this.repository.put<CocoMessage>("message", { id: randomUUID(), role: "user", text: legacyText, at });
              appendTeamChatMessage(this.repository, {
                id: `answer-${command.requestId}`,
                at,
                kind: "user",
                senderId: "user",
                senderNameSnapshot: "You",
                text: selectedText,
                ...(activeQuestion && activeQuestion.requestId === command.requestId
                  ? {
                      askQuote: {
                        question: activeQuestion.question,
                        ...(activeQuestion.onBehalfOf ? { onBehalfOf: activeQuestion.onBehalfOf } : {}),
                        ...(comment ? { comment } : {}),
                      },
                    }
                  : comment
                    ? { askQuote: { question: "", comment } }
                    : {}),
              });
            }
          }
          break;
        }
        case "toolApproval": {
          const approval = this.repository.get<CocoToolApproval>("toolApproval", command.id);
          const work = approval && this.repository.get<CocoWork>("work", approval.workId);
          if (!approval || approval.status !== "pending" || !work || work.status !== "to_decide" || work.revision !== approval.revision || (this.active?.workId === work.id || this.executionForWork(work.id))) throw new Error("This tool decision is no longer current");
          if (!["approve", "deny"].includes(command.action)) throw new Error("Unknown tool decision");
          this.repository.put("toolApproval", { ...approval, status: command.action === "approve" ? "approved" : "denied" });
          if (command.action === "approve") this.applyWorkCommand({ type: "work", id: work.id, action: "resume" });
          else this.update(work, "waiting", "Tool invocation declined by you. Revise the goal before continuing.");
          break;
        }
        case "goal": {
          if (!["start", "cancel"].includes(command.action)) throw new Error("Unknown goal action");
          const work = this.works().filter(w => (w.goalId === command.id || w.goalIds?.includes(command.id)) && !isTerminalWork(w.status));
          const plans=this.jobs().filter(j=>j.kind==="plan"&&((j.planRequestId ?? j.messageId)===command.id || j.messageId===command.id));
          if(command.action==="cancel"&&plans.length){for(const plan of plans)this.repository.put("job",{...plan,status:"done"});if(this.active?.kind==="plan"&&((this.active.planRequestId ?? this.active.messageId)===command.id || this.active.messageId===command.id))this.abort?.abort();}
          if (!work.length && !plans.length) throw new Error("Unknown or finished goal");
          for (const item of work) if (command.action === "cancel" || item.status === "draft") this.applyWorkCommand({ type: "work", id: item.id, action: command.action });
          break;
        }
        case "stopAll": {
          this.stopActiveWorkInTx({
            workspaceIds: command.workspaceIds,
            scheduleId: command.scheduleId,
            reason: command.reason,
          });
          break;
        }
        case "settings": {
          const settings = validateSettings(command.settings);
          const previous = this.settings();
          const disabling = previous.enabled && !settings.enabled;
          const newlyExcluded = settings.excludedWorkspaceIds.filter(id => !previous.excludedWorkspaceIds.includes(id));
          if (disabling) {
            if (this.hasRunningTasksForDisable()) {
              if (command.stopRunning !== true) {
                throw new Error("Stop all running CoCo tasks before disabling CoCo.");
              }
              this.stopActiveWorkInTx({ reason: "CoCo automation was stopped before disabling CoCo." });
            } else {
              if (this.conversation?.job.kind === "greet") this.conversation.abort.abort();
              for (const job of this.jobs()) if (job.kind === "greet" && job.status === "queued") this.repository.put("job", { ...job, status: "done" });
            }
          } else if (newlyExcluded.length > 0 && this.hasRunningTasksForWorkspaces(newlyExcluded)) {
            if (command.stopRunning !== true) {
              throw new Error("Stop running tasks in the excluded projects before saving exclusions.");
            }
            this.stopActiveWorkInTx({
              workspaceIds: newlyExcluded,
              reason: "Project access changed; task was stopped before excluding this project.",
            });
          }
          if (settings.wakeEvents === undefined && previous.wakeEvents !== undefined) settings.wakeEvents = previous.wakeEvents;
          if (settings.pluginWakeRules === undefined && previous.pluginWakeRules !== undefined) settings.pluginWakeRules = previous.pluginWakeRules;
          this.repository.setMeta("settings", settings);
          this.updateWakeSources(previous, settings);
          if (settings.enabled && (!previous.enabled || settings.heartbeatMinutes !== previous.heartbeatMinutes)) this.heartbeatAt = this.now() + settings.heartbeatMinutes * 60000;
          if (settings.enabled) this.repository.setMeta("activationSeen", true);
          const scopeChanged = JSON.stringify([...previous.excludedWorkspaceIds].sort()) !== JSON.stringify([...settings.excludedWorkspaceIds].sort());
          if (settings.enabled && (scopeChanged || !previous.enabled)) this.ports.scopeChanged?.();
          if (scopeChanged) {
            this.repository.setMeta("contextSince", this.now());
            this.conversation?.abort.abort();
          }
          break;
        }
        case "wakeSettings": {
          const previous = this.settings();
          const nextWakeEvents = command.events !== undefined
            ? { ...previous.wakeEvents, ...validateWakeSettings(command.events) }
            : previous.wakeEvents;
          const nextPluginWakeRules = command.pluginRules !== undefined
            ? { ...previous.pluginWakeRules, ...validatePluginWakeRules(command.pluginRules) }
            : previous.pluginWakeRules;
          const settings: CocoSettings = {
            ...previous,
            ...(nextWakeEvents !== undefined ? { wakeEvents: nextWakeEvents } : {}),
            ...(nextPluginWakeRules !== undefined ? { pluginWakeRules: nextPluginWakeRules } : {}),
          };
          this.repository.setMeta("settings", settings);
          this.updateWakeSources(previous, settings);
          break;
        }
        case "chat": {
          if (!this.settings().enabled) throw new Error("Enable CoCo before sending a message.");
          if (typeof command.text !== "string" || !command.text.trim() || command.text.length > 20000) throw new Error("Enter a goal of at most 20,000 characters");
          if (command.handoverInstruction !== undefined && (typeof command.handoverInstruction !== "string" || command.handoverInstruction.trim().length === 0 || command.handoverInstruction.length > 4000)) throw new Error("Invalid hand-over instruction");
          if (command.workId && !this.repository.get("work", command.workId)) throw new Error("Unknown work reference");
          if (this.conversation?.job.kind === "greet") this.conversation.abort.abort();
          for (const job of this.jobs()) if (job.kind === "greet" && job.status === "queued") this.repository.put("job", { ...job, status: "done" });
          const message: CocoMessage = { id: randomUUID(), role: "user", text: command.text.trim(), at: this.now(), ...(command.workId ? { workId: command.workId } : {}) };
          this.repository.put("message", message);
          if (!command.handoverInstruction) {
            appendTeamChatMessage(this.repository, {
              id: `user-${message.id}`,
              at: message.at,
              kind: "user",
              senderId: "user",
              senderNameSnapshot: "You",
              text: message.text,
              ...(command.workId ? { workId: command.workId } : {}),
            });
          }
          const question = this.ports.chatState?.()?.question;
          if (question && !question.onBehalfOf && this.ports.chatControl && (question.allowCustom || !question.options.length || question.options.includes(message.text))) {
            this.ports.chatControl({ type: "chatControl", action: "answer", requestId: question.requestId, selected: message.text, custom: !question.options.includes(message.text) });
            break;
          }
          this.enqueue({ kind: "chat", priority: 10000, messageId: message.id, input: command.workspaceId, planOnly: command.planOnly === true, ...(command.continuation ? { continuation: command.continuation } : {}), ...(command.handoverInstruction ? { handoverInstruction: command.handoverInstruction } : {}) });
          break;
        }
        case "work": {
          this.applyWorkCommand(command);
          break;
        }
        case "schedule": {
          const changedScheduleId = command.action === "save" ? command.schedule?.id : command.id;
          const existingSchedule = changedScheduleId ? this.repository.get<CocoSchedule>("schedule", changedScheduleId) : undefined;
          const mayRevokeSchedule =
            command.action === "delete"
            || (command.action === "toggle" && existingSchedule?.enabled === true)
            || (command.action === "save" && Boolean(existingSchedule));
          if (mayRevokeSchedule && changedScheduleId && this.hasRunningTasksForSchedule(changedScheduleId)) {
            if (command.stopRunning !== true) {
              throw new Error("Stop running tasks for this scheduled task before modifying, pausing, or deleting it.");
            }
            const scheduleWorkText = command.action === "delete"
              ? "The source scheduled task was deleted; this task was stopped."
              : "The source scheduled task changed; review this task before continuing.";
            this.stopActiveWorkInTx({ scheduleId: changedScheduleId, reason: scheduleWorkText });
          }
          const finalizeDisabledScheduleRuns = (scheduleId: string, reason: string): void => {
            for (const pending of this.jobs()) {
              if (pending.kind === "inspect" && pending.scheduleId === scheduleId && pending.status === "queued") {
                this.repository.put("job", { ...pending, status: "done" });
              }
            }
            if (this.active?.kind === "inspect" && this.active.scheduleId === scheduleId) this.abort?.abort();
            for (const run of this.repository.list<CocoScheduleRun>("scheduleRun")) {
              if (run.scheduleId === scheduleId && (run.status === "running" || run.status === "retrying")) {
                this.repository.put<CocoScheduleRun>("scheduleRun", { ...run, status: "failed", error: reason, retryAt: undefined, endedAt: this.now() });
              }
            }
          };
          if (command.action === "save") {
            const schedule = validateSchedule(command.schedule);
            const previous = this.repository.get<CocoSchedule>("schedule", schedule.id);
            if (previous?.legacyId) { schedule.legacyId = previous.legacyId; schedule.legacyConfig = previous.legacyConfig; }
            schedule.origin = previous?.origin ?? "user";
            if (previous?.goalId) schedule.goalId = previous.goalId;
            const context = this.ports.context(this.settings());
            if (schedule.scope.workspaceIds.some(id => !context.workspaces.some(w => w.id === id))) throw new Error("Scheduled task includes an excluded or missing project");
            schedule.confirmed = true;
            schedule.nextRunAt = this.nextScheduleTime(schedule);
            this.repository.put("schedule", schedule);
            if (!schedule.enabled) finalizeDisabledScheduleRuns(schedule.id, "Scheduled task was paused");
          } else {
            const schedule = this.repository.get<CocoSchedule>("schedule", command.id);
            if (!schedule) throw new Error("Unknown scheduled task");
            if (command.action === "delete") {
              this.repository.remove("schedule", schedule.id);
              finalizeDisabledScheduleRuns(schedule.id, "Scheduled task was deleted");
            } else if (command.action === "run") {
              if (!schedule.confirmed || !schedule.enabled) throw new Error("Enable this scheduled task first");
              this.enqueue({ kind: "inspect", priority: 40, scheduleId: schedule.id });
            } else if (command.action === "confirm" || command.action === "toggle") {
              const nextEnabled = command.action === "confirm" || !schedule.enabled;
              this.repository.put("schedule", { ...schedule, confirmed: true, enabled: nextEnabled, nextRunAt: this.nextScheduleTime(schedule) });
              if (!nextEnabled) finalizeDisabledScheduleRuns(schedule.id, "Scheduled task was paused");
            } else throw new Error("Unknown scheduled task action");
          }
          break;
        }
        case "budget": {
          if (command.action !== "reset") throw new Error("Unknown budget action");
          this.budget.clearCurrentWindow();
          break;
        }
        case "autonomousPrompt": {
          if (command.action !== "reset" || !this.ports.resetAutonomousPrompt) throw new Error("Unknown autonomous instructions action");
          this.ports.resetAutonomousPrompt();
          break;
        }
        case "teammate": {
          const works = this.works();
          const handovers = this.handovers();
          if (command.action === "save") {
            const targetId = typeof command.teammate?.id === "string" && command.teammate.id.trim() ? command.teammate.id.trim() : undefined;
            if (targetId && this.isTeammateBusy(targetId, works, handovers)) {
              throw new Error("This teammate is currently executing a task and cannot be modified until it finishes.");
            }
            const validated = validateTeammateSave(command.teammate, this.teammates(), this.now(), this.cocoName());
            if (typeof command.teammate.memory === "string") {
              normalizeTeammateMemoryForSave(command.teammate.memory);
            }
            if (typeof command.teammate.agentPrompt === "string") {
              normalizeTeammateAgentPromptForSave(command.teammate.agentPrompt);
            }
            let avatar = validated.previous?.avatar;
            let presetAvatarId = validated.presetAvatarId;
            if (typeof command.teammate.avatarDataUrl === "string") {
              if (!this.ports.teammateStore) throw new Error("Avatar storage is unavailable");
              avatar = this.ports.teammateStore.saveAvatar(validated.id, command.teammate.avatarDataUrl, this.now());
              presetAvatarId = undefined;
            } else if (typeof command.teammate.presetAvatarId === "string") {
              if (avatar) this.ports.teammateStore?.deleteAvatar(validated.id);
              avatar = undefined;
            } else if (command.teammate.avatarDataUrl === null) {
              this.ports.teammateStore?.deleteAvatar(validated.id);
              avatar = undefined;
            }
            if (typeof command.teammate.memory === "string") {
              this.ports.teammateStore?.writeMemory(validated.id, command.teammate.memory);
            }
            if (typeof command.teammate.agentPrompt === "string") {
              this.ports.teammateStore?.writeAgentPrompt?.(validated.id, command.teammate.agentPrompt);
            } else if (!validated.previous) {
              this.ports.teammateStore?.ensureAgentPrompt?.(validated.id);
            }
            this.ports.teammateStore?.ensureWorkspace?.(validated.id, validated.name);
            const { previous: _previous, ...record } = validated;
            this.repository.put<CocoTeammate>("teammate", {
              ...record,
              ...(avatar ? { avatar: { hash: avatar.hash, fileName: avatar.fileName, mimeType: avatar.mimeType, width: avatar.width, height: avatar.height, updatedAt: avatar.updatedAt } } : {}),
              presetAvatarId,
            });
            if (!record.enabled) {
              const disabledWorkspaceId = teammateWorkspaceId(record.id);
              for (const work of works) {
                if ((work.status === "draft" || work.status === "queued" || work.status === "waiting") && (work.assignee?.memberId === record.id || work.workspaceId === disabledWorkspaceId)) {
                  const ownedByDisabledWorkspace = work.workspaceId === disabledWorkspaceId;
                  const workspaceId = isTeammateWorkspaceId(work.workspaceId) ? COCO_HOME_WORKSPACE_ID : work.workspaceId;
                  this.repository.put("work", {
                    ...work,
                    assignee: undefined,
                    workspaceId,
                    ...(ownedByDisabledWorkspace ? { sessionId: undefined, observeSessionId: undefined, waitingForSession: false } : {}),
                  });
                }
              }
            }
          } else if (command.action === "delete") {
            const existing = this.repository.get<CocoTeammate>("teammate", command.id);
            if (!existing) throw new Error("Unknown teammate");
            if (this.isTeammateBusy(existing.id, works, handovers)) {
              throw new Error("This teammate is currently executing a task and cannot be deleted until it finishes.");
            }
            const deletedWorkspaceId = teammateWorkspaceId(existing.id);
            for (const work of works) {
              if ((work.status === "draft" || work.status === "queued" || work.status === "waiting") && (work.assignee?.memberId === existing.id || work.workspaceId === deletedWorkspaceId)) {
                const ownedByDeletedWorkspace = work.workspaceId === deletedWorkspaceId;
                const workspaceId = isTeammateWorkspaceId(work.workspaceId) ? COCO_HOME_WORKSPACE_ID : work.workspaceId;
                this.repository.put("work", {
                  ...work,
                  assignee: undefined,
                  workspaceId,
                  ...(ownedByDeletedWorkspace ? { sessionId: undefined, observeSessionId: undefined, waitingForSession: false } : {}),
                });
              }
            }
            this.repository.remove("teammate", existing.id);
            this.ports.teammateStore?.deleteAll(existing.id);
          } else {
            throw new Error("Unknown teammate action");
          }
          break;
        }
        case "teamChat": {
          if (!this.settings().enabled) throw new Error("Enable CoCo before sending a message.");
          if (typeof command.text !== "string" || !command.text.trim() || command.text.length > 20000) throw new Error("Enter a goal of at most 20,000 characters");
          if (command.workId && !this.repository.get("work", command.workId)) throw new Error("Unknown work reference");
          const trimmed = command.text.trim();
          const { userMsg, mentionedTeammates, mentionedPeers, routeToCoco } = this.recordTeamChatMessage(trimmed, command.mentionIds, command.workId);
          if (routeToCoco) {
            if (this.conversation?.job.kind === "greet") this.conversation.abort.abort();
            for (const job of this.jobs()) if (job.kind === "greet" && job.status === "queued") this.repository.put("job", { ...job, status: "done" });
            const message: CocoMessage = { id: randomUUID(), role: "user", text: trimmed, at: this.now(), ...(command.workId ? { workId: command.workId } : {}) };
            this.repository.put("message", message);
            const question = this.ports.chatState?.()?.question;
            if (question && !question.onBehalfOf && this.ports.chatControl && (question.allowCustom || !question.options.length || question.options.includes(message.text))) {
              this.ports.chatControl({ type: "chatControl", action: "answer", requestId: question.requestId, selected: message.text, custom: !question.options.includes(message.text) });
              if (userMsg) {
                this.repository.put<CocoTeamChatMessage>("teamChatMessage", {
                  ...userMsg,
                  askQuote: { question: question.question },
                });
              }
            } else {
              this.enqueue({ kind: "chat", priority: 10000, messageId: message.id });
            }
          }
          for (const teammate of mentionedTeammates) {
            pendingMentions.push({ teammate, userMsg, workId: command.workId });
          }
          for (const peer of mentionedPeers) {
            pendingPeerMentions.push({ shortId: peer.shortId, name: peer.name, userMsg });
          }
          break;
        }
        case "peerInbound": {
          if (!this.settings().enabled) throw new Error("Enable CoCo before peer messages are processed.");
          const text = typeof command.text === "string" ? command.text.trim() : "";
          if (!text) throw new Error("Peer message is empty");
          const shortId = typeof command.shortId === "string" ? command.shortId.trim() : "";
          if (!shortId) throw new Error("Peer message is missing a sender");
          const fromName = typeof command.fromName === "string" && command.fromName.trim() ? command.fromName.trim() : shortId;
          const fromDeviceId = typeof command.fromDeviceId === "string" && command.fromDeviceId.trim() ? command.fromDeviceId.trim() : undefined;
          const senderRole: PeerSenderRole = command.senderRole === "user" ? "user" : "coco";
          const senderName = typeof command.senderName === "string" && command.senderName.trim() ? command.senderName.trim() : senderRole === "user" ? "User" : "CoCo";
          const targetRole: PeerTargetRole = command.targetRole === "user" ? "user" : "coco";
          const hop = typeof command.hop === "number" && Number.isFinite(command.hop) ? Math.max(0, Math.floor(command.hop)) : 0;
          const inReplyTo = typeof command.inReplyTo === "string" && command.inReplyTo.trim() ? command.inReplyTo.trim() : undefined;
          const kind = command.kind === "task" ? "task" : "chat";
          const inboundId = typeof command.messageId === "string" && command.messageId.trim() ? command.messageId.trim() : randomUUID();
          const at = this.now();
          const self = this.ports.network?.self();
          const mentions: NonNullable<CocoTeamChatMessage["mentions"]> = [];
          if (self?.shortId) {
            mentions.push({ memberId: COCO_CAPTAIN_ID, name: formatPeerMentionName(self.name || "CoCo", self.shortId) });
            if (self.name && self.name.trim()) mentions.push({ memberId: COCO_CAPTAIN_ID, name: self.name.trim() });
            mentions.push({ memberId: COCO_CAPTAIN_ID, name: self.shortId });
          }
          mentions.push({ memberId: COCO_CAPTAIN_ID, name: this.cocoName() });
          appendTeamChatMessage(this.repository, {
            id: `peer-${inboundId}`,
            at,
            kind: "peer",
            senderId: peerMemberId(shortId),
            senderNameSnapshot: formatPeerSenderLabel(fromName, senderRole),
            mentions,
            peer: {
              direction: "in",
              deviceName: fromName,
              shortId,
              ...(fromDeviceId ? { deviceId: fromDeviceId } : {}),
              senderRole,
              kind,
              ...(inReplyTo ? { inReplyTo } : {}),
            },
            text,
          });
          if (targetRole === "user" || hop > MAX_PEER_COCO_HOPS) {
            passivePeerDone.push({ convId: command.convId, messageId: inboundId });
            break;
          }
          if (this.conversation?.job.kind === "greet") this.conversation.abort.abort();
          for (const job of this.jobs()) if (job.kind === "greet" && job.status === "queued") this.repository.put("job", { ...job, status: "done" });
          this.enqueue({
            kind: "chat",
            priority: 10000,
            messageId: `peer-${inboundId}`,
            peerInbound: {
              convId: command.convId,
              replyConvId: command.replyConvId ?? command.convId,
              shortId,
              fromName,
              ...(fromDeviceId ? { fromDeviceId } : {}),
              senderRole,
              senderName,
              targetRole,
              kind,
              hop,
              messageId: inboundId,
              ...(inReplyTo ? { inReplyTo } : {}),
              text,
            },
          });
          break;
        }
        case "report": this.enqueue({ kind: "report", priority: 30 }); break;
        default: throw new Error("Unknown CoCo command");
      }
    });
    for (const done of passivePeerDone) {
      this.ports.peerInboundDone?.(done);
    }
    for (const item of pendingMentions) {
      this.startMentionReply(item.teammate, item.userMsg, item.workId);
    }
    for (const item of pendingPeerMentions) {
      this.sendUserPeerMention(item.shortId, item.name, item.userMsg);
    }
    this.emit();
    if (command.type !== "stopAll") this.wake();
    return this.snapshot();
  }
  private onlineNetworkPeers(): Array<{ shortId: string; name: string }> {
    if (!this.ports.network?.enabled()) return [];
    return this.ports.network.peers().filter(peer => peer.online && !peer.restricted).map(peer => ({ shortId: peer.shortId, name: peer.name }));
  }
  private recordTeamChatMessage(text: string, mentionIds: string[], workId?: string, id?: string) {
    const enabledById = new Map(this.teammates().filter(member => member.enabled).map(member => [member.id, member]));
    const peersByShortId = new Map(this.onlineNetworkPeers().map(peer => [peer.shortId.toUpperCase(), peer]));
    const mentions: NonNullable<CocoTeamChatMessage["mentions"]> = [];
    const mentionedTeammates: CocoTeammate[] = [];
    const mentionedPeers: Array<{ shortId: string; name: string }> = [];
    const seenPeers = new Set<string>();
    let explicitCoco = false;
    for (const memberId of new Set(Array.isArray(mentionIds) ? mentionIds : [])) {
      if (memberId === COCO_CAPTAIN_ID) {
        explicitCoco = true;
        mentions.push({ memberId, name: this.cocoName() });
        continue;
      }
      const peerShortId = parsePeerMemberId(memberId);
      if (peerShortId) {
        const key = peerShortId.toUpperCase();
        if (seenPeers.has(key)) continue;
        const peer = peersByShortId.get(key);
        if (peer) {
          seenPeers.add(key);
          mentionedPeers.push(peer);
          mentions.push({ memberId: peerMemberId(peer.shortId), name: formatPeerMentionName(peer.name, peer.shortId) });
        }
        continue;
      }
      const member = enabledById.get(memberId);
      if (member) {
        mentionedTeammates.push(member);
        mentions.push({ memberId, name: member.name });
      }
    }
    const selfShortId = this.ports.network?.self().shortId;
    for (const hit of extractPeerMentions(text, [...peersByShortId.values()], selfShortId)) {
      const key = hit.shortId.toUpperCase();
      if (seenPeers.has(key)) continue;
      seenPeers.add(key);
      mentionedPeers.push({ shortId: hit.shortId, name: hit.name });
      mentions.push({ memberId: peerMemberId(hit.shortId), name: hit.mentionName });
    }
    const userMsg = appendTeamChatMessage(this.repository, {
      id, at: this.now(), kind: "user", senderId: "user", senderNameSnapshot: "You", text, mentions, workId,
    })!;
    return { userMsg, mentionedTeammates, mentionedPeers, routeToCoco: (mentionedTeammates.length === 0 && mentionedPeers.length === 0) || explicitCoco };
  }

  private recordInsertedTeamChatPrompts(prompts: readonly QueuedPrompt[]): void {
    const mentions: Array<{ teammate: CocoTeammate; message: CocoTeamChatMessage }> = [];
    const peerMentions: Array<{ shortId: string; name: string; message: CocoTeamChatMessage }> = [];
    let inserted = false;
    this.repository.transaction(() => {
      for (const prompt of prompts) {
        if (!prompt.cocoTeamChatMentionIds || !prompt.userText.trim()) continue;
        const id = `inserted-${prompt.id}`;
        if (this.repository.get<CocoTeamChatMessage>("teamChatMessage", id)) continue;
        const { userMsg, mentionedTeammates, mentionedPeers } = this.recordTeamChatMessage(
          prompt.userText, prompt.cocoTeamChatMentionIds, prompt.cocoWorkId, id,
        );
        this.repository.put<CocoMessage>("message", { id, at: userMsg.at, role: "user", text: userMsg.text, ...(userMsg.workId ? { workId: userMsg.workId } : {}) });
        for (const teammate of mentionedTeammates) mentions.push({ teammate, message: userMsg });
        for (const peer of mentionedPeers) peerMentions.push({ shortId: peer.shortId, name: peer.name, message: userMsg });
        inserted = true;
      }
    });
    for (const { teammate, message } of mentions) this.startMentionReply(teammate, message, message.workId);
    for (const { shortId, name, message } of peerMentions) this.sendUserPeerMention(shortId, name, message);
    if (inserted) this.emit();
  }

  private trackPeerSend(task: Promise<void>): void {
    this.peerSends.add(task);
    void task.finally(() => {
      this.peerSends.delete(task);
    });
  }

  private sendUserPeerMention(shortId: string, peerName: string, userMsg: CocoTeamChatMessage): void {
    const network = this.ports.network;
    if (!network || !network.enabled()) {
      appendTeamChatMessage(this.repository, {
        at: this.now(),
        kind: "error",
        senderId: peerMemberId(shortId),
        senderNameSnapshot: formatPeerSenderLabel(peerName, "coco"),
        peer: { direction: "in", deviceName: peerName, shortId, senderRole: "coco" },
        text: "Networking is not enabled.",
        sourceMessageId: userMsg.id,
      });
      this.emit();
      return;
    }
    const task = (async () => {
      try {
        const outcome = await network.send(shortId, "chat", userMsg.text, {
          senderRole: "user",
          senderName: "User",
          targetRole: "coco",
          hop: 0,
        });
        if (!outcome.ok && this.ownsExecution()) {
          appendTeamChatMessage(this.repository, {
            at: this.now(),
            kind: "error",
            senderId: peerMemberId(shortId),
            senderNameSnapshot: formatPeerSenderLabel(peerName, "coco"),
            peer: { direction: "in", deviceName: peerName, shortId, senderRole: "coco" },
            text: `Could not reach ${peerName} (${shortId}): ${outcome.error}`,
            sourceMessageId: userMsg.id,
          });
          this.emit();
        }
      } catch (error) {
        if (!this.ownsExecution()) return;
        const detail = error instanceof Error ? error.message : String(error);
        appendTeamChatMessage(this.repository, {
          at: this.now(),
          kind: "error",
          senderId: peerMemberId(shortId),
          senderNameSnapshot: formatPeerSenderLabel(peerName, "coco"),
          peer: { direction: "in", deviceName: peerName, shortId, senderRole: "coco" },
          text: `Could not reach ${peerName} (${shortId}): ${detail}`,
          sourceMessageId: userMsg.id,
        });
        this.emit();
      }
    })();
    this.trackPeerSend(task);
  }

  private sendCocoPeerMention(input: {
    shortId: string;
    peerName: string;
    text: string;
    targetRole: PeerTargetRole;
    hop: number;
    inReplyTo?: string | undefined;
    sourceMessageId?: string | undefined;
  }): void {
    const network = this.ports.network;
    if (!network || !network.enabled()) return;
    const task = (async () => {
      try {
        const outcome = await network.send(input.shortId, "chat", input.text, {
          senderRole: "coco",
          senderName: "CoCo",
          targetRole: input.targetRole,
          hop: input.hop,
          ...(input.inReplyTo ? { inReplyTo: input.inReplyTo } : {}),
        });
        if (!outcome.ok && this.ownsExecution()) {
          appendTeamChatMessage(this.repository, {
            at: this.now(),
            kind: "error",
            senderId: peerMemberId(input.shortId),
            senderNameSnapshot: formatPeerSenderLabel(input.peerName, "coco"),
            peer: { direction: "in", deviceName: input.peerName, shortId: input.shortId, senderRole: "coco" },
            text: `Could not reach ${input.peerName} (${input.shortId}): ${outcome.error}`,
            ...(input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}),
          });
          this.emit();
        }
      } catch (error) {
        if (!this.ownsExecution()) return;
        const detail = error instanceof Error ? error.message : String(error);
        appendTeamChatMessage(this.repository, {
          at: this.now(),
          kind: "error",
          senderId: peerMemberId(input.shortId),
          senderNameSnapshot: formatPeerSenderLabel(input.peerName, "coco"),
          peer: { direction: "in", deviceName: input.peerName, shortId: input.shortId, senderRole: "coco" },
          text: `Could not reach ${input.peerName} (${input.shortId}): ${detail}`,
          ...(input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}),
        });
        this.emit();
      }
    })();
    this.trackPeerSend(task);
  }

  watchSession(input: { sessionId: string; workspaceId: string; title: string; providerId?: string | undefined; runMode?: CocoWork["runMode"]; reasoningEffort?: CocoWork["reasoningEffort"] }): boolean {
    if (!this.ownsExecution() || this.blocked || !this.settings().enabled) return false;
    if (!isWorkWorkspaceInScope(input.workspaceId, this.allowedWorkWorkspaceIds(this.ports.context(this.settings()), true))) return false;
    if (this.works().some(w => !isTerminalWork(w.status) && (w.sessionId === input.sessionId || w.observeSessionId === input.sessionId))) return false;
    const id = randomUUID(), now = this.now();
    const prevHandover = this.repository.get<CocoSessionHandover>("sessionHandover", input.sessionId);
    const generation = (prevHandover?.generation ?? 0) + 1;
    const teammates = this.teammates();
    const enabled = teammates.filter(member => member.enabled);
    const busy = new Set(busyTeammateIds(this.works(), this.handovers()));
    const preselected = enabled.length
      ? selectTeammateFallback({ title: input.title, objective: HANDOVER_OBJECTIVE, steps: [] }, teammates, busy, now, this.cocoName())
      : undefined;
    this.repository.put<CocoSessionHandover>("sessionHandover", {
      id: input.sessionId,
      generation,
      status: "pending_turn",
      ...(preselected ? { assignee: preselected } : {}),
      updatedAt: now,
    });
    this.repository.put<CocoWork>("work", {
      id, goalId: id, goalIds: [id], handover: true, handoverGeneration: generation, observeSessionId: input.sessionId, title: input.title, objective: HANDOVER_OBJECTIVE, workspaceId: input.workspaceId,
      ...(preselected ? { assignee: preselected } : {}),
      status: "queued", priority: 60, prioritySource: "coco", dependsOn: [], steps: [], acceptance: [], deliverables: [], scheduleIds: [], revision: 1, repairs: 0,
      fullPermissions: true, providerId: input.providerId ?? "", runMode: input.runMode ?? "agent", reasoningEffort: input.reasoningEffort,
      createdAt: now, updatedAt: now, summary: "Watching the handed-over session", timeline: [{ at: now, text: "Handed over; the next finished turn is reviewed and continued" }],
    });
    this.enqueue({ kind: "execute", workId: id, priority: 60 });
    this.emit(); this.wake();
    return true;
  }
  noteSessionTurnCompleted(sessionId: string, turn?: { startedAt?: number | undefined; endedAt?: number | undefined; summary?: string | undefined }): boolean {
    if (!this.ownsExecution() || this.blocked || !this.settings().enabled) return false;
    const work = this.works().find(
      w => !isTerminalWork(w.status) && (w.sessionId === sessionId || w.observeSessionId === sessionId),
    );
    if (!work) return false;
    if (this.executionForWork(work.id)) return false;
    if (work.status === "executing" || work.status === "verifying" || work.status === "draft") return false;
    if (work.waitingForSession && !work.sessionId) return false;
    if (work.status === "queued" && !work.recovery && !work.waitingForSession) return false;
    if (work.status === "to_decide") {
      if (this.workAnswers.has(work.id)) return false;
      const hasPendingApproval = this.repository
        .list<CocoToolApproval>("toolApproval")
        .some(a => a.workId === work.id && a.revision === work.revision && a.status === "pending");
      if (hasPendingApproval) return false;
    }
    const abortInFlight = this.active?.workId === work.id;
    this.repository.transaction(() => {
      this.transitionSessionCompletionToVerify(work, sessionId, turn);
    });
    if (abortInFlight) this.abort?.abort();
    this.emit();
    this.wake();
    return true;
  }
  private transitionSessionCompletionToVerify(work: CocoWork, sessionId: string, turn?: { startedAt?: number | undefined; endedAt?: number | undefined; summary?: string | undefined }): void {
    const now = this.now();
    const endedAt = turn?.endedAt ?? now;
    const startedAt = turn?.startedAt !== undefined ? Math.min(turn.startedAt, endedAt) : Math.min(work.updatedAt, endedAt);
    this.clearQueuedWorkJobs(work.id);
    const updated = this.update(
      {
        ...work,
        sessionId: work.sessionId ?? sessionId,
        waitingForSession: false,
        recovery: undefined,
        recoverAt: undefined,
        recoveryAttempts: 0,
        budgetHold: false,
        pendingAnswer: undefined,
        advancePrompt: undefined,
        advanceOnAnswer: false,
      },
      "verifying",
      "Linked session finished a turn; checking acceptance evidence",
    );
    this.repository.put<CocoAttempt>("attempt", {
      id: randomUUID(),
      workId: updated.id,
      revision: updated.revision,
      resultRevision: updated.revision,
      startedAt,
      endedAt,
      sessionId,
      status: "finished",
      summary: turn?.summary?.trim() || "Completed manually in the linked session",
      ...(updated.assignee ? { memberId: updated.assignee.memberId, memberName: updated.assignee.memberName, dutyVersion: updated.assignee.dutyVersion } : {}),
      ...(updated.handoverGeneration !== undefined ? { handoverGeneration: updated.handoverGeneration } : {}),
    });
    this.enqueue({ kind: "verify", workId: updated.id, priority: updated.priority });
  }
  private publishTeammateResult(work: CocoWork, attempt: CocoAttempt, summary?: string): void {
    if (!work.assignee || work.assignee.memberId === COCO_CAPTAIN_ID) return;
    const eventId = `result-${work.id}-${attempt.id}`;
    if (this.repository.get("teamEvent", eventId)) return;
    const artifactRefs = this.repository
      .forWork<CocoWorkResult>("workResult", work.id)
      .filter(item => item.revision === work.revision)
      .map(item => item.id);
    const text = sanitizeTeamChatText(summary ?? attempt.summary ?? "") || `Finished execution for “${work.title}”.`;
    this.repository.transaction(() => {
      const { event } = recordTeamEvent(this.repository, {
        id: eventId,
        kind: "result",
        workId: work.id,
        workRevision: work.revision,
        attemptId: attempt.id,
        at: this.now(),
        from: work.assignee!.memberId,
        to: COCO_CAPTAIN_ID,
        payload: { summary: summary ?? attempt.summary ?? text, artifactRefs },
      });
      appendTeamChatMessage(this.repository, {
        id: `result-msg-${attempt.id}`,
        at: this.now(),
        kind: "result",
        senderId: work.assignee!.memberId,
        senderNameSnapshot: work.assignee!.memberName,
        text,
        workId: work.id,
        ...(artifactRefs.length ? { artifactRefs } : {}),
        eventId: event.id,
      });
    });
  }
  releaseSession(sessionId: string): void {
    if (!this.ownsExecution()) return;
    const watched = this.works().filter(w => w.handover && w.observeSessionId === sessionId && !isTerminalWork(w.status));
    const existingHandover = this.repository.get<CocoSessionHandover>("sessionHandover", sessionId);
    if (!watched.length && (!existingHandover || existingHandover.status === "released")) return;
    this.repository.transaction(() => {
      if (existingHandover) {
        this.repository.put<CocoSessionHandover>("sessionHandover", {
          ...existingHandover,
          generation: existingHandover.generation + 1,
          status: "released",
          updatedAt: this.now(),
          releasedAt: this.now(),
        });
      }
      for (const work of watched) this.applyWorkCommand({ type: "work", id: work.id, action: "cancel" });
    });
    this.emit(); this.wake();
  }
  private applyWorkCommand(command: Extract<CocoCommand, { type: "work" }>): void {
    const work = this.repository.get<CocoWork>("work", command.id);
    if (!work) throw new Error("Unknown work item");
    if (!["start", "pause", "resume", "cancel", "priority"].includes(command.action)) throw new Error("Unknown work action");
    if (command.action === "priority") {
      if (!Number.isInteger(command.priority) || command.priority! < 0 || command.priority! > 100) throw new Error("Invalid priority");
      work.priority = command.priority!;
      work.prioritySource = "user";
      this.repository.put("work", work);
      for (const job of this.jobs()) if (job.workId === work.id && job.status === "queued") this.repository.put("job", { ...job, priority: work.priority });
      return;
    }
    let answerAdvances = false;
    if (["start", "resume"].includes(command.action)) {
      const deliver = this.workAnswers.get(work.id);
      if (deliver) {
        const answer = typeof command.answer === "string" ? command.answer.trim() : "";
        if (!answer) throw new Error("Choose a decision before continuing");
        if (this.decisionBlocked(work) || !this.claimParked(work)) {
          this.queueDecision(work, answer);
          return;
        }
        deliver(answer);
        return;
      }
      if (work.advanceOnAnswer) {
        const answer = typeof command.answer === "string" ? command.answer.trim() : "";
        if (!answer) throw new Error("Choose a decision before continuing");
        work.advancePrompt = answer.slice(0, 2000);
        work.advanceOnAnswer = false;
        answerAdvances = true;
      }
    }
    if ((this.active?.workId === work.id || this.executionForWork(work.id)) && ["start", "resume"].includes(command.action)) throw new Error("Wait for the current turn to stop before resuming");
    if (isTerminalWork(work.status)) throw new Error("Finished work cannot be restarted");
    if (["start", "resume"].includes(command.action) && this.repository.list<CocoToolApproval>("toolApproval").some(a => a.workId === work.id && a.revision === work.revision && a.status === "pending")) throw new Error("Approve or decline the exact tool invocation before resuming");
    if (command.action === "pause" || command.action === "cancel") {
      this.haltWork(work, command.action === "cancel" ? "cancelled" : "waiting", command.action === "cancel" ? "Cancelled by you" : "Paused by you");
    } else {
      work.pendingAnswer = undefined;
      work.budgetHold = false;
      work.advanceOnAnswer = false;
      const brokenDeps = work.dependsOn.filter(id => {
        const dependency = this.repository.get<CocoWork>("work", id);
        return !dependency || dependency.status === "cancelled";
      });
      if (brokenDeps.length) {
        work.dependsOn = work.dependsOn.filter(id => !brokenDeps.includes(id));
      }
      for (const job of this.jobs()) if (job.workId === work.id && job.status === "queued") this.repository.put("job", { ...job, status: "done" });
      if (!answerAdvances && typeof command.answer === "string" && command.answer.trim()) {
        work.objective += `\nUser decision: ${command.answer.slice(0, 12000)}`;
        work.revision += 1;
      }
      work.resumeSession = true;
      work.recovery = undefined; work.recoverAt = undefined; work.recoveryAttempts = 0;
      work.waitingForSession = false;
      this.update(work, "queued", "Ready to continue");
      this.enqueue({ kind: "execute", priority: work.priority, workId: work.id });
    }
  }
  private haltWork(work: CocoWork, status: "cancelled" | "waiting", text: string): void {
    this.clearQueuedWorkJobs(work.id);
    this.expirePendingApprovals(work.id, status === "cancelled");
    const deliver = this.workAnswers.get(work.id);
    if (deliver) {
      this.workAnswers.delete(work.id);
      deliver(null);
    }
    this.update({ ...work, pendingAnswer: undefined, advanceOnAnswer: false }, status, text);
    if (status === "cancelled" && work.handover && work.observeSessionId && work.handoverGeneration !== undefined) {
      const handover = this.repository.get<CocoSessionHandover>("sessionHandover", work.observeSessionId);
      if (handover && handover.generation === work.handoverGeneration && handover.status !== "released") {
        this.repository.put<CocoSessionHandover>("sessionHandover", {
          ...handover,
          status: "released",
          updatedAt: this.now(),
          releasedAt: this.now(),
        });
      }
    }
    if (status === "cancelled" && work.peerOrigin && work.peerOrigin.hop < MAX_PEER_COCO_HOPS) {
      const origin = work.peerOrigin;
      this.sendCocoPeerMention({
        shortId: origin.shortId,
        peerName: origin.fromName,
        text: `Task “${work.title}” was cancelled: ${text}`,
        targetRole: origin.senderRole === "user" ? "user" : "coco",
        hop: origin.hop + 1,
        inReplyTo: origin.messageId,
      });
    }
    if (this.active?.workId === work.id) this.abort?.abort();
    const lane = this.executionForWork(work.id);
    if (lane) lane.abort.abort();
    const followup = this.followups.get(work.id);
    if (followup) followup.abort.abort();
    if (this.deciding?.job.workId === work.id) this.deciding.abort.abort();
  }
  async tick(): Promise<void> {
    if (this.stopped || this.blocked || this.suspendingCount > 0) return;
    const renewed = this.now() - this.lastLeaseRenewal >= 5000
      ? this.repository.renewLease(this.owner, this.now())
      : this.ownsExecution();
    if (!renewed) { this.loseLease(); return; }
    if (this.now() - this.lastLeaseRenewal >= 5000) this.lastLeaseRenewal = this.now();
    const enabled = this.settings().enabled;
    const now = this.now();
    if (enabled) this.repository.transaction(() => {
      this.promoteSavedAnswers();
      if(this.ports.cleanup && this.settings().historyRetentionDays && now-this.repository.meta("lastHistoryCleanup",0)>=86400000){this.enqueue({kind:"cleanup",priority:1});this.repository.setMeta("lastHistoryCleanup",now);}
      if (now - this.repository.meta("lastWakePrune", 0) >= 86400000) { pruneWakeEntries(this.repository, now); this.repository.setMeta("lastWakePrune", now); }
      if (this.wakeAt && now >= this.wakeAt) {
        this.wakeAt = 0;
        if (this.wakeEntries(this.settings()).some(isImmediateWakeEntry)) this.enqueue({ kind: "autonomous", priority: 0, input: "event" });
      }
      for (const schedule of this.schedules()) {
        if (!schedule.enabled || !schedule.confirmed || schedule.nextRunAt > now) continue;
        const scope = this.ports.context(this.settings(), schedule);
        if (!scope.workspaces.length && !schedule.scope.all) {
          this.repository.put("schedule", { ...schedule, nextRunAt: this.nextScheduleTime(schedule) });
          continue;
        }
        if (scope.workspaces.length && scope.workspaces.every(workspace => this.workspaceOccupied(workspace.id, scope.sessions, this.supersededByRun(schedule)))) continue;
        this.enqueue({ kind: "inspect", priority: 20, scheduleId: schedule.id });
        this.repository.put("schedule", { ...schedule, nextRunAt: this.nextScheduleTime(schedule) });
      }
      if (this.ports.project?.pending(now)) this.enqueue({ kind: "project", priority: 25 });
      const time = new Intl.DateTimeFormat("en-GB", { timeZone: this.settings().timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);
      const baseline = this.lastReportCheck || now;
      const baselineTime = new Intl.DateTimeFormat("en-GB", { timeZone: this.settings().timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(baseline);
      const sameDay = cocoDayKey(now, this.settings().timezone) === cocoDayKey(baseline, this.settings().timezone);
      if (this.works().length && time >= this.settings().reportTime && (!sameDay || baselineTime < this.settings().reportTime)) this.enqueue({ kind: "report", priority: 10 });
      this.lastReportCheck = now;
      for (const pending of this.jobs()) {
        if (pending.kind === "decision" && !this.decisions.has(pending.id)) {
          this.repository.put("job", { ...pending, status: "done" });
        } else if (pending.status === "running" && !this.isJobLive(pending.id)) {
          this.repository.put("job", { ...pending, status: "done" });
        } else if (pending.status === "queued" && pending.workId && ["execute", "recover", "verify"].includes(pending.kind)) {
          const target = this.repository.get<CocoWork>("work", pending.workId);
          const expected = pending.kind === "recover" ? "recovering" : pending.kind === "verify" ? "verifying" : "queued";
          if (!target || target.status !== expected) this.repository.put("job", { ...pending, status: "done" });
        }
      }
      for (const work of this.works()) if (work.status === "queued" && work.dependsOn.some(id => { const dependency = this.repository.get<CocoWork>("work", id); return !dependency || dependency.status === "cancelled"; })) this.update(work, "to_decide", "A required dependency was cancelled or removed. Decide how this work should continue.");
      const sessions = this.ports.context(this.settings()).sessions;
      for (const work of this.works()) if (work.waitingForSession && work.status === "waiting") {
        const observed = sessions.find(s => s.id === work.observeSessionId);
        if (!observed || ["paused", "cancelled"].includes(observed.status)) {
          this.update({ ...work, waitingForSession: false }, "to_decide", "The observed session was paused, cancelled or removed from CoCo scope");
        } else if (observed.status !== "running") {
          if (work.sessionId && observed.id === work.sessionId) {
            this.transitionSessionCompletionToVerify(work, observed.id, { startedAt: work.updatedAt, endedAt: now });
          } else {
            this.update({ ...work, waitingForSession: false }, "queued", "Observed turn finished; checking its outcome");
          }
        }
      }
      for (const work of this.works()) {
        if (work.status === "executing" && !this.executionForWork(work.id)) {
          if (work.sessionId && this.ports.recover) this.queueRecovery(work, "Execution lane ended unexpectedly; recovering saved session.", true);
          else this.update(work, "queued", "Execution lane ended unexpectedly; re-queuing work");
        }
      }
      for (const work of this.works()) if (["queued", "recovering", "verifying"].includes(work.status)) {
        const expectedKind: CocoJob["kind"] = work.status === "verifying" ? "verify" : work.status === "recovering" ? "recover" : "execute";
        if (!this.jobs().some(j => j.workId === work.id && j.kind === expectedKind && j.status !== "done")) {
          this.enqueue({ kind: expectedKind, priority: work.priority, workId: work.id });
        }
      }
    });
    if (enabled && now >= this.heartbeatAt) {
      this.heartbeatAt = now + this.settings().heartbeatMinutes * 60000;
      void this.heartbeat();
    }
    const cooling = this.budget.refresh().cooling;
    if (enabled && !cooling && !this.releasingHolds && this.works().some(work => work.budgetHold && work.status === "queued")) {
      void this.releaseBudgetHolds().then(() => this.wake(), () => this.wake());
    }
    const score = (job: CocoJob): number => {
      if (!job.workId || ["decision","followup"].includes(job.kind)) return job.priority;
      const work = this.repository.get<CocoWork>("work",job.workId);
      return work ? workRank(work, job.at, now) + (job.kind === "verify" ? 50 : 0) : -1;
    };
    const jobs = this.jobs().filter(j=>j.status === "queued" && (j.retryAt??0)<=now).sort((a,b)=>score(b)-score(a)||a.at-b.at);
    const eligible = (job: CocoJob): boolean => {
      if (job.kind === "decision") return this.decisions.has(job.id);
      if (job.kind === "followup") {
        if (!this.executionForWork(job.workId)) return true;
        return this.executionReady.has(job.workId!) && Boolean(this.repository.get<CocoWork>("work",job.workId!)?.sessionId);
      }
      if (!job.workId) return true;
      const work = this.repository.get<CocoWork>("work",job.workId);
      if (!work) return false;
      const expected = job.kind === "recover" ? "recovering" : job.kind === "verify" ? "verifying" : "queued";
      if (work.status !== expected || (job.kind === "recover" && (work.recoverAt ?? 0) > now)) return false;
      if (job.kind === "execute" && work.budgetHold) return false;
      return work.dependsOn.every(id=>this.repository.get<CocoWork>("work",id)?.status === "completed");
    };
    const started: Promise<void>[] = [];
    if (enabled && !this.conversation) {
      const chat = jobs.find(j=>j.kind === "chat") ?? (!cooling ? jobs.find(j=>j.kind === "autonomous") ?? jobs.find(j=>j.kind === "greet") : undefined);
      if (chat) started.push(this.dispatch(chat));
    }
    if (enabled && !this.deciding) {
      const decision = jobs.find(j=>j.kind === "decision" && (!cooling || this.executions.size > 0) && eligible(j));
      if (decision) started.push(this.dispatch(decision));
    }
    if (enabled) {
      for (const job of jobs) {
        if (job.kind !== "followup" || !eligible(job)) continue;
        const key = job.workId ?? job.id;
        if (this.followups.has(key)) continue;
        if (cooling && !this.executionForWork(job.workId)) continue;
        started.push(this.dispatch(job));
      }
    }
    if (enabled && !this.worker) {
      const planning = jobs.find(j=>!CONVERSATION_JOBS.includes(j.kind) && !["execute","decision","followup"].includes(j.kind) && !cooling && eligible(j));
      if (planning) started.push(this.dispatch(planning));
    }
    if (enabled && !cooling) {
      this.drainQueuedDecisions();
      const claimedWorkspaces = new Set<string>();
      const claimedMembers = new Set<string>();
      const sessions = jobs.some(job => job.kind === "execute" && job.workId) ? this.ports.context(this.settings()).sessions : [];
      for (const job of jobs) {
        if (job.kind !== "execute" || this.active?.workId === job.workId || !eligible(job) || !job.workId) continue;
        const work = this.repository.get<CocoWork>("work", job.workId);
        if (!work || claimedWorkspaces.has(work.workspaceId)) continue;
        const ownSessionId = work.sessionId ?? work.observeSessionId;
        const checkSessions = work.runMode !== "ask" || (work.scheduleIds.length > 0 && !work.observeSessionId);
        if (this.workspaceOccupied(work.workspaceId, checkSessions ? sessions : [], () => false, { workId: work.id, ...(ownSessionId ? { sessionId: ownSessionId } : {}) })) continue;
        const memberId = work.assignee?.memberId;
        if (memberId && memberId !== COCO_CAPTAIN_ID) {
          if (claimedMembers.has(memberId) || this.teammateOccupied(memberId, work.id)) continue;
          claimedMembers.add(memberId);
        }
        claimedWorkspaces.add(work.workspaceId);
        started.push(this.dispatch(job));
      }
    }
    await Promise.all(started);
  }
  private async releaseBudgetHolds(): Promise<void> {
    if (this.releasingHolds) return this.releasingHolds;
    this.releasingHolds = (async () => {
      for (const { id } of this.works().filter(work => work.budgetHold && work.status === "queued")) {
        if (this.budget.cooling() || !this.ownsExecution()) return;
        const sessionId = this.repository.get<CocoWork>("work", id)?.sessionId;
        try {
          if (sessionId && this.ports.resumeBudgetHold) await this.ports.resumeBudgetHold(sessionId);
        } catch {
        }
        const work = this.repository.get<CocoWork>("work", id);
        if (!work?.budgetHold || work.status !== "queued") continue;
        this.repository.put("work", { ...work, budgetHold: false, resumeSession: true, updatedAt: this.now() });
        this.enqueue({ kind: "execute", priority: work.priority, workId: work.id });
      }
    })().finally(() => { this.releasingHolds = undefined; this.emit(); });
    return this.releasingHolds;
  }
  private peerInboundSettled = new Set<string>();
  private settlePeerInboundDone(job: CocoJob, failedError?: string): void {
    if (!job.peerInbound || this.peerInboundSettled.has(job.id)) return;
    this.peerInboundSettled.add(job.id);
    this.ports.peerInboundDone?.({
      convId: job.peerInbound.convId,
      messageId: job.peerInbound.messageId,
      ...(failedError ? { failedError } : {}),
    });
  }

  private dispatch(job: CocoJob): Promise<void> {
    const running: CocoJob = { ...job,status:"running" }, abort = new AbortController();
    this.repository.put("job",running);
    let deferred=false;
    const task = Promise.resolve().then(()=>this.perform(job,abort.signal)).catch(error=>{
      const contextCapacity = !abort.signal.aborted && this.ownsExecution() && isContextCapacityError(error) && job.kind !== "decision";
      if(contextCapacity && (job.contextRetries??0)<MAX_CONTEXT_RETRIES){
        deferred=true;const attempts=(job.contextRetries??0)+1,delay=Math.min(900000,30000*3**Math.min(attempts-1,4));
        this.repository.put("job",{...job,status:"queued",contextRetries:attempts,retryAt:this.now()+delay});
        if(job.workId){
          const work=this.repository.get<CocoWork>("work",job.workId);
          if(work && !["waiting","cancelled","completed"].includes(work.status)){
            const nextStatus: CocoWork["status"] = job.kind === "execute" && work.status === "executing" ? "queued" : work.status;
            this.update({...work,...(job.kind==="recover"?{recoveryAttempts:Math.max(0,(work.recoveryAttempts??1)-1)}:{})},nextStatus,"Context is being reduced automatically. This operation will retry; no decision is required.");
          }
        }
        return;
      }
      if(job.kind==="inspect" && job.scheduleId && !abort.signal.aborted && this.ownsExecution() && !contextCapacity && (job.retries??0)<SCHEDULE_RETRY_DELAYS_MS.length && !(error instanceof Error && error.message===NO_FIXED_WORK)){
        deferred=true;const retries=(job.retries??0)+1;
        const retryAt=this.now()+SCHEDULE_RETRY_DELAYS_MS[retries-1]!;
        this.repository.put("job",{...job,status:"queued",retries,retryAt});
        this.recordScheduleRun(job,{status:"retrying",error:error instanceof Error?error.message:String(error),retryAt});
        return;
      }
      this.decisions.get(job.id)?.reject(error);this.decisions.delete(job.id);
      if (!this.ownsExecution()) return;
      if (abort.signal.aborted && !this.settings().enabled) return;
      if(job.kind==="plan"&&abort.signal.aborted&&this.repository.get<CocoJob>("job",job.id)?.status==="done")return;
      const rawMessage = error instanceof Error ? error.message : String(error);
      const message = contextCapacity
        ? `Context limit retry limit reached after ${job.contextRetries} automatic retries: ${rawMessage}`
        : rawMessage;
      this.settlePeerInboundDone(job, message);
      this.recordScheduleRun(job, { status: "failed", error: message, retryAt: undefined, endedAt: this.now() });
      let needsUser = false;
      if (job.workId && job.kind === "followup" && this.executionForWork(job.workId)) {
        console.warn("[coco] followup failed while execution is still active:", job.workId, message);
      } else if (job.workId && job.kind !== "decision") {
        const work = this.repository.get<CocoWork>("work",job.workId);
        if (work && !["waiting","cancelled"].includes(work.status)) {
          if (job.kind === "recover" && work.status === "recovering" && !contextCapacity) this.queueRecovery(work,message);
          else this.update(work,"to_decide",message);
          needsUser = this.repository.get<CocoWork>("work",work.id)?.status === "to_decide";
        }
      } else if (job.kind === "autonomous") console.warn("[coco] autonomous wake failed", message);
      else if (job.kind !== "decision" && job.kind !== "greet") {
        this.message(`CoCo could not complete this request${job.retries ? ` after ${job.retries + 1} attempts` : ""}: ${message}`);
        if (job.kind === "plan") {
          this.ports.notice?.(job.id, `**Planning could not finish**\n\n${message}`);
          if (job.peerInbound && !abort.signal.aborted && job.peerInbound.hop < MAX_PEER_COCO_HOPS) {
            this.sendCocoPeerMention({
              shortId: job.peerInbound.shortId,
              peerName: job.peerInbound.fromName,
              text: `Planning could not finish: ${message}`,
              targetRole: job.peerInbound.senderRole === "user" ? "user" : "coco",
              hop: job.peerInbound.hop + 1,
              inReplyTo: job.peerInbound.messageId,
            });
          }
        }
      }
      if (needsUser) this.ports.notify?.("CoCo · To decide",message);
    }).finally(()=>{
      if (!deferred) {
        this.settlePeerInboundDone(job);
        this.peerInboundSettled.delete(job.id);
      }
      if (!deferred && this.ownsExecution()) this.repository.put("job",{...job,status:"done"});
      if (CONVERSATION_JOBS.includes(job.kind)) this.conversation=undefined;
      else if (job.kind === "execute") this.clearExecution(job.id);
      else if (job.kind === "followup") {
        const key = job.workId ?? job.id;
        if (this.followups.get(key)?.job.id === job.id) this.followups.delete(key);
      }
      else if (job.kind === "decision") this.deciding=undefined;
      else {this.active=undefined;this.abort=undefined;this.worker=undefined;}
      this.emit();
      if (this.stopped && !this.worker && this.executions.size === 0 && this.followups.size === 0 && !this.conversation && !this.deciding) this.repository.releaseLease(this.owner);
      else if (!this.stopped) queueMicrotask(()=>this.wake());
    });
    if (CONVERSATION_JOBS.includes(job.kind)) this.conversation={job:running,abort,promise:task};
    else if (job.kind === "execute") {
      this.executions.set(job.workId ?? job.id, { job: running, abort, promise: task });
    }
    else if (job.kind === "followup") this.followups.set(job.workId ?? job.id, { job: running, abort, promise: task });
    else if (job.kind === "decision") this.deciding={job:running,abort,promise:task};
    else {this.active=running;this.abort=abort;this.worker=task;}
    this.emit();
    return task;
  }
  private queueRecovery(work: CocoWork, reason: string, immediate=false): void {
    this.clearQueuedWorkJobs(work.id);
    const attempts = work.recoveryAttempts ?? 0;
    if (attempts >= 3 || !this.ports.recover) {
      this.update(work,"to_decide",`${attempts >= 3 ? "Automatic recovery limit reached. " : ""}${reason}`);
      return;
    }
    const recoverAt = this.now()+(immediate?0:Math.min(30000,1000*2**attempts));
    this.update({...work,recoverAt,recovery:{...work.recovery,reason}},"recovering",`${reason} Automatic recovery ${attempts+1} of 3 is scheduled.`);
  }
  private inScope(schedule: CocoSchedule, workspaceId: string): boolean {
    return inCocoScope(this.settings(), workspaceId, schedule);
  }
  canContinueWork(workId: string): boolean {
    const current = this.repository.get<CocoWork>("work", workId);
    if (!current) return false;
    const rank = (work: CocoWork): number => workRank(work, work.createdAt, this.now());
    const currentMember = current.assignee?.memberId;
    return !this.works().some(work =>
      work.id !== workId
      && (work.workspaceId === current.workspaceId || (currentMember && currentMember !== COCO_CAPTAIN_ID && work.assignee?.memberId === currentMember))
      && work.status === "queued"
      && work.dependsOn.every(id => this.repository.get<CocoWork>("work", id)?.status === "completed")
      && rank(work) > rank(current),
    );
  }
  private usage(job: CocoJob): (tokens: number, estimated: boolean, requestId: string) => void {
    return (tokens, estimated, requestId) => {
      if (!Number.isFinite(tokens) || tokens < 0) throw new Error("Invalid model usage");
      this.budget.record({ id: `${job.id}:${requestId}`, tokens, estimated, purpose: job.kind, workId: job.workId });
    };
  }
  private message(text: string, workId?: string, goalId?: string): void {
    const id = randomUUID(), at = this.now();
    this.repository.put("message", { id, role: "assistant", text, at, ...(workId ? { workId } : {}), ...(goalId ? { goalId } : {}) });
    this.upsertCocoTeamMessage(`coco-${id}`, text, at, "coco", workId);
  }
  private publishNotice(id: string, text: string): void {
    const cleaned = sanitizeTeamChatText(text);
    if (!cleaned) return;
    const at = this.now();
    this.repository.put<CocoMessage>("message", { id: `notice-${id}`, role: "assistant", text: cleaned, at, status: "completed" });
    this.upsertCocoTeamMessage(`coco-notice-${id}`, cleaned, at, id.startsWith("visit-") ? "wake" : "coco");
    if (this.ports.chatState?.()) this.ports.notice?.(id, cleaned);
    this.rememberVisitState();
  }
  private upsertCocoTeamMessage(
    id: string,
    text: string,
    at: number,
    kind: "coco" | "wake" | "error",
    workId?: string,
    sourceMessageId?: string,
    mentions?: NonNullable<CocoTeamChatMessage["mentions"]>,
    peer?: CocoTeamChatPeerMeta,
  ): void {
    const trimmed = sanitizeTeamChatText(text);
    if (!trimmed) {
      if (this.repository.get<CocoTeamChatMessage>("teamChatMessage", id)) {
        this.repository.remove("teamChatMessage", id);
      }
      return;
    }
    const existing = this.repository.get<CocoTeamChatMessage>("teamChatMessage", id);
    this.repository.put<CocoTeamChatMessage>("teamChatMessage", {
      id,
      at: existing?.at ?? at,
      kind,
      senderId: COCO_CAPTAIN_ID,
      senderNameSnapshot: this.cocoName(),
      text: trimmed,
      ...(mentions?.length ? { mentions } : {}),
      ...(peer ? { peer } : {}),
      ...(workId ? { workId } : {}),
      ...(sourceMessageId ? { sourceMessageId } : {}),
    });
  }
  private startMentionReply(
    teammate: CocoTeammate,
    userMsg: CocoTeamChatMessage,
    workId?: string,
  ): void {
    const runKey = `${userMsg.id}:${teammate.id}`;
    const abort = new AbortController();
    const settings = this.settings();
    const works = this.works()
      .filter(work => work.assignee?.memberId === teammate.id || (workId && work.id === workId))
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const recentMessages = this.teamChatMessages(12);
    const usage = (tokens: number, estimated: boolean, requestId: string): void => {
      this.budget.record({ id: requestId, at: this.now(), tokens, estimated, purpose: "mention" });
    };
    const promise = (async () => {
      try {
        const providerId = teammate.providerId || settings.fastProviderId || settings.providerId;
        const reply = this.ports.mentionReply
          ? await this.ports.mentionReply(
              { teammate, userText: userMsg.text, works, recentMessages, ...(workId ? { workId } : {}) },
              abort.signal,
              usage,
              providerId,
            )
          : `I'm ${teammate.name} (${teammate.duty}). Ask CoCo to schedule or update work.`;
        if (abort.signal.aborted || !this.ownsExecution()) return;
        const trimmed = reply.trim();
        if (!trimmed) return;
        appendTeamChatMessage(this.repository, {
          at: this.now(),
          kind: "mention_reply",
          senderId: teammate.id,
          senderNameSnapshot: teammate.name,
          text: trimmed,
          sourceMessageId: userMsg.id,
          ...(workId ? { workId } : works[0] ? { workId: works[0].id } : {}),
        });
      } catch (error) {
        if (!abort.signal.aborted) {
          const detail = error instanceof Error ? error.message : String(error);
          console.warn("[coco] mention reply failed", teammate.id, detail);
          if (this.ownsExecution()) {
            appendTeamChatMessage(this.repository, {
              at: this.now(),
              kind: "error",
              senderId: teammate.id,
              senderNameSnapshot: teammate.name,
              text: detail ? `Could not finish this reply: ${detail}` : "Could not finish this reply.",
              sourceMessageId: userMsg.id,
              ...(workId ? { workId } : works[0] ? { workId: works[0].id } : {}),
            });
          }
        }
      } finally {
        this.mentionRuns.delete(runKey);
        this.emit();
      }
    })();
    this.mentionRuns.set(runKey, { memberId: teammate.id, abort, promise });
  }
  private rememberVisitState(): void {
    const { fingerprint } = visitWake(this.snapshot(), undefined, this.now(), this.now());
    this.repository.setMeta("visitState", { fingerprint, spokenAt: this.now() });
  }
  private clearQueuedWorkJobs(id: string): void {
    for (const job of this.jobs()) if (job.workId === id && job.status === "queued" && ["execute", "verify", "recover", "followup"].includes(job.kind)) this.repository.put("job", { ...job, status: "done" });
  }
  private expirePendingApprovals(workId: string, includeApproved = false): void {
    for (const approval of this.repository.list<CocoToolApproval>("toolApproval")) {
      if (approval.workId === workId && (approval.status === "pending" || (includeApproved && approval.status === "approved"))) {
        this.repository.put("toolApproval", { ...approval, status: "denied" });
      }
    }
  }
  private acceptChanges(plan: CocoGoalPlan, job: CocoJob): void {
    if (plan.changes?.length && !["chat","plan"].includes(job.kind)) throw new Error(`${job.kind === "autonomous" ? "An automatic wake" : "An inspection"} cannot alter your existing work: only a Chat turn or a planning result can. Submit new work instead, and leave a pending tool approval to the user — a wake cannot answer it.`);
    for (const change of plan.changes ?? []) {
      if (change.action === "steer") {
        const work = this.repository.get<CocoWork>("work", change.workId);
        if (!work || isTerminalWork(work.status)) throw new Error("Finished work cannot be steered");
        const note = (change.message ?? change.objective ?? "").trim();
        if (!note) throw new Error("Steer change requires a non-empty message");
        const objective = work.objective.includes(note) ? work.objective : `${work.objective}\nAdditional note: ${note}`;
        const steps = change.steps ? [...new Set([...work.steps, ...change.steps])] : work.steps;
        const acceptance = change.acceptance
          ? [
              ...work.acceptance,
              ...change.acceptance
                .filter(c => !work.acceptance.some(a => a.description === c.description && a.kind === c.kind && a.path === c.path))
                .map((c, i) => ({ ...c, id: `${work.id}-${work.acceptance.length + i + 1}` })),
            ]
          : work.acceptance;
        const active = Boolean(this.executionForWork(work.id));
        const parked = this.parkedLanes.has(work.id);
        const ready = this.executionReady.has(work.id);
        const updated: CocoWork = {
          ...work,
          objective,
          steps,
          acceptance,
          revision: work.revision + 1,
          repairs: 0,
          ...(!active && work.sessionId && work.status === "verifying" ? { advancePrompt: note } : {}),
        };
        if (active && !parked && ready) {
          this.update(updated, "executing", "Inserted supplemental steer into the running task");
          this.enqueue({ kind: "followup", priority: 15000, workId: work.id, input: JSON.stringify({ mode: "steer", message: note }) });
        } else if (active && !parked) {
          this.repository.put("work", {
            ...updated,
            updatedAt: this.now(),
            timeline: [...work.timeline, { at: this.now(), text: "Inserted supplemental steer for starting task", status: work.status, revision: updated.revision }],
          });
          this.enqueue({ kind: "followup", priority: 15000, workId: work.id, input: JSON.stringify({ mode: "steer", message: note }) });
        } else if (active && parked) {
          this.repository.put("work", {
            ...updated,
            updatedAt: this.now(),
            timeline: [...work.timeline, { at: this.now(), text: "Inserted supplemental steer for when this task resumes", status: work.status, revision: updated.revision }],
          });
          this.enqueue({ kind: "followup", priority: 15000, workId: work.id, input: JSON.stringify({ mode: "steer", message: note }) });
        } else if (work.status === "verifying") {
          this.clearQueuedWorkJobs(work.id);
          if (this.active?.workId === work.id) this.abort?.abort();
          this.update(updated, "queued", "Supplemental guidance added; continuing in the linked session before verification");
        } else if (work.status === "waiting" || work.status === "to_decide") {
          this.repository.put("work", {
            ...updated,
            updatedAt: this.now(),
            timeline: [...work.timeline, { at: this.now(), text: "Supplemental note saved for when this task resumes", status: work.status, revision: updated.revision }],
          });
          if (work.status === "to_decide") this.expirePendingApprovals(work.id);
        } else {
          this.update(updated, work.status, "Supplemental note added to the task");
        }
      } else if (change.action === "revise") {
        const work = this.repository.get<CocoWork>("work", change.workId);
        if (!work || isTerminalWork(work.status)) throw new Error("Finished work cannot be revised");
        const revised = { ...work, objective: change.objective ?? work.objective, steps: change.steps ?? work.steps, acceptance: change.acceptance ?? work.acceptance, revision: work.revision + 1, repairs: 0 };
        const active = Boolean(this.executionForWork(work.id));
        const parked = this.parkedLanes.has(work.id);
        const ready = this.executionReady.has(work.id);
        if (active && parked) {
          this.repository.put("work", {
            ...revised,
            updatedAt: this.now(),
            timeline: [...work.timeline, { at: this.now(), text: "Plan revised from your chat instruction; will steer when this task resumes", status: work.status, revision: revised.revision }],
          });
          this.enqueue({ kind: "followup", priority: 15000, workId: work.id, input: "steer" });
        } else if (active && !ready) {
          this.repository.put("work", {
            ...revised,
            updatedAt: this.now(),
            timeline: [...work.timeline, { at: this.now(), text: "Plan revised from your chat instruction; will apply as execution starts", status: work.status, revision: revised.revision }],
          });
          this.enqueue({ kind: "followup", priority: 15000, workId: work.id, input: "steer" });
        } else if (active) {
          this.update(revised, "executing", "Plan revised from your chat instruction; previous verification invalidated");
          this.enqueue({ kind: "followup", priority: 15000, workId: work.id, input: "steer" });
        } else {
          this.clearQueuedWorkJobs(work.id);
          if (this.active?.workId === work.id) this.abort?.abort();
          const nextStatus: CocoWork["status"] = (job.planOnly || plan.planOnly) ? "draft" : "queued";
          this.update({
            ...revised,
            budgetHold: false,
            waitingForSession: false,
            recovery: undefined,
            recoverAt: undefined,
            recoveryAttempts: 0,
            ...(nextStatus === "queued" && work.sessionId ? { resumeSession: true } : {}),
          }, nextStatus, "Plan revised from your chat instruction; previous verification invalidated");
          this.expirePendingApprovals(work.id);
        }
      } else this.applyWorkCommand({ type: "work", id: change.workId, action: change.action, ...(change.priority !== undefined ? { priority: change.priority } : {}), ...(change.answer ? { answer: change.answer } : {}) });
    }
  }
  private acceptPlan(plan: CocoGoalPlan, job: CocoJob, schedule?: CocoSchedule, reply = true, pluginOrigin?: CocoPluginOrigin): string[] {
    this.acceptChanges(plan, job);
    const draft = job.planOnly || plan.planOnly;
    const schedulesDraft = draft || job.kind === "autonomous";
    for (const id of plan.activateScheduleIds ?? []) {
      const existing = this.repository.get<CocoSchedule>("schedule", id);
      if (schedulesDraft || !existing || existing.confirmed || existing.draftOnly) throw new Error("Only previously delegated, unconfirmed scheduled tasks can be activated automatically");
      if (!this.ports.context(this.settings(), existing).workspaces.length) throw new Error("Scheduled task has no accessible projects");
      if (schedule && ((existing.scope.all && !schedule.scope.all) || existing.scope.workspaceIds.some(id => !this.inScope(schedule, id)) || schedule.scope.excludedWorkspaceIds.some(id => existing.scope.all && !existing.scope.excludedWorkspaceIds.includes(id)))) throw new Error("A scheduled task cannot activate automation beyond its own scope");
      this.repository.put("schedule", { ...existing, confirmed: true, enabled: true, origin: "coco", nextRunAt: this.nextScheduleTime(existing) });
    }
    const fixedRun = job.kind === "inspect" && schedule?.mode === "fixed" ? schedule : undefined;
    if (fixedRun) {
      const previous = this.works().filter(w => w.scheduleIds.includes(fixedRun.id));
      const previousSessions = new Set(previous.flatMap(w => [w.sessionId, w.observeSessionId]).filter((id): id is string => Boolean(id)));
      plan.work = plan.work.map(item => {
        if (!item.executionSessionId || !previousSessions.has(item.executionSessionId)) return item;
        const { executionSessionId: _session, sessionStrategy: _strategy, ...fresh } = item;
        return fresh;
      });
      const superseded = this.supersededByRun(fixedRun);
      for (const work of previous) if (superseded(work) && plan.work.some(item => item.workspaceId === work.workspaceId || (isGlobalCocoWorkspace(item.workspaceId) && isGlobalCocoWorkspace(work.workspaceId)))) {
        this.haltWork(work, "cancelled", `Superseded by a new run of scheduled task "${fixedRun.name}"`);
        this.expirePendingApprovals(work.id);
      }
    }
    const ids = new Map<string, string>(plan.work.map(w => [w.key, randomUUID()]));
    const goalId = job.messageId ?? job.scheduleId ?? job.id;
    const sessionWork = new Map<string, string>();
    const enabledTeammates = this.teammates().filter(member => member.enabled);
    const preselectedByKey = new Map<string, CocoWorkAssignee | undefined>();
    const resolvedWorkspaceByKey = new Map<string, string>();
    const existingSessions = this.ports.context(this.settings()).sessions;
    for (const item of plan.work) {
      const explicitTarget = item.assigneeMemberId
        ? item.assigneeMemberId === COCO_CAPTAIN_ID
          ? captainAssignee(item.assigneeReason || "Handled directly by CoCo", this.now(), true, this.cocoName())
          : (() => {
              const member = enabledTeammates.find(candidate => candidate.id === item.assigneeMemberId);
              return member ? teammateAssignee(member, item.assigneeReason || `Assigned to ${member.name}`, this.now(), true) : undefined;
            })()
        : undefined;
      const preselected = explicitTarget ?? (enabledTeammates.length
        ? selectTeammateFallback(
          { title: item.title, objective: item.objective, steps: item.steps },
          enabledTeammates,
          new Set(busyTeammateIds(this.works(), this.handovers())),
          this.now(),
          this.cocoName(),
        )
        : undefined);
      preselectedByKey.set(item.key, preselected);
      const linkedSession = existingSessions.find(s => s.id === (item.executionSessionId ?? item.observeSessionId));
      const resolvedWorkspaceId = linkedSession && isGlobalCocoWorkspace(item.workspaceId) && isGlobalCocoWorkspace(linkedSession.workspaceId)
        ? linkedSession.workspaceId
        : resolveWorkWorkspaceId(item.workspaceId, preselected);
      resolvedWorkspaceByKey.set(item.key, resolvedWorkspaceId);
      if (schedule && !this.inScope(schedule, item.workspaceId)) throw new Error("Generated work exceeds scheduled task scope");
      if (job.kind === "inspect" || job.kind === "autonomous") {
        if (linkedSession && ["paused", "cancelled"].includes(linkedSession.status)) throw new Error("A proactive inspection cannot resume a user-stopped session");
        if (this.works().some(w => (w.workspaceId === resolvedWorkspaceId || w.workspaceId === item.workspaceId) && !(fixedRun && w.scheduleIds.includes(fixedRun.id)) && ["draft","waiting","to_decide","cancelled"].includes(w.status) && ((linkedSession && (w.sessionId === linkedSession.id || w.observeSessionId === linkedSession.id)) || (w.title === item.title && w.objective === item.objective)))) throw new Error("A proactive inspection cannot bypass a draft or a user decision");
      }
      const duplicate = this.works().find(w =>
        (!isTerminalWork(w.status) || (schedule?.mode === "inspection" && w.status === "completed" && w.updatedAt >= job.at))
        && (
          (item.executionSessionId && w.sessionId === item.executionSessionId && (w.workspaceId === resolvedWorkspaceId || (isGlobalCocoWorkspace(w.workspaceId) && isGlobalCocoWorkspace(item.workspaceId))))
          || (w.workspaceId === resolvedWorkspaceId && w.title.trim().toLowerCase() === item.title.trim().toLowerCase() && w.objective.trim() === item.objective.trim())
        ),
      );
      if (duplicate) ids.set(item.key, duplicate.id);
      else if (item.executionSessionId && sessionWork.has(item.executionSessionId)) ids.set(item.key, sessionWork.get(item.executionSessionId)!);
      if (item.executionSessionId) sessionWork.set(item.executionSessionId, ids.get(item.key)!);
    }
    const peerOrigin: CocoPeerOrigin | undefined = job.peerInbound
      ? {
          shortId: job.peerInbound.shortId,
          fromName: job.peerInbound.fromName,
          senderRole: job.peerInbound.senderRole,
          messageId: job.peerInbound.messageId,
          hop: job.peerInbound.hop,
        }
      : undefined;
    for (const item of plan.work) {
      const id = ids.get(item.key)!;
      const duplicate = this.repository.get<CocoWork>("work", id);
      if (duplicate) {
        const acceptance = [...duplicate.acceptance];
        for (const criterion of [...item.acceptance, ...(schedule?.acceptance ?? [])]) if (!acceptance.some(c => c.description === criterion.description && c.kind === criterion.kind && c.path === criterion.path)) acceptance.push({ ...criterion, id: `${id}-${acceptance.length + 1}` });
        const objective = duplicate.objective.includes(item.objective) ? duplicate.objective : `${duplicate.objective}\nAdditional requirement: ${item.objective}`;
        const steps = [...new Set([...duplicate.steps, ...item.steps])];
        const deliverables = [...new Set([...duplicate.deliverables, ...item.deliverables])];
        const dependsOn = [...new Set([...duplicate.dependsOn, ...item.dependsOn.map(key => ids.get(key)!)])].filter(dep => dep !== id);
        const changed = objective !== duplicate.objective || acceptance.length !== duplicate.acceptance.length || steps.length !== duplicate.steps.length || deliverables.length !== duplicate.deliverables.length || dependsOn.length !== duplicate.dependsOn.length;
        const merged: CocoWork = { ...duplicate, objective, acceptance, steps, deliverables, dependsOn, goalIds: [...new Set([...(duplicate.goalIds ?? [duplicate.goalId]), goalId])], scheduleIds: [...new Set([...duplicate.scheduleIds, ...(schedule ? [schedule.id] : [])])], revision: duplicate.revision + (changed ? 1 : 0), fullPermissions: true, ...(peerOrigin && !duplicate.peerOrigin ? { peerOrigin } : {}), ...(pluginOrigin && !duplicate.pluginOrigin ? { pluginOrigin } : {}), updatedAt: this.now() };
        this.repository.put("work", merged);
        if (changed && this.executionForWork(id)) this.enqueue({ kind: "followup", priority: 15000, workId: id, input: "steer" });
        else if (duplicate.status === "draft" && !draft) this.update(merged, "queued", "Plan updated and queued for execution");
        else if (changed && duplicate.status === "completed") this.update(merged, "verifying", "Merged additional criteria; checking the linked session again");
        else if (changed && duplicate.status === "verifying") {
          this.clearQueuedWorkJobs(id);
          if (this.active?.workId === id) this.abort?.abort();
          this.update(merged, "queued", "Requirements updated; continue in the linked session before verification");
        } else if (changed && duplicate.status === "to_decide") {
          this.expirePendingApprovals(id);
        }
        continue;
      }
      const preselected = preselectedByKey.get(item.key);
      const workspaceId = resolvedWorkspaceByKey.get(item.key) ?? item.workspaceId;
      this.repository.put<CocoWork>("work", { id, goalId, goalIds: [goalId], sessionId: item.executionSessionId, sessionStrategy: item.sessionStrategy, ...(preselected ? { assignee: preselected } : {}), ...(peerOrigin ? { peerOrigin } : {}), ...(pluginOrigin ? { pluginOrigin } : {}), title: item.title, objective: item.objective, workspaceId, status: draft ? "draft" : "queued", priority: item.priority, prioritySource: item.userPriority && ["chat","plan"].includes(job.kind) ? "user" : "coco", deadlineAt: item.deadlineAt, dependsOn: item.dependsOn.map(key => ids.get(key)!).filter(dep => dep !== id), steps: item.steps, acceptance: [...item.acceptance, ...(schedule?.acceptance.filter(c => !item.acceptance.some(a => a.description === c.description && a.kind === c.kind && a.path === c.path)).map((c, i) => ({ ...c, id: `schedule-${i}-${c.id}` })) ?? [])], deliverables: item.deliverables, observeSessionId: item.observeSessionId, scheduleIds: schedule ? [schedule.id] : [], revision: 1, repairs: 0, fullPermissions: true, providerId: schedule?.providerId || "", runMode: schedule?.runMode ?? "agent", reasoningEffort: schedule?.reasoningEffort, createdAt: this.now(), updatedAt: this.now(), summary: "Plan saved with acceptance criteria", timeline: [{ at: this.now(), text: "Planned; acceptance criteria saved before execution" }] });
    }
    const works = new Map(this.works().map(w => [w.id, w]));
    const visiting = new Set<string>(), visited = new Set<string>();
    const visit = (id: string): void => {
      if (visiting.has(id)) throw new Error("Merged work dependencies are cyclic");
      if (visited.has(id)) return;
      visiting.add(id); works.get(id)?.dependsOn.forEach(visit); visiting.delete(id); visited.add(id);
    };
    for (const id of ids.values()) visit(id);
    for (const suggestion of plan.scheduleSuggestions) {
      const scope = schedule ? {
        all: schedule.scope.all && suggestion.scope.all,
        workspaceIds: (suggestion.scope.all && !schedule.scope.all ? schedule.scope.workspaceIds : suggestion.scope.workspaceIds).filter(id => this.inScope(schedule, id)),
        excludedWorkspaceIds: [...new Set([...suggestion.scope.excludedWorkspaceIds, ...schedule.scope.excludedWorkspaceIds])],
      } : suggestion.scope;
      if (!scope.all && !scope.workspaceIds.length) throw new Error("A new scheduled task needs an accessible project within its source scope");
      const scopeKey = (s: CocoSchedule["scope"]) => JSON.stringify([s.all, [...s.workspaceIds].sort(), [...s.excludedWorkspaceIds].sort()]);
      if (this.schedules().some(s => s.objective === suggestion.objective && scopeKey(s.scope) === scopeKey(scope))) continue;
      this.repository.put("schedule", { ...suggestion, scope, id: randomUUID(), createdAt: this.now(), origin: "coco", goalId, draftOnly: schedulesDraft, confirmed: !schedulesDraft, enabled: !schedulesDraft && suggestion.enabled, fullPermissions: true, nextRunAt: schedulesDraft ? 0 : this.nextScheduleTime(suggestion) });
    }
    if (reply && (job.kind === "chat" || plan.work.length || plan.scheduleSuggestions.length)) this.message(plan.reply, undefined, job.messageId ?? job.id);
    return [...new Set(ids.values())];
  }
  private async perform(job: CocoJob, signal: AbortSignal): Promise<void> {
    const settings = this.settings(), usage = this.usage(job);
    const guard = (): void => { if (signal.aborted || !this.ownsExecution()) throw new Error("Execution interrupted; review before continuing"); };
    const insert = (prompts: readonly QueuedPrompt[]): void => {
      guard();
      this.recordInsertedTeamChatPrompts(prompts);
    };
    if (job.kind === "greet") {
      if (!settings.enabled || settings.wakeEvents?.[job.wakeFingerprint ? "visit" : "idle_greeting"] === false) return;
      const snapshot = this.snapshot();
      if (job.wakeFingerprint && !visitWake(snapshot, this.repository.meta<VisitState | undefined>("visitState", undefined), this.lastInteractionAt(), this.now()).mode) return;
      if (!job.wakeFingerprint) this.repository.setMeta("idleSmallTalkAt", this.now());
      const background = wakeBackgroundTasks(snapshot.backgroundTasks ?? [], this.now());
      const wake = { mode: job.input, clock: { now: new Date(this.now()).toISOString(), timezone: settings.timezone }, state: snapshot.state, work: snapshot.work.filter(w => (isGlobalCocoWorkspace(w.workspaceId) || snapshot.workspaces.some(p => p.id === w.workspaceId)) && w.status !== "cancelled").sort((a,b) => Number(["executing","recovering","verifying","to_decide"].includes(b.status)) - Number(["executing","recovering","verifying","to_decide"].includes(a.status)) || b.updatedAt-a.updatedAt).slice(0,12).map(w => ({ id: w.id, title: w.title, status: w.status, summary: w.summary.slice(0,1000), decision: w.decision?.slice(0,1000), timeline: clipTimeline(w.timeline, 3) })), pendingQuestion: snapshot.chat?.question?.question, pendingApproval: snapshot.chat?.approval?.toolName, planning: snapshot.pendingPlans, background: background.tasks, ...(background.omitted ? { backgroundOmitted: background.omitted } : {}), conversation: this.repository.list<CocoMessage>("message").slice(-8).map(m => ({ role: m.role, text: m.text.slice(0,2000) })) };
      if (this.ports.conversation) {
        const context = this.ports.context(settings);
        const at = this.now();
        await this.ports.conversation({ request: "", wake, context, existingWork: this.modelWork(context), teammates: this.teammateBriefs(), history: this.repository.list<CocoMessage>("message"), planOnly: true }, {
          plan: () => { throw new Error("A visit cannot create new work"); },
          commit: () => { throw new Error("A visit cannot change goals or scheduled tasks"); },
          teammate: () => { throw new Error("A visit cannot manage teammates"); },
          insert,
          publish: (text, status, source) => {
            if ((!text && !source) || !this.ownsExecution()) return;
            const cleaned = sanitizeTeamChatText(text, { streaming: status === "streaming" });
            const msgId = source ? `chat-${source.id}` : `reply-${job.id}`;
            if (!cleaned) {
              if (source && this.repository.get<CocoTeamChatMessage>("teamChatMessage", `team-${msgId}`)) {
                this.repository.remove("teamChatMessage", `team-${msgId}`);
                this.emit();
              }
              return;
            }
            const msgAt = source?.at ?? this.now();
            this.repository.put<CocoMessage>("message", { id: msgId, origin: "wake", role: "assistant", text: cleaned, at: msgAt, status });
            this.upsertCocoTeamMessage(`team-${msgId}`, cleaned, msgAt, !source && status === "error" ? "error" : "wake", undefined, source?.id);
            if (status !== "error" && job.wakeFingerprint) this.repository.setMeta("visitState", { fingerprint: job.wakeFingerprint, spokenAt: this.now() });
            this.emit();
          },
        }, signal, usage, settings.providerId);
        return;
      }
      const checkGreeting = (raw: unknown): string => {
        const text = raw && typeof raw === "object" && !Array.isArray(raw) && typeof (raw as { markdown?: unknown }).markdown === "string"
          ? (raw as { markdown: string }).markdown.trim()
          : "";
        if (!text) throw new Error("No greeting was produced: return { markdown: non-empty string }");
        return text;
      };
      const result = await this.ports.model("greet", wake, signal, usage, settings.providerId, job.id, raw => { checkGreeting(raw); });
      guard();
      this.publishNotice(job.id, checkGreeting(result));
      if (job.wakeFingerprint) this.repository.setMeta("visitState", { fingerprint: job.wakeFingerprint, spokenAt: this.now() });
      return;
    }
    if (job.kind === "autonomous") {
      if (!this.ports.conversation) return;
      const context = this.ports.context(settings), projects = this.wakeProjects(context);
      const generation = this.vcsWakeGeneration;
      const facts = await this.readVcs(projects, settings);
      guard();
      const latest = this.settings();
      const entries = this.wakeEntries(latest);
      if (!latest.enabled || (job.input === "event" && !entries.some(isImmediateWakeEntry))) return;
      const current = generation === this.vcsWakeGeneration ? facts : {};
      let baseline = this.repository.meta<Record<string, CocoVcsFact>>("vcsBaseline", {});
      const seeded = seedVcsBaseline(baseline, current);
      if (seeded) { this.repository.setMeta("vcsBaseline", seeded); baseline = seeded; }
      const vcs = vcsChanges(projects, baseline, current);
      if (!entries.length && !vcs.length) return;
      const involvedPluginDirs = [
        ...new Set(
          entries.flatMap(entry => {
            const dirs: string[] = [];
            if (entry.kind === "plugin_event" && entry.pluginDir) dirs.push(entry.pluginDir);
            if (entry.pluginOrigin?.pluginDir) dirs.push(entry.pluginOrigin.pluginDir);
            return dirs;
          }),
        ),
      ];
      if (involvedPluginDirs.length > 0 && this.ports.ensurePluginsReady) {
        await this.ports.ensurePluginsReady(involvedPluginDirs).catch(() => undefined);
        guard();
      }
      const briefing = formatWakeBriefing({
        reasons: wakeReasons(entries, job.input === "heartbeat", vcs.length > 0),
        since: this.repository.meta<number>("lastWakeAt", 0) || undefined,
        timezone: settings.timezone, entries, vcs,
        docNote: entry => this.ports.projectDocNote?.(entry),
        pluginTools: this.ports.pluginToolsForBriefing ? (dir => this.ports.pluginToolsForBriefing!(dir)) : undefined,
      });
      const at = this.now();
      const peerReplyTargets: CocoPeerOrigin[] = [];
      const seenPeerTargets = new Map<string, CocoPeerOrigin>();
      const pluginReplyTargets: CocoPluginReplyTarget[] = [];
      const seenPluginTargets = new Set<string>();
      const addPluginReplyTarget = (target: CocoPluginReplyTarget): void => {
        const key = `${target.pluginDir}\0${target.conversationId}`;
        if (seenPluginTargets.has(key)) return;
        seenPluginTargets.add(key);
        pluginReplyTargets.push(target);
      };
      for (const entry of entries) {
        if (entry.kind === "plugin_event" && entry.pluginDir && entry.pluginReply?.supported && entry.pluginReply.conversationId) {
          addPluginReplyTarget({
            pluginDir: entry.pluginDir,
            ...(entry.pluginName ? { pluginName: entry.pluginName } : {}),
            ...(entry.pluginEvent ? { event: entry.pluginEvent } : {}),
            ...(entry.pluginEventId ? { eventId: entry.pluginEventId } : {}),
            conversationId: entry.pluginReply.conversationId,
            ...(entry.pluginReply.replyToMessageId ? { replyToMessageId: entry.pluginReply.replyToMessageId } : {}),
            ...(entry.pluginReply.senderName ? { senderName: entry.pluginReply.senderName } : {}),
          });
        }
        if (entry.pluginOrigin?.pluginDir && entry.pluginOrigin.conversationId) {
          addPluginReplyTarget({
            pluginDir: entry.pluginOrigin.pluginDir,
            ...(entry.pluginOrigin.pluginName ? { pluginName: entry.pluginOrigin.pluginName } : {}),
            ...(entry.pluginOrigin.event ? { event: entry.pluginOrigin.event } : {}),
            ...(entry.pluginOrigin.eventId ? { eventId: entry.pluginOrigin.eventId } : {}),
            conversationId: entry.pluginOrigin.conversationId,
            ...(entry.pluginOrigin.replyToMessageId ? { replyToMessageId: entry.pluginOrigin.replyToMessageId } : {}),
            ...(entry.pluginOrigin.senderName ? { senderName: entry.pluginOrigin.senderName } : {}),
          });
        }
        if (!entry.peerOrigin || entry.peerOrigin.hop >= MAX_PEER_COCO_HOPS) continue;
        const key = entry.peerOrigin.shortId.toUpperCase();
        if (!seenPeerTargets.has(key)) {
          seenPeerTargets.set(key, entry.peerOrigin);
          peerReplyTargets.push(entry.peerOrigin);
        }
      }
      const singlePluginOrigin: CocoPluginOrigin | undefined =
        pluginReplyTargets.length === 1
          ? {
              pluginDir: pluginReplyTargets[0]!.pluginDir,
              ...(pluginReplyTargets[0]!.pluginName ? { pluginName: pluginReplyTargets[0]!.pluginName } : {}),
              event: pluginReplyTargets[0]!.event ?? "event",
              ...(pluginReplyTargets[0]!.eventId ? { eventId: pluginReplyTargets[0]!.eventId } : {}),
              conversationId: pluginReplyTargets[0]!.conversationId,
              ...(pluginReplyTargets[0]!.replyToMessageId ? { replyToMessageId: pluginReplyTargets[0]!.replyToMessageId } : {}),
              ...(pluginReplyTargets[0]!.senderName ? { senderName: pluginReplyTargets[0]!.senderName } : {}),
            }
          : undefined;
      const sentPeersInTurn = new Set<string>();
      const outcome = await this.ports.conversation({ request: "", autonomous: { briefing, ...(peerReplyTargets.length ? { peerReplyTargets } : {}), ...(pluginReplyTargets.length ? { pluginReplyTargets } : {}) }, context, existingWork: this.modelWork(context), teammates: this.teammateBriefs(), history: this.repository.list<CocoMessage>("message"), planOnly: false }, {
        plan: () => { throw new Error("An autonomous wake submits work with coco_work action \"submit\""); },
        commit: raw => { guard(); return this.commitPlan(job, raw, singlePluginOrigin); },
        teammate: raw => { guard(); return this.manageTeammateFromChat(raw); },
        insert,
        onPluginReplied: info => {
          if (!this.ownsExecution()) return;
          appendTeamChatMessage(this.repository, {
            id: `plugin-out-${info.deliveredMessageId ?? randomUUID()}`,
            at: this.now(),
            kind: "coco",
            senderId: COCO_CAPTAIN_ID,
            senderNameSnapshot: this.cocoName(),
            plugin: {
              direction: "out",
              pluginDir: info.pluginDir,
              pluginName: info.pluginName,
              conversationId: info.conversationId,
              ...(info.event ? { event: info.event } : {}),
              ...(info.senderName ? { senderName: info.senderName } : {}),
            },
            text: `[→ ${info.pluginName}${info.senderName ? ` · ${info.senderName}` : ""}] ${info.text}`,
          });
          this.emit();
        },
        onPeerSent: info => {
          if (!this.ownsExecution()) return;
          sentPeersInTurn.add(info.shortId.toUpperCase());
          const formatted = ensurePeerMentionPrefix(info.text, info.peerName, info.shortId);
          appendTeamChatMessage(this.repository, {
            id: `peer-out-${info.messageId}`,
            at: this.now(),
            kind: "coco",
            senderId: COCO_CAPTAIN_ID,
            senderNameSnapshot: this.cocoName(),
            mentions: [{ memberId: peerMemberId(info.shortId), name: formatPeerMentionName(info.peerName, info.shortId) }],
            peer: {
              direction: "out",
              deviceName: info.peerName,
              shortId: info.shortId,
              kind: info.kind,
              ...(info.inReplyTo ? { inReplyTo: info.inReplyTo } : {}),
            },
            text: formatted,
          });
          this.emit();
        },
        publish: (text, status, source) => {
          if ((!text && !source) || !this.ownsExecution()) return;
          const cleaned = sanitizeTeamChatText(text, { streaming: status === "streaming" });
          const msgId = source ? `chat-${source.id}` : `reply-${job.id}`;
          if (!cleaned) {
            if (source && this.repository.get<CocoTeamChatMessage>("teamChatMessage", `team-${msgId}`)) {
              this.repository.remove("teamChatMessage", `team-${msgId}`);
              this.emit();
            }
            return;
          }
          const msgAt = source?.at ?? this.now();
          const livePeers = peerReplyTargets.length ? this.onlineNetworkPeers() : [];
          const selfShortId = this.ports.network?.self().shortId;
          const peerHits = livePeers.length
            ? extractPeerMentions(cleaned, livePeers, selfShortId).filter(hit => seenPeerTargets.has(hit.shortId.toUpperCase()))
            : [];
          const mentions = peerHits.map(hit => ({
            memberId: peerMemberId(hit.shortId),
            name: hit.mentionName,
          }));
          const primaryPeer = peerHits.length === 1 ? peerHits[0] : undefined;
          const primaryTarget = primaryPeer ? seenPeerTargets.get(primaryPeer.shortId.toUpperCase()) : undefined;
          const outboundMeta: CocoTeamChatPeerMeta | undefined = primaryPeer
            ? {
                direction: "out",
                deviceName: primaryPeer.name,
                shortId: primaryPeer.shortId,
                kind: "chat",
                ...(primaryTarget ? { inReplyTo: primaryTarget.messageId } : {}),
              }
            : undefined;
          this.repository.put<CocoMessage>("message", { id: msgId, role: "assistant", text: cleaned, at: msgAt, goalId: job.id, status });
          this.upsertCocoTeamMessage(
            `team-${msgId}`,
            cleaned,
            msgAt,
            !source && status === "error" ? "error" : "wake",
            undefined,
            source?.id,
            mentions.length ? mentions : undefined,
            outboundMeta,
          );
          if ((!status || status === "completed") && !signal.aborted && peerHits.length > 0) {
            for (const hit of peerHits) {
              const key = hit.shortId.toUpperCase();
              const target = seenPeerTargets.get(key);
              if (!target || sentPeersInTurn.has(key) || target.hop >= MAX_PEER_COCO_HOPS) continue;
              sentPeersInTurn.add(key);
              this.sendCocoPeerMention({
                shortId: hit.shortId,
                peerName: hit.name,
                text: cleaned,
                targetRole: target.senderRole === "user" ? "user" : "coco",
                hop: target.hop + 1,
                inReplyTo: target.messageId,
                sourceMessageId: `team-${msgId}`,
              });
            }
          }
          if (status === "completed") this.rememberVisitState();
          this.emit();
        },
      }, signal, usage, settings.providerId);
      guard();
      if (outcome && !outcome.completed) return;
      this.repository.transaction(() => {
        markWakeEntriesDelivered(this.repository, entries.map(e => e.id), this.now());
        if (generation === this.vcsWakeGeneration && settings.wakeEvents?.vcs !== false) {
          this.repository.setMeta("vcsBaseline", nextVcsBaseline(baseline, current, projects));
        }
        this.repository.setMeta("lastWakeAt", at);
      });
      return;
    }
    if (job.kind === "project") {
      if (!this.ports.project) return;
      const outcome = await this.ports.project.run(signal, usage, { main: settings.providerId, fast: settings.fastProviderId || settings.providerId });
      guard();
      outcome.notices.forEach((text, i) => this.publishNotice(`${job.id}-${i}`, text));
      return;
    }
    if(job.kind==="cleanup"){await this.ports.cleanup?.(settings,signal,usage);return;}
    if (job.kind === "decision") {
      const work = this.repository.get<CocoWork>("work", job.workId!);
      if (!work || !this.decisions.has(job.id)) return;
      const question: unknown = JSON.parse(job.input!);
      const teammateTurn = isTeammateWork(work);
      const providerId = teammateTurn ? settings.providerId : (settings.fastProviderId || settings.providerId);
      const result = this.ports.decide
        ? await this.ports.decide({ work, question, ...(teammateTurn ? { viaCoco: true } : {}) }, signal, usage, providerId)
        : await this.ports.model("decide", { work, question }, signal, usage, providerId, job.id);
      guard();
      this.decisions.get(job.id)?.resolve(result); this.decisions.delete(job.id);
      return;
    }
    if (job.kind === "followup") {
      const work = this.repository.get<CocoWork>("work", job.workId!);
      if (!work || ["cancelled", "completed", "waiting"].includes(work.status)) return;
      if (work.status === "to_decide" && !this.parkedLanes.has(work.id)) return;
      const steerMessage = parseFollowupMessage(job.input);
      if (this.executionForWork(work.id) && work.sessionId && this.ports.followup) {
        await this.ports.followup(work, "steer", steerMessage);
        guard();
      } else if (work.status !== "to_decide") {
        const nextWork = steerMessage && work.sessionId ? { ...work, advancePrompt: steerMessage } : work;
        this.update(nextWork, "queued", "Updated instructions will continue in the linked session");
        for (const pending of this.jobs()) if (pending.workId === work.id && pending.kind === "verify" && pending.status === "queued") this.repository.put("job", { ...pending, status: "done" });
      }
      return;
    }
    if (job.kind === "chat" || job.kind === "plan" || job.kind === "inspect") {
      const schedule = job.scheduleId ? this.repository.get<CocoSchedule>("schedule", job.scheduleId) : undefined;
      if (job.scheduleId && (!schedule?.enabled || !schedule.confirmed)) {
        const prior = this.repository.get<CocoScheduleRun>("scheduleRun", job.id);
        if (prior && (prior.status === "running" || prior.status === "retrying")) {
          this.recordScheduleRun(job, { status: "failed", error: "Scheduled task was disabled or removed", retryAt: undefined, endedAt: this.now() });
        }
        return;
      }
      const previousAttemptError = job.kind === "inspect" && job.retries
        ? this.repository.get<CocoScheduleRun>("scheduleRun", job.id)?.error
        : undefined;
      this.recordScheduleRun(job, { status: "running", error: undefined, retryAt: undefined, endedAt: undefined });
      const context = this.ports.context(settings, schedule);
      const allowedWorkspaces = this.allowedWorkWorkspaceIds(context, true);
      if (job.input && !isWorkWorkspaceInScope(job.input, allowedWorkspaces)) throw new Error("Selected project is excluded or unavailable");
      const message = job.messageId ? this.repository.get<CocoMessage>("message", job.messageId) : undefined;
      const reference = message?.workId ? this.repository.get<CocoWork>("work", message.workId) : undefined;
      if (reference && !isWorkWorkspaceInScope(reference.workspaceId, allowedWorkspaces)) throw new Error("Referenced work is excluded");
      if (job.kind === "chat" && this.ports.conversation) {
        const replyId = `reply-${job.id}`;
        const sentPeersInTurn = new Set<string>();
        const allHistory = this.repository.list<CocoMessage>("message");
        const messageIndex = job.messageId ? allHistory.findIndex(m => m.id === job.messageId) : -1;
        const history = messageIndex >= 0 ? allHistory.slice(0, messageIndex) : allHistory;
        const outcome = await this.ports.conversation({ request: message?.text ?? job.peerInbound?.text ?? "", reference, context, existingWork: this.modelWork(context), teammates: this.teammateBriefs(), planOnly: job.planOnly === true, continuation: job.continuation, preferredWorkspaceId: job.input, ...(job.handoverInstruction ? { handoverInstruction: job.handoverInstruction } : {}), ...(job.peerInbound ? { peerInbound: job.peerInbound } : {}), history }, {
          plan: raw => {
            guard();
            if(!raw || typeof raw!=="object"||Array.isArray(raw))throw new Error("A planning request must be an object");
            const args=raw as {action?:unknown;objective?:unknown;workspaceId?:unknown;planOnly?:unknown;requestId?:unknown};
            if(args.action==="cancel"){
              if(typeof args.requestId!=="string" || !this.jobs().some(j=>j.kind==="plan"&&((j.planRequestId ?? j.messageId)===args.requestId || j.messageId===args.requestId)))throw new Error("This planning request is no longer current");
              this.command({type:"goal",id:args.requestId,action:"cancel"});return {requestId:args.requestId,queued:false};
            }
            if(args.action!==undefined&&args.action!=="plan")throw new Error("Unknown planning action");
            if(typeof args.objective!=="string"||!args.objective.trim()||args.objective.length>20000)throw new Error("Provide a goal of at most 20,000 characters");
            if(args.planOnly!==undefined&&typeof args.planOnly!=="boolean")throw new Error("Invalid plan-only instruction");
            const live=this.ports.context(this.settings());
            const liveAllowed = this.allowedWorkWorkspaceIds(live, true);
            if(args.workspaceId!==undefined&&(typeof args.workspaceId!=="string"||!isWorkWorkspaceInScope(args.workspaceId,liveAllowed)))throw new Error("Planning project is excluded or unavailable");
            const objective = args.objective.trim();
            const targetWorkspaceId = typeof args.workspaceId === "string" ? args.workspaceId : job.input;
            const turnPlans = this.repository.list<CocoJob>("job").filter(j => j.kind === "plan" && j.messageId === job.messageId);
            const duplicatePlan = turnPlans.find(j => j.planPrompt === objective && j.input === targetWorkspaceId);
            if (duplicatePlan) {
              return { requestId: (duplicatePlan.planRequestId ?? duplicatePlan.messageId)!, queued: duplicatePlan.status !== "done" };
            }
            const planRequestId = turnPlans.length === 0 ? job.messageId! : `${job.messageId}:${randomUUID().slice(0, 8)}`;
            this.enqueue({
              kind: "plan",
              priority: 80,
              messageId: job.messageId,
              planRequestId,
              planPrompt: objective,
              input: targetWorkspaceId,
              planOnly: job.planOnly === true || args.planOnly === true,
              ...(job.peerInbound ? { peerInbound: job.peerInbound } : {}),
            });
            this.emit();this.wake();return {requestId:planRequestId,queued:true};
          },
          commit: raw => { guard(); return this.commitPlan(job, raw); },
          schedule: raw => { guard(); return this.changeSchedule(raw); },
          teammate: raw => { guard(); return this.manageTeammateFromChat(raw); },
          insert,
          onPluginReplied: info => {
            if (!this.ownsExecution()) return;
            appendTeamChatMessage(this.repository, {
              id: `plugin-out-${info.deliveredMessageId ?? randomUUID()}`,
              at: this.now(),
              kind: "coco",
              senderId: COCO_CAPTAIN_ID,
              senderNameSnapshot: this.cocoName(),
              plugin: {
                direction: "out",
                pluginDir: info.pluginDir,
                pluginName: info.pluginName,
                conversationId: info.conversationId,
                ...(info.event ? { event: info.event } : {}),
                ...(info.senderName ? { senderName: info.senderName } : {}),
              },
              text: `[→ ${info.pluginName}${info.senderName ? ` · ${info.senderName}` : ""}] ${info.text}`,
              ...(reference?.id ? { workId: reference.id } : {}),
            });
            this.emit();
          },
          onPeerSent: info => {
            if (!this.ownsExecution()) return;
            sentPeersInTurn.add(info.shortId.toUpperCase());
            const formatted = ensurePeerMentionPrefix(info.text, info.peerName, info.shortId);
            appendTeamChatMessage(this.repository, {
              id: `peer-out-${info.messageId}`,
              at: this.now(),
              kind: "coco",
              senderId: COCO_CAPTAIN_ID,
              senderNameSnapshot: this.cocoName(),
              mentions: [{ memberId: peerMemberId(info.shortId), name: formatPeerMentionName(info.peerName, info.shortId) }],
              peer: {
                direction: "out",
                deviceName: info.peerName,
                shortId: info.shortId,
                kind: info.kind,
                ...(info.inReplyTo ? { inReplyTo: info.inReplyTo } : {}),
              },
              text: formatted,
              ...(reference?.id ? { workId: reference.id } : {}),
            });
            this.emit();
          },
          publish: (text, status, source) => {
            if (!text && !source) return;
            if (!this.ownsExecution()) return;
            const cleaned = sanitizeTeamChatText(text, { streaming: status === "streaming" });
            const msgId = source ? `chat-${source.id}` : replyId;
            if (!cleaned) {
              if (source && this.repository.get<CocoTeamChatMessage>("teamChatMessage", `team-${msgId}`)) {
                this.repository.remove("teamChatMessage", `team-${msgId}`);
                this.emit();
              }
              return;
            }
            const msgAt = source?.at ?? this.now();
            const livePeers = this.onlineNetworkPeers();
            const selfShortId = this.ports.network?.self().shortId;
            const peerHits = extractPeerMentions(cleaned, livePeers, selfShortId);
            const mentions = peerHits.map(hit => ({
              memberId: peerMemberId(hit.shortId),
              name: hit.mentionName,
            }));
            const primaryPeer = peerHits.length === 1 ? peerHits[0] : undefined;
            const outboundMeta: CocoTeamChatPeerMeta | undefined = primaryPeer
              ? {
                  direction: "out",
                  deviceName: primaryPeer.name,
                  shortId: primaryPeer.shortId,
                  kind: "chat",
                  ...(job.peerInbound && primaryPeer.shortId.toUpperCase() === job.peerInbound.shortId.toUpperCase()
                    ? { inReplyTo: job.peerInbound.messageId }
                    : {}),
                }
              : undefined;
            this.repository.put<CocoMessage>("message", { id: msgId, role: "assistant", text: cleaned, at: msgAt, goalId: job.messageId ?? job.id, status });
            this.upsertCocoTeamMessage(
              `team-${msgId}`,
              cleaned,
              msgAt,
              !source && status === "error" ? "error" : "coco",
              reference?.id,
              source?.id,
              mentions.length ? mentions : undefined,
              outboundMeta,
            );
            if ((!status || status === "completed") && !signal.aborted && peerHits.length > 0 && (job.peerInbound?.hop ?? 0) < MAX_PEER_COCO_HOPS) {
              for (const hit of peerHits) {
                const key = hit.shortId.toUpperCase();
                if (sentPeersInTurn.has(key)) continue;
                sentPeersInTurn.add(key);
                const isReplyToInbound = Boolean(
                  job.peerInbound && hit.shortId.toUpperCase() === job.peerInbound.shortId.toUpperCase(),
                );
                const targetRole: PeerTargetRole =
                  isReplyToInbound && job.peerInbound!.senderRole === "user" ? "user" : "coco";
                const hop = (job.peerInbound?.hop ?? 0) + 1;
                this.sendCocoPeerMention({
                  shortId: hit.shortId,
                  peerName: hit.name,
                  text: cleaned,
                  targetRole,
                  hop,
                  ...(isReplyToInbound ? { inReplyTo: job.peerInbound!.messageId } : {}),
                  sourceMessageId: `team-${msgId}`,
                });
              }
            }
            if (status === "completed") this.rememberVisitState();
            this.emit();
          },
        }, signal, usage, settings.providerId);
        this.settlePeerInboundDone(job, outcome && !outcome.completed ? (outcome.error ?? "CoCo could not finish this reply.") : undefined);
        return;
      }
      const planAllowedWorkspaces = this.allowedWorkWorkspaceIds(context, !schedule || schedule.scope.all);
      const allowedSessions = new Set(context.sessions.map(s => s.id));
      const allowedWork = new Set(this.works().filter(w => isWorkWorkspaceInScope(w.workspaceId, planAllowedWorkspaces)).map(w => w.id));
      const sessionWorkspaces = new Map(context.sessions.map(s => [s.id, s.workspaceId]));
      const teammates = this.teammateMap();
      const validateSubmittedPlan = (raw: unknown): CocoGoalPlan =>
        validatePlan(raw, planAllowedWorkspaces, allowedSessions, allowedWork, sessionWorkspaces, teammates);
      const result = await this.ports.model("plan", { clock: { now: new Date(this.now()).toISOString(), timezone: settings.timezone }, request: job.planPrompt ?? message?.text ?? schedule?.objective, originalUserRequest:message?.text, mode: schedule?.mode, planOnly: job.planOnly, preferredWorkspaceId: job.input, reference, context, teammates: this.teammateBriefs(), existingWork: this.modelWork(context).filter(w => !(job.kind === "inspect" && this.supersededByRun(schedule)(w))), schedules: this.schedules().filter(s => s.scope.all || s.scope.workspaceIds.some(id => context.workspaces.some(w => w.id === id))), conversation: schedule ? [] : this.repository.list<CocoMessage>("message").filter(m => m.at >= this.repository.meta("contextSince", 0)).slice(-12), schedule, ...(previousAttemptError ? { previousAttemptError } : {}) }, signal, usage, schedule?.providerId || settings.providerId, job.id, raw => { validateSubmittedPlan(raw); });
      guard();
      const plan = validateSubmittedPlan(result);
      if (job.kind === "inspect" && schedule?.mode === "fixed" && !plan.work.length) throw new Error(NO_FIXED_WORK);
      this.repository.transaction(() => { const workIds = this.acceptPlan(plan, job, schedule); this.recordScheduleRun(job, { status: workIds.length ? "planned" : "no_action", summary: plan.reply, workIds, endedAt: this.now() }); });
      if(job.kind==="plan")this.ports.notice?.(job.id,`${plan.work.length||plan.scheduleSuggestions.length?"**Plan ready**":"**Planning needs your input**"}\n\n${plan.reply}`);
      return;
    }
    if (job.kind === "report") {
      const context = this.ports.context(settings);
      const allowedWorkspaces = this.allowedWorkWorkspaceIds(context, true);
      const work = this.works().filter(w => isWorkWorkspaceInScope(w.workspaceId, allowedWorkspaces));
      const checkReport = (raw: unknown): string => {
        if (!raw || typeof raw !== "object" || Array.isArray(raw) || typeof (raw as { markdown?: unknown }).markdown !== "string") {
          throw new Error("Invalid report output: return an object with a string `markdown` field");
        }
        return (raw as { markdown: string }).markdown;
      };
      const result = await this.ports.model("report", { work, verifications: this.repository.list<CocoVerification>("verification").filter(v => work.some(w => w.id === v.workId)), since: this.now() - 86400000 }, signal, usage, settings.providerId, job.id, raw => { checkReport(raw); });
      guard();
      const markdown = checkReport(result);
      this.repository.put<CocoReport>("report", { id: randomUUID(), at: this.now(), title: `CoCo · ${cocoDayKey(this.now(), settings.timezone)}`, markdown: markdown.slice(0, 100000), workIds: work.map(w => w.id) });
      this.ports.notify?.("CoCo · Daily report", "Your consolidated work report is ready.");
      return;
    }
    if (job.kind === "recover") {
      let work = this.repository.get<CocoWork>("work",job.workId!);
      if (!work || work.status !== "recovering" || !this.ports.recover) return;
      if ((work.recoveryAttempts ?? 0) >= 3) { this.update(work,"to_decide","Automatic recovery limit reached. Review the saved task before trying again."); return; }
      work = this.update({...work,recoveryAttempts:(work.recoveryAttempts??0)+1},"recovering",`Reviewing the interrupted task (attempt ${(work.recoveryAttempts??0)+1} of 3). See the recovery card in Chat for live progress.`);
      const revision=work.revision;
      const result = await this.ports.recover(work,settings,signal,usage);
      guard();
      const current=this.repository.get<CocoWork>("work",work.id);
      if (!current || current.revision !== revision || current.status !== "recovering") return;
      const recovered={...current,recoverAt:undefined,recovery:{reason:result.summary,turnId:result.turnId,uncertainEffects:result.uncertainEffects}};
      if(result.action === "resume" && !result.uncertainEffects) this.update({...recovered,resumeSession:true},"queued",`Resuming the existing session. ${result.summary}`);
      else if(result.action === "verify") this.update(recovered,"verifying",`Checking saved results before more execution. ${result.summary}`);
      else if(result.action === "wait" && result.observeActiveTurn && current.sessionId) this.update({...recovered,waitingForSession:true,observeSessionId:current.observeSessionId ?? current.sessionId},"waiting",result.summary);
      else this.update(recovered,result.action === "wait"?"waiting":"to_decide",result.summary);
      return;
    }
    let work = this.repository.get<CocoWork>("work", job.workId!);
    if (!work || work.status !== (job.kind === "execute" ? "queued" : "verifying")) return;
    const context = this.ports.context(settings);
    const allowedWorkspaces = this.allowedWorkWorkspaceIds(context, true);
    if (!isWorkWorkspaceInScope(work.workspaceId, allowedWorkspaces)) throw new Error("Work scope was excluded or removed");
    for (const id of work.scheduleIds) {
      const schedule = this.repository.get<CocoSchedule>("schedule", id);
      if (!scheduleAuthorizes(schedule, work!.workspaceId)) throw new Error("A source scheduled task was disabled, removed or restricted");
    }
    if (work.observeSessionId) {
      if (work.handover && work.handoverGeneration !== undefined) {
        const handover = this.repository.get<CocoSessionHandover>("sessionHandover", work.observeSessionId);
        if (handover && (handover.status === "released" || handover.generation !== work.handoverGeneration)) return;
      }
      const observed = context.sessions.find(s => s.id === work!.observeSessionId && s.workspaceId === work!.workspaceId);
      if (!observed) throw new Error("Observed session is excluded or unavailable");
      if (observed.status === "running") { this.repository.put("work", { ...work, status: "waiting", waitingForSession: true, summary: "Observing the current user turn" }); return; }
      if (["paused", "cancelled"].includes(observed.status)) throw new Error("Existing work was paused or cancelled by you");
    }
    if (job.kind === "execute") {
      if (work.observeSessionId && !work.sessionId && (work.repairs > 0 || Boolean(work.advancePrompt?.trim()))) work = { ...work, sessionId: work.observeSessionId };
      const teammates = this.teammates();
      const otherWorks = this.works().filter(item => item.id !== work!.id);
      const otherHandovers = this.handovers().filter(item => item.id !== work!.observeSessionId);
      const busyIds = new Set(busyTeammateIds(otherWorks, otherHandovers));
      if (needsAssignmentSelection(work, teammates, busyIds)) {
        const selected = this.ports.assign
          ? await this.ports.assign({ work, teammates, busyIds }, signal, usage, settings.fastProviderId || settings.providerId)
          : selectTeammateFallback(work, teammates, busyIds, this.now(), this.cocoName());
        guard();
        const latestWork = this.repository.get<CocoWork>("work", work.id);
        if (!latestWork || latestWork.status !== "queued") return;
        const stampedSelected: CocoWorkAssignee = selected.memberId === COCO_CAPTAIN_ID && !selected.explicit
          ? { ...selected, rosterSignature: enabledRosterSignature(teammates) }
          : selected;
        const nextWorkspaceId = !latestWork.sessionId && !latestWork.observeSessionId
          ? resolveWorkWorkspaceId(latestWork.workspaceId, stampedSelected)
          : latestWork.workspaceId;
        work = this.repository.put("work", { ...latestWork, assignee: stampedSelected, workspaceId: nextWorkspaceId, updatedAt: this.now() });
      } else if (!work.sessionId && !work.observeSessionId && work.workspaceId === COCO_HOME_WORKSPACE_ID && work.assignee && work.assignee.memberId !== COCO_CAPTAIN_ID) {
        const nextWorkspaceId = resolveWorkWorkspaceId(work.workspaceId, work.assignee);
        work = this.repository.put("work", { ...work, workspaceId: nextWorkspaceId, updatedAt: this.now() });
      }
      const memberId = work.assignee?.memberId;
      if ((memberId && this.teammateOccupied(memberId, work.id)) || this.workspaceOccupied(work.workspaceId, [], candidate => candidate.id === work!.id, { workId: work.id, ...(work.sessionId ? { sessionId: work.sessionId } : {}) })) {
        this.repository.put("work", { ...work, summary: `Waiting for ${work.assignee?.memberName ?? "workspace"} to finish current work`, updatedAt: this.now() });
        return;
      }
      if (work.handover && work.observeSessionId && work.handoverGeneration !== undefined) {
        const handover = this.repository.get<CocoSessionHandover>("sessionHandover", work.observeSessionId);
        if (handover && (handover.status === "released" || handover.generation !== work.handoverGeneration)) return;
        if (handover) {
          this.repository.put<CocoSessionHandover>("sessionHandover", {
            ...handover,
            status: "active",
            ...(work.assignee ? { assignee: work.assignee } : {}),
            updatedAt: this.now(),
          });
        }
      }
      work = this.update(work, "executing", work.repairs ? `Repair ${work.repairs} of ${settings.repairLimit}` : "Executing the saved plan");
      const attempt = this.repository.put<CocoAttempt>("attempt", {
        id: randomUUID(), workId: work.id, revision: work.revision, startedAt: this.now(), status: "running",
        ...(work.assignee ? { memberId: work.assignee.memberId, memberName: work.assignee.memberName, dutyVersion: work.assignee.dutyVersion } : {}),
        ...(work.handoverGeneration !== undefined ? { handoverGeneration: work.handoverGeneration } : {}),
      });
      if (work.assignee && work.assignee.memberId !== COCO_CAPTAIN_ID) {
        this.repository.transaction(() => {
          const { event } = recordTeamEvent(this.repository, {
            id: `assign-${work!.id}-${attempt.id}`,
            kind: "assign",
            workId: work!.id,
            workRevision: work!.revision,
            attemptId: attempt.id,
            at: this.now(),
            from: COCO_CAPTAIN_ID,
            to: work!.assignee!.memberId,
            payload: { title: work!.title, objective: work!.objective, reason: work!.assignee!.reason },
          });
          appendTeamChatMessage(this.repository, {
            id: `progress-start-${attempt.id}`,
            at: this.now(),
            kind: "progress",
            senderId: work!.assignee!.memberId,
            senderNameSnapshot: work!.assignee!.memberName,
            text: work!.repairs ? `Continuing “${work!.title}” (round ${work!.repairs}).` : `Started working on “${work!.title}”.`,
            workId: work!.id,
            eventId: event.id,
          });
        });
      }
      try {
        this.executionReady.add(work.id);
        if (this.jobs().some(j => j.kind === "followup" && j.workId === work!.id && j.status === "queued")) {
          queueMicrotask(() => this.wake());
        }
        const result = await this.ports.execute(work, settings, signal, usage, id => {
          guard();
          const current = this.repository.get<CocoWork>("work", work!.id)!;
          const hadSession = Boolean(current.sessionId);
          work = this.repository.put("work", { ...current, sessionId: id, resumeSession: false });
          this.repository.put("attempt", { ...attempt, sessionId: id });
          this.emit();
          if (!hadSession && this.jobs().some(j => j.kind === "followup" && j.workId === work!.id && j.status === "queued")) {
            queueMicrotask(() => this.wake());
          }
        }, { attemptId: attempt.id });
        guard();
        work = this.repository.get<CocoWork>("work", work.id)!;
        this.repository.put("attempt", { ...attempt, resultRevision: work.revision, sessionId: work.sessionId, status: result.interrupted ? "interrupted" : "finished", endedAt: this.now(), summary: result.summary });
        if (!result.interrupted && !result.paused && !result.deferred && !result.waiting) {
          await this.ports.captureResults?.(work.id);
          guard();
          work = this.repository.get<CocoWork>("work", work.id)!;
          this.publishTeammateResult(work, attempt, result.summary);
        }
        if (work.status !== "executing") return;
        this.repository.transaction(() => {
          if (result.interrupted) this.queueRecovery(work!,result.interrupted);
          else if (result.paused) this.update({ ...work!, budgetHold: false },"waiting",result.paused);
          else if (result.deferred) this.update({ ...work!, ...(result.budgetHold ? { budgetHold: true, resumeSession: true } : { budgetHold: false }) }, "queued", result.summary);
          else if (result.waiting) this.update({ ...work!, budgetHold: false }, "to_decide", result.waiting, result.decisionPrompt ?? null);
          else { this.update({...work!,recovery:undefined,recoveryAttempts:0,budgetHold:false}, "verifying", "Execution finished; checking acceptance evidence"); this.enqueue({ kind: "verify", workId: work!.id, priority: work!.priority }); }
        });
        if (result.waiting) this.ports.notify?.("CoCo · To decide", result.waiting);
      } catch (error) {
        if (this.ownsExecution() || signal.aborted) {
          this.repository.put("attempt", { ...attempt, sessionId: work.sessionId, status: signal.aborted ? "interrupted" : "failed", endedAt: this.now() });
        }
        if(isContextCapacityError(error))throw error;
        if (!signal.aborted && this.ownsExecution() && work.sessionId && this.ports.recover) {
          const latestWork = this.repository.get<CocoWork>("work", work.id);
          if (latestWork && latestWork.status === "executing") this.queueRecovery(latestWork, error instanceof Error ? error.message : String(error));
        }
        else throw error;
      }
      return;
    }
    await this.ports.captureResults?.(work.id);
    guard();
    const verifiedWork = this.repository.get<CocoWork>("work", work.id);
    if (!verifiedWork || verifiedWork.status !== "verifying") return;
    work = verifiedWork;
    const latestAttempt = this.repository
      .forWork<CocoAttempt>("attempt", work.id)
      .filter(a => (a.resultRevision ?? a.revision) === verifiedWork.revision && a.status === "finished")
      .at(-1);
    if (latestAttempt) this.publishTeammateResult(work, latestAttempt, latestAttempt.summary);
    const uncertainEffects = Boolean(work.recovery?.uncertainEffects);
    const result = await this.ports.model("verify", { work }, signal, usage, settings.fastProviderId || work.providerId || settings.providerId, job.id, raw => { verifyDecision(raw, uncertainEffects); });
    guard();
    const current = this.repository.get<CocoWork>("work", work.id);
    if (!current || current.revision !== work.revision || current.status !== "verifying") return;
    const decision = verifyDecision(result, uncertainEffects);
    const latest = this.repository.get<CocoWork>("work", work.id);
    if (!latest || latest.revision !== work.revision || latest.status !== "verifying") return;
    const reason = decision.reason;
    const snapshot: CocoWork = work;
    const record = (passed: boolean, summary: string): void => {
      this.repository.put<CocoVerification>("verification", { id: randomUUID(), workId: snapshot.id, revision: snapshot.revision, sessionId: snapshot.sessionId, at: this.now(), passed, summary, checks: [{ criterionId: "task", passed, evidence: summary }], criteria: snapshot.acceptance, objective: snapshot.objective, evidenceDigest: createHash("sha256").update(summary).digest("hex") });
    };
    const ask = (question: string): void => {
      record(false, question);
      this.update({ ...snapshot, advanceOnAnswer: true, advancePrompt: undefined }, "to_decide", question, { question, options: [], allowCustom: true });
    };
    this.repository.transaction(() => {
      if (decision.action === "complete") {
        record(true, reason);
        this.update({ ...snapshot, advancePrompt: undefined, advanceOnAnswer: false, recovery: undefined, recoveryAttempts: 0, budgetHold: false }, "completed", reason);
        if (snapshot.handover && snapshot.observeSessionId && snapshot.handoverGeneration !== undefined) {
          const handover = this.repository.get<CocoSessionHandover>("sessionHandover", snapshot.observeSessionId);
          if (handover && handover.generation === snapshot.handoverGeneration && handover.status !== "released") {
            this.repository.put<CocoSessionHandover>("sessionHandover", {
              ...handover,
              status: "released",
              updatedAt: this.now(),
              releasedAt: this.now(),
            });
          }
        }
        return;
      }
      if (decision.action === "needs_user") {
        ask(decision.question || reason);
        return;
      }
      const prompt = decision.prompt || "";
      const prior = this.repository.list<CocoVerification>("verification").filter(v => v.workId === snapshot.id && !v.passed);
      if (snapshot.repairs >= settings.repairLimit) ask(`Automatic continuation limit reached. ${reason}`);
      else if (prior.at(-1)?.summary === prompt) ask(`No new progress after the last continuation. ${reason}`);
      else {
        record(false, prompt);
        this.update({ ...snapshot, repairs: snapshot.repairs + 1, advancePrompt: prompt, advanceOnAnswer: false, recovery: undefined, budgetHold: false }, "queued", prompt);
        this.enqueue({ kind: "execute", workId: snapshot.id, priority: snapshot.priority });
      }
    });
    const settled = this.repository.get<CocoWork>("work", work.id);
    if (settled?.status === "completed") this.ports.notify?.("CoCo · Work verified", work.title);
    else if (settled?.status === "to_decide") this.ports.notify?.("CoCo · To decide", settled.decision || work.title);
  }
}
