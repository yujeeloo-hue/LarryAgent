import { walkAst, type AstNode } from "./_ast.js";

export const RENDERER_INCLUDE = [
  "src/renderer/src/**/*.ts",
  "src/renderer/src/**/*.tsx",
  "relay/web/src/**/*.ts",
  "relay/web/src/**/*.tsx",
] as const;

export function isFunctionNode(node: AstNode): boolean {
  return (
    node.type === "FunctionDeclaration" ||
    node.type === "FunctionExpression" ||
    node.type === "ArrowFunctionExpression" ||
    node.type === "ClassMethod" ||
    node.type === "ObjectMethod"
  );
}

export function getNodeText(source: string, node: AstNode | null | undefined): string {
  if (!node) return "";
  const start = node.start as number | undefined;
  const end = node.end as number | undefined;
  if (typeof start === "number" && typeof end === "number") {
    return source.slice(start, end);
  }
  return "";
}

export function getEnclosingFunction(
  parents: readonly AstNode[],
): { fn: AstNode; index: number } | null {
  for (let i = parents.length - 1; i >= 0; i -= 1) {
    const p = parents[i]!;
    if (isFunctionNode(p)) return { fn: p, index: i };
  }
  return null;
}

export function getFunctionName(fn: AstNode, parents: readonly AstNode[], fnIndex: number): string {
  if (fn.type === "FunctionDeclaration" && (fn.id as AstNode | undefined)?.name) {
    return String((fn.id as AstNode).name);
  }
  if ((fn.type === "ClassMethod" || fn.type === "ObjectMethod") && (fn.key as AstNode | undefined)?.name) {
    return String((fn.key as AstNode).name);
  }
  const parent = fnIndex > 0 ? parents[fnIndex - 1] : undefined;
  if (parent?.type === "VariableDeclarator" && (parent.id as AstNode | undefined)?.name) {
    return String((parent.id as AstNode).name);
  }
  if (
    (parent?.type === "ObjectProperty" || parent?.type === "ClassProperty") &&
    (parent.key as AstNode | undefined)?.name
  ) {
    return String((parent.key as AstNode).name);
  }
  return "";
}

export function isLifecycleOrResetName(name: string): boolean {
  if (!name) return false;
  return /^(constructor|mount|unmount|init|initialize|setup|destroy|dispose|cleanup|teardown|reset|clear|close|hide|showEnabled|showDisabled|build[A-Z]|create[A-Z]|make[A-Z])/.test(
    name,
  );
}

export function getReplaceChildrenCall(
  node: AstNode,
  source: string,
): { target: string; args: AstNode[] } | null {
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
  if (prop?.type !== "Identifier" || prop.name !== "replaceChildren") return null;
  const target = getNodeText(source, callee.object as AstNode).replace(/\s+/g, "");
  const args = Array.isArray(node.arguments) ? (node.arguments as AstNode[]) : [];
  return { target, args };
}

/**
 * Walk statements/expressions inside `fnNode` WITHOUT crossing into nested function bodies
 * (e.g. click handlers or unrelated nested closures), except optional inline array iterator callbacks
 * like `.map(...)` / `.forEach(...)` when `enterIterators` is true.
 */
export function walkShallowFunction(
  fnNode: AstNode,
  visitor: (node: AstNode, parents: readonly AstNode[]) => void,
  options?: { enterIterators?: boolean; enterPromiseThen?: boolean },
): void {
  const enterIterators = options?.enterIterators === true;
  const enterPromiseThen = options?.enterPromiseThen === true;

  const isAllowedNestedCallback = (node: AstNode, parents: readonly AstNode[]): boolean => {
    const parent = parents[parents.length - 1];
    if (!parent || (parent.type !== "CallExpression" && parent.type !== "OptionalCallExpression")) {
      return false;
    }
    const callee = parent.callee as AstNode | undefined;
    if (
      !callee ||
      (callee.type !== "MemberExpression" && callee.type !== "OptionalMemberExpression") ||
      callee.computed === true
    ) {
      return false;
    }
    const method = (callee.property as AstNode | undefined)?.name;
    if (enterIterators && (method === "map" || method === "forEach" || method === "flatMap")) {
      return true;
    }
    if (enterPromiseThen && (method === "then" || method === "catch" || method === "finally")) {
      return true;
    }
    return false;
  };

  const visit = (node: AstNode | null | undefined, parents: AstNode[]): void => {
    if (!node || typeof node !== "object" || typeof node.type !== "string") return;
    if (node !== fnNode && isFunctionNode(node) && !isAllowedNestedCallback(node, parents)) {
      return;
    }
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
            visit(item as AstNode, parents);
          }
        }
      } else if (val && typeof val === "object" && typeof (val as AstNode).type === "string") {
        visit(val as AstNode, parents);
      }
    }
    parents.pop();
  };

  const body = fnNode.body as AstNode | undefined;
  if (body) visit(body, [fnNode]);
}

/**
 * Returns true if `target` is a simple local identifier initialized via `document.createElement*`
 * inside `fnNode` (i.e. a fresh detached node, not a persistent mounted DOM container).
 */
