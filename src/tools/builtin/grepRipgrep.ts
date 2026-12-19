import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { execGit } from "../../git/execGit.js";
import {
  ALWAYS_SKIP_DIRS,
  UNREAL_SKIP_DIRS,
  WALK_SKIP_DIRS,
  ripgrepExcludeGlobs,
  type ScanRules,
} from "../../workspaceScan/policy.js";
import { detectUnrealRoot } from "../../workspaceScan/scanFiles.js";
import { defaultGlobCaseInsensitive } from "../globMatch.js";
import { displayPath } from "../pathUtil.js";
import type { GrepOutputMode } from "./grep.js";

const DEFAULT_DIRECTORY_MAX_FILESIZE = "20M";
const MAX_COLUMNS = 1000;
const MAX_MATCH_LINE_CHARS = 500;
const STAT_CONCURRENCY = 32;
const STDERR_CAP = 4096;

export type RipgrepDirProbeCache = {
  isGitWorkTree: Map<string, Promise<boolean>>;
  isGitIgnoredDirectory: Map<string, Promise<boolean>>;
  detectUnrealRoot: Map<string, boolean>;
};

export function createRipgrepDirProbeCache(): RipgrepDirProbeCache {
  return {
    isGitWorkTree: new Map(),
    isGitIgnoredDirectory: new Map(),
    detectUnrealRoot: new Map(),
  };
}

export type RipgrepGrepRequest = {
  program: string;
  pattern: string;
  root: string;
  workspacePath: string;
  startIsFile: boolean;
  explicitPath: boolean;
  glob?: string;
  caseInsensitive: boolean;
  contextLines: number;
  outputMode: GrepOutputMode;
  headLimit: number;
  followSymlinks: boolean;
  validateFile: (absolutePath: string) => boolean;
  signal?: AbortSignal;
  threads?: number;
  dirProbeCache?: RipgrepDirProbeCache;
};

export type RipgrepFileScan = {
  absolute: string;
  shown: string;
  mtimeMs: number;
  matchCount: number;
  rows: string[];
};

export type RipgrepGrepOutcome =
  | {
      ok: true;
      scans: RipgrepFileScan[];
      totalMatches: number;
      searchedFiles: number;
      searchedFilesExact: boolean;
      hitLimit: boolean;
      defaultSizeCapApplied: boolean;
    }
  | { ok: false; kind: "cancelled" }
  | { ok: false; kind: "invalid_pattern"; message: string }
  | { ok: false; kind: "fallback"; reason: string };

type RgJsonEvent = {
  type?: string;
  data?: {
    path?: { text?: string; bytes?: string };
    lines?: { text?: string; bytes?: string };
    line_number?: number;
    stats?: {
      searches?: number;
      searches_with_match?: number;
      matched_lines?: number;
    };
  };
};

function clipMatchLine(text: string): string {
  if (text.length <= MAX_MATCH_LINE_CHARS) return text;
  return `${text.slice(0, MAX_MATCH_LINE_CHARS)}…(+${text.length - MAX_MATCH_LINE_CHARS} chars)`;
}

function decodeRgField(field?: { text?: string; bytes?: string }): string | null {
  if (!field) return null;
  if (typeof field.text === "string") return field.text;
  if (typeof field.bytes === "string") {
    return Buffer.from(field.bytes, "base64").toString("utf8");
  }
  return null;
}

