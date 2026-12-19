import type {
  ComputerUseAxAction,
  ComputerUseAxAppKind,
  ComputerUseAxOutcome,
  ComputerUseAxSource,
} from "../../session/db/computerUseAxRepository.js";
import {
  recordComputerUseAxStats,
  recordComputerUseContextStats,
} from "../../toolStats/recorder.js";
import { agentLogInfo } from "../../logging/agentLog.js";
import { isAbortError } from "../pathUtil.js";
import type { AppInfo, ComputerUsePlatform, Rect, UiElement } from "./types.js";
import { ComputerUseError } from "./worker.js";

const BROWSER_BUNDLE_PREFIXES = [
  "com.google.chrome",
  "org.chromium.chromium",
  "com.apple.safari",
  "com.apple.webkit",
  "org.mozilla.firefox",
  "com.microsoft.edgemac",
  "company.thebrowser.browser",
  "company.thebrowser.dia",
  "com.brave.browser",
  "com.operasoftware.opera",
  "com.vivaldi.vivaldi",
  "com.kagi.kagimacos",
  "app.zen-browser",
  "com.duckduckgo.macos.browser",
  "com.openai.atlas",
  "ai.perplexity.comet",
];

const BROWSER_NAME_TOKENS = [
  "google chrome",
  "chrome",
  "chromium",
  "safari",
  "firefox",
  "microsoft edge",
  "msedge",
  "arc",
  "brave",
  "opera",
  "vivaldi",
  "orion",
  "zen browser",
  "duckduckgo",
  "chatgpt atlas",
  "comet",
];

const ELECTRON_BUNDLE_PREFIXES = [
  "com.microsoft.vscode",
  "com.todesktop.",
  "com.exafunction.windsurf",
  "notion.id",
  "com.tinyspeck.slackmacgap",
  "com.hnc.discord",
  "com.electron.lark",
  "com.bytedance.lark",
  "com.alibaba.dingtalkmac",
  "com.tencent.xinwechat",
  "com.tencent.weworkmac",
  "com.tencent.qq",
  "com.figma.desktop",
  "md.obsidian",
  "com.spotify.client",
  "com.postmanlabs.mac",
  "com.linear",
  "com.anthropic.claudefordesktop",
  "com.openai.chat",
  "com.jellybot.",
  "com.netease.163music",
];

const ELECTRON_NAME_TOKENS = [
  "visual studio code",
  "vs code",
  "code.exe",
  "cursor",
  "windsurf",
  "notion",
  "slack",
  "discord",
  "lark",
  "feishu",
  "飞书",
  "dingtalk",
  "钉钉",
  "wechat",
  "weixin",
  "微信",
  "wecom",
  "wxwork",
  "企业微信",
  "figma",
  "obsidian",
  "spotify",
  "postman",
  "linear",
  "electron",
  "larry agent",
  "jellybot",
  "网易云音乐",
];

const MACOS_NATIVE_NAMES = new Set([
  "finder",
  "访达",
  "system settings",
  "系统设置",
  "system preferences",
  "系统偏好设置",
  "notes",
  "备忘录",
  "music",
  "音乐",
  "mail",
  "邮件",
  "calendar",
  "日历",
  "terminal",
  "终端",
  "iterm",
  "iterm2",
  "xcode",
  "preview",
  "预览",
  "textedit",
  "文本编辑",
  "calculator",
  "计算器",
  "reminders",
  "提醒事项",
  "messages",
  "信息",
  "photos",
  "照片",
  "maps",
  "地图",
  "clock",
  "时钟",
  "weather",
  "天气",
  "activity monitor",
  "活动监视器",
  "dock",
  "程序坞",
  "spotlight",
  "聚焦",
  "pages",
  "numbers",
  "keynote",
]);

const WINDOWS_NATIVE_EXES = new Set([
  "explorer",
  "notepad",
  "calc",
  "calculator",
  "calculatorapp",
  "applicationframehost",
  "systemsettings",
  "mstsc",
  "taskmgr",
  "cmd",
  "powershell",
  "pwsh",
  "windowsterminal",
  "winword",
  "excel",
  "powerpnt",
  "outlook",
  "onenote",
  "mspaint",
  "snippingtool",
  "mmc",
  "regedit",
  "control",
  "taskbar",
  "shellhost",
  "searchhost",
  "startmenuexperiencehost",
]);

const SAFE_ROLE_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const MAX_APP_FIELD_LEN = 120;

function trimAppField(value: string | undefined): string {
  const cleaned = (value ?? "").trim();
  return cleaned.length > MAX_APP_FIELD_LEN ? cleaned.slice(0, MAX_APP_FIELD_LEN) : cleaned;
}

function stripExe(name: string): string {
  return name.endsWith(".exe") ? name.slice(0, -4) : name;
}

