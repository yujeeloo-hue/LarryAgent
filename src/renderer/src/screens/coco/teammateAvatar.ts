import type { CocoTeammate } from "../../../../coco/types.js";
import { TEAMMATE_AVATAR_SIZE } from "../../../../coco/teammates.js";
import { localFileMediaUrl } from "../../ui/localFileUrl.js";
import { renderAvatarElement } from "./avatarElement.js";
import { builtInAvatarSrc } from "./builtInAvatars.js";
import { el } from "./dom.js";

export { renderAvatarElement } from "./avatarElement.js";

export function teammateAvatarUrl(
  member?: Pick<CocoTeammate, "avatar" | "presetAvatarId">,
): string | undefined {
  if (!member) return undefined;
  if (member.avatar?.path) return localFileMediaUrl(member.avatar.path);
  return builtInAvatarSrc(member.presetAvatarId);
}

export function renderTeammateAvatar(
  member: Pick<CocoTeammate, "name" | "avatar" | "presetAvatarId">,
  className: string,
): HTMLElement {
  return renderAvatarElement(member.name, className, teammateAvatarUrl(member), {
    builtIn: !member.avatar?.path && Boolean(member.presetAvatarId),
  });
}

export async function encodeAvatarWebpThumbnail(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = el("canvas");
    canvas.width = TEAMMATE_AVATAR_SIZE;
    canvas.height = TEAMMATE_AVATAR_SIZE;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Image preview unavailable");
    const size = Math.min(bitmap.width, bitmap.height);
    const sx = (bitmap.width - size) / 2;
    const sy = (bitmap.height - size) / 2;
    ctx.drawImage(bitmap, sx, sy, size, size, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/webp", 0.85);
    if (!dataUrl.startsWith("data:image/webp;base64,")) {
      throw new Error("WebP encoding is not supported in this environment");
    }
    return dataUrl;
  } finally {
    bitmap.close();
  }
}