export function isLocalCreatedElement(target: string, fnNode: AstNode, source: string): boolean {
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(target)) return false;
  let createdLocally = false;
  walkShallowFunction(fnNode, (node) => {
    if (createdLocally) return;
    if (node.type === "VariableDeclarator") {
      const id = node.id as AstNode | undefined;
      if (id?.type === "Identifier" && id.name === target && node.init) {
        const initText = getNodeText(source, node.init as AstNode);
        if (/\b(createElement|createElementNS|cloneNode|el)\s*\(/.test(initText)) {
          createdLocally = true;
        }
      }
    }
  });
  return createdLocally;
}

/**
 * Returns true for leaf/inline UI elements (buttons, icons, badges, chips, status labels, tooltips)
 * where `el.replaceChildren(icon, text)` is idiomatic and not a list/pane container wipe.
 */
export function isInlineLeafTarget(target: string): boolean {
  const leaf = target.split(".").pop() ?? target;
  return /(btn|button|icon|badge|chip|label|span|count|status|tooltip|tip|brand|slot|toggle|spinner|avatar|dot|pill|crumb|caret|arrow|trigger|glyph|chevron|heading|title|caption|text|meta|summary|rate|eta|notice|hint|action|actions|trailing|leading|prefix|suffix|headerActions|rightSlot)$/i.test(
    leaf,
  );
}

/**
 * Returns true if `callNode` sits inside the `update` / `create` / `empty` callback
 * of a `reconcileKeyedChildren(...)` call.
 */
export function isInsideKeyedReconcileCallback(parents: readonly AstNode[]): boolean {
  for (let i = parents.length - 1; i >= 0; i -= 1) {
    const p = parents[i]!;
    if (p.type === "CallExpression") {
      const callee = p.callee as AstNode | undefined;
      if (callee?.type === "Identifier" && callee.name === "reconcileKeyedChildren") {
        return true;
      }
      if (
        callee?.type === "MemberExpression" &&
        (callee.property as AstNode | undefined)?.name === "reconcileKeyedChildren"
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Returns true if the enclosing function sits inside `createSectionRenderer(...)` or `createDirtyRegion(...)`.
 */
export function isInsideGuardedRendererHelper(parents: readonly AstNode[]): boolean {
  for (let i = parents.length - 1; i >= 0; i -= 1) {
    const p = parents[i]!;
    if (p.type === "CallExpression") {
      const callee = p.callee as AstNode | undefined;
      if (
        callee?.type === "Identifier" &&
        (callee.name === "createSectionRenderer" || callee.name === "createDirtyRegion")
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Returns true if `fnNode` has an explicit early-return signature/equality guard before doing work,
 * e.g. `if (sig === this.lastSig) return;` or `if (this.lastKey === key) return;`, OR guards the
 * DOM replacement behind an explicit identity/cache check (`if (host.firstElementChild !== el)`).
 */
export function hasChangeGuardEarlyReturn(fnNode: AstNode, source: string): boolean {
  let guarded = false;
  walkShallowFunction(fnNode, (node) => {
    if (guarded) return;
    if (node.type === "IfStatement") {
      const testText = getNodeText(source, node.test as AstNode);
      const consText = getNodeText(source, node.consequent as AstNode);
      if (
        /\breturn\b/.test(consText) &&
        /(===|!==)/.test(testText) &&
        /(last|prev|sig|signature|key|hash|cache|version|rendered|loaded|current|active|same|unchanged|firstElementChild|parentElement)/i.test(
          testText,
        )
      ) {
        guarded = true;
        return;
      }
      if (
        /(firstElementChild\s*!==|parentElement\s*!==|!cached\s*\|\|\s*cached\.key\s*!==)/.test(
          testText,
        ) &&
        /replaceChildren/.test(consText)
      ) {
        guarded = true;
      }
    }
  });
  return guarded;
}

/**
 * Check whether `fnNode` or any enclosing method/function within the same class/module scope
 * (for inline `.then(...)` callbacks or local helper arrows) already holds a change signature guard.
 */
export function hasEnclosingChangeGuard(
  parents: readonly AstNode[],
  source: string,
): boolean {
  for (let i = parents.length - 1; i >= 0; i -= 1) {
    const p = parents[i]!;
    if (!isFunctionNode(p)) continue;
    if (hasChangeGuardEarlyReturn(p, source)) return true;
    // Stop walking once we reach a class method or top-level named function declaration
    if (p.type === "ClassMethod" || p.type === "ObjectMethod") break;
    if (p.type === "FunctionDeclaration" && (parents[i - 1]?.type === "Program" || parents[i - 1]?.type === "ExportNamedDeclaration")) {
      break;
    }
  }
  return false;
}

export function subtreeHasCall(root: AstNode, predicate: (name: string, node: AstNode) => boolean): boolean {
  let matched = false;
  walkAst(root, [], (node) => {
    if (matched) return;
    if (node.type === "CallExpression" || node.type === "OptionalCallExpression" || node.type === "NewExpression") {
      const callee = node.callee as AstNode | undefined;
      let name = "";
      if (callee?.type === "Identifier") name = String(callee.name);
      else if (
        callee &&
        (callee.type === "MemberExpression" || callee.type === "OptionalMemberExpression") &&
        callee.computed !== true &&
        (callee.property as AstNode | undefined)?.type === "Identifier"
      ) {
        name = String((callee.property as AstNode).name);
      }
      if (name && predicate(name, node)) matched = true;
    }
  });
  return matched;
}
