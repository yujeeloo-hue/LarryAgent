import type { LintContext, LintRule } from "../types.js";
import {
  extractImports,
  parseSourceAst,
  shouldLintSourceFile,
  walkAst,
  type AstNode,
} from "./_ast.js";

const FSM_KERNEL_EXACT_FILES = new Set([
  "src/agent/fsm/FSMGraph.ts",
  "src/agent/fsm/Node.ts",
  "src/agent/fsm/NodeActionBase.ts",
  "src/agent/fsm/CompositeNodeActionBase.ts",
  "src/agent/fsm/EdgeBase.ts",
  "src/agent/fsm/FSMRegistry.ts",
  "src/agent/fsm/validateFSMGraphConfig.ts",
  "src/agent/fsm/graphTypes.ts",
  "src/agent/fsm/constants.ts",
  "src/agent/fsm/routingConstants.ts",
  "src/agent/fsm/FSMConfigError.ts",
  "src/agent/fsm/compareValues.ts",
  "src/agent/fsm/paramsSchema.ts",
  "src/agent/fsm/pinRouting.ts",
]);

function isFsmKernelFile(file: string): boolean {
  return (
    FSM_KERNEL_EXACT_FILES.has(file) || file.startsWith("src/agent/fsm/edges/")
  );
}

type LayerRule = {
  readonly matchFrom: (file: string) => boolean;
  readonly forbidTarget: (target: string) => boolean;
  readonly reason: string;
};

const LAYER_RULES: readonly LayerRule[] = [
  {
    matchFrom: (f) => f.startsWith("src/main/"),
    forbidTarget: (t) => t.startsWith("src/renderer/"),
    reason: "src/main must not import src/renderer (move shared pure logic into src/shared)",
  },
  {
    matchFrom: (f) => f.startsWith("src/main/"),
    forbidTarget: (t) => t.startsWith("src/agentd/"),
    reason: "src/main must not import src/agentd (move shared utilities into src/shared)",
  },
  {
    matchFrom: (f) => f.startsWith("src/remote/"),
    forbidTarget: (t) => t.startsWith("src/renderer/"),
    reason: "src/remote must not import src/renderer (move shared pure logic into src/shared)",
  },
  {
    matchFrom: (f) => f.startsWith("src/shared/"),
    forbidTarget: (t) => !t.startsWith("src/shared/"),
    reason: "src/shared must remain a self-contained leaf layer and not import any non-shared module",
  },
  {
    matchFrom: (f) => f.startsWith("src/llm/"),
    forbidTarget: (t) =>
      t.startsWith("src/agent/fsm/") ||
      t.startsWith("src/agent/workflow/") ||
      t.startsWith("src/tools/") ||
      t.startsWith("src/host/") ||
      t.startsWith("src/main/") ||
      t.startsWith("src/coco/") ||
      t.startsWith("src/renderer/"),
    reason: "src/llm must not depend on FSM, workflow, tools, host, main, coco, or renderer layers",
  },
  {
    matchFrom: isFsmKernelFile,
    forbidTarget: (t) => !isFsmKernelFile(t),
    reason:
      "Core FSM engine kernel files (FSMGraph, Node, Edge*, NodeActionBase, FSMRegistry, graphTypes, etc.) must stay pure and must not import host, session, llm, tools, workflow, roles, or concrete actions",
  },
  {
    matchFrom: (f) => f.startsWith("src/agent/fsm/"),
    forbidTarget: (t) => t.startsWith("src/agent/workflow/"),
    reason: "src/agent/fsm must not import src/agent/workflow (keep workflow -> fsm strictly one-way)",
  },
  {
    matchFrom: (f) => f.startsWith("src/agent/fsm/configs/"),
    forbidTarget: (t) => t.startsWith("src/agent/fsm/actions/"),
    reason: "src/agent/fsm/configs must not import src/agent/fsm/actions (share constants via routingConstants.ts)",
  },
  {
    matchFrom: (f) => f.startsWith("src/agent/fsm/graphLibrary/"),
    forbidTarget: (t) =>
      t.startsWith("src/agent/fsm/authoring/") ||
      (t.startsWith("src/agent/fsm/actions/") &&
        t !== "src/agent/fsm/actions/createDefaultActionRegistry.ts"),
    reason:
      "src/agent/fsm/graphLibrary must not import fsm/authoring or individual action classes (use graphDiagnostics.ts / routingConstants.ts / createDefaultActionRegistry.ts)",
  },
  {
    matchFrom: (f) => f.startsWith("src/agent/fsm/actions/"),
    forbidTarget: (t) =>
      t === "src/agent/fsm/actions/createDefaultActionRegistry.ts" ||
      t.startsWith("src/tools/builtin/") ||
      t.startsWith("src/main/") ||
      t.startsWith("src/renderer/"),
    reason:
      "FSM NodeActions must not import createDefaultActionRegistry, tools/builtin, main, or renderer",
  },
  {
    matchFrom: (f) => f.startsWith("src/agent/turnHost/"),
    forbidTarget: (t) =>
      t.startsWith("src/agent/fsm/") ||
      t.startsWith("src/agent/workflow/") ||
      t.startsWith("src/agent/roles/") ||
      t.startsWith("src/agent/domain/") ||
      t.startsWith("src/agent/policy/") ||
      t.startsWith("src/tools/builtin/") ||
      t.startsWith("src/llm/adapters/") ||
      t.startsWith("src/main/") ||
      t.startsWith("src/renderer/"),
    reason:
      "src/agent/turnHost must not import fsm, workflow, roles, domain, policy, tools/builtin, llm/adapters internals, main, or renderer",
  },
  {
    matchFrom: (f) => f.startsWith("src/session/"),
    forbidTarget: (t) =>
      t.startsWith("src/agent/") ||
      t.startsWith("src/llm/") ||
      t.startsWith("src/tools/") ||
      t.startsWith("src/mcp/") ||
      t.startsWith("src/coco/") ||
      t.startsWith("src/main/") ||
      t.startsWith("src/renderer/"),
    reason:
      "src/session must remain a pure domain and persistence layer and not import agent, llm, tools, mcp, coco, main, or renderer",
  },
  {
    matchFrom: (f) => f === "src/session/types.ts",
    forbidTarget: (t) => t === "src/session/pendingUserAsk.ts",
    reason:
      "src/session/types.ts must remain a leaf domain schema and not import pendingUserAsk runtime helpers",
  },
  {
    matchFrom: (f) => f.startsWith("src/tools/"),
    forbidTarget: (t) =>
      t.startsWith("src/agent/fsm/") ||
      t.startsWith("src/agent/workflow/") ||
      t.startsWith("src/main/") ||
      t.startsWith("src/mcp/") ||
      t.startsWith("src/renderer/"),
    reason: "src/tools must not import agent/fsm, agent/workflow, main, mcp, or renderer",
  },
  {
    matchFrom: (f) => f.startsWith("src/skillWorkflows/"),
    forbidTarget: (t) => t.startsWith("src/main/") || t.startsWith("src/renderer/"),
    reason: "src/skillWorkflows must not import src/main or src/renderer",
  },
  {
    matchFrom: (f) => f.startsWith("src/") && !f.startsWith("src/lint/"),
    forbidTarget: (t) => t.startsWith("src/lint/"),
    reason: "Production src/ modules must not import dev-only src/lint tooling",
  },
  {
    matchFrom: (f) => f.startsWith("src/") || f.startsWith("relay/"),
    forbidTarget: (t) => t.includes("/__testing__/"),
    reason: "Production modules must not import test-only __testing__ harnesses",
  },
];

