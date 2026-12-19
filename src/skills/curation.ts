import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Session, ToolCallPart } from "../session/types.js";
import type { SkillManager } from "./manager.js";
import {
  applySkillProposalPayload,
  createSkillProposal,
  isSkillAutoApproveEnabled,
  type SkillProposalPayload,
} from "./proposals.js";
import { normalizeSkillName } from "./skillName.js";
import { isAutoGoverned, type SkillRecord } from "./types.js";
import type { SkillUsageRow, SkillUsageStatsRow } from "./usage.js";

export const CURATION_POOR_WINDOW = 20;
export const CURATION_POOR_MIN_FINISHED = 3;
export const CURATION_POOR_RATE = 0.6;
export const CURATION_POOR_ZERO_MIN_FINISHED = 2;
export const CURATION_MISRECALL_MIN_COUNT = 3;
export const CURATION_PER_SKILL_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;
export const CURATION_ERROR_BACKOFF_MS = 24 * 60 * 60 * 1000;
export const CURATION_MAX_POOR = 6;
export const CURATION_MAX_MISRECALL = 4;
export const CURATION_MAX_ITEMS = CURATION_MAX_POOR + CURATION_MAX_MISRECALL;
export const CURATION_REASON_PREFIX = "[curation]";

export const PROBATION_PROMOTE_MIN_SAMPLES = 3;
export const PROBATION_PROMOTE_MIN_RATE = 0.7;
export const PROBATION_FAST_PRUNE_MIN_SAMPLES = 2;
export const PROBATION_ZERO_USE_MAX_MS = 7 * 24 * 60 * 60 * 1000;
export const ACTIVE_STALE_MAX_MS = 30 * 24 * 60 * 60 * 1000;

export const OBSERVING_MIN_SAMPLES = 3;
export const OBSERVING_PASS_RATE = 0.7;
export const OBSERVING_IMPROVE_DELTA = 0.2;
export const OBSERVING_IMPROVE_FLOOR = 0.5;
export const OBSERVING_MAX_PATCH_STREAK = 2;
export const WORKFLOW_DEGRADE_FAILURES = 2;

const MAX_EVOLUTION_LESSONS = 5;
const STATE_FILE = ".curation.json";

export type SkillObservingBaseline = {
  previousRevision: number;
  targetRevision: number;
  baselineRate: number;
  baselineSamples: number;
  changeKind: "patch" | "tighten_description";
  changeSummary: string;
  appliedAt: number;
};

export type SkillEvolutionLesson = {
  at: number;
  revision: number;
  changeSummary: string;
  outcome: "improved" | "regressed" | "neutral" | "deprecated";
  reason: string;
};

export type SkillCurationEntry = {
  reviewedAt?: number;
  errorBackoffUntil?: number;
  patchStreak: number;
  observing?: SkillObservingBaseline;
  history: SkillEvolutionLesson[];
};

export type CurationDecision = {
  action: "patch" | "tighten_description" | "deprecate" | "keep";
  target?: string;
  description?: string;
  body?: string;
  superseded_by?: string;
  reason: string;
};

export type CurationItem =
  | {
      kind: "poor";
      skillIds: [string];
      uses: number;
      finished: number;
      successRate: number;
      helpedCount: number;
      partialCount: number;
      misledCount: number;
      misrecalls: number;
      diagnoses: string[];
      failedSessionIds: string[];
    }
  | {
      kind: "misrecall";
      skillIds: [string];
      uses: number;
      finished: number;
      successRate: number;
      helpedCount: number;
      misrecalls: number;
      diagnoses: string[];
      failedSessionIds: string[];
    };

export type CurationItemResult = {
  kind: CurationItem["kind"];
  skillIds?: string[];
  skills: string[];
  decision: CurationDecision["action"] | "error";
  applied: boolean;
  proposalId?: string;
  reason: string;
};

export type DeterministicMaintenanceAction = {
  skillId: string;
  skillName: string;
  kind:
    | "probation_promoted"
    | "probation_pruned_zero_rate"
    | "probation_pruned_unused"
    | "active_pruned_stale"
    | "observing_consolidated"
    | "observing_rolled_back"
    | "observing_exhausted_deprecated"
    | "observing_exhausted_proposed"
    | "observing_neutral_active"
    | "observing_reset_active";
  reason: string;
  proposalId?: string;
};

export type CurationResult = {
  at: number;
  trigger: string;
  maintenance?: DeterministicMaintenanceAction[];
  items: CurationItemResult[];
  error?: string;
};

export type CurationState = {
  lastRunAt?: number;
  autoWritesSinceRun: number;
  skills: Record<string, SkillCurationEntry>;
  touched: Record<string, number>;
  lastResult?: CurationResult;
};

