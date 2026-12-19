import test from "node:test";
import assert from "node:assert/strict";

const { diffMessageSequences, sessionColumnSignature } = await import("../src/convDiff.js");

const sig = (id: string, revision = 1) => `${id}#${revision}`;

test("an identical message sequence renders nothing", () => {
  assert.deepEqual(diffMessageSequences([sig("a"), sig("b")], [sig("a"), sig("b")]), { kind: "same" });
  assert.deepEqual(diffMessageSequences([], []), { kind: "same" });
});

test("appending messages only re-renders from the first new one", () => {
  assert.deepEqual(diffMessageSequences([sig("a"), sig("b")], [sig("a"), sig("b"), sig("c")]), {
    kind: "tail",
    from: 2,
  });
  assert.deepEqual(diffMessageSequences([], [sig("a")]), { kind: "replace" }, "empty baseline rebuilds");
});

test("rewriting the last message keeps the untouched prefix", () => {
  assert.deepEqual(diffMessageSequences([sig("a"), sig("b")], [sig("a"), sig("b", 2)]), {
    kind: "tail",
    from: 1,
  });
  assert.deepEqual(diffMessageSequences([sig("a"), sig("b"), sig("c")], [sig("a"), sig("b", 2)]), {
    kind: "tail",
    from: 1,
  });
});

test("a shared prefix of length zero forces a full repaint", () => {
  assert.deepEqual(diffMessageSequences([sig("a")], [sig("z")]), { kind: "replace" });
  assert.deepEqual(diffMessageSequences([sig("a"), sig("b")], [sig("b")]), { kind: "replace" });
});

test("the column signature ignores identity and tracks every rendered field", () => {
  const base = {
    deviceId: "d1",
    deviceOnline: true,
    projectFilter: null,
    loading: false,
    selectedSessionId: "s1",
    canDelete: true,
    rows: [{ id: "s1", title: "Fix bounce", status: "idle", updatedAt: 10, messageCount: 2 }],
  };
  assert.equal(
    sessionColumnSignature(base),
    sessionColumnSignature({ ...base, rows: [{ ...base.rows[0]! }] }),
    "rebuilt identical input → identical signature",
  );

  const variants = [
    { deviceId: "d2" },
    { deviceOnline: false },
    { projectFilter: "w1" },
    { loading: true },
    { selectedSessionId: null },
    { canDelete: false },
    { unreadIds: new Set(["s1"]) },
    { rows: [{ ...base.rows[0]!, title: "Renamed" }] },
    { rows: [{ ...base.rows[0]!, status: "running" }] },
    { rows: [{ ...base.rows[0]!, progressText: "Running tests" }] },
    { rows: [{ ...base.rows[0]!, updatedAt: 11 }] },
    { rows: [{ ...base.rows[0]!, messageCount: 3 }] },
    { rows: [{ ...base.rows[0]!, workspaceId: "w9" }] },
    { rows: [] },
  ];
  const seen = new Set([sessionColumnSignature(base)]);
  for (const variant of variants) {
    const next = sessionColumnSignature({ ...base, ...variant });
    assert.notEqual(next, sessionColumnSignature(base), `variant ${JSON.stringify(variant)} must repaint`);
    assert.equal(seen.has(next), false, `variant ${JSON.stringify(variant)} must not collide`);
    seen.add(next);
  }
});
