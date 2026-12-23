import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { openSessionDb } from "../session/db/openDb.js";
import {
  insertToolInvocation,
  listActionableToolFailures,
  summarizeActionableToolMetrics,
} from "../session/db/index.js";
import { configureKnowledgeBase, knowledgeBase } from "../knowledge/store.js";
import { configurePromptDefaults } from "../settings/promptDefaults.js";
import { listToolCatalog } from "../tools/catalogService.js";
import {
  clearInternalToolDefinitions,
} from "../tools/internalCatalog.js";
import {
  resolveEffectiveToolDefinition,
} from "../tools/effectiveDoc.js";
import { unregisterTool, upsertTool } from "../tools/registry.js";
import {
  COCO_WORK_AUTONOMOUS_DEFINITION,
  COCO_WORK_CHAT_DEFINITION,
  registerCocoInternalToolDefinitions,
} from "../coco/toolDefinitions.js";
import {
  configureToolStats,
  resetToolDocRevisionCache,
  toolDocRevisionFor,
} from "../toolStats/index.js";
import { createToolDocOptimization } from "../main/toolDocOptimization.js";
import {
  classifyLiveMonitorTrend,
  clusterToolFailures,
  TOOL_OPT_EXCEPTION_MATCHERS,
  computeMinObservationCalls,
  configureToolDocOverridesRoot,
  TOOL_OPT_GLOBAL_COOLDOWN_MS,
  toolDocOverrideStore,
  validateToolOptimizationDecision,
} from "./index.js";

function seedInvocation(
  db: ReturnType<typeof openSessionDb>,
  input: {
    id: string;
    name: string;
    isMcp?: boolean;
    status: "success" | "tool_error" | "denied" | "invalid" | "exception" | "cancelled";
    reason?: string;
    returnCode?: number;
    docRevision?: number;
    startedAt: number;
    scene?: Record<string, unknown>;
  },
): void {
  insertToolInvocation(db, {
    id: input.id,
    sessionId: "s-1",
    toolCallId: `tc-${input.id}`,
    name: input.name,
    isMcp: input.isMcp ?? false,
    status: input.status,
    reason: input.reason ?? (input.status === "success" ? "ok" : "handler"),
    ...(input.returnCode !== undefined ? { returnCode: input.returnCode } : {}),
    startedAt: input.startedAt,
    durationMs: 12,
    docRevision: input.docRevision ?? 0,
    ...(input.scene ? { sceneJson: JSON.stringify(input.scene) } : {}),
    createdAt: input.startedAt,
  });
}

