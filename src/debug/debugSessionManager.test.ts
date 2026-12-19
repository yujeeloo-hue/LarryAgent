import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import type { WebContents } from "electron";
import {
  bindBreakpointCallback,
  listBreakpointCallbacks,
  unbindBreakpointCallbacksForOwner,
} from "../main/debugBreakpointCallback.js";
import {
  armStartCallback,
  evaluateStartCallbacks,
  listStartCallbacks,
  unbindStartCallbacksForOwner,
} from "../main/debugLifecycleCallback.js";
import { awaitDevTaskRun, runDevTask } from "../main/devTasks.js";
import { DEV_TASKS_FILE_REL } from "../main/devTaskConfig.js";
import { claimUnrealActivity } from "../unreal/activity.js";
import { DebugSessionManager, type DebugSnapshot } from "./debugSessionManager.js";

async function createProject(parent: string, name: string): Promise<string> {
  const workspacePath = join(parent, name);
  await mkdir(workspacePath);
  await Promise.all([
    writeFile(join(workspacePath, "package.json"), JSON.stringify({ scripts: { start: "node server.js" } })),
    writeFile(join(workspacePath, "server.js"), "setInterval(() => {}, 10_000);"),
  ]);
  return workspacePath;
}

function debuggeePid(snapshot: DebugSnapshot): number {
  const pid = Number(snapshot.console?.[0]?.text.match(/\(pid (\d+)\)/)?.[1]);
  assert.ok(Number.isInteger(pid) && pid > 0);
  return pid;
}

