import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { CocoRepository } from "./repository.js";
import { CocoEngine, type CocoPorts } from "./engine.js";
import { defaultSettings } from "./validation.js";
import { CocoContextCapacityError } from "./contextErrors.js";
import { COCO_CAPTAIN_ID } from "./teammates.js";
import { needsAssignmentSelection } from "./assignTeammate.js";
import { COCO_HOME_WORKSPACE_ID, teammateWorkspaceId } from "../workspace/types.js";
import type { CocoSchedule, CocoScheduleRun, CocoToolApproval, CocoWork } from "./types.js";

const makePlan = (title = "Task A", key = "task-a", workspaceId = "p1") => ({
  reply: "Plan ready.",
  planOnly: false,
  work: [{
    key,
    title,
    objective: `Complete ${title}`,
    workspaceId,
    priority: 50,
    dependsOn: [] as string[],
    steps: ["Execute"],
    acceptance: [{ id: "c1", description: "Done", kind: "review" as const }],
    deliverables: [] as string[],
  }],
  scheduleSuggestions: [],
});

const pass = { action: "complete" as const, reason: "Verified" };

function createFixture(overrides: Partial<CocoPorts> = {}) {
  const db = new DatabaseSync(":memory:");
  const repository = new CocoRepository(db);
  repository.setMeta("settings", { ...defaultSettings(), enabled: true, heartbeatMinutes: 240 });
  let now = Date.UTC(2026, 11, 8, 9, 0, 0);
  const ports: CocoPorts = {
    context: () => ({ workspaces: [{ id: "p1", name: "Project 1", path: "/p1" }], sessions: [] }),
    model: async purpose => (purpose === "plan" ? makePlan() : pass),
    execute: async (_work, _settings, _signal, _usage, attach) => {
      attach("s-1");
      return { summary: "Done", evidence: {} };
    },
    ...overrides,
  };
  const engine = new CocoEngine(repository, ports, () => now);
  return {
    db,
    repository,
    engine,
    now: () => now,
    advance: (ms: number) => { now += ms; },
    async close() {
      engine.stop();
      await engine.settled();
      db.close();
    },
  };
}

async function until(predicate: () => boolean, label = "condition"): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  assert.ok(predicate(), `Timed out waiting for ${label}`);
}

test("P0-3: revising a work item parked on live ask_user preserves to_decide until answered and steers on resume", async () => {
  const steers: string[] = [];
  let answerReceived: string | null = null;
  let f!: ReturnType<typeof createFixture>;
  f = createFixture({
    conversation: async (input, hooks) => {
      if (input.request === "Start") {
        hooks.commit(makePlan("Parked task"));
      } else {
        const target = input.existingWork[0]!;
        hooks.commit({
          reply: "Revised.",
          planOnly: false,
          changes: [{ workId: target.id, action: "revise", objective: "Updated objective" }],
        });
      }
      hooks.publish("OK", "completed", { id: `m-${input.request}`, at: f.now() });
      return { completed: true };
    },
    execute: async (work, _settings, signal, _usage, attach) => {
      attach("s-parked");
      answerReceived = await f.engine.awaitWorkAnswer(
        work.id,
        "Which option?",
        { question: "Which option?", options: ["A", "B"], allowCustom: false },
        signal,
      );
      return { summary: `Done with ${answerReceived}`, evidence: {} };
    },
    followup: async (work, mode) => {
      steers.push(`${mode}:${work.objective}`);
    },
  });
  try {
    f.engine.start();
    f.engine.command({ type: "chat", text: "Start", workspaceId: "p1" });
    await until(() => f.engine.snapshot().work[0]?.status === "to_decide", "parked on ask_user");

    f.engine.command({ type: "chat", text: "Revise it", workspaceId: "p1" });
    await until(() => f.engine.snapshot().work[0]?.revision === 2, "revised while parked");

    const revised = f.engine.snapshot().work[0]!;
    assert.equal(revised.status, "to_decide");
    assert.equal(revised.decisionPrompt?.question, "Which option?");
    assert.ok(steers.some(entry => entry.includes("Updated objective")));

    f.engine.command({ type: "work", id: revised.id, action: "resume", answer: "A" });
    await until(() => f.engine.snapshot().work[0]?.status === "completed", "completed after answer");
    assert.equal(answerReceived, "A");
  } finally {
    await f.close();
  }
});

test("P0-4: execute ContextCapacityError requeues with backoff instead of stranding work in executing, and tick self-heals orphan executing", async () => {
  let attempts = 0;
  const f = createFixture({
    execute: async (_work, _settings, _signal, _usage, attach) => {
      attempts++;
      if (attempts === 1) throw new CocoContextCapacityError();
      attach("s-retry");
      return { summary: "Succeeded on retry", evidence: {} };
    },
  });
  try {
    f.engine.start();
    f.engine.command({ type: "chat", text: "Run big task", workspaceId: "p1" });
    await until(() => attempts === 1 && f.engine.snapshot().work[0]?.status === "queued", "requeued after context capacity error");

    const retryJob = f.repository.pending("job").find(j => (j as { kind: string }).kind === "execute") as { retryAt?: number } | undefined;
    assert.ok(retryJob && typeof retryJob.retryAt === "number", "execute retry job survives tick");

    f.advance(31_000);
    await f.engine.tick();
    await until(() => f.engine.snapshot().work[0]?.status === "completed", "completed after backoff");
    assert.equal(attempts, 2);

    const now = f.now();
    f.repository.put<CocoWork>("work", {
      id: "orphan-exec",
      goalId: "g-orphan",
      title: "Orphan executing",
      objective: "Recover me",
      workspaceId: "p1",
      status: "executing",
      priority: 50,
      dependsOn: [],
      steps: ["Run"],
      acceptance: [{ id: "c1", description: "Done", kind: "review" }],
      deliverables: [],
      scheduleIds: [],
      revision: 1,
      repairs: 0,
      fullPermissions: true,
      providerId: "",
      createdAt: now,
      updatedAt: now,
      summary: "Stuck",
      timeline: [],
    });
    await f.engine.tick();
    await until(() => f.repository.get<CocoWork>("work", "orphan-exec")?.status === "completed", "orphan executing self-healed");
  } finally {
    await f.close();
  }
});

test("P0-5: resuming downstream work after a cancelled dependency strips the broken dependency and executes", async () => {
  const executed: string[] = [];
  const f = createFixture({
    model: async purpose => {
      if (purpose !== "plan") return pass;
      return {
        reply: "Two-step DAG.",
        planOnly: false,
        work: [
          {
            key: "a",
            title: "Upstream A",
            objective: "Do A",
            workspaceId: "p1",
            priority: 60,
            dependsOn: [],
            steps: ["A"],
            acceptance: [{ id: "c1", description: "A done", kind: "review" }],
            deliverables: [],
          },
          {
            key: "b",
            title: "Downstream B",
            objective: "Do B after A",
            workspaceId: "p1",
            priority: 50,
            dependsOn: ["a"],
            steps: ["B"],
            acceptance: [{ id: "c2", description: "B done", kind: "review" }],
            deliverables: [],
          },
        ],
        scheduleSuggestions: [],
      };
    },
    execute: async (work, _settings, signal, _usage, attach) => {
      executed.push(work.title);
      attach(`s-${work.id}`);
      if (work.title === "Upstream A") {
        await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
      }
      return { summary: "Done", evidence: {} };
    },
  });
  try {
    f.engine.start();
    f.engine.command({ type: "chat", text: "Run A then B", workspaceId: "p1" });
    await until(() => f.engine.snapshot().work.find(w => w.title === "Upstream A")?.status === "executing", "A executing");
    const workA = f.engine.snapshot().work.find(w => w.title === "Upstream A")!;
    const workB = f.engine.snapshot().work.find(w => w.title === "Downstream B")!;

    f.engine.command({ type: "work", id: workA.id, action: "cancel" });
    await until(() => f.engine.snapshot().work.find(w => w.id === workB.id)?.status === "to_decide", "B waiting on decision");

    f.engine.command({ type: "work", id: workB.id, action: "resume", answer: "Proceed without A" });
    await until(() => f.engine.snapshot().work.find(w => w.id === workB.id)?.status === "completed", "B completes");
    assert.deepEqual(f.engine.snapshot().work.find(w => w.id === workB.id)?.dependsOn, []);
    assert.ok(executed.includes("Downstream B"));
  } finally {
    await f.close();
  }
});

