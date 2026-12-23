import { Puzzle, createElement } from "lucide";
import { t } from "../../../../../i18n/t.js";
import { hasOpenPlanSteps } from "../../../../../session/plan.js";
import type { SubagentRunSummary } from "../../../../../session/subagentTypes.js";
import type { SessionPlan } from "../../../../../session/types.js";
import {
  sortBackgroundTasksForDisplay,
  type BackgroundTaskSummary,
} from "../../../../../shared/backgroundTasks.js";
import {
  formatBrowserTabLabel,
  type BrowserSessionState,
} from "../../../../../shared/browser.js";
import {
  normalizePluginDockBadgeCount,
  type PluginDockIconData,
  type PluginThemedDataUri,
} from "../../../../../plugins/types.js";
import { LOCAL_FILE_THUMB_EDGE, localFileMediaUrl } from "../../../ui/localFileUrl.js";
import { centerPlanCardActiveStep, createPlanCardContent } from "../cards/PlanCardView.js";
import {
  createBgStatusGlyph,
  formatBgTaskElapsed,
} from "./backgroundTaskUiHelpers.js";
import {
  createSubagentStatusGlyph,
  formatSubagentMeta,
  isSubagentLive,
  sortSubagentsForDisplay,
} from "./subagentUiHelpers.js";
import type { SessionArtifactsSnapshot } from "./collectSessionArtifacts.js";
import { dockPeekTop } from "./dockPeekPosition.js";
import {
  createGlassHoverIcon,
  currentDocumentIconTheme,
  syncGlassHoverIconsTheme,
  type ThirdPaneGlassIconName,
  type ThirdPaneIconTheme,
} from "./thirdPaneGlassIcons.js";

export type ThirdPaneTabId =
  | "overview"
  | "background"
  | "subagents"
  | "changes"
  | "files"
  | "browser";

export type ThirdPanePluginDockEntry = {
  key: string;
  dir: string;
  entrypointId: string;
  title: string;
  pluginDisplayName: string;
  description?: string;
  logoDataUri?: string;
  dockIcon?: PluginDockIconData;
  badgeCount?: number;
};

function isSafeImageDataUri(value: string | undefined): value is string {
  return typeof value === "string" && value.startsWith("data:image/");
}

function sanitizeThemedDataUri(
  pair: PluginThemedDataUri | undefined,
): PluginThemedDataUri | undefined {
  if (!pair) return undefined;
  const dark = isSafeImageDataUri(pair.dark) ? pair.dark : undefined;
  const light = isSafeImageDataUri(pair.light) ? pair.light : undefined;
  if (!dark && !light) return undefined;
  return {
    dark: dark ?? light!,
    light: light ?? dark!,
  };
}

function sameDockIcon(
  a: PluginDockIconData | undefined,
  b: PluginDockIconData | undefined,
): boolean {
  return (
    (a?.glass?.dark ?? "") === (b?.glass?.dark ?? "") &&
    (a?.glass?.light ?? "") === (b?.glass?.light ?? "") &&
    (a?.color?.dark ?? "") === (b?.color?.dark ?? "") &&
    (a?.color?.light ?? "") === (b?.color?.light ?? "")
  );
}

type DockButtonSpec = {
  id:
    | "overview"
    | "task"
    | "background"
    | "subagents"
    | "changes"
    | "browser"
    | "docs"
    | "references";
  icon: ThirdPaneGlassIconName;
  label: () => string;
  hasBadge: boolean;
};

type DockPeekId = DockButtonSpec["id"] | `plugin:${string}`;

function isPluginPeekId(id: DockPeekId): id is `plugin:${string}` {
  return id.startsWith("plugin:");
}

const DOCK_SPECS: readonly DockButtonSpec[] = [
  { id: "overview", icon: "overview", label: () => t("Overview"), hasBadge: false },
  { id: "task", icon: "task", label: () => t("Current task"), hasBadge: false },
  { id: "background", icon: "background", label: () => t("Tasks"), hasBadge: true },
  { id: "subagents", icon: "subagents", label: () => t("Subagents"), hasBadge: true },
  { id: "changes", icon: "diff", label: () => t("Changes"), hasBadge: true },
  { id: "browser", icon: "demo", label: () => t("Browser"), hasBadge: true },
  { id: "docs", icon: "docs", label: () => t("Files"), hasBadge: true },
  { id: "references", icon: "refs", label: () => t("References"), hasBadge: true },
];

const REVEAL_ENTER_PX = 68;
const REVEAL_KEEP_PX = 88;
const COMPOSER_EXCLUDE_BOTTOM_PX = 104;
const HIDE_DELAY_MS = 160;
/** Slack beyond the host/window right edge that still counts as inside the hover zone. */
const RIGHT_BOUNDARY_TOLERANCE_PX = 4;

export class ThirdPaneDockView {
  readonly dock: HTMLDivElement;
  private readonly sep: HTMLDivElement;
  private readonly pluginSep: HTMLDivElement;
  private readonly peek: HTMLDivElement;
  private readonly buttons = new Map<DockButtonSpec["id"], HTMLButtonElement>();
  private readonly badges = new Map<DockButtonSpec["id"], HTMLSpanElement>();
  private readonly pluginButtons = new Map<string, HTMLButtonElement>();
  private readonly pluginBadges = new Map<string, HTMLSpanElement>();
  private readonly pluginEntryByKey = new Map<string, ThirdPanePluginDockEntry>();
  private pluginEntries: ThirdPanePluginDockEntry[] = [];
  private pluginEntriesSig = "";
  private readonly onOpenPluginEntry: ((entry: ThirdPanePluginDockEntry) => void) | null;
  private snapshot: SessionArtifactsSnapshot | null = null;
  private bgTasks: BackgroundTaskSummary[] = [];
  private bgTasksSig = "";
  private subagents: SubagentRunSummary[] = [];
  private subagentsSig = "";
  private browserState: BrowserSessionState | null = null;
  private browserStateSig = "";
  private readonly browserAvailable: boolean;
  private activePeekId: DockPeekId | null = null;
  private plan: SessionPlan | null = null;
  private planKey: string | null = null;
  private taskPointerOffset = 0;
  private readonly resizeObserver: ResizeObserver | null;
  private visible = true;
  private hasAnyArtifacts = false;
  private revealed = false;
  private wasPinned = false;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;
  private lastPointerX = Number.NaN;
  private lastPointerY = Number.NaN;
  private pointerRevealBlockedUntil = 0;
  private lastPeekSig: string | null = null;
  private iconTheme: ThirdPaneIconTheme = currentDocumentIconTheme();

