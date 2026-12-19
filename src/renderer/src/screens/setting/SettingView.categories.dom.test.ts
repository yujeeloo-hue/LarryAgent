import assert from "node:assert/strict";
import Module from "node:module";
import { before, test } from "node:test";
import { parseHTML } from "linkedom";
import { DEV_MODE_FONT_FAMILIES } from "../../../../settings/devModePreferences.js";
import {
  DEV_MODE_EDITOR_PALETTES, DEV_MODE_FONT_LABELS, getDevModeFontCandidates, resolveDevModeFontOptions,
} from "../../state/devModePreferences.js";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request.includes("?raw")) return "";
  if (request.includes("?url")) return request.slice(0, request.indexOf("?url"));
  return originalLoad.call(this, request, parent, isMain);
};
const dom = parseHTML("<!doctype html><html><body></body></html>");
const NodeEvent = globalThis.Event;
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  Event: dom.window.Event,
  requestAnimationFrame: () => 0,
});
Object.assign(dom.window, { jellybot: { onRemoteStatus: () => () => {} } });
let SettingView: typeof import("./SettingView.js").SettingView;
before(async () => {
  ({ SettingView } = await import("./SettingView.js"));
});

function clickCategory(view: InstanceType<typeof SettingView>, id: string): void {
  const tab = view.root.querySelector<HTMLButtonElement>(`.setting-category-tab[data-category="${id}"]`)!;
  tab.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
}

function formState(): Parameters<InstanceType<typeof SettingView>["setForm"]>[0] {
  return {
    providers: [], activeProviderId: "", selectedProviderId: "", apiKeyConfiguredByProviderId: {},
    visionProviderId: null, inlineCompletionProviderId: null,
    imageGenProviders: [], activeImageGenProviderId: "", selectedImageGenProviderId: "",
    imageGenApiKeyConfiguredByProviderId: {},
    objectStorage: null, objectStorageSecretConfigured: false,
    fullPermissionsDefault: false, autoSkillSummarizeDefault: true, composerInfinite: false,
    reasoningEffort: "low", contextLimitTokens: 200_000, compactTriggerRatio: 0.8,
    iterationProtectRawIterationCount: 20, iterationProtectTokenRatio: 0.2,
    maxModelIterations: 50, maxTurnTokens: 3_000_000, llmRequestTimeoutMs: 30_000,
    llmUserAgentName: "Larry Agent",
    environmentContext: { workspace: true, timezone: true, locale: true, location: true, repository: true },
    userMemoryAutoExtract: true, toolStatsEnabled: false, virtualCursorEnabled: true, pointerTakeoverEnabled: false, computerUseToolsIncluded: true, computerUseShortcutsEnabled: true,
    devMode: { precompile: true, liveCoding: false, skipAsserts: false, syntaxTheme: "auto", fontFamily: "system", fontSize: 12.5 },
    userMemoryProfile: "", userMemoryUpdatedAt: 0,
    themeId: "dark", accentColor: "#3b82f6", uiFontScale: 1, chatFontScale: 1,
  };
}

function visibleCategories(view: InstanceType<typeof SettingView>): string[] {
  return Array.from(view.root.querySelectorAll<HTMLElement>(".setting-category-panel"))
    .filter((panel) => !panel.hidden)
    .map((panel) => panel.dataset.category!);
}

test("Dev Mode previews the chosen font size and separate syntax palette", () => {
  const view = new SettingView("dev-mode");
  const categoryIcon = view.root.querySelector<HTMLImageElement>("#setting-tab-dev-mode > .setting-category-artwork")!;
  assert.match(decodeURIComponent(categoryIcon.src), /<linearGradient\b/);
  assert.equal(categoryIcon.getAttribute("width"), "17");
  assert.deepEqual(visibleCategories(view), ["dev-mode"]);
  view.editorFontSelect.value = "jetbrains";
  view.editorThemeSelect.value = "light";
  view.editorFontSizeInput.value = "16.5";
  view.editorFontSizeInput.dispatchEvent(new dom.window.Event("input"));
  const preview = view.root.querySelector<HTMLElement>(".setting-editor-preview")!;
  assert.equal(preview.style.fontSize, "16.5px");
  assert.match(preview.style.fontFamily, /JetBrains Mono Var/);
  assert.equal(preview.style.getPropertyValue("--editor-preview-background"), "#ffffff");
  assert.deepEqual(view.getDevModeValues(), { precompile: true, liveCoding: false, skipAsserts: false, fontFamily: "jetbrains", fontSize: 16.5, syntaxTheme: "light" });
});

