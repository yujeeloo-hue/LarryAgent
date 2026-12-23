import {
  getProvidersState,
  setProvidersState,
} from "../../state/activeProviderState.js";
import {
  formatBytes,
  type SettingCardId,
  type SettingFormState,
  type SettingProviderForm,
  type SettingImageGenForm,
  type SettingObjectStorageForm,
  type SettingView,
} from "./SettingView.js";
import { JevModelSettingsController } from "./JevModelSettingsController.js";
import { KnowledgeSettingsController } from "./KnowledgeSettingsController.js";
import { applyAccentOverride, applyTheme } from "../../state/themeManager.js";
import { setSidebarNavConfig } from "../../state/sidebarNavState.js";
import {
  defaultSidebarNavConfig,
  normalizeSidebarNavConfig,
  type SidebarNavConfig,
} from "../../../../settings/sidebarNav.js";
import { applyFontScales } from "../../state/fontScale.js";
import { showTextPromptDialog } from "../../ui/TextPromptDialogView.js";
import { showConfirm } from "../../ui/messageDialogs.js";
import {
  providerDisplayName,
  showProviderWizard,
  type ProviderWizardPick,
} from "../../ui/ProviderWizardView.js";
import { getTheme, type ThemeId } from "../../state/theme.js";
import { seedComposerPrefsDefaults } from "../../state/sessionComposerPrefs.js";
import {
  normalizeImageGenApiProtocol,
  normalizeLlmProviderOptions,
  type LlmProviderApiOptions,
} from "../../../../llm/apiProtocol.js";
import { modelSupportsVision } from "../../../../llm/multimodalCapability.js";
import { normalizeDevModePreferences, DEFAULT_DEV_MODE_PREFERENCES, type DevModePreferences } from "../../../../settings/devModePreferences.js";
import {
  KEYBOARD_SHORTCUTS, shortcutConflict, updateShortcutOverride, validShortcut,
  type ShortcutAction, type ShortcutPlatform,
} from "../../../../settings/keyboardShortcuts.js";
import { LLM_USER_AGENT_APP_NAME } from "../../../../llm/userAgent.js";
import { setDevModePreferences } from "../../state/devModePreferences.js";
import { getUiLanguage, setUiLanguage, t } from "../../../../i18n/t.js";

const OBJECT_STORAGE_CREDENTIAL_ID = "object-storage";
const AUTO_SAVE_DEBOUNCE_MS = 450;

const DEFAULT_FORM: SettingFormState = {
  providers: [
    {
      id: "default",
      name: "Default",
      baseUrl: "https://api.openai.com/v1",
      modelId: "gpt-4o-mini",
      supportsMultimodal: false,
      imageInput: "url",
      rawEndpoint: false,
    },
  ],
  activeProviderId: "default",
  selectedProviderId: "default",
  apiKeyConfiguredByProviderId: {},
  visionProviderId: null,
  inlineCompletionProviderId: null,
  imageGenProviders: [],
  activeImageGenProviderId: "",
  selectedImageGenProviderId: "",
  imageGenApiKeyConfiguredByProviderId: {},
  objectStorage: null,
  objectStorageSecretConfigured: false,
  fullPermissionsDefault: false,
  autoSkillSummarizeDefault: false,
  autoApproveSkillUpdates: false,
  autoDecideApprovals: false,
  autoDecideStrictness: "standard" as const,
  composerInfinite: false,
  reasoningEffort: "low" as ReasoningEffort,
  contextLimitTokens: 128_000,
  compactTriggerRatio: 0.55,
  iterationProtectRawIterationCount: 20,
  iterationProtectTokenRatio: 0.2,
  maxModelIterations: 128,
  maxTurnTokens: 3_000_000,
  llmRequestTimeoutMs: 30_000,
  llmUserAgentName: LLM_USER_AGENT_APP_NAME,
  toolStatsEnabled: true,
  virtualCursorEnabled: true,
  pointerTakeoverEnabled: false,
  computerUseToolsIncluded: true,
  computerUseShortcutsEnabled: true,
  browserAutoSaveLogins: true,
  devMode: { ...DEFAULT_DEV_MODE_PREFERENCES },
  environmentContext: {
    workspace: true,
    timezone: true,
    locale: true,
    location: true,
    repository: true,
  },
  userMemoryAutoExtract: true,
  userMemoryProfile: "",
  userMemoryUpdatedAt: 0,
  themeId: "dark",
  accentColor: "auto",
  uiFontScale: 1,
  chatFontScale: 1,
  sidebarNav: defaultSidebarNavConfig(),
};

function toProviderForm(p: LlmProviderApiOptions & {
  id: string;
  name: string;
  baseUrl: string;
  modelId: string;
  rawEndpoint?: boolean;
  supportsMultimodal?: boolean;
  imageInput?: "url" | "base64" | "file";
  toolRoleImages?: boolean;
}): SettingProviderForm {
  return {
    ...normalizeLlmProviderOptions(p),
    id: p.id,
    name: p.name,
    baseUrl: p.baseUrl,
    modelId: p.modelId,
    supportsMultimodal: p.supportsMultimodal === true,
    imageInput:
      p.imageInput === "base64" || p.imageInput === "file"
        ? p.imageInput
        : "url",
    ...(typeof p.toolRoleImages === "boolean"
      ? { toolRoleImages: p.toolRoleImages }
      : {}),
    rawEndpoint: p.rawEndpoint === true,
  };
}

function requireBridge(): NonNullable<Window["jellybot"]> {
  const bridge = window.jellybot;
  if (!bridge) {
    throw new Error("Larry Agent bridge is unavailable");
  }
  return bridge;
}

function newLocalId(): string {
  return crypto.randomUUID();
}

type PersistOptions = {
  quiet?: boolean;
  reportValidation?: boolean;
  refreshForm?: boolean;
};

export class SettingController {
  private current: SettingFormState = structuredClone(DEFAULT_FORM);
  private promptDefaults = {
    userPrompt: "",
  };
  private projectMemoryAutoExtract = true;
  private readonly debounceTimers = new Map<
    SettingCardId,
    ReturnType<typeof setTimeout>
  >();
  private providersDirty = false;
  private imageGenDirty = false;
  private persistChain: Promise<void> = Promise.resolve();
  private pendingModeSave: Promise<void> | null = null;
  private disposed = false;
  private unsubProvidersChanged: (() => void) | null = null;
  private unsubObjectStorageChanged: (() => void) | null = null;
  private unsubDecisionModelChanged: (() => void) | null = null;
  private unsubImageGenProvidersChanged: (() => void) | null = null;
  private hydrated = false;

  private readonly jevModel: JevModelSettingsController;
  private readonly knowledge: KnowledgeSettingsController;

  constructor(private readonly view: SettingView) {
    this.jevModel = new JevModelSettingsController(view.jevModel);
    this.jevModel.onChanged = () =>
      view.setAutoDecideAvailability(this.jevModel.currentModel() !== null);
    this.knowledge = new KnowledgeSettingsController(view.knowledge);
    this.bind();
  }

  mount(): HTMLElement {
    this.hydrated = false;
    this.view.setForm(this.current);
    this.view.setModeControlsEnabled(false);
    void this.refresh();
    void this.refreshStorageUsage();
    void this.view.computerUseData.refresh();
    void this.view.rules.refresh();
    void this.view.hooks.refresh();
    void this.jevModel.refresh();
    void this.knowledge.refresh();
    this.unsubProvidersChanged?.();
    this.unsubProvidersChanged =
      window.jellybot?.onLlmProvidersChanged?.(() => {
        if (this.disposed || !this.hydrated) return;
        if (this.providersDirty || this.debounceTimers.size > 0) return;
        void this.refreshLlmProviders();
      }) ?? null;
    this.unsubObjectStorageChanged?.();
    this.unsubObjectStorageChanged =
      window.jellybot?.onObjectStorageChanged?.(() => {
        if (this.disposed || !this.hydrated) return;
        if (this.debounceTimers.size > 0) return;
        void this.refreshObjectStorage();
      }) ?? null;
    this.unsubDecisionModelChanged?.();
    this.unsubDecisionModelChanged =
      window.jellybot?.onDecisionModelChanged?.(() => {
        if (this.disposed || !this.hydrated) return;
        if (this.jevModel.hasPendingSave()) return;
        void this.jevModel.refresh();
      }) ?? null;
    this.unsubImageGenProvidersChanged?.();
    this.unsubImageGenProvidersChanged =
      window.jellybot?.onImageGenProvidersChanged?.(() => {
        if (this.disposed || !this.hydrated) return;
        if (this.imageGenDirty || this.debounceTimers.size > 0) return;
        void this.refreshImageGenProviders();
      }) ?? null;
    return this.view.root;
  }

  destroy(): void {
    this.disposed = true;
    this.hydrated = false;
    this.unsubProvidersChanged?.();
    this.unsubProvidersChanged = null;
    this.unsubObjectStorageChanged?.();
    this.unsubObjectStorageChanged = null;
    this.unsubDecisionModelChanged?.();
    this.unsubDecisionModelChanged = null;
    this.unsubImageGenProvidersChanged?.();
    this.unsubImageGenProvidersChanged = null;
    for (const timer of this.debounceTimers.values()) {
      clearTimeout(timer);
    }
    this.debounceTimers.clear();
    this.view.setOnSelectProvider(null);
    this.view.setOnProviderOrderChange(null);
    this.view.setOnSelectImageGenProvider(null);
    this.view.computerUseData.destroy();
    this.view.rules.destroy();
    this.view.hooks.destroy();
    this.view.shortcuts.destroy();
    this.jevModel.destroy();
    this.knowledge.destroy();
    this.view.root.remove();
  }

  private bind(): void {
    this.view.setOnSelectProvider(() => {
      this.view.setCardStatus("providers", null);
    });
    this.view.setOnSelectImageGenProvider(() => {
      this.view.setCardStatus("imagegen", null);
    });

    this.view.setOnProviderOrderChange(() => {
      this.syncCurrentProvidersFromView();
      this.enqueuePersist(() => this.saveProviders());
    });

    this.view.addProviderButton.addEventListener("click", () => {
      this.addProvider();
    });
    this.view.saveProvidersButton.addEventListener("click", () => {
      this.enqueuePersist(() => this.saveProvidersWithDraftKey());
    });
    this.view.detectProviderModelsButton.addEventListener("click", () => {
      this.detectSelectedProviderModels();
    });
    this.view.deleteProviderButton.addEventListener("click", () => {
      void this.deleteSelectedProvider();
    });
    this.view.setDefaultProviderButton.addEventListener("click", () => {
      void this.setSelectedAsDefaultProvider();
    });
    this.view.clearApiKeyButton.addEventListener("click", () => {
      void this.clearApiKey();
    });
    this.view.addImageGenProviderButton.addEventListener("click", () => {
      this.addImageGenProvider();
    });
    this.view.saveImageGenButton.addEventListener("click", () => {
      this.enqueuePersist(() => this.saveImageGenWithDraftKey());
    });
    this.view.deleteImageGenProviderButton.addEventListener("click", () => {
      this.deleteSelectedImageGenProvider();
    });
    this.view.setActiveImageGenProviderButton.addEventListener("click", () => {
      void this.setActiveImageGenProvider();
    });
    this.view.clearImageGenApiKeyButton.addEventListener("click", () => {
      void this.clearImageGenApiKey();
    });
    this.view.clearObjectStorageButton.addEventListener("click", () => {
      void this.clearObjectStorage();
    });
    this.view.clearObjectStorageSecretButton.addEventListener("click", () => {
      void this.clearObjectStorageSecret();
    });
    this.view.objectStorageTestButton.addEventListener("click", () => {
      void this.testObjectStorage();
    });
    this.view.clearMemoryButton.addEventListener("click", () => {
      void this.clearMemory();
    });
    this.view.cleanupButton.addEventListener("click", () => {
      void this.cleanupStorage();
    });
    this.view.exportBackupButton.addEventListener("click", () => {
      void this.exportBackup();
    });
    this.view.chooseBackupButton.addEventListener("click", () => {
      void this.chooseBackupFile();
    });
    this.view.applyBackupButton.addEventListener("click", () => {
      void this.applyBackup();
    });
    this.view.resetUserPromptButton.addEventListener("click", () => {
      if (!this.promptDefaults.userPrompt.trim()) {
        this.view.setCardStatus(
          "user",
          t("Default USER.md is unavailable (missing markdown file)"),
          "error",
        );
        return;
      }
      this.view.setUserMemoryProfile(this.promptDefaults.userPrompt);
      this.enqueuePersist(() => this.saveMemory({ quiet: true }));
    });

    this.bindProviderAutoSave();
    this.bindVisionSave();
    this.bindCompletionSave();
    this.bindImageGenAutoSave();
    this.bindObjectStorageAutoSave();
    this.bindPermissionsAutoSave();
    this.bindComposerDefaultsAutoSave();
    this.bindShellSafety();
    this.bindAgentAutoSave();
    this.bindModeAutoSave();
    this.bindAppearanceAutoSave();
    this.bindMemoryAutoSave();
  }

