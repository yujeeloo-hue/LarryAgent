import { ChevronDown } from "lucide";
import { t } from "../../../i18n/t.js";
import { createLucideIcon } from "./originalIcons.js";
import "./scroll-to-bottom-button.css";

export function createScrollToBottomButton(className: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `scroll-to-bottom-button ${className}`;
  button.hidden = true;
  button.setAttribute("aria-label", t("Scroll to bottom"));
  const icon = createLucideIcon(ChevronDown, { strokeWidth: 2 });
  // Keep the chevron at its 16px scale while the SVG fills the 28px button interior.
  icon.setAttribute("viewBox", "-9 -9 42 42");
  button.append(icon);
  return button;
}
