import { icon } from "./icons.js";
import { cardHeaderIcon } from "./cardHeaderIcons.js";
import {
  DECISION_DEVICE_TARGET,
  decisionTargetKey,
  type DecisionApiProtocol,
  type DecisionHubController,
  type DecisionHubProfile,
  type DecisionHubSnapshot,
  type DecisionModelConfig,
  type DecisionProfileDraft,
  type DeviceSyncDecisionModel,
} from "./DecisionHubController.js";
import { decisionEndpoint, resolveDecisionApiProtocol } from "../../../src/llm/apiProtocol.js";

type AttrValue = string | boolean | undefined | ((event: Event) => void);

const LOCAL_HTTP_RE = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i;

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, AttrValue> = {},
  ...children: Array<Node | string | null | undefined>
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (typeof value === "function") node.addEventListener(key.replace(/^on/, ""), value as EventListener);
    else if (typeof value === "boolean") {
      if (value) node.setAttribute(key, "");
    } else if (value !== undefined) node.setAttribute(key, value);
  }
  for (const child of children) {
    if (child == null) continue;
    if (typeof child === "string") {
      if (child.startsWith("<svg")) {
        const template = document.createElement("template");
        template.innerHTML = child;
        node.append(template.content);
      } else node.append(document.createTextNode(child));
    } else node.append(child);
  }
  return node;
}

function statusChip(label: string, kind: "ok" | "warn" | "muted"): HTMLElement {
  return h("span", { class: `th-status is-${kind}` }, label);
}

function reportFailure(reason: unknown): void {
  window.alert(reason instanceof Error ? reason.message : String(reason));
}

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).hostname;
  } catch {
    return baseUrl;
  }
}

function modelMark(_source?: { name: string; baseUrl: string; modelId: string }): HTMLElement {
  return h("span", { class: "th-provider-mark" }, icon("route", 14));
}

function modelMetaText(config: DecisionModelConfig): string {
  return `${config.modelId} · ${hostOf(config.baseUrl)}`;
}

function modelCopy(source: { name: string; config: DecisionModelConfig }): HTMLElement {
  const text = modelMetaText(source.config);
  return h("span", { class: "th-profile-copy" },
    h("span", { class: "th-profile-name", title: source.name }, source.name),
    h("span", { class: "th-profile-meta", title: `${source.config.modelId} · ${source.config.baseUrl}` }, text));
}

function sameTarget(a: DecisionModelConfig, b: DecisionModelConfig): boolean {
  return decisionTargetKey(a) === decisionTargetKey(b);
}

function protocolHintText(
  config: Pick<DecisionModelConfig, "baseUrl" | "modelId" | "apiProtocol">,
): string {
  const endpointConfig = {
    baseUrl: config.baseUrl.trim(),
    ...(config.modelId.trim() ? { model: config.modelId.trim() } : {}),
    apiProtocol: config.apiProtocol ?? "auto",
  };
  const resolved = resolveDecisionApiProtocol(endpointConfig);
  const label = resolved === "gemini" ? "Gemini Decisions" : "System One";
  const prefix = config.apiProtocol === "systemone" || config.apiProtocol === "gemini" ? "Selected" : "Auto";
  const endpoint = endpointConfig.baseUrl ? decisionEndpoint(endpointConfig, resolved) : "";
  return endpoint ? `${prefix}: ${label} · ${endpoint}` : `${prefix}: ${label}`;
}

function fromProfile(profile: DecisionHubProfile): DecisionProfileDraft {
  return {
    baseUrl: profile.config.baseUrl,
    modelId: profile.config.modelId,
    apiProtocol: profile.config.apiProtocol ?? "auto",
    apiKey: "",
  };
}

function draftChanged(draft: DecisionProfileDraft & { name: string }, profile: DecisionHubProfile): boolean {
  return draft.name.trim() !== profile.name
    || draft.baseUrl.trim() !== profile.config.baseUrl
    || draft.modelId.trim() !== profile.config.modelId
    || (draft.apiProtocol ?? "auto") !== (profile.config.apiProtocol ?? "auto")
    || (draft.apiKey ?? "") !== "";
}

function textInput(
  value: string, label: string, placeholder: string, onInput: (value: string) => void,
): HTMLInputElement {
  const input = h("input", {
    class: "th-input", type: "text", value, "aria-label": label, placeholder,
    autocomplete: "off", spellcheck: "false",
  }) as HTMLInputElement;
  input.addEventListener("input", () => onInput(input.value));
  return input;
}

function selectOptions(select: HTMLSelectElement): HTMLOptionElement[] {
  return Array.from(select.querySelectorAll("option"));
}

function setSelectValue(select: HTMLSelectElement, value: string): void {
  for (const option of selectOptions(select)) {
    if (option.value === value) option.setAttribute("selected", "");
    else option.removeAttribute("selected");
  }
}

