import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  WORKSPACE_SETTINGS_FILE,
  IMAGEGEN_PROVIDER_ID,
  createDefaultProvider,
  normalizeRemoteRelaySettings,
  normalizeAccentColorValue,
  normalizeFontScale,
  normalizeSidebarNavConfig,
  type ImageGenProvider,
  normalizeEnvironmentContextFlags,
  normalizeObjectStorageConfig,
  normalizeJevProvider,
  normalizeCliAgentsSettings,
  tryNormalizeUpdateServerUrl,
  LLM_REQUEST_TIMEOUT_MIN_MS,
  LLM_REQUEST_TIMEOUT_MAX_MS,
  type LlmProvider,
  type WorkspaceSettings,
} from "./types.js";
import { isReasoningEffort } from "../llm/reasoningEffort.js";
import { resolveLlmUserAgentAppName } from "../llm/userAgent.js";
import { resolveSettingsDir } from "./settingsRoot.js";
import { normalizeDevModePreferences } from "./devModePreferences.js";
import {
  normalizeImageGenApiProtocol,
  normalizeLlmBaseUrl,
  normalizeLlmProviderOptions,
} from "../llm/apiProtocol.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseProvider(value: unknown): LlmProvider | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== "string" || !value.id.trim()) return null;
  if (typeof value.name !== "string" || !value.name.trim()) return null;
  if (typeof value.baseUrl !== "string" || !value.baseUrl.trim()) return null;
  if (typeof value.modelId !== "string" || !value.modelId.trim()) return null;
  const provider: LlmProvider = {
    ...normalizeLlmProviderOptions(value),
    id: value.id.trim(),
    name: value.name.trim(),
    baseUrl: normalizeLlmBaseUrl(value.baseUrl, value.rawEndpoint === true),
    modelId: value.modelId.trim(),
  };
  if (value.supportsMultimodal === true) {
    provider.supportsMultimodal = true;
  }
  if (value.rawEndpoint === true) {
    provider.rawEndpoint = true;
  }
  if (value.imageInput === "base64" || value.imageInput === "file") {
    provider.imageInput = value.imageInput;
  }
  if (typeof value.toolRoleImages === "boolean") {
    provider.toolRoleImages = value.toolRoleImages;
  }
  return provider;
}

function parseImageGenProviderItem(value: unknown): ImageGenProvider | null {
  if (!isRecord(value)) return null;
  if (typeof value.name !== "string" || !value.name.trim()) return null;
  if (typeof value.baseUrl !== "string" || !value.baseUrl.trim()) return null;
  if (typeof value.modelId !== "string" || !value.modelId.trim()) return null;
  const provider: ImageGenProvider = {
    id:
      typeof value.id === "string" && value.id.trim()
        ? value.id.trim()
        : IMAGEGEN_PROVIDER_ID,
    name: value.name.trim(),
    baseUrl: normalizeLlmBaseUrl(value.baseUrl, value.rawEndpoint === true),
    modelId: value.modelId.trim(),
  };
  const apiProtocol = normalizeImageGenApiProtocol(value.apiProtocol);
  if (apiProtocol) {
    provider.apiProtocol = apiProtocol;
  }
  if (value.rawEndpoint === true) {
    provider.rawEndpoint = true;
  }
  if (value.watermark === true || value.watermark === false) {
    provider.watermark = value.watermark;
  }
  if (value.imageInput === "base64" || value.imageInput === "url") {
    provider.imageInput = value.imageInput;
  }
  return provider;
}

function parseLegacyImageGenProvider(value: unknown): ImageGenProvider[] {
  if (value === null || value === undefined) return [];
  const legacy = parseProvider(value);
  if (!legacy) return [];
  return [
    {
      id: IMAGEGEN_PROVIDER_ID,
      name: legacy.name,
      baseUrl: legacy.baseUrl,
      modelId: legacy.modelId,
      ...(legacy.rawEndpoint === true ? { rawEndpoint: true } : {}),
    },
  ];
}

