import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openSessionDb } from "../session/db/openDb.js";
import { getCocoExecution } from "../coco/executionAccess.js";
import { CocoProjectLockManager } from "../coco/projectLock.js";
import { CocoRepository } from "../coco/repository.js";
import { CocoToolRuntime } from "../coco/toolRuntime.js";
import { defaultSettings } from "../coco/validation.js";
import type { CocoEngine } from "../coco/engine.js";
import type { CocoTeammate, CocoWork } from "../coco/types.js";
import { teammateWorkspaceId } from "../workspace/types.js";
import { ToolReturnCode } from "../session/returnCodes.js";
import type { SessionStore } from "./sessionRuntime.js";
import type { CocoServiceDeps } from "./cocoServiceDeps.js";
import { createCocoExecution } from "./cocoExecution.js";
import { createCocoProjectLockTool } from "./cocoProjectLockTool.js";

test("coco_project_lock tool reports holders, auto-unlocks finished sessions, and supports manual unlock", async () => {
  const running = new Set(["sess-a", "sess-b"]);
  const locks = new CocoProjectLockManager({
    isSessionRunning: id => running.has(id),
  });
  const workspaces = [{ id: "ws-nf", name: "NF", path: "/work/NF" }];
  const toolA = createCocoProjectLockTool({
    locks,
    workspaces: () => workspaces,
    owner: () => ({ sessionId: "sess-a", ownerId: "tm-ue", ownerName: "UE Builder", workId: "work-1" }),
    valid: () => true,
  });
  const toolB = createCocoProjectLockTool({
    locks,
    workspaces: () => workspaces,
    owner: () => ({ sessionId: "sess-b", ownerId: "coco", ownerName: "CoCo" }),
    valid: () => true,
  });

  const locked = await toolA.execute({ action: "lock", workspace_id: "NF", reason: "debug_run" }, {} as never);
  assert.equal(locked.returnCode, ToolReturnCode.Success);
  const status = await toolB.execute({ action: "status", workspace_id: "NF" }, {} as never);
  assert.equal(status.returnCode, ToolReturnCode.Success);
  const statusText = status.content.map(p => (p.type === "text" ? p.text : "")).join("");
  assert.match(statusText, /UE Builder/);
  assert.match(statusText, /"locked":true/);

  const unlockDenied = await toolB.execute({ action: "unlock", workspace_id: "NF" }, {} as never);
  assert.equal(unlockDenied.returnCode, ToolReturnCode.PermissionDenied);

  running.delete("sess-a");
  const afterFinish = await toolB.execute({ action: "status", workspace_id: "NF" }, {} as never);
  const afterText = afterFinish.content.map(p => (p.type === "text" ? p.text : "")).join("");
  assert.match(afterText, /"locked":false/);

  const lockedB = await toolB.execute({ action: "lock", workspace_id: "NF", reason: "build" }, {} as never);
  assert.equal(lockedB.returnCode, ToolReturnCode.Success);
  const unlockedB = await toolB.execute({ action: "unlock", workspace_id: "NF" }, {} as never);
  assert.equal(unlockedB.returnCode, ToolReturnCode.Success);
  assert.equal(locks.get("ws-nf"), undefined);
});

