import "./mono-icon.css";
import { Copy, Minus, X, createFunctionalIcon, createLucideIcon } from "./icons.js";
import { t } from "../../../i18n/t.js";

export interface WindowControlsHandlers {
  onMinimize: () => void;
  onToggleMaximize: () => void;
  onClose: () => void;
}

export function buildCaptionGroup(handlers: WindowControlsHandlers) {
  const iconOptions = { size: 11, strokeWidth: 1.5 };
  const makeButton = (label: string, glyph: SVGElement, onClick: () => void): HTMLButtonElement => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "title-bar-caption-btn";
    button.setAttribute("aria-label", label);
    button.title = label;
    glyph.setAttribute("aria-hidden", "true");
    button.append(glyph);
    button.addEventListener("click", onClick);
    return button;
  };

  const minimizeButton = makeButton(
    t("Minimize"), createLucideIcon(Minus, iconOptions), handlers.onMinimize,
  );
  const glyphMax = createFunctionalIcon("WindowMaximize", iconOptions.size);
  const glyphRestore = createLucideIcon(Copy, iconOptions);
  glyphRestore.setAttribute("aria-hidden", "true");
  const maximizeButton = makeButton(t("Maximize"), glyphMax, handlers.onToggleMaximize);
  const closeButton = makeButton(
    t("Close"), createLucideIcon(X, iconOptions), handlers.onClose,
  );
  closeButton.classList.add("caption-close");

  const root = document.createElement("div");
  root.className = "title-bar-caption-group";
  root.append(minimizeButton, maximizeButton, closeButton);

  const setMaximized = (maximized: boolean): void => {
    const label = t(maximized ? "Restore" : "Maximize");
    maximizeButton.title = label;
    maximizeButton.setAttribute("aria-label", label);
    maximizeButton.replaceChildren(maximized ? glyphRestore : glyphMax);
  };
  return { root, setMaximized };
}

export function createWindowsCaptionGroup(): HTMLElement | null {
  const bridge = window.jellybot;
  if (bridge?.platform !== "win32" || !bridge.windowControls) return null;
  const controls = bridge.windowControls;
  const { root, setMaximized } = buildCaptionGroup({
    onMinimize: () => void controls.minimize(),
    onToggleMaximize: () => void controls.toggleMaximize(),
    onClose: () => void controls.close(),
  });
  bridge.onWindowMaximizeChanged?.(({ maximized }) => setMaximized(maximized));
  return root;
}
