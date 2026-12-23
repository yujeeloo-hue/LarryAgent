import { languageForPath } from "../../../src/renderer/src/devmode/languages.js";
import { renderLanguageBadge } from "../../../src/shared/languageBadges.js";
import { el } from "./render.js";
import { icon } from "./icons.js";

export function fileLanguageBadge(path: string, size = 16): HTMLElement {
  const key = languageForPath(path).icon;
  const badge = renderLanguageBadge(key, size);
  const attributes = { "aria-hidden": "true", style: `--files-badge-size: ${size}px` };
  if (!badge) {
    return el("span", { ...attributes, class: "files-panel-lang is-plain" },
      icon("fileText", size - 1));
  }
  return el("span", {
    ...attributes,
    class: badge.wide ? "files-panel-lang is-wide" : "files-panel-lang",
    "data-lang": key,
  }, badge.svg);
}
