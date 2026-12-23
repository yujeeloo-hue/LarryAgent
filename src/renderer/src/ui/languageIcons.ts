
import { renderLanguageBadge } from "../../../shared/languageBadges.js";
import type { FileIconKey } from "../devmode/languages.js";
import { FileText, createLucideIcon } from "./icons.js";

export type LanguageIconKey = FileIconKey;

export function createLanguageIcon(key: LanguageIconKey, renderIcon = createLucideIcon): HTMLElement {
  const badge = renderLanguageBadge(key);
  const wrap = document.createElement("span");
  wrap.setAttribute("aria-hidden", "true");
  if (!badge) {
    wrap.className = "devmode-tab-icon is-plain";
    wrap.append(renderIcon(FileText, { size: 13 }));
    return wrap;
  }

  wrap.className = badge.wide ? "devmode-tab-icon is-wide" : "devmode-tab-icon";
  wrap.dataset.lang = key;
  wrap.innerHTML = badge.svg;
  return wrap;
}
