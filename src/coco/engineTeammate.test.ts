import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { CocoRepository } from "./repository.js";
import { CocoEngine, type CocoPorts } from "./engine.js";
import { defaultSettings } from "./validation.js";
import { COCO_CAPTAIN_ID, TEAMMATE_AGENT_PROMPT_MAX_LEN } from "./teammates.js";
import { teammateWorkspaceId } from "../workspace/types.js";

const plan = (title = "Audit docs", key = "audit") => ({
  reply: "Plan ready.",
  planOnly: false,
  work: [{
    key,
    title,
    objective: "Audit and update release documentation",
    workspaceId: "p1",
    priority: 50,
    dependsOn: [],
    steps: ["Inspect", "Write"],
    acceptance: [{ id: "c1", description: "Updated accurately", kind: "review" }],
    deliverables: [],
  }],
  scheduleSuggestions: [],
});

const pass = { action: "complete" as const, reason: "Verified" };

function fixture(overrides: Partial<CocoPorts> = {}) {
  const db = new DatabaseSync(":memory:");
  const repository = new CocoRepository(db);
  repository.setMeta("settings", { ...defaultSettings(), enabled: true, heartbeatMinutes: 240 });
  let now = Date.UTC(2026, 10, 20, 9);
  const memories = new Map<string, string>();
  const agentPrompts = new Map<string, string>();
  const ports: CocoPorts = {
    context: () => ({ workspaces: [{ id: "p1", name: "Project" }], sessions: [] }),
    model: async purpose => (purpose === "plan" ? plan() : pass),
    execute: async (_work, _settings, _signal, _usage, attach) => {
      attach("s-exec");
      return { summary: "Done", evidence: {} };
    },
    teammateStore: {
      saveAvatar: (memberId, _dataUrl, at = now) => ({
        hash: "h1",
        fileName: `${memberId}-h1.webp`,
        path: `/tmp/${memberId}-h1.webp`,
        mimeType: "image/webp",
        width: 96,
        height: 96,
        updatedAt: at,
      }),
      deleteAvatar: () => {},
      avatarPath: fileName => `/tmp/${fileName}`,
      readMemory: memberId => memories.get(memberId) ?? "",
      writeMemory: (memberId, body) => { memories.set(memberId, body); },
      defaultAgentPrompt: () => "DEFAULT TEAMMATE AGENT",
      readAgentPrompt: memberId => agentPrompts.get(memberId) ?? "",
      writeAgentPrompt: (memberId, body) => {
        if (body.trim()) agentPrompts.set(memberId, body);
        else agentPrompts.delete(memberId);
      },
      ensureAgentPrompt: memberId => {
        if (!agentPrompts.has(memberId)) agentPrompts.set(memberId, "DEFAULT TEAMMATE AGENT");
      },
      deleteAll: memberId => {
        memories.delete(memberId);
        agentPrompts.delete(memberId);
      },
    },
    ...overrides,
  };
  const engine = new CocoEngine(repository, ports, () => now);
  return {
    db,
    repository,
    engine,
    memories,
    agentPrompts,
    advance: (ms: number) => { now += ms; },
    async close() { engine.stop(); await engine.settled(); db.close(); },
  };
}

async function until(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 150; i++) {
    if (predicate()) return;
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  assert.ok(predicate(), "engine reached expected state");
}

test("messages inserted from Team Chat appear once and still notify mentioned teammates", async () => {
  let memberId = "";
  const f = fixture({
    conversation: async (_request, callbacks) => {
      const prompt = {
        id: "queued-follow-up", sessionId: "coco-chat", userText: "@CoCo @Mina Include test results",
        attachments: [], mode: "interrupt" as const, createdAt: Date.now(),
        cocoTeamChatMentionIds: [COCO_CAPTAIN_ID, memberId],
      };
      callbacks.insert?.([prompt]);
      callbacks.insert?.([prompt]);
      callbacks.publish("I have the follow-up.", "completed");
    },
    mentionReply: async () => "Test results are ready.",
  });
  try {
    f.engine.start();
    memberId = f.engine.command({
      type: "teammate", action: "save", teammate: { name: "Mina", duty: "Check test results", enabled: true },
    }).teammates![0]!.id;
    f.engine.command({ type: "teamChat", text: "Summarize the release", mentionIds: [] });
    await until(() => f.engine.snapshot().teamChatMessages?.some(message => message.kind === "mention_reply") === true);
    const messages = f.engine.snapshot().teamChatMessages!;
    const inserted = messages.filter(message => message.id === "inserted-queued-follow-up");
    assert.equal(inserted.length, 1);
    assert.equal(inserted[0]?.text, "@CoCo @Mina Include test results");
    assert.deepEqual(inserted[0]?.mentions?.map(mention => mention.memberId), [COCO_CAPTAIN_ID, memberId]);
    assert.equal(messages.filter(message => message.kind === "mention_reply").length, 1);
  } finally {
    await f.close();
  }
});

