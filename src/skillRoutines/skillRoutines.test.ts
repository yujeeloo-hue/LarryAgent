import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runTools } from "../agent/runTools.js";
import { ToolReturnCode } from "../session/returnCodes.js";
import type { JsonObject, Session } from "../session/types.js";
import {
  configureSkillPersistence,
  configureSkillsRoot,
  skillManager,
} from "../skills/manager.js";
import { configureToolsConfigRoot } from "../toolsConfig/store.js";
import type { SkillRecord } from "../skills/types.js";
import { registerBuiltins } from "../tools/index.js";
import { SHELL_TOOL_NAME } from "../tools/shellToolName.js";
import { getTool, listTools, upsertTool } from "../tools/registry.js";
import type { PermissionGateState, ToolDefinition } from "../tools/types.js";
import {
  checkSkillRoutine,
  checkStaticSourceGuards,
  compileRoutineSource,
  configureSkillRoutineCache,
  dryRunSkillRoutine,
  executeRoutineInSandbox,
  listSkillRoutines,
  renderToolSdkSlice,
  runSkillRoutine,
  runSkillRoutineTests,
} from "./index.js";

registerBuiltins();

const SAMPLE_DEFS: ToolDefinition[] = [
  {
    name: "get_current_time",
    description: "Get current local time.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    defaultPermissionLevel: 0,
  },
  {
    name: "run_shell",
    description: "Run a shell command.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string" },
        cwd: { type: "string" },
      },
      required: ["command"],
      additionalProperties: false,
    },
    defaultPermissionLevel: 1,
  },
  {
    name: "read_file",
    description: "Read a file.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string" },
        offset: { type: "integer" },
        limit: { type: "integer" },
      },
      required: ["path"],
      additionalProperties: false,
    },
    defaultPermissionLevel: 0,
  },
  {
    name: "run_skill_routine",
    description: "Forbidden recursive tool.",
    parameters: { type: "object", properties: { skill: { type: "string" } }, required: ["skill"] },
    defaultPermissionLevel: 0,
  },
];

async function makeTempSkill(
  name: string,
  files: Record<string, string>,
): Promise<{ root: string; skill: SkillRecord }> {
  const root = await mkdtemp(join(tmpdir(), "jb-rt-test-"));
  const dir = join(root, name);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "SKILL.md"),
    `---\nname: ${name}\ndescription: Test skill\n---\n\n# ${name}\n`,
    "utf8",
  );
  const relFiles: string[] = [];
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    await mkdir(join(abs, ".."), { recursive: true });
    await writeFile(abs, content, "utf8");
    relFiles.push(rel);
  }
  return {
    root,
    skill: {
      id: `skill-${name}`,
      name,
      enabled: true,
      description: "Test skill",
      body: `# ${name}`,
      path: join(dir, "SKILL.md"),
      directory: dir,
      files: relFiles,
      origin: "user",
      status: "active",
      lifecycle: "active",
      governance: "propose_only",
      revision: 1,
    },
  };
}

test("dtsGenerator emits typed signatures and strips forbidden tools", () => {
  const slice = renderToolSdkSlice(["run_shell", "get_current_time", "run_skill_routine"], SAMPLE_DEFS);
  assert.deepEqual(slice.includedTools, ["get_current_time", "run_shell"]);
  assert.deepEqual(slice.missingTools, ["run_skill_routine"]);
  assert.match(slice.toolsDts, /run_shell\(args: \{ command: string; cwd\?: string; \}\)/);
  assert.match(slice.toolsDts, /get_current_time\(args\?: Record<string, never>\)/);
  assert.doesNotMatch(slice.toolsDts, /run_skill_routine/);
  assert.match(slice.runtimeDts, /interface RoutineContext/);
  assert.match(slice.runtimeDts, /type WorkflowContext/);
});

