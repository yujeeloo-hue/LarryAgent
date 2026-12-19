import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { createSkillPostTurnPipeline } from "../main/skillPostTurnPipeline.js";
import { openSessionDb, type SessionDatabase } from "../session/db/openDb.js";
import type { Message } from "../session/types.js";
import { configureToolsConfigRoot, patchToolsConfig } from "../toolsConfig/store.js";
import {
  applySkillCaptureDecision,
  parseSkillCaptureDecision,
  resolveCaptureDefaultProject,
  shouldCaptureNewSkill,
} from "./capture.js";
import { configureSkillPersistence, configureSkillsRoot, skillManager } from "./manager.js";
import { countTargetMatchedRecoveries } from "./reflectDigest.js";
import {
  configureSkillUsage,
  finalizeTurnSkillUsage,
  getSkillUsageByIds,
  recordSkillRead,
} from "./usage.js";

function shellTurn(
  steps: Array<{ cmd: string; rc: number; out?: string }>,
): Message[] {
  const msgs: Message[] = [
    { id: "u0", role: "user", createdAt: 1, parts: [{ type: "text", text: "Fix build" }] },
  ];
  steps.forEach((step, idx) => {
    msgs.push(
      {
        id: `a${idx}`,
        role: "assistant",
        createdAt: 2 + idx * 2,
        parts: [
          {
            type: "tool_call",
            id: `c${idx}`,
            name: "run_shell",
            status: step.rc === 0 ? "done" : "error",
            arguments: { command: step.cmd },
            argumentsRaw: "{}",
          },
        ],
      },
      {
        id: `t${idx}`,
        role: "tool",
        toolCallId: `c${idx}`,
        createdAt: 3 + idx * 2,
        parts: [
          {
            type: "tool_result",
            toolCallId: `c${idx}`,
            returnCode: step.rc,
            content: [{ type: "text", text: step.out ?? "" }],
          },
        ],
      },
    );
  });
  return msgs;
}

describe("target-matched recovery & skill capture", () => {
  it("pairs recoveries by shell command target instead of any succeeding run_shell", () => {
    // Failing `npm run build` followed by unrelated `git status` is NOT a recovery!
    const unrelated = shellTurn([
      { cmd: "npm run build", rc: 1, out: "compile error" },
      { cmd: "git status", rc: 0, out: "clean" },
    ]);
    assert.equal(countTargetMatchedRecoveries(unrelated), 0);

    // Failing `npm run build` followed by fixed `npm run build --prod` IS a recovery!
    const matched = shellTurn([
      { cmd: "npm run build", rc: 1, out: "compile error" },
      { cmd: "git status", rc: 0, out: "clean" },
      { cmd: "npm run build --prod", rc: 0, out: "ok" },
      { cmd: "pytest tests/a.py", rc: 1, out: "failed" },
      { cmd: "pytest tests/a.py -k foo", rc: 0, out: "passed" },
    ]);
    assert.equal(countTargetMatchedRecoveries(matched), 2);
  });

  it("enforces capture gate thresholds", () => {
    const recoveredMsgs = shellTurn([
      { cmd: "npm run build", rc: 1 },
      { cmd: "npm run build --fixed", rc: 0 },
      { cmd: "npm run lint", rc: 1 },
      { cmd: "npm run lint --fix", rc: 0 },
    ]);
    const base = {
      autoSkillSummarize: true,
      outcome: "idle" as const,
      hadEffectiveSkillUse: false,
      turnModelIterations: 8,
      turnMessages: recoveredMsgs,
      steersApplied: 0,
    };

    assert.equal(shouldCaptureNewSkill(base), true);
    assert.equal(shouldCaptureNewSkill({ ...base, autoSkillSummarize: false }), false);
    assert.equal(shouldCaptureNewSkill({ ...base, outcome: "cancelled" }), false);
    assert.equal(shouldCaptureNewSkill({ ...base, sessionSource: "coco_internal" }), false);
    assert.equal(shouldCaptureNewSkill({ ...base, hadEffectiveSkillUse: true }), false);
    assert.equal(shouldCaptureNewSkill({ ...base, turnModelIterations: 7 }), false);
    assert.equal(shouldCaptureNewSkill({ ...base, turnMessages: [], steersApplied: 1 }), true);
    assert.equal(shouldCaptureNewSkill({ ...base, turnMessages: [], steersApplied: 0 }), false);
  });

  it("maps coco-home and coco internal paths to universal scope", () => {
    assert.equal(resolveCaptureDefaultProject({ workspaceId: "coco-home", workspacePath: "/x/coco" }), undefined);
    assert.equal(resolveCaptureDefaultProject({ workspacePath: "C:\\app\\coco\\teammates\\dev\\workspace" }), undefined);
    assert.equal(resolveCaptureDefaultProject({ workspaceId: "ws1", workspacePath: "/work/JellyBot" }), "jellybot");
  });
});

