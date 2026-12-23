/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { ipcRenderer, webFrame } from "electron";
import type {
  BROWSER_TAB_LOGIN_EVENT_CHANNEL,
  BROWSER_TAB_NOTIFICATION_CHANNEL,
  BROWSER_TAB_NOTIFICATION_EVENT_CHANNEL,
  BROWSER_TAB_PLUGIN_COMMAND_CHANNEL,
  BROWSER_TAB_PLUGIN_COMMAND_RESULT_CHANNEL,
  BROWSER_TAB_PLUGIN_INJECT_CHANNEL,
  BROWSER_TAB_PLUGIN_SIGNAL_CHANNEL,
  BROWSER_TAB_PLUGIN_UNINJECT_CHANNEL,
  BrowserTabLoginEvent,
  BrowserTabNotificationPayload,
  BrowserTabPluginCommandPayload,
  BrowserTabPluginCommandResultPayload,
  BrowserTabPluginInjectPayload,
  BrowserTabPluginSignalPayload,
  BrowserTabPluginUninjectPayload,
  BrowserWebNotificationDecision,
} from "../shared/browser.js";

// Keep preload self-contained (zero relative chunk imports) for Electron sandbox: true.
const TAB_LOGIN_EVENT_CHANNEL: typeof BROWSER_TAB_LOGIN_EVENT_CHANNEL =
  "browser:tab:loginEvent";
const TAB_NOTIFICATION_CHANNEL: typeof BROWSER_TAB_NOTIFICATION_CHANNEL =
  "browser:tab:notification";
const TAB_NOTIFICATION_EVENT_CHANNEL: typeof BROWSER_TAB_NOTIFICATION_EVENT_CHANNEL =
  "browser:tab:notificationEvent";
const TAB_PLUGIN_SIGNAL_CHANNEL: typeof BROWSER_TAB_PLUGIN_SIGNAL_CHANNEL =
  "browser:tab:pluginSignal";
const TAB_PLUGIN_INJECT_CHANNEL: typeof BROWSER_TAB_PLUGIN_INJECT_CHANNEL =
  "browser:tab:pluginInject";
const TAB_PLUGIN_UNINJECT_CHANNEL: typeof BROWSER_TAB_PLUGIN_UNINJECT_CHANNEL =
  "browser:tab:pluginUninject";
const TAB_PLUGIN_COMMAND_CHANNEL: typeof BROWSER_TAB_PLUGIN_COMMAND_CHANNEL =
  "browser:tab:pluginCommand";
const TAB_PLUGIN_COMMAND_RESULT_CHANNEL: typeof BROWSER_TAB_PLUGIN_COMMAND_RESULT_CHANNEL =
  "browser:tab:pluginCommandResult";

const OTP_LIKE_RE =
  /\b(otp|totp|2fa|mfa|pin|captcha|verify|verification|sms|passcode|one[-_ ]?time)\b|验证码|动态码|短信码|安全码/i;

const ACCOUNT_LIKE_RE =
  /\b(user(name)?|e?mail|login|account|identifier|phone|mobile|member|uid|handle|passport)\b|账号|帐号|邮箱|手机|用户名|登录名/i;

const SUBMIT_LIKE_RE =
  /\b(log\s*in|sign\s*in|submit|continue|next|enter|confirm|verify|go)\b|登录|登陆|提交|下一步|继续|确认/i;

const AUTH_ERROR_TEXT_RE =
  /\b(invalid|incorrect|wrong\s+(password|username|email|credentials)|login\s+failed|sign[- ]?in\s+failed|authentication\s+failed|unauthorized|bad\s+credentials|try\s+again)\b|密码错误|账号或密码|用户名或密码|登录失败|认证失败|密码不正确/i;

let lastFormStateKey = "";
let lastRememberedOrigin = "";
let lastRememberedAccount = "";
let accountInputTimer: ReturnType<typeof setTimeout> | null = null;
let formStateTimer: ReturnType<typeof setTimeout> | null = null;
let stopPostSubmitWatch: (() => void) | null = null;

function currentOrigin(): string | null {
  try {
    const loc = window.location;
    if (!loc || (loc.protocol !== "https:" && loc.protocol !== "http:")) return null;
    if (!loc.origin || loc.origin === "null") return null;
    return loc.origin;
  } catch {
    return null;
  }
}

function sendLoginEvent(event: BrowserTabLoginEvent): void {
  try {
    ipcRenderer.send(TAB_LOGIN_EVENT_CHANNEL, event);
  } catch {
  }
}