  private syncCurrentProvidersFromView(): void {
    if (!this.hydrated) return;
    this.current.providers = this.view.getProvidersDraft();
    this.current.activeProviderId = this.view.getActiveProviderId();
    this.current.selectedProviderId = this.view.getSelectedProviderId();
  }

  private bindProviderAutoSave(): void {
    const markProvidersDirty = (): void => {
      this.view.commitSelectedDetailToModel();
      this.view.refreshProviderList();
      this.view.setCompletionOptions(this.view.getProvidersDraft());
      this.syncCurrentProvidersFromView();
      this.providersDirty = true;
      this.view.setCardStatus("providers", t("Unsaved changes"));
    };
    for (const el of [
      this.view.nameInput,
      this.view.baseUrlInput,
      this.view.modelIdInput,
    ]) {
      el.addEventListener("input", markProvidersDirty);
    }
    this.view.multimodalToggle.addEventListener("change", () => {
      this.view.commitSelectedDetailToModel();
      this.view.setVisionOptions(this.view.getProvidersDraft());
      this.syncCurrentProvidersFromView();
      this.providersDirty = true;
      this.view.setCardStatus("providers", t("Unsaved changes"));
    });
    for (const el of [
      this.view.toolRoleImagesToggle,
      this.view.imageInputSelect,
      this.view.rawEndpointToggle,
      this.view.apiProtocolSelect,
      this.view.responsesStatefulToggle,
    ]) {
      el.addEventListener("change", markProvidersDirty);
    }
    this.view.responsesToolsInput.addEventListener("input", () => {
      this.providersDirty = true;
      if (this.view.validateResponsesTools()) {
        this.view.commitSelectedDetailToModel();
        this.syncCurrentProvidersFromView();
        this.view.setCardStatus("providers", t("Unsaved changes"));
      } else {
        this.view.setCardStatus("providers", this.view.responsesToolsInput.validationMessage, "error");
      }
    });
    this.view.apiKeyInput.addEventListener("input", () => {
      this.providersDirty = true;
      this.view.setCardStatus("providers", t("Unsaved changes"));
    });
  }

  private bindVisionSave(): void {
    this.view.visionProviderSelect.addEventListener("change", () => {
      this.enqueuePersist(() => this.saveVision());
    });
  }

  private bindCompletionSave(): void {
    this.view.completionProviderSelect.addEventListener("change", () => {
      this.enqueuePersist(() => this.saveCompletion());
    });
  }

  private bindImageGenAutoSave(): void {
    const markImageGenDirty = (): void => {
      this.view.commitSelectedImageGenDetailToModel();
      this.view.refreshImageGenProviderList();
      this.imageGenDirty = true;
      this.view.setCardStatus("imagegen", t("Unsaved changes"));
    };
    for (const el of [
      this.view.imageGenNameInput,
      this.view.imageGenBaseUrlInput,
      this.view.imageGenModelIdInput,
    ]) {
      el.addEventListener("input", markImageGenDirty);
    }
    this.view.imageGenApiProtocolSelect.addEventListener("change", markImageGenDirty);
    this.view.imageGenRawEndpointToggle.addEventListener("change", markImageGenDirty);
    this.view.imageGenWatermarkSelect.addEventListener("change", markImageGenDirty);
    this.view.imageGenImageInputSelect.addEventListener("change", markImageGenDirty);
    this.view.imageGenApiKeyInput.addEventListener("input", () => {
      this.imageGenDirty = true;
      this.view.setCardStatus("imagegen", t("Unsaved changes"));
    });
  }

  private bindPermissionsAutoSave(): void {
    for (const toggle of [
      this.view.fullPermissionsToggle,
      this.view.autoSkillSummarizeToggle,
      this.view.autoApproveSkillUpdatesToggle,
    ]) {
      toggle.addEventListener("change", () => {
        this.enqueuePersist(() => this.savePermissions());
      });
    }
  }

  private bindComposerDefaultsAutoSave(): void {
    const schedule = (): void => {
      this.enqueuePersist(() => this.saveComposerDefaults());
    };
    this.view.newTaskInfiniteToggle.addEventListener("change", schedule);
    this.view.onReasoningEffortChange = () => schedule();
  }

  private bindAppearanceAutoSave(): void {
    this.view.themeSelect.addEventListener("change", () => {
      const { themeId, accentColor } = this.view.getAppearanceValues();
      applyTheme(themeId, accentColor === "auto" ? null : accentColor);
      this.view.refreshEditorPreview();
      this.view.accentPicker.refresh();
      this.enqueuePersist(async () => { await this.saveAppearance(); });
    });
    this.view.accentPicker.addEventListener("change", () => {
      const { accentColor } = this.view.getAppearanceValues();
      applyAccentOverride(accentColor === "auto" ? null : accentColor);
      this.enqueuePersist(async () => { await this.saveAppearance(); });
    });
    this.view.uiFontScaleSelect.addEventListener("change", () => {
      applyFontScales({ ui: this.view.getAppearanceValues().uiFontScale });
      this.enqueuePersist(async () => { await this.saveAppearance(); });
    });
    this.view.chatFontScaleSelect.addEventListener("change", () => {
      applyFontScales({ chat: this.view.getAppearanceValues().chatFontScale });
      this.enqueuePersist(async () => { await this.saveAppearance(); });
    });
    this.view.uiLanguageSelect.addEventListener("change", () => {
      const next = this.view.getAppearanceValues().uiLanguage;
      if (next === getUiLanguage()) return;
      this.enqueuePersist(async () => {
        const ok = await this.saveAppearance();
        if (!ok) {
          this.view.uiLanguageSelect.value = getUiLanguage();
          return;
        }
        setUiLanguage(next);
        window.location.reload();
      });
    });
    this.view.sidebarNavCard.onChange = (next) => {
      setSidebarNavConfig(next);
      this.enqueuePersist(async () => { await this.saveSidebarNav(); });
    };
  }

  private bindShellSafety(): void {
    const save = (): void => {
      this.enqueuePersist(() => this.saveShellSafety());
    };
    this.view.shellSafetyToggle.addEventListener("change", save);
    this.view.shellSafetyPolicySelect.addEventListener("change", save);
    this.view.autoDecideToggle.addEventListener("change", () => {
      this.enqueuePersist(() => this.saveAutoDecide());
    });
    this.view.autoDecideStrictnessSelect.addEventListener("change", () => {
      this.enqueuePersist(() => this.saveAutoDecide());
    });
  }

  private async saveAutoDecide(): Promise<void> {
    await this.persistWorkspace("safety", this.view.getAutoDecideValues(), {
      quiet: true,
    });
  }

  private async saveShellSafety(): Promise<void> {
    const bridge = requireBridge();
    if (typeof bridge.setShellSafety !== "function") {
      this.view.setCardStatus(
        "safety",
        t("Restart the app to update Shell Safe Mode (preload outdated)"),
        "error",
      );
      return;
    }
    this.view.setBusy("safety");
    this.view.setCardStatus("safety", null);
    try {
      const updated = await bridge.setShellSafety(
        this.view.getShellSafetyValues(),
      );
      if (this.disposed) return;
      this.view.setShellSafety(updated);
    } catch (err) {
      if (this.disposed) return;
      const message = err instanceof Error ? err.message : String(err);
      this.view.setCardStatus("safety", message, "error");
    } finally {
      if (!this.disposed) this.view.setBusy(null);
    }
  }

  private bindAgentAutoSave(): void {
    const schedule = (): void => {
      this.scheduleCardSave("agent", () => this.saveAgent());
    };
    const immediate = (): void => {
      this.enqueuePersist(() => this.saveAgent());
    };
    for (const el of [
      this.view.contextLimitInput,
      this.view.compactTriggerRatioInput,
      this.view.iterationProtectRawIterationCountInput,
      this.view.iterationProtectTokenRatioInput,
      this.view.maxRoundsInput,
      this.view.maxTurnTokensInput,
      this.view.llmRequestTimeoutInput,
      this.view.llmUserAgentNameInput,
    ]) {
      el.addEventListener("input", schedule);
      el.addEventListener("change", immediate);
    }
    for (const el of [
      this.view.toolStatsEnabledToggle,
      this.view.envWorkspaceToggle,
      this.view.envTimezoneToggle,
      this.view.envLocaleToggle,
      this.view.envLocationToggle,
      this.view.envRepositoryToggle,
    ]) {
      el.addEventListener("change", immediate);
    }
  }

  private bindModeAutoSave(): void {
    this.view.shortcuts.onSave = (platform, action, shortcut) => this.saveShortcut(platform, action, shortcut);
    this.view.virtualCursorEnabledToggle.addEventListener("change", () => {
      const virtualCursorEnabled = this.view.virtualCursorEnabledToggle.checked;
      this.saveModePatch("computer-use-behavior", { virtualCursorEnabled });
    });
    this.view.pointerTakeoverEnabledToggle.addEventListener("change", () => {
      const pointerTakeoverEnabled = this.view.pointerTakeoverEnabledToggle.checked;
      this.saveModePatch("computer-use-behavior", { pointerTakeoverEnabled });
    });
    this.view.computerUseToolsIncludedToggle.addEventListener("change", () => {
      const computerUseToolsIncluded = this.view.computerUseToolsIncludedToggle.checked;
      this.saveModePatch("computer-use-behavior", { computerUseToolsIncluded });
    });
    this.view.computerUseShortcutsEnabledToggle.addEventListener("change", () => {
      const computerUseShortcutsEnabled = this.view.computerUseShortcutsEnabledToggle.checked;
      this.saveModePatch("computer-use-behavior", { computerUseShortcutsEnabled });
    });
    this.view.browserAutoSaveLoginsToggle.addEventListener("change", () => {
      const browserAutoSaveLogins = this.view.browserAutoSaveLoginsToggle.checked;
      this.saveModePatch("computer-use-behavior", { browserAutoSaveLogins });
    });
    this.view.precompileToggle.addEventListener("change", () => {
      const precompile = this.view.precompileToggle.checked;
      this.saveModePatch("build", { devMode: { precompile } });
    });
    this.view.liveCodingToggle.addEventListener("change", () => {
      const liveCoding = this.view.liveCodingToggle.checked;
      this.saveModePatch("build", { devMode: { liveCoding } });
    });
    this.view.skipAssertsToggle.addEventListener("change", () => {
      const skipAsserts = this.view.skipAssertsToggle.checked;
      this.saveModePatch("build", { devMode: { skipAsserts } });
    });
    for (const control of [this.view.editorThemeSelect, this.view.editorFontSelect, this.view.editorFontSizeInput]) {
      control.addEventListener("change", () => {
        const { syntaxTheme, fontFamily, fontSize } = this.view.getDevModeValues();
        this.view.editorFontSizeInput.value = String(fontSize);
        this.view.refreshEditorPreview();
        this.saveModePatch("editor", { devMode: { syntaxTheme, fontFamily, fontSize } });
      });
    }
  }