test("teammate configuration is locked while executing and unlocked after completion", async () => {
  let releaseExec!: () => void;
  const execGate = new Promise<void>(resolve => { releaseExec = resolve; });
  const f = fixture({
    execute: async (_work, _settings, _signal, _usage, attach) => {
      attach("s-1");
      await execGate;
      return { summary: "Finished docs audit", evidence: {} };
    },
  });
  f.engine.start();
  const created = f.engine.command({
    type: "teammate",
    action: "save",
    teammate: { name: "Doc Auditor", duty: "Audit and update release documentation", enabled: true },
  });
  const memberId = created.teammates![0]!.id;

  f.engine.command({ type: "chat", text: "Audit docs", workspaceId: "p1" });
  await until(() => f.engine.snapshot().work[0]?.status === "executing");

  const runningSnap = f.engine.snapshot();
  assert.equal(runningSnap.work[0]?.assignee?.memberId, memberId);
  assert.deepEqual(runningSnap.busyTeammateIds, [memberId]);

  assert.throws(
    () => f.engine.command({
      type: "teammate",
      action: "save",
      teammate: { id: memberId, name: "Doc Auditor", duty: "New duty", enabled: true },
    }),
    /currently executing/,
  );
  assert.throws(
    () => f.engine.command({ type: "teammate", action: "delete", id: memberId }),
    /currently executing/,
  );

  releaseExec();
  await until(() => f.engine.snapshot().work[0]?.status === "completed");

  const doneSnap = f.engine.snapshot();
  assert.deepEqual(doneSnap.busyTeammateIds, []);
  assert.ok(doneSnap.teamChatMessages?.some(m => m.kind === "result" && m.senderId === memberId));

  const updated = f.engine.command({
    type: "teammate",
    action: "save",
    teammate: { id: memberId, name: "Doc Auditor", duty: "Updated release docs duty", enabled: true, presetAvatarId: "duck" },
  });
  assert.equal(updated.teammates![0]?.dutyVersion, 2);
  assert.equal(updated.teammates![0]?.presetAvatarId, "duck");

  const cleared = f.engine.command({
    type: "teammate",
    action: "save",
    teammate: { id: memberId, name: "Doc Auditor", duty: "Updated release docs duty", enabled: true, presetAvatarId: null },
  });
  assert.equal(cleared.teammates![0]?.presetAvatarId, undefined);
  await f.close();
});

test("switching between built-in and custom teammate avatars replaces the stored selection", t => {
  const f = fixture();
  t.after(() => f.close());
  f.engine.start();
  const teammate = { name: "Doc Auditor", duty: "Audit release documents", enabled: true };
  const created = f.engine.command({
    type: "teammate",
    action: "save",
    teammate: { ...teammate, presetAvatarId: "duck" },
  }).teammates![0]!;
  assert.equal(created.presetAvatarId, "duck");

  const custom = f.engine.command({
    type: "teammate",
    action: "save",
    teammate: { ...teammate, id: created.id, avatarDataUrl: "data:image/webp;base64,YXZhdGFy" },
  }).teammates![0]!;
  assert.equal(custom.avatar?.hash, "h1");
  assert.equal(custom.presetAvatarId, undefined);

  const preset = f.engine.command({
    type: "teammate",
    action: "save",
    teammate: { ...teammate, id: created.id, presetAvatarId: "elephant" },
  }).teammates![0]!;
  assert.equal(preset.presetAvatarId, "elephant");
  assert.equal(preset.avatar, undefined);
});

