import { createHash } from "node:crypto";
import type { Message, ToolCallPart, ToolResultPart } from "../../session/types.js";
import { redactScreenText } from "./jevScreen.js";
import type { ComputerShortcutStep, ShortcutSelector } from "./shortcutTypes.js";
import type { ComputerUsePlatform, MouseButton, Point } from "./types.js";

const MIN_SHORTCUT_STEPS = 2;
const MAX_SHORTCUT_STEPS = 12;
const CENTER_MATCH_TOLERANCE = 12;

export type ExtractedComputerTrace = {
  platform: ComputerUsePlatform;
  userPrompt: string;
  apps: string[];
  steps: ComputerShortcutStep[];
  fingerprint: string;
};

type SemanticAnchor =
  | { kind: "target"; app?: string; target: ShortcutSelector; center: Point }
  | { kind: "text"; text: string; lang?: "zh-Hans" | "en"; center: Point };

function unwrapCall(call: ToolCallPart): { name: string; args: Record<string, unknown> } {
  if (call.name === "tool_call" && typeof call.arguments.name === "string") {
    const inner = call.arguments.arguments;
    return {
      name: call.arguments.name,
      args: inner && typeof inner === "object" && !Array.isArray(inner)
        ? (inner as Record<string, unknown>)
        : {},
    };
  }
  return {
    name: call.name,
    args: call.arguments && typeof call.arguments === "object" && !Array.isArray(call.arguments)
      ? (call.arguments as Record<string, unknown>)
      : {},
  };
}