describe("skillPostTurnPipeline end-to-end", () => {
  const roots: string[] = [];
  let db: SessionDatabase | null = null;

  afterEach(async () => {
    configureSkillUsage({ db: null });
    db?.close();
    db = null;
    for (const r of roots.splice(0)) {
      await rm(r, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it("scores read skills async, re-evaluates once on negative follow-up, and captures uncovered skills into probation", async () => {
    const root = await mkdtemp(join(tmpdir(), "jb-post-turn-"));
    roots.push(root);
    configureToolsConfigRoot(root);
    configureSkillsRoot(join(root, "skills"));
    configureSkillPersistence(async (skills) => {
      await patchToolsConfig({ skills });
    });
    await skillManager.startFromSettings([]);
    db = openSessionDb(join(root, "db"));
    configureSkillUsage({
      db,
      getCurrentRevisions: () =>
        new Map(skillManager.listRecords().map((r) => [r.id, r.revision])),
    });

    const existing = await skillManager.upsertSkill(
      { name: "deploy-helper", description: "Deploy helper.", body: "Run deploy.", enabled: true },
      { actor: "reflector", reason: "seed" },
    );

    const llmCalls: Array<{ purpose: string; userPrompt: string }> = [];
    const pipeline = createSkillPostTurnPipeline({
      resolveClient: async () =>
        ({
          providerId: "test",
          apiKey: "k",
          baseUrl: "http://localhost",
          model: "m",
        }) as never,
      complete: async (_client, opts) => {
        const purpose = opts.meta?.purpose ?? "";
        const userMsg = opts.messages.find((m) => m.role === "user");
        const userPrompt = typeof userMsg?.content === "string" ? userMsg.content : "";
        llmCalls.push({ purpose, userPrompt });
        if (purpose === "skill_causal_judge") {
          const isFollowUp = userPrompt.includes("Follow-up user message");
          return {
            content: JSON.stringify({
              judgments: [
                {
                  skill: "deploy-helper",
                  verdict: isFollowUp ? "misled" : "helped",
                  diagnosis: isFollowUp
                    ? "User reported wrong deployment target"
                    : "Followed steps cleanly",
                },
              ],
            }),
          } as never;
        }
        return {
          content: JSON.stringify({
            action: "create",
            name: "win-build-fix",
            description: "Use when Windows build fails with lock error.",
            body: "Run clean then build.",
            reason: "Recovered two build failures",
          }),
        } as never;
      },
    });

    // 1. Turn using existing skill -> scored helped
    const rowId = recordSkillRead({
      skillId: existing.id,
      skillName: existing.name,
      skillRevision: existing.revision,
      sessionId: "sess-1",
      at: 1000,
      counters: { errors: 0, recoveries: 0, corrections: 0 },
    })!;
    const finalizedIds = finalizeTurnSkillUsage({
      sessionId: "sess-1",
      turnStartedAt: 900,
      outcome: "idle",
      counters: { errors: 0, recoveries: 0, corrections: 0 },
    });
    assert.deepEqual(finalizedIds, [rowId]);

    pipeline.enqueueTurnSettled({
      sessionId: "sess-1",
      workspacePath: "/work/JellyBot",
      autoSkillSummarize: true,
      outcome: "idle",
      turnModelIterations: 3,
      turnMessages: [{ id: "u1", role: "user", createdAt: 900, parts: [{ type: "text", text: "Deploy now" }] }],
      readUsageIds: finalizedIds,
      workflowUsageIds: [],
      steersApplied: 0,
      denials: 0,
      skillActor: "agent",
    });
    await pipeline.flush();

    assert.equal(getSkillUsageByIds([rowId])[0]?.verdict, "helped");

    // 2. Immediate negative follow-up -> re-evaluates once to misled
    pipeline.onUserMessage({
      sessionId: "sess-1",
      userText: "不对，发错环境了",
      topicSwitched: false,
    });
    await pipeline.flush();
    assert.equal(getSkillUsageByIds([rowId])[0]?.verdict, "misled");

    // 3. Second negative message does NOT re-evaluate again (consumed once!)
    const callsBefore = llmCalls.length;
    pipeline.onUserMessage({
      sessionId: "sess-1",
      userText: "还是不对",
      topicSwitched: false,
    });
    await pipeline.flush();
    assert.equal(llmCalls.length, callsBefore);

    // 4. Uncovered hard turn captures new skill in probation + auto governance
    const hardMsgs = shellTurn([
      { cmd: "npm run build", rc: 1 },
      { cmd: "npm run build --clean", rc: 0 },
      { cmd: "npm run test", rc: 1 },
      { cmd: "npm run test --unit", rc: 0 },
    ]);
    pipeline.enqueueTurnSettled({
      sessionId: "sess-2",
      workspacePath: "/work/JellyBot",
      autoSkillSummarize: true,
      outcome: "idle",
      turnModelIterations: 10,
      turnMessages: hardMsgs,
      readUsageIds: [],
      workflowUsageIds: [],
      steersApplied: 0,
      denials: 0,
      skillActor: "agent",
    });
    await pipeline.flush();

    const captured = skillManager.findSkill("win-build-fix").record;
    assert.ok(captured);
    assert.equal(captured.lifecycle, "probation");
    assert.equal(captured.governance, "auto");
    assert.equal(captured.project, "jellybot");

    // Duplicate capture decision is cleanly skipped
    const dupDecision = parseSkillCaptureDecision(
      JSON.stringify({
        action: "create",
        name: "win-build-fix",
        description: "dup",
        body: "dup",
        reason: "dup",
      }),
    )!;
    const dupResult = await applySkillCaptureDecision({
      decision: dupDecision,
      manager: skillManager,
    });
    assert.equal(dupResult.status, "skipped");

    pipeline.stop();
  });
});