function resolveRgPath(cwd: string, rawPath: string): string {
  if (isAbsolute(rawPath)) return resolve(rawPath);
  const rel = rawPath.replace(/\\/g, "/").replace(/^\.\//, "");
  return resolve(join(cwd, ...rel.split("/")));
}

export function toRipgrepGlob(rawPattern: string): string {
  let pattern = rawPattern.trim().replace(/\\/g, "/");
  while (pattern.startsWith("./")) pattern = pattern.slice(2);
  pattern = pattern.replace(/^\/+/, "");
  if (pattern.endsWith("/")) pattern += "**";
  if (pattern.includes("/") && !pattern.startsWith("**/")) {
    return `/${pattern}`;
  }
  return pattern;
}

async function isGitWorkTree(dir: string): Promise<boolean> {
  try {
    const { stdout } = await execGit(dir, ["rev-parse", "--is-inside-work-tree"], {
      timeoutMs: 5_000,
    });
    return stdout.trim() === "true";
  } catch {
    return false;
  }
}

async function isGitIgnoredDirectory(dir: string): Promise<boolean> {
  try {
    await execGit(dir, ["check-ignore", "-q", "."], { timeoutMs: 3_000 });
    return true;
  } catch {
    return false;
  }
}

function cachedIsGitWorkTree(
  dir: string,
  cache?: RipgrepDirProbeCache,
): Promise<boolean> {
  if (!cache) return isGitWorkTree(dir);
  let pending = cache.isGitWorkTree.get(dir);
  if (!pending) {
    pending = isGitWorkTree(dir);
    cache.isGitWorkTree.set(dir, pending);
  }
  return pending;
}

function cachedIsGitIgnoredDirectory(
  dir: string,
  cache?: RipgrepDirProbeCache,
): Promise<boolean> {
  if (!cache) return isGitIgnoredDirectory(dir);
  let pending = cache.isGitIgnoredDirectory.get(dir);
  if (!pending) {
    pending = isGitIgnoredDirectory(dir);
    cache.isGitIgnoredDirectory.set(dir, pending);
  }
  return pending;
}

function cachedDetectUnrealRoot(
  dir: string,
  cache?: RipgrepDirProbeCache,
): boolean {
  if (!cache) return detectUnrealRoot(dir);
  const existing = cache.detectUnrealRoot.get(dir);
  if (existing !== undefined) return existing;
  const detected = detectUnrealRoot(dir);
  cache.detectUnrealRoot.set(dir, detected);
  return detected;
}

function explicitDirOverrides(
  root: string,
  workspacePath: string,
): { insideUnrealSkip: boolean; insideWalkSkip: boolean; insideDotDir: boolean } {
  const ws = resolve(workspacePath);
  const rel = relative(ws, root);
  const insideWs = rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  const segments = (insideWs ? rel : root)
    .split(/[\\/]/)
    .filter((s) => s.length > 0 && !s.endsWith(":"));
  let insideUnrealSkip = false;
  let insideWalkSkip = false;
  let insideDotDir = false;
  for (const seg of segments) {
    const lower = seg.toLowerCase();
    if (UNREAL_SKIP_DIRS.has(lower)) insideUnrealSkip = true;
    if (WALK_SKIP_DIRS.has(lower)) insideWalkSkip = true;
    if (seg.startsWith(".") && !ALWAYS_SKIP_DIRS.has(lower)) insideDotDir = true;
  }
  return { insideUnrealSkip, insideWalkSkip, insideDotDir };
}

function buildDirectoryArgs(input: {
  rules: ScanRules;
  noIgnoreVcs: boolean;
  skipDotDirs: boolean;
  glob?: string;
  applyDefaultSizeCap: boolean;
}): string[] {
  const args: string[] = ["--hidden"];
  if (input.applyDefaultSizeCap) {
    args.push("--max-filesize", DEFAULT_DIRECTORY_MAX_FILESIZE);
  }
  if (input.noIgnoreVcs || input.rules.mode === "walk") {
    args.push("--no-ignore-vcs");
  }
  if (input.glob) {
    const flag = defaultGlobCaseInsensitive() ? "--iglob" : "--glob";
    args.push(flag, toRipgrepGlob(input.glob));
  }
  if (input.skipDotDirs) {
    args.push("--glob", "!**/.*/**");
  }
  for (const exclude of ripgrepExcludeGlobs(input.rules)) {
    args.push("--glob", exclude);
  }
  return args;
}

function isPcre2RetryableError(stderr: string): boolean {
  const lower = stderr.toLowerCase();
  return (
    lower.includes("--pcre2") ||
    lower.includes("look-around") ||
    lower.includes("backreference")
  );
}

function isInvalidRegexError(stderr: string): boolean {
  const lower = stderr.toLowerCase();
  return (
    lower.includes("regex parse error") ||
    lower.includes("pcre2:") ||
    lower.includes("error parsing regex")
  );
}

function isPcre2UnavailableError(stderr: string): boolean {
  return /pcre2 is not available/i.test(stderr);
}

function parseSearchedFilesFromStats(text: string): number | null {
  const match = text.match(/^(\d+)\s+files searched$/m);
  return match ? Number(match[1]) : null;
}

function buildCommonArgs(input: {
  caseInsensitive: boolean;
  followSymlinks: boolean;
  pcre2: boolean;
  threads?: number;
}): string[] {
  const args = ["--no-config", "--no-messages", "--color", "never"];
  args.push(input.caseInsensitive ? "--ignore-case" : "--case-sensitive");
  if (input.followSymlinks) args.push("--follow");
  if (input.pcre2) args.push("--pcre2");
  if (
    typeof input.threads === "number" &&
    Number.isInteger(input.threads) &&
    input.threads >= 1
  ) {
    args.push("-j", String(input.threads));
  }
  return args;
}

function runContentMode(input: {
  program: string;
  cwd: string;
  baseArgs: string[];
  targetArgs: string[];
  pattern: string;
  contextLines: number;
  headLimit: number;
  validateFile: (absolutePath: string) => boolean;
  signal?: AbortSignal | undefined;
}): Promise<
  | {
      ok: true;
      scans: RipgrepFileScan[];
      totalMatches: number;
      searchedFiles: number;
      searchedFilesExact: boolean;
      hitLimit: boolean;
    }
  | { ok: false; kind: "cancelled" }
  | { ok: false; kind: "error"; stderr: string; spawnError?: boolean }
> {
  return new Promise((resolvePromise) => {
    const args = [
      ...input.baseArgs,
      "--json",
      "--max-columns",
      String(MAX_COLUMNS),
      "--max-columns-preview",
    ];
    if (input.contextLines > 0) {
      args.push("-C", String(input.contextLines));
    }
    args.push("--", input.pattern, ...input.targetArgs);

    const child = spawn(input.program, args, {
      cwd: input.cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let settled = false;
    let stopping = false;
    let cancelled = false;
    let killTimer: NodeJS.Timeout | null = null;
    let buffered = "";
    let stderr = "";
    let totalMatches = 0;
    let hitLimit = false;
    let seenFiles = 0;
    let summarySearched: number | null = null;
    const scans: RipgrepFileScan[] = [];

    type ActiveFile = {
      absolute: string;
      shown: string;
      allowed: boolean;
      matchCount: number;
      rows: string[];
      lastPrintedLine: number;
      lastMatchLine: number;
      pendingBefore: Array<{ lineNo: number; text: string }>;
    };

    let current: ActiveFile | null = null;

    const flushCurrent = (): void => {
      if (current && current.allowed && current.matchCount > 0) {
        scans.push({
          absolute: current.absolute,
          shown: current.shown,
          mtimeMs: 0,
          matchCount: current.matchCount,
          rows: current.rows,
        });
      }
      current = null;
    };

    const appendLine = (file: ActiveFile, lineNo: number, sepChar: ":" | "-", text: string): void => {
      if (input.contextLines > 0 && file.rows.length > 0 && lineNo > file.lastPrintedLine + 1) {
        file.rows.push("--");
      }
      file.rows.push(`${file.shown}${sepChar}${lineNo}${sepChar}${clipMatchLine(text)}`);
      file.lastPrintedLine = lineNo;
    };

    const finish = (
      result:
        | {
            ok: true;
            scans: RipgrepFileScan[];
            totalMatches: number;
            searchedFiles: number;
            searchedFilesExact: boolean;
            hitLimit: boolean;
          }
        | { ok: false; kind: "cancelled" }
        | { ok: false; kind: "error"; stderr: string; spawnError?: boolean },
    ): void => {
      if (settled) return;
      settled = true;
      if (killTimer) clearTimeout(killTimer);
      input.signal?.removeEventListener("abort", onAbort);
      resolvePromise(result);
    };

    const resolveStopped = (): void => {
      if (cancelled) {
        finish({ ok: false, kind: "cancelled" });
        return;
      }
      finish({
        ok: true,
        scans,
        totalMatches,
        searchedFiles: summarySearched ?? Math.max(seenFiles, scans.length),
        searchedFilesExact: summarySearched !== null,
        hitLimit: true,
      });
    };

    const requestStop = (isCancel: boolean): void => {
      if (stopping || settled) return;
      stopping = true;
      cancelled = isCancel;
      if (!isCancel) {
        hitLimit = true;
        flushCurrent();
      }
      child.kill();
      killTimer = setTimeout(resolveStopped, 250);
    };

    const onAbort = (): void => {
      requestStop(true);
    };
    if (input.signal?.aborted) {
      requestStop(true);
      return;
    }
    input.signal?.addEventListener("abort", onAbort, { once: true });

    const handleLine = (rawLine: string): void => {
      if (!rawLine || settled || stopping) return;
      let parsed: RgJsonEvent;
      try {
        parsed = JSON.parse(rawLine) as RgJsonEvent;
      } catch {
        return;
      }
      if (parsed.type === "begin" && parsed.data) {
        flushCurrent();
        const rawPath = decodeRgField(parsed.data.path);
        if (!rawPath) return;
        const absolute = resolveRgPath(input.cwd, rawPath);
        const allowed = input.validateFile(absolute);
        if (allowed) seenFiles++;
        current = {
          absolute,
          shown: displayPath(absolute),
          allowed,
          matchCount: 0,
          rows: [],
          lastPrintedLine: -1,
          lastMatchLine: -1,
          pendingBefore: [],
        };
        return;
      }
      if (parsed.type === "context" && parsed.data && current && current.allowed) {
        const lineNo = parsed.data.line_number;
        const rawText = decodeRgField(parsed.data.lines);
        if (typeof lineNo !== "number" || rawText === null) return;
        const text = rawText.replace(/\r?\n$/, "");
        if (
          current.lastMatchLine !== -1 &&
          lineNo <= current.lastMatchLine + input.contextLines &&
          lineNo > current.lastPrintedLine
        ) {
          appendLine(current, lineNo, "-", text);
        } else if (totalMatches < input.headLimit) {
          current.pendingBefore.push({ lineNo, text });
          if (current.pendingBefore.length > input.contextLines) {
            current.pendingBefore.shift();
          }
        }
        return;
      }
      if (parsed.type === "match" && parsed.data && current && current.allowed) {
        const lineNo = parsed.data.line_number;
        const rawText = decodeRgField(parsed.data.lines);
        if (typeof lineNo !== "number" || rawText === null) return;
        if (totalMatches >= input.headLimit) {
          requestStop(false);
          return;
        }
        if (input.contextLines > 0 && current.pendingBefore.length > 0) {
          for (const ctxLine of current.pendingBefore) {
            if (ctxLine.lineNo > current.lastPrintedLine && ctxLine.lineNo < lineNo) {
              appendLine(current, ctxLine.lineNo, "-", ctxLine.text);
            }
          }
          current.pendingBefore = [];
        }
        const text = rawText.replace(/\r?\n$/, "");
        appendLine(current, lineNo, ":", text);
        current.lastMatchLine = lineNo;
        current.matchCount++;
        totalMatches++;
        return;
      }
      if (parsed.type === "end") {
        flushCurrent();
        return;
      }
      if (parsed.type === "summary" && parsed.data?.stats) {
        if (typeof parsed.data.stats.searches === "number") {
          summarySearched = parsed.data.stats.searches;
        }
      }
    };

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (settled || stopping) return;
      buffered += chunk;
      let nl = buffered.indexOf("\n");
      while (nl >= 0) {
        const line = buffered.slice(0, nl);
        buffered = buffered.slice(nl + 1);
        handleLine(line);
        if (settled || stopping) return;
        nl = buffered.indexOf("\n");
      }
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < STDERR_CAP) stderr += chunk.slice(0, STDERR_CAP - stderr.length);
    });

    child.on("error", (err) => {
      finish({ ok: false, kind: "error", stderr: err.message, spawnError: true });
    });

    child.on("close", (code) => {
      if (settled) return;
      if (stopping) {
        resolveStopped();
        return;
      }
      if (buffered.trim().length > 0) handleLine(buffered.trim());
      if (settled) return;
      if (stopping) {
        resolveStopped();
        return;
      }
      flushCurrent();
      if (code !== null && code > 1 && !hitLimit && totalMatches === 0) {
        finish({ ok: false, kind: "error", stderr: stderr.trim() || `ripgrep exited with code ${code}` });
        return;
      }
      finish({
        ok: true,
        scans,
        totalMatches,
        searchedFiles: summarySearched ?? Math.max(seenFiles, scans.length),
        searchedFilesExact: summarySearched !== null,
        hitLimit,
      });
    });
  });
}