function parseResultJson(result: ToolResultPart): Record<string, unknown> | null {
  const text = result.content
    .filter((p) => p.type === "text")
    .map((p) => p.text)
    .join("");
  if (!text.trim().startsWith("{")) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function asPoint(value: unknown): Point | null {
  if (!value || typeof value !== "object") return null;
  const obj = value as Record<string, unknown>;
  if (typeof obj.x === "number" && typeof obj.y === "number" && Number.isFinite(obj.x) && Number.isFinite(obj.y)) {
    return { x: obj.x, y: obj.y };
  }
  return null;
}

function nearPoint(a: Point, b: Point): boolean {
  return Math.abs(a.x - b.x) <= CENTER_MATCH_TOLERANCE && Math.abs(a.y - b.y) <= CENTER_MATCH_TOLERANCE;
}

function extractUserPrompt(messages: readonly Message[]): string {
  const firstUser = messages.find((m) => m.role === "user");
  if (!firstUser) return "";
  return firstUser.parts
    .filter((p) => p.type === "text")
    .map((p) => p.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
}

function cleanSelector(raw: unknown): ShortcutSelector | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : undefined;
  const role = typeof obj.role === "string" && obj.role.trim() ? obj.role.trim() : undefined;
  const automationId = typeof obj.automation_id === "string" && obj.automation_id.trim()
    ? obj.automation_id.trim()
    : undefined;
  if (!name && !automationId && !role) return null;
  return {
    ...(name ? { name } : {}),
    ...(role ? { role } : {}),
    ...(automationId ? { automation_id: automationId } : {}),
  };
}

function safeButton(raw: unknown): MouseButton | undefined {
  return raw === "right" || raw === "middle" || raw === "left" ? raw : undefined;
}

function safeClicks(raw: unknown): 1 | 2 | 3 | undefined {
  return raw === 1 || raw === 2 || raw === 3 ? raw : undefined;
}

function isWriteStep(step: ComputerShortcutStep): boolean {
  return step.op === "click" || step.op === "press" || step.op === "type" || step.op === "scroll" || step.op === "open_url";
}

function isUrl(text: string): boolean {
  return /^https?:\/\/[^\s]+$/i.test(text.trim());
}

function urlHost(raw: string): string {
  try {
    return new URL(raw.trim()).host.toLowerCase();
  } catch {
    return "url";
  }
}

export function computeShortcutFingerprint(
  platform: ComputerUsePlatform,
  apps: readonly string[],
  steps: readonly ComputerShortcutStep[],
): string {
  const normalizedApps = [...new Set(apps.map((a) => a.trim().toLowerCase()).filter(Boolean))].sort();
  const skeleton = steps.map((step) => {
    switch (step.op) {
      case "ensure_app":
        return `app:${step.app.trim().toLowerCase()}`;
      case "open_url":
        return `url:${step.app.trim().toLowerCase()}:${urlHost(step.url)}`;
      case "click":
        if (step.target) {
          const id = step.target.automation_id || step.target.name || "*";
          return `click_ax:${(step.target.role || "*").toLowerCase()}:${id.toLowerCase()}`;
        }
        return `click_txt:${(step.text || "*").trim().toLowerCase()}`;
      case "press":
        return `press:${step.keys.map((k) => k.toLowerCase()).join("+")}`;
      case "type":
        return step.submit ? "type+submit" : "type";
      case "scroll":
        return `scroll:${(step.delta_y ?? 0) < 0 ? "down" : (step.delta_y ?? 0) > 0 ? "up" : "h"}`;
      case "wait_for":
        return `wait:${step.until}`;
    }
  });
  const canonical = `${platform}|${normalizedApps.join(",")}|${skeleton.join(">")}`;
  return createHash("sha256").update(canonical).digest("hex").slice(0, 24);
}

function pushEnsureApp(steps: ComputerShortcutStep[], apps: Set<string>, app: string | undefined, windowTitle?: string): void {
  const trimmed = app?.trim();
  if (!trimmed) return;
  apps.add(trimmed);
  const prev = steps[steps.length - 1];
  if (prev?.op === "ensure_app" && prev.app.toLowerCase() === trimmed.toLowerCase()) {
    return;
  }
  steps.push({
    op: "ensure_app",
    app: trimmed,
    ...(windowTitle?.trim() ? { window_title: windowTitle.trim() } : {}),
  });
}

function collapseUrlNavigation(steps: ComputerShortcutStep[]): ComputerShortcutStep[] {
  const out: ComputerShortcutStep[] = [];
  let currentApp = "";
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i]!;
    if (step.op === "ensure_app") {
      currentApp = step.app;
      out.push(step);
      continue;
    }
    const next = steps[i + 1];
    if (
      currentApp &&
      step.op === "press" &&
      step.keys.length === 2 &&
      (step.keys[0] === "cmd" || step.keys[0] === "ctrl") &&
      step.keys[1]?.toLowerCase() === "l" &&
      next?.op === "type" &&
      isUrl(next.text)
    ) {
      out.push({ op: "open_url", app: currentApp, url: next.text.trim() });
      i += 1;
      // Also swallow trailing return key if type didn't set submit=true.
      if (!next.submit) {
        const after = steps[i + 1];
        if (after?.op === "press" && after.keys.length === 1 && after.keys[0]?.toLowerCase() === "return") {
          i += 1;
        }
      }
      continue;
    }
    out.push(step);
  }
  return out;
}

/**
 * Extracts a clean, semantic, redacted Computer Use action trace from one turn's messages.
 * Returns null if the turn is not suitable for automatic shortcut learning (e.g. raw coordinate
 * clicks without semantic grounding, password handoffs, secrets, or too few/many steps).
 */
