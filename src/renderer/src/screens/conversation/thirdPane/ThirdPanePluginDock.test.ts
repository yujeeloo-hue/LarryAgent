import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { before, describe, test } from "node:test";
import type { PluginRuntimeSummary } from "../../../../../plugins/types.js";
import {
  applyPluginBadgeEvent,
  getCachedPlugins,
  onPluginUiRegistryChanged,
  setPluginUiRegistrySnapshot,
} from "../../../state/pluginUiRegistry.js";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};

let collectPluginDockEntries: typeof import("./ThirdPaneController.js").collectPluginDockEntries;
let collectPluginPaneRequests: typeof import("./ThirdPaneController.js").collectPluginPaneRequests;
let isPluginAllowedInWorkspace: typeof import("./ThirdPaneController.js").isPluginAllowedInWorkspace;

before(async () => {
  ({
    collectPluginDockEntries,
    collectPluginPaneRequests,
    isPluginAllowedInWorkspace,
  } = await import("./ThirdPaneController.js"));
});

function makePlugin(overrides: Partial<PluginRuntimeSummary> = {}): PluginRuntimeSummary {
  return {
    dir: "tapdpurifier",
    name: "tapdpurifier",
    displayName: "TAPD Purifier",
    version: "0.1.0",
    description: "Purify NF TAPD defects.",
    logoDataUri: "data:image/png;base64,iVBORw0KGgo=",
    source: "archive",
    installPath: "/plugins/tapdpurifier",
    dataDir: "/data/tapdpurifier",
    enabled: true,
    status: "running",
    activation: "on_workspace",
    defaultActivation: "on_workspace",
    llmProviderId: null,
    workspaceIds: [],
    bundleHash: "hash",
    approvedBundleHash: "hash",
    declaredPermissions: [],
    permissions: {},
    hookAllowFailClosed: false,
    secrets: [],
    tools: [],
    hooks: [],
    assets: [],
    entrypoints: [
      {
        type: "aux_pane",
        id: "pane",
        title: "TAPD Purifier",
        serverId: "srv-1",
        toolName: "get_panel_state",
        resourceUri: "ui://tapdpurifier/pane.html",
      },
      {
        type: "inline",
        id: "tool:get_panel_state",
        title: "get_panel_state",
        serverId: "srv-1",
        toolName: "get_panel_state",
        resourceUri: "ui://tapdpurifier/pane.html",
      },
    ],
    cspOrigins: [],
    events: [],
    ...overrides,
  };
}

