import { icon } from "./icons.js";
import { el } from "./render.js";
import { reconcileKeyedChildren } from "./reconcileKeyedChildren.js";
import { syncMenuScrim, mountPopoverMenu } from "./mobileNav.js";
import {
  COMPOSER_EFFORT_LEVELS,
  DEFAULT_EFFORT_LEVELS,
  isComposerReasoningEffort,
  type ComposerReasoningEffort,
  type ComposerWorkflowOption,
} from "./types.js";

export interface ComposerProviderOption {
  id: string;
  name: string;
  modelId: string;
  reasoningLevels?: readonly ComposerReasoningEffort[];
  reasoningDefaultLevel?: ComposerReasoningEffort;
  hideModelSubtitle?: boolean;
}

export interface ComposerControlsState {
  providerId: string | null;
  reasoningEffort: ComposerReasoningEffort;
  infinite: boolean;
  bypass: boolean;
  workflowId?: string | null;
}

export interface ComposerAttachmentItem {
  id: string;
  name: string;
  kind: string;
  uploading?: boolean;
  error?: string;
}

export interface ComposerToolbarHandlers {
  onPickFiles?: (files: File[], mode: "images" | "files") => void;
  onRemoveAttachment?: (id: string) => void;
  onPlusMenuOpen?: () => void;
  onPickWorkflow?: (workflowId: string | null) => void;
  onPickProvider?: (providerId: string) => void;
  onProviderMenuOpen?: () => void;
  onReasoningEffortSelect?: (level: ComposerReasoningEffort) => void;
  onToggleInfinite?: (next: boolean) => void;
  onToggleBypass?: (next: boolean) => void;
  onSend?: () => void;
  onStop?: () => void;
}

const menuIcons = {
  image: "image",
  attachments: "paperclip",
  safe: "shield",
  bypass: "shieldOff",
  effort: "zap",
  infinite: "infinity",
  workflow: "route",
} as const;

type ComposerMenuIcon = keyof typeof menuIcons;
type ComposerControlIcon = (
  name: "Plus" | "ChevronDown" | "FileText" | "X",
  size: number,
  color?: string,
) => string;

export interface ComposerToolbarConfig {
  providers: readonly ComposerProviderOption[];
  workflows?: readonly ComposerWorkflowOption[];
  state: ComposerControlsState;
  bypassAvailable: boolean;
  providerFallbackLabel?: string | null;
  providerSelectable?: boolean;
  renderMenuIcon?: (name: ComposerMenuIcon, size: number) => Node;
  renderMenuControlIcon?: (name: "Check" | "Lock", size: number) => string;
  renderControlIcon?: ComposerControlIcon;
}

export interface ComposerToolbar {
  root: HTMLElement;
  attachments: HTMLElement;
  workflowBanner: HTMLElement;
  sendWrap: HTMLElement;
  setState(patch: Partial<ComposerControlsState>): void;
  setItems(items: readonly ComposerAttachmentItem[]): void;
  setProviders(next: readonly ComposerProviderOption[]): void;
  setWorkflows(next: readonly ComposerWorkflowOption[]): void;
  setDisabled(disabled: boolean): void;
  setLocked(locked: boolean): void;
  setWorkflowsLocked(locked: boolean): void;
  setRunning(running: boolean): void;
  setStopMode(stop: boolean, opts?: { steer?: boolean }): void;
  setSendDisabled(disabled: boolean): void;
  isMenuOpen(): boolean;
}

function attachmentIcon(kind: string): string {
  return kind === "image" ? "image" : "file";
}

function menuChrome(extraClass: string): HTMLElement {
  return el("div", { class: `composer-menu ${extraClass}`, hidden: true });
}

export function buildComposerAction(onPress: () => void) {
  const button = el("button", { class: "composer-send-btn", type: "button", onclick: onPress });
  const root = el("div", { class: "composer-send-wrap" }, button);
  const setMode = (mode: "send" | "queue" | "stop" | "workflow") => {
    const stop = mode === "stop";
    const queue = mode === "queue";
    const workflow = mode === "workflow";
    const label = stop
      ? "Stop"
      : queue
        ? "Queue for after this turn"
        : workflow
          ? "Run workflow"
          : "Send";
    if (button.title === label) return;
    root.classList.toggle("is-running", stop);
    button.classList.toggle("is-stop", stop);
    button.classList.toggle("is-queue", queue);
    button.classList.toggle("is-workflow", workflow);
    button.setAttribute("aria-label", label);
    button.title = label;
    button.innerHTML = icon(
      stop ? "stop" : workflow ? "play" : "arrowUp",
      stop ? 12 : workflow ? 13 : 16,
    );
  };
  setMode("send");
  return { root, button, setMode };
}

