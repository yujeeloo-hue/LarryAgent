import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  configureCredentialCipherForTests,
  configureCredentialsRoot,
  hasApiKeyInStore,
  writeApiKeyToStore,
} from "../llm/credentials.js";
import { configureSettingsRoot } from "../settings/settingsRoot.js";
import { writeWorkspaceSettings } from "../settings/writeWorkspaceSettings.js";
import { readWorkspaceSettings } from "../settings/readWorkspaceSettings.js";
import { OBJECT_STORAGE_CREDENTIAL_ID } from "../settings/types.js";
import {
  exportSyncObjectStorage,
  listSyncObjectStorage,
  removeSyncObjectStorage,
  upsertSyncObjectStorage,
} from "./objectStorageSync.js";

const SECRET = "device-secret-access-key";

describe("objectStorageSync", () => {
  let root = "";

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "object-storage-sync-"));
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

  it("reports nothing when the device has no storage settings", async () => {
    assert.equal(await listSyncObjectStorage(root), null);
    assert.equal(await exportSyncObjectStorage(root), null);
    assert.deepEqual(await removeSyncObjectStorage(root), { removed: false });
  });

  it("lists settings without the secret and exports the full transfer", async () => {
    await writeWorkspaceSettings(root, {
      providers: [{ id: "p1", name: "Local", baseUrl: "http://127.0.0.1:9/v1", modelId: "local" }],
      activeProviderId: "p1",
      objectStorage: {
        provider: "amazon",
        region: "us-east-1",
        bucket: "device-bucket",
        accessKeyId: "AKIADEVICE",
        keyPrefix: "attachments/",
        urlMode: "presigned",
        enabled: true,
      },
    });
    await writeApiKeyToStore(SECRET, OBJECT_STORAGE_CREDENTIAL_ID);

    const listed = await listSyncObjectStorage(root);
    assert.equal(listed?.bucket, "device-bucket");
    assert.equal(listed?.secretConfigured, true);
    assert.equal("secretAccessKey" in (listed as object), false);
    assert.equal(JSON.stringify(listed).includes(SECRET), false);

    const exported = await exportSyncObjectStorage(root);
    assert.equal(exported?.secretAccessKey, SECRET);
    assert.equal(exported?.accessKeyId, "AKIADEVICE");
    assert.equal(exported?.keyPrefix, "attachments/");
  });

  it("reports a missing secret instead of pretending it is configured", async () => {
    await upsertSyncObjectStorage(root, {
      provider: "tencent",
      region: "ap-guangzhou",
      bucket: "cos-bucket",
      accessKeyId: "AKID",
      urlMode: "public",
      enabled: true,
      secretAccessKey: "",
    });
    const listed = await listSyncObjectStorage(root);
    assert.equal(listed?.secretConfigured, false);
    assert.equal((await exportSyncObjectStorage(root))?.secretAccessKey, "");
  });

  it("receives settings from the Relay and normalizes them", async () => {
    const added = await upsertSyncObjectStorage(root, {
      provider: "tencent",
      region: " ap-guangzhou ",
      bucket: " relay-bucket ",
      accessKeyId: " AKIDRELAY ",
      endpoint: "https://cos.ap-guangzhou.myqcloud.com/",
      keyPrefix: "/uploads",
      urlMode: "public",
      enabled: false,
      secretAccessKey: ` ${SECRET} `,
    });
    assert.deepEqual(added, { action: "added" });

    const listed = await listSyncObjectStorage(root);
    assert.deepEqual(listed, {
      provider: "tencent",
      region: "ap-guangzhou",
      bucket: "relay-bucket",
      accessKeyId: "AKIDRELAY",
      endpoint: "cos.ap-guangzhou.myqcloud.com",
      keyPrefix: "uploads/",
      urlMode: "public",
      enabled: false,
      secretConfigured: true,
    });
    assert.equal(await hasApiKeyInStore(OBJECT_STORAGE_CREDENTIAL_ID), true);
    assert.equal((await exportSyncObjectStorage(root))?.secretAccessKey, SECRET);

    const overwritten = await upsertSyncObjectStorage(root, {
      provider: "amazon",
      region: "us-west-2",
      bucket: "second-bucket",
      accessKeyId: "AKIASECOND",
      urlMode: "presigned",
      enabled: true,
      secretAccessKey: "second-secret",
    });
    assert.deepEqual(overwritten, { action: "overwritten" });
    const settings = await readWorkspaceSettings(root);
    assert.equal(settings?.objectStorage?.bucket, "second-bucket");
    assert.equal(settings?.objectStorage?.endpoint, undefined);
    assert.equal((await exportSyncObjectStorage(root))?.secretAccessKey, "second-secret");
  });

  it("keeps the stored secret when a transfer carries a blank one", async () => {
    await upsertSyncObjectStorage(root, {
      provider: "amazon",
      region: "us-east-1",
      bucket: "bucket-a",
      accessKeyId: "AKID",
      urlMode: "presigned",
      enabled: true,
      secretAccessKey: SECRET,
    });
    await upsertSyncObjectStorage(root, {
      provider: "amazon",
      region: "us-east-1",
      bucket: "bucket-a",
      accessKeyId: "AKID",
      keyPrefix: "new/",
      urlMode: "presigned",
      enabled: true,
      secretAccessKey: "",
    });
    const exported = await exportSyncObjectStorage(root);
    assert.equal(exported?.secretAccessKey, SECRET);
    assert.equal(exported?.keyPrefix, "new/");
  });

  it("rejects incomplete transfers", async () => {
    await assert.rejects(
      upsertSyncObjectStorage(root, {
        provider: "amazon",
        region: "",
        bucket: "bucket-a",
        accessKeyId: "AKID",
        urlMode: "presigned",
        enabled: true,
        secretAccessKey: SECRET,
      }),
      /Region, bucket and access key ID are required/,
    );
    assert.equal(await listSyncObjectStorage(root), null);
  });

  it("removes local settings together with the stored secret", async () => {
    await upsertSyncObjectStorage(root, {
      provider: "amazon",
      region: "us-east-1",
      bucket: "bucket-a",
      accessKeyId: "AKID",
      urlMode: "presigned",
      enabled: true,
      secretAccessKey: SECRET,
    });
    assert.deepEqual(await removeSyncObjectStorage(root), { removed: true });
    assert.equal(await listSyncObjectStorage(root), null);
    assert.equal(await hasApiKeyInStore(OBJECT_STORAGE_CREDENTIAL_ID), false);
    assert.equal((await readWorkspaceSettings(root))?.objectStorage, null);
  });

  it("syncs Azure Blob Storage configs without requiring a region", async () => {
    const added = await upsertSyncObjectStorage(root, {
      provider: "azure",
      region: "",
      bucket: "images",
      accessKeyId: "mystorageacct",
      keyPrefix: "attachments",
      urlMode: "presigned",
      enabled: true,
      secretAccessKey: SECRET,
    });
    assert.deepEqual(added, { action: "added" });

    const listed = await listSyncObjectStorage(root);
    assert.deepEqual(listed, {
      provider: "azure",
      region: "",
      bucket: "images",
      accessKeyId: "mystorageacct",
      keyPrefix: "attachments/",
      urlMode: "presigned",
      enabled: true,
      secretConfigured: true,
    });
    assert.equal((await exportSyncObjectStorage(root))?.secretAccessKey, SECRET);
  });

  it("syncs Google Cloud Storage and Firebase Storage configs without requiring a region", async () => {
    const added = await upsertSyncObjectStorage(root, {
      provider: "firebase",
      region: "",
      bucket: "gs://my-app.firebasestorage.app",
      accessKeyId: "sa@my-app.iam.gserviceaccount.com",
      urlMode: "public",
      enabled: true,
      secretAccessKey: SECRET,
    });
    assert.deepEqual(added, { action: "added" });
    assert.deepEqual(await listSyncObjectStorage(root), {
      provider: "firebase",
      region: "",
      bucket: "my-app.firebasestorage.app",
      accessKeyId: "sa@my-app.iam.gserviceaccount.com",
      urlMode: "public",
      enabled: true,
      secretConfigured: true,
    });

    const overwritten = await upsertSyncObjectStorage(root, {
      provider: "gcs",
      region: "",
      bucket: "my-gcs-bucket",
      accessKeyId: "GOOG1EKEY",
      urlMode: "presigned",
      enabled: true,
      secretAccessKey: SECRET,
    });
    assert.deepEqual(overwritten, { action: "overwritten" });
    assert.equal((await listSyncObjectStorage(root))?.provider, "gcs");

    const volc = await upsertSyncObjectStorage(root, {
      provider: "volcengine",
      region: "cn-beijing",
      bucket: "my-tos-bucket",
      accessKeyId: "AKLTEXAMPLE",
      urlMode: "presigned",
      enabled: true,
      secretAccessKey: SECRET,
    });
    assert.deepEqual(volc, { action: "overwritten" });
    assert.equal((await listSyncObjectStorage(root))?.provider, "volcengine");
  });
});
