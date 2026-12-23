import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ANTIGRAVITY_UI_EXTENSION_KEY,
  buildMcpAppCspHeader,
  buildMcpAppPayloadFromResource,
  extractToolUiMeta,
  LARRY_UI_EXTENSION_KEY,
  MCP_APP_RESOURCE_MAX_BYTES,
  readMcpUiExtension,
  sanitizePureOrigin,
} from "./mcpApps.js";

describe("MCP Apps (SEP-1865) extension & CSP hardening", () => {
  it("dual-reads online.larryagent/ui with priority over com.google.antigravity/ui", () => {
    const both = readMcpUiExtension({
      extensions: {
        [LARRY_UI_EXTENSION_KEY]: {
          entrypoints: [{ id: "larry-ep", title: "Larry", surface: "aux_pane" }],
        },
        [ANTIGRAVITY_UI_EXTENSION_KEY]: {
          entrypoints: [{ id: "agy-ep", title: "AGY", surface: "aux_pane" }],
        },
      },
    });
    assert.equal(both?.entrypoints?.[0]?.id, "larry-ep");

    const agyOnly = readMcpUiExtension({
      extensions: {
        [ANTIGRAVITY_UI_EXTENSION_KEY]: {
          entrypoints: [{ id: "agy-ep", title: "AGY", surface: "global", tool: "open_view" }],
          scrollable: true,
        },
      },
    });
    assert.equal(agyOnly?.entrypoints?.[0]?.id, "agy-ep");
    assert.equal(agyOnly?.entrypoints?.[0]?.surface, "global");
    assert.equal(agyOnly?.entrypoints?.[0]?.toolName, "open_view");
    assert.equal(agyOnly?.scrollable, true);
  });

  it("sanitizes CSP origins strictly to pure origins and defaults to default-src 'none'", () => {
    assert.equal(sanitizePureOrigin("https://api.github.com"), "https://api.github.com");
    assert.equal(sanitizePureOrigin("ws://127.0.0.1:8765"), "ws://127.0.0.1:8765");
    assert.equal(sanitizePureOrigin("https://*.example.com"), null);
    assert.equal(sanitizePureOrigin("https://api.github.com/v1"), null);
    assert.equal(sanitizePureOrigin("'unsafe-eval'"), null);
    assert.equal(sanitizePureOrigin("javascript:alert(1)"), null);

    const empty = buildMcpAppCspHeader();
    assert.ok(empty.cspHeader.startsWith("default-src 'none'"));
    assert.ok(empty.cspHeader.includes("connect-src 'none'"));
    assert.deepEqual(empty.allowedOrigins, []);

    const scoped = buildMcpAppCspHeader({
      connectDomains: ["https://api.github.com", "https://*.bad.com"],
    });
    assert.ok(scoped.cspHeader.includes("connect-src https://api.github.com"));
    assert.deepEqual(scoped.allowedOrigins, ["https://api.github.com"]);
  });

  it("extracts tool ui metadata and injects CSP meta tag while enforcing 10 MiB limit", () => {
    const meta = extractToolUiMeta({
      ui: {
        resourceUri: "ui://inspector/panel.html",
        visibility: ["app"],
        csp: { connectDomains: ["https://api.example.com"] },
      },
    });
    assert.equal(meta.resourceUri, "ui://inspector/panel.html");
    assert.deepEqual(meta.visibility, ["app"]);
    assert.deepEqual(meta.cspOrigins, ["https://api.example.com"]);

    const payload = buildMcpAppPayloadFromResource({
      pluginDir: "demo",
      serverId: "plugin_demo_main",
      resourceUri: "ui://inspector/panel.html",
      resourceResult: {
        contents: [
          {
            uri: "ui://inspector/panel.html",
            mimeType: "text/html;profile=mcp-app",
            text: "<html><head><title>Test</title></head><body>Hi</body></html>",
            _meta: { ui: { csp: { connectDomains: ["https://api.example.com"] } } },
          },
        ],
      },
    });
    assert.ok(payload.html.includes('http-equiv="Content-Security-Policy"'));
    assert.ok(payload.html.includes("default-src 'none'"));
    assert.deepEqual(payload.allowedOrigins, ["https://api.example.com"]);

    assert.throws(
      () =>
        buildMcpAppPayloadFromResource({
          pluginDir: "demo",
          serverId: "plugin_demo_main",
          resourceUri: "http://evil.com/index.html",
          resourceResult: { contents: [{ text: "<p>x</p>" }] },
        }),
      /Invalid MCP App resource URI/i,
    );

    const oversized = "a".repeat(MCP_APP_RESOURCE_MAX_BYTES + 1);
    assert.throws(
      () =>
        buildMcpAppPayloadFromResource({
          pluginDir: "demo",
          serverId: "plugin_demo_main",
          resourceUri: "ui://inspector/huge.html",
          resourceResult: { contents: [{ text: oversized }] },
        }),
      /10 MiB/i,
    );
  });
});
