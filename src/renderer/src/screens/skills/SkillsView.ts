import {
  AlertCircle, AlertTriangle, Archive, ArchiveRestore, ArrowRight, Check, ChevronDown, ChevronLeft, ChevronRight,
  Download, FilePenLine, FileText, GitMerge, History, PackagePlus, Pencil, Play, Plus, Route, Search, Sparkles, Trash2, X,
} from "lucide";
import { createLucideIcon } from "../../ui/originalIcons.js";
import { clearKeyedChildren, reconcileKeyedChildren } from "../../ui/reconcileKeyedChildren.js";
import { bindScrollFade } from "../../ui/scrollFade.js";
import "../../ui/library.css";
import allSkillsArtwork from "../../assets/skills/all-skills.svg";
import universalArtwork from "../../assets/skills/universal.svg";
import { createToolsCategoryIcon } from "../tools/toolsCategoryIcon.js";
import type { DiffLine } from "../conversation/cards/diffTypes.js";
import { createDiffLinedFileView } from "../conversation/cards/DiffLinedFileView.js";
import "../conversation/cards/content-cards.css";
import "../tools/tools.css";
import "./skills.css";
import { t } from "../../../../i18n/t.js";

export type SkillsRow = {
  id: string;
  name: string;
  enabled: boolean;
  description: string;
  body: string;
  fileCount: number;
  originLabel: string;
  projectLabel: string;
  project: string;
  usage: string;
  successRate: number | null;
  deprecated: boolean;
  supersededByName?: string;
  workflowCount?: number;
  workflowSkipped?: boolean;
};

export type SkillWorkflowRow = {
  key: string;
  skillId: string;
  skillName: string;
  projectLabel: string;
  workflowId: string;
  title: string;
  description: string;
  mode: "full" | "preflight";
  relativePath: string;
  hasTests: boolean;
  testCount: number;
  source: string;
  testing?: boolean;
  testReport?: SkillWorkflowTestReport | null;
};

export type SkillWorkflowEvaluationRow = {
  skillId: string;
  skillName: string;
  status: "skipped" | "proposed" | "failed";
  statusLabel: string;
  reason: string;
  meta: string;
  compiling?: boolean;
};

export type SkillSuggestionRow = {
  id: string;
  kind?: "patch" | "update" | "merge" | "deprecate";
  title: string;
  reason: string;
  meta: string;
  stale: boolean;
  changes: { name: string; diff: DiffLine[] }[];
};

export type SkillCurationRow = {
  text: string;
  running: boolean;
  kind?: "idle" | "success" | "partial" | "error";
  primary?: string;
  detail?: string;
  percent?: number;
  jump?: { label: string; target: "suggestions" | "workflows" };
  showBar?: boolean;
};

type LibraryTab = "installed" | "workflows" | "suggestions";
let nextViewId = 0;

export class SkillsView {
  readonly root: HTMLElement;
  private readonly viewId = `skills-${++nextViewId}`;
  private readonly searchInput: HTMLInputElement;
  private readonly nav: HTMLElement;
  private readonly listEl: HTMLElement;
  private readonly body: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly countEl: HTMLElement;
  private readonly installedTab: HTMLButtonElement;
  private readonly workflowsTab: HTMLButtonElement;
  private readonly workflowsCount: HTMLElement;
  private readonly suggestionsTab: HTMLButtonElement;
  private readonly installedSection: HTMLElement;
  private readonly workflowsSection: HTMLElement;
  private readonly workflowsList: HTMLElement;
  private readonly evaluatedSection: HTMLElement;
  private readonly evaluatedList: HTMLElement;
  private readonly evaluatedCount: HTMLElement;
  private readonly suggestionsSection: HTMLElement;
  private readonly suggestionsList: HTMLElement;
  private readonly suggestionsCount: HTMLElement;
  private readonly deprecatedSection: HTMLElement;
  private readonly deprecatedToggle: HTMLButtonElement;
  private readonly deprecatedList: HTMLElement;
  private readonly deprecatedCount: HTMLElement;
  private readonly curateBtn: HTMLButtonElement;
  private readonly curateStrip: HTMLElement;
  private readonly curateIconEl: HTMLElement;
  private readonly curatePrimaryEl: HTMLElement;
  private readonly curateDetailEl: HTMLElement;
  private readonly curateActionsEl: HTMLElement;
  private readonly curateBarEl: HTMLElement;
  private readonly curateBarFillEl: HTMLElement;
  private readonly cardFadeDisposers = new WeakMap<Element, () => void>();
  private readonly bodyFadeDispose: () => void;
  private skills: SkillsRow[] = [];
  private catalog: SkillsRow[] = [];
  private deprecatedSkills: SkillsRow[] = [];
  private workflowRows: SkillWorkflowRow[] = [];
  private evaluationRows: SkillWorkflowEvaluationRow[] = [];
  private scope = "*";
  private tab: LibraryTab = "installed";
  private emptyMessage = "No skills installed";
  private curationRunning = false;
  private curationErrorShown = false;
  private curateIconState = "";
  private curateActionsSig = "";
  private deprecatedOpen = false;
  private busy = false;
  private readonly expandedIds = new Set<string>();
  private readonly expandedWorkflowKeys = new Set<string>();
  private readonly expandedSuggestionIds = new Set<string>();
  private onQueryChange: ((query: string) => void) | null = null;
  private onAdd: (() => void) | null = null;
  private onInstallZip: (() => void) | null = null;
  private onEdit: ((id: string) => void) | null = null;
  private onRemove: ((id: string) => void) | null = null;
  private onToggle: ((id: string, enabled: boolean) => void) | null = null;
  private onHistory: ((id: string) => void) | null = null;
  private onDeprecate: ((id: string, deprecated: boolean) => void) | null = null;
  private onResolveSuggestion: ((id: string, decision: "accept" | "reject") => void) | null = null;
  private onCurateNow: (() => void) | null = null;
  private onCancelCuration: (() => void) | null = null;
  private onDismissCuration: (() => void) | null = null;
  private onTestWorkflow: ((skillId: string, workflowId: string) => void) | null = null;
  private onCompileWorkflow: ((skillId: string) => void) | null = null;

