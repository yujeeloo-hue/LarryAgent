import { setTimeout as delay } from "node:timers/promises";
import type { ToolExecuteContext } from "../types.js";
import { captureCheckpointObservation, type CapturedObservation } from "./captureObservation.js";
import type { HandoffResult } from "./handoff.js";
import { round1 } from "./motion.js";
import { screenShowsOnce, type ScreenShows } from "./screenWatch.js";
import type { CallOptions, ComputerUseService } from "./service.js";
import { recordShortcutOutcome } from "./shortcutStore.js";
import type {
  ComputerShortcutRecord,
  ComputerShortcutStep,
  ComputerShortcutVerify,
  ShortcutSelector,
} from "./shortcutTypes.js";
import type { Point, Rect, UiElement, WindowSummary } from "./types.js";

const STEP_SETTLE_MS = 180;
const APP_LAUNCH_WAIT_MS = 350;
const APP_LAUNCH_MAX_POLLS = 10;
const AX_POLL_MS = 200;
const OCR_POLL_MS = 500;
const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g;
const UNRESOLVED_PLACEHOLDER_RE = /\{\{\s*[a-zA-Z_][a-zA-Z0-9_]*\s*\}\}/;

export type ComputerShortcutRunResult =
  | {
      ok: true;
      shortcutId: string;
      title: string;
      params: Record<string, string>;
      completedSteps: string[];
      durationMs: number;
      observation: CapturedObservation;
    }
  | {
      ok: false;
      shortcutId: string;
      title: string;
      params: Record<string, string>;
      completedSteps: string[];
      failedStep: string;
      error: string;
      cancelled?: boolean;
      staleDemoted?: boolean;
      durationMs: number;
      observation: CapturedObservation;
    };

export function interpolateTemplate(text: string, params: Readonly<Record<string, string>>): string {
  const replaced = text.replace(PLACEHOLDER_RE, (_m, key: string) => {
    const val = params[key];
    if (val === undefined) {
      throw new Error(`Missing required shortcut parameter "${key}".`);
    }
    return val;
  });
  if (UNRESOLVED_PLACEHOLDER_RE.test(replaced)) {
    throw new Error("Unresolved placeholder remained in shortcut template.");
  }
  return replaced;
}

function resolveSelector(
  sel: ShortcutSelector | undefined,
  params: Readonly<Record<string, string>>,
): ShortcutSelector | undefined {
  if (!sel) return undefined;
  return {
    ...(sel.name ? { name: interpolateTemplate(sel.name, params) } : {}),
    ...(sel.role ? { role: sel.role } : {}),
    ...(sel.automation_id ? { automation_id: interpolateTemplate(sel.automation_id, params) } : {}),
  };
}

function summarizeStep(step: ComputerShortcutStep, params: Readonly<Record<string, string>>): string {
  try {
    switch (step.op) {
      case "ensure_app":
        return `ensure_app(${step.app})`;
      case "open_url":
        return `open_url(${step.app}, ${interpolateTemplate(step.url, params)})`;
      case "click":
        return step.target
          ? `click(${step.target.role ?? "*"}${step.target.name ? ` "${interpolateTemplate(step.target.name, params)}"` : ""})`
          : `click(text="${interpolateTemplate(step.text ?? "", params)}")`;
      case "press":
        return `press(${step.keys.join("+")})`;
      case "type":
        return `type(${step.submit ? "submit" : "text"})`;
      case "scroll":
        return `scroll(${step.delta_x ?? 0}, ${step.delta_y ?? 0})`;
      case "wait_for":
        return `wait_for(${step.until})`;
    }
  } catch {
    return step.op;
  }
}

function matchesSelector(target: ShortcutSelector, actual: { role: string; name: string; automation_id?: string }): boolean {
  return (!target.role || actual.role.toLowerCase() === target.role.toLowerCase()) &&
    (!target.name || actual.name.trim().toLowerCase() === target.name.trim().toLowerCase()) &&
    (!target.automation_id || actual.automation_id === target.automation_id);
}

