import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";
import { parseHTML } from "linkedom";
import { RETRY_CONTINUATION_PART_ID, STEER_CONTINUATION_PART_ID } from "../../../../session/types.js";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
const moduleLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request.includes("?raw") || request.endsWith(".webp")) return "";
  return moduleLoad.call(this, request, parent, isMain);
};

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
  CSS: { escape: (value: string) => value },
  requestAnimationFrame: () => 0,
  cancelAnimationFrame: () => {},
  ResizeObserver: class { observe() {} disconnect() {} },
});

type View = import("./ConversationView.js").ConversationView;
type ViewModule = typeof import("./ConversationView.js");
type Message = { id: string; role: string; createdAt: number; parts: Array<Record<string, unknown>> };
let ConversationView: ViewModule["ConversationView"];
let ConversationTurnVirtualizer: typeof import("./ConversationTurnVirtualizer.js").ConversationTurnVirtualizer;
let createMessageViewAsync: typeof import("./message/MessageView.js").createMessageViewAsync;
let buildMessageRenderContext: typeof import("./buildMessageRenderContext.js").buildMessageRenderContext;

test.before(async () => {
  ({ ConversationView } = await import("./ConversationView.js"));
  ({ ConversationTurnVirtualizer } = await import("./ConversationTurnVirtualizer.js"));
  ({ createMessageViewAsync } = await import("./message/MessageView.js"));
  ({ buildMessageRenderContext } = await import("./buildMessageRenderContext.js"));
});
test.afterEach(() => document.body.replaceChildren());

const options: import("./ConversationView.js").RenderMessagesOptions = {
  sessionStatus: "cancelled",
  revealLabel: "Reveal",
  onOpenFile: () => {},
  onRevealFile: () => {},
  onOpenUrl: () => {},
  onLoadFilePreview: async () => null,
};

function message(id: string, role: string, text: string, steer = false): Message {
  return {
    id, role, createdAt: 1000,
    parts: [{ type: "text", text, ...(steer ? { id: STEER_CONTINUATION_PART_ID } : {}) }],
  };
}

async function makeView(messages: Message[]) {
  const list = document.createElement("div");
  document.body.append(list);
  const view = Object.assign(Object.create(ConversationView.prototype), {
    messagesListEl: list,
    turnVirtualizer: new ConversationTurnVirtualizer(list, list),
    renderMessagesGeneration: 0,
    finalizeStreamingDisplay: () => {},
    applyUserPromptReclaimability: () => {},
    scrollToBottomIfStuck: () => {},
    scrollViewport: { isFullyVisible: () => true },
    autoScroll: { following: true, follow: () => {}, snapIfFollowing: () => {} },
    composer: {
      isWorkflowSelected: () => false,
      setWorkflowsAllowed: () => {},
    },
  }) as View & { layoutTurns(): void };
  const ctx = buildMessageRenderContext(messages, options);
  for (const msg of messages) {
    const row = await createMessageViewAsync(msg, ctx);
    if (row) list.append(row);
  }
  view.layoutTurns();
  return { view, list };
}

function renderedIds(list: HTMLElement): string[] {
  return Array.from(list.querySelectorAll<HTMLElement>(".conversation-msg[data-message-id]"))
    .map((row) => row.dataset.messageId!);
}

test("Handoff QR and password controls appear in the live conversation and after a full refresh", async () => {
  const user = message("u1", "user", "Sign in");
  const assistant = { id: "a1", role: "assistant", createdAt: 1001, parts: [
    { type: "tool_call", name: "computer_handoff", id: "qr", status: "running", arguments: { title: "Scan the code" } },
    { type: "tool_call", name: "computer_handoff", id: "password", status: "running", arguments: { title: "Enter the password" } },
    { type: "tool_call", name: "computer_mouse", id: "click", status: "running", arguments: { action: "click" } },
  ] };
  const wait = { options: ["Done", "Skip"], allowCustom: false, allowMultiple: false };
  const pendingOptions: typeof options = {
    ...options,
    sessionStatus: "running",
    pendingAsks: [
      { ...wait, toolCallId: "qr", requestId: "r1", question: "Scan the code", handoffQrPng: "dGVzdA==" },
      { ...wait, toolCallId: "password", requestId: "r2", question: "Enter the password", passwordDestination: { app: "Browser", origin: "https://example.test" } },
      { ...wait, toolCallId: "click", requestId: "r3", question: "Continue using the computer?" },
    ],
    onHandoffPassword: async () => "filled",
  };
  const snapshot = [user, assistant];
  const { view, list } = await makeView([user]);
  function checkCards() {
    assert.equal(list.querySelector('[data-tool-call-id="qr"] img.content-card-handoff-qr')?.getAttribute("src"), "data:image/png;base64,dGVzdA==");
    assert.ok(list.querySelector('[data-tool-call-id="password"] input[type="password"]'));
    assert.ok(list.querySelector('[data-tool-call-id="click"] .content-card-ask-user'));
  }

  assert.equal(await view.upsertAssistantMessage(assistant, buildMessageRenderContext(snapshot, pendingOptions)), true);
  checkCards();
  await view.renderMessages(snapshot, pendingOptions);
  checkCards();
  await view.renderMessages(snapshot, { ...options, sessionStatus: "running" });
  assert.equal(list.querySelector('.content-card-handoff-qr, input[type="password"], [data-tool-call-id="click"]'), null);
});

test("Shell approval keeps its localized explanation and approval actions across refreshes", async () => {
  const { view } = await makeView([]);
  const approvalsEl = document.body.appendChild(document.createElement("div"));
  Object.assign(view, { approvalsEl });
  let finish!: (value: { language: string; text: string }) => void;
  const explanation = new Promise<{ language: string; text: string }>(resolve => { finish = resolve; });
  let calls = 0;
  const decisions: Array<[string, boolean]> = [];
  view.setApprovalExplanationHandler(() => { calls++; return explanation; });
  view.setApprovalHandler((id, approved) => decisions.push([id, approved]));
  const request = {
    requestId: "shell", toolName: "run_shell", arguments: { command: "git status" },
    expiresAt: Date.now() + 30_000, canExplain: true as const,
  };
  view.renderApprovals([request]);
  const button = approvalsEl.querySelector<HTMLButtonElement>(".content-card-approval-explain")!;
  const helpIcon = button.querySelector("svg")!.innerHTML;
  assert.ok(button.querySelector('svg circle[r="10"]'));
  button.click();
  assert.equal(button.getAttribute("aria-disabled"), "true");
  const other = { ...request, requestId: "another" };
  view.renderApprovals([request, other]);
  assert.equal(approvalsEl.querySelector(".content-card-approval-explain"), button);
  finish({ language: "zh-Hans", text: "查看工作区状态。" });
  await explanation;
  const text = approvalsEl.querySelector(".content-card-approval-explanation p")!;
  assert.equal(text.getAttribute("lang"), "zh-Hans");
  assert.equal(text.textContent, "查看工作区状态。");
  assert.equal(button.getAttribute("aria-expanded"), "true");
  assert.equal(button.querySelector("svg")!.innerHTML, helpIcon);
  button.click();
  assert.equal(button.getAttribute("aria-expanded"), "false");
  button.click();
  assert.equal(button.getAttribute("aria-expanded"), "true");
  assert.equal(calls, 1);
  assert.deepEqual(decisions, []);
  approvalsEl.querySelector<HTMLButtonElement>(".content-card-approval-deny")!.click();
  assert.deepEqual(decisions, [["shell", false]]);
  view.renderApprovals([other]);
  assert.equal(button.isConnected, false);
  view.renderApprovals([]);
  assert.equal(approvalsEl.hidden, true);
});

