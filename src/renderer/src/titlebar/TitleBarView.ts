import { createAppBrandIcon } from "../ui/appBrandIcon.js";
import { createMonoIcon } from "../ui/monoIcon.js";
import { buildCaptionGroup, type WindowControlsHandlers } from "../ui/windowsCaptionGroup.js";
import { t } from "../../../i18n/t.js";

export class TitleBarView {
  readonly root: HTMLElement;
  readonly devModeButton: HTMLButtonElement;
  readonly remoteConsoleButton: HTMLButtonElement;
  readonly bellButton: HTMLButtonElement;
  readonly logsButton: HTMLButtonElement;
  readonly settingsButton: HTMLButtonElement;

  private readonly actions: HTMLElement;
  private captionGroup: ReturnType<typeof buildCaptionGroup> | undefined;
  private readonly bellBadge: HTMLElement;

  constructor() {
    this.root = document.createElement("header");
    this.root.className = "title-bar";
    this.root.setAttribute("role", "banner");

    const drag = document.createElement("div");
    drag.className = "title-bar-drag";
    drag.dataset.region = "drag";

    const brand = document.createElement("div");
    brand.className = "title-bar-brand";
    const brandIcon = createAppBrandIcon();
    const appName = document.createElement("span");
    appName.className = "title-bar-app-name";
    appName.textContent = window.jellybot?.appName || t("Larry Agent");
    brand.append(brandIcon, appName);
    drag.append(brand);

    this.actions = document.createElement("div");
    this.actions.className = "title-bar-actions";

    this.devModeButton = document.createElement("button");
    this.devModeButton.type = "button";
    this.devModeButton.className = "title-bar-btn";
    this.devModeButton.setAttribute("aria-label", t("Dev Mode"));
    this.devModeButton.setAttribute("aria-pressed", "false");
    this.devModeButton.title = t("Dev Mode");
    this.devModeButton.append(createMonoIcon("dev-mode", 14));

    this.remoteConsoleButton = document.createElement("button");
    this.remoteConsoleButton.type = "button";
    this.remoteConsoleButton.className = "title-bar-btn title-bar-remote";
    this.remoteConsoleButton.setAttribute("aria-label", t("Open Remote Console"));
    this.remoteConsoleButton.title = t("Open Remote Console");
    this.remoteConsoleButton.append(createMonoIcon("remote-console", 14));

    this.bellButton = document.createElement("button");
    this.bellButton.type = "button";
    this.bellButton.className = "title-bar-btn title-bar-bell";
    this.bellButton.setAttribute("aria-label", t("Notifications"));
    this.bellButton.title = t("Notifications");
    this.bellButton.append(createMonoIcon("notifications", 14));
    this.bellBadge = document.createElement("span");
    this.bellBadge.className = "title-bar-bell-badge";
    this.bellBadge.hidden = true;
    this.bellButton.append(this.bellBadge);

    this.logsButton = document.createElement("button");
    this.logsButton.type = "button";
    this.logsButton.className = "title-bar-btn";
    const profileLabel = t("Profile panel");
    this.logsButton.setAttribute("aria-label", profileLabel);
    this.logsButton.setAttribute("aria-pressed", "false");
    this.logsButton.title = profileLabel;
    this.logsButton.append(createMonoIcon("profile", 14));

    this.settingsButton = document.createElement("button");
    this.settingsButton.type = "button";
    this.settingsButton.className = "title-bar-btn";
    this.settingsButton.setAttribute("aria-label", t("Setting"));
    this.settingsButton.setAttribute("aria-pressed", "false");
    this.settingsButton.title = t("Setting");
    this.settingsButton.append(createMonoIcon("settings", 14));

    this.actions.append(
      this.remoteConsoleButton,
      this.bellButton,
      this.devModeButton,
      this.logsButton,
      this.settingsButton,
    );
    this.root.append(drag, this.actions);
  }

  addWindowControls(handlers: WindowControlsHandlers): void {
    if (this.captionGroup) return;
    this.captionGroup = buildCaptionGroup(handlers);
    this.actions.classList.add("has-caption");
    this.actions.append(this.captionGroup.root);
  }

  setWindowMaximized(maximized: boolean): void {
    this.captionGroup?.setMaximized(maximized);
  }

  setLogsOpen(open: boolean): void {
    this.logsButton.classList.toggle("is-active", open);
    this.logsButton.setAttribute("aria-pressed", open ? "true" : "false");
  }

  setDevModeActive(active: boolean): void {
    this.devModeButton.classList.toggle("is-active", active);
    this.devModeButton.setAttribute("aria-pressed", active ? "true" : "false");
  }

  pulseRemoteActivity(): void {
    this.remoteConsoleButton.classList.add("is-visible", "is-transmitting");
  }

  settleRemoteActivity(): void {
    this.remoteConsoleButton.classList.remove("is-transmitting");
  }

  setRemoteConnected(connected: boolean): void {
    this.remoteConsoleButton.classList.toggle("is-visible", connected);
    if (!connected) this.remoteConsoleButton.classList.remove("is-transmitting");
  }

  setSettingsActive(active: boolean): void {
    this.settingsButton.classList.toggle("is-active", active);
    this.settingsButton.setAttribute("aria-pressed", active ? "true" : "false");
    const label = active ? "Back" : "Setting";
    this.settingsButton.title = label;
    this.settingsButton.setAttribute("aria-label", label);
  }

  setBellUnread(count: number): void {
    const unread = count > 0;
    this.bellBadge.hidden = !unread;
    const label = unread ? `Notifications (${count} unread)` : "Notifications";
    this.bellButton.setAttribute("aria-label", label);
    this.bellButton.title = label;
  }


}
