import { loadHookConfigs } from "../../hooks/config.js";
import { matchesHookMatcher } from "../../hooks/matcher.js";
import { createHookRunner } from "../../hooks/runner.js";
import type { PluginEvent } from "../../plugins/types.js";
import type {
  BrowserTabNotificationPayload,
  BrowserWebNotificationAction,
  BrowserWebNotificationDecision,
  BrowserWebNotificationEvent,
  BrowserWebNotificationSource,
} from "../../shared/browser.js";

const MAX_ID_LEN = 128;
const MAX_TITLE_LEN = 512;
const MAX_BODY_LEN = 4_096;
const MAX_URL_LEN = 2_048;
const MAX_TAG_LEN = 256;
const MAX_LANG_LEN = 32;
const MAX_DATA_BYTES = 16 * 1024;
const DEFAULT_BLOCKING_HOOK_TIMEOUT_MS = 1_500;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clipString(value: unknown, maxLen: number): string {
  if (typeof value !== "string") return "";
  return value.length > maxLen ? value.slice(0, maxLen) : value;
}

function normalizeHttpOrigin(raw: unknown): { origin: string; host: string } | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!parsed.hostname) return null;
    return {
      origin: parsed.origin,
      host: parsed.host.toLowerCase(),
    };
  } catch {
    return null;
  }
}

function sanitizeIconUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_LEN) return undefined;
  if (/^data:image\//i.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
  } catch {
    // Ignore invalid icon URLs.
  }
  return undefined;
}

function sanitizeNotificationData(raw: unknown): unknown {
  if (raw === undefined || raw === null) return undefined;
  try {
    const serialized = JSON.stringify(raw);
    if (!serialized || Buffer.byteLength(serialized, "utf8") > MAX_DATA_BYTES) {
      return undefined;
    }
    return JSON.parse(serialized) as unknown;
  } catch {
    return undefined;
  }
}

export function parseBrowserTabNotificationPayload(
  raw: unknown,
): (BrowserTabNotificationPayload & { host: string }) | null {
  if (!isRecord(raw)) return null;

  const action: BrowserWebNotificationAction | null =
    raw.action === "show" || raw.action === "click" || raw.action === "close"
      ? raw.action
      : null;
  if (!action) return null;

  const source: BrowserWebNotificationSource =
    raw.source === "service_worker" ? "service_worker" : "notification";

  const originInfo = normalizeHttpOrigin(raw.origin);
  if (!originInfo) return null;

  const notificationId = clipString(raw.notificationId, MAX_ID_LEN).trim();
  if (!notificationId) return null;

  const url = clipString(raw.url, MAX_URL_LEN).trim() || originInfo.origin;
  const pageTitle = clipString(raw.pageTitle, MAX_TITLE_LEN).trim();
  const title = clipString(raw.title, MAX_TITLE_LEN);
  const body = clipString(raw.body, MAX_BODY_LEN);
  const tag = clipString(raw.tag, MAX_TAG_LEN).trim() || undefined;
  const icon = sanitizeIconUrl(raw.icon);
  const lang = clipString(raw.lang, MAX_LANG_LEN).trim() || undefined;
  const dir =
    raw.dir === "auto" || raw.dir === "ltr" || raw.dir === "rtl"
      ? raw.dir
      : undefined;
  const data = sanitizeNotificationData(raw.data);
  const tsRaw = Number(raw.timestamp);
  const timestamp =
    Number.isFinite(tsRaw) && tsRaw > 0 ? Math.floor(tsRaw) : Date.now();

  return {
    notificationId,
    action,
    source,
    origin: originInfo.origin,
    host: originInfo.host,
    url,
    pageTitle,
    title,
    body,
    ...(tag ? { tag } : {}),
    ...(icon ? { icon } : {}),
    ...(typeof raw.silent === "boolean" ? { silent: raw.silent } : {}),
    ...(typeof raw.requireInteraction === "boolean"
      ? { requireInteraction: raw.requireInteraction }
      : {}),
    ...(lang ? { lang } : {}),
    ...(dir ? { dir } : {}),
    ...(data !== undefined ? { data } : {}),
    timestamp,
  };
}

export function buildBrowserNotificationHookPayload(
  event: BrowserWebNotificationEvent,
): Record<string, unknown> {
  return {
    notification_id: event.notificationId,
    action: event.action,
    source: event.source,
    origin: event.origin,
    host: event.host,
    url: event.url,
    page_title: event.pageTitle,
    tab_id: event.tabId,
    is_popup: event.isPopup,
    title: event.title,
    body: event.body,
    ...(event.tag ? { tag: event.tag } : {}),
    ...(event.icon ? { icon: event.icon } : {}),
    ...(event.silent !== undefined ? { silent: event.silent } : {}),
    ...(event.requireInteraction !== undefined
      ? { require_interaction: event.requireInteraction }
      : {}),
    ...(event.lang ? { lang: event.lang } : {}),
    ...(event.dir ? { dir: event.dir } : {}),
    ...(event.data !== undefined ? { data: event.data } : {}),
    timestamp: event.timestamp,
  };
}

