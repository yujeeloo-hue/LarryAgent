export type ShortcutPlatform = "windows" | "mac";

export const KEYBOARD_SHORTCUTS = {
  toggle: { label: "Toggle Dev Mode", windows: "Ctrl+1", mac: "Command+1" },
  save: { label: "Save File", windows: "Ctrl+S", mac: "Command+S" },
  suggest: { label: "Trigger Code Suggestions", windows: "Ctrl+Space", mac: "Command+Space" },
  "quick-open": { label: "Quick Open", windows: "Ctrl+T", mac: "Command+T" },
  "voice-mode": { label: "Toggle Voice Mode", windows: null, mac: "Ctrl+Alt" },
  "voice-record": { label: "Hold to Record Voice", windows: null, mac: "V" },
  "ai-completion": { label: "Trigger AI Inline Completion", windows: "", mac: "" },
  find: { label: "Find in Editor", windows: "Ctrl+F", mac: "Command+F" },
  replace: { label: "Replace in Editor", windows: "Ctrl+H", mac: "Alt+Command+F" },
  palette: { label: "Command Palette", windows: "F1", mac: "F1" },
  definition: { label: "Go to Definition", windows: "F12", mac: "F12" },
  references: { label: "Find Usages", windows: "Shift+F12", mac: "Shift+F12" },
  continue: { label: "Continue", windows: "F5", mac: "F5" },
  over: { label: "Step Over", windows: "F10", mac: "F10" },
  into: { label: "Step Into", windows: "F11", mac: "F11" },
  out: { label: "Step Out", windows: "Shift+F11", mac: "Shift+F11" },
} as const;

export type ShortcutAction = keyof typeof KEYBOARD_SHORTCUTS;
export type ShortcutOverrides = Partial<Record<ShortcutPlatform, Partial<Record<ShortcutAction, string>>>>;
export const SHORTCUT_ACTIONS = Object.keys(KEYBOARD_SHORTCUTS) as ShortcutAction[];

const defaultAliases: Record<ShortcutPlatform, Partial<Record<ShortcutAction, readonly string[]>>> = {
  windows: { replace: ["Ctrl+Alt+F"], definition: ["Alt+F12"] },
  mac: {
    save: ["Ctrl+S"], "quick-open": ["Ctrl+T"], find: ["Ctrl+F"],
    replace: ["Ctrl+H", "Ctrl+Alt+F"], definition: ["Alt+F12"],
  },
};

const namedKeys = new Set([
  "Space", "Backspace", "Delete", "End", "Enter", "Home", "Insert", "PageDown", "PageUp",
  "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown",
]);
const modifierOrder = ["Ctrl", "Alt", "Shift", "Command", "Win"];
const functionKey = /^F(?:[1-9]|1\d|2[0-4])$/;
const letterOrDigit = /^[A-Z0-9]$/;
const specialKeys: Record<string, string> = {
  " ": "Space", "/": "Slash", "\\": "Backslash", "-": "Minus", "=": "Equal", ",": "Comma", ".": "Period",
  "'": "Quote", ";": "Semicolon", "[": "BracketLeft", "]": "BracketRight", "`": "Backquote",
};
const punctuation = new Set(Object.values(specialKeys));

export function isReservedShortcut(platform: ShortcutPlatform, shortcut: string): boolean {
  return platform === "mac"
    ? shortcut === "Command+W" || shortcut === "Command+Q"
    : shortcut === "Ctrl+F4" || shortcut === "Alt+F4";
}

export function validShortcut(action: ShortcutAction, platform: ShortcutPlatform, shortcut: string): boolean {
  const fallback = KEYBOARD_SHORTCUTS[action][platform];
  if (fallback === null || isReservedShortcut(platform, shortcut)) return false;
  if (shortcut === "") return fallback === "";
  const parts = shortcut.split("+");
  const last = parts.at(-1)!;
  const modifierOnly = modifierOrder.includes(last);
  const modifiers = modifierOnly ? parts : parts.slice(0, -1);
  const ordered = modifierOrder.filter((modifier) => modifiers.includes(modifier));
  if (modifiers.join("+") !== ordered.join("+") || modifiers.includes(platform === "mac" ? "Win" : "Command")) return false;
  if (modifierOnly) return action === "voice-mode" && modifiers.length >= 2;
  if (functionKey.test(last)) return true;
  if (!ordered.some((modifier) => modifier !== "Shift")) {
    return action === "voice-record" && ordered.length === 0 && letterOrDigit.test(last);
  }
  return letterOrDigit.test(last) || namedKeys.has(last) || punctuation.has(last);
}

export function getKeyboardShortcut(overrides: ShortcutOverrides | undefined, platform: ShortcutPlatform, action: ShortcutAction): string | null {
  return overrides?.[platform]?.[action] ?? KEYBOARD_SHORTCUTS[action][platform];
}