export const CURATION_DECISION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    action: {
      type: "string",
      enum: ["patch", "tighten_description", "deprecate", "keep"],
    },
    target: { type: "string" },
    description: { type: "string" },
    body: { type: "string" },
    superseded_by: { type: "string" },
    reason: { type: "string" },
  },
  required: ["action", "reason"],
} as const;

export function ensureSkillCurationEntry(
  state: CurationState,
  skillId: string,
): SkillCurationEntry {
  let entry = state.skills[skillId];
  if (!entry) {
    entry = {
      ...(typeof state.touched[skillId] === "number"
        ? { reviewedAt: state.touched[skillId] }
        : {}),
      patchStreak: 0,
      history: [],
    };
    state.skills[skillId] = entry;
  }
  return entry;
}

function pushLesson(
  entry: SkillCurationEntry,
  lesson: SkillEvolutionLesson,
): void {
  entry.history = [...entry.history, lesson].slice(-MAX_EVOLUTION_LESSONS);
}

function normalizeEntry(raw: unknown, fallbackReviewedAt?: number): SkillCurationEntry {
  const obj =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const reviewedAt =
    typeof obj.reviewedAt === "number"
      ? obj.reviewedAt
      : typeof fallbackReviewedAt === "number"
        ? fallbackReviewedAt
        : undefined;
  const errorBackoffUntil =
    typeof obj.errorBackoffUntil === "number" ? obj.errorBackoffUntil : undefined;
  const patchStreak =
    typeof obj.patchStreak === "number" && obj.patchStreak >= 0
      ? Math.floor(obj.patchStreak)
      : 0;
  const observing =
    obj.observing &&
    typeof obj.observing === "object" &&
    typeof (obj.observing as Record<string, unknown>).previousRevision === "number" &&
    typeof (obj.observing as Record<string, unknown>).targetRevision === "number"
      ? (obj.observing as SkillObservingBaseline)
      : undefined;
  const history = Array.isArray(obj.history)
    ? (obj.history as SkillEvolutionLesson[]).slice(-MAX_EVOLUTION_LESSONS)
    : [];
  return {
    ...(reviewedAt !== undefined ? { reviewedAt } : {}),
    ...(errorBackoffUntil !== undefined ? { errorBackoffUntil } : {}),
    patchStreak,
    ...(observing ? { observing } : {}),
    history,
  };
}

export async function loadCurationState(
  skillsRoot: string,
): Promise<CurationState> {
  try {
    const raw = JSON.parse(
      await readFile(join(skillsRoot, STATE_FILE), "utf8"),
    ) as Partial<CurationState>;
    const legacyTouched =
      raw.touched && typeof raw.touched === "object" ? raw.touched : {};
    const skills: Record<string, SkillCurationEntry> = {};
    if (raw.skills && typeof raw.skills === "object") {
      for (const [id, entry] of Object.entries(raw.skills)) {
        skills[id] = normalizeEntry(entry, legacyTouched[id]);
      }
    }
    for (const [id, ts] of Object.entries(legacyTouched)) {
      if (!skills[id] && typeof ts === "number") {
        skills[id] = normalizeEntry({}, ts);
      }
    }
    const touched: Record<string, number> = {};
    for (const [id, entry] of Object.entries(skills)) {
      if (entry.reviewedAt !== undefined) touched[id] = entry.reviewedAt;
    }
    return {
      ...(typeof raw.lastRunAt === "number" ? { lastRunAt: raw.lastRunAt } : {}),
      autoWritesSinceRun:
        typeof raw.autoWritesSinceRun === "number" ? raw.autoWritesSinceRun : 0,
      skills,
      touched,
      ...(raw.lastResult ? { lastResult: raw.lastResult } : {}),
    };
  } catch {
    return { autoWritesSinceRun: 0, skills: {}, touched: {} };
  }
}

export async function saveCurationState(
  skillsRoot: string,
  state: CurationState,
): Promise<void> {
  const touched: Record<string, number> = {};
  for (const [id, entry] of Object.entries(state.skills)) {
    if (entry.reviewedAt !== undefined) touched[id] = entry.reviewedAt;
  }
  const toSave: CurationState = { ...state, touched };
  await mkdir(skillsRoot, { recursive: true });
  const target = join(skillsRoot, STATE_FILE);
  const temp = `${target}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(toSave, null, 2)}\n`, "utf8");
  await rename(temp, target);
}

export type ObservingEvaluationVerdict =
  | "pending"
  | "improved"
  | "regressed"
  | "exhausted"
  | "neutral";

