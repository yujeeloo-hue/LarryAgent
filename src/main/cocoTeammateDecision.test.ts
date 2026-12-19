import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createSessionStore } from "./sessionRuntime.js";
import { createCocoService } from "./cocoService.js";
import { CocoRepository } from "../coco/repository.js";
import { configureCredentialsRoot, configureLegacyKeyBridgeForTests } from "../llm/credentials.js";
import { configureUserMemoryRoot } from "../memory/store.js";
import { configurePromptDefaults } from "../settings/promptDefaults.js";
import { registerBuiltins } from "../tools/index.js";
import type { CocoTeamChatMessage, CocoTeamEvent, CocoTeammateSaveInput, CocoWork } from "../coco/types.js";
import { COCO_CAPTAIN_ID } from "../coco/teammates.js";

type WireMessage = { role: string; content?: unknown };
type RecordedRequest = { model: string; messages: WireMessage[] };
type RunTurn = NonNullable<NonNullable<Parameters<typeof createSessionStore>[1]>["runAgentTurn"]>;

const latestUser = (messages: WireMessage[]): string =>
  String([...messages].reverse().find(m => m.role === "user")?.content ?? "");

async function setupTeammateFixture(
  llmReply: (req: RecordedRequest) => string | Promise<string>,
  runAgentTurn: RunTurn,
  teammateInput: Partial<CocoTeammateSaveInput> = {},
) {
  const root = mkdtempSync(join(tmpdir(), "coco-teammate-decide-"));
  configureCredentialsRoot(root);
  configureLegacyKeyBridgeForTests(null);
  configureUserMemoryRoot(root);
  configurePromptDefaults(join(process.cwd(), "resources/prompts"));
  registerBuiltins();

  const requests: RecordedRequest[] = [];
  const server = createServer(async (req, res) => {
    try {
      let body = "";
      for await (const part of req) body += String(part);
      const parsed = JSON.parse(body) as { model?: string; messages?: WireMessage[] };
      const recorded: RecordedRequest = {
        model: parsed.model ?? "",
        messages: parsed.messages ?? [],
      };
      requests.push(recorded);
      const answer = await llmReply(recorded);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: answer }, finish_reason: null }] })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } })}\n\n`,
      );
      res.end("data: [DONE]\n\n");
    } catch (error) {
      res.writeHead(500).end(String(error));
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}/v1`;
  writeFileSync(
    join(root, "settings.json"),
    JSON.stringify({
      providers: [
        { id: "main-coco", name: "CoCo Main", baseUrl, modelId: "coco-main-model" },
        { id: "fast-decide", name: "Fast Decision Model", baseUrl, modelId: "fast-decide-model" },
      ],
      activeProviderId: "main-coco",
      composerRunMode: "agent",
      userMemoryAutoExtract: false,
      projectMemoryAutoExtract: false,
      topicBoundaryEnabled: false,
      maxModelIterations: 8,
      maxTurnTokens: 123_456,
    }),
  );

  const store = createSessionStore(root, { startBackgroundServices: false, runAgentTurn });
  const workspaceId = (await store.createWorkspace({ name: "App Project", path: root })).id;
  const repository = new CocoRepository(store.database);
  const coco = createCocoService(root, store, undefined, undefined, { projectAwareness: false });
  coco.start();
  coco.engine.command({ type: "activation", action: "enable" });
  coco.engine.command({
    type: "settings",
    settings: {
      ...coco.engine.settings(),
      providerId: "main-coco",
      fastProviderId: "fast-decide",
    },
  });
  const teammate = coco.engine.command({
    type: "teammate",
    action: "save",
    teammate: {
      name: "Nova",
      duty: "Implements and tests features in workspace projects",
      enabled: true,
      ...teammateInput,
    },
  }).teammates![0]!;

  const submitTeammateWork = (id: string, title: string): CocoWork => {
    const now = Date.now();
    const work: CocoWork = {
      id,
      goalId: id,
      goalIds: [id],
      revision: 1,
      repairs: 0,
      title,
      objective: "Implement the requested update safely and verify with tests.",
      workspaceId,
      status: "draft",
      priority: 50,
      prioritySource: "coco",
      dependsOn: [],
      steps: ["Update code", "Run tests"],
      acceptance: [{ id: "acc-1", description: "Tests pass", kind: "review" }],
      deliverables: [],
      scheduleIds: [],
      fullPermissions: true,
      providerId: "main-coco",
      runMode: "agent",
      sessionStrategy: "continue",
      assignee: {
        memberId: teammate.id,
        memberName: teammate.name,
        dutyVersion: teammate.dutyVersion,
        assignedAt: now,
        reason: "Matches feature engineering duty",
      },
      timeline: [],
      summary: "",
      createdAt: now,
      updatedAt: now,
    };
    repository.put("work", work);
    coco.engine.command({ type: "work", action: "start", id });
    return work;
  };

  const wait = async (predicate: () => boolean, label = "condition") => {
    for (let i = 0; i < 400 && !predicate(); i++) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.ok(predicate(), `Timed out waiting for ${label}`);
  };

  return {
    root,
    workspaceId,
    teammate,
    requests,
    repository,
    store,
    coco,
    submitTeammateWork,
    wait,
    async close() {
      coco.stop();
      await coco.shutdown();
      store.memorySync.stop();
      store.database.close();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("teammate ask_user routes to CoCo main model (never fastProviderId), records Team Chat & events, and never escalates routine asks", { timeout: 25000 }, async () => {
  let askAnswer: { selected: string; custom: boolean } | null | undefined;
  let decideCalls = 0;

  const f = await setupTeammateFixture(
    req => {
      const sys = String(req.messages.find(m => m.role === "system")?.content ?? "");
      if (sys.includes("[TEAMMATE_DECISION]")) {
        decideCalls += 1;
        if (decideCalls === 1) {
          return JSON.stringify({ action: "needs_user", reason: "Maybe ask the human?" });
        }
        return JSON.stringify({
          action: "answer",
          answer: "Use existing helper",
          reason: "Stays minimal and matches architecture.",
        });
      }
      return JSON.stringify({ action: "complete", reason: "Completed with CoCo decision." });
    },
    async input => {
      if (input.session.source === "coco" && !askAnswer) {
        askAnswer = await input.gate.requestUserAsk({
          toolCallId: "ask-1",
          question: "Should I reuse the existing helper or introduce a new abstraction?",
          options: ["Use existing helper", "Create new abstraction"],
          allowCustom: false,
        });
        input.session.messages.push({
          id: randomUUID(),
          role: "assistant",
          createdAt: Date.now(),
          parts: [{ type: "text", text: `Done using: ${askAnswer?.selected ?? "none"}` }],
        });
      }
      input.session.status = "idle";
      return { status: "idle", modelIterations: 1 };
    },
  );

  try {
    const work = f.submitTeammateWork("w-ask-1", "Teammate ask test");
    await f.wait(() => {
      const events = f.repository.forWork<CocoTeamEvent>("teamEvent", work.id);
      return events.some(e => e.kind === "answer" && e.payload.source === "coco");
    }, "CoCo decision event");

    assert.equal(askAnswer?.selected, "Use existing helper");
    assert.equal(decideCalls, 2, "CoCo retried once after a non-red-line needs_user reply");

    const decisionReqs = f.requests.filter(r =>
      String(r.messages.find(m => m.role === "system")?.content ?? "").includes("[TEAMMATE_DECISION]"),
    );
    assert.equal(decisionReqs.length, 2);
    for (const req of decisionReqs) {
      assert.equal(req.model, "coco-main-model", "Teammate decisions must use CoCo main model, not fastProviderId");
      assert.notEqual(req.model, "fast-decide-model");
    }

    const events = f.repository.forWork<CocoTeamEvent>("teamEvent", work.id);
    assert.ok(events.some(e => e.kind === "ask" && e.from === f.teammate.id && e.to === COCO_CAPTAIN_ID));
    assert.ok(events.some(e => e.kind === "answer" && e.from === COCO_CAPTAIN_ID && e.to === f.teammate.id && e.payload.source === "coco"));

    const chat = f.repository.forWork<CocoTeamChatMessage>("teamChatMessage", work.id);
    assert.ok(chat.some(m => m.senderId === f.teammate.id && m.text.includes("@CoCo")));
    assert.ok(chat.some(m => m.senderId === COCO_CAPTAIN_ID && m.text.includes("Use existing helper")));
    assert.equal(f.coco.engine.snapshot().work.filter(w => w.status === "to_decide").length, 0);
  } finally {
    await f.close();
  }
});

test("teammate tool confirmations (including fatal risk) go through CoCo main model and only escalate to human on red-line categories", { timeout: 25000 }, async () => {
  let routineApproved: boolean | undefined;
  let redLineApproved: boolean | undefined;

  const f = await setupTeammateFixture(
    req => {
      const sys = String(req.messages.find(m => m.role === "system")?.content ?? "");
      const user = latestUser(req.messages);
      if (sys.includes("[TEAMMATE_DECISION]")) {
        if (user.includes("run_shell") && user.includes("rm -rf dist")) {
          return JSON.stringify({
            action: "answer",
            answer: "Approve",
            reason: "Cleaning build artifacts inside the authorized project is safe and reversible.",
          });
        }
        if (user.includes("DROP DATABASE prod")) {
          return JSON.stringify({
            action: "needs_user",
            escalationCategory: "irreversible_destructive",
            reason: "Dropping the production database is irreversible and destructive.",
          });
        }
      }
      return JSON.stringify({ action: "complete", reason: "Done" });
    },
    async input => {
      routineApproved = await input.gate.requestConfirmation({
        toolName: "run_shell",
        arguments: { command: "rm -rf dist" },
        risk: { fatal: true, reason: "Recursive delete command", trashRewrite: false },
        source: "shell_risk",
      });
      redLineApproved = await input.gate.requestConfirmation({
        toolName: "run_shell",
        arguments: { command: "psql -c 'DROP DATABASE prod'" },
        risk: { fatal: true, reason: "Production database drop", trashRewrite: false },
        source: "shell_risk",
      });
      input.session.status = "idle";
      return { status: "idle", modelIterations: 1 };
    },
  );

  try {
    const work = f.submitTeammateWork("w-approve-1", "Teammate approval test");
    await f.wait(() => {
      const current = f.repository.get<CocoWork>("work", work.id);
      return current?.status === "to_decide";
    }, "red-line escalation to user");

    assert.equal(routineApproved, true, "CoCo approved fatal-flagged workspace build clean directly without bothering user");
    assert.equal(redLineApproved, false, "CoCo escalated irreversible destructive production DB drop to human");

    const decisionReqs = f.requests.filter(r =>
      String(r.messages.find(m => m.role === "system")?.content ?? "").includes("[TEAMMATE_DECISION]"),
    );
    assert.equal(decisionReqs.length, 2);
    for (const req of decisionReqs) {
      assert.equal(req.model, "coco-main-model", "Teammate tool approvals must use CoCo main model, not fastProviderId");
    }

    const latestWork = f.repository.get<CocoWork>("work", work.id);
    assert.equal(latestWork?.status, "to_decide");
    assert.ok(latestWork?.decision?.includes("irreversible_destructive"));
  } finally {
    await f.close();
  }
});

const budgetFixture = async (
  turnBudgets: (number | undefined)[],
  teammateInput: Partial<CocoTeammateSaveInput> = {},
) => setupTeammateFixture(
  () => JSON.stringify({ action: "complete", reason: "Done" }),
  async input => {
    turnBudgets.push(input.maxTurnTokens);
    input.session.status = "idle";
    return { status: "idle", modelIterations: 1 };
  },
  teammateInput,
);

test("a teammate's turn token limit caps its own execution turn", { timeout: 25000 }, async () => {
  const turnBudgets: (number | undefined)[] = [];
  const f = await budgetFixture(turnBudgets, { turnTokenLimit: 20_000 });
  try {
    f.submitTeammateWork("w-budget-limit", "Budgeted teammate turn");
    await f.wait(() => turnBudgets.length >= 1, "teammate turn start");
    assert.equal(turnBudgets[0], 20_000, "the teammate limit replaces the global Max turn tokens");
    assert.equal(
      f.coco.engine.snapshot().teammates?.[0]?.turnTokenLimit,
      20_000,
      "the limit stays on the roster",
    );
  } finally {
    await f.close();
  }
});

test("a teammate without a turn token limit follows the global Max turn tokens", { timeout: 25000 }, async () => {
  const turnBudgets: (number | undefined)[] = [];
  const f = await budgetFixture(turnBudgets);
  try {
    f.submitTeammateWork("w-budget-default", "Unbudgeted teammate turn");
    await f.wait(() => turnBudgets.length >= 1, "teammate turn start");
    assert.equal(turnBudgets[0], 123_456, "an unset limit keeps the workspace Max turn tokens");
  } finally {
    await f.close();
  }
});
