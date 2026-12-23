import { readFile } from "node:fs/promises";
import type { JsonObject } from "../session/types.js";
import type { SkillRecord } from "../skills/types.js";
import type { ToolDefinition } from "../tools/types.js";
import { compileRoutineSource, type CompileRoutineResult } from "./compiler.js";
import { resolveSkillRoutine } from "./discovery.js";
import { executeRoutineInSandbox } from "./sandbox.js";
import type {
  RoutineRunResult,
  RoutineStepEvent,
  RoutineToolExecutor,
} from "./types.js";

export type RunSkillRoutineOptions = {
  skill: SkillRecord;
  routineId?: string;
  inputs?: JsonObject;
  workspacePath: string;
  platform?: NodeJS.Platform;
  executeTool: RoutineToolExecutor;
  definitions?: ToolDefinition[];
  signal?: AbortSignal;
  timeoutMs?: number;
  maxToolCalls?: number;
  skipCache?: boolean;
  onStep?: (event: RoutineStepEvent) => void;
};

export async function checkSkillRoutine(
  skill: SkillRecord,
  routineId?: string,
  options?: { definitions?: ToolDefinition[]; skipCache?: boolean },
): Promise<
  | { ok: true; routineId: string; relativePath: string; cached: boolean }
  | {
      ok: false;
      routineId?: string;
      relativePath?: string;
      errorMessage: string;
      diagnostics?: import("./types.js").RoutineCompileDiagnostic[];
    }
> {
  const resolved = await resolveSkillRoutine(skill, routineId);
  if (!resolved.ok) {
    return { ok: false, errorMessage: resolved.message };
  }
  const source = await readFile(resolved.entry.absolutePath, "utf8");
  const compiled: CompileRoutineResult = await compileRoutineSource(source, {
    ...(options?.definitions ? { definitions: options.definitions } : {}),
    ...(options?.skipCache !== undefined ? { skipCache: options.skipCache } : {}),
  });
  if (!compiled.ok) {
    return {
      ok: false,
      routineId: resolved.entry.id,
      relativePath: resolved.entry.relativePath,
      errorMessage: `Routine "${resolved.entry.id}" failed compilation with ${compiled.diagnostics.length} error(s).`,
      diagnostics: compiled.diagnostics,
    };
  }
  return {
    ok: true,
    routineId: resolved.entry.id,
    relativePath: resolved.entry.relativePath,
    cached: compiled.cached,
  };
}

export async function runSkillRoutine(
  options: RunSkillRoutineOptions,
): Promise<RoutineRunResult> {
  const startedAt = Date.now();
  const resolved = await resolveSkillRoutine(options.skill, options.routineId);
  if (!resolved.ok) {
    return {
      ok: false,
      skill: options.skill.name,
      routine: options.routineId ?? "",
      errorCode: "ROUTINE_NOT_FOUND",
      errorMessage: resolved.message,
      completedSteps: [],
      steps: [],
      toolCalls: [],
      logs: [],
      durationMs: Date.now() - startedAt,
    };
  }

  const source = await readFile(resolved.entry.absolutePath, "utf8");
  const compiled = await compileRoutineSource(source, {
    ...(options.definitions ? { definitions: options.definitions } : {}),
    ...(options.skipCache !== undefined ? { skipCache: options.skipCache } : {}),
  });

  if (!compiled.ok) {
    return {
      ok: false,
      skill: options.skill.name,
      routine: resolved.entry.id,
      errorCode: "COMPILE_ERROR",
      errorMessage: `Routine "${resolved.entry.id}" failed TypeScript compilation.`,
      completedSteps: [],
      steps: [],
      toolCalls: [],
      logs: [],
      durationMs: Date.now() - startedAt,
      diagnostics: compiled.diagnostics,
    };
  }

  return executeRoutineInSandbox({
    skill: options.skill.name,
    routine: resolved.entry.id,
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
