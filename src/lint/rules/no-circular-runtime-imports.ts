import type { LintContext, LintRule } from "../types.js";
import {
  extractImports,
  parseSourceAst,
  shouldLintSourceFile,
  type ExtractedImport,
} from "./_ast.js";

function findRuntimeSCCs(
  nodes: readonly string[],
  adj: ReadonlyMap<string, ReadonlySet<string>>,
): string[][] {
  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const sccs: string[][] = [];

  const strongconnect = (v: string): void => {
    indices.set(v, index);
    lowlink.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    for (const w of adj.get(v) ?? []) {
      if (!indices.has(w)) {
        strongconnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const comp: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        comp.push(w);
      } while (w !== v);
      if (comp.length > 1) {
        sccs.push(comp.sort());
      }
    }
  };

  for (const node of nodes) {
    if (!indices.has(node)) strongconnect(node);
  }
  return sccs;
}

async function check({ files, readFile, report }: LintContext): Promise<void> {
  const candidates = files.filter(shouldLintSourceFile).sort();
  if (candidates.length === 0) return;

  const knownFiles = new Set(candidates);
  const adj = new Map<string, Set<string>>();
  const runtimeEdgesByFile = new Map<string, ExtractedImport[]>();

  for (const file of candidates) {
    const source = await readFile(file);
    const program = parseSourceAst(file, source);
    const targets = new Set<string>();
    const runtimeEdges: ExtractedImport[] = [];
    if (program) {
      for (const imp of extractImports(program, file, knownFiles)) {
        if (imp.isTypeOnly || !imp.resolved || imp.resolved === file) continue;
        targets.add(imp.resolved);
        runtimeEdges.push(imp);
      }
    }
    adj.set(file, targets);
    runtimeEdgesByFile.set(file, runtimeEdges);
  }

  const sccs = findRuntimeSCCs(candidates, adj);
  for (const scc of sccs) {
    const members = new Set(scc);
    const summary =
      scc.length <= 5
        ? scc.join(" <-> ")
        : `${scc.slice(0, 4).join(" <-> ")} <-> … (+${scc.length - 4} files)`;
    for (const file of scc) {
      const firstCycleEdge = (runtimeEdgesByFile.get(file) ?? []).find(
        (edge) => edge.resolved !== null && members.has(edge.resolved),
      );
      report({
        path: file,
        line: firstCycleEdge?.line ?? 1,
        column: firstCycleEdge?.column ?? 1,
        message: `Runtime circular import involving "${firstCycleEdge?.resolved ?? file}" (cycle: ${summary})`,
      });
    }
  }
}

const rule: LintRule = {
  id: "no-circular-runtime-imports",
  title: "Forbid runtime circular imports between source files",
  severity: "error",
  include: ["src/**/*.ts", "src/**/*.tsx", "relay/src/**/*.ts", "relay/web/src/**/*.ts"],
  check,
};

export default rule;
