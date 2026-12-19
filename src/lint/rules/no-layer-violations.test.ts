import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runLint } from "../engine.js";

const RULES_DIR = join(process.cwd(), "src", "lint", "rules");

async function workspace(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "jellybot-lint-layers-"));
  for (const [rel, body] of Object.entries(files)) {
    const full = join(root, rel);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, body);
  }
  return root;
}

test("forbids main/remote -> renderer, main -> agentd, skillWorkflows -> main, and action -> defaultRegistry", async () => {
  const root = await workspace({
    "src/renderer/src/helper.ts": "export const x = 1;\n",
    "src/agentd/util.ts": "export const y = 2;\n",
    "src/main/bad.ts":
      'import { x } from "../renderer/src/helper.js";\nimport { y } from "../agentd/util.js";\nexport const z = x + y;\n',
    "src/remote/bad.ts": 'import { x } from "../renderer/src/helper.js";\nexport const r = x;\n',
    "src/skillWorkflows/bad.ts": 'import { z } from "../main/bad.js";\nexport const s = z;\n',
    "src/agent/fsm/actions/createDefaultActionRegistry.ts": "export const createDefaultActionRegistry = () => ({});\n",
    "src/agent/fsm/actions/NodeActionBad.ts":
      'import { createDefaultActionRegistry } from "./createDefaultActionRegistry.js";\nexport const reg = createDefaultActionRegistry;\n',
  });
  const result = await runLint({ root, rulesDir: RULES_DIR });
  const layerFindings = result.diagnostics.filter((d) => d.ruleId === "no-layer-violations");
  assert.deepEqual(
    layerFindings.map((d) => [d.path, d.line]),
    [
      ["src/agent/fsm/actions/NodeActionBad.ts", 1],
      ["src/main/bad.ts", 1],
      ["src/main/bad.ts", 2],
      ["src/remote/bad.ts", 1],
      ["src/skillWorkflows/bad.ts", 1],
    ],
  );
});

test("forbids hardcoded fsm_route in src/llm and hardcoded coco tool SQL in src/session/db", async () => {
  const root = await workspace({
    "src/llm/wire.ts": 'export const isRoute = (name: string) => name === "fsm_route";\n',
    "src/session/db/repo.ts": "export const SQL = `name LIKE 'coco_%' OR name IN ('submit_coco_result')`;\n",
    "src/llm/ok.ts": "export const isStandalone = (name: string, list: string[]) => list.includes(name);\n",
  });
  const result = await runLint({ root, rulesDir: RULES_DIR });
  const layerFindings = result.diagnostics.filter((d) => d.ruleId === "no-layer-violations");
  assert.deepEqual(
    layerFindings.map((d) => d.path),
    ["src/llm/wire.ts", "src/session/db/repo.ts"],
  );
});

