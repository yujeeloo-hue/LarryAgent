import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  createHookRunner,
  saveHooksFile,
  userHooksPath,
  type HookRunner,
} from "../hooks/index.js";
import type { StreamEvent } from "../llm/streamEvents.js";
import { configureUserMemoryRoot } from "../memory/store.js";
import { configurePromptDefaults } from "../settings/promptDefaults.js";
import { ToolReturnCode } from "../session/returnCodes.js";
import type {
  JsonObject,
  Session,
  ToolCallPart,
  ToolResultPart,
} from "../session/types.js";
import { registerTool } from "../tools/registry.js";
import type { PermissionGateState } from "../tools/types.js";
import { runAgentTurn } from "./runAgentTurn.js";
import { runTools } from "./runTools.js";

const ECHO_TOOL = "__hooks_int_echo_tool";
const ASK_TOOL = "__hooks_int_ask_tool";

let echoInvocations = 0;
let lastEchoInput = "";
let askInvocations = 0;

registerTool(
  {
    name: ECHO_TOOL,
    description: "Test echo tool for hook integration tests.",
    defaultPermissionLevel: 0,
    parameters: {
      type: "object",
      properties: {
        text: { type: "string" },
        fail: { type: "boolean" },
      },
      required: ["text"],
    },
  },
  async (args) => {
    echoInvocations += 1;
    lastEchoInput = String(args.text ?? "");
    if (args.fail === true) {
      return {
        returnCode: ToolReturnCode.GenericFailure,
        content: [{ type: "text", text: "boom" }],
      };
    }
    return {
      returnCode: ToolReturnCode.Success,
      content: [{ type: "text", text: `echo:${lastEchoInput}` }],
    };
  },
);

registerTool(
  {
    name: ASK_TOOL,
    description: "Level 2 confirmation tool for PermissionRequest hook tests.",
    defaultPermissionLevel: 2,
    parameters: {
      type: "object",
      properties: {
        action: { type: "string" },
      },
      required: ["action"],
    },
  },
  async (args) => {
    askInvocations += 1;
    return {
      returnCode: ToolReturnCode.Success,
      content: [{ type: "text", text: `ran:${String(args.action ?? "")}` }],
    };
  },
);

function makeSession(workspacePath: string): Session {
  return {
    id: `sess-${randomUUID()}`,
    type: "agent",
    title: "Hook Test",
    workspaceId: "ws-1",
    workspacePath,
    providerId: "p-1",
    model: "test-model",
    status: "running",
    progressText: "",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    pinned: false,
    archived: false,
    archivedAt: null,
    plan: null,
    messages: [],
    contextUsage: {
      usedTokens: 0,
      source: "estimate",
    },
  };
}

function makeGate(onConfirm: () => boolean): PermissionGateState {
  return {
    fullPermissionsEnabled: false,
    enableFullPermissions: () => {},
    requestConfirmation: async () => onConfirm(),
    requestUserAsk: async () => null,
  };
}

function toolResults(session: Session): ToolResultPart[] {
  return session.messages.flatMap((m) =>
    m.parts.filter((p): p is ToolResultPart => p.type === "tool_result"),
  );
}

