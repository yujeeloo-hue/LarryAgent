import type { CocoContext, CocoPorts } from "../coco/engine.js";
import { inCocoScope, sameExecutionAuthority, schedulesCover } from "../coco/scope.js";
import { isGlobalCocoWorkspace } from "../coco/teammates.js";
import type { CocoSchedule, CocoWork, CocoWorkResult } from "../coco/types.js";
import { checkScheduleRunBrief } from "../coco/validation.js";
import { getCocoPrompt } from "../settings/promptDefaults.js";
import { runCocoBackground } from "./cocoBackground.js";
import { createCocoContextReader, type CocoContextReadArgs } from "./cocoContextReader.js";
import { resolveCocoInternalWorkspace } from "./cocoHome.js";
import { meteredStream } from "./cocoMetering.js";
import { buildVerifyInput } from "./cocoVerifyInput.js";
import { COCO_HOME_WORKSPACE_ID } from "../workspace/types.js";
import type { CocoServiceDeps } from "./cocoServiceDeps.js";

export function createCocoModel(deps: CocoServiceDeps): CocoPorts["model"] {
  const { root, store, repository } = deps;
  const model = async (purpose: string, input: unknown, signal: AbortSignal, usage: (tokens: number, estimated: boolean, id: string) => void, providerId: string, operationId?: string, extraCheck?: (result: unknown) => void): Promise<unknown> => {
    if (!deps.engine().ownsExecution()) throw new Error("CoCo execution ownership changed");
    const settings = deps.engine().settings();
    const rawAllowed = (input as {context?:CocoContext}).context ?? deps.context(settings);
    const allowed: CocoContext = { ...rawAllowed, workspaces: [...rawAllowed.workspaces], sessions: [...rawAllowed.sessions] };
    const scopedWork=(input as {work?:CocoWork}).work;
    if (scopedWork && ["recover","verify"].includes(purpose)) {
      const schedules = scopedWork.scheduleIds.map(id => repository.get<CocoSchedule>("schedule", id));
      const authorized = store.listWorkspaces()
        .filter(workspace => inCocoScope(settings, workspace.id) && schedulesCover(schedules, workspace.id))
        .map(workspace => ({ id: workspace.id, name: workspace.name, path: workspace.path }));
      if (isGlobalCocoWorkspace(scopedWork.workspaceId)) {
        const own = resolveCocoInternalWorkspace(root, store.database, scopedWork.workspaceId);
        allowed.workspaces = own ? [own, ...authorized] : authorized;
      } else {
        const own = authorized.find(workspace => workspace.id === scopedWork.workspaceId);
        const others = authorized.filter(workspace => workspace.id !== scopedWork.workspaceId);
        allowed.workspaces = own ? [own, ...others] : authorized;
      }
      allowed.sessions = allowed.sessions.filter(session =>
        session.workspaceId === scopedWork.workspaceId || session.id === scopedWork.sessionId || session.id === scopedWork.observeSessionId,
      );
    }
    const sessionId = scopedWork?.sessionId ?? scopedWork?.observeSessionId;
    const review = (purpose === "verify" || purpose === "recover") && scopedWork
      ? buildVerifyInput(scopedWork, sessionId ? store.getSession(sessionId)?.messages : undefined, repository.forWork<CocoWorkResult>("workResult", scopedWork.id).filter(result => result.revision === scopedWork.revision))
      : undefined;
    const checkScheduleBrief = purpose === "plan" && Boolean((input as { schedule?: unknown }).schedule);
    const check = checkScheduleBrief || extraCheck
      ? (value: Record<string, unknown>): void => {
          if (checkScheduleBrief) checkScheduleRunBrief(value);
          extraCheck?.(value);
        }
      : undefined;
    return runCocoBackground({root,store,repository,purpose,input:review === undefined ? input : { review },...(review === undefined ? {} : { userText: review, workId: scopedWork!.id }),signal,providerId,operationId,stream:meteredStream(signal,usage),
      prompt:getCocoPrompt(purpose === "plan" || purpose === "verify" || purpose === "decide" || purpose === "recover" ? purpose : "report"),
      ...(check ? { check } : {}),
      valid:()=>deps.alive() && deps.engine().ownsExecution() && sameExecutionAuthority(settings, deps.engine().settings()),
      workspaceId:(input as {preferredWorkspaceId?:string}).preferredWorkspaceId ?? (input as {work?:CocoWork;reference?:CocoWork}).work?.workspaceId ?? (input as {reference?:CocoWork}).reference?.workspaceId ?? allowed?.workspaces[0]?.id ?? deps.context(settings).workspaces[0]?.id ?? COCO_HOME_WORKSPACE_ID,
      ...(["plan","recover","verify"].includes(purpose)?{readContext:async(args: CocoContextReadArgs)=>{
        try { return await createCocoContextReader({ store, repository, allowed: () => allowed, valid: () => deps.alive() && !signal.aborted })(args); }
        catch(error) {
          signal.throwIfAborted(); if(!deps.alive() || !deps.engine().ownsExecution())throw error;
          return {error:error instanceof Error?error.message:String(error),guidance:"Correct this read using the authorized project IDs and paths. A failed read does not revoke Full permissions."};
        }
      }}:{})
    });
  };
  return model;
}
