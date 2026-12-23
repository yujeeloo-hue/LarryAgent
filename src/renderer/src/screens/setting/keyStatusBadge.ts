import { t } from "../../../../i18n/t.js";
import { createFunctionalIcon } from "../../ui/icons.js";

export function createKeyField(
  labelText: string,
  input: HTMLInputElement,
  status: HTMLElement,
): { label: HTMLLabelElement; control: HTMLDivElement } {
  const label = document.createElement("label");
  label.className = "setting-field-label";
  label.setAttribute("for", input.id);
  label.textContent = labelText;

  status.className = "setting-api-key-status";
  status.id = `${input.id}-status`;
  status.setAttribute("role", "status");
  input.setAttribute("aria-describedby", status.id);

  input.classList.replace("setting-input", "setting-key-input-value");
  const control = document.createElement("div");
  control.className = "setting-input setting-key-input";
  control.append(input, status);
  control.addEventListener("click", () => input.focus());
  return { label, control };
}

export function createKeyStatusBadge(configured: boolean): HTMLSpanElement {
  const badge = document.createElement("span");
  badge.className = `setting-key-badge ${configured ? "is-ok" : "is-missing"}`;
  badge.append(
    createFunctionalIcon("LockKeyhole", 14),
    document.createTextNode(configured ? t("Saved securely") : t("Not set")),
  );
  return badge;
}
