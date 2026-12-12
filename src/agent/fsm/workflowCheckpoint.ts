export const WORKFLOW_CHECKPOINT_BLACKBOARD_KEY = "__workflowCheckpoint";
export const WORKFLOW_GRAPH_ACTIVE_KEY = "workflowGraphActive";
export const WORKFLOW_INJECTED_ONCE_KEY = "workflowInjectedOnce";
export const WORKFLOW_RESUMED_NODE_KEY = "workflowResumedNodeId";

export type WorkflowCheckpoint = {
  graphId: string | null;
  nodeId: string;
  injectedOnceKeys: string[];
};

export function parseWorkflowCheckpoint(raw: unknown): WorkflowCheckpoint | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const nodeId = typeof record.nodeId === "string" ? record.nodeId.trim() : "";
  if (!nodeId) return null;
  const graphId =
    typeof record.graphId === "string" && record.graphId.trim()
      ? record.graphId.trim()
      : null;
  const injectedOnceKeys = Array.isArray(record.injectedOnceKeys)
    ? record.injectedOnceKeys.filter((item): item is string => typeof item === "string" && item.length > 0)
    : [];
  return { graphId, nodeId, injectedOnceKeys };
}

export function readInjectedOnceMap(
  turnContext: Record<string, unknown>,
): Record<string, true> {
  const raw = turnContext[WORKFLOW_INJECTED_ONCE_KEY];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return raw as Record<string, true>;
}