test("P0-6: handover round-0 needs_user answer binds sessionId and sends the user prompt into the handed-over session", async () => {
  let verifyCalls = 0;
  const runs: Array<{ sessionId?: string | undefined; advancePrompt?: string | undefined }> = [];
  const f = createFixture({
    context: () => ({
      workspaces: [{ id: "p1", name: "Project 1", path: "/p1" }],
      sessions: [{ id: "handed-1", workspaceId: "p1", title: "Deploy", status: "idle", updatedAt: 1 }],
    }),
    model: async purpose => {
      if (purpose !== "verify") return pass;
      verifyCalls++;
      return verifyCalls === 1
        ? { action: "needs_user", question: "Deploy to staging or prod?", reason: "Target environment not specified" }
        : pass;
    },
    execute: async work => {
      runs.push({ sessionId: work.sessionId, advancePrompt: work.advancePrompt });
      return { summary: "Executed", evidence: {} };
    },
  });
  try {
    f.engine.start();
    assert.equal(f.engine.watchSession({ sessionId: "handed-1", workspaceId: "p1", title: "Deploy" }), true);
    await until(() => f.engine.snapshot().work[0]?.status === "to_decide", "round-0 verify asks user");

    const work = f.engine.snapshot().work[0]!;
    f.engine.command({ type: "work", id: work.id, action: "resume", answer: "Deploy to staging" });
    await until(() => f.engine.snapshot().work[0]?.status === "completed", "completed after user decision");

    assert.deepEqual(runs, [
      { sessionId: undefined, advancePrompt: undefined },
      { sessionId: "handed-1", advancePrompt: "Deploy to staging" },
    ]);
  } finally {
    await f.close();
  }
});

test("P1-7: followup waits for assign before executing and followup failure does not clobber a running execution", async () => {
  let releaseAssign!: () => void;
  const assignGate = new Promise<void>(resolve => { releaseAssign = resolve; });
  let releaseExec!: () => void;
  const execGate = new Promise<void>(resolve => { releaseExec = resolve; });
  let followupCalls = 0;
  let assignFinished = false;
  let f!: ReturnType<typeof createFixture>;

  f = createFixture({
    conversation: async (input, hooks) => {
      const target = input.existingWork[0]!;
      hooks.commit({
        reply: "Steered.",
        planOnly: false,
        changes: [{ workId: target.id, action: "steer", message: "Use strict mode" }],
      });
      hooks.publish("Steered.", "completed", { id: "m-steer", at: f.now() });
      return { completed: true };
    },
    assign: async ({ teammates }) => {
      await assignGate;
      assignFinished = true;
      const member = teammates[0]!;
      return { memberId: member.id, memberName: member.name, dutyVersion: member.dutyVersion, reason: "Fit", assignedAt: f.now() };
    },
    execute: async (_work, _settings, _signal, _usage, attach) => {
      attach("s-existing");
      await execGate;
      return { summary: "Done", evidence: {} };
    },
    followup: async () => {
      followupCalls++;
      assert.equal(assignFinished, true, "followup must not run while execute is still in assign");
      throw new Error("Simulated transient followup error");
    },
  });
  try {
    f.engine.start();
    f.engine.command({ type: "teammate", action: "save", teammate: { name: "Builder", duty: "Build", enabled: true } });
    const now = f.now();
    f.repository.put<CocoWork>("work", {
      id: "w-reuse",
      goalId: "g-reuse",
      title: "Reuse session work",
      objective: "Continue work",
      workspaceId: "p1",
      sessionId: "s-existing",
      status: "queued",
      priority: 50,
      dependsOn: [],
      steps: ["Work"],
      acceptance: [{ id: "c1", description: "Done", kind: "review" }],
      deliverables: [],
      scheduleIds: [],
      revision: 1,
      repairs: 0,
      fullPermissions: true,
      providerId: "",
      createdAt: now,
      updatedAt: now,
      summary: "Queued",
      timeline: [],
    });
    void f.engine.tick();
    await until(() => f.repository.pending("job").some(j => (j as { kind: string; status: string }).kind === "execute" && (j as { status: string }).status === "running"), "execute entered assign");
    f.engine.command({ type: "chat", text: "Steer it", workspaceId: "p1" });
    await until(() => f.repository.pending("job").some(j => (j as { kind: string }).kind === "followup"), "followup queued");
    assert.equal(followupCalls, 0);

    releaseAssign();
    await until(() => followupCalls === 1, "followup ran after execution started");
    assert.equal(f.repository.get<CocoWork>("work", "w-reuse")?.status, "executing", "followup error must not corrupt executing work to to_decide");

    releaseExec();
    await until(() => f.repository.get<CocoWork>("work", "w-reuse")?.status === "completed", "work finishes and verifies");
  } finally {
    releaseAssign();
    releaseExec();
    await f.close();
  }
});

test("P1-9 & P1-10: noteSessionsChanged wakes queued automated work and paused budgetHold resumes cleanly", async () => {
  let userSessionStatus = "running";
  const f = createFixture({
    context: () => ({
      workspaces: [{ id: "p1", name: "Project 1", path: "/p1" }],
      sessions: [{ id: "u1", workspaceId: "p1", title: "User turn", status: userSessionStatus, updatedAt: 1 }],
    }),
  });
  try {
    f.engine.start();
    const now = f.now();
    f.repository.put<CocoSchedule>("schedule", {
      id: "sched-1",
      name: "Auto check",
      objective: "Check repo",
      mode: "fixed",
      scope: { all: true, workspaceIds: [], excludedWorkspaceIds: [] },
      enabled: true,
      confirmed: true,
      cadence: { kind: "hour", minute: 0 },
      fullPermissions: true,
      providerId: "",
      acceptance: [],
      nextRunAt: now + 3_600_000,
      createdAt: now,
    });
    f.repository.put<CocoWork>("work", {
      id: "w-auto",
      goalId: "sched-1",
      title: "Scheduled job",
      objective: "Run check",
      workspaceId: "p1",
      status: "queued",
      priority: 50,
      dependsOn: [],
      steps: ["Check"],
      acceptance: [{ id: "c1", description: "Done", kind: "review" }],
      deliverables: [],
      scheduleIds: ["sched-1"],
      revision: 1,
      repairs: 0,
      fullPermissions: true,
      providerId: "",
      createdAt: now,
      updatedAt: now,
      summary: "Queued",
      timeline: [],
    });
    await f.engine.tick();
    assert.equal(f.repository.get<CocoWork>("work", "w-auto")?.status, "queued");

    userSessionStatus = "idle";
    f.engine.noteSessionsChanged("idle");
    await until(() => f.repository.get<CocoWork>("work", "w-auto")?.status === "completed", "automated work woke immediately");

    f.repository.put<CocoWork>("work", {
      id: "w-hold",
      goalId: "g-hold",
      title: "Held work",
      objective: "Finish held work",
      workspaceId: "p1",
      status: "waiting",
      budgetHold: true,
      priority: 50,
      dependsOn: [],
      steps: ["Work"],
      acceptance: [{ id: "c1", description: "Done", kind: "review" }],
      deliverables: [],
      scheduleIds: [],
      revision: 1,
      repairs: 0,
      fullPermissions: true,
      providerId: "",
      createdAt: now,
      updatedAt: now,
      summary: "Paused while held",
      timeline: [],
    });
    f.engine.command({ type: "work", id: "w-hold", action: "resume" });
    await until(() => f.repository.get<CocoWork>("work", "w-hold")?.status === "completed", "resumed budgetHold work completes");
    assert.equal(f.repository.get<CocoWork>("work", "w-hold")?.budgetHold, false);
  } finally {
    await f.close();
  }
});

