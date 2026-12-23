import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { before, test } from "node:test";
import { parseHTML } from "linkedom";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request.includes("?raw")) return "";
  if (request.includes("?url")) return request.slice(0, request.indexOf("?url"));
  return originalLoad.call(this, request, parent, isMain);
};
const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  Event: dom.window.Event,
  EventTarget: dom.window.EventTarget,
  requestAnimationFrame: () => 0,
});
Object.assign(dom.window, { jellybot: { onRemoteStatus: () => () => {} } });
const textareaProto = Object.getPrototypeOf(dom.document.createElement("textarea"));
Object.assign(textareaProto, { setCustomValidity: () => {}, reportValidity: () => true });
let SettingView: typeof import("./SettingView.js").SettingView;
let showProviderWizard: typeof import("../../ui/ProviderWizardView.js").showProviderWizard;
let AppDropdown: typeof import("../../ui/appDropdown.js")["AppDropdown"];
before(async () => {
  ({ SettingView } = await import("./SettingView.js"));
  ({ showProviderWizard } = await import("../../ui/ProviderWizardView.js"));
  ({ AppDropdown } = await import("../../ui/appDropdown.js"));
});

test("provider editor actions and key status follow the selected profile", () => {
  const view = new SettingView("models");
  const base = {
    baseUrl: "https://api.openai.com/v1", modelId: "gpt-4o-mini",
    supportsMultimodal: false, imageInput: "url" as const, rawEndpoint: false,
  };
  const first = { ...base, id: "first", name: "First" };
  const second = { ...base, id: "second", name: "Second" };
  view.setProvidersLocal([first, second], "first", "first");
  const header = view.root.querySelector(".setting-llm-provider-editor-header")!;
  assert.ok(header.contains(view.deleteProviderButton));
  assert.equal(view.setDefaultProviderButton.hidden, true);
  assert.equal(view.clearApiKeyButton.hidden, true);

  view.setApiKeyConfigured(true, "second");
  assert.equal(view.apiKeyStatus.textContent, "Not set");
  assert.ok(view.apiKeyStatus.querySelector(".is-missing > svg[data-functional-icon='LockKeyhole']"));
  view.providerListEl.querySelectorAll(".setting-provider-row")[1]!.dispatchEvent(new dom.window.Event("click"));
  assert.equal(header.querySelector("h4")!.textContent, "Second");
  assert.equal(view.providerListEl.querySelector('[aria-selected="true"]')?.getAttribute("data-llm-provider-id"), "second");
  assert.equal(view.setDefaultProviderButton.hidden, false);
  assert.equal(view.clearApiKeyButton.hidden, false);
  assert.equal(view.apiKeyStatus.textContent, "Saved securely");
  assert.ok(view.apiKeyStatus.querySelector("svg[data-functional-icon='LockKeyhole'][aria-hidden='true']"));

  view.apiKeyInput.value = "sample draft";
  view.setProvidersLocal([first], "first", "first");
  assert.equal(view.apiKeyInput.value, "");
  assert.equal(view.deleteProviderButton.disabled, true);
  view.setProvidersLocal([], "", "");
  assert.equal(view.root.querySelector(".setting-llm-provider-editor")!.hasAttribute("hidden"), true);
});

test("editing unrelated provider fields preserves explicit protocol and hosted options", () => {
  const provider = { id: "p", name: "P", baseUrl: "https://example.com/v1", modelId: "m", supportsMultimodal: false, imageInput: "url" as const, rawEndpoint: false, apiProtocol: "responses" as const, responsesTools: [{ type: "web_search" }], responsesStateful: false };
  const tools = dom.document.createElement("textarea");
  tools.value = JSON.stringify(provider.responsesTools);
  Object.assign(tools, { setCustomValidity: () => {} });
  const protocol = new AppDropdown([{ value: "responses", label: "Responses" }, { value: "auto", label: "Auto" }], "responses");
  const image = new AppDropdown([{ value: "url", label: "URL" }, { value: "base64", label: "Base64" }], "url");
  const view = Object.assign(Object.create(SettingView.prototype), {
    providers: [provider], selectedProviderId: "p",
    nameInput: { value: "Renamed" }, baseUrlInput: { value: "https://api.openai.com/v1/chat/completions" }, modelIdInput: { value: "new-model" },
    multimodalToggle: { checked: true }, toolRoleImagesToggle: { checked: false, disabled: false }, imageInputSelect: image, rawEndpointToggle: { checked: true },
    apiProtocolSelect: protocol, responsesToolsInput: tools, responsesStatefulToggle: { checked: false },
    responsesOptionsBlock: dom.document.createElement("div"),
    responsesStatefulRow: dom.document.createElement("div"),
    responsesImageGenerationRow: dom.document.createElement("div"),
    responsesUrlContextRow: dom.document.createElement("div"),
  }) as InstanceType<typeof SettingView>;
  view.commitSelectedDetailToModel();
  assert.equal(provider.apiProtocol, "responses");
  assert.deepEqual(provider.responsesTools, [{ type: "web_search" }]);
  assert.equal(provider.responsesStateful, false);
  assert.equal(provider.name, "Renamed");
  (view as unknown as { refreshApiProtocol(): void }).refreshApiProtocol();
  assert.match(view.apiProtocolSelect.el.title, /Selected: Responses/);
  assert.match(view.apiProtocolSelect.el.title, /chat\/completions$/);
});

