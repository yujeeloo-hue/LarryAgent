import { normalizeShortcutOverrides, type ShortcutOverrides } from "./keyboardShortcuts.js";

export const DEV_MODE_FONT_FAMILIES = {
  system: "monospace",
  jetbrains: '"JetBrains Mono Var", monospace',
  sfmono: '"SF Mono", monospace',
  menlo: "Menlo, monospace",
  monaco: "Monaco, monospace",
  cascadia: '"Cascadia Code", "Cascadia Mono", monospace',
  consolas: "Consolas, monospace",
} as const;

export const DEV_MODE_SYNTAX_THEMES = {
  auto: "Follow app theme",
  light: "Light",
  dark: "Dark",
  contrast: "High contrast",
  "paper-light": "Paper Light",
  "frost-light": "Frost Light",
  "midnight-blue": "Midnight Blue",
  "forest-dark": "Forest Dark",
} as const;

export type DevModePreferences = {
  precompile: boolean;
  liveCoding: boolean;
  skipAsserts: boolean;
  syntaxTheme: keyof typeof DEV_MODE_SYNTAX_THEMES;
  fontFamily: keyof typeof DEV_MODE_FONT_FAMILIES;
  fontSize: number;
  shortcuts?: ShortcutOverrides;
};

export const DEV_MODE_FONT_SIZE_MIN = 8;
export const DEV_MODE_FONT_SIZE_MAX = 40;
export const DEFAULT_DEV_MODE_PREFERENCES: Readonly<DevModePreferences> = {
  precompile: true,
  liveCoding: false,
  skipAsserts: false,
  syntaxTheme: "auto",
  fontFamily: "jetbrains",
  fontSize: 12.5,
};

export function normalizeDevModePreferences(value: unknown): DevModePreferences {
  const input = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const shortcuts = normalizeShortcutOverrides(input.shortcuts);
  return {
    precompile: input.precompile !== false,
    liveCoding: input.liveCoding === true,
    skipAsserts: input.skipAsserts === true,
    syntaxTheme: typeof input.syntaxTheme === "string" && Object.hasOwn(DEV_MODE_SYNTAX_THEMES, input.syntaxTheme)
      ? input.syntaxTheme as DevModePreferences["syntaxTheme"] : DEFAULT_DEV_MODE_PREFERENCES.syntaxTheme,
    fontFamily: typeof input.fontFamily === "string" && Object.hasOwn(DEV_MODE_FONT_FAMILIES, input.fontFamily)
      ? input.fontFamily as DevModePreferences["fontFamily"] : DEFAULT_DEV_MODE_PREFERENCES.fontFamily,
    fontSize: typeof input.fontSize === "number" && Number.isFinite(input.fontSize)
      ? Math.min(DEV_MODE_FONT_SIZE_MAX, Math.max(DEV_MODE_FONT_SIZE_MIN, Math.round(input.fontSize * 2) / 2))
      : DEFAULT_DEV_MODE_PREFERENCES.fontSize,
    ...(Object.keys(shortcuts).length ? { shortcuts } : {}),
  };
}
