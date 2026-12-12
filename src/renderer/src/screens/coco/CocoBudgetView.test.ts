import assert from "node:assert/strict";
import test from "node:test";
import { parseHTML } from "linkedom";
import { CocoBudgetView } from "./CocoBudgetView.js";

const { document } = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, { document });
const dailyLimit = 1_000_000;
const budget = { daily: 428_000, estimated: false };

test("only the daily values and a single progress bar are visible", () => {
  const view = new CocoBudgetView(budget, dailyLimit);
  assert.equal(view.root.querySelector(".coco-budget-heading")?.textContent, "Daily token usage");
  assert.equal(view.root.querySelector(".coco-budget-amounts")?.textContent, "428,000 / 1,000,000");
  assert.equal(view.root.querySelectorAll("progress").length, 1);
  assert.equal(view.root.querySelector(".coco-budget-status")?.hasAttribute("hidden"), true);
  assert.equal(view.root.querySelector("time"), null);
});

test("live usage and limit changes update the existing bar", () => {
  const view = new CocoBudgetView({ ...budget, daily: 920_000 }, dailyLimit);
  const bar = view.root.querySelector("progress")!;
  assert.equal(view.root.dataset.level, "near");
  view.update({ ...budget, daily: 920_200 }, dailyLimit);
  assert.equal(view.root.querySelector("progress"), bar);
  assert.equal(bar.getAttribute("value"), "920200");
  view.update({ ...budget, daily: 920_200 }, 2_000_000);
  assert.equal(bar.getAttribute("max"), "2000000");
  assert.equal(view.root.dataset.level, "normal");
});

test("reset budget delegates without clearing displayed usage itself", () => {
  let resets = 0;
  const view = new CocoBudgetView(budget, dailyLimit, () => { resets++; });
  const reset = view.root.querySelector(".coco-budget-reset") as HTMLButtonElement;
  assert.equal(reset.textContent, "Reset budget");
  reset.click();
  assert.equal(resets, 1);
  assert.equal(view.root.querySelector("progress")?.getAttribute("value"), "428000");
});

test("over-budget and estimated usage retain truthful amounts", () => {
  const view = new CocoBudgetView({ daily: 1_250_000, estimated: true }, dailyLimit);
  const bar = view.root.querySelector("progress")!;
  assert.equal(bar.getAttribute("value"), "1000000");
  assert.match(bar.getAttribute("aria-valuetext")!, /125%.*1,250,000 \/ 1,000,000 tokens.*includes estimates/);
  assert.equal(view.root.querySelector(".coco-budget-amounts")?.textContent, "1,250,000 / 1,000,000");
  assert.equal(view.root.querySelector(".coco-budget-status:not([hidden])")?.textContent, "Limit reached");
  view.update({ daily: 0, estimated: false }, dailyLimit);
  assert.equal(bar.getAttribute("value"), "0");
  assert.equal(view.root.querySelector(".coco-budget-status")?.hasAttribute("hidden"), true);
});
