import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const manageCss = readFileSync(new URL("../src/manage-navigation.css", import.meta.url), "utf8");

type Rule = { selector: string; body: string };

/** Rules of one stylesheet level: `@media` blocks stay opaque, comments are dropped. */
function rules(source: string): Rule[] {
  const out: Rule[] = [];
  let prelude = "";
  let depth = 0;
  let start = -1;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]!;
    if (depth === 0 && ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? source.length : end + 1;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) start = i + 1;
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        out.push({ selector: prelude.trim(), body: source.slice(start, i) });
        prelude = "";
        start = -1;
      }
    } else if (depth === 0) {
      prelude += ch;
    }
  }
  return out;
}

/** The rules inside the phone breakpoint, ignoring any nested at-rule block. */
function mobileRules(): Rule[] {
  const blocks = rules(manageCss).filter((rule) => rule.selector.startsWith("@media (max-width: 768px)"));
  assert.ok(blocks.length > 0, "expected the mobile manage navigation block");
  return blocks.flatMap((block) => rules(block.body));
}

const rowRule = () => {
  const rule = mobileRules().find((candidate) => candidate.selector === ".manage-nav-rows .side-item");
  assert.ok(rule, "expected a phone rule for .manage-nav-rows .side-item");
  return rule.body;
};

test("phone settings rows use the taller iOS-style list height", () => {
  const body = rowRule();
  assert.match(body, /min-height:\s*52px;/);
  assert.match(body, /padding:\s*0 12px;/);
});

test("phone settings rows lock out text selection, callouts and link dragging", () => {
  const lock = mobileRules().find((rule) => {
    const selectors = rule.selector.split(",").map((part) => part.trim());
    return selectors.includes(".manage-nav-rows .side-item") && selectors.includes(".manage-nav-rows .side-item *");
  });
  assert.ok(lock, "expected a phone rule locking the row and its descendants");
  assert.match(lock.body, /-webkit-user-select:\s*none;/);
  assert.match(lock.body, /(?:^|[\s;])user-select:\s*none;/);
  assert.match(lock.body, /-webkit-touch-callout:\s*none;/);
  assert.match(lock.body, /-webkit-user-drag:\s*none;/);
});
