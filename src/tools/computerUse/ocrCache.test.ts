import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  deleteCachedRegionOcr,
  getCachedRegionOcr,
  ocrRegionCacheKey,
  refreshCachedRegionOcrSeq,
  setCachedRegionOcr,
} from "./ocrCache.js";
import { ComputerUseService } from "./service.js";
import type { CaptureResult, OcrLine, Rect } from "./types.js";
import { WindowAvoidance, type ComputerUseWindowHost } from "./windowAvoidance.js";
import type { ComputerUseBackend } from "./worker.js";

function makeStubBackend(platform: "macos" | "windows" = "macos"): ComputerUseBackend {
  return {
    platform,
    async request<T>(): Promise<T> {
      return {} as T;
    },
  };
}

function makeCapture(rect: Rect, frameSeq = 1): CaptureResult {
  return {
    path: "",
    width: Math.round(rect.width * 2),
    height: Math.round(rect.height * 2),
    rect: { ...rect },
    frame_seq: frameSeq,
    source: "scstream",
  };
}

describe("OCR frame-based region cache", () => {
  it("isolates entries per backend, clones lines/capture, respects TTL and LRU capacity", () => {
    const backendA = makeStubBackend("macos");
    const backendB = makeStubBackend("macos");
    const rect: Rect = { x: 100.04, y: 50.06, width: 400, height: 300 };

    const keyZh = ocrRegionCacheKey("macos", "zh-Hans", rect);
    const keyEn = ocrRegionCacheKey("macos", "en", rect);
    const keyFull = ocrRegionCacheKey("macos", "zh-Hans");
    assert.equal(keyZh, "macos|zh-Hans|100,50.1,400,300");
    assert.notEqual(keyZh, keyEn);
    assert.equal(keyFull, "macos|zh-Hans|full");

    const lines: OcrLine[] = [
      {
        text: "播放",
        x: 10,
        y: 20,
        width: 40,
        height: 16,
        words: [{ text: "播放", x: 10, y: 20, width: 40, height: 16 }],
      },
    ];

    const t0 = 1_000_000;
    // Ignore non-positive frameSeq.
    setCachedRegionOcr(backendA, keyZh, { lines, capture: makeCapture(rect, 0), frameSeq: 0 }, t0);
    assert.equal(getCachedRegionOcr(backendA, keyZh, t0), null);

    setCachedRegionOcr(backendA, keyZh, { lines, capture: makeCapture(rect, 5), frameSeq: 5 }, t0);
    assert.equal(getCachedRegionOcr(backendB, keyZh, t0), null);

    const hit = getCachedRegionOcr(backendA, keyZh, t0 + 100);
    assert.ok(hit);
    assert.equal(hit.frameSeq, 5);
    assert.equal(hit.lines[0]?.text, "播放");
    hit.lines[0]!.text = "mutated";
    hit.lines[0]!.words![0]!.text = "mutated";
    hit.capture.rect.x = 999;

    const hit2 = getCachedRegionOcr(backendA, keyZh, t0 + 200);
    assert.equal(hit2?.lines[0]?.text, "播放");
    assert.equal(hit2?.lines[0]?.words?.[0]?.text, "播放");
    assert.equal(hit2?.capture.rect.x, rect.x);

    // Advance sequence without extending hard TTL.
    refreshCachedRegionOcrSeq(backendA, keyZh, 9);
    assert.equal(getCachedRegionOcr(backendA, keyZh, t0 + 5_000)?.frameSeq, 9);
    assert.equal(getCachedRegionOcr(backendA, keyZh, t0 + 30_001), null);

    // LRU eviction beyond 16 entries.
    for (let i = 0; i < 20; i += 1) {
      const r: Rect = { x: i, y: 0, width: 100, height: 50 };
      setCachedRegionOcr(
        backendB,
        ocrRegionCacheKey("macos", "en", r),
        { lines: [{ text: `line-${i}`, x: 0, y: 0, width: 10, height: 10 }], capture: makeCapture(r, i + 1), frameSeq: i + 1 },
        t0,
      );
    }
    assert.equal(getCachedRegionOcr(backendB, ocrRegionCacheKey("macos", "en", { x: 0, y: 0, width: 100, height: 50 }), t0), null);
    assert.ok(getCachedRegionOcr(backendB, ocrRegionCacheKey("macos", "en", { x: 19, y: 0, width: 100, height: 50 }), t0));

    deleteCachedRegionOcr(backendB, ocrRegionCacheKey("macos", "en", { x: 19, y: 0, width: 100, height: 50 }));
    assert.equal(getCachedRegionOcr(backendB, ocrRegionCacheKey("macos", "en", { x: 19, y: 0, width: 100, height: 50 }), t0), null);
  });

  it("reuses screen.ocr_region results across ComputerUseService instances when screen.diff_region reports no change", async () => {
    const region: Rect = { x: 100, y: 50, width: 400, height: 300 };
    let ocrCalls = 0;
    const diffCalls: Array<{ since_seq: number; region: number[] }> = [];
    let nextDiff: { changed: boolean; latest_seq: number } = { changed: false, latest_seq: 12 };
    let nextOcrSeq = 10;

    const backend: ComputerUseBackend = {
      platform: "macos",
      async request<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
        if (cmd === "screen.ocr_region") {
          ocrCalls += 1;
          return {
            width: 800,
            height: 600,
            rect: region,
            language: "en-US",
            lines: [{ text: `frame-${ocrCalls}`, x: 20, y: 40, width: 120, height: 30 }],
            frame_seq: nextOcrSeq,
            capture_ms: 4,
            ocr_ms: 25,
            source: "scstream",
          } as T;
        }
        if (cmd === "screen.diff_region") {
          diffCalls.push({
            since_seq: Number(args.since_seq),
            region: args.region as number[],
          });
          return nextDiff as T;
        }
        throw new Error(`unexpected cmd: ${cmd}`);
      },
    };

    const windows = new WindowAvoidance({ settleMs: 0, idleRestoreMs: 60_000 });
    const svc1 = new ComputerUseService(backend, windows);
    const svc2 = new ComputerUseService(backend, windows);

    // 1. Cold call runs live screen.ocr_region (no diff_region yet).
    const first = await svc1.ocrScreen({ lang: "en", region });
    assert.equal(ocrCalls, 1);
    assert.equal(diffCalls.length, 0);
    assert.equal(first.frameSeq, 10);
    assert.equal(first.lines[0]?.text, "frame-1");

    // 2. Unchanged region reuses cached lines across a new ComputerUseService sharing the same backend.
    const second = await svc2.ocrScreen({ lang: "en", region });
    assert.equal(ocrCalls, 1);
    assert.deepEqual(diffCalls, [{ since_seq: 10, region: [100, 50, 400, 300] }]);
    assert.equal(second.frameSeq, 12);
    assert.equal(second.lines[0]?.text, "frame-1");

    // 3. Subsequent hit uses the refreshed frame_seq (12).
    nextDiff = { changed: false, latest_seq: 15 };
    const third = await svc1.ocrScreen({ lang: "en", region });
    assert.equal(ocrCalls, 1);
    assert.equal(diffCalls[1]?.since_seq, 12);
    assert.equal(third.frameSeq, 15);

    // 4. Region change invalidates cache and runs live OCR.
    nextDiff = { changed: true, latest_seq: 18 };
    nextOcrSeq = 18;
    const fourth = await svc1.ocrScreen({ lang: "en", region });
    assert.equal(ocrCalls, 2);
    assert.equal(fourth.frameSeq, 18);
    assert.equal(fourth.lines[0]?.text, "frame-2");

    // 5. Sequence regression (e.g. helper restart) invalidates cache even if changed is false.
    nextDiff = { changed: false, latest_seq: 2 };
    nextOcrSeq = 3;
    const fifth = await svc1.ocrScreen({ lang: "en", region });
    assert.equal(ocrCalls, 3);
    assert.equal(fifth.frameSeq, 3);
    assert.equal(fifth.lines[0]?.text, "frame-3");
  });

  it("caches full-screen OCR using returned rect and falls through when diff_region is unsupported or frame_seq is 0", async () => {
    const fullRect: Rect = { x: 0, y: 0, width: 1440, height: 900 };
    let ocrCalls = 0;
    let diffSupported = true;
    let frameSeq = 7;
    const diffRegions: number[][] = [];

    const backend: ComputerUseBackend = {
      platform: "macos",
      async request<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
        if (cmd === "screen.ocr_region") {
          ocrCalls += 1;
          return {
            width: 2880,
            height: 1800,
            rect: fullRect,
            lines: [{ text: `full-${ocrCalls}`, x: 40, y: 40, width: 100, height: 30 }],
            frame_seq: frameSeq,
            source: frameSeq > 0 ? "scstream" : "cgimage",
          } as T;
        }
        if (cmd === "screen.diff_region") {
          diffRegions.push(args.region as number[]);
          if (!diffSupported) throw new Error("unknown_command");
          return { changed: false, latest_seq: frameSeq } as T;
        }
        throw new Error(`unexpected cmd: ${cmd}`);
      },
    };

    const svc = new ComputerUseService(backend, new WindowAvoidance({ settleMs: 0, idleRestoreMs: 60_000 }));
    const first = await svc.ocrScreen({ lang: "zh-Hans" });
    const second = await svc.ocrScreen({ lang: "zh-Hans" });
    assert.equal(ocrCalls, 1);
    assert.equal(first.lines[0]?.text, "full-1");
    assert.equal(second.lines[0]?.text, "full-1");
    assert.deepEqual(diffRegions, [[0, 0, 1440, 900]]);

    // Unsupported diff_region safely falls through to live OCR.
    diffSupported = false;
    frameSeq = 0;
    const third = await svc.ocrScreen({ lang: "zh-Hans" });
    assert.equal(ocrCalls, 2);
    assert.equal(third.lines[0]?.text, "full-2");

    // Because frame_seq was 0, the result was not cached and next call skips diff_region.
    const diffCountBefore = diffRegions.length;
    const fourth = await svc.ocrScreen({ lang: "zh-Hans" });
    assert.equal(ocrCalls, 3);
    assert.equal(diffRegions.length, diffCountBefore);
    assert.equal(fourth.lines[0]?.text, "full-3");
  });

  it("bypasses and invalidates cached OCR when JellyBot hides its window to clear occlusion", async () => {
    const region: Rect = { x: 10, y: 10, width: 300, height: 200 };
    let ocrCalls = 0;
    let diffCalls = 0;
    let visible = false;

    const host: ComputerUseWindowHost = {
      visibleWindowRects: () => (visible ? [{ x: 0, y: 0, width: 500, height: 400 }] : []),
      isAppFocused: () => visible,
      hideAll: () => {
        if (!visible) return 0;
        visible = false;
        return 1;
      },
      restoreAll: () => {
        visible = true;
        return 1;
      },
    };

    const backend: ComputerUseBackend = {
      platform: "macos",
      async request<T>(cmd: string): Promise<T> {
        if (cmd === "screen.ocr_region") {
          ocrCalls += 1;
          return {
            width: 300,
            height: 200,
            rect: region,
            lines: [{ text: `pass-${ocrCalls}`, x: 10, y: 10, width: 80, height: 20 }],
            frame_seq: 10 + ocrCalls,
            source: "scstream",
          } as T;
        }
        if (cmd === "screen.diff_region") {
          diffCalls += 1;
          return { changed: false, latest_seq: 20 } as T;
        }
        throw new Error(`unexpected cmd: ${cmd}`);
      },
    };

    const windows = new WindowAvoidance({ settleMs: 0, idleRestoreMs: 60_000 });
    windows.configure(host);
    const svc = new ComputerUseService(backend, windows);

    // Seed cache while JellyBot is hidden.
    const first = await svc.ocrScreen({ lang: "en", region });
    assert.equal(ocrCalls, 1);
    assert.equal(first.lines[0]?.text, "pass-1");

    // Re-show JellyBot over the region; next OCR hides it and must run live OCR instead of serving stale cache.
    visible = true;
    const second = await svc.ocrScreen({ lang: "en", region });
    assert.equal(second.hidden.jellybot_hidden, true);
    assert.equal(diffCalls, 0);
    assert.equal(ocrCalls, 2);
    assert.equal(second.lines[0]?.text, "pass-2");
  });
});
