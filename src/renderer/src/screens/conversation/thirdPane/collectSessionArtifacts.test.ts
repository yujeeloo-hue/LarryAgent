import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { buildDemoConfirmMessage } from "../../../../../session/demoConfirm.js";
import type { TurnCheckpointSummary } from "../../../../../shared/turnCheckpoints.js";
import {
  artifactsSnapshotFingerprint,
  collectSessionArtifacts,
  mergeArtifactMessages,
} from "./collectSessionArtifacts.js";

function makeCheckpoint(
  overrides: Partial<TurnCheckpointSummary> = {},
): TurnCheckpointSummary {
  return {
    id: "cp-1",
    sessionId: "sess-1",
    turnAnchorMessageId: "msg-u1",
    ranShell: false,
    createdAt: 1000,
    updatedAt: 2000,
    files: [
      {
        pathKey: "/repo/src/app.ts",
        displayPath: "/repo/src/app.ts",
        relativePath: "src/app.ts",
        name: "app.ts",
        action: "edited",
        status: "active",
        insertions: 14,
        deletions: 3,
        binary: false,
        canReapply: true,
        existsOnDisk: true,
      },
      {
        pathKey: "/repo/docs/guide.md",
        displayPath: "/repo/docs/guide.md",
        relativePath: "docs/guide.md",
        name: "guide.md",
        action: "added",
        status: "reverted",
        insertions: 25,
        deletions: 0,
        binary: false,
        canReapply: true,
        existsOnDisk: true,
      },
    ],
    ...overrides,
  };
}

