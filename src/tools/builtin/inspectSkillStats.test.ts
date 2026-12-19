import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { configureSkillPersistence, configureSkillsRoot, skillManager } from "../../skills/manager.js";
import type { SkillUsageStatsRow } from "../../skills/usage.js";
import { configureToolsConfigRoot, patchToolsConfig } from "../../toolsConfig/store.js";
import type { ToolExecuteContext } from "../types.js";
import { buildInspectSkillStatsReport } from "./inspectSkillStats.js";
import { readSkillHandler } from "./readSkill.js";
import { resolveNewSkillProject } from "./skillWrite.js";

const ROOTS: string[] = [];

async function seedLibrary(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "jb-inspect-stats-"));
  ROOTS.push(root);
  configureToolsConfigRoot(root);
  configureSkillsRoot(join(root, "skills"));
  configureSkillPersistence(async (skills) => {
    await patchToolsConfig({ skills });
  });
  await skillManager.startFromSettings([]);
}

afterEach(async () => {
  for (const r of ROOTS.splice(0)) {
    await rm(r, { recursive: true, force: true }).catch(() => undefined);
  }
});

function stat(
  skillId: string,
  overrides: Partial<SkillUsageStatsRow> = {},
): SkillUsageStatsRow {
  return {
    skillId,
    uses: 0,
    finished: 0,
    successes: 0,
    corrected: 0,
    misrecalls: 0,
    helpedCount: 0,
    partialCount: 0,
    misledCount: 0,
    pendingCount: 0,
    allTimeUses: 0,
    consecutiveWorkflowFailures: 0,
    lastUsedAt: 0,
    ...overrides,
  };
}

describe("inspect_skill_stats, read_skill inspect mode, and coco-home scope", () => {
  it("returns summary counts, worst_rate sorting, pagination, diagnoses, and cross-scope duplicateClusters", async () => {
    await seedLibrary();
    const s1 = await skillManager.upsertSkill(
      {
        name: "docker-deploy-universal",
        description: "Deploy web app production with docker compose rollout.",
        body: "Use docker compose up -d.",
        enabled: true,
        lifecycle: "active",
      },
      { actor: "reflector", reason: "seed" },
    );
    const s2 = await skillManager.upsertSkill(
      {
        name: "docker-deploy-proj",
        description: "Deploy web app production with docker compose rollout script.",
        body: "Use docker compose up -d.",
        enabled: true,
        project: "jellybot",
        lifecycle: "active",
      },
      { actor: "reflector", reason: "seed" },
    );
    const s3 = await skillManager.upsertSkill({
      name: "healthy-user-skill",
      description: "Format release changelog markdown.",
      body: "Format markdown changelog.",
      enabled: true,
    });

    const stats: SkillUsageStatsRow[] = [
      stat(s1.id, { allTimeUses: 4, finished: 4, successes: 1, misledCount: 3, helpedCount: 1, lastUsedAt: 300 }),
      stat(s2.id, { allTimeUses: 5, finished: 5, successes: 4, helpedCount: 4, misledCount: 1, misrecalls: 5, lastUsedAt: 200 }),
      stat(s3.id, { allTimeUses: 10, finished: 10, successes: 10, helpedCount: 10, lastUsedAt: 500 }),
    ];

    const report = buildInspectSkillStatsReport({
      records: skillManager.listRecords(),
      stats,
      recentUsage: (skillId) =>
        skillId === s1.id
          ? [
              {
                id: "u1",
                skillId: s1.id,
                skillName: s1.name,
                skillRevision: s1.revision,
                sessionId: "sess-fail-1",
                readAt: 300,
                errorsAtRead: 0,
                recoveriesAtRead: 0,
                correctionsAtRead: 0,
                createdAt: 300,
                source: "read",
                verdict: "misled",
                score: 0,
                diagnosis: "outdated compose v1 command",
              },
            ]
          : [],
      sortBy: "worst_rate",
      limit: 2,
      offset: 0,
      includeClusters: true,
    });

    assert.equal(report.summary.total, 3);
    assert.equal(report.summary.byGovernance.auto, 2);
    assert.equal(report.summary.byGovernance.propose_only, 1);
    assert.equal(report.pagination.totalMatched, 3);
    assert.equal(report.pagination.hasMore, true);
    assert.equal(report.skills.length, 2);
    assert.equal(report.skills[0]!.name, "docker-deploy-universal");
    assert.equal(report.skills[0]!.currentRevRate, 0.25);
    assert.deepEqual(report.skills[0]!.recentDiagnoses, ["outdated compose v1 command"]);
    assert.deepEqual(report.skills[0]!.failedSessionIds, ["sess-fail-1"]);

    // Cross-scope duplicate cluster detects universal + jellybot overlap!
    assert.ok(report.duplicateClusters && report.duplicateClusters.length === 1);
    const clusterNames = report.duplicateClusters[0]!.skills.map((k) => k.name).sort();
    assert.deepEqual(clusterNames, ["docker-deploy-proj", "docker-deploy-universal"]);
  });

  it("read_skill skips receipt in inspect mode, subagent turns, and coco-home workspace", async () => {
    await seedLibrary();
    await skillManager.upsertSkill({
      name: "demo-skill",
      description: "Demo.",
      body: "Body.",
      enabled: true,
    });

    const useRes = await readSkillHandler(
      { name: "demo-skill" },
      { workspacePath: "/work/JellyBot", workspaceId: "ws-1" } as ToolExecuteContext,
    );
    assert.equal(useRes.receipt?.kind, "skill_read");

    const inspectRes = await readSkillHandler(
      { name: "demo-skill", mode: "inspect" },
      { workspacePath: "/work/JellyBot", workspaceId: "ws-1" } as ToolExecuteContext,
    );
    assert.equal(inspectRes.receipt, undefined);

    const subagentRes = await readSkillHandler(
      { name: "demo-skill" },
      { workspacePath: "/work/JellyBot", subagentTurn: true } as ToolExecuteContext,
    );
    assert.equal(subagentRes.receipt, undefined);

    const cocoRes = await readSkillHandler(
      { name: "demo-skill" },
      { workspacePath: "/app/coco", workspaceId: "coco-home" } as ToolExecuteContext,
    );
    assert.equal(cocoRes.receipt, undefined);
  });

  it("resolveNewSkillProject defaults coco-home and teammate workspaces to universal", () => {
    assert.equal(
      resolveNewSkillProject(undefined, { workspaceId: "coco-home", workspacePath: "/app/coco" } as ToolExecuteContext),
      undefined,
    );
    assert.equal(
      resolveNewSkillProject(undefined, { workspacePath: "C:\\data\\coco\\teammates\\auditor\\workspace" } as ToolExecuteContext),
      undefined,
    );
    assert.equal(
      resolveNewSkillProject(undefined, { workspaceId: "ws-1", workspacePath: "/work/JellyBot" } as ToolExecuteContext),
      "jellybot",
    );
  });
});