test("P1-11: merging non-planOnly submission promotes existing draft and expires stale pending tool approvals on to_decide revision bump", async () => {
  let step = 0;
  let f!: ReturnType<typeof createFixture>;
  f = createFixture({
    conversation: async (_input, hooks) => {
      step++;
      if (step === 1) {
        hooks.commit({ ...makePlan("Draftable task", "k1"), planOnly: true });
      } else if (step === 2) {
        hooks.commit({ ...makePlan("Draftable task", "k1"), planOnly: false });
      } else {
        hooks.commit({
          ...makePlan("Approval task", "k2"),
          work: [{
            key: "k2",
            title: "Approval task",
            objective: "Extra requirement",
            workspaceId: "p1",
            executionSessionId: "s-approval",
            sessionStrategy: "continue",
            priority: 50,
            dependsOn: [],
            steps: ["Step 2"],
            acceptance: [{ id: "c2", description: "Done", kind: "review" }],
            deliverables: [],
          }],
        });
      }
      hooks.publish("Saved.", "completed", { id: `m-${step}`, at: f.now() });
      return { completed: true };
    },
    context: () => ({
      workspaces: [{ id: "p1", name: "Project 1", path: "/p1" }],
      sessions: [{ id: "s-approval", workspaceId: "p1", title: "Approval", status: "idle", updatedAt: 1 }],
    }),
  });
  try {
    f.engine.start();
    f.engine.command({ type: "chat", text: "Draft it", workspaceId: "p1", planOnly: true });
    await until(() => f.engine.snapshot().work.some(w => w.title === "Draftable task" && w.status === "draft"), "draft saved");

    f.engine.command({ type: "chat", text: "Now run it", workspaceId: "p1", planOnly: false });
    await until(() => f.engine.snapshot().work.some(w => w.title === "Draftable task" && w.status === "completed"), "draft promoted and completed");

    const now = f.now();
    f.repository.put<CocoWork>("work", {
      id: "w-appr",
      goalId: "g-appr",
      title: "Approval task",
      objective: "Initial objective",
      workspaceId: "p1",
      sessionId: "s-approval",
      status: "to_decide",
      priority: 50,
      dependsOn: [],
      steps: ["Step 1"],
      acceptance: [{ id: "c1", description: "Done", kind: "review" }],
      deliverables: [],
      scheduleIds: [],
      revision: 1,
      repairs: 0,
      fullPermissions: true,
      providerId: "",
      createdAt: now,
      updatedAt: now,
      summary: "Waiting approval",
      decision: "Approve tool",
      timeline: [],
    });
    f.repository.put<CocoToolApproval>("toolApproval", {
      id: "appr-1",
      workId: "w-appr",
      revision: 1,
      scope: "s",
      toolName: "run_shell",
      arguments: { command: "rm -rf tmp" },
      reason: "Risk",
      at: now,
      status: "pending",
    });

    f.engine.command({ type: "chat", text: "Add extra requirement", workspaceId: "p1" });
    await until(() => f.repository.get<CocoWork>("work", "w-appr")?.revision === 2, "to_decide merged");
    assert.equal(f.repository.get<CocoToolApproval>("toolApproval", "appr-1")?.status, "denied");
  } finally {
    await f.close();
  }
});

test("P1-13: peerInbound async work propagates peerOrigin to autonomous wake and delivers completion reply back to requesting peer", async () => {
  const sentToPeers: Array<{ peer: string; text: string; hop?: number | undefined; inReplyTo?: string | undefined; targetRole?: string | undefined }> = [];
  let seenTargets: unknown[] = [];
  let f!: ReturnType<typeof createFixture>;
  f = createFixture({
    network: {
      enabled: () => true,
      self: () => ({ deviceId: "dev-self", name: "LocalMac", shortId: "SELF1" }),
      peers: () => [{ shortId: "PEER1", name: "RemoteBox", online: true, restricted: false }],
      send: async (peer, _kind, text, meta) => {
        sentToPeers.push({ peer, text, hop: meta?.hop, inReplyTo: meta?.inReplyTo, targetRole: meta?.targetRole });
        return { ok: true, shortId: "PEER1", peerName: "RemoteBox", messageId: "out-1" };
      },
    },
    conversation: async (input, hooks) => {
      if (input.peerInbound) {
        hooks.commit(makePlan("Peer requested audit"));
        hooks.publish("Started the audit locally.", "completed", { id: "m-peer-in", at: f.now() });
        return { completed: true };
      }
      if (input.autonomous) {
        seenTargets = input.autonomous.peerReplyTargets ?? [];
        assert.match(input.autonomous.briefing, /@RemoteBox\(PEER1\)/);
        hooks.publish("@RemoteBox(PEER1) Audit finished cleanly.", "completed", { id: "m-auto-reply", at: f.now() });
        return { completed: true };
      }
      return { completed: true };
    },
  });
  try {
    f.engine.start();
    f.engine.command({
      type: "peerInbound",
      shortId: "PEER1",
      fromName: "RemoteBox",
      senderRole: "coco",
      targetRole: "coco",
      kind: "task",
      hop: 0,
      text: "Run an audit",
      convId: "conv-1",
      messageId: "in-msg-1",
    });
    await until(() => f.engine.snapshot().work[0]?.status === "completed", "peer work completed");
    assert.equal(f.engine.snapshot().work[0]?.peerOrigin?.shortId, "PEER1");

    f.advance(3_500);
    await f.engine.tick();
    await until(() => sentToPeers.length === 1, "autonomous wake reported completion back to peer");
    assert.equal(seenTargets.length, 1);
    assert.equal(sentToPeers[0]?.peer, "PEER1");
    assert.equal(sentToPeers[0]?.hop, 1);
    assert.equal(sentToPeers[0]?.inReplyTo, "in-msg-1");
    assert.equal(sentToPeers[0]?.targetRole, "coco");
  } finally {
    await f.close();
  }
});