describe("tool doc self-optimization closed loop", () => {
  it("computes actionable metrics per latest doc_revision and excludes cancelled/denied/timeouts while keeping CoCo validation exceptions", () => {
    const root = mkdtempSync(join(tmpdir(), "jellybot-tdo-stats-"));
    const db = openSessionDb(root);
    const now = Date.now();
    try {
      for (let i = 0; i < 15; i += 1) {
        seedInvocation(db, {
          id: `old-fail-${i}`,
          name: "probe_tool",
          status: "tool_error",
          reason: "handler",
          returnCode: 5,
          docRevision: 0,
          startedAt: now - 5_000,
          scene: { errorMessage: "old error" },
        });
      }
      for (let i = 0; i < 20; i += 1) {
        seedInvocation(db, {
          id: `r1-ok-${i}`,
          name: "probe_tool",
          status: "success",
          docRevision: 1,
          startedAt: now - 1_000,
        });
      }
      seedInvocation(db, {
        id: "r1-cancel",
        name: "probe_tool",
        status: "cancelled",
        reason: "abort_tool_call",
        returnCode: 6,
        docRevision: 1,
        startedAt: now - 900,
      });
      seedInvocation(db, {
        id: "r1-denied",
        name: "probe_tool",
        status: "denied",
        reason: "user_denied",
        returnCode: 6,
        docRevision: 1,
        startedAt: now - 800,
      });
      seedInvocation(db, {
        id: "r1-timeout",
        name: "probe_tool",
        status: "tool_error",
        reason: "handler",
        returnCode: 4,
        docRevision: 1,
        startedAt: now - 700,
      });
      seedInvocation(db, {
        id: "r1-actionable",
        name: "probe_tool",
        status: "invalid",
        reason: "invalid_arguments_schema",
        returnCode: 5,
        docRevision: 1,
        startedAt: now - 600,
        scene: { errorMessage: "Invalid arguments: expected string" },
      });
      seedInvocation(db, {
        id: "coco-exc",
        name: "coco_work",
        status: "exception",
        reason: "exception",
        returnCode: 1,
        docRevision: 0,
        startedAt: now - 500,
        scene: { errorMessage: "Unknown ruleId." },
      });

      const metrics = summarizeActionableToolMetrics(db, {
        sinceMs: now - 60_000,
        docRevision: "latest",
        exceptionActionableMatchers: TOOL_OPT_EXCEPTION_MATCHERS,
      });
      const probe = metrics.find((m) => m.name === "probe_tool")!;
      assert.equal(probe.docRevision, 1);
      assert.equal(probe.actionableSuccess, 20);
      assert.equal(probe.actionableFailures, 1);
      assert.equal(probe.actionableCalls, 21);

      const coco = metrics.find((m) => m.name === "coco_work")!;
      assert.equal(coco.actionableFailures, 1);

      const failures = listActionableToolFailures(db, {
        name: "probe_tool",
        docRevision: 1,
      });
      assert.equal(failures.length, 1);
      assert.equal(failures[0]!.id, "r1-actionable");
    } finally {
      db.close();
    }
  });

  it("includes coco_* tools in doc_revision and overrides without exposing them in the Tools catalog or flip-flopping coco_work revisions", () => {
    const root = mkdtempSync(join(tmpdir(), "jellybot-tdo-coco-"));
    const db = openSessionDb(root);
    resetToolDocRevisionCache();
    clearInternalToolDefinitions();
    configureToolDocOverridesRoot(join(root, "tool-docs"));
    try {
      registerCocoInternalToolDefinitions();
      const catalogNames = new Set(listToolCatalog().map((entry) => entry.name));
      assert.equal(catalogNames.has("coco_work"), false);
      assert.equal(catalogNames.has("coco_context"), false);
      assert.equal(catalogNames.has("submit_coco_result"), false);

      const rChat1 = toolDocRevisionFor(db, "coco_work", COCO_WORK_CHAT_DEFINITION);
      const rAuto1 = toolDocRevisionFor(db, "coco_work", COCO_WORK_AUTONOMOUS_DEFINITION);
      const rChat2 = toolDocRevisionFor(db, "coco_work", COCO_WORK_CHAT_DEFINITION);
      assert.equal(rChat1, 0);
      assert.equal(rAuto1, 0);
      assert.equal(rChat2, 0);

      const badDecision = validateToolOptimizationDecision({
        toolName: "coco_work",
        canonicalDef: COCO_WORK_CHAT_DEFINITION,
        effectiveDef: COCO_WORK_CHAT_DEFINITION,
        decision: {
          diagnosis_category: "schema_misunderstanding",
          action: "patch_description",
          confidence: "high",
          description: "Rewritten full description should be rejected for multi-variant tool",
          target_error_patterns: ["Unknown ruleId"],
          reason: "Should reject full replace on multi-variant tool.",
        },
        guideBody: null,
      });
      assert.equal(badDecision.ok, false);
    } finally {
      configureToolDocOverridesRoot(null);
      clearInternalToolDefinitions();
      resetToolDocRevisionCache();
      db.close();
    }
  });

  it("clusters failures, filters transient errors, redacts secrets/paths, and enforces validator guardrails", () => {
    const now = Date.now();
    const clustered = clusterToolFailures([
      {
        id: "1",
        sessionId: "s",
        toolCallId: "c1",
        name: "demo_tool",
        isMcp: false,
        status: "tool_error",
        reason: "handler",
        returnCode: 5,
        startedAt: now,
        durationMs: 5,
        docRevision: 0,
        sceneJson: JSON.stringify({
          arguments: { path: "/Users/alice/secret/app.ts", token: "sk-1234567890abcdef" },
          errorMessage: 'Cannot complete "s3" while "s2" is in_progress at /Users/alice/proj/a.ts',
        }),
        createdAt: now,
      },
      {
        id: "2",
        sessionId: "s",
        toolCallId: "c2",
        name: "demo_tool",
        isMcp: false,
        status: "tool_error",
        reason: "handler",
        returnCode: 5,
        startedAt: now,
        durationMs: 5,
        docRevision: 0,
        sceneJson: JSON.stringify({
          arguments: { step: "s5" },
          errorMessage: 'Cannot complete "s5" while "s4" is in_progress at /Users/bob/proj/b.ts',
        }),
        createdAt: now,
      },
      {
        id: "3",
        sessionId: "s",
        toolCallId: "c3",
        name: "demo_tool",
        isMcp: false,
        status: "tool_error",
        reason: "handler",
        returnCode: 1,
        startedAt: now,
        durationMs: 5,
        docRevision: 0,
        sceneJson: JSON.stringify({
          errorMessage: "Response incomplete: max_output_tokens",
        }),
        createdAt: now,
      },
    ]);
    assert.equal(clustered.transientFiltered, 1);
    assert.equal(clustered.totalAnalyzed, 2);
    assert.equal(clustered.clusters.length, 1);
    assert.equal(clustered.clusters[0]!.count, 2);
    assert.equal(clustered.clusters[0]!.samples[0]!.argumentsPreview.includes("alice"), false);
    assert.equal(clustered.clusters[0]!.samples[0]!.argumentsPreview.includes("sk-1234"), false);

    const def = {
      name: "demo_tool",
      description: "Update a plan step by id and status in execution order.",
      defaultPermissionLevel: 0 as const,
      parameters: {
        type: "object",
        properties: {
          steps: { type: "array", description: "Steps to update." },
        },
      },
    };
    const lowConf = validateToolOptimizationDecision({
      toolName: "demo_tool",
      canonicalDef: def,
      effectiveDef: def,
      decision: {
        diagnosis_category: "constraint_unclear",
        action: "patch_description",
        confidence: "medium",
        description: "Update a plan step by id and status in execution order. Complete only current step.",
        target_error_patterns: ["Cannot complete"],
        reason: "Medium confidence must not auto-apply.",
      },
      guideBody: null,
    });
    assert.equal(lowConf.ok, false);

    const badParam = validateToolOptimizationDecision({
      toolName: "demo_tool",
      canonicalDef: def,
      effectiveDef: def,
      decision: {
        diagnosis_category: "schema_misunderstanding",
        action: "patch_description",
        confidence: "high",
        param_descriptions: { invented_field: "Does not exist." },
        target_error_patterns: ["Cannot complete"],
        reason: "Unknown property.",
      },
      guideBody: null,
    });
    assert.equal(badParam.ok, false);
  });

  it("runs autonomous weekly optimization, patches description + KB guide, monitors trends, auto-reverts regressions, and archives stale overrides", async () => {
    const root = mkdtempSync(join(tmpdir(), "jellybot-tdo-e2e-"));
    const builtinKb = join(root, "builtin-kb");
    const userKb = join(root, "user-kb");
    mkdirSync(join(builtinKb, "plan-mode"), { recursive: true });
    writeFileSync(
      join(builtinKb, "plan-mode", "_category.md"),
      "---\ntitle: Plan Mode\ndescription: Plan tools\n---\n",
      "utf8",
    );
    writeFileSync(
      join(builtinKb, "plan-mode", "probe-guide.md"),
      [
        "---",
        "title: Probe guide",
        "category: plan-mode",
        'summary: "Guide for probe_opt_tool."',
        "keywords: [probe_opt_tool, plan, steps]",
        "guide_for: [probe_opt_tool]",
        "version: 1",
        "---",
        "",
        "## Rules",
        "- Send steps in order.",
      ].join("\n"),
      "utf8",
    );

    const db = openSessionDb(root);
    const toolDocsRoot = join(root, "tool-docs");
    configurePromptDefaults(join(process.cwd(), "resources", "prompts"));
    configureKnowledgeBase({ builtinDir: builtinKb, userDir: userKb });
    configureToolDocOverridesRoot(toolDocsRoot);
    configureToolStats({ db, enabled: true });
    resetToolDocRevisionCache();
    clearInternalToolDefinitions();
    registerCocoInternalToolDefinitions();

    const baseToolDef = {
      name: "probe_opt_tool",
      description: "Update execution steps in the active checklist.",
      defaultPermissionLevel: 0 as const,
      parameters: {
        type: "object",
        properties: {
          steps: { type: "array", description: "Step updates." },
        },
        required: ["steps"],
      },
    };
    upsertTool(baseToolDef, async () => ({ returnCode: 0, content: [] }));

    let clock = 1_764_000_000_000;
    try {
      for (let i = 0; i < 16; i += 1) {
        seedInvocation(db, {
          id: `p-ok-${i}`,
          name: "probe_opt_tool",
          status: "success",
          docRevision: 0,
          startedAt: clock - 10_000 + i,
        });
      }
      for (let i = 0; i < 6; i += 1) {
        seedInvocation(db, {
          id: `p-fail-${i}`,
          name: "probe_opt_tool",
          status: "tool_error",
          reason: "handler",
          returnCode: 5,
          docRevision: 0,
          startedAt: clock - 5_000 + i,
          scene: {
            arguments: { steps: [{ id: "s2", status: "completed" }] },
            errorMessage: 'Cannot complete "s2" while "s1" is in_progress.',
          },
        });
      }
      for (let i = 0; i < 25; i += 1) {
        seedInvocation(db, {
          id: `sh-fail-${i}`,
          name: "run_shell",
          status: "tool_error",
          reason: "handler",
          returnCode: 1,
          docRevision: 0,
          startedAt: clock - 4_000 + i,
          scene: { errorMessage: "exit code 1" },
        });
      }
      for (let i = 0; i < 14; i += 1) {
        seedInvocation(db, {
          id: `cw-ok-${i}`,
          name: "coco_work",
          status: "success",
          docRevision: 0,
          startedAt: clock - 3_000 + i,
        });
      }
      for (let i = 0; i < 8; i += 1) {
        seedInvocation(db, {
          id: `cw-fail-${i}`,
          name: "coco_work",
          status: "exception",
          reason: "exception",
          returnCode: 1,
          docRevision: 0,
          startedAt: clock - 2_000 + i,
          scene: { errorMessage: "Unknown ruleId. Existing rules are listed in coco_context." },
        });
      }

      const llmCalls: string[] = [];
      const service = createToolDocOptimization({
        toolDocsRoot,
        getDb: () => db,
        isEnabled: async () => true,
        resolveClient: async () => null,
        now: () => clock,
        completeDecision: async ({ userPrompt }) => {
          llmCalls.push(userPrompt);
          if (userPrompt.includes("# Tool: probe_opt_tool")) {
            return JSON.stringify({
              diagnosis_category: "constraint_unclear",
              action: "patch_both",
              confidence: "high",
              description:
                "Update execution steps in the active checklist. Complete the current in_progress step before any later step.",
              param_descriptions: {
                steps: "Contiguous step updates starting from the current in_progress step.",
              },
              guide_edits: [
                {
                  old_string: "- Send steps in order.",
                  new_string: "- Send steps in order; never complete a later step while an earlier one is in_progress.",
                },
              ],
              target_error_patterns: ['Cannot complete "<step>" while "<step>" is in_progress.'],
              reason: "6/22 calls failed by completing a later step before the active one.",
            });
          }
          if (userPrompt.includes("# Tool: coco_work")) {
            return JSON.stringify({
              diagnosis_category: "constraint_unclear",
              action: "patch_description",
              confidence: "high",
              supplement:
                "For *_rule actions, pass the exact rule UUID from coco_context as top-level ruleId.",
              target_error_patterns: ["Unknown ruleId."],
              reason: "8/22 calls passed an unknown ruleId.",
            });
          }
          return JSON.stringify({
            diagnosis_category: "transient_noise",
            action: "no_change",
            confidence: "low",
            target_error_patterns: [],
            reason: "No doc issue.",
          });
        },
      });

      const firstRun = await service.runNow();
      assert.ok(firstRun);
      assert.equal(llmCalls.some((p) => p.includes("# Tool: run_shell")), false);
      assert.equal(firstRun.items.filter((i) => i.applied).length, 2);

      const effProbe = resolveEffectiveToolDefinition(baseToolDef);
      assert.ok(effProbe.description.includes("Complete the current in_progress step"));
      assert.equal(
        ((effProbe.parameters.properties as Record<string, { description?: string }>).steps)?.description,
        "Contiguous step updates starting from the current in_progress step.",
      );
      assert.ok(
        knowledgeBase.getDoc("plan-mode/probe-guide")?.body.includes("never complete a later step"),
      );

      const effCocoAuto = resolveEffectiveToolDefinition(COCO_WORK_AUTONOMOUS_DEFINITION);
      assert.ok(effCocoAuto.description.startsWith('Save CoCo work with action "submit"'));
      assert.ok(effCocoAuto.description.includes("exact rule UUID"));
      assert.equal(effCocoAuto.description.includes("cancel_planning"), false);

      const probeOverride = toolDocOverrideStore.get("probe_opt_tool")!;
      const cocoOverride = toolDocOverrideStore.get("coco_work")!;
      assert.ok(probeOverride.docRevisionAtApply >= 1);
      assert.ok(cocoOverride.docRevisionAtApply >= 1);

      const zeroCallsSnapshot = await service.getMonitorSnapshot();
      const zeroProbe = zeroCallsSnapshot.items.find((i) => i.toolName === "probe_opt_tool")!;
      assert.equal(zeroProbe.trend, "pending");
      assert.equal(zeroProbe.rateDelta, undefined);
      assert.equal(zeroCallsSnapshot.summary.watching, 0);
      assert.equal(zeroCallsSnapshot.canRunNow, false);
      assert.ok((zeroProbe.minObservationCalls ?? 0) >= 5);

      assert.equal(computeMinObservationCalls(4), 5);
      assert.equal(computeMinObservationCalls(16), 8);
      assert.equal(computeMinObservationCalls(60), 30);
      assert.equal(computeMinObservationCalls(140), 50);

      const twoCallsTrend = classifyLiveMonitorTrend({
        tracked: {
          toolName: "probe_opt_tool",
          status: "watching",
          cooldownUntil: 0,
          updatedAt: clock,
          lastReason: "test",
          baseline: {
            docRevision: 0,
            actionableCalls: 22,
            actionableSuccess: 16,
            actionableFailures: 6,
            failureRate: 6 / 22,
          },
          history: [],
        },
        hasActiveOverride: true,
        current: {
          docRevision: 1,
          actionableCalls: 2,
          actionableSuccess: 1,
          actionableFailures: 1,
          failureRate: 0.5,
        },
        minObservationCalls: computeMinObservationCalls(16),
        now: clock + 1_000,
      });
      assert.equal(twoCallsTrend.trend, "pending");
      assert.equal(twoCallsTrend.rateDelta, undefined);

      clock += 60_000;
      for (let i = 0; i < 10; i += 1) {
        seedInvocation(db, {
          id: `p-r1-ok-${i}`,
          name: "probe_opt_tool",
          status: "success",
          docRevision: probeOverride.docRevisionAtApply,
          startedAt: clock + i,
        });
      }
      for (let i = 0; i < 10; i += 1) {
        seedInvocation(db, {
          id: `p-r1-bad-${i}`,
          name: "probe_opt_tool",
          status: "tool_error",
          reason: "handler",
          returnCode: 5,
          docRevision: probeOverride.docRevisionAtApply,
          startedAt: clock + 100 + i,
          scene: { errorMessage: "Still failing worse" },
        });
      }
      for (let i = 0; i < 20; i += 1) {
        seedInvocation(db, {
          id: `cw-r1-ok-${i}`,
          name: "coco_work",
          status: "success",
          docRevision: cocoOverride.docRevisionAtApply,
          startedAt: clock + 200 + i,
        });
      }

      const midSnapshot = await service.getMonitorSnapshot();
      const midProbe = midSnapshot.items.find((i) => i.toolName === "probe_opt_tool")!;
      const midCoco = midSnapshot.items.find((i) => i.toolName === "coco_work")!;
      assert.equal(midProbe.trend, "degrading");
      assert.equal(midCoco.trend, "improving");
      assert.equal(midSnapshot.summary.needsAttention, 1);
      assert.equal(midSnapshot.summary.improving, 1);

      clock += TOOL_OPT_GLOBAL_COOLDOWN_MS + 1_000;
      const secondRun = await service.runNow();
      assert.ok(secondRun);
      assert.deepEqual(secondRun.revertedTools, ["probe_opt_tool"]);
      assert.equal(toolDocOverrideStore.get("probe_opt_tool"), null);
      assert.equal(knowledgeBase.getDoc("plan-mode/probe-guide")?.source, "builtin");

      const afterSnapshot = await service.getMonitorSnapshot();
      assert.equal(
        afterSnapshot.items.find((i) => i.toolName === "probe_opt_tool")?.trend,
        "reverted",
      );
      assert.equal(
        afterSnapshot.items.find((i) => i.toolName === "coco_work")?.trend,
        "improving",
      );

      upsertTool(
        {
          ...baseToolDef,
          name: "probe_stale_tool",
          description: "Version 1 built-in description for stale check.",
        },
        async () => ({ returnCode: 0, content: [] }),
      );
      toolDocOverrideStore.set({
        toolName: "probe_stale_tool",
        baseHash: "00000000000000000000000000000000",
        description: "Old stale override.",
        revision: 1,
        docRevisionAtApply: 1,
        reason: "Old edit.",
        diagnosisCategory: "constraint_unclear",
        targetPatterns: [],
        appliedAt: clock - 1_000,
        baseline: {
          docRevision: 0,
          actionableCalls: 20,
          actionableSuccess: 15,
          actionableFailures: 5,
          failureRate: 0.25,
        },
      });
      const resolvedStale = resolveEffectiveToolDefinition({
        ...baseToolDef,
        name: "probe_stale_tool",
        description: "Version 2 updated built-in description.",
      });
      assert.equal(resolvedStale.description, "Version 2 updated built-in description.");
    } finally {
      unregisterTool("probe_opt_tool");
      unregisterTool("probe_stale_tool");
      configureToolStats({ db, enabled: false });
      configureToolDocOverridesRoot(null);
      configureKnowledgeBase(null);
      clearInternalToolDefinitions();
      resetToolDocRevisionCache();
      db.close();
    }
  });
});
