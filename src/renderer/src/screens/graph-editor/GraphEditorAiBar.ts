import { ArrowUp, ChevronDown, Square } from "lucide";
import "../../ui/taskComposer/task-composer.css";
import { ComposerSendButtonView } from "../../ui/taskComposer/ComposerSendButtonView.js";
import { createComposerMenuIcon } from "../../ui/taskComposer/composerMenuIcons.js";
import { createBrandIcon, matchModelBrand } from "../../ui/modelBrand.js";
import {
  bindDraggableTitle,
  type DraggableTitleHandle,
} from "../../ui/draggableTitle.js";
import { createLucideIcon } from "../../ui/originalIcons.js";
import { reconcileKeyedChildren } from "../../ui/reconcileKeyedChildren.js";
import {
  getProvidersState,
  subscribeProviders,
  type ProviderSummary,
  type ProvidersState,
} from "../../state/activeProviderState.js";
import { t } from "../../../../i18n/t.js";

const HEALTH_INTERVAL_MS = 60_000;
const GLOW_FADE_MS = 760;
const DEFAULT_WIDTH_PX = 460;
const EDGE_MARGIN_PX = 16;
const STACK_GAP_PX = 12;
const DRAG_IGNORE_SELECTOR = "button, a, input, select, textarea, [data-no-drag]";

export type GraphEditorAiBarDragHandleOptions = {
  dragTitle: DraggableTitleHandle;
  activeClassEl?: HTMLElement;
  ignoreSelector?: string;
};

type ActiveDragState = {
  pointerId: number;
  startX: number;
  startY: number;
  startLeft: number;
  startBottom: number;
  handle: HTMLElement;
  activeClassEl: HTMLElement;
  dragTitle: DraggableTitleHandle;
};

export type GraphEditorAiBarOptions = {
  onSubmit: (prompt: string) => void;
  onStop: () => void;
};

export class GraphEditorAiBar {
  readonly root: HTMLElement;
  private readonly stack: HTMLElement;
  private readonly frame: HTMLElement;
  private readonly bar: HTMLElement;
  private readonly dragSurface: HTMLElement;
  private readonly dragTitle: DraggableTitleHandle;
  private readonly inputRow: HTMLElement;
  private readonly input: HTMLTextAreaElement;
  private readonly runningRow: HTMLElement;
  private readonly runningStatus: HTMLElement;
  private readonly runningMeta: HTMLElement;
  private readonly providerWrap: HTMLElement;
  private readonly providerBtn: HTMLButtonElement;
  private readonly healthDot: HTMLElement;
  private readonly providerBrandSlot: HTMLElement;
  private readonly providerLabel: HTMLElement;
  private readonly providerMenu: HTMLElement;
  private readonly providerMenuList: HTMLElement;
  private readonly sendControl: ComposerSendButtonView;

  private providers: ProviderSummary[] = [];
  private selectedProviderId = "";
  private readonly healthByProvider = new Map<string, boolean>();
  private healthProbeSeq = 0;
  private providerMenuOpen = false;

  private targetNodeId: string | null = null;
  private position: { left: number; bottom: number } | null = null;
  private dragState: ActiveDragState | null = null;
  private readonly dragHandleDisposers = new Set<() => void>();
  private running = false;
  private awaitingInput = false;
  private glowWasRunning = false;
  private elapsedSec = 0;
  private elapsedTimer: ReturnType<typeof setInterval> | null = null;
  private healthTimer: ReturnType<typeof setInterval> | null = null;
  private glowFadeTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly unsubProviders: () => void;
  private readonly onOutsidePointerDown: (ev: PointerEvent) => void;
  private readonly onWindowResize: () => void;
  private destroyed = false;

