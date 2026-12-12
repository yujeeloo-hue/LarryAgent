import { languageForPath, type FileIconKey } from "../../../src/renderer/src/devmode/languages.js";
import { el } from "./render.js";
import { icon } from "./icons.js";

/** Dev Mode's file-tree language tile: a rounded square with a two-letter glyph. The glyph table
 *  mirrors `src/renderer/src/ui/languageIcons.ts` — the relay bundle cannot pull the renderer icon
 *  helpers, so only the letters are copied here. Colours stay in CSS as `--libg`/`--lifg` pairs per
 *  `data-lang`, the same palette devmode.css and gitPanel.css use for their own surfaces. */
const GLYPHS: Record<Exclude<FileIconKey, "text">, string> = {
  csharp: "C#",
  cpp: "C+",
  python: "PY",
  swift: "SW",
  lua: "LU",
  typescript: "TS",
  javascript: "JS",
  css: "CS",
  html: "H5",
  xml: "XM",
  json: "{}",
  markdown: "MD",
  txt: "TX",
};

export function fileLanguageBadge(path: string, size = 16): HTMLElement {
  const key = languageForPath(path).icon;
  const glyph = key === "text" ? "" : GLYPHS[key];
  if (!glyph) {
    return el("span", { class: "files-panel-lang is-plain", "aria-hidden": "true" },
      icon("fileText", size - 1));
  }
  return el("span", {
    class: "files-panel-lang", "data-lang": key, "aria-hidden": "true",
  },
    `<svg viewBox="0 0 14 14" width="${size}" height="${size}" focusable="false">` +
      `<rect width="14" height="14" rx="3.5" fill="var(--libg, currentColor)"/>` +
      `<text x="7" y="7.5" text-anchor="middle" dominant-baseline="middle" ` +
      `font-family="var(--font-mono, ui-monospace, 'SF Mono', Menlo, monospace)" ` +
      `font-size="${glyph.length > 1 ? 6.5 : 8}" font-weight="700" ` +
      `fill="var(--lifg, #ffffff)">${glyph}</text>` +
    `</svg>`);
}
