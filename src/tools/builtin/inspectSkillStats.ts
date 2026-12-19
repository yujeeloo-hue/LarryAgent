import { skillManager } from "../../skills/manager.js";
import { normalizeSkillProject } from "../../skills/projectScope.js";
import { similarityClusters, skillSimilarityText } from "../../skills/similarity.js";
import type { SkillGovernance, SkillLifecycle, SkillRecord } from "../../skills/types.js";
import {
  getSkillUsageStats,
  listRecentSkillReads,
  type SkillUsageStatsRow,
} from "../../skills/usage.js";
import { ToolReturnCode } from "../../session/returnCodes.js";
import { abortIfSignaled, textResult } from "../pathUtil.js";
import type { ToolDefinition, ToolHandler } from "../types.js";

const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;
const CLUSTER_THRESHOLD = 0.42;
const CLUSTER_MAX_SIZE = 5;

export const inspectSkillStatsDefinition: ToolDefinition = {
  name: "inspect_skill_stats",
  description:
    "Read-only diagnostic overview of the skill library for auditing and cross-skill consolidation. Returns lifecycle/governance summary counts, paginated per-skill current-revision causal success rates, misrecall counts, recent causal diagnoses, failed session IDs, and precomputed duplicateClusters (including cross-scope universal + project overlaps). Does NOT record skill usage telemetry. Follow up with read_skill({ name, mode: \"inspect\" }) before merge_skills or deprecate_skill.",
  parameters: {
    type: "object",
    properties: {
      lifecycle: {
        type: "string",
        enum: ["all", "probation", "active", "observing", "deprecated"],
        description: 'Filter by lifecycle state (default "all").',
      },
      governance: {
        type: "string",
        enum: ["all", "auto", "propose_only", "locked"],
        description: 'Filter by governance mode (default "all").',
      },
      project: {
        type: "string",
        description:
          'Optional project filter: "*" for universal skills only, or a project slug. Omit for all projects.',
      },
      sort_by: {
        type: "string",
        enum: ["worst_rate", "misrecall", "stale", "most_used", "name"],
        description: 'Sort order (default "worst_rate").',
      },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: MAX_LIMIT,
        description: `Page size (default ${DEFAULT_LIMIT}, max ${MAX_LIMIT}).`,
      },
      offset: {
        type: "integer",
        minimum: 0,
        description: "Pagination offset (default 0).",
      },
      include_clusters: {
        type: "boolean",
        description:
          "Include precomputed duplicateClusters across active skills (default true).",
      },
    },
    required: [],
  },
  defaultPermissionLevel: 0,
};

function parseIntArg(raw: unknown, fallback: number, min: number, max: number): number {
  const n =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && raw.trim()
        ? Number(raw.trim())
        : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function clipDesc(text: string, max = 160): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length <= max ? one : `${one.slice(0, max - 1)}…`;
}

export type InspectSkillStatsRow = {
  id: string;
  name: string;
  project: string;
  origin: SkillRecord["origin"];
  governance: SkillGovernance;
  lifecycle: SkillLifecycle;
  enabled: boolean;
  revision: number;
  uses: number;
  currentRevSamples: number;
  currentRevRate: number | null;
  helpedCount: number;
  partialCount: number;
  misledCount: number;
  misrecalls: number;
  lastUsedAt: number | null;
  createdAt: number | null;
  description: string;
  recentDiagnoses: string[];
  failedSessionIds: string[];
};