test("P2-14 & P2-19: deleting teammate cleans waiting works, reassigns ghost teammates, and rosterSignature prevents repeated captain assign calls", async () => {
  let assignCalls = 0;
  let f!: ReturnType<typeof createFixture>;
  f = createFixture({
    assign: async () => {
      assignCalls++;
      return { memberId: COCO_CAPTAIN_ID, memberName: "CoCo", dutyVersion: 1, reason: "Captain handles", assignedAt: f.now() };
    },
  });
  try {
    f.engine.start();
    const saved = f.engine.command({
      type: "teammate",
      action: "save",
      teammate: { name: "TempBot", duty: "Temporary tasks", enabled: true },
    });
    const memberId = saved.teammates![0]!.id;
    const now = f.now();
    f.repository.put<CocoWork>("work", {
      id: "w-waiting-tm",
      goalId: "g1",
      title: "Paused global work",
      objective: "Do work",
      workspaceId: teammateWorkspaceId(memberId),
      sessionId: "s-old-tm",
      assignee: { memberId, memberName: "TempBot", dutyVersion: 1, reason: "Fit", assignedAt: now },
      status: "waiting",
      priority: 50,
      dependsOn: [],
      steps: ["Step"],
      acceptance: [{ id: "c1", description: "Done", kind: "review" }],
      deliverables: [],
      scheduleIds: [],
      revision: 1,
      repairs: 0,
      fullPermissions: true,
      providerId: "",
      createdAt: now,
      updatedAt: now,
      summary: "Paused",
      timeline: [],
    });

    f.engine.command({ type: "teammate", action: "delete", id: memberId });
    const cleaned = f.repository.get<CocoWork>("work", "w-waiting-tm")!;
    assert.equal(cleaned.assignee, undefined);
    assert.equal(cleaned.workspaceId, COCO_HOME_WORKSPACE_ID);
    assert.equal(cleaned.sessionId, undefined);

    assert.equal(
      needsAssignmentSelection(
        {
          assignee: { memberId: "tm-deleted", memberName: "Ghost", dutyVersion: 1, reason: "Old", assignedAt: 1 },
          repairs: 1,
          sessionId: "s-1",
        },
        [],
        new Set(),
      ),
      true,
    );

    const mate = f.engine.command({
      type: "teammate",
      action: "save",
      teammate: { name: "Frontend", duty: "CSS and styling", enabled: true },
    }).teammates![0]!;
    f.repository.put<CocoWork>("work", {
      id: "w-cap",
      goalId: "g2",
      title: "Database vacuum",
      objective: "Vacuum sqlite",
      workspaceId: "p1",
      status: "queued",
      priority: 50,
      dependsOn: [],
      steps: ["Run"],
      acceptance: [{ id: "c1", description: "Done", kind: "review" }],
      deliverables: [],
      scheduleIds: [],
      revision: 1,
      repairs: 0,
      fullPermissions: true,
      providerId: "",
      createdAt: now,
      updatedAt: now,
      summary: "Queued",
      timeline: [],
    });
    await f.engine.tick();
    await until(() => f.repository.get<CocoWork>("work", "w-cap")?.status === "completed", "captain work completed");
    assert.equal(assignCalls, 1);

    const completed = f.repository.get<CocoWork>("work", "w-cap")!;
    assert.equal(
      needsAssignmentSelection({ assignee: completed.assignee, repairs: 0 }, [mate], new Set()),
      false,
      "same roster signature does not re-call assign model",
    );
    assert.equal(
      needsAssignmentSelection({ assignee: completed.assignee, repairs: 0 }, [{ ...mate, dutyVersion: 2 }], new Set()),
      true,
      "updated teammate duty triggers re-evaluation",
    );
  } finally {
    await f.close();
  }
});

test("P2-15: multiple distinct coco_work plan calls in one Chat turn queue both planning requests", async () => {
  const plannedObjectives: string[] = [];
  const requestIds: string[] = [];
  let f!: ReturnType<typeof createFixture>;
  f = createFixture({
    conversation: async (_input, hooks) => {
      const r1 = hooks.plan({ action: "plan", objective: "Build feature Alpha", workspaceId: "p1" });
      const r2 = hooks.plan({ action: "plan", objective: "Build feature Beta", workspaceId: "p1" });
      const r2Dup = hooks.plan({ action: "plan", objective: "Build feature Beta", workspaceId: "p1" });
      requestIds.push(r1.requestId, r2.requestId, r2Dup.requestId);
      hooks.publish("Queued both.", "completed", { id: "m-two-plans", at: f.now() });
      return { completed: true };
    },
    model: async (purpose, input) => {
      if (purpose === "plan") {
        const req = (input as { request?: string }).request ?? "";
        plannedObjectives.push(req);
        return makePlan(req, `key-${plannedObjectives.length}`);
      }
      return pass;
    },
  });
  try {
    f.engine.start();
    f.engine.command({ type: "chat", text: "Plan Alpha and Beta", workspaceId: "p1" });
    await until(() => f.engine.snapshot().work.filter(w => w.status === "completed").length === 2, "both planned works completed");
    assert.notEqual(requestIds[0], requestIds[1]);
    assert.equal(requestIds[1], requestIds[2], "exact duplicate plan call still deduplicates");
    assert.deepEqual(plannedObjectives.sort(), ["Build feature Alpha", "Build feature Beta"]);
  } finally {
    await f.close();
  }
});

test("P2-16 & P2-17: empty-scope schedules skip model, disabling schedule finalizes retrying run, and editing schedule pauses active work cleanly", async () => {
  let planModelCalls = 0;
  let releaseExec!: () => void;
  const execGate = new Promise<void>(resolve => { releaseExec = resolve; });
  const f = createFixture({
    model: async purpose => {
      if (purpose === "plan") planModelCalls++;
      return purpose === "plan" ? makePlan("Sched work") : pass;
    },
    execute: async (_work, _settings, signal, _usage, attach) => {
      attach("s-sched");
      await Promise.race([
        execGate,
        new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true })),
      ]);
      signal.throwIfAborted();
      return { summary: "Done", evidence: {} };
    },
  });
  try {
    const now = f.now();
    f.repository.put<CocoSchedule>("schedule", {
      id: "sched-empty",
      name: "Missing project",
      objective: "Inspect missing project",
      mode: "fixed",
      scope: { all: false, workspaceIds: ["deleted-ws"], excludedWorkspaceIds: [] },
      enabled: true,
      confirmed: true,
      cadence: { kind: "hour", minute: 0 },
      fullPermissions: true,
      providerId: "",
      acceptance: [],
      nextRunAt: now - 1000,
      createdAt: now - 5000,
    });
    f.repository.put<CocoSchedule>("schedule", {
      id: "sched-live",
      name: "Live schedule",
      objective: "Run live",
      mode: "fixed",
      scope: { all: true, workspaceIds: [], excludedWorkspaceIds: [] },
      enabled: true,
      confirmed: true,
      cadence: { kind: "hour", minute: 0 },
      fullPermissions: true,
      providerId: "",
      acceptance: [],
      nextRunAt: now + 3_600_000,
      createdAt: now - 5000,
    });
    f.repository.put<CocoScheduleRun>("scheduleRun", {
      id: "retry-job-1",
      scheduleId: "sched-live",
      scheduleName: "Live schedule",
      startedAt: now - 2000,
      status: "retrying",
      attempts: 1,
      retryAt: now + 60_000,
      workIds: [],
    });
    f.repository.put("job", {
      id: "retry-job-1",
      kind: "inspect",
      status: "queued",
      at: now - 2000,
      priority: 20,
      scheduleId: "sched-live",
      retries: 1,
      retryAt: now + 60_000,
    });

    f.engine.start();
    await f.engine.tick();
    assert.equal(planModelCalls, 0, "empty-scope schedule must not call plan model");
    assert.ok((f.repository.get<CocoSchedule>("schedule", "sched-empty")?.nextRunAt ?? 0) > now);

    f.repository.put<CocoWork>("work", {
      id: "w-sched-exec",
      goalId: "sched-live",
      title: "Running schedule work",
      objective: "Run",
      workspaceId: "p1",
      status: "queued",
      priority: 50,
      dependsOn: [],
      steps: ["Run"],
      acceptance: [{ id: "c1", description: "Done", kind: "review" }],
      deliverables: [],
      scheduleIds: ["sched-live"],
      revision: 1,
      repairs: 0,
      fullPermissions: true,
      providerId: "",
      createdAt: now,
      updatedAt: now,
      summary: "Queued",
      timeline: [],
    });
    void f.engine.tick();
    await until(() => f.repository.get<CocoWork>("work", "w-sched-exec")?.status === "executing", "schedule work executing");

    assert.throws(
      () => f.engine.command({ type: "schedule", action: "toggle", id: "sched-live" }),
      /Stop running tasks/,
    );
    f.engine.command({ type: "schedule", action: "toggle", id: "sched-live", stopRunning: true });
    await f.engine.settled();

    const pausedWork = f.repository.get<CocoWork>("work", "w-sched-exec")!;
    assert.equal(pausedWork.status, "waiting");
    assert.doesNotMatch(pausedWork.summary, /This operation was aborted/i);
    assert.equal(f.repository.get<CocoScheduleRun>("scheduleRun", "retry-job-1")?.status, "failed");
  } finally {
    releaseExec();
    await f.close();
  }
});

