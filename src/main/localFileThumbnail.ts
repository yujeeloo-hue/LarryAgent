import { stat } from "node:fs/promises";
import { extname } from "node:path";
import { loadNativeImage } from "../host/nativeImage.js";
import type { NativeImageModule } from "../shared/nativeImage.js";

export const LOCAL_FILE_THUMB_CACHE_MAX_ENTRIES = 256;
/** Animated or vector sources scale cleanly in the renderer; serve them untouched. */
const PASSTHROUGH_EXTS = new Set([".svg", ".gif"]);

export type LocalFileThumbnail = {
  bytes: Buffer;
  contentType: "image/png";
};

type NativeImageLoader = () => Promise<NativeImageModule | null>;

let loader: NativeImageLoader = loadNativeImage;

export function setLocalFileThumbnailLoaderForTests(
  override: NativeImageLoader | undefined,
): void {
  loader = override ?? loadNativeImage;
}

const cache = new Map<string, LocalFileThumbnail>();
const inflight = new Map<string, Promise<LocalFileThumbnail | null>>();

export function clearLocalFileThumbnailCache(): void {
  cache.clear();
  inflight.clear();
}

function cacheSet(key: string, thumb: LocalFileThumbnail): void {
  cache.delete(key);
  cache.set(key, thumb);
  while (cache.size > LOCAL_FILE_THUMB_CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

async function buildThumbnail(filePath: string, maxEdge: number): Promise<LocalFileThumbnail | null> {
  const nativeImage = await loader();
  if (!nativeImage) return null;
  let image;
  try {
    image = nativeImage.createFromPath(filePath);
  } catch {
    return null;
  }
  if (!image || image.isEmpty()) return null;
  const { width, height } = image.getSize();
  if (!(width > 0) || !(height > 0)) return null;
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return null;
  const scale = maxEdge / longest;
  let scaled;
  try {
    scaled = image.resize({
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
      // "best" keeps tiny thumbnails anti-aliased; "good" is bilinear and
      // reintroduces the same jagged downscale we are fixing in the renderer.
      quality: "best",
    });
  } catch {
    return null;
  }
  let bytes: Buffer;
  try {
    bytes = scaled.toPNG();
  } catch {
    return null;
  }
  if (!bytes || bytes.byteLength === 0) return null;
  return { bytes, contentType: "image/png" };
}

/**
 * High-quality downscaled copy of a local image for tiny UI thumbnails.
 * Chromium's own <img> downscale aliases badly past ~3x, so the main process
 * resamples with nativeImage ("best") and caches the result per (path, mtime, size, edge).
 * Returns null when the original should be served as-is.
 */
export async function localFileThumbnail(
  filePath: string,
  maxEdge: number,
): Promise<LocalFileThumbnail | null> {
  if (PASSTHROUGH_EXTS.has(extname(filePath).toLowerCase())) return null;
  let info;
  try {
    info = await stat(filePath);
  } catch {
    return null;
  }
  if (!info.isFile() || info.size === 0) return null;
  const key = `${filePath}|${info.mtimeMs}|${info.size}|${maxEdge}`;
  const hit = cache.get(key);
  if (hit) {
    cacheSet(key, hit);
    return hit;
  }
  const pending = inflight.get(key);
  if (pending) return pending;
  const job = (async () => {
    try {
      const thumb = await buildThumbnail(filePath, maxEdge);
      if (thumb) cacheSet(key, thumb);
      return thumb;
    } catch {
      return null;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, job);
  return job;
}
