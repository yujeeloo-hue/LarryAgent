import assert from "node:assert/strict";
import test from "node:test";
import { parseHTML } from "linkedom";
import type { DrawerResizeHost } from "./DrawerResizeController.js";
import { DrawerResizeController } from "./DrawerResizeController.js";

const dom = parseHTML("<!doctype html><html><body></body></html>");
const storage = new Map<string, string>();
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  },
});

function event(type: string, values: Record<string, unknown> = {}): Event {
  return Object.assign(
    new dom.window.Event(type, { bubbles: true, cancelable: true }),
    values,
  ) as Event;
}

type Harness = {
  host: DrawerResizeHost & {
    heights: string[];
    dragging: boolean[];
  };
  controller: DrawerResizeController;
  setColumnHeight(px: number): void;
  close(): void;
};

function fixture(initialColH = 1400): Harness {
  let colH = initialColH;
  let currentPx = initialColH * 0.5;
  const root = document.createElement("div");
  const mainColumn = document.createElement("div");
  const drawerSlot = document.createElement("div");
  const handle = document.createElement("div");
  root.append(mainColumn);
  mainColumn.append(drawerSlot);
  drawerSlot.append(handle);
  document.body.append(root);
  handle.setPointerCapture = () => {};
  handle.releasePointerCapture = () => {};
  mainColumn.getBoundingClientRect = () =>
    ({
      top: 0,
      left: 0,
      right: 1000,
      bottom: colH,
      width: 1000,
      height: colH,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
  drawerSlot.getBoundingClientRect = () =>
    ({
      top: colH - currentPx,
      left: 0,
      right: 1000,
      bottom: colH,
      width: 1000,
      height: currentPx,
      x: 0,
      y: colH - currentPx,
      toJSON: () => ({}),
    }) as DOMRect;

  const host = {
    root,
    mainColumn,
    drawerSlot,
    drawerResizeHandle: handle,
    heights: [] as string[],
    dragging: [] as boolean[],
    setDrawerHeightRatio(ratio: number) {
      const pct = Math.round(ratio * 1000) / 10;
      currentPx = ratio * colH;
      this.heights.push(`${pct}%`);
      this.drawerResizeHandle.setAttribute("aria-valuenow", String(Math.round(pct)));
    },
    setDrawerHeightPx(px: number, ariaValueNowPct?: number) {
      const rounded = Math.max(0, Math.round(px));
      currentPx = rounded;
      this.heights.push(`${rounded}px`);
      if (ariaValueNowPct !== undefined) {
        this.drawerResizeHandle.setAttribute(
          "aria-valuenow",
          String(Math.round(ariaValueNowPct)),
        );
      }
    },
    setDrawerResizeDragging(dragging: boolean) {
      this.dragging.push(dragging);
    },
  };
  const controller = new DrawerResizeController(host);
  controller.mount();
  return {
    host,
    controller,
    setColumnHeight(px: number) {
      colH = px;
    },
    close() {
      controller.destroy();
      root.remove();
    },
  };
}

const last = <T,>(items: readonly T[]): T => items[items.length - 1]!;

test("fixed compact height is not forced up to MIN_RATIO on tall displays and preserves stored ratio", () => {
  storage.clear();
  storage.set("jellybot.detailDrawerRatio", "0.5");
  const f = fixture(1400);
  try {
    assert.equal(last(f.host.heights), "50%");

    f.controller.setFixedHeightPx(184, 184);
    assert.equal(last(f.host.heights), "184px");
    assert.equal(f.controller.getDrawerHeightPx(), 184);
    assert.equal(storage.get("jellybot.detailDrawerRatio"), "0.5");

    f.controller.restoreRatioHeight();
    assert.equal(last(f.host.heights), "50%");
  } finally {
    f.close();
  }
});

test("toggleHeightPx and ensureHeightPx switch cleanly between compact and expanded heights", () => {
  storage.clear();
  const f = fixture(1200);
  try {
    f.controller.setFixedHeightPx(184, 184);
    assert.equal(f.controller.toggleHeightPx(184, 405), 405);
    assert.equal(last(f.host.heights), "405px");

    assert.equal(f.controller.toggleHeightPx(184, 405), 184);
    assert.equal(last(f.host.heights), "184px");

    f.controller.ensureHeightPx(405, 184);
    assert.equal(last(f.host.heights), "405px");

    f.controller.setFixedHeightPx(520, 184);
    f.controller.ensureHeightPx(405, 184);
    assert.equal(last(f.host.heights), "520px");
  } finally {
    f.close();
  }
});

test("dragging in fixed mode starts from compact height without jumping and allows dragging back down", () => {
  storage.clear();
  storage.set("jellybot.detailDrawerRatio", "0.55");
  const f = fixture(1400);
  const changed: number[] = [];
  f.controller.onFixedHeightChange((px) => changed.push(px));
  try {
    f.controller.setFixedHeightPx(184, 184);

    f.host.drawerResizeHandle.dispatchEvent(
      event("pointerdown", { button: 0, pointerId: 1, clientY: 900 }),
    );
    window.dispatchEvent(event("pointermove", { pointerId: 1, clientY: 750 }));
    assert.equal(last(f.host.heights), "334px");

    window.dispatchEvent(event("pointermove", { pointerId: 1, clientY: 1000 }));
    assert.equal(last(f.host.heights), "184px");

    window.dispatchEvent(event("pointerup", { pointerId: 1 }));
    assert.deepEqual(changed, [184]);
    assert.equal(storage.get("jellybot.detailDrawerRatio"), "0.55");
  } finally {
    f.close();
  }
});

test("double-click resets fixed mode to compact height and ratio mode to 50%", () => {
  storage.clear();
  storage.set("jellybot.detailDrawerRatio", "0.62");
  const f = fixture(1000);
  const changed: number[] = [];
  f.controller.onFixedHeightChange((px) => changed.push(px));
  try {
    f.controller.setFixedHeightPx(405, 184);
    f.host.drawerResizeHandle.dispatchEvent(event("dblclick"));
    assert.equal(last(f.host.heights), "184px");
    assert.deepEqual(changed, [184]);

    f.controller.restoreRatioHeight();
    assert.equal(last(f.host.heights), "62%");
    f.host.drawerResizeHandle.dispatchEvent(event("dblclick"));
    assert.equal(last(f.host.heights), "50%");
    assert.equal(storage.get("jellybot.detailDrawerRatio"), "0.5");
  } finally {
    f.close();
  }
});
