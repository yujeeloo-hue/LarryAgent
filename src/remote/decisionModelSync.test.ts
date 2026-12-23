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
  writeApiKeyToStore,
} from "../llm/credentials.js";
import { configureSettingsRoot } from "../settings/settingsRoot.js";
import { writeWorkspaceSettings } from "../settings/writeWorkspaceSettings.js";
import { readWorkspaceSettings } from "../settings/readWorkspaceSettings.js";
import { JEV_PROVIDER_ID } from "../settings/types.js";
import {
  exportSyncDecisionModel,
  listSyncDecisionModel,
  removeSyncDecisionModel,
  upsertSyncDecisionModel,
} from "./decisionModelSync.js";

describe("decisionModelSync", () => {
  let root = "";

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "decision-model-sync-"));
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

  it("reports null when unconfigured", async () => {
    assert.equal(await listSyncDecisionModel(root), null);
    assert.equal(await exportSyncDecisionModel(root), null);
    assert.deepEqual(await removeSyncDecisionModel(root), { removed: false });
  });

  it("adds, lists without exposing the key, exports with the key, updates in place keeping key, clears stale key when switching targets with empty key, and removes", async () => {
    const added = await upsertSyncDecisionModel(root, {
      name: "Jev",
      baseUrl: "https://openrouter.ai/api/",
      modelId: "typesafe/jev-1.14",
      apiKey: "sk-decision-secret",
    });
    assert.deepEqual(added, { action: "added" });

    const listed = await listSyncDecisionModel(root);
    assert.deepEqual(listed, {
      name: "Jev",
      baseUrl: "https://openrouter.ai/api",
      modelId: "typesafe/jev-1.14",
      apiKeyConfigured: true,
    });
    assert.equal(JSON.stringify(listed).includes("sk-decision-secret"), false);

    const exported = await exportSyncDecisionModel(root);
    assert.deepEqual(exported, {
      name: "Jev",
      baseUrl: "https://openrouter.ai/api",
      modelId: "typesafe/jev-1.14",
      apiKey: "sk-decision-secret",
    });

    const renamed = await upsertSyncDecisionModel(root, {
      name: "Jev Primary",
      baseUrl: "https://openrouter.ai/api",
      modelId: "typesafe/jev-1.14",
      apiKey: "",
    });
    assert.deepEqual(renamed, { action: "overwritten" });
    assert.equal(await readApiKeyFromStore(JEV_PROVIDER_ID), "sk-decision-secret");

    const switched = await upsertSyncDecisionModel(root, {
      name: "Local Decision",
      baseUrl: "http://127.0.0.1:8080/v1",
      modelId: "local/d1",
      apiKey: "",
    });
    assert.deepEqual(switched, { action: "overwritten" });
    assert.equal(await hasApiKeyInStore(JEV_PROVIDER_ID), false);

    await writeApiKeyToStore("sk-temp", JEV_PROVIDER_ID);
    const removed = await removeSyncDecisionModel(root);
    assert.deepEqual(removed, { removed: true });
    assert.equal(await listSyncDecisionModel(root), null);
    assert.equal((await readWorkspaceSettings(root))?.jevProvider ?? null, null);
    assert.equal(await hasApiKeyInStore(JEV_PROVIDER_ID), false);
  });

  it("rejects invalid fields", async () => {
    await assert.rejects(
      upsertSyncDecisionModel(root, { name: "", baseUrl: "https://openrouter.ai/api", modelId: "m", apiKey: "k" }),
      /name is required/i,
    );
    await assert.rejects(
      upsertSyncDecisionModel(root, { name: "Jev", baseUrl: "ftp://example.com", modelId: "m", apiKey: "k" }),
      /valid http\(s\) base URL/i,
    );
    await assert.rejects(
      upsertSyncDecisionModel(root, { name: "Jev", baseUrl: "https://openrouter.ai/api", modelId: " ", apiKey: "k" }),
      /Model ID is required/i,
    );
  });

  it("roundtrips explicit Gemini Decisions apiProtocol through list and export", async () => {
    await upsertSyncDecisionModel(root, {
      name: "Gemini Decision 2",
      baseUrl: "https://proxy.example.com/v1beta",
      modelId: "gemini-decision-2",
      apiProtocol: "gemini",
      apiKey: "AIza-secret",
    });
    assert.deepEqual(await listSyncDecisionModel(root), {
      name: "Gemini Decision 2",
      baseUrl: "https://proxy.example.com/v1beta",
      modelId: "gemini-decision-2",
      apiProtocol: "gemini",
      apiKeyConfigured: true,
    });
    assert.deepEqual(await exportSyncDecisionModel(root), {
      name: "Gemini Decision 2",
      baseUrl: "https://proxy.example.com/v1beta",
      modelId: "gemini-decision-2",
      apiProtocol: "gemini",
      apiKey: "AIza-secret",
    });
  });
});
