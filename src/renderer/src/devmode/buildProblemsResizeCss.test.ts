import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const css = readFileSync(new URL("./devmode.css", import.meta.url), "utf8");

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`(^|\\n)${escaped}\\s*\\{([\\s\\S]*?)\\}`));
  assert.ok(match, `missing rule: ${selector}`);
  return match[2];
}

test("the splitter is a gutter handle, not a pane border", () => {
  assert.doesNotMatch(
    rule(".devmode-build-problems"),
    /border-(right|bottom):/,
    "problems pane must not draw its own edge",
  );
  const handle = rule(".devmode-build-problems-resize");
  assert.match(handle, /flex:\s*0 0 var\(--devmode-pane-gap, 8px\)/);
  assert.match(handle, /width:\s*var\(--devmode-pane-gap, 8px\)/);
  assert.match(handle, /align-self:\s*stretch/);
  assert.match(handle, /touch-action:\s*none/);
  assert.match(handle, /background:\s*transparent/);
  assert.match(handle, /box-shadow:\s*inset 1px 0 var\(--pane-divider\)/);
});

test("pane size is driven by one CSS variable", () => {
  const pane = rule(".devmode-build-problems");
  assert.match(pane, /flex:\s*0 0 var\(--devmode-build-problems-size, 252px\)/);
  assert.match(pane, /width:\s*var\(--devmode-build-problems-size, 252px\)/);
});

test("stacked panel turns the same gutter horizontal", () => {
  const stacked = css.slice(css.indexOf("@container devmode-panel (max-width: 650px)"));
  assert.match(
    stacked,
    /\.devmode-build-problems-resize\s*\{[^}]*height:\s*var\(--devmode-pane-gap, 8px\)/,
  );
  assert.match(stacked, /\.devmode-build-problems-resize\s*\{[^}]*box-shadow:\s*inset 0 1px var\(--pane-divider\)/);
  assert.doesNotMatch(css, /\.devmode-build-problems-resize[^\n{]*::before\s*\{/);
});
