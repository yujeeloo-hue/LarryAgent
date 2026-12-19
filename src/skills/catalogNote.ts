import { normalizeSkillProject } from "./projectScope.js";
import type { SkillCatalogEntry } from "./types.js";
import type { SkillUsageStatsRow } from "./usage.js";

export const SKILL_CATALOG_HEADER =
  "[Installed skills — enabled when this turn started, scoped to this project (universal + this project's own). If one fits the task, read_skill({ name }) and follow it before improvising; search_skills finds more by keyword]";

const MAX_LISTED = 40;
const DESC_MAX = 140;
const MAX_CHARS = 3_000;

function clip(text: string): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length <= DESC_MAX ? one : `${one.slice(0, DESC_MAX - 1)}…`;
}

export function rankSkillCatalogEntries(
  entries: readonly SkillCatalogEntry[],
  options?: {
    statsById?: ReadonlyMap<string, SkillUsageStatsRow>;
    projectKey?: string;
  },
): SkillCatalogEntry[] {
  const statsById = options?.statsById;
  const projectKey = options?.projectKey
    ? normalizeSkillProject(options.projectKey)
    : "";

  const decorated = entries.map((entry, idx) => {
    const s = entry.id && statsById ? statsById.get(entry.id) : undefined;
    const finished = s?.finished ?? 0;
    const rate = finished > 0 ? s!.successes / finished : null;
    const isLowHealth = finished >= 2 && rate !== null && rate < 0.5;
    const isProbation = entry.lifecycle === "probation";

    // Tier 0: healthy active/observing; Tier 1: probation; Tier 2: low-health (truncated first)
    const tier = isLowHealth ? 2 : isProbation ? 1 : 0;

    const projectMatch =
      Boolean(projectKey) &&
      Boolean(entry.project) &&
      normalizeSkillProject(entry.project) === projectKey;
    const hasWorkflow = Boolean(entry.workflows && entry.workflows.length > 0);
    const tier0Score =
      (projectMatch ? 0.2 : 0) +
      (rate !== null ? rate : 0.75) +
      (hasWorkflow ? 0.1 : 0);

    return {
      entry,
      idx,
      tier,
      tier0Score,
      rate: rate ?? 0,
      lastUsedAt: s?.lastUsedAt ?? 0,
      createdAt: entry.createdAt ?? 0,
    };
  });

  decorated.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.tier === 0) {
      if (Math.abs(b.tier0Score - a.tier0Score) > 1e-6) {
        return b.tier0Score - a.tier0Score;
      }
      if (b.lastUsedAt !== a.lastUsedAt) return b.lastUsedAt - a.lastUsedAt;
      return a.idx - b.idx;
    }
    if (a.tier === 1) {
      if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
      return a.idx - b.idx;
    }
    // Tier 2: low-health — highest rate first, worst rate at the very bottom
    if (Math.abs(b.rate - a.rate) > 1e-6) return b.rate - a.rate;
    return a.idx - b.idx;
  });

  return decorated.map((d) => d.entry);
}

export function buildSkillCatalogNote(
  entries: readonly SkillCatalogEntry[],
  options?: {
    statsById?: ReadonlyMap<string, SkillUsageStatsRow>;
    projectKey?: string;
  },
): string | null {
  if (entries.length === 0) return null;
  const ranked = options ? rankSkillCatalogEntries(entries, options) : entries;
  const lines: string[] = [SKILL_CATALOG_HEADER];
  let size = SKILL_CATALOG_HEADER.length;
  let listed = 0;
  for (const entry of ranked) {
    if (listed >= MAX_LISTED) break;
    const tag = entry.project ? ` [${entry.project}]` : "";
    const wfTag =
      entry.workflows && entry.workflows.length > 0
        ? ` [wf: ${entry.workflows.join(", ")}]`
        : "";
    const line = `- ${entry.name}${tag}${wfTag}: ${clip(entry.description)}`;
    if (size + line.length + 1 > MAX_CHARS) break;
    lines.push(line);
    size += line.length + 1;
    listed += 1;
  }
  const rest = ranked.length - listed;
  if (rest > 0) {
    lines.push(`- … ${rest} more — use search_skills to find them.`);
  }
  return lines.join("\n");
}