function fieldHints(el: HTMLInputElement): string {
  const parts = [
    el.getAttribute("autocomplete") || "",
    el.getAttribute("name") || "",
    el.id || "",
    el.getAttribute("placeholder") || "",
    el.getAttribute("aria-label") || "",
  ];
  if (el.labels && el.labels.length > 0) {
    for (const lbl of Array.from(el.labels)) {
      if (lbl.textContent) parts.push(lbl.textContent);
    }
  }
  return parts.join(" ").trim();
}

function isVisibleElement(el: Element | null): el is HTMLElement {
  if (!el || !(el instanceof HTMLElement) || !el.isConnected) return false;
  if (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true") return false;
  try {
    const cs = window.getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || Number.parseFloat(cs.opacity || "1") <= 0.01) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width >= 2 && rect.height >= 2;
  } catch {
    return false;
  }
}

function isOtpLikeInput(el: HTMLInputElement): boolean {
  const ac = (el.getAttribute("autocomplete") || "").toLowerCase();
  if (ac.includes("one-time-code")) return true;
  if (el.maxLength > 0 && el.maxLength <= 6 && (el.inputMode === "numeric" || el.type === "tel")) {
    return true;
  }
  return OTP_LIKE_RE.test(fieldHints(el));
}

function isVisiblePasswordInput(el: HTMLInputElement): boolean {
  if (el.disabled) return false;
  if ((el.type || "").toLowerCase() !== "password") return false;
  if (isOtpLikeInput(el)) return false;
  return isVisibleElement(el);
}

function isAccountCandidateInput(el: HTMLInputElement, allowHidden: boolean): boolean {
  if (el.disabled) return false;
  const type = (el.type || "text").toLowerCase();
  if (
    type === "password" ||
    type === "checkbox" ||
    type === "radio" ||
    type === "submit" ||
    type === "button" ||
    type === "reset" ||
    type === "file" ||
    type === "image" ||
    type === "range" ||
    type === "color" ||
    type === "search"
  ) {
    return false;
  }
  if (type === "hidden" && !allowHidden) return false;
  if (el.getAttribute("role") === "searchbox") return false;
  if (isOtpLikeInput(el)) return false;
  if (type === "hidden") {
    const ac = (el.getAttribute("autocomplete") || "").toLowerCase();
    return ac.includes("username") || ac.includes("email") || ACCOUNT_LIKE_RE.test(fieldHints(el));
  }
  if (!isVisibleElement(el)) return false;
  if (type === "email") return true;
  const ac = (el.getAttribute("autocomplete") || "").toLowerCase();
  if (ac.includes("username") || ac.includes("email")) return true;
  return ACCOUNT_LIKE_RE.test(fieldHints(el));
}

function collectInputsDeep(root: ParentNode, out: HTMLInputElement[] = []): HTMLInputElement[] {
  const nodes = root.querySelectorAll("*");
  for (const node of Array.from(nodes)) {
    if (node instanceof HTMLInputElement) {
      out.push(node);
    }
    const sr = (node as HTMLElement).shadowRoot;
    if (sr) {
      collectInputsDeep(sr, out);
    }
  }
  return out;
}

function findScopeContainer(start: Element | null): ParentNode {
  if (!start) return document;
  const form = start.closest("form");
  if (form) return form;
  let cur: Element | null = start;
  for (let depth = 0; depth < 6 && cur; depth += 1) {
    if (cur.querySelector && cur.querySelector('input[type="password"]')) {
      const inputs = collectInputsDeep(cur);
      const hasNonPw = inputs.some((inp) => (inp.type || "text").toLowerCase() !== "password");
      if (hasNonPw) return cur;
    }
    cur = cur.parentElement;
  }
  return document;
}

function extractAccountForPassword(pwInput: HTMLInputElement, scope: ParentNode): string {
  const inputs = collectInputsDeep(scope);
  const pwIdx = inputs.indexOf(pwInput);
  const beforePw = pwIdx >= 0 ? inputs.slice(0, pwIdx) : inputs;

  // 1. Explicit visible account-like input preceding password in scope
  for (let i = beforePw.length - 1; i >= 0; i -= 1) {
    const inp = beforePw[i]!;
    if (isAccountCandidateInput(inp, false) && inp.value.trim()) {
      return inp.value.trim();
    }
  }

  // 2. Fallback: any visible text/email/tel input preceding password in same form/scope
  for (let i = beforePw.length - 1; i >= 0; i -= 1) {
    const inp = beforePw[i]!;
    const type = (inp.type || "text").toLowerCase();
    if (
      !inp.disabled &&
      (type === "text" || type === "email" || type === "tel") &&
      !isOtpLikeInput(inp) &&
      inp.getAttribute("role") !== "searchbox" &&
      isVisibleElement(inp) &&
      inp.value.trim()
    ) {
      return inp.value.trim();
    }
  }

  // 3. Hidden/readonly username input in same form (common in 2-step login pages)
  for (const inp of inputs) {
    if (isAccountCandidateInput(inp, true) && inp.value.trim()) {
      return inp.value.trim();
    }
  }

  // 4. Remembered account from step 1 on same origin
  const origin = currentOrigin();
  if (origin && lastRememberedOrigin === origin && lastRememberedAccount) {
    return lastRememberedAccount;
  }
  return "";
}

