import { parseSearchToolKeywords } from "../offerSet.js";
import { skillManager } from "../../skills/manager.js";
import {
  filterCatalogForProject,
  skillProjectKey,
} from "../../skills/projectScope.js";
import { rankBySimilarity, skillSimilarityText } from "../../skills/similarity.js";
import type { SkillCatalogEntry } from "../../skills/types.js";
import { getSkillUsageStats, type SkillUsageStatsRow } from "../../skills/usage.js";
import { ToolReturnCode } from "../../session/returnCodes.js";
import type { ToolDefinition, ToolHandler } from "../types.js";
import { abortIfSignaled, textResult } from "../pathUtil.js";

const DEFAULT_LIMIT = 16;
const MAX_LIMIT = 100;
const DESC_PREVIEW = 160;

export const searchSkillsDefinition: ToolDefinition = {
  name: "search_skills",
  description:
    "Find installed skills — user playbooks for recurring workflows (build/release, conversions, domain APIs, conventions). Check before a specialized task and follow a matching skill instead of improvising. Supports exact keyword matching plus BM25 (English + CJK + markdown headings) health-reranked related matches; omit query to list all with limit/offset pagination. include_inactive also finds disabled/deprecated ones (use before creating or merging). Next: read_skill({ name }). Does not add skills to the system prompt.",
  parameters: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description:
          "Keywords (space/comma separated). Omit or empty to list enabled skills.",
      },
      limit: {
        type: "integer",
        description: `Max skills to return (default ${DEFAULT_LIMIT}, max ${MAX_LIMIT}).`,
        minimum: 1,
        maximum: MAX_LIMIT,
      },
      offset: {
        type: "integer",
        description: "Pagination offset (default 0).",
        minimum: 0,
      },
      include_inactive: {
        type: "boolean",
        description:
          "Also disabled and deprecated skills (default false).",
      },
      scope: {
        type: "string",
        enum: ["project", "all"],
        description:
          '"project" (default: universal skills plus this project\'s own) | "all" (every project).',
      },
    },
    required: [],
  },
  defaultPermissionLevel: 0,
};

function parseIntBounded(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.max(min, Math.min(max, Math.floor(raw)));
  }
  if (typeof raw === "string" && raw.trim()) {
    const n = Number(raw.trim());
    if (Number.isFinite(n)) {
      return Math.max(min, Math.min(max, Math.floor(n)));
    }
  }
  return fallback;
}

function previewDescription(text: string): string {
  const one = text.replace(/\s+/g, " ").trim();
  if (one.length <= DESC_PREVIEW) return one;
  return `${one.slice(0, DESC_PREVIEW - 1)}…`;
}

function statusTag(entry: SkillCatalogEntry): string {
  if (entry.status === "deprecated") {
    return entry.supersededByName
      ? ` [deprecated → ${entry.supersededByName}]`
      : " [deprecated]";
  }
  return entry.enabled === false ? " [disabled]" : "";
}

function extractBodyHeadings(body: string | undefined): string {
  if (!body) return "";
  return body
    .split(/\r?\n/)
    .filter((line) => /^#{1,3}\s+/.test(line))
    .map((line) => line.replace(/^#{1,3}\s+/, ""))
    .join(" ")
    .toLowerCase();
}

export function skillHealthMultiplier(
  entry: SkillCatalogEntry,
  statsById?: ReadonlyMap<string, SkillUsageStatsRow>,
): number {
  if (!entry.id || !statsById) return 1.0;
  const s = statsById.get(entry.id);
  if (!s || s.finished < 2) return 1.0;
  const rate = s.successes / s.finished;
  if (rate >= 0.8) return 1.15;
  if (rate < 0.5) return 0.65;
  return 1.0;
}

export function relatedSkillEntries(
  entries: SkillCatalogEntry[],
  query: string,
  exclude: ReadonlySet<string>,
  limit: number,
  statsById?: ReadonlyMap<string, SkillUsageStatsRow>,
): SkillCatalogEntry[] {
  if (limit <= 0 || !query.trim()) return [];
  const pool = entries.filter((e) => !exclude.has(e.name));
  if (pool.length === 0) return [];
  const byName = new Map(pool.map((e) => [e.name, e]));
  const ranked = rankBySimilarity(
    query,
    pool.map((e) => ({
      id: e.name,
      text: skillSimilarityText({
        name: e.name,
        description: e.description,
        body: e.body ?? "",
      }),
    })),
    pool.length,
  );
  return ranked
    .map((hit) => {
      const entry = byName.get(hit.id);
      if (!entry) return null;
      return {
        entry,
        score: hit.score * skillHealthMultiplier(entry, statsById),
      };
    })
    .filter(
      (item): item is { entry: SkillCatalogEntry; score: number } =>
        item !== null,
    )
    .sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name))
    .slice(0, limit)
    .map((item) => item.entry);
}

function rankExactSkillCatalog(
  entries: SkillCatalogEntry[],
  query: string,
  statsById?: ReadonlyMap<string, SkillUsageStatsRow>,
): SkillCatalogEntry[] {
  const keywords = parseSearchToolKeywords(query);
  if (keywords.length === 0) {
    if (!statsById || statsById.size === 0) return [...entries];
    return entries
      .map((entry, idx) => ({
        entry,
        idx,
        mult: skillHealthMultiplier(entry, statsById),
      }))
      .sort((a, b) => b.mult - a.mult || a.idx - b.idx)
      .map((item) => item.entry);
  }

  const hits: Array<{ entry: SkillCatalogEntry; score: number }> = [];
  for (const entry of entries) {
    const name = entry.name.toLowerCase();
    const description = entry.description.toLowerCase();
    const headings = extractBodyHeadings(entry.body);
    let nameHits = 0;
    let descHits = 0;
    let headingHits = 0;
    let miss = false;
    for (const kw of keywords) {
      const inName = name.includes(kw);
      const inDesc = description.includes(kw);
      const inHeadings = headings.length > 0 && headings.includes(kw);
      if (!inName && !inDesc && !inHeadings) {
        miss = true;
        break;
      }
      if (inName) nameHits += 1;
      else if (inDesc) descHits += 1;
      else headingHits += 1;
    }
    if (miss) continue;
    const baseScore = nameHits * 1000 + descHits * 10 + headingHits;
    hits.push({
      entry,
      score: baseScore * skillHealthMultiplier(entry, statsById),
    });
  }
  hits.sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name));
  return hits.map((h) => h.entry);
}

