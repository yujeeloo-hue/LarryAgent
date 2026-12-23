import type { CocoSettings } from "../../../../coco/types.js";
import {
  COCO_WAKE_EVENTS,
  isPluginWakeEnabled,
  resolvePluginWakeSecurityMode,
  type CocoPluginWakeRules,
  type CocoPluginWakeSecurityMode,
  type CocoWakeEvent,
  type CocoWakeSettings,
} from "../../../../coco/wakeSettings.js";
import type { PluginCocoWakeOption } from "../../../../plugins/types.js";
import { t } from "../../../../i18n/t.js";
import { cocoState } from "../../state/cocoState.js";
import { dispatchPluginLink } from "../../state/pluginUiRegistry.js";
import { AppDropdown } from "../../ui/appDropdown.js";
import { showConfirm } from "../../ui/messageDialogs.js";
import { createMonoIcon } from "../../ui/monoIcon.js";
import { reconcileKeyedChildren } from "../../ui/reconcileKeyedChildren.js";
import { el, input } from "./dom.js";

const eventCopy: Record<CocoWakeEvent, readonly [string, string]> = {
  work_status: ["Task status changes", "When a CoCo task completes, needs a decision, or is found interrupted at startup."],
  workspace_added: ["Project added", "When a new project is added to CoCo's scope."],
  workspace_removed: ["Project removed", "When a project in CoCo's scope is removed."],
  project_memory: ["Project memory updated", "Processes updates to PROJECT.md during heartbeat checks."],
  project_worklog: ["Project work log updated", "Processes updates to docs/WORKLOG.md during heartbeat checks."],
  vcs: ["Version control changes", "Checks for changes to the checked-out Git commit or SVN revision."],
  skill_library: ["Skill library changes", "When skill curation applies a change or creates a proposal for review."],
  idle_greeting: ["Idle greeting", "CoCo may greet you when a heartbeat finds no changes and no tasks are active."],
  visit: ["Opening CoCo", "CoCo may report progress, surface pending decisions, or greet you when you open its page."],
};

type PluginRowControls = {
  plugin: PluginCocoWakeOption;
  nameEl: HTMLElement;
  hintEl: HTMLElement;
  authNoteEl: HTMLElement;
  toggle: HTMLInputElement;
  modeDropdown: AppDropdown;
};