/**
 * Pure 3-rule observing verifier enforcing BOTH sample count AND success rate.
 */
export function evaluateObservingSkill(input: {
  samples: number;
  rate: number;
  baselineRate: number;
  patchStreak: number;
}): ObservingEvaluationVerdict {
  const { samples, rate, baselineRate, patchStreak } = input;
  if (samples < OBSERVING_MIN_SAMPLES) {
    if (samples === 2 && rate === 0) {
      return patchStreak >= OBSERVING_MAX_PATCH_STREAK ? "exhausted" : "regressed";
    }
    return "pending";
  }
  if (
    rate >= OBSERVING_PASS_RATE ||
    (rate >= baselineRate + OBSERVING_IMPROVE_DELTA &&
      rate >= OBSERVING_IMPROVE_FLOOR)
  ) {
    return "improved";
  }
  if (patchStreak >= OBSERVING_MAX_PATCH_STREAK && rate < OBSERVING_IMPROVE_FLOOR) {
    return "exhausted";
  }
  if (rate < baselineRate) {
    return "regressed";
  }
  return "neutral";
}

/**
 * 0-token deterministic lifecycle progression, observing verification/rollback,
 * probation fast-screen, 30-day stale pruning, and workflow degradation scan.
 */
export async function runDeterministicSkillMaintenance(input: {
  manager: SkillManager;
  state: CurationState;
  stats: readonly SkillUsageStatsRow[];
  openReads: ReadonlySet<string>;
  now: number;
  autoApprove?: boolean;
}): Promise<{
  actions: DeterministicMaintenanceAction[];
  degradedWorkflowSkillIds: string[];
  stateChanged: boolean;
}> {
  const autoApprove = input.autoApprove ?? isSkillAutoApproveEnabled();
  const canAutoMutate = (skill: SkillRecord): boolean =>
    skill.governance !== "locked" && (isAutoGoverned(skill) || autoApprove);
  const statsById = new Map(input.stats.map((s) => [s.skillId, s]));
  const actions: DeterministicMaintenanceAction[] = [];
  const degradedWorkflowSkillIds: string[] = [];
  let stateChanged = false;

  for (const skill of input.manager.listRecords()) {
    if (skill.lifecycle === "deprecated" || skill.status === "deprecated") continue;
    const s = statsById.get(skill.id);
    if ((s?.consecutiveWorkflowFailures ?? 0) >= WORKFLOW_DEGRADE_FAILURES) {
      degradedWorkflowSkillIds.push(skill.id);
    }
    if (!skill.enabled) continue;
    if (input.openReads.has(skill.id)) continue;

    const finished = s?.finished ?? 0;
    const rate = finished > 0 ? (s!.successes / finished) : 0;
    const allTimeUses = s?.allTimeUses ?? s?.uses ?? 0;

    // 1. Observing verification & auto-rollback
    if (skill.lifecycle === "observing") {
      const entry = ensureSkillCurationEntry(input.state, skill.id);
      const base = entry.observing;
      if (!base || base.targetRevision !== skill.revision) {
        const reason = `${CURATION_REASON_PREFIX} observing exited to active (revision changed externally)`;
        await input.manager.setLifecycle(skill.id, "active", {
          actor: "reflector",
          reason,
        });
        delete entry.observing;
        stateChanged = true;
        actions.push({
          skillId: skill.id,
          skillName: skill.name,
          kind: "observing_reset_active",
          reason,
        });
        continue;
      }

      const verdict = evaluateObservingSkill({
        samples: finished,
        rate,
        baselineRate: base.baselineRate,
        patchStreak: entry.patchStreak,
      });

      if (verdict === "pending") {
        const lastActivity = Math.max(s?.lastUsedAt ?? 0, base.appliedAt);
        if (
          isAutoGoverned(skill) &&
          input.now - lastActivity >= ACTIVE_STALE_MAX_MS
        ) {
          const reason = `${CURATION_REASON_PREFIX} deprecated after 30+ days unused during observing`;
          await input.manager.deprecateSkill(skill.id, {}, { actor: "reflector", reason });
          delete entry.observing;
          pushLesson(entry, {
            at: input.now,
            revision: skill.revision,
            changeSummary: base.changeSummary,
            outcome: "deprecated",
            reason,
          });
          stateChanged = true;
          actions.push({
            skillId: skill.id,
            skillName: skill.name,
            kind: "active_pruned_stale",
            reason,
          });
        }
        continue;
      }

      const pct = Math.round(rate * 100);
      const basePct = Math.round(base.baselineRate * 100);

      if (verdict === "improved") {
        const reason = `${CURATION_REASON_PREFIX} observing consolidated: rev ${skill.revision} reached ${pct}% over ${finished} sample(s) (baseline ${basePct}%)`;
        await input.manager.setLifecycle(skill.id, "active", {
          actor: "reflector",
          reason,
        });
        entry.patchStreak = 0;
        delete entry.observing;
        pushLesson(entry, {
          at: input.now,
          revision: skill.revision,
          changeSummary: base.changeSummary,
          outcome: "improved",
          reason,
        });
        stateChanged = true;
        actions.push({
          skillId: skill.id,
          skillName: skill.name,
          kind: "observing_consolidated",
          reason,
        });
        continue;
      }

      if (verdict === "exhausted") {
        const reason = `${CURATION_REASON_PREFIX} ${entry.patchStreak} consecutive optimization cycles failed to reach 50% (${pct}% over ${finished} sample(s))`;
        delete entry.observing;
        pushLesson(entry, {
          at: input.now,
          revision: skill.revision,
          changeSummary: base.changeSummary,
          outcome: "deprecated",
          reason,
        });
        stateChanged = true;
        if (canAutoMutate(skill)) {
          await input.manager.deprecateSkill(skill.id, {}, { actor: "reflector", reason });
          actions.push({
            skillId: skill.id,
            skillName: skill.name,
            kind: "observing_exhausted_deprecated",
            reason,
          });
        } else if (skill.governance === "propose_only") {
          const proposal = await createSkillProposal({
            payload: { kind: "deprecate", targetId: skill.id },
            targets: [skill],
            reason,
            actor: "reflector",
            now: input.now,
          });
          await input.manager.setLifecycle(skill.id, "active", {
            actor: "reflector",
            reason,
          });
          actions.push({
            skillId: skill.id,
            skillName: skill.name,
            kind: "observing_exhausted_proposed",
            reason,
            proposalId: proposal.id,
          });
        } else {
          await input.manager.setLifecycle(skill.id, "active", {
            actor: "reflector",
            reason,
          });
        }
        continue;
      }

      if (verdict === "regressed") {
        const reason = `${CURATION_REASON_PREFIX} observing regressed to ${pct}% over ${finished} sample(s) (baseline ${basePct}%); rolling back to rev ${base.previousRevision}`;
        delete entry.observing;
        pushLesson(entry, {
          at: input.now,
          revision: skill.revision,
          changeSummary: base.changeSummary,
          outcome: "regressed",
          reason,
        });
        stateChanged = true;
        if (canAutoMutate(skill)) {
          try {
            await input.manager.restoreRevision(skill.id, base.previousRevision, {
              actor: "reflector",
              reason,
              preserveGovernance: true,
            });
          } catch {
            await input.manager.setLifecycle(skill.id, "active", {
              actor: "reflector",
              reason,
            });
          }
        } else {
          await input.manager.setLifecycle(skill.id, "active", {
            actor: "reflector",
            reason,
          });
        }
        actions.push({
          skillId: skill.id,
          skillName: skill.name,
          kind: "observing_rolled_back",
          reason,
        });
        continue;
      }

      // neutral
      const reason = `${CURATION_REASON_PREFIX} observing neutral (${pct}% over ${finished} sample(s), baseline ${basePct}%); returning to active`;
      await input.manager.setLifecycle(skill.id, "active", {
        actor: "reflector",
        reason,
      });
      delete entry.observing;
      pushLesson(entry, {
        at: input.now,
        revision: skill.revision,
        changeSummary: base.changeSummary,
        outcome: "neutral",
        reason,
      });
      stateChanged = true;
      actions.push({
        skillId: skill.id,
        skillName: skill.name,
        kind: "observing_neutral_active",
        reason,
      });
      continue;
    }

    // 2. Probation promotion & fast-screen
    if (skill.lifecycle === "probation") {
      if (
        finished >= PROBATION_PROMOTE_MIN_SAMPLES &&
        rate >= PROBATION_PROMOTE_MIN_RATE
      ) {
        const reason = `${CURATION_REASON_PREFIX} promoted from probation (${Math.round(rate * 100)}% over ${finished} sample(s))`;
        await input.manager.setLifecycle(skill.id, "active", {
          actor: "reflector",
          reason,
        });
        actions.push({
          skillId: skill.id,
          skillName: skill.name,
          kind: "probation_promoted",
          reason,
        });
        continue;
      }
      if (!isAutoGoverned(skill)) continue;
      if (finished >= PROBATION_FAST_PRUNE_MIN_SAMPLES && rate === 0) {
        const reason = `${CURATION_REASON_PREFIX} deprecated from probation (0% success over ${finished} sample(s))`;
        await input.manager.deprecateSkill(skill.id, {}, { actor: "reflector", reason });
        actions.push({
          skillId: skill.id,
          skillName: skill.name,
          kind: "probation_pruned_zero_rate",
          reason,
        });
        continue;
      }
      if (
        allTimeUses === 0 &&
        skill.createdAt !== undefined &&
        input.now - skill.createdAt >= PROBATION_ZERO_USE_MAX_MS
      ) {
        const reason = `${CURATION_REASON_PREFIX} deprecated from probation (0 uses in 7+ days)`;
        await input.manager.deprecateSkill(skill.id, {}, { actor: "reflector", reason });
        actions.push({
          skillId: skill.id,
          skillName: skill.name,
          kind: "probation_pruned_unused",
          reason,
        });
      }
      continue;
    }

    // 3. Active 30-day stale pruning (auto-governed only)
    if (skill.lifecycle === "active" && isAutoGoverned(skill)) {
      const lastActivity = Math.max(s?.lastUsedAt ?? 0, skill.createdAt ?? 0);
      if (lastActivity > 0 && input.now - lastActivity >= ACTIVE_STALE_MAX_MS) {
        const days = Math.floor((input.now - lastActivity) / 86_400_000);
        const reason = `${CURATION_REASON_PREFIX} deprecated after ${days} days unused`;
        await input.manager.deprecateSkill(skill.id, {}, { actor: "reflector", reason });
        actions.push({
          skillId: skill.id,
          skillName: skill.name,
          kind: "active_pruned_stale",
          reason,
        });
      }
    }
  }

  return { actions, degradedWorkflowSkillIds, stateChanged };
}

