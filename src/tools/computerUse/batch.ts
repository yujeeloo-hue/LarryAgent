import { setTimeout as delay } from "node:timers/promises";
import { ToolReturnCode } from "../../session/returnCodes.js";
import { failureResult, isAbortError } from "../pathUtil.js";
import type { JsonObject, ToolDefinition, ToolExecuteContext, ToolExecuteResult } from "../types.js";
import { classifyAxError, countUsableUiElements, recordAxEvent } from "./axTelemetry.js";
import { captureCheckpointObservation, type CapturedObservation } from "./captureObservation.js";
import type { HandoffResult } from "./handoff.js";
import { computerUseJevClient } from "./jevAccess.js";
import { locateTarget, screenElements } from "./jevScreen.js";
import { isModifierName, parseMainKey, resolveModifiers } from "./keymap.js";
import { round1 } from "./motion.js";
import { findTextInLines } from "./ocrMatch.js";
import { normalizeRole } from "./roles.js";
import { screenShowsOnce, type ScreenShows } from "./screenWatch.js";
import type { CallOptions, ComputerUseService } from "./service.js";
import type { AppInfo, AxElementRef, BatchDesktopState, ComputerUsePlatform, MouseButton, OcrLine, Point, Rect, ScreenLine, UiElement } from "./types.js";

const MAX_STEPS = 8;
const SETTLE_MS = 140;
const POLL_MS = 160;
const OCR_POLL_MS = 450;
const MAX_TEXT = 240;
const WAIT_LIMIT_S = 8;
const BUTTONS = ["left", "right", "middle"] as const;
const OCR_LANGS = ["zh-Hans", "en"] as const;
const HANDOFF_KINDS = ["user_action", "confirmation", "password", "qr_code"] as const;
const CONDITIONS = ["appears", "disappears", "focused", "screen_shows"] as const;
const NON_EDITABLE_FOCUS_ROLES = new Set([
  "AXButton",
  "AXCheckBox",
  "AXRadioButton",
  "AXPopUpButton",
  "AXMenuItem",
  "AXMenuButton",
  "AXSlider",
  "AXTabGroup",
  "AXScrollBar",
  "ButtonControl",
  "CheckBoxControl",
  "RadioButtonControl",
  "MenuItemControl",
  "SliderControl",
  "TabItemControl",
  "ScrollBarControl",
]);

const selectorSchema = {
  type: "object",
  properties: {
    name: { type: "string", description: "Exact accessibility name." },
    role: { type: "string", description: "Accessibility role, e.g. AXButton or EditControl." },
    automation_id: { type: "string", description: "Exact automation ID, when known." },
  },
  additionalProperties: false,
};
const clickTargetSchema = { ...selectorSchema, description: "Identify one visible element by exact name or automation ID." };
const typeTargetSchema = { ...selectorSchema, description: "Optional focused editable field to verify by name or automation ID before typing." };
const refSchema = {
  type: "object",
  properties: {
    table_id: { type: "string", description: "table_id from the latest Single-Window AX Elements table." },
    id: { type: "integer", minimum: 1, description: "1-based #N element id from that table." },
  },
  required: ["table_id", "id"],
  additionalProperties: false,
  description: "Cached single-window AX element reference (#N) for zero-walk native-first execution.",
};