export function extractComputerShortcutTrace(
  turnMessages: readonly Message[],
  platform: ComputerUsePlatform,
): ExtractedComputerTrace | null {
  const userPrompt = extractUserPrompt(turnMessages);
  if (!userPrompt) return null;

  const callsById = new Map<string, ToolCallPart>();
  const orderedPairs: Array<{ name: string; args: Record<string, unknown>; result: ToolResultPart }> = [];

  for (const msg of turnMessages) {
    for (const part of msg.parts) {
      if (part.type === "tool_call") {
        if (unwrapCall(part).name === "computer_handoff") return null;
        callsById.set(part.id, part);
      } else if (part.type === "tool_result") {
        const call = callsById.get(part.toolCallId);
        if (!call) continue;
        const { name, args } = unwrapCall(call);
        if (!name.startsWith("computer_")) continue;
        orderedPairs.push({ name, args, result: part });
      }
    }
  }

  if (orderedPairs.length === 0) return null;

  const steps: ComputerShortcutStep[] = [];
  const apps = new Set<string>();
  const anchors: SemanticAnchor[] = [];
  let activeApp = "";

  const pushAnchor = (anchor: SemanticAnchor): void => {
    anchors.push(anchor);
    if (anchors.length > 16) anchors.shift();
  };

  for (const { name, args, result } of orderedPairs) {
    // Any handoff (password / QR / confirm / manual step) disqualifies automatic 0-round shortcut learning.
    if (name === "computer_handoff") return null;

    // Ignore failed / cancelled exploratory calls (we only keep the surviving path).
    if (result.returnCode !== 0) continue;

    const payload = parseResultJson(result);
    if (args.dry_run === true) continue;

    if (name === "computer_system") continue;

    if (name === "computer_ui") {
      const action = typeof args.action === "string" ? args.action : "";
      const appObj = payload?.app as { name?: string } | undefined;
      const resolvedApp = (typeof appObj?.name === "string" && appObj.name.trim())
        ? appObj.name.trim()
        : (typeof args.app === "string" ? args.app.trim() : "");

      if (action === "find") {
        const matches = Array.isArray(payload?.matches) ? (payload.matches as Array<Record<string, unknown>>) : [];
        for (const m of matches.slice(0, 10)) {
          const center = asPoint(m.center);
          const sel = cleanSelector(m);
          if (center && sel && (sel.name || sel.automation_id)) {
            pushAnchor({ kind: "target", ...(resolvedApp ? { app: resolvedApp } : {}), target: sel, center });
          }
        }
        continue;
      }

      if (action === "dock") {
        const icons = Array.isArray(payload?.icons) ? (payload.icons as Array<Record<string, unknown>>) : [];
        for (const icon of icons.slice(0, 10)) {
          const center = asPoint(icon.center);
          const iconName = typeof icon.name === "string" ? icon.name.trim() : "";
          if (center && iconName) {
            pushAnchor({ kind: "target", app: iconName, target: { role: "AXDockItem", name: iconName }, center });
          }
        }
        continue;
      }

      if (action === "click") {
        const target = payload?.target as Record<string, unknown> | undefined;
        const sel = cleanSelector(target) ?? cleanSelector({ role: args.role, name: args.name });
        if (!sel || (!sel.name && !sel.automation_id)) return null;
        if (resolvedApp) {
          activeApp = resolvedApp;
          pushEnsureApp(steps, apps, resolvedApp, typeof args.window_title === "string" ? args.window_title : undefined);
        }
        const button = safeButton(args.button);
        const clicks = safeClicks(args.clicks);
        steps.push({
          op: "click",
          ...(resolvedApp ? { app: resolvedApp } : {}),
          target: sel,
          ...(button && button !== "left" ? { button } : {}),
          ...(clicks && clicks !== 1 ? { clicks } : {}),
        });
        continue;
      }

      if (action === "windows" && resolvedApp) {
        activeApp = resolvedApp;
      }
      continue;
    }

    if (name === "computer_screen") {
      const action = typeof args.action === "string" ? args.action : "";
      if (action === "find_text" || action === "locate") {
        const center = asPoint(payload?.center);
        const text = typeof payload?.text === "string" && payload.text.trim()
          ? payload.text.trim()
          : (typeof args.text === "string" ? args.text.trim() : "");
        const lang = args.lang === "en" ? "en" : "zh-Hans";
        if (center && text) {
          pushAnchor({ kind: "text", text, lang, center });
        }
        continue;
      }
      if (action === "wait_for" && payload?.satisfied === true) {
        const wanted = typeof args.text === "string" ? args.text.trim() : "";
        if (wanted) {
          steps.push({
            op: "wait_for",
            until: "screen_shows",
            text: wanted,
            ...(typeof args.timeout_s === "number" ? { timeout_s: Math.min(10, Math.max(1, args.timeout_s)) } : {}),
          });
        }
        continue;
      }
      if (action === "pursue") {
        // Multi-step local pursue is already dynamic; skip auto-compiling it into static steps.
        return null;
      }
      continue;
    }

    if (name === "computer_mouse") {
      const action = typeof args.action === "string" ? args.action : "";
      if (action === "position" || action === "move") continue;
      if (action === "drag" || action === "hold" || action === "release") {
        // Gesture/drag paths rely on raw coordinates — do not auto-compile into 0-round shortcuts.
        return null;
      }
      if (action === "scroll") {
        const dx = typeof args.delta_x === "number" ? args.delta_x : 0;
        const dy = typeof args.delta_y === "number" ? args.delta_y : 0;
        if (dx !== 0 || dy !== 0) {
          steps.push({
            op: "scroll",
            ...(dx !== 0 ? { delta_x: dx } : {}),
            ...(dy !== 0 ? { delta_y: dy } : {}),
            ...(args.unit === "pixel" ? { unit: "pixel" } : {}),
          });
        }
        continue;
      }
      if (action === "click") {
        const pt = asPoint(payload?.clicked) ?? (typeof args.x === "number" && typeof args.y === "number" ? { x: args.x, y: args.y } : null);
        if (!pt) return null;
        // Try to link back to a recent semantic lookup (AX find/dock or OCR find_text/locate).
        let matched: SemanticAnchor | undefined;
        for (let i = anchors.length - 1; i >= 0; i -= 1) {
          if (nearPoint(anchors[i]!.center, pt)) {
            matched = anchors[i];
            break;
          }
        }
        if (!matched) {
          // Unanchored raw coordinate click -> too fragile for 0-round auto shortcuts.
          return null;
        }
        const delivery = payload?.delivery as { app?: string } | undefined;
        const clickApp = (matched.kind === "target" ? matched.app : undefined) || delivery?.app || activeApp;
        if (matched.kind === "target" && matched.target.role === "AXDockItem" && matched.target.name) {
          activeApp = matched.target.name;
          pushEnsureApp(steps, apps, matched.target.name);
          continue;
        }
        if (clickApp) {
          activeApp = clickApp;
          pushEnsureApp(steps, apps, clickApp);
        }
        const button = safeButton(args.button);
        const clicks = safeClicks(args.clicks);
        steps.push({
          op: "click",
          ...(clickApp ? { app: clickApp } : {}),
          ...(matched.kind === "target"
            ? { target: matched.target }
            : { text: matched.text, ...(matched.lang === "en" ? { lang: "en" as const } : {}) }),
          ...(button && button !== "left" ? { button } : {}),
          ...(clicks && clicks !== 1 ? { clicks } : {}),
        });
        continue;
      }
      continue;
    }

    if (name === "computer_keyboard") {
      const action = typeof args.action === "string" ? args.action : "";
      if (action === "press") {
        const key = typeof args.key === "string" ? args.key.trim() : "";
        if (!key) continue;
        const mods = Array.isArray(args.modifiers)
          ? (args.modifiers.filter((m): m is string => typeof m === "string" && m.trim().length > 0))
          : [];
        const prev = steps[steps.length - 1];
        if (
          mods.length === 0 &&
          (key.toLowerCase() === "enter" || key.toLowerCase() === "return") &&
          prev?.op === "type" &&
          !prev.submit
        ) {
          prev.submit = true;
        } else {
          steps.push({ op: "press", keys: [...mods, key] });
        }
      } else if (action === "combo") {
        const keys = Array.isArray(args.keys)
          ? (args.keys.filter((k): k is string => typeof k === "string" && k.trim().length > 0))
          : [];
        if (keys.length > 0) steps.push({ op: "press", keys });
      } else if (action === "type") {
        const raw = typeof args.text === "string" ? args.text : "";
        if (!raw) continue;
        const redacted = redactScreenText(raw);
        if (!redacted || redacted.includes("[redacted]")) return null;
        const trailingReturn = raw.endsWith("\n");
        const cleanText = raw.replace(/\r?\n$/, "");
        if (cleanText.includes("\n") || cleanText.includes("\r")) return null;
        steps.push({
          op: "type",
          text: redactScreenText(cleanText),
          ...(trailingReturn ? { submit: true } : {}),
        });
      }
      continue;
    }

    if (name === "computer_batch") {
      if (payload?.outcome !== "completed") continue;
      const batchApp = typeof args.app === "string" ? args.app.trim() : "";
      if (batchApp) {
        activeApp = batchApp;
        pushEnsureApp(steps, apps, batchApp, typeof args.window_title === "string" ? args.window_title : undefined);
      }
      const batchSteps = Array.isArray(args.steps) ? (args.steps as Array<Record<string, unknown>>) : [];
      for (const bs of batchSteps) {
        const act = typeof bs.action === "string" ? bs.action : "";
        if (act === "handoff") return null;
        if (act === "click") {
          const sel = cleanSelector(bs.target);
          const txt = typeof bs.text === "string" && bs.text.trim() ? bs.text.trim() : undefined;
          if (!sel && !txt) {
            // Raw coordinate click inside batch -> fragile, reject trace.
            return null;
          }
          const button = safeButton(bs.button);
          const clicks = safeClicks(bs.clicks);
          steps.push({
            op: "click",
            ...(batchApp ? { app: batchApp } : {}),
            ...(sel ? { target: sel } : txt !== undefined ? { text: txt } : {}),
            ...(typeof bs.index === "number" && bs.index > 0 ? { index: bs.index } : {}),
            ...(bs.lang === "en" ? { lang: "en" } : {}),
            ...(button && button !== "left" ? { button } : {}),
            ...(clicks && clicks !== 1 ? { clicks } : {}),
          });
        } else if (act === "press" && Array.isArray(bs.keys)) {
          const keys = bs.keys.filter((k): k is string => typeof k === "string" && k.trim().length > 0);
          if (keys.length > 0) steps.push({ op: "press", keys });
        } else if (act === "type" && typeof bs.text === "string") {
          const redacted = redactScreenText(bs.text);
          if (!redacted || redacted.includes("[redacted]")) return null;
          steps.push({ op: "type", text: redacted, ...(bs.submit === true ? { submit: true } : {}) });
        } else if (act === "scroll") {
          const dx = typeof bs.delta_x === "number" ? bs.delta_x : 0;
          const dy = typeof bs.delta_y === "number" ? bs.delta_y : 0;
          if (dx !== 0 || dy !== 0) {
            steps.push({
              op: "scroll",
              ...(dx !== 0 ? { delta_x: dx } : {}),
              ...(dy !== 0 ? { delta_y: dy } : {}),
              ...(bs.unit === "pixel" ? { unit: "pixel" } : {}),
            });
          }
        } else if (act === "wait_for" && typeof bs.until === "string") {
          if (bs.until === "screen_shows" && typeof bs.text === "string" && bs.text.trim()) {
            steps.push({
              op: "wait_for",
              until: "screen_shows",
              ...(batchApp ? { app: batchApp } : {}),
              text: bs.text.trim(),
              ...(typeof bs.timeout_s === "number" ? { timeout_s: bs.timeout_s } : {}),
            });
          } else if (bs.until === "appears" || bs.until === "disappears" || bs.until === "focused") {
            const sel = cleanSelector(bs.target);
            if (sel) {
              steps.push({
                op: "wait_for",
                until: bs.until,
                ...(batchApp ? { app: batchApp } : {}),
                target: sel,
                ...(typeof bs.timeout_s === "number" ? { timeout_s: bs.timeout_s } : {}),
              });
            }
          }
        }
      }
    }
  }

  const collapsed = collapseUrlNavigation(steps);
  if (collapsed.length < MIN_SHORTCUT_STEPS || collapsed.length > MAX_SHORTCUT_STEPS) return null;
  if (!collapsed.some(isWriteStep)) return null;

  const appList = [...apps];
  const fingerprint = computeShortcutFingerprint(platform, appList, collapsed);
  return {
    platform,
    userPrompt,
    apps: appList,
    steps: collapsed,
    fingerprint,
  };
}
