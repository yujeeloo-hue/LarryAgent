import assert from "node:assert/strict";
import test from "node:test";
import {
  alignImageFilename,
  dataUrlToImageFile,
  isTouchMobileDevice,
  saveOrShareImage,
} from "../src/saveImage.js";

const TINY_JPEG_DATA_URL = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64")}`;
const MOBILE_ENV = {
  navigator: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15" },
  window: { matchMedia: () => ({ matches: true }) },
};
const DESKTOP_ENV = {
  navigator: { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0", platform: "Win32", maxTouchPoints: 0 },
  window: { matchMedia: () => ({ matches: false }) },
};

test("alignImageFilename matches extension to actual MIME type", () => {
  assert.equal(alignImageFilename("shot.png", "image/jpeg"), "shot.jpg");
  assert.equal(alignImageFilename("photo.jpeg", "image/jpeg"), "photo.jpeg");
  assert.equal(alignImageFilename("image", "image/webp"), "image.webp");
  assert.equal(alignImageFilename("diagram.png", "image/png"), "diagram.png");
});

test("isTouchMobileDevice distinguishes mobile and iPadOS touch devices from desktop", () => {
  assert.equal(isTouchMobileDevice(MOBILE_ENV), true);
  assert.equal(isTouchMobileDevice({
    navigator: { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", platform: "MacIntel", maxTouchPoints: 5 },
    window: { matchMedia: () => ({ matches: false }) },
  }), true);
  assert.equal(isTouchMobileDevice(DESKTOP_ENV), false);
});

test("dataUrlToImageFile decodes base64 synchronously with aligned extension", () => {
  const file = dataUrlToImageFile(TINY_JPEG_DATA_URL, "shot.png");
  assert.ok(file);
  assert.equal(file.name, "shot.jpg");
  assert.equal(file.type, "image/jpeg");
  assert.equal(file.size, 4);
});

test("saveOrShareImage leaves desktop native anchor download untouched", async () => {
  let prevented = false;
  let previewed = false;
  const outcome = await saveOrShareImage({
    name: "shot.png",
    dataUrl: TINY_JPEG_DATA_URL,
    preventDefault: () => { prevented = true; },
    onShowPreview: () => { previewed = true; },
    env: DESKTOP_ENV,
  });
  assert.equal(outcome, "download");
  assert.equal(prevented, false);
  assert.equal(previewed, false);
});

test("saveOrShareImage calls navigator.share synchronously with strictly { files } on mobile", async () => {
  let prevented = false;
  let previewed = false;
  let sharedSync = false;
  let sharedPayload: Record<string, unknown> | null = null;
  const promise = saveOrShareImage({
    name: "shot.png",
    dataUrl: TINY_JPEG_DATA_URL,
    preventDefault: () => { prevented = true; },
    onShowPreview: () => { previewed = true; },
    env: {
      ...MOBILE_ENV,
      navigator: {
        ...MOBILE_ENV.navigator,
        canShare: ({ files }) => files.length === 1 && files[0]!.type === "image/jpeg",
        share: async (data) => {
          sharedSync = true;
          sharedPayload = data as unknown as Record<string, unknown>;
        },
      },
    },
  });
  assert.equal(prevented, true);
  assert.equal(sharedSync, true);
  assert.deepEqual(Object.keys(sharedPayload!), ["files"]);
  assert.equal((sharedPayload!.files as File[])[0]!.name, "shot.jpg");
  assert.equal(await promise, "shared");
  assert.equal(previewed, false);
});

test("saveOrShareImage does not open preview when user cancels the share sheet", async () => {
  let previewed = false;
  const outcome = await saveOrShareImage({
    name: "shot.png",
    dataUrl: TINY_JPEG_DATA_URL,
    preventDefault: () => {},
    onShowPreview: () => { previewed = true; },
    env: {
      ...MOBILE_ENV,
      navigator: {
        ...MOBILE_ENV.navigator,
        canShare: () => true,
        share: async () => {
          throw Object.assign(new Error("cancelled"), { name: "AbortError" });
        },
      },
    },
  });
  assert.equal(outcome, "cancelled");
  assert.equal(previewed, false);
});

test("saveOrShareImage falls back to long-press preview when Web Share with files is unavailable or fails", async () => {
  const previews: string[] = [];
  const noShare = await saveOrShareImage({
    name: "shot.png",
    dataUrl: TINY_JPEG_DATA_URL,
    preventDefault: () => {},
    onShowPreview: (preview) => { previews.push(preview.name); },
    env: MOBILE_ENV,
  });
  assert.equal(noShare, "preview");

  const failedShare = await saveOrShareImage({
    name: "shot.png",
    dataUrl: TINY_JPEG_DATA_URL,
    preventDefault: () => {},
    onShowPreview: (preview) => { previews.push(preview.name); },
    env: {
      ...MOBILE_ENV,
      navigator: {
        ...MOBILE_ENV.navigator,
        canShare: () => true,
        share: async () => {
          throw new Error("NotAllowedError");
        },
      },
    },
  });
  assert.equal(failedShare, "preview");
  assert.deepEqual(previews, ["shot.jpg", "shot.jpg"]);
});
