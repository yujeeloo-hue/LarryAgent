import { ChevronDown, ImagePlus, Pencil } from "lucide";
import { COCO_MEMORY_SOFT_CAP } from "../../../../coco/memory.js";
import {
  COCO_AGENT_PROMPT_MAX_LEN, COCO_AVATAR_PRESET_IDS, COCO_AVATAR_PRESET_LABELS, COCO_NAME_MAX_LEN,
  type CocoProfile, type CocoProfileAvatar, type CocoProfileAvatarEdit, type CocoProfileSaveInput,
} from "../../../../coco/profile.js";
import { COCO_CAPTAIN_NAME } from "../../../../coco/teammates.js";
import { t } from "../../../../i18n/t.js";
import { createLucideIcon } from "../../ui/originalIcons.js";
import { COCO_PROFILE_PORTRAITS, renderCocoAvatar } from "./cocoAvatar.js";
import { button, el, field, input } from "./dom.js";
import { encodeAvatarWebpThumbnail } from "./teammateAvatar.js";

const AVATAR_PREVIEW_CLASS = "coco-teammate-avatar coco-teammate-avatar-preview";
const DEFAULT_AVATAR_LABEL = "Default CoCo";

export function renderCocoProfileCard(
  avatar: CocoProfileAvatar | undefined,
  model: string,
  edit: () => void,
  name: string = COCO_CAPTAIN_NAME,
): HTMLElement {
  const card = el("section", "coco-section coco-profile-card");
  card.append(el("h3", "", t("Coordinator")));
  const row = el("div", "coco-teammate-row");
  const identity = el("div", "coco-teammate-main");
  const copy = el("div", "coco-teammate-copy");
  const title = el("div", "coco-teammate-name-row");
  title.append(el("strong", "", name));
  copy.append(
    title,
    el("p", "coco-muted", t("Coordinates the team, assigns tasks, and verifies results.")),
    el("small", "coco-muted", `${t("Model")} · ${model}`),
  );
  identity.append(renderCocoAvatar("coco-teammate-avatar", avatar, undefined, name), copy);
  const actions = el("div", "coco-teammate-row-actions");
  const editButton = el("button", "coco-teammate-edit-btn");
  editButton.type = "button";
  editButton.setAttribute("aria-label", t("Edit CoCo"));
  editButton.append(createLucideIcon(Pencil, { size: 12 }), el("span", "", t("Edit")));
  editButton.onclick = edit;
  actions.append(editButton);
  row.append(identity, actions);
  card.append(row);
  return card;
}

function documentField(options: {
  label: string;
  help: string;
  value: string;
  rows: number;
  max: number;
  defaultValue?: string;
}) {
  const details = el("details", "coco-teammate-memory");
  if (options.defaultValue !== undefined) {
    details.open = true;
    details.classList.add("coco-teammate-agent");
  }
  const area = el("textarea");
  area.rows = options.rows;
  area.value = options.value;
  area.maxLength = options.max;
  area.spellcheck = false;
  area.setAttribute("aria-label", options.label);
  const count = el("small", "coco-muted");
  const updateCount = (): void => {
    count.textContent = t("{count} / {max} chars", { count: area.value.trim().length, max: options.max });
  };
  area.addEventListener("input", updateCount);
  updateCount();
  const footer = el("div", "coco-teammate-memory-foot");
  footer.append(count);
  if (options.defaultValue !== undefined) {
    const defaultValue = options.defaultValue;
    footer.append(button(t("Reset to default"), () => {
      area.value = defaultValue;
      updateCount();
    }));
  }
  details.append(el("summary", "", options.label), el("p", "coco-muted", options.help), area, footer);
  return { details, area };
}