test("handover generation increments on release and locks preselected teammate until released", async () => {
  const f = fixture();
  f.engine.start();
  const saved = f.engine.command({
    type: "teammate",
    action: "save",
    teammate: { name: "Code Reviewer", duty: "Review code and carry sessions to completion", enabled: true },
  });
  const memberId = saved.teammates![0]!.id;

  assert.equal(f.engine.watchSession({ sessionId: "sess-1", workspaceId: "p1", title: "Review PR" }), true);
  const activeSnap = f.engine.snapshot();
  assert.equal(activeSnap.sessionHandovers?.[0]?.generation, 1);
  assert.equal(activeSnap.sessionHandovers?.[0]?.status, "pending_turn");
  assert.equal(activeSnap.sessionHandovers?.[0]?.assignee?.memberId, memberId);
  assert.deepEqual(activeSnap.busyTeammateIds, [memberId]);

  f.engine.releaseSession("sess-1");
  const releasedSnap = f.engine.snapshot();
  assert.equal(releasedSnap.sessionHandovers?.[0]?.generation, 2);
  assert.equal(releasedSnap.sessionHandovers?.[0]?.status, "released");
  assert.deepEqual(releasedSnap.busyTeammateIds, []);
  await f.close();
});

test("teamChat routes @teammate mentions concurrently without interrupting CoCo or active work", async () => {
  const mentionCalls: string[] = [];
  let chatCalls = 0;
  let releaseExec!: () => void;
  const execGate = new Promise<void>(resolve => { releaseExec = resolve; });

  const f = fixture({
    conversation: async (_input, hooks) => {
      chatCalls++;
      hooks.publish("CoCo heard you.", "completed", { id: `m-${chatCalls}`, at: Date.now() });
      return { completed: true };
    },
    execute: async (_work, _settings, _signal, _usage, attach) => {
      attach("s-busy");
      await execGate;
      return { summary: "All done", evidence: {} };
    },
    mentionReply: async ({ teammate, userText }) => {
      mentionCalls.push(`${teammate.name}:${userText}`);
      return `${teammate.name} status update for: ${userText}`;
    },
  });
  f.engine.start();

  const s1 = f.engine.command({
    type: "teammate",
    action: "save",
    teammate: { name: "Alice", duty: "Backend APIs", enabled: true },
  });
  const s2 = f.engine.command({
    type: "teammate",
    action: "save",
    teammate: { name: "Bob", duty: "UI polish", enabled: true },
  });
  const aliceId = s1.teammates!.find(m => m.name === "Alice")!.id;
  const bobId = s2.teammates!.find(m => m.name === "Bob")!.id;

  f.engine.command({
    type: "teamChat",
    text: "@Alice @Bob how is it going?",
    mentionIds: [aliceId, bobId],
  });
  await until(() => (f.engine.snapshot().teamChatMessages ?? []).filter(m => m.kind === "mention_reply").length === 2);

  assert.equal(chatCalls, 0);
  assert.equal(mentionCalls.length, 2);

  f.engine.command({
    type: "teamChat",
    text: "@CoCo @Alice please coordinate the release",
    mentionIds: [COCO_CAPTAIN_ID, aliceId],
  });
  await until(() =>
    chatCalls === 1 &&
    (f.engine.snapshot().teamChatMessages ?? []).filter(m => m.kind === "mention_reply").length === 3 &&
    (f.engine.snapshot().teamChatMessages ?? []).some(m => m.kind === "coco" && m.text.includes("CoCo heard you.")),
  );

  releaseExec();
  await f.close();
});

