import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type {
  HookConfigSource,
  HooksFileConfig,
  HookTrustState,
} from "./types.js";

const HOOKS_TRUST_FILENAME = "hooks-trust.json";
const HOOKS_TRUST_VERSION = 1;

export type HookTrustRecord = {
  workspacePath: string;
  filePath: string;
  source: Exclude<HookConfigSource, "user">;
  sha256: string;
  trustedAt: number;
};

type HookTrustStoreFile = {
  version: number;
  records: HookTrustRecord[];
};

function normalizePathKey(value: string): string {
  const resolved = resolve(value);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function hooksTrustStorePath(appDataRoot: string): string {
  return join(appDataRoot, HOOKS_TRUST_FILENAME);
}

export function computeHooksConfigHash(config: HooksFileConfig): string {
  const canonical = JSON.stringify({
    disableAllHooks: config.disableAllHooks === true,
    hooks: config.hooks,
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

function parseTrustStore(raw: unknown): HookTrustStoreFile {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { version: HOOKS_TRUST_VERSION, records: [] };
  }
  const obj = raw as Record<string, unknown>;
  const list = Array.isArray(obj.records) ? obj.records : [];
  const records: HookTrustRecord[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (
      typeof rec.workspacePath !== "string" ||
      typeof rec.filePath !== "string" ||
      typeof rec.sha256 !== "string" ||
      !rec.workspacePath.trim() ||
      !rec.filePath.trim() ||
      !rec.sha256.trim()
    ) {
      continue;
    }
    const source =
      rec.source === "project" ||
      rec.source === "claude_project" ||
      rec.source === "claude_local"
        ? rec.source
        : null;
    if (!source) continue;
    records.push({
      workspacePath: rec.workspacePath,
      filePath: rec.filePath,
      source,
      sha256: rec.sha256,
      trustedAt:
        typeof rec.trustedAt === "number" && Number.isFinite(rec.trustedAt)
          ? Math.floor(rec.trustedAt)
          : 0,
    });
  }
  return { version: HOOKS_TRUST_VERSION, records };
}

export async function readHookTrustRecords(
  appDataRoot: string,
): Promise<HookTrustRecord[]> {
  try {
    const raw = await readFile(hooksTrustStorePath(appDataRoot), "utf8");
    return parseTrustStore(JSON.parse(raw) as unknown).records;
  } catch {
    return [];
  }
}

async function writeHookTrustRecords(
  appDataRoot: string,
  records: HookTrustRecord[],
): Promise<void> {
  await mkdir(appDataRoot, { recursive: true });
  const target = hooksTrustStorePath(appDataRoot);
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  const payload: HookTrustStoreFile = {
    version: HOOKS_TRUST_VERSION,
    records,
  };
  await writeFile(temp, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  await rename(temp, target);
}

export function evaluateProjectTrustState(input: {
  records: readonly HookTrustRecord[];
  workspacePath: string;
  filePath: string;
  sha256: string;
  handlerCount: number;
}): HookTrustState {
  if (input.handlerCount === 0) return "implicit";
  const wsKey = normalizePathKey(input.workspacePath);
  const fileKey = normalizePathKey(input.filePath);
  const match = input.records.find(
    (rec) =>
      normalizePathKey(rec.workspacePath) === wsKey &&
      normalizePathKey(rec.filePath) === fileKey,
  );
  if (!match) return "untrusted";
  return match.sha256 === input.sha256 ? "trusted" : "changed";
}

export async function trustProjectHookFile(input: {
  appDataRoot: string;
  workspacePath: string;
  filePath: string;
  source: Exclude<HookConfigSource, "user">;
  sha256: string;
}): Promise<void> {
  const existing = await readHookTrustRecords(input.appDataRoot);
  const wsKey = normalizePathKey(input.workspacePath);
  const fileKey = normalizePathKey(input.filePath);
  const filtered = existing.filter(
    (rec) =>
      !(
        normalizePathKey(rec.workspacePath) === wsKey &&
        normalizePathKey(rec.filePath) === fileKey
      ),
  );
  filtered.push({
    workspacePath: resolve(input.workspacePath),
    filePath: resolve(input.filePath),
    source: input.source,
    sha256: input.sha256,
    trustedAt: Date.now(),
  });
  await writeHookTrustRecords(input.appDataRoot, filtered);
}

export async function revokeProjectHookFile(input: {
  appDataRoot: string;
  workspacePath: string;
  filePath: string;
}): Promise<void> {
  const existing = await readHookTrustRecords(input.appDataRoot);
  const wsKey = normalizePathKey(input.workspacePath);
  const fileKey = normalizePathKey(input.filePath);
  const filtered = existing.filter(
    (rec) =>
      !(
        normalizePathKey(rec.workspacePath) === wsKey &&
        normalizePathKey(rec.filePath) === fileKey
      ),
  );
  await writeHookTrustRecords(input.appDataRoot, filtered);
}