function avatarPicker(
  initial: CocoProfileAvatar | undefined,
  initialName: string,
  onLoading: (loading: boolean) => void,
  onError: (message: string) => void,
) {
  const identity = el("div", "coco-teammate-identity");
  const trigger = el("button", "coco-avatar-trigger");
  trigger.type = "button";
  trigger.setAttribute("aria-label", t("Change avatar"));
  trigger.setAttribute("aria-haspopup", "dialog");
  trigger.setAttribute("aria-expanded", "false");
  const chevron = el("span", "app-dropdown-chevron");
  chevron.append(createLucideIcon(ChevronDown, { size: 11 }));
  const picker = el("div", "app-dropdown-menu coco-avatar-picker coco-profile-picker");
  picker.setAttribute("role", "dialog");
  picker.setAttribute("aria-label", t("Choose avatar"));
  picker.popover = "auto";
  trigger.popoverTargetElement = picker;

  const fileInput = el("input", "visually-hidden");
  fileInput.type = "file";
  fileInput.accept = "image/png,image/jpeg,image/webp";
  fileInput.tabIndex = -1;
  fileInput.setAttribute("aria-label", t("Avatar image"));
  let avatar = initial;
  let previewSrc: string | undefined;
  let edit: CocoProfileAvatarEdit | undefined;
  let uploadRequest = 0;
  const close = (): void => {
    if (picker.matches(":popover-open")) picker.hidePopover();
    trigger.focus({ preventScroll: true });
  };
  const select = (next: CocoProfileAvatarEdit): void => {
    uploadRequest++;
    edit = next;
    previewSrc = "dataUrl" in next ? next.dataUrl : undefined;
    avatar = "presetId" in next && next.presetId ? { presetId: next.presetId } : undefined;
    onLoading(false);
    onError("");
    syncSelection();
    close();
  };

  const grid = el("div", "coco-avatar-presets");
  grid.setAttribute("role", "group");
  grid.setAttribute("aria-label", t("Built-in avatars"));
  const options = COCO_AVATAR_PRESET_IDS.map(id => {
    const label = t(COCO_AVATAR_PRESET_LABELS[id]);
    const option = el("button", "coco-avatar-preset");
    option.type = "button";
    option.dataset.avatarPreset = id;
    option.setAttribute("aria-label", label);
    option.title = label;
    const image = el("img");
    image.src = COCO_PROFILE_PORTRAITS[id];
    image.alt = "";
    image.draggable = false;
    option.append(image);
    option.onclick = () => select({ presetId: id });
    return option;
  });
  grid.append(...options);

  const restore = button(t(DEFAULT_AVATAR_LABEL), () => select({ presetId: null }));
  restore.className = "app-dropdown-option coco-avatar-picker-action";
  restore.prepend(renderCocoAvatar("coco-teammate-avatar"));
  const choose = button(t("Choose image…"), () => fileInput.click());
  choose.className = "app-dropdown-option coco-avatar-picker-action";
  choose.prepend(createLucideIcon(ImagePlus, { size: 14 }));
  const actions = el("div", "coco-avatar-picker-actions");
  actions.append(restore, choose);
  picker.append(el("div", "coco-avatar-picker-title", t("Built-in avatars")), grid, actions);

  function syncSelection(): void {
    trigger.replaceChildren(renderCocoAvatar(AVATAR_PREVIEW_CLASS, avatar, previewSrc), chevron);
    const selectedId = avatar && "presetId" in avatar ? avatar.presetId : undefined;
    for (const option of options) option.setAttribute("aria-pressed", String(option.dataset.avatarPreset === selectedId));
    restore.setAttribute("aria-pressed", String(!avatar && !previewSrc));
  }
  syncSelection();

  picker.addEventListener("toggle", event => {
    const open = event.newState === "open";
    trigger.setAttribute("aria-expanded", String(open));
    if (open) (options.find(option => option.getAttribute("aria-pressed") === "true") ?? options[0])?.focus();
  });
  trigger.addEventListener("keydown", event => {
    if (event.key !== "ArrowDown") return;
    event.preventDefault();
    picker.showPopover();
  });
  picker.addEventListener("focusout", event => {
    const next = event.relatedTarget;
    if (next instanceof Node && next !== trigger && next !== fileInput && !picker.contains(next)) picker.hidePopover();
  });
  const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -5, ArrowDown: 5 };
  grid.addEventListener("keydown", event => {
    const offset = offsets[event.key];
    const index = options.findIndex(option => option === document.activeElement);
    if (offset === undefined || index < 0) return;
    event.preventDefault();
    options[Math.max(0, Math.min(options.length - 1, index + offset))]?.focus();
  });
  fileInput.onchange = async () => {
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (!file) return;
    const request = ++uploadRequest;
    onError("");
    onLoading(true);
    try {
      const dataUrl = await encodeAvatarWebpThumbnail(file);
      if (request === uploadRequest) select({ dataUrl });
    } catch {
      if (request === uploadRequest) {
        onError(t("Couldn't open this image. Choose a PNG, JPEG, or WebP file."));
        close();
      }
    } finally {
      if (request === uploadRequest) onLoading(false);
    }
  };
  const name = input(initialName);
  name.required = true;
  name.maxLength = COCO_NAME_MAX_LEN;
  name.autocomplete = "off";
  name.spellcheck = false;
  name.addEventListener("input", () => {
    name.setCustomValidity("");
    syncSelection();
  });
  identity.append(trigger, field(t("Name"), name), picker, fileInput);
  return {
    identity,
    trigger,
    nameInput: name,
    getEdit: () => edit,
    dispose: () => { uploadRequest++; },
  };
}

