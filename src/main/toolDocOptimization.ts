import type { OpenAiCompatibleClientConfig } from "../llm/types.js";
import { chatCompletionOnce } from "../llm/openaiCompatibleClient.js";
import { noReasoningExtraBody } from "../llm/reasoningDisable.js";
import { jsonSchemaResponseFormat } from "../llm/strictJsonSchema.js";
import { agentLogInfo, agentLogWarn } from "../logging/agentLog.js";
import { knowledgeGuideFor } from "../knowledge/toolGuides.js";
import {
  listActionableToolFailures,
  summarizeActionableToolMetrics,
  type SessionDatabase,
} from "../session/db/index.js";
import { getDefaultToolDocOptimizationPrompt } from "../settings/promptDefaults.js";
import {
  getCanonicalToolDefinition,
  resolveEffectiveToolDefinition,
} from "../tools/effectiveDoc.js";
import {
  applyValidatedOptimization,
  buildToolOptimizationMonitorSnapshot,
  buildToolOptimizationPrompt,
  clusterToolFailures,
  isGlobalCooldownReady,
  isToolOnCooldown,
  isToolOptimizationExcluded,
  loadToolOptimizationState,
  meetsOptimizationThreshold,
  optimizationImpactScore,
  parseToolOptimizationDecision,
  revertToolOptimizationOverride,
  saveToolOptimizationState,
  TOOL_DOC_OPT_DECISION_SCHEMA,
  TOOL_OPT_EXCEPTION_MATCHERS,
  TOOL_OPT_GLOBAL_COOLDOWN_MS,
  TOOL_OPT_MAX_ITEMS_PER_RUN,
  TOOL_OPT_WINDOW_MS,
  toActionableMetrics,
  validateToolOptimizationDecision,
  verifyAndMaintainOverrides,
  type ToolActionableMetrics,
  type ToolFailureCluster,
  type ToolOptimizationMonitorSnapshot,
  type ToolOptimizationRunItem,
  type ToolOptimizationRunResult,
  type ToolOptimizationState,
} from "../toolDocOptimization/index.js";
import { onToolInvocationRecorded } from "../toolStats/recorder.js";

const STARTUP_DELAY_MS = 30_000;
const DEBOUNCE_MS = 60_000;
const PERIODIC_CHECK_MS = 12 * 60 * 60 * 1000;

export type CompleteToolDocOptFn = (input: {
  systemPrompt: string;
  userPrompt: string;
}) => Promise<string>;