test("Dev Mode font options never collapse to the same rendered font and drive the preview", () => {
  const view = new SettingView("dev-mode");
  const preview = view.root.querySelector<HTMLElement>(".setting-editor-preview")!;
  assert.equal(preview.style.fontFamily, DEV_MODE_FONT_FAMILIES.jetbrains);
  assert.doesNotMatch(DEV_MODE_FONT_FAMILIES.system, /JetBrains/);
  assert.equal(new Set(Object.values(DEV_MODE_FONT_FAMILIES)).size, Object.keys(DEV_MODE_FONT_FAMILIES).length);
  for (const family of Object.values(DEV_MODE_FONT_FAMILIES)) assert.match(family, /monospace$/);
  const seen = new Set<string>();
  for (const key of ["system", "jetbrains"] as const) {
    view.editorFontSelect.value = key;
    view.editorFontSelect.dispatchEvent(new NodeEvent("change"));
    assert.equal(preview.style.fontFamily, DEV_MODE_FONT_FAMILIES[key]);
    seen.add(preview.style.fontFamily);
  }
  assert.equal(seen.size, 2);
});

test("Dev Mode previews each new syntax palette independently of the app theme", () => {
  const view = new SettingView("dev-mode");
  const preview = view.root.querySelector<HTMLElement>(".setting-editor-preview")!;
  const root = dom.document.documentElement;
  try {
    for (const appTheme of ["light", "dark"] as const) {
      root.dataset.theme = appTheme;
      for (const theme of ["paper-light", "frost-light", "midnight-blue", "forest-dark", "auto"] as const) {
        view.editorThemeSelect.value = theme;
        view.editorThemeSelect.dispatchEvent(new NodeEvent("change"));
        const { colors } = DEV_MODE_EDITOR_PALETTES[theme === "auto" ? appTheme : theme];
        for (const token of ["background", "keyword", "string", "function", "comment", "number"] as const) {
          assert.equal(preview.style.getPropertyValue(`--editor-preview-${token}`), colors[token], theme);
        }
        assert.equal(view.getDevModeValues().syntaxTheme, theme);
      }
    }
  } finally {
    delete root.dataset.theme;
  }
});

test("Dev Mode font candidates are platform specific", () => {
  const mac = getDevModeFontCandidates("darwin");
  const windows = getDevModeFontCandidates("win32");
  assert.deepEqual([...mac], ["sfmono", "menlo", "monaco"]);
  assert.deepEqual([...windows], ["cascadia", "consolas"]);
  assert.equal(mac.filter((value) => windows.includes(value)).length, 0);
  const options = resolveDevModeFontOptions("cascadia", "win32").map((option) => option.value);
  assert.deepEqual(options.slice(0, 2), ["system", "jetbrains"]);
  assert.ok(options.includes("cascadia"), "keeps the unsupported persisted value in the list");
  for (const value of [...mac, ...windows]) {
    assert.ok(Object.hasOwn(DEV_MODE_FONT_FAMILIES, value), `missing family ${value}`);
    assert.ok(DEV_MODE_FONT_LABELS[value as keyof typeof DEV_MODE_FONT_LABELS], `missing label ${value}`);
  }
});

test("Dev Mode editor preview shows a C++ sample with a class, loop and functions", () => {
  const view = new SettingView("dev-mode");
  const preview = view.root.querySelector<HTMLElement>(".setting-editor-preview")!;
  const source = preview.textContent ?? "";
  for (const fragment of ["class AgentClient", "int Run", "for (int task : tasks)", "int Execute", "AgentClient client"]) {
    assert.ok(source.includes(fragment), `missing ${fragment}`);
  }
  assert.equal(preview.querySelector('[data-token="keyword"]')?.textContent, "class");
  assert.equal(preview.querySelector('[data-token="string"]')?.textContent, '"Larry"');
  assert.ok(Array.from(preview.querySelectorAll('[data-token="function"]')).some((el) => el.textContent === "Run"));
});

