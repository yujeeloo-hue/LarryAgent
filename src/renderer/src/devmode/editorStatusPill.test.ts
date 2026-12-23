import assert from "node:assert/strict";
import test from "node:test";
import {
  computeEditorStatusMode,
  morphStaggerStep,
  sameEditorStatusSnapshot,
  MORPH_STAGGER_BUDGET_MS,
  type EditorStatusSnapshot,
} from "./editorStatusPill.js";

function baseSnapshot(
  overrides: Partial<EditorStatusSnapshot> = {},
): EditorStatusSnapshot {
  return {
    running: false,
    progressText: "",
    ...overrides,
  };
}

test("editor status mode: spinner text only while running", () => {
  assert.deepEqual(
    computeEditorStatusMode(
      baseSnapshot({ running: true, progressText: "patch EditorArea.ts" }),
    ),
    { kind: "status", text: "patch EditorArea.ts" },
  );
  assert.equal(
    computeEditorStatusMode(
      baseSnapshot({ running: false, progressText: "patch EditorArea.ts" }),
    ).kind,
    "hidden",
  );
  assert.equal(
    computeEditorStatusMode(baseSnapshot({ running: true })).kind,
    "hidden",
  );
  assert.equal(
    computeEditorStatusMode(baseSnapshot({ running: true, progressText: "   " }))
      .kind,
    "hidden",
  );
});

test("sameEditorStatusSnapshot compares running and progressText", () => {
  const a: EditorStatusSnapshot = { running: true, progressText: "step 1" };
  assert.equal(sameEditorStatusSnapshot(null, a), false);
  assert.equal(sameEditorStatusSnapshot(a, { ...a }), true);
  assert.equal(
    sameEditorStatusSnapshot(a, { ...a, progressText: "step 2" }),
    false,
  );
  assert.equal(
    sameEditorStatusSnapshot(a, { ...a, running: false }),
    false,
  );
});

test("morphStaggerStep keeps the per-letter rise inside the budget", () => {
  assert.equal(morphStaggerStep(1), 14);
  assert.equal(morphStaggerStep(2), 14);
  assert.equal(morphStaggerStep(12), 14);
  assert.ok(morphStaggerStep(80) < 14);
  assert.ok(morphStaggerStep(80) > 0);
  for (let n = 2; n <= 200; n += 1) {
    const last = morphStaggerStep(n) * (n - 1);
    assert.ok(
      last <= MORPH_STAGGER_BUDGET_MS + 1e-9,
      `n=${n} tail delay ${last}ms exceeds the budget`,
    );
  }
});
