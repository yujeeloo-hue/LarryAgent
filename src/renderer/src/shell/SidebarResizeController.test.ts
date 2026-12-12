import assert from "node:assert/strict";
import test from "node:test";
import { parseHTML } from "linkedom";
import type { SidebarResizeHost } from "./SidebarResizeController.js";
import { SidebarResizeController } from "./SidebarResizeController.js";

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
  host: SidebarResizeHost & {
    widths: number[];
    collapsed: boolean[];
    dragging: boolean[];
  };
  controller: SidebarResizeController;
  close(): void;
};

function fixture(): Harness {
  const root = document.createElement("div");
  const handle = document.createElement("div");
  root.append(handle);
  document.body.append(root);
  handle.setPointerCapture = () => {};
  handle.releasePointerCapture = () => {};
  const host = {
    root,
    resizeHandle: handle,
    widths: [] as number[],
    collapsed: [] as boolean[],
    dragging: [] as boolean[],
    setSidebarWidth(px: number) {
      this.widths.push(px);
      this.resizeHandle.setAttribute("aria-valuenow", String(Math.round(px)));
    },
    setSidebarCollapsed(collapsed: boolean) {
      this.collapsed.push(collapsed);
    },
    setResizeDragging(dragging: boolean) {
      this.dragging.push(dragging);
    },
  };
  const controller = new SidebarResizeController(host);
  controller.mount();
  return {
    host,
    controller,
    close() {
      controller.destroy();
      root.remove();
    },
  };
}

const last = <T,>(items: readonly T[]): T => items[items.length - 1]!;

test("mounts expanded at the default width with the rail as the lower bound", () => {
  storage.clear();
  const f = fixture();
  try {
    assert.equal(last(f.host.widths), 305);
    assert.equal(last(f.host.collapsed), false);
    assert.equal(f.host.resizeHandle.getAttribute("aria-valuemin"), "64");
    assert.equal(f.host.resizeHandle.getAttribute("aria-valuemax"), "480");
    assert.equal(f.host.resizeHandle.getAttribute("aria-valuenow"), "305");
  } finally {
    f.close();
  }
});

test("dragging below the threshold snaps to the icon rail and hides the lower section", () => {
  storage.clear();
  const f = fixture();
  try {
    f.host.resizeHandle.dispatchEvent(
      event("pointerdown", { button: 0, pointerId: 1, clientX: 600 }),
    );
    window.dispatchEvent(event("pointermove", { pointerId: 1, clientX: 500 }));
    assert.equal(last(f.host.widths), 205, "205px still shows labels");
    assert.equal(last(f.host.collapsed), false);

    window.dispatchEvent(event("pointermove", { pointerId: 1, clientX: 440 }));
    assert.equal(last(f.host.widths), 64, "145px target snaps to the 64px rail");
    assert.equal(last(f.host.collapsed), true);

    window.dispatchEvent(event("pointermove", { pointerId: 1, clientX: 620 }));
    assert.equal(last(f.host.widths), 325, "dragging back right restores a labelled sidebar");
    assert.equal(last(f.host.collapsed), false);

    window.dispatchEvent(event("pointerup", { pointerId: 1 }));
    assert.equal(storage.get("jellybot.sidebarWidth"), "325");
    assert.equal(last(f.host.dragging), false);
  } finally {
    f.close();
  }
});

test("reopening from the rail needs the cursor to pass the threshold", () => {
  storage.clear();
  storage.set("jellybot.sidebarWidth", "64");
  const f = fixture();
  try {
    assert.equal(last(f.host.collapsed), true);
    assert.equal(last(f.host.widths), 64);
    f.host.resizeHandle.dispatchEvent(
      event("pointerdown", { button: 0, pointerId: 1, clientX: 64 }),
    );
    window.dispatchEvent(event("pointermove", { pointerId: 1, clientX: 130 }));
    assert.equal(last(f.host.widths), 64, "130px target is still inside the collapse zone");
    assert.equal(last(f.host.collapsed), true);
    window.dispatchEvent(event("pointermove", { pointerId: 1, clientX: 200 }));
    assert.equal(last(f.host.widths), 200);
    assert.equal(last(f.host.collapsed), false);
    window.dispatchEvent(event("pointerup", { pointerId: 1 }));
    assert.equal(storage.get("jellybot.sidebarWidth"), "200");
  } finally {
    f.close();
  }
});

test("keyboard Home collapses, arrows step and Enter restores the default", () => {
  storage.clear();
  const f = fixture();
  try {
    f.host.resizeHandle.dispatchEvent(event("keydown", { key: "ArrowLeft" }));
    assert.equal(last(f.host.widths), 297);
    f.host.resizeHandle.dispatchEvent(event("keydown", { key: "Home" }));
    assert.equal(last(f.host.widths), 64);
    assert.equal(last(f.host.collapsed), true);
    assert.equal(storage.get("jellybot.sidebarWidth"), "64");
    f.host.resizeHandle.dispatchEvent(event("keydown", { key: "Enter" }));
    assert.equal(last(f.host.widths), 305);
    assert.equal(last(f.host.collapsed), false);
    f.host.resizeHandle.dispatchEvent(event("keydown", { key: "End" }));
    assert.equal(last(f.host.widths), 480);
  } finally {
    f.close();
  }
});
