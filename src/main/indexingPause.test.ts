import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { IS_WINDOWS } from "../platformCaps.js";
import { PRE_BUILD_TASK_ID } from "../shared/devTaskIds.js";
import { DEV_TASKS_FILE_REL } from "./devTaskConfig.js";
import { awaitDevTaskRun, runDevTask } from "./devTasks.js";
import { IndexingPauseGate, indexingPause, taskPausesIndexing } from "./indexingPause.js";

test("the gate is reference counted per workspace", () => {
  const gate = new IndexingPauseGate();
  const events: Array<{ paused: boolean; task: string | null; rootPath: string }> = [];
  gate.onChange((event) => events.push(event));

  assert.equal(gate.isPaused("C:/Work/Game"), false);
  assert.equal(gate.begin("C:/Work/Game", "build"), true);
  assert.equal(gate.begin("C:/Work/Game", "generate"), false);
  assert.equal(gate.isPaused("C:\\Work\\Game\\"), true, "paths compare separator-insensitively");
  if (IS_WINDOWS) {
    assert.equal(gate.isPaused("c:/work/game"), true, "paths compare case-insensitively on Windows");
    assert.equal(gate.pausedTask("c:\\work\\game"), "build");
  } else {
    assert.equal(gate.pausedTask("C:/Work/Game"), "build");
  }
  assert.equal(gate.end("C:/Work/Game"), false, "one nested run still holds the pause");
  assert.equal(gate.isPaused("C:/Work/Game"), true);
  assert.equal(gate.end("C:/Work/Game"), true);
  assert.equal(gate.isPaused("C:/Work/Game"), false);
  assert.equal(gate.end("C:/Work/Game"), false);

  assert.deepEqual(
    events.map((event) => [event.paused, event.task]),
    [[true, "build"], [false, "build"]],
  );
});

test("paused callers resume exactly once the build finishes", async () => {
  const gate = new IndexingPauseGate();
  gate.begin("/work/game", "build");
  let resumed = false;
  const parked = gate.waitWhilePaused("/work/game").then(() => {
    resumed = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(resumed, false, "a paused walk must not continue during a build");

  gate.end("/work/game");
  await parked;
  assert.equal(resumed, true);
  assert.equal(await gate.whenResumed("/work/game"), undefined, "an idle workspace resolves immediately");

  gate.begin("/work/game", "build");
  const waiting = gate.whenResumed("/work/game");
  gate.reset();
  await waiting;
  assert.equal(gate.isPaused("/work/game"), false, "reset releases parked callers");
});

test("only build-like tasks pause indexing", () => {
  assert.equal(taskPausesIndexing("build"), true);
  assert.equal(taskPausesIndexing("generate"), true);
  assert.equal(taskPausesIndexing(PRE_BUILD_TASK_ID), false);
  assert.equal(taskPausesIndexing("run"), false);
});

test("a running build pauses indexing for its workspace and resumes when it ends", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "larry-pause-"));
  t.after(async () => {
    indexingPause.reset();
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(join(root, ".larry"));
  await writeFile(
    join(root, DEV_TASKS_FILE_REL),
    JSON.stringify({
      tasks: {
        build: { command: `"${process.execPath}" -e "setTimeout(() => {}, 400)"` },
      },
    }),
  );

  const build = await runDevTask(null, root, "build");
  assert.ok(build.ok);
  assert.equal(indexingPause.isPaused(root), true, "a build must park background indexing");

  const done = await awaitDevTaskRun(build.runId);
  assert.equal(done?.status, "done");
  assert.equal(indexingPause.isPaused(root), false, "indexing resumes once the build exits");
});

test("standing lint does not pause indexing", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "larry-pause-lint-"));
  t.after(async () => {
    indexingPause.reset();
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(join(root, ".larry"));
  await writeFile(
    join(root, DEV_TASKS_FILE_REL),
    JSON.stringify({
      preBuild: `"${process.execPath}" -e "setTimeout(() => {}, 200)"`,
      tasks: { build: { command: "echo build" } },
    }),
  );

  const lint = await runDevTask(null, root, PRE_BUILD_TASK_ID);
  assert.ok(lint.ok);
  assert.equal(indexingPause.isPaused(root), false);
  await awaitDevTaskRun(lint.runId);
});
