import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module, { createRequire } from "node:module";
import test from "node:test";
import { parseHTML } from "linkedom";

const extensions = (
  Module as unknown as {
    _extensions: Record<string, (module: { exports: unknown }, filename: string) => void>;
  }
)._extensions;
extensions[".css"] = () => {};
extensions[".svg"] = (module, filename) => {
  module.exports = readFileSync(filename, "utf8");
};
const moduleLoader = Module as unknown as {
  _load: (request: string, parent: { filename: string }, ...rest: unknown[]) => unknown;
};
const originalLoad = moduleLoader._load;
moduleLoader._load = function (
  request: string,
  parent: { filename: string },
  ...rest: unknown[]
) {
  if (request.endsWith(".svg?raw")) {
    return readFileSync(
      Module.createRequire(parent.filename).resolve(request.slice(0, -4)),
      "utf8",
    );
  }
  return originalLoad.call(this, request, parent, ...rest);
};

const dom = parseHTML("<!doctype html><html><body></body></html>");

class StubResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  ResizeObserver: StubResizeObserver,
  requestAnimationFrame: (cb: FrameRequestCallback) => {
    cb(performance.now() + 500);
    return 0;
  },
  cancelAnimationFrame: () => {},
});

const requireFromHere = createRequire(import.meta.url);
const { TimelinePaneView } = requireFromHere("./TimelinePaneView.ts") as typeof import("./TimelinePaneView.js");
const { DevToolsController } = requireFromHere("./DevToolsController.ts") as typeof import("./DevToolsController.js");

const devToolsCss = readFileSync(new URL("./dev-tools.css", import.meta.url), "utf8");

function pointerEvent(type: string, values: Record<string, unknown>): Event {
  return Object.assign(
    new dom.window.Event(type, { bubbles: true, cancelable: true }),
    values,
  ) as Event;
}

function makeRecord(id: string, startedAt: number, endedAt: number): LlmTimelineRecord {
  return {
    id,
    kind: "llm",
    purpose: "chat",
    model: "test-model",
    stream: false,
    startedAt,
    endedAt,
    durationMs: endedAt - startedAt,
    attempts: 1,
    messageCount: 1,
    toolDefCount: 0,
  };
}

test("Timeline defaults to compact timeline-only height with hidden detail panel", () => {
  const controller = new DevToolsController();
  const root = controller.mount();
  document.body.append(root);
  try {
    assert.equal(controller.getActiveTab(), "timeline");
    assert.equal(controller.hasTimelineSelection(), false);
    assert.equal(controller.getTimelineCompactHeightPx(), 184);

    const detail = root.querySelector<HTMLElement>(".timeline-detail");
    assert.ok(detail);
    assert.equal(detail.hidden, true);

    const viewportRule = devToolsCss.match(/\.timeline-viewport\s*\{([\s\S]*?)\}/);
    assert.ok(viewportRule);
    assert.match(viewportRule[1], /min-height:\s*115px/);
  } finally {
    controller.destroy();
  }
});

test("Timeline fires select and deselect callbacks for bar clicks, detail close, empty clicks, and missing records", () => {
  const view = new TimelinePaneView();
  document.body.append(view.root);
  const viewport = view.root.querySelector<HTMLElement>(".timeline-viewport")!;
  const svg = view.root.querySelector<SVGSVGElement>(".timeline-svg")!;
  const detail = view.root.querySelector<HTMLElement>(".timeline-detail")!;

  Object.defineProperty(viewport, "clientWidth", { value: 664, configurable: true });
  viewport.hasPointerCapture = () => false;
  svg.getBoundingClientRect = () =>
    ({
      top: 0,
      left: 0,
      right: 664,
      bottom: 115,
      width: 664,
      height: 115,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;

  let selectCount = 0;
  let deselectCount = 0;
  view.onBarSelect(() => {
    selectCount += 1;
  });
  view.onBarDeselect(() => {
    deselectCount += 1;
  });

  const t0 = 1_700_000_000_000;
  const record = makeRecord("llm-1", t0, t0 + 1_000);
  view.render({ records: [record], truncatedCount: 0 });
  assert.equal(view.hasSelection(), false);
  assert.equal(detail.hidden, true);

  const clickAt = (clientX: number, clientY: number): void => {
    viewport.dispatchEvent(
      pointerEvent("pointerdown", { button: 0, pointerId: 1, clientX, clientY }),
    );
    viewport.dispatchEvent(
      pointerEvent("pointerup", { button: 0, pointerId: 1, clientX, clientY }),
    );
  };

  clickAt(200, 58);
  assert.equal(view.hasSelection(), true);
  assert.equal(detail.hidden, false);
  assert.equal(selectCount, 1);
  assert.equal(deselectCount, 0);

  clickAt(200, 58);
  assert.equal(selectCount, 2);

  const closeBtn = detail.querySelector<HTMLButtonElement>(".timeline-detail-close")!;
  assert.ok(closeBtn);
  closeBtn.click();
  assert.equal(view.hasSelection(), false);
  assert.equal(detail.hidden, true);
  assert.equal(deselectCount, 1);

  clickAt(200, 58);
  assert.equal(view.hasSelection(), true);
  assert.equal(selectCount, 3);

  clickAt(200, 10);
  assert.equal(view.hasSelection(), false);
  assert.equal(detail.hidden, true);
  assert.equal(deselectCount, 2);

  clickAt(200, 58);
  assert.equal(view.hasSelection(), true);
  view.render({ records: [makeRecord("llm-2", t0 + 2_000, t0 + 3_000)], truncatedCount: 0 });
  assert.equal(view.hasSelection(), false);
  assert.equal(detail.hidden, true);
  assert.equal(deselectCount, 3);

  view.root.remove();
});
