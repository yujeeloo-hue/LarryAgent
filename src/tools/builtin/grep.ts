import { createReadStream } from "node:fs";
import { open, readFile, stat } from "node:fs/promises";
import { createInterface } from "node:readline";
import { ToolReturnCode } from "../../session/returnCodes.js";
import {
  openCppSymbolDatabase,
  searchCppSymbols,
} from "../../cppSymbols/db.js";
import {
  cppSymbolDatabasePath,
  normalizeSymbolPath,
} from "../../cppSymbols/paths.js";
import { resolveAvailableRipgrep } from "../../workspaceScan/ripgrep.js";
import type { ToolDefinition, ToolExecuteContext, ToolHandler } from "../types.js";
import {
  abortIfSignaled,
  cancelledResult,
  displayPath,
  failureResult,
  resolveToolPath,
  revalidateToolPath,
  textResult,
  workspaceRootAbsolute,
} from "../pathUtil.js";
import { compileGlob } from "../globMatch.js";
import {
  listCandidateFiles,
  MAX_CANDIDATE_FILES,
  type CandidateFile,
} from "../workspaceFiles.js";
import {
  runGrepWithRipgrep,
  type RipgrepDirProbeCache,
} from "./grepRipgrep.js";
import { formatSymbolHit, type SharedSymbolDb } from "./symbols.js";

const MAX_FALLBACK_FILE_BYTES = 1024 * 1024;
const BINARY_PROBE_BYTES = 8 * 1024;
const DEFAULT_HEAD_LIMIT = 200;
const MAX_HEAD_LIMIT = 1000;
const MAX_CONTEXT_LINES = 10;
const READ_CONCURRENCY = 16;
const MAX_MATCH_LINE_CHARS = 500;
const MAX_OUTPUT_CHARS = 128 * 1024;
const SYMBOL_HINT_LIMIT = 10;
const IDENTIFIER_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

export type GrepOutputMode = "content" | "files_with_matches" | "count";

const OUTPUT_MODES: ReadonlySet<string> = new Set([
  "content",
  "files_with_matches",
  "count",
]);

function clipMatchLine(text: string): string {
  if (text.length <= MAX_MATCH_LINE_CHARS) return text;
  return `${text.slice(0, MAX_MATCH_LINE_CHARS)}…(+${text.length - MAX_MATCH_LINE_CHARS} chars)`;
}

export const grepDefinition: ToolDefinition = {
  name: "grep",
  description:
    "Search file contents with a regex (defaults to the workspace root). Respects .gitignore for workspace-wide searches; " +
    "passing an explicit file or directory path also searches large files (including multi-GB logs) and ignored targets. " +
    "Narrow with path / glob first; use output_mode=files_with_matches to locate files, " +
    "context to see surrounding lines without a follow-up read_file. " +
    "If the header warns results may be incomplete, narrow the scope instead of rephrasing the pattern.",
  parameters: {
    type: "object",
    properties: {
      pattern: {
        type: "string",
        description: "Pattern (regular expression, matched per line).",
      },
      path: {
        type: "string",
        description: "Optional absolute file or directory to limit the search.",
      },
      glob: {
        type: "string",
        description: `File filter relative to the search root, e.g. "*.ts".`,
      },
      case_insensitive: {
        type: "boolean",
        description: "Case-insensitive match (default false).",
      },
      context: {
        type: "integer",
        description: `Lines of context before and after each match (content mode; 0–${MAX_CONTEXT_LINES}, default 0).`,
        minimum: 0,
        maximum: MAX_CONTEXT_LINES,
      },
      output_mode: {
        type: "string",
        enum: ["content", "files_with_matches", "count"],
        description:
          "content (default): matching lines; files_with_matches: paths, most recently modified first; count: matches per file.",
      },
      head_limit: {
        type: "integer",
        description: `Max matches (content) or files (other modes), default ${DEFAULT_HEAD_LIMIT}.`,
        minimum: 1,
        maximum: MAX_HEAD_LIMIT,
      },
    },
    required: ["pattern"],
  },
  defaultPermissionLevel: 0,
};

export type GrepInput = {
  pattern: string;
  path?: string;
  glob?: string;
  caseInsensitive?: boolean;
  contextLines?: number;
  outputMode?: GrepOutputMode;
  headLimit?: number;
  program?: string;
  disableRipgrep?: boolean;
};

