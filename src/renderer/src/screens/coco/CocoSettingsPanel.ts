import type { CocoSettings, CocoSnapshot } from "../../../../coco/types.js";
import { cocoActiveTasksForDisable, cocoActiveTasksForWorkspaces } from "../../../../coco/status.js";
import cocoShape from "../../assets/coco/running/band-32.txt?raw";
import { cocoState } from "../../state/cocoState.js";
import { showCocoActivationDialog } from "./CocoActivationDialog.js";
import { createCocoWakeSettingsCard } from "./CocoWakeSettingsCard.js";
import { el, input } from "./dom.js";
import { AppDropdown, type AppDropdownOption } from "../../ui/appDropdown.js";
import { showConfirm } from "../../ui/messageDialogs.js";
import "../../ui/mono-icon.css";
import "./coco.css";
import { t } from "../../../../i18n/t.js";

function modelDropdown(
  selected: string,
  defaultLabel: string,
  ariaLabel: string,
): AppDropdown {
  const dropdown = new AppDropdown(
    [
      { value: "", label: defaultLabel },
      ...(selected ? [{ value: selected, label: t("Selected model") }] : []),
    ],
    selected,
    { ariaLabel },
  );
  void window.jellybot
    ?.getWorkspaceSettings()
    .then((settings) => {
      const current = dropdown.value;
      const providers = settings.providers;
      const options: AppDropdownOption[] = [
        { value: "", label: defaultLabel },
        ...providers.map((p) => ({
          value: p.id,
          label: `${p.name} · ${p.modelId}`,
        })),
      ];
      if (current && !providers.some((p) => p.id === current)) {
        options.push({ value: current, label: t("Unavailable model — choose another") });
      }
      dropdown.update(options, current);
    })
    .catch(() => {
    });
  return dropdown;
}

function settingsField(label: string, control: HTMLElement): HTMLElement {
  const node = el("label", "setting-field");
  if (control.tagName === "INPUT") control.className = "setting-input";
  control.setAttribute("aria-label", label);
  node.append(el("span", "setting-field-label", label), control);
  return node;
}

function settingsSection(title: string, ...children: HTMLElement[]): HTMLElement {
  const section = el("section", "coco-settings-section");
  section.append(el("h4", "coco-settings-heading", t(title)), ...children);
  return section;
}

function fieldPair(...fields: HTMLElement[]): HTMLElement {
  const row = el("div", "setting-field-row setting-field-row-2");
  row.append(...fields);
  return row;
}

function ratioField(label: string, control: HTMLInputElement): HTMLElement {
  const node = el("label", "setting-field");
  control.className = "setting-input coco-compact-range";
  control.setAttribute("aria-label", label);
  const readout = el("span", "coco-compact-value"), head = el("div", "coco-compact-head");
  const update = (): void => {
    const min = Number(control.min), max = Number(control.max);
    control.style.setProperty("--fill", `${((control.valueAsNumber - min) / (max - min)) * 100}%`);
    readout.textContent = `${Math.round(control.valueAsNumber * 100)}%`;
  };
  control.addEventListener("input", update);
  update();
  head.append(el("span", "setting-field-label", label), readout);
  node.append(head, control);
  return node;
}

