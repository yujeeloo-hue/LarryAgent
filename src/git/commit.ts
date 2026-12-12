import { lstat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { execGit, GitCommandError } from "./execGit.js";

async function pathExists(cwd: string, path: string): Promise<boolean> {
  // Absolute pathspecs stay with `git add`, which resolves them itself.
  if (isAbsolute(path)) return true;
  try {
    await lstat(resolve(cwd, path));
    return true;
  } catch {
    return false;
  }
}

/**
 * Stages the scoped paths before committing.
 *
 * `git add` refuses a path that is gone from the working tree *and* from the
 * index — that is exactly the state of a deletion that is already staged (or was
 * already committed), and the whole call dies with
 * "fatal: pathspec '<path>' did not match any files". Missing paths are
 * therefore staged as index removals, which is the same resulting tree state.
 */
async function stageScope(
  cwd: string,
  scope: string[],
  options: { env?: Record<string, string> },
): Promise<void> {
  if (scope.length === 0) {
    await execGit(cwd, ["add", "-A"]);
    return;
  }
  const flags = await Promise.all(scope.map((path) => pathExists(cwd, path)));
  const present = scope.filter((_, index) => flags[index]);
  const missing = scope.filter((_, index) => !flags[index]);
  if (present.length > 0) {
    await execGit(cwd, ["add", "-A", "--", ...present], options);
  }
  if (missing.length > 0) {
    await execGit(
      cwd,
      ["rm", "--cached", "-r", "--ignore-unmatch", "-q", "--", ...missing],
      options,
    );
  }
}

export type CreatedCommit = {
  hash: string;
  shortHash: string;
  message: string;
  subject: string;
  vcs: "git";
};

export async function commitPaths(
  cwd: string,
  message: string,
  paths?: string[],
): Promise<CreatedCommit> {
  const trimmed = message.trim();
  if (!trimmed) {
    throw new Error("Commit message is empty");
  }
  const scope = (paths ?? []).filter((path) => path.trim().length > 0);
  if (paths !== undefined && scope.length === 0) {
    throw new Error("No paths to commit");
  }
  const scopedOptions = scope.length ? { env: { GIT_LITERAL_PATHSPECS: "1" } } : {};

  try {
    await stageScope(cwd, scope, scopedOptions);
  } catch (err) {
    const detail =
      err instanceof GitCommandError
        ? err.message
        : err instanceof Error
          ? err.message
          : String(err);
    throw new Error(`git add failed: ${detail}`);
  }

  try {
    await execGit(
      cwd,
      ["commit", "-F", "-", ...(scope.length > 0 ? ["--", ...scope] : [])],
      { ...scopedOptions, input: trimmed },
    );
  } catch (err) {
    const detail =
      err instanceof GitCommandError
        ? err.message
        : err instanceof Error
          ? err.message
          : String(err);
    if (/did not match any file\(s\) known to git/i.test(detail)) {
      throw new Error(
        "git commit failed: the selected paths have no changes left to commit",
      );
    }
    throw new Error(`git commit failed: ${detail}`);
  }

  let hash = "";
  let subject = trimmed.split(/\r?\n/)[0]?.trim() ?? trimmed;
  try {
    const head = await execGit(cwd, ["rev-parse", "HEAD"]);
    hash = head.stdout.trim();
  } catch {
    hash = "";
  }
  try {
    const sub = await execGit(cwd, ["log", "-1", "--pretty=%s"]);
    const line = sub.stdout.trim();
    if (line) subject = line;
  } catch {
  }

  const shortHash = hash.length >= 7 ? hash.slice(0, 7) : hash;
  return {
    hash,
    shortHash,
    message: trimmed,
    subject,
    vcs: "git",
  };
}