test("compiler checks static guards, catches TS errors, compiles and caches", async () => {
  const cacheRoot = await mkdtemp(join(tmpdir(), "jb-rt-cache-"));
  configureSkillRoutineCache(cacheRoot);
  try {
    const guardIssues = checkStaticSourceGuards('import fs from "node:fs"; export const meta = {};');
    assert.ok(guardIssues.some((d) => d.code === "RT001"));
    assert.ok(guardIssues.some((d) => d.code === "RT011"));

    const badTypeSource = [
      'export const meta = { id: "bad", title: "Bad", description: "", mode: "full" as const };',
      "export async function run(ctx: RoutineContext) {",
      "  await ctx.tools.run_shell({ command: 123 });",
      "  return process.cwd();",
      "}",
    ].join("\n");
    const badRes = await compileRoutineSource(badTypeSource, {
      definitions: SAMPLE_DEFS,
      skipCache: true,
    });
    assert.equal(badRes.ok, false);
    if (!badRes.ok) {
      assert.ok(badRes.diagnostics.length >= 2);
      assert.ok(badRes.diagnostics.some((d) => d.message.includes("number") || d.code === "TS2322"));
      assert.ok(badRes.diagnostics.some((d) => d.message.includes("process") || d.code === "TS2304"));
    }

    const goodSource = [
      'export const meta = { id: "good", title: "Good", description: "ok", mode: "full" as const };',
      "export async function run(ctx: RoutineContext) {",
      '  const res = await ctx.tools.run_shell({ command: "echo hi" });',
      "  return { ok: res.ok, text: res.text };",
      "}",
    ].join("\n");
    const first = await compileRoutineSource(goodSource, {
      definitions: SAMPLE_DEFS,
      skipCache: true,
    });
    assert.equal(first.ok, true);
    if (first.ok) {
      assert.equal(first.cached, false);
      assert.match(first.code, /exports\.run/);
    }
    const second = await compileRoutineSource(goodSource, {
      definitions: SAMPLE_DEFS,
    });
    assert.equal(second.ok, true);
    if (second.ok) {
      assert.equal(second.cached, true);
    }
  } finally {
    configureSkillRoutineCache(null);
    await rm(cacheRoot, { recursive: true, force: true });
  }
});

test("legacy workflows/*.ts files using WorkflowContext remain discoverable and runnable", async () => {
  const cacheRoot = await mkdtemp(join(tmpdir(), "jb-rt-legacy-cache-"));
  configureSkillRoutineCache(cacheRoot);
  const { root, skill } = await makeTempSkill("legacy-skill", {
    "workflows/ping.ts": [
      'export const meta: WorkflowMeta = { id: "ping", title: "Legacy Ping", description: "Legacy workflow", mode: "full" };',
      "export async function run(ctx: WorkflowContext) {",
      '  const res = await ctx.tools.run_shell({ command: "echo legacy" });',
      "  return { ok: res.ok, text: res.text };",
      "}",
    ].join("\n"),
    "workflows/ping.test.json": JSON.stringify({
      version: 1,
      cases: [
        {
          name: "legacy ok",
          mocks: [{ tool: "run_shell", text: "legacy" }],
          expect: { ok: true, outputEquals: { ok: true, text: "legacy" } },
        },
      ],
    }),
  });
  try {
    const listed = await listSkillRoutines(skill);
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.id, "ping");
    assert.equal(listed[0]?.relativePath, "workflows/ping.ts");
    assert.ok(listed[0]?.testPath?.endsWith("workflows\\ping.test.json") || listed[0]?.testPath?.endsWith("workflows/ping.test.json"));

    const testRun = await runSkillRoutineTests({ skill, routineId: "ping", definitions: SAMPLE_DEFS });
    assert.equal(testRun.ok, true);

    const execRes = await runSkillRoutine({
      skill,
      routineId: "ping",
      workspacePath: "/tmp",
      definitions: SAMPLE_DEFS,
      executeTool: async () => ({
        returnCode: ToolReturnCode.Success,
        content: [{ type: "text", text: "legacy-live" }],
      }),
    });
    assert.equal(execRes.ok, true);
    if (execRes.ok) {
      assert.deepEqual(execRes.output, { ok: true, text: "legacy-live" });
    }
  } finally {
    configureSkillRoutineCache(null);
    await rm(root, { recursive: true, force: true });
    await rm(cacheRoot, { recursive: true, force: true });
  }
});

