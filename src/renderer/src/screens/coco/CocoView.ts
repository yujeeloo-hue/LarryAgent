import { ArrowRight, ChevronLeft, ChevronRight, Ellipsis, Pencil, Play, Target, Trash2 } from "lucide";
import { createLucideIcon } from "../../ui/icons.js";
import { createLucideIcon as createOutlineIcon } from "../../ui/originalIcons.js";
import type { CocoCommand, CocoSnapshot, CocoWork, CocoReport, CocoSchedule } from "../../../../coco/types.js";
import { isActiveWork, isTerminalWork, isWorkPrioritized, USER_PRIORITY } from "../../../../coco/status.js";
import type { CocoScheduledRun } from "../../../../coco/upcomingSchedule.js";
import { OVERVIEW_ORDER, type OverviewCardId } from "../../../../coco/overviewOrder.js";
import { decisionPromptFor, QUEUED_DECISION_SUMMARY } from "../../../../coco/decisionPrompt.js";
import { createCocoIcon } from "../../ui/cocoIcon.js";
import { cocoIconMotionClock } from "../../ui/cocoIconMotion.js";
import { bindScrollFade, syncScrollFade } from "../../ui/scrollFade.js";
import overviewIcon from "../../assets/coco/overview.svg?url";
import workIcon from "../../assets/coco/work.svg?url";
import attentionIcon from "../../assets/coco/attention.svg?url";
import teammatesIcon from "../../assets/coco/teammates.svg?url";
import networkIcon from "../../assets/coco/network.svg?url";
import schedulesIcon from "../../assets/coco/schedules.svg?url";
import reportsIcon from "../../assets/coco/reports.svg?url";
import teamChatAvatarIcon from "../../assets/coco/team-chat-avatar.svg?url";
import { button, el } from "./dom.js";
import { scheduleEditor, describeCadence } from "./CocoScheduleEditor.js";
import { showCocoActivationDialog } from "./CocoActivationDialog.js";
import { CocoBudgetView } from "./CocoBudgetView.js";
import { CocoTeammateActivityView } from "./CocoTeammateActivityView.js";
import { CocoChatResizeController } from "./CocoChatResizeController.js";
import { CocoBackgroundTasksView } from "./CocoBackgroundTasksView.js";
import { CocoRecentRunsView } from "./CocoRecentRunsView.js";
import { CocoReportCalendarView } from "./CocoReportCalendarView.js";
import { CocoWorkResultView } from "./CocoWorkResultView.js";
import { cocoRuntimeLabel } from "./runtimeLabel.js";
import { syncNavBadge } from "./navBadge.js";
import { cocoActionMenuItem, mountCocoActionMenu } from "./cocoActionMenu.js";
import "../../ui/appDropdown.css";
import "../../ui/library.css";
import "./coco.css";
import { isGlobalCocoWorkspace } from "../../../../coco/teammates.js";
import { t as uiText } from "../../../../i18n/t.js";

type Page = "overview" | "work" | "attention" | "teammates" | "network" | "schedules" | "reports";
export type CocoMainData = { snapshot: CocoSnapshot; scheduled: CocoScheduledRun[]; reportNew: boolean };
export type CocoViewHandlers = {
  command(command: CocoCommand): Promise<void>;
  act(command: CocoCommand): void;
  focusComposer(): void;
  deleteSchedule(schedule: CocoSchedule): void;
  toggleSchedule?: (schedule: CocoSchedule) => void;
  saveSchedule?: (schedule: CocoSchedule) => Promise<boolean>;
  enable(): Promise<void>;
  retry(): void;
  sessionSelect(sessionId: string): void;
  teammateSessionSelect(sessionId: string): void;
  reportsViewed(): void;
  openSettings?: () => void;
  reopenChat?: () => void;
};

const statusLabel = (status: CocoWork["status"]): string => ({
  draft: uiText("Draft"),
  queued: uiText("Queued"),
  executing: uiText("Executing"),
  recovering: uiText("Recovering"),
  verifying: uiText("Verifying"),
  waiting: uiText("Waiting"),
  to_decide: uiText("To decide"),
  completed: uiText("Verified"),
  cancelled: uiText("Cancelled"),
})[status];
const image = (src: string, size = 17): HTMLImageElement => { const img = el("img"); img.src = src; img.alt = ""; img.width = size; img.height = size; img.draggable = false; return img; };
const GATED_PAGES: readonly Page[] = ["work", "attention"];
const isGatedPage = (page: Page): boolean => GATED_PAGES.includes(page);

