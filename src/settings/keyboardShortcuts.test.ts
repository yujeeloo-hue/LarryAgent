import assert from "node:assert/strict";
import { test } from "node:test";
import { shortcutKeyLabels } from "./keyboardShortcuts.js";

test("Shortcut legends are words, never ⌘⌥⇧⌃ glyphs", () => {
  assert.deepEqual(shortcutKeyLabels("Command+S", "mac"), ["Cmd", "S"]);
  assert.deepEqual(shortcutKeyLabels("Alt+Command+F", "mac"), ["Option", "Cmd", "F"]);
  assert.deepEqual(shortcutKeyLabels("Ctrl+Alt", "mac"), ["Ctrl", "Option"]);
  assert.deepEqual(shortcutKeyLabels("Shift+F12", "mac"), ["Shift", "F12"]);
  assert.deepEqual(shortcutKeyLabels("Ctrl+Shift+P", "windows"), ["Ctrl", "Shift", "P"]);
  assert.deepEqual(shortcutKeyLabels("Alt+Win+F", "windows"), ["Alt", "Win", "F"]);
});

test("Named and punctuation keys keep readable legends", () => {
  assert.deepEqual(shortcutKeyLabels("Command+Space", "mac"), ["Cmd", "Space"]);
  assert.deepEqual(shortcutKeyLabels("Command+ArrowUp", "mac"), ["Cmd", "Up"]);
  assert.deepEqual(shortcutKeyLabels("Ctrl+PageDown", "windows"), ["Ctrl", "PgDn"]);
  assert.deepEqual(shortcutKeyLabels("Ctrl+Slash", "windows"), ["Ctrl", "/"]);
});