function hasVisibleAuthError(scope: ParentNode): boolean {
  const candidates = scope.querySelectorAll(
    '[role="alert"], [aria-live="assertive"], [aria-live="polite"], .error, .alert-danger, .alert-error, .invalid-feedback, [data-testid*="error"]',
  );
  for (const el of Array.from(candidates)) {
    if (!isVisibleElement(el)) continue;
    const text = (el.textContent || "").trim();
    if (text && text.length <= 240 && AUTH_ERROR_TEXT_RE.test(text)) {
      return true;
    }
  }
  return false;
}

function startPostSubmitWatcher(pwInput: HTMLInputElement, scope: ParentNode, origin: string): void {
  stopPostSubmitWatch?.();
  const startedAt = Date.now();
  const initialHadError = hasVisibleAuthError(scope);
  let settled = false;

  const stop = (): void => {
    if (settled) return;
    settled = true;
    clearInterval(timer);
    observer?.disconnect();
    if (stopPostSubmitWatch === stop) {
      stopPostSubmitWatch = null;
    }
  };

  const check = (): void => {
    if (settled) return;
    if (Date.now() - startedAt > 10_000) {
      stop();
      return;
    }
    const url = window.location.href;
    if (!isVisiblePasswordInput(pwInput)) {
      sendLoginEvent({ type: "form_gone", origin, url });
      stop();
      return;
    }
    if (pwInput.value === "") {
      sendLoginEvent({ type: "form_error", origin, url });
      stop();
      return;
    }
    if (!initialHadError && hasVisibleAuthError(scope)) {
      sendLoginEvent({ type: "form_error", origin, url });
      stop();
    }
  };

  const observer =
    typeof MutationObserver !== "undefined" && document.documentElement
      ? new MutationObserver(() => check())
      : null;
  observer?.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["style", "class", "hidden", "aria-hidden", "type", "disabled"],
  });
  const timer = setInterval(check, 250);
  stopPostSubmitWatch = stop;
}

function emitLoginCandidateFrom(triggerElement: Element | null): void {
  const origin = currentOrigin();
  if (!origin) return;

  const scope = findScopeContainer(triggerElement);
  const allInputs = collectInputsDeep(scope);
  const visiblePasswords = allInputs.filter(isVisiblePasswordInput);
  if (visiblePasswords.length === 0) return;

  const nonEmptyPasswords = visiblePasswords.filter((pw) => pw.value.length > 0);
  if (nonEmptyPasswords.length === 0) return;

  // Reject change-password or mismatched confirm-password forms (2+ distinct password values)
  const uniquePasswordValues = new Set(nonEmptyPasswords.map((pw) => pw.value));
  if (uniquePasswordValues.size > 1) return;

  const primaryPw = nonEmptyPasswords[0]!;
  const password = primaryPw.value;
  if (!password || password.length > 4096) return;

  const account = extractAccountForPassword(primaryPw, scope);
  sendLoginEvent({
    type: "candidate",
    origin,
    url: window.location.href,
    account,
    password,
  });
  startPostSubmitWatcher(primaryPw, scope, origin);
}

function reportFormStateNow(): void {
  const origin = currentOrigin();
  if (!origin) return;
  const inputs = document.documentElement ? collectInputsDeep(document) : [];
  const hasPasswordField = inputs.some(isVisiblePasswordInput);
  const key = `${origin}|${hasPasswordField ? 1 : 0}`;
  if (key === lastFormStateKey) return;
  lastFormStateKey = key;
  sendLoginEvent({
    type: "form_state",
    origin,
    url: window.location.href,
    hasPasswordField,
  });
}

function scheduleFormStateCheck(): void {
  if (formStateTimer) clearTimeout(formStateTimer);
  formStateTimer = setTimeout(() => {
    formStateTimer = null;
    reportFormStateNow();
  }, 180);
}

function rememberAccountInput(target: EventTarget | null): void {
  if (!(target instanceof HTMLInputElement)) return;
  if (!isAccountCandidateInput(target, false)) return;
  const origin = currentOrigin();
  const value = target.value.trim();
  if (!origin || !value || value.length > 512) return;
  lastRememberedOrigin = origin;
  lastRememberedAccount = value;
  if (accountInputTimer) clearTimeout(accountInputTimer);
  accountInputTimer = setTimeout(() => {
    accountInputTimer = null;
    sendLoginEvent({ type: "account_input", origin, account: value });
  }, 220);
}

