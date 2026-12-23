import assert from "node:assert/strict";
import test from "node:test";
import { createDirtyRegion, createSectionRenderer } from "./dirtyRegion.js";

test("createSectionRenderer skips renders when signature is unchanged and respects force/reset", () => {
  const rendered: string[] = [];
  const section = createSectionRenderer<{ id: string; rev: number }>({
    signature: (d) => `${d.id}:${d.rev}`,
    render: (d) => rendered.push(`${d.id}@${d.rev}`),
  });

  assert.equal(section.update({ id: "a", rev: 1 }), true);
  assert.equal(section.update({ id: "a", rev: 1 }), false);
  assert.equal(section.update({ id: "a", rev: 2 }), true);
  assert.equal(section.update({ id: "a", rev: 2 }, true), true);
  section.reset();
  assert.equal(section.lastSignature(), null);
  assert.equal(section.update({ id: "a", rev: 2 }), true);

  assert.deepEqual(rendered, ["a@1", "a@2", "a@2", "a@2"]);
});

test("createDirtyRegion defers hidden updates and flushes once upon becoming visible", () => {
  const painted: number[] = [];
  const region = createDirtyRegion<number>({
    visible: false,
    signature: (n) => String(n),
    render: (n) => painted.push(n),
  });

  // Hidden updates coalesce and do not paint
  assert.equal(region.invalidate(1), false);
  assert.equal(region.invalidate(2), false);
  assert.equal(region.invalidate(3), false);
  assert.equal(region.isDirty(), true);
  assert.deepEqual(painted, []);

  // Becoming visible paints only the latest snapshot once
  assert.equal(region.setVisible(true), true);
  assert.equal(region.isDirty(), false);
  assert.deepEqual(painted, [3]);

  // Same signature while visible is a no-op
  assert.equal(region.invalidate(3), false);
  assert.deepEqual(painted, [3]);

  // Hide, invalidate back to already-rendered signature, then show -> no repaint
  region.setVisible(false);
  assert.equal(region.invalidate(3), false);
  assert.equal(region.isDirty(), false);
  assert.equal(region.setVisible(true), false);
  assert.deepEqual(painted, [3]);

  // Hide, invalidate to new value, show -> repaints once
  region.setVisible(false);
  assert.equal(region.invalidate(4), false);
  assert.equal(region.isDirty(), true);
  assert.equal(region.setVisible(true), true);
  assert.deepEqual(painted, [3, 4]);
});
