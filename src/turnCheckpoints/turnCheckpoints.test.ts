import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { openSessionDb, upsertSession } from "../session/db/index.js";
import type { Session } from "../session/types.js";
import { collectModifiedFilesFromMessages } from "../renderer/src/screens/conversation/turnModifiedFiles.js";
import { patchHandler } from "../tools/builtin/patch.js";
import { writeFileHandler } from "../tools/builtin/writeFile.js";
import type { ToolExecuteContext } from "../tools/types.js";
import {
  acknowledgeTurnRevertNotices,
  applyTurnCheckpoint,
  createTurnCheckpointRecorder,
  getTurnCheckpointFileDiff,
  getTurnCheckpointSummary,
  listPendingTurnRevertNotices,
  listTurnCheckpointsForSession,
  MAX_CHECKPOINT_SNAPSHOT_BYTES,
  runTurnCheckpointGc,
  turnCheckpointBlobRoot,
} from "./index.js";

const tempDirs: string[] = [];

function makeSandbox() {
  const root = mkdtempSync(join(tmpdir(), "jellybot-turn-cp-"));
  tempDirs.push(root);
  const appData = join(root, "appdata");
  const workspace = join(root, "workspace");
  const db = openSessionDb(appData);
  const blobRoot = turnCheckpointBlobRoot(appData);
  const session: Session = {
    id: "sess-1",
    type: "agent",
    source: "app",
    title: "Test",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    status: "completed",
    progressText: "",
    model: "test",
    providerId: "test",
    workspaceId: "ws-1",
    workspacePath: workspace,
    pinned: false,
    messages: [],
    contextUsage: { usedTokens: 0 },
  };
  upsertSession(db, session);
  return { root, appData, workspace, db, blobRoot, session };
}

