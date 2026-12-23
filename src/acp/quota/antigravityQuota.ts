import { execFile } from "node:child_process";
import type { ProviderUsageSnapshot, UsageBar } from "../../llm/usage/types.js";
import type { CliAgentConfig } from "../../settings/cliAgentsSettings.js";
import { resolveCliLaunch } from "../adapters/resolveBinary.js";
import { resolveSpawnCommand } from "../processTree.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function formatResetCountdown(resetMs: number, now: number): string | null {
  const diffSec = Math.floor((resetMs - now) / 1000);
  if (!Number.isFinite(diffSec) || diffSec <= 0) return null;
  const days = Math.floor(diffSec / 86_400);
  const hours = Math.floor((diffSec % 86_400) / 3_600);
  const mins = Math.floor((diffSec % 3_600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${Math.max(1, mins)}m`;
}

/**
 * Parses `agy usage --json` output into a standard Larry `ProviderUsageSnapshot`.
 */
export function parseAntigravityUsageJson(
  raw: unknown,
  now = Date.now(),
): ProviderUsageSnapshot | null {
  if (!isRecord(raw)) return null;
  if (raw.status && raw.status !== "SUCCESS") return null;

  const command = isRecord(raw.command) ? raw.command : null;
  const data = command && isRecord(command.data) ? command.data : isRecord(raw.data) ? raw.data : null;
  const groups = data && Array.isArray(data.groups) ? data.groups.filter(isRecord) : [];
  if (groups.length === 0) return null;

  const primaryGroup =
    groups.find((g) => typeof g.name === "string" && g.name.toLowerCase().includes("gemini")) ??
    groups[0]!;
  const buckets = Array.isArray(primaryGroup.buckets)
    ? primaryGroup.buckets.filter(isRecord)
    : [];
  if (buckets.length === 0) return null;

  const b5h = buckets.find((b) => b.window === "5h");
  const bWeek = buckets.find((b) => b.window === "weekly" || b.window === "week");

  const bars: UsageBar[] = [];
  const lines: string[] = [];

  if (b5h && typeof b5h.remaining_fraction === "number") {
    bars.push({
      label: "5h",
      percent: Math.round(Math.max(0, Math.min(1, b5h.remaining_fraction)) * 100),
    });
    if (typeof b5h.reset_time === "string") {
      const cd = formatResetCountdown(Date.parse(b5h.reset_time), now);
      if (cd) lines.push(`5h resets in ${cd}`);
    }
  }

  if (bWeek && typeof bWeek.remaining_fraction === "number") {
    bars.push({
      label: "Week",
      percent: Math.round(Math.max(0, Math.min(1, bWeek.remaining_fraction)) * 100),
    });
    if (typeof bWeek.reset_time === "string") {
      const cd = formatResetCountdown(Date.parse(bWeek.reset_time), now);
      if (cd) lines.push(`Week resets in ${cd}`);
    }
  }

  // Secondary model group summary (e.g. Claude and GPT models)
  const secondaryGroup = groups.find((g) => g !== primaryGroup);
  if (secondaryGroup && Array.isArray(secondaryGroup.buckets)) {
    const secBuckets = secondaryGroup.buckets.filter(isRecord);
    const sec5h = secBuckets.find((b) => b.window === "5h");
    if (sec5h && typeof sec5h.remaining_fraction === "number") {
      const pct = Math.round(Math.max(0, Math.min(1, sec5h.remaining_fraction)) * 100);
      const groupTitle =
        typeof secondaryGroup.name === "string" ? secondaryGroup.name : "Other models";
      lines.push(`${groupTitle}: ${pct}%`);
    }
  }

  if (bars.length === 0) return null;

  const tier =
    typeof data?.tier === "string" && data.tier.trim()
      ? data.tier.trim().toUpperCase()
      : undefined;

  return {
    key: "antigravity",
    title: "Antigravity",
    ...(tier ? { badge: tier } : {}),
    bars,
    lines,
    fetchedAt: now,
  };
}

export async function queryAntigravityQuota(
  config?: Partial<CliAgentConfig>,
  timeoutMs = 6_000,
): Promise<ProviderUsageSnapshot | null> {
  const launch = resolveCliLaunch("antigravity", {
    ...(config?.executablePath ? { executablePath: config.executablePath } : {}),
  });
  if (!launch) return null;

  const resolved = resolveSpawnCommand(launch.command, ["usage", "--json"]);
  const stdout = await new Promise<string | null>((resolve) => {
    execFile(
      resolved.command,
      resolved.args,
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 512 * 1024 },
      (err, out) => {
        if (err || !out) {
          resolve(null);
          return;
        }
        resolve(out);
      },
    );
  });

  if (!stdout) return null;
  try {
    const parsed = JSON.parse(stdout.trim()) as unknown;
    return parseAntigravityUsageJson(parsed);
  } catch {
    return null;
  }
}
