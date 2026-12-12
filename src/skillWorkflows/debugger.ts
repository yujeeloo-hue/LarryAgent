import { readFile } from "node:fs/promises";
import { ToolReturnCode } from "../session/returnCodes.js";
import type { JsonObject } from "../session/types.js";
import type { SkillRecord } from "../skills/types.js";
import type { ToolDefinition, ToolExecuteResult } from "../tools/types.js";
import { compileWorkflowSource } from "./compiler.js";
import { resolveSkillWorkflow } from "./discovery.js";
import { executeWorkflowInSandbox } from "./sandbox.js";
import type {
  WorkflowDryRunResult,
  WorkflowMockRule,
  WorkflowTestCase,
  WorkflowTestCaseResult,
  WorkflowTestRunResult,
  WorkflowTestSuite,
} from "./types.js";

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, i) => deepEqual(item, b[i]));
  }
  if (typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a as Record<string, unknown>);
    const kb = Object.keys(b as Record<string, unknown>);
    if (ka.length !== kb.length) return false;
    return ka.every((k) =>
      Object.prototype.hasOwnProperty.call(b, k) &&
      deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
    );
  }
  return false;
}

function subsetMatch(actual: unknown, expected: unknown): boolean {
  if (expected === undefined) return true;
  if (
    expected &&
    typeof expected === "object" &&
    !Array.isArray(expected) &&
    actual &&
    typeof actual === "object" &&
    !Array.isArray(actual)
  ) {
    for (const [k, v] of Object.entries(expected as Record<string, unknown>)) {
      if (!subsetMatch((actual as Record<string, unknown>)[k], v)) return false;
    }
    return true;
  }
  if (typeof expected === "string" && expected.startsWith("re:") && typeof actual === "string") {
    try {
      return new RegExp(expected.slice(3)).test(actual);
    } catch {
      return false;
    }
  }
  return deepEqual(actual, expected);
}

export async function dryRunSkillWorkflow(options: {
  skill: SkillRecord;
  workflowId?: string;
  inputs?: JsonObject;
  workspacePath?: string;
  platform?: NodeJS.Platform;
  mocks: WorkflowMockRule[];
  definitions?: ToolDefinition[];
  signal?: AbortSignal;
  timeoutMs?: number;
  maxToolCalls?: number;
}): Promise<WorkflowDryRunResult> {
  const startedAt = Date.now();
  const resolved = await resolveSkillWorkflow(options.skill, options.workflowId);
  if (!resolved.ok) {
    return {
      run: {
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
      },
      unusedMockIndices: options.mocks.map((_, i) => i),
      unmatchedCalls: [],
    };
  }

  const source = await readFile(resolved.entry.absolutePath, "utf8");
  const compiled = await compileWorkflowSource(source, {
    ...(options.definitions ? { definitions: options.definitions } : {}),
  });

  if (!compiled.ok) {
    return {
      run: {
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
      },
      unusedMockIndices: options.mocks.map((_, i) => i),
      unmatchedCalls: [],
    };
  }

  const usedCounts = options.mocks.map(() => 0);
  const unmatchedCalls: Array<{ index: number; tool: string; args: JsonObject }> = [];
  let callCounter = 0;

  const mockExecutor = async (
    name: string,
    args: JsonObject,
  ): Promise<ToolExecuteResult> => {
    const idx = callCounter;
    callCounter += 1;

    const ruleIndex = options.mocks.findIndex((rule, i) => {
      if (rule.tool !== name) return false;
      if (rule.once && usedCounts[i]! > 0) return false;
      if (rule.matchArgs && !subsetMatch(args, rule.matchArgs)) return false;
      return true;
    });

    if (ruleIndex < 0) {
      unmatchedCalls.push({ index: idx, tool: name, args });
      return {
        returnCode: ToolReturnCode.NotFound,
        content: [
          {
            type: "text",
            text: `No mock rule matched tool "${name}" with args ${JSON.stringify(args)}.`,
          },
        ],
      };
    }

    usedCounts[ruleIndex] = (usedCounts[ruleIndex] ?? 0) + 1;
    const rule = options.mocks[ruleIndex]!;
    const returnCode = rule.returnCode ?? ToolReturnCode.Success;
    const text =
      rule.text !== undefined
        ? rule.text
        : rule.data !== undefined
          ? JSON.stringify(rule.data)
          : "";

    return {
      returnCode,
      content: [{ type: "text", text }],
    };
  };

  const run = await executeWorkflowInSandbox({
    skill: options.skill.name,
    workflow: resolved.entry.id,
    compiledCode: compiled.code,
    inputs: options.inputs ?? {},
    workspacePath: options.workspacePath ?? "/mock/workspace",
    ...(options.platform ? { platform: options.platform } : {}),
    executeTool: mockExecutor,
    mocked: true,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.maxToolCalls !== undefined ? { maxToolCalls: options.maxToolCalls } : {}),
  });

  const unusedMockIndices: number[] = [];
  usedCounts.forEach((count, i) => {
    if (count === 0) unusedMockIndices.push(i);
  });

  return { run, unusedMockIndices, unmatchedCalls };
}