export class CocoProfileEditor {
  readonly root = el("form", "coco-section coco-teammate-form coco-profile-form");
  private readonly body = el("div");
  private readonly heading = el("h3", "", t("Edit CoCo"));
  private readonly model = el("p", "coco-muted coco-profile-model");
  private disposed = false;
  private disposePicker?: () => void;

  constructor(
    model: string,
    private readonly read: () => Promise<CocoProfile>,
    private readonly save: (input: CocoProfileSaveInput) => Promise<void>,
    private readonly cancel: () => void,
    private readonly validateName?: (name: string) => string | undefined,
  ) {
    this.setModel(model);
    this.heading.tabIndex = -1;
    this.root.append(this.heading, this.body);
    void this.load();
  }

  focus(): void { this.heading.focus({ preventScroll: true }); }

  setModel(model: string): void {
    this.model.textContent = `${t("Coordinator")} · ${model}`;
  }

  dispose(): void {
    this.disposed = true;
    this.disposePicker?.();
  }

  private async load(): Promise<void> {
    const status = el("p", "coco-muted", t("Loading CoCo profile…"));
    status.setAttribute("role", "status");
    this.body.replaceChildren(status, button(t("Cancel"), this.cancel));
    try {
      const profile = await this.read();
      if (!this.disposed) this.render(profile);
    } catch (error) {
      if (this.disposed) return;
      status.className = "coco-error";
      status.setAttribute("role", "alert");
      status.textContent = error instanceof Error ? error.message : String(error);
      this.body.replaceChildren(status, button(t("Retry"), () => { void this.load(); }), button(t("Cancel"), this.cancel));
    }
  }

  private render(profile: CocoProfile): void {
    const error = el("p", "coco-error");
    error.setAttribute("role", "alert");
    const controls = el("fieldset", "coco-profile-controls");
    const submit = el("button", "coco-button primary", t("Save CoCo"));
    submit.type = "submit";
    const profileName = profile.name?.trim() || COCO_CAPTAIN_NAME;
    const picker = avatarPicker(profile.avatar, profileName, loading => { submit.disabled = loading; }, message => {
      error.textContent = message;
    });
    this.disposePicker = picker.dispose;
    const agent = documentField({
      label: t("Agent instructions (AGENT.md)"),
      help: t("Defines how CoCo coordinates the team, assigns tasks, and verifies results."),
      value: profile.agent,
      rows: 9,
      max: COCO_AGENT_PROMPT_MAX_LEN,
      defaultValue: profile.defaultAgent,
    });
    const memory = documentField({
      label: t("Long-term memory (COCO_MEMORY.md)"),
      help: t("Edit CoCo’s long-term memory. Keep the Projects, Focus, Open items, and Work log headings."),
      value: profile.memory,
      rows: 9,
      max: COCO_MEMORY_SOFT_CAP,
    });
    const actions = el("div", "coco-actions");
    actions.append(submit, button(t("Cancel"), this.cancel));
    controls.append(picker.identity, this.model, agent.details, memory.details, actions);
    this.body.replaceChildren(error, controls);

    this.root.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled || controls.disabled) return;
      const cleanName = picker.nameInput.value.trim();
      if (!cleanName) {
        picker.nameInput.setCustomValidity(t("Enter a name for CoCo."));
        picker.nameInput.reportValidity();
        return;
      }
      const nameError = this.validateName?.(cleanName);
      if (nameError) {
        picker.nameInput.setCustomValidity(nameError);
        picker.nameInput.reportValidity();
        return;
      }
      const avatar = picker.getEdit();
      const update: CocoProfileSaveInput = {
        ...(avatar ? { avatar } : {}),
        ...(cleanName !== profileName ? { name: cleanName } : {}),
        ...(agent.area.value !== profile.agent ? { agent: { content: agent.area.value, previous: profile.agent } } : {}),
        ...(memory.area.value !== profile.memory ? { memory: { content: memory.area.value, previous: profile.memory } } : {}),
      };
      if (!Object.keys(update).length) {
        this.cancel();
        return;
      }
      controls.disabled = true;
      error.textContent = "";
      try {
        await this.save(update);
      } catch (reason) {
        if (this.disposed) return;
        error.textContent = reason instanceof Error ? reason.message : String(reason);
        controls.disabled = false;
        error.tabIndex = -1;
        error.focus();
      }
    };
  }
}
