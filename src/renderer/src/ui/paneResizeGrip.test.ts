import assert from "node:assert/strict";
import test from "node:test";
import { parseHTML } from "linkedom";
import { trackPaneResizeGrips } from "./paneResizeGrip.js";

const { document, window } = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window, document, Element: window.Element });

function send(target: EventTarget, type: string, fields: Partial<PointerEvent>): void {
  target.dispatchEvent(Object.assign(new window.Event(type, { bubbles: true }), fields));
}

function fixture(orientation: "vertical" | "horizontal") {
  const root = document.createElement("div");
  const grip = document.createElement("div");
  grip.className = "pane-resize-grip";
  grip.setAttribute("aria-orientation", orientation);
  grip.getBoundingClientRect = () => ({ left: 100, top: 200 }) as DOMRect;
  root.append(grip);
  document.body.append(root);
  trackPaneResizeGrips(root);
  return { root, grip, position: () => grip.style.getPropertyValue("--pane-grip-pointer") || "" };
}

test("hovering tracks position along the divider and clears it on leave", () => {
  const vertical = fixture("vertical"), horizontal = fixture("horizontal");
  try {
    send(vertical.grip, "pointerover", { clientX: 105, clientY: 260 });
    assert.equal(vertical.position(), "60px");
    send(vertical.grip, "pointermove", { clientX: 104, clientY: 305 });
    assert.equal(vertical.position(), "105px");
    send(vertical.grip, "pointerout", { relatedTarget: vertical.root });
    assert.equal(vertical.position(), "");
    send(horizontal.grip, "pointerover", { clientX: 175, clientY: 204 });
    assert.equal(horizontal.position(), "75px");
  } finally { vertical.root.remove(); horizontal.root.remove(); }
});

test("the active grip tracks its pointer outside the separator until release", () => {
  const { root, grip, position } = fixture("vertical");
  const matches = grip.matches.bind(grip);
  grip.matches = selector => selector === ":hover" ? false : matches(selector);
  try {
    send(grip, "pointerdown", { button: 0, pointerId: 7, clientX: 105, clientY: 240 });
    assert.equal(position(), "40px");
    assert.ok(grip.classList.contains("is-grip-dragging"));
    assert.ok(root.classList.contains("is-pane-resizing"));
    send(window, "pointermove", { pointerId: 8, clientX: 190, clientY: 320 });
    assert.equal(position(), "40px");
    send(window, "pointermove", { pointerId: 7, clientX: 190, clientY: 320 });
    assert.equal(position(), "120px");
    send(window, "pointerup", { pointerId: 7 });
    assert.equal(position(), "");
    assert.equal(grip.classList.contains("is-grip-dragging"), false);
    assert.equal(root.classList.contains("is-pane-resizing"), false);
  } finally { root.remove(); }
});
