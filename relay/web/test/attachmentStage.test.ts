import assert from "node:assert/strict";
import test from "node:test";
import { parseHTML } from "linkedom";
import type { ComposerAttachmentItem } from "../src/composerControls.js";
import type { RemoteAttachmentDraft } from "../src/types.js";
import {
  bindAttachmentStage,
  createAttachmentStageStore,
  hasStageContent,
  hasStageItems,
} from "../src/attachmentStage.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function fakeFile(name: string, type: string, size = 12): File {
  return { name, type, size } as unknown as File;
}

test("prepareForSend waits for every file in an in-flight batch before taking drafts", async () => {
  const store = createAttachmentStageStore();
  let rendered: readonly ComposerAttachmentItem[] = [];
  let changes = 0;
  const first = deferred<RemoteAttachmentDraft>();
  const second = deferred<RemoteAttachmentDraft>();
  const uploadedNames: string[] = [];

  const stage = bindAttachmentStage({
    store,
    view: { setItems: (items) => { rendered = items; } },
    readBase64: async (file) => `b64:${file.name}`,
    upload: async ({ name }) => {
      uploadedNames.push(name);
      return name === "one.png" ? first.promise : second.promise;
    },
    onChange: () => { changes += 1; },
  });

  stage.addFiles([fakeFile("one.png", "image/png"), fakeFile("two.jpg", "image/jpeg")]);
  assert.equal(rendered.length, 2);
  assert.ok(rendered.every((item) => item.uploading === true));
  assert.equal(hasStageContent(store), true);
  assert.ok(changes >= 1);

  let settled = false;
  const pendingSend = stage.prepareForSend().then((res) => {
    settled = true;
    return res;
  });

  await Promise.resolve();
  assert.equal(settled, false);
  assert.deepEqual(uploadedNames, ["one.png"]);

  first.resolve({ path: "/tmp/1-one.png", name: "1-one.png", kind: "image", mimeType: "image/png" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(settled, false);
  assert.deepEqual(uploadedNames, ["one.png", "two.jpg"]);

  second.resolve({ path: "/tmp/2-two.jpg", name: "2-two.jpg", kind: "image", mimeType: "image/jpeg" });
  const result = await pendingSend;
  assert.deepEqual(result, {
    ok: true,
    attachments: [
      { path: "/tmp/1-one.png", name: "1-one.png", kind: "image", mimeType: "image/png" },
      { path: "/tmp/2-two.jpg", name: "2-two.jpg", kind: "image", mimeType: "image/jpeg" },
    ],
  });
  assert.equal(rendered.length, 0);
  assert.equal(hasStageItems(store), false);
});

test("prepareForSend blocks sending with error until failed attachment chip is dismissed", async () => {
  const store = createAttachmentStageStore();
  let rendered: readonly ComposerAttachmentItem[] = [];
  const uploadGate = deferred<RemoteAttachmentDraft>();

  const stage = bindAttachmentStage({
    store,
    view: { setItems: (items) => { rendered = items; } },
    readBase64: async () => "AAAA",
    upload: () => uploadGate.promise,
  });

  stage.addFiles([fakeFile("broken.png", "image/png")]);
  const pendingSend = stage.prepareForSend();
  uploadGate.reject(new Error("request was unreadable (e2ee)"));

  const blocked = await pendingSend;
  assert.ok(blocked && !blocked.ok);
  assert.match(blocked.error, /broken\.png/);
  assert.match(blocked.error, /unreadable/);
  assert.equal(hasStageContent(store), false);
  assert.equal(hasStageItems(store), true);

  const errId = rendered[0]?.id ?? "";
  stage.remove(errId);
  assert.equal(hasStageItems(store), false);
  const afterDismiss = await stage.prepareForSend();
  assert.deepEqual(afterDismiss, { ok: true, attachments: [] });
});

test("rebinding a store after composer repaint keeps uploading chip and routes updates to the new view", async () => {
  const store = createAttachmentStageStore();
  let oldItems: readonly ComposerAttachmentItem[] = [];
  let newItems: readonly ComposerAttachmentItem[] = [];
  let newChanges = 0;
  const uploadGate = deferred<RemoteAttachmentDraft>();

  const firstStage = bindAttachmentStage({
    store,
    view: { setItems: (items) => { oldItems = items; } },
    readBase64: async () => "AAAA",
    upload: () => uploadGate.promise,
  });

  firstStage.addFiles([fakeFile("shot.png", "image/png")]);
  assert.equal(oldItems.length, 1);

  const secondStage = bindAttachmentStage({
    store,
    view: { setItems: (items) => { newItems = items; } },
    readBase64: async () => "AAAA",
    upload: () => uploadGate.promise,
    onChange: () => { newChanges += 1; },
  });
  secondStage.sync();
  assert.equal(newItems.length, 1);
  assert.equal(newItems[0]?.uploading, true);

  const oldSnapshot = oldItems;
  uploadGate.resolve({ path: "/tmp/shot.png", name: "shot.png", kind: "image", mimeType: "image/png" });
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(oldItems, oldSnapshot);
  assert.deepEqual(newItems, [{ id: "/tmp/shot.png", name: "shot.png", kind: "image" }]);
  assert.ok(newChanges >= 2);
});

test("removing an uploading attachment immediately unblocks prepareForSend and discards late completion", async () => {
  const store = createAttachmentStageStore();
  let rendered: readonly ComposerAttachmentItem[] = [];
  const uploadGate = deferred<RemoteAttachmentDraft>();

  const stage = bindAttachmentStage({
    store,
    view: { setItems: (items) => { rendered = items; } },
    readBase64: async () => "AAAA",
    upload: () => uploadGate.promise,
  });

  stage.addFiles([fakeFile("slow.png", "image/png")]);
  const chipId = rendered[0]!.id;
  const pendingSend = stage.prepareForSend();
  stage.remove(chipId);

  const result = await pendingSend;
  assert.deepEqual(result, { ok: true, attachments: [] });

  uploadGate.resolve({ path: "/tmp/slow.png", name: "slow.png", kind: "image", mimeType: "image/png" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(store.drafts.length, 0);
  assert.equal(rendered.length, 0);
});

test("prepareForSend leaves drafts untouched when caller becomes inactive mid-upload", async () => {
  const store = createAttachmentStageStore();
  const uploadGate = deferred<RemoteAttachmentDraft>();
  let active = true;

  const stage = bindAttachmentStage({
    store,
    view: { setItems: () => {} },
    readBase64: async () => "AAAA",
    upload: () => uploadGate.promise,
  });

  stage.addFiles([fakeFile("pic.png", "image/png")]);
  const pendingSend = stage.prepareForSend(() => active);
  active = false;
  uploadGate.resolve({ path: "/tmp/pic.png", name: "pic.png", kind: "image", mimeType: "image/png" });

  assert.equal(await pendingSend, null);
  assert.equal(store.drafts.length, 1);
});

test("buildNewTaskPanel allows sending when only attachments are staged", async () => {
  const dom = parseHTML("<!doctype html><html><body></body></html>");
  Object.assign(globalThis, {
    document: dom.document,
    window: dom.window,
    HTMLElement: dom.HTMLElement,
    Node: dom.Node,
  });
  const { buildNewTaskPanel } = await import("../src/render.js");
  let attached = false;
  let sendDisabled = true;
  let sentCount = 0;

  const panel = buildNewTaskPanel({
    workspaces: [{ id: "w1", name: "Repo", path: "/repo" }],
    selectedWorkspaceId: "w1",
    draft: "",
    hasAttachments: () => attached,
    toolbar: {
      root: dom.document.createElement("div"),
      attachments: dom.document.createElement("div"),
      setSendDisabled: (next) => { sendDisabled = next; },
      setRunning: () => {},
    },
    onPickWorkspace: () => {},
    onSend: () => { sentCount += 1; },
  });

  assert.equal(sendDisabled, true);
  panel.triggerSend();
  assert.equal(sentCount, 0);

  attached = true;
  panel.syncSend();
  assert.equal(sendDisabled, false);
  panel.triggerSend();
  assert.equal(sentCount, 1);
});