export function createCocoSettingsPanels() {
  const wake = createCocoWakeSettingsCard();
  const root = el("form", "setting-card coco-settings");
  const header = el("div", "setting-card-header"), icon = el("div", "setting-card-icon");
  const logo = el("span", "app-mono-icon");
  logo.setAttribute("aria-hidden", "true");
  logo.style.width = logo.style.height = "20px";
  const silhouette = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path transform="translate(0 .74)" fill-rule="evenodd" d="${cocoShape.trim()}"/></svg>`;
  logo.style.setProperty("--app-mono-source", `url("data:image/svg+xml,${encodeURIComponent(silhouette)}")`);
  icon.append(logo);
  const titles = el("div", "setting-card-titles");
  titles.append(
    el("h3", "setting-card-title", t("CoCo")),
    el("p", "setting-card-desc", t("Configure models, automatic work, and conversation retention.")),
  );
  header.append(icon, titles);
  const body = el("div", "setting-card-body"), footer = el("div", "setting-card-footer");
  root.append(header, body, footer);
  const publish = (snapshot: CocoSnapshot): void => { cocoState.publish(snapshot); render(snapshot); };
  let lastRenderSig = "";
  const renderFooter = (status: HTMLElement, save: HTMLButtonElement): void => {
    const actions = el("div", "setting-card-actions");
    actions.append(save);
    footer.replaceChildren(status, actions);
  };
  const render = (snapshot: CocoSnapshot): void => {
    wake.setSettings(snapshot.settings, false, snapshot.pluginWakeOptions ?? []);
    const { wakeEvents: _wakeEvents, pluginWakeRules: _pluginWakeRules, ...settings } = snapshot.settings;
    const renderSig = JSON.stringify([settings, snapshot.workspaceOptions ?? snapshot.workspaces]);
    if (renderSig === lastRenderSig) return;
    lastRenderSig = renderSig;
    const status = el("p", "setting-card-status"); status.hidden = true; status.setAttribute("role", "status");
    const showError = (reason: unknown): void => {
      status.className = "setting-card-status is-error"; status.setAttribute("role", "alert");
      status.textContent = String(reason); status.hidden = false;
    };
    const enabled = input("", "checkbox");
    enabled.className = "setting-toggle"; enabled.checked = settings.enabled;
    enabled.setAttribute("role", "switch"); enabled.setAttribute("aria-label", t("Enable CoCo"));
    enabled.onchange = () => {
      enabled.checked = settings.enabled;
      if (!settings.enabled) {
        showCocoActivationDialog({ owner: root,
          onEnable: async () => { publish(await window.jellybot!.cocoCommand({ type: "activation", action: "enable" })); },
          onClose: () => root.querySelector<HTMLInputElement>("[role=switch]")?.focus(),
        });
      } else {
        enabled.disabled = true;
        void (async () => {
          const latest = await window.jellybot!.cocoSnapshot().catch(() => snapshot);
          const active = cocoActiveTasksForDisable(latest);
          let stopRunning = false;
          if (active.total > 0) {
            const ok = await showConfirm(
              t("CoCo currently has {count} active task(s) or running operation(s). Disabling CoCo will stop and interrupt them first.", { count: active.total }),
              { title: t("Disable CoCo"), confirmLabel: t("Stop tasks and disable"), destructive: true },
            );
            if (!ok) return;
            stopRunning = true;
          }
          const next = await window.jellybot!.cocoCommand({
            type: "settings",
            settings: { ...latest.settings, enabled: false },
            ...(stopRunning ? { stopRunning: true } : {}),
          });
          publish(next);
        })().catch(showError).finally(() => { enabled.disabled = false; });
      }
    };
    const toggle = el("label", "setting-toggle-row");
    toggle.append(el("span", "setting-field-label", t("Enable CoCo")), enabled);
    const permissions = el("p", "setting-guidance", t("CoCo runs with full permissions. Existing approvals still apply."));
    permissions.id = "setting-coco-permissions";
    enabled.setAttribute("aria-describedby", permissions.id);
    const enableRow = el("div", "setting-row-with-guidance");
    enableRow.append(toggle, permissions);
    const provider = modelDropdown(settings.providerId, t("Use active model"), t("Default model"));
    const fastProvider = modelDropdown(settings.fastProviderId ?? "", t("Same as default model"), t("Decision & verification model"));
    const daily = input(String(settings.dailyTokens), "number");
    daily.min = "1"; daily.max = "1000000000"; daily.required = true;
    const report = input(settings.reportTime, "time"); report.required = true;
    const heartbeat = input(String(settings.heartbeatMinutes), "number");
    heartbeat.min = "1"; heartbeat.max = "240"; heartbeat.step = "1"; heartbeat.required = true;
    const resetInstructions = el("button", "setting-btn", t("Reset to default")); resetInstructions.type = "button";
    resetInstructions.setAttribute("aria-label", t("Reset autonomous instructions"));
    resetInstructions.onclick = () => {
      resetInstructions.disabled = true;
      void window.jellybot!.cocoCommand({ type: "autonomousPrompt", action: "reset" }).then(snapshot => {
        publish(snapshot);
        const saved = footer.querySelector<HTMLElement>(".setting-card-status")!;
        saved.classList.add("is-ok"); saved.textContent = t("Autonomous instructions reset to default"); saved.hidden = false;
      }).catch(showError).finally(() => { resetInstructions.disabled = false; });
    };
    const instructionsField = el("div", "setting-toggle-row setting-inline-field");
    instructionsField.append(el("span", "setting-field-label", t("Autonomous instructions")), resetInstructions);
    const retention = new AppDropdown(
      [
        { value: "30", label: t("30 days") },
        { value: "90", label: t("90 days") },
        { value: "0", label: t("Keep all details") },
      ],
      String(settings.historyRetentionDays ?? 30),
      { ariaLabel: t("Conversation retention") },
    );
    const compactToggle = input("", "checkbox");
    compactToggle.className = "setting-toggle";
    compactToggle.checked = settings.compactTriggerRatio !== undefined || settings.iterationProtectTokenRatio !== undefined;
    compactToggle.setAttribute("role", "switch");
    compactToggle.setAttribute("aria-label", t("Use independent compaction settings for CoCo Chat"));
    const compactTrigger = input("", "range");
    compactTrigger.min = "0.5"; compactTrigger.max = "0.95"; compactTrigger.step = "0.01";
    compactTrigger.value = String(settings.compactTriggerRatio ?? 0.55);
    const compactKeep = input("", "range");
    compactKeep.min = "0.02"; compactKeep.max = "0.9"; compactKeep.step = "0.01";
    compactKeep.value = String(settings.iterationProtectTokenRatio ?? 0.2);
    const syncCompaction = (): void => { compactTrigger.disabled = compactKeep.disabled = !compactToggle.checked; };
    compactToggle.onchange = syncCompaction;
    syncCompaction();
    const compactToggleRow = el("label", "setting-toggle-row");
    compactToggleRow.append(el("span", "setting-field-label", t("Independent compaction settings")), compactToggle);
    const excludedIds = new Set(settings.excludedWorkspaceIds), projects = el("div", "coco-settings-projects");
    (snapshot.workspaceOptions ?? snapshot.workspaces).forEach(project => {
      const box = input("", "checkbox"); box.checked = excludedIds.has(project.id); box.className = "setting-check";
      box.onchange = () => { if (box.checked) excludedIds.add(project.id); else excludedIds.delete(project.id); };
      const label = el("label", "setting-check-row"); label.append(box, el("span", "", project.name)); projects.append(label);
    });
    if (!projects.childElementCount) projects.append(el("p", "setting-field-hint coco-settings-empty", t("No projects available")));
    const strictShell = input("", "checkbox");
    strictShell.className = "setting-toggle";
    strictShell.checked = settings.strictShellExclusions === true;
    strictShell.setAttribute("role", "switch");
    strictShell.setAttribute("aria-label", t("Block CoCo Shell when exclusions cannot be enforced"));
    const strictShellRow = el("label", "setting-toggle-row");
    strictShellRow.append(el("span", "setting-field-label", t("Strict Shell isolation")), strictShell);
    const strictShellGuidance = el("p", "setting-guidance", window.jellybot?.platform === "darwin"
      ? t("macOS already isolates CoCo Shell from other projects.")
      : t("On this platform, strict isolation blocks CoCo Shell commands when you have other projects."));
    strictShellGuidance.id = "setting-coco-shell-guidance";
    strictShell.setAttribute("aria-describedby", strictShellGuidance.id);
    const isolationRow = el("div", "setting-row-with-guidance");
    isolationRow.append(strictShellRow, strictShellGuidance);
    body.replaceChildren(
      enableRow,
      settingsSection("Models", fieldPair(
        settingsField(t("Default model"), provider.el),
        settingsField(t("Decision & verification model"), fastProvider.el),
      )),
      settingsSection("Automatic work", settingsField(t("Tokens per day"), daily),
      fieldPair(settingsField(t("Daily report time"), report), settingsField(t("Heartbeat interval (minutes)"), heartbeat)),
      instructionsField),
      settingsSection("Context compaction", compactToggleRow, fieldPair(
        ratioField(t("Compact trigger ratio"), compactTrigger),
        ratioField(t("Compact keep ratio"), compactKeep),
      )),
      settingsSection("Excluded projects", projects, isolationRow),
      settingsSection("History", settingsField(t("Conversation retention"), retention.el)),
    );
    const save = el("button", "setting-btn setting-btn-primary", t("Save changes")); save.type = "submit";
    renderFooter(status, save);
    root.onsubmit = event => {
      event.preventDefault(); status.hidden = true; save.disabled = true; save.textContent = t("Saving…");
      const { compactTriggerRatio: _trigger, iterationProtectTokenRatio: _keep, strictShellExclusions: _strict, ...settingsRest } = settings;
      const updated: CocoSettings = {
        ...settingsRest, providerId: provider.value, fastProviderId: fastProvider.value,
        dailyTokens: Number(daily.value), reportTime: report.value, heartbeatMinutes: Number(heartbeat.value),
        excludedWorkspaceIds: [...excludedIds], fullPermissions: true, historyRetentionDays: Number(retention.value),
        ...(strictShell.checked ? { strictShellExclusions: true } : {}),
        ...(compactToggle.checked ? { compactTriggerRatio: compactTrigger.valueAsNumber, iterationProtectTokenRatio: compactKeep.valueAsNumber } : {}),
      };
      void (async () => {
        const newlyExcluded = updated.excludedWorkspaceIds.filter(id => !settings.excludedWorkspaceIds.includes(id));
        let stopRunning = false;
        if (newlyExcluded.length > 0) {
          const latest = await window.jellybot!.cocoSnapshot().catch(() => snapshot);
          const affected = cocoActiveTasksForWorkspaces(latest, newlyExcluded);
          if (affected.total > 0) {
            const ok = await showConfirm(
              t("Excluding these projects will stop and interrupt {count} active task(s) currently running in them.", { count: affected.total }),
              { title: t("Exclude projects"), confirmLabel: t("Stop tasks and save"), destructive: true },
            );
            if (!ok) return;
            stopRunning = true;
          }
        }
        const savedSnapshot = await window.jellybot!.cocoCommand({
          type: "settings",
          settings: updated,
          ...(stopRunning ? { stopRunning: true } : {}),
        });
        publish(savedSnapshot);
        const saved = footer.querySelector<HTMLElement>(".setting-card-status")!;
        saved.classList.add("is-ok"); saved.textContent = t("Settings saved"); saved.hidden = false;
      })().catch(showError).finally(() => { save.disabled = false; save.textContent = t("Save changes"); });
    };
  };
  const unavailable = (message: string): void => {
    body.replaceChildren(el("p", "coco-error", message));
    wake.setUnavailable(message);
  };
  if (!window.jellybot?.cocoSnapshot) unavailable(t("CoCo settings require an updated Larry Agent connection"));
  else {
    body.append(el("p", "setting-field-hint", t("Loading CoCo settings…")));
    void window.jellybot.cocoSnapshot().then(render).catch(e => unavailable(String(e)));
  }
  return { main: root, wake };
}