test("sandbox runs async tool calls, validates input defaults, traces steps, and handles ctx.fail", async () => {
  const cacheRoot = await mkdtemp(join(tmpdir(), "jb-rt-cache-"));
  configureSkillRoutineCache(cacheRoot);
  try {
    const source = [
      "export const meta = {",
      '  id: "demo",',
      '  title: "Demo",',
      '  description: "Demo routine",',
      '  mode: "full" as const,',
      "  inputSchema: {",
      '    type: "object",',
      "    properties: {",
      '      target: { type: "string", default: "world" },',
      '      failAtSecond: { type: "boolean", default: false },',
      "    },",
      "    additionalProperties: false,",
      "  },",
      "};",
      "export async function run(ctx: RoutineContext<{ target?: string; failAtSecond?: boolean }>) {",
      '  const first = await ctx.step("Check time", async () => {',
      "    const t = await ctx.tools.get_current_time();",
      "    return t.data;",
      "  });",
      '  ctx.log("time checked");',
      '  const second = await ctx.step("Run command", async () => {',
      "    if (ctx.input.failAtSecond) {",
      '      throw ctx.fail("STEP2_ABORT", "Forced failure at step 2", { target: ctx.input.target });',
      "    }",
      '    const out = await ctx.tools.run_shell({ command: `echo ${ctx.input.target}` });',
      "    return out.text;",
      "  });",
      "  return { target: ctx.input.target, first, second };",
      "}",
    ].join("\n");

    const compiled = await compileRoutineSource(source, { definitions: SAMPLE_DEFS });
    assert.equal(compiled.ok, true);
    if (!compiled.ok) return;

    const events: string[] = [];
    const okRun = await executeRoutineInSandbox({
      skill: "demo-skill",
      routine: "demo",
      compiledCode: compiled.code,
      inputs: {},
      workspacePath: "/tmp/ws",
      onStep: (ev) => events.push(`${ev.step}:${ev.status}`),
      executeTool: async (name) => {
        if (name === "get_current_time") {
          return {
            returnCode: ToolReturnCode.Success,
            content: [{ type: "text", text: JSON.stringify({ iso: "2026-11-28T10:00:00Z" }) }],
          };
        }
        return {
          returnCode: ToolReturnCode.Success,
          content: [{ type: "text", text: "world" }],
        };
      },
    });
    assert.equal(okRun.ok, true);
    if (okRun.ok) {
      assert.deepEqual(okRun.output, {
        target: "world",
        first: { iso: "2026-11-28T10:00:00Z" },
        second: "world",
      });
      assert.equal(okRun.steps.length, 2);
      assert.equal(okRun.toolCalls.length, 2);
      assert.deepEqual(okRun.logs, ["time checked"]);
      assert.deepEqual(events, [
        "Check time:running",
        "Check time:ok",
        "Run command:running",
        "Run command:ok",
      ]);
    }

    const failRun = await executeRoutineInSandbox({
      skill: "demo-skill",
      routine: "demo",
      compiledCode: compiled.code,
      inputs: { failAtSecond: true },
      workspacePath: "/tmp/ws",
      executeTool: async () => ({
        returnCode: ToolReturnCode.Success,
        content: [{ type: "text", text: JSON.stringify({ iso: "2026-11-28T10:00:00Z" }) }],
      }),
    });
    assert.equal(failRun.ok, false);
    if (!failRun.ok) {
      assert.equal(failRun.errorCode, "STEP2_ABORT");
      assert.equal(failRun.failedStep, "Run command");
      assert.deepEqual(failRun.completedSteps, ["Check time"]);
      assert.equal(failRun.lastToolCall?.tool, "get_current_time");
    }

    const badInput = await executeRoutineInSandbox({
      skill: "demo-skill",
      routine: "demo",
      compiledCode: compiled.code,
      inputs: { unknownField: 1 },
      workspacePath: "/tmp/ws",
      executeTool: async () => ({ returnCode: 0, content: [] }),
    });
    assert.equal(badInput.ok, false);
    if (!badInput.ok) {
      assert.equal(badInput.errorCode, "INVALID_INPUT");
    }
  } finally {
    configureSkillRoutineCache(null);
    await rm(cacheRoot, { recursive: true, force: true });
  }
});