function getSelectValue(select: HTMLSelectElement): string {
  const options = selectOptions(select);
  return (options.find((option) => option.selected) ?? options[0])?.value ?? "";
}

function protocolSelect(
  value: DecisionApiProtocol,
  onChange: (value: DecisionApiProtocol) => void,
): HTMLSelectElement {
  const select = h("select", { class: "th-input th-mode-select", "aria-label": "API protocol" },
    h("option", { value: "auto" }, "Auto (from URL)"),
    h("option", { value: "systemone" }, "System One (Jev / OpenRouter)"),
    h("option", { value: "gemini" }, "Gemini Decisions")) as HTMLSelectElement;
  setSelectValue(select, value);
  select.addEventListener("change", () => {
    const next = getSelectValue(select);
    onChange(next === "systemone" || next === "gemini" ? next : "auto");
  });
  return select;
}

function apiKeyField(
  value: string, configured: boolean, revealed: boolean, onInput: (value: string) => void,
  onToggle: (revealed: boolean) => void,
): HTMLElement {
  const input = h("input", {
    class: "th-input", type: revealed ? "text" : "password", value, "aria-label": "API key",
    placeholder: configured ? "•••••• (leave blank to keep)" : "sk-… (local servers: leave empty)",
    autocomplete: "new-password", spellcheck: "false",
  }) as HTMLInputElement;
  input.addEventListener("input", () => onInput(input.value));
  const eye = h("span", { class: "s3-eye", ...(revealed ? { hidden: true } : {}) }, icon("eye", 13));
  const eyeOff = h("span", { class: "s3-eye", ...(revealed ? {} : { hidden: true }) }, icon("eyeOff", 13));
  const toggle = h("button", {
    class: "th-icon-btn", type: "button",
    "aria-label": revealed ? "Hide API key" : "Show API key",
    onclick: () => {
      const next = input.type === "password";
      input.type = next ? "text" : "password";
      eye.hidden = next;
      eyeOff.hidden = !next;
      toggle.setAttribute("aria-label", next ? "Hide API key" : "Show API key");
      onToggle(next);
    },
  }, eye, eyeOff);
  return h("div", { class: "s3-secret-row" }, input, toggle);
}

export function renderDecisionHubView(controller: DecisionHubController): HTMLElement {
  const snapshot = controller.getSnapshot();
  if (snapshot.status !== "ready") {
    const text = snapshot.status === "loading"
      ? "Loading encrypted decision models…"
      : (snapshot.statusDetail ?? "Encrypted storage is unavailable.");
    return h("div", { class: "token-hub-body is-status" }, h("div", { class: "th-empty-row" }, text));
  }
  if (!snapshot.profiles.length) {
    return h("div", { class: "token-hub-body is-status" },
      h("div", { class: "th-empty-row" }, "No decision models yet. Add one to push System One settings to your devices."));
  }
  const selected = snapshot.profiles.find((profile) => profile.id === snapshot.selectedProfileId)
    ?? snapshot.profiles[0]
    ?? null;
  return h("div", { class: "token-hub-body" },
    h("aside", { class: "th-rail" }, profileList(snapshot, controller)),
    selected
      ? profileDetail(selected, controller)
      : h("div", { class: "th-detail th-empty-detail" },
          h("div", { class: "th-empty-row" }, "Select a decision model.")));
}

export function repaintDecisionHubCard(
  container: HTMLElement,
  buildCard: () => HTMLElement,
): boolean {
  const card = container.querySelector<HTMLElement>(".decision-hub-card");
  if (!card) return false;
  const list = card.querySelector<HTMLElement>(".th-provider-list");
  const detail = card.querySelector<HTMLElement>(".th-detail");
  const railScroll = list?.scrollTop ?? 0;
  const detailScroll = detail?.scrollTop ?? 0;
  const fresh = buildCard();
  card.replaceWith(fresh);
  const freshList = fresh.querySelector<HTMLElement>(".th-provider-list");
  const freshDetail = fresh.querySelector<HTMLElement>(".th-detail");
  if (freshList) freshList.scrollTop = railScroll;
  if (freshDetail && freshDetail !== detail) freshDetail.scrollTop = detailScroll;
  return true;
}

export function repaintDeviceDecisionCard(
  container: HTMLElement,
  buildCard: () => HTMLElement,
): boolean {
  const card = container.querySelector<HTMLElement>(".th-device-card.decision-device-card");
  if (!card) return false;
  const focused = document.activeElement as HTMLElement | null;
  const action = focused?.dataset.providerAction ?? null;
  const fresh = buildCard();
  card.replaceWith(fresh);
  if (!action) return true;
  const next = fresh.querySelector<HTMLButtonElement>(`[data-provider-action="${action}"]:not(:disabled)`);
  next?.focus({ preventScroll: true });
  return true;
}

