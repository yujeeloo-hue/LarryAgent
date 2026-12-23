import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  DEFAULT_UPDATE_SERVER_URL,
  normalizeUpdateServerUrl,
  tryNormalizeUpdateServerUrl,
} from "./updateServerUrl.js";
import { parseWorkspaceSettings } from "./readWorkspaceSettings.js";
import { patchWorkspaceSettings } from "./patchWorkspaceSettings.js";
import { withSettingsDefaults } from "./types.js";

describe("updateServerUrl", () => {
  it("normalizes empty, origin, directory, and explicit manifest URLs", () => {
    assert.equal(normalizeUpdateServerUrl(""), DEFAULT_UPDATE_SERVER_URL);
    assert.equal(normalizeUpdateServerUrl("   "), DEFAULT_UPDATE_SERVER_URL);
    assert.equal(
      normalizeUpdateServerUrl("https://jellybot.cloud"),
      "https://jellybot.cloud/download/downloads.json",
    );
    assert.equal(
      normalizeUpdateServerUrl("https://jellybot.cloud/"),
      "https://jellybot.cloud/download/downloads.json",
    );
    assert.equal(
      normalizeUpdateServerUrl("https://jellybot.cloud/download"),
      "https://jellybot.cloud/download/downloads.json",
    );
    assert.equal(
      normalizeUpdateServerUrl("https://jellybot.cloud/download/"),
      "https://jellybot.cloud/download/downloads.json",
    );
    assert.equal(
      normalizeUpdateServerUrl("https://mirror.example.com/larry/"),
      "https://mirror.example.com/larry/downloads.json",
    );
    assert.equal(
      normalizeUpdateServerUrl("https://mirror.example.com/custom/feed.json#frag"),
      "https://mirror.example.com/custom/feed.json",
    );
  });

  it("rejects non-https URLs, credentials, and local paths", () => {
    assert.throws(() => normalizeUpdateServerUrl("http://jellybot.cloud/download/downloads.json"), /https:\/\//);
    assert.throws(() => normalizeUpdateServerUrl("file:///etc/passwd"), /https:\/\//);
    assert.throws(() => normalizeUpdateServerUrl("/tmp/downloads.json"), /valid https:\/\//);
    assert.throws(() => normalizeUpdateServerUrl("https://user:pass@example.com/downloads.json"), /credentials/);
    assert.equal(tryNormalizeUpdateServerUrl("http://insecure.example.com/downloads.json"), undefined);
    assert.equal(tryNormalizeUpdateServerUrl(""), undefined);
  });

  it("defaults safely and persists through settings.json", async () => {
    assert.equal(withSettingsDefaults(null).updateServerUrl, DEFAULT_UPDATE_SERVER_URL);
    const dir = mkdtempSync(join(tmpdir(), "update-server-settings-"));
    try {
      const base = {
        providers: [
          { id: "p1", name: "Primary", baseUrl: "https://api.example.com/v1", modelId: "m1" },
        ],
        activeProviderId: "p1",
      };
      writeFileSync(join(dir, "settings.json"), JSON.stringify({ ...base, updateServerUrl: "http://bad.example.com" }));
      assert.equal(
        withSettingsDefaults(parseWorkspaceSettings(readFileSync(join(dir, "settings.json"), "utf8"))).updateServerUrl,
        DEFAULT_UPDATE_SERVER_URL,
      );

      const patched = await patchWorkspaceSettings(dir, {
        updateServerUrl: "https://jellybot.cloud",
      });
      assert.equal(patched.updateServerUrl, "https://jellybot.cloud/download/downloads.json");
      const reloaded = withSettingsDefaults(parseWorkspaceSettings(readFileSync(join(dir, "settings.json"), "utf8")));
      assert.equal(reloaded.updateServerUrl, "https://jellybot.cloud/download/downloads.json");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
