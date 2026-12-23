import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { readWorkspaceSettings } from "./readWorkspaceSettings.js";
import {
  normalizeObjectStorageConfig,
  resolveActiveObjectStorage,
  resolveObjectStorageConfig,
  withSettingsDefaults,
} from "./types.js";
import {
  writeWorkspaceSettingsUnlocked,
} from "./writeWorkspaceSettings.js";

const BASE_SETTINGS: {
  providers: Array<{
    id: string;
    name: string;
    baseUrl: string;
    modelId: string;
  }>;
  activeProviderId: string;
} = {
  providers: [
    {
      id: "default",
      name: "Default",
      baseUrl: "https://api.openai.com/v1",
      modelId: "gpt-4o-mini",
    },
  ],
  activeProviderId: "default",
};

describe("objectStorage settings round trip", () => {
  it("writes and reads a full tencent COS config", async () => {
    const root = mkdtempSync(join(tmpdir(), "objstorage-roundtrip-"));
    const written = await writeWorkspaceSettingsUnlocked(root, {
      ...BASE_SETTINGS,
      objectStorage: {
        provider: "tencent",
        region: "ap-guangzhou",
        bucket: "mybucket-1250000000",
        accessKeyId: "AKIDEXAMPLE",
        endpoint: "cdn.example.com",
        keyPrefix: "jellybot",
        urlMode: "public",
        enabled: true,
      },
    });
    assert.equal(written.objectStorage?.provider, "tencent");

    const read = await readWorkspaceSettings(root);
    const config = read?.objectStorage;
    assert.equal(config?.provider, "tencent");
    assert.equal(config?.region, "ap-guangzhou");
    assert.equal(config?.bucket, "mybucket-1250000000");
    assert.equal(config?.accessKeyId, "AKIDEXAMPLE");
    assert.equal(config?.endpoint, "cdn.example.com");
    assert.equal(config?.keyPrefix, "jellybot/");
    assert.equal(config?.urlMode, "public");
    assert.equal(config?.enabled, true);
  });

  it("clears objectStorage via null patch and never stores a secret", async () => {
    const root = mkdtempSync(join(tmpdir(), "objstorage-clear-"));
    await writeWorkspaceSettingsUnlocked(root, {
      ...BASE_SETTINGS,
      objectStorage: {
        provider: "amazon",
        region: "us-east-1",
        bucket: "my-bucket",
        accessKeyId: "AKIDEXAMPLE",
      },
    });
    const cleared = await writeWorkspaceSettingsUnlocked(root, {
      ...BASE_SETTINGS,
      objectStorage: null,
    });
    assert.equal(cleared.objectStorage, null);

    const raw = readFileSync(
      join(root, "settings.json"),
      "utf8",
    );
    assert.ok(!raw.includes("secretAccessKey"), "secret must not be persisted");
    assert.ok(!raw.includes("object-storage"), "credential id must not be persisted");
  });

  it("withSettingsDefaults normalizes defaults (urlMode/enabled/prefix)", () => {
    const resolved = withSettingsDefaults({
      ...BASE_SETTINGS,
      objectStorage: {
        provider: "amazon",
        region: "us-east-1",
        bucket: "my-bucket",
        accessKeyId: "AKIDEXAMPLE",
      },
    });
    assert.equal(resolved.objectStorage?.urlMode, "presigned");
    assert.equal(resolved.objectStorage?.enabled, true);
    assert.equal(resolved.objectStorage?.keyPrefix, undefined);
  });

  it("resolveActiveObjectStorage returns null when disabled or unset", () => {
    const disabled = withSettingsDefaults({
      ...BASE_SETTINGS,
      objectStorage: {
        provider: "amazon",
        region: "us-east-1",
        bucket: "my-bucket",
        accessKeyId: "AKIDEXAMPLE",
        enabled: false,
      },
    });
    assert.equal(resolveActiveObjectStorage(disabled), null);
    assert.equal(resolveObjectStorageConfig(null), null);
  });

  it("normalizeObjectStorageConfig rejects incomplete configs", () => {
    assert.equal(normalizeObjectStorageConfig(null), null);
    assert.equal(normalizeObjectStorageConfig("nope"), null);
    assert.equal(
      normalizeObjectStorageConfig({
        provider: "amazon",
        region: "",
        bucket: "b",
        accessKeyId: "a",
      }),
      null,
    );
    const normalized = normalizeObjectStorageConfig({
      provider: "tencent",
      region: "ap-shanghai",
      bucket: "b-125",
      accessKeyId: "a",
      endpoint: "https://cdn.example.com/",
    });
    assert.equal(normalized?.endpoint, "cdn.example.com");
  });

  it("writes and reads an Azure Blob Storage config without a region", async () => {
    const root = mkdtempSync(join(tmpdir(), "objstorage-azure-"));
    const written = await writeWorkspaceSettingsUnlocked(root, {
      ...BASE_SETTINGS,
      objectStorage: {
        provider: "azure",
        region: "",
        bucket: "images",
        accessKeyId: "mystorageacct",
        keyPrefix: "jellybot",
        urlMode: "presigned",
        enabled: true,
      },
    });
    assert.equal(written.objectStorage?.provider, "azure");

    const read = await readWorkspaceSettings(root);
    assert.deepEqual(read?.objectStorage, {
      provider: "azure",
      region: "",
      bucket: "images",
      accessKeyId: "mystorageacct",
      keyPrefix: "jellybot/",
      urlMode: "presigned",
      enabled: true,
    });

    assert.equal(
      normalizeObjectStorageConfig({
        provider: "azure",
        region: "",
        bucket: "",
        accessKeyId: "mystorageacct",
      }),
      null,
    );
    assert.equal(
      normalizeObjectStorageConfig({
        provider: "azure",
        region: "",
        bucket: "images",
        accessKeyId: "",
      }),
      null,
    );
  });

  it("writes and reads Google Cloud Storage and Firebase Storage configs without a region", async () => {
    const root = mkdtempSync(join(tmpdir(), "objstorage-google-"));
    const writtenGcs = await writeWorkspaceSettingsUnlocked(root, {
      ...BASE_SETTINGS,
      objectStorage: {
        provider: "gcs",
        region: "",
        bucket: "gs://my-gcs-bucket/",
        accessKeyId: "GOOG1EKEY",
        urlMode: "presigned",
        enabled: true,
      },
    });
    assert.equal(writtenGcs.objectStorage?.provider, "gcs");
    assert.equal(writtenGcs.objectStorage?.bucket, "my-gcs-bucket");

    const writtenFirebase = await writeWorkspaceSettingsUnlocked(root, {
      ...BASE_SETTINGS,
      objectStorage: {
        provider: "firebase",
        region: "",
        bucket: "gs://my-app.firebasestorage.app/",
        accessKeyId: "sa@my-app.iam.gserviceaccount.com",
        urlMode: "public",
        enabled: true,
      },
    });
    assert.equal(writtenFirebase.objectStorage?.provider, "firebase");
    const read = await readWorkspaceSettings(root);
    assert.deepEqual(read?.objectStorage, {
      provider: "firebase",
      region: "",
      bucket: "my-app.firebasestorage.app",
      accessKeyId: "sa@my-app.iam.gserviceaccount.com",
      urlMode: "public",
      enabled: true,
    });
  });

  it("writes and reads a Volcengine TOS config and requires region", async () => {
    const root = mkdtempSync(join(tmpdir(), "objstorage-volc-"));
    const written = await writeWorkspaceSettingsUnlocked(root, {
      ...BASE_SETTINGS,
      objectStorage: {
        provider: "volcengine",
        region: "cn-beijing",
        bucket: "my-tos-bucket",
        accessKeyId: "AKLTEXAMPLE",
        keyPrefix: "jb",
        urlMode: "presigned",
        enabled: true,
      },
    });
    assert.equal(written.objectStorage?.provider, "volcengine");
    const read = await readWorkspaceSettings(root);
    assert.deepEqual(read?.objectStorage, {
      provider: "volcengine",
      region: "cn-beijing",
      bucket: "my-tos-bucket",
      accessKeyId: "AKLTEXAMPLE",
      keyPrefix: "jb/",
      urlMode: "presigned",
      enabled: true,
    });
    assert.equal(
      normalizeObjectStorageConfig({
        provider: "volcengine",
        region: "",
        bucket: "my-tos-bucket",
        accessKeyId: "AKLTEXAMPLE",
      }),
      null,
    );
  });
});
