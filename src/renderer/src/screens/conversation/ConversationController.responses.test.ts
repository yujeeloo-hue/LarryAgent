import assert from "node:assert/strict";
import Module from "node:module";
import { before, test } from "node:test";
import { parseHTML } from "linkedom";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
const moduleLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request.includes("?raw")) return "";
  return moduleLoad.call(this, request, parent, isMain);
};
const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, { document: dom.document, window: dom.window });
let ConversationController: typeof import("./ConversationController.js").ConversationController;
before(async () => { ({ ConversationController } = await import("./ConversationController.js")); });

test("hosted events refresh persisted activity and never take a local execution path", () => {
  let refreshes = 0;
  const controller = Object.assign(Object.create(ConversationController.prototype), {
    scheduleStructuralRefresh: () => { refreshes += 1; },
    pendingWriteFiles: new Map(), pendingReadFiles: new Map(), dirtyWriteStreamIds: new Set(),
    view: new Proxy({}, { get: (_target, key) => () => assert.fail(`hosted event called local view operation ${String(key)}`) }),
  });
  for (const status of ["in_progress", "completed", "failed", "incomplete"]) {
    controller.handleStreamEvent({ type: "hosted_tool", id: "native", name: "web_search_call", status, messageId: "assistant" });
  }
  assert.equal(refreshes, 4);
  assert.equal(controller.pendingWriteFiles.size, 0);
  assert.equal(controller.pendingReadFiles.size, 0);
  assert.equal(controller.dirtyWriteStreamIds.size, 0);
  controller.handleStreamEvent({ type: "hosted_tool", id: "unowned", name: "mcp_call", status: "in_progress" });
  controller.handleStreamEvent({ type: "response_state", responseId: "response", output: [{ encrypted_content: "PRIVATE" }] });
  assert.equal(refreshes, 4, "unowned/opaque events do not create transcript content");
});

test("grouped ask_user tool_finished refreshes the assistant message instead of appending a standalone card and guards stale tail refreshes", async () => {
  const prevBridge = (window as unknown as { jellybot?: unknown }).jellybot;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(0), 0) as unknown as number;
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
  const assistant = {
    id: "assistant-1",
    role: "assistant",
    parts: [
      { type: "tool_call", id: "ask-1", name: "ask_user", status: "done", arguments: { question: "Q1?", options: ["A"] } },
      { type: "tool_call", id: "ask-2", name: "ask_user", status: "done", arguments: { question: "Q2?", options: ["B"] } },
    ],
  };
  const session = {
    id: "s1",
    status: "running",
    plan: null,
    messages: [
      assistant,
      { role: "tool", parts: [{ type: "tool_result", toolCallId: "ask-1", returnCode: 0, content: [{ type: "text", text: "A" }] }] },
      { role: "tool", parts: [{ type: "tool_result", toolCallId: "ask-2", returnCode: 0, content: [{ type: "text", text: "B" }] }] },
    ],
  };
  let resolveTail!: (value: { session: typeof session }) => void;
  const staleTail = new Promise<{ session: typeof session }>((resolve) => { resolveTail = resolve; });
  (window as unknown as { jellybot?: unknown }).jellybot = {
    getSession: async () => session,
    getSessionTail: async () => staleTail,
  };

  const calls: string[] = [];
  let rescheduled = 0;
  const controller = Object.assign(Object.create(ConversationController.prototype), {
    sessionId: "s1",
    destroyed: false,
    pendingAsks: [],
    subagentsByToolCallId: new Map(),
    pendingFlashPlans: new Map(),
    promptQueue: [],
    demoStates: new Map(),
    demoAnnotationStore: {},
    turnCheckpointsByAnchor: new Map(),
    assistantSliceRefresh: { schedule: () => { rescheduled += 1; } },
    displaySession: (s: typeof session) => s,
    findTurnUserBefore: () => null,
    applySessionMetadata: () => {},
    reloadTurnCheckpoints: async () => {},
    renderContextOptions: () => ({
      revealLabel: "Reveal",
      onOpenFile: () => {},
      onRevealFile: () => {},
      pendingAsks: [],
    }),
    view: {
      upsertAssistantMessage: async (msg: { id: string }) => {
        calls.push(`upsertAssistant:${msg.id}`);
        return true;
      },
      upsertFinishedToolCard: (_msgId: string, id: string) => {
        calls.push(`upsertFinishedTool:${id}`);
        return true;
      },
    },
  });

  try {
    const inFlightRefresh = controller.refreshLastAssistant();
    await controller.renderFinishedTool("ask-2", "assistant-1");
    assert.deepEqual(calls, ["upsertAssistant:assistant-1"]);

    resolveTail({ session: { ...session, messages: [assistant, session.messages[1]!] } });
    await inFlightRefresh;
    assert.deepEqual(calls, ["upsertAssistant:assistant-1"]);
    assert.equal(rescheduled, 1);

    // Single (ungrouped) ask_user still takes upsertFinishedToolCard.
    const singleAssistant = {
      id: "assistant-2",
      role: "assistant",
      parts: [{ type: "tool_call", id: "ask-single", name: "ask_user", status: "done", arguments: { question: "Only?" } }],
    };
    (window as unknown as { jellybot?: unknown }).jellybot = {
      getSession: async () => ({ ...session, messages: [singleAssistant] }),
    };
    await controller.renderFinishedTool("ask-single", "assistant-2");
    assert.deepEqual(calls, ["upsertAssistant:assistant-1", "upsertFinishedTool:ask-single"]);
  } finally {
    (window as unknown as { jellybot?: unknown }).jellybot = prevBridge;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancelRaf;
  }
});