test("enforces pure FSM kernel, fsm -/-> workflow, configs -/-> actions, graphLibrary -/-> authoring, turnHost -/-> roles, and session/types leaf purity", async () => {
  const root = await workspace({
    "src/session/plan.ts": "export const hasOpenPlanSteps = () => false;\n",
    "src/agent/ipcTypes.ts": "export type ComposerRunMode = 'agent';\n",
    "src/session/types.ts":
      'import type { ComposerRunMode } from "../agent/ipcTypes.js";\nexport type S = { mode?: ComposerRunMode };\n',
    "src/agent/fsm/edges/EdgeWhen.ts":
      'import { hasOpenPlanSteps } from "../../../session/plan.js";\nexport const ok = hasOpenPlanSteps;\n',
    "src/agent/workflow/turnScope.ts": "export const createTurnScope = () => ({});\n",
    "src/agent/fsm/badWorkflowLink.ts":
      'import { createTurnScope } from "../workflow/turnScope.js";\nexport const s = createTurnScope;\n',
    "src/agent/fsm/actions/route.ts": 'export const TARGET = "x";\n',
    "src/agent/fsm/actions/createDefaultActionRegistry.ts": "export const createDefaultActionRegistry = () => ({});\n",
    "src/agent/fsm/configs/sample.ts":
      'import { TARGET } from "../actions/route.js";\nexport const t = TARGET;\n',
    "src/agent/fsm/authoring/diag.ts": "export const analyze = () => true;\n",
    "src/agent/fsm/graphLibrary/mgr.ts":
      'import { analyze } from "../authoring/diag.js";\nimport { createDefaultActionRegistry } from "../actions/createDefaultActionRegistry.js";\nexport const a = [analyze, createDefaultActionRegistry];\n',
    "src/agent/fsm/graphLibrary/badAction.ts":
      'import { TARGET } from "../actions/route.js";\nexport const b = TARGET;\n',
    "src/agent/roles/types.ts": "export type RoleLlmBundle = {};\n",
    "src/agent/turnHost/types.ts":
      'import type { RoleLlmBundle } from "../roles/types.js";\nexport type C = { b?: RoleLlmBundle };\n',
    "src/agent/fsm/__testing__/harness.ts": "export const h = 1;\n",
    "src/agent/fsm/prodUsingHarness.ts":
      'import { h } from "./__testing__/harness.js";\nexport const p = h;\n',
  });
  const result = await runLint({ root, rulesDir: RULES_DIR });
  const layerFindings = result.diagnostics.filter((d) => d.ruleId === "no-layer-violations");
  assert.deepEqual(
    layerFindings.map((d) => d.path),
    [
      "src/agent/fsm/badWorkflowLink.ts",
      "src/agent/fsm/configs/sample.ts",
      "src/agent/fsm/edges/EdgeWhen.ts",
      "src/agent/fsm/graphLibrary/badAction.ts",
      "src/agent/fsm/graphLibrary/mgr.ts",
      "src/agent/fsm/prodUsingHarness.ts",
      "src/agent/turnHost/types.ts",
      "src/session/types.ts",
    ],
  );
});

test("enforces self-contained src/shared, pure src/session, tools -/-> main|mcp, llm -/-> tools|host, and turnHost -/-> tools/builtin|llm/adapters", async () => {
  const root = await workspace({
    "src/workspace/types.ts": "export const id = 'w';\n",
    "src/shared/bad.ts": 'import { id } from "../workspace/types.js";\nexport const x = id;\n',
    "src/llm/client.ts": "export const run = () => 1;\n",
    "src/session/badLlm.ts": 'import { run } from "../llm/client.js";\nexport const r = run;\n',
    "src/main/devTask.ts": "export const cfg = 1;\n",
    "src/mcp/mgr.ts": "export const mgr = 1;\n",
    "src/tools/bad.ts":
      'import { cfg } from "../main/devTask.js";\nimport { mgr } from "../mcp/mgr.js";\nexport const b = cfg + mgr;\n',
    "src/tools/helper.ts": "export const h = 1;\n",
    "src/host/img.ts": "export const img = 1;\n",
    "src/llm/bad.ts":
      'import { h } from "../tools/helper.js";\nimport { img } from "../host/img.js";\nexport const l = h + img;\n',
    "src/tools/builtin/adopt.ts": "export const adopt = () => null;\n",
    "src/llm/adapters/responses/wire.ts": "export const wire = () => [];\n",
    "src/agent/turnHost/bad.ts":
      'import { adopt } from "../../tools/builtin/adopt.js";\nimport { wire } from "../../llm/adapters/responses/wire.js";\nexport const t = [adopt, wire];\n',
  });
  const result = await runLint({ root, rulesDir: RULES_DIR });
  const layerFindings = result.diagnostics.filter((d) => d.ruleId === "no-layer-violations");
  assert.deepEqual(
    layerFindings.map((d) => [d.path, d.line]),
    [
      ["src/agent/turnHost/bad.ts", 1],
      ["src/agent/turnHost/bad.ts", 2],
      ["src/llm/bad.ts", 1],
      ["src/llm/bad.ts", 2],
      ["src/session/badLlm.ts", 1],
      ["src/shared/bad.ts", 1],
      ["src/tools/bad.ts", 1],
      ["src/tools/bad.ts", 2],
    ],
  );
});
