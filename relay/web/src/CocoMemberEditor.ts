import {
  COCO_AGENT_PROMPT_MAX_LEN,
  COCO_NAME_MAX_LEN,
  normalizeCocoAvatarPresetId,
  type CocoProfile,
  type CocoProfileAvatarEdit,
  type CocoProfileSaveInput,
} from "../../../src/coco/profile.js";
import {
  COCO_CAPTAIN_ID,
  COCO_CAPTAIN_NAME,
  TEAMMATE_AGENT_PROMPT_MAX_LEN,
  TEAMMATE_DUTY_MAX_LEN,
  TEAMMATE_NAME_MAX_LEN,
  TEAMMATE_TURN_TOKEN_LIMIT_MAX,
} from "../../../src/coco/teammates.js";
import type { CocoController, CocoProviderOption } from "./CocoController.js";
import {
  COCO_PROFILE_AVATAR_PRESETS,
  DEFAULT_COCO_AVATAR,
  TEAMMATE_AVATAR_PRESETS,
  captainAvatar,
  encodeAvatarWebpThumbnail,
  renderCocoMemberAvatar,
  teammateAvatar,
  type CocoMemberAvatar,
} from "./cocoAvatars.js";
import { workspaceIcon } from "./workspaceIcons.js";
import { el } from "./render.js";
import type { CocoSnapshot, CocoTeammate, CocoTeammateSaveInput } from "./types.js";

export type CocoEditorHandle = {
  close(): void;
  readonly root: HTMLElement;
};

export type CocoEditorOptions = {
  container: HTMLElement;
  controller: CocoController;
  snapshot: CocoSnapshot;
  encodeAvatar?: (file: File) => Promise<string>;
  onClose?: () => void;
};

function formatProvider(provider: CocoProviderOption): string {
  const name = provider.name.trim();
  if (!name || name === provider.modelId) return provider.modelId;
  return `${name} · ${provider.modelId}`;
}

function populateModelSelect(
  select: HTMLSelectElement,
  selectedId: string,
  providers: readonly CocoProviderOption[],
  providersLoaded: boolean,
  defaultLabel: string,
  defaultProviderId: string | undefined,
): void {
  const defaultProvider = defaultProviderId
    ? providers.find((p) => p.id === defaultProviderId)
    : undefined;
  const fullDefaultLabel = defaultProvider
    ? `${defaultLabel} (${formatProvider(defaultProvider)})`
    : defaultLabel;
  const makeOption = (value: string, label: string): HTMLOptionElement => {
    const opt = el("option", { value }, label) as HTMLOptionElement;
    if (value === selectedId) {
      opt.selected = true;
      opt.setAttribute("selected", "");
    }
    return opt;
  };
  const options: HTMLOptionElement[] = [
    makeOption("", fullDefaultLabel),
    ...providers.map((p) => makeOption(p.id, formatProvider(p))),
  ];
  if (selectedId && !providers.some((p) => p.id === selectedId)) {
    options.push(
      makeOption(
        selectedId,
        providersLoaded ? "Unavailable model — choose another" : "Selected model",
      ),
    );
  }
  select.replaceChildren(...options);
}