describe("collectSessionArtifacts", () => {
  test("aggregates changes, counts active files separately from reverted ones, and deduplicates across turns", () => {
    const older = makeCheckpoint({
      id: "cp-old",
      turnAnchorMessageId: "msg-u1",
      updatedAt: 1000,
      files: [
        {
          pathKey: "/repo/src/app.ts",
          displayPath: "/repo/src/app.ts",
          relativePath: "src/app.ts",
          name: "app.ts",
          action: "edited",
          status: "active",
          insertions: 2,
          deletions: 1,
          binary: false,
          canReapply: true,
          existsOnDisk: true,
        },
      ],
    });
    const newer = makeCheckpoint({
      id: "cp-new",
      turnAnchorMessageId: "msg-u2",
      updatedAt: 3000,
    });

    const snap = collectSessionArtifacts({
      sessionId: "sess-1",
      workspacePath: "/repo",
      sessionRunning: false,
      messages: [],
      turnCheckpointsByAnchor: new Map([
        [older.turnAnchorMessageId, older],
        [newer.turnAnchorMessageId, newer],
      ]),
    });

    assert.equal(snap.changes.length, 2);
    assert.equal(snap.changes[0]!.id, "msg-u2::/repo/src/app.ts");
    assert.equal(snap.changes[0]!.insertions, 14);
    assert.equal(snap.changeTotals.totalCount, 2);
    assert.equal(snap.changeTotals.activeCount, 1);
    assert.equal(snap.changeTotals.insertions, 14);
    assert.equal(snap.changeTotals.deletions, 3);
    assert.deepEqual(
      snap.codeFiles.map((f) => f.relativePath),
      ["src/app.ts"],
    );
    assert.deepEqual(
      snap.markdownDocs.map((f) => f.relativePath),
      ["docs/guide.md"],
    );
  });

  test("extracts images, non-superseded demos with statuses, read/verified files, and web references including hosted tools", () => {
    const confirmText = buildDemoConfirmMessage({
      toolCallId: "demo-2",
      paramsJson: JSON.stringify({ theme: "dark" }),
    });
    const messages = [
      {
        id: "m-a1",
        role: "assistant",
        parts: [
          {
            type: "tool_call",
            id: "img-gen-1",
            name: "generate_image",
            arguments: { output: "assets/hero.png", size: "1024x1024" },
          },
          {
            type: "tool_result",
            toolCallId: "img-gen-1",
            returnCode: 0,
            content: [{ type: "attachment", uri: "file:///repo/assets/hero.png" }],
          },
          {
            type: "tool_call",
            id: "img-fail",
            name: "display_image",
            arguments: { path: "/repo/assets/broken.png" },
          },
          {
            type: "tool_result",
            toolCallId: "img-fail",
            returnCode: 1,
            content: [],
          },
          {
            type: "tool_call",
            id: "img-disp-1",
            name: "display_image",
            arguments: { path: "assets/chart.webp" },
          },
          {
            type: "tool_result",
            toolCallId: "img-disp-1",
            returnCode: 0,
            content: [],
          },
          {
            type: "tool_call",
            id: "read-1",
            name: "read_file",
            arguments: { path: "src/utils/format.ts" },
          },
          {
            type: "tool_result",
            toolCallId: "read-1",
            returnCode: 0,
            content: [],
          },
          {
            type: "tool_call",
            id: "demo-1",
            name: "present_demo",
            arguments: {
              path: "demos/preview.html",
              title: "Preview v1",
              params: [],
            },
          },
          {
            type: "tool_result",
            toolCallId: "demo-1",
            returnCode: 0,
            content: [],
          },
          {
            type: "tool_call",
            id: "demo-2",
            name: "present_demo",
            arguments: {
              path: "demos/preview.html",
              title: "Preview v2",
              params: [{ name: "theme", type: "select", options: ["dark", "light"], default: "dark" }],
            },
          },
          {
            type: "tool_result",
            toolCallId: "demo-2",
            returnCode: 0,
            content: [],
          },
          {
            type: "hosted_tool",
            id: "ht-1",
            name: "web_search_call",
            status: "completed",
            item: {
              action: {
                sources: [
                  { url: "https://developer.mozilla.org/en-US/docs/Web/CSS", title: "MDN CSS" },
                ],
              },
            },
          },
          {
            type: "text",
            text: "See [TypeScript Handbook](https://www.typescriptlang.org/docs/) and `/repo/notes/plan.md` plus `/repo/missing.ts`.",
            annotations: [
              {
                url_citation: {
                  url: "https://web.dev/articles/css-has",
                  title: "CSS :has() Guide",
                },
              },
            ],
          },
        ],
      },
      {
        id: "m-u2",
        role: "user",
        parts: [{ type: "text", text: confirmText }],
      },
    ];

    const snap = collectSessionArtifacts({
      sessionId: "sess-1",
      workspacePath: "/repo",
      sessionRunning: false,
      messages,
      turnCheckpointsByAnchor: new Map(),
      verifiedMentionedPaths: new Set(["/repo/notes/plan.md"]),
    });

    assert.equal(snap.images.length, 2);
    assert.equal(snap.images[0]!.kind, "generated");
    assert.equal(snap.images[0]!.sizeText, "1024x1024");
    assert.equal(snap.images[1]!.kind, "displayed");

    // demo-1 is superseded by demo-2 (same preview path)
    assert.equal(snap.demos.length, 1);
    assert.equal(snap.demos[0]!.id, "demo-2");
    assert.equal(snap.demos[0]!.status, "submitted");

    // Read code file & verified markdown mention included; unverified missing.ts excluded
    assert.deepEqual(
      snap.codeFiles.map((f) => f.relativePath),
      ["src/utils/format.ts"],
    );
    assert.deepEqual(
      snap.markdownDocs.map((f) => f.relativePath),
      ["notes/plan.md"],
    );

    // References from annotations, hosted_tool sources, and markdown links with titles
    const urls = snap.references.map((r) => r.url);
    assert.ok(urls.includes("https://web.dev/articles/css-has"));
    assert.ok(urls.includes("https://developer.mozilla.org/en-US/docs/Web/CSS"));
    assert.ok(urls.includes("https://www.typescriptlang.org/docs/"));
    const tsRef = snap.references.find((r) => r.url === "https://www.typescriptlang.org/docs/");
    assert.equal(tsRef?.title, "TypeScript Handbook");

    // Fingerprint changes when sessionRunning flips
    const fpIdle = artifactsSnapshotFingerprint(snap);
    const fpRunning = artifactsSnapshotFingerprint({ ...snap, sessionRunning: true });
    assert.notEqual(fpIdle, fpRunning);
  });

  test("preserves images across multi-turn tail updates, multiple attachments per tool, MCP image results, and markdown images", () => {
    const turn1 = [
      { id: "u-1", role: "user", parts: [{ type: "text", text: "Generate cover 1" }] },
      {
        id: "a-1",
        role: "assistant",
        parts: [
          { type: "tool_call", id: "gen-1", name: "generate_image", arguments: { prompt: "cover 1", size: "1024x1024" } },
          {
            type: "tool_result",
            toolCallId: "gen-1",
            returnCode: 0,
            content: [
              { type: "attachment", kind: "image", uri: "file:///repo/.jellybot/generated/img-001.png" },
              { type: "attachment", kind: "image", uri: "file:///repo/.jellybot/generated/img-002.png" },
            ],
          },
        ],
      },
    ];

    const turn2 = [
      { id: "u-2", role: "user", parts: [{ type: "text", text: "Generate cover 2" }] },
      {
        id: "a-2",
        role: "assistant",
        parts: [
          { type: "tool_call", id: "gen-2", name: "generate_image", arguments: { prompt: "cover 2" } },
          {
            type: "tool_result",
            toolCallId: "gen-2",
            returnCode: 0,
            content: [
              { type: "attachment", kind: "image", uri: "file:///repo/.jellybot/generated/img-003.png" },
            ],
          },
        ],
      },
    ];

    const turn3 = [
      { id: "u-3", role: "user", parts: [{ type: "text", text: "Show extra images" }] },
      {
        id: "a-3",
        role: "assistant",
        parts: [
          { type: "tool_call", id: "mcp-shot", name: "mcp_browser_screenshot", arguments: {} },
          {
            type: "tool_result",
            toolCallId: "mcp-shot",
            returnCode: 0,
            content: [
              { type: "attachment", kind: "image", uri: "file:///repo/shots/page.png" },
            ],
          },
          {
            type: "text",
            text: "Preview: ![local](file:///repo/shots/inline.webp)",
          },
        ],
      },
    ];

    // Simulate multi-turn lifecycle: initial full turn 1, then 1-turn tail updates for turn 2 and turn 3
    let history = mergeArtifactMessages([], turn1, "full");
    history = mergeArtifactMessages(history, turn2, "tail");
    history = mergeArtifactMessages(history, turn3, "tail");
    // Re-applying updated turn 3 tail must upsert in-place without duplicating or dropping earlier turns
    history = mergeArtifactMessages(history, turn3, "tail");

    const snap = collectSessionArtifacts({
      sessionId: "sess-multi",
      workspacePath: "/repo",
      sessionRunning: false,
      messages: history,
      turnCheckpointsByAnchor: new Map(),
    });

    assert.deepEqual(
      snap.images.map((i) => i.name),
      ["img-001.png", "img-002.png", "img-003.png", "page.png", "inline.webp"],
    );
    assert.equal(snap.images.filter((i) => i.kind === "generated").length, 3);
    assert.equal(snap.images.filter((i) => i.kind === "displayed").length, 2);

    // Prepending earlier history before a tail preserves chronological order and deduplicates
    const hydrated = mergeArtifactMessages(turn3, turn1, "prepend");
    assert.deepEqual(
      hydrated.map((m) => m.id),
      ["u-1", "a-1", "u-3", "a-3"],
    );
  });
});