function matchesToken(normalized: string, token: string): boolean {
  if (!normalized || !token) return false;
  if (normalized === token) return true;
  if (token.length <= 3) {
    // Avoid short tokens like "arc" matching arbitrary words such as "search".
    const re = new RegExp(`(?:^|[\\s._-])${token}(?:$|[\\s._-])`, "i");
    return re.test(normalized);
  }
  return normalized.includes(token);
}

export function classifyComputerUseAppKind(
  appName: string | undefined,
  bundleId: string | undefined,
  platform: ComputerUsePlatform,
): ComputerUseAxAppKind {
  const bundle = (bundleId ?? "").trim().toLowerCase();
  const rawName = (appName ?? "").trim().toLowerCase();
  const stem = stripExe(rawName);

  if (bundle && BROWSER_BUNDLE_PREFIXES.some((prefix) => bundle === prefix || bundle.startsWith(`${prefix}.`) || bundle.startsWith(prefix))) {
    return "browser";
  }
  if (BROWSER_NAME_TOKENS.some((token) => matchesToken(stem, token) || matchesToken(rawName, token))) {
    return "browser";
  }

  if (bundle && ELECTRON_BUNDLE_PREFIXES.some((prefix) => bundle === prefix || bundle.startsWith(prefix))) {
    return "electron";
  }
  if (ELECTRON_NAME_TOKENS.some((token) => matchesToken(stem, token) || matchesToken(rawName, token))) {
    return "electron";
  }

  if (platform === "macos") {
    if (bundle.startsWith("com.apple.") || MACOS_NATIVE_NAMES.has(rawName)) {
      return "native";
    }
  } else {
    if (WINDOWS_NATIVE_EXES.has(stem)) {
      return "native";
    }
  }

  return "other";
}

export function isUsableFrame(frame: Rect | null | undefined): boolean {
  return Boolean(frame && Number.isFinite(frame.width) && Number.isFinite(frame.height) && frame.width > 0 && frame.height > 0);
}

export function isUsableUiElement(element: Pick<UiElement, "name" | "frame"> | null | undefined): boolean {
  if (!element) return false;
  return typeof element.name === "string" && element.name.trim().length > 0 && isUsableFrame(element.frame);
}

export function countUsableUiElements(elements: ReadonlyArray<Pick<UiElement, "name" | "frame">>): number {
  let usable = 0;
  for (const el of elements) {
    if (isUsableUiElement(el)) usable += 1;
  }
  return usable;
}

export function sanitizeRoleFilter(role: string | undefined): string | undefined {
  const trimmed = role?.trim();
  if (!trimmed || !SAFE_ROLE_RE.test(trimmed)) return undefined;
  return trimmed;
}

export function classifyAxError(
  error: unknown,
  aborted = false,
): { outcome: ComputerUseAxOutcome; errorCode: string } {
  if (aborted || isAbortError(error)) {
    return { outcome: "cancelled", errorCode: "cancelled" };
  }
  if (error instanceof ComputerUseError) {
    switch (error.code) {
      case "self_target":
        return { outcome: "self_target", errorCode: "self_target" };
      case "permission_required":
      case "input_blocked":
        return { outcome: "permission_denied", errorCode: error.code };
      case "timeout":
        return { outcome: "timeout", errorCode: "timeout" };
      case "not_found":
        return { outcome: "not_found", errorCode: "not_found" };
      case "stale_target":
        return { outcome: "stale", errorCode: "stale_target" };
      default:
        return { outcome: "error", errorCode: error.code || "computer_use_error" };
    }
  }
  return { outcome: "error", errorCode: "unexpected_error" };
}

export type AxTelemetryInput = {
  sessionId?: string | undefined;
  toolCallId?: string | undefined;
  source: ComputerUseAxSource;
  action: ComputerUseAxAction;
  platform: ComputerUsePlatform;
  app?: AppInfo | { name?: string; bundle_id?: string } | string | number | undefined;
  appKindOverride?: ComputerUseAxAppKind | undefined;
  hasRole?: boolean | undefined;
  hasName?: boolean | undefined;
  hasWindowTitle?: boolean | undefined;
  roleFilter?: string | undefined;
  outcome: ComputerUseAxOutcome;
  matchCount?: number | undefined;
  usableCount?: number | undefined;
  visited?: number | undefined;
  truncated?: boolean | undefined;
  durationMs: number;
  errorCode?: string | undefined;
  deliveryMode?: string | undefined;
  contextChars?: number | undefined;
  contextTokens?: number | undefined;
  baselineTokens?: number | undefined;
  imageBytes?: number | undefined;
  captureMs?: number | undefined;
  settleMs?: number | undefined;
};