async function ensureAppFrontmost(
  svc: ComputerUseService,
  app: string,
  windowTitle: string | undefined,
  options: CallOptions,
): Promise<{ pid: number; frame?: Rect }> {
  const tryFocusExisting = async (): Promise<{ pid: number; frame?: Rect } | null> => {
    try {
      const info = await svc.uiWindows(app);
      const appInfo = info.app as { pid: number };
      const wins = (info.windows as WindowSummary[] | undefined) ?? [];
      const target = (windowTitle
        ? wins.find((w) => w.title.toLowerCase().includes(windowTitle.toLowerCase()) && w.width > 0 && w.height > 0)
        : undefined) ?? wins.find((w) => w.width > 0 && w.height > 0);
      if (!target) return null;
      const frame: Rect = { x: target.x, y: target.y, width: target.width, height: target.height };
      if (info.frontmost !== true || target.active !== true) {
        await svc.mouseClick(
          {
            x: round1(target.x + Math.min(80, target.width / 2)),
            y: round1(target.y + Math.min(18, target.height / 2)),
            button: "left",
            clicks: 1,
            holdS: 0.04,
          },
          options,
        );
        await delay(STEP_SETTLE_MS, undefined, options);
      }
      return { pid: appInfo.pid, frame };
    } catch {
      return null;
    }
  };

  const existing = await tryFocusExisting();
  if (existing) return existing;

  // Try launching/activating via Dock / Windows taskbar.
  const dock = await svc.uiDock(app);
  const icons = (dock.icons as UiElement[] | undefined) ?? [];
  const icon = icons[0];
  if (!icon?.center) {
    throw new Error(`App "${app}" is not running and was not found in the Dock/taskbar.`);
  }
  await svc.mouseClick(
    { x: icon.center.x, y: icon.center.y, button: "left", clicks: 1, holdS: 0.05 },
    options,
  );
  for (let i = 0; i < APP_LAUNCH_MAX_POLLS; i += 1) {
    await delay(APP_LAUNCH_WAIT_MS, undefined, options);
    const launched = await tryFocusExisting();
    if (launched) return launched;
  }
  throw new Error(`Timed out waiting for "${app}" window after launching from Dock/taskbar.`);
}

async function runWaitCondition(
  svc: ComputerUseService,
  cond: ComputerShortcutVerify,
  activeApp: string | undefined,
  activeFrame: Rect | undefined,
  params: Readonly<Record<string, string>>,
  options: CallOptions,
): Promise<void> {
  const timeoutMs = Math.round(Math.min(10, Math.max(0.5, cond.timeout_s ?? 4)) * 1000);
  const deadline = performance.now() + timeoutMs;
  const app = cond.app || activeApp;

  if (cond.until === "screen_shows") {
    const wanted = interpolateTemplate(cond.text ?? "", params);
    let previous: ScreenShows | null = null;
    while (true) {
      const area = (app ? (await svc.frontWindow(app, options.signal))?.frame : undefined) ?? activeFrame;
      previous = await screenShowsOnce(svc.ocrScreen.bind(svc), wanted, area, options, previous);
      if (previous.status === "yes") return;
      if (previous.status === "not_checkable") {
        throw new Error(`Screen text cannot check "${wanted}".`);
      }
      if (performance.now() >= deadline) {
        throw new Error(`Timed out waiting for screen to show "${wanted}".`);
      }
      await delay(OCR_POLL_MS, undefined, options);
    }
  }

  const target = resolveSelector(cond.target, params);
  if (!target || !app) {
    throw new Error(`wait_for(${cond.until}) requires an active app and target selector.`);
  }
  const pid = (await svc.findApp(app)).pid;
  while (true) {
    if (cond.until === "focused") {
      const state = await svc.batchDesktopState(pid, undefined, options.signal);
      if (state.focused && matchesSelector(target, state.focused)) return;
    } else {
      const found = await svc.uiFindDetailed({
        app: pid,
        role: target.role,
        name: target.name,
        timeoutS: 1,
      });
      const hits = found.outcome.matches.filter((m) => matchesSelector(target, m));
      if (cond.until === "appears" ? hits.length > 0 : hits.length === 0 && !found.truncated) {
        return;
      }
    }
    if (performance.now() >= deadline) {
      throw new Error(`Timed out waiting for element (${cond.until}).`);
    }
    await delay(AX_POLL_MS, undefined, options);
  }
}

