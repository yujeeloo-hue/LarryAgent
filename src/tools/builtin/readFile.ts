import { open, stat } from "node:fs/promises";
import { ToolReturnCode } from "../../session/returnCodes.js";
import type { ToolDefinition, ToolHandler } from "../types.js";
import {
  abortIfSignaled,
  displayPath,
  failureResult,
  resolveToolPath,
  revalidateToolPath,
  textResult,
} from "../pathUtil.js";
import {
  FileLockAbortError,
  FileLockTimeoutError,
  withFileLock,
} from "../fileLock.js";

const MAX_BYTES = 128 * 1024;
const MAX_LIMIT = 2000;
const CHUNK_SIZE = 512 * 1024;
const BINARY_PROBE_BYTES = 8 * 1024;
const LARGE_FILE_THRESHOLD_BYTES = 2 * 1024 * 1024;
const INDEX_MIN_FILE_BYTES = 4 * 1024 * 1024;
const INDEX_STRIDE = 4096;
const INDEX_MAX_FILES = 8;

type LineIndexEntry = {
  size: number;
  mtimeMs: number;
  offsets: number[];
  complete: boolean;
  totalLines: number | null;
};

const lineIndexCache = new Map<string, LineIndexEntry>();

export function clearReadFileLineIndexCache(): void {
  lineIndexCache.clear();
}

export function getReadFileLineIndexEntry(
  absolute: string,
): { anchorCount: number; complete: boolean; totalLines: number | null } | null {
  const entry = lineIndexCache.get(absolute);
  if (!entry) return null;
  return {
    anchorCount: entry.offsets.length,
    complete: entry.complete,
    totalLines: entry.totalLines,
  };
}

function getOrCreateLineIndex(
  absolute: string,
  size: number,
  mtimeMs: number,
): LineIndexEntry | null {
  if (size < INDEX_MIN_FILE_BYTES) return null;
  const existing = lineIndexCache.get(absolute);
  if (existing && existing.size === size && existing.mtimeMs === mtimeMs) {
    lineIndexCache.delete(absolute);
    lineIndexCache.set(absolute, existing);
    return existing;
  }
  const created: LineIndexEntry = {
    size,
    mtimeMs,
    offsets: [0],
    complete: false,
    totalLines: null,
  };
  if (lineIndexCache.size >= INDEX_MAX_FILES) {
    const oldest = lineIndexCache.keys().next().value;
    if (oldest !== undefined) lineIndexCache.delete(oldest);
  }
  lineIndexCache.set(absolute, created);
  return created;
}

export const readFileDefinition: ToolDefinition = {
  name: "read_file",
  description:
    "Read a file at an absolute path (optional offset/limit line range).",
  parameters: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "Absolute file path.",
      },
      offset: {
        type: "integer",
        description: "1-based start line (omit to start at line 1).",
        minimum: 1,
      },
      limit: {
        type: "integer",
        description: `Line count from offset (max ${MAX_LIMIT}).`,
        minimum: 1,
        maximum: MAX_LIMIT,
      },
    },
    required: ["path"],
  },
  defaultPermissionLevel: 0,
};

