import {
  DEFAULT_DEV_MODE_PREFERENCES, DEV_MODE_FONT_FAMILIES, normalizeDevModePreferences,
  type DevModePreferences,
} from "../../../settings/devModePreferences.js";
import {
  getKeyboardShortcut, SHORTCUT_ACTIONS, shortcutFromKeyEvent, shortcutKeyLabels, shortcutMatches,
  type ShortcutAction, type ShortcutPlatform,
} from "../../../settings/keyboardShortcuts.js";

type EditorPaletteId = Exclude<DevModePreferences["syntaxTheme"], "auto">;
type PreviewColors = Record<"background" | "text" | "keyword" | "string" | "function" | "comment" | "number", string>;
export type DevModeSyntaxColors = PreviewColors & Record<"type" | "annotation" | "annotationMeta" | "operator", string>;

type EditorPalette =
  | { base: "vs" | "vs-dark" | "hc-black"; colors: PreviewColors }
  | { base: "vs" | "vs-dark"; colors: DevModeSyntaxColors; cursor: string };

export const DEV_MODE_EDITOR_PALETTES = {
  light: {
    base: "vs",
    colors: {
      background: "#ffffff", text: "#26334d", keyword: "#a00083", string: "#00764e",
      function: "#6946a7", comment: "#008000", number: "#098658",
    },
  },
  dark: {
    base: "vs-dark",
    colors: {
      background: "#080808", text: "#e4e9f2", keyword: "#ff6edb", string: "#57e6ad",
      function: "#b49aff", comment: "#8290a8", number: "#ffbd6a", type: "#39dfff",
      annotation: "#c696ff", annotationMeta: "#a994cf", operator: "#72cde9",
    } satisfies DevModeSyntaxColors,
  },
  contrast: {
    base: "hc-black",
    colors: {
      background: "#000000", text: "#ffffff", keyword: "#ffb8ee", string: "#dcff77",
      function: "#78edff", comment: "#608b4e", number: "#ffffff",
    },
  },
  "paper-light": {
    base: "vs",
    colors: {
      background: "#fbf5e9",
      text: "#352d24",
      comment: "#6b6051",
      keyword: "#7d3669",
      string: "#396137",
      function: "#164f76",
      number: "#934a24",
      type: "#0d625c",
      annotation: "#89531e",
      annotationMeta: "#725546",
      operator: "#465e69",
    },
    cursor: "#245d83",
  },
  "frost-light": {
    base: "vs",
    colors: {
      background: "#f0f7fc",
      text: "#203348",
      comment: "#526376",
      keyword: "#3648a0",
      string: "#824b1d",
      function: "#086573",
      number: "#873d67",
      type: "#285b93",
      annotation: "#803b85",
      annotationMeta: "#5d547b",
      operator: "#3f5a74",
    },
    cursor: "#325d9e",
  },
  "midnight-blue": {
    base: "vs-dark",
    colors: {
      background: "#151e33",
      text: "#dce5f6",
      comment: "#9aaecb",
      keyword: "#c5a9ff",
      string: "#f5bd8e",
      function: "#8ec6ff",
      number: "#f5a9cd",
      type: "#71d4dc",
      annotation: "#efb2ed",
      annotationMeta: "#b6a3dc",
      operator: "#a4b9f5",
    },
    cursor: "#99c3ff",
  },
  "forest-dark": {
    base: "vs-dark",
    colors: {
      background: "#182620",
      text: "#e3efe6",
      comment: "#a2b7a7",
      keyword: "#edaea3",
      string: "#bde391",
      function: "#8cdbc0",
      number: "#f1cb7b",
      type: "#99cde9",
      annotation: "#e1b5d6",
      annotationMeta: "#c9a5cc",
      operator: "#a0c9b1",
    },
    cursor: "#b2e4ae",
  },
} satisfies Record<EditorPaletteId, EditorPalette>;

export const DEV_MODE_FONT_LABELS: Record<keyof typeof DEV_MODE_FONT_FAMILIES, string> = {
  system: "System monospace",
  jetbrains: "JetBrains Mono",
  sfmono: "SF Mono",
  menlo: "Menlo",
  monaco: "Monaco",
  cascadia: "Cascadia Code",
  consolas: "Consolas",
};

type DevModeFontKey = DevModePreferences["fontFamily"];
type DevModeFontOption = { value: DevModeFontKey; label: string };

