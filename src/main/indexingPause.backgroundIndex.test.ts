import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { searchDevModeFiles } from "./devModeFs.js";
import { indexingPause } from "./indexingPause.js";

async function workspace(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "larry-index-pause-"));
  t.after(async () => {
    indexingPause.reset();
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(join(root, "Source"), { recursive: true });
  await writeFile(join(root, "Source", "Hero.h"), "class Hero {};\n");
  await writeFile(join(root, "Source", "Hero.cpp"), "class Hero {};\n");
  return root;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("a background file index parks while the workspace builds, then finishes", async (t) => {
  const root = await workspace(t);
  indexingPause.begin(root, "build");

  let settled = false;
  const walk = searchDevModeFiles(root, "", { listAll: true, background: true }).then((result) => {
    settled = true;
    return result;
  });
  await delay(150);
  assert.equal(settled, false, "the index walk must not run during a build");

  indexingPause.end(root);
  const result = await walk;
  assert.equal(result.ok, true);
  assert.deepEqual(
    result.ok ? result.files.map((file) => file.rel).sort() : [],
    ["Source/Hero.cpp", "Source/Hero.h"],
  );
});

test("an interactive search still answers while a build holds the index back", async (t) => {
  const root = await workspace(t);
  indexingPause.begin(root, "build");

  const result = await searchDevModeFiles(root, "hero", { codeOnly: true });
  assert.equal(result.ok, true);
  assert.equal(result.ok ? result.files.length : 0, 2, "user-driven searches are never blocked");
});
