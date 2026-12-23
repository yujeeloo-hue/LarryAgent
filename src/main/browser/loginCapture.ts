import { normalizeSavedLoginOrigin } from "../../shared/computerLogins.js";
import type { BrowserTabLoginEvent } from "../../shared/browser.js";

const ACCOUNT_MEMORY_TTL_MS = 5 * 60_000;
const CANDIDATE_VERIFY_TIMEOUT_MS = 10_000;
const COMMIT_GRACE_MS = 900;
const POPUP_CLOSE_WINDOW_MS = 8_000;
const MAX_ACCOUNT_LENGTH = 512;
const MAX_PASSWORD_LENGTH = 4096;

const AUTH_ERROR_QUERY_RE =
  /(?:^|[?&#])(error|auth_error|login_error|signin_error|err|failure|failed|invalid)=/i;

const LOGIN_PATH_RE =
  /\/(login|log-in|signin|sign-in|auth|authenticate|sso|session|oauth|account\/login)\b/i;

export type LoginVaultWriter = {
  remember(site: string, account: string, password: string, overwrite?: boolean): Promise<boolean>;
};

export type BrowserLoginCaptureTrackerOptions = {
  vault: LoginVaultWriter | null;
  enabled?: boolean;
  commitGraceMs?: number;
  verifyTimeoutMs?: number;
  accountTtlMs?: number;
  now?: () => number;
  onCommitted?: (entry: { origin: string; account: string }) => void;
};

type RememberedAccount = {
  origin: string;
  account: string;
  updatedAt: number;
};

type PendingLoginCandidate = {
  origin: string;
  url: string;
  account: string;
  password: string;
  submittedAt: number;
  isPopup: boolean;
  errorSeen: boolean;
  verifyTimer: ReturnType<typeof setTimeout> | null;
  commitTimer: ReturnType<typeof setTimeout> | null;
};

type TabCaptureState = {
  hasPasswordField: boolean;
  formOrigin: string | null;
  lastAccount: RememberedAccount | null;
  pending: PendingLoginCandidate | null;
};

export function parseBrowserTabLoginEvent(raw: unknown): BrowserTabLoginEvent | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const type = rec.type;
  const origin = typeof rec.origin === "string" ? rec.origin.trim() : "";
  const url = typeof rec.url === "string" ? rec.url.trim() : "";

  if (type === "form_state") {
    if (!origin || !url || typeof rec.hasPasswordField !== "boolean") return null;
    return {
      type: "form_state",
      origin,
      url,
      hasPasswordField: rec.hasPasswordField,
    };
  }
  if (type === "account_input") {
    const account = typeof rec.account === "string" ? rec.account.trim() : "";
    if (!origin || !account || account.length > MAX_ACCOUNT_LENGTH) return null;
    return { type: "account_input", origin, account };
  }
  if (type === "candidate") {
    const account = typeof rec.account === "string" ? rec.account.trim() : "";
    const password = typeof rec.password === "string" ? rec.password : "";
    if (
      !origin ||
      !url ||
      account.length > MAX_ACCOUNT_LENGTH ||
      !password ||
      password.length > MAX_PASSWORD_LENGTH
    ) {
      return null;
    }
    return { type: "candidate", origin, url, account, password };
  }
  if (type === "form_gone" || type === "form_error") {
    if (!origin || !url) return null;
    return { type, origin, url };
  }
  return null;
}

export function isLikelyAuthErrorUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      AUTH_ERROR_QUERY_RE.test(parsed.search) ||
      AUTH_ERROR_QUERY_RE.test(parsed.hash)
    );
  } catch {
    return false;
  }
}

function normalizeRouteKey(rawUrl: string): { origin: string; path: string; hash: string } | null {
  try {
    const parsed = new URL(rawUrl);
    const path = parsed.pathname.replace(/\/+$/, "") || "/";
    return { origin: parsed.origin, path, hash: parsed.hash };
  } catch {
    return null;
  }
}

export function isNavigationAwayFromLogin(submittedUrl: string, nextUrl: string): boolean {
  if (isLikelyAuthErrorUrl(nextUrl)) return false;
  const from = normalizeRouteKey(submittedUrl);
  const to = normalizeRouteKey(nextUrl);
  if (!from || !to) return false;
  if (from.origin !== to.origin) return true;
  if (from.path !== to.path) return true;
  if (from.hash !== to.hash && to.hash.length > 1) return true;
  return false;
}

