import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSessionDb, upsertSessionRow } from "../../session/db/index.js";
import type { BackgroundTaskCompletionEvent } from "../../shared/backgroundTasks.js";
import { BackgroundTaskManager } from "./manager.js";
import { deriveTaskLabel, extractLocalUrls, stripAnsi } from "./urlDetector.js";

function seedSession(db: ReturnType<typeof openSessionDb>, id: string): void {
  upsertSessionRow(db, {
    id,
    type: "agent",
    title: "Test session",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    status: "idle",
    progressText: "",
    model: "test-model",
    providerId: "test",
    workspaceId: "ws-1",
    workspacePath: process.cwd(),
    pinned: false,
    archived: false,
    archivedAt: null,
    contextUsage: { usedTokens: 0 },
    messages: [],
    plan: null,
  });
}

describe("urlDetector", () => {
  it("strips ANSI colors and normalizes 0.0.0.0 to localhost", () => {
    const sample = "\x1b[32m  ➜  Local:   \x1b[36mhttp://0.0.0.0:5173/\x1b[0m and http://127.0.0.1:8080/api.";
    assert.equal(stripAnsi(sample).includes("\x1b"), false);
    assert.deepEqual(extractLocalUrls(sample), [
      "http://localhost:5173/",
      "http://127.0.0.1:8080/api",
    ]);
  });

  it("derives readable short labels from commands", () => {
    assert.equal(deriveTaskLabel("PORT=3000 npm run dev -- --port 5173"), "npm run dev");
    assert.equal(deriveTaskLabel("python3 -m http.server 8000"), "python3 http.server");
    assert.equal(deriveTaskLabel("ffmpeg -i a.mov b.mp4", "FFmpeg 1080p"), "FFmpeg 1080p");
  });
});

describe("BackgroundTaskManager", () => {
  it("settles fast commands synchronously within waitMs without creating a background task", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jb-bg-fast-"));
    const db = openSessionDb(dir);
    try {
      seedSession(db, "s1");
      const manager = new BackgroundTaskManager({ db, appDataRoot: dir });
      const res = await manager.start({
        sessionId: "s1",
        command: `${JSON.stringify(process.execPath)} -e "console.log('quick-ok')"`,
        cwd: dir,
        waitMs: 4000,
      });
      assert.equal(res.ok, true);
      if (!res.ok) return;
      assert.equal(res.settledEarly, true);
      if (!res.settledEarly) return;
      assert.equal(res.exitCode, 0);
      assert.match(res.stdout, /quick-ok/);
      assert.equal(manager.list("s1").length, 0);
      manager.shutdown();
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("promotes long tasks, detects URLs, supports stdin, persists to SQLite, and notifies on completion", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jb-bg-live-"));
    const db = openSessionDb(dir);
    const completions: BackgroundTaskCompletionEvent[] = [];
    let powerGuardCount = 0;
    try {
      seedSession(db, "s1");
      const manager = new BackgroundTaskManager({
        db,
        appDataRoot: dir,
        onTaskCompleted: (ev) => completions.push(ev),
        acquirePowerGuard: () => { powerGuardCount += 1; },
        releasePowerGuard: () => { powerGuardCount -= 1; },
      });

      const script = [
        "console.log('Listening on http://127.0.0.1:4321/');",
        "process.stdin.setEncoding('utf8');",
        "process.stdin.on('data', (d) => {",
        "  if (d.trim() === 'quit') { console.log('bye-from-stdin'); process.exit(0); }",
        "});",
      ].join(" ");

      const started = await manager.start({
        sessionId: "s1",
        command: `${JSON.stringify(process.execPath)} -e ${JSON.stringify(script)}`,
        cwd: dir,
        kind: "job",
        label: "Interactive worker",
        waitMs: 300,
      });
      assert.equal(started.ok, true);
      if (!started.ok || started.settledEarly) return;

      assert.equal(started.summary.status, "running");
      assert.equal(started.summary.label, "Interactive worker");
      assert.equal(powerGuardCount, 1);

      // Give output a short moment if not already captured in waitMs
      await new Promise((r) => setTimeout(r, 150));
      const liveSummary = manager.get(started.summary.id);
      assert.ok(liveSummary);
      assert.deepEqual(liveSummary.detectedUrls, ["http://127.0.0.1:4321/"]);

      const sent = manager.sendInput(started.summary.id, "quit");
      assert.equal(sent.ok, true);

      const finished = await manager.waitForExit(started.summary.id, 4000);
      assert.ok(finished);
      assert.equal(finished.status, "done");
      assert.equal(finished.exitCode, 0);
      assert.equal(powerGuardCount, 0);
      assert.equal(completions.length, 1);
      assert.match(completions[0]!.outputTail, /bye-from-stdin/);

      const logRead = manager.readLog(started.summary.id);
      assert.equal(logRead.ok, true);
      if (logRead.ok) {
        assert.match(logRead.content, /Listening on http:\/\/127\.0\.0\.1:4321/);
        assert.match(logRead.content, /bye-from-stdin/);
      }

      // Persisted across new manager instance
      const manager2 = new BackgroundTaskManager({ db, appDataRoot: dir });
      const persisted = manager2.list("s1");
      assert.equal(persisted.length, 1);
      assert.equal(persisted[0]!.status, "done");

      manager.shutdown();
      manager2.shutdown();
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("stops daemons cleanly without firing failure notification and marks leftover running rows interrupted on restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jb-bg-stop-"));
    const db = openSessionDb(dir);
    const completions: BackgroundTaskCompletionEvent[] = [];
    try {
      seedSession(db, "s1");
      const manager = new BackgroundTaskManager({
        db,
        appDataRoot: dir,
        onTaskCompleted: (ev) => completions.push(ev),
      });
      const started = await manager.start({
        sessionId: "s1",
        command: `${JSON.stringify(process.execPath)} -e "setInterval(() => {}, 10000)"`,
        cwd: dir,
        kind: "daemon",
        cleanup: "turn",
        waitMs: 120,
      });
      assert.equal(started.ok, true);
      if (!started.ok || started.settledEarly) return;

      const stoppedCount = manager.stopSessionTasks("s1", { cleanup: "turn" });
      assert.equal(stoppedCount, 1);
      const exited = await manager.waitForExit(started.summary.id, 4000);
      assert.ok(exited);
      assert.equal(exited.status, "stopped");
      assert.equal(completions.length, 0);

      // Simulate an unclean crash leaving a running row in SQLite
      db.prepare("UPDATE background_tasks SET status = 'running', ended_at = NULL WHERE id = ?").run(
        started.summary.id,
      );
      const restarted = new BackgroundTaskManager({ db, appDataRoot: dir });
      const afterRestart = restarted.get(started.summary.id);
      assert.equal(afterRestart?.status, "interrupted");

      manager.shutdown();
      restarted.shutdown();
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