test("the Build card offers an opt-in Live Coding toggle that defaults to off", () => {
  const view = new SettingView("dev-mode");
  const build = view.root.querySelector<HTMLElement>('[data-card="build"]')!;
  const rows = Array.from(build.querySelectorAll<HTMLElement>(".setting-toggle-row"));
  assert.deepEqual(
    rows.map((row) => row.querySelector(".setting-field-label")?.textContent),
    ["Precompile", "Live Coding", "Skip asserts"],
  );
  assert.equal(rows[1]!.querySelector("input"), view.liveCodingToggle);
  assert.match(rows[1]!.title, /Settings|memory/);
  assert.equal(view.liveCodingToggle.checked, false);
  assert.equal(view.liveCodingToggle.getAttribute("role"), "switch");
  assert.equal(view.liveCodingToggle.getAttribute("aria-checked"), "false");
  view.liveCodingToggle.checked = true;
  view.liveCodingToggle.dispatchEvent(new dom.window.Event("change"));
  assert.equal(view.getDevModeValues().liveCoding, true);
  view.setForm({ ...formState(), devMode: { precompile: true, liveCoding: true, skipAsserts: true, syntaxTheme: "auto", fontFamily: "system", fontSize: 12.5 } });
  assert.equal(view.liveCodingToggle.checked, true);
  assert.equal(view.skipAssertsToggle.checked, true);
  view.setModeControlsEnabled(false);
  assert.equal(view.liveCodingToggle.disabled, true);
  assert.equal(view.skipAssertsToggle.disabled, true);
});

test("the Computer Use, Dev Mode and Rules cards use standard setting headers", () => {
  const view = new SettingView();
  for (const [cardId, icon] of Object.entries({
    "cli-agents": "Terminal", "cli-shared-memory": "Memory", "computer-use-tools": "Wrench", "computer-use-acceleration": "Zap", pointer: "Mouse", "saved-logins": "Key", shortcuts: "Keyboard", build: "Hammer", editor: "Code", rules: "Ruler", hooks: "Hook",
  })) {
    const header = view.root.querySelector(`[data-card="${cardId}"] > .setting-card-header`)!;
    const glyph = header.querySelector<HTMLElement>(".setting-card-icon > .app-mono-icon")!;
    assert.equal(header.firstElementChild, glyph.parentElement);
    assert.equal(glyph.dataset.functionalIcon, icon);
    assert.equal(glyph.style.width, "20px");
    assert.equal(glyph.getAttribute("aria-hidden"), "true");
    assert.ok(header.querySelector(".setting-card-titles > h3.setting-card-title"));
  }
});

