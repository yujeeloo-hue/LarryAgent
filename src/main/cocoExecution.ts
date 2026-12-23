import { randomUUID } from "node:crypto";
import type { CocoPorts } from "../coco/engine.js";
import { registerCocoExecution } from "../coco/executionAccess.js";
import { cocoFingerprint } from "../coco/fingerprint.js";
import { createCocoPolicy, type CocoDeniedRoot } from "../coco/policy.js";
import { projectLockedMessage } from "../coco/projectLock.js";
import { deniedWorkspacePaths, executionAuthority, inCocoScope, schedulesCover } from "../coco/scope.js";
import { projectHasBusyTurn, targetProjectsForTool, teammateBusyProjectMessage } from "../coco/busyGuard.js";
import { pausedForBudget, stoppedByUser } from "../coco/status.js";
import type { CocoDecisionPrompt } from "../coco/decisionPrompt.js";
import { TOOL_APPROVAL_OPTIONS, parseToolApproval, requiresUserApproval, toolApprovalQuestion } from "../coco/toolApproval.js";
import { COCO_CAPTAIN_ID, COCO_CAPTAIN_NAME, isGlobalCocoWorkspace, isTeammateWork, teammateTurnTokenLimit } from "../coco/teammates.js";
import { resolveCocoInternalWorkspace } from "./cocoHome.js";
import { appendTeamChatMessage, recordTeamEvent } from "../coco/teamEvents.js";
import { clipText } from "../coco/transcriptDigest.js";
import { resolveTeammateApproval, resolveTeammateAskAnswer } from "./cocoDecide.js";
import type { CocoSchedule, CocoTeammate, CocoToolApproval, CocoWork, CocoWorkResult } from "../coco/types.js";
import { mcpManager } from "../mcp/manager.js";
import { isMcpToolName, mcpToolNamePrefixForServer } from "../mcp/toolNames.js";
import type { JsonObject } from "../session/types.js";
import type { StreamChatFn } from "../agent/types.js";
import { meteredStream } from "./cocoMetering.js";
import type { CocoServiceDeps } from "./cocoServiceDeps.js";
import { createCocoProjectLockTool } from "./cocoProjectLockTool.js";
import { createTeammateMemoryTools } from "./cocoTeammates.js";
import { buildTeammateExecutionPrompt, createCocoReadArtifactTool, createCocoTeamUpdateTool } from "./cocoTeamTools.js";
import { summarizeFromStream } from "./cocoTurn.js";
import { resolveClient } from "./sessionRuntime.js";
import { createCocoWorkResults } from "./cocoWorkResults.js";
import { hostAdapter } from "../host/adapter.js";
import { readWorkspaceSettings, withSettingsDefaults } from "../settings/index.js";

const scheduleAuthority = (schedule: CocoSchedule | undefined) => schedule ? {id:schedule.id,enabled:schedule.enabled,confirmed:schedule.confirmed,scope:schedule.scope,runMode:schedule.runMode} : null;

const CANCEL_GRACE_MS = 5000;

async function resolveAvailableProviderId(
  root: string,
  candidates: readonly (string | undefined)[],
): Promise<string> {
  const cleaned = candidates
    .map(id => (typeof id === "string" ? id.trim() : ""))
    .filter(Boolean);
  if (!cleaned.length) return "";
  try {
    const appSettings = withSettingsDefaults(await readWorkspaceSettings(root));
    const available = new Set(appSettings.providers.map(provider => provider.id));
    for (const candidate of cleaned) {
      if (available.has(candidate)) return candidate;
    }
    return "";
  } catch {
    return cleaned[0] ?? "";
  }
}

