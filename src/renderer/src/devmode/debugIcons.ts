import "./debugIcons.css";
import "./debugBitmapIcons.css";
import { t } from "../../../i18n/t.js";

export type DebugPanelIconName =
  | "continue" | "pause" | "stop" | "live-coding" | "skip-asserts"
  | "step-over" | "step-in" | "step-out"
  | "threads" | "call-stack" | "variables" | "breakpoints";

export function createDebugPanelIcon(name: DebugPanelIconName): HTMLSpanElement {
  const icon = document.createElement("span");
  icon.className = "devmode-debug-icon";
  icon.dataset.debugIcon = name;
  icon.setAttribute("aria-hidden", "true");
  const detail = document.createElement("i");
  if (name === "variables") detail.textContent = t("VAR");
  icon.append(detail);
  return icon;
}
