import assert from "node:assert/strict";
import test from "node:test";
import { BUILT_IN_AVATARS, builtInAvatarSrc } from "./builtInAvatars.js";

test("built-in avatars load as module assets", () => {
  assert.equal(BUILT_IN_AVATARS.length, 20);
  for (const avatar of BUILT_IN_AVATARS) {
    assert.equal(typeof avatar.src, "string", `${avatar.id} src must be a string`);
    assert.ok(avatar.src.length > 0, `${avatar.id} src must not be empty`);
    assert.ok(avatar.src.endsWith(".webp"), `${avatar.id} src must keep the asset file name`);
    assert.equal(builtInAvatarSrc(avatar.id), avatar.src);
  }
});

test("unknown avatar ids resolve to undefined", () => {
  assert.equal(builtInAvatarSrc("not-a-duck"), undefined);
  assert.equal(builtInAvatarSrc(), undefined);
});