function isLikelySubmitButton(el: Element | null): HTMLElement | null {
  if (!el || !(el instanceof Element)) return null;
  const btn = el.closest<HTMLElement>(
    'button, input[type="submit"], input[type="button"], [role="button"], a',
  );
  if (!btn) return null;
  if (btn instanceof HTMLButtonElement && btn.type === "submit") {
    return btn;
  }
  if (btn instanceof HTMLInputElement && btn.type === "submit") {
    return btn;
  }
  const label = (
    btn.getAttribute("aria-label") ||
    btn.textContent ||
    (btn instanceof HTMLInputElement ? btn.value : "") ||
    ""
  ).trim();
  return SUBMIT_LIKE_RE.test(label) ? btn : null;
}

function eventTargetElement(ev: Event): Element | null {
  const path = typeof ev.composedPath === "function" ? ev.composedPath() : null;
  const first = path && path.length > 0 ? path[0] : ev.target;
  return first instanceof Element ? first : null;
}

window.addEventListener(
  "input",
  (ev) => rememberAccountInput(eventTargetElement(ev)),
  true,
);

window.addEventListener(
  "change",
  (ev) => rememberAccountInput(eventTargetElement(ev)),
  true,
);

window.addEventListener(
  "submit",
  (ev) => {
    emitLoginCandidateFrom(eventTargetElement(ev));
  },
  true,
);

window.addEventListener(
  "click",
  (ev) => {
    const btn = isLikelySubmitButton(eventTargetElement(ev));
    if (!btn) return;
    emitLoginCandidateFrom(btn);
  },
  true,
);

window.addEventListener(
  "keydown",
  (ev) => {
    if (ev.key !== "Enter") return;
    const target = eventTargetElement(ev);
    if (!target) return;
    if (target instanceof HTMLInputElement && (target.type || "").toLowerCase() === "password") {
      emitLoginCandidateFrom(target);
    } else if (target.closest("form")) {
      emitLoginCandidateFrom(target);
    }
  },
  true,
);

window.addEventListener("DOMContentLoaded", () => {
  reportFormStateNow();
  if (typeof MutationObserver !== "undefined" && document.documentElement) {
    const observer = new MutationObserver(() => scheduleFormStateCheck());
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["type", "hidden", "style", "class"],
    });
  }
});

window.addEventListener("pageshow", () => {
  lastFormStateKey = "";
  reportFormStateNow();
});

window.addEventListener("hashchange", () => scheduleFormStateCheck());
window.addEventListener("popstate", () => scheduleFormStateCheck());

// ---- Web Notification capture & hook bridge (main world <-> isolated preload) ----

function generateBridgeToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

const NOTIF_BRIDGE_TOKEN = generateBridgeToken();

