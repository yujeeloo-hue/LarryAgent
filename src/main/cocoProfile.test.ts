import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { CocoRepository } from "../coco/repository.js";
import { openSessionDb } from "../session/db/openDb.js";
import { configurePromptDefaults } from "../settings/promptDefaults.js";
import { createCocoMemory, ensureCocoHome, readCocoPersona } from "./cocoHome.js";
import { createCocoProfile } from "./cocoProfile.js";
import { createCocoTeammateStore } from "./cocoTeammates.js";

function fixture(t: TestContext) {
  configurePromptDefaults(join(process.cwd(), "resources", "prompts"));
  const root = mkdtempSync(join(tmpdir(), "coco-profile-test-"));
  const db = openSessionDb(root);
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  const home = ensureCocoHome(root, db);
  const repository = new CocoRepository(db);
  const memory = createCocoMemory({ home, repository, timezone: () => "UTC" });
  const avatars = createCocoTeammateStore(home);
  return {
    root,
    home,
    repository,
    memory,
    avatars,
    profile: createCocoProfile(home, repository, memory, avatars),
  };
}

function uploadedImage(name: string): string {
  const file = readFileSync(new URL(`../renderer/src/assets/coco/profile/${name}.webp`, import.meta.url));
  return `data:image/webp;base64,${file.toString("base64")}`;
}

test("profile writes CoCo's own documents and archives removed memory entries", async t => {
  const { root, home, repository, memory, avatars, profile } = fixture(t);
  await memory.update({ section: "focus", content: "- Old focus", mode: "merge" });
  const before = profile.read();
  const nextMemory = before.memory.replace("Old focus", "New focus");
  await profile.save({
    agent: { previous: before.agent, content: "# CoCo\n\nCustom instruction." },
    memory: { previous: before.memory, content: nextMemory },
    avatar: { presetId: "woman-medium" },
  });

  ensureCocoHome(root, repository.db);
  const reopened = createCocoProfile(home, repository, memory, avatars).read();
  assert.equal(reopened.agent, "# CoCo\n\nCustom instruction.");
  assert.deepEqual(reopened.avatar, { presetId: "woman-medium" });
  assert.equal(reopened.memory, nextMemory);
  assert.equal(readCocoPersona(home).agent, reopened.agent);
  assert.match(readCocoPersona(home).memory.body, /New focus/);
  assert.equal(memory.searchArchive("Old focus", 5)[0]?.reason, "replace");
});

test("a concurrent memory update prevents a stale profile save before anything is written", async t => {
  const { profile, memory } = fixture(t);
  const before = profile.read();
  const patch = {
    agent: { previous: before.agent, content: "An unsaved instruction" },
    memory: { previous: before.memory, content: before.memory.replace("## Focus", "## Focus\n\n- Old editor draft") },
    avatar: { presetId: "man-light" },
  };
  await Promise.all([
    memory.update({ section: "focus", content: "- Background update", mode: "merge" }),
    assert.rejects(profile.save(patch), /COCO_MEMORY\.md changed/),
  ]);
  assert.equal(profile.read().agent, before.agent);
  assert.equal(profile.avatar(), undefined);
  assert.match(profile.read().memory, /Background update/);
});

test("uploaded avatars survive reload and switching to a preset or default cleans up the upload", async t => {
  const { home, repository, memory, avatars, profile } = fixture(t);
  assert.equal(profile.avatar(), undefined);
  await profile.save({ avatar: { dataUrl: uploadedImage("man-light") } });
  const reopened = createCocoProfile(home, repository, memory, avatars).read();
  assert.ok(reopened.avatar && "custom" in reopened.avatar);
  const original = reopened.avatar.custom.path!;
  assert.ok(existsSync(original));

  await assert.rejects(profile.save({ avatar: { dataUrl: "not an image" } }), /WebP/);
  assert.ok(existsSync(original));
  await profile.save({ avatar: { presetId: "surgeon" } });
  assert.deepEqual(createCocoProfile(home, repository, memory, avatars).avatar(), { presetId: "surgeon" });
  assert.equal(existsSync(original), false);
  await profile.save({ avatar: { presetId: null } });
  assert.equal(profile.avatar(), undefined);
});

test("replaced presets resolve to the current avatar and legacy edits store the current ID", async t => {
  const { profile, repository } = fixture(t);
  for (const [previous, current] of [["hawking", "lu-xun"], ["artist", "protective-suit"]]) {
    repository.setMeta("cocoProfileAvatar", { presetId: previous });
    assert.deepEqual(profile.read().avatar, { presetId: current });
    await profile.save({ avatar: { presetId: previous } });
    assert.deepEqual(repository.meta("cocoProfileAvatar", null), { presetId: current });
  }
});

test("a failed profile commit restores both documents and the previous avatar", async t => {
  const { repository, memory, avatars, profile } = fixture(t);
  await profile.save({ avatar: { dataUrl: uploadedImage("man-light") } });
  await memory.update({ section: "focus", content: "- Keep my focus", mode: "merge" });
  const before = profile.read();
  const put = repository.put.bind(repository);
  t.mock.method(repository, "put", (kind: string, value: { id: string }) => {
    if (kind === "memoryArchive") throw new Error("Archive write failed");
    return put(kind, value);
  });
  await assert.rejects(profile.save({
    agent: { previous: before.agent, content: "Temporary content" },
    memory: { previous: before.memory, content: before.memory.replace("Keep my focus", "Another focus") },
    avatar: { dataUrl: uploadedImage("woman-light") },
  }), /Archive write failed/);
  assert.deepEqual(profile.read(), before);
  assert.ok(before.avatar && "custom" in before.avatar);
  assert.deepEqual(readdirSync(avatars.avatarsDir), [before.avatar.custom.fileName]);
});

test("CoCo's display name defaults to CoCo and survives a reload", async t => {
  const { home, repository, memory, avatars, profile } = fixture(t);
  assert.equal(profile.read().name, "CoCo");
  assert.equal(profile.name(), "CoCo");

  await profile.save({ name: "  Nimbus  " });
  assert.equal(profile.name(), "Nimbus");
  assert.equal(profile.read().name, "Nimbus");

  const reopened = createCocoProfile(home, repository, memory, avatars);
  assert.equal(reopened.read().name, "Nimbus");
  assert.equal(reopened.read().agent, profile.read().agent);
});

test("CoCo's name rejects blank, overlong, and teammate names", async t => {
  const { home, repository, memory, avatars } = fixture(t);
  const profile = createCocoProfile(home, repository, memory, avatars, () => ["Mina"]);
  await assert.rejects(profile.save({ name: "   " }), /Enter a name for CoCo/);
  await assert.rejects(profile.save({ name: "x".repeat(65) }), /Enter a CoCo name of 1–64 characters/);
  await assert.rejects(profile.save({ name: "mina" }), /A teammate already uses this name/);
  assert.equal(profile.read().name, "CoCo");
  await profile.save({ name: "Mina 2" });
  assert.equal(profile.read().name, "Mina 2");
});
