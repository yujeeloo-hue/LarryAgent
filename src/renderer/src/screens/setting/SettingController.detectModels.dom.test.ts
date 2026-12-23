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
  KeyboardEvent: dom.window.Event,
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
  CSS: { escape: (value: string) => value },
  ResizeObserver: class {
    observe() {}
    disconnect() {}
  },
  requestAnimationFrame: (callback: () => void) => {
    callback();
    return 0;
  },
});
const textareaProto = Object.getPrototypeOf(dom.document.createElement("textarea"));
Object.assign(textareaProto, { setCustomValidity: () => {}, reportValidity: () => true });

const flushAsync = async (): Promise<void> => {
  for (let i = 0; i < 14; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

test("Detect models button sits next to Delete, probes with current provider saved key, and copies key to newly added models", async () => {
  document.body.replaceChildren();
  const probeCalls: Array<{ baseUrl: string; apiKey?: string; providerId?: string }> = [];
  const setApiKeyCalls: Array<{ providerId?: string; apiKey?: string; copyFromProviderId?: string }> = [];
  const storedKeys = new Set<string>(["prov-ds"]);

  const initialSettings = withSettingsDefaults({
    activeProviderId: "prov-ds",
    providers: [
      {
        id: "prov-ds",
        name: "DeepSeek Chat",
        baseUrl: "https://api.deepseek.com/v1",
        modelId: "deepseek-chat",
        supportsMultimodal: false,
        imageInput: "url",
        rawEndpoint: false,
        apiProtocol: "auto",
      },
    ],
  });

  Object.assign(dom.window, {
    jellybot: {
      onRemoteStatus: () => () => {},
      onLlmProvidersChanged: () => () => {},
      getSettingsSnapshot: async () => ({
        settings: initialSettings,
        promptDefaults: { userPrompt: "" },
        apiKeyConfiguredByProviderId: Object.fromEntries(
          [...storedKeys].map((id) => [id, true]),
        ),
        appVersion: "1.7.7",
      }),
      saveWorkspaceSettings: async (patch: Record<string, unknown>) =>
        withSettingsDefaults({ ...initialSettings, ...patch }),
      setApiKey: async (req: { providerId?: string; apiKey?: string; copyFromProviderId?: string }) => {
        setApiKeyCalls.push(req);
        if (req.providerId && (req.apiKey || (req.copyFromProviderId && storedKeys.has(req.copyFromProviderId)))) {
          storedKeys.add(req.providerId);
          return { apiKeyConfigured: true };
        }
        return { apiKeyConfigured: false };
      },
      probeLlmModels: async (req: { baseUrl: string; apiKey?: string; providerId?: string }) => {
        probeCalls.push(req);
        return {
          ok: true as const,
          models: ["deepseek-chat", "deepseek-reasoner", "deepseek-v3.2"],
          decisionModels: [],
        };
      },
      getUpdateState: async () => ({
        currentVersion: "1.7.7",
        platform: "darwin arm64",
        maintenance: null,
        check: null,
      }),
      onUpdateState: () => () => {},
    },
  });

  const { SettingView } = await import("./SettingView.js");
  const { SettingController } = await import("./SettingController.js");

  const view = new SettingView("models");
  const controller = new SettingController(view);
  controller.mount();
  await flushAsync();

  assert.equal(view.detectProviderModelsButton.textContent?.trim(), "Detect models");
  assert.equal(
    view.detectProviderModelsButton.nextElementSibling,
    view.deleteProviderButton,
  );
  assert.equal(view.detectProviderModelsButton.disabled, false);

  view.detectProviderModelsButton.dispatchEvent(new dom.window.Event("click"));
  await flushAsync();

  assert.equal(probeCalls.length, 1);
  assert.deepEqual(probeCalls[0], {
    baseUrl: "https://api.deepseek.com/v1",
    apiKey: "",
    providerId: "prov-ds",
  });

  const rows = [...document.querySelectorAll<HTMLElement>(".pw-row")];
  const chatRow = rows.find((r) => r.textContent?.includes("deepseek-chat"));
  const reasonerRow = rows.find((r) => r.textContent?.includes("deepseek-reasoner"));
  const v32Row = rows.find((r) => r.textContent?.includes("deepseek-v3.2"));
  assert.ok(chatRow?.classList.contains("disabled"));
  assert.ok(reasonerRow && !reasonerRow.classList.contains("disabled"));
  assert.ok(v32Row && !v32Row.classList.contains("disabled"));

  reasonerRow.dispatchEvent(new dom.window.Event("click"));
  v32Row.dispatchEvent(new dom.window.Event("click"));

  const addButton = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
    (b) => /^Add 2 providers$/.test(b.textContent ?? ""),
  );
  assert.ok(addButton);
  addButton.dispatchEvent(new dom.window.Event("click"));
  await flushAsync();

  assert.equal(setApiKeyCalls.length, 2);
  assert.deepEqual(
    setApiKeyCalls.map((c) => c.copyFromProviderId),
    ["prov-ds", "prov-ds"],
  );
  assert.equal(view.getActiveProviderId(), "prov-ds");
  assert.equal(view.modelIdInput.value, "deepseek-reasoner");
  assert.equal(view.apiKeyStatus.textContent, "Saved securely");
  assert.equal(view.clearApiKeyButton.hidden, false);
  controller.destroy();
});

test("Detect models uses unsaved API key draft from the editor when present", async () => {
  document.body.replaceChildren();
  const probeCalls: Array<{ baseUrl: string; apiKey?: string; providerId?: string }> = [];
  const setApiKeyCalls: Array<{ providerId?: string; apiKey?: string; copyFromProviderId?: string }> = [];

  const initialSettings = withSettingsDefaults({
    activeProviderId: "prov-gm",
    providers: [
      {
        id: "prov-gm",
        name: "Gemini Flash",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        modelId: "gemini-2.5-flash",
        supportsMultimodal: true,
        imageInput: "base64",
        rawEndpoint: false,
        apiProtocol: "auto",
      },
    ],
  });

  Object.assign(dom.window, {
    jellybot: {
      onRemoteStatus: () => () => {},
      onLlmProvidersChanged: () => () => {},
      getSettingsSnapshot: async () => ({
        settings: initialSettings,
        promptDefaults: { userPrompt: "" },
        apiKeyConfiguredByProviderId: {},
        appVersion: "1.7.7",
      }),
      saveWorkspaceSettings: async (patch: Record<string, unknown>) =>
        withSettingsDefaults({ ...initialSettings, ...patch }),
      setApiKey: async (req: { providerId?: string; apiKey?: string; copyFromProviderId?: string }) => {
        setApiKeyCalls.push(req);
        return { apiKeyConfigured: true };
      },
      probeLlmModels: async (req: { baseUrl: string; apiKey?: string; providerId?: string }) => {
        probeCalls.push(req);
        return {
          ok: true as const,
          models: ["gemini-2.5-flash", "gemini-2.5-pro"],
          decisionModels: [],
        };
      },
      getUpdateState: async () => ({
        currentVersion: "1.7.7",
        platform: "darwin arm64",
        maintenance: null,
        check: null,
      }),
      onUpdateState: () => () => {},
    },
  });

  const { SettingView } = await import("./SettingView.js");
  const { SettingController } = await import("./SettingController.js");

  const view = new SettingView("models");
  const controller = new SettingController(view);
  controller.mount();
  await flushAsync();

  view.apiKeyInput.value = "AIza-draft-key";
  view.detectProviderModelsButton.dispatchEvent(new dom.window.Event("click"));
  await flushAsync();

  assert.equal(probeCalls.length, 1);
  assert.deepEqual(probeCalls[0], {
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    apiKey: "AIza-draft-key",
  });

  const proRow = [...document.querySelectorAll<HTMLElement>(".pw-row")].find((r) =>
    r.textContent?.includes("gemini-2.5-pro"),
  );
  assert.ok(proRow);
  proRow.dispatchEvent(new dom.window.Event("click"));

  const addButton = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
    (b) => /^Add 1 provider$/.test(b.textContent ?? ""),
  );
  assert.ok(addButton);
  addButton.dispatchEvent(new dom.window.Event("click"));
  await flushAsync();

  assert.equal(setApiKeyCalls.length, 1);
  assert.equal(setApiKeyCalls[0]!.apiKey, "AIza-draft-key");
  assert.equal(setApiKeyCalls[0]!.copyFromProviderId, undefined);
  controller.destroy();
});
