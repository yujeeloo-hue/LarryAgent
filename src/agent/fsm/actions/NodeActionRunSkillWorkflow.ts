import type { JsonObject } from "../../../session/types.js";
import { validateBlackboardKey } from "../blackboardKeys.js";
import { FSMConfigError } from "../FSMConfigError.js";
import type { FsmParamsSchema } from "../paramsSchema.js";
import type { NodeActionExecArgs, NodeActionExecResult, TurnContext } from "../types.js";
import { NodeActionStubBase, stringParam } from "./NodeActionStubBase.js";

export function validateNodeActionRunSkillWorkflowParams(
  params: Readonly<Record<string, unknown>>,
  label: string,
): void {
  const skill = typeof params.skill === "string" ? params.skill.trim() : "";
  if (!skill) {
    throw new FSMConfigError(
      "INVALID_ACTION_PARAMS",
      `${label}: "skill" is required.`,
    );
  }
  const prefix =
    typeof params.outputPrefix === "string" && params.outputPrefix.trim()
      ? params.outputPrefix.trim()
      : "workflow";
  const prefixErr = validateBlackboardKey(prefix, label);
  if (prefixErr) {
    throw new FSMConfigError("INVALID_ACTION_PARAMS", prefixErr);
  }
  if (
    params.inputs !== undefined &&
    (params.inputs === null ||
      typeof params.inputs !== "object" ||
      Array.isArray(params.inputs))
  ) {
    throw new FSMConfigError(
      "INVALID_ACTION_PARAMS",
      `${label}: "inputs" must be an object.`,
    );
  }
  if (
    params.inputFromBlackboard !== undefined &&
    (params.inputFromBlackboard === null ||
      typeof params.inputFromBlackboard !== "object" ||
      Array.isArray(params.inputFromBlackboard))
  ) {
    throw new FSMConfigError(
      "INVALID_ACTION_PARAMS",
      `${label}: "inputFromBlackboard" must be an object mapping inputKey -> blackboardKey.`,
    );
  }
}

export const NodeActionRunSkillWorkflowSchema: FsmParamsSchema = {
  type: "object",
  title: "Run skill workflow",
  description:
    "Execute a deterministic sandboxed TypeScript workflow bundled inside a skill (workflows/<id>.ts) without an LLM round. Writes structured output fields to turnContext under outputPrefix (default 'workflow') for Compare + RouteTo branching.",
  "x-llmDescription":
    "Run a deterministic skill workflow (no LLM round): skill (required), workflow (optional when only one), inputs (static JSON object), inputFromBlackboard (map inputKey -> turnContext key), outputPrefix (default 'workflow'), onError halt | continue (default continue). Writes turnContext['<prefix>.ok'], '<prefix>.output', '<prefix>.errorCode', plus flattened top-level primitive fields such as '<prefix>.fastPath'.",
  details: `Executes a deterministic sandboxed TypeScript workflow bundled inside a skill (workflows/<id>.ts) without spending an LLM round. Every inner tool call runs through the turn's real permission gate, Shell Safe Mode, hooks, and tool statistics.

Static inputs are merged with optional values read from turnContext via inputFromBlackboard (mapping inputKey to blackboard key). Results are written to turnContext under outputPrefix (default "workflow"): <prefix>.ok, <prefix>.output, <prefix>.durationMs, plus flattened top-level primitive output fields (such as <prefix>.fastPath) so Compare + RouteTo can fast-exit to end or route into a fallback LLM node.

With onError="continue" (default), workflow errors write <prefix>.ok=false, <prefix>.errorCode, <prefix>.errorMessage, and <prefix>.completedSteps so downstream edges can fall back to an LLM node. Cancellation always halts. Without a host capability (stub/preview runs), skips quietly.`,
  additionalProperties: false,
  required: ["skill"],
  properties: {
    skill: {
      type: "string",
      minLength: 1,
      title: "Skill",
      description: "Skill name or id containing workflows/<id>.ts.",
      "x-ui": "text",
    },
    workflow: {
      type: "string",
      title: "Workflow id",
      description: "Optional workflow id under workflows/. Omit if the skill has only one workflow.",
      "x-ui": "text",
    },
    inputs: {
      type: "object",
      title: "Static inputs",
      description: "Static JSON object passed as ctx.input.",
    },
    inputFromBlackboard: {
      type: "object",
      title: "Inputs from blackboard",
      description: "Map of { inputKey: turnContextKey } merged on top of static inputs.",
    },
    outputPrefix: {
      type: "string",
      default: "workflow",
      title: "Output prefix",
      description: "Blackboard prefix for workflow results (e.g. 'preflight' -> preflight.ok, preflight.fastPath).",
      "x-ui": "text",
    },
    onError: {
      type: "string",
      enum: ["halt", "continue"],
      default: "continue",
      title: "On error",
      description: "continue: write <prefix>.ok=false and let Compare/RouteTo branch to LLM fallback. halt: stop the graph immediately.",
      "x-ui": "select",
      "x-enumLabels": {
        continue: "Continue graph",
        halt: "Halt turn",
      },
    },
  },
};

