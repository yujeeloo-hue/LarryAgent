import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/style.css", import.meta.url), "utf8");
const coco = readFileSync(new URL("../src/coco.css", import.meta.url), "utf8");

function mediaBlocks(source: string): string[] {
  const marker = "@media (max-width: 768px) {";
  const blocks: string[] = [];
  let from = 0;
  for (;;) {
    const start = source.indexOf(marker, from);
    if (start === -1) return blocks;
    let depth = 0;
    let index = start;
    for (; index < source.length; index += 1) {
      const char = source[index];
      if (char === "{") depth += 1;
      else if (char === "}") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    blocks.push(source.slice(start, index + 1));
    from = index + 1;
  }
}

function rules(source: string, selector: string): string[] {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(?:^|\\n)[ \\t]*${escaped}\\s*\\{([^{}]*)\\}`, "g");
  const found: string[] = [];
  for (;;) {
    const match = pattern.exec(source);
    if (!match) return found;
    found.push(match[1]!);
  }
}

const mobile = mediaBlocks(css).find((block) => block.includes(".mobile-home-head {"));
assert.ok(mobile, "the mobile block owns the session head");

test("the session head floats full width, flush to both edges", () => {
  const head = rules(mobile!, ".mobile-home-head")[0]!;
  assert.match(head, /position:\s*absolute; left:\s*0; right:\s*0; top:\s*0/);
  assert.doesNotMatch(head, /border-radius/, "an inset capsule would read as a separate island");
  assert.doesNotMatch(head, /\bmargin:/, "any inset margin would break the full-bleed bar");
  assert.match(head, /padding:\s*10px 12px 11px/);
  assert.match(head, /z-index:\s*16/);
});

test("one surface token keeps the topbar, the conversation head and the picker row identical", () => {
  assert.match(
    mobile!,
    /--mobile-head-surface:\s*var\(--bg\)/,
    "the shared surface follows the conversation head's original transparent-over-page look",
  );
  const surface = rules(mobile!, ".mobile-home-head")[0]!;
  assert.match(surface, /background:\s*var\(--mobile-head-surface\)/);
  assert.match(rules(mobile!, ".topbar")[0]!, /background:\s*var\(--mobile-head-surface\)/);
  assert.match(rules(mobile!, ".conv-head")[0]!, /background:\s*var\(--mobile-head-surface\)/);
  assert.match(
    rules(mobile!, ".main")[0]!,
    /background:\s*var\(--bg\)/,
    "the conversation page paints --bg, so that is the colour the head must match",
  );
  assert.match(
    rules(css, ".topbar")[0]!,
    /background:\s*var\(--bg-sidebar\)/,
    "the desktop topbar keeps the sidebar wash",
  );
});

test("the New Task head paints the same surface as the other phone heads", () => {
  const head = rules(mobile!, ".m-head")[0]!;
  assert.match(
    head,
    /background:\s*var\(--mobile-head-surface\)/,
    "the New Task bar has to match the home topbar and the conversation head",
  );
  assert.doesNotMatch(
    rules(css, ".m-head")[0]!,
    /--bg-sidebar/,
    "the desktop sidebar wash is what made the New Task bar read as a different colour",
  );
});

test("the picker row paints a flat surface instead of its own frosted glass", () => {
  const head = rules(mobile!, ".mobile-home-head")[0]!;
  assert.doesNotMatch(head, /backdrop-filter/, "a translucent blur was what read as a different colour");
  assert.doesNotMatch(head, /linear-gradient/, "no extra white wash on top of the shared surface");
  assert.doesNotMatch(head, /rgba\(255, 255, 255, 0\.58\)/);
});

test("the head casts a shadow downwards and draws the shared hairline", () => {
  const head = rules(mobile!, ".mobile-home-head")[0]!;
  assert.match(head, /inset 0 -0\.5px 0 var\(--border\)/, "the hairline matches the conversation head's border");
  assert.match(head, /0 10px 20px -14px rgba\(18, 52, 86, 0\.34\)/);
  assert.doesNotMatch(head, /rgba\(255, 255, 255, 0\.78\)/, "a white hairline vanishes on a white surface");
});

test("the list clears the floating head through a derived token", () => {
  assert.match(mobile!, /--mobile-head-height:\s*65px/);
  assert.match(
    mobile!,
    /--mobile-head-clearance:\s*calc\(var\(--mobile-head-height\) \+ 10px\)/,
    "the top padding is the head height plus a breathing gap, never a magic number",
  );
  assert.match(
    rules(mobile!, ".col-body")[0]!,
    /padding:\s*var\(--mobile-head-clearance\) 0 var\(--mobile-fab-clearance\)/,
    "the list owns both clearances, so the head can float and the pill can sit on top",
  );
});

test("the CoCo head on phones paints the same surface as the session head", () => {
  const heads = rules(coco, ".coco-view-head");
  assert.equal(heads.length, 1, "desktop keeps its original head");
  assert.ok(
    mediaBlocks(coco).some(block => block.includes(".coco-view-head {")),
    "the surface belongs to the phone layout only",
  );
  assert.match(
    heads[0]!,
    /background:\s*var\(--mobile-head-surface\)/,
    "the CoCo bar used to be transparent over --bg-main while the session bar paints --bg",
  );
  assert.match(
    rules(coco, ".coco-view")[0]!,
    /background:\s*var\(--bg-main\)/,
    "the page underneath is the whiter panel, so the head has to carry the shared surface itself",
  );
});

test("the head still hides outside the home view", () => {
  assert.match(mobile!, /\.layout:not\(\[data-view="home"\]\) \.mobile-home-head \{ display: none; \}/);
});

test("scrolling the list never drags the page, which would shift the floating head", () => {
  assert.match(css, /\nhtml \{[^}]*overscroll-behavior: none;/, "the page must not rubber-band on iOS");
  assert.match(css, /\nbody \{[^}]*overscroll-behavior: none;/);
  assert.match(
    rules(css, ".col-body")[0]!,
    /overscroll-behavior: contain/,
    "scroll chaining to the document is what moves the absolutely positioned head and snaps it back",
  );
});

test("the head keeps its own layer so the compositor never drags it along", () => {
  assert.match(
    rules(mobile!, ".mobile-home-head")[0]!,
    /will-change: transform; transform: translateZ\(0\);/,
    "without its own layer the bar paints at a stale scroll offset and snaps back",
  );
});
