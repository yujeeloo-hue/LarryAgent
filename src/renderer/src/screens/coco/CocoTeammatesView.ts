import { ChevronDown, Ellipsis, ImagePlus, Lock, MessageSquare, Pause, Pencil, Play, Trash2 } from "lucide";
import type { CocoTeammate, CocoTeammateSaveInput } from "../../../../coco/types.js";
import type { TeammateTargetSession } from "../conversation/cocoTeammateSpeaker.js";
import {
  COCO_CAPTAIN_NAME,
  TEAMMATE_AGENT_PROMPT_MAX_LEN,
  TEAMMATE_DUTY_MAX_LEN,
  TEAMMATE_MEMORY_HARD_CAP,
  TEAMMATE_MEMORY_SOFT_CAP,
  TEAMMATE_NAME_MAX_LEN,
  TEAMMATE_TURN_TOKEN_LIMIT_MAX,
} from "../../../../coco/teammates.js";
import { t } from "../../../../i18n/t.js";
import { AppDropdown, type AppDropdownOption } from "../../ui/appDropdown.js";
import { createLucideIcon as createOutlineIcon } from "../../ui/originalIcons.js";
import { reconcileKeyedChildren } from "../../ui/reconcileKeyedChildren.js";
import { cocoActionMenuItem, mountCocoActionMenu } from "./cocoActionMenu.js";
import { button, el, field, input } from "./dom.js";
import {
  encodeAvatarWebpThumbnail,
  renderAvatarElement,
  renderTeammateAvatar,
  teammateAvatarUrl,
} from "./teammateAvatar.js";
import { BUILT_IN_AVATARS } from "./builtInAvatars.js";
import "../../ui/appDropdown.css";

const AVATAR_GRID_COLUMNS = 5;
const AVATAR_GRID_OFFSETS: Readonly<Record<string, number>> = {
  ArrowLeft: -1, ArrowRight: 1, ArrowUp: -AVATAR_GRID_COLUMNS, ArrowDown: AVATAR_GRID_COLUMNS,
};

export type CocoTeammateProviderOption = {
  id: string;
  name: string;
  modelId: string;
};

export type CocoTeammatesViewHandlers = {
  onAdd(): void;
  onEdit(member: CocoTeammate): void;
  onDelete(member: CocoTeammate): void;
  onToggleEnabled?(member: CocoTeammate): void;
  onOpenMember?(member: CocoTeammate): void;
  onSave(payload: CocoTeammateSaveInput): Promise<void>;
  onCancel(): void;
};

export type CocoTeammatesRosterState = {
  profileCard?: HTMLElement;
  teammates: readonly CocoTeammate[];
  busyIds: ReadonlySet<string>;
  targetSessionsByMemberId?: ReadonlyMap<string, TeammateTargetSession>;
  providers?: readonly CocoTeammateProviderOption[];
  providersLoaded?: boolean;
};

export type CocoTeammateEditorState = {
  member?: CocoTeammate | undefined;
  existing: readonly CocoTeammate[];
  cocoName?: string | undefined;
  providers?: readonly CocoTeammateProviderOption[];
  providersLoaded?: boolean;
  defaultProviderId?: string;
  memory: string;
  memoryLoading: boolean;
  agentPrompt: string;
  defaultAgentPrompt: string;
  agentPromptLoading: boolean;
  error?: string | undefined;
};

export type CocoTeammateLoadedDocsPatch = {
  memory?: string | undefined;
  memoryLoading?: boolean | undefined;
  agentPrompt?: string | undefined;
  defaultAgentPrompt?: string | undefined;
  agentPromptLoading?: boolean | undefined;
};

function formatProviderLabel(provider: CocoTeammateProviderOption): string {
  return provider.name.trim() || provider.modelId;
}