  constructor() {
    this.root = document.createElement("section");
    this.root.className = "screen tools-screen tools-nav-screen skills-screen";
    const header = document.createElement("header");
    header.className = "screen-header tools-header";
    const titles = document.createElement("div");
    titles.className = "tools-header-titles";
    titles.innerHTML = `<h1 class="screen-title">${t("Skills")}</h1>`;
    const actions = document.createElement("div");
    actions.className = "skills-header-actions";
    const searchField = document.createElement("label");
    searchField.className = "tools-search-field";
    const searchLabel = document.createElement("span");
    searchLabel.className = "sr-only";
    searchLabel.textContent = t("Search skills");
    const searchWrap = document.createElement("div");
    searchWrap.className = "tools-search-wrap";
    const searchIcon = document.createElement("span");
    searchIcon.className = "tools-search-icon";
    searchIcon.setAttribute("aria-hidden", "true");
    searchIcon.append(createLucideIcon(Search, { size: 14 }));
    this.searchInput = document.createElement("input");
    this.searchInput.className = "tools-search-input";
    this.searchInput.type = "search";
    this.searchInput.placeholder = t("Search skills");
    this.searchInput.autocomplete = "off";
    this.searchInput.spellcheck = false;
    this.searchInput.addEventListener("input", () => {
      this.onQueryChange?.(this.searchInput.value);
    });
    searchWrap.append(searchIcon, this.searchInput);
    searchField.append(searchLabel, searchWrap);
    actions.append(searchField);
    header.append(titles, actions);

    const layout = document.createElement("div");
    layout.className = "tools-layout";
    this.nav = document.createElement("nav");
    this.nav.className = "tools-categories skills-categories";
    this.nav.setAttribute("aria-label", t("Skill scopes"));
    this.nav.setAttribute("role", "tablist");
    this.nav.setAttribute("aria-orientation", "vertical");
    this.nav.addEventListener("keydown", (event) => {
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      const tabs = [...this.nav.querySelectorAll<HTMLButtonElement>("button")];
      const index = tabs.indexOf(event.target as HTMLButtonElement);
      if (index < 0 || this.busy) return;
      event.preventDefault();
      const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
        : (index + (event.key === "ArrowDown" ? 1 : -1) + tabs.length) % tabs.length;
      tabs[next]?.click();
      this.nav.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
    });
    this.body = document.createElement("div");
    this.body.className = "tools-content skills-content scroll-fade";
    this.bodyFadeDispose = bindScrollFade(this.body);
    this.body.id = `${this.viewId}-scope-panel`;
    this.body.setAttribute("role", "tabpanel");
    this.statusEl = document.createElement("p");
    this.statusEl.className = "tools-status";
    this.statusEl.hidden = true;
    this.statusEl.setAttribute("role", "status");

    this.curateBtn = actionButton(t("Curate now"), Sparkles, "tools-mcp-add-btn skills-install-btn skills-curate-btn", () => this.onCurateNow?.());
    const installBtn = actionButton(t("Install ZIP"), PackagePlus, "tools-mcp-add-btn skills-install-btn", () => this.onInstallZip?.());
    const addBtn = actionButton(t("Add skill"), Plus, "tools-mcp-add-btn action-primary", () => this.onAdd?.());
    const libraryActions = document.createElement("div");
    libraryActions.className = "skills-library-actions";
    libraryActions.append(this.curateBtn, installBtn, addBtn);

    const library = document.createElement("section");
    library.className = "skills-library";
    library.setAttribute("aria-label", t("Skill library"));
    const tabs = document.createElement("div");
    tabs.className = "skills-library-tabs";
    const tablist = document.createElement("div");
    tablist.className = "skills-tabs-list";
    tablist.setAttribute("role", "tablist");
    tablist.setAttribute("aria-label", t("Skill library views"));
    this.countEl = document.createElement("span");
    this.countEl.className = "skills-count";
    this.workflowsCount = document.createElement("span");
    this.workflowsCount.className = "skills-count";
    this.suggestionsCount = document.createElement("span");
    this.suggestionsCount.className = "skills-count";
    this.installedTab = textButton(t("Installed"), Download, "skills-library-tab", () => this.selectTab("installed"));
    this.installedTab.append(this.countEl);
    this.workflowsTab = textButton(t("Workflows"), Route, "skills-library-tab", () => this.selectTab("workflows"));
    this.workflowsTab.append(this.workflowsCount);
    this.suggestionsTab = textButton(t("Suggestions"), Sparkles, "skills-library-tab", () => this.selectTab("suggestions"));
    this.suggestionsTab.append(this.suggestionsCount);
    const tabEntries = [
      [this.installedTab, "installed"],
      [this.workflowsTab, "workflows"],
      [this.suggestionsTab, "suggestions"],
    ] as const;
    for (const [button, key] of tabEntries) {
      button.id = `${this.viewId}-${key}-tab`;
      button.setAttribute("role", "tab");
      button.setAttribute("aria-controls", `${this.viewId}-${key}-panel`);
      button.addEventListener("keydown", (event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key) || this.busy) return;
        event.preventDefault();
        const order: readonly LibraryTab[] = ["installed", "workflows", "suggestions"];
        const current = order.indexOf(this.tab);
        const next =
          event.key === "Home"
            ? order[0]!
            : event.key === "End"
              ? order[order.length - 1]!
              : event.key === "ArrowRight"
                ? order[(current + 1) % order.length]!
                : order[(current - 1 + order.length) % order.length]!;
        this.selectTab(next);
        const focusBtn =
          next === "installed"
            ? this.installedTab
            : next === "workflows"
              ? this.workflowsTab
              : this.suggestionsTab;
        focusBtn.focus();
      });
    }
    tablist.append(this.installedTab, this.workflowsTab, this.suggestionsTab);
    tabs.append(tablist, libraryActions);
    this.installedSection = document.createElement("div");
    this.installedSection.className = "skills-installed-panel";
    this.workflowsSection = document.createElement("div");
    this.workflowsSection.className = "skills-workflows-section";
    this.suggestionsSection = document.createElement("div");
    this.suggestionsSection.className = "skills-suggestions-section";
    for (const [panel, key] of [
      [this.installedSection, "installed"],
      [this.workflowsSection, "workflows"],
      [this.suggestionsSection, "suggestions"],
    ] as const) {
      panel.id = `${this.viewId}-${key}-panel`;
      panel.setAttribute("role", "tabpanel");
      panel.setAttribute("aria-labelledby", `${this.viewId}-${key}-tab`);
    }
    this.listEl = document.createElement("div");
    this.listEl.className = "tools-mcp-list skills-installed-list";
    this.installedSection.append(this.listEl);
    this.workflowsList = document.createElement("div");
    this.workflowsList.className = "tools-mcp-list skills-workflows-list";
    this.evaluatedSection = document.createElement("section");
    this.evaluatedSection.className = "skills-wf-eval-section";
    const evalHead = document.createElement("div");
    evalHead.className = "skills-wf-eval-head";
    const evalTitle = document.createElement("h3");
    evalTitle.className = "skills-wf-eval-title";
    evalTitle.textContent = t("Auto-compilation log");
    this.evaluatedCount = document.createElement("span");
    this.evaluatedCount.className = "skills-count";
    evalHead.append(evalTitle, this.evaluatedCount);
    this.evaluatedList = document.createElement("div");
    this.evaluatedList.className = "tools-mcp-list skills-wf-eval-list";
    this.evaluatedSection.append(evalHead, this.evaluatedList);
    this.workflowsSection.append(this.workflowsList, this.evaluatedSection);
    this.suggestionsList = document.createElement("div");
    this.suggestionsList.className = "tools-mcp-list";
    this.suggestionsSection.append(this.suggestionsList);

    this.deprecatedSection = document.createElement("section");
    this.deprecatedSection.className = "skills-deprecated-section";
    this.deprecatedToggle = textButton(t("Deprecated"), ChevronDown, "skills-section-toggle", () => {
      this.deprecatedOpen = !this.deprecatedOpen;
      this.deprecatedList.hidden = !this.deprecatedOpen;
      this.deprecatedToggle.setAttribute("aria-expanded", String(this.deprecatedOpen));
    });
    this.deprecatedToggle.setAttribute("aria-expanded", "false");
    this.deprecatedCount = document.createElement("span");
    this.deprecatedCount.className = "skills-count";
    this.deprecatedToggle.append(this.deprecatedCount);
    this.deprecatedList = document.createElement("div");
    this.deprecatedList.className = "tools-mcp-list";
    this.deprecatedList.hidden = true;
    this.deprecatedSection.append(this.deprecatedToggle, this.deprecatedList);
    this.installedSection.append(this.deprecatedSection);

    this.curateStrip = document.createElement("div");
    this.curateStrip.className = "skills-curate-strip";
    this.curateStrip.setAttribute("role", "status");
    this.curateStrip.setAttribute("aria-live", "polite");
    this.curateStrip.hidden = true;
    const curateRowEl = document.createElement("div");
    curateRowEl.className = "skills-curate-row";
    const curateMainEl = document.createElement("div");
    curateMainEl.className = "skills-curate-main";
    this.curateIconEl = document.createElement("span");
    this.curateIconEl.className = "skills-curate-icon";
    this.curateIconEl.setAttribute("aria-hidden", "true");
    const curateTextEl = document.createElement("p");
    curateTextEl.className = "skills-curate-text";
    this.curatePrimaryEl = document.createElement("span");
    this.curatePrimaryEl.className = "skills-curate-primary";
    this.curateDetailEl = document.createElement("span");
    this.curateDetailEl.className = "skills-curate-detail";
    curateTextEl.append(this.curatePrimaryEl, this.curateDetailEl);
    curateMainEl.append(this.curateIconEl, curateTextEl);
    this.curateActionsEl = document.createElement("div");
    this.curateActionsEl.className = "skills-curate-actions";
    curateRowEl.append(curateMainEl, this.curateActionsEl);
    this.curateBarEl = document.createElement("div");
    this.curateBarEl.className = "skills-curate-bar";
    this.curateBarEl.setAttribute("role", "progressbar");
    this.curateBarEl.setAttribute("aria-valuemin", "0");
    this.curateBarEl.setAttribute("aria-valuemax", "100");
    this.curateBarFillEl = document.createElement("span");
    this.curateBarFillEl.className = "skills-curate-bar-fill";
    this.curateBarEl.append(this.curateBarFillEl);
    this.curateStrip.append(curateRowEl, this.curateBarEl);

    library.append(tabs, this.curateStrip, this.installedSection, this.workflowsSection, this.suggestionsSection);
    this.body.append(this.statusEl, library);
    layout.append(this.nav, this.body);
    this.root.append(header, layout);
    this.setCuration({ text: t("Not reviewed yet"), running: false, kind: "idle" });
    this.setWorkflows([], []);
    this.setSuggestions([]);
    this.setSkills([]);
    this.selectTab("installed");
  }

  setOnHistory(handler: ((id: string) => void) | null): void {
    this.onHistory = handler;
  }

  setOnDeprecate(handler: ((id: string, deprecated: boolean) => void) | null): void {
    this.onDeprecate = handler;
  }

  setOnResolveSuggestion(
    handler: ((id: string, decision: "accept" | "reject") => void) | null,
  ): void {
    this.onResolveSuggestion = handler;
  }

  setOnCurateNow(handler: (() => void) | null): void {
    this.onCurateNow = handler;
  }

  setOnCancelCuration(handler: (() => void) | null): void {
    this.onCancelCuration = handler;
  }

  setOnDismissCuration(handler: (() => void) | null): void {
    this.onDismissCuration = handler;
  }

  setOnTestWorkflow(
    handler: ((skillId: string, workflowId: string) => void) | null,
  ): void {
    this.onTestWorkflow = handler;
  }

  setOnCompileWorkflow(handler: ((skillId: string) => void) | null): void {
    this.onCompileWorkflow = handler;
  }

  setWorkflows(
    workflows: SkillWorkflowRow[],
    evaluated: SkillWorkflowEvaluationRow[],
  ): void {
    this.workflowRows = workflows;
    this.evaluationRows = evaluated;
    this.workflowsCount.textContent = String(workflows.length);
    const validKeys = new Set(workflows.map((w) => w.key));
    for (const key of this.expandedWorkflowKeys) {
      if (!validKeys.has(key)) this.expandedWorkflowKeys.delete(key);
    }
    this.renderWorkflows();
    this.setBusy(this.busy);
  }

  setCuration(row: SkillCurationRow): void {
    this.curationRunning = row.running;
    this.curateBtn.classList.toggle("is-curating", row.running);
    const labelSpan = this.curateBtn.querySelector<HTMLElement>(".skills-action-label");
    const firstChild = this.curateBtn.firstElementChild;
    if (row.running) {
      if (!firstChild || !firstChild.classList.contains("skills-curate-spinner")) {
        const spinner = document.createElement("span");
        spinner.className = "skills-curate-spinner";
        spinner.setAttribute("aria-hidden", "true");
        if (firstChild && firstChild !== labelSpan) firstChild.replaceWith(spinner);
        else this.curateBtn.prepend(spinner);
      }
    } else if (!firstChild || firstChild.classList.contains("skills-curate-spinner")) {
      const icon = createLucideIcon(Sparkles, { size: 14 });
      if (firstChild && firstChild !== labelSpan) firstChild.replaceWith(icon);
      else this.curateBtn.prepend(icon);
    }
    setActionLabel(this.curateBtn, row.running ? t("Curating…") : t("Curate now"));

    const visible = Boolean(row.running || row.showBar || row.kind === "error" || row.kind === "partial");
    if (!visible) {
      this.curateStrip.hidden = true;
      if (this.curationErrorShown) {
        this.curationErrorShown = false;
        this.setStatus(null);
      }
      this.setBusy(this.busy);
      return;
    }

    if (this.curationErrorShown) {
      this.curationErrorShown = false;
      this.setStatus(null);
    }

    const status = row.running
      ? "running"
      : row.kind === "error"
        ? "error"
        : row.kind === "partial"
          ? "partial"
          : "completed";
    this.curateStrip.hidden = false;
    this.curateStrip.dataset.status = status;

    this.renderCurateIcon(status);
    this.curatePrimaryEl.textContent = row.primary ?? row.text;
    this.curateDetailEl.textContent = row.detail ? ` · ${row.detail}` : "";

    const pct = Math.max(0, Math.min(100, Math.round(row.percent ?? (row.running ? 8 : 100))));
    this.curateBarFillEl.style.setProperty("--progress", `${pct}%`);
    this.curateBarEl.setAttribute("aria-valuenow", String(pct));

    this.renderCurateActions(row);
    this.setBusy(this.busy);
  }

  private renderCurateIcon(status: "running" | "completed" | "partial" | "error"): void {
    if (this.curateIconState === status) return;
    this.curateIconState = status;
    this.curateIconEl.className = "skills-curate-icon";
    if (status === "running") {
      const spin = document.createElement("span");
      spin.className = "skills-curate-spinner";
      this.curateIconEl.replaceChildren(spin);
    } else if (status === "completed") {
      this.curateIconEl.classList.add("is-success");
      this.curateIconEl.replaceChildren(createLucideIcon(Check, { size: 13, strokeWidth: 2.2 }));
    } else if (status === "partial") {
      this.curateIconEl.classList.add("is-warn");
      this.curateIconEl.replaceChildren(createLucideIcon(AlertTriangle, { size: 13 }));
    } else {
      this.curateIconEl.classList.add("is-error");
      this.curateIconEl.replaceChildren(createLucideIcon(AlertCircle, { size: 13 }));
    }
  }

  private renderCurateActions(row: SkillCurationRow): void {
    const sig = row.running
      ? "running"
      : `done:${row.jump ? `${row.jump.target}:${row.jump.label}` : ""}`;
    if (this.curateActionsSig === sig) return;
    this.curateActionsSig = sig;
    const actions: HTMLElement[] = [];
    if (row.running) {
      const stopBtn = document.createElement("button");
      stopBtn.type = "button";
      stopBtn.className = "action-ghost is-danger skills-curate-action";
      stopBtn.textContent = t("Stop");
      stopBtn.addEventListener("click", () => this.onCancelCuration?.());
      actions.push(stopBtn);
    } else {
      if (row.jump) {
        const target = row.jump.target;
        const jumpBtn = document.createElement("button");
        jumpBtn.type = "button";
        jumpBtn.className = "action-ghost skills-curate-action is-accent";
        jumpBtn.append(
          document.createTextNode(row.jump.label),
          createLucideIcon(ArrowRight, { size: 12 }),
        );
        jumpBtn.addEventListener("click", () => this.selectTab(target));
        actions.push(jumpBtn);
      }
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "action-ghost skills-curate-action is-icon";
      closeBtn.title = t("Dismiss");
      closeBtn.setAttribute("aria-label", t("Dismiss"));
      closeBtn.append(createLucideIcon(X, { size: 13 }));
      closeBtn.addEventListener("click", () => {
        this.curateStrip.hidden = true;
        this.onDismissCuration?.();
      });
      actions.push(closeBtn);
    }
    this.curateActionsEl.replaceChildren(...actions);
  }

  setDeprecated(skills: SkillsRow[]): void {
    this.deprecatedSkills = skills;
    this.renderNavigation();
    this.renderLibrary();
  }

  setSuggestions(rows: SkillSuggestionRow[]): void {
    this.suggestionsCount.textContent = String(rows.length);
    const ids = new Set(rows.map((row) => row.id));
    for (const id of this.expandedSuggestionIds) if (!ids.has(id)) this.expandedSuggestionIds.delete(id);
    reconcileKeyedChildren(this.suggestionsList, rows, {
      key: (row) => row.id,
      signature: (row) => JSON.stringify(row),
      create: (row) => this.buildSuggestion(row),
      update: (el, row) => {
        const next = this.buildSuggestion(row);
        el.className = next.className;
        el.replaceChildren(...Array.from(next.childNodes));
      },
      empty: {
        key: "no-suggestions",
        create: () => {
          const empty = document.createElement("p");
          empty.className = "tools-mcp-empty";
          empty.textContent = t("No suggestions.");
          return empty;
        },
      },
    });
    this.setBusy(this.busy);
  }

  setOnQueryChange(handler: ((query: string) => void) | null): void {
    this.onQueryChange = handler;
  }


  setOnAdd(handler: (() => void) | null): void {
    this.onAdd = handler;
  }

  setOnInstallZip(handler: (() => void) | null): void {
    this.onInstallZip = handler;
  }

  setOnEdit(handler: ((id: string) => void) | null): void {
    this.onEdit = handler;
  }

  setOnRemove(handler: ((id: string) => void) | null): void {
    this.onRemove = handler;
  }

  setOnToggle(handler: ((id: string, enabled: boolean) => void) | null): void {
    this.onToggle = handler;
  }

  setBusy(busy: boolean): void {
    this.busy = busy;
    this.root.classList.toggle("is-busy", busy);
    this.root.setAttribute("aria-busy", String(busy));
    this.root.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button, input").forEach((el) => {
      el.disabled = busy;
      if (el.matches(".skills-header-actions button, .skills-library-actions button")) {
        el.setAttribute("aria-busy", String(busy));
      }
    });
    this.curateBtn.disabled = busy || this.curationRunning;
    this.root.querySelectorAll<HTMLButtonElement>("[data-stale-accept], [data-wf-disabled]").forEach((el) => {
      el.disabled = true;
    });
  }

  setStatus(message: string | null, kind: "info" | "error" = "info"): void {
    if (!message) {
      this.statusEl.hidden = true;
      this.statusEl.textContent = "";
      this.statusEl.classList.remove("is-error");
      return;
    }
    this.statusEl.hidden = false;
    this.statusEl.textContent = message;
    this.statusEl.classList.toggle("is-error", kind === "error");
  }

  dispose(): void {
    const disposeCardFade = (el: Element): void => {
      this.cardFadeDisposers.get(el)?.();
      this.cardFadeDisposers.delete(el);
    };
    clearKeyedChildren(this.listEl, disposeCardFade);
    clearKeyedChildren(this.deprecatedList, disposeCardFade);
    this.bodyFadeDispose();
  }

  private disposeCardFade(card: Element): void {
    this.cardFadeDisposers.get(card)?.();
    this.cardFadeDisposers.delete(card);
  }

  setSkills(
    skills: SkillsRow[],
    options?: {
      emptyMessage?: string;
      allSkills?: SkillsRow[];
      deprecated?: SkillsRow[];
    },
  ): void {
    this.skills = skills;
    this.catalog = options?.allSkills ?? skills;
    if (options?.deprecated !== undefined) {
      this.deprecatedSkills = options.deprecated;
    }
    this.emptyMessage = options?.emptyMessage ?? "No skills installed";
    const ids = new Set(this.catalog.map((skill) => skill.id));
    for (const id of this.expandedIds) if (!ids.has(id)) this.expandedIds.delete(id);
    const scopes = new Set(this.catalog.map((skill) => skill.project));
    if (this.scope !== "*" && this.scope !== "" && !scopes.has(this.scope)) this.scope = "*";
    this.renderNavigation();
    this.renderLibrary();
  }

  private selectTab(tab: LibraryTab): void {
    this.tab = tab;
    this.installedSection.hidden = tab !== "installed";
    this.workflowsSection.hidden = tab !== "workflows";
    this.suggestionsSection.hidden = tab !== "suggestions";
    for (const [button, key] of [
      [this.installedTab, "installed"],
      [this.workflowsTab, "workflows"],
      [this.suggestionsTab, "suggestions"],
    ] as const) {
      button.setAttribute("aria-selected", String(tab === key));
      button.tabIndex = tab === key ? 0 : -1;
    }
  }

  private renderNavigation(): void {
    const allRows = new Map([...this.catalog, ...this.deprecatedSkills].map((row) => [row.id, row]));
    const rows = [...allRows.values()];
    const projects = new Map<string, string>();
    for (const row of rows) if (row.project) projects.set(row.project, row.projectLabel);

    type NavItem =
      | { kind: "heading"; key: string; label: string }
      | { kind: "scope"; key: string; scope: string; label: string; count: number; icon: "all" | "universal" | "project" };

    const countFor = (scope: string): number =>
      rows.filter((row) => !row.deprecated && (scope === "*" || row.project === scope)).length;

    const items: NavItem[] = [
      { kind: "heading", key: "group:library", label: t("Library") },
      { kind: "scope", key: "scope:*", scope: "*", label: "All skills", count: countFor("*"), icon: "all" },
      { kind: "scope", key: "scope:", scope: "", label: "Universal", count: countFor(""), icon: "universal" },
    ];
    if (projects.size) {
      items.push({ kind: "heading", key: "group:projects", label: t("Projects") });
      for (const [slug, label] of [...projects].sort((a, b) => a[1].localeCompare(b[1]))) {
        items.push({ kind: "scope", key: `scope:${slug}`, scope: slug, label, count: countFor(slug), icon: "project" });
      }
    }

    const artwork = (source: string) => {
      const image = document.createElement("img");
      image.className = "tools-category-artwork";
      image.src = source;
      image.alt = "";
      image.width = image.height = 16;
      image.draggable = false;
      image.setAttribute("aria-hidden", "true");
      return image;
    };

    const patchNavItem = (el: HTMLElement, item: NavItem): void => {
      if (item.kind === "heading") {
        if (el.textContent !== item.label) el.textContent = item.label;
        return;
      }
      const selected = item.scope === this.scope;
      el.title = item.label;
      el.setAttribute("aria-selected", String(selected));
      el.tabIndex = selected ? 0 : -1;
      const text = el.querySelector<HTMLElement>(".tools-category-label");
      if (text && text.textContent !== item.label) text.textContent = item.label;
      const count = el.querySelector<HTMLElement>(".tools-category-count");
      const nextCount = String(item.count);
      if (count && count.textContent !== nextCount) count.textContent = nextCount;
      if (selected) this.body.setAttribute("aria-labelledby", el.id);
    };

    reconcileKeyedChildren(this.nav, items, {
      key: (item) => item.key,
      signature: (item) =>
        item.kind === "heading"
          ? `h:${item.label}`
          : `s:${item.label}:${item.count}:${item.scope === this.scope ? 1 : 0}`,
      create: (item) => {
        if (item.kind === "heading") {
          const heading = document.createElement("p");
          heading.className = "tools-category-group";
          heading.setAttribute("role", "presentation");
          heading.textContent = item.label;
          return heading;
        }
        const button = document.createElement("button");
        button.type = "button";
        button.className = "tools-category-tab";
        button.dataset.scope = item.scope;
        button.id = `${this.viewId}-scope-${item.scope === "*" ? "all" : encodeURIComponent(item.scope) || "universal"}`;
        button.setAttribute("role", "tab");
        button.setAttribute("aria-controls", `${this.viewId}-scope-panel`);
        const iconEl =
          item.icon === "all"
            ? artwork(allSkillsArtwork)
            : item.icon === "universal"
              ? artwork(universalArtwork)
              : createToolsCategoryIcon("filesystem")!;
        const text = document.createElement("span");
        text.className = "tools-category-label";
        const count = document.createElement("span");
        count.className = "tools-category-count";
        button.append(iconEl, text, count);
        button.addEventListener("click", () => {
          this.scope = item.scope;
          this.selectTab("installed");
          this.renderNavigation();
          this.renderLibrary();
        });
        patchNavItem(button, item);
        return button;
      },
      update: (el, item) => {
        patchNavItem(el, item);
      },
    });
  }

  private renderLibrary(): void {
    this.countEl.textContent = String(this.catalog.filter((row) => !row.deprecated).length);
    this.renderInstalledList();
    this.renderDeprecatedList();
    this.setBusy(this.busy);
  }

  private skillRowSignature(skill: SkillsRow): string {
    return JSON.stringify([
      skill.name,
      skill.enabled,
      skill.description,
      skill.body,
      skill.fileCount,
      skill.originLabel,
      skill.projectLabel,
      skill.project,
      skill.usage,
      skill.successRate,
      skill.deprecated,
      skill.supersededByName ?? "",
      skill.workflowCount ?? 0,
      skill.workflowSkipped ?? false,
    ]);
  }

  private renderInstalledList(): void {
    const visible = this.skills.filter((skill) => this.scope === "*" || skill.project === this.scope);
    const emptyText = this.searchInput.value.trim()
      ? this.emptyMessage
      : this.scope === "*"
        ? this.emptyMessage
        : t("No skills in this scope.");
    this.reconcileSkillList(this.listEl, visible, emptyText);
  }

  private renderDeprecatedList(): void {
    const deprecated = this.deprecatedSkills.filter((skill) => this.scope === "*" || skill.project === this.scope);
    this.deprecatedSection.hidden = !deprecated.length;
    this.deprecatedCount.textContent = String(deprecated.length);
    this.reconcileSkillList(this.deprecatedList, deprecated, null);
  }

  private reconcileSkillList(
    container: HTMLElement,
    rows: readonly SkillsRow[],
    emptyText: string | null,
  ): void {
    reconcileKeyedChildren(container, rows, {
      key: (row) => row.id,
      signature: (row) => this.skillRowSignature(row),
      create: (row) => this.buildCard(row),
      update: (card, row) => {
        // Fast path when only the enabled toggle changed on an existing card
        const bodySig = JSON.stringify([
          row.name,
          row.description,
          row.body,
          row.fileCount,
          row.originLabel,
          row.projectLabel,
          row.project,
          row.usage,
          row.successRate,
          row.deprecated,
          row.supersededByName ?? "",
          row.workflowCount ?? 0,
          row.workflowSkipped ?? false,
        ]);
        if (card.dataset.contentSig === bodySig) {
          card.classList.toggle("is-disabled", !row.enabled);
          card.dataset.enabled = row.enabled ? "1" : "0";
          const toggle = card.querySelector<HTMLInputElement>("input.library-switch");
          if (toggle) toggle.checked = row.enabled;
          return;
        }
        this.disposeCardFade(card);
        const fresh = this.buildCard(row);
        card.className = fresh.className;
        card.dataset.contentSig = fresh.dataset.contentSig ?? "";
        card.dataset.enabled = fresh.dataset.enabled ?? "";
        card.replaceChildren(...Array.from(fresh.childNodes));
        const bodyEl = card.querySelector<HTMLElement>(".skills-card-body");
        if (bodyEl) {
          this.disposeCardFade(fresh);
          this.cardFadeDisposers.set(card, bindScrollFade(bodyEl));
        }
      },
      onRemove: (card) => {
        this.disposeCardFade(card);
      },
      ...(emptyText !== null
        ? {
            empty: {
              key: emptyText,
              create: () => {
                const empty = document.createElement("p");
                empty.className = "tools-mcp-empty";
                empty.textContent = emptyText;
                return empty;
              },
            },
          }
        : {}),
    });
  }

  private buildCard(skill: SkillsRow): HTMLElement {
    const desc = skill.description.trim();
    const bodyText = skill.body.trim();

    const card = document.createElement("article");
    card.className = `tools-mcp-card skills-card${skill.enabled ? "" : " is-disabled"}${skill.deprecated ? " is-deprecated" : ""}`;
    card.dataset.skillId = skill.id;
    card.dataset.enabled = skill.enabled ? "1" : "0";
    card.dataset.contentSig = JSON.stringify([
      skill.name,
      skill.description,
      skill.body,
      skill.fileCount,
      skill.originLabel,
      skill.projectLabel,
      skill.project,
      skill.usage,
      skill.successRate,
      skill.deprecated,
      skill.supersededByName ?? "",
      skill.workflowCount ?? 0,
      skill.workflowSkipped ?? false,
    ]);

    const top = document.createElement("div");
    top.className = "tools-mcp-card-top";

    const info = document.createElement("div");
    info.className = "tools-mcp-card-info skills-card-info";

    const nameRow = document.createElement("div");
    nameRow.className = "tools-mcp-name-row skills-card-name-row";

    const expandBtn = document.createElement("button");
    expandBtn.type = "button";
    expandBtn.className = "skills-card-expand-btn";
    expandBtn.title = t("Show details");
    expandBtn.setAttribute("aria-label", t("Show details for {name}", { name: skill.name }));
    expandBtn.setAttribute("aria-expanded", "false");
    expandBtn.append(createLucideIcon(ChevronDown, { size: 14 }));

    const name = document.createElement("h3");
    name.className = "tools-mcp-name skills-card-name";
    name.textContent = skill.name;

    const summary = document.createElement("p");
    summary.className = "skills-card-summary";
    if (desc) {
      summary.textContent = desc;
    }

    const origin = document.createElement("span");
    origin.className = "skills-origin-badge";
    origin.dataset.origin = skill.originLabel.toLowerCase();
    origin.textContent = skill.originLabel;
    nameRow.append(name, origin);
    if (skill.deprecated && skill.supersededByName) {
      const superseded = document.createElement("span");
      superseded.className = "skills-superseded";
      superseded.textContent = `→ ${skill.supersededByName}`;
      nameRow.append(superseded);
    }
    info.append(nameRow);
    if (desc) info.append(summary);

    const actions = document.createElement("div");
    actions.className = "tools-mcp-actions";

    const enabledLabel = document.createElement("label");
    enabledLabel.className = "tools-mcp-enabled";
    const enabled = document.createElement("input");
    enabled.type = "checkbox";
    enabled.className = "library-switch";
    enabled.setAttribute("role", "switch");
    enabled.checked = skill.enabled;
    enabled.setAttribute("aria-label", t("Enable {name}", { name: skill.name }));
    enabled.addEventListener("change", () => {
      const checked = enabled.checked;
      enabled.checked = card.dataset.enabled === "1";
      this.onToggle?.(skill.id, checked);
    });
    enabledLabel.append(enabled);

    if (!skill.deprecated) actions.append(enabledLabel);
    actions.append(expandBtn);
    const scopeCell = document.createElement("span");
    scopeCell.className = "skills-card-scope-cell";
    scopeCell.append(scopePill(skill));
    top.append(skillBadge(FileText), info, scopeCell, actions);
    card.append(top);

    const details = document.createElement("div");
    details.className = "skills-card-details";
    details.hidden = true;
    const frame = document.createElement("div");
    frame.className = "skills-detail-frame";
    const surface = document.createElement("div");
    surface.className = "skills-detail-surface";
    const infoBlock = document.createElement("div");
    infoBlock.className = "skills-detail-info";
    if (desc) {
      const descEl = document.createElement("p");
      descEl.className = "skills-card-description";
      descEl.textContent = desc;
      infoBlock.append(descEl);
    } else if (!bodyText) {
      const empty = document.createElement("p");
      empty.className = "skills-card-description is-empty";
      empty.textContent = t("No description.");
      infoBlock.append(empty);
    }
    const facts: string[] = [];
    if (skill.workflowCount && skill.workflowCount > 0) {
      facts.push(
        skill.workflowCount === 1
          ? t("1 workflow")
          : t("{count} workflows", { count: skill.workflowCount }),
      );
    }
    facts.push(
      skill.fileCount === 0
        ? t("Supporting files: none")
        : t("Supporting files: {fileCount}", { fileCount: skill.fileCount }),
    );
    const meta = document.createElement("div");
    meta.className = "skills-detail-meta";
    const factsEl = document.createElement("span");
    factsEl.className = "skills-detail-facts";
    factsEl.textContent = facts.join(" · ");
    meta.append(factsEl);
    if (skill.usage) {
      const usage = document.createElement("span");
      usage.className = "skills-detail-usage";
      usage.textContent = skill.usage;
      meta.append(usage);
    }
    infoBlock.append(meta);
    surface.append(infoBlock);
    if (bodyText) {
      const editor = document.createElement("div");
      editor.className = "skills-detail-editor";
      const bodyEl = document.createElement("pre");
      bodyEl.className = "skills-card-body";
      bodyEl.textContent = bodyText;
      editor.append(bodyEl);
      surface.append(editor);
      this.cardFadeDisposers.set(card, bindScrollFade(bodyEl));
    }
    frame.append(surface, this.buildDetailTab(skill));
    details.append(frame);
    card.append(details);

    const setExpanded = (expanded: boolean): void => {
      card.classList.toggle("is-expanded", expanded);
      details.hidden = !expanded;
      expandBtn.setAttribute("aria-expanded", expanded ? "true" : "false");
      card.querySelector(".skills-card-name-button")?.setAttribute("aria-expanded", String(expanded));
      expandBtn.title = expanded ? t("Hide details") : t("Show details");
      expandBtn.setAttribute(
        "aria-label",
        expanded
          ? t("Hide details for {name}", { name: skill.name })
          : t("Show details for {name}", { name: skill.name }),
      );
      if (expanded) this.expandedIds.add(skill.id);
      else this.expandedIds.delete(skill.id);
    };

    const detailId = `${this.viewId}-detail-${encodeURIComponent(skill.id)}`;
    details.id = detailId;
    expandBtn.setAttribute("aria-controls", detailId);
    const nameButton = document.createElement("button");
    nameButton.type = "button";
    nameButton.className = "skills-card-name-button";
    nameButton.setAttribute("aria-controls", detailId);
    nameButton.setAttribute("aria-expanded", "false");
    name.textContent = "";
    nameButton.textContent = skill.name;
    name.append(nameButton);
    nameButton.addEventListener("click", () => expandBtn.click());
    expandBtn.addEventListener("click", () => {
      setExpanded(!card.classList.contains("is-expanded"));
    });

    if (this.expandedIds.has(skill.id)) {
      setExpanded(true);
    }

    return card;
  }

  private buildDetailTab(skill: SkillsRow): HTMLElement {
    const tab = document.createElement("div");
    tab.className = "skills-detail-tab";
    tab.setAttribute("role", "group");
    tab.setAttribute("aria-label", t("Skill actions"));
    tab.append(detailFillet());
    if (!skill.deprecated && !skill.workflowSkipped) {
      tab.append(detailAction(t("Compile workflow"), Route, () => this.onCompileWorkflow?.(skill.id)));
    }
    tab.append(
      detailAction(t("Edit skill"), Pencil, () => this.onEdit?.(skill.id)),
      detailAction(t("Version history"), History, () => this.onHistory?.(skill.id)),
      skill.deprecated
        ? detailAction(t("Reactivate skill"), ArchiveRestore, () => this.onDeprecate?.(skill.id, false))
        : detailAction(t("Deprecate skill"), Archive, () => this.onDeprecate?.(skill.id, true)),
    );
    const remove = detailAction(t("Delete skill"), Trash2, () => this.onRemove?.(skill.id));
    remove.classList.add("is-danger");
    tab.append(remove);
    return tab;
  }

  private renderWorkflows(): void {
    this.renderWorkflowCards();
    this.renderEvaluationRows();
  }

  private renderWorkflowCards(): void {
    reconcileKeyedChildren(this.workflowsList, this.workflowRows, {
      key: (row) => row.key,
      signature: (row) => JSON.stringify(row),
      create: (row) => this.buildWorkflowCard(row),
      update: (el, row) => {
        const fresh = this.buildWorkflowCard(row);
        el.className = fresh.className;
        el.replaceChildren(...Array.from(fresh.childNodes));
      },
      empty: {
        key: "no-workflows",
        create: () => {
          const empty = document.createElement("p");
          empty.className = "tools-mcp-empty";
          empty.textContent = t("No active workflows yet.");
          return empty;
        },
      },
    });
  }

  private renderEvaluationRows(): void {
    this.evaluatedCount.textContent = String(this.evaluationRows.length);
    this.evaluatedSection.hidden = this.evaluationRows.length === 0;
    reconcileKeyedChildren(this.evaluatedList, this.evaluationRows, {
      key: (row) => row.skillId,
      signature: (row) => JSON.stringify(row),
      create: (row) => this.buildEvaluationRow(row),
      update: (el, row) => {
        const fresh = this.buildEvaluationRow(row);
        el.className = fresh.className;
        el.replaceChildren(...Array.from(fresh.childNodes));
      },
    });
  }

  private buildWorkflowCard(row: SkillWorkflowRow): HTMLElement {
    const card = document.createElement("article");
    card.className = "tools-mcp-card skills-card skills-wf-card";
    card.dataset.workflowKey = row.key;

    const top = document.createElement("div");
    top.className = "tools-mcp-card-top";

    const info = document.createElement("div");
    info.className = "tools-mcp-info skills-card-info";

    const nameRow = document.createElement("div");
    nameRow.className = "skills-card-name-row";

    const name = document.createElement("h3");
    name.className = "skills-card-name";
    const nameBtn = document.createElement("button");
    nameBtn.type = "button";
    nameBtn.className = "skills-card-name-button";
    nameBtn.textContent = `${row.skillName} / ${row.workflowId}`;
    name.append(nameBtn);

    const modeBadge = document.createElement("span");
    modeBadge.className = "skills-wf-mode-badge";
    modeBadge.dataset.mode = row.mode;
    modeBadge.textContent = row.mode;

    const testMeta = document.createElement("span");
    testMeta.className = "skills-origin-badge";
    testMeta.textContent = row.hasTests
      ? `${row.testCount} ${row.testCount === 1 ? "test" : "tests"}`
      : t("No tests");

    nameRow.append(name, modeBadge, testMeta);

    if (row.testReport) {
      const reportBadge = document.createElement("span");
      reportBadge.className = `skills-wf-test-pill ${row.testReport.ok ? "is-pass" : "is-fail"}`;
      reportBadge.textContent = row.testReport.ok
        ? `${row.testReport.passed}/${row.testReport.total} passed`
        : row.testReport.errorMessage
          ? t("Test error")
          : `${row.testReport.passed}/${row.testReport.total} passed`;
      nameRow.append(reportBadge);
    }

    info.append(nameRow);
    if (row.description) {
      const summary = document.createElement("p");
      summary.className = "skills-card-summary";
      summary.textContent = row.description;
      info.append(summary);
    }

    const actions = document.createElement("div");
    actions.className = "tools-mcp-actions";
    const testBtn = textButton(
      row.testing ? t("Testing…") : t("Run tests"),
      Play,
      "tools-mcp-add-btn skills-install-btn skills-wf-test-btn",
      () => this.onTestWorkflow?.(row.skillId, row.workflowId),
    );
    testBtn.setAttribute("aria-label", t("Run tests for {skillName} {workflowId}", { skillName: row.skillName, workflowId: row.workflowId }));
    if (!row.hasTests || row.testing) {
      testBtn.disabled = true;
      testBtn.dataset.wfDisabled = "1";
    }

    const expandBtn = document.createElement("button");
    expandBtn.type = "button";
    expandBtn.className = "skills-card-expand-btn";
    expandBtn.title = t("Show source");
    expandBtn.setAttribute("aria-label", t("Show source for {skillName} {workflowId}", { skillName: row.skillName, workflowId: row.workflowId }));
    expandBtn.setAttribute("aria-expanded", "false");
    expandBtn.append(createLucideIcon(ChevronDown, { size: 15 }));

    actions.append(testBtn, expandBtn);
    const scope = document.createElement("span");
    scope.className = "skills-card-scope";
    scope.textContent = row.projectLabel;
    top.append(skillBadge(Route), info, scope, actions);
    card.append(top);

    const details = document.createElement("div");
    details.className = "skills-card-details";
    details.hidden = true;
    const detailId = `${this.viewId}-wf-${encodeURIComponent(row.key)}`;
    details.id = detailId;
    expandBtn.setAttribute("aria-controls", detailId);
    nameBtn.setAttribute("aria-controls", detailId);
    nameBtn.setAttribute("aria-expanded", "false");

    const pathMeta = document.createElement("p");
    pathMeta.className = "skills-card-files-meta";
    pathMeta.textContent = t("File: {relativePath} · Title: {title}", { relativePath: row.relativePath, title: row.title });
    details.append(pathMeta);

    if (row.testReport) {
      const reportBox = document.createElement("div");
      reportBox.className = "skills-wf-test-results";
      if (row.testReport.errorMessage) {
        const errLine = document.createElement("p");
        errLine.className = "skills-wf-test-case is-fail";
        errLine.textContent = row.testReport.errorMessage;
        reportBox.append(errLine);
      } else {
        for (const item of row.testReport.results) {
          const line = document.createElement("div");
          line.className = `skills-wf-test-case ${item.passed ? "is-pass" : "is-fail"}`;
          const iconEl = createLucideIcon(item.passed ? Check : X, { size: 13 });
          const text = document.createElement("span");
          text.textContent = `${item.name} (${item.durationMs} ms)${item.failures.length ? ` — ${item.failures.join("; ")}` : ""}`;
          line.append(iconEl, text);
          reportBox.append(line);
        }
      }
      details.append(reportBox);
    }

    if (row.source) {
      const code = document.createElement("pre");
      code.className = "skills-card-body";
      code.textContent = row.source;
      details.append(code);
    }

    card.append(details);

    const setExpanded = (expanded: boolean): void => {
      card.classList.toggle("is-expanded", expanded);
      details.hidden = !expanded;
      expandBtn.setAttribute("aria-expanded", String(expanded));
      nameBtn.setAttribute("aria-expanded", String(expanded));
      expandBtn.title = expanded ? t("Hide source") : t("Show source");
      if (expanded) this.expandedWorkflowKeys.add(row.key);
      else this.expandedWorkflowKeys.delete(row.key);
    };

    nameBtn.addEventListener("click", () => expandBtn.click());
    expandBtn.addEventListener("click", () => {
      setExpanded(!card.classList.contains("is-expanded"));
    });

    if (this.expandedWorkflowKeys.has(row.key)) {
      setExpanded(true);
    }
    return card;
  }

  private buildEvaluationRow(row: SkillWorkflowEvaluationRow): HTMLElement {
    const item = document.createElement("article");
    item.className = "tools-mcp-card skills-card skills-wf-eval-row";
    item.dataset.evalSkillId = row.skillId;

    const top = document.createElement("div");
    top.className = "tools-mcp-card-top";

    const info = document.createElement("div");
    info.className = "tools-mcp-info skills-card-info";

    const nameRow = document.createElement("div");
    nameRow.className = "skills-card-name-row";

    const name = document.createElement("h4");
    name.className = "skills-card-name";
    name.textContent = row.skillName;

    const statusBadge = document.createElement("span");
    statusBadge.className = `skills-wf-status-pill is-${row.status}`;
    statusBadge.textContent = row.statusLabel;

    const meta = document.createElement("span");
    meta.className = "skills-origin-badge";
    meta.textContent = row.meta;

    nameRow.append(name, statusBadge, meta);
    const reason = document.createElement("p");
    reason.className = "skills-wf-eval-reason";
    reason.textContent = row.reason;
    info.append(nameRow, reason);

    if (row.status === "failed") {
      const actions = document.createElement("div");
      actions.className = "tools-mcp-actions";
      const retryBtn = textButton(
        row.compiling ? t("Compiling…") : t("Retry"),
        Sparkles,
        "tools-mcp-add-btn skills-install-btn skills-wf-retry-btn",
        () => this.onCompileWorkflow?.(row.skillId),
      );
      retryBtn.setAttribute("aria-label", t("Retry workflow compilation for {skillName}", { skillName: row.skillName }));
      if (row.compiling) {
        retryBtn.disabled = true;
        retryBtn.dataset.wfDisabled = "1";
      }
      actions.append(retryBtn);
      top.append(info, actions);
    } else {
      top.append(info);
    }
    item.append(top);
    return item;
  }

  private buildSuggestion(row: SkillSuggestionRow): HTMLElement {
    const card = document.createElement("article");
    card.className = `tools-mcp-card skills-card skills-suggestion${row.stale ? " is-stale" : ""}`;
    const top = document.createElement("div");
    top.className = "tools-mcp-card-top";
    const info = document.createElement("div");
    info.className = "tools-mcp-card-info skills-card-info";
    const nameRow = document.createElement("div");
    nameRow.className = "skills-card-name-row";
    const title = document.createElement("h3");
    title.className = "skills-card-name";
    title.textContent = row.title;
    nameRow.append(title);
    if (row.stale) {
      const stale = document.createElement("span");
      stale.className = "skills-origin-badge skills-stale-badge";
      stale.textContent = t("Outdated");
      nameRow.append(stale);
    }
    const reason = document.createElement("p");
    reason.className = "skills-suggestion-reason";
    reason.textContent = row.reason;
    const meta = document.createElement("p");
    meta.className = "skills-card-usage";
    meta.textContent = row.meta;
    info.append(nameRow, reason, meta);
    if (row.stale) {
      const note = document.createElement("p");
      note.className = "skills-stale-note";
      note.textContent = t("Skill changed since this suggestion. Run curation again.");
      info.append(note);
    }
    const actions = document.createElement("div");
    actions.className = "skills-suggestion-actions";
    const details = document.createElement("div");
    details.className = "skills-suggestion-diff";
    details.id = `${this.viewId}-suggestion-${encodeURIComponent(row.id)}`;
    const expanded = this.expandedSuggestionIds.has(row.id);
    details.hidden = !expanded;
    const expand = textButton(expanded ? t("Hide changes") : t("Review changes"), expanded ? ChevronDown : ChevronRight, "skills-review-changes", () => {
      const open = details.hidden;
      details.hidden = !open;
      expand.setAttribute("aria-expanded", String(open));
      expand.replaceChildren(document.createTextNode(open ? t("Hide changes") : t("Review changes")), createLucideIcon(open ? ChevronDown : ChevronRight, { size: 13 }));
      if (open) this.expandedSuggestionIds.add(row.id);
      else this.expandedSuggestionIds.delete(row.id);
    });
    expand.setAttribute("aria-expanded", String(expanded));
    expand.setAttribute("aria-controls", details.id);
    const decisions = document.createElement("div");
    decisions.className = "skills-suggestion-decisions";
    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.className = "skills-dismiss-btn";
    dismiss.textContent = t("Dismiss");
    dismiss.setAttribute("aria-label", t("Dismiss suggestion: {title}", { title: row.title }));
    dismiss.addEventListener("click", () => this.onResolveSuggestion?.(row.id, "reject"));
    const apply = textButton(t("Apply"), Check, "tools-mcp-add-btn skills-install-btn", () => this.onResolveSuggestion?.(row.id, "accept"));
    apply.setAttribute("aria-label", t("Apply suggestion: {title}", { title: row.title }));
    if (row.stale) {
      apply.dataset.staleAccept = "true";
      apply.setAttribute("aria-describedby", `${details.id}-stale`);
      info.querySelector(".skills-stale-note")!.id = `${details.id}-stale`;
    }
    decisions.append(dismiss, apply);
    actions.append(expand, decisions);
    for (const change of row.changes) {
      const label = document.createElement("p");
      label.className = "skills-card-files-meta";
      label.textContent = change.name;
      details.append(label);
      if (change.diff.length) {
        details.append(createDiffLinedFileView(change.diff, { pathOrName: "SKILL.md", foldUnchanged: true }));
      } else {
        const same = document.createElement("p");
        same.className = "skills-card-description";
        same.textContent = t("No content change.");
        details.append(same);
      }
    }
    info.append(actions, details);
    top.append(skillBadge(row.kind === "merge" ? GitMerge : FilePenLine), info);
    card.append(top);
    return card;
  }
}

