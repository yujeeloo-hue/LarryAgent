import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PASTED_IMAGE_MAX_BYTES,
  savePastedImageBytes,
  toUint8Array,
} from "./pastedImages.js";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

describe("savePastedImageBytes", () => {
  let dir = "";

  before(() => {
    dir = mkdtempSync(join(tmpdir(), "pasted-images-test-"));
  });

  after(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("writes a timestamped PNG screenshot for generic clipboard image names", async () => {
    const draft = await savePastedImageBytes({
      dir,
      bytes: PNG_1X1,
      mimeType: "image/png",
      name: "image.png",
      now: new Date(2026, 11, 8, 20, 35, 12),
      id: "abcdef1234",
    });
    assert.ok(draft);
    assert.equal(draft.name, "screenshot-20261208-203512-abcdef.png");
    assert.equal(draft.kind, "image");
    assert.equal(draft.mimeType, "image/png");
    assert.equal(draft.sizeBytes, PNG_1X1.byteLength);
    assert.deepEqual(readFileSync(draft.path), PNG_1X1);
  });

  it("sanitizes meaningful custom filenames and keeps magic-byte format", async () => {
    const draft = await savePastedImageBytes({
      dir,
      bytes: PNG_1X1,
      mimeType: "image/jpeg",
      name: "Error Dialog (2026).jpeg",
      id: "11223344",
    });
    assert.ok(draft);
    assert.equal(draft.name, "Error-Dialog-2026-112233.png");
    assert.equal(draft.mimeType, "image/png");
  });

  it("converts unsupported raster formats via convertToPng", async () => {
    const draft = await savePastedImageBytes({
      dir,
      bytes: Buffer.from("BMfakebmp"),
      mimeType: "image/bmp",
      now: new Date(2026, 11, 8, 9, 5, 4),
      id: "998877",
      convertToPng: async () => PNG_1X1,
    });
    assert.ok(draft);
    assert.equal(draft.name, "screenshot-20261208-090504-998877.png");
    assert.equal(draft.mimeType, "image/png");
    assert.deepEqual(readFileSync(draft.path), PNG_1X1);
  });

  it("rejects empty, oversized, or unconvertible payloads", async () => {
    assert.equal(
      await savePastedImageBytes({ dir, bytes: new Uint8Array(0), mimeType: "image/png" }),
      null,
    );
    assert.equal(
      await savePastedImageBytes({
        dir,
        bytes: new Uint8Array(PASTED_IMAGE_MAX_BYTES + 1),
        mimeType: "image/png",
      }),
      null,
    );
    assert.equal(
      await savePastedImageBytes({
        dir,
        bytes: Buffer.from("not-an-image"),
        mimeType: "application/octet-stream",
        convertToPng: async () => null,
      }),
      null,
    );
  });

  it("normalizes ArrayBuffer and typed array payloads", () => {
    const view = new Uint8Array([1, 2, 3]);
    assert.deepEqual(toUint8Array(view), view);
    assert.deepEqual(toUint8Array(view.buffer), view);
    assert.deepEqual(Array.from(toUint8Array(Buffer.from([4, 5]))!), [4, 5]);
    assert.equal(toUint8Array("nope"), null);
  });
});
