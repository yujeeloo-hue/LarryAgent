import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSessionDb, upsertSessionRow } from "../../session/db/index.js";
import { BackgroundTaskManager } from "../../main/backgroundTasks/manager.js";
import { ToolReturnCode } from "../../session/returnCodes.js";
import type { ToolExecuteContext } from "../types.js";
import { runShellHandler } from "./runShell.js";
import { backgroundTaskDefinition, backgroundTaskHandler } from "./backgroundTask.js";

function makeContext(
  manager: BackgroundTaskManager,
  cwd: string,
  overrides: Partial<ToolExecuteContext> = {},
): ToolExecuteContext {
  return {
    workspacePath: cwd,
    sessionId: "s1",
    fullPermissionsEnabled: true,
    backgroundTasks: {
      start: (input) => manager.start(input),
      list: (sid) => manager.list(sid),
      get: (id) => manager.get(id),
      readLog: (id, opts) => manager.readLog(id, opts),
      sendInput: (id, input, opts) => manager.sendInput(id, input, opts),
      stop: (id) => manager.stop(id, "tool"),
    },
    ...overrides,
  };
}

function seedSession(db: ReturnType<typeof openSessionDb>, id: string): void {
  upsertSessionRow(db, {
    id,
    type: "agent",
    title: "Tool test",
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

describe("exec_command(background=true) & background_task tool", () => {
  it("blocks background tasks from subagents", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jb-bg-tool-sub-"));
    const db = openSessionDb(dir);
    try {
      seedSession(db, "s1");
      const manager = new BackgroundTaskManager({ db, appDataRoot: dir });
      const res = await runShellHandler(
        { command: "echo hi", background: true },
        makeContext(manager, dir, { subagentTurn: true }),
      );
      assert.equal(res.returnCode, ToolReturnCode.PermissionDenied);
      manager.shutdown();
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("starts a background task, lists, reads logs, sends input, and stops via background_task", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jb-bg-tool-"));
    const db = openSessionDb(dir);
    try {
      seedSession(db, "s1");
      const manager = new BackgroundTaskManager({ db, appDataRoot: dir });
      const ctx = makeContext(manager, dir);

      const script =
        "console.log('ready http://localhost:4545'); process.stdin.setEncoding('utf8'); process.stdin.on('data', d => console.log('echo:' + d.trim())); setInterval(() => {}, 10000);";
      const started = await runShellHandler(
        {
          command: `${JSON.stringify(process.execPath)} -e ${JSON.stringify(script)}`,
          background: true,
          kind: "daemon",
          label: "Test server",
          wait_ms: 300,
        },
        ctx,
      );
      assert.equal(started.returnCode, ToolReturnCode.Success);
      const startText = started.content[0]?.type === "text" ? started.content[0].text : "";
      const idMatch = /task_id (bg_[a-f0-9]+)/.exec(startText);
      assert.ok(idMatch, `expected task_id in output: ${startText}`);
      const taskId = idMatch[1]!;

      const listed = await backgroundTaskHandler({ action: "list" }, ctx);
      assert.equal(listed.returnCode, ToolReturnCode.Success);
      assert.match(listed.content[0]?.type === "text" ? listed.content[0].text : "", new RegExp(taskId));

      const sent = await backgroundTaskHandler({ action: "send_input", task_id: taskId, input: "ping" }, ctx);
      assert.equal(sent.returnCode, ToolReturnCode.Success);
      await new Promise((r) => setTimeout(r, 150));

      const logs = await backgroundTaskHandler({ action: "logs", task_id: taskId }, ctx);
      assert.equal(logs.returnCode, ToolReturnCode.Success);
      assert.match(logs.content[0]?.type === "text" ? logs.content[0].text : "", /echo:ping/);

      const stopped = await backgroundTaskHandler({ action: "stop", task_id: taskId }, ctx);
      assert.equal(stopped.returnCode, ToolReturnCode.Success);
      const exited = await manager.waitForExit(taskId, 4000);
      assert.equal(exited?.status, "stopped");

      assert.equal(backgroundTaskDefinition.name, "background_task");
      manager.shutdown();
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
