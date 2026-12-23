import { icon } from "./icons.js";
import { cardHeaderIcon } from "./cardHeaderIcons.js";
import {
  DEVICE_TARGET,
  s3TargetKey,
  type DeviceSyncS3Storage,
  type S3HubController,
  type S3HubProfile,
  type S3HubSnapshot,
  type S3ProfileDraft,
  type S3ProviderKind,
  type S3StorageConfig,
  type S3UrlMode,
} from "./S3HubController.js";

type AttrValue = string | boolean | undefined | ((event: Event) => void);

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

function providerLabel(kind: S3ProviderKind): string {
  if (kind === "tencent") return "Tencent COS";
  if (kind === "volcengine") return "Volcengine TOS";
  if (kind === "azure") return "Azure Blob Storage";
  if (kind === "gcs") return "Google Cloud Storage";
  if (kind === "firebase") return "Firebase Storage";
  return "Amazon S3";
}

function storageMark(): HTMLElement {
  return h("span", { class: "th-provider-mark" }, icon("database", 14));
}

function storageMeta(config: S3StorageConfig): string {
  const parts = [providerLabel(config.provider)];
  if (config.provider === "azure") {
    if (config.accessKeyId) parts.push(config.accessKeyId);
  } else if (config.provider === "gcs" || config.provider === "firebase") {
    if (config.bucket) parts.push(config.bucket);
  } else if (config.region) {
    parts.push(config.region);
  }
  if (config.endpoint) parts.push(config.endpoint);
  return parts.join(" · ");
}

function storageCopy(source: { name: string; config: S3StorageConfig }): HTMLElement {
  const text = storageMeta(source.config);
  return h("span", { class: "th-profile-copy" },
    h("span", { class: "th-profile-name", title: source.name }, source.name),
    h("span", { class: "th-profile-meta", title: text }, text));
}

function sameTarget(a: S3StorageConfig, b: S3StorageConfig): boolean {
  return s3TargetKey(a) === s3TargetKey(b);
}

function fromProfile(profile: S3HubProfile): S3ProfileDraft {
  return {
    provider: profile.config.provider,
    region: profile.config.region,
    bucket: profile.config.bucket,
    accessKeyId: profile.config.accessKeyId,
    endpoint: profile.config.endpoint ?? "",
    keyPrefix: profile.config.keyPrefix ?? "",
    urlMode: profile.config.urlMode,
    enabled: profile.config.enabled,
    secretAccessKey: "",
  };
}

function draftChanged(draft: S3ProfileDraft & { name: string }, profile: S3HubProfile): boolean {
  const config = profile.config;
  return draft.name.trim() !== profile.name
    || draft.provider !== config.provider
    || draft.region.trim() !== config.region
    || draft.bucket.trim() !== config.bucket
    || draft.accessKeyId.trim() !== config.accessKeyId
    || (draft.endpoint ?? "").trim() !== (config.endpoint ?? "")
    || (draft.keyPrefix ?? "").trim() !== (config.keyPrefix ?? "")
    || draft.urlMode !== config.urlMode
    || draft.enabled !== config.enabled
    || (draft.secretAccessKey ?? "") !== "";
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
  // Attribute-only writes: a fresh select has no dirty options, and this keeps the
  // selection stable in DOM shims that reset the whole select on `selected = false`.
  for (const option of selectOptions(select)) {
    if (option.value === value) option.setAttribute("selected", "");
    else option.removeAttribute("selected");
  }
}

function getSelectValue(select: HTMLSelectElement): string {
  const options = selectOptions(select);
  return (options.find((option) => option.selected) ?? options[0])?.value ?? "";
}

function providerSelect(value: S3ProviderKind, onChange: (value: S3ProviderKind) => void): HTMLSelectElement {
  const select = h("select", { class: "th-input th-mode-select", "aria-label": "Provider" },
    h("option", { value: "amazon" }, "Amazon S3"),
    h("option", { value: "tencent" }, "Tencent COS"),
    h("option", { value: "volcengine" }, "Volcengine TOS"),
    h("option", { value: "azure" }, "Azure Blob Storage"),
    h("option", { value: "gcs" }, "Google Cloud Storage"),
    h("option", { value: "firebase" }, "Firebase Storage")) as HTMLSelectElement;
  setSelectValue(select, value);
  select.addEventListener("change", () => {
    const selected = getSelectValue(select);
    onChange(
      selected === "tencent" ||
      selected === "volcengine" ||
      selected === "azure" ||
      selected === "gcs" ||
      selected === "firebase"
        ? selected
        : "amazon",
    );
  });
  return select;
}