type FileScan = {
  file: CandidateFile;
  shown: string;
  mtimeMs: number;
  matchLines: number[];
  lines: string[];
};

type ReadOutcome =
  | { kind: "text"; text: string; mtimeMs: number }
  | { kind: "skip_large" }
  | { kind: "skip" };

async function readCandidate(
  absolute: string,
  context: ToolExecuteContext,
): Promise<ReadOutcome> {
  if (revalidateToolPath(absolute, context)) return { kind: "skip" };
  try {
    const info = await stat(absolute);
    if (!info.isFile()) return { kind: "skip" };
    if (info.size > MAX_FALLBACK_FILE_BYTES) return { kind: "skip_large" };
    const buf = await readFile(absolute);
    if (buf.includes(0)) return { kind: "skip" };
    return { kind: "text", text: buf.toString("utf8"), mtimeMs: info.mtimeMs };
  } catch {
    return { kind: "skip" };
  }
}

async function isBinaryFile(absolute: string): Promise<boolean> {
  const fh = await open(absolute, "r");
  try {
    const probe = Buffer.allocUnsafe(BINARY_PROBE_BYTES);
    const { bytesRead } = await fh.read(probe, 0, BINARY_PROBE_BYTES, 0);
    return probe.subarray(0, bytesRead).includes(0);
  } finally {
    await fh.close();
  }
}

async function streamScanSingleFile(input: {
  absolute: string;
  shown: string;
  regex: RegExp;
  outputMode: GrepOutputMode;
  contextLines: number;
  headLimit: number;
  signal?: AbortSignal;
}): Promise<
  | {
      cancelled: true;
    }
  | {
      cancelled: false;
      skippedBinary: boolean;
      rows: string[];
      matchCount: number;
      hitLimit: boolean;
    }
> {
  if (await isBinaryFile(input.absolute)) {
    return { cancelled: false, skippedBinary: true, rows: [], matchCount: 0, hitLimit: false };
  }
  const stream = createReadStream(input.absolute, { encoding: "utf8" });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  const rows: string[] = [];
  const beforeRing: Array<{ lineNo: number; text: string }> = [];
  let lineNo = 0;
  let matchCount = 0;
  let hitLimit = false;
  let lastPrintedLine = -1;
  let lastMatchLine = -1;

  const pushRow = (num: number, sepChar: ":" | "-", text: string): void => {
    if (input.contextLines > 0 && rows.length > 0 && num > lastPrintedLine + 1) {
      rows.push("--");
    }
    rows.push(`${input.shown}${sepChar}${num}${sepChar}${clipMatchLine(text)}`);
    lastPrintedLine = num;
  };

  try {
    for await (const line of rl) {
      if (input.signal?.aborted) {
        return { cancelled: true };
      }
      lineNo++;
      const matched = input.regex.test(line);
      if (matched) {
        if (input.outputMode === "content" && matchCount >= input.headLimit) {
          hitLimit = true;
          break;
        }
        matchCount++;
        if (input.outputMode === "files_with_matches") {
          break;
        }
        if (input.outputMode === "content") {
          for (const ctx of beforeRing) {
            if (ctx.lineNo > lastPrintedLine && ctx.lineNo < lineNo) {
              pushRow(ctx.lineNo, "-", ctx.text);
            }
          }
          beforeRing.length = 0;
          pushRow(lineNo, ":", line);
          lastMatchLine = lineNo;
        }
      } else if (input.outputMode === "content" && input.contextLines > 0) {
        if (lastMatchLine !== -1 && lineNo <= lastMatchLine + input.contextLines && lineNo > lastPrintedLine) {
          pushRow(lineNo, "-", line);
        } else if (matchCount < input.headLimit) {
          beforeRing.push({ lineNo, text: line });
          if (beforeRing.length > input.contextLines) beforeRing.shift();
        }
      }
    }
  } finally {
    rl.close();
    stream.destroy();
  }
  return { cancelled: false, skippedBinary: false, rows, matchCount, hitLimit };
}

