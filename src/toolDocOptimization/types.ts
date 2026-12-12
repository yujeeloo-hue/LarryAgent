export type ToolDocDiagnosisCategory =
  | "schema_misunderstanding"
  | "constraint_unclear"
  | "workflow_prerequisite"
  | "code_or_env_issue"
  | "transient_noise";

export type ToolDocOptimizationAction =
  | "patch_description"
  | "patch_guide"
  | "patch_both"
  | "no_change"
  | "report_code_issue";

export type ToolDocConfidence = "high" | "medium" | "low";

export type ToolActionableMetrics = {
  docRevision: number;
  actionableCalls: number;
  actionableSuccess: number;
  actionableFailures: number;
  failureRate: number;
  rawCalls?: number;
  rawFailures?: number;
};

export type ToolDocGuideEdit = {
  old_string: string;
  new_string: string;
};

export type ToolDocOptimizationDecision = {
  diagnosis_category: ToolDocDiagnosisCategory;
  action: ToolDocOptimizationAction;
  confidence: ToolDocConfidence;
  description?: string;
  supplement?: string;
  param_descriptions?: Record<string, string>;
  guide_edits?: ToolDocGuideEdit[];
  target_error_patterns: string[];
  reason: string;
};

export type ToolDocOverrideEntry = {
  toolName: string;
  baseHash: string;
  description?: string;
  supplement?: string;
  paramDescriptions?: Record<string, string>;
  guideId?: string;
  guideWasBuiltinBefore?: boolean;
  guidePreviousRaw?: string;
  revision: number;
  docRevisionAtApply: number;
  reason: string;
  diagnosisCategory: ToolDocDiagnosisCategory;
  targetPatterns: string[];
  appliedAt: number;
  baseline: ToolActionableMetrics;
};

export type ToolDocOverrideFile = {
  version: 1;
  overrides: Record<string, ToolDocOverrideEntry>;
};

export type ToolOptimizationHealthTrend =
  | "pending"
  | "improving"
  | "watching"
  | "neutral"
  | "degrading"
  | "reverted"
  | "code_issue"
  | "stale";

export type ToolOptimizationHistoryItem = {
  at: number;
  outcome:
    | "applied"
    | "verified_improved"
    | "neutral"
    | "reverted_regression"
    | "reverted_manual"
    | "deactivated_stale"
    | "code_issue"
    | "no_change";
  docRevisionBefore?: number;
  docRevisionAfter?: number;
  failureRateBefore?: number;
  failureRateAfter?: number;
  callsBefore?: number;
  callsAfter?: number;
  reason: string;
};

export type ToolOptimizationTrackedTool = {
  toolName: string;
  status: ToolOptimizationHealthTrend;
  cooldownUntil: number;
  updatedAt: number;
  lastReason: string;
  diagnosisCategory?: ToolDocDiagnosisCategory;
  targetPatterns?: string[];
  baseline?: ToolActionableMetrics;
  activeDocRevision?: number;
  lastEvaluatedMetrics?: ToolActionableMetrics;
  history: ToolOptimizationHistoryItem[];
};

export type ToolOptimizationRunItem = {
  toolName: string;
  action: ToolDocOptimizationAction | "error" | "skipped";
  applied: boolean;
  reason: string;
  docRevisionAfter?: number;
};

export type ToolOptimizationRunResult = {
  at: number;
  trigger: string;
  verifiedCount: number;
  revertedTools: string[];
  staleDeactivatedTools: string[];
  items: ToolOptimizationRunItem[];
  error?: string;
};

export type ToolOptimizationState = {
  version: 1;
  lastRunAt?: number;
  tools: Record<string, ToolOptimizationTrackedTool>;
  lastResult?: ToolOptimizationRunResult;
};

export type ToolFailureSample = {
  argumentsPreview: string;
  errorMessage: string;
  status: string;
  reason: string;
  returnCode?: number;
};

export type ToolFailureCluster = {
  signature: string;
  status: string;
  reason: string;
  returnCode?: number;
  count: number;
  share: number;
  samples: ToolFailureSample[];
};

export type ToolOptimizationMonitorItem = {
  toolName: string;
  trend: ToolOptimizationHealthTrend;
  hasActiveOverride: boolean;
  overrideRevision?: number;
  activeDocRevision?: number;
  baseline?: ToolActionableMetrics;
  current?: ToolActionableMetrics;
  dailyCallRate?: number;
  minObservationCalls?: number;
  rateDelta?: number;
  reason: string;
  diagnosisCategory?: ToolDocDiagnosisCategory;
  targetPatterns: string[];
  updatedAt: number;
  descriptionDiff?: {
    before: string;
    after: string;
  };
  history: ToolOptimizationHistoryItem[];
};

export type ToolOptimizationMonitorSnapshot = {
  running: boolean;
  enabled: boolean;
  canRunNow: boolean;
  lastRunAt?: number;
  nextEligibleAt?: number;
  summary: {
    improving: number;
    watching: number;
    needsAttention: number;
    activeOverrides: number;
  };
  items: ToolOptimizationMonitorItem[];
};