function runCountMode(input: {
  program: string;
  cwd: string;
  baseArgs: string[];
  targetArgs: string[];
  pattern: string;
  headLimit: number;
  validateFile: (absolutePath: string) => boolean;
  signal?: AbortSignal | undefined;
}): Promise<
  | {
      ok: true;
      scans: RipgrepFileScan[];
      totalMatches: number;
      searchedFiles: number;
      searchedFilesExact: boolean;
      hitLimit: boolean;
    }
  | { ok: false; kind: "cancelled" }
  | { ok: false; kind: "error"; stderr: string; spawnError?: boolean }
> {
  return new Promise((resolvePromise) => {
    const args = [
      ...input.baseArgs,
      "--count",
      "--null",
      "--with-filename",
      "--stats",
      "--",
      input.pattern,
      ...input.targetArgs,
    ];

    const child = spawn(input.program, args, {
      cwd: input.cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let settled = false;
    let stopping = false;
    let cancelled = false;
    let killTimer: NodeJS.Timeout | null = null;
    let buffered = "";
    let stderr = "";
    let totalMatches = 0;
    let hitLimit = false;
    let statsText = "";
    const scans: RipgrepFileScan[] = [];

    const finish = (
      result:
        | {
            ok: true;
            scans: RipgrepFileScan[];
            totalMatches: number;
            searchedFiles: number;
            searchedFilesExact: boolean;
            hitLimit: boolean;
          }
        | { ok: false; kind: "cancelled" }
        | { ok: false; kind: "error"; stderr: string; spawnError?: boolean },
    ): void => {
      if (settled) return;
      settled = true;
      if (killTimer) clearTimeout(killTimer);
      input.signal?.removeEventListener("abort", onAbort);
      resolvePromise(result);
    };

    const resolveStopped = (): void => {
      if (cancelled) {
        finish({ ok: false, kind: "cancelled" });
        return;
      }
      finish({
        ok: true,
        scans,
        totalMatches,
        searchedFiles: scans.length,
        searchedFilesExact: false,
        hitLimit: true,
      });
    };

    const requestStop = (isCancel: boolean): void => {
      if (stopping || settled) return;
      stopping = true;
      cancelled = isCancel;
      if (!isCancel) hitLimit = true;
      child.kill();
      killTimer = setTimeout(resolveStopped, 250);
    };

    const onAbort = (): void => {
      requestStop(true);
    };
    if (input.signal?.aborted) {
      requestStop(true);
      return;
    }
    input.signal?.addEventListener("abort", onAbort, { once: true });

    const handleLine = (rawLine: string): void => {
      if (settled || stopping) return;
      const line = rawLine.replace(/\r$/, "");
      const nul = line.indexOf("\0");
      if (nul === -1) {
        if (line.length > 0 && statsText.length < 2048) statsText += `${line}\n`;
        return;
      }
      const rawPath = line.slice(0, nul);
      const count = Number(line.slice(nul + 1));
      if (!rawPath || !Number.isFinite(count) || count <= 0) return;
      const absolute = resolveRgPath(input.cwd, rawPath);
      if (!input.validateFile(absolute)) return;
      if (scans.length >= input.headLimit) {
        requestStop(false);
        return;
      }
      totalMatches += count;
      scans.push({
        absolute,
        shown: displayPath(absolute),
        mtimeMs: 0,
        matchCount: count,
        rows: [],
      });
    };

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (settled || stopping) return;
      buffered += chunk;
      let nl = buffered.indexOf("\n");
      while (nl >= 0) {
        const line = buffered.slice(0, nl);
        buffered = buffered.slice(nl + 1);
        handleLine(line);
        if (settled || stopping) return;
        nl = buffered.indexOf("\n");
      }
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < STDERR_CAP) stderr += chunk.slice(0, STDERR_CAP - stderr.length);
    });

    child.on("error", (err) => {
      finish({ ok: false, kind: "error", stderr: err.message, spawnError: true });
    });

    child.on("close", (code) => {
      if (settled) return;
      if (stopping) {
        resolveStopped();
        return;
      }
      if (buffered.length > 0) handleLine(buffered);
      if (settled) return;
      if (stopping) {
        resolveStopped();
        return;
      }
      if (code !== null && code > 1 && !hitLimit && scans.length === 0) {
        finish({ ok: false, kind: "error", stderr: stderr.trim() || `ripgrep exited with code ${code}` });
        return;
      }
      const searched = parseSearchedFilesFromStats(statsText);
      finish({
        ok: true,
        scans,
        totalMatches,
        searchedFiles: searched ?? scans.length,
        searchedFilesExact: searched !== null,
        hitLimit,
      });
    });
  });
}

