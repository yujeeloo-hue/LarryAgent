import teamChatAvatar from "../../assets/coco/team-chat-avatar.svg?raw";
import manLight from "../../assets/coco/profile/man-light.webp";
import manMedium from "../../assets/coco/profile/man-medium.webp";
import manDeep from "../../assets/coco/profile/man-deep.webp";
import womanLight from "../../assets/coco/profile/woman-light.webp";
import womanMedium from "../../assets/coco/profile/woman-medium.webp";
import womanDeep from "../../assets/coco/profile/woman-deep.webp";
import firefighter from "../../assets/coco/profile/firefighter.webp";
import einstein from "../../assets/coco/profile/einstein.webp";
import luXun from "../../assets/coco/profile/lu-xun.webp";
import surgeon from "../../assets/coco/profile/surgeon.webp";
import politician from "../../assets/coco/profile/politician.webp";
import miner from "../../assets/coco/profile/miner.webp";
import soldier from "../../assets/coco/profile/soldier.webp";
import frankenstein from "../../assets/coco/profile/frankenstein.webp";
import protectiveSuit from "../../assets/coco/profile/protective-suit.webp";
import type { CocoAvatarPresetId, CocoProfileAvatar } from "../../../../coco/profile.js";
import { normalizeCocoAvatarPresetId } from "../../../../coco/profile.js";
import type { PeerAvatar } from "../../../../network/types.js";
import { COCO_CAPTAIN_NAME } from "../../../../coco/teammates.js";
import { localFileMediaUrl } from "../../ui/localFileUrl.js";
import { renderAvatarElement } from "./avatarElement.js";
import { el } from "./dom.js";

export const COCO_PROFILE_PORTRAITS: Record<CocoAvatarPresetId, string> = {
  "man-light": manLight,
  "man-medium": manMedium,
  "man-deep": manDeep,
  "woman-light": womanLight,
  "woman-medium": womanMedium,
  "woman-deep": womanDeep,
  firefighter,
  einstein,
  "lu-xun": luXun,
  surgeon,
  politician,
  miner,
  soldier,
  frankenstein,
  "protective-suit": protectiveSuit,
};

export function cocoAvatarKey(avatar?: CocoProfileAvatar): string {
  return !avatar ? "" : "presetId" in avatar ? avatar.presetId : avatar.custom.hash;
}

export function peerAvatarKey(avatar?: PeerAvatar): string {
  return !avatar ? "" : "presetId" in avatar ? `preset:${avatar.presetId}` : `data:${avatar.dataUrl}`;
}

export function peerAvatarSrc(avatar?: PeerAvatar): string | undefined {
  if (!avatar) return undefined;
  if ("presetId" in avatar) {
    const presetId = normalizeCocoAvatarPresetId(avatar.presetId);
    return presetId ? COCO_PROFILE_PORTRAITS[presetId] : undefined;
  }
  return /^data:image\/webp;base64,[A-Za-z0-9+/=]+$/.test(avatar.dataUrl) ? avatar.dataUrl : undefined;
}

export function renderCocoAvatar(
  className: string,
  avatar?: CocoProfileAvatar,
  previewSrc?: string,
  name: string = COCO_CAPTAIN_NAME,
): HTMLElement {
  const src = previewSrc ?? (avatar && ("presetId" in avatar
    ? COCO_PROFILE_PORTRAITS[avatar.presetId]
    : avatar.custom.path && localFileMediaUrl(avatar.custom.path)));
  if (src) return renderAvatarElement(name, className, src);
  const node = el("span", className);
  node.setAttribute("aria-hidden", "true");
  node.innerHTML = teamChatAvatar;
  return node;
}
