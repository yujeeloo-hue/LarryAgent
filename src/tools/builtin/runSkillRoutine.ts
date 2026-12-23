import { runSkillRoutine } from "../../skillRoutines/index.js";
import { resolveSkillRef } from "../../skills/toolHelpers.js";
import { ToolReturnCode } from "../../session/returnCodes.js";
import type { JsonObject } from "../../session/types.js";
import { abortIfSignaled, failureResult, textResult } from "../pathUtil.js";
import {
  SKILL_ROUTINE_RECEIPT_KIND,
  type ToolDefinition,
  type ToolHandler,
} from "../types.js";

export const runSkillRoutineDefinition: ToolDefinition = {
  name: "run_skill_routine",
  description:
    "Execute a deterministic TypeScript routine bundled inside a skill (routines/<id>.ts) in an isolated sandbox. Each inner tool call enforces the session's real permissions, Shell Safe Mode, and hooks. Returns structured output on success, or completedSteps + failedStep + lastToolCall on failure so you can resume manually from SKILL.md without repeating completed side effects.",
  parameters: {
    type: "object",
    properties: {
      skill: {
        type: "string",
        description: "Skill name or id containing the routine.",
      },
      routine: {
        type: "string",
        description: "Routine id (filename stem under routines/). Optional when the skill has only one routine.",
      },
      inputs: {
        type: "object",
        description: "Input arguments object validated against the routine's meta.inputSchema.",
      },
    },
    required: ["skill"],
    additionalProperties: false,
  },
  defaultPermissionLevel: 0,
};

export const runSkillRoutineHandler: ToolHandler = async (args, context) => {
  const aborted = abortIfSignaled(context.signal);
  if (aborted) return aborted;

  const skillRef = typeof args.skill === "string" ? args.skill.trim() : "";
  if (!skillRef) {
    return failureResult(
      'Invalid arguments: "skill" is required.',
      ToolReturnCode.InvalidArguments,
    );
  }

  const routineId =
    typeof args.routine === "string" && args.routine.trim()
      ? args.routine.trim()
      : typeof args.workflow === "string" && args.workflow.trim()
        ? args.workflow.trim()
        : undefined;

  if (
    args.inputs !== undefined &&
    (args.inputs === null || typeof args.inputs !== "object" || Array.isArray(args.inputs))
  ) {
    return failureResult(
      'Invalid arguments: "inputs" must be a JSON object.',
      ToolReturnCode.InvalidArguments,
    );
  }
  const inputs = (args.inputs ?? {}) as JsonObject;

  const resolved = resolveSkillRef(skillRef);
  if (!resolved.ok) {
    const code =
      resolved.returnCodeHint === "not_found"
        ? ToolReturnCode.NotFound
        : ToolReturnCode.InvalidArguments;
    return failureResult(resolved.message, code);
  }

  if (!context.invokeTool) {
    return failureResult(
      "Skill routine execution is unavailable in this host context (no tool bridge).",
      ToolReturnCode.GenericFailure,
    );
  }

  const result = await runSkillRoutine({
    skill: resolved.record,
    ...(routineId ? { routineId } : {}),
    inputs,
    workspacePath: context.workspacePath,
    executeTool: context.invokeTool,
    ...(context.signal ? { signal: context.signal } : {}),
    onStep: (event) => {
      context.emitLive?.("skill_routine_step", {
        skill: event.skill,
        routine: event.routine,
        step: event.step,
        status: event.status,
        completedCount: event.completedCount,
      });
    },
  });

  const buildReceipt = (
    verdict: "helped" | "misled" | "excluded",
    diagnosis?: string,
  ) =>
    context.subagentTurn === true
      ? undefined
      : {
          kind: SKILL_ROUTINE_RECEIPT_KIND,
          skillId: resolved.record.id,
          skillName: resolved.record.name,
          revision: resolved.record.revision,
          routineId: result.routine,
          verdict,
          ...(diagnosis ? { diagnosis } : {}),
        };

  if (result.ok) {
    const receipt = buildReceipt("helped");
    return {
      ...textResult(JSON.stringify(result, null, 2), ToolReturnCode.Success),
      ...(receipt ? { receipt } : {}),
    };
  }

  const returnCode =
    result.errorCode === "CANCELLED"
      ? ToolReturnCode.Cancelled
      : result.errorCode === "TIMEOUT"
        ? ToolReturnCode.Timeout
        : result.errorCode === "ROUTINE_NOT_FOUND"
          ? ToolReturnCode.NotFound
          : result.errorCode === "INVALID_INPUT"
            ? ToolReturnCode.InvalidArguments
            : ToolReturnCode.GenericFailure;

  const rtVerdict =
    result.errorCode === "CANCELLED" || result.errorCode === "TIMEOUT"
      ? "excluded"
      : "misled";
  const rtDiagnosis = [
    result.failedStep ? `routine step "${result.failedStep}" failed` : "routine failed",
    result.errorMessage,
  ]
    .filter(Boolean)
    .join(": ")
    .slice(0, 300);
  const receipt = buildReceipt(rtVerdict, rtVerdict === "misled" ? rtDiagnosis : undefined);

  const payload = {
    ...result,
    hint: "Follow SKILL.md manually from failedStep without repeating completedSteps that already produced side effects.",
  };

  return {
    ...textResult(JSON.stringify(payload, null, 2), returnCode),
    ...(receipt ? { receipt } : {}),
  };
};