export function filterSkillCatalog(
  entries: SkillCatalogEntry[],
  query: string,
  limit: number,
  options?: {
    offset?: number;
    statsById?: ReadonlyMap<string, SkillUsageStatsRow>;
  },
): SkillCatalogEntry[] {
  const cap = Math.max(1, Math.min(MAX_LIMIT, Math.floor(limit)));
  const offset = Math.max(0, Math.floor(options?.offset ?? 0));
  return rankExactSkillCatalog(entries, query, options?.statsById).slice(
    offset,
    offset + cap,
  );
}

export const searchSkillsHandler: ToolHandler = async (args, context) => {
  const aborted = abortIfSignaled(context.signal);
  if (aborted) return aborted;

  const query = typeof args.query === "string" ? args.query.trim() : "";
  const limit = parseIntBounded(args.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
  const offset = parseIntBounded(args.offset, 0, 0, 10_000);
  const includeInactive =
    args.include_inactive === true || args.include_inactive === "true";
  const scopeAll = args.scope === "all";
  const projectKey = skillProjectKey(context.workspacePath);
  const allSkills = skillManager.listEnabledCatalog({ includeInactive });
  const catalog = scopeAll
    ? allSkills
    : filterCatalogForProject(allSkills, projectKey);
  const hiddenByProject = allSkills.length - catalog.length;
  const statsById = new Map(getSkillUsageStats().map((s) => [s.skillId, s]));

  const allHits = rankExactSkillCatalog(catalog, query, statsById);
  const hits = allHits.slice(offset, offset + limit);
  const hasMore = offset + hits.length < allHits.length;
  const related =
    offset === 0
      ? relatedSkillEntries(
          catalog,
          query,
          new Set(hits.map((h) => h.name)),
          Math.min(5, Math.max(0, limit - hits.length)),
          statsById,
        )
      : [];

  const scopeHint =
    !scopeAll && hiddenByProject > 0
      ? ` ${hiddenByProject} more belong to other projects — pass scope:"all" to include them.`
      : "";
  const pageHint = hasMore
    ? ` Showing ${offset + 1}–${offset + hits.length} of ${allHits.length} — pass offset:${offset + hits.length} for more.`
    : "";

  if (hits.length === 0 && related.length === 0) {
    if (catalog.length === 0) {
      return textResult(
        allSkills.length === 0
          ? "No enabled skills. Create one with create_skill, or enable an existing skill in Skills."
          : `No enabled skills for project ${projectKey || "(none)"}.${scopeHint}`,
        ToolReturnCode.Success,
      );
    }
    return textResult(
      `No enabled skills matched query ${JSON.stringify(query)} (${catalog.length} enabled). Call search_skills again with no query to list all ${catalog.length} before concluding none applies.${scopeHint}`,
      ToolReturnCode.Success,
    );
  }

  const names = hits.map((h) => h.name);
  const line = (h: SkillCatalogEntry): string =>
    `- ${h.name}${statusTag(h)}${h.project ? ` [${h.project}]` : ""}${h.routines?.length ? ` [routine: ${h.routines.join(", ")}]` : ""}: ${previewDescription(h.description)}`;
  const listedAll = !query;
  const scope = includeInactive ? "skill(s)" : "enabled skill(s)";

  return textResult(
    [
      listedAll
        ? `${includeInactive ? "Skill(s)" : "Enabled skill(s)"} (${names.length}${hasMore || offset > 0 ? ` of ${allHits.length}` : ""}): ${names.join(", ")}.`
        : names.length > 0
          ? `Found ${names.length}${hasMore || offset > 0 ? ` of ${allHits.length}` : ""} ${scope}: ${names.join(", ")}.`
          : `No ${scope} matched every keyword of ${JSON.stringify(query)}.`,
      `Next: read_skill({ name }) for SKILL.md and supporting files.${pageHint}${scopeHint}`,
      "",
      ...hits.map(line),
      ...(related.length > 0 ? ["", "Related:", ...related.map(line)] : []),
    ].join("\n"),
    ToolReturnCode.Success,
  );
};
