import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { CocoRepository } from "./repository.js";
import type { CocoJob, CocoLegacyRun, CocoSchedule, CocoScheduleRun, CocoWork } from "./types.js";

test("migrates legacy rule records and fields to schedule records idempotently", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE coco_records(kind TEXT NOT NULL,id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(kind,id));
  CREATE INDEX coco_legacy_history ON coco_records(kind,json_extract(payload,'$.ruleId'),json_extract(payload,'$.startedAt'),id);`);

  const insert = db.prepare("INSERT INTO coco_records(kind,id,payload) VALUES(?,?,?)");
  insert.run("rule", "s1", JSON.stringify({ id: "s1", name: "Daily check", objective: "Check status", mode: "fixed", scope: { all: true, workspaceIds: [], excludedWorkspaceIds: [] }, enabled: true, confirmed: true, fullPermissions: true, providerId: "", cadence: { kind: "day", time: "09:00" }, acceptance: [], nextRunAt: 1000, createdAt: 100 }));
  insert.run("ruleRun", "sr1", JSON.stringify({ id: "sr1", source: "rule", ruleId: "s1", ruleName: "Daily check", startedAt: 200, endedAt: 300, status: "planned", attempts: 1, workIds: ["w1"] }));
  insert.run("work", "w1", JSON.stringify({ id: "w1", goalId: "g1", title: "Work", objective: "Do it", workspaceId: "p1", status: "queued", priority: 50, dependsOn: [], steps: [], acceptance: [], deliverables: [], ruleIds: ["s1"], revision: 1, repairs: 0, fullPermissions: true, providerId: "", createdAt: 200, updatedAt: 250, summary: "", timeline: [] }));
  insert.run("workRevision", "w1:1", JSON.stringify({ id: "w1:1", workId: "w1", ruleIds: ["s1"] }));
  insert.run("legacyRun", "lr1", JSON.stringify({ id: "lr1", ruleId: "s1", status: "succeeded", startedAt: 50, endedAt: 60 }));
  insert.run("job", "j1", JSON.stringify({ id: "j1", kind: "rule", ruleId: "s1", status: "queued", createdAt: 400 }));

  const repo = new CocoRepository(db);
  assert.equal(repo.list("rule").length, 0);
  assert.equal(repo.list("ruleRun").length, 0);

  const schedule = repo.get<CocoSchedule>("schedule", "s1");
  assert.equal(schedule?.name, "Daily check");

  const run = repo.get<CocoScheduleRun>("scheduleRun", "sr1");
  assert.equal(run?.source, "schedule");
  assert.equal(run?.scheduleId, "s1");
  assert.equal(run?.scheduleName, "Daily check");
  assert.equal((run as unknown as Record<string, unknown>).ruleId, undefined);
  assert.equal((run as unknown as Record<string, unknown>).ruleName, undefined);

  const work = repo.get<CocoWork>("work", "w1");
  assert.deepEqual(work?.scheduleIds, ["s1"]);
  assert.equal((work as unknown as Record<string, unknown>).ruleIds, undefined);

  const revision = repo.get<Record<string, unknown>>("workRevision", "w1:1");
  assert.deepEqual(revision?.scheduleIds, ["s1"]);
  assert.equal(revision?.ruleIds, undefined);

  const history = repo.history("s1");
  assert.equal(history.runs.length, 1);
  assert.equal((history.runs[0] as CocoLegacyRun).scheduleId, "s1");
  assert.equal((history.runs[0] as unknown as Record<string, unknown>).ruleId, undefined);

  const job = repo.get<CocoJob>("job", "j1");
  assert.equal(job?.kind, "schedule");
  assert.equal(job?.scheduleId, "s1");
  assert.equal((job as unknown as Record<string, unknown>).ruleId, undefined);

  const reopened = new CocoRepository(db);
  assert.equal(reopened.list<CocoSchedule>("schedule").length, 1);
  assert.equal(reopened.list<CocoScheduleRun>("scheduleRun").length, 1);
  assert.deepEqual(reopened.get<CocoWork>("work", "w1")?.scheduleIds, ["s1"]);
  db.close();
});

test("textOnlyChatMessageIds matches assistant chat messages and list cache invalidates on mutations", () => {
  const db = new DatabaseSync(":memory:");
  const repo = new CocoRepository(db);

  repo.put("message", { id: "chat-a1", role: "assistant", text: "hello", at: 1 });
  repo.put("message", { id: "chat-a2", role: "assistant", text: "wake", origin: "wake", goalId: "g1", at: 2 });
  repo.put("message", { id: "chat-a3", role: "assistant", text: "goal", goalId: "g2", at: 3 });
  repo.put("message", { id: "chat-u1", role: "user", text: "hi", at: 4 });
  repo.put("message", { id: "other-1", role: "assistant", text: "other", at: 5 });

  assert.deepEqual(repo.textOnlyChatMessageIds(), ["a1", "a2"]);

  repo.put("message", { id: "chat-a4", role: "assistant", text: "again", at: 6 });
  assert.deepEqual(repo.textOnlyChatMessageIds(), ["a1", "a2", "a4"]);

  repo.remove("message", "chat-a1");
  assert.deepEqual(repo.textOnlyChatMessageIds(), ["a2", "a4"]);

  const firstList = repo.list<{ id: string }>("message");
  firstList.reverse();
  assert.deepEqual(
    repo.list<{ id: string }>("message").map(m => m.id),
    ["chat-a2", "chat-a3", "chat-u1", "other-1", "chat-a4"],
  );

  assert.throws(() => {
    repo.transaction(() => {
      repo.put("message", { id: "chat-rollback", role: "assistant", text: "nope", at: 7 });
      throw new Error("boom");
    });
  });
  assert.deepEqual(repo.textOnlyChatMessageIds(), ["a2", "a4"]);

  repo.transaction(() => {
    db.prepare("INSERT INTO coco_records(kind,id,payload) VALUES(?,?,?)").run(
      "message",
      "chat-raw",
      JSON.stringify({ id: "chat-raw", role: "assistant", text: "raw", at: 8 }),
    );
  });
  assert.deepEqual(repo.textOnlyChatMessageIds(), ["a2", "a4", "raw"]);
  db.close();
});
