import type { LintContext, LintRule } from "../types.js";
import { parseSourceAst, shouldLintSourceFile, walkAst, type AstNode } from "./_ast.js";
import {
  getEnclosingFunction,
  getFunctionName,
  getReplaceChildrenCall,
  hasEnclosingChangeGuard,
  isInlineLeafTarget,
  isInsideGuardedRendererHelper,
  isInsideKeyedReconcileCallback,
  isLifecycleOrResetName,
  isLocalCreatedElement,
  RENDERER_INCLUDE,
  walkShallowFunction,
} from "./_renderAst.js";

const HEAVY_FACTORIES = new Set([
  "createLinedFileView",
  "createDiffLinedFileView",
  "createSideBySideFileView",
  "renderMarkdownText",
  "renderMarkdownTextAsync",
  "createDemoCardPanel",
  "AppDropdown",
]);

function findHeavyFactoryInFunction(fnNode: AstNode, source: string): string | null {
  let found: string | null = null;
  walkShallowFunction(
    fnNode,
    (node) => {
      if (found) return;
      if (node.type === "CallExpression" || node.type === "OptionalCallExpression" || node.type === "NewExpression") {
        const callee = node.callee as AstNode | undefined;
        let name = "";
        if (callee?.type === "Identifier") {
          name = String(callee.name);
        } else if (
          callee &&
          (callee.type === "MemberExpression" || callee.type === "OptionalMemberExpression") &&
          callee.computed !== true &&
          (callee.property as AstNode | undefined)?.type === "Identifier"
        ) {
          name = String((callee.property as AstNode).name);
        }
        if (HEAVY_FACTORIES.has(name)) {
          found = name;
        }
      }
    },
    { enterIterators: true, enterPromiseThen: true },
  );
  void source;
  return found;
}

/**
 * Stateless utility functions whose container is passed as a parameter (e.g. `renderMarkdownText(text, container)`)
 * do not hold component state and are governed at their stateful caller instead.
 */
function isTargetParameterOfFunction(target: string, fnNode: AstNode): boolean {
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(target)) return false;
  const params = Array.isArray(fnNode.params) ? (fnNode.params as AstNode[]) : [];
  for (const param of params) {
    if (param.type === "Identifier" && param.name === target) return true;
    if (param.type === "AssignmentPattern" && (param.left as AstNode | undefined)?.name === target) return true;
  }
  return false;
}

async function check({ files, readFile, report }: LintContext): Promise<void> {
  for (const file of files) {
    if (!shouldLintSourceFile(file)) continue;
    const source = await readFile(file);
    if (!source.includes("replaceChildren")) continue;
    const program = parseSourceAst(file, source);
    if (!program) continue;

    const reportedFns = new Set<number>();

    walkAst(program, [], (node, parents) => {
      const call = getReplaceChildrenCall(node, source);
      if (!call) return;
      if (isInsideKeyedReconcileCallback(parents)) return;
      if (isInsideGuardedRendererHelper(parents)) return;

      const enclosing = getEnclosingFunction(parents);
      if (!enclosing) return;
      const fnLine = enclosing.fn.loc?.start.line ?? 0;
      if (reportedFns.has(fnLine)) return;

      const fnName = getFunctionName(enclosing.fn, parents, enclosing.index);
      if (isLifecycleOrResetName(fnName)) return;
      if (isInlineLeafTarget(call.target)) return;
      if (isLocalCreatedElement(call.target, enclosing.fn, source)) return;
      if (isTargetParameterOfFunction(call.target, enclosing.fn)) return;

      const heavy = findHeavyFactoryInFunction(enclosing.fn, source);
      if (!heavy) return;

      if (hasEnclosingChangeGuard(parents, source)) return;

      reportedFns.add(fnLine);
      report({
        path: file,
        line: node.loc?.start.line ?? 1,
        column: (node.loc?.start.column ?? 0) + 1,
        message: `Unguarded heavy DOM rebuild (${heavy}) on "${call.target}" via replaceChildren(); guard with a content signature (or createSectionRenderer / createDirtyRegion) to prevent flashes and wasted work`,
      });
    });
  }
}

const rule: LintRule = {
  id: "no-unguarded-heavy-dom-replace",
  title: "Require a change signature guard before replaceChildren() rebuilds heavy views (diff, code, markdown, dropdown, demo)",
  severity: "error",
  include: [...RENDERER_INCLUDE],
  check,
};

export default rule;
