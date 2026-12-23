import { Plus, Trash2 } from "lucide";
import {
  decisionEndpoint,
  normalizeDecisionApiProtocol,
  resolveDecisionApiProtocol,
  type DecisionApiProtocol,
} from "../../../../llm/apiProtocol.js";
import { AppDropdown } from "../../ui/appDropdown.js";
import { createLucideIcon } from "../../ui/icons.js";
import { t } from "../../../../i18n/t.js";
import { createKeyField, createKeyStatusBadge } from "./keyStatusBadge.js";

export type JevModelForm = {
  name: string;
  baseUrl: string;
  modelId: string;
  apiProtocol?: DecisionApiProtocol;
};

export type JevModelViewState = {
  profile: JevModelForm | null;
  keyConfigured: boolean;
  busy: boolean;
};

function element<Tag extends keyof HTMLElementTagNameMap>(tag: Tag, className: string, text = ""): HTMLElementTagNameMap[Tag] {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

function button(className: string, label: string): HTMLButtonElement {
  const control = element("button", className, label);
  control.type = "button";
  return control;
}

function input(name: string, placeholder: string, type = "text"): HTMLInputElement {
  const control = element("input", "setting-input");
  control.name = name;
  control.type = type;
  control.placeholder = placeholder;
  control.spellcheck = false;
  control.autocomplete = "off";
  return control;
}

function field(label: string, control: HTMLElement): HTMLLabelElement {
  const row = element("label", "setting-field");
  row.append(element("span", "setting-field-label", label), control);
  return row;
}

function inlineField(label: string, control: HTMLElement): HTMLElement {
  const row = element("div", "setting-toggle-row setting-inline-field");
  row.append(element("span", "setting-field-label", label), control);
  return row;
}

export class JevModelSettingsView {
  readonly addButton = button("setting-btn setting-btn-icon", "");
  readonly nameInput = input("jevName", "Jev");
  readonly baseUrlInput = input("jevBaseUrl", "https://openrouter.ai/api");
  readonly modelIdInput = input("jevModelId", "typesafe/jev-1.14");
  readonly apiProtocolSelect = new AppDropdown(
    [
      { value: "auto", label: t("Auto (from URL)") },
      { value: "systemone", label: t("System One (Jev / OpenRouter)") },
      { value: "gemini", label: t("Gemini Decisions") },
    ],
    "auto",
    { ariaLabel: t("API protocol") },
  );
  readonly apiKeyInput = input("jevApiKey", t("Paste API key — click Save to apply"), "password");
  readonly saveButton = button("setting-btn action-primary", t("Save"));
  readonly testButton = button("setting-btn", t("Test"));
  readonly deleteButton = button("setting-btn action-danger", "");
  readonly clearKeyButton = button("setting-btn action-danger", t("Clear key"));

  private readonly listEl = element("div", "setting-provider-list");
  private readonly detailEl = element("div", "setting-provider-detail");
  private readonly keyBlock = element("div", "setting-api-key-block");
  private readonly keyStatus = document.createElement("div");
  private readonly actions = element("div", "setting-card-actions");

  constructor(private readonly parts: { body: HTMLElement; footer: HTMLElement; status: HTMLElement }) {
    this.addButton.setAttribute("aria-label", t("Add decision model"));
    this.addButton.title = t("Add decision model");
    this.addButton.append(createLucideIcon(Plus, { size: 14 }));
    this.deleteButton.append(createLucideIcon(Trash2, { size: 14 }), document.createTextNode(t(" Delete")));
    this.testButton.title = t("Send one small decision request to check the model and key");

    const listHeader = element("div", "setting-provider-list-header");
    listHeader.append(element("span", "setting-field-label", t("Model")), this.addButton);
    this.listEl.setAttribute("role", "listbox");

    const nameModelRow = element("div", "setting-field-row setting-field-row-2");
    nameModelRow.append(field(t("Name"), this.nameInput), field(t("Model ID"), this.modelIdInput));
    this.detailEl.append(
      nameModelRow,
      field(t("Base URL"), this.baseUrlInput),
      inlineField(t("API protocol"), this.apiProtocolSelect.el),
    );
    const updateProtocolHint = (): void => this.refreshProtocolHint();
    this.baseUrlInput.addEventListener("input", updateProtocolHint);
    this.modelIdInput.addEventListener("input", updateProtocolHint);
    this.apiProtocolSelect.addEventListener("change", updateProtocolHint);
    this.apiKeyInput.id = "setting-jev-api-key";
    const apiKeyField = createKeyField(t("API key"), this.apiKeyInput, this.keyStatus);
    this.keyBlock.append(apiKeyField.label, apiKeyField.control);
    this.actions.append(this.saveButton, this.testButton, this.deleteButton, this.clearKeyButton);

    parts.body.append(listHeader, this.listEl, this.detailEl, this.keyBlock);
    parts.footer.prepend(this.actions);
  }

  render(state: JevModelViewState): void {
    const { profile } = state;
    this.listEl.replaceChildren(profile ? this.profileRow(profile) : this.emptyRow());
    this.detailEl.hidden = !profile;
    this.keyBlock.hidden = !profile;
    this.actions.hidden = !profile;
    if (profile) {
      this.setValue(this.nameInput, profile.name);
      this.setValue(this.baseUrlInput, profile.baseUrl);
      this.setValue(this.modelIdInput, profile.modelId);
      this.apiProtocolSelect.value = profile.apiProtocol ?? "auto";
    } else {
      this.apiProtocolSelect.value = "auto";
    }
    this.refreshProtocolHint();
    this.keyStatus.replaceChildren(createKeyStatusBadge(state.keyConfigured));
    this.addButton.disabled = state.busy || !!profile;
    this.apiProtocolSelect.disabled = state.busy || !profile;
    this.saveButton.disabled = state.busy || !profile;
    this.testButton.disabled = state.busy || !profile || !state.keyConfigured;
    this.deleteButton.disabled = state.busy || !profile;
    this.clearKeyButton.disabled = state.busy || !state.keyConfigured;
  }

  readForm(): JevModelForm {
    const apiProtocol = normalizeDecisionApiProtocol(this.apiProtocolSelect.value);
    return {
      name: this.nameInput.value,
      baseUrl: this.baseUrlInput.value,
      modelId: this.modelIdInput.value,
      ...(apiProtocol === "systemone" || apiProtocol === "gemini" ? { apiProtocol } : {}),
    };
  }

  takeApiKeyDraft(): string {
    const draft = this.apiKeyInput.value.trim();
    this.apiKeyInput.value = "";
    return draft;
  }

  hasApiKeyDraft(): boolean {
    return this.apiKeyInput.value.trim().length > 0;
  }

  setStatus(message: string | null, kind: "ok" | "error" | "info" = "info"): void {
    const el = this.parts.status;
    el.hidden = !message;
    el.textContent = message ?? "";
    el.className = message ? `setting-card-status is-${kind}` : "setting-card-status";
  }

  onFieldsChange(handler: () => void): void {
    for (const control of [this.nameInput, this.baseUrlInput, this.modelIdInput]) {
      control.addEventListener("input", handler);
    }
    this.apiProtocolSelect.addEventListener("change", handler);
  }

  onApiKeyCommit(handler: () => void): void {
    this.apiKeyInput.addEventListener("blur", handler);
    this.apiKeyInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        handler();
      }
    });
  }

  dispose(): void {
    this.apiProtocolSelect.dispose();
  }

  private refreshProtocolHint(): void {
    const selected = normalizeDecisionApiProtocol(this.apiProtocolSelect.value);
    const baseUrl = this.baseUrlInput.value.trim();
    const model = this.modelIdInput.value.trim();
    const config = {
      baseUrl,
      ...(model ? { model } : {}),
      ...(selected ? { apiProtocol: selected } : {}),
    };
    const resolved = resolveDecisionApiProtocol(config);
    const label = resolved === "gemini" ? t("Gemini Decisions") : t("System One");
    const explicit = selected === "systemone" || selected === "gemini";
    const endpoint = baseUrl ? decisionEndpoint(config, resolved) : "";
    this.apiProtocolSelect.el.title = `${explicit ? t("Selected: ") : t("Auto: ")}${label}${endpoint ? ` · ${endpoint}` : ""}`;
  }

  private setValue(control: HTMLInputElement, value: string): void {
    if (document.activeElement !== control && control.value !== value) control.value = value;
  }

  private emptyRow(): HTMLElement {
    return element(
      "div",
      "setting-provider-list-empty",
      t("No decision model configured"),
    );
  }

  private profileRow(profile: JevModelForm): HTMLElement {
    const row = element("div", "setting-provider-row is-selected");
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", "true");
    const badge = element("span", "setting-provider-active-badge", t("Active"));
    badge.title = t("Speeds up OCR-based Computer Use");
    row.append(
      element("span", "setting-provider-row-title", profile.name || "Jev"),
      element("span", "setting-provider-row-meta", profile.modelId),
      badge,
    );
    return row;
  }
}