test("manual wizard choices survive URL changes and reach the selected profile", async () => {
  const result = showProviderWizard();
  const click = (text: string): void => {
    const button = [...dom.document.querySelectorAll("button")].find((item) => item.textContent === text)!;
    button.dispatchEvent(new dom.window.Event("click"));
  };
  const pickProtocol = (page: Element, label: string): void => {
    const row = [...page.querySelectorAll(".app-dropdown-option")].find(
      (option) => option.textContent === label,
    )!;
    row.dispatchEvent(new dom.window.Event("click"));
  };
  pickProtocol(dom.document.querySelectorAll(".pw-page")[0]!, "Chat Completions");
  click("Manual add…");
  const manual = dom.document.querySelectorAll(".pw-page")[2]!;
  const inputs = manual.querySelectorAll('input[type="text"]');
  inputs[0]!.value = "https://api.openai.com/v1/responses/?tenant=org/";
  inputs[0]!.dispatchEvent(new dom.window.Event("input"));
  inputs[1]!.value = "model-example";
  assert.equal(
    manual.querySelector(".app-dropdown-value")!.textContent,
    "Chat Completions",
  );
  assert.match(manual.textContent!, /Selected: Chat Completions/);
  click("Add provider");
  const picked = await result;
  assert.equal(picked!.apiProtocol, "chat_completions");
  assert.equal(picked!.baseUrl, "https://api.openai.com/v1/responses?tenant=org/");
});

test("wizard full endpoint mode preserves the exact path slash and query", async () => {
  const result = showProviderWizard();
  [...dom.document.querySelectorAll("button")].find((button) => button.textContent === "Manual add…")!.dispatchEvent(new dom.window.Event("click"));
  const manual = dom.document.querySelectorAll(".pw-page")[2]!;
  const raw = manual.querySelector('input[type="checkbox"]') as HTMLInputElement;
  raw.checked = true;
  raw.dispatchEvent(new dom.window.Event("change"));
  const inputs = manual.querySelectorAll('input[type="text"]');
  inputs[0]!.value = " https://signed.example/invoke/?tenant=x/&sig=abc/ ";
  inputs[1]!.value = "native";
  [...manual.querySelectorAll("button")].find((button) => button.textContent === "Add provider")!.dispatchEvent(new dom.window.Event("click"));
  const picked = await result;
  assert.equal(picked!.rawEndpoint, true);
  assert.equal(picked!.baseUrl, "https://signed.example/invoke/?tenant=x/&sig=abc/");
});

