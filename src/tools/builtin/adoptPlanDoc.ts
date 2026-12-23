import { adoptPlanDocFromDisk } from "../../session/planDocAdopt.js";
import { ToolReturnCode } from "../../session/returnCodes.js";
import type { ToolDefinition, ToolHandler } from "../types.js";
import { abortIfSignaled, failureResult, textResult } from "../pathUtil.js";

export const adoptPlanDocDefinition: ToolDefinition = {
  name: "adopt_plan_doc",
  description:
    "Adopt an existing docs/plans/ document as this task's plan without rewriting it — reuse a design from Agent mode for plan review instead of duplicating it. Never claims user approval.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Absolute path to the current task's existing plan document under workspace/docs/plans/." },
      summary: { type: "string", description: "Optional short summary; defaults to the document heading." },
    },
    required: ["path"],
    additionalProperties: false,
  },
  defaultPermissionLevel: 0,
};

export const adoptPlanDocHandler: ToolHandler = async (args, context) => {
  const aborted = abortIfSignaled(context.signal);
  if (aborted) return aborted;
  const outcome = await adoptPlanDocFromDisk({
    workspacePath: context.workspacePath ?? "",
    path: typeof args.path === "string" ? args.path : "",
    ...(typeof args.summary === "string" ? { summary: args.summary } : {}),
    planDocSnapshot: context.planDocSnapshot ?? null,
    executionRequested: context.planExecutionRequested === true,
    ...(context.signal ? { signal: context.signal } : {}),
  });
  if (!outcome.ok) {
    if (outcome.reason === "aborted") {
      return abortIfSignaled(context.signal) ?? failureResult(outcome.message, ToolReturnCode.Cancelled);
    }
    return failureResult(
      outcome.message,
      outcome.reason === "not_found"
        ? ToolReturnCode.NotFound
        : ToolReturnCode.InvalidArguments,
    );
  }
  return {
    ...textResult(
      `Adopted ${outcome.doc.path}\nsummary: ${outcome.doc.summary}\nrevision: ${outcome.revision}\n\n${outcome.content}`,
      ToolReturnCode.Success,
    ),
    sessionPatch: { planDoc: outcome.doc },
    routeEvent: { event: "doc_adopted", source: "tool" },
  };
};
