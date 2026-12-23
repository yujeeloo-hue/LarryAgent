import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  DOCK_REVEAL_EDGE_MARGIN,
  dockRevealTop,
} from "./dockRevealPosition.js";

const base = {
  pointerY: 500 as number | null,
  dockHeight: 168,
  hostTop: 30,
  hostBottom: 900,
  composerExcludeBottomPx: 104,
};

describe("dockRevealTop", () => {
  test("centres the dock on the pointer's current Y in host-local coordinates", () => {
    // pointer y=500, dock height 168 -> viewport top 416 -> host-local 386
    assert.equal(dockRevealTop(base), 386);
  });

  test("follows the pointer vertically between reveals", () => {
    const upper = dockRevealTop({ ...base, pointerY: 300 })!;
    const lower = dockRevealTop({ ...base, pointerY: 500 })!;
    assert.equal(upper, 186);
    assert.equal(lower - upper, 200);
  });

  test("clamps to the host top with the edge margin", () => {
    // pointer y=40 -> desired viewport top -44 -> min top 38 -> local 8
    assert.equal(dockRevealTop({ ...base, pointerY: 40 }), DOCK_REVEAL_EDGE_MARGIN);
  });

  test("clamps above the composer band at the host bottom", () => {
    // usable area ends at 900-104=796; max viewport top = 796-8-168=620 -> local 590
    const top = dockRevealTop({ ...base, pointerY: 780 });
    assert.equal(top, 590);
    assert.equal(30 + top! + 168, 796 - DOCK_REVEAL_EDGE_MARGIN);
  });

  test("returns null without a pointer Y so keyboard reveals keep CSS centring", () => {
    assert.equal(dockRevealTop({ ...base, pointerY: null }), null);
    assert.equal(dockRevealTop({ ...base, pointerY: Number.NaN }), null);
  });

  test("returns null when layout cannot be measured", () => {
    assert.equal(dockRevealTop({ ...base, dockHeight: 0 }), null);
    assert.equal(dockRevealTop({ ...base, dockHeight: Number.NaN }), null);
    assert.equal(dockRevealTop({ ...base, hostBottom: base.hostTop }), null);
  });

  test("keeps the dock at the top margin when it is taller than the usable area", () => {
    assert.equal(
      dockRevealTop({ ...base, dockHeight: 900, pointerY: 500 }),
      DOCK_REVEAL_EDGE_MARGIN,
    );
  });
});