function symbolIndexHint(input: {
  pattern: string;
  pathPrefix: string;
  workspacePath: string;
  sharedSymbolDb?: SharedSymbolDb;
}): string | null {
  if (input.pattern.length < 2 || !IDENTIFIER_PATTERN.test(input.pattern)) {
    return null;
  }
  const root = workspaceRootAbsolute(input.workspacePath);
  const ownsDb = !input.sharedSymbolDb;
  let db;
  if (input.sharedSymbolDb) {
    db = input.sharedSymbolDb.get();
    if (!db) return null;
  } else {
    try {
      db = openCppSymbolDatabase(cppSymbolDatabasePath(root), { readOnly: true });
    } catch {
      return null;
    }
  }
  try {
    const result = searchCppSymbols(db, {
      query: input.pattern,
      pathPrefix: normalizeSymbolPath(input.pathPrefix),
      limit: SYMBOL_HINT_LIMIT,
    });
    if (result.hits.length === 0) return null;
    return (
      `Symbol index definitions for "${input.pattern}" (no text matches; use the symbols tool for full results):\n` +
      result.hits.map(formatSymbolHit).join("\n")
    );
  } catch {
    if (!ownsDb) input.sharedSymbolDb?.invalidate();
    return null;
  } finally {
    if (ownsDb) db.close();
  }
}

function clampInt(raw: unknown, min: number, max: number): number | undefined {
  let n: number | undefined;
  if (typeof raw === "number" && Number.isFinite(raw)) n = Math.trunc(raw);
  else if (typeof raw === "string" && /^\s*\d+\s*$/.test(raw)) n = Number(raw.trim());
  if (n === undefined) return undefined;
  return Math.min(max, Math.max(min, n));
}

function renderContent(
  scans: FileScan[],
  contextLines: number,
): string[] {
  const rows: string[] = [];
  for (const scan of scans) {
    if (contextLines === 0) {
      for (const idx of scan.matchLines) {
        rows.push(`${scan.shown}:${idx + 1}:${clipMatchLine(scan.lines[idx] ?? "")}`);
      }
      continue;
    }
    const matchSet = new Set(scan.matchLines);
    let lastPrinted = -1;
    for (const idx of scan.matchLines) {
      const from = Math.max(0, idx - contextLines, lastPrinted + 1);
      const to = Math.min(scan.lines.length - 1, idx + contextLines);
      if (rows.length > 0 && (lastPrinted === -1 || from > lastPrinted + 1)) rows.push("--");
      for (let i = from; i <= to; i++) {
        const sepChar = matchSet.has(i) ? ":" : "-";
        rows.push(`${scan.shown}${sepChar}${i + 1}${sepChar}${clipMatchLine(scan.lines[i] ?? "")}`);
      }
      lastPrinted = Math.max(lastPrinted, to);
    }
  }
  return rows;
}

function finalizeGrepOutput(input: {
  pattern: string;
  caseInsensitive: boolean;
  shownRoot: string;
  root: string;
  workspacePath: string;
  outputMode: GrepOutputMode;
  fileCount: number;
  totalMatches: number;
  searchedFiles: number;
  searchedFilesExact: boolean;
  rows: string[];
  notes: string[];
  sharedSymbolDb?: SharedSymbolDb;
}): { text: string; returnCode: number } {
  const countLabel =
    input.outputMode === "files_with_matches"
      ? `${input.fileCount} file(s) with matches`
      : `${input.totalMatches} match(es) in ${input.fileCount} file(s)`;
  const searchedLabel = input.searchedFilesExact
    ? `searched ${input.searchedFiles} file(s)`
    : `searched at least ${input.searchedFiles} file(s)`;
  const headerBase = `grep /${input.pattern}/${input.caseInsensitive ? "i" : ""} in ${input.shownRoot} — ${countLabel}; ${searchedLabel}`;

  if (input.fileCount === 0) {
    const hint = symbolIndexHint({
      pattern: input.pattern,
      pathPrefix: input.root,
      workspacePath: input.workspacePath,
      ...(input.sharedSymbolDb ? { sharedSymbolDb: input.sharedSymbolDb } : {}),
    });
    const header = input.notes.length > 0 ? `${headerBase}\nNote: ${input.notes.join("; ")}` : headerBase;
    return {
      text:
        hint === null
          ? `${header}\n(no matches)`
          : `${header}\n(no matches)\n${hint}`,
      returnCode: ToolReturnCode.Success,
    };
  }

  const lines: string[] = [];
  let used = headerBase.length + 200;
  let truncatedByOutputCap = false;
  for (const row of input.rows) {
    const next = used + 1 + row.length;
    if (next > MAX_OUTPUT_CHARS) {
      truncatedByOutputCap = true;
      break;
    }
    lines.push(row);
    used = next;
  }
  if (truncatedByOutputCap) {
    input.notes.push(`output size limit — showing ${lines.length} of ${input.rows.length} rows`);
  }

  const header = input.notes.length > 0 ? `${headerBase}\nNote: ${input.notes.join("; ")}` : headerBase;
  return {
    text: `${header}\n${lines.join("\n")}`,
    returnCode: ToolReturnCode.Success,
  };
}

