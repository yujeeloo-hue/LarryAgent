import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { addNotificationListener } from "../events/notificationCenter.js";
import { writePluginsRegistry } from "./store.js";
import { PluginRuntime, matchesPluginEventFilter } from "./runtime.js";

describe("matchesPluginEventFilter", () => {
  it("allows non-browser.page.opened events regardless of activationUrls", () => {
    assert.equal(
      matchesPluginEventFilter(
        { activationUrls: ["https://*.feishu.cn/*"] },
        { topic: "workspace.activated", workspaceId: "ws-1" },
      ),
      true,
    );
  });

  it("matches all http/https pages when activationUrls is omitted for browser.page.opened", () => {
    assert.equal(
      matchesPluginEventFilter(
        {},
        {
          topic: "browser.page.opened",
          payload: { url: "https://github.com/org/repo" },
        },
      ),
      true,
    );
    assert.equal(
      matchesPluginEventFilter(
        {},
        {
          topic: "browser.page.opened",
          payload: { url: "about:blank" },
        },
      ),
      false,
    );
    assert.equal(
      matchesPluginEventFilter(
        {},
        {
          topic: "browser.page.opened",
          payload: {},
        },
      ),
      false,
    );
  });

  it("filters browser.page.opened against declared activationUrls", () => {
    const ext = {
      activationUrls: ["https://*.feishu.cn/*", "https://github.com/*"],
    };
    assert.equal(
      matchesPluginEventFilter(ext, {
        topic: "browser.page.opened",
        payload: { url: "https://docs.feishu.cn/wiki/123" },
      }),
      true,
    );
    assert.equal(
      matchesPluginEventFilter(ext, {
        topic: "browser.page.opened",
        payload: { url: "https://github.com/openai/openai-node" },
      }),
      true,
    );
    assert.equal(
      matchesPluginEventFilter(ext, {
        topic: "browser.page.opened",
        payload: { url: "https://example.com/page" },
      }),
      false,
    );
  });
});

describe("PluginRuntime environment tracking", () => {
  it("merges environment updates, notifies listeners, and skips no-op updates", () => {
    const rt = new PluginRuntime();
    const seen: Array<ReturnType<PluginRuntime["getEnvironment"]>> = [];
    rt.configure({
      appDataRoot: process.cwd(),
      ports: {},
      onEnvironmentChanged: (env) => seen.push(env),
    });

    const initial = rt.getEnvironment();
    assert.equal(initial.platform, process.platform);
    assert.equal(initial.arch, process.arch);

    assert.equal(rt.setEnvironment({ language: "zh", theme: "light", accent: "#0E7D80" }, { emit: false }), true);
    assert.equal(seen.length, 1);
    assert.deepEqual(
      {
        language: seen[0]!.language,
        locale: seen[0]!.locale,
        theme: seen[0]!.theme,
        accent: seen[0]!.accent,
        onAccent: seen[0]!.onAccent,
      },
      {
        language: "zh",
        locale: "zh-CN",
        theme: "light",
        accent: "#0e7d80",
        onAccent: "#ffffff",
      },
    );

    // Repeating the same environment is a no-op.
    assert.equal(rt.setEnvironment({ language: "zh", theme: "light", accent: "#0e7d80" }, { emit: false }), false);
    assert.equal(seen.length, 1);

    // Invalid hex values preserve current color.
    assert.equal(rt.setEnvironment({ accent: "not-a-hex" }, { emit: false }), false);
    assert.equal(rt.getEnvironment().accent, "#0e7d80");
  });
});

describe("PluginRuntime dock badge state", () => {
  it("tracks plugin-level and per-entrypoint badges, emits plugin/badge_changed, and resets on stop", async () => {
    const appData = await mkdtemp(join(tmpdir(), "larry-plugin-badge-"));
    const pluginDir = join(appData, "plugins", "badge-demo");
    await mkdir(pluginDir, { recursive: true });
    await writeFile(
      join(pluginDir, "plugin.json"),
      JSON.stringify({ name: "badge-demo", description: "Badge test plugin" }),
    );

    const rt = new PluginRuntime();
    rt.configure({ appDataRoot: appData, ports: {} });

    const events: Array<{ eventName: string; params: unknown }> = [];
    const unsub = addNotificationListener((ev) => {
      if (ev.eventName === "plugin/badge_changed") {
        events.push({ eventName: ev.eventName, params: ev.params });
      }
    });

    try {
      await writePluginsRegistry({
        version: 1,
        plugins: [
          {
            dir: "badge-demo",
            name: "badge-demo",
            enabled: true,
            source: "local",
            installPath: pluginDir,
            bundleHash: "h",
            approvedBundleHash: "h",
            permissions: {},
          },
        ],
      });
      await rt.reloadFromDisk();

      // Plugin-level badge set -> reflected in summary and broadcast
      assert.deepEqual(rt.setDockBadge("badge-demo", { count: 4 }), {
        ok: true,
        count: 4,
      });
      assert.equal(rt.getSummary("badge-demo")?.dockBadgeCount, 4);
      assert.equal(events.length, 1);
      assert.deepEqual(events[0]!.params, { dir: "badge-demo", dockBadgeCount: 4 });

      // No-op update does not re-emit
      rt.setDockBadge("badge-demo", { count: 4 });
      assert.equal(events.length, 1);

      // Explicit per-entrypoint override (including silencing a specific entrypoint to 0)
      assert.deepEqual(
        rt.setDockBadge("badge-demo", { count: 0, entrypointId: "pane-a" }),
        { ok: true, count: 0, entrypointId: "pane-a" },
      );
      assert.deepEqual(
        rt.setDockBadge("badge-demo", { count: 12, entrypointId: "pane-b" }),
        { ok: true, count: 12, entrypointId: "pane-b" },
      );
      assert.deepEqual(rt.getSummary("badge-demo")?.dockEntrypointBadges, {
        "pane-a": 0,
        "pane-b": 12,
      });
      assert.equal(events.length, 3);

      // Setting plugin-level count back to 0 prunes redundant 0 entrypoint override while keeping positive overrides
      rt.setDockBadge("badge-demo", { count: 0 });
      assert.equal(rt.getSummary("badge-demo")?.dockBadgeCount, undefined);
      assert.deepEqual(rt.getSummary("badge-demo")?.dockEntrypointBadges, {
        "pane-b": 12,
      });

      // Stopping the plugin clears all badge counts and notifies listeners
      await rt.stopPlugin("badge-demo");
      assert.equal(rt.getSummary("badge-demo")?.dockBadgeCount, undefined);
      assert.equal(rt.getSummary("badge-demo")?.dockEntrypointBadges, undefined);
      assert.deepEqual(events[events.length - 1]!.params, {
        dir: "badge-demo",
        dockBadgeCount: 0,
      });
    } finally {
      unsub();
      await rm(appData, { recursive: true, force: true });
    }
  });
});