  constructor(
    private readonly host: HTMLElement,
    private readonly onOpenTab: (tab: ThirdPaneTabId) => void,
    options?: {
      browserAvailable?: boolean;
      onOpenPluginEntry?: (entry: ThirdPanePluginDockEntry) => void;
    },
  ) {
    this.browserAvailable =
      options?.browserAvailable ??
      Boolean(typeof window !== "undefined" && window.jellybot?.browser);
    this.onOpenPluginEntry = options?.onOpenPluginEntry ?? null;
    this.host.classList.add("has-third-pane-dock");

    this.dock = document.createElement("div");
    this.dock.className = "tp-inline-dock";
    this.dock.setAttribute("role", "toolbar");
    this.dock.setAttribute("aria-label", t("Session artifacts"));
    this.dock.hidden = true;

    this.sep = document.createElement("div");
    this.sep.className = "tp-dock-sep";
    this.sep.setAttribute("aria-hidden", "true");
    this.sep.hidden = true;

    this.pluginSep = document.createElement("div");
    this.pluginSep.className = "tp-dock-sep";
    this.pluginSep.dataset.tpPluginSep = "true";
    this.pluginSep.setAttribute("aria-hidden", "true");
    this.pluginSep.hidden = true;

    this.peek = document.createElement("div");
    this.peek.className = "tp-dock-peek";
    this.peek.setAttribute("aria-hidden", "true");
    this.dock.append(this.peek);

    for (const spec of DOCK_SPECS) {
      if (spec.id === "background") {
        this.dock.append(this.sep);
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tp-dock-btn";
      btn.dataset.tpDockId = spec.id;
      btn.setAttribute("aria-label", spec.label());
      btn.append(createGlassHoverIcon(spec.icon, 18));

      if (spec.id === "task") {
        btn.hidden = true;
        // A pointer click previews the plan without pinning the dock via focus.
        btn.addEventListener("pointerdown", (event) => event.preventDefault());
      }

      if (spec.hasBadge) {
        btn.hidden = true;
        const badge = document.createElement("span");
        badge.className = "tp-dock-badge";
        badge.textContent = "0";
        btn.append(badge);
        this.badges.set(spec.id, badge);
      }

      btn.addEventListener("pointerenter", (event) =>
        this.showPeekFor(spec.id, btn, event.clientY),
      );
      btn.addEventListener("focus", () => {
        this.handleDockFocusIn();
        this.showPeekFor(spec.id, btn);
      });
      btn.addEventListener("click", () => {
        if (spec.id === "task") {
          this.showPeekFor(spec.id, btn);
          return;
        }
        this.hidePeek();
        if (!this.isPinned()) this.setRevealed(false);
        this.onOpenTab(this.resolveTargetTab(spec.id));
      });

      this.buttons.set(spec.id, btn);
      this.dock.append(btn);
    }

    this.dock.append(this.pluginSep);
    this.host.append(this.dock);
    this.resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
      if (!this.revealed) return;
      if (this.isTaskPeekOpen()) this.positionTaskPeek();
    });
    this.resizeObserver?.observe(this.host);
    this.resizeObserver?.observe(this.dock);