test("Stop finalizes an interrupted turn once without appending copies of its prompts", async () => {
  const history = [message("old-user", "user", "same prompt"), message("old-assistant", "assistant", "old answer")];
  const turn = [
    message("user", "user", "same prompt"),
    message("assistant", "assistant", "partial answer"),
    message("steer-1", "user", "new instructions", true),
    message("assistant-1", "assistant", "partial continuation"),
    message("steer-2", "user", "new instructions", true),
    message("assistant-2", "assistant", "stopped here"),
  ];
  const { view, list } = await makeView([...history, ...turn]);
  const expected = [...history, ...turn].map((msg) => msg.id);
  assert.deepEqual(renderedIds(list), expected);
  assert.equal(await view.finalizeTurn(turn, options), true);
  assert.deepEqual(renderedIds(list), expected);
  assert.equal(await view.finalizeTurn(turn, options), true);
  assert.deepEqual(renderedIds(list), expected);
  assert.equal(list.querySelectorAll(".turn-ended").length, 1);
  assert.equal(list.querySelectorAll(".conversation-turn").length, 2);
});

test("a prompt-less turn opens its own turn below the previous Completed footer", async () => {
  const done = [message("u1", "user", "hello"), message("a1", "assistant", "hi")];
  const { view, list } = await makeView(done);
  assert.equal(await view.finalizeTurn(done, options), true);
  assert.equal(list.querySelectorAll(".turn-ended").length, 1);

  view.expectTurnWithoutPrompt();
  try {
    view.appendStreamingReasoning("checking projects ", "auto-1");
    const turns = list.querySelectorAll<HTMLElement>(":scope > .conversation-turn");
    assert.equal(turns.length, 2, "automatic turn gets its own container");
    const block = list.querySelector<HTMLElement>("[data-turn-reasoning='1'][data-ephemeral='1']")!;
    assert.ok(turns[1]!.contains(block), "Thinking is not painted inside the finished turn");
    assert.ok(turns[0]!.querySelector(".turn-ended"), "footer stays with its own turn");
    assert.equal(turns[1]!.querySelector(".turn-ended"), null);
    assert.equal(await view.finalizeTurn([...done, message("auto-1", "assistant", "No news.")], options), false);
  } finally {
    view.finalizeStreamingReasoning();
  }
});

test("a prompt that arrives after the first status row drops the live boundary", async () => {
  const done = [message("u1", "user", "hello"), message("a1", "assistant", "hi")];
  const { view, list } = await makeView(done);
  assert.equal(await view.finalizeTurn(done, options), true);
  view.expectTurnWithoutPrompt();
  try {
    view.appendStreamingReasoning("thinking ", "a2");
    const ctx = buildMessageRenderContext([message("u2", "user", "next")], options);
    list.append((await createMessageViewAsync(message("u2", "user", "next"), ctx))!);
    view.layoutTurns();
    assert.equal(list.querySelectorAll(".conversation-turn-boundary").length, 0);
    const turns = list.querySelectorAll<HTMLElement>(":scope > .conversation-turn");
    assert.equal(turns.length, 2);
    assert.ok(turns[1]!.querySelector("[data-turn-reasoning='1']"), "status row joins the prompt's turn");
  } finally {
    view.finalizeStreamingReasoning();
  }
});

test("a follow-up send paints its status row under the new prompt, not inside the finished turn", async () => {
  const { ConversationController } = await import("./ConversationController.js");
  const done = [message("u1", "user", "hello"), message("a1", "assistant", "hi")];
  const { view, list } = await makeView(done);
  assert.equal(await view.finalizeTurn(done, options), true);
  Object.assign(view, { setRunning: () => {} });
  window.jellybot = { startTurn: async () => {} } as unknown as NonNullable<Window["jellybot"]>;
  const controller = Object.assign(Object.create(ConversationController.prototype), {
    sessionId: "s1", view,
    refreshCoalesce: { clearPending: () => {} },
    getPrefs: () => ({ runMode: "react", reasoningEffort: "medium" }),
    syncTurnProgress: (text: string) => view.setStatusLine(text, true),
    syncSendEnabled: () => {},
  });
  try {
    await controller.startFollowUpTurn("next", []);
    const turns = list.querySelectorAll<HTMLElement>(":scope > .conversation-turn");
    assert.equal(turns.length, 2);
    assert.equal(turns[0]!.querySelector("[data-turn-reasoning='1']"), null, "finished turn gains no status row");
    assert.ok(turns[1]!.querySelector(".conversation-msg-user[data-pending-user='1']"));
    assert.ok(turns[1]!.querySelector("[data-turn-reasoning='1'][data-ephemeral='1']"), "status row sits under the new prompt");
  } finally {
    view.finalizeStreamingReasoning();
  }
});

test("a stale idle tail fetched right after Send does not overwrite the new prompt's turn", async () => {
  const { ConversationController } = await import("./ConversationController.js");
  const done = [message("u1", "user", "hello"), message("a1", "assistant", "hi")];
  const { view, list } = await makeView(done);
  assert.equal(await view.finalizeTurn(done, options), true);
  view.appendOptimisticUserMessage("next", []);
  const next = message("u2", "user", "next");
  assert.equal(view.predatesPendingPrompt(done), true);
  assert.equal(view.predatesPendingPrompt([...done, next]), false, "a tail holding the new prompt still finalizes");
  const retry = { id: "r1", role: "user", createdAt: 1000, parts: [{ type: "text", text: "continue", id: RETRY_CONTINUATION_PART_ID }] };
  assert.equal(view.predatesPendingPrompt([...done, retry, message("a2", "assistant", "resumed")]), true, "hidden Retry prompt is not the pending one");
  assert.equal(view.predatesPendingPrompt([message("auto", "assistant", "No news.")]), true, "a prompt-less tail predates the send");

  window.jellybot = {
    getSessionTail: async () => ({ session: { status: "idle", messages: done } }),
  } as unknown as NonNullable<Window["jellybot"]>;
  const controller = Object.assign(Object.create(ConversationController.prototype), {
    destroyed: false, sessionId: "s1", view,
    displaySession: (session: unknown) => session,
    applySessionMetadata: () => assert.fail("stale metadata must not be applied"),
  });
  await controller.finalizeTurn();
  const turns = list.querySelectorAll<HTMLElement>(":scope > .conversation-turn");
  assert.equal(turns.length, 2);
  assert.deepEqual(renderedIds(list), ["u1", "a1"], "previous turn is not duplicated");
  assert.ok(turns[1]!.querySelector(".conversation-msg-user[data-pending-user='1']"), "new prompt stays on screen");
});

