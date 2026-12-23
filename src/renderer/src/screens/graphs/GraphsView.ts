import { Copy, Plus, Trash2 } from "lucide";
import { createLucideIcon } from "../../ui/originalIcons.js";
import { reconcileKeyedChildren } from "../../ui/reconcileKeyedChildren.js";
import { createGraphTemplateIcon, createLibraryBadge } from "../../ui/libraryIcons.js";
import { bindScrollFade, syncScrollFade } from "../../ui/scrollFade.js";
import "../setting/setting.css";
import "./graphs.css";
import { t } from "../../../../i18n/t.js";

export type GraphListRow = {
  id: string;
  name: string;
  kind?: "interactive" | "workflow";
  updatedAt: number;
  origin: "user" | "llm";
  enabled: boolean;
  validation?: FsmGraphLibraryEntry["validation"];
  draftContextId?: string | undefined;
  color?: string;
};

export type BuiltinTemplateRow = {
  mode: "react" | "react_v2" | "ask" | "plan_execute" | "subagent";
  label: string;
  description: string;
};

const templateCategories: Record<BuiltinTemplateRow["mode"], string> = {
  react: "General purpose",
  react_v2: "Demo first",
  ask: "Read-only Q&A",
  plan_execute: "Plan before execution",
  subagent: "Child task execution",
};

export class GraphsView {
  readonly root: HTMLElement;
  private readonly bodyEl: HTMLElement;
  private readonly bodyFadeDispose: () => void;
  private readonly templatesEl: HTMLElement;
  private readonly listEl: HTMLElement;
  private readonly listEmptyEl = document.createElement("p");
  private readonly workflowsEmptyEl = document.createElement("p");
  private readonly workflowsListEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private busy = false;
  private onOpen: ((id: string) => void) | null = null;
  private onCreate: ((kind: "interactive" | "workflow") => void) | null = null;
  private onFork: ((mode: BuiltinTemplateRow["mode"]) => void) | null = null;
  private onDelete: ((id: string) => void) | null = null;
  private onToggleEnabled:
    | ((id: string, enabled: boolean) => void)
    | null = null;

  constructor() {
    this.root = document.createElement("section");
    this.root.className = "screen graphs-screen";

    const header = document.createElement("div");
    header.className = "graphs-header";

    const titles = document.createElement("div");
    titles.className = "graphs-header-titles";
    const title = document.createElement("h1");
    title.className = "screen-title";
    title.textContent = t("Graphs");
    titles.append(title);
    header.append(titles);

    this.statusEl = document.createElement("p");
    this.statusEl.className = "graphs-status";
    this.statusEl.hidden = true;
    this.statusEl.setAttribute("role", "status");

    const body = document.createElement("div");
    body.className = "graphs-body scroll-fade";
    this.bodyEl = body;
    this.bodyFadeDispose = bindScrollFade(body);

    const templatesSection = document.createElement("section");
    templatesSection.className = "graphs-section graphs-templates-section";
    const templatesHead = document.createElement("div");
    templatesHead.className = "graphs-section-head";
    const templatesTitle = document.createElement("h2");
    templatesTitle.className = "graphs-section-title";
    templatesTitle.textContent = t("Built-in templates");
    templatesHead.append(templatesTitle);
    this.templatesEl = document.createElement("div");
    this.templatesEl.className = "graphs-templates";
    templatesSection.append(templatesHead, this.templatesEl);

    const listSection = document.createElement("section");
    listSection.className = "graphs-section";
    const listHead = document.createElement("div");
    listHead.className = "graphs-section-head";
    const listTitles = document.createElement("div");
    const listTitle = document.createElement("h2");
    listTitle.className = "graphs-section-title";
    listTitle.textContent = t("Your graphs");
    listTitles.className = "graphs-list-titles";
    listTitles.append(listTitle);
    const graphActions = document.createElement("div");
    graphActions.className = "graphs-section-actions";
    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "setting-btn graphs-add-graph";
    addBtn.append(
      createLucideIcon(Plus, { size: 14 }),
      document.createTextNode(t("New graph")),
    );
    addBtn.addEventListener("click", () => this.onCreate?.("interactive"));
    graphActions.append(addBtn);
    listHead.append(listTitles, graphActions);
    this.listEl = document.createElement("div");
    this.listEl.className = "graphs-list";
    this.listEl.dataset.kind = "interactive";
    listSection.append(listHead, this.listEl);

    const workflowsSection = document.createElement("section");
    workflowsSection.className = "graphs-section graphs-workflows-section";
    const workflowsHead = document.createElement("div");
    workflowsHead.className = "graphs-section-head";
    const workflowsTitles = document.createElement("div");
    workflowsTitles.className = "graphs-list-titles";
    const workflowsTitle = document.createElement("h2");
    workflowsTitle.className = "graphs-section-title";
    workflowsTitle.textContent = t("Workflows");
    workflowsTitles.append(workflowsTitle);
    const workflowActions = document.createElement("div");
    workflowActions.className = "graphs-section-actions";
    const addWorkflowBtn = document.createElement("button");
    addWorkflowBtn.type = "button";
    addWorkflowBtn.className = "setting-btn graphs-add-workflow";
    addWorkflowBtn.append(
      createLucideIcon(Plus, { size: 14 }),
      document.createTextNode(t("New workflow")),
    );
    addWorkflowBtn.addEventListener("click", () => this.onCreate?.("workflow"));
    workflowActions.append(addWorkflowBtn);
    workflowsHead.append(workflowsTitles, workflowActions);
    this.workflowsListEl = document.createElement("div");
    this.workflowsListEl.className = "graphs-list";
    this.workflowsListEl.dataset.kind = "workflow";
    workflowsSection.append(workflowsHead, this.workflowsListEl);

    body.append(templatesSection, listSection, workflowsSection);
    this.root.append(header, this.statusEl, body);
  }