  getPendingModeSave(): Promise<void> | null {
    return this.pendingModeSave;
  }

  private saveShortcut(platform: ShortcutPlatform, action: ShortcutAction, shortcut: string): Promise<void> {
    const pending = this.persistChain.then(async () => {
      if (!this.hydrated || !validShortcut(action, platform, shortcut)) throw new Error(t("Could not save settings."));
      const current = this.current.devMode.shortcuts;
      const conflict = shortcutConflict(current, platform, action, shortcut);
      if (conflict) throw new Error(t("Already assigned to {action}.", { action: t(KEYBOARD_SHORTCUTS[conflict].label) }));
      const shortcuts = updateShortcutOverride(current, platform, action, shortcut);
      const saved = await requireBridge().saveWorkspaceSettings({ devMode: { shortcuts } });
      this.current.devMode = normalizeDevModePreferences(saved.devMode);
      setDevModePreferences(this.current.devMode);
      if (!this.disposed) this.view.shortcuts.setOverrides(this.current.devMode.shortcuts);
    });
    this.persistChain = pending.catch(() => {});
    return pending;
  }

  private saveModePatch(
    card: "computer-use-behavior" | "build" | "editor",
    patch: {
      virtualCursorEnabled?: boolean;
      pointerTakeoverEnabled?: boolean;
      computerUseToolsIncluded?: boolean;
      computerUseShortcutsEnabled?: boolean;
      browserAutoSaveLogins?: boolean;
      devMode?: Partial<DevModePreferences>;
    },
  ): void {
    if (!this.hydrated) return;
    this.view.setCardStatus(card, null);
    const pending = this.persistChain.then(async () => {
      try {
        const saved = await requireBridge().saveWorkspaceSettings(patch);
        this.current.virtualCursorEnabled = saved.virtualCursorEnabled;
        this.current.pointerTakeoverEnabled = saved.pointerTakeoverEnabled;
        this.current.computerUseToolsIncluded = saved.computerUseToolsIncluded;
        this.current.computerUseShortcutsEnabled = saved.computerUseShortcutsEnabled;
        this.current.browserAutoSaveLogins = saved.browserAutoSaveLogins;
        this.current.devMode = normalizeDevModePreferences(saved.devMode);
        setDevModePreferences(this.current.devMode);
        if ("computerUseShortcutsEnabled" in patch && !this.disposed) {
          void this.view.computerUseData.refreshShortcuts();
        }
      } catch (error) {
        if (!this.disposed) this.view.setCardStatus(card, error instanceof Error ? error.message : t("Could not save settings."), "error");
      }
    });
    this.persistChain = this.pendingModeSave = pending;
    void pending.then(() => { if (this.pendingModeSave === pending) this.pendingModeSave = null; });
  }

  private bindMemoryAutoSave(): void {
    this.view.userMemoryAutoExtractToggle.addEventListener("change", () => {
      this.enqueuePersist(() => this.saveMemory({ quiet: true }));
    });
    this.view.userMemoryProfileInput.addEventListener("input", () => {
      this.scheduleCardSave("user", () => this.saveMemory({ quiet: true }));
    });
  }

  private cancelCardSave(card: SettingCardId): void {
    const existing = this.debounceTimers.get(card);
    if (existing) clearTimeout(existing);
    this.debounceTimers.delete(card);
  }

  private scheduleCardSave(
    card: SettingCardId,
    run: () => Promise<void>,
  ): void {
    this.cancelCardSave(card);
    this.debounceTimers.set(
      card,
      setTimeout(() => {
        this.debounceTimers.delete(card);
        if (this.disposed) return;
        this.enqueuePersist(run);
      }, AUTO_SAVE_DEBOUNCE_MS),
    );
  }

  private enqueuePersist(run: () => Promise<unknown>): void {
    this.persistChain = this.persistChain
      .then(async () => {
        if (this.disposed) return;
        await run();
      })
      .catch(() => {
      });
  }

  private async refresh(): Promise<void> {
    try {
      const bridge = requireBridge();
      const snapshot = await bridge.getSettingsSnapshot();
      if (this.disposed) return;
      this.view.setAppVersion(snapshot.appVersion ?? "");
      const imageGenProviders = snapshot.settings.imageGenProviders ?? [];
      const activeImageGenProviderId =
        snapshot.settings.activeImageGenProviderId ||
        imageGenProviders[0]?.id ||
        "";
      this.promptDefaults = {
        userPrompt: snapshot.promptDefaults.userPrompt,
      };
      this.projectMemoryAutoExtract =
        snapshot.settings.projectMemoryAutoExtract !== false;
      this.current = {
        providers: snapshot.settings.providers.map(toProviderForm),
        activeProviderId: snapshot.settings.activeProviderId,
        selectedProviderId: snapshot.settings.activeProviderId,
        apiKeyConfiguredByProviderId: {
          ...snapshot.apiKeyConfiguredByProviderId,
        },
        visionProviderId: snapshot.settings.visionProviderId ?? null,
        inlineCompletionProviderId:
          snapshot.settings.inlineCompletionProviderId ?? null,
        imageGenProviders: imageGenProviders.map((p) => {
          const apiProtocol = normalizeImageGenApiProtocol(p.apiProtocol);
          return {
            id: p.id,
            name: p.name,
            baseUrl: p.baseUrl,
            modelId: p.modelId,
            ...(apiProtocol ? { apiProtocol } : {}),
            rawEndpoint: p.rawEndpoint === true,
            ...(typeof p.watermark === "boolean"
              ? { watermark: p.watermark }
              : {}),
            ...(p.imageInput === "base64" || p.imageInput === "url"
              ? { imageInput: p.imageInput }
              : {}),
          };
        }),
        activeImageGenProviderId,
        selectedImageGenProviderId: activeImageGenProviderId,
        imageGenApiKeyConfiguredByProviderId: Object.fromEntries(
          imageGenProviders
            .map((p) => [
              p.id,
              snapshot.apiKeyConfiguredByProviderId[p.id] === true,
            ] as const),
        ),
        objectStorage: snapshot.settings.objectStorage
          ? {
              provider: snapshot.settings.objectStorage.provider,
              region: snapshot.settings.objectStorage.region,
              bucket: snapshot.settings.objectStorage.bucket,
              accessKeyId: snapshot.settings.objectStorage.accessKeyId,
              endpoint: snapshot.settings.objectStorage.endpoint ?? "",
              keyPrefix: snapshot.settings.objectStorage.keyPrefix ?? "",
              urlMode:
                snapshot.settings.objectStorage.urlMode === "public"
                  ? "public"
                  : "presigned",
              enabled: snapshot.settings.objectStorage.enabled !== false,
            }
          : null,
        objectStorageSecretConfigured:
          snapshot.apiKeyConfiguredByProviderId[
            OBJECT_STORAGE_CREDENTIAL_ID
          ] === true,
        fullPermissionsDefault: snapshot.settings.fullPermissionsDefault,
        autoSkillSummarizeDefault: snapshot.settings.autoSkillSummarizeDefault,
        autoApproveSkillUpdates: snapshot.settings.autoApproveSkillUpdates === true,
        autoDecideApprovals: snapshot.settings.autoDecideApprovals === true,
        autoDecideStrictness:
          snapshot.settings.autoDecideStrictness === "cautious" ||
          snapshot.settings.autoDecideStrictness === "aggressive"
            ? snapshot.settings.autoDecideStrictness
            : "standard",
        composerInfinite: snapshot.settings.composerInfinite,
        reasoningEffort: snapshot.settings.reasoningEffort ?? "low",
        contextLimitTokens: snapshot.settings.contextLimitTokens,
        compactTriggerRatio: snapshot.settings.compactTriggerRatio,
        iterationProtectRawIterationCount: snapshot.settings.iterationProtectRawIterationCount,
        iterationProtectTokenRatio: snapshot.settings.iterationProtectTokenRatio,
        maxModelIterations: snapshot.settings.maxModelIterations,
        maxTurnTokens: snapshot.settings.maxTurnTokens,
        llmRequestTimeoutMs: snapshot.settings.llmRequestTimeoutMs,
        llmUserAgentName: snapshot.settings.llmUserAgentName,
        toolStatsEnabled: snapshot.settings.toolStatsEnabled,
        virtualCursorEnabled: snapshot.settings.virtualCursorEnabled,
        pointerTakeoverEnabled: snapshot.settings.pointerTakeoverEnabled,
        computerUseToolsIncluded: snapshot.settings.computerUseToolsIncluded,
        computerUseShortcutsEnabled: snapshot.settings.computerUseShortcutsEnabled,
        browserAutoSaveLogins: snapshot.settings.browserAutoSaveLogins,
        devMode: normalizeDevModePreferences(snapshot.settings.devMode),
        environmentContext: {
          workspace: snapshot.settings.environmentContext.workspace,
          timezone: snapshot.settings.environmentContext.timezone,
          locale: snapshot.settings.environmentContext.locale,
          location: snapshot.settings.environmentContext.location,
          repository: snapshot.settings.environmentContext.repository !== false,
        },
        userMemoryAutoExtract: snapshot.settings.userMemoryAutoExtract,
        userMemoryProfile: this.current.userMemoryProfile,
        userMemoryUpdatedAt: this.current.userMemoryUpdatedAt,
        themeId: snapshot.settings.themeId,
        uiLanguage: snapshot.settings.uiLanguage === "zh" ? "zh" : "en",
        accentColor: snapshot.settings.accentColor ?? "auto",
        uiFontScale: snapshot.settings.uiFontScale ?? 1,
        chatFontScale: snapshot.settings.chatFontScale ?? 1,
        sidebarNav: normalizeSidebarNavConfig(snapshot.settings.sidebarNav),
      };
      this.hydrated = true;
      setDevModePreferences(this.current.devMode);
      if (this.current.sidebarNav) setSidebarNavConfig(this.current.sidebarNav);
      this.view.setForm(this.current);
      this.view.setModeControlsEnabled(true);
      this.view.setCardStatus("providers", null);
      this.view.setCardStatus("vision", null);
      this.view.setCardStatus("imagegen", null);
      setProvidersState({
        providers: this.current.providers,
        activeProviderId: this.current.activeProviderId,
      });
      try {
        const shellSafety = await bridge.getShellSafety();
        if (!this.disposed) this.view.setShellSafety(shellSafety);
      } catch {
      }
      const memory = await bridge.getUserMemory();
      if (this.disposed) return;
      this.current.userMemoryProfile = memory.profile;
      this.current.userMemoryUpdatedAt = memory.updatedAt;
      this.view.setUserMemoryProfile(memory.profile);
      this.view.userMemoryAutoExtractToggle.checked =
        this.current.userMemoryAutoExtract;
    } catch (err) {
      if (!this.hydrated) {
        this.view.setForm(this.current);
        this.view.setModeControlsEnabled(false);
      }
      const message = err instanceof Error ? err.message : String(err);
      this.view.setCardStatus("providers", message, "error");
    }
  }

