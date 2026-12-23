import { isImeComposing } from "./ime.js";
import { modelMatchesQuery } from "./providerWizardFilter.js";
import { normalizeLlmBaseUrl, resolveLlmApiProtocol, type LlmApiProtocol } from "../../../llm/apiProtocol.js";
import { createBrandIcon, matchModelBrand } from "./modelBrand.js";
import { reconcileKeyedChildren } from "./reconcileKeyedChildren.js";
import { AppDropdown, type AppDropdownOption } from "./appDropdown.js";
import {
  Check,
  ChevronRight,
  Eye,
  EyeOff,
  LoaderCircle,
  Lock,
  Search,
  TriangleAlert,
  X,
  createLucideIcon,
} from "./icons.js";
import "./provider-wizard.css";
import { t } from "../../../i18n/t.js";


export type ProviderWizardPick = {
  apiProtocol: LlmApiProtocol;
  rawEndpoint?: boolean;
  baseUrl: string;
  apiKey: string;
  copyApiKeyFromProviderId?: string;
  models: string[];
  decisionModel?: string;
};

export type ProviderWizardPrefill = {
  sourceProviderId: string;
  sourceProviderName: string;
  baseUrl: string;
  apiProtocol?: LlmApiProtocol;
  rawEndpoint?: boolean;
  draftApiKey?: string;
  hasSavedApiKey?: boolean;
};

export type ProviderWizardOptions = {
  existingProviders?: ReadonlyArray<{ baseUrl: string; modelId: string }>;
  existingDecisionModel?: { baseUrl: string; modelId: string } | null;
  prefill?: ProviderWizardPrefill;
  autoDetect?: boolean;
};


const PROTOCOL_OPTIONS: readonly AppDropdownOption[] = [
  { value: "auto", label: t("Auto (from URL)") },
  { value: "chat_completions", label: t("Chat Completions") },
  { value: "responses", label: t("Responses") },
  { value: "gemini", label: t("Gemini") },
  { value: "anthropic", label: t("Anthropic") },
];

function protocolLabel(protocol: ReturnType<typeof resolveLlmApiProtocol>): string {
  if (protocol === "responses") return t("Responses");
  if (protocol === "gemini") return t("Gemini");
  if (protocol === "anthropic") return t("Anthropic");
  return t("Chat Completions");
}

const NON_CHAT_MATCHERS: ReadonlyArray<{ re: RegExp; label: string }> = [
  { re: /rerank/, label: "reranker" },
  { re: /moderation/, label: "moderation" },
  { re: /embed|bge/, label: "embedding" },
  { re: /tts|asr|speech|voice|audio|whisper/, label: "audio" },
];

export function classifyNonChatModel(modelId: string): string | null {
  const id = modelId.toLowerCase();
  for (const matcher of NON_CHAT_MATCHERS) {
    if (matcher.re.test(id)) return matcher.label;
  }
  return null;
}

export function providerDisplayName(modelId: string): string {
  const segment = modelId.split("/").pop() ?? modelId;
  return segment.trim() || modelId;
}

function normalizeBaseForCompare(baseUrl: string): string {
  return normalizeLlmBaseUrl(baseUrl).toLowerCase();
}

function hostLabelOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).hostname;
  } catch {
    return baseUrl;
  }
}

export function probeErrorMessage(reason: string): string {
  switch (reason) {
    case "invalid_url":
      return t("Enter a valid http(s) base URL.");
    case "missing_key":
      return t("API key required — local servers can leave it empty.");
    case "network":
      return t("Could not reach the host — check the URL or your network.");
    case "bad_payload":
    case "no_models":
      return t("The gateway answered but listed no usable models — try Manual add.");
    case "http_401":
      return t("HTTP 401 Unauthorized — check the API key and try again.");
    case "http_403":
      return t("HTTP 403 Forbidden — the key lacks access to this gateway.");
    case "http_404":
    case "http_405":
      return t("No /models route on this gateway — use Manual add.");
    case "http_429":
      return t("HTTP 429 — rate limited, retry in a moment.");
    default: {
      const match = /^http_(\d+)$/.exec(reason);
      if (match) {
        const status = Number(match[1]);
        if (status >= 500) {
          return t("HTTP {status} — gateway error, try again later.", { status: status });
        }
        return t("HTTP {status} — detection failed.", { status: status });
      }
      return t("Detection failed — try again or use Manual add.");
    }
  }
}

