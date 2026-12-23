import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Message } from "../../session/types.js";
import { DESKTOP_AX_SNAPSHOT_PART_ID, formatCompactAxSnapshot } from "../../tools/computerUse/axSnapshot.js";
import type { AxWindowSnapshot } from "../../tools/computerUse/types.js";
import { estimateTokensForMessages } from "../estimateTokens.js";
import {
  DEFAULT_MAX_DESKTOP_AX_TABLES,
  measureDesktopAxWireInflation,
  messagesToOpenAi,
} from "./messagesToOpenAi.js";

function syntheticSnapshot(tableId: string, count: number): AxWindowSnapshot {
  const roles = ["AXButton", "AXTextField", "AXLink", "AXCheckBox", "AXTab", "AXMenuItem"];
  const elements = Array.from({ length: count }, (_, idx) => {
    const id = idx + 1;
    const role = roles[idx % roles.length]!;
    return {
      id,
      role,
      name: `Action Item ${id}`,
      center: { x: 80 + (idx % 6) * 140, y: 60 + Math.floor(idx / 6) * 36 },
      frame: { x: 40 + (idx % 6) * 140, y: 46 + Math.floor(idx / 6) * 36, width: 80, height: 28 },
      ...(role === "AXTextField" ? { value: `query-${id}`, automation_id: `input_${id}` } : {}),
      ...(id === 1 ? { focused: true } : {}),
    };
  });
  return {
    single_window: true,
    table_id: tableId,
    pid: 4242,
    window_id: "w-1",
    window_title: "Inbox — Example App",
    window_frame: { x: 0, y: 0, width: 1280, height: 800 },
    elements,
    total_found: count,
    visited: count * 6,
    truncated: false,
    duration_ms: 25,
  };
}

function desktopPair(id: string, axText: string): Message[] {
  return [
    {
      id: `a_${id}`,
      role: "assistant",
      createdAt: 0,
      parts: [
        {
          type: "tool_call",
          id,
          name: "computer_batch",
          arguments: { app: "Google Chrome", steps: [{ action: "click", ref: { table_id: id, id: 1 } }] },
          argumentsRaw: JSON.stringify({ app: "Google Chrome", steps: [{ action: "click", ref: { table_id: id, id: 1 } }] }),
          status: "done",
        },
      ],
    },
    {
      id: `t_${id}`,
      role: "tool",
      toolCallId: id,
      createdAt: 0,
      parts: [
        {
          type: "tool_result",
          toolCallId: id,
          returnCode: 0,
          content: [
            {
              type: "text",
              text: JSON.stringify({
                outcome: "completed",
                current_window: "Inbox — Example App",
                screenshot: { status: "attached", path: `/tmp/${id}.jpg` },
              }),
            },
            {
              type: "attachment",
              kind: "image",
              uri: `/tmp/${id}.jpg`,
              mimeType: "image/jpeg",
              name: `${id}.jpg`,
              s3: { url: `https://example.invalid/${id}.jpg`, key: `${id}.jpg` },
            },
            {
              type: "text",
              id: DESKTOP_AX_SNAPSHOT_PART_ID,
              text: axText,
            },
          ],
        },
      ],
    },
  ];
}

describe("messagesToOpenAi single-window AX table folding & context inflation", () => {
  it("keeps only the latest 1 single-window AX table while preserving latest 3 desktop screenshots", () => {
    const history: Message[] = [
      ...desktopPair("d1", formatCompactAxSnapshot(syntheticSnapshot("ax_111111111111", 20), "Google Chrome")),
      ...desktopPair("d2", formatCompactAxSnapshot(syntheticSnapshot("ax_222222222222", 20), "Google Chrome")),
      ...desktopPair("d3", formatCompactAxSnapshot(syntheticSnapshot("ax_333333333333", 20), "Google Chrome")),
      ...desktopPair("d4", formatCompactAxSnapshot(syntheticSnapshot("ax_444444444444", 20), "Google Chrome")),
    ];

    assert.equal(DEFAULT_MAX_DESKTOP_AX_TABLES, 1);
    const wire = messagesToOpenAi(history, { toolRoleImages: true });
    const byId = new Map(
      wire
        .filter((m) => m.role === "tool" && m.tool_call_id)
        .map((m) => [m.tool_call_id!, m.content]),
    );

    // d1: folded image AND folded AX table
    assert.equal(typeof byId.get("d1"), "string");
    assert.match(String(byId.get("d1")), /Earlier desktop screenshot/);
    assert.match(String(byId.get("d1")), /Earlier single-window AX element table omitted/);
    assert.doesNotMatch(String(byId.get("d1")), /#1 Button "Action Item 1"/);

    // d2 & d3: kept image (latest 3) BUT folded AX table (latest 1)
    for (const id of ["d2", "d3"]) {
      const content = byId.get(id);
      assert.ok(Array.isArray(content), `${id} should keep image_url`);
      const text = (content.find((p) => p.type === "text") as { text: string }).text;
      assert.match(text, /Earlier single-window AX element table omitted/);
      assert.doesNotMatch(text, /#1 Button "Action Item 1"/);
    }

    // d4: kept image AND kept full single-window AX table
    const latest = byId.get("d4");
    assert.ok(Array.isArray(latest));
    const latestText = (latest.find((p) => p.type === "text") as { text: string }).text;
    assert.match(latestText, /Single-Window AX Elements \| table=ax_444444444444/);
    assert.match(latestText, /#1 Button "Action Item 1"/);
    assert.match(latestText, /#20 TextField "Action Item 20"/);
  });

  it("quantifies multi-turn AX context inflation and bounds wire overhead via latest-1 folding", () => {
    const history: Message[] = [
      { id: "sys", role: "system", createdAt: 0, parts: [{ type: "text", text: "System prompt instructions and tool schemas. ".repeat(1200) }] },
      { id: "u1", role: "user", createdAt: 0, parts: [{ type: "text", text: "Export last month's report from Chrome." }] },
    ];
    for (let turn = 1; turn <= 10; turn += 1) {
      const snap = formatCompactAxSnapshot(syntheticSnapshot(`ax_${String(turn).padStart(12, "0")}`, 60), "Google Chrome");
      history.push(...desktopPair(`turn_${turn}`, snap));
    }

    const wireFolded = messagesToOpenAi(history, { toolRoleImages: true });
    const wireTokens = estimateTokensForMessages(wireFolded);
    const metrics = measureDesktopAxWireInflation(history, wireTokens);

    assert.equal(metrics.rawAxTables, 10);
    assert.equal(metrics.keptAxTables, 1);
    assert.equal(metrics.foldedAxTables, 9);
    assert.ok(metrics.rawAxTokens > metrics.wireAxTokens * 5, "10-turn raw AX tokens should vastly exceed folded wire tokens");
    assert.equal(metrics.savedAxTokens, metrics.rawAxTokens - metrics.wireAxTokens);
    assert.ok(metrics.axSharePct > 0 && metrics.axSharePct < 15, `axSharePct=${metrics.axSharePct} should stay bounded below 15%`);
  });
});