async function runGrepFallback(input: {
  pattern: string;
  caseInsensitive: boolean;
  outputMode: GrepOutputMode;
  headLimit: number;
  contextLines: number;
  glob?: string;
  root: string;
  shownRoot: string;
  startIsFile: boolean;
  context: ToolExecuteContext;
  sharedSymbolDb?: SharedSymbolDb;
}): Promise<{ text: string; returnCode: number }> {
  const { context } = input;
  let regex: RegExp;
  try {
    regex = new RegExp(input.pattern, input.caseInsensitive ? "i" : "");
  } catch {
    return {
      text: `Invalid pattern: ${input.pattern}`,
      returnCode: ToolReturnCode.InvalidArguments,
    };
  }

  if (input.startIsFile) {
    if (revalidateToolPath(input.root, context)) {
      return { text: "Permission denied", returnCode: ToolReturnCode.PermissionDenied };
    }
    const streamed = await streamScanSingleFile({
      absolute: input.root,
      shown: input.shownRoot,
      regex,
      outputMode: input.outputMode,
      contextLines: input.contextLines,
      headLimit: input.headLimit,
      ...(context.signal ? { signal: context.signal } : {}),
    });
    if (streamed.cancelled) {
      return { text: "Cancelled", returnCode: ToolReturnCode.Cancelled };
    }
    const notes: string[] = [];
    if (streamed.hitLimit) {
      notes.push(`stopped at head_limit ${input.headLimit} matches`);
    }
    const fileCount = streamed.matchCount > 0 ? 1 : 0;
    let rows: string[];
    if (input.outputMode === "files_with_matches") {
      rows = fileCount > 0 ? [input.shownRoot] : [];
    } else if (input.outputMode === "count") {
      rows = fileCount > 0 ? [`${input.shownRoot}:${streamed.matchCount}`] : [];
    } else {
      rows = streamed.rows;
    }
    return finalizeGrepOutput({
      pattern: input.pattern,
      caseInsensitive: input.caseInsensitive,
      shownRoot: input.shownRoot,
      root: input.root,
      workspacePath: context.workspacePath,
      outputMode: input.outputMode,
      fileCount,
      totalMatches: streamed.matchCount,
      searchedFiles: streamed.skippedBinary ? 0 : 1,
      searchedFilesExact: true,
      rows,
      notes,
      ...(input.sharedSymbolDb ? { sharedSymbolDb: input.sharedSymbolDb } : {}),
    });
  }

  const matcher = input.glob?.trim() ? compileGlob(input.glob) : null;
  const listed = await listCandidateFiles({
    root: input.root,
    matches: matcher,
    ...(context.signal ? { signal: context.signal } : {}),
  });
  if (listed.aborted) {
    return { text: "Cancelled", returnCode: ToolReturnCode.Cancelled };
  }
  const candidates = listed.files;
  const listTruncated = listed.truncated;

  const scans: FileScan[] = [];
  let totalMatches = 0;
  let searchedFiles = 0;
  let skippedLarge = 0;
  let hitLimit = false;

  outer: for (let start = 0; start < candidates.length; start += READ_CONCURRENCY) {
    if (context.signal?.aborted) {
      return { text: "Cancelled", returnCode: ToolReturnCode.Cancelled };
    }
    const batch = candidates.slice(start, start + READ_CONCURRENCY);
    const reads = await Promise.all(batch.map((f) => readCandidate(f.absolute, context)));
    for (let i = 0; i < batch.length; i++) {
      const read = reads[i]!;
      if (read.kind === "skip_large") {
        skippedLarge++;
        continue;
      }
      if (read.kind !== "text") continue;
      searchedFiles++;
      const lines = read.text.split(/\r?\n/);
      const matchLines: number[] = [];
      for (let idx = 0; idx < lines.length; idx++) {
        if (!regex.test(lines[idx] ?? "")) continue;
        if (input.outputMode === "content" && totalMatches >= input.headLimit) {
          hitLimit = true;
          break;
        }
        matchLines.push(idx);
        totalMatches++;
        if (input.outputMode === "files_with_matches") break;
      }
      if (matchLines.length > 0) {
        if (input.outputMode !== "content" && scans.length >= input.headLimit) {
          hitLimit = true;
          break outer;
        }
        scans.push({
          file: batch[i]!,
          shown: displayPath(batch[i]!.absolute),
          mtimeMs: read.mtimeMs,
          matchLines,
          lines: input.outputMode === "content" ? lines : [],
        });
      }
      if (hitLimit) break outer;
    }
  }

  const notes: string[] = [];
  if (hitLimit) {
    notes.push(
      input.outputMode === "content"
        ? `stopped at head_limit ${input.headLimit} matches`
        : `stopped at head_limit ${input.headLimit} files`,
    );
  }
  if (listTruncated) {
    notes.push(
      `only the first ${MAX_CANDIDATE_FILES} files were searched — results may be incomplete; narrow with path or glob`,
    );
  }
  if (skippedLarge > 0) {
    notes.push(`${skippedLarge} file(s) over 1 MB skipped`);
  }

  let rows: string[];
  if (input.outputMode === "files_with_matches") {
    rows = scans
      .slice()
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .map((s) => s.shown);
  } else if (input.outputMode === "count") {
    rows = scans.map((s) => `${s.shown}:${s.matchLines.length}`);
  } else {
    rows = renderContent(scans, input.contextLines);
  }

  return finalizeGrepOutput({
    pattern: input.pattern,
    caseInsensitive: input.caseInsensitive,
    shownRoot: input.shownRoot,
    root: input.root,
    workspacePath: context.workspacePath,
    outputMode: input.outputMode,
    fileCount: scans.length,
    totalMatches,
    searchedFiles,
    searchedFilesExact: true,
    rows,
    notes,
    ...(input.sharedSymbolDb ? { sharedSymbolDb: input.sharedSymbolDb } : {}),
  });
}