function buildMainWorldNotificationHookScript(token: string): string {
  const tokenJson = JSON.stringify(token);
  return `(() => {
    try {
      if (window.__larryWebNotifHooked) return;
      Object.defineProperty(window, "__larryWebNotifHooked", { value: true, configurable: false });
      const TOKEN = ${tokenJson};
      let seq = 0;
      const pending = new Map();

      window.addEventListener("message", (ev) => {
        if (ev.source !== window) return;
        const msg = ev.data;
        if (!msg || typeof msg !== "object" || msg.__larryNotifToken !== TOKEN || msg.dir !== "toPage") return;
        const entry = pending.get(msg.id);
        if (!entry) return;
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        entry.resolve(msg.allowNative !== false);
      });

      function safeCloneData(raw) {
        if (raw === undefined || raw === null) return undefined;
        try {
          const text = JSON.stringify(raw);
          if (!text || text.length > 16384) return undefined;
          return JSON.parse(text);
        } catch {
          return undefined;
        }
      }

      function resolveIcon(raw) {
        if (typeof raw !== "string" || !raw.trim()) return undefined;
        try {
          return new URL(raw.trim(), window.location.href).href;
        } catch {
          return undefined;
        }
      }

      function makePayload(id, action, source, title, opts) {
        const o = opts && typeof opts === "object" ? opts : {};
        const origin = window.location && (window.location.protocol === "http:" || window.location.protocol === "https:")
          ? window.location.origin
          : "";
        return {
          notificationId: id,
          action,
          source,
          origin,
          url: window.location ? String(window.location.href || "") : "",
          pageTitle: typeof document !== "undefined" ? String(document.title || "") : "",
          title: String(title ?? ""),
          body: typeof o.body === "string" ? o.body : "",
          tag: typeof o.tag === "string" && o.tag ? o.tag : undefined,
          icon: resolveIcon(o.icon),
          silent: typeof o.silent === "boolean" ? o.silent : undefined,
          requireInteraction: typeof o.requireInteraction === "boolean" ? o.requireInteraction : undefined,
          lang: typeof o.lang === "string" && o.lang ? o.lang : undefined,
          dir: o.dir === "auto" || o.dir === "ltr" || o.dir === "rtl" ? o.dir : undefined,
          data: safeCloneData(o.data),
          timestamp: Date.now(),
        };
      }

      function askPreloadShow(payload) {
        if (!payload.origin) return Promise.resolve(true);
        return new Promise((resolve) => {
          const id = payload.notificationId;
          const timer = setTimeout(() => {
            if (pending.delete(id)) resolve(true);
          }, 2000);
          pending.set(id, { resolve, timer });
          window.postMessage({ __larryNotifToken: TOKEN, dir: "toPreload", kind: "show", payload }, "*");
        });
      }

      function notifyPreloadEvent(payload) {
        if (!payload.origin) return;
        window.postMessage({ __larryNotifToken: TOKEN, dir: "toPreload", kind: "event", payload }, "*");
      }

      const NativeNotification = window.Notification;
      if (typeof NativeNotification === "function") {
        function LarryNotification(title, options) {
          if (!(this instanceof LarryNotification)) {
            throw new TypeError("Failed to construct 'Notification': Please use the 'new' operator.");
          }
          const opts = options && typeof options === "object" ? options : {};
          const id = "bn_" + Date.now().toString(36) + "_" + (++seq).toString(36);
          const listeners = new Map();
          let nativeInst = null;
          let closed = false;
          let closeSent = false;

          const self = this;
          self.title = String(title ?? "");
          self.body = typeof opts.body === "string" ? opts.body : "";
          self.tag = typeof opts.tag === "string" ? opts.tag : "";
          self.icon = resolveIcon(opts.icon) || "";
          self.silent = Boolean(opts.silent);
          self.requireInteraction = Boolean(opts.requireInteraction);
          self.dir = opts.dir === "ltr" || opts.dir === "rtl" ? opts.dir : "auto";
          self.lang = typeof opts.lang === "string" ? opts.lang : "";
          self.data = opts.data ?? null;
          self.onclick = null;
          self.onshow = null;
          self.onclose = null;
          self.onerror = null;

          const emit = (type, evObj) => {
            const event = evObj || new Event(type);
            const prop = self["on" + type];
            if (typeof prop === "function") {
              try { prop.call(self, event); } catch {}
            }
            const set = listeners.get(type);
            if (set) {
              for (const fn of Array.from(set)) {
                try {
                  if (typeof fn === "function") fn.call(self, event);
                  else if (fn && typeof fn.handleEvent === "function") fn.handleEvent(event);
                } catch {}
              }
            }
          };

          self.addEventListener = (type, listener) => {
            if (!listener) return;
            let set = listeners.get(type);
            if (!set) { set = new Set(); listeners.set(type, set); }
            set.add(listener);
          };
          self.removeEventListener = (type, listener) => {
            const set = listeners.get(type);
            if (set) set.delete(listener);
          };
          self.dispatchEvent = (event) => {
            if (event && event.type) emit(event.type, event);
            return true;
          };
          self.close = () => {
            closed = true;
            if (nativeInst) {
              try { nativeInst.close(); } catch {}
            } else if (!closeSent) {
              closeSent = true;
              notifyPreloadEvent(makePayload(id, "close", "notification", title, opts));
              emit("close");
            }
          };

          const showPayload = makePayload(id, "show", "notification", title, opts);
          void askPreloadShow(showPayload).then((allowNative) => {
            if (closed) return;
            if (!allowNative) {
              emit("show");
              return;
            }
            try {
              nativeInst = new NativeNotification(title, options);
              nativeInst.addEventListener("show", (ev) => emit("show", ev));
              nativeInst.addEventListener("click", (ev) => {
                notifyPreloadEvent(makePayload(id, "click", "notification", title, opts));
                emit("click", ev);
              });
              nativeInst.addEventListener("close", (ev) => {
                if (!closeSent) {
                  closeSent = true;
                  notifyPreloadEvent(makePayload(id, "close", "notification", title, opts));
                }
                emit("close", ev);
              });
              nativeInst.addEventListener("error", (ev) => emit("error", ev));
            } catch {
              emit("error");
            }
          });
        }

        Object.defineProperty(LarryNotification, "permission", {
          get() { return NativeNotification.permission; },
          enumerable: true,
          configurable: true,
        });
        if ("maxActions" in NativeNotification) {
          Object.defineProperty(LarryNotification, "maxActions", {
            get() { return NativeNotification.maxActions; },
            enumerable: true,
            configurable: true,
          });
        }
        LarryNotification.requestPermission = function (cb) {
          return NativeNotification.requestPermission(cb);
        };
        LarryNotification.prototype = NativeNotification.prototype;
        Object.defineProperty(window, "Notification", {
          value: LarryNotification,
          configurable: true,
          writable: true,
        });
      }

      if (
        typeof ServiceWorkerRegistration === "function" &&
        ServiceWorkerRegistration.prototype &&
        typeof ServiceWorkerRegistration.prototype.showNotification === "function"
      ) {
        const origShow = ServiceWorkerRegistration.prototype.showNotification;
        ServiceWorkerRegistration.prototype.showNotification = async function (title, options) {
          const id = "bn_sw_" + Date.now().toString(36) + "_" + (++seq).toString(36);
          const payload = makePayload(id, "show", "service_worker", title, options);
          const allowNative = await askPreloadShow(payload);
          if (!allowNative) return;
          return origShow.call(this, title, options);
        };
      }
    } catch {}
  })();`;
}