function buildModelOptions(
  selectedId: string,
  providers: readonly CocoTeammateProviderOption[],
  providersLoaded: boolean,
  defaultProviderId: string | undefined,
  defaultLabel: string,
): AppDropdownOption[] {
  const defaultProvider = defaultProviderId
    ? providers.find(provider => provider.id === defaultProviderId)
    : undefined;
  const defaultHint = defaultProvider
    ? formatProviderLabel(defaultProvider)
    : providersLoaded && !defaultProviderId
      ? t("Active model")
      : undefined;
  const options: AppDropdownOption[] = [
    { value: "", label: defaultLabel, ...(defaultHint ? { hint: defaultHint } : {}) },
    ...providers.map(provider => ({
      value: provider.id,
      label: formatProviderLabel(provider),
    })),
  ];
  if (selectedId && !providers.some(provider => provider.id === selectedId)) {
    options.push({
      value: selectedId,
      label: providersLoaded ? t("Unavailable model — choose another") : t("Selected model"),
    });
  }
  return options;
}

export class CocoTeammatesView {
  readonly root = el("div", "coco-teammates-view");
  private readonly rosterSection = el("section", "coco-section");
  private readonly rosterRowsEl = el("div", "coco-teammates-list");
  private mountedProfileCard: HTMLElement | undefined;
  private applyLoadedDocs: ((patch: CocoTeammateLoadedDocsPatch) => void) | undefined;
  private applyLoadedProviders:
    | ((providers: readonly CocoTeammateProviderOption[], loaded: boolean, defaultProviderId?: string) => void)
    | undefined;
  private dropdowns: AppDropdown[] = [];
  private actionMenuCleanup: (() => void) | undefined;
  private activeEditorKey: string | null = null;

  constructor(private readonly handlers: CocoTeammatesViewHandlers) {
    const head = el("div", "coco-teammate-heading");
    head.append(
      el("h3", "", t("Teammates")),
      button(t("Add teammate"), () => this.handlers.onAdd(), true),
    );
    this.rosterSection.append(head, this.rosterRowsEl);
  }

  private disposeDropdowns(): void {
    for (const dropdown of this.dropdowns) dropdown.dispose();
    this.dropdowns = [];
  }

  private closeActionMenu(): void {
    this.actionMenuCleanup?.();
  }

  private openActionMenu(
    member: CocoTeammate,
    anchor: HTMLButtonElement,
    row: HTMLElement,
    hasSession: boolean,
  ): void {
    const wasOpen = anchor.getAttribute("aria-expanded") === "true";
    this.closeActionMenu();
    if (wasOpen) return;

    const menu = el("div", "app-dropdown-menu coco-action-menu coco-teammate-action-menu");
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", t("More actions for {name}", { name: member.name }));

    const makeItem = (
      iconNode: typeof Pencil,
      label: string,
      onSelect: () => void,
      danger = false,
    ): HTMLButtonElement => cocoActionMenuItem(iconNode, label, () => {
      this.closeActionMenu();
      onSelect();
    }, danger);

    const items: HTMLButtonElement[] = [
      makeItem(Pencil, t("Edit teammate"), () => this.handlers.onEdit(member)),
    ];
    if (this.handlers.onToggleEnabled) {
      items.push(
        makeItem(
          member.enabled ? Pause : Play,
          member.enabled ? t("Pause assignments") : t("Resume assignments"),
          () => this.handlers.onToggleEnabled?.(member),
        ),
      );
    }
    if (hasSession && this.handlers.onOpenMember) {
      items.push(
        makeItem(MessageSquare, t("Open session"), () => this.handlers.onOpenMember?.(member)),
      );
    }
    const deleteItem = makeItem(Trash2, t("Delete teammate"), () => this.handlers.onDelete(member), true);
    const sep = el("div", "coco-action-menu-sep");
    sep.setAttribute("role", "separator");
    menu.append(...items, sep, deleteItem);
    row.classList.add("is-menu-open");
    this.actionMenuCleanup = mountCocoActionMenu(anchor, menu, () => {
      this.actionMenuCleanup = undefined;
      row.classList.remove("is-menu-open");
    });
  }

  destroy(): void {
    this.activeEditorKey = null;
    this.applyLoadedDocs = undefined;
    this.applyLoadedProviders = undefined;
    this.closeActionMenu();
    this.disposeDropdowns();
  }

  updateLoadedDocs(patch: CocoTeammateLoadedDocsPatch): void {
    this.applyLoadedDocs?.(patch);
  }

