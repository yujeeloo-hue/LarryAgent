import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/style.css", import.meta.url), "utf8");
const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
const disc = readFileSync(new URL("../src/newTaskDisc.ts", import.meta.url), "utf8");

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

const mobile = mediaBlocks(css).find((block) => block.includes(".mobile-fab {"));
assert.ok(mobile, "the mobile block owns the new task button");

test("the new task button sits at the bottom centre, never off to a side", () => {
  const fab = rules(mobile, ".mobile-fab");
  assert.equal(fab.length, 1, "one mobile .mobile-fab rule owns the geometry");
  assert.match(fab[0]!, /left:\s*50%/);
  assert.match(fab[0]!, /translate:\s*-50% 0/);
  assert.doesNotMatch(fab[0]!, /(^|[^-])right:/, "a leftover right offset would fight the centring");
});

test("the lift clears the home indicator on every device", () => {
  const fab = rules(mobile, ".mobile-fab")[0]!;
  assert.match(fab, /bottom:\s*calc\(var\(--mobile-fab-lift\) \+ var\(--safe-area-bottom\)\)/);
  assert.match(mobile, /--mobile-fab-lift:\s*18px/);
});

test("the button is frosted glass rather than a solid accent fill", () => {
  const fab = rules(mobile, ".mobile-fab")[0]!;
  assert.match(fab, /backdrop-filter:\s*blur\(18px\) saturate\(180%\)/);
  assert.match(fab, /-webkit-backdrop-filter:\s*blur\(18px\) saturate\(180%\)/);
  assert.match(fab, /rgba\(255, 255, 255, 0\.58\)/);
  assert.match(fab, /color:\s*var\(--fg\)/, "the ink label carries the text, the tile carries the colour");
  assert.doesNotMatch(fab, /background:\s*var\(--accent\)/);
  assert.doesNotMatch(css, /html\[data-theme="light"\] \.mobile-fab/, "a theme override would repaint the glass");
});

test("the button never wears an action class, whose !important fill beats the glass", () => {
  assert.match(main, /class: "mobile-fab", type: "button"/);
  assert.doesNotMatch(
    main,
    /class: "mobile-fab action-(primary|danger)"/,
    "app styles force background/color !important on action buttons, which repaints the FAB solid blue",
  );
});

test("the pill keeps a 44pt touch target and wears the new-task disc", () => {
  assert.match(mobile, /--mobile-fab-height:\s*55px/);
  assert.match(main, /el\("span", \{ class: "fab-label" \}, "New task"\)/);
  assert.match(main, /newTaskDisc\(31\)/);
  assert.doesNotMatch(main, /colorIconSources/, "the square client tile cannot shrink its plus on a circular face");
});

test("the icon disc is concentric with the pill's left cap", () => {
  assert.match(mobile, /--mobile-fab-icon:\s*31px/);
  assert.match(
    mobile,
    /--mobile-fab-icon-inset:\s*calc\(\(var\(--mobile-fab-height\) - var\(--mobile-fab-icon\)\) \/ 2\)/,
    "the inset is derived so the disc centre lands on the cap centre",
  );
  assert.match(
    rules(mobile, ".mobile-fab")[0]!,
    /padding:\s*0 22px 0 var\(--mobile-fab-icon-inset\)/,
    "the left padding is the only thing positioning the disc",
  );
  assert.match(
    rules(mobile, ".mobile-fab")[0]!,
    /border:\s*0;/,
    "a UA button border would edge the disc off the cap centre",
  );
  const icon = rules(mobile, ".mobile-fab .fab-icon")[0]!;
  assert.match(icon, /width:\s*var\(--mobile-fab-icon\)/);
  assert.match(icon, /height:\s*var\(--mobile-fab-icon\)/);
  assert.match(icon, /border-radius:\s*50%/);
  assert.match(icon, /overflow:\s*hidden/);
  assert.match(
    icon,
    /background:\s*#ffffff/,
    "the cut-out plus needs a stable white backing instead of the scrolling list",
  );
  assert.match(
    rules(mobile, ".mobile-fab .fab-icon svg")[0]!,
    /width:\s*100%; height:\s*100%/,
    "the disc artwork fills its circular slot exactly, with no bleed to misalign",
  );
});

test("the disc keeps the client palette and plus geometry on a circular plane", () => {
  assert.match(disc, /const PLANE = 24;/);
  assert.match(disc, /const CLIENT_PLUS = 10\.8;/);
  assert.match(disc, /const CLIENT_ARM = 2\.7;/);
  assert.match(disc, /export const NEW_TASK_PLUS_RATIO = CLIENT_PLUS \/ PLANE;/);
  assert.match(disc, /<stop stop-color="#00c9ef"\/><stop offset="\.52" stop-color="#008aff"\/><stop offset="1" stop-color="#4325ff"\/>/);
  assert.match(disc, /<stop stop-color="#1d75f5"\/><stop offset="1" stop-color="#3423c9"\/>/);
  assert.match(disc, /<circle cx="12" cy="12" r="12" fill="url\(#newTaskDiscFace\)" mask="url\(#newTaskDiscCut\)"\/>/);
  assert.match(disc, /<path d="M0 15\.8L24 6\.3V24H0Z" fill="url\(#newTaskDiscDepth\)" opacity="\.65"\/>/);
  assert.match(disc, /const thick = arm \* \(CLIENT_ARM \/ CLIENT_PLUS\);/);
});

test("list clearance is derived from the button footprint, not a magic number", () => {
  assert.match(
    mobile,
    /--mobile-fab-clearance:\s*calc\(\s*var\(--mobile-fab-lift\) \+ var\(--safe-area-bottom\) \+ var\(--mobile-fab-height\) \+ var\(--mobile-fab-rest-gap\)\s*\)/,
  );
  assert.match(mobile, /--mobile-fab-rest-gap:\s*26px/);
  const body = rules(mobile, ".col-body");
  assert.equal(body.length, 1, "one mobile .col-body rule owns the padding");
  assert.match(body[0]!, /padding:\s*var\(--mobile-head-clearance\) 0 var\(--mobile-fab-clearance\)/);
});