function mountDialog(
  container: HTMLElement,
  title: string,
  onClose?: () => void,
): {
  backdrop: HTMLElement;
  dialog: HTMLElement;
  body: HTMLElement;
  close: () => void;
  setLocked: (locked: boolean) => void;
} {
  let closed = false;
  let locked = false;
  const titleId = `coco-editor-title-${Math.random().toString(36).slice(2, 8)}`;
  const closeBtn = el(
    "button",
    { class: "ghost-btn coco-icon-button", type: "button", "aria-label": "Close" },
    workspaceIcon("X", 15),
  ) as HTMLButtonElement;
  const body = el("div", { class: "coco-editor-body" });
  const dialog = el(
    "div",
    { class: "th-dialog coco-editor-dialog", role: "dialog", "aria-modal": "true", "aria-labelledby": titleId },
    el(
      "div",
      { class: "th-dialog-head" },
      el("h2", { class: "th-dialog-title", id: titleId }, title),
      closeBtn,
    ),
    body,
  );
  const backdrop = el("div", { class: "coco-modal-backdrop" }, dialog);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !locked) close();
  };
  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKeyDown);
    backdrop.remove();
    onClose?.();
  };
  closeBtn.addEventListener("click", () => {
    if (!locked) close();
  });
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop && !locked) close();
  });
  document.addEventListener("keydown", onKeyDown);
  container.append(backdrop);

  return {
    backdrop,
    dialog,
    body,
    close,
    setLocked: (next) => {
      locked = next;
      closeBtn.disabled = next;
    },
  };
}

