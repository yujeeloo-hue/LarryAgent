const GLYPHS = {
  csharp: "C#",
  cpp: "C++",
  python: "PY",
  swift: "SW",
  lua: "LUA",
  typescript: "TS",
  javascript: "JS",
  css: "CSS",
  html: "H5",
  xml: "XML",
  json: "{}",
  markdown: "MD",
  txt: "TXT",
} as const;

export function renderLanguageBadge(key: string, size = 14): { svg: string; wide: boolean } | null {
  if (!Object.hasOwn(GLYPHS, key)) return null;

  const glyph = GLYPHS[key as keyof typeof GLYPHS];
  const wide = glyph.length === 3;
  // For wide badges the wrapper supplies the background. The square SVG keeps the glyph scale.
  const background = wide ? "" : `<rect width="14" height="14" rx="3.5" fill="var(--libg, currentColor)"/>`;
  const svg =
    `<svg viewBox="0 0 14 14" width="${size}" height="${size}" focusable="false">` +
    background +
    `<text x="7" y="7.5" text-anchor="middle" dominant-baseline="middle" ` +
    `font-family="var(--font-mono, ui-monospace, 'SF Mono', Menlo, monospace)" ` +
    `font-size="${glyph.length > 1 ? 6.5 : 8}" font-weight="700" ` +
    `fill="var(--lifg, #ffffff)">${glyph}</text>` +
    `</svg>`;
  return { svg, wide };
}