function urlModeSelect(value: S3UrlMode, onChange: (value: S3UrlMode) => void): HTMLSelectElement {
  const select = h("select", { class: "th-input th-mode-select", "aria-label": "Link mode" },
    h("option", { value: "presigned" }, "Presigned link (expires)"),
    h("option", { value: "public" }, "Public link")) as HTMLSelectElement;
  setSelectValue(select, value);
  select.addEventListener("change", () => onChange(getSelectValue(select) === "public" ? "public" : "presigned"));
  return select;
}

function secretField(
  value: string, configured: boolean, revealed: boolean, onInput: (value: string) => void,
  onToggle: (revealed: boolean) => void,
): HTMLElement {
  const input = h("input", {
    class: "th-input", type: revealed ? "text" : "password", value, "aria-label": "Secret access key",
    placeholder: configured ? "•••••• (leave blank to keep)" : "Secret access key",
    autocomplete: "off", spellcheck: "false",
  }) as HTMLInputElement;
  input.addEventListener("input", () => onInput(input.value));
  const eye = h("span", { class: "s3-eye", ...(revealed ? { hidden: true } : {}) }, icon("eye", 13));
  const eyeOff = h("span", { class: "s3-eye", ...(revealed ? {} : { hidden: true }) }, icon("eyeOff", 13));
  const toggle = h("button", {
    class: "th-icon-btn", type: "button",
    "aria-label": revealed ? "Hide secret access key" : "Show secret access key",
    onclick: () => {
      const next = input.type === "password";
      input.type = next ? "text" : "password";
      eye.hidden = next;
      eyeOff.hidden = !next;
      onToggle(next);
    },
  }, eye, eyeOff);
  return h("div", { class: "s3-secret-row" }, input, toggle);
}

export function renderS3HubView(controller: S3HubController): HTMLElement {
  const snapshot = controller.getSnapshot();
  if (snapshot.status !== "ready") {
    const text = snapshot.status === "loading"
      ? "Loading encrypted storage profiles…"
      : (snapshot.statusDetail ?? "Encrypted storage is unavailable.");
    return h("div", { class: "token-hub-body is-status" }, h("div", { class: "th-empty-row" }, text));
  }
  if (!snapshot.profiles.length) {
    return h("div", { class: "token-hub-body is-status" },
      h("div", { class: "th-empty-row" }, "No storage profiles yet. Add one to send S3 settings to your devices."));
  }
  const selected = snapshot.profiles.find((profile) => profile.id === snapshot.selectedProfileId)
    ?? snapshot.profiles[0]
    ?? null;
  return h("div", { class: "token-hub-body" },
    h("aside", { class: "th-rail" }, profileList(snapshot, controller)),
    selected
      ? profileDetail(selected, controller)
      : h("div", { class: "th-detail th-empty-detail" },
          h("div", { class: "th-empty-row" }, "Select a storage profile.")));
}

