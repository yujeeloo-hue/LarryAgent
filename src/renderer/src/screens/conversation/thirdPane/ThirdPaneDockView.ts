import { t } from "../../../../../i18n/t.js";
import { hasOpenPlanSteps } from "../../../../../session/plan.js";
import type { SessionPlan } from "../../../../../session/types.js";
import { LOCAL_FILE_THUMB_EDGE, localFileMediaUrl } from "../../../ui/localFileUrl.js";
import { centerPlanCardActiveStep, createPlanCardContent } from "../cards/PlanCardView.js";
import type { SessionArtifactsSnapshot } from "./collectSessionArtifacts.js";
import { dockPeekTop } from "./dockPeekPosition.js";
import { dockRevealTop } from "./dockRevealPosition.js";
import {
  createGlassHoverIcon,
  syncGlassHoverIconsTheme,
  type ThirdPaneGlassIconName,
  type ThirdPaneIconTheme,
} from "./thirdPaneGlassIcons.js";

export type ThirdPaneTabId =
  | "overview"
  | "changes"
  | "files"
  | "markdown"
  | "images"
  | "demo"
  | "references";

type DockButtonSpec = {
  id: "overview" | "task" | "changes" | "demo" | "images" | "docs" | "references";
  icon: ThirdPaneGlassIconName;
  label: () => string;
  hasBadge: boolean;
};

