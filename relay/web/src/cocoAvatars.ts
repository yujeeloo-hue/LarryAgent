import {
  COCO_AVATAR_PRESET_IDS,
  COCO_AVATAR_PRESET_LABELS,
  normalizeCocoAvatarPresetId,
  type CocoAvatarPresetId,
  type CocoProfileAvatar,
} from "../../../src/coco/profile.js";
import {
  BUILT_IN_AVATAR_IDS,
  COCO_CAPTAIN_ID,
  TEAMMATE_AVATAR_SIZE,
  isBuiltInAvatarId,
  type BuiltInAvatarId,
} from "../../../src/coco/teammates.js";
import { sanitizePeerAvatar, type PeerAvatar } from "../../../src/network/types.js";
import { el } from "./render.js";
import teamChatAvatarMarkup from "../../../src/renderer/src/assets/coco/team-chat-avatar.svg?raw";

export type CocoMemberAvatar = { src: string; key: string; builtIn?: boolean };

const TEAMMATE_PRESET_LABELS: Record<BuiltInAvatarId, string> = {
  duck: "Duck",
  chick: "Chick",
  dog: "Dog",
  cat: "Cat",
  zebra: "Zebra",
  "red-panda": "Panda",
  bear: "Bear",
  goose: "Gosling",
  pig: "Pig",
  cow: "Cow",
  horse: "Horse",
  deer: "Deer",
  sheep: "Lamb",
  eagle: "Eagle",
  giraffe: "Giraffe",
  elephant: "Elephant",
  tiger: "Tiger",
  wolf: "Wolf",
  rabbit: "Rabbit",
  penguin: "Penguin",
};

export const DEFAULT_COCO_AVATAR: CocoMemberAvatar = {
  src: new URL("../../../src/renderer/src/assets/coco/team-chat-avatar.svg", import.meta.url).href,
  key: "coco:default",
};

export const COCO_PROFILE_AVATAR_PRESETS: ReadonlyArray<{
  id: CocoAvatarPresetId;
  label: string;
  src: string;
}> = COCO_AVATAR_PRESET_IDS.map((id) => ({
  id,
  label: COCO_AVATAR_PRESET_LABELS[id],
  src: new URL(`../../../src/renderer/src/assets/coco/profile/${id}.webp`, import.meta.url).href,
}));
const COCO_PROFILE_AVATAR_BY_ID = new Map(COCO_PROFILE_AVATAR_PRESETS.map(({ id, src }) => [id, { src, key: id }]));

export const TEAMMATE_AVATAR_PRESETS: ReadonlyArray<{
  id: BuiltInAvatarId;
  label: string;
  src: string;
}> = BUILT_IN_AVATAR_IDS.map((id) => ({
  id,
  label: TEAMMATE_PRESET_LABELS[id],
  src: new URL(`../../../src/renderer/src/assets/coco/avatars/${id}.webp`, import.meta.url).href,
}));

function cocoPresetAvatar(value: unknown): CocoMemberAvatar {
  const preset = normalizeCocoAvatarPresetId(value);
  return (preset ? COCO_PROFILE_AVATAR_BY_ID.get(preset) : undefined) ?? DEFAULT_COCO_AVATAR;
}

export function captainAvatar(avatar: CocoProfileAvatar | undefined, uploaded?: string): CocoMemberAvatar {
  if (avatar && "custom" in avatar && uploaded) return { src: uploaded, key: avatar.custom.hash };
  return cocoPresetAvatar(avatar && "presetId" in avatar ? avatar.presetId : undefined);
}

export function peerCocoAvatar(avatar: PeerAvatar | undefined): CocoMemberAvatar {
  const safe = sanitizePeerAvatar(avatar);
  if (safe && "dataUrl" in safe) return { src: safe.dataUrl, key: "peer:uploaded" };
  return cocoPresetAvatar(safe?.presetId);
}

export function teammateAvatar(preset: string | undefined, hash: string | undefined, uploaded?: string): CocoMemberAvatar | undefined {
  if (uploaded && hash) return { src: uploaded, key: hash };
  if (isBuiltInAvatarId(preset)) {
    return {
      src: new URL(`../../../src/renderer/src/assets/coco/avatars/${preset}.webp`, import.meta.url).href,
      key: preset,
      builtIn: true,
    };
  }
  return undefined;
}

export function renderCocoMemberAvatar(id: string, name: string, avatar?: CocoMemberAvatar): HTMLElement {
  const fallback = id === COCO_CAPTAIN_ID ? DEFAULT_COCO_AVATAR : undefined;
  const mark = el("span", { class: "coco-avatar", "aria-hidden": "true" });
  const render = (image?: CocoMemberAvatar) => {
    if (!image) {
      mark.textContent = [...name.trim()][0]?.toUpperCase() ?? "?";
      return;
    }
    const img = el("img", { alt: "", draggable: "false", class: image.builtIn ? "coco-built-in-avatar" : undefined });
    img.addEventListener("error", () => render(image === fallback ? undefined : fallback), { once: true });
    img.src = image.src;
    mark.replaceChildren(img);
  };
  render(avatar ?? fallback);
  return mark;
}

/**
 * CoCo's running state, matching the desktop client: the artwork itself turns and cycles its fill,
 * so it has to stay inline markup — an `<img>` cannot animate the rotor group inside the SVG. A
 * custom portrait cannot turn, so it keeps still and shows the client's spinner ring on its corner.
 */
export function renderCocoLiveAvatar(avatar?: CocoMemberAvatar): HTMLElement {
  const mark = el("span", { class: "coco-avatar coco-live-avatar", "aria-hidden": "true" });
  if (!avatar || avatar.src === DEFAULT_COCO_AVATAR.src) {
    mark.classList.add("is-spinning");
    const template = document.createElement("template");
    template.innerHTML = teamChatAvatarMarkup;
    mark.append(template.content.firstElementChild as SVGSVGElement);
    return mark;
  }
  mark.classList.add("is-ring");
  const img = el("img", { alt: "", draggable: "false" });
  img.src = avatar.src;
  mark.append(img);
  return mark;
}

export function renderDeviceCocoAvatar(device: { name: string; avatar?: PeerAvatar | undefined }): HTMLElement {
  return renderCocoMemberAvatar(COCO_CAPTAIN_ID, device.name, peerCocoAvatar(device.avatar));
}

export async function encodeAvatarWebpThumbnail(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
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
      throw new Error("WebP encoding is not supported in this browser");
    }
    return dataUrl;
  } finally {
    bitmap.close();
  }
}
