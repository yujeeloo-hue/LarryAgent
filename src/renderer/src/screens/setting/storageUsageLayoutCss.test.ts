import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const css = readFileSync(new URL("./setting.css", import.meta.url), "utf8");
const tokens = readFileSync(new URL("../../styles/tokens.css", import.meta.url), "utf8");

function rule(selector: string): string {
  const index = css.indexOf(`${selector} {`);
  assert.notEqual(index, -1, `missing rule: ${selector}`);
  const end = css.indexOf("}", index);
  return css.slice(index, end);
}

test("the storage bar is one continuous ramp with a window per segment", () => {
  const bar = rule(".setting-storage-bar");
  assert.match(bar, /container-type: inline-size/);
  assert.match(bar, /height: 8px/);
  assert.match(bar, /border-radius: 4px/);
  assert.match(bar, /overflow: hidden/);
  assert.match(bar, /background: var\(--divider\)/);

  const segment = rule(".setting-storage-segment");
  assert.match(segment, /flex-basis: 0/);
  assert.match(segment, /min-width: 1px/);
  assert.match(segment, /background-image: var\(--usage-bar-ramp\)/);
  assert.match(segment, /background-size: 100cqw 100%/);
  assert.match(segment, /background-position-x: calc\(var\(--setting-storage-shift, 0\) \* 100cqw\)/);

  const separator = rule(".setting-storage-segment + .setting-storage-segment");
  assert.match(separator, /box-shadow: inset 2px 0 0 color-mix\(in srgb, var\(--fg\) 12%, var\(--bg-elevated\)\)/);
  assert.doesNotMatch(separator, /margin/);
  assert.doesNotMatch(separator, /border-radius/);

  assert.match(tokens, /--usage-bar-start: #6b14d9;/);
  assert.match(tokens, /--usage-bar-mid: #ad38ff;/);
  assert.match(tokens, /--usage-bar-end: #ff6bf2;/);
});

test("the storage legend aligns swatch, label, files, size, and share", () => {
  const item = rule(".setting-storage-item");
  assert.match(item, /display: grid/);
  assert.match(item, /grid-template-columns: 8px minmax\(0, 1fr\) auto auto auto/);
  assert.match(item, /gap: 10px/);
  assert.match(item, /min-height: 32px/);

  assert.match(rule(".setting-storage-swatch"), /background: var\(--setting-storage-color, var\(--fg-dim\)\)/);
  assert.match(rule(".setting-storage-size"), /text-align: right/);
  assert.match(rule(".setting-storage-share"), /text-align: right/);
  assert.match(rule(".setting-storage-total-value"), /margin-left: auto/);
  assert.doesNotMatch(css, /\.setting-storage-row/);
});
