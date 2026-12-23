import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const style = readFileSync(new URL("../src/style.css", import.meta.url), "utf8");
const manageCss = readFileSync(new URL("../src/manage-navigation.css", import.meta.url), "utf8");

type Block = { prelude: string; body: string };

/** Top-level rules of a stylesheet: `@media` blocks stay opaque, comments are dropped. */
function topLevelBlocks(source: string): Block[] {
  const blocks: Block[] = [];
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
        blocks.push({ prelude: prelude.trim(), body: source.slice(start, i) });
        prelude = "";
        start = -1;
      }
    } else if (depth === 0) {
      prelude += ch;
    }
  }
  return blocks;
}

const styleBlocks = topLevelBlocks(style);

test("manage nav rows only paint a hover background for hover-capable pointers", () => {
  const bare = styleBlocks.filter(
    (block) => !block.prelude.startsWith("@media (hover: hover)") && /\.side-item:hover/.test(block.body),
  );
  assert.deepEqual(
    bare.map((block) => block.prelude),
    [],
    "a plain .side-item:hover rule sticks to taps on touch screens",
  );

  const hoverScoped = styleBlocks.find((block) => block.prelude.startsWith("@media (hover: hover)"));
  assert.ok(hoverScoped, "expected the hover-capable media block in style.css");
  assert.match(hoverScoped.body, /\.side-item:hover\s*\{[^}]*background:\s*var\(--hover\);/);
});

test("mobile manage nav cancels the hover tint outright and keeps tap feedback", () => {
  const mobile = topLevelBlocks(manageCss).filter((block) => block.prelude.startsWith("@media (max-width: 768px)"));
  assert.ok(mobile.length > 0, "expected the mobile manage navigation block");
  const body = mobile.map((block) => block.body).join("\n");
  assert.match(body, /\.manage-nav-rows \.side-item:active\s*\{[^}]*background:\s*var\(--hover\);/);
  // Phone settings rows must stay untinted for every pointer, so the mobile block cancels the desktop
  // `.side-item:hover` rule instead of relying on `(hover: hover)` (phones disagree about that query).
  const hoverRules = [...body.matchAll(/\.manage-nav-rows \.side-item:hover\s*\{([^}]*)\}/g)].map((match) => match[1]!);
  assert.ok(hoverRules.length > 0, "the mobile block must neutralize the desktop hover tint");
  for (const rule of hoverRules) {
    assert.match(rule, /background:\s*transparent;/);
    assert.doesNotMatch(rule, /var\(--hover\)|var\(--active\)/, "a phone settings row must never paint a hover tint");
  }
});