window.addEventListener("message", (event) => {
  if (event.source !== window) return;
  const msg = event.data as
    | {
        __larryNotifToken?: string;
        dir?: string;
        kind?: string;
        payload?: BrowserTabNotificationPayload;
      }
    | null
    | undefined;
  if (
    !msg ||
    typeof msg !== "object" ||
    msg.__larryNotifToken !== NOTIF_BRIDGE_TOKEN ||
    msg.dir !== "toPreload" ||
    !msg.payload
  ) {
    return;
  }
  const payload = msg.payload;
  if (msg.kind === "show") {
    void ipcRenderer
      .invoke(TAB_NOTIFICATION_CHANNEL, payload)
      .then((res: BrowserWebNotificationDecision | undefined) => {
        window.postMessage(
          {
            __larryNotifToken: NOTIF_BRIDGE_TOKEN,
            dir: "toPage",
            id: payload.notificationId,
            allowNative: res?.allowNative !== false,
          },
          "*",
        );
      })
      .catch(() => {
        window.postMessage(
          {
            __larryNotifToken: NOTIF_BRIDGE_TOKEN,
            dir: "toPage",
            id: payload.notificationId,
            allowNative: true,
          },
          "*",
        );
      });
  } else if (msg.kind === "event") {
    try {
      ipcRenderer.send(TAB_NOTIFICATION_EVENT_CHANNEL, payload);
    } catch {
      // Ignore torn-down IPC channel.
    }
  }
});

void webFrame
  .executeJavaScript(buildMainWorldNotificationHookScript(NOTIF_BRIDGE_TOKEN))
  .catch(() => undefined);

// ------------------------------------------------------------------ Plugin Browser Injections

type ActivePluginInjection = {
  key: string;
  pluginDir: string;
  injectionId: string;
  sha256: string;
  world: "main" | "isolated";
  token: string;
};

const activePluginInjections = new Map<string, ActivePluginInjection>();
const tokenToPluginInjection = new Map<string, ActivePluginInjection>();
let nextIsolatedPluginWorldId = 900;

function pluginInjectionKey(pluginDir: string, injectionId: string): string {
  return `${pluginDir}:${injectionId}`;
}

