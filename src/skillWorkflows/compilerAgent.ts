import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Session } from "../session/types.js";
import { createSkillProposal } from "../skills/proposals.js";
import type { SkillRecord } from "../skills/types.js";
import type { SkillUsageRow } from "../skills/usage.js";
import type { ToolDefinition } from "../tools/types.js";
import { compileWorkflowSource } from "./compiler.js";
import { runSkillWorkflowTests } from "./debugger.js";
import {
  isValidWorkflowId,
  listSkillWorkflows,
  workflowRelativePath,
  workflowTestRelativePath,
} from "./discovery.js";
import { renderToolSdkSlice } from "./dtsGenerator.js";
import { isWorkflowToolAllowed } from "./toolBridge.js";
import type { WorkflowMode, WorkflowTestSuite } from "./types.js";

export const WORKFLOW_AUTO_MIN_CLEAN_USES = 3;
export const WORKFLOW_COMPILE_COOLDOWN_MS = 14 * 24 * 60 * 60 * 1000;
export const WORKFLOW_MAX_AUTO_CANDIDATES = 2;
export const WORKFLOW_MAX_GENERATE_ATTEMPTS = 4;
export const WORKFLOW_PROPOSAL_REASON_PREFIX = "[workflow-compile]";

const STATE_FILE = ".workflow-compile.json";
const MAX_TRACE_SESSIONS = 3;
const MAX_TRACE_CALLS_PER_SESSION = 20;
const MAX_TRACE_ARG_CHARS = 240;
const MAX_TRACE_RESULT_CHARS = 160;

export type WorkflowCompileState = {
  evaluated: Record<
    string,
    {
      at: number;
      revision: number;
      status: "skipped" | "proposed" | "failed";
      reason: string;
      proposalId?: string;
    }
  >;
};

export type WorkflowTraceEntry = {
  sessionId: string;
  calls: Array<{
    tool: string;
    argsPreview: string;
    returnCode?: number;
    resultPreview?: string;
  }>;
};

export type WorkflowClassification = {
  decision: "skip" | WorkflowMode;
  reason: string;
  workflowId?: string;
  title?: string;
  toolsUsed?: string[];
  plan?: string;
};

export type WorkflowGenerationPayload = {
  workflowTs: string;
  testSuiteJson: string;
  summary: string;
};

export type WorkflowCompileOutcome =
  | {
      status: "skipped";
      skill: string;
      reason: string;
    }
  | {
      status: "proposed";
      skill: string;
      workflowId: string;
      mode: WorkflowMode;
      proposalId: string;
      attempts: number;
      testsPassed: number;
      reason: string;
    }
  | {
      status: "failed";
      skill: string;
      workflowId?: string;
      attempts: number;
      reason: string;
    };

export const WORKFLOW_CLASSIFY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    decision: { type: "string", enum: ["skip", "preflight", "full"] },
    reason: { type: "string" },
    workflowId: { type: "string" },
    title: { type: "string" },
    toolsUsed: { type: "array", items: { type: "string" } },
    plan: { type: "string" },
  },
  required: ["decision", "reason"],
} as const;

export const WORKFLOW_GENERATE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    workflowTs: { type: "string" },
    testSuiteJson: { type: "string" },
    summary: { type: "string" },
  },
  required: ["workflowTs", "testSuiteJson", "summary"],
} as const;

export const WORKFLOW_POSTMORTEM_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    action: {
      type: "string",
      enum: ["downgrade_preflight", "skip_uncompilable", "keep_failed"],
    },
    reason: { type: "string" },
    preflightPlan: { type: "string" },
  },
  required: ["action", "reason"],
} as const;

export type WorkflowPostmortemDecision = {
  action: "downgrade_preflight" | "skip_uncompilable" | "keep_failed";
  reason: string;
  preflightPlan?: string;
};

const ALLOWED_MOCK_KEYS = new Set([
  "tool",
  "matchArgs",
  "returnCode",
  "text",
  "data",
  "once",
]);

const ALLOWED_EXPECT_KEYS = new Set([
  "ok",
  "errorCode",
  "outputEquals",
  "outputContains",
  "stepsInclude",
  "minToolCalls",
  "maxToolCalls",
]);

