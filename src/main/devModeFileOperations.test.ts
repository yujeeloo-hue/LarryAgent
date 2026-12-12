import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { listDevModeFileExtensions, mutateDevModeFiles, regenerateDevModeProjectFiles, unrealClassParents } from "./devModeFileOperations.js";
import type { UnrealClassParent } from "../shared/devModeFiles.js";

const parent: UnrealClassParent = { name: "UObject", module: "CoreUObject", source: "engine", include: "UObject/Object.h" };

async function fixture(t: { after: (cleanup: () => Promise<void>) => void }) {
  const root = await mkdtemp(join(tmpdir(), "devmode-files-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, "Game");
  const module = join(project, "Source", "Game");
  const directory = join(module, "Private");
  await mkdir(directory, { recursive: true });
  await writeFile(join(project, "Game.uproject"), "{}");
  await writeFile(join(module, "Game.Build.cs"), 'PublicDependencyModuleNames.AddRange(new[] { "Core", "CoreUObject" });');
  return { root, project, directory };
}

test("text files are created, renamed without changing their bytes, and protected against name collisions", async t => {
  const { root, directory } = await fixture(t);
  const roots = [root];
  const sync = async () => { assert.fail("plain text does not trigger generation"); };
  const oldPath = join(directory, "Notes.txt");
  const renamed = join(directory, "Playtest.txt");
  assert.deepEqual(await mutateDevModeFiles(root, { kind: "file", directory, name: "Notes.txt" }, roots, sync), { ok: true, paths: [oldPath] });
  await writeFile(oldPath, "Some notes\r\n");
  await writeFile(renamed, "Existing");
  assert.equal((await mutateDevModeFiles(root, { kind: "rename", path: oldPath, name: "Playtest.txt" }, roots, sync)).ok, false);
  assert.equal(await readFile(renamed, "utf8"), "Existing");
  await rm(renamed);
  assert.deepEqual(await mutateDevModeFiles(root, { kind: "rename", path: oldPath, name: "Playtest.txt" }, roots, sync), { ok: true, paths: [renamed] });
  assert.equal(await readFile(renamed, "utf8"), "Some notes\r\n");
  await assert.rejects(stat(oldPath), { code: "ENOENT" });
  assert.deepEqual(await mutateDevModeFiles(root, { kind: "rename", path: renamed, name: "playtest.txt" }, roots, sync),
    { ok: true, paths: [join(directory, "playtest.txt")] });
});

test("Unreal C++ creation updates the owning project after both source files exist", async t => {
  const { root, project, directory } = await fixture(t);
  await writeFile(join(root, "Other.uproject"), "{}");
  const h = join(directory, "Loot.h");
  const cpp = join(directory, "Loot.cpp");
  const calls: string[] = [];
  const sync = async (hit: { uproject: string }, workspace: string) => {
    assert.equal(workspace, root);
    calls.push(hit.uproject);
    assert.match(await readFile(h, "utf8"), /class GAME_API ULoot : public UObject/);
    assert.equal(await readFile(cpp, "utf8"), '#include "Loot.h"\n');
  };
  assert.deepEqual(await mutateDevModeFiles(root, { kind: "unreal-class", directory, name: "Loot", parent }, [root], sync), {
    ok: true, paths: [h, cpp],
  });
  await mutateDevModeFiles(root, { kind: "file", directory, name: "Extra.cpp" }, [root], async (hit, workspace) => {
    await stat(join(directory, "Extra.cpp"));
    await sync(hit, workspace);
  });
  assert.deepEqual(calls, [join(project, "Game.uproject"), join(project, "Game.uproject")]);
});

test("a conflict in the second Unreal file rolls back the first, including concurrent creation", async t => {
  const { root, directory } = await fixture(t);
  const existing = join(directory, "Loot.cpp");
  await writeFile(existing, "Existing source");
  const request = { kind: "unreal-class", directory, name: "Loot", parent };
  const sync = async () => { assert.fail("a conflicting pair does not trigger generation"); };
  assert.equal((await mutateDevModeFiles(root, request, [root], sync)).ok, false);
  await assert.rejects(stat(join(directory, "Loot.h")), { code: "ENOENT" });
  assert.equal(await readFile(existing, "utf8"), "Existing source");
  await rm(existing);
  let calls = 0;
  const outcomes = await Promise.all([1, 2].map(() => mutateDevModeFiles(root, request, [root], async () => { calls++; })));
  assert.equal(outcomes.filter(result => result.ok).length, 1);
  assert.equal(calls, 1);
});

test("failed project generation leaves the authored source intact and reports a separate error", async t => {
  const { root, project, directory } = await fixture(t);
  const path = join(directory, "Extra.cpp");
  const result = await mutateDevModeFiles(root, { kind: "file", directory, name: "Extra.cpp" }, [root], async () => {
    throw new Error("UBT failure");
  });
  assert.deepEqual(result, { ok: true, paths: [path], projectFilesError: "UBT failure" });
  assert.equal(await readFile(path, "utf8"), "");
  let regenerated = false;
  assert.equal(await regenerateDevModeProjectFiles(root, directory, [root], async hit => {
    assert.equal(hit.uproject, join(project, "Game.uproject"));
    await stat(path);
    regenerated = true;
  }), null);
  assert(regenerated);
  assert.equal((await mutateDevModeFiles(root, { kind: "file", directory: project, name: "OutsideModule.cpp" }, [root], async () => {})).ok, false);
  await assert.rejects(stat(join(project, "OutsideModule.cpp")), { code: "ENOENT" });
});

test("parent discovery excludes final and non-reflected project types", async t => {
  const { root, project, directory } = await fixture(t);
  await mkdir(join(project, "Engine", "Source"), { recursive: true });
  await writeFile(join(directory, "Bases.h"), `
    UCLASS(meta=(DisplayName="Good"))
    class UGood : public UObject { GENERATED_BODY() };
    UCLASS()
    class UFinal final : public UObject { GENERATED_BODY() };
    // UCLASS()
    class UComment : public UObject {};
  `);
  const parents = await unrealClassParents(root, directory, [root]);
  assert.equal(parents.ok, true);
  if (!parents.ok) return;
  assert.deepEqual(parents.parents.filter(item => item.source === "project"), [
    { name: "UGood", module: "Game", source: "project", include: "Bases.h" },
  ]);
});

test("workspace guards prevent writes via traversal, symlinks, or another registered project", async t => {
  const { root, directory } = await fixture(t);
  const other = await mkdtemp(join(tmpdir(), "devmode-outside-"));
  t.after(() => rm(other, { recursive: true, force: true }));
  await symlink(other, join(root, "escape"), process.platform === "win32" ? "junction" : "dir");
  const sync = async () => {};
  for (const [dir, name] of [[directory, "../outside.txt"], [join(root, "escape"), "outside.txt"], [other, "outside.txt"]] as const) {
    assert.equal((await mutateDevModeFiles(root, { kind: "file", directory: dir, name }, [root, other], sync)).ok, false);
  }
  await assert.rejects(stat(join(other, "outside.txt")), { code: "ENOENT" });
});


test("file type suggestions follow the nearest project inside a mixed workspace", async t => {
  const { root, project, directory } = await fixture(t);
  const frontend = join(project, "Tools", "Frontend");
  const frontendSrc = join(frontend, "src");
  await mkdir(frontendSrc, { recursive: true });
  await writeFile(join(frontend, "package.json"), "{}");
  await writeFile(join(directory, "Existing.ts"), "");
  const unreal = await listDevModeFileExtensions(root, directory, [root]);
  assert.deepEqual(unreal.slice(0, 4), [".h", ".cpp", ".lua", ".cs"]);
  assert(unreal.includes(".md"));
  const web = await listDevModeFileExtensions(root, frontendSrc, [root]);
  assert.deepEqual(web.slice(0, 4), [".html", ".css", ".js", ".ts"]);
  assert(!web.includes(".cpp"));
});

test("file type suggestions also work without a manifest or known project type", async t => {
  const { root } = await fixture(t);
  const docs = join(root, "Docs");
  const staticPages = join(root, "Pages");
  await mkdir(docs);
  await mkdir(staticPages);
  await writeFile(join(staticPages, "about.html"), "");
  assert.deepEqual((await listDevModeFileExtensions(root, staticPages, [root])).slice(0, 4), [".html", ".css", ".js", ".ts"]);
  assert.deepEqual((await listDevModeFileExtensions(root, docs, [root])).slice(0, 2), [".txt", ".md"]);
  await assert.rejects(listDevModeFileExtensions(root, docs, []), /outside the selected workspace/);
});
