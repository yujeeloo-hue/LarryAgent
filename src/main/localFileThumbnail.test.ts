import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import {
  clearLocalFileThumbnailCache,
  localFileThumbnail,
  setLocalFileThumbnailLoaderForTests,
} from "./localFileThumbnail.js";

type FakeImageSpec = {
  width: number;
  height: number;
  empty?: boolean;
  png?: Buffer;
  resizeThrows?: boolean;
};

const decoded: string[] = [];
const resizedTo: Array<{ width: number; height: number; quality: string }> = [];

function fakeLoader(spec: FakeImageSpec) {
  const image = {
    isEmpty: () => spec.empty === true,
    getSize: () => ({ width: spec.width, height: spec.height }),
    resize(options: { width: number; height: number; quality: string }) {
      resizedTo.push(options);
      if (spec.resizeThrows) throw new Error("decode failed");
      return image;
    },
    toPNG: () => spec.png ?? Buffer.from("png-bytes"),
    toJPEG: () => Buffer.alloc(0),
  };
  const load = async () => ({
    createFromPath: (path: string) => {
      decoded.push(path);
      return image;
    },
    createFromBuffer: () => image,
  });
  return load;
}

const fixtures = join(tmpdir(), "localFileThumbnail.test");
let largePath = "";
let smallPath = "";

before(async () => {
  await mkdir(fixtures, { recursive: true });
  largePath = join(fixtures, "large.png");
  smallPath = join(fixtures, "small.png");
  await writeFile(largePath, Buffer.alloc(64));
  await writeFile(smallPath, Buffer.alloc(32));
});

beforeEach(() => {
  clearLocalFileThumbnailCache();
  decoded.length = 0;
  resizedTo.length = 0;
  setLocalFileThumbnailLoaderForTests(undefined);
});

after(async () => {
  setLocalFileThumbnailLoaderForTests(undefined);
  await rm(fixtures, { recursive: true, force: true });
});

describe("localFileThumbnail", () => {
  it("downscales by longest edge with best quality and caches the result", async () => {
    setLocalFileThumbnailLoaderForTests(fakeLoader({ width: 2048, height: 1280 }));
    const first = await localFileThumbnail(largePath, 128);
    assert.ok(first);
    assert.equal(first.contentType, "image/png");
    assert.equal(Buffer.from(first.bytes).toString(), "png-bytes");
    assert.deepEqual(resizedTo, [{ width: 128, height: 80, quality: "best" }]);

    const second = await localFileThumbnail(largePath, 128);
    assert.equal(second, first, "same cache entry returned");
    assert.equal(decoded.length, 1, "decode runs once per path+mtime+size+edge");
  });

  it("treats each edge budget as its own cache entry", async () => {
    setLocalFileThumbnailLoaderForTests(fakeLoader({ width: 1000, height: 1000 }));
    await localFileThumbnail(largePath, 128);
    await localFileThumbnail(largePath, 192);
    assert.equal(decoded.length, 2);
    assert.deepEqual(
      resizedTo.map((r) => r.width),
      [128, 192],
    );
  });

  it("coalesces concurrent requests for the same thumbnail", async () => {
    setLocalFileThumbnailLoaderForTests(fakeLoader({ width: 900, height: 900 }));
    const [a, b] = await Promise.all([
      localFileThumbnail(largePath, 128),
      localFileThumbnail(largePath, 128),
    ]);
    assert.ok(a);
    assert.equal(a, b);
    assert.equal(decoded.length, 1);
  });

  it("returns null (serve original) for already-small images", async () => {
    setLocalFileThumbnailLoaderForTests(
      fakeLoader({ width: 128, height: 96, png: Buffer.from("small") }),
    );
    assert.equal(await localFileThumbnail(smallPath, 160), null);
    assert.equal(resizedTo.length, 0);
  });

  it("returns null for vector/animated sources without decoding", async () => {
    setLocalFileThumbnailLoaderForTests(fakeLoader({ width: 2048, height: 2048 }));
    await writeFile(join(fixtures, "anim.gif"), Buffer.alloc(16));
    await writeFile(join(fixtures, "vector.svg"), Buffer.from("<svg/>"));
    assert.equal(await localFileThumbnail(join(fixtures, "anim.gif"), 128), null);
    assert.equal(await localFileThumbnail(join(fixtures, "vector.svg"), 128), null);
    assert.equal(decoded.length, 0);
  });

  it("returns null for missing files, empty decodes and resize errors", async () => {
    setLocalFileThumbnailLoaderForTests(fakeLoader({ width: 2048, height: 2048 }));
    assert.equal(await localFileThumbnail(join(fixtures, "nope.png"), 128), null);

    setLocalFileThumbnailLoaderForTests(fakeLoader({ width: 0, height: 0, empty: true }));
    assert.equal(await localFileThumbnail(largePath, 128), null);

    setLocalFileThumbnailLoaderForTests(
      fakeLoader({ width: 2048, height: 2048, resizeThrows: true }),
    );
    assert.equal(await localFileThumbnail(largePath, 128), null);
  });

  it("returns null when nativeImage is unavailable", async () => {
    setLocalFileThumbnailLoaderForTests(async () => null);
    assert.equal(await localFileThumbnail(largePath, 128), null);
  });

  it("rebuilds when the file content changes", async () => {
    setLocalFileThumbnailLoaderForTests(fakeLoader({ width: 2048, height: 1280 }));
    assert.ok(await localFileThumbnail(largePath, 128));
    await writeFile(largePath, Buffer.alloc(96));
    assert.ok(await localFileThumbnail(largePath, 128));
    assert.equal(decoded.length, 2);
  });
});