test("categories contain every setting once and keep all Composer defaults together", () => {
  const view = new SettingView();
  assert.deepEqual(
    Array.from(view.root.querySelectorAll(".setting-category-tab")).map((tab) => tab.textContent),
    ["Appearance", "Models", "CLI Agents", "Composer", "Agent", "Computer Use", "Dev Mode", "CoCo", "Memory", "Knowledge", "Security", "Remote Control", "Update", "Data & Backup"],
  );
  const cliTabIcon = view.root.querySelector<HTMLImageElement>("#setting-tab-cli-agents > .setting-category-artwork")!;
  assert.match(decodeURIComponent(cliTabIcon.src), /<linearGradient\b/);
  assert.equal(cliTabIcon.getAttribute("width"), "17");
  const expectedCards: Record<string, string[]> = {
    appearance: ["appearance", "sidebar-nav"], models: ["providers", "vision", "completion", "imagegen", "jev"],
    "cli-agents": ["cli-agents", "cli-shared-memory"],
    composer: ["permissions"], agent: ["agent", "rules", "hooks"], memory: ["user"], knowledge: ["knowledge"],
    "computer-use": ["computer-use-tools", "computer-use-acceleration", "pointer", "saved-logins"], "dev-mode": ["shortcuts", "build", "editor"],
    coco: ["coco", "coco-wake"], security: ["safety"], remote: ["remote"], update: ["update"], data: ["objectstorage", "storage", "backup"],
  };
  assert.equal(view.root.querySelectorAll("[data-card]").length, 30);
  for (const [category, expected] of Object.entries(expectedCards)) {
    const panel = view.root.querySelector(`.setting-category-panel[data-category="${category}"]`)!;
    assert.deepEqual(Array.from(panel.querySelectorAll<HTMLElement>("[data-card]")).map((card) => card.dataset.card), expected);
    for (const card of panel.querySelectorAll("[data-card]")) {
      const subtitle = card.querySelector(":scope > .setting-card-header .setting-card-title + .setting-card-desc");
      const cardId = card.getAttribute("data-card");
      if (cardId === "coco-wake" || cardId === "sidebar-nav") assert.equal(subtitle, null);
      else assert.ok(subtitle?.textContent?.trim(), `missing subtitle for ${cardId}`);
      assert.equal(card.querySelector(".setting-card-body .setting-card-desc"), null);
    }
  }
  const wakeCard = view.root.querySelector('[data-card="coco-wake"]')!;
  assert.equal(wakeCard.querySelector("h3")?.textContent, "Automatic wake-up events");
  assert.equal(wakeCard.querySelectorAll('input[role="switch"]').length, 9);

  for (const control of [
    view.fullPermissionsToggle,
    view.autoApproveSkillUpdatesToggle,
    view.newTaskInfiniteToggle,
    view.newTaskReasoningSeg.root,
  ]) {
    assert.equal(control.closest<HTMLElement>(".setting-category-panel")!.dataset.category, "composer");
  }
  const autoApproveRow = view.autoApproveSkillUpdatesToggle.closest(".setting-toggle-row")!;
  assert.equal(autoApproveRow.querySelector(".setting-field-guidance"), null);
  assert.deepEqual(visibleCategories(view), ["appearance"]);
  for (const id of Object.keys(expectedCards)) {
    clickCategory(view, id);
    assert.deepEqual(visibleCategories(view), [id]);
    const selected = view.root.querySelector('.setting-category-tab[aria-selected="true"]')!;
    const panel = view.root.querySelector(`#${selected.getAttribute("aria-controls")}`)!;
    assert.equal(panel.getAttribute("aria-labelledby"), selected.id);
  }
});

test("Models completion card lists every chat provider and a default option", () => {
  const view = new SettingView();
  clickCategory(view, "models");
  const card = view.root.querySelector('[data-card="completion"]')!;
  assert.match(card.textContent ?? "", /Completion/);
  view.setCompletionOptions(
    [
      {
        id: "fast",
        name: "Fast",
        baseUrl: "http://127.0.0.1:11434/v1",
        modelId: "coder",
        supportsMultimodal: false,
        imageInput: "url",
        rawEndpoint: false,
      },
      {
        id: "slow",
        name: "Slow",
        baseUrl: "https://api.example.com/v1",
        modelId: "reasoner",
        supportsMultimodal: true,
        imageInput: "url",
        rawEndpoint: false,
      },
    ],
    "fast",
  );
  const dropdown = view.completionProviderSelect;
  const rows = Array.from(
    dropdown.el.querySelectorAll(".app-dropdown-option"),
  );
  assert.equal(rows.length, 3);
  assert.equal(
    rows[0]?.querySelector(".app-dropdown-option-label")?.textContent,
    "Default — new-task provider",
  );
  assert.equal(dropdown.value, "fast");
  assert.equal(view.getCompletionSelectedId(), "fast");
  view.setCompletionOptions(
    [
      {
        id: "slow",
        name: "Slow",
        baseUrl: "https://api.example.com/v1",
        modelId: "reasoner",
        supportsMultimodal: true,
        imageInput: "url",
        rawEndpoint: false,
      },
    ],
    "fast",
  );
  assert.equal(view.getCompletionSelectedId(), "");
});

