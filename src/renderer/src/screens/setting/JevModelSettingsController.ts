import type { DecisionApiProtocol } from "../../../../llm/apiProtocol.js";
import {
  DEFAULT_JEV_BASE_URL,
  DEFAULT_JEV_MODEL_ID,
  DEFAULT_JEV_PROVIDER_NAME,
  JEV_PROVIDER_ID,
} from "../../../../shared/jevDefaults.js";
import type { JevModelForm, JevModelSettingsView } from "./JevModelSettingsView.js";
import { t } from "../../../../i18n/t.js";

type JevBridge = Pick<
  NonNullable<Window["jellybot"]>,
  "getSettingsSnapshot" | "saveWorkspaceSettings" | "setApiKey" | "testJevModel"
>;

export class JevModelSettingsController {
  private profile: JevModelForm | null = null;
  private keyConfigured = false;
  private dirty = false;
  private busy = false;
  private chain: Promise<void> = Promise.resolve();
  private disposed = false;
  onChanged: () => void = () => {};

  constructor(
    private readonly view: JevModelSettingsView,
    private readonly bridge: () => JevBridge | undefined = () => window.jellybot,
  ) {
    view.addButton.addEventListener("click", () => this.add());
    view.saveButton.addEventListener("click", () => this.save());
    view.deleteButton.addEventListener("click", () => this.remove());
    view.clearKeyButton.addEventListener("click", () => this.clearKey());
    view.testButton.addEventListener("click", () => this.test());
    view.onFieldsChange(() => this.markDirty());
    view.apiKeyInput.addEventListener("input", () => this.markDirty());
    this.render();
  }

  async refresh(): Promise<void> {
    const bridge = this.bridge();
    if (!bridge) return;
    try {
      const snapshot = await bridge.getSettingsSnapshot();
      if (this.disposed) return;
      const saved = snapshot.settings.jevProvider;
      this.profile = saved
        ? {
            name: saved.name,
            baseUrl: saved.baseUrl,
            modelId: saved.modelId,
            ...(saved.apiProtocol === "systemone" || saved.apiProtocol === "gemini"
              ? { apiProtocol: saved.apiProtocol }
              : {}),
          }
        : null;
      this.keyConfigured = snapshot.apiKeyConfiguredByProviderId[JEV_PROVIDER_ID] === true;
      this.render();
    } catch (error) {
      if (!this.disposed) this.view.setStatus(this.message(error), "error");
    }
  }

  currentModel(): { baseUrl: string; modelId: string } | null {
    return this.profile ? { baseUrl: this.profile.baseUrl, modelId: this.profile.modelId } : null;
  }

  hasPendingSave(): boolean {
    return this.dirty;
  }

  applyDetected(input: {
    name: string;
    baseUrl: string;
    modelId: string;
    apiKey: string;
    apiProtocol?: DecisionApiProtocol;
    copyApiKeyFromProviderId?: string;
  }): void {
    this.dirty = false;
    const replaced = this.profile && this.profile.modelId !== input.modelId ? this.profile.modelId : null;
    this.profile = {
      name: input.name,
      baseUrl: input.baseUrl,
      modelId: input.modelId,
      ...(input.apiProtocol === "systemone" || input.apiProtocol === "gemini"
        ? { apiProtocol: input.apiProtocol }
        : {}),
    };
    this.render();
    this.enqueue(async () => {
      await this.persist();
      const bridge = this.bridge();
      const trimmedKey = input.apiKey.trim();
      const copyFrom = input.copyApiKeyFromProviderId?.trim();
      if (bridge && (trimmedKey || copyFrom)) {
        const result = await bridge.setApiKey(
          trimmedKey
            ? { providerId: JEV_PROVIDER_ID, apiKey: trimmedKey }
            : { providerId: JEV_PROVIDER_ID, copyFromProviderId: copyFrom! },
        );
        this.keyConfigured = result.apiKeyConfigured;
      }
      this.view.setStatus(
        replaced ? t("Decision model set to {modelId} (replaced {replaced}).", { modelId: input.modelId, replaced: replaced }) : t("Decision model set to {modelId}.", { modelId: input.modelId }),
        "ok",
      );
    });
  }

  destroy(): void {
    this.disposed = true;
    this.view.dispose();
  }

