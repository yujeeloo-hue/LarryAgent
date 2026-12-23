import type { LintContext, LintRule } from "../types.js";
import { parseSourceAst, shouldLintSourceFile, walkAst, type AstNode } from "./_ast.js";
import {
  getEnclosingFunction,
  getFunctionName,
  getNodeText,
  getReplaceChildrenCall,
  isInlineLeafTarget,
  isInsideGuardedRendererHelper,
  isInsideKeyedReconcileCallback,
  isLifecycleOrResetName,
  isLocalCreatedElement,
  RENDERER_INCLUDE,
} from "./_renderAst.js";

function hasRootMountGuard(fnNode: AstNode, callNode: AstNode, source: string): boolean {
  const fnText = getNodeText(source, fnNode);
  if (/(parentElement\s*!==\s*this\.root|firstElementChild\s*!==)/.test(fnText)) {
    return true;
  }
  void callNode;
  return false;
}

async function check({ files, readFile, report }: LintContext): Promise<void> {
  for (const file of files) {
    if (!shouldLintSourceFile(file)) continue;
    const source = await readFile(file);
    if (!source.includes("replaceChildren")) continue;
    const program = parseSourceAst(file, source);
    if (!program) continue;

    // Group non-leaf replaceChildren calls by enclosing function
    const fnCalls = new Map<
      AstNode,
      { fnName: string; targets: Map<string, { line: number; col: number }> }
    >();

    walkAst(program, [], (node, parents) => {
      const call = getReplaceChildrenCall(node, source);
      if (!call) return;
      if (isInsideKeyedReconcileCallback(parents)) return;
      if (isInsideGuardedRendererHelper(parents)) return;

      const enclosing = getEnclosingFunction(parents);
      if (!enclosing) return;
      const fnName = getFunctionName(enclosing.fn, parents, enclosing.index);
      if (isLifecycleOrResetName(fnName)) return;

      // 1. Direct `this.root.replaceChildren(...)` outside mount/destroy/guarded mode swap
      if (call.target === "this.root" && !hasRootMountGuard(enclosing.fn, node, source)) {
        report({
          path: file,
          line: node.loc?.start.line ?? 1,
          column: (node.loc?.start.column ?? 0) + 1,
          message:
            'Avoid wiping component root via "this.root.replaceChildren()" during updates; keep root shell stable and patch child regions independently',
        });
        return;
      }

      if (isInlineLeafTarget(call.target)) return;
      if (isLocalCreatedElement(call.target, enclosing.fn, source)) return;

      // Only count persistent containers (`this.*` or closure variables) for multi-container wipe detection
      let entry = fnCalls.get(enclosing.fn);
      if (!entry) {
        entry = { fnName, targets: new Map() };
        fnCalls.set(enclosing.fn, entry);
      }
      if (!entry.targets.has(call.target)) {
        entry.targets.set(call.target, {
          line: node.loc?.start.line ?? 1,
          col: (node.loc?.start.column ?? 0) + 1,
        });
      }
    });

    // 2. Single render/update function wiping >= 2 distinct non-leaf containers
    for (const [fnNode, entry] of fnCalls) {
      if (entry.targets.size < 2) continue;
      const names = [...entry.targets.keys()];
      const firstLoc = entry.targets.values().next().value!;
      report({
        path: file,
        line: fnNode.loc?.start.line ?? firstLoc.line,
        column: (fnNode.loc?.start.column ?? firstLoc.col - 1) + 1,
        message: `Function "${entry.fnName || "<anonymous>"}" wipes ${names.length} distinct containers (${names.join(", ")}) in one call; split into independent section renderers so refreshing one region does not redraw unrelated siblings`,
      });
    }
  }
}

const rule: LintRule = {
  id: "no-root-or-multi-container-wipe",
  title: "Forbid wiping this.root or >=2 distinct containers inside a single UI update function",
  severity: "error",
  include: [...RENDERER_INCLUDE],
  check,
};

export default rule;