  constructor(private readonly options: GraphEditorAiBarOptions) {
    this.root = document.createElement("div");
    this.root.className = "graph-ai-dock";

    const stack = document.createElement("div");
    stack.className = "graph-ai-stack";
    this.stack = stack;

    this.frame = document.createElement("div");
    this.frame.className = "graph-ai-frame";

    const glow = document.createElement("div");
    glow.className = "graph-ai-glow";
    glow.setAttribute("aria-hidden", "true");
    const glowNear = document.createElement("span");
    glowNear.className = "graph-ai-glow-layer is-near";
    const glowFar = document.createElement("span");
    glowFar.className = "graph-ai-glow-layer is-far";
    glow.append(glowNear, glowFar);

    this.bar = document.createElement("div");
    this.bar.className = "graph-ai-bar";

    this.dragSurface = document.createElement("div");
    this.dragSurface.className = "graph-ai-drag-surface";
    this.dragSurface.setAttribute("aria-hidden", "true");

    // Idle input row
    this.inputRow = document.createElement("div");
    this.inputRow.className = "graph-ai-row";

    const leadingInputIcon = document.createElement("span");
    leadingInputIcon.className = "graph-ai-leading";
    leadingInputIcon.setAttribute("aria-hidden", "true");
    leadingInputIcon.append(createComposerMenuIcon("workflow", 19));

    this.input = document.createElement("textarea");
    this.input.className = "graph-ai-input";
    this.input.rows = 1;
    this.input.placeholder = t("Describe changes to this graph…");
    this.input.setAttribute("aria-label", t("Describe changes to this graph"));
    this.input.addEventListener("input", () => this.syncSendState());
    this.input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
        ev.preventDefault();
        this.submitCurrent();
      } else if (ev.key === "Escape" && this.providerMenuOpen) {
        ev.preventDefault();
        ev.stopPropagation();
        this.setProviderMenuOpen(false);
      }
    });

    // Provider picker reusing composer listbox styling tuned for flat glass island
    this.providerWrap = document.createElement("div");
    this.providerWrap.className = "composer-provider-wrap";

    this.providerBtn = document.createElement("button");
    this.providerBtn.type = "button";
    this.providerBtn.className = "composer-provider-btn is-ok";
    this.providerBtn.setAttribute("aria-haspopup", "listbox");
    this.providerBtn.setAttribute("aria-expanded", "false");
    this.providerBtn.setAttribute("aria-label", t("Select model"));

    this.healthDot = document.createElement("span");
    this.healthDot.className = "composer-provider-health";
    this.healthDot.hidden = true;

    this.providerBrandSlot = document.createElement("span");
    this.providerBrandSlot.className = "composer-provider-btn-brand";

    this.providerLabel = document.createElement("span");
    this.providerLabel.className = "composer-provider-label";

    this.providerBtn.append(
      this.healthDot,
      this.providerBrandSlot,
      this.providerLabel,
      createLucideIcon(ChevronDown, { size: 13 }),
    );
    this.providerBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (this.running || this.providers.length === 0) return;
      this.setProviderMenuOpen(!this.providerMenuOpen);
    });

    this.providerMenu = document.createElement("div");
    this.providerMenu.className = "composer-provider-menu";
    this.providerMenu.dataset.noDrag = "true";
    this.providerMenu.hidden = true;

    this.providerMenuList = document.createElement("div");
    this.providerMenuList.className = "composer-provider-menu-list";
    this.providerMenuList.setAttribute("role", "listbox");
    this.providerMenu.append(this.providerMenuList);
    this.providerWrap.append(this.providerBtn, this.providerMenu);

    this.sendControl = new ComposerSendButtonView({ showContextUsage: false });
    this.sendControl.button.setAttribute("aria-label", t("Send"));
    this.sendControl.button.disabled = true;
    this.sendControl.button.append(createLucideIcon(ArrowUp, { size: 15 }));
    this.sendControl.button.addEventListener("click", () => this.submitCurrent());

    const controls = document.createElement("div");
    controls.className = "graph-ai-controls";
    controls.append(this.providerWrap, this.sendControl.root);
    this.inputRow.append(leadingInputIcon, this.input, controls);

    // Running status row
    this.runningRow = document.createElement("div");
    this.runningRow.className = "graph-ai-row is-running-row";
    this.runningRow.hidden = true;

    const leadingRunningIcon = document.createElement("span");
    leadingRunningIcon.className = "graph-ai-leading";
    leadingRunningIcon.setAttribute("aria-hidden", "true");
    leadingRunningIcon.append(createComposerMenuIcon("workflow", 19));

    const runningCopy = document.createElement("div");
    runningCopy.className = "graph-ai-running-copy";

    this.runningStatus = document.createElement("span");
    this.runningStatus.className = "graph-ai-running-status";

    this.runningMeta = document.createElement("span");
    this.runningMeta.className = "graph-ai-running-meta";
    runningCopy.append(this.runningStatus, this.runningMeta);

    const stopControl = new ComposerSendButtonView({ showContextUsage: false });
    stopControl.setRunning(true);
    stopControl.setStop(true);
    stopControl.button.disabled = false;
    stopControl.button.setAttribute("aria-label", t("Stop"));
    stopControl.button.append(createLucideIcon(Square, { size: 10 }));
    stopControl.button.addEventListener("click", () => this.options.onStop());

    const runningControls = document.createElement("div");
    runningControls.className = "graph-ai-controls";
    runningControls.append(stopControl.root);
    this.runningRow.append(leadingRunningIcon, runningCopy, runningControls);

    this.bar.append(this.dragSurface, this.inputRow, this.runningRow);
    this.dragTitle = bindDraggableTitle(this.dragSurface, {
      eventTarget: this.bar,
      edgePadding: 6,
    });
    this.bindDragHandle(this.bar, {
      dragTitle: this.dragTitle,
      ignoreSelector: DRAG_IGNORE_SELECTOR,
    });
    this.frame.append(glow, this.bar);
    stack.append(this.frame);
    this.root.append(stack);

    this.onWindowResize = () => {
      if (!this.root.hidden) {
        this.applyPosition();
      }
    };
    window.addEventListener("resize", this.onWindowResize);

    this.onOutsidePointerDown = (ev: PointerEvent) => {
      if (!this.providerMenuOpen) return;
      const target = ev.target as Node | null;
      if (target && this.providerWrap.contains(target)) return;
      this.setProviderMenuOpen(false);
    };
    document.addEventListener("pointerdown", this.onOutsidePointerDown);

    this.applyProvidersState(getProvidersState());
    void this.probeHealth();
    this.unsubProviders = subscribeProviders((state) => {
      this.applyProvidersState(state);
      void this.probeHealth();
    });
    this.healthTimer = setInterval(() => {
      if (!this.destroyed && !this.root.hidden) {
        void this.probeHealth();
      }
    }, HEALTH_INTERVAL_MS);
  }

  getDockStackElement(): HTMLElement {
    return this.stack;
  }

  attachPanel(panel: HTMLElement): void {
    this.stack.insertBefore(panel, this.frame);
    this.syncDockedPosition();
  }

  syncDockedPosition(): void {
    if (this.destroyed || this.root.hidden) return;
    if (this.dragState && this.dragState.handle.closest("[hidden]")) {
      this.clearDragState();
    }
    this.applyPosition();
  }

  bindDragHandle(
    handle: HTMLElement,
    options: GraphEditorAiBarDragHandleOptions,
  ): () => void {
    const activeClassEl = options.activeClassEl ?? handle;
    const onPointerDown = (ev: PointerEvent) => {
      if (ev.button !== 0 || this.dragState) return;
      if (
        options.ignoreSelector &&
        ev.target instanceof Element &&
        ev.target.closest(options.ignoreSelector)
      ) {
        return;
      }
      const host = this.root.parentElement;
      if (!host) return;
      ev.preventDefault();
      if (this.providerMenuOpen) {
        this.setProviderMenuOpen(false);
      }
      const hostRect = host.getBoundingClientRect();
      const stackRect = this.stack.getBoundingClientRect();
      this.position = {
        left: stackRect.left - hostRect.left,
        bottom: hostRect.bottom - stackRect.bottom,
      };
      this.applyPosition();
      this.root.classList.add("is-dragging");
      activeClassEl.classList.add("is-dragging");
      options.dragTitle.setDragging(true, {
        clientX: ev.clientX,
        clientY: ev.clientY,
        target: ev.target,
      });
      handle.setPointerCapture?.(ev.pointerId);
      this.dragState = {
        pointerId: ev.pointerId,
        startX: ev.clientX,
        startY: ev.clientY,
        startLeft: this.position.left,
        startBottom: this.position.bottom,
        handle,
        activeClassEl,
        dragTitle: options.dragTitle,
      };
    };

    const onPointerMove = (ev: PointerEvent) => {
      const drag = this.dragState;
      if (!drag || drag.handle !== handle || drag.pointerId !== ev.pointerId) return;
      this.position = {
        left: drag.startLeft + (ev.clientX - drag.startX),
        bottom: drag.startBottom - (ev.clientY - drag.startY),
      };
      this.applyPosition();
    };

    const endDrag = (ev: PointerEvent) => {
      const drag = this.dragState;
      if (!drag || drag.handle !== handle || drag.pointerId !== ev.pointerId) return;
      this.clearDragState({
        clientX: ev.clientX,
        clientY: ev.clientY,
        target: ev.target,
      });
    };

    handle.addEventListener("pointerdown", onPointerDown);
    handle.addEventListener("pointermove", onPointerMove);
    handle.addEventListener("pointerup", endDrag);
    handle.addEventListener("pointercancel", endDrag);
    handle.addEventListener("lostpointercapture", endDrag);

    const dispose = () => {
      if (this.dragState?.handle === handle) {
        this.clearDragState();
      }
      handle.removeEventListener("pointerdown", onPointerDown);
      handle.removeEventListener("pointermove", onPointerMove);
      handle.removeEventListener("pointerup", endDrag);
      handle.removeEventListener("pointercancel", endDrag);
      handle.removeEventListener("lostpointercapture", endDrag);
      this.dragHandleDisposers.delete(dispose);
    };
    this.dragHandleDisposers.add(dispose);
    return dispose;
  }

  setVisible(visible: boolean): void {
    this.root.hidden = !visible;
    if (!visible) {
      this.clearDragState();
      if (this.providerMenuOpen) {
        this.setProviderMenuOpen(false);
      }
      return;
    }
    this.dragTitle.syncSafeBand();
    this.applyPosition();
  }

  setAccentColor(color: string | null | undefined): void {
    const trimmed = typeof color === "string" ? color.trim() : "";
    if (trimmed) {
      this.bar.style.setProperty("--graph-ai-accent", trimmed);
    } else {
      this.bar.style.removeProperty("--graph-ai-accent");
    }
  }

  setTargetNode(nodeId: string | null): void {
    this.targetNodeId = nodeId;
    if (this.running) {
      this.syncRunningCopy();
    }
  }

  getTargetNodeId(): string | null {
    return this.targetNodeId;
  }

  getSelectedProviderId(): string {
    return this.activeProvider()?.id ?? this.selectedProviderId;
  }

  setPrompt(text: string, focus = false): void {
    this.input.value = text;
    this.syncSendState();
    if (focus && !this.running) {
      this.input.focus();
      const end = this.input.value.length;
      this.input.setSelectionRange(end, end);
    }
  }

  setAwaitingInput(awaiting: boolean): void {
    const next = this.running && awaiting;
    if (this.awaitingInput === next) return;
    this.awaitingInput = next;
    this.frame.classList.toggle("is-awaiting-ask", next);
    if (this.running) {
      this.syncRunningCopy();
    }
  }

  setRunning(running: boolean, immediate = false): void {
    this.running = running;
    if (!running) {
      this.awaitingInput = false;
      this.frame.classList.remove("is-awaiting-ask");
    }
    this.bar.classList.toggle("is-running", running);
    this.inputRow.hidden = running;
    this.runningRow.hidden = !running;
    if (running && this.providerMenuOpen) {
      this.setProviderMenuOpen(false);
    }
    if (this.elapsedTimer) {
      clearInterval(this.elapsedTimer);
      this.elapsedTimer = null;
    }
    if (running) {
      this.elapsedSec = 0;
      this.syncRunningCopy();
      this.elapsedTimer = setInterval(() => {
        this.elapsedSec += 1;
        this.syncRunningCopy();
      }, 1000);
    }
    this.syncGlow(running, immediate);
    this.syncSendState();
  }

  escape(): boolean {
    if (!this.providerMenuOpen) return false;
    this.setProviderMenuOpen(false);
    return true;
  }

  destroy(): void {
    this.destroyed = true;
    for (const dispose of [...this.dragHandleDisposers]) {
      dispose();
    }
    this.dragTitle.destroy();
    this.unsubProviders();
    document.removeEventListener("pointerdown", this.onOutsidePointerDown);
    window.removeEventListener("resize", this.onWindowResize);
    if (this.elapsedTimer) {
      clearInterval(this.elapsedTimer);
      this.elapsedTimer = null;
    }
    if (this.healthTimer) {
      clearInterval(this.healthTimer);
      this.healthTimer = null;
    }
    if (this.glowFadeTimer) {
      clearTimeout(this.glowFadeTimer);
      this.glowFadeTimer = null;
    }
    this.root.remove();
  }

  private submitCurrent(): void {
    if (this.running) return;
    const text = this.input.value.trim();
    if (!text) return;
    this.setProviderMenuOpen(false);
    this.options.onSubmit(text);
  }

  private activeProvider(): ProviderSummary | undefined {
    return (
      this.providers.find((p) => p.id === this.selectedProviderId) ??
      this.providers[0]
    );
  }

  private applyProvidersState(state: ProvidersState): void {
    this.providers = state.providers;
    if (
      !this.selectedProviderId ||
      !this.providers.some((p) => p.id === this.selectedProviderId)
    ) {
      this.selectedProviderId = state.providers.some(
        (p) => p.id === state.activeProviderId,
      )
        ? state.activeProviderId
        : (state.providers[0]?.id ?? "");
    }
    this.renderProviders();
    if (this.running) {
      this.syncRunningCopy();
    }
  }

  private async probeHealth(): Promise<void> {
    const providerId = this.getSelectedProviderId();
    const check = window.jellybot?.checkLlmHealth;
    if (!providerId || typeof check !== "function") return;
    const seq = ++this.healthProbeSeq;
    try {
      const result = await check({ providerId });
      if (this.destroyed || seq !== this.healthProbeSeq) return;
      this.healthByProvider.set(providerId, Boolean(result?.ok));
      this.renderProviders();
    } catch {
      if (this.destroyed || seq !== this.healthProbeSeq) return;
      this.healthByProvider.set(providerId, false);
      this.renderProviders();
    }
  }

  private renderProviders(): void {
    const current = this.activeProvider();
    this.providerWrap.hidden = !current;
    if (!current) return;

    const unavailable = this.healthByProvider.get(current.id) === false;
    this.providerBtn.classList.toggle("is-ok", !unavailable);
    this.providerBtn.classList.toggle("is-down", unavailable);
    // Keep the dot hidden unless the selected LLM service is confirmed unavailable.
    this.healthDot.hidden = !unavailable;
    this.healthDot.title = unavailable ? t("LLM service unavailable") : "";
    this.providerLabel.textContent = current.name;

    this.providerBrandSlot.replaceChildren();
    const activeBrand = matchModelBrand({
      modelId: current.modelId,
      name: current.name,
    });
    if (activeBrand) {
      this.providerBrandSlot.append(createBrandIcon(activeBrand, 14));
    }

    const populateProviderItem = (
      item: HTMLElement,
      provider: ProviderSummary,
    ): void => {
      const selected = provider.id === current.id;
      item.classList.toggle("is-active", selected);
      if (selected) {
        item.setAttribute("aria-selected", "true");
      } else {
        item.removeAttribute("aria-selected");
      }

      const nameRow = document.createElement("span");
      nameRow.className = "composer-provider-item-name-row";
      const brand = matchModelBrand({
        modelId: provider.modelId,
        name: provider.name,
      });
      if (brand) {
        nameRow.append(createBrandIcon(brand, 14));
      }
      const nameEl = document.createElement("span");
      nameEl.className = "composer-provider-item-name";
      nameEl.textContent = provider.name;
      nameRow.append(nameEl);

      const modelEl = document.createElement("span");
      modelEl.className = "composer-provider-item-model";
      const itemUnavailable = this.healthByProvider.get(provider.id) === false;
      modelEl.textContent = itemUnavailable
        ? `${provider.modelId} · ${t("unavailable")}`
        : provider.modelId;

      item.replaceChildren(nameRow, modelEl);
    };

    reconcileKeyedChildren(this.providerMenuList, this.providers, {
      key: (provider) => provider.id,
      signature: (provider) =>
        JSON.stringify([
          provider.name,
          provider.modelId,
          provider.id === current.id,
          this.healthByProvider.get(provider.id) === false,
        ]),
      create: (provider) => {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "composer-provider-item";
        item.setAttribute("role", "option");
        item.addEventListener("click", () => {
          if (this.selectedProviderId !== provider.id) {
            this.selectedProviderId = provider.id;
            this.renderProviders();
            void this.probeHealth();
          }
          this.setProviderMenuOpen(false);
        });
        populateProviderItem(item, provider);
        return item;
      },
      update: (item, provider) => {
        populateProviderItem(item, provider);
      },
    });
  }

  private setProviderMenuOpen(open: boolean): void {
    this.providerMenuOpen = open;
    this.providerBtn.classList.toggle("is-open", open);
    this.providerBtn.setAttribute("aria-expanded", String(open));
    this.providerMenu.hidden = !open;
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        if (this.destroyed) return;
        this.providerMenu.classList.toggle("is-open", this.providerMenuOpen);
      });
    } else {
      this.providerMenu.classList.toggle("is-open", open);
    }
  }

  private syncRunningCopy(): void {
    const target = this.getTargetNodeId();
    this.runningStatus.textContent = this.awaitingInput
      ? t("Waiting for your answer…")
      : target
        ? t("Editing around @{nodeId}…", { nodeId: target })
        : t("Editing graph…");
    const providerName = this.activeProvider()?.name;
    this.runningMeta.textContent = providerName
      ? `${providerName} · ${this.elapsedSec}s`
      : `${this.elapsedSec}s`;
  }

  private syncSendState(): void {
    this.sendControl.button.disabled =
      this.running || this.input.value.trim().length === 0;
    this.input.style.height = "auto";
    if (this.input.scrollHeight > 0) {
      this.input.style.height = `${Math.min(96, this.input.scrollHeight)}px`;
    }
    this.applyPosition();
  }

  private clearDragState(point?: {
    clientX: number;
    clientY: number;
    target?: EventTarget | null;
  }): void {
    const drag = this.dragState;
    this.dragState = null;
    this.root.classList.remove("is-dragging");
    this.bar.classList.remove("is-dragging");
    if (drag) {
      drag.activeClassEl.classList.remove("is-dragging");
      drag.dragTitle.setDragging(false, point);
    } else {
      this.dragTitle.setDragging(false, point);
    }
  }

  private applyPosition(): void {
    const host = this.root.parentElement;
    const hostRect = host?.getBoundingClientRect();
    const hostW = host?.clientWidth || Math.round(hostRect?.width ?? 0) || 1000;
    const hostH = host?.clientHeight || Math.round(hostRect?.height ?? 0) || 680;
    const toolbar = host?.querySelector<HTMLElement>(".graph-editor-canvas-toolbar");
    const toolbarH = toolbar?.offsetHeight ?? 0;
    const barHeight =
      this.frame.getBoundingClientRect().height || this.frame.offsetHeight || 46;
    const dialog = this.stack.querySelector<HTMLElement>(".graph-ai-dialog:not([hidden])");
    const ask = this.stack.querySelector<HTMLElement>(".graph-ai-ask:not([hidden])");
    const askHeight = ask ? (ask.getBoundingClientRect().height || ask.offsetHeight || 0) : 0;
    const chromeHeight =
      barHeight +
      (dialog ? STACK_GAP_PX : 0) +
      (askHeight > 0 ? askHeight + STACK_GAP_PX : 0);
    const maxDialogHeight = Math.max(
      120,
      Math.round(hostH - toolbarH - EDGE_MARGIN_PX * 2 - chromeHeight),
    );
    const nextMaxDialogHeight = `${maxDialogHeight}px`;
    if (this.stack.style.getPropertyValue("--graph-ai-dialog-max-h") !== nextMaxDialogHeight) {
      this.stack.style.setProperty("--graph-ai-dialog-max-h", nextMaxDialogHeight);
    }

    if (!this.position) {
      this.root.classList.remove("is-dragged");
      this.bar.classList.remove("is-menu-below");
      this.root.style.left = "";
      this.root.style.bottom = "";
      return;
    }

    const stackRect = this.stack.getBoundingClientRect();
    const width =
      stackRect.width || Math.min(DEFAULT_WIDTH_PX, Math.max(0, hostW - EDGE_MARGIN_PX * 2));
    const stackHeight = stackRect.height || this.stack.offsetHeight || barHeight;
    const minX = EDGE_MARGIN_PX;
    const maxX = Math.max(minX, hostW - width - EDGE_MARGIN_PX);
    const minBottom = EDGE_MARGIN_PX;
    const maxBottom = Math.max(minBottom, hostH - toolbarH - stackHeight - EDGE_MARGIN_PX);
    this.position = {
      left: Math.round(Math.min(maxX, Math.max(minX, this.position.left))),
      bottom: Math.round(Math.min(maxBottom, Math.max(minBottom, this.position.bottom))),
    };
    const barTop = hostH - this.position.bottom - barHeight;
    this.root.classList.add("is-dragged");
    this.root.style.left = `${this.position.left}px`;
    this.root.style.bottom = `${this.position.bottom}px`;
    this.bar.classList.toggle("is-menu-below", barTop < 220);
  }

  private syncGlow(running: boolean, immediate: boolean): void {
    if (this.glowFadeTimer) {
      clearTimeout(this.glowFadeTimer);
      this.glowFadeTimer = null;
    }
    if (running) {
      this.glowWasRunning = true;
      this.frame.classList.remove("is-glow-fading");
      this.frame.classList.add("is-glow-active");
      return;
    }
    if (this.glowWasRunning && !immediate) {
      this.glowWasRunning = false;
      this.frame.classList.add("is-glow-active", "is-glow-fading");
      void this.frame.offsetWidth;
      const startFade = () => {
        if (this.destroyed || this.running) return;
        this.frame.classList.remove("is-glow-active");
        this.glowFadeTimer = setTimeout(() => {
          this.frame.classList.remove("is-glow-fading");
          this.glowFadeTimer = null;
        }, GLOW_FADE_MS);
      };
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(startFade);
      } else {
        startFade();
      }
      return;
    }
    this.glowWasRunning = false;
    this.frame.classList.remove("is-glow-active", "is-glow-fading");
  }
}
