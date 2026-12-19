import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function readRepo(relativeFromHere: string): string {
  return readFileSync(new URL(relativeFromHere, import.meta.url), "utf8");
}

const cocoCss = readRepo("./coco.css");
const themeTs = readRepo("../../state/theme.ts");
const tokens = JSON.parse(readRepo("../../../../../design-system/tokens.json")) as {
  client: { themes: Record<"dark" | "light", Record<string, string>> };
};

function badgeRule(): string {
  const rule = cocoCss.match(/^\.coco-nav-badge \{([^}]*)\}/m);
  assert.ok(rule, "missing .coco-nav-badge base rule");
  return rule[1]!;
}

function containerBlock(maxWidth: number): string {
  const blocks = [...cocoCss.matchAll(new RegExp(`@container\\(max-width:${maxWidth}px\\) \\{([\\s\\S]*?)\\n\\}`, "g"))];
  // coco.css has several 500px containers; the navigation rail one carries the 55px nav token.
  const block = blocks.map((m) => m[1]!).find((body) => body.includes("--coco-nav-width:55px"));
  assert.ok(block, `missing @container(max-width:${maxWidth}px) navigation block`);
  return block;
}

test("badge draws its lift from the gloss and shadow tokens, not a flat fill", () => {
  const rule = badgeRule();
  assert.match(rule, /background-color:\s*var\(--nav-badge-bg\);/);
  assert.match(rule, /background-image:\s*var\(--nav-badge-gloss,\s*none\);/);
  assert.match(rule, /box-shadow:\s*var\(--nav-badge-shadow,\s*none\);/);
  // A flat `background:` shorthand would silently drop the gradient for any theme.
  assert.doesNotMatch(rule, /(^|;)\s*background:\s*var\(--nav-badge-bg\)/);
  // Geometry stays the shipped 12px pill.
  for (const decl of [
    "min-width:12px",
    "height:12px",
    "padding:0 3.5px",
    "border-radius:999px",
    "font-size:8.5px",
    "font-weight:650",
    "font-variant-numeric:tabular-nums",
  ]) {
    assert.ok(rule.includes(decl), `badge geometry changed: ${decl}`);
  }
});

test("dark and light carry different gloss and shadow values", () => {
  const dark = tokens.client.themes.dark;
  const light = tokens.client.themes.light;
  for (const theme of [dark, light]) {
    assert.match(theme["--nav-badge-gloss"] ?? "", /^linear-gradient\(180deg,/);
    assert.match(theme["--nav-badge-shadow"] ?? "", /inset 0 \.5px 0 rgba\(255, 255, 255/);
  }
  // The dark sidebar is #0c0c0c: a black shadow cannot darken it, so the lift lives in the gloss.
  assert.notEqual(dark["--nav-badge-gloss"], light["--nav-badge-gloss"], "light needs its own deeper gloss");
  assert.notEqual(dark["--nav-badge-shadow"], light["--nav-badge-shadow"], "light needs its own shadow");
  assert.match(light["--nav-badge-shadow"]!, /rgba\(18, 52, 86,/, "light shadow is cool-grey, not warm");
  assert.match(dark["--nav-badge-gloss"]!, /#ffb52f 56%/);
  assert.match(light["--nav-badge-gloss"]!, /#e78f06 100%/);
  // theme.ts is the source of truth the generated tokens.json mirrors.
  for (const value of [dark["--nav-badge-gloss"]!, dark["--nav-badge-shadow"]!, light["--nav-badge-gloss"]!, light["--nav-badge-shadow"]!]) {
    assert.ok(themeTs.includes(value), `theme.ts missing token value ${value}`);
  }
});

test("the 55px rail collapses the pill into a corner dot instead of overflowing the row", () => {
  // Regression: the compact row's content box is exactly one 17px icon, so a 12px pill plus two
  // 10px flex gaps overflowed the 45px row by ~18px and made the sidebar scroll horizontally.
  const block = containerBlock(500);
  const rule = block.match(/\.coco-nav-badge \{([^}]*)\}/);
  assert.ok(rule, "compact container must override the badge");
  const decls = rule[1]!;
  for (const decl of [
    "position:absolute",
    "left:27px",
    "top:7px",
    "margin:0",
    "min-width:8px",
    "height:8px",
    "padding:0",
    "font-size:0",
  ]) {
    assert.ok(decls.includes(decl), `compact badge missing ${decl}`);
  }
  assert.ok(containerBlock(500).includes("--coco-nav-width:55px"), "compact rail must stay 55px");
  // The count stays readable for assistive tech through the item label.
  assert.match(readRepo("./navBadge.ts"), /aria-label/);
  assert.match(readRepo("./navBadge.ts"), /waiting/);
});