  private async refreshLlmProviders(): Promise<void> {
    try {
      const snapshot = await requireBridge().getSettingsSnapshot();
      if (this.disposed) return;
      this.current.providers = snapshot.settings.providers.map(toProviderForm);
      this.current.activeProviderId = snapshot.settings.activeProviderId;
      this.current.apiKeyConfiguredByProviderId = {
        ...snapshot.apiKeyConfiguredByProviderId,
      };
      this.current.visionProviderId = snapshot.settings.visionProviderId ?? null;
      this.current.inlineCompletionProviderId =
        snapshot.settings.inlineCompletionProviderId ?? null;
      this.view.applyLlmProvidersSnapshot({
        providers: this.current.providers,
        activeProviderId: this.current.activeProviderId,
        apiKeyConfiguredByProviderId: this.current.apiKeyConfiguredByProviderId,
        visionProviderId: this.current.visionProviderId,
        inlineCompletionProviderId: this.current.inlineCompletionProviderId,
      });
      setProvidersState({
        providers: this.current.providers,
        activeProviderId: this.current.activeProviderId,
      });
    } catch {
    }
  }

  private async refreshImageGenProviders(): Promise<void> {
    try {
      const snapshot = await requireBridge().getSettingsSnapshot();
      if (this.disposed) return;
      const imageGenProviders = snapshot.settings.imageGenProviders ?? [];
      const activeImageGenProviderId =
        snapshot.settings.activeImageGenProviderId ||
        imageGenProviders[0]?.id ||
        "";
      this.current.imageGenProviders = imageGenProviders.map((p) => {
        const apiProtocol = normalizeImageGenApiProtocol(p.apiProtocol);
        return {
          id: p.id,
          name: p.name,
          baseUrl: p.baseUrl,
          modelId: p.modelId,
          ...(apiProtocol ? { apiProtocol } : {}),
          rawEndpoint: p.rawEndpoint === true,
          ...(typeof p.watermark === "boolean" ? { watermark: p.watermark } : {}),
          ...(p.imageInput === "base64" || p.imageInput === "url"
            ? { imageInput: p.imageInput }
            : {}),
        };
      });
      this.current.activeImageGenProviderId = activeImageGenProviderId;
      this.current.imageGenApiKeyConfiguredByProviderId = Object.fromEntries(
        imageGenProviders.map((p) => [
          p.id,
          snapshot.apiKeyConfiguredByProviderId[p.id] === true,
        ] as const),
      );
      this.view.applyImageGenProvidersSnapshot({
        imageGenProviders: this.current.imageGenProviders,
        activeImageGenProviderId: this.current.activeImageGenProviderId,
        imageGenApiKeyConfiguredByProviderId:
          this.current.imageGenApiKeyConfiguredByProviderId,
      });
    } catch {
    }
  }

  private async refreshObjectStorage(): Promise<void> {
    try {
      const snapshot = await requireBridge().getSettingsSnapshot();
      if (this.disposed) return;
      this.current.objectStorage = snapshot.settings.objectStorage
        ? {
            provider: snapshot.settings.objectStorage.provider,
            region: snapshot.settings.objectStorage.region,
            bucket: snapshot.settings.objectStorage.bucket,
            accessKeyId: snapshot.settings.objectStorage.accessKeyId,
            endpoint: snapshot.settings.objectStorage.endpoint ?? "",
            keyPrefix: snapshot.settings.objectStorage.keyPrefix ?? "",
            urlMode:
              snapshot.settings.objectStorage.urlMode === "public"
                ? "public"
                : "presigned",
            enabled: snapshot.settings.objectStorage.enabled !== false,
          }
        : null;
      this.current.objectStorageSecretConfigured =
        snapshot.apiKeyConfiguredByProviderId[OBJECT_STORAGE_CREDENTIAL_ID] === true;
      this.view.applyObjectStorageSnapshot({
        objectStorage: this.current.objectStorage,
        objectStorageSecretConfigured: this.current.objectStorageSecretConfigured,
      });
    } catch {
    }
  }

  private addProvider(): void {
    const drafts = this.view.getProvidersDraft();
    void showProviderWizard({
      existingProviders: drafts.map((p) => ({
        baseUrl: p.baseUrl,
        modelId: p.modelId,
      })),
      existingDecisionModel: this.jevModel.currentModel(),
    }).then((pick) => {
      if (this.disposed || !pick) return;
      this.applyProviderWizardPick(pick);
    });
  }

  private detectSelectedProviderModels(): void {
    const drafts = this.view.getProvidersDraft();
    const selectedId = this.view.getSelectedProviderId();
    const selected = drafts.find((p) => p.id === selectedId);
    if (!selected) return;
    const draftApiKey = this.view.getApiKeyDraft().trim();
    const hasSavedApiKey =
      this.current.apiKeyConfiguredByProviderId[selected.id] === true;
    void showProviderWizard({
      existingProviders: drafts.map((p) => ({
        baseUrl: p.baseUrl,
        modelId: p.modelId,
      })),
      existingDecisionModel: this.jevModel.currentModel(),
      prefill: {
        sourceProviderId: selected.id,
        sourceProviderName: selected.name,
        baseUrl: selected.baseUrl,
        apiProtocol: selected.apiProtocol ?? "auto",
        rawEndpoint: selected.rawEndpoint === true,
        draftApiKey,
        hasSavedApiKey,
      },
      autoDetect: true,
    }).then((pick) => {
      if (this.disposed || !pick) return;
      this.applyProviderWizardPick(pick);
    });
  }

  private applyProviderWizardPick(pick: ProviderWizardPick): void {
    if (pick.decisionModel) {
      this.jevModel.applyDetected({
        name: providerDisplayName(pick.decisionModel),
        baseUrl: pick.baseUrl,
        modelId: pick.decisionModel,
        apiKey: pick.apiKey,
        ...(pick.apiProtocol === "gemini" ? { apiProtocol: "gemini" as const } : {}),
        ...(pick.copyApiKeyFromProviderId
          ? { copyApiKeyFromProviderId: pick.copyApiKeyFromProviderId }
          : {}),
      });
      this.view.setCardStatus(
        "providers",
        t("{decisionModel} is a decision model, so it was added to the Decision model card instead of chat providers.", { decisionModel: pick.decisionModel }),
        "info",
      );
    }
    if (pick.models.length === 0) return;
    const drafts = this.view.getProvidersDraft();
    const keyed: Array<{ id: string; apiKey: string; copyFromProviderId?: string }> = [];
    for (const modelId of pick.models) {
      const id = newLocalId();
      drafts.push({
        id,
        name: providerDisplayName(modelId),
        baseUrl: pick.baseUrl,
        modelId,
        supportsMultimodal: modelSupportsVision(modelId),
        imageInput: "url",
        rawEndpoint: pick.rawEndpoint === true,
        apiProtocol: pick.apiProtocol,
      });
      keyed.push({
        id,
        apiKey: pick.apiKey.trim(),
        ...(pick.copyApiKeyFromProviderId
          ? { copyFromProviderId: pick.copyApiKeyFromProviderId }
          : {}),
      });
    }
    const firstNewId = keyed[0]!.id;
    this.view.setProvidersLocal(
      drafts,
      firstNewId,
      this.view.getActiveProviderId() || firstNewId,
    );
    this.view.setVisionOptions(drafts);
    this.view.setCompletionOptions(drafts);
    this.syncCurrentProvidersFromView();
    this.enqueuePersist(async () => {
      await this.saveProviders();
      await this.storeWizardApiKeys(keyed);
    });
  }

  private async storeWizardApiKeys(
    entries: ReadonlyArray<{ id: string; apiKey: string; copyFromProviderId?: string }>,
  ): Promise<void> {
    const keyed = entries.filter((entry) => entry.apiKey || entry.copyFromProviderId);
    if (keyed.length === 0) return;
    const bridge = requireBridge();
    if (typeof bridge.setApiKey !== "function") {
      this.view.setCardStatus(
        "providers",
        t("Cannot store API keys in this build"),
        "error",
      );
      return;
    }
    let stored = 0;
    for (const entry of keyed) {
      if (this.disposed) return;
      try {
        const result = await bridge.setApiKey(
          entry.apiKey
            ? { providerId: entry.id, apiKey: entry.apiKey }
            : { providerId: entry.id, copyFromProviderId: entry.copyFromProviderId! },
        );
        if (this.disposed) return;
        this.current.apiKeyConfiguredByProviderId[entry.id] =
          result.apiKeyConfigured;
        this.view.setApiKeyConfigured(result.apiKeyConfigured, entry.id);
        if (result.apiKeyConfigured) stored += 1;
      } catch {
      }
    }
    if (stored > 0) {
      setProvidersState(getProvidersState());
    }
    if (stored < keyed.length) {
      this.view.setCardStatus(
        "providers",
        t("Stored {stored}/{length} API keys", { stored: stored, length: keyed.length }),
        "error",
      );
    }
  }

  private async deleteSelectedProvider(): Promise<void> {
    const selectedId = this.view.getSelectedProviderId();
    const selected = this.view.getProvidersDraft().find((provider) => provider.id === selectedId);
    if (!selected) return;
    const confirmed = await showConfirm(t("Delete “{name}”?", { name: selected.name }), {
      title: t("Delete profile"),
      confirmLabel: t("Delete"),
      destructive: true,
    });
    if (!confirmed || this.disposed) return;
    const drafts = this.view.getProvidersDraft();
    const next = drafts.filter((provider) => provider.id !== selectedId);
    if (next.length === drafts.length) return;
    if (drafts.length <= 1) {
      this.view.setCardStatus(
        "providers",
        t("Keep at least one provider profile"),
        "error",
      );
      return;
    }
    let activeId = this.view.getActiveProviderId();
    if (activeId === selectedId) {
      activeId = next[0]!.id;
    }
    this.view.setProvidersLocal(next, next[0]!.id, activeId);
    this.view.setVisionOptions(next);
    this.view.setCompletionOptions(next);
    this.syncCurrentProvidersFromView();
    this.enqueuePersist(() => this.saveProviders());
  }