export function openCocoProfileModal(options: CocoEditorOptions): CocoEditorHandle {
  const { container, controller, snapshot } = options;
  const encodeAvatar = options.encodeAvatar ?? encodeAvatarWebpThumbnail;
  let disposed = false;
  let uploadSeq = 0;

  const modal = mountDialog(container, "Edit CoCo", () => {
    disposed = true;
    uploadSeq += 1;
    options.onClose?.();
  });

  const errorEl = el("div", { class: "th-inline-error", role: "alert", hidden: true });
  const showError = (message: string) => {
    errorEl.textContent = message;
    errorEl.hidden = !message;
  };

  const captain = snapshot.cocoAvatar;
  const captainHash = captain && "custom" in captain ? captain.custom.hash : undefined;
  let currentPreview: CocoMemberAvatar = captainAvatar(captain, controller.getAvatarImage(captainHash));
  let selectedPresetId = captain && "presetId" in captain ? normalizeCocoAvatarPresetId(captain.presetId) : undefined;
  let avatarEdit: CocoProfileAvatarEdit | undefined;

  const previewHost = el("div", { class: "coco-editor-avatar-preview" });
  const fileInput = el("input", {
    type: "file",
    accept: "image/png,image/jpeg,image/webp",
    class: "coco-visually-hidden",
    "aria-label": "Upload CoCo avatar",
  }) as HTMLInputElement;

  const defaultBtn = el("button", { class: "ghost-btn coco-editor-avatar-btn", type: "button" }, "Default CoCo") as HTMLButtonElement;
  const uploadBtn = el(
    "button",
    { class: "ghost-btn coco-editor-avatar-btn", type: "button" },
    workspaceIcon("ImagePlus", 13),
    "Upload image…",
  ) as HTMLButtonElement;

  const presetButtons = COCO_PROFILE_AVATAR_PRESETS.map((preset) => {
    const btn = el(
      "button",
      {
        class: "coco-avatar-preset",
        type: "button",
        title: preset.label,
        "aria-label": preset.label,
        "data-avatar-preset": preset.id,
      },
      el("img", { src: preset.src, alt: "", draggable: "false" }),
    ) as HTMLButtonElement;
    btn.addEventListener("click", () => {
      uploadSeq += 1;
      selectedPresetId = preset.id;
      avatarEdit = { presetId: preset.id };
      currentPreview = { src: preset.src, key: preset.id };
      showError("");
      syncAvatarUi();
    });
    return btn;
  });

  const syncAvatarUi = () => {
    previewHost.replaceChildren(renderCocoMemberAvatar(
      COCO_CAPTAIN_ID,
      nameInput?.value.trim() || COCO_CAPTAIN_NAME,
      currentPreview,
    ));
    for (const btn of presetButtons) {
      btn.setAttribute("aria-pressed", String(btn.dataset.avatarPreset === selectedPresetId));
    }
    const isDefault = currentPreview.key === DEFAULT_COCO_AVATAR.key;
    defaultBtn.setAttribute("aria-pressed", String(isDefault));
  };

  defaultBtn.addEventListener("click", () => {
    uploadSeq += 1;
    selectedPresetId = undefined;
    avatarEdit = { presetId: null };
    currentPreview = DEFAULT_COCO_AVATAR;
    showError("");
    syncAvatarUi();
  });

  uploadBtn.addEventListener("click", () => fileInput.click());

  const initialModelId = snapshot.settings?.providerId ?? "";
  const modelSelect = el("select", { class: "th-input coco-editor-select", "aria-label": "Model" }) as HTMLSelectElement;
  let modelDirty = false;
  modelSelect.addEventListener("change", () => {
    modelDirty = true;
  });
  const syncModelOptions = () => {
    const selected = modelDirty ? modelSelect.value : initialModelId;
    populateModelSelect(
      modelSelect,
      selected,
      controller.getProviders(),
      controller.areProvidersLoaded(),
      "Active device model",
      controller.getActiveProviderId() || undefined,
    );
  };
  syncModelOptions();

  const agentArea = el("textarea", {
    class: "th-input coco-editor-textarea",
    rows: "8",
    maxlength: String(COCO_AGENT_PROMPT_MAX_LEN),
    "aria-label": "Description (AGENT.md)",
    placeholder: "Loading CoCo description…",
    disabled: true,
  }) as HTMLTextAreaElement;
  const agentCount = el("small", { class: "coco-muted" });
  const agentNote = el("small", { class: "coco-muted", hidden: true });
  const resetAgentBtn = el("button", { class: "ghost-btn", type: "button", disabled: true }, "Reset to default") as HTMLButtonElement;
  let loadedProfile: CocoProfile | null = null;
  let profileUnsupported = false;

  const nameInput = el("input", {
    class: "th-input",
    type: "text",
    maxlength: String(COCO_NAME_MAX_LEN),
    autocomplete: "off",
    "aria-label": "Name",
    value: snapshot.cocoName ?? COCO_CAPTAIN_NAME,
    disabled: true,
  }) as HTMLInputElement;

  const syncAgentCount = () => {
    agentCount.textContent = `${agentArea.value.trim().length} / ${COCO_AGENT_PROMPT_MAX_LEN} chars`;
  };
  syncAgentCount();
  agentArea.addEventListener("input", syncAgentCount);
  resetAgentBtn.addEventListener("click", () => {
    if (!loadedProfile) return;
    agentArea.value = loadedProfile.defaultAgent;
    syncAgentCount();
  });

  const cancelBtn = el("button", { class: "btn ghost", type: "button" }, "Cancel") as HTMLButtonElement;
  const saveBtn = el("button", { class: "btn primary", type: "submit" }, "Save") as HTMLButtonElement;
  cancelBtn.addEventListener("click", () => modal.close());

  let uploading = false;
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (!file) return;
    const seq = ++uploadSeq;
    uploading = true;
    saveBtn.disabled = true;
    showError("");
    try {
      const dataUrl = await encodeAvatar(file);
      if (disposed || seq !== uploadSeq) return;
      selectedPresetId = undefined;
      avatarEdit = { dataUrl };
      currentPreview = { src: dataUrl, key: `upload:${seq}` };
      syncAvatarUi();
    } catch {
      if (!disposed && seq === uploadSeq) {
        showError("Couldn't open this image. Choose a PNG, JPEG, or WebP file.");
      }
    } finally {
      if (!disposed && seq === uploadSeq) {
        uploading = false;
        saveBtn.disabled = false;
      }
    }
  });

  syncAvatarUi();

  const form = el(
    "form",
    { class: "th-dialog-page coco-editor-form" },
    errorEl,
    el(
      "div",
      { class: "th-field" },
      el("span", { class: "th-field-label" }, "Avatar"),
      el(
        "div",
        { class: "coco-editor-avatar-bar" },
        previewHost,
        el("div", { class: "coco-editor-avatar-actions" }, uploadBtn, defaultBtn),
        fileInput,
      ),
      el("div", { class: "coco-avatar-presets coco-profile-presets", role: "group", "aria-label": "Built-in avatars" }, ...presetButtons),
    ),
    el(
      "label",
      { class: "th-field" },
      el("span", { class: "th-field-label" }, "Model"),
      modelSelect,
      el("span", { class: "th-field-hint" }, "Model used by CoCo for coordination, planning, and verification."),
    ),
    el(
      "label",
      { class: "th-field" },
      el("span", { class: "th-field-label" }, "Name"),
      nameInput,
    ),
    el(
      "div",
      { class: "th-field" },
      el("span", { class: "th-field-label" }, "Description (AGENT.md)"),
      agentArea,
      agentNote,
      el("div", { class: "coco-editor-field-foot" }, agentCount, resetAgentBtn),
    ),
    el("div", { class: "th-dialog-actions coco-editor-actions" }, cancelBtn, saveBtn),
  );

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (uploading || saveBtn.disabled) return;
    const profilePatch: CocoProfileSaveInput = {};
    const cleanName = nameInput.value.trim();
    if (!profileUnsupported && !cleanName) {
      showError("Enter a name for CoCo.");
      nameInput.focus();
      return;
    }
    if (
      !profileUnsupported &&
      (snapshot.teammates ?? []).some((member) => member.name.trim().toLowerCase() === cleanName.toLowerCase())
    ) {
      showError("A teammate already uses this name.");
      nameInput.focus();
      return;
    }
    if (!profileUnsupported) {
      if (avatarEdit) profilePatch.avatar = avatarEdit;
      if (loadedProfile && cleanName !== (loadedProfile.name?.trim() || COCO_CAPTAIN_NAME)) {
        profilePatch.name = cleanName;
      }
      if (loadedProfile && agentArea.value !== loadedProfile.agent) {
        profilePatch.agent = { content: agentArea.value, previous: loadedProfile.agent };
      }
    }
    const nextModelId = modelSelect.value;
    const modelChanged = nextModelId !== initialModelId;
    if (!Object.keys(profilePatch).length && !modelChanged) {
      modal.close();
      return;
    }
    modal.setLocked(true);
    saveBtn.disabled = true;
    cancelBtn.disabled = true;
    showError("");
    const result = await controller.saveCoco({
      ...(Object.keys(profilePatch).length ? { profile: profilePatch } : {}),
      ...(modelChanged ? { providerId: nextModelId } : {}),
    });
    if (disposed) return;
    modal.setLocked(false);
    saveBtn.disabled = false;
    cancelBtn.disabled = false;
    if (!result.ok) {
      showError(result.error ?? "Could not save CoCo settings.");
      return;
    }
    modal.close();
  });

  modal.body.replaceChildren(form);

  void controller.refreshProviders().then(() => {
    if (!disposed) syncModelOptions();
  });

  void controller.readProfile().then(
    (profile) => {
      if (disposed) return;
      loadedProfile = profile;
      nameInput.value = profile.name?.trim() || COCO_CAPTAIN_NAME;
      nameInput.disabled = false;
      agentArea.disabled = false;
      agentArea.placeholder = "Defines how CoCo coordinates the team, assigns tasks, and verifies results.";
      agentArea.value = profile.agent;
      resetAgentBtn.disabled = false;
      syncAgentCount();
    },
    (err) => {
      if (disposed) return;
      const message = err instanceof Error ? err.message : String(err);
      if (/unknown action/i.test(message)) {
        profileUnsupported = true;
        nameInput.disabled = true;
        agentArea.disabled = true;
        agentArea.placeholder = "";
        agentNote.textContent = "Update this device to edit CoCo's avatar and description remotely.";
        agentNote.hidden = false;
        uploadBtn.disabled = true;
        defaultBtn.disabled = true;
        for (const btn of presetButtons) btn.disabled = true;
      } else {
        showError(message);
      }
    },
  );

  return { close: modal.close, root: modal.backdrop };
}