export function shortcutMatches(overrides: ShortcutOverrides | undefined, platform: ShortcutPlatform, action: ShortcutAction, shortcut: string): boolean {
  if (!shortcut) return false;
  const override = overrides?.[platform]?.[action];
  if (override !== undefined) return override === shortcut;
  return KEYBOARD_SHORTCUTS[action][platform] === shortcut || (defaultAliases[platform][action]?.includes(shortcut) ?? false);
}

export function shortcutConflict(overrides: ShortcutOverrides | undefined, platform: ShortcutPlatform, action: ShortcutAction, shortcut: string): ShortcutAction | undefined {
  const alternatives = shortcut === KEYBOARD_SHORTCUTS[action][platform] ? defaultAliases[platform][action] ?? [] : [];
  return SHORTCUT_ACTIONS.find((other) => other !== action &&
    [shortcut, ...alternatives].some((key) => shortcutMatches(overrides, platform, other, key)));
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function normalizeShortcutOverrides(value: unknown): ShortcutOverrides {
  const input = record(value);
  const overrides: ShortcutOverrides = {};
  for (const platform of ["windows", "mac"] as const) {
    const bindings: Partial<Record<ShortcutAction, string>> = {};
    const entries = record(input[platform]);
    for (const action of SHORTCUT_ACTIONS) {
      const shortcut = entries[action];
      if (typeof shortcut === "string" && shortcut !== KEYBOARD_SHORTCUTS[action][platform] && validShortcut(action, platform, shortcut)) {
        bindings[action] = shortcut;
      }
    }
    overrides[platform] = bindings;
    let conflict: ShortcutAction | undefined;
    do {
      conflict = SHORTCUT_ACTIONS.find((action) => {
        const shortcut = bindings[action];
        return shortcut && shortcutConflict(overrides, platform, action, shortcut);
      });
      if (conflict) delete bindings[conflict];
    } while (conflict);
    if (!Object.keys(bindings).length) delete overrides[platform];
  }
  return overrides;
}

export function updateShortcutOverride(overrides: ShortcutOverrides | undefined, platform: ShortcutPlatform, action: ShortcutAction, shortcut: string): ShortcutOverrides {
  const bindings = { ...overrides?.[platform] };
  if (shortcut === KEYBOARD_SHORTCUTS[action][platform]) delete bindings[action];
  else bindings[action] = shortcut;
  return { ...overrides, [platform]: bindings };
}

const modifierKeys = new Set(["Control", "Alt", "Shift", "Meta"]);

type ShortcutKeyInput = {
  key: string;
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  isComposing: boolean;
  getModifierState?(key: string): boolean;
};

export function shortcutFromKeyEvent(event: ShortcutKeyInput, platform: ShortcutPlatform): string {
  if (event.isComposing || event.getModifierState?.("AltGraph") || !event.key || event.key === "Escape" || event.key === "Tab") return "";
  const modifiers = [
    event.ctrlKey ? "Ctrl" : "", event.altKey ? "Alt" : "", event.shiftKey ? "Shift" : "",
    event.metaKey ? (platform === "mac" ? "Command" : "Win") : "",
  ].filter(Boolean);
  if (modifierKeys.has(event.key)) return modifiers.length >= 2 ? modifiers.join("+") : "";
  const physicalLetter = /^(?:Key|Digit)([A-Z0-9])$/.exec(event.code)?.[1];
  const key = namedKeys.has(event.key) || functionKey.test(event.key) ? event.key
    : specialKeys[event.key] ?? (punctuation.has(event.code) ? event.code : undefined)
      ?? (event.altKey ? physicalLetter : undefined) ?? event.key.toUpperCase();
  return [...modifiers, key].join("+");
}

export function isShortcutModifier(key: string): boolean {
  return modifierKeys.has(key);
}

const keyLabels: Record<string, string> = {
  Space: "Space", Backspace: "Backspace", Delete: "Delete", End: "End", Enter: "Enter", Home: "Home",
  Insert: "Insert", PageUp: "PgUp", PageDown: "PgDn",
  ArrowLeft: "Left", ArrowRight: "Right", ArrowUp: "Up", ArrowDown: "Down",
  Slash: "/", Backslash: "\\", Minus: "-", Equal: "=", Comma: ",", Period: ".", Quote: "'",
  Semicolon: ";", BracketLeft: "[", BracketRight: "]", Backquote: "`",
};
const macModifierLabels: Record<string, string> = { Ctrl: "Ctrl", Alt: "Option", Shift: "Shift", Command: "Cmd" };

// Word legends replace ⌘⌥⇧⌃: those code points are missing from every mono face and fell back per platform.
export function shortcutKeyLabels(shortcut: string, platform: ShortcutPlatform): string[] {
  return shortcut.split("+").map((key) => (platform === "mac" ? macModifierLabels[key] : undefined) ?? keyLabels[key] ?? key);
}
