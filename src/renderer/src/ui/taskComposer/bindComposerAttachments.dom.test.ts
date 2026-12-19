import assert from "node:assert/strict";
import Module from "node:module";
import { before, describe, it } from "node:test";
import { parseHTML } from "linkedom";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request.includes("?raw")) return "";
  if (request.includes("?url")) return request.slice(0, request.indexOf("?url"));
  return originalLoad.call(this, request, parent, isMain);
};

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  Event: dom.window.Event,
  EventTarget: dom.window.EventTarget,
  HTMLElement: dom.window.HTMLElement,
  requestAnimationFrame: () => 0,
});

let bindComposerAttachments: typeof import("./bindComposerAttachments.js").bindComposerAttachments;

before(async () => {
  ({ bindComposerAttachments } = await import("./bindComposerAttachments.js"));
});

function createFakeComposer() {
  const root = dom.document.createElement("div");
  const textarea = dom.document.createElement("textarea");
  const imagesButton = dom.document.createElement("button");
  const attachmentsButton = dom.document.createElement("button");
  root.append(textarea, imagesButton, attachmentsButton);
  let chips: Array<{ id: string; path?: string; name: string; kind: string }> = [];
  let onRemove: ((id: string) => void) | null = null;
  return {
    composer: {
      root,
      textarea,
      imagesButton,
      attachmentsButton,
      setAttachments: (next: typeof chips) => {
        chips = next;
      },
      setOnRemoveAttachment: (cb: ((id: string) => void) | null) => {
        onRemove = cb;
      },
      setFileDragOver: () => {},
    } as unknown as import("./TaskComposerView.js").TaskComposerView,
    getChips: () => chips,
    removeFirst: () => {
      if (chips[0]) onRemove?.(chips[0].id);
    },
  };
}

function makePasteEvent(clipboardData: {
  items?: Array<{ kind: string; type: string; getAsFile: () => File | null }>;
  files?: File[];
  types?: string[];
  text?: string;
}): { event: Event; prevented: () => boolean } {
  const event = new dom.window.Event("paste", { bubbles: true, cancelable: true });
  let isPrevented = false;
  Object.defineProperty(event, "preventDefault", {
    value: () => {
      isPrevented = true;
    },
  });
  Object.defineProperty(event, "clipboardData", {
    value: {
      items: clipboardData.items ?? [],
      files: clipboardData.files ?? [],
      types: clipboardData.types ?? [],
      getData: (mime: string) => (mime === "text/plain" ? (clipboardData.text ?? "") : ""),
    },
  });
  return { event, prevented: () => isPrevented };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 10));
}