test("switching categories preserves form nodes, unsaved values and save listeners", () => {
  const view = new SettingView();
  clickCategory(view, "composer");
  view.newTaskInfiniteToggle.checked = true;
  view.newTaskReasoningSeg.setLevel("high");
  clickCategory(view, "models");
  const nameInput = view.nameInput;
  nameInput.value = "Draft provider";
  view.apiKeyInput.value = "draft-key";
  let edits = 0;
  nameInput.addEventListener("input", () => { edits += 1; });
  clickCategory(view, "memory");
  view.userMemoryProfileInput.value = "Draft preference";
  clickCategory(view, "agent");
  view.contextLimitInput.value = "256000";
  clickCategory(view, "models");
  assert.equal(view.root.querySelector('input[name="name"]'), nameInput);
  assert.equal(view.nameInput.value, "Draft provider");
  assert.equal(view.apiKeyInput.value, "draft-key");
  nameInput.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  assert.equal(edits, 1);
  assert.equal(view.userMemoryProfileInput.value, "Draft preference");
  assert.equal(view.contextLimitInput.value, "256000");
  clickCategory(view, "composer");
  assert.equal(view.newTaskInfiniteToggle.checked, true);
  assert.equal(view.newTaskReasoningSeg.getLevel(), "high");
});

test("category keyboard navigation wraps and uses a single tab stop", () => {
  const view = new SettingView();
  const press = (key: string): void => {
    const selected = view.root.querySelector('.setting-category-tab[aria-selected="true"]')!;
    const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "key", { value: key });
    selected.dispatchEvent(event);
  };
  press("ArrowUp");
  assert.deepEqual(visibleCategories(view), ["data"]);
  press("ArrowDown");
  assert.deepEqual(visibleCategories(view), ["appearance"]);
  press("End");
  assert.deepEqual(visibleCategories(view), ["data"]);
  press("Home");
  press("ArrowDown");
  press("ArrowDown");
  press("ArrowDown");
  assert.deepEqual(visibleCategories(view), ["composer"]);
  const tabs = Array.from(view.root.querySelectorAll<HTMLButtonElement>(".setting-category-tab"));
  assert.equal(tabs.filter((tab) => tab.getAttribute("tabindex") === "0").length, 1);
  assert.equal(tabs.find((tab) => tab.getAttribute("tabindex") === "0")!.dataset.category, "composer");
});

test("category navigation restores scroll and keeps every settings card expanded", () => {
  const view = new SettingView();
  const content = view.root.querySelector<HTMLElement>(".setting-content")!;
  Object.defineProperty(content, "scrollTop", { value: 0, writable: true });
  clickCategory(view, "models");
  const vision = view.root.querySelector('[data-card="vision"]')!;
  assert.equal(view.root.querySelector(".setting-card-expand-btn"), null);
  for (const card of view.root.querySelectorAll(".setting-card")) {
    assert.ok(card.querySelector(":scope > .setting-card-body"));
    assert.ok(card.querySelector(":scope > .setting-card-footer"));
  }
  content.scrollTop = 420;
  clickCategory(view, "composer");
  assert.equal(content.scrollTop, 0);
  view.setCardStatus("vision", "Check the vision provider", "error");
  clickCategory(view, "models");
  assert.equal(content.scrollTop, 420);
  const status = vision.querySelector<HTMLElement>(".setting-card-status")!;
  assert.equal(status.hidden, false);
  assert.equal(status.textContent, "Check the vision provider");
});

test("Agent card edits the User-Agent name and previews version plus platform", () => {
  const jellybot = dom.window.jellybot as { platform?: string; arch?: string };
  jellybot.platform = "win32";
  jellybot.arch = "x64";
  const view = new SettingView("agent");
  view.setAppVersion("1.7.3");
  view.setForm(formState());
  const input = view.root.querySelector<HTMLInputElement>('input[name="llmUserAgentName"]')!;
  const preview = view.root.querySelector(".setting-user-agent-preview")!;
  assert.equal(input.value, "Larry Agent");
  assert.match(preview.textContent ?? "", /Larry-Agent\/1\.7\.3 \(Windows; x64\)/);
  input.value = "Desk Bot";
  input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  assert.match(preview.textContent ?? "", /Desk-Bot\/1\.7\.3 \(Windows; x64\)/);
  assert.equal(view.getAgentValues().llmUserAgentName, "Desk Bot");
});