test("starting debug in another workspace keeps the active debuggee alive", async () => {
  const parent = await mkdtemp(join(tmpdir(), "jellybot-debug-workspace-"));
  const manager = new DebugSessionManager(async () => null);
  const owner = Object.assign(new EventEmitter(), {
    id: 1, isDestroyed: () => false, send: () => undefined,
  }) as unknown as WebContents;

  try {
    const workspacePath = await createProject(parent, "running");
    const other = await createProject(parent, "other");
    const started = await manager.start(owner, { workspacePath, breakpoints: [] });
    if (!started.ok) assert.fail(started.message);

    const result = await manager.start(owner, { workspacePath: other, breakpoints: [] });
    assert.equal(result.ok, false);
    assert.match(result.message, /already active/);
    assert.equal(result.snapshot?.workspacePath, workspacePath);
    assert.equal(manager.state(owner).workspacePath, workspacePath);
    assert.equal(manager.state(owner).status, "running");

    const stopping = manager.stop(owner);
    const restarted = await manager.start(owner, { workspacePath: other, breakpoints: [] });
    await stopping;
    if (!restarted.ok) assert.fail(restarted.message);
    assert.equal(manager.state(owner).workspacePath, other);
    assert.equal(manager.state(owner).status, "running");
  } finally {
    await manager.dispose();
    await rm(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("restarts after a debuggee is killed while its old attachment is still pending", async (t) => {
  const parent = await mkdtemp(join(tmpdir(), "jellybot-debug-restart-"));
  const clearCallbacks = (ownerId: number) => {
    unbindBreakpointCallbacksForOwner(ownerId);
    unbindStartCallbacksForOwner(ownerId);
  };
  const manager = new DebugSessionManager(async () => null, undefined, clearCallbacks);
  const owner = Object.assign(new EventEmitter(), {
    id: 1, isDestroyed: () => false, send: () => undefined,
  }) as unknown as WebContents;
  const notices: string[] = [];
  manager.onState((ownerId, snapshot) => evaluateStartCallbacks(ownerId, snapshot, {
    notify: ({ sessionId }) => { notices.push(sessionId); },
  }));
  let finishOldAttachment!: () => void;
  let finishNewAttachment!: () => void;
  const attachments = [
    new Promise<void>((resolve) => { finishOldAttachment = resolve; }),
    new Promise<void>((resolve) => { finishNewAttachment = resolve; }),
  ];
  t.mock.method(manager as unknown as { attachWeb(): Promise<void> }, "attachWeb", async () => {
    await attachments.shift();
  });

  try {
    const workspacePath = await createProject(parent, "project");
    const request = { workspacePath, breakpoints: [] };
    const started = await manager.start(owner, request, () => {
      armStartCallback({ ownerId: owner.id, sessionId: "old", workspacePath });
    });
    if (!started.ok) assert.fail(started.message);
    assert.deepEqual(notices, ["old"]);
    bindBreakpointCallback({
      ownerId: owner.id, sessionId: "old", workspacePath,
      path: join(workspacePath, "server.js"), line: 1,
    });
    const pid = debuggeePid(started.snapshot);
    process.kill(pid, "SIGKILL");
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        process.kill(pid, 0);
      } catch (error) {
        assert.equal((error as NodeJS.ErrnoException).code, "ESRCH");
        break;
      }
      await delay(10);
    }

    const restarted = await manager.start(owner, request);
    if (!restarted.ok) assert.fail(restarted.message);
    assert.equal(restarted.snapshot.status, "running");
    assert.deepEqual(notices, ["old"]);
    assert.deepEqual(listStartCallbacks(owner.id), []);
    assert.deepEqual(listBreakpointCallbacks({ ownerId: owner.id }), []);
    finishOldAttachment();
    await delay(0);
    assert.equal(manager.state(owner), restarted.snapshot);

    const next = await manager.start(owner, request, () => {
      armStartCallback({ ownerId: owner.id, sessionId: "new", workspacePath });
    });
    if (!next.ok) assert.fail(next.message);
    assert.equal(manager.state(owner), next.snapshot);
    assert.throws(() => process.kill(debuggeePid(restarted.snapshot), 0), { code: "ESRCH" });
    assert.deepEqual(notices, ["old", "new"]);
    bindBreakpointCallback({
      ownerId: owner.id, sessionId: "new", workspacePath,
      path: join(workspacePath, "server.js"), line: 1,
    });
    await manager.stop(owner);
    assert.throws(() => process.kill(debuggeePid(next.snapshot), 0), { code: "ESRCH" });
    assert.deepEqual(listStartCallbacks(owner.id), []);
    assert.deepEqual(listBreakpointCallbacks({ ownerId: owner.id }), []);
    const withoutCallback = await manager.start(owner, request);
    if (!withoutCallback.ok) assert.fail(withoutCallback.message);
    assert.deepEqual(notices, ["old", "new"]);
  } finally {
    finishOldAttachment();
    finishNewAttachment();
    await manager.dispose();
    clearCallbacks(owner.id);
    await rm(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("replaceExisting stops an in-flight start, clears its callback, and restarts cleanly", async (t) => {
  const parent = await mkdtemp(join(tmpdir(), "jellybot-debug-replace-inflight-"));
  const clearCallbacks = (ownerId: number) => {
    unbindBreakpointCallbacksForOwner(ownerId);
    unbindStartCallbacksForOwner(ownerId);
  };
  const manager = new DebugSessionManager(async () => null, undefined, clearCallbacks);
  const owner = Object.assign(new EventEmitter(), {
    id: 2, isDestroyed: () => false, send: () => undefined,
  }) as unknown as WebContents;
  let releaseFirstStart!: () => void;
  let firstStarted!: () => void;
  const firstEntered = new Promise<void>((resolve) => { firstStarted = resolve; });
  const origStartWeb = (manager as unknown as { startWeb: (...args: unknown[]) => Promise<unknown> }).startWeb.bind(manager);
  let invocations = 0;
  t.mock.method(manager as unknown as { startWeb: (...args: unknown[]) => Promise<unknown> }, "startWeb", async (...args: unknown[]) => {
    invocations += 1;
    if (invocations === 1) {
      firstStarted();
      await new Promise<void>((resolve) => { releaseFirstStart = resolve; });
      return { ok: false, cancelled: true, message: "Debug cancelled" };
    }
    return origStartWeb(...args);
  });
  t.mock.method(manager as unknown as { attachWeb(): Promise<void> }, "attachWeb", async () => {});

  try {
    const projectA = await createProject(parent, "a");
    const projectB = await createProject(parent, "b");
    const first = manager.start(owner, { workspacePath: projectA, breakpoints: [] }, () => {
      armStartCallback({ ownerId: owner.id, sessionId: "stale-session", workspacePath: projectA });
    });
    await firstEntered;

    const rejected = await manager.start(owner, { workspacePath: projectA, breakpoints: [] });
    assert.equal(rejected.ok, false);
    assert.match(rejected.message, /already starting/);

    const second = manager.start(owner, { workspacePath: projectA, breakpoints: [], replaceExisting: true }, () => {
      armStartCallback({ ownerId: owner.id, sessionId: "superseded", workspacePath: projectA });
    });
    const third = manager.start(owner, { workspacePath: projectB, breakpoints: [], replaceExisting: true }, () => {
      armStartCallback({ ownerId: owner.id, sessionId: "winner", workspacePath: projectB });
    });
    releaseFirstStart();

    const [firstRes, secondRes, thirdRes] = await Promise.all([first, second, third]);
    assert.equal(firstRes.ok, false);
    assert.equal(secondRes.ok, false);
    assert.equal(secondRes.cancelled, true);
    if (!thirdRes.ok) assert.fail(thirdRes.message);
    assert.equal(manager.state(owner).workspacePath, projectB);
    assert.equal(manager.state(owner).status, "running");
    assert.deepEqual(listStartCallbacks(owner.id).map((entry) => entry.sessionId), ["winner"]);
    assert.equal(invocations, 2, "superseded second start must not launch");

    // Replacing an active session in another workspace stops the previous one cleanly.
    const prevPid = debuggeePid(thirdRes.snapshot);
    const switched = await manager.start(owner, { workspacePath: projectA, breakpoints: [], replaceExisting: true });
    if (!switched.ok) assert.fail(switched.message);
    assert.equal(manager.state(owner).workspacePath, projectA);
    assert.throws(() => process.kill(prevPid, 0), { code: "ESRCH" });
  } finally {
    releaseFirstStart?.();
    await manager.dispose();
    clearCallbacks(owner.id);
    await rm(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("stop waits for an in-flight start to unwind so an immediate start succeeds", async (t) => {
  const parent = await mkdtemp(join(tmpdir(), "jellybot-debug-stop-race-"));
  const manager = new DebugSessionManager(async () => null);
  const owner = Object.assign(new EventEmitter(), {
    id: 3, isDestroyed: () => false, send: () => undefined,
  }) as unknown as WebContents;
  let releaseFirst!: () => void;
  let enteredFirst!: () => void;
  const entered = new Promise<void>((resolve) => { enteredFirst = resolve; });
  const origStartWeb = (manager as unknown as { startWeb: (...args: unknown[]) => Promise<unknown> }).startWeb.bind(manager);
  let calls = 0;
  t.mock.method(manager as unknown as { startWeb: (...args: unknown[]) => Promise<unknown> }, "startWeb", async (...args: unknown[]) => {
    calls += 1;
    if (calls === 1) {
      enteredFirst();
      await new Promise<void>((resolve) => { releaseFirst = resolve; });
      return { ok: false, cancelled: true, message: "Debug cancelled" };
    }
    return origStartWeb(...args);
  });
  t.mock.method(manager as unknown as { attachWeb(): Promise<void> }, "attachWeb", async () => {});

  try {
    const project = await createProject(parent, "app");
    const first = manager.start(owner, { workspacePath: project, breakpoints: [] });
    await entered;
    let stopResolved = false;
    const stopping = manager.stop(owner).then((res) => {
      stopResolved = true;
      return res;
    });
    await delay(10);
    assert.equal(stopResolved, false, "stop must wait until the aborted start releases its slot");
    const restarted = manager.start(owner, { workspacePath: project, breakpoints: [] });
    releaseFirst();
    await Promise.all([first, stopping]);
    const res = await restarted;
    if (!res.ok) assert.fail(res.message);
    assert.equal(manager.state(owner).status, "running");
  } finally {
    releaseFirst?.();
    await manager.dispose();
    await rm(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("Unreal replacement stops an active run dev task holding the activity lock and waits before releasing on dispose", async () => {
  const parent = await mkdtemp(join(tmpdir(), "jellybot-debug-unreal-lock-"));
  const manager = new DebugSessionManager(async () => null);
  const owner = Object.assign(new EventEmitter(), {
    id: 4, isDestroyed: () => false, send: () => undefined,
  }) as unknown as WebContents;
  let releaseRun: (() => void) | null = null;
  try {
    await mkdir(join(parent, ".larry"));
    const command = `"${process.execPath}" -e "setInterval(() => {}, 10_000)"`;
    await writeFile(join(parent, DEV_TASKS_FILE_REL), JSON.stringify({ tasks: { run: { command } } }));
    releaseRun = claimUnrealActivity(parent);
    assert.ok(releaseRun);
    const launched = await runDevTask(null, parent, "run");
    assert.ok(launched.ok);
    void awaitDevTaskRun(launched.runId).finally(() => {
      releaseRun?.();
      releaseRun = null;
    });

    const claim = (manager as unknown as {
      claimUnrealDebugActivity(ws: string, replace: boolean, signal: AbortSignal): Promise<(() => void) | null>;
    }).claimUnrealDebugActivity.bind(manager);
    assert.equal(await claim(parent, false, new AbortController().signal), null);
    const acquired = await claim(parent, true, new AbortController().signal);
    assert.ok(acquired, "replaceExisting stops the workspace run task and claims the Unreal activity lock");

    const order: string[] = [];
    let finishAttach!: () => void;
    const attachmentDone = new Promise<void>((resolve) => {
      finishAttach = () => {
        order.push("attach-done");
        resolve();
      };
    });
    const fakeActive = {
      owner,
      recipe: "unreal",
      attachmentDone,
      unrealRelease: () => {
        order.push("release-lock");
        acquired();
      },
      session: {
        ended: false,
        dispose: async () => {
          order.push("dap-dispose");
        },
      },
      snapshot: { workspacePath: parent, status: "running", stack: [], locals: [] },
      consoleQueue: [],
      consoleFlush: null,
      targets: new Map(),
    };
    const dispose = (manager as unknown as {
      disposeActive(active: typeof fakeActive, terminate: boolean): Promise<void>;
    }).disposeActive(fakeActive, true);
    await delay(10);
    assert.deepEqual(order, []);
    finishAttach();
    await dispose;
    assert.deepEqual(order, ["attach-done", "dap-dispose", "release-lock"]);
    const reclaimed = claimUnrealActivity(parent);
    assert.ok(reclaimed);
    reclaimed();
  } finally {
    releaseRun?.();
    await manager.dispose();
    await rm(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
