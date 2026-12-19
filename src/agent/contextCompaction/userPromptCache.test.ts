import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import type { ContextCompactionPart, Message } from "../../session/types.js";
import { estimateTokensFromText } from "../estimateTokens.js";
import { messagesToOpenAi } from "./messagesToOpenAi.js";
import { buildModelMessages } from "./strategies/iterationProtectV1/messagesToOpenAi.js";
import {
  CONTEXT_CACHE_DIRNAME,
  prepareUserTextForWire,
} from "./userPromptCache.js";

const tempDirs: string[] = [];

function makeTempWorkspace(withGitInfo = false): string {
  const dir = mkdtempSync(join(tmpdir(), "jellybot-user-cache-"));
  tempDirs.push(dir);
  if (withGitInfo) {
    mkdirSync(join(dir, ".git", "info"), { recursive: true });
  }
  return dir;
}

after(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("large user prompt workspace caching", () => {
  it("offloads oversized user text to .jellybot/context-cache, excludes in .git/info/exclude, and stays byte-identical", () => {
    const ws = makeTempWorkspace(true);
    const hugeLines = Array.from(
      { length: 900 },
      (_, i) => `Line ${i + 1}: important user specification payload ${"alpha beta gamma ".repeat(6)}`,
    ).join("\n");
    const msg: Message = {
      id: "user-huge-1",
      role: "user",
      createdAt: 1,
      parts: [{ type: "text", text: hugeLines }],
    };

    const opts = {
      userPromptCache: {
        sessionId: "sess-abc",
        workspacePath: ws,
        canReadCachedFile: true,
        contextLimitTokens: 32_000,
        thresholdTokens: 4_000,
        previewHeadTokens: 400,
        previewTailTokens: 400,
      },
    };

    const first = messagesToOpenAi([msg], opts);
    const second = messagesToOpenAi([msg], opts);
    const wireText1 = String(first[0]?.content ?? "");
    const wireText2 = String(second[0]?.content ?? "");

    assert.equal(wireText1, wireText2, "repeated wire builds must remain byte-identical for prompt cache");
    assert.match(wireText1, /Large user input cached to file/);
    assert.match(wireText1, /read_file\(path, offset, limit\)/);
    assert.match(wireText1, /Line 1:/);
    assert.match(wireText1, /Line 900:/);
    assert.ok(estimateTokensFromText(wireText1) < 1_500);

    const cacheFile = join(ws, ".jellybot", CONTEXT_CACHE_DIRNAME, "sess-abc", "user-huge-1.txt");
    assert.equal(existsSync(cacheFile), true);
    assert.equal(readFileSync(cacheFile, "utf8"), hugeLines);

    const excludeContent = readFileSync(join(ws, ".git", "info", "exclude"), "utf8");
    assert.match(excludeContent, /\.jellybot\/context-cache\//);
    assert.equal(existsSync(join(ws, ".gitignore")), false, "must not modify user .gitignore");
  });

  it("falls back cleanly without writing files when read_file is unavailable or assertPath blocks", () => {
    const ws = makeTempWorkspace(false);
    const huge = "User requirement details ".repeat(2_000);

    const noRead = prepareUserTextForWire({
      messageId: "m-noread",
      text: huge,
      options: {
        sessionId: "s1",
        workspacePath: ws,
        canReadCachedFile: false,
        contextLimitTokens: 32_000,
        thresholdTokens: 1_000,
      },
    });
    assert.equal(noRead, huge);

    const blocked = prepareUserTextForWire({
      messageId: "m-blocked",
      text: huge,
      options: {
        sessionId: "s1",
        workspacePath: ws,
        canReadCachedFile: true,
        assertPath: () => {
          throw new Error("denied");
        },
        contextLimitTokens: 32_000,
        thresholdTokens: 1_000,
      },
    });
    assert.equal(blocked, huge);
    assert.equal(existsSync(join(ws, ".jellybot", CONTEXT_CACHE_DIRNAME)), false);
  });

  it("bounds revived large user prefixes after summary and omits stale image_url parts", () => {
    const ws = makeTempWorkspace(false);
    const bigPrompt = "Requirement section ".repeat(3_000);
    const u1: Message = {
      id: "u1",
      role: "user",
      createdAt: 1,
      parts: [
        { type: "text", text: bigPrompt },
        {
          type: "attachment",
          id: "att1",
          kind: "image",
          uri: "file:///tmp/diagram.png",
          mimeType: "image/png",
          name: "diagram.png",
          s3: { url: "https://cdn.example/diagram.png", key: "k" },
        },
      ],
    };
    const a1: Message = {
      id: "a1",
      role: "assistant",
      createdAt: 2,
      parts: [{ type: "tool_call", id: "c1", name: "read_file", status: "done", arguments: {}, argumentsRaw: "{}" }],
    };
    const t1: Message = {
      id: "t1",
      role: "tool",
      toolCallId: "c1",
      createdAt: 3,
      parts: [{ type: "tool_result", toolCallId: "c1", returnCode: 0, content: [{ type: "text", text: "ok" }] }],
    };
    const a2: Message = {
      id: "a2",
      role: "assistant",
      createdAt: 4,
      parts: [{ type: "text", text: "Still working on this turn." }],
    };
    const part: ContextCompactionPart = {
      type: "context_compaction",
      id: "cp1",
      summary: "## Active Task\nImplement requirements.",
      fromMessageId: "u1",
      toMessageId: "t1",
      coveredThroughMessageId: "t1",
      usedTokensBefore: 20_000,
      usedTokensAfter: 5_000,
    };
    const marker: Message = { id: "m1", role: "system", createdAt: 5, parts: [part] };

    // With workspace cache available: offloaded to file reference & no image_url replayed
    const wireCached = buildModelMessages([u1, a1, t1, a2, marker], {
      imageUrls: true,
      userPromptCache: {
        sessionId: "sess-revive",
        workspacePath: ws,
        canReadCachedFile: true,
        contextLimitTokens: 128_000,
      },
    });
    const revivedCached = wireCached[1]!;
    assert.equal(revivedCached.role, "user");
    assert.equal(typeof revivedCached.content, "string", "revived user should not re-send stale image_url");
    assert.match(String(revivedCached.content), /Earlier large user input cached to file/);
    assert.ok(estimateTokensFromText(String(revivedCached.content)) < 2_000);

    // Without workspace cache: head+tail clipped cleanly
    const wireClipped = buildModelMessages([u1, a1, t1, a2, marker], {
      imageUrls: true,
    });
    const revivedClipped = wireClipped[1]!;
    assert.equal(typeof revivedClipped.content, "string");
    assert.match(String(revivedClipped.content), /earlier user prompt truncated/);
    assert.ok(estimateTokensFromText(String(revivedClipped.content)) <= 4_100);
  });
});
