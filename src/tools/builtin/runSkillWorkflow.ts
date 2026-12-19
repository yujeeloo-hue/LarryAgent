import { runSkillWorkflow } from "../../skillWorkflows/index.js";
import { resolveSkillRef } from "../../skills/toolHelpers.js";
import { ToolReturnCode } from "../../session/returnCodes.js";
import type { JsonObject } from "../../session/types.js";
import { abortIfSignaled, failureResult, textResult } from "../pathUtil.js";
import {
  SKILL_WORKFLOW_RECEIPT_KIND,
  type ToolDefinition,
  type ToolHandler,
} from "../types.js";

export const runSkillWorkflowDefinition: ToolDefinition = {
  name: "run_skill_workflow",
  description:
    "Execute a deterministic TypeScript workflow bundled inside a skill (workflows/<id>.ts) in an isolated sandbox. Each inner tool call enforces the session's real permissions, Shell Safe Mode, and hooks. Returns structured output on success, or completedSteps + failedStep + lastToolCall on failure so you can resume manually from SKILL.md without repeating completed side effects.",
  parameters: {
    type: "object",
    properties: {
      skill: {
        type: "string",
        description: "Skill name or id containing the workflow.",
      },
      workflow: {
        type: "string",
        description: "Workflow id (filename stem under workflows/). Optional when the skill has only one workflow.",
      },
      inputs: {
        type: "object",
        description: "Input arguments object validated against the workflow's meta.inputSchema.",
      },
    },
    required: ["skill"],
    additionalProperties: false,
  },
  defaultPermissionLevel: 0,
};

export const runSkillWorkflowHandler: ToolHandler = async (args, context) => {
  const aborted = abortIfSignaled(context.signal);
  if (aborted) return aborted;

  const skillRef = typeof args.skill === "string" ? args.skill.trim() : "";
  if (!skillRef) {
    return failureResult(
      'Invalid arguments: "skill" is required.',
      ToolReturnCode.InvalidArguments,
    );
  }

  const workflowId =
    typeof args.workflow === "string" && args.workflow.trim()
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
      "Skill workflow execution is unavailable in this host context (no tool bridge).",
      ToolReturnCode.GenericFailure,
    );
  }

  const result = await runSkillWorkflow({
    skill: resolved.record,
    ...(workflowId ? { workflowId } : {}),
    inputs,
    workspacePath: context.workspacePath,
    executeTool: context.invokeTool,
    ...(context.signal ? { signal: context.signal } : {}),
    onStep: (event) => {
      context.emitLive?.("skill_workflow_step", {
        skill: event.skill,
        workflow: event.workflow,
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
          kind: SKILL_WORKFLOW_RECEIPT_KIND,
          skillId: resolved.record.id,
          skillName: resolved.record.name,
          revision: resolved.record.revision,
          workflowId: result.workflow,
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
        : result.errorCode === "WORKFLOW_NOT_FOUND"
          ? ToolReturnCode.NotFound
          : result.errorCode === "INVALID_INPUT"
            ? ToolReturnCode.InvalidArguments
            : ToolReturnCode.GenericFailure;

  const wfVerdict =
    result.errorCode === "CANCELLED" || result.errorCode === "TIMEOUT"
      ? "excluded"
      : "misled";
  const wfDiagnosis = [
    result.failedStep ? `workflow step "${result.failedStep}" failed` : "workflow failed",
    result.errorMessage,
  ]
    .filter(Boolean)
    .join(": ")
    .slice(0, 300);
  const receipt = buildReceipt(wfVerdict, wfVerdict === "misled" ? wfDiagnosis : undefined);

  const payload = {
    ...result,
    hint: "Follow SKILL.md manually from failedStep without repeating completedSteps that already produced side effects.",
  };

  return {
    ...textResult(JSON.stringify(payload, null, 2), returnCode),
    ...(receipt ? { receipt } : {}),
  };
};
