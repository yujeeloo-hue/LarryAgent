import { extname, isAbsolute, relative, resolve } from "node:path";


const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp", ".avif", ".ico"]);
const AUDIO_EXTS = new Set([".mp3", ".wav", ".m4a", ".ogg", ".flac", ".aac", ".opus"]);
const VIDEO_EXTS = new Set([".mp4", ".mov", ".webm", ".m4v", ".mkv"]);
const DEMO_HTML_EXTS = new Set([".html", ".htm"]);

export const LOCAL_FILE_PREVIEW_EXTS = new Set([
  ...IMAGE_EXTS,
  ...AUDIO_EXTS,
  ...VIDEO_EXTS,
  ".pdf",
  ...DEMO_HTML_EXTS,
]);

export function isPathUnderRoot(path: string, root: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export type LocalFileGateResult =
  | { allowed: true; filePath: string }
  | { allowed: false; status: 400 | 403 | 404; reason: string };

export function gateLocalFilePath(
  rawPath: string | null,
  demoRoots: readonly string[],
): LocalFileGateResult {
  if (!rawPath) {
    return { allowed: false, status: 400, reason: "Missing path" };
  }
  if (!isAbsolute(rawPath)) {
    return { allowed: false, status: 404, reason: "Not found" };
  }
  const filePath = resolve(rawPath);
  const ext = extname(filePath).toLowerCase();
  if (!LOCAL_FILE_PREVIEW_EXTS.has(ext)) {
    return { allowed: false, status: 403, reason: "Forbidden" };
  }
  if (DEMO_HTML_EXTS.has(ext)) {
    const underRoot = demoRoots.some(
      (root) => root.trim() !== "" && isPathUnderRoot(filePath, root),
    );
    if (!underRoot) {
      return { allowed: false, status: 403, reason: "Forbidden" };
    }
  }
  return { allowed: true, filePath };
}

export function parseHttpByteRange(
  rangeHeader: string,
  totalSize: number,
): { start: number; end: number } | null {
  if (!Number.isFinite(totalSize) || totalSize <= 0) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return null;
  const rawStart = match[1] ?? "";
  const rawEnd = match[2] ?? "";
  if (!rawStart && !rawEnd) return null;

  let start: number;
  let end: number;
  if (!rawStart) {
    const suffix = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number.parseInt(rawStart, 10);
    end = rawEnd ? Number.parseInt(rawEnd, 10) : totalSize - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
    if (start >= totalSize) return null;
    end = Math.min(end, totalSize - 1);
  }
  if (start < 0 || end < start) return null;
  return { start, end };
}
