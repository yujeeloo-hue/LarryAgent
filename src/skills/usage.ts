import { randomUUID } from "node:crypto";
import type { SessionDatabase } from "../session/db/openDb.js";
import {
  finalizeSkillUsage,
  insertSkillUsage,
  listOpenSkillReadIds,
  listRecentSkillUsage,
  listSkillUsageByIds,
  reapStaleOpenSkillUsage,
  summarizeSkillUsage,
  updateSkillUsageVerdict,
  verdictDefaultScore,
  type SkillUsageRow,
  type SkillUsageSource,
  type SkillUsageStatsRow,
  type SkillUsageVerdict,
} from "../session/db/skillUsageRepository.js";

let db: SessionDatabase | null = null;
let revisionProvider: (() => ReadonlyMap<string, number>) | null = null;
const finalizeListeners = new Set<(sessionId: string) => void>();
const scoredListeners = new Set<(skillIds: string[]) => void>();

export function onSkillUsageFinalized(listener: (sessionId: string) => void): () => void {
  finalizeListeners.add(listener);
  return () => finalizeListeners.delete(listener);
}

export function onSkillUsageScored(listener: (skillIds: string[]) => void): () => void {
  scoredListeners.add(listener);
  return () => scoredListeners.delete(listener);
}

function emitScored(skillIds: readonly string[]): void {
  const unique = [...new Set(skillIds.filter(Boolean))];
  if (unique.length === 0) return;
  for (const listener of scoredListeners) {
    try {
      listener(unique);
    } catch (err) {
      console.warn("[skill-usage] scored listener failed", err);
    }
  }
}

export function configureSkillUsage(options: {
  db: SessionDatabase | null;
  getCurrentRevisions?: () => ReadonlyMap<string, number>;
}): void {
  db = options.db;
  if (options.getCurrentRevisions !== undefined) {
    revisionProvider = options.getCurrentRevisions;
  } else if (options.db === null) {
    revisionProvider = null;
  }
  if (db) {
    guard("reap_startup", 0, (d) => reapStaleOpenSkillUsage(d));
  }
}

export function isSkillUsageConfigured(): boolean {
  return db !== null;
}

