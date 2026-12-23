import assert from "node:assert/strict";
import Module from "node:module";
import { before, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import type { BrowserHistoryEntry } from "../../../../shared/browser.js";
import type { ComputerLoginIdentity, ComputerLoginList } from "../../../../shared/computerLogins.js";
import type { ComputerUseAccelerationStatus } from "../../../../shared/computerUseAcceleration.js";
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
let loginsList: ComputerLoginList = { available: true, entries: [] };
let historyEntries: BrowserHistoryEntry[] = [];
let shortcutsStatus: ComputerUseAccelerationStatus;
const loginChangedListeners = new Set<() => void>();
const historyChangedListeners = new Set<(entries: BrowserHistoryEntry[]) => void>();
const removedLogins: ComputerLoginIdentity[] = [];
const removedHistoryUrls: string[] = [];
const deletedShortcutIds: string[] = [];
let clearLoginsCalls = 0;
let clearHistoryCalls = 0;
let clearShortcutsCalls = 0;

function resetState(): void {
  savedPatches.length = 0;
  removedLogins.length = 0;
  removedHistoryUrls.length = 0;
  deletedShortcutIds.length = 0;
  clearLoginsCalls = 0;
  clearHistoryCalls = 0;
  clearShortcutsCalls = 0;
  loginsList = {
    available: true,
    entries: [
      { origin: "https://github.com", account: "alice@example.com" },
      { origin: "http://localhost:3000", account: "dev@local" },
    ],
  };
  historyEntries = [
    {
      url: "https://docs.example.com/guide",
      title: "Docs Guide",
      lastVisitedAt: 2000,
      visitCount: 3,
    },
    {
      url: "https://github.com/larry/app",
      title: "Larry Repo",
      lastVisitedAt: 1000,
      visitCount: 1,
    },
  ];
  shortcutsStatus = {
    shortcuts: {
      enabled: true,
      activeCount: 1,
      staleCount: 1,
      traceCount: 4,
      totalRuns: 8,
      totalSuccesses: 7,
      items: [
        {
          id: "sc-1",
          title: "Open Calendar",
          platform: "macos",
          triggers: ["open calendar"],
          risk: "safe",
          status: "active",
          runs: 5,
          successes: 5,
          consecutiveFailures: 0,
          updatedAt: Date.now(),
        },
        {
          id: "sc-2",
          title: "Deploy Staging",
          platform: "macos",
          triggers: ["deploy staging"],
          risk: "consequential",
          status: "stale",
          runs: 3,
          successes: 2,
          consecutiveFailures: 2,
          updatedAt: Date.now(),
        },
      ],
    },
  };
}

resetState();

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
    listComputerLogins: async () => structuredClone(loginsList),
    removeComputerLogin: async (origin: string, account: string) => {
      removedLogins.push({ origin, account });
      const before = loginsList.entries.length;
      loginsList.entries = loginsList.entries.filter(
        (entry) => !(entry.origin === origin && entry.account === account),
      );
      return {
        removed: loginsList.entries.length < before,
        list: structuredClone(loginsList),
      };
    },
    clearComputerLogins: async () => {
      clearLoginsCalls += 1;
      const clearedCount = loginsList.entries.length;
      loginsList.entries = [];
      return { clearedCount, list: structuredClone(loginsList) };
    },
    onComputerLoginsChanged: (fn: () => void) => {
      loginChangedListeners.add(fn);
      return () => loginChangedListeners.delete(fn);
    },
    browser: {
      getHistory: async () => structuredClone(historyEntries),
      removeHistoryEntry: async (url: string) => {
        removedHistoryUrls.push(url);
        const before = historyEntries.length;
        historyEntries = historyEntries.filter((entry) => entry.url !== url);
        return { removed: historyEntries.length < before, entries: structuredClone(historyEntries) };
      },
      clearHistory: async () => {
        clearHistoryCalls += 1;
        const clearedCount = historyEntries.length;
        historyEntries = [];
        return { clearedCount, entries: [] };
      },
      onHistoryChanged: (fn: (entries: BrowserHistoryEntry[]) => void) => {
        historyChangedListeners.add(fn);
        return () => historyChangedListeners.delete(fn);
      },
    },
    getComputerUseAccelerationStatus: async () => structuredClone(shortcutsStatus),
    deleteComputerUseShortcut: async (id: string) => {
      deletedShortcutIds.push(id);
      const before = shortcutsStatus.shortcuts.items.length;
      shortcutsStatus.shortcuts.items = shortcutsStatus.shortcuts.items.filter((item) => item.id !== id);
      shortcutsStatus.shortcuts.activeCount = shortcutsStatus.shortcuts.items.filter((i) => i.status === "active").length;
      shortcutsStatus.shortcuts.staleCount = shortcutsStatus.shortcuts.items.filter((i) => i.status === "stale").length;
      return {
        removed: shortcutsStatus.shortcuts.items.length < before,
        status: structuredClone(shortcutsStatus),
      };
    },
    clearComputerUseShortcuts: async () => {
      clearShortcutsCalls += 1;
      const clearedShortcuts = shortcutsStatus.shortcuts.items.length;
      const clearedTraces = shortcutsStatus.shortcuts.traceCount;
      shortcutsStatus.shortcuts = {
        enabled: shortcutsStatus.shortcuts.enabled,
        activeCount: 0,
        staleCount: 0,
        traceCount: 0,
        totalRuns: 0,
        totalSuccesses: 0,
        items: [],
      };
      return { clearedShortcuts, clearedTraces, status: structuredClone(shortcutsStatus) };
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
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

describe("Computer Use consolidated Behavior and Saved data cards", () => {
  it("groups all five toggles inside computer-use-behavior and persists patches", async () => {
    resetState();
    const view = new SettingView("computer-use");
    const controller = new SettingController(view);
    (controller as unknown as { hydrated: boolean }).hydrated = true;
    try {
      const panel = view.root.querySelector<HTMLElement>('.setting-category-panel[data-category="computer-use"]')!;
      const cards = Array.from(panel.querySelectorAll<HTMLElement>("[data-card]")).map((c) => c.dataset.card);
      assert.deepEqual(cards, ["computer-use-behavior", "computer-use-data"]);

      const behaviorCard = panel.querySelector<HTMLElement>('[data-card="computer-use-behavior"]')!;
      assert.equal(behaviorCard.querySelectorAll('input[role="switch"]').length, 5);
      for (const toggle of [
        view.computerUseToolsIncludedToggle,
        view.virtualCursorEnabledToggle,
        view.pointerTakeoverEnabledToggle,
        view.computerUseShortcutsEnabledToggle,
        view.browserAutoSaveLoginsToggle,
      ]) {
        assert.equal(toggle.closest("[data-card]")?.getAttribute("data-card"), "computer-use-behavior");
      }

      view.computerUseToolsIncludedToggle.checked = false;
      view.computerUseToolsIncludedToggle.dispatchEvent(new dom.window.Event("change"));
      await controller.getPendingModeSave();

      view.computerUseShortcutsEnabledToggle.checked = false;
      view.computerUseShortcutsEnabledToggle.dispatchEvent(new dom.window.Event("change"));
      await controller.getPendingModeSave();

      view.browserAutoSaveLoginsToggle.checked = false;
      view.browserAutoSaveLoginsToggle.dispatchEvent(new dom.window.Event("change"));
      await controller.getPendingModeSave();

      assert.deepEqual(savedPatches, [
        { computerUseToolsIncluded: false },
        { computerUseShortcutsEnabled: false },
        { browserAutoSaveLogins: false },
      ]);
    } finally {
      controller.destroy();
    }
  });

  it("switches Saved data tabs with live counts, outline icons, search, remove, clear all, and stale dot", async () => {
    resetState();
    const view = new SettingView("computer-use");
    const controller = new SettingController(view);
    try {
      await view.computerUseData.refresh();
      await flushAsync();

      const dataCard = view.root.querySelector<HTMLElement>('[data-card="computer-use-data"]')!;
      const tab = (id: string) => dataCard.querySelector<HTMLButtonElement>(`[data-cu-data-tab="${id}"]`)!;

      assert.equal(tab("logins").querySelector(".cu-seg-count")?.textContent, "2");
      assert.equal(tab("history").querySelector(".cu-seg-count")?.textContent, "2");
      assert.equal(tab("shortcuts").querySelector(".cu-seg-count")?.textContent, "2");

      for (const id of ["logins", "history", "shortcuts"]) {
        const svg = tab(id).querySelector("svg");
        assert.ok(svg, `expected outline SVG icon on ${id} tab`);
        assert.equal(svg.getAttribute("fill"), "none");
      }

      // Logins tab: filter, remove, live update, clear all
      assert.equal(dataCard.querySelectorAll(".cu-saved-login-item").length, 2);
      view.computerUseData.searchInput.value = "local";
      view.computerUseData.searchInput.dispatchEvent(new dom.window.Event("input"));
      assert.equal(dataCard.querySelectorAll(".cu-saved-login-item").length, 1);
      view.computerUseData.searchInput.value = "";
      view.computerUseData.searchInput.dispatchEvent(new dom.window.Event("input"));

      dataCard
        .querySelector<HTMLButtonElement>('[data-action="delete-saved-login"][data-login-origin="https://github.com"]')!
        .click();
      await flushAsync();
      assert.deepEqual(removedLogins, [{ origin: "https://github.com", account: "alice@example.com" }]);
      assert.equal(tab("logins").querySelector(".cu-seg-count")?.textContent, "1");

      loginsList.entries.push({ origin: "https://gitlab.com", account: "bob@example.com" });
      for (const fn of loginChangedListeners) fn();
      await flushAsync();
      assert.equal(tab("logins").querySelector(".cu-seg-count")?.textContent, "2");

      dataCard.querySelector<HTMLButtonElement>('[data-action="clear-cu-data"]')!.click();
      await flushAsync();
      assert.equal(clearLoginsCalls, 1);
      assert.equal(dataCard.querySelectorAll(".cu-saved-login-item").length, 0);
      assert.equal(tab("logins").querySelector(".cu-seg-count")?.textContent, "0");

      // History tab: switch, remove, live update, clear all
      tab("history").click();
      assert.equal(dataCard.querySelectorAll(".cu-browser-history-item").length, 2);
      dataCard
        .querySelector<HTMLButtonElement>('[data-action="delete-browser-history"][data-history-url="https://docs.example.com/guide"]')!
        .click();
      await flushAsync();
      assert.deepEqual(removedHistoryUrls, ["https://docs.example.com/guide"]);
      assert.equal(tab("history").querySelector(".cu-seg-count")?.textContent, "1");

      const pushedHistory: BrowserHistoryEntry[] = [
        ...historyEntries,
        { url: "https://new.example.com/", title: "New Site", lastVisitedAt: 3000, visitCount: 2 },
      ];
      for (const fn of historyChangedListeners) fn(pushedHistory);
      await flushAsync();
      assert.equal(tab("history").querySelector(".cu-seg-count")?.textContent, "2");

      dataCard.querySelector<HTMLButtonElement>('[data-action="clear-cu-data"]')!.click();
      await flushAsync();
      assert.equal(clearHistoryCalls, 1);
      assert.equal(tab("history").querySelector(".cu-seg-count")?.textContent, "0");

      // Shortcuts tab: switch, stale dot only (no text pill), remove, clear all
      tab("shortcuts").click();
      const shortcutRows = dataCard.querySelectorAll(".cu-shortcut-item");
      assert.equal(shortcutRows.length, 2);
      const staleDot = shortcutRows[1]!.querySelector<HTMLElement>(".cu-stale-dot");
      assert.ok(staleDot, "stale shortcut must show yellow dot");
      assert.equal(staleDot.title, "Stale");
      assert.equal(staleDot.textContent, "");
      assert.doesNotMatch(shortcutRows[1]!.textContent ?? "", /\bStale\b/);
      assert.equal(shortcutRows[0]!.querySelector(".cu-stale-dot"), null);

      dataCard
        .querySelector<HTMLButtonElement>('[data-action="delete-shortcut"][data-shortcut-id="sc-1"]')!
        .click();
      await flushAsync();
      assert.deepEqual(deletedShortcutIds, ["sc-1"]);
      assert.equal(tab("shortcuts").querySelector(".cu-seg-count")?.textContent, "1");

      dataCard.querySelector<HTMLButtonElement>('[data-action="clear-cu-data"]')!.click();
      await flushAsync();
      assert.equal(clearShortcutsCalls, 1);
      assert.equal(tab("shortcuts").querySelector(".cu-seg-count")?.textContent, "0");
    } finally {
      controller.destroy();
    }
  });
});
