import assert from "node:assert/strict";
import Module from "node:module";
import { before, beforeEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { buildDemoAnnotationMessage, parseDemoAnnotationMessage } from "../../../../../session/demoAnnotations.js";
import { DemoAnnotationStore, materializeDemoAnnotationSubmission } from "../demoAnnotationStore.js";

const exts = (Module as unknown as { _extensions: Record<string, (m: { exports: unknown }) => void> })._extensions;
exts[".css"] = () => {};
exts[".svg"] = (m) => {
  m.exports = "";
};
const originalLoad = (Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
})._load;
(Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
})._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request.includes("?raw")) return "";
  if (request.includes("?url")) return request.slice(0, request.indexOf("?url"));
  return originalLoad.call(this, request, parent, isMain);
};

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
  Element: dom.Element,
  Event: dom.window.Event,
  MutationObserver: dom.window.MutationObserver,
  requestAnimationFrame: (cb: () => void) => {
    cb();
    return 0;
  },
  cancelAnimationFrame: () => {},
  getComputedStyle: () => ({
    fontSize: "13px",
    lineHeight: "19.5px",
    paddingTop: "0px",
    paddingBottom: "0px",
    borderTopWidth: "0px",
    borderBottomWidth: "0px",
  }),
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
});
Object.assign(dom.HTMLElement.prototype, {
  getBoundingClientRect: () => ({
    top: 40,
    bottom: 400,
    left: 20,
    right: 620,
    width: 600,
    height: 360,
  }),
  focus() {},
});

let createDemoCardPanel: typeof import("./DemoCardView.js")["createDemoCardPanel"];
let createMessageView: typeof import("../message/MessageView.js")["createMessageView"];
let buildMessageRenderContext: typeof import("../buildMessageRenderContext.js")["buildMessageRenderContext"];
let TaskComposerView: typeof import("../../../ui/taskComposer/TaskComposerView.js")["TaskComposerView"];
let buildSpeechBubblePath: typeof import("./DemoAnnotationPopover.js")["buildSpeechBubblePath"];
let buildSpeechBubbleArrowPath: typeof import("./DemoAnnotationPopover.js")["buildSpeechBubbleArrowPath"];

before(async () => {
  ({ createDemoCardPanel } = await import("./DemoCardView.js"));
  ({ createMessageView } = await import("../message/MessageView.js"));
  ({ buildMessageRenderContext } = await import("../buildMessageRenderContext.js"));
  ({ TaskComposerView } = await import("../../../ui/taskComposer/TaskComposerView.js"));
  ({ buildSpeechBubblePath, buildSpeechBubbleArrowPath } = await import("./DemoAnnotationPopover.js"));
});

beforeEach(() => {
  document.body.replaceChildren();
});