  private render(): void {
    this.view.render({ profile: this.profile, keyConfigured: this.keyConfigured, busy: this.busy });
    this.onChanged();
  }

  private enqueue(task: () => Promise<unknown>): void {
    this.chain = this.chain.then(async () => {
      if (this.disposed) return;
      this.busy = true;
      this.render();
      try {
        await task();
      } catch (error) {
        if (!this.disposed) this.view.setStatus(this.message(error), "error");
      } finally {
        this.busy = false;
        if (!this.disposed) this.render();
      }
    });
  }

  private add(): void {
    if (this.profile) return;
    this.profile = { name: DEFAULT_JEV_PROVIDER_NAME, baseUrl: DEFAULT_JEV_BASE_URL, modelId: DEFAULT_JEV_MODEL_ID };
    this.view.setStatus(null);
    this.render();
    this.enqueue(() => this.persist());
    this.view.apiKeyInput.focus();
  }

  private markDirty(): void {
    if (!this.profile) return;
    this.profile = this.view.readForm();
    this.dirty = true;
    this.view.setStatus(t("Unsaved changes"), "info");
  }

  private save(): void {
    if (!this.profile) return;
    this.profile = this.view.readForm();
    this.enqueue(async () => {
      const ok = await this.persist();
      if (!ok) return;
      if (this.view.hasApiKeyDraft()) {
        await this.saveKey();
      }
      this.dirty = false;
      this.view.setStatus(t("Saved"), "ok");
    });
  }

  private async persist(): Promise<boolean> {
    const bridge = this.bridge();
    if (!bridge || !this.profile) return false;
    const baseUrl = this.profile.baseUrl.trim();
    const modelId = this.profile.modelId.trim();
    if (!baseUrl || !modelId) {
      this.view.setStatus(t("Base URL and model ID are required."), "error");
      return false;
    }
    const apiProtocol =
      this.profile.apiProtocol === "systemone" || this.profile.apiProtocol === "gemini"
        ? this.profile.apiProtocol
        : undefined;
    const saved = await bridge.saveWorkspaceSettings({
      jevProvider: {
        id: JEV_PROVIDER_ID,
        name: this.profile.name.trim() || DEFAULT_JEV_PROVIDER_NAME,
        baseUrl,
        modelId,
        ...(apiProtocol ? { apiProtocol } : {}),
      },
    });
    if (this.disposed) return false;
    const next = saved.jevProvider;
    if (next) {
      this.profile = {
        name: next.name,
        baseUrl: next.baseUrl,
        modelId: next.modelId,
        ...(next.apiProtocol === "systemone" || next.apiProtocol === "gemini"
          ? { apiProtocol: next.apiProtocol }
          : {}),
      };
    }
    this.view.setStatus(t("Saved"), "ok");
    return true;
  }

  private async saveKey(): Promise<void> {
    const bridge = this.bridge();
    const draft = this.view.takeApiKeyDraft();
    if (!bridge || !draft) return;
    const result = await bridge.setApiKey({ providerId: JEV_PROVIDER_ID, apiKey: draft });
    this.keyConfigured = result.apiKeyConfigured;
    this.view.setStatus(t("API key saved"), "ok");
  }

  private clearKey(): void {
    this.enqueue(async () => {
      const bridge = this.bridge();
      if (!bridge) return;
      const result = await bridge.setApiKey({ providerId: JEV_PROVIDER_ID, clear: true });
      this.keyConfigured = result.apiKeyConfigured;
      this.view.setStatus(t("API key cleared"), "info");
    });
  }

  private remove(): void {
    this.dirty = false;
    this.enqueue(async () => {
      const bridge = this.bridge();
      if (!bridge) return;
      await bridge.saveWorkspaceSettings({ jevProvider: null });
      const result = await bridge.setApiKey({ providerId: JEV_PROVIDER_ID, clear: true });
      this.profile = null;
      this.keyConfigured = result.apiKeyConfigured;
      this.view.setStatus(t("Decision model removed. Computer Use is back to the default path."), "info");
    });
  }

  private test(): void {
    this.enqueue(async () => {
      const bridge = this.bridge();
      if (!bridge) return;
      this.view.setStatus(t("Testing…"), "info");
      const result = await bridge.testJevModel();
      this.view.setStatus(result.message, result.ok ? "ok" : "error");
    });
  }

  private message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
