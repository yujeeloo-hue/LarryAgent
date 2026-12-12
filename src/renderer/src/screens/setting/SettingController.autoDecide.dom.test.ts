import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";
import { parseHTML } from "linkedom";
import { withSettingsDefaults } from "../../../../settings/types.js";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
const originalLoad = Module._load;
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request.includes("?raw")) return "";
  if (request.includes("?url")) return request.slice(0, request.indexOf("?url"));
  return originalLoad.call(this, request, parent, isMain);
};

const dom = parseHTML("<!doctype html><html><body></body></html>");
/** AppDropdown extends Node's EventTarget, so it only accepts Node's Event. */
const NodeEvent = globalThis.Event;
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  Event: dom.window.Event,
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
  CSS: { escape: (value: string) => value },
  ResizeObserver: class {
    observe() {}
    disconnect() {}
  },
  requestAnimationFrame: () => 0,
});

const savedPatches: Array<Record<string, unknown>> = [];

Object.assign(dom.window, {
  jellybot: {
    onRemoteStatus: () => () => {},
    onLlmProvidersChanged: () => () => {},
    getSettingsSnapshot: async () => ({ apiKeyConfiguredByProviderId: {} }),
    saveWorkspaceSettings: async (patch: Record<string, unknown>) => {
      savedPatches.push(patch);
      return withSettingsDefaults(patch);
    },
    getUpdateState: async () => ({
      currentVersion: "1.7.3",
      platform: "win32 x64",
      maintenance: null,
      check: null,
    }),
    checkForUpdate: async () => ({
      ok: true,
      entry: null,
      checkedAt: Date.now(),
      currentVersion: "1.7.3",
      upToDate: true,
    }),
    runUpdate: async () => ({ ok: true }),
    onUpdateState: () => () => {},
  },
});

const flushAsync = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

test("the decision-model switch reaches the settings writer through the safety card", async () => {
  const { SettingView } = await import("./SettingView.js");
  const { SettingController } = await import("./SettingController.js");
  savedPatches.length = 0;

  const view = new SettingView();
  const controller = new SettingController(view) as unknown as {
    hydrated: boolean;
  };
  controller.hydrated = true;
  view.setAutoDecideAvailability(true);

  view.autoDecideToggle.checked = true;
  view.autoDecideToggle.dispatchEvent(new dom.window.Event("change"));
  await flushAsync();
  view.autoDecideStrictnessSelect.value = "cautious";
  view.autoDecideStrictnessSelect.dispatchEvent(new NodeEvent("change"));
  await flushAsync();

  assert.ok(savedPatches.length >= 1, "the safety card must produce a settings patch");
  const merged = Object.assign({}, ...savedPatches);
  assert.equal(merged.autoDecideApprovals, true);
  assert.equal(
    merged.autoDecideStrictness,
    "cautious",
    "strictness changes travel with the switch instead of being dropped",
  );
  assert.equal(
    "shellSafety" in merged,
    false,
    "Shell Safe Mode keeps its own channel; the card must not rewrite it",
  );
});
