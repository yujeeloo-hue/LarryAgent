import { Puzzle } from "lucide";
import { createLucideIcon } from "../../ui/originalIcons.js";
import { t } from "../../../../i18n/t.js";
import type {
  PluginActivationMode,
  PluginBundledAssetKind,
  PluginPermission,
  PluginSource,
  PluginStatus,
  PluginUiEntrypointType,
} from "../../../../plugins/types.js";

const FALLBACK_TONES = [
  "is-blue",
  "is-amber",
  "is-green",
  "is-violet",
  "is-rose",
] as const;

export function activationLabel(mode: PluginActivationMode): string {
  switch (mode) {
    case "resident":
      return t("Always On");
    case "on_workspace":
      return t("Per Workspace");
    case "on_demand":
      return t("On Demand");
    case "on_event":
      return t("On Event");
    case "manual":
      return t("Manual");
  }
}

export function activationDescription(mode: PluginActivationMode): string {
  switch (mode) {
    case "resident":
      return t("Starts with Larry Agent and stays running");
    case "on_workspace":
      return t("Starts when a matching workspace opens");
    case "on_demand":
      return t("Starts when its tool or UI is called");
    case "on_event":
      return t("Starts when a subscribed event fires");
    case "manual":
      return t("Starts only when you click Start");
  }
}

export function pluginPermissionLabel(perm: PluginPermission): string {
  switch (perm) {
    case "memory.read":
      return t("Read Memory");
    case "memory.write":
      return t("Write Memory");
    case "session.read":
      return t("Read Sessions");
    case "session.wake":
      return t("Wake Session");
    case "coco.wake":
      return t("Wake CoCo");
    case "tools.invoke":
      return t("Invoke Built-in Tools");
    case "llm.invoke":
      return t("Invoke Assigned LLM");
    case "hooks.observe":
      return t("Observe Hooks");
    case "hooks.intercept":
      return t("Intercept / Inject Hooks");
    case "notify":
      return t("Notifications");
    case "browser.inject":
      return t("Browser Page Injection");
  }
}

export function pluginPermissionDescription(perm: PluginPermission): string {
  switch (perm) {
    case "memory.read":
      return t("Read user & project memory (DEPLOY.md excluded)");
    case "memory.write":
      return t("Update user & project memory");
    case "session.read":
      return t("Read active session and session history");
    case "session.wake":
      return t("Send message or create session (always fullPermissions: false)");
    case "coco.wake":
      return t("Push events to CoCo and accept safety-checked conversational replies");
    case "tools.invoke":
      return t("Call built-in tools (write/shell still require confirmation + shellSafety)");
    case "llm.invoke":
      return t("Call the LLM assigned to this plugin without exposing API keys or provider details");
    case "hooks.observe":
      return t("Read-only hook events (tool_response body hidden)");
    case "hooks.intercept":
      return t("Block, rewrite args, inject context, read output (narrow-only)");
    case "notify":
      return t("Send desktop Toast or CoCo feed events");
    case "browser.inject":
      return t("Open matching tabs and run declared page scripts inside the built-in browser");
  }
}

export function pluginStatusLabel(status: PluginStatus): string {
  switch (status) {
    case "running":
      return t("Running");
    case "starting":
      return t("Starting");
    case "error":
      return t("Error");
    case "needs_setup":
      return t("Needs Setup");
    case "pending_approval":
      return t("Approval");
    default:
      return t("Stopped");
  }
}

export function pluginStatusChipClass(status: PluginStatus): string {
  switch (status) {
    case "running":
      return "is-running";
    case "starting":
      return "is-starting";
    case "error":
      return "is-error";
    case "pending_approval":
      return "is-warn-solid";
    case "needs_setup":
      return "is-warn-tint";
    default:
      return "is-stopped";
  }
}

export function pluginSourceLabel(source: PluginSource): string {
  switch (source) {
    case "linked":
      return t("Dev Link");
    case "archive":
      return t("ZIP / .plugin / .larryplugin");
    case "bundled":
      return t("Bundled");
    default:
      return t("Local Folder");
  }
}

export function pluginAssetKindLabel(kind: PluginBundledAssetKind): string {
  switch (kind) {
    case "skill":
      return t("Skill");
    case "rule":
      return t("Rule");
    case "knowledge":
      return t("Knowledge");
    case "agent":
      return t("Agent");
  }
}

export function pluginEntrypointTypeLabel(type: PluginUiEntrypointType): string {
  switch (type) {
    case "aux_pane":
      return t("Side Pane");
    case "window":
      return t("Window");
    case "global":
      return t("Global");
    default:
      return t("Card");
  }
}

export function fallbackToneForKey(key: string): string {
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = (hash * 31 + key.charCodeAt(i)) | 0;
  }
  return FALLBACK_TONES[Math.abs(hash) % FALLBACK_TONES.length]!;
}

/**
 * Standardized plugin icon slot: always clips square/non-rounded plugin artwork
 * into uniform rounded corners (row 36x36/r8, install 40x40/r9, detail 48x48/r11).
 */
export function createPluginIconElement(
  plugin: { dir: string; displayName: string; logoDataUri?: string },
  variant: "row" | "install" | "detail",
): HTMLElement {
  const frame = document.createElement("div");
  const baseClass =
    variant === "row"
      ? "tools-tool-icon plugin-icon-frame"
      : variant === "install"
        ? "plugin-logo plugin-icon-frame is-install"
        : "plugin-logo plugin-icon-frame";
  frame.className = plugin.logoDataUri
    ? `${baseClass} has-image`
    : `${baseClass} ${fallbackToneForKey(plugin.dir)}`;

  if (plugin.logoDataUri) {
    const img = document.createElement("img");
    img.src = plugin.logoDataUri;
    img.alt = plugin.displayName;
    img.draggable = false;
    frame.append(img);
  } else {
    const iconSize = variant === "detail" ? 24 : variant === "install" ? 20 : 19;
    frame.append(createLucideIcon(Puzzle, { size: iconSize }));
  }

  return frame;
}
