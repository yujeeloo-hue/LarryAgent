import { round1 } from "./motion.js";
import type { CaptureResult, ComputerUsePlatform, OcrLine, Rect } from "./types.js";
import type { ComputerUseBackend } from "./worker.js";

const OCR_REGION_CACHE_MAX_ENTRIES = 16;
const OCR_REGION_CACHE_TTL_MS = 30_000;

export type CachedRegionOcr = {
  lines: OcrLine[];
  capture: CaptureResult;
  frameSeq: number;
};

type CacheEntry = CachedRegionOcr & {
  storedAt: number;
};

const backendCaches = new WeakMap<ComputerUseBackend, Map<string, CacheEntry>>();

function cloneLines(lines: readonly OcrLine[]): OcrLine[] {
  return lines.map((line) => ({
    ...line,
    ...(line.words ? { words: line.words.map((w) => ({ ...w })) } : {}),
  }));
}

function cloneCapture(capture: CaptureResult): CaptureResult {
  return {
    ...capture,
    rect: { ...capture.rect },
  };
}

function pruneExpired(cache: Map<string, CacheEntry>, now: number): void {
  for (const [key, entry] of cache) {
    if (now - entry.storedAt > OCR_REGION_CACHE_TTL_MS) {
      cache.delete(key);
    }
  }
}

export function ocrRegionCacheKey(
  platform: ComputerUsePlatform,
  lang: "zh-Hans" | "en",
  region?: Rect,
): string {
  if (!region) return `${platform}|${lang}|full`;
  return `${platform}|${lang}|${round1(region.x)},${round1(region.y)},${round1(region.width)},${round1(region.height)}`;
}

export function getCachedRegionOcr(
  backend: ComputerUseBackend,
  key: string,
  now = Date.now(),
): CachedRegionOcr | null {
  const cache = backendCaches.get(backend);
  if (!cache) return null;
  const entry = cache.get(key);
  if (!entry) return null;
  if (now - entry.storedAt > OCR_REGION_CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  // Refresh LRU order.
  cache.delete(key);
  cache.set(key, entry);
  return {
    lines: cloneLines(entry.lines),
    capture: cloneCapture(entry.capture),
    frameSeq: entry.frameSeq,
  };
}

export function refreshCachedRegionOcrSeq(
  backend: ComputerUseBackend,
  key: string,
  frameSeq: number,
): void {
  const cache = backendCaches.get(backend);
  const entry = cache?.get(key);
  if (!entry || frameSeq <= entry.frameSeq) return;
  entry.frameSeq = frameSeq;
  entry.capture = { ...entry.capture, frame_seq: frameSeq };
}

export function setCachedRegionOcr(
  backend: ComputerUseBackend,
  key: string,
  value: CachedRegionOcr,
  now = Date.now(),
): void {
  if (!(value.frameSeq > 0) || value.capture.rect.width <= 0 || value.capture.rect.height <= 0) {
    return;
  }
  let cache = backendCaches.get(backend);
  if (!cache) {
    cache = new Map<string, CacheEntry>();
    backendCaches.set(backend, cache);
  }
  pruneExpired(cache, now);
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= OCR_REGION_CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, {
    lines: cloneLines(value.lines),
    capture: cloneCapture(value.capture),
    frameSeq: value.frameSeq,
    storedAt: now,
  });
}

export function deleteCachedRegionOcr(backend: ComputerUseBackend, key: string): void {
  backendCaches.get(backend)?.delete(key);
}