function profileList(snapshot: DecisionHubSnapshot, controller: DecisionHubController): HTMLElement {
  const list = h("ul", { class: "th-provider-list", role: "listbox", "aria-label": "Decision models" });
  for (const profile of snapshot.profiles) {
    const selected = profile.id === snapshot.selectedProfileId;
    const meta = modelMetaText(profile.config);
    const row = h("li", {
      class: "th-provider-row",
      role: "option",
      "aria-selected": String(selected),
      "data-provider-id": profile.id,
      tabindex: "0",
    },
      modelMark({ name: profile.name, ...profile.config }),
      h("span", { class: "th-provider-copy" },
        h("span", { class: "th-provider-name", title: profile.name }, profile.name),
        h("span", { class: "th-provider-meta", title: meta }, meta)),
      profile.apiKeyConfigured ? statusChip("Key set", "ok") : statusChip("No key", "muted"));
    row.addEventListener("click", () => controller.selectProfile(profile.id));
    row.addEventListener("keydown", (event) => {
      const key = (event as KeyboardEvent).key;
      if (key !== "Enter" && key !== " ") return;
      event.preventDefault();
      controller.selectProfile(profile.id);
    });
    list.append(row);
  }
  return list;
}

function profileDetail(profile: DecisionHubProfile, controller: DecisionHubController): HTMLElement {
  const detail = h("div", { class: "th-detail" });
  let draft: (DecisionProfileDraft & { name: string }) | null = null;
  let lastCurrent: DecisionHubProfile = profile;
  let selectedDeviceId = controller.getSendDevice();
  let revealed = false;

  const paint = () => {
    const snapshot = controller.getSnapshot();
    const current = snapshot.profiles.find((item) => item.id === profile.id) ?? profile;
    const active = document.activeElement as HTMLElement | null;
    const focusKey = active && detail.contains(active) ? (active.dataset.decisionFocus ?? null) : null;
    if (!draft || !draftChanged(draft, lastCurrent)) draft = { name: current.name, ...fromProfile(current) };
    lastCurrent = current;
    const working = draft;

    const state = h("span", { class: "th-detail-save-state", role: "status", "aria-live": "polite" });
    const protocolHint = h("span", { class: "th-field-hint" });
    const refreshProtocolHint = () => {
      protocolHint.textContent = protocolHintText(working);
    };
    const nameInput = textInput(working.name, "Name", "Jev", (value) => {
      working.name = value;
      sync();
    });
    const modelInput = textInput(working.modelId, "Model ID", "typesafe/jev-1.14", (value) => {
      working.modelId = value;
      refreshProtocolHint();
      sync();
    });
    const baseUrlInput = textInput(working.baseUrl, "Base URL", "https://openrouter.ai/api", (value) => {
      working.baseUrl = value;
      refreshProtocolHint();
      sync();
    });
    const protocolField = protocolSelect(working.apiProtocol ?? "auto", (value) => {
      working.apiProtocol = value;
      refreshProtocolHint();
      sync();
    });
    refreshProtocolHint();

    const save = h("button", { class: "ghost-btn th-detail-save action-primary", type: "button", disabled: true }, "Save changes");
    const cancel = h("button", { class: "ghost-btn th-detail-cancel", type: "button", hidden: true }, "Cancel");
    const removeBtn = h("button", { class: "ghost-btn th-detail-delete action-danger", type: "button" }, icon("trash2", 13), "Delete");

    const dirty = (): boolean => draftChanged(working, current);
    const sync = () => {
      const isDirty = dirty();
      save.disabled = !isDirty;
      cancel.hidden = !isDirty;
      state.textContent = isDirty ? "Unsaved changes" : "";
      paintSend();
    };

    const sendStatus = h("span", { class: "th-field-hint s3-send-status", role: "status", "aria-live": "polite" });
    const devices = controller.getDevices();
    const deviceSelect = h("select", {
      class: "th-input th-mode-select", "aria-label": "Device", "data-decision-focus": "device",
    },
      h("option", { value: "" }, devices.length ? "Choose a device…" : "No devices yet"),
      ...devices.map((device) => h("option", {
        value: device.deviceId, ...(device.online ? {} : { disabled: true }),
      }, `${device.name}${device.online ? "" : " (offline)"}`))) as HTMLSelectElement;
    if (!devices.some((device) => device.deviceId === selectedDeviceId && device.online)) {
      selectedDeviceId = "";
      controller.setSendDevice("");
    }
    setSelectValue(deviceSelect, selectedDeviceId);
    deviceSelect.addEventListener("change", () => {
      selectedDeviceId = getSelectValue(deviceSelect);
      controller.setSendDevice(selectedDeviceId);
      if (selectedDeviceId) void controller.loadDeviceSyncPreview(selectedDeviceId).catch(() => {});
      else paint();
    });
    const sendButton = h("button", {
      class: "ghost-btn action-primary", type: "button", "data-decision-focus": "send",
    }) as HTMLButtonElement;
    sendButton.addEventListener("click", () => {
      if (!selectedDeviceId) return;
      const preview = controller.getDeviceSyncPreview(selectedDeviceId);
      const device = devices.find((item) => item.deviceId === selectedDeviceId);
      const onDevice = preview?.deviceModel ?? null;
      if (onDevice && !sameTarget(onDevice, current.config)) {
        confirmDeviceDecision({
          title: "Replace decision model?",
          subtitle: device?.name ?? "Device",
          message: `This device currently uses ${onDevice.modelId}. Sending replaces it with ${current.config.modelId}.`,
          action: "Replace",
          onConfirm: () => controller.pushProfileToDevice(selectedDeviceId, profile.id),
        });
        return;
      }
      void controller.pushProfileToDevice(selectedDeviceId, profile.id).catch(() => {});
    });

    function paintSend(): void {
      const device = devices.find((item) => item.deviceId === selectedDeviceId);
      const pending = selectedDeviceId ? controller.getSyncPending(selectedDeviceId) : null;
      const preview = selectedDeviceId ? controller.getDeviceSyncPreview(selectedDeviceId) : null;
      const operation = selectedDeviceId ? controller.getDeviceOperation(selectedDeviceId, "push", profile.id) : null;
      const error = selectedDeviceId ? controller.getSyncError(selectedDeviceId) : null;
      const onDevice = preview?.deviceModel ?? null;
      const isDirty = dirty();
      let label = "Send";
      let hint = "Pick an online device to receive this decision model.";
      let enabled = false;
      if (selectedDeviceId) {
        if (!device?.online) hint = "Device offline.";
        else if (pending === "preview") hint = "Checking device…";
        else if (!preview) hint = error ?? "Checking device…";
        else if (!preview.supportsSync) hint = "Update this device to sync decision model settings remotely.";
        else {
          enabled = pending === null && !isDirty && operation?.status !== "done";
          if (operation?.status === "pending") { label = "Sending…"; hint = "Sending…"; }
          else if (operation?.status === "failed") { label = "Retry"; hint = operation.error ?? error ?? "Send failed."; }
          else if (operation?.status === "done") { label = "Sent"; hint = controller.getSyncAnnouncement(selectedDeviceId); }
          else if (onDevice && sameTarget(onDevice, current.config)) {
            label = "Update";
            hint = `This device already uses ${onDevice.modelId}. Sending updates it in place.`;
          } else if (onDevice) {
            label = "Replace";
            hint = `This device currently uses ${onDevice.modelId}. Sending replaces its decision model.`;
          } else hint = "This device has no decision model configured yet.";
          if (isDirty && pending === null) hint = `${hint} Save changes before sending.`.trim();
        }
      }
      sendButton.textContent = label;
      sendButton.disabled = !enabled;
      sendButton.setAttribute("aria-busy", String(operation?.status === "pending"));
      sendStatus.textContent = hint;
    }

    save.addEventListener("click", () => {
      save.disabled = true;
      state.textContent = "Saving…";
      void controller.updateProfile(profile.id, {
        name: working.name,
        config: {
          baseUrl: working.baseUrl,
          modelId: working.modelId,
          ...(working.apiProtocol === "systemone" || working.apiProtocol === "gemini"
            ? { apiProtocol: working.apiProtocol }
            : {}),
          apiKey: working.apiKey ?? "",
        },
      }).catch((err: unknown) => {
        save.disabled = false;
        state.textContent = "Unsaved changes";
        reportFailure(err);
      });
    });
    cancel.addEventListener("click", () => {
      draft = { name: current.name, ...fromProfile(current) };
      paint();
    });
    removeBtn.addEventListener("click", () => confirmDeleteProfile(current, controller));

    detail.replaceChildren(
      h("div", { class: "th-detail-main" },
        h("section", { class: "th-detail-section", "aria-label": "Connection" },
          h("h3", { class: "th-detail-section-title" }, "Connection"),
          h("div", { class: "th-detail-fields" },
            h("label", { class: "th-detail-field" }, h("span", { class: "th-detail-label" }, "Name"), nameInput),
            h("label", { class: "th-detail-field" }, h("span", { class: "th-detail-label" }, "Model ID"), modelInput),
            h("label", { class: "th-detail-field th-detail-field-full" }, h("span", { class: "th-detail-label" }, "Base URL"), baseUrlInput),
            h("label", { class: "th-detail-field th-detail-field-full" },
              h("span", { class: "th-detail-label" }, "API protocol"),
              protocolField,
              protocolHint),
            h("div", { class: "th-detail-field th-detail-field-full" },
              h("span", { class: "th-detail-label" }, "API key"),
              apiKeyField(working.apiKey ?? "", current.apiKeyConfigured, revealed,
                (value) => { working.apiKey = value; sync(); },
                (value) => { revealed = value; }),
              h("span", { class: "th-field-hint" }, "Stored encrypted — it never echoes back. Leave blank to keep it.")))),
        h("section", { class: "th-detail-section", "aria-label": "Send to device" },
          h("h3", { class: "th-detail-section-title" }, "Send to device"),
          h("div", { class: "s3-send-row" }, deviceSelect, sendButton),
          sendStatus)),
      h("div", { class: "th-detail-actions" }, removeBtn, state, cancel, save),
    );
    sync();
    if (focusKey) detail.querySelector<HTMLElement>(`[data-decision-focus="${focusKey}"]`)?.focus({ preventScroll: true });
  };

  const unsubscribe = controller.subscribe(() => {
    if (!detail.isConnected) {
      unsubscribe();
      return;
    }
    if (!controller.getSnapshot().profiles.some((item) => item.id === profile.id)) {
      unsubscribe();
      return;
    }
    paint();
  });
  paint();
  return detail;
}

