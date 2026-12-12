import { icon } from "./icons.js";
import { cardHeaderIcon } from "./cardHeaderIcons.js";
import {
  imageGenTargetKey,
  type DeviceSyncImageGenProvider,
  type ImageGenApiProtocol,
  type ImageGenHubController,
  type ImageGenHubProfile,
  type ImageGenHubSnapshot,
  type ImageGenImageInput,
  type ImageGenModelConfig,
  type ImageGenProfileDraft,
} from "./ImageGenHubController.js";
import { imageGenEndpoint, resolveImageGenApiProtocol } from "../../../src/llm/apiProtocol.js";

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

function switchControl(checked: boolean, label: string, onChange: (checked: boolean) => void): HTMLElement {
  const input = h("input", { type: "checkbox", "aria-label": label }) as HTMLInputElement;
  input.checked = checked;
  input.addEventListener("change", () => onChange(input.checked));
  return h("label", { class: "th-switch" }, input, h("span", { class: "th-switch-track" }));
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

function protocolBadge(config: Pick<ImageGenModelConfig, "baseUrl" | "modelId" | "apiProtocol" | "rawEndpoint">): string {
  return resolveImageGenApiProtocol({
    baseUrl: config.baseUrl,
    model: config.modelId,
    rawEndpoint: config.rawEndpoint,
    apiProtocol: config.apiProtocol,
  }) === "gemini" ? "Gemini" : "OpenAI";
}

function protocolHintText(config: Pick<ImageGenModelConfig, "baseUrl" | "modelId" | "apiProtocol" | "rawEndpoint">): {
  resolved: "openai_images" | "gemini";
  text: string;
} {
  const endpointConfig = {
    baseUrl: config.baseUrl.trim(),
    ...(config.modelId.trim() ? { model: config.modelId.trim() } : {}),
    rawEndpoint: config.rawEndpoint,
    apiProtocol: config.apiProtocol ?? "auto",
  };
  const resolved = resolveImageGenApiProtocol(endpointConfig);
  const label = resolved === "gemini" ? "Gemini" : "OpenAI Images";
  const prefix = config.apiProtocol === "openai_images" || config.apiProtocol === "gemini" ? "Selected" : "Auto";
  const endpoint = endpointConfig.baseUrl ? imageGenEndpoint(endpointConfig, resolved) : "";
  return { resolved, text: endpoint ? `${prefix}: ${label} · ${endpoint}` : `${prefix}: ${label}` };
}

function modelMark(_source?: { name: string; baseUrl: string; modelId: string }): HTMLElement {
  return h("span", { class: "th-provider-mark" }, icon("image", 14));
}

function modelMetaText(config: Pick<ImageGenModelConfig, "baseUrl" | "modelId">): string {
  return `${config.modelId} · ${hostOf(config.baseUrl)}`;
}

function modelCopy(source: { name: string; config: Pick<ImageGenModelConfig, "baseUrl" | "modelId"> }): HTMLElement {
  const text = modelMetaText(source.config);
  return h("span", { class: "th-profile-copy" },
    h("span", { class: "th-profile-name", title: source.name }, source.name),
    h("span", { class: "th-profile-meta", title: `${source.config.modelId} · ${source.config.baseUrl}` }, text));
}

function fromProfile(profile: ImageGenHubProfile): ImageGenProfileDraft {
  return {
    baseUrl: profile.config.baseUrl,
    modelId: profile.config.modelId,
    apiProtocol: profile.config.apiProtocol ?? "auto",
    rawEndpoint: profile.config.rawEndpoint === true,
    ...(typeof profile.config.watermark === "boolean" ? { watermark: profile.config.watermark } : {}),
    ...(profile.config.imageInput ? { imageInput: profile.config.imageInput } : {}),
    apiKey: "",
  };
}

function draftChanged(draft: ImageGenProfileDraft & { name: string }, profile: ImageGenHubProfile): boolean {
  const config = profile.config;
  return draft.name.trim() !== profile.name
    || draft.baseUrl.trim() !== config.baseUrl
    || draft.modelId.trim() !== config.modelId
    || (draft.apiProtocol ?? "auto") !== (config.apiProtocol ?? "auto")
    || draft.rawEndpoint !== (config.rawEndpoint === true)
    || draft.watermark !== config.watermark
    || draft.imageInput !== config.imageInput
    || (draft.apiKey ?? "") !== "";
}

function toPayloadConfig(draft: ImageGenProfileDraft): ImageGenProfileDraft {
  return {
    baseUrl: draft.baseUrl,
    modelId: draft.modelId,
    apiKey: draft.apiKey ?? "",
    apiProtocol: draft.apiProtocol ?? "auto",
    rawEndpoint: draft.rawEndpoint === true,
    ...(typeof draft.watermark === "boolean" ? { watermark: draft.watermark } : {}),
    ...(draft.imageInput ? { imageInput: draft.imageInput } : {}),
  };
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

function protocolSelect(value: ImageGenApiProtocol, onChange: (value: ImageGenApiProtocol) => void): HTMLSelectElement {
  const select = h("select", { class: "th-input th-mode-select", "aria-label": "API protocol" },
    h("option", { value: "auto" }, "Auto (from URL)"),
    h("option", { value: "openai_images" }, "OpenAI Images"),
    h("option", { value: "gemini" }, "Gemini")) as HTMLSelectElement;
  setSelectValue(select, value);
  select.addEventListener("change", () => {
    const next = getSelectValue(select);
    onChange(next === "openai_images" || next === "gemini" ? next : "auto");
  });
  return select;
}

function watermarkSelect(value: boolean | undefined, onChange: (value: boolean | undefined) => void): HTMLSelectElement {
  const select = h("select", { class: "th-input th-mode-select", "aria-label": "Watermark" },
    h("option", { value: "default" }, "Provider default"),
    h("option", { value: "on" }, "On"),
    h("option", { value: "off" }, "Off")) as HTMLSelectElement;
  setSelectValue(select, value === true ? "on" : value === false ? "off" : "default");
  select.addEventListener("change", () => {
    const next = getSelectValue(select);
    onChange(next === "on" ? true : next === "off" ? false : undefined);
  });
  return select;
}

function imageInputSelect(
  value: ImageGenImageInput | undefined,
  onChange: (value: ImageGenImageInput | undefined) => void,
): HTMLSelectElement {
  const select = h("select", { class: "th-input th-mode-select", "aria-label": "Image input" },
    h("option", { value: "disabled" }, "Disabled"),
    h("option", { value: "base64" }, "Base64 (inline)"),
    h("option", { value: "url" }, "Cloud Storage URL (S3/COS)")) as HTMLSelectElement;
  setSelectValue(select, value ?? "disabled");
  select.addEventListener("change", () => {
    const next = getSelectValue(select);
    onChange(next === "base64" || next === "url" ? next : undefined);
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

export function renderImageGenHubView(controller: ImageGenHubController): HTMLElement {
  const snapshot = controller.getSnapshot();
  if (snapshot.status !== "ready") {
    const text = snapshot.status === "loading"
      ? "Loading encrypted image generation models…"
      : (snapshot.statusDetail ?? "Encrypted storage is unavailable.");
    return h("div", { class: "token-hub-body is-status" }, h("div", { class: "th-empty-row" }, text));
  }
  if (!snapshot.profiles.length) {
    return h("div", { class: "token-hub-body is-status" },
      h("div", { class: "th-empty-row" }, "No image generation models yet. Add one to send image providers to your devices."));
  }
  const selected = snapshot.profiles.find((profile) => profile.id === snapshot.selectedProfileId)
    ?? snapshot.profiles[0]
    ?? null;
  return h("div", { class: "token-hub-body" },
    h("aside", { class: "th-rail" }, profileList(snapshot, controller)),
    selected
      ? profileDetail(selected, controller)
      : h("div", { class: "th-detail th-empty-detail" },
          h("div", { class: "th-empty-row" }, "Select an image generation model.")));
}

export function repaintImageGenHubCard(
  container: HTMLElement,
  buildCard: () => HTMLElement,
): boolean {
  const card = container.querySelector<HTMLElement>(".imagegen-hub-card");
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

export function repaintDeviceImageGenCard(
  container: HTMLElement,
  buildCard: () => HTMLElement,
): boolean {
  const card = container.querySelector<HTMLElement>(".th-device-card.imagegen-device-card");
  if (!card) return false;
  const focused = document.activeElement as HTMLElement | null;
  const action = focused?.dataset.providerAction ?? null;
  const rowId = focused?.closest<HTMLElement>("[data-provider-id]")?.dataset.providerId ?? null;
  const fresh = buildCard();
  card.replaceWith(fresh);
  if (!action) return true;
  const scope = rowId ? fresh.querySelector<HTMLElement>(`[data-provider-id="${CSS.escape(rowId)}"]`) ?? fresh : fresh;
  const next = scope.querySelector<HTMLButtonElement>(`[data-provider-action="${action}"]:not(:disabled)`);
  next?.focus({ preventScroll: true });
  return true;
}

function profileList(snapshot: ImageGenHubSnapshot, controller: ImageGenHubController): HTMLElement {
  const list = h("ul", { class: "th-provider-list", role: "listbox", "aria-label": "Image generation models" });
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
      statusChip(protocolBadge(profile.config), "muted"));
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

function profileDetail(profile: ImageGenHubProfile, controller: ImageGenHubController): HTMLElement {
  const detail = h("div", { class: "th-detail" });
  let draft: (ImageGenProfileDraft & { name: string }) | null = null;
  let lastCurrent: ImageGenHubProfile = profile;
  let selectedDeviceId = controller.getSendDevice();
  let setActiveOnSend = false;
  let revealed = false;

  const paint = () => {
    const snapshot = controller.getSnapshot();
    const current = snapshot.profiles.find((item) => item.id === profile.id) ?? profile;
    const active = document.activeElement as HTMLElement | null;
    const focusKey = active && detail.contains(active) ? (active.dataset.imagegenFocus ?? null) : null;
    if (!draft || !draftChanged(draft, lastCurrent)) draft = { name: current.name, ...fromProfile(current) };
    lastCurrent = current;
    const working = draft;

    const state = h("span", { class: "th-detail-save-state", role: "status", "aria-live": "polite" });
    const protocolHint = h("span", { class: "th-field-hint ig-endpoint-hint" });
    const openAiOptions = h("div", { class: "th-detail-fields ig-openai-options" },
      h("label", { class: "th-detail-field" },
        h("span", { class: "th-detail-label" }, "Watermark"),
        watermarkSelect(working.watermark, (value) => { working.watermark = value; sync(); })),
      h("label", { class: "th-detail-field" },
        h("span", { class: "th-detail-label" }, "Image input"),
        imageInputSelect(working.imageInput, (value) => { working.imageInput = value; sync(); })));

    const syncProtocol = () => {
      const info = protocolHintText(working);
      protocolHint.textContent = info.text;
      openAiOptions.hidden = info.resolved === "gemini";
    };

    const nameInput = textInput(working.name, "Name", "ImageGen", (value) => {
      working.name = value;
      sync();
    });
    const modelInput = textInput(working.modelId, "Model ID", "cogview-4-250304", (value) => {
      working.modelId = value;
      sync();
    });
    const baseUrlInput = textInput(working.baseUrl, "Base URL", "https://open.bigmodel.cn/api/paas/v4", (value) => {
      working.baseUrl = value;
      sync();
    });
    const rawEndpointSwitch = switchControl(working.rawEndpoint, "Full endpoint URL", (checked) => {
      working.rawEndpoint = checked;
      sync();
    });

    const save = h("button", { class: "ghost-btn th-detail-save action-primary", type: "button", disabled: true }, "Save changes");
    const cancel = h("button", { class: "ghost-btn th-detail-cancel", type: "button", hidden: true }, "Cancel");
    const removeBtn = h("button", { class: "ghost-btn th-detail-delete action-danger", type: "button" }, icon("trash2", 13), "Delete");

    const dirty = (): boolean => draftChanged(working, current);
    const sync = () => {
      const isDirty = dirty();
      save.disabled = !isDirty;
      cancel.hidden = !isDirty;
      state.textContent = isDirty ? "Unsaved changes" : "";
      syncProtocol();
      paintSend();
    };

    const sendStatus = h("span", { class: "th-field-hint s3-send-status", role: "status", "aria-live": "polite" });
    const devices = controller.getDevices();
    const deviceSelect = h("select", {
      class: "th-input th-mode-select", "aria-label": "Device", "data-imagegen-focus": "device",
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
    const activeCheckbox = h("input", { type: "checkbox" }) as HTMLInputElement;
    activeCheckbox.checked = setActiveOnSend;
    activeCheckbox.addEventListener("change", () => { setActiveOnSend = activeCheckbox.checked; });
    const sendButton = h("button", {
      class: "ghost-btn action-primary", type: "button", "data-imagegen-focus": "send",
    }) as HTMLButtonElement;
    sendButton.addEventListener("click", () => {
      if (!selectedDeviceId) return;
      void controller.pushProfileToDevice(selectedDeviceId, profile.id, { setActive: setActiveOnSend }).catch(() => {});
    });

    function paintSend(): void {
      const device = devices.find((item) => item.deviceId === selectedDeviceId);
      const pending = selectedDeviceId ? controller.getSyncPending(selectedDeviceId) : null;
      const preview = selectedDeviceId ? controller.getDeviceSyncPreview(selectedDeviceId) : null;
      const operation = selectedDeviceId ? controller.getDeviceOperation(selectedDeviceId, "push", profile.id) : null;
      const error = selectedDeviceId ? controller.getSyncError(selectedDeviceId) : null;
      const targetKey = imageGenTargetKey(current.config);
      const matched = preview?.deviceProviders.find((item) => imageGenTargetKey(item) === targetKey) ?? null;
      const isDirty = dirty();
      let label = "Send";
      let hint = "Pick an online device to receive this image generation model.";
      let enabled = false;
      if (selectedDeviceId) {
        if (!device?.online) hint = "Device offline.";
        else if (pending === "preview") hint = "Checking device…";
        else if (!preview) hint = error ?? "Checking device…";
        else if (!preview.supportsSync) hint = "Update this device to sync image generation models remotely.";
        else {
          enabled = pending === null && !isDirty && operation?.status !== "done";
          if (operation?.status === "pending") { label = "Sending…"; hint = "Sending…"; }
          else if (operation?.status === "failed") { label = "Retry"; hint = operation.error ?? error ?? "Send failed."; }
          else if (operation?.status === "done") { label = "Sent"; hint = controller.getSyncAnnouncement(selectedDeviceId); }
          else if (matched) {
            label = "Update";
            hint = `This device already has ${matched.modelId}. Sending updates it in place.`;
          } else if (preview.deviceProviders.length === 0) {
            label = "Add";
            hint = "This device has no image generation models yet — it will become active automatically.";
          } else {
            label = "Add";
            hint = "Adds this model alongside existing image generation models on the device.";
          }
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
        config: toPayloadConfig(working),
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
            h("div", { class: "th-detail-field th-detail-field-full" },
              h("span", { class: "th-detail-label" }, "API key"),
              apiKeyField(working.apiKey ?? "", current.apiKeyConfigured, revealed,
                (value) => { working.apiKey = value; sync(); },
                (value) => { revealed = value; }),
              h("span", { class: "th-field-hint" }, "Stored encrypted — it never echoes back. Leave blank to keep it.")))),
        h("section", { class: "th-detail-section", "aria-label": "API settings" },
          h("h3", { class: "th-detail-section-title" }, "API settings"),
          h("div", { class: "th-detail-fields" },
            h("label", { class: "th-detail-field th-detail-field-full" },
              h("span", { class: "th-detail-label" }, "API protocol"),
              protocolSelect(working.apiProtocol ?? "auto", (value) => { working.apiProtocol = value; sync(); }),
              protocolHint)),
          h("div", { class: "th-detail-capability-row" },
            h("div", {},
              h("div", { class: "th-field-label" }, "Full endpoint URL"),
              h("div", { class: "th-field-hint" }, "Use the Base URL exactly as-is without appending the endpoint path.")),
            rawEndpointSwitch),
          openAiOptions),
        h("section", { class: "th-detail-section", "aria-label": "Send to device" },
          h("h3", { class: "th-detail-section-title" }, "Send to device"),
          h("div", { class: "s3-send-row" }, deviceSelect, sendButton),
          h("label", { class: "ig-active-toggle" }, activeCheckbox, h("span", {}, "Set as active image model on device")),
          sendStatus)),
      h("div", { class: "th-detail-actions" }, removeBtn, state, cancel, save),
    );
    sync();
    if (focusKey) detail.querySelector<HTMLElement>(`[data-imagegen-focus="${focusKey}"]`)?.focus({ preventScroll: true });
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

function confirmDeleteProfile(profile: ImageGenHubProfile, controller: ImageGenHubController): void {
  const overlay = h("div", { class: "th-overlay" });
  const dialog = h("div", { class: "th-dialog", role: "dialog", "aria-modal": "true", "aria-label": "Delete image model" });
  const close = () => { overlay.remove(); window.removeEventListener("keydown", onKey, true); };
  const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
  const cancel = h("button", { class: "ghost-btn", type: "button", onclick: close }, "Cancel");
  const submit = h("button", {
    class: "ghost-btn action-danger", type: "button",
    onclick: () => { close(); void controller.removeProfile(profile.id).catch(reportFailure); },
  }, "Delete");
  dialog.append(
    h("h2", { class: "th-dialog-title" }, "Delete image model?"),
    h("p", { class: "th-confirm-copy" },
      `Remove “${profile.name}” from the Relay? Devices that already received it keep their local settings and will not be changed.`),
    h("div", { class: "th-dialog-actions" }, cancel, submit));
  overlay.append(dialog);
  overlay.addEventListener("mousedown", (event) => { if (event.target === overlay) close(); });
  window.addEventListener("keydown", onKey, true);
  document.body.append(overlay);
  submit.focus();
}

export function openAddImageGenDialog(controller: ImageGenHubController): void {
  const overlay = h("div", { class: "th-overlay" });
  const dialog = h("div", { class: "th-dialog", role: "dialog", "aria-modal": "true", "aria-label": "Add image model" });
  const finish = () => { overlay.remove(); window.removeEventListener("keydown", onKey, true); };
  const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") finish(); };
  overlay.addEventListener("mousedown", (event) => { if (event.target === overlay) finish(); });
  window.addEventListener("keydown", onKey, true);

  const draft: ImageGenProfileDraft & { name: string } = {
    name: "", baseUrl: "", modelId: "", apiProtocol: "auto", rawEndpoint: false, apiKey: "",
  };
  let revealed = false;
  const protocolHint = h("span", { class: "th-field-hint ig-endpoint-hint" });
  const openAiOptions = h("div", { class: "ig-dialog-openai" },
    h("div", { class: "th-field" }, h("span", { class: "th-field-label" }, "Watermark"),
      watermarkSelect(undefined, (value) => { draft.watermark = value; })),
    h("div", { class: "th-field" }, h("span", { class: "th-field-label" }, "Image input"),
      imageInputSelect(undefined, (value) => { draft.imageInput = value; })));
  const syncProtocol = () => {
    const info = protocolHintText(draft);
    protocolHint.textContent = info.text;
    openAiOptions.hidden = info.resolved === "gemini";
  };

  const nameInput = textInput("", "Name", "ImageGen", (value) => { draft.name = value; });
  const modelInput = textInput("", "Model ID", "cogview-4-250304", (value) => { draft.modelId = value; syncProtocol(); });
  const baseUrlInput = textInput("", "Base URL", "https://open.bigmodel.cn/api/paas/v4", (value) => { draft.baseUrl = value; syncProtocol(); });
  const rawEndpointSwitch = switchControl(false, "Full endpoint URL", (checked) => { draft.rawEndpoint = checked; syncProtocol(); });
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
      show("An image model with this name already exists.");
      nameInput.focus();
      return;
    }
    if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) { show("Enter a valid http(s) base URL."); baseUrlInput.focus(); return; }
    if (!modelId) { show("Model ID is required."); modelInput.focus(); return; }
    if (!apiKey && !LOCAL_HTTP_RE.test(baseUrl)) { show("API key required — local servers can leave it empty."); return; }
    submit.disabled = true;
    void controller.addProfile({ name, config: toPayloadConfig(draft) })
      .then(finish)
      .catch((err: unknown) => {
        submit.disabled = false;
        show(err instanceof Error ? err.message : String(err));
      });
  });

  syncProtocol();
  dialog.append(
    h("div", { class: "th-dialog-head" },
      h("h2", { class: "th-dialog-title" }, "Add Image Model"),
      h("button", { class: "th-icon-btn", type: "button", "aria-label": "Close", onclick: finish }, icon("x", 14))),
    h("div", { class: "th-dialog-page" },
      h("div", { class: "th-field" }, h("span", { class: "th-field-label" }, "Name"), nameInput,
        h("span", { class: "th-field-hint" }, "Shown in the Hub list and when sending to a device.")),
      h("div", { class: "th-field" }, h("span", { class: "th-field-label" }, "Model ID"), modelInput),
      h("div", { class: "th-field" }, h("span", { class: "th-field-label" }, "Base URL"), baseUrlInput),
      h("div", { class: "th-field" }, h("span", { class: "th-field-label" }, "API key"),
        apiKeyField("", false, revealed,
          (value) => { draft.apiKey = value; },
          (value) => { revealed = value; }),
        h("span", { class: "th-field-hint" }, "Stored with AES-256-GCM in the relay database. The key is not shown again.")),
      h("div", { class: "th-field" }, h("span", { class: "th-field-label" }, "API protocol"),
        protocolSelect("auto", (value) => { draft.apiProtocol = value; syncProtocol(); }),
        protocolHint),
      h("div", { class: "th-detail-capability-row" },
        h("div", {},
          h("div", { class: "th-field-label" }, "Full endpoint URL"),
          h("div", { class: "th-field-hint" }, "Use the Base URL exactly as-is.")),
        rawEndpointSwitch),
      openAiOptions,
      errorRow),
    h("div", { class: "th-dialog-actions" }, cancel, submit));
  overlay.append(dialog);
  document.body.append(overlay);
  nameInput.focus();
}

function imageGenDeviceDialog(title: string, subtitle: string): {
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
    else document.querySelector<HTMLButtonElement>(".imagegen-device-card .th-device-add")?.focus();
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

function confirmDeviceImageGen(opts: {
  title: string; subtitle: string; message: string; action: string; danger?: boolean; onConfirm: () => Promise<unknown>;
}): void {
  const modal = imageGenDeviceDialog(opts.title, opts.subtitle);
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

function openImageGenDeviceHubDialog(deviceId: string, deviceName: string, controller: ImageGenHubController): void {
  const modal = imageGenDeviceDialog("Add from Hub", `To ${deviceName}`);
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
        ? "Update this device to sync image generation models remotely."
        : "Device offline — adding models is unavailable."));
      return;
    }
    const rows = h("ul", { class: "th-device-hub-list", "aria-label": "Hub image generation models" });
    for (const profile of preview.hubProfiles) {
      const operation = controller.getDeviceOperation(deviceId, "push", profile.id);
      const replacing = profile.match === "overwrite";
      const label = operation?.status === "pending" ? (replacing ? "Replacing…" : "Adding…")
        : operation?.status === "done" ? (operation.action === "overwrite" ? "Replaced" : "Added")
        : operation?.status === "failed" ? "Failed · Retry" : replacing ? "Replace" : "Add";
      const action = h("button", {
        class: `th-device-hub-action action-primary${operation?.status === "done" ? " is-done" : operation?.status === "failed" ? " is-error" : ""}`,
        type: "button", "data-hub-provider-id": profile.id, "aria-label": `${label}: ${profile.name}`,
        disabled: busy || operation?.status === "done",
        "aria-busy": String(operation?.status === "pending"),
        onclick: () => { void controller.pushProfileToDevice(deviceId, profile.id).catch(() => {}); },
      }, operation?.status === "pending" ? h("span", { class: "spinner th-button-spinner", "aria-hidden": "true" })
        : operation?.status === "done" ? icon("check", 13) : operation?.status === "failed" ? icon("refresh", 13) : null,
      label);
      rows.append(h("li", { class: "th-device-hub-row" }, modelMark({ name: profile.name, ...profile.config }), modelCopy(profile), action));
    }
    if (!preview.hubProfiles.length) rows.append(h("li", { class: "th-empty-row" }, "No image generation models in the Hub yet."));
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

function deviceProviderChips(provider: DeviceSyncImageGenProvider): HTMLElement[] {
  const chips: HTMLElement[] = [];
  if (provider.active) chips.push(statusChip("Active", "ok"));
  chips.push(statusChip(protocolBadge(provider), "muted"));
  if (!provider.apiKeyConfigured) chips.push(statusChip("No API key", "warn"));
  return chips;
}

export function buildDeviceImageGenCard(
  deviceId: string, deviceName: string, online: boolean, controller: ImageGenHubController,
): HTMLElement {
  const snapshot = controller.getSnapshot();
  const preview = controller.getDeviceSyncPreview(deviceId);
  const pending = controller.getSyncPending(deviceId);
  const error = controller.getSyncError(deviceId);
  const providers = preview?.deviceProviders ?? [];
  const busy = pending !== null;
  const available = online && preview?.deviceOnline && preview.supportsSync && snapshot.status === "ready";
  const status = !online ? (providers.length ? "Offline · showing last loaded models" : "Device offline")
    : pending === "preview" ? "Loading device image models…"
    : !preview ? (error ? "Could not load device image models" : "Loading device image models…")
    : !preview.supportsSync ? "Update this device to manage image generation models remotely."
    : providers.length ? `${providers.length} model${providers.length === 1 ? "" : "s"} on this device`
    : "No image gen models on this device";
  const rows = h("ul", { class: "th-device-profiles", "aria-label": `Image generation models on ${deviceName}` });
  for (const provider of providers) {
    const activating = controller.getDeviceOperation(deviceId, "activate", provider.id);
    const copying = controller.getDeviceOperation(deviceId, "pull", provider.id);
    const removing = controller.getDeviceOperation(deviceId, "remove", provider.id);
    const activeButton = provider.active ? null : h("button", {
      class: "ghost-btn th-device-active-btn",
      type: "button", "data-provider-action": "activate", "aria-label": `Set active: ${provider.name}`,
      disabled: !available || busy,
      "aria-busy": String(activating?.status === "pending"),
      onclick: () => { void controller.setActiveProviderOnDevice(deviceId, provider.id).catch(() => {}); },
    }, activating?.status === "pending" ? h("span", { class: "spinner th-button-spinner", "aria-hidden": "true" }) : null,
    activating?.status === "pending" ? "Setting…" : "Set active");
    const copyLabel = copying?.status === "pending" ? "Copying…" : copying?.status === "done" ? "Copied"
      : copying?.status === "failed" ? "Failed · Retry" : "Copy to Relay";
    const copyButton = h("button", {
      class: `ghost-btn th-device-copy${copying?.status === "done" ? " is-done" : copying?.status === "failed" ? " is-error" : ""}`,
      type: "button", "data-provider-action": "copy", "aria-label": `${copyLabel}: ${provider.name}`,
      disabled: !available || busy || copying?.status === "done",
      "aria-busy": String(copying?.status === "pending"),
      onclick: () => {
        if (provider.match === "overwrite") confirmDeviceImageGen({
          title: "Replace model in Relay?", subtitle: provider.name, action: "Replace",
          message: `An image generation model with this endpoint and model ID already exists in the Hub. Replace it with the copy from ${deviceName}?`,
          onConfirm: () => controller.pullProviderFromDevice(deviceId, provider.id),
        });
        else void controller.pullProviderFromDevice(deviceId, provider.id).catch(() => {});
      },
    }, copying?.status === "pending" ? h("span", { class: "spinner th-button-spinner", "aria-hidden": "true" })
      : icon(copying?.status === "done" ? "check" : copying?.status === "failed" ? "refresh" : "copy", 13), copyLabel);
    const removeButton = h("button", {
      class: "th-icon-btn th-device-delete action-danger action-danger-list", type: "button", "data-provider-action": "delete",
      "aria-busy": String(removing?.status === "pending"),
      "aria-label": `Delete ${provider.name} from ${deviceName}`,
      title: removing?.error ?? "Delete from this device",
      disabled: !available || busy,
      onclick: () => confirmDeviceImageGen({
        title: "Delete image model?", subtitle: deviceName, action: "Delete", danger: true,
        message: `Remove ${provider.name} (${provider.modelId}) from ${deviceName}?`,
        onConfirm: () => controller.removeProviderFromDevice(deviceId, provider.id),
      }),
    }, removing?.status === "pending" ? h("span", { class: "spinner th-button-spinner", "aria-hidden": "true" })
      : icon(removing?.status === "failed" ? "refresh" : "trash2", 13));
    rows.append(h("li", { class: "th-device-profile-row", "data-provider-id": provider.id },
      modelMark(provider),
      h("span", { class: "th-profile-copy" },
        h("span", { class: "th-profile-name", title: provider.name }, provider.name),
        h("span", { class: "th-profile-meta", title: `${provider.modelId} · ${provider.baseUrl}` }, modelMetaText(provider)),
        h("span", { class: "s3-chip-row" }, ...deviceProviderChips(provider))),
      h("div", { class: "th-device-row-actions" }, activeButton, copyButton, removeButton)));
  }
  if (!providers.length) rows.append(h("li", { class: "th-empty-row" },
    !online ? "Connect this device to load its image generation models."
      : preview?.supportsSync ? "This device has no image generation models." : status));
  const body = h("div", { class: "card-body flush" }, rows,
    h("span", { class: "th-device-live", role: "status", "aria-live": "polite", "aria-atomic": "true" }, controller.getSyncAnnouncement(deviceId)));
  if (error || snapshot.status === "unavailable") {
    body.append(h("div", { class: "th-inline-error th-device-sync-error", role: "alert" }, icon("warn", 13),
      h("span", {}, error ?? snapshot.statusDetail ?? "Encrypted storage is unavailable."),
      ...(online && !busy ? [h("button", { class: "th-link-btn", type: "button", onclick: () => {
        void controller.loadDeviceSyncPreview(deviceId).catch(() => {});
      } }, "Retry")] : [])));
  }
  return h("div", { class: "card th-device-card imagegen-device-card", "data-device-id": deviceId },
    h("div", { class: "card-head" },
      h("span", { class: "ic card-header-symbol" }, cardHeaderIcon("imagegen")),
      h("div", { class: "th-device-heading" }, h("div", { class: "t" }, "Image Gen Models"), h("div", { class: "d", role: "status" }, status)),
      h("div", { class: "card-actions" }, h("button", {
        class: "ghost-btn th-device-add action-primary", type: "button", disabled: !available || busy,
        onclick: () => openImageGenDeviceHubDialog(deviceId, deviceName, controller),
      }, icon("plus", 13), "Add from Hub"))), body);
}
