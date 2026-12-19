import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  FSM_NODE_W,
  measureFsmNodeWidth,
} from "../../dev-tools/fsmLayout.js";
import { mergeLayoutPreservingManual } from "./graphEditorAiLayout.js";

describe("mergeLayoutPreservingManual", () => {
  it("returns undefined when neither stored nor rendered layout exists", () => {
    const merged = mergeLayoutPreservingManual(undefined, {
      nodes: [{ id: "start" }, { id: "end" }],
      edges: [{ from: "start", to: "end" }],
    });
    assert.equal(merged, undefined);
  });

  it("keeps manually dragged node coordinates unchanged and places inserted nodes without overlap", () => {
    const prevLayout = {
      start: { x: 40, y: 120 },
      fetch_pr: { x: 280, y: 215 },
      review_diff: { x: 520, y: 95 },
      end: { x: 820, y: 180 },
    };
    const nextConfig = {
      nodes: [
        { id: "start" },
        { id: "fetch_pr" },
        { id: "run_tests" },
        { id: "review_diff" },
        { id: "fix_report" },
        { id: "end" },
      ],
      edges: [
        { from: "start", to: "fetch_pr" },
        { from: "fetch_pr", to: "run_tests" },
        { from: "run_tests", to: "review_diff" },
        { from: "run_tests", to: "fix_report" },
        { from: "review_diff", to: "end" },
        { from: "fix_report", to: "end" },
      ],
    };

    const merged = mergeLayoutPreservingManual(prevLayout, nextConfig);
    assert.ok(merged);
    assert.deepEqual(merged.start, prevLayout.start);
    assert.deepEqual(merged.fetch_pr, prevLayout.fetch_pr);
    assert.deepEqual(merged.review_diff, prevLayout.review_diff);
    assert.deepEqual(merged.end, prevLayout.end);
    assert.ok(merged.run_tests);
    assert.ok(merged.fix_report);

    const points = Object.entries(merged);
    for (let i = 0; i < points.length; i += 1) {
      for (let j = i + 1; j < points.length; j += 1) {
        const [idA, a] = points[i]!;
        const [idB, b] = points[j]!;
        const overlaps = Math.abs(a.x - b.x) < 196 && Math.abs(a.y - b.y) < 86;
        assert.equal(overlaps, false, `Nodes ${idA} and ${idB} overlap`);
      }
    }
  });

  it("falls back to live rendered rects when no manual layout was saved yet", () => {
    const currentRects = {
      start: { x: 24, y: 72 },
      end: { x: 480, y: 72 },
    };
    const merged = mergeLayoutPreservingManual(
      undefined,
      {
        nodes: [{ id: "start" }, { id: "step_1" }, { id: "end" }],
        edges: [
          { from: "start", to: "step_1" },
          { from: "step_1", to: "end" },
        ],
      },
      currentRects,
    );
    assert.ok(merged);
    assert.deepEqual(merged.start, currentRects.start);
    assert.deepEqual(merged.end, currentRects.end);
    assert.ok(merged.step_1);
    assert.equal(merged.step_1.x > currentRects.start.x, true);
    assert.equal(merged.step_1.x < currentRects.end.x, true);
  });

  it("drops removed nodes while retaining remaining ones", () => {
    const merged = mergeLayoutPreservingManual(
      { start: { x: 24, y: 72 }, old_node: { x: 240, y: 72 }, end: { x: 500, y: 72 } },
      { nodes: [{ id: "start" }, { id: "end" }], edges: [{ from: "start", to: "end" }] },
    );
    assert.deepEqual(merged, {
      start: { x: 24, y: 72 },
      end: { x: 500, y: 72 },
    });
  });

  it("accounts for adaptive node widths when placing nodes beside wide predecessors", () => {
    const pred = {
      id: "build",
      name: "编译桌面端并打包中继服务产物",
    };
    const nextNode = {
      id: "verify",
      name: "执行部署后冒烟检查并输出摘要",
    };
    const predW = measureFsmNodeWidth(pred);
    assert.ok(predW > FSM_NODE_W);
    const merged = mergeLayoutPreservingManual(
      { build: { x: 48, y: 120 } },
      {
        nodes: [pred, nextNode],
        edges: [{ from: "build", to: "verify" }],
      },
    );
    assert.ok(merged?.verify);
    assert.ok(merged.verify.x >= 48 + predW + 32);
  });
});