export function createCocoExecution(deps: CocoServiceDeps): { execute: CocoPorts["execute"]; followup: NonNullable<CocoPorts["followup"]> } {
  const { root, store, repository, tools } = deps;
  const cocoName = (): string => deps.cocoName?.() ?? COCO_CAPTAIN_NAME;
  const workResults = createCocoWorkResults(deps);
  const executing = new Map<string, { id: string; sessionId?: string; enqueue(work: CocoWork, mode: "steer" | "append", message?: string): void }>();
  const pendingFollowups = new Map<string, { work: CocoWork; mode: "steer" | "append"; message?: string | undefined }[]>();
  const flushPendingFollowups = (workId: string): void => {
    const current = executing.get(workId);
    if (!current?.sessionId) return;
    const queued = pendingFollowups.get(workId);
    if (!queued?.length) return;
    pendingFollowups.delete(workId);
    for (const item of queued) {
      current.enqueue(item.work, item.mode, item.message);
    }
  };
  const instruction = (work: CocoWork): string => {
    const steps = work.steps.map(step => step.trim().replace(/^(?:\d+[.)]|[-*•])\s+/, "")).filter(Boolean);
    const acceptance = work.acceptance.map(criterion => criterion.description.trim().replace(/^(?:\d+[.)]|[-*•])\s+/, "")).filter(Boolean);
    return [
      work.objective.trim(),
      ...(steps.length ? ["", "**Steps:**", ...steps.map((step, i) => `${i + 1}. ${step}`)] : []),
      ...(acceptance.length ? ["", "**Acceptance criteria:**", ...acceptance.map(item => `- ${item}`)] : []),
    ].join("\n");
  };
  const followup: NonNullable<CocoPorts["followup"]> = async (work, mode, message) => {
    const current = executing.get(work.id);
    if (!current) throw new Error("Execution session is not ready to receive updated instructions");
    if (!current.sessionId) {
      const list = pendingFollowups.get(work.id) ?? [];
      list.push({ work, mode, message });
      pendingFollowups.set(work.id, list);
      return;
    }
    current.enqueue(work, mode, message);
  };
  const execute: CocoPorts["execute"] = async (work, settings, signal, usage, attachSession, meta) => {
    if (work.observeSessionId && !work.sessionId) return { summary: "Existing session finished; inspect its outcome", evidence: {} };
    const isGlobalWork = isGlobalCocoWorkspace(work.workspaceId);
    const assignedMemberId = work.assignee && work.assignee.memberId !== COCO_CAPTAIN_ID ? work.assignee.memberId : undefined;
    const assignedTeammate = assignedMemberId ? repository.get<CocoTeammate>("teammate", assignedMemberId) : undefined;
    const assignedTurnTokenLimit = teammateTurnTokenLimit(assignedTeammate);
    const resolveWorkWorkspace = () =>
      isGlobalWork
        ? resolveCocoInternalWorkspace(root, store.database, work.workspaceId, assignedTeammate?.name)
        : store.listWorkspaces().find(w => w.id === work.workspaceId);
    const workspace = resolveWorkWorkspace();
    if (!workspace) throw new Error("Project was removed");
    let decision = "", interruption = "";
    let awaitingUser = false;
    let deadline = 0;
    let wakeExecutionWait: (() => void) | undefined;
    let decisionPrompt: CocoDecisionPrompt | undefined;
    let sessionId: string | undefined;
    let dispatching = false;
    let unsupervise: (() => void) | undefined;
    const budget = deps.engine().budget;
    const cooling = (): boolean => budget.cooling();
    let budgetPaused = false;
    const budgetPause = (): void => {
      if (!sessionId || !store.isTurnActive(sessionId) || !store.isCocoTurnActive(sessionId, access.id)) return;
      if (store.pauseTurn(sessionId, "coco_budget").ok) budgetPaused = true;
    };
    const canStartTurn = (): boolean => !cooling() && deps.engine().canContinueWork(work.id);
    const schedules = work.scheduleIds.map(id => repository.get<CocoSchedule>("schedule", id));
    const scopedWorkspaces = store.listWorkspaces();
    const excludedPaths = deniedWorkspacePaths(scopedWorkspaces, settings, schedules);
    const deniedRoots: CocoDeniedRoot[] = excludedPaths.map(path => ({ path, code: "excluded_project" as const }));
    const deniedPaths = [...new Set(excludedPaths)];
    const authorizedWorkspaces = () => {
      const currentSettings = deps.engine().settings();
      const currentSchedules = (repository.get<CocoWork>("work", work.id)?.scheduleIds ?? work.scheduleIds)
        .map(id => repository.get<CocoSchedule>("schedule", id));
      return store.listWorkspaces().filter(project =>
        inCocoScope(currentSettings, project.id) && schedulesCover(currentSchedules, project.id),
      );
    };
    const lockOwnerId = assignedTeammate?.id ?? COCO_CAPTAIN_ID;
    const lockOwnerName = assignedTeammate?.name ?? cocoName();
    const executionScope = (
      currentSettings: typeof settings,
      currentSchedules: readonly (CocoSchedule | undefined)[],
      currentWorkspace: { id: string; name: string; path: string } | undefined,
    ): string => cocoFingerprint({
      settings: executionAuthority(currentSettings),
      schedules: currentSchedules.map(scheduleAuthority),
      workspace: currentWorkspace ? { id: currentWorkspace.id, path: currentWorkspace.path } : null,
      deniedPaths: [...new Set(deniedWorkspacePaths(store.listWorkspaces(), currentSettings, currentSchedules))].sort(),
    });
    const scope = executionScope(settings, schedules, workspace);
    const approvalScopeFor = (toolName: string, currentScope = scope): string => {
      if (!isMcpToolName(toolName)) return currentScope;
      const matched = mcpManager.getConfigs().filter(s => toolName.startsWith(mcpToolNamePrefixForServer(s.id)));
      return cocoFingerprint({ scope: currentScope, servers: matched });
    };
    const valid = (): boolean => deps.alive() && deps.engine().ownsExecution() && !signal.aborted && (isGlobalWork || inCocoScope(deps.engine().settings(), work.workspaceId)) && resolveWorkWorkspace()?.path === workspace.path && scope === executionScope(deps.engine().settings(), (repository.get<CocoWork>("work", work.id)?.scheduleIds ?? work.scheduleIds).map(id => repository.get<CocoSchedule>("schedule", id)), resolveWorkWorkspace());
    const decide = (question: string, prompt?: CocoDecisionPrompt): void => {
      decision = question;
      decisionPrompt = prompt;
      if (sessionId && store.isCocoTurnActive(sessionId, access.id)) store.cancelTurn(sessionId,"coco_stopped");
    };
    let approved = repository.list<CocoToolApproval>("toolApproval").find(a => a.workId === work.id && a.revision === work.revision && a.status === "approved");
    if (approved && approved.scope !== approvalScopeFor(approved.toolName)) { repository.put("toolApproval", { ...approved, status: "denied" }); return { summary: "Authorization changed. Review the tool invocation again.", waiting: "Authorization changed. Review the tool invocation again.", evidence: {} }; }
    const matchesApproval = (name: string, args: JsonObject): boolean => Boolean(approved?.status === "approved" && repository.get<CocoWork>("work", work.id)?.revision === approved.revision && approved.toolName === name && cocoFingerprint(approved.arguments) === cocoFingerprint(args) && approved.scope === approvalScopeFor(name));
    const askApproval = (name: string, args: JsonObject, reason: string): void => {
      const targetScope = approvalScopeFor(name);
      const pending = repository.list<CocoToolApproval>("toolApproval").find(a => a.workId === work.id && a.revision === work.revision && a.scope === targetScope && a.status === "pending" && a.toolName === name && cocoFingerprint(a.arguments) === cocoFingerprint(args));
      if (!pending) repository.put("toolApproval", { id: randomUUID(), workId: work.id, revision: work.revision, scope: targetScope, toolName: name, arguments: args, reason, at: Date.now(), status: "pending" } satisfies CocoToolApproval);
      decide(reason);
    };
    const configuredMcp = (name: string) => {
      const server = mcpManager.listRuntime().find(s => s.enabled && s.status === "connected" && s.tools.some(t => t.registryName === name));
      if (!server) throw new Error("MCP service is disabled or disconnected");
      return { server, tool: server.tools.find(t => t.registryName === name)! };
    };
    const policy = createCocoPolicy(workspace.path, deniedRoots, work.runMode !== "ask", valid, { fullAccess: true, assertMcp: name => { configuredMcp(name); } });
    policy.assertPath(workspace.path);
    const cocoProjectPath = (rawId: string): string => {
      if (!valid()) throw new Error("CoCo authorization changed or application is stopping");
      const needle = rawId.trim();
      const lower = needle.toLowerCase();
      const project = authorizedWorkspaces().find(
        candidate => candidate.id === needle || candidate.name.trim().toLowerCase() === lower,
      );
      if (!project?.path) throw new Error("This project is excluded or unavailable");
      return project.path;
    };
    const checkProjectAccess = (name: string, args: JsonObject, acquireLocks: boolean): void => {
      if (name === "coco_project_lock") return;
      const projects = authorizedWorkspaces();
      const touched = targetProjectsForTool(name, args, workspace.path, projects);
      if (!touched.length) return;
      const parked = deps.engine().decisionParkedSessionIds?.() ?? new Set<string>();
      for (const project of touched) {
        if (deps.projectLocks) {
          if (acquireLocks && sessionId) {
            const acquired = deps.projectLocks.acquire({
              workspaceId: project.id,
              workspaceName: project.name,
              ownerSessionId: sessionId,
              ownerId: lockOwnerId,
              ownerName: lockOwnerName,
              workId: work.id,
              reason: name,
            });
            if (!acquired.ok) throw new Error(projectLockedMessage(acquired.holder));
          } else {
            const existing = deps.projectLocks.get(project.id);
            if (
              existing &&
              existing.ownerSessionId !== sessionId &&
              existing.workId !== work.id
            ) {
              throw new Error(projectLockedMessage(existing));
            }
          }
        }
        if (projectHasBusyTurn(store.listSessions(), project.id, id => store.isTurnActive(id), parked, sessionId)) {
          throw new Error(teammateBusyProjectMessage(project));
        }
      }
    };
    const assertTool = (name: string, args: JsonObject): void => {
      if (name === "coco_project_lock") {
        if (!valid()) throw new Error("CoCo execution was revoked");
        return;
      }
      policy.assertTool(name, args);
      checkProjectAccess(name, args, false);
    };
    let toolAudit: { id: string; toolName: string; at: number; workId: string; revision: number; turnId?: string | undefined; argumentsHash: string; status: string } | undefined;
    const beforeToolExecute = (name: string, args: JsonObject): void => {
      assertTool(name, args);
      checkProjectAccess(name, args, true);
      if (matchesApproval(name, args)) { approved = { ...approved!, status: "consumed" }; repository.put("toolApproval", approved); }
      if (!name.startsWith("mcp__") && !["run_shell", "exec_command"].includes(name)) return;
      toolAudit = { id: randomUUID(), toolName: name, at: Date.now(), workId: work.id, revision: repository.get<CocoWork>("work", work.id)?.revision ?? work.revision, turnId:sessionId?store.getTurnLifecycle(sessionId)?.turnId:undefined, argumentsHash: cocoFingerprint(args), status: "admitted" };
      repository.put("toolInvocation", toolAudit);
    };
    const baseStream = meteredStream(signal, usage);
    const stream: StreamChatFn = async function* (client, options) {
      if (!deps.engine().ownsExecution()) throw new Error("CoCo execution ownership changed");
      yield* baseStream(client, options);
    };
    const summarize = summarizeFromStream(stream, signal);
    const attemptId = meta?.attemptId ?? `attempt-${work.id}-${work.revision}`;
    const upstreamResults: CocoWorkResult[] = work.dependsOn.flatMap(depId =>
      repository.forWork<CocoWorkResult>("workResult", depId).slice(-3),
    );
    const initialAuthorized = authorizedWorkspaces();
    const baseReportPrompt = "When this task requires a report, publish the finished report with publish_coco_report before your final reply, using its complete Markdown or the exact path to its Markdown/text file. This saves the readable deliverable in CoCo's run results. Keep progress notes in the conversation. Publishing is not independent acceptance verification.";
    const teammatePrompt = assignedTeammate
      ? buildTeammateExecutionPrompt({
          teammate: assignedTeammate,
          memory: deps.teammates?.readMemory(assignedTeammate.id) ?? "",
          upstreamResults,
          authorizedWorkspaces: initialAuthorized,
        })
      : (upstreamResults.length || initialAuthorized.length)
        ? buildTeammateExecutionPrompt({
            teammate: { id: COCO_CAPTAIN_ID, name: cocoName(), duty: "Coordinate and execute this work item." },
            memory: "",
            upstreamResults,
            authorizedWorkspaces: initialAuthorized,
          })
        : "";
    const extraSystemPrompt = teammatePrompt ? `${baseReportPrompt}\n\n${teammatePrompt}` : baseReportPrompt;
    const agentSystemPrompt = assignedTeammate && deps.teammates
      ? deps.teammates.resolveAgentPrompt(assignedTeammate.id)
      : deps.teammates?.defaultAgentPrompt();
    const additionalTools = [
      workResults.tool(work.id, () => sessionId, () => valid() && !signal.aborted),
      createCocoReadArtifactTool({ deps, valid: () => valid() && !signal.aborted }),
      ...(deps.projectLocks
        ? [
            createCocoProjectLockTool({
              locks: deps.projectLocks,
              workspaces: () => authorizedWorkspaces(),
              owner: () => ({
                sessionId,
                ownerId: lockOwnerId,
                ownerName: lockOwnerName,
                workId: work.id,
              }),
              hasOtherActiveSession: (workspaceId, selfSessionId) =>
                projectHasBusyTurn(
                  store.listSessions(),
                  workspaceId,
                  id => store.isTurnActive(id),
                  deps.engine().decisionParkedSessionIds?.() ?? new Set<string>(),
                  selfSessionId,
                ),
              valid: () => valid() && !signal.aborted,
            }),
          ]
        : []),
      ...(assignedTeammate
        ? [
            createCocoTeamUpdateTool({
              deps,
              workId: work.id,
              workRevision: work.revision,
              attemptId,
              senderId: assignedTeammate.id,
              senderName: assignedTeammate.name,
              valid: () => valid() && !signal.aborted,
              onProjected: () => deps.onChanged?.(),
            }),
            ...(deps.teammates ? createTeammateMemoryTools(deps.teammates, assignedTeammate.id, () => valid() && !signal.aborted) : []),
          ]
        : []),
    ];
    const access = registerCocoExecution({
      additionalTools,
      ...(agentSystemPrompt ? { agentSystemPrompt } : {}),
      extraSystemPrompt,
      onSessionClaim: id => {
        sessionId = id;
        attachSession(id);
        const active = executing.get(work.id);
        if (active) active.sessionId = id;
        if (!isGlobalWork && deps.projectLocks) {
          deps.projectLocks.acquire({
            workspaceId: work.workspaceId,
            workspaceName: workspace.name,
            ownerSessionId: id,
            ownerId: lockOwnerId,
            ownerName: lockOwnerName,
            workId: work.id,
            reason: "work_execution",
          });
        }
        flushPendingFollowups(work.id);
      },
      workspaceId: work.workspaceId,
      canStartTurn,
      allowWorkspace: id => id === work.workspaceId,
      signal,
      stream,
      summarize,
      ...policy,
      assertTool,
      beforeToolExecute,
      cocoProjectPath,
      ask: async question => {
        if (!valid()) return null;
        const latest = repository.get<CocoWork>("work", work.id);
        const questionId = randomUUID();
        const teammateTurn = Boolean(assignedMemberId) || isTeammateWork(latest ?? work);
        const senderId = assignedMemberId ?? work.workspaceId;
        const senderName = assignedTeammate?.name ?? work.assignee?.memberName ?? "Teammate";
        if (teammateTurn) {
          const askEvent = recordTeamEvent(repository, {
            kind: "ask",
            workId: work.id,
            workRevision: latest?.revision ?? work.revision,
            attemptId,
            at: Date.now(),
            from: senderId,
            to: COCO_CAPTAIN_ID,
            payload: { questionId, question: question.question, options: question.options },
          });
          appendTeamChatMessage(repository, {
            at: Date.now(),
            kind: "progress",
            senderId,
            senderNameSnapshot: senderName,
            mentions: [{ memberId: COCO_CAPTAIN_ID, name: cocoName() }],
            text: `@${cocoName()} ${clipText(question.question.trim(), 500)}`,
            workId: work.id,
            eventId: askEvent.event.id,
          });
          deps.onChanged?.();
          let rawResult: unknown;
          try {
            rawResult = await deps.engine().ask(work.id, { ...question, sessionId, requestKind: "ask_user" }, signal);
          } catch (error) {
            if (signal.aborted) return null;
            rawResult = { action: "needs_user", decisionFailed: true, reason: error instanceof Error ? error.message : String(error) };
          }
          if (!valid() || latest?.revision !== repository.get<CocoWork>("work", work.id)?.revision) {
            decide("Requirements changed while resolving an execution question. Review the latest plan.");
            return null;
          }
          const resolved = resolveTeammateAskAnswer(question, rawResult);
          if (resolved.kind === "escalate_user") {
            repository.put("supervision", {
              id: randomUUID(),
              at: Date.now(),
              workId: work.id,
              revision: latest?.revision,
              sessionId,
              question,
              action: "needs_user",
              answer: null,
              reason: `[${resolved.category}] ${resolved.reason}`.slice(0, 4000),
            });
            appendTeamChatMessage(repository, {
              at: Date.now(),
              kind: "coco",
              senderId: COCO_CAPTAIN_ID,
              senderNameSnapshot: cocoName(),
              text: `Escalating ${senderName}'s question to you (${resolved.category}): ${clipText(resolved.reason, 360)}`,
              workId: work.id,
              eventId: askEvent.event.id,
            });
            deps.onChanged?.();
            const asked = Array.isArray(question.options)
              ? question.options.filter((value): value is string => typeof value === "string" && value.trim().length > 0)
              : [];
            const prompt: CocoDecisionPrompt = {
              question: question.question,
              options: asked,
              allowCustom: question.allowCustom !== false,
              ...(question.allowMultiple ? { allowMultiple: true } : {}),
            };
            const userAbort = new AbortController();
            const stopWait = (): void => userAbort.abort();
            signal.addEventListener("abort", stopWait, { once: true });
            const stopWatch = store.onTurnActivity((id) => {
              if (sessionId && id === sessionId && !store.isTurnActive(sessionId)) userAbort.abort();
            });
            if (sessionId && !store.isTurnActive(sessionId)) userAbort.abort();
            const waitStartedAt = Date.now();
            awaitingUser = true;
            if (sessionId) deps.projectLocks?.releaseBySession(sessionId);
            let picked: string | null = null;
            try {
              picked = await deps.engine().awaitWorkAnswer(
                work.id,
                `${question.question}\n[${resolved.category}] ${resolved.reason}`,
                prompt,
                userAbort.signal,
              );
            } finally {
              stopWatch();
              signal.removeEventListener("abort", stopWait);
              if (deadline > 0) deadline += Math.max(0, Date.now() - waitStartedAt);
              awaitingUser = false;
              if (picked && !isGlobalWork && sessionId && deps.projectLocks) {
                deps.projectLocks.acquire({
                  workspaceId: work.workspaceId,
                  workspaceName: workspace.name,
                  ownerSessionId: sessionId,
                  ownerId: lockOwnerId,
                  ownerName: lockOwnerName,
                  workId: work.id,
                  reason: "work_execution",
                });
              }
              wakeExecutionWait?.();
            }
            if (!picked) return null;
            const parts = question.allowMultiple
              ? picked.split(", ").map(part => part.trim()).filter(Boolean)
              : [picked];
            const pickedCustom = asked.length === 0 || parts.some(part => !asked.includes(part));
            repository.put("supervision", {
              id: randomUUID(),
              at: Date.now(),
              workId: work.id,
              revision: latest?.revision,
              sessionId,
              question,
              action: "answer",
              answer: picked.slice(0, 12000),
              reason: "Answered by you",
            });
            recordTeamEvent(repository, {
              kind: "answer",
              workId: work.id,
              workRevision: latest?.revision ?? work.revision,
              attemptId,
              at: Date.now(),
              from: COCO_CAPTAIN_ID,
              to: senderId,
              payload: { questionId, answer: picked.slice(0, 12000), source: "user", escalationCategory: resolved.category },
            });
            return {
              selected: picked,
              custom: pickedCustom,
              ...(parts.length > 1 && !pickedCustom ? { selections: parts } : {}),
            };
          }
          repository.put("supervision", {
            id: randomUUID(),
            at: Date.now(),
            workId: work.id,
            revision: latest?.revision,
            sessionId,
            question,
            action: "answer",
            answer: resolved.selected.slice(0, 12000),
            reason: resolved.reason.slice(0, 4000),
          });
          const answerEvent = recordTeamEvent(repository, {
            kind: "answer",
            workId: work.id,
            workRevision: latest?.revision ?? work.revision,
            attemptId,
            at: Date.now(),
            from: COCO_CAPTAIN_ID,
            to: senderId,
            payload: {
              questionId,
              answer: resolved.selected.slice(0, 12000),
              source: "coco",
              fallback: resolved.fallback,
              reason: resolved.reason.slice(0, 1000),
            },
          });
          appendTeamChatMessage(repository, {
            at: Date.now(),
            kind: "coco",
            senderId: COCO_CAPTAIN_ID,
            senderNameSnapshot: cocoName(),
            mentions: [{ memberId: senderId, name: senderName }],
            text: `@${senderName} ${clipText(resolved.selected, 400)}${resolved.reason ? ` — ${clipText(resolved.reason, 280)}` : ""}`,
            workId: work.id,
            eventId: answerEvent.event.id,
          });
          deps.onChanged?.();
          return {
            selected: resolved.selected,
            custom: resolved.custom,
            ...(resolved.selections ? { selections: resolved.selections } : {}),
          };
        }
        let result: { action?: unknown; answer?: unknown; selections?: unknown; reason?: unknown } | undefined;
        try {
          result = await deps.engine().ask(work.id, { ...question, sessionId }, signal) as typeof result;
        } catch (error) {
          if (signal.aborted) return null;
          result = { action: "needs_user", reason: error instanceof Error ? error.message : String(error) };
        }
        if (!valid() || latest?.revision !== repository.get<CocoWork>("work", work.id)?.revision) { decide("Requirements changed while resolving an execution question. Review the latest plan."); return null; }
        const options = Array.isArray(result?.selections) ? result.selections.filter((v): v is string => typeof v === "string") : typeof result?.answer === "string" ? [result.answer] : [];
        const custom = options.some(value => !question.options.includes(value));
        const answer = options.join(", ");
        const accepted = result?.action === "answer" && options.length > 0 && answer.length <= 12000 && (question.allowMultiple || options.length === 1) && (!custom || question.allowCustom);
        repository.put("supervision", { id: randomUUID(), at: Date.now(), workId: work.id, revision: latest?.revision, sessionId, question, action: accepted ? "answer" : "needs_user", answer: accepted ? answer : null, reason: typeof result?.reason === "string" ? result.reason.slice(0,4000) : "No reliable supervisory answer" });
        if (!accepted) {
          const reason = typeof result?.reason === "string" ? result.reason : "Your decision is needed.";
          const asked = Array.isArray(question.options) ? question.options.filter((value): value is string => typeof value === "string" && value.trim().length > 0) : [];
          const prompt: CocoDecisionPrompt = {
            question: question.question,
            options: asked,
            allowCustom: question.allowCustom !== false,
            ...(question.allowMultiple ? { allowMultiple: true } : {}),
          };
          const userAbort = new AbortController();
          const stopWait = (): void => userAbort.abort();
          signal.addEventListener("abort", stopWait, { once: true });
          const stopWatch = store.onTurnActivity((id) => { if (sessionId && id === sessionId && !store.isTurnActive(sessionId)) userAbort.abort(); });
          if (sessionId && !store.isTurnActive(sessionId)) userAbort.abort();
          const waitStartedAt = Date.now();
          awaitingUser = true;
          if (sessionId) deps.projectLocks?.releaseBySession(sessionId);
          let picked: string | null = null;
          try {
            picked = await deps.engine().awaitWorkAnswer(work.id, `${question.question}\n${reason}`, prompt, userAbort.signal);
          } finally {
            stopWatch();
            signal.removeEventListener("abort", stopWait);
            if (deadline > 0) deadline += Math.max(0, Date.now() - waitStartedAt);
            awaitingUser = false;
            if (picked && !isGlobalWork && sessionId && deps.projectLocks) {
              deps.projectLocks.acquire({
                workspaceId: work.workspaceId,
                workspaceName: workspace.name,
                ownerSessionId: sessionId,
                ownerId: lockOwnerId,
                ownerName: lockOwnerName,
                workId: work.id,
                reason: "work_execution",
              });
            }
            wakeExecutionWait?.();
          }
          if (!picked) return null;
          const parts = question.allowMultiple ? picked.split(", ").map(part => part.trim()).filter(Boolean) : [picked];
          const pickedCustom = asked.length === 0 || parts.some(part => !asked.includes(part));
          repository.put("supervision", { id: randomUUID(), at: Date.now(), workId: work.id, revision: latest?.revision, sessionId, question, action: "answer", answer: picked.slice(0, 12000), reason: "Answered by you" });
          return { selected: picked, custom: pickedCustom, ...(parts.length > 1 && !pickedCustom ? { selections: parts } : {}) };
        }
        return { selected: answer, custom, ...(options.length > 1 ? { selections: options } : {}) };
      },
      confirm: async input => {
        if (matchesApproval(input.toolName, input.arguments)) return true;
        const latest = repository.get<CocoWork>("work", work.id);
        const teammateTurn = Boolean(assignedMemberId) || isTeammateWork(latest ?? work);
        if (teammateTurn) {
          if (!valid()) return false;
          const questionId = randomUUID();
          const senderId = assignedMemberId ?? work.workspaceId;
          const senderName = assignedTeammate?.name ?? work.assignee?.memberName ?? "Teammate";
          const askEvent = recordTeamEvent(repository, {
            kind: "ask",
            workId: work.id,
            workRevision: latest?.revision ?? work.revision,
            attemptId,
            at: Date.now(),
            from: senderId,
            to: COCO_CAPTAIN_ID,
            payload: {
              questionId,
              kind: "tool_approval",
              toolName: input.toolName,
              source: input.source ?? "ask_level",
              fatal: input.risk?.fatal === true,
              ...(input.risk?.reason ? { riskReason: clipText(input.risk.reason, 400) } : {}),
            },
          });
          appendTeamChatMessage(repository, {
            at: Date.now(),
            kind: "progress",
            senderId,
            senderNameSnapshot: senderName,
            mentions: [{ memberId: COCO_CAPTAIN_ID, name: cocoName() }],
            text: `@${cocoName()} requesting permission for ${input.toolName}${input.risk?.reason ? ` (${clipText(input.risk.reason, 220)})` : ""}`,
            workId: work.id,
            eventId: askEvent.event.id,
          });
          deps.onChanged?.();
          let rawResult: unknown;
          try {
            rawResult = await deps.engine().ask(
              work.id,
              {
                question: toolApprovalQuestion(input, latest?.objective ?? work.objective),
                options: [...TOOL_APPROVAL_OPTIONS],
                allowCustom: false,
                sessionId,
                requestKind: "tool_approval",
                toolName: input.toolName,
                toolArgs: input.arguments,
                ...(input.risk ? { risk: input.risk } : {}),
                ...(input.source ? { source: input.source } : {}),
              },
              signal,
            );
          } catch (error) {
            if (signal.aborted) return false;
            rawResult = { action: "needs_user", reason: String(error) };
          }
          if (!valid() || latest?.revision !== repository.get<CocoWork>("work", work.id)?.revision) {
            decide("Requirements changed while reviewing a tool approval. Review the latest plan.");
            return false;
          }
          const resolved = resolveTeammateApproval(rawResult);
          if (resolved.kind === "escalate_user") {
            repository.put("supervision", {
              id: randomUUID(),
              at: Date.now(),
              workId: work.id,
              revision: latest?.revision,
              sessionId,
              question: { question: `Tool approval: ${input.toolName}`, options: [...TOOL_APPROVAL_OPTIONS], allowCustom: false },
              action: "needs_user",
              answer: null,
              reason: `[${resolved.category}] ${resolved.reason}`.slice(0, 4000),
            });
            appendTeamChatMessage(repository, {
              at: Date.now(),
              kind: "coco",
              senderId: COCO_CAPTAIN_ID,
              senderNameSnapshot: cocoName(),
              text: `Escalating ${senderName}'s ${input.toolName} permission to you (${resolved.category}): ${clipText(resolved.reason, 360)}`,
              workId: work.id,
              eventId: askEvent.event.id,
            });
            deps.onChanged?.();
            askApproval(
              input.toolName,
              input.arguments,
              `Approval required (${resolved.category}): ${input.toolName}. ${resolved.reason}`,
            );
            return false;
          }
          repository.put("supervision", {
            id: randomUUID(),
            at: Date.now(),
            workId: work.id,
            revision: latest?.revision,
            sessionId,
            question: { question: `Tool approval: ${input.toolName}`, options: [...TOOL_APPROVAL_OPTIONS], allowCustom: false },
            action: "answer",
            answer: resolved.approved ? "Approve" : "Deny",
            reason: resolved.reason.slice(0, 4000),
          });
          const answerEvent = recordTeamEvent(repository, {
            kind: "answer",
            workId: work.id,
            workRevision: latest?.revision ?? work.revision,
            attemptId,
            at: Date.now(),
            from: COCO_CAPTAIN_ID,
            to: senderId,
            payload: {
              questionId,
              kind: "tool_approval",
              toolName: input.toolName,
              answer: resolved.approved ? "Approve" : "Deny",
              source: "coco",
              fallback: resolved.fallback,
              reason: resolved.reason.slice(0, 1000),
            },
          });
          appendTeamChatMessage(repository, {
            at: Date.now(),
            kind: "coco",
            senderId: COCO_CAPTAIN_ID,
            senderNameSnapshot: cocoName(),
            mentions: [{ memberId: senderId, name: senderName }],
            text: `@${senderName} ${resolved.approved ? "Approved" : "Denied"} ${input.toolName}${resolved.reason ? ` — ${clipText(resolved.reason, 280)}` : ""}`,
            workId: work.id,
            eventId: answerEvent.event.id,
          });
          deps.onChanged?.();
          return resolved.approved;
        }
        const escalate = (): false => { askApproval(input.toolName, input.arguments, `Approval required: ${input.toolName}. ${input.risk?.reason ?? "Review the exact arguments before continuing."}`); return false; };
        if (requiresUserApproval(input) || !valid()) return escalate();
        let result: { reason?: unknown } | undefined;
        try {
          result = await deps.engine().ask(work.id, { question: toolApprovalQuestion(input, latest?.objective ?? work.objective), options: [...TOOL_APPROVAL_OPTIONS], allowCustom: false, sessionId }, signal) as typeof result;
        } catch {
          if (signal.aborted) return false;
          return escalate();
        }
        if (!valid() || latest?.revision !== repository.get<CocoWork>("work", work.id)?.revision) { decide("Requirements changed while reviewing a tool approval. Review the latest plan."); return false; }
        const verdict = parseToolApproval(result);
        repository.put("supervision", { id: randomUUID(), at: Date.now(), workId: work.id, revision: latest?.revision, sessionId, question: { question: `Tool approval: ${input.toolName}`, options: [...TOOL_APPROVAL_OPTIONS], allowCustom: false }, action: verdict === "needs-user" ? "needs_user" : "answer", answer: verdict === "needs-user" ? null : verdict ? "Approve" : "Deny", reason: typeof result?.reason === "string" ? result.reason.slice(0, 4000) : "No reliable supervisory answer" });
        return verdict === "needs-user" ? escalate() : verdict;
      },
      cocoShell: async input => {
        if (!valid()) throw new Error("CoCo authorization changed");
        const audit = toolAudit;
        if (audit) repository.put("toolInvocation", { ...audit, status: "started" });
        const result = await tools.shell({ ...input, strictShellExclusions: settings.strictShellExclusions === true, signal: input.signal ? AbortSignal.any([signal, input.signal]) : signal }, deniedPaths);
        if (audit) repository.put("toolInvocation", { ...audit, status: result.status, exitCode: result.exitCode });
        return result;
      },
      cocoMcpCall: async (serverId, originalName, args, callSignal, meta) => {
        const runtime = mcpManager.getRuntime(serverId), name = runtime?.tools.find(t => t.name === originalName)?.registryName;
        if (!name || !valid()) throw new Error("MCP authorization changed");
        configuredMcp(name);
        const config = mcpManager.getConfigs().find(s => s.id === serverId && s.enabled);
        if (!config) throw new Error("MCP service is no longer enabled");
        const audit = toolAudit;
        let sent = false;
        try {
          if (!valid()) throw new Error("MCP authorization changed");
          sent = true; if (audit) repository.put("toolInvocation", { ...audit, status: "started" });
          const result = await mcpManager.callTool(serverId, originalName, args, callSignal ? AbortSignal.any([signal, callSignal]) : signal, meta);
          if (audit) repository.put("toolInvocation", { ...audit, status: "finished", returnCode: result.returnCode });
          return result;
        } catch (error) {
          if (audit) repository.put("toolInvocation", { ...audit, status: sent ? "outcome_unknown" : "not_sent" });
          interruption=sent ? "MCP outcome is unknown. Inspect the external system before retrying." : `MCP did not start: ${String(error)}`;
          if(sessionId&&store.isCocoTurnActive(sessionId,access.id))store.cancelTurn(sessionId,"coco_stopped");
          throw error;
        }
      },
    });
    const cancel = (): void => {
      store.clearCocoPrompts(access.id);
      if (sessionId && store.isCocoTurnActive(sessionId, access.id)) store.cancelTurn(sessionId,"coco_stopped");
    };
    const enqueue = (next: CocoWork, _mode: "steer" | "append", message?: string): void => {
      if (!valid() || !sessionId) throw new Error("CoCo session changed");
      const userText = message?.trim() || instruction(next);
      const queued = store.enqueueCocoPrompt({ sessionId, userText, mode: "interrupt" }, access.id);
      repository.put("dispatch", { id: queued.queued.id, at: Date.now(), workId: next.id, revision: next.revision, sessionId, mode: "steer", status: "queued" });
    };
    signal.addEventListener("abort", cancel, { once: true });
    executing.set(work.id, { id: access.id, enqueue });
    const offExhausted = budget.on("exhausted", budgetPause);
    const guardOwner = `coco-execution:${work.id}`;
    hostAdapter().powerGuard.acquire(guardOwner);
    try {
      const existing = work.sessionId ? store.listSessions().find(s => s.id === work.sessionId && !s.archived) : undefined;
      if (existing && existing.workspaceId !== work.workspaceId) throw new Error("Linked session belongs to a different project");
      const linkedSessionId = existing?.id;
      const lifecycle=existing?store.getTurnLifecycle(existing.id):undefined;
      if(work.recovery && stoppedByUser(lifecycle))return {summary:"Paused by you",paused:"This session was stopped or paused by you. Resume it explicitly to continue.",evidence:{}};
      if (existing && ["paused", "cancelled"].includes(existing.status) && !work.resumeSession) throw new Error("The linked session was paused or cancelled. Resume it explicitly before CoCo continues.");
      if (existing && store.isTurnActive(existing.id)) {
        if (approved) throw new Error("Wait for the linked session to finish before replaying the approved operation");
        sessionId = existing.id;
        unsupervise = store.superviseCocoSession(sessionId, access.id);
        attachSession(sessionId);
        executing.set(work.id, { id: access.id, sessionId, enqueue });
        enqueue(work, "steer");
        flushPendingFollowups(work.id);
      } else {
        const executionProviderId = await resolveAvailableProviderId(root, [
          work.providerId,
          assignedTeammate?.providerId,
          settings.providerId,
        ]);
        if (linkedSessionId) {
          const selected = await resolveClient(root, workspace.path, executionProviderId || undefined, { fallbackIfMissing: true });
          await store.setSessionProvider(linkedSessionId, selected.providerId);
        }
        signal.throwIfAborted();
        const replay = approved && linkedSessionId ? store.prepareCocoTool(linkedSessionId, access.id, approved.toolName, approved.arguments) : undefined;
        const advance = work.advancePrompt?.trim() ?? "";
        if (advance) {
          const saved = repository.get<CocoWork>("work", work.id);
          if (saved?.advancePrompt) repository.put("work", { ...saved, advancePrompt: undefined });
        }
        dispatching = true;
        const started = await store.startTurn({ ...(replay ? { suppressUserMessage: true, resumeToolBatch: replay } : {}), ...(linkedSessionId ? { sessionId: linkedSessionId } : {}), workspaceId: work.workspaceId, providerId: executionProviderId, title: work.title, userText: advance && linkedSessionId ? advance : work.recovery && linkedSessionId ? "Continue" : instruction(work), ...(work.recovery?{continuation:"retry" as const}:{}), fullPermissions: true, source: "coco", runMode: work.runMode ?? "agent", ...(work.reasoningEffort ? { reasoningEffort: work.reasoningEffort } : {}), ...(assignedTurnTokenLimit ? { turnTokenLimit: assignedTurnTokenLimit } : {}), composerInfinite: false, cocoExecutionId: access.id });
        dispatching = false;
        sessionId = started.sessionId;
        unsupervise = store.superviseCocoSession(sessionId, access.id);
        executing.set(work.id, { id: access.id, sessionId, enqueue });
        if (signal.aborted) cancel();
        else {
          attachSession(sessionId);
          flushPendingFollowups(work.id);
        }
        repository.put("dispatch", { id: randomUUID(), at: Date.now(), workId: work.id, revision: work.revision, sessionId, mode: existing ? "continue" : "create", status: "started" });
      }
      deadline = Date.now() + 30 * 60000;
      if (cooling()) budgetPause();
      const executionSessionId = sessionId;
      let stoppingSince: number | undefined;
      const stopTurn = (): boolean => {
        cancel();
        if (!store.isCocoTurnActive(executionSessionId, access.id)) return true;
        stoppingSince ??= Date.now();
        return false;
      };
      const waitForExecution = (activeSessionId: string, maxUntilMs?: number): Promise<void> => new Promise((resolve) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let unsubscribe: (() => void) | undefined;
        const finish = (): void => {
          if (settled) return;
          settled = true;
          if (timer !== undefined) clearTimeout(timer);
          if (wakeExecutionWait === finish) wakeExecutionWait = undefined;
          unsubscribe?.();
          signal.removeEventListener("abort", finish);
          resolve();
        };
        wakeExecutionWait = finish;
        unsubscribe = store.onTurnActivity((id) => { if (id === activeSessionId) finish(); });
        const limitMs = maxUntilMs ?? (awaitingUser ? undefined : deadline);
        if (limitMs !== undefined) {
          timer = setTimeout(finish, Math.max(0, limitMs - Date.now()));
        }
        signal.addEventListener("abort", finish);
        if (settled) return;
        if (
          maxUntilMs === undefined &&
          (signal.aborted || (!store.isTurnActive(activeSessionId) && !store.hasCocoPrompts(access.id) && !dispatching))
        ) {
          finish();
        }
      });
      while (store.isTurnActive(executionSessionId) || store.hasCocoPrompts(access.id) || dispatching) {
        if (decision && !store.isCocoTurnActive(executionSessionId, access.id)) break;
        if (!store.isTurnActive(executionSessionId) && store.hasCocoPrompts(access.id)) {
          if (!canStartTurn()) return { summary: cooling() ? "Token budget reached; paused until the budget resets." : "Saved continuation returned to the queue for updated instructions or higher-priority work", deferred: true, ...(cooling() ? { budgetHold: true } : {}), evidence: {} };
          const pending = store.getSessionTail(executionSessionId, { turns: 1 })?.session;
          if (pending && (pending.pendingUserAsk || ["error", "cancelled", "paused"].includes(pending.status))) { decision = "The linked session stopped or is waiting for input. Review its state before continuing."; break; }
        }
        if (!awaitingUser && Date.now() > deadline) { interruption = "The execution turn exceeded its time limit. Inspect progress and recover the saved session."; if (stopTurn()) break; }
        if (signal.aborted) { if (stopTurn()) break; }
        if (!valid()) { decision = "CoCo authorization or service configuration changed. Review before continuing."; if (stopTurn()) break; }
        if (stoppingSince !== undefined) {
          const graceDeadline = stoppingSince + CANCEL_GRACE_MS;
          if (Date.now() >= graceDeadline) break;
          await waitForExecution(executionSessionId, graceDeadline);
          continue;
        }
        await waitForExecution(executionSessionId);
      }
      signal.throwIfAborted();
      const session = store.getSessionTail(sessionId, { turns: 1 });
      if (!session) throw new Error("Execution session disappeared");
      const status = store.listSessions().find(s => s.id === sessionId)?.status;
      const ended=store.getTurnLifecycle(sessionId);
      if (!decision && (budgetPaused || pausedForBudget(ended) || (cooling() && status === "paused"))) {
        return { summary: "Token budget reached; paused until the budget resets.", deferred: true, budgetHold: true, evidence: session };
      }
      if(!decision && stoppedByUser(ended))return {summary:"Paused by you",paused:"The task session was stopped or paused by you. CoCo will wait for an explicit resume.",evidence:session};
      if (!decision && ["error", "cancelled", "paused", "running"].includes(status ?? "")) interruption ||= ended?.error || session.session.progressText || "The task session was interrupted before completion.";
      return { summary: decision || interruption || "Turn finished; awaiting independent verification", ...(decision ? { waiting: decision, ...(decisionPrompt ? { decisionPrompt } : {}) } : interruption ? { interrupted:interruption } : {}), evidence: session };
    } finally { pendingFollowups.delete(work.id); if (sessionId) deps.projectLocks?.releaseBySession(sessionId); hostAdapter().powerGuard.release(guardOwner); offExhausted(); signal.removeEventListener("abort", cancel); unsupervise?.(); store.clearCocoPrompts(access.id); executing.delete(work.id); access.release(); }
  };
  return { execute, followup };
}
