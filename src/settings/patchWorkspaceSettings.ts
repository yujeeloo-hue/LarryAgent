import { readWorkspaceSettings } from "./readWorkspaceSettings.js";
import {
  normalizeCliAgentsSettings,
  normalizeSidebarNavConfig,
  resolvedToWorkspaceSettings,
  withSettingsDefaults,
  type ResolvedWorkspaceSettings,
  type WorkspaceSettings,
} from "./types.js";
import {
  withSettingsWriteLock,
  writeWorkspaceSettingsUnlocked,
} from "./writeWorkspaceSettings.js";

export const PATCHABLE_KEYS = [
  "providers",
  "activeProviderId",
  "visionProviderId",
  "inlineCompletionProviderId",
  "imageGenProviders",
  "activeImageGenProviderId",
  "jevProvider",
  "objectStorage",
  "fullPermissionsDefault",
  "autoSkillSummarizeDefault",
  "autoApproveSkillUpdates",
  "autoDecideApprovals",
  "autoDecideStrictness",
  "composerRunMode",
  "composerInfinite",
  "reasoningEffort",
  "composerVoiceMode",
  "contextLimitTokens",
  "compactTriggerRatio",
  "iterationProtectRawIterationCount",
  "iterationProtectTokenRatio",
  "maxModelIterations",
  "maxTurnTokens",
  "llmRequestTimeoutMs",
  "llmUserAgentName",
  "activeWorkspaceId",
  "debugAdapterPath",
  "updateServerUrl",
  "environmentContext",
  "userMemoryAutoExtract",
  "projectMemoryAutoExtract",
  "toolStatsEnabled",
  "virtualCursorEnabled",
  "pointerTakeoverEnabled",
  "computerUseToolsIncluded",
  "computerUseShortcutsEnabled",
  "browserAutoSaveLogins",
  "devMode",
  "themeId",
  "uiLanguage",
  "accentColor",
  "uiFontScale",
  "chatFontScale",
  "sidebarNav",
  "remote",
  "cliAgents",
] as const;

export async function patchWorkspaceSettings(
  appDataRoot: string,
  patch: Record<string, unknown>,
): Promise<ResolvedWorkspaceSettings> {
  return withSettingsWriteLock(async () => {
    const currentRaw = await readWorkspaceSettings(appDataRoot);
    const current = withSettingsDefaults(currentRaw);
    const merged: WorkspaceSettings = resolvedToWorkspaceSettings(current);

    for (const key of PATCHABLE_KEYS) {
      if (!(key in patch)) continue;
      if (key === "devMode") {
        if (patch.devMode && typeof patch.devMode === "object" && !Array.isArray(patch.devMode)) {
          merged.devMode = { ...current.devMode, ...patch.devMode };
        }
        continue;
      }
      if (key === "cliAgents") {
        if (patch.cliAgents && typeof patch.cliAgents === "object" && !Array.isArray(patch.cliAgents)) {
          merged.cliAgents = normalizeCliAgentsSettings(patch.cliAgents, current.cliAgents);
        }
        continue;
      }
      if (key === "sidebarNav") {
        if (patch.sidebarNav && typeof patch.sidebarNav === "object" && !Array.isArray(patch.sidebarNav)) {
          merged.sidebarNav = normalizeSidebarNavConfig(patch.sidebarNav);
        }
        continue;
      }
      (merged as Record<string, unknown>)[key] = patch[key];
    }

    if ("providers" in patch && Array.isArray(patch.providers)) {
      const before = current.providers.map((p) => p.id).join(",");
      const after = (patch.providers as { id?: string }[])
        .map((p) => p.id ?? "")
        .join(",");
      if (before !== after) {
        console.warn(
          `[settings] providers list changed (${current.providers.length} → ${(patch.providers as unknown[]).length}) ids=${after}`,
        );
      }
    }

    const saved = await writeWorkspaceSettingsUnlocked(appDataRoot, merged);
    return withSettingsDefaults(saved);
  });
}

export async function disableResponsesStateful(
  appDataRoot: string,
  providerId: string,
): Promise<boolean> {
  const wanted = providerId.trim();
  if (!wanted) return false;
  return withSettingsWriteLock(async () => {
    const current = withSettingsDefaults(await readWorkspaceSettings(appDataRoot));
    if (current.providers.find((provider) => provider.id === wanted)?.responsesStateful !== true) {
      return false;
    }
    const merged = resolvedToWorkspaceSettings(current);
    merged.providers = merged.providers.map((provider) => provider.id === wanted
      ? { ...provider, responsesStateful: false }
      : provider);
    await writeWorkspaceSettingsUnlocked(appDataRoot, merged);
    return true;
  });
}
