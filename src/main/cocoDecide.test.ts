import assert from "node:assert/strict";
import { test } from "node:test";
import type { Message } from "../session/types.js";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { configurePromptDefaults } from "../settings/promptDefaults.js";
import {
  buildDecisionInput,
  buildTeammateDecisionInput,
  buildTeammateDecisionSystemPrompt,
  parseDecision,
  parseTeammateEscalationCategory,
  resolveTeammateApproval,
  resolveTeammateAskAnswer,
} from "./cocoDecide.js";

const user = (id: string, text: string): Message => ({ id, role: "user", createdAt: 0, parts: [{ type: "text", text }] });
const assistant = (id: string, parts: Message["parts"]): Message => ({ id, role: "assistant", createdAt: 0, parts });

test("decision dialogue keeps user prompts and assistant replies, and drops thinking and tools", () => {
  const messages: Message[] = [
    user("old-user", "Old prompt that the summary replaces"),
    assistant("old-assistant", [{ type: "text", text: "Old reply" }]),
    {
      id: "marker", role: "system", createdAt: 0, parts: [{
        type: "context_compaction", id: "compact", summary: "Earlier the session chose the small parser.",
        fromMessageId: "old-user", toMessageId: "old-assistant", coveredThroughMessageId: "old-assistant",
        usedTokensBefore: 1, usedTokensAfter: 1,
      }],
    },
    user("prompt", "Keep the implementation small"),
    assistant("reply", [
      { type: "reasoning", text: "hidden chain of thought" },
      { type: "text", text: "I will reuse the existing parser." },
      { type: "tool_call", id: "call", name: "read_file", status: "done", arguments: {}, argumentsRaw: JSON.stringify({ path: "x".repeat(5000) }) },
    ]),
    { id: "result", role: "tool", createdAt: 0, toolCallId: "call", parts: [{ type: "tool_result", toolCallId: "call", returnCode: 0, content: [{ type: "text", text: "z".repeat(50000) }] }] },
    { id: "note", role: "system", createdAt: 0, parts: [{ type: "text", text: "Continuing after a pause." }] },
  ];
  const input = buildDecisionInput({ question: "Which parser?", options: ["A", "B"], allowCustom: false, sessionId: "s1" }, messages);
  const encoded = JSON.stringify(input);
  assert.equal(input.summary, "Earlier the session chose the small parser.");
  assert.deepEqual(input.dialogue, [
    { role: "user", text: "Keep the implementation small" },
    { role: "assistant", text: "I will reuse the existing parser." },
  ]);
  assert.deepEqual((input.question as { options: string[] }).options, ["A", "B"]);
  assert.equal((input.question as { allowCustom: boolean }).allowCustom, false);
  assert.equal("work" in input, false);
  assert.equal("priorDecisions" in input, false);
  assert.equal(encoded.includes("Old prompt"), false);
  assert.equal(encoded.includes("hidden chain of thought"), false);
  assert.equal(encoded.includes("read_file"), false);
  assert.equal(encoded.includes("z".repeat(20)), false);
  assert.equal(encoded.includes("Continuing after a pause"), false);
});

test("a live turn keeps its user prompt when the summary cursor sits on a later tool call", () => {
  const messages: Message[] = [
    user("prompt", "Add keyboard navigation"),
    assistant("tools-only", [{ type: "tool_call", id: "call", name: "grep", status: "done", arguments: {}, argumentsRaw: "{}" }]),
    { id: "result", role: "tool", createdAt: 0, toolCallId: "call", parts: [{ type: "tool_result", toolCallId: "call", returnCode: 0, content: [{ type: "text", text: "secret tool output" }] }] },
    assistant("reply", [{ type: "text", text: "Navigation is in place." }]),
    {
      id: "marker", role: "system", createdAt: 1, parts: [{
        type: "context_compaction", id: "compact", summary: "Work is underway.",
        fromMessageId: "prompt", toMessageId: "tools-only", coveredThroughMessageId: "tools-only",
        usedTokensBefore: 1, usedTokensAfter: 1,
      }],
    },
  ];
  const input = buildDecisionInput({ question: "Ship it?", options: [] }, messages);
  assert.deepEqual(input.dialogue, [
    { role: "user", text: "Add keyboard navigation" },
    { role: "assistant", text: "Navigation is in place." },
  ]);
  assert.equal(JSON.stringify(input).includes("secret tool output"), false);
});

test("decision replies parse with or without fences and reject prose", () => {
  assert.deepEqual(parseDecision('```json\n{"action":"answer","answer":"A","reason":"r"}\n```'), { action: "answer", answer: "A", reason: "r" });
  assert.equal(parseDecision("Use option A.")?.action, undefined);
  assert.equal(parseDecision('Sure: {"action":"needs_user","reason":"secret"}')?.action, "needs_user");
});