function parseSharedFields(
  data: Record<string, unknown>,
  settings: WorkspaceSettings,
): void {
  const remote = normalizeRemoteRelaySettings(data.remote);
  if (remote) settings.remote = remote;
  if (isRecord(data.cliAgents)) {
    settings.cliAgents = normalizeCliAgentsSettings(data.cliAgents);
  }
  if (typeof data.fullPermissionsDefault === "boolean") {
    settings.fullPermissionsDefault = data.fullPermissionsDefault;
  }
  if (typeof data.autoSkillSummarizeDefault === "boolean") {
    settings.autoSkillSummarizeDefault = data.autoSkillSummarizeDefault;
  }
  if (typeof data.autoApproveSkillUpdates === "boolean") {
    settings.autoApproveSkillUpdates = data.autoApproveSkillUpdates;
  }
  if (typeof data.autoDecideApprovals === "boolean") {
    settings.autoDecideApprovals = data.autoDecideApprovals;
  }
  if (
    data.autoDecideStrictness === "cautious" ||
    data.autoDecideStrictness === "standard" ||
    data.autoDecideStrictness === "aggressive"
  ) {
    settings.autoDecideStrictness = data.autoDecideStrictness;
  }
  if (data.composerRunMode === "infinite") {
    settings.composerRunMode = "plan";
    if (typeof data.composerInfinite !== "boolean") {
      settings.composerInfinite = true;
    }
  } else if (
    data.composerRunMode === "agent" ||
    data.composerRunMode === "ask" ||
    data.composerRunMode === "plan"
  ) {
    settings.composerRunMode = data.composerRunMode;
  }
  if (typeof data.composerInfinite === "boolean") {
    settings.composerInfinite = data.composerInfinite;
  }
  if (typeof data.composerVoiceMode === "boolean") {
    settings.composerVoiceMode = data.composerVoiceMode;
  }
  if (isReasoningEffort(data.reasoningEffort)) {
    settings.reasoningEffort = data.reasoningEffort;
  } else if (typeof data.reasoningEffortMax === "boolean") {
    settings.reasoningEffort = data.reasoningEffortMax ? "max" : "low";
  }
  if (
    typeof data.contextLimitTokens === "number" &&
    Number.isFinite(data.contextLimitTokens) &&
    data.contextLimitTokens > 0
  ) {
    settings.contextLimitTokens = data.contextLimitTokens;
  }
  if (
    typeof data.compactTriggerRatio === "number" &&
    Number.isFinite(data.compactTriggerRatio) &&
    data.compactTriggerRatio >= 0.5 &&
    data.compactTriggerRatio <= 0.95
  ) {
    settings.compactTriggerRatio = data.compactTriggerRatio;
  }
  if (
    typeof data.iterationProtectRawIterationCount === "number" &&
    Number.isFinite(data.iterationProtectRawIterationCount) &&
    data.iterationProtectRawIterationCount >= 1
  ) {
    settings.iterationProtectRawIterationCount = Math.floor(
      data.iterationProtectRawIterationCount,
    );
  }
  if (
    typeof data.iterationProtectTokenRatio === "number" &&
    Number.isFinite(data.iterationProtectTokenRatio) &&
    data.iterationProtectTokenRatio > 0 &&
    data.iterationProtectTokenRatio <= 0.9
  ) {
    settings.iterationProtectTokenRatio = data.iterationProtectTokenRatio;
  }
  if (
    typeof data.maxModelIterations === "number" &&
    Number.isFinite(data.maxModelIterations) &&
    data.maxModelIterations > 0
  ) {
    settings.maxModelIterations = Math.floor(data.maxModelIterations);
  }
  if (
    typeof data.maxTurnTokens === "number" &&
    Number.isFinite(data.maxTurnTokens) &&
    data.maxTurnTokens > 0
  ) {
    settings.maxTurnTokens = Math.floor(data.maxTurnTokens);
  }
  if (
    typeof data.llmRequestTimeoutMs === "number" &&
    Number.isFinite(data.llmRequestTimeoutMs) &&
    data.llmRequestTimeoutMs >= LLM_REQUEST_TIMEOUT_MIN_MS &&
    data.llmRequestTimeoutMs <= LLM_REQUEST_TIMEOUT_MAX_MS
  ) {
    settings.llmRequestTimeoutMs = Math.floor(data.llmRequestTimeoutMs);
  }
  if (typeof data.llmUserAgentName === "string") {
    settings.llmUserAgentName = resolveLlmUserAgentAppName(data.llmUserAgentName);
  }
  if (
    typeof data.activeWorkspaceId === "string" &&
    data.activeWorkspaceId.trim()
  ) {
    settings.activeWorkspaceId = data.activeWorkspaceId.trim();
  }
  if (
    typeof data.debugAdapterPath === "string" &&
    data.debugAdapterPath.trim()
  ) {
    settings.debugAdapterPath = data.debugAdapterPath.trim();
  }
  if ("environmentContext" in data) {
    settings.environmentContext = normalizeEnvironmentContextFlags(
      data.environmentContext,
    );
  }
  if (typeof data.visionProviderId === "string" && data.visionProviderId.trim()) {
    const visionProviderId = data.visionProviderId.trim();
    if (settings.providers.some((p) => p.id === visionProviderId)) {
      settings.visionProviderId = visionProviderId;
    }
  }
  if (
    typeof data.inlineCompletionProviderId === "string" &&
    data.inlineCompletionProviderId.trim()
  ) {
    const inlineCompletionProviderId = data.inlineCompletionProviderId.trim();
    if (settings.providers.some((p) => p.id === inlineCompletionProviderId)) {
      settings.inlineCompletionProviderId = inlineCompletionProviderId;
    }
  }
  if (Array.isArray(data.imageGenProviders)) {
    const imageGenProviders: ImageGenProvider[] = [];
    for (const item of data.imageGenProviders) {
      const provider = parseImageGenProviderItem(item);
      if (provider) imageGenProviders.push(provider);
    }
    settings.imageGenProviders = imageGenProviders;
  } else if (data.imageGenProvider !== undefined) {
    settings.imageGenProviders = parseLegacyImageGenProvider(
      data.imageGenProvider,
    );
  }
  if (
    typeof data.activeImageGenProviderId === "string" &&
    data.activeImageGenProviderId.trim() &&
    (settings.imageGenProviders ?? []).some(
      (p) => p.id === data.activeImageGenProviderId,
    )
  ) {
    settings.activeImageGenProviderId = data.activeImageGenProviderId.trim();
  }
  if (data.jevProvider !== undefined) {
    settings.jevProvider = normalizeJevProvider(data.jevProvider);
  }
  if (data.objectStorage === null) {
    settings.objectStorage = null;
  } else if (data.objectStorage !== undefined) {
    const objectStorage = normalizeObjectStorageConfig(data.objectStorage);
    if (objectStorage) settings.objectStorage = objectStorage;
  }
  if (typeof data.userMemoryAutoExtract === "boolean") {
    settings.userMemoryAutoExtract = data.userMemoryAutoExtract;
  }
  if (typeof data.projectMemoryAutoExtract === "boolean") {
    settings.projectMemoryAutoExtract = data.projectMemoryAutoExtract;
  }
  if (typeof data.topicBoundaryEnabled === "boolean") {
    settings.topicBoundaryEnabled = data.topicBoundaryEnabled;
  }
  if (typeof data.toolStatsEnabled === "boolean") {
    settings.toolStatsEnabled = data.toolStatsEnabled;
  }
  if (typeof data.virtualCursorEnabled === "boolean") {
    settings.virtualCursorEnabled = data.virtualCursorEnabled;
  }
  if (typeof data.pointerTakeoverEnabled === "boolean") {
    settings.pointerTakeoverEnabled = data.pointerTakeoverEnabled;
  }
  if (typeof data.computerUseToolsIncluded === "boolean") {
    settings.computerUseToolsIncluded = data.computerUseToolsIncluded;
  }
  if (typeof data.computerUseShortcutsEnabled === "boolean") {
    settings.computerUseShortcutsEnabled = data.computerUseShortcutsEnabled;
  }
  if (typeof data.browserAutoSaveLogins === "boolean") {
    settings.browserAutoSaveLogins = data.browserAutoSaveLogins;
  }
  const updateServerUrl = tryNormalizeUpdateServerUrl(data.updateServerUrl);
  if (updateServerUrl) {
    settings.updateServerUrl = updateServerUrl;
  }
  if (isRecord(data.devMode)) settings.devMode = normalizeDevModePreferences(data.devMode);
  if (data.themeId === "dark" || data.themeId === "light") {
    settings.themeId = data.themeId;
  }
  if (data.uiLanguage === "zh" || data.uiLanguage === "en") {
    settings.uiLanguage = data.uiLanguage;
  }
  const accentColor = normalizeAccentColorValue(data.accentColor);
  if (accentColor) settings.accentColor = accentColor;
  const uiFontScale = normalizeFontScale(data.uiFontScale, 1, 0.8, 1.5);
  if (uiFontScale !== 1) settings.uiFontScale = uiFontScale;
  const chatFontScale = normalizeFontScale(data.chatFontScale, 1, 0.8, 1.6);
  if (chatFontScale !== 1) settings.chatFontScale = chatFontScale;
  if (isRecord(data.sidebarNav)) {
    settings.sidebarNav = normalizeSidebarNavConfig(data.sidebarNav);
  }
}