export function buildComposerToolbar(
  config: ComposerToolbarConfig,
  handlers: ComposerToolbarHandlers,
): ComposerToolbar {
  const state: ComposerControlsState = { ...config.state };
  if (!isComposerReasoningEffort(state.reasoningEffort)) {
    (state as { reasoningEffort?: unknown }).reasoningEffort = "low";
  }
  let providers = [...config.providers];
  const allowWorkflows = config.workflows !== undefined;
  let workflows: ComposerWorkflowOption[] = [...(config.workflows ?? [])];
  let attachmentCount = 0;
  let disabled = false;
  let locked = false;
  let workflowsLocked = false;
  let running = false;
  let queueSubmit = false;
  let sendDisabled = false;
  let menuCloseTimers: number[] = [];
  const selectable = config.providerSelectable !== false;
  const menuIcon = (name: ComposerMenuIcon, size: number) =>
    config.renderMenuIcon?.(name, size) ?? icon(menuIcons[name], size);
  const menuControlIcon = config.renderMenuControlIcon;
  const controlIcon = config.renderControlIcon;

  const later = (fn: () => void, ms: number) => {
    const t = window.setTimeout(() => {
      menuCloseTimers = menuCloseTimers.filter((x) => x !== t);
      fn();
    }, ms);
    menuCloseTimers.push(t);
  };
  const cancelCloseTimers = () => {
    for (const t of menuCloseTimers) window.clearTimeout(t);
    menuCloseTimers = [];
  };

  const attachments = el("div", { class: "composer-attachments", "aria-label": "Attachments", hidden: true });
  const workflowBannerIcon = el(
    "span",
    { class: "composer-workflow-banner-icon", "aria-hidden": "true" },
    menuIcon("workflow", 16),
  );
  const workflowBannerName = el("span", { class: "composer-workflow-banner-name" });
  const workflowBannerClear = el("button", {
    class: "composer-workflow-banner-clear",
    type: "button",
    "aria-label": "Switch back to prompt",
    title: "Switch back to prompt",
    onclick: () => {
      if (disabled || !state.workflowId) return;
      state.workflowId = null;
      handlers.onPickWorkflow?.(null);
      applyState();
    },
  }, controlIcon?.("X", 13) ?? icon("x", 13)) as HTMLButtonElement;
  const workflowBanner = el(
    "div",
    { class: "composer-workflow-banner", role: "status", hidden: true },
    workflowBannerIcon,
    el(
      "span",
      { class: "composer-workflow-banner-copy" },
      workflowBannerName,
      el("span", { class: "composer-workflow-banner-sub" }, "Workflow · prompts built in"),
    ),
    workflowBannerClear,
  );

  const imageInput = el("input", { type: "file", multiple: "", accept: "image/png,image/jpeg,image/gif,image/webp,image/svg+xml", hidden: true }) as HTMLInputElement;
  const fileInput = el("input", { type: "file", multiple: "", hidden: true }) as HTMLInputElement;
  imageInput.addEventListener("change", () => {
    if (imageInput.files?.length) handlers.onPickFiles?.([...imageInput.files], "images");
    imageInput.value = "";
  });
  fileInput.addEventListener("change", () => {
    if (fileInput.files?.length) handlers.onPickFiles?.([...fileInput.files], "files");
    fileInput.value = "";
  });

  const plusMenu = menuChrome("composer-plus-menu");
  plusMenu.setAttribute("role", "menu");

  const menuItem = (label: string, leadingIcon: ComposerMenuIcon, extraCls = "") => {
    return el("button", {
      class: `composer-menu-item ${extraCls}`,
      type: "button",
      role: "menuitem",
    },
      el("span", { class: "composer-menu-item-leading", "aria-hidden": "true" }, menuIcon(leadingIcon, 16)),
      el("span", { class: "composer-menu-item-label" }, label),
      el("span", { class: "composer-menu-item-check", "aria-hidden": "true" }, menuControlIcon?.("Check", 14) ?? icon("check", 14)),
    ) as HTMLButtonElement;
  };

  const imageItem = menuItem("Image…", "image");
  imageItem.addEventListener("click", () => { setPlusOpen(false); imageInput.click(); });
  const attachItem = menuItem("Attachments…", "attachments");
  attachItem.addEventListener("click", () => { setPlusOpen(false); fileInput.click(); });

  const safeItem = menuItem("Safe mode", "safe", "is-safe-option");
  safeItem.setAttribute("role", "menuitemradio");
  safeItem.addEventListener("click", () => {
    if (safeItem.disabled) return;
    state.bypass = false;
    handlers.onToggleBypass?.(false);
    applyState();
  });
  const fullItem = menuItem("Bypass permissions", "bypass", "is-full-option");
  fullItem.setAttribute("role", "menuitemradio");
  fullItem.addEventListener("click", () => {
    if (fullItem.disabled) return;
    state.bypass = true;
    handlers.onToggleBypass?.(true);
    applyState();
  });

  const permGroup = el("div", { class: "composer-plus-menu-group", role: "group", "aria-label": "Permissions" },
    el("div", { class: "composer-plus-menu-label" }, "Permissions"),
    safeItem,
    fullItem,
  );
  permGroup.hidden = !config.bypassAvailable;

  const attachSep = el("div", { class: "composer-menu-separator" });
  const workflowsList = el("div", { class: "composer-workflow-menu-list" });
  const workflowsGroup = el(
    "div",
    { class: "composer-plus-menu-group", role: "group", "aria-label": "Workflows" },
    el("div", { class: "composer-plus-menu-label" }, "Workflows"),
    workflowsList,
  );
  const workflowsSep = el("div", { class: "composer-menu-separator" });

  plusMenu.append(imageItem, attachItem, attachSep, permGroup);
  if (allowWorkflows) {
    plusMenu.append(workflowsSep, workflowsGroup);
  }

  const activeWorkflow = (): ComposerWorkflowOption | null =>
    allowWorkflows && state.workflowId
      ? (workflows.find((wf) => wf.id === state.workflowId) ?? null)
      : null;

  const renderWorkflowMenu = () => {
    if (!allowWorkflows) return;
    const buildWorkflowItem = (wf: ComposerWorkflowOption): HTMLButtonElement => {
      const selected = wf.id === state.workflowId;
      const leading = el(
        "span",
        { class: "composer-menu-item-leading", "aria-hidden": "true" },
        menuIcon("workflow", 16),
      );
      if (wf.color) leading.style.color = wf.color;
      return el(
        "button",
        {
          class: `composer-menu-item composer-workflow-item${selected ? " is-selected" : ""}`,
          type: "button",
          role: "menuitemradio",
          "aria-checked": selected ? "true" : "false",
          ...(disabled || locked || workflowsLocked ? { disabled: "" } : {}),
          onclick: () => {
            if (disabled || locked || workflowsLocked) return;
            const nextId = state.workflowId === wf.id ? null : wf.id;
            state.workflowId = nextId;
            setPlusOpen(false);
            handlers.onPickWorkflow?.(nextId);
            applyState();
          },
        },
        leading,
        el("span", { class: "composer-menu-item-label" }, wf.name),
        el("span", { class: "composer-menu-item-check", "aria-hidden": "true" }, menuControlIcon?.("Check", 14) ?? icon("check", 14)),
      ) as HTMLButtonElement;
    };
    reconcileKeyedChildren(workflowsList, workflows, {
      key: (wf) => wf.id,
      signature: (wf) =>
        `${wf.name}:${wf.color ?? ""}:${wf.id === state.workflowId ? 1 : 0}:${disabled || locked || workflowsLocked ? 1 : 0}`,
      create: buildWorkflowItem,
      update: (node, wf) => {
        const btn = node as HTMLButtonElement;
        const selected = wf.id === state.workflowId;
        btn.classList.toggle("is-selected", selected);
        btn.setAttribute("aria-checked", selected ? "true" : "false");
        btn.disabled = disabled || locked || workflowsLocked;
        const label = btn.querySelector<HTMLElement>(".composer-menu-item-label");
        if (label) label.textContent = wf.name;
        const leading = btn.querySelector<HTMLElement>(".composer-menu-item-leading");
        if (leading) leading.style.color = wf.color ?? "";
      },
      empty: () => el("p", { class: "composer-provider-menu-empty" }, "No workflows"),
    });
  };

  const plusBtn = el("button", {
    class: "composer-round-btn composer-plus-btn",
    type: "button",
    "aria-label": "More options",
    "aria-haspopup": "menu",
    "aria-expanded": "false",
    title: "Attachments & permissions",
  }, controlIcon?.("Plus", 16) ?? icon("plus", 16)) as HTMLButtonElement;
  const plusWrap = el("div", { class: "composer-plus-wrap" }, plusBtn, plusMenu);

  const providerLabel = el("span", { class: "composer-provider-label" }, "Default");
  const effortChip = el("span", { class: "composer-provider-effort-chip", hidden: true, "aria-hidden": "true" }, "Max");
  const providerBtn = el("button", {
    class: "composer-provider-btn",
    type: "button",
    "aria-haspopup": "listbox",
    "aria-expanded": "false",
    title: "Chat LLM for this task",
  },
    providerLabel,
    effortChip,
    el("span", { class: "composer-provider-chevron", "aria-hidden": "true" }, controlIcon?.("ChevronDown", 14) ?? icon("chevronDown", 14)),
  ) as HTMLButtonElement;

  const makeSwitch = (cls: string, label: string, iconId: ComposerMenuIcon, onToggle: (next: boolean) => void) => {
    const sw = el("button", { class: "composer-switch", type: "button", role: "switch", "aria-checked": "false" },
      el("span", { class: "composer-switch-thumb" }),
    ) as HTMLButtonElement;
    sw.addEventListener("click", () => {
      if (sw.disabled) return;
      onToggle(sw.getAttribute("aria-checked") !== "true");
    });
    const row = el("div", { class: `composer-switch-row ${cls}` },
      el("span", { class: "composer-row-head" },
        el("span", { class: "composer-row-icon", "aria-hidden": "true" }, menuIcon(iconId, 14)),
        el("span", {}, label),
      ),
      sw,
    );
    return { sw, row };
  };

  const effortThumb = el("span", { class: "effort-seg-thumb", "aria-hidden": "true" });
  const effortSeg = el("div", { class: "effort-seg", role: "radiogroup", "aria-label": "Effort" }, effortThumb);
  let effortLevels: ComposerReasoningEffort[] = [...DEFAULT_EFFORT_LEVELS];
  const effortButtons: HTMLButtonElement[] = [];
  const levelMeta = (id: ComposerReasoningEffort) =>
    COMPOSER_EFFORT_LEVELS.find((level) => level.id === id) ??
    COMPOSER_EFFORT_LEVELS[0]!;
  const renderEffortLevels = () => {
    for (const btn of effortButtons) btn.remove();
    effortButtons.length = 0;
    effortSeg.style.setProperty("--effort-count", String(effortLevels.length));
    effortSeg.dataset.count = String(effortLevels.length);
    effortSeg.hidden = effortLevels.length < 2;
    for (const id of effortLevels) {
      const meta = levelMeta(id);
      const btn = el("button", {
        class: `effort-seg-item${id === "max" ? " is-max" : ""}`,
        type: "button",
        role: "radio",
        "aria-checked": "false",
        title: meta.name,
        ...(disabled || locked ? { disabled: "" } : {}),
      }, meta.short) as HTMLButtonElement;
      btn.addEventListener("click", (e: Event) => {
        e.stopPropagation();
        if (btn.disabled) return;
        state.reasoningEffort = id;
        handlers.onReasoningEffortSelect?.(id);
        applyState();
      });
      effortButtons.push(btn);
      effortSeg.append(btn);
    }
    measureEffortStopMin();
  };
  const measureEffortStopMin = () => {
    let widest = 0;
    for (const btn of effortButtons) {
      widest = Math.max(
        widest,
        effortTextExtent(btn, "600"),
        effortTextExtent(btn, "700"),
      );
    }
    effortSeg.style.setProperty("--effort-stop-min", `${Math.ceil(widest)}px`);
  };
  let effortMeasureCtx: CanvasRenderingContext2D | null = null;
  const effortTextExtent = (btn: HTMLElement, weight: string): number => {
    try {
      const style = getComputedStyle(btn);
      const size = parseFloat(style.fontSize);
      const padding =
        parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      const spacing = parseFloat(style.letterSpacing);
      const text = btn.textContent ?? "";
      if (!text || !Number.isFinite(size) || size <= 0 || !Number.isFinite(padding)) {
        return 0;
      }
      if (!effortMeasureCtx) {
        effortMeasureCtx = document.createElement("canvas").getContext("2d");
      }
      if (!effortMeasureCtx) return 0;
      effortMeasureCtx.font = `${weight} ${style.fontSize} ${style.fontFamily}`;
      const ink = effortMeasureCtx.measureText(text).width;
      const tracking = Number.isFinite(spacing) ? spacing * text.length : 0;
      return ink + tracking + padding;
    } catch {
      return 0;
    }
  };
  document.fonts?.ready?.then(() => measureEffortStopMin()).catch(() => {});
  document.fonts?.addEventListener?.("loadingdone", () => measureEffortStopMin());
  const activeProvider = () =>
    providers.find((provider) => provider.id === state.providerId) ?? providers[0];
  const syncEffortLevels = () => {
    const offered = activeProvider()?.reasoningLevels;
    effortLevels =
      offered !== undefined
        ? [...offered]
        : [...DEFAULT_EFFORT_LEVELS];
    renderEffortLevels();
    if (effortLevels.length > 0 && !effortLevels.includes(state.reasoningEffort)) {
      const def = activeProvider()?.reasoningDefaultLevel;
      state.reasoningEffort =
        def && effortLevels.includes(def) ? def : effortLevels[0]!;
    }
  };
  renderEffortLevels();
  const setSegLevel = (level: ComposerReasoningEffort) => {
    const index = effortLevels.findIndex((id) => id === level);
    const safe = index < 0 ? 1 : index;
    effortThumb.style.setProperty("--i", String(safe));
    effortSeg.classList.toggle("is-gold", level === "max");
    effortSeg.dataset.level = level;
    effortButtons.forEach((b, i) => b.setAttribute("aria-checked", i === safe ? "true" : "false"));
    paintStepper(safe);
  };

  const stepValue = el("span", { class: "effort-step-value" }, "LOW");
  const stepMinus = el("button", {
    class: "effort-step-btn effort-step-minus",
    type: "button",
    "aria-label": "Lower effort level",
  }, "−") as HTMLButtonElement;
  const stepPlus = el("button", {
    class: "effort-step-btn effort-step-plus",
    type: "button",
    "aria-label": "Raise effort level",
  }, "+") as HTMLButtonElement;
  const effortStepper = el("div", { class: "effort-stepper" }, stepMinus, stepValue, stepPlus);
  let paintedLevel: ComposerReasoningEffort | null = null;
  const paintStepper = (safe: number) => {
    const level = effortLevels[safe] ?? effortLevels[0] ?? "low";
    const meta = levelMeta(level);
    const lockedOut = disabled || locked;
    stepValue.textContent = meta.short;
    stepValue.classList.toggle("is-gold", level === "max");
    stepValue.classList.toggle("is-off", level === "off");
    stepValue.dataset.level = level;
    stepMinus.disabled = lockedOut || safe === 0;
    stepPlus.disabled = lockedOut || safe === effortLevels.length - 1;
    if (paintedLevel !== level) {
      paintedLevel = level;
      stepValue.classList.remove("is-bump");
      void stepValue.offsetWidth;
      stepValue.classList.add("is-bump");
    }
  };
  const stepBy = (delta: -1 | 1) => {
    const index = effortLevels.findIndex((id) => id === state.reasoningEffort);
    const safe = index < 0 ? 1 : index;
    const next = effortLevels[Math.max(0, Math.min(effortLevels.length - 1, safe + delta))];
    if (!next || next === state.reasoningEffort) return;
    state.reasoningEffort = next;
    handlers.onReasoningEffortSelect?.(next);
    applyState();
  };
  stepMinus.addEventListener("click", (e: Event) => {
    e.stopPropagation();
    if (!stepMinus.disabled) stepBy(-1);
  });
  stepPlus.addEventListener("click", (e: Event) => {
    e.stopPropagation();
    if (!stepPlus.disabled) stepBy(1);
  });

  const reasoningRow = el("div", { class: "composer-switch-row composer-reasoning-effort-row" },
    el("span", { class: "composer-row-head" },
      el("span", { class: "composer-row-icon", "aria-hidden": "true" }, menuIcon("effort", 14)),
      el("span", {}, "Effort"),
    ),
    effortSeg,
    effortStepper,
  );

  const infSwitch = makeSwitch("composer-infinite-row", "Infinite", "infinite", (next) => { state.infinite = next; handlers.onToggleInfinite?.(next); applyState(); });

  const providerList = el("div", { class: "composer-provider-menu-list", role: "listbox", "aria-label": "LLM providers" });
  const lockedHint = el("div", { class: "composer-provider-locked-hint", hidden: true, role: "status" },
    el("span", { class: "composer-row-icon", "aria-hidden": "true" }, menuControlIcon?.("Lock", 12) ?? icon("lock", 12)),
    el("span", {}, "Read-only while running"),
  );
  const providerMenu = menuChrome("composer-provider-menu");
  providerMenu.append(lockedHint, reasoningRow, infSwitch.row, providerList);
  const providerWrap = el("div", { class: "composer-provider-wrap" }, providerBtn, providerMenu);

  const renderMenuList = () => {
    reconcileKeyedChildren(providerList, providers, {
      key: (provider) => provider.id,
      signature: (provider) =>
        `${provider.name}:${provider.modelId}:${provider.id === state.providerId ? 1 : 0}:${disabled || locked ? 1 : 0}:${provider.hideModelSubtitle ? 1 : 0}`,
      create: (provider) => {
        const active = provider.id === state.providerId;
        const modelSub = el("span", {
          class: "composer-provider-item-model",
          ...(provider.hideModelSubtitle ? { hidden: "" } : {}),
        }, provider.modelId);
        return el("button", {
          class: `composer-provider-item${active ? " is-active" : ""}`,
          type: "button",
          role: "option",
          "aria-selected": active ? "true" : "false",
          ...((disabled || locked) ? { disabled: "" } : {}),
          onclick: (e: Event) => {
            e.stopPropagation();
            setProviderOpen(false);
            if (provider.id !== state.providerId) handlers.onPickProvider?.(provider.id);
          },
        },
          el("span", { class: "composer-provider-item-head" },
            el("span", { class: "composer-provider-item-name" }, provider.name),
          ),
          modelSub,
        );
      },
      update: (node, provider) => {
        const btn = node as HTMLButtonElement;
        const active = provider.id === state.providerId;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-selected", active ? "true" : "false");
        btn.disabled = disabled || locked;
        const nameEl = btn.querySelector<HTMLElement>(".composer-provider-item-name");
        if (nameEl) nameEl.textContent = provider.name;
        const modelEl = btn.querySelector<HTMLElement>(".composer-provider-item-model");
        if (modelEl) {
          modelEl.hidden = Boolean(provider.hideModelSubtitle);
          if (!provider.hideModelSubtitle) modelEl.textContent = provider.modelId;
        }
      },
      empty: () => el("p", { class: "composer-provider-menu-empty" }, "No providers configured."),
    });
  };

  const send = buildComposerAction(() => {
    if (send.button.disabled) return;
    if (running) handlers.onStop?.();
    else handlers.onSend?.();
  });
  const { button: sendBtn, root: sendWrap } = send;

  const setPlusOpen = (open: boolean) => {
    plusBtn.setAttribute("aria-expanded", open ? "true" : "false");
    plusBtn.classList.toggle("is-open", open);
    if (open) {
      cancelCloseTimers();
      mountPopoverMenu(plusMenu, plusWrap);
      plusMenu.hidden = false;
      void plusMenu.offsetWidth;
      plusMenu.classList.add("is-open");
      syncMenuScrim(true, () => setPlusOpen(false), plusMenu);
      handlers.onPlusMenuOpen?.();
    } else {
      plusMenu.classList.remove("is-open");
      syncMenuScrim(false, undefined, plusMenu);
      later(() => { plusMenu.hidden = true; }, 180);
    }
  };
  const setProviderOpen = (open: boolean) => {
    if (!selectable) return;
    providerBtn.setAttribute("aria-expanded", open ? "true" : "false");
    providerBtn.classList.toggle("is-open", open);
    if (open) {
      cancelCloseTimers();
      mountPopoverMenu(providerMenu, providerWrap);
      providerMenu.hidden = false;
      void providerMenu.offsetWidth;
      providerMenu.classList.add("is-open");
      syncMenuScrim(true, () => setProviderOpen(false), providerMenu);
      handlers.onProviderMenuOpen?.();
    } else {
      providerMenu.classList.remove("is-open");
      syncMenuScrim(false, undefined, providerMenu);
      later(() => { providerMenu.hidden = true; }, 180);
    }
  };

  plusBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (plusBtn.disabled) return;
    const open = !plusBtn.classList.contains("is-open");
    setProviderOpen(false);
    setPlusOpen(open);
  });
  providerBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (providerBtn.classList.contains("is-static") || providerBtn.disabled) return;
    const open = !providerBtn.classList.contains("is-open");
    setPlusOpen(false);
    setProviderOpen(open);
  });
  const onDocClick = () => {
    if (!plusWrap.isConnected && !providerWrap.isConnected) {
      document.removeEventListener("click", onDocClick);
      return;
    }
    setPlusOpen(false);
    setProviderOpen(false);
  };
  document.addEventListener("click", onDocClick);
  plusMenu.addEventListener("click", (e) => e.stopPropagation());
  providerMenu.addEventListener("click", (e) => e.stopPropagation());

  const root = el("div", { class: "composer-controls" },
    imageInput,
    fileInput,
    el("div", { class: "composer-controls-left" }, plusWrap),
    el("div", { class: "composer-controls-right" }, providerWrap, sendWrap),
  );

  const syncProviderPill = () => {
    const provider = providers.find((p) => p.id === state.providerId) ?? null;
    if (provider) {
      providerLabel.textContent = provider.name;
      providerBtn.title = provider.hideModelSubtitle
        ? provider.name
        : `${provider.name} · ${provider.modelId}`;
    } else {
      providerLabel.textContent = config.providerFallbackLabel ?? "Default";
      providerBtn.title = "Chat LLM for this task";
    }
    const showChip = !!provider && effortLevels.length > 1;
    effortChip.hidden = !showChip;
    if (showChip) {
      effortChip.textContent = state.reasoningEffort.toUpperCase();
      effortChip.classList.toggle("is-max", state.reasoningEffort === "max");
      effortChip.classList.toggle("is-off", state.reasoningEffort === "off");
      effortChip.dataset.level = state.reasoningEffort;
    }
    providerBtn.classList.toggle("has-effort", showChip);
    providerBtn.classList.toggle("is-static", !selectable || providers.length === 0);
    renderMenuList();
  };

  const syncActionMode = () => {
    const selectedWf = activeWorkflow();
    send.setMode(running ? "stop" : queueSubmit ? "queue" : selectedWf ? "workflow" : "send");
  };

  const applyState = () => {
    reasoningRow.hidden = effortLevels.length < 2;
    setSegLevel(state.reasoningEffort);
    sendWrap.classList.toggle("is-infinite", state.infinite);
    infSwitch.sw.classList.toggle("is-on", state.infinite);
    infSwitch.sw.setAttribute("aria-checked", state.infinite ? "true" : "false");
    safeItem.classList.toggle("is-selected", !state.bypass);
    safeItem.setAttribute("aria-checked", state.bypass ? "false" : "true");
    fullItem.classList.toggle("is-selected", state.bypass);
    fullItem.setAttribute("aria-checked", state.bypass ? "true" : "false");
    const selectedWf = activeWorkflow();
    const hasWorkflow = Boolean(selectedWf);
    imageItem.hidden = hasWorkflow;
    attachItem.hidden = hasWorkflow;
    attachSep.hidden = hasWorkflow || !config.bypassAvailable;
    const showWorkflows = allowWorkflows && !locked && !workflowsLocked;
    if (allowWorkflows) {
      workflowsGroup.hidden = !showWorkflows;
      workflowsSep.hidden = !showWorkflows || (hasWorkflow && !config.bypassAvailable);
    }
    attachments.hidden = hasWorkflow || attachmentCount === 0;
    workflowBanner.hidden = !selectedWf;
    if (selectedWf) {
      workflowBannerName.textContent = selectedWf.name;
      if (selectedWf.color) {
        workflowBanner.style.setProperty("--wf-color", selectedWf.color);
      } else {
        workflowBanner.style.removeProperty("--wf-color");
      }
    }
    plusBtn.title = showWorkflows
      ? hasWorkflow
        ? "Workflows & permissions"
        : "Attachments, workflows & permissions"
      : "Attachments & permissions";
    renderWorkflowMenu();
    syncActionMode();
    syncProviderPill();
  };
  syncEffortLevels();
  applyState();

  const sessionControls = (): HTMLButtonElement[] => [...effortButtons, stepMinus, stepPlus, infSwitch.sw];

  const applyDisabled = () => {
    const wfDisabled = disabled || locked || workflowsLocked;
    for (const btn of [plusBtn, imageItem, attachItem, safeItem, fullItem, workflowBannerClear]) btn.disabled = disabled;
    for (const btn of workflowsList.querySelectorAll("button")) btn.disabled = wfDisabled;
    providerBtn.disabled = disabled;
    for (const btn of sessionControls()) btn.disabled = disabled || locked;
    const index = effortLevels.findIndex((id) => id === state.reasoningEffort);
    const safe = index < 0 ? 1 : index;
    stepMinus.disabled = disabled || locked || safe === 0;
    stepPlus.disabled = disabled || locked || safe === effortLevels.length - 1;
    for (const btn of providerList.querySelectorAll("button")) btn.disabled = disabled || locked;
    sendBtn.disabled = disabled || (running || queueSubmit ? false : sendDisabled);
    root.classList.toggle("is-disabled", disabled);
  };

  const setStopModeFn = (stop: boolean, opts?: { steer?: boolean }) => {
    running = stop;
    queueSubmit = !stop && opts?.steer === true;
    syncActionMode();
    applyDisabled();
  };

  return {
    root,
    attachments,
    workflowBanner,
    sendWrap,
    setState(patch: Partial<ComposerControlsState>) {
      const providerChanged =
        patch.providerId !== undefined && patch.providerId !== state.providerId;
      Object.assign(state, patch);
      if (providerChanged) syncEffortLevels();
      applyState();
    },
    setProviders(next: readonly ComposerProviderOption[]) {
      providers = [...next];
      syncEffortLevels();
      reasoningRow.hidden = effortLevels.length < 2;
      renderMenuList();
      syncProviderPill();
      applyDisabled();
    },
    setWorkflows(next: readonly ComposerWorkflowOption[]) {
      workflows = [...next];
      if (state.workflowId && !workflows.some((wf) => wf.id === state.workflowId)) {
        state.workflowId = null;
      }
      applyState();
      applyDisabled();
    },
    setItems(items: readonly ComposerAttachmentItem[]) {
      attachmentCount = items.length;
      attachments.hidden = Boolean(activeWorkflow()) || items.length === 0;
      const buildChip = (item: ComposerAttachmentItem): HTMLElement => {
        const chipIcon = controlIcon && (item.kind === "image"
          ? config.renderMenuIcon?.("image", 12)
          : controlIcon("FileText", 12));
        return el("div", {
          class: `composer-attachment-chip${item.uploading ? " is-uploading" : ""}${item.error ? " is-error" : ""}`,
          title: item.error ?? item.name,
        },
          el("span", { class: "composer-attachment-chip-icon", "aria-hidden": "true" }, chipIcon ?? icon(attachmentIcon(item.kind), 12)),
          el("span", { class: "composer-attachment-chip-name" }, item.name),
          item.uploading
            ? el("span", { class: "composer-attachment-chip-spinner", "aria-hidden": "true" })
            : null,
          el("button", {
            class: "composer-attachment-chip-remove",
            type: "button",
            title: item.error ? "Dismiss" : `Remove ${item.name}`,
            "aria-label": item.error ? "Dismiss" : `Remove ${item.name}`,
            onclick: () => {
              handlers.onRemoveAttachment?.(item.id);
            },
          }, controlIcon?.("X", 12, "var(--danger)") ?? icon("x", 12)),
        );
      };
      reconcileKeyedChildren(attachments, items, {
        key: (item) => item.id,
        signature: (item) => `${item.kind}:${item.name}:${item.uploading ? 1 : 0}:${item.error ?? ""}`,
        create: buildChip,
        update: (node, item) => {
          const next = buildChip(item);
          node.className = next.className;
          (node as HTMLElement).title = next.title;
          node.replaceChildren(...Array.from(next.childNodes));
        },
      });
    },
    setDisabled(next: boolean) {
      disabled = next;
      if (next) {
        setPlusOpen(false);
        setProviderOpen(false);
      }
      applyDisabled();
    },
    setLocked(next: boolean) {
      locked = next;
      if (next) setProviderOpen(false);
      providerMenu.classList.toggle("is-locked", next);
      lockedHint.hidden = !next;
      if (allowWorkflows) applyState();
      applyDisabled();
    },
    setWorkflowsLocked(next: boolean) {
      workflowsLocked = next;
      if (allowWorkflows) applyState();
      applyDisabled();
    },
    setRunning(next: boolean) {
      setStopModeFn(next);
    },
    setStopMode: setStopModeFn,
    setSendDisabled(next: boolean) {
      sendDisabled = next;
      applyDisabled();
    },
    isMenuOpen() {
      return (
        plusMenu.classList.contains("is-open") ||
        providerMenu.classList.contains("is-open")
      );
    },
  };
}
