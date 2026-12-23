import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SHORT_ID_ALPHABET,
  SHORT_ID_LENGTH,
  SHORT_ID_MAX_LENGTH,
  disambiguateShortIds,
  normalizeShortIdInput,
  shortIdFor,
  shortIdForLength,
} from "./shortId.js";

describe("network short id", () => {
  it("derives a stable 5 char crockford base32 id", () => {
    const id = shortIdFor("7d1f3c4a-2b3e-4f00-9a11-aa22bb33cc44");
    assert.equal(id.length, SHORT_ID_LENGTH);
    assert.equal(id, shortIdFor("7d1f3c4a-2b3e-4f00-9a11-aa22bb33cc44"));
    for (const ch of id) assert.ok(SHORT_ID_ALPHABET.includes(ch), `unexpected char ${ch}`);
    for (const excluded of ["I", "L", "O", "U"]) assert.ok(!id.includes(excluded));
  });

  it("keeps different device ids apart and rejects out of range lengths", () => {
    const ids = new Set(Array.from({ length: 200 }, (_, i) => shortIdFor(`device-${i}`)));
    assert.ok(ids.size > 190, `expected mostly unique ids, got ${ids.size}`);
    assert.throws(() => shortIdForLength("device-0", SHORT_ID_LENGTH - 1), RangeError);
    assert.throws(() => shortIdForLength("device-0", SHORT_ID_MAX_LENGTH + 1), RangeError);
    assert.equal(shortIdForLength("device-0", 7).length, 7);
  });

  it("normalizes typed input and matches the alphabet", () => {
    assert.equal(normalizeShortIdInput(" k7m2q "), "K7M2Q");
    assert.equal(normalizeShortIdInput("k7m2q"), "K7M2Q");
    assert.equal(normalizeShortIdInput("KI"), "");
    assert.equal(normalizeShortIdInput("K7M2QX"), "K7M2QX");
    assert.equal(normalizeShortIdInput("K7M2QX9"), "K7M2QX9");
    assert.equal(normalizeShortIdInput("K7M2Q-2"), "K7M2Q-2");
    assert.equal(normalizeShortIdInput("K7M2QXYZ"), "");
    assert.equal(normalizeShortIdInput(""), "");
  });

  it("extends colliding ids deterministically inside a group", () => {
    const seen = new Map<string, string>();
    let collision: [string, string] | undefined;
    for (let i = 0; i < 200_000 && !collision; i += 1) {
      const deviceId = `collision-probe-${i}`;
      const short = shortIdFor(deviceId);
      const previous = seen.get(short);
      if (previous) collision = [previous, deviceId];
      else seen.set(short, deviceId);
    }
    assert.ok(collision, "expected a 5 char collision within 200k probes");
    const [first, second] = collision!;
    const resolved = disambiguateShortIds([first, second]);
    const firstId = resolved.get(first)!;
    const secondId = resolved.get(second)!;
    assert.ok(firstId.length > SHORT_ID_LENGTH);
    assert.ok(secondId.length > SHORT_ID_LENGTH);
    assert.equal(firstId.length, secondId.length);
    assert.notEqual(firstId, secondId);
    assert.ok(firstId.startsWith(shortIdFor(first)));
    assert.deepEqual(disambiguateShortIds([first, second]).get(first), firstId);
    assert.deepEqual(disambiguateShortIds([second, first]).get(first), firstId);
  });
});
