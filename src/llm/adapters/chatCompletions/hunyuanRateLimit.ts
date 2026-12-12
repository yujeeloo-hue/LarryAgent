const HUNYUAN_MODEL_RE = /hunyuan|^hy4(?:$|[-_.])/i;
const HUNYUAN_HOST_RE = /hunyuan/i;

export const HUNYUAN_RATE_LIMIT_RETRIES = 16;
export const HUNYUAN_RATE_LIMIT_MAX_ATTEMPTS = HUNYUAN_RATE_LIMIT_RETRIES + 1;
export const HUNYUAN_BACKOFF_BASE_MS = 2_000;
export const HUNYUAN_BACKOFF_CAP_MS = 30_000;
export const HUNYUAN_RETRY_AFTER_CAP_MS = 30_000;

const cooldownUntil = new Map<string, number>();

export function resetHunyuanRateLimitCooldown(): void {
  cooldownUntil.clear();
}

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

export function isHunyuanRateLimitClient(config: {
  model?: string;
  baseUrl?: string;
}): boolean {
  if (HUNYUAN_MODEL_RE.test(config.model ?? "")) return true;
  return HUNYUAN_HOST_RE.test(hostOf(config.baseUrl ?? ""));
}

export function hunyuanBackoffMs(attempt: number): number {
  const step = Math.max(0, Math.floor(attempt) - 1);
  const raw = HUNYUAN_BACKOFF_BASE_MS * 2 ** step;
  if (!Number.isFinite(raw)) return HUNYUAN_BACKOFF_CAP_MS;
  return Math.min(raw, HUNYUAN_BACKOFF_CAP_MS);
}

export function noteHunyuanRateLimit(key: string, waitMs: number, now = Date.now()): void {
  if (!Number.isFinite(waitMs) || waitMs <= 0) return;
  const until = now + waitMs;
  const prev = cooldownUntil.get(key) ?? 0;
  if (until > prev) cooldownUntil.set(key, until);
}

export function hunyuanCooldownRemaining(key: string, now = Date.now()): number {
  const until = cooldownUntil.get(key) ?? 0;
  const remaining = until - now;
  if (remaining <= 0) {
    if (until > 0) cooldownUntil.delete(key);
    return 0;
  }
  return remaining;
}