export class NodeActionRunSkillWorkflow extends NodeActionStubBase {
  readonly type = "NodeActionRunSkillWorkflow";

  async Exec(args: NodeActionExecArgs): Promise<NodeActionExecResult> {
    const host = args.host;
    const prefix = stringParam(this.params, "outputPrefix")?.trim() || "workflow";

    if (!host?.runSkillWorkflow) {
      return {
        status: "continue",
        nodeContextPatch: { workflowSkipped: true },
        turnContextPatch: { [`${prefix}.skipped`]: true },
      };
    }

    const skill = stringParam(this.params, "skill")?.trim() ?? "";
    if (!skill) {
      return {
        status: "halt",
        errorMessage: 'NodeActionRunSkillWorkflow requires "skill".',
      };
    }
    const workflow = stringParam(this.params, "workflow")?.trim() || undefined;
    const haltOnError = stringParam(this.params, "onError", "continue") === "halt";

    const inputs: JsonObject = {};
    if (
      this.params.inputs &&
      typeof this.params.inputs === "object" &&
      !Array.isArray(this.params.inputs)
    ) {
      Object.assign(inputs, this.params.inputs as JsonObject);
    }
    if (
      this.params.inputFromBlackboard &&
      typeof this.params.inputFromBlackboard === "object" &&
      !Array.isArray(this.params.inputFromBlackboard)
    ) {
      for (const [inputKey, bbKey] of Object.entries(
        this.params.inputFromBlackboard as Record<string, unknown>,
      )) {
        if (typeof bbKey !== "string" || !bbKey.trim()) continue;
        const val = args.turnContext[bbKey];
        if (val !== undefined) {
          inputs[inputKey] = val as JsonObject[string];
        }
      }
    }

    host.emitProgress(
      `Running skill workflow: ${workflow ? `${skill}/${workflow}` : skill}…`,
    );

    const result = await host.runSkillWorkflow({
      skill,
      ...(workflow ? { workflow } : {}),
      inputs,
      ...(host.signal ? { signal: host.signal } : {}),
    });

    const turnPatch: TurnContext = {
      [`${prefix}.ok`]: result.ok,
      [`${prefix}.durationMs`]: result.durationMs,
    };

    if (result.ok) {
      turnPatch[`${prefix}.output`] = result.output;
      if (
        result.output &&
        typeof result.output === "object" &&
        !Array.isArray(result.output)
      ) {
        for (const [k, v] of Object.entries(result.output as Record<string, unknown>)) {
          if (
            typeof v === "string" ||
            typeof v === "number" ||
            typeof v === "boolean"
          ) {
            const flatKey = `${prefix}.${k}`;
            if (!validateBlackboardKey(flatKey, this.type)) {
              turnPatch[flatKey] = v;
            }
          }
        }
      }
      return {
        status: "continue",
        turnContextPatch: turnPatch,
        nodeContextPatch: {
          workflowRan: true,
          workflowOk: true,
          workflowOutput: result.output,
        },
      };
    }

    turnPatch[`${prefix}.errorCode`] = result.errorCode;
    turnPatch[`${prefix}.errorMessage`] = result.errorMessage;
    turnPatch[`${prefix}.completedSteps`] = result.completedSteps;
    if (result.failedStep) {
      turnPatch[`${prefix}.failedStep`] = result.failedStep;
    }

    const nodePatch = {
      workflowRan: true,
      workflowOk: false,
      workflowErrorCode: result.errorCode,
      workflowErrorMessage: result.errorMessage,
    };

    if (result.errorCode === "CANCELLED" || haltOnError) {
      return {
        status: "halt",
        errorMessage: `Skill workflow "${skill}" failed (${result.errorCode}): ${result.errorMessage}`,
        turnContextPatch: turnPatch,
        nodeContextPatch: nodePatch,
      };
    }

    return {
      status: "continue",
      turnContextPatch: turnPatch,
      nodeContextPatch: nodePatch,
    };
  }
}
