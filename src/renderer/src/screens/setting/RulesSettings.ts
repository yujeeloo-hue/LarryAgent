import { Trash2 } from "lucide";
import type { AgentRule } from "../../../../rules/types.js";
import { AGENT_RULE_BODY_MAX_CHARS } from "../../../../rules/types.js";
import { t } from "../../../../i18n/t.js";
import {
  getWorkspacesState,
  subscribeWorkspaces,
} from "../../state/workspaceState.js";
import { AppDropdown, type AppDropdownOption } from "../../ui/appDropdown.js";
import { createLucideIcon } from "../../ui/icons.js";
import "../../ui/edit-workspace-dialog.css";

function element<Tag extends keyof HTMLElementTagNameMap>(tag: Tag, className: string, text = ""): HTMLElementTagNameMap[Tag] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function button(label: string, style = ""): HTMLButtonElement {
  const control = element("button", `setting-btn ${style}`.trim(), label);
  control.type = "button";
  return control;
}

export class RulesSettings {
  readonly root = element("div", "setting-rules");
  readonly addButton = button(t("Add rule"), "setting-btn-primary");
  onStatus: (message: string | null, kind: "ok" | "error" | "info") => void = () => {};
  private readonly scopeHost = element("div", "setting-rules-scope");
  private readonly listHost = element("div", "setting-rules-list");
  private scopeDropdown: AppDropdown | null = null;
  private scopeSignature = "";
  private scope = "global";
  private rules: AgentRule[] = [];
  private dialog: HTMLDialogElement | null = null;
  private disposed = false;
  private chain: Promise<void> = Promise.resolve();
  private unsubscribe: (() => void) | null = null;

  constructor(private readonly bridge: () => Window["jellybot"] = () => window.jellybot) {
    this.addButton.addEventListener("click", () => this.openEditor());
    this.root.append(this.scopeHost, this.listHost);
    this.unsubscribe = subscribeWorkspaces(() => this.renderScope());
  }

  async refresh(): Promise<void> {
    const bridge = this.bridge();
    if (!bridge?.listAgentRules) return;
    try {
      const snapshot = await bridge.listAgentRules();
      if (this.disposed) return;
      this.rules = snapshot.rules.map((rule) => ({ ...rule }));
      this.renderScope();
      this.renderList();
    } catch {
      if (!this.disposed) this.onStatus(t("Could not load rules."), "error");
    }
  }

  destroy(): void {
    this.disposed = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.dialog?.close();
    this.dialog = null;
  }

  private renderScope(): void {
    const state = getWorkspacesState();
    const options: AppDropdownOption[] = [{ value: "global", label: t("Global") }];
    for (const workspace of state.workspaces) {
      options.push({ value: workspace.id, label: workspace.name });
    }
    const signature = options.map((option) => `${option.value}:${option.label}`).join("|");
    if (!options.some((option) => option.value === this.scope)) this.scope = "global";
    if (this.scopeDropdown) {
      if (signature === this.scopeSignature) {
        this.scopeDropdown.value = this.scope;
        return;
      }
      this.scopeDropdown.update(options, this.scope);
      this.scopeSignature = signature;
      return;
    }
    this.scopeDropdown = new AppDropdown(options, this.scope, { ariaLabel: t("Rule scope") });
    this.scopeDropdown.addEventListener("change", () => {
      this.scope = this.scopeDropdown?.value ?? "global";
      this.renderList();
    });
    this.scopeSignature = signature;
    this.scopeHost.replaceChildren(this.scopeDropdown.el);
  }

  private scopedRules(): AgentRule[] {
    return this.rules.filter((rule) => rule.scope === "global"
      ? this.scope === "global"
      : rule.workspaceId === this.scope);
  }

  private renderList(): void {
    const rules = this.scopedRules();
    if (!rules.length) {
      const empty = element(
        "p",
        "setting-field-hint setting-rules-empty",
        this.scope === "global"
          ? t("No global rules yet.")
          : t("No rules for this project yet."),
      );
      this.listHost.replaceChildren(empty);
      return;
    }
    this.listHost.replaceChildren(...rules.map((rule) => this.ruleRow(rule)));
  }