export function repaintS3HubCard(
  container: HTMLElement,
  buildCard: () => HTMLElement,
): boolean {
  const card = container.querySelector<HTMLElement>(".s3-hub-card");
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

export function repaintDeviceS3Card(
  container: HTMLElement,
  buildCard: () => HTMLElement,
): boolean {
  const card = container.querySelector<HTMLElement>(".th-device-card.s3-device-card");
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

function profileList(snapshot: S3HubSnapshot, controller: S3HubController): HTMLElement {
  const list = h("ul", { class: "th-provider-list", role: "listbox", "aria-label": "Storage profiles" });
  for (const profile of snapshot.profiles) {
    const selected = profile.id === snapshot.selectedProfileId;
    const meta = `${providerLabel(profile.config.provider)} · ${profile.config.bucket}`;
    const row = h("li", {
      class: "th-provider-row",
      role: "option",
      "aria-selected": String(selected),
      "data-provider-id": profile.id,
      tabindex: "0",
    },
      storageMark(),
      h("span", { class: "th-provider-copy" },
        h("span", { class: `th-provider-name${profile.config.enabled ? "" : " mcp-off-row"}`, title: profile.name }, profile.name),
        h("span", { class: "th-provider-meta", title: meta }, meta)),
      profile.config.enabled ? statusChip("On", "ok") : statusChip("Off", "muted"));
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

function profileDetail(profile: S3HubProfile, controller: S3HubController): HTMLElement {
  const detail = h("div", { class: "th-detail" });
  let draft: S3ProfileDraft & { name: string } | null = null;
  let lastCurrent: S3HubProfile = profile;
  let selectedDeviceId = controller.getSendDevice();
  let revealed = false;

  const paint = () => {
    const snapshot = controller.getSnapshot();
    const current = snapshot.profiles.find((item) => item.id === profile.id) ?? profile;
    const active = document.activeElement as HTMLElement | null;
    const focusKey = active && detail.contains(active) ? (active.dataset.s3Focus ?? null) : null;
    if (!draft || !draftChanged(draft, lastCurrent)) draft = { name: current.name, ...fromProfile(current) };
    lastCurrent = current;
    const working = draft;

    const isAzure = working.provider === "azure";
    const isGoogle = working.provider === "gcs" || working.provider === "firebase";
    const needsRegion = !isAzure && !isGoogle;
    const state = h("span", { class: "th-detail-save-state", role: "status", "aria-live": "polite" });
    const nameInput = textInput(working.name, "Profile name", "attachments", (value) => {
      working.name = value;
      sync();
    });
    const regionInput = textInput(
      working.region,
      "Region",
      working.provider === "volcengine" ? "cn-beijing" : "us-east-1",
      (value) => {
        working.region = value;
        sync();
      },
    );
    const bucketInput = textInput(
      working.bucket,
      isAzure ? "Container" : "Bucket",
      isAzure
        ? "my-container"
        : working.provider === "firebase"
          ? "my-app.firebasestorage.app"
          : working.provider === "gcs"
            ? "my-gcs-bucket"
            : "jellybot-attachments",
      (value) => {
        working.bucket = value;
        sync();
      },
    );
    const accessKeyInput = textInput(
      working.accessKeyId,
      isAzure ? "Storage account" : isGoogle ? "Access key / Service account" : "Access key ID",
      isAzure
        ? "mystorageaccount"
        : isGoogle
          ? "GOOG1E… or sa@project.iam.gserviceaccount.com"
          : "AKIA…",
      (value) => {
        working.accessKeyId = value;
        sync();
      },
    );
    const endpointInput = textInput(
      working.endpoint ?? "",
      "Endpoint",
      isAzure
        ? "account.blob.core.chinacloudapi.cn"
        : isGoogle
          ? "storage.googleapis.com"
          : "s3.amazonaws.com",
      (value) => {
        working.endpoint = value;
        sync();
      },
    );
    const keyPrefixInput = textInput(working.keyPrefix ?? "", "Key prefix", "attachments/", (value) => {
      working.keyPrefix = value;
      sync();
    });
    const enabledSwitch = switchControl(working.enabled, "Uploads enabled", (checked) => {
      working.enabled = checked;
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
      paintSend();
    };

    const sendStatus = h("span", { class: "th-field-hint s3-send-status", role: "status", "aria-live": "polite" });
    const devices = controller.getDevices();
    const deviceSelect = h("select", {
      class: "th-input th-mode-select", "aria-label": "Device", "data-s3-focus": "device",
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
      class: "ghost-btn action-primary", type: "button", "data-s3-focus": "send",
    }) as HTMLButtonElement;
    const send = () => {
      if (!selectedDeviceId) return;
      void controller.pushProfileToDevice(selectedDeviceId, profile.id).catch(() => {});
    };
    sendButton.addEventListener("click", () => {
      const preview = controller.getDeviceSyncPreview(selectedDeviceId);
      const device = devices.find((item) => item.deviceId === selectedDeviceId);
      const onDevice = preview?.deviceStorage ?? null;
      if (onDevice && !sameTarget(onDevice, current.config)) {
        confirmDeviceS3({
          title: "Replace storage settings?",
          subtitle: device?.name ?? "Device",
          message: `This device currently uses ${onDevice.bucket} (${providerLabel(onDevice.provider)}). Uploads will go to ${current.config.bucket} instead.`,
          action: "Replace",
          onConfirm: () => controller.pushProfileToDevice(selectedDeviceId, profile.id),
        });
        return;
      }
      send();
    });

    function paintSend(): void {
      const device = devices.find((item) => item.deviceId === selectedDeviceId);
      const pending = selectedDeviceId ? controller.getSyncPending(selectedDeviceId) : null;
      const preview = selectedDeviceId ? controller.getDeviceSyncPreview(selectedDeviceId) : null;
      const operation = selectedDeviceId ? controller.getDeviceOperation(selectedDeviceId, "push", profile.id) : null;
      const error = selectedDeviceId ? controller.getSyncError(selectedDeviceId) : null;
      const onDevice = preview?.deviceStorage ?? null;
      const isDirty = dirty();
      let label = "Send";
      let hint = "Pick an online device to receive these settings.";
      let enabled = false;
      if (selectedDeviceId) {
        if (!device?.online) hint = "Device offline.";
        else if (pending === "preview") hint = "Checking device…";
        else if (!preview) hint = error ?? "Checking device…";
        else if (!preview.supportsSync) hint = "Update this device to sync storage settings remotely.";
        else {
          enabled = pending === null && !isDirty && operation?.status !== "done";
          if (operation?.status === "pending") { label = "Sending…"; hint = "Sending…"; }
          else if (operation?.status === "failed") { label = "Retry"; hint = operation.error ?? error ?? "Send failed."; }
          else if (operation?.status === "done") { label = "Sent"; hint = controller.getSyncAnnouncement(selectedDeviceId); }
          else if (onDevice && sameTarget(onDevice, current.config)) {
            label = "Update";
            hint = `This device already uses ${onDevice.bucket}. Sending updates it in place.`;
          } else if (onDevice) {
            label = "Replace";
            hint = `This device currently uses ${onDevice.bucket} (${providerLabel(onDevice.provider)}). Sending replaces its settings.`;
          } else hint = "This device has no storage settings yet.";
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
        config: { ...working, secretAccessKey: working.secretAccessKey ?? "" },
      })
        .then(() => {})
        .catch((err: unknown) => {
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
        h("section", { class: "th-detail-section", "aria-label": "Profile" },
          h("h3", { class: "th-detail-section-title" }, "Profile"),
          h("div", { class: "th-detail-fields" },
            h("label", { class: "th-detail-field" }, h("span", { class: "th-detail-label" }, "Name"), nameInput),
            h("label", { class: "th-detail-field" }, h("span", { class: "th-detail-label" }, "Provider"),
              providerSelect(working.provider, (value) => {
                working.provider = value;
                if (value === "azure" || value === "gcs" || value === "firebase") working.region = "";
                paint();
              })),
            h("label", { class: "th-detail-field", ...(needsRegion ? {} : { hidden: true }) }, h("span", { class: "th-detail-label" }, "Region"), regionInput),
            h("label", { class: "th-detail-field" }, h("span", { class: "th-detail-label" }, isAzure ? "Container" : "Bucket"), bucketInput))),
        h("section", { class: "th-detail-section", "aria-label": "Credentials" },
          h("h3", { class: "th-detail-section-title" }, "Credentials"),
          h("div", { class: "th-detail-fields" },
            h("label", { class: "th-detail-field" }, h("span", { class: "th-detail-label" }, isAzure ? "Storage account" : isGoogle ? "Access key / Service account" : "Access key ID"), accessKeyInput),
            h("div", { class: "th-detail-field" },
              h("span", { class: "th-detail-label" }, isAzure ? "Account key / SAS" : isGoogle ? "Secret / Service account JSON" : "Secret access key"),
              secretField(working.secretAccessKey ?? "", current.secretConfigured, revealed,
                (value) => { working.secretAccessKey = value; sync(); },
                (value) => { revealed = value; }),
              h("span", { class: "th-field-hint" }, "Stored encrypted — it never echoes back. Leave blank to keep it.")))),
        h("section", { class: "th-detail-section", "aria-label": "Uploads" },
          h("h3", { class: "th-detail-section-title" }, "Uploads"),
          h("div", { class: "th-detail-fields" },
            h("label", { class: "th-detail-field" }, h("span", { class: "th-detail-label" }, "Endpoint (optional)"), endpointInput,
              h("span", { class: "th-field-hint" }, "Host only — https:// is added automatically.")),
            h("label", { class: "th-detail-field" }, h("span", { class: "th-detail-label" }, "Key prefix (optional)"), keyPrefixInput,
              h("span", { class: "th-field-hint" }, "Prepended to every object key.")),
            h("label", { class: "th-detail-field" }, h("span", { class: "th-detail-label" }, "Link mode"),
              urlModeSelect(working.urlMode, (value) => { working.urlMode = value; sync(); })),
            h("div", { class: "th-detail-capability-row" },
              h("div", {},
                h("div", { class: "th-field-label" }, "Uploads enabled"),
                h("div", { class: "th-field-hint" }, "Sending a profile carries this switch to the device.")),
              enabledSwitch))),
        h("section", { class: "th-detail-section", "aria-label": "Send to device" },
          h("h3", { class: "th-detail-section-title" }, "Send to device"),
          h("div", { class: "s3-send-row" }, deviceSelect, sendButton),
          sendStatus)),
      h("div", { class: "th-detail-actions" }, removeBtn, state, cancel, save),
    );
    sync();
    if (focusKey) detail.querySelector<HTMLElement>(`[data-s3-focus="${focusKey}"]`)?.focus({ preventScroll: true });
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

function confirmDeleteProfile(profile: S3HubProfile, controller: S3HubController): void {
  const overlay = h("div", { class: "th-overlay" });
  const dialog = h("div", { class: "th-dialog", role: "dialog", "aria-modal": "true", "aria-label": "Delete storage profile" });
  const close = () => { overlay.remove(); window.removeEventListener("keydown", onKey, true); };
  const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
  const cancel = h("button", { class: "ghost-btn", type: "button", onclick: close }, "Cancel");
  const submit = h("button", {
    class: "ghost-btn action-danger", type: "button",
    onclick: () => { close(); void controller.removeProfile(profile.id).catch(reportFailure); },
  }, "Delete");
  dialog.append(
    h("h2", { class: "th-dialog-title" }, "Delete storage profile?"),
    h("p", { class: "th-confirm-copy" },
      `Remove “${profile.name}” from the Relay? Devices that already received it keep their local settings and will not be changed.`),
    h("div", { class: "th-dialog-actions" }, cancel, submit));
  overlay.append(dialog);
  overlay.addEventListener("mousedown", (event) => { if (event.target === overlay) close(); });
  window.addEventListener("keydown", onKey, true);
  document.body.append(overlay);
  submit.focus();
}

export function openAddProfileDialog(controller: S3HubController): void {
  const overlay = h("div", { class: "th-overlay" });
  const dialog = h("div", { class: "th-dialog", role: "dialog", "aria-modal": "true", "aria-label": "Add storage profile" });
  const finish = () => { overlay.remove(); window.removeEventListener("keydown", onKey, true); };
  const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") finish(); };
  overlay.addEventListener("mousedown", (event) => { if (event.target === overlay) finish(); });
  window.addEventListener("keydown", onKey, true);

  const draft: S3ProfileDraft & { name: string } = {
    name: "", provider: "amazon", region: "", bucket: "", accessKeyId: "",
    endpoint: "", keyPrefix: "", urlMode: "presigned", enabled: true, secretAccessKey: "",
  };
  let revealed = false;
  const nameInput = textInput("", "Profile name", "attachments", (value) => { draft.name = value; });
  const regionInput = textInput("", "Region", "us-east-1", (value) => { draft.region = value; });
  const bucketInput = textInput("", "Bucket", "jellybot-attachments", (value) => { draft.bucket = value; });
  const accessKeyInput = textInput("", "Access key ID", "AKIA…", (value) => { draft.accessKeyId = value; });
  const endpointInput = textInput("", "Endpoint (optional)", "s3.amazonaws.com", (value) => { draft.endpoint = value; });
  const keyPrefixInput = textInput("", "Key prefix (optional)", "attachments/", (value) => { draft.keyPrefix = value; });
  const enabledSwitch = switchControl(true, "Uploads enabled", (checked) => { draft.enabled = checked; });
  const errorRow = h("div", { class: "th-inline-error", role: "alert", hidden: true }, icon("warn", 13), h("span", {}));
  const show = (message: string) => {
    errorRow.hidden = false;
    (errorRow.lastChild as HTMLElement).textContent = message;
  };

  const regionField = h("div", { class: "th-field" }, h("span", { class: "th-field-label" }, "Region"), regionInput);
  const bucketLabel = h("span", { class: "th-field-label" }, "Bucket");
  const accessKeyLabel = h("span", { class: "th-field-label" }, "Access key ID");
  const secretLabel = h("span", { class: "th-field-label" }, "Secret access key");
  const secretControl = secretField("", false, revealed,
    (value) => { draft.secretAccessKey = value; },
    (value) => { revealed = value; });
  const secretInputEl = secretControl.querySelector("input") as HTMLInputElement;
  const syncDialogProvider = () => {
    const isAzure = draft.provider === "azure";
    const isGoogle = draft.provider === "gcs" || draft.provider === "firebase";
    const needsRegion = !isAzure && !isGoogle;
    regionField.hidden = !needsRegion;
    regionInput.placeholder = draft.provider === "volcengine" ? "cn-beijing" : "us-east-1";
    bucketLabel.textContent = isAzure ? "Container" : "Bucket";
    bucketInput.setAttribute("aria-label", isAzure ? "Container" : "Bucket");
    bucketInput.placeholder = isAzure
      ? "my-container"
      : draft.provider === "firebase"
        ? "my-app.firebasestorage.app"
        : draft.provider === "gcs"
          ? "my-gcs-bucket"
          : "jellybot-attachments";
    accessKeyLabel.textContent = isAzure
      ? "Storage account"
      : isGoogle
        ? "Access key / Service account"
        : "Access key ID";
    accessKeyInput.setAttribute(
      "aria-label",
      isAzure ? "Storage account" : isGoogle ? "Access key / Service account" : "Access key ID",
    );
    accessKeyInput.placeholder = isAzure
      ? "mystorageaccount"
      : isGoogle
        ? "GOOG1E… or sa@project.iam.gserviceaccount.com"
        : "AKIA…";
    endpointInput.placeholder = isAzure
      ? "account.blob.core.chinacloudapi.cn"
      : isGoogle
        ? "storage.googleapis.com"
        : "s3.amazonaws.com";
    secretLabel.textContent = isAzure
      ? "Account key / SAS"
      : isGoogle
        ? "Secret / Service account JSON"
        : "Secret access key";
    secretInputEl.placeholder = isAzure
      ? "Account key or SAS token"
      : isGoogle
        ? "HMAC secret or Service account JSON"
        : "Secret access key";
  };

  const submit = h("button", { class: "ghost-btn action-primary", type: "button" }, "Add profile");
  const cancel = h("button", { class: "ghost-btn", type: "button", onclick: finish }, "Cancel");
  submit.addEventListener("click", () => {
    const isAzure = draft.provider === "azure";
    const isGoogle = draft.provider === "gcs" || draft.provider === "firebase";
    const needsRegion = !isAzure && !isGoogle;
    const name = draft.name.trim();
    if (!name) { show("Profile name is required."); nameInput.focus(); return; }
    if (controller.getSnapshot().profiles.some((profile) => profile.name.trim().toLowerCase() === name.toLowerCase())) {
      show("A profile with this name already exists.");
      nameInput.focus();
      return;
    }
    if (needsRegion && !draft.region.trim()) { show("Region is required."); regionInput.focus(); return; }
    if (!draft.bucket.trim()) { show(isAzure ? "Container is required." : "Bucket is required."); bucketInput.focus(); return; }
    if (!draft.accessKeyId.trim()) {
      show(isAzure ? "Storage account is required." : isGoogle ? "Access key or service account is required." : "Access key ID is required.");
      accessKeyInput.focus();
      return;
    }
    if (!(draft.secretAccessKey ?? "").trim()) {
      show(isAzure ? "Account key or SAS token is required." : isGoogle ? "HMAC secret or service account JSON is required." : "Secret access key is required.");
      return;
    }
    submit.disabled = true;
    void controller.addProfile({
      name,
      config: { ...draft, region: needsRegion ? draft.region : "", secretAccessKey: draft.secretAccessKey ?? "" },
    })
      .then(finish)
      .catch((err: unknown) => {
        submit.disabled = false;
        show(err instanceof Error ? err.message : String(err));
      });
  });

  dialog.append(
    h("div", { class: "th-dialog-head" },
      h("h2", { class: "th-dialog-title" }, "Add Storage Profile"),
      h("button", { class: "th-icon-btn", type: "button", "aria-label": "Close", onclick: finish }, icon("x", 14))),
    h("div", { class: "th-dialog-page" },
      h("div", { class: "th-field" }, h("span", { class: "th-field-label" }, "Name"), nameInput,
        h("span", { class: "th-field-hint" }, "Shown in the Hub list and when sending to a device.")),
      h("div", { class: "th-field" }, h("span", { class: "th-field-label" }, "Provider"),
        providerSelect(draft.provider, (value) => { draft.provider = value; syncDialogProvider(); })),
      regionField,
      h("div", { class: "th-field" }, bucketLabel, bucketInput),
      h("div", { class: "th-field" }, accessKeyLabel, accessKeyInput),
      h("div", { class: "th-field" }, secretLabel, secretControl),
      h("div", { class: "th-field" }, h("span", { class: "th-field-label" }, "Endpoint (optional)"), endpointInput,
        h("span", { class: "th-field-hint" }, "Host only — https:// is added automatically.")),
      h("div", { class: "th-field" }, h("span", { class: "th-field-label" }, "Key prefix (optional)"), keyPrefixInput),
      h("div", { class: "th-field" }, h("span", { class: "th-field-label" }, "Link mode"),
        urlModeSelect(draft.urlMode, (value) => { draft.urlMode = value; })),
      h("div", { class: "th-field" }, h("span", { class: "th-field-label" }, "Uploads enabled"), enabledSwitch),
      errorRow),
    h("div", { class: "th-dialog-actions" }, cancel, submit));
  overlay.append(dialog);
  document.body.append(overlay);
  nameInput.focus();
}

function s3DeviceDialog(title: string, subtitle: string): {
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
    else document.querySelector<HTMLButtonElement>(".th-device-add")?.focus();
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

function confirmDeviceS3(opts: {
  title: string; subtitle: string; message: string; action: string; danger?: boolean; onConfirm: () => Promise<unknown>;
}): void {
  const modal = s3DeviceDialog(opts.title, opts.subtitle);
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

function openS3DeviceHubDialog(deviceId: string, deviceName: string, controller: S3HubController): void {
  const modal = s3DeviceDialog("Send from Hub", `To ${deviceName}`);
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
      modal.body.append(h("div", { class: "th-empty-row", role: "status" }, pending === "preview" ? "Loading Hub profiles…" : error ?? "Loading profiles…"));
      if (error && !busy) modal.body.append(h("button", {
        class: "th-link-btn th-device-retry", type: "button",
        onclick: () => { void controller.loadDeviceSyncPreview(deviceId).catch(() => {}); },
      }, "Retry"));
      return;
    }
    if (error) modal.body.append(h("div", { class: "th-inline-error", role: "alert" }, icon("warn", 13), h("span", {}, error)));
    if (!preview.deviceOnline || !preview.supportsSync) {
      modal.body.append(h("div", { class: "th-empty-row" }, preview.deviceOnline
        ? "Update this device to sync storage settings remotely."
        : "Device offline — sending settings is unavailable."));
      return;
    }
    const onDevice = preview.deviceStorage;
    const rows = h("ul", { class: "th-device-hub-list", "aria-label": "Hub storage profiles" });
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
            confirmDeviceS3({
              title: "Replace storage settings?",
              subtitle: deviceName,
              message: `This device currently uses ${onDevice.bucket} (${providerLabel(onDevice.provider)}). Uploads will go to ${profile.config.bucket} instead.`,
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
      rows.append(h("li", { class: "th-device-hub-row" }, storageMark(), storageCopy(profile), action));
    }
    if (!preview.hubProfiles.length) rows.append(h("li", { class: "th-empty-row" }, "No storage profiles in the Hub yet."));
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

function deviceStorageChips(storage: DeviceSyncS3Storage): HTMLElement[] {
  const chips = [storage.enabled ? statusChip("On", "ok") : statusChip("Off", "muted")];
  if (!storage.secretConfigured) chips.push(statusChip("No secret key", "warn"));
  return chips;
}

export function buildDeviceS3Card(
  deviceId: string, deviceName: string, online: boolean, controller: S3HubController,
): HTMLElement {
  const snapshot = controller.getSnapshot();
  const preview = controller.getDeviceSyncPreview(deviceId);
  const pending = controller.getSyncPending(deviceId);
  const error = controller.getSyncError(deviceId);
  const storage = preview?.deviceStorage ?? null;
  const busy = pending !== null;
  const available = online && preview?.deviceOnline && preview.supportsSync && snapshot.status === "ready";
  const status = !online ? (storage ? "Offline · showing last loaded settings" : "Device offline")
    : pending === "preview" ? "Loading device storage settings…"
    : !preview ? (error ? "Could not load device storage settings" : "Loading device storage settings…")
    : !preview.supportsSync ? "Update this device to manage storage settings remotely."
    : storage ? `${providerLabel(storage.provider)} · ${storage.bucket}` : "No S3 storage on this device";
  const rows = h("ul", { class: "th-device-profiles", "aria-label": `S3 storage on ${deviceName}` });
  if (storage) {
    const copying = controller.getDeviceOperation(deviceId, "pull", DEVICE_TARGET);
    const removing = controller.getDeviceOperation(deviceId, "remove", DEVICE_TARGET);
    const label = copying?.status === "pending" ? "Copying…" : copying?.status === "done" ? "Copied"
      : copying?.status === "failed" ? "Failed · Retry" : "Copy to Relay";
    const copyButton = h("button", {
      class: `ghost-btn th-device-copy${copying?.status === "done" ? " is-done" : copying?.status === "failed" ? " is-error" : ""}`,
      type: "button", "data-provider-action": "copy", "aria-label": `${label}: ${storage.bucket}`,
      disabled: !available || busy || copying?.status === "done",
      "aria-busy": String(copying?.status === "pending"),
      onclick: () => {
        if (storage.match === "overwrite") confirmDeviceS3({
          title: "Replace profile in Relay?", subtitle: storage.bucket, action: "Replace",
          message: `A profile for this bucket already exists in the Hub. Replace it with the settings from ${deviceName}?`,
          onConfirm: () => controller.pullStorageFromDevice(deviceId, storage.bucket),
        });
        else void controller.pullStorageFromDevice(deviceId, storage.bucket).catch(() => {});
      },
    }, copying?.status === "pending" ? h("span", { class: "spinner th-button-spinner", "aria-hidden": "true" })
      : icon(copying?.status === "done" ? "check" : copying?.status === "failed" ? "refresh" : "copy", 13), label);
    const removeButton = h("button", {
      class: "th-icon-btn th-device-delete action-danger action-danger-list", type: "button", "data-provider-action": "delete",
      "aria-busy": String(removing?.status === "pending"),
      "aria-label": `Delete S3 storage settings from ${deviceName}`,
      title: removing?.error ?? "Delete from this device",
      disabled: !available || busy,
      onclick: () => confirmDeviceS3({
        title: "Delete storage settings?", subtitle: deviceName, action: "Delete", danger: true,
        message: `Remove S3 storage settings from ${deviceName}? Files already uploaded stay in the bucket, but new uploads stop working until settings are configured again.`,
        onConfirm: () => controller.removeStorageFromDevice(deviceId),
      }),
    }, removing?.status === "pending" ? h("span", { class: "spinner th-button-spinner", "aria-hidden": "true" })
      : icon(removing?.status === "failed" ? "refresh" : "trash2", 13));
    rows.append(h("li", { class: "th-device-profile-row", "data-provider-id": DEVICE_TARGET },
      storageMark(),
      h("span", { class: "th-profile-copy" },
        h("span", { class: "th-profile-name", title: storage.bucket }, storage.bucket),
        h("span", { class: "th-profile-meta", title: storageMeta(storage) }, storageMeta(storage)),
        h("span", { class: "s3-chip-row" }, ...deviceStorageChips(storage))),
      h("div", { class: "th-device-row-actions" }, copyButton, removeButton)));
  }
  if (!storage) rows.append(h("li", { class: "th-empty-row" },
    !online ? "Connect this device to load its storage settings."
      : preview?.supportsSync ? "This device has no S3 storage settings." : status));
  const body = h("div", { class: "card-body flush" }, rows,
    h("span", { class: "th-device-live", role: "status", "aria-live": "polite", "aria-atomic": "true" }, controller.getSyncAnnouncement(deviceId)));
  if (error || snapshot.status === "unavailable") {
    body.append(h("div", { class: "th-inline-error th-device-sync-error", role: "alert" }, icon("warn", 13),
      h("span", {}, error ?? snapshot.statusDetail ?? "Encrypted storage is unavailable."),
      ...(online && !busy ? [h("button", { class: "th-link-btn", type: "button", onclick: () => {
        void controller.loadDeviceSyncPreview(deviceId).catch(() => {});
      } }, "Retry")] : [])));
  }
  return h("div", { class: "card th-device-card s3-device-card", "data-device-id": deviceId },
    h("div", { class: "card-head" },
      h("span", { class: "ic card-header-symbol" }, cardHeaderIcon("storage")),
      h("div", { class: "th-device-heading" }, h("div", { class: "t" }, "S3 Storage"), h("div", { class: "d", role: "status" }, status)),
      h("div", { class: "card-actions" }, h("button", {
        class: "ghost-btn th-device-add action-primary", type: "button", disabled: !available || busy,
        onclick: () => openS3DeviceHubDialog(deviceId, deviceName, controller),
      }, icon("plus", 13), "Send from Hub"))), body);
}
