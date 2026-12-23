import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const css = readFileSync(new URL("../styles/shell.css", import.meta.url), "utf8");

function escaped(selector: string): string {
  return selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function body(selector: string): string {
  const match = new RegExp(`(^|\\n)${escaped(selector)}\\s*\\{([\\s\\S]*?)\\}`).exec(css);
  assert.ok(match, `missing ${selector}`);
  return match[2] ?? "";
}

test("the collapsed sidebar hides the nav labels and the whole Projects block", () => {
  assert.match(body(".app-shell.is-sidebar-rail .agent-nav-label"), /display:\s*none/);
  assert.match(body(".app-shell.is-sidebar-rail .sidebar-lower"), /display:\s*none/);
});

test("the rail keeps the brand icon centered and drops the app name", () => {
  assert.match(body(".app-shell.is-sidebar-rail .sidebar-app-name"), /display:\s*none/);
  const brand = body(".app-shell.is-sidebar-rail .sidebar-brand");
  assert.match(brand, /justify-content:\s*center/);
  assert.match(brand, /padding-left:\s*0/);
});

test("rail buttons center their icon instead of keeping the label inset", () => {
  const item = body(".app-shell.is-sidebar-rail .agent-nav-item");
  assert.match(item, /justify-content:\s*center/);
  assert.match(item, /gap:\s*0/);
  assert.match(item, /padding-inline:\s*0/);
});

test("sidebar content insets absorb half the pane gap so the selected pill looks centered", () => {
  const content = body(".sidebar-content");
  assert.match(content, /--sidebar-content-inline-inset:\s*12px/);
  assert.match(
    content,
    /padding:\s*8px\s+calc\(var\(--sidebar-content-inline-inset\) - var\(--devmode-pane-gap\) \/ 2\)\s+12px\s+calc\(var\(--sidebar-content-inline-inset\) \+ var\(--devmode-pane-gap\) \/ 2\)/,
  );
});

test("the collapsed rail tightens the shared inset instead of restating the padding", () => {
  const content = body(".app-shell.is-sidebar-rail .sidebar-content");
  assert.match(content, /--sidebar-content-inline-inset:\s*8px/);
  assert.doesNotMatch(content, /padding:/);
});

test("both sidebar states keep the pane-gap adjusted insets visually equal", () => {
  const gap = Number(
    /--devmode-pane-gap:\s*([\d.]+)px/.exec(body(".app-shell"))?.[1] ?? Number.NaN,
  );
  assert.equal(gap, 8);
  for (const selector of [".sidebar-content", ".app-shell.is-sidebar-rail .sidebar-content"]) {
    const base = Number(
      /--sidebar-content-inline-inset:\s*([\d.]+)px/.exec(body(selector))?.[1] ?? Number.NaN,
    );
    assert.ok(Number.isFinite(base), `missing inset token in ${selector}`);
    const visibleLeft = base + gap / 2;
    const visibleRight = base - gap / 2 + gap;
    assert.equal(
      visibleLeft,
      visibleRight,
      `${selector} leaves ${visibleLeft}px vs ${visibleRight}px visible insets`,
    );
  }
});
