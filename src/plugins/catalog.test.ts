import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import AdmZip from "adm-zip";
import {
  createOfficialPluginCatalogService,
  resolveOfficialPluginCatalogUrls,
} from "./catalog.js";
import { previewPluginInstall } from "./installer.js";
import { configurePluginsRoot } from "./store.js";

function makePluginZipBuffer(manifest: Record<string, unknown>): Buffer {
  const zip = new AdmZip();
  zip.addFile(
    "plugin.json",
    Buffer.from(JSON.stringify(manifest, null, 2), "utf8"),
  );
  zip.addFile(
    "larry-plugin.json",
    Buffer.from(
      JSON.stringify({ activation: "on_demand", permissions: ["notify"] }),
      "utf8",
    ),
  );
  return zip.toBuffer();
}

function sha256Hex(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

describe("official plugin catalog", () => {
  it("derives API and page URLs from updateServerUrl origin", () => {
    const def = resolveOfficialPluginCatalogUrls();
    assert.equal(def.host, "larryagent.net");
    assert.equal(def.apiUrl, "https://larryagent.net/api/public/plugins");
    assert.equal(def.pageUrl, "https://larryagent.net/plugins/");

    const custom = resolveOfficialPluginCatalogUrls(
      "https://mirror.example.com/custom/downloads.json",
    );
    assert.equal(custom.host, "mirror.example.com");
    assert.equal(custom.apiUrl, "https://mirror.example.com/api/public/plugins");
    assert.equal(custom.pageUrl, "https://mirror.example.com/plugins/");

    const invalid = resolveOfficialPluginCatalogUrls("http://insecure.example.com");
    assert.equal(invalid.host, "larryagent.net");
  });

  it("fetches catalog, validates icons (rejects unsafe SVG), verifies SHA-256, previews, and cleans up stage", async () => {
    const root = await mkdtemp(join(tmpdir(), "larry-catalog-test-"));
    const stageDir = join(root, "stage");
    configurePluginsRoot(join(root, "appdata"));

    try {
      const zipBuf = makePluginZipBuffer({
        name: "gmail",
        displayName: "Gmail",
        version: "0.1.0",
        description: "Gmail integration",
      });
      const digest = sha256Hex(zipBuf);
      const validSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>`;
      const unsafeSvg = `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`;

      const fetchFn: typeof fetch = async (input) => {
        const url = String(input);
        if (url === "https://larryagent.net/api/public/plugins") {
          return new Response(
            JSON.stringify({
              updatedAt: "2026-12-23T00:00:00Z",
              items: [
                {
                  slug: "gmail",
                  name: "Gmail",
                  summary: "Official Gmail plugin",
                  author: "Larry Team",
                  version: "0.1.0",
                  size: "≈ 1 KB",
                  sizeBytes: zipBuf.length,
                  url: "https://github.com/yujeeloo-hue/LarryAgent/releases/download/v1/gmail.zip",
                  sha256: digest,
                  iconUrl: "/api/public/plugins/gmail/icon?v=abc",
                },
                {
                  slug: "xss-icon",
                  name: "Unsafe Icon",
                  summary: "Plugin with unsafe SVG icon",
                  author: "Larry Team",
                  version: "0.1.0",
                  size: "≈ 1 KB",
                  url: "https://larryagent.net/download/xss.zip",
                  iconUrl: "/api/public/plugins/xss-icon/icon?v=bad",
                },
                {
                  slug: "http-rejected",
                  name: "Insecure HTTP",
                  summary: "Should be dropped",
                  author: "Bad",
                  version: "0.1.0",
                  url: "http://evil.example.com/bad.zip",
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url === "https://larryagent.net/api/public/plugins/gmail/icon?v=abc") {
          return new Response(validSvg, {
            status: 200,
            headers: { "content-type": "image/svg+xml" },
          });
        }
        if (url === "https://larryagent.net/api/public/plugins/xss-icon/icon?v=bad") {
          return new Response(unsafeSvg, {
            status: 200,
            headers: { "content-type": "image/svg+xml" },
          });
        }
        if (
          url ===
          "https://github.com/yujeeloo-hue/LarryAgent/releases/download/v1/gmail.zip"
        ) {
          return new Response(null, {
            status: 302,
            headers: {
              location: "https://objects.githubusercontent.com/gmail.zip",
            },
          });
        }
        if (url === "https://objects.githubusercontent.com/gmail.zip") {
          return new Response(new Uint8Array(zipBuf), {
            status: 200,
            headers: { "content-type": "application/zip" },
          });
        }
        return new Response("Not found", { status: 404 });
      };

      const service = createOfficialPluginCatalogService({
        getUpdateServerUrl: async () => "https://larryagent.net/download/downloads.json",
        previewInstall: previewPluginInstall,
        fetchFn,
        tempDir: stageDir,
      });

      const snapshot = await service.listCatalog();
      assert.equal(snapshot.catalogHost, "larryagent.net");
      assert.equal(snapshot.items.length, 2);
      const gmail = snapshot.items.find((i) => i.slug === "gmail")!;
      assert.ok(gmail.iconDataUri?.startsWith("data:image/svg+xml;base64,"));
      const xss = snapshot.items.find((i) => i.slug === "xss-icon")!;
      assert.equal(xss.iconDataUri, undefined);

      const prepared = await service.prepareInstall({ slug: "gmail" });
      assert.equal(prepared.slug, "gmail");
      assert.equal(prepared.sha256, digest);
      assert.equal(prepared.sha256Verified, true);
      assert.equal(prepared.sizeBytes, zipBuf.length);
      assert.equal(prepared.preview.displayName, "Gmail");
      assert.equal(prepared.preview.version, "0.1.0");
      assert.ok(prepared.preview.logoDataUri?.startsWith("data:image/svg+xml;base64,"));
      assert.ok((await stat(prepared.stagePath)).isFile());

      assert.equal(await service.discardPrepared(prepared.stagePath), true);
      await assert.rejects(() => stat(prepared.stagePath));
      // Discarding untracked path returns false.
      assert.equal(await service.discardPrepared(join(root, "other.zip")), false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects tampered archive when SHA-256 does not match and rejects HTTP redirects", async () => {
    const root = await mkdtemp(join(tmpdir(), "larry-catalog-sec-"));
    const stageDir = join(root, "stage");
    configurePluginsRoot(join(root, "appdata"));

    try {
      const zipBuf = makePluginZipBuffer({
        name: "tapdpurifier",
        version: "0.2.10",
        description: "TAPD",
      });

      const fetchFn: typeof fetch = async (input) => {
        const url = String(input);
        if (url === "https://larryagent.net/api/public/plugins") {
          return new Response(
            JSON.stringify({
              items: [
                {
                  slug: "tampered",
                  name: "Tampered",
                  version: "1.0.0",
                  url: "https://larryagent.net/download/tampered.zip",
                  sha256: "0".repeat(64),
                },
                {
                  slug: "downgrade-redirect",
                  name: "Downgrade",
                  version: "1.0.0",
                  url: "https://larryagent.net/download/downgrade.zip",
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url === "https://larryagent.net/download/tampered.zip") {
          return new Response(new Uint8Array(zipBuf), { status: 200 });
        }
        if (url === "https://larryagent.net/download/downgrade.zip") {
          return new Response(null, {
            status: 302,
            headers: { location: "http://evil.example.com/plain.zip" },
          });
        }
        return new Response("Not found", { status: 404 });
      };

      const service = createOfficialPluginCatalogService({
        getUpdateServerUrl: async () => "https://larryagent.net/download/downloads.json",
        previewInstall: previewPluginInstall,
        fetchFn,
        tempDir: stageDir,
      });

      await assert.rejects(
        () => service.prepareInstall({ slug: "tampered" }),
        /SHA-256 verification failed/,
      );
      await assert.rejects(
        () => service.prepareInstall({ slug: "downgrade-redirect" }),
        /must use https:\/\//,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
