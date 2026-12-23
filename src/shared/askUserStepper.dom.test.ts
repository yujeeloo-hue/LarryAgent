import assert from "node:assert/strict";
import test from "node:test";
import { parseHTML } from "linkedom";

import {
  buildAskStepperItemsFromProgress,
  cancelAskUserStepperFlush,
  createAskUserStepperCard,
} from "./askUserStepper.js";
import { parseAskPromptFromArgs, summarizeAskAnswerText, type UserAskAnswer } from "./askUser.js";

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  SVGElement: dom.SVGElement,
  Node: dom.Node,
  Event: dom.Event,
  MutationObserver: dom.MutationObserver,
});

test("Plan B stepper folds answered questions above the active step and lets users inspect & return", () => {
  const answers: unknown[] = [];
  const items = buildAskStepperItemsFromProgress(
    {
      requestId: "req-2",
      question: "Run extra checks?",
      options: ["Relay mobile", "Installer"],
      optionDetails: [
        { label: "Relay mobile", description: "Cover queue & CoCo", recommended: true },
        { label: "Installer", description: "Upgrade from 1.7.5.1" },
      ],
      allowCustom: true,
      allowMultiple: true,
    },
    {
      batchId: "tc-1",
      index: 1,
      total: 3,
      answered: [{ index: 0, question: "Release channel?", answer: "Canary", comment: "Watch reconnects" }],
    },
    answer => { answers.push(answer); },
  );

  const card = createAskUserStepperCard({
    groupKey: "batch-1",
    items,
    headerTitle: "CoCo",
  });
  assert.equal(card.querySelector(".ask-stepper-count")?.textContent, "2 / 3");
  const trailRows = card.querySelectorAll<HTMLButtonElement>(".ask-stepper-trail-row");
  assert.equal(trailRows.length, 1);
  assert.match(trailRows[0]!.textContent ?? "", /1\. Release channel\?/);
  assert.match(trailRows[0]!.textContent ?? "", /Canary/);
  assert.equal(card.querySelector(".content-card-ask-user-confirm")?.textContent, "Next question");

  // Peek back at the answered first step.
  trailRows[0]!.click();
  assert.equal(card.querySelector(".ask-stepper-count")?.textContent, "1 / 3");
  assert.equal(card.querySelector(".ask-stepper-comment")?.textContent, "Watch reconnects");
  const backBtn = card.querySelector<HTMLButtonElement>(".ask-stepper-back-btn");
  assert.ok(backBtn);
  backBtn.click();
  assert.equal(card.querySelector(".ask-stepper-count")?.textContent, "2 / 3");

  // Answer step 2.
  const checkbox = card.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  checkbox.checked = true;
  checkbox.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  card.querySelector<HTMLButtonElement>(".content-card-ask-user-confirm")!.click();
  assert.deepEqual(answers, [{ selected: "Relay mobile", selections: ["Relay mobile"], custom: false }]);
});

test("Plan B stepper collapses settled batch into a single toggleable summary card", () => {
  const first = summarizeAskAnswerText(JSON.stringify({
    selected_options: ["Canary"],
    custom_answer: null,
    comment: "Hold at 20%",
  }), 0);
  const second = summarizeAskAnswerText("User did not answer (cancelled).", 2);
  const card = createAskUserStepperCard({
    groupKey: "batch-done",
    items: [
      { id: "tc-1", question: "Channel?", answered: first },
      { id: "tc-2", question: "Cleanup?", answered: second },
    ],
  });
  assert.ok(card.classList.contains("is-settled"));
  assert.equal(card.querySelector(".ask-summary-title")?.textContent, "Answered · 2");
  const rows = card.querySelectorAll(".ask-summary-row");
  assert.equal(rows.length, 2);
  assert.equal(rows[0]!.querySelector(".ask-summary-a")?.textContent, "Canary");
  assert.equal(rows[0]!.querySelector(".ask-summary-c")?.textContent, "Hold at 20%");
  assert.equal(rows[1]!.querySelector(".ask-summary-a")?.textContent, "Cancelled");

  const toggle = card.querySelector<HTMLButtonElement>(".ask-summary-head")!;
  const list = card.querySelector<HTMLElement>(".ask-summary-list")!;
  assert.equal(list.hidden, false);
  toggle.click();
  assert.equal(list.hidden, true);
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
});

test("Plan B stepper shows waiting transition view between sequential ask_user calls", () => {
  const card = createAskUserStepperCard({
    groupKey: "batch-mid",
    items: [
      { id: "tc-1", question: "Q1?", answered: { answer: "Yes" } },
      { id: "tc-2", question: "Q2?" },
    ],
  });
  assert.equal(card.querySelector(".ask-stepper-count")?.textContent, "2 / 2");
  assert.equal(card.querySelectorAll(".ask-stepper-trail-row").length, 1);
  assert.equal(card.querySelector(".ask-stepper-review-q")?.textContent, "Q2?");
});

