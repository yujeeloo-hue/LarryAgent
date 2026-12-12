import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const tokenHub = readFileSync(new URL("../src/token-hub.css", import.meta.url), "utf8");
const mobile = readFileSync(new URL("../src/mobile.css", import.meta.url), "utf8");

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
      if (source[index] === "{") depth += 1;
      else if (source[index] === "}") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    blocks.push(source.slice(start, index + 1));
    from = index + 1;
  }
}

const rule = (source: string, selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)[ \\t]*${escaped}\\s*\\{([^{}]*)\\}`).exec(source);
  assert.ok(match, `${selector} is declared`);
  return match[1]!;
};

const hubMobile = mediaBlocks(tokenHub).join("\n");
assert.ok(hubMobile.length > 0, "token-hub.css has a mobile block");

test("the manage switch is single sourced from tokens", () => {
  assert.match(tokenHub, /--th-switch-w:\s*34px/);
  assert.match(tokenHub, /--th-switch-h:\s*20px/);
  assert.match(tokenHub, /--th-switch-thumb:\s*14px/);
  assert.match(
    tokenHub,
    /--th-switch-travel:\s*calc\(var\(--th-switch-w\) - var\(--th-switch-thumb\) - 6px\)/,
    "6px keeps the 3px gap on both ends of the track",
  );
  assert.match(rule(tokenHub, ".th-switch-track"), /width: var\(--th-switch-w\);\s*\n?\s*height: var\(--th-switch-h\)/);
  assert.match(
    rule(tokenHub, ".th-switch-track::after"),
    /top: calc\(\(var\(--th-switch-h\) - var\(--th-switch-thumb\)\) \/ 2\)/,
    "the thumb is vertically centred for any track height",
  );
  assert.match(
    rule(tokenHub, ".th-switch input:checked + .th-switch-track::after"),
    /transform: translateX\(var\(--th-switch-travel\)\)/,
  );
});

test("the manage switch grows for touch on mobile but keeps the desktop size on mobile-free rules", () => {
  assert.match(hubMobile, /--th-switch-w:\s*48px/);
  assert.match(hubMobile, /--th-switch-h:\s*28px/);
  assert.match(hubMobile, /--th-switch-thumb:\s*24px/);
  assert.match(
    rule(hubMobile, ".th-detail .th-switch"),
    /width: var\(--th-switch-w\); height: 44px/,
    "the label keeps a 44pt target while the track stays 48x28",
  );
});

test("mobile.css no longer pins the switch to a bare control height", () => {
  assert.match(
    rule(mobile, ":root .th-switch"),
    /width: var\(--th-switch-w\);\s*height: var\(--mobile-control-height\)/,
  );
  assert.match(rule(mobile, ":root .th-switch input"), /inset: 0; width: 100%; height: 100%/);
});