  setBusy(busy: boolean): void {
    this.busy = busy;
    this.root.classList.toggle("is-busy", busy);
    this.root.setAttribute("aria-busy", String(busy));
    this.root.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button, input").forEach(control => { control.disabled = busy || (control.dataset.canEnable === "false" && !(control as HTMLInputElement).checked); });
    this.root
      .querySelectorAll<HTMLButtonElement>("button.action-primary, button.action-danger")
      .forEach((button) => button.setAttribute("aria-busy", String(busy)));
  }

  setStatus(message: string | null, kind: "error" | "info" = "info"): void {
    if (!message) {
      this.statusEl.hidden = true;
      this.statusEl.textContent = "";
      return;
    }
    this.statusEl.hidden = false;
    this.statusEl.textContent = message;
    this.statusEl.dataset.kind = kind;
  }

  private populateTemplateCard(
    card: HTMLElement,
    template: BuiltinTemplateRow,
  ): void {
    const identity = document.createElement("div");
    identity.className = "graphs-template-identity";

    const icon = document.createElement("span");
    icon.className = "graphs-template-icon";
    icon.dataset.mode = template.mode;
    icon.append(createGraphTemplateIcon(template.mode));

    const text = document.createElement("div");
    text.className = "graphs-template-text";
    const title = document.createElement("h3");
    title.className = "graphs-template-label";
    title.textContent = t(template.label);
    const category = document.createElement("span");
    category.className = "graphs-template-category";
    category.textContent = t(templateCategories[template.mode]);
    text.append(title, category);
    identity.append(icon, text);

    const description = document.createElement("p");
    description.className = "graphs-template-description";
    description.textContent = template.description ? t(template.description) : "";

    const fork = document.createElement("button");
    fork.type = "button";
    fork.className = "graphs-template-fork";
    fork.setAttribute("aria-label", t("Fork {label}", { label: template.label }));
    fork.disabled = this.busy;
    fork.append(
      document.createTextNode(t("Fork")),
      createLucideIcon(Copy, { size: 13 }),
    );
    fork.addEventListener("click", () => this.onFork?.(template.mode));

    card.replaceChildren(identity, description, fork);
  }

  setTemplates(templates: BuiltinTemplateRow[]): void {
    reconcileKeyedChildren(this.templatesEl, templates, {
      key: (template) => template.mode,
      signature: (template) =>
        JSON.stringify([template.mode, template.label, template.description, this.busy]),
      create: (template) => {
        const card = document.createElement("article");
        card.className = "graphs-template-card";
        this.populateTemplateCard(card, template);
        return card;
      },
      update: (card, template) => {
        this.populateTemplateCard(card, template);
      },
    });
    syncScrollFade(this.bodyEl);
  }

  setGraphs(
    rows: GraphListRow[],
    options?: { emptyMessage?: string; emptyWorkflowMessage?: string },
  ): void {
    const graphs: GraphListRow[] = [];
    const workflows: GraphListRow[] = [];
    for (const row of rows) {
      if (row.kind === "workflow") workflows.push(row);
      else graphs.push(row);
    }
    this.renderRows(
      this.listEl,
      graphs,
      options?.emptyMessage ??
        t("No custom graphs yet. Fork a template or create a new graph."),
      false,
    );
    this.renderRows(
      this.workflowsListEl,
      workflows,
      options?.emptyWorkflowMessage ??
        t("No workflows yet. Create a new workflow to automate a fixed sequence."),
      true,
    );
    this.setBusy(this.busy);
    syncScrollFade(this.bodyEl);
  }

  destroy(): void {
    this.bodyFadeDispose();
  }

