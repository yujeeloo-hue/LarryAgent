import type { FSMGraphConfigVersion } from "./constants.js";
import { FSM_GRAPH_CONFIG_VERSION } from "./constants.js";

export type TurnContext = Record<string, unknown>;

export type NodeContext = Record<string, unknown>;

export type FSMGraphKind = "interactive" | "workflow";

export function normalizeFSMGraphKind(value: unknown): FSMGraphKind {
  return value === "workflow" ? "workflow" : "interactive";
}

export type FSMTransition = {
  from: string;
  to: string;
};

export type FsmNodeEvent = {
  type: "fsm_node";
  nodeId: string;
  phase: "enter";
  transition?: FSMTransition;
};

export type NodeActionExecArgsBase<THost = unknown, TInput = unknown> = {
  turnContext: TurnContext;
  nodeContext: NodeContext;
  host?: THost;
  turnInput?: TInput;
  nodeId?: string;
  nodeName?: string;
  enteredVia?: FSMTransition;
};

export type NodeActionExecStatus = "continue" | "halt";

export type NodeActionExecResult = {
  status: NodeActionExecStatus;
  turnContextPatch?: TurnContext;
  nodeContextPatch?: NodeContext;
  errorMessage?: string;
};

export type NodeRunStatus = "continue" | "halt";

export type NodeRunResult = {
  status: NodeRunStatus;
  turnContext: TurnContext;
  nodeContext: NodeContext;
  errorMessage?: string;
  actionsExecuted: number;
};

export type EdgeSessionSnapshot = {
  phase?: string | null;
  hasIncompletePlan?: boolean;
  [key: string]: unknown;
};

export type EdgeEvalArgs = {
  edgeId: string;
  fromNodeId: string;
  toNodeId: string;
  turnContext: TurnContext;
  nodeContext: NodeContext;
  session?: EdgeSessionSnapshot;
};

export type NodeActionConfig = {
  type: string;
  params?: Record<string, unknown>;
};

export type FSMGraphPinConfig = {
  name: string;
};

export type FSMGraphNodeConfig = {
  id: string;
  name?: string;
  pins?: FSMGraphPinConfig[];
  actions?: NodeActionConfig[];
  selfLoop?: boolean;
};

export type EdgeAlwaysParams = Record<string, never>;

export type EdgeWhenParams = {
  turnKey: string;
  equals?: unknown;
  source?: "turn" | "node" | "session";
  unlessNodeKey?: string;
  requireIncompletePlan?: boolean;
  type?: "int" | "float" | "string";
  operator?: string;
  value?: unknown;
};

type EdgeConfigBase = {
  id?: string;
  from: string;
  to: string;
};

export type FSMGraphEdgeAlwaysConfig = EdgeConfigBase & {
  type: "EdgeAlways";
  params?: EdgeAlwaysParams;
};

export type FSMGraphEdgeWhenConfig = EdgeConfigBase & {
  type: "EdgeWhen";
  params: EdgeWhenParams;
};

export type FSMGraphEdgeExtensionConfig = EdgeConfigBase & {
  type: string;
  params?: Record<string, unknown>;
};

export type FSMGraphEdgeConfig =
  | FSMGraphEdgeAlwaysConfig
  | FSMGraphEdgeWhenConfig
  | FSMGraphEdgeExtensionConfig;

export type FSMGraphConfig = {
  version: FSMGraphConfigVersion;
  kind?: FSMGraphKind;
  id?: string;
  entryNodeId: string;
  terminalNodeId?: string;
  nodes: FSMGraphNodeConfig[];
  edges: FSMGraphEdgeConfig[];
};

export type FSMGraphRunReason = "end_node" | "halt" | "error";

export type FSMGraphRunResult = {
  reason: FSMGraphRunReason;
  turnContext: TurnContext;
  currentNodeId: string;
  errorMessage?: string;
  nodesVisited: string[];
};

export function createFSMGraphConfig(
  partial: Omit<FSMGraphConfig, "version"> & {
    version?: FSMGraphConfigVersion;
  },
): FSMGraphConfig {
  return {
    version: partial.version ?? FSM_GRAPH_CONFIG_VERSION,
    ...(partial.kind !== undefined ? { kind: partial.kind } : {}),
    entryNodeId: partial.entryNodeId,
    nodes: partial.nodes,
    edges: partial.edges,
    ...(partial.terminalNodeId !== undefined
      ? { terminalNodeId: partial.terminalNodeId }
      : {}),
  };
}
