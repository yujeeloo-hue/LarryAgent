export const BUILTIN_COMPOSER_RUN_MODES = ["agent", "ask", "plan"] as const;
export type BuiltinComposerRunMode = (typeof BUILTIN_COMPOSER_RUN_MODES)[number];

export const COMPOSER_RUN_MODES = ["agent", "ask", "plan", "custom"] as const;
export type ComposerRunMode = (typeof COMPOSER_RUN_MODES)[number];

export const ORCHESTRATOR_MODES = [
  "react",
  "ask",
  "plan_execute",
  "subagent",
] as const;
export type OrchestratorMode = (typeof ORCHESTRATOR_MODES)[number];

export const BUILTIN_GRAPH_MODES = [
  "react",
  "react_v2",
  "ask",
  "plan_execute",
  "subagent",
] as const;
export type BuiltinGraphMode = (typeof BUILTIN_GRAPH_MODES)[number];

export function isBuiltinComposerRunMode(
  value: unknown,
): value is BuiltinComposerRunMode {
  return value === "agent" || value === "ask" || value === "plan";
}

export function isComposerRunMode(value: unknown): value is ComposerRunMode {
  return isBuiltinComposerRunMode(value) || value === "custom";
}

export function isOrchestratorMode(value: unknown): value is OrchestratorMode {
  return (
    value === "react" ||
    value === "ask" ||
    value === "plan_execute" ||
    value === "subagent"
  );
}

export function isBuiltinGraphMode(value: unknown): value is BuiltinGraphMode {
  return isOrchestratorMode(value) || value === "react_v2";
}

export function orchestratorModeFromComposerRunMode(
  runMode: ComposerRunMode | undefined,
): Exclude<OrchestratorMode, "subagent"> {
  if (runMode === "ask") return "ask";
  if (runMode === "plan") return "plan_execute";
  return "react";
}