export function createToolDocOptimization(input: {
  toolDocsRoot: string;
  getDb: () => SessionDatabase | null;
  isEnabled: () => Promise<boolean>;
  resolveClient: () => Promise<OpenAiCompatibleClientConfig | null>;
  completeDecision?: CompleteToolDocOptFn;
  now?: () => number;
}) {
  const now = input.now ?? Date.now;
  let running = false;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let startupTimer: ReturnType<typeof setTimeout> | null = null;
  let periodicTimer: ReturnType<typeof setInterval> | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  const unsubscribers: (() => void)[] = [];

  const withState = <T>(
    fn: (state: ToolOptimizationState) => Promise<T>,
  ): Promise<T> => {
    const run = chain.then(async () =>
      fn(await loadToolOptimizationState(input.toolDocsRoot)),
    );
    chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const makeComplete = (
    client: OpenAiCompatibleClientConfig,
  ): CompleteToolDocOptFn => {
    return async ({ systemPrompt, userPrompt }) => {
      const res = await chatCompletionOnce(client, {
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        meta: { purpose: "tool_doc_optimization" },
        responseFormat: jsonSchemaResponseFormat(
          "tool_doc_optimization",
          TOOL_DOC_OPT_DECISION_SCHEMA as unknown as Parameters<
            typeof jsonSchemaResponseFormat
          >[1],
        ),
        extraBody: noReasoningExtraBody(client),
      });
      return res.content;
    };
  };

  const run = async (
    trigger: string,
    force: boolean,
  ): Promise<ToolOptimizationRunResult | null> => {
    if (running) return null;
    running = true;
    try {
      const enabled = await input.isEnabled();
      if (!enabled && !force) return null;

      const db = input.getDb();
      if (!db) return null;

      const at = now();
      const state = await withState(async (s) => s);

      const maintenance = verifyAndMaintainOverrides({ db, state, now: at });
      const maintenanceChanged =
        maintenance.verifiedCount > 0 ||
        maintenance.revertedTools.length > 0 ||
        maintenance.staleDeactivatedTools.length > 0;

      if (!force && !isGlobalCooldownReady(state, at)) {
        if (maintenanceChanged) {
          await withState(async () => {
            await saveToolOptimizationState(input.toolDocsRoot, state);
          });
          agentLogInfo("tool.doc_opt.maintenance", {
            verifiedCount: maintenance.verifiedCount,
            revertedTools: maintenance.revertedTools,
            staleDeactivatedTools: maintenance.staleDeactivatedTools,
          });
        }
        return null;
      }

      const sinceMs = at - TOOL_OPT_WINDOW_MS;
      const summaryRows = summarizeActionableToolMetrics(db, {
        sinceMs,
        docRevision: "latest",
        exceptionActionableMatchers: TOOL_OPT_EXCEPTION_MATCHERS,
      });

      type Candidate = {
        toolName: string;
        metrics: ToolActionableMetrics;
        clusters: ToolFailureCluster[];
        impact: number;
      };
      const candidates: Candidate[] = [];

      for (const row of summaryRows) {
        if (isToolOptimizationExcluded(row.name, row.isMcp)) continue;
        if (!force && isToolOnCooldown(state.tools[row.name], at)) continue;
        const canonical = getCanonicalToolDefinition(row.name);
        if (!canonical) continue;

        const rawFailures = listActionableToolFailures(db, {
          name: row.name,
          docRevision: row.docRevision,
          sinceMs,
          limit: 60,
          exceptionActionableMatchers: TOOL_OPT_EXCEPTION_MATCHERS,
        });
        const clustered = clusterToolFailures(rawFailures);
        const adjusted = toActionableMetrics(row, clustered.transientFiltered);
        if (!meetsOptimizationThreshold(row.name, adjusted)) continue;
        if (clustered.clusters.length === 0) continue;

        candidates.push({
          toolName: row.name,
          metrics: adjusted,
          clusters: clustered.clusters,
          impact: optimizationImpactScore(row.name, adjusted),
        });
      }

      candidates.sort(
        (a, b) => b.impact - a.impact || a.toolName.localeCompare(b.toolName),
      );
      const selected = candidates.slice(0, TOOL_OPT_MAX_ITEMS_PER_RUN);

      const items: ToolOptimizationRunItem[] = [];
      let errorMessage: string | undefined;

      if (selected.length > 0) {
        const systemPrompt = getDefaultToolDocOptimizationPrompt();
        let complete = input.completeDecision;
        if (!complete) {
          const client = await input.resolveClient().catch(() => null);
          if (client) complete = makeComplete(client);
        }

        if (!complete) {
          errorMessage = "No LLM provider is configured.";
        } else if (!systemPrompt) {
          errorMessage = "Tool doc optimization prompt template is missing.";
        } else {
          for (const candidate of selected) {
            const canonical = getCanonicalToolDefinition(candidate.toolName);
            if (!canonical) continue;
            const effective = resolveEffectiveToolDefinition(canonical);
            const guide = knowledgeGuideFor(candidate.toolName);
            const prompt = buildToolOptimizationPrompt({
              toolName: candidate.toolName,
              canonicalDef: canonical,
              effectiveDef: effective,
              metrics: candidate.metrics,
              clusters: candidate.clusters,
              guide: guide
                ? { id: guide.id, title: guide.title, body: guide.body }
                : null,
              history: state.tools[candidate.toolName]?.history ?? [],
            });
            try {
              const rawReply = await complete({
                systemPrompt,
                userPrompt: prompt,
              });
              const decision = parseToolOptimizationDecision(rawReply);
              if (!decision) {
                items.push({
                  toolName: candidate.toolName,
                  action: "error",
                  applied: false,
                  reason: "Unparseable model reply.",
                });
                continue;
              }
              const check = validateToolOptimizationDecision({
                toolName: candidate.toolName,
                canonicalDef: canonical,
                effectiveDef: effective,
                decision,
                guideBody: guide ? guide.body : null,
              });
              if (!check.ok) {
                items.push({
                  toolName: candidate.toolName,
                  action: "skipped",
                  applied: false,
                  reason: check.reason,
                });
                continue;
              }
              const applied = applyValidatedOptimization({
                db,
                state,
                toolName: candidate.toolName,
                canonicalDef: canonical,
                decision,
                baseline: candidate.metrics,
                now: at,
              });
              if (applied.error) {
                items.push({
                  toolName: candidate.toolName,
                  action: "error",
                  applied: false,
                  reason: applied.error,
                });
                continue;
              }
              items.push({
                toolName: candidate.toolName,
                action: decision.action,
                applied: applied.applied,
                reason: decision.reason,
                ...(applied.docRevisionAfter !== undefined
                  ? { docRevisionAfter: applied.docRevisionAfter }
                  : {}),
              });
            } catch (err) {
              items.push({
                toolName: candidate.toolName,
                action: "error",
                applied: false,
                reason: err instanceof Error ? err.message : String(err),
              });
            }
          }
        }
      }

      const result: ToolOptimizationRunResult = {
        at,
        trigger,
        verifiedCount: maintenance.verifiedCount,
        revertedTools: maintenance.revertedTools,
        staleDeactivatedTools: maintenance.staleDeactivatedTools,
        items,
        ...(errorMessage ? { error: errorMessage } : {}),
      };

      await withState(async () => {
        if (!errorMessage) {
          state.lastRunAt = at;
        }
        state.lastResult = result;
        await saveToolOptimizationState(input.toolDocsRoot, state);
      });

      (errorMessage ? agentLogWarn : agentLogInfo)("tool.doc_opt.run", {
        trigger,
        verifiedCount: result.verifiedCount,
        revertedTools: result.revertedTools,
        staleDeactivatedTools: result.staleDeactivatedTools,
        items: result.items,
        ...(errorMessage ? { error: errorMessage } : {}),
      });

      return result;
    } catch (err) {
      agentLogWarn("tool.doc_opt.error", {
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    } finally {
      running = false;
    }
  };

  const scheduleCheck = (trigger: string): void => {
    if (debounceTimer) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void run(trigger, false);
    }, DEBOUNCE_MS);
    debounceTimer.unref?.();
  };

  return {
    start(): void {
      if (unsubscribers.length > 0) return;
      unsubscribers.push(
        onToolInvocationRecorded((ev) => {
          if (ev.status === "success") return;
          if (isToolOptimizationExcluded(ev.name, ev.isMcp)) return;
          scheduleCheck("invocation_failure");
        }),
      );
      startupTimer = setTimeout(() => {
        startupTimer = null;
        void run("startup", false);
      }, STARTUP_DELAY_MS);
      startupTimer.unref?.();
      periodicTimer = setInterval(() => {
        void run("periodic", false);
      }, PERIODIC_CHECK_MS);
      periodicTimer.unref?.();
    },
    stop(): void {
      for (const unsubscribe of unsubscribers.splice(0)) unsubscribe();
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = null;
      if (startupTimer) clearTimeout(startupTimer);
      startupTimer = null;
      if (periodicTimer) clearInterval(periodicTimer);
      periodicTimer = null;
    },
    runNow(): Promise<ToolOptimizationRunResult | null> {
      return run("manual", true);
    },
    async revertTool(toolName: string): Promise<boolean> {
      const db = input.getDb();
      if (!db) return false;
      const at = now();
      return withState(async (state) => {
        const ok = revertToolOptimizationOverride({
          db,
          state,
          toolName,
          outcome: "reverted_manual",
          reason: "Reverted manually from Tool Stats.",
          now: at,
        });
        if (ok) {
          await saveToolOptimizationState(input.toolDocsRoot, state);
          agentLogInfo("tool.doc_opt.reverted", { toolName, manual: true });
        }
        return ok;
      });
    },
    async getMonitorSnapshot(): Promise<ToolOptimizationMonitorSnapshot> {
      const enabled = await input.isEnabled().catch(() => false);
      const state = await withState(async (s) => s);
      return buildToolOptimizationMonitorSnapshot({
        db: input.getDb(),
        state,
        running,
        enabled,
        now: now(),
        cooldownMs: TOOL_OPT_GLOBAL_COOLDOWN_MS,
      });
    },
  };
}

export type ToolDocOptimizationService = ReturnType<
  typeof createToolDocOptimization
>;