export async function runGrep(input: GrepInput & {
  context: ToolExecuteContext;
  ripgrepThreads?: number;
  dirProbeCache?: RipgrepDirProbeCache;
  sharedSymbolDb?: SharedSymbolDb;
}): Promise<{ text: string; returnCode: number }> {
  const { context } = input;
  if (context.signal?.aborted) {
    return { text: "Cancelled", returnCode: ToolReturnCode.Cancelled };
  }

  const outputMode: GrepOutputMode = input.outputMode ?? "content";
  const headLimit = input.headLimit ?? DEFAULT_HEAD_LIMIT;
  const contextLines = outputMode === "content" ? (input.contextLines ?? 0) : 0;
  const caseInsensitive = Boolean(input.caseInsensitive);
  const explicitPath = input.path !== undefined;

  const scopePath = explicitPath
    ? input.path!
    : workspaceRootAbsolute(context.workspacePath);

  const resolved = resolveToolPath(scopePath, {
    workspacePath: context.workspacePath,
    allowOutsideWorkspace: context.fullPermissionsEnabled,
  });
  if (!resolved.ok) {
    return { text: resolved.reason, returnCode: resolved.returnCode };
  }

  const root = resolved.path.absolute;
  const shownRoot = displayPath(root);
  let startIsFile = false;
  try {
    const info = await stat(root);
    if (context.signal?.aborted) {
      return { text: "Cancelled", returnCode: ToolReturnCode.Cancelled };
    }
    startIsFile = info.isFile();
  } catch {
    return {
      text: `Path not found: ${shownRoot}`,
      returnCode: ToolReturnCode.NotFound,
    };
  }

  if (startIsFile) {
    const denied = revalidateToolPath(root, context);
    if (denied) {
      return {
        text: denied.content[0]?.type === "text" ? denied.content[0].text : "Permission denied",
        returnCode: denied.returnCode,
      };
    }
  }

  const rgProgram = input.disableRipgrep
    ? null
    : await resolveAvailableRipgrep(input.program);

  if (rgProgram) {
    const rgOutcome = await runGrepWithRipgrep({
      program: rgProgram,
      pattern: input.pattern,
      root,
      workspacePath: context.workspacePath,
      startIsFile,
      explicitPath,
      ...(input.glob ? { glob: input.glob } : {}),
      caseInsensitive,
      contextLines,
      outputMode,
      headLimit,
      followSymlinks: context.fullPermissionsEnabled,
      validateFile: (absolutePath) => revalidateToolPath(absolutePath, context) === null,
      ...(context.signal ? { signal: context.signal } : {}),
      ...(input.ripgrepThreads !== undefined ? { threads: input.ripgrepThreads } : {}),
      ...(input.dirProbeCache ? { dirProbeCache: input.dirProbeCache } : {}),
    });

    if (rgOutcome.ok) {
      const notes: string[] = [];
      if (rgOutcome.hitLimit) {
        notes.push(
          outputMode === "content"
            ? `stopped at head_limit ${headLimit} matches`
            : `stopped at head_limit ${headLimit} files`,
        );
      }

      let rows: string[];
      if (outputMode === "files_with_matches") {
        rows = rgOutcome.scans.map((s) => s.shown);
      } else if (outputMode === "count") {
        rows = rgOutcome.scans.map((s) => `${s.shown}:${s.matchCount}`);
      } else if (contextLines > 0) {
        rows = [];
        for (const scan of rgOutcome.scans) {
          if (rows.length > 0 && scan.rows.length > 0) rows.push("--");
          rows.push(...scan.rows);
        }
      } else {
        rows = [];
        for (const scan of rgOutcome.scans) {
          rows.push(...scan.rows);
        }
      }

      return finalizeGrepOutput({
        pattern: input.pattern,
        caseInsensitive,
        shownRoot,
        root,
        workspacePath: context.workspacePath,
        outputMode,
        fileCount: rgOutcome.scans.length,
        totalMatches: rgOutcome.totalMatches,
        searchedFiles: rgOutcome.searchedFiles,
        searchedFilesExact: rgOutcome.searchedFilesExact,
        rows,
        notes,
        ...(input.sharedSymbolDb ? { sharedSymbolDb: input.sharedSymbolDb } : {}),
      });
    }

    if (rgOutcome.kind === "cancelled") {
      return { text: "Cancelled", returnCode: ToolReturnCode.Cancelled };
    }
    if (rgOutcome.kind === "invalid_pattern") {
      return { text: rgOutcome.message, returnCode: ToolReturnCode.InvalidArguments };
    }
  }

  return runGrepFallback({
    pattern: input.pattern,
    caseInsensitive,
    outputMode,
    headLimit,
    contextLines,
    ...(input.glob ? { glob: input.glob } : {}),
    root,
    shownRoot,
    startIsFile,
    context,
    ...(input.sharedSymbolDb ? { sharedSymbolDb: input.sharedSymbolDb } : {}),
  });
}

