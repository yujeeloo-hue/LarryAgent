import {
  deleteApiKeyFromStore,
  hasApiKeyInStore,
  readApiKeyFromStore,
  writeApiKeyToStore,
} from "../llm/credentials.js";
import { readWorkspaceSettings } from "../settings/readWorkspaceSettings.js";
import { patchWorkspaceSettings } from "../settings/patchWorkspaceSettings.js";
import {
  OBJECT_STORAGE_CREDENTIAL_ID,
  normalizeObjectStorageConfig,
  withSettingsDefaults,
  type ObjectStorageConfig,
  type ObjectStorageProviderKind,
  type ObjectStorageUrlMode,
} from "../settings/types.js";

export type SyncObjectStoragePublic = {
  provider: ObjectStorageProviderKind;
  region: string;
  bucket: string;
  accessKeyId: string;
  endpoint?: string;
  keyPrefix?: string;
  urlMode: ObjectStorageUrlMode;
  enabled: boolean;
  secretConfigured: boolean;
};

export type SyncObjectStorageTransfer = Omit<SyncObjectStoragePublic, "secretConfigured"> & {
  secretAccessKey: string;
};

function toPublic(config: ObjectStorageConfig, secretConfigured: boolean): SyncObjectStoragePublic {
  return {
    provider: config.provider,
    region: config.region,
    bucket: config.bucket,
    accessKeyId: config.accessKeyId,
    ...(config.endpoint ? { endpoint: config.endpoint } : {}),
    ...(config.keyPrefix ? { keyPrefix: config.keyPrefix } : {}),
    urlMode: config.urlMode === "public" ? "public" : "presigned",
    enabled: config.enabled !== false,
    secretConfigured,
  };
}

async function readConfig(appDataRoot: string): Promise<ObjectStorageConfig | null> {
  const settings = withSettingsDefaults(await readWorkspaceSettings(appDataRoot));
  return settings.objectStorage ?? null;
}

export async function listSyncObjectStorage(
  appDataRoot: string,
): Promise<SyncObjectStoragePublic | null> {
  const config = await readConfig(appDataRoot);
  if (!config) return null;
  return toPublic(config, await hasApiKeyInStore(OBJECT_STORAGE_CREDENTIAL_ID));
}

export async function exportSyncObjectStorage(
  appDataRoot: string,
): Promise<SyncObjectStorageTransfer | null> {
  const config = await readConfig(appDataRoot);
  if (!config) return null;
  const secretAccessKey = (await readApiKeyFromStore(OBJECT_STORAGE_CREDENTIAL_ID).catch(() => null)) ?? "";
  const { secretConfigured: _secretConfigured, ...rest } = toPublic(config, secretAccessKey !== "");
  return { ...rest, secretAccessKey };
}

export async function upsertSyncObjectStorage(
  appDataRoot: string,
  transfer: SyncObjectStorageTransfer,
): Promise<{ action: "added" | "overwritten" }> {
  const config = normalizeObjectStorageConfig({
    provider: transfer.provider,
    region: transfer.region,
    bucket: transfer.bucket,
    accessKeyId: transfer.accessKeyId,
    endpoint: transfer.endpoint,
    keyPrefix: transfer.keyPrefix,
    urlMode: transfer.urlMode,
    enabled: transfer.enabled,
  });
  if (!config) {
    throw new Error(
      transfer.provider === "azure"
        ? "Container and storage account are required."
        : transfer.provider === "gcs" || transfer.provider === "firebase"
          ? "Bucket and access key / service account are required."
          : "Region, bucket and access key ID are required.",
    );
  }
  const existing = await readConfig(appDataRoot);
  await patchWorkspaceSettings(appDataRoot, { objectStorage: config });
  const secretAccessKey = typeof transfer.secretAccessKey === "string" ? transfer.secretAccessKey.trim() : "";
  if (secretAccessKey) {
    await writeApiKeyToStore(secretAccessKey, OBJECT_STORAGE_CREDENTIAL_ID);
  }
  return { action: existing ? "overwritten" : "added" };
}

export async function removeSyncObjectStorage(
  appDataRoot: string,
): Promise<{ removed: boolean }> {
  const existing = await readConfig(appDataRoot);
  if (!existing) return { removed: false };
  await patchWorkspaceSettings(appDataRoot, { objectStorage: null });
  await deleteApiKeyFromStore(OBJECT_STORAGE_CREDENTIAL_ID);
  return { removed: true };
}
