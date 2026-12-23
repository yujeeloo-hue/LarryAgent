import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseHTML } from "linkedom";

const dom = parseHTML("<!doctype html><html><body></body></html>");
const storage = new Map<string, string>();
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  },
});
Object.assign(dom.window, { localStorage: globalThis.localStorage });

import { AppShellView } from "../../shell/AppShellView.js";
import { CocoThirdPaneHost, DEFAULT_COCO_THIRD_PANE_PCT } from "./CocoThirdPaneHost.js";

function event(type: string, values: Record<string, unknown> = {}) {
  return Object.assign(new dom.window.Event(type, { bubbles: true, cancelable: true }), values);
}

function fixture() {
  storage.clear();
  const shell = new AppShellView();
  document.body.append(shell.root);
  shell.workspaceRow.getBoundingClientRect = () => ({ left: 0, right: 1008, width: 1008 } as DOMRect);
  const content = document.createElement("aside");
  content.className = "coco-chat";
  const states: boolean[] = [];
  const host = new CocoThirdPaneHost(shell, {
    onCollapsedChange: collapsed => states.push(collapsed),
  });
  return { shell, content, host, states, close() { host.detach(); shell.root.remove(); } };
}

test("CocoThirdPaneHost mounts at 38%, respects enabled state, and persists resize & reset", () => {
  const f = fixture();
  try {
    f.host.attach(f.content);
    assert.equal(f.host.getBasisPct(), DEFAULT_COCO_THIRD_PANE_PCT);
    assert.equal(f.shell.thirdPaneSlot.firstElementChild, f.content);
    assert.equal(f.shell.thirdPaneSlot.classList.contains("is-open"), false, "stays closed until CoCo is enabled");
    assert.equal(f.shell.thirdPaneSlot.getAttribute("aria-label"), "CoCo chat");
    assert.equal(f.shell.thirdPaneResizeHandle.getAttribute("aria-label"), "Resize CoCo chat");

    f.host.setEnabled(true);
    assert.equal(f.shell.thirdPaneSlot.classList.contains("is-open"), true);
    assert.equal(f.shell.thirdPaneSlot.style.getPropertyValue("--third-pane-basis"), "38%");

    // Keyboard resize widens leftwards and clamps at 50%.
    f.shell.thirdPaneResizeHandle.dispatchEvent(event("keydown", { key: "ArrowLeft" }));
    assert.equal(f.host.getBasisPct(), 40);
    assert.equal(storage.get("jellybot.cocoThirdPaneRatio"), "40.00");

    f.shell.thirdPaneResizeHandle.dispatchEvent(event("keydown", { key: "Home" }));
    assert.equal(f.host.getBasisPct(), 50);

    f.shell.thirdPaneResizeHandle.dispatchEvent(event("dblclick"));
    assert.equal(f.host.getBasisPct(), 38);
    assert.equal(storage.get("jellybot.cocoThirdPaneRatio"), "38.00");

    // Dragging narrower than 220px collapses smoothly and persists collapsed state.
    f.shell.thirdPaneResizeHandle.dispatchEvent(event("pointerdown", { button: 0, pointerId: 7 }));
    dom.window.dispatchEvent(event("pointermove", { pointerId: 7, clientX: 850 }));
    assert.equal(f.host.isCollapsed(), true);
    assert.equal(storage.get("jellybot.cocoThirdPaneCollapsed"), "1");
    assert.equal(f.shell.thirdPaneSlot.classList.contains("is-open"), false);
    assert.equal(f.states.at(-1), true);
  } finally {
    f.close();
  }
});

test("CocoThirdPaneHost restores aria labels on detach and does not clobber another pane owner", () => {
  const f = fixture();
  try {
    const initialSlotLabel = f.shell.thirdPaneSlot.getAttribute("aria-label");
    const initialHandleLabel = f.shell.thirdPaneResizeHandle.getAttribute("aria-label");
    f.host.setEnabled(true);
    f.host.attach(f.content);
    assert.equal(f.shell.thirdPaneSlot.classList.contains("is-open"), true);

    // Simulate another controller taking ownership of thirdPaneSlot before detach.
    const foreign = document.createElement("div");
    f.shell.thirdPaneSlot.replaceChildren(foreign);
    f.host.detach();
    assert.equal(f.shell.thirdPaneSlot.firstElementChild, foreign);
    assert.equal(f.shell.thirdPaneSlot.getAttribute("aria-label"), initialSlotLabel);
    assert.equal(f.shell.thirdPaneResizeHandle.getAttribute("aria-label"), initialHandleLabel);
  } finally {
    f.close();
  }
});

test("CocoThirdPaneHost clears its own child on detach and re-attaches cleanly", () => {
  const f = fixture();
  try {
    f.host.setEnabled(true);
    f.host.attach(f.content);
    f.host.detach();
    assert.equal(f.shell.thirdPaneSlot.childElementCount, 0);
    assert.equal(f.shell.thirdPaneSlot.classList.contains("is-open"), false);

    // Re-attach (returnToCoco flow).
    f.host.attach(f.content);
    assert.equal(f.shell.thirdPaneSlot.firstElementChild, f.content);
    assert.equal(f.shell.thirdPaneSlot.classList.contains("is-open"), true);
  } finally {
    f.close();
  }
});

test("reopen Team Chat button scales nested CoCo avatar images inside its 20px box", () => {
  const css = readFileSync(new URL("./coco.css", import.meta.url), "utf8");
  const rule = css.match(/^\.coco-team-chat-reopen-avatar>[\s\S]*?\{([^}]*)\}/m);
  assert.ok(rule, "coco.css must style reopen button avatar media");
  assert.match(rule[0]!, /\.coco-team-chat-reopen-avatar img\b/, "must target nested <img> from renderCocoAvatar");
  assert.match(rule[1]!, /width:\s*100%/);
  assert.match(rule[1]!, /height:\s*100%/);
  assert.match(rule[1]!, /object-fit:\s*cover/);
});