test("hosted tool switches save defaults and preserve advanced tools across provider changes", () => {
  const view = new SettingView();
  const customTools = [
    { type: "web_search", filters: { allowed_domains: ["example.com"] }, search_context_size: "low" },
    { type: "code_interpreter", container: { type: "auto", file_ids: ["file-existing"] } },
    { type: "file_search", vector_store_ids: ["vs-existing"] },
    { type: "mcp", server_label: "workspace", server_url: "https://mcp.example" },
  ];
  const base = { baseUrl: "https://api.openai.com/v1", modelId: "model-example", supportsMultimodal: false, imageInput: "url" as const, rawEndpoint: false, apiProtocol: "responses" as const };
  view.setProvidersLocal([
    { ...base, id: "p1", name: "First", responsesTools: customTools },
    { ...base, id: "p2", name: "Second", responsesTools: [{ type: "image_generation", quality: "high" }] },
  ], "p1", "p1");
  assert.equal(view.responsesWebSearchToggle.checked, true);
  assert.equal(view.responsesCodeExecutionToggle.checked, true);
  assert.equal(view.responsesImageGenerationToggle.checked, false);
  assert.equal(view.responsesToolsInput.closest("details")!.hasAttribute("open"), false);
  let saved: import("./SettingView.js").SettingProviderForm[] = [];
  view.responsesToolsInput.addEventListener("input", () => { saved = JSON.parse(JSON.stringify(view.getProvidersDraft())); });
  const toggle = (input: HTMLInputElement, enabled: boolean): void => {
    input.checked = enabled;
    input.dispatchEvent(new dom.window.Event("change"));
  };
  toggle(view.responsesImageGenerationToggle, true);
  assert.deepEqual(saved[0]!.responsesTools, [...customTools, { type: "image_generation" }]);
  view.providerListEl.querySelectorAll(".setting-provider-row")[1]!.dispatchEvent(new dom.window.Event("click"));
  assert.equal(view.getSelectedProviderId(), "p2");
  assert.equal(view.responsesWebSearchToggle.checked, false);
  assert.equal(view.responsesCodeExecutionToggle.checked, false);
  assert.equal(view.responsesImageGenerationToggle.checked, true);
  toggle(view.responsesCodeExecutionToggle, true);
  assert.deepEqual(saved[1]!.responsesTools, [{ type: "image_generation", quality: "high" }, { type: "code_interpreter", container: { type: "auto" } }]);
  toggle(view.responsesWebSearchToggle, true);
  assert.deepEqual(saved[1]!.responsesTools!.at(-1), { type: "web_search" });
  toggle(view.responsesImageGenerationToggle, false);
  assert.deepEqual(saved[1]!.responsesTools, [{ type: "code_interpreter", container: { type: "auto" } }, { type: "web_search" }]);
  view.setProvidersLocal(saved, "p2", "p1");
  view.providerListEl.querySelectorAll(".setting-provider-row")[0]!.dispatchEvent(new dom.window.Event("click"));
  assert.equal(view.getSelectedProviderId(), "p1");
  assert.deepEqual(JSON.parse(view.responsesToolsInput.value), [...customTools, { type: "image_generation" }]);
  assert.equal(view.responsesWebSearchToggle.checked, true);
  assert.equal(view.responsesCodeExecutionToggle.checked, true);
  assert.equal(view.responsesImageGenerationToggle.checked, true);
});

test("advanced JSON edits update native switches without replacing configured options", () => {
  const view = new SettingView();
  view.setProvidersLocal([{ id: "p", name: "P", baseUrl: "https://api.openai.com/v1", modelId: "m", supportsMultimodal: false, imageInput: "url", rawEndpoint: false }], "p", "p");
  const tools = [{ type: "web_search_preview", search_context_size: "high" }, { type: "image_generation", background: "transparent" }, { type: "mcp", server_label: "keep" }];
  view.responsesToolsInput.value = JSON.stringify(tools);
  view.responsesToolsInput.dispatchEvent(new dom.window.Event("input"));
  assert.equal(view.responsesWebSearchToggle.checked, true);
  assert.equal(view.responsesImageGenerationToggle.checked, true);
  assert.equal(view.responsesCodeExecutionToggle.checked, false);
  view.responsesWebSearchToggle.dispatchEvent(new dom.window.Event("change"));
  assert.deepEqual(JSON.parse(view.responsesToolsInput.value), tools);
  view.responsesWebSearchToggle.checked = false;
  view.responsesWebSearchToggle.dispatchEvent(new dom.window.Event("change"));
  assert.deepEqual(view.getProvidersDraft()[0]!.responsesTools, tools.slice(1));
});