export async function loadWorkflowCompileState(
  skillsRoot: string,
): Promise<WorkflowCompileState> {
  try {
    const raw = JSON.parse(
      await readFile(join(skillsRoot, STATE_FILE), "utf8"),
    ) as Partial<WorkflowCompileState>;
    return {
      evaluated:
        raw.evaluated && typeof raw.evaluated === "object"
          ? raw.evaluated
          : {},
    };
  } catch {
    return { evaluated: {} };
  }
}

export async function saveWorkflowCompileState(
  skillsRoot: string,
  state: WorkflowCompileState,
): Promise<void> {
  await mkdir(skillsRoot, { recursive: true });
  const target = join(skillsRoot, STATE_FILE);
  const temp = `${target}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  await rename(temp, target);
}

export function pruneWorkflowCompileState(
  state: WorkflowCompileState,
  input: {
    recordsById: ReadonlyMap<string, SkillRecord>;
    activeWorkflowSkillIds: ReadonlySet<string>;
    now: number;
    ttlMs?: number;
  },
): { state: WorkflowCompileState; removedCount: number } {
  const ttlMs = input.ttlMs ?? WORKFLOW_COMPILE_COOLDOWN_MS;
  const kept: WorkflowCompileState["evaluated"] = {};
  let removedCount = 0;

  for (const [skillId, entry] of Object.entries(state.evaluated)) {
    const record = input.recordsById.get(skillId);
    const expired = input.now - entry.at >= ttlMs;
    const staleRevision = !record || record.revision !== entry.revision;
    const deprecated = !record || record.status === "deprecated";
    const hasWorkflow = input.activeWorkflowSkillIds.has(skillId);
    if (expired || staleRevision || deprecated || hasWorkflow) {
      removedCount += 1;
      continue;
    }
    kept[skillId] = entry;
  }

  return { state: { evaluated: kept }, removedCount };
}

function clip(text: string, max: number): string {
  const single = text.replace(/\s+/g, " ").trim();
  return single.length <= max ? single : `${single.slice(0, max)}…`;
}

export function extractSkillSessionTraces(
  skillName: string,
  usageRows: SkillUsageRow[],
  getSession?: (sessionId: string) => Session | undefined,
): WorkflowTraceEntry[] {
  if (!getSession) return [];
  const cleanSessions = usageRows
    .filter((r) => r.outcome === "idle" && (r.errorsAfter ?? 0) === 0)
    .map((r) => r.sessionId);
  const uniqueSessionIds = [...new Set(cleanSessions)].slice(0, MAX_TRACE_SESSIONS);
  const traces: WorkflowTraceEntry[] = [];

  for (const sessionId of uniqueSessionIds) {
    const session = getSession(sessionId);
    if (!session || session.messages.length === 0) continue;

    const resultsByCallId = new Map<string, { returnCode: number; preview: string }>();
    for (const msg of session.messages) {
      if (msg.role !== "tool") continue;
      for (const part of msg.parts) {
        if (part.type !== "tool_result") continue;
        const text = part.content
          .filter((c): c is { type: "text"; text: string } => c.type === "text")
          .map((c) => c.text)
          .join("\n");
        resultsByCallId.set(part.toolCallId, {
          returnCode: part.returnCode,
          preview: clip(text, MAX_TRACE_RESULT_CHARS),
        });
      }
    }

    let seenSkillRead = false;
    const calls: WorkflowTraceEntry["calls"] = [];
    for (const msg of session.messages) {
      if (msg.role !== "assistant") continue;
      for (const part of msg.parts) {
        if (part.type !== "tool_call") continue;
        const toolName =
          part.name === "tool_call" &&
          part.arguments &&
          typeof part.arguments.name === "string"
            ? part.arguments.name
            : part.name;
        const toolArgs =
          part.name === "tool_call" &&
          part.arguments &&
          typeof part.arguments.arguments === "object" &&
          part.arguments.arguments !== null
            ? part.arguments.arguments
            : part.arguments;

        if (toolName === "read_skill") {
          const ref =
            toolArgs && typeof (toolArgs as Record<string, unknown>).name === "string"
              ? String((toolArgs as Record<string, unknown>).name)
              : "";
          if (!ref || ref === skillName) seenSkillRead = true;
          continue;
        }
        if (!seenSkillRead) continue;
        if (!isWorkflowToolAllowed(toolName)) continue;

        const res = resultsByCallId.get(part.id);
        calls.push({
          tool: toolName,
          argsPreview: clip(JSON.stringify(toolArgs ?? {}), MAX_TRACE_ARG_CHARS),
          ...(res
            ? { returnCode: res.returnCode, resultPreview: res.preview }
            : {}),
        });
        if (calls.length >= MAX_TRACE_CALLS_PER_SESSION) break;
      }
      if (calls.length >= MAX_TRACE_CALLS_PER_SESSION) break;
    }

    if (calls.length > 0) {
      traces.push({ sessionId, calls });
    }
  }
  return traces;
}

export async function selectWorkflowCandidates(input: {
  records: SkillRecord[];
  recentUsage: (skillId: string) => SkillUsageRow[];
  openReads: ReadonlySet<string>;
  state: WorkflowCompileState;
  now: number;
  maxCandidates?: number;
  minCleanUses?: number;
}): Promise<SkillRecord[]> {
  const max = input.maxCandidates ?? WORKFLOW_MAX_AUTO_CANDIDATES;
  const minClean = input.minCleanUses ?? WORKFLOW_AUTO_MIN_CLEAN_USES;
  const scored: Array<{ skill: SkillRecord; cleanUses: number }> = [];

  for (const skill of input.records) {
    if (!skill.enabled || skill.status !== "active") continue;
    if (input.openReads.has(skill.id)) continue;

    const existing = await listSkillWorkflows(skill);
    if (existing.length > 0) continue;

    const prev = input.state.evaluated[skill.id];
    if (
      prev &&
      prev.revision === skill.revision &&
      input.now - prev.at < WORKFLOW_COMPILE_COOLDOWN_MS
    ) {
      continue;
    }

    const rows = input.recentUsage(skill.id);
    const cleanUses = rows.filter(
      (r) => r.outcome === "idle" && (r.errorsAfter ?? 0) === 0,
    ).length;
    if (cleanUses < minClean) continue;

    scored.push({ skill, cleanUses });
  }

  scored.sort((a, b) => b.cleanUses - a.cleanUses);
  return scored.slice(0, max).map((s) => s.skill);
}

function parseClassification(raw: string): WorkflowClassification | null {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    const decision = obj.decision;
    if (decision !== "skip" && decision !== "preflight" && decision !== "full") {
      return null;
    }
    const reason = typeof obj.reason === "string" ? obj.reason.trim() : "";
    if (!reason) return null;
    const workflowId =
      typeof obj.workflowId === "string" ? obj.workflowId.trim() : undefined;
    const title = typeof obj.title === "string" ? obj.title.trim() : undefined;
    const plan = typeof obj.plan === "string" ? obj.plan.trim() : undefined;
    const toolsUsed = Array.isArray(obj.toolsUsed)
      ? obj.toolsUsed.filter(
          (t): t is string => typeof t === "string" && isWorkflowToolAllowed(t),
        )
      : undefined;
    return {
      decision,
      reason: reason.slice(0, 240),
      ...(workflowId ? { workflowId } : {}),
      ...(title ? { title } : {}),
      ...(toolsUsed ? { toolsUsed } : {}),
      ...(plan ? { plan } : {}),
    };
  } catch {
    return null;
  }
}

function parseGeneration(raw: string): WorkflowGenerationPayload | null {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (
      typeof obj.workflowTs !== "string" ||
      typeof obj.testSuiteJson !== "string" ||
      typeof obj.summary !== "string"
    ) {
      return null;
    }
    return {
      workflowTs: obj.workflowTs.trim(),
      testSuiteJson: obj.testSuiteJson.trim(),
      summary: obj.summary.trim().slice(0, 240),
    };
  } catch {
    return null;
  }
}

function normalizeWorkflowId(raw: string | undefined, mode: WorkflowMode): string {
  const cleaned = (raw ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  if (cleaned && isValidWorkflowId(cleaned)) return cleaned;
  return mode === "preflight" ? "preflight" : "run";
}

function buildClassifyUserPrompt(
  skill: SkillRecord,
  traces: WorkflowTraceEntry[],
): string {
  const parts: string[] = [
    `Skill: ${skill.name}`,
    `Description: ${skill.description}`,
    `Supporting files: ${skill.files.length > 0 ? skill.files.join(", ") : "none"}`,
    "",
    "--- SKILL.md ---",
    skill.body.slice(0, 10_000),
  ];
  if (traces.length > 0) {
    parts.push("", "--- Recent successful session tool-call traces ---");
    for (const trace of traces) {
      parts.push(`Session ${trace.sessionId} (${trace.calls.length} calls):`);
      for (const c of trace.calls) {
        parts.push(
          `  - ${c.tool}(${c.argsPreview}) -> rc=${String(c.returnCode ?? "?")}${c.resultPreview ? ` ${c.resultPreview}` : ""}`,
        );
      }
    }
  } else {
    parts.push("", "(No recorded session tool-call traces yet.)");
  }
  return parts.join("\n");
}

function buildGenerateUserPrompt(input: {
  skill: SkillRecord;
  classification: WorkflowClassification;
  mode: WorkflowMode;
  workflowId: string;
  planText: string;
  sdk: { runtimeDts: string; toolsDts: string };
  traces: WorkflowTraceEntry[];
  repairFeedback?: string;
  previousWorkflowTs?: string;
  previousTestSuiteJson?: string;
}): string {
  const parts: string[] = [
    `Skill: ${input.skill.name}`,
    `Target workflow id: ${input.workflowId}`,
    `Target mode: ${input.mode}`,
    `Target title: ${input.classification.title ?? input.workflowId}`,
    `Plan: ${input.planText}`,
    "",
    "--- runtime.d.ts ---",
    input.sdk.runtimeDts,
    "--- tools.d.ts ---",
    input.sdk.toolsDts,
    "--- SKILL.md ---",
    input.skill.body.slice(0, 10_000),
  ];
  if (input.traces.length > 0) {
    parts.push("", "--- Real session tool-call examples ---");
    for (const trace of input.traces.slice(0, 2)) {
      for (const c of trace.calls.slice(0, 12)) {
        parts.push(
          `  - ${c.tool}(${c.argsPreview}) -> rc=${String(c.returnCode ?? "?")}${c.resultPreview ? ` => ${c.resultPreview}` : ""}`,
        );
      }
    }
  }
  if (input.previousWorkflowTs) {
    parts.push("", "--- Previous attempt workflowTs ---", input.previousWorkflowTs.slice(0, 12_000));
  }
  if (input.previousTestSuiteJson) {
    parts.push("", "--- Previous attempt testSuiteJson ---", input.previousTestSuiteJson.slice(0, 12_000));
  }
  if (input.repairFeedback) {
    parts.push("", "--- Previous attempt failed; fix ALL issues below ---", input.repairFeedback);
  }
  return parts.join("\n");
}

function validateTestSuiteShape(suite: WorkflowTestSuite): string[] {
  const errors: string[] = [];
  if (suite.cases.length < 2) {
    errors.push(
      "testSuiteJson must contain at least 2 test cases (happy path + failure or alternate branch).",
    );
  }
  if (!suite.cases.some((c) => c.expect?.ok === true)) {
    errors.push(
      "testSuiteJson must include at least one happy-path test case with expect.ok = true.",
    );
  }
  suite.cases.forEach((tc, ci) => {
    const label = tc?.name ? `Case "${tc.name}"` : `cases[${ci}]`;
    if (!tc || typeof tc !== "object") {
      errors.push(`${label} must be an object.`);
      return;
    }
    if (!Array.isArray(tc.mocks)) {
      errors.push(`${label} must have a mocks[] array.`);
    } else {
      tc.mocks.forEach((m, mi) => {
        if (!m || typeof m !== "object" || Array.isArray(m)) {
          errors.push(`${label}.mocks[${mi}] must be an object.`);
          return;
        }
        const rec = m as Record<string, unknown>;
        if (typeof rec.tool !== "string" || !rec.tool.trim()) {
          errors.push(`${label}.mocks[${mi}] requires a non-empty "tool" string.`);
        }
        for (const key of Object.keys(rec)) {
          if (!ALLOWED_MOCK_KEYS.has(key)) {
            errors.push(
              `${label}.mocks[${mi}] has unknown key "${key}". Allowed mock keys are ONLY: tool, matchArgs, returnCode, data (JSON), text (string), once.`,
            );
          }
        }
      });
    }
    if (!tc.expect || typeof tc.expect !== "object" || Array.isArray(tc.expect)) {
      errors.push(`${label} requires an "expect" object with boolean "ok".`);
    } else {
      const exp = tc.expect as Record<string, unknown>;
      if (typeof exp.ok !== "boolean") {
        errors.push(`${label}.expect.ok must be a boolean.`);
      }
      for (const key of Object.keys(exp)) {
        if (!ALLOWED_EXPECT_KEYS.has(key)) {
          errors.push(
            `${label}.expect has unknown key "${key}". Allowed keys: ok, errorCode, outputEquals, outputContains, stepsInclude, minToolCalls, maxToolCalls.`,
          );
        }
      }
    }
  });
  return errors;
}

async function verifyGeneratedArtifacts(input: {
  skill: SkillRecord;
  workflowId: string;
  workflowTs: string;
  testSuiteJson: string;
  definitions?: ToolDefinition[];
}): Promise<
  | { ok: true; passed: number }
  | { ok: false; feedback: string }
> {
  const compiled = await compileWorkflowSource(input.workflowTs, {
    ...(input.definitions ? { definitions: input.definitions } : {}),
    skipCache: true,
  });
  if (!compiled.ok) {
    const diagLines = compiled.diagnostics.map(
      (d) => `L${d.line}:${d.col} [${d.code}] ${d.message}`,
    );
    return {
      ok: false,
      feedback: `TypeScript compilation failed:\n${diagLines.join("\n")}`,
    };
  }

  let suite: WorkflowTestSuite;
  try {
    const parsed = JSON.parse(input.testSuiteJson) as unknown;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      (parsed as WorkflowTestSuite).version !== 1 ||
      !Array.isArray((parsed as WorkflowTestSuite).cases)
    ) {
      return {
        ok: false,
        feedback: 'testSuiteJson must be valid JSON: { "version": 1, "cases": [...] }.',
      };
    }
    suite = parsed as WorkflowTestSuite;
  } catch (err) {
    return {
      ok: false,
      feedback: `testSuiteJson parse error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const shapeErrors = validateTestSuiteShape(suite);
  if (shapeErrors.length > 0) {
    return {
      ok: false,
      feedback: `Invalid testSuiteJson schema:\n${shapeErrors.join("\n")}`,
    };
  }

  const tempDir = await mkdtemp(join(tmpdir(), "jb-wf-verify-"));
  try {
    const wfRel = workflowRelativePath(input.workflowId);
    const testRel = workflowTestRelativePath(input.workflowId);
    await mkdir(join(tempDir, "workflows"), { recursive: true });
    await writeFile(join(tempDir, wfRel), input.workflowTs, "utf8");
    await writeFile(join(tempDir, testRel), input.testSuiteJson, "utf8");

    const stagedSkill: SkillRecord = {
      ...input.skill,
      directory: tempDir,
      files: [wfRel, testRel],
    };

    const testResult = await runSkillWorkflowTests({
      skill: stagedSkill,
      workflowId: input.workflowId,
      ...(input.definitions ? { definitions: input.definitions } : {}),
    });

    if (!("results" in testResult)) {
      return { ok: false, feedback: testResult.errorMessage };
    }

    const problemLines: string[] = [];
    for (const r of testResult.results) {
      if (!r.passed || r.unmatchedCalls.length > 0) {
        if (!r.passed) {
          problemLines.push(`Case "${r.name}" FAILED: ${r.failures.join("; ")}`);
        }
        if (r.unmatchedCalls.length > 0) {
          problemLines.push(
            `Case "${r.name}" unmatched tool calls: ${r.unmatchedCalls.map((u) => `${u.tool}(${JSON.stringify(u.args)})`).join(", ")}`,
          );
        }
        if (r.unusedMockIndices.length > 0) {
          problemLines.push(
            `Case "${r.name}" unused mock indices: [${r.unusedMockIndices.join(", ")}]`,
          );
        }
        if (r.run.toolCalls.length > 0) {
          const traceLines = r.run.toolCalls
            .slice(0, 8)
            .map(
              (tc) =>
                `  #${tc.index} [${tc.step ?? "-"}] ${tc.tool}(${clip(JSON.stringify(tc.args), 160)}) -> rc=${tc.returnCode} preview=${clip(tc.resultPreview, 160)}`,
            );
          problemLines.push(`Case "${r.name}" toolCalls trace:\n${traceLines.join("\n")}`);
        }
      }
    }
    if (problemLines.length > 0) {
      return {
        ok: false,
        feedback: `Mock sandbox tests failed:\n${problemLines.join("\n")}`,
      };
    }

    return { ok: true, passed: testResult.passed };
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

function parsePostmortem(raw: string): WorkflowPostmortemDecision | null {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    const action = obj.action;
    if (
      action !== "downgrade_preflight" &&
      action !== "skip_uncompilable" &&
      action !== "keep_failed"
    ) {
      return null;
    }
    const reason = typeof obj.reason === "string" ? obj.reason.trim() : "";
    if (!reason) return null;
    const preflightPlan =
      typeof obj.preflightPlan === "string" ? obj.preflightPlan.trim() : undefined;
    return {
      action,
      reason: reason.slice(0, 360),
      ...(preflightPlan ? { preflightPlan } : {}),
    };
  } catch {
    return null;
  }
}

function conciseFailureReason(feedback: string): string {
  const firstLine = feedback
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 2)
    .join(" ");
  return firstLine.length <= 360 ? firstLine : `${firstLine.slice(0, 357)}…`;
}

