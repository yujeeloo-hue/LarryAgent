import assert from "node:assert/strict";
import Module from "node:module";
import { before, describe, it } from "node:test";
import { parseHTML } from "linkedom";

(Module as unknown as { _extensions: Record<string, () => void> })
  ._extensions[".css"] = () => {};

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  SVGElement: dom.SVGElement,
  Node: dom.Node,
  Event: dom.Event,
  KeyboardEvent: dom.KeyboardEvent,
  MutationObserver: dom.window.MutationObserver,
  requestAnimationFrame: () => 0,
  cancelAnimationFrame: () => {},
});

let mod: typeof import("./MediaAttachmentCardView.js");

before(async () => {
  mod = await import("./MediaAttachmentCardView.js");
});

describe("MediaAttachmentCardView", () => {
  it("renders minimalist audio card with 40 neon bars and Reveal/Save As to the left of time", () => {
    const revealed: string[] = [];
    const saved: string[] = [];
    const card = mod.createAudioAttachmentCard({
      kind: "audio",
      uri: "file:///tmp/meeting-notes.mp3",
      name: "meeting-notes.mp3",
      mimeType: "audio/mpeg",
      sizeBytes: 245_760,
      onReveal: (p) => revealed.push(p),
      onSave: (p) => saved.push(p),
    });

    const bars = card.querySelectorAll<HTMLElement>(".media-audio-bar");
    assert.equal(bars.length, 40);
    assert.ok(bars[0]?.style.getPropertyValue("--bar-color").startsWith("rgb("));
    assert.ok(bars[39]?.style.getPropertyValue("--bar-color").startsWith("rgb("));

    // Verify actions cluster sits directly before the far-right time readout inside .media-audio-right
    const right = card.querySelector<HTMLElement>(".media-audio-right");
    assert.ok(right);
    const children = [...right!.children];
    const actionsIdx = children.findIndex((el) =>
      el.classList.contains("media-audio-actions"),
    );
    const timeIdx = children.findIndex((el) =>
      el.classList.contains("media-audio-time"),
    );
    assert.equal(actionsIdx, 0);
    assert.equal(timeIdx, 1);

    const actionButtons = card.querySelectorAll<HTMLButtonElement>(
      ".media-audio-act",
    );
    assert.equal(actionButtons.length, 2);
    actionButtons[0]!.click();
    actionButtons[1]!.click();
    assert.deepEqual(revealed, ["/tmp/meeting-notes.mp3"]);
    assert.deepEqual(saved, ["/tmp/meeting-notes.mp3"]);

    const speedBtn = card.querySelector<HTMLButtonElement>(".media-audio-speed");
    assert.equal(speedBtn?.textContent, "1x");
    speedBtn?.click();
    assert.equal(speedBtn?.textContent, "1.5x");
  });

  it("renders frameless video card with hover Reveal/Save As/Open, lightbox, and neutral fallback", () => {
    const opened: string[] = [];
    const revealed: string[] = [];
    const saved: string[] = [];
    const card = mod.createVideoAttachmentCard({
      kind: "video",
      uri: "file:///tmp/demo-walkthrough.mp4",
      name: "demo-walkthrough.mp4",
      mimeType: "video/mp4",
      sizeBytes: 3_145_728,
      onOpen: (p) => opened.push(p),
      onReveal: (p) => revealed.push(p),
      onSave: (p) => saved.push(p),
    });

    assert.ok(card.classList.contains("media-video-card"));
    assert.ok(card.querySelector(".media-video-center-play"));
    assert.ok(card.querySelector(".media-video-controls"));

    const hoverBtns = card.querySelectorAll<HTMLButtonElement>(".media-video-pill-btn");
    assert.equal(hoverBtns.length, 3);
    hoverBtns[0]!.click();
    hoverBtns[1]!.click();
    hoverBtns[2]!.click();
    assert.deepEqual(revealed, ["/tmp/demo-walkthrough.mp4"]);
    assert.deepEqual(saved, ["/tmp/demo-walkthrough.mp4"]);
    assert.deepEqual(opened, ["/tmp/demo-walkthrough.mp4"]);

    // Video with empty/unplayable URI renders quiet neutral fallback card
    const fallback = mod.createVideoAttachmentCard({
      kind: "video",
      uri: "",
      name: "broken-codec.mkv",
      mimeType: "video/x-matroska",
    });
    assert.ok(fallback.classList.contains("media-fallback-card"));
    assert.ok(fallback.textContent?.includes("broken-codec.mkv"));
  });

  it("enforces exclusive media playback across registered players", () => {
    let pausedA = 0;
    let pausedB = 0;
    const playerA = { pause: () => { pausedA += 1; } };
    const playerB = { pause: () => { pausedB += 1; } };
    const offA = mod.registerMediaPlayer(playerA);
    const offB = mod.registerMediaPlayer(playerB);
    try {
      mod.claimExclusiveMediaPlay(playerA);
      assert.equal(pausedA, 0);
      assert.equal(pausedB, 1);

      mod.claimExclusiveMediaPlay(playerB);
      assert.equal(pausedA, 1);
      assert.equal(pausedB, 1);
    } finally {
      offA();
      offB();
    }
  });
});
