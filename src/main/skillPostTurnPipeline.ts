import type { TurnSettledSkillPayload } from "../agent/types.js";
import { chatCompletionOnce } from "../llm/openaiCompatibleClient.js";
import { noReasoningExtraBody } from "../llm/reasoningDisable.js";
import { jsonSchemaResponseFormat } from "../llm/strictJsonSchema.js";
import type { OpenAiCompatibleClientConfig } from "../llm/types.js";
import { agentLogInfo, agentLogWarn } from "../logging/agentLog.js";
import type { Message } from "../session/types.js";
import {
  getDefaultSkillCapturePrompt,
  getDefaultSkillCausalJudgePrompt,
} from "../settings/promptDefaults.js";
import {
  applySkillCaptureDecision,
  buildSkillCapturePrompt,
  FALLBACK_SKILL_CAPTURE_PROMPT,
  parseSkillCaptureDecision,
  resolveCaptureDefaultProject,
  shouldCaptureNewSkill,
  SKILL_CAPTURE_SCHEMA,
} from "../skills/capture.js";
import {
  buildCausalJudgePrompt,
  FALLBACK_CAUSAL_JUDGE_PROMPT,
  looksLikeNegativeFollowUp,
  parseCausalJudgeReply,
  SKILL_CAUSAL_JUDGE_SCHEMA,
  type CausalJudgeSkillSnapshot,
  type CausalJudgment,
} from "../skills/causalJudge.js";
import { skillManager, type SkillManager } from "../skills/manager.js";
import {
  getSkillUsageByIds,
  saveSkillUsageVerdicts,
  type SkillUsageRow,
  type SkillUsageVerdictUpdate,
} from "../skills/usage.js";

const MAX_REMEMBERED_SESSIONS = 100;
const FOLLOWUP_WINDOW_MS = 30 * 60_000;

type LastTurnSnapshot = {
  usageIds: string[];
  turnMessages: Message[];
  outcome: string;
  at: number;
};

export type SkillPostTurnPipeline = {
  enqueueTurnSettled: (payload: TurnSettledSkillPayload) => void;
  onUserMessage: (input: {
    sessionId: string;
    userText: string;
    topicSwitched: boolean;
  }) => void;
  flush: () => Promise<void>;
  stop: () => void;
};