const MAC_FONT_CANDIDATES: readonly DevModeFontKey[] = ["sfmono", "menlo", "monaco"];
const WINDOWS_FONT_CANDIDATES: readonly DevModeFontKey[] = ["cascadia", "consolas"];
const FONT_PROBE_TEXT = "mmmmmmmmmmlliWQ@#";
const FONT_PROBE_SIZE = 100;
let installedSystemFonts: ReadonlySet<string> | null = null;

export function getDevModeFontCandidates(platform: string): readonly DevModeFontKey[] {
  return platform === "win32" ? WINDOWS_FONT_CANDIDATES : MAC_FONT_CANDIDATES;
}

function currentPlatform(): string {
  return typeof window === "undefined" ? "" : (window.jellybot?.platform ?? "");
}

function isInstalledFont(fontFamily: string): boolean {
  const canvas = typeof document === "undefined" ? null : document.createElement("canvas");
  const context = canvas && typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
  if (!context) return false;
  context.font = `${FONT_PROBE_SIZE}px monospace`;
  const baseline = context.measureText(FONT_PROBE_TEXT).width;
  context.font = `${FONT_PROBE_SIZE}px ${fontFamily}`;
  return Math.abs(context.measureText(FONT_PROBE_TEXT).width - baseline) > 0.5;
}

export function getInstalledSystemMonoFonts(): ReadonlySet<string> {
  installedSystemFonts ??= new Set(
    [...MAC_FONT_CANDIDATES, ...WINDOWS_FONT_CANDIDATES]
      .filter((key) => isInstalledFont(DEV_MODE_FONT_FAMILIES[key])),
  );
  return installedSystemFonts;
}

export function resolveDevModeFontOptions(
  current?: DevModeFontKey,
  platform = currentPlatform(),
): DevModeFontOption[] {
  const installed = getInstalledSystemMonoFonts();
  const options: DevModeFontOption[] = [
    { value: "system", label: DEV_MODE_FONT_LABELS.system },
    { value: "jetbrains", label: DEV_MODE_FONT_LABELS.jetbrains },
    ...getDevModeFontCandidates(platform)
      .filter((value) => installed.has(value))
      .map((value) => ({ value, label: DEV_MODE_FONT_LABELS[value] })),
  ];
  if (current && !options.some((option) => option.value === current)) {
    options.push({ value: current, label: DEV_MODE_FONT_LABELS[current] });
  }
  return options;
}

let preferences: DevModePreferences = { ...DEFAULT_DEV_MODE_PREFERENCES };
const preferenceListeners = new Set<() => void>();

export function setDevModePreferences(value: unknown): void {
  preferences = normalizeDevModePreferences(value);
  for (const listener of preferenceListeners) listener();
}

export function subscribeDevModePreferences(listener: () => void): () => void {
  preferenceListeners.add(listener);
  return () => { preferenceListeners.delete(listener); };
}

export function keyboardShortcutPlatform(): ShortcutPlatform {
  return window.jellybot?.platform === "darwin" ? "mac" : "windows";
}

export function keyboardShortcutForEvent(event: KeyboardEvent): ShortcutAction | undefined {
  const platform = keyboardShortcutPlatform();
  const shortcut = shortcutFromKeyEvent(event, platform);
  return SHORTCUT_ACTIONS.find((action) => shortcutMatches(preferences.shortcuts, platform, action, shortcut));
}

export function keyboardShortcutLabel(action: ShortcutAction): string {
  const platform = keyboardShortcutPlatform();
  const shortcut = getKeyboardShortcut(preferences.shortcuts, platform, action);
  return shortcut ? shortcutKeyLabels(shortcut, platform).join(platform === "mac" ? "" : "+") : "";
}

export function getDevModeLiveCodingEnabled(): boolean {
  return preferences.liveCoding;
}

export function getDevModeSkipAssertsEnabled(): boolean {
  return preferences.skipAsserts;
}

export function patchDevModeSkipAssertsPreference(enabled: boolean): void {
  const next = enabled === true;
  if (preferences.skipAsserts === next) return;
  preferences = { ...preferences, skipAsserts: next };
  for (const listener of preferenceListeners) listener();
}

export function getDevModeEditorFont(value: DevModePreferences = preferences): { fontFamily: string; fontSize: number } {
  return { fontFamily: DEV_MODE_FONT_FAMILIES[value.fontFamily], fontSize: value.fontSize };
}

export function getDevModeEditorPalette(syntaxTheme = preferences.syntaxTheme, appTheme = document.documentElement.dataset.theme): EditorPaletteId {
  return syntaxTheme === "auto" ? (appTheme === "light" ? "light" : "dark") : syntaxTheme;
}