test("state retention defaults off and stays implicit until explicitly changed", () => {
  const view = new SettingView();
  const base = { modelId: "kimi-for-coding", supportsMultimodal: false, imageInput: "url" as const, rawEndpoint: false };
  view.setProvidersLocal([
    { ...base, id: "kimi", name: "Kimi", baseUrl: "https://api.kimi.com/coding/v1?tenant=one/" },
    { ...base, id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1" },
    { ...base, id: "explicit", name: "Explicit Kimi", baseUrl: "https://api.kimi.com/coding/v1/responses", responsesStateful: true },
  ], "kimi", "kimi");
  assert.match(view.apiProtocolSelect.el.title, /Auto: Responses/);
  assert.equal(view.responsesStatefulToggle.checked, false);
  view.nameInput.value = "Renamed Kimi";
  assert.equal("responsesStateful" in view.getProvidersDraft()[0]!, false, "editing another setting must not turn a default into an explicit override");

  view.baseUrlInput.value = "https://unknown.example/v1/responses";
  view.baseUrlInput.dispatchEvent(new dom.window.Event("input"));
  assert.equal(view.responsesStatefulToggle.checked, false);
  view.baseUrlInput.value = "https://api.kimi.com/coding/v1";
  view.baseUrlInput.dispatchEvent(new dom.window.Event("input"));
  assert.equal(view.responsesStatefulToggle.checked, false);
  assert.equal("responsesStateful" in view.getProvidersDraft()[0]!, false);

  view.responsesStatefulToggle.checked = true;
  view.responsesStatefulToggle.dispatchEvent(new dom.window.Event("change"));
  const saved = JSON.parse(JSON.stringify(view.getProvidersDraft())) as import("./SettingView.js").SettingProviderForm[];
  assert.equal(saved[0]!.responsesStateful, true);
  view.setProvidersLocal(saved, "kimi", "kimi");
  assert.equal(view.responsesStatefulToggle.checked, true, "an explicit override must survive a settings round trip");
  view.providerListEl.querySelectorAll(".setting-provider-row")[1]!.dispatchEvent(new dom.window.Event("click"));
  assert.equal(view.responsesStatefulToggle.checked, false, "OpenAI uses the same stateless default");
  view.providerListEl.querySelectorAll(".setting-provider-row")[2]!.dispatchEvent(new dom.window.Event("click"));
  assert.equal(view.responsesStatefulToggle.checked, true, "Kimi's explicit choice takes precedence over its profile default");
});

test("auto-detects official Gemini URLs in SettingView and hides Responses-only options", () => {
  const view = new SettingView();
  view.setProvidersLocal([
    {
      id: "gem",
      name: "Gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      modelId: "gemini-3-flash-preview",
      supportsMultimodal: true,
      imageInput: "url",
      rawEndpoint: false,
    },
  ], "gem", "gem");
  assert.match(view.apiProtocolSelect.el.title, /Auto: Gemini/);
  assert.match(
    view.apiProtocolSelect.el.title,
    /generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-3-flash-preview:generateContent$/,
  );
  assert.equal(view.responsesOptionsBlock.hidden, false);
  assert.equal(view.responsesStatefulRow.hidden, true);
  assert.equal(view.responsesImageGenerationRow.hidden, true);
  assert.equal(view.responsesUrlContextRow.hidden, false);
  assert.equal(view.imageInputSelect.value, "base64");
});

test("auto-detects official Anthropic URLs in SettingView and wires Anthropic hosted tool toggles", () => {
  const view = new SettingView();
  view.setProvidersLocal([
    {
      id: "ant",
      name: "Anthropic",
      baseUrl: "https://api.anthropic.com",
      modelId: "claude-sonnet-4-6",
      supportsMultimodal: true,
      imageInput: "url",
      rawEndpoint: false,
    },
  ], "ant", "ant");
  assert.match(view.apiProtocolSelect.el.title, /Auto: Anthropic/);
  assert.match(
    view.apiProtocolSelect.el.title,
    /api\.anthropic\.com\/v1\/messages$/,
  );
  assert.equal(view.responsesOptionsBlock.hidden, false);
  assert.equal(view.responsesStatefulRow.hidden, true);
  assert.equal(view.responsesImageGenerationRow.hidden, true);
  assert.equal(view.responsesUrlContextRow.hidden, false);
  assert.equal(view.imageInputSelect.value, "url");

  view.responsesWebSearchToggle.checked = true;
  view.responsesWebSearchToggle.dispatchEvent(new dom.window.Event("change"));
  view.responsesUrlContextToggle.checked = true;
  view.responsesUrlContextToggle.dispatchEvent(new dom.window.Event("change"));
  view.responsesCodeExecutionToggle.checked = true;
  view.responsesCodeExecutionToggle.dispatchEvent(new dom.window.Event("change"));
  assert.deepEqual(JSON.parse(view.responsesToolsInput.value), [
    { type: "web_search_20250305", name: "web_search" },
    { type: "web_fetch_20250910", name: "web_fetch" },
    { type: "code_execution_20250825", name: "code_execution" },
  ]);
});

test("ImageGen card auto-detects Gemini URLs, hides OpenAI-only options, and clears key draft on switch", () => {
  const view = new SettingView("models");
  view.setImageGenProvidersLocal(
    [
      {
        id: "gem-img",
        name: "Gemini Image",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        modelId: "gemini-2.5-flash-image",
        rawEndpoint: false,
      },
      {
        id: "proxy-img",
        name: "Proxy Image",
        baseUrl: "https://proxy.example/v1beta",
        modelId: "gemini-3-pro-image-preview",
        apiProtocol: "gemini",
        rawEndpoint: false,
        watermark: false,
        imageInput: "base64",
      },
      {
        id: "ark-img",
        name: "Ark",
        baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
        modelId: "doubao-seedream-5-0-pro-260628",
        rawEndpoint: false,
        watermark: false,
        imageInput: "url",
      },
    ],
    "gem-img",
    "gem-img",
  );
  const keyControl = view.imageGenApiKeyStatus.parentElement!;
  assert.ok(keyControl.classList.contains("setting-key-input"));
  assert.equal(keyControl.previousElementSibling?.getAttribute("for"), view.imageGenApiKeyInput.id);
  assert.equal(view.imageGenApiKeyInput.getAttribute("aria-describedby"), view.imageGenApiKeyStatus.id);
  assert.equal(view.imageGenApiKeyInput.parentElement, keyControl);
  assert.match(view.imageGenApiProtocolSelect.el.title, /Auto: Gemini/);
  assert.match(
    view.imageGenApiProtocolSelect.el.title,
    /generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-2\.5-flash-image:generateContent$/,
  );
  assert.equal(view.imageGenOpenAiOptionsBlock.hidden, true);
  assert.equal(view.setActiveImageGenProviderButton.disabled, true);
  assert.equal(view.clearImageGenApiKeyButton.disabled, true);
  view.setImageGenApiKeyConfigured("proxy-img", true);
  assert.equal(view.clearImageGenApiKeyButton.disabled, true);

  view.imageGenModelIdInput.value = "imagen-4.0-generate-001";
  view.imageGenModelIdInput.dispatchEvent(new dom.window.Event("input"));
  assert.match(
    view.imageGenApiProtocolSelect.el.title,
    /generativelanguage\.googleapis\.com\/v1beta\/models\/imagen-4\.0-generate-001:predict$/,
  );

  view.imageGenApiKeyInput.value = "unsaved-key";
  const rows = view.imageGenProviderListEl.querySelectorAll(".setting-provider-row");
  rows[1]!.dispatchEvent(new dom.window.Event("click"));
  assert.equal(view.imageGenApiKeyInput.value, "");
  assert.equal(view.setActiveImageGenProviderButton.disabled, false);
  assert.equal(view.clearImageGenApiKeyButton.disabled, false);
  view.setImageGenApiKeyConfigured("proxy-img", false);
  assert.equal(view.clearImageGenApiKeyButton.disabled, true);
  assert.match(view.imageGenApiProtocolSelect.el.title, /Selected: Gemini/);
  assert.match(
    view.imageGenApiProtocolSelect.el.title,
    /proxy\.example\/v1beta\/models\/gemini-3-pro-image-preview:generateContent$/,
  );
  assert.equal(view.imageGenOpenAiOptionsBlock.hidden, true);
  assert.equal(view.getImageGenProvidersDraft()[1]!.apiProtocol, "gemini");
  assert.equal(view.getImageGenProvidersDraft()[1]!.watermark, false);
  assert.equal(view.getImageGenProvidersDraft()[1]!.imageInput, "base64");

  rows[0]!.dispatchEvent(new dom.window.Event("click"));
  assert.equal(view.setActiveImageGenProviderButton.disabled, true);

  rows[2]!.dispatchEvent(new dom.window.Event("click"));
  assert.equal(view.setActiveImageGenProviderButton.disabled, false);
  assert.match(view.imageGenApiProtocolSelect.el.title, /Auto: OpenAI Images/);
  assert.equal(view.imageGenOpenAiOptionsBlock.hidden, false);

  view.syncImageGenState(view.getImageGenProvidersDraft(), "ark-img", "ark-img");
  assert.equal(view.setActiveImageGenProviderButton.disabled, true);
  const badges = [...view.imageGenProviderListEl.querySelectorAll<HTMLElement>(".setting-provider-active-badge")];
  assert.deepEqual(badges.map((badge) => badge.hidden), [true, true, false]);

  view.setImageGenProvidersLocal(view.getImageGenProvidersDraft(), "proxy-img", "ark-img");
  assert.equal(view.setActiveImageGenProviderButton.disabled, false);
});

test("LLM Providers card places status in the right pane and scrolls the full left pane with fade", () => {
  const view = new SettingView("models");
  const card = view.root.querySelector<HTMLElement>('[data-card="providers"]')!;
  const profiles = card.querySelector<HTMLElement>(".setting-llm-provider-profiles")!;
  const scroller = profiles.querySelector<HTMLElement>(".setting-llm-provider-profiles-scroll")!;
  const label = profiles.querySelector<HTMLElement>("#setting-llm-profile-label")!;
  const main = card.querySelector<HTMLElement>(".setting-llm-provider-main")!;
  const footer = card.querySelector<HTMLElement>(":scope > .setting-card-footer")!;

  assert.equal(scroller, view.providerProfilesScrollEl);
  assert.equal(scroller.classList.contains("scroll-fade"), true);
  assert.equal(scroller.contains(label), true);
  assert.equal(scroller.contains(view.providerListEl), true);

  view.setCardStatus("providers", "Saved", "ok");
  const status = main.querySelector<HTMLElement>(":scope > .setting-card-status")!;
  assert.ok(status, "status renders inside the right-hand main column");
  assert.equal(status.hidden, false);
  assert.equal(status.textContent, "Saved");
  assert.equal(footer.querySelector(".setting-card-status"), null);

  scroller.scrollTop = 96;
  view.setProvidersLocal([
    { id: "a", name: "A", baseUrl: "https://api.openai.com/v1", modelId: "gpt-4o", supportsMultimodal: false, imageInput: "url", rawEndpoint: false },
    { id: "b", name: "B", baseUrl: "https://api.openai.com/v1", modelId: "gpt-4o-mini", supportsMultimodal: false, imageInput: "url", rawEndpoint: false },
  ], "a", "a");
  assert.equal(scroller.scrollTop, 96);

  const css = readFileSync(new URL("./llmProviderSettings.css", import.meta.url), "utf8");
  const statusRule = css.match(/\.setting-llm-provider-main > \.setting-card-status\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(statusRule, /text-align:\s*right/);
  const profilesRule = css.match(/\.setting-llm-provider-profiles\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(profilesRule, /position:\s*relative/);
  const scrollerRule = css.match(/\.setting-llm-provider-profiles-scroll\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(scrollerRule, /position:\s*absolute/);
  assert.match(scrollerRule, /inset:\s*0/);
  assert.match(scrollerRule, /overflow-y:\s*auto/);
  const listRule = css.match(/\.setting-screen \.setting-llm-provider-profiles \.setting-provider-list\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(listRule, /max-height:\s*none/);
  assert.match(listRule, /overflow:\s*visible/);
});

test("LLM Providers left column scroll fade toggles top and bottom masks on scroll", () => {
  const prevRaf = globalThis.requestAnimationFrame;
  const queued: Array<() => void> = [];
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    queued.push(() => cb(0));
    return queued.length;
  }) as typeof requestAnimationFrame;
  const flush = (): void => {
    const batch = queued.splice(0);
    for (const run of batch) run();
  };
  try {
    const view = new SettingView("models");
    const scroller = view.providerProfilesScrollEl;
    Object.defineProperty(scroller, "scrollHeight", { value: 720, configurable: true });
    Object.defineProperty(scroller, "clientHeight", { value: 300, configurable: true });

    scroller.scrollTop = 0;
    scroller.dispatchEvent(new dom.window.Event("scroll"));
    flush();
    assert.equal(scroller.classList.contains("is-fade-top"), false);
    assert.equal(scroller.classList.contains("is-fade-bottom"), true);

    scroller.scrollTop = 180;
    scroller.dispatchEvent(new dom.window.Event("scroll"));
    flush();
    assert.equal(scroller.classList.contains("is-fade-top"), true);
    assert.equal(scroller.classList.contains("is-fade-bottom"), true);

    scroller.scrollTop = 420;
    scroller.dispatchEvent(new dom.window.Event("scroll"));
    flush();
    assert.equal(scroller.classList.contains("is-fade-top"), true);
    assert.equal(scroller.classList.contains("is-fade-bottom"), false);
  } finally {
    globalThis.requestAnimationFrame = prevRaf;
  }
});
