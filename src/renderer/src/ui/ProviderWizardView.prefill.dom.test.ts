import assert from "node:assert/strict";
import Module from "node:module";
import { before, beforeEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";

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
  requestAnimationFrame: (callback: () => void) => {
    callback();
    return 0;
  },
});

type ProbeReq = {
  baseUrl: string;
  apiKey?: string;
  providerId?: string;
  apiProtocol?: string;
};

let probeCalls: ProbeReq[] = [];
let probeImpl: (req: ProbeReq) => Promise<{ ok: true; models: string[]; decisionModels?: string[] } | { ok: false; reason: string }> = async () => ({
  ok: true,
  models: ["deepseek-chat", "deepseek-reasoner"],
  decisionModels: [],
});

Object.assign(dom.window, {
  jellybot: {
    probeLlmModels: async (req: ProbeReq) => {
      probeCalls.push(req);
      return probeImpl(req);
    },
  },
});

let showProviderWizard: typeof import("./ProviderWizardView.js").showProviderWizard;
before(async () => {
  ({ showProviderWizard } = await import("./ProviderWizardView.js"));
});

const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

function rowFor(model: string): HTMLElement {
  const name = Array.from(document.querySelectorAll<HTMLElement>(".pw-row .pw-model")).find(
    (n) => n.textContent?.startsWith(model),
  );
  const row = name?.closest<HTMLElement>(".pw-row");
  assert.ok(row, `row for ${model}`);
  return row;
}

function button(label: RegExp): HTMLButtonElement {
  const found = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
    label.test(b.textContent ?? ""),
  );
  assert.ok(found, `button ${label}`);
  return found;
}

