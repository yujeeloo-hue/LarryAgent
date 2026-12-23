import { extname } from "node:path";

export type AttachmentKind =
  | "image"
  | "file"
  | "audio"
  | "video"
  | "source_code";

const SOURCE_EXTS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".css",
  ".html",
  ".md",
  ".py",
  ".rs",
  ".go",
  ".java",
  ".kt",
  ".swift",
  ".c",
  ".h",
  ".cpp",
  ".hpp",
  ".sh",
  ".yml",
  ".yaml",
  ".toml",
  ".sql",
]);

export function guessAttachmentKind(path: string): AttachmentKind {
  const ext = extname(path).toLowerCase();
  if (SOURCE_EXTS.has(ext)) return "source_code";
  if (
    [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp", ".avif", ".ico"].includes(ext)
  ) {
    return "image";
  }
  if ([".mp3", ".wav", ".m4a", ".ogg", ".flac", ".aac", ".opus"].includes(ext)) {
    return "audio";
  }
  if ([".mp4", ".mov", ".webm", ".m4v", ".mkv"].includes(ext)) {
    return "video";
  }
  return "file";
}

export function guessMimeType(path: string): string {
  const ext = extname(path).toLowerCase();
  switch (ext) {
    case ".ts":
    case ".tsx":
      return "text/typescript";
    case ".js":
    case ".jsx":
    case ".mjs":
    case ".cjs":
      return "text/javascript";
    case ".json":
      return "application/json";
    case ".css":
      return "text/css";
    case ".html":
    case ".htm":
      return "text/html";
    case ".md":
      return "text/markdown";
    case ".py":
      return "text/x-python";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".gif":
      return "image/gif";
    case ".webp":
      return "image/webp";
    case ".svg":
      return "image/svg+xml";
    case ".bmp":
      return "image/bmp";
    case ".avif":
      return "image/avif";
    case ".ico":
      return "image/x-icon";
    case ".pdf":
      return "application/pdf";
    case ".mp3":
      return "audio/mpeg";
    case ".wav":
      return "audio/wav";
    case ".m4a":
      return "audio/mp4";
    case ".ogg":
      return "audio/ogg";
    case ".flac":
      return "audio/flac";
    case ".aac":
      return "audio/aac";
    case ".opus":
      return "audio/opus";
    case ".mp4":
    case ".m4v":
      return "video/mp4";
    case ".mov":
      return "video/quicktime";
    case ".webm":
      return "video/webm";
    case ".mkv":
      return "video/x-matroska";
    default:
      return "text/plain";
  }
}

export function isAudioPath(path: string): boolean {
  return guessAttachmentKind(path) === "audio";
}

export function isVideoPath(path: string): boolean {
  return guessAttachmentKind(path) === "video";
}

export function isPdfPath(path: string): boolean {
  return extname(path).toLowerCase() === ".pdf";
}

export function isSvgPath(path: string): boolean {
  return extname(path).toLowerCase() === ".svg";
}

export function isSvgMimeType(mimeType: string | undefined): boolean {
  return (mimeType ?? "").toLowerCase().includes("svg");
}

export function isVisionImagePath(path: string): boolean {
  const ext = extname(path).toLowerCase();
  return [".png", ".jpg", ".jpeg", ".gif", ".webp"].includes(ext);
}

export function isVisionImageRef(path: string, mimeType?: string): boolean {
  if (isSvgPath(path) || isSvgMimeType(mimeType)) return false;
  return isVisionImagePath(path);
}

export function isDisplayImagePath(path: string): boolean {
  const ext = extname(path).toLowerCase();
  return [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp", ".avif", ".ico"].includes(ext);
}
