import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const manageCss = readFileSync(new URL("../src/manage-navigation.css", import.meta.url), "utf8");
const style = readFileSync(new URL("../src/style.css", import.meta.url), "utf8");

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

const manageBlocks = topLevelBlocks(manageCss);
const rule = (prelude: string) => manageBlocks.find((block) => block.prelude === prelude);

test("list sections stretch to the panel height and scroll inside the card", () => {
  const panel = rule("#manageView .manage-body[data-list-fill]");
  assert.ok(panel, "expected the list-fill panel rule");
  assert.match(panel.body, /overflow:\s*hidden;/, "the panel must not scroll on its own as well");

  const card = rule("#manageView .manage-body[data-list-fill] > .card");
  assert.ok(card, "expected the list-fill card rule");
  assert.match(card.body, /flex:\s*1 1 auto;/);
  assert.match(card.body, /min-height:\s*0;/);
  assert.match(card.body, /flex-direction:\s*column;/);

  const body = rule("#manageView .manage-body[data-list-fill] > .card > .card-body");
  assert.ok(body, "expected the list-fill card body rule");
  assert.match(body.body, /flex:\s*1 1 auto;/);
  assert.match(body.body, /min-height:\s*0;/);

  const scroll = rule("#manageView .manage-body[data-list-fill] .card-scroll");
  assert.ok(scroll, "expected the list-fill scroll rule");
  assert.match(scroll.body, /max-height:\s*none;/, "the fixed 360/var(--list-scroll-cap) cap must drop");
  assert.match(scroll.body, /overflow-y:\s*auto;/);
  assert.match(scroll.body, /min-height:\s*0;/);
});

test("the list-fill rules outrank the generic card-scroll rules on both layouts", () => {
  // Phones flatten .card-scroll (`max-height: none; overflow: visible`) and ids win over classes,
  // so the fill selector must carry the view id to keep the inner scrollbar.
  const mobileFlatten = topLevelBlocks(style)
    .filter((block) => block.prelude.startsWith("@media (max-width: 768px)"))
    .map((block) => block.body)
    .join("\n");
  assert.match(mobileFlatten, /\.card-scroll\s*\{[^}]*overflow:\s*visible;/);
  const scroll = rule("#manageView .manage-body[data-list-fill] .card-scroll");
  assert.ok(scroll?.prelude.startsWith("#manageView "), "an id-prefixed selector is required to override style.css");
});

test("the phone head carries the section name so the card drops its duplicate title", () => {
  const mobile = manageBlocks.filter((block) => block.prelude.startsWith("@media (max-width: 768px)"));
  assert.ok(mobile.length > 0, "expected the mobile manage block");
  const body = mobile.map((block) => block.body).join("\n");
  assert.match(body, /\.manage-body > \.card > \.card-head \.t\s*\{\s*display:\s*none;/);
  assert.match(
    body,
    /\.manage-body > \.card > \.card-head:not\(:has\(\.d\)\):not\(:has\(\.card-actions\)\)\s*\{\s*display:\s*none;/,
    "a head left with nothing to show must disappear instead of leaving an empty strip",
  );
});
