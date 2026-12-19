import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";
import { parseHTML } from "linkedom";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
const moduleLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request.includes("?raw")) return "";
  return moduleLoad.call(this, request, parent, isMain);
};

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, { document: dom.document, window: dom.window });

type FakeDialog = HTMLElement & {
  returnValue: string;
  showModal(): void;
  close(value?: string): void;
};
const dialogs: FakeDialog[] = [];
const createElement = dom.document.createElement.bind(dom.document);
Object.assign(dom.document, {
  createElement(tag: string, options?: unknown) {
    const el = createElement(tag, options as never) as FakeDialog;
    if (tag === "dialog") {
      el.returnValue = "";
      el.showModal = () => {};
      el.close = (value = "") => {
        el.returnValue = value;
        el.dispatchEvent(new dom.window.Event("close"));
      };
      dialogs.push(el);
    }
    return el;
  },
});

let Controller: typeof import("./ConversationController.js").ConversationController;
test.before(async () => {
  ({ ConversationController: Controller } = await import("./ConversationController.js"));
});

const checkpoint = {
  sessionId: "sess-1",
  turnAnchorMessageId: "msg-1",
  files: [],
} as never;

function harness() {
  const calls: Array<Record<string, unknown>> = [];
  window.jellybot = {
    applyTurnCheckpoint: async (request: Record<string, unknown>) => {
      calls.push(request);
      return {
        ok: true,
        appliedCount: 0,
        skippedAlreadyCount: 0,
        skippedTooLargeCount: 0,
        skippedMissingBlobCount: 0,
        skippedConflictCount: 0,
        trashedCount: 0,
        affectedPaths: [],
        conflicts: [],
      };
    },
  } as unknown as NonNullable<Window["jellybot"]>;
  const controller = Object.assign(Object.create(Controller.prototype), { destroyed: false });
  return { controller, calls };
}

async function nextDialog(): Promise<FakeDialog> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  const dialog = dialogs.at(-1);
  assert.ok(dialog, "expected a confirmation dialog");
  return dialog;
}

test("card-header Revert asks before touching files, cancel leaves them untouched", async () => {
  const h = harness();
  dialogs.length = 0;
  const pending = h.controller.handleApplyCheckpoint({ checkpoint, direction: "revert" });
  const dialog = await nextDialog();
  assert.equal(dialog.querySelector("h2")?.textContent, "Revert changes?");
  assert.equal(
    dialog.querySelector("#message-panel-message")?.textContent,
    "This discards the edits from this turn and restores the affected files to their previous state.",
  );
  assert.equal(dialog.querySelector(".action-danger")?.textContent, "Revert");
  assert.equal(h.calls.length, 0);
  dialog.close("cancel");
  assert.deepEqual(await pending, {});
  assert.equal(h.calls.length, 0);
});

test("confirming the dialog proceeds to the conflict pre-check", async () => {
  const h = harness();
  dialogs.length = 0;
  const pending = h.controller.handleApplyCheckpoint({ checkpoint, direction: "revert" });
  const dialog = await nextDialog();
  assert.equal(h.calls.length, 0);
  dialog.close("confirm");
  assert.equal((await pending).notice, null);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0]!.conflictPolicy, "abort");
  assert.equal(h.calls[0]!.direction, "revert");
});

test("per-file Revert and Re-apply stay one-step", async () => {
  const h = harness();
  dialogs.length = 0;
  await h.controller.handleApplyCheckpoint({
    checkpoint,
    direction: "revert",
    pathKeys: ["src/a.ts"],
  });
  await h.controller.handleApplyCheckpoint({ checkpoint, direction: "reapply" });
  assert.equal(dialogs.length, 0);
  assert.equal(h.calls.length, 2);
  assert.deepEqual(
    h.calls.map((call) => call.conflictPolicy),
    ["abort", "abort"],
  );
});