const COCO_DB_HARDCODE_RE = /\bcoco_%|\bsubmit_coco_result\b|\bread_coco_context\b/;

function stringValueOf(node: AstNode): string | null {
  if (node.type === "StringLiteral" && typeof node.value === "string") {
    return node.value;
  }
  if (node.type === "TemplateElement") {
    const val = node.value as { raw?: unknown; cooked?: unknown } | undefined;
    if (typeof val?.cooked === "string") return val.cooked;
    if (typeof val?.raw === "string") return val.raw;
  }
  return null;
}

async function check({ files, readFile, report }: LintContext): Promise<void> {
  const candidates = files.filter(shouldLintSourceFile);
  if (candidates.length === 0) return;

  // Include __testing__ files in knownFiles so imports into __testing__ resolve and are flagged.
  const knownFiles = new Set(
    files.filter((f) => !f.endsWith(".d.ts") && !f.includes("/tmp/")),
  );
  for (const file of candidates) {
    const applicable = LAYER_RULES.filter((rule) => rule.matchFrom(file));
    const checkLlmFsmLiteral = file.startsWith("src/llm/");
    const checkDbCocoLiteral = file.startsWith("src/session/db/");
    if (applicable.length === 0 && !checkLlmFsmLiteral && !checkDbCocoLiteral) continue;

    const source = await readFile(file);
    const program = parseSourceAst(file, source);
    if (!program) continue;

    if (applicable.length > 0) {
      for (const imp of extractImports(program, file, knownFiles)) {
        if (!imp.resolved) continue;
        for (const rule of applicable) {
          if (rule.forbidTarget(imp.resolved)) {
            report({
              path: file,
              line: imp.line,
              column: imp.column,
              message: `Layer violation (${file} -> ${imp.resolved}): ${rule.reason}`,
            });
          }
        }
      }
    }

    if (checkLlmFsmLiteral || checkDbCocoLiteral) {
      walkAst(program, [], (node) => {
        const text = stringValueOf(node);
        if (text === null) return;
        const line = node.loc?.start.line ?? 1;
        const column = (node.loc?.start.column ?? 0) + 1;
        if (checkLlmFsmLiteral && text === "fsm_route") {
          report({
            path: file,
            line,
            column,
            message:
              'src/llm must not hardcode FSM tool name "fsm_route" (pass standaloneToolReplay via caller options)',
          });
        }
        if (checkDbCocoLiteral && COCO_DB_HARDCODE_RE.test(text)) {
          report({
            path: file,
            line,
            column,
            message:
              "src/session/db must not hardcode CoCo tool names in queries (pass parameterized matchers from domain callers)",
          });
        }
      });
    }
  }
}

const rule: LintRule = {
  id: "no-layer-violations",
  title: "Enforce cross-module architectural layer boundaries and forbid cross-layer business hardcoding",
  severity: "error",
  include: ["src/**/*.ts", "src/**/*.tsx", "relay/src/**/*.ts", "relay/web/src/**/*.ts"],
  check,
};

export default rule;
