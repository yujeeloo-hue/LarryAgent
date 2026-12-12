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

test("rail padding is optically centered against the pane frame", () => {
  const content = body(".app-shell.is-sidebar-rail .sidebar-content");
  assert.match(
    content,
    /padding:\s*8px calc\(8px - var\(--devmode-pane-gap\) \/ 2\) 12px\s+calc\(8px \+ var\(--devmode-pane-gap\) \/ 2\)/,
  );
});