function parsePositiveInt(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) {
    return raw;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      if (n > 0) return n;
    }
  }
  return null;
}

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${bytes} B`;
}

function formatRangedHeader(
  startLine: number,
  endLineInclusive: number,
  totalLines: number | null,
  fileSize: number,
): string {
  if (totalLines !== null) {
    return `Lines ${startLine}-${endLineInclusive} of ${totalLines}`;
  }
  return `Lines ${startLine}-${endLineInclusive} of ${endLineInclusive}+ (${formatFileSize(fileSize)})`;
}

function formatRangedBody(
  lines: string[],
  startLine: number,
  endLineInclusive: number,
  totalLines: number | null,
  fileSize: number,
): string {
  const header = formatRangedHeader(startLine, endLineInclusive, totalLines, fileSize);
  const width = String(endLineInclusive).length;
  const body = lines
    .map((line, i) => {
      const n = String(startLine + i).padStart(width, " ");
      return `${n}|${line}`;
    })
    .join("\n");
  return `${header}\n${body}`;
}

function utf8ByteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

function trimIncompleteUtf8Tail(buf: Buffer): Buffer {
  if (buf.length === 0) return buf;
  let i = buf.length - 1;
  const minCheck = Math.max(0, buf.length - 4);
  while (i >= minCheck && (buf[i]! & 0xc0) === 0x80) {
    i -= 1;
  }
  if (i < minCheck) {
    return buf.subarray(0, minCheck);
  }
  const lead = buf[i]!;
  let expected = 1;
  if ((lead & 0x80) === 0x00) expected = 1;
  else if ((lead & 0xe0) === 0xc0) expected = 2;
  else if ((lead & 0xf0) === 0xe0) expected = 3;
  else if ((lead & 0xf8) === 0xf0) expected = 4;
  else return buf.subarray(0, i);

  if (buf.length - i < expected) {
    return buf.subarray(0, i);
  }
  return buf;
}

function truncateToMaxBytes(text: string, maxBytes: number): {
  text: string;
  truncated: boolean;
} {
  if (utf8ByteLength(text) <= maxBytes) {
    return { text, truncated: false };
  }
  const slice = trimIncompleteUtf8Tail(Buffer.from(text, "utf8").subarray(0, maxBytes));
  return { text: slice.toString("utf8"), truncated: true };
}

async function readFilePrefix(
  absolute: string,
  maxBytes: number,
  fileSize: number,
): Promise<{ text: string; truncated: boolean }> {
  const fh = await open(absolute, "r");
  try {
    if (fileSize <= maxBytes) {
      const buf = await fh.readFile();
      if (buf.includes(0)) {
        throw Object.assign(new Error("binary"), { code: "BINARY" });
      }
      return { text: buf.toString("utf8"), truncated: false };
    }
    const buf = Buffer.allocUnsafe(maxBytes);
    const { bytesRead } = await fh.read(buf, 0, maxBytes, 0);
    const slice = buf.subarray(0, bytesRead);
    if (slice.subarray(0, Math.min(bytesRead, BINARY_PROBE_BYTES)).includes(0)) {
      throw Object.assign(new Error("binary"), { code: "BINARY" });
    }
    return { text: trimIncompleteUtf8Tail(slice).toString("utf8"), truncated: true };
  } finally {
    await fh.close();
  }
}

function decodeLineParts(parts: Buffer[], stripTrailingCr: boolean): string {
  const raw = parts.length === 0 ? Buffer.alloc(0) : parts.length === 1 ? parts[0]! : Buffer.concat(parts);
  const trimmed = stripTrailingCr && raw.length > 0 && raw[raw.length - 1] === 0x0d
    ? raw.subarray(0, raw.length - 1)
    : raw;
  return trimIncompleteUtf8Tail(trimmed).toString("utf8");
}

async function readLineRange(
  absolute: string,
  startLine: number,
  limit: number | undefined,
  maxBytes: number,
  fileSize: number,
  mtimeMs: number,
  signal?: AbortSignal,
): Promise<{
  lines: string[];
  startLine: number;
  endLine: number;
  totalLines: number | null;
  truncatedByBytes: boolean;
}> {
  if (fileSize === 0) {
    return {
      lines: [],
      startLine,
      endLine: startLine - 1,
      totalLines: 0,
      truncatedByBytes: false,
    };
  }

  const indexEntry = getOrCreateLineIndex(absolute, fileSize, mtimeMs);
  if (indexEntry?.complete && indexEntry.totalLines !== null && startLine > indexEntry.totalLines) {
    return {
      lines: [],
      startLine,
      endLine: startLine - 1,
      totalLines: indexEntry.totalLines,
      truncatedByBytes: false,
    };
  }
  const stopEarly = fileSize > LARGE_FILE_THRESHOLD_BYTES;

  let pos = 0;
  let lineNo = 1;
  let binaryChecked = false;

  if (indexEntry && indexEntry.offsets.length > 1) {
    const anchorIdx = Math.min(
      Math.floor((startLine - 1) / INDEX_STRIDE),
      indexEntry.offsets.length - 1,
    );
    if (anchorIdx > 0) {
      pos = indexEntry.offsets[anchorIdx]!;
      lineNo = anchorIdx * INDEX_STRIDE + 1;
      binaryChecked = true;
    }
  }

  const fh = await open(absolute, "r");
  const chunkBuf = Buffer.allocUnsafe(Math.min(CHUNK_SIZE, Math.max(fileSize, 1)));
  const collected: string[] = [];
  let collectedTextBytes = 0;
  let truncatedByBytes = false;
  let doneCollecting = false;
  let stoppedEarly = false;
  let reachedEof = false;
  let lineHasTrailingBytes = false;
  let lineParts: Buffer[] = [];
  let linePartsBytes = 0;
  let lineOverflowed = false;

  const headerReserveBytes = utf8ByteLength(
    formatRangedHeader(startLine, startLine + (limit ?? MAX_LIMIT), null, fileSize),
  ) + 8;

  const commitLine = (text: string): void => {
    const nextCount = collected.length + 1;
    const nextEnd = startLine + nextCount - 1;
    const width = String(nextEnd).length;
    const lineBytes = utf8ByteLength(text);
    const totalBytes =
      headerReserveBytes +
      nextCount * (width + 1) +
      (collectedTextBytes + lineBytes) +
      (nextCount - 1);

    if (totalBytes > maxBytes) {
      if (collected.length === 0) {
        const budget = Math.max(16, maxBytes - headerReserveBytes - width - 1);
        const clipped = truncateToMaxBytes(text, budget).text;
        collected.push(clipped);
        collectedTextBytes += utf8ByteLength(clipped);
      }
      truncatedByBytes = true;
      doneCollecting = true;
      return;
    }

    collected.push(text);
    collectedTextBytes += lineBytes;
    if (limit !== undefined && collected.length >= limit) {
      doneCollecting = true;
    }
  };

  const singleLineByteCap = maxBytes + 16;

  const appendPart = (slice: Buffer): void => {
    if (slice.length === 0 || lineOverflowed) return;
    const remaining = singleLineByteCap - linePartsBytes;
    if (slice.length <= remaining) {
      lineParts.push(Buffer.from(slice));
      linePartsBytes += slice.length;
    } else {
      if (remaining > 0) {
        lineParts.push(Buffer.from(slice.subarray(0, remaining)));
        linePartsBytes += remaining;
      }
      lineOverflowed = true;
    }
  };

  try {
    outer: while (pos < fileSize) {
      if (signal?.aborted) {
        throw Object.assign(new Error("Cancelled"), { code: "ABORT" });
      }
      const toRead = Math.min(chunkBuf.length, fileSize - pos);
      const { bytesRead } = await fh.read(chunkBuf, 0, toRead, pos);
      if (bytesRead <= 0) {
        reachedEof = true;
        break;
      }
      const chunkPos = pos;
      pos += bytesRead;
      const slice = chunkBuf.subarray(0, bytesRead);

      if (!binaryChecked) {
        binaryChecked = true;
        const probeLen = Math.min(bytesRead, BINARY_PROBE_BYTES);
        if (slice.subarray(0, probeLen).includes(0)) {
          if (indexEntry) lineIndexCache.delete(absolute);
          throw Object.assign(new Error("binary"), { code: "BINARY" });
        }
      }

      let cursor = 0;
      while (cursor < bytesRead) {
        const nl = slice.indexOf(0x0a, cursor);
        if (nl === -1) {
          lineHasTrailingBytes = true;
          if (!doneCollecting && lineNo >= startLine) {
            appendPart(slice.subarray(cursor, bytesRead));
            if (lineOverflowed) {
              commitLine(decodeLineParts(lineParts, false));
              lineParts = [];
              linePartsBytes = 0;
              lineOverflowed = false;
              if (stopEarly) {
                stoppedEarly = true;
                break outer;
              }
            }
          }
          break;
        }

        if (!doneCollecting && lineNo >= startLine) {
          appendPart(slice.subarray(cursor, nl));
          commitLine(decodeLineParts(lineParts, true));
          lineParts = [];
          linePartsBytes = 0;
          lineOverflowed = false;
        }

        lineHasTrailingBytes = false;
        cursor = nl + 1;
        const nextBytePos = chunkPos + cursor;
        lineNo += 1;

        if (indexEntry && nextBytePos < fileSize && (lineNo - 1) % INDEX_STRIDE === 0) {
          const slot = (lineNo - 1) / INDEX_STRIDE;
          if (slot === indexEntry.offsets.length) {
            indexEntry.offsets.push(nextBytePos);
          }
        }

        if (doneCollecting && stopEarly) {
          stoppedEarly = true;
          break outer;
        }
      }
    }

    if (!stoppedEarly && pos >= fileSize) {
      reachedEof = true;
    }

    let exactTotalLines: number | null = indexEntry?.complete ? indexEntry.totalLines : null;
    if (reachedEof) {
      if (lineHasTrailingBytes) {
        if (!doneCollecting && lineNo >= startLine) {
          commitLine(decodeLineParts(lineParts, true));
        }
        exactTotalLines = lineNo;
      } else {
        exactTotalLines = lineNo - 1;
      }
      if (indexEntry) {
        indexEntry.complete = true;
        indexEntry.totalLines = exactTotalLines;
      }
    }

    const endLine =
      collected.length === 0 ? startLine - 1 : startLine + collected.length - 1;

    return {
      lines: collected,
      startLine,
      endLine,
      totalLines: exactTotalLines,
      truncatedByBytes,
    };
  } finally {
    await fh.close();
  }
}

export const readFileHandler: ToolHandler = async (args, context) => {
  const aborted = abortIfSignaled(context.signal);
  if (aborted) return aborted;

  const pathArg = typeof args.path === "string" ? args.path : null;
  if (pathArg === null) {
    return failureResult(
      'Invalid arguments: "path" (absolute string) is required.',
      ToolReturnCode.InvalidArguments,
    );
  }

  const hasOffset = args.offset !== undefined && args.offset !== null;
  const hasLimit = args.limit !== undefined && args.limit !== null;

  let offset: number | undefined;
  let limit: number | undefined;

  if (hasOffset) {
    const parsed = parsePositiveInt(args.offset);
    if (parsed === null) {
      return failureResult(
        'Invalid arguments: "offset" must be a positive integer (1-based line).',
        ToolReturnCode.InvalidArguments,
      );
    }
    offset = parsed;
  }

  if (hasLimit) {
    const parsed = parsePositiveInt(args.limit);
    if (parsed === null) {
      return failureResult(
        'Invalid arguments: "limit" must be a positive integer.',
        ToolReturnCode.InvalidArguments,
      );
    }
    if (parsed > MAX_LIMIT) {
      return failureResult(
        `Invalid arguments: "limit" max is ${MAX_LIMIT}.`,
        ToolReturnCode.InvalidArguments,
      );
    }
    limit = parsed;
  }

  const ranged = offset !== undefined || limit !== undefined;

  const resolved = resolveToolPath(pathArg, {
    workspacePath: context.workspacePath,
    allowOutsideWorkspace: context.fullPermissionsEnabled,
  });
  if (!resolved.ok) {
    return failureResult(resolved.reason, resolved.returnCode);
  }

  const shown = displayPath(resolved.path.absolute);

  try {
    return await withFileLock(
      resolved.path.absolute,
      "read",
      { signal: context.signal },
      async () => {
        const denied = revalidateToolPath(resolved.path.absolute, context);
        if (denied) return denied;
        const info = await stat(resolved.path.absolute);
        const abortedAfterStat = abortIfSignaled(context.signal);
        if (abortedAfterStat) return abortedAfterStat;

        if (!info.isFile()) {
          return failureResult(
            `Not a file: ${shown}`,
            ToolReturnCode.InvalidArguments,
          );
        }

        const deniedAfterStat = revalidateToolPath(resolved.path.absolute, context);
        if (deniedAfterStat) return deniedAfterStat;

        if (!ranged) {
          const { text, truncated } = await readFilePrefix(
            resolved.path.absolute,
            MAX_BYTES,
            info.size,
          );
          const abortedAfterRead = abortIfSignaled(context.signal);
          if (abortedAfterRead) return abortedAfterRead;

          if (!truncated) {
            return textResult(text, ToolReturnCode.Success);
          }
          return textResult(
            `${text}\n\n[Truncated: returned first ${MAX_BYTES} bytes of ${info.size}-byte file (${formatFileSize(info.size)}). Use grep to locate lines or read_file with offset/limit to read a specific range.]`,
            ToolReturnCode.Success,
          );
        }

        const startLine = offset ?? 1;
        const range = await readLineRange(
          resolved.path.absolute,
          startLine,
          limit,
          MAX_BYTES,
          info.size,
          info.mtimeMs,
          context.signal,
        );
        const abortedAfterRead = abortIfSignaled(context.signal);
        if (abortedAfterRead) return abortedAfterRead;

        if (range.totalLines !== null && startLine > range.totalLines) {
          return textResult(
            `Lines none (offset ${startLine} beyond end; file has ${range.totalLines} line${range.totalLines === 1 ? "" : "s"})`,
            ToolReturnCode.Success,
          );
        }

        let body = formatRangedBody(
          range.lines,
          range.startLine,
          range.endLine,
          range.totalLines,
          info.size,
        );
        if (range.truncatedByBytes) {
          body += `\n\n[Truncated: returned content capped at ${MAX_BYTES} bytes]`;
        }
        const clamped = truncateToMaxBytes(body, MAX_BYTES + 128);
        return textResult(clamped.text, ToolReturnCode.Success);
      },
    );
  } catch (err) {
    if (err instanceof FileLockAbortError) {
      return failureResult("Cancelled", ToolReturnCode.Cancelled);
    }
    if (err instanceof FileLockTimeoutError) {
      return failureResult(
        `${shown} is being written; timed out waiting for the write to finish. Retry shortly.`,
        ToolReturnCode.GenericFailure,
      );
    }
    const code =
      err && typeof err === "object" && "code" in err
        ? String((err as { code: unknown }).code)
        : "";
    if (code === "BINARY") {
      return failureResult(
        `Refusing to read binary file: ${shown}`,
        ToolReturnCode.InvalidArguments,
      );
    }
    if (code === "ABORT" || code === "ERR_STREAM_PREMATURE_CLOSE") {
      return failureResult("Cancelled", ToolReturnCode.Cancelled);
    }
    if (code === "ENOENT") {
      return failureResult(`File not found: ${shown}`, ToolReturnCode.NotFound);
    }
    const message = err instanceof Error ? err.message : String(err);
    return failureResult(message, ToolReturnCode.GenericFailure);
  }
};