test("CoCo sees teammate roster and memory in conversation and can directly assign global coco-home tasks", async () => {
  const seenTeammates: Array<Array<{ id: string; name: string; memory?: string }>> = [];
  const executedWorks: Array<{ workspaceId: string; memberId?: string }> = [];

  const f = fixture({
    conversation: async (input, hooks) => {
      seenTeammates.push((input.teammates ?? []).map(t => ({ id: t.id, name: t.name, memory: t.memory })));
      const skillMate = (input.teammates ?? []).find(t => t.name === "Skill Steward");
      assert.ok(skillMate, "conversation receives teammate roster");
      const accepted = hooks.commit({
        reply: "Assigned skill cleanup to Skill Steward.",
        planOnly: false,
        work: [{
          key: "curate-skills",
          title: "Curate installed skills",
          objective: "Audit, deduplicate, and refine installed skills",
          workspaceId: "coco-home",
          assigneeMemberId: skillMate.id,
          assigneeReason: "Skill Steward owns skill library curation",
          priority: 60,
          dependsOn: [],
          steps: ["Inspect skills", "Tidy redundant entries"],
          acceptance: [{ id: "c1", description: "Skill library organized", kind: "review" }],
          deliverables: [],
        }],
        scheduleSuggestions: [],
      });
      assert.equal(accepted.work.length, 1);
      hooks.publish("已分派给 Skill Steward 整理技能。", "completed", { id: "m-assign", at: Date.now() });
      return { completed: true };
    },
    execute: async (work, _settings, _signal, _usage, attach) => {
      executedWorks.push({ workspaceId: work.workspaceId, memberId: work.assignee?.memberId });
      attach("s-skill-1");
      return { summary: "Skills curated cleanly.", evidence: {} };
    },
  });
  f.engine.start();

  const created = f.engine.command({
    type: "teammate",
    action: "save",
    teammate: { name: "Skill Steward", duty: "Organize and maintain app-global skills", enabled: true },
  });
  const skillId = created.teammates![0]!.id;
  f.memories.set(skillId, "Prefers merging overlapping skills and archiving stale drafts.");

  f.engine.command({ type: "teamChat", text: "帮我整理技能" });
  await until(() => f.engine.snapshot().work[0]?.status === "completed");

  assert.equal(seenTeammates.length, 1);
  assert.equal(seenTeammates[0]?.[0]?.id, skillId);
  assert.match(seenTeammates[0]?.[0]?.memory ?? "", /merging overlapping skills/);
  assert.deepEqual(executedWorks, [{ workspaceId: teammateWorkspaceId(skillId), memberId: skillId }]);
  const work = f.engine.snapshot().work[0]!;
  assert.equal(work.workspaceId, teammateWorkspaceId(skillId));
  assert.equal(work.assignee?.memberId, skillId);
  assert.equal(work.assignee?.explicit, true);
  assert.equal(work.assignee?.reason, "Skill Steward owns skill library curation");
  await f.close();
});

test("teammate save seeds, updates, validates, and deletes per-teammate AGENT.md", async () => {
  const f = fixture();
  f.engine.start();

  const created = f.engine.command({
    type: "teammate",
    action: "save",
    teammate: { name: "Release Auditor", duty: "Verify release quality", enabled: true },
  });
  const memberId = created.teammates![0]!.id;
  assert.equal(f.agentPrompts.get(memberId), "DEFAULT TEAMMATE AGENT");

  f.engine.command({
    type: "teammate",
    action: "save",
    teammate: {
      id: memberId,
      name: "Release Auditor",
      duty: "Verify release quality",
      enabled: true,
      agentPrompt: "# Release Auditor\nCheck changelog and tags first.",
    },
  });
  assert.equal(f.agentPrompts.get(memberId), "# Release Auditor\nCheck changelog and tags first.");

  assert.throws(
    () => f.engine.command({
      type: "teammate",
      action: "save",
      teammate: {
        id: memberId,
        name: "Release Auditor",
        duty: "Verify release quality",
        enabled: true,
        agentPrompt: "a".repeat(TEAMMATE_AGENT_PROMPT_MAX_LEN + 1),
      },
    }),
    /limit/i,
  );

  f.engine.command({ type: "teammate", action: "delete", id: memberId });
  assert.equal(f.agentPrompts.has(memberId), false);
  await f.close();
});

