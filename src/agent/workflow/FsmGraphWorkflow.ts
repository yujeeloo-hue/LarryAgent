import { hasOpenPlanSteps } from "../../session/plan.js";
import { getSessionPhase } from "../../session/sessionPhase.js";
import type { OrchestratorMode } from "../../shared/runModes.js";
import type { TurnHost } from "../turnHost/types.js";
import type { RunAgentTurnInput } from "../types.js";
import { createDefaultActionRegistry } from "../fsm/actions/createDefaultActionRegistry.js";
import { graphConfigForMode } from "../fsm/configs/builtinGraphRegistry.js";
import { FSMGraph } from "../fsm/FSMGraph.js";
import { loadGraphConfig } from "../fsm/compatibility/loadGraphConfig.js";
import type { LegacyFSMGraphConfig } from "../fsm/compatibility/types.js";
import type {
  EdgeSessionSnapshot,
  FSMGraphConfig,
  FsmNodeEvent,
  TurnContext,
} from "../fsm/graphTypes.js";
import {
  parseWorkflowCheckpoint,
  readInjectedOnceMap,
  WORKFLOW_CHECKPOINT_BLACKBOARD_KEY,
  WORKFLOW_GRAPH_ACTIVE_KEY,
  WORKFLOW_INJECTED_ONCE_KEY,
  WORKFLOW_RESUMED_NODE_KEY,
} from "../fsm/workflowCheckpoint.js";
import { createTurnScope } from "./turnScope.js";
import type { TurnWorkflow, WorkflowRunResult } from "./types.js";

export type FsmGraphWorkflowOptions = {
  mode: OrchestratorMode;
  graphConfig?: FSMGraphConfig | LegacyFSMGraphConfig;
};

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
    status === "cancelled"
      ? "cancelled"
      : status === "error"
        ? "error"
        : "completed",
    modelIterations,
  );
}

export class FsmGraphWorkflow implements TurnWorkflow {
  readonly mode: OrchestratorMode;
  private readonly graphConfig:
    | FSMGraphConfig
    | LegacyFSMGraphConfig
    | undefined;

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

    const emitNodeEvent = (event: FsmNodeEvent): void => {
      if (host.isSubagentTurn) return;
      host.onEvent?.(event);
    };

    const resolveEdgeSession = (): EdgeSessionSnapshot | undefined =>
      host.session != null
        ? {
            phase: getSessionPhase(host.session),
            hasIncompletePlan: hasOpenPlanSteps(host.session.plan ?? null),
          }
        : undefined;

    let runContext = initialContext;
    let runInitialNodeId = checkpoint ? checkpoint.nodeId : undefined;
    let result = await FSMGraph.run(config, runContext, {
      registries: createDefaultActionRegistry(),
      host,
      turnInput: input,
      emitNodeEvent,
      resolveEdgeSession,
      ...(runInitialNodeId ? { initialNodeId: runInitialNodeId } : {}),
      ...(isWorkflow
        ? {
            onNodeEnter: ({ nodeId, turnContext }) => {
              saveCheckpoint(nodeId, turnContext);
            },
          }
        : {}),
    });

    let stopContinuationCount = 0;
    while (
      result.turnContext.stopHookContinue === true &&
      host.session.status === "running" &&
      host.signal?.aborted !== true &&
      stopContinuationCount < 10
    ) {
      stopContinuationCount += 1;
      runContext = {
        turnScope: createTurnScope(input),
        stopHookContinuation: true,
        turnStarted: true,
        turnStartedAtMs: Date.now(),
        ...(isWorkflow ? { [WORKFLOW_GRAPH_ACTIVE_KEY]: true } : {}),
      };
      runInitialNodeId = undefined;
      result = await FSMGraph.run(config, runContext, {
        registries: createDefaultActionRegistry(),
        host,
        turnInput: {
          ...input,
          userText: "",
          suppressUserMessage: true,
        },
        emitNodeEvent,
        resolveEdgeSession,
        ...(isWorkflow
          ? {
              onNodeEnter: ({ nodeId, turnContext }) => {
                saveCheckpoint(nodeId, turnContext);
              },
            }
          : {}),
      });
    }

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
