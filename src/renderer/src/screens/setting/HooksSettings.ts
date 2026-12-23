import { Play, ShieldAlert, ShieldCheck, Trash2 } from "lucide";
import {
  HOOK_EVENT_NAMES,
  HOOK_HANDLER_TYPES,
  type HookConfigSource,
  type HookEventName,
  type HookExecutionTrace,
  type HookHandlerConfig,
  type HookHandlerType,
  type HookMatcherGroup,
  type HooksFileConfig,
  type HooksSnapshot,
  type HookSourceFileSummary,
} from "../../../../hooks/types.js";
import { t } from "../../../../i18n/t.js";
import {
  getWorkspacesState,
  subscribeWorkspaces,
} from "../../state/workspaceState.js";
import { AppDropdown, type AppDropdownOption } from "../../ui/appDropdown.js";
import { createLucideIcon } from "../../ui/icons.js";
import { clearKeyedChildren, reconcileKeyedChildren } from "../../ui/reconcileKeyedChildren.js";
import "../../ui/edit-workspace-dialog.css";

function element<Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  className: string,
  text = "",
): HTMLElementTagNameMap[Tag] {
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

function cloneConfig(config: HooksFileConfig): HooksFileConfig {
  const hooks: HooksFileConfig["hooks"] = {};
  for (const event of HOOK_EVENT_NAMES) {
    const groups = config.hooks[event];
    if (!groups || groups.length === 0) continue;
    hooks[event] = groups.map((group) => ({
      ...(group.matcher ? { matcher: group.matcher } : {}),
      ...(group.if ? { if: group.if } : {}),
      ...(group.enabled === false ? { enabled: false } : {}),
      hooks: group.hooks.map((handler) => ({ ...handler })),
    }));
  }
  return {
    ...(config.disableAllHooks ? { disableAllHooks: true } : {}),
    hooks,
  };
}

function handlerSummaryText(handler: HookHandlerConfig): string {
  if (handler.type === "command") return handler.command;
  if (handler.type === "http") return handler.url;
  if (handler.type === "plugin_rpc") {
    return handler.id || handler.method || "larry/hook.invoke";
  }
  return handler.prompt.split("\n")[0] ?? handler.prompt;
}

function sourceBadgeLabel(source: HookConfigSource): string {
  if (source === "user") return t("Global");
  if (source === "project") return ".larry/hooks.json";
  if (source === "claude_project") return ".claude/settings.json";
  if (source === "plugin") return t("Plugin");
  return ".claude/settings.local.json";
}

type EditableHookPointer = {
  event: HookEventName;
  groupIndex: number;
  handlerIndex: number;
  matcher?: string;
  groupIf?: string;
  handler: HookHandlerConfig;
};

export class HooksSettings {
  readonly root = element("div", "setting-hooks");
  readonly addButton = button(t("Add hook"), "setting-btn-primary");
  onStatus: (message: string | null, kind: "ok" | "error" | "info") => void =
    () => {};

  private readonly toolbarHost = element("div", "setting-hooks-toolbar");
  private readonly scopeHost = element("div", "setting-rules-scope");
  private readonly toolbarActions = element("div", "setting-hooks-toolbar-actions");
  private readonly trustHost = element("div", "setting-hooks-trust");
  private readonly listHost = element("div", "setting-rules-list");
  private readonly listEmptyEl = element("p", "setting-field-hint setting-rules-empty");
  private readonly tracesHost = element("div", "setting-hooks-traces");
  private readonly traceDetailsEl = document.createElement("details");
  private readonly traceSummaryEl = document.createElement("summary");
  private readonly traceListEl = element("div", "setting-hooks-trace-list");

  private scopeDropdown: AppDropdown | null = null;
  private scopeSignature = "";
  private scope = "global";
  private snapshot: HooksSnapshot | null = null;
  private dialog: HTMLDialogElement | null = null;
  private disposed = false;
  private chain: Promise<void> = Promise.resolve();
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly bridge: () => Window["jellybot"] = () => window.jellybot,
  ) {
    this.addButton.addEventListener("click", () => this.openHookDialog());

    const jsonBtn = button(t("Edit JSON"), "setting-btn-soft");
    jsonBtn.addEventListener("click", () => this.openJsonDialog());

    const reloadBtn = button(t("Reload"), "setting-btn-soft");
    reloadBtn.title = t("Reload hooks");
    reloadBtn.setAttribute("aria-label", t("Reload hooks"));
    reloadBtn.addEventListener("click", () => {
      void this.refresh(true);
    });

    this.toolbarActions.append(jsonBtn, reloadBtn);
    this.toolbarHost.append(this.scopeHost, this.toolbarActions);
    this.traceDetailsEl.className = "setting-hooks-trace-details";
    this.traceSummaryEl.className = "setting-hooks-trace-summary";
    this.traceDetailsEl.append(this.traceSummaryEl, this.traceListEl);
    this.root.append(
      this.toolbarHost,
      this.trustHost,
      this.listHost,
      this.tracesHost,
    );

    this.unsubscribe = subscribeWorkspaces(() => {
      const prev = this.scope;
      this.renderScope();
      if (this.scope !== prev) {
        void this.refresh();
      }
    });
  }

  async refresh(forceReload = false): Promise<void> {
    const bridge = this.bridge();
    if (!bridge?.listHooks) return;
    this.renderScope();
    const workspacePath = this.selectedWorkspacePath();
    try {
      const next = forceReload && bridge.reloadHooks
        ? await bridge.reloadHooks({ workspacePath })
        : await bridge.listHooks({ workspacePath });
      if (this.disposed) return;
      this.snapshot = next;
      this.renderAll();
      if (forceReload) {
        this.onStatus(t("Reloaded"), "ok");
      }
    } catch {
      if (!this.disposed) {
        this.onStatus(t("Could not load hooks."), "error");
      }
    }
  }

  destroy(): void {
    this.disposed = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.dialog?.close();
    this.dialog = null;
  }

  private selectedWorkspacePath(): string {
    if (this.scope === "global") return "";
    const state = getWorkspacesState();
    return state.workspaces.find((w) => w.id === this.scope)?.path ?? "";
  }

  private renderScope(): void {
    const state = getWorkspacesState();
    const options: AppDropdownOption[] = [
      { value: "global", label: t("Global") },
    ];
    for (const workspace of state.workspaces) {
      options.push({ value: workspace.id, label: workspace.name });
    }
    const signature = options.map((o) => `${o.value}:${o.label}`).join("|");
    if (!options.some((o) => o.value === this.scope)) {
      this.scope = "global";
    }
    if (this.scopeDropdown) {
      if (signature === this.scopeSignature) {
        this.scopeDropdown.value = this.scope;
        return;
      }
      this.scopeDropdown.update(options, this.scope);
      this.scopeSignature = signature;
      return;
    }
    this.scopeDropdown = new AppDropdown(options, this.scope, {
      ariaLabel: t("Hook scope"),
    });
    this.scopeDropdown.addEventListener("change", () => {
      this.scope = this.scopeDropdown?.value ?? "global";
      void this.refresh();
    });
    this.scopeSignature = signature;
    this.scopeHost.replaceChildren(this.scopeDropdown.el);
  }

  private renderAll(): void {
    this.renderTrustSection();
    this.renderList();
    this.renderTraces();
  }

  private renderTrustSection(): void {
    if (this.scope === "global" || !this.snapshot) {
      this.trustHost.replaceChildren();
      return;
    }
    const projectSources = this.snapshot.sources.filter(
      (s) => s.source !== "user" && (s.handlerCount > 0 || s.parseError),
    );
    if (projectSources.length === 0) {
      this.trustHost.replaceChildren();
      return;
    }
    this.trustHost.replaceChildren(
      ...projectSources.map((src) => this.trustRow(src)),
    );
  }

  private trustRow(src: HookSourceFileSummary): HTMLElement {
    const needsTrust =
      src.trustState === "untrusted" || src.trustState === "changed";
    const row = element(
      "div",
      `setting-hook-trust-row ${needsTrust ? "is-warning" : "is-trusted"}`,
    );

    const icon = createLucideIcon(needsTrust ? ShieldAlert : ShieldCheck, {
      size: 15,
    });
    const copy = element("div", "setting-rule-copy");
    const title = element(
      "span",
      "setting-rule-text",
      sourceBadgeLabel(src.source),
    );
    const statusText = src.parseError
      ? t("Invalid JSON: {error}", { error: src.parseError })
      : src.trustState === "changed"
        ? t("File modified since last trust — review and trust again to run.")
        : src.trustState === "untrusted"
          ? t("Untrusted project hooks are blocked until you approve them.")
          : t("Trusted ({count} hooks)", { count: src.handlerCount });
    const meta = element("span", "setting-rule-meta", statusText);
    copy.append(title, meta);

    const actions = element("div", "setting-rule-actions");
    if (needsTrust && !src.parseError) {
      const trustBtn = button(t("Trust"), "setting-btn-primary");
      trustBtn.addEventListener("click", () => {
        void this.mutateTrust("trust", src.path);
      });
      actions.append(trustBtn);
    } else if (src.trustState === "trusted") {
      const revokeBtn = button(t("Revoke"), "setting-btn-soft");
      revokeBtn.addEventListener("click", () => {
        void this.mutateTrust("revoke", src.path);
      });
      actions.append(revokeBtn);
    }

    row.append(icon, copy, actions);
    return row;
  }

  private activeEditableConfig(): HooksFileConfig {
    if (!this.snapshot) return { hooks: {} };
    return this.scope === "global"
      ? cloneConfig(this.snapshot.userConfig)
      : cloneConfig(this.snapshot.projectConfig);
  }

  private renderList(): void {
    const snap = this.snapshot;
    if (!snap) {
      clearKeyedChildren(this.listHost);
      return;
    }

    type HookRowInput = {
      source: HookConfigSource;
      editable: boolean;
      trusted: boolean;
      event: HookEventName;
      groupIndex: number;
      handlerIndex: number;
      matcher?: string;
      groupIf?: string;
      groupEnabled: boolean;
      handler: HookHandlerConfig;
    };

    const rowInputs: HookRowInput[] = [];
    const editableSource: HookConfigSource =
      this.scope === "global" ? "user" : "project";
    const editableConfig =
      this.scope === "global" ? snap.userConfig : snap.projectConfig;
    const editableSummary = snap.sources.find((s) => s.source === editableSource);
    const editableTrusted =
      editableSource === "user" ||
      editableSummary?.trustState === "trusted" ||
      editableSummary?.trustState === "implicit";

    for (const event of HOOK_EVENT_NAMES) {
      const groups = editableConfig.hooks[event] ?? [];
      groups.forEach((group, groupIndex) => {
        group.hooks.forEach((handler, handlerIndex) => {
          rowInputs.push({
            source: editableSource,
            editable: true,
            trusted: editableTrusted,
            event,
            groupIndex,
            handlerIndex,
            ...(group.matcher ? { matcher: group.matcher } : {}),
            ...(group.if ? { groupIf: group.if } : {}),
            groupEnabled: group.enabled !== false,
            handler,
          });
        });
      });
    }

    if (this.scope !== "global") {
      for (const summary of snap.sources) {
        if (
          summary.source !== "claude_project" &&
          summary.source !== "claude_local"
        ) {
          continue;
        }
        const trusted = summary.trustState === "trusted";
        for (const event of HOOK_EVENT_NAMES) {
          const groups = summary.config.hooks[event] ?? [];
          groups.forEach((group, groupIndex) => {
            group.hooks.forEach((handler, handlerIndex) => {
              rowInputs.push({
                source: summary.source,
                editable: false,
                trusted,
                event,
                groupIndex,
                handlerIndex,
                ...(group.matcher ? { matcher: group.matcher } : {}),
                ...(group.if ? { groupIf: group.if } : {}),
                groupEnabled: group.enabled !== false,
                handler,
              });
            });
          });
        }
      }
    }

    this.listEmptyEl.textContent = this.scope === "global"
      ? t("No global hooks configured yet.")
      : t("No hooks configured for this project yet.");

    reconcileKeyedChildren(this.listHost, rowInputs, {
      key: (item) => `${item.source}:${item.event}:${item.groupIndex}:${item.handlerIndex}`,
      signature: (item) => JSON.stringify(item),
      create: (item) => this.renderHookRow(item),
      update: (row, item) => {
        const next = this.renderHookRow(item);
        row.className = next.className;
        row.replaceChildren(...Array.from(next.childNodes));
      },
      empty: () => this.listEmptyEl,
    });
  }

  private renderHookRow(input: {
    source: HookConfigSource;
    editable: boolean;
    trusted: boolean;
    event: HookEventName;
    groupIndex: number;
    handlerIndex: number;
    matcher?: string;
    groupIf?: string;
    groupEnabled: boolean;
    handler: HookHandlerConfig;
  }): HTMLElement {
    const enabled = input.groupEnabled && input.handler.enabled !== false;
    const row = element("div", "setting-rule-row setting-hook-row");
    row.classList.toggle("is-off", !enabled || !input.trusted);

    if (input.editable) {
      const toggle = document.createElement("input");
      toggle.type = "checkbox";
      toggle.className = "setting-toggle setting-toggle-sm";
      toggle.checked = enabled;
      toggle.setAttribute("role", "switch");
      toggle.setAttribute("aria-checked", String(enabled));
      toggle.title = t("Enable hook");
      toggle.setAttribute("aria-label", t("Enable hook"));
      toggle.addEventListener("change", () => {
        const next = this.activeEditableConfig();
        const group = next.hooks[input.event]?.[input.groupIndex];
        const target = group?.hooks[input.handlerIndex];
        if (!target) return;
        if (toggle.checked) {
          delete target.enabled;
          if (group) delete group.enabled;
        } else {
          target.enabled = false;
        }
        void this.saveConfig(next);
      });
      row.append(toggle);
    }

    const copy = element("div", "setting-rule-copy");
    const badges = element("div", "setting-hook-badges");
    badges.append(element("span", "setting-hook-badge is-event", input.event));
    badges.append(element("span", "setting-hook-badge", input.handler.type));
    if (
      (input.handler.type === "command" || input.handler.type === "http") &&
      input.handler.async
    ) {
      badges.append(element("span", "setting-hook-badge", "async"));
    }
    if (input.handler.failClosed) {
      badges.append(element("span", "setting-hook-badge", "fail-closed"));
    }
    if (!input.editable) {
      badges.append(
        element("span", "setting-hook-badge is-source", sourceBadgeLabel(input.source)),
      );
    }
    if (!input.trusted) {
      badges.append(
        element("span", "setting-hook-badge is-warn", t("Untrusted")),
      );
    }

    const summary = element(
      "span",
      "setting-rule-text setting-hook-target",
      handlerSummaryText(input.handler),
    );

    const metaParts: string[] = [];
    if (input.matcher) metaParts.push(`matcher: ${input.matcher}`);
    const effIf = input.handler.if ?? input.groupIf;
    if (effIf) metaParts.push(`if: ${effIf}`);
    if (typeof input.handler.timeout === "number") {
      metaParts.push(`${input.handler.timeout}s`);
    }
    if (!enabled) metaParts.push(t("Disabled"));
    const meta = element("span", "setting-rule-meta", metaParts.join(" · "));
    meta.hidden = metaParts.length === 0;

    copy.append(badges, summary, meta);

    const actions = element("div", "setting-rule-actions");

    const testBtn = element("button", "setting-rule-btn");
    testBtn.type = "button";
    testBtn.title = t("Test hook");
    testBtn.setAttribute("aria-label", t("Test hook"));
    testBtn.append(createLucideIcon(Play, { size: 13 }));
    testBtn.addEventListener("click", () => {
      void this.runTest(input.event, input.handler, input.matcher, effIf);
    });
    actions.append(testBtn);

    if (input.editable) {
      const editBtn = button(t("Edit"), "setting-btn-soft");
      editBtn.setAttribute("aria-label", t("Edit hook"));
      editBtn.addEventListener("click", () => {
        this.openHookDialog({
          event: input.event,
          groupIndex: input.groupIndex,
          handlerIndex: input.handlerIndex,
          ...(input.matcher ? { matcher: input.matcher } : {}),
          ...(input.groupIf ? { groupIf: input.groupIf } : {}),
          handler: input.handler,
        });
      });

      const removeBtn = element(
        "button",
        "setting-rule-btn setting-rule-btn-danger",
      );
      removeBtn.type = "button";
      removeBtn.title = t("Remove hook");
      removeBtn.setAttribute("aria-label", t("Remove hook"));
      removeBtn.append(createLucideIcon(Trash2, { size: 14 }));
      removeBtn.addEventListener("click", () => {
        const next = this.activeEditableConfig();
        const groups = next.hooks[input.event];
        const group = groups?.[input.groupIndex];
        if (!groups || !group) return;
        group.hooks.splice(input.handlerIndex, 1);
        if (group.hooks.length === 0) {
          groups.splice(input.groupIndex, 1);
        }
        if (groups.length === 0) {
          delete next.hooks[input.event];
        }
        void this.saveConfig(next);
      });

      actions.append(editBtn, removeBtn);
    }

    row.append(copy, actions);
    return row;
  }

  private renderTraces(): void {
    const traces = this.snapshot?.recentTraces ?? [];
    if (traces.length === 0) {
      this.tracesHost.replaceChildren();
      return;
    }
    this.traceSummaryEl.textContent = t("Recent hook runs ({count})", {
      count: traces.length,
    });
    reconcileKeyedChildren(this.traceListEl, traces.slice(0, 12), {
      key: (trace, index) => `${trace.timestamp ?? index}:${trace.event}:${trace.target}`,
      signature: (trace) => JSON.stringify(trace),
      create: (trace) => this.renderTraceRow(trace),
      update: (row, trace) => {
        const next = this.renderTraceRow(trace);
        row.className = next.className;
        row.replaceChildren(...Array.from(next.childNodes));
      },
    });
    if (this.traceDetailsEl.parentElement !== this.tracesHost) {
      this.tracesHost.replaceChildren(this.traceDetailsEl);
    }
  }

  private renderTraceRow(trace: HookExecutionTrace): HTMLElement {
    const row = element("div", "setting-hook-trace-row");
    const status = element(
      "span",
      `setting-hook-badge ${
        trace.status === "blocked" || trace.status === "error" || trace.status === "timeout" || trace.status === "skipped_untrusted"
          ? "is-warn"
          : ""
      }`.trim(),
      trace.status,
    );
    const label = element(
      "span",
      "setting-hook-trace-text",
      `${trace.event} · ${trace.handlerType} · ${trace.target}`,
    );
    const metaParts = [`${trace.durationMs}ms`];
    if (typeof trace.exitCode === "number") metaParts.push(`exit ${trace.exitCode}`);
    if (typeof trace.httpStatus === "number") metaParts.push(`HTTP ${trace.httpStatus}`);
    if (trace.decisionSummary) metaParts.push(trace.decisionSummary);
    if (trace.error) metaParts.push(trace.error);
    const meta = element("span", "setting-rule-meta", metaParts.join(" · "));
    row.append(status, label, meta);
    return row;
  }

  private async runTest(
    event: HookEventName,
    handler: HookHandlerConfig,
    matcher?: string,
    ifExpr?: string,
  ): Promise<void> {
    const bridge = this.bridge();
    if (!bridge?.testHook) return;
    this.onStatus(t("Testing hook…"), "info");
    try {
      const res = await bridge.testHook({
        event,
        handler,
        workspacePath: this.selectedWorkspacePath(),
        ...(matcher ? { matcher } : {}),
        ...(ifExpr ? { if: ifExpr } : {}),
      });
      if (this.disposed) return;
      if (!res.ok) {
        this.onStatus(
          t("Hook error ({ms}ms): {error}", {
            ms: res.durationMs,
            error: res.error ?? "failed",
          }),
          "error",
        );
      } else {
        const decision =
          res.merged?.permissionDecision ??
          res.merged?.decision ??
          (res.merged?.continue === false ? "stop" : "allow");
        this.onStatus(
          t("Hook tested ({ms}ms) → {decision}", {
            ms: res.durationMs,
            decision,
          }),
          "ok",
        );
      }
      await this.refresh();
    } catch {
      if (!this.disposed) this.onStatus(t("Could not test hook."), "error");
    }
  }

  private openHookDialog(editing?: EditableHookPointer): void {
    if (this.dialog) return;
    const dialog = element(
      "dialog",
      "edit-workspace-dialog setting-hook-dialog",
    );
    this.dialog = dialog;

    const heading = element(
      "h2",
      "edit-workspace-title",
      editing ? t("Edit hook") : t("Add hook"),
    );
    heading.id = "setting-hook-dialog-title";
    dialog.setAttribute("aria-labelledby", heading.id);

    const form = element("form", "setting-login-form");
    form.method = "dialog";
    form.autocomplete = "off";

    const eventDropdown = new AppDropdown(
      HOOK_EVENT_NAMES.map((ev) => ({ value: ev, label: ev })),
      editing?.event ?? "PreToolUse",
      { ariaLabel: t("Event") },
    );

    const typeDropdown = new AppDropdown(
      HOOK_HANDLER_TYPES.map((kind) => ({ value: kind, label: kind })),
      editing?.handler.type ?? "command",
      { ariaLabel: t("Handler type") },
    );

    const matcherInput = document.createElement("input");
    matcherInput.type = "text";
    matcherInput.className = "setting-input";
    matcherInput.value = editing?.matcher ?? "";
    matcherInput.placeholder = t("e.g. Bash|Edit|Write or run_shell");

    const ifInput = document.createElement("input");
    ifInput.type = "text";
    ifInput.className = "setting-input";
    ifInput.value = editing?.handler.if ?? editing?.groupIf ?? "";
    ifInput.placeholder = t("Optional rule, e.g. Bash(git *) or Edit(*.ts)");

    const commandArea = document.createElement("textarea");
    commandArea.className = "setting-input setting-hook-textarea";
    commandArea.rows = 3;
    commandArea.value =
      editing?.handler.type === "command" ? editing.handler.command : "";
    commandArea.placeholder = t("Shell command to execute (receives JSON on stdin)");

    const urlInput = document.createElement("input");
    urlInput.type = "url";
    urlInput.className = "setting-input";
    urlInput.value = editing?.handler.type === "http" ? editing.handler.url : "";
    urlInput.placeholder = "http://localhost:8080/hooks";

    const headersArea = document.createElement("textarea");
    headersArea.className = "setting-input setting-hook-textarea";
    headersArea.rows = 2;
    headersArea.value =
      editing?.handler.type === "http" && editing.handler.headers
        ? JSON.stringify(editing.handler.headers, null, 2)
        : "";
    headersArea.placeholder = '{"Authorization": "Bearer $HOOK_TOKEN"}';

    const allowedEnvInput = document.createElement("input");
    allowedEnvInput.type = "text";
    allowedEnvInput.className = "setting-input";
    allowedEnvInput.value =
      editing?.handler.type === "http" && editing.handler.allowedEnvVars
        ? editing.handler.allowedEnvVars.join(", ")
        : "";
    allowedEnvInput.placeholder = "HOOK_TOKEN, API_SECRET";

    const promptArea = document.createElement("textarea");
    promptArea.className = "setting-input setting-hook-textarea";
    promptArea.rows = 4;
    promptArea.value =
      editing?.handler.type === "prompt" || editing?.handler.type === "agent"
        ? editing.handler.prompt
        : "";
    promptArea.placeholder = t(
      "Evaluation prompt (use $ARGUMENTS for the hook event JSON)",
    );

    const modelInput = document.createElement("input");
    modelInput.type = "text";
    modelInput.className = "setting-input";
    modelInput.value =
      editing?.handler.type === "prompt" || editing?.handler.type === "agent"
        ? (editing.handler.model ?? "")
        : "";
    modelInput.placeholder = t("Optional model override");

    const timeoutInput = document.createElement("input");
    timeoutInput.type = "number";
    timeoutInput.min = "1";
    timeoutInput.max = "600";
    timeoutInput.className = "setting-input";
    timeoutInput.value =
      typeof editing?.handler.timeout === "number"
        ? String(editing.handler.timeout)
        : "";
    timeoutInput.placeholder = "60";

    const statusMsgInput = document.createElement("input");
    statusMsgInput.type = "text";
    statusMsgInput.className = "setting-input";
    statusMsgInput.value = editing?.handler.statusMessage ?? "";
    statusMsgInput.placeholder = t("Optional progress text while running");

    const makeCheckbox = (label: string, checked: boolean) => {
      const wrap = element("label", "setting-hook-check");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.className = "setting-toggle setting-toggle-sm";
      box.checked = checked;
      wrap.append(box, element("span", "setting-field-label", label));
      return { wrap, box };
    };

    const asyncCheck = makeCheckbox(
      t("Async (run in background)"),
      Boolean(
        editing &&
          (editing.handler.type === "command" || editing.handler.type === "http") &&
          editing.handler.async,
      ),
    );
    const failClosedCheck = makeCheckbox(
      t("Fail closed on error"),
      Boolean(editing?.handler.failClosed),
    );
    const onceCheck = makeCheckbox(
      t("Run once per session"),
      Boolean(editing?.handler.once),
    );

    const wrapField = (
      label: string,
      control: HTMLElement,
      asDiv = false,
    ) => {
      const field = element(asDiv ? "div" : "label", "setting-field");
      field.append(element("span", "setting-field-label", label), control);
      return field;
    };

    const rowTwo = element("div", "setting-hook-grid");
    rowTwo.append(
      wrapField(t("Event"), eventDropdown.el, true),
      wrapField(t("Handler type"), typeDropdown.el, true),
    );

    const matchRow = element("div", "setting-hook-grid");
    matchRow.append(
      wrapField(t("Matcher"), matcherInput),
      wrapField(t("Condition (if)"), ifInput),
    );

    const commandSection = element("div", "setting-hook-section");
    commandSection.append(wrapField(t("Command"), commandArea));

    const httpSection = element("div", "setting-hook-section");
    httpSection.append(
      wrapField(t("URL"), urlInput),
      wrapField(t("Headers (JSON)"), headersArea),
      wrapField(t("Allowed env vars"), allowedEnvInput),
    );

    const llmSection = element("div", "setting-hook-section");
    llmSection.append(
      wrapField(t("Prompt"), promptArea),
      wrapField(t("Model"), modelInput),
    );

    const extraRow = element("div", "setting-hook-grid");
    extraRow.append(
      wrapField(t("Timeout (s)"), timeoutInput),
      wrapField(t("Status message"), statusMsgInput),
    );

    const checksRow = element("div", "setting-hook-checks");
    checksRow.append(asyncCheck.wrap, failClosedCheck.wrap, onceCheck.wrap);

    const errorLine = element("p", "setting-field-hint setting-hook-error", "");
    errorLine.hidden = true;

    const syncVisibility = () => {
      const kind = typeDropdown.value as HookHandlerType;
      commandSection.hidden = kind !== "command";
      httpSection.hidden = kind !== "http";
      llmSection.hidden = kind !== "prompt" && kind !== "agent";
      asyncCheck.wrap.hidden = kind !== "command" && kind !== "http";
    };
    typeDropdown.addEventListener("change", syncVisibility);
    syncVisibility();

    const buildDraft = ():
      | { ok: true; event: HookEventName; matcher?: string; handler: HookHandlerConfig }
      | { ok: false; error: string } => {
      const event = eventDropdown.value as HookEventName;
      const kind = typeDropdown.value as HookHandlerType;
      const matcher = matcherInput.value.trim();
      const ifExpr = ifInput.value.trim();
      const timeoutNum = Number(timeoutInput.value.trim());
      const statusMessage = statusMsgInput.value.trim();

      const common = {
        ...(Number.isFinite(timeoutNum) && timeoutNum > 0
          ? { timeout: Math.floor(timeoutNum) }
          : {}),
        ...(statusMessage ? { statusMessage } : {}),
        ...(ifExpr ? { if: ifExpr } : {}),
        ...(failClosedCheck.box.checked ? { failClosed: true } : {}),
        ...(onceCheck.box.checked ? { once: true } : {}),
      };

      let handler: HookHandlerConfig;
      if (kind === "command") {
        const command = commandArea.value.trim();
        if (!command) return { ok: false, error: t("Command is required.") };
        handler = {
          ...common,
          type: "command",
          command,
          ...(asyncCheck.box.checked ? { async: true } : {}),
        };
      } else if (kind === "http") {
        const url = urlInput.value.trim();
        if (!url) return { ok: false, error: t("URL is required.") };
        let headers: Record<string, string> | undefined;
        const rawHeaders = headersArea.value.trim();
        if (rawHeaders) {
          try {
            const parsed: unknown = JSON.parse(rawHeaders);
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
              return { ok: false, error: t("Headers must be a JSON object.") };
            }
            headers = {};
            for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
              if (k.trim() && typeof v === "string") headers[k.trim()] = v;
            }
          } catch {
            return { ok: false, error: t("Headers must be valid JSON.") };
          }
        }
        const allowedEnvVars = allowedEnvInput.value
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        handler = {
          ...common,
          type: "http",
          url,
          ...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
          ...(allowedEnvVars.length > 0 ? { allowedEnvVars } : {}),
          ...(asyncCheck.box.checked ? { async: true } : {}),
        };
      } else {
        const prompt = promptArea.value.trim();
        if (!prompt) return { ok: false, error: t("Prompt is required.") };
        const model = modelInput.value.trim();
        handler = {
          ...common,
          type: kind,
          prompt,
          ...(model ? { model } : {}),
        };
      }

      return {
        ok: true,
        event,
        ...(matcher ? { matcher } : {}),
        handler,
      };
    };

    const actions = element("div", "setting-card-actions");
    const cancel = button(t("Cancel"));
    cancel.addEventListener("click", () => dialog.close());
    const save = button(t("Save"), "setting-btn-primary");
    save.type = "submit";
    actions.append(cancel, save);

    form.append(
      rowTwo,
      matchRow,
      commandSection,
      httpSection,
      llmSection,
      extraRow,
      checksRow,
      errorLine,
      actions,
    );
    dialog.append(heading, form);

    dialog.addEventListener(
      "close",
      () => {
        eventDropdown.dispose();
        typeDropdown.dispose();
        this.dialog = null;
        dialog.remove();
      },
      { once: true },
    );

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const draft = buildDraft();
      if (!draft.ok) {
        errorLine.textContent = draft.error;
        errorLine.hidden = false;
        return;
      }
      const next = this.activeEditableConfig();
      if (editing) {
        const oldGroups = next.hooks[editing.event];
        const oldGroup = oldGroups?.[editing.groupIndex];
        if (oldGroups && oldGroup) {
          oldGroup.hooks.splice(editing.handlerIndex, 1);
          if (oldGroup.hooks.length === 0) {
            oldGroups.splice(editing.groupIndex, 1);
          }
          if (oldGroups.length === 0) {
            delete next.hooks[editing.event];
          }
        }
      }
      const groups: HookMatcherGroup[] = next.hooks[draft.event] ?? [];
      const matchingGroup = groups.find(
        (g) => (g.matcher ?? "") === (draft.matcher ?? "") && !g.if,
      );
      if (matchingGroup) {
        matchingGroup.hooks.push(draft.handler);
      } else {
        groups.push({
          ...(draft.matcher ? { matcher: draft.matcher } : {}),
          hooks: [draft.handler],
        });
      }
      next.hooks[draft.event] = groups;
      dialog.close();
      void this.saveConfig(next);
    });

    document.body.append(dialog);
    dialog.showModal();
  }

  private openJsonDialog(): void {
    if (this.dialog) return;
    const dialog = element(
      "dialog",
      "edit-workspace-dialog setting-hook-dialog",
    );
    this.dialog = dialog;

    const heading = element(
      "h2",
      "edit-workspace-title",
      t("Edit hooks JSON"),
    );
    heading.id = "setting-hook-json-title";
    dialog.setAttribute("aria-labelledby", heading.id);

    const form = element("form", "setting-login-form");
    form.method = "dialog";
    form.autocomplete = "off";

    const area = document.createElement("textarea");
    area.className = "setting-input setting-hook-json-input";
    area.rows = 14;
    area.spellcheck = false;
    area.value = JSON.stringify(this.activeEditableConfig(), null, 2);

    const field = element("label", "setting-field");
    field.append(
      element("span", "setting-field-label", t("Claude Code hooks JSON")),
      area,
    );

    const errorLine = element("p", "setting-field-hint setting-hook-error", "");
    errorLine.hidden = true;

    const actions = element("div", "setting-card-actions");
    const cancel = button(t("Cancel"));
    cancel.addEventListener("click", () => dialog.close());
    const save = button(t("Save"), "setting-btn-primary");
    save.type = "submit";
    actions.append(cancel, save);

    form.append(field, errorLine, actions);
    dialog.append(heading, form);

    dialog.addEventListener(
      "close",
      () => {
        this.dialog = null;
        dialog.remove();
      },
      { once: true },
    );

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      try {
        const parsed: unknown = JSON.parse(area.value);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          errorLine.textContent = t("Root value must be a JSON object.");
          errorLine.hidden = false;
          return;
        }
        dialog.close();
        void this.saveConfig(parsed as HooksFileConfig);
      } catch {
        errorLine.textContent = t("Invalid JSON syntax.");
        errorLine.hidden = false;
      }
    });

    document.body.append(dialog);
    dialog.showModal();
    area.focus();
  }

  private saveConfig(config: HooksFileConfig): Promise<void> {
    const scope = this.scope;
    const workspacePath = this.selectedWorkspacePath();
    this.chain = this.chain.then(async () => {
      const bridge = this.bridge();
      if (!bridge) return;
      this.onStatus(t("Saving…"), "info");
      try {
        const next =
          scope === "global"
            ? await bridge.saveUserHooks({ workspacePath, config })
            : await bridge.saveProjectHooks({ workspacePath, config });
        if (this.disposed) return;
        this.snapshot = next;
        this.renderAll();
        this.onStatus(t("Saved"), "ok");
      } catch {
        if (!this.disposed) this.onStatus(t("Could not save hooks."), "error");
      }
    });
    return this.chain;
  }

  private mutateTrust(
    action: "trust" | "revoke",
    filePath: string,
  ): Promise<void> {
    const workspacePath = this.selectedWorkspacePath();
    this.chain = this.chain.then(async () => {
      const bridge = this.bridge();
      if (!bridge) return;
      this.onStatus(t("Updating…"), "info");
      try {
        const next =
          action === "trust"
            ? await bridge.trustHookFile({ workspacePath, filePath })
            : await bridge.revokeHookFile({ workspacePath, filePath });
        if (this.disposed) return;
        this.snapshot = next;
        this.renderAll();
        this.onStatus(
          action === "trust" ? t("Trusted") : t("Trust revoked"),
          "ok",
        );
      } catch {
        if (!this.disposed) {
          this.onStatus(t("Could not update hook trust."), "error");
        }
      }
    });
    return this.chain;
  }
}