test("a Retry continuation reopens the failed turn so Thinking is not split per delta", async () => {
  const { ConversationController } = await import("./ConversationController.js");
  const done = [message("u1", "user", "hello"), message("a1", "assistant", "hi")];
  const { view, list } = await makeView(done);
  assert.equal(await view.finalizeTurn(done, options), true);
  assert.equal(list.querySelectorAll(".turn-ended").length, 1);
  Object.assign(view, { setRunning: () => {} });
  window.jellybot = { startTurn: async () => {} } as unknown as NonNullable<Window["jellybot"]>;
  const controller = Object.assign(Object.create(ConversationController.prototype), {
    sessionId: "s1", view,
    refreshCoalesce: { clearPending: () => {} },
    getPrefs: () => ({ runMode: "react", reasoningEffort: "medium" }),
    syncTurnProgress: (text: string) => view.setStatusLine(text, true),
    syncSendEnabled: () => {},
  });
  try {
    await controller.startRetryContinuationTurn();
    assert.equal(list.querySelectorAll(".turn-ended").length, 0, "live turn drops its stale footer");
    view.appendStreamingReasoning("first ", "a2");
    view.appendStreamingText("ok", "a2");
    for (const delta of ["one ", "two ", "three ", "four "]) {
      view.appendStreamingReasoning(delta, "a3");
    }
    const blocks = list.querySelectorAll("[data-turn-reasoning='1']");
    assert.equal(blocks.length, 2, "one Thinking card per round, not per delta");
  } finally {
    view.finalizeStreamingReasoning();
  }
});

test("removeTurnError session update racing with Retry does not re-insert the footer or split Thinking", async () => {
  const { ConversationController } = await import("./ConversationController.js");
  const errorMsg = {
    id: "err1",
    role: "system",
    createdAt: 1001,
    parts: [{ type: "text", text: "HTTP 429 — rate limited", error: true }],
  };
  const failed = [message("u1", "user", "hello"), message("a1", "assistant", "hi"), errorMsg];
  const afterRemove = [message("u1", "user", "hello"), message("a1", "assistant", "hi")];
  const { view, list } = await makeView(failed);
  assert.equal(await view.finalizeTurn(failed, { ...options, sessionStatus: "error" }), true);
  assert.equal(list.querySelectorAll(".turn-ended").length, 1);
  const errorCard = list.querySelector<HTMLElement>(".content-card-error");
  assert.ok(errorCard);
  errorCard.classList.add("is-consumed");

  let onSessionUpdated: ((summary: { id: string; status: string; progressText: string }) => void) | null = null;
  let releaseStartTurn: (() => void) | null = null;
  const startTurnEntered = new Promise<void>((resolve) => {
    window.jellybot = {
      onAgentStream: () => () => {},
      onSessionUpdated: (cb: (summary: { id: string; status: string; progressText: string }) => void) => {
        onSessionUpdated = cb;
        return () => {};
      },
      removeTurnError: async () => {
        onSessionUpdated?.({ id: "s1", status: "error", progressText: "HTTP 429 — rate limited" });
        return { ok: true };
      },
      getSessionTail: async () => ({
        session: { id: "s1", status: "error", messages: afterRemove },
      }),
      startTurn: async () => {
        resolve();
        await new Promise<void>((done) => {
          releaseStartTurn = done;
        });
      },
    } as unknown as NonNullable<Window["jellybot"]>;
  });

  Object.assign(view, {
    setRunning: () => {},
    setPromptQueueIdle: () => {},
    setContextUsage: () => {},
  });
  let scheduledFinalize = 0;
  const controller = Object.assign(Object.create(ConversationController.prototype), {
    sessionId: "s1",
    view,
    destroyed: false,
    readOnly: false,
    sessionStatus: "error",
    sending: false,
    startingTurnDepth: 0,
    unsubs: [],
    toolRenderQueue: Promise.resolve(),
    refreshCoalesce: { clearPending: () => {} },
    finalizeTurnCoalesce: {
      schedule: () => {
        scheduledFinalize += 1;
      },
      clearPending: () => {},
    },
    assistantSliceRefresh: { schedule: () => {} },
    getPrefs: () => ({ runMode: "react", reasoningEffort: "medium" }),
    displaySession: (session: unknown) => session,
    renderContextOptions: () => options,
    syncTurnProgress: (text: string) => view.setStatusLine(text, true),
    syncSendEnabled: () => {},
    emitEditorStatus: () => {},
    pushContextUsage: () => {},
    refreshGitStats: async () => {},
    applySessionMetadata: () => assert.fail("stale error metadata must not overwrite retrying turn"),
    restoreWriteStreamPreviews: () => {},
  });
  controller.bindSessionEvents(window.jellybot);

  try {
    const retryPromise = controller.retryTurnError({
      continuation: "retry",
      errorMessageId: "err1",
    });
    await startTurnEntered;
    await controller.finalizeTurn();
    releaseStartTurn?.();
    assert.equal(await retryPromise, true);
    assert.equal(scheduledFinalize, 0, "removeTurnError session update during retry does not schedule finalize");
    assert.equal(list.querySelectorAll(".turn-ended").length, 0, "stale footer stays removed");
    assert.equal(list.querySelectorAll("[data-turn-error='1']").length, 0, "consumed error card is removed on reopen");

    view.appendStreamingReasoning("step 1 ", "a2");
    view.appendStreamingText("partial reply", "a2");
    for (const delta of ["alpha ", "beta ", "gamma ", "delta "]) {
      view.appendStreamingReasoning(delta, "a3");
    }
    const blocks = list.querySelectorAll("[data-turn-reasoning='1']");
    assert.equal(blocks.length, 2, "one Thinking block per round, never split per delta");
  } finally {
    view.finalizeStreamingReasoning();
  }
});

test("settleTurnThought keeps new Thinking after newer content even if a stale footer remains in flow", async () => {
  const done = [message("u1", "user", "hello"), message("a1", "assistant", "hi")];
  const { view, list } = await makeView(done);
  assert.equal(await view.finalizeTurn(done, options), true);
  assert.equal(list.querySelectorAll(".turn-ended").length, 1);

  try {
    view.appendStreamingReasoning("first ", "a2");
    view.appendStreamingText("reply after stale footer", "a2");
    for (const delta of ["one ", "two ", "three ", "four "]) {
      view.appendStreamingReasoning(delta, "a3");
    }
    const blocks = list.querySelectorAll("[data-turn-reasoning='1']");
    assert.equal(blocks.length, 2, "stale footer cannot pull Thinking above newer content and split per delta");
  } finally {
    view.finalizeStreamingReasoning();
  }
});

