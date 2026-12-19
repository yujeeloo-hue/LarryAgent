import { readFileSync, writeFileSync, renameSync, rmSync } from "node:fs";
import type { SessionDatabase } from "../session/db/index.js";
import {
  summarizeActionableToolMetrics,
  summarizeToolDailyFrequency,
} from "../session/db/index.js";
import { knowledgeBase } from "../knowledge/store.js";
import { knowledgeGuideFor } from "../knowledge/toolGuides.js";
import {
  getCanonicalToolDefinition,
  hashToolBaseDescription,
  isOverrideStaleForDefinition,
  resolveEffectiveToolDefinition,
} from "../tools/effectiveDoc.js";
import type { ToolDefinition } from "../tools/types.js";
import { resetToolDocRevisionCache, toolDocRevisionFor } from "../toolStats/docRevision.js";
import {
  classifyLiveMonitorTrend,
  computeMinObservationCalls,
  evaluatePostRevision,
  isToolOnCooldown,
  isToolOptimizationExcluded,
  meetsOptimizationThreshold,
  MULTI_VARIANT_TOOLS,
  TOOL_OPT_BACKOFF_COOLDOWN_MS,
  TOOL_OPT_EDIT_COOLDOWN_MS,
  TOOL_OPT_EXCEPTION_MATCHERS,
  TOOL_OPT_WINDOW_MS,
  toActionableMetrics,
} from "./eligibility.js";
import { toolDocOverrideStore } from "./overrideStore.js";
import type {
  ToolActionableMetrics,
  ToolDocConfidence,
  ToolDocDiagnosisCategory,
  ToolDocGuideEdit,
  ToolDocOptimizationAction,
  ToolDocOptimizationDecision,
  ToolDocOverrideEntry,
  ToolFailureCluster,
  ToolOptimizationHistoryItem,
  ToolOptimizationMonitorItem,
  ToolOptimizationMonitorSnapshot,
  ToolOptimizationState,
  ToolOptimizationTrackedTool,
} from "./types.js";

const MAX_DESCRIPTION_ABSOLUTE = 900;
const MAX_DESCRIPTION_GROWTH = 350;
const MIN_DESCRIPTION_SHRINK_RATIO = 0.6;
const MAX_SUPPLEMENT_CHARS = 320;
const MAX_PARAM_DESC_CHARS = 300;
const MAX_GUIDE_EDITS = 6;
const MAX_HISTORY_PER_TOOL = 12;