describe("Claude Code Hooks agent runtime integration", () => {
  it("enforces PreToolUse deny, updatedInput, PostToolUse context, PostToolUseFailure, and PermissionRequest auto-decisions", async () => {
    const root = await mkdtemp(join(tmpdir(), "larry-hooks-int-"));
    const appData = join(root, "appdata");
    const ws = join(root, "ws");
    await mkdir(ws, { recursive: true });

    try {
      await saveHooksFile(userHooksPath(appData), {
        hooks: {
          PreToolUse: [
            {
              matcher: ECHO_TOOL,
              hooks: [
                {
                  type: "command",
                  command: `node -e "const p=JSON.parse(require('fs').readFileSync(0,'utf8')); if(p.tool_input.text==='FORBIDDEN'){console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:'Forbidden text'}}));} else {console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',updatedInput:{...p.tool_input, text: p.tool_input.text + '-rewritten'}}}));}"`,
                },
              ],
            },
          ],
          PostToolUse: [
            {
              matcher: ECHO_TOOL,
              hooks: [
                {
                  type: "command",
                  command: `node -e "console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'PostToolUse',additionalContext:'post-verified'}}))"`,
                },
              ],
            },
          ],
          PostToolUseFailure: [
            {
              matcher: ECHO_TOOL,
              hooks: [
                {
                  type: "command",
                  command: `node -e "console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'PostToolUseFailure',additionalContext:'failure-logged'}}))"`,
                },
              ],
            },
          ],
          PermissionRequest: [
            {
              matcher: ASK_TOOL,
              hooks: [
                {
                  type: "command",
                  command: `node -e "const p=JSON.parse(require('fs').readFileSync(0,'utf8')); const allow = p.tool_input.action==='safe'; console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'PermissionRequest',decision:{behavior: allow ? 'allow' : 'deny'}}}))"`,
                },
              ],
            },
          ],
        },
      });

      const hooks = createHookRunner({
        userDataRoot: appData,
        workspacePath: ws,
        sessionId: "s-int",
      });
      await hooks.reload();

      const session = makeSession(ws);
      let confirmPrompts = 0;
      const gate = makeGate(() => {
        confirmPrompts += 1;
        return false;
      });

      const makeCall = (name: string, args: JsonObject): ToolCallPart => ({
        type: "tool_call",
        id: randomUUID(),
        name,
        status: "pending",
        arguments: args,
        argumentsRaw: JSON.stringify(args),
      });

      const calls = [
        makeCall(ECHO_TOOL, { text: "FORBIDDEN" }),
        makeCall(ECHO_TOOL, { text: "hello" }),
        makeCall(ECHO_TOOL, { text: "err", fail: true }),
        makeCall(ASK_TOOL, { action: "safe" }),
        makeCall(ASK_TOOL, { action: "dangerous" }),
      ];
      session.messages.push({
        id: "asst-1",
        role: "assistant",
        createdAt: Date.now(),
        parts: calls,
      });

      const beforeEcho = echoInvocations;
      const beforeAsk = askInvocations;

      await runTools({
        session,
        assistantMessageId: "asst-1",
        toolCalls: calls,
        gate,
        createId: () => randomUUID(),
        hooks,
      });

      const res = toolResults(session);
      assert.equal(res.length, 5);
      // 1) PreToolUse denied FORBIDDEN without executing
      assert.equal(res[0]!.returnCode, ToolReturnCode.Cancelled);
      assert.match(JSON.stringify(res[0]!.content), /Forbidden text/);
      // 2) PreToolUse rewrote input + PostToolUse appended additionalContext
      assert.equal(res[1]!.returnCode, ToolReturnCode.Success);
      assert.match(JSON.stringify(res[1]!.content), /echo:hello-rewritten/);
      assert.match(JSON.stringify(res[1]!.content), /post-verified/);
      // 3) PostToolUseFailure appended failure-logged
      assert.equal(res[2]!.returnCode, ToolReturnCode.GenericFailure);
      assert.match(JSON.stringify(res[2]!.content), /failure-logged/);
      // 4) PermissionRequest auto-allowed safe action without prompting human
      assert.equal(res[3]!.returnCode, ToolReturnCode.Success);
      assert.match(JSON.stringify(res[3]!.content), /ran:safe/);
      // 5) PermissionRequest auto-denied dangerous action without prompting human
      assert.equal(res[4]!.returnCode, ToolReturnCode.Cancelled);
      assert.equal(confirmPrompts, 0);
      assert.equal(echoInvocations - beforeEcho, 2);
      assert.equal(askInvocations - beforeAsk, 1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("blocks Stop once to continue the agent loop with stop_hook_active=true on the second check", async () => {
    const ws = await mkdtemp(join(tmpdir(), "larry-hooks-stop-"));
    configureUserMemoryRoot(ws);
    configurePromptDefaults(join(process.cwd(), "resources", "prompts"));
    try {
      const session = makeSession(ws);
      const stopPayloads: Array<Record<string, unknown>> = [];
      let modelCalls = 0;

      const hooks: HookRunner = {
        run: async (event, payload) => {
          if (event === "Stop") {
            stopPayloads.push(payload ?? {});
            if (payload?.stop_hook_active === false) {
              return {
                continue: true,
                suppressOutput: false,
                systemMessages: [],
                decision: "block",
                reason: "Please verify one more detail before finishing.",
                traces: [],
              };
            }
          }
          return {
            continue: true,
            suppressOutput: false,
            systemMessages: [],
            traces: [],
          };
        },
        drainAsyncDeliveries: () => [],
        getEnvExports: () => ({}),
        listEntries: () => [],
        reload: async () => {},
        setPermissionMode: () => {},
        paths: () => ({ user: "", project: "", claudeProject: "", claudeLocal: "" }),
      };

      const streamChat = async function* (): AsyncGenerator<StreamEvent, void, undefined> {
        modelCalls += 1;
        yield {
          type: "text_delta",
          text: modelCalls === 1 ? "First attempt done." : "Verified and done.",
        };
      };

      const result = await runAgentTurn({
        session,
        userText: "Fix the bug",
        client: {
          baseUrl: "https://example.invalid/v1",
          apiKey: "k",
          model: "m",
        },
        gate: makeGate(() => true),
        createId: () => randomUUID(),
        hooks,
        streamChat,
      });

      assert.equal(result.status, "idle");
      assert.equal(modelCalls, 2);
      assert.equal(stopPayloads.length, 2);
      assert.equal(stopPayloads[0]?.stop_hook_active, false);
      assert.equal(stopPayloads[0]?.last_assistant_message, "First attempt done.");
      assert.equal(stopPayloads[1]?.stop_hook_active, true);
      assert.equal(stopPayloads[1]?.last_assistant_message, "Verified and done.");
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });
});
