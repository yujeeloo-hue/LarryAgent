import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { createSessionToken } from "../src/auth.ts";
import { createImageGenHubEndpoints } from "../src/imageGenHubEndpoints.ts";
import { ImageGenHubStore } from "../src/imageGenHubStore.ts";

const HUB_KEY = "sk-hub-imagegen-secret-do-not-leak";
const DEVICE_KEY = "gm-device-imagegen-secret-do-not-leak";

function tempDataDir(): string {
  return mkdtempSync(join(tmpdir(), "jellybot-imagegen-hub-"));
}

async function startServer(endpoints: ReturnType<typeof createImageGenHubEndpoints>) {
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

describe("image gen hub store and endpoints", () => {
  it("encrypts apiKey at rest, stores protocol/watermark/imageInput options, and retains multiple device assignments", () => {
    const dir = tempDataDir();
    const store = new ImageGenHubStore(dir);
    try {
      const snap = store.addProfiles([
        {
          name: "CogView",
          config: {
            baseUrl: "https://open.bigmodel.cn/api/paas/v4/",
            modelId: "cogview-4-250304",
            apiKey: HUB_KEY,
            apiProtocol: "openai_images",
            rawEndpoint: false,
            watermark: false,
            imageInput: "url",
          },
        },
        {
          name: "Local Flux",
          config: {
            baseUrl: "http://127.0.0.1:7860/v1/",
            modelId: "flux",
            apiKey: "",
            rawEndpoint: true,
          },
        },
      ]);
      assert.equal(snap.profiles.length, 2);
      assert.equal(snap.profiles[0]!.config.apiProtocol, "openai_images");
      assert.equal(snap.profiles[0]!.config.watermark, false);
      assert.equal(snap.profiles[0]!.config.imageInput, "url");
      assert.equal(snap.profiles[1]!.config.baseUrl, "http://127.0.0.1:7860/v1/");
      assert.equal(JSON.stringify(snap).includes(HUB_KEY), false);
      assert.equal(readFileSync(store.dbPath).includes(HUB_KEY), false);

      store.assignProfile("dev-1", snap.profiles[0]!.id);
      const both = store.assignProfile("dev-1", snap.profiles[1]!.id);
      assert.equal(both.deviceProfileIds["dev-1"]?.length, 2);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles sync-preview, push with setActive, pull, set-active, and remove", async () => {
    const dir = tempDataDir();
    const store = new ImageGenHubStore(dir);
    type Entry = {
      id: string;
      name: string;
      baseUrl: string;
      modelId: string;
      apiKey: string;
      apiProtocol?: "auto" | "openai_images" | "gemini";
      rawEndpoint: boolean;
      watermark?: boolean;
      imageInput?: "base64" | "url";
    };
    let entries: Entry[] = [
      {
        id: "img-dev-1",
        name: "Gemini Image",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        modelId: "gemini-2.5-flash-image",
        apiKey: DEVICE_KEY,
        apiProtocol: "gemini",
        rawEndpoint: false,
      },
    ];
    let activeProviderId = "img-dev-1";
    let seq = 2;
    const endpoints = createImageGenHubEndpoints({
      imageGenHub: store,
      isDeviceOnline: (id) => id === "dev-1",
      callDevice: async (_id, action, payload) => {
        if (action === "listSyncImageGenProviders") {
          return {
            activeProviderId,
            providers: entries.map(({ apiKey, ...rest }) => ({
              ...rest,
              active: rest.id === activeProviderId,
              apiKeyConfigured: apiKey !== "",
            })),
          };
        }
        if (action === "upsertSyncImageGenProvider") {
          const p = payload as Omit<Entry, "id"> & { setActive?: boolean };
          const id = `img-dev-${seq++}`;
          const { setActive, ...rest } = p;
          entries.push({ id, ...rest });
          if (setActive || !activeProviderId) activeProviderId = id;
          return { id, action: "added", activeProviderId };
        }
        if (action === "exportSyncImageGenProvider") {
          const { providerId } = payload as { providerId: string };
          const found = entries.find((item) => item.id === providerId);
          if (!found) throw new Error("Image generation provider not found.");
          return { ...found };
        }
        if (action === "setActiveSyncImageGenProvider") {
          const { providerId } = payload as { providerId: string };
          activeProviderId = providerId;
          return { activeProviderId };
        }
        if (action === "removeSyncImageGenProvider") {
          const { providerId } = payload as { providerId: string };
          const before = entries.length;
          entries = entries.filter((item) => item.id !== providerId);
          if (activeProviderId === providerId) activeProviderId = entries[0]?.id ?? "";
          return { removed: entries.length < before, id: providerId };
        }
        throw new Error(`unknown action: ${action}`);
      },
    });
    const server = await startServer(endpoints);
    const headers = { "content-type": "application/json", "x-auth-token": createSessionToken("admin").token };
    try {
      const addRes = await fetch(`${server.base}/api/console/image-gen-hub/profiles`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          profiles: [{
            name: "CogView",
            config: {
              baseUrl: "https://open.bigmodel.cn/api/paas/v4",
              modelId: "cogview-4-250304",
              apiKey: HUB_KEY,
              apiProtocol: "openai_images",
              rawEndpoint: false,
              watermark: false,
              imageInput: "base64",
            },
          }],
        }),
      });
      const added = await addRes.json() as { profiles: Array<{ id: string }> };
      const cogviewId = added.profiles[0]!.id;

      const pushRes = await fetch(`${server.base}/api/console/image-gen-hub/devices/dev-1/push`, {
        method: "POST",
        headers,
        body: JSON.stringify({ profileId: cogviewId, setActive: true }),
      });
      assert.equal(pushRes.status, 200);
      const pushed = await pushRes.json() as { deviceProviderId: string; activeProviderId: string };
      assert.equal(pushed.activeProviderId, pushed.deviceProviderId);

      const activeRes = await fetch(`${server.base}/api/console/image-gen-hub/devices/dev-1/set-active`, {
        method: "POST",
        headers,
        body: JSON.stringify({ deviceProviderId: "img-dev-1" }),
      });
      assert.equal(activeRes.status, 200);
      assert.equal(activeProviderId, "img-dev-1");

      const pullRes = await fetch(`${server.base}/api/console/image-gen-hub/devices/dev-1/pull`, {
        method: "POST",
        headers,
        body: JSON.stringify({ providerId: "img-dev-1" }),
      });
      assert.equal(pullRes.status, 200);
      const pulled = await pullRes.json() as { action: string; profileId: string };
      assert.equal(pulled.action, "added");
      assert.equal(store.getTransfer(pulled.profileId).config.apiKey, DEVICE_KEY);
      assert.equal(store.getTransfer(pulled.profileId).config.apiProtocol, "gemini");

      const removeRes = await fetch(`${server.base}/api/console/image-gen-hub/devices/dev-1/remove`, {
        method: "POST",
        headers,
        body: JSON.stringify({ deviceProviderId: pushed.deviceProviderId }),
      });
      assert.equal(removeRes.status, 200);
      assert.deepEqual(store.snapshot().deviceProfileIds["dev-1"], [pulled.profileId]);
    } finally {
      await server.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