describe("ThirdPane plugin workspace scoping", () => {
  test("shows aux_pane entry only for enabled runnable plugins matching session workspace", () => {
    const scoped = makePlugin({ workspaceIds: ["ws-nf"] });
    const disabled = makePlugin({ dir: "disabled", enabled: false, workspaceIds: ["ws-nf"] });
    const pendingApproval = makePlugin({ dir: "pending", status: "pending_approval", workspaceIds: ["ws-nf"] });
    const needsSetup = makePlugin({ dir: "setup", status: "needs_setup", workspaceIds: ["ws-nf"] });
    const globalPlugin = makePlugin({ dir: "global", workspaceIds: [] });
    const badLogo = makePlugin({ dir: "badlogo", logoDataUri: "https://evil.example/a.png" });

    assert.equal(isPluginAllowedInWorkspace(scoped, "ws-nf"), true);
    assert.equal(isPluginAllowedInWorkspace(scoped, "ws-other"), false);
    assert.equal(isPluginAllowedInWorkspace(scoped, null), false);
    assert.equal(isPluginAllowedInWorkspace(disabled, "ws-nf"), false);
    assert.equal(isPluginAllowedInWorkspace(pendingApproval, "ws-nf"), false);
    assert.equal(isPluginAllowedInWorkspace(needsSetup, "ws-nf"), false);
    assert.equal(isPluginAllowedInWorkspace(globalPlugin, null), true);

    const all = [scoped, disabled, pendingApproval, needsSetup, globalPlugin, badLogo];
    assert.deepEqual(
      collectPluginDockEntries(all, "ws-nf").map((e) => e.key),
      ["tapdpurifier:pane", "global:pane", "badlogo:pane"],
    );
    assert.deepEqual(
      collectPluginDockEntries(all, "ws-other").map((e) => e.key),
      ["global:pane", "badlogo:pane"],
    );
    assert.deepEqual(
      collectPluginDockEntries(all, null).map((e) => e.key),
      ["global:pane", "badlogo:pane"],
    );
    assert.equal(collectPluginDockEntries([badLogo], null)[0]?.logoDataUri, undefined);
    assert.equal(collectPluginDockEntries([scoped], "ws-nf")[0]?.logoDataUri, "data:image/png;base64,iVBORw0KGgo=");
    assert.deepEqual(
      collectPluginPaneRequests(all, "ws-nf").map((r) => `${r.dir}:${r.entrypoint.id}`),
      ["tapdpurifier:pane", "global:pane", "badlogo:pane"],
    );
    assert.deepEqual(
      collectPluginPaneRequests(all, "ws-other").map((r) => `${r.dir}:${r.entrypoint.id}`),
      ["global:pane", "badlogo:pane"],
    );
  });

  test("forwards sanitized dockIcon artwork to dock entries and strips unsafe URLs", () => {
    const withDockIcon = makePlugin({
      dir: "glass-plugin",
      dockIcon: {
        glass: {
          dark: "data:image/svg+xml,%3Csvg%20data-t%3D%22dark%22%2F%3E",
          light: "data:image/svg+xml,%3Csvg%20data-t%3D%22light%22%2F%3E",
        },
        color: {
          dark: "data:image/svg+xml,%3Csvg%20data-c%3D%22dark%22%2F%3E",
          light: "data:image/svg+xml,%3Csvg%20data-c%3D%22light%22%2F%3E",
        },
      },
    });
    const partialUnsafe = makePlugin({
      dir: "partial-unsafe",
      dockIcon: {
        glass: {
          dark: "https://evil.example/dark.svg",
          light: "data:image/svg+xml,%3Csvg%2F%3E",
        },
        color: {
          dark: "javascript:alert(1)",
          light: "https://evil.example/color.png",
        },
      },
    });

    const entries = collectPluginDockEntries([withDockIcon, partialUnsafe], null);
    assert.deepEqual(entries[0]?.dockIcon, withDockIcon.dockIcon);
    assert.deepEqual(entries[1]?.dockIcon, {
      glass: {
        dark: "data:image/svg+xml,%3Csvg%2F%3E",
        light: "data:image/svg+xml,%3Csvg%2F%3E",
      },
    });
  });

  test("dock CSS keeps plugin icons colorless/glass at rest and blooms color only on hover/focus", () => {
    const css = readFileSync(new URL("./third-pane.css", import.meta.url), "utf8");
    assert.match(css, /\.tp-dock-plugin-icon\s*\{[^}]*filter:\s*grayscale\(1\)/s);
    assert.doesNotMatch(css, /\.tp-dock-plugin-icon\s*\{[^}]*saturate\(/s);
    assert.match(
      css,
      /@media\s*\(hover:\s*hover\)\s*\{[\s\S]*\.tp-dock-btn:hover\s+\.tp-glass-artwork\s*\{[^}]*opacity:\s*0;[\s\S]*\.tp-dock-btn:hover\s+\.tp-color-artwork\s*\{[^}]*opacity:\s*1;[\s\S]*\.tp-dock-btn:hover\s+\.tp-dock-plugin-icon\s*\{[^}]*opacity:\s*1;[^}]*filter:\s*none;/,
    );
    assert.match(
      css,
      /\.tp-dock-btn:focus-visible\s+\.tp-dock-plugin-icon\s*\{[^}]*opacity:\s*1;[^}]*filter:\s*none;/s,
    );
  });

  test("resolves plugin-level and per-entrypoint badgeCount, omits zero, and updates registry live", () => {
    const multiPane = makePlugin({
      dir: "multi",
      dockBadgeCount: 5,
      dockEntrypointBadges: {
        paneA: 0,
        paneB: 120,
      },
      entrypoints: [
        {
          type: "aux_pane",
          id: "paneA",
          title: "Pane A",
          serverId: "srv-1",
          resourceUri: "ui://multi/a.html",
        },
        {
          type: "aux_pane",
          id: "paneB",
          title: "Pane B",
          serverId: "srv-1",
          resourceUri: "ui://multi/b.html",
        },
        {
          type: "aux_pane",
          id: "paneC",
          title: "Pane C",
          serverId: "srv-1",
          resourceUri: "ui://multi/c.html",
        },
      ],
    });

    const entries = collectPluginDockEntries([multiPane], null);
    assert.equal(entries.find((e) => e.entrypointId === "paneA")?.badgeCount, undefined);
    assert.equal(entries.find((e) => e.entrypointId === "paneB")?.badgeCount, 120);
    assert.equal(entries.find((e) => e.entrypointId === "paneC")?.badgeCount, 5);

    // Live plugin/badge_changed update modifies pluginUiRegistry in place and notifies listeners.
    let notified = 0;
    const unsub = onPluginUiRegistryChanged(() => {
      notified += 1;
    });
    try {
      setPluginUiRegistrySnapshot([multiPane]);
      notified = 0;
      assert.equal(
        applyPluginBadgeEvent({
          dir: "multi",
          dockBadgeCount: 0,
          dockEntrypointBadges: { paneA: 3 },
        }),
        true,
      );
      assert.equal(notified, 1);
      const updated = collectPluginDockEntries(getCachedPlugins(), null);
      assert.equal(updated.find((e) => e.entrypointId === "paneA")?.badgeCount, 3);
      assert.equal(updated.find((e) => e.entrypointId === "paneB")?.badgeCount, undefined);
      assert.equal(updated.find((e) => e.entrypointId === "paneC")?.badgeCount, undefined);
    } finally {
      unsub();
      setPluginUiRegistrySnapshot([]);
    }
  });
});