async function runFilesWithMatchesMode(input: {
  program: string;
  cwd: string;
  baseArgs: string[];
  targetArgs: string[];
  pattern: string;
  headLimit: number;
  validateFile: (absolutePath: string) => boolean;
  signal?: AbortSignal | undefined;
}): Promise<
  | {
      ok: true;
      scans: RipgrepFileScan[];
      totalMatches: number;
      searchedFiles: number;
      searchedFilesExact: boolean;
      hitLimit: boolean;
    }
  | { ok: false; kind: "cancelled" }
  | { ok: false; kind: "error"; stderr: string; spawnError?: boolean }
> {
  const maxCollect = Math.max(input.headLimit * 20, 5000);
  const rawResult = await new Promise<
    | { ok: true; paths: string[]; searchedFiles: number | null; hitCollectCap: boolean }
    | { ok: false; kind: "cancelled" }
    | { ok: false; kind: "error"; stderr: string; spawnError?: boolean }
  >((resolvePromise) => {
    const args = [
      ...input.baseArgs,
      "--files-with-matches",
      "--null",
      "--stats",
      "--",
      input.pattern,
      ...input.targetArgs,
    ];

    const child = spawn(input.program, args, {
      cwd: input.cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let settled = false;
    let stopping = false;
    let cancelled = false;
    let killTimer: NodeJS.Timeout | null = null;
    let buffered = "";
    let stderr = "";
    let hitCollectCap = false;
    const paths: string[] = [];

    const finish = (
      result:
        | { ok: true; paths: string[]; searchedFiles: number | null; hitCollectCap: boolean }
        | { ok: false; kind: "cancelled" }
        | { ok: false; kind: "error"; stderr: string; spawnError?: boolean },
    ): void => {
      if (settled) return;
      settled = true;
      if (killTimer) clearTimeout(killTimer);
      input.signal?.removeEventListener("abort", onAbort);
      resolvePromise(result);
    };

    const resolveStopped = (): void => {
      if (cancelled) {
        finish({ ok: false, kind: "cancelled" });
        return;
      }
      finish({ ok: true, paths, searchedFiles: null, hitCollectCap: true });
    };

    const requestStop = (isCancel: boolean): void => {
      if (stopping || settled) return;
      stopping = true;
      cancelled = isCancel;
      if (!isCancel) hitCollectCap = true;
      child.kill();
      killTimer = setTimeout(resolveStopped, 250);
    };

    const onAbort = (): void => {
      requestStop(true);
    };
    if (input.signal?.aborted) {
      requestStop(true);
      return;
    }
    input.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (settled || stopping) return;
      buffered += chunk;
      let nul = buffered.indexOf("\0");
      while (nul >= 0) {
        const rawPath = buffered.slice(0, nul);
        buffered = buffered.slice(nul + 1);
        if (rawPath) {
          const absolute = resolveRgPath(input.cwd, rawPath);
          if (input.validateFile(absolute)) {
            if (paths.length >= maxCollect) {
              requestStop(false);
              return;
            }
            paths.push(absolute);
          }
        }
        nul = buffered.indexOf("\0");
      }
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < STDERR_CAP) stderr += chunk.slice(0, STDERR_CAP - stderr.length);
    });

    child.on("error", (err) => {
      finish({ ok: false, kind: "error", stderr: err.message, spawnError: true });
    });

    child.on("close", (code) => {
      if (settled) return;
      if (stopping) {
        resolveStopped();
        return;
      }
      if (code !== null && code > 1 && !hitCollectCap && paths.length === 0) {
        finish({ ok: false, kind: "error", stderr: stderr.trim() || `ripgrep exited with code ${code}` });
        return;
      }
      const searched = parseSearchedFilesFromStats(buffered);
      finish({ ok: true, paths, searchedFiles: searched, hitCollectCap });
    });
  });

  if (!rawResult.ok) return rawResult;

  const entries: RipgrepFileScan[] = [];
  for (let start = 0; start < rawResult.paths.length; start += STAT_CONCURRENCY) {
    if (input.signal?.aborted) return { ok: false, kind: "cancelled" };
    const batch = rawResult.paths.slice(start, start + STAT_CONCURRENCY);
    const mtimes = await Promise.all(
      batch.map(async (absolute) => {
        try {
          const info = await stat(absolute);
          return info.isFile() ? info.mtimeMs : null;
        } catch {
          return null;
        }
      }),
    );
    for (let i = 0; i < batch.length; i++) {
      const mtimeMs = mtimes[i];
      if (mtimeMs === null || mtimeMs === undefined) continue;
      const absolute = batch[i]!;
      entries.push({
        absolute,
        shown: displayPath(absolute),
        mtimeMs,
        matchCount: 1,
        rows: [],
      });
    }
  }

  entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const hitLimit = rawResult.hitCollectCap || entries.length > input.headLimit;
  const limited = entries.slice(0, input.headLimit);
  return {
    ok: true,
    scans: limited,
    totalMatches: limited.length,
    searchedFiles: rawResult.searchedFiles ?? entries.length,
    searchedFilesExact: rawResult.searchedFiles !== null,
    hitLimit,
  };
}