  updateProviders(
    providers: readonly CocoTeammateProviderOption[],
    loaded: boolean,
    defaultProviderId?: string,
  ): void {
    this.applyLoadedProviders?.(providers, loaded, defaultProviderId);
  }

  renderRoster(state: CocoTeammatesRosterState): void {
    this.activeEditorKey = null;
    this.applyLoadedDocs = undefined;
    this.applyLoadedProviders = undefined;
    this.closeActionMenu();
    this.disposeDropdowns();
    const providers = state.providers ?? [];
    const providersLoaded = state.providersLoaded ?? false;

    if (
      this.rosterSection.parentElement !== this.root ||
      this.mountedProfileCard !== state.profileCard
    ) {
      this.mountedProfileCard = state.profileCard;
      this.root.replaceChildren(
        ...(state.profileCard ? [state.profileCard, this.rosterSection] : [this.rosterSection]),
      );
    }

    reconcileKeyedChildren(this.rosterRowsEl, state.teammates, {
      key: (member) => member.id,
      signature: (member) => {
        const busy = state.busyIds.has(member.id);
        const target = state.targetSessionsByMemberId?.get(member.id);
        const customProvider = member.providerId
          ? providers.find(provider => provider.id === member.providerId)
          : undefined;
        return JSON.stringify([
          member.name,
          member.duty,
          member.enabled,
          member.avatar,
          member.providerId,
          member.turnTokenLimit,
          busy,
          target?.sessionId ?? "",
          target?.active ?? false,
          target?.workTitle ?? "",
          customProvider?.name ?? "",
          customProvider?.modelId ?? "",
          providersLoaded,
        ]);
      },
      create: (member) => {
        const row = el("div", "coco-teammate-row");
        this.populateTeammateRow(row, member, state, providers, providersLoaded);
        return row;
      },
      update: (row, member) => {
        this.populateTeammateRow(row, member, state, providers, providersLoaded);
      },
      empty: {
        key: "empty-teammates",
        create: () =>
          el(
            "p",
            "coco-muted coco-teammate-empty",
            t("No teammates yet. Add teammates with clear duties and CoCo will assign work automatically."),
          ),
      },
    });
  }

