import type { SessionDatabase } from "./openDb.js";

export type SkillUsageSource = "read" | "routine";

export type SkillUsageVerdict =
  | "helped"
  | "partial"
  | "misled"
  | "irrelevant"
  | "excluded"
  | "pending";

export const SKILL_USAGE_DEFAULT_WINDOW = 20;
export const SKILL_USAGE_STALE_OPEN_MS = 2 * 60 * 60 * 1000;

export type SkillUsageRow = {
  id: string;
  skillId: string;
  skillName: string;
  skillRevision?: number;
  sessionId: string;
  subagentId?: string;
  source: SkillUsageSource;
  readAt: number;
  errorsAtRead: number;
  recoveriesAtRead: number;
  correctionsAtRead: number;
  outcome?: string;
  errorsAfter?: number;
  recoveriesAfter?: number;
  userSteered?: boolean;
  verdict?: SkillUsageVerdict;
  score?: number;
  diagnosis?: string;
  createdAt: number;
};

export type SkillUsageStatsRow = {
  skillId: string;
  uses: number;
  lastUsedAt: number;
  finished: number;
  successes: number;
  corrected: number;
  misrecalls: number;
  helpedCount: number;
  partialCount: number;
  misledCount: number;
  pendingCount: number;
  allTimeUses: number;
  consecutiveRoutineFailures: number;
};

export function verdictDefaultScore(verdict: SkillUsageVerdict): number | null {
  switch (verdict) {
    case "helped":
      return 1.0;
    case "partial":
      return 0.5;
    case "misled":
      return 0.0;
    default:
      return null;
  }
}

