import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";
import { parseHTML } from "linkedom";
import { withSettingsDefaults } from "../../../../settings/types.js";
import {
  getSidebarNavConfig,
  setSidebarNavConfig,
  subscribeSidebarNavConfig,
} from "../../state/sidebarNavState.js";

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
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
  CSS: { escape: (value: string) => value },
  ResizeObserver: class {
    observe() {}
    disconnect() {}
  },
  requestAnimationFrame: () => 0,
});
const textareaProto = Object.getPrototypeOf(dom.document.createElement("textarea"));
Object.assign(textareaProto, { setCustomValidity: () => {}, reportValidity: () => true });

const flushAsync = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

test("SettingController persists autoApproveSkillUpdates and syncs/rolls back sidebarNav live", async () => {
  setSidebarNavConfig(undefined);
  const savedPatches: Array<Record<string, unknown>> = [];
  let failNextSave = false;

  Object.assign(dom.window, {
    jellybot: {
      onRemoteStatus: () => () => {},
      onLlmProvidersChanged: () => () => {},
      getSettingsSnapshot: async () => ({
        settings: withSettingsDefaults({}),
        promptDefaults: { userPrompt: "" },
        apiKeyConfiguredByProviderId: {},
        appVersion: "1.7.8",
      }),
      saveWorkspaceSettings: async (patch: Record<string, unknown>) => {
        if (failNextSave) {
          failNextSave = false;
          throw new Error("disk write failed");
        }
        savedPatches.push(patch);
        return withSettingsDefaults(patch);
      },
      getUpdateState: async () => ({
        currentVersion: "1.7.8",
        platform: "win32 x64",
        maintenance: null,
        check: null,
      }),
      onUpdateState: () => () => {},
    },
  });

  const { SettingView } = await import("./SettingView.js");
  const { SettingController } = await import("./SettingController.js");

  const view = new SettingView("appearance");
  const controller = new SettingController(view);
  controller.mount();
  await flushAsync();

  // 1. Toggle autoApproveSkillUpdates -> persists in permissions patch
  view.autoApproveSkillUpdatesToggle.checked = true;
  view.autoApproveSkillUpdatesToggle.dispatchEvent(new dom.window.Event("change"));
  await flushAsync();

  assert.ok(savedPatches.some((p) => p.autoApproveSkillUpdates === true));

  // 2. Toggle off "graphs" in sidebarNav -> live sidebar store updates and persists
  const liveUpdates: Array<{ order: string[]; hidden: string[] }> = [];
  const unsub = subscribeSidebarNavConfig((cfg) => liveUpdates.push(cfg));
  const graphsToggle = view.sidebarNavCard.listEl.querySelector<HTMLInputElement>(
    '.setting-nav-row[data-nav-id="graphs"] input.setting-toggle',
  )!;
  graphsToggle.checked = false;
  graphsToggle.dispatchEvent(new dom.window.Event("change"));
  await flushAsync();

  assert.deepEqual(getSidebarNavConfig().hidden, ["graphs"]);
  assert.ok(
    savedPatches.some(
      (p) =>
        p.sidebarNav &&
        Array.isArray((p.sidebarNav as { hidden?: string[] }).hidden) &&
        (p.sidebarNav as { hidden: string[] }).hidden.includes("graphs"),
    ),
  );
  assert.ok(liveUpdates.some((cfg) => cfg.hidden.includes("graphs")));

  // 3. When save fails, sidebarNav rolls back both the card and live store
  failNextSave = true;
  const toolsToggle = view.sidebarNavCard.listEl.querySelector<HTMLInputElement>(
    '.setting-nav-row[data-nav-id="tools"] input.setting-toggle',
  )!;
  toolsToggle.checked = false;
  toolsToggle.dispatchEvent(new dom.window.Event("change"));
  await flushAsync();

  assert.deepEqual(getSidebarNavConfig().hidden, ["graphs"]);
  assert.deepEqual(view.sidebarNavCard.getValue().hidden, ["graphs"]);

  unsub();
  controller.destroy();
  setSidebarNavConfig(undefined);
});