function confirmDeleteProfile(profile: DecisionHubProfile, controller: DecisionHubController): void {
  const overlay = h("div", { class: "th-overlay" });
  const dialog = h("div", { class: "th-dialog", role: "dialog", "aria-modal": "true", "aria-label": "Delete decision model" });
  const close = () => { overlay.remove(); window.removeEventListener("keydown", onKey, true); };
  const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
  const cancel = h("button", { class: "ghost-btn", type: "button", onclick: close }, "Cancel");
  const submit = h("button", {
    class: "ghost-btn action-danger", type: "button",
    onclick: () => { close(); void controller.removeProfile(profile.id).catch(reportFailure); },
  }, "Delete");
  dialog.append(
    h("h2", { class: "th-dialog-title" }, "Delete decision model?"),
    h("p", { class: "th-confirm-copy" },
      `Remove “${profile.name}” from the Relay? Devices that already received it keep their local settings and will not be changed.`),
    h("div", { class: "th-dialog-actions" }, cancel, submit));
  overlay.append(dialog);
  overlay.addEventListener("mousedown", (event) => { if (event.target === overlay) close(); });
  window.addEventListener("keydown", onKey, true);
  document.body.append(overlay);
  submit.focus();
}

export function openAddDecisionModelDialog(controller: DecisionHubController): void {
  const overlay = h("div", { class: "th-overlay" });
  const dialog = h("div", { class: "th-dialog", role: "dialog", "aria-modal": "true", "aria-label": "Add decision model" });
  const finish = () => { overlay.remove(); window.removeEventListener("keydown", onKey, true); };
  const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") finish(); };
  overlay.addEventListener("mousedown", (event) => { if (event.target === overlay) finish(); });
  window.addEventListener("keydown", onKey, true);

  const draft: DecisionProfileDraft & { name: string } = {
    name: "", baseUrl: "", modelId: "", apiProtocol: "auto", apiKey: "",
  };
  let revealed = false;
  const protocolHint = h("span", { class: "th-field-hint" });
  const refreshProtocolHint = () => {
    protocolHint.textContent = protocolHintText(draft);
  };
  const nameInput = textInput("", "Name", "Jev", (value) => { draft.name = value; });
  const modelInput = textInput("", "Model ID", "typesafe/jev-1.14", (value) => {
    draft.modelId = value;
    refreshProtocolHint();
  });
  const baseUrlInput = textInput("", "Base URL", "https://openrouter.ai/api", (value) => {
    draft.baseUrl = value;
    refreshProtocolHint();
  });
  const protocolField = protocolSelect("auto", (value) => {
    draft.apiProtocol = value;
    refreshProtocolHint();
  });
  refreshProtocolHint();
  const errorRow = h("div", { class: "th-inline-error", role: "alert", hidden: true }, icon("warn", 13), h("span", {}));
  const show = (message: string) => {
    errorRow.hidden = false;
    (errorRow.lastChild as HTMLElement).textContent = message;
  };

  const submit = h("button", { class: "ghost-btn action-primary", type: "button" }, "Add model");
  const cancel = h("button", { class: "ghost-btn", type: "button", onclick: finish }, "Cancel");
  submit.addEventListener("click", () => {
    const name = draft.name.trim();
    const baseUrl = draft.baseUrl.trim();
    const modelId = draft.modelId.trim();
    const apiKey = (draft.apiKey ?? "").trim();
    if (!name) { show("Profile name is required."); nameInput.focus(); return; }
    if (controller.getSnapshot().profiles.some((profile) => profile.name.trim().toLowerCase() === name.toLowerCase())) {
      show("A decision model with this name already exists.");
      nameInput.focus();
      return;
    }
    if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) { show("Enter a valid http(s) base URL."); baseUrlInput.focus(); return; }
    if (!modelId) { show("Model ID is required."); modelInput.focus(); return; }
    if (!apiKey && !LOCAL_HTTP_RE.test(baseUrl)) { show("API key required — local servers can leave it empty."); return; }
    submit.disabled = true;
    void controller.addProfile({
      name,
      config: {
        baseUrl,
        modelId,
        ...(draft.apiProtocol === "systemone" || draft.apiProtocol === "gemini"
          ? { apiProtocol: draft.apiProtocol }
          : {}),
        apiKey,
      },
    })
      .then(finish)
      .catch((err: unknown) => {
        submit.disabled = false;
        show(err instanceof Error ? err.message : String(err));
      });
  });

  dialog.append(
    h("div", { class: "th-dialog-head" },
      h("h2", { class: "th-dialog-title" }, "Add Decision Model"),
      h("button", { class: "th-icon-btn", type: "button", "aria-label": "Close", onclick: finish }, icon("x", 14))),
    h("div", { class: "th-dialog-page" },
      h("div", { class: "th-field" }, h("span", { class: "th-field-label" }, "Name"), nameInput,
        h("span", { class: "th-field-hint" }, "Shown in the Hub list and when sending to a device.")),
      h("div", { class: "th-field" }, h("span", { class: "th-field-label" }, "Model ID"), modelInput),
      h("div", { class: "th-field" }, h("span", { class: "th-field-label" }, "Base URL"), baseUrlInput),
      h("div", { class: "th-field" }, h("span", { class: "th-field-label" }, "API protocol"), protocolField, protocolHint),
      h("div", { class: "th-field" }, h("span", { class: "th-field-label" }, "API key"),
        apiKeyField("", false, revealed,
          (value) => { draft.apiKey = value; },
          (value) => { revealed = value; }),
        h("span", { class: "th-field-hint" }, "Stored with AES-256-GCM in the relay database. The key is not shown again.")),
      errorRow),
    h("div", { class: "th-dialog-actions" }, cancel, submit));
  overlay.append(dialog);
  document.body.append(overlay);
  nameInput.focus();
}