test("P2-19: teamChat preempts running greet and parked ask_user restart preserves advanceOnAnswer", async () => {
  let greetAborted = false;
  let chatRan = false;
  let f!: ReturnType<typeof createFixture>;
  f = createFixture({
    conversation: async (input, hooks, signal) => {
      if (input.wake) {
        await new Promise<void>(resolve => {
          signal.addEventListener("abort", () => { greetAborted = true; resolve(); }, { once: true });
        });
        return { completed: false };
      }
      chatRan = true;
      hooks.publish("Heard you.", "completed", { id: "m-team", at: f.now() });
      return { completed: true };
    },
  });
  try {
    f.engine.start();
    f.engine.command({ type: "wake" });
    await until(() => f.engine.snapshot().chatJob?.kind === "greet", "greet running");

    f.engine.command({ type: "teamChat", text: "Need a status update", mentionIds: [] });
    await until(() => greetAborted && chatRan, "teamChat aborted greet and ran chat");

    const now = f.now();
    f.repository.put<CocoWork>("work", {
      id: "w-parked-restart",
      goalId: "g-pr",
      title: "Parked ask",
      objective: "Initial objective",
      workspaceId: "p1",
      sessionId: "s-pr",
      status: "executing",
      priority: 50,
      dependsOn: [],
      steps: ["Step"],
      acceptance: [{ id: "c1", description: "Done", kind: "review" }],
      deliverables: [],
      scheduleIds: [],
      revision: 1,
      repairs: 0,
      fullPermissions: true,
      providerId: "",
      createdAt: now,
      updatedAt: now,
      summary: "Executing",
      timeline: [],
    });
    const ac = new AbortController();
    const waitPromise = f.engine.awaitWorkAnswer("w-parked-restart", "Choose one", { question: "Choose one", options: ["X", "Y"], allowCustom: false }, ac.signal);
    assert.equal(f.repository.get<CocoWork>("work", "w-parked-restart")?.advanceOnAnswer, true);
    ac.abort();
    await waitPromise;

    f.engine.command({ type: "work", id: "w-parked-restart", action: "resume", answer: "X" });
    const afterResume = f.repository.get<CocoWork>("work", "w-parked-restart")!;
    assert.equal(afterResume.revision, 1, "restart answer sends advancePrompt without bumping revision");
  } finally {
    await f.close();
  }
});

test("Audit P0-1: pausing or cancelling to_decide work clears toolApproval and advanceOnAnswer without deadlock", async () => {
  const f = createFixture();
  try {
    f.engine.start();
    const now = f.now();

    f.repository.put<CocoWork>("work", {
      id: "w-appr-pause",
      goalId: "g-ap",
      title: "Approval pause test",
      objective: "Run tool",
      workspaceId: "p1",
      status: "to_decide",
      priority: 50,
      dependsOn: [],
      steps: ["Run"],
      acceptance: [{ id: "c1", description: "Done", kind: "review" }],
      deliverables: [],
      scheduleIds: [],
      revision: 1,
      repairs: 0,
      fullPermissions: true,
      providerId: "",
      createdAt: now,
      updatedAt: now,
      summary: "Approval required",
      decision: "Approval required",
      timeline: [],
    });
    f.repository.put<CocoToolApproval>("toolApproval", {
      id: "appr-pause-1",
      workId: "w-appr-pause",
      revision: 1,
      scope: "s1",
      toolName: "run_shell",
      arguments: { command: "rm -rf tmp" },
      reason: "Risk",
      at: now,
      status: "pending",
    });

    f.engine.command({ type: "work", id: "w-appr-pause", action: "pause" });
    assert.equal(f.repository.get<CocoWork>("work", "w-appr-pause")?.status, "waiting");
    assert.equal(f.repository.get<CocoToolApproval>("toolApproval", "appr-pause-1")?.status, "denied");
    assert.equal(f.engine.snapshot().toolApprovals?.some(a => a.id === "appr-pause-1"), false);

    f.engine.command({ type: "work", id: "w-appr-pause", action: "resume" });
    await until(() => f.repository.get<CocoWork>("work", "w-appr-pause")?.status === "completed", "resumed approval-paused work completes");

    f.repository.put<CocoWork>("work", {
      id: "w-appr-cancel",
      goalId: "g-ac",
      title: "Approval cancel test",
      objective: "Run tool",
      workspaceId: "p1",
      status: "queued",
      priority: 50,
      dependsOn: [],
      steps: ["Run"],
      acceptance: [{ id: "c1", description: "Done", kind: "review" }],
      deliverables: [],
      scheduleIds: [],
      revision: 1,
      repairs: 0,
      fullPermissions: true,
      providerId: "",
      createdAt: now,
      updatedAt: now,
      summary: "Queued",
      timeline: [],
    });
    f.repository.put<CocoToolApproval>("toolApproval", {
      id: "appr-cancel-approved",
      workId: "w-appr-cancel",
      revision: 1,
      scope: "s1",
      toolName: "run_shell",
      arguments: { command: "echo ok" },
      reason: "Risk",
      at: now,
      status: "approved",
    });
    f.engine.command({ type: "work", id: "w-appr-cancel", action: "cancel" });
    assert.equal(f.repository.get<CocoToolApproval>("toolApproval", "appr-cancel-approved")?.status, "denied");
    assert.equal(f.engine.snapshot().toolApprovals?.some(a => a.id === "appr-cancel-approved"), false);

    f.repository.put<CocoWork>("work", {
      id: "w-adv-pause",
      goalId: "g-adv",
      title: "AdvanceOnAnswer pause test",
      objective: "Continue task",
      workspaceId: "p1",
      sessionId: "s-adv",
      status: "to_decide",
      advanceOnAnswer: true,
      priority: 50,
      dependsOn: [],
      steps: ["Run"],
      acceptance: [{ id: "c1", description: "Done", kind: "review" }],
      deliverables: [],
      scheduleIds: [],
      revision: 1,
      repairs: 0,
      fullPermissions: true,
      providerId: "",
      createdAt: now,
      updatedAt: now,
      summary: "Need choice",
      decision: "Need choice",
      decisionPrompt: { question: "Pick one", options: ["A", "B"], allowCustom: true },
      timeline: [],
    });
    f.engine.command({ type: "work", id: "w-adv-pause", action: "pause" });
    assert.equal(f.repository.get<CocoWork>("work", "w-adv-pause")?.status, "waiting");
    assert.equal(f.repository.get<CocoWork>("work", "w-adv-pause")?.advanceOnAnswer, false);

    f.engine.command({ type: "work", id: "w-adv-pause", action: "resume" });
    await until(() => f.repository.get<CocoWork>("work", "w-adv-pause")?.status === "completed", "resumed advanceOnAnswer-paused work completes");
  } finally {
    await f.close();
  }
});

