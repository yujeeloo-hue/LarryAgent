import test from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
});

const {
  attachmentNamesFromParts,
  createConvTaskSheet,
  promptTextFromParts,
} = await import("../src/convTaskSheet.js");

const plan = {
  createToolCallId: "call_plan",
  title: "Split the header",
  status: "active" as const,
  steps: [
    { id: "s1", title: "Inspect convChrome", status: "completed" as const },
    { id: "s2", title: "Wire the sheet", status: "in_progress" as const },
    { id: "s3", title: "Cover it with tests", status: "pending" as const },
  ],
};

test("the sheet starts closed and only the title opens it", () => {
  const sheet = createConvTaskSheet();
  assert.equal(sheet.isOpen(), false);
  assert.equal(sheet.root.dataset.open, "0");
  assert.equal(sheet.root.getAttribute("aria-hidden"), "true");

  sheet.open();
  assert.equal(sheet.isOpen(), true);
  assert.equal(sheet.root.dataset.open, "1");
  assert.equal(sheet.root.getAttribute("aria-hidden"), "false");

  sheet.close();
  assert.equal(sheet.isOpen(), false);
  assert.equal(sheet.root.dataset.open, "0");
});

test("tapping the scrim closes the sheet", () => {
  const sheet = createConvTaskSheet();
  sheet.open();
  const scrim = sheet.root.querySelector<HTMLElement>(".conv-task-scrim");
  assert.ok(scrim);
  scrim!.click();
  assert.equal(sheet.isOpen(), false);
});

test("opening re-reads the turn so the sheet is never stale", () => {
  let opened = 0;
  const sheet = createConvTaskSheet({ onOpen: () => { opened += 1; } });
  sheet.open();
  sheet.open();
  assert.equal(opened, 1, "a repeated open is a no-op");
  sheet.close();
  sheet.open();
  assert.equal(opened, 2);
});

test("the plan is rendered with the conversation's own plan card", () => {
  const sheet = createConvTaskSheet();
  sheet.render({ statusText: "Wire the sheet", plan, promptText: null, promptFiles: null });
  const status = sheet.root.querySelector(".conv-task-status-text");
  assert.equal(status?.textContent, "Wire the sheet");
  const card = sheet.root.querySelector(".conv-task-body .content-card-plan");
  assert.ok(card, "the sheet reuses createPlanCard so both surfaces stay identical");
  assert.equal(card.querySelector(".content-card-plan-meta")?.textContent, "1/3 · In progress");
  const steps = card.querySelectorAll(".content-card-plan-step");
  assert.equal(steps.length, 3);
  assert.equal(sheet.root.querySelector(".conv-task-prompt"), null);
});

test("without a plan the sheet shows the full prompt and its files", () => {
  const sheet = createConvTaskSheet();
  sheet.render({
    statusText: "Running",
    plan: null,
    promptText: "Strip the header down to the session title.",
    promptFiles: ["convChrome.ts", "main.ts"],
  });
  const prompt = sheet.root.querySelector(".conv-task-prompt");
  assert.ok(prompt);
  assert.equal(
    prompt!.querySelector(".conv-task-prompt-text")?.textContent,
    "Strip the header down to the session title.",
  );
  const chips = prompt!.querySelectorAll(".chat-attachment-chip");
  assert.equal(chips.length, 2);
  assert.equal(chips[1]?.textContent, "main.ts");
  assert.equal(sheet.root.querySelector(".content-card-plan"), null);
});

test("the timer sits on the status line and hides while idle", () => {
  const sheet = createConvTaskSheet();
  const timer = sheet.root.querySelector<HTMLElement>(".conv-task-timer");
  assert.ok(timer);
  sheet.setTimer("1:24");
  assert.equal(timer!.textContent, "1:24");
  assert.equal(timer!.hidden, false);
  sheet.setTimer("");
  assert.equal(timer!.hidden, true);
});

test("an unchanged model does not rebuild the body, a changed one does", () => {
  const sheet = createConvTaskSheet();
  const model = { statusText: "Wire the sheet", plan, promptText: null, promptFiles: null };
  sheet.render(model);
  const first = sheet.root.querySelector(".content-card-plan");
  sheet.render(model);
  assert.equal(sheet.root.querySelector(".content-card-plan"), first, "the same plan keeps its node");

  sheet.render({
    statusText: "Cover it with tests",
    plan: { ...plan, steps: plan.steps.map((s, i) => (i === 1 ? { ...s, status: "completed" as const } : s)) },
    promptText: null,
    promptFiles: null,
  });
  assert.notEqual(sheet.root.querySelector(".content-card-plan"), first, "a step change repaints");
});

test("clearing the model empties the sheet so a finished turn never lingers", () => {
  const sheet = createConvTaskSheet();
  sheet.render({ statusText: "Running", plan: null, promptText: "hello", promptFiles: null });
  assert.ok(sheet.root.querySelector(".conv-task-prompt"));
  sheet.render(null);
  assert.equal(sheet.root.querySelector(".conv-task-prompt"), null);
  assert.equal(sheet.root.querySelector(".conv-task-status-text")?.textContent, "");
  assert.equal(sheet.root.querySelector(".content-card-plan"), null);
});

test("promptTextFromParts joins text parts and collapses whitespace", () => {
  assert.equal(
    promptTextFromParts([
      { type: "text", text: "  帮我\n看看   这个 " },
      { type: "tool_call", id: "tc1" },
      { type: "text", text: "文件" },
    ]),
    "帮我 看看 这个 文件",
  );
  assert.equal(promptTextFromParts([{ type: "attachment", path: "a.png" }]), null);
  assert.equal(promptTextFromParts([]), null);
});

test("attachmentNamesFromParts collects attachment names with URI basename fallback", () => {
  assert.deepEqual(
    attachmentNamesFromParts([
      { type: "text", text: "看看" },
      { type: "attachment", name: "shot.png", uri: "file:///tmp/x.png" },
      { type: "attachment", uri: "https://x.test/a/b/report.pdf?sig=1" },
    ]),
    ["shot.png", "report.pdf"],
  );
  assert.equal(attachmentNamesFromParts([{ type: "text", text: "纯文本" }]), null);
  assert.equal(attachmentNamesFromParts([]), null);
});