export function buildInspectSkillStatsReport(input: {
  records: readonly SkillRecord[];
  stats: readonly SkillUsageStatsRow[];
  recentUsage?: (skillId: string, revision: number) => ReturnType<typeof listRecentSkillReads>;
  lifecycle?: string;
  governance?: string;
  project?: string;
  sortBy?: string;
  limit?: number;
  offset?: number;
  includeClusters?: boolean;
}) {
  const statsById = new Map(input.stats.map((s) => [s.skillId, s]));
  const recentUsage =
    input.recentUsage ??
    ((skillId: string, revision: number) =>
      listRecentSkillReads({
        skillId,
        revision,
        verdicts: ["misled", "partial", "irrelevant"],
        limit: 10,
      }));

  const byLifecycle: Record<SkillLifecycle, number> = {
    probation: 0,
    active: 0,
    observing: 0,
    deprecated: 0,
  };
  const byGovernance: Record<SkillGovernance, number> = {
    auto: 0,
    propose_only: 0,
    locked: 0,
  };
  for (const r of input.records) {
    byLifecycle[r.lifecycle] = (byLifecycle[r.lifecycle] ?? 0) + 1;
    byGovernance[r.governance] = (byGovernance[r.governance] ?? 0) + 1;
  }

  const lifecycleFilter =
    input.lifecycle && input.lifecycle !== "all" ? input.lifecycle : null;
  const governanceFilter =
    input.governance && input.governance !== "all" ? input.governance : null;
  const projectFilter =
    typeof input.project === "string" && input.project.trim()
      ? input.project.trim() === "*"
        ? "*"
        : normalizeSkillProject(input.project)
      : null;

  const filtered = input.records.filter((r) => {
    if (lifecycleFilter && r.lifecycle !== lifecycleFilter) return false;
    if (governanceFilter && r.governance !== governanceFilter) return false;
    if (projectFilter === "*") return !r.project;
    if (projectFilter) return normalizeSkillProject(r.project) === projectFilter;
    return true;
  });

  const baseRows = filtered.map((r) => {
    const s = statsById.get(r.id);
    const samples = s?.finished ?? 0;
    const rate =
      samples > 0 ? Math.round((s!.successes / samples) * 1000) / 1000 : null;
    return {
      record: r,
      uses: s?.allTimeUses ?? s?.uses ?? 0,
      currentRevSamples: samples,
      currentRevRate: rate,
      helpedCount: s?.helpedCount ?? 0,
      partialCount: s?.partialCount ?? 0,
      misledCount: s?.misledCount ?? 0,
      misrecalls: s?.misrecalls ?? 0,
      lastUsedAt: s?.lastUsedAt && s.lastUsedAt > 0 ? s.lastUsedAt : null,
    };
  });

  const sortBy = input.sortBy ?? "worst_rate";
  baseRows.sort((a, b) => {
    if (sortBy === "misrecall") {
      return b.misrecalls - a.misrecalls || a.record.name.localeCompare(b.record.name);
    }
    if (sortBy === "stale") {
      const aAct = a.lastUsedAt ?? a.record.createdAt ?? 0;
      const bAct = b.lastUsedAt ?? b.record.createdAt ?? 0;
      return aAct - bAct || a.record.name.localeCompare(b.record.name);
    }
    if (sortBy === "most_used") {
      return (
        b.uses - a.uses ||
        b.currentRevSamples - a.currentRevSamples ||
        a.record.name.localeCompare(b.record.name)
      );
    }
    if (sortBy === "name") {
      return a.record.name.localeCompare(b.record.name);
    }
    // worst_rate: sampled rows first sorted by ascending rate, then unsampled by misrecalls desc
    const aHas = a.currentRevRate !== null;
    const bHas = b.currentRevRate !== null;
    if (aHas && !bHas) return -1;
    if (!aHas && bHas) return 1;
    if (aHas && bHas) {
      if (a.currentRevRate! !== b.currentRevRate!) {
        return a.currentRevRate! - b.currentRevRate!;
      }
      if (a.misledCount !== b.misledCount) return b.misledCount - a.misledCount;
      return b.currentRevSamples - a.currentRevSamples;
    }
    return b.misrecalls - a.misrecalls || a.record.name.localeCompare(b.record.name);
  });

  const limit = input.limit ?? DEFAULT_LIMIT;
  const offset = input.offset ?? 0;
  const page = baseRows.slice(offset, offset + limit);

  const skills: InspectSkillStatsRow[] = page.map((item) => {
    const r = item.record;
    const rows = recentUsage(r.id, r.revision);
    const diagnoses: string[] = [];
    const seenDiag = new Set<string>();
    const failedSessionIds: string[] = [];
    const seenSess = new Set<string>();
    for (const row of rows) {
      const d = row.diagnosis?.trim();
      if (d && !seenDiag.has(d) && diagnoses.length < 4) {
        seenDiag.add(d);
        diagnoses.push(d);
      }
      if (row.sessionId && !seenSess.has(row.sessionId) && failedSessionIds.length < 3) {
        seenSess.add(row.sessionId);
        failedSessionIds.push(row.sessionId);
      }
    }
    return {
      id: r.id,
      name: r.name,
      project: r.project ?? "*",
      origin: r.origin,
      governance: r.governance,
      lifecycle: r.lifecycle,
      enabled: r.enabled,
      revision: r.revision,
      uses: item.uses,
      currentRevSamples: item.currentRevSamples,
      currentRevRate: item.currentRevRate,
      helpedCount: item.helpedCount,
      partialCount: item.partialCount,
      misledCount: item.misledCount,
      misrecalls: item.misrecalls,
      lastUsedAt: item.lastUsedAt,
      createdAt: r.createdAt ?? null,
      description: clipDesc(r.description),
      recentDiagnoses: diagnoses,
      failedSessionIds,
    };
  });

  const includeClusters = input.includeClusters !== false;
  const duplicateClusters: Array<{
    skills: Array<{
      id: string;
      name: string;
      project: string;
      governance: SkillGovernance;
      lifecycle: SkillLifecycle;
      currentRevSamples: number;
      currentRevRate: number | null;
      description: string;
    }>;
  }> = [];

  if (includeClusters) {
    // Cluster across ALL non-deprecated enabled skills so cross-scope duplicates
    // (e.g. a universal skill overlapping a project-scoped skill) are surfaced too.
    const pool = input.records.filter(
      (r) => r.enabled && r.lifecycle !== "deprecated" && r.status !== "deprecated",
    );
    const byId = new Map(pool.map((r) => [r.id, r]));
    const clusters = similarityClusters(
      pool.map((r) => ({ id: r.id, text: skillSimilarityText(r) })),
      CLUSTER_THRESHOLD,
      CLUSTER_MAX_SIZE,
    );
    for (const ids of clusters) {
      const members = ids
        .map((id) => byId.get(id))
        .filter((r): r is SkillRecord => Boolean(r))
        .map((r) => {
          const s = statsById.get(r.id);
          const samples = s?.finished ?? 0;
          return {
            id: r.id,
            name: r.name,
            project: r.project ?? "*",
            governance: r.governance,
            lifecycle: r.lifecycle,
            currentRevSamples: samples,
            currentRevRate:
              samples > 0
                ? Math.round((s!.successes / samples) * 1000) / 1000
                : null,
            description: clipDesc(r.description, 120),
          };
        });
      if (members.length >= 2) {
        duplicateClusters.push({ skills: members });
      }
    }
  }

  return {
    summary: {
      total: input.records.length,
      byLifecycle,
      byGovernance,
    },
    pagination: {
      totalMatched: baseRows.length,
      offset,
      limit,
      hasMore: offset + page.length < baseRows.length,
    },
    skills,
    ...(includeClusters ? { duplicateClusters } : {}),
  };
}

export const inspectSkillStatsHandler: ToolHandler = async (args, context) => {
  const aborted = abortIfSignaled(context.signal);
  if (aborted) return aborted;

  const report = buildInspectSkillStatsReport({
    records: skillManager.listRecords(),
    stats: getSkillUsageStats(),
    lifecycle: typeof args.lifecycle === "string" ? args.lifecycle : "all",
    governance: typeof args.governance === "string" ? args.governance : "all",
    ...(typeof args.project === "string" ? { project: args.project } : {}),
    sortBy: typeof args.sort_by === "string" ? args.sort_by : "worst_rate",
    limit: parseIntArg(args.limit, DEFAULT_LIMIT, 1, MAX_LIMIT),
    offset: parseIntArg(args.offset, 0, 0, 10_000),
    includeClusters:
      args.include_clusters === false || args.include_clusters === "false"
        ? false
        : true,
  });

  return textResult(JSON.stringify(report, null, 2), ToolReturnCode.Success);
};
