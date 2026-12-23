import type { JsonObject } from "../session/types.js";
import type { ToolExecuteResult } from "../tools/types.js";

export type RoutineMode = "full" | "preflight";

export type RoutineMeta = {
  id: string;
  title: string;
  description: string;
  mode: RoutineMode;
  inputSchema?: JsonObject;
};

export type RoutineEntry = {
  id: string;
  skillId: string;
  skillName: string;
  relativePath: string;
  absolutePath: string;
  testPath?: string;
  inputSummary?: string;
  meta: RoutineMeta;
};

export type RoutineToolCallOutcome = {
  ok: boolean;
  returnCode: number;
  text: string;
  data: unknown;
};

export type RoutineCompileDiagnostic = {
  line: number;
  col: number;
  code: string;
  message: string;
};

export type RoutineTraceToolCall = {
  index: number;
  step?: string;
  tool: string;
  args: JsonObject;
  returnCode: number;
  ok: boolean;
  durationMs: number;
  resultPreview: string;
  mocked?: boolean;
};

export type RoutineTraceStep = {
  label: string;
  status: "ok" | "error";
  durationMs: number;
  toolCalls: number;
  errorMessage?: string;
};

export type RoutineRunSuccess = {
  ok: true;
  skill: string;
  routine: string;
  output: unknown;
  steps: RoutineTraceStep[];
  toolCalls: RoutineTraceToolCall[];
  logs: string[];
  durationMs: number;
};

export type RoutineRunFailure = {
  ok: false;
  skill: string;
  routine: string;
  errorCode: string;
  errorMessage: string;
  errorDetail?: unknown;
  failedStep?: string;
  completedSteps: string[];
  steps: RoutineTraceStep[];
  toolCalls: RoutineTraceToolCall[];
  lastToolCall?: RoutineTraceToolCall;
  logs: string[];
  durationMs: number;
  diagnostics?: RoutineCompileDiagnostic[];
};

export type RoutineRunResult = RoutineRunSuccess | RoutineRunFailure;

export type RoutineMockRule = {
  tool: string;
  matchArgs?: Record<string, unknown>;
  returnCode?: number;
  text?: string;
  data?: unknown;
  once?: boolean;
};

export type RoutineDryRunResult = {
  run: RoutineRunResult;
  unusedMockIndices: number[];
  unmatchedCalls: Array<{ index: number; tool: string; args: JsonObject }>;
};

export type RoutineTestExpectation = {
  ok: boolean;
  errorCode?: string;
  outputEquals?: unknown;
  outputContains?: Record<string, unknown>;
  stepsInclude?: string[];
  minToolCalls?: number;
  maxToolCalls?: number;
};

export type RoutineTestCase = {
  name: string;
  inputs?: JsonObject;
  workspacePath?: string;
  platform?: NodeJS.Platform;
  mocks: RoutineMockRule[];
  expect: RoutineTestExpectation;
};

export type RoutineTestSuite = {
  version: 1;
  cases: RoutineTestCase[];
};

export type RoutineTestCaseResult = {
  name: string;
  passed: boolean;
  failures: string[];
  durationMs: number;
  unusedMockIndices: number[];
  unmatchedCalls: Array<{ index: number; tool: string; args: JsonObject }>;
  run: RoutineRunResult;
};

export type RoutineTestRunResult = {
  ok: boolean;
  skill: string;
  routine: string;
  total: number;
  passed: number;
  failed: number;
  results: RoutineTestCaseResult[];
};

export type RoutineToolExecutor = (
  name: string,
  args: JsonObject,
  options?: { signal?: AbortSignal },
) => Promise<ToolExecuteResult>;

export type RoutineStepEvent = {
  routine: string;
  skill: string;
  step: string;
  status: "running" | "ok" | "error";
  completedCount: number;
};

export type SkillRoutineOverviewItem = {
  skillId: string;
  skillName: string;
  project?: string;
  routineId: string;
  title: string;
  description: string;
  mode: RoutineMode;
  relativePath: string;
  hasTests: boolean;
  testCount: number;
  source: string;
};

export type SkillRoutineEvaluationItem = {
  skillId: string;
  skillName: string;
  at: number;
  revision: number;
  currentRevision: number;
  status: "skipped" | "proposed" | "failed";
  reason: string;
  proposalId?: string;
};

export type SkillRoutinesOverview = {
  routines: SkillRoutineOverviewItem[];
  evaluated: SkillRoutineEvaluationItem[];
};

export type SkillRoutineTestReport = {
  ok: boolean;
  total: number;
  passed: number;
  failed: number;
  errorMessage?: string;
  results: Array<{
    name: string;
    passed: boolean;
    durationMs: number;
    failures: string[];
  }>;
};