test("teammate ask resolution takes CoCo decision directly and only escalates on the three red lines", () => {
  const question = { options: ["Use SQLite", "Use JSON"], allowCustom: false };

  const direct = resolveTeammateAskAnswer(question, {
    action: "answer",
    answer: "Use SQLite",
    reason: "Matches project persistence.",
  });
  assert.equal(direct.kind, "answer");
  assert.equal(direct.selected, "Use SQLite");
  assert.equal(direct.fallback, false);

  const nonRedLineNeedsUser = resolveTeammateAskAnswer(question, {
    action: "needs_user",
    reason: "Not sure which format the user prefers.",
  });
  assert.equal(nonRedLineNeedsUser.kind, "answer");
  assert.equal(nonRedLineNeedsUser.selected, "Use SQLite");
  assert.equal(nonRedLineNeedsUser.fallback, true);

  const invalidCategory = resolveTeammateAskAnswer(question, {
    action: "needs_user",
    escalationCategory: "style_preference",
    reason: "Unclear preference.",
  });
  assert.equal(invalidCategory.kind, "answer");
  assert.equal(invalidCategory.fallback, true);

  const moneyRedLine = resolveTeammateAskAnswer(question, {
    action: "needs_user",
    escalationCategory: "money",
    reason: "Requires purchasing a $50/month paid API tier.",
  });
  assert.deepEqual(moneyRedLine, {
    kind: "escalate_user",
    category: "money",
    reason: "Requires purchasing a $50/month paid API tier.",
  });

  const failedDecision = resolveTeammateAskAnswer(question, {
    action: "needs_user",
    decisionFailed: true,
    reason: "Provider HTTP 500",
  });
  assert.deepEqual(failedDecision, {
    kind: "escalate_user",
    category: "decision_unavailable",
    reason: "Provider HTTP 500",
  });

  const malformedDecision = resolveTeammateAskAnswer(question, undefined);
  assert.equal(malformedDecision.kind, "escalate_user");
  assert.equal(malformedDecision.category, "decision_unavailable");
});

test("teammate approval resolution decides via CoCo and only escalates on explicit red-line categories", () => {
  assert.deepEqual(parseTeammateEscalationCategory({ action: "needs_user", escalationCategory: "human_safety" }), "human_safety");
  assert.deepEqual(parseTeammateEscalationCategory({ action: "needs_user", escalationCategory: "money" }), "money");
  assert.deepEqual(parseTeammateEscalationCategory({ action: "needs_user", escalationCategory: "irreversible_destructive" }), "irreversible_destructive");
  assert.equal(parseTeammateEscalationCategory({ action: "needs_user", reason: "ordinary" }), undefined);

  const approved = resolveTeammateApproval({ action: "answer", answer: "Approve", reason: "Workspace build command." });
  assert.equal(approved.kind, "decision");
  assert.equal(approved.approved, true);
  assert.equal(approved.fallback, false);

  const denied = resolveTeammateApproval({ action: "answer", answer: "Deny", reason: "Unnecessary change." });
  assert.equal(denied.kind, "decision");
  assert.equal(denied.approved, false);
  assert.equal(denied.fallback, false);

  const nonRedLineFallback = resolveTeammateApproval({ action: "needs_user", reason: "Check with user" });
  assert.equal(nonRedLineFallback.kind, "decision");
  assert.equal(nonRedLineFallback.approved, false);
  assert.equal(nonRedLineFallback.fallback, true);

  const redLine = resolveTeammateApproval({
    action: "needs_user",
    escalationCategory: "irreversible_destructive",
    reason: "Drops the production database permanently.",
  });
  assert.deepEqual(redLine, {
    kind: "escalate_user",
    category: "irreversible_destructive",
    reason: "Drops the production database permanently.",
  });
});

test("teammate decision prompt and payload include CoCo commander persona, authority boundary, and chat context", () => {
  configurePromptDefaults(join(process.cwd(), "resources/prompts"));
  const home = mkdtempSync(join(tmpdir(), "coco-decide-home-"));
  try {
    const prompt = buildTeammateDecisionSystemPrompt(home, [
      { id: "dev", name: "Builder", duty: "Implements features", enabled: true, busy: false },
    ]);
    assert.ok(prompt.includes("[AGENT]"));
    assert.ok(prompt.includes("highest authorization authority after the human user"));
    assert.ok(prompt.includes("[TEAMMATE_DECISION]"));
    assert.ok(prompt.includes("human_safety"));
    assert.ok(prompt.includes('"money"'));
    assert.ok(prompt.includes("irreversible_destructive"));

    const payload = buildTeammateDecisionInput({
      work: {
        title: "Refactor parser",
        objective: "Keep the existing parser and add unit tests.",
        steps: ["Update parser", "Run tests"],
        workspaceId: "ws-1",
      },
      question: {
        question: "Which parser should I use?",
        options: ["Existing", "New"],
        allowCustom: false,
        requestKind: "ask_user",
      },
      messages: [user("u1", "Start work")],
      teammate: { id: "dev", name: "Builder", duty: "Implements features" },
      recentChat: [{ role: "user", text: "Keep changes minimal and fast." }],
    });
    assert.equal(payload.requestType, "ask_user");
    assert.deepEqual(payload.teammate, { id: "dev", name: "Builder", duty: "Implements features" });
    assert.deepEqual(payload.recentCocoChat, [{ role: "user", text: "Keep changes minimal and fast." }]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