export class CocoView {
  readonly frame = el("div", "coco-frame");
  private screen = el("section", "screen coco-screen");
  private screenHeader = el("header", "screen-header coco-screen-header");
  private headerActions = el("div", "coco-header-actions");
  private reopenChatBtn = button("", () => this.handlers.reopenChat?.());
  private reopenChatAvatarHost = el("span", "coco-team-chat-reopen-avatar");
  private root = el("div", "coco-workspace");
  private nav = el("nav", "coco-nav");
  private main = el("main", "coco-main scroll-fade");
  private mainPane = el("div", "coco-main-pane");
  private scrollFrame = 0;
  private scrollObserver: ResizeObserver | undefined;
  private mainFade: (() => void) | undefined;
  private card = el("aside", "coco-chat");
  readonly chatPane = this.card;
  private chatDetached = false;
  private chatCollapsed = false;
  private chatResize: CocoChatResizeController | undefined;
  private backgroundTasks = new CocoBackgroundTasksView();
  private recentRuns = new CocoRecentRunsView(work => this.showWork(work), () => this.scheduleScrollChrome());
  private readonly reportCalendar = new CocoReportCalendarView(id => {
    const work = this.snapshot?.work.find(item => item.id === id);
    if (work) this.showWork(work, true);
  }, () => this.scheduleScrollChrome());
  private workResults = new CocoWorkResultView({
    load: async workId => {
      if (!window.jellybot?.cocoWorkResults) throw new Error("Update the app to load saved run results.");
      return window.jellybot.cocoWorkResults(workId);
    },
    notice: text => this.setNotice(text),
    layoutChanged: () => this.scheduleScrollChrome(),
    openFile: async path => {
      if (!window.jellybot?.openFileReader) throw new Error("The file reader is unavailable.");
      return window.jellybot.openFileReader(path);
    },
  });
  private messages = el("div", "coco-messages");
  private activity = el("div", "coco-chat-activity");
  private notice = el("div", "coco-error");
  private snapshot: CocoSnapshot | undefined;
  private scheduled: CocoScheduledRun[] = [];
  private overviewCards = el("div", "coco-overview-cards");
  private cardShells = new Map<OverviewCardId, HTMLElement>();
  private cardSigs = new Map<OverviewCardId, string>();
  private overviewBanner: HTMLElement | undefined;
  private overviewRuntimeLabelEl: HTMLElement | undefined;
  private overviewErrorEl: HTMLElement | undefined;
  private reportNew = false;
  private page: Page = "overview";
  private selected: string | undefined;
  private reportReturn: { id: string; scrollTop: number } | undefined;
  private decisionDrafts = new Map<string, string>();
  private expandedScheduleId: string | undefined;
  private closeScheduleMenu: ((restoreFocus?: boolean) => void) | undefined;
  private editorOpen = false;
  private lastMain = "";
  private budgetView: CocoBudgetView | undefined;
  private teammateActivity = new CocoTeammateActivityView();
  private disabledView: HTMLElement | undefined;
  private activationNotice = el("p", "coco-error");
  private attentionNavItem: HTMLButtonElement | undefined;
  private navSlots = new Map<Page, HTMLElement>();
  private navSynced = false;
  private teammatesNode: HTMLElement | undefined;
  private networkNode: HTMLElement | undefined;
  private closeActivation: (() => void) | undefined;
  constructor(private handlers: CocoViewHandlers) {
    this.nav.setAttribute("aria-label", uiText("CoCo navigation"));
    const navItems: Array<[Page, string, string, string?]> = [
      ["overview", uiText("Overview"), overviewIcon, uiText("Work")],
      ["work", uiText("In progress"), workIcon],
      ["attention", uiText("To decide"), attentionIcon],
      ["schedules", uiText("Schedules"), schedulesIcon],
      ["reports", uiText("Reports"), reportsIcon],
      ["teammates", uiText("Teammates"), teammatesIcon, uiText("Team")],
      ["network", uiText("Co.Network"), networkIcon],
    ];
    for (const [id, title, icon, group] of navItems) {
      if (group) this.nav.append(el("div", "coco-group-label", group));
      const item = button(title, () => this.goTo(id)); item.className = "coco-nav-item"; item.dataset.page = id; item.prepend(image(icon));
      if (isGatedPage(id)) {
        const slot = el("div", "coco-nav-slot is-hidden"), inner = el("div", "coco-nav-slot-inner");
        inner.append(item); slot.append(inner); slot.inert = true; slot.setAttribute("aria-hidden", "true");
        this.navSlots.set(id, slot); this.nav.append(slot);
      } else this.nav.append(item);
      if (id === "attention") this.attentionNavItem = item;
    }
    this.notice.setAttribute("role", "alert");
    this.card.setAttribute("aria-label", uiText("CoCo chat")); this.activity.setAttribute("role", "status"); this.activity.setAttribute("aria-live", "polite"); this.card.append(this.activity, this.notice, this.messages);
    this.setTranscript(undefined);
    this.main.addEventListener("scroll", () => this.scheduleScrollChrome(), { passive: true });
    this.main.addEventListener("toggle", () => this.scheduleScrollChrome(), true);
    this.mainFade = bindScrollFade(this.main);
    this.overviewCards.addEventListener("transitionend", () => this.scheduleScrollChrome());
    this.scrollObserver = new ResizeObserver(() => this.scheduleScrollChrome()); this.scrollObserver.observe(this.main);
    const headerTitles = el("div", "coco-header-titles");
    headerTitles.append(el("h1", "screen-title", uiText("CoCo")));
    this.reopenChatBtn.className = "coco-team-chat-reopen";
    this.reopenChatBtn.hidden = true;
    this.reopenChatBtn.setAttribute("aria-label", uiText("Team Chat"));
    this.reopenChatBtn.title = uiText("Team Chat");
    this.reopenChatAvatarHost.setAttribute("aria-hidden", "true");
    this.reopenChatAvatarHost.append(image(teamChatAvatarIcon, 20));
    this.reopenChatBtn.append(this.reopenChatAvatarHost, el("span", "", uiText("Team Chat")));
    this.screenHeader.append(headerTitles, this.headerActions, this.reopenChatBtn);
    this.mainPane.append(this.main);
    this.root.append(this.nav, this.mainPane, this.card);
    this.screen.append(this.screenHeader, this.root);
    this.chatResize = new CocoChatResizeController(this.root, this.card); this.chatResize.mount();
    this.frame.replaceChildren(el("p", "coco-muted", uiText("Loading CoCo…")));
  }

  setDetachedChat(detached: boolean): void {
    if (this.chatDetached === detached) return;
    this.chatDetached = detached;
    this.screen.classList.toggle("is-chat-detached", detached);
    if (detached) {
      this.chatResize?.destroy();
      this.chatResize = undefined;
      if (this.card.parentElement === this.root) this.card.remove();
    } else {
      if (this.card.parentElement !== this.root) this.root.append(this.card);
      if (!this.chatResize) {
        this.chatResize = new CocoChatResizeController(this.root, this.card);
        this.chatResize.mount();
      }
    }
    this.syncReopenChatButton();
  }

  setChatCollapsed(collapsed: boolean): void {
    this.chatCollapsed = collapsed;
    this.syncReopenChatButton();
  }

  setReopenChatAvatar(node: HTMLElement): void {
    this.reopenChatAvatarHost.replaceChildren(node);
  }

  private syncReopenChatButton(): void {
    this.reopenChatBtn.hidden = !(this.chatDetached && this.chatCollapsed);
  }
  destroy(): void {
    this.closeScheduleMenu?.();
    this.mainFade?.(); this.scrollObserver?.disconnect(); cancelAnimationFrame(this.scrollFrame); this.backgroundTasks.destroy(); this.workResults.destroy(); this.chatResize?.destroy(); this.closeActivation?.();
  }

