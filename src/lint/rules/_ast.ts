import { parse, type ParserPlugin } from "@babel/parser";
import path from "node:path";
import { isTestFile } from "./_mask.js";

export type AstNode = Record<string, unknown> & {
  type: string;
  loc?: { start: { line: number; column: number } };
};

export type ExtractedImport = {
  spec: string;
  resolved: string | null;
  isTypeOnly: boolean;
  kind: "import" | "export-from" | "dynamic-import" | "require" | "import-type";
  line: number;
  column: number;
};

export function shouldLintSourceFile(file: string): boolean {
  if (isTestFile(file)) return false;
  if (file.endsWith(".d.ts")) return false;
  if (
    file.includes("/__fixtures__/") ||
    file.includes("/__testing__/") ||
    file.includes("/tmp/")
  ) {
    return false;
  }
  return true;
}

export function parseSourceAst(file: string, source: string): AstNode | null {
  const plugins: ParserPlugin[] = ["decorators-legacy", "importAttributes"];
  if (file.endsWith(".ts") || file.endsWith(".tsx")) plugins.push("typescript");
  if (file.endsWith(".tsx") || file.endsWith(".jsx")) plugins.push("jsx");
  try {
    const parsed = parse(source, {
      sourceType: "unambiguous",
      plugins,
      errorRecovery: true,
    });
    return parsed.program as unknown as AstNode;
  } catch {
    return null;
  }
}

export function walkAst(
  node: AstNode | null | undefined,
  parents: AstNode[],
  visitor: (node: AstNode, parents: readonly AstNode[]) => void,
): void {
  if (!node || typeof node !== "object" || typeof node.type !== "string") return;
  visitor(node, parents);
  parents.push(node);
  for (const key of Object.keys(node)) {
    if (
      key === "loc" ||
      key === "start" ||
      key === "end" ||
      key === "tokens" ||
      key === "comments" ||
      key === "extra"
    ) {
      continue;
    }
    const val = node[key];
    if (Array.isArray(val)) {
      for (const item of val) {
        if (item && typeof item === "object" && typeof (item as AstNode).type === "string") {
          walkAst(item as AstNode, parents, visitor);
        }
      }
    } else if (val && typeof val === "object" && typeof (val as AstNode).type === "string") {
      walkAst(val as AstNode, parents, visitor);
    }
  }
  parents.pop();
}

export function resolveRelativeModule(
  fromFile: string,
  spec: string,
  knownFiles: ReadonlySet<string>,
): string | null {
  if (!spec.startsWith(".")) return null;
  const fromDir = path.posix.dirname(fromFile);
  const base = path.posix.normalize(path.posix.join(fromDir, spec));
  const candidates: string[] = [];
  if (/\.(?:js|jsx|mjs|cjs)$/.test(base)) {
    const stem = base.replace(/\.(?:js|jsx|mjs|cjs)$/, "");
    candidates.push(
      `${stem}.ts`,
      `${stem}.tsx`,
      base,
      `${stem}.mjs`,
      `${stem}.cjs`,
      `${stem}/index.ts`,
      `${stem}/index.tsx`,
      `${stem}/index.js`,
    );
  } else if (/\.(?:ts|tsx)$/.test(base)) {
    candidates.push(base);
  } else {
    candidates.push(
      `${base}.ts`,
      `${base}.tsx`,
      `${base}.js`,
      `${base}.mjs`,
      `${base}/index.ts`,
      `${base}/index.tsx`,
      `${base}/index.js`,
    );
  }
  for (const candidate of candidates) {
    if (knownFiles.has(candidate)) return candidate;
  }
  return null;
}

