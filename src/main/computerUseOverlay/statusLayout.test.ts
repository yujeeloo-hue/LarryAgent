import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { STATUS_GUARD, statusFrame, statusOverlap } from "./statusLayout.js";

const workArea = { x: 0, y: 25, width: 1440, height: 850 };
const chip = { width: 100, height: 30 };

function guard(pointer: { x: number; y: number }) {
  return {
    x: pointer.x + STATUS_GUARD.left,
    y: pointer.y + STATUS_GUARD.top,
    width: STATUS_GUARD.right - STATUS_GUARD.left,
    height: STATUS_GUARD.bottom - STATUS_GUARD.top,
  };
}

describe("status hud layout", () => {
  it("defaults below-right of the pointer", () => {
    const frame = statusFrame(chip, { x: 500, y: 300 }, workArea);
    assert.equal(frame.anchor, "below-right");
    assert.deepEqual({ x: frame.x, y: frame.y }, { x: 514, y: 332 });
  });

  it("flips to the left near the right edge", () => {
    const frame = statusFrame(chip, { x: 1400, y: 300 }, workArea);
    assert.equal(frame.anchor, "below-left");
    assert.equal(frame.x + frame.width, 1386);
  });

  it("flips above near the bottom edge", () => {
    const frame = statusFrame(chip, { x: 500, y: 860 }, workArea);
    assert.equal(frame.anchor, "above-right");
    assert.equal(frame.y + frame.height, 848);
  });

  it("keeps the chip inside the work area at every corner", () => {
    for (const pointer of [
      { x: 5, y: 5 },
      { x: 1435, y: 5 },
      { x: 5, y: 870 },
      { x: 1435, y: 870 },
    ]) {
      const frame = statusFrame(chip, pointer, workArea);
      assert.ok(frame.x >= workArea.x + 10, `left ${frame.x}`);
      assert.ok(frame.y >= workArea.y + 10, `top ${frame.y}`);
      assert.ok(frame.x + frame.width <= workArea.x + workArea.width - 10, `right ${frame.x + frame.width}`);
      assert.ok(frame.y + frame.height <= workArea.y + workArea.height - 10, `bottom ${frame.y + frame.height}`);
    }
  });

  it("never covers the pointer hotspot in free space", () => {
    for (const pointer of [
      { x: 500, y: 300 },
      { x: 300, y: 500 },
      { x: 1000, y: 700 },
      { x: 720, y: 425 },
    ]) {
      const frame = statusFrame(chip, pointer, workArea);
      assert.equal(statusOverlap(frame, guard(pointer)), 0, `covered at ${pointer.x},${pointer.y}`);
    }
  });
});