test("teammate running in its personal workspace can target authorized sibling workspace NF, acquires lock, blocks excluded projects, and releases on finish", async () => {
  const root = mkdtempSync(join(tmpdir(), "coco-cross-ws-"));
  const nfPath = join(root, "NF");
  const excludedPath = join(root, "Secret");
  mkdirSync(nfPath);
  mkdirSync(excludedPath);

  const db = openSessionDb(root);
  const repository = new CocoRepository(db);
  const settings = { ...defaultSettings(), enabled: true, providerId: "local", excludedWorkspaceIds: ["ws-secret"] };
  const activeSessions = new Set<string>();
  const projectLocks = new CocoProjectLockManager({
    isSessionRunning: id => activeSessions.has(id),
  });

  const teammate: CocoTeammate = {
    id: "tm-ue",
    name: "UE Builder",
    duty: "Build and debug Unreal projects",
    dutyVersion: 1,
    enabled: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  repository.put("teammate", teammate);

  let seenLockDuringTurn: string | undefined;
  let seenProjectPath: string | undefined;
  let excludedBlocked = false;
  let otherTeammateBlocked = false;

  const store = {
    database: db,
    listWorkspaces: () => [
      { id: "ws-nf", name: "NF", path: nfPath },
      { id: "ws-secret", name: "Secret", path: excludedPath },
    ],
    listSessions: () => [],
    isTurnActive: (id: string) => activeSessions.has(id),
    isCocoTurnActive: () => false,
    hasCocoPrompts: () => false,
    onTurnActivity: () => () => {},
    pauseTurn: () => ({ ok: false }),
    cancelTurn: () => ({ ok: true }),
    clearCocoPrompts: () => {},
    getTurnLifecycle: () => undefined,
    getSessionTail: () => ({ session: { id: "tm-session", status: "idle", progressText: "", messages: [] } }),
    superviseCocoSession: () => () => {},
    startTurn: async (req: { cocoExecutionId?: string }) => {
      const access = getCocoExecution(req.cocoExecutionId);
      assert.ok(access, "execution access registered");
      activeSessions.add("tm-session");
      access.onSessionClaim?.("tm-session");

      seenProjectPath = access.cocoProjectPath?.("NF");
      assert.throws(() => access.cocoProjectPath?.("Secret"), /excluded or unavailable/i);
      try {
        access.assertPath(join(excludedPath, "a.txt"));
      } catch {
        excludedBlocked = true;
      }

      access.beforeToolExecute("debug_run", { action: "start", workspace_id: "NF" });
      seenLockDuringTurn = projectLocks.get("ws-nf")?.ownerName;

      activeSessions.add("other-session");
      const compete = projectLocks.acquire({
        workspaceId: "ws-nf",
        workspaceName: "NF",
        ownerSessionId: "other-session",
        ownerId: "coco",
        ownerName: "CoCo",
        reason: "write_file",
      });
      otherTeammateBlocked = !compete.ok;

      activeSessions.delete("tm-session");
      return { sessionId: "tm-session" };
    },
  } as unknown as SessionStore;

  const engine = {
    budget: { cooling: () => false, on: () => () => {} },
    canContinueWork: () => true,
    ownsExecution: () => true,
    settings: () => settings,
    decisionParkedSessionIds: () => new Set<string>(),
    ask: async () => null,
    awaitWorkAnswer: async () => null,
  } as unknown as CocoEngine;

  const work: CocoWork = {
    id: "work-nf",
    goalId: "goal-1",
    title: "Build NF",
    objective: "Compile NF with debug_run",
    workspaceId: teammateWorkspaceId(teammate.id),
    assignee: {
      memberId: teammate.id,
      memberName: teammate.name,
      dutyVersion: 1,
      reason: "UE specialist",
      assignedAt: Date.now(),
    },
    status: "queued",
    priority: 50,
    dependsOn: [],
    steps: [],
    acceptance: [],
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
  };
  repository.put("work", work);

  const { execute } = createCocoExecution({
    root,
    store,
    repository,
    tools: new CocoToolRuntime(),
    projectLocks,
    alive: () => true,
    engine: () => engine,
    context: () => ({ workspaces: [{ id: "ws-nf", name: "NF", path: nfPath }], sessions: [] }),
  } as unknown as CocoServiceDeps);

  try {
    await execute(work, settings, new AbortController().signal, () => {}, () => {});
    assert.equal(seenProjectPath, nfPath);
    assert.equal(excludedBlocked, true);
    assert.equal(seenLockDuringTurn, "UE Builder");
    assert.equal(otherTeammateBlocked, true);
    assert.equal(projectLocks.get("ws-nf"), undefined, "lock released after execution ends");
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