function resolveAppIdentity(
  app: AxTelemetryInput["app"],
): { appName: string; appBundleId: string } {
  if (app && typeof app === "object") {
    return {
      appName: trimAppField(app.name),
      appBundleId: trimAppField(app.bundle_id),
    };
  }
  if (typeof app === "string") {
    const cleaned = trimAppField(app);
    // Bundle IDs look like reverse-DNS identifiers (e.g. com.google.Chrome)
    if (/^[a-z0-9-]+\.[a-z0-9.-]+$/i.test(cleaned) && !cleaned.toLowerCase().endsWith(".exe")) {
      return { appName: "", appBundleId: cleaned };
    }
    return { appName: cleaned, appBundleId: "" };
  }
  return { appName: "", appBundleId: "" };
}

export function recordAxEvent(input: AxTelemetryInput): void {
  const { appName, appBundleId } = resolveAppIdentity(input.app);
  const appKind = input.appKindOverride ?? classifyComputerUseAppKind(appName, appBundleId, input.platform);
  const roleFilter = sanitizeRoleFilter(input.roleFilter);
  recordComputerUseAxStats({
    sessionId: input.sessionId?.trim() ?? "",
    ...(input.toolCallId?.trim() ? { toolCallId: input.toolCallId.trim() } : {}),
    source: input.source,
    action: input.action,
    platform: input.platform,
    appName,
    appBundleId,
    appKind,
    hasRole: input.hasRole === true,
    hasName: input.hasName === true,
    hasWindowTitle: input.hasWindowTitle === true,
    ...(roleFilter ? { roleFilter } : {}),
    outcome: input.outcome,
    matchCount: Math.max(0, Math.round(input.matchCount ?? 0)),
    usableCount: Math.max(0, Math.round(input.usableCount ?? 0)),
    ...(typeof input.visited === "number" && Number.isFinite(input.visited)
      ? { visited: Math.max(0, Math.round(input.visited)) }
      : {}),
    truncated: input.truncated === true,
    durationMs: Math.max(0, Math.round(input.durationMs)),
    ...(input.errorCode ? { errorCode: input.errorCode.slice(0, 64) } : {}),
    ...(input.deliveryMode ? { deliveryMode: input.deliveryMode.slice(0, 48) } : {}),
    ...(typeof input.contextChars === "number" && Number.isFinite(input.contextChars)
      ? { contextChars: Math.max(0, Math.round(input.contextChars)) }
      : {}),
    ...(typeof input.contextTokens === "number" && Number.isFinite(input.contextTokens)
      ? { contextTokens: Math.max(0, Math.round(input.contextTokens)) }
      : {}),
    ...(typeof input.baselineTokens === "number" && Number.isFinite(input.baselineTokens)
      ? { baselineTokens: Math.max(0, Math.round(input.baselineTokens)) }
      : {}),
    ...(typeof input.imageBytes === "number" && Number.isFinite(input.imageBytes)
      ? { imageBytes: Math.max(0, Math.round(input.imageBytes)) }
      : {}),
    ...(typeof input.captureMs === "number" && Number.isFinite(input.captureMs)
      ? { captureMs: Math.max(0, Math.round(input.captureMs)) }
      : {}),
    ...(typeof input.settleMs === "number" && Number.isFinite(input.settleMs)
      ? { settleMs: Math.max(0, Math.round(input.settleMs)) }
      : {}),
  });
}

export type ContextInflationInput = {
  sessionId?: string | undefined;
  rawAxTables: number;
  keptAxTables: number;
  foldedAxTables: number;
  rawAxChars: number;
  wireAxChars: number;
  rawAxTokens: number;
  wireAxTokens: number;
  savedAxTokens: number;
  totalWireTokens: number;
  axSharePct: number;
};

export function recordContextInflationEvent(input: ContextInflationInput): void {
  if (input.rawAxTables <= 0 && input.rawAxTokens <= 0) return;
  const axSharePct = Math.round(Math.max(0, input.axSharePct) * 1000) / 1000;
  recordComputerUseContextStats({
    sessionId: input.sessionId?.trim() ?? "",
    rawAxTables: Math.max(0, Math.round(input.rawAxTables)),
    keptAxTables: Math.max(0, Math.round(input.keptAxTables)),
    foldedAxTables: Math.max(0, Math.round(input.foldedAxTables)),
    rawAxChars: Math.max(0, Math.round(input.rawAxChars)),
    wireAxChars: Math.max(0, Math.round(input.wireAxChars)),
    rawAxTokens: Math.max(0, Math.round(input.rawAxTokens)),
    wireAxTokens: Math.max(0, Math.round(input.wireAxTokens)),
    savedAxTokens: Math.max(0, Math.round(input.savedAxTokens)),
    totalWireTokens: Math.max(0, Math.round(input.totalWireTokens)),
    axSharePct,
  });
  agentLogInfo("computer_use.context_inflation", {
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    rawAxTables: input.rawAxTables,
    keptAxTables: input.keptAxTables,
    foldedAxTables: input.foldedAxTables,
    rawAxTokens: input.rawAxTokens,
    wireAxTokens: input.wireAxTokens,
    savedAxTokens: input.savedAxTokens,
    totalWireTokens: input.totalWireTokens,
    axSharePct,
  });
}