function decisionDeviceDialog(title: string, subtitle: string): {
  dialog: HTMLElement; body: HTMLElement; footer: HTMLElement; close: () => void; onClose: (fn: () => void) => void;
} {
  const previousFocus = document.activeElement as HTMLElement | null;
  const overlay = h("div", { class: "th-overlay th-device-overlay" });
  const dialog = h("div", { class: "th-dialog th-device-dialog", role: "dialog", "aria-modal": "true", "aria-label": title });
  const body = h("div", { class: "th-device-dialog-body" });
  const footer = h("div", { class: "th-device-dialog-footer" });
  let cleanup = () => {};
  const close = () => {
    cleanup();
    overlay.remove();
    if (previousFocus?.isConnected) previousFocus.focus();
    else document.querySelector<HTMLButtonElement>(".decision-device-card .th-device-add")?.focus();
  };
  const closeButton = h("button", { class: "th-icon-btn", type: "button", "aria-label": "Close", onclick: close }, icon("x", 14));
  dialog.append(h("div", { class: "th-dialog-head" },
    h("div", {}, h("h2", { class: "th-dialog-title" }, title), h("div", { class: "th-dialog-sub" }, subtitle)),
    closeButton), body, footer);
  overlay.append(dialog);
  overlay.addEventListener("mousedown", (event) => { if (event.target === overlay) close(); });
  overlay.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); close(); }
    if (event.key !== "Tab") return;
    const buttons = [...dialog.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    const first = buttons[0], last = buttons[buttons.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  });
  document.body.append(overlay);
  closeButton.focus();
  return { dialog, body, footer, close, onClose: (fn) => { cleanup = fn; } };
}