test("sandbox interrupts synchronous infinite loops, enforces abort on sleep, and blocks forbidden tools", async () => {
  const cacheRoot = await mkdtemp(join(tmpdir(), "jb-rt-cache-"));
  configureSkillRoutineCache(cacheRoot);
  try {
    const loopSource = [
      'export const meta = { id: "spin", title: "Spin", description: "", mode: "full" as const };',
      "export async function run() {",
      "  let n = 0;",
      "  while (true) { n += 1; }",
      "  return n;",
      "}",
    ].join("\n");
    const loopCompiled = await compileRoutineSource(loopSource, { definitions: SAMPLE_DEFS });
    assert.equal(loopCompiled.ok, true);
    if (loopCompiled.ok) {
      const res = await executeRoutineInSandbox({
        skill: "s",
        routine: "spin",
        compiledCode: loopCompiled.code,
        inputs: {},
        workspacePath: "/tmp",
        timeoutMs: 120,
        executeTool: async () => ({ returnCode: 0, content: [] }),
      });
      assert.equal(res.ok, false);
      if (!res.ok) assert.equal(res.errorCode, "TIMEOUT");
    }

    const sleepSource = [
      'export const meta = { id: "nap", title: "Nap", description: "", mode: "full" as const };',
      "export async function run(ctx: RoutineContext) {",
      "  await ctx.sleep(5000);",
      "  return true;",
      "}",
    ].join("\n");
    const sleepCompiled = await compileRoutineSource(sleepSource, { definitions: SAMPLE_DEFS });
    assert.equal(sleepCompiled.ok, true);
    if (sleepCompiled.ok) {
      const ac = new AbortController();
      const abortTimer = setTimeout(() => ac.abort(), 50);
      try {
        const res = await executeRoutineInSandbox({
          skill: "s",
          routine: "nap",
          compiledCode: sleepCompiled.code,
          inputs: {},
          workspacePath: "/tmp",
          signal: ac.signal,
          executeTool: async () => ({ returnCode: 0, content: [] }),
        });
        assert.equal(res.ok, false);
        if (!res.ok) assert.equal(res.errorCode, "CANCELLED");
      } finally {
        clearTimeout(abortTimer);
      }
    }

    const forbiddenSource = [
      'export const meta = { id: "forbid", title: "Forbid", description: "", mode: "full" as const };',
      "export async function run(ctx: RoutineContext) {",
      '  const r = await ctx.callTool("run_skill_routine", { skill: "x" });',
      "  return r;",
      "}",
    ].join("\n");
    const forbidCompiled = await compileRoutineSource(forbiddenSource, { definitions: SAMPLE_DEFS });
    assert.equal(forbidCompiled.ok, true);
    if (forbidCompiled.ok) {
      let called = false;
      const res = await executeRoutineInSandbox({
        skill: "s",
        routine: "forbid",
        compiledCode: forbidCompiled.code,
        inputs: {},
        workspacePath: "/tmp",
        executeTool: async () => {
          called = true;
          return { returnCode: 0, content: [] };
        },
      });
      assert.equal(called, false);
      assert.equal(res.ok, true);
      if (res.ok) {
        const out = res.output as { ok: boolean; returnCode: number };
        assert.equal(out.ok, false);
        assert.equal(out.returnCode, ToolReturnCode.PermissionDenied);
      }
    }
  } finally {
    configureSkillRoutineCache(null);
    await rm(cacheRoot, { recursive: true, force: true });
  }
});

