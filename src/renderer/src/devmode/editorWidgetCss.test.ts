import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const css = readFileSync(new URL("./devmode.css", import.meta.url), "utf8");

test("editor menus use the app's text and hover colors in every editor view", () => {
  const bridge = css.match(
    /:is\(\.devmode-editor-host, \.devmode-diff-editor, \.collaborative-canvas\)\s+:is\(\.monaco-editor, \.context-view\)\s*\{([^}]+)\}/,
  );
  assert.ok(bridge);
  assert.match(bridge[1]!, /--vscode-menu-background:\s*var\(--bg-elevated\);/);
  assert.match(bridge[1]!, /--vscode-menu-foreground:\s*var\(--fg\);/);
  assert.match(bridge[1]!, /--vscode-list-hoverBackground:\s*var\(--hover\);/);
  assert.match(bridge[1]!, /--vscode-list-hoverForeground:\s*var\(--fg\);/);
});
