import type { LintContext, LintRule } from "../types.js";
import { parseSourceAst, shouldLintSourceFile, walkAst, type AstNode } from "./_ast.js";
import { getNodeText, isFunctionNode, RENDERER_INCLUDE, walkShallowFunction } from "./_renderAst.js";

/**
 * Fine-grained domain events that should update ONLY their own slice of UI state
 * rather than unconditionally calling a whole-screen `refresh()` / `reload()` / `setForm()`.
 */
const SCOPED_DOMAIN_EVENTS = new Set([
  "onLlmProvidersChanged",
  "onObjectStorageChanged",
  "onImageGenProvidersChanged",
  "onDecisionModelChanged",
  "onLlmUsageUpdated",
  "onTurnCheckpointChanged",
  "onToolApproval",
  "onToolApprovalDismiss",
  "onAutoApproval",
  "onUserAsk",
  "onUserAskDismiss",
  "onRemoteStatus",
  "onUpdateState",
  "onCocoActivity",
]);

const COARSE_REFRESH_METHODS = new Set([
  "refresh",
  "reload",
  "renderAll",
  "setForm",
  "renderMessages",
]);

function getMemberMethodName(node: AstNode): string | null {
  if (node.type !== "CallExpression" && node.type !== "OptionalCallExpression") return null;
  const callee = node.callee as AstNode | undefined;
  if (
    !callee ||
    (callee.type !== "MemberExpression" && callee.type !== "OptionalMemberExpression") ||
    callee.computed === true
  ) {
    return null;
  }
  const prop = callee.property as AstNode | undefined;
  return prop?.type === "Identifier" ? String(prop.name) : null;
}

function getMemberObjectText(node: AstNode, source: string): string {
  const callee = node.callee as AstNode | undefined;
  if (!callee || (callee.type !== "MemberExpression" && callee.type !== "OptionalMemberExpression")) {
    return "";
  }
  return getNodeText(source, callee.object as AstNode).replace(/\s+/g, "");
}

async function check({ files, readFile, report }: LintContext): Promise<void> {
  for (const file of files) {
    if (!shouldLintSourceFile(file)) continue;
    const source = await readFile(file);
    if (!source.includes("on") && !source.includes("publish")) continue;
    const program = parseSourceAst(file, source);
    if (!program) continue;

    walkAst(program, [], (node) => {
      // 1. Fine-grained domain event callback calling coarse whole-screen refresh/reload/renderAll/setForm
      const method = getMemberMethodName(node);
      if (method && SCOPED_DOMAIN_EVENTS.has(method)) {
        const args = Array.isArray(node.arguments) ? (node.arguments as AstNode[]) : [];
        const callback = args[0];
        if (callback && isFunctionNode(callback)) {
          walkShallowFunction(callback, (inner) => {
            const innerMethod = getMemberMethodName(inner);
            if (!innerMethod || !COARSE_REFRESH_METHODS.has(innerMethod)) return;
            const receiver = getMemberObjectText(inner, source);
            if (receiver === "this" || receiver === "this.view") {
              report({
                path: file,
                line: inner.loc?.start.line ?? 1,
                column: (inner.loc?.start.column ?? 0) + 1,
                message: `Scoped event "${method}" triggers coarse "${receiver}.${innerMethod}()"; refresh only the affected section to avoid redrawing unrelated parts of the screen`,
              });
            }
          });
        }
      }

      // 2. Redundant `<store>.publish(...)` immediately followed by unconditional `this.render*(...)` in the same block
      if (node.type === "BlockStatement" && Array.isArray(node.body)) {
        const stmts = node.body as AstNode[];
        let sawPublishAt = -1;
        let publishExpr = "";
        for (let i = 0; i < stmts.length; i += 1) {
          const stmt = stmts[i]!;
          const stmtText = getNodeText(source, stmt);
          if (sawPublishAt < 0) {
            if (/\b\w+\.publish\s*\(/.test(stmtText)) {
              sawPublishAt = i;
              publishExpr = stmtText.trim().slice(0, 48);
            }
            continue;
          }
          // Stop tracking if control flow branches or an unconditional `this.render*(` appears
          if (stmt.type === "ExpressionStatement") {
            const expr = stmt.expression as AstNode | undefined;
            const call =
              expr?.type === "UnaryExpression" && expr.operator === "void"
                ? (expr.argument as AstNode | undefined)
                : expr;
            const renderMethod = call ? getMemberMethodName(call) : null;
            if (
              call &&
              renderMethod &&
              /^render[A-Z]/.test(renderMethod) &&
              getMemberObjectText(call, source) === "this"
            ) {
              report({
                path: file,
                line: call.loc?.start.line ?? 1,
                column: (call.loc?.start.column ?? 0) + 1,
                message: `Unconditional "this.${renderMethod}()" after "${publishExpr}" causes a double redraw because store subscribers already render synchronously on publish()`,
              });
              break;
            }
          }
        }
      }
    });
  }
}

const rule: LintRule = {
  id: "no-broad-event-full-refresh",
  title: "Forbid fine-grained domain events from triggering coarse full-screen refreshes or publish+render double paints",
  severity: "error",
  include: [...RENDERER_INCLUDE],
  check,
};

export default rule;
