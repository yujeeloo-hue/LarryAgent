import { collectCliUsageSnapshots } from "../acp/quota/index.js";
import { queryProviderBalance, type ProviderBalanceResult } from "../llm/balance/index.js";
import { readApiKeyFromStore } from "../llm/credentials.js";
import { collectUsageSnapshots, matchUsageProviderKey, resolveUsageAdapter } from "../llm/usage/registry.js";
import type { ProviderUsageSnapshot, UsageProviderKey } from "../llm/usage/types.js";
import { readWorkspaceSettings, resolveActiveProvider, withSettingsDefaults } from "../settings/index.js";


export type ProviderUsagePayload = {
  snapshots: ProviderUsageSnapshot[];
  activeKey: UsageProviderKey | null;
};

const PROVIDER_USAGE_CACHE_TTL_MS = 60_000;
const usageCache = new Map<string, { at: number; payload: ProviderUsagePayload }>();

async function loadProviders(root: string) {
  const settings = withSettingsDefaults(await readWorkspaceSettings(root));
  return { settings, providers: settings.providers };
}

async function readKey(providerId: string): Promise<string | null> {
  try {
    return (await readApiKeyFromStore(providerId))?.trim() || null;
  } catch {
    return null;
  }
}

export async function getProviderBalance(root: string, providerId?: string): Promise<ProviderBalanceResult> {
  const { settings, providers } = await loadProviders(root);
  const id = providerId?.trim() || settings.activeProviderId;
  const provider = providers.find((p) => p.id === id) ?? resolveActiveProvider(settings);
  const apiKey = await readKey(provider.id);
  if (!apiKey) return { providerId: provider.id, text: null };
  return queryProviderBalance({ id: provider.id, name: provider.name, baseUrl: provider.baseUrl, modelId: provider.modelId, apiKey });
}

export async function getProviderUsage(root: string, options: { force?: boolean } = {}): Promise<ProviderUsagePayload> {
  const cached = usageCache.get(root);
  if (!options.force && cached && Date.now() - cached.at < PROVIDER_USAGE_CACHE_TTL_MS) return cached.payload;
  const { settings, providers } = await loadProviders(root);
  const profiles = providers.map((p) => ({ id: p.id, name: p.name, baseUrl: p.baseUrl, modelId: p.modelId }));
  const keyMap = new Map<string, string>();
  await Promise.all(profiles.map(async (profile) => {
    const key = await readKey(profile.id);
    if (key) keyMap.set(profile.id, key);
  }));
  const [apiSnapshots, cliSnapshots] = await Promise.all([
    collectUsageSnapshots(profiles, (id) => keyMap.get(id) ?? null),
    collectCliUsageSnapshots(settings.cliAgents).catch(() => []),
  ]);
  const snapshots = [...cliSnapshots, ...apiSnapshots];
  const payload = { snapshots, activeKey: matchUsageProviderKey(resolveActiveProvider(settings).baseUrl) };
  usageCache.set(root, { at: Date.now(), payload });
  return payload;
}

export type ProviderFundsEntry = {
  providerId: string;
  name: string;
  modelId: string;
  isDefault: boolean;
  hasApiKey: boolean;
  balance: string | null;
  usageKey: UsageProviderKey | null;
};

export async function getProviderFunds(root: string, options: { force?: boolean } = {}): Promise<{ providers: ProviderFundsEntry[]; usage: ProviderUsageSnapshot[] }> {
  const { settings, providers } = await loadProviders(root);
  const [entries, usage] = await Promise.all([
    Promise.all(providers.map(async (p): Promise<ProviderFundsEntry> => {
      const apiKey = await readKey(p.id);
      const balance = apiKey
        ? (await queryProviderBalance({ id: p.id, name: p.name, baseUrl: p.baseUrl, modelId: p.modelId, apiKey }).catch(() => ({ text: null }))).text
        : null;
      return { providerId: p.id, name: p.name, modelId: p.modelId, isDefault: p.id === settings.activeProviderId, hasApiKey: Boolean(apiKey), balance, usageKey: resolveUsageAdapter(p)?.key ?? null };
    })),
    getProviderUsage(root, options),
  ]);
  return { providers: entries, usage: usage.snapshots };
}