function isSkillCooledDown(
  state: Pick<CurationState, "skills" | "touched">,
  skillId: string,
  now: number,
): boolean {
  const entry = state.skills?.[skillId];
  const reviewedAt = entry?.reviewedAt ?? state.touched?.[skillId];
  if (
    reviewedAt !== undefined &&
    now - reviewedAt < CURATION_PER_SKILL_COOLDOWN_MS
  ) {
    return true;
  }
  if (
    entry?.errorBackoffUntil !== undefined &&
    now < entry.errorBackoffUntil
  ) {
    return true;
  }
  return false;
}

function collectEvidence(
  rows: readonly SkillUsageRow[],
  revision: number,
  verdicts: readonly ("partial" | "misled" | "irrelevant")[],
): { diagnoses: string[]; failedSessionIds: string[] } {
  const wanted = new Set<string>(verdicts);
  const matching = rows.filter(
    (r) =>
      r.skillRevision === revision &&
      r.verdict !== undefined &&
      wanted.has(r.verdict),
  );
  const diagCounts = new Map<string, number>();
  const sessions: string[] = [];
  const seenSessions = new Set<string>();
  for (const row of matching) {
    const d = row.diagnosis?.trim();
    if (d) {
      diagCounts.set(d, (diagCounts.get(d) ?? 0) + 1);
    }
    if (row.sessionId && !seenSessions.has(row.sessionId)) {
      seenSessions.add(row.sessionId);
      sessions.push(row.sessionId);
    }
  }
  const diagnoses = [...diagCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([text, count]) => (count > 1 ? `${text} (×${count})` : text));
  return { diagnoses, failedSessionIds: sessions.slice(0, 5) };
}