export type CompleteJsonFn = (input: {
  systemPrompt: string;
  userPrompt: string;
  schemaName: string;
  schema: Record<string, unknown>;
  purpose: string;
}) => Promise<string>;

export async function compileSkillToWorkflowProposal(input: {
  skill: SkillRecord;
  traces: WorkflowTraceEntry[];
  classifySystemPrompt: string;
  generateSystemPrompt: string;
  postmortemSystemPrompt?: string;
  completeJson: CompleteJsonFn;
  definitions?: ToolDefinition[];
  maxAttempts?: number;
  now?: number;
}): Promise<WorkflowCompileOutcome> {
  const maxAttempts = input.maxAttempts ?? WORKFLOW_MAX_GENERATE_ATTEMPTS;

  const rawClassify = await input.completeJson({
    systemPrompt: input.classifySystemPrompt,
    userPrompt: buildClassifyUserPrompt(input.skill, input.traces),
    schemaName: "skill_workflow_classify",
    schema: WORKFLOW_CLASSIFY_SCHEMA as unknown as Record<string, unknown>,
    purpose: "skill_workflow_classify",
  });
  const classification = parseClassification(rawClassify);
  if (!classification) {
    return {
      status: "failed",
      skill: input.skill.name,
      attempts: 0,
      reason: "Unparseable classification response from model.",
    };
  }
  if (classification.decision === "skip") {
    return {
      status: "skipped",
      skill: input.skill.name,
      reason: classification.reason,
    };
  }

  const traceTools = input.traces.flatMap((t) => t.calls.map((c) => c.tool));
  const requestedTools = [
    ...new Set([
      ...(classification.toolsUsed ?? []),
      ...traceTools,
      "read_file",
      "run_shell",
      "get_current_time",
    ]),
  ];
  const sdk = renderToolSdkSlice(requestedTools, input.definitions);

  const runGenerationCycle = async (cycle: {
    mode: WorkflowMode;
    workflowId: string;
    planText: string;
    attempts: number;
  }): Promise<
    | { ok: true; proposalId: string; attempts: number; testsPassed: number; reason: string }
    | { ok: false; attempts: number; feedback: string }
  > => {
    let repairFeedback: string | undefined;
    let previousWorkflowTs: string | undefined;
    let previousTestSuiteJson: string | undefined;
    let lastFeedback = "Workflow generation did not converge.";

    for (let attempt = 1; attempt <= cycle.attempts; attempt += 1) {
      const rawGen = await input.completeJson({
        systemPrompt: input.generateSystemPrompt,
        userPrompt: buildGenerateUserPrompt({
          skill: input.skill,
          classification,
          mode: cycle.mode,
          workflowId: cycle.workflowId,
          planText: cycle.planText,
          sdk,
          traces: input.traces,
          ...(repairFeedback ? { repairFeedback } : {}),
          ...(previousWorkflowTs ? { previousWorkflowTs } : {}),
          ...(previousTestSuiteJson ? { previousTestSuiteJson } : {}),
        }),
        schemaName: "skill_workflow_generate",
        schema: WORKFLOW_GENERATE_SCHEMA as unknown as Record<string, unknown>,
        purpose: "skill_workflow_generate",
      });

      const generated = parseGeneration(rawGen);
      if (!generated) {
        repairFeedback = "Output must be valid JSON with workflowTs, testSuiteJson, and summary strings.";
        lastFeedback = repairFeedback;
        continue;
      }

      previousWorkflowTs = generated.workflowTs;
      previousTestSuiteJson = generated.testSuiteJson;

      const verified = await verifyGeneratedArtifacts({
        skill: input.skill,
        workflowId: cycle.workflowId,
        workflowTs: generated.workflowTs,
        testSuiteJson: generated.testSuiteJson,
        ...(input.definitions ? { definitions: input.definitions } : {}),
      });

      if (!verified.ok) {
        repairFeedback = verified.feedback;
        lastFeedback = verified.feedback;
        continue;
      }

      const wfRel = workflowRelativePath(cycle.workflowId);
      const testRel = workflowTestRelativePath(cycle.workflowId);
      const reason = `${WORKFLOW_PROPOSAL_REASON_PREFIX} Add ${cycle.mode} workflow "${cycle.workflowId}" (${verified.passed}/${verified.passed} mock tests passed): ${generated.summary}`.slice(
        0,
        300,
      );

      const proposal = await createSkillProposal({
        payload: {
          kind: "update",
          targetId: input.skill.id,
          name: input.skill.name,
          description: input.skill.description,
          body: input.skill.body,
          ...(input.skill.project !== undefined ? { project: input.skill.project } : {}),
          files: [
            { path: wfRel, content: generated.workflowTs },
            { path: testRel, content: generated.testSuiteJson },
          ],
        },
        targets: [input.skill],
        reason,
        actor: "reflector",
        ...(input.now !== undefined ? { now: input.now } : {}),
      });

      return {
        ok: true,
        proposalId: proposal.id,
        attempts: attempt,
        testsPassed: verified.passed,
        reason,
      };
    }

    return { ok: false, attempts: cycle.attempts, feedback: lastFeedback };
  };

  const primaryMode = classification.decision;
  const primaryId = normalizeWorkflowId(classification.workflowId, primaryMode);
  const primary = await runGenerationCycle({
    mode: primaryMode,
    workflowId: primaryId,
    planText: classification.plan ?? classification.reason,
    attempts: maxAttempts,
  });

  if (primary.ok) {
    return {
      status: "proposed",
      skill: input.skill.name,
      workflowId: primaryId,
      mode: primaryMode,
      proposalId: primary.proposalId,
      attempts: primary.attempts,
      testsPassed: primary.testsPassed,
      reason: primary.reason,
    };
  }

  let totalAttempts = primary.attempts;
  let finalFeedback = primary.feedback;
  let finalWorkflowId = primaryId;

  if (input.postmortemSystemPrompt) {
    try {
      const rawPm = await input.completeJson({
        systemPrompt: input.postmortemSystemPrompt,
        userPrompt: [
          `Skill: ${input.skill.name}`,
          `Attempted mode: ${primaryMode}`,
          `Attempted workflowId: ${primaryId}`,
          `Initial plan: ${classification.plan ?? classification.reason}`,
          "",
          "--- Final failure diagnostics ---",
          finalFeedback.slice(0, 3000),
          "",
          "--- SKILL.md ---",
          input.skill.body.slice(0, 8000),
        ].join("\n"),
        schemaName: "skill_workflow_postmortem",
        schema: WORKFLOW_POSTMORTEM_SCHEMA as unknown as Record<string, unknown>,
        purpose: "skill_workflow_postmortem",
      });
      const pm = parsePostmortem(rawPm);
      if (pm?.action === "skip_uncompilable") {
        return {
          status: "skipped",
          skill: input.skill.name,
          reason: pm.reason,
        };
      }
      if (pm?.action === "downgrade_preflight" && primaryMode === "full") {
        const preflightId = "preflight";
        const fallback = await runGenerationCycle({
          mode: "preflight",
          workflowId: preflightId,
          planText: pm.preflightPlan || pm.reason,
          attempts: Math.max(2, Math.min(3, maxAttempts)),
        });
        totalAttempts += fallback.attempts;
        if (fallback.ok) {
          return {
            status: "proposed",
            skill: input.skill.name,
            workflowId: preflightId,
            mode: "preflight",
            proposalId: fallback.proposalId,
            attempts: totalAttempts,
            testsPassed: fallback.testsPassed,
            reason: fallback.reason,
          };
        }
        finalWorkflowId = preflightId;
        finalFeedback = fallback.feedback;
      } else if (pm?.action === "keep_failed") {
        return {
          status: "failed",
          skill: input.skill.name,
          workflowId: finalWorkflowId,
          attempts: totalAttempts,
          reason: pm.reason,
        };
      }
    } catch {
    }
  }

  return {
    status: "failed",
    skill: input.skill.name,
    workflowId: finalWorkflowId,
    attempts: totalAttempts,
    reason: conciseFailureReason(finalFeedback),
  };
}
