import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { guessMimeType } from "../shared/fileMeta.js";
import type { AcpMediaAttachment, AcpToolCallLocation } from "./types.js";

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp|avif|ico)(?:[?#].*)?$/i;
const CODE_OR_DOC_EXT_RE =
  /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|swift|c|h|cpp|hpp|cs|rb|php|sh|sql|json|ya?ml|toml|xml|md|txt|css|scss|html?|log)$/i;

const NON_IMAGE_TOOL_KINDS = new Set([
  "read",
  "edit",
  "write",
  "search",
  "execute",
  "shell",
  "command",
  "delete",
]);

const IMAGE_GEN_TITLE_RE =
  /\b(?:generate[_ -]?images?|image[_ -]?gen(?:eration)?|create[_ -]?images?|edit[_ -]?image|nano[_ -]?banana)\b/i;

const IMAGE_VIEW_TITLE_RE =
  /\b(?:display[_ -]?images?|view[_ -]?images?|show[_ -]?images?)\b/i;

const IMAGE_SAVED_HINT_RE =
  /\b(?:generated image|image saved|saved image|saved to|output image|wrote image|screenshot saved)\b/i;

const FILE_URI_IMAGE_RE =
  /file:\/\/[^\s"'`<>)\]]+\.(?:png|jpe?g|gif|webp|svg|bmp|avif|ico)(?:[?#][^\s"'`<>)\]]*)?/gi;

const QUOTED_ABS_IMAGE_RE =
  /[`'"]((?:\/|[A-Za-z]:[\\/])[^`'"\r\n]+?\.(?:png|jpe?g|gif|webp|svg|bmp|avif|ico))[`'"]/gi;

const UNQUOTED_ABS_IMAGE_RE =
  /(?:^|[\s:=(])((?:\/|[A-Za-z]:[\\/])[^\s"'`<>()[\],;]+?\.(?:png|jpe?g|gif|webp|svg|bmp|avif|ico))(?=$|[\s"'`<>()[\],;.!?])/gi;

const EXPLICIT_IMAGE_KEYS = new Set([
  "image",
  "images",
  "imageUrl",
  "image_url",
  "imagePath",
  "image_path",
]);

const CANDIDATE_PATH_KEYS = [
  "image",
  "images",
  "imageUrl",
  "image_url",
  "imagePath",
  "image_path",
  "savedPath",
  "saved_path",
  "outputPath",
  "output_path",
  "artifactPath",
  "artifact_path",
  "artifacts",
  "filePath",
  "file_path",
  "uri",
  "path",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyStr(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function stripQueryHash(value: string): string {
  return value.split(/[?#]/, 1)[0] ?? value;
}

function isRemoteOrDataUri(value: string): boolean {
  return /^(?:data|https?|blob):/i.test(value);
}

function isAbsoluteLocalPath(value: string): boolean {
  return value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value);
}

export function isImageExtensionPath(value: string): boolean {
  return IMAGE_EXT_RE.test(value.trim());
}

export function inferImageMimeFromPath(value: string): string | undefined {
  const clean = stripQueryHash(value.trim());
  if (!isImageExtensionPath(clean)) return undefined;
  const guessed = guessMimeType(clean);
  return guessed.startsWith("image/") ? guessed : "image/png";
}

export function inferImageMimeFromBase64(data: string): string {
  const trimmed = data.trim();
  if (trimmed.startsWith("data:")) {
    const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,/i.exec(trimmed);
    if (match?.[1]) return match[1].toLowerCase();
  }
  if (trimmed.startsWith("iVBOR")) return "image/png";
  if (trimmed.startsWith("/9j/")) return "image/jpeg";
  if (trimmed.startsWith("R0lGOD")) return "image/gif";
  if (trimmed.startsWith("UklGR")) return "image/webp";
  if (trimmed.startsWith("Qk")) return "image/bmp";
  if (trimmed.startsWith("PHN2Zy") || trimmed.startsWith("PD94bWw")) return "image/svg+xml";
  return "image/png";
}

export function imageExtensionForMime(mimeType: string): string {
  const m = mimeType.toLowerCase();
  if (m.includes("jpeg") || m.includes("jpg")) return "jpg";
  if (m.includes("webp")) return "webp";
  if (m.includes("gif")) return "gif";
  if (m.includes("svg")) return "svg";
  if (m.includes("bmp")) return "bmp";
  if (m.includes("avif")) return "avif";
  if (m.includes("icon") || m.includes("ico")) return "ico";
  return "png";
}

export function localPathToFileUri(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return "";
  if (isRemoteOrDataUri(trimmed) || /^file:/i.test(trimmed)) return trimmed;
  if (isAbsoluteLocalPath(trimmed)) {
    try {
      return pathToFileURL(trimmed).href;
    } catch {
      return `file://${trimmed.startsWith("/") ? trimmed : `/${trimmed.replace(/\\/g, "/")}`}`;
    }
  }
  return trimmed;
}

function fileNameFromUriOrPath(uriOrPath: string, fallbackMime?: string): string {
  if (uriOrPath.startsWith("data:")) {
    const ext = imageExtensionForMime(fallbackMime ?? inferImageMimeFromBase64(uriOrPath));
    return `generated-image.${ext}`;
  }
  let clean = stripQueryHash(uriOrPath);
  if (/^file:/i.test(clean)) {
    try {
      clean = decodeURIComponent(new URL(clean).pathname);
    } catch {
      clean = clean.replace(/^file:\/\//i, "");
    }
  }
  return basename(clean.replace(/\\/g, "/")) || "image.png";
}

export function attachmentDedupeKey(att: Pick<AcpMediaAttachment, "uri">): string {
  const raw = att.uri.trim();
  if (!raw) return "";
  if (raw.startsWith("data:") || /^https?:/i.test(raw)) return raw;
  let pathPart = raw;
  if (/^file:/i.test(raw)) {
    try {
      pathPart = decodeURIComponent(new URL(raw).pathname);
      if (/^\/[A-Za-z]:\//.test(pathPart)) pathPart = pathPart.slice(1);
    } catch {
      pathPart = raw.replace(/^file:\/\//i, "");
    }
  }
  const normalized = pathPart.replace(/\\/g, "/").replace(/\/+$/, "");
  return /^[A-Za-z]:\//.test(normalized) ? normalized.toLowerCase() : normalized;
}

export function appendUniqueAttachments(
  target: AcpMediaAttachment[],
  incoming: readonly AcpMediaAttachment[],
): void {
  const seen = new Set(target.map(attachmentDedupeKey));
  for (const att of incoming) {
    const key = attachmentDedupeKey(att);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    target.push(att);
  }
}

export function isImageGenerationToolTitle(
  title: string | undefined,
  toolKind?: string,
): boolean {
  const kind = (toolKind ?? "").trim().toLowerCase();
  if (kind === "image_gen") return true;
  if (kind && NON_IMAGE_TOOL_KINDS.has(kind)) return false;
  const clean = (title ?? "").trim();
  if (!clean) return false;
  if (!kind && CODE_OR_DOC_EXT_RE.test(clean)) return false;
  return IMAGE_GEN_TITLE_RE.test(clean);
}

export function isImageDisplayToolTitle(
  title: string | undefined,
  toolKind?: string,
): boolean {
  const kind = (toolKind ?? "").trim().toLowerCase();
  if (kind === "image_view") return true;
  if (kind && NON_IMAGE_TOOL_KINDS.has(kind)) return false;
  const clean = (title ?? "").trim();
  if (!clean) return false;
  if (!kind && CODE_OR_DOC_EXT_RE.test(clean)) return false;
  return IMAGE_VIEW_TITLE_RE.test(clean);
}

export function isImageCardToolName(name: string | undefined): boolean {
  return name === "generate_image" || name === "display_image" || name === "capture_app_window";
}

function buildImageAttachmentFromString(
  raw: string,
  options: { allowHttp?: boolean; name?: string } = {},
): AcpMediaAttachment | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("data:image/")) {
    const mimeType = inferImageMimeFromBase64(trimmed);
    const comma = trimmed.indexOf(",");
    const base64Len = comma >= 0 ? trimmed.length - comma - 1 : 0;
    return {
      kind: "image",
      uri: trimmed,
      mimeType,
      name: options.name ?? fileNameFromUriOrPath(trimmed, mimeType),
      ...(base64Len > 0 ? { sizeBytes: Math.floor((base64Len * 3) / 4) } : {}),
    };
  }

  if (/^https?:/i.test(trimmed)) {
    if (!options.allowHttp && !isImageExtensionPath(trimmed)) return null;
    if (!options.allowHttp) return null;
    const mimeType = inferImageMimeFromPath(trimmed) ?? "image/png";
    return {
      kind: "image",
      uri: trimmed,
      mimeType,
      name: options.name ?? fileNameFromUriOrPath(trimmed, mimeType),
    };
  }

  if (/^file:/i.test(trimmed) && isImageExtensionPath(trimmed)) {
    const mimeType = inferImageMimeFromPath(trimmed) ?? "image/png";
    return {
      kind: "image",
      uri: trimmed,
      mimeType,
      name: options.name ?? fileNameFromUriOrPath(trimmed, mimeType),
    };
  }

  if (isAbsoluteLocalPath(trimmed) && isImageExtensionPath(trimmed)) {
    const uri = localPathToFileUri(trimmed);
    const mimeType = inferImageMimeFromPath(trimmed) ?? "image/png";
    return {
      kind: "image",
      uri,
      mimeType,
      name: options.name ?? fileNameFromUriOrPath(trimmed, mimeType),
    };
  }

  return null;
}

export function extractImageAttachmentsFromLocations(
  locations: readonly AcpToolCallLocation[],
): AcpMediaAttachment[] {
  const out: AcpMediaAttachment[] = [];
  for (const loc of locations) {
    const att = buildImageAttachmentFromString(loc.path);
    if (att) appendUniqueAttachments(out, [att]);
  }
  return out;
}

export function extractImageAttachmentsFromText(text: string): AcpMediaAttachment[] {
  const out: AcpMediaAttachment[] = [];
  if (!text) return out;

  FILE_URI_IMAGE_RE.lastIndex = 0;
  for (const match of text.matchAll(FILE_URI_IMAGE_RE)) {
    if (!match[0]) continue;
    const att = buildImageAttachmentFromString(match[0]);
    if (att) appendUniqueAttachments(out, [att]);
  }

  QUOTED_ABS_IMAGE_RE.lastIndex = 0;
  for (const match of text.matchAll(QUOTED_ABS_IMAGE_RE)) {
    if (!match[1]) continue;
    const att = buildImageAttachmentFromString(match[1]);
    if (att) appendUniqueAttachments(out, [att]);
  }

  UNQUOTED_ABS_IMAGE_RE.lastIndex = 0;
  for (const match of text.matchAll(UNQUOTED_ABS_IMAGE_RE)) {
    if (!match[1]) continue;
    const att = buildImageAttachmentFromString(match[1]);
    if (att) appendUniqueAttachments(out, [att]);
  }

  return out;
}

function extractImageFromValue(
  value: unknown,
  out: AcpMediaAttachment[],
  options: { allowHttp: boolean },
  depth: number,
): void {
  if (depth > 3 || value === null || value === undefined) return;
  if (typeof value === "string") {
    const att = buildImageAttachmentFromString(value, { allowHttp: options.allowHttp });
    if (att) appendUniqueAttachments(out, [att]);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      extractImageFromValue(item, out, options, depth + 1);
    }
    return;
  }
  if (!isRecord(value)) return;

  const explicitMime = nonEmptyStr(value.mimeType) ?? nonEmptyStr(value.mime_type);
  const name = nonEmptyStr(value.name) ?? nonEmptyStr(value.title);
  const data = nonEmptyStr(value.data);
  if (
    data &&
    (value.type === "image" ||
      options.allowHttp ||
      (explicitMime?.toLowerCase().startsWith("image/") ?? false))
  ) {
    const mimeType =
      explicitMime && explicitMime.toLowerCase().startsWith("image/")
        ? explicitMime
        : inferImageMimeFromBase64(data);
    const uri = data.startsWith("data:") ? data : `data:${mimeType};base64,${data}`;
    appendUniqueAttachments(out, [
      {
        kind: "image",
        uri,
        mimeType,
        name: name ?? fileNameFromUriOrPath(uri, mimeType),
        sizeBytes: Math.floor((data.length * 3) / 4),
      },
    ]);
    return;
  }

  for (const key of ["uri", "savedPath", "saved_path", "outputPath", "output_path", "imagePath", "image_path", "filePath", "file_path", "url", "path"] as const) {
    const raw = nonEmptyStr(value[key]);
    if (!raw) continue;
    const allowHttp = options.allowHttp || key === "url" && Boolean(explicitMime?.startsWith("image/"));
    const att = buildImageAttachmentFromString(raw, {
      allowHttp,
      ...(name ? { name } : {}),
    });
    if (att) {
      appendUniqueAttachments(out, [att]);
      return;
    }
  }
}

export function extractImageAttachmentsFromRawOutput(
  rawOutput: unknown,
  options: {
    toolTitle?: string;
    toolKind?: string;
    allowTextScan?: boolean;
    extractContentBlock?: (
      item: Record<string, unknown>,
      textParts: string[],
      attachments: AcpMediaAttachment[],
    ) => void;
  } = {},
): AcpMediaAttachment[] {
  const out: AcpMediaAttachment[] = [];
  if (rawOutput === null || rawOutput === undefined) return out;

  const isImgTool =
    Boolean(options.allowTextScan) ||
    isImageGenerationToolTitle(options.toolTitle, options.toolKind) ||
    isImageDisplayToolTitle(options.toolTitle, options.toolKind);

  if (typeof rawOutput === "string") {
    const trimmed = rawOutput.trim();
    if (!trimmed) return out;
    if (trimmed.startsWith("data:image/")) {
      const att = buildImageAttachmentFromString(trimmed);
      if (att) appendUniqueAttachments(out, [att]);
      return out;
    }
    if (isImgTool || IMAGE_SAVED_HINT_RE.test(trimmed)) {
      appendUniqueAttachments(out, extractImageAttachmentsFromText(trimmed));
    }
    return out;
  }

  if (!isRecord(rawOutput)) return out;

  if (Array.isArray(rawOutput.content) && options.extractContentBlock) {
    const blockAttachments: AcpMediaAttachment[] = [];
    for (const item of rawOutput.content) {
      if (!isRecord(item)) continue;
      options.extractContentBlock(item, [], blockAttachments);
    }
    appendUniqueAttachments(
      out,
      blockAttachments.filter((att) => att.kind === "image"),
    );
  }

  for (const key of CANDIDATE_PATH_KEYS) {
    if (rawOutput[key] === undefined) continue;
    extractImageFromValue(
      rawOutput[key],
      out,
      { allowHttp: EXPLICIT_IMAGE_KEYS.has(key) },
      0,
    );
  }

  for (const nestedKey of ["result", "structuredContent", "structured_content"] as const) {
    const nested = rawOutput[nestedKey];
    if (isRecord(nested)) {
      appendUniqueAttachments(
        out,
        extractImageAttachmentsFromRawOutput(nested, {
          ...options,
          allowTextScan: isImgTool,
        }),
      );
    }
  }

  return out;
}