test("status running after error or pause reopens the active turn so resumed Thinking stays intact", async () => {
  const { ConversationController } = await import("./ConversationController.js");
  const done = [message("u1", "user", "hello"), message("a1", "assistant", "hi")];
  const { view, list } = await makeView(done);
  assert.equal(await view.finalizeTurn(done, { ...options, sessionStatus: "paused" }), true);
  assert.equal(list.querySelectorAll(".turn-ended").length, 1);

  Object.assign(view, { setRunning: () => {}, setPromptQueueIdle: () => {} });
  let clearedFinalize = 0;
  const controller = Object.assign(Object.create(ConversationController.prototype), {
    sessionId: "s1",
    view,
    sessionStatus: "paused",
    sending: false,
    finalizeTurnCoalesce: {
      clearPending: () => {
        clearedFinalize += 1;
      },
    },
    assistantSliceRefresh: { schedule: () => {} },
    syncSendEnabled: () => {},
    emitEditorStatus: () => {},
    pushContextUsage: () => {},
  });

  try {
    controller.handleStreamEvent({ type: "status", status: "running" });
    assert.equal(clearedFinalize, 1);
    assert.equal(list.querySelectorAll(".turn-ended").length, 0, "resumed turn clears its stale footer");
    view.appendStreamingReasoning("first ", "a2");
    view.appendStreamingText("continued", "a2");
    for (const delta of ["one ", "two ", "three "]) {
      view.appendStreamingReasoning(delta, "a3");
    }
    assert.equal(list.querySelectorAll("[data-turn-reasoning='1']").length, 2);
  } finally {
    view.finalizeStreamingReasoning();
  }
});

test("later reasoning in the same turn appends to the one Thinking card", async () => {
  const { view, list } = await makeView([message("user", "user", "go")]);
  try {
    view.appendStreamingReasoning("thinking about it ", "assistant-a");
    const block = list.querySelector<HTMLElement>("[data-turn-reasoning='1']");
    assert.ok(block, "live Thinking card created");
    assert.equal(block.dataset.mode, "streaming");

    view.appendStreamingReasoning("pivoting ", "assistant-b");
    const blocks = list.querySelectorAll("[data-turn-reasoning='1']");
    assert.equal(blocks.length, 1, "one Thinking card for the turn");
    assert.equal(blocks[0], block);
    assert.equal(block.dataset.mode, "streaming");
    block.querySelector<HTMLButtonElement>(".conversation-reasoning-toggle")?.click();
    assert.match(
      block.querySelector(".conversation-reasoning-body")?.textContent ?? "",
      /thinking about it[\s\S]*pivoting/,
    );
  } finally {
    view.finalizeStreamingReasoning();
  }
});

test("reasoning without any user turn on screen reuses one Thinking card", async () => {
  const { view, list } = await makeView([message("greeting", "assistant", "No new progress.")]);
  try {
    view.appendStreamingReasoning("checking in ", "assistant-a");
    view.appendStreamingReasoning("more ", "assistant-a");
    view.appendStreamingReasoning("still thinking", "assistant-a");
    const blocks = list.querySelectorAll<HTMLElement>("[data-turn-reasoning='1']");
    assert.equal(blocks.length, 1, "one Thinking card, not one per delta");
    blocks[0]!.querySelector<HTMLButtonElement>(".conversation-reasoning-toggle")?.click();
    assert.match(
      blocks[0]!.querySelector(".conversation-reasoning-body")?.textContent ?? "",
      /checking in more still thinking/,
    );
  } finally {
    view.finalizeStreamingReasoning();
  }
});

