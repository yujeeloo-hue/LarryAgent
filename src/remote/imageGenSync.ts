import {
  deleteApiKeyFromStore,
  hasApiKeyInStore,
  readApiKeyFromStore,
  writeApiKeyToStore,
} from "../llm/credentials.js";
import {
  normalizeImageGenApiProtocol,
  normalizeLlmBaseUrl,
  type ImageGenApiProtocol,
} from "../llm/apiProtocol.js";
import { newProviderId, readWorkspaceSettings } from "../settings/readWorkspaceSettings.js";
import { patchWorkspaceSettings } from "../settings/patchWorkspaceSettings.js";
import { withSettingsDefaults, type ImageGenProvider } from "../settings/types.js";

export type SyncImageGenImageInput = "base64" | "url";

export type SyncImageGenPublic = {
  id: string;
  name: string;
  baseUrl: string;
  modelId: string;
  apiProtocol?: ImageGenApiProtocol;
  rawEndpoint: boolean;
  watermark?: boolean;
  imageInput?: SyncImageGenImageInput;
  active: boolean;
  apiKeyConfigured: boolean;
};

export type SyncImageGenTransfer = {
  name: string;
  baseUrl: string;
  modelId: string;
  apiKey: string;
  apiProtocol?: ImageGenApiProtocol;
  rawEndpoint: boolean;
  watermark?: boolean;
  imageInput?: SyncImageGenImageInput;
  setActive?: boolean;
};

export function normalizeImageGenBaseUrl(baseUrl: string, rawEndpoint = false): string {
  return normalizeLlmBaseUrl(baseUrl, rawEndpoint);
}

export function imageGenMatchKey(baseUrl: string, modelId: string): string {
  return `${normalizeLlmBaseUrl(baseUrl, false).toLowerCase()}\0${modelId.trim()}`;
}

function normalizeImageInput(value: unknown): SyncImageGenImageInput | undefined {
  return value === "base64" || value === "url" ? value : undefined;
}

function toPublic(
  provider: ImageGenProvider,
  activeProviderId: string,
  apiKeyConfigured: boolean,
): SyncImageGenPublic {
  const rawEndpoint = provider.rawEndpoint === true;
  const apiProtocol = normalizeImageGenApiProtocol(provider.apiProtocol);
  const imageInput = normalizeImageInput(provider.imageInput);
  return {
    id: provider.id,
    name: provider.name,
    baseUrl: normalizeImageGenBaseUrl(provider.baseUrl, rawEndpoint),
    modelId: provider.modelId,
    ...(apiProtocol ? { apiProtocol } : {}),
    rawEndpoint,
    ...(typeof provider.watermark === "boolean" ? { watermark: provider.watermark } : {}),
    ...(imageInput ? { imageInput } : {}),
    active: provider.id === activeProviderId,
    apiKeyConfigured,
  };
}

function findByMatch(
  providers: ImageGenProvider[],
  baseUrl: string,
  modelId: string,
): ImageGenProvider | undefined {
  const key = imageGenMatchKey(baseUrl, modelId);
  return providers.find((provider) => imageGenMatchKey(provider.baseUrl, provider.modelId) === key);
}

export async function listSyncImageGenProviders(
  appDataRoot: string,
): Promise<{ providers: SyncImageGenPublic[]; activeProviderId: string }> {
  const settings = withSettingsDefaults(await readWorkspaceSettings(appDataRoot));
  const providers: SyncImageGenPublic[] = [];
  for (const provider of settings.imageGenProviders) {
    providers.push(
      toPublic(provider, settings.activeImageGenProviderId, await hasApiKeyInStore(provider.id)),
    );
  }
  return { providers, activeProviderId: settings.activeImageGenProviderId };
}

export async function exportSyncImageGenProvider(
  appDataRoot: string,
  providerId: string,
): Promise<SyncImageGenTransfer & { id: string }> {
  const settings = withSettingsDefaults(await readWorkspaceSettings(appDataRoot));
  const provider = settings.imageGenProviders.find((item) => item.id === providerId);
  if (!provider) throw new Error("Image generation provider not found.");
  const rawEndpoint = provider.rawEndpoint === true;
  const apiProtocol = normalizeImageGenApiProtocol(provider.apiProtocol);
  const imageInput = normalizeImageInput(provider.imageInput);
  const apiKey = (await readApiKeyFromStore(provider.id).catch(() => null)) ?? "";
  return {
    id: provider.id,
    name: provider.name,
    baseUrl: normalizeImageGenBaseUrl(provider.baseUrl, rawEndpoint),
    modelId: provider.modelId,
    apiKey,
    ...(apiProtocol ? { apiProtocol } : {}),
    rawEndpoint,
    ...(typeof provider.watermark === "boolean" ? { watermark: provider.watermark } : {}),
    ...(imageInput ? { imageInput } : {}),
  };
}

