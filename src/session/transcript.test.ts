import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createSessionTranscriptPort } from "./transcript.js";
import type { AssistantMessage, Message, UserMessage } from "./types.js";

function userMsg(id: string, text: string): UserMessage {
  return { id, role: "user", createdAt: 1, parts: [{ type: "text", text }] };
}

function assistantMsg(id: string, text: string): AssistantMessage {
  return { id, role: "assistant", createdAt: 2, parts: [{ type: "text", text }] };
}

describe("createSessionTranscriptPort", () => {
  it("reads, appends, inserts, and replaces transcript messages while updating timestamp", () => {
    let clock = 100;
    const owner: { messages: Message[]; updatedAt: number } = {
      messages: [userMsg("u1", "hello")],
      updatedAt: 50,
    };
    const transcript = createSessionTranscriptPort(owner, () => ++clock);

    assert.equal(transcript.count, 1);
    assert.equal(transcript.findById("u1")?.id, "u1");
    assert.equal(transcript.findAssistant("u1"), null);

    transcript.append(assistantMsg("a1", "hi"));
    assert.equal(transcript.count, 2);
    assert.equal(owner.updatedAt, 101);
    assert.equal(transcript.findAssistant("a1")?.id, "a1");
    assert.equal(transcript.last((m) => m.role === "user")?.id, "u1");

    transcript.insertAt(1, userMsg("u2", "middle"));
    assert.deepEqual(
      transcript.getMessages().map((m) => m.id),
      ["u1", "u2", "a1"],
    );
    assert.equal(owner.updatedAt, 102);

    transcript.replaceAll([userMsg("u3", "fresh")]);
    assert.deepEqual(
      transcript.getMessages().map((m) => m.id),
      ["u3"],
    );
    assert.equal(owner.updatedAt, 103);
  });
});
