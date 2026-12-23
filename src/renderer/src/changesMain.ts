import "./styles/tokens.css";
import "./styles/windowChrome.css";
import "./styles/navigation-selection-elevated.css";
import { bootstrapThemeFromSettings } from "./state/bootstrapTheme.js";
import { bootstrapUiLanguage } from "./state/bootstrapUiLanguage.js";
import {
  applyFontScales,
  bootstrapFontScaleFromSettings,
} from "./state/fontScale.js";
import { applyTheme } from "./state/themeManager.js";
import { DEFAULT_THEME_ID, isThemeId } from "./state/theme.js";
import { WorkspaceChangesController } from "./screens/conversation/WorkspaceChangesController.js";
import { createWindowsCaptionGroup } from "./ui/windowsCaptionGroup.js";
import { getUiLanguage } from "../../i18n/t.js";

if (await bootstrapUiLanguage()) {
  await new Promise<void>(() => {});
}

await bootstrapThemeFromSettings();
await bootstrapFontScaleFromSettings();

window.addEventListener("error", (event) => {
  console.error("[changes] uncaught error", event.error ?? event.message);
});
window.addEventListener("unhandledrejection", (event) => {
  console.error("[changes] unhandled rejection", event.reason);
});

const host = document.querySelector("#app");
if (!(host instanceof HTMLElement)) {
  throw new Error("Missing #app mount point");
}

document.documentElement.classList.add("workspace-changes-window");
document.body.classList.add("workspace-changes-window");
document.documentElement.lang = getUiLanguage() === "zh" ? "zh-CN" : "en";

const bridgePlatform = window.jellybot?.platform ?? "";
if (bridgePlatform) {
  document.documentElement.classList.add(`platform-${bridgePlatform}`);
}

const captionGroup = createWindowsCaptionGroup();
const controller = new WorkspaceChangesController();
controller.mount(host, captionGroup);

type ChangesTarget = {
  workspacePath: string;
  relativePath: string;
  checkpoint: {
    sessionId: string;
    turnAnchorMessageId: string;
    pathKey?: string;
  } | null;
};

function parseCheckpoint(raw: {
  sessionId?: unknown;
  turnAnchorMessageId?: unknown;
  pathKey?: unknown;
}): ChangesTarget["checkpoint"] {
  const sessionId = typeof raw.sessionId === "string" ? raw.sessionId.trim() : "";
  const turnAnchorMessageId =
    typeof raw.turnAnchorMessageId === "string"
      ? raw.turnAnchorMessageId.trim()
      : "";
  if (!sessionId || !turnAnchorMessageId) return null;
  const pathKey = typeof raw.pathKey === "string" ? raw.pathKey.trim() : "";
  return {
    sessionId,
    turnAnchorMessageId,
    ...(pathKey ? { pathKey } : {}),
  };
}

function workspaceTargetFromLocation(): ChangesTarget {
  try {
    const params = new URLSearchParams(window.location.search);
    return {
      workspacePath: (params.get("workspacePath") ?? "").trim(),
      relativePath: (params.get("relativePath") ?? "").trim(),
      checkpoint: parseCheckpoint({
        sessionId: params.get("sessionId"),
        turnAnchorMessageId: params.get("turnAnchorMessageId"),
        pathKey: params.get("pathKey"),
      }),
    };
  } catch {
    return { workspacePath: "", relativePath: "", checkpoint: null };
  }
}

const initial = workspaceTargetFromLocation();
if (initial.workspacePath) {
  controller.setWorkspacePath(initial.workspacePath, {
    selectPath: initial.relativePath,
    checkpoint: initial.checkpoint,
  });
}

const bridge = window.jellybot;
if (bridge?.onAppearanceChanged) {
  bridge.onAppearanceChanged(
    ({ themeId, accentColor, uiFontScale, chatFontScale }) => {
      applyTheme(
        isThemeId(themeId) ? themeId : DEFAULT_THEME_ID,
        accentColor === "auto" ? null : accentColor,
      );
      applyFontScales({ ui: uiFontScale ?? 1, chat: chatFontScale ?? 1 });
    },
  );
}
if (bridge?.onWorkspaceChangesPath) {
  bridge.onWorkspaceChangesPath((payload) => {
    const path =
      typeof payload?.workspacePath === "string"
        ? payload.workspacePath.trim()
        : "";
    if (!path) return;
    const relativePath =
      typeof payload?.relativePath === "string" ? payload.relativePath.trim() : "";
    controller.setWorkspacePath(path, {
      selectPath: relativePath,
      checkpoint: parseCheckpoint(payload ?? {}),
    });
  });
}
