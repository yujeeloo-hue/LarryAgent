import { uiMessages } from "./messages.js";

export type UiLanguage = "en" | "zh";

const STORAGE_KEY = "jellybot.uiLanguage";

type StorageLike = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

let current: UiLanguage = readStored();

function storage(): StorageLike | null {
  const candidate = (globalThis as { localStorage?: StorageLike }).localStorage;
  if (!candidate || typeof candidate.getItem !== "function") return null;
  return candidate;
}

function readStored(): UiLanguage {
  try {
    return storage()?.getItem(STORAGE_KEY) === "zh" ? "zh" : "en";
  } catch {
    return "en";
  }
}

export function getUiLanguage(): UiLanguage {
  return current;
}

export function setUiLanguage(language: UiLanguage): void {
  current = language === "zh" ? "zh" : "en";
  try {
    storage()?.setItem(STORAGE_KEY, current);
  } catch {
    // Private mode and node tests have no durable storage.
  }
  const doc = (globalThis as { document?: { documentElement?: { lang: string } } }).document;
  if (doc?.documentElement) {
    doc.documentElement.lang = current === "zh" ? "zh-CN" : "en";
  }
}

export function t(
  message: string,
  vars?: Record<string, string | number | bigint | null | undefined>,
): string {
  const translated = current === "zh" ? (uiMessages[message] ?? message) : message;
  if (!vars) return translated;
  return translated.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, key: string) => {
    const value = vars[key];
    if (value === undefined || value === null) return match;
    return String(value);
  });
}