describe("bindComposerAttachments paste handling", () => {
  it("pastes a clipboard screenshot blob into attachments with thumbnail path", async () => {
    const savedCalls: Array<{ bytes: number; mimeType?: string; name?: string }> = [];
    Object.assign(dom.window, {
      jellybot: {
        attachmentPathForFile: () => "",
        savePastedImage: async (input: { data: Uint8Array; mimeType?: string; name?: string }) => {
          savedCalls.push({ bytes: input.data.byteLength, mimeType: input.mimeType, name: input.name });
          return {
            path: "/appData/pasted-images/screenshot-20261208-203512-abc123.png",
            name: "screenshot-20261208-203512-abc123.png",
            kind: "image",
            mimeType: "image/png",
            sizeBytes: input.data.byteLength,
          };
        },
      },
    });
    const fake = createFakeComposer();
    let syncCount = 0;
    const api = bindComposerAttachments({
      composer: fake.composer,
      syncSendEnabled: () => {
        syncCount += 1;
      },
    });

    const blob = {
      name: "image.png",
      type: "image/png",
      arrayBuffer: async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer,
    } as unknown as File;
    const { event, prevented } = makePasteEvent({
      items: [{ kind: "file", type: "image/png", getAsFile: () => blob }],
      types: ["Files"],
    });
    fake.composer.root.dispatchEvent(event);
    await flush();

    assert.equal(prevented(), true);
    assert.deepEqual(savedCalls, [{ bytes: 4, mimeType: "image/png", name: "image.png" }]);
    assert.equal(api.getAttachments().length, 1);
    assert.equal(fake.getChips()[0]?.path, "/appData/pasted-images/screenshot-20261208-203512-abc123.png");
    assert.ok(syncCount >= 2);
    api.destroy();
  });

  it("lets normal text paste proceed when clipboard carries both plain text and an image", async () => {
    let called = 0;
    Object.assign(dom.window, {
      jellybot: {
        attachmentPathForFile: () => "",
        savePastedImage: async () => {
          called += 1;
          return null;
        },
      },
    });
    const fake = createFakeComposer();
    const api = bindComposerAttachments({
      composer: fake.composer,
      syncSendEnabled: () => {},
    });

    const blob = {
      name: "image.png",
      type: "image/png",
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
    } as unknown as File;
    const { event, prevented } = makePasteEvent({
      items: [{ kind: "file", type: "image/png", getAsFile: () => blob }],
      types: ["text/plain", "Files"],
      text: "Hello from Excel",
    });
    fake.composer.root.dispatchEvent(event);
    await flush();

    assert.equal(prevented(), false);
    assert.equal(called, 0);
    assert.equal(api.getAttachments().length, 0);
    api.destroy();
  });

  it("resolves pasted disk files copied from Explorer or Finder without duplicating them", async () => {
    const resolvedInputs: string[][] = [];
    Object.assign(dom.window, {
      jellybot: {
        attachmentPathForFile: () => "/Users/me/Desktop/capture.png",
        resolveAttachmentPaths: async (paths: string[]) => {
          resolvedInputs.push(paths);
          return [
            {
              path: "/Users/me/Desktop/capture.png",
              name: "capture.png",
              kind: "image",
              mimeType: "image/png",
              sizeBytes: 512,
            },
          ];
        },
      },
    });
    const fake = createFakeComposer();
    const api = bindComposerAttachments({
      composer: fake.composer,
      syncSendEnabled: () => {},
    });

    const file = { name: "capture.png", type: "image/png" } as unknown as File;
    const { event, prevented } = makePasteEvent({
      files: [file],
      types: ["Files", "text/plain"],
      text: "capture.png",
    });
    fake.composer.root.dispatchEvent(event);
    await flush();

    assert.equal(prevented(), true);
    assert.deepEqual(resolvedInputs, [["/Users/me/Desktop/capture.png"]]);
    assert.equal(api.getAttachments()[0]?.path, "/Users/me/Desktop/capture.png");
    api.destroy();
  });

  it("falls back to OS clipboard image read when clipboardData has no text or file items", async () => {
    let fallbackCalls = 0;
    Object.assign(dom.window, {
      jellybot: {
        attachmentPathForFile: () => "",
        readClipboardImage: async () => {
          fallbackCalls += 1;
          return {
            path: "/appData/pasted-images/screenshot-os.png",
            name: "screenshot-os.png",
            kind: "image",
            mimeType: "image/png",
            sizeBytes: 99,
          };
        },
      },
    });
    const fake = createFakeComposer();
    const api = bindComposerAttachments({
      composer: fake.composer,
      syncSendEnabled: () => {},
    });

    const { event } = makePasteEvent({ items: [], files: [], types: [], text: "" });
    fake.composer.root.dispatchEvent(event);
    await flush();

    assert.equal(fallbackCalls, 1);
    assert.equal(api.getAttachments()[0]?.path, "/appData/pasted-images/screenshot-os.png");
    api.destroy();
  });

  it("ignores paste when the composer textarea is disabled", async () => {
    let called = 0;
    Object.assign(dom.window, {
      jellybot: {
        attachmentPathForFile: () => "",
        savePastedImage: async () => {
          called += 1;
          return null;
        },
      },
    });
    const fake = createFakeComposer();
    fake.composer.textarea.disabled = true;
    const api = bindComposerAttachments({
      composer: fake.composer,
      syncSendEnabled: () => {},
    });

    const blob = {
      name: "image.png",
      type: "image/png",
      arrayBuffer: async () => new Uint8Array([1, 2]).buffer,
    } as unknown as File;
    const { event, prevented } = makePasteEvent({
      items: [{ kind: "file", type: "image/png", getAsFile: () => blob }],
    });
    fake.composer.root.dispatchEvent(event);
    await flush();

    assert.equal(prevented(), false);
    assert.equal(called, 0);
    api.destroy();
  });
});
