import { ToolReturnCode } from "../session/returnCodes.js";
import type { JsonObject } from "../session/types.js";
import type { ToolExecuteResult } from "../tools/types.js";
import type { RoutineToolCallOutcome } from "./types.js";

export const ROUTINE_FORBIDDEN_TOOLS: ReadonlySet<string> = new Set([
  "run_skill_routine",
  "skill_routine_dev",
  "run_skill_workflow",
  "skill_workflow_dev",
  "fsm_route",
  "fsm_graph_context",
  "fsm_graph_node",
  "fsm_graph_connection",
  "fsm_graph_action",
  "create_plan",
  "update_plan",
  "complete_plan",
  "write_plan_doc",
  "adopt_plan_doc",
  "report_step_blocked",
  "dispatch_subagent",
  "await_subagent",
  "subagent_batch_result",
  "get_subagent_status",
  "list_subagents",
  "stop_subagent",
  "create_skill",
  "update_skill",
  "delete_skill",
  "write_skill_file",
  "patch_skill",
  "merge_skills",
  "deprecate_skill",
  "install_skill",
  "create_mcp_server",
  "update_mcp_server",
  "delete_mcp_server",
  "search_tools",
  "tool_describe",
  "tool_call",
  "ask_user",
  "request_full_permissions",
]);

export function isRoutineToolAllowed(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return false;
  return !ROUTINE_FORBIDDEN_TOOLS.has(trimmed);
}

function tryParseJson(raw: string): unknown {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return null;
    }
  }
  return null;
}

function extractShellStdout(text: string): string | null {
  const marker = "\n--- stdout ---\n";
  const start = text.indexOf(marker);
  if (start < 0) return null;
  const after = text.slice(start + marker.length);
  const stderrIdx = after.indexOf("\n--- stderr ---\n");
  return stderrIdx >= 0 ? after.slice(0, stderrIdx) : after;
}

export function extractToolResultOutcome(
  result: ToolExecuteResult,
): RoutineToolCallOutcome {
  const textParts: string[] = [];
  for (const part of result.content) {
    if (part.type === "text" && typeof part.text === "string") {
      textParts.push(part.text);
    }
  }
  const text = textParts.join("\n");
  let data: unknown = tryParseJson(text);
  if (data === null) {
    const stdout = extractShellStdout(text);
    if (stdout !== null) {
      data = tryParseJson(stdout);
    }
  }
  return {
    ok: result.returnCode === ToolReturnCode.Success,
    returnCode: result.returnCode,
    text,
    data,
  };
}

export function normalizeToolArgs(value: unknown): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  return value as JsonObject;
}