  private ruleRow(rule: AgentRule): HTMLElement {
    const row = element("div", "setting-rule-row");
    row.classList.toggle("is-off", !rule.enabled);

    const toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.className = "setting-toggle setting-toggle-sm";
    toggle.checked = rule.enabled;
    toggle.setAttribute("role", "switch");
    toggle.setAttribute("aria-checked", String(rule.enabled));
    toggle.title = t("Enable rule");
    toggle.setAttribute("aria-label", t("Enable rule"));

    const copy = element("div", "setting-rule-copy");
    const text = element("span", "setting-rule-text", rule.body.split("\n")[0] ?? "");
    const meta = element("span", "setting-rule-meta", t("Disabled"));
    meta.hidden = rule.enabled;
    copy.append(text, meta);

    const actions = element("div", "setting-rule-actions");
    const edit = button(t("Edit"), "setting-btn-soft");
    edit.setAttribute("aria-label", t("Edit rule"));
    const remove = element("button", "setting-rule-btn setting-rule-btn-danger");
    remove.type = "button";
    remove.title = t("Remove rule");
    remove.setAttribute("aria-label", t("Remove rule"));
    remove.append(createLucideIcon(Trash2, { size: 14 }));

    toggle.addEventListener("change", () => {
      rule.enabled = toggle.checked;
      toggle.setAttribute("aria-checked", String(rule.enabled));
      row.classList.toggle("is-off", !rule.enabled);
      meta.hidden = rule.enabled;
      void this.persist();
    });
    edit.addEventListener("click", () => this.openEditor(rule));
    remove.addEventListener("click", () => {
      this.rules = this.rules.filter((entry) => entry.id !== rule.id);
      this.renderList();
      void this.persist();
    });

    actions.append(edit, remove);
    row.append(toggle, copy, actions);
    return row;
  }

  private openEditor(rule?: AgentRule): void {
    if (this.dialog) return;
    const dialog = element("dialog", "edit-workspace-dialog setting-rule-dialog");
    this.dialog = dialog;
    const heading = element("h2", "edit-workspace-title", t(rule ? "Edit rule" : "Add rule"));
    heading.id = "setting-rule-dialog-title";
    dialog.setAttribute("aria-labelledby", heading.id);
    const form = element("form", "setting-login-form");
    form.method = "dialog";
    form.autocomplete = "off";
    const field = element("label", "setting-field");
    const area = document.createElement("textarea");
    area.className = "setting-input setting-rule-input";
    area.rows = 6;
    area.maxLength = AGENT_RULE_BODY_MAX_CHARS;
    area.value = rule?.body ?? "";
    area.placeholder = t("Write a standing instruction for the agent.");
    field.append(element("span", "setting-field-label", t("Rule")), area);
    const actions = element("div", "setting-card-actions");
    const submit = button(t("Save"), "setting-btn-primary");
    submit.type = "submit";
    const cancel = button(t("Cancel"));
    cancel.addEventListener("click", () => dialog.close());
    actions.append(cancel, submit);
    form.append(field, actions);
    dialog.append(heading, form);
    dialog.addEventListener("close", () => {
      this.dialog = null;
      dialog.remove();
    }, { once: true });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const body = area.value.trim();
      if (rule) {
        if (body) {
          rule.body = body;
        } else {
          this.rules = this.rules.filter((entry) => entry.id !== rule.id);
        }
      } else if (body) {
        this.rules = [
          ...this.rules,
          {
            id: crypto.randomUUID(),
            body,
            enabled: true,
            scope: this.scope === "global" ? "global" : "workspace",
            ...(this.scope === "global" ? {} : { workspaceId: this.scope }),
          },
        ];
      }
      dialog.close();
      this.renderList();
      void this.persist();
    });
    document.body.append(dialog);
    dialog.showModal();
    area.focus();
  }

  private persist(): void {
    const snapshot = this.rules.map((rule) => ({ ...rule }));
    this.chain = this.chain.then(async () => {
      const bridge = this.bridge();
      if (!bridge?.saveAgentRules) return;
      this.onStatus(t("Saving…"), "info");
      try {
        await bridge.saveAgentRules({ rules: snapshot });
        if (this.disposed) return;
        this.onStatus(t("Saved"), "ok");
      } catch {
        if (!this.disposed) this.onStatus(t("Could not save rules."), "error");
      }
    });
  }
}