  private populateTeammateRow(
    row: HTMLElement,
    member: CocoTeammate,
    state: CocoTeammatesRosterState,
    providers: readonly CocoTeammateProviderOption[],
    providersLoaded: boolean,
  ): void {
    const busy = state.busyIds.has(member.id);
    const target = state.targetSessionsByMemberId?.get(member.id);
    const hasSession = Boolean(target?.sessionId);
    const paused = !busy && !member.enabled;
    row.className = `coco-teammate-row${busy ? " is-busy" : ""}${paused ? " is-paused" : ""}${hasSession ? " is-clickable" : ""}`;

    const mainBtn = el("button", `coco-teammate-main${hasSession ? " is-clickable" : ""}`);
    mainBtn.type = "button";
    if (hasSession) {
      mainBtn.title = t("Open {name}'s session", { name: member.name });
      mainBtn.onclick = () => this.handlers.onOpenMember?.(member);
    }

    const avatar = renderTeammateAvatar(member, "coco-teammate-avatar");
    const copy = el("div", "coco-teammate-copy");
    const titleRow = el("div", "coco-teammate-name-row");
    titleRow.append(el("strong", "", member.name));
    if (busy) {
      const badge = el("span", "coco-status executing coco-teammate-lock-badge");
      badge.append(createOutlineIcon(Lock, { size: 11 }), el("span", "", t("Executing")));
      titleRow.append(badge);
    } else if (!member.enabled) {
      titleRow.append(el("span", "coco-status", t("Assignments paused")));
    }
    if (target?.active) {
      const sessionBadge = el("span", "coco-teammate-session-pill");
      sessionBadge.append(
        createOutlineIcon(MessageSquare, { size: 11 }),
        el(
          "span",
          "",
          target.workTitle
            ? t("Active: {title}", { title: target.workTitle })
            : t("View session"),
        ),
      );
      titleRow.append(sessionBadge);
    }
    const statusMeta = busy
      ? t("Executing a task — editing is locked until it finishes")
      : member.enabled
        ? t("Accepts automatic assignments")
        : t("Assignments paused");
    const customProvider = member.providerId
      ? providers.find(provider => provider.id === member.providerId)
      : undefined;
    const modelMeta = member.providerId
      ? customProvider
        ? formatProviderLabel(customProvider)
        : providersLoaded
          ? t("Unavailable model")
          : undefined
      : undefined;
    const meta = modelMeta ? `${statusMeta} · ${modelMeta}` : statusMeta;
    const turnLimitMeta = member.turnTokenLimit
      ? t("{count} tokens per turn", { count: member.turnTokenLimit.toLocaleString("en-US") })
      : undefined;
    copy.append(
      titleRow,
      el("p", "coco-muted", member.duty),
      el("small", "coco-muted", [meta, turnLimitMeta].filter(Boolean).join(" · ")),
    );
    mainBtn.append(avatar, copy);

    const actions = el("div", "coco-teammate-row-actions");
    if (busy) {
      const lockBtn = el("button", "coco-teammate-lock-btn");
      lockBtn.type = "button";
      lockBtn.disabled = true;
      lockBtn.title = t("This teammate is currently executing a task and cannot be modified until it finishes.");
      lockBtn.setAttribute("aria-label", `${member.name} — ${t("Locked")}`);
      lockBtn.append(createOutlineIcon(Lock, { size: 12 }), el("span", "", t("Locked")));
      actions.append(lockBtn);
    } else {
      const editBtn = el("button", "coco-teammate-edit-btn");
      editBtn.type = "button";
      editBtn.setAttribute("aria-label", t("Edit {name}", { name: member.name }));
      editBtn.append(createOutlineIcon(Pencil, { size: 12 }), el("span", "", t("Edit")));
      editBtn.onclick = () => {
        this.closeActionMenu();
        this.handlers.onEdit(member);
      };
      const moreBtn = el("button", "coco-teammate-more-btn");
      moreBtn.type = "button";
      moreBtn.setAttribute("aria-haspopup", "menu");
      moreBtn.setAttribute("aria-expanded", "false");
      moreBtn.title = t("More actions");
      moreBtn.setAttribute("aria-label", t("More actions for {name}", { name: member.name }));
      moreBtn.append(createOutlineIcon(Ellipsis, { size: 14 }));
      moreBtn.onclick = () => this.openActionMenu(member, moreBtn, row, hasSession);
      actions.append(editBtn, moreBtn);
    }

    row.replaceChildren(mainBtn, actions);
  }

