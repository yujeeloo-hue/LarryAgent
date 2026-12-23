import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildDemoAnnotationMessage,
  isDemoAnnotationAttachmentName,
  parseDemoAnnotationMessage,
} from "./demoAnnotations.js";

describe("demoAnnotations message codec", () => {
  it("round-trips structured annotations with optional user text and params", () => {
    const text = buildDemoAnnotationMessage({
      userText: "Please revise these two spots before we implement.",
      toolCallId: "call_demo_42",
      title: "Usage Overview",
      path: "/ws/demos/usage/index.html",
      currentParams: { radius: 10, density: "comfortable" },
      screenshots: [
        {
          index: 1,
          viewport: "640x420",
          scrollTop: 0,
          attachment: "demo-annotations-1.png",
        },
      ],
      annotations: [
        {
          number: 1,
          kind: "element",
          screenshotIndex: 1,
          selector: 'button[data-anno-name="upgrade-cta"]',
          label: "upgrade-cta",
          text: "Upgrade to Team",
          rect: { x: 420, y: 24, w: 120, h: 32 },
          comment: "Use 6px radius",
        },
        {
          number: 2,
          kind: "region",
          screenshotIndex: 1,
          selector: "region(20,210,500x90)",
          label: "Region 500×90",
          enclosedElements: ["daily-chart"],
          rect: { x: 20, y: 210, w: 500, h: 90 },
          comment: "Add bar labels",
        },
      ],
    });

    const parsed = parseDemoAnnotationMessage(text);
    assert.ok(parsed);
    assert.equal(parsed.toolCallId, "call_demo_42");
    assert.equal(parsed.userText, "Please revise these two spots before we implement.");
    assert.equal(parsed.payload.demo.title, "Usage Overview");
    assert.deepEqual(parsed.payload.demo.currentParams, {
      radius: 10,
      density: "comfortable",
    });
    assert.equal(parsed.payload.screenshots.length, 1);
    assert.equal(parsed.payload.annotations.length, 2);
    assert.equal(parsed.payload.annotations[0]?.comment, "Use 6px radius");
    assert.equal(parsed.payload.annotations[1]?.kind, "region");
  });

  it("parses annotation-only messages with empty userText", () => {
    const text = buildDemoAnnotationMessage({
      toolCallId: "call_demo_empty_text",
      title: "Card Demo",
      path: "/ws/demos/card/index.html",
      screenshots: [],
      annotations: [
        {
          number: 1,
          kind: "element",
          selector: ".cta",
          rect: { x: 0, y: 0, w: 80, h: 30 },
          comment: "(referenced)",
        },
      ],
    });

    const parsed = parseDemoAnnotationMessage(text);
    assert.ok(parsed);
    assert.equal(parsed.userText, "");
    assert.equal(parsed.toolCallId, "call_demo_empty_text");
    assert.equal(parsed.payload.annotations.length, 1);
  });

  it("returns null for plain text or malformed JSON payloads", () => {
    assert.equal(parseDemoAnnotationMessage("Just a normal prompt"), null);
    assert.equal(
      parseDemoAnnotationMessage("Demo annotations [demo:abc]:\n```json\n{bad\n```"),
      null,
    );
    assert.equal(
      parseDemoAnnotationMessage(
        'Demo annotations [demo:abc]:\n```json\n{"type":"other"}\n```',
      ),
      null,
    );
  });

  it("identifies generated demo annotation screenshot attachment names", () => {
    assert.equal(isDemoAnnotationAttachmentName("demo-annotations-1.png"), true);
    assert.equal(isDemoAnnotationAttachmentName("demo-annotations-2.webp"), true);
    assert.equal(isDemoAnnotationAttachmentName("mockup.png"), false);
    assert.equal(isDemoAnnotationAttachmentName(undefined), false);
  });
});