test("short text paints immediately; tool hints ride a separate Thinking block", async () => {
  const { view, list } = await makeView([message("user", "user", "go")]);
  try {
    view.finalizeStreamingDisplay = ConversationView.prototype.finalizeStreamingDisplay.bind(view);

    assert.equal(view.appendStreamingText("I'll check the file.", "assistant-a"), true);
    const textRow = list.querySelector<HTMLElement>(
      ".conversation-msg-assistant[data-message-id='assistant-a']",
    );
    assert.ok(textRow, "short reply paints immediately");

    view.foldHeldReplyIntoThought();
    assert.equal(textRow.dataset.streaming, undefined, "text row sealed by the tool call");
    assert.match(textRow.textContent ?? "", /I'll check the file\./);
    view.noteTurnToolHint("Read File a.ts");
    view.noteTurnToolHint("Search useAuth");
    const block = list.querySelector<HTMLElement>("[data-turn-reasoning='1']");
    assert.ok(block, "Thinking block opened by the tool call");
    assert.equal(block.dataset.mode, "streaming");
    const tools = block.querySelector(".conversation-reasoning-tools");
    assert.equal(
      tools?.getAttribute("title"),
      "Read File a.ts\nSearch useAuth",
      "full hint list kept on the tooltip",
    );
    const chips = block.querySelectorAll(".conversation-reasoning-chip");
    assert.equal(chips.length, 2, "one chip per hint");
    assert.match(
      tools?.textContent ?? "",
      /a\.ts[\s\S]*useAuth/,
      "chips carry the object text (icon carries the verb)",
    );

    assert.equal(view.appendStreamingText("Done.", "assistant-b"), true);
    const doneRow = list.querySelector<HTMLElement>(
      ".conversation-msg-assistant[data-message-id='assistant-b']",
    );
    assert.ok(doneRow, "next segment paints without folding");
    const order = Array.from(
      list.querySelectorAll(
        ".conversation-msg-assistant[data-message-id='assistant-a'], [data-turn-reasoning='1'], .conversation-msg-assistant[data-message-id='assistant-b']",
      ),
    );
    assert.deepEqual(
      order,
      [textRow, block, doneRow],
      "text row, Thinking block, next reply keep transcript order",
    );
    assert.equal(block.dataset.mode, "collapsed", "Thinking collapses once the reply streams");
    view.finalizeStreamingDisplay();
    assert.equal(block.dataset.mode, "collapsed", "seal keeps the block collapsed");
    block.querySelector<HTMLButtonElement>(".conversation-reasoning-toggle")?.click();
    assert.doesNotMatch(
      block.querySelector(".conversation-reasoning-body")?.textContent ?? "",
      /I'll check the file\./,
      "reply text never folds into Thinking",
    );
  } finally {
    view.finalizeStreamingReasoning();
  }
});

test("Thinking stays above streaming reply text; thinking after the reply opens a new block below it", async () => {
  const { view, list } = await makeView([message("user", "user", "go")]);
  try {
    view.noteTurnToolHint("Read File a.ts");
    const block = list.querySelector<HTMLElement>("[data-turn-reasoning='1']");
    assert.ok(block);
    const reply = "## Findings\n\nThe handler drops the cookie.";
    assert.equal(view.appendStreamingText(reply, "assistant-a"), true);
    const row = list.querySelector(".conversation-msg-assistant[data-message-id='assistant-a']");
    assert.ok(row);
    const order = (): Element[] =>
      Array.from(list.querySelectorAll("[data-turn-reasoning='1'], .conversation-msg-assistant[data-message-id='assistant-a']"));
    assert.equal(order()[0], block, "reply streams below Thinking");
    assert.equal(view.appendStreamingText(" More detail.", "assistant-a"), true);
    assert.equal(order()[0], block, "Thinking does not chase the streaming text");

    view.foldHeldReplyIntoThought();
    view.noteTurnToolHint("Search useAuth");
    const blocks = list.querySelectorAll<HTMLElement>("[data-turn-reasoning='1']");
    assert.equal(blocks.length, 2, "resumed thinking opens a second block");
    assert.equal(blocks[0], block, "the first block stays above the reply");
    assert.equal(block.dataset.mode, "collapsed");
    assert.deepEqual(order(), [block, row, blocks[1]], "new block lands below the reply");
    assert.equal(blocks[1]!.dataset.mode, "streaming");
    assert.equal(blocks[1]!.querySelector(".conversation-reasoning-tools")?.getAttribute("title"), "Search useAuth");

    view.appendStreamingReasoning("more thought ", "assistant-b");
    assert.equal(
      list.querySelectorAll("[data-turn-reasoning='1']").length,
      2,
      "thinking with no reply in between keeps appending to the new block",
    );
  } finally {
    view.finalizeStreamingReasoning();
  }
});

test("a tool card seals Thinking above it; the next iteration's thinking opens a block below", async () => {
  const { view, list } = await makeView([message("user", "user", "go")]);
  try {
    view.appendStreamingReasoning("write the file ", "assistant-a");
    const block = list.querySelector<HTMLElement>("[data-turn-reasoning='1']");
    assert.ok(block?.parentElement);
    const row = document.createElement("article");
    row.className = "conversation-msg conversation-msg-assistant";
    row.dataset.messageId = "assistant-a";
    const card = document.createElement("details");
    card.dataset.toolCallId = "w1";
    row.append(card);
    block.parentElement.append(row);
    view.layoutTurns();

    const order = (): Element[] =>
      Array.from(list.querySelectorAll("[data-turn-reasoning='1'], [data-tool-call-id]"));
    assert.deepEqual(order(), [block, card], "Thinking does not follow the card");
    assert.equal(block.dataset.mode, "collapsed", "block is sealed once a card paints below");

    view.noteTurnToolHint("Read File a.ts");
    view.appendStreamingReasoning("check it ", "assistant-b");
    const blocks = list.querySelectorAll<HTMLElement>("[data-turn-reasoning='1']");
    assert.equal(blocks.length, 2, "next iteration opens a new block");
    assert.deepEqual(order(), [block, card, blocks[1]], "new block lands below the card");
    assert.equal(blocks[1]!.dataset.mode, "streaming");
  } finally {
    view.finalizeStreamingReasoning();
  }
});

test("a newly reconciled steer prompt stays in the current logical turn", async () => {
  const turn = [message("user", "user", "original"), message("assistant", "assistant", "partial")];
  const { view, list } = await makeView(turn);
  const steer = message("steer", "user", "insert now", true);
  view.reconcileUserMessage(steer, buildMessageRenderContext([...turn, steer], options));
  assert.equal(list.querySelectorAll(".conversation-turn").length, 1);
  assert.equal(await view.finalizeTurn([...turn, steer], options), true);
  assert.deepEqual(renderedIds(list), ["user", "assistant", "steer"]);
});

test("an assistant-only greeting stays above the next prompt (CoCo wake)", async () => {
  const { list } = await makeView([
    message("greeting", "assistant", "How has your morning been?"),
    message("prompt", "user", "Plan a review"),
    message("reply", "assistant", "On it"),
  ]);
  assert.deepEqual(renderedIds(list), ["greeting", "prompt", "reply"]);
});

test("a reconciled prompt lands below a settled greeting and above its live reply", async () => {
  const greeting = message("greeting", "assistant", "How has your morning been?");
  const { view, list } = await makeView([greeting]);
  view.appendStreamingText("partial reply", "reply");
  const prompt = message("prompt", "user", "Plan a review");
  view.reconcileUserMessage(
    prompt,
    buildMessageRenderContext([greeting, prompt, message("reply", "assistant", "partial reply")], options),
  );
  assert.deepEqual(renderedIds(list), ["greeting", "prompt", "reply"]);
});

test("a prompt sent after a settled prompt-less turn opens a new turn below it (CoCo wake)", async () => {
  const history = [message("u1", "user", "hello"), message("a1", "assistant", "hi"), message("greeting", "assistant", "Anything new?")];
  const starts = { ...options, turnStartMessageIds: new Set(["greeting"]) };
  const { view, list } = await makeView([]);
  await view.renderMessages(history, starts);
  assert.equal(list.querySelectorAll(":scope > .conversation-turn").length, 2);
  const prompt = message("u2", "user", "Plan a review");
  view.reconcileUserMessage(prompt, buildMessageRenderContext([...history, prompt], starts));
  view.appendStreamingText("On it", "reply");
  assert.deepEqual(renderedIds(list), ["u1", "a1", "greeting", "u2", "reply"]);
  const turns = list.querySelectorAll<HTMLElement>(":scope > .conversation-turn");
  assert.equal(turns.length, 3);
  assert.ok(turns[1]!.querySelector('[data-message-id="greeting"]'));
  assert.ok(turns[2]!.querySelector('[data-message-id="u2"]'));
  assert.ok(turns[2]!.querySelector('[data-message-id="reply"]'), "the reply streams into the prompt's turn");
});

test("a prompt that arrives after its live reply replaces the pending turn boundary", async () => {
  const done = [message("u1", "user", "hello"), message("a1", "assistant", "hi")];
  const { view, list } = await makeView(done);
  assert.equal(await view.finalizeTurn(done, options), true);
  view.expectTurnWithoutPrompt();
  view.appendStreamingText("On it", "reply");
  const prompt = message("u2", "user", "Plan a review");
  view.reconcileUserMessage(prompt, buildMessageRenderContext([...done, prompt], options));
  assert.equal(list.querySelectorAll(".conversation-turn-boundary").length, 0);
  assert.deepEqual(renderedIds(list), ["u1", "a1", "u2", "reply"]);
  const turns = list.querySelectorAll<HTMLElement>(":scope > .conversation-turn");
  assert.equal(turns.length, 2);
  assert.ok(turns[1]!.querySelector('[data-message-id="u2"]'));
});

test("a prompt handed back to the composer drops its optimistic row for good", async () => {
  const done = [message("u1", "user", "hello"), message("a1", "assistant", "hi")];
  const { view, list } = await makeView(done);
  view.appendOptimisticUserMessage("not sent", []);
  assert.equal(list.querySelectorAll("[data-pending-user='1']").length, 1);
  view.discardOptimisticUserMessage();
  assert.equal(list.querySelectorAll("[data-pending-user='1']").length, 0);
  await view.renderMessages(done, options);
  assert.equal(list.querySelectorAll("[data-pending-user='1']").length, 0, "a later refresh does not remount it");
});

test("a sent prompt scrolls to the tail only when the reader cannot see it", async () => {
  const done = [message("u1", "user", "hello"), message("a1", "assistant", "hi")];
  const { view } = await makeView(done);
  const calls: string[] = [];
  let visible = false;
  Object.assign(view as unknown as Record<string, unknown>, {
    autoScroll: {
      following: false,
      follow: () => calls.push("follow"),
      snapIfFollowing: () => calls.push("snap"),
    },
    scrollViewport: { isFullyVisible: () => visible },
  });

  view.appendOptimisticUserMessage("next", []);
  assert.deepEqual(calls, ["follow", "snap"], "an unseen prompt lands on the tail");

  calls.length = 0;
  visible = true;
  view.appendOptimisticUserMessage("next", []);
  assert.deepEqual(calls, [], "a prompt already in view never moves the reader");
});

test("a demo confirm send paints the summary card at once — never the raw marker", async () => {
  const { view, list } = await makeView([]);
  const wire = [
    "Demo confirmed [demo:call-1]:",
    "```json",
    '{"n":2}',
    "```",
    "Note: go",
  ].join("\n");
  view.appendOptimisticUserMessage(wire, []);
  const row = list.querySelector<HTMLElement>(
    ".conversation-msg-user[data-pending-user='1']",
  )!;
  assert.ok(row, "optimistic prompt row mounted");
  const card = row.querySelector<HTMLElement>(".content-card-demo-confirm");
  assert.ok(card, "confirm card rendered in place of the marker prose");
  assert.equal(card!.dataset.demoToolCallId, "call-1");
  assert.equal(
    row.querySelector(".message-part-text"),
    null,
    "no raw text part for the wire marker",
  );
  assert.match(
    card!.querySelector(".content-card-demo-confirm-title")!.textContent!,
    /^Demo confirmed · 1 params$/,
  );
  assert.doesNotMatch(row.textContent ?? "", /```json|"n": ?2/);
});

test("scroll fade masks both edges of the transcript", async () => {
  const messagesEl = document.createElement("div");
  messagesEl.scrollTop = 0;
  Object.defineProperty(messagesEl, "scrollHeight", { value: 4000 });
  Object.defineProperty(messagesEl, "clientHeight", { value: 600 });
  const view = Object.assign(Object.create(ConversationView.prototype), {
    messagesEl,
  }) as unknown as View;
  const updateScrollFade = (
    view as unknown as { updateScrollFade(): void }
  ).updateScrollFade.bind(view);

  messagesEl.scrollTop = 0;
  updateScrollFade();
  assert.equal(messagesEl.classList.contains("is-fade-top"), false, "top off at top");
  assert.equal(messagesEl.classList.contains("is-fade-bottom"), true, "bottom on at top");

  messagesEl.scrollTop = 300;
  updateScrollFade();
  assert.equal(messagesEl.classList.contains("is-fade-top"), true, "top on when scrolled");
  assert.equal(messagesEl.classList.contains("is-fade-bottom"), true, "bottom on mid-list");

  messagesEl.scrollTop = 3400;
  updateScrollFade();
  assert.equal(messagesEl.classList.contains("is-fade-top"), true, "top on at the end");
  assert.equal(messagesEl.classList.contains("is-fade-bottom"), false, "bottom off at the end");

  messagesEl.scrollTop = 3;
  updateScrollFade();
  assert.equal(messagesEl.classList.contains("is-fade-top"), true, "on past epsilon");

  messagesEl.scrollTop = 2;
  updateScrollFade();
  assert.equal(messagesEl.classList.contains("is-fade-top"), false, "off at epsilon");

  messagesEl.scrollTop = 0;
  updateScrollFade();
  assert.equal(messagesEl.classList.contains("is-fade-top"), false, "off back at top");
});

test("a paused transcript stops the expanded Thinking chase", () => {
  const block = document.createElement("section");
  block.dataset.mode = "streaming";
  block.className = "is-open";
  const body = document.createElement("div");
  body.className = "conversation-reasoning-body";
  block.append(body);
  let top = 150;
  Object.defineProperties(body, {
    scrollHeight: { value: 1000 }, clientHeight: { value: 200 },
    scrollTop: { get: () => top, set: value => { top = value; } },
  });
  const autoScroll = { following: false };
  const view = Object.assign(Object.create(ConversationView.prototype), {
    autoScroll, reasoningMessageId: "thought", findTurnReasoningBlock: () => block,
  });
  view.tickSmoothReasoningBodyScroll(block);
  assert.equal(top, 150, "pending animation does not overwrite the reader's position");
  autoScroll.following = true;
  view.tickSmoothReasoningBodyScroll(block);
  assert.ok(top > 150, "Thinking follows again after the transcript resumes");
});

test("a queued Write preview pin respects a later user scroll", () => {
  const card = document.createElement("section");
  const lines = document.createElement("div");
  lines.className = "tool-file-lines";
  card.append(lines);
  let top = 0;
  Object.defineProperties(lines, {
    scrollHeight: { value: 1000 },
    scrollTop: { get: () => top, set: value => { top = value; } },
  });
  const autoScroll = { following: true };
  const view = Object.assign(Object.create(ConversationView.prototype), { autoScroll });
  const original = globalThis.requestAnimationFrame;
  let scheduled = () => {};
  globalThis.requestAnimationFrame = callback => { scheduled = () => callback(0); return 1; };
  try {
    view.scrollStreamingWritePreviewToBottom(card);
    assert.equal(top, 1000);
    autoScroll.following = false;
    top = 200;
    scheduled();
    assert.equal(top, 200, "layout-frame pin cannot override a user scroll");
  } finally {
    globalThis.requestAnimationFrame = original;
  }
});


test("automatic approval results share one line and expire independently", async ({ mock }) => {
  const { AutoApprovalNoticeView } = await import("./AutoApprovalNoticeView.js");
  mock.timers.enable({ apis: ["setTimeout"] });
  const notice = new AutoApprovalNoticeView();
  const row = () => notice.root.querySelector(".conversation-auto-decision");
  const label = () => row()?.querySelector(".conversation-auto-decision-verdict")?.textContent;
  const approval = { requestId: "a", toolName: "read_file", verdict: "approved" as const, reason: "Read-only" };
  notice.show(approval);
  assert.equal(label(), "Approved");
  mock.timers.tick(1000);
  notice.show(approval);
  notice.show({ ...approval, requestId: "b" });
  assert.equal(label(), "2 approved");
  notice.show({ requestId: "c", toolName: "write_file", verdict: "denied", reason: "Outside the project" });

  assert.equal(notice.root.getAttribute("role"), "status");
  assert.equal(notice.root.childElementCount, 1);
  assert.equal(row()?.getAttribute("data-verdict"), "denied");
  assert.equal(row()?.querySelectorAll("svg").length, 1);
  assert.match(row()?.textContent ?? "", /write_file.*Outside the project/);
  assert.equal(label(), "2 approved · 1 denied");

  mock.timers.tick(3999);
  assert.equal(label(), "2 approved · 1 denied");
  mock.timers.tick(1);
  assert.equal(label(), "Denied");
  mock.timers.tick(2999);
  assert.equal(notice.root.classList.contains("is-leaving"), false);
  mock.timers.tick(1);
  assert.equal(notice.root.classList.contains("is-leaving"), true);
  mock.timers.tick(150);
  assert.equal(notice.root.childElementCount, 0);

  notice.show(approval);
  mock.timers.tick(4000);
  notice.show({ ...approval, requestId: "d" });
  mock.timers.tick(150);
  assert.equal(label(), "Approved", "a new result supersedes a pending fade");
  notice.destroy();
  mock.timers.tick(7000);
  assert.equal(notice.root.childElementCount, 0);
});

test("automatic remark history shows speech while normal reasoning remains expandable", async () => {
  const { textOnlyMessages } = await import("./textOnlyMessages.js");
  const messages = [
    message("normal-user", "user", "Explain this"),
    { ...message("normal-answer", "assistant", "Normal answer"), parts: [{type:"reasoning",text:"Normal reasoning evidence"}, {type:"text",text:"Normal answer"}] },
    { ...message("auto-answer", "assistant", "The report is complete"), parts: [{type:"reasoning",text:"Automatic internal reasoning"}, {type:"text",text:"The report is complete"}] },
  ];
  const { list } = await makeView(textOnlyMessages(messages, new Set(["auto-answer"])));
  assert.match(list.textContent ?? "", /The report is complete/);
  assert.doesNotMatch(list.textContent ?? "", /Automatic internal reasoning/);
  assert.match(list.textContent ?? "", /Normal reasoning evidence/);
  assert.equal(list.querySelectorAll(".conversation-reasoning").length, 1);
  assert.equal(messages[2]!.parts.length, 2, "display filtering preserves the original record");
});

test("consecutive loadEarlierMessages pages keep the sentinel at the top of the list", async () => {
  const { view, list } = await makeView([]);
  Object.assign(view, {
    messagesEl: list,
    autoScroll: { following: false, follow: () => {}, snapIfFollowing: () => {}, restoreTop: () => {} },
    maybeTriggerLoadEarlier: () => {},
  });
  await view.renderMessages(
    [message("u3", "user", "Third"), message("a3", "assistant", "Answer 3")],
    { ...options, window: { firstMessageId: "u3", hasMore: true, remainingTurns: 2 } },
  );
  assert.equal(list.firstElementChild?.classList.contains("conversation-load-earlier"), true);

  await view.loadEarlierMessages("u3", {
    messages: [message("u2", "user", "Second"), message("a2", "assistant", "Answer 2")],
    window: { firstMessageId: "u2", hasMore: true, remainingTurns: 1 },
  });
  assert.equal(list.firstElementChild?.classList.contains("conversation-load-earlier"), true);
  assert.equal(list.querySelectorAll(".conversation-load-earlier").length, 1);

  await view.loadEarlierMessages("u2", {
    messages: [message("u1", "user", "First"), message("a1", "assistant", "Answer 1")],
    window: { firstMessageId: "u1", hasMore: false, remainingTurns: 0 },
  });
  assert.equal(list.querySelector(".conversation-load-earlier"), null);
  const prompts = [...list.querySelectorAll(".conversation-msg-user .message-part-text")].map((el) => el.textContent?.trim());
  assert.deepEqual(prompts, ["First", "Second", "Third"]);
});

test("demo cards pointing to the same preview file hide earlier cards across full render, live updates, parked turns, and loadEarlier", async () => {
  const demoCall = (id: string, path: string, status = "done") => ({
    type: "tool_call",
    id,
    name: "present_demo",
    status,
    arguments: { path, title: `Demo ${id}`, params: [] },
    argumentsRaw: "",
  });
  const demoResult = (id: string, uri: string, returnCode = 0) => ({
    type: "tool_result",
    toolCallId: id,
    returnCode,
    content: returnCode === 0
      ? [{ type: "attachment", kind: "file", uri, name: "index.html", mimeType: "text/html" }]
      : [{ type: "text", text: "Invalid demo" }],
  });

  const { view, list } = await makeView([]);
  Object.assign(view, {
    messagesEl: list,
    autoScroll: { following: false, follow: () => {}, snapIfFollowing: () => {}, restoreTop: () => {} },
    maybeTriggerLoadEarlier: () => {},
  });

  // 1. Full render with multiple demo cards for the same file and a distinct file.
  const initialMessages: Message[] = [
    message("u1", "user", "First demo"),
    { id: "a1", role: "assistant", createdAt: 1001, parts: [demoCall("demo_a1", "E:\\ws\\demos\\a\\index.html")] },
    { id: "t1", role: "tool", createdAt: 1002, parts: [demoResult("demo_a1", "file:///E:/ws/demos/a/index.html")] },
    message("u2", "user", "Second demo (different file)"),
    { id: "a2", role: "assistant", createdAt: 1003, parts: [demoCall("demo_b1", "E:\\ws\\demos\\b\\index.html")] },
    { id: "t2", role: "tool", createdAt: 1004, parts: [demoResult("demo_b1", "file:///E:/ws/demos/b/index.html")] },
    message("u3", "user", "Update first demo"),
    { id: "a3", role: "assistant", createdAt: 1005, parts: [demoCall("demo_a2", "e:/ws/demos/a/./index.html"), { type: "text", text: "Updated A" }] },
    { id: "t3", role: "tool", createdAt: 1006, parts: [demoResult("demo_a2", "file:///E:/ws/demos/a/index.html")] },
  ];

  await view.renderMessages(initialMessages, {
    ...options,
    window: { firstMessageId: "u1", hasMore: true, remainingTurns: 1 },
  });

  const renderedDemoIds = () =>
    view.turnVirtualizer
      .collectInOrder<HTMLElement>(".content-card-demo-tool[data-tool-call-id]")
      .map((card) => card.dataset.toolCallId);

  assert.deepEqual(renderedDemoIds(), ["demo_b1", "demo_a2"]);
  assert.equal(list.querySelector('[data-message-id="a1"]'), null, "assistant row holding only the superseded demo is omitted");

  // 2. Loading an earlier page with an older demo for file A skips it, while keeping an unrelated older demo C.
  await view.loadEarlierMessages("u1", {
    messages: [
      message("u0", "user", "Earliest demo"),
      {
        id: "a0",
        role: "assistant",
        createdAt: 900,
        parts: [
          demoCall("demo_a0", "E:\\ws\\demos\\a\\index.html"),
          demoCall("demo_c0", "E:\\ws\\demos\\c\\index.html"),
        ],
      },
      {
        id: "t0",
        role: "tool",
        createdAt: 901,
        parts: [
          demoResult("demo_a0", "file:///E:/ws/demos/a/index.html"),
          demoResult("demo_c0", "file:///E:/ws/demos/c/index.html"),
        ],
      },
    ],
    window: { firstMessageId: "u0", hasMore: false, remainingTurns: 0 },
  });
  assert.deepEqual(renderedDemoIds(), ["demo_c0", "demo_b1", "demo_a2"]);

  // 3. Live tool_finished for a failed demo on file A must NOT remove the existing working demo_a2.
  const turn4User = message("u4", "user", "Try updating A again");
  const failCall = demoCall("demo_a_fail", "E:\\ws\\demos\\a\\index.html", "error");
  const failMessages: Message[] = [
    ...initialMessages,
    turn4User,
    { id: "a4", role: "assistant", createdAt: 1010, parts: [failCall] },
    { id: "t4", role: "tool", createdAt: 1011, parts: [demoResult("demo_a_fail", "file:///E:/ws/demos/a/index.html", 5)] },
  ];
  const failCtx = buildMessageRenderContext(failMessages, options);
  view.reconcileUserMessage(turn4User, failCtx);
  assert.equal(view.upsertFinishedToolCard("a4", "demo_a_fail", failCall, failCtx), true);
  assert.deepEqual(renderedDemoIds(), ["demo_c0", "demo_b1", "demo_a2", "demo_a_fail"]);

  // 4. Live tool_finished for a succeeded demo on file A removes BOTH demo_a2 and demo_a_fail.
  const okCall = demoCall("demo_a3", "E:\\ws\\demos\\a\\index.html", "done");
  const okMessages: Message[] = [
    ...failMessages,
    { id: "a5", role: "assistant", createdAt: 1012, parts: [okCall] },
    { id: "t5", role: "tool", createdAt: 1013, parts: [demoResult("demo_a3", "file:///E:/ws/demos/a/index.html", 0)] },
  ];
  const okCtx = buildMessageRenderContext(okMessages, options);
  assert.equal(view.upsertFinishedToolCard("a5", "demo_a3", okCall, okCtx), true);
  assert.deepEqual(renderedDemoIds(), ["demo_c0", "demo_b1", "demo_a3"]);
  assert.equal(list.querySelector('[data-message-id="a4"]'), null, "empty assistant row for removed failed demo is cleaned up");
  assert.ok(list.querySelector('[data-message-id="a3"]'), "assistant row with remaining text survives demo removal");

  // 5. Updating file B via finalizeTurn (single-turn slice) still prunes demo_b1 from an earlier turn.
  const turn5User = message("u5", "user", "Update B");
  const b2Call = demoCall("demo_b2", "E:\\ws\\demos\\b\\index.html", "done");
  const turn5Messages: Message[] = [
    turn5User,
    { id: "a6", role: "assistant", createdAt: 1020, parts: [b2Call] },
    { id: "t6", role: "tool", createdAt: 1021, parts: [demoResult("demo_b2", "file:///E:/ws/demos/b/index.html", 0)] },
  ];
  view.reconcileUserMessage(turn5User, buildMessageRenderContext(turn5Messages, options));
  assert.equal(await view.finalizeTurn(turn5Messages, options), true);
  assert.deepEqual(renderedDemoIds(), ["demo_c0", "demo_a3", "demo_b2"]);
  assert.equal(list.querySelector('[data-message-id="a2"]'), null, "earlier turn's demo-only row is pruned by finalizeTurn");

  // 6. Pruning also reaches into turns parked by ConversationTurnVirtualizer.
  const fillerTurns: Message[] = [
    message("u_p0", "user", "Demo P"),
    { id: "a_p0", role: "assistant", createdAt: 100, parts: [demoCall("demo_p1", "E:\\ws\\demos\\p\\index.html")] },
    { id: "t_p0", role: "tool", createdAt: 101, parts: [demoResult("demo_p1", "file:///E:/ws/demos/p/index.html")] },
  ];
  for (let i = 1; i <= 8; i += 1) {
    fillerTurns.push(
      message(`u_fill_${i}`, "user", `Turn ${i}`),
      message(`a_fill_${i}`, "assistant", `Reply ${i}`),
    );
  }
  await view.renderMessages(fillerTurns, options);
  const firstTurnEl = list.querySelector<HTMLElement>(".conversation-turn")!;
  assert.equal(view.turnVirtualizer.park(firstTurnEl, 240), true, "first turn is parked");
  assert.equal(list.querySelector('[data-tool-call-id="demo_p1"]'), null, "parked demo is off the live DOM");
  assert.deepEqual(renderedDemoIds(), ["demo_p1"]);

  const turnLatestUser = message("u_p1", "user", "Update Demo P");
  const p2Call = demoCall("demo_p2", "e:/ws/demos/p/index.html", "done");
  const turnLatestMessages: Message[] = [
    turnLatestUser,
    { id: "a_p1", role: "assistant", createdAt: 900, parts: [p2Call] },
    { id: "t_p1", role: "tool", createdAt: 901, parts: [demoResult("demo_p2", "file:///E:/ws/demos/p/index.html")] },
  ];
  const latestCtx = buildMessageRenderContext(turnLatestMessages, options);
  view.reconcileUserMessage(turnLatestUser, latestCtx);
  assert.equal(view.upsertFinishedToolCard("a_p1", "demo_p2", p2Call, latestCtx), true);
  assert.deepEqual(renderedDemoIds(), ["demo_p2"]);

  view.turnVirtualizer.restore(firstTurnEl, false);
  assert.equal(firstTurnEl.querySelector('[data-tool-call-id="demo_p1"]'), null, "restored parked turn no longer contains superseded demo");
  assert.equal(firstTurnEl.querySelector('[data-message-id="a_p0"]'), null, "restored parked turn cleaned up empty demo row");
});

test("setStatusLine resuming a collapsed turn reasoning block without live timing data hides the timer", async () => {
  const { view, list } = await makeView([]);
  await view.renderMessages(
    [
      message("u1", "user", "inspect repo"),
      {
        id: "a1",
        role: "assistant",
        createdAt: 200,
        parts: [
          {
            type: "tool_call",
            id: "tc-read",
            name: "read_file",
            status: "done",
            arguments: { path: "src/index.ts" },
          },
        ],
      },
    ],
    { ...options, sessionStatus: "running" },
  );

  const blockBefore = list.querySelector<HTMLElement>("[data-turn-reasoning='1']");
  assert.ok(blockBefore, "hidden tool renders a collapsed turn reasoning block");
  assert.equal(blockBefore.dataset.mode, "collapsed");

  view.setStatusLine("Thinking…", true);
  const blockAfter = list.querySelector<HTMLElement>("[data-turn-reasoning='1']");
  assert.equal(blockAfter, blockBefore, "resumes the existing turn reasoning block");
  assert.equal(blockAfter?.dataset.mode, "streaming");
  const meta = blockAfter?.querySelector<HTMLElement>(".conversation-reasoning-meta");
  assert.ok(meta, "reasoning meta element exists");
  assert.equal(meta.textContent, "", "no 0s timer shown without live timing data");
  assert.equal(meta.hidden, true, "reasoning meta stays hidden without timing data");
});