export function extractImports(
  program: AstNode,
  file: string,
  knownFiles: ReadonlySet<string>,
): ExtractedImport[] {
  const out: ExtractedImport[] = [];
  const push = (
    spec: string,
    isTypeOnly: boolean,
    kind: ExtractedImport["kind"],
    node: AstNode,
  ): void => {
    const line = node.loc?.start.line ?? 1;
    const column = (node.loc?.start.column ?? 0) + 1;
    out.push({
      spec,
      resolved: resolveRelativeModule(file, spec, knownFiles),
      isTypeOnly,
      kind,
      line,
      column,
    });
  };

  walkAst(program, [], (node) => {
    if (node.type === "ImportDeclaration") {
      const source = node.source as AstNode | undefined;
      if (typeof source?.value !== "string") return;
      const specifiers = Array.isArray(node.specifiers) ? (node.specifiers as AstNode[]) : [];
      const isTypeOnly =
        node.importKind === "type" ||
        (specifiers.length > 0 && specifiers.every((s) => s.importKind === "type"));
      push(source.value, isTypeOnly, "import", node);
      return;
    }
    if (node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") {
      const source = node.source as AstNode | undefined;
      if (typeof source?.value !== "string") return;
      const specifiers = Array.isArray(node.specifiers) ? (node.specifiers as AstNode[]) : [];
      const isTypeOnly =
        node.exportKind === "type" ||
        (node.type === "ExportNamedDeclaration" &&
          specifiers.length > 0 &&
          specifiers.every((s) => s.exportKind === "type"));
      push(source.value, isTypeOnly, "export-from", node);
      return;
    }
    if (node.type === "TSImportType") {
      const argument = node.argument as AstNode | undefined;
      if (typeof argument?.value === "string") {
        push(argument.value, true, "import-type", node);
      }
      return;
    }
    if (node.type === "CallExpression") {
      const callee = node.callee as AstNode | undefined;
      const args = Array.isArray(node.arguments) ? (node.arguments as AstNode[]) : [];
      const first = args[0];
      if (!callee || !first || first.type !== "StringLiteral" || typeof first.value !== "string") {
        return;
      }
      if (callee.type === "Import") {
        push(first.value, false, "dynamic-import", node);
      } else if (callee.type === "Identifier" && callee.name === "require") {
        push(first.value, false, "require", node);
      }
    }
  });

  return out;
}

const TIMER_RECEIVERS = new Set(["window", "globalThis", "global", "self", "timers"]);

export function getTimerCalleeName(
  callNode: AstNode,
): "setTimeout" | "setInterval" | "clearTimeout" | "clearInterval" | null {
  if (callNode.type !== "CallExpression") return null;
  const callee = callNode.callee as AstNode | undefined;
  if (!callee) return null;
  let name: unknown = null;
  if (callee.type === "Identifier") {
    name = callee.name;
  } else if (callee.type === "MemberExpression" && callee.computed !== true) {
    const obj = callee.object as AstNode | undefined;
    const prop = callee.property as AstNode | undefined;
    if (
      obj?.type === "Identifier" &&
      typeof obj.name === "string" &&
      TIMER_RECEIVERS.has(obj.name) &&
      prop?.type === "Identifier"
    ) {
      name = prop.name;
    }
  }
  if (
    name === "setTimeout" ||
    name === "setInterval" ||
    name === "clearTimeout" ||
    name === "clearInterval"
  ) {
    return name;
  }
  return null;
}

export function isCallResultDiscarded(callNode: AstNode, parents: readonly AstNode[]): boolean {
  let idx = parents.length - 1;
  let cur: AstNode | undefined = parents[idx];
  // Unwrap chained `.unref()` or `.unref?.()` calls
  if (
    cur &&
    (cur.type === "MemberExpression" || cur.type === "OptionalMemberExpression") &&
    (cur.property as AstNode | undefined)?.name === "unref"
  ) {
    const next = parents[idx - 1];
    if (next && (next.type === "CallExpression" || next.type === "OptionalCallExpression")) {
      idx -= 2;
      cur = parents[idx];
    }
  }
  if (!cur) return false;
  if (cur.type === "ExpressionStatement") return true;
  if (
    cur.type === "UnaryExpression" &&
    cur.operator === "void" &&
    parents[idx - 1]?.type === "ExpressionStatement"
  ) {
    return true;
  }
  // Ignore check if callNode itself is not the expression of a statement
  void callNode;
  return false;
}
