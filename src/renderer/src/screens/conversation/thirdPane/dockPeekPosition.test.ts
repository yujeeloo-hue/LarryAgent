import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  DOCK_PEEK_EDGE_MARGIN,
  DOCK_PEEK_FALLBACK_HEIGHT,
  dockPeekTop,
} from "./dockPeekPosition.js";

const base = {
  pointerY: null as number | null,
  dockTop: 200,
  dockHeight: 260,
  anchorTop: 80,
  peekHeight: 120,
  hostTop: 0,
  hostBottom: 700,
};

describe("dockPeekTop", () => {
  test("centres the peek on the pointer's current Y in dock-local coordinates", () => {
    // pointer y=300, card height 120 -> viewport top 240 -> dock-local 40
    assert.equal(dockPeekTop({ ...base, pointerY: 300 }), 40);
  });

  test("moves the peek vertically when the pointer sits higher or lower", () => {
    const upper = dockPeekTop({ ...base, pointerY: 260 });
    const lower = dockPeekTop({ ...base, pointerY: 420 });
    assert.ok(lower > upper);
    assert.equal(lower - upper, 160);
  });

  test("clamps to the host bottom so the card never clips below the pane", () => {
    // pointer y=660 -> desired top 600; max top = 700 - 8 - 120 = 572
    assert.equal(dockPeekTop({ ...base, pointerY: 660 }), 572 - 200);
  });

  test("clamps to the host top so the card never clips above the pane", () => {
    // pointer y=20 -> desired top -40; min top = 0 + 8
    assert.equal(dockPeekTop({ ...base, pointerY: 20 }), DOCK_PEEK_EDGE_MARGIN - 200);
  });

  test("anchors to the focused button when no pointer position is available", () => {
    assert.equal(dockPeekTop({ ...base, pointerY: null }), 76);
  });

  test("keeps the card top at the host margin when the card is taller than the host", () => {
    const top = dockPeekTop({ ...base, pointerY: 400, peekHeight: 900 });
    assert.equal(top, DOCK_PEEK_EDGE_MARGIN - 200);
  });

  test("uses the fallback height when the card has not been measured", () => {
    const top = dockPeekTop({ ...base, pointerY: 300, peekHeight: 0 });
    assert.equal(top, 300 - DOCK_PEEK_FALLBACK_HEIGHT / 2 - 200);
  });

  test("falls back to dock bounds when host layout is unavailable", () => {
    const inside = dockPeekTop({
      ...base,
      pointerY: 300,
      hostTop: 0,
      hostBottom: 0,
    });
    assert.equal(inside, 40);

    const clamped = dockPeekTop({
      ...base,
      pointerY: 650,
      hostTop: 0,
      hostBottom: 0,
    });
    // desired local top 390; dock 260 tall with 120 card -> max local 140
    assert.equal(clamped, 140);
  });
});