test("Plan B stepper stages multi-question answers for editing and flushes sequentially on the final step", async () => {
  const dispatched: Array<{ requestId: string; answer: UserAskAnswer }> = [];
  const q1 = parseAskPromptFromArgs({
    question: "Rollout channel?",
    options: [{ label: "Canary", recommended: true }, { label: "Stable" }],
  })!;
  const q2 = parseAskPromptFromArgs({
    question: "Extra checks?",
    options: [{ label: "Relay" }, { label: "Installer" }],
    multiple: true,
  })!;

  const groupKey = "batch-submit-1";
  const card1 = createAskUserStepperCard({
    groupKey,
    items: buildAskStepperItemsFromProgress(
      { requestId: "req-1", ...q1 },
      { batchId: "tc-1", index: 0, total: 2, answered: [], upcoming: [{ index: 1, id: "tc-2", ...q2 }] },
      answer => { dispatched.push({ requestId: "req-1", answer }); },
    ),
  });
  assert.equal(card1.querySelector(".content-card-ask-user-confirm")?.textContent, "Next question");

  // Stage Q1 ("Canary" + comment) — nothing dispatched yet.
  const r1 = card1.querySelector<HTMLInputElement>('input[value="Canary"]')!;
  r1.checked = true;
  r1.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  const t1 = card1.querySelector<HTMLTextAreaElement>(".content-card-ask-user-custom-input")!;
  t1.value = "Initial note";
  t1.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  card1.querySelector<HTMLButtonElement>(".content-card-ask-user-confirm")!.click();

  assert.equal(dispatched.length, 0, "first step stages locally instead of dispatching early");
  assert.equal(card1.querySelector(".ask-stepper-count")?.textContent, "2 / 2");
  assert.equal(card1.querySelector(".ask-stepper-trail-action")?.textContent, "Edit");
  assert.equal(card1.querySelector(".content-card-ask-user-confirm")?.textContent, "Submit all (2)");

  // Jump back via folded trail row and revise Q1 to "Stable".
  card1.querySelector<HTMLButtonElement>(".ask-stepper-trail-row")!.click();
  assert.equal(card1.querySelector(".ask-stepper-count")?.textContent, "1 / 2");
  assert.equal(card1.querySelector<HTMLTextAreaElement>(".content-card-ask-user-custom-input")?.value, "Initial note");
  const rStable = card1.querySelector<HTMLInputElement>('input[value="Stable"]')!;
  rStable.checked = true;
  rStable.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  const t1Edit = card1.querySelector<HTMLTextAreaElement>(".content-card-ask-user-custom-input")!;
  t1Edit.value = "Updated note";
  t1Edit.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  card1.querySelector<HTMLButtonElement>(".content-card-ask-user-confirm")!.click();
  assert.equal(dispatched.length, 0);
  assert.match(card1.querySelector(".ask-stepper-trail-value")?.textContent ?? "", /Stable/);

  // Answer final step Q2 -> triggers flush starting with revised Q1.
  const cb = card1.querySelector<HTMLInputElement>('input[value="Relay"]')!;
  cb.checked = true;
  cb.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  card1.querySelector<HTMLButtonElement>(".content-card-ask-user-confirm")!.click();
  assert.deepEqual(dispatched, [{
    requestId: "req-1",
    answer: { selected: "Stable", custom: false, comment: "Updated note" },
  }]);
  assert.equal(card1.querySelector(".ask-stepper-waiting-label")?.textContent, "Submitting answers…");

  // Re-render when Q2 becomes active -> auto-flushes staged Q2 via microtask.
  createAskUserStepperCard({
    groupKey,
    items: buildAskStepperItemsFromProgress(
      { requestId: "req-2", ...q2 },
      { batchId: "tc-1", index: 1, total: 2, answered: [{ index: 0, question: q1.question, answer: "Stable", comment: "Updated note" }] },
      answer => { dispatched.push({ requestId: "req-2", answer }); },
    ),
  });
  await Promise.resolve();
  assert.deepEqual(dispatched, [
    { requestId: "req-1", answer: { selected: "Stable", custom: false, comment: "Updated note" } },
    { requestId: "req-2", answer: { selected: "Relay", selections: ["Relay"], custom: false } },
  ]);

  // Cancelling flush on simulated failure exits submitting view while keeping Q2 staged for retry.
  cancelAskUserStepperFlush(groupKey);
  const retryCard = createAskUserStepperCard({
    groupKey,
    items: buildAskStepperItemsFromProgress(
      { requestId: "req-2", ...q2 },
      { batchId: "tc-1", index: 1, total: 2, answered: [{ index: 0, question: q1.question, answer: "Stable", comment: "Updated note" }] },
      answer => { dispatched.push({ requestId: "req-2", answer }); },
    ),
  });
  assert.equal(retryCard.querySelector<HTMLInputElement>('input[value="Relay"]')?.checked, true);
  assert.equal(retryCard.querySelector(".content-card-ask-user-confirm")?.textContent, "Confirm selection");
});