function evaluateTestCase(
  testCase: WorkflowTestCase,
  dry: WorkflowDryRunResult,
): string[] {
  const failures: string[] = [];
  const { run } = dry;
  const { expect } = testCase;

  if (run.ok !== expect.ok) {
    failures.push(
      `Expected ok=${String(expect.ok)}, got ok=${String(run.ok)}${!run.ok ? ` (${run.errorCode}: ${run.errorMessage})` : ""}.`,
    );
  }

  if (expect.errorCode !== undefined) {
    if (run.ok) {
      failures.push(`Expected errorCode "${expect.errorCode}", but workflow succeeded.`);
    } else if (run.errorCode !== expect.errorCode) {
      failures.push(`Expected errorCode "${expect.errorCode}", got "${run.errorCode}".`);
    }
  }

  if (expect.outputEquals !== undefined) {
    if (!run.ok) {
      failures.push("Expected outputEquals, but workflow failed.");
    } else if (!deepEqual(run.output, expect.outputEquals)) {
      failures.push(
        `Output mismatch: expected ${JSON.stringify(expect.outputEquals)}, got ${JSON.stringify(run.output)}.`,
      );
    }
  }

  if (expect.outputContains !== undefined) {
    if (!run.ok) {
      failures.push("Expected outputContains, but workflow failed.");
    } else if (!subsetMatch(run.output, expect.outputContains)) {
      failures.push(
        `Output did not match subset ${JSON.stringify(expect.outputContains)}; actual: ${JSON.stringify(run.output)}.`,
      );
    }
  }

  if (expect.stepsInclude && expect.stepsInclude.length > 0) {
    const labels = new Set(run.steps.map((s) => s.label));
    for (const expectedStep of expect.stepsInclude) {
      if (!labels.has(expectedStep)) {
        failures.push(`Expected step "${expectedStep}" was not executed.`);
      }
    }
  }

  if (expect.minToolCalls !== undefined && run.toolCalls.length < expect.minToolCalls) {
    failures.push(
      `Expected at least ${expect.minToolCalls} tool calls, got ${run.toolCalls.length}.`,
    );
  }

  if (expect.maxToolCalls !== undefined && run.toolCalls.length > expect.maxToolCalls) {
    failures.push(
      `Expected at most ${expect.maxToolCalls} tool calls, got ${run.toolCalls.length}.`,
    );
  }

  return failures;
}

export async function runSkillWorkflowTests(options: {
  skill: SkillRecord;
  workflowId?: string;
  definitions?: ToolDefinition[];
  signal?: AbortSignal;
}): Promise<
  | WorkflowTestRunResult
  | { ok: false; errorMessage: string }
> {
  const resolved = await resolveSkillWorkflow(options.skill, options.workflowId);
  if (!resolved.ok) {
    return { ok: false, errorMessage: resolved.message };
  }
  if (!resolved.entry.testPath) {
    return {
      ok: false,
      errorMessage: `Workflow "${resolved.entry.id}" has no test file (expected workflows/${resolved.entry.id}.test.json).`,
    };
  }

  let suite: WorkflowTestSuite;
  try {
    const raw = JSON.parse(await readFile(resolved.entry.testPath, "utf8")) as unknown;
    if (
      !raw ||
      typeof raw !== "object" ||
      !Array.isArray((raw as WorkflowTestSuite).cases)
    ) {
      return { ok: false, errorMessage: "Test suite JSON must contain a cases[] array." };
    }
    suite = raw as WorkflowTestSuite;
  } catch (err) {
    return {
      ok: false,
      errorMessage: `Failed to parse test file: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const results: WorkflowTestCaseResult[] = [];
  for (const testCase of suite.cases) {
    const dry = await dryRunSkillWorkflow({
      skill: options.skill,
      workflowId: resolved.entry.id,
      ...(testCase.inputs ? { inputs: testCase.inputs } : {}),
      ...(testCase.workspacePath ? { workspacePath: testCase.workspacePath } : {}),
      ...(testCase.platform ? { platform: testCase.platform } : {}),
      mocks: testCase.mocks ?? [],
      ...(options.definitions ? { definitions: options.definitions } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    const failures = evaluateTestCase(testCase, dry);
    results.push({
      name: testCase.name,
      passed: failures.length === 0,
      failures,
      durationMs: dry.run.durationMs,
      unusedMockIndices: dry.unusedMockIndices,
      unmatchedCalls: dry.unmatchedCalls,
      run: dry.run,
    });
  }

  const passed = results.filter((r) => r.passed).length;
  return {
    ok: passed === results.length && results.length > 0,
    skill: options.skill.name,
    workflow: resolved.entry.id,
    total: results.length,
    passed,
    failed: results.length - passed,
    results,
  };
}