  captureScrollPosition(): () => void {
    const top = this.main.scrollTop;
    return () => {
      this.main.scrollTop = top;
      this.scheduleScrollChrome();
    };
  }

  setNotice(text: string): void { this.notice.textContent = text; }
  setTeammatesView(node: HTMLElement): void { this.teammatesNode = node; }
  setTeammateUsage(snapshot: LlmUsageSnapshotView): void { this.teammateActivity.setUsage(snapshot); }
  setNetworkDevicesView(node: HTMLElement): void { this.networkNode = node; }
  setActivationNotice(text: string): void { this.activationNotice.textContent = text; }
  showLoadError(message: string): void {
    this.closeScheduleMenu?.();
    this.frame.replaceChildren(el("p", "coco-error", message), button(uiText("Retry"), () => this.handlers.retry()));
  }
  setTranscript(node: HTMLElement | undefined, tasksHost?: HTMLElement): void {
    if (node) { this.messages.classList.add("is-native"); this.messages.replaceChildren(node); tasksHost?.append(this.backgroundTasks.root); return; }
    this.messages.classList.remove("is-native");
    this.messages.replaceChildren(el("h3", "", uiText("What are we building?")), el("p", "coco-muted", uiText("Share a goal. CoCo will create an actionable plan, move work forward, and verify the results.")), this.backgroundTasks.root);
  }
  showDisabled(): void {
    this.closeScheduleMenu?.();
    this.chatResize?.cancelDrag();
    this.backgroundTasks.update([]);
    if (!this.disabledView) this.disabledView = this.createDisabledView();
    if (this.frame.firstElementChild !== this.disabledView) {
      this.frame.replaceChildren(this.disabledView);
      queueMicrotask(() => cocoIconMotionClock.sync());
    }
  }
  showEnabled(): void { if (this.frame.firstElementChild !== this.screen) { this.frame.replaceChildren(this.screen); this.scheduleScrollChrome(); } }
  openActivation(): void {
    if (this.closeActivation) return;
    this.closeActivation = showCocoActivationDialog({
      owner: this.frame,
      onEnable: () => this.handlers.enable(),
      onReviewSettings: this.handlers.openSettings,
      onClose: () => {
        this.closeActivation = undefined;
        if (this.frame.firstElementChild === this.disabledView) this.disabledView?.querySelector<HTMLButtonElement>("[data-coco-enable]")?.focus();
      },
    });
  }
  private createDisabledView(): HTMLElement {
    const screen = el("section", "coco-disabled-screen");
    const welcome = el("div", "coco-disabled-welcome");
    welcome.append(createCocoIcon(64, "global"), el("h2", "", uiText("CoCo is turned off")), el("p", "coco-muted", uiText("Enable CoCo to share goals, move work forward, and follow up using your enabled scheduled tasks.")));
    const actions = el("div"), enable = button(uiText("Enable CoCo"), () => this.openActivation(), true); enable.dataset.cocoEnable = "true";
    actions.append(enable); welcome.append(actions);
    if (this.handlers.openSettings) { const review = button(uiText("Review settings"), this.handlers.openSettings); review.classList.add("coco-activation-link"); welcome.append(review); }
    this.activationNotice.setAttribute("role", "alert"); welcome.append(this.activationNotice); screen.append(welcome); return screen;
  }

  renderChat(snapshot: CocoSnapshot, chat: { activity: string }): void {
    this.snapshot = snapshot;
    this.activity.textContent = chat.activity;
    const taskScrollport = this.backgroundTasks.root.parentElement;
    const following = !!taskScrollport && taskScrollport.scrollTop + taskScrollport.clientHeight >= taskScrollport.scrollHeight - 60;
    const tasksChanged = this.backgroundTasks.update(
      (snapshot.backgroundTasks ?? []).filter(task => task.purpose !== "verify"),
    );
    if (following && tasksChanged) taskScrollport.scrollTop = taskScrollport.scrollHeight;
  }
  openWork(workId: string): void {
    const work = this.snapshot?.work.find(item => item.id === workId);
    if (!work) return;
    this.showWork(work);
  }

