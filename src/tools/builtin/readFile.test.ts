import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { ToolReturnCode } from "../../session/returnCodes.js";
import type { ToolExecuteContext } from "../types.js";
import {
  clearReadFileLineIndexCache,
  getReadFileLineIndexEntry,
  readFileHandler,
} from "./readFile.js";

let ROOT = "";

function ctx(): ToolExecuteContext {
  return {
    workspacePath: ROOT,
    fullPermissionsEnabled: true,
    sessionId: "readfile-test",
    toolCallId: "call_rf_1",
  };
}

function textOf(result: Awaited<ReturnType<typeof readFileHandler>>): string {
  return result.content[0]?.type === "text" ? result.content[0].text : "";
}

before(() => {
  ROOT = mkdtempSync(join(tmpdir(), "jb-readfile-"));
});

after(() => {
  clearReadFileLineIndexCache();
  rmSync(ROOT, { recursive: true, force: true });
});

describe("read_file basics and UTF-8 boundaries", () => {
  it("handles small files, CRLF, empty files, out-of-range offset, and binaries", async () => {
    const crlf = join(ROOT, "crlf.txt");
    writeFileSync(crlf, "alpha\r\nbeta\r\ngamma\r\n");

    const ranged = await readFileHandler({ path: crlf, offset: 2, limit: 2 }, ctx());
    assert.equal(ranged.returnCode, ToolReturnCode.Success);
    assert.equal(textOf(ranged), "Lines 2-3 of 3\n2|beta\n3|gamma");

    const beyond = await readFileHandler({ path: crlf, offset: 10, limit: 2 }, ctx());
    assert.equal(beyond.returnCode, ToolReturnCode.Success);
    assert.match(textOf(beyond), /offset 10 beyond end; file has 3 lines/);

    const empty = join(ROOT, "empty.txt");
    writeFileSync(empty, "");
    const emptyRanged = await readFileHandler({ path: empty, offset: 1, limit: 5 }, ctx());
    assert.equal(emptyRanged.returnCode, ToolReturnCode.Success);
    assert.match(textOf(emptyRanged), /file has 0 lines/);

    const bin = join(ROOT, "bin.dat");
    writeFileSync(bin, Buffer.from([0x41, 0x00, 0x42, 0x0a]));
    const binRes = await readFileHandler({ path: bin, offset: 1, limit: 5 }, ctx());
    assert.equal(binRes.returnCode, ToolReturnCode.InvalidArguments);
    assert.match(textOf(binRes), /binary/i);
  });

  it("truncates multi-byte UTF-8 text cleanly without replacement characters", async () => {
    const utf8 = join(ROOT, "utf8.txt");
    const body = "中".repeat(60000);
    writeFileSync(utf8, body, "utf8");

    const whole = await readFileHandler({ path: utf8 }, ctx());
    assert.equal(whole.returnCode, ToolReturnCode.Success);
    const wholeText = textOf(whole);
    assert.match(wholeText, /\[Truncated:/);
    assert.equal(wholeText.includes("\uFFFD"), false);

    const ranged = await readFileHandler({ path: utf8, offset: 1, limit: 1 }, ctx());
    assert.equal(ranged.returnCode, ToolReturnCode.Success);
    const rangedText = textOf(ranged);
    assert.match(rangedText, /\[Truncated:/);
    assert.equal(rangedText.includes("\uFFFD"), false);
  });
});

describe("read_file large files and sparse line index", () => {
  it("exits early on large files, builds and reuses sparse index, and invalidates on modification", async () => {
    clearReadFileLineIndexCache();
    const big = join(ROOT, "big.log");
    const total = 35000;
    const lines: string[] = [];
    const pad = "x".repeat(120);
    for (let i = 1; i <= total; i++) {
      lines.push(`L${String(i).padStart(6, "0")} ${pad}`);
    }
    writeFileSync(big, `${lines.join("\n")}\n`);

    const early = await readFileHandler({ path: big, offset: 5, limit: 3 }, ctx());
    assert.equal(early.returnCode, ToolReturnCode.Success);
    const earlyText = textOf(early);
    assert.match(earlyText, /^Lines 5-7 of 7\+ \(/m);
    assert.match(earlyText, /5\|L000005 /);
    assert.match(earlyText, /7\|L000007 /);
    const afterEarly = getReadFileLineIndexEntry(big);
    assert.ok(afterEarly);
    assert.equal(afterEarly.complete, false);

    const deep = await readFileHandler({ path: big, offset: 28000, limit: 4 }, ctx());
    assert.equal(deep.returnCode, ToolReturnCode.Success);
    const deepText = textOf(deep);
    assert.match(deepText, /^Lines 28000-28003 of 28003\+ \(/m);
    assert.match(deepText, /28000\|L028000 /);
    assert.match(deepText, /28003\|L028003 /);
    const afterDeep = getReadFileLineIndexEntry(big);
    assert.ok(afterDeep);
    assert.ok(afterDeep.anchorCount >= 7);

    const mid = await readFileHandler({ path: big, offset: 15000, limit: 2 }, ctx());
    assert.equal(mid.returnCode, ToolReturnCode.Success);
    assert.match(textOf(mid), /15000\|L015000 /);
    assert.match(textOf(mid), /15001\|L015001 /);

    const tail = await readFileHandler({ path: big, offset: 34999, limit: 10 }, ctx());
    assert.equal(tail.returnCode, ToolReturnCode.Success);
    assert.match(textOf(tail), /^Lines 34999-35000 of 35000\n/m);
    const afterTail = getReadFileLineIndexEntry(big);
    assert.ok(afterTail);
    assert.equal(afterTail.complete, true);
    assert.equal(afterTail.totalLines, total);

    const pastEof = await readFileHandler({ path: big, offset: 40000, limit: 5 }, ctx());
    assert.equal(pastEof.returnCode, ToolReturnCode.Success);
    assert.match(textOf(pastEof), /offset 40000 beyond end; file has 35000 lines/);

    lines[14999] = `UPDATED_15000 ${pad}`;
    writeFileSync(big, `${lines.join("\n")}\nextra line\n`);
    const refreshed = await readFileHandler({ path: big, offset: 15000, limit: 1 }, ctx());
    assert.equal(refreshed.returnCode, ToolReturnCode.Success);
    assert.match(textOf(refreshed), /15000\|UPDATED_15000 /);
  });

  it("caps an oversized single line in a multi-MB file without reading the rest", async () => {
    const hugeLine = join(ROOT, "hugeline.log");
    writeFileSync(hugeLine, `header\n${"Z".repeat(3 * 1024 * 1024)}\ntrailer\n`);

    const res = await readFileHandler({ path: hugeLine, offset: 2, limit: 2 }, ctx());
    assert.equal(res.returnCode, ToolReturnCode.Success);
    const text = textOf(res);
    assert.match(text, /^Lines 2-2 of 2\+ \(/m);
    assert.match(text, /\[Truncated: returned content capped at 131072 bytes\]/);
    assert.ok(Buffer.byteLength(text, "utf8") <= 128 * 1024 + 256);
  });
});
