import assert from "node:assert/strict";
import Module from "node:module";
import { before, describe, it } from "node:test";
import { parseHTML } from "linkedom";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
const originalLoad = Module._load;
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request.includes("?raw")) return "";
  if (request.includes("?url")) return request.slice(0, request.indexOf("?url"));
  return originalLoad.call(this, request, parent, isMain);
};
const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  Event: dom.window.Event,
  requestAnimationFrame: () => 0,
});
Object.assign(dom.window, {
  jellybot: {
    onRemoteStatus: () => () => {},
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

let SettingView: typeof import("./SettingView.js").SettingView;
before(async () => {
  ({ SettingView } = await import("./SettingView.js"));
});

const flushAsync = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

describe("SettingView auto-decide controls", () => {
  it("keeps both controls in the Shell Safe Mode card and defaults to off plus standard", async () => {
    const view = new SettingView();
    await flushAsync();
    const toggle = view.root.querySelector<HTMLInputElement>(
      'input[name="autoDecideApprovals"]',
    )!;
    assert.ok(toggle);
    const panel = toggle.closest("[role=tabpanel]");
    assert.equal(panel?.getAttribute("data-category"), "security");
    const values = view.getAutoDecideValues();
    assert.equal(values.autoDecideApprovals, false);
    assert.equal(values.autoDecideStrictness, "standard");
    assert.equal(view.autoDecideStrictnessSelect.value, "standard");
  });

  it("stays disabled until a decision model is configured, and gates strictness on the switch", async () => {
    const view = new SettingView();
    await flushAsync();
    view.setAutoDecideAvailability(false);
    assert.equal(view.autoDecideToggle.disabled, true);
    assert.equal(view.autoDecideStrictnessSelect.disabled, true);

    view.setAutoDecideAvailability(true);
    assert.equal(view.autoDecideToggle.disabled, false);
    assert.equal(view.autoDecideStrictnessSelect.disabled, true);

    view.autoDecideToggle.checked = true;
    view.autoDecideToggle.dispatchEvent(new dom.window.Event("change"));
    assert.equal(view.autoDecideStrictnessSelect.disabled, false);

    view.autoDecideStrictnessSelect.value = "cautious";
    const values = view.getAutoDecideValues();
    assert.equal(values.autoDecideApprovals, true);
    assert.equal(values.autoDecideStrictness, "cautious");
  });

  it("disables both controls while the Shell Safe Mode card is saving", async () => {
    const view = new SettingView();
    await flushAsync();
    view.setAutoDecideAvailability(true);
    view.autoDecideToggle.checked = true;
    view.autoDecideToggle.dispatchEvent(new dom.window.Event("change"));
    view.setBusy("safety");
    assert.equal(view.autoDecideToggle.disabled, true);
    assert.equal(view.autoDecideStrictnessSelect.disabled, true);
    view.setBusy(null);
    assert.equal(view.autoDecideToggle.disabled, false);
    assert.equal(view.autoDecideStrictnessSelect.disabled, false);
  });
});
