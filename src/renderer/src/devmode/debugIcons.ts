import "./debugIcons.css";
import "./debugBitmapIcons.css";

export type DebugPanelIconName =
  | "continue" | "pause" | "stop" | "live-coding" | "skip-asserts"
  | "step-over" | "step-in" | "step-out"
  | "threads" | "call-stack" | "variables" | "breakpoints";

export function createDebugPanelIcon(name: DebugPanelIconName): HTMLSpanElement {
  const icon = document.createElement("span");
  icon.className = "devmode-debug-icon";
  icon.dataset.debugIcon = name;
  icon.setAttribute("aria-hidden", "true");
  icon.append(document.createElement("i"));
  return icon;
}