test("pure later-turn cascade prompts with cascade action and syncs all updated checkpoints", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const updatedViews: Array<{ anchor: string; hasFeedback: boolean }> = [];
  const cp1 = { sessionId: "sess-1", turnAnchorMessageId: "msg-1", files: [] };
  const cp2 = { sessionId: "sess-1", turnAnchorMessageId: "msg-2", files: [] };
  window.jellybot = {
    applyTurnCheckpoint: async (request: Record<string, unknown>) => {
      calls.push(request);
      if (request.conflictPolicy === "abort") {
        return {
          ok: false,
          abortedForConflicts: true,
          appliedCount: 0,
          skippedAlreadyCount: 0,
          skippedTooLargeCount: 0,
          skippedMissingBlobCount: 0,
          skippedConflictCount: 1,
          trashedCount: 0,
          cleanCount: 1,
          cascadeTurnCount: 1,
          affectedPaths: [],
          conflicts: [
            {
              pathKey: "/repo/a.ts",
              displayPath: "/repo/a.ts",
              relativePath: "a.ts",
              reason: "later_turn",
              cascadeTurnCount: 1,
              cascadeAnchorIds: ["msg-2"],
            },
          ],
        };
      }
      return {
        ok: true,
        appliedCount: 2,
        skippedAlreadyCount: 0,
        skippedTooLargeCount: 0,
        skippedMissingBlobCount: 0,
        skippedConflictCount: 0,
        trashedCount: 0,
        cascadeTurnCount: 1,
        checkpoint: cp1,
        updatedCheckpoints: [cp1, cp2],
        affectedPaths: ["/repo/a.ts"],
        conflicts: [],
      };
    },
  } as unknown as NonNullable<Window["jellybot"]>;
  const turnCheckpointsByAnchor = new Map<string, unknown>();
  const controller = Object.assign(Object.create(Controller.prototype), {
    destroyed: false,
    turnCheckpointsByAnchor,
    view: {
      updateTurnCheckpoint: (anchor: string, _cp: unknown, feedback: unknown) => {
        updatedViews.push({ anchor, hasFeedback: feedback !== undefined });
      },
    },
    refreshGitStats: async () => {},
  });

  dialogs.length = 0;
  const pending = controller.handleApplyCheckpoint({
    checkpoint: cp1,
    direction: "revert",
    pathKeys: ["/repo/a.ts"],
  });
  const dialog = await nextDialog();
  assert.equal(dialog.querySelector("h2")?.textContent, "Later turn will also be reverted");
  const buttons = [...dialog.querySelectorAll("button")] as HTMLButtonElement[];
  const acceptBtn = buttons.find((b) => b.value === "cascade");
  assert.ok(acceptBtn);
  assert.equal(acceptBtn.textContent, "Revert with later turns");
  const skipBtn = buttons.find((b) => b.value === "skip");
  assert.equal(skipBtn?.textContent, "Revert 1 unaffected");
  dialog.close("cascade");

  const feedback = await pending;
  assert.deepEqual(
    calls.map((c) => c.conflictPolicy),
    ["abort", "cascade"],
  );
  assert.equal(feedback.notice?.text, "Reverted with 1 later turn");
  assert.equal(feedback.notice?.warn, false);
  assert.equal(turnCheckpointsByAnchor.has("msg-1"), true);
  assert.equal(turnCheckpointsByAnchor.has("msg-2"), true);
  assert.deepEqual(updatedViews, [
    { anchor: "msg-1", hasFeedback: true },
    { anchor: "msg-2", hasFeedback: false },
  ]);
});

test("cascade policy falling into newly introduced disk drift re-prompts for overwrite", async () => {
  const calls: Array<Record<string, unknown>> = [];
  window.jellybot = {
    applyTurnCheckpoint: async (request: Record<string, unknown>) => {
      calls.push(request);
      if (request.conflictPolicy === "abort") {
        return {
          ok: false,
          abortedForConflicts: true,
          appliedCount: 0,
          skippedAlreadyCount: 0,
          skippedTooLargeCount: 0,
          skippedMissingBlobCount: 0,
          skippedConflictCount: 1,
          trashedCount: 0,
          cleanCount: 0,
          cascadeTurnCount: 1,
          affectedPaths: [],
          conflicts: [
            {
              pathKey: "/repo/a.ts",
              displayPath: "/repo/a.ts",
              relativePath: "a.ts",
              reason: "later_turn",
              cascadeTurnCount: 1,
            },
          ],
        };
      }
      if (request.conflictPolicy === "cascade") {
        return {
          ok: false,
          abortedForConflicts: true,
          appliedCount: 0,
          skippedAlreadyCount: 0,
          skippedTooLargeCount: 0,
          skippedMissingBlobCount: 0,
          skippedConflictCount: 1,
          trashedCount: 0,
          cleanCount: 0,
          cascadeTurnCount: 1,
          affectedPaths: [],
          conflicts: [
            {
              pathKey: "/repo/a.ts",
              displayPath: "/repo/a.ts",
              relativePath: "a.ts",
              reason: "modified",
              cascadeTurnCount: 1,
            },
          ],
        };
      }
      return {
        ok: true,
        appliedCount: 1,
        skippedAlreadyCount: 0,
        skippedTooLargeCount: 0,
        skippedMissingBlobCount: 0,
        skippedConflictCount: 0,
        trashedCount: 1,
        cascadeTurnCount: 1,
        affectedPaths: ["/repo/a.ts"],
        conflicts: [],
      };
    },
  } as unknown as NonNullable<Window["jellybot"]>;
  const controller = Object.assign(Object.create(Controller.prototype), {
    destroyed: false,
    turnCheckpointsByAnchor: new Map(),
    view: { updateTurnCheckpoint: () => {} },
    refreshGitStats: async () => {},
  });

  dialogs.length = 0;
  const pending = controller.handleApplyCheckpoint({
    checkpoint,
    direction: "revert",
    pathKeys: ["/repo/a.ts"],
  });
  const firstDialog = await nextDialog();
  const firstButtons = [...firstDialog.querySelectorAll("button")] as HTMLButtonElement[];
  assert.ok(firstButtons.some((b) => b.value === "cascade"));
  firstDialog.close("cascade");

  const secondDialog = await nextDialog();
  assert.notEqual(secondDialog, firstDialog);
  assert.equal(secondDialog.querySelector("h2")?.textContent, "1 conflicted file");
  const secondButtons = [...secondDialog.querySelectorAll("button")] as HTMLButtonElement[];
  const overwriteBtn = secondButtons.find((b) => b.value === "overwrite");
  assert.equal(overwriteBtn?.textContent, "Revert all & overwrite");
  secondDialog.close("overwrite");

  const feedback = await pending;
  assert.deepEqual(
    calls.map((c) => c.conflictPolicy),
    ["abort", "cascade", "overwrite"],
  );
  assert.equal(feedback.notice?.text, "Reverted with 1 later turn · 1 trashed");
});