test("different teammates run non-project tasks concurrently in their own isolated workspaces", async () => {
  const activeWorkIds = new Set<string>();
  let maxConcurrent = 0;
  const gates = new Map<string, () => void>();
  const startedWorkspaces = new Map<string, string>();
  const f = fixture({
    conversation: async (input, hooks) => {
      const a = (input.teammates ?? []).find(t => t.name === "Analyst")!;
      const b = (input.teammates ?? []).find(t => t.name === "Researcher")!;
      hooks.commit({
        reply: "Dispatched both non-project tasks.",
        planOnly: false,
        work: [
          {
            key: "t1",
            title: "Query TAPD metrics",
            objective: "Gather TAPD bug counts",
            workspaceId: "coco-home",
            assigneeMemberId: a.id,
            priority: 50,
            dependsOn: [],
            steps: ["Query"],
            acceptance: [{ id: "c1", description: "Done", kind: "review" }],
            deliverables: [],
          },
          {
            key: "t2",
            title: "Summarize docs",
            objective: "Collect docs notes",
            workspaceId: "coco-home",
            assigneeMemberId: b.id,
            priority: 50,
            dependsOn: [],
            steps: ["Summarize"],
            acceptance: [{ id: "c2", description: "Done", kind: "review" }],
            deliverables: [],
          },
        ],
        scheduleSuggestions: [],
      });
      hooks.publish("Started both.", "completed", { id: "m-1", at: Date.now() });
      return { completed: true };
    },
    execute: async (work, _settings, _signal, _usage, attach) => {
      attach(`s-${work.id}`);
      activeWorkIds.add(work.id);
      startedWorkspaces.set(work.assignee!.memberId, work.workspaceId);
      maxConcurrent = Math.max(maxConcurrent, activeWorkIds.size);
      await new Promise<void>(resolve => { gates.set(work.id, resolve); });
      activeWorkIds.delete(work.id);
      return { summary: "Done", evidence: {} };
    },
  });
  try {
    f.engine.start();
    const aId = f.engine.command({ type: "teammate", action: "save", teammate: { name: "Analyst", duty: "Query TAPD metrics", enabled: true } }).teammates![0]!.id;
    const bId = f.engine.command({ type: "teammate", action: "save", teammate: { name: "Researcher", duty: "Summarize docs", enabled: true } }).teammates!.find(t => t.name === "Researcher")!.id;
    f.engine.command({ type: "teamChat", text: "Run both research tasks" });
    await until(() => activeWorkIds.size === 2);
    assert.equal(maxConcurrent, 2);
    assert.equal(startedWorkspaces.get(aId), teammateWorkspaceId(aId));
    assert.equal(startedWorkspaces.get(bId), teammateWorkspaceId(bId));
    for (const release of gates.values()) release();
    await until(() => f.engine.snapshot().work.every(w => w.status === "completed"));
  } finally {
    for (const release of gates.values()) release();
    await f.close();
  }
});

test("same teammate runs at most one task at a time even across different workspaces", async () => {
  const activeWorkIds = new Set<string>();
  let maxConcurrent = 0;
  const gates = new Map<string, () => void>();
  const f = fixture({
    context: () => ({ workspaces: [{ id: "p1", name: "P1" }, { id: "p2", name: "P2" }], sessions: [] }),
    conversation: async (input, hooks) => {
      const specialist = (input.teammates ?? []).find(t => t.name === "Backend Specialist")!;
      hooks.commit({
        reply: "Queued two tasks for Backend Specialist.",
        planOnly: false,
        work: [
          {
            key: "w1",
            title: "Fix API in P1",
            objective: "Fix P1 backend API",
            workspaceId: "p1",
            assigneeMemberId: specialist.id,
            priority: 60,
            dependsOn: [],
            steps: ["Fix"],
            acceptance: [{ id: "c1", description: "Fixed", kind: "review" }],
            deliverables: [],
          },
          {
            key: "w2",
            title: "Fix API in P2",
            objective: "Fix P2 backend API",
            workspaceId: "p2",
            assigneeMemberId: specialist.id,
            priority: 50,
            dependsOn: [],
            steps: ["Fix"],
            acceptance: [{ id: "c2", description: "Fixed", kind: "review" }],
            deliverables: [],
          },
        ],
        scheduleSuggestions: [],
      });
      hooks.publish("Assigned.", "completed", { id: "m-same-tm", at: Date.now() });
      return { completed: true };
    },
    execute: async (work, _settings, _signal, _usage, attach) => {
      attach(`s-${work.id}`);
      activeWorkIds.add(work.id);
      maxConcurrent = Math.max(maxConcurrent, activeWorkIds.size);
      await new Promise<void>(resolve => { gates.set(work.id, resolve); });
      activeWorkIds.delete(work.id);
      return { summary: "Done", evidence: {} };
    },
  });
  try {
    f.engine.start();
    const specId = f.engine.command({ type: "teammate", action: "save", teammate: { name: "Backend Specialist", duty: "Fix backend APIs", enabled: true } }).teammates![0]!.id;
    f.engine.command({ type: "teammate", action: "save", teammate: { name: "UI Designer", duty: "Design CSS icons", enabled: true } });
    f.engine.command({ type: "teamChat", text: "Fix both backend APIs" });
    await until(() => activeWorkIds.size === 1);
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(maxConcurrent, 1);
    assert.equal(f.engine.snapshot().work.filter(w => w.status === "executing").length, 1);
    assert.equal(f.engine.snapshot().work.filter(w => w.status === "queued").length, 1);
    const firstId = [...activeWorkIds][0]!;
    gates.get(firstId)?.();
    await until(() => gates.size === 2);
    assert.equal(maxConcurrent, 1);
    for (const release of gates.values()) release();
    await until(() => f.engine.snapshot().work.every(w => w.status === "completed"));
    assert.equal(f.engine.snapshot().work.every(w => w.assignee?.memberId === specId), true);
  } finally {
    for (const release of gates.values()) release();
    await f.close();
  }
});