function confirmDeviceDecision(opts: {
  title: string; subtitle: string; message: string; action: string; danger?: boolean; onConfirm: () => Promise<unknown>;
}): void {
  const modal = decisionDeviceDialog(opts.title, opts.subtitle);
  modal.dialog.classList.add("th-device-confirm");
  modal.body.append(h("p", { class: "th-device-confirm-copy" }, opts.message));
  const cancel = h("button", { class: "ghost-btn", type: "button", onclick: modal.close }, "Cancel");
  const submit = h("button", {
    class: `ghost-btn th-device-confirm-submit ${opts.danger ? "is-danger action-danger" : "action-primary"}`,
    type: "button",
    onclick: () => { modal.close(); void opts.onConfirm().catch(() => {}); },
  }, opts.action);
  modal.footer.append(cancel, submit);
  cancel.focus();
}

function openDecisionDeviceHubDialog(deviceId: string, deviceName: string, controller: DecisionHubController): void {
  const modal = decisionDeviceDialog("Send from Hub", `To ${deviceName}`);
  const done = h("button", { class: "ghost-btn", type: "button", onclick: modal.close }, "Done");
  modal.footer.append(done);
  const render = () => {
    const activeId = (document.activeElement as HTMLElement | null)?.dataset.hubProviderId;
    const preview = controller.getDeviceSyncPreview(deviceId);
    const pending = controller.getSyncPending(deviceId);
    const error = controller.getSyncError(deviceId);
    const busy = pending !== null;
    modal.body.replaceChildren();
    if (!preview || pending === "preview") {
      modal.body.append(h("div", { class: "th-empty-row", role: "status" }, pending === "preview" ? "Loading Hub models…" : error ?? "Loading models…"));
      if (error && !busy) modal.body.append(h("button", {
        class: "th-link-btn th-device-retry", type: "button",
        onclick: () => { void controller.loadDeviceSyncPreview(deviceId).catch(() => {}); },
      }, "Retry"));
      return;
    }
    if (error) modal.body.append(h("div", { class: "th-inline-error", role: "alert" }, icon("warn", 13), h("span", {}, error)));
    if (!preview.deviceOnline || !preview.supportsSync) {
      modal.body.append(h("div", { class: "th-empty-row" }, preview.deviceOnline
        ? "Update this device to sync decision model settings remotely."
        : "Device offline — sending settings is unavailable."));
      return;
    }
    const onDevice = preview.deviceModel;
    const rows = h("ul", { class: "th-device-hub-list", "aria-label": "Hub decision models" });
    for (const profile of preview.hubProfiles) {
      const operation = controller.getDeviceOperation(deviceId, "push", profile.id);
      const replacing = onDevice !== null && !sameTarget(onDevice, profile.config);
      const label = operation?.status === "pending" ? "Sending…"
        : operation?.status === "done" ? "Sent"
        : operation?.status === "failed" ? "Failed · Retry"
        : !onDevice ? "Add" : replacing ? "Replace" : "Update";
      const action = h("button", {
        class: `th-device-hub-action action-primary${operation?.status === "done" ? " is-done" : operation?.status === "failed" ? " is-error" : ""}`,
        type: "button", "data-hub-provider-id": profile.id, "aria-label": `${label}: ${profile.name}`,
        disabled: busy || operation?.status === "done",
        "aria-busy": String(operation?.status === "pending"),
        onclick: () => {
          if (replacing && onDevice) {
            confirmDeviceDecision({
              title: "Replace decision model?",
              subtitle: deviceName,
              message: `This device currently uses ${onDevice.modelId}. Sending replaces it with ${profile.config.modelId}.`,
              action: "Replace",
              onConfirm: () => controller.pushProfileToDevice(deviceId, profile.id),
            });
            return;
          }
          void controller.pushProfileToDevice(deviceId, profile.id).catch(() => {});
        },
      }, operation?.status === "pending" ? h("span", { class: "spinner th-button-spinner", "aria-hidden": "true" })
        : operation?.status === "done" ? icon("check", 13) : operation?.status === "failed" ? icon("refresh", 13) : null,
      label);
      rows.append(h("li", { class: "th-device-hub-row" }, modelMark({ name: profile.name, ...profile.config }), modelCopy(profile), action));
    }
    if (!preview.hubProfiles.length) rows.append(h("li", { class: "th-empty-row" }, "No decision models in the Hub yet."));
    modal.body.append(rows);
    if (activeId) {
      const button = [...rows.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.dataset.hubProviderId === activeId);
      if (button && !button.disabled) button.focus(); else done.focus();
    }
  };
  modal.onClose(controller.subscribe(render));
  render();
  void controller.loadDeviceSyncPreview(deviceId).catch(() => {});
}