export function insertSkillUsage(
  db: SessionDatabase,
  row: Omit<
    SkillUsageRow,
    "source" | "outcome" | "errorsAfter" | "recoveriesAfter" | "userSteered"
  > & {
    source?: SkillUsageSource;
    outcome?: string;
    errorsAfter?: number;
    recoveriesAfter?: number;
    userSteered?: boolean;
  },
): void {
  db.prepare(
    `INSERT INTO skill_usage (
      id, skill_id, skill_name, skill_revision, session_id, subagent_id, source, read_at,
      errors_at_read, recoveries_at_read, corrections_at_read,
      outcome, errors_after, recoveries_after, user_steered,
      verdict, score, diagnosis, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.id,
    row.skillId,
    row.skillName,
    row.skillRevision ?? null,
    row.sessionId,
    row.subagentId ?? null,
    row.source ?? "read",
    row.readAt,
    row.errorsAtRead,
    row.recoveriesAtRead,
    row.correctionsAtRead,
    row.outcome ?? null,
    row.errorsAfter ?? null,
    row.recoveriesAfter ?? null,
    row.userSteered === undefined ? null : row.userSteered ? 1 : 0,
    row.verdict ?? null,
    row.score ?? null,
    row.diagnosis ?? null,
    row.createdAt,
  );
}

export function finalizeSkillUsage(
  db: SessionDatabase,
  input: {
    sessionId: string;
    subagentId: string | null;
    since: number;
    outcome: string;
    errors: number;
    recoveries: number;
    corrections: number;
    verdict?: SkillUsageVerdict;
    score?: number | null;
    diagnosis?: string | null;
  },
): string[] {
  const subagentClause =
    input.subagentId === null ? "subagent_id IS NULL" : "subagent_id = ?";
  const baseArgs = [
    input.sessionId,
    input.since,
    ...(input.subagentId === null ? [] : [input.subagentId]),
  ];
  const rows = db
    .prepare(
      `SELECT id FROM skill_usage
       WHERE session_id = ? AND outcome IS NULL AND read_at >= ?
         AND ${subagentClause}`,
    )
    .all(...baseArgs) as Array<{ id: string }>;
  if (rows.length === 0) return [];

  const verdict =
    input.verdict ??
    (input.outcome === "idle" ? "pending" : "excluded");
  const score =
    input.score !== undefined ? input.score : verdictDefaultScore(verdict);

  db.prepare(
    `UPDATE skill_usage SET
      outcome = ?,
      errors_after = MAX(0, ? - errors_at_read),
      recoveries_after = MAX(0, ? - recoveries_at_read),
      user_steered = CASE WHEN ? > corrections_at_read THEN 1 ELSE 0 END,
      verdict = COALESCE(verdict, ?),
      score = CASE WHEN verdict IS NULL THEN ? ELSE score END,
      diagnosis = COALESCE(diagnosis, ?)
    WHERE session_id = ? AND outcome IS NULL AND read_at >= ?
      AND ${subagentClause}`,
  ).run(
    input.outcome,
    input.errors,
    input.recoveries,
    input.corrections,
    verdict,
    score,
    input.diagnosis ?? null,
    ...baseArgs,
  );
  return rows.map((r) => r.id);
}

export function updateSkillUsageVerdict(
  db: SessionDatabase,
  input: {
    id: string;
    verdict: SkillUsageVerdict;
    score?: number | null;
    diagnosis?: string | null;
  },
): boolean {
  const score =
    input.score !== undefined ? input.score : verdictDefaultScore(input.verdict);
  const res = db
    .prepare(
      `UPDATE skill_usage
       SET verdict = ?, score = ?, diagnosis = ?
       WHERE id = ?`,
    )
    .run(input.verdict, score, input.diagnosis ?? null, input.id);
  return Number(res.changes ?? 0) > 0;
}

export function reapStaleOpenSkillUsage(
  db: SessionDatabase,
  input?: {
    now?: number;
    maxAgeMs?: number;
    activeSessionIds?: ReadonlySet<string>;
  },
): number {
  const now = input?.now ?? Date.now();
  const cutoff = now - (input?.maxAgeMs ?? SKILL_USAGE_STALE_OPEN_MS);
  const rows = db
    .prepare(
      `SELECT id, session_id AS sessionId FROM skill_usage
       WHERE outcome IS NULL AND read_at < ?`,
    )
    .all(cutoff) as Array<{ id: string; sessionId: string }>;
  const staleIds = rows
    .filter((r) => !input?.activeSessionIds?.has(r.sessionId))
    .map((r) => r.id);
  if (staleIds.length === 0) return 0;
  const placeholders = staleIds.map(() => "?").join(", ");
  const res = db
    .prepare(
      `UPDATE skill_usage
       SET outcome = 'abandoned', verdict = 'excluded', score = NULL
       WHERE id IN (${placeholders})`,
    )
    .run(...staleIds);
  return Number(res.changes ?? 0);
}

export function listOpenSkillReadIds(
  db: SessionDatabase,
  options?: { now?: number; maxAgeMs?: number },
): string[] {
  const cutoff =
    (options?.now ?? Date.now()) - (options?.maxAgeMs ?? SKILL_USAGE_STALE_OPEN_MS);
  const rows = db
    .prepare(
      `SELECT DISTINCT skill_id AS skillId FROM skill_usage
       WHERE outcome IS NULL AND read_at >= ?`,
    )
    .all(cutoff) as Array<{ skillId: string }>;
  return rows.map((r) => r.skillId);
}

export function listSkillUsageByIds(
  db: SessionDatabase,
  ids: readonly string[],
): SkillUsageRow[] {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => "?").join(", ");
  const rows = db
    .prepare(`SELECT * FROM skill_usage WHERE id IN (${placeholders}) ORDER BY read_at ASC`)
    .all(...ids) as Array<Record<string, unknown>>;
  return rows.map(rowToUsage);
}

export function listSessionSkillReads(
  db: SessionDatabase,
  sessionId: string,
  since: number,
): string[] {
  const rows = db
    .prepare(
      `SELECT DISTINCT skill_id AS skillId FROM skill_usage
       WHERE session_id = ? AND read_at >= ?`,
    )
    .all(sessionId, since) as Array<{ skillId: string }>;
  return rows.map((r) => r.skillId);
}

function matchesRevision(rowRev: number | undefined, targetRev: number | undefined): boolean {
  if (targetRev === undefined) return true;
  if (rowRev === targetRev) return true;
  return targetRev === 1 && rowRev === undefined;
}

export function summarizeSkillUsage(
  db: SessionDatabase,
  options?: {
    skillId?: string;
    since?: number;
    revisionBySkillId?: ReadonlyMap<string, number>;
    windowSize?: number;
  },
): SkillUsageStatsRow[] {
  const where: string[] = [];
  const args: Array<string | number> = [];
  if (options?.skillId) {
    where.push("skill_id = ?");
    args.push(options.skillId);
  }
  if (options?.since !== undefined) {
    where.push("read_at >= ?");
    args.push(options.since);
  }
  const rawRows = db
    .prepare(
      `SELECT * FROM skill_usage
       ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY read_at DESC`,
    )
    .all(...args) as Array<Record<string, unknown>>;

  const windowSize = Math.max(1, options?.windowSize ?? SKILL_USAGE_DEFAULT_WINDOW);
  const grouped = new Map<string, SkillUsageRow[]>();
  for (const r of rawRows) {
    const row = rowToUsage(r);
    const list = grouped.get(row.skillId);
    if (list) list.push(row);
    else grouped.set(row.skillId, [row]);
  }

  const out: SkillUsageStatsRow[] = [];
  for (const [skillId, rows] of grouped) {
    const targetRev = options?.revisionBySkillId?.get(skillId);
    let allTimeUses = 0;
    let lastUsedAt = 0;
    let finished = 0;
    let successes = 0;
    let corrected = 0;
    let misrecalls = 0;
    let helpedCount = 0;
    let partialCount = 0;
    let misledCount = 0;
    let pendingCount = 0;
    let revSeenForMisrecall = 0;
    let consecutiveRoutineFailures = 0;
    let routineStreakBroken = false;

    for (const row of rows) {
      if (row.verdict !== "excluded") {
        allTimeUses += 1;
        if (row.readAt > lastUsedAt) lastUsedAt = row.readAt;
      }
      if (!matchesRevision(row.skillRevision, targetRev)) continue;

      if (row.source === "routine" && !routineStreakBroken) {
        if (row.verdict === "misled") {
          consecutiveRoutineFailures += 1;
        } else if (row.verdict === "helped" || row.verdict === "partial") {
          routineStreakBroken = true;
        }
      }

      if (row.verdict === "pending" || (row.outcome !== undefined && row.verdict === undefined)) {
        pendingCount += 1;
        continue;
      }
      if (row.verdict === "excluded" || row.verdict === undefined) continue;

      if (row.verdict === "irrelevant") {
        if (revSeenForMisrecall < windowSize) {
          misrecalls += 1;
          revSeenForMisrecall += 1;
        }
        continue;
      }

      if (finished >= windowSize) continue;
      finished += 1;
      revSeenForMisrecall += 1;
      const s = row.score ?? verdictDefaultScore(row.verdict) ?? 0;
      successes += s;
      if (row.userSteered) corrected += 1;
      if (row.verdict === "helped") helpedCount += 1;
      else if (row.verdict === "partial") partialCount += 1;
      else if (row.verdict === "misled") misledCount += 1;
    }

    out.push({
      skillId,
      uses: allTimeUses,
      lastUsedAt,
      finished,
      successes,
      corrected,
      misrecalls,
      helpedCount,
      partialCount,
      misledCount,
      pendingCount,
      allTimeUses,
      consecutiveRoutineFailures,
    });
  }
  return out;
}

export function listRecentSkillUsage(
  db: SessionDatabase,
  options: {
    skillId?: string;
    revision?: number;
    verdicts?: readonly SkillUsageVerdict[];
    since?: number;
    limit: number;
  },
): SkillUsageRow[] {
  const where: string[] = [];
  const args: Array<string | number> = [];
  if (options.skillId) {
    where.push("skill_id = ?");
    args.push(options.skillId);
  }
  if (options.revision !== undefined) {
    if (options.revision === 1) {
      where.push("(skill_revision = 1 OR skill_revision IS NULL)");
    } else {
      where.push("skill_revision = ?");
      args.push(options.revision);
    }
  }
  if (options.verdicts && options.verdicts.length > 0) {
    const placeholders = options.verdicts.map(() => "?").join(", ");
    where.push(`verdict IN (${placeholders})`);
    args.push(...options.verdicts);
  }
  if (options.since !== undefined) {
    where.push("read_at >= ?");
    args.push(options.since);
  }
  const rows = db
    .prepare(
      `SELECT * FROM skill_usage
       ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY read_at DESC LIMIT ?`,
    )
    .all(...args, Math.max(1, Math.min(500, options.limit))) as Array<Record<string, unknown>>;
  return rows.map(rowToUsage);
}

function rowToUsage(r: Record<string, unknown>): SkillUsageRow {
  const source: SkillUsageSource =
    r.source === "routine" || r.source === "workflow" ? "routine" : "read";
  const out: SkillUsageRow = {
    id: String(r.id),
    skillId: String(r.skill_id),
    skillName: String(r.skill_name),
    sessionId: String(r.session_id),
    source,
    readAt: Number(r.read_at),
    errorsAtRead: Number(r.errors_at_read) || 0,
    recoveriesAtRead: Number(r.recoveries_at_read) || 0,
    correctionsAtRead: Number(r.corrections_at_read) || 0,
    createdAt: Number(r.created_at),
  };
  if (r.skill_revision != null) out.skillRevision = Number(r.skill_revision);
  if (typeof r.subagent_id === "string") out.subagentId = r.subagent_id;
  if (typeof r.outcome === "string") out.outcome = r.outcome;
  if (r.errors_after != null) out.errorsAfter = Number(r.errors_after);
  if (r.recoveries_after != null) out.recoveriesAfter = Number(r.recoveries_after);
  if (r.user_steered != null) out.userSteered = Number(r.user_steered) === 1;
  if (
    typeof r.verdict === "string" &&
    ["helped", "partial", "misled", "irrelevant", "excluded", "pending"].includes(r.verdict)
  ) {
    out.verdict = r.verdict as SkillUsageVerdict;
  }
  if (r.score != null && Number.isFinite(Number(r.score))) out.score = Number(r.score);
  if (typeof r.diagnosis === "string" && r.diagnosis.trim()) out.diagnosis = r.diagnosis;
  return out;
}
