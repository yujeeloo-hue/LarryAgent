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

test("LLM Providers panel never auto-saves on edits or API key blur — saves only when Save button is clicked", async () => {
  document.body.replaceChildren();
  const savedWorkspaceCalls: Array<Record<string, unknown>> = [];
  const savedKeyCalls: Array<{ providerId?: string; apiKey?: string }> = [];

  const initialSettings = withSettingsDefaults({
    activeProviderId: "prov-1",
    providers: [
      {
        id: "prov-1",
        name: "Primary",
        baseUrl: "https://api.example.com/v1",
        modelId: "model-old",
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
        apiKeyConfiguredByProviderId: {},
        appVersion: "1.7.8",
      }),
      saveWorkspaceSettings: async (patch: Record<string, unknown>) => {
        savedWorkspaceCalls.push(patch);
        return withSettingsDefaults({ ...initialSettings, ...patch });
      },
      setApiKey: async (req: { providerId?: string; apiKey?: string }) => {
        savedKeyCalls.push(req);
        return { apiKeyConfigured: true };
      },
      getUpdateState: async () => ({
        currentVersion: "1.7.8",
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
  const controller = new SettingController(view);
  controller.mount();
  await flushAsync();

  // Edit provider fields + API key and blur — MUST NOT trigger save
  view.nameInput.value = "DeepSeek";
  view.nameInput.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  view.baseUrlInput.value = "https://api.deepseek.com/v1";
  view.baseUrlInput.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  view.modelIdInput.value = "deepseek-chat";
  view.modelIdInput.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  view.apiKeyInput.value = "sk-provider-draft";
  view.apiKeyInput.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  view.apiKeyInput.dispatchEvent(new dom.window.Event("blur"));
  await new Promise((r) => setTimeout(r, 60));

  assert.equal(savedWorkspaceCalls.length, 0);
  assert.equal(savedKeyCalls.length, 0);

  // Clicking Save persists both provider config and API key draft
  view.saveProvidersButton.dispatchEvent(new dom.window.Event("click"));
  await flushAsync();

  assert.equal(savedWorkspaceCalls.length, 1);
  const providers = savedWorkspaceCalls[0]?.providers as Array<{ name: string; baseUrl: string; modelId: string }>;
  assert.equal(providers[0]?.name, "DeepSeek");
  assert.equal(providers[0]?.baseUrl, "https://api.deepseek.com/v1");
  assert.equal(providers[0]?.modelId, "deepseek-chat");
  assert.deepEqual(savedKeyCalls, [{ providerId: "prov-1", apiKey: "sk-provider-draft" }]);

  controller.destroy();
});
