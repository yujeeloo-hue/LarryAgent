import {
  deleteApiKeyFromStore,
  hasApiKeyInStore,
  readApiKeyFromStore,
  writeApiKeyToStore,
} from "../llm/credentials.js";

function secretStoreId(pluginDir: string, secretName: string): string {
  return `plugin:${pluginDir}:${secretName}`;
}

export async function readPluginSecret(
  pluginDir: string,
  secretName: string,
): Promise<string | null> {
  return readApiKeyFromStore(secretStoreId(pluginDir, secretName));
}

export async function hasPluginSecret(
  pluginDir: string,
  secretName: string,
): Promise<boolean> {
  return hasApiKeyInStore(secretStoreId(pluginDir, secretName));
}

export async function writePluginSecret(
  pluginDir: string,
  secretName: string,
  value: string,
): Promise<void> {
  const trimmed = value.trim();
  if (!trimmed) return;
  await writeApiKeyToStore(trimmed, secretStoreId(pluginDir, secretName));
}

export async function deletePluginSecret(
  pluginDir: string,
  secretName: string,
): Promise<void> {
  await deleteApiKeyFromStore(secretStoreId(pluginDir, secretName));
}

export async function deleteAllPluginSecrets(
  pluginDir: string,
  secretNames: readonly string[],
): Promise<void> {
  for (const name of secretNames) {
    await deletePluginSecret(pluginDir, name);
  }
}

export async function resolvePluginSecrets(
  pluginDir: string,
  secretNames: readonly string[],
): Promise<{
  values: Record<string, string>;
  missing: string[];
}> {
  const values: Record<string, string> = {};
  const missing: string[] = [];
  for (const name of secretNames) {
    const val = await readPluginSecret(pluginDir, name);
    if (val && val.trim().length > 0) {
      values[name] = val;
    } else {
      missing.push(name);
    }
  }
  return { values, missing };
}
