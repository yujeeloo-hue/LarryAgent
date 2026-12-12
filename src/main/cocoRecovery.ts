import type { CocoPorts } from "../coco/engine.js";
import { scheduleAuthorizes } from "../coco/scope.js";
import { abnormalInterruption, stoppedByUser } from "../coco/status.js";
import { isGlobalCocoWorkspace } from "../coco/teammates.js";
import type { CocoSchedule } from "../coco/types.js";
import type { CocoServiceDeps } from "./cocoServiceDeps.js";

export function createCocoRecover(deps: CocoServiceDeps, ports: Pick<CocoPorts, "model">): NonNullable<CocoPorts["recover"]> {
  const { store, repository } = deps;
  const { model } = ports;
  const recover: NonNullable<CocoPorts["recover"]> = async (work,settings,signal,usage) => {
    if(!work.sessionId)return {action:"needs_user",summary:"The interrupted task has no saved execution session."};
    const current=deps.context(settings), session=store.getSessionTail(work.sessionId,{turns:3})?.session;
    const inScope = isGlobalCocoWorkspace(work.workspaceId) || current.workspaces.some(w=>w.id===work.workspaceId);
    if(!session || !inScope || session.workspaceId!==work.workspaceId) return {action:"needs_user",summary:"The execution session or its project is unavailable. Review the task before continuing."};
    for(const id of work.scheduleIds){const schedule=repository.get<CocoSchedule>("schedule",id);if(!scheduleAuthorizes(schedule, work.workspaceId))return {action:"wait",summary:"A source scheduled task was paused, removed or restricted. This task remains paused."};}
    const lifecycle=store.getTurnLifecycle(work.sessionId);
    if(lifecycle && stoppedByUser(lifecycle)) return {action:"wait",summary:"This session was stopped or paused by you. CoCo will wait for an explicit resume.",turnId:lifecycle.turnId};
    if(!lifecycle)return {action:"needs_user",summary:"The previous session has no reliable interruption record. Review it before resuming."};
    if(store.isTurnActive(work.sessionId))return {action:"wait",observeActiveTurn:true,summary:"The session is already being followed by an active turn. CoCo will check its results when the turn finishes.",turnId:lifecycle.turnId};
    if(lifecycle.state==="completed" && session.status==="idle" && !session.pendingUserAsk)return {action:"verify",summary:"The linked session completed a new turn; checking its results.",turnId:lifecycle.turnId,uncertainEffects:false};
    const latestAssistantAt = session.messages.reduce(
      (max, message) => message.role === "assistant" ? Math.max(max, message.createdAt) : max,
      0,
    );
    const audits = repository.list<{workId:string;turnId?:string;at:number;status:string;toolName:string}>("toolInvocation").filter(a => {
      if (a.workId !== work.id) return false;
      if (a.turnId ? a.turnId !== lifecycle.turnId : a.at < lifecycle.startedAt) return false;
      if (["admitted", "started", "outcome_unknown"].includes(a.status)) return true;
      if (["timeout", "cancelled"].includes(a.status)) return latestAssistantAt <= a.at;
      return false;
    });
    const uncertainEffects=lifecycle.pendingEffects.length>0 || audits.length>0;
    if (uncertainEffects) return { action: "needs_user", summary: "The interrupted operation may already have taken effect. Review it before continuing.", turnId: lifecycle.turnId, uncertainEffects: true };
    if (abnormalInterruption(lifecycle)) {
      store.normalizeInterruptedTurn(work.sessionId);
      return { action: "resume", summary: "The session was interrupted. Continuing it.", turnId: lifecycle.turnId, uncertainEffects: false };
    }
    signal.throwIfAborted();
    const result=await model("recover",{work,interruption:lifecycle,uncertainEffects,toolAudits:audits},signal,usage,work.providerId||settings.providerId,`recover:${work.id}:${lifecycle.turnId}`) as {action?:unknown;summary?:unknown};
    if(!["resume","verify","needs_user"].includes(String(result?.action)) || typeof result?.summary!=="string" || !result.summary.trim())throw new Error("Recovery did not produce a reliable continuation decision");
    const now=store.getTurnLifecycle(work.sessionId);
    if(now?.turnId!==lifecycle.turnId || stoppedByUser(now))return {action:"wait",summary:"The session changed while recovery was being checked. Your current session state is preserved.",turnId:now?.turnId};
    if(result.action==="resume")store.normalizeInterruptedTurn(work.sessionId);
    return {action:result.action as "resume"|"verify"|"needs_user",summary:result.summary.slice(0,12000),turnId:lifecycle.turnId,uncertainEffects};
  };
  return recover;
}