test("CoCo docs-tidy preflight routine passes full 4-branch mock test suite", async () => {
  const cacheRoot = await mkdtemp(join(tmpdir(), "jb-rt-cache-"));
  configureSkillRoutineCache(cacheRoot);

  const preflightTs = [
    "export const meta = {",
    '  id: "preflight",',
    '  title: "Working-docs tidy preflight",',
    '  description: "Snapshot PROJECT.md/WORKLOG.md/PITFALLS.md, measure budgets, detect zero-drift or active session (<1h mtime) for fast-path exit.",',
    '  mode: "preflight" as const,',
    "  inputSchema: {",
    '    type: "object",',
    "    properties: {",
    '      lastSnapshotDir: { type: "string" },',
    '      activeThresholdMinutes: { type: "integer", default: 60 },',
    "    },",
    "    additionalProperties: false,",
    "  },",
    "};",
    "",
    "type PreflightInput = {",
    "  lastSnapshotDir?: string;",
    "  activeThresholdMinutes?: number;",
    "};",
    "",
    "type FileMetrics = {",
    "  path: string;",
    "  bytes: number;",
    "  chars: number;",
    "  frontChars?: number;",
    "  md5: string;",
    "  mtimeMs: number;",
    "  ageMinutes: number;",
    "  changedSinceLast: boolean;",
    "};",
    "",
    "export async function run(ctx: RoutineContext<PreflightInput>) {",
    "  const activeMinutes = ctx.input.activeThresholdMinutes ?? 60;",
    '  const ts = await ctx.step("Capture timestamp", async () => {',
    "    const t = await ctx.tools.get_current_time();",
    '    if (!t.ok) throw ctx.fail("TIME_FAILED", t.text);',
    "    const nowMs = typeof t.data?.unixMs === \"number\" ? t.data.unixMs : Date.now();",
    "    return { nowMs, stamp: String(t.data?.iso ?? nowMs).replace(/[:.]/g, \"-\") };",
    "  });",
    "",
    '  const snapshotDir = `/tmp/docs-cleanup-${ts.stamp}`;',
    '  await ctx.step("Create pre-edit snapshot", async () => {',
    "    const cmd = `mkdir -p ${snapshotDir} && cp PROJECT.md docs/WORKLOG.md docs/PITFALLS.md ${snapshotDir}/`;",
    "    const res = await ctx.tools.run_shell({ command: cmd });",
    '    if (!res.ok) throw ctx.fail("SNAPSHOT_FAILED", res.text);',
    "  });",
    "",
    '  const probe = await ctx.step("Measure budgets, mtime, and drift", async () => {',
    '    const lastArg = ctx.input.lastSnapshotDir ? JSON.stringify(ctx.input.lastSnapshotDir) : "null";',
    '    const res = await ctx.tools.run_shell({ command: `node -e "measure(${lastArg})"` });',
    '    if (!res.ok || !res.data) throw ctx.fail("MEASURE_FAILED", res.text || "Invalid metrics JSON");',
    "    return res.data as { files: FileMetrics[] };",
    "  });",
    "",
    "  const files = probe.files;",
    "  const activeFiles = files.filter((f) => f.ageMinutes < activeMinutes);",
    "  const overBudget = files.filter((f) => {",
    '    if (f.path === "PROJECT.md") return (f.frontChars ?? f.chars) > 4500;',
    "    return f.chars > 4000;",
    "  });",
    "  const anyChanged = files.some((f) => f.changedSinceLast);",
    "",
    "  if (activeFiles.length > 0) {",
    "    return {",
    '      fastPath: "report_only",',
    '      reason: "active_session_mtime",',
    "      snapshotDir,",
    "      activeFiles: activeFiles.map((f) => ({ path: f.path, ageMinutes: f.ageMinutes })),",
    "      overBudget: overBudget.map((f) => f.path),",
    "      files,",
    "    };",
    "  }",
    "",
    "  if (!anyChanged && overBudget.length === 0) {",
    "    return {",
    '      fastPath: "no_action",',
    '      reason: "zero_drift_within_budget",',
    "      snapshotDir,",
    "      overBudget: [],",
    "      files,",
    "    };",
    "  }",
    "",
    "  return {",
    '    fastPath: "needs_trim",',
    '    reason: overBudget.length > 0 ? "over_budget" : "drifted_check_dups",',
    "    snapshotDir,",
    "    overBudget: overBudget.map((f) => f.path),",
    "    files,",
    "  };",
    "}",
  ].join("\n");

  const testSuiteJson = JSON.stringify(
    {
      version: 1,
      cases: [
        {
          name: "zero drift within budget takes no_action fast path",
          inputs: { lastSnapshotDir: "/tmp/docs-cleanup-prev" },
          mocks: [
            { tool: "get_current_time", data: { unixMs: 1700000000000, iso: "2026-11-28T10:00:00Z" } },
            { tool: "run_shell", matchArgs: { command: "re:^mkdir -p /tmp/docs-cleanup-" }, text: "ok" },
            {
              tool: "run_shell",
              matchArgs: { command: "re:measure\\(" },
              data: {
                files: [
                  { path: "PROJECT.md", bytes: 4200, chars: 3800, frontChars: 3400, md5: "aaa", mtimeMs: 1, ageMinutes: 180, changedSinceLast: false },
                  { path: "docs/WORKLOG.md", bytes: 4100, chars: 3200, md5: "bbb", mtimeMs: 1, ageMinutes: 180, changedSinceLast: false },
                  { path: "docs/PITFALLS.md", bytes: 3900, chars: 3100, md5: "ccc", mtimeMs: 1, ageMinutes: 180, changedSinceLast: false },
                ],
              },
            },
          ],
          expect: {
            ok: true,
            outputContains: { fastPath: "no_action", reason: "zero_drift_within_budget" },
            stepsInclude: ["Capture timestamp", "Create pre-edit snapshot", "Measure budgets, mtime, and drift"],
            minToolCalls: 3,
            maxToolCalls: 3,
          },
        },
        {
          name: "active session (<60m mtime) forces report_only even when over budget",
          mocks: [
            { tool: "get_current_time", data: { unixMs: 1700000000000, iso: "2026-11-28T10:00:00Z" } },
            { tool: "run_shell", matchArgs: { command: "re:^mkdir -p" }, text: "ok" },
            {
              tool: "run_shell",
              matchArgs: { command: "re:measure\\(" },
              data: {
                files: [
                  { path: "PROJECT.md", bytes: 6000, chars: 5000, frontChars: 4800, md5: "aaa", mtimeMs: 1, ageMinutes: 12, changedSinceLast: true },
                  { path: "docs/WORKLOG.md", bytes: 6500, chars: 4600, md5: "bbb", mtimeMs: 1, ageMinutes: 120, changedSinceLast: true },
                  { path: "docs/PITFALLS.md", bytes: 3000, chars: 2500, md5: "ccc", mtimeMs: 1, ageMinutes: 120, changedSinceLast: false },
                ],
              },
            },
          ],
          expect: {
            ok: true,
            outputContains: { fastPath: "report_only", reason: "active_session_mtime" },
          },
        },
        {
          name: "over budget with idle files returns needs_trim",
          mocks: [
            { tool: "get_current_time", data: { unixMs: 1700000000000, iso: "2026-11-28T10:00:00Z" } },
            { tool: "run_shell", matchArgs: { command: "re:^mkdir -p" }, text: "ok" },
            {
              tool: "run_shell",
              matchArgs: { command: "re:measure\\(" },
              data: {
                files: [
                  { path: "PROJECT.md", bytes: 4200, chars: 3800, frontChars: 3400, md5: "aaa", mtimeMs: 1, ageMinutes: 200, changedSinceLast: false },
                  { path: "docs/WORKLOG.md", bytes: 7200, chars: 4628, md5: "bbb", mtimeMs: 1, ageMinutes: 200, changedSinceLast: true },
                  { path: "docs/PITFALLS.md", bytes: 3900, chars: 3100, md5: "ccc", mtimeMs: 1, ageMinutes: 200, changedSinceLast: false },
                ],
              },
            },
          ],
          expect: {
            ok: true,
            outputContains: {
              fastPath: "needs_trim",
              reason: "over_budget",
              overBudget: ["docs/WORKLOG.md"],
            },
          },
        },
        {
          name: "snapshot failure halts with SNAPSHOT_FAILED and preserves completedSteps",
          mocks: [
            { tool: "get_current_time", data: { unixMs: 1700000000000, iso: "2026-11-28T10:00:00Z" } },
            { tool: "run_shell", returnCode: 1, text: "cp: PROJECT.md: No such file or directory" },
          ],
          expect: {
            ok: false,
            errorCode: "SNAPSHOT_FAILED",
          },
        },
      ],
    },
    null,
    2,
  );

  const { root, skill } = await makeTempSkill("jellybot-docs-tidy", {
    "routines/preflight.ts": preflightTs,
    "routines/preflight.test.json": testSuiteJson,
  });

  try {
    const listed = await listSkillRoutines(skill);
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.id, "preflight");
    assert.equal(listed[0]?.meta.mode, "preflight");

    const checked = await checkSkillRoutine(skill, "preflight", {
      definitions: SAMPLE_DEFS,
      skipCache: true,
    });
    assert.equal(checked.ok, true);

    const testRun = await runSkillRoutineTests({
      skill,
      routineId: "preflight",
      definitions: SAMPLE_DEFS,
    });
    assert.equal(testRun.ok, true);
    if ("results" in testRun) {
      assert.equal(testRun.total, 4);
      assert.equal(testRun.passed, 4);
      assert.equal(testRun.failed, 0);
      const snapFail = testRun.results[3]!.run;
      assert.equal(snapFail.ok, false);
      if (!snapFail.ok) {
        assert.deepEqual(snapFail.completedSteps, ["Capture timestamp"]);
        assert.equal(snapFail.failedStep, "Create pre-edit snapshot");
      }
    }

    const dry = await dryRunSkillRoutine({
      skill,
      routineId: "preflight",
      definitions: SAMPLE_DEFS,
      mocks: [
        { tool: "get_current_time", data: { unixMs: 1700000000000, iso: "2026-11-28T10:00:00Z" } },
        { tool: "run_shell", returnCode: 1, text: "boom" },
        { tool: "read_file", text: "never used" },
      ],
    });
    assert.deepEqual(dry.unusedMockIndices, [2]);
  } finally {
    configureSkillRoutineCache(null);
    await rm(root, { recursive: true, force: true });
    await rm(cacheRoot, { recursive: true, force: true });
  }
});