const FORBIDDEN_DOC_PATTERNS: readonly RegExp[] = [
  /\/Users\/[^\s"'`]+/,
  /\/home\/[^\s"'`]+/,
  /[A-Za-z]:\\Users\\[^\s"'`]+/,
  /\bsk-[a-zA-Z0-9_-]{12,}/,
  /\bghp_[a-zA-Z0-9]{16,}/,
  /\bBearer\s+[A-Za-z0-9._-]{12,}/i,
];

const VALID_CATEGORIES = new Set<ToolDocDiagnosisCategory>([
  "schema_misunderstanding",
  "constraint_unclear",
  "workflow_prerequisite",
  "code_or_env_issue",
  "transient_noise",
]);

const VALID_ACTIONS = new Set<ToolDocOptimizationAction>([
  "patch_description",
  "patch_guide",
  "patch_both",
  "no_change",
  "report_code_issue",
]);

const VALID_CONFIDENCES = new Set<ToolDocConfidence>(["high", "medium", "low"]);

export const TOOL_DOC_OPT_DECISION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    diagnosis_category: {
      type: "string",
      enum: [
        "schema_misunderstanding",
        "constraint_unclear",
        "workflow_prerequisite",
        "code_or_env_issue",
        "transient_noise",
      ],
    },
    action: {
      type: "string",
      enum: [
        "patch_description",
        "patch_guide",
        "patch_both",
        "no_change",
        "report_code_issue",
      ],
    },
    confidence: {
      type: "string",
      enum: ["high", "medium", "low"],
    },
    description: { type: "string" },
    supplement: { type: "string" },
    param_descriptions: {
      type: "object",
      additionalProperties: { type: "string" },
    },
    guide_edits: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          old_string: { type: "string" },
          new_string: { type: "string" },
        },
        required: ["old_string", "new_string"],
      },
    },
    target_error_patterns: {
      type: "array",
      items: { type: "string" },
    },
    reason: { type: "string" },
  },
  required: [
    "diagnosis_category",
    "action",
    "confidence",
    "target_error_patterns",
    "reason",
  ],
} as const;

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n…(clipped)`;
}

function pct(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

export function buildToolOptimizationPrompt(input: {
  toolName: string;
  canonicalDef: ToolDefinition;
  effectiveDef: ToolDefinition;
  metrics: ToolActionableMetrics;
  clusters: ToolFailureCluster[];
  guide: { id: string; title: string; body: string } | null;
  history: ToolOptimizationHistoryItem[];
}): string {
  const {
    toolName,
    canonicalDef,
    effectiveDef,
    metrics,
    clusters,
    guide,
    history,
  } = input;
  const isMultiVariant = MULTI_VARIANT_TOOLS.has(toolName);
  const lines: string[] = [
    `# Tool: ${toolName}`,
    `Current doc_revision: r${metrics.docRevision}`,
    `Actionable metrics (last 30d at r${metrics.docRevision}): ${metrics.actionableFailures} failures / ${metrics.actionableCalls} calls (${pct(metrics.failureRate)})`,
    ...(isMultiVariant
      ? [
          "IMPORTANT: This tool has multiple runtime mode variants (e.g. full vs restricted). Do NOT rewrite `description`; place concise universal call-time guidance in `supplement` (<= 300 chars) and/or refine shared `param_descriptions`.",
        ]
      : []),
    "",
    "## Current effective description",
    effectiveDef.description || "(empty)",
    "",
    "## Original built-in description",
    canonicalDef.description || "(empty)",
    "",
    "## JSON Schema (read-only)",
    clip(JSON.stringify(effectiveDef.parameters, null, 2), 3500),
    "",
    "## Failure clusters (top patterns)",
  ];

  for (const [index, cluster] of clusters.entries()) {
    lines.push(
      `### Pattern ${index + 1}: ${cluster.count}x (${pct(cluster.share)}) [${cluster.status}/${cluster.reason}${cluster.returnCode != null ? ` rc=${cluster.returnCode}` : ""}]`,
      `Signature: ${cluster.signature}`,
    );
    for (const sample of cluster.samples) {
      lines.push(
        `- args: ${sample.argumentsPreview}`,
        `  error: ${sample.errorMessage}`,
      );
    }
    lines.push("");
  }

  if (guide) {
    lines.push(
      `## Linked Knowledge Base guide (${guide.id} — ${guide.title})`,
      clip(guide.body, 4000),
      "",
    );
  } else {
    lines.push("## Linked Knowledge Base guide", "(none — do not use patch_guide)", "");
  }

  if (history.length > 0) {
    lines.push("## Recent optimization history");
    for (const item of history.slice(-3)) {
      const date = new Date(item.at).toISOString().slice(0, 10);
      lines.push(`- [${date}] ${item.outcome}: ${item.reason}`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

export function parseToolOptimizationDecision(
  text: string,
): ToolDocOptimizationDecision | null {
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
  const category = String(r.diagnosis_category ?? "");
  const action = String(r.action ?? "");
  const confidence = String(r.confidence ?? "");
  if (
    !VALID_CATEGORIES.has(category as ToolDocDiagnosisCategory) ||
    !VALID_ACTIONS.has(action as ToolDocOptimizationAction) ||
    !VALID_CONFIDENCES.has(confidence as ToolDocConfidence)
  ) {
    return null;
  }

  const reason =
    typeof r.reason === "string" && r.reason.trim()
      ? r.reason.trim().slice(0, 300)
      : "(no reason given)";
  const targetPatterns = Array.isArray(r.target_error_patterns)
    ? r.target_error_patterns
        .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        .map((x) => x.trim().slice(0, 160))
        .slice(0, 8)
    : [];

  const decision: ToolDocOptimizationDecision = {
    diagnosis_category: category as ToolDocDiagnosisCategory,
    action: action as ToolDocOptimizationAction,
    confidence: confidence as ToolDocConfidence,
    target_error_patterns: targetPatterns,
    reason,
  };

  if (typeof r.description === "string" && r.description.trim()) {
    decision.description = r.description.trim();
  }
  if (typeof r.supplement === "string" && r.supplement.trim()) {
    decision.supplement = r.supplement.trim();
  }
  if (
    r.param_descriptions &&
    typeof r.param_descriptions === "object" &&
    !Array.isArray(r.param_descriptions)
  ) {
    const map: Record<string, string> = {};
    for (const [key, value] of Object.entries(
      r.param_descriptions as Record<string, unknown>,
    )) {
      if (typeof value === "string" && value.trim()) {
        map[key.trim()] = value.trim();
      }
    }
    if (Object.keys(map).length > 0) {
      decision.param_descriptions = map;
    }
  }
  if (Array.isArray(r.guide_edits)) {
    const edits: ToolDocGuideEdit[] = [];
    for (const item of r.guide_edits) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const e = item as Record<string, unknown>;
      if (typeof e.old_string === "string" && typeof e.new_string === "string") {
        edits.push({ old_string: e.old_string, new_string: e.new_string });
      }
    }
    if (edits.length > 0) {
      decision.guide_edits = edits;
    }
  }
  return decision;
}

function hasForbiddenContent(text: string): boolean {
  return FORBIDDEN_DOC_PATTERNS.some((pattern) => pattern.test(text));
}

function countOccurrences(text: string, needle: string): number {
  let count = 0;
  let from = 0;
  for (;;) {
    const at = text.indexOf(needle, from);
    if (at < 0) return count;
    count += 1;
    from = at + needle.length;
  }
}

export type DecisionValidationResult =
  | { ok: true }
  | { ok: false; reason: string };

export function validateToolOptimizationDecision(input: {
  toolName: string;
  canonicalDef: ToolDefinition;
  effectiveDef: ToolDefinition;
  decision: ToolDocOptimizationDecision;
  guideBody: string | null;
}): DecisionValidationResult {
  const { toolName, canonicalDef, effectiveDef, decision, guideBody } = input;
  if (decision.action === "no_change" || decision.action === "report_code_issue") {
    return { ok: true };
  }

  if (decision.confidence !== "high") {
    return {
      ok: false,
      reason: `Autonomous apply requires high confidence (got ${decision.confidence}).`,
    };
  }

  if (
    decision.diagnosis_category === "code_or_env_issue" ||
    decision.diagnosis_category === "transient_noise"
  ) {
    return {
      ok: false,
      reason: `Cannot edit docs when diagnosis_category is ${decision.diagnosis_category}.`,
    };
  }

  const needsDesc =
    decision.action === "patch_description" || decision.action === "patch_both";
  const needsGuide =
    decision.action === "patch_guide" || decision.action === "patch_both";

  const isMultiVariant = MULTI_VARIANT_TOOLS.has(toolName);
  const baseDesc = canonicalDef.description ?? "";
  const currentDesc = effectiveDef.description ?? "";

  if (needsDesc) {
    const hasDesc = Boolean(decision.description?.trim());
    const hasSup = Boolean(decision.supplement?.trim());
    const hasParams = Boolean(
      decision.param_descriptions &&
        Object.keys(decision.param_descriptions).length > 0,
    );

    if (!hasDesc && !hasSup && !hasParams) {
      return {
        ok: false,
        reason: "Description patch provided no description, supplement, or param_descriptions.",
      };
    }

    if (isMultiVariant && hasDesc) {
      return {
        ok: false,
        reason: `Multi-variant tool ${toolName} must use supplement/param_descriptions instead of replacing description.`,
      };
    }

    if (hasDesc) {
      const next = decision.description!.trim();
      const maxLen = Math.max(
        MAX_DESCRIPTION_ABSOLUTE,
        baseDesc.length + MAX_DESCRIPTION_GROWTH,
      );
      if (next.length > maxLen) {
        return {
          ok: false,
          reason: `Proposed description is too long (${next.length} > ${maxLen} chars).`,
        };
      }
      if (next.length - baseDesc.length > MAX_DESCRIPTION_GROWTH) {
        return {
          ok: false,
          reason: `Proposed description grew by more than ${MAX_DESCRIPTION_GROWTH} chars.`,
        };
      }
      if (
        baseDesc.length >= 60 &&
        next.length < Math.floor(baseDesc.length * MIN_DESCRIPTION_SHRINK_RATIO)
      ) {
        return {
          ok: false,
          reason: "Proposed description truncated too much of the existing built-in guidance.",
        };
      }
      if (next === currentDesc.trim() && !hasParams) {
        return {
          ok: false,
          reason: "Proposed description is identical to the current description.",
        };
      }
      if (hasForbiddenContent(next)) {
        return {
          ok: false,
          reason: "Proposed description contains a forbidden path or secret pattern.",
        };
      }
    }

    if (hasSup) {
      const sup = decision.supplement!.trim();
      if (sup.length > MAX_SUPPLEMENT_CHARS) {
        return {
          ok: false,
          reason: `Proposed supplement exceeds ${MAX_SUPPLEMENT_CHARS} chars.`,
        };
      }
      if (hasForbiddenContent(sup)) {
        return {
          ok: false,
          reason: "Proposed supplement contains a forbidden path or secret pattern.",
        };
      }
    }

    if (hasParams) {
      const props = canonicalDef.parameters.properties;
      const validKeys =
        props && typeof props === "object" && !Array.isArray(props)
          ? new Set(Object.keys(props as Record<string, unknown>))
          : new Set<string>();
      for (const [key, val] of Object.entries(decision.param_descriptions!)) {
        if (!validKeys.has(key)) {
          return {
            ok: false,
            reason: `param_descriptions references unknown top-level property "${key}".`,
          };
        }
        if (val.length > MAX_PARAM_DESC_CHARS) {
          return {
            ok: false,
            reason: `param_descriptions.${key} exceeds ${MAX_PARAM_DESC_CHARS} chars.`,
          };
        }
        if (hasForbiddenContent(val)) {
          return {
            ok: false,
            reason: `param_descriptions.${key} contains a forbidden path or secret pattern.`,
          };
        }
      }
    }
  }

  if (needsGuide) {
    if (guideBody === null) {
      return {
        ok: false,
        reason: "Tool has no linked Knowledge Base guide to patch.",
      };
    }
    const edits = decision.guide_edits ?? [];
    if (edits.length === 0 || edits.length > MAX_GUIDE_EDITS) {
      return {
        ok: false,
        reason: `guide_edits must contain 1–${MAX_GUIDE_EDITS} edits.`,
      };
    }
    let simulated = guideBody;
    for (const [i, edit] of edits.entries()) {
      if (!edit.old_string) {
        return { ok: false, reason: `guide_edits[${i}].old_string is empty.` };
      }
      if (hasForbiddenContent(edit.new_string)) {
        return {
          ok: false,
          reason: `guide_edits[${i}].new_string contains a forbidden path or secret pattern.`,
        };
      }
      const matches = countOccurrences(simulated, edit.old_string);
      if (matches !== 1) {
        return {
          ok: false,
          reason: `guide_edits[${i}].old_string matched ${matches} places (must match exactly 1).`,
        };
      }
      simulated = simulated.replace(edit.old_string, () => edit.new_string);
    }
  }

  return { ok: true };
}

function pushHistory(
  tracked: ToolOptimizationTrackedTool,
  item: ToolOptimizationHistoryItem,
): void {
  tracked.history.push(item);
  if (tracked.history.length > MAX_HISTORY_PER_TOOL) {
    tracked.history.splice(0, tracked.history.length - MAX_HISTORY_PER_TOOL);
  }
}

function ensureTracked(
  state: ToolOptimizationState,
  toolName: string,
  now: number,
): ToolOptimizationTrackedTool {
  let tracked = state.tools[toolName];
  if (!tracked) {
    tracked = {
      toolName,
      status: "watching",
      cooldownUntil: 0,
      updatedAt: now,
      lastReason: "",
      history: [],
    };
    state.tools[toolName] = tracked;
  }
  return tracked;
}

function restoreGuideFromOverride(override: ToolDocOverrideEntry): void {
  if (!override.guideId || !knowledgeBase.isConfigured()) return;
  const doc = knowledgeBase.getDoc(override.guideId);
  if (!doc) return;
  if (override.guideWasBuiltinBefore) {
    if (doc.source === "override") {
      knowledgeBase.revertToBuiltin(override.guideId);
    }
    return;
  }
  if (typeof override.guidePreviousRaw === "string" && doc.filePath) {
    const tmp = `${doc.filePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, override.guidePreviousRaw, "utf8");
    try {
      renameSync(tmp, doc.filePath);
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
    knowledgeBase.invalidate();
  }
}

export function applyValidatedOptimization(input: {
  db: SessionDatabase;
  state: ToolOptimizationState;
  toolName: string;
  canonicalDef: ToolDefinition;
  decision: ToolDocOptimizationDecision;
  baseline: ToolActionableMetrics;
  now: number;
}): { applied: boolean; docRevisionAfter?: number; error?: string } {
  const { db, state, toolName, canonicalDef, decision, baseline, now } = input;
  const tracked = ensureTracked(state, toolName, now);

  if (decision.action === "no_change") {
    tracked.status = tracked.activeDocRevision !== undefined ? tracked.status : "neutral";
    tracked.cooldownUntil = now + TOOL_OPT_EDIT_COOLDOWN_MS;
    tracked.updatedAt = now;
    tracked.lastReason = decision.reason;
    tracked.diagnosisCategory = decision.diagnosis_category;
    pushHistory(tracked, {
      at: now,
      outcome: "no_change",
      docRevisionBefore: baseline.docRevision,
      failureRateBefore: baseline.failureRate,
      callsBefore: baseline.actionableCalls,
      reason: decision.reason,
    });
    return { applied: false };
  }

  if (decision.action === "report_code_issue") {
    tracked.status = "code_issue";
    tracked.cooldownUntil = now + TOOL_OPT_EDIT_COOLDOWN_MS;
    tracked.updatedAt = now;
    tracked.lastReason = decision.reason;
    tracked.diagnosisCategory = decision.diagnosis_category;
    tracked.targetPatterns = decision.target_error_patterns;
    tracked.baseline = baseline;
    pushHistory(tracked, {
      at: now,
      outcome: "code_issue",
      docRevisionBefore: baseline.docRevision,
      failureRateBefore: baseline.failureRate,
      callsBefore: baseline.actionableCalls,
      reason: decision.reason,
    });
    return { applied: false };
  }

  const existingOverride = toolDocOverrideStore.get(toolName);
  const nextRevision = (existingOverride?.revision ?? 0) + 1;

  resetToolDocRevisionCache();
  toolDocRevisionFor(db, toolName, canonicalDef);

  let guideId: string | undefined;
  let guideWasBuiltinBefore: boolean | undefined;
  let guidePreviousRaw: string | undefined;

  if (
    (decision.action === "patch_guide" || decision.action === "patch_both") &&
    decision.guide_edits &&
    decision.guide_edits.length > 0
  ) {
    const guide = knowledgeGuideFor(toolName);
    if (!guide) {
      return { applied: false, error: "Linked knowledge guide disappeared." };
    }
    guideId = guide.id;
    guideWasBuiltinBefore = guide.source === "builtin";
    if (!guideWasBuiltinBefore && guide.filePath) {
      try {
        guidePreviousRaw = readFileSync(guide.filePath, "utf8");
      } catch {
      }
    }
    const patched = knowledgeBase.patch({
      id: guide.id,
      edits: decision.guide_edits.map((e) => ({
        oldString: e.old_string,
        newString: e.new_string,
      })),
    });
    if (!patched.ok) {
      return { applied: false, error: patched.message };
    }
  }

  const baseHash = hashToolBaseDescription(canonicalDef.description ?? "");
  const isMultiVariant = MULTI_VARIANT_TOOLS.has(toolName);
  const entry: ToolDocOverrideEntry = {
    toolName,
    baseHash,
    ...(!isMultiVariant && decision.description
      ? { description: decision.description.trim() }
      : {}),
    ...(decision.supplement ? { supplement: decision.supplement.trim() } : {}),
    ...(decision.param_descriptions &&
    Object.keys(decision.param_descriptions).length > 0
      ? { paramDescriptions: decision.param_descriptions }
      : {}),
    ...(guideId
      ? {
          guideId,
          ...(guideWasBuiltinBefore !== undefined
            ? { guideWasBuiltinBefore }
            : {}),
          ...(guidePreviousRaw !== undefined ? { guidePreviousRaw } : {}),
        }
      : {}),
    revision: nextRevision,
    docRevisionAtApply: baseline.docRevision,
    reason: decision.reason,
    diagnosisCategory: decision.diagnosis_category,
    targetPatterns: decision.target_error_patterns,
    appliedAt: now,
    baseline,
  };

  toolDocOverrideStore.set(entry);
  resetToolDocRevisionCache();
  const nextDocRev = toolDocRevisionFor(db, toolName, canonicalDef);
  entry.docRevisionAtApply = nextDocRev;
  toolDocOverrideStore.set(entry);

  tracked.status = "watching";
  tracked.cooldownUntil = now + TOOL_OPT_EDIT_COOLDOWN_MS;
  tracked.updatedAt = now;
  tracked.lastReason = decision.reason;
  tracked.diagnosisCategory = decision.diagnosis_category;
  tracked.targetPatterns = decision.target_error_patterns;
  tracked.baseline = baseline;
  tracked.activeDocRevision = nextDocRev;
  delete tracked.lastEvaluatedMetrics;
  pushHistory(tracked, {
    at: now,
    outcome: "applied",
    docRevisionBefore: baseline.docRevision,
    docRevisionAfter: nextDocRev,
    failureRateBefore: baseline.failureRate,
    callsBefore: baseline.actionableCalls,
    reason: decision.reason,
  });

  return { applied: true, docRevisionAfter: nextDocRev };
}

export function revertToolOptimizationOverride(input: {
  db: SessionDatabase;
  state: ToolOptimizationState;
  toolName: string;
  outcome: "reverted_regression" | "reverted_manual" | "deactivated_stale";
  reason: string;
  currentMetrics?: ToolActionableMetrics;
  now: number;
}): boolean {
  const { db, state, toolName, outcome, reason, currentMetrics, now } = input;
  const removed = toolDocOverrideStore.remove(toolName);
  if (!removed) return false;

  try {
    restoreGuideFromOverride(removed);
  } catch {
  }
  resetToolDocRevisionCache();
  const canonical = getCanonicalToolDefinition(toolName);
  if (canonical) {
    toolDocRevisionFor(db, toolName, canonical);
  }

  const tracked = ensureTracked(state, toolName, now);
  tracked.status = outcome === "deactivated_stale" ? "stale" : "reverted";
  tracked.cooldownUntil =
    now +
    (outcome === "deactivated_stale"
      ? TOOL_OPT_EDIT_COOLDOWN_MS
      : TOOL_OPT_BACKOFF_COOLDOWN_MS);
  tracked.updatedAt = now;
  tracked.lastReason = reason;
  if (currentMetrics) {
    tracked.lastEvaluatedMetrics = currentMetrics;
  }
  delete tracked.activeDocRevision;
  pushHistory(tracked, {
    at: now,
    outcome,
    docRevisionBefore: removed.baseline.docRevision,
    docRevisionAfter: removed.docRevisionAtApply,
    failureRateBefore: removed.baseline.failureRate,
    ...(currentMetrics
      ? {
          failureRateAfter: currentMetrics.failureRate,
          callsAfter: currentMetrics.actionableCalls,
        }
      : {}),
    callsBefore: removed.baseline.actionableCalls,
    reason,
  });
  return true;
}

export function verifyAndMaintainOverrides(input: {
  db: SessionDatabase;
  state: ToolOptimizationState;
  now: number;
}): {
  verifiedCount: number;
  revertedTools: string[];
  staleDeactivatedTools: string[];
} {
  const { db, state, now } = input;
  const revertedTools: string[] = [];
  const staleDeactivatedTools: string[] = [];
  let verifiedCount = 0;

  const overridesList = toolDocOverrideStore.list();
  const freqByName = new Map(
    summarizeToolDailyFrequency(db, {
      names: overridesList.map((o) => o.toolName),
      sinceMs: now - TOOL_OPT_WINDOW_MS,
    }).map((r) => [r.name, r.callsPerActiveDay]),
  );

  for (const override of overridesList) {
    const canonical = getCanonicalToolDefinition(override.toolName);
    if (!canonical) continue;
    if (isOverrideStaleForDefinition(override, canonical)) {
      const deactivated = revertToolOptimizationOverride({
        db,
        state,
        toolName: override.toolName,
        outcome: "deactivated_stale",
        reason:
          "Built-in tool description changed in an app update; archived stale override.",
        now,
      });
      if (deactivated) staleDeactivatedTools.push(override.toolName);
      continue;
    }

    const tracked = ensureTracked(state, override.toolName, now);
    if (tracked.status !== "watching") continue;

    const rows = summarizeActionableToolMetrics(db, {
      name: override.toolName,
      docRevision: override.docRevisionAtApply,
      sinceMs: override.appliedAt,
      exceptionActionableMatchers: TOOL_OPT_EXCEPTION_MATCHERS,
    });
    const row = rows[0];
    const current: ToolActionableMetrics = row
      ? toActionableMetrics(row)
      : {
          docRevision: override.docRevisionAtApply,
          actionableCalls: 0,
          actionableSuccess: 0,
          actionableFailures: 0,
          failureRate: 0,
        };
    tracked.lastEvaluatedMetrics = current;

    const verdict = evaluatePostRevision({
      baseline: override.baseline,
      current,
      appliedAt: override.appliedAt,
      minObservationCalls: computeMinObservationCalls(
        freqByName.get(override.toolName),
      ),
      now,
    });
    if (verdict.kind === "pending") continue;

    verifiedCount += 1;
    if (verdict.kind === "regressed") {
      const reason = `Auto-reverted after regression: actionable failure rate rose from ${pct(override.baseline.failureRate)} to ${pct(current.failureRate)} (${current.actionableFailures}/${current.actionableCalls}).`;
      const reverted = revertToolOptimizationOverride({
        db,
        state,
        toolName: override.toolName,
        outcome: "reverted_regression",
        reason,
        currentMetrics: current,
        now,
      });
      if (reverted) revertedTools.push(override.toolName);
    } else if (verdict.kind === "improved") {
      tracked.status = "improving";
      tracked.updatedAt = now;
      tracked.lastReason = `Verified improvement: actionable failure rate dropped from ${pct(override.baseline.failureRate)} to ${pct(current.failureRate)} (${current.actionableFailures}/${current.actionableCalls}).`;
      pushHistory(tracked, {
        at: now,
        outcome: "verified_improved",
        docRevisionBefore: override.baseline.docRevision,
        docRevisionAfter: override.docRevisionAtApply,
        failureRateBefore: override.baseline.failureRate,
        failureRateAfter: current.failureRate,
        callsBefore: override.baseline.actionableCalls,
        callsAfter: current.actionableCalls,
        reason: tracked.lastReason,
      });
    } else {
      tracked.status = "neutral";
      tracked.cooldownUntil = now + TOOL_OPT_BACKOFF_COOLDOWN_MS;
      tracked.updatedAt = now;
      tracked.lastReason = `No clear change after revision: ${pct(override.baseline.failureRate)} → ${pct(current.failureRate)} (${current.actionableFailures}/${current.actionableCalls}).`;
      pushHistory(tracked, {
        at: now,
        outcome: "neutral",
        docRevisionBefore: override.baseline.docRevision,
        docRevisionAfter: override.docRevisionAtApply,
        failureRateBefore: override.baseline.failureRate,
        failureRateAfter: current.failureRate,
        callsBefore: override.baseline.actionableCalls,
        callsAfter: current.actionableCalls,
        reason: tracked.lastReason,
      });
    }
  }

  return { verifiedCount, revertedTools, staleDeactivatedTools };
}

export function buildToolOptimizationMonitorSnapshot(input: {
  db: SessionDatabase | null;
  state: ToolOptimizationState;
  running: boolean;
  enabled: boolean;
  now: number;
  cooldownMs: number;
}): ToolOptimizationMonitorSnapshot {
  const { db, state, running, enabled, now, cooldownMs } = input;
  const activeOverrides = new Map(
    toolDocOverrideStore.list().map((o) => [o.toolName, o]),
  );
  const allNames = new Set<string>([
    ...Object.keys(state.tools),
    ...activeOverrides.keys(),
  ]);
  const sortedNames = [...allNames].sort();
  const freqByName = db
    ? new Map(
        summarizeToolDailyFrequency(db, {
          names: sortedNames,
          sinceMs: now - TOOL_OPT_WINDOW_MS,
        }).map((r) => [r.name, r.callsPerActiveDay]),
      )
    : new Map<string, number>();

  const items: ToolOptimizationMonitorItem[] = [];
  for (const toolName of sortedNames) {
    const override = activeOverrides.get(toolName);
    const tracked = state.tools[toolName];
    if (!override && !tracked) continue;

    let current: ToolActionableMetrics | undefined = tracked?.lastEvaluatedMetrics;
    if (db) {
      if (override) {
        const rows = summarizeActionableToolMetrics(db, {
          name: toolName,
          docRevision: override.docRevisionAtApply,
          sinceMs: override.appliedAt,
          exceptionActionableMatchers: TOOL_OPT_EXCEPTION_MATCHERS,
        });
        current = rows[0]
          ? toActionableMetrics(rows[0])
          : {
              docRevision: override.docRevisionAtApply,
              actionableCalls: 0,
              actionableSuccess: 0,
              actionableFailures: 0,
              failureRate: 0,
            };
      } else {
        const rows = summarizeActionableToolMetrics(db, {
          name: toolName,
          docRevision: "latest",
          sinceMs: now - TOOL_OPT_WINDOW_MS,
          exceptionActionableMatchers: TOOL_OPT_EXCEPTION_MATCHERS,
        });
        if (rows[0]) {
          current = toActionableMetrics(rows[0]);
        }
      }
    }

    const baseTracked: ToolOptimizationTrackedTool = tracked ?? {
      toolName,
      status: "watching",
      cooldownUntil: 0,
      updatedAt: override!.appliedAt,
      lastReason: override!.reason,
      diagnosisCategory: override!.diagnosisCategory,
      targetPatterns: override!.targetPatterns,
      baseline: override!.baseline,
      activeDocRevision: override!.docRevisionAtApply,
      history: [],
    };

    const dailyCallRate = freqByName.get(toolName);
    const minObservationCalls = computeMinObservationCalls(dailyCallRate);

    const live = classifyLiveMonitorTrend({
      tracked: baseTracked,
      hasActiveOverride: Boolean(override),
      ...(current ? { current } : {}),
      minObservationCalls,
      now,
    });

    const canonical = getCanonicalToolDefinition(toolName);
    let descriptionDiff: { before: string; after: string } | undefined;
    if (override && canonical) {
      const effective = resolveEffectiveToolDefinition(canonical);
      if (effective.description !== canonical.description) {
        descriptionDiff = {
          before: canonical.description,
          after: effective.description,
        };
      }
    }

    const baseline = override?.baseline ?? tracked?.baseline;
    items.push({
      toolName,
      trend: live.trend,
      hasActiveOverride: Boolean(override),
      ...(override ? { overrideRevision: override.revision } : {}),
      ...(override
        ? { activeDocRevision: override.docRevisionAtApply }
        : tracked?.activeDocRevision !== undefined
          ? { activeDocRevision: tracked.activeDocRevision }
          : {}),
      ...(baseline ? { baseline } : {}),
      ...(current ? { current } : {}),
      ...(dailyCallRate !== undefined ? { dailyCallRate } : {}),
      minObservationCalls,
      ...(live.rateDelta !== undefined ? { rateDelta: live.rateDelta } : {}),
      reason: baseTracked.lastReason || override?.reason || "",
      ...(baseTracked.diagnosisCategory
        ? { diagnosisCategory: baseTracked.diagnosisCategory }
        : {}),
      targetPatterns: baseTracked.targetPatterns ?? override?.targetPatterns ?? [],
      updatedAt: baseTracked.updatedAt,
      ...(descriptionDiff ? { descriptionDiff } : {}),
      history: baseTracked.history,
    });
  }

  let improving = 0;
  let watching = 0;
  let needsAttention = 0;
  for (const item of items) {
    if (item.trend === "improving") improving += 1;
    else if (item.trend === "watching") watching += 1;
    else if (
      item.trend === "degrading" ||
      item.trend === "reverted" ||
      item.trend === "code_issue"
    ) {
      needsAttention += 1;
    }
  }

  let canRunNow = false;
  if (enabled && db) {
    for (const override of activeOverrides.values()) {
      const canonical = getCanonicalToolDefinition(override.toolName);
      if (!canonical) continue;
      if (isOverrideStaleForDefinition(override, canonical)) {
        canRunNow = true;
        break;
      }
      const tracked = state.tools[override.toolName];
      if (tracked && tracked.status === "watching") {
        const rows = summarizeActionableToolMetrics(db, {
          name: override.toolName,
          docRevision: override.docRevisionAtApply,
          sinceMs: override.appliedAt,
          exceptionActionableMatchers: TOOL_OPT_EXCEPTION_MATCHERS,
        });
        const row = rows[0];
        if (row) {
          const verdict = evaluatePostRevision({
            baseline: override.baseline,
            current: toActionableMetrics(row),
            appliedAt: override.appliedAt,
            minObservationCalls: computeMinObservationCalls(
              freqByName.get(override.toolName),
            ),
            now,
          });
          if (verdict.kind !== "pending") {
            canRunNow = true;
            break;
          }
        }
      }
    }
    if (!canRunNow) {
      const latestRows = summarizeActionableToolMetrics(db, {
        sinceMs: now - TOOL_OPT_WINDOW_MS,
        docRevision: "latest",
        exceptionActionableMatchers: TOOL_OPT_EXCEPTION_MATCHERS,
      });
      for (const row of latestRows) {
        if (isToolOptimizationExcluded(row.name, row.isMcp)) continue;
        if (isToolOnCooldown(state.tools[row.name], now)) continue;
        if (!getCanonicalToolDefinition(row.name)) continue;
        if (meetsOptimizationThreshold(row.name, toActionableMetrics(row))) {
          canRunNow = true;
          break;
        }
      }
    }
  }

  return {
    running,
    enabled,
    canRunNow,
    ...(state.lastRunAt !== undefined ? { lastRunAt: state.lastRunAt } : {}),
    ...(state.lastRunAt !== undefined
      ? { nextEligibleAt: state.lastRunAt + cooldownMs }
      : {}),
    summary: {
      improving,
      watching,
      needsAttention,
      activeOverrides: activeOverrides.size,
    },
    items,
  };
}
