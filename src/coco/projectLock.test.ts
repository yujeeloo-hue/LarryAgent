import assert from "node:assert/strict";
import { test } from "node:test";
import { CocoProjectLockManager, projectLockedMessage } from "./projectLock.js";

test("acquires lock with owner identity, supports re-entry, and blocks other CoCo/Teammate sessions", () => {
  const running = new Set(["sess-a", "sess-b"]);
  let clock = 1000;
  const manager = new CocoProjectLockManager({
    isSessionRunning: id => running.has(id),
    now: () => clock,
  });

  const first = manager.acquire({
    workspaceId: "ws-nf",
    workspaceName: "NF",
    ownerSessionId: "sess-a",
    ownerId: "tm-ue",
    ownerName: "UE Builder",
    workId: "work-1",
    reason: "debug_run",
  });
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.reentrant, false);
  assert.equal(first.lock.ownerName, "UE Builder");
  assert.equal(first.lock.ownerId, "tm-ue");
  assert.equal(first.lock.ownerSessionId, "sess-a");
  assert.equal(first.lock.acquiredAt, 1000);

  clock = 2000;
  const reentrant = manager.acquire({
    workspaceId: "ws-nf",
    workspaceName: "NF",
    ownerSessionId: "sess-a",
    ownerId: "tm-ue",
    ownerName: "UE Builder",
    workId: "work-1",
    reason: "write_file",
  });
  assert.equal(reentrant.ok, true);
  if (!reentrant.ok) return;
  assert.equal(reentrant.reentrant, true);
  assert.equal(reentrant.lock.reason, "write_file");

  const blocked = manager.acquire({
    workspaceId: "ws-nf",
    workspaceName: "NF",
    ownerSessionId: "sess-b",
    ownerId: "coco",
    ownerName: "CoCo",
    reason: "run_dev_task",
  });
  assert.equal(blocked.ok, false);
  if (blocked.ok) return;
  assert.equal(blocked.holder.ownerName, "UE Builder");
  assert.match(projectLockedMessage(blocked.holder), /NF.*UE Builder.*sess-a/);
});

test("checking lock state automatically unlocks when the owner session is no longer running", () => {
  const running = new Set(["sess-a"]);
  const released: Array<{ workspaceId: string; mode: string }> = [];
  const manager = new CocoProjectLockManager({
    isSessionRunning: id => running.has(id),
    onReleased: (lock, mode) => released.push({ workspaceId: lock.workspaceId, mode }),
  });

  manager.acquire({
    workspaceId: "ws-nf",
    workspaceName: "NF",
    ownerSessionId: "sess-a",
    ownerId: "tm-ue",
    ownerName: "UE Builder",
    reason: "debug_run",
  });

  assert.equal(manager.get("ws-nf")?.ownerName, "UE Builder");
  assert.equal(manager.list().length, 1);

  running.delete("sess-a");

  assert.equal(manager.get("ws-nf"), undefined);
  assert.deepEqual(released, [{ workspaceId: "ws-nf", mode: "auto" }]);
  assert.equal(manager.list().length, 0);

  running.add("sess-b");
  const next = manager.acquire({
    workspaceId: "ws-nf",
    workspaceName: "NF",
    ownerSessionId: "sess-b",
    ownerId: "coco",
    ownerName: "CoCo",
    reason: "debug_run",
  });
  assert.equal(next.ok, true);
});

test("supports manual release by owner and rejects unlocking another running owner's lock", () => {
  const running = new Set(["sess-a", "sess-b"]);
  const released: Array<{ workspaceId: string; mode: string }> = [];
  const manager = new CocoProjectLockManager({
    isSessionRunning: id => running.has(id),
    onReleased: (lock, mode) => released.push({ workspaceId: lock.workspaceId, mode }),
  });

  manager.acquire({
    workspaceId: "ws-nf",
    workspaceName: "NF",
    ownerSessionId: "sess-a",
    ownerId: "tm-ue",
    ownerName: "UE Builder",
  });
  manager.acquire({
    workspaceId: "ws-app",
    workspaceName: "App",
    ownerSessionId: "sess-a",
    ownerId: "tm-ue",
    ownerName: "UE Builder",
  });

  const denied = manager.release("ws-nf", "sess-b");
  assert.equal(denied.released, false);
  assert.equal(denied.holder?.ownerName, "UE Builder");

  const manual = manager.release("ws-nf", "sess-a");
  assert.equal(manual.released, true);
  assert.equal(manager.get("ws-nf"), undefined);
  assert.equal(manager.get("ws-app")?.ownerSessionId, "sess-a");

  const rest = manager.releaseBySession("sess-a");
  assert.equal(rest.length, 1);
  assert.equal(rest[0]?.workspaceId, "ws-app");
  assert.equal(manager.list().length, 0);
  assert.deepEqual(released, [
    { workspaceId: "ws-nf", mode: "manual" },
    { workspaceId: "ws-app", mode: "manual" },
  ]);
});

test("isLockedByOther auto-clears finished owners and ignores same owner", () => {
  const running = new Set(["sess-a"]);
  const manager = new CocoProjectLockManager({
    isSessionRunning: id => running.has(id),
  });
  manager.acquire({
    workspaceId: "ws-nf",
    workspaceName: "NF",
    ownerSessionId: "sess-a",
    ownerId: "tm-ue",
    ownerName: "UE Builder",
    workId: "work-a",
  });

  assert.equal(manager.isLockedByOther("ws-nf", { sessionId: "sess-a" }), false);
  assert.equal(manager.isLockedByOther("ws-nf", { workId: "work-a" }), false);
  assert.equal(manager.isLockedByOther("ws-nf", { sessionId: "sess-b", workId: "work-b" }), true);

  running.delete("sess-a");
  assert.equal(manager.isLockedByOther("ws-nf", { sessionId: "sess-b", workId: "work-b" }), false);
});
