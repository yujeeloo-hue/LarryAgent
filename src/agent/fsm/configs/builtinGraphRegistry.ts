import type { BuiltinGraphMode } from "../../../shared/runModes.js";
import type { FSMGraphConfig } from "../graphTypes.js";
import {
  createAskGraphConfig,
  createPlanExecuteV3GraphConfig,
  createReactGraphConfig,
  createReactV2GraphConfig,
  createSubagentGraphConfig,
} from "./sampleGraphs.js";

export type BuiltinGraphFactory = () => FSMGraphConfig;

export const BUILTIN_GRAPH_FACTORIES: Readonly<
  Record<BuiltinGraphMode, BuiltinGraphFactory>
> = {
  react: createReactGraphConfig,
  react_v2: createReactV2GraphConfig,
  ask: createAskGraphConfig,
  plan_execute: createPlanExecuteV3GraphConfig,
  subagent: createSubagentGraphConfig,
};

export function graphConfigForMode(mode: BuiltinGraphMode): FSMGraphConfig {
  return BUILTIN_GRAPH_FACTORIES[mode]();
}
