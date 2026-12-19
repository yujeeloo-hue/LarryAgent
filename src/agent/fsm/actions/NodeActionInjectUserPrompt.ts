import { FSMConfigError } from "../FSMConfigError.js";
import type { FsmParamsSchema } from "../paramsSchema.js";
import type { NodeActionExecArgs, NodeActionExecResult } from "../types.js";
import {
  readInjectedOnceMap,
  WORKFLOW_INJECTED_ONCE_KEY,
  WORKFLOW_RESUMED_NODE_KEY,
} from "../workflowCheckpoint.js";
import { boolParam, NodeActionStubBase, stringParam } from "./NodeActionStubBase.js";

export type InjectUserPromptTiming = "onEnter" | "oncePerRun" | "everyVisit";

const TIMINGS: ReadonlySet<string> = new Set([
  "onEnter",
  "oncePerRun",
  "everyVisit",
]);

const RESUMED_VISIT_SKIP_NODE_KEY = "__workflowResumedSkip";

export function validateNodeActionInjectUserPromptParams(
  params: Readonly<Record<string, unknown>>,
  label: string,
): void {
  const text = typeof params.text === "string" ? params.text.trim() : "";
  if (!text) {
    throw new FSMConfigError(
      "INVALID_ACTION_PARAMS",
      `${label}: "text" must be a non-empty string.`,
    );
  }
  if (
    params.timing !== undefined &&
    (typeof params.timing !== "string" || !TIMINGS.has(params.timing))
  ) {
    throw new FSMConfigError(
      "INVALID_ACTION_PARAMS",
      `${label}: "timing" must be "onEnter", "oncePerRun", or "everyVisit".`,
    );
  }
}

export const NodeActionInjectUserPromptSchema: FsmParamsSchema = {
  type: "object",
  title: "Inject user prompt",
  description:
    "Append a static user prompt bubble labeled as a Workflow Step to the conversation transcript (workflow graphs only).",
  "x-llmDescription":
    "Workflow-only action. Append a persisted static user message to drive the next stage. params: text (required non-empty string), label (optional step badge label), timing ('onEnter' default — skips implicit self-loop re-entry; 'oncePerRun'; 'everyVisit'), resetBudgets (boolean, default false).",
  details: `Appends a persisted static role="user" message tagged as a Workflow Step directly into the session transcript and emits transcript_changed. Allowed only in graphs with kind="workflow".

Timing controls repeat entries:
- onEnter (default): injects when arriving from another node or initially entering the node; skips self-loop re-entries (enteredVia.from === nodeId) and the immediate ask_user resume visit of the same node.
- oncePerRun: injects at most once for this node+text across the workflow run (preserved across ask_user resume).
- everyVisit: injects on every visit including self-loops (prefer onEnter on selfLoop nodes to avoid repeating the prompt on each tool turn).`,
  additionalProperties: false,
  required: ["text"],
  properties: {
    text: {
      type: "string",
      minLength: 1,
      title: "Prompt text",
      description: "Static user prompt text injected into the transcript.",
      "x-ui": "collapsible-textarea",
    },
    label: {
      type: "string",
      title: "Step label",
      description:
        "Optional short label shown beside the Workflow Step badge (defaults to node name).",
      "x-ui": "text",
    },
    timing: {
      type: "string",
      enum: ["onEnter", "oncePerRun", "everyVisit"],
      default: "onEnter",
      title: "Timing",
      description:
        "onEnter skips self-loop tool re-entries; oncePerRun injects once for the whole run; everyVisit injects every visit.",
      "x-ui": "select",
      "x-enumLabels": {
        onEnter: "On node enter",
        oncePerRun: "Once per run",
        everyVisit: "Every visit",
      },
    },
    resetBudgets: {
      type: "boolean",
      default: false,
      title: "Reset turn budgets",
      description:
        "Reset per-turn iteration and token counters right before injecting this step.",
      "x-ui": "toggle",
    },
  },
};

function resolveTiming(raw: string | undefined): InjectUserPromptTiming {
  if (raw === "oncePerRun" || raw === "everyVisit") return raw;
  return "onEnter";
}

function onceKeyFor(nodeId: string | undefined, text: string, label: string | undefined): string {
  return `${nodeId ?? "_"}:${label ?? ""}:${text}`;
}

export class NodeActionInjectUserPrompt extends NodeActionStubBase {
  readonly type = "NodeActionInjectUserPrompt";

  async Exec(args: NodeActionExecArgs): Promise<NodeActionExecResult> {
    const text = stringParam(this.params, "text")?.trim() ?? "";
    if (!text) {
      return {
        status: "halt",
        errorMessage: "NodeActionInjectUserPrompt requires non-empty text",
      };
    }
    const label =
      stringParam(this.params, "label")?.trim() ||
      args.nodeName?.trim() ||
      args.nodeId?.trim() ||
      undefined;
    const timing = resolveTiming(stringParam(this.params, "timing", "onEnter"));
    const resetBudgets = boolParam(this.params, "resetBudgets", false);

    // If this visit resumed directly inside the interrupted node after ask_user,
    // skip re-injecting onEnter/oncePerRun prompts that already kicked off the step.
    const isResumedVisit =
      args.nodeContext[RESUMED_VISIT_SKIP_NODE_KEY] === true ||
      (typeof args.nodeId === "string" &&
        args.turnContext[WORKFLOW_RESUMED_NODE_KEY] === args.nodeId);
    if (isResumedVisit && timing !== "everyVisit") {
      return {
        status: "continue",
        turnContextPatch: { [WORKFLOW_RESUMED_NODE_KEY]: undefined },
        nodeContextPatch: {
          [RESUMED_VISIT_SKIP_NODE_KEY]: true,
          workflowPromptInjected: false,
        },
      };
    }

    if (
      timing === "onEnter" &&
      args.nodeId !== undefined &&
      args.enteredVia?.from === args.nodeId
    ) {
      return {
        status: "continue",
        nodeContextPatch: { workflowPromptInjected: false },
      };
    }

    const onceMap = readInjectedOnceMap(args.turnContext);
    const onceKey = onceKeyFor(args.nodeId, text, label);
    if (timing === "oncePerRun" && onceMap[onceKey]) {
      return {
        status: "continue",
        nodeContextPatch: { workflowPromptInjected: false },
      };
    }

    if (args.host) {
      if (resetBudgets) {
        args.host.resetTurnBudgets(`workflow_step:${args.nodeId ?? "node"}`);
      }
      if (!args.host.appendWorkflowUserPrompt) {
        return {
          status: "halt",
          errorMessage: "Host does not support workflow user prompt injection",
        };
      }
      await args.host.appendWorkflowUserPrompt({
        text,
        ...(args.nodeId ? { nodeId: args.nodeId } : {}),
        ...(label ? { label } : {}),
      });
    }

    const nextOnceMap =
      timing === "oncePerRun"
        ? { ...onceMap, [onceKey]: true as const }
        : onceMap;
    return {
      status: "continue",
      ...(timing === "oncePerRun"
        ? { turnContextPatch: { [WORKFLOW_INJECTED_ONCE_KEY]: nextOnceMap } }
        : {}),
      nodeContextPatch: { workflowPromptInjected: true },
    };
  }
}
