import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_DEV_MODE_PREFERENCES, normalizeDevModePreferences } from "./devModePreferences.js";
import { normalizeShortcutOverrides, shortcutConflict, shortcutMatches, updateShortcutOverride } from "./keyboardShortcuts.js";
import { patchWorkspaceSettings } from "./patchWorkspaceSettings.js";
import { readWorkspaceSettings } from "./readWorkspaceSettings.js";
import { withSettingsDefaults } from "./types.js";

test("Dev Mode defaults and safe font limits", () => {
  assert.deepEqual(withSettingsDefaults(null).devMode, DEFAULT_DEV_MODE_PREFERENCES);
  assert.deepEqual(normalizeDevModePreferences({ fontFamily: "__proto__", fontSize: 900, syntaxTheme: "__proto__" }), {
    ...DEFAULT_DEV_MODE_PREFERENCES, fontSize: 40,
  });
});

test("Live Coding and Skip asserts stay off unless explicitly enabled", () => {
  assert.equal(DEFAULT_DEV_MODE_PREFERENCES.liveCoding, false);
  assert.equal(normalizeDevModePreferences({}).liveCoding, false);
  assert.equal(normalizeDevModePreferences({ liveCoding: "true" }).liveCoding, false);
  assert.equal(normalizeDevModePreferences({ liveCoding: true }).liveCoding, true);
  assert.equal(DEFAULT_DEV_MODE_PREFERENCES.skipAsserts, false);
  assert.equal(normalizeDevModePreferences({}).skipAsserts, false);
  assert.equal(normalizeDevModePreferences({ skipAsserts: "true" }).skipAsserts, false);
  assert.equal(normalizeDevModePreferences({ skipAsserts: true }).skipAsserts, true);
});

test("Dev Mode preference patches merge independently and round-trip to disk", async () => {
  const root = await mkdtemp(join(tmpdir(), "dev-mode-preferences-"));
  try {
    await patchWorkspaceSettings(root, { devMode: { precompile: false } });
    await patchWorkspaceSettings(root, { devMode: { liveCoding: true } });
    await patchWorkspaceSettings(root, { devMode: { skipAsserts: true } });
    await patchWorkspaceSettings(root, { devMode: { fontFamily: "jetbrains", fontSize: 16.5 } });
    await patchWorkspaceSettings(root, { virtualCursorEnabled: false, themeId: "dark" });
    for (const syntaxTheme of ["auto", "light", "dark", "contrast", "paper-light", "frost-light", "midnight-blue", "forest-dark"] as const) {
      await patchWorkspaceSettings(root, { devMode: { syntaxTheme } });
      const result = withSettingsDefaults(await readWorkspaceSettings(root));
      assert.deepEqual(result.devMode, { precompile: false, liveCoding: true, skipAsserts: true, fontFamily: "jetbrains", fontSize: 16.5, syntaxTheme });
      assert.equal(result.virtualCursorEnabled, false);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("shortcut overrides survive a settings reload and resetting restores the default", async () => {
  const root = await mkdtemp(join(tmpdir(), "dev-mode-shortcuts-"));
  try {
    const overrides = { windows: { "quick-open": "Ctrl+Shift+T" }, mac: { "voice-mode": "Ctrl+Shift", "voice-record": "M" } };
    await patchWorkspaceSettings(root, { devMode: { shortcuts: overrides } });
    await patchWorkspaceSettings(root, { devMode: { fontSize: 16 } });
    const reloaded = withSettingsDefaults(await readWorkspaceSettings(root)).devMode;
    assert.deepEqual(reloaded.shortcuts, overrides);
    assert.equal(reloaded.fontSize, 16);
    assert.equal(shortcutMatches(reloaded.shortcuts, "windows", "quick-open", "Ctrl+T"), false);
    assert.equal(shortcutMatches(reloaded.shortcuts, "windows", "quick-open", "Ctrl+Shift+T"), true);
    assert.equal(shortcutMatches(reloaded.shortcuts, "mac", "quick-open", "Command+T"), true);

    const shortcuts = updateShortcutOverride(reloaded.shortcuts, "windows", "quick-open", "Ctrl+T");
    await patchWorkspaceSettings(root, { devMode: { shortcuts } });
    const reset = withSettingsDefaults(await readWorkspaceSettings(root)).devMode.shortcuts;
    assert.deepEqual(reset, { mac: overrides.mac });
    assert.equal(shortcutMatches(reset, "windows", "quick-open", "Ctrl+T"), true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects reserved and colliding shortcuts, including aliases restored with a default", () => {
  assert.deepEqual(normalizeShortcutOverrides({ windows: { save: "Ctrl+F4", suggest: "Ctrl+S", "voice-record": "V" } }), {});
  const overrides = normalizeShortcutOverrides({ windows: { replace: "Ctrl+R", find: "Ctrl+Alt+F" } });
  assert.equal(shortcutConflict(overrides, "windows", "replace", "Ctrl+H"), "find");
  assert.equal(shortcutMatches(overrides, "windows", "find", "Ctrl+Alt+F"), true);
});
