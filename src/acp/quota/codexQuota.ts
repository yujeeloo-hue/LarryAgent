import type { ProviderUsageSnapshot, UsageBar } from "../../llm/usage/types.js";
import type { CliAgentConfig } from "../../settings/cliAgentsSettings.js";
import { resolveCliLaunch } from "../adapters/resolveBinary.js";
import { killProcessTree, spawnCliProcess } from "../processTree.js";
import { JsonRpcStdioTransport } from "../transport.js";
import { formatResetCountdown } from "./antigravityQuota.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toResetMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    // Unix seconds vs milliseconds
    return value < 10_000_000_000 ? value * 1000 : value;
  }
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Parses `codex app-server` `account/rateLimits/read` result into a standard
 * Larry `ProviderUsageSnapshot`. Supports both Plus/Pro (`primary` / `secondary`)
 * and Business/Enterprise (`individualLimit`) payloads.
 */
export function parseCodexRateLimitsResult(
  raw: unknown,
  now = Date.now(),
): ProviderUsageSnapshot | null {
  if (!isRecord(raw)) return null;
  const limits = isRecord(raw.rateLimits) ? raw.rateLimits : raw;

  const bars: UsageBar[] = [];
  const lines: string[] = [];

  // 1) Plus / Pro window limits (primary = 5h, secondary = Week)
  const primary = isRecord(limits.primary) ? limits.primary : null;
  if (primary && typeof primary.usedPercent === "number") {
    const remaining = Math.round(Math.max(0, Math.min(100, 100 - primary.usedPercent)));
    const label =
      typeof primary.windowDurationMins === "number" && primary.windowDurationMins === 300
        ? "5h"
        : "5h";
    bars.push({ label, percent: remaining });
    const resetMs = toResetMs(primary.resetsAt);
    if (resetMs) {
      const cd = formatResetCountdown(resetMs, now);
      if (cd) lines.push(`${label} resets in ${cd}`);
    }
  }

  const secondary = isRecord(limits.secondary) ? limits.secondary : null;
  if (secondary && typeof secondary.usedPercent === "number") {
    const remaining = Math.round(Math.max(0, Math.min(100, 100 - secondary.usedPercent)));
    bars.push({ label: "Week", percent: remaining });
    const resetMs = toResetMs(secondary.resetsAt);
    if (resetMs) {
      const cd = formatResetCountdown(resetMs, now);
      if (cd) lines.push(`Week resets in ${cd}`);
    }
  }

  // 2) Business / Enterprise individual credit limits
  const indiv = isRecord(limits.individualLimit) ? limits.individualLimit : null;
  if (bars.length === 0 && indiv) {
    const remainingPct =
      typeof indiv.remainingPercent === "number"
        ? Math.round(Math.max(0, Math.min(100, indiv.remainingPercent)))
        : null;
    if (remainingPct !== null) {
      bars.push({ label: "Quota", percent: remainingPct });
    }
    const resetMs = toResetMs(indiv.resetsAt);
    if (resetMs) {
      const cd = formatResetCountdown(resetMs, now);
      if (cd) lines.push(`Resets in ${cd}`);
    }
    const usedNum = Number(indiv.used);
    const limitNum = Number(indiv.limit);
    if (Number.isFinite(usedNum) && Number.isFinite(limitNum) && limitNum > 0) {
      const unit = typeof indiv.unit === "string" && indiv.unit ? `${indiv.unit}s` : "credits";
      lines.push(
        `${Math.round(usedNum).toLocaleString("en-US")} / ${Math.round(limitNum).toLocaleString("en-US")} ${unit} used`,
      );
    }
  }

  // Optional credits balance line
  const credits = isRecord(limits.credits) ? limits.credits : null;
  if (credits && credits.hasCredits === true && credits.balance != null) {
    lines.push(`Credits balance: ${String(credits.balance)}`);
  }

  if (bars.length === 0 && lines.length === 0) return null;

  const badge =
    typeof limits.planType === "string" && limits.planType.trim()
      ? limits.planType.trim().toUpperCase()
      : undefined;

  return {
    key: "codex",
    title: "Codex",
    ...(badge ? { badge } : {}),
    bars,
    lines,
    fetchedAt: now,
  };
}

export async function queryCodexQuota(
  config?: Partial<CliAgentConfig>,
  timeoutMs = 6_000,
): Promise<ProviderUsageSnapshot | null> {
  const launch = resolveCliLaunch("codex", {
    ...(config?.executablePath ? { executablePath: config.executablePath } : {}),
  });
  if (!launch || launch.protocol !== "codex-app-server") {
    return null;
  }

  const child = spawnCliProcess({
    command: launch.command,
    args: ["app-server", "--stdio"],
  });
  if (!child.stdout || !child.stdin) {
    await killProcessTree(child);
    return null;
  }

  const transport = new JsonRpcStdioTransport({
    input: child.stdout,
    output: child.stdin,
    defaultTimeoutMs: timeoutMs,
  });

  try {
    await transport.request(
      "initialize",
      { clientInfo: { name: "larry-agent", version: "1.7.10" } },
      { timeoutMs: Math.min(4_000, timeoutMs) },
    );
    transport.notify("initialized", {});
    const res = await transport.request<unknown>(
      "account/rateLimits/read",
      {},
      { timeoutMs },
    );
    return parseCodexRateLimitsResult(res);
  } catch {
    return null;
  } finally {
    transport.close();
    await killProcessTree(child).catch(() => {});
  }
}