export class BrowserLoginCaptureTracker {
  private readonly tabs = new Map<number, TabCaptureState>();
  private readonly commitGraceMs: number;
  private readonly verifyTimeoutMs: number;
  private readonly accountTtlMs: number;
  private readonly now: () => number;
  private enabled: boolean;

  constructor(private readonly options: BrowserLoginCaptureTrackerOptions) {
    this.enabled = options.enabled !== false;
    this.commitGraceMs = Math.max(0, Math.floor(options.commitGraceMs ?? COMMIT_GRACE_MS));
    this.verifyTimeoutMs = Math.max(200, Math.floor(options.verifyTimeoutMs ?? CANDIDATE_VERIFY_TIMEOUT_MS));
    this.accountTtlMs = Math.max(1000, Math.floor(options.accountTtlMs ?? ACCOUNT_MEMORY_TTL_MS));
    this.now = options.now ?? (() => Date.now());
  }

  private getOrCreateTab(webContentsId: number): TabCaptureState {
    let state = this.tabs.get(webContentsId);
    if (!state) {
      state = {
        hasPasswordField: false,
        formOrigin: null,
        lastAccount: null,
        pending: null,
      };
      this.tabs.set(webContentsId, state);
    }
    return state;
  }

  private clearPending(state: TabCaptureState): void {
    const pending = state.pending;
    if (!pending) return;
    if (pending.verifyTimer) clearTimeout(pending.verifyTimer);
    if (pending.commitTimer) clearTimeout(pending.commitTimer);
    state.pending = null;
  }

  private scheduleCommit(webContentsId: number, state: TabCaptureState): void {
    const pending = state.pending;
    if (!pending || pending.errorSeen || !this.enabled || !this.options.vault) return;
    if (pending.commitTimer) return;
    if (this.commitGraceMs === 0) {
      void this.commitNow(webContentsId, state);
      return;
    }
    pending.commitTimer = setTimeout(() => {
      pending.commitTimer = null;
      void this.commitNow(webContentsId, state);
    }, this.commitGraceMs);
    pending.commitTimer.unref?.();
  }

