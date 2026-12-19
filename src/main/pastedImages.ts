import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import type { AttachmentDraft } from "../agent/ipcTypes.js";
import { loadNativeImage } from "../host/nativeImage.js";

export const PASTED_IMAGES_DIR_NAME = "pasted-images";
export const PASTED_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

const GENERIC_CLIPBOARD_NAMES = new Set([
  "",
  "blob",
  "image",
  "image.png",
  "image.jpg",
  "image.jpeg",
  "image.gif",
  "image.webp",
  "image.bmp",
  "pasted-image",
  "pasted-image.png",
]);

type ImageFormat = {
  ext: ".png" | ".jpg" | ".gif" | ".webp";
  mimeType: string;
};

function formatFromMime(mimeType: string | undefined): ImageFormat | null {
  const mime = (mimeType ?? "").trim().toLowerCase().split(";")[0]?.trim() ?? "";
  switch (mime) {
    case "image/png":
      return { ext: ".png", mimeType: "image/png" };
    case "image/jpeg":
    case "image/jpg":
      return { ext: ".jpg", mimeType: "image/jpeg" };
    case "image/gif":
      return { ext: ".gif", mimeType: "image/gif" };
    case "image/webp":
      return { ext: ".webp", mimeType: "image/webp" };
    default:
      return null;
  }
}

function formatFromBytes(bytes: Uint8Array): ImageFormat | null {
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { ext: ".png", mimeType: "image/png" };
  }
  if (
    bytes.byteLength >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return { ext: ".jpg", mimeType: "image/jpeg" };
  }
  if (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return { ext: ".gif", mimeType: "image/gif" };
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { ext: ".webp", mimeType: "image/webp" };
  }
  return null;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatTimestamp(now: Date): string {
  return (
    `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}` +
    `-${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`
  );
}

function sanitizeStem(rawName: string | undefined): string | null {
  const base = basename((rawName ?? "").trim());
  const lower = base.toLowerCase();
  if (GENERIC_CLIPBOARD_NAMES.has(lower)) return null;
  const stem = extname(base) ? base.slice(0, -extname(base).length) : base;
  const cleaned = stem
    .replace(/[^a-zA-Z0-9._\-\u4e00-\u9fff]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || null;
}

async function defaultConvertToPng(bytes: Uint8Array): Promise<Buffer | null> {
  const nativeImage = await loadNativeImage();
  if (!nativeImage) return null;
  try {
    const img = nativeImage.createFromBuffer(Buffer.from(bytes));
    if (img.isEmpty()) return null;
    const png = img.toPNG();
    return png.byteLength > 0 ? png : null;
  } catch {
    return null;
  }
}

export function toUint8Array(raw: unknown): Uint8Array | null {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  return null;
}

export async function savePastedImageBytes(input: {
  dir: string;
  bytes: Uint8Array;
  mimeType?: string;
  name?: string;
  now?: Date;
  id?: string;
  convertToPng?: (bytes: Uint8Array) => Promise<Buffer | null>;
}): Promise<AttachmentDraft | null> {
  const { dir, bytes, mimeType, name, now = new Date(), id } = input;
  if (bytes.byteLength === 0 || bytes.byteLength > PASTED_IMAGE_MAX_BYTES) {
    return null;
  }

  let finalBytes: Uint8Array = bytes;
  let format = formatFromBytes(bytes) ?? formatFromMime(mimeType);
  if (!format) {
    const convert = input.convertToPng ?? defaultConvertToPng;
    const png = await convert(bytes);
    if (!png || png.byteLength === 0 || png.byteLength > PASTED_IMAGE_MAX_BYTES) {
      return null;
    }
    finalBytes = png;
    format = { ext: ".png", mimeType: "image/png" };
  }

  const shortId = (id ?? randomUUID()).replace(/[^a-zA-Z0-9]/g, "").slice(0, 6) || "img";
  const customStem = sanitizeStem(name);
  const fileName = customStem
    ? `${customStem}-${shortId}${format.ext}`
    : `screenshot-${formatTimestamp(now)}-${shortId}${format.ext}`;
  const filePath = join(dir, fileName);

  await mkdir(dir, { recursive: true });
  await writeFile(filePath, finalBytes);

  return {
    path: filePath,
    name: fileName,
    kind: "image",
    mimeType: format.mimeType,
    sizeBytes: finalBytes.byteLength,
  };
}
