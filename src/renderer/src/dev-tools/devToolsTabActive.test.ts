import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const baseCss = readFileSync(new URL("./dev-tools.css", import.meta.url), "utf8");

function rule(css: string, selector: string): string {
  const i = css.indexOf(selector);
  assert.ok(i >= 0, `missing rule: ${selector}`);
  const end = css.indexOf("}", i);
  assert.ok(end >= 0, `unterminated rule: ${selector}`);
  return css.slice(i, end + 1);
}

test("Detail tabs use the elevated navigation surface in both themes", () => {
  const r = rule(baseCss, '.dev-tools-tab[aria-selected="true"]');
  assert.match(r, /background:\s*var\(--nav-active-bg\)/);
  assert.match(r, /color:\s*var\(--nav-active-fg\)/);
  assert.match(r, /font-weight:\s*var\(--nav-active-weight\)/);
  assert.match(r, /box-shadow:\s*var\(--nav-active-shadow\)/);
});

test("Detail hover preserves the selected surface", () => {
  const selected = rule(baseCss, '.dev-tools-tab[aria-selected="true"]:hover');
  const idle = rule(baseCss, ".dev-tools-tab:hover");
  assert.match(selected, /background:\s*var\(--nav-active-hover-bg\)/);
  assert.match(selected, /color:\s*var\(--nav-active-fg\)/);
  assert.match(idle, /background:\s*var\(--button-ghost-hover-bg\)/);
});