const DOCK_SPECS: readonly DockButtonSpec[] = [
  { id: "overview", icon: "overview", label: () => t("Overview"), hasBadge: false },
  { id: "task", icon: "task", label: () => t("Current task"), hasBadge: false },
  { id: "changes", icon: "diff", label: () => t("Changes"), hasBadge: true },
  { id: "demo", icon: "demo", label: () => t("Demo"), hasBadge: true },
  { id: "images", icon: "images", label: () => t("Images"), hasBadge: true },
  { id: "docs", icon: "docs", label: () => t("Files & Markdown"), hasBadge: true },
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
  private readonly peek: HTMLDivElement;
  private readonly buttons = new Map<DockButtonSpec["id"], HTMLButtonElement>();
  private readonly badges = new Map<DockButtonSpec["id"], HTMLSpanElement>();
  private snapshot: SessionArtifactsSnapshot | null = null;
  private plan: SessionPlan | null = null;
  private planKey: string | null = null;
  private taskPointerOffset = 0;
  private readonly resizeObserver: ResizeObserver | null;
  private visible = true;
  private hasAnyArtifacts = false;
  private revealed = false;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;
  private lastPointerX = Number.NaN;
  private lastPointerY = Number.NaN;
  private pointerRevealBlockedUntil = 0;
  private lastPeekSig: string | null = null;

  constructor(
    private readonly host: HTMLElement,
    private readonly onOpenTab: (tab: ThirdPaneTabId) => void,
  ) {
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

    this.peek = document.createElement("div");
    this.peek.className = "tp-dock-peek";
    this.peek.setAttribute("aria-hidden", "true");
    this.dock.append(this.peek);

    for (const spec of DOCK_SPECS) {
      if (spec.id === "changes") {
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
        this.setRevealed(false);
        this.onOpenTab(this.resolveTargetTab(spec.id));
      });

      this.buttons.set(spec.id, btn);
      this.dock.append(btn);
    }

    this.host.append(this.dock);
    this.resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
      if (!this.revealed) return;
      if (this.dock.style.bottom === "auto") {
        const rect = this.dock.getBoundingClientRect();
        this.positionDockForPointer(rect.top + rect.height / 2);
      }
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
    if (id === "docs") {
      if (
        this.snapshot &&
        this.snapshot.codeFiles.length === 0 &&
        this.snapshot.markdownDocs.length > 0
      ) {
        return "markdown";
      }
      return "files";
    }
    return id;
  }

  private canShowDock(): boolean {
    return !this.destroyed && this.visible && (this.hasAnyArtifacts || this.plan !== null);
  }

  private syncVisibility(): void {
    const show = this.canShowDock();
    if (!show) {
      this.pointerRevealBlockedUntil = 0;
      this.clearHideTimer();
      this.hidePeek();
      this.clearDockPointerPosition();
      this.setRevealed(false);
    }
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
        this.hidePeek();
        this.peek.replaceChildren();
        this.lastPeekSig = null;
      }
    }
    this.syncVisibility();
  }

  setSnapshot(snapshot: SessionArtifactsSnapshot): void {
    this.snapshot = snapshot;
    const counts: Record<DockButtonSpec["id"], number> = {
      overview: 0,
      task: 0,
      changes: snapshot.changeTotals.activeCount,
      demo: snapshot.demos.length,
      images: snapshot.images.length,
      docs: snapshot.codeFiles.length + snapshot.markdownDocs.length,
      references: snapshot.references.length,
    };
    let visibleCategories = 0;
    for (const [id, badge] of this.badges) {
      const value = counts[id];
      const btn = this.buttons.get(id);
      if (btn) btn.hidden = value === 0;
      if (value > 0) {
        badge.textContent = value > 99 ? "99+" : String(value);
        visibleCategories += 1;
      }
    }
    this.sep.hidden = visibleCategories === 0;
    this.hasAnyArtifacts = visibleCategories > 0 || snapshot.changes.length > 0;
    this.buttons.get("overview")!.hidden = !this.hasAnyArtifacts;
    this.syncVisibility();
  }

  syncTheme(theme: ThirdPaneIconTheme): void {
    syncGlassHoverIconsTheme(this.dock, theme);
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
    if (this.hideTimer !== null) return;
    this.hideTimer = setTimeout(() => {
      this.hideTimer = null;
      if (this.destroyed || !this.visible) return;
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
        this.positionDockForPointer(clientY);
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
    if (this.revealed) this.setRevealed(false);
  };

  private readonly handleDockPointerEnter = (event: PointerEvent): void => {
    if (!this.canShowDock()) return;
    this.clearHideTimer();
    if (!this.revealed) {
      if (Date.now() < this.pointerRevealBlockedUntil) return;
      this.positionDockForPointer(event.clientY);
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
    this.clearDockPointerPosition();
    this.setRevealed(true);
  };

  private readonly handleDockFocusOut = (event: FocusEvent): void => {
    const related = event.relatedTarget as Node | null;
    if (related && this.dock.contains(related)) return;
    this.hidePeek();
    if (this.visible && this.revealed) this.scheduleHide();
  };

  private positionDockForPointer(pointerY: number): void {
    const hostRect = this.host.getBoundingClientRect();
    const dockRect = this.dock.getBoundingClientRect();
    const dockHeight = dockRect.height > 0 ? dockRect.height : this.dock.offsetHeight;
    const top = dockRevealTop({
      pointerY,
      dockHeight,
      hostTop: hostRect.top,
      hostBottom: hostRect.bottom,
      composerExcludeBottomPx: COMPOSER_EXCLUDE_BOTTOM_PX,
    });
    if (top === null) {
      this.clearDockPointerPosition();
      return;
    }
    this.dock.style.top = `${top}px`;
    this.dock.style.bottom = "auto";
  }

  private clearDockPointerPosition(): void {
    this.dock.style.removeProperty("top");
    this.dock.style.removeProperty("bottom");
  }

  private hidePeek(): void {
    this.peek.classList.remove("is-on");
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
    id: DockButtonSpec["id"],
    anchorBtn: HTMLButtonElement,
    pointerY: number | null = null,
  ): void {
    if (!this.visible || !this.revealed || anchorBtn.hidden) return;
    this.peek.classList.toggle("is-task", id === "task");
    this.renderPeekContent(id);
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

  private renderPeekContent(id: DockButtonSpec["id"]): void {
    if (id === "task") {
      if (this.plan && this.planKey !== this.lastPeekSig) {
        this.peek.replaceChildren(...createPlanCardContent(this.plan, "peek"));
        this.lastPeekSig = this.planKey;
      }
      return;
    }
    const snap = this.snapshot;
    const peekSig = JSON.stringify([
      id,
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
    if (peekSig === this.lastPeekSig) return;
    this.lastPeekSig = peekSig;
    this.peek.replaceChildren(...this.buildPeekNodes(id, snap));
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

    if (!snap) {
      out.push(makeHead(t("Session artifacts"), ""), makeEmpty(t("No artifacts yet")));
      return out;
    }

    if (id === "overview") {
      const fileTotal = snap.codeFiles.length + snap.markdownDocs.length;
      out.push(makeHead(t("Overview"), ""));
      const rows: Array<[string, string]> = [];
      if (snap.changeTotals.activeCount > 0) {
        rows.push([
          t("Changes"),
          `${snap.changeTotals.activeCount} (+${snap.changeTotals.insertions} −${snap.changeTotals.deletions})`,
        ]);
      }
      if (snap.images.length > 0) rows.push([t("Images"), String(snap.images.length)]);
      if (snap.demos.length > 0) rows.push([t("Demo"), String(snap.demos.length)]);
      if (fileTotal > 0) rows.push([t("Files & Markdown"), String(fileTotal)]);
      if (snap.references.length > 0) rows.push([t("References"), String(snap.references.length)]);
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

    if (id === "demo") {
      out.push(makeHead(t("Demo"), String(snap.demos.length)));
      if (snap.demos.length === 0) {
        out.push(makeEmpty(t("No demos yet")));
        return out;
      }
      const list = document.createElement("div");
      list.className = "tp-dock-peek-list";
      for (const demo of snap.demos.slice(0, 3)) {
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

    if (id === "images") {
      out.push(makeHead(t("Images"), String(snap.images.length)));
      if (snap.images.length === 0) {
        out.push(makeEmpty(t("No images yet")));
        return out;
      }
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
      return out;
    }

    if (id === "docs") {
      const combined = [...snap.codeFiles, ...snap.markdownDocs];
      out.push(makeHead(t("Files & Markdown"), String(combined.length)));
      if (combined.length === 0) {
        out.push(makeEmpty(t("No files referenced yet")));
        return out;
      }
      const list = document.createElement("div");
      list.className = "tp-dock-peek-list";
      for (const doc of combined.slice(0, 3)) {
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
    this.host.classList.remove("has-third-pane-dock", "is-tp-dock-revealed");
  }
}