export function preselectCurationItems(input: {
  records: SkillRecord[];
  stats: SkillUsageStatsRow[];
  recentUsage: (skillId: string) => SkillUsageRow[];
  openReads: ReadonlySet<string>;
  state?: Pick<CurationState, "skills" | "touched">;
  touched?: Record<string, number>;
  now: number;
}): CurationItem[] {
  const statsById = new Map(input.stats.map((s) => [s.skillId, s]));
  const cooldownState: Pick<CurationState, "skills" | "touched"> =
    input.state ?? { skills: {}, touched: input.touched ?? {} };

  const poorCandidates: Array<{ item: CurationItem; risk: number }> = [];
  const misrecallCandidates: Array<{ item: CurationItem; risk: number }> = [];

  for (const r of input.records) {
    if (!r.enabled || r.status === "deprecated") continue;
    if (r.lifecycle === "deprecated" || r.lifecycle === "observing") continue;
    if (r.governance === "locked") continue;
    if (input.openReads.has(r.id)) continue;
    if (isSkillCooledDown(cooldownState, r.id, input.now)) continue;

    const s = statsById.get(r.id);
    if (!s) continue;
    const finished = s.finished;
    const rate = finished > 0 ? s.successes / finished : 0;

    // Bucket 1: Poor performance on active skills
    if (
      r.lifecycle === "active" &&
      ((finished >= CURATION_POOR_ZERO_MIN_FINISHED && rate === 0) ||
        (finished >= CURATION_POOR_MIN_FINISHED && rate < CURATION_POOR_RATE))
    ) {
      const recent = input.recentUsage(r.id).slice(0, CURATION_POOR_WINDOW);
      const evidence = collectEvidence(recent, r.revision, ["misled", "partial"]);
      const risk =
        (s.misledCount * 2 + s.partialCount) * (1 - rate) + (rate === 0 ? 1 : 0);
      poorCandidates.push({
        risk,
        item: {
          kind: "poor",
          skillIds: [r.id],
          uses: s.uses,
          finished,
          successRate: rate,
          helpedCount: s.helpedCount,
          partialCount: s.partialCount,
          misledCount: s.misledCount,
          misrecalls: s.misrecalls,
          diagnoses: evidence.diagnoses,
          failedSessionIds: evidence.failedSessionIds,
        },
      });
      continue;
    }

    // Bucket 2: High misrecall (bad trigger description)
    if (
      (r.lifecycle === "active" || r.lifecycle === "probation") &&
      s.misrecalls >= CURATION_MISRECALL_MIN_COUNT &&
      s.misrecalls > s.helpedCount
    ) {
      const recent = input.recentUsage(r.id).slice(0, CURATION_POOR_WINDOW);
      const evidence = collectEvidence(recent, r.revision, ["irrelevant"]);
      misrecallCandidates.push({
        risk: s.misrecalls - s.helpedCount,
        item: {
          kind: "misrecall",
          skillIds: [r.id],
          uses: s.uses,
          finished,
          successRate: rate,
          helpedCount: s.helpedCount,
          misrecalls: s.misrecalls,
          diagnoses: evidence.diagnoses,
          failedSessionIds: evidence.failedSessionIds,
        },
      });
    }
  }

  poorCandidates.sort((a, b) => b.risk - a.risk);
  misrecallCandidates.sort((a, b) => b.risk - a.risk);

  return [
    ...poorCandidates.slice(0, CURATION_MAX_POOR).map((c) => c.item),
    ...misrecallCandidates.slice(0, CURATION_MAX_MISRECALL).map((c) => c.item),
  ].slice(0, CURATION_MAX_ITEMS);
}