test("different workspaces with different teammates run in parallel while same workspace stays serial", async () => {
  const activeWorkIds = new Set<string>();
  const activeWorkspaces = new Set<string>();
  let maxConcurrent = 0;
  let sameWorkspaceOverlap = false;
  const gates = new Map<string, () => void>();
  const f = fixture({
    context: () => ({ workspaces: [{ id: "p1", name: "P1" }, { id: "p2", name: "P2" }], sessions: [] }),
    conversation: async (input, hooks) => {
      const a = (input.teammates ?? []).find(t => t.name === "Dev A")!;
      const b = (input.teammates ?? []).find(t => t.name === "Dev B")!;
      const c = (input.teammates ?? []).find(t => t.name === "Dev C")!;
      hooks.commit({
        reply: "Dispatched.",
        planOnly: false,
        work: [
          {
            key: "p1-a",
            title: "Task on P1 by A",
            objective: "Work on P1",
            workspaceId: "p1",
            assigneeMemberId: a.id,
            priority: 60,
            dependsOn: [],
            steps: ["Step"],
            acceptance: [{ id: "c1", description: "Done", kind: "review" }],
            deliverables: [],
          },
          {
            key: "p1-b",
            title: "Second task on P1 by B",
            objective: "Also work on P1",
            workspaceId: "p1",
            assigneeMemberId: b.id,
            priority: 50,
            dependsOn: [],
            steps: ["Step"],
            acceptance: [{ id: "c2", description: "Done", kind: "review" }],
            deliverables: [],
          },
          {
            key: "p2-c",
            title: "Task on P2 by C",
            objective: "Work on P2",
            workspaceId: "p2",
            assigneeMemberId: c.id,
            priority: 60,
            dependsOn: [],
            steps: ["Step"],
            acceptance: [{ id: "c3", description: "Done", kind: "review" }],
            deliverables: [],
          },
        ],
        scheduleSuggestions: [],
      });
      hooks.publish("Started.", "completed", { id: "m-matrix", at: Date.now() });
      return { completed: true };
    },
    execute: async (work, _settings, _signal, _usage, attach) => {
      attach(`s-${work.id}`);
      if (activeWorkspaces.has(work.workspaceId)) sameWorkspaceOverlap = true;
      activeWorkspaces.add(work.workspaceId);
      activeWorkIds.add(work.id);
      maxConcurrent = Math.max(maxConcurrent, activeWorkIds.size);
      await new Promise<void>(resolve => { gates.set(work.id, resolve); });
      activeWorkIds.delete(work.id);
      activeWorkspaces.delete(work.workspaceId);
      return { summary: "Done", evidence: {} };
    },
  });
  try {
    f.engine.start();
    f.engine.command({ type: "teammate", action: "save", teammate: { name: "Dev A", duty: "P1 work", enabled: true } });
    f.engine.command({ type: "teammate", action: "save", teammate: { name: "Dev B", duty: "P1 second", enabled: true } });
    f.engine.command({ type: "teammate", action: "save", teammate: { name: "Dev C", duty: "P2 work", enabled: true } });
    f.engine.command({ type: "teamChat", text: "Run matrix" });
    await until(() => activeWorkIds.size === 2);
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(maxConcurrent, 2);
    assert.equal(sameWorkspaceOverlap, false);
    assert.deepEqual([...activeWorkspaces].sort(), ["p1", "p2"]);
    for (const release of [...gates.values()]) release();
    await until(() => gates.size === 3);
    assert.equal(sameWorkspaceOverlap, false);
    for (const release of [...gates.values()]) release();
    await until(() => f.engine.snapshot().work.every(w => w.status === "completed"));
  } finally {
    for (const release of gates.values()) release();
    await f.close();
  }
});

