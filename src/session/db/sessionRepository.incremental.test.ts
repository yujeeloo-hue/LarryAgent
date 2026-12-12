import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openSessionDb, type SessionDatabase } from "./openDb.js";
import {
  deleteSession,
  loadSessionMessages,
  upsertSession,
} from "./sessionRepository.js";
import type { Message, ModelResponsePart, Session, ToolCallPart } from "../types.js";

function withTempDb(run: (db: SessionDatabase) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "jellybot-inc-upsert-"));
  const db = openSessionDb(dir);
  try {
    run(db);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function makeSession(id: string, messages: Message[]): Session {
  return {
    id,
    type: "agent",
    title: "Test",
    createdAt: 1000,
    updatedAt: 1000,
    status: "idle",
    progressText: "",
    messages,
    model: "m",
    providerId: "p",
    workspaceId: "w",
    workspacePath: "/tmp",
    pinned: false,
    archived: false,
    archivedAt: null,
    contextUsage: { usedTokens: 0 },
    plan: null,
    planDoc: null,
    pendingUserAsk: null,
    composerRunMode: null,
    composerFsmGraphId: null,
    composerInfinite: null,
    reasoningEffort: null,
    fsmLastGraphMode: null,
    fsmLastGraphId: null,
    fsmLastNodeId: null,
    fsmLastNodeAt: null,
    fsmBlackboard: null,
    phase: null,
  };
}

function totalChanges(db: SessionDatabase): number {
  const row = db.prepare("SELECT total_changes() AS c").get() as { c: number };
  return Number(row.c);
}

test("upsertSession incrementally inserts appended messages without rewriting history", () => {
  withTempDb((db) => {
    const initial: Message[] = Array.from({ length: 200 }, (_, i) => ({
      id: `m-${i}`,
      role: i % 2 === 0 ? "user" : "assistant",
      createdAt: 1000 + i,
      parts: [{ type: "text", text: `message body ${i}` }],
    }));
    const session = makeSession("s-inc", initial);
    upsertSession(db, session);

    const beforeNoop = totalChanges(db);
    session.updatedAt = 2000;
    upsertSession(db, session);
    assert.equal(totalChanges(db) - beforeNoop, 1);

    const beforeAppend = totalChanges(db);
    session.messages.push({
      id: "m-200",
      role: "assistant",
      createdAt: 2001,
      parts: [{ type: "text", text: "appended" }],
    });
    upsertSession(db, session);
    assert.equal(totalChanges(db) - beforeAppend, 2);

    const loaded = loadSessionMessages(db, "s-inc");
    assert.equal(loaded.length, 201);
    assert.equal(loaded[200]?.id, "m-200");
    assert.deepEqual(loaded[200]?.parts, [{ type: "text", text: "appended" }]);
  });
});

test("upsertSession detects in-place part mutations on text, tool_call, and model_response", () => {
  withTempDb((db) => {
    const textPart = { type: "text" as const, text: "hello" };
    const toolCall: ToolCallPart = {
      type: "tool_call",
      id: "tc-1",
      name: "read_file",
      status: "running",
      arguments: { path: "/a" },
      argumentsRaw: '{"path":"/a"}',
    };
    const modelResponse: ModelResponsePart = {
      type: "model_response",
      providerScope: "openai:gpt",
      responseId: "resp-1",
      status: "in_progress",
      stored: true,
      output: [],
      resumeFrom: {
        providerScope: "openai:gpt",
        responseId: "resp-0",
        status: "completed",
        stored: true,
        output: [],
      },
    };
    const session = makeSession("s-mut", [
      { id: "m-0", role: "user", createdAt: 1, parts: [{ type: "text", text: "q" }] },
      { id: "m-1", role: "assistant", createdAt: 2, parts: [textPart, toolCall, modelResponse] },
    ]);
    upsertSession(db, session);

    textPart.text += " world";
    toolCall.status = "done";
    modelResponse.status = "completed";
    modelResponse.stored = false;
    modelResponse.resumeFrom!.stored = false;
    modelResponse.output = [{ type: "message" }];

    const before = totalChanges(db);
    upsertSession(db, session);
    assert.equal(totalChanges(db) - before, 2);

    const loaded = loadSessionMessages(db, "s-mut");
    assert.equal(loaded[1]?.parts[0]?.type, "text");
    assert.equal((loaded[1]?.parts[0] as { text: string }).text, "hello world");
    assert.equal((loaded[1]?.parts[1] as ToolCallPart).status, "done");
    const loadedResp = loaded[1]?.parts[2] as ModelResponsePart;
    assert.equal(loadedResp.status, "completed");
    assert.equal(loadedResp.stored, false);
    assert.equal(loadedResp.resumeFrom?.stored, false);
    assert.deepEqual(loadedResp.output, [{ type: "message" }]);
  });
});

test("upsertSession handles removed messages, position shifts, and external DB changes", () => {
  withTempDb((db) => {
    const messages: Message[] = [
      { id: "m-0", role: "user", createdAt: 1, parts: [{ type: "text", text: "a" }] },
      {
        id: "m-1",
        role: "system",
        createdAt: 2,
        parts: [
          {
            type: "context_compaction",
            id: "c-1",
            summary: "old",
            fromMessageId: "m-0",
            toMessageId: "m-0",
            usedTokensBefore: 100,
            usedTokensAfter: 50,
          },
        ],
      },
      { id: "m-2", role: "assistant", createdAt: 3, parts: [{ type: "text", text: "b" }] },
      { id: "m-3", role: "user", createdAt: 4, parts: [{ type: "text", text: "c" }] },
    ];
    const session = makeSession("s-shift", messages);
    upsertSession(db, session);

    session.messages.splice(1, 1);
    upsertSession(db, session);

    let loaded = loadSessionMessages(db, "s-shift");
    assert.deepEqual(
      loaded.map((m) => m.id),
      ["m-0", "m-2", "m-3"],
    );

    db.prepare("DELETE FROM messages WHERE session_id = ? AND id = ?").run("s-shift", "m-2");
    upsertSession(db, session);

    loaded = loadSessionMessages(db, "s-shift");
    assert.deepEqual(
      loaded.map((m) => m.id),
      ["m-0", "m-2", "m-3"],
    );

    assert.equal(deleteSession(db, "s-shift"), true);
    upsertSession(db, session);
    assert.equal(loadSessionMessages(db, "s-shift").length, 3);
  });
});

test("loadSessionMessages seeds incremental cache so first checkpoint after restart avoids full rewrite", () => {
  const dir = mkdtempSync(join(tmpdir(), "jellybot-inc-hydrate-"));
  try {
    const db1 = openSessionDb(dir);
    const messages: Message[] = Array.from({ length: 100 }, (_, i) => ({
      id: `h-${i}`,
      role: i % 2 === 0 ? "user" : "assistant",
      createdAt: 1000 + i,
      parts: [{ type: "text", text: `hydrated ${i}` }],
    }));
    upsertSession(db1, makeSession("s-hydrate", messages));
    db1.close();

    const db2 = openSessionDb(dir);
    try {
      const hydrated = loadSessionMessages(db2, "s-hydrate");
      const session = makeSession("s-hydrate", hydrated);
      session.messages.push({
        id: "h-100",
        role: "assistant",
        createdAt: 2000,
        parts: [{ type: "text", text: "after restart" }],
      });
      const before = totalChanges(db2);
      upsertSession(db2, session);
      assert.equal(totalChanges(db2) - before, 2);
      assert.equal(loadSessionMessages(db2, "s-hydrate").length, 101);
    } finally {
      db2.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
