import {
  getKeyboardShortcut, isReservedShortcut, isShortcutModifier, KEYBOARD_SHORTCUTS, SHORTCUT_ACTIONS,
  shortcutConflict, shortcutFromKeyEvent, shortcutKeyLabels, validShortcut,
  type ShortcutAction, type ShortcutOverrides, type ShortcutPlatform,
} from "../../../../settings/keyboardShortcuts.js";
import { t } from "../../../../i18n/t.js";
import { claimDevModal } from "../../devmode/modalLayer.js";
import { keyboardShortcutPlatform } from "../../state/devModePreferences.js";
import { AppDropdown } from "../../ui/appDropdown.js";
import { reconcileKeyedChildren } from "../../ui/reconcileKeyedChildren.js";
import "../../ui/edit-workspace-dialog.css";
import "./shortcutSettings.css";

const platformLabels = { windows: "Windows", mac: "macOS" };

function element<Tag extends keyof HTMLElementTagNameMap>(tag: Tag, className: string, text = ""): HTMLElementTagNameMap[Tag] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function button(text: string, className = "setting-btn"): HTMLButtonElement {
  const control = element("button", className, text);
  control.type = "button";
  return control;
}

function keycaps(shortcut: string, platform: ShortcutPlatform): HTMLElement {
  const group = element("span", "shortcut-caps");
  group.setAttribute("aria-hidden", "true");
  for (const key of shortcutKeyLabels(shortcut, platform)) group.append(element("kbd", "shortcut-cap", key));
  return group;
}

export class ShortcutSettingsView {
  readonly rows = element("div", "setting-shortcut-rows");
  readonly platformMenu: AppDropdown;
  onSave: ((platform: ShortcutPlatform, action: ShortcutAction, shortcut: string) => Promise<void>) | null = null;
  private overrides: ShortcutOverrides | undefined;
  private enabled = true;
  private dialog: HTMLDialogElement | null = null;

  constructor() {
    this.platformMenu = new AppDropdown([
      { value: "windows", label: t("Windows") }, { value: "mac", label: "macOS" },
    ], keyboardShortcutPlatform(), { ariaLabel: t("Shortcut platform"), className: "setting-shortcut-platform" });
    this.platformMenu.addEventListener("change", () => this.render());
    this.render();
  }

  setOverrides(overrides: ShortcutOverrides | undefined): void {
    this.overrides = overrides;
    this.render();
  }

  setEnabled(enabled: boolean): void {
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    this.render();
  }

  destroy(): void {
    this.dialog?.close();
    this.platformMenu.dispose();
    this.onSave = null;
  }

  private render(): void {
    const platform = this.platformMenu.value as ShortcutPlatform;
    const buildShortcutRow = (action: ShortcutAction): HTMLElement => {
      const label = t(KEYBOARD_SHORTCUTS[action].label);
      const row = element("div", "setting-shortcut-row");
      row.dataset.action = action;
      row.append(element("span", "setting-field-label", label));
      const value = getKeyboardShortcut(this.overrides, platform, action);
      const defaultShortcut = KEYBOARD_SHORTCUTS[action][platform];
      if (value === null || defaultShortcut === null) {
        row.append(element("span", "setting-field-hint shortcut-platform-hint", t("macOS only")));
        return row;
      }
      const edit = button("", "action-ghost shortcut-edit");
      const accessibleLabel = value
        ? t("Change {action} shortcut, currently {shortcut}", { action: label, shortcut: value.replaceAll("+", " + ") })
        : t("Set {action} shortcut", { action: label });
      edit.setAttribute("aria-label", accessibleLabel);
      edit.disabled = !this.enabled;
      if (value) {
        edit.append(keycaps(value, platform));
      } else {
        const slot = element("span", "shortcut-caps");
        slot.append(element("kbd", "shortcut-cap is-empty", "+"));
        edit.append(slot, element("span", "shortcut-edit-label", t("Set shortcut")));
      }
      edit.addEventListener("click", () => this.edit(action, platform, defaultShortcut));
      row.append(edit);
      return row;
    };

    reconcileKeyedChildren(this.rows, SHORTCUT_ACTIONS, {
      key: (action) => action,
      signature: (action) =>
        `${platform}|${this.enabled ? 1 : 0}|${getKeyboardShortcut(this.overrides, platform, action) ?? "null"}`,
      create: (action) => buildShortcutRow(action),
      update: (row, action) => {
        const fresh = buildShortcutRow(action);
        row.replaceChildren(...Array.from(fresh.childNodes));
      },
    });
  }