export async function runGrepWithRipgrep(
  request: RipgrepGrepRequest,
): Promise<RipgrepGrepOutcome> {
  if (request.signal?.aborted) return { ok: false, kind: "cancelled" };

  let cwd: string;
  let scopeArgs: string[];
  let targetArgs: string[];
  let defaultSizeCapApplied = false;

  if (request.startIsFile) {
    cwd = resolve(request.root, "..");
    scopeArgs = ["--no-ignore", "--hidden"];
    targetArgs = [request.root];
  } else {
    cwd = request.root;
    const isGit = await cachedIsGitWorkTree(request.root, request.dirProbeCache);
    if (request.signal?.aborted) return { ok: false, kind: "cancelled" };
    const overrides = request.explicitPath
      ? explicitDirOverrides(request.root, request.workspacePath)
      : { insideUnrealSkip: false, insideWalkSkip: false, insideDotDir: false };
    const gitIgnored =
      request.explicitPath && isGit
        ? await cachedIsGitIgnoredDirectory(request.root, request.dirProbeCache)
        : false;
    if (request.signal?.aborted) return { ok: false, kind: "cancelled" };

    const detectedUnreal =
      cachedDetectUnrealRoot(request.root, request.dirProbeCache) ||
      cachedDetectUnrealRoot(request.workspacePath, request.dirProbeCache);
    const rules: ScanRules = {
      mode: isGit && !gitIgnored ? "git" : overrides.insideWalkSkip ? "git" : "walk",
      unreal: detectedUnreal && !overrides.insideUnrealSkip,
    };
    defaultSizeCapApplied = !request.explicitPath && !request.glob;
    scopeArgs = buildDirectoryArgs({
      rules,
      noIgnoreVcs: !isGit || gitIgnored,
      skipDotDirs: (!isGit || gitIgnored) && !overrides.insideDotDir,
      ...(request.glob ? { glob: request.glob } : {}),
      applyDefaultSizeCap: defaultSizeCapApplied,
    });
    targetArgs = ["."];
  }

  const execute = async (pcre2: boolean) => {
    const baseArgs = [
      ...buildCommonArgs({
        caseInsensitive: request.caseInsensitive,
        followSymlinks: request.followSymlinks,
        pcre2,
        ...(request.threads !== undefined ? { threads: request.threads } : {}),
      }),
      ...scopeArgs,
    ];
    if (request.outputMode === "count") {
      return runCountMode({
        program: request.program,
        cwd,
        baseArgs,
        targetArgs,
        pattern: request.pattern,
        headLimit: request.headLimit,
        validateFile: request.validateFile,
        signal: request.signal,
      });
    }
    if (request.outputMode === "files_with_matches") {
      return runFilesWithMatchesMode({
        program: request.program,
        cwd,
        baseArgs,
        targetArgs,
        pattern: request.pattern,
        headLimit: request.headLimit,
        validateFile: request.validateFile,
        signal: request.signal,
      });
    }
    return runContentMode({
      program: request.program,
      cwd,
      baseArgs,
      targetArgs,
      pattern: request.pattern,
      contextLines: request.contextLines,
      headLimit: request.headLimit,
      validateFile: request.validateFile,
      signal: request.signal,
    });
  };

  let res = await execute(false);
  if (!res.ok && res.kind === "error" && !res.spawnError && isPcre2RetryableError(res.stderr)) {
    res = await execute(true);
  }

  if (!res.ok) {
    if (res.kind === "cancelled") return { ok: false, kind: "cancelled" };
    if (res.spawnError || isPcre2UnavailableError(res.stderr)) {
      return { ok: false, kind: "fallback", reason: res.stderr };
    }
    if (isInvalidRegexError(res.stderr)) {
      return { ok: false, kind: "invalid_pattern", message: `Invalid pattern: ${request.pattern}` };
    }
    return { ok: false, kind: "fallback", reason: res.stderr };
  }

  return {
    ok: true,
    scans: res.scans,
    totalMatches: res.totalMatches,
    searchedFiles: res.searchedFiles,
    searchedFilesExact: res.searchedFilesExact,
    hitLimit: res.hitLimit,
    defaultSizeCapApplied,
  };
}