export const computerBatchDefinition: ToolDefinition = {
  name: "computer_batch",
  description: "Preferred for 2–8 predictable Computer Use steps in one already-active app window. " +
    "Supports cached AX handle click/type (`ref: { table_id, id }` from the latest Single-Window AX table — fastest, native-first, zero tree walk), accessibility click (`target`), OCR text click (`text`), coordinate click (`x`, `y`), `press`, `type` (with optional `ref`, `target`, `submit`), `scroll`, `wait_for` (`appears` / `disappears` / `focused` via accessibility, or `screen_shows` via OCR text), and `handoff` checkpoints. " +
    "Run actions in order and verify the window before and after input. Include `wait_for` to verify the expected result or keyboard focus whenever useful. " +
    "For example: press Cmd+L, type a URL with `submit: true`, wait_for `screen_shows` \"Monthly report\", click `{ \"text\": \"Monthly report\" }`. " +
    "Each step done here instead of as a separate tool call saves one model round, which is usually the slowest part of computer use. " +
    "Stops on a failure, changed window, dialog, user takeover, or handoff checkpoint. Use a checkpoint before any action that needs user confirmation. Returns completed and skipped steps, the stopping reason, a fresh screenshot, and (when available) a single-window AX element table directly in the tool result. " +
    "Treat any possibly applied step as unknown until verified. Send this as the only Computer Use call in the response. " +
    "Use the ordinary Computer Use tools when you need to explore, switch windows, or handle a dialog. Use computer_handoff for the actual user interaction. For a browser sign-in with a prefilled password, submit once and verify the result before requesting a password. Before your first Computer Use batch in a task, read read_knowledge(\"computer-use/batch-and-handoff\").",
  parameters: {
    type: "object",
    properties: {
      app: { anyOf: [{ type: "string" }, { type: "integer" }], description: "Frontmost app name, bundle ID, or PID." },
      window_title: { type: "string", description: "Optional title substring to verify at the start." },
      steps: {
        type: "array",
        minItems: 1,
        maxItems: MAX_STEPS,
        items: { anyOf: [
          { type: "object", properties: {
            action: { type: "string", enum: ["click"] },
            ref: refSchema,
            target: clickTargetSchema,
            text: { type: "string", maxLength: 160, description: "Visible OCR text inside the front window to click (fallback when accessibility name is unavailable)." },
            index: { type: "integer", minimum: 0, description: "OCR text click: match index (default 0)." },
            lang: { type: "string", enum: [...OCR_LANGS], description: "OCR language for text clicks (default zh-Hans)." },
            x: { type: "number", description: "Global X coordinate inside the front window to click." },
            y: { type: "number", description: "Global Y coordinate inside the front window to click." },
            button: { type: "string", enum: [...BUTTONS], description: "Default left." },
            clicks: { type: "integer", enum: [1, 2, 3], description: "Click count (default 1)." },
          }, required: ["action"], additionalProperties: false },
          { type: "object", properties: {
            action: { type: "string", enum: ["press"] },
            keys: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 5, description: "A key or shortcut. Put the main key last." },
            target: { ...selectorSchema, description: "Optional focused element to verify before pressing." },
          }, required: ["action", "keys"], additionalProperties: false },
          { type: "object", properties: {
            action: { type: "string", enum: ["type"] },
            text: { type: "string", maxLength: MAX_TEXT, description: "Short single-line text without newlines (set submit: true or add a press [\"return\"] step to submit). Passwords go through computer_handoff." },
            ref: refSchema,
            target: typeTargetSchema,
            submit: { type: "boolean", description: "Optional: press Return right after typing." },
          }, required: ["action", "text"], additionalProperties: false },
          { type: "object", properties: {
            action: { type: "string", enum: ["scroll"] },
            delta_x: { type: "number", description: "Horizontal scroll amount (>0 right)." },
            delta_y: { type: "number", description: "Vertical scroll amount (>0 up, <0 down)." },
            x: { type: "number", description: "Optional global X inside the window (defaults to window center)." },
            y: { type: "number", description: "Optional global Y inside the window (defaults to window center)." },
            unit: { type: "string", enum: ["line", "pixel"], description: "Scroll unit (default line)." },
          }, required: ["action"], additionalProperties: false },
          { type: "object", properties: {
            action: { type: "string", enum: ["wait_for"] },
            until: { type: "string", enum: [...CONDITIONS] },
            target: selectorSchema,
            text: { type: "string", maxLength: 200, description: "For until=screen_shows: visible text (or description when Jev is configured) to wait for in the front window." },
            timeout_s: { type: "number", minimum: 0.25, maximum: WAIT_LIMIT_S, description: "Default 2 seconds." },
          }, required: ["action", "until"], additionalProperties: false },
          { type: "object", properties: {
            action: { type: "string", enum: ["handoff"] },
            kind: { type: "string", enum: [...HANDOFF_KINDS], description: "Default user_action. Password and QR checkpoints omit the screenshot." },
            reason: { type: "string", maxLength: 200, description: "What the user needs to do or confirm." },
          }, required: ["action", "reason"], additionalProperties: false },
        ] },
      },
    },
    required: ["app", "steps"],
    additionalProperties: false,
  },
  defaultPermissionLevel: 1,
};

type Selector = { name?: string; role?: string; automation_id?: string };
type ClickStep =
  | { action: "click"; mode: "ref"; ref: AxElementRef; button: MouseButton; clicks: number }
  | { action: "click"; mode: "target"; target: Selector; button: MouseButton; clicks: number }
  | { action: "click"; mode: "text"; text: string; index: number; lang: "zh-Hans" | "en"; button: MouseButton; clicks: number }
  | { action: "click"; mode: "point"; point: Point; button: MouseButton; clicks: number };
type WaitForStep =
  | { action: "wait_for"; until: "appears" | "disappears" | "focused"; target: Selector; timeout: number }
  | { action: "wait_for"; until: "screen_shows"; text: string; timeout: number };
type Step =
  | ClickStep
  | { action: "press"; keys: string[]; target?: Selector }
  | { action: "type"; text: string; ref?: AxElementRef; target?: Selector; submit: boolean }
  | { action: "scroll"; dx: number; dy: number; point?: Point; unit: "line" | "pixel" }
  | WaitForStep
  | { action: "handoff"; kind: (typeof HANDOFF_KINDS)[number]; reason: string };
