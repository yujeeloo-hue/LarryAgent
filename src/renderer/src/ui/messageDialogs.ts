import {
  functionalIconSvg,
  type FunctionalIconName,
} from "../../../shared/icons/functionalIcons.js";
import { claimDevModal } from "../devmode/modalLayer.js";
import "./message-dialog.css";
import { t } from "../../../i18n/t.js";

export function messagePanelArtwork(icon: FunctionalIconName, size = 22): string {
  return encodeURIComponent(functionalIconSvg(icon, size));
}

export type AlertKind = "info" | "warning" | "error";

export interface AlertOptions {
  title?: string;
  type?: AlertKind;
}

export type ConfirmTone = "info" | "warning" | "danger";

export interface ConfirmOptions {
  title?: string;
  detail?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  tone?: ConfirmTone;
}

interface MessageDialogOptions {
  title: string;
  message: string;
  detail?: string;
  tone: ConfirmTone;
  icon: FunctionalIconName;
  confirmLabel: string;
  cancelLabel?: string;
  dangerAction?: boolean;
}

const confirmIcons: Record<ConfirmTone, FunctionalIconName> = {
  info: "CircleHelp",
  warning: "TriangleAlert",
  danger: "Trash2",
};

const alertAppearance = {
  info: { tone: "info", icon: "CircleCheck" },
  warning: { tone: "warning", icon: "TriangleAlert" },
  error: { tone: "danger", icon: "CircleX" },
} as const;

let dialogQueue: Promise<void> = Promise.resolve();

export async function showAlert(message: string, options: AlertOptions = {}): Promise<void> {
  await enqueueDialog({
    title: options.title?.trim() || t("Notice"),
    message: message.trim() || t("Something went wrong."),
    confirmLabel: t("OK"),
    ...alertAppearance[options.type ?? "warning"],
  });
}

export function showConfirm(message: string, options: ConfirmOptions = {}): Promise<boolean> {
  const detail = options.detail?.trim();
  const tone: ConfirmTone = options.tone ?? (options.destructive ? "danger" : "info");
  return enqueueDialog({
    title: options.title?.trim() || t("Confirm"),
    message: message.trim() || t("Are you sure?"),
    ...(detail ? { detail } : {}),
    tone,
    icon: confirmIcons[tone],
    dangerAction: Boolean(options.destructive || tone === "danger"),
    confirmLabel: options.confirmLabel?.trim() || t("OK"),
    cancelLabel: options.cancelLabel?.trim() || t("Cancel"),
  });
}

function enqueueDialog(options: MessageDialogOptions): Promise<boolean> {
  const result = dialogQueue.then(() => openDialog(options));
  dialogQueue = result.then(() => undefined, () => undefined);
  return result;
}

function openDialog(options: MessageDialogOptions): Promise<boolean> {
  const dialog = document.createElement("dialog");
  dialog.className = "message-panel";
  dialog.dataset.tone = options.tone;
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "message-panel-title");
  dialog.setAttribute(
    "aria-describedby",
    options.detail ? "message-panel-message message-panel-detail" : "message-panel-message",
  );
  if (!options.cancelLabel) dialog.setAttribute("role", "alertdialog");

  const form = document.createElement("form");
  form.method = "dialog";
  const content = document.createElement("div");
  content.className = "message-panel-content";
  const icon = document.createElement("span");
  icon.className = "message-panel-icon";
  icon.setAttribute("aria-hidden", "true");
  const artwork = messagePanelArtwork(options.icon);
  icon.style.setProperty("--panel-artwork", `url("data:image/svg+xml,${artwork}")`);

  const copy = document.createElement("div");
  copy.className = "message-panel-copy";
  const title = document.createElement("h2");
  title.id = "message-panel-title";
  title.textContent = options.title;
  const message = document.createElement("p");
  message.id = "message-panel-message";
  message.textContent = options.message;
  copy.append(title, message);
  if (options.detail) {
    const detail = document.createElement("p");
    detail.id = "message-panel-detail";
    detail.textContent = options.detail;
    copy.append(detail);
  }
  content.append(icon, copy);

  const actions = document.createElement("div");
  actions.className = "message-panel-actions";
  if (options.cancelLabel) {
    const cancel = document.createElement("button");
    cancel.className = "message-panel-button";
    cancel.type = "submit";
    cancel.value = "cancel";
    cancel.textContent = options.cancelLabel;
    cancel.autofocus = true;
    actions.append(cancel);
  }
  const confirm = document.createElement("button");
  const action = options.cancelLabel && options.dangerAction ? "danger" : "primary";
  confirm.className = `message-panel-button message-panel-accept action-${action}`;
  confirm.type = "submit";
  confirm.value = "confirm";
  confirm.textContent = options.confirmLabel;
  confirm.autofocus = !options.cancelLabel;
  actions.append(confirm);

  form.append(content, actions);
  dialog.append(form);
  dialog.addEventListener("keydown", (event) => event.stopPropagation());
  document.body.append(dialog);
  try {
    dialog.showModal();
  } catch (error) {
    dialog.remove();
    throw error;
  }

  const releaseModal = claimDevModal();
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => {
      releaseModal();
      dialog.remove();
      resolve(dialog.returnValue === "confirm");
    }, { once: true });
  });
}
