import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { ToolReturnCode } from "../../session/returnCodes.js";
import type { JsonObject, ToolExecuteContext } from "../types.js";
import {
  batchSearchHandler,
  resolveBatchGrepConcurrency,
} from "./batchSearch.js";
import { openCppSymbolDatabase } from "../../main/cppSymbols/db.js";
import { cppSymbolDatabasePath } from "../../main/cppSymbols/paths.js";
import { scanCppSymbolDatabase } from "../../main/cppSymbols/scanWorkspace.js";

let TMP = "";

before(async () => {
  TMP = mkdtempSync(join(tmpdir(), "jb-batchsearch-"));
  mkdirSync(join(TMP, "src"), { recursive: true });
  writeFileSync(
    join(TMP, "src", "turnHost.ts"),
    `export class TurnHost {
  start(root: string): void {}
}
export function createTurnHost(): TurnHost {
  return new TurnHost();
}
`,
  );
  writeFileSync(join(TMP, "notes.txt"), "createTurnHost is mentioned here\n");
  const db = openCppSymbolDatabase(cppSymbolDatabasePath(TMP));
  try {
    await scanCppSymbolDatabase({ db, root: TMP });
  } finally {
    db.close();
  }
});

after(() => {
  rmSync(TMP, { recursive: true, force: true });
});

function ctx(overrides?: Partial<ToolExecuteContext>): ToolExecuteContext {
  return {
    workspacePath: TMP,
    fullPermissionsEnabled: true,
    sessionId: "batchsearch-test",
    toolCallId: "call_batchsearch_1",
    ...overrides,
  };
}

async function text(
  args: JsonObject,
  overrides?: Partial<ToolExecuteContext>,
): Promise<{ text: string; code: number }> {
  const result = await batchSearchHandler(args, ctx(overrides));
  const body = result.content
    .filter((p) => p.type === "text")
    .map((p) => (p.type === "text" ? p.text : ""))
    .join("\n");
  return { text: body, code: result.returnCode };
}