type Batch = { app: string | number; windowTitle?: string; steps: Step[] };

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object.`);
  return value as Record<string, unknown>;
}

function optionalText(object: Record<string, unknown>, key: string, max = 200): string | undefined {
  const value = object[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    throw new Error(`"${key}" must contain 1–${max} characters.`);
  }
  return value.trim();
}

function optionalFinite(object: Record<string, unknown>, key: string): number | undefined {
  const value = object[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`"${key}" must be a finite number.`);
  }
  return value;
}

function parseButton(object: Record<string, unknown>): MouseButton {
  const value = object.button ?? "left";
  if (typeof value !== "string" || !(BUTTONS as readonly string[]).includes(value)) {
    throw new Error("button must be left, right, or middle.");
  }
  return value as MouseButton;
}

function parseClicks(object: Record<string, unknown>): number {
  const value = object.clicks ?? 1;
  if (value !== 1 && value !== 2 && value !== 3) {
    throw new Error("clicks must be 1, 2, or 3.");
  }
  return value;
}

function selector(value: unknown, platform: ComputerUsePlatform, identify: boolean): Selector {
  const object = record(value, "target");
  const name = optionalText(object, "name");
  const id = optionalText(object, "automation_id");
  const role = normalizeRole(optionalText(object, "role"), platform);
  if (!name && !id && (identify || !role)) {
    throw new Error(identify ? "target needs an exact name or automation_id." : "target needs a name, automation_id, or role.");
  }
  return { ...(name ? { name } : {}), ...(id ? { automation_id: id } : {}), ...(role ? { role } : {}) };
}

function parseRef(value: unknown): AxElementRef {
  const obj = record(value, "ref");
  const tableId = optionalText(obj, "table_id", 64);
  const id = obj.id;
  if (!tableId || typeof id !== "number" || !Number.isInteger(id) || id < 1) {
    throw new Error("ref requires non-empty table_id and positive integer id.");
  }
  return { table_id: tableId, id };
}

function parseClickStep(obj: Record<string, unknown>, platform: ComputerUsePlatform): ClickStep {
  const hasRef = obj.ref !== undefined;
  const hasTarget = obj.target !== undefined;
  const text = optionalText(obj, "text", 160);
  const hasText = obj.text !== undefined;
  const x = optionalFinite(obj, "x");
  const y = optionalFinite(obj, "y");
  const hasPoint = x !== undefined || y !== undefined;
  if ((x === undefined) !== (y === undefined)) {
    throw new Error("click with coordinates requires both x and y.");
  }
  const modes = Number(hasRef) + Number(hasTarget) + Number(hasText) + Number(hasPoint);
  if (modes !== 1) {
    throw new Error("click needs exactly one of ref, target, text, or x/y coordinates.");
  }
  const button = parseButton(obj);
  const clicks = parseClicks(obj);
  if (hasRef) {
    return { action: "click", mode: "ref", ref: parseRef(obj.ref), button, clicks };
  }
  if (hasTarget) {
    return { action: "click", mode: "target", target: selector(obj.target, platform, true), button, clicks };
  }
  if (hasText && text) {
    const indexVal = obj.index ?? 0;
    if (typeof indexVal !== "number" || !Number.isInteger(indexVal) || indexVal < 0) {
      throw new Error("click index must be a non-negative integer.");
    }
    const langVal = obj.lang ?? "zh-Hans";
    if (langVal !== "zh-Hans" && langVal !== "en") {
      throw new Error('click lang must be "zh-Hans" or "en".');
    }
    return { action: "click", mode: "text", text, index: indexVal, lang: langVal, button, clicks };
  }
  return { action: "click", mode: "point", point: { x: x!, y: y! }, button, clicks };
}

function parseStep(raw: unknown, platform: ComputerUsePlatform): Step {
  const obj = record(raw, "step");
  switch (obj.action) {
    case "click":
      return parseClickStep(obj, platform);
    case "press": {
      if (!Array.isArray(obj.keys) || obj.keys.length < 1 || obj.keys.length > 5 ||
          obj.keys.some(key => typeof key !== "string" || !key.trim() || key.length > 30)) {
        throw new Error("press needs 1–5 valid keys.");
      }
      const keys = obj.keys as string[];
      const modifiers = keys.slice(0, -1);
      if (modifiers.some(key => !isModifierName(key, platform))) throw new Error("Every key before the last must be a modifier.");
      resolveModifiers(modifiers, platform);
      parseMainKey(keys[keys.length - 1]!, platform);
      return { action: "press", keys, ...(obj.target ? { target: selector(obj.target, platform, false) } : {}) };
    }
    case "type": {
      if (typeof obj.text !== "string" || obj.text.length === 0 || obj.text.length > MAX_TEXT || /[\x00-\x1f\x7f]/u.test(obj.text)) {
        throw new Error(`type needs 1–${MAX_TEXT} printable characters on one line; use a separate press ["return"] step instead of newline.`);
      }
      if (obj.submit !== undefined && typeof obj.submit !== "boolean") {
        throw new Error("type submit must be a boolean.");
      }
      return {
        action: "type",
        text: obj.text,
        submit: obj.submit === true,
        ...(obj.ref !== undefined ? { ref: parseRef(obj.ref) } : {}),
        ...(obj.target !== undefined ? { target: selector(obj.target, platform, true) } : {}),
      };
    }
    case "scroll": {
      const dx = optionalFinite(obj, "delta_x") ?? 0;
      const dy = optionalFinite(obj, "delta_y") ?? 0;
      if (dx === 0 && dy === 0) {
        throw new Error("scroll requires a non-zero delta_x or delta_y.");
      }
      const x = optionalFinite(obj, "x");
      const y = optionalFinite(obj, "y");
      if ((x === undefined) !== (y === undefined)) {
        throw new Error("scroll coordinates require both x and y.");
      }
      const unit = obj.unit ?? "line";
      if (unit !== "line" && unit !== "pixel") {
        throw new Error('scroll unit must be "line" or "pixel".');
      }
      return {
        action: "scroll",
        dx,
        dy,
        unit,
        ...(x !== undefined && y !== undefined ? { point: { x, y } } : {}),
      };
    }
    case "wait_for": {
      const until = CONDITIONS.find(value => value === obj.until);
      const timeout = obj.timeout_s ?? 2;
      if (!until || typeof timeout !== "number" || !Number.isFinite(timeout) || timeout < 0.25 || timeout > WAIT_LIMIT_S) {
        throw new Error(`wait_for needs a valid condition and a timeout of 0.25–${WAIT_LIMIT_S} seconds.`);
      }
      if (until === "screen_shows") {
        const text = optionalText(obj, "text", 200);
        if (!text) throw new Error('wait_for until="screen_shows" requires "text".');
        return { action: "wait_for", until, text, timeout };
      }
      if (obj.target === undefined) {
        throw new Error(`wait_for until="${until}" requires "target".`);
      }
      return { action: "wait_for", until, target: selector(obj.target, platform, false), timeout };
    }
    case "handoff": {
      const kind = HANDOFF_KINDS.find(value => value === (obj.kind ?? "user_action"));
      const reason = optionalText(obj, "reason");
      if (!kind || !reason) throw new Error("handoff needs a valid kind and reason.");
      return { action: "handoff", kind, reason };
    }
    default:
      throw new Error("Expected click, press, type, scroll, wait_for, or handoff.");
  }
}

function parseBatch(args: JsonObject, platform: ComputerUsePlatform): Batch {
  const app = typeof args.app === "string" ? args.app.trim() : args.app;
  if (!(typeof app === "string" && app && app.length <= 200) &&
      !(typeof app === "number" && Number.isSafeInteger(app) && app > 0)) {
    throw new Error("A target app name or PID is required.");
  }
  if (!Array.isArray(args.steps) || args.steps.length < 1 || args.steps.length > MAX_STEPS) {
    throw new Error(`Provide 1–${MAX_STEPS} ordered steps.`);
  }
  const windowTitle = optionalText(args, "window_title");
  const steps = args.steps.map((raw, index) => {
    try { return parseStep(raw, platform); }
    catch (error) { throw new Error(`Step ${index + 1}: ${error instanceof Error ? error.message : String(error)}`); }
  });
  return { app: app as string | number, steps, ...(windowTitle ? { windowTitle } : {}) };
}

function matches(target: Selector, actual: { role: string; name: string; automation_id?: string }): boolean {
  return (!target.role || actual.role.toLowerCase() === target.role.toLowerCase()) &&
    (!target.name || actual.name.trim().toLowerCase() === target.name.toLowerCase()) &&
    (!target.automation_id || target.automation_id === actual.automation_id);
}

function within(point: Point, frame: Rect): boolean {
  return point.x >= frame.x && point.x < frame.x + frame.width &&
    point.y >= frame.y && point.y < frame.y + frame.height;
}

function lineBox(line: ScreenLine): OcrLine {
  return { text: line.text, ...line.frame };
}

type StopReason = "unexpected_window" | "check_failed" | "action_failed" |
  "needs_handoff" | "user_took_over" | "user_stopped" | "cancelled";

class BatchStop extends Error {
  constructor(readonly reason: StopReason, message: string) { super(message); }
}

function describeStep(step: Step, index: number) {
  switch (step.action) {
    case "click":
      return {
        step: index + 1,
        action: step.action,
        ...(step.mode === "ref" ? { ref: step.ref }
          : step.mode === "target" ? { target: step.target }
          : step.mode === "text" ? { text: step.text }
          : { x: step.point.x, y: step.point.y }),
      };
    case "press":
      return {
        step: index + 1,
        action: step.action,
        ...(step.target ? { target: step.target } : {}),
      };
    case "type":
      return {
        step: index + 1,
        action: step.action,
        ...(step.ref ? { ref: step.ref } : {}),
        ...(step.target ? { target: step.target } : {}),
        ...(step.submit ? { submit: true } : {}),
      };
    case "scroll":
      return {
        step: index + 1,
        action: step.action,
        delta_x: step.dx,
        delta_y: step.dy,
      };
    case "wait_for":
      return {
        step: index + 1,
        action: step.action,
        until: step.until,
        ...(step.until === "screen_shows" ? { text: step.text } : { target: step.target }),
      };
    case "handoff":
      return {
        step: index + 1,
        action: step.action,
        kind: step.kind,
      };
  }
}

function inputStep(step: Step): step is Extract<Step, { action: "click" | "press" | "type" | "scroll" }> {
  return step.action === "click" || step.action === "press" || step.action === "type" || step.action === "scroll";
}

export async function runComputerBatch(
  args: JsonObject,
  context: ToolExecuteContext,
  svc: ComputerUseService,
  detectTakeover: () => Promise<HandoffResult | null>,
): Promise<ToolExecuteResult> {
  if (context.subagentTurn) return failureResult("Computer batches require the main agent.", ToolReturnCode.PermissionDenied);
  let batch: Batch;
  try { batch = parseBatch(args, svc.platform); }
  catch (error) { return failureResult(error instanceof Error ? error.message : String(error), ToolReturnCode.InvalidArguments); }

  const { steps } = batch;
  const options: CallOptions = {
    ...(context.signal ? { signal: context.signal } : {}),
    ...(context.sessionId ? { sessionId: context.sessionId } : {}),
  };
  const completed: Array<ReturnType<typeof describeStep>> = [];
  let index = 0;
  let attemptedInput = false;
  let latest: BatchDesktopState | undefined;
  let expectedWindow: string | undefined;
  let appInfo: AppInfo | undefined;
  let pid: number | undefined;
  let stop: BatchStop | undefined;

  function assertRunning(): void {
    if (context.signal?.aborted) throw new BatchStop("cancelled", "Computer batch cancelled.");
  }

  async function observe(point?: Point): Promise<NonNullable<BatchDesktopState["window"]>> {
    assertRunning();
    latest = await svc.batchDesktopState(pid!, point, context.signal);
    assertRunning();
    const window = latest.window;
    if (latest.pid !== pid || !window?.id || (expectedWindow && window.id !== expectedWindow) || latest.modal) {
      throw new BatchStop("unexpected_window", latest.modal
        ? "A dialog or sheet is in front of the target. Review the current window."
        : "The expected app window is no longer in front or could not be verified.");
    }
    if (point && latest.hit_window_id !== window.id) {
      throw new BatchStop("unexpected_window", "A different window covers the click target.");
    }
    return window;
  }

  async function checkTakeover(): Promise<void> {
    const result = await detectTakeover();
    if (!result) return;
    switch (result.outcome) {
      case "stopped":
        throw new BatchStop("user_stopped", "The user chose Stop task. Stop computer use and report progress.");
      case "cancelled":
        throw new BatchStop("cancelled", "Computer batch cancelled.");
      default:
        throw new BatchStop("user_took_over", "The user took the mouse. Review the current screen before planning another batch.");
    }
  }

  async function find(target: Selector, window: NonNullable<BatchDesktopState["window"]>) {
    const detailed = await svc.uiFindDetailed({
      app: pid!, role: target.role, name: target.name,
      windowTitle: window.title || undefined, timeoutS: 0.5,
    });
    const hits = detailed.outcome.matches.filter((candidate): candidate is UiElement & { center: Point } =>
      !!candidate.center && within(candidate.center, window.frame) && matches(target, candidate));
    return {
      hits,
      incomplete: detailed.truncated || typeof detailed.outcome.shown === "number",
      detailed,
    };
  }

  async function locateTextPoint(
    step: Extract<ClickStep, { mode: "text" }>,
    window: NonNullable<BatchDesktopState["window"]>,
  ): Promise<Point> {
    const snapshot = await svc.ocrScreen(
      { lang: step.lang, region: window.frame },
      { ...options, avoidOcclusion: false },
    );
    const exact = findTextInLines(snapshot.lines.map(lineBox), step.text);
    const picked = exact[step.index];
    if (picked) {
      return {
        x: round1(picked.box.x + picked.box.width / 2),
        y: round1(picked.box.y + picked.box.height / 2),
      };
    }
    if (step.index === 0) {
      const client = await computerUseJevClient();
      if (client) {
        const table = screenElements(snapshot.lines, snapshot.area);
        if (table.elements.length > 0) {
          const found = await locateTarget(client, { target: `the text "${step.text}"`, table }, context.signal);
          if (found.status === "matched") return found.line.center;
        }
      }
    }
    throw new BatchStop("check_failed", `Could not find visible text "${step.text}" in the current window.`);
  }

  async function waitFor(step: WaitForStep): Promise<void> {
    const deadline = performance.now() + step.timeout * 1000;
    if (step.until === "screen_shows") {
      let previous: ScreenShows | null = null;
      do {
        const window = await observe();
        previous = await screenShowsOnce(
          svc.ocrScreen.bind(svc),
          step.text,
          window.frame,
          options,
          previous,
        );
        await observe();
        if (previous.status === "yes") return;
        if (previous.status === "not_checkable") {
          throw new BatchStop("check_failed", `Screen text cannot verify "${step.text}". Wait for visible text or an accessibility element instead.`);
        }
        if (performance.now() >= deadline) break;
        await delay(OCR_POLL_MS, undefined, options);
      } while (performance.now() < deadline);
      throw new BatchStop("check_failed", `The screen did not show "${step.text}" before the timeout.`);
    }
    const waitStarted = performance.now();
    let lastMatchCount = 0;
    let lastUsableCount = 0;
    let lastVisited: number | undefined;
    let lastTruncated = false;
    let lastWindowHasTitle = false;
    do {
      const window = await observe();
      lastWindowHasTitle = Boolean(window.title);
      if (step.until === "focused") {
        if (latest?.focused && matches(step.target, latest.focused)) {
          recordAxEvent({
            sessionId: context.sessionId,
            toolCallId: context.toolCallId,
            source: "computer_batch",
            action: "batch_wait",
            platform: svc.platform,
            app: appInfo ?? batch.app,
            hasRole: Boolean(step.target.role),
            hasName: Boolean(step.target.name),
            hasWindowTitle: lastWindowHasTitle,
            roleFilter: step.target.role,
            outcome: "hit",
            matchCount: 1,
            usableCount: latest.focused.name.trim().length > 0 ? 1 : 0,
            durationMs: performance.now() - waitStarted,
          });
          return;
        }
      } else {
        let found: Awaited<ReturnType<typeof find>>;
        try {
          found = await find(step.target, window);
        } catch (error) {
          const { outcome, errorCode } = classifyAxError(error, context.signal?.aborted);
          recordAxEvent({
            sessionId: context.sessionId,
            toolCallId: context.toolCallId,
            source: "computer_batch",
            action: "batch_wait",
            platform: svc.platform,
            app: appInfo ?? batch.app,
            hasRole: Boolean(step.target.role),
            hasName: Boolean(step.target.name),
            hasWindowTitle: lastWindowHasTitle,
            roleFilter: step.target.role,
            outcome,
            durationMs: performance.now() - waitStarted,
            errorCode,
          });
          throw error;
        }
        const { hits, incomplete, detailed } = found;
        lastMatchCount = hits.length;
        lastUsableCount = countUsableUiElements(hits);
        lastVisited = detailed.visited;
        lastTruncated = detailed.truncated;
        await observe();
        if (step.until === "appears" ? hits.length > 0 : hits.length === 0 && !incomplete) {
          recordAxEvent({
            sessionId: context.sessionId,
            toolCallId: context.toolCallId,
            source: "computer_batch",
            action: "batch_wait",
            platform: svc.platform,
            app: appInfo ?? batch.app,
            hasRole: Boolean(step.target.role),
            hasName: Boolean(step.target.name),
            hasWindowTitle: lastWindowHasTitle,
            roleFilter: step.target.role,
            outcome: step.until === "appears" && detailed.truncated ? "hit_truncated" : "hit",
            matchCount: lastMatchCount,
            usableCount: lastUsableCount,
            visited: lastVisited,
            truncated: lastTruncated,
            durationMs: performance.now() - waitStarted,
          });
          return;
        }
      }
      if (performance.now() >= deadline) break;
      await delay(POLL_MS, undefined, options);
    } while (performance.now() < deadline);
    recordAxEvent({
      sessionId: context.sessionId,
      toolCallId: context.toolCallId,
      source: "computer_batch",
      action: "batch_wait",
      platform: svc.platform,
      app: appInfo ?? batch.app,
      hasRole: Boolean(step.target.role),
      hasName: Boolean(step.target.name),
      hasWindowTitle: lastWindowHasTitle,
      roleFilter: step.target.role,
      outcome: lastTruncated ? "empty_truncated" : "timeout",
      matchCount: lastMatchCount,
      usableCount: lastUsableCount,
      ...(lastVisited !== undefined ? { visited: lastVisited } : {}),
      truncated: lastTruncated,
      durationMs: performance.now() - waitStarted,
      errorCode: "timeout",
    });
    throw new BatchStop("check_failed", `The expected element did not satisfy "${step.until}" before the timeout.`);
  }

  async function execute(step: Extract<Step, { action: "click" | "press" | "type" | "scroll" }>) {
    await checkTakeover();
    const window = await observe();
    const beforeSeq = await svc.frameSeq(window.frame, context.signal);
    const inputOptions: CallOptions = {
      ...options,
      beforeInput: async point => {
        const currentWindow = await observe(point);
        if (step.action === "click" && point) {
          if (step.mode === "target") {
            const { hits, incomplete } = await find(step.target, currentWindow);
            const target = hits[0];
            if (incomplete || hits.length !== 1 || !target || target.enabled === false ||
                Math.abs(target.center.x - point.x) > 1 || Math.abs(target.center.y - point.y) > 1) {
              throw new BatchStop("check_failed", "The click target moved or changed before input could be sent.");
            }
          } else if (!within(point, currentWindow.frame)) {
            throw new BatchStop("check_failed", "The click point is outside the current window.");
          }
          await observe(point);
        }
        if ((step.action === "press" || step.action === "type") && latest?.focused?.protected) {
          throw new BatchStop("needs_handoff", "The focused field is protected. Check whether it is already filled before requesting a password.");
        }
        if ((step.action === "press" || step.action === "type") && step.target &&
            (!latest?.focused || !matches(step.target, latest.focused))) {
          throw new BatchStop("check_failed", "Focus is not on the expected element.");
        }
        if (step.action === "type" && latest?.focused?.role && NON_EDITABLE_FOCUS_ROLES.has(latest.focused.role)) {
          throw new BatchStop("check_failed", `The focused element (${latest.focused.role}) is not an editable text field.`);
        }
        attemptedInput = true;
      },
    };
    if (step.action === "click") {
      if (step.mode === "ref") {
        const refStarted = performance.now();
        try {
          const acted = await svc.uiActRef(
            {
              tableId: step.ref.table_id,
              id: step.ref.id,
              action: "press",
              button: step.button,
              clicks: step.clicks,
            },
            {
              ...options,
              avoidOcclusion: false,
              beforeInput: async () => {
                await observe();
                attemptedInput = true;
              },
            },
          );
          const deliveryMode = typeof acted.delivery?.mode === "string" ? acted.delivery.mode : undefined;
          recordAxEvent({
            sessionId: context.sessionId,
            toolCallId: context.toolCallId,
            source: "computer_batch",
            action: "batch_act_ref",
            platform: svc.platform,
            app: appInfo ?? batch.app,
            hasWindowTitle: Boolean(window.title),
            roleFilter: typeof acted.target?.role === "string" ? acted.target.role : undefined,
            outcome: "hit",
            matchCount: 1,
            usableCount: 1,
            durationMs: performance.now() - refStarted,
            ...(deliveryMode ? { deliveryMode } : {}),
          });
        } catch (error) {
          if (error instanceof BatchStop) throw error;
          const { outcome, errorCode } = classifyAxError(error, context.signal?.aborted);
          recordAxEvent({
            sessionId: context.sessionId,
            toolCallId: context.toolCallId,
            source: "computer_batch",
            action: "batch_act_ref",
            platform: svc.platform,
            app: appInfo ?? batch.app,
            hasWindowTitle: Boolean(window.title),
            outcome,
            durationMs: performance.now() - refStarted,
            errorCode,
          });
          if (errorCode === "stale_target" || errorCode === "element_disabled") {
            throw new BatchStop("check_failed", error instanceof Error ? error.message : String(error));
          }
          throw error;
        }
      } else if (step.mode === "target") {
        const axStarted = performance.now();
        let found: Awaited<ReturnType<typeof find>>;
        try {
          found = await find(step.target, window);
        } catch (error) {
          const { outcome, errorCode } = classifyAxError(error, context.signal?.aborted);
          recordAxEvent({
            sessionId: context.sessionId,
            toolCallId: context.toolCallId,
            source: "computer_batch",
            action: "batch_click",
            platform: svc.platform,
            app: appInfo ?? batch.app,
            hasRole: Boolean(step.target.role),
            hasName: Boolean(step.target.name),
            hasWindowTitle: Boolean(window.title),
            roleFilter: step.target.role,
            outcome,
            durationMs: performance.now() - axStarted,
            errorCode,
          });
          throw error;
        }
        const { hits, incomplete, detailed } = found;
        const axOutcome = hits.length === 0
          ? (detailed.truncated ? "empty_truncated" : "empty")
          : hits.length > 1
            ? "ambiguous"
            : hits[0]!.enabled === false
              ? "disabled"
              : incomplete
                ? "hit_truncated"
                : "hit";
        if (incomplete || hits.length !== 1 || hits[0]!.enabled === false) {
          recordAxEvent({
            sessionId: context.sessionId,
            toolCallId: context.toolCallId,
            source: "computer_batch",
            action: "batch_click",
            platform: svc.platform,
            app: appInfo ?? batch.app,
            hasRole: Boolean(step.target.role),
            hasName: Boolean(step.target.name),
            hasWindowTitle: Boolean(window.title),
            roleFilter: step.target.role,
            outcome: axOutcome,
            matchCount: hits.length,
            usableCount: countUsableUiElements(hits),
            visited: detailed.visited,
            truncated: detailed.truncated,
            durationMs: performance.now() - axStarted,
            ...(axOutcome !== "hit" ? { errorCode: axOutcome } : {}),
          });
          throw new BatchStop("check_failed", "Could not verify a unique, enabled click target in the current window.");
        }
        const hit = hits[0]!;
        if (detailed.tableId && typeof hit.ref_id === "number") {
          // Single-walk native-first execution via cached handle (no second ui.find tree walk).
          await observe(hit.center);
          attemptedInput = true;
          try {
            const acted = await svc.uiActRef(
              {
                tableId: detailed.tableId,
                id: hit.ref_id,
                action: "press",
                button: step.button,
                clicks: step.clicks,
              },
              { ...options, avoidOcclusion: false },
            );
            const deliveryMode = typeof acted.delivery?.mode === "string" ? acted.delivery.mode : undefined;
            recordAxEvent({
              sessionId: context.sessionId,
              toolCallId: context.toolCallId,
              source: "computer_batch",
              action: "batch_click",
              platform: svc.platform,
              app: appInfo ?? batch.app,
              hasRole: Boolean(step.target.role),
              hasName: Boolean(step.target.name),
              hasWindowTitle: Boolean(window.title),
              roleFilter: step.target.role,
              outcome: "hit",
              matchCount: 1,
              usableCount: countUsableUiElements(hits),
              visited: detailed.visited,
              truncated: detailed.truncated,
              durationMs: performance.now() - axStarted,
              ...(deliveryMode ? { deliveryMode } : {}),
            });
          } catch (error) {
            const { outcome, errorCode } = classifyAxError(error, context.signal?.aborted);
            recordAxEvent({
              sessionId: context.sessionId,
              toolCallId: context.toolCallId,
              source: "computer_batch",
              action: "batch_click",
              platform: svc.platform,
              app: appInfo ?? batch.app,
              hasRole: Boolean(step.target.role),
              hasName: Boolean(step.target.name),
              hasWindowTitle: Boolean(window.title),
              roleFilter: step.target.role,
              outcome,
              matchCount: 1,
              usableCount: countUsableUiElements(hits),
              visited: detailed.visited,
              truncated: detailed.truncated,
              durationMs: performance.now() - axStarted,
              errorCode,
            });
            if (errorCode === "stale_target" || errorCode === "element_disabled") {
              throw new BatchStop("check_failed", error instanceof Error ? error.message : String(error));
            }
            throw error;
          }
        } else {
          recordAxEvent({
            sessionId: context.sessionId,
            toolCallId: context.toolCallId,
            source: "computer_batch",
            action: "batch_click",
            platform: svc.platform,
            app: appInfo ?? batch.app,
            hasRole: Boolean(step.target.role),
            hasName: Boolean(step.target.name),
            hasWindowTitle: Boolean(window.title),
            roleFilter: step.target.role,
            outcome: axOutcome,
            matchCount: hits.length,
            usableCount: countUsableUiElements(hits),
            visited: detailed.visited,
            truncated: detailed.truncated,
            durationMs: performance.now() - axStarted,
          });
          await svc.mouseClick({
            x: hit.center.x,
            y: hit.center.y,
            button: step.button,
            clicks: step.clicks,
            holdS: 0.05,
          }, inputOptions);
        }
      } else if (step.mode === "text") {
        const point = await locateTextPoint(step, window);
        await svc.mouseClick({
          x: point.x,
          y: point.y,
          button: step.button,
          clicks: step.clicks,
          holdS: 0.05,
        }, inputOptions);
      } else {
        if (!within(step.point, window.frame)) {
          throw new BatchStop("check_failed", "The click coordinates lie outside the current window.");
        }
        await svc.mouseClick({
          x: step.point.x,
          y: step.point.y,
          button: step.button,
          clicks: step.clicks,
          holdS: 0.05,
        }, inputOptions);
      }
    } else if (step.action === "scroll") {
      const point = step.point ?? {
        x: round1(window.frame.x + window.frame.width / 2),
        y: round1(window.frame.y + window.frame.height / 2),
      };
      if (!within(point, window.frame)) {
        throw new BatchStop("check_failed", "The scroll coordinates lie outside the current window.");
      }
      await observe(point);
      attemptedInput = true;
      await svc.mouseMove({ x: point.x, y: point.y }, { ...options, avoidOcclusion: false });
      await svc.mouseScroll({ dx: step.dx, dy: step.dy, unit: step.unit }, { ...options, avoidOcclusion: false });
    } else if (step.action === "press") {
      await svc.keyCombo({ keys: step.keys }, inputOptions);
    } else if (step.ref) {
      const refStarted = performance.now();
      try {
        const acted = await svc.uiActRef(
          {
            tableId: step.ref.table_id,
            id: step.ref.id,
            action: "type",
            text: step.text,
            submit: step.submit,
          },
          {
            ...options,
            avoidOcclusion: false,
            beforeInput: async () => {
              await observe();
              if (latest?.focused?.protected) {
                throw new BatchStop("needs_handoff", "The focused field is protected. Check whether it is already filled before requesting a password.");
              }
              attemptedInput = true;
            },
          },
        );
        if (acted.fallback_required) {
          if (acted.center && within(acted.center, window.frame)) {
            await svc.mouseClick(
              { x: acted.center.x, y: acted.center.y, button: "left", clicks: 1, holdS: 0.04 },
              { ...options, avoidOcclusion: false },
            );
          }
          await svc.typeText({ text: step.text, intervalMs: 24, jitterMs: 6 }, inputOptions);
          if (step.submit) {
            await svc.keyCombo({ keys: ["return"] }, { ...options, avoidOcclusion: false });
          }
        } else if (acted.needs_submit_key && step.submit) {
          await svc.keyCombo({ keys: ["return"] }, { ...options, avoidOcclusion: false });
        }
        const deliveryMode = acted.fallback_required
          ? "fallback_keyboard"
          : (typeof acted.delivery?.mode === "string" ? acted.delivery.mode : undefined);
        recordAxEvent({
          sessionId: context.sessionId,
          toolCallId: context.toolCallId,
          source: "computer_batch",
          action: "batch_act_ref",
          platform: svc.platform,
          app: appInfo ?? batch.app,
          hasWindowTitle: Boolean(window.title),
          roleFilter: typeof acted.target?.role === "string" ? acted.target.role : undefined,
          outcome: "hit",
          matchCount: 1,
          usableCount: 1,
          durationMs: performance.now() - refStarted,
          ...(deliveryMode ? { deliveryMode } : {}),
        });
      } catch (error) {
        if (error instanceof BatchStop) throw error;
        const { outcome, errorCode } = classifyAxError(error, context.signal?.aborted);
        recordAxEvent({
          sessionId: context.sessionId,
          toolCallId: context.toolCallId,
          source: "computer_batch",
          action: "batch_act_ref",
          platform: svc.platform,
          app: appInfo ?? batch.app,
          hasWindowTitle: Boolean(window.title),
          outcome,
          durationMs: performance.now() - refStarted,
          errorCode,
        });
        if (errorCode === "protected_field") {
          throw new BatchStop("needs_handoff", "The target field is protected. Use computer_handoff for passwords.");
        }
        if (errorCode === "stale_target" || errorCode === "element_disabled") {
          throw new BatchStop("check_failed", error instanceof Error ? error.message : String(error));
        }
        throw error;
      }
    } else {
      await svc.typeText({ text: step.text, intervalMs: 24, jitterMs: 6 }, inputOptions);
      if (step.submit) {
        await svc.keyCombo({ keys: ["return"] }, inputOptions);
      }
    }
    await svc.waitScreenChange(
      {
        ...(beforeSeq > 0 ? { afterSeq: beforeSeq } : {}),
        region: window.frame,
        timeoutMs: 180,
        minSettleMs: 30,
        fallbackDelayMs: SETTLE_MS,
      },
      options,
    );
    await observe();
  }

  try {
    assertRunning();
    // A handoff checkpoint can be the first step when the user already needs to act.
    if (steps[0]?.action !== "handoff") await svc.prepareBatchInput(options);
    appInfo = await svc.findApp(batch.app);
    pid = appInfo.pid;
    if (steps[0]?.action !== "handoff") {
      const window = await observe();
      if (batch.windowTitle && !window.title.toLowerCase().includes(batch.windowTitle.toLowerCase())) {
        throw new BatchStop("unexpected_window", "The front window title does not match the requested window.");
      }
      expectedWindow = window.id;
    }
    for (const [i, step] of steps.entries()) {
      index = i;
      attemptedInput = false;
      assertRunning();
      if (step.action === "handoff") throw new BatchStop("needs_handoff", step.reason);
      if (inputStep(step)) await execute(step);
      else await waitFor(step);
      completed.push(describeStep(step, index));
    }
  } catch (error) {
    stop = error instanceof BatchStop ? error : isAbortError(error) || context.signal?.aborted
      ? new BatchStop("cancelled", "Computer batch cancelled.")
      : new BatchStop("action_failed", error instanceof Error ? error.message : String(error));
  }

  const privateCheckpoint = latest?.focused?.protected || steps.some(step =>
    step.action === "handoff" && (step.kind === "password" || step.kind === "qr_code"));
  const skipScreenshot = privateCheckpoint || stop?.reason === "cancelled" || stop?.reason === "user_stopped";
  let observation: CapturedObservation;
  if (skipScreenshot) {
    observation = { screenshot: { status: "omitted", reason: privateCheckpoint ? "private_handoff" : stop?.reason } };
  } else {
    try { latest = await svc.batchDesktopState(pid ?? 0, undefined, context.signal); }
    catch { /* Capture can still provide a view when accessibility is unavailable. */ }
    if (latest?.focused?.protected || latest?.pid === process.pid) {
      observation = { screenshot: { status: "omitted", reason: "private_window" } };
    } else {
      const effectivePid = latest?.pid ?? pid;
      const effectiveWin = latest?.window;
      observation = await captureCheckpointObservation(svc, effectiveWin?.frame, context, {
        ...(effectiveWin?.frame && typeof effectivePid === "number" && effectivePid > 0 && effectivePid !== process.pid
          ? {
              singleWindowAx: {
                pid: effectivePid,
                windowId: effectiveWin.id,
                windowTitle: effectiveWin.title,
                windowFrame: effectiveWin.frame,
                app: appInfo ?? batch.app,
                source: "computer_batch",
              },
            }
          : {}),
      });
    }
  }

  const stoppedStep = stop ? steps[index] : undefined;
  const needsPassword = stop?.reason === "needs_handoff" &&
    (latest?.focused?.protected || (stoppedStep?.action === "handoff" && stoppedStep.kind === "password"));
  const hint = needsPassword
    ? "Check for an existing browser autofill. If already filled, click the enabled Sign in button once and verify the outcome. Request a password handoff when credentials are missing or sign-in is rejected and needs a new password."
    : stop?.reason === "needs_handoff" ? "Use computer_handoff for the requested user action, then check the current state before continuing."
    : stop?.reason === "user_stopped" || stop?.reason === "cancelled" ? "Report what was completed."
    : "Inspect the observed state and continue from there. Do not blindly replay completed or possibly applied steps.";
  const outcome = context.signal?.aborted ? "cancelled" : stop?.reason ?? "completed";
  const returnCode = stop?.reason === "cancelled" || stop?.reason === "user_stopped" || context.signal?.aborted
    ? ToolReturnCode.Cancelled
    : stop && stop.reason !== "needs_handoff" && stop.reason !== "user_took_over"
      ? ToolReturnCode.GenericFailure : ToolReturnCode.Success;
  return {
    returnCode,
    receipt: { kind: "computer_batch", outcome, completed_steps: completed.length },
    content: [{
      type: "text",
      text: JSON.stringify({
        outcome,
        completed,
        ...(stop ? {
          stopped_at: stoppedStep ? describeStep(stoppedStep, index) : undefined,
          detail: stop.message,
          input_may_have_applied: attemptedInput,
          skipped: steps.slice(index + 1).map((step, offset) => describeStep(step, index + 1 + offset)),
          hint,
        } : {}),
        ...(needsPassword && latest?.focused?.password_present ? { password_present: true } : {}),
        ...(latest?.window ? { current_window: latest.window.title } : {}),
        ...(observation.axSummary ? { ax: observation.axSummary } : {}),
        screenshot: observation.screenshot,
      }, null, 2),
    },
    ...(observation.image ? [observation.image] : []),
    ...(observation.axPart ? [observation.axPart] : [])],
  };
}
