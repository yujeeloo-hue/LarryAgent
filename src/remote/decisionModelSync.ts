import {
  deleteApiKeyFromStore,
  hasApiKeyInStore,
  readApiKeyFromStore,
  writeApiKeyToStore,
} from "../llm/credentials.js";
import {
  normalizeDecisionApiProtocol,
  normalizeLlmBaseUrl,
  type DecisionApiProtocol,
} from "../llm/apiProtocol.js";
import { readWorkspaceSettings } from "../settings/readWorkspaceSettings.js";
import { patchWorkspaceSettings } from "../settings/patchWorkspaceSettings.js";
import {
  JEV_PROVIDER_ID,
  withSettingsDefaults,
  type JevProvider,
} from "../settings/types.js";

export type SyncDecisionModelPublic = {
  name: string;
  baseUrl: string;
  modelId: string;
  apiProtocol?: DecisionApiProtocol;
  apiKeyConfigured: boolean;
};

export type SyncDecisionModelTransfer = {
  name: string;
  baseUrl: string;
  modelId: string;
  apiProtocol?: DecisionApiProtocol;
  apiKey: string;
};

export function normalizeDecisionModelBaseUrl(baseUrl: string): string {
  return normalizeLlmBaseUrl(baseUrl, false);
}

export function decisionModelMatchKey(baseUrl: string, modelId: string): string {
  return `${normalizeDecisionModelBaseUrl(baseUrl).toLowerCase()}\0${modelId.trim()}`;
}

function toPublic(provider: JevProvider, apiKeyConfigured: boolean): SyncDecisionModelPublic {
  return {
    name: provider.name,
    baseUrl: normalizeDecisionModelBaseUrl(provider.baseUrl),
    modelId: provider.modelId,
    ...(provider.apiProtocol === "systemone" || provider.apiProtocol === "gemini"
      ? { apiProtocol: provider.apiProtocol }
      : {}),
    apiKeyConfigured,
  };
}

async function readDecisionModel(appDataRoot: string): Promise<JevProvider | null> {
  const settings = withSettingsDefaults(await readWorkspaceSettings(appDataRoot));
  return settings.jevProvider ?? null;
}

export async function listSyncDecisionModel(
  appDataRoot: string,
): Promise<SyncDecisionModelPublic | null> {
  const provider = await readDecisionModel(appDataRoot);
  if (!provider) return null;
  return toPublic(provider, await hasApiKeyInStore(JEV_PROVIDER_ID));
}

export async function exportSyncDecisionModel(
  appDataRoot: string,
): Promise<SyncDecisionModelTransfer | null> {
  const provider = await readDecisionModel(appDataRoot);
  if (!provider) return null;
  const apiKey = (await readApiKeyFromStore(JEV_PROVIDER_ID).catch(() => null)) ?? "";
  return {
    name: provider.name,
    baseUrl: normalizeDecisionModelBaseUrl(provider.baseUrl),
    modelId: provider.modelId,
    ...(provider.apiProtocol === "systemone" || provider.apiProtocol === "gemini"
      ? { apiProtocol: provider.apiProtocol }
      : {}),
    apiKey,
  };
}

export async function upsertSyncDecisionModel(
  appDataRoot: string,
  transfer: SyncDecisionModelTransfer,
): Promise<{ action: "added" | "overwritten" }> {
  const name = transfer.name.trim();
  const baseUrl = normalizeDecisionModelBaseUrl(transfer.baseUrl);
  const modelId = transfer.modelId.trim();
  const apiKey = typeof transfer.apiKey === "string" ? transfer.apiKey.trim() : "";
  if (!name) throw new Error("Decision model name is required.");
  if (!modelId) throw new Error("Model ID is required.");
  if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) {
    throw new Error("Enter a valid http(s) base URL.");
  }
  const apiProtocol = normalizeDecisionApiProtocol(transfer.apiProtocol);
  const existing = await readDecisionModel(appDataRoot);
  const sameTarget = existing !== null
    && decisionModelMatchKey(existing.baseUrl, existing.modelId) === decisionModelMatchKey(baseUrl, modelId);
  await patchWorkspaceSettings(appDataRoot, {
    jevProvider: {
      id: JEV_PROVIDER_ID,
      name,
      baseUrl,
      modelId,
      ...(apiProtocol === "systemone" || apiProtocol === "gemini"
        ? { apiProtocol }
        : {}),
    },
  });
  if (apiKey) {
    await writeApiKeyToStore(apiKey, JEV_PROVIDER_ID);
  } else if (existing && !sameTarget) {
    // Avoid leaking credentials from a previously configured endpoint to a different decision model.
    await deleteApiKeyFromStore(JEV_PROVIDER_ID);
  }
  return { action: existing ? "overwritten" : "added" };
}

export async function removeSyncDecisionModel(
  appDataRoot: string,
): Promise<{ removed: boolean }> {
  const existing = await readDecisionModel(appDataRoot);
  if (!existing) return { removed: false };
  await patchWorkspaceSettings(appDataRoot, { jevProvider: null });
  await deleteApiKeyFromStore(JEV_PROVIDER_ID);
  return { removed: true };
}
