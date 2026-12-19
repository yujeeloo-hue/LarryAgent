import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findTypeScriptServer } from "../shared/tsServerLocate.js";

export const SKILL_WORKFLOW_CACHE_DIR_NAME = "skill-workflow-cache";

let configuredRoot: string | null = null;
let configuredTscLocator: (() => string | null) | null = null;

export function configureSkillWorkflowCache(appDataRoot: string | null): void {
  configuredRoot = appDataRoot ? join(appDataRoot, SKILL_WORKFLOW_CACHE_DIR_NAME) : null;
}

export function skillWorkflowCacheDir(): string {
  return configuredRoot ?? join(tmpdir(), "jellybot-skill-workflows");
}

export async function ensureSkillWorkflowCacheDir(): Promise<string> {
  const dir = skillWorkflowCacheDir();
  await mkdir(dir, { recursive: true });
  return dir;
}

export function configureSkillWorkflowTsc(locator: (() => string | null) | null): void {
  configuredTscLocator = locator;
}

export function resolveSkillWorkflowTsc(): string | null {
  if (configuredTscLocator) return configuredTscLocator();
  return findTypeScriptServer();
}
