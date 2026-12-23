import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { createSessionToken } from "../src/auth.ts";
import { createDecisionHubEndpoints } from "../src/decisionHubEndpoints.ts";
import { DecisionHubStore } from "../src/decisionHubStore.ts";

const HUB_KEY = "sk-hub-decision-secret-do-not-leak";
const DEVICE_KEY = "sk-device-decision-secret-do-not-leak";

function tempDataDir(): string {
  return mkdtempSync(join(tmpdir(), "jellybot-decision-hub-"));
}

async function startServer(endpoints: ReturnType<typeof createDecisionHubEndpoints>) {
  const server = createServer((req, res) => {
    void endpoints.handle(new URL(req.url ?? "/", "http://localhost").pathname, req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  return {
    base: `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

describe("decision hub store and endpoints", () => {
  it("encrypts apiKey at rest, allows blank key only for local servers, and keeps key on patch", () => {
    const dir = tempDataDir();
    const store = new DecisionHubStore(dir);
    try {
      assert.equal(store.available, true);
      assert.throws(() => store.addProfiles([{
        name: "Remote No Key",
        config: { baseUrl: "https://openrouter.ai/api", modelId: "typesafe/jev-1.14", apiKey: "" },
      }]), /API key required/);

      const snap = store.addProfiles([
        { name: "Jev", config: { baseUrl: "https://openrouter.ai/api/", modelId: "typesafe/jev-1.14", apiKey: HUB_KEY } },
        { name: "Local", config: { baseUrl: "http://127.0.0.1:8080/v1", modelId: "local/d1", apiKey: "" } },
        { name: "Gemini Decision 2", config: { baseUrl: "https://proxy.example.com/v1beta", modelId: "gemini-decision-2", apiProtocol: "gemini", apiKey: HUB_KEY } },
      ]);
      assert.equal(snap.profiles.length, 3);
      assert.equal(snap.profiles[0]!.apiKeyConfigured, true);
      assert.equal(snap.profiles[0]!.config.baseUrl, "https://openrouter.ai/api");
      assert.equal(snap.profiles[1]!.apiKeyConfigured, false);
      assert.equal(snap.profiles[2]!.config.apiProtocol, "gemini");
      assert.equal(JSON.stringify(snap).includes(HUB_KEY), false);
      assert.equal(readFileSync(store.dbPath).includes(HUB_KEY), false);

      const id = snap.profiles[0]!.id;
      const updated = store.updateProfile(id, {
        name: "Jev Prod",
        config: { baseUrl: "https://openrouter.ai/api", modelId: "typesafe/jev-1.14", apiKey: "" },
      });
      assert.equal(updated.profiles[0]!.name, "Jev Prod");
      assert.equal(store.getTransfer(id).config.apiKey, HUB_KEY);

      store.assignProfile("dev-1", id);
      const reassigned = store.assignProfile("dev-1", snap.profiles[1]!.id);
      assert.deepEqual(reassigned.deviceProfileIds["dev-1"], [snap.profiles[1]!.id]);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles CRUD, sync-preview, push, pull, remove, and auth rejection", async () => {
    const dir = tempDataDir();
    const store = new DecisionHubStore(dir);
    let deviceModel: { name: string; baseUrl: string; modelId: string; apiKey: string } | null = null;
    const audits: string[] = [];
    const endpoints = createDecisionHubEndpoints({
      decisionHub: store,
      isDeviceOnline: (id) => id === "dev-1",
      callDevice: async (_id, action, payload) => {
        if (action === "listSyncDecisionModel") {
          return {
            decisionModel: deviceModel
              ? { name: deviceModel.name, baseUrl: deviceModel.baseUrl, modelId: deviceModel.modelId, apiKeyConfigured: deviceModel.apiKey !== "" }
              : null,
          };
        }
        if (action === "upsertSyncDecisionModel") {
          const prev = deviceModel;
          const p = payload as { name: string; baseUrl: string; modelId: string; apiKey: string };
          deviceModel = { ...p };
          return { action: prev ? "overwritten" : "added" };
        }
        if (action === "exportSyncDecisionModel") {
          if (!deviceModel) throw new Error("decision model is not configured on this device");
          return { ...deviceModel };
        }
        if (action === "removeSyncDecisionModel") {
          const had = deviceModel !== null;
          deviceModel = null;
          return { removed: had };
        }
        throw new Error(`unknown action: ${action}`);
      },
      onAudit: (_actor, action) => audits.push(action),
    });
    const server = await startServer(endpoints);
    const token = createSessionToken("admin").token;
    const headers = { "content-type": "application/json", "x-auth-token": token };
    try {
      const unauth = await fetch(`${server.base}/api/console/decision-hub`);
      assert.equal(unauth.status, 401);

      const addedRes = await fetch(`${server.base}/api/console/decision-hub/profiles`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          profiles: [{ name: "Jev", config: { baseUrl: "https://openrouter.ai/api", modelId: "typesafe/jev-1.14", apiKey: HUB_KEY } }],
        }),
      });
      assert.equal(addedRes.status, 200);
      const added = await addedRes.json() as { profiles: Array<{ id: string }> };
      const profileId = added.profiles[0]!.id;

      const pushRes = await fetch(`${server.base}/api/console/decision-hub/devices/dev-1/push`, {
        method: "POST",
        headers,
        body: JSON.stringify({ profileId }),
      });
      assert.equal(pushRes.status, 200);
      assert.equal((deviceModel as { apiKey?: string } | null)?.apiKey, HUB_KEY);

      const previewRes = await fetch(`${server.base}/api/console/decision-hub/devices/dev-1/sync-preview`, { headers });
      const preview = await previewRes.json() as { supportsSync: boolean; deviceModel: { match: string } };
      assert.equal(preview.supportsSync, true);
      assert.equal(preview.deviceModel.match, "overwrite");

      deviceModel = { name: "Liquid", baseUrl: "https://openrouter.ai/api/v1", modelId: "liquid/d1.2", apiKey: DEVICE_KEY };
      const pullRes = await fetch(`${server.base}/api/console/decision-hub/devices/dev-1/pull`, {
        method: "POST",
        headers,
        body: JSON.stringify({}),
      });
      assert.equal(pullRes.status, 200);
      const pulled = await pullRes.json() as { action: string; profileId: string };
      assert.equal(pulled.action, "added");
      assert.equal(store.getTransfer(pulled.profileId).config.apiKey, DEVICE_KEY);

      const removeRes = await fetch(`${server.base}/api/console/decision-hub/devices/dev-1/remove`, {
        method: "POST",
        headers,
        body: JSON.stringify({}),
      });
      assert.equal(removeRes.status, 200);
      assert.equal(deviceModel, null);
      assert.deepEqual(store.snapshot().deviceProfileIds["dev-1"] ?? [], []);

      const delRes = await fetch(`${server.base}/api/console/decision-hub/profiles/${encodeURIComponent(profileId)}`, {
        method: "DELETE",
        headers,
      });
      assert.equal(delRes.status, 200);
      assert.equal(audits.includes("decisionHubPush"), true);
      assert.equal(audits.includes("decisionHubPull"), true);
      assert.equal(audits.includes("decisionHubRemoveFromDevice"), true);
    } finally {
      await server.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