    this.host.addEventListener("pointermove", this.handleHostPointerMove);
    this.host.addEventListener("pointerleave", this.handleHostPointerLeave);
    this.dock.addEventListener("pointerenter", this.handleDockPointerEnter);
    this.dock.addEventListener("pointerleave", this.handleDockPointerLeave);
    this.dock.addEventListener("focusin", this.handleDockFocusIn);
    this.dock.addEventListener("focusout", this.handleDockFocusOut);
    window.addEventListener("pointermove", this.handleWindowPointerMove);
    window.addEventListener("blur", this.handleWindowBlur);
    window.addEventListener("keydown", this.handleEscape);
    document.documentElement.addEventListener(
      "pointerleave",
      this.handleDocumentPointerLeave,
    );
  }

  private resolveTargetTab(id: Exclude<DockButtonSpec["id"], "task">): ThirdPaneTabId {
    if (id === "docs") return "files";
    if (id === "references") return "overview";
    return id;
  }

  private runningBgCount(): number {
    let count = 0;
    for (const task of this.bgTasks) {
      if (task.status === "running") count += 1;
    }
    return count;
  }

  private runningSubagentCount(): number {
    let count = 0;
    for (const run of this.subagents) {
      if (isSubagentLive(run.status)) count += 1;
    }
    return count;
  }

  private isBrowserLive(): boolean {
    const mode = this.browserState?.control.mode;
    return mode === "agent" || mode === "handoff";
  }

  private isPinned(): boolean {
    return (
      this.runningBgCount() > 0 ||
      this.runningSubagentCount() > 0 ||
      this.isBrowserLive()
    );
  }

  private canShowDock(): boolean {
    return (
      !this.destroyed &&
      this.visible &&
      (this.hasAnyArtifacts ||
        this.bgTasks.length > 0 ||
        this.subagents.length > 0 ||
        this.plan !== null ||
        this.browserAvailable ||
        (this.browserState?.tabs.length ?? 0) > 0 ||
        this.pluginEntries.length > 0)
    );
  }

  private syncPluginSepVisibility(): void {
    let hasVisibleBuiltIn = false;
    for (const btn of this.buttons.values()) {
      if (!btn.hidden) {
        hasVisibleBuiltIn = true;
        break;
      }
    }
    this.pluginSep.hidden = this.pluginEntries.length === 0 || !hasVisibleBuiltIn;
  }

  private syncVisibility(): void {
    const show = this.canShowDock();
    const pinned = this.isPinned();
    const isPinnedVisible = show && pinned;
    if (!show) {
      this.pointerRevealBlockedUntil = 0;
      this.clearHideTimer();
      this.hidePeek();
      this.setRevealed(false);
    } else if (pinned) {
      this.clearHideTimer();
      if (!this.revealed) {
        this.setRevealed(true);
      }
    } else if (this.wasPinned && this.revealed) {
      const hasFocus =
        typeof document !== "undefined" &&
        Boolean(document.activeElement) &&
        this.dock.contains(document.activeElement);
      let isHovered = false;
      try {
        isHovered = this.dock.matches(":hover");
      } catch {
        isHovered = false;
      }
      if (!hasFocus && !isHovered) {
        this.setRevealed(false);
      }
    }
    this.wasPinned = isPinnedVisible;
    this.dock.classList.toggle("is-pinned", isPinnedVisible);
    this.host.classList.toggle("is-tp-dock-pinned", isPinnedVisible);
    this.dock.hidden = !show;
  }

  deferPointerReveal(durationMs: number): void {
    this.pointerRevealBlockedUntil = durationMs > 0 ? Date.now() + durationMs : 0;
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.syncVisibility();
  }

  setPlan(plan: SessionPlan | null): void {
    const next = hasOpenPlanSteps(plan) ? plan : null;
    const key = next ? JSON.stringify([
      "task", next.id, next.title, next.steps.map((s) => [s.id, s.title, s.status]),
    ]) : null;
    if (this.destroyed || key === this.planKey) return;
    this.planKey = key;
    this.plan = next;
    const button = this.buttons.get("task")!;
    button.hidden = !next;
    button.setAttribute("aria-label", next ? `${t("Current task")} · ${next.title}` : t("Current task"));
    if (next) {
      const labels = {
        pending: t("Pending"), in_progress: t("In progress"),
        completed: t("Completed"), cancelled: t("Cancelled"),
      };
      button.setAttribute("aria-description", next.steps.map(s => `${labels[s.status]} · ${s.title}`).join("\n"));
      if (this.isTaskPeekOpen()) {
        this.renderPeekContent("task");
        this.positionTaskPeek();
      }
    } else {
      button.removeAttribute("aria-description");
      if (this.peek.classList.contains("is-task")) {
        this.clearPeek();
      }
    }
    this.syncPluginSepVisibility();
    this.syncVisibility();
  }

  setPluginEntries(entries: readonly ThirdPanePluginDockEntry[]): void {
    if (this.destroyed) return;
    const sig = JSON.stringify(
      entries.map((item) => [
        item.key,
        item.dir,
        item.entrypointId,
        item.title,
        item.pluginDisplayName,
        item.description ?? "",
        item.logoDataUri ?? "",
        item.dockIcon?.glass?.dark ?? "",
        item.dockIcon?.glass?.light ?? "",
        item.dockIcon?.color?.dark ?? "",
        item.dockIcon?.color?.light ?? "",
        normalizePluginDockBadgeCount(item.badgeCount) ?? 0,
      ]),
    );
    if (sig === this.pluginEntriesSig) return;
    this.pluginEntriesSig = sig;
    this.pluginEntries = [...entries];

    const nextKeys = new Set(entries.map((e) => e.key));
    for (const [key, btn] of [...this.pluginButtons.entries()]) {
      if (!nextKeys.has(key)) {
        btn.remove();
        this.pluginButtons.delete(key);
        this.pluginBadges.delete(key);
        this.pluginEntryByKey.delete(key);
        if (this.activePeekId === `plugin:${key}`) {
          this.clearPeek();
        }
      }
    }

    for (const entry of entries) {
      const prev = this.pluginEntryByKey.get(entry.key);
      this.pluginEntryByKey.set(entry.key, entry);
      let btn = this.pluginButtons.get(entry.key);
      let badge = this.pluginBadges.get(entry.key);
      if (!btn || !badge) {
        btn = document.createElement("button");
        btn.type = "button";
        btn.className = "tp-dock-btn tp-dock-plugin-btn";
        btn.dataset.tpPluginDockId = entry.key;
        badge = document.createElement("span");
        badge.className = "tp-dock-badge";
        badge.hidden = true;
        badge.textContent = "0";
        btn.addEventListener("pointerenter", (event) => {
          const current = this.pluginEntryByKey.get(entry.key);
          if (current) this.showPeekFor(`plugin:${entry.key}`, btn!, event.clientY);
        });
        btn.addEventListener("focus", () => {
          this.handleDockFocusIn();
          const current = this.pluginEntryByKey.get(entry.key);
          if (current) this.showPeekFor(`plugin:${entry.key}`, btn!);
        });
        btn.addEventListener("click", () => {
          const current = this.pluginEntryByKey.get(entry.key);
          if (!current) return;
          this.hidePeek();
          if (!this.isPinned()) this.setRevealed(false);
          this.onOpenPluginEntry?.(current);
        });
        this.pluginButtons.set(entry.key, btn);
        this.pluginBadges.set(entry.key, badge);
      }
      if (
        !prev ||
        prev.title !== entry.title ||
        prev.logoDataUri !== entry.logoDataUri ||
        !sameDockIcon(prev.dockIcon, entry.dockIcon)
      ) {
        btn.setAttribute("aria-label", entry.title);
        btn.replaceChildren(this.createPluginIcon(entry), badge);
      }
      const badgeCount = normalizePluginDockBadgeCount(entry.badgeCount) ?? 0;
      badge.hidden = badgeCount <= 0;
      badge.textContent = badgeCount > 99 ? "99+" : String(badgeCount);
      this.dock.append(btn);
    }

    if (
      this.peek.classList.contains("is-on") &&
      this.activePeekId?.startsWith("plugin:")
    ) {
      this.renderPeekContent(this.activePeekId);
    }

    this.syncPluginSepVisibility();
    this.syncVisibility();
  }

  private createPluginIcon(entry: ThirdPanePluginDockEntry): HTMLElement {
    const theme = this.iconTheme;
    const glassPair = sanitizeThemedDataUri(entry.dockIcon?.glass);
    const colorPair = sanitizeThemedDataUri(entry.dockIcon?.color);
    const safeLogo = isSafeImageDataUri(entry.logoDataUri)
      ? entry.logoDataUri
      : undefined;

    if (glassPair) {
      const hoverColorUri = colorPair ? colorPair[theme] : safeLogo;
      if (hoverColorUri) {
        const wrap = document.createElement("span");
        wrap.className = "tp-glass-icon tp-dock-plugin-glass-icon";
        wrap.setAttribute("aria-hidden", "true");
        wrap.style.width = "18px";
        wrap.style.height = "18px";

        const glassImg = document.createElement("img");
        glassImg.className = "tp-glass-artwork";
        glassImg.dataset.tpPluginGlass = "true";
        glassImg.src = glassPair[theme];
        glassImg.alt = "";
        glassImg.width = 18;
        glassImg.height = 18;
        glassImg.draggable = false;

        const colorImg = document.createElement("img");
        colorImg.className = colorPair
          ? "tp-color-artwork"
          : "tp-color-artwork is-logo-fallback";
        if (colorPair) {
          colorImg.dataset.tpPluginColor = "true";
        }
        colorImg.src = hoverColorUri;
        colorImg.alt = "";
        colorImg.width = 18;
        colorImg.height = 18;
        colorImg.draggable = false;

        wrap.append(glassImg, colorImg);
        return wrap;
      }

      const glassOnly = document.createElement("img");
      glassOnly.className = "tp-dock-plugin-glass-only";
      glassOnly.dataset.tpPluginGlass = "true";
      glassOnly.src = glassPair[theme];
      glassOnly.alt = "";
      glassOnly.width = 18;
      glassOnly.height = 18;
      glassOnly.draggable = false;
      return glassOnly;
    }

    if (colorPair) {
      const img = document.createElement("img");
      img.className = "tp-dock-plugin-icon is-dock-icon";
      img.dataset.tpPluginColor = "true";
      img.src = colorPair[theme];
      img.alt = "";
      img.width = 18;
      img.height = 18;
      img.draggable = false;
      return img;
    }

    if (safeLogo) {
      const img = document.createElement("img");
      img.className = "tp-dock-plugin-icon";
      img.src = safeLogo;
      img.alt = "";
      img.width = 18;
      img.height = 18;
      img.draggable = false;
      return img;
    }

    const wrap = document.createElement("span");
    wrap.className = "tp-dock-plugin-fallback";
    wrap.setAttribute("aria-hidden", "true");
    wrap.append(
      createElement(Puzzle, {
        width: 17,
        height: 17,
        "stroke-width": 1.75,
        "aria-hidden": "true",
      }),
    );
    return wrap;
  }
  setBackgroundTasks(tasks: readonly BackgroundTaskSummary[]): void {
    if (this.destroyed) return;
    const sorted = sortBackgroundTasksForDisplay(tasks);
    const sig = JSON.stringify(
      sorted.map((item) => [
        item.id,
        item.label,
        item.status,
        item.exitCode,
        item.startedAt,
        item.endedAt,
        item.detectedUrls.length,
      ]),
    );
    if (sig === this.bgTasksSig) return;
    this.bgTasksSig = sig;
    this.bgTasks = sorted;
    this.syncCountsAndBadges();
    if (
      this.peek.classList.contains("is-on") &&
      (this.activePeekId === "background" || this.activePeekId === "overview")
    ) {
      this.renderPeekContent(this.activePeekId);
    }
  }

  setSubagents(runs: readonly SubagentRunSummary[]): void {
    if (this.destroyed) return;
    const sorted = sortSubagentsForDisplay(runs);
    const sig = JSON.stringify(
      sorted.map((item) => [
        item.id,
        item.name,
        item.role,
        item.status,
        item.createdAt,
        item.updatedAt,
      ]),
    );
    if (sig === this.subagentsSig) return;
    this.subagentsSig = sig;
    this.subagents = sorted;
    this.syncCountsAndBadges();
    if (
      this.peek.classList.contains("is-on") &&
      (this.activePeekId === "subagents" || this.activePeekId === "overview")
    ) {
      this.renderPeekContent(this.activePeekId);
    }
  }

  setBrowserState(state: BrowserSessionState | null): void {
    if (this.destroyed) return;
    const sig = state
      ? JSON.stringify([
          state.control.mode,
          state.activeTabId,
          state.tabs.map((item) => [item.id, item.title, item.url, item.loading]),
        ])
      : "";
    if (sig === this.browserStateSig) return;
    this.browserStateSig = sig;
    this.browserState = state;
    this.syncCountsAndBadges();
    if (
      this.peek.classList.contains("is-on") &&
      (this.activePeekId === "browser" || this.activePeekId === "overview")
    ) {
      this.renderPeekContent(this.activePeekId);
    }
  }

  setSnapshot(snapshot: SessionArtifactsSnapshot): void {
    this.snapshot = snapshot;
    this.syncCountsAndBadges();
  }

  private syncCountsAndBadges(): void {
    const snapshot = this.snapshot;
    const bgRunning = this.runningBgCount();
    const bgTotal = this.bgTasks.length;
    const saRunning = this.runningSubagentCount();
    const saTotal = this.subagents.length;
    const webTabCount = this.browserState?.tabs.length ?? 0;
    const demoCount = snapshot?.demos.length ?? 0;
    const browserTotal = webTabCount + demoCount;
    const browserLive = this.isBrowserLive();
    const counts: Record<DockButtonSpec["id"], number> = {
      overview: 0,
      task: 0,
      background: bgRunning > 0 ? bgRunning : bgTotal,
      subagents: saRunning > 0 ? saRunning : saTotal,
      changes: snapshot?.changeTotals.activeCount ?? 0,
      browser: browserTotal,
      docs:
        (snapshot?.codeFiles.length ?? 0) +
        (snapshot?.markdownDocs.length ?? 0) +
        (snapshot?.images.length ?? 0),
      references: snapshot?.references.length ?? 0,
    };
    let visibleCategories = 0;
    for (const [id, badge] of this.badges) {
      const value = counts[id];
      const showBtn =
        id === "background"
          ? bgTotal > 0
          : id === "subagents"
            ? saTotal > 0
            : id === "browser"
              ? this.browserAvailable || browserTotal > 0
              : value > 0;
      const btn = this.buttons.get(id);
      if (btn) btn.hidden = !showBtn;
      if (showBtn) {
        const showBadgeCount = value > 0;
        badge.hidden = !showBadgeCount;
        badge.textContent = value > 99 ? "99+" : String(value);
        if (id === "background") {
          badge.classList.toggle("is-bg-live", bgRunning > 0);
        } else if (id === "subagents") {
          badge.classList.toggle("is-bg-live", saRunning > 0);
        } else if (id === "browser") {
          badge.classList.toggle("is-bg-live", browserLive);
        }
        visibleCategories += 1;
      }
    }
    const hasArtifactCategories =
      bgTotal > 0 ||
      saTotal > 0 ||
      (snapshot?.changeTotals.activeCount ?? 0) > 0 ||
      browserTotal > 0 ||
      counts.docs > 0 ||
      counts.references > 0;
    this.sep.hidden = visibleCategories === 0;
    this.hasAnyArtifacts =
      hasArtifactCategories || (snapshot?.changes.length ?? 0) > 0;
    this.buttons.get("overview")!.hidden =
      !this.hasAnyArtifacts && !this.browserAvailable;
    this.syncPluginSepVisibility();
    this.syncVisibility();
  }

  syncTheme(theme: ThirdPaneIconTheme): void {
    this.iconTheme = theme;
    syncGlassHoverIconsTheme(this.dock, theme);
    for (const [key, btn] of this.pluginButtons) {
      const entry = this.pluginEntryByKey.get(key);
      if (!entry?.dockIcon) continue;
      const glassPair = sanitizeThemedDataUri(entry.dockIcon.glass);
      if (glassPair) {
        const glassImg = btn.querySelector<HTMLImageElement>("img[data-tp-plugin-glass]");
        if (glassImg) glassImg.src = glassPair[theme];
      }
      const colorPair = sanitizeThemedDataUri(entry.dockIcon.color);
      if (colorPair) {
        const colorImg = btn.querySelector<HTMLImageElement>("img[data-tp-plugin-color]");
        if (colorImg) colorImg.src = colorPair[theme];
      }
    }
  }

  private clearHideTimer(): void {
    if (this.hideTimer !== null) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
  }

  private setRevealed(next: boolean): void {
    this.revealed = next;
    this.dock.classList.toggle("is-revealed", next);
    this.host.classList.toggle("is-tp-dock-revealed", next);
    if (!next) this.hidePeek();
  }

  private scheduleHide(): void {
    if (this.isPinned()) return;
    if (this.hideTimer !== null) return;
    this.hideTimer = setTimeout(() => {
      this.hideTimer = null;
      if (this.destroyed || !this.visible || this.isPinned()) return;
      if (this.dock.matches(":hover")) return;
      if (
        document.activeElement &&
        this.dock.contains(document.activeElement)
      ) {
        return;
      }
      this.setRevealed(false);
    }, HIDE_DELAY_MS);
  }

  private readonly handleHostPointerMove = (event: PointerEvent): void => {
    if (!this.canShowDock()) return;
    const insideDock = this.dock.contains(event.target as Node | null);
    this.handlePointerAt(event.clientX, event.clientY, insideDock);
  };

  private readonly handleWindowPointerMove = (event: PointerEvent): void => {
    if (!this.canShowDock()) return;
    const target = event.target as Node | null;
    if (
      target &&
      typeof (target as Node).nodeType === "number" &&
      this.host.contains(target)
    ) {
      return;
    }
    this.handlePointerAt(event.clientX, event.clientY, false);
  };

  private handlePointerAt(
    clientX: number,
    clientY: number,
    insideDock: boolean,
  ): void {
    if (!this.canShowDock()) return;
    this.lastPointerX = clientX;
    this.lastPointerY = clientY;
    const rect = this.host.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const rightLimit = this.rightCrossLimit(rect);
    const aboveComposer = clientY <= rect.bottom - COMPOSER_EXCLUDE_BOTTOM_PX;
    const withinRightLimit = clientX <= rightLimit;
    const distFromRight = rect.right - clientX;

    if (!aboveComposer || !withinRightLimit) {
      if (this.revealed) this.scheduleHide();
      return;
    }

    if (!this.revealed) {
      if (Date.now() < this.pointerRevealBlockedUntil) return;
      if (distFromRight <= REVEAL_ENTER_PX) {
        this.clearHideTimer();
        this.setRevealed(true);
      }
      return;
    }

    if (insideDock || distFromRight <= REVEAL_KEEP_PX) {
      this.clearHideTimer();
    } else {
      this.scheduleHide();
    }
  }

  /**
   * Right edge of the hover zone: the host's right edge extended across the
   * window edge so approaching / overshooting the right boundary keeps the
   * dock and quick-peek alive.
   */
  private rightCrossLimit(hostRect: DOMRect): number {
    const viewportWidth =
      typeof window !== "undefined" ? window.innerWidth : Number.NaN;
    const right =
      Number.isFinite(viewportWidth) && viewportWidth > hostRect.right
        ? viewportWidth
        : hostRect.right;
    return right + RIGHT_BOUNDARY_TOLERANCE_PX;
  }

  private isInRightCrossBand(clientX: number, clientY: number): boolean {
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return false;
    const hostRect = this.host.getBoundingClientRect();
    if (hostRect.width <= 0 || hostRect.height <= 0) return false;
    if (clientY > hostRect.bottom - COMPOSER_EXCLUDE_BOTTOM_PX) return false;
    if (clientX > this.rightCrossLimit(hostRect)) return false;
    const dockRect = this.dock.getBoundingClientRect();
    const dockRight =
      dockRect.width > 0 ? dockRect.right : hostRect.right - 12;
    return clientX >= dockRight - 1;
  }

  private readonly handleHostPointerLeave = (event: PointerEvent): void => {
    if (!this.visible || !this.revealed) return;
    const x = Number.isFinite(event.clientX) ? event.clientX : this.lastPointerX;
    const y = Number.isFinite(event.clientY) ? event.clientY : this.lastPointerY;
    if (this.isInRightCrossBand(x, y)) return;
    this.scheduleHide();
  };

  private readonly handleDocumentPointerLeave = (): void => {
    if (!this.visible || !this.revealed) return;
    if (this.isInRightCrossBand(this.lastPointerX, this.lastPointerY)) {
      this.clearHideTimer();
      return;
    }
    this.hidePeek();
    this.scheduleHide();
  };

  private readonly handleWindowBlur = (): void => {
    if (!this.visible) return;
    this.clearHideTimer();
    this.hidePeek();
    if (this.revealed && !this.isPinned()) this.setRevealed(false);
  };

  private readonly handleDockPointerEnter = (_event: PointerEvent): void => {
    if (!this.canShowDock()) return;
    this.clearHideTimer();
    if (!this.revealed) {
      if (Date.now() < this.pointerRevealBlockedUntil) return;
      this.setRevealed(true);
    }
  };

  private readonly handleDockPointerLeave = (event: PointerEvent): void => {
    const x = Number.isFinite(event.clientX) ? event.clientX : this.lastPointerX;
    const y = Number.isFinite(event.clientY) ? event.clientY : this.lastPointerY;
    if (this.isInRightCrossBand(x, y)) return;
    this.hidePeek();
    if (this.canShowDock() && this.revealed) this.scheduleHide();
  };

  private readonly handleDockFocusIn = (): void => {
    if (!this.canShowDock()) return;
    this.clearHideTimer();
    if (this.revealed) return;
    this.setRevealed(true);
  };

  private readonly handleDockFocusOut = (event: FocusEvent): void => {
    const related = event.relatedTarget as Node | null;
    if (related && this.dock.contains(related)) return;
    this.hidePeek();
    if (this.visible && this.revealed) this.scheduleHide();
  };

  private hidePeek(): void {
    this.activePeekId = null;
    this.peek.classList.remove("is-on");
  }

  /** Hides the open peek and drops its rendered DOM/signature when the peeked entry is gone. */
  private clearPeek(): void {
    this.hidePeek();
    this.peek.replaceChildren();
    this.lastPeekSig = null;
  }

  private isTaskPeekOpen(): boolean {
    return this.peek.classList.contains("is-task") && this.peek.classList.contains("is-on");
  }

  private readonly handleEscape = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || !this.isTaskPeekOpen()) return;
    this.hidePeek();
    this.buttons.get("task")?.blur();
  };

  private positionTaskPeek(): void {
    const button = this.buttons.get("task")!;
    const anchor = button.getBoundingClientRect();
    const host = this.host.getBoundingClientRect();
    this.peek.style.setProperty("--task-available-width", `${Math.max(0, host.width - 74)}px`);
    this.peek.style.setProperty("--task-available-height", `${Math.max(0, host.height - 16)}px`);
    this.positionPeek(button, anchor.top + anchor.height / 2 + this.taskPointerOffset);
    centerPlanCardActiveStep(this.peek);
  }

  private showPeekFor(
    id: DockPeekId,
    anchorBtn: HTMLButtonElement,
    pointerY: number | null = null,
  ): void {
    if (!this.visible || !this.revealed || anchorBtn.hidden) return;
    this.activePeekId = id;
    this.peek.classList.toggle("is-task", id === "task");
    const forceLiveRefresh =
      (id === "background" && this.runningBgCount() > 0) ||
      (id === "subagents" && this.runningSubagentCount() > 0);
    this.renderPeekContent(id, forceLiveRefresh);
    if (id === "task") {
      const anchor = anchorBtn.getBoundingClientRect();
      this.taskPointerOffset = pointerY === null ? 0 : pointerY - anchor.top - anchor.height / 2;
      this.positionTaskPeek();
    } else {
      this.positionPeek(anchorBtn, pointerY);
    }
    this.peek.classList.add("is-on");
  }

  private positionPeek(anchorBtn: HTMLButtonElement, pointerY: number | null): void {
    const dockRect = this.dock.getBoundingClientRect();
    const hostRect = this.host.getBoundingClientRect();
    const targetTop = dockPeekTop({
      pointerY,
      dockTop: dockRect.top,
      dockHeight: dockRect.height > 0 ? dockRect.height : this.dock.offsetHeight,
      anchorTop: anchorBtn.offsetTop,
      peekHeight: this.peek.offsetHeight,
      hostTop: hostRect.top,
      hostBottom: hostRect.bottom,
    });
    this.peek.style.top = `${targetTop}px`;
  }

  private renderPeekContent(id: DockPeekId, force = false): void {
    if (id === "task") {
      if (this.plan && this.planKey !== this.lastPeekSig) {
        this.peek.replaceChildren(...createPlanCardContent(this.plan, "peek"));
        this.lastPeekSig = this.planKey;
      }
      return;
    }
    if (isPluginPeekId(id)) {
      const entry = this.pluginEntryByKey.get(id.slice("plugin:".length));
      if (!entry) return;
      const peekSig = JSON.stringify([
        id,
        entry.title,
        entry.pluginDisplayName,
        entry.description ?? "",
      ]);
      if (!force && peekSig === this.lastPeekSig) return;
      this.lastPeekSig = peekSig;
      this.peek.replaceChildren(...this.buildPluginPeekNodes(entry));
      return;
    }
    const snap = this.snapshot;
    const peekSig = JSON.stringify([
      id,
      id === "background" || id === "overview" ? this.bgTasksSig : "",
      id === "subagents" || id === "overview" ? this.subagentsSig : "",
      id === "browser" || id === "overview" ? this.browserStateSig : "",
      snap
        ? [
            snap.changeTotals,
            snap.changes.slice(0, 3).map((c) => [c.id, c.name, c.insertions, c.deletions, c.binary]),
            snap.demos.slice(0, 3).map((d) => [d.id, d.title, d.status]),
            snap.images.slice(0, 4).map((i) => [i.id, i.path, i.name]),
            snap.codeFiles.length,
            snap.markdownDocs.length,
            snap.codeFiles.slice(0, 3).map((f) => [f.id, f.name, f.source]),
            snap.markdownDocs.slice(0, 3).map((m) => [m.id, m.name]),
            snap.references.slice(0, 3).map((r) => [r.url, r.title, r.domain]),
            snap.references.length,
          ]
        : null,
    ]);
    if (!force && peekSig === this.lastPeekSig) return;
    this.lastPeekSig = peekSig;
    this.peek.replaceChildren(...this.buildPeekNodes(id, snap));
  }

  private buildPluginPeekNodes(entry: ThirdPanePluginDockEntry): HTMLElement[] {
    const head = document.createElement("div");
    head.className = "tp-dock-peek-head";
    const titleEl = document.createElement("span");
    titleEl.textContent = entry.title;
    const metaEl = document.createElement("span");
    metaEl.className = "tp-dock-peek-meta";
    metaEl.textContent =
      entry.pluginDisplayName && entry.pluginDisplayName !== entry.title
        ? entry.pluginDisplayName
        : t("Plugin");
    head.append(titleEl, metaEl);

    const body = document.createElement("div");
    body.className = "tp-dock-peek-empty";
    body.textContent = entry.description?.trim() || t("Click to open in side pane");
    return [head, body];
  }

  private buildPeekNodes(
    id: DockButtonSpec["id"],
    snap: SessionArtifactsSnapshot | null,
  ): HTMLElement[] {
    const out: HTMLElement[] = [];

    const makeHead = (title: string, meta: string | HTMLElement): HTMLDivElement => {
      const head = document.createElement("div");
      head.className = "tp-dock-peek-head";
      const titleEl = document.createElement("span");
      titleEl.textContent = title;
      if (typeof meta === "string") {
        const metaEl = document.createElement("span");
        metaEl.className = "tp-dock-peek-meta";
        metaEl.textContent = meta;
        head.append(titleEl, metaEl);
      } else {
        head.append(titleEl, meta);
      }
      return head;
    };

    const makeDelta = (insertions: number, deletions: number): HTMLSpanElement => {
      const meta = document.createElement("span");
      meta.className = "tp-dock-peek-meta tp-dock-peek-delta";
      const add = document.createElement("span");
      add.className = "is-add";
      add.textContent = `+${insertions}`;
      const del = document.createElement("span");
      del.className = "is-del";
      del.textContent = `−${deletions}`;
      meta.append(add, del);
      return meta;
    };

    const makeEmpty = (msg: string): HTMLDivElement => {
      const empty = document.createElement("div");
      empty.className = "tp-dock-peek-empty";
      empty.textContent = msg;
      return empty;
    };

    if (id === "background") {
      const running = this.runningBgCount();
      const headMeta =
        running > 0
          ? t("{count} running", { count: running })
          : String(this.bgTasks.length);
      out.push(makeHead(t("Tasks"), headMeta));
      if (this.bgTasks.length === 0) {
        out.push(makeEmpty(t("No background tasks yet")));
        return out;
      }
      const list = document.createElement("div");
      list.className = "tp-dock-peek-list";
      for (const task of this.bgTasks.slice(0, 4)) {
        const row = document.createElement("div");
        row.className = "tp-dock-peek-row";
        const lead = document.createElement("span");
        lead.className = "tp-dock-peek-row-lead";
        lead.append(createBgStatusGlyph(task.status, { pulse: task.status === "running" }));
        const name = document.createElement("span");
        name.className = "tp-dock-peek-name";
        name.textContent = task.label;
        lead.append(name);
        const meta = document.createElement("span");
        meta.className = "tp-dock-peek-meta";
        meta.textContent =
          task.status === "failed" && task.exitCode !== null
            ? `exit ${task.exitCode}`
            : task.status === "stopped"
              ? t("Stopped")
              : task.status === "interrupted"
                ? t("Interrupted")
                : formatBgTaskElapsed(task);
        row.append(lead, meta);
        list.append(row);
      }
      out.push(list);
      return out;
    }

    if (id === "subagents") {
      const running = this.runningSubagentCount();
      const headMeta =
        running > 0
          ? t("{count} running", { count: running })
          : String(this.subagents.length);
      out.push(makeHead(t("Subagents"), headMeta));
      if (this.subagents.length === 0) {
        out.push(makeEmpty(t("No subagent runs yet")));
        return out;
      }
      const list = document.createElement("div");
      list.className = "tp-dock-peek-list";
      for (const run of this.subagents.slice(0, 4)) {
        const row = document.createElement("div");
        row.className = "tp-dock-peek-row";
        const lead = document.createElement("span");
        lead.className = "tp-dock-peek-row-lead";
        lead.append(createSubagentStatusGlyph(run.status));
        const name = document.createElement("span");
        name.className = "tp-dock-peek-name";
        name.textContent = run.name || t("Subagent");
        lead.append(name);
        const meta = document.createElement("span");
        meta.className = "tp-dock-peek-meta";
        meta.textContent = formatSubagentMeta(run);
        row.append(lead, meta);
        list.append(row);
      }
      out.push(list);
      return out;
    }

    if (!snap && this.bgTasks.length === 0 && this.subagents.length === 0) {
      out.push(makeHead(t("Session artifacts"), ""), makeEmpty(t("No artifacts yet")));
      return out;
    }

    if (id === "overview") {
      const fileTotal =
        (snap?.codeFiles.length ?? 0) +
        (snap?.markdownDocs.length ?? 0) +
        (snap?.images.length ?? 0);
      out.push(makeHead(t("Overview"), ""));
      const rows: Array<[string, string]> = [];
      if (this.bgTasks.length > 0) {
        const running = this.runningBgCount();
        rows.push([
          t("Tasks"),
          running > 0
            ? t("{count} running", { count: running })
            : String(this.bgTasks.length),
        ]);
      }
      if (this.subagents.length > 0) {
        const running = this.runningSubagentCount();
        rows.push([
          t("Subagents"),
          running > 0
            ? t("{count} running", { count: running })
            : String(this.subagents.length),
        ]);
      }
      if (snap && snap.changeTotals.activeCount > 0) {
        rows.push([
          t("Changes"),
          `${snap.changeTotals.activeCount} (+${snap.changeTotals.insertions} −${snap.changeTotals.deletions})`,
        ]);
      }
      const webCount = this.browserState?.tabs.length ?? 0;
      const demoCount = snap?.demos.length ?? 0;
      if (webCount + demoCount > 0) {
        rows.push([t("Browser"), String(webCount + demoCount)]);
      }
      if (fileTotal > 0) rows.push([t("Files"), String(fileTotal)]);
      if (snap && snap.references.length > 0) rows.push([t("References"), String(snap.references.length)]);
      if (rows.length === 0) {
        out.push(makeEmpty(t("No artifacts yet")));
        return out;
      }
      const list = document.createElement("div");
      list.className = "tp-dock-peek-list";
      for (const [label, value] of rows) {
        const row = document.createElement("div");
        row.className = "tp-dock-peek-row";
        const name = document.createElement("span");
        name.className = "tp-dock-peek-name";
        name.textContent = label;
        const meta = document.createElement("span");
        meta.className = "tp-dock-peek-meta";
        meta.textContent = value;
        row.append(name, meta);
        list.append(row);
      }
      out.push(list);
      return out;
    }

    if (id === "browser") {
      const webTabs = this.browserState?.tabs ?? [];
      const demos = snap?.demos ?? [];
      const total = webTabs.length + demos.length;
      out.push(
        makeHead(
          t("Browser"),
          this.isBrowserLive()
            ? t("Controlled")
            : total > 0
              ? String(total)
              : "",
        ),
      );
      if (total === 0) {
        out.push(makeEmpty(t("Click to open built-in browser")));
        return out;
      }
      const list = document.createElement("div");
      list.className = "tp-dock-peek-list";
      for (const tab of webTabs.slice(0, 3)) {
        const row = document.createElement("div");
        row.className = "tp-dock-peek-row";
        const name = document.createElement("span");
        name.className = "tp-dock-peek-name";
        name.textContent = formatBrowserTabLabel(tab.title, tab.url);
        const status = document.createElement("span");
        status.className = "tp-dock-peek-meta";
        status.textContent =
          this.browserState?.control.mode === "agent" &&
          this.browserState.control.activeTabId === tab.id
            ? t("Live")
            : t("Web");
        row.append(name, status);
        list.append(row);
      }
      const remaining = Math.max(0, 3 - webTabs.length);
      for (const demo of demos.slice(0, remaining)) {
        const row = document.createElement("div");
        row.className = "tp-dock-peek-row";
        const name = document.createElement("span");
        name.className = "tp-dock-peek-name";
        name.textContent = demo.title;
        const status = document.createElement("span");
        status.className = "tp-dock-peek-meta";
        status.textContent =
          demo.status === "submitted"
            ? t("Submitted")
            : demo.status === "queued"
              ? t("Queued")
              : t("Pending");
        row.append(name, status);
        list.append(row);
      }
      out.push(list);
      return out;
    }

    if (!snap) {
      out.push(makeHead(t("Session artifacts"), ""), makeEmpty(t("No artifacts yet")));
      return out;
    }

    if (id === "changes") {
      const meta =
        snap.changeTotals.activeCount > 0
          ? makeDelta(snap.changeTotals.insertions, snap.changeTotals.deletions)
          : "0";
      out.push(makeHead(t("Changes"), meta));
      if (snap.changes.length === 0) {
        out.push(makeEmpty(t("No file changes yet")));
        return out;
      }
      const list = document.createElement("div");
      list.className = "tp-dock-peek-list";
      for (const item of snap.changes.slice(0, 3)) {
        const row = document.createElement("div");
        row.className = "tp-dock-peek-row";
        const name = document.createElement("span");
        name.className = "tp-dock-peek-name";
        name.textContent = item.name;
        let delta: HTMLElement;
        if (item.binary) {
          delta = document.createElement("span");
          delta.className = "tp-dock-peek-meta";
          delta.textContent = t("binary");
        } else {
          delta = makeDelta(item.insertions, item.deletions);
        }
        row.append(name, delta);
        list.append(row);
      }
      out.push(list);
      return out;
    }

    if (id === "docs") {
      const docs = [...snap.codeFiles, ...snap.markdownDocs];
      const total = docs.length + snap.images.length;
      out.push(makeHead(t("Files"), String(total)));
      if (total === 0) {
        out.push(makeEmpty(t("No files referenced yet")));
        return out;
      }
      if (docs.length > 0) {
        const list = document.createElement("div");
        list.className = "tp-dock-peek-list";
        for (const doc of docs.slice(0, 3)) {
          const row = document.createElement("div");
          row.className = "tp-dock-peek-row";
          const name = document.createElement("span");
          name.className = "tp-dock-peek-name";
          name.textContent = doc.name;
          const tag = document.createElement("span");
          tag.className = "tp-dock-peek-meta";
          tag.textContent = doc.kind === "markdown" ? "md" : doc.source;
          row.append(name, tag);
          list.append(row);
        }
        out.push(list);
      }
      if (snap.images.length > 0) {
        const grid = document.createElement("div");
        grid.className = "tp-dock-peek-thumbs";
        for (const img of snap.images.slice(0, 4)) {
          const el = document.createElement("img");
          el.src = localFileMediaUrl(img.path, { thumb: LOCAL_FILE_THUMB_EDGE.dockPeek });
          el.alt = img.name;
          el.loading = "lazy";
          grid.append(el);
        }
        out.push(grid);
      }
      return out;
    }

    out.push(makeHead(t("References"), String(snap.references.length)));
    if (snap.references.length === 0) {
      out.push(makeEmpty(t("No web references yet")));
      return out;
    }
    const list = document.createElement("div");
    list.className = "tp-dock-peek-list";
    for (const ref of snap.references.slice(0, 3)) {
      const row = document.createElement("div");
      row.className = "tp-dock-peek-row";
      const name = document.createElement("span");
      name.className = "tp-dock-peek-name";
      name.textContent = ref.title;
      const host = document.createElement("span");
      host.className = "tp-dock-peek-meta";
      host.textContent = ref.domain;
      row.append(name, host);
      list.append(row);
    }
    out.push(list);
    return out;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.pluginButtons.clear();
    this.pluginBadges.clear();
    this.pluginEntryByKey.clear();
    this.pluginEntries = [];
    this.resizeObserver?.disconnect();
    this.clearHideTimer();
    this.host.removeEventListener("pointermove", this.handleHostPointerMove);
    this.host.removeEventListener("pointerleave", this.handleHostPointerLeave);
    this.dock.removeEventListener("pointerenter", this.handleDockPointerEnter);
    this.dock.removeEventListener("pointerleave", this.handleDockPointerLeave);
    this.dock.removeEventListener("focusin", this.handleDockFocusIn);
    this.dock.removeEventListener("focusout", this.handleDockFocusOut);
    window.removeEventListener("pointermove", this.handleWindowPointerMove);
    window.removeEventListener("blur", this.handleWindowBlur);
    window.removeEventListener("keydown", this.handleEscape);
    document.documentElement.removeEventListener(
      "pointerleave",
      this.handleDocumentPointerLeave,
    );
    this.dock.remove();
    this.host.classList.remove("has-third-pane-dock", "is-tp-dock-revealed", "is-tp-dock-pinned");
  }
}
