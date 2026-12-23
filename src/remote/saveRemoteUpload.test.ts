import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import test from "node:test";
import { normalizeRemoteUploadFileName, saveRemoteUploadFile } from "./saveRemoteUpload.js";

test("normalizeRemoteUploadFileName infers image extension from MIME and strips Windows-illegal characters", () => {
  assert.equal(normalizeRemoteUploadFileName("blob", "image/png"), "blob.png");
  assert.equal(normalizeRemoteUploadFileName("image", "image/jpeg; charset=binary"), "image.jpg");
  assert.equal(normalizeRemoteUploadFileName("upload.bin", "image/webp"), "upload.webp");
  assert.equal(normalizeRemoteUploadFileName("Screenshot 10:20:30.png", "image/png"), "Screenshot 10_20_30.png");
  assert.equal(normalizeRemoteUploadFileName("notes.txt", "text/plain"), "notes.txt");
});

test("saveRemoteUploadFile preserves image kind for extensionless and colon-containing filenames", async () => {
  const dir = await mkdtemp(join(tmpdir(), "jellybot-save-remote-upload-"));
  try {
    const extensionless = await saveRemoteUploadFile({
      dir,
      name: "image",
      mimeType: "image/png",
      contentBase64: Buffer.from("png-bytes").toString("base64"),
    });
    assert.ok(extensionless);
    assert.equal(extensionless.kind, "image");
    assert.equal(extensionless.mimeType, "image/png");
    assert.equal(extname(extensionless.path), ".png");

    const withColon = await saveRemoteUploadFile({
      dir,
      name: "Screen 08:50:48.png",
      mimeType: "image/png",
      contentBase64: Buffer.from("png-bytes").toString("base64"),
    });
    assert.ok(withColon);
    assert.equal(withColon.kind, "image");
    assert.equal(withColon.mimeType, "image/png");

    const empty = await saveRemoteUploadFile({
      dir,
      name: "empty.png",
      mimeType: "image/png",
      contentBase64: "",
    });
    assert.equal(empty, null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
