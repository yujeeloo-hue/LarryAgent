import assert from "node:assert/strict";
import Module from "node:module";
import { before, describe, it } from "node:test";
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
const savedPatches: Array<Record<string, unknown>> = [];
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  Event: dom.window.Event,
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
  requestAnimationFrame: () => 0,
});
Object.assign(dom.window, {
  jellybot: {
    onRemoteStatus: () => () => {},
    saveWorkspaceSettings: async (patch: Record<string, unknown>) => {
      savedPatches.push(patch);
      return withSettingsDefaults(patch);
    },
    getUpdateState: async () => ({
      currentVersion: "1.5.10",
      platform: "darwin arm64",
      maintenance: null,
      check: null,
    }),
    checkForUpdate: async () => ({
      ok: true,
      entry: {
        version: "1.5.11",
        url: "https://example.invalid/jellybot.zip",
        sha256: "a".repeat(64),
      },
      checkedAt: Date.now(),
      currentVersion: "1.5.10",
      upToDate: false,
    }),
    runUpdate: async () => ({ ok: true }),
    onUpdateState: () => () => {},
  },
});

let SettingView: typeof import("./SettingView.js").SettingView;
before(async () => {
  ({ SettingView } = await import("./SettingView.js"));
});

const flushAsync = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

const cursorToggle = (view: InstanceType<typeof SettingView>): HTMLInputElement =>
  view.root.querySelector<HTMLInputElement>('input[name="virtualCursorEnabled"]')!;

describe("SettingView virtual cursor toggle", () => {
  it("lives in Computer Use, without an icon or hint beside the switch, and defaults on", async () => {
    const view = new SettingView();
    await flushAsync();
    const toggle = cursorToggle(view);
    assert.ok(toggle);
    const row = toggle.closest(".setting-toggle-row")!;
    assert.equal(row.closest("[role=tabpanel]")?.getAttribute("data-category"), "computer-use");
    assert.equal(row.children.length, 2);
    assert.equal(row.querySelector("svg, .setting-field-hint"), null);
    assert.match(row.textContent!, /Virtual cursor/);
    assert.equal(toggle.checked, true);
    assert.equal(toggle.getAttribute("aria-checked"), "true");
  });

  it("updates the switch state independently of agent values", async () => {
    const view = new SettingView();
    await flushAsync();
    assert.ok(!("virtualCursorEnabled" in view.getAgentValues()));
    const toggle = cursorToggle(view);
    toggle.checked = false;
    toggle.dispatchEvent(new dom.window.Event("change"));
    assert.equal(toggle.getAttribute("aria-checked"), "false");
  });

  it("offers a separate, default-off mouse takeover switch in Computer Use", async () => {
    const view = new SettingView();
    await flushAsync();
    const toggle = view.pointerTakeoverEnabledToggle;
    const row = toggle.closest(".setting-toggle-row")!;
    assert.equal(row.closest("[role=tabpanel]")?.getAttribute("data-category"), "computer-use");
    assert.match(row.textContent!, /Pause when I use the mouse/);
    assert.equal(toggle.checked, false);
    assert.equal(toggle.getAttribute("aria-checked"), "false");
    toggle.checked = true;
    toggle.dispatchEvent(new dom.window.Event("change"));
    assert.equal(toggle.getAttribute("aria-checked"), "true");
    assert.equal(cursorToggle(view).checked, true);
  });

  it("saves the takeover switch on its own when turned on or off", async () => {
    const { SettingController } = await import("./SettingController.js");
    const view = new SettingView();
    const controller = new SettingController(view);
    (controller as unknown as { hydrated: boolean }).hydrated = true;
    savedPatches.length = 0;
    try {
      for (const checked of [true, false]) {
        view.pointerTakeoverEnabledToggle.checked = checked;
        view.pointerTakeoverEnabledToggle.dispatchEvent(new dom.window.Event("change"));
        await controller.getPendingModeSave();
      }
      assert.deepEqual(savedPatches, [{ pointerTakeoverEnabled: true }, { pointerTakeoverEnabled: false }]);
    } finally {
      controller.destroy();
    }
  });

  it("does not disable the switch when saving the Agent card", async () => {
    const view = new SettingView();
    await flushAsync();
    const toggle = cursorToggle(view);
    view.setBusy("agent");
    assert.equal(toggle.disabled, false);
    view.setBusy("computer-use-behavior");
    assert.equal(toggle.disabled, true);
    view.setBusy(null);
    assert.equal(toggle.disabled, false);
  });

  it("offers a default-on switch to include Computer Use tools and persists changes", async () => {
    const { SettingController } = await import("./SettingController.js");
    const view = new SettingView();
    const controller = new SettingController(view);
    (controller as unknown as { hydrated: boolean }).hydrated = true;
    savedPatches.length = 0;
    try {
      const toggle = view.computerUseToolsIncludedToggle;
      const row = toggle.closest(".setting-toggle-row")!;
      assert.equal(row.closest("[role=tabpanel]")?.getAttribute("data-category"), "computer-use");
      assert.equal(row.closest("[data-card]")?.getAttribute("data-card"), "computer-use-behavior");
      assert.match(row.textContent!, /Include Computer Use tools by default/);
      assert.equal(toggle.checked, true);
      assert.equal(toggle.getAttribute("aria-checked"), "true");

      view.setBusy("computer-use-behavior");
      assert.equal(toggle.disabled, true);
      assert.equal(cursorToggle(view).disabled, true);
      view.setBusy("computer-use-data");
      assert.equal(toggle.disabled, false);
      assert.equal(cursorToggle(view).disabled, false);
      view.setBusy(null);
      assert.equal(toggle.disabled, false);

      for (const checked of [false, true]) {
        toggle.checked = checked;
        toggle.dispatchEvent(new dom.window.Event("change"));
        await controller.getPendingModeSave();
      }
      assert.deepEqual(savedPatches, [
        { computerUseToolsIncluded: false },
        { computerUseToolsIncluded: true },
      ]);
    } finally {
      controller.destroy();
    }
  });
});