  private populateGraphRow(
    item: HTMLElement,
    row: GraphListRow,
    isWorkflow: boolean,
  ): void {
    item.className = row.enabled ? "graphs-row" : "graphs-row is-disabled";

    const main = document.createElement("button");
    main.type = "button";
    main.className = "graphs-row-main";
    main.addEventListener("click", () => this.onOpen?.(row.id));

    const icon = createLibraryBadge("graph");

    const text = document.createElement("span");
    text.className = "graphs-row-text";
    const title = document.createElement("span");
    title.className = "graphs-row-title";
    title.textContent = row.name;
    const meta = document.createElement("span");
    meta.className = "graphs-row-meta";
    meta.append(document.createTextNode(formatRelative(row.updatedAt)));
    if (row.origin === "llm") {
      const origin = document.createElement("span");
      origin.className = "graphs-row-origin";
      origin.textContent = t("LLM");
      meta.append(origin);
    }
    if (!row.enabled) {
      const state = document.createElement("span");
      state.className = "graphs-row-state";
      state.textContent = row.draftContextId
        ? t("Draft")
        : row.validation?.valid === false
          ? t("Needs fixes")
          : t("Disabled");
      meta.append(state);
    }
    text.append(title, meta);

    main.append(icon, text);

    const actions = document.createElement("div");
    actions.className = "graphs-row-actions";
    const toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.className = "library-switch";
    toggle.checked = row.enabled;
    toggle.setAttribute("role", "switch");
    toggle.setAttribute("aria-label", t("Enable {name}", { name: row.name }));
    const canEnable = row.validation?.valid === true && !row.draftContextId;
    toggle.dataset.canEnable = String(canEnable);
    toggle.disabled = !row.enabled && !canEnable;
    toggle.title = row.enabled
      ? isWorkflow
        ? t("Disable workflow")
        : t("Disable graph")
      : row.draftContextId
        ? t("Commit this draft before enabling")
        : canEnable
          ? isWorkflow
            ? t("Validate and enable workflow")
            : t("Validate and enable graph")
          : t("Fix validation errors before enabling");
    toggle.addEventListener("change", () => {
      if (!row.enabled && !canEnable) return;
      const enabled = toggle.checked;
      toggle.checked = row.enabled;
      this.onToggleEnabled?.(row.id, enabled);
    });

    const del = document.createElement("button");
    del.type = "button";
    del.className = "graphs-row-delete";
    del.title = isWorkflow ? t("Delete workflow") : t("Delete graph");
    del.setAttribute("aria-label", t("Delete {name}", { name: row.name }));
    del.append(createLucideIcon(Trash2, { size: 14 }));
    del.addEventListener("click", (ev) => {
      ev.stopPropagation();
      this.onDelete?.(row.id);
    });

    actions.append(toggle, del);
    item.replaceChildren(main, actions);
  }

  private renderRows(
    container: HTMLElement,
    rows: GraphListRow[],
    emptyMessage: string,
    isWorkflow: boolean,
  ): void {
    const emptyEl = isWorkflow ? this.workflowsEmptyEl : this.listEmptyEl;
    emptyEl.className = "graphs-empty";
    emptyEl.textContent = emptyMessage;

    reconcileKeyedChildren(container, rows, {
      key: (row) => row.id,
      signature: (row) =>
        JSON.stringify([
          row.name,
          row.updatedAt,
          row.origin,
          row.enabled,
          row.draftContextId ?? "",
          row.validation?.valid ?? null,
          isWorkflow,
        ]),
      create: (row) => {
        const item = document.createElement("article");
        this.populateGraphRow(item, row, isWorkflow);
        return item;
      },
      update: (item, row) => {
        this.populateGraphRow(item, row, isWorkflow);
      },
      empty: () => emptyEl,
    });
  }

  setOnOpen(handler: ((id: string) => void) | null): void {
    this.onOpen = handler;
  }

  setOnCreate(handler: ((kind: "interactive" | "workflow") => void) | null): void {
    this.onCreate = handler;
  }

  setOnFork(handler: ((mode: BuiltinTemplateRow["mode"]) => void) | null): void {
    this.onFork = handler;
  }

  setOnDelete(handler: ((id: string) => void) | null): void {
    this.onDelete = handler;
  }

  setOnToggleEnabled(
    handler: ((id: string, enabled: boolean) => void) | null,
  ): void {
    this.onToggleEnabled = handler;
  }
}

function formatRelative(ms: number): string {
  const delta = Date.now() - ms;
  if (delta < 60_000) return t("Just now");
  if (delta < 3_600_000) return t("{Math}m ago", { Math: Math.floor(delta / 60_000) });
  if (delta < 86_400_000) return t("{Math}h ago", { Math: Math.floor(delta / 3_600_000) });
  return new Date(ms).toLocaleDateString();
}