function buildPluginInjectionWrapperScript(
  token: string,
  pluginDir: string,
  injectionId: string,
  code: string,
): string {
  const tokenJson = JSON.stringify(token);
  const pluginDirJson = JSON.stringify(pluginDir);
  const injectionIdJson = JSON.stringify(injectionId);
  return `(() => {
    const TOKEN = ${tokenJson};
    const PLUGIN_DIR = ${pluginDirJson};
    const INJECTION_ID = ${injectionIdJson};
    let disposed = false;
    const commandHandlers = [];
    const disposeHandlers = [];

    function safeClone(raw, maxLen) {
      if (raw === undefined) return undefined;
      try {
        const text = JSON.stringify(raw);
        if (text === undefined) return undefined;
        if (text.length > maxLen) return undefined;
        return JSON.parse(text);
      } catch {
        return undefined;
      }
    }

    function onWindowMessage(ev) {
      if (disposed || ev.source !== window) return;
      const msg = ev.data;
      if (
        !msg ||
        typeof msg !== "object" ||
        msg.__larryPluginToken !== TOKEN ||
        msg.dir !== "toPage"
      ) {
        return;
      }
      if (msg.action === "dispose") {
        disposed = true;
        window.removeEventListener("message", onWindowMessage);
        const fns = disposeHandlers.splice(0, disposeHandlers.length);
        for (let i = 0; i < fns.length; i += 1) {
          try { fns[i](); } catch {}
        }
        return;
      }
      if (
        msg.action === "command" &&
        typeof msg.requestId === "string" &&
        typeof msg.command === "string"
      ) {
        const reqId = msg.requestId;
        const cmd = msg.command;
        const payload = msg.payload;
        const reply = (ok, result, error) => {
          try {
            window.postMessage(
              {
                __larryPluginToken: TOKEN,
                dir: "toPreload",
                action: "commandResult",
                requestId: reqId,
                ok: Boolean(ok),
                ...(ok
                  ? { result: safeClone(result, 262144) }
                  : { error: String(error || "Command failed").slice(0, 1000) }),
              },
              "*",
            );
          } catch {}
        };
        const handler = commandHandlers[commandHandlers.length - 1];
        if (!handler) {
          reply(false, undefined, "No command handler registered");
          return;
        }
        Promise.resolve()
          .then(() => handler(cmd, payload))
          .then(
            (res) => reply(true, res, undefined),
            (err) =>
              reply(
                false,
                undefined,
                err && typeof err === "object" && "message" in err
                  ? String(err.message)
                  : String(err),
              ),
          );
      }
    }

    window.addEventListener("message", onWindowMessage);

    const larry = Object.freeze({
      pluginDir: PLUGIN_DIR,
      injectionId: INJECTION_ID,
      emit(kind, data) {
        if (disposed || typeof kind !== "string") return false;
        const trimmed = kind.trim();
        if (!trimmed) return false;
        const origin =
          window.location &&
          (window.location.protocol === "http:" || window.location.protocol === "https:")
            ? window.location.origin
            : "";
        if (!origin) return false;
        try {
          window.postMessage(
            {
              __larryPluginToken: TOKEN,
              dir: "toPreload",
              action: "signal",
              kind: trimmed.slice(0, 64),
              data: safeClone(data, 65536),
              url: String(window.location.href || ""),
              origin,
              pageTitle: typeof document !== "undefined" ? String(document.title || "") : "",
              timestamp: Date.now(),
            },
            "*",
          );
          return true;
        } catch {
          return false;
        }
      },
      onCommand(fn) {
        if (typeof fn !== "function") return () => {};
        commandHandlers.push(fn);
        return () => {
          const idx = commandHandlers.indexOf(fn);
          if (idx >= 0) commandHandlers.splice(idx, 1);
        };
      },
      onDispose(fn) {
        if (typeof fn !== "function") return () => {};
        disposeHandlers.push(fn);
        return () => {
          const idx = disposeHandlers.indexOf(fn);
          if (idx >= 0) disposeHandlers.splice(idx, 1);
        };
      },
    });

    try {
      ((larry) => {
${code}
      })(larry);
    } catch (err) {
      try {
        larry.emit("__inject_error", {
          message:
            err && typeof err === "object" && "message" in err
              ? String(err.message)
              : String(err),
        });
      } catch {}
    }
  })();`;
}

function disposePluginInjection(key: string): void {
  const existing = activePluginInjections.get(key);
  if (!existing) return;
  activePluginInjections.delete(key);
  tokenToPluginInjection.delete(existing.token);
  try {
    window.postMessage(
      {
        __larryPluginToken: existing.token,
        dir: "toPage",
        action: "dispose",
      },
      "*",
    );
  } catch {
    // Ignore torn-down window.
  }
}

ipcRenderer.on(
  TAB_PLUGIN_INJECT_CHANNEL,
  (_ev, payload: BrowserTabPluginInjectPayload) => {
    if (!payload || typeof payload !== "object") return;
    if (
      typeof payload.pluginDir !== "string" ||
      typeof payload.injectionId !== "string" ||
      typeof payload.sha256 !== "string" ||
      typeof payload.code !== "string"
    ) {
      return;
    }
    const world: "main" | "isolated" =
      payload.world === "isolated" ? "isolated" : "main";
    const key = pluginInjectionKey(payload.pluginDir, payload.injectionId);
    const existing = activePluginInjections.get(key);
    if (existing && existing.sha256 === payload.sha256 && existing.world === world) {
      return;
    }
    if (existing) {
      disposePluginInjection(key);
    }
    const token = generateBridgeToken();
    const record: ActivePluginInjection = {
      key,
      pluginDir: payload.pluginDir,
      injectionId: payload.injectionId,
      sha256: payload.sha256,
      world,
      token,
    };
    activePluginInjections.set(key, record);
    tokenToPluginInjection.set(token, record);

    const wrapped = buildPluginInjectionWrapperScript(
      token,
      payload.pluginDir,
      payload.injectionId,
      payload.code,
    );
    if (world === "isolated") {
      const worldId = nextIsolatedPluginWorldId;
      nextIsolatedPluginWorldId = nextIsolatedPluginWorldId >= 990 ? 900 : nextIsolatedPluginWorldId + 1;
      void webFrame
        .executeJavaScriptInIsolatedWorld(worldId, [{ code: wrapped }])
        .catch(() => undefined);
    } else {
      void webFrame.executeJavaScript(wrapped).catch(() => undefined);
    }
  },
);

