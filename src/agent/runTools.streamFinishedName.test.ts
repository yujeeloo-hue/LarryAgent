import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import type {
  StreamEvent,
  StreamToolFinishedEvent,
} from "../llm/streamEvents.js";
import { configureUserMemoryRoot } from "../memory/store.js";
import type {
  JsonObject,
  Session,
  ToolCallPart,
} from "../session/types.js";
import { configurePromptDefaults } from "../settings/promptDefaults.js";
import { openSessionDb } from "../session/db/openDb.js";
import { configureToolStats, setToolStatsEnabled } from "../toolStats/recorder.js";
import { ToolReturnCode } from "../session/returnCodes.js";
import type { PermissionGateState } from "../tools/types.js";
import { registerBuiltins } from "../tools/index.js";
import { runTools } from "./runTools.js";

let userDataDir = "";
let wsDir = "";

before(async () => {
  registerBuiltins();
  userDataDir = await mkdtemp(join(tmpdir(), "runtools-finished-"));
  configureUserMemoryRoot(userDataDir);
  configurePromptDefaults(join(process.cwd(), "resources", "prompts"));
  wsDir = await mkdtemp(join(tmpdir(), "runtools-finished-ws-"));
});

after(async () => {
  if (userDataDir) {
    await rm(userDataDir, { recursive: true, force: true });
  }
  if (wsDir) {
    await rm(wsDir, { recursive: true, force: true });
  }
});

function makeSession(): Session {
  const now = Date.now();
  return {
    id: "runtools-finished-sess",
    type: "agent",
    title: "tool_finished name",
    createdAt: now,
    updatedAt: now,
    status: "running",
    progressText: "",
    messages: [],
    model: "mock-model",
    providerId: "mock",
    workspaceId: "ws1",
    workspacePath: wsDir,
    pinned: false,
    archived: false,
    archivedAt: null,
    contextUsage: { usedTokens: 0 },
    plan: null,
    planDoc: null,
  };
}

function makeCall(
  id: string,
  name: string,
  args: JsonObject,
  argumentsRaw: string,
): ToolCallPart {
  return {
    type: "tool_call",
    id,
    name,
    status: "pending",
    arguments: args,
    argumentsRaw,
  };
}

function finishedEvents(events: StreamEvent[]): StreamToolFinishedEvent[] {
  return events.filter(
    (event): event is StreamToolFinishedEvent => event.type === "tool_finished",
  );
}

describe("runTools tool_finished name", () => {
  it("carries write_file on the success path", async () => {
    const session = makeSession();
    const events: StreamEvent[] = [];
    let n = 0;
    const args = { path: join(wsDir, "note.txt"), content: "hello" };
    const result = await runTools({
      session,
      assistantMessageId: "m-1",
      toolCalls: [makeCall("call-write-1", "write_file", args, JSON.stringify(args))],
      gate: { fullPermissionsEnabled: true } as PermissionGateState,
      createId: () => `id-${++n}`,
      onEvent: (event) => {
        events.push(event);
      },
    });

    assert.equal(result.cancelled, false);
    assert.equal(result.toolFailureCount, 0, "write_file should succeed");

    const finished = finishedEvents(events);
    assert.equal(finished.length, 1);
    assert.ok(finished[0], "tool_finished present");
    assert.equal(finished[0].id, "call-write-1");
    assert.equal(finished[0].name, "write_file");
  });

  it("carries the called name on pre-execution denial paths", async () => {
    const session = makeSession();
    const events: StreamEvent[] = [];
    let n = 0;
    const args = { path: join(wsDir, "note.txt") };
    const result = await runTools({
      session,
      assistantMessageId: "m-2",
      toolCalls: [
        makeCall("call-edit-1", "edit_file", args, "{not json"),
      ],
      gate: { fullPermissionsEnabled: true } as PermissionGateState,
      createId: () => `id-${++n}`,
      onEvent: (event) => {
        events.push(event);
      },
    });

    assert.equal(result.cancelled, false);
    assert.ok(result.toolFailureCount > 0, "invalid args should fail");

    const finished = finishedEvents(events);
    assert.equal(finished.length, 1);
    assert.ok(finished[0], "tool_finished present");
    assert.equal(finished[0].name, "edit_file");
  });

  it("unwraps JSON-stringified tool_call arguments and attributes deferred schema errors to the target tool", async () => {
    const db = openSessionDb(userDataDir);
    configureToolStats({ db, enabled: true });
    try {
      const session = makeSession();
      const events: StreamEvent[] = [];
      let n = 0;
      const stringArgsPayload = {
        name: "get_workspace_path",
        arguments: JSON.stringify({}),
      };
      const badSchemaPayload = {
        name: "patch_skill",
        arguments: { name: "demo", unexpected_field: true },
      };
      const directToolPayload = {
        name: "read_file",
        arguments: { path: join(wsDir, "note.txt") },
      };
      const unknownToolPayload = {
        name: "definitely_nonexistent_tool",
        arguments: {},
      };
      const result = await runTools({
        session,
        assistantMessageId: "m-3",
        toolCalls: [
          makeCall("call-bridge-str", "tool_call", stringArgsPayload, JSON.stringify(stringArgsPayload)),
          makeCall("call-bridge-bad", "tool_call", badSchemaPayload, JSON.stringify(badSchemaPayload)),
          makeCall("call-bridge-direct", "tool_call", directToolPayload, JSON.stringify(directToolPayload)),
          makeCall("call-bridge-unknown", "tool_call", unknownToolPayload, JSON.stringify(unknownToolPayload)),
        ],
        gate: { fullPermissionsEnabled: true } as PermissionGateState,
        createId: () => `id-${++n}`,
        onEvent: (event) => {
          events.push(event);
        },
      });

      assert.equal(result.cancelled, false);
      const toolResults = session.messages
        .filter((m) => m.role === "tool")
        .flatMap((m) => m.parts)
        .filter((p) => p.type === "tool_result");
      const byId = new Map(toolResults.map((p) => [p.toolCallId, p]));
      assert.equal(byId.get("call-bridge-str")?.returnCode, ToolReturnCode.Success);
      assert.equal(byId.get("call-bridge-bad")?.returnCode, ToolReturnCode.InvalidArguments);
      assert.match(JSON.stringify(byId.get("call-bridge-direct")?.content), /already directly available/);
      assert.equal(byId.get("call-bridge-unknown")?.returnCode, ToolReturnCode.NotFound);
      assert.match(JSON.stringify(byId.get("call-bridge-unknown")?.content), /Unknown tool/);

      const finished = finishedEvents(events);
      assert.equal(finished.find((e) => e.id === "call-bridge-bad")?.name, "patch_skill");

      const badStat = db
        .prepare("SELECT name, status, reason FROM tool_invocations WHERE tool_call_id = ?")
        .get("call-bridge-bad") as { name: string; status: string; reason: string } | undefined;
      assert.deepEqual(
        badStat ? { ...badStat } : undefined,
        {
          name: "patch_skill",
          status: "invalid",
          reason: "invalid_arguments_schema",
        },
      );
    } finally {
      setToolStatsEnabled(false);
      db.close();
    }
  });
});
