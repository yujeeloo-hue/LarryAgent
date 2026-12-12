import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { execGit } from "../../git/execGit.js";
import { ToolReturnCode } from "../../session/returnCodes.js";
import type { ToolExecuteContext } from "../types.js";
import { runGrep } from "./grep.js";
import { toRipgrepGlob } from "./grepRipgrep.js";
import { openCppSymbolDatabase } from "../../main/cppSymbols/db.js";
import { cppSymbolDatabasePath } from "../../main/cppSymbols/paths.js";
import { scanCppSymbolDatabase } from "../../main/cppSymbols/scanWorkspace.js";

let TMP = "";

before(async () => {
  TMP = mkdtempSync(join(tmpdir(), "jb-greptest-"));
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

function ctx(workspacePath = TMP): ToolExecuteContext {
  return {
    workspacePath,
    fullPermissionsEnabled: true,
    sessionId: "grep-test",
    toolCallId: "call_grep_1",
  };
}

describe("grep zero-hit symbol fallback", () => {
  it("appends symbol-index definitions when an identifier has no text matches", async () => {
    const result = await runGrep({ pattern: "createturnhost", context: ctx() });
    assert.equal(result.returnCode, ToolReturnCode.Success);
    assert.match(result.text, /0 match\(es\)/);
    assert.match(result.text, /\(no matches\)/);
    assert.match(result.text, /Symbol index definitions for "createturnhost"/);
    assert.match(result.text, /function createTurnHost/);
  });

  it("stays untouched for regex-shaped patterns and unknown identifiers", async () => {
    const regex = await runGrep({ pattern: "createTurnHost\\(", context: ctx() });
    assert.equal(regex.returnCode, ToolReturnCode.Success);
    assert.doesNotMatch(regex.text, /Symbol index/);

    const unknown = await runGrep({ pattern: "qqqNothing", context: ctx() });
    assert.equal(unknown.returnCode, ToolReturnCode.Success);
    assert.doesNotMatch(unknown.text, /Symbol index/);
    assert.match(unknown.text, /\(no matches\)/);
  });

  it("never triggers when text matches exist", async () => {
    const result = await runGrep({ pattern: "TurnHost", context: ctx() });
    assert.equal(result.returnCode, ToolReturnCode.Success);
    assert.match(result.text, /match\(es\)/);
    assert.doesNotMatch(result.text, /Symbol index/);
  });

  it("skips the hint entirely in workspaces without a symbol index", async () => {
    const empty = mkdtempSync(join(tmpdir(), "jb-greptest-empty-"));
    try {
      writeFileSync(join(empty, "a.txt"), "hello\n");
      const result = await runGrep({ pattern: "NothingHere", context: ctx(empty) });
      assert.equal(result.returnCode, ToolReturnCode.Success);
      assert.match(result.text, /\(no matches\)/);
      assert.doesNotMatch(result.text, /Symbol index/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe("grep options", () => {
  let ROOT = "";

  before(() => {
    ROOT = mkdtempSync(join(tmpdir(), "jb-grepopts-"));
    mkdirSync(join(ROOT, "src"), { recursive: true });
    mkdirSync(join(ROOT, "node_modules", "dep"), { recursive: true });
    writeFileSync(
      join(ROOT, "src", "a.ts"),
      ["one", "two", "Needle here", "four", "five", "six", "needle again", "eight"].join("\n"),
    );
    writeFileSync(join(ROOT, "src", "b.md"), "needle in markdown\n");
    writeFileSync(join(ROOT, "node_modules", "dep", "index.ts"), "needle\n");
  });

  after(() => {
    rmSync(ROOT, { recursive: true, force: true });
  });

  it("reports match and file counts plus searched files in the header", async () => {
    const result = await runGrep({ pattern: "needle", context: ctx(ROOT) });
    assert.match(result.text, /— 2 match\(es\) in 2 file\(s\); searched 2 file\(s\)/);
    assert.doesNotMatch(result.text, /node_modules/);
  });

  it("filters by glob and folds case on request", async () => {
    const result = await runGrep({
      pattern: "needle",
      glob: "*.ts",
      caseInsensitive: true,
      context: ctx(ROOT),
    });
    assert.match(result.text, /— 2 match\(es\) in 1 file\(s\)/);
    assert.match(result.text, /a\.ts:3:Needle here/);
    assert.doesNotMatch(result.text, /b\.md/);
  });

  it("renders context lines rg-style with group separators", async () => {
    const result = await runGrep({
      pattern: "needle",
      glob: "src/*.ts",
      caseInsensitive: true,
      contextLines: 1,
      context: ctx(ROOT),
    });
    const body = result.text
      .split("\n")
      .slice(1)
      .map((row) => row.replace(/^.*\/src\//, ""));
    assert.deepEqual(body, [
      "a.ts-2-two",
      "a.ts:3:Needle here",
      "a.ts-4-four",
      "--",
      "a.ts-6-six",
      "a.ts:7:needle again",
      "a.ts-8-eight",
    ]);
  });

  it("lists files only and stops at head_limit with a note", async () => {
    const files = await runGrep({
      pattern: "needle",
      outputMode: "files_with_matches",
      caseInsensitive: true,
      context: ctx(ROOT),
    });
    assert.match(files.text, /2 file\(s\) with matches/);
    assert.doesNotMatch(files.text, /:\d+:/);

    const limited = await runGrep({
      pattern: "needle",
      caseInsensitive: true,
      headLimit: 1,
      context: ctx(ROOT),
    });
    assert.match(limited.text, /stopped at head_limit 1 matches/);
  });
});

describe("grep large logs, ignored targets, pcre2, and fallback", () => {
  let ROOT = "";
  let BIG_LOG = "";

  before(async () => {
    ROOT = mkdtempSync(join(tmpdir(), "jb-greplarge-"));
    await execGit(ROOT, ["init", "--quiet"]);
    writeFileSync(join(ROOT, "Game.uproject"), "{}");
    writeFileSync(join(ROOT, ".gitignore"), "Saved/\n*.log\n");
    mkdirSync(join(ROOT, "Source"), { recursive: true });
    mkdirSync(join(ROOT, "Saved", "Logs"), { recursive: true });
    writeFileSync(join(ROOT, "Source", "Main.cpp"), "void Main() { int x = 1; }\n");

    BIG_LOG = join(ROOT, "Saved", "Logs", "Game.log");
    const chunks: string[] = [];
    const filler = `[2026.12.03-14.00.00:000][  1]LogTemp: Display: Normal tick payload ${"x".repeat(120)}\n`;
    for (let i = 1; i <= 25000; i++) {
      if (i === 5000) {
        chunks.push("[2026.12.03-14.01.00:000][5000]LogNet: Error: FATAL_CRASH_ALPHA code=42\n");
      } else if (i === 15000) {
        chunks.push(`[2026.12.03-14.02.00:000][15000]LogNet: Error: FATAL_CRASH_BETA dump=${"A".repeat(40000)}\n`);
      } else if (i === 24990) {
        chunks.push("[2026.12.03-14.03.00:000][24990]LogNet: Error: FATAL_CRASH_GAMMA dup=dup\n");
      } else {
        chunks.push(filler);
      }
    }
    writeFileSync(BIG_LOG, chunks.join(""));
  });

  after(() => {
    rmSync(ROOT, { recursive: true, force: true });
  });

  it("normalizes glob patterns for ripgrep consistently with compileGlob", () => {
    assert.equal(toRipgrepGlob("*.ts"), "*.ts");
    assert.equal(toRipgrepGlob("./src/*.ts"), "/src/*.ts");
    assert.equal(toRipgrepGlob("/src/sub/"), "/src/sub/**");
    assert.equal(toRipgrepGlob("**/Game*.log"), "**/Game*.log");
  });

  it("searches a >3MB log file directly across content, context, count, and files_with_matches modes", async () => {
    const content = await runGrep({
      pattern: "FATAL_CRASH_",
      path: BIG_LOG,
      contextLines: 1,
      context: ctx(ROOT),
    });
    assert.equal(content.returnCode, ToolReturnCode.Success);
    assert.match(content.text, /3 match\(es\) in 1 file\(s\)/);
    assert.match(content.text, /:5000:.*FATAL_CRASH_ALPHA/);
    assert.match(content.text, /-4999-/);
    assert.match(content.text, /-5001-/);
    assert.match(content.text, /:15000:.*FATAL_CRASH_BETA/);
    assert.match(content.text, /:24990:.*FATAL_CRASH_GAMMA/);

    const count = await runGrep({
      pattern: "FATAL_CRASH_",
      path: BIG_LOG,
      outputMode: "count",
      context: ctx(ROOT),
    });
    assert.equal(count.returnCode, ToolReturnCode.Success);
    assert.match(count.text, /3 match\(es\) in 1 file\(s\)/);
    assert.match(count.text, /Game\.log:3$/m);

    const filesOnly = await runGrep({
      pattern: "FATAL_CRASH_",
      path: BIG_LOG,
      outputMode: "files_with_matches",
      context: ctx(ROOT),
    });
    assert.equal(filesOnly.returnCode, ToolReturnCode.Success);
    assert.match(filesOnly.text, /1 file\(s\) with matches/);
    assert.match(filesOnly.text, /Game\.log$/m);
  });

  it("stops early at head_limit without leaking context of skipped matches", async () => {
    const limited = await runGrep({
      pattern: "FATAL_CRASH_",
      path: BIG_LOG,
      contextLines: 1,
      headLimit: 1,
      context: ctx(ROOT),
    });
    assert.equal(limited.returnCode, ToolReturnCode.Success);
    assert.match(limited.text, /stopped at head_limit 1 matches/);
    assert.match(limited.text, /:5000:.*FATAL_CRASH_ALPHA/);
    assert.doesNotMatch(limited.text, /14999/);
    assert.doesNotMatch(limited.text, /FATAL_CRASH_BETA/);
  });

  it("keeps workspace-wide search respecting .gitignore while allowing explicit Saved/Logs directory search", async () => {
    const whole = await runGrep({
      pattern: "FATAL_CRASH_",
      context: ctx(ROOT),
    });
    assert.equal(whole.returnCode, ToolReturnCode.Success);
    assert.match(whole.text, /0 match\(es\)/);

    const scopedDir = await runGrep({
      pattern: "FATAL_CRASH_",
      path: join(ROOT, "Saved", "Logs"),
      context: ctx(ROOT),
    });
    assert.equal(scopedDir.returnCode, ToolReturnCode.Success);
    assert.match(scopedDir.text, /3 match\(es\) in 1 file\(s\)/);
  });

  it("handles PCRE2 lookaround and backreferences and rejects invalid regexes", async () => {
    const lookahead = await runGrep({
      pattern: "(?=FATAL_CRASH_GAMMA).*?(\\b\\w+)=\\1",
      path: BIG_LOG,
      context: ctx(ROOT),
    });
    assert.equal(lookahead.returnCode, ToolReturnCode.Success);
    assert.match(lookahead.text, /:24990:.*dup=dup/);

    const invalid = await runGrep({
      pattern: "[unclosed",
      path: BIG_LOG,
      context: ctx(ROOT),
    });
    assert.equal(invalid.returnCode, ToolReturnCode.InvalidArguments);
  });

  it("respects context.assertPath filtering in directory searches", async () => {
    const restrictedCtx: ToolExecuteContext = {
      ...ctx(ROOT),
      assertPath: (p) => {
        if (p.toLowerCase().endsWith("main.cpp")) {
          throw new Error("denied by policy");
        }
      },
    };
    const res = await runGrep({ pattern: "Main", context: restrictedCtx });
    assert.equal(res.returnCode, ToolReturnCode.Success);
    assert.match(res.text, /0 match\(es\)/);
  });

  it("streams large single files even when ripgrep is disabled", async () => {
    const res = await runGrep({
      pattern: "FATAL_CRASH_GAMMA",
      path: BIG_LOG,
      contextLines: 1,
      disableRipgrep: true,
      context: ctx(ROOT),
    });
    assert.equal(res.returnCode, ToolReturnCode.Success);
    assert.match(res.text, /1 match\(es\) in 1 file\(s\)/);
    assert.match(res.text, /:24990:.*FATAL_CRASH_GAMMA/);
  });
});
