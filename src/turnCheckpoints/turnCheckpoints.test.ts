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

  it("cascades out-of-order revert and re-apply across later/earlier turns while syncing statuses", async () => {
    const { workspace, db, blobRoot } = makeSandbox();
    await mkdir(workspace, { recursive: true });
    const fileA = join(workspace, "a.ts");
    const fileX = join(workspace, "x.ts");
    const fileB = join(workspace, "b.ts");
    await writeFile(fileA, "v0\n");
    await writeFile(fileX, "x0\n");
    await writeFile(fileB, "b0\n");

    const rec1 = createTurnCheckpointRecorder({
      db,
      blobRoot,
      sessionId: "sess-1",
      anchorMessageId: "msg-t1",
    });
    await writeFileHandler({ path: fileA, content: "v1\n" }, makeToolCtx(workspace, rec1));
    await writeFileHandler({ path: fileX, content: "x1\n" }, makeToolCtx(workspace, rec1));
    await rec1.finalize();

    const rec2 = createTurnCheckpointRecorder({
      db,
      blobRoot,
      sessionId: "sess-1",
      anchorMessageId: "msg-t2",
    });
    await writeFileHandler({ path: fileA, content: "v2\n" }, makeToolCtx(workspace, rec2));
    await writeFileHandler({ path: fileB, content: "b1\n" }, makeToolCtx(workspace, rec2));
    await rec2.finalize();

    const rec3 = createTurnCheckpointRecorder({
      db,
      blobRoot,
      sessionId: "sess-1",
      anchorMessageId: "msg-t3",
    });
    await writeFileHandler({ path: fileA, content: "v3\n" }, makeToolCtx(workspace, rec3));
    await rec3.finalize();

    // Pre-check on Turn 1 aborts with later_turn cascade info and accurate cleanCount.
    const aborted = await applyTurnCheckpoint({
      db,
      blobRoot,
      workspacePath: workspace,
      fullPermissionsEnabled: false,
      request: {
        sessionId: "sess-1",
        turnAnchorMessageId: "msg-t1",
        direction: "revert",
        conflictPolicy: "abort",
      },
    });
    assert.equal(aborted.ok, false);
    assert.equal(aborted.abortedForConflicts, true);
    assert.equal(aborted.cleanCount, 1);
    assert.equal(aborted.cascadeTurnCount, 2);
    assert.equal(aborted.conflicts.length, 1);
    assert.equal(aborted.conflicts[0]!.relativePath, "a.ts");
    assert.equal(aborted.conflicts[0]!.reason, "later_turn");
    assert.equal(aborted.conflicts[0]!.cascadeTurnCount, 2);
    assert.deepEqual(aborted.conflicts[0]!.cascadeAnchorIds, ["msg-t2", "msg-t3"]);
    assert.equal(await readFile(fileA, "utf8"), "v3\n");
    assert.equal(await readFile(fileX, "utf8"), "x1\n");

    // Skip reverts only unaffected x.ts; a.ts and later turns stay active.
    const skipped = await applyTurnCheckpoint({
      db,
      blobRoot,
      workspacePath: workspace,
      fullPermissionsEnabled: false,
      request: {
        sessionId: "sess-1",
        turnAnchorMessageId: "msg-t1",
        direction: "revert",
        conflictPolicy: "skip",
      },
    });
    assert.equal(skipped.ok, true);
    assert.equal(skipped.appliedCount, 1);
    assert.equal(skipped.skippedConflictCount, 1);
    assert.equal(await readFile(fileX, "utf8"), "x0\n");
    assert.equal(await readFile(fileA, "utf8"), "v3\n");

    // Cascade reverts remaining a.ts across Turns 3 -> 2 -> 1 without trashing and keeps Turn 2's b.ts active.
    const changedAnchors: string[] = [];
    const trashed: string[] = [];
    const cascaded = await applyTurnCheckpoint({
      db,
      blobRoot,
      workspacePath: workspace,
      fullPermissionsEnabled: false,
      request: {
        sessionId: "sess-1",
        turnAnchorMessageId: "msg-t1",
        direction: "revert",
        conflictPolicy: "cascade",
      },
      trashItem: async (p) => {
        trashed.push(p);
        rmSync(p, { force: true });
      },
      onChanged: (evt) => changedAnchors.push(evt.turnAnchorMessageId),
    });
    assert.equal(cascaded.ok, true);
    assert.equal(cascaded.appliedCount, 1);
    assert.equal(cascaded.cascadeTurnCount, 2);
    assert.equal(cascaded.trashedCount, 0);
    assert.equal(trashed.length, 0);
    assert.equal(await readFile(fileA, "utf8"), "v0\n");
    assert.equal(await readFile(fileB, "utf8"), "b1\n");
    assert.deepEqual(new Set(changedAnchors), new Set(["msg-t1", "msg-t2", "msg-t3"]));
    assert.equal(cascaded.updatedCheckpoints?.length, 3);

    const s1 = getTurnCheckpointSummary(db, blobRoot, "sess-1", "msg-t1", workspace)!;
    const s2 = getTurnCheckpointSummary(db, blobRoot, "sess-1", "msg-t2", workspace)!;
    const s3 = getTurnCheckpointSummary(db, blobRoot, "sess-1", "msg-t3", workspace)!;
    assert.equal(s1.files.find((f) => f.name === "a.ts")!.status, "reverted");
    assert.equal(s2.files.find((f) => f.name === "a.ts")!.status, "reverted");
    assert.equal(s2.files.find((f) => f.name === "b.ts")!.status, "active");
    assert.equal(s3.files.find((f) => f.name === "a.ts")!.status, "reverted");

    // Pending revert notice deduplicates a.ts across cascaded turns.
    const notice = listPendingTurnRevertNotices(db, "sess-1", workspace)!;
    assert.equal(notice.text.match(/- a\.ts/g)?.length, 1);
    acknowledgeTurnRevertNotices(db, notice.ackKeys);
    assert.equal(listPendingTurnRevertNotices(db, "sess-1", workspace), null);

    // Out-of-order Re-apply on Turn 3 detects earlier reverted Turns 1 and 2 and cascades forward cleanly.
    const reapplyAbort = await applyTurnCheckpoint({
      db,
      blobRoot,
      workspacePath: workspace,
      fullPermissionsEnabled: false,
      request: {
        sessionId: "sess-1",
        turnAnchorMessageId: "msg-t3",
        direction: "reapply",
        conflictPolicy: "abort",
      },
    });
    assert.equal(reapplyAbort.ok, false);
    assert.equal(reapplyAbort.abortedForConflicts, true);
    assert.equal(reapplyAbort.cascadeTurnCount, 2);
    assert.equal(reapplyAbort.conflicts[0]!.reason, "earlier_turn");
    assert.deepEqual(reapplyAbort.conflicts[0]!.cascadeAnchorIds, ["msg-t1", "msg-t2"]);

    const reapplied = await applyTurnCheckpoint({
      db,
      blobRoot,
      workspacePath: workspace,
      fullPermissionsEnabled: false,
      request: {
        sessionId: "sess-1",
        turnAnchorMessageId: "msg-t3",
        direction: "reapply",
        conflictPolicy: "cascade",
      },
    });
    assert.equal(reapplied.ok, true);
    assert.equal(reapplied.cascadeTurnCount, 2);
    assert.equal(await readFile(fileA, "utf8"), "v3\n");
    assert.equal(
      getTurnCheckpointSummary(db, blobRoot, "sess-1", "msg-t1", workspace)!.files.find(
        (f) => f.name === "a.ts",
      )!.status,
      "active",
    );
    assert.equal(
      getTurnCheckpointSummary(db, blobRoot, "sess-1", "msg-t2", workspace)!.files.find(
        (f) => f.name === "a.ts",
      )!.status,
      "active",
    );
    assert.equal(
      getTurnCheckpointSummary(db, blobRoot, "sess-1", "msg-t3", workspace)!.files.find(
        (f) => f.name === "a.ts",
      )!.status,
      "active",
    );
    db.close();
  });

  it("blocks cascade when external drift exists and syncs later turns on overwrite", async () => {
    const { workspace, db, blobRoot } = makeSandbox();
    await mkdir(workspace, { recursive: true });
    const fileA = join(workspace, "drift-chain.ts");
    await writeFile(fileA, "v0\n");

    const rec1 = createTurnCheckpointRecorder({
      db,
      blobRoot,
      sessionId: "sess-1",
      anchorMessageId: "msg-d1",
    });
    await writeFileHandler({ path: fileA, content: "v1\n" }, makeToolCtx(workspace, rec1));
    await rec1.finalize();

    const rec2 = createTurnCheckpointRecorder({
      db,
      blobRoot,
      sessionId: "sess-1",
      anchorMessageId: "msg-d2",
    });
    await writeFileHandler({ path: fileA, content: "v2\n" }, makeToolCtx(workspace, rec2));
    await rec2.finalize();

    // External edit on top of Turn 2
    await writeFile(fileA, "manual-edit\n");

    const aborted = await applyTurnCheckpoint({
      db,
      blobRoot,
      workspacePath: workspace,
      fullPermissionsEnabled: false,
      request: {
        sessionId: "sess-1",
        turnAnchorMessageId: "msg-d1",
        direction: "revert",
        conflictPolicy: "abort",
      },
    });
    assert.equal(aborted.abortedForConflicts, true);
    assert.equal(aborted.cascadeTurnCount, 1);
    assert.equal(aborted.conflicts[0]!.reason, "modified");
    assert.equal(aborted.conflicts[0]!.cascadeTurnCount, 1);

    // Pure cascade policy MUST still abort when external drift is present.
    const blockedCascade = await applyTurnCheckpoint({
      db,
      blobRoot,
      workspacePath: workspace,
      fullPermissionsEnabled: false,
      request: {
        sessionId: "sess-1",
        turnAnchorMessageId: "msg-d1",
        direction: "revert",
        conflictPolicy: "cascade",
      },
    });
    assert.equal(blockedCascade.ok, false);
    assert.equal(blockedCascade.abortedForConflicts, true);
    assert.equal(await readFile(fileA, "utf8"), "manual-edit\n");

    // Overwrite moves manual edit to trash, restores v0, and marks BOTH Turn 1 and Turn 2 reverted.
    const trashed: string[] = [];
    const overwritten = await applyTurnCheckpoint({
      db,
      blobRoot,
      workspacePath: workspace,
      fullPermissionsEnabled: false,
      request: {
        sessionId: "sess-1",
        turnAnchorMessageId: "msg-d1",
        direction: "revert",
        conflictPolicy: "overwrite",
      },
      trashItem: async (p) => {
        trashed.push(p);
        rmSync(p, { force: true });
      },
    });
    assert.equal(overwritten.ok, true);
    assert.equal(overwritten.trashedCount, 1);
    assert.equal(trashed.length, 1);
    assert.equal(overwritten.cascadeTurnCount, 1);
    assert.equal(await readFile(fileA, "utf8"), "v0\n");
    assert.equal(
      getTurnCheckpointSummary(db, blobRoot, "sess-1", "msg-d1", workspace)!.files[0]!.status,
      "reverted",
    );
    assert.equal(
      getTurnCheckpointSummary(db, blobRoot, "sess-1", "msg-d2", workspace)!.files[0]!.status,
      "reverted",
    );
    db.close();
  });

  it("detects external edit made between turns during cascade pre-check", async () => {
    const { workspace, db, blobRoot } = makeSandbox();
    await mkdir(workspace, { recursive: true });
    const fileA = join(workspace, "between.ts");
    await writeFile(fileA, "v0\n");

    const rec1 = createTurnCheckpointRecorder({
      db,
      blobRoot,
      sessionId: "sess-1",
      anchorMessageId: "msg-b1",
    });
    await writeFileHandler({ path: fileA, content: "v1\n" }, makeToolCtx(workspace, rec1));
    await rec1.finalize();

    // Manual edit between Turn 1 and Turn 2
    await writeFile(fileA, "v1-manual\n");

    const rec2 = createTurnCheckpointRecorder({
      db,
      blobRoot,
      sessionId: "sess-1",
      anchorMessageId: "msg-b2",
    });
    await writeFileHandler({ path: fileA, content: "v2\n" }, makeToolCtx(workspace, rec2));
    await rec2.finalize();

    const blocked = await applyTurnCheckpoint({
      db,
      blobRoot,
      workspacePath: workspace,
      fullPermissionsEnabled: false,
      request: {
        sessionId: "sess-1",
        turnAnchorMessageId: "msg-b1",
        direction: "revert",
        conflictPolicy: "cascade",
      },
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.abortedForConflicts, true);
    assert.equal(blocked.conflicts[0]!.reason, "modified");
    assert.equal(blocked.conflicts[0]!.cascadeTurnCount, 1);
    db.close();
  });

  it("does not silently bypass cascade via matchesTarget when a later turn deleted an added file", async () => {
    const { workspace, db, blobRoot } = makeSandbox();
    await mkdir(workspace, { recursive: true });
    const fileFoo = join(workspace, "foo.ts");

    const rec1 = createTurnCheckpointRecorder({
      db,
      blobRoot,
      sessionId: "sess-1",
      anchorMessageId: "msg-ad1",
    });
    await writeFileHandler({ path: fileFoo, content: "hello\n" }, makeToolCtx(workspace, rec1));
    await rec1.finalize();

    const rec2 = createTurnCheckpointRecorder({
      db,
      blobRoot,
      sessionId: "sess-1",
      anchorMessageId: "msg-ad2",
    });
    await patchHandler(
      {
        mode: "patch",
        patch: "*** Begin Patch\n*** Delete File: foo.ts\n*** End Patch",
      },
      makeToolCtx(workspace, rec2),
    );
    await rec2.finalize();
    assert.equal(existsSync(fileFoo), false);

    // Reverting Turn 1 MUST detect Turn 2 instead of silently marking Turn 1 reverted via matchesTarget.
    const aborted = await applyTurnCheckpoint({
      db,
      blobRoot,
      workspacePath: workspace,
      fullPermissionsEnabled: false,
      request: {
        sessionId: "sess-1",
        turnAnchorMessageId: "msg-ad1",
        direction: "revert",
        conflictPolicy: "abort",
      },
    });
    assert.equal(aborted.ok, false);
    assert.equal(aborted.abortedForConflicts, true);
    assert.equal(aborted.cascadeTurnCount, 1);
    assert.equal(aborted.conflicts[0]!.reason, "later_turn");

    const cascaded = await applyTurnCheckpoint({
      db,
      blobRoot,
      workspacePath: workspace,
      fullPermissionsEnabled: false,
      request: {
        sessionId: "sess-1",
        turnAnchorMessageId: "msg-ad1",
        direction: "revert",
        conflictPolicy: "cascade",
      },
    });
    assert.equal(cascaded.ok, true);
    assert.equal(existsSync(fileFoo), false);
    assert.equal(
      getTurnCheckpointSummary(db, blobRoot, "sess-1", "msg-ad1", workspace)!.files[0]!.status,
      "reverted",
    );
    assert.equal(
      getTurnCheckpointSummary(db, blobRoot, "sess-1", "msg-ad2", workspace)!.files[0]!.status,
      "reverted",
    );

    // Re-applying Turn 1 alone cleanly recreates foo.ts while Turn 2 stays reverted.
    const reappliedT1 = await applyTurnCheckpoint({
      db,
      blobRoot,
      workspacePath: workspace,
      fullPermissionsEnabled: false,
      request: {
        sessionId: "sess-1",
        turnAnchorMessageId: "msg-ad1",
        direction: "reapply",
        conflictPolicy: "abort",
      },
    });
    assert.equal(reappliedT1.ok, true);
    assert.equal(await readFile(fileFoo, "utf8"), "hello\n");
    assert.equal(
      getTurnCheckpointSummary(db, blobRoot, "sess-1", "msg-ad2", workspace)!.files[0]!.status,
      "reverted",
    );
    db.close();
  });

  it("transitively cascades across cross-turn renames without leaving duplicate files", async () => {
    const { workspace, db, blobRoot } = makeSandbox();
    await mkdir(workspace, { recursive: true });
    const oldPath = join(workspace, "old.ts");
    const midPath = join(workspace, "mid.ts");
    await writeFile(oldPath, "v0\n");

    const rec1 = createTurnCheckpointRecorder({
      db,
      blobRoot,
      sessionId: "sess-1",
      anchorMessageId: "msg-m1",
    });
    await writeFileHandler({ path: oldPath, content: "v1\n" }, makeToolCtx(workspace, rec1));
    await rec1.finalize();

    const rec2 = createTurnCheckpointRecorder({
      db,
      blobRoot,
      sessionId: "sess-1",
      anchorMessageId: "msg-m2",
    });
    const movePatch = [
      "*** Begin Patch",
      "*** Update File: old.ts",
      "@@",
      "-v1",
      "+v2",
      "*** Move File: old.ts -> mid.ts",
      "*** End Patch",
    ].join("\n");
    assert.equal(
      (await patchHandler({ mode: "patch", patch: movePatch }, makeToolCtx(workspace, rec2)))
        .returnCode,
      0,
    );
    await rec2.finalize();

    const rec3 = createTurnCheckpointRecorder({
      db,
      blobRoot,
      sessionId: "sess-1",
      anchorMessageId: "msg-m3",
    });
    await writeFileHandler({ path: midPath, content: "v3\n" }, makeToolCtx(workspace, rec3));
    await rec3.finalize();

    const aborted = await applyTurnCheckpoint({
      db,
      blobRoot,
      workspacePath: workspace,
      fullPermissionsEnabled: false,
      request: {
        sessionId: "sess-1",
        turnAnchorMessageId: "msg-m1",
        direction: "revert",
        conflictPolicy: "abort",
      },
    });
    assert.equal(aborted.abortedForConflicts, true);
    assert.equal(aborted.cascadeTurnCount, 2);
    assert.deepEqual(aborted.conflicts[0]!.cascadeAnchorIds, ["msg-m2", "msg-m3"]);

    const reverted = await applyTurnCheckpoint({
      db,
      blobRoot,
      workspacePath: workspace,
      fullPermissionsEnabled: false,
      request: {
        sessionId: "sess-1",
        turnAnchorMessageId: "msg-m1",
        direction: "revert",
        conflictPolicy: "cascade",
      },
    });
    assert.equal(reverted.ok, true);
    assert.equal(await readFile(oldPath, "utf8"), "v0\n");
    assert.equal(existsSync(midPath), false);
    assert.equal(
      getTurnCheckpointSummary(db, blobRoot, "sess-1", "msg-m1", workspace)!.files[0]!.status,
      "reverted",
    );
    assert.equal(
      getTurnCheckpointSummary(db, blobRoot, "sess-1", "msg-m2", workspace)!.files[0]!.status,
      "reverted",
    );
    assert.equal(
      getTurnCheckpointSummary(db, blobRoot, "sess-1", "msg-m3", workspace)!.files[0]!.status,
      "reverted",
    );

    // Cascade re-apply from Turn 3 restores the entire chain cleanly.
    const reapplied = await applyTurnCheckpoint({
      db,
      blobRoot,
      workspacePath: workspace,
      fullPermissionsEnabled: false,
      request: {
        sessionId: "sess-1",
        turnAnchorMessageId: "msg-m3",
        direction: "reapply",
        conflictPolicy: "cascade",
      },
    });
    assert.equal(reapplied.ok, true);
    assert.equal(reapplied.cascadeTurnCount, 2);
    assert.equal(existsSync(oldPath), false);
    assert.equal(await readFile(midPath, "utf8"), "v3\n");
    assert.equal(
      getTurnCheckpointSummary(db, blobRoot, "sess-1", "msg-m1", workspace)!.files[0]!.status,
      "active",
    );
    assert.equal(
      getTurnCheckpointSummary(db, blobRoot, "sess-1", "msg-m2", workspace)!.files[0]!.status,
      "active",
    );
    assert.equal(
      getTurnCheckpointSummary(db, blobRoot, "sess-1", "msg-m3", workspace)!.files[0]!.status,
      "active",
    );
    db.close();
  });

  it("surfaces external drift on a later turn's renamed destination and cleans up both paths on overwrite", async () => {
    const { workspace, db, blobRoot } = makeSandbox();
    await mkdir(workspace, { recursive: true });
    const oldPath = join(workspace, "orig.ts");
    const newPath = join(workspace, "moved.ts");
    await writeFile(oldPath, "v0\n");

    const rec1 = createTurnCheckpointRecorder({
      db,
      blobRoot,
      sessionId: "sess-1",
      anchorMessageId: "msg-md1",
    });
    await writeFileHandler({ path: oldPath, content: "v1\n" }, makeToolCtx(workspace, rec1));
    await rec1.finalize();

    const rec2 = createTurnCheckpointRecorder({
      db,
      blobRoot,
      sessionId: "sess-1",
      anchorMessageId: "msg-md2",
    });
    const movePatch = [
      "*** Begin Patch",
      "*** Update File: orig.ts",
      "@@",
      "-v1",
      "+v2",
      "*** Move File: orig.ts -> moved.ts",
      "*** End Patch",
    ].join("\n");
    assert.equal(
      (await patchHandler({ mode: "patch", patch: movePatch }, makeToolCtx(workspace, rec2)))
        .returnCode,
      0,
    );
    await rec2.finalize();

    await writeFile(newPath, "v2-manual\n");

    const aborted = await applyTurnCheckpoint({
      db,
      blobRoot,
      workspacePath: workspace,
      fullPermissionsEnabled: false,
      request: {
        sessionId: "sess-1",
        turnAnchorMessageId: "msg-md1",
        direction: "revert",
        conflictPolicy: "abort",
      },
    });
    assert.equal(aborted.abortedForConflicts, true);
    assert.equal(aborted.cascadeTurnCount, 1);
    assert.equal(
      aborted.conflicts.some((c) => c.relativePath === "orig.ts" && c.reason === "later_turn"),
      true,
    );
    assert.equal(
      aborted.conflicts.some((c) => c.relativePath === "moved.ts" && c.reason === "modified"),
      true,
    );

    const trashed: string[] = [];
    const overwritten = await applyTurnCheckpoint({
      db,
      blobRoot,
      workspacePath: workspace,
      fullPermissionsEnabled: false,
      request: {
        sessionId: "sess-1",
        turnAnchorMessageId: "msg-md1",
        direction: "revert",
        conflictPolicy: "overwrite",
      },
      trashItem: async (p) => {
        trashed.push(p);
        rmSync(p, { force: true });
      },
    });
    assert.equal(overwritten.ok, true);
    assert.equal(overwritten.trashedCount, 1);
    assert.deepEqual(trashed, [newPath]);
    assert.equal(existsSync(newPath), false);
    assert.equal(await readFile(oldPath, "utf8"), "v0\n");
    assert.equal(
      getTurnCheckpointSummary(db, blobRoot, "sess-1", "msg-md1", workspace)!.files[0]!.status,
      "reverted",
    );
    assert.equal(
      getTurnCheckpointSummary(db, blobRoot, "sess-1", "msg-md2", workspace)!.files[0]!.status,
      "reverted",
    );
    db.close();
  });
});
