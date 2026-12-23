import assert from "node:assert/strict";
import Module from "node:module";
import { before, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { collectModifiedFilesFromMessages } from "../../../../../shared/turnModifiedFiles.js";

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

let mdImg: typeof import("../../../markdown/conversationImage.js");
let displayImg: typeof import("./DisplayImageCardView.js");
let chipView: typeof import("./AttachmentChipView.js");
let msgView: typeof import("../message/MessageView.js");
let buildCtxMod: typeof import("../buildMessageRenderContext.js");

before(async () => {
  mdImg = await import("../../../markdown/conversationImage.js");
  displayImg = await import("./DisplayImageCardView.js");
  chipView = await import("./AttachmentChipView.js");
  msgView = await import("../message/MessageView.js");
  buildCtxMod = await import("../buildMessageRenderContext.js");
});

describe("CLI Agent image display", () => {
  it("resolves data URIs, query strings, bmp/avif/ico, and relative workspace image paths", () => {
    const dataUri = "data:image/png;base64,iVBORw0KGgo=";
    assert.equal(mdImg.resolveMarkdownImageSrc(dataUri), dataUri);

    const fileWithQuery = mdImg.resolveMarkdownImageSrc("file:///repo/out/cat.png?v=2");
    assert.ok(fileWithQuery?.includes(encodeURIComponent("/repo/out/cat.png")));

    const relPosix = mdImg.resolveMarkdownImageSrc("./generated/fox.avif", {
      workspacePath: "/repo/app",
    });
    assert.ok(relPosix?.includes(encodeURIComponent("/repo/app/generated/fox.avif")));

    const relWin = mdImg.resolveMarkdownImageSrc("out/icon.ico", {
      workspacePath: "C:\\work\\app",
    });
    assert.ok(relWin?.includes(encodeURIComponent("C:\\work\\app\\out\\icon.ico")));

    assert.equal(mdImg.resolveMarkdownImageSrc("./generated/fox.png"), null);
  });

  it("renders DisplayImageCard for data URI, remote URL, and local file results", () => {
    const dataCard = displayImg.createDisplayImageCard({
      arguments: { prompt: "a fox" },
      result: {
        returnCode: 0,
        content: [
          {
            type: "attachment",
            kind: "image",
            uri: "data:image/png;base64,iVBORw0KGgo=",
            mimeType: "image/png",
            name: "fox.png",
          },
        ],
      },
      saveLabel: "Save As",
    });
    const dataImg = dataCard.querySelector("img");
    assert.equal(dataImg?.getAttribute("src"), "data:image/png;base64,iVBORw0KGgo=");
    const dataButtons = [...dataCard.querySelectorAll("button")].map((b) => b.textContent);
    assert.equal(dataButtons.length, 1);
    assert.ok(dataButtons[0]?.includes("Save As"));

    const remoteCard = displayImg.createDisplayImageCard({
      arguments: {},
      result: {
        returnCode: 0,
        content: [
          {
            type: "attachment",
            kind: "image",
            uri: "https://example.com/hero.webp",
            mimeType: "image/webp",
          },
        ],
      },
    });
    assert.equal(remoteCard.querySelector("img")?.getAttribute("src"), "https://example.com/hero.webp");
    assert.equal(remoteCard.querySelectorAll("button").length, 2);

    const localCard = displayImg.createDisplayImageCard({
      arguments: {},
      result: {
        returnCode: 0,
        content: [
          {
            type: "attachment",
            kind: "image",
            uri: "file:///repo/out/local.png",
            mimeType: "image/png",
          },
        ],
      },
      onOpen: () => {},
      onReveal: () => {},
      onSave: () => {},
    });
    assert.ok(
      localCard
        .querySelector("img")
        ?.getAttribute("src")
        ?.includes(encodeURIComponent("/repo/out/local.png")),
    );
    assert.equal(localCard.querySelectorAll("button").length, 3);
  });

  it("renders assistant image attachments as full cards while keeping user attachments as chips", () => {
    const ctx = buildCtxMod.buildMessageRenderContext([], {
      workspacePath: "/repo",
      revealLabel: "Reveal",
      onOpenFile: () => {},
      onRevealFile: () => {},
      onSaveFile: () => {},
    });
    const part = {
      type: "attachment",
      kind: "image",
      uri: "file:///repo/out/render.png",
      mimeType: "image/png",
      name: "render.png",
    };

    const assistantRow = msgView.createMessageView(
      { id: "a-1", role: "assistant", parts: [part] },
      ctx,
    );
    assert.ok(assistantRow?.querySelector(".content-card-display-image"));
    assert.equal(assistantRow?.querySelector(".content-card-attachment"), null);

    const userRow = msgView.createMessageView(
      { id: "u-1", role: "user", parts: [part] },
      ctx,
    );
    assert.ok(userRow?.querySelector(".content-card-attachment"));
    assert.equal(userRow?.querySelector(".content-card-display-image"), null);
  });

  it("keeps data URI images out of chip title and openPath click handler", () => {
    const opened: string[] = [];
    (dom.window as unknown as { jellybot?: { openPath: (p: string) => void } }).jellybot = {
      openPath: (p) => opened.push(p),
    };
    const prev = (globalThis as Record<string, unknown>).window;
    const dataUri = "data:image/png;base64,iVBORw0KGgo=";
    const chip = chipView.createAttachmentChip({
      kind: "image",
      uri: dataUri,
      mimeType: "image/png",
    });
    assert.equal(chip.title, "Image");
    chip.querySelector("img")?.dispatchEvent(new dom.Event("click", { bubbles: true }));
    assert.equal(opened.length, 0);
    assert.ok(prev);
  });

  it("excludes data URI images from turn modified files", () => {
    const modified = collectModifiedFilesFromMessages([
      {
        role: "assistant",
        parts: [
          { type: "tool_call", id: "g-1", name: "generate_image", arguments: { prompt: "cat" } },
        ],
      },
      {
        role: "tool",
        parts: [
          {
            type: "tool_result",
            toolCallId: "g-1",
            returnCode: 0,
            content: [
              {
                type: "attachment",
                kind: "image",
                uri: "data:image/png;base64,iVBORw0KGgo=",
                mimeType: "image/png",
              },
            ],
          },
        ],
      },
    ]);
    assert.equal(modified.length, 0);
  });
});