test("CoCo conversation can create a teammate via callback and immediately assign work to it", async () => {
  const executed: Array<{ workspaceId: string; memberId?: string }> = [];
  let createdId = "";
  let duplicateError = "";
  const f = fixture({
    conversation: async (_input, hooks) => {
      const created = hooks.teammate?.({
        name: "QA Specialist",
        duty: "Run integration tests and verify release checklists",
        presetAvatarId: "eagle",
        memory: "Always verify edge cases before approving.",
        agentPrompt: "   ",
      }) as { id: string; name: string; duty: string; enabled: boolean; presetAvatarId?: string };
      createdId = created.id;
      try {
        hooks.teammate?.({ name: "qa specialist", duty: "Duplicate name check" });
      } catch (error) {
        duplicateError = error instanceof Error ? error.message : String(error);
      }
      hooks.commit({
        reply: "Created QA Specialist and assigned the test run.",
        planOnly: false,
        work: [{
          key: "qa-run",
          title: "Run QA checklist",
          objective: "Verify release checklist in personal workspace",
          workspaceId: "coco-home",
          assigneeMemberId: created.id,
          assigneeReason: "Matches QA Specialist duties",
          priority: 50,
          dependsOn: [],
          steps: ["Run checks"],
          acceptance: [{ id: "c1", description: "Checks passed", kind: "review" }],
          deliverables: [],
        }],
        scheduleSuggestions: [],
      });
      hooks.publish("Created QA Specialist and assigned the work.", "completed", { id: "m-create-tm", at: Date.now() });
      return { completed: true };
    },
    execute: async (work, _settings, _signal, _usage, attach) => {
      executed.push({ workspaceId: work.workspaceId, memberId: work.assignee?.memberId });
      attach("s-qa");
      return { summary: "QA completed", evidence: {} };
    },
  });
  try {
    f.engine.start();
    f.engine.command({ type: "chat", text: "Create a QA specialist and run the checklist", workspaceId: "p1" });
    await until(() => f.engine.snapshot().work[0]?.status === "completed");
    assert.ok(createdId.startsWith("tm-"));
    assert.match(duplicateError, new RegExp(createdId));
    const saved = f.engine.snapshot().teammates?.find(m => m.id === createdId);
    assert.ok(saved);
    assert.equal(saved.name, "QA Specialist");
    assert.equal(saved.enabled, true);
    assert.equal(saved.presetAvatarId, "eagle");
    assert.equal(f.memories.get(createdId), "Always verify edge cases before approving.");
    assert.equal(f.agentPrompts.get(createdId), "DEFAULT TEAMMATE AGENT");
    assert.deepEqual(executed, [{ workspaceId: teammateWorkspaceId(createdId), memberId: createdId }]);
  } finally {
    await f.close();
  }
});