test("Audit P0-4: decision ContextCapacityError rejects immediately without retry deadlock, and non-decision contextRetries cap cleanly", async () => {
  let decideCalls = 0;
  let verifyCalls = 0;
  let f!: ReturnType<typeof createFixture>;
  f = createFixture({
    decide: async () => {
      decideCalls++;
      throw new CocoContextCapacityError("maximum context length exceeded");
    },
    model: async (purpose, input) => {
      if (purpose === "plan") return makePlan("Cap test");
      const targetId = (input as { work?: { id?: string } })?.work?.id;
      if (targetId === "w-ver-cap") {
        verifyCalls++;
        throw new CocoContextCapacityError("maximum context length exceeded");
      }
      return pass;
    },
  });
  try {
    f.engine.start();
    const now = f.now();
    f.repository.put<CocoWork>("work", {
      id: "w-dec-cap",
      goalId: "g-dc",
      title: "Decision cap",
      objective: "Ask decision",
      workspaceId: "p1",
      status: "executing",
      priority: 50,
      dependsOn: [],
      steps: ["Run"],
      acceptance: [{ id: "c1", description: "Done", kind: "review" }],
      deliverables: [],
      scheduleIds: [],
      revision: 1,
      repairs: 0,
      fullPermissions: true,
      providerId: "",
      createdAt: now,
      updatedAt: now,
      summary: "Executing",
      timeline: [],
    });
    await assert.rejects(
      f.engine.ask("w-dec-cap", { question: "Proceed?" }, new AbortController().signal),
      /maximum context length exceeded/,
    );
    assert.equal(decideCalls, 1);
    assert.equal(f.repository.pending("job").some(j => (j as { kind: string }).kind === "decision"), false);
    await until(() => f.repository.get<CocoWork>("work", "w-dec-cap")?.status === "completed", "first work settles");

    f.repository.put<CocoWork>("work", {
      id: "w-ver-cap",
      goalId: "g-vc",
      title: "Verify cap",
      objective: "Verify bounded retries",
      workspaceId: "p1",
      status: "verifying",
      priority: 50,
      dependsOn: [],
      steps: ["Run"],
      acceptance: [{ id: "c1", description: "Done", kind: "review" }],
      deliverables: [],
      scheduleIds: [],
      revision: 1,
      repairs: 0,
      fullPermissions: true,
      providerId: "",
      createdAt: now,
      updatedAt: now,
      summary: "Verifying",
      timeline: [],
    });
    await f.engine.tick();
    for (let i = 1; i <= 5; i++) {
      await until(
        () => verifyCalls === i && !f.engine.snapshot().activeJob && f.repository.pending<{ workId?: string; contextRetries?: number }>("job").some(j => j.workId === "w-ver-cap" && j.contextRetries === i),
        `verify retry ${i} scheduled`,
      );
      assert.equal(f.repository.get<CocoWork>("work", "w-ver-cap")?.status, "verifying");
      f.advance(900_000);
      await f.engine.tick();
    }
    await until(() => f.repository.get<CocoWork>("work", "w-ver-cap")?.status === "to_decide", "verify stops retrying after cap");
    assert.equal(verifyCalls, 6);
    assert.match(f.repository.get<CocoWork>("work", "w-ver-cap")?.decision ?? "", /Context limit retry limit reached/);
    assert.equal(f.repository.pending("job").some(j => (j as { workId?: string }).workId === "w-ver-cap"), false);
  } finally {
    await f.close();
  }
});

test("Upper-layer guard: disabling CoCo or excluding active projects requires stopRunning, stops executing/parked/verifying cleanly without abort clobber, and prevents queued starts during settle", async () => {
  let queuedStarted = false;
  let releaseExec!: () => void;
  const execGate = new Promise<void>(resolve => { releaseExec = resolve; });
  let releaseVerify!: () => void;
  const verifyGate = new Promise<void>(resolve => { releaseVerify = resolve; });
  let f!: ReturnType<typeof createFixture>;
  f = createFixture({
    context: () => ({
      workspaces: [
        { id: "p1", name: "P1", path: "/p1" },
        { id: "p2", name: "P2", path: "/p2" },
        { id: "p3", name: "P3", path: "/p3" },
      ],
      sessions: [],
    }),
    model: async (purpose, _input, signal) => {
      if (purpose === "verify") {
        await Promise.race([
          verifyGate,
          new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true })),
        ]);
        signal.throwIfAborted();
        return pass;
      }
      return makePlan();
    },
    execute: async (work, _settings, signal, _usage, attach) => {
      attach(`s-${work.id}`);
      if (work.id === "w-queued-next") {
        queuedStarted = true;
        return { summary: "Should not start", evidence: {} };
      }
      if (work.id === "w-parked") {
        await f.engine.awaitWorkAnswer(
          work.id,
          "Need choice?",
          { question: "Need choice?", options: ["A", "B"], allowCustom: false },
          signal,
        );
        signal.throwIfAborted();
        return { summary: "Answered", evidence: {} };
      }
      await Promise.race([
        execGate,
        new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true })),
      ]);
      signal.throwIfAborted();
      return { summary: "Done", evidence: {} };
    },
  });
  try {
    f.engine.start();
    const now = f.now();
    const mkWork = (id: string, workspaceId: string, status: CocoWork["status"]): CocoWork => ({
      id,
      goalId: `g-${id}`,
      title: id,
      objective: `Run ${id}`,
      workspaceId,
      status,
      priority: 50,
      dependsOn: [],
      steps: ["Run"],
      acceptance: [{ id: "c1", description: "Done", kind: "review" }],
      deliverables: [],
      scheduleIds: [],
      revision: 1,
      repairs: 0,
      fullPermissions: true,
      providerId: "",
      createdAt: now,
      updatedAt: now,
      summary: status,
      timeline: [],
    });
    f.repository.put("work", mkWork("w-exec", "p1", "queued"));
    f.repository.put("work", mkWork("w-queued-next", "p1", "queued"));
    f.repository.put("work", mkWork("w-parked", "p2", "queued"));
    f.repository.put("work", mkWork("w-ver", "p3", "verifying"));
    void f.engine.tick();
    await until(
      () =>
        f.repository.get<CocoWork>("work", "w-exec")?.status === "executing"
        && f.repository.get<CocoWork>("work", "w-parked")?.status === "to_decide"
        && (f.engine.snapshot().parkedWorkIds ?? []).includes("w-parked")
        && f.engine.snapshot().activeJob?.workId === "w-ver",
      "exec, parked, and verify all active",
    );

    assert.throws(
      () => f.engine.command({ type: "settings", settings: { ...f.engine.settings(), enabled: false } }),
      /Stop all running CoCo tasks/,
    );
    assert.throws(
      () => f.engine.command({ type: "settings", settings: { ...f.engine.settings(), excludedWorkspaceIds: ["p1"] } }),
      /Stop running tasks in the excluded projects/,
    );
    assert.throws(
      () => f.engine.command({ type: "settings", settings: { ...f.engine.settings(), excludedWorkspaceIds: ["p3"] } }),
      /Stop running tasks in the excluded projects/,
    );

    await f.engine.stopAndRun(
      { reason: "CoCo automation was stopped before disabling CoCo." },
      () => f.engine.command({ type: "settings", settings: { ...f.engine.settings(), enabled: false }, stopRunning: true }),
    );

    assert.equal(f.engine.settings().enabled, false);
    assert.equal(queuedStarted, false, "queued work must not start during stopAndRun settle");
    for (const id of ["w-exec", "w-parked", "w-ver"]) {
      const item = f.repository.get<CocoWork>("work", id)!;
      assert.equal(item.status, "waiting", `${id} cleanly stopped to waiting`);
      assert.doesNotMatch(item.summary, /This operation was aborted/i);
      assert.equal(item.advanceOnAnswer, false);
    }
    assert.deepEqual(f.engine.snapshot().parkedWorkIds, []);
  } finally {
    releaseExec();
    releaseVerify();
    await f.close();
  }
});

