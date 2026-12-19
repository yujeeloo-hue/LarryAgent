import type { LintContext, LintRule } from "../types.js";
import {
  getTimerCalleeName,
  isCallResultDiscarded,
  parseSourceAst,
  shouldLintSourceFile,
  walkAst,
  type AstNode,
} from "./_ast.js";

const BACKEND_PREFIXES = [
  "src/main/",
  "src/agent/",
  "src/agentd/",
  "src/session/",
  "src/llm/",
  "src/coco/",
  "src/memory/",
  "src/memorySync/",
  "src/loops/",
  "src/mcp/",
  "src/hooks/",
  "src/tools/",
  "src/remote/",
  "src/debug/",
  "src/unreal/",
  "src/web/",
  "src/skills/",
  "src/skillWorkflows/",
  "relay/src/",
];

function isBackendFile(file: string): boolean {
  return BACKEND_PREFIXES.some((prefix) => file.startsWith(prefix));
}

function isPromiseRaceCall(node: AstNode): boolean {
  if (node.type !== "CallExpression") return false;
  const callee = node.callee as AstNode | undefined;
  if (!callee || callee.type !== "MemberExpression" || callee.computed === true) return false;
  const obj = callee.object as AstNode | undefined;
  const prop = callee.property as AstNode | undefined;
  return obj?.type === "Identifier" && obj.name === "Promise" && prop?.type === "Identifier" && prop.name === "race";
}

function enclosingFunctionOrProgram(parents: readonly AstNode[]): AstNode | null {
  for (let i = parents.length - 1; i >= 0; i -= 1) {
    const p = parents[i]!;
    if (
      p.type === "FunctionDeclaration" ||
      p.type === "FunctionExpression" ||
      p.type === "ArrowFunctionExpression" ||
      p.type === "ClassMethod" ||
      p.type === "ObjectMethod" ||
      p.type === "Program"
    ) {
      return p;
    }
  }
  return null;
}

function subtreeHasClearTimeout(root: AstNode): boolean {
  let found = false;
  walkAst(root, [], (node) => {
    if (found) return;
    if (getTimerCalleeName(node) === "clearTimeout") found = true;
  });
  return found;
}

function findDirectTimeoutCalls(root: AstNode): AstNode[] {
  const hits: AstNode[] = [];
  walkAst(root, [], (node) => {
    if (getTimerCalleeName(node) === "setTimeout") {
      hits.push(node);
    }
  });
  return hits;
}

function isInsideNewPromise(parents: readonly AstNode[]): boolean {
  for (let i = parents.length - 1; i >= Math.max(0, parents.length - 6); i -= 1) {
    const p = parents[i]!;
    if (p.type === "NewExpression") {
      const callee = p.callee as AstNode | undefined;
      if (callee?.type === "Identifier" && callee.name === "Promise") return true;
    }
  }
  return false;
}

async function check({ files, readFile, report }: LintContext): Promise<void> {
  for (const file of files) {
    if (!shouldLintSourceFile(file)) continue;
    const source = await readFile(file);
    if (!source.includes("setTimeout")) continue;
    const program = parseSourceAst(file, source);
    if (!program) continue;

    const backend = isBackendFile(file);

    walkAst(program, [], (node, parents) => {
      // 1. Promise.race with un-cleared setTimeout
      if (isPromiseRaceCall(node)) {
        const args = Array.isArray(node.arguments) ? (node.arguments as AstNode[]) : [];
        const firstArg = args[0];
        if (firstArg) {
          const raceTimeouts = findDirectTimeoutCalls(firstArg);
          if (raceTimeouts.length > 0) {
            const scope = enclosingFunctionOrProgram(parents);
            if (!scope || !subtreeHasClearTimeout(scope)) {
              const first = raceTimeouts[0]!;
              report({
                path: file,
                line: first.loc?.start.line ?? node.loc?.start.line ?? 1,
                column: (first.loc?.start.column ?? node.loc?.start.column ?? 0) + 1,
                message:
                  "setTimeout() inside Promise.race() must be cleared with clearTimeout() in finally (or use waitWithTimeout())",
              });
            }
          }
        }
        return;
      }

      // 2. Fire-and-forget backend setTimeout (return value discarded outside new Promise)
      if (backend && getTimerCalleeName(node) === "setTimeout") {
        if (!isInsideNewPromise(parents) && isCallResultDiscarded(node, parents)) {
          report({
            path: file,
            line: node.loc?.start.line ?? 1,
            column: (node.loc?.start.column ?? 0) + 1,
            message:
              "Backend setTimeout() handle is discarded; retain the timer handle so it can be cleared on stop/dispose",
          });
        }
      }
    });
  }
}

const rule: LintRule = {
  id: "no-leaked-timers",
  title: "Forbid leaked setTimeout handles in Promise.race and fire-and-forget backend timers",
  severity: "error",
  include: ["src/**/*.ts", "src/**/*.tsx", "relay/src/**/*.ts", "relay/web/src/**/*.ts"],
  check,
};

export default rule;
