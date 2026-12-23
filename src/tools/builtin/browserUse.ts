import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { ToolReturnCode } from "../../session/returnCodes.js";
import type { ToolResultContentPart } from "../../session/types.js";
import { imageThumbnailFromFile } from "../imageThumbnail.js";
import {
  BROWSER_SNAPSHOT_PART_ID,
  type BrowserBatchStep,
  type BrowserElementRef,
  type BrowserPageSnapshot,
} from "../browser/types.js";
import { formatCompactBrowserSnapshot } from "../browser/snapshotFormat.js";
import {
  failureResult,
  isAbortError,
  resolveToolPath,
} from "../pathUtil.js";
import type {
  JsonObject,
  ToolDefinition,
  ToolExecuteContext,
  ToolExecuteResult,
  ToolHandler,
  ToolRiskAssessor,
} from "../types.js";

const MAX_BATCH_STEPS = 10;
const TAB_ACTIONS = ["list", "open", "switch", "close"] as const;
const NAV_ACTIONS = ["goto", "back", "forward", "reload"] as const;
const BUTTONS = ["left", "right", "middle"] as const;
const MODIFIERS = ["cmd", "ctrl", "alt", "shift", "meta"] as const;
const SCROLL_DIRS = ["up", "down", "top", "bottom"] as const;
const WAIT_UNTIL = ["text", "selector", "url_includes", "network_idle", "ms"] as const;

const readOnly = (isReadOnly: (args: JsonObject) => boolean): ToolRiskAssessor =>
  ({ arguments: args }) => (isReadOnly(args) ? { action: "allow" } : { action: "defer" });

const refSchema = {
  type: "object",
  properties: {
    table_id: {
      type: "string",
      description: "table_id from the latest Built-in Browser Snapshot.",
    },
    id: {
      type: "integer",
      minimum: 1,
      description: "1-based #N element id from that table.",
    },
  },
  required: ["table_id", "id"],
  additionalProperties: false,
  description: "Element handle (#N) from the latest browser snapshot — fastest, zero-OCR, penetrates Shadow DOM & iframes.",
};

function requireBrowserContext(
  context: ToolExecuteContext,
): { ok: true; sessionId: string; browser: NonNullable<ToolExecuteContext["browser"]> } | { ok: false; result: ToolExecuteResult } {
  if (!context.browser) {
    return {
      ok: false,
      result: failureResult(
        "Built-in browser is unavailable in this environment (desktop UI required).",
        ToolReturnCode.InvalidArguments,
      ),
    };
  }
  const sessionId = context.sessionId?.trim();
  if (!sessionId) {
    return {
      ok: false,
      result: failureResult(
        "Missing sessionId for built-in browser operation.",
        ToolReturnCode.InvalidArguments,
      ),
    };
  }
  return { ok: true, sessionId, browser: context.browser };
}

async function attachSnapshotParts(
  summaryPayload: Record<string, unknown>,
  snapshot: BrowserPageSnapshot | undefined,
  context: ToolExecuteContext,
): Promise<ToolResultContentPart[]> {
  const parts: ToolResultContentPart[] = [
    { type: "text", text: JSON.stringify(summaryPayload) },
  ];
  if (snapshot) {
    parts.push({
      type: "text",
      id: BROWSER_SNAPSHOT_PART_ID,
      text: formatCompactBrowserSnapshot(snapshot),
    });
    if (snapshot.screenshot) {
      const shot = snapshot.screenshot;
      const thumbnail = await imageThumbnailFromFile(
        shot.path,
        shot.mimeType,
        shot.bytes,
      ).catch(() => null);
      const uploaded = await context.uploadReadImage
        ?.({ imagePath: shot.path, mimeType: shot.mimeType })
        .catch(() => null);
      parts.push({
        type: "attachment",
        kind: "image",
        uri: pathToFileURL(shot.path).href,
        name: basename(shot.path),
        mimeType: shot.mimeType,
        sizeBytes: shot.bytes,
        ...(uploaded ? { s3: uploaded } : {}),
        ...(thumbnail
          ? {
              thumbnailBase64: thumbnail.base64,
              thumbnailMimeType: thumbnail.mimeType,
            }
          : {}),
      });
    }
  }
  return parts;
}

