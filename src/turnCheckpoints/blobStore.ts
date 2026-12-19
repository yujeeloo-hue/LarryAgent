import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzip, gzip } from "node:zlib";
import { promisify } from "node:util";

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

export const TURN_CHECKPOINTS_DIRNAME = "turn-checkpoints";
export const MAX_CHECKPOINT_SNAPSHOT_BYTES = 10 * 1024 * 1024;
const SHA256_RE = /^[0-9a-f]{64}$/;

export function turnCheckpointBlobRoot(appDataRoot: string): string {
  return join(appDataRoot, TURN_CHECKPOINTS_DIRNAME);
}

export function sha256Hex(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

export function isValidBlobHash(hash: string): boolean {
  return SHA256_RE.test(hash);
}

export function blobFilePath(blobRoot: string, hash: string): string {
  if (!isValidBlobHash(hash)) {
    throw new Error(`Invalid checkpoint blob hash: ${hash}`);
  }
  return join(blobRoot, `${hash}.gz`);
}

export function hasCheckpointBlob(blobRoot: string, hash: string | null): boolean {
  if (!hash || !isValidBlobHash(hash)) return false;
  return existsSync(blobFilePath(blobRoot, hash));
}

export async function writeCheckpointBlob(
  blobRoot: string,
  buffer: Buffer,
  knownHash?: string,
): Promise<string> {
  const hash = knownHash ?? sha256Hex(buffer);
  const target = blobFilePath(blobRoot, hash);
  if (existsSync(target)) return hash;
  await mkdir(blobRoot, { recursive: true });
  if (existsSync(target)) return hash;
  const compressed = await gzipAsync(buffer, { level: 3 });
  const tmp = join(blobRoot, `${hash}.${randomUUID()}.tmp`);
  try {
    await writeFile(tmp, compressed);
    await rename(tmp, target);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    if (!existsSync(target)) throw err;
  }
  return hash;
}

export async function readCheckpointBlob(
  blobRoot: string,
  hash: string | null,
): Promise<Buffer | null> {
  if (!hash || !isValidBlobHash(hash)) return null;
  try {
    const compressed = await readFile(blobFilePath(blobRoot, hash));
    return await gunzipAsync(compressed);
  } catch (err) {
    const code =
      err && typeof err === "object" && "code" in err
        ? String((err as { code: unknown }).code)
        : "";
    if (code === "ENOENT") return null;
    throw err;
  }
}

export function isBinaryBuffer(buffer: Buffer | null): boolean {
  if (!buffer || buffer.byteLength === 0) return false;
  const sampleLen = Math.min(buffer.byteLength, 8192);
  for (let i = 0; i < sampleLen; i += 1) {
    if (buffer[i] === 0) return true;
  }
  return false;
}