ipcRenderer.on(
  TAB_PLUGIN_UNINJECT_CHANNEL,
  (_ev, payload: BrowserTabPluginUninjectPayload) => {
    if (!payload || typeof payload !== "object") return;
    if (typeof payload.pluginDir !== "string" || typeof payload.injectionId !== "string") {
      return;
    }
    disposePluginInjection(pluginInjectionKey(payload.pluginDir, payload.injectionId));
  },
);

ipcRenderer.on(
  TAB_PLUGIN_COMMAND_CHANNEL,
  (_ev, payload: BrowserTabPluginCommandPayload) => {
    if (!payload || typeof payload !== "object") return;
    if (
      typeof payload.pluginDir !== "string" ||
      typeof payload.injectionId !== "string" ||
      typeof payload.requestId !== "string" ||
      typeof payload.command !== "string"
    ) {
      return;
    }
    const key = pluginInjectionKey(payload.pluginDir, payload.injectionId);
    const active = activePluginInjections.get(key);
    if (!active) {
      const reply: BrowserTabPluginCommandResultPayload = {
        pluginDir: payload.pluginDir,
        injectionId: payload.injectionId,
        requestId: payload.requestId,
        ok: false,
        error: `Injection "${payload.injectionId}" is not active on this tab.`,
      };
      try {
        ipcRenderer.send(TAB_PLUGIN_COMMAND_RESULT_CHANNEL, reply);
      } catch {
        // Ignore torn-down IPC channel.
      }
      return;
    }
    try {
      window.postMessage(
        {
          __larryPluginToken: active.token,
          dir: "toPage",
          action: "command",
          requestId: payload.requestId,
          command: payload.command,
          ...(payload.payload !== undefined ? { payload: payload.payload } : {}),
        },
        "*",
      );
    } catch {
      const reply: BrowserTabPluginCommandResultPayload = {
        pluginDir: payload.pluginDir,
        injectionId: payload.injectionId,
        requestId: payload.requestId,
        ok: false,
        error: "Failed to post command to tab window.",
      };
      try {
        ipcRenderer.send(TAB_PLUGIN_COMMAND_RESULT_CHANNEL, reply);
      } catch {
        // Ignore torn-down IPC channel.
      }
    }
  },
);

window.addEventListener("message", (event) => {
  if (event.source !== window) return;
  const msg = event.data as
    | {
        __larryPluginToken?: string;
        dir?: string;
        action?: string;
        kind?: string;
        data?: unknown;
        url?: string;
        origin?: string;
        pageTitle?: string;
        timestamp?: number;
        requestId?: string;
        ok?: boolean;
        result?: unknown;
        error?: string;
      }
    | null
    | undefined;
  if (
    !msg ||
    typeof msg !== "object" ||
    typeof msg.__larryPluginToken !== "string" ||
    msg.dir !== "toPreload"
  ) {
    return;
  }
  const active = tokenToPluginInjection.get(msg.__larryPluginToken);
  if (!active) return;

  if (msg.action === "signal" && typeof msg.kind === "string" && msg.kind.trim()) {
    const signalPayload: BrowserTabPluginSignalPayload = {
      pluginDir: active.pluginDir,
      injectionId: active.injectionId,
      kind: msg.kind.trim().slice(0, 64),
      ...(msg.data !== undefined ? { data: msg.data } : {}),
      url: typeof msg.url === "string" ? msg.url : String(window.location.href || ""),
      origin:
        typeof msg.origin === "string" && msg.origin
          ? msg.origin
          : currentOrigin() ?? "",
      pageTitle:
        typeof msg.pageTitle === "string" ? msg.pageTitle : String(document.title || ""),
      timestamp:
        typeof msg.timestamp === "number" && Number.isFinite(msg.timestamp)
          ? msg.timestamp
          : Date.now(),
    };
    try {
      ipcRenderer.send(TAB_PLUGIN_SIGNAL_CHANNEL, signalPayload);
    } catch {
      // Ignore torn-down IPC channel.
    }
    return;
  }

  if (msg.action === "commandResult" && typeof msg.requestId === "string") {
    const resultPayload: BrowserTabPluginCommandResultPayload = {
      pluginDir: active.pluginDir,
      injectionId: active.injectionId,
      requestId: msg.requestId,
      ok: msg.ok === true,
      ...(msg.ok === true
        ? { result: msg.result }
        : {
            error:
              typeof msg.error === "string" && msg.error
                ? msg.error
                : "Command failed",
          }),
    };
    try {
      ipcRenderer.send(TAB_PLUGIN_COMMAND_RESULT_CHANNEL, resultPayload);
    } catch {
      // Ignore torn-down IPC channel.
    }
  }
});
