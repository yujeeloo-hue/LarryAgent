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

test("strip buttons keep their hover and use the elevated navigation selection", () => {
  const hover = rule(".devmode-panel-tab:hover");
  assert.match(hover, /background:\s*var\(--button-ghost-hover-bg\)/);
  assert.doesNotMatch(hover, /box-shadow/);

  const on = rule(".devmode-panel-tab.is-on");
  assert.match(on, /background:\s*var\(--nav-active-bg\)/);
  assert.match(on, /color:\s*var\(--nav-active-fg\)/);
  assert.match(on, /font-weight:\s*var\(--nav-active-weight\)/);
  assert.match(on, /box-shadow:\s*var\(--nav-active-shadow\)/);
  assert.match(rule(".devmode-panel-tab.is-on:hover"), /background:\s*var\(--nav-active-hover-bg\)/);
});

test("ghost controls use the normal or danger hover fill", () => {
  const ghost = rule(".devmode-panel-ghost:hover:not(:disabled)");
  assert.match(ghost, /background:\s*var\(--button-ghost-hover-bg\)/);
  assert.doesNotMatch(ghost, /box-shadow/);
  const stop = rule(".devmode-panel-ghost.is-danger:hover:not(:disabled)");
  assert.match(stop, /background:\s*var\(--button-ghost-danger-hover-bg\)/);
});
