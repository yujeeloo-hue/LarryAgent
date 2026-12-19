import type { LintContext, LintRule } from "../types.js";
import { parseSourceAst, shouldLintSourceFile, walkAst, type AstNode } from "./_ast.js";

const SHARED_CONTROL_FILE = "src/renderer/src/ui/diffModeSegmentedControl.ts";
const DIFF_MODE_LABELS = new Set(["Unified", "Split"]);

function labelOf(node: AstNode): string | null {
  if (node.type === "StringLiteral" && typeof node.value === "string") {
    return DIFF_MODE_LABELS.has(node.value) ? node.value : null;
  }
  if (node.type === "JSXText" && typeof node.value === "string") {
    const value = node.value.trim();
    return DIFF_MODE_LABELS.has(value) ? value : null;
  }
  return null;
}

async function check({ files, readFile, report }: LintContext): Promise<void> {
  for (const file of files) {
    if (!shouldLintSourceFile(file)) continue;
    if (file.replace(/\\/g, "/") === SHARED_CONTROL_FILE) continue;
    const source = await readFile(file);
    if (!source.includes("Unified") && !source.includes("Split")) continue;
    const program = parseSourceAst(file, source);
    if (!program) continue;

    walkAst(program, [], (node) => {
      const label = labelOf(node);
      if (!label) return;
      report({
        path: file,
        line: node.loc?.start.line ?? 1,
        column: (node.loc?.start.column ?? 0) + 1,
        message: `Diff layout toggle label "${label}" must use the shared segmented control: call createDiffModeSegmentedControl() instead of building separate Unified/Split toolbar buttons (.tp-seg + .tp-seg-btn)`,
      });
    });
  }
}

const rule: LintRule = {
  id: "require-diff-mode-segmented-control",
  title: "Detached view diff-layout toggles must use the shared Unified / Split segmented control",
  severity: "error",
  include: ["src/renderer/src/**/*.ts", "src/renderer/src/**/*.tsx"],
  check,
};

export default rule;
