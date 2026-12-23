import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  messagesToOpenAi,
  REASONING_ONLY_ASSISTANT_CONTENT,
} from "./messagesToOpenAi.js";
import {
  stubFileContentArgsForWire,
  stubPatchArgsForWire,
} from "../../tools/fileWriteLimits.js";
import type { AssistantMessage, Message, ToolCallPart, ToolResultPart } from "../../session/types.js";
import { SHELL_TOOL_NAME } from "../../tools/shellToolName.js";

function assistantCall(
  id: string,
  name: string,
  args: ToolCallPart["arguments"] = {},
): AssistantMessage {
  const call: ToolCallPart = {
    type: "tool_call",
    id,
    name,
    status: "done",
    arguments: args,
    argumentsRaw: JSON.stringify(args),
  };
  return { id: `a-${id}`, role: "assistant", parts: [call], createdAt: 1 };
}

function toolResult(callId: string, text: string): Message {
  const result: ToolResultPart = {
    type: "tool_result",
    toolCallId: callId,
    returnCode: 0,
    content: [{ type: "text", text }],
  };
  return {
    id: `t-${callId}`,
    role: "tool",
    toolCallId: callId,
    parts: [result],
    createdAt: 1,
  };
}

describe("messagesToOpenAi interrupted assistant recovery", () => {
  it("keeps a saved EDG result when the original call is outside the model window", () => {
    const followUp = assistantCall("local", SHELL_TOOL_NAME, { command: "second-step" });
    followUp.toolCallId = "local";
    followUp.parts.unshift({ type: "reasoning", text: "" });
    const result = toolResult("local", "captured output");

    assert.deepEqual(messagesToOpenAi([followUp]), []);
    assert.deepEqual(messagesToOpenAi([followUp, result]), [{
      role: "user",
      content: 'Local shell follow-up "second-step" (returnCode=0). Recorded tool output for context:\n"captured output"',
    }]);
  });

  it("drops an empty assistant shell", () => {
    const wire = messagesToOpenAi([
      {
        id: "a-empty",
        role: "assistant",
        parts: [{ type: "text", text: " \n " }],
        createdAt: 1,
      },
    ]);

    assert.deepEqual(wire, []);
  });

  it("gives a reasoning-only assistant non-empty wire content", () => {
    const wire = messagesToOpenAi([
      {
        id: "a-reasoning",
        role: "assistant",
        parts: [{ type: "reasoning", text: "Partial thought" }],
        createdAt: 1,
      },
    ]);

    assert.equal(wire[0]?.content, REASONING_ONLY_ASSISTANT_CONTENT);
    assert.equal(wire[0]?.reasoning_content, "Partial thought");
  });

  it("keeps full V4A patch arguments verbatim on normal wire serialization", () => {
    const patch = "*** Begin Patch\n*** Update File: x\n-a\n+B\n*** End Patch";
    const wire = messagesToOpenAi(
      [assistantCall("c1", "patch", { mode: "patch", patch })],
      {},
    );
    const toolCalls = wire[0]?.tool_calls ?? [];
    const args = JSON.parse(String(toolCalls[0]?.function?.arguments ?? "{}")) as Record<
      string,
      unknown
    >;
    assert.equal(args.patch, patch);
    assert.equal(args._wire, undefined);
  });
});

describe("fileWriteLimits wire stub helpers (used by hard-truncate structured arg compression)", () => {
  it("stubs V4A patch body but keeps mode", () => {
    const patch = "*** Begin Patch\n*** Update File: a.ts\n-old\n+new\n*** End Patch";
    const args = stubPatchArgsForWire({ mode: "patch", patch }) as Record<string, unknown>;
    assert.equal(args.patch, undefined);
    assert.equal(args.mode, "patch");
    assert.equal(args._wire, "content_omitted");
    assert.equal(typeof args.patchSha256, "string");
    assert.equal(args.patchChars, patch.length);
  });

  it("does not stub replace-mode old_string/new_string", () => {
    const args = stubPatchArgsForWire({
      path: "/w/f.ts",
      old_string: "foo",
      new_string: "bar",
    }) as Record<string, unknown>;
    assert.equal(args.old_string, "foo");
    assert.equal(args.new_string, "bar");
    assert.equal(args._wire, undefined);
  });

  it("stubs legacy GNU patch_text", () => {
    const patchText = "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+B\n";
    const args = stubPatchArgsForWire({ patch_text: patchText, strip: 1 }) as Record<string, unknown>;
    assert.equal(args.patch_text, undefined);
    assert.equal(args.strip, 1);
    assert.equal(args._wire, "content_omitted");
  });

  it("stubs write_file content", () => {
    const args = stubFileContentArgsForWire({
      path: "/w/f.ts",
      content: "x".repeat(500),
    }) as Record<string, unknown>;
    assert.equal(args.content, undefined);
    assert.equal(args.path, "/w/f.ts");
    assert.equal(args._wire, "content_omitted");
  });
});
