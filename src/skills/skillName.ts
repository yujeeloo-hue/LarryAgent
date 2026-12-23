import {
  SKILL_DESCRIPTION_MAX,
  SKILL_NAME_MAX,
} from "./parseSkillMd.js";

const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isValidSkillName(name: string): boolean {
  const trimmed = name.trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= SKILL_NAME_MAX &&
    SKILL_NAME_RE.test(trimmed)
  );
}

export function normalizeSkillName(raw: string): string {
  return raw.trim().toLowerCase();
}

export function clampSkillDescription(raw: string): string {
  return raw.trim().slice(0, SKILL_DESCRIPTION_MAX);
}
