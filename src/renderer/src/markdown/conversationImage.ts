import { fileUriToPath } from "../ui/filePath.js";
import { localFileMediaUrl } from "../ui/localFileUrl.js";

const IMAGE_PATH_RE = /\.(png|jpe?g|gif|webp|svg|bmp|avif|ico)$/i;
const DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|gif|webp|bmp|avif|svg\+xml|x-icon);base64,/i;

function isAbsoluteFilesystemPath(value: string): boolean {
  return value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value);
}

function stripQueryAndHash(value: string): string {
  return value.split(/[?#]/, 1)[0] ?? value;
}

function isRemoteHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function resolveRelativePathAgainstWorkspace(
  relativeHref: string,
  workspacePath: string,
): string | null {
  const rootRaw = workspacePath.trim();
  if (!rootRaw) return null;
  let cleanRel = stripQueryAndHash(relativeHref);
  try {
    cleanRel = decodeURIComponent(cleanRel);
  } catch {
    // Keep raw relative path if percent-decoding fails.
  }
  if (!cleanRel || !IMAGE_PATH_RE.test(cleanRel)) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(cleanRel)) return null;

  const isWin = /^[A-Za-z]:[\\/]/.test(rootRaw);
  const rootNorm = rootRaw.replace(/\\/g, "/").replace(/\/+$/, "");
  const rootPrefix = isWin ? `${rootNorm.slice(0, 2)}/` : rootNorm.startsWith("/") ? "/" : "";
  const rootRest = isWin ? rootNorm.slice(3) : rootNorm.replace(/^\/+/, "");
  const segments = [
    ...rootRest.split("/").filter(Boolean),
    ...cleanRel.replace(/\\/g, "/").split("/").filter(Boolean),
  ];
  const resolved: string[] = [];
  for (const seg of segments) {
    if (seg === ".") continue;
    if (seg === "..") {
      if (resolved.length > 0) resolved.pop();
      continue;
    }
    resolved.push(seg);
  }
  const joined = `${rootPrefix}${resolved.join("/")}`;
  if (!joined || !IMAGE_PATH_RE.test(joined)) return null;
  return isWin ? joined.replace(/\//g, "\\") : joined;
}

export function resolveMarkdownImageSrc(
  href: string | undefined | null,
  options?: { workspacePath?: string },
): string | null {
  const trimmed = (href ?? "").trim();
  if (!trimmed) return null;

  if (DATA_IMAGE_RE.test(trimmed)) {
    return trimmed;
  }

  if (isRemoteHttpUrl(trimmed)) {
    return trimmed;
  }

  if (trimmed.startsWith("file:")) {
    const path = stripQueryAndHash(fileUriToPath(trimmed));
    if (path && IMAGE_PATH_RE.test(path)) {
      return localFileMediaUrl(path);
    }
    return null;
  }

  const cleanLocal = stripQueryAndHash(trimmed);
  if (isAbsoluteFilesystemPath(cleanLocal) && IMAGE_PATH_RE.test(cleanLocal)) {
    return localFileMediaUrl(cleanLocal);
  }

  if (options?.workspacePath) {
    const resolved = resolveRelativePathAgainstWorkspace(trimmed, options.workspacePath);
    if (resolved) {
      return localFileMediaUrl(resolved);
    }
  }

  return null;
}

export function createConversationImageElement(options: {
  src: string;
  alt: string;
  className?: string;
}): HTMLImageElement {
  const img = document.createElement("img");
  img.className = options.className ?? "conversation-image";
  img.alt = options.alt;
  img.loading = "lazy";
  img.decoding = "async";
  img.src = options.src;
  return img;
}
