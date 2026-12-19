import { getUiLanguage, setUiLanguage, t, type UiLanguage } from "../../../i18n/t.js";

function normalizeLanguage(value: unknown): UiLanguage {
  return value === "zh" ? "zh" : "en";
}

export async function bootstrapUiLanguage(): Promise<boolean> {
  const read = window.jellybot?.getSettingsSnapshot;
  if (!read) {
    translateDocumentTitle();
    return false;
  }
  try {
    const snapshot = await read();
    const language = normalizeLanguage(snapshot.settings.uiLanguage);
    if (language !== getUiLanguage()) {
      setUiLanguage(language);
      window.location.reload();
      return true;
    }
  } catch (error) {
    console.error("[renderer] failed to bootstrap UI language", error);
  }
  translateDocumentTitle();
  return false;
}

function translateDocumentTitle(): void {
  const title = document.title;
  if (title === "Larry Agent") document.title = t("Larry Agent");
  else if (title === "Usage") document.title = t("Usage");
  else if (title === "Notification") document.title = t("Notification");
  else if (title === "Markdown Reader") document.title = t("Markdown Reader");
  else if (title === "Changes") document.title = t("Changes");
  else if (title === "Subagents") document.title = t("Subagents");
}
