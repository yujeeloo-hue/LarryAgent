import { createHash } from "node:crypto";

import { SHORT_ID_ALPHABET, SHORT_ID_LENGTH, SHORT_ID_MAX_LENGTH } from "./shortIdInput.js";
export { normalizeShortIdInput, SHORT_ID_ALPHABET, SHORT_ID_LENGTH, SHORT_ID_MAX_LENGTH } from "./shortIdInput.js";

function digestBits(deviceId: string, length: number): string {
  const digest = createHash("sha256").update(deviceId, "utf8").digest();
  let out = "";
  for (let i = 0; i < length; i += 1) {
    let index = 0;
    for (let bit = 0; bit < 5; bit += 1) {
      const offset = i * 5 + bit;
      const byte = digest[offset >>> 3] ?? 0;
      index = (index << 1) | ((byte >>> (7 - (offset & 7))) & 1);
    }
    out += SHORT_ID_ALPHABET[index]!;
  }
  return out;
}

export function shortIdFor(deviceId: string): string {
  return digestBits(deviceId, SHORT_ID_LENGTH);
}

export function shortIdForLength(deviceId: string, length: number): string {
  if (!Number.isInteger(length) || length < SHORT_ID_LENGTH || length > SHORT_ID_MAX_LENGTH) {
    throw new RangeError(`short id length out of range: ${length}`);
  }
  return digestBits(deviceId, length);
}

export function disambiguateShortIds(deviceIds: readonly string[]): Map<string, string> {
  const base = new Map<string, string>();
  for (const deviceId of deviceIds) base.set(deviceId, shortIdFor(deviceId));
  const byShort = new Map<string, string[]>();
  for (const [deviceId, shortId] of base) {
    const list = byShort.get(shortId) ?? [];
    list.push(deviceId);
    byShort.set(shortId, list);
  }
  const result = new Map<string, string>(base);
  for (const [shortId, colliding] of byShort) {
    if (colliding.length < 2) continue;
    const sorted = [...colliding].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    let resolved = false;
    for (let length = SHORT_ID_LENGTH + 1; length <= SHORT_ID_MAX_LENGTH && !resolved; length += 1) {
      const extended = sorted.map(deviceId => shortIdForLength(deviceId, length));
      if (new Set(extended).size !== extended.length) continue;
      sorted.forEach((deviceId, index) => result.set(deviceId, extended[index]!));
      resolved = true;
    }
    if (!resolved) {
      sorted.forEach((deviceId, index) => result.set(deviceId, `${shortId}-${index + 1}`));
    }
  }
  return result;
}
