import { realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { execGit, GitCommandError } from "../git/execGit.js";
import { decodeXmlEntities } from "../svn/blame.js";
import { execSvn, execSvnWithAuth, SvnCommandError } from "../svn/execSvn.js";
import type {
  DirectoryHistoryChange,
  DirectoryHistoryCommit,
  DirectoryHistoryDetails,
  DirectoryHistoryDiff,
  DirectoryHistoryDiffLine,
  DirectoryHistoryPage,
} from "../shared/directoryHistory.js";

const PAGE_SIZE = 50;
const COMMAND_TIMEOUT = 20_000;
const PREVIEW_BUFFER = 8 * 1024 * 1024;
const MAX_PREVIEW_LINES = 3_000;
const MAX_PREVIEW_CHARS = 400_000;
const MAX_MESSAGE = 24_000;

type GitTarget = { kind: "git"; directory: string; root: string; scope: string };
type SvnTarget = {
  kind: "svn";
  directory: string;
  workingRoot: string;
  repositoryUrl: string;
  url: string;
  peg: string | null;
};
export type DirectoryHistoryTarget = GitTarget | SvnTarget;

function xmlElement(body: string, tag: string): string {
  const match = body.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return decodeXmlEntities(match?.[1] ?? "");
}

function xmlAttribute(attributes: string, name: string): string {
  const match = attributes.match(new RegExp(`\\s${name}="([^"]*)"`));
  return decodeXmlEntities(match?.[1] ?? "");
}

async function gitTarget(directory: string): Promise<GitTarget | null> {
  try {
    const { stdout } = await execGit(directory, ["rev-parse", "--show-toplevel"], { timeoutMs: 3_000 });
    const root = stdout.replace(/\r?\n$/, "");
    if (!isAbsolute(root)) return null;
    const scope = relative(root, directory);
    if (isAbsolute(scope) || scope === ".." || scope.startsWith(`..${sep}`)) return null;
    return { kind: "git", directory, root, scope: scope.split(sep).join("/") };
  } catch {
    return null;
  }
}

async function svnTarget(directory: string): Promise<SvnTarget | null> {
  let parent = directory;
  while (!(await stat(join(parent, ".svn")).catch(() => null))?.isDirectory()) {
    const next = dirname(parent);
    if (next === parent) return null;
    parent = next;
  }
  try {
    const { stdout } = await execSvn(directory, ["info", "--xml", "--", ".@"], { timeoutMs: 3_000 });
    const entry = stdout.match(/<entry\b([^>]*)>/)?.[1] ?? "";
    if (xmlAttribute(entry, "kind") !== "dir") return null;
    const peg = xmlAttribute(entry, "revision");
    const workingRoot = xmlElement(stdout, "wcroot-abspath");
    const repositoryUrl = xmlElement(stdout, "root");
    const url = xmlElement(stdout, "url");
    if (!workingRoot || !repositoryUrl || !url) return null;
    return { kind: "svn", directory, workingRoot, repositoryUrl, url, peg: /^\d+$/.test(peg) ? peg : null };
  } catch {
    return null;
  }
}

export async function resolveDirectoryHistory(raw: unknown): Promise<DirectoryHistoryTarget | null> {
  if (typeof raw !== "string" || !isAbsolute(raw)) return null;
  const directory = await realpath(raw).catch(() => null);
  if (!directory || !(await stat(directory).catch(() => null))?.isDirectory()) return null;
  const [git, svn] = await Promise.all([gitTarget(directory), svnTarget(directory)]);
  if (git && svn) {
    return relative(git.root, directory).length <= relative(svn.workingRoot, directory).length ? git : svn;
  }
  return git ?? svn;
}

function git(target: GitTarget, args: string[], maxBuffer?: number): Promise<{ stdout: string }> {
  return execGit(target.root, ["--no-pager", "--literal-pathspecs", ...args], {
    timeoutMs: COMMAND_TIMEOUT,
    ...(maxBuffer === undefined ? {} : { maxBuffer }),
  });
}

function svn(target: SvnTarget, args: string[], maxBuffer?: number): Promise<{ stdout: string }> {
  return execSvnWithAuth(target.directory, args, {
    operation: "History",
    cacheKey: `svn:${target.repositoryUrl}`,
    timeoutMs: COMMAND_TIMEOUT,
    ...(maxBuffer === undefined ? {} : { maxBuffer }),
  });
}

function scopedPaths(scope: string): string[] {
  return scope ? ["--", scope] : ["--"];
}

function subjectOf(message: string): string {
  return message.trim().split(/\r?\n/, 1)[0]?.slice(0, 500) ?? "";
}

function parseGitPage(output: string): DirectoryHistoryCommit[] {
  const fields = output.split("\0");
  const commits: DirectoryHistoryCommit[] = [];
  for (let i = 0; i + 3 < fields.length; i += 4) {
    const [id, author, date, subject] = fields.slice(i, i + 4) as [string, string, string, string];
    commits.push({ id, author, date, subject: subject.slice(0, 500) });
  }
  return commits;
}

function parseSvnPage(output: string): DirectoryHistoryCommit[] {
  return Array.from(output.matchAll(/<logentry\s+revision="(\d+)"[^>]*>([\s\S]*?)<\/logentry>/g),
    ([, id, body]) => ({
      id: id!,
      author: xmlElement(body!, "author"),
      date: xmlElement(body!, "date"),
      subject: subjectOf(xmlElement(body!, "msg")),
    }),
  );
}

export async function resolveGitHistoryHead(target: GitTarget): Promise<string | null> {
  try {
    const { stdout } = await git(target, ["rev-parse", "--verify", "--quiet", "HEAD"]);
    return stdout.trim();
  } catch (error) {
    if (error instanceof GitCommandError && error.code === 1) return null;
    throw error;
  }
}

export async function loadDirectoryHistoryPage(
  target: DirectoryHistoryTarget,
  cursor: number | null,
  gitHead: string | null,
): Promise<DirectoryHistoryPage> {
  const limit = String(PAGE_SIZE + 1);
  if (target.kind === "git") {
    if (!gitHead) return { commits: [], next: null };
    const offset = cursor ?? 0;
    const { stdout } = await git(target, [
      "log", "--no-show-signature", "-z", "--format=%H%x00%an%x00%aI%x00%s",
      "--skip", String(offset), "--max-count", limit, gitHead, ...scopedPaths(target.scope),
    ]);
    const commits = parseGitPage(stdout);
    return { commits: commits.slice(0, PAGE_SIZE), next: commits.length > PAGE_SIZE ? offset + PAGE_SIZE : null };
  }
  if (!target.peg) return { commits: [], next: null };
  const pegUrl = `${target.url}@${target.peg}`;
  const load = (start: string | number) => svn(target, ["log", "--xml", "-r", `${start}:0`, "--limit", limit, "--", pegUrl]);
  let output: string;
  try {
    output = (await load(cursor ?? "HEAD")).stdout;
  } catch (error) {
    // A working copy can still point at a directory removed from the repository.
    if (cursor !== null || !(error instanceof SvnCommandError) || !/E160013|E195012/.test(error.stderr)) throw error;
    output = (await load(target.peg)).stdout;
  }
  const commits = parseSvnPage(output);
  return {
    commits: commits.slice(0, PAGE_SIZE),
    next: commits.length > PAGE_SIZE ? Number(commits[PAGE_SIZE - 1]!.id) - 1 : null,
  };
}

const CHANGE_STATUS: Partial<Record<string, DirectoryHistoryChange["status"]>> = {
  A: "added", M: "modified", D: "deleted", R: "renamed", C: "copied", T: "modified",
};
const GIT_DIFF_FLAGS = ["--root", "-r", "--no-commit-id", "--diff-merges=first-parent", "-M"];

function parseGitChanges(output: string): DirectoryHistoryChange[] {
  const fields = output.split("\0");
  const changes: DirectoryHistoryChange[] = [];
  for (let i = 0; i + 1 < fields.length;) {
    const status = CHANGE_STATUS[fields[i++]![0] ?? ""] ?? "modified";
    const firstPath = fields[i++]!;
    if (status === "renamed" || status === "copied") {
      changes.push({ status, previousPath: firstPath, path: fields[i++]! });
    } else {
      changes.push({ status, path: firstPath });
    }
  }
  return changes;
}

function parseSvnChanges(output: string, scope: string): DirectoryHistoryChange[] {
  const changes: DirectoryHistoryChange[] = [];
  for (const [, attrs = "", encodedPath = ""] of output.matchAll(/<path\b([^>]*)>([\s\S]*?)<\/path>/g)) {
    const path = decodeXmlEntities(encodedPath);
    const action = xmlAttribute(attrs, "action");
    const previousPath = xmlAttribute(attrs, "copyfrom-path");
    const directory = xmlAttribute(attrs, "kind") === "dir";
    const affectsParent = directory && action !== "M" && scope.startsWith(`${path}/`);
    if (scope && path !== scope && !path.startsWith(`${scope}/`) && !affectsParent) continue;
    const status = action === "R" ? "replaced" : action === "A" && previousPath ? "copied" : CHANGE_STATUS[action] ?? "modified";
    changes.push({ path: path.slice(1), status, directory, ...(previousPath ? { previousPath: previousPath.slice(1) } : {}) });
  }
  return changes;
}

export function isDirectoryHistoryRevision(target: DirectoryHistoryTarget, revision: unknown): revision is string {
  return typeof revision === "string" && (target.kind === "git"
    ? /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(revision)
    : /^[1-9]\d{0,14}$/.test(revision));
}

export async function loadDirectoryHistoryDetails(
  target: DirectoryHistoryTarget,
  revision: string,
): Promise<DirectoryHistoryDetails> {
  if (target.kind === "git") {
    const [message, files] = await Promise.all([
      git(target, ["show", "-s", "--no-show-signature", "--format=%B", revision, "--"]),
      git(target, ["diff-tree", ...GIT_DIFF_FLAGS, "--name-status", "-z", revision, ...scopedPaths(target.scope)]),
    ]);
    return { message: message.stdout.trim().slice(0, MAX_MESSAGE), changes: parseGitChanges(files.stdout) };
  }
  const pegUrl = `${target.url}@${target.peg}`;
  const log = await svn(target, ["log", "--xml", "--verbose", "-r", revision, "--", pegUrl]);
  const info = await svn(target, ["info", "--xml", "-r", revision, "--", pegUrl]);
  const scope = decodeURIComponent(xmlElement(info.stdout, "relative-url").slice(1)).replace(/\/$/, "");
  return {
    message: xmlElement(log.stdout, "msg").trim().slice(0, MAX_MESSAGE),
    changes: parseSvnChanges(log.stdout, scope),
  };
}

function svnChangeUrl(target: SvnTarget, path: string): string {
  return `${target.repositoryUrl.replace(/\/$/, "")}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

export async function loadDirectoryHistoryDiff(
  target: DirectoryHistoryTarget,
  revision: string,
  change: DirectoryHistoryChange,
): Promise<DirectoryHistoryDiff> {
  try {
    if (target.kind === "git") {
      const paths = change.previousPath ? [change.previousPath, change.path] : [change.path];
      const { stdout } = await git(target, [
        "diff-tree", ...GIT_DIFF_FLAGS, "-p", "--no-ext-diff", "--no-textconv", "--no-color", revision, "--", ...paths,
      ], PREVIEW_BUFFER);
      return parseDirectoryHistoryDiff(stdout);
    }
    const peg = change.status === "deleted" ? Number(revision) - 1 : revision;
    const url = svnChangeUrl(target, change.path);
    const { stdout } = await svn(target, [
      "diff", "--internal-diff", ...(change.directory ? ["--depth", "empty"] : []),
      "-c", revision, "--", `${url}@${peg}`,
    ], PREVIEW_BUFFER);
    return parseDirectoryHistoryDiff(stdout);
  } catch (error) {
    if (error instanceof Error && /maxBuffer/.test(error.message)) {
      return { hunks: [], metadata: "", truncated: true };
    }
    throw error;
  }
}

export function parseDirectoryHistoryDiff(patch: string): DirectoryHistoryDiff {
  const hunks: DirectoryHistoryDiffLine[][] = [];
  const metadata: string[] = [];
  let hunk: DirectoryHistoryDiffLine[] | undefined;
  let oldLine = 0;
  let newLine = 0;
  let rows = 0;
  let chars = 0;
  let truncated = false;
  for (const line of patch.split(/\r?\n/)) {
    const header = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (header) {
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      hunk = [];
      hunks.push(hunk);
      continue;
    }
    const marker = line[0];
    if (hunk && (marker === " " || marker === "+" || marker === "-")) {
      if (rows >= MAX_PREVIEW_LINES || chars + line.length > MAX_PREVIEW_CHARS) {
        truncated = true;
        break;
      }
      const kind = marker === "+" ? "add" : marker === "-" ? "del" : "equal";
      hunk.push({ kind, text: line.slice(1), oldLine: kind === "add" ? null : oldLine++, newLine: kind === "del" ? null : newLine++ });
      rows += 1;
      chars += line.length;
    } else {
      if (line.startsWith("\\ No newline")) continue;
      hunk = undefined;
      if (line && !/^(?:diff --git |index |Index: |={8,}$|--- |\+\+\+ )/.test(line)) {
        if (chars + line.length > MAX_PREVIEW_CHARS) {
          truncated = true;
          break;
        }
        metadata.push(line);
        chars += line.length;
      }
    }
  }
  return { hunks: hunks.filter((lines) => lines.length), metadata: metadata.join("\n"), truncated };
}