function deviceModelChips(model: DeviceSyncDecisionModel): HTMLElement[] {
  return model.apiKeyConfigured ? [] : [statusChip("No API key", "warn")];
}

export function buildDeviceDecisionCard(
  deviceId: string, deviceName: string, online: boolean, controller: DecisionHubController,
): HTMLElement {
  const snapshot = controller.getSnapshot();
  const preview = controller.getDeviceSyncPreview(deviceId);
  const pending = controller.getSyncPending(deviceId);
  const error = controller.getSyncError(deviceId);
  const model = preview?.deviceModel ?? null;
  const busy = pending !== null;
  const available = online && preview?.deviceOnline && preview.supportsSync && snapshot.status === "ready";
  const status = !online ? (model ? "Offline · showing last loaded decision model" : "Device offline")
    : pending === "preview" ? "Loading device decision model…"
    : !preview ? (error ? "Could not load device decision model" : "Loading device decision model…")
    : !preview.supportsSync ? "Update this device to manage decision model settings remotely."
    : model ? `${model.name} · ${model.modelId}` : "No decision model on this device";
  const rows = h("ul", { class: "th-device-profiles", "aria-label": `Decision model on ${deviceName}` });
  if (model) {
    const copying = controller.getDeviceOperation(deviceId, "pull", DECISION_DEVICE_TARGET);
    const removing = controller.getDeviceOperation(deviceId, "remove", DECISION_DEVICE_TARGET);
    const label = copying?.status === "pending" ? "Copying…" : copying?.status === "done" ? "Copied"
      : copying?.status === "failed" ? "Failed · Retry" : "Copy to Relay";
    const copyButton = h("button", {
      class: `ghost-btn th-device-copy${copying?.status === "done" ? " is-done" : copying?.status === "failed" ? " is-error" : ""}`,
      type: "button", "data-provider-action": "copy", "aria-label": `${label}: ${model.name}`,
      disabled: !available || busy || copying?.status === "done",
      "aria-busy": String(copying?.status === "pending"),
      onclick: () => {
        if (model.match === "overwrite") confirmDeviceDecision({
          title: "Replace model in Relay?", subtitle: model.name, action: "Replace",
          message: `A decision model with this endpoint and model ID already exists in the Hub. Replace it with the copy from ${deviceName}?`,
          onConfirm: () => controller.pullModelFromDevice(deviceId, model.name),
        });
        else void controller.pullModelFromDevice(deviceId, model.name).catch(() => {});
      },
    }, copying?.status === "pending" ? h("span", { class: "spinner th-button-spinner", "aria-hidden": "true" })
      : icon(copying?.status === "done" ? "check" : copying?.status === "failed" ? "refresh" : "copy", 13), label);
    const removeButton = h("button", {
      class: "th-icon-btn th-device-delete action-danger action-danger-list", type: "button", "data-provider-action": "delete",
      "aria-busy": String(removing?.status === "pending"),
      "aria-label": `Delete decision model from ${deviceName}`,
      title: removing?.error ?? "Delete from this device",
      disabled: !available || busy,
      onclick: () => confirmDeviceDecision({
        title: "Delete decision model?", subtitle: deviceName, action: "Delete", danger: true,
        message: `Remove ${model.name} (${model.modelId}) from ${deviceName}? Computer Use will fall back to its default path.`,
        onConfirm: () => controller.removeModelFromDevice(deviceId),
      }),
    }, removing?.status === "pending" ? h("span", { class: "spinner th-button-spinner", "aria-hidden": "true" })
      : icon(removing?.status === "failed" ? "refresh" : "trash2", 13));
    const chips = deviceModelChips(model);
    rows.append(h("li", { class: "th-device-profile-row", "data-provider-id": DECISION_DEVICE_TARGET },
      modelMark(model),
      h("span", { class: "th-profile-copy" },
        h("span", { class: "th-profile-name", title: model.name }, model.name),
        h("span", { class: "th-profile-meta", title: `${model.modelId} · ${model.baseUrl}` }, modelMetaText(model)),
        chips.length ? h("span", { class: "s3-chip-row" }, ...chips) : null),
      h("div", { class: "th-device-row-actions" }, copyButton, removeButton)));
  }
  if (!model) rows.append(h("li", { class: "th-empty-row" },
    !online ? "Connect this device to load its decision model."
      : preview?.supportsSync ? "This device has no decision model configured." : status));
  const body = h("div", { class: "card-body flush" }, rows,
    h("span", { class: "th-device-live", role: "status", "aria-live": "polite", "aria-atomic": "true" }, controller.getSyncAnnouncement(deviceId)));
  if (error || snapshot.status === "unavailable") {
    body.append(h("div", { class: "th-inline-error th-device-sync-error", role: "alert" }, icon("warn", 13),
      h("span", {}, error ?? snapshot.statusDetail ?? "Encrypted storage is unavailable."),
      ...(online && !busy ? [h("button", { class: "th-link-btn", type: "button", onclick: () => {
        void controller.loadDeviceSyncPreview(deviceId).catch(() => {});
      } }, "Retry")] : [])));
  }
  return h("div", { class: "card th-device-card decision-device-card", "data-device-id": deviceId },
    h("div", { class: "card-head" },
      h("span", { class: "ic card-header-symbol" }, cardHeaderIcon("decision")),
      h("div", { class: "th-device-heading" }, h("div", { class: "t" }, "Decision Model"), h("div", { class: "d", role: "status" }, status)),
      h("div", { class: "card-actions" }, h("button", {
        class: "ghost-btn th-device-add action-primary", type: "button", disabled: !available || busy,
        onclick: () => openDecisionDeviceHubDialog(deviceId, deviceName, controller),
      }, icon("plus", 13), "Send from Hub"))), body);
}