function parseRef(raw: unknown): BrowserElementRef | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.table_id !== "string" || !rec.table_id.trim()) return undefined;
  const id = Number(rec.id);
  if (!Number.isInteger(id) || id < 1) return undefined;
  return { table_id: rec.table_id.trim(), id };
}

function parseBatchSteps(
  raw: unknown,
  context: ToolExecuteContext,
): { ok: true; steps: BrowserBatchStep[] } | { ok: false; error: string } {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, error: "steps must be a non-empty array." };
  }
  if (raw.length > MAX_BATCH_STEPS) {
    return { ok: false, error: `steps may contain at most ${MAX_BATCH_STEPS} items.` };
  }
  const steps: BrowserBatchStep[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: `steps[${i}] must be an object.` };
    }
    const rec = item as Record<string, unknown>;
    const action = typeof rec.action === "string" ? rec.action : "";
    const ref = parseRef(rec.ref);
    const selector =
      typeof rec.selector === "string" && rec.selector.trim()
        ? rec.selector.trim()
        : undefined;

    switch (action) {
      case "click": {
        const x = typeof rec.x === "number" && Number.isFinite(rec.x) ? rec.x : undefined;
        const y = typeof rec.y === "number" && Number.isFinite(rec.y) ? rec.y : undefined;
        if (!ref && !selector && (x === undefined || y === undefined)) {
          return { ok: false, error: `steps[${i}] click requires ref, selector, or x/y.` };
        }
        const button =
          rec.button === "right" || rec.button === "middle" ? rec.button : "left";
        const clicks =
          rec.clicks === 2 || rec.clicks === 3 ? rec.clicks : 1;
        steps.push({
          action: "click",
          ...(ref ? { ref } : {}),
          ...(selector ? { selector } : {}),
          ...(x !== undefined && y !== undefined ? { x, y } : {}),
          button,
          clicks,
        });
        break;
      }
      case "type": {
        if (typeof rec.text !== "string") {
          return { ok: false, error: `steps[${i}] type requires a string text.` };
        }
        steps.push({
          action: "type",
          ...(ref ? { ref } : {}),
          ...(selector ? { selector } : {}),
          text: rec.text,
          ...(rec.clear === true ? { clear: true } : {}),
          ...(rec.submit === true ? { submit: true } : {}),
        });
        break;
      }
      case "press": {
        if (typeof rec.key !== "string" || !rec.key.trim()) {
          return { ok: false, error: `steps[${i}] press requires a key.` };
        }
        const mods = Array.isArray(rec.modifiers)
          ? rec.modifiers.filter(
              (m): m is (typeof MODIFIERS)[number] =>
                typeof m === "string" &&
                (MODIFIERS as readonly string[]).includes(m),
            )
          : undefined;
        steps.push({
          action: "press",
          key: rec.key.trim(),
          ...(mods && mods.length > 0 ? { modifiers: mods } : {}),
        });
        break;
      }
      case "select": {
        if (!ref && !selector) {
          return { ok: false, error: `steps[${i}] select requires ref or selector.` };
        }
        const value = typeof rec.value === "string" ? rec.value : undefined;
        const label = typeof rec.label === "string" ? rec.label : undefined;
        if (value === undefined && label === undefined) {
          return { ok: false, error: `steps[${i}] select requires value or label.` };
        }
        steps.push({
          action: "select",
          ...(ref ? { ref } : {}),
          ...(selector ? { selector } : {}),
          ...(value !== undefined ? { value } : {}),
          ...(label !== undefined ? { label } : {}),
        });
        break;
      }
      case "hover": {
        const x = typeof rec.x === "number" && Number.isFinite(rec.x) ? rec.x : undefined;
        const y = typeof rec.y === "number" && Number.isFinite(rec.y) ? rec.y : undefined;
        if (!ref && !selector && (x === undefined || y === undefined)) {
          return { ok: false, error: `steps[${i}] hover requires ref, selector, or x/y.` };
        }
        steps.push({
          action: "hover",
          ...(ref ? { ref } : {}),
          ...(selector ? { selector } : {}),
          ...(x !== undefined && y !== undefined ? { x, y } : {}),
        });
        break;
      }
      case "scroll": {
        const direction =
          typeof rec.direction === "string" &&
          (SCROLL_DIRS as readonly string[]).includes(rec.direction)
            ? (rec.direction as (typeof SCROLL_DIRS)[number])
            : undefined;
        const delta_x =
          typeof rec.delta_x === "number" && Number.isFinite(rec.delta_x)
            ? rec.delta_x
            : undefined;
        const delta_y =
          typeof rec.delta_y === "number" && Number.isFinite(rec.delta_y)
            ? rec.delta_y
            : undefined;
        steps.push({
          action: "scroll",
          ...(ref ? { ref } : {}),
          ...(selector ? { selector } : {}),
          ...(direction ? { direction } : {}),
          ...(delta_x !== undefined ? { delta_x } : {}),
          ...(delta_y !== undefined ? { delta_y } : {}),
        });
        break;
      }
      case "wait_for": {
        const until =
          typeof rec.until === "string" &&
          (WAIT_UNTIL as readonly string[]).includes(rec.until)
            ? (rec.until as (typeof WAIT_UNTIL)[number])
            : null;
        if (!until) {
          return { ok: false, error: `steps[${i}] wait_for requires valid until (${WAIT_UNTIL.join("|")}).` };
        }
        steps.push({
          action: "wait_for",
          until,
          ...(typeof rec.text === "string" ? { text: rec.text } : {}),
          ...(typeof rec.selector === "string" ? { selector: rec.selector } : {}),
          ...(typeof rec.url === "string" ? { url: rec.url } : {}),
          ...(typeof rec.ms === "number" && Number.isFinite(rec.ms) ? { ms: rec.ms } : {}),
          ...(typeof rec.timeout_s === "number" && Number.isFinite(rec.timeout_s)
            ? { timeout_s: rec.timeout_s }
            : {}),
        });
        break;
      }
      case "upload_file": {
        if (!ref && !selector) {
          return { ok: false, error: `steps[${i}] upload_file requires ref or selector.` };
        }
        const rawPaths = Array.isArray(rec.paths)
          ? rec.paths.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
          : [];
        if (rawPaths.length === 0) {
          return { ok: false, error: `steps[${i}] upload_file requires non-empty paths.` };
        }
        const resolvedPaths: string[] = [];
        for (const p of rawPaths) {
          const resolved = resolveToolPath(p, {
            workspacePath: context.workspacePath,
            allowOutsideWorkspace: context.fullPermissionsEnabled,
          });
          if (!resolved.ok) {
            return { ok: false, error: `steps[${i}] upload_file path "${p}": ${resolved.reason}` };
          }
          context.assertPath?.(resolved.path.absolute);
          resolvedPaths.push(resolved.path.absolute);
        }
        steps.push({
          action: "upload_file",
          ...(ref ? { ref } : {}),
          ...(selector ? { selector } : {}),
          paths: resolvedPaths,
        });
        break;
      }
      case "fill_login": {
        const account =
          typeof rec.account === "string" && rec.account.trim()
            ? rec.account.trim()
            : undefined;
        const accountRef = parseRef(rec.account_ref);
        const accountSelector =
          typeof rec.account_selector === "string" && rec.account_selector.trim()
            ? rec.account_selector.trim()
            : undefined;
        const passwordRef = parseRef(rec.password_ref);
        const passwordSelector =
          typeof rec.password_selector === "string" && rec.password_selector.trim()
            ? rec.password_selector.trim()
            : undefined;
        steps.push({
          action: "fill_login",
          ...(account ? { account } : {}),
          ...(accountRef ? { account_ref: accountRef } : {}),
          ...(accountSelector ? { account_selector: accountSelector } : {}),
          ...(passwordRef ? { password_ref: passwordRef } : {}),
          ...(passwordSelector ? { password_selector: passwordSelector } : {}),
          ...(typeof rec.submit === "boolean" ? { submit: rec.submit } : {}),
        });
        break;
      }
      case "handoff": {
        const message = typeof rec.message === "string" ? rec.message.trim() : "";
        if (!message) {
          return { ok: false, error: `steps[${i}] handoff requires a user-facing message.` };
        }
        steps.push({
          action: "handoff",
          message,
          ...(typeof rec.reason === "string" && rec.reason.trim()
            ? { reason: rec.reason.trim() }
            : {}),
          ...(typeof rec.timeout_s === "number" && Number.isFinite(rec.timeout_s)
            ? { timeout_s: rec.timeout_s }
            : {}),
        });
        break;
      }
      default:
        return { ok: false, error: `steps[${i}] has unknown action "${action}".` };
    }
  }
  return { ok: true, steps };
}

