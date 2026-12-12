import "./styles/tokens.css";
import "./styles/windowChrome.css";
import "./styles/navigation-selection-elevated.css";
import "./screens/conversation/cards/content-cards.css";
import "./screens/conversation/workspace-changes.css";
import "./devmode/directory-history.css";
import { bootstrapThemeFromSettings } from "./state/bootstrapTheme.js";
import { bootstrapUiLanguage } from "./state/bootstrapUiLanguage.js";
import { applyFontScales, bootstrapFontScaleFromSettings } from "./state/fontScale.js";
import { applyTheme } from "./state/themeManager.js";
import { DEFAULT_THEME_ID, isThemeId } from "./state/theme.js";
import { createWindowsCaptionGroup } from "./ui/windowsCaptionGroup.js";
import { showVcsAuthPrompt } from "./ui/VcsAuthPromptView.js";
import { DirectoryHistoryView } from "./devmode/DirectoryHistoryView.js";
import { getUiLanguage, t } from "../../i18n/t.js";

if (await bootstrapUiLanguage()) await new Promise<void>(() => {});
await bootstrapThemeFromSettings();
await bootstrapFontScaleFromSettings();

const host = document.querySelector("#app");
if (!(host instanceof HTMLElement)) throw new Error("Missing #app mount point");
const bridge = window.jellybot;
document.documentElement.classList.add("workspace-changes-window");
if (bridge?.platform) document.documentElement.classList.add(`platform-${bridge.platform}`);
if (!bridge?.directoryHistory) throw new Error("Directory History is unavailable.");
document.documentElement.lang = getUiLanguage() === "zh" ? "zh-CN" : "en";
document.title = t("History");

bridge.onVcsAuthRequest?.((payload) => {
  void showVcsAuthPrompt(payload).then((result) => bridge.respondVcsAuth(result)).catch(console.error);
});

const history = new DirectoryHistoryView(bridge.directoryHistory, createWindowsCaptionGroup());
host.append(history.root);
void history.start();

bridge.onAppearanceChanged?.(({ themeId, accentColor, uiFontScale, chatFontScale }) => {
  applyTheme(isThemeId(themeId) ? themeId : DEFAULT_THEME_ID, accentColor === "auto" ? null : accentColor);
  applyFontScales({ ui: uiFontScale ?? 1, chat: chatFontScale ?? 1 });
});
