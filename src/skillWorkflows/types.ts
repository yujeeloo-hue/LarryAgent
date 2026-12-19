import type { JsonObject } from "../session/types.js";
import type { ToolExecuteResult } from "../tools/types.js";

export type WorkflowMode = "full" | "preflight";

export type WorkflowMeta = {
  id: string;
  title: string;
  description: string;
  mode: WorkflowMode;
  inputSchema?: JsonObject;
};

export type WorkflowEntry = {
  id: string;
  skillId: string;
  skillName: string;
  relativePath: string;
  absolutePath: string;
  testPath?: string;
  inputSummary?: string;
  meta: WorkflowMeta;
};

export type WorkflowToolCallOutcome = {
  ok: boolean;
  returnCode: number;
  text: string;
  data: unknown;
};

export type WorkflowCompileDiagnostic = {
  line: number;
  col: number;
  code: string;
  message: string;
};

export type WorkflowTraceToolCall = {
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

export type WorkflowTraceStep = {
  label: string;
  status: "ok" | "error";
  durationMs: number;
  toolCalls: number;
  errorMessage?: string;
};

export type WorkflowRunSuccess = {
  ok: true;
  skill: string;
  workflow: string;
  output: unknown;
  steps: WorkflowTraceStep[];
  toolCalls: WorkflowTraceToolCall[];
  logs: string[];
  durationMs: number;
};

export type WorkflowRunFailure = {
  ok: false;
  skill: string;
  workflow: string;
  errorCode: string;
  errorMessage: string;
  errorDetail?: unknown;
  failedStep?: string;
  completedSteps: string[];
  steps: WorkflowTraceStep[];
  toolCalls: WorkflowTraceToolCall[];
  lastToolCall?: WorkflowTraceToolCall;
  logs: string[];
  durationMs: number;
  diagnostics?: WorkflowCompileDiagnostic[];
};

export type WorkflowRunResult = WorkflowRunSuccess | WorkflowRunFailure;

export type WorkflowMockRule = {
  tool: string;
  matchArgs?: Record<string, unknown>;
  returnCode?: number;
  text?: string;
  data?: unknown;
  once?: boolean;
};

export type WorkflowDryRunResult = {
  run: WorkflowRunResult;
  unusedMockIndices: number[];
  unmatchedCalls: Array<{ index: number; tool: string; args: JsonObject }>;
};

export type WorkflowTestExpectation = {
  ok: boolean;
  errorCode?: string;
  outputEquals?: unknown;
  outputContains?: Record<string, unknown>;
  stepsInclude?: string[];
  minToolCalls?: number;
  maxToolCalls?: number;
};

export type WorkflowTestCase = {
  name: string;
  inputs?: JsonObject;
  workspacePath?: string;
  platform?: NodeJS.Platform;
  mocks: WorkflowMockRule[];
  expect: WorkflowTestExpectation;
};

export type WorkflowTestSuite = {
  version: 1;
  cases: WorkflowTestCase[];
};

export type WorkflowTestCaseResult = {
  name: string;
  passed: boolean;
  failures: string[];
  durationMs: number;
  unusedMockIndices: number[];
  unmatchedCalls: Array<{ index: number; tool: string; args: JsonObject }>;
  run: WorkflowRunResult;
};

export type WorkflowTestRunResult = {
  ok: boolean;
  skill: string;
  workflow: string;
  total: number;
  passed: number;
  failed: number;
  results: WorkflowTestCaseResult[];
};

export type WorkflowToolExecutor = (
  name: string,
  args: JsonObject,
  options?: { signal?: AbortSignal },
) => Promise<ToolExecuteResult>;

export type WorkflowStepEvent = {
  workflow: string;
  skill: string;
  step: string;
  status: "running" | "ok" | "error";
  completedCount: number;
};

export type SkillWorkflowOverviewItem = {
  skillId: string;
  skillName: string;
  project?: string;
  workflowId: string;
  title: string;
  description: string;
  mode: WorkflowMode;
  relativePath: string;
  hasTests: boolean;
  testCount: number;
  source: string;
};

export type SkillWorkflowEvaluationItem = {
  skillId: string;
  skillName: string;
  at: number;
  revision: number;
  currentRevision: number;
  status: "skipped" | "proposed" | "failed";
  reason: string;
  proposalId?: string;
};

export type SkillWorkflowsOverview = {
  workflows: SkillWorkflowOverviewItem[];
  evaluated: SkillWorkflowEvaluationItem[];
};

export type SkillWorkflowTestReport = {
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