export function curationTrigger(input: {
  state: CurationState;
  now: number;
  enabled: boolean;
  records: SkillRecord[];
  stats: SkillUsageStatsRow[];
  recentUsage: (skillId: string) => SkillUsageRow[];
  openReads: ReadonlySet<string>;
}): string | null {
  if (!input.enabled) return null;
  const items = preselectCurationItems({
    records: input.records,
    stats: input.stats,
    recentUsage: input.recentUsage,
    openReads: input.openReads,
    state: input.state,
    now: input.now,
  });
  if (items.some((i) => i.kind === "poor")) return "poor_skill";
  if (items.some((i) => i.kind === "misrecall")) return "misrecall_skill";
  return null;
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n…(clipped)`;
}

function extractSessionFailureExcerpt(session: Session): string | null {
  if (!session.messages.length) return null;
  const userMsg = [...session.messages]
    .reverse()
    .find((m) => m.role === "user");
  const userText = userMsg
    ? userMsg.parts
        .map((p) => (p.type === "text" ? p.text : ""))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 200)
    : "";
  const calls = new Map<string, ToolCallPart>();
  const errors: string[] = [];
  for (const msg of session.messages.slice(-24)) {
    for (const part of msg.parts) {
      if (part.type === "tool_call") calls.set(part.id, part);
      else if (part.type === "tool_result" && part.returnCode !== 0) {
        const call = calls.get(part.toolCallId);
        const toolName =
          call?.name === "tool_call" && typeof call.arguments.name === "string"
            ? call.arguments.name
            : (call?.name ?? "tool");
        const errText = part.content
          .map((c) => (c.type === "text" ? c.text : ""))
          .join(" ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(-180);
        errors.push(`${toolName} (rc=${part.returnCode}): ${errText}`);
      }
    }
  }
  const parts: string[] = [];
  if (userText) parts.push(`user: "${userText}"`);
  if (errors.length > 0) parts.push(`errors: ${errors.slice(-2).join(" | ")}`);
  return parts.length > 0 ? parts.join(" ; ") : null;
}

export function curationItemPrompt(
  item: CurationItem,
  records: Map<string, SkillRecord>,
  stats: Map<string, SkillUsageStatsRow>,
  _now: number,
  options?: {
    state?: CurationState;
    getSession?: (sessionId: string) => Session | undefined;
  },
): string {
  const id = item.skillIds[0];
  const r = records.get(id);
  const s = stats.get(id);
  const entry = options?.state?.skills?.[id];

  const header =
    item.kind === "misrecall"
      ? `Case: HIGH MISRECALL — this skill was read and judged irrelevant ${item.misrecalls} time(s) (vs ${item.helpedCount} helped). Its trigger description is likely too broad or ambiguous. Consider "tighten_description" (keeping the body intact) or "deprecate" if useless.`
      : `Case: POOR PERFORMANCE — on rev ${r?.revision ?? "?"}, weighted success rate is ${Math.round(item.successRate * 100)}% over ${item.finished} valid sample(s) (helped=${item.helpedCount}, partial=${item.partialCount}, misled=${item.misledCount}, misrecalls=${item.misrecalls}). Fix the concrete root cause with "patch", narrow its trigger with "tighten_description", or "deprecate" if obsolete/unrepairable.`;

  const lines: string[] = [header, ""];
  if (r) {
    lines.push(
      `## ${r.name}`,
      `origin: ${r.origin} · governance: ${r.governance} · lifecycle: ${r.lifecycle} · project: ${r.project ?? "universal"} · revision: ${r.revision} · patchStreak: ${entry?.patchStreak ?? 0}`,
      `current rev stats: uses=${s?.uses ?? item.uses}, valid=${item.finished}, rate=${Math.round(item.successRate * 100)}%, misrecalls=${item.misrecalls}`,
      `description: ${r.description}`,
      "",
      clip(r.body, 4500),
      "",
    );
  }

  if (item.diagnoses.length > 0) {
    lines.push(
      "Causal diagnoses from recent turns:",
      ...item.diagnoses.map((d) => `- ${d}`),
      "",
    );
  }

  if (options?.getSession && item.failedSessionIds.length > 0) {
    const excerpts: string[] = [];
    for (const sid of item.failedSessionIds.slice(0, 2)) {
      const session = options.getSession(sid);
      if (!session) continue;
      const excerpt = extractSessionFailureExcerpt(session);
      if (excerpt) excerpts.push(`- [${sid.slice(0, 8)}] ${excerpt}`);
    }
    if (excerpts.length > 0) {
      lines.push("Recent failed session excerpts:", ...excerpts, "");
    }
  }

  if (entry && entry.history.length > 0) {
    lines.push(
      "Past optimization lessons (DO NOT repeat strategies that already regressed):",
      ...entry.history.map(
        (h) =>
          `- rev ${h.revision} [${h.outcome}]: ${h.changeSummary} — ${h.reason}`,
      ),
      "",
    );
  }

  return lines.join("\n").trim();
}

