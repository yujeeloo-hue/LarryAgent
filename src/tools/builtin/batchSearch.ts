import { availableParallelism } from "node:os";
import { ToolReturnCode } from "../../session/returnCodes.js";
import type {
  JsonObject,
  ToolDefinition,
  ToolExecuteContext,
  ToolHandler,
} from "../types.js";
import {
  abortIfSignaled,
  cancelledResult,
  failureResult,
  textResult,
} from "../pathUtil.js";
import { readGrepOptions, runGrep, type GrepInput } from "./grep.js";
import { createRipgrepDirProbeCache } from "./grepRipgrep.js";
import { createSharedSymbolDb, runSymbolSearch } from "./symbols.js";

const MAX_QUERIES = 10;
const MAX_GREP_CONCURRENCY = 6;
const RIPGREP_DEFAULT_MAX_THREADS = 12;

export function resolveBatchGrepConcurrency(
  grepQueryCount: number,
  cpuCount: number = availableParallelism(),
): { concurrency: number; ripgrepThreads: number | undefined } {
  if (grepQueryCount <= 0) {
    return { concurrency: 0, ripgrepThreads: undefined };
  }
  if (grepQueryCount === 1) {
    return { concurrency: 1, ripgrepThreads: undefined };
  }
  const safeCpus = Math.max(1, Math.floor(cpuCount));
  const maxConcurrency = Math.max(
    1,
    Math.min(MAX_GREP_CONCURRENCY, Math.floor(safeCpus / 2)),
  );
  const concurrency = Math.min(grepQueryCount, maxConcurrency);
  if (concurrency <= 1) {
    return { concurrency: 1, ripgrepThreads: undefined };
  }
  const ripgrepThreads = Math.max(
    1,
    Math.min(RIPGREP_DEFAULT_MAX_THREADS, Math.floor(safeCpus / concurrency)),
  );
  return { concurrency, ripgrepThreads };
}

export const batchSearchDefinition: ToolDefinition = {
  name: "batch_search",
  description:
    "Run multiple searches in one call: content greps ({pattern}) and " +
    "symbol-index lookups ({symbols}), mixed freely.",
  parameters: {
    type: "object",
    properties: {
      queries: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          properties: {
            pattern: {
              type: "string",
              description:
                "Content regex (JavaScript RegExp) — references and arbitrary text.",
            },
            symbols: {
              type: "string",
              description:
                "Symbol name over the workspace symbol index (C++/TS/JS/CSS definitions, e.g. createTurnHost, .toolbar) — 'where is X defined'.",
            },
            kind: {
              type: "string",
              description:
                'Optional symbol kind filter: "class" | "interface" | "struct" | "enum" | "type" | "function" | "variable" (symbols queries only).',
            },
            path: {
              type: "string",
              description: "Optional absolute path to limit this query.",
            },
            glob: {
              type: "string",
              description:
                'Optional file filter relative to the search root, e.g. "*.ts" (pattern queries only).',
            },
            case_insensitive: {
              type: "boolean",
              description: "Case-insensitive match (pattern queries only).",
            },
            output_mode: {
              type: "string",
              enum: ["content", "files_with_matches", "count"],
              description: "Same as grep (pattern queries only).",
            },
          },
          additionalProperties: false,
          description:
            "Provide exactly one of pattern (content grep) or symbols (index lookup) per query.",
        },
        description: "Search queries to run.",
      },
    },
    required: ["queries"],
  },
  defaultPermissionLevel: 0,
};

type BatchQuery =
  | ({ mode: "grep"; pattern: string } & Omit<GrepInput, "pattern">)
  | { mode: "symbols"; query: string; kind?: string; path?: string };

function readQuery(
  value: unknown,
): { query: BatchQuery } | { error: string } {
  if (!value || typeof value !== "object") {
    return { error: "each query must be an object" };
  }
  const obj = value as JsonObject;
  const hasPattern =
    typeof obj.pattern === "string" && obj.pattern.length > 0;
  const hasSymbols =
    typeof obj.symbols === "string" && obj.symbols.trim().length > 0;
  if (hasPattern && hasSymbols) {
    return { error: "provide only one of pattern or symbols per query" };
  }
  if (!hasPattern && !hasSymbols) {
    return { error: "pattern or symbols (string) required" };
  }
  const path =
    typeof obj.path === "string" && obj.path.trim().length > 0
      ? obj.path
      : undefined;

  if (hasPattern) {
    const options = readGrepOptions({
      path: obj.path,
      glob: obj.glob,
      case_insensitive: obj.case_insensitive,
      output_mode: obj.output_mode,
    });
    if ("error" in options) return { error: options.error };
    return { query: { mode: "grep", pattern: obj.pattern as string, ...options } };
  }
  const query = { mode: "symbols" as const, query: (obj.symbols as string).trim(), ...(path !== undefined ? { path } : {}) };
  if (typeof obj.kind === "string" && obj.kind.trim().length > 0) {
    return { query: { ...query, kind: obj.kind.trim() } };
  }
  return { query };
}

