import type { ComposerRunMode, OrchestratorMode } from "../../shared/runModes.js";
import { orchestratorModeFromComposerRunMode } from "../../shared/runModes.js";
import type { RunAgentTurnInput } from "../types.js";

export function workflowModeFromComposerRunMode(
  runMode: ComposerRunMode | undefined,
): Exclude<OrchestratorMode, "subagent"> {
  return orchestratorModeFromComposerRunMode(runMode);
}

export function resolveWorkflowMode(
  input: RunAgentTurnInput,
): OrchestratorMode {
  if (input.isSubagentTurn === true) {
    return "subagent";
  }
  return workflowModeFromComposerRunMode(input.runMode);
}