function skillBadge(icon: import("lucide").IconNode): HTMLElement {
  const badge = document.createElement("span");
  badge.className = "library-icon-badge skills-file-icon";
  badge.setAttribute("aria-hidden", "true");
  badge.append(createLucideIcon(icon, { size: 16 }));
  return badge;
}

function textButton(
  label: string,
  icon: import("lucide").IconNode,
  className: string,
  onClick: () => void,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.append(createLucideIcon(icon, { size: 14 }), document.createTextNode(label));
  button.addEventListener("click", onClick);
  return button;
}

function actionButton(
  label: string,
  icon: import("lucide").IconNode,
  className: string,
  onClick: () => void,
): HTMLButtonElement {
  const button = textButton("", icon, className, onClick);
  const span = document.createElement("span");
  span.className = "skills-action-label";
  span.textContent = label;
  button.append(span);
  setActionLabel(button, label);
  return button;
}

function setActionLabel(button: HTMLButtonElement, label: string): void {
  const span = button.querySelector<HTMLElement>(".skills-action-label");
  if (span) span.textContent = label;
  button.setAttribute("aria-label", label);
  button.title = label;
}

function scopePill(skill: SkillsRow): HTMLElement {
  const rate = skill.successRate;
  const tone = rate === null ? "none" : rate >= 90 ? "good" : rate >= 70 ? "warn" : "bad";
  const pill = document.createElement("span");
  pill.className = "skills-scope-pill";
  pill.dataset.rate = tone;
  pill.dataset.rateValue = rate === null ? "" : String(rate);
  pill.style.setProperty("--rate", `${rate ?? 0}%`);
  pill.title = rate === null ? t("No usage yet") : t("{rate}% success", { rate });
  if (tone !== "none") {
    const fill = document.createElement("span");
    fill.className = "skills-scope-fill";
    pill.append(fill);
  }
  const label = document.createElement("span");
  label.className = "skills-scope-label";
  label.textContent = skill.projectLabel;
  pill.append(label);
  return pill;
}

function detailAction(
  label: string,
  icon: import("lucide").IconNode,
  onClick: () => void,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "skills-action-btn";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.append(createLucideIcon(icon, { size: 15, strokeWidth: 1.8 }));
  button.addEventListener("click", onClick);
  return button;
}

function detailFillet(): SVGSVGElement {
  const namespace = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(namespace, "svg") as SVGSVGElement;
  svg.classList.add("skills-detail-tab-fillet");
  svg.setAttribute("viewBox", "0 0 8 9");
  svg.setAttribute("aria-hidden", "true");
  const fill = document.createElementNS(namespace, "path");
  fill.classList.add("skills-detail-tab-fillet-fill");
  fill.setAttribute("d", "M8 0 A8 8 0 0 1 0 8 L0 9 L8 9 Z");
  const arc = document.createElementNS(namespace, "path");
  arc.classList.add("skills-detail-tab-fillet-arc");
  arc.setAttribute("d", "M8 0 A8 8 0 0 1 0 8");
  svg.append(fill, arc);
  return svg;
}