export async function dispatchBrowserWebNotification(input: {
  event: BrowserWebNotificationEvent;
  userDataRoot: string;
  workspacePath: string;
  workspaceId?: string | null;
  dispatchPluginEvent: (event: PluginEvent) => Promise<void>;
  blockingTimeoutMs?: number;
}): Promise<BrowserWebNotificationDecision> {
  const { event, userDataRoot, workspacePath, workspaceId, dispatchPluginEvent } = input;
  const timeoutMs = input.blockingTimeoutMs ?? DEFAULT_BLOCKING_HOOK_TIMEOUT_MS;

  const emitPluginEvent = (suppressed?: boolean): void => {
    const payload: Record<string, unknown> = {
      notificationId: event.notificationId,
      action: event.action,
      source: event.source,
      origin: event.origin,
      host: event.host,
      url: event.url,
      pageTitle: event.pageTitle,
      tabId: event.tabId,
      isPopup: event.isPopup,
      title: event.title,
      body: event.body,
      ...(event.tag ? { tag: event.tag } : {}),
      ...(event.icon ? { icon: event.icon } : {}),
      ...(event.silent !== undefined ? { silent: event.silent } : {}),
      ...(event.requireInteraction !== undefined
        ? { requireInteraction: event.requireInteraction }
        : {}),
      ...(event.lang ? { lang: event.lang } : {}),
      ...(event.dir ? { dir: event.dir } : {}),
      ...(event.data !== undefined ? { data: event.data } : {}),
      timestamp: event.timestamp,
      ...(suppressed !== undefined ? { suppressed } : {}),
    };
    void dispatchPluginEvent({
      topic: "browser.notification",
      ...(event.sessionId ? { sessionId: event.sessionId } : {}),
      ...(workspaceId ? { workspaceId } : {}),
      payload,
    }).catch(() => undefined);
  };

  // Lifecycle follow-up events ("click" / "close") are non-blocking observations.
  if (event.action !== "show") {
    emitPluginEvent();
    return { allowNative: true };
  }

  let suppressed = false;
  let suppressReason: string | undefined;

  try {
    const loaded = await loadHookConfigs({ userDataRoot, workspacePath });
    const items = loaded.disableAllHooks
      ? []
      : (loaded.byEvent.get("BrowserNotification") ?? []);

    const matcherCandidates = [
      event.origin,
      event.host,
      event.url,
      event.title,
      event.tag ?? "",
    ].filter((s) => s.trim().length > 0);

    const activeMatching = items.filter((item) => {
      if (!item.enabled || !item.trusted) return false;
      if (item.source === "plugin" && item.canObserve !== true && item.canIntercept !== true) {
        return false;
      }
      return matchesHookMatcher(item.matcher, matcherCandidates);
    });

    if (activeMatching.length > 0) {
      const hasBlockingHook = activeMatching.some(
        (item) => item.source !== "plugin" || item.canIntercept === true,
      );
      const hookPayload = buildBrowserNotificationHookPayload(event);
      const runner = createHookRunner({
        userDataRoot,
        workspacePath,
        ...(event.sessionId ? { sessionId: event.sessionId } : {}),
      });

      if (hasBlockingHook) {
        let timer: ReturnType<typeof setTimeout> | null = null;
        try {
          const merged = await Promise.race([
            runner.run("BrowserNotification", hookPayload),
            new Promise<null>((resolve) => {
              timer = setTimeout(() => resolve(null), timeoutMs);
              timer.unref?.();
            }),
          ]);
          if (merged && merged.decision === "block") {
            suppressed = true;
            suppressReason = merged.reason;
          }
        } catch {
          // Fail-open on hook execution error so webpage notifications never break.
        } finally {
          if (timer) clearTimeout(timer);
        }
      } else {
        // Observe-only hooks run asynchronously with zero delay to the native notification.
        void runner.run("BrowserNotification", hookPayload).catch(() => undefined);
      }
    }
  } catch {
    // Fail-open on config/hook load errors.
  }

  emitPluginEvent(suppressed);

  return {
    allowNative: !suppressed,
    suppressedByHook: suppressed,
    ...(suppressReason ? { reason: suppressReason } : {}),
  };
}
