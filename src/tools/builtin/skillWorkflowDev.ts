import {
  checkSkillWorkflow,
  dryRunSkillWorkflow,
  listSkillWorkflows,
  renderToolSdkSlice,
  runSkillWorkflowTests,
  type WorkflowMockRule,
} from "../../skillWorkflows/index.js";
import { resolveSkillRef } from "../../skills/toolHelpers.js";
import { ToolReturnCode } from "../../session/returnCodes.js";
import type { JsonObject } from "../../session/types.js";
import { abortIfSignaled, failureResult, textResult } from "../pathUtil.js";
import type { ToolDefinition, ToolHandler } from "../types.js";

export const skillWorkflowDevDefinition: ToolDefinition = {
  name: "skill_workflow_dev",
  description:
    "Authoring, static TypeScript typechecking, and mock sandbox debugging for deterministic skill workflows (workflows/<id>.ts). Operations: sdk (get runtime.d.ts + filtered tools.d.ts), list (list workflows in a skill), check (compile and typecheck via bundled tsc), dry_run (execute in QuickJS sandbox with mock tool responses and return trace + unused mocks), test (run workflows/<id>.test.json regression suite).",
  parameters: {
    type: "object",
    properties: {
      operation: {
        type: "string",
        enum: ["sdk", "list", "check", "dry_run", "test"],
        description: "Development operation to execute.",
      },
      skill: {
        type: "string",
        description: "Skill name or id (required for list, check, dry_run, test).",
      },
      workflow: {
        type: "string",
        description: "Workflow id under workflows/<id>.ts (optional when the skill has only one workflow).",
      },
      tools: {
        type: "array",
        items: { type: "string" },
        description: "sdk only: optional list of tool names to include in tools.d.ts.",
      },
      inputs: {
        type: "object",
        description: "dry_run only: input object passed to the workflow.",
      },
      workspace_path: {
        type: "string",
        description: "dry_run only: override ctx.workspacePath.",
      },
      mocks: {
        type: "array",
        description: "dry_run only: mock tool responses [{ tool, matchArgs?, returnCode?, text?, data?, once? }].",
        items: {
          type: "object",
          properties: {
            tool: { type: "string" },
            matchArgs: { type: "object" },
            returnCode: { type: "integer" },
            text: { type: "string" },
            data: {},
            once: { type: "boolean" },
          },
          required: ["tool"],
          additionalProperties: false,
        },
      },
    },
    required: ["operation"],
    additionalProperties: false,
  },
  defaultPermissionLevel: 1,
};

export const skillWorkflowDevHandler: ToolHandler = async (args, context) => {
  const aborted = abortIfSignaled(context.signal);
  if (aborted) return aborted;

  const operation = typeof args.operation === "string" ? args.operation.trim() : "";
  if (!operation) {
    return failureResult(
      'Invalid arguments: "operation" is required.',
      ToolReturnCode.InvalidArguments,
    );
  }

  if (operation === "sdk") {
    const toolNames = Array.isArray(args.tools)
      ? args.tools.filter((v): v is string => typeof v === "string")
      : undefined;
    const slice = renderToolSdkSlice(toolNames);
    return textResult(JSON.stringify(slice, null, 2), ToolReturnCode.Success);
  }

  const skillRef = typeof args.skill === "string" ? args.skill.trim() : "";
  if (!skillRef) {
    return failureResult(
      `Invalid arguments: "skill" is required for operation "${operation}".`,
      ToolReturnCode.InvalidArguments,
    );
  }
  const resolved = resolveSkillRef(skillRef);
  if (!resolved.ok) {
    const code =
      resolved.returnCodeHint === "not_found"
        ? ToolReturnCode.NotFound
        : ToolReturnCode.InvalidArguments;
    return failureResult(resolved.message, code);
  }

  const workflowId =
    typeof args.workflow === "string" && args.workflow.trim()
      ? args.workflow.trim()
      : undefined;

  if (operation === "list") {
    const entries = await listSkillWorkflows(resolved.record);
    return textResult(
      JSON.stringify(
        {
          skill: resolved.record.name,
          workflows: entries.map((e) => ({
            id: e.id,
            title: e.meta.title,
            description: e.meta.description,
            mode: e.meta.mode,
            relativePath: e.relativePath,
            hasTests: Boolean(e.testPath),
          })),
        },
        null,
        2,
      ),
      ToolReturnCode.Success,
    );
  }

  if (operation === "check") {
    const checked = await checkSkillWorkflow(resolved.record, workflowId, {
      skipCache: true,
    });
    return textResult(
      JSON.stringify(checked, null, 2),
      checked.ok ? ToolReturnCode.Success : ToolReturnCode.GenericFailure,
    );
  }

  if (operation === "dry_run") {
    const inputs =
      args.inputs && typeof args.inputs === "object" && !Array.isArray(args.inputs)
        ? (args.inputs as JsonObject)
        : {};
    const mocks = Array.isArray(args.mocks)
      ? (args.mocks as unknown as WorkflowMockRule[])
      : [];
    const workspacePath =
      typeof args.workspace_path === "string" && args.workspace_path.trim()
        ? args.workspace_path.trim()
        : context.workspacePath;
    const dry = await dryRunSkillWorkflow({
      skill: resolved.record,
      ...(workflowId ? { workflowId } : {}),
      inputs,
      workspacePath,
      mocks,
      ...(context.signal ? { signal: context.signal } : {}),
    });
    return textResult(
      JSON.stringify(dry, null, 2),
      dry.run.ok ? ToolReturnCode.Success : ToolReturnCode.GenericFailure,
    );
  }

  if (operation === "test") {
    const testRun = await runSkillWorkflowTests({
      skill: resolved.record,
      ...(workflowId ? { workflowId } : {}),
      ...(context.signal ? { signal: context.signal } : {}),
    });
    return textResult(
      JSON.stringify(testRun, null, 2),
      testRun.ok ? ToolReturnCode.Success : ToolReturnCode.GenericFailure,
    );
  }

  return failureResult(
    `Invalid operation "${operation}".`,
    ToolReturnCode.InvalidArguments,
  );
};