test("Upper-layer guard: disabling an idle teammate cleans waiting personal-workspace session binding and busy teammate cannot be modified during assign", async () => {
  let releaseAssign!: () => void;
  const assignGate = new Promise<void>(resolve => { releaseAssign = resolve; });
  let f!: ReturnType<typeof createFixture>;
  f = createFixture({
    assign: async ({ teammates }) => {
      await assignGate;
      const member = teammates[0]!;
      return { memberId: member.id, memberName: member.name, dutyVersion: member.dutyVersion, reason: "Fit", assignedAt: f.now() };
    },
  });
  try {
    f.engine.start();
    const created = f.engine.command({
      type: "teammate",
      action: "save",
      teammate: { name: "OpsBot", duty: "Handle ops", enabled: true },
    });
    const memberId = created.teammates![0]!.id;
    const now = f.now();

    f.repository.put<CocoWork>("work", {
      id: "w-wait-personal",
      goalId: "g-wp",
      title: "Paused personal work",
      objective: "Do personal work",
      workspaceId: teammateWorkspaceId(memberId),
      sessionId: "s-personal-old",
      assignee: { memberId, memberName: "OpsBot", dutyVersion: 1, reason: "Fit", assignedAt: now },
      status: "waiting",
      priority: 50,
      dependsOn: [],
      steps: ["Run"],
      acceptance: [{ id: "c1", description: "Done", kind: "review" }],
      deliverables: [],
      scheduleIds: [],
      revision: 1,
      repairs: 0,
      fullPermissions: true,
      providerId: "",
      createdAt: now,
      updatedAt: now,
      summary: "Paused",
      timeline: [],
    });

    f.engine.command({
      type: "teammate",
      action: "save",
      teammate: { id: memberId, name: "OpsBot", duty: "Handle ops", enabled: false },
    });
    const cleaned = f.repository.get<CocoWork>("work", "w-wait-personal")!;
    assert.equal(cleaned.assignee, undefined);
    assert.equal(cleaned.workspaceId, COCO_HOME_WORKSPACE_ID);
    assert.equal(cleaned.sessionId, undefined);

    f.engine.command({
      type: "teammate",
      action: "save",
      teammate: { id: memberId, name: "OpsBot", duty: "Handle ops", enabled: true },
    });
    f.repository.put<CocoWork>("work", {
      id: "w-assign-busy",
      goalId: "g-ab",
      title: "Assign lock test",
      objective: "Do work",
      workspaceId: "p1",
      assignee: { memberId, memberName: "OpsBot", dutyVersion: 0, reason: "Stale duty", assignedAt: now },
      status: "queued",
      priority: 50,
      dependsOn: [],
      steps: ["Run"],
      acceptance: [{ id: "c1", description: "Done", kind: "review" }],
      deliverables: [],
      scheduleIds: [],
      revision: 1,
      repairs: 0,
      fullPermissions: true,
      providerId: "",
      createdAt: now,
      updatedAt: now,
      summary: "Queued",
      timeline: [],
    });
    void f.engine.tick();
    await until(
      () => f.repository.pending("job").some(j => (j as { workId?: string; status: string }).workId === "w-assign-busy" && (j as { status: string }).status === "running"),
      "entered assign phase",
    );
    assert.throws(
      () => f.engine.command({ type: "teammate", action: "save", teammate: { id: memberId, name: "OpsBot", duty: "Changed", enabled: true } }),
      /currently executing/,
    );
    assert.throws(
      () => f.engine.command({ type: "teammate", action: "delete", id: memberId }),
      /currently executing/,
    );
    releaseAssign();
    await until(() => f.repository.get<CocoWork>("work", "w-assign-busy")?.status === "completed", "work finishes");
  } finally {
    releaseAssign();
    await f.close();
  }
});

test("Audit P1-8: parked onBehalfOf question from another session never hijacks ordinary chat or teamChat input", async () => {
  const answeredIds: string[] = [];
  const chatRequests: string[] = [];
  let parkedQuestion: { requestId: string; sessionId: string; toolCallId: string; question: string; options: string[]; allowCustom: boolean; onBehalfOf?: string } | undefined = {
    requestId: "req-other",
    sessionId: "other-session",
    toolCallId: "tc-1",
    question: "Deploy staging?",
    options: ["Yes", "No"],
    allowCustom: true,
    onBehalfOf: "Other Task",
  };
  let f!: ReturnType<typeof createFixture>;
  f = createFixture({
    chatState: () => ({ sessionId: "coco-chat", status: "idle", ...(parkedQuestion ? { question: parkedQuestion } : {}) }),
    chatControl: cmd => {
      if (cmd.action === "answer") answeredIds.push(cmd.requestId);
    },
    conversation: async (input, hooks) => {
      chatRequests.push(input.request);
      hooks.publish("Handled in Chat.", "completed", { id: `m-${chatRequests.length}`, at: f.now() });
      return { completed: true };
    },
  });
  try {
    f.engine.start();
    f.engine.command({ type: "chat", text: "Check build status" });
    await until(() => chatRequests.length === 1, "ordinary chat reached CoCo instead of answering onBehalfOf");
    f.engine.command({ type: "teamChat", text: "List open tasks", mentionIds: [] });
    await until(() => chatRequests.length === 2, "teamChat reached CoCo instead of answering onBehalfOf");
    assert.deepEqual(answeredIds, []);

    parkedQuestion = {
      requestId: "req-own",
      sessionId: "coco-chat",
      toolCallId: "tc-2",
      question: "Confirm chat option?",
      options: ["Yes", "No"],
      allowCustom: true,
    };
    f.engine.command({ type: "chat", text: "Yes" });
    assert.deepEqual(answeredIds, ["req-own"]);
  } finally {
    await f.close();
  }
});