export function readGrepOptions(
  args: Record<string, unknown>,
): Omit<GrepInput, "pattern"> | { error: string } {
  const out: Omit<GrepInput, "pattern"> = {};
  if (typeof args.path === "string" && args.path.trim().length > 0) {
    out.path = args.path;
  }
  if (typeof args.glob === "string" && args.glob.trim().length > 0) {
    out.glob = args.glob.trim();
  }
  if (args.case_insensitive === true || args.case_insensitive === "true") {
    out.caseInsensitive = true;
  }
  if (args.output_mode !== undefined) {
    if (typeof args.output_mode !== "string" || !OUTPUT_MODES.has(args.output_mode)) {
      return { error: 'output_mode must be "content", "files_with_matches" or "count"' };
    }
    out.outputMode = args.output_mode as GrepOutputMode;
  }
  const contextLines = clampInt(args.context, 0, MAX_CONTEXT_LINES);
  if (contextLines !== undefined) out.contextLines = contextLines;
  const headLimit = clampInt(args.head_limit, 1, MAX_HEAD_LIMIT);
  if (headLimit !== undefined) out.headLimit = headLimit;
  return out;
}

export const grepHandler: ToolHandler = async (args, context) => {
  const aborted = abortIfSignaled(context.signal);
  if (aborted) return aborted;

  const pattern = typeof args.pattern === "string" ? args.pattern : null;
  if (pattern === null || pattern.length === 0) {
    return failureResult(
      'Invalid arguments: "pattern" (string) is required.',
      ToolReturnCode.InvalidArguments,
    );
  }
  const options = readGrepOptions(args);
  if ("error" in options) {
    return failureResult(`Invalid arguments: ${options.error}`, ToolReturnCode.InvalidArguments);
  }

  const result = await runGrep({ pattern, ...options, context });
  if (result.returnCode === ToolReturnCode.Cancelled) {
    return cancelledResult(result.text);
  }
  return textResult(result.text, result.returnCode);
};