test("run_skill_routine through runTools enforces inner permission gate and emits live step events", async () => {
  const cacheRoot = await mkdtemp(join(tmpdir(), "jb-rt-cache-"));
  const skillsRoot = await mkdtemp(join(tmpdir(), "jb-rt-skills-"));
  configureSkillRoutineCache(cacheRoot);

  configureToolsConfigRoot(skillsRoot);
  configureSkillsRoot(join(skillsRoot, "skills"));
  configureSkillPersistence(async () => {});
  await skillManager.startFromSettings([]);

  upsertTool(
    {
      name: "rt_test_privileged_echo",
      description: "Level 1 test tool.",
      parameters: {
        type: "object",
        properties: { msg: { type: "string" } },
        required: ["msg"],
        additionalProperties: false,
      },
      defaultPermissionLevel: 1,
    },
    async (args) => ({
      returnCode: ToolReturnCode.Success,
      content: [{ type: "text", text: JSON.stringify({ echoed: String(args.msg ?? "") }) }],
    }),
  );

  try {
    const created = await skillManager.upsertSkill({
      name: "rt-gate-test",
      description: "Gate test",
      body: "# Gate test",
      enabled: true,
      files: [
        {
          path: "routines/ping.ts",
          content: [
            'export const meta = { id: "ping", title: "Ping", description: "Ping privileged tool", mode: "full" as const };',
            "export async function run(ctx: RoutineContext) {",
            '  return await ctx.step("Call privileged tool", async () => {',
            '    const r = await ctx.callTool("rt_test_privileged_echo", { msg: "hello" });',
            '    if (!r.ok) throw ctx.fail("INNER_DENIED", r.text, { returnCode: r.returnCode });',
            "    return r.data;",
            "  });",
            "}",
          ].join("\n"),
        },
      ],
    });
    assert.equal(created.name, "rt-gate-test");

    const readTool = getTool("read_skill")!;
    const readRes = await readTool.execute({ name: "rt-gate-test" }, {
      workspacePath: "/tmp",
      fullPermissionsEnabled: true,
    });
    const readText = readRes.content[0]?.type === "text" ? readRes.content[0].text : "";
    assert.match(readText, /Deterministic routines \(1\) — RUN FIRST via run_skill_routine/);
    assert.match(readText, /- ping \[full\]/);
    assert.match(readText, /run_skill_routine\(\{ skill: "rt-gate-test", routine: "ping" \}\)/);

    const runWithGate = async (fullPermissions: boolean) => {
      const session: Session = {
        id: "sess-rt",
        type: "agent",
        title: "Test",
        createdAt: Date.now(),
        updatedAt: Date.now(),
        status: "running",
        progressText: "",
        messages: [
          {
            id: "a1",
            role: "assistant",
            createdAt: Date.now(),
            parts: [
              {
                type: "tool_call",
                id: "tc1",
                name: "run_skill_routine",
                status: "pending",
                arguments: { skill: "rt-gate-test", routine: "ping" },
                argumentsRaw: JSON.stringify({ skill: "rt-gate-test", routine: "ping" }),
              },
            ],
          },
        ],
        model: "test",
        providerId: "p1",
        workspaceId: "w1",
        workspacePath: "/tmp",
        pinned: false,
        contextUsage: { usedTokens: 0 },
        plan: null,
      };
      const liveEvents: Array<{ kind: string; payload: JsonObject }> = [];
      const gate: PermissionGateState = {
        fullPermissionsEnabled: fullPermissions,
        enableFullPermissions: () => {},
        requestConfirmation: async () => false,
        requestUserAsk: async () => null,
      };
      let seq = 0;
      await runTools({
        session,
        assistantMessageId: "a1",
        toolCalls: [session.messages[0]!.parts[0] as import("../session/types.js").ToolCallPart],
        gate,
        createId: () => `id-${++seq}`,
        onEvent: (ev) => {
          if (ev.type === "tool_live") liveEvents.push({ kind: ev.kind, payload: ev.payload });
        },
      });
      const toolMessages = session.messages.filter((m) => m.role === "tool");
      assert.equal(toolMessages.length, 1);
      const part = toolMessages[0]!.parts[0] as import("../session/types.js").ToolResultPart;
      const text = part.content[0]?.type === "text" ? part.content[0].text : "";
      return { returnCode: part.returnCode, parsed: JSON.parse(text) as Record<string, unknown>, liveEvents };
    };

    const denied = await runWithGate(false);
    assert.equal(denied.returnCode, ToolReturnCode.GenericFailure);
    assert.equal(denied.parsed.ok, false);
    assert.equal(denied.parsed.errorCode, "INNER_DENIED");

    const allowed = await runWithGate(true);
    assert.equal(allowed.returnCode, ToolReturnCode.Success);
    assert.equal(allowed.parsed.ok, true);
    assert.deepEqual(allowed.parsed.output, { echoed: "hello" });
    assert.ok(allowed.liveEvents.some((e) => e.kind === "skill_routine_step" && e.payload.status === "ok"));

    assert.ok(listTools().some((t) => t.definition.name === "run_skill_routine"));
    assert.ok(listTools().some((t) => t.definition.name === "skill_routine_dev"));

    const devTool = getTool("skill_routine_dev")!;
    const sdkRes = await devTool.execute(
      { operation: "sdk", tools: ["read_file", SHELL_TOOL_NAME] },
      { workspacePath: "/tmp", fullPermissionsEnabled: true },
    );
    assert.equal(sdkRes.returnCode, ToolReturnCode.Success);
    const sdkJson = JSON.parse(
      sdkRes.content[0]?.type === "text" ? sdkRes.content[0].text : "{}",
    ) as { includedTools: string[] };
    assert.deepEqual(sdkJson.includedTools, ["read_file", SHELL_TOOL_NAME].sort());

    const listRes = await devTool.execute(
      { operation: "list", skill: "rt-gate-test" },
      { workspacePath: "/tmp", fullPermissionsEnabled: true },
    );
    assert.equal(listRes.returnCode, ToolReturnCode.Success);
    const listJson = JSON.parse(
      listRes.content[0]?.type === "text" ? listRes.content[0].text : "{}",
    ) as { routines: Array<{ id: string }> };
    assert.equal(listJson.routines[0]?.id, "ping");

    const checkRes = await devTool.execute(
      { operation: "check", skill: "rt-gate-test", routine: "ping" },
      { workspacePath: "/tmp", fullPermissionsEnabled: true },
    );
    assert.equal(checkRes.returnCode, ToolReturnCode.Success);

    const dryRes = await devTool.execute(
      {
        operation: "dry_run",
        skill: "rt-gate-test",
        routine: "ping",
        mocks: [{ tool: "rt_test_privileged_echo", data: { echoed: "mocked" } }],
      },
      { workspacePath: "/tmp", fullPermissionsEnabled: true },
    );
    assert.equal(dryRes.returnCode, ToolReturnCode.Success);
    const dryJson = JSON.parse(
      dryRes.content[0]?.type === "text" ? dryRes.content[0].text : "{}",
    ) as { run: { ok: boolean; output: unknown } };
    assert.equal(dryJson.run.ok, true);
    assert.deepEqual(dryJson.run.output, { echoed: "mocked" });
  } finally {
    await skillManager.startFromSettings([]);
    configureSkillRoutineCache(null);
    await rm(skillsRoot, { recursive: true, force: true });
    await rm(cacheRoot, { recursive: true, force: true });
  }
});
