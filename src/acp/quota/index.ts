import type { ProviderUsageSnapshot } from "../../llm/usage/types.js";
import type { CliAgentsSettings } from "../../settings/cliAgentsSettings.js";
import { queryAntigravityQuota } from "./antigravityQuota.js";
import { queryCodexQuota } from "./codexQuota.js";

/**
 * Collects subscription quota snapshots for CLI agents that expose official
 * local quota APIs (`Antigravity` via `agy usage --json`, `Codex` via
 * `codex app-server` `account/rateLimits/read`). `Cursor` is intentionally
 * omitted because it has no official CLI quota/balance endpoint.
 */
export async function collectCliUsageSnapshots(
  settings: CliAgentsSettings,
): Promise<ProviderUsageSnapshot[]> {
  const tasks: Array<Promise<ProviderUsageSnapshot | null>> = [];

  if (settings.agents.antigravity.enabled) {
    tasks.push(queryAntigravityQuota(settings.agents.antigravity).catch(() => null));
  }
  if (settings.agents.codex.enabled) {
    tasks.push(queryCodexQuota(settings.agents.codex).catch(() => null));
  }

  const settled = await Promise.all(tasks);
  return settled.filter((snap): snap is ProviderUsageSnapshot => snap !== null);
}
