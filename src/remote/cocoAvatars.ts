import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { open } from "node:fs/promises";
import type { CocoProfile, CocoProfileAvatar } from "../coco/profile.js";
import { TEAMMATE_AVATAR_MAX_BYTES } from "../coco/teammates.js";
import type { CocoSnapshot, CocoTeammateAvatar } from "../coco/types.js";
import { sanitizePeerAvatar, type PeerAvatar } from "../network/types.js";

export type RemoteCocoAvatarImages = Record<string, string>;

function withoutPath(avatar: CocoTeammateAvatar): CocoTeammateAvatar {
  const { path: _path, ...metadata } = avatar;
  return metadata;
}

export function cocoAvatarToPeerAvatar(avatar: CocoProfileAvatar | undefined): PeerAvatar | undefined {
  if (!avatar) return undefined;
  if ("presetId" in avatar) return sanitizePeerAvatar({ presetId: avatar.presetId });
  if (!avatar.custom.path) return undefined;
  try {
    const bytes = readFileSync(avatar.custom.path);
    return sanitizePeerAvatar({ dataUrl: `data:image/webp;base64,${bytes.toString("base64")}` });
  } catch {
    return undefined;
  }
}

export function remoteCocoProfile(profile: CocoProfile): CocoProfile {
  const captain = profile.avatar;
  if (captain && "custom" in captain) {
    return { ...profile, avatar: { custom: withoutPath(captain.custom) } };
  }
  return profile;
}

async function readImage(avatar: CocoTeammateAvatar): Promise<string | undefined> {
  if (!avatar.path || !/^[a-f0-9]{12}$/.test(avatar.hash)) return;
  try {
    const file = await open(avatar.path, "r");
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size < 12 || stat.size > TEAMMATE_AVATAR_MAX_BYTES) return;
      const bytes = Buffer.alloc(stat.size);
      const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
      if (bytesRead !== bytes.length || bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WEBP") return;
      if (createHash("sha256").update(bytes).digest("hex").slice(0, 12) !== avatar.hash) return;
      return `data:image/webp;base64,${bytes.toString("base64")}`;
    } finally {
      await file.close();
    }
  } catch {
    return;
  }
}

export async function remoteCocoSnapshot(
  snapshot: CocoSnapshot,
  knownAvatarHashes: unknown,
): Promise<CocoSnapshot & { avatarImages?: RemoteCocoAvatarImages }> {
  const captain = snapshot.cocoAvatar;
  const customCaptain = captain && "custom" in captain ? captain.custom : undefined;
  const avatars = new Map<string, CocoTeammateAvatar>();
  if (customCaptain) avatars.set(customCaptain.hash, customCaptain);
  for (const member of snapshot.teammates ?? []) {
    if (member.avatar?.path && !avatars.get(member.avatar.hash)?.path) avatars.set(member.avatar.hash, member.avatar);
  }
  const result = {
    ...snapshot,
    ...(customCaptain ? { cocoAvatar: { custom: withoutPath(customCaptain) } } : {}),
    ...(snapshot.teammates ? {
      teammates: snapshot.teammates.map(member => member.avatar ? { ...member, avatar: withoutPath(member.avatar) } : member),
    } : {}),
  };
  if (!Array.isArray(knownAvatarHashes)) return result;

  const known = new Set(knownAvatarHashes);
  const missing = [...avatars].filter(([hash]) => !known.has(hash));
  const images = await Promise.all(missing.map(async ([hash, avatar]) => [hash, await readImage(avatar)] as const));
  return { ...result, avatarImages: Object.fromEntries(images.filter((entry): entry is readonly [string, string] => !!entry[1])) };
}
