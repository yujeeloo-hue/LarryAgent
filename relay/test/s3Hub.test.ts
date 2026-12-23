import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { createSessionToken } from "../src/auth.ts";
import { decryptHubSecret, encryptHubSecret } from "../src/tokenHubCipher.ts";
import { createS3HubEndpoints } from "../src/s3HubEndpoints.ts";
import { normalizeS3HubConfig, S3HubStore, s3MatchKey } from "../src/s3HubStore.ts";

const HUB_SECRET = "hub-secret-access-key-do-not-store-plain";
const DEVICE_SECRET = "device-secret-access-key-do-not-store-plain";

function tempDataDir(): string {
  return mkdtempSync(join(tmpdir(), "jellybot-s3-hub-"));
}

async function startEndpointServer(endpoints: ReturnType<typeof createS3HubEndpoints>): Promise<{
  base: string;
  close: () => Promise<void>;
}> {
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

describe("s3 hub cipher", () => {
  it("round-trips a scoped secret and rejects cross-scope or swapped-id decryption", () => {
    const key = randomBytes(32);
    const sealed = encryptHubSecret(key, "s3-hub", "profile-a", HUB_SECRET);
    assert.equal(decryptHubSecret(key, "s3-hub", "profile-a", sealed.nonce, sealed.cipherText), HUB_SECRET);
    const mcpSealed = encryptHubSecret(key, "mcp-hub", "profile-a", HUB_SECRET);
    assert.throws(() => decryptHubSecret(key, "s3-hub", "profile-a", mcpSealed.nonce, mcpSealed.cipherText));
    assert.throws(() => decryptHubSecret(key, "s3-hub", "profile-b", sealed.nonce, sealed.cipherText));
  });
});

describe("s3 hub config normalization", () => {
  it("trims fields, strips the endpoint scheme, and defaults link mode", () => {
    const config = normalizeS3HubConfig({
      provider: "tencent",
      region: "  ap-guangzhou  ",
      bucket: " relay-bucket ",
      accessKeyId: " AKID ",
      endpoint: "https://cos.ap-guangzhou.myqcloud.com/",
      keyPrefix: "/uploads",
      secretAccessKey: ` ${HUB_SECRET} `,
    });
    assert.deepEqual(config, {
      provider: "tencent",
      region: "ap-guangzhou",
      bucket: "relay-bucket",
      accessKeyId: "AKID",
      urlMode: "presigned",
      enabled: true,
      endpoint: "cos.ap-guangzhou.myqcloud.com",
      keyPrefix: "uploads/",
      secretAccessKey: HUB_SECRET,
    });
  });

  it("rejects unusable settings", () => {
    const base = { provider: "amazon", region: "us-east-1", bucket: "b", accessKeyId: "AKID" };
    assert.throws(() => normalizeS3HubConfig({ ...base, region: " " }), /Region is required/);
    assert.throws(() => normalizeS3HubConfig({ ...base, bucket: "" }), /Bucket is required/);
    assert.throws(() => normalizeS3HubConfig({ ...base, accessKeyId: 7 }), /Access key ID is required/);
    assert.throws(() => normalizeS3HubConfig({ ...base, provider: "oss" }), /Unsupported storage provider/);
    assert.throws(() => normalizeS3HubConfig({ ...base, secretAccessKey: "" }, { requireSecret: true }), /Secret access key is required/);
    assert.throws(() => normalizeS3HubConfig(null), /Storage settings are required/);
  });

  it("matches profiles by provider, region, bucket and endpoint", () => {
    const config = { provider: "amazon" as const, region: "US-East-1", bucket: "Bucket", endpoint: "s3.amazonaws.com" };
    assert.equal(s3MatchKey(config), s3MatchKey({ ...config, region: "us-east-1", bucket: " bucket " }));
    assert.notEqual(s3MatchKey(config), s3MatchKey({ ...config, endpoint: "s3.us-east-1.amazonaws.com" }));
    assert.notEqual(s3MatchKey(config), s3MatchKey({ ...config, endpoint: undefined }));
  });

  it("normalizes Azure Blob Storage configs without a region and scopes match keys by account", () => {
    const config = normalizeS3HubConfig({
      provider: "azure",
      region: "",
      bucket: " images ",
      accessKeyId: " MyStorageAcct ",
      secretAccessKey: ` ${HUB_SECRET} `,
    }, { requireSecret: true });
    assert.deepEqual(config, {
      provider: "azure",
      region: "",
      bucket: "images",
      accessKeyId: "MyStorageAcct",
      urlMode: "presigned",
      enabled: true,
      secretAccessKey: HUB_SECRET,
    });
    assert.notEqual(
      s3MatchKey(config),
      s3MatchKey({ ...config, accessKeyId: "otheracct" }),
    );
    assert.equal(
      s3MatchKey(config),
      s3MatchKey({ ...config, accessKeyId: "mystorageacct" }),
    );
  });

  it("normalizes Google Cloud Storage and Firebase Storage configs including large service account JSON keys", () => {
    const largeSaSecret = JSON.stringify({
      type: "service_account",
      client_email: "sa@my-app.iam.gserviceaccount.com",
      private_key: `${["-----BEGIN", "PRIVATE KEY-----"].join(" ")}\n${"A".repeat(1800)}\n-----END PRIVATE KEY-----\n`,
    });
    const gcs = normalizeS3HubConfig({
      provider: "gcs",
      region: "",
      bucket: "gs://my-gcs-bucket/",
      accessKeyId: "GOOG1EKEY",
      secretAccessKey: largeSaSecret,
    }, { requireSecret: true });
    assert.equal(gcs.provider, "gcs");
    assert.equal(gcs.bucket, "my-gcs-bucket");
    assert.equal(gcs.region, "");

    const firebase = normalizeS3HubConfig({
      provider: "firebase",
      region: "",
      bucket: "gs://my-app.firebasestorage.app/",
      accessKeyId: "sa@my-app.iam.gserviceaccount.com",
      urlMode: "public",
      secretAccessKey: largeSaSecret,
    }, { requireSecret: true });
    assert.equal(firebase.provider, "firebase");
    assert.equal(firebase.bucket, "my-app.firebasestorage.app");
    assert.equal(
      s3MatchKey(firebase),
      s3MatchKey({ ...firebase, region: "us-central1" }),
    );

    const volc = normalizeS3HubConfig({
      provider: "volcengine",
      region: "cn-beijing",
      bucket: "my-tos-bucket",
      accessKeyId: "AKLTEXAMPLE",
      secretAccessKey: HUB_SECRET,
    }, { requireSecret: true });
    assert.equal(volc.provider, "volcengine");
    assert.equal(volc.region, "cn-beijing");
    assert.throws(
      () => normalizeS3HubConfig({ ...volc, region: "" }, { requireSecret: true }),
      /Region is required/,
    );
  });
});

describe("s3 hub store", () => {
  it("keeps the secret access key out of the database file and the snapshot", () => {
    const dir = tempDataDir();
    const store = new S3HubStore(dir);
    try {
      assert.equal(store.available, true);
      if (process.platform !== "win32") {
        assert.equal(statSync(join(dir, "s3-hub.key")).mode & 0o777, 0o600);
      }
      const snapshot = store.addProfiles([{
        name: "Hub Attachments",
        config: {
          provider: "amazon",
          region: "us-east-1",
          bucket: "hub-bucket",
          accessKeyId: "AKIDHUB",
          keyPrefix: "attachments/",
          urlMode: "presigned",
          enabled: true,
          secretAccessKey: HUB_SECRET,
        },
      }]);
      assert.equal(snapshot.profiles.length, 1);
      const profile = snapshot.profiles[0]!;
      assert.deepEqual(profile.config, {
        provider: "amazon",
        region: "us-east-1",
        bucket: "hub-bucket",
        accessKeyId: "AKIDHUB",
        keyPrefix: "attachments/",
        urlMode: "presigned",
        enabled: true,
      });
      assert.equal(profile.secretConfigured, true);
      assert.equal(JSON.stringify(snapshot).includes(HUB_SECRET), false);
      assert.equal(readFileSync(store.dbPath).includes(HUB_SECRET), false);
      assert.equal(store.getTransfer(profile.id).config.secretAccessKey, HUB_SECRET);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps names unique, keeps the stored secret on a blank update, and upserts by match", () => {
    const dir = tempDataDir();
    const store = new S3HubStore(dir);
    try {
      const base = {
        provider: "amazon" as const,
        region: "us-east-1",
        bucket: "bucket-a",
        accessKeyId: "AKID",
        urlMode: "presigned" as const,
        enabled: true,
        secretAccessKey: HUB_SECRET,
      };
      const first = store.addProfiles([{ name: "Shared", config: base }]);
      const id = first.profiles[0]!.id;
      const second = store.addProfiles([{ name: " shared ", config: { ...base, bucket: "bucket-b" } }]);
      assert.deepEqual(second.profiles.map((p) => p.name), ["Shared", "shared (2)"]);

      const patched = store.updateProfile(id, {
        name: "Renamed",
        config: { ...base, bucket: "bucket-a", secretAccessKey: "" },
      });
      assert.equal(patched.profiles[0]!.name, "Renamed");
      assert.equal(patched.profiles[0]!.secretConfigured, true);
      assert.equal(store.getTransfer(id).config.secretAccessKey, HUB_SECRET);

      const overwritten = store.upsertByMatch({ name: "From Device", config: { ...base, secretAccessKey: DEVICE_SECRET } });
      assert.equal(overwritten.action, "overwritten");
      assert.equal(overwritten.profileId, id);
      assert.equal(store.getTransfer(id).config.secretAccessKey, DEVICE_SECRET);
      assert.equal(overwritten.snapshot.profiles[0]!.name, "From Device");

      const added = store.upsertByMatch({ name: "Other Endpoint", config: { ...base, endpoint: "s3.us-east-1.amazonaws.com" } });
      assert.equal(added.action, "added");
      assert.equal(added.snapshot.profiles.length, 3);

      assert.throws(() => store.updateProfile("nope", { name: "x" }), /Profile not found/);
      assert.throws(() => store.removeProfile("nope"), /Profile not found/);
      store.removeProfile(id);
      assert.equal(store.snapshot().profiles.length, 2);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("associates devices and survives restart", () => {
    const dir = tempDataDir();
    const first = new S3HubStore(dir);
    const created = first.addProfiles([{
      name: "Keep",
      config: {
        provider: "tencent", region: "ap-guangzhou", bucket: "keep", accessKeyId: "AKID",
        urlMode: "public", enabled: false, secretAccessKey: HUB_SECRET,
      },
    }]);
    const id = created.profiles[0]!.id;
    first.assignProfile("dev-1", id);
    first.close();
    const second = new S3HubStore(dir);
    try {
      const restored = second.snapshot();
      assert.deepEqual(restored.deviceProfileIds["dev-1"], [id]);
      assert.equal(restored.profiles[0]!.config.enabled, false);
      assert.equal(second.getTransfer(id).config.secretAccessKey, HUB_SECRET);
      second.unassignProfile("dev-1", id);
      assert.deepEqual(second.snapshot().deviceProfileIds, {});
    } finally {
      second.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("s3 hub endpoints", () => {
  it("requires a session token and never echoes the secret", async () => {
    const dir = tempDataDir();
    const store = new S3HubStore(dir);
    store.addProfiles([{
      name: "Hub Attachments",
      config: {
        provider: "amazon", region: "us-east-1", bucket: "hub-bucket", accessKeyId: "AKIDHUB",
        urlMode: "presigned", enabled: true, secretAccessKey: HUB_SECRET,
      },
    }]);
    const { base, close } = await startEndpointServer(createS3HubEndpoints({ s3Hub: store }));
    try {
      const anon = await fetch(`${base}/api/console/s3-hub`);
      assert.equal(anon.status, 401);
      const headers = { "content-type": "application/json", "x-auth-token": createSessionToken("tester").token };
      const snapshot = await (await fetch(`${base}/api/console/s3-hub`, { headers })).text();
      assert.equal(snapshot.includes(HUB_SECRET), false);
      assert.equal(snapshot.includes("secretConfigured"), true);
    } finally {
      await close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("adds, patches with a blank-to-keep secret, and deletes profiles", async () => {
    const dir = tempDataDir();
    const store = new S3HubStore(dir);
    const audits: Array<[string, string, string | undefined]> = [];
    const { base, close } = await startEndpointServer(createS3HubEndpoints({
      s3Hub: store,
      onAudit: (actor, action, detail) => { audits.push([actor, action, detail]); },
    }));
    const headers = { "content-type": "application/json", "x-auth-token": createSessionToken("tester").token };
    try {
      const createdText = await (await fetch(`${base}/api/console/s3-hub/profiles`, {
        method: "POST", headers,
        body: JSON.stringify({
          profiles: [{
            name: "Hub Attachments",
            config: {
              provider: "amazon", region: "us-east-1", bucket: "hub-bucket", accessKeyId: "AKIDHUB",
              keyPrefix: "attachments/", urlMode: "presigned", enabled: true, secretAccessKey: HUB_SECRET,
            },
          }],
        }),
      })).text();
      assert.equal(createdText.includes(HUB_SECRET), false);
      const id = (JSON.parse(createdText) as { profiles: Array<{ id: string }> }).profiles[0]!.id;

      const patched = await (await fetch(`${base}/api/console/s3-hub/profiles/${id}`, {
        method: "PATCH", headers,
        body: JSON.stringify({
          config: {
            provider: "amazon", region: "us-east-1", bucket: "hub-bucket-v2", accessKeyId: "AKIDHUB",
            urlMode: "public", enabled: false, secretAccessKey: "",
          },
        }),
      })).json() as { profiles: Array<{ config: { bucket: string; urlMode: string; enabled: boolean }; secretConfigured: boolean }> };
      assert.equal(patched.profiles[0]!.config.bucket, "hub-bucket-v2");
      assert.equal(patched.profiles[0]!.config.urlMode, "public");
      assert.equal(patched.profiles[0]!.config.enabled, false);
      assert.equal(patched.profiles[0]!.secretConfigured, true);
      assert.equal(store.getTransfer(id).config.secretAccessKey, HUB_SECRET);

      const missingSecret = await fetch(`${base}/api/console/s3-hub/profiles`, {
        method: "POST", headers,
        body: JSON.stringify({
          profiles: [{
            name: "No Secret",
            config: { provider: "amazon", region: "us-east-1", bucket: "b", accessKeyId: "AKID", secretAccessKey: "" },
          }],
        }),
      });
      assert.equal(missingSecret.status, 400);

      const invalid = await fetch(`${base}/api/console/s3-hub/profiles`, {
        method: "POST", headers,
        body: JSON.stringify({ profiles: [{ name: "Bad", config: { provider: "amazon", region: "", bucket: "b", accessKeyId: "AKID", secretAccessKey: "x" } }] }),
      });
      assert.equal(invalid.status, 400);

      const emptyPatch = await fetch(`${base}/api/console/s3-hub/profiles/${id}`, {
        method: "PATCH", headers, body: JSON.stringify({}),
      });
      assert.equal(emptyPatch.status, 400);

      const missing = await fetch(`${base}/api/console/s3-hub/profiles/nope`, { method: "DELETE", headers });
      assert.equal(missing.status, 404);

      const deleted = await fetch(`${base}/api/console/s3-hub/profiles/${id}`, { method: "DELETE", headers });
      assert.equal(deleted.status, 200);
      assert.equal(store.snapshot().profiles.length, 0);
      assert.equal(JSON.stringify(audits).includes(HUB_SECRET), false);
    } finally {
      await close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("previews, pulls, pushes and removes device storage settings", async () => {
    const dir = tempDataDir();
    const store = new S3HubStore(dir);
    type DeviceStorage = Record<string, unknown>;
    let deviceStorage: DeviceStorage | null = {
      provider: "amazon",
      region: "us-east-1",
      bucket: "device-bucket",
      accessKeyId: "AKIADEVICE",
      keyPrefix: "attachments/",
      urlMode: "presigned",
      enabled: true,
      secretAccessKey: DEVICE_SECRET,
    };
    const calls: Array<[string, Record<string, unknown>]> = [];
    let online = true;
    const { base, close } = await startEndpointServer(createS3HubEndpoints({
      s3Hub: store,
      isDeviceOnline: () => online,
      callDevice: async (_deviceId, action, payload) => {
        const body = (payload ?? {}) as Record<string, unknown>;
        calls.push([action, body]);
        if (action === "listSyncObjectStorage") {
          if (!deviceStorage) return { objectStorage: null };
          const { secretAccessKey, ...rest } = deviceStorage;
          return { objectStorage: { ...rest, secretConfigured: typeof secretAccessKey === "string" && secretAccessKey !== "" } };
        }
        if (action === "exportSyncObjectStorage") {
          if (!deviceStorage) throw new Error("object storage is not configured on this device");
          return deviceStorage;
        }
        if (action === "upsertSyncObjectStorage") {
          const result = { action: deviceStorage ? "overwritten" : "added" };
          deviceStorage = { ...body };
          return result;
        }
        if (action === "removeSyncObjectStorage") {
          const removed = deviceStorage !== null;
          deviceStorage = null;
          return { removed };
        }
        throw new Error(`unknown action: ${action}`);
      },
    }));
    const created = store.addProfiles([{
      name: "Hub Attachments",
      config: {
        provider: "amazon", region: "us-east-1", bucket: "hub-bucket", accessKeyId: "AKIDHUB",
        urlMode: "presigned", enabled: true, secretAccessKey: HUB_SECRET,
      },
    }]);
    const hubId = created.profiles[0]!.id;
    const headers = { "content-type": "application/json", "x-auth-token": createSessionToken("tester").token };
    try {
      const preview = await (await fetch(`${base}/api/console/s3-hub/devices/dev-1/sync-preview`, { headers })).json() as {
        deviceOnline: boolean;
        supportsSync: boolean;
        hubProfiles: Array<{ id: string; match: string }>;
        deviceStorage: { bucket: string; match: string; secretConfigured: boolean; secretAccessKey?: string } | null;
      };
      assert.equal(preview.deviceOnline, true);
      assert.equal(preview.supportsSync, true);
      assert.equal(preview.hubProfiles[0]!.match, "add");
      assert.equal(preview.deviceStorage?.bucket, "device-bucket");
      assert.equal(preview.deviceStorage?.match, "add");
      assert.equal(preview.deviceStorage?.secretConfigured, true);
      assert.equal(preview.deviceStorage?.secretAccessKey, undefined);

      const pulledText = await (await fetch(`${base}/api/console/s3-hub/devices/dev-1/pull`, {
        method: "POST", headers, body: JSON.stringify({ name: "Device Bucket" }),
      })).text();
      assert.equal(pulledText.includes(DEVICE_SECRET), false);
      const pulled = JSON.parse(pulledText) as { action: string; profileId: string; snapshot: { profiles: Array<{ name: string }> } };
      assert.equal(pulled.action, "added");
      assert.equal(pulled.snapshot.profiles.length, 2);
      assert.equal(store.getTransfer(pulled.profileId).config.secretAccessKey, DEVICE_SECRET);
      assert.deepEqual(pulled.snapshot.profiles.map((p) => p.name), ["Hub Attachments", "Device Bucket"]);

      const pushedText = await (await fetch(`${base}/api/console/s3-hub/devices/dev-1/push`, {
        method: "POST", headers, body: JSON.stringify({ profileId: hubId }),
      })).text();
      assert.equal(pushedText.includes(HUB_SECRET), false);
      const pushed = JSON.parse(pushedText) as { action: string; profileId: string; snapshot: { deviceProfileIds: Record<string, string[]> } };
      assert.equal(pushed.action, "overwritten");
      assert.deepEqual(pushed.snapshot.deviceProfileIds["dev-1"], [hubId]);
      assert.equal(deviceStorage?.bucket, "hub-bucket");
      assert.equal(deviceStorage?.secretAccessKey, HUB_SECRET);

      const afterPush = await (await fetch(`${base}/api/console/s3-hub/devices/dev-1/sync-preview`, { headers })).json() as {
        hubProfiles: Array<{ id: string; match: string }>;
        deviceStorage: { bucket: string; match: string } | null;
      };
      assert.equal(afterPush.hubProfiles.find((p) => p.id === hubId)?.match, "overwrite");
      assert.equal(afterPush.deviceStorage?.match, "overwrite");

      const pulledAgain = await (await fetch(`${base}/api/console/s3-hub/devices/dev-1/pull`, {
        method: "POST", headers, body: JSON.stringify({}),
      })).json() as { action: string; profileId: string; snapshot: { profiles: unknown[] } };
      assert.equal(pulledAgain.action, "overwritten");
      assert.equal(pulledAgain.profileId, hubId);
      assert.equal(pulledAgain.snapshot.profiles.length, 2);

      const removed = await (await fetch(`${base}/api/console/s3-hub/devices/dev-1/remove`, {
        method: "POST", headers, body: JSON.stringify({}),
      })).json() as { removed: boolean; snapshot: { deviceProfileIds: Record<string, string[]> } };
      assert.equal(removed.removed, true);
      assert.equal(deviceStorage, null);
      assert.deepEqual(removed.snapshot.deviceProfileIds, {});

      const removedAgain = await (await fetch(`${base}/api/console/s3-hub/devices/dev-1/remove`, {
        method: "POST", headers, body: JSON.stringify({}),
      })).json() as { removed: boolean };
      assert.equal(removedAgain.removed, false);

      const missingProfile = await fetch(`${base}/api/console/s3-hub/devices/dev-1/push`, {
        method: "POST", headers, body: JSON.stringify({ profileId: "nope" }),
      });
      assert.equal(missingProfile.status, 404);
      const noProfile = await fetch(`${base}/api/console/s3-hub/devices/dev-1/push`, {
        method: "POST", headers, body: JSON.stringify({}),
      });
      assert.equal(noProfile.status, 400);

      online = false;
      const offline = await fetch(`${base}/api/console/s3-hub/devices/dev-1/push`, {
        method: "POST", headers, body: JSON.stringify({ profileId: hubId }),
      });
      assert.equal(offline.status, 409);
      const offlinePreview = await (await fetch(`${base}/api/console/s3-hub/devices/dev-1/sync-preview`, { headers })).json() as {
        deviceOnline: boolean; supportsSync: boolean; deviceStorage: unknown;
      };
      assert.equal(offlinePreview.deviceOnline, false);
      assert.equal(offlinePreview.supportsSync, false);
      assert.equal(offlinePreview.deviceStorage, null);
    } finally {
      await close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports device_update_required for legacy devices and for unconfigured storage", async () => {
    const dir = tempDataDir();
    const store = new S3HubStore(dir);
    const created = store.addProfiles([{
      name: "Legacy Target",
      config: {
        provider: "amazon", region: "us-east-1", bucket: "legacy", accessKeyId: "AKID",
        urlMode: "presigned", enabled: true, secretAccessKey: HUB_SECRET,
      },
    }]);
    const hubId = created.profiles[0]!.id;
    const legacy = await startEndpointServer(createS3HubEndpoints({
      s3Hub: store,
      isDeviceOnline: () => true,
      callDevice: async (_deviceId, action) => {
        throw new Error(`unknown action: ${action}`);
      },
    }));
    const unconfigured = await startEndpointServer(createS3HubEndpoints({
      s3Hub: store,
      isDeviceOnline: () => true,
      callDevice: async (_deviceId, action) => {
        if (action === "listSyncObjectStorage") return { objectStorage: null };
        if (action === "exportSyncObjectStorage") throw new Error("object storage is not configured on this device");
        throw new Error(`unexpected action: ${action}`);
      },
    }));
    const headers = { "content-type": "application/json", "x-auth-token": createSessionToken("tester").token };
    try {
      const preview = await (await fetch(`${legacy.base}/api/console/s3-hub/devices/dev-1/sync-preview`, { headers })).json() as { supportsSync: boolean };
      assert.equal(preview.supportsSync, false);

      const push = await fetch(`${legacy.base}/api/console/s3-hub/devices/dev-1/push`, {
        method: "POST", headers, body: JSON.stringify({ profileId: hubId }),
      });
      assert.equal(push.status, 409);
      assert.equal(((await push.json()) as { error: string }).error, "device_update_required");

      const pull = await fetch(`${unconfigured.base}/api/console/s3-hub/devices/dev-1/pull`, {
        method: "POST", headers, body: JSON.stringify({}),
      });
      assert.equal(pull.status, 409);
      assert.equal(((await pull.json()) as { error: string }).error, "device_storage_not_configured");

      const emptyPreview = await (await fetch(`${unconfigured.base}/api/console/s3-hub/devices/dev-1/sync-preview`, { headers })).json() as {
        supportsSync: boolean; deviceStorage: unknown;
      };
      assert.equal(emptyPreview.supportsSync, true);
      assert.equal(emptyPreview.deviceStorage, null);
    } finally {
      await legacy.close();
      await unconfigured.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