export function openTeammateModal(
  options: CocoEditorOptions & { member?: CocoTeammate | undefined },
): CocoEditorHandle {
  const { container, controller, snapshot, member } = options;
  const encodeAvatar = options.encodeAvatar ?? encodeAvatarWebpThumbnail;
  const existing = snapshot.teammates ?? [];
  let disposed = false;
  let uploadSeq = 0;

  const modal = mountDialog(container, member ? "Edit teammate" : "Add teammate", () => {
    disposed = true;
    uploadSeq += 1;
    options.onClose?.();
  });

  const errorEl = el("div", { class: "th-inline-error", role: "alert", hidden: true });
  const showError = (message: string) => {
    errorEl.textContent = message;
    errorEl.hidden = !message;
  };

  let currentPreview: CocoMemberAvatar | undefined = member
    ? teammateAvatar(member.presetAvatarId, member.avatar?.hash, controller.getAvatarImage(member.avatar?.hash))
    : undefined;
  let selectedPresetId: string | undefined = member?.avatar ? undefined : member?.presetAvatarId;
  let avatarDataUrlChange: string | null | undefined;
  let presetAvatarChange: string | null | undefined;

  const nameInput = el("input", {
    class: "th-input",
    type: "text",
    required: true,
    maxlength: String(TEAMMATE_NAME_MAX_LEN),
    placeholder: "e.g. Scope Reviewer",
    "aria-label": "Name",
    value: member?.name ?? "",
  }) as HTMLInputElement;

  const dutyInput = el("textarea", {
    class: "th-input coco-editor-textarea",
    required: true,
    rows: "4",
    maxlength: String(TEAMMATE_DUTY_MAX_LEN),
    placeholder: "Describe what this teammate is good at and when CoCo should pick them.",
    "aria-label": "Description",
  }) as HTMLTextAreaElement;
  dutyInput.value = member?.duty ?? "";
  const dutyCount = el("small", { class: "coco-muted" });
  const syncDutyCount = () => {
    dutyCount.textContent = `${dutyInput.value.trim().length} / ${TEAMMATE_DUTY_MAX_LEN} chars`;
  };
  syncDutyCount();
  dutyInput.addEventListener("input", syncDutyCount);

  const initialModelId = member?.providerId ?? "";
  const modelSelect = el("select", { class: "th-input coco-editor-select", "aria-label": "Model" }) as HTMLSelectElement;
  let modelDirty = false;
  modelSelect.addEventListener("change", () => {
    modelDirty = true;
  });
  const syncModelOptions = () => {
    const selected = modelDirty ? modelSelect.value : initialModelId;
    const defaultProviderId = snapshot.settings?.providerId || controller.getActiveProviderId() || undefined;
    populateModelSelect(
      modelSelect,
      selected,
      controller.getProviders(),
      controller.areProvidersLoaded(),
      "Use CoCo default model",
      defaultProviderId,
    );
  };
  syncModelOptions();

  const turnLimitInput = el("input", {
    class: "th-input",
    type: "number",
    min: "1",
    max: String(TEAMMATE_TURN_TOKEN_LIMIT_MAX),
    step: "1",
    inputmode: "numeric",
    autocomplete: "off",
    placeholder: "Follow global limit",
    "aria-label": "Turn token limit",
    value: member?.turnTokenLimit !== undefined ? String(member.turnTokenLimit) : "",
  }) as HTMLInputElement;

  const enabledInput = el("input", { type: "checkbox" }) as HTMLInputElement;
  enabledInput.checked = member?.enabled ?? true;

  const previewHost = el("div", { class: "coco-editor-avatar-preview" });
  const fileInput = el("input", {
    type: "file",
    accept: "image/png,image/jpeg,image/webp",
    class: "coco-visually-hidden",
    "aria-label": "Upload teammate avatar",
  }) as HTMLInputElement;
  const uploadBtn = el(
    "button",
    { class: "ghost-btn coco-editor-avatar-btn", type: "button" },
    workspaceIcon("ImagePlus", 13),
    "Upload image…",
  ) as HTMLButtonElement;
  const removeAvatarBtn = el(
    "button",
    { class: "ghost-btn coco-editor-avatar-btn", type: "button" },
    workspaceIcon("Trash2", 13, "var(--danger)"),
    "Remove image",
  ) as HTMLButtonElement;

  const presetButtons = TEAMMATE_AVATAR_PRESETS.map((preset) => {
    const btn = el(
      "button",
      {
        class: "coco-avatar-preset",
        type: "button",
        title: preset.label,
        "aria-label": preset.label,
        "data-avatar-preset": preset.id,
      },
      el("img", { src: preset.src, alt: "", draggable: "false", class: "coco-built-in-avatar" }),
    ) as HTMLButtonElement;
    btn.addEventListener("click", () => {
      uploadSeq += 1;
      selectedPresetId = preset.id;
      avatarDataUrlChange = undefined;
      presetAvatarChange = preset.id;
      currentPreview = { src: preset.src, key: preset.id, builtIn: true };
      showError("");
      syncAvatarUi();
    });
    return btn;
  });

  const syncAvatarUi = () => {
    const displayName = nameInput.value.trim() || member?.name || "?";
    previewHost.replaceChildren(renderCocoMemberAvatar(member?.id ?? "new", displayName, currentPreview));
    removeAvatarBtn.disabled = !currentPreview;
    for (const btn of presetButtons) {
      btn.setAttribute("aria-pressed", String(btn.dataset.avatarPreset === selectedPresetId));
    }
  };

  removeAvatarBtn.addEventListener("click", () => {
    uploadSeq += 1;
    selectedPresetId = undefined;
    avatarDataUrlChange = null;
    presetAvatarChange = null;
    currentPreview = undefined;
    showError("");
    syncAvatarUi();
  });
  uploadBtn.addEventListener("click", () => fileInput.click());
  nameInput.addEventListener("input", () => syncAvatarUi());
  syncAvatarUi();

  const agentArea = el("textarea", {
    class: "th-input coco-editor-textarea",
    rows: "7",
    maxlength: String(TEAMMATE_AGENT_PROMPT_MAX_LEN),
    "aria-label": "Agent instructions (AGENT.md)",
    placeholder: "Loading instructions…",
    disabled: true,
  }) as HTMLTextAreaElement;
  const agentCount = el("small", { class: "coco-muted" });
  const resetAgentBtn = el("button", { class: "ghost-btn", type: "button", disabled: true }, "Reset to default") as HTMLButtonElement;
  let defaultAgentPrompt = "";
  let agentDirty = false;
  const syncAgentCount = () => {
    agentCount.textContent = `${agentArea.value.trim().length} / ${TEAMMATE_AGENT_PROMPT_MAX_LEN} chars`;
  };
  syncAgentCount();
  agentArea.addEventListener("input", () => {
    agentDirty = true;
    syncAgentCount();
  });
  resetAgentBtn.addEventListener("click", () => {
    if (!defaultAgentPrompt) return;
    agentArea.value = defaultAgentPrompt;
    agentDirty = true;
    syncAgentCount();
  });
  const agentDetails = el(
    "details",
    { class: "coco-editor-details" },
    el("summary", {}, "Agent instructions (AGENT.md)"),
    el("p", { class: "th-field-hint" }, "Optional system instructions for this teammate's execution turns."),
    agentArea,
    el("div", { class: "coco-editor-field-foot" }, agentCount, resetAgentBtn),
  );

  const cancelBtn = el("button", { class: "btn ghost", type: "button" }, "Cancel") as HTMLButtonElement;
  const saveBtn = el("button", { class: "btn primary", type: "submit" }, member ? "Save" : "Add teammate") as HTMLButtonElement;
  cancelBtn.addEventListener("click", () => modal.close());

  let uploading = false;
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (!file) return;
    const seq = ++uploadSeq;
    uploading = true;
    saveBtn.disabled = true;
    showError("");
    try {
      const dataUrl = await encodeAvatar(file);
      if (disposed || seq !== uploadSeq) return;
      selectedPresetId = undefined;
      avatarDataUrlChange = dataUrl;
      presetAvatarChange = undefined;
      currentPreview = { src: dataUrl, key: `upload:${seq}` };
      syncAvatarUi();
    } catch {
      if (!disposed && seq === uploadSeq) {
        showError("Couldn't open this image. Choose a PNG, JPEG, or WebP file.");
      }
    } finally {
      if (!disposed && seq === uploadSeq) {
        uploading = false;
        saveBtn.disabled = false;
      }
    }
  });

  const actions = el("div", { class: "th-dialog-actions coco-editor-actions" });
  let deleteConfirming = false;
  if (member) {
    const deleteBtn = el("button", { class: "ghost-btn danger coco-editor-delete", type: "button" }, "Delete") as HTMLButtonElement;
    const confirmDeleteBtn = el(
      "button",
      { class: "ghost-btn danger coco-editor-delete", type: "button", hidden: true },
      "Confirm delete",
    ) as HTMLButtonElement;
    const keepBtn = el(
      "button",
      { class: "ghost-btn", type: "button", hidden: true },
      "Keep",
    ) as HTMLButtonElement;
    const setConfirming = (next: boolean) => {
      deleteConfirming = next;
      deleteBtn.hidden = next;
      confirmDeleteBtn.hidden = !next;
      keepBtn.hidden = !next;
    };
    deleteBtn.addEventListener("click", () => setConfirming(true));
    keepBtn.addEventListener("click", () => setConfirming(false));
    confirmDeleteBtn.addEventListener("click", async () => {
      if (!deleteConfirming) return;
      modal.setLocked(true);
      confirmDeleteBtn.disabled = true;
      keepBtn.disabled = true;
      saveBtn.disabled = true;
      cancelBtn.disabled = true;
      showError("");
      const result = await controller.deleteTeammate(member.id);
      if (disposed) return;
      modal.setLocked(false);
      confirmDeleteBtn.disabled = false;
      keepBtn.disabled = false;
      saveBtn.disabled = false;
      cancelBtn.disabled = false;
      if (!result.ok) {
        setConfirming(false);
        showError(result.error ?? "Could not delete teammate.");
        return;
      }
      modal.close();
    });
    actions.append(deleteBtn, confirmDeleteBtn, keepBtn, el("span", { class: "spacer" }));
  }
  actions.append(cancelBtn, saveBtn);

  const form = el(
    "form",
    { class: "th-dialog-page coco-editor-form" },
    errorEl,
    el(
      "div",
      { class: "th-field" },
      el("span", { class: "th-field-label" }, "Avatar"),
      el(
        "div",
        { class: "coco-editor-avatar-bar" },
        previewHost,
        el("div", { class: "coco-editor-avatar-actions" }, uploadBtn, removeAvatarBtn),
        fileInput,
      ),
      el("div", { class: "coco-avatar-presets coco-teammate-presets", role: "group", "aria-label": "Built-in avatars" }, ...presetButtons),
    ),
    el("label", { class: "th-field" }, el("span", { class: "th-field-label" }, "Name"), nameInput),
    el(
      "label",
      { class: "th-field" },
      el("span", { class: "th-field-label" }, "Model"),
      modelSelect,
      el("span", { class: "th-field-hint" }, "Leave on CoCo default to follow CoCo's model setting."),
    ),
    el(
      "label",
      { class: "th-field" },
      el("span", { class: "th-field-label" }, "Turn token limit"),
      turnLimitInput,
      el(
        "span",
        { class: "th-field-hint" },
        "Billable tokens allowed in one teammate turn. Leave empty to follow the device's Max turn tokens.",
      ),
    ),
    el(
      "label",
      { class: "th-field" },
      el("span", { class: "th-field-label" }, "Description"),
      dutyInput,
      el("div", { class: "coco-editor-field-foot" }, dutyCount),
    ),
    el("label", { class: "coco-editor-check" }, enabledInput, el("span", {}, "Accept automatic assignments")),
    agentDetails,
    actions,
  );

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (uploading || saveBtn.disabled) return;
    const cleanName = nameInput.value.trim();
    const cleanDuty = dutyInput.value.trim();
    if (!cleanName) {
      showError("Enter a teammate name.");
      nameInput.focus();
      return;
    }
    if (!cleanDuty) {
      showError("Enter a description for this teammate.");
      dutyInput.focus();
      return;
    }
    const lower = cleanName.toLowerCase();
    const captainName = (snapshot.cocoName ?? "").trim() || COCO_CAPTAIN_NAME;
    if (lower === captainName.toLowerCase()) {
      showError(`This teammate name is reserved for ${captainName}.`);
      nameInput.focus();
      return;
    }
    if (existing.some((item) => item.id !== member?.id && item.name.trim().toLowerCase() === lower)) {
      showError("This teammate name is already in use.");
      nameInput.focus();
      return;
    }
    const rawTurnLimit = turnLimitInput.value.trim();
    let turnTokenLimit: number | null = null;
    if (rawTurnLimit) {
      const parsed = Math.floor(Number(rawTurnLimit));
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > TEAMMATE_TURN_TOKEN_LIMIT_MAX) {
        showError(
          `Enter a turn token limit from 1 to ${TEAMMATE_TURN_TOKEN_LIMIT_MAX.toLocaleString("en-US")}, or leave it empty to follow the device's limit.`,
        );
        turnLimitInput.focus();
        return;
      }
      turnTokenLimit = parsed;
    }

    const payload: CocoTeammateSaveInput = {
      ...(member ? { id: member.id } : {}),
      name: cleanName,
      duty: cleanDuty,
      enabled: enabledInput.checked,
      ...(member
        ? (modelDirty ? { providerId: modelSelect.value || null } : {})
        : (modelSelect.value ? { providerId: modelSelect.value } : {})),
      ...(turnTokenLimit ? { turnTokenLimit } : (member ? { turnTokenLimit: null } : {})),
      ...(avatarDataUrlChange !== undefined ? { avatarDataUrl: avatarDataUrlChange } : {}),
      ...(presetAvatarChange !== undefined ? { presetAvatarId: presetAvatarChange } : {}),
      ...(!agentArea.disabled && (agentDirty || (!member && agentArea.value.trim()))
        ? { agentPrompt: agentArea.value }
        : {}),
    };

    modal.setLocked(true);
    saveBtn.disabled = true;
    cancelBtn.disabled = true;
    showError("");
    const result = await controller.saveTeammate(payload);
    if (disposed) return;
    modal.setLocked(false);
    saveBtn.disabled = false;
    cancelBtn.disabled = false;
    if (!result.ok) {
      showError(result.error ?? "Could not save teammate.");
      return;
    }
    modal.close();
  });

  modal.body.replaceChildren(form);
  nameInput.focus();

  void controller.refreshProviders().then(() => {
    if (!disposed) syncModelOptions();
  });

  void controller.readTeammateAgentPrompt(member?.id).then(
    (doc) => {
      if (disposed) return;
      defaultAgentPrompt = doc.defaultContent;
      agentArea.disabled = false;
      agentArea.placeholder = "System instructions for this teammate's execution turns (AGENT.md).";
      if (!agentDirty) {
        agentArea.value = doc.content;
        syncAgentCount();
      }
      resetAgentBtn.disabled = !defaultAgentPrompt;
    },
    () => {
      if (disposed) return;
      agentDetails.hidden = true;
    },
  );

  return { close: modal.close, root: modal.backdrop };
}