type Page = "connect" | "list" | "manual";

export function showProviderWizard(
  options: ProviderWizardOptions = {},
): Promise<ProviderWizardPick | null> {
  return new Promise((resolve) => {
    const prefill = options.prefill;
    const isProviderScoped = Boolean(prefill);
    const existing = new Set(
      (options.existingProviders ?? []).map(
        (p) =>
          `${normalizeBaseForCompare(p.baseUrl)}::${p.modelId.trim().toLowerCase()}`,
      ),
    );

    const existingDecision = options.existingDecisionModel
      ? `${normalizeBaseForCompare(options.existingDecisionModel.baseUrl)}::${options.existingDecisionModel.modelId.trim().toLowerCase()}`
      : null;
    let models: string[] = [];
    let decisionModels = new Set<string>();
    const selected = new Set<string>();
    let query = "";
    let showOther = false;
    let probing = false;
    let lastBaseUrl = "";
    let lastUsedSavedKey = false;
    let settled = false;
    let apiProtocol: LlmApiProtocol = prefill?.apiProtocol ?? "auto";
    let rawEndpoint = prefill?.rawEndpoint === true;

    const div = (cls: string): HTMLDivElement => {
      const el = document.createElement("div");
      el.className = cls;
      return el;
    };
    const span = (cls: string): HTMLSpanElement => {
      const el = document.createElement("span");
      el.className = cls;
      return el;
    };
    const makeBtn = (label: string, cls = "pw-btn"): HTMLButtonElement => {
      const el = document.createElement("button");
      el.type = "button";
      el.className = cls;
      el.textContent = label;
      return el;
    };
    const makeInput = (
      type: "text" | "password",
      placeholder: string,
    ): HTMLInputElement => {
      const el = document.createElement("input");
      el.type = type;
      el.className = "pw-input";
      el.placeholder = placeholder;
      el.spellcheck = false;
      el.autocomplete = type === "password" ? "new-password" : "off";
      return el;
    };
    const makeField = (
      labelText: string,
      control: HTMLElement,
      hint?: HTMLElement,
    ): HTMLElement => {
      const field = div("pw-field");
      const label = span("pw-label");
      label.textContent = labelText;
      field.append(label, control);
      if (hint) field.append(hint);
      return field;
    };

    const overlay = div("pw-overlay");
    overlay.setAttribute("role", "presentation");

    const dialog = div("pw-dialog");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "pw-wizard-title");

    const titlebar = div("pw-titlebar");
    const title = document.createElement("h2");
    title.id = "pw-wizard-title";
    title.className = "pw-title";
    title.textContent = t("Add Provider");
    const closeBtn = makeBtn("", "pw-close");
    closeBtn.setAttribute("aria-label", t("Close"));
    closeBtn.append(createLucideIcon(X, { size: 14 }));
    titlebar.append(title, closeBtn);

    const steps = div("pw-steps");
    const step1 = div("pw-step");
    const step1Num = span("pw-step-num");
    step1Num.textContent = "1";
    step1.append(step1Num, document.createTextNode(t("Connect")));
    const step2 = div("pw-step");
    const step2Num = span("pw-step-num");
    step2Num.textContent = "2";
    step2.append(step2Num, document.createTextNode(t("Select models")));
    const stepArrow = span("pw-step-arrow");
    stepArrow.append(createLucideIcon(ChevronRight, { size: 14 }));
    steps.append(step1, stepArrow, step2);

    const pageConnect = div("pw-page");

    const baseUrlInput = makeInput("text", "https://api.deepseek.com/v1");
    if (prefill?.baseUrl) baseUrlInput.value = prefill.baseUrl;
    const protocolSelect = new AppDropdown(
      PROTOCOL_OPTIONS,
      apiProtocol,
      { ariaLabel: t("API protocol"), className: "pw-dropdown" },
    );
    const protocolHint = span("pw-hint");
    const rawEndpointInput = document.createElement("input");
    rawEndpointInput.type = "checkbox";
    rawEndpointInput.checked = rawEndpoint;
    rawEndpointInput.setAttribute("aria-label", t("Full endpoint URL"));
    const rawEndpointRow = document.createElement("label");
    rawEndpointRow.className = "pw-hint";
    rawEndpointRow.append(rawEndpointInput, document.createTextNode(t("Full endpoint URL — use exactly as entered")));
    rawEndpointInput.addEventListener("change", () => {
      rawEndpoint = rawEndpointInput.checked;
      manualRawEndpointInput.checked = rawEndpoint;
    });
    const refreshProtocolHint = (): void => {
      const protocol = resolveLlmApiProtocol({ baseUrl: baseUrlInput.value, apiProtocol });
      protocolHint.textContent = `${apiProtocol === "auto" ? t("Auto: ") : t("Selected: ")}${protocolLabel(protocol)}${t(". Auto uses the URL only; no model request is sent.")}`;
    };
    const apiKeyInput = makeInput(
      "password",
      t("sk-…  (local servers: leave empty)"),
    );
    if (prefill?.draftApiKey) apiKeyInput.value = prefill.draftApiKey;
    const canUseSavedKey = (): boolean =>
      Boolean(
        prefill?.hasSavedApiKey &&
        !apiKeyInput.value.trim() &&
        normalizeBaseForCompare(baseUrlInput.value) ===
          normalizeBaseForCompare(prefill.baseUrl),
      );
    const apiKeyWrap = div("pw-input-wrap");
    const eyeBtn = makeBtn("", "pw-input-icon");
    eyeBtn.tabIndex = -1;
    let keyRevealed = false;
    const setKeyRevealed = (value: boolean): void => {
      keyRevealed = value;
      apiKeyInput.type = value ? "text" : "password";
      eyeBtn.replaceChildren(
        createLucideIcon(value ? EyeOff : Eye, { size: 14 }),
      );
      eyeBtn.setAttribute("aria-label", value ? t("Hide API key") : t("Show API key"));
    };
    eyeBtn.addEventListener("mousedown", (event) => event.preventDefault());
    eyeBtn.addEventListener("click", () => setKeyRevealed(!keyRevealed));
    setKeyRevealed(false);
    apiKeyWrap.append(apiKeyInput, eyeBtn);

    const keyHint = document.createElement("p");
    keyHint.className = "pw-hint";
    keyHint.append(createLucideIcon(Lock, { size: 11 }));
    const keyHintText = span("");
    keyHint.append(keyHintText);
    const refreshKeyHint = (): void => {
      if (canUseSavedKey() && prefill) {
        keyHint.classList.add("pw-saved-key-note");
        apiKeyInput.placeholder = t("Using saved API key — enter a new one to override");
        keyHintText.textContent = t(
          "Saved API key from “{name}” will be used — enter a new key to override.",
          { name: prefill.sourceProviderName },
        );
      } else {
        keyHint.classList.remove("pw-saved-key-note");
        apiKeyInput.placeholder = t("sk-…  (local servers: leave empty)");
        keyHintText.textContent =
          t("Encrypted on this device (safeStorage) — never written to settings.json.");
      }
    };
    baseUrlInput.addEventListener("input", () => {
      refreshProtocolHint();
      refreshKeyHint();
    });
    apiKeyInput.addEventListener("input", refreshKeyHint);
    protocolSelect.addEventListener("change", () => {
      apiProtocol = protocolSelect.value as LlmApiProtocol;
      manualProtocolSelect.value = apiProtocol;
      refreshProtocolHint();
      refreshManualProtocolHint();
    });
    refreshProtocolHint();
    refreshKeyHint();

    const errorBanner = div("pw-error");
    errorBanner.hidden = true;
    errorBanner.append(createLucideIcon(TriangleAlert, { size: 14 }));
    const errorText = span("pw-error-text");
    const retryBtn = makeBtn(t("Retry"), "pw-retry");
    errorBanner.append(errorText, retryBtn);

    const actionsConnect = div("pw-actions");
    const manualAddBtn = makeBtn(t("Manual add…"), "pw-linkbtn");
    const cancelBtn = makeBtn(t("Cancel"));
    const detectBtn = makeBtn(t("Detect models"), "pw-btn pw-btn-primary action-primary");
    actionsConnect.append(
      manualAddBtn,
      div("pw-spacer"),
      cancelBtn,
      detectBtn,
    );

    pageConnect.append(
      makeField(t("Base URL"), baseUrlInput),
      makeField(t("API protocol"), protocolSelect.el, protocolHint),
      rawEndpointRow,
      makeField(t("API Key"), apiKeyWrap, keyHint),
      errorBanner,
      actionsConnect,
    );

    const pageList = div("pw-page");

    const sourceBar = div("pw-source");
    sourceBar.hidden = !isProviderScoped;
    const sourceInfo = div("pw-source-info");
    const sourceUrlEl = span("pw-source-url");
    const sourceCredEl = span("pw-source-cred");
    const sourceEditBtn = makeBtn(t("Edit…"), "pw-linkbtn pw-source-edit");
    sourceInfo.append(sourceUrlEl, sourceCredEl);
    sourceBar.append(sourceInfo, sourceEditBtn);

    const updateSourceBar = (base: string, usedSavedKey: boolean, typedKey: string): void => {
      sourceBar.hidden = !isProviderScoped;
      if (!isProviderScoped) return;
      sourceUrlEl.textContent = base;
      sourceUrlEl.title = base;
      sourceCredEl.replaceChildren();
      sourceCredEl.classList.toggle("is-saved", usedSavedKey || Boolean(typedKey));
      if (typedKey) {
        sourceCredEl.append(createLucideIcon(Lock, { size: 10 }), document.createTextNode(t("Draft API key")));
      } else if (usedSavedKey) {
        sourceCredEl.append(createLucideIcon(Lock, { size: 10 }), document.createTextNode(t("Saved API key")));
      } else {
        sourceCredEl.textContent = t("Local (no key)");
      }
    };

    const searchInput = makeInput("text", "Filter models…");
    searchInput.setAttribute("aria-label", t("Filter models"));
    const searchWrap = div("pw-input-wrap pw-search");
    const searchIcon = span("pw-search-icon");
    searchIcon.append(createLucideIcon(Search, { size: 14 }));
    const searchClearBtn = makeBtn("", "pw-input-icon");
    searchClearBtn.tabIndex = -1;
    searchClearBtn.setAttribute("aria-label", t("Clear search"));
    searchClearBtn.append(createLucideIcon(X, { size: 14 }));
    searchClearBtn.style.display = "none";
    searchWrap.append(searchIcon, searchInput, searchClearBtn);

    const listEl = div("pw-list");

    const listMeta = div("pw-list-meta");
    const countEl = span("pw-count");
    const selectTools = div("pw-select-tools");
    const selectAllBtn = makeBtn(t("Select all"), "pw-linkbtn pw-tool-btn");
    const clearSelBtn = makeBtn(t("Clear"), "pw-linkbtn pw-tool-btn");
    selectTools.append(selectAllBtn, clearSelBtn);
    listMeta.append(countEl, selectTools);

    const actionsList = div("pw-actions");
    const listCancelBtn = makeBtn(t("Cancel"));
    const addBtn = makeBtn(t("Add {count} providers", { count: 0 }), "pw-btn pw-btn-primary action-primary");
    addBtn.disabled = true;
    actionsList.append(
      div("pw-spacer"),
      listCancelBtn,
      addBtn,
    );

    pageList.append(sourceBar, searchWrap, listMeta, listEl, actionsList);

    const pageManual = div("pw-page");
    const manualBaseUrl = makeInput("text", "https://api.deepseek.com/v1");
    const manualModelId = makeInput("text", "deepseek-chat");
    const manualApiKey = makeInput(
      "password",
      t("sk-…  (local servers: leave empty)"),
    );
    const manualErrorBanner = div("pw-error");
    const manualProtocolSelect = new AppDropdown(
      PROTOCOL_OPTIONS,
      apiProtocol,
      { ariaLabel: t("API protocol"), className: "pw-dropdown" },
    );
    const manualProtocolHint = span("pw-hint");
    const manualRawEndpointInput = rawEndpointInput.cloneNode(true) as HTMLInputElement;
    const manualRawEndpointRow = document.createElement("label");
    manualRawEndpointRow.className = "pw-hint";
    manualRawEndpointRow.append(manualRawEndpointInput, document.createTextNode(t("Full endpoint URL — use exactly as entered")));
    manualRawEndpointInput.addEventListener("change", () => {
      rawEndpoint = manualRawEndpointInput.checked;
      rawEndpointInput.checked = rawEndpoint;
    });
    const refreshManualProtocolHint = (): void => {
      const protocol = resolveLlmApiProtocol({ baseUrl: manualBaseUrl.value, apiProtocol });
      manualProtocolHint.textContent = `${apiProtocol === "auto" ? t("Auto: ") : t("Selected: ")}${protocolLabel(protocol)}`;
    };
    manualBaseUrl.addEventListener("input", refreshManualProtocolHint);
    manualProtocolSelect.addEventListener("change", () => {
      apiProtocol = manualProtocolSelect.value as LlmApiProtocol;
      protocolSelect.value = apiProtocol;
      refreshProtocolHint();
      refreshManualProtocolHint();
    });
    refreshManualProtocolHint();
    manualErrorBanner.hidden = true;
    manualErrorBanner.append(createLucideIcon(TriangleAlert, { size: 14 }));
    const manualErrorText = span("pw-error-text");
    manualErrorBanner.append(manualErrorText);
    const manualBackBtn = makeBtn(t("Back"));
    const manualCancelBtn = makeBtn(t("Cancel"));
    const manualAddConfirmBtn = makeBtn(
      t("Add provider"),
      "pw-btn pw-btn-primary action-primary",
    );
    const actionsManual = div("pw-actions");
    actionsManual.append(
      manualBackBtn,
      div("pw-spacer"),
      manualCancelBtn,
      manualAddConfirmBtn,
    );
    pageManual.append(
      makeField(t("Base URL"), manualBaseUrl),
      makeField(t("API protocol"), manualProtocolSelect.el, manualProtocolHint),
      manualRawEndpointRow,
      makeField(t("Model ID"), manualModelId),
      makeField(t("API Key"), manualApiKey),
      manualErrorBanner,
      actionsManual,
    );

    const isDecision = (model: string): boolean => decisionModels.has(model);
    const isDupe = (model: string): boolean => {
      const key = `${normalizeBaseForCompare(lastBaseUrl)}::${model.toLowerCase()}`;
      return isDecision(model) ? key === existingDecision : existing.has(key);
    };
    const selectableModels = (): string[] => models.filter((m) => !isDupe(m) && !isDecision(m));

    const listedModels = (): string[] =>
      models.filter((model) => {
        if (isDecision(model)) return false;
        if (!modelMatchesQuery(model, query)) return false;
        if (!classifyNonChatModel(model)) return true;
        return query.trim().length > 0 || showOther;
      });

    const selectedChat = (): string[] => [...selected].filter((model) => !isDecision(model));
    const selectedDecision = (): string | undefined => [...selected].find(isDecision);

    const addLabel = (chat: number, decision: boolean): string => {
      if (!decision) {
        return chat === 1
          ? t("Add {count} provider", { count: 1 })
          : t("Add {count} providers", { count: chat });
      }
      if (chat === 0) return t("Add decision model");
      const providers =
        chat === 1
          ? t("{count} provider", { count: 1 })
          : t("{count} providers", { count: chat });
      return t("Add {providers} + decision model", { providers: providers });
    };

    const updateFooter = (): void => {
      const chat = selectedChat().length;
      const decision = selectedDecision() !== undefined;
      const selectableCount = selectableModels().length;
      const shownSelectable = listedModels().filter((model) => !isDupe(model));
      const shownSelected = shownSelectable.filter((model) => selected.has(model)).length;
      if (query.trim()) {
        countEl.textContent = t("{shownSelected} of {length} matches", { shownSelected: shownSelected, length: shownSelectable.length });
      } else if (selectableCount === 0 && models.length > 0) {
        countEl.textContent = t("All {count} detected models are already added", { count: models.length });
      } else {
        countEl.textContent = t("{chat} of {length} selected", { chat: chat, length: selectableCount });
      }
      selectAllBtn.disabled = probing || shownSelectable.length === 0 || shownSelected === shownSelectable.length;
      clearSelBtn.disabled = probing || selected.size === 0;
      addBtn.textContent = addLabel(chat, decision);
      addBtn.disabled = probing || (chat === 0 && !decision);
    };

    const setListBusy = (busy: boolean): void => {
      searchInput.disabled = busy;
      selectAllBtn.disabled = busy;
      clearSelBtn.disabled = busy;
      sourceEditBtn.disabled = busy;
      if (busy) {
        addBtn.disabled = true;
        countEl.textContent = "";
      } else {
        updateFooter();
      }
    };

    const fallbackBadge = (model: string): HTMLElement => {
      const seg = model.includes("/") ? (model.split("/").pop() ?? model) : model;
      const ch = (seg.trim()[0] ?? "?").toUpperCase();
      const el = span("pw-brand-fallback");
      el.textContent = ch;
      return el;
    };

    const buildRow = (model: string, kind: string | null): HTMLElement => {
      const row = div("pw-row");
      row.setAttribute("role", "checkbox");
      const check = div("pw-check");
      check.append(createLucideIcon(Check, { size: 11, strokeWidth: 3 }));
      const brand = div("pw-brand");
      const brandKey = matchModelBrand({ baseUrl: lastBaseUrl, modelId: model });
      brand.append(
        brandKey ? createBrandIcon(brandKey, 18) : fallbackBadge(model),
      );
      const name = span("pw-model");
      name.append(document.createTextNode(model));
      if (kind) {
        const kindNote = span("pw-model-kind");
        kindNote.textContent = ` · ${kind}`;
        name.append(kindNote);
      }
      row.append(check, brand, name);

      if (isDupe(model)) {
        row.classList.add("sel", "disabled");
        row.setAttribute("aria-checked", "true");
        row.setAttribute("aria-disabled", "true");
        const chip = span("pw-chip");
        chip.textContent = t("Added");
        row.append(chip);
        return row;
      }
      if (selected.has(model)) row.classList.add("sel");
      row.setAttribute("aria-checked", selected.has(model) ? "true" : "false");
      row.addEventListener("click", () => {
        if (selected.has(model)) {
          selected.delete(model);
        } else {
          if (isDecision(model)) for (const other of decisionModels) selected.delete(other);
          selected.add(model);
        }
        renderList();
        updateFooter();
      });
      return row;
    };

    const buildDecisionHeader = (count: number): HTMLElement => {
      const group = div("pw-group pw-group-static");
      const label = span("pw-group-label");
      label.textContent = t("Decision models ({count})", { count: count });
      const sub = span("pw-group-sub");
      sub.textContent = existingDecision
        ? t("Used by Computer Use, not chat — pick one to replace the current decision model")
        : t("Used by Computer Use, not chat — pick one");
      sub.title = sub.textContent;
      group.append(label, sub);
      return group;
    };

    const buildGroupRow = (count: number): HTMLElement => {
      const group = div("pw-group");
      if (showOther) group.classList.add("open");
      const chev = span("pw-chev");
      chev.append(createLucideIcon(ChevronRight, { size: 14 }));
      const label = span("pw-group-label");
      label.textContent = t("Other models ({count})", { count: count });
      const sub = span("pw-group-sub");
      const kinds = new Set(
        models
          .map((m) => classifyNonChatModel(m))
          .filter((k): k is string => k !== null),
      );
      sub.textContent = kinds.size > 0
        ? t("{value} — hidden by default", { value: [...kinds].join(" · ") })
        : t("hidden by default");
      sub.title = sub.textContent;
      const toggle = makeBtn(showOther ? t("Hide") : t("Show all"), "pw-linkbtn");
      group.append(chev, label, sub, toggle);
      group.addEventListener("click", () => {
        showOther = !showOther;
        renderList();
      });
      return group;
    };

    const buildLoadingRow = (baseUrl: string): HTMLElement => {
      const el = div("pw-loading");
      const spinner = createLucideIcon(LoaderCircle, { size: 18 });
      spinner.classList.add("pw-spin");
      const text = span("");
      text.append("Fetching models from ");
      const host = span("pw-loading-host");
      host.textContent = hostLabelOf(baseUrl);
      text.append(host, "…");
      el.append(spinner, text);
      return el;
    };

    const renderList = (): void => {
      const q = query.trim();
      type ListItem =
        | { key: string; sig: string; build: () => HTMLElement }
      const chatItems: ListItem[] = [];
      const decisionItems: ListItem[] = [];
      const otherItems: ListItem[] = [];
      for (const model of models) {
        if (!modelMatchesQuery(model, q)) continue;
        if (isDecision(model)) {
          decisionItems.push({
            key: `dec:${model}`,
            sig: `${model}|dec|${selected.has(model) ? 1 : 0}`,
            build: () => buildRow(model, "decision model"),
          });
          continue;
        }
        const kind = classifyNonChatModel(model);
        const item: ListItem = {
          key: `mod:${model}`,
          sig: `${model}|${kind ?? ""}|${selected.has(model) ? 1 : 0}`,
          build: () => buildRow(model, kind),
        };
        (kind ? otherItems : chatItems).push(item);
      }
      const ordered: ListItem[] = [...chatItems];
      if (decisionItems.length > 0) {
        ordered.push({
          key: "__decision_header__",
          sig: String(decisionItems.length),
          build: () => buildDecisionHeader(decisionItems.length),
        });
        ordered.push(...decisionItems);
      }
      if (otherItems.length > 0) {
        if (!q) {
          ordered.push({
            key: "__other_header__",
            sig: `${otherItems.length}|${showOther ? 1 : 0}`,
            build: () => buildGroupRow(otherItems.length),
          });
        }
        if (q || showOther) ordered.push(...otherItems);
      }
      reconcileKeyedChildren(listEl, ordered, {
        key: (item) => item.key,
        signature: (item) => item.sig,
        create: (item) => item.build(),
        update: (el, item) => {
          const fresh = item.build();
          el.className = fresh.className;
          for (const attr of Array.from(el.attributes)) {
            if (!fresh.hasAttribute(attr.name)) el.removeAttribute(attr.name);
          }
          for (const attr of Array.from(fresh.attributes)) {
            el.setAttribute(attr.name, attr.value);
          }
          el.replaceChildren(...Array.from(fresh.childNodes));
        },
        ...(q
          ? {
              empty: {
                key: "no-matches",
                create: () => {
                  const empty = div("pw-empty");
                  empty.textContent = t("No matches");
                  return empty;
                },
              },
            }
          : {}),
      });
    };

    const setPage = (page: Page): void => {
      pageConnect.hidden = page !== "connect";
      pageList.hidden = page !== "list";
      pageManual.hidden = page !== "manual";
      steps.hidden = page === "manual" || (isProviderScoped && page === "list");
      title.textContent =
        page === "manual"
          ? t("Add Provider — Manual")
          : isProviderScoped
            ? t("Detect models")
            : t("Add Provider");
      step1.classList.toggle("on", page !== "manual");
      step2.classList.toggle("on", page === "list");
      if (page === "connect") {
        requestAnimationFrame(() => {
          if (baseUrlInput.value.trim() && !apiKeyInput.value.trim() && !canUseSavedKey()) {
            apiKeyInput.focus();
          } else {
            baseUrlInput.focus();
          }
        });
      } else if (page === "manual") {
        requestAnimationFrame(() => manualModelId.focus());
      }
    };

    const finish = (value: ProviderWizardPick | null): void => {
      if (settled) return;
      settled = true;
      overlay.remove();
      window.removeEventListener("keydown", onKeyDown, true);
      resolve(value);
    };

    const showError = (message: string): void => {
      errorText.textContent = message;
      errorBanner.hidden = false;
    };

    const runDetect = (): void => {
      if (probing) return;
      errorBanner.hidden = true;
      const base = normalizeLlmBaseUrl(baseUrlInput.value, rawEndpoint);
      const key = apiKeyInput.value.trim();
      const useSavedKey = canUseSavedKey();
      if (!base || !/^https?:\/\//i.test(base)) {
        setPage("connect");
        showError(probeErrorMessage("invalid_url"));
        return;
      }
      if (!key && !useSavedKey && !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(base)) {
        setPage("connect");
        showError(probeErrorMessage("missing_key"));
        return;
      }
      const bridge = window.jellybot;
      if (!bridge || typeof bridge.probeLlmModels !== "function") {
        setPage("connect");
        showError(t("Detection is unavailable in this build — use Manual add."));
        return;
      }
      probing = true;
      lastBaseUrl = base;
      lastUsedSavedKey = useSavedKey;
      updateSourceBar(base, useSavedKey, key);
      setPage("list");
      setListBusy(true);
      listEl.replaceChildren(buildLoadingRow(base));
      void bridge
        .probeLlmModels({
          baseUrl: base,
          apiKey: key,
          ...(useSavedKey && prefill ? { providerId: prefill.sourceProviderId } : {}),
          ...(apiProtocol !== "auto" ? { apiProtocol } : {}),
        })
        .then((result) => {
          probing = false;
          if (settled) return;
          if (!result.ok) {
            setListBusy(false);
            setPage("connect");
            showError(probeErrorMessage(result.reason));
            return;
          }
          models = result.models;
          decisionModels = new Set(result.decisionModels ?? []);
          selected.clear();
          query = "";
          showOther = false;
          searchInput.value = "";
          searchClearBtn.style.display = "none";
          renderList();
          setListBusy(false);
          requestAnimationFrame(() => searchInput.focus());
        });
    };

    const submitManual = (): void => {
      const base = normalizeLlmBaseUrl(manualBaseUrl.value, rawEndpoint);
      const modelId = manualModelId.value.trim();
      const key = manualApiKey.value.trim();
      manualErrorBanner.hidden = true;
      if (!base || !/^https?:\/\//i.test(base)) {
        manualErrorText.textContent = t("Enter a valid http(s) base URL.");
        manualErrorBanner.hidden = false;
        return;
      }
      if (!modelId) {
        manualErrorText.textContent = t("Enter the model id.");
        manualErrorBanner.hidden = false;
        return;
      }
      const copyApiKeyFromProviderId =
        !key &&
        prefill?.hasSavedApiKey &&
        normalizeBaseForCompare(base) === normalizeBaseForCompare(prefill.baseUrl)
          ? prefill.sourceProviderId
          : undefined;
      finish({
        baseUrl: base,
        apiKey: key,
        ...(copyApiKeyFromProviderId ? { copyApiKeyFromProviderId } : {}),
        models: [modelId],
        apiProtocol,
        ...(rawEndpoint ? { rawEndpoint: true } : {}),
      });
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        finish(null);
      }
    };
    const connectSubmitKey = (event: KeyboardEvent): void => {
      if (event.key === "Enter" && !isImeComposing(event)) {
        event.preventDefault();
        event.stopPropagation();
        runDetect();
      }
    };
    const manualSubmitKey = (event: KeyboardEvent): void => {
      if (event.key === "Enter" && !isImeComposing(event)) {
        event.preventDefault();
        event.stopPropagation();
        submitManual();
      }
    };

    closeBtn.addEventListener("click", () => finish(null));
    cancelBtn.addEventListener("click", () => finish(null));
    listCancelBtn.addEventListener("click", () => finish(null));
    manualCancelBtn.addEventListener("click", () => finish(null));
    retryBtn.addEventListener("click", () => runDetect());
    detectBtn.addEventListener("click", () => runDetect());
    sourceEditBtn.addEventListener("click", () => {
      errorBanner.hidden = true;
      setPage("connect");
    });
    baseUrlInput.addEventListener("keydown", connectSubmitKey);
    apiKeyInput.addEventListener("keydown", connectSubmitKey);

    manualAddBtn.addEventListener("click", () => {
      manualBaseUrl.value = baseUrlInput.value.trim();
      refreshManualProtocolHint();
      manualApiKey.value = apiKeyInput.value;
      manualErrorBanner.hidden = true;
      setPage("manual");
    });
    manualBackBtn.addEventListener("click", () => setPage("connect"));
    manualAddConfirmBtn.addEventListener("click", () => submitManual());
    manualBaseUrl.addEventListener("keydown", manualSubmitKey);
    manualModelId.addEventListener("keydown", manualSubmitKey);
    manualApiKey.addEventListener("keydown", manualSubmitKey);

    searchInput.addEventListener("input", () => {
      query = searchInput.value;
      searchClearBtn.style.display = query ? "grid" : "none";
      renderList();
      updateFooter();
    });
    searchInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") event.preventDefault();
    });
    searchClearBtn.addEventListener("click", () => {
      searchInput.value = "";
      query = "";
      searchClearBtn.style.display = "none";
      renderList();
      updateFooter();
      searchInput.focus();
    });
    selectAllBtn.addEventListener("click", () => {
      for (const model of listedModels()) {
        if (!isDupe(model)) selected.add(model);
      }
      renderList();
      updateFooter();
    });
    clearSelBtn.addEventListener("click", () => {
      selected.clear();
      renderList();
      updateFooter();
    });
    addBtn.addEventListener("click", () => {
      const chat = selectedChat();
      const decision = selectedDecision();
      if (chat.length === 0 && !decision) return;
      const typedKey = apiKeyInput.value.trim();
      const copyApiKeyFromProviderId =
        !typedKey && lastUsedSavedKey && prefill ? prefill.sourceProviderId : undefined;
      finish({
        baseUrl: lastBaseUrl,
        apiKey: typedKey,
        ...(copyApiKeyFromProviderId ? { copyApiKeyFromProviderId } : {}),
        models: chat,
        ...(decision ? { decisionModel: decision } : {}),
        apiProtocol,
        ...(rawEndpoint ? { rawEndpoint: true } : {}),
      });
    });

    overlay.addEventListener("mousedown", (event) => {
      if (event.target === overlay) finish(null);
    });
    window.addEventListener("keydown", onKeyDown, true);

    dialog.append(titlebar, steps, pageConnect, pageList, pageManual);
    overlay.append(dialog);
    document.body.append(overlay);
    if (options.autoDetect) {
      runDetect();
    } else {
      setPage("connect");
      updateFooter();
    }
  });
}
