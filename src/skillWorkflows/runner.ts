import { readFile } from "node:fs/promises";
import type { JsonObject } from "../session/types.js";
import type { SkillRecord } from "../skills/types.js";
import type { ToolDefinition } from "../tools/types.js";
import { compileWorkflowSource, type CompileWorkflowResult } from "./compiler.js";
import { resolveSkillWorkflow } from "./discovery.js";
import { executeWorkflowInSandbox } from "./sandbox.js";
import type {
  WorkflowRunResult,
  WorkflowStepEvent,
  WorkflowToolExecutor,
} from "./types.js";

export type RunSkillWorkflowOptions = {
  skill: SkillRecord;
  workflowId?: string;
  inputs?: JsonObject;
  workspacePath: string;
  platform?: NodeJS.Platform;
  executeTool: WorkflowToolExecutor;
  definitions?: ToolDefinition[];
  signal?: AbortSignal;
  timeoutMs?: number;
  maxToolCalls?: number;
  skipCache?: boolean;
  onStep?: (event: WorkflowStepEvent) => void;
};

export async function checkSkillWorkflow(
  skill: SkillRecord,
  workflowId?: string,
  options?: { definitions?: ToolDefinition[]; skipCache?: boolean },
): Promise<
  | { ok: true; workflowId: string; relativePath: string; cached: boolean }
  | {
      ok: false;
      workflowId?: string;
      relativePath?: string;
      errorMessage: string;
      diagnostics?: import("./types.js").WorkflowCompileDiagnostic[];
    }
> {
  const resolved = await resolveSkillWorkflow(skill, workflowId);
  if (!resolved.ok) {
    return { ok: false, errorMessage: resolved.message };
  }
  const source = await readFile(resolved.entry.absolutePath, "utf8");
  const compiled: CompileWorkflowResult = await compileWorkflowSource(source, {
    ...(options?.definitions ? { definitions: options.definitions } : {}),
    ...(options?.skipCache !== undefined ? { skipCache: options.skipCache } : {}),
  });
  if (!compiled.ok) {
    return {
      ok: false,
      workflowId: resolved.entry.id,
      relativePath: resolved.entry.relativePath,
      errorMessage: `Workflow "${resolved.entry.id}" failed compilation with ${compiled.diagnostics.length} error(s).`,
      diagnostics: compiled.diagnostics,
    };
  }
  return {
    ok: true,
    workflowId: resolved.entry.id,
    relativePath: resolved.entry.relativePath,
    cached: compiled.cached,
  };
}

export async function runSkillWorkflow(
  options: RunSkillWorkflowOptions,
): Promise<WorkflowRunResult> {
  const startedAt = Date.now();
  const resolved = await resolveSkillWorkflow(options.skill, options.workflowId);
  if (!resolved.ok) {
    return {
      ok: false,
      skill: options.skill.name,
      workflow: options.workflowId ?? "",
      errorCode: "WORKFLOW_NOT_FOUND",
      errorMessage: resolved.message,
      completedSteps: [],
      steps: [],
      toolCalls: [],
      logs: [],
      durationMs: Date.now() - startedAt,
    };
  }

  const source = await readFile(resolved.entry.absolutePath, "utf8");
  const compiled = await compileWorkflowSource(source, {
    ...(options.definitions ? { definitions: options.definitions } : {}),
    ...(options.skipCache !== undefined ? { skipCache: options.skipCache } : {}),
  });

  if (!compiled.ok) {
    return {
      ok: false,
      skill: options.skill.name,
      workflow: resolved.entry.id,
      errorCode: "COMPILE_ERROR",
      errorMessage: `Workflow "${resolved.entry.id}" failed TypeScript compilation.`,
      completedSteps: [],
      steps: [],
      toolCalls: [],
      logs: [],
      durationMs: Date.now() - startedAt,
      diagnostics: compiled.diagnostics,
    };
  }

  return executeWorkflowInSandbox({
    skill: options.skill.name,
    workflow: resolved.entry.id,
    compiledCode: compiled.code,
    inputs: options.inputs ?? {},
    workspacePath: options.workspacePath,
    ...(options.platform ? { platform: options.platform } : {}),
    executeTool: options.executeTool,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.maxToolCalls !== undefined ? { maxToolCalls: options.maxToolCalls } : {}),
    ...(options.onStep ? { onStep: options.onStep } : {}),
  });
}