  private async setSelectedAsDefaultProvider(): Promise<void> {
    const providerId = this.view.getSelectedProviderId();
    if (!providerId) return;
    if (providerId === this.view.getActiveProviderId()) return;
    const bridge = requireBridge();
    if (typeof bridge.setActiveProvider !== "function") {
      this.view.setCardStatus(
        "providers",
        t("Cannot update default provider"),
        "error",
      );
      return;
    }
    this.view.setBusy("providers");
    try {
      const saved = await bridge.setActiveProvider(providerId);
      this.current.activeProviderId = saved.activeProviderId;
      this.view.setProvidersLocal(
        this.view.getProvidersDraft(),
        this.view.getSelectedProviderId(),
        saved.activeProviderId,
      );
      setProvidersState({
        providers: saved.providers,
        activeProviderId: saved.activeProviderId,
      });
      this.view.setCardStatus(
        "providers",
        t("Default for new tasks updated"),
        "ok",
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.view.setCardStatus("providers", message, "error");
    } finally {
      this.view.setBusy(null);
    }
  }

  private mapProvidersForSave(
    providers: SettingProviderForm[],
  ): Array<LlmProviderApiOptions & {
    id: string;
    name: string;
    baseUrl: string;
    modelId: string;
    rawEndpoint?: boolean;
    supportsMultimodal?: boolean;
    imageInput?: "url" | "base64" | "file";
    toolRoleImages?: boolean;
  }> {
    return providers.map((p) => {
      const out: LlmProviderApiOptions & {
        id: string;
        name: string;
        baseUrl: string;
        modelId: string;
        rawEndpoint?: boolean;
        supportsMultimodal?: boolean;
        imageInput?: "url" | "base64" | "file";
        toolRoleImages?: boolean;
      } = {
        ...normalizeLlmProviderOptions(p),
        id: p.id,
        name: p.name,
        baseUrl: p.baseUrl,
        modelId: p.modelId,
      };
      if (p.rawEndpoint) out.rawEndpoint = true;
      if (p.supportsMultimodal) out.supportsMultimodal = true;
      if (p.imageInput === "base64" || p.imageInput === "file") {
        out.imageInput = p.imageInput;
      }
      if (typeof p.toolRoleImages === "boolean") {
        out.toolRoleImages = p.toolRoleImages;
      }
      return out;
    });
  }

  private buildCardPatch(
    card: SettingCardId,
    patch?: {
      providers?: SettingProviderForm[];
      activeProviderId?: string;
      visionProviderId?: string | null;
      inlineCompletionProviderId?: string | null;
      imageGenProviders?: SettingImageGenForm[];
      activeImageGenProviderId?: string;
      objectStorage?: SettingObjectStorageForm | null;
      fullPermissionsDefault?: boolean;
      autoSkillSummarizeDefault?: boolean;
      autoApproveSkillUpdates?: boolean;
      autoDecideApprovals?: boolean;
      autoDecideStrictness?: "cautious" | "standard" | "aggressive";
      composerInfinite?: boolean;
      reasoningEffort?: ReasoningEffort;
      contextLimitTokens?: number;
      compactTriggerRatio?: number;
      iterationProtectRawIterationCount?: number;
      iterationProtectTokenRatio?: number;
      maxModelIterations?: number;
      maxTurnTokens?: number;
      llmRequestTimeoutMs?: number;
      llmUserAgentName?: string;
      toolStatsEnabled?: boolean;
      environmentContext?: SettingFormState["environmentContext"];
      userMemoryAutoExtract?: boolean;
      projectMemoryAutoExtract?: boolean;
      themeId?: ThemeId;
      uiLanguage?: "en" | "zh";
      accentColor?: string;
      uiFontScale?: number;
      chatFontScale?: number;
      sidebarNav?: SidebarNavConfig;
    },
  ): Record<string, unknown> | null {
    switch (card) {
      case "coco":
      case "coco-wake":
      case "cli-agents":
      case "cli-shared-memory": return null;
      case "computer-use-behavior":
      case "computer-use-data":
      case "rules":
      case "hooks":
      case "jev":
      case "knowledge":
      case "shortcuts":
      case "build":
      case "editor": return null;
      case "providers": {
        const providers = this.mapProvidersForSave(
          patch?.providers ?? this.view.getProvidersDraft(),
        );
        let activeProviderId =
          patch?.activeProviderId ?? this.view.getActiveProviderId();
        if (!providers.some((p) => p.id === activeProviderId)) {
          activeProviderId = providers[0]?.id ?? "";
        }
        return { providers, activeProviderId };
      }
      case "vision": {
        const visionProviderId =
          patch && "visionProviderId" in patch
            ? patch.visionProviderId
            : this.view.getVisionSelectedId() || null;
        return { visionProviderId };
      }
      case "completion": {
        const inlineCompletionProviderId =
          patch && "inlineCompletionProviderId" in patch
            ? patch.inlineCompletionProviderId
            : this.view.getCompletionSelectedId() || null;
        return { inlineCompletionProviderId };
      }
      case "imagegen": {
        const imageGenProviders =
          patch && "imageGenProviders" in patch
            ? patch.imageGenProviders
            : this.view.getImageGenProvidersDraft();
        const activeId =
          patch?.activeImageGenProviderId ??
          this.view.getActiveImageGenProviderId();
        return {
          imageGenProviders: imageGenProviders.map((p) => {
            const apiProtocol = normalizeImageGenApiProtocol(p.apiProtocol);
            return {
              id: p.id,
              name: p.name.trim() || "ImageGen",
              baseUrl: p.baseUrl,
              modelId: p.modelId,
              ...(apiProtocol ? { apiProtocol } : {}),
              ...(p.rawEndpoint ? { rawEndpoint: true } : {}),
              ...(typeof p.watermark === "boolean"
                ? { watermark: p.watermark }
                : {}),
              ...(p.imageInput === "base64" || p.imageInput === "url"
                ? { imageInput: p.imageInput }
                : {}),
            };
          }),
          activeImageGenProviderId: imageGenProviders.some(
            (p) => p.id === activeId,
          )
            ? activeId
            : (imageGenProviders[0]?.id ?? ""),
        };
      }
      case "objectstorage": {
        if (patch && "objectStorage" in patch) {
          return { objectStorage: patch.objectStorage ?? null };
        }
        const draft = this.view.getObjectStorageDraft();
        return {
          objectStorage: draft
            ? {
                provider: draft.provider,
                region: draft.region,
                bucket: draft.bucket,
                accessKeyId: draft.accessKeyId,
                ...(draft.endpoint ? { endpoint: draft.endpoint } : {}),
                ...(draft.keyPrefix ? { keyPrefix: draft.keyPrefix } : {}),
                urlMode: draft.urlMode,
                enabled: draft.enabled,
              }
            : null,
        };
      }
      case "permissions": {
        const permissionsValues = this.view.getPermissionsValues();
        const composerValues = this.view.getComposerDefaultsValues();
        return {
          fullPermissionsDefault:
            patch?.fullPermissionsDefault ??
            permissionsValues.fullPermissionsDefault,
          autoSkillSummarizeDefault:
            patch?.autoSkillSummarizeDefault ??
            permissionsValues.autoSkillSummarizeDefault,
          autoApproveSkillUpdates:
            patch?.autoApproveSkillUpdates ??
            permissionsValues.autoApproveSkillUpdates,
          composerInfinite:
            patch?.composerInfinite ?? composerValues.composerInfinite,
          reasoningEffort:
            patch?.reasoningEffort ?? composerValues.reasoningEffort,
        };
      }
      case "appearance": {
        const appearance = this.view.getAppearanceValues();
        return {
          themeId: patch?.themeId ?? appearance.themeId,
          uiLanguage: patch?.uiLanguage ?? appearance.uiLanguage,
          accentColor: patch?.accentColor ?? appearance.accentColor,
          uiFontScale: patch?.uiFontScale ?? appearance.uiFontScale,
          chatFontScale: patch?.chatFontScale ?? appearance.chatFontScale,
        };
      }
      case "sidebar-nav": {
        return {
          sidebarNav: normalizeSidebarNavConfig(
            patch?.sidebarNav ?? this.view.getSidebarNavValues(),
          ),
        };
      }
      case "agent": {
        const agentValues = this.view.getAgentValues();
        return {
          contextLimitTokens:
            patch?.contextLimitTokens ?? agentValues.contextLimitTokens,
          compactTriggerRatio:
            patch?.compactTriggerRatio ?? agentValues.compactTriggerRatio,
          iterationProtectRawIterationCount:
            patch?.iterationProtectRawIterationCount ??
            agentValues.iterationProtectRawIterationCount,
          iterationProtectTokenRatio:
            patch?.iterationProtectTokenRatio ?? agentValues.iterationProtectTokenRatio,
          maxModelIterations: patch?.maxModelIterations ?? agentValues.maxModelIterations,
          maxTurnTokens: patch?.maxTurnTokens ?? agentValues.maxTurnTokens,
          llmRequestTimeoutMs:
            patch?.llmRequestTimeoutMs ?? agentValues.llmRequestTimeoutMs,
          llmUserAgentName:
            patch?.llmUserAgentName ?? agentValues.llmUserAgentName,
          toolStatsEnabled:
            patch?.toolStatsEnabled ?? agentValues.toolStatsEnabled,
          environmentContext:
            patch?.environmentContext ?? agentValues.environmentContext,
        };
      }
      case "user":
        return {
          userMemoryAutoExtract:
            patch?.userMemoryAutoExtract ??
            this.view.getMemoryValues().userMemoryAutoExtract,
        };
      case "safety": {
        const autoDecide = this.view.getAutoDecideValues();
        return {
          autoDecideApprovals:
            patch?.autoDecideApprovals ?? autoDecide.autoDecideApprovals,
          autoDecideStrictness:
            patch?.autoDecideStrictness ?? autoDecide.autoDecideStrictness,
        };
      }
      case "remote":
        return null;
      case "update":
        return null;
      case "storage":
        return null;
      case "backup":
        return null;
    }
  }

  private applySaved(
    saved: Awaited<
      ReturnType<NonNullable<Window["jellybot"]>["saveWorkspaceSettings"]>
    >,
    card: SettingCardId,
    options: PersistOptions = {},
  ): void {
    const selectedStill = saved.providers.some(
      (p) => p.id === this.view.getSelectedProviderId(),
    )
      ? this.view.getSelectedProviderId()
      : saved.activeProviderId;
    const imageGenProviders = saved.imageGenProviders ?? [];
    const activeImageGenProviderId =
      saved.activeImageGenProviderId || imageGenProviders[0]?.id || "";
    this.current = {
      providers: saved.providers.map(toProviderForm),
      activeProviderId: saved.activeProviderId,
      selectedProviderId: selectedStill,
      apiKeyConfiguredByProviderId: {
        ...this.current.apiKeyConfiguredByProviderId,
      },
      visionProviderId: saved.visionProviderId ?? null,
      inlineCompletionProviderId: saved.inlineCompletionProviderId ?? null,
      imageGenProviders: imageGenProviders.map((p) => {
        const apiProtocol = normalizeImageGenApiProtocol(p.apiProtocol);
        return {
          id: p.id,
          name: p.name,
          baseUrl: p.baseUrl,
          modelId: p.modelId,
          ...(apiProtocol ? { apiProtocol } : {}),
          rawEndpoint: p.rawEndpoint === true,
          ...(typeof p.watermark === "boolean"
            ? { watermark: p.watermark }
            : {}),
          ...(p.imageInput === "base64" || p.imageInput === "url"
            ? { imageInput: p.imageInput }
            : {}),
        };
      }),
      activeImageGenProviderId,
      selectedImageGenProviderId:
        imageGenProviders.some(
          (p) => p.id === this.view.getSelectedImageGenProviderId(),
        )
          ? this.view.getSelectedImageGenProviderId()
          : activeImageGenProviderId,
      imageGenApiKeyConfiguredByProviderId: {
        ...this.current.imageGenApiKeyConfiguredByProviderId,
      },
      objectStorage: saved.objectStorage
        ? {
            provider: saved.objectStorage.provider,
            region: saved.objectStorage.region,
            bucket: saved.objectStorage.bucket,
            accessKeyId: saved.objectStorage.accessKeyId,
            endpoint: saved.objectStorage.endpoint ?? "",
            keyPrefix: saved.objectStorage.keyPrefix ?? "",
            urlMode:
              saved.objectStorage.urlMode === "public"
                ? "public"
                : "presigned",
            enabled: saved.objectStorage.enabled !== false,
          }
        : null,
      objectStorageSecretConfigured: this.current.objectStorageSecretConfigured,
      fullPermissionsDefault: saved.fullPermissionsDefault,
      autoSkillSummarizeDefault: saved.autoSkillSummarizeDefault,
      autoApproveSkillUpdates: saved.autoApproveSkillUpdates === true,
      autoDecideApprovals: saved.autoDecideApprovals === true,
      autoDecideStrictness:
        saved.autoDecideStrictness === "cautious" ||
        saved.autoDecideStrictness === "aggressive"
          ? saved.autoDecideStrictness
          : "standard",
      composerInfinite: saved.composerInfinite,
      reasoningEffort: saved.reasoningEffort ?? "low",
      contextLimitTokens: saved.contextLimitTokens,
      compactTriggerRatio: saved.compactTriggerRatio,
      iterationProtectRawIterationCount: saved.iterationProtectRawIterationCount,
      iterationProtectTokenRatio: saved.iterationProtectTokenRatio,
      maxModelIterations: saved.maxModelIterations,
      maxTurnTokens: saved.maxTurnTokens,
      llmRequestTimeoutMs: saved.llmRequestTimeoutMs,
      llmUserAgentName: saved.llmUserAgentName,
      toolStatsEnabled: saved.toolStatsEnabled,
      virtualCursorEnabled: saved.virtualCursorEnabled,
      pointerTakeoverEnabled: saved.pointerTakeoverEnabled,
      computerUseToolsIncluded: saved.computerUseToolsIncluded,
      computerUseShortcutsEnabled: saved.computerUseShortcutsEnabled,
      browserAutoSaveLogins: saved.browserAutoSaveLogins,
      devMode: normalizeDevModePreferences(saved.devMode),
      environmentContext: {
        workspace: saved.environmentContext.workspace,
        timezone: saved.environmentContext.timezone,
        locale: saved.environmentContext.locale,
        location: saved.environmentContext.location,
        repository: saved.environmentContext.repository !== false,
      },
      userMemoryAutoExtract: saved.userMemoryAutoExtract,
      userMemoryProfile: this.current.userMemoryProfile,
      userMemoryUpdatedAt: this.current.userMemoryUpdatedAt,
      themeId: saved.themeId,
      uiLanguage: saved.uiLanguage === "zh" ? "zh" : "en",
      accentColor: saved.accentColor ?? "auto",
      uiFontScale: saved.uiFontScale ?? 1,
      chatFontScale: saved.chatFontScale ?? 1,
      sidebarNav: normalizeSidebarNavConfig(saved.sidebarNav),
    };
    this.projectMemoryAutoExtract = saved.projectMemoryAutoExtract !== false;
    setDevModePreferences(this.current.devMode);
    if (this.current.sidebarNav) setSidebarNavConfig(this.current.sidebarNav);
    if (options.refreshForm) {
      this.view.setForm(this.current);
    } else if (card === "providers") {
      this.view.refreshProviderList();
    } else if (card === "imagegen") {
      this.view.syncImageGenState(
        this.current.imageGenProviders,
        this.current.activeImageGenProviderId,
        this.current.selectedImageGenProviderId,
      );
    }
    this.view.setCardStatus(card, t("Saved"), "ok");
    if (card === "providers") {
      setProvidersState({
        providers: this.current.providers,
        activeProviderId: this.current.activeProviderId,
      });
    }
  }

  private async persistWorkspace(
    card: SettingCardId,
    patch?: Parameters<SettingController["buildCardPatch"]>[1],
    options: PersistOptions = {},
  ): Promise<boolean> {
    const quiet = options.quiet === true;
    const reportValidation = options.reportValidation !== false;
    if (!this.hydrated) {
      return false;
    }
    const bridge = requireBridge();
    if (typeof bridge.saveWorkspaceSettings !== "function") {
      this.view.setCardStatus(
        card,
        t("Restart the app to enable saving settings (preload outdated)"),
        "error",
      );
      return false;
    }

    const next = this.buildCardPatch(card, patch);
    if (!next) return false;

    if (card === "providers") {
      const providers = next.providers as Array<{
        name: string;
        baseUrl: string;
        modelId: string;
      }>;
      if (!Array.isArray(providers) || providers.length === 0) {
        if (reportValidation) {
          this.view.setCardStatus(card, t("Keep at least one provider"), "error");
        }
        return false;
      }
      for (const p of providers) {
        if (!p.name.trim() || !p.baseUrl.trim() || !p.modelId.trim()) {
          if (reportValidation) {
            this.view.setCardStatus(
              card,
              t("Each provider needs name, base URL, and model ID"),
              "error",
            );
          }
          return false;
        }
      }
    }
    if (card === "imagegen") {
      const providers = next.imageGenProviders as Array<{
        name?: string;
        baseUrl?: string;
        modelId?: string;
      }>;
      for (const imageGen of providers ?? []) {
        if (
          !imageGen.name?.trim() ||
          !imageGen.baseUrl?.trim() ||
          !imageGen.modelId?.trim()
        ) {
        if (reportValidation) {
          this.view.setCardStatus(
            card,
            t("Each image profile needs name, base URL, and model ID"),
            "error",
          );
        }
        return false;
        }
      }
    }

    if (!quiet) this.view.setBusy(card);
    this.view.setCardStatus(card, null);
    try {
      const saved = await bridge.saveWorkspaceSettings(
        next as Parameters<
          NonNullable<Window["jellybot"]>["saveWorkspaceSettings"]
        >[0],
      );
      try {
        const snap = await bridge.getSettingsSnapshot();
        this.current.apiKeyConfiguredByProviderId = {
          ...snap.apiKeyConfiguredByProviderId,
        };
        for (const provider of saved.imageGenProviders ?? []) {
          this.current.imageGenApiKeyConfiguredByProviderId[provider.id] =
            snap.apiKeyConfiguredByProviderId[provider.id] === true;
        }
      } catch {
      }
      this.applySaved(saved, card, options);
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.view.setCardStatus(card, message, "error");
      return false;
    } finally {
      if (!quiet) this.view.setBusy(null);
    }
  }

  private async saveProviders(): Promise<boolean> {
    if (!this.view.validateResponsesTools()) {
      this.view.setCardStatus("providers", this.view.responsesToolsInput.validationMessage, "error");
      return false;
    }
    const ok = await this.persistWorkspace(
      "providers",
      {
        providers: this.view.getProvidersDraft(),
        activeProviderId: this.view.getActiveProviderId(),
      },
      { quiet: false, reportValidation: true },
    );
    if (ok) this.providersDirty = false;
    return ok;
  }

  private async saveProvidersWithDraftKey(): Promise<void> {
    this.view.commitSelectedDetailToModel();
    const ok = await this.saveProviders();
    if (!ok) return;
    const providerId = this.view.getSelectedProviderId();
    const draft = this.view.getApiKeyDraft().trim();
    if (providerId && draft) {
      await this.saveApiKey(providerId, draft);
    }
  }

  private async saveVision(): Promise<void> {
    const visionProviderId = this.view.getVisionSelectedId() || null;
    this.current.visionProviderId = visionProviderId;
    await this.persistWorkspace(
      "vision",
      { visionProviderId },
      { quiet: true, reportValidation: false },
    );
  }

  private async saveCompletion(): Promise<void> {
    const inlineCompletionProviderId =
      this.view.getCompletionSelectedId() || null;
    this.current.inlineCompletionProviderId = inlineCompletionProviderId;
    await this.persistWorkspace(
      "completion",
      { inlineCompletionProviderId },
      { quiet: true, reportValidation: false },
    );
  }

  private async saveImageGen(): Promise<boolean> {
    const drafts = this.view.getImageGenProvidersDraft();
    for (const draft of drafts) {
      if (!draft.baseUrl.trim() || !draft.modelId.trim()) {
        this.view.setCardStatus(
          "imagegen",
          t("Each image profile needs a base URL and model ID"),
          "error",
        );
        return false;
      }
    }
    this.current.imageGenProviders = drafts;
    const ok = await this.persistWorkspace(
      "imagegen",
      {
        imageGenProviders: drafts,
        activeImageGenProviderId: this.view.getActiveImageGenProviderId(),
      },
      { quiet: false, reportValidation: true },
    );
    if (ok) this.imageGenDirty = false;
    return ok;
  }

  private async saveImageGenWithDraftKey(): Promise<void> {
    this.view.commitSelectedImageGenDetailToModel();
    const ok = await this.saveImageGen();
    if (!ok) return;
    if (this.view.getImageGenApiKeyDraft().trim()) {
      await this.saveImageGenApiKey();
    }
  }

  private addImageGenProvider(): void {
    const drafts = this.view.getImageGenProvidersDraft();
    const id = newLocalId();
    drafts.push({
      id,
      name: `ImageGen ${drafts.length + 1}`,
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      modelId: "cogview-4-250304",
      rawEndpoint: false,
    });
    this.view.setImageGenProvidersLocal(
      drafts,
      id,
      this.view.getActiveImageGenProviderId() || id,
    );
    this.enqueuePersist(() => this.saveImageGen());
  }

  private deleteSelectedImageGenProvider(): void {
    const selectedId = this.view.getSelectedImageGenProviderId();
    if (!selectedId) return;
    this.cancelCardSave("imagegen");
    const drafts = this.view
      .getImageGenProvidersDraft()
      .filter((p) => p.id !== selectedId);
    let activeId = this.view.getActiveImageGenProviderId();
    if (activeId === selectedId) {
      activeId = drafts[0]?.id ?? "";
    }
    this.view.setImageGenProvidersLocal(
      drafts,
      drafts[0]?.id ?? "",
      activeId,
    );
    this.enqueuePersist(() => this.saveImageGen());
  }

  private async setActiveImageGenProvider(): Promise<void> {
    const providerId = this.view.getSelectedImageGenProviderId();
    if (!providerId) return;
    if (providerId === this.view.getActiveImageGenProviderId()) return;
    const drafts = this.view.getImageGenProvidersDraft();
    if (!drafts.some((p) => p.id === providerId)) return;
    const ok = await this.persistWorkspace(
      "imagegen",
      {
        imageGenProviders: drafts,
        activeImageGenProviderId: providerId,
      },
      { quiet: true },
    );
    if (ok) {
      this.view.setCardStatus("imagegen", t("Active profile updated"), "ok");
    }
  }

  private bindObjectStorageAutoSave(): void {
    const schedule = (): void => {
      this.scheduleCardSave("objectstorage", () => this.saveObjectStorage());
    };
    for (const el of [
      this.view.objectStorageRegionInput,
      this.view.objectStorageBucketInput,
      this.view.objectStorageAccessKeyIdInput,
      this.view.objectStorageEndpointInput,
      this.view.objectStorageKeyPrefixInput,
    ]) {
      el.addEventListener("input", schedule);
    }
    this.view.objectStorageProviderSelect.addEventListener("change", schedule);
    this.view.objectStorageUrlModeSelect.addEventListener("change", schedule);
    this.view.objectStorageEnabledToggle.addEventListener("change", schedule);
    this.view.objectStorageSecretInput.addEventListener("blur", () => {
      if (this.view.getObjectStorageSecretDraft().trim()) {
        this.enqueuePersist(() => this.saveObjectStorageSecret());
      }
    });
    this.view.objectStorageSecretInput.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          (event.target as HTMLInputElement).blur();
        }
      },
    );
  }

  private toObjectStoragePayload(
    draft: SettingObjectStorageForm,
  ): ObjectStorageConfig {
    return {
      provider: draft.provider,
      region: draft.region,
      bucket: draft.bucket,
      accessKeyId: draft.accessKeyId,
      ...(draft.endpoint ? { endpoint: draft.endpoint } : {}),
      ...(draft.keyPrefix ? { keyPrefix: draft.keyPrefix } : {}),
      urlMode: draft.urlMode,
      enabled: draft.enabled,
    };
  }

  private extractGoogleServiceAccountEmail(secret: string): string | null {
    const trimmed = secret.trim();
    if (!trimmed.startsWith("{")) return null;
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (
        typeof parsed.private_key === "string" &&
        parsed.private_key.includes("PRIVATE KEY") &&
        typeof parsed.client_email === "string" &&
        parsed.client_email.trim()
      ) {
        return parsed.client_email.trim();
      }
    } catch {
    }
    return null;
  }

  private async saveObjectStorage(): Promise<void> {
    const draft = this.view.getObjectStorageDraft();
    if (!draft) {
      const provider = this.view.objectStorageProviderSelect.value;
      const isAzure = provider === "azure";
      const isGoogle = provider === "gcs" || provider === "firebase";
      const needsRegion = !isAzure && !isGoogle;
      const wiped = !needsRegion
        ? !this.view.objectStorageBucketInput.value.trim() &&
          !this.view.objectStorageAccessKeyIdInput.value.trim()
        : !this.view.objectStorageRegionInput.value.trim() &&
          !this.view.objectStorageBucketInput.value.trim() &&
          !this.view.objectStorageAccessKeyIdInput.value.trim();
      if (wiped) {
        await this.persistWorkspace(
          "objectstorage",
          { objectStorage: null },
          { quiet: true, reportValidation: false },
        );
        return;
      }
      this.view.setCardStatus(
        "objectstorage",
        isAzure
          ? t("Container and Storage Account are required before the config is saved")
          : isGoogle
            ? t("Bucket and Access Key / Service Account are required before the config is saved")
            : t("Region, Bucket, and Access Key ID are all required before the config is saved"),
        "error",
      );
      return;
    }
    await this.persistWorkspace(
      "objectstorage",
      { objectStorage: draft },
      { quiet: true, reportValidation: false },
    );
    this.view.setCardStatus("objectstorage", null);
  }

  private async clearObjectStorage(): Promise<void> {
    this.cancelCardSave("objectstorage");
    const ok = await this.persistWorkspace(
      "objectstorage",
      { objectStorage: null },
      { quiet: true },
    );
    if (ok) {
      this.view.fillObjectStorageDetail(null);
    }
  }

  private async saveObjectStorageSecret(): Promise<void> {
    const draft = this.view.getObjectStorageSecretDraft().trim();
    if (!draft) return;
    const bridge = requireBridge();
    if (typeof bridge.setApiKey !== "function") {
      this.view.setCardStatus(
        "objectstorage",
        t("Restart the app to enable Secret save (preload outdated)"),
        "error",
      );
      return;
    }
    this.view.setBusy("objectstorage");
    this.view.setCardStatus("objectstorage", null);
    try {
      const result = await bridge.setApiKey({
        providerId: OBJECT_STORAGE_CREDENTIAL_ID,
        apiKey: draft,
      });
      this.current.objectStorageSecretConfigured = result.apiKeyConfigured;
      this.view.clearObjectStorageSecretDraft();
      this.view.setObjectStorageSecretConfigured(result.apiKeyConfigured);
      const provider = this.view.objectStorageProviderSelect.value;
      const isAzure = provider === "azure";
      const isGoogle = provider === "gcs" || provider === "firebase";
      let autoFilledEmail = false;
      if (isGoogle && !this.view.objectStorageAccessKeyIdInput.value.trim()) {
        const email = this.extractGoogleServiceAccountEmail(draft);
        if (email) {
          this.view.objectStorageAccessKeyIdInput.value = email;
          autoFilledEmail = true;
        }
      }
      const nextDraft = this.view.getObjectStorageDraft();
      if (!nextDraft) {
        this.view.setCardStatus(
          "objectstorage",
          isAzure
            ? t("Secret saved, but Container / Storage Account are still required to save the config")
            : isGoogle
              ? t("Secret saved, but Bucket / Access Key / Service Account are still required to save the config")
              : t("Secret saved, but Region / Bucket / Access Key ID are still required to save the config"),
          "error",
        );
      } else {
        if (autoFilledEmail) {
          await this.persistWorkspace(
            "objectstorage",
            { objectStorage: nextDraft },
            { quiet: true, reportValidation: false },
          );
        }
        this.view.setCardStatus(
          "objectstorage",
          t("Secret key saved securely"),
          "ok",
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.view.setCardStatus("objectstorage", message, "error");
    } finally {
      this.view.setBusy(null);
    }
  }

  private async clearObjectStorageSecret(): Promise<void> {
    const bridge = requireBridge();
    this.view.setBusy("objectstorage");
    this.view.setCardStatus("objectstorage", null);
    try {
      const result = await bridge.setApiKey({
        providerId: OBJECT_STORAGE_CREDENTIAL_ID,
        clear: true,
      });
      this.current.objectStorageSecretConfigured = result.apiKeyConfigured;
      this.view.clearObjectStorageSecretDraft();
      this.view.setObjectStorageSecretConfigured(result.apiKeyConfigured);
      this.view.setCardStatus("objectstorage", t("Secret key removed"), "ok");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.view.setCardStatus("objectstorage", message, "error");
    } finally {
      this.view.setBusy(null);
    }
  }

  private async testObjectStorage(): Promise<void> {
    const bridge = requireBridge();
    if (typeof bridge.testObjectStorage !== "function") {
      this.view.setCardStatus(
        "objectstorage",
        t("Restart the app to enable Test connection (preload outdated)"),
        "error",
      );
      return;
    }
    const draft = this.view.getObjectStorageDraft();
    if (draft) {
      await this.persistWorkspace(
        "objectstorage",
        { objectStorage: draft },
        { quiet: true, reportValidation: false },
      );
    }
    this.view.setBusy("objectstorage");
    this.view.setCardStatus("objectstorage", t("Testing connection…"), "info");
    try {
      const result = await bridge.testObjectStorage(
        draft ? { objectStorage: this.toObjectStoragePayload(draft) } : undefined,
      );
      if (result.ok) {
        this.view.setCardStatus("objectstorage", result.message, "ok");
      } else {
        this.view.setCardStatus("objectstorage", result.message, "error");
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.view.setCardStatus("objectstorage", message, "error");
    } finally {
      this.view.setBusy(null);
    }
  }

  private async exportBackup(): Promise<void> {
    const bridge = requireBridge();
    if (typeof bridge.exportSettingsBackup !== "function") {
      this.view.setCardStatus(
        "backup",
        t("Restart the app to enable backup export (preload outdated)"),
        "error",
      );
      return;
    }
    const passphrase = await showTextPromptDialog({
      title: t("Export backup"),
      message:
        t("Encrypts providers, API keys, tools & MCP servers, CoCo settings, skills, user memory, and FSM graphs into one file. Keep the passphrase safe — it cannot be recovered."),
      password: true,
      confirm: true,
      confirmLabel: t("Export…"),
      validate: (value) =>
        value.length < 6 ? "Passphrase must be at least 6 characters" : null,
    });
    if (!passphrase) {
      return;
    }
    this.view.setBusy("backup");
    this.view.setCardStatus("backup", null);
    this.view.setBackupWorking(true);
    try {
      const result = await bridge.exportSettingsBackup(passphrase);
      if (result.ok) {
        this.view.setCardStatus(
          "backup",
          t("Backup exported to {value}", { value: result.path ?? "" }),
          "ok",
        );
      } else if (result.canceled) {
        this.view.setCardStatus("backup", null);
      } else {
        this.view.setCardStatus(
          "backup",
          result.error ?? t("Export failed"),
          "error",
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.view.setCardStatus("backup", message, "error");
    } finally {
      this.view.setBackupWorking(false);
      this.view.setBusy(null);
    }
  }

  private async chooseBackupFile(): Promise<void> {
    const bridge = requireBridge();
    if (typeof bridge.importBackupSummary !== "function") {
      this.view.setCardStatus(
        "backup",
        t("Restart the app to enable backup import (preload outdated)"),
        "error",
      );
      return;
    }
    this.view.setBusy("backup");
    try {
      const result = await bridge.importBackupSummary();
      if (result.ok && result.path) {
        this.view.setBackupSummary({
          path: result.path,
          sections: result.sections ?? [],
          exportedAt: result.exportedAt ?? "",
          appVersion: result.appVersion ?? "",
        });
      } else if (!result.canceled) {
        this.view.setBackupSummary(null);
        this.view.setCardStatus(
          "backup",
          result.error ?? t("Could not read backup file"),
          "error",
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.view.setCardStatus("backup", message, "error");
    } finally {
      this.view.setBusy(null);
    }
  }

  private async applyBackup(): Promise<void> {
    const bridge = requireBridge();
    if (typeof bridge.applySettingsBackup !== "function") {
      this.view.setCardStatus(
        "backup",
        t("Restart the app to enable backup import (preload outdated)"),
        "error",
      );
      return;
    }
    const path = this.view.getBackupImportPath();
    if (!path) {
      this.view.setCardStatus("backup", t("Choose a backup file first"), "error");
      return;
    }
    const passphrase = await showTextPromptDialog({
      title: t("Apply backup"),
      message:
        t("This replaces the current settings; existing files are backed up first. Restart the app afterwards to reconnect MCP servers."),
      password: true,
      confirmLabel: t("Apply"),
      validate: (value) => (value ? null : "Enter the passphrase"),
    });
    if (!passphrase) {
      return;
    }
    this.view.setBusy("backup");
    this.view.setCardStatus("backup", null);
    this.view.setBackupWorking(true);
    try {
      const result = await bridge.applySettingsBackup(path, passphrase);
      if (result.ok) {
        const notes = [
          `Backup applied (${result.applied?.length ?? 0} sections). Restart the app to reconnect MCP servers.`,
        ];
        if (result.warnings?.length) {
          notes.push(result.warnings.join("; "));
        }
        this.view.setCardStatus("backup", notes.join(" "), "ok");
        await this.refresh();
        const appearance = this.view.getAppearanceValues();
        applyTheme(
          appearance.themeId,
          appearance.accentColor === "auto" ? null : appearance.accentColor,
        );
        applyFontScales({
          ui: appearance.uiFontScale,
          chat: appearance.chatFontScale,
        });
        this.view.refreshEditorPreview();
        this.view.accentPicker.refresh();
      } else {
        this.view.setCardStatus(
          "backup",
          result.error ?? t("Import failed"),
          "error",
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.view.setCardStatus("backup", message, "error");
    } finally {
      this.view.setBackupWorking(false);
      this.view.setBusy(null);
    }
  }

  private async saveApiKey(providerId: string, draft: string): Promise<void> {
    if (!providerId) {
      this.view.setCardStatus("providers", t("Select a provider first"), "error");
      return;
    }
    const bridge = requireBridge();
    if (typeof bridge.setApiKey !== "function") {
      this.view.setCardStatus(
        "providers",
        t("Restart the app to enable API key save (preload outdated)"),
        "error",
      );
      return;
    }
    this.view.setBusy("providers");
    this.view.setCardStatus("providers", null);
    try {
      const result = await bridge.setApiKey({ providerId, apiKey: draft });
      this.current.apiKeyConfiguredByProviderId[providerId] =
        result.apiKeyConfigured;
      if (providerId === this.view.getSelectedProviderId()) {
        if (this.view.getApiKeyDraft().trim() === draft) this.view.clearApiKeyDraft();
        this.view.setCardStatus("providers", t("API key saved securely"), "ok");
      }
      this.view.setApiKeyConfigured(result.apiKeyConfigured, providerId);
      setProvidersState(getProvidersState());
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.view.setCardStatus("providers", message, "error");
    } finally {
      this.view.setBusy(null);
    }
  }

  private async clearApiKey(): Promise<void> {
    const providerId = this.view.getSelectedProviderId();
    if (!providerId) return;
    const confirmed = await showConfirm(t("Clear the saved API key for this profile?"), {
      title: t("Clear saved API key"),
      confirmLabel: t("Clear key"),
      destructive: true,
    });
    if (!confirmed || this.disposed || providerId !== this.view.getSelectedProviderId()) return;
    const bridge = requireBridge();
    if (typeof bridge.setApiKey !== "function") {
      this.view.setCardStatus(
        "providers",
        t("Restart the app to enable API key clear (preload outdated)"),
        "error",
      );
      return;
    }
    this.view.setBusy("providers");
    this.view.setCardStatus("providers", null);
    try {
      const result = await bridge.setApiKey({ providerId, clear: true });
      this.current.apiKeyConfiguredByProviderId[providerId] =
        result.apiKeyConfigured;
      if (providerId === this.view.getSelectedProviderId()) {
        this.view.clearApiKeyDraft();
        this.view.setCardStatus("providers", t("API key removed"), "ok");
      }
      this.view.setApiKeyConfigured(result.apiKeyConfigured, providerId);
      setProvidersState(getProvidersState());
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.view.setCardStatus("providers", message, "error");
    } finally {
      this.view.setBusy(null);
    }
  }

  private async saveImageGenApiKey(): Promise<void> {
    const draft = this.view.getImageGenApiKeyDraft().trim();
    if (!draft) {
      return;
    }
    const providerId = this.view.getSelectedImageGenProviderId();
    if (!providerId) {
      this.view.setCardStatus(
        "imagegen",
        t("Select an image profile first"),
        "error",
      );
      return;
    }
    const bridge = requireBridge();
    if (typeof bridge.setApiKey !== "function") {
      this.view.setCardStatus(
        "imagegen",
        t("Restart the app to enable API key save (preload outdated)"),
        "error",
      );
      return;
    }
    this.view.setBusy("imagegen");
    this.view.setCardStatus("imagegen", null);
    try {
      const result = await bridge.setApiKey({
        providerId,
        apiKey: draft,
      });
      this.current.imageGenApiKeyConfiguredByProviderId[providerId] =
        result.apiKeyConfigured;
      this.view.clearImageGenApiKeyDraft();
      this.view.setImageGenApiKeyConfigured(
        providerId,
        result.apiKeyConfigured,
      );
      this.view.setCardStatus("imagegen", t("API key saved securely"), "ok");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.view.setCardStatus("imagegen", message, "error");
    } finally {
      this.view.setBusy(null);
    }
  }

  private async clearImageGenApiKey(): Promise<void> {
    const providerId = this.view.getSelectedImageGenProviderId();
    if (!providerId) return;
    const bridge = requireBridge();
    if (typeof bridge.setApiKey !== "function") {
      this.view.setCardStatus(
        "imagegen",
        t("Restart the app to enable API key clear (preload outdated)"),
        "error",
      );
      return;
    }
    this.view.setBusy("imagegen");
    this.view.setCardStatus("imagegen", null);
    try {
      const result = await bridge.setApiKey({
        providerId,
        clear: true,
      });
      this.current.imageGenApiKeyConfiguredByProviderId[providerId] =
        result.apiKeyConfigured;
      this.view.clearImageGenApiKeyDraft();
      this.view.setImageGenApiKeyConfigured(
        providerId,
        result.apiKeyConfigured,
      );
      this.view.setCardStatus(
        "imagegen",
        t("API key removed"),
        "ok",
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.view.setCardStatus("imagegen", message, "error");
    } finally {
      this.view.setBusy(null);
    }
  }

  private async savePermissions(): Promise<void> {
    const {
      fullPermissionsDefault,
      autoSkillSummarizeDefault,
      autoApproveSkillUpdates,
    } = this.view.getPermissionsValues();
    const composer = this.view.getComposerDefaultsValues();
    await this.persistWorkspace(
      "permissions",
      {
        fullPermissionsDefault,
        autoSkillSummarizeDefault,
        autoApproveSkillUpdates,
        composerInfinite: composer.composerInfinite,
        reasoningEffort: composer.reasoningEffort,
      },
      { quiet: true },
    );
  }

  private async saveComposerDefaults(): Promise<void> {
    const values = this.view.getComposerDefaultsValues();
    const {
      fullPermissionsDefault,
      autoSkillSummarizeDefault,
      autoApproveSkillUpdates,
    } = this.view.getPermissionsValues();
    const ok = await this.persistWorkspace(
      "permissions",
      {
        fullPermissionsDefault,
        autoSkillSummarizeDefault,
        autoApproveSkillUpdates,
        composerInfinite: values.composerInfinite,
        reasoningEffort: values.reasoningEffort,
      },
      { quiet: true },
    );
    if (ok) {
      seedComposerPrefsDefaults({
        infinite: values.composerInfinite,
        reasoningEffort: values.reasoningEffort,
      });
    }
  }

  private async saveSidebarNav(): Promise<boolean> {
    const sidebarNav = this.view.getSidebarNavValues();
    const ok = await this.persistWorkspace(
      "sidebar-nav",
      { sidebarNav },
      { quiet: true },
    );
    if (!ok) {
      const fallback = normalizeSidebarNavConfig(this.current.sidebarNav);
      setSidebarNavConfig(fallback);
      this.view.sidebarNavCard.setValue(fallback);
    }
    return ok;
  }

  private async saveAppearance(): Promise<boolean> {
    const { themeId, uiLanguage, accentColor, uiFontScale, chatFontScale } =
      this.view.getAppearanceValues();
    const ok = await this.persistWorkspace(
      "appearance",
      { themeId, uiLanguage, accentColor, uiFontScale, chatFontScale },
      { quiet: true },
    );
    if (!ok) {
      applyTheme(
        getTheme(this.current.themeId).id,
        this.current.accentColor === "auto" ? null : this.current.accentColor,
      );
      applyFontScales({
        ui: this.current.uiFontScale,
        chat: this.current.chatFontScale,
      });
      this.view.setForm(this.current);
      this.view.accentPicker.refresh();
    }
    return ok;
  }

  private async saveAgent(): Promise<void> {
    const {
      contextLimitTokens,
      compactTriggerRatio,
      iterationProtectRawIterationCount,
      iterationProtectTokenRatio,
      maxModelIterations,
      maxTurnTokens,
      llmRequestTimeoutMs,
      llmUserAgentName,
      toolStatsEnabled,
      environmentContext,
    } = this.view.getAgentValues();
    if (!Number.isFinite(contextLimitTokens) || contextLimitTokens < 1024) {
      return;
    }
    if (
      !Number.isFinite(iterationProtectRawIterationCount) ||
      iterationProtectRawIterationCount < 1
    ) {
      return;
    }
    if (
      !Number.isFinite(iterationProtectTokenRatio) ||
      iterationProtectTokenRatio <= 0 ||
      iterationProtectTokenRatio > 0.9
    ) {
      return;
    }
    if (
      !Number.isFinite(compactTriggerRatio) ||
      compactTriggerRatio < 0.5 ||
      compactTriggerRatio > 0.95
    ) {
      return;
    }
    if (!Number.isFinite(maxModelIterations) || maxModelIterations < 1) {
      return;
    }
    if (!Number.isFinite(maxTurnTokens) || maxTurnTokens < 1) {
      return;
    }
    if (
      !Number.isFinite(llmRequestTimeoutMs) ||
      llmRequestTimeoutMs < 1_000 ||
      llmRequestTimeoutMs > 600_000
    ) {
      return;
    }
    await this.persistWorkspace(
      "agent",
      {
        contextLimitTokens: Math.floor(contextLimitTokens),
        compactTriggerRatio,
        iterationProtectRawIterationCount: Math.floor(iterationProtectRawIterationCount),
        iterationProtectTokenRatio,
        maxModelIterations: Math.floor(maxModelIterations),
        maxTurnTokens: Math.floor(maxTurnTokens),
        llmRequestTimeoutMs: Math.round(llmRequestTimeoutMs),
        llmUserAgentName,
        toolStatsEnabled,
        environmentContext,
      },
      { quiet: true },
    );
  }

  private async saveMemory(options: PersistOptions = {}): Promise<void> {
    const bridge = requireBridge();
    const values = this.view.getMemoryValues();
    const autoOk = await this.persistWorkspace(
      "user",
      {
        userMemoryAutoExtract: values.userMemoryAutoExtract,
      },
      { quiet: true, ...options },
    );
    if (!autoOk) return;

    if (typeof bridge.saveUserMemory !== "function") {
      this.view.setCardStatus(
        "user",
        t("Restart the app to enable saving memory (preload outdated)"),
        "error",
      );
      return;
    }

    try {
      const saved = await bridge.saveUserMemory({
        profile: values.userMemoryProfile,
      });
      this.current.userMemoryProfile = saved.profile;
      this.current.userMemoryUpdatedAt = saved.updatedAt;
      this.current.userMemoryAutoExtract = values.userMemoryAutoExtract;
      this.view.setCardStatus("user", t("Saved"), "ok");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.view.setCardStatus("user", message, "error");
    }
  }

  private async refreshStorageUsage(): Promise<void> {
    const bridge = requireBridge();
    try {
      if (typeof bridge.getStorageUsage !== "function") return;
      const usage = await bridge.getStorageUsage();
      this.view.setStorageUsage(usage);
    } catch {
      this.view.setStorageUsage(null);
    }
  }

  private async cleanupStorage(): Promise<void> {
    const bridge = requireBridge();
    this.view.setBusy("storage");
    this.view.setCardStatus("storage", null);
    try {
      if (
        typeof bridge.getStorageUsage !== "function" ||
        typeof bridge.cleanupStorage !== "function"
      ) {
        this.view.setCardStatus(
          "storage",
          t("Restart the app to enable cleanup (preload outdated)"),
          "error",
        );
        return;
      }
      const usage = await bridge.getStorageUsage();
      if (usage.totalBytes <= 0) {
        this.view.setCardStatus("storage", t("Nothing to clean"), "info");
        return;
      }
      const confirmed = await showConfirm(
        t("Delete {value} of logs, caches, backups, and temp files?", { value: formatBytes(usage.totalBytes) }),
        {
          title: t("Clean up storage"),
          confirmLabel: t("Delete"),
          destructive: true,
          detail: [
            `Logs (older than 7 days): ${formatBytes(usage.logs.bytes)}`,
            `App caches: ${formatBytes(usage.caches.bytes)}`,
            `Task backups: ${formatBytes(usage.backup.bytes)}`,
            `Temp leftovers: ${formatBytes(usage.tmp.bytes)}`,
            "",
            "Tasks, settings, skills, and memory are kept.",
          ].join("\n"),
        },
      );
      if (!confirmed) return;

      const result = await bridge.cleanupStorage();
      this.view.setStorageUsage(await bridge.getStorageUsage());
      this.view.setCardStatus(
        "storage",
        t("Freed {value}", { value: formatBytes(result.freedBytes) }),
        "ok",
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.view.setCardStatus("storage", message, "error");
    } finally {
      this.view.setBusy(null);
    }
  }

  private async clearMemory(): Promise<void> {
    const bridge = requireBridge();
    const confirmed = await showConfirm(t("Clear the durable user profile?"), {
      title: t("Clear USER.md"),
      detail: t("This cannot be undone. Auto-extract settings are kept."),
      confirmLabel: t("Clear"),
      destructive: true,
    });
    if (!confirmed) return;

    this.cancelCardSave("user");
    this.view.setBusy("user");
    this.view.setCardStatus("user", null);
    try {
      if (typeof bridge.clearUserMemory !== "function") {
        this.view.setCardStatus(
          "user",
          t("Restart the app to enable clearing memory (preload outdated)"),
          "error",
        );
        return;
      }
      const cleared = await bridge.clearUserMemory();
      this.current.userMemoryProfile = cleared.profile;
      this.current.userMemoryUpdatedAt = cleared.updatedAt;
      this.view.setUserMemoryProfile(cleared.profile);
      this.view.setCardStatus("user", t("Cleared"), "ok");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.view.setCardStatus("user", message, "error");
    } finally {
      this.view.setBusy(null);
    }
  }

}
