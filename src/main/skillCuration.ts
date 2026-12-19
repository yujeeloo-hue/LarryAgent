import type { OpenAiCompatibleClientConfig } from "../llm/types.js";
import { chatCompletionOnce } from "../llm/openaiCompatibleClient.js";
import { noReasoningExtraBody } from "../llm/reasoningDisable.js";
import { jsonSchemaResponseFormat } from "../llm/strictJsonSchema.js";
import { agentLogInfo, agentLogWarn } from "../logging/agentLog.js";
import type { Session } from "../session/types.js";
import {
  getDefaultSkillCurationPrompt,
  getDefaultSkillWorkflowClassifyPrompt,
  getDefaultSkillWorkflowGeneratePrompt,
  getDefaultSkillWorkflowPostmortemPrompt,
} from "../settings/promptDefaults.js";
import {
  compileSkillToWorkflowProposal,
  extractSkillSessionTraces,
  listSkillWorkflows,
  loadWorkflowCompileState,
  pruneWorkflowCompileState,
  saveWorkflowCompileState,
  selectWorkflowCandidates,
  type CompleteJsonFn,
  type WorkflowCompileOutcome,
  type WorkflowCompileProgressEvent,
} from "../skillWorkflows/index.js";
import {
  applyCurationDecision,
  CURATION_DECISION_SCHEMA,
  CURATION_ERROR_BACKOFF_MS,
  CURATION_POOR_WINDOW,
  CURATION_REASON_PREFIX,
  curationItemPrompt,
  curationTrigger,
  ensureSkillCurationEntry,
  loadCurationState,
  parseCurationDecision,
  preselectCurationItems,
  runDeterministicSkillMaintenance,
  saveCurationState,
  summarizeCurationResult,
  type CurationItemResult,
  type CurationResult,
  type CurationState,
} from "../skills/curation.js";
import { onSkillMutation, skillManager } from "../skills/manager.js";
import {
  autoResolvePendingSkillProposals,
  isSkillAutoApproveEnabled,
} from "../skills/proposals.js";
import {
  getSkillUsageStats,
  listOpenSkillReads,
  listRecentSkillReads,
  onSkillUsageScored,
  reapStaleSkillReads,
  type SkillUsageStatsRow,
} from "../skills/usage.js";

const CHECK_DEBOUNCE_MS = 5_000;
const PERIODIC_INTERVAL_MS = 6 * 60 * 60 * 1000;
const RECENT_USAGE_LIMIT = CURATION_POOR_WINDOW;

export type SkillCurationProgress = {
  status: "running" | "completed" | "partial" | "error";
  phase: "scan" | "review" | "workflows" | "done";
  percent: number;
  scannedCount?: number;
  index?: number;
  total?: number;
  target?: string;
  workflowStage?: WorkflowCompileProgressEvent["stage"];
  workflowMode?: "full" | "preflight";
  attempt?: number;
  maxAttempts?: number;
  appliedCount?: number;
  suggestionCount?: number;
  errorCount?: number;
  stopped?: boolean;
  error?: string;
  jump?: "suggestions" | "workflows";
  updatedAt: number;
};

export type SkillCurationStatus = {
  running: boolean;
  lastRunAt?: number;
  lastResult?: CurationResult;
  summary?: string;
  progress?: SkillCurationProgress;
};

const runListeners = new Set<(result: CurationResult, summary: string) => void>();
const progressListeners = new Set<(progress: SkillCurationProgress) => void>();

export function onSkillCurationRun(
  listener: (result: CurationResult, summary: string) => void,
): () => void {
  runListeners.add(listener);
  return () => runListeners.delete(listener);
}

export function onSkillCurationProgress(
  listener: (progress: SkillCurationProgress) => void,
): () => void {
  progressListeners.add(listener);
  return () => progressListeners.delete(listener);
}

function isAborted(signal: AbortSignal | undefined, err?: unknown): boolean {
  return (
    Boolean(signal?.aborted) || (err instanceof Error && err.name === "AbortError")
  );
}

