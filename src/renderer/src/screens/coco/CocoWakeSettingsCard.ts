import type { CocoSettings } from "../../../../coco/types.js";
import { COCO_WAKE_EVENTS, type CocoWakeEvent, type CocoWakeSettings } from "../../../../coco/wakeSettings.js";
import { t } from "../../../../i18n/t.js";
import { cocoState } from "../../state/cocoState.js";
import { createMonoIcon } from "../../ui/monoIcon.js";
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
  body.append(loading, rows);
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
  const syncControls = (): void => {
    const disabled = !saved?.enabled || saving;
    for (const toggle of switches.values()) toggle.disabled = disabled;
    save.disabled = disabled;
    save.textContent = t(saving ? "Saving…" : "Save changes");
  };
  const setSettings = (settings: CocoSettings, resetDraft = false): void => {
    for (const [event, toggle] of switches) {
      if (!saved || resetDraft || toggle.checked === (saved.wakeEvents?.[event] !== false)) {
        toggle.checked = settings.wakeEvents?.[event] !== false;
      }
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
    saving = true;
    status.hidden = true;
    syncControls();
    try {
      const snapshot = await window.jellybot!.cocoCommand({ type: "wakeSettings", events });
      cocoState.publish(snapshot);
      setSettings(snapshot.settings, true);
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
