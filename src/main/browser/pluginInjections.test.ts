import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PluginActiveBrowserInjection } from "../../plugins/types.js";
import {
  hostMatchesReuseList,
  matchPluginBrowserInjectionsForUrl,
  parseBrowserTabPluginCommandResultPayload,
  parseBrowserTabPluginSignalPayload,
} from "./pluginInjections.js";

describe("browser plugin injection helpers", () => {
  it("parses valid signal payloads and drops invalid or oversized payloads", () => {
    const valid = parseBrowserTabPluginSignalPayload({
      pluginDir: "demo-plugin",
      injectionId: "observer",
      kind: "message",
      data: { sender: "Alice", body: "Hello" },
      url: "https://app.example.com/chat?room=1",
      origin: "https://app.example.com",
      pageTitle: "Chat App",
      timestamp: 1700000000000,
    });
    assert.ok(valid);
    assert.equal(valid.host, "app.example.com");
    assert.equal(valid.origin, "https://app.example.com");
    assert.deepEqual(valid.data, { sender: "Alice", body: "Hello" });

    // Non-http(s) URLs must be rejected.
    assert.equal(
      parseBrowserTabPluginSignalPayload({
        pluginDir: "demo-plugin",
        injectionId: "observer",
        kind: "ready",
        url: "file:///etc/passwd",
        origin: "file://",
      }),
      null,
    );

    // Oversized signal data (> 64 KiB) must be dropped.
    assert.equal(
      parseBrowserTabPluginSignalPayload({
        pluginDir: "demo-plugin",
        injectionId: "observer",
        kind: "blob",
        data: { text: "x".repeat(70_000) },
        url: "https://app.example.com/",
        origin: "https://app.example.com",
      }),
      null,
    );
  });

  it("parses command result payloads cleanly", () => {
    const okRes = parseBrowserTabPluginCommandResultPayload({
      pluginDir: "demo-plugin",
      injectionId: "observer",
      requestId: "pcmd_1",
      ok: true,
      result: { chats: [{ id: "1", name: "General" }] },
    });
    assert.deepEqual(okRes, {
      pluginDir: "demo-plugin",
      injectionId: "observer",
      requestId: "pcmd_1",
      ok: true,
      result: { chats: [{ id: "1", name: "General" }] },
    });

    const errRes = parseBrowserTabPluginCommandResultPayload({
      pluginDir: "demo-plugin",
      injectionId: "observer",
      requestId: "pcmd_2",
      ok: false,
      error: "Not ready",
    });
    assert.deepEqual(errRes, {
      pluginDir: "demo-plugin",
      injectionId: "observer",
      requestId: "pcmd_2",
      ok: false,
      error: "Not ready",
    });
  });

  it("matches URLs against declared injection patterns and reuseHosts", () => {
    const entries: PluginActiveBrowserInjection[] = [
      {
        pluginDir: "p1",
        id: "obs",
        matches: ["https://*.example.com/*", "https://alt.test/*"],
        scriptPath: "inject/obs.js",
        code: "console.log(1);",
        sha256: "a".repeat(64),
        runAt: "document_idle",
        world: "main",
      },
    ];

    assert.equal(
      matchPluginBrowserInjectionsForUrl(entries, "https://sub.example.com/room").length,
      1,
    );
    assert.equal(
      matchPluginBrowserInjectionsForUrl(entries, "https://alt.test/").length,
      1,
    );
    assert.equal(
      matchPluginBrowserInjectionsForUrl(entries, "https://evil-example.com/").length,
      0,
    );

    assert.equal(
      hostMatchesReuseList("https://sub.example.com/path", ["*.example.com"]),
      true,
    );
    assert.equal(
      hostMatchesReuseList("https://example.com/", ["*.example.com"]),
      true,
    );
    assert.equal(
      hostMatchesReuseList("https://evil.com/", ["example.com", "alt.test"]),
      false,
    );
  });
});
