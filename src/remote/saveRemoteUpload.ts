import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import type { AttachmentDraft } from "../agent/ipcTypes.js";
import { buildAttachmentDrafts } from "../tools/attachmentDrafts.js";

export const REMOTE_UPLOAD_MAX_BYTES = 8 * 1024 * 1024;

const IMAGE_EXT_BY_MIME: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/svg+xml": ".svg",
};

export function normalizeRemoteUploadFileName(rawName: string, mimeType: string): string {
  const base = basename(rawName.replace(/\\/g, "/"))
    .replace(/[\u0000-\u001f/\\<>:"|?*]/g, "_")
    .replace(/[. ]+$/g, "")
    .trim();
  const normalizedMime = mimeType.trim().toLowerCase().split(";")[0]?.trim() ?? "";
  const inferredExt = IMAGE_EXT_BY_MIME[normalizedMime] ?? "";
  if (!base || base === "." || base === ".." || (base === "upload.bin" && inferredExt)) {
    return inferredExt ? `upload${inferredExt}` : "upload.bin";
  }
  if (!extname(base) && inferredExt) {
    return `${base}${inferredExt}`;
  }
  return base;
}

export async function saveRemoteUploadFile(input: {
  dir: string;
  name: string;
  mimeType: string;
  contentBase64: string;
}): Promise<AttachmentDraft | null> {
  try {
    await mkdir(input.dir, { recursive: true });
    const safeBase = normalizeRemoteUploadFileName(input.name, input.mimeType);
    const filePath = join(
      input.dir,
      `${Date.now()}-${randomUUID().slice(0, 8)}-${safeBase}`,
    );
    const bytes = Buffer.from(input.contentBase64, "base64");
    if (bytes.byteLength === 0 || bytes.byteLength > REMOTE_UPLOAD_MAX_BYTES) {
      return null;
    }
    await writeFile(filePath, bytes);
    const drafts = await buildAttachmentDrafts([filePath]);
    return drafts[0] ?? null;
  } catch {
    return null;
  }
}