export function parseCurationDecision(text: string): CurationDecision | null {
  const trimmed = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/, "");
  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (
    !["patch", "tighten_description", "deprecate", "keep"].includes(
      String(r.action),
    )
  ) {
    return null;
  }
  const str = (v: unknown): string | undefined =>
    typeof v === "string" && v.trim() ? v : undefined;
  const decision: CurationDecision = {
    action: r.action as CurationDecision["action"],
    reason: str(r.reason)?.trim().slice(0, 300) ?? "(no reason given)",
  };
  for (const key of ["target", "description", "body", "superseded_by"] as const) {
    const v = str(r[key]);
    if (v !== undefined) decision[key] = v;
  }
  return decision;
}

function byName(
  records: SkillRecord[],
  ref: string | undefined,
): SkillRecord | undefined {
  if (!ref) return undefined;
  const needle = normalizeSkillName(ref);
  return records.find((r) => r.id === ref || r.name === needle);
}

export function decisionPayload(
  decision: CurationDecision,
  itemSkills: SkillRecord[],
  allRecords: SkillRecord[],
):
  | { payload: SkillProposalPayload; targets: SkillRecord[] }
  | { error: string }
  | null {
  if (decision.action === "keep") return null;
  const target =
    byName(itemSkills, decision.target) ??
    (itemSkills.length === 1 ? itemSkills[0] : undefined);
  if (!target) return { error: `${decision.action} needs a target from the case` };

  if (decision.action === "deprecate") {
    const successor = byName(allRecords, decision.superseded_by);
    return {
      payload: {
        kind: "deprecate",
        targetId: target.id,
        ...(successor && successor.id !== target.id
          ? { supersededBy: successor.id }
          : {}),
      },
      targets: [target],
    };
  }

  if (decision.action === "tighten_description") {
    if (!decision.description?.trim()) {
      return { error: "tighten_description needs a non-empty description" };
    }
    return {
      payload: {
        kind: "patch",
        targetId: target.id,
        name: target.name,
        description: decision.description.trim(),
        body: target.body,
      },
      targets: [target],
    };
  }

  if (!decision.description?.trim() || !decision.body?.trim()) {
    return { error: "patch needs description and body" };
  }
  return {
    payload: {
      kind: "patch",
      targetId: target.id,
      name: target.name,
      description: decision.description.trim(),
      body: decision.body.trim(),
    },
    targets: [target],
  };
}