describe("provider wizard prefilled auto-detect", () => {
  beforeEach(() => {
    document.body.replaceChildren();
    probeCalls = [];
    probeImpl = async () => ({
      ok: true,
      models: ["deepseek-chat", "deepseek-reasoner"],
      decisionModels: [],
    });
  });

  it("auto-probes with providerId when using saved key, marks existing models Added, and returns copyApiKeyFromProviderId", async () => {
    const result = showProviderWizard({
      existingProviders: [{ baseUrl: "https://api.deepseek.com/v1", modelId: "deepseek-chat" }],
      prefill: {
        sourceProviderId: "prov-deepseek",
        sourceProviderName: "DeepSeek Chat",
        baseUrl: "https://api.deepseek.com/v1",
        apiProtocol: "auto",
        rawEndpoint: false,
        draftApiKey: "",
        hasSavedApiKey: true,
      },
      autoDetect: true,
    });
    await flush();

    assert.equal(probeCalls.length, 1);
    assert.deepEqual(probeCalls[0], {
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: "",
      providerId: "prov-deepseek",
    });

    assert.equal(document.querySelector(".pw-title")?.textContent, "Detect models");
    assert.equal(document.querySelector<HTMLElement>(".pw-steps")?.hidden, true);
    assert.equal(document.querySelector(".pw-source-url")?.textContent, "https://api.deepseek.com/v1");
    assert.match(document.querySelector(".pw-source-cred")?.textContent ?? "", /Saved API key/);

    assert.equal(rowFor("deepseek-chat").classList.contains("disabled"), true);
    assert.equal(rowFor("deepseek-reasoner").classList.contains("disabled"), false);

    rowFor("deepseek-reasoner").click();
    button(/^Add 1 provider$/).click();
    const pick = await result;
    assert.deepEqual(pick, {
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: "",
      copyApiKeyFromProviderId: "prov-deepseek",
      models: ["deepseek-reasoner"],
      apiProtocol: "auto",
    });
  });

  it("uses draftApiKey instead of providerId when an unsaved key draft is supplied", async () => {
    const result = showProviderWizard({
      existingProviders: [],
      prefill: {
        sourceProviderId: "prov-deepseek",
        sourceProviderName: "DeepSeek Chat",
        baseUrl: "https://api.deepseek.com/v1",
        draftApiKey: "sk-draft-override",
        hasSavedApiKey: true,
      },
      autoDetect: true,
    });
    await flush();

    assert.equal(probeCalls.length, 1);
    assert.deepEqual(probeCalls[0], {
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: "sk-draft-override",
    });
    assert.match(document.querySelector(".pw-source-cred")?.textContent ?? "", /Draft API key/);

    rowFor("deepseek-reasoner").click();
    button(/^Add 1 provider$/).click();
    const pick = await result;
    assert.equal(pick?.apiKey, "sk-draft-override");
    assert.equal(pick?.copyApiKeyFromProviderId, undefined);
  });

  it("shows an all-added message when every detected model is already configured", async () => {
    const result = showProviderWizard({
      existingProviders: [
        { baseUrl: "https://api.deepseek.com/v1", modelId: "deepseek-chat" },
        { baseUrl: "https://api.deepseek.com/v1", modelId: "deepseek-reasoner" },
      ],
      prefill: {
        sourceProviderId: "prov-deepseek",
        sourceProviderName: "DeepSeek Chat",
        baseUrl: "https://api.deepseek.com/v1",
        hasSavedApiKey: true,
      },
      autoDetect: true,
    });
    await flush();

    assert.equal(
      document.querySelector(".pw-count")?.textContent,
      "All 2 detected models are already added",
    );
    assert.equal(button(/^Select all$/).disabled, true);
    assert.equal(button(/^Clear$/).disabled, true);
    assert.equal(button(/^Add 0 providers$/).disabled, true);
    const listCancel = Array.from(
      document.querySelectorAll<HTMLButtonElement>(".pw-page:not([hidden]) .pw-actions .pw-btn"),
    ).find((b) => b.textContent === "Cancel");
    assert.ok(listCancel);
    listCancel.click();
    assert.equal(await result, null);
  });

  it("falls back to Connect step with Base URL prefilled when remote provider has no key", async () => {
    const result = showProviderWizard({
      existingProviders: [],
      prefill: {
        sourceProviderId: "prov-gemini",
        sourceProviderName: "Gemini Flash",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        hasSavedApiKey: false,
      },
      autoDetect: true,
    });
    await flush();

    assert.equal(probeCalls.length, 0);
    const pages = document.querySelectorAll<HTMLElement>(".pw-page");
    assert.equal(pages[0]!.hidden, false);
    assert.equal(pages[1]!.hidden, true);
    assert.equal(
      pages[0]!.querySelector<HTMLInputElement>("input[type='text']")?.value,
      "https://generativelanguage.googleapis.com/v1beta",
    );
    assert.equal(document.querySelector<HTMLElement>(".pw-error")?.hidden, false);
    assert.match(document.querySelector(".pw-error-text")?.textContent ?? "", /API key required/);
    document.querySelector<HTMLButtonElement>(".pw-close")!.click();
    assert.equal(await result, null);
  });

  it("probes local Base URL directly without an API key", async () => {
    probeImpl = async () => ({
      ok: true,
      models: ["qwen3:32b", "qwen3:14b"],
      decisionModels: [],
    });
    const result = showProviderWizard({
      existingProviders: [{ baseUrl: "http://localhost:11434/v1", modelId: "qwen3:32b" }],
      prefill: {
        sourceProviderId: "prov-ollama",
        sourceProviderName: "Ollama Local",
        baseUrl: "http://localhost:11434/v1",
        hasSavedApiKey: false,
      },
      autoDetect: true,
    });
    await flush();

    assert.equal(probeCalls.length, 1);
    assert.deepEqual(probeCalls[0], {
      baseUrl: "http://localhost:11434/v1",
      apiKey: "",
    });
    assert.equal(document.querySelector(".pw-source-cred")?.textContent, "Local (no key)");
    rowFor("qwen3:14b").click();
    button(/^Add 1 provider$/).click();
    const pick = await result;
    assert.equal(pick?.copyApiKeyFromProviderId, undefined);
    assert.deepEqual(pick?.models, ["qwen3:14b"]);
  });

  it("falls back to Connect on 401 and drops saved key if Base URL is changed to another host", async () => {
    probeImpl = async () => ({ ok: false, reason: "http_401" });
    const result = showProviderWizard({
      existingProviders: [],
      prefill: {
        sourceProviderId: "prov-deepseek",
        sourceProviderName: "DeepSeek Chat",
        baseUrl: "https://api.deepseek.com/v1",
        hasSavedApiKey: true,
      },
      autoDetect: true,
    });
    await flush();

    const connectPage = document.querySelectorAll<HTMLElement>(".pw-page")[0]!;
    assert.equal(connectPage.hidden, false);
    assert.match(document.querySelector(".pw-error-text")?.textContent ?? "", /401/);

    const urlInput = connectPage.querySelector<HTMLInputElement>("input[type='text']")!;
    urlInput.value = "https://other.example.com/v1";
    urlInput.dispatchEvent(new dom.window.Event("input"));

    button(/^Detect models$/).click();
    await flush();
    assert.equal(probeCalls.length, 1);
    assert.match(document.querySelector(".pw-error-text")?.textContent ?? "", /API key required/);
    document.querySelector<HTMLButtonElement>(".pw-close")!.click();
    assert.equal(await result, null);
  });
});