function makeToolCtx(
  workspacePath: string,
  turnCheckpoint: ReturnType<typeof createTurnCheckpointRecorder>,
): ToolExecuteContext {
  return {
    workspacePath,
    sessionId: "sess-1",
    fullPermissionsEnabled: false,
    turnCheckpoint,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("turnCheckpoints", () => {
  it("records write_file add (cleaning empty created dirs) and multiple edits preserving earliest before-image", async () => {
    const { workspace, db, blobRoot } = makeSandbox();
    await mkdir(workspace, { recursive: true });
    const existing = join(workspace, "app.ts");
    const originalBytes = Buffer.from("line1\r\nline2\r\n", "utf8");
    await writeFile(existing, originalBytes);

    const added = join(workspace, "nested", "deep", "created.ts");
    const recorder = createTurnCheckpointRecorder({
      db,
      blobRoot,
      sessionId: "sess-1",
      anchorMessageId: "msg-1",
    });
    const ctx = makeToolCtx(workspace, recorder);

    const r1 = await writeFileHandler({ path: added, content: "export const x = 1;\n" }, ctx);
    assert.equal(r1.returnCode, 0);
    const r2 = await patchHandler(
      { path: existing, old_string: "line2", new_string: "line2-a" },
      ctx,
    );
    assert.equal(r2.returnCode, 0);
    const r3 = await patchHandler(
      { path: existing, old_string: "line2-a", new_string: "line2-b" },
      ctx,
    );
    assert.equal(r3.returnCode, 0);
    recorder.markShellRan();

    assert.equal(await recorder.finalize(), true);
    const summary = getTurnCheckpointSummary(db, blobRoot, "sess-1", "msg-1", workspace);
    assert.ok(summary);
    assert.equal(summary.ranShell, true);
    assert.equal(summary.files.length, 2);

    const editedEntry = summary.files.find((f) => f.name === "app.ts")!;
    assert.equal(editedEntry.action, "edited");
    assert.equal(editedEntry.insertions, 1);
    assert.equal(editedEntry.deletions, 1);

    const diff = await getTurnCheckpointFileDiff(
      db,
      blobRoot,
      "sess-1",
      "msg-1",
      editedEntry.pathKey,
    );
    assert.equal(diff.before, "line1\r\nline2\r\n");
    assert.equal(diff.after, "line1\r\nline2-b\r\n");

    const rev = await applyTurnCheckpoint({
      db,
      blobRoot,
      workspacePath: workspace,
      fullPermissionsEnabled: false,
      request: {
        sessionId: "sess-1",
        turnAnchorMessageId: "msg-1",
        direction: "revert",
        conflictPolicy: "abort",
      },
    });
    assert.equal(rev.ok, true);
    assert.equal(rev.appliedCount, 2);
    assert.equal(existsSync(added), false);
    assert.equal(existsSync(join(workspace, "nested")), false);
    assert.deepEqual(await readFile(existing), originalBytes);

    const notice = listPendingTurnRevertNotices(db, "sess-1", workspace);
    assert.ok(notice);
    assert.match(notice.text, /Reverted by user:/);
    assert.match(notice.text, /app\.ts/);

    const reapply = await applyTurnCheckpoint({
      db,
      blobRoot,
      workspacePath: workspace,
      fullPermissionsEnabled: false,
      request: {
        sessionId: "sess-1",
        turnAnchorMessageId: "msg-1",
        direction: "reapply",
        conflictPolicy: "abort",
      },
    });
    assert.equal(reapply.ok, true);
    assert.equal(existsSync(added), true);
    assert.equal(await readFile(existing, "utf8"), "line1\r\nline2-b\r\n");
    // Revert followed by Re-apply before next user turn produces zero pending notice.
    assert.equal(listPendingTurnRevertNotices(db, "sess-1", workspace), null);
    db.close();
  });

  it("handles V4A delete and move atomically and folds net no-op files", async () => {
    const { workspace, db, blobRoot } = makeSandbox();
    await mkdir(workspace, { recursive: true });
    const oldMove = join(workspace, "old.ts");
    const newMove = join(workspace, "sub", "new.ts");
    const doomed = join(workspace, "remove.ts");
    const transient = join(workspace, "temp.ts");
    await writeFile(oldMove, "export const v = 1;\n", "utf8");
    await writeFile(doomed, "bye\n", "utf8");

    const recorder = createTurnCheckpointRecorder({
      db,
      blobRoot,
      sessionId: "sess-1",
      anchorMessageId: "msg-2",
    });
    const ctx = makeToolCtx(workspace, recorder);

    const v4a = [
      "*** Begin Patch",
      "*** Update File: old.ts",
      "@@",
      "-export const v = 1;",
      "+export const v = 2;",
      "*** Move File: old.ts -> sub/new.ts",
      "*** Delete File: remove.ts",
      "*** Add File: temp.ts",
      "+ephemeral",
      "*** End Patch",
    ].join("\n");
    assert.equal((await patchHandler({ mode: "patch", patch: v4a }, ctx)).returnCode, 0);
    const delTemp = [
      "*** Begin Patch",
      "*** Delete File: temp.ts",
      "*** End Patch",
    ].join("\n");
    assert.equal((await patchHandler({ mode: "patch", patch: delTemp }, ctx)).returnCode, 0);
    await recorder.finalize();

    const summary = getTurnCheckpointSummary(db, blobRoot, "sess-1", "msg-2", workspace)!;
    assert.equal(summary.files.length, 2);
    const moved = summary.files.find((f) => f.action === "moved")!;
    assert.equal(moved.movedFromRelative, "old.ts");
    assert.equal(moved.relativePath, "sub/new.ts");
    assert.equal(moved.insertions, 1);
    assert.equal(moved.deletions, 1);
    const deleted = summary.files.find((f) => f.action === "deleted")!;
    assert.equal(deleted.existsOnDisk, false);

    // Row-level revert on moved row restores source and removes destination together.
    const revMove = await applyTurnCheckpoint({
      db,
      blobRoot,
      workspacePath: workspace,
      fullPermissionsEnabled: false,
      request: {
        sessionId: "sess-1",
        turnAnchorMessageId: "msg-2",
        pathKeys: [moved.pathKey],
        direction: "revert",
        conflictPolicy: "abort",
      },
    });
    assert.equal(revMove.ok, true);
    assert.equal(await readFile(oldMove, "utf8"), "export const v = 1;\n");
    assert.equal(existsSync(newMove), false);
    assert.equal(existsSync(doomed), false);

    const notice = listPendingTurnRevertNotices(db, "sess-1", workspace)!;
    assert.match(notice.text, /old\.ts -> sub\/new\.ts/);
    acknowledgeTurnRevertNotices(db, notice.ackKeys);
    assert.equal(listPendingTurnRevertNotices(db, "sess-1", workspace), null);
    db.close();
  });

  it("detects disk drift and dirty editor conflicts, supports skip and overwrite-with-trash", async () => {
    const { workspace, db, blobRoot } = makeSandbox();
    await mkdir(workspace, { recursive: true });
    const fClean = join(workspace, "clean.ts");
    const fDrift = join(workspace, "drift.ts");
    const fDirty = join(workspace, "dirty.ts");
    await writeFile(fClean, "a0\n");
    await writeFile(fDrift, "b0\n");
    await writeFile(fDirty, "c0\n");

    const recorder = createTurnCheckpointRecorder({
      db,
      blobRoot,
      sessionId: "sess-1",
      anchorMessageId: "msg-3",
    });
    const ctx = makeToolCtx(workspace, recorder);
    await writeFileHandler({ path: fClean, content: "a1\n" }, ctx);
    await writeFileHandler({ path: fDrift, content: "b1\n" }, ctx);
    await writeFileHandler({ path: fDirty, content: "c1\n" }, ctx);
    await recorder.finalize();

    await writeFile(fDrift, "user-edit\n");

    const aborted = await applyTurnCheckpoint({
      db,
      blobRoot,
      workspacePath: workspace,
      fullPermissionsEnabled: false,
      request: {
        sessionId: "sess-1",
        turnAnchorMessageId: "msg-3",
        direction: "revert",
        conflictPolicy: "abort",
        dirtyPaths: [fDirty],
      },
    });
    assert.equal(aborted.ok, false);
    assert.equal(aborted.abortedForConflicts, true);
    assert.equal(aborted.conflicts.length, 2);
    assert.equal(await readFile(fClean, "utf8"), "a1\n");

    const skipped = await applyTurnCheckpoint({
      db,
      blobRoot,
      workspacePath: workspace,
      fullPermissionsEnabled: false,
      request: {
        sessionId: "sess-1",
        turnAnchorMessageId: "msg-3",
        direction: "revert",
        conflictPolicy: "skip",
        dirtyPaths: [fDirty],
      },
    });
    assert.equal(skipped.ok, true);
    assert.equal(skipped.appliedCount, 1);
    assert.equal(skipped.skippedConflictCount, 2);
    assert.equal(await readFile(fClean, "utf8"), "a0\n");
    assert.equal(await readFile(fDrift, "utf8"), "user-edit\n");

    const trashed: string[] = [];
    const forced = await applyTurnCheckpoint({
      db,
      blobRoot,
      workspacePath: workspace,
      fullPermissionsEnabled: false,
      request: {
        sessionId: "sess-1",
        turnAnchorMessageId: "msg-3",
        direction: "revert",
        conflictPolicy: "overwrite",
        dirtyPaths: [fDirty],
      },
      trashItem: async (abs) => {
        trashed.push(abs);
      },
    });
    assert.equal(forced.ok, true);
    assert.equal(forced.appliedCount, 2);
    assert.equal(forced.trashedCount, 2);
    assert.equal(trashed.length, 2);
    assert.equal(await readFile(fDrift, "utf8"), "b0\n");
    assert.equal(await readFile(fDirty, "utf8"), "c0\n");
    db.close();
  });

  it("marks files larger than MAX_CHECKPOINT_SNAPSHOT_BYTES as too_large and prunes expired checkpoints via GC", async () => {
    const { workspace, db, blobRoot } = makeSandbox();
    await mkdir(workspace, { recursive: true });
    const huge = join(workspace, "huge.txt");
    await writeFile(huge, Buffer.alloc(MAX_CHECKPOINT_SNAPSHOT_BYTES + 16, 0x61));

    const recorder = createTurnCheckpointRecorder({
      db,
      blobRoot,
      sessionId: "sess-1",
      anchorMessageId: "msg-4",
    });
    const ctx = makeToolCtx(workspace, recorder);
    await writeFileHandler({ path: huge, content: "small-now\n" }, ctx);
    await recorder.finalize();

    const summary = getTurnCheckpointSummary(db, blobRoot, "sess-1", "msg-4", workspace)!;
    assert.equal(summary.files[0]!.skipReason, "too_large");

    const diff = await getTurnCheckpointFileDiff(
      db,
      blobRoot,
      "sess-1",
      "msg-4",
      summary.files[0]!.pathKey,
    );
    assert.equal(diff.tooLarge, true);

    const gc = await runTurnCheckpointGc({
      db,
      blobRoot,
      now: Date.now() + 31 * 24 * 60 * 60 * 1000,
    });
    assert.equal(gc.prunedCheckpoints, 1);
    assert.equal(listTurnCheckpointsForSession(db, blobRoot, "sess-1", workspace).length, 0);
    db.close();
  });

  it("includes generate_image attachment outputs in collectModifiedFilesFromMessages", () => {
    const files = collectModifiedFilesFromMessages([
      {
        role: "assistant",
        parts: [
          {
            type: "tool_call",
            id: "img-1",
            name: "generate_image",
            arguments: { prompt: "a cat" },
          },
        ],
      },
      {
        role: "tool",
        parts: [
          {
            type: "tool_result",
            toolCallId: "img-1",
            returnCode: 0,
            content: [
              {
                type: "attachment",
                kind: "image",
                uri: "file:///tmp/out/hero.png",
                name: "hero.png",
                mimeType: "image/png",
              },
            ],
          },
        ],
      },
    ]);
    assert.equal(files.length, 1);
    assert.equal(files[0]!.name, "hero.png");
    assert.equal(files[0]!.action, "created");
  });

  it("persists after-blob immediately so mid-turn external edits do not fabricate full-file deletions", async () => {
    const { workspace, db, blobRoot } = makeSandbox();
    await mkdir(workspace, { recursive: true });
    const target = join(workspace, "Actor.cpp");
    const lines = Array.from({ length: 120 }, (_, i) => `int Line${i} = ${i};`).join("\r\n") + "\r\n";
    await writeFile(target, lines, "utf8");

    const recorder = createTurnCheckpointRecorder({
      db,
      blobRoot,
      sessionId: "sess-1",
      anchorMessageId: "msg-midturn",
    });
    const ctx = makeToolCtx(workspace, recorder);
    const patched = await patchHandler(
      { path: target, old_string: "int Line50 = 50;", new_string: "int Line50 = 999;" },
      ctx,
    );
    assert.equal(patched.returnCode, 0);

    // Simulate run_shell or an external formatter modifying the file before finalize().
    await writeFile(target, lines.replace("int Line50 = 50;", "int Line50 = 1000; // formatted"), "utf8");
    recorder.markShellRan();
    assert.equal(await recorder.finalize(), true);

    const summary = getTurnCheckpointSummary(db, blobRoot, "sess-1", "msg-midturn", workspace)!;
    assert.equal(summary.files.length, 1);
    assert.equal(summary.files[0]!.insertions, 1);
    assert.equal(summary.files[0]!.deletions, 1);
    assert.equal(summary.files[0]!.canReapply, true);

    const diff = await getTurnCheckpointFileDiff(
      db,
      blobRoot,
      "sess-1",
      "msg-midturn",
      summary.files[0]!.pathKey,
    );
    assert.equal(diff.missing, undefined);
    assert.match(diff.after, /Line50 = 999;/);
    db.close();
  });

  it("suppresses line stats when a stored snapshot blob is missing", async () => {
    const { workspace, db, blobRoot } = makeSandbox();
    await mkdir(workspace, { recursive: true });
    const target = join(workspace, "MissingBlob.cpp");
    await writeFile(target, "a\nb\nc\nd\n", "utf8");

    const recorder = createTurnCheckpointRecorder({
      db,
      blobRoot,
      sessionId: "sess-1",
      anchorMessageId: "msg-missing",
    });
    const ctx = makeToolCtx(workspace, recorder);
    await writeFileHandler({ path: target, content: "a\nb2\nc\nd\n" }, ctx);
    await recorder.finalize();

    const row = db
      .prepare(`SELECT after_hash FROM turn_checkpoint_files WHERE checkpoint_id IN (SELECT id FROM turn_checkpoints WHERE turn_anchor_message_id = ?)`)
      .get("msg-missing") as { after_hash: string };
    rmSync(join(blobRoot, `${row.after_hash}.gz`), { force: true });
    db.prepare(`UPDATE turn_checkpoint_files SET insertions = 0, deletions = 4`).run();

    const summary = getTurnCheckpointSummary(db, blobRoot, "sess-1", "msg-missing", workspace)!;
    assert.equal(summary.files[0]!.insertions, 0);
    assert.equal(summary.files[0]!.deletions, 0);
    assert.equal(summary.files[0]!.canReapply, false);
    db.close();
  });
});
