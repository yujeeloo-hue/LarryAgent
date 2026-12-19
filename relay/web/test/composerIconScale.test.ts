import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const style = readFileSync(new URL("../src/style.css", import.meta.url), "utf8");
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

const mobile = mediaBlocks(style).join("\n");
const cocoMobile = mediaBlocks(coco).join("\n");
assert.ok(mobile.length > 0, "style.css has mobile blocks");
assert.ok(cocoMobile.length > 0, "coco.css has a mobile block");

const rule = (source: string, selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)[ \\t]*${escaped}\\s*\\{([^{}]*)\\}`).exec(source);
  assert.ok(match, `${selector} is declared`);
  return match[1]!;
};

test("the composer popover icons grew 20 percent", () => {
  assert.match(mobile, /--composer-menu-icon:\s*19px/, "16 * 1.2 rounded");
  assert.match(mobile, /--composer-row-icon:\s*17px/, "14 * 1.2 rounded");
  assert.match(rule(mobile, ".composer-menu-item-leading"), /width: var\(--composer-menu-icon\)/);
  assert.match(
    mobile,
    /\.composer-menu-item-leading img,\s*\n\s*\.composer-menu-item-leading svg \{\s*\n\s*width: var\(--composer-menu-icon\); height: var\(--composer-menu-icon\);/,
  );
  assert.match(
    mobile,
    /\.composer-menu-item-check img,\s*\n\s*\.composer-menu-item-check svg,\s*\n\s*\.composer-row-icon img,\s*\n\s*\.composer-row-icon svg \{\s*\n\s*width: var\(--composer-row-icon\); height: var\(--composer-row-icon\);/,
  );
});

test("the composer row keeps its plus, send arrow and chevron untouched", () => {
  assert.match(rule(mobile, ".composer-round-btn svg"), /width: 18px; height: 18px/);
  assert.match(rule(mobile, ".composer-send-btn svg"), /width: 18px; height: 18px/);
  assert.doesNotMatch(mobile, /\.composer-provider-chevron svg \{/, "the provider chevron keeps the size its markup asks for");
  assert.doesNotMatch(mobile, /--composer-control-icon|--composer-control-chevron/);
});

test("the coco tab artwork grew 20 percent from 22px", () => {
  assert.match(cocoMobile, /--coco-tab-icon:\s*26px/, "22 * 1.2 rounded");
  assert.match(
    rule(cocoMobile, ".coco-tab .workspace-artwork"),
    /width: var\(--coco-tab-icon\); height: var\(--coco-tab-icon\)/,
  );
  assert.doesNotMatch(
    rule(cocoMobile, ".coco-tab .workspace-artwork"),
    /filter:/,
    "a filter layer let mobile WebViews rasterise the artwork at CSS size — the tabs looked blurry",
  );
});

test("the infinite switch is sized for a finger on mobile", () => {
  assert.match(mobile, /--composer-switch-w:\s*48px/);
  assert.match(mobile, /--composer-switch-h:\s*28px/);
  assert.match(mobile, /--composer-switch-thumb:\s*24px/);
  assert.match(
    mobile,
    /--composer-switch-travel:\s*calc\(var\(--composer-switch-w\) - var\(--composer-switch-thumb\) - 4px\)/,
    "the thumb travel is derived from the track and thumb, so the end gaps stay 2px",
  );
  assert.match(rule(mobile, ".composer-switch"), /width: var\(--composer-switch-w\); height: var\(--composer-switch-h\)/);
  assert.match(rule(mobile, ".composer-switch-thumb"), /width: var\(--composer-switch-thumb\); height: var\(--composer-switch-thumb\)/);
  assert.match(
    rule(mobile, ".composer-switch.is-on .composer-switch-thumb"),
    /transform: translateX\(var\(--composer-switch-travel\)\)/,
  );
});

test("the switch hit area reaches 44pt without growing the track", () => {
  const hit = rule(mobile, ".composer-switch::after");
  assert.match(hit, /position: absolute/);
  assert.match(
    hit,
    /inset: calc\(\(var\(--composer-switch-h\) - 44px\) \/ 2\) -6px/,
    "8px above and below a 28px track is the 44pt target",
  );
});
