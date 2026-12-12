import assert from "node:assert/strict";
import test from "node:test";
import { computePromptAnchor } from "./promptAnchor.js";

const vp = { top: 0, bottom: 600 };
const row = (top: number, height = 40) => ({
  top,
  bottom: top + height,
  height,
});

test("first prompt on screen with none above → visible (fold), anchor = that row", () => {
  const first = row(50);
  const later = row(1500);
  assert.deepEqual(computePromptAnchor([first, later], vp), {
    visible: true,
    anchorIndex: 0,
  });
});

test("between two prompts with the later prompt on screen → expand with the preceding prompt", () => {
  const older = row(-800);
  const above = row(-200);
  const inView = row(50);
  assert.deepEqual(computePromptAnchor([older, above, inView], vp), {
    visible: false,
    anchorIndex: 1,
  });
});

test("later prompt crossing the top edge switches anchor once less than half stays visible", () => {
  const previous = row(-800);
  assert.deepEqual(
    computePromptAnchor([previous, row(-15), row(1500)], vp),
    { visible: false, anchorIndex: 0 },
  );
  assert.deepEqual(
    computePromptAnchor([previous, row(-25), row(1500)], vp),
    { visible: false, anchorIndex: 1 },
  );
});

test("several prompts on screen → anchor = bottom-most visible", () => {
  const a = row(0);
  const b = row(100);
  const c = row(3000);
  assert.deepEqual(computePromptAnchor([a, b, c], vp), {
    visible: true,
    anchorIndex: 1,
  });
});

test("scrolled into an older turn → expand with THAT prompt, not the latest", () => {
  const oldPrompt = row(-100);
  const latest = row(2000);
  const anchor = computePromptAnchor([oldPrompt, latest], vp);
  assert.deepEqual(anchor, { visible: false, anchorIndex: 0 });
});

test("above the first prompt entirely → anchor = first row", () => {
  const first = row(590);
  const second = row(1500);
  assert.deepEqual(computePromptAnchor([first, second], vp), {
    visible: false,
    anchorIndex: 0,
  });
});

test("half of the smaller side on screen counts as visible", () => {
  assert.equal(
    computePromptAnchor([row(290, 20)], vp)?.visible,
    true,
  );
  assert.equal(computePromptAnchor([row(595)], vp)?.visible, false);
});

test("no rows → null", () => {
  assert.equal(computePromptAnchor([], vp), null);
});