test("CoCo conversation teammate update respects execution lock and updates once idle", async () => {
  let releaseExec!: () => void;
  const execGate = new Promise<void>(resolve => { releaseExec = resolve; });
  let busyUpdateError = "";
  let updatedResult: { id: string; name: string; duty: string; dutyVersion: number; enabled: boolean } | undefined;
  let inspected: { id: string; memory: string; agentPromptCustomized: boolean } | undefined;
  const f = fixture({
    conversation: async (input, hooks) => {
      const target = (input.teammates ?? [])[0]!;
      if (input.request === "Try updating while busy") {
        try {
          hooks.teammate?.({ action: "update", id: target.id, duty: "Changed while running" });
        } catch (error) {
          busyUpdateError = error instanceof Error ? error.message : String(error);
        }
        hooks.publish("Cannot modify busy teammate.", "completed", { id: "m-busy-upd", at: Date.now() });
        return { completed: true };
      }
      inspected = hooks.teammate?.({ action: "get", id: target.id }) as typeof inspected;
      updatedResult = hooks.teammate?.({
        action: "update",
        id: target.id,
        name: "Release Guardian",
        duty: "Verify releases and changelogs",
        memory: "Double-check semver tags.",
        agentPrompt: "Custom guardian prompt.",
      }) as typeof updatedResult;
      hooks.publish("Updated teammate.", "completed", { id: "m-idle-upd", at: Date.now() });
      return { completed: true };
    },
    execute: async (_work, _settings, _signal, _usage, attach) => {
      attach("s-lock-upd");
      await execGate;
      return { summary: "Done", evidence: {} };
    },
  });
  try {
    f.engine.start();
    const saved = f.engine.command({
      type: "teammate",
      action: "save",
      teammate: { name: "Release Auditor", duty: "Verify release quality", enabled: true },
    });
    const memberId = saved.teammates![0]!.id;
    f.engine.repository.put("work", {
      id: "w-lock",
      goalId: "g-lock",
      title: "Run audit",
      objective: "Audit release",
      workspaceId: "p1",
      status: "queued",
      priority: 50,
      dependsOn: [],
      steps: ["Audit"],
      acceptance: [{ id: "c1", description: "Done", kind: "review" }],
      deliverables: [],
      scheduleIds: [],
      revision: 1,
      repairs: 0,
      fullPermissions: true,
      providerId: "",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      summary: "",
      timeline: [],
      assignee: { memberId, memberName: "Release Auditor", dutyVersion: 1, reason: "Fit", assignedAt: Date.now() },
    });
    f.engine.command({ type: "wake" });
    await until(() => f.engine.snapshot().work[0]?.status === "executing");

    f.engine.command({ type: "chat", text: "Try updating while busy", workspaceId: "p1" });
    await until(() => Boolean(busyUpdateError));
    assert.match(busyUpdateError, /executing a task/i);

    releaseExec();
    await until(() => f.engine.snapshot().work[0]?.status === "completed");

    f.engine.command({ type: "chat", text: "Update now that idle", workspaceId: "p1" });
    await until(() => Boolean(updatedResult));
    assert.equal(inspected?.id, memberId);
    assert.equal(inspected?.agentPromptCustomized, false);
    assert.equal(updatedResult?.name, "Release Guardian");
    assert.equal(updatedResult?.dutyVersion, 2);
    assert.equal(f.memories.get(memberId), "Double-check semver tags.");
    assert.equal(f.agentPrompts.get(memberId), "Custom guardian prompt.");
  } finally {
    releaseExec();
    await f.close();
  }
});

test("teammate providerId persists on save/clear and overrides mentionReply provider when set", async () => {
  const mentionCalls: Array<{ memberId: string; providerId: string }> = [];
  const f = fixture({
    mentionReply: async ({ teammate }, _signal, _usage, providerId) => {
      mentionCalls.push({ memberId: teammate.id, providerId });
      return `Reply from ${teammate.name}`;
    },
  });
  try {
    f.repository.setMeta("settings", {
      ...defaultSettings(),
      enabled: true,
      heartbeatMinutes: 240,
      providerId: "coco-main",
      fastProviderId: "coco-fast",
    });
    f.engine.start();
    const customId = f.engine.command({
      type: "teammate",
      action: "save",
      teammate: { name: "Architect", duty: "Review design", enabled: true, providerId: "specialist-model" },
    }).teammates!.find(m => m.name === "Architect")!.id;
    const defaultId = f.engine.command({
      type: "teammate",
      action: "save",
      teammate: { name: "Generalist", duty: "General tasks", enabled: true },
    }).teammates!.find(m => m.name === "Generalist")!.id;

    assert.equal(f.engine.snapshot().teammates!.find(m => m.id === customId)?.providerId, "specialist-model");
    assert.equal(f.engine.snapshot().teammates!.find(m => m.id === defaultId)?.providerId, undefined);

    f.engine.command({ type: "teamChat", text: "@Architect @Generalist status?", mentionIds: [customId, defaultId] });
    await until(() => mentionCalls.length === 2);

    const byMember = new Map(mentionCalls.map(call => [call.memberId, call.providerId]));
    assert.equal(byMember.get(customId), "specialist-model");
    assert.equal(byMember.get(defaultId), "coco-fast");

    f.engine.command({
      type: "teammate",
      action: "save",
      teammate: { id: customId, name: "Architect", duty: "Review design", enabled: true, providerId: null },
    });
    assert.equal(f.engine.snapshot().teammates!.find(m => m.id === customId)?.providerId, undefined);
  } finally {
    await f.close();
  }
});