function guard<T>(label: string, fallback: T, fn: (d: SessionDatabase) => T): T {
  if (!db) return fallback;
  try {
    return fn(db);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[skill-usage] ${label} failed: ${message}`);
    return fallback;
  }
}

export type TurnOutcomeCounters = {
  errors: number;
  recoveries: number;
  corrections: number;
};

export function recordSkillRead(input: {
  skillId: string;
  skillName: string;
  skillRevision?: number;
  sessionId: string;
  subagentId?: string;
  at?: number;
  counters: TurnOutcomeCounters;
}): string | null {
  return guard<string | null>("record", null, (d) => {
    const at = input.at ?? Date.now();
    const id = randomUUID();
    insertSkillUsage(d, {
      id,
      skillId: input.skillId,
      skillName: input.skillName,
      ...(input.skillRevision !== undefined ? { skillRevision: input.skillRevision } : {}),
      sessionId: input.sessionId,
      ...(input.subagentId ? { subagentId: input.subagentId } : {}),
      source: "read",
      readAt: at,
      errorsAtRead: input.counters.errors,
      recoveriesAtRead: input.counters.recoveries,
      correctionsAtRead: input.counters.corrections,
      createdAt: at,
    });
    return id;
  });
}

export function recordSkillWorkflowRun(input: {
  skillId: string;
  skillName: string;
  skillRevision?: number;
  sessionId: string;
  verdict: Extract<SkillUsageVerdict, "helped" | "misled" | "excluded">;
  diagnosis?: string;
  at?: number;
}): string | null {
  const id = guard<string | null>("record_workflow", null, (d) => {
    const at = input.at ?? Date.now();
    const rowId = randomUUID();
    const score = verdictDefaultScore(input.verdict);
    insertSkillUsage(d, {
      id: rowId,
      skillId: input.skillId,
      skillName: input.skillName,
      ...(input.skillRevision !== undefined ? { skillRevision: input.skillRevision } : {}),
      sessionId: input.sessionId,
      source: "workflow",
      readAt: at,
      errorsAtRead: 0,
      recoveriesAtRead: 0,
      correctionsAtRead: 0,
      outcome: input.verdict === "excluded" ? "cancelled" : "idle",
      errorsAfter: input.verdict === "misled" ? 1 : 0,
      recoveriesAfter: 0,
      userSteered: false,
      verdict: input.verdict,
      ...(score !== null ? { score } : {}),
      ...(input.diagnosis ? { diagnosis: input.diagnosis } : {}),
      createdAt: at,
    });
    return rowId;
  });
  if (id && input.verdict !== "excluded") {
    emitScored([input.skillId]);
  }
  return id;
}

export function finalizeTurnSkillUsage(input: {
  sessionId: string;
  subagentId?: string;
  turnStartedAt: number;
  outcome: string;
  counters: TurnOutcomeCounters;
  verdict?: SkillUsageVerdict;
  score?: number | null;
  diagnosis?: string | null;
}): string[] {
  const finalizedIds = guard("finalize", [] as string[], (d) =>
    finalizeSkillUsage(d, {
      sessionId: input.sessionId,
      subagentId: input.subagentId ?? null,
      since: input.turnStartedAt,
      outcome: input.outcome,
      errors: input.counters.errors,
      recoveries: input.counters.recoveries,
      corrections: input.counters.corrections,
      ...(input.verdict !== undefined ? { verdict: input.verdict } : {}),
      ...(input.score !== undefined ? { score: input.score } : {}),
      ...(input.diagnosis !== undefined ? { diagnosis: input.diagnosis } : {}),
    }),
  );
  if (finalizedIds.length > 0) {
    for (const listener of finalizeListeners) {
      try {
        listener(input.sessionId);
      } catch (err) {
        console.warn("[skill-usage] finalize listener failed", err);
      }
    }
  }
  return finalizedIds;
}

export type SkillUsageVerdictUpdate = {
  id: string;
  skillId: string;
  verdict: SkillUsageVerdict;
  score?: number | null;
  diagnosis?: string | null;
};

export function saveSkillUsageVerdicts(
  updates: ReadonlyArray<SkillUsageVerdictUpdate>,
): number {
  if (updates.length === 0) return 0;
  const changedSkills: string[] = [];
  let updatedCount = 0;
  guard("save_verdicts", undefined, (d) => {
    for (const u of updates) {
      if (
        updateSkillUsageVerdict(d, {
          id: u.id,
          verdict: u.verdict,
          ...(u.score !== undefined ? { score: u.score } : {}),
          ...(u.diagnosis !== undefined ? { diagnosis: u.diagnosis } : {}),
        })
      ) {
        updatedCount += 1;
        if (u.verdict !== "excluded" && u.verdict !== "pending") {
          changedSkills.push(u.skillId);
        }
      }
    }
  });
  if (changedSkills.length > 0) {
    emitScored(changedSkills);
  }
  return updatedCount;
}

export function reapStaleSkillReads(options?: {
  now?: number;
  maxAgeMs?: number;
  activeSessionIds?: ReadonlySet<string>;
}): number {
  return guard("reap", 0, (d) => reapStaleOpenSkillUsage(d, options));
}

export function listOpenSkillReads(options?: {
  now?: number;
  maxAgeMs?: number;
}): Set<string> {
  return new Set(guard("open", [] as string[], (d) => listOpenSkillReadIds(d, options)));
}

export function getSkillUsageByIds(ids: readonly string[]): SkillUsageRow[] {
  return guard("by_ids", [], (d) => listSkillUsageByIds(d, ids));
}

export function getSkillUsageStats(options?: {
  skillId?: string;
  since?: number;
  revisionBySkillId?: ReadonlyMap<string, number>;
  windowSize?: number;
}): SkillUsageStatsRow[] {
  const revisionBySkillId =
    options?.revisionBySkillId ?? revisionProvider?.() ?? undefined;
  return guard("stats", [], (d) =>
    summarizeSkillUsage(d, {
      ...(options?.skillId ? { skillId: options.skillId } : {}),
      ...(options?.since !== undefined ? { since: options.since } : {}),
      ...(revisionBySkillId ? { revisionBySkillId } : {}),
      ...(options?.windowSize !== undefined ? { windowSize: options.windowSize } : {}),
    }),
  );
}

export function listRecentSkillReads(options: {
  skillId?: string;
  revision?: number;
  verdicts?: readonly SkillUsageVerdict[];
  since?: number;
  limit: number;
}): SkillUsageRow[] {
  return guard("recent", [], (d) => listRecentSkillUsage(d, options));
}

export type {
  SkillUsageRow,
  SkillUsageSource,
  SkillUsageStatsRow,
  SkillUsageVerdict,
};