// ------------------------------------------------------------------ Tool Definitions

export const browserTabsDefinition: ToolDefinition = {
  name: "browser_tabs",
  description:
    "Manage tabs in Larry's built-in conversation Browser (third pane). Always prefer the built-in browser over desktop Computer Use for web pages, localhost apps, and SaaS dashboards — it uses fast CDP element snapshots without OCR and never steals the user's OS cursor. Actions: list (inspect open tabs), open (create a new tab, optionally with url), switch (activate tab_id), close (close tab_id). Cookies and sign-ins persist globally across conversations. Before your first browser automation task, read read_knowledge(\"computer-use/browser-use\").",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: [...TAB_ACTIONS], description: "Default list." },
      url: { type: "string", description: "For open: http(s) URL or localhost address." },
      tab_id: { type: "string", description: "For switch/close: target tab ID." },
      activate: { type: "boolean", description: "For open: focus the new tab (default true)." },
    },
    additionalProperties: false,
  },
  defaultPermissionLevel: 0,
  assessRisk: readOnly((args) => !args.action || args.action === "list"),
};

export const browserTabsHandler: ToolHandler = async (args, context) => {
  const ctx = requireBrowserContext(context);
  if (!ctx.ok) return ctx.result;
  const action =
    typeof args.action === "string" && (TAB_ACTIONS as readonly string[]).includes(args.action)
      ? (args.action as (typeof TAB_ACTIONS)[number])
      : "list";
  try {
    if (action === "list") {
      const state = ctx.browser.listTabs(ctx.sessionId);
      return {
        returnCode: ToolReturnCode.Success,
        content: [{ type: "text", text: JSON.stringify(state) }],
      };
    }
    if (action === "open") {
      const url = typeof args.url === "string" ? args.url : undefined;
      const activate = args.activate !== false;
      const tab = await ctx.browser.openTab(ctx.sessionId, {
        ...(url ? { url } : {}),
        activate,
        revealPane: true,
      });
      return {
        returnCode: ToolReturnCode.Success,
        content: [{ type: "text", text: JSON.stringify({ opened: tab }) }],
      };
    }
    const tabId = typeof args.tab_id === "string" ? args.tab_id.trim() : "";
    if (!tabId) {
      return failureResult(`tab_id is required for action="${action}".`, ToolReturnCode.InvalidArguments);
    }
    if (action === "switch") {
      const tab = await ctx.browser.switchTab(ctx.sessionId, tabId);
      return {
        returnCode: ToolReturnCode.Success,
        content: [{ type: "text", text: JSON.stringify({ active: tab }) }],
      };
    }
    const res = await ctx.browser.closeTab(ctx.sessionId, tabId);
    return {
      returnCode: ToolReturnCode.Success,
      content: [{ type: "text", text: JSON.stringify(res) }],
    };
  } catch (err) {
    return failureResult(err instanceof Error ? err.message : String(err));
  }
};

