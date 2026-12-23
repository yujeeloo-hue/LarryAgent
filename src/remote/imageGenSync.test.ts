import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  configureCredentialCipherForTests,
  configureCredentialsRoot,
  hasApiKeyInStore,
  readApiKeyFromStore,
} from "../llm/credentials.js";
import { configureSettingsRoot } from "../settings/settingsRoot.js";
import { writeWorkspaceSettings } from "../settings/writeWorkspaceSettings.js";
import {
  exportSyncImageGenProvider,
  listSyncImageGenProviders,
  removeSyncImageGenProvider,
  removeSyncImageGenProviderById,
  setActiveSyncImageGenProvider,
  upsertSyncImageGenProvider,
} from "./imageGenSync.js";

describe("imageGenSync", () => {
  let root = "";

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "imagegen-sync-"));
    configureSettingsRoot(null);
    configureCredentialsRoot(root);
    configureCredentialCipherForTests({
      mode: "plain",
      encrypt: (text) => Buffer.from(text, "utf8").toString("base64"),
      decrypt: (payload) => Buffer.from(payload, "base64").toString("utf8"),
    });
    await writeWorkspaceSettings(root, {
      providers: [{ id: "p1", name: "Local", baseUrl: "http://127.0.0.1:9/v1", modelId: "local" }],
      activeProviderId: "p1",
    });
  });

  afterEach(() => {
    configureCredentialCipherForTests(undefined);
    rmSync(root, { recursive: true, force: true });
  });

  it("manages multiple image gen providers, preserves protocol fields, activates, exports, and removes even the last provider", async () => {
    assert.deepEqual(await listSyncImageGenProviders(root), { providers: [], activeProviderId: "" });

    const first = await upsertSyncImageGenProvider(root, {
      name: "CogView",
      baseUrl: "https://open.bigmodel.cn/api/paas/v4/",
      modelId: "cogview-4-250304",
      apiKey: "sk-cogview",
      apiProtocol: "openai_images",
      rawEndpoint: false,
      watermark: false,
      imageInput: "base64",
    });
    assert.equal(first.action, "added");
    assert.equal(first.activeProviderId, first.id);

    const second = await upsertSyncImageGenProvider(root, {
      name: "Nano Banana",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      modelId: "gemini-2.5-flash-image",
      apiKey: "gm-key",
      apiProtocol: "gemini",
      rawEndpoint: false,
    });
    assert.equal(second.action, "added");
    assert.equal(second.activeProviderId, first.id);

    const listed = await listSyncImageGenProviders(root);
    assert.equal(listed.providers.length, 2);
    assert.equal(listed.activeProviderId, first.id);
    assert.equal(listed.providers[0]?.watermark, false);
    assert.equal(listed.providers[0]?.imageInput, "base64");
    assert.equal(listed.providers[0]?.active, true);
    assert.equal(JSON.stringify(listed).includes("sk-cogview"), false);

    const updated = await upsertSyncImageGenProvider(root, {
      name: "CogView Updated",
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      modelId: "cogview-4-250304",
      apiKey: "",
      apiProtocol: "auto",
      rawEndpoint: false,
    });
    assert.equal(updated.action, "overwritten");
    assert.equal(updated.id, first.id);
    assert.equal(await readApiKeyFromStore(first.id), "sk-cogview");
    const exportedFirst = await exportSyncImageGenProvider(root, first.id);
    assert.equal(exportedFirst.name, "CogView Updated");
    assert.equal(exportedFirst.apiKey, "sk-cogview");
    assert.equal(exportedFirst.watermark, undefined);
    assert.equal(exportedFirst.imageInput, undefined);

    await setActiveSyncImageGenProvider(root, second.id);
    assert.equal((await listSyncImageGenProviders(root)).activeProviderId, second.id);

    const removedSecond = await removeSyncImageGenProviderById(root, second.id);
    assert.deepEqual(removedSecond, { removed: true, id: second.id });
    assert.equal(await hasApiKeyInStore(second.id), false);
    assert.equal((await listSyncImageGenProviders(root)).activeProviderId, first.id);

    const removedFirst = await removeSyncImageGenProvider(root, "https://open.bigmodel.cn/api/paas/v4", "cogview-4-250304");
    assert.deepEqual(removedFirst, { removed: true, id: first.id });
    assert.deepEqual(await listSyncImageGenProviders(root), { providers: [], activeProviderId: "" });
  });

  it("preserves exact trailing slash when rawEndpoint is enabled", async () => {
    const res = await upsertSyncImageGenProvider(root, {
      name: "Custom Gateway",
      baseUrl: "https://img.example.com/custom/?tenant=acme/",
      modelId: "flux",
      apiKey: "sk-custom",
      rawEndpoint: true,
    });
    const listed = await listSyncImageGenProviders(root);
    assert.equal(listed.providers.find((p) => p.id === res.id)?.baseUrl, "https://img.example.com/custom/?tenant=acme/");
  });
});
