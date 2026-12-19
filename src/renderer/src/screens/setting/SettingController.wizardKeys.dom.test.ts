import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";
import { parseHTML } from "linkedom";
import { withSettingsDefaults } from "../../../../settings/types.js";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
const originalLoad = Module._load;
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request.includes("?raw")) return "";
  if (request.includes("?url")) return request.slice(0, request.indexOf("?url"));
  return originalLoad.call(this, request, parent, isMain);
};

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  Event: dom.window.Event,
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
  CSS: { escape: (value: string) => value },
  ResizeObserver: class {
    observe() {}
    disconnect() {}
  },
  requestAnimationFrame: () => 0,
});
const textareaProto = Object.getPrototypeOf(dom.document.createElement("textarea"));
Object.assign(textareaProto, { setCustomValidity: () => {}, reportValidity: () => true });

const flushAsync = async (): Promise<void> => {
  for (let i = 0; i < 12; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

test("auto-detect wizard updates API key configured status for all added models, not only the first selected model", async () => {
  const storedKeys = new Map<string, string>();
  const setApiKeyCalls: Array<{ providerId?: string; apiKey?: string }> = [];

  Object.assign(dom.window, {
    jellybot: {
      onRemoteStatus: () => () => {},
      onLlmProvidersChanged: () => () => {},
      getSettingsSnapshot: async () => ({
        settings: withSettingsDefaults({}),
        promptDefaults: { userPrompt: "" },
        apiKeyConfiguredByProviderId: Object.fromEntries(
          [...storedKeys.keys()].map((id) => [id, true]),
        ),
        appVersion: "1.7.5",
      }),
      saveWorkspaceSettings: async (patch: Record<string, unknown>) =>
        withSettingsDefaults(patch),
      setApiKey: async (req: { providerId?: string; apiKey?: string; clear?: boolean }) => {
        setApiKeyCalls.push({ providerId: req.providerId, apiKey: req.apiKey });
        if (req.providerId && req.apiKey) storedKeys.set(req.providerId, req.apiKey);
        return { apiKeyConfigured: true };
      },
      getUpdateState: async () => ({
        currentVersion: "1.7.5",
        platform: "win32 x64",
        maintenance: null,
        check: null,
      }),
      onUpdateState: () => () => {},
    },
  });

  const { SettingView } = await import("./SettingView.js");
  const { SettingController } = await import("./SettingController.js");

  const view = new SettingView("models");
  const controller = new SettingController(view) as unknown as {
    hydrated: boolean;
    applyProviderWizardPick(pick: {
      apiProtocol: "auto";
      baseUrl: string;
      apiKey: string;
      models: string[];
    }): void;
  };
  controller.hydrated = true;

  controller.applyProviderWizardPick({
    apiProtocol: "auto",
    baseUrl: "https://api.example.com/v1",
    apiKey: "sk-detected-secret",
    models: ["model-alpha", "model-beta", "model-gamma"],
  });
  await flushAsync();

  assert.equal(setApiKeyCalls.length, 3, "every added model stores the wizard API key");
  assert.deepEqual(
    setApiKeyCalls.map((c) => c.apiKey),
    ["sk-detected-secret", "sk-detected-secret", "sk-detected-secret"],
  );

  // First added model is selected by default and displays configured status.
  assert.equal(view.modelIdInput.value, "model-alpha");
  assert.equal(view.apiKeyStatus.textContent, "Saved securely");
  assert.equal(view.clearApiKeyButton.hidden, false);

  // Clicking the second and third added models must also show "Saved securely".
  const rows = [...view.providerListEl.querySelectorAll<HTMLButtonElement>(".setting-provider-row")];
  const betaRow = rows.find((row) => row.title.includes("model-beta"));
  const gammaRow = rows.find((row) => row.title.includes("model-gamma"));
  assert.ok(betaRow, "second model row exists");
  assert.ok(gammaRow, "third model row exists");

  betaRow.dispatchEvent(new dom.window.Event("click"));
  assert.equal(view.modelIdInput.value, "model-beta");
  assert.equal(view.apiKeyStatus.textContent, "Saved securely");
  assert.equal(view.clearApiKeyButton.hidden, false);

  gammaRow.dispatchEvent(new dom.window.Event("click"));
  assert.equal(view.modelIdInput.value, "model-gamma");
  assert.equal(view.apiKeyStatus.textContent, "Saved securely");
  assert.equal(view.clearApiKeyButton.hidden, false);
});

test("switching to the second model while wizard API keys are still saving updates both models cleanly", async () => {
  const pendingResolvers: Array<() => void> = [];

  Object.assign(dom.window, {
    jellybot: {
      onRemoteStatus: () => () => {},
      onLlmProvidersChanged: () => () => {},
      getSettingsSnapshot: async () => ({
        settings: withSettingsDefaults({}),
        promptDefaults: { userPrompt: "" },
        apiKeyConfiguredByProviderId: {},
        appVersion: "1.7.5",
      }),
      saveWorkspaceSettings: async (patch: Record<string, unknown>) =>
        withSettingsDefaults(patch),
      setApiKey: () =>
        new Promise<{ apiKeyConfigured: boolean }>((resolve) => {
          pendingResolvers.push(() => resolve({ apiKeyConfigured: true }));
        }),
      getUpdateState: async () => ({
        currentVersion: "1.7.5",
        platform: "win32 x64",
        maintenance: null,
        check: null,
      }),
      onUpdateState: () => () => {},
    },
  });

  const { SettingView } = await import("./SettingView.js");
  const { SettingController } = await import("./SettingController.js");

  const view = new SettingView("models");
  const controller = new SettingController(view) as unknown as {
    hydrated: boolean;
    applyProviderWizardPick(pick: {
      apiProtocol: "auto";
      baseUrl: string;
      apiKey: string;
      models: string[];
    }): void;
  };
  controller.hydrated = true;

  controller.applyProviderWizardPick({
    apiProtocol: "auto",
    baseUrl: "https://api.example.com/v1",
    apiKey: "sk-in-flight",
    models: ["model-one", "model-two"],
  });
  await flushAsync();

  // Switch to the second model before setApiKey calls resolve.
  const rows = [...view.providerListEl.querySelectorAll<HTMLButtonElement>(".setting-provider-row")];
  const oneRow = rows.find((row) => row.title.includes("model-one"))!;
  const twoRow = rows.find((row) => row.title.includes("model-two"))!;
  twoRow.dispatchEvent(new dom.window.Event("click"));
  assert.equal(view.modelIdInput.value, "model-two");

  // Resolve both setApiKey calls in sequence.
  assert.equal(pendingResolvers.length, 1);
  pendingResolvers.shift()!();
  await flushAsync();
  assert.equal(pendingResolvers.length, 1);
  pendingResolvers.shift()!();
  await flushAsync();

  assert.equal(view.apiKeyStatus.textContent, "Saved securely");
  assert.equal(view.clearApiKeyButton.hidden, false);

  oneRow.dispatchEvent(new dom.window.Event("click"));
  assert.equal(view.modelIdInput.value, "model-one");
  assert.equal(view.apiKeyStatus.textContent, "Saved securely");
  assert.equal(view.clearApiKeyButton.hidden, false);
});
