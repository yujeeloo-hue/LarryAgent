import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { commitPaths } from "./commit.js";
import { execGit } from "./execGit.js";

let repo = "";

async function porcelain(): Promise<string[]> {
  const { stdout } = await execGit(repo, ["status", "--porcelain"]);
  return stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

before(async () => {
  repo = await mkdtemp(join(tmpdir(), "jellybot-commit-scope-"));
  await execGit(repo, ["init", "--quiet"]);
  await execGit(repo, ["config", "user.email", "test@example.com"]);
  await execGit(repo, ["config", "user.name", "JellyBot Test"]);
  await execGit(repo, ["config", "commit.gpgsign", "false"]);
  await writeFile(join(repo, "seed.txt"), "seed\n", "utf8");
  await execGit(repo, ["add", "-A"]);
  await execGit(repo, ["commit", "-m", "seed"]);
});

after(async () => {
  if (repo) await rm(repo, { recursive: true, force: true });
});

describe("commitPaths", () => {
  it("commits only the pathspec and leaves other changes dirty", async () => {
    await writeFile(join(repo, "a.txt"), "alpha\n", "utf8");
    await writeFile(join(repo, "b.txt"), "bravo\n", "utf8");

    const created = await commitPaths(repo, "Add a.txt", ["a.txt"]);
    assert.equal(created.subject, "Add a.txt");
    assert.ok(created.shortHash.length > 0);

    assert.deepEqual(await porcelain(), ["?? b.txt"]);
  });

  it("does not sweep up changes staged outside the pathspec", async () => {
    await writeFile(join(repo, "b.txt"), "bravo\n", "utf8");
    await writeFile(join(repo, "c.txt"), "charlie\n", "utf8");
    await execGit(repo, ["add", "--", "b.txt"]);

    await commitPaths(repo, "Add c.txt", ["c.txt"]);

    const status = await porcelain();
    assert.ok(
      status.some((line) => line.endsWith("b.txt")),
      `b.txt should still be uncommitted: ${status.join(", ")}`,
    );
    const { stdout } = await execGit(repo, [
      "show",
      "--name-only",
      "--pretty=format:",
      "HEAD",
    ]);
    assert.deepEqual(
      stdout.split("\n").map((l) => l.trim()).filter(Boolean),
      ["c.txt"],
    );
  });

  it("rejects an empty message and an empty pathspec", async () => {
    await assert.rejects(() => commitPaths(repo, "   ", ["a.txt"]), /empty/i);
    await assert.rejects(() => commitPaths(repo, "msg", []), /No paths/i);
  });
});

async function deletionFixture(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "jellybot-commit-delete-"));
  await execGit(dir, ["init", "--quiet"]);
  await execGit(dir, ["config", "user.email", "test@example.com"]);
  await execGit(dir, ["config", "user.name", "JellyBot Test"]);
  await execGit(dir, ["config", "commit.gpgsign", "false"]);
  await writeFile(join(dir, "keep.txt"), "keep\n", "utf8");
  await writeFile(join(dir, "gone.txt"), "gone\n", "utf8");
  await mkdir(join(dir, "folder"), { recursive: true });
  await writeFile(join(dir, "folder", "inner.txt"), "inner\n", "utf8");
  await execGit(dir, ["add", "-A"]);
  await execGit(dir, ["commit", "--quiet", "-m", "seed"]);
  return dir;
}

async function deletedInHead(dir: string): Promise<string[]> {
  const { stdout } = await execGit(dir, ["show", "--name-status", "--pretty=format:", "HEAD"]);
  return stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.replace(/^D\s+/, ""));
}

describe("commitPaths with deletions", () => {
  it("commits a deletion that is already staged", async () => {
    const dir = await deletionFixture();
    try {
      await rm(join(dir, "gone.txt"));
      await execGit(dir, ["add", "-A"]);
      assert.equal((await execGit(dir, ["status", "--porcelain"])).stdout.trim(), "D  gone.txt");

      const created = await commitPaths(dir, "Delete gone.txt", ["gone.txt"]);

      assert.equal(created.subject, "Delete gone.txt");
      assert.deepEqual(await deletedInHead(dir), ["gone.txt"]);
      assert.equal((await execGit(dir, ["status", "--porcelain"])).stdout.trim(), "");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("commits a staged deletion of a whole directory", async () => {
    const dir = await deletionFixture();
    try {
      await rm(join(dir, "folder"), { recursive: true });
      await execGit(dir, ["add", "-A"]);

      await commitPaths(dir, "Delete folder", ["folder/inner.txt"]);

      assert.deepEqual(await deletedInHead(dir), ["folder/inner.txt"]);
      assert.equal((await execGit(dir, ["status", "--porcelain"])).stdout.trim(), "");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("still stages the other selected paths when one of them is a staged deletion", async () => {
    const dir = await deletionFixture();
    try {
      await rm(join(dir, "gone.txt"));
      await execGit(dir, ["add", "-A"]);
      await writeFile(join(dir, "fresh.txt"), "fresh\n", "utf8");
      assert.equal(
        (await execGit(dir, ["status", "--porcelain"])).stdout.trim(),
        ["D  gone.txt", "?? fresh.txt"].join("\n"),
      );

      await commitPaths(dir, "Delete gone.txt and add fresh.txt", ["gone.txt", "fresh.txt"]);

      const { stdout } = await execGit(dir, ["show", "--name-status", "--pretty=format:", "HEAD"]);
      const changes = stdout
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .sort();
      assert.deepEqual(changes, ["A\tfresh.txt", "D\tgone.txt"]);
      assert.equal((await execGit(dir, ["status", "--porcelain"])).stdout.trim(), "");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("reports a clear error when the deletion is already committed", async () => {
    const dir = await deletionFixture();
    try {
      await rm(join(dir, "gone.txt"));
      await execGit(dir, ["add", "-A"]);
      await execGit(dir, ["commit", "--quiet", "-m", "Delete gone.txt"]);

      await assert.rejects(
        () => commitPaths(dir, "Delete gone.txt again", ["gone.txt"]),
        /no changes left to commit/i,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

