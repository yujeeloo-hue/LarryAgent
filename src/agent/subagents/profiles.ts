export type PluginSubagentProfile = {
  id: string;
  pluginDir: string;
  name: string;
  description: string;
  instructions: string;
};

const profilesByName = new Map<string, PluginSubagentProfile>();

export function setPluginSubagentProfiles(
  profiles: readonly PluginSubagentProfile[],
): void {
  profilesByName.clear();
  for (const profile of profiles) {
    const key = profile.name.trim().toLowerCase();
    if (!key) continue;
    profilesByName.set(key, { ...profile });
  }
}

export function listPluginSubagentProfiles(): PluginSubagentProfile[] {
  return [...profilesByName.values()].map((p) => ({ ...p }));
}

export function getPluginSubagentProfile(
  name: string,
): PluginSubagentProfile | null {
  const key = name.trim().toLowerCase();
  if (!key) return null;
  const hit = profilesByName.get(key);
  return hit ? { ...hit } : null;
}
