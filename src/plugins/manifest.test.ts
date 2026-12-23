import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { parseJsonc, resolveSafeSubpath } from "./jsonc.js";
import {
  isValidActivationUrlPattern,
  loadPluginBundle,
  matchesActivationUrl,
  parseLarryPluginExtension,
  parsePluginManifest,
  resolveEffectiveActivation,
} from "./manifest.js";

describe("plugin manifest & JSONC loader", () => {
  it("parses JSONC with comments, trailing commas, and URLs in strings", () => {
    const raw = `{
      // line comment
      "name": "demo-plugin",
      /* block comment */
      "homepage": "https://example.com/path//keep",
      "list": [1, 2,],
    }`;
    const parsed = parseJsonc(raw) as Record<string, unknown>;
    assert.equal(parsed.name, "demo-plugin");
    assert.equal(parsed.homepage, "https://example.com/path//keep");
    assert.deepEqual(parsed.list, [1, 2]);
  });

  it("blocks path traversal in resolveSafeSubpath", () => {
    const root = join(tmpdir(), "larry-safe-subpath-test");
    assert.equal(resolveSafeSubpath(root, "../outside.txt"), null);
    assert.equal(resolveSafeSubpath(root, "/etc/passwd"), null);
    const ok = resolveSafeSubpath(root, "assets/logo.svg");
    assert.ok(ok && ok.endsWith(join("assets", "logo.svg")));
  });

  it("validates required description and ignores unknown extension fields", () => {
    assert.throws(() => parsePluginManifest({ name: "x" }), /description/i);
    const ext = parseLarryPluginExtension({
      activation: "resident",
      permissions: ["memory.read", "not.a.real.perm"],
      secrets: ["JIRA_TOKEN", "bad-name"],
      activationUrls: [
        "https://*.feishu.cn/*",
        " https://github.com/* ",
        "https://github.com/*",
        "file:///*",
        "https://",
        "not a url",
      ],
    });
    assert.equal(ext.activation, "resident");
    assert.deepEqual(ext.permissions, ["memory.read"]);
    assert.deepEqual(ext.secrets, ["JIRA_TOKEN"]);
    assert.deepEqual(ext.activationUrls, [
      "https://*.feishu.cn/*",
      "https://github.com/*",
    ]);
  });

  it("validates and matches activationUrls with wildcard patterns safely", () => {
    assert.equal(isValidActivationUrlPattern("https://*.feishu.cn/*"), true);
    assert.equal(isValidActivationUrlPattern("*://localhost:3000/*"), true);
    assert.equal(isValidActivationUrlPattern("file:///*"), false);
    assert.equal(isValidActivationUrlPattern("javascript:alert(1)"), false);
    assert.equal(isValidActivationUrlPattern("https://"), false);
    assert.equal(isValidActivationUrlPattern("https://bad host/*"), false);

    assert.equal(
      matchesActivationUrl("https://*.feishu.cn/*", "https://docs.feishu.cn/wiki/abc"),
      true,
    );
    assert.equal(
      matchesActivationUrl("https://*.feishu.cn/*", "https://a.b.feishu.cn/"),
      true,
    );
    assert.equal(
      matchesActivationUrl("https://*.feishu.cn/*", "https://feishu.cn/home"),
      true,
    );
    assert.equal(
      matchesActivationUrl("https://*.feishu.cn/*", "https://evil-feishu.cn/home"),
      false,
    );
    assert.equal(
      matchesActivationUrl("https://*.feishu.cn/*", "https://sub.feishu.cn.evil.com/home"),
      false,
    );
    assert.equal(
      matchesActivationUrl("https://github.com/*", "https://github.com/org/repo?tab=issues#top"),
      true,
    );
    assert.equal(
      matchesActivationUrl("https://github.com/*", "http://github.com/org/repo"),
      false,
    );
    assert.equal(
      matchesActivationUrl("*://localhost:3000/*", "http://localhost:3000/app"),
      true,
    );
    assert.equal(
      matchesActivationUrl("https://github.com", "https://github.com/"),
      true,
    );
    assert.equal(
      matchesActivationUrl("https://github.com", "https://github.com/other"),
      false,
    );
    // Literal query characters must not act as regex wildcards.
    assert.equal(
      matchesActivationUrl("https://example.com/a?b=1", "https://example.com/a?b=1"),
      true,
    );
    assert.equal(
      matchesActivationUrl("https://example.com/a?b=1", "https://example.com/aXb=1"),
      false,
    );
    // Non-http(s) URLs are always rejected.
    assert.equal(matchesActivationUrl("*://*/*", "about:blank"), false);
    assert.equal(matchesActivationUrl("*://*/*", "file:///etc/passwd"), false);
    assert.equal(matchesActivationUrl("*://*/*", "chrome://settings"), false);
  });

  it("loads a full Antigravity + Larry bundle, computes bundleHash, extracts secrets, logo, and assets", async () => {
    const dir = await mkdtemp(join(tmpdir(), "larry-plugin-manifest-"));
    try {
      await mkdir(join(dir, "assets"), { recursive: true });
      await mkdir(join(dir, "skills", "review-skill"), { recursive: true });
      await mkdir(join(dir, "rules"), { recursive: true });
      await mkdir(join(dir, "knowledge"), { recursive: true });
      await mkdir(join(dir, "agents"), { recursive: true });

      await writeFile(
        join(dir, "plugin.json"),
        JSON.stringify({
          name: "unreal-helper",
          displayName: "Unreal Helper",
          version: "1.2.0",
          description: "Bridge to Unreal Editor",
          logo: "assets/logo.svg",
        }),
      );
      await writeFile(
        join(dir, "la-plugin.json"),
        `{
          // Larry extension
          "activation": "on_workspace",
          "permissions": ["memory.read", "notify"],
          "secrets": ["EXPLICIT_SECRET"],
        }`,
      );
      await writeFile(
        join(dir, "mcp_config.json"),
        JSON.stringify({
          mcpServers: {
            bridge: {
              command: "node",
              args: ["${PLUGIN_ROOT}/server.mjs", "--data", "${PLUGIN_DATA}"],
              env: {
                API_KEY: "${MCP_API_KEY}",
                ROOT: "${PLUGIN_ROOT}",
              },
            },
          },
        }),
      );
      await writeFile(
        join(dir, "hooks.json"),
        JSON.stringify({
          hooks: {
            PreToolUse: [
              {
                matcher: "write_file",
                hooks: [{ type: "plugin_rpc", method: "hooks/preToolUse" }],
              },
            ],
          },
        }),
      );
      await writeFile(
        join(dir, "assets", "logo.svg"),
        `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="#22c55e"/></svg>`,
      );
      await writeFile(join(dir, "skills", "review-skill", "SKILL.md"), "# Skill");
      await writeFile(join(dir, "rules", "AGENTS.md"), "# Rule");
      await writeFile(join(dir, "knowledge", "guide.md"), "# Knowledge");
      await writeFile(join(dir, "agents", "reviewer.md"), "# Agent");

      const bundle = await loadPluginBundle(dir);
      assert.equal(bundle.manifest.name, "unreal-helper");
      assert.equal(resolveEffectiveActivation(bundle), "on_workspace");
      assert.equal(bundle.mcpServers.length, 1);
      assert.equal(bundle.hasHooksJson, true);
      assert.deepEqual(bundle.requiredSecrets, ["EXPLICIT_SECRET", "MCP_API_KEY"]);
      assert.ok(bundle.logoDataUri?.startsWith("data:image/svg+xml,"));
      assert.deepEqual(
        bundle.assets.map((a) => `${a.kind}:${a.name}`).sort(),
        [
          "agent:reviewer",
          "knowledge:guide.md",
          "rule:AGENTS.md",
          "skill:review-skill",
        ],
      );

      const firstHash = bundle.bundleHash;
      await writeFile(
        join(dir, "la-plugin.json"),
        JSON.stringify({
          activation: "resident",
          permissions: ["memory.read", "notify", "tools.invoke"],
        }),
      );
      const updated = await loadPluginBundle(dir);
      assert.notEqual(updated.bundleHash, firstHash);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("loads browserInjections, hashes script contents into bundleHash, and blocks unsafe paths", async () => {
    const dir = await mkdtemp(join(tmpdir(), "larry-plugin-inject-"));
    try {
      await mkdir(join(dir, "inject"), { recursive: true });
      await writeFile(
        join(dir, "plugin.json"),
        JSON.stringify({
          name: "inject-demo",
          version: "0.1.0",
          description: "Browser injection demo",
        }),
      );
      await writeFile(
        join(dir, "la-plugin.json"),
        JSON.stringify({
          activation: "resident",
          permissions: ["browser.inject"],
          browserInjections: [
            {
              id: "site-observer",
              matches: ["https://example.com/*", "https://app.example.com/*"],
              script: "inject/observer.js",
              runAt: "document_idle",
              world: "main",
            },
          ],
        }),
      );
      await writeFile(
        join(dir, "inject", "observer.js"),
        `larry.emit("ready", { v: 1 });`,
      );

      const bundle1 = await loadPluginBundle(dir);
      assert.equal(bundle1.browserInjections.length, 1);
      assert.equal(bundle1.browserInjections[0]!.id, "site-observer");
      assert.equal(bundle1.browserInjections[0]!.world, "main");
      assert.equal(bundle1.browserInjections[0]!.runAt, "document_idle");
      assert.equal(bundle1.browserInjections[0]!.sha256.length, 64);

      // Editing the injected script MUST change bundleHash to trigger pending_approval.
      await writeFile(
        join(dir, "inject", "observer.js"),
        `larry.emit("ready", { v: 2 });`,
      );
      const bundle2 = await loadPluginBundle(dir);
      assert.notEqual(bundle2.bundleHash, bundle1.bundleHash);
      assert.notEqual(
        bundle2.browserInjections[0]!.sha256,
        bundle1.browserInjections[0]!.sha256,
      );

      // Path traversal in script must be rejected.
      await writeFile(
        join(dir, "la-plugin.json"),
        JSON.stringify({
          permissions: ["browser.inject"],
          browserInjections: [
            {
              id: "escape",
              matches: ["https://example.com/*"],
              script: "../outside.js",
            },
          ],
        }),
      );
      await assert.rejects(() => loadPluginBundle(dir), /Unsafe browserInjection/i);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("parses coco.wake permission and optional coco metadata and locks them in bundleHash", async () => {
    const dir = await mkdtemp(join(tmpdir(), "larry-plugin-coco-"));
    try {
      await writeFile(
        join(dir, "plugin.json"),
        JSON.stringify({
          name: "event-connector",
          displayName: "Event Connector",
          version: "1.0.0",
          description: "Generic external event connector",
        }),
      );
      await writeFile(
        join(dir, "la-plugin.json"),
        JSON.stringify({
          activation: "resident",
          permissions: ["coco.wake"],
          coco: {
            description: "Push external events to CoCo",
            replyTool: "post_reply",
            contextTools: ["fetch_thread", "fetch_thread", "fetch_profile"],
            serverKey: "main",
          },
        }),
      );
      const bundle1 = await loadPluginBundle(dir);
      assert.deepEqual(bundle1.extension.permissions, ["coco.wake"]);
      assert.deepEqual(bundle1.extension.coco, {
        description: "Push external events to CoCo",
        replyTool: "post_reply",
        contextTools: ["fetch_thread", "fetch_profile"],
        serverKey: "main",
      });

      await writeFile(
        join(dir, "la-plugin.json"),
        JSON.stringify({
          activation: "resident",
          permissions: ["coco.wake"],
          coco: {
            description: "Updated connector description",
            replyTool: "post_reply_v2",
          },
        }),
      );
      const bundle2 = await loadPluginBundle(dir);
      assert.notEqual(bundle2.bundleHash, bundle1.bundleHash);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("parses and loads dedicated dockIcon (explicit dual-layer, currentColor theming, shorthand, convention, and traversal guard)", async () => {
    assert.deepEqual(
      parseLarryPluginExtension({
        dockIcon: {
          glass: "assets/dock-icon-glass.svg",
          color: { dark: "assets/c-dark.svg", light: "assets/c-light.svg" },
        },
      }).dockIcon,
      {
        glass: "assets/dock-icon-glass.svg",
        color: { dark: "assets/c-dark.svg", light: "assets/c-light.svg" },
      },
    );
    assert.equal(
      parseLarryPluginExtension({ dockIcon: " assets/dock.svg " }).dockIcon,
      "assets/dock.svg",
    );
    assert.equal(parseLarryPluginExtension({ dockIcon: {} }).dockIcon, undefined);

    const dir = await mkdtemp(join(tmpdir(), "larry-plugin-dock-icon-"));
    try {
      await mkdir(join(dir, "assets"), { recursive: true });
      await writeFile(
        join(dir, "plugin.json"),
        JSON.stringify({
          name: "dock-icon-demo",
          description: "Dock icon test plugin",
          logo: "assets/logo.svg",
        }),
      );
      await writeFile(
        join(dir, "assets", "logo.svg"),
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" fill="#ff0000"/></svg>`,
      );
      await writeFile(
        join(dir, "assets", "dock-icon-glass.svg"),
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><defs><linearGradient id="g-currentColor"><stop stop-color="currentColor" stop-opacity="0.16"/></linearGradient></defs><rect x="2" y="2" width="20" height="20" fill="url(#g-currentColor)" stroke="currentColor"/></svg>`,
      );
      await writeFile(
        join(dir, "assets", "dock-icon-color.svg"),
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="2" y="2" width="20" height="20" fill="#168bff"/></svg>`,
      );

      // 1. Auto-detected convention files without la-plugin.json dockIcon, plus currentColor dark/light recoloring.
      const autoBundle = await loadPluginBundle(dir);
      assert.ok(autoBundle.logoDataUri?.startsWith("data:image/svg+xml,"));
      assert.ok(autoBundle.dockIcon?.glass?.dark.startsWith("data:image/svg+xml,"));
      assert.ok(autoBundle.dockIcon?.glass?.light.startsWith("data:image/svg+xml,"));
      const decodedDark = decodeURIComponent(
        autoBundle.dockIcon!.glass!.dark.slice("data:image/svg+xml,".length),
      );
      const decodedLight = decodeURIComponent(
        autoBundle.dockIcon!.glass!.light.slice("data:image/svg+xml,".length),
      );
      assert.match(decodedDark, /stop-color="#ffffff"/);
      assert.match(decodedDark, /stroke="#ffffff"/);
      assert.match(decodedDark, /id="g-currentColor"/, "does not corrupt SVG element IDs");
      assert.match(decodedLight, /stop-color="#1c2430"/);
      assert.match(decodedLight, /stroke="#1c2430"/);
      assert.ok(autoBundle.dockIcon?.color?.dark.startsWith("data:image/svg+xml,"));
      assert.equal(autoBundle.dockIcon?.color?.dark, autoBundle.dockIcon?.color?.light);

      // 2. Explicit per-theme dark/light files override convention and fall back missing theme cleanly.
      await writeFile(
        join(dir, "assets", "custom-glass-dark.svg"),
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="#ffffff" fill-opacity="0.2"/></svg>`,
      );
      await writeFile(
        join(dir, "assets", "custom-glass-light.svg"),
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="#1e2631" fill-opacity="0.2"/></svg>`,
      );
      await writeFile(
        join(dir, "la-plugin.json"),
        JSON.stringify({
          dockIcon: {
            glass: {
              dark: "assets/custom-glass-dark.svg",
              light: "assets/custom-glass-light.svg",
            },
            color: {
              dark: "assets/dock-icon-color.svg",
            },
          },
        }),
      );
      const explicitBundle = await loadPluginBundle(dir);
      assert.match(
        decodeURIComponent(explicitBundle.dockIcon!.glass!.dark),
        /fill="#ffffff"/,
      );
      assert.match(
        decodeURIComponent(explicitBundle.dockIcon!.glass!.light),
        /fill="#1e2631"/,
      );
      assert.equal(
        explicitBundle.dockIcon!.color!.light,
        explicitBundle.dockIcon!.color!.dark,
        "missing light color falls back to dark color",
      );

      // 3. String shorthand resolves as color-only dockIcon without auto-loading glass.
      await writeFile(
        join(dir, "la-plugin.json"),
        JSON.stringify({ dockIcon: "assets/dock-icon-color.svg" }),
      );
      const shorthandBundle = await loadPluginBundle(dir);
      assert.equal(shorthandBundle.dockIcon?.glass, undefined);
      assert.ok(shorthandBundle.dockIcon?.color?.dark.startsWith("data:image/svg+xml,"));

      // 4. Path traversal is safely ignored.
      await writeFile(
        join(dir, "la-plugin.json"),
        JSON.stringify({
          dockIcon: {
            glass: "../outside-glass.svg",
            color: "../outside-color.svg",
          },
        }),
      );
      const unsafeBundle = await loadPluginBundle(dir);
      assert.equal(unsafeBundle.dockIcon, undefined);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