export const browserNavigateDefinition: ToolDefinition = {
  name: "browser_navigate",
  description:
    "Navigate a tab in Larry's built-in Browser (goto URL, back, forward, reload), automatically opening a tab if none exists, locking the viewport with a Stop button while navigating, and returning a fresh compact CDP interactive element table (#N refs) + visible text digest without needing OCR. Set include_screenshot: true only when visual layout matters. Before your first browser task, read read_knowledge(\"computer-use/browser-use\").",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: [...NAV_ACTIONS], description: "Default goto when url is provided, else reload." },
      url: { type: "string", description: "Target http(s) URL or localhost address (for goto)." },
      tab_id: { type: "string", description: "Optional tab ID (defaults to active tab)." },
      timeout_s: { type: "number", minimum: 1, maximum: 45, description: "Load settle timeout in seconds (default 18)." },
      include_screenshot: { type: "boolean", description: "Also attach a visual screenshot (default false)." },
    },
    additionalProperties: false,
  },
  defaultPermissionLevel: 0,
};

export const browserNavigateHandler: ToolHandler = async (args, context) => {
  const ctx = requireBrowserContext(context);
  if (!ctx.ok) return ctx.result;
  const url = typeof args.url === "string" && args.url.trim() ? args.url.trim() : undefined;
  const action: (typeof NAV_ACTIONS)[number] =
    typeof args.action === "string" && (NAV_ACTIONS as readonly string[]).includes(args.action)
      ? (args.action as (typeof NAV_ACTIONS)[number])
      : url
        ? "goto"
        : "reload";
  const tabId = typeof args.tab_id === "string" && args.tab_id.trim() ? args.tab_id.trim() : undefined;
  const timeoutMs =
    typeof args.timeout_s === "number" && Number.isFinite(args.timeout_s)
      ? Math.round(args.timeout_s * 1000)
      : undefined;
  const includeScreenshot = args.include_screenshot === true;

  try {
    const res = await ctx.browser.navigate(
      ctx.sessionId,
      {
        action,
        ...(url ? { url } : {}),
        ...(tabId ? { tabId } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(includeScreenshot ? { includeScreenshot: true } : {}),
      },
      context.signal,
    );
    return {
      returnCode: ToolReturnCode.Success,
      content: await attachSnapshotParts(
        {
          tab_id: res.tab.id,
          url: res.snapshot.url,
          title: res.snapshot.title,
          action,
          ...(res.stoppedByUser ? { stopped_by_user: true } : {}),
          elements: res.snapshot.elements.length,
          duration_ms: res.snapshot.durationMs,
        },
        res.snapshot,
        context,
      ),
    };
  } catch (err) {
    if (isAbortError(err)) {
      return failureResult("Navigation aborted.", ToolReturnCode.Cancelled);
    }
    return failureResult(err instanceof Error ? err.message : String(err));
  }
};

export const browserSnapshotDefinition: ToolDefinition = {
  name: "browser_snapshot",
  description:
    "Read the current page in Larry's built-in Browser without locking user interaction. Returns a fast (~15–30ms) CDP DOM+ARIA interactive element table (`#N` handles with `table_id` for `browser_batch`, penetrating Shadow DOM & iframes) plus a visible page text digest — no OCR needed. Set include_screenshot: true when you need to inspect visual styling, charts, or canvas content. Before your first browser task, read read_knowledge(\"computer-use/browser-use\").",
  parameters: {
    type: "object",
    properties: {
      tab_id: { type: "string", description: "Optional tab ID (defaults to active tab)." },
      include_screenshot: { type: "boolean", description: "Also attach a JPEG viewport screenshot (default false)." },
      max_elements: { type: "integer", minimum: 10, maximum: 240, description: "Max interactive elements to list (default 120)." },
      max_text_chars: { type: "integer", minimum: 400, maximum: 8000, description: "Max characters of visible page text digest (default 3200)." },
    },
    additionalProperties: false,
  },
  defaultPermissionLevel: 0,
  assessRisk: readOnly(() => true),
};

export const browserSnapshotHandler: ToolHandler = async (args, context) => {
  const ctx = requireBrowserContext(context);
  if (!ctx.ok) return ctx.result;
  const tabId = typeof args.tab_id === "string" && args.tab_id.trim() ? args.tab_id.trim() : undefined;
  const includeScreenshot = args.include_screenshot === true;
  const maxElements =
    typeof args.max_elements === "number" && Number.isFinite(args.max_elements)
      ? Math.round(args.max_elements)
      : undefined;
  const maxTextChars =
    typeof args.max_text_chars === "number" && Number.isFinite(args.max_text_chars)
      ? Math.round(args.max_text_chars)
      : undefined;

  try {
    const snap = await ctx.browser.snapshot(
      ctx.sessionId,
      {
        ...(tabId ? { tabId } : {}),
        ...(includeScreenshot ? { includeScreenshot: true } : {}),
        ...(maxElements !== undefined ? { maxElements } : {}),
        ...(maxTextChars !== undefined ? { maxTextChars } : {}),
      },
      context.signal,
    );
    return {
      returnCode: ToolReturnCode.Success,
      content: await attachSnapshotParts(
        {
          tab_id: snap.tabId,
          table_id: snap.tableId,
          url: snap.url,
          title: snap.title,
          elements: snap.elements.length,
          total_found: snap.totalFound,
          truncated: snap.truncated,
          duration_ms: snap.durationMs,
        },
        snap,
        context,
      ),
    };
  } catch (err) {
    if (isAbortError(err)) {
      return failureResult("Snapshot aborted.", ToolReturnCode.Cancelled);
    }
    return failureResult(err instanceof Error ? err.message : String(err));
  }
};

export const browserBatchDefinition: ToolDefinition = {
  name: "browser_batch",
  description:
    "Execute 1–10 ordered actions inside Larry's built-in Browser via CDP (click, type, press, select, hover, scroll, wait_for, upload_file, fill_login, handoff). Automatically locks the browser viewport with a glowing border, virtual cursor, and Stop button so the user cannot accidentally interfere until stopped or finished. Prefer ref={table_id, id} from the latest browser_snapshot (fastest, zero OCR, auto-scrolls into view) or CSS selectors (including selectors from user Page Annotations). When a login page has saved credentials listed in the snapshot (`Saved logins for this origin`), use `fill_login` to auto-fill and sign in directly inside the main process without ever exposing the password to the LLM. Use a `handoff` step when no saved login exists, or when 2FA, QR login, CAPTCHAs, payment, or destructive confirmation is needed — it unlocks the page until the user clicks Continue or Stop (and any password the user enters is auto-saved for future logins). If the result contains stopped_by_user: true, STOP immediately and ask the user how to proceed. Returns completed steps, stopping reason, and a fresh browser snapshot. Before your first browser batch, read read_knowledge(\"computer-use/browser-use\").",
  parameters: {
    type: "object",
    properties: {
      tab_id: { type: "string", description: "Optional tab ID (defaults to active tab)." },
      include_screenshot: { type: "boolean", description: "Also attach a post-batch screenshot (default false)." },
      steps: {
        type: "array",
        minItems: 1,
        maxItems: MAX_BATCH_STEPS,
        items: {
          type: "object",
          properties: {
            action: {
              type: "string",
              enum: ["click", "type", "press", "select", "hover", "scroll", "wait_for", "upload_file", "fill_login", "handoff"],
            },
            ref: refSchema,
            selector: { type: "string", description: "CSS selector fallback (also penetrates open Shadow DOM)." },
            x: { type: "number", description: "Viewport X coordinate (pixels)." },
            y: { type: "number", description: "Viewport Y coordinate (pixels)." },
            button: { type: "string", enum: [...BUTTONS] },
            clicks: { type: "integer", enum: [1, 2, 3] },
            text: { type: "string", description: "Text to type (for type) or visible text to wait for (for wait_for until=text)." },
            clear: { type: "boolean", description: "For type: select-all and clear field before typing." },
            submit: { type: "boolean", description: "For type: press Enter after inserting text (default false). For fill_login: submit form after filling (default true)." },
            account: { type: "string", description: "For fill_login: optional saved account name from snapshot's saved_logins (auto-selected if only one exists for this origin)." },
            account_ref: refSchema,
            account_selector: { type: "string", description: "For fill_login: optional CSS selector for username/email input (auto-detected if omitted)." },
            password_ref: refSchema,
            password_selector: { type: "string", description: "For fill_login: optional CSS selector for password input (auto-detected if omitted)." },
            key: { type: "string", description: "For press: key name e.g. Enter, Tab, Escape, ArrowDown, Backspace, a." },
            modifiers: { type: "array", items: { type: "string", enum: [...MODIFIERS] } },
            value: { type: "string", description: "For select: <option> value." },
            label: { type: "string", description: "For select: visible <option> text." },
            direction: { type: "string", enum: [...SCROLL_DIRS] },
            delta_x: { type: "number" },
            delta_y: { type: "number" },
            until: { type: "string", enum: [...WAIT_UNTIL] },
            url: { type: "string", description: "For wait_for until=url_includes." },
            ms: { type: "number", description: "For wait_for until=ms." },
            timeout_s: { type: "number", minimum: 0.25, maximum: 600 },
            paths: { type: "array", items: { type: "string" }, description: "For upload_file: local file paths." },
            reason: { type: "string", description: "For handoff: short category e.g. login, captcha, confirm, payment." },
            message: { type: "string", description: "For handoff: clear instruction shown in the Browser banner, matching the active UI language (English by default)." },
          },
          required: ["action"],
          additionalProperties: false,
        },
      },
    },
    required: ["steps"],
    additionalProperties: false,
  },
  defaultPermissionLevel: 0,
};

export const browserBatchHandler: ToolHandler = async (args, context) => {
  const ctx = requireBrowserContext(context);
  if (!ctx.ok) return ctx.result;
  const parsed = parseBatchSteps(args.steps, context);
  if (!parsed.ok) {
    return failureResult(parsed.error, ToolReturnCode.InvalidArguments);
  }
  const tabId = typeof args.tab_id === "string" && args.tab_id.trim() ? args.tab_id.trim() : undefined;
  const includeScreenshot = args.include_screenshot === true;

  try {
    const result = await ctx.browser.runBatch(
      ctx.sessionId,
      {
        ...(tabId ? { tabId } : {}),
        steps: parsed.steps,
        ...(includeScreenshot ? { includeScreenshot: true } : {}),
      },
      {
        ...(context.signal ? { signal: context.signal } : {}),
        ...(context.requestUserAsk ? { requestUserAsk: context.requestUserAsk } : {}),
      },
    );
    const stoppedByUser =
      result.stoppedReason === "stopped_by_user" ||
      result.stoppedReason === "handoff_stopped";
    return {
      returnCode:
        result.stoppedReason === "error"
          ? ToolReturnCode.GenericFailure
          : ToolReturnCode.Success,
      content: await attachSnapshotParts(
        {
          tab_id: result.tabId,
          url: result.url,
          title: result.title,
          stopped_reason: result.stoppedReason,
          ...(stoppedByUser ? { stopped_by_user: true } : {}),
          completed: result.completed,
          skipped: result.skipped,
          ...(result.error ? { error: result.error } : {}),
        },
        result.snapshot,
        context,
      ),
      receipt: {
        kind: "browser_batch",
        outcome: result.stoppedReason,
        completed_steps: result.completed.length,
      },
    };
  } catch (err) {
    if (isAbortError(err)) {
      return failureResult("Browser batch aborted.", ToolReturnCode.Cancelled);
    }
    return failureResult(err instanceof Error ? err.message : String(err));
  }
};

export const browserEvalDefinition: ToolDefinition = {
  name: "browser_eval",
  description:
    "Evaluate a JavaScript expression in Larry's built-in Browser tab and return its JSON-serializable result (up to 16 KB). Best for extracting structured data from large tables, lists, or app state without repeated scrolling/screenshots. Prefer browser_batch for user-visible interactions (clicking, typing, form submission). Before using, read read_knowledge(\"computer-use/browser-use\").",
  parameters: {
    type: "object",
    properties: {
      expression: {
        type: "string",
        description: "JavaScript expression or IIFE returning a JSON-serializable value.",
      },
      tab_id: { type: "string", description: "Optional tab ID (defaults to active tab)." },
      timeout_s: { type: "number", minimum: 0.5, maximum: 15, description: "Timeout in seconds (default 5)." },
    },
    required: ["expression"],
    additionalProperties: false,
  },
  defaultPermissionLevel: 0,
};

export const browserEvalHandler: ToolHandler = async (args, context) => {
  const ctx = requireBrowserContext(context);
  if (!ctx.ok) return ctx.result;
  const expression = typeof args.expression === "string" ? args.expression.trim() : "";
  if (!expression) {
    return failureResult("expression is required.", ToolReturnCode.InvalidArguments);
  }
  const tabId = typeof args.tab_id === "string" && args.tab_id.trim() ? args.tab_id.trim() : undefined;
  const timeoutMs =
    typeof args.timeout_s === "number" && Number.isFinite(args.timeout_s)
      ? Math.round(args.timeout_s * 1000)
      : 5000;
  try {
    const res = await ctx.browser.evalScript(
      ctx.sessionId,
      {
        ...(tabId ? { tabId } : {}),
        expression,
        timeoutMs,
      },
      context.signal,
    );
    return {
      returnCode: ToolReturnCode.Success,
      content: [{ type: "text", text: JSON.stringify(res) }],
    };
  } catch (err) {
    if (isAbortError(err)) {
      return failureResult("Evaluation aborted.", ToolReturnCode.Cancelled);
    }
    return failureResult(err instanceof Error ? err.message : String(err));
  }
};

export const browserUseTools: ReadonlyArray<{
  definition: ToolDefinition;
  handler: ToolHandler;
}> = [
  { definition: browserTabsDefinition, handler: browserTabsHandler },
  { definition: browserNavigateDefinition, handler: browserNavigateHandler },
  { definition: browserSnapshotDefinition, handler: browserSnapshotHandler },
  { definition: browserBatchDefinition, handler: browserBatchHandler },
  { definition: browserEvalDefinition, handler: browserEvalHandler },
];