export function createCocoWakeSettingsCard() {
  const card = el("form", "setting-card coco-wake-settings");
  const header = el("div", "setting-card-header");
  const icon = el("div", "setting-card-icon");
  icon.append(createMonoIcon("notifications", 20));
  const titles = el("div", "setting-card-titles");
  const title = el("h3", "setting-card-title", t("Automatic wake-up events"));
  title.id = "setting-coco-wake-title";
  card.setAttribute("aria-labelledby", title.id);
  const guidance = el("p", "setting-card-desc", t("Enable CoCo to change its wake-up events."));
  titles.append(title);
  header.append(icon, titles);

  const body = el("div", "setting-card-body");
  const loading = el("p", "setting-field-hint", t("Loading CoCo settings…"));
  const rows = el("div", "setting-mode-rows");
  rows.hidden = true;
  const pluginSection = el("div", "coco-wake-plugin-section");
  pluginSection.hidden = true;
  const pluginHeading = el("h4", "coco-wake-plugin-heading", t("Plugin events"));
  const pluginRows = el("div", "setting-mode-rows");
  pluginSection.append(pluginHeading, pluginRows);
  body.append(loading, rows, pluginSection);
  const footer = el("div", "setting-card-footer");
  const status = el("p", "setting-card-status");
  status.hidden = true;
  const actions = el("div", "setting-card-actions");
  actions.hidden = true;
  const save = el("button", "setting-btn setting-btn-primary", t("Save changes"));
  save.type = "submit";
  actions.append(save);
  footer.append(status, actions);
  card.append(header, body, footer);

  const switches = new Map<CocoWakeEvent, HTMLInputElement>();
  for (const event of COCO_WAKE_EVENTS) {
    const row = el("label", "setting-toggle-row");
    const copy = el("span", "setting-toggle-copy");
    const [label, description] = eventCopy[event];
    const name = el("span", "setting-field-label", t(label));
    name.id = `setting-coco-wake-${event}-label`;
    const hint = el("span", "setting-field-hint", t(description));
    hint.id = `setting-coco-wake-${event}-hint`;
    copy.append(name, hint);

    const toggle = input("", "checkbox");
    toggle.name = event;
    toggle.className = "setting-toggle";
    toggle.setAttribute("role", "switch");
    toggle.setAttribute("aria-labelledby", name.id);
    toggle.setAttribute("aria-describedby", hint.id);
    toggle.addEventListener("change", () => { status.hidden = true; });
    switches.set(event, toggle);
    row.append(copy, toggle);
    rows.append(row);
  }

  let saved: CocoSettings | undefined;
  let saving = false;
  const pluginControls = new Map<string, PluginRowControls>();

  const syncControls = (): void => {
    const disabled = !saved?.enabled || saving;
    for (const toggle of switches.values()) toggle.disabled = disabled;
    for (const ctrl of pluginControls.values()) {
      const permitted = ctrl.plugin.permissionDecision === "allow";
      ctrl.toggle.disabled = disabled || !permitted;
      ctrl.modeDropdown.disabled = disabled || !permitted;
    }
    save.disabled = disabled;
    save.textContent = t(saving ? "Saving…" : "Save changes");
  };

  const renderPluginRows = (
    options: readonly PluginCocoWakeOption[],
    settings: CocoSettings,
    resetDraft: boolean,
  ): void => {
    reconcileKeyedChildren(pluginRows, options, {
      key: (plugin) => plugin.dir,
      create: (plugin) => {
        const row = el("div", "setting-toggle-row coco-plugin-wake-row");
        const copy = el("div", "setting-toggle-copy");
        const nameEl = el("span", "setting-field-label", plugin.displayName);
        nameEl.id = `setting-coco-wake-plugin-${plugin.dir}-label`;
        const description = plugin.description.trim();
        const hintEl = el("span", "setting-field-hint coco-plugin-wake-desc", description);
        hintEl.id = `setting-coco-wake-plugin-${plugin.dir}-hint`;
        hintEl.hidden = !description;
        const authNoteEl = el("span", "setting-field-hint coco-plugin-wake-auth-note");
        authNoteEl.id = `setting-coco-wake-plugin-${plugin.dir}-auth`;
        authNoteEl.append(
          document.createTextNode(`${t("Allow the Wake CoCo permission in Tools & Plugins first.")} `),
        );
        const link = document.createElement("a");
        link.className = "coco-plugin-wake-auth-link";
        link.href = `plugin-manage://${encodeURIComponent(plugin.dir)}?tab=permissions`;
        link.textContent = t("Manage permission");
        link.addEventListener("click", (ev) => {
          ev.preventDefault();
          dispatchPluginLink(link.href);
        });
        authNoteEl.append(link);
        authNoteEl.hidden = plugin.permissionDecision === "allow";
        copy.append(nameEl, hintEl, authNoteEl);

        const initialEnabled = isPluginWakeEnabled(settings.pluginWakeRules, plugin.dir);
        const initialMode = resolvePluginWakeSecurityMode(settings.pluginWakeRules, plugin.dir);

        const modeDropdown = new AppDropdown(
          [
            {
              value: "strict",
              label: t("Strict (Confirm each)"),
              hint: t("Ask for manual confirmation before CoCo executes"),
            },
            {
              value: "high_risk",
              label: t("High Risk (Auto-check)"),
              hint: t("Auto-screen with decision LLM; block risky events"),
            },
          ],
          initialMode,
          {
            className: "coco-plugin-wake-mode",
            menuClassName: "coco-plugin-wake-mode-menu",
            ariaLabel: t("Security mode for {name}", { name: plugin.displayName }),
          },
        );
        let confirmingHighRisk = false;
        modeDropdown.addEventListener("change", () => {
          status.hidden = true;
          if (modeDropdown.value !== "high_risk" || confirmingHighRisk) return;
          const liveName = pluginControls.get(plugin.dir)?.plugin.displayName ?? plugin.displayName;
          confirmingHighRisk = true;
          void showConfirm(
            t("High-risk mode allows CoCo to automatically wake and execute with full permissions on external events from \"{name}\" without manual approval each time.", {
              name: liveName,
            }),
            {
              title: t("Enable High-Risk Mode?"),
              detail: t("Although inbound and outbound AI safety checks run automatically, AI screening cannot guarantee zero false negatives against prompt injection, privacy leaks, or unintended actions. Only enable this for trusted sources."),
              confirmLabel: t("I understand the risks, enable"),
              cancelLabel: t("Keep Strict"),
              tone: "warning",
              destructive: true,
            },
          )
            .then((confirmed) => {
              if (!confirmed) {
                modeDropdown.value = "strict";
              }
            })
            .finally(() => {
              confirmingHighRisk = false;
            });
        });

        const toggle = input("", "checkbox");
        toggle.name = `plugin:${plugin.dir}`;
        toggle.className = "setting-toggle";
        toggle.checked = initialEnabled;
        toggle.setAttribute("role", "switch");
        const syncToggleAria = (): void => {
          const describedBy = [
            !hintEl.hidden ? hintEl.id : "",
            !authNoteEl.hidden ? authNoteEl.id : "",
          ].filter(Boolean);
          if (describedBy.length > 0) toggle.setAttribute("aria-describedby", describedBy.join(" "));
          else toggle.removeAttribute("aria-describedby");
        };
        toggle.setAttribute("aria-labelledby", nameEl.id);
        syncToggleAria();
        toggle.addEventListener("change", () => { status.hidden = true; });

        const controls = el("div", "coco-plugin-wake-controls");
        controls.append(modeDropdown.el, toggle);
        row.append(copy, controls);
        pluginControls.set(plugin.dir, {
          plugin,
          nameEl,
          hintEl,
          authNoteEl,
          toggle,
          modeDropdown,
        });
        return row;
      },
      update: (_row, plugin) => {
        const ctrl = pluginControls.get(plugin.dir);
        if (!ctrl) return;
        ctrl.plugin = plugin;
        ctrl.nameEl.textContent = plugin.displayName;
        const description = plugin.description.trim();
        ctrl.hintEl.textContent = description;
        ctrl.hintEl.hidden = !description;
        ctrl.authNoteEl.hidden = plugin.permissionDecision === "allow";
        const describedBy = [
          !ctrl.hintEl.hidden ? ctrl.hintEl.id : "",
          !ctrl.authNoteEl.hidden ? ctrl.authNoteEl.id : "",
        ].filter(Boolean);
        if (describedBy.length > 0) ctrl.toggle.setAttribute("aria-describedby", describedBy.join(" "));
        else ctrl.toggle.removeAttribute("aria-describedby");
        const prevEnabled = saved ? isPluginWakeEnabled(saved.pluginWakeRules, plugin.dir) : undefined;
        const nextEnabled = isPluginWakeEnabled(settings.pluginWakeRules, plugin.dir);
        if (!saved || resetDraft || ctrl.toggle.checked === prevEnabled) {
          ctrl.toggle.checked = nextEnabled;
        }
        const prevMode = saved ? resolvePluginWakeSecurityMode(saved.pluginWakeRules, plugin.dir) : undefined;
        const nextMode = resolvePluginWakeSecurityMode(settings.pluginWakeRules, plugin.dir);
        if (!saved || resetDraft || ctrl.modeDropdown.value === prevMode) {
          ctrl.modeDropdown.value = nextMode;
        }
      },
      onRemove: (_row, dir) => {
        const ctrl = pluginControls.get(dir);
        ctrl?.modeDropdown.dispose();
        pluginControls.delete(dir);
      },
    });
    pluginSection.hidden = options.length === 0;
  };

  const setSettings = (
    settings: CocoSettings,
    resetDraft = false,
    pluginWakeOptions?: readonly PluginCocoWakeOption[],
  ): void => {
    for (const [event, toggle] of switches) {
      if (!saved || resetDraft || toggle.checked === (saved.wakeEvents?.[event] !== false)) {
        toggle.checked = settings.wakeEvents?.[event] !== false;
      }
    }
    if (pluginWakeOptions !== undefined) {
      renderPluginRows(pluginWakeOptions, settings, resetDraft);
    }
    if (!settings.enabled && saved?.enabled) status.hidden = true;
    saved = settings;
    loading.hidden = true;
    rows.hidden = actions.hidden = false;
    if (settings.enabled) guidance.remove();
    else if (!guidance.parentNode) titles.append(guidance);
    syncControls();
  };
  const setUnavailable = (message: string): void => { loading.textContent = message; };

  card.addEventListener("submit", async event => {
    event.preventDefault();
    if (!saved?.enabled || saving) return;
    const events: CocoWakeSettings = {};
    for (const [key, toggle] of switches) {
      if (toggle.checked !== (saved.wakeEvents?.[key] !== false)) events[key] = toggle.checked;
    }
    const pluginRules: CocoPluginWakeRules = {};
    for (const [dir, ctrl] of pluginControls) {
      const nextEnabled = ctrl.toggle.checked;
      const nextMode: CocoPluginWakeSecurityMode =
        ctrl.modeDropdown.value === "high_risk" ? "high_risk" : "strict";
      const prevEnabled = isPluginWakeEnabled(saved.pluginWakeRules, dir);
      const prevMode = resolvePluginWakeSecurityMode(saved.pluginWakeRules, dir);
      if (nextEnabled !== prevEnabled || nextMode !== prevMode) {
        pluginRules[dir] = { enabled: nextEnabled, securityMode: nextMode };
      }
    }
    saving = true;
    status.hidden = true;
    syncControls();
    try {
      const snapshot = await window.jellybot!.cocoCommand({
        type: "wakeSettings",
        ...(Object.keys(events).length > 0 ? { events } : {}),
        ...(Object.keys(pluginRules).length > 0 ? { pluginRules } : {}),
      });
      cocoState.publish(snapshot);
      setSettings(snapshot.settings, true, snapshot.pluginWakeOptions ?? []);
      status.className = "setting-card-status is-ok";
      status.setAttribute("role", "status");
      status.textContent = t("Settings saved");
    } catch (error) {
      status.className = "setting-card-status is-error";
      status.setAttribute("role", "alert");
      status.textContent = String(error);
    } finally {
      saving = false;
      status.hidden = false;
      syncControls();
    }
  });
  return { card, status, setSettings, setUnavailable };
}