  private async commitNow(webContentsId: number, state: TabCaptureState): Promise<boolean> {
    const pending = state.pending;
    if (!pending || pending.errorSeen || !this.enabled || !this.options.vault) {
      this.clearPending(state);
      return false;
    }
    const { origin, account, password } = pending;
    this.clearPending(state);
    if (this.tabs.get(webContentsId) === state) {
      state.lastAccount = null;
    }
    try {
      const saved = await this.options.vault.remember(origin, account, password, true);
      if (saved) {
        this.options.onCommitted?.({ origin, account });
      }
      return saved;
    } catch {
      return false;
    }
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      for (const state of this.tabs.values()) {
        this.clearPending(state);
      }
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  hasLoginForm(webContentsId: number): boolean {
    return this.tabs.get(webContentsId)?.hasPasswordField === true;
  }

  handleEvent(
    webContentsId: number,
    event: BrowserTabLoginEvent,
    meta?: { isPopup?: boolean },
  ): { formStateChanged: boolean; hasPasswordField: boolean } {
    const state = this.getOrCreateTab(webContentsId);

    switch (event.type) {
      case "form_state": {
        const origin = normalizeSavedLoginOrigin(event.origin);
        const nextHas = Boolean(origin && event.hasPasswordField);
        const changed = state.hasPasswordField !== nextHas || state.formOrigin !== origin;
        state.hasPasswordField = nextHas;
        state.formOrigin = origin;

        // If a tentative commit was armed (e.g. during an SPA loading spinner) and the login
        // password field re-appears on the same origin/login route, cancel the commit!
        const pending = state.pending;
        if (pending && nextHas && origin === pending.origin) {
          const sameRoute = !isNavigationAwayFromLogin(pending.url, event.url);
          if (sameRoute || LOGIN_PATH_RE.test(event.url)) {
            if (pending.commitTimer) {
              clearTimeout(pending.commitTimer);
              pending.commitTimer = null;
            }
            if (isLikelyAuthErrorUrl(event.url)) {
              pending.errorSeen = true;
              this.clearPending(state);
            }
          }
        }
        return { formStateChanged: changed, hasPasswordField: nextHas };
      }

      case "account_input": {
        const origin = normalizeSavedLoginOrigin(event.origin);
        const account = event.account.trim();
        if (origin && account && account.length <= MAX_ACCOUNT_LENGTH) {
          state.lastAccount = { origin, account, updatedAt: this.now() };
        }
        return { formStateChanged: false, hasPasswordField: state.hasPasswordField };
      }

      case "candidate": {
        if (!this.enabled || !this.options.vault) {
          return { formStateChanged: false, hasPasswordField: state.hasPasswordField };
        }
        const origin = normalizeSavedLoginOrigin(event.origin);
        if (!origin) {
          return { formStateChanged: false, hasPasswordField: state.hasPasswordField };
        }
        let account = event.account.trim();
        if (!account && state.lastAccount) {
          const age = this.now() - state.lastAccount.updatedAt;
          if (state.lastAccount.origin === origin && age >= 0 && age <= this.accountTtlMs) {
            account = state.lastAccount.account;
          }
        }
        if (
          !account ||
          account.length > MAX_ACCOUNT_LENGTH ||
          !event.password ||
          event.password.length > MAX_PASSWORD_LENGTH
        ) {
          return { formStateChanged: false, hasPasswordField: state.hasPasswordField };
        }

        this.clearPending(state);
        const pending: PendingLoginCandidate = {
          origin,
          url: event.url,
          account,
          password: event.password,
          submittedAt: this.now(),
          isPopup: meta?.isPopup === true,
          errorSeen: false,
          verifyTimer: null,
          commitTimer: null,
        };
        pending.verifyTimer = setTimeout(() => {
          if (state.pending === pending && !pending.commitTimer) {
            this.clearPending(state);
          }
        }, this.verifyTimeoutMs);
        pending.verifyTimer.unref?.();
        state.pending = pending;
        return { formStateChanged: false, hasPasswordField: state.hasPasswordField };
      }

      case "form_error": {
        const pending = state.pending;
        if (pending) {
          pending.errorSeen = true;
          this.clearPending(state);
        }
        return { formStateChanged: false, hasPasswordField: state.hasPasswordField };
      }

      case "form_gone": {
        const pending = state.pending;
        if (!pending || pending.errorSeen) {
          return { formStateChanged: false, hasPasswordField: state.hasPasswordField };
        }
        if (isLikelyAuthErrorUrl(event.url)) {
          pending.errorSeen = true;
          this.clearPending(state);
          return { formStateChanged: false, hasPasswordField: state.hasPasswordField };
        }
        this.scheduleCommit(webContentsId, state);
        return { formStateChanged: false, hasPasswordField: state.hasPasswordField };
      }
    }
  }

  onNavigation(webContentsId: number, nextUrl: string): void {
    const state = this.tabs.get(webContentsId);
    if (!state) return;
    const pending = state.pending;
    if (!pending) return;
    if (isLikelyAuthErrorUrl(nextUrl)) {
      pending.errorSeen = true;
      this.clearPending(state);
      return;
    }
    if (isNavigationAwayFromLogin(pending.url, nextUrl)) {
      this.scheduleCommit(webContentsId, state);
    }
  }

  onHttpResponse(
    webContentsId: number,
    input: { url: string; method?: string; statusCode: number },
  ): void {
    const state = this.tabs.get(webContentsId);
    const pending = state?.pending;
    if (!pending) return;
    if (input.statusCode !== 401 && input.statusCode !== 403) return;
    const method = (input.method ?? "").toUpperCase();
    if (method && method !== "POST" && method !== "PUT") return;
    const respOrigin = normalizeSavedLoginOrigin(input.url);
    if (!respOrigin || respOrigin !== pending.origin) return;
    pending.errorSeen = true;
    this.clearPending(state);
  }

  onWebContentsClosed(webContentsId: number, meta?: { isPopup?: boolean }): Promise<boolean> {
    const state = this.tabs.get(webContentsId);
    if (!state) return Promise.resolve(false);
    const pending = state.pending;
    if (
      pending &&
      (meta?.isPopup === true || pending.isPopup) &&
      !pending.errorSeen &&
      this.enabled &&
      this.now() - pending.submittedAt <= POPUP_CLOSE_WINDOW_MS
    ) {
      this.tabs.delete(webContentsId);
      return this.commitNow(webContentsId, state);
    }
    this.clearPending(state);
    this.tabs.delete(webContentsId);
    return Promise.resolve(false);
  }

  dispose(): void {
    for (const state of this.tabs.values()) {
      this.clearPending(state);
    }
    this.tabs.clear();
  }
}