  renderEditor(state: CocoTeammateEditorState): void {
    const member = state.member;
    const editorKey = JSON.stringify([
      member?.id ?? "__new__",
      member?.name ?? "",
      member?.duty ?? "",
      member?.enabled ?? true,
      member?.providerId ?? "",
      member?.turnTokenLimit ?? null,
      member?.avatar?.hash ?? "",
      member?.presetAvatarId ?? "",
      state.error ?? "",
    ]);
    if (
      editorKey === this.activeEditorKey &&
      this.root.firstElementChild?.classList.contains("coco-teammate-form")
    ) {
      return;
    }
    this.activeEditorKey = editorKey;
    this.closeActionMenu();
    this.disposeDropdowns();
    const providers = state.providers ?? [];
    const providersLoaded = state.providersLoaded ?? false;
    const form = el("form", "coco-section coco-teammate-form");
    const errorEl = el("p", "coco-error", state.error ?? "");
    errorEl.setAttribute("role", "alert");
    errorEl.hidden = !state.error;

    const name = input(member?.name ?? "");
    name.required = true;
    name.maxLength = TEAMMATE_NAME_MAX_LEN;
    name.placeholder = t("e.g. Scope Reviewer");

    const duty = el("textarea");
    duty.required = true;
    duty.maxLength = TEAMMATE_DUTY_MAX_LEN;
    duty.rows = 5;
    duty.value = member?.duty ?? "";
    duty.placeholder = t("Describe what this teammate is good at and when CoCo should pick them.");

    const initialModelId = member?.providerId ?? "";
    const modelDropdown = new AppDropdown(
      buildModelOptions(
        initialModelId,
        providers,
        providersLoaded,
        state.defaultProviderId,
        t("Use CoCo default model"),
      ),
      initialModelId,
      { ariaLabel: t("Model") },
    );
    this.dropdowns.push(modelDropdown);
    let modelDirty = false;
    modelDropdown.addEventListener("change", () => {
      modelDirty = true;
    });
    this.applyLoadedProviders = (nextProviders, loaded, nextDefaultProviderId) => {
      const current = modelDropdown.value;
      modelDropdown.update(
        buildModelOptions(
          current,
          nextProviders,
          loaded,
          nextDefaultProviderId,
          t("Use CoCo default model"),
        ),
        current,
      );
    };

    const turnLimitInput = input(
      member?.turnTokenLimit !== undefined ? String(member.turnTokenLimit) : "",
      "number",
    );
    turnLimitInput.min = "1";
    turnLimitInput.max = String(TEAMMATE_TURN_TOKEN_LIMIT_MAX);
    turnLimitInput.step = "1";
    turnLimitInput.setAttribute("inputmode", "numeric");
    turnLimitInput.placeholder = t("Follow global limit");
    turnLimitInput.addEventListener("input", () => turnLimitInput.setCustomValidity(""));

    const enabled = input("", "checkbox");
    enabled.checked = member?.enabled ?? true;
    const enabledLabel = el("label", "coco-teammate-check");
    enabledLabel.append(enabled, t("Accept automatic assignments"));

    let avatarPreviewSrc = teammateAvatarUrl(member);
    let avatarChange: string | null | undefined = undefined;
    let presetChange: string | null | undefined = undefined;
    let selectedPresetId: string | undefined = member?.avatar?.path ? undefined : member?.presetAvatarId;
    let imageRequest = 0;

    const identity = el("div", "coco-teammate-identity");
    const avatarTrigger = el("button", "coco-avatar-trigger");
    avatarTrigger.type = "button";
    avatarTrigger.setAttribute("aria-label", t("Change avatar"));
    avatarTrigger.setAttribute("aria-haspopup", "dialog");
    avatarTrigger.setAttribute("aria-expanded", "false");
    const avatarChevron = el("span", "app-dropdown-chevron");
    avatarChevron.append(createOutlineIcon(ChevronDown, { size: 11 }));

    const avatarPicker = el("div", "app-dropdown-menu coco-avatar-picker");
    avatarPicker.setAttribute("role", "dialog");
    avatarPicker.setAttribute("aria-label", t("Choose avatar"));
    avatarPicker.popover = "auto";
    avatarTrigger.popoverTargetElement = avatarPicker;

    const fileInput = el("input", "visually-hidden");
    fileInput.type = "file";
    fileInput.accept = "image/png,image/jpeg,image/webp";
    fileInput.tabIndex = -1;
    fileInput.setAttribute("aria-label", t("Avatar image"));
    const avatarNotice = el("small", "coco-muted");
    avatarNotice.setAttribute("role", "status");
    avatarNotice.hidden = true;
    const setAvatarNotice = (message: string): void => {
      avatarNotice.textContent = message;
      avatarNotice.hidden = !message;
    };
    const closeAvatarPicker = (): void => {
      if (typeof avatarPicker.hidePopover !== "function" || !avatarPicker.matches(":popover-open")) return;
      avatarPicker.hidePopover();
      avatarTrigger.focus({ preventScroll: true });
    };

    const saveBtn = el("button", "coco-button primary", t("Save teammate"));
    saveBtn.type = "submit";

    const presetPicker = el("div", "coco-avatar-presets");
    presetPicker.setAttribute("role", "group");
    presetPicker.setAttribute("aria-label", t("Built-in avatars"));

    const chooseBtn = button(t("Choose image…"), () => fileInput.click());
    chooseBtn.className = "app-dropdown-option coco-avatar-picker-action";
    chooseBtn.prepend(createOutlineIcon(ImagePlus, { size: 14 }));
    const removeBtn = button(t("Remove image"), () => {
      imageRequest++;
      avatarPreviewSrc = undefined;
      selectedPresetId = undefined;
      avatarChange = null;
      presetChange = null;
      setAvatarNotice("");
      saveBtn.disabled = false;
      renderAvatarPreview();
      closeAvatarPicker();
    });
    removeBtn.className = "app-dropdown-option coco-avatar-picker-action";
    removeBtn.prepend(createOutlineIcon(Trash2, { size: 14 }));

    const presetButtons = BUILT_IN_AVATARS.map(({ id, label, src }) => {
      const option = el("button", "coco-avatar-preset");
      option.type = "button";
      option.dataset.avatarPreset = id;
      option.setAttribute("aria-label", t(label));
      option.title = t(label);
      const img = el("img");
      img.src = src;
      img.alt = "";
      img.draggable = false;
      option.append(img);
      option.onclick = () => {
        imageRequest++;
        selectedPresetId = id;
        avatarPreviewSrc = src;
        avatarChange = undefined;
        presetChange = id;
        setAvatarNotice("");
        saveBtn.disabled = false;
        renderAvatarPreview();
        closeAvatarPicker();
      };
      return option;
    });
    presetPicker.append(...presetButtons);
    const pickerActions = el("div", "coco-avatar-picker-actions");
    pickerActions.append(chooseBtn, removeBtn);
    avatarPicker.append(el("div", "coco-avatar-picker-title", t("Built-in avatars")), presetPicker, pickerActions);
    identity.append(avatarTrigger, field(t("Name"), name), avatarPicker, fileInput);

    avatarPicker.addEventListener("toggle", (event) => {
      const open = event.newState === "open";
      avatarTrigger.setAttribute("aria-expanded", String(open));
      if (open) {
        (presetButtons.find(option => option.dataset.avatarPreset === selectedPresetId) ?? presetButtons[0])?.focus();
      }
    });
    avatarTrigger.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowDown") return;
      event.preventDefault();
      avatarPicker.showPopover?.();
    });
    avatarPicker.addEventListener("focusout", (event) => {
      const next = event.relatedTarget;
      if (next instanceof Node && next !== avatarTrigger && next !== fileInput && !avatarPicker.contains(next)) {
        avatarPicker.hidePopover();
      }
    });
    presetPicker.addEventListener("keydown", (event) => {
      const offset = AVATAR_GRID_OFFSETS[event.key];
      if (offset === undefined) return;
      const index = presetButtons.findIndex(option => option === document.activeElement);
      if (index < 0) return;
      event.preventDefault();
      presetButtons[Math.max(0, Math.min(presetButtons.length - 1, index + offset))]?.focus();
    });

    const renderAvatarPreview = (): void => {
      avatarTrigger.replaceChildren(
        renderAvatarElement(
          name.value || member?.name || "",
          "coco-teammate-avatar coco-teammate-avatar-preview",
          avatarPreviewSrc,
          { builtIn: Boolean(selectedPresetId) },
        ),
        avatarChevron,
      );
      removeBtn.disabled = !avatarPreviewSrc;
      for (const option of presetButtons) {
        option.setAttribute("aria-pressed", String(option.dataset.avatarPreset === selectedPresetId));
      }
    };

    fileInput.onchange = async () => {
      const picked = fileInput.files?.[0];
      fileInput.value = "";
      if (!picked) return;
      const req = ++imageRequest;
      setAvatarNotice("");
      saveBtn.disabled = true;
      try {
        const dataUrl = await encodeAvatarWebpThumbnail(picked);
        if (req === imageRequest) {
          avatarPreviewSrc = dataUrl;
          selectedPresetId = undefined;
          avatarChange = dataUrl;
          presetChange = undefined;
        }
      } catch {
        if (req === imageRequest) {
          setAvatarNotice(t("Couldn't open this image. Choose a PNG, JPEG, or WebP file."));
        }
      } finally {
        if (req === imageRequest) {
          saveBtn.disabled = false;
          renderAvatarPreview();
          closeAvatarPicker();
        }
      }
    };

    name.addEventListener("input", () => {
      name.setCustomValidity("");
      renderAvatarPreview();
    });

    renderAvatarPreview();

    let defaultAgentPrompt = state.defaultAgentPrompt;
    const agentDetails = el("details", "coco-teammate-memory coco-teammate-agent");
    agentDetails.open = true;
    const agentSummary = el("summary", "", t("Agent instructions (AGENT.md)"));
    const agentArea = el("textarea");
    agentArea.rows = 10;
    agentArea.maxLength = TEAMMATE_AGENT_PROMPT_MAX_LEN;
    agentArea.value = state.agentPrompt;
    agentArea.disabled = state.agentPromptLoading;
    agentArea.placeholder = state.agentPromptLoading
      ? t("Loading instructions…")
      : t("System instructions for this teammate's execution turns (AGENT.md).");
    const agentCount = el("small", "coco-muted");
    let agentDirty = false;
    const syncAgentCount = (): void => {
      const len = agentArea.value.trim().length;
      agentCount.textContent = t("{count} / {max} chars", {
        count: len,
        max: TEAMMATE_AGENT_PROMPT_MAX_LEN,
      });
    };
    syncAgentCount();
    agentArea.addEventListener("input", () => {
      agentDirty = true;
      syncAgentCount();
    });
    const resetAgentBtn = button(t("Reset to default"), () => {
      if (!defaultAgentPrompt) return;
      agentArea.value = defaultAgentPrompt;
      agentDirty = true;
      syncAgentCount();
    });
    resetAgentBtn.disabled = state.agentPromptLoading || !defaultAgentPrompt;
    const agentFooter = el("div", "coco-teammate-memory-foot");
    agentFooter.append(agentCount, resetAgentBtn);
    agentDetails.append(
      agentSummary,
      el("p", "coco-muted", t("Defines how this teammate works during execution turns. Supports {{workspacePath}}.")),
      agentArea,
      agentFooter,
    );

    const memoryDetails = el("details", "coco-teammate-memory");
    const memorySummary = el("summary", "", t("Memory (MEMORY.md)"));
    const memoryArea = el("textarea");
    memoryArea.rows = 6;
    memoryArea.maxLength = TEAMMATE_MEMORY_HARD_CAP;
    memoryArea.value = state.memory;
    memoryArea.disabled = state.memoryLoading;
    memoryArea.placeholder = state.memoryLoading
      ? t("Loading memory…")
      : t("Role conventions, checklists, and learned pitfalls (optional).");
    const memoryCount = el("small", "coco-muted");
    let memoryDirty = false;
    const syncMemoryCount = (): void => {
      const len = memoryArea.value.trim().length;
      memoryCount.textContent = t("{count} / {soft} chars (hard limit {hard})", {
        count: len,
        soft: TEAMMATE_MEMORY_SOFT_CAP,
        hard: TEAMMATE_MEMORY_HARD_CAP,
      });
    };
    syncMemoryCount();
    memoryArea.addEventListener("input", () => {
      memoryDirty = true;
      syncMemoryCount();
    });
    const clearMemoryBtn = button(t("Clear memory"), () => {
      memoryArea.value = "";
      memoryDirty = true;
      syncMemoryCount();
    });
    clearMemoryBtn.disabled = state.memoryLoading;
    const memoryFooter = el("div", "coco-teammate-memory-foot");
    memoryFooter.append(memoryCount, clearMemoryBtn);
    memoryDetails.append(
      memorySummary,
      el("p", "coco-muted", t("Injected into this teammate's turns. Keep durable role habits here; store project context in PROJECT.md.")),
      memoryArea,
      memoryFooter,
    );

    this.applyLoadedDocs = (patch) => {
      if (patch.defaultAgentPrompt !== undefined) {
        defaultAgentPrompt = patch.defaultAgentPrompt;
      }
      if (patch.agentPromptLoading !== undefined) {
        agentArea.disabled = patch.agentPromptLoading;
        agentArea.placeholder = patch.agentPromptLoading
          ? t("Loading instructions…")
          : t("System instructions for this teammate's execution turns (AGENT.md).");
        resetAgentBtn.disabled = patch.agentPromptLoading || !defaultAgentPrompt;
      } else if (patch.defaultAgentPrompt !== undefined) {
        resetAgentBtn.disabled = agentArea.disabled || !defaultAgentPrompt;
      }
      if (patch.agentPrompt !== undefined && !agentDirty) {
        agentArea.value = patch.agentPrompt;
        syncAgentCount();
      }
      if (patch.memoryLoading !== undefined) {
        memoryArea.disabled = patch.memoryLoading;
        memoryArea.placeholder = patch.memoryLoading
          ? t("Loading memory…")
          : t("Role conventions, checklists, and learned pitfalls (optional).");
        clearMemoryBtn.disabled = patch.memoryLoading;
      }
      if (patch.memory !== undefined && !memoryDirty) {
        memoryArea.value = patch.memory;
        syncMemoryCount();
      }
    };

    const actions = el("div", "coco-actions");
    const cancelBtn = button(t("Cancel"), () => this.handlers.onCancel());
    actions.append(saveBtn, cancelBtn);

    form.append(
      el("h3", "", member ? t("Edit teammate") : t("Add teammate")),
      errorEl,
      identity,
      avatarNotice,
      field(
        t("Duties"),
        duty,
        t("CoCo uses these duties to assign tasks and hand over sessions."),
      ),
      field(
        t("Model"),
        modelDropdown.el,
        t("Leave on CoCo default to follow CoCo's default model setting."),
      ),
      field(
        t("Turn token limit"),
        turnLimitInput,
        t("Billable tokens allowed in one teammate turn. Leave empty to follow the global Max turn tokens (Setting → Agent)."),
      ),
      enabledLabel,
      agentDetails,
      memoryDetails,
      actions,
    );

    form.onsubmit = async (event) => {
      event.preventDefault();
      const cleanName = name.value.trim();
      const cleanDuty = duty.value.trim();
      if (saveBtn.disabled || !cleanName || !cleanDuty) return;
      const lower = cleanName.toLowerCase();
      const reservedName = (state.cocoName ?? "").trim() || COCO_CAPTAIN_NAME;
      if (lower === reservedName.toLowerCase()) {
        name.setCustomValidity(t("This teammate name is reserved for {name}.", { name: reservedName }));
        name.reportValidity();
        return;
      }
      if (state.existing.some(item => item.id !== member?.id && item.name.trim().toLowerCase() === lower)) {
        name.setCustomValidity(t("This teammate name is already in use."));
        name.reportValidity();
        return;
      }
      const rawTurnLimit = turnLimitInput.value.trim();
      let turnTokenLimit: number | null = null;
      if (rawTurnLimit) {
        const parsed = Math.floor(Number(rawTurnLimit));
        if (!Number.isFinite(parsed) || parsed < 1 || parsed > TEAMMATE_TURN_TOKEN_LIMIT_MAX) {
          turnLimitInput.setCustomValidity(
            t("Enter a turn token limit from 1 to {max}, or leave it empty to follow the global limit.", {
              max: TEAMMATE_TURN_TOKEN_LIMIT_MAX.toLocaleString("en-US"),
            }),
          );
          turnLimitInput.reportValidity();
          return;
        }
        turnTokenLimit = parsed;
      }
      saveBtn.disabled = true;
      cancelBtn.disabled = true;
      errorEl.hidden = true;
      try {
        await this.handlers.onSave({
          ...(member ? { id: member.id } : {}),
          name: cleanName,
          duty: cleanDuty,
          enabled: enabled.checked,
          ...(member
            ? (modelDirty ? { providerId: modelDropdown.value || null } : {})
            : (modelDropdown.value ? { providerId: modelDropdown.value } : {})),
          ...(turnTokenLimit ? { turnTokenLimit } : (member ? { turnTokenLimit: null } : {})),
          ...(avatarChange !== undefined ? { avatarDataUrl: avatarChange } : {}),
          ...(presetChange !== undefined ? { presetAvatarId: presetChange } : {}),
          ...(!memoryArea.disabled && (memoryDirty || (!member && memoryArea.value.trim())) ? { memory: memoryArea.value } : {}),
          ...(!agentArea.disabled && (agentDirty || (!member && agentArea.value.trim())) ? { agentPrompt: agentArea.value } : {}),
        });
      } catch (error) {
        errorEl.textContent = error instanceof Error ? error.message : String(error);
        errorEl.hidden = false;
        saveBtn.disabled = false;
        cancelBtn.disabled = false;
      }
    };

    if (this.root.firstElementChild !== form) {
      this.root.replaceChildren(form);
    }
    name.focus();
  }
}