describe("batch_search", () => {
  it("mixes a content grep with a symbol-index lookup in one call", async () => {
    const { text: out, code } = await text({
      queries: [
        { pattern: "mentioned here" },
        { symbols: "createTurnHost" },
      ],
    });
    assert.equal(code, ToolReturnCode.Success);
    assert.match(out, /===== mentioned here =====/);
    assert.match(out, /notes\.txt:\d+:/);
    assert.match(out, /===== symbols:"createTurnHost" =====/);
    assert.match(out, /function createTurnHost: TurnHost/);
  });

  it("passes kind and path filters through to the symbol query", async () => {
    const { text: out, code } = await text({
      queries: [{ symbols: "turnhost", kind: "function" }],
    });
    assert.equal(code, ToolReturnCode.Success);
    assert.match(out, /===== symbols:"turnhost" kind=function =====/);
    assert.match(out, /function createTurnHost/);
    assert.doesNotMatch(out, /class TurnHost/);
  });

  it("rejects queries with neither pattern nor symbols", async () => {
    const { text: out, code } = await text({ queries: [{ path: TMP }] });
    assert.equal(code, ToolReturnCode.GenericFailure);
    assert.match(out, /===== invalid query =====/);
    assert.match(out, /pattern or symbols \(string\) required/);
  });

  it("rejects queries with both pattern and symbols", async () => {
    const { text: out, code } = await text({
      queries: [{ pattern: "x", symbols: "TurnHost" }],
    });
    assert.equal(code, ToolReturnCode.GenericFailure);
    assert.match(out, /provide only one of pattern or symbols/);
  });

  it("keeps plain grep queries working (legacy shape)", async () => {
    const { text: out, code } = await text({
      queries: [{ pattern: "TurnHost", path: join(TMP, "src") }],
    });
    assert.equal(code, ToolReturnCode.Success);
    assert.match(out, /===== TurnHost @ .*src =====/);
    assert.match(out, /turnHost\.ts:\d+:/);
  });

  it("preserves exact section order across concurrent grep, symbols, and invalid queries", async () => {
    const { text: out, code } = await text({
      queries: [
        { pattern: "mentioned here" },
        { symbols: "TurnHost", kind: "class" },
        { pattern: "start\\(root" },
        { path: TMP },
        { symbols: "createTurnHost", kind: "function" },
        { pattern: "new TurnHost" },
      ],
    });
    assert.equal(code, ToolReturnCode.GenericFailure);
    const headers = [...out.matchAll(/^===== .+ =====$/gm)].map((m) => m[0]);
    assert.deepEqual(headers, [
      "===== mentioned here =====",
      '===== symbols:"TurnHost" kind=class =====',
      "===== start\\(root =====",
      "===== invalid query =====",
      '===== symbols:"createTurnHost" kind=function =====',
      "===== new TurnHost =====",
    ]);
    assert.match(out, /notes\.txt:1:createTurnHost is mentioned here/);
    assert.match(out, /class TurnHost/);
    assert.match(out, /function createTurnHost: TurnHost/);
    assert.match(out, /turnHost\.ts:4:/);
  });

  it("shares read-only symbol db across multiple symbol queries and zero-hit grep hints", async () => {
    const { text: out, code } = await text({
      queries: [
        { symbols: "TurnHost" },
        { symbols: "createTurnHost" },
        { pattern: "createturnhost" },
        { pattern: "TurnHost" },
      ],
    });
    assert.equal(code, ToolReturnCode.Success);
    assert.match(out, /Symbol index definitions for "createturnhost"/);
    assert.match(out, /function createTurnHost: TurnHost/);
    assert.match(out, /turnHost\.ts:1:/);
  });

  it("handles missing symbol index cleanly across multiple symbol queries", async () => {
    const empty = mkdtempSync(join(tmpdir(), "jb-batchsearch-empty-"));
    try {
      writeFileSync(join(empty, "a.txt"), "hello world\n");
      const { text: out, code } = await text(
        {
          queries: [
            { symbols: "FooBar" },
            { pattern: "hello" },
            { symbols: "BazQux" },
          ],
        },
        { workspacePath: empty },
      );
      assert.equal(code, ToolReturnCode.Success);
      assert.equal(
        (out.match(/no symbol index for this workspace yet/g) ?? []).length,
        2,
      );
      assert.match(out, /a\.txt:1:hello world/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it("returns Cancelled when signal is already aborted", async () => {
    const ac = new AbortController();
    ac.abort();
    const { code } = await text(
      { queries: [{ pattern: "TurnHost" }, { symbols: "createTurnHost" }] },
      { signal: ac.signal },
    );
    assert.equal(code, ToolReturnCode.Cancelled);
  });

  it("scales bounded grep concurrency and ripgrep -j threads by CPU count", () => {
    assert.deepEqual(resolveBatchGrepConcurrency(0, 16), {
      concurrency: 0,
      ripgrepThreads: undefined,
    });
    assert.deepEqual(resolveBatchGrepConcurrency(1, 16), {
      concurrency: 1,
      ripgrepThreads: undefined,
    });
    assert.deepEqual(resolveBatchGrepConcurrency(4, 2), {
      concurrency: 1,
      ripgrepThreads: undefined,
    });
    assert.deepEqual(resolveBatchGrepConcurrency(4, 4), {
      concurrency: 2,
      ripgrepThreads: 2,
    });
    assert.deepEqual(resolveBatchGrepConcurrency(6, 8), {
      concurrency: 4,
      ripgrepThreads: 2,
    });
    assert.deepEqual(resolveBatchGrepConcurrency(2, 32), {
      concurrency: 2,
      ripgrepThreads: 12,
    });
    assert.deepEqual(resolveBatchGrepConcurrency(10, 32), {
      concurrency: 6,
      ripgrepThreads: 5,
    });
  });
});