describe("Demo card annotation end-to-end UI", () => {
  it("renders text-only Annotate & Open in browser in card actions, stays enabled when settled, and syncs across two panels", async () => {
    const store = new DemoAnnotationStore();
    const mkPanel = (settled: boolean) =>
      createDemoCardPanel({
        toolCallId: "demo-1",
        path: "/ws/demos/usage/index.html",
        title: "Usage Overview",
        params: [],
        hasResult: true,
        ok: true,
        settled: settled ? { paramsJson: "{}" } : null,
        state: { values: {}, note: "" },
        annotationStore: store,
      });

    const inlinePanel = mkPanel(true);
    const thirdPanel = mkPanel(true);
    document.body.append(inlinePanel, thirdPanel);

    const inlineAnnotate = inlinePanel.querySelector<HTMLButtonElement>(
      ".content-card-demo-actions .content-card-demo-annotate-btn",
    )!;
    const thirdAnnotate = thirdPanel.querySelector<HTMLButtonElement>(
      ".content-card-demo-actions .content-card-demo-annotate-btn",
    )!;
    assert.equal(inlineAnnotate.textContent, "Annotate");
    assert.equal(inlineAnnotate.disabled, false);
    assert.equal(inlineAnnotate.querySelector("svg"), null);

    const thirdFrame = thirdPanel.querySelector("iframe")!;
    const posted: Array<Record<string, unknown>> = [];
    const fakeWin = {
      postMessage: (msg: unknown) => posted.push(msg as Record<string, unknown>),
    };
    Object.defineProperty(thirdFrame, "contentWindow", {
      value: fakeWin,
      configurable: true,
    });

    thirdAnnotate.click();
    assert.equal(thirdAnnotate.getAttribute("aria-pressed"), "true");
    assert.equal(thirdAnnotate.textContent, "Done");
    assert.ok(
      posted.some((m) => m.type === "larry-demo-annotate:set-mode" && m.active === true),
    );

    const pickEvent = new dom.window.Event("message");
    Object.assign(pickEvent, {
      source: fakeWin,
      data: {
        type: "larry-demo-annotate:picked",
        kind: "element",
        rect: { x: 240, y: 20, w: 120, h: 32 },
        normRect: { xRatio: 0.4, wRatio: 0.2 },
        viewportRect: { x: 240, y: 20, w: 120, h: 32 },
        scrollTop: 0,
        viewportW: 600,
        viewportH: 400,
        selector: 'button[data-anno-name="upgrade-cta"]',
        label: "upgrade-cta",
        tag: "button",
        text: "Upgrade to Team",
      },
    });
    dom.window.dispatchEvent(pickEvent);

    const popover = thirdPanel.querySelector<HTMLElement>(".content-card-demo-anno-popover")!;
    assert.equal(popover.hidden, false);
    const glass = popover.querySelector<HTMLElement>(".demo-anno-pop-glass")!;
    assert.equal(glass.style.clipPath, "");
    const arrowFillD = popover
      .querySelector<SVGPathElement>(".demo-anno-pop-arrow-fill path")!
      .getAttribute("d")!;
    assert.match(arrowFillD, /^M /);
    assert.ok(arrowFillD.includes("Q "));
    const shadowDefs = document.getElementById("larry-demo-anno-shadow-defs")!;
    assert.ok(shadowDefs);
    const filters = shadowDefs.querySelectorAll("filter");
    assert.equal(filters.length, 2);
    for (const filter of filters) {
      assert.equal(filter.querySelector("feDropShadow, fedropshadow"), null);
      const blurs = [...filter.children].filter(
        (el) => el.tagName.toLowerCase() === "fegaussianblur",
      );
      assert.equal(blurs.length, 2);
      for (const blur of blurs) {
        assert.equal(blur.getAttribute("in"), "SourceAlpha");
      }
      const last = filter.lastElementChild!;
      assert.equal(last.tagName.toLowerCase(), "fecomposite");
      assert.equal(last.getAttribute("in2"), "SourceAlpha");
      assert.equal(last.getAttribute("operator"), "out");
    }
    const outlineD = popover
      .querySelector<SVGPathElement>(".demo-anno-pop-outline path")!
      .getAttribute("d")!;
    assert.match(outlineD, /^M /);
    assert.ok(outlineD.includes("Q "));

    const textarea = popover.querySelector<HTMLTextAreaElement>(".demo-anno-pop-input")!;
    textarea.value = "Use 6px radius";
    popover.querySelector<HTMLButtonElement>(".action-primary")!.click();

    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(popover.hidden, true);
    assert.equal(store.getCountForDemo("demo-1"), 1);
    assert.equal(thirdAnnotate.textContent, "Done (1)");
    assert.equal(inlineAnnotate.textContent, "Annotate (1)");

    const item = store.getItemsForDemo("demo-1")[0]!;
    const pinEvent = new dom.window.Event("message");
    Object.assign(pinEvent, {
      source: fakeWin,
      data: {
        type: "larry-demo-annotate:pin-clicked",
        id: item.id,
        rect: item.rect,
        viewportRect: item.rect,
        scrollTop: 0,
      },
    });
    dom.window.dispatchEvent(pinEvent);

    assert.equal(popover.hidden, false);
    assert.equal(store.getSelectedIdForDemo("demo-1"), item.id);
    const delBtn = popover.querySelector<HTMLButtonElement>(".action-danger")!;
    assert.equal(delBtn.hidden, false);
    delBtn.click();
    assert.equal(store.getCountForDemo("demo-1"), 0);
    assert.equal(inlineAnnotate.textContent, "Annotate");
  });

  it("builds valid continuous speech-bubble paths for top and bottom placements", () => {
    const bottomPath = buildSpeechBubblePath(268, 144, 134, "bottom", 0);
    const topPath = buildSpeechBubblePath(268, 144, 134, "top", 0.5);
    const bottomArrow = buildSpeechBubbleArrowPath(268, 144, 134, "bottom");
    const topArrow = buildSpeechBubbleArrowPath(268, 144, 134, "top");
    assert.ok(bottomPath.startsWith("M ") && bottomPath.endsWith("Z"));
    assert.ok(topPath.startsWith("M ") && topPath.endsWith("Z"));
    assert.ok(bottomArrow.startsWith("M ") && bottomArrow.endsWith("Z"));
    assert.ok(topArrow.startsWith("M ") && topArrow.endsWith("Z"));
  });

  it("renders Composer neutral reference card with fixed-height scrollable list and remove/focus callbacks", () => {
    const composer = new TaskComposerView({
      placeholder: "Follow-up prompt",
      ariaLabel: "Follow-up prompt",
    });
    document.body.append(composer.root);

    const removed: string[] = [];
    const focused: string[] = [];
    const previewed: number[] = [];
    composer.setDemoAnnotationHandlers({
      onRemove: (id) => removed.push(id),
      onFocus: (id) => focused.push(id),
      onPreviewScreenshots: (idx) => previewed.push(idx),
    });

    composer.setDemoAnnotations({
      title: "Usage Overview",
      items: [
        { id: "a1", label: "upgrade-cta", selector: ".cta", comment: "Use 6px radius" },
        { id: "a2", label: "view-tabs", selector: ".tabs", comment: "" },
        { id: "a3", label: "kpi-spend", selector: ".kpi", comment: "Subtle amber" },
      ],
      screenshots: [
        { src: "data:image/png;base64,iVBORw0KGgo=", label: "View 1" },
        { src: "data:image/png;base64,iVBORw0KGgo=", label: "View 2" },
      ],
    });

    const card = composer.root.querySelector<HTMLElement>(".composer-demo-ref")!;
    assert.equal(card.hidden, false);
    assert.equal(card.querySelectorAll(".composer-demo-ref-item").length, 3);
    assert.equal(card.querySelector(".composer-demo-ref-thumb-badge")?.textContent, "2");

    const rows = card.querySelectorAll<HTMLElement>(".composer-demo-ref-item");
    assert.equal(
      rows[1]!.querySelector(".composer-demo-ref-comment")?.textContent,
      "view-tabs",
    );

    rows[0]!.click();
    assert.deepEqual(focused, ["a1"]);

    rows[2]!.querySelector<HTMLButtonElement>(".composer-demo-ref-del")!.click();
    assert.deepEqual(removed, ["a3"]);

    card.querySelector<HTMLButtonElement>(".composer-demo-ref-thumb-btn")!.click();
    assert.deepEqual(previewed, [0]);

    composer.setDemoAnnotations(null);
    assert.equal(card.hidden, true);
    composer.destroy();
  });

  it("renders sent Demo annotation user messages as a compact summary card without leaking raw JSON or duplicate screenshot chips", () => {
    const rawText = buildDemoAnnotationMessage({
      userText: "Update these items and show me a new demo.",
      toolCallId: "demo-call-9",
      title: "Usage Overview",
      path: "/ws/demos/usage/index.html",
      screenshots: [
        {
          index: 1,
          viewport: "640x400",
          scrollTop: 0,
          attachment: "demo-annotations-1.png",
        },
      ],
      annotations: [
        {
          number: 1,
          kind: "element",
          screenshotIndex: 1,
          selector: "button.cta",
          label: "upgrade-cta",
          rect: { x: 10, y: 20, w: 100, h: 32 },
          comment: "Use 6px radius",
        },
      ],
    });

    const message = {
      id: "msg-anno-1",
      role: "user",
      parts: [
        { type: "text", text: rawText },
        {
          type: "attachment",
          kind: "image",
          name: "demo-annotations-1.png",
          uri: "file:///tmp/pasted/demo-annotations-1.png",
          mimeType: "image/png",
        },
        {
          type: "attachment",
          kind: "file",
          name: "spec.md",
          uri: "file:///ws/spec.md",
          mimeType: "text/markdown",
        },
      ],
    };

    const ctx = buildMessageRenderContext([message], {
      revealLabel: "Reveal",
      onOpenFile: () => {},
      onRevealFile: () => {},
    });

    const row = createMessageView(message, ctx)!;
    assert.ok(row);

    const textPart = row.querySelector<HTMLElement>(".message-part-text")!;
    assert.equal(
      textPart.textContent?.trim(),
      "Update these items and show me a new demo.",
    );

    const summary = row.querySelector<HTMLDetailsElement>(".content-card-demo-anno-summary")!;
    assert.ok(summary);
    assert.equal(summary.dataset.demoToolCallId, "demo-call-9");
    assert.match(
      summary.querySelector(".content-card-demo-anno-title-text")!.textContent!,
      /1 item/,
    );
    assert.ok(summary.querySelector("img.content-card-demo-anno-thumb"));

    const pre = summary.querySelector<HTMLElement>(".content-card-demo-anno-payload")!;
    assert.equal(pre.hidden, true);
    summary
      .querySelector<HTMLButtonElement>(".content-card-demo-anno-payload-btn")!
      .click();
    assert.equal(pre.hidden, false);
    assert.match(pre.textContent!, /"type": "demo_annotations"/);

    const chips = [...row.querySelectorAll(".content-card-attachment-name")].map(
      (el) => el.textContent,
    );
    assert.deepEqual(chips, ["spec.md"]);
  });

  it("groups annotations by viewport scroll position, saves PNG attachments, and restores cleanly on submit failure", async () => {
    const store = new DemoAnnotationStore();
    const demo = {
      toolCallId: "demo-call-42",
      title: "Usage Overview",
      path: "/ws/demos/usage/index.html",
    };
    const fakePngDataUrl = "data:image/png;base64,iVBORw0KGgo=";

    store.addAnnotation({
      demo,
      viewportW: 640,
      viewportH: 400,
      baseDataUrl: fakePngDataUrl,
      item: {
        kind: "element",
        rect: { x: 10, y: 20, w: 120, h: 32 },
        normRect: { xRatio: 0.02, wRatio: 0.18 },
        scrollTop: 0,
        selector: ".cta",
        label: "upgrade-cta",
        comment: "Round corners",
      },
    });
    store.addAnnotation({
      demo,
      viewportW: 640,
      viewportH: 400,
      baseDataUrl: fakePngDataUrl,
      item: {
        kind: "element",
        rect: { x: 200, y: 40, w: 100, h: 28 },
        normRect: { xRatio: 0.31, wRatio: 0.15 },
        scrollTop: 12,
        selector: ".tabs",
        label: "view-tabs",
        comment: "",
      },
    });
    store.addAnnotation({
      demo,
      viewportW: 640,
      viewportH: 400,
      baseDataUrl: fakePngDataUrl,
      item: {
        kind: "region",
        rect: { x: 30, y: 520, w: 220, h: 90 },
        normRect: { xRatio: 0.05, wRatio: 0.34 },
        scrollTop: 480,
        selector: "(region)",
        label: "Region (220×90)",
        comment: "Too dense",
      },
    });

    assert.equal(store.getDraft().snapshots.length, 2);

    const taken = store.takeForSubmit()!;
    assert.ok(taken);
    assert.equal(store.hasItems(), false);

    const savedNames: string[] = [];
    const submission = await materializeDemoAnnotationSubmission({
      snapshot: taken,
      userText: "Please update.",
      saveImage: async ({ name }) => {
        savedNames.push(name);
        return {
          path: `/tmp/${name}`,
          name,
          kind: "image",
          mimeType: "image/png",
          sizeBytes: 8,
        };
      },
    });

    assert.deepEqual(savedNames, ["demo-annotations-1.png", "demo-annotations-2.png"]);
    assert.equal(submission.attachments.length, 2);

    const parsed = parseDemoAnnotationMessage(submission.text)!;
    assert.ok(parsed);
    assert.equal(parsed.userText, "Please update.");
    assert.equal(parsed.payload.screenshots.length, 2);
    assert.equal(parsed.payload.annotations.length, 3);
    assert.equal(parsed.payload.annotations[0]!.screenshotIndex, 1);
    assert.equal(parsed.payload.annotations[1]!.screenshotIndex, 1);
    assert.equal(parsed.payload.annotations[1]!.comment, "(referenced)");
    assert.equal(parsed.payload.annotations[2]!.screenshotIndex, 2);

    store.restoreFromSubmit(taken);
    assert.equal(store.getCountForDemo("demo-call-42"), 3);
    assert.equal(store.getDraft().snapshots.length, 2);
  });
});