export function parseWorkspaceSettings(raw: string): WorkspaceSettings | null {
  try {
    const data: unknown = JSON.parse(raw);
    if (!isRecord(data)) return null;

    if (Array.isArray(data.providers) && data.providers.length > 0) {
      const providers: LlmProvider[] = [];
      for (const item of data.providers) {
        const provider = parseProvider(item);
        if (provider) providers.push(provider);
      }
      if (providers.length === 0) return null;

      const activeProviderId =
        typeof data.activeProviderId === "string" &&
        providers.some((p) => p.id === data.activeProviderId)
          ? data.activeProviderId
          : providers[0]!.id;

      const settings: WorkspaceSettings = { providers, activeProviderId };
      parseSharedFields(data, settings);
      return settings;
    }

    if (
      typeof data.baseUrl === "string" &&
      data.baseUrl.trim() &&
      typeof data.defaultModelId === "string" &&
      data.defaultModelId.trim()
    ) {
      const provider = createDefaultProvider({
        baseUrl: data.baseUrl,
        modelId: data.defaultModelId,
      });
      const settings: WorkspaceSettings = {
        providers: [provider],
        activeProviderId: provider.id,
      };
      parseSharedFields(data, settings);
      return settings;
    }

    return null;
  } catch {
    return null;
  }
}

export async function readWorkspaceSettings(
  appDataRoot: string,
): Promise<WorkspaceSettings | null> {
  const filePath = join(resolveSettingsDir(appDataRoot), WORKSPACE_SETTINGS_FILE);
  try {
    const raw = await readFile(filePath, "utf8");
    return parseWorkspaceSettings(raw);
  } catch {
    return null;
  }
}

export function newProviderId(): string {
  return randomUUID();
}