  private goTo(page: Page, report?: CocoReport): void {
    this.selected = undefined;
    this.reportReturn = undefined;
    if (page !== this.page) this.expandedScheduleId = undefined;
    this.page = page;
    this.editorOpen = false;
    if (page === "reports" && this.snapshot) this.reportCalendar.reset(this.snapshot.settings.timezone, report);
    this.renderMain(undefined, true);
    this.main.scrollTop = 0;
    if (report) this.reportCalendar.revealDay();
    this.syncScrollChrome();
    if (page === "reports") this.handlers.reportsViewed();
  }
  private showWork(work: CocoWork, fromReports = false): void {
    this.reportReturn = fromReports ? { id: work.id, scrollTop: this.main.scrollTop } : undefined;
    this.selected = work.id; this.editorOpen = false;
    this.renderMain(undefined, true); this.main.scrollTop = 0;
    if (fromReports) this.main.querySelector<HTMLButtonElement>(".coco-calendar-back")?.focus({ preventScroll: true });
  }
  private focusComposer(): void { this.handlers.focusComposer(); }
  private row(work: CocoWork): HTMLElement {
    const row = el("button", "coco-work-row"); row.type = "button"; row.onclick = () => this.showWork(work);
    const copy = el("div");
    const project = isGlobalCocoWorkspace(work.workspaceId)
      ? uiText("Team")
      : (this.snapshot?.workspaces.find(w => w.id === work.workspaceId)?.name ?? uiText("Unavailable project"));
    const subtitle = work.assignee ? `${project} · ${work.assignee.memberName}` : project;
    copy.append(el("strong", "", work.title), el("small", "coco-muted", subtitle));
    const badge = el("span", `coco-status ${work.status}`, statusLabel(work.status)); row.append(copy, badge); return row;
  }
  private scheduledRow(run: CocoScheduledRun): HTMLElement {
    const row = el("button", "coco-work-row is-scheduled"); row.type = "button"; row.onclick = () => this.goTo("schedules");
    const copy = el("div"), more = run.runsInWindow > 1 ? ` · ${run.runsInWindow} runs in next 12h` : "";
    copy.append(el("strong", "", run.name), el("small", "coco-muted", `${run.mode === "fixed" ? uiText("Scheduled task") : uiText("Inspection")} · ${describeCadence(run.cadence)}${more}`));
    const when = new Date(run.at), clock = when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const time = run.due ? "Due now" : when.toDateString() === new Date().toDateString() ? clock : `Tomorrow ${clock}`;
    row.append(copy, el("span", "coco-status scheduled", time)); return row;
  }
  private flowSection(s: CocoSnapshot, scheduled: CocoScheduledRun[]): HTMLElement | undefined {
    const active = s.work.filter(w => isActiveWork(w.status)), next = s.work.filter(w => ["draft", "queued", "waiting"].includes(w.status));
    const upcoming = next.length + scheduled.length;
    if (!active.length && !upcoming) return undefined;
    const section = el("section", `coco-section coco-flow${active.length ? " has-active" : ""}`), head = el("div", "coco-flow-head");
    const count = (n: number): string => `${n} item${n === 1 ? "" : "s"}`;
    head.append(el("h3", "", active.length ? uiText("Moving forward") : uiText("Up next")), el("small", "", active.length ? uiText("{length} in progress", { length: active.length }) : count(upcoming)));
    section.append(head);
    if (active.length) {
      const group = el("div", "coco-flow-group"), list = el("div", "coco-flow-list");
      list.append(...active.map(w => this.row(w))); group.append(list); section.append(group);
    }
    if (upcoming) {
      const group = el("div", "coco-flow-group"), list = el("div", "coco-flow-list");
      if (active.length) {
        const nextHead = el("div", "coco-flow-group-head");
        nextHead.append(el("h4", "", uiText("Up next")), el("small", "", count(upcoming))); group.append(nextHead);
      }
      list.append(...next.map(w => this.row(w)), ...scheduled.map(run => this.scheduledRow(run)));
      group.append(list); section.append(group);
    }
    return section;
  }
  private renderOverviewCards(
    cards: Record<OverviewCardId, { sig: string | null; build: () => HTMLElement | undefined }>,
    animate: boolean,
  ): void {
    if (this.overviewCards.parentElement !== this.main) this.main.append(this.overviewCards);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) animate = false;
    let previous: HTMLElement | null = null;
    for (const id of OVERVIEW_ORDER) {
      const spec = cards[id];
      const hasCard = spec.sig !== null;
      let shell = this.cardShells.get(id);
      if (!hasCard && (!shell || !animate)) {
        shell?.remove();
        this.cardShells.delete(id);
        this.cardSigs.delete(id);
        continue;
      }
      if (!shell) {
        shell = el("div", "coco-card-shell is-hidden"); this.cardShells.set(id, shell);
        const leaving = shell;
        shell.addEventListener("transitionend", event => {
          if (event.target === leaving && event.propertyName === "grid-template-rows" && leaving.classList.contains("is-hidden")) {
            leaving.remove();
            if (this.cardShells.get(id) === leaving) {
              this.cardShells.delete(id);
              this.cardSigs.delete(id);
            }
          }
        });
      }
      const expected: ChildNode | null = previous ? previous.nextSibling : this.overviewCards.firstChild;
      if (shell !== expected) this.overviewCards.insertBefore(shell, expected);
      previous = shell;
      if (hasCard) {
        if (this.cardSigs.get(id) !== spec.sig || !shell.firstElementChild) {
          const card = spec.build();
          if (card) {
            this.cardSigs.set(id, spec.sig!);
            if (shell.firstElementChild !== card) shell.replaceChildren(card);
          }
        }
        if (shell.classList.contains("is-hidden")) {
          if (animate) void shell.offsetHeight;
          shell.classList.remove("is-hidden"); shell.inert = false; shell.removeAttribute("aria-hidden");
        }
      } else if (!shell.classList.contains("is-hidden")) {
        this.cardSigs.delete(id);
        shell.classList.add("is-hidden"); shell.inert = true; shell.setAttribute("aria-hidden", "true");
      }
    }
  }
  private listSection(title: string, work: CocoWork[], empty = uiText("Nothing here yet"), extra: HTMLElement[] = []): HTMLElement {
    const section = el("section", "coco-section"); section.append(el("h3", "", title)); if (!work.length && !extra.length) section.append(el("p", "coco-muted", empty)); work.forEach(w => section.append(this.row(w))); section.append(...extra); return section;
  }
  private list(title: string, work: CocoWork[], empty?: string, extra?: HTMLElement[]): void { this.main.append(this.listSection(title, work, empty, extra)); }
  private syncAttentionBadge(count: number): void {
    if (this.attentionNavItem) syncNavBadge(this.attentionNavItem, uiText("To decide"), count);
  }
  private navEntryCount(page: Page, s: CocoSnapshot): number {
    if (page === "attention") return s.work.filter(w => w.status === "to_decide").length;
    return s.work.filter(w => isActiveWork(w.status) || w.status === "queued").length;
  }
  private syncNavEntries(s: CocoSnapshot): void {
    const animate = this.navSynced;
    this.navSynced = true;
    let emptied = false;
    for (const [page, slot] of this.navSlots) {
      const visible = this.navEntryCount(page, s) > 0;
      if (visible === !slot.classList.contains("is-hidden")) continue;
      const snap = !visible || !animate;
      if (snap) slot.classList.add("is-snap");
      slot.classList.toggle("is-hidden", !visible);
      slot.inert = !visible;
      if (visible) slot.removeAttribute("aria-hidden"); else slot.setAttribute("aria-hidden", "true");
      if (snap) { void slot.offsetHeight; slot.classList.remove("is-snap"); }
      if (!visible && this.page === page) emptied = true;
    }
    if (!emptied) return;
    this.page = "overview";
    this.selected = undefined;
    this.reportReturn = undefined;
  }
  private syncHeaderActionSlot(mode: "empty" | "schedules"): void {
    if (this.headerActions.dataset.mode === mode) return;
    this.headerActions.dataset.mode = mode;
    if (mode === "schedules") {
      this.headerActions.replaceChildren(button(uiText("Create scheduled task"), () => this.editSchedule()));
    } else {
      this.headerActions.replaceChildren();
    }
  }

  private resetOverviewCards(): void {
    this.overviewCards.replaceChildren();
    this.cardShells.clear();
    this.cardSigs.clear();
  }

  private syncNavSelection(): void {
    this.nav.querySelectorAll<HTMLElement>("[data-page]").forEach(n => {
      const active = n.dataset.page === this.page && !this.selected;
      n.classList.toggle("active", active);
      n.setAttribute("aria-current", active ? "page" : "false");
    });
  }

  private ensureOverviewBanner(s: CocoSnapshot, runtimeLabel: string): void {
    if (!this.overviewBanner) {
      const act = this.handlers.act;
      const banner = el("div", `coco-runtime ${s.state}`);
      const runtimeHead = el("div", "coco-runtime-heading");
      const labelEl = el("strong", "", runtimeLabel);
      runtimeHead.append(createCocoIcon(32, "work"), labelEl);
      const errorEl = el("p", "coco-muted", s.error ?? "");
      errorEl.hidden = !s.error;
      this.budgetView = new CocoBudgetView(s.budget, s.settings.dailyTokens, () => act({ type: "budget", action: "reset" }));
      const goal = button(uiText("Give CoCo a goal"), () => this.focusComposer(), true);
      goal.prepend(createLucideIcon(Target));
      this.budgetView.actions.append(goal);
      banner.append(runtimeHead, errorEl, this.budgetView.root);
      this.overviewBanner = banner;
      this.overviewRuntimeLabelEl = labelEl;
      this.overviewErrorEl = errorEl;
      return;
    }
    this.overviewBanner.className = `coco-runtime ${s.state}`;
    if (this.overviewRuntimeLabelEl && this.overviewRuntimeLabelEl.textContent !== runtimeLabel) {
      this.overviewRuntimeLabelEl.textContent = runtimeLabel;
    }
    if (this.overviewErrorEl) {
      const nextErr = s.error ?? "";
      if (this.overviewErrorEl.textContent !== nextErr) this.overviewErrorEl.textContent = nextErr;
      this.overviewErrorEl.hidden = !nextErr;
    }
    this.budgetView?.update(s.budget, s.settings.dailyTokens);
  }

  private renderOverviewPage(s: CocoSnapshot, scheduled: CocoScheduledRun[], runtimeLabel: string, animate: boolean): void {
    const act = this.handlers.act;
    this.ensureOverviewBanner(s, runtimeLabel);
    if (this.overviewBanner!.parentElement !== this.main) {
      this.main.replaceChildren(this.overviewBanner!, this.teammateActivity.root, this.overviewCards);
    }
    this.teammateActivity.update(s);
    const decideWork = s.work.filter(w => w.status === "to_decide");
    const activeFlow = s.work.filter(w => isActiveWork(w.status));
    const upcomingFlow = s.work.filter(w => ["draft", "queued", "waiting"].includes(w.status));
    const recent = s.reports[0];
    const hasRuns = Boolean(s.schedules.length || s.scheduleRuns?.length);
    const cards: Record<OverviewCardId, { sig: string | null; build: () => HTMLElement | undefined }> = {
      decide: {
        sig: decideWork.length ? JSON.stringify([decideWork, s.workspaces]) : null,
        build: () => this.listSection(uiText("To decide"), decideWork),
      },
      planning: {
        sig: s.pendingPlans?.length ? JSON.stringify(s.pendingPlans) : null,
        build: () => {
          const planning = el("section", "coco-section");
          planning.append(el("h3", "", uiText("Planning")));
          for (const request of s.pendingPlans ?? []) {
            const row = el("div", "coco-planning-row");
            row.append(
              el("span", "", request.title),
              el("small", "coco-muted", request.status === "running" ? uiText("Planning in the background") : uiText("Waiting for planning")),
              button(uiText("Cancel"), () => act({ type: "goal", id: request.requestId, action: "cancel" })),
            );
            planning.append(row);
          }
          return planning;
        },
      },
      flow: {
        sig: activeFlow.length || upcomingFlow.length || scheduled.length
          ? JSON.stringify([activeFlow, upcomingFlow, scheduled, s.workspaces])
          : null,
        build: () => this.flowSection(s, scheduled),
      },
      report: {
        sig: recent ? JSON.stringify([recent.at, s.settings.timezone, this.reportNew]) : null,
        build: () => {
          if (!recent) return undefined;
          const timezone = s.settings.timezone;
          const parts = new Intl.DateTimeFormat("en-US", { timeZone: timezone, month: "short", day: "numeric" }).formatToParts(recent.at);
          const report = button("", () => this.goTo("reports", recent)); report.className = "coco-section coco-latest-report";
          const fullDate = new Intl.DateTimeFormat("en-US", { timeZone: timezone, dateStyle: "long" }).format(recent.at);
          report.setAttribute("aria-label", `${uiText("Read daily work report for")} ${fullDate}${this.reportNew ? uiText(", unread") : ""}`);
          const date = el("time", "coco-latest-report-date"); date.dateTime = new Date(recent.at).toISOString(); date.setAttribute("aria-label", fullDate);
          date.append(el("span", "coco-latest-report-month", parts.find(part => part.type === "month")!.value.toUpperCase()), el("span", "coco-latest-report-day", parts.find(part => part.type === "day")!.value));
          const copy = el("span", "coco-latest-report-copy"), kicker = el("span", "coco-latest-report-kicker", uiText("Latest report"));
          if (this.reportNew) { const corner = el("span", "coco-latest-report-corner"); corner.setAttribute("aria-hidden", "true"); report.append(corner); }
          copy.append(kicker, el("span", "coco-latest-report-title", uiText("Daily work report")));
          const arrow = createLucideIcon(ArrowRight, { size: 16 }); arrow.classList.add("coco-latest-report-arrow"); arrow.setAttribute("aria-hidden", "true");
          report.append(date, copy, arrow); return report;
        },
      },
      runs: {
        sig: hasRuns ? JSON.stringify([s.schedules, s.scheduleRuns, s.runningScheduleIds, s.work]) : null,
        build: () => this.recentRuns.render(s),
      },
    };
    this.renderOverviewCards(cards, animate);
  }

  renderMain(data?: CocoMainData, force = false): void {
    this.scheduleScrollChrome();
    if (data) { this.snapshot = data.snapshot; this.scheduled = data.scheduled; this.reportNew = data.reportNew; }
    const s = this.snapshot, scheduled = this.scheduled; if (!s || this.editorOpen) return;
    this.syncAttentionBadge(s.work.filter(w => w.status === "to_decide").length);
    this.syncNavEntries(s);
    this.syncNavSelection();
    const titles: Record<Page, string> = {
      overview: uiText("Overview"),
      work: uiText("In progress"),
      attention: uiText("To decide"),
      teammates: uiText("Teammates"),
      network: uiText("Co.Network"),
      schedules: uiText("Scheduled tasks"),
      reports: uiText("Work reports"),
    };

    if (!this.selected && this.page === "overview") {
      this.closeScheduleMenu?.();
      this.syncHeaderActionSlot("empty");
      this.main.setAttribute("aria-label", titles.overview);
      const keepOverview = this.overviewBanner?.parentElement === this.main && this.overviewCards.parentElement === this.main;
      if (!keepOverview) {
        this.resetOverviewCards();
      }
      this.renderOverviewPage(s, scheduled, cocoRuntimeLabel(s), keepOverview);
      this.lastMain = "overview";
      return;
    }

    if (!this.selected && this.page === "reports") {
      this.closeScheduleMenu?.();
      this.syncHeaderActionSlot("empty");
      this.main.setAttribute("aria-label", titles.reports);
      this.reportCalendar.update(s);
      if (this.reportCalendar.root.parentElement !== this.main) {
        this.resetOverviewCards();
        this.main.replaceChildren(this.reportCalendar.root);
      }
      this.lastMain = "reports";
      return;
    }

    if (!this.selected && this.page === "teammates") {
      this.closeScheduleMenu?.();
      this.syncHeaderActionSlot("empty");
      this.main.setAttribute("aria-label", titles.teammates);
      if (this.teammatesNode && this.teammatesNode.parentElement !== this.main) {
        this.resetOverviewCards();
        this.main.replaceChildren(this.teammatesNode);
      }
      this.lastMain = "teammates";
      return;
    }

    if (!this.selected && this.page === "network") {
      this.closeScheduleMenu?.();
      this.syncHeaderActionSlot("empty");
      this.main.setAttribute("aria-label", titles.network);
      if (this.networkNode && this.networkNode.parentElement !== this.main) {
        this.resetOverviewCards();
        this.main.replaceChildren(this.networkNode);
      }
      this.lastMain = "network";
      return;
    }

    // Scoped key for detail / work / attention / schedules so unrelated fields never redraw these pages
    const key = this.selected
      ? JSON.stringify([
          "detail",
          this.selected,
          s.work.find(w => w.id === this.selected),
          s.verifications.filter(v => v.workId === this.selected),
          s.attempts.filter(a => a.workId === this.selected),
          s.toolApprovals?.filter(a => a.workId === this.selected),
          s.settings.timezone,
        ])
      : this.page === "work"
        ? JSON.stringify(["work", s.work.filter(w => isActiveWork(w.status) || w.status === "queued"), s.workspaces])
        : this.page === "attention"
          ? JSON.stringify(["attention", s.work.filter(w => w.status === "to_decide"), s.workspaces])
          : JSON.stringify(["schedules", s.schedules, s.runningScheduleIds, s.workspaces, s.workspaceOptions]);
    if (!force && key === this.lastMain) return;
    this.lastMain = key;
    this.closeScheduleMenu?.();
    this.resetOverviewCards();
    this.main.replaceChildren();
    if (this.selected) {
      this.syncHeaderActionSlot("empty");
      const work = s.work.find(w => w.id === this.selected);
      if (work) {
        this.main.setAttribute("aria-label", work.title);
        this.detail(work);
        return;
      }
      this.selected = undefined;
      this.reportReturn = undefined;
      this.renderMain(undefined, true);
      return;
    }
    this.main.setAttribute("aria-label", titles[this.page]);
    this.syncHeaderActionSlot(this.page === "schedules" ? "schedules" : "empty");
    if (this.page === "work") this.list(uiText("Active & queued"), s.work.filter(w => isActiveWork(w.status) || w.status === "queued"));
    else if (this.page === "attention") this.list("Waiting for your decision", s.work.filter(w => w.status === "to_decide"));
    else if (this.page === "schedules") this.main.append(this.scheduleList(s));
  }
  private scheduleList(snapshot: CocoSnapshot): HTMLElement {
    if (!snapshot.schedules.some(schedule => schedule.id === this.expandedScheduleId)) this.expandedScheduleId = undefined;
    if (!snapshot.schedules.length) {
      return el("p", "coco-muted", uiText("CoCo can create scheduled tasks to follow your goals. You can also add one here."));
    }
    const list = el("ul", "coco-section coco-schedule-list");
    list.setAttribute("aria-label", uiText("Scheduled tasks"));
    const projectName = (id: string): string => isGlobalCocoWorkspace(id)
      ? uiText("Team")
      : (snapshot.workspaceOptions ?? snapshot.workspaces).find(project => project.id === id)?.name ?? uiText("Unavailable project");
    let collapseOpen: (() => void) | undefined;

    for (const [index, schedule] of snapshot.schedules.entries()) {
      const row = el("li", "coco-schedule-row"), line = el("div", "coco-schedule-row-line");
      const details = el("div", "coco-schedule-row-details");
      details.id = `coco-schedule-details-${index}`;
      const projects = schedule.scope.all ? uiText("All current and future projects") : schedule.scope.workspaceIds.map(projectName).join(", ");
      details.append(
        el("p", "coco-schedule-objective", schedule.objective),
        el("p", "coco-muted", uiText("Scope: {projects}. Access: Larry Agent Full permissions. Global exclusions and existing tool approvals apply.", { projects })),
      );
      if (schedule.scope.excludedWorkspaceIds.length) {
        details.append(el("p", "coco-muted", uiText("Excluded projects: {value}", { value: schedule.scope.excludedWorkspaceIds.map(projectName).join(", ") })));
      }

      const switchTarget = el("label", "coco-schedule-row-switch"), toggle = el("input", "library-switch");
      toggle.type = "checkbox";
      toggle.checked = schedule.confirmed && schedule.enabled;
      toggle.setAttribute("role", "switch");
      toggle.setAttribute("aria-label", uiText("Enable {name}", { name: schedule.name }));
      toggle.onchange = () => {
        toggle.checked = schedule.confirmed && schedule.enabled;
        if (this.handlers.toggleSchedule) this.handlers.toggleSchedule(schedule);
        else this.handlers.act({ type: "schedule", action: schedule.confirmed ? "toggle" : "confirm", id: schedule.id });
      };
      switchTarget.append(toggle);

      const summary = el("div", "coco-schedule-row-summary");
      const cadence = describeCadence(schedule.cadence);
      summary.append(el("strong", "", schedule.name), el("small", "coco-muted", schedule.mode === "fixed" ? cadence : `Inspect · ${cadence}`));
      const disclosed = (expanded: boolean): void => {
        details.hidden = !expanded;
        expand.setAttribute("aria-expanded", String(expanded));
        expand.setAttribute("aria-label", `${uiText(expanded ? "Hide details" : "Show details")} · ${schedule.name}`);
      };
      const expand = button("", () => {
        const opening = this.expandedScheduleId !== schedule.id;
        collapseOpen?.();
        this.expandedScheduleId = opening ? schedule.id : undefined;
        collapseOpen = opening ? () => disclosed(false) : undefined;
        if (opening) disclosed(true);
      });
      expand.classList.add("coco-schedule-row-expand");
      expand.setAttribute("aria-controls", details.id);
      expand.append(createOutlineIcon(ChevronRight, { size: 14 }));
      const expanded = this.expandedScheduleId === schedule.id;
      disclosed(expanded);
      if (expanded) collapseOpen = () => disclosed(false);
      summary.onclick = () => { expand.focus({ preventScroll: true }); expand.click(); };

      const actions = el("div", "coco-schedule-row-actions");
      const edit = button(uiText("Edit"), () => this.editSchedule(schedule.id));
      const running = snapshot.runningScheduleIds?.includes(schedule.id) ?? false;
      const more = button("", () => this.showScheduleMenu(more, schedule, running));
      more.classList.add("coco-schedule-row-more");
      more.setAttribute("aria-label", uiText("More actions for {name}", { name: schedule.name }));
      more.setAttribute("aria-haspopup", "menu");
      more.setAttribute("aria-expanded", "false");
      edit.prepend(createOutlineIcon(Pencil, { size: 14 }));
      more.prepend(createOutlineIcon(Ellipsis, { size: 14 }));
      actions.append(edit, more);
      line.append(switchTarget, summary, actions, expand);
      row.append(line, details);
      list.append(row);
    }
    return list;
  }
  private showScheduleMenu(anchor: HTMLButtonElement, schedule: CocoSchedule, running: boolean): void {
    const wasOpen = anchor.getAttribute("aria-expanded") === "true";
    this.closeScheduleMenu?.(wasOpen);
    if (wasOpen) return;

    const menu = el("div", "app-dropdown-menu coco-action-menu coco-schedule-action-menu");
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", uiText("More actions for {name}", { name: schedule.name }));
    const run = cocoActionMenuItem(Play, uiText(running ? "Running…" : "Run now"), () => {
      this.closeScheduleMenu?.(true);
      this.handlers.act({ type: "schedule", action: "run", id: schedule.id });
    });
    run.disabled = running;
    if (running) run.title = uiText("This scheduled task is running now");
    const remove = cocoActionMenuItem(Trash2, uiText("Delete"), () => {
      this.closeScheduleMenu?.(true);
      this.handlers.deleteSchedule(schedule);
    }, true);
    menu.append(run, remove);
    this.closeScheduleMenu = mountCocoActionMenu(anchor, menu, () => { this.closeScheduleMenu = undefined; });
  }
  private scheduleScrollChrome(): void {
    if (this.scrollFrame) return;
    this.scrollFrame = requestAnimationFrame(() => { this.scrollFrame = 0; this.syncScrollChrome(); });
  }
  private syncScrollChrome(): void {
    syncScrollFade(this.main);
  }
  private editSchedule(id?: string): void {
    if (!this.snapshot) return; this.editorOpen = true;
    this.closeScheduleMenu?.();
    this.syncHeaderActionSlot("empty");
    const close = (): void => { this.editorOpen = false; this.renderMain(undefined, true); };
    const editor = scheduleEditor(this.snapshot, this.snapshot.schedules.find(s => s.id === id), async schedule => {
      if (this.handlers.saveSchedule) {
        const saved = await this.handlers.saveSchedule(schedule);
        if (saved) close();
        return;
      }
      await this.handlers.command({ type: "schedule", action: "save", schedule });
      close();
    }, close);
    this.main.setAttribute("aria-label", id ? uiText("Edit scheduled task") : uiText("Create scheduled task"));
    this.main.replaceChildren(editor);
    this.main.scrollTop = 0;
    this.syncScrollChrome();
  }
  private detail(work: CocoWork): void {
    const act = this.handlers.act;
    if (this.reportReturn) {
      const { id, scrollTop } = this.reportReturn;
      const back = button(uiText("Back to reports"), () => {
        this.selected = undefined;
        this.reportReturn = undefined;
        this.renderMain(undefined, true);
        this.main.scrollTop = scrollTop;
        this.reportCalendar.focusWork(id);
      });
      back.classList.add("coco-calendar-back");
      back.prepend(createLucideIcon(ChevronLeft, { size: 14 }));
      this.main.append(back);
    }
    const heading = el("header", "coco-work-detail-head"); heading.append(el("h1", "", work.title), el("span", `coco-status ${work.status}`, statusLabel(work.status)));
    const timezone = this.snapshot!.settings.timezone;
    const at = new Intl.DateTimeFormat("en-US", { timeZone: timezone, year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
    const project = isGlobalCocoWorkspace(work.workspaceId)
      ? uiText("Team")
      : (this.snapshot!.workspaces.find(project => project.id === work.workspaceId)?.name ?? uiText("Unavailable project"));
    this.main.append(heading, el("p", "coco-muted coco-work-detail-meta", `${project} · ${at.format(work.createdAt)} · ${timezone}`), el("p", "coco-prose coco-work-detail-objective", work.objective));
    const sessionId = work.sessionId ?? work.observeSessionId;
    if (work.assignee) {
      const ownerEl = el("p", "coco-muted coco-teammate-owner");
      if (sessionId) {
        const nameBtn = el("button", "coco-teammate-owner-link", work.assignee.memberName);
        nameBtn.type = "button";
        nameBtn.title = uiText("Open {name}'s session", { name: work.assignee.memberName });
        nameBtn.onclick = () => this.handlers.teammateSessionSelect(sessionId);
        ownerEl.append(
          document.createTextNode(uiText("Assigned to ")),
          nameBtn,
          document.createTextNode(` · ${work.assignee.reason}`),
        );
      } else {
        ownerEl.textContent = uiText("Assigned to {name} · {reason}", { name: work.assignee.memberName, reason: work.assignee.reason });
      }
      this.main.append(ownerEl);
    }
    if (work.summary) this.main.append(el("p", "coco-muted coco-work-detail-summary", work.summary === QUEUED_DECISION_SUMMARY ? uiText(QUEUED_DECISION_SUMMARY) : work.summary));
    const approval = this.snapshot?.toolApprovals?.find(a => a.workId === work.id && a.revision === work.revision && a.status === "pending");
    const actions = el("div", "coco-actions coco-work-detail-actions");
    if (!approval && !work.pendingAnswer && ["draft", "waiting", "to_decide"].includes(work.status)) actions.append(button(work.status === "draft" ? uiText("Start work") : uiText("Resume"), () => act({ type: "work", id: work.id, action: "resume" }), true));
    if (work.status === "queued" || isActiveWork(work.status)) actions.append(button(uiText("Pause"), () => act({ type: "work", id: work.id, action: "pause" })));
    if (!isTerminalWork(work.status)) {
      const prioritized = isWorkPrioritized(work);
      // "Prioritize" / "Prioritized"
      const prioritize = button(prioritized ? uiText("Prioritized") : uiText("Prioritize"), () => act({ type: "work", id: work.id, action: "priority", priority: USER_PRIORITY }));
      prioritize.disabled = prioritized;
      if (prioritized) prioritize.classList.add("is-prioritized");
      actions.append(prioritize, button(uiText("Cancel work"), () => act({ type: "work", id: work.id, action: "cancel" })));
    }
    if (sessionId) actions.append(button(uiText("Open execution task"), () => this.handlers.sessionSelect(sessionId)));
    this.main.append(actions);
    if (work.status === "to_decide" && approval) {
      const card = el("section", "coco-detail-section"), actions = el("div", "coco-actions coco-decision-actions");
      const name = this.snapshot?.mcpOptions?.find(t => t.toolName === approval.toolName);
      actions.append(button(uiText("Approve once & continue"), () => act({ type: "toolApproval", id: approval.id, action: "approve" }), true), button(uiText("Decline invocation"), () => act({ type: "toolApproval", id: approval.id, action: "deny" })));
      card.append(el("h3", "", uiText("Approve tool invocation")), el("p", "coco-prose", name ? `${name.serverName} · ${name.name}` : approval.toolName), el("p", "coco-prose", approval.reason), el("pre", "coco-prose", JSON.stringify(approval.arguments, null, 2)), actions); this.main.append(card);
    } else if (work.status === "to_decide" && work.pendingAnswer) {
      const card = el("section", "coco-detail-section");
      card.append(el("h3", "", uiText("Your decision")), el("p", "coco-prose", work.pendingAnswer));
      this.main.append(card);
    } else if (work.status === "to_decide" && work.decision) {
      const prompt = decisionPromptFor(work.decision, work.decisionPrompt);
      const card = el("section", "coco-detail-section");
      card.append(el("h3", "", uiText("Your decision")), el("p", "coco-prose", prompt.question));
      const choose = (answer: string): void => {
        const text = answer.trim();
        if (/^cancel this work$/i.test(text)) { act({ type: "work", id: work.id, action: "cancel" }); return; }
        if (/^pause this work$/i.test(text)) { act({ type: "work", id: work.id, action: "pause" }); return; }
        act({ type: "work", id: work.id, action: "resume", answer: text });
      };
      const choices = el("div", "coco-actions coco-decision-actions");
      if (prompt.allowMultiple) {
        const selected = new Set<string>();
        const submit = button(uiText("Save decision & continue"), () => choose([...selected].join(", ")), true); submit.disabled = true;
        for (const option of prompt.options) {
          const label = el("label", "coco-decision-option"), box = el("input");
          box.type = "checkbox";
          box.onchange = () => { if (box.checked) selected.add(option); else selected.delete(option); submit.disabled = !selected.size; };
          label.append(box, document.createTextNode(option));
          choices.append(label);
        }
        choices.append(submit);
      } else {
        for (const option of prompt.options) choices.append(button(option, () => choose(option), option === prompt.options[0]));
      }
      card.append(choices);
      if (prompt.allowCustom !== false) {
        const custom = el("div", "coco-decision-custom");
        const answer = el("textarea"); answer.rows = 3; answer.value = this.decisionDrafts.get(work.id) ?? ""; answer.placeholder = uiText("Or type a custom decision…");
        answer.oninput = () => { this.decisionDrafts.set(work.id, answer.value); };
        answer.setAttribute("aria-label", uiText("Custom decision"));
        const customActions = el("div", "coco-actions coco-decision-actions");
        customActions.append(button(uiText("Save custom decision & continue"), () => choose(answer.value), !prompt.options.length));
        custom.append(el("small", "coco-muted", uiText("Or write your own decision")), answer, customActions);
        card.append(custom);
      }
      this.main.append(card);
    }
    this.workResults.render(work, this.snapshot!); this.main.append(this.workResults.root);
  }
}