export function createSkillPostTurnPipeline(input: {
  resolveClient: (workspacePath?: string) => Promise<OpenAiCompatibleClientConfig | null>;
  manager?: SkillManager;
  complete?: typeof chatCompletionOnce;
  now?: () => number;
  enabled?: boolean;
}): SkillPostTurnPipeline {
  const manager = input.manager ?? skillManager;
  const complete = input.complete ?? chatCompletionOnce;
  const now = input.now ?? Date.now;
  const enabled = input.enabled !== false;

  const lastTurnBySession = new Map<string, LastTurnSnapshot>();
  let chain: Promise<void> = Promise.resolve();
  let activeAbort: AbortController | null = null;
  let stopped = !enabled;

  const pruneRemembered = (at: number): void => {
    for (const [sid, snap] of lastTurnBySession) {
      if (at - snap.at > FOLLOWUP_WINDOW_MS) {
        lastTurnBySession.delete(sid);
      }
    }
    while (lastTurnBySession.size > MAX_REMEMBERED_SESSIONS) {
      const oldestKey = lastTurnBySession.keys().next().value;
      if (oldestKey === undefined) break;
      lastTurnBySession.delete(oldestKey);
    }
  };

  const rememberTurn = (sessionId: string, snapshot: LastTurnSnapshot): void => {
    lastTurnBySession.delete(sessionId);
    lastTurnBySession.set(sessionId, snapshot);
    pruneRemembered(snapshot.at);
  };

  const enqueue = (task: (signal: AbortSignal) => Promise<void>): void => {
    if (stopped) return;
    chain = chain
      .then(async () => {
        if (stopped) return;
        const controller = new AbortController();
        activeAbort = controller;
        try {
          await task(controller.signal);
        } catch (err) {
          if (!controller.signal.aborted) {
            agentLogWarn("skill.post_turn.error", {
              error: err instanceof Error ? err.message : String(err),
            });
          }
        } finally {
          if (activeAbort === controller) activeAbort = null;
        }
      })
      .catch(() => undefined);
  };

  const loadSkillSnapshots = (
    rows: readonly SkillUsageRow[],
  ): {
    snapshots: CausalJudgeSkillSnapshot[];
    rowsBySkillId: Map<string, SkillUsageRow[]>;
    missingRows: SkillUsageRow[];
  } => {
    const snapshots: CausalJudgeSkillSnapshot[] = [];
    const seen = new Set<string>();
    const rowsBySkillId = new Map<string, SkillUsageRow[]>();
    const missingRows: SkillUsageRow[] = [];

    for (const row of rows) {
      const rec =
        manager.getRecord(row.skillId) ?? manager.findSkill(row.skillName).record;
      if (!rec) {
        missingRows.push(row);
        continue;
      }
      const list = rowsBySkillId.get(rec.id) ?? [];
      list.push(row);
      rowsBySkillId.set(rec.id, list);
      if (!seen.has(rec.id)) {
        seen.add(rec.id);
        snapshots.push({
          id: rec.id,
          name: rec.name,
          description: rec.description,
          body: rec.body,
        });
      }
    }
    return { snapshots, rowsBySkillId, missingRows };
  };

  const runCausalJudgeWithRetry = async (params: {
    client: OpenAiCompatibleClientConfig;
    prompt: string;
    signal: AbortSignal;
  }): Promise<CausalJudgment[] | null> => {
    const systemPrompt =
      getDefaultSkillCausalJudgePrompt() || FALLBACK_CAUSAL_JUDGE_PROMPT;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (params.signal.aborted) return null;
      try {
        const res = await complete(params.client, {
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: params.prompt },
          ],
          meta: { purpose: "skill_causal_judge" },
          responseFormat: jsonSchemaResponseFormat(
            "skill_causal_judge",
            SKILL_CAUSAL_JUDGE_SCHEMA as unknown as Parameters<
              typeof jsonSchemaResponseFormat
            >[1],
          ),
          extraBody: noReasoningExtraBody(params.client),
          signal: params.signal,
        });
        const parsed = parseCausalJudgeReply(res.content);
        if (parsed && parsed.length > 0) return parsed;
      } catch (err) {
        if (params.signal.aborted) return null;
        if (attempt === 1) {
          agentLogWarn("skill.causal_judge.failed", {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }
    return null;
  };

  const scoreUsageRows = async (params: {
    rows: readonly SkillUsageRow[];
    turnMessages: readonly Message[];
    outcome: string;
    workspacePath?: string;
    userFollowUp?: string;
    signal: AbortSignal;
    defaultOnFailure: "excluded" | "keep_existing";
  }): Promise<{
    client: OpenAiCompatibleClientConfig | null;
    updates: SkillUsageVerdictUpdate[];
  }> => {
    if (params.rows.length === 0) return { client: null, updates: [] };
    const { snapshots, rowsBySkillId, missingRows } = loadSkillSnapshots(
      params.rows,
    );
    const updates: SkillUsageVerdictUpdate[] = [];
    if (params.defaultOnFailure === "excluded") {
      for (const row of missingRows) {
        updates.push({
          id: row.id,
          skillId: row.skillId,
          verdict: "excluded",
          diagnosis: "skill removed before scoring",
        });
      }
    }
    if (snapshots.length === 0) {
      if (updates.length > 0) saveSkillUsageVerdicts(updates);
      return { client: null, updates };
    }

    const client = await input
      .resolveClient(params.workspacePath)
      .catch(() => null);
    if (!client || params.signal.aborted) {
      if (params.defaultOnFailure === "excluded") {
        for (const row of params.rows) {
          if (!updates.some((u) => u.id === row.id)) {
            updates.push({
              id: row.id,
              skillId: row.skillId,
              verdict: "excluded",
              diagnosis: "no LLM client available for causal judge",
            });
          }
        }
        if (updates.length > 0) saveSkillUsageVerdicts(updates);
      }
      return { client: null, updates };
    }

    const prompt = buildCausalJudgePrompt({
      turnMessages: params.turnMessages,
      skills: snapshots,
      outcome: params.outcome,
      ...(params.userFollowUp ? { userFollowUp: params.userFollowUp } : {}),
    });
    const judgments = await runCausalJudgeWithRetry({
      client,
      prompt,
      signal: params.signal,
    });
    if (params.signal.aborted) return { client, updates: [] };

    const byKey = new Map<string, CausalJudgment>();
    if (judgments) {
      for (const j of judgments) {
        byKey.set(j.skill.toLowerCase(), j);
      }
    }

    for (const snap of snapshots) {
      const matched =
        byKey.get(snap.name.toLowerCase()) ?? byKey.get(snap.id.toLowerCase());
      const matchedRows = rowsBySkillId.get(snap.id) ?? [];
      for (const row of matchedRows) {
        if (matched) {
          updates.push({
            id: row.id,
            skillId: row.skillId,
            verdict: matched.verdict,
            diagnosis: matched.diagnosis,
          });
        } else if (params.defaultOnFailure === "excluded") {
          updates.push({
            id: row.id,
            skillId: row.skillId,
            verdict: "excluded",
            diagnosis: "causal judge did not return a verdict for this skill",
          });
        }
      }
    }

    if (updates.length > 0) {
      saveSkillUsageVerdicts(updates);
    }
    return { client, updates };
  };

  return {
    enqueueTurnSettled(payload: TurnSettledSkillPayload): void {
      if (stopped) return;
      const turnMessages = [...payload.turnMessages];
      const allUsageIds = [
        ...payload.readUsageIds,
        ...payload.workflowUsageIds,
      ];
      if (payload.outcome === "idle" && allUsageIds.length > 0) {
        rememberTurn(payload.sessionId, {
          usageIds: allUsageIds,
          turnMessages,
          outcome: payload.outcome,
          at: now(),
        });
      }

      enqueue(async (signal) => {
        let client: OpenAiCompatibleClientConfig | null = null;
        let hadEffectiveSkillUse = payload.workflowUsageIds.length > 0;

        // Step A: Causal Judge for read_skill rows on idle turns
        if (payload.outcome === "idle" && payload.readUsageIds.length > 0) {
          const rows = getSkillUsageByIds(payload.readUsageIds).filter(
            (r) => r.verdict === "pending",
          );
          if (rows.length > 0) {
            const scored = await scoreUsageRows({
              rows,
              turnMessages,
              outcome: payload.outcome,
              workspacePath: payload.workspacePath,
              signal,
              defaultOnFailure: "excluded",
            });
            client = scored.client;
            if (
              scored.updates.some(
                (u) =>
                  u.verdict === "helped" ||
                  u.verdict === "partial" ||
                  u.verdict === "misled",
              )
            ) {
              hadEffectiveSkillUse = true;
            }
            if (scored.updates.length > 0) {
              agentLogInfo("skill.causal_judge.scored", {
                sessionId: payload.sessionId,
                count: scored.updates.length,
                verdicts: scored.updates.map((u) => ({
                  id: u.id,
                  verdict: u.verdict,
                  diagnosis: u.diagnosis,
                })),
              });
            }
          }
        }

        if (signal.aborted) return;

        // Step B: New skill capture (only when autoSkillSummarize is enabled & uncovered)
        if (
          !shouldCaptureNewSkill({
            autoSkillSummarize: payload.autoSkillSummarize,
            outcome: payload.outcome,
            sessionSource: payload.sessionSource,
            hadEffectiveSkillUse,
            turnModelIterations: payload.turnModelIterations,
            turnMessages,
            steersApplied: payload.steersApplied,
          })
        ) {
          return;
        }

        client ??= await input
          .resolveClient(payload.workspacePath)
          .catch(() => null);
        if (!client || signal.aborted) return;

        const defaultProject = resolveCaptureDefaultProject({
          ...(payload.workspaceId ? { workspaceId: payload.workspaceId } : {}),
          workspacePath: payload.workspacePath,
        });
        const prompt = buildSkillCapturePrompt({
          turnMessages,
          turnModelIterations: payload.turnModelIterations,
          existingSkills: manager.listRecords(),
          ...(defaultProject ? { defaultProject } : {}),
        });
        const systemPrompt =
          getDefaultSkillCapturePrompt() || FALLBACK_SKILL_CAPTURE_PROMPT;
        const reply = await complete(client, {
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: prompt },
          ],
          meta: { purpose: "skill_capture" },
          responseFormat: jsonSchemaResponseFormat(
            "skill_capture",
            SKILL_CAPTURE_SCHEMA as unknown as Parameters<
              typeof jsonSchemaResponseFormat
            >[1],
          ),
          extraBody: noReasoningExtraBody(client),
          signal,
        });
        if (signal.aborted) return;

        const decision = parseSkillCaptureDecision(reply.content);
        if (!decision) {
          agentLogWarn("skill.capture.unparseable", {
            sessionId: payload.sessionId,
          });
          return;
        }
        const applied = await applySkillCaptureDecision({
          decision,
          manager,
          ...(defaultProject ? { defaultProject } : {}),
          sessionId: payload.sessionId,
        });
        agentLogInfo("skill.capture", {
          sessionId: payload.sessionId,
          ...applied,
        });
      });
    },

    onUserMessage(msg: {
      sessionId: string;
      userText: string;
      topicSwitched: boolean;
    }): void {
      if (stopped) return;
      const snap = lastTurnBySession.get(msg.sessionId);
      // Always consume on the immediate next turn so later unrelated turns never blame an old turn.
      lastTurnBySession.delete(msg.sessionId);
      if (!snap) return;
      if (msg.topicSwitched) return;
      if (now() - snap.at > FOLLOWUP_WINDOW_MS) return;
      if (!looksLikeNegativeFollowUp(msg.userText)) return;

      enqueue(async (signal) => {
        const rows = getSkillUsageByIds(snap.usageIds);
        if (rows.length === 0) return;
        const scored = await scoreUsageRows({
          rows,
          turnMessages: snap.turnMessages,
          outcome: snap.outcome,
          userFollowUp: msg.userText,
          signal,
          defaultOnFailure: "keep_existing",
        });
        if (scored.updates.length > 0) {
          agentLogInfo("skill.causal_judge.followup", {
            sessionId: msg.sessionId,
            count: scored.updates.length,
            verdicts: scored.updates.map((u) => ({
              id: u.id,
              verdict: u.verdict,
              diagnosis: u.diagnosis,
            })),
          });
        }
      });
    },

    flush(): Promise<void> {
      return chain;
    },

    stop(): void {
      stopped = true;
      lastTurnBySession.clear();
      activeAbort?.abort();
    },
  };
}
