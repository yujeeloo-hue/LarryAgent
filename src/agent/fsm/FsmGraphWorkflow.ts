import type { TurnHost } from "../turnHost/types.js";
import type { OrchestratorMode } from "../roles/types.js";
import type { RunAgentTurnInput } from "../types.js";
import type { TurnWorkflow, WorkflowRunResult } from "../workflow/types.js";
import { createTurnScope } from "../workflow/turnScope.js";
import { createDefaultActionRegistry } from "./actions/createDefaultActionRegistry.js";
import {
  createAskGraphConfig,
  createPlanExecuteV3GraphConfig,
  createReactGraphConfig,
  createReactV2GraphConfig,
  createSubagentGraphConfig,
} from "./configs/sampleGraphs.js";
import { FSMGraph } from "./FSMGraph.js";
import { loadGraphConfig } from "./compatibility/loadGraphConfig.js";
import type { LegacyFSMGraphConfig } from "./compatibility/types.js";
import type { FSMGraphConfig, TurnContext } from "./types.js";
import {
  parseWorkflowCheckpoint,
  readInjectedOnceMap,
  WORKFLOW_CHECKPOINT_BLACKBOARD_KEY,
  WORKFLOW_GRAPH_ACTIVE_KEY,
  WORKFLOW_INJECTED_ONCE_KEY,
  WORKFLOW_RESUMED_NODE_KEY,
} from "./workflowCheckpoint.js";

export type FsmGraphWorkflowOptions = {
  mode: OrchestratorMode;
  graphConfig?: FSMGraphConfig | LegacyFSMGraphConfig;
};

export function graphConfigForMode(
  mode: OrchestratorMode | "react_v2",
): FSMGraphConfig {
  if (mode === "react_v2") return createReactV2GraphConfig();
  if (mode === "ask") return createAskGraphConfig();
  if (mode === "plan_execute") return createPlanExecuteV3GraphConfig();
  if (mode === "subagent") return createSubagentGraphConfig();
  return createReactGraphConfig();
}

function iterationsFromContext(turnContext: Record<string, unknown>): number {
  return typeof turnContext.modelIterations === "number"
    ? turnContext.modelIterations
    : 0;
}

function statusFromContext(
  turnContext: Record<string, unknown>,
  fallback: WorkflowRunResult["status"],
): WorkflowRunResult["status"] {
  const status = turnContext.finishedStatus;
  if (
    status === "idle" ||
    status === "error" ||
    status === "cancelled" ||
    status === "completed"
  ) {
    return status;
  }
  return fallback;
}

async function finishUnendedTurn(
  host: TurnHost,
  status: WorkflowRunResult["status"],
  errorMessage: string | undefined,
  modelIterations: number,
): Promise<WorkflowRunResult> {
  if (host.session.status !== "running") {
    return { status, modelIterations };
  }
  const message =
    errorMessage?.trim() ||
    (status === "cancelled" ? "Cancelled" : "FSM graph halted");
  if (status === "error") {
    host.emitError(message);
  }
  return host.finish(
    status,
    message,
    status === "cancelled" ? "cancelled" : status === "error" ? "error" : "completed",
    modelIterations,
  );
}

export class FsmGraphWorkflow implements TurnWorkflow {
  readonly mode: OrchestratorMode;
  private readonly graphConfig: FSMGraphConfig | LegacyFSMGraphConfig | undefined;

  constructor(options: FsmGraphWorkflowOptions) {
    this.mode = options.mode;
    this.graphConfig = options.graphConfig;
  }

  async run(
    host: TurnHost,
    input: RunAgentTurnInput,
  ): Promise<WorkflowRunResult> {
    const rawConfig =
      this.graphConfig ??
      input.fsmGraphConfig ??
      graphConfigForMode(this.mode);
    const { config } = loadGraphConfig(rawConfig);
    const isWorkflow = config.kind === "workflow";
    const graphId = input.fsmGraphId ?? config.id ?? null;
    const rawCheckpoint =
      isWorkflow && input.resumeAfterUserAsk
        ? parseWorkflowCheckpoint(
            host.blackboardGet?.(WORKFLOW_CHECKPOINT_BLACKBOARD_KEY),
          )
        : null;
    const checkpoint =
      rawCheckpoint &&
      config.nodes.some((node) => node.id === rawCheckpoint.nodeId) &&
      (!rawCheckpoint.graphId || !graphId || rawCheckpoint.graphId === graphId)
        ? rawCheckpoint
        : null;

    const initialContext: TurnContext = {
      turnScope: createTurnScope(input),
      ...(isWorkflow ? { [WORKFLOW_GRAPH_ACTIVE_KEY]: true } : {}),
    };

    if (checkpoint) {
      const injectedOnce: Record<string, true> = {};
      for (const key of checkpoint.injectedOnceKeys) {
        injectedOnce[key] = true;
      }
      initialContext[WORKFLOW_INJECTED_ONCE_KEY] = injectedOnce;
      initialContext[WORKFLOW_RESUMED_NODE_KEY] = checkpoint.nodeId;
      if (checkpoint.nodeId !== config.entryNodeId) {
        const turnStartMessageIndex = host.session.messages.length;
        const started = await host.startTurn({
          userText: "",
          suppressUserMessage: true,
          skipTopicBoundary: true,
          ...(input.resumeToolBatch
            ? { resumeToolBatch: input.resumeToolBatch }
            : {}),
        });
        if (started !== "ok") {
          return started;
        }
        initialContext.turnStarted = true;
        initialContext.turnStartedAtMs = Date.now();
        initialContext.turnStartMessageIndex = turnStartMessageIndex;
      }
    }

    const saveCheckpoint = (nodeId: string, turnContext: TurnContext): void => {
      if (!isWorkflow) return;
      host.blackboardSet?.(WORKFLOW_CHECKPOINT_BLACKBOARD_KEY, {
        graphId,
        nodeId,
        injectedOnceKeys: Object.keys(readInjectedOnceMap(turnContext)),
      });
    };

    const result = await FSMGraph.run(
      config,
      initialContext,
      {
        registries: createDefaultActionRegistry(),
        host,
        turnInput: input,
        ...(checkpoint ? { initialNodeId: checkpoint.nodeId } : {}),
        ...(isWorkflow
          ? {
              onNodeEnter: ({ nodeId, turnContext }) => {
                saveCheckpoint(nodeId, turnContext);
              },
            }
          : {}),
      },
    );

    if (isWorkflow) {
      if (host.session.pendingUserAsk) {
        saveCheckpoint(result.currentNodeId, result.turnContext);
      } else {
        host.blackboardSet?.(WORKFLOW_CHECKPOINT_BLACKBOARD_KEY, null);
      }
    }

    const halt = result.turnContext.haltResult as WorkflowRunResult | undefined;
    if (halt && typeof halt === "object" && "status" in halt) {
      return halt;
    }

    const modelIterations = iterationsFromContext(result.turnContext);

    if (result.reason === "halt") {
      const aborted = host.signal?.aborted === true;
      return finishUnendedTurn(
        host,
        statusFromContext(result.turnContext, aborted ? "cancelled" : "error"),
        result.errorMessage,
        modelIterations,
      );
    }

    if (result.reason === "error") {
      return finishUnendedTurn(
        host,
        "error",
        result.errorMessage,
        modelIterations,
      );
    }

    return {
      status: statusFromContext(result.turnContext, "idle"),
      modelIterations,
    };
  }
}
