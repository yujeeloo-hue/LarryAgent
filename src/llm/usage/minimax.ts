import { t } from "../../i18n/t.js";
import { withLlmUserAgent } from "../userAgent.js";
import type {
  ProviderUsageAdapter,
  ProviderUsageProfile,
  ProviderUsageQueryInput,
  ProviderUsageSnapshot,
  UsageBar,
} from "./types.js";
import {
  clampPercent,
  formatResetTime,
  lenientNumber,
  parseEpochMs,
} from "./util.js";


const QUOTA_PATHS = [
  "/v1/token_plan/remains",
  "/v1/api/openplatform/coding_plan/remains",
];

const WEEKLY_ACTIVE_STATUS = 1;
const INVALID_KEY_STATUS_CODES = [1004, 2049];

function isMiniMaxHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "api.minimax.cn" ||
    host.endsWith(".minimax.cn") ||
    host === "api.minimaxi.com" ||
    host.endsWith(".minimaxi.com") ||
    host === "api.minimax.io" ||
    host.endsWith(".minimax.io")
  );
}

function quotaEndpoints(baseUrl: string): string[] | null {
  try {
    const url = new URL(baseUrl.trim());
    if (!isMiniMaxHost(url.hostname)) return null;
    return QUOTA_PATHS.map((path) => `${url.origin}${path}`);
  } catch {
    return null;
  }
}

type ModelRemains = {
  modelName: string | null;
  intervalRemainingPercent: number | null;
  intervalResetAt: Date | null;
  weeklyStatus: number | null;
  weeklyRemainingPercent: number | null;
  weeklyResetAt: Date | null;
};

function readModelRemains(raw: unknown): ModelRemains | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  return {
    modelName:
      typeof record.model_name === "string" ? record.model_name.trim() : null,
    intervalRemainingPercent: lenientNumber(
      record.current_interval_remaining_percent,
    ),
    intervalResetAt: parseEpochMs(record.end_time),
    weeklyStatus: lenientNumber(record.current_weekly_status),
    weeklyRemainingPercent: lenientNumber(
      record.current_weekly_remaining_percent,
    ),
    weeklyResetAt: parseEpochMs(record.weekly_end_time),
  };
}

function pickModelRemains(
  payload: Record<string, unknown>,
): ModelRemains | null {
  const raw = Array.isArray(payload.model_remains) ? payload.model_remains : [];
  const entries = raw
    .map(readModelRemains)
    .filter((entry): entry is ModelRemains => entry !== null);
  if (entries.length === 0) return null;
  return (
    entries.find((entry) => entry.modelName === "general") ??
    entries.find((entry) => entry.intervalRemainingPercent !== null) ??
    entries[0] ??
    null
  );
}

function statusError(payload: Record<string, unknown>): string | null {
  const base = payload.base_resp;
  if (typeof base !== "object" || base === null) return null;
  const record = base as Record<string, unknown>;
  const code = lenientNumber(record.status_code);
  if (code === null || code === 0) return null;
  if (INVALID_KEY_STATUS_CODES.includes(code)) return t("Invalid API key");
  return t("Request failed (code {code})", { code });
}

function usedPercent(remainingPercent: number): number {
  return clampPercent(Math.round((100 - remainingPercent) * 10) / 10);
}

function errorSnapshot(error: string): ProviderUsageSnapshot {
  return {
    key: "minimax",
    title: t("MiniMax"),
    bars: [],
    lines: [],
    error,
    fetchedAt: Date.now(),
  };
}

function buildSnapshot(
  payload: Record<string, unknown>,
): ProviderUsageSnapshot {
  const picked = pickModelRemains(payload);
  if (!picked) return errorSnapshot(t("No coding plan quota"));
  const bars: UsageBar[] = [];
  const lines: string[] = [];
  if (picked.intervalRemainingPercent !== null) {
    bars.push({
      label: t("5h"),
      percent: usedPercent(picked.intervalRemainingPercent),
    });
    if (picked.intervalResetAt) {
      lines.push(
        t("5h resets {time}", { time: formatResetTime(picked.intervalResetAt) }),
      );
    }
  }
  if (
    picked.weeklyStatus === WEEKLY_ACTIVE_STATUS &&
    picked.weeklyRemainingPercent !== null
  ) {
    bars.push({
      label: t("Weekly"),
      percent: usedPercent(picked.weeklyRemainingPercent),
    });
    if (picked.weeklyResetAt) {
      lines.push(
        t("Weekly resets {time}", {
          time: formatResetTime(picked.weeklyResetAt),
        }),
      );
    }
  }
  if (bars.length === 0) return errorSnapshot(t("No coding plan quota"));
  return {
    key: "minimax",
    title: t("MiniMax"),
    bars,
    lines,
    fetchedAt: Date.now(),
  };
}

type QuotaRead =
  | { kind: "ok"; payload: Record<string, unknown> }
  | { kind: "error"; reason: string };

async function readQuota(endpoint: string, apiKey: string): Promise<QuotaRead> {
  const response = await fetch(endpoint, {
    method: "GET",
    headers: withLlmUserAgent({
      Accept: "application/json",
      Authorization: `Bearer ${apiKey}`,
    }),
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) {
    return {
      kind: "error",
      reason: t("Request failed (HTTP {status})", { status: response.status }),
    };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { kind: "error", reason: t("Request failed") };
  }
  if (typeof payload !== "object" || payload === null) {
    return { kind: "error", reason: t("Request failed") };
  }
  const record = payload as Record<string, unknown>;
  const failure = statusError(record);
  if (failure) return { kind: "error", reason: failure };
  if (!pickModelRemains(record)) {
    return { kind: "error", reason: t("No coding plan quota") };
  }
  return { kind: "ok", payload: record };
}

export const minimaxUsageAdapter: ProviderUsageAdapter = {
  key: "minimax",
  matches(provider: ProviderUsageProfile): boolean {
    return quotaEndpoints(provider.baseUrl) !== null;
  },
  async query(input: ProviderUsageQueryInput): Promise<ProviderUsageSnapshot> {
    const endpoints = quotaEndpoints(input.baseUrl);
    const apiKey = input.apiKey.trim();
    if (!endpoints || !apiKey) return errorSnapshot(t("Not configured"));
    try {
      let firstError: string | null = null;
      for (const endpoint of endpoints) {
        const read = await readQuota(endpoint, apiKey);
        if (read.kind === "error") {
          firstError ??= read.reason;
          continue;
        }
        return buildSnapshot(read.payload);
      }
      return errorSnapshot(firstError ?? t("No coding plan quota"));
    } catch (error) {
      const reason =
        error instanceof Error && error.name === "TimeoutError"
          ? t("Request timed out")
          : t("Request failed");
      return errorSnapshot(reason);
    }
  },
};