  private edit(action: ShortcutAction, platform: ShortcutPlatform, defaultShortcut: string): void {
    if (this.dialog || !this.onSave) return;
    const dialog = element("dialog", "edit-workspace-dialog shortcut-dialog");
    const title = element("h2", "edit-workspace-title", t("Change shortcut"));
    title.id = "shortcut-dialog-title";
    dialog.setAttribute("aria-labelledby", title.id);
    const binding = element("p", "shortcut-dialog-binding", `${t(KEYBOARD_SHORTCUTS[action].label)} · ${platformLabels[platform]}`);
    const capture = element("div", "shortcut-capture");
    capture.tabIndex = 0;
    capture.setAttribute("role", "group");
    capture.setAttribute("aria-label", t("Record shortcut"));
    capture.setAttribute("aria-describedby", "shortcut-capture-help");
    const prompt = t(action === "voice-record" ? "Press a recording key…" : "Press a key combination…");
    capture.textContent = prompt;
    const help = element("p", "shortcut-capture-help", t(action === "voice-mode"
      ? "You can use two modifier keys by themselves."
      : "Press Esc to cancel."));
    help.id = "shortcut-capture-help";
    help.setAttribute("aria-live", "polite");
    const commands = element("div", "shortcut-dialog-actions");
    const restore = button(t("Use default"), "setting-btn setting-btn-ghost");
    restore.hidden = getKeyboardShortcut(this.overrides, platform, action) === defaultShortcut;
    const cancel = button(t("Cancel"));
    const save = button(t("Save"), "setting-btn setting-btn-primary");
    save.disabled = true;
    commands.append(restore, cancel, save);
    dialog.append(title, binding, capture, help, commands);

    let candidate = "";
    let pendingModifiers = "";
    let saving = false;
    const showError = (message: string): void => {
      help.classList.add("is-error");
      help.textContent = message;
    };
    const showCandidate = (next: string): void => {
      candidate = next;
      const conflict = shortcutConflict(this.overrides, platform, action, next);
      save.disabled = !!conflict;
      help.classList.remove("is-error");
      help.textContent = next.replaceAll("+", " + ");
      if (conflict) showError(t("Already assigned to {action}.", { action: t(KEYBOARD_SHORTCUTS[conflict].label) }));
      capture.replaceChildren(next ? keycaps(next, platform) : t("No shortcut assigned"));
    };

    capture.addEventListener("keydown", (event) => {
      if (event.key === "Escape" || event.key === "Tab" || event.isComposing) {
        pendingModifiers = "";
        return;
      }
      event.preventDefault();
      if (saving || event.repeat) return;
      const next = shortcutFromKeyEvent(event, platform);
      if (isShortcutModifier(event.key)) {
        pendingModifiers = action === "voice-mode" ? next : "";
        return;
      }
      pendingModifiers = "";
      if (next && validShortcut(action, platform, next)) {
        showCandidate(next);
        return;
      }
      candidate = "";
      save.disabled = true;
      capture.textContent = prompt;
      showError(t(isReservedShortcut(platform, next)
        ? "This shortcut is reserved by the app or system."
        : action === "voice-record" ? "Use a letter, number, function key, or key combination."
          : "Use a function key or a combination with a modifier key."));
    });
    capture.addEventListener("keyup", (event) => {
      if (saving || !pendingModifiers || !isShortcutModifier(event.key)) return;
      showCandidate(pendingModifiers);
      pendingModifiers = "";
    });
    capture.addEventListener("blur", () => { pendingModifiers = ""; });

    restore.addEventListener("click", () => {
      showCandidate(defaultShortcut);
      capture.focus();
    });
    const releaseModal = claimDevModal();
    const closeDialog = (): void => {
      if (dialog.open) dialog.close();
      releaseModal();
      dialog.remove();
      if (this.dialog !== dialog) return;
      this.dialog = null;
      this.rows.querySelector<HTMLButtonElement>(`[data-action="${action}"] button`)?.focus();
    };
    cancel.addEventListener("click", closeDialog);
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      if (!saving) closeDialog();
    });
    save.addEventListener("click", async () => {
      if (!this.onSave || saving || save.disabled) return;
      saving = save.disabled = cancel.disabled = restore.disabled = true;
      try {
        await this.onSave(platform, action, candidate);
        closeDialog();
      } catch (error) {
        showError(error instanceof Error ? error.message : t("Could not save settings."));
        saving = save.disabled = cancel.disabled = restore.disabled = false;
        capture.focus();
      }
    });
    dialog.addEventListener("close", closeDialog, { once: true });
    this.dialog = dialog;
    document.body.append(dialog);
    dialog.showModal();
    capture.focus();
  }
}
