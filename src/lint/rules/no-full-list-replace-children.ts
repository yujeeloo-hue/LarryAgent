import type { LintContext, LintRule } from "../types.js";
import { parseSourceAst, shouldLintSourceFile, walkAst, type AstNode } from "./_ast.js";
import {
  getEnclosingFunction,
  getFunctionName,
  getNodeText,
  getReplaceChildrenCall,
  isInlineLeafTarget,
  isInsideKeyedReconcileCallback,
  isLifecycleOrResetName,
  isLocalCreatedElement,
  RENDERER_INCLUDE,
  walkShallowFunction,
} from "./_renderAst.js";

const DOM_FACTORY_RE =
  /\b(createElement|createElementNS|createDocumentFragment|build[A-Z]\w*|create[A-Z]\w*|render[A-Z]\w*(?:Row|Card|Item|Branch|Node|Pill|Entry|Line|Group|Section)|el|button)\s*\(/;

function hasSpreadMapDomArg(args: readonly AstNode[], source: string): boolean {
  for (const arg of args) {
    if (arg.type !== "SpreadElement") continue;
    const text = getNodeText(source, arg.argument as AstNode);
    if (/\.map\s*\(/.test(text) && DOM_FACTORY_RE.test(text)) {
      return true;
    }
  }
  return false;
}

function fnHasListDomRebuildLoop(fnNode: AstNode, target: string, source: string): boolean {
  let hasLoop = false;
  let buildsDomInLoop = false;
  let appendsIntoContainer = false;

  const escapedTarget = target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const appendTargetRe = new RegExp(`\\b${escapedTarget}\\s*\\.\\s*(append|appendChild|replaceChildren)\\s*\\(`);

  walkShallowFunction(
    fnNode,
    (node) => {
      if (
        node.type === "ForStatement" ||
        node.type === "ForOfStatement" ||
        node.type === "ForInStatement" ||
        node.type === "WhileStatement"
      ) {
        hasLoop = true;
        const loopText = getNodeText(source, node);
        if (DOM_FACTORY_RE.test(loopText)) {
          buildsDomInLoop = true;
        }
        if (
          appendTargetRe.test(loopText) ||
          /\.\s*(append|appendChild|push)\s*\(/.test(loopText)
        ) {
          appendsIntoContainer = true;
        }
        return;
      }

      if (node.type === "CallExpression" || node.type === "OptionalCallExpression") {
        const callee = node.callee as AstNode | undefined;
        if (
          callee &&
          (callee.type === "MemberExpression" || callee.type === "OptionalMemberExpression") &&
          callee.computed !== true
        ) {
          const prop = (callee.property as AstNode | undefined)?.name;
          if (prop === "forEach" || prop === "map") {
            const callText = getNodeText(source, node);
            if (DOM_FACTORY_RE.test(callText)) {
              hasLoop = true;
              buildsDomInLoop = true;
              if (
                prop === "map" ||
                appendTargetRe.test(callText) ||
                /\.\s*(append|appendChild|push)\s*\(/.test(callText)
              ) {
                appendsIntoContainer = true;
              }
            }
          }
        }
      }
    },
    { enterIterators: false },
  );

  return hasLoop && buildsDomInLoop && appendsIntoContainer;
}

async function check({ files, readFile, report }: LintContext): Promise<void> {
  for (const file of files) {
    if (!shouldLintSourceFile(file)) continue;
    if (file.endsWith("/reconcileKeyedChildren.ts")) continue;
    const source = await readFile(file);
    if (!source.includes("replaceChildren")) continue;
    const program = parseSourceAst(file, source);
    if (!program) continue;

    const reportedFns = new Set<string>();

    walkAst(program, [], (node, parents) => {
      const call = getReplaceChildrenCall(node, source);
      if (!call) return;
      if (isInsideKeyedReconcileCallback(parents)) return;

      const enclosing = getEnclosingFunction(parents);
      if (!enclosing) return;
      const fnName = getFunctionName(enclosing.fn, parents, enclosing.index);
      if (isLifecycleOrResetName(fnName)) return;
      if (isInlineLeafTarget(call.target)) return;
      if (isLocalCreatedElement(call.target, enclosing.fn, source)) return;

      const isSpreadMapRebuild = hasSpreadMapDomArg(call.args, source);
      const isClearThenLoopRebuild =
        call.args.length === 0 && fnHasListDomRebuildLoop(enclosing.fn, call.target, source);

      if (!isSpreadMapRebuild && !isClearThenLoopRebuild) return;

      const dedupKey = `${enclosing.fn.loc?.start.line ?? 0}:${call.target}`;
      if (reportedFns.has(dedupKey)) return;
      reportedFns.add(dedupKey);

      report({
        path: file,
        line: node.loc?.start.line ?? 1,
        column: (node.loc?.start.column ?? 0) + 1,
        message: `Full list rebuild on "${call.target}" via replaceChildren() + loop; use reconcileKeyedChildren() so unchanged items keep DOM identity, scroll, and focus`,
      });
    });
  }
}

const rule: LintRule = {
  id: "no-full-list-replace-children",
  title: "Forbid tearing down and rebuilding lists via replaceChildren() + loop in UI updates",
  severity: "error",
  include: [...RENDERER_INCLUDE],
  check,
};

export default rule;