test("Audit P1-9 & P2-14: user work waits for unrelated running session while steer and ask proceed, and lock release wakes immediately", async () => {
  let userSessionRunning = true;
  let workspaceLocked = true;
  const executedWorkIds: string[] = [];
  let f!: ReturnType<typeof createFixture>;
  f = createFixture({
    context: () => ({
      workspaces: [
        { id: "p1", name: "P1", path: "/p1" },
        { id: "p2", name: "P2", path: "/p2" },
      ],
      sessions: [
        { id: "u-busy", workspaceId: "p1", title: "User work", status: userSessionRunning ? "running" : "idle", updatedAt: 1 },
      ],
    }),
    isWorkspaceLocked: wsId => wsId === "p2" && workspaceLocked,
    execute: async (work, _settings, _signal, _usage, attach) => {
      executedWorkIds.push(work.id);
      attach(work.sessionId ?? `s-${work.id}`);
      return { summary: "Done", evidence: {} };
    },
  });
  try {
    const now = f.now();
    f.engine.start();

    f.repository.put<CocoWork>("work", {
      id: "w-locked-p2",
      goalId: "g-lp2",
      title: "Locked P2 task",
      objective: "Run when unlocked",
      workspaceId: "p2",
      status: "queued",
      priority: 50,
      dependsOn: [],
      steps: ["Run"],
      acceptance: [{ id: "c1", description: "Done", kind: "review" }],
      deliverables: [],
      scheduleIds: [],
      revision: 1,
      repairs: 0,
      fullPermissions: true,
      providerId: "",
      createdAt: now,
      updatedAt: now,
      summary: "Queued",
      timeline: [],
    });

    f.repository.put<CocoWork>("work", {
      id: "w-user-new",
      goalId: "g-un",
      title: "New user-delegated work",
      objective: "Edit P1",
      workspaceId: "p1",
      status: "queued",
      priority: 50,
      dependsOn: [],
      steps: ["Edit"],
      acceptance: [{ id: "c1", description: "Done", kind: "review" }],
      deliverables: [],
      scheduleIds: [],
      revision: 1,
      repairs: 0,
      fullPermissions: true,
      providerId: "",
      createdAt: now,
      updatedAt: now,
      summary: "Queued",
      timeline: [],
    });
    await f.engine.tick();
    assert.equal(f.repository.get<CocoWork>("work", "w-user-new")?.status, "queued", "new mutating work waits while unrelated user session runs");

    f.repository.put<CocoWork>("work", {
      id: "w-user-ask",
      goalId: "g-ua",
      title: "Read-only ask work",
      objective: "Read P1",
      workspaceId: "p1",
      runMode: "ask",
      status: "queued",
      priority: 55,
      dependsOn: [],
      steps: ["Read"],
      acceptance: [{ id: "c1", description: "Done", kind: "review" }],
      deliverables: [],
      scheduleIds: [],
      revision: 1,
      repairs: 0,
      fullPermissions: true,
      providerId: "",
      createdAt: now,
      updatedAt: now,
      summary: "Queued",
      timeline: [],
    });
    await f.engine.tick();
    await until(() => f.repository.get<CocoWork>("work", "w-user-ask")?.status === "completed", "read-only ask work can run alongside user session");

    f.repository.put<CocoWork>("work", {
      id: "w-user-steer",
      goalId: "g-us",
      title: "Steer running user session",
      objective: "Steer u-busy",
      workspaceId: "p1",
      sessionId: "u-busy",
      sessionStrategy: "steer",
      status: "queued",
      priority: 60,
      dependsOn: [],
      steps: ["Steer"],
      acceptance: [{ id: "c1", description: "Done", kind: "review" }],
      deliverables: [],
      scheduleIds: [],
      revision: 1,
      repairs: 0,
      fullPermissions: true,
      providerId: "",
      createdAt: now,
      updatedAt: now,
      summary: "Queued",
      timeline: [],
    });
    await f.engine.tick();
    await until(() => f.repository.get<CocoWork>("work", "w-user-steer")?.status === "completed", "steer targeting running session dispatches immediately");
    assert.equal(f.repository.get<CocoWork>("work", "w-user-new")?.status, "queued", "unrelated new work still waits for u-busy");

    userSessionRunning = false;
    f.engine.noteSessionsChanged("idle");
    await until(() => f.repository.get<CocoWork>("work", "w-user-new")?.status === "completed", "new user work wakes immediately when user session finishes");

    assert.equal(f.repository.get<CocoWork>("work", "w-locked-p2")?.status, "queued", "p2 work waits while project lock is held");
    workspaceLocked = false;
    f.engine.notifyWorkspaceUnlocked();
    await until(() => f.repository.get<CocoWork>("work", "w-locked-p2")?.status === "completed", "project lock release wakes queued work immediately");
  } finally {
    await f.close();
  }
});

test("Audit P1-10: peerInbound conversation failure reports failedError and async plan failure or task cancel notifies peer", async () => {
  const inboundOutcomes: Array<{ convId: string; messageId: string; failedError?: string | undefined }> = [];
  const peerNotices: Array<{ peer: string; text: string; inReplyTo?: string | undefined }> = [];
  let mode: "fail_chat" | "fail_plan" | "cancel_work" = "fail_chat";
  let f!: ReturnType<typeof createFixture>;
  f = createFixture({
    network: {
      enabled: () => true,
      self: () => ({ deviceId: "self", name: "Local", shortId: "SELF1" }),
      peers: () => [{ shortId: "PEER1", name: "RemoteBox", online: true, restricted: false }],
      send: async (peer, _kind, text, meta) => {
        peerNotices.push({ peer, text, inReplyTo: meta?.inReplyTo });
        return { ok: true, shortId: "PEER1", peerName: "RemoteBox", messageId: `out-${peerNotices.length}` };
      },
    },
    peerInboundDone: outcome => { inboundOutcomes.push(outcome); },
    conversation: async (input, hooks) => {
      if (mode === "fail_chat") {
        return { completed: false, error: "Provider 500 error" };
      }
      if (mode === "fail_plan") {
        hooks.plan({ action: "plan", objective: "Investigate remote issue", workspaceId: "p1" });
        hooks.publish("Planning started.", "completed", { id: "m-plan-start", at: f.now() });
        return { completed: true };
      }
      hooks.commit(makePlan("Peer task to cancel"));
      hooks.publish("Started task.", "completed", { id: "m-cancel-start", at: f.now() });
      return { completed: true };
    },
    model: async purpose => {
      if (purpose === "plan") throw new Error("Planner schema failure");
      return pass;
    },
    execute: async (_work, _settings, signal, _usage, attach) => {
      attach("s-peer-cancel");
      await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
      signal.throwIfAborted();
      return { summary: "Done", evidence: {} };
    },
  });
  try {
    f.engine.start();
    f.engine.command({
      type: "peerInbound",
      shortId: "PEER1",
      fromName: "RemoteBox",
      senderRole: "coco",
      targetRole: "coco",
      kind: "chat",
      hop: 0,
      text: "Check status",
      convId: "conv-1",
      messageId: "in-fail-chat",
    });
    await until(() => inboundOutcomes.length === 1, "peerInbound failure settled");
    assert.equal(inboundOutcomes[0]?.messageId, "in-fail-chat");
    assert.match(inboundOutcomes[0]?.failedError ?? "", /Provider 500 error/);

    mode = "fail_plan";
    f.engine.command({
      type: "peerInbound",
      shortId: "PEER1",
      fromName: "RemoteBox",
      senderRole: "coco",
      targetRole: "coco",
      kind: "task",
      hop: 0,
      text: "Plan deep audit",
      convId: "conv-1",
      messageId: "in-fail-plan",
    });
    await until(() => peerNotices.some(n => n.inReplyTo === "in-fail-plan"), "peer notified of async plan failure");
    assert.match(peerNotices.find(n => n.inReplyTo === "in-fail-plan")?.text ?? "", /Planning could not finish/);

    mode = "cancel_work";
    f.engine.command({
      type: "peerInbound",
      shortId: "PEER1",
      fromName: "RemoteBox",
      senderRole: "coco",
      targetRole: "coco",
      kind: "task",
      hop: 0,
      text: "Run cancellable task",
      convId: "conv-1",
      messageId: "in-cancel-work",
    });
    await until(() => f.engine.snapshot().work.some(w => w.status === "executing"), "peer work executing");
    const targetWork = f.engine.snapshot().work.find(w => w.status === "executing")!;
    f.engine.command({ type: "work", id: targetWork.id, action: "cancel" });
    await until(() => peerNotices.some(n => n.inReplyTo === "in-cancel-work"), "peer notified of cancelled task");
    assert.match(peerNotices.find(n => n.inReplyTo === "in-cancel-work")?.text ?? "", /was cancelled/);
  } finally {
    await f.close();
  }
});

test("chatControl answer records a teamChatMessage with askQuote and forwards comment", async () => {
  const received: unknown[] = [];
  const f = createFixture({
    chatState: () => ({
      sessionId: "coco-chat",
      status: "running",
      question: {
        requestId: "ask-record-1",
        sessionId: "other-session",
        toolCallId: "tc-1",
        question: "Release channel?",
        options: ["Canary", "Stable"],
        allowCustom: true,
        allowMultiple: false,
        onBehalfOf: "Release pipeline",
      },
    }),
    chatControl: cmd => { received.push(cmd); },
  });
  try {
    f.engine.start();
    f.engine.command({
      type: "chatControl",
      action: "answer",
      requestId: "ask-record-1",
      selected: "Canary",
      custom: false,
      comment: "Hold at 20%",
    });
    assert.equal(received.length, 1);
    const saved = f.engine.snapshot().teamChatMessages?.find(msg => msg.id === "answer-ask-record-1");
    assert.equal(saved?.kind, "user");
    assert.equal(saved?.text, "Canary");
    assert.deepEqual(saved?.askQuote, {
      question: "Release channel?",
      onBehalfOf: "Release pipeline",
      comment: "Hold at 20%",
    });
  } finally {
    await f.close();
  }
});
