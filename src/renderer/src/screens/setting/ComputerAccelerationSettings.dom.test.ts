import assert from "node:assert/strict";
import Module from "node:module";
import { before, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { withSettingsDefaults } from "../../../../settings/types.js";
import type { ComputerUseAccelerationStatus } from "../../../../shared/computerUseAcceleration.js";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
const originalLoad = Module._load;
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request.includes("?raw")) return "";
  if (request.includes("?url")) return request.slice(0, request.indexOf("?url"));
  return originalLoad.call(this, request, parent, isMain);
};

const dom = parseHTML("<!doctype html><html><body></body></html>");
const savedPatches: Array<Record<string, unknown>> = [];
let statusState: ComputerUseAccelerationStatus;
let clearShortcutsCalls = 0;
const deletedIds: string[] = [];

function resetStatus(): void {
  clearShortcutsCalls = 0;
  deletedIds.length = 0;
  savedPatches.length = 0;
  statusState = {
    shortcuts: {
      enabled: true,
      activeCount: 2,
      staleCount: 0,
      traceCount: 5,
      totalRuns: 7,
      totalSuccesses: 7,
      items: [
        {
          id: "sc-1",
          title: "网易云播放歌曲",
          platform: "macos",
          triggers: ["在网易云音乐播放{song}"],
          risk: "safe",
          status: "active",
          runs: 5,
          successes: 5,
          consecutiveFailures: 0,
          updatedAt: Date.now(),
        },
        {
          id: "sc-2",
          title: "打开日历查看日程",
          platform: "macos",
          triggers: ["打开日历"],
          risk: "safe",
          status: "active",
          runs: 2,
          successes: 2,
          consecutiveFailures: 0,
          updatedAt: Date.now(),
        },
      ],
    },
  };
}

resetStatus();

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
    getComputerUseAccelerationStatus: async () => structuredClone(statusState),
    clearComputerUseShortcuts: async () => {
      clearShortcutsCalls += 1;
      const clearedShortcuts = statusState.shortcuts.items.length;
      const clearedTraces = statusState.shortcuts.traceCount;
      statusState.shortcuts = {
        enabled: statusState.shortcuts.enabled,
        activeCount: 0,
        staleCount: 0,
        traceCount: 0,
        totalRuns: 0,
        totalSuccesses: 0,
        items: [],
      };
      return { clearedShortcuts, clearedTraces, status: structuredClone(statusState) };
    },
    deleteComputerUseShortcut: async (id: string) => {
      deletedIds.push(id);
      const beforeLen = statusState.shortcuts.items.length;
      statusState.shortcuts.items = statusState.shortcuts.items.filter((i) => i.id !== id);
      statusState.shortcuts.activeCount = statusState.shortcuts.items.filter((i) => i.status === "active").length;
      return {
        removed: statusState.shortcuts.items.length < beforeLen,
        status: structuredClone(statusState),
      };
    },
  },
});

let SettingView: typeof import("./SettingView.js").SettingView;
let SettingController: typeof import("./SettingController.js").SettingController;

before(async () => {
  ({ SettingView } = await import("./SettingView.js"));
  ({ SettingController } = await import("./SettingController.js"));
});

const flushAsync = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

describe("Computer Use Auto shortcuts settings card", () => {
  it("persists auto-shortcuts toggle and supports clear/delete controls", async () => {
    resetStatus();
    const view = new SettingView("computer-use");
    const controller = new SettingController(view);
    (controller as unknown as { hydrated: boolean }).hydrated = true;

    try {
      await view.computerAcceleration.refresh();
      await flushAsync();

      const card = view.root.querySelector<HTMLElement>('[data-card="computer-use-acceleration"]')!;
      assert.ok(card);
      assert.equal(card.closest("[role=tabpanel]")?.getAttribute("data-category"), "computer-use");
      assert.equal(view.computerUseShortcutsEnabledToggle.checked, true);
      assert.equal(card.querySelector('[data-action="clear-ocr-cache"]'), null);
      assert.match(card.textContent ?? "", /2 active · 0 stale · 7 runs · 5 traces/);
      assert.equal(card.querySelectorAll(".setting-computer-shortcut-item").length, 2);

      // Toggle switch off and verify persistence patch.
      view.computerUseShortcutsEnabledToggle.checked = false;
      view.computerUseShortcutsEnabledToggle.dispatchEvent(new dom.window.Event("change"));
      await controller.getPendingModeSave();

      assert.deepEqual(savedPatches, [
        { computerUseShortcutsEnabled: false },
      ]);

      // Remove a single learned shortcut.
      const removeBtn = card.querySelector<HTMLButtonElement>('button[data-shortcut-id="sc-1"]')!;
      assert.ok(removeBtn);
      removeBtn.click();
      await flushAsync();
      assert.deepEqual(deletedIds, ["sc-1"]);
      assert.equal(card.querySelectorAll(".setting-computer-shortcut-item").length, 1);

      // Clear all shortcuts & traces.
      view.computerAcceleration.clearShortcutsButton.click();
      await flushAsync();
      assert.equal(clearShortcutsCalls, 1);
      assert.equal(view.computerAcceleration.clearShortcutsButton.disabled, true);
      assert.equal(card.querySelectorAll(".setting-computer-shortcut-item").length, 0);
      assert.match(card.textContent ?? "", /No learned shortcuts yet/);
    } finally {
      controller.destroy();
    }
  });
});
