import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findTypeScriptServer } from "../shared/tsServerLocate.js";

export const SKILL_ROUTINE_CACHE_DIR_NAME = "skill-routine-cache";
export const LEGACY_SKILL_WORKFLOW_CACHE_DIR_NAME = "skill-workflow-cache";

let configuredRoot: string | null = null;
let configuredTscLocator: (() => string | null) | null = null;

export function configureSkillRoutineCache(appDataRoot: string | null): void {
  configuredRoot = appDataRoot ? join(appDataRoot, SKILL_ROUTINE_CACHE_DIR_NAME) : null;
}

export function skillRoutineCacheDir(): string {
  return configuredRoot ?? join(tmpdir(), "jellybot-skill-routines");
}

export async function ensureSkillRoutineCacheDir(): Promise<string> {
  const dir = skillRoutineCacheDir();
  await mkdir(dir, { recursive: true });
  return dir;
}

export function configureSkillRoutineTsc(locator: (() => string | null) | null): void {
  configuredTscLocator = locator;
}

export function resolveSkillRoutineTsc(): string | null {
  if (configuredTscLocator) return configuredTscLocator();
  return findTypeScriptServer();
}
