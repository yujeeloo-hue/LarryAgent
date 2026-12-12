import type { CocoTeammateAvatar } from "./types.js";
import { COCO_CAPTAIN_NAME, TEAMMATE_NAME_MAX_LEN } from "./teammates.js";

export const COCO_AVATAR_PRESET_LABELS = {
  "man-light": "Boy · Light skin",
  "man-medium": "Boy · Medium skin",
  "man-deep": "Boy · Deep skin",
  "woman-light": "Girl · Light skin",
  "woman-medium": "Girl · Medium skin",
  "woman-deep": "Girl · Deep skin",
  firefighter: "Firefighter",
  einstein: "Einstein",
  "lu-xun": "Lu Xun",
  surgeon: "Surgeon",
  politician: "Barrister",
  miner: "Miner",
  soldier: "Soldier",
  frankenstein: "Frankenstein’s Monster",
  "protective-suit": "Protective Suit",
} as const;
export type CocoAvatarPresetId = keyof typeof COCO_AVATAR_PRESET_LABELS;
export const COCO_AVATAR_PRESET_IDS: readonly CocoAvatarPresetId[] =
  Object.keys(COCO_AVATAR_PRESET_LABELS) as CocoAvatarPresetId[];

export type CocoProfileAvatar = { presetId: CocoAvatarPresetId } | { custom: CocoTeammateAvatar };
export type CocoProfileAvatarEdit = { presetId: CocoAvatarPresetId | null } | { dataUrl: string };

export const COCO_AGENT_PROMPT_MAX_LEN = 32_000;
export const COCO_NAME_META_KEY = "cocoProfileName";
export const COCO_NAME_MAX_LEN = TEAMMATE_NAME_MAX_LEN;

export type CocoProfile = {
  avatar?: CocoProfileAvatar | undefined;
  name: string;
  agent: string;
  defaultAgent: string;
  memory: string;
};

export type CocoProfileDocumentEdit = { content: string; previous: string };
export type CocoProfileSaveInput = {
  avatar?: CocoProfileAvatarEdit;
  name?: string;
  agent?: CocoProfileDocumentEdit;
  memory?: CocoProfileDocumentEdit;
};

export function normalizeCocoAvatarPresetId(value: unknown): CocoAvatarPresetId | undefined {
  if (value === "hawking") return "lu-xun";
  if (value === "artist") return "protective-suit";
  return typeof value === "string" && Object.hasOwn(COCO_AVATAR_PRESET_LABELS, value)
    ? value as CocoAvatarPresetId
    : undefined;
}

export function normalizeCocoName(raw: unknown): string {
  const value = typeof raw === "string" ? raw.trim() : "";
  return value && value.length <= COCO_NAME_MAX_LEN ? value : COCO_CAPTAIN_NAME;
}

export function validateCocoName(raw: unknown, teammateNames: readonly string[]): string {
  const name = typeof raw === "string" ? raw.trim() : "";
  if (!name) throw new Error("Enter a name for CoCo");
  if (name.length > COCO_NAME_MAX_LEN) {
    throw new Error(`Enter a CoCo name of 1–${COCO_NAME_MAX_LEN} characters`);
  }
  if (teammateNames.some(existing => existing.trim().toLowerCase() === name.toLowerCase())) {
    throw new Error("A teammate already uses this name");
  }
  return name;
}
