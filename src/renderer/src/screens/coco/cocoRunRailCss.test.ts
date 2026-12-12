import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const cocoCss = readFileSync(new URL("./coco.css", import.meta.url), "utf8");

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = cocoCss.match(new RegExp(`^${escaped} \\{([^}]*)\\}`, "m"));
  assert.ok(match, `missing ${selector}`);
  return match[1]!;
}

function lightTrigger(): string {
  const match = cocoCss.match(/^:root\[data-theme="light"\] \.coco-run-trigger \{([^}]*)\}/m);
  assert.ok(match, "missing light .coco-run-trigger rule");
  return match[1]!;
}

function lightTail(): string {
  const match = cocoCss.match(/^:root\[data-theme="light"\] \.coco-run\.is-tail>\.coco-run-trigger::after \{([^}]*)\}/m);
  assert.ok(match, "missing light tail fill rule");
  return match[1]!;
}

function numberIn(source: string, name: string): number {
  const match = new RegExp(`${name}:\\s*(\\d+(?:\\.\\d+)?)px`).exec(source);
  assert.ok(match, `missing ${name}`);
  return Number(match[1]);
}

test("the dot is centred on the rail in both themes", () => {
  const trigger = rule(".coco-run-trigger");
  assert.match(trigger, /--coco-run-border:0px;/);
  assert.match(trigger, /--coco-run-dot-y:calc\(var\(--coco-run-rail-top\) \+ 9px\);/);
  const dot = rule(".coco-run-dot");
  assert.match(dot, /left:calc\(-1 \* \(var\(--coco-runs-inset\) \+ var\(--coco-run-border\)\)\);/);
  assert.match(dot, /top:var\(--coco-run-dot-y\);/);
  assert.match(dot, /transform:translate\(-50%,-50%\);/);
  assert.match(dot, /width:var\(--coco-run-dot-size\);/);
  assert.match(dot, /height:var\(--coco-run-dot-size\);/);
  assert.doesNotMatch(cocoCss, /1\.6 \* 11px/);
  assert.equal(numberIn(rule(".coco-runs-feed"), "--coco-run-dot-size"), 8);
  assert.match(lightTrigger(), /--coco-run-border: 1px;/);
});

test("the finished-run tail is two axis-aligned triangles that meet the card edge", () => {
  const shared = rule(".coco-run.is-tail>.coco-run-trigger::before,.coco-run.is-tail>.coco-run-trigger::after");
  assert.match(shared, /clip-path:polygon\(100% 0,0 50%,100% 100%\);/);
  assert.match(shared, /pointer-events:none;/);
  assert.doesNotMatch(shared, /transform|rotate/);
  const stroke = rule(".coco-run.is-tail>.coco-run-trigger::before");
  assert.match(stroke, /left:calc\(-1 \* var\(--coco-run-border\) - var\(--coco-run-tail\)\);/);
  assert.match(stroke, /top:calc\(var\(--coco-run-dot-y\) - var\(--coco-run-tail\)\);/);
  assert.match(stroke, /width:var\(--coco-run-tail\);/);
  assert.match(stroke, /height:calc\(var\(--coco-run-tail\) \* 2\);/);
  assert.match(stroke, /background:var\(--coco-run-tail-border\);/);
  const fill = rule(".coco-run.is-tail>.coco-run-trigger::after");
  assert.match(fill, /left:calc\(-1 \* var\(--coco-run-tail-inner\)\);/);
  assert.match(fill, /top:calc\(var\(--coco-run-dot-y\) - var\(--coco-run-tail-inner\)\);/);
  assert.match(fill, /width:var\(--coco-run-tail-inner\);/);
  assert.match(fill, /height:calc\(var\(--coco-run-tail-inner\) \* 2\);/);
  assert.match(fill, /background:var\(--coco-run-bg\);/);
  assert.match(fill, /transition:background-color 140ms ease,box-shadow 140ms ease;/);
  assert.match(rule(".coco-run-trigger"), /--coco-run-tail-inner:calc\(var\(--coco-run-tail\) \+ var\(--coco-run-border\) - var\(--coco-run-tail-inset\)\);/);
  assert.match(rule(".coco-run-trigger"), /--coco-run-tail-border:transparent;/);
  assert.equal(numberIn(rule(".coco-runs-feed"), "--coco-run-tail"), 7);
  const light = lightTrigger();
  assert.match(light, /--coco-run-tail-border: var\(--border\);/);
  assert.equal(numberIn(light, "--coco-run-tail-inset"), 1.41421);
});

test("the light tail paints an opaque base under the tint so hover never shows the card border", () => {
  // Regression: the light card carries a 1px border and the tail covers it. A translucent hover
  // tint let that border (and the tail's own 1px stroke) bleed through, so the arrow read darker
  // than the card and the seam looked like a divider line.
  assert.match(lightTrigger(), /--coco-run-base: var\(--coco-surface\);/);
  const tail = lightTail();
  assert.match(tail, /background-color: var\(--coco-run-base\);/);
  assert.match(tail, /box-shadow: inset 0 0 0 100px var\(--coco-run-bg\);/);
  // The fill must not paint the tint as a background colour here: background-color is the base layer.
  assert.doesNotMatch(tail, /(^|;)\s*background(-color)?:\s*var\(--coco-run-bg\)/);
  // Keeping the transition on the base rule leaves the reduced-motion override winning.
  assert.doesNotMatch(tail, /transition:/);
});

test("the tail tip clears the dot in the default and compact rails", () => {
  const feed = rule(".coco-runs-feed");
  const dot = numberIn(feed, "--coco-run-dot-size");
  assert.ok(numberIn(feed, "--coco-runs-inset") - dot / 2 - numberIn(feed, "--coco-run-tail") >= 2);
  const compact = cocoCss.match(/@container\(max-width:340px\) \{([\s\S]*?)\n\}/);
  assert.ok(compact, "missing compact container block");
  const compactFeed = compact[1]!.match(/\.coco-runs-feed \{([^}]*)\}/);
  assert.ok(compactFeed, "compact block must restyle the feed");
  const gap = numberIn(compactFeed[1]!, "--coco-runs-inset") - dot / 2 - numberIn(compactFeed[1]!, "--coco-run-tail");
  assert.ok(gap >= 2, `tail tip must clear the dot by at least 2px, got ${gap}`);
});

test("reduced motion also stops the tail fade", () => {
  const lines = [...cocoCss.matchAll(/@media\(prefers-reduced-motion:reduce\) \{[^\n]*\}/g)].map(match => match[0]);
  const runs = lines.find(line => line.includes(".coco-run-trigger"));
  assert.ok(runs, "missing reduced-motion rule for the run trigger");
  assert.match(runs, /\.coco-run\.is-tail>\.coco-run-trigger::after/);
  assert.match(runs, /transition:none;/);
});