export async function upsertSyncImageGenProvider(
  appDataRoot: string,
  transfer: SyncImageGenTransfer,
): Promise<{ id: string; action: "added" | "overwritten"; activeProviderId: string }> {
  const name = transfer.name.trim();
  const modelId = transfer.modelId.trim();
  const rawEndpoint = transfer.rawEndpoint === true;
  const baseUrl = normalizeImageGenBaseUrl(transfer.baseUrl, rawEndpoint);
  const apiKey = typeof transfer.apiKey === "string" ? transfer.apiKey.trim() : "";
  if (!name) throw new Error("Provider name is required.");
  if (!modelId) throw new Error("Model ID is required.");
  if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) {
    throw new Error("Enter a valid http(s) base URL.");
  }
  const apiProtocol = normalizeImageGenApiProtocol(transfer.apiProtocol);
  const imageInput = normalizeImageInput(transfer.imageInput);
  const settings = withSettingsDefaults(await readWorkspaceSettings(appDataRoot));
  const existing = findByMatch(settings.imageGenProviders, baseUrl, modelId);
  const nextProvider: ImageGenProvider = {
    id: existing?.id ?? newProviderId(),
    name,
    baseUrl,
    modelId,
    ...(apiProtocol ? { apiProtocol } : {}),
    ...(rawEndpoint ? { rawEndpoint: true } : {}),
    ...(typeof transfer.watermark === "boolean" ? { watermark: transfer.watermark } : {}),
    ...(imageInput ? { imageInput } : {}),
  };
  const imageGenProviders = existing
    ? settings.imageGenProviders.map((item) => (item.id === existing.id ? nextProvider : item))
    : [...settings.imageGenProviders, nextProvider];
  const hasCurrentActive = settings.activeImageGenProviderId !== ""
    && imageGenProviders.some((item) => item.id === settings.activeImageGenProviderId);
  const activeImageGenProviderId =
    transfer.setActive === true || !hasCurrentActive
      ? nextProvider.id
      : settings.activeImageGenProviderId;
  await patchWorkspaceSettings(appDataRoot, {
    imageGenProviders,
    activeImageGenProviderId,
  });
  if (apiKey) {
    await writeApiKeyToStore(apiKey, nextProvider.id);
  }
  return {
    id: nextProvider.id,
    action: existing ? "overwritten" : "added",
    activeProviderId: activeImageGenProviderId,
  };
}

export async function setActiveSyncImageGenProvider(
  appDataRoot: string,
  providerId: string,
): Promise<{ activeProviderId: string }> {
  const id = providerId.trim();
  if (!id) throw new Error("Provider ID is required.");
  const settings = withSettingsDefaults(await readWorkspaceSettings(appDataRoot));
  if (!settings.imageGenProviders.some((item) => item.id === id)) {
    throw new Error("Image generation provider not found.");
  }
  await patchWorkspaceSettings(appDataRoot, {
    imageGenProviders: settings.imageGenProviders,
    activeImageGenProviderId: id,
  });
  return { activeProviderId: id };
}

export async function removeSyncImageGenProvider(
  appDataRoot: string,
  baseUrl: string,
  modelId: string,
): Promise<{ removed: boolean; id?: string }> {
  return removeProvider(appDataRoot, (providers) => findByMatch(providers, baseUrl, modelId));
}

export async function removeSyncImageGenProviderById(
  appDataRoot: string,
  providerId: string,
): Promise<{ removed: boolean; id?: string }> {
  const id = providerId.trim();
  if (!id) throw new Error("Provider ID is required.");
  return removeProvider(appDataRoot, (providers) => providers.find((item) => item.id === id));
}

async function removeProvider(
  appDataRoot: string,
  find: (providers: ImageGenProvider[]) => ImageGenProvider | undefined,
): Promise<{ removed: boolean; id?: string }> {
  const settings = withSettingsDefaults(await readWorkspaceSettings(appDataRoot));
  const existing = find(settings.imageGenProviders);
  if (!existing) return { removed: false };
  const imageGenProviders = settings.imageGenProviders.filter((item) => item.id !== existing.id);
  const activeImageGenProviderId =
    settings.activeImageGenProviderId === existing.id
      ? (imageGenProviders[0]?.id ?? "")
      : settings.activeImageGenProviderId;
  await patchWorkspaceSettings(appDataRoot, {
    imageGenProviders,
    activeImageGenProviderId,
  });
  await deleteApiKeyFromStore(existing.id);
  return { removed: true, id: existing.id };
}