export function createSkillCuration(input: {
  skillsRoot: string;
  isEnabled: () => Promise<boolean>;
  resolveClient: () => Promise<OpenAiCompatibleClientConfig | null>;
  getSession?: (sessionId: string) => Session | undefined;
  now?: () => number;
}) {
  const now = input.now ?? Date.now;
  let running = false;
  let activeAbort: AbortController | null = null;
  let latestProgress: SkillCurationProgress | undefined;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let periodicTimer: ReturnType<typeof setInterval> | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  const unsubscribers: (() => void)[] = [];

  const emitProgress = (progress: SkillCurationProgress): void => {
    latestProgress = progress;
    for (const listener of progressListeners) {
      try {
        listener(progress);
      } catch (err) {
        console.warn("[skill-curation] progress listener failed", err);
      }
    }
  };

  const withState = <T>(fn: (state: CurationState) => Promise<T>): Promise<T> => {
    const run = chain.then(async () => fn(await loadCurationState(input.skillsRoot)));
    chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const recentUsage = (skillId: string) =>
    listRecentSkillReads({ skillId, limit: RECENT_USAGE_LIMIT });

  const makeCompleteJson = (
    client: OpenAiCompatibleClientConfig,
  ): CompleteJsonFn => {
    return async ({
      systemPrompt,
      userPrompt,
      schemaName,
      schema,
      purpose,
      signal,
    }) => {
      const llmPurpose =
        purpose === "skill_workflow_classify" ||
        purpose === "skill_workflow_generate" ||
        purpose === "skill_workflow_postmortem"
          ? purpose
          : "skill_curation";
      const result = await chatCompletionOnce(client, {
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        meta: { purpose: llmPurpose },
        responseFormat: jsonSchemaResponseFormat(
          schemaName,
          schema as unknown as Parameters<typeof jsonSchemaResponseFormat>[1],
        ),
        extraBody: noReasoningExtraBody(client),
        ...(signal ? { signal } : {}),
      });
      return result.content;
    };
  };

  const prepareWorkflowCandidates = async (
    records: ReturnType<typeof skillManager.listRecords>,
    stats: readonly SkillUsageStatsRow[],
    degradedSkillIds: ReadonlySet<string>,
    at: number,
  ) => {
    const classifyPrompt = getDefaultSkillWorkflowClassifyPrompt();
    const generatePrompt = getDefaultSkillWorkflowGeneratePrompt();
    const postmortemPrompt = getDefaultSkillWorkflowPostmortemPrompt();
    if (!classifyPrompt || !generatePrompt) {
      return null;
    }

    const rawWfState = await loadWorkflowCompileState(input.skillsRoot);
    const activeWorkflowSkillIds = new Set<string>();
    for (const r of records) {
      if ((await listSkillWorkflows(r)).length > 0) {
        activeWorkflowSkillIds.add(r.id);
      }
    }
    const prunedWf = pruneWorkflowCompileState(rawWfState, {
      recordsById: new Map(records.map((r) => [r.id, r])),
      activeWorkflowSkillIds,
      degradedSkillIds,
      now: at,
    });
    const wfState = prunedWf.state;
    const candidates = await selectWorkflowCandidates({
      records,
      stats,
      recentUsage,
      openReads: listOpenSkillReads({ now: at }),
      degradedSkillIds,
      state: wfState,
      now: at,
    });
    return {
      classifyPrompt,
      generatePrompt,
      postmortemPrompt,
      wfState,
      prunedRemovedCount: prunedWf.removedCount,
      candidates,
    };
  };

  const runWorkflowCompilationPass = async (
    client: OpenAiCompatibleClientConfig,
    records: ReturnType<typeof skillManager.listRecords>,
    stats: readonly SkillUsageStatsRow[],
    degradedSkillIds: ReadonlySet<string>,
    at: number,
    options?: {
      signal?: AbortSignal;
      onWorkflowStep?: (step: {
        index: number;
        total: number;
        skillName: string;
        event: WorkflowCompileProgressEvent;
      }) => void;
    },
  ): Promise<WorkflowCompileOutcome[]> => {
    const prepared = await prepareWorkflowCandidates(
      records,
      stats,
      degradedSkillIds,
      at,
    );
    if (!prepared) return [];
    const {
      classifyPrompt,
      generatePrompt,
      postmortemPrompt,
      wfState,
      prunedRemovedCount,
      candidates,
    } = prepared;
    if (candidates.length === 0) {
      if (prunedRemovedCount > 0) {
        await saveWorkflowCompileState(input.skillsRoot, wfState);
      }
      return [];
    }

    const completeJson = makeCompleteJson(client);
    const outcomes: WorkflowCompileOutcome[] = [];
    for (let i = 0; i < candidates.length; i += 1) {
      const skill = candidates[i]!;
      if (options?.signal?.aborted) break;
      try {
        const traces = extractSkillSessionTraces(
          skill.name,
          recentUsage(skill.id),
          input.getSession,
        );
        const outcome = await compileSkillToWorkflowProposal({
          skill,
          traces,
          classifySystemPrompt: classifyPrompt,
          generateSystemPrompt: generatePrompt,
          ...(postmortemPrompt ? { postmortemSystemPrompt: postmortemPrompt } : {}),
          completeJson,
          manager: skillManager,
          autoApplyPreflight: true,
          autoApplyAll: isSkillAutoApproveEnabled(),
          now: at,
          ...(options?.signal ? { signal: options.signal } : {}),
          ...(options?.onWorkflowStep
            ? {
                onProgress: (event) =>
                  options.onWorkflowStep!({
                    index: i + 1,
                    total: candidates.length,
                    skillName: skill.name,
                    event,
                  }),
              }
            : {}),
        });
        outcomes.push(outcome);
        if (!(outcome.status === "proposed" && outcome.autoApplied)) {
          wfState.evaluated[skill.id] = {
            at,
            revision: skill.revision,
            status: outcome.status,
            reason: outcome.reason,
            ...(outcome.status === "proposed" && outcome.proposalId
              ? { proposalId: outcome.proposalId }
              : {}),
          };
        } else {
          delete wfState.evaluated[skill.id];
        }
      } catch (err) {
        if (isAborted(options?.signal, err)) break;
        const message = err instanceof Error ? err.message : String(err);
        outcomes.push({
          status: "failed",
          skill: skill.name,
          attempts: 0,
          reason: message,
        });
        wfState.evaluated[skill.id] = {
          at,
          revision: skill.revision,
          status: "failed",
          reason: message,
        };
      }
    }
    if (outcomes.length > 0 || prunedRemovedCount > 0) {
      await saveWorkflowCompileState(input.skillsRoot, wfState);
    }
    if (outcomes.length > 0) {
      agentLogInfo("skill.workflow.compile", {
        count: outcomes.length,
        outcomes: outcomes.map((o) => ({
          skill: o.skill,
          status: o.status,
          reason: o.reason,
          ...(o.status === "proposed"
            ? {
                workflowId: o.workflowId,
                autoApplied: o.autoApplied === true,
                ...(o.proposalId ? { proposalId: o.proposalId } : {}),
              }
            : {}),
        })),
      });
    }
    return outcomes;
  };

  const judge = async (
    client: OpenAiCompatibleClientConfig,
    prompt: string,
    signal?: AbortSignal,
  ): Promise<string> => {
    const result = await chatCompletionOnce(client, {
      messages: [
        { role: "system", content: getDefaultSkillCurationPrompt() },
        { role: "user", content: prompt },
      ],
      meta: { purpose: "skill_curation" },
      responseFormat: jsonSchemaResponseFormat(
        "skill_curation",
        CURATION_DECISION_SCHEMA as unknown as Parameters<
          typeof jsonSchemaResponseFormat
        >[1],
      ),
      extraBody: noReasoningExtraBody(client),
      ...(signal ? { signal } : {}),
    });
    return result.content;
  };

  const run = async (
    reason: string,
    force: boolean,
  ): Promise<CurationResult | null> => {
    if (running) return null;
    running = true;
    const abortController = new AbortController();
    activeAbort = abortController;
    const signal = abortController.signal;
    let lastPercent = 6;
    const stepPercent = (next: number): number => {
      lastPercent = Math.min(98, Math.max(lastPercent, Math.round(next)));
      return lastPercent;
    };
    try {
      const enabled = await input.isEnabled();
      const autoApprove = isSkillAutoApproveEnabled();
      const at = now();
      reapStaleSkillReads({ now: at });

      if (autoApprove) {
        await autoResolvePendingSkillProposals(skillManager).catch(() => 0);
      }

      const state = await withState(async (s) => s);
      let openReads = listOpenSkillReads({ now: at });
      let stats = getSkillUsageStats();

      // Always run 0-token deterministic maintenance first (observing verify/rollback,
      // probation promote/fast-screen, 30d stale pruning, workflow degradation detection).
      const maintenance = await runDeterministicSkillMaintenance({
        manager: skillManager,
        state,
        stats,
        openReads,
        now: at,
        autoApprove,
      });
      const degradedWorkflowIds = new Set(maintenance.degradedWorkflowSkillIds);
      if (maintenance.actions.length > 0) {
        agentLogInfo("skill.maintenance.run", {
          reason,
          count: maintenance.actions.length,
          actions: maintenance.actions,
        });
      }
      if (maintenance.actions.length > 0 || maintenance.stateChanged) {
        await withState(async (s) => {
          s.skills = state.skills;
          await saveCurationState(input.skillsRoot, s);
        });
      }

      const records = skillManager.listRecords();
      stats = getSkillUsageStats();
      openReads = listOpenSkillReads({ now: at });

      const estimatedWfCount = await prepareWorkflowCandidates(
        records,
        stats,
        degradedWorkflowIds,
        at,
      )
        .then((p) => p?.candidates.length ?? 0)
        .catch(() => 0);

      let trigger: string | null = force
        ? "manual"
        : curationTrigger({
            state,
            now: at,
            enabled,
            records,
            stats,
            recentUsage,
            openReads,
          });
      if (!trigger && enabled && estimatedWfCount > 0) {
        trigger = "workflow_candidates";
      }

      if (!trigger) {
        if (maintenance.actions.length > 0) {
          const maintResult: CurationResult = {
            at,
            trigger: "maintenance",
            maintenance: maintenance.actions,
            items: [],
          };
          const summary = summarizeCurationResult(maintResult);
          await withState(async (s) => {
            s.skills = state.skills;
            s.lastResult = maintResult;
            await saveCurationState(input.skillsRoot, s);
          });
          for (const listener of runListeners) {
            try {
              listener(maintResult, summary);
            } catch (err) {
              console.warn("[skill-curation] run listener failed", err);
            }
          }
          return maintResult;
        }
        return null;
      }

      const scannedCount = records.filter(
        (r) => r.enabled && r.status === "active",
      ).length;
      emitProgress({
        status: "running",
        phase: "scan",
        percent: stepPercent(8),
        scannedCount,
        updatedAt: now(),
      });

      let result: CurationResult;
      let workflowOutcomes: WorkflowCompileOutcome[] = [];
      const client = await input.resolveClient().catch(() => null);
      if (!client) {
        result = {
          at,
          trigger,
          ...(maintenance.actions.length > 0
            ? { maintenance: maintenance.actions }
            : {}),
          items: [],
          error: "No LLM provider configured",
        };
      } else {
        const items = preselectCurationItems({
          records,
          stats,
          recentUsage,
          openReads,
          state,
          now: at,
        });
        const totalUnits = items.length + estimatedWfCount;
        const unitSpan = totalUnits > 0 ? 84 / totalUnits : 0;

        const byId = new Map(records.map((r) => [r.id, r]));
        const statsById = new Map(stats.map((s) => [s.skillId, s]));
        const results: CurationItemResult[] = [];
        for (let i = 0; i < items.length; i += 1) {
          if (signal.aborted) break;
          const item = items[i]!;
          const names = item.skillIds.map((id) => byId.get(id)?.name ?? id);
          emitProgress({
            status: "running",
            phase: "review",
            percent: stepPercent(12 + i * unitSpan),
            scannedCount,
            index: i + 1,
            total: items.length,
            target: names.join(" + "),
            updatedAt: now(),
          });
          try {
            const prompt = curationItemPrompt(item, byId, statsById, at, {
              state,
              ...(input.getSession ? { getSession: input.getSession } : {}),
            });
            const decision = parseCurationDecision(
              await judge(client, prompt, signal),
            );
            if (signal.aborted) break;
            if (!decision) {
              results.push({
                kind: item.kind,
                skillIds: [...item.skillIds],
                skills: names,
                decision: "error",
                applied: false,
                reason: "unparseable model reply",
              });
              continue;
            }
            results.push(
              await applyCurationDecision({
                item,
                decision,
                manager: skillManager,
                state,
                now: at,
                autoApprove,
              }),
            );
          } catch (err) {
            if (isAborted(signal, err)) break;
            results.push({
              kind: item.kind,
              skillIds: [...item.skillIds],
              skills: names,
              decision: "error",
              applied: false,
              reason: err instanceof Error ? err.message : String(err),
            });
          }
        }
        result = {
          at,
          trigger,
          ...(maintenance.actions.length > 0
            ? { maintenance: maintenance.actions }
            : {}),
          items: results,
        };

        if (!signal.aborted) {
          const freshRecords = skillManager.listRecords();
          const freshStats = getSkillUsageStats();
          workflowOutcomes = await runWorkflowCompilationPass(
            client,
            freshRecords,
            freshStats,
            degradedWorkflowIds,
            at,
            {
              signal,
              onWorkflowStep: ({ index, total, skillName, event }) => {
                const wfBaseUnits = items.length + (index - 1);
                const wfTotalUnits = Math.max(1, items.length + total);
                const slice = 84 / wfTotalUnits;
                let subFraction = 0.1;
                if (event.stage === "generate") {
                  subFraction =
                    0.25 +
                    ((event.attempt - 1) / Math.max(1, event.maxAttempts)) * 0.5;
                } else if (event.stage === "verify") {
                  subFraction =
                    0.35 +
                    ((event.attempt - 1) / Math.max(1, event.maxAttempts)) * 0.5;
                } else if (event.stage === "postmortem") {
                  subFraction = 0.82;
                } else if (event.stage === "downgrade_preflight") {
                  subFraction = 0.88;
                }
                emitProgress({
                  status: "running",
                  phase: "workflows",
                  percent: stepPercent(12 + (wfBaseUnits + subFraction) * slice),
                  scannedCount,
                  index,
                  total,
                  target: skillName,
                  workflowStage: event.stage,
                  ...(event.stage === "generate" || event.stage === "verify"
                    ? {
                        workflowMode: event.mode,
                        attempt: event.attempt,
                        maxAttempts: event.maxAttempts,
                      }
                    : {}),
                  updatedAt: now(),
                });
              },
            },
          ).catch((err) => {
            if (!isAborted(signal, err)) {
              agentLogWarn("skill.workflow.compile_error", {
                error: err instanceof Error ? err.message : String(err),
              });
            }
            return [] as WorkflowCompileOutcome[];
          });
        }
      }

      const stopped = signal.aborted;
      const summary = summarizeCurationResult(result);

      // Record per-skill cooldown for ALL reviewed items (including "keep"!),
      // and 24h error backoff on "error" to eliminate alphabetical starvation & loops.
      for (const item of result.items) {
        const ids =
          item.skillIds && item.skillIds.length > 0
            ? item.skillIds
            : item.skills
                .map((name) => skillManager.findSkill(name).record?.id)
                .filter((id): id is string => Boolean(id));
        for (const id of ids) {
          const entry = ensureSkillCurationEntry(state, id);
          if (item.decision === "error") {
            entry.errorBackoffUntil = at + CURATION_ERROR_BACKOFF_MS;
          } else {
            entry.reviewedAt = at;
            delete entry.errorBackoffUntil;
          }
        }
      }

      await withState(async (s) => {
        s.skills = state.skills;
        if (!result.error && !stopped) {
          s.lastRunAt = at;
          s.autoWritesSinceRun = 0;
        }
        s.lastResult = result;
        await saveCurationState(input.skillsRoot, s);
      });

      const appliedCount =
        result.items.filter((i) => i.applied).length +
        maintenance.actions.filter((m) => !m.proposalId).length +
        workflowOutcomes.filter(
          (o) => o.status === "proposed" && o.autoApplied === true,
        ).length;
      const suggestionCount =
        result.items.filter((i) => Boolean(i.proposalId)).length +
        maintenance.actions.filter((m) => Boolean(m.proposalId)).length +
        workflowOutcomes.filter(
          (o) =>
            o.status === "proposed" && !o.autoApplied && Boolean(o.proposalId),
        ).length;
      const errorCount =
        result.items.filter((i) => i.decision === "error").length +
        workflowOutcomes.filter((o) => o.status === "failed").length;
      const jump: SkillCurationProgress["jump"] =
        suggestionCount > 0
          ? "suggestions"
          : workflowOutcomes.some((o) => o.status === "failed")
            ? "workflows"
            : undefined;

      if (stopped) {
        emitProgress({
          status: "partial",
          phase: "done",
          percent: lastPercent,
          scannedCount,
          appliedCount,
          suggestionCount,
          errorCount,
          stopped: true,
          ...(jump ? { jump } : {}),
          updatedAt: now(),
        });
      } else if (result.error) {
        emitProgress({
          status: "error",
          phase: "done",
          percent: 100,
          scannedCount,
          error: result.error,
          updatedAt: now(),
        });
      } else if (errorCount > 0) {
        emitProgress({
          status: "partial",
          phase: "done",
          percent: 100,
          scannedCount,
          appliedCount,
          suggestionCount,
          errorCount,
          ...(jump ? { jump } : {}),
          updatedAt: now(),
        });
      } else {
        emitProgress({
          status: "completed",
          phase: "done",
          percent: 100,
          scannedCount,
          appliedCount,
          suggestionCount,
          errorCount: 0,
          ...(jump ? { jump } : {}),
          updatedAt: now(),
        });
      }

      (result.error ? agentLogWarn : agentLogInfo)("skill.curation.run", {
        reason,
        trigger,
        summary,
        ...(stopped ? { stopped: true } : {}),
        maintenanceCount: maintenance.actions.length,
        items: result.items.map((i) => ({
          kind: i.kind,
          skills: i.skills,
          decision: i.decision,
          applied: i.applied,
          ...(i.proposalId ? { proposalId: i.proposalId } : {}),
        })),
        ...(result.error ? { error: result.error } : {}),
      });
      for (const listener of runListeners) {
        try {
          listener(result, summary);
        } catch (err) {
          console.warn("[skill-curation] run listener failed", err);
        }
      }
      return result;
    } catch (err) {
      console.error("[skill-curation] run failed", err);
      emitProgress({
        status: "error",
        phase: "done",
        percent: 100,
        error: err instanceof Error ? err.message : String(err),
        updatedAt: now(),
      });
      return null;
    } finally {
      activeAbort = null;
      running = false;
    }
  };

  const schedule = (reason: string): void => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      void run(reason, false);
    }, CHECK_DEBOUNCE_MS);
    timer.unref?.();
  };

  return {
    start(): void {
      if (unsubscribers.length > 0) return;
      unsubscribers.push(
        onSkillMutation((event) => {
          if (event.ctx.actor !== "reflector" && event.ctx.actor !== "coco") return;
          if (event.kind === "delete" || event.kind === "reactivate") return;
          if (event.ctx.reason?.startsWith(CURATION_REASON_PREFIX)) return;
          void withState(async (s) => {
            s.autoWritesSinceRun += 1;
            await saveCurationState(input.skillsRoot, s);
          }).catch((err) =>
            console.warn("[skill-curation] state write failed", err),
          );
          schedule("skill_mutation");
        }),
        onSkillUsageScored(() => schedule("usage_scored")),
      );
      periodicTimer = setInterval(() => {
        schedule("periodic_6h");
      }, PERIODIC_INTERVAL_MS);
      periodicTimer.unref?.();
      schedule("startup");
    },
    stop(): void {
      for (const unsubscribe of unsubscribers.splice(0)) unsubscribe();
      if (timer) clearTimeout(timer);
      timer = null;
      if (periodicTimer) clearInterval(periodicTimer);
      periodicTimer = null;
      activeAbort?.abort();
    },
    runNow(): Promise<CurationResult | null> {
      return run("manual", true);
    },
    cancel(): boolean {
      if (!running || !activeAbort) return false;
      activeAbort.abort();
      return true;
    },
    async compileWorkflowNow(skillRef: string): Promise<WorkflowCompileOutcome> {
      const found = skillManager.findSkill(skillRef);
      if (!found.record) {
        return {
          status: "failed",
          skill: skillRef,
          attempts: 0,
          reason: `Skill not found: ${skillRef}`,
        };
      }
      const client = await input.resolveClient().catch(() => null);
      if (!client) {
        return {
          status: "failed",
          skill: found.record.name,
          attempts: 0,
          reason: "No LLM provider is configured.",
        };
      }
      const classifyPrompt = getDefaultSkillWorkflowClassifyPrompt();
      const generatePrompt = getDefaultSkillWorkflowGeneratePrompt();
      const postmortemPrompt = getDefaultSkillWorkflowPostmortemPrompt();
      if (!classifyPrompt || !generatePrompt) {
        return {
          status: "failed",
          skill: found.record.name,
          attempts: 0,
          reason: "Workflow compilation prompt templates are missing.",
        };
      }
      const at = now();
      const traces = extractSkillSessionTraces(
        found.record.name,
        recentUsage(found.record.id),
        input.getSession,
      );
      const outcome = await compileSkillToWorkflowProposal({
        skill: found.record,
        traces,
        classifySystemPrompt: classifyPrompt,
        generateSystemPrompt: generatePrompt,
        ...(postmortemPrompt ? { postmortemSystemPrompt: postmortemPrompt } : {}),
        completeJson: makeCompleteJson(client),
        now: at,
      });
      const wfState = await loadWorkflowCompileState(input.skillsRoot);
      wfState.evaluated[found.record.id] = {
        at,
        revision: found.record.revision,
        status: outcome.status,
        reason: outcome.reason,
        ...(outcome.status === "proposed" && outcome.proposalId
          ? { proposalId: outcome.proposalId }
          : {}),
      };
      await saveWorkflowCompileState(input.skillsRoot, wfState);
      return outcome;
    },
    async status(): Promise<SkillCurationStatus> {
      const state = await withState(async (s) => s);
      return {
        running,
        ...(state.lastRunAt !== undefined ? { lastRunAt: state.lastRunAt } : {}),
        ...(state.lastResult
          ? {
              lastResult: state.lastResult,
              summary: summarizeCurationResult(state.lastResult),
            }
          : {}),
        ...(latestProgress ? { progress: latestProgress } : {}),
      };
    },
  };
}

export type SkillCuration = ReturnType<typeof createSkillCuration>;