export async function applyCurationDecision(input: {
  item: CurationItem;
  decision: CurationDecision;
  manager: SkillManager;
  state?: CurationState;
  now?: number;
  autoApprove?: boolean;
}): Promise<CurationItemResult> {
  const autoApprove = input.autoApprove ?? isSkillAutoApproveEnabled();
  const now = input.now ?? Date.now();
  const all = input.manager.listRecords();
  const itemSkills = input.item.skillIds
    .map((id) => all.find((r) => r.id === id))
    .filter((r): r is SkillRecord => Boolean(r));
  const base = {
    kind: input.item.kind,
    skillIds: [...input.item.skillIds],
    skills: itemSkills.map((r) => r.name),
    reason: input.decision.reason,
  };
  const mapped = decisionPayload(input.decision, itemSkills, all);
  if (mapped === null) return { ...base, decision: "keep", applied: false };
  if ("error" in mapped) {
    return { ...base, decision: "error", applied: false, reason: mapped.error };
  }
  const target = mapped.targets[0]!;
  if (target.governance === "locked") {
    return {
      ...base,
      decision: "keep",
      applied: false,
      reason: "skill governance is locked",
    };
  }

  const reason = `${CURATION_REASON_PREFIX} ${input.decision.reason}`;
  if (
    autoApprove ||
    mapped.targets.every((t) => isAutoGoverned(t))
  ) {
    const previousRevision = target.revision;
    const [updated] = await applySkillProposalPayload(
      mapped.payload,
      input.manager,
      { actor: "reflector", reason, preserveGovernance: true },
    );
    if (
      updated &&
      (input.decision.action === "patch" ||
        input.decision.action === "tighten_description")
    ) {
      await input.manager.setLifecycle(updated.id, "observing", {
        actor: "reflector",
        reason: `${CURATION_REASON_PREFIX} entering observing after ${input.decision.action}`,
      });
      if (input.state) {
        const entry = ensureSkillCurationEntry(input.state, updated.id);
        if (input.decision.action === "patch") {
          entry.patchStreak += 1;
        }
        entry.observing = {
          previousRevision,
          targetRevision: updated.revision,
          baselineRate: input.item.successRate,
          baselineSamples: input.item.finished,
          changeKind: input.decision.action,
          changeSummary: input.decision.reason.slice(0, 180),
          appliedAt: now,
        };
      }
    }
    return { ...base, decision: input.decision.action, applied: true };
  }

  // propose_only: never auto-modify or auto-deprecate
  const proposal = await createSkillProposal({
    payload: mapped.payload,
    targets: mapped.targets,
    reason,
    actor: "reflector",
    now,
  });
  return {
    ...base,
    decision: input.decision.action,
    applied: false,
    proposalId: proposal.id,
  };
}

export function summarizeCurationResult(result: CurationResult): string {
  if (result.error) return `Skill library curation failed: ${result.error}`;
  const count = (action: string): number =>
    result.items.filter((i) => i.applied && i.decision === action).length;
  const suggestions = result.items.filter((i) => i.proposalId).length;
  const maint = result.maintenance ?? [];
  const promoted = maint.filter((m) => m.kind === "probation_promoted").length;
  const consolidated = maint.filter(
    (m) => m.kind === "observing_consolidated",
  ).length;
  const rolledBack = maint.filter(
    (m) => m.kind === "observing_rolled_back",
  ).length;
  const pruned = maint.filter(
    (m) =>
      m.kind === "probation_pruned_zero_rate" ||
      m.kind === "probation_pruned_unused" ||
      m.kind === "active_pruned_stale" ||
      m.kind === "observing_exhausted_deprecated",
  ).length;

  const parts = [
    count("patch") ? `patched ${count("patch")}` : "",
    count("tighten_description")
      ? `tightened ${count("tighten_description")}`
      : "",
    count("deprecate") + pruned ? `deprecated ${count("deprecate") + pruned}` : "",
    promoted ? `promoted ${promoted}` : "",
    consolidated ? `verified ${consolidated}` : "",
    rolledBack ? `rolled back ${rolledBack}` : "",
    suggestions ? `${suggestions} suggestion(s)` : "",
  ].filter(Boolean);
  return parts.length > 0
    ? `Skill library curated: ${parts.join(", ")}.`
    : `Skill library reviewed: no changes (${result.items.length} case(s)).`;
}
