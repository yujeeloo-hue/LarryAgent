
import type { JsonObject, PlanStep, ToolCallPart } from "../../session/types.js";
import type { RoleContext } from "../roles/types.js";
import type { PlanFacade } from "../roles/PlanFacade.js";
import type { StepFsmPatch, StepFsmSnapshot, StepPhase } from "./graphState.js";
import { buildStepClaimGroups } from "./verifyStepCommit.js";

export type { StepClaimGroup } from "./verifyStepCommit.js";

export function syncStepFieldsFromPlan(
  plan: PlanFacade,
): StepFsmPatch {
  const step = plan.currentStep();
  return {
    stepPhase: (step ? "working" : "idle") as StepPhase,
    currentStepId: step?.id ?? null,
    pendingVerifyStepIds: [],
    verifyResult: null,
  };
}

function unwrapToolCall(call: ToolCallPart): {
  id: string;
  name: string;
  arguments: JsonObject;
} {
  if (call.name === "tool_call") {
    const bridgedName =
      typeof call.arguments.name === "string" ? call.arguments.name.trim() : "";
    const bridgedArgs = call.arguments.arguments;
    if (
      bridgedName &&
      bridgedArgs &&
      typeof bridgedArgs === "object" &&
      !Array.isArray(bridgedArgs)
    ) {
      return {
        id: call.id,
        name: bridgedName,
        arguments: bridgedArgs as JsonObject,
      };
    }
  }
  return { id: call.id, name: call.name, arguments: call.arguments };
}

function findCompletedStepIdsClaimedInUpdatePlan(
  toolCalls: ToolCallPart[],
  planSteps: PlanStep[] | null | undefined,
  failedToolCallIds?: ReadonlySet<string>,
): string[] {
  if (!planSteps?.length) return [];

  const claimed = new Set<string>();
  for (const rawCall of toolCalls) {
    if (failedToolCallIds?.has(rawCall.id)) continue;
    const call = unwrapToolCall(rawCall);
    if (call.name !== "update_plan") continue;
    const rawSteps = call.arguments.steps;
    if (!Array.isArray(rawSteps)) continue;
    for (const raw of rawSteps) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const entry = raw as JsonObject;
      if (entry.status !== "completed") continue;
      const id =
        typeof entry.id === "string" && entry.id.trim() ? entry.id.trim() : "";
      if (!id) continue;
      const step = planSteps.find((s) => s.id === id);
      if (step?.status === "completed") claimed.add(id);
    }
  }

  return planSteps.filter((s) => claimed.has(s.id)).map((s) => s.id);
}

export function detectExecutorStepClaim(
  state: Pick<StepFsmSnapshot, "activeRole">,
  ctx: RoleContext,
  toolCalls: ToolCallPart[],
  failedToolCallIds?: ReadonlySet<string>,
): StepFsmPatch | null {
  if (state.activeRole !== "executor") {
    return null;
  }
  const effective = toolCalls
    .filter((c) => !failedToolCallIds?.has(c.id))
    .map(unwrapToolCall);
  if (effective.some((c) => c.name === "complete_plan")) {
    return null;
  }
  if (effective.some((c) => c.name === "report_step_blocked")) {
    return {
      stepPhase: "idle" as StepPhase,
      pendingVerifyStepIds: [],
      verifyResult: null,
    };
  }

  if (!effective.some((c) => c.name === "update_plan")) return null;

  const plan = ctx.plan.get();
  const completedIds = findCompletedStepIdsClaimedInUpdatePlan(
    toolCalls,
    plan?.steps ?? null,
    failedToolCallIds,
  );
  if (!completedIds.length) return null;

  const groups = buildStepClaimGroups(completedIds, plan?.steps ?? []);
  if (!groups.length) return null;

  const active = groups[0];
  if (!active?.stepIds.length) return null;

  return {
    stepPhase: "awaiting_verify" as StepPhase,
    pendingVerifyStepIds: active.stepIds,
    verifyResult: null,
  };
}
