import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseHTML } from "linkedom";
import { AppShellView } from "../shell/AppShellView.js";

const shellCss = readFileSync(new URL("../styles/shell.css", import.meta.url), "utf8");
const devmodeCss = readFileSync(new URL("../devmode/devmode.css", import.meta.url), "utf8");

function rule(sheet: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = sheet.match(new RegExp(`(^|\\n)${escaped}\\s*\\{([\\s\\S]*?)\\}`));
  assert.ok(match, `missing rule: ${selector}`);
  return match[2];
}

test("the shared drawer keeps the shell drawer animation", () => {
  const base = rule(shellCss, ".app-shell-drawer");
  assert.match(base, /transition:[\s\S]*?flex-basis 180ms ease/);
  assert.doesNotMatch(base, /transition:\s*none/);
});

test("Detail card chrome interpolates from the closed zero-footprint state", () => {
  const base = rule(shellCss, ".app-shell-drawer");
  assert.match(base, /margin-top:\s*0/);
  assert.match(base, /border:\s*0 solid var\(--devmode-pane-border\)/);
  assert.match(base, /background:\s*transparent/);
  assert.match(base, /transition:[\s\S]*?margin-top 180ms ease/);
  assert.match(base, /transition:[\s\S]*?border-width 180ms ease/);

  const open = rule(shellCss, ".app-shell-drawer.is-open");
  assert.match(open, /border-width:\s*1px/);
  assert.doesNotMatch(open, /border:\s*1px/);
  assert.match(open, /margin-top:\s*var\(--devmode-pane-gap\)/);
});

test("macOS lets the window material through both modes", () => {
  const shell = rule(shellCss, "html.platform-darwin .app-shell");
  assert.match(shell, /background:\s*var\(--bg-sidebar\)/);
  assert.match(shell, /--app-pane-background:\s*color-mix\(in srgb, var\(--bg-main\) [\d.]+%, transparent\)/);
  for (const selector of [".app-shell:not(.is-dev-mode) .app-shell-main", ".app-shell-drawer.is-open"]) {
    assert.match(rule(shellCss, selector), /background:\s*var\(--app-pane-background\)/);
  }
});

test("Dev Mode leaves the shell layers unpainted so the material shows", () => {
  assert.match(
    rule(shellCss, ".app-shell.is-dev-mode .app-shell-body"),
    /background:\s*transparent/,
  );
  assert.match(
    rule(shellCss, ".app-shell.is-dev-mode .app-shell-titlebar"),
    /background:\s*transparent/,
  );
});

test("Dev Mode cards share the pane background token", () => {
  const pane = rule(devmodeCss, ".devmode-editor-pane,\n.devmode-chat-pane");
  assert.match(pane, /background:\s*var\(--app-pane-background\)/);
  assert.doesNotMatch(pane, /background:\s*var\(--bg-main\)/);
});

test("drawer resizing follows the pointer in both modes", () => {
  const guard = rule(shellCss, ".app-shell.is-drawer-resizing .app-shell-drawer");
  assert.match(guard, /transition:\s*none/);
});

test("sidebar and Detail share the grip in both modes", () => {
  const { document } = parseHTML("<html></html>");
  Object.assign(globalThis, { document });
  const shell = new AppShellView();
  assert.ok(shell.resizeHandle.classList.contains("pane-resize-grip"));
  assert.equal(shell.resizeHandle.classList.contains("pane-resize-grip--start"), false);
  assert.ok(shell.drawerResizeHandle.classList.contains("pane-resize-grip"));
  assert.equal(shell.drawerResizeHandle.getAttribute("aria-orientation"), "horizontal");
  shell.setDevModeActive(true);
  assert.ok(shell.resizeHandle.classList.contains("pane-resize-grip--start"));
  assert.ok(shell.drawerResizeHandle.classList.contains("pane-resize-grip"));
  shell.setDevModeActive(false);
  assert.equal(shell.resizeHandle.classList.contains("pane-resize-grip--start"), false);
  assert.ok(shell.drawerResizeHandle.classList.contains("pane-resize-grip"));

  assert.match(shellCss, /@import "\.\/pane-resize-grip\.css"/);
  assert.match(rule(shellCss, ".app-shell:not(.is-dev-mode) .app-shell-resize"), /margin-block:\s*var\(--titlebar-height\) var\(--devmode-pane-gap\)/);
  assert.match(rule(shellCss, ".app-shell-drawer-resize"), /--pane-grip-edge:\s*calc\(100% - 1px\)/);
});

test("Agent Mode titlebar cancels the main-column right padding on every platform", () => {
  assert.match(
    rule(shellCss, ".app-shell:not(.is-dev-mode) .app-shell-main-column"),
    /padding:\s*0 var\(--devmode-pane-gap\) var\(--devmode-pane-gap\) 0/,
  );
  assert.match(
    rule(shellCss, ".app-shell:not(.is-dev-mode) .app-shell-titlebar"),
    /margin-right:\s*calc\(-1 \* var\(--devmode-pane-gap\)\)/,
  );
  assert.doesNotMatch(
    shellCss,
    /html\.platform-win32 \.app-shell:not\(\.is-dev-mode\) \.app-shell-titlebar/,
  );
});
