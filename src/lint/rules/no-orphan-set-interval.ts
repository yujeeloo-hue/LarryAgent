import type { LintContext, LintRule } from "../types.js";
import { maskLiterals, position } from "./_mask.js";
import {
  getTimerCalleeName,
  isCallResultDiscarded,
  parseSourceAst,
  shouldLintSourceFile,
  walkAst,
  type AstNode,
} from "./_ast.js";

const SET_INTERVAL = /(?<![\w$.])(?:window\s*\.\s*|globalThis\s*\.\s*|self\s*\.\s*)?setInterval\s*\(/g;
const CLEAR_INTERVAL = /(?<![\w$.])(?:window\s*\.\s*|globalThis\s*\.\s*|self\s*\.\s*)?clearInterval\s*\(/;

async function check({ files, readFile, report }: LintContext): Promise<void> {
  for (const file of files) {
    if (!shouldLintSourceFile(file)) continue;
    const source = await readFile(file);
    const masked = maskLiterals(source);
    SET_INTERVAL.lastIndex = 0;
    const matches: number[] = [];
    let match = SET_INTERVAL.exec(masked);
    while (match) {
      matches.push(match.index);
      match = SET_INTERVAL.exec(masked);
    }
    if (matches.length === 0) continue;

    const hasClear = CLEAR_INTERVAL.test(masked);
    if (!hasClear) {
      const first = matches[0]!;
      const { line, column } = position(masked, first);
      report({
        path: file,
        line,
        column,
        message:
          matches.length === 1
            ? "setInterval() needs a matching clearInterval() in the same file"
            : `${matches.length} setInterval() calls need a matching clearInterval() in the same file`,
      });
      continue;
    }

    const program = parseSourceAst(file, source);
    if (!program) continue;
    walkAst(program, [], (node, parents) => {
      if (getTimerCalleeName(node) !== "setInterval") return;
      const line = node.loc?.start.line ?? 1;
      const column = (node.loc?.start.column ?? 0) + 1;
      if (isCallResultDiscarded(node, parents)) {
        report({
          path: file,
          line,
          column,
          message: "setInterval() handle is discarded and can never be cleared with clearInterval()",
        });
      }
      const args = Array.isArray(node.arguments) ? (node.arguments as AstNode[]) : [];
      const cb = args[0];
      if (
        cb &&
        (cb.type === "ArrowFunctionExpression" || cb.type === "FunctionExpression") &&
        cb.async === true
      ) {
        report({
          path: file,
          line,
          column,
          message:
            "Avoid passing an async callback to setInterval(); overlapping executions and unhandled rejections can occur (use an explicit in-flight guard or chained setTimeout)",
        });
      }
    });
  }
}

const rule: LintRule = {
  id: "no-orphan-set-interval",
  title: "setInterval requires clearInterval, a retained handle, and a non-async callback",
  severity: "error",
  include: ["src/**/*.ts", "src/**/*.tsx", "relay/src/**/*.ts", "relay/web/src/**/*.ts"],
  check,
};

export default rule;