function sectionLabel(query: BatchQuery): string {
  if (query.mode === "grep") {
    const bits = [query.pattern];
    if (query.glob) bits.push(`glob=${query.glob}`);
    if (query.path) bits.push(`@ ${query.path}`);
    return bits.join(" ");
  }
  const bits = [`symbols:"${query.query}"`];
  if (query.kind) bits.push(`kind=${query.kind}`);
  if (query.path) bits.push(`@ ${query.path}`);
  return bits.join(" ");
}

export const batchSearchHandler: ToolHandler = async (args, context) => {
  const aborted = abortIfSignaled(context.signal);
  if (aborted) return aborted;

  const queriesRaw = args.queries;
  if (!Array.isArray(queriesRaw)) {
    return failureResult(
      'Invalid arguments: "queries" (array) is required.',
      ToolReturnCode.InvalidArguments,
    );
  }
  if (queriesRaw.length === 0) {
    return failureResult(
      'Invalid arguments: "queries" must contain at least one query.',
      ToolReturnCode.InvalidArguments,
    );
  }
  if (queriesRaw.length > MAX_QUERIES) {
    return failureResult(
      `Too many queries (${queriesRaw.length}; max ${MAX_QUERIES}).`,
      ToolReturnCode.InvalidArguments,
    );
  }

  const sections: string[] = new Array<string>(queriesRaw.length);
  let anyFailure = false;

  type GrepTask = {
    index: number;
    query: Extract<BatchQuery, { mode: "grep" }>;
  };
  type SymbolTask = {
    index: number;
    query: Extract<BatchQuery, { mode: "symbols" }>;
  };

  const grepTasks: GrepTask[] = [];
  const symbolTasks: SymbolTask[] = [];

  for (let i = 0; i < queriesRaw.length; i += 1) {
    const parsed = readQuery(queriesRaw[i]);
    if ("error" in parsed) {
      anyFailure = true;
      sections[i] = `===== invalid query =====\nERROR: ${parsed.error}`;
      continue;
    }
    if (parsed.query.mode === "grep") {
      grepTasks.push({ index: i, query: parsed.query });
    } else {
      symbolTasks.push({ index: i, query: parsed.query });
    }
  }

  const batchAbort = new AbortController();
  const onParentAbort = () => batchAbort.abort();
  if (context.signal) {
    if (context.signal.aborted) batchAbort.abort();
    else context.signal.addEventListener("abort", onParentAbort, { once: true });
  }

  const taskContext: ToolExecuteContext = {
    ...context,
    signal: batchAbort.signal,
  };
  const dirProbeCache =
    grepTasks.length > 0 ? createRipgrepDirProbeCache() : undefined;
  const sharedSymbolDb = createSharedSymbolDb(context.workspacePath);
  const { concurrency, ripgrepThreads } = resolveBatchGrepConcurrency(
    grepTasks.length,
  );

  let cancelledText: string | null = null;
  let nextGrep = 0;

  const runGrepWorker = async (): Promise<void> => {
    while (!batchAbort.signal.aborted) {
      const cursor = nextGrep;
      if (cursor >= grepTasks.length) break;
      nextGrep += 1;
      const task = grepTasks[cursor]!;
      const { mode: _mode, ...grepInput } = task.query;
      const result = await runGrep({
        ...grepInput,
        context: taskContext,
        ...(dirProbeCache ? { dirProbeCache } : {}),
        sharedSymbolDb,
        ...(ripgrepThreads !== undefined ? { ripgrepThreads } : {}),
      });
      if (result.returnCode === ToolReturnCode.Cancelled) {
        if (cancelledText === null) cancelledText = result.text;
        batchAbort.abort();
        return;
      }
      if (result.returnCode !== ToolReturnCode.Success) {
        anyFailure = true;
      }
      sections[task.index] = `===== ${sectionLabel(task.query)} =====\n${result.text}`;
    }
  };

  const runSymbolTasks = async (): Promise<void> => {
    for (const task of symbolTasks) {
      if (batchAbort.signal.aborted) break;
      const result = await runSymbolSearch({
        query: task.query.query,
        kind: task.query.kind,
        path: task.query.path,
        context: taskContext,
        sharedDb: sharedSymbolDb,
      });
      if (result.returnCode !== ToolReturnCode.Success) {
        anyFailure = true;
      }
      sections[task.index] = `===== ${sectionLabel(task.query)} =====\n${result.text}`;
    }
  };

  try {
    const tasks: Array<Promise<void>> = [];
    for (let i = 0; i < concurrency; i += 1) {
      tasks.push(runGrepWorker());
    }
    if (symbolTasks.length > 0) {
      tasks.push(runSymbolTasks());
    }
    const guarded = tasks.map((task) =>
      task.catch((err) => {
        batchAbort.abort();
        throw err;
      }),
    );
    const settled = await Promise.allSettled(guarded);
    const rejected = settled.find(
      (item): item is PromiseRejectedResult => item.status === "rejected",
    );
    if (rejected) throw rejected.reason;
  } finally {
    context.signal?.removeEventListener("abort", onParentAbort);
    sharedSymbolDb.close();
  }

  if (cancelledText !== null) {
    return cancelledResult(cancelledText);
  }
  const finalAbort = abortIfSignaled(context.signal);
  if (finalAbort) return finalAbort;

  return textResult(
    sections.join("\n\n"),
    anyFailure ? ToolReturnCode.GenericFailure : ToolReturnCode.Success,
  );
};
