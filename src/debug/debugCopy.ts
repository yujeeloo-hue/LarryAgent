
import { t } from "../i18n/t.js";

export type DebugRecipe = "unreal" | "electron" | "web";

export function isCdpRecipe(
  recipe?: DebugRecipe | null,
): recipe is "electron" | "web" {
  return recipe === "electron" || recipe === "web";
}

export function debugButtonTitle(kind: DebugRecipe | null | undefined): string {
  if (kind === "electron") return t("Debug — launch Electron with breakpoints");
  if (kind === "web") {
    return t("Debug — launch the Node server and Chrome with breakpoints");
  }
  if (kind === "unreal") {
    return t("Debug — launch Unreal Editor with on-demand symbols");
  }
  return t("Debug — launch the app with breakpoints");
}

export function debugColumnTitle(recipe?: DebugRecipe): string {
  return isCdpRecipe(recipe) ? t("Sessions") : t("Threads");
}

export function debugEmptyTargets(recipe?: DebugRecipe): string {
  return isCdpRecipe(recipe) ? t("No sessions") : t("No threads");
}

export function debugPanelContextTitle(
  kind: DebugRecipe | null | undefined,
): string {
  if (kind === "electron") return t("Electron Debug");
  if (kind === "web") return t("Web Debug");
  if (kind === "unreal") return t("C++ Debug");
  return t("Debug");
}

export function debugConsoleContextTitle(
  kind: DebugRecipe | null | undefined,
): string {
  if (kind === "electron" || kind === "web") return t("Inspector output");
  if (kind === "unreal") return t("Debugger output");
  return t("Debugger output");
}

export function debugMissingSourceTitle(
  recipe: DebugRecipe | undefined,
  frameName: string,
  moduleLabel: string | null,
): string {
  if (isCdpRecipe(recipe)) {
    return t("{frame}\nno source mapped", { frame: frameName });
  }
  return t("{frame}\n{prefix}no source yet — click to load this module's symbols", {
    frame: frameName,
    prefix: moduleLabel ? `${moduleLabel} · ` : "",
  });
}

export function debugStatusDetail(input: {
  status: string;
  recipe?: DebugRecipe;
  progressText?: string;
  program?: string;
  error?: string;
  stoppedLabel?: string;
}): string {
  if (input.status === "stopped") return input.stoppedLabel ?? "";
  if (input.status === "error") return input.error ?? "";
  const progress = input.progressText?.trim();
  if (progress) return progress;
  if (input.status === "building") {
    if (input.recipe === "electron" || input.recipe === "web") {
      return t("See the Build tab");
    }
    if (input.recipe === "unreal") return t("DebugGame Editor · see the Build tab");
    return t("Building");
  }
  if (input.status === "starting") {
    if (input.recipe === "electron") return t("Launching Electron");
    if (input.recipe === "web") return t("Launching web app");
    if (input.recipe === "unreal") return t("Launching Unreal Editor");
    return t("Starting");
  }
  if (input.status === "running") return input.program ?? "";
  return "";
}