export async function runComputerShortcut(input: {
  shortcut: ComputerShortcutRecord;
  params: Record<string, string>;
  service: ComputerUseService;
  context: ToolExecuteContext;
  detectTakeover: () => Promise<HandoffResult | null>;
  emitProgress?: (text: string) => void;
  persistOutcome?: boolean;
}): Promise<ComputerShortcutRunResult> {
  const { shortcut, params, service: svc, context, detectTakeover, emitProgress } = input;
  const startedAt = performance.now();
  const options: CallOptions = {
    ...(context.signal ? { signal: context.signal } : {}),
    ...(context.sessionId ? { sessionId: context.sessionId } : {}),
    avoidOcclusion: true,
  };

  const completedSteps: string[] = [];
  let activeApp: string | undefined;
  let activePid: number | undefined;
  let activeFrame: Rect | undefined;
  let failedStep = "";

  const guardTakeover = async (): Promise<void> => {
    if (context.signal?.aborted) {
      const err = new Error("Cancelled");
      err.name = "AbortError";
      throw err;
    }
    const paused = await detectTakeover();
    if (!paused) return;
    const err = new Error(
      paused.outcome === "stopped"
        ? "User took over the pointer and chose Stop task."
        : "User took over the pointer; handing control back to the agent.",
    );
    err.name = paused.outcome === "stopped" || paused.outcome === "cancelled" ? "AbortError" : "TakeoverError";
    throw err;
  };

  try {
    for (let i = 0; i < shortcut.steps.length; i += 1) {
      const step = shortcut.steps[i]!;
      const label = summarizeStep(step, params);
      failedStep = `step ${i + 1}: ${label}`;
      emitProgress?.(`Shortcut "${shortcut.title}" (${i + 1}/${shortcut.steps.length})…`);
      await guardTakeover();

      if (step.op === "ensure_app") {
        const res = await ensureAppFrontmost(svc, step.app, step.window_title, options);
        activeApp = step.app;
        activePid = res.pid;
        activeFrame = res.frame;
      } else if (step.op === "open_url") {
        const res = await ensureAppFrontmost(svc, step.app, undefined, options);
        activeApp = step.app;
        activePid = res.pid;
        activeFrame = res.frame;
        const url = interpolateTemplate(step.url, params);
        await svc.keyCombo({ keys: ["cmd", "l"] }, options);
        await delay(120, undefined, options);
        await svc.typeText({ text: url, intervalMs: 0, jitterMs: 0, holdMs: 4 }, options);
        const beforeSeq = await svc.frameSeq(activeFrame, options.signal);
        await svc.keyCombo({ keys: ["return"] }, options);
        await svc.waitScreenChange(
          { ...(beforeSeq > 0 ? { afterSeq: beforeSeq } : {}), ...(activeFrame ? { region: activeFrame } : {}), timeoutMs: STEP_SETTLE_MS, minSettleMs: 30, fallbackDelayMs: STEP_SETTLE_MS },
          options,
        );
      } else if (step.op === "click") {
        const clickApp = step.app || activeApp;
        const beforeSeq = await svc.frameSeq(activeFrame, options.signal);
        if (step.target) {
          if (!clickApp) throw new Error("AX target click requires an active app.");
          const target = resolveSelector(step.target, params)!;
          const found = await svc.uiFindDetailed({
            app: clickApp,
            role: target.role,
            name: target.name,
            timeoutS: 3,
          });
          activeApp = found.app.name || clickApp;
          activePid = found.app.pid;
          const matched = found.outcome.matches.filter((m) =>
            (!target.automation_id || m.automation_id === target.automation_id) && Boolean(m.center));
          const picked = matched[step.index ?? 0];
          if (!picked?.center) {
            throw new Error(`Could not locate AX element (${target.role ?? "*"} ${target.name ?? ""}) in ${clickApp}.`);
          }
          if (picked.enabled === false) {
            throw new Error(`Matched AX element (${target.name ?? target.role ?? ""}) is disabled.`);
          }
          let actedNatively = false;
          if (found.tableId && typeof picked.ref_id === "number") {
            try {
              await svc.uiActRef(
                {
                  tableId: found.tableId,
                  id: picked.ref_id,
                  action: "press",
                  button: step.button ?? "left",
                  clicks: step.clicks ?? 1,
                },
                options,
              );
              actedNatively = true;
            } catch (error) {
              if (options.signal?.aborted) throw error;
            }
          }
          if (!actedNatively) {
            await svc.mouseClick(
              {
                x: picked.center.x,
                y: picked.center.y,
                button: step.button ?? "left",
                clicks: step.clicks ?? 1,
                holdS: 0.05,
              },
              options,
            );
          }
        } else if (step.text) {
          const wantedText = interpolateTemplate(step.text, params);
          const area = (clickApp ? (await svc.frontWindow(clickApp, options.signal))?.frame : undefined) ?? activeFrame;
          const found = await svc.findText(
            {
              text: wantedText,
              index: step.index ?? 0,
              lang: step.lang ?? "zh-Hans",
              ...(area ? { region: area } : {}),
            },
            options,
          );
          const center = found.center as Point | undefined;
          if (!center) {
            throw new Error(`Could not locate visible text "${wantedText}".`);
          }
          await svc.mouseClick(
            {
              x: center.x,
              y: center.y,
              button: step.button ?? "left",
              clicks: step.clicks ?? 1,
              holdS: 0.05,
            },
            options,
          );
        } else {
          throw new Error("Shortcut click step has neither AX target nor OCR text.");
        }
        await svc.waitScreenChange(
          { ...(beforeSeq > 0 ? { afterSeq: beforeSeq } : {}), ...(activeFrame ? { region: activeFrame } : {}), timeoutMs: STEP_SETTLE_MS, minSettleMs: 30, fallbackDelayMs: STEP_SETTLE_MS },
          options,
        );
      } else if (step.op === "press") {
        const beforeSeq = await svc.frameSeq(activeFrame, options.signal);
        await svc.keyCombo({ keys: step.keys }, options);
        await svc.waitScreenChange(
          { ...(beforeSeq > 0 ? { afterSeq: beforeSeq } : {}), ...(activeFrame ? { region: activeFrame } : {}), timeoutMs: STEP_SETTLE_MS, minSettleMs: 30, fallbackDelayMs: STEP_SETTLE_MS },
          options,
        );
      } else if (step.op === "type") {
        if (activePid !== undefined) {
          const state = await svc.batchDesktopState(activePid, undefined, options.signal).catch(() => null);
          if (state?.focused?.protected) {
            throw new Error("Refusing to type into a protected password field during shortcut execution.");
          }
        }
        const beforeSeq = await svc.frameSeq(activeFrame, options.signal);
        const text = interpolateTemplate(step.text, params);
        await svc.typeText({ text, intervalMs: 20, jitterMs: 5 }, options);
        if (step.submit) {
          await svc.keyCombo({ keys: ["return"] }, options);
        }
        await svc.waitScreenChange(
          { ...(beforeSeq > 0 ? { afterSeq: beforeSeq } : {}), ...(activeFrame ? { region: activeFrame } : {}), timeoutMs: STEP_SETTLE_MS, minSettleMs: 30, fallbackDelayMs: STEP_SETTLE_MS },
          options,
        );
      } else if (step.op === "scroll") {
        const frame = (activeApp ? (await svc.frontWindow(activeApp, options.signal))?.frame : undefined) ?? activeFrame;
        const beforeSeq = await svc.frameSeq(frame, options.signal);
        if (frame) {
          await svc.mouseMove(
            { x: round1(frame.x + frame.width / 2), y: round1(frame.y + frame.height / 2) },
            options,
          );
        }
        await svc.mouseScroll(
          { dx: step.delta_x ?? 0, dy: step.delta_y ?? 0, unit: step.unit ?? "line" },
          options,
        );
        await svc.waitScreenChange(
          { ...(beforeSeq > 0 ? { afterSeq: beforeSeq } : {}), ...(frame ? { region: frame } : {}), timeoutMs: STEP_SETTLE_MS, minSettleMs: 30, fallbackDelayMs: STEP_SETTLE_MS },
          options,
        );
      } else if (step.op === "wait_for") {
        await runWaitCondition(svc, step, activeApp, activeFrame, params, options);
      }

      completedSteps.push(label);
    }

    if (shortcut.verify) {
      failedStep = `verify: ${shortcut.verify.until}`;
      emitProgress?.(`Verifying shortcut "${shortcut.title}"…`);
      await runWaitCondition(svc, shortcut.verify, activeApp, activeFrame, params, options);
    }

    // Capture a fresh final window observation (skipping protected fields).
    let observation: CapturedObservation = { screenshot: { status: "omitted", reason: "unavailable" } };
    const front = (activeApp ? await svc.frontWindow(activeApp, options.signal) : null)
      ?? (await svc.frontWindow(undefined, options.signal));
    const state = front ? await svc.batchDesktopState(front.pid, undefined, options.signal).catch(() => null) : null;
    if (state?.focused?.protected || front?.pid === process.pid) {
      observation = { screenshot: { status: "omitted", reason: "private_window" } };
    } else {
      const effectiveFrame = front?.frame ?? activeFrame;
      observation = await captureCheckpointObservation(svc, effectiveFrame, context, {
        filePrefix: "shortcut",
        callOptions: { ...options, avoidOcclusion: false },
        ...(front && effectiveFrame && front.pid > 0 && front.pid !== process.pid
          ? {
              singleWindowAx: {
                pid: front.pid,
                ...(front.windowId ? { windowId: front.windowId } : {}),
                windowTitle: front.title,
                windowFrame: effectiveFrame,
                ...(activeApp ? { app: activeApp } : {}),
                source: "computer_shortcut",
              },
            }
          : {}),
      });
    }

    if (input.persistOutcome !== false) {
      recordShortcutOutcome(shortcut.id, true);
    }
    return {
      ok: true,
      shortcutId: shortcut.id,
      title: shortcut.title,
      params,
      completedSteps,
      durationMs: Math.round(performance.now() - startedAt),
      observation,
    };
  } catch (err) {
    const cancelled = context.signal?.aborted || (err instanceof Error && err.name === "AbortError");
    const message = err instanceof Error ? err.message : String(err);

    let staleDemoted = false;
    if (!cancelled && input.persistOutcome !== false) {
      const updated = recordShortcutOutcome(shortcut.id, false);
      staleDemoted = updated?.status === "stale";
    }

    let observation: CapturedObservation = { screenshot: { status: "omitted", reason: cancelled ? "cancelled" : "unavailable" } };
    if (!cancelled) {
      const front = (activeApp ? await svc.frontWindow(activeApp, options.signal) : null)
        ?? (await svc.frontWindow(undefined, options.signal));
      const state = front ? await svc.batchDesktopState(front.pid, undefined, options.signal).catch(() => null) : null;
      if (state?.focused?.protected || front?.pid === process.pid) {
        observation = { screenshot: { status: "omitted", reason: "private_window" } };
      } else {
        observation = await captureCheckpointObservation(svc, front?.frame ?? activeFrame, context, {
          filePrefix: "shortcut-fail",
          callOptions: { ...options, avoidOcclusion: false },
        });
      }
    }

    return {
      ok: false,
      shortcutId: shortcut.id,
      title: shortcut.title,
      params,
      completedSteps,
      failedStep: failedStep || "unknown",
      error: message,
      ...(cancelled ? { cancelled: true } : {}),
      ...(staleDemoted ? { staleDemoted: true } : {}),
      durationMs: Math.round(performance.now() - startedAt),
      observation,
    };
  }
}
