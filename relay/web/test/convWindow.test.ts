import test from "node:test";
import assert from "node:assert/strict";

const {
  mergeWindowedSession,
  mergeWindowedState,
  withOlderMessages,
  deviceOffersSessionWindow,
  SESSION_WINDOW_CAP,
} = await import("../src/convWindow.js");

const message = (id: string) => ({ id, role: "user", parts: [], createdAt: 0 });
const session = (id: string, ids: string[]) =>
  ({ id, title: id, messages: ids.map(message) }) as never;

const idsOf = (value: { messages: Array<{ id: string }> }) => value.messages.map((m) => m.id);

test("a tail refresh keeps the history already loaded above the window", () => {
  const merged = mergeWindowedSession(
    session("s1", ["m0", "m1", "m2", "m3"]),
    session("s1", ["m2", "m3", "m4"]),
  );
  assert.deepEqual(idsOf(merged), ["m0", "m1", "m2", "m3", "m4"]);
});

test("a window that no longer overlaps the loaded history replaces it", () => {
  const merged = mergeWindowedSession(session("s1", ["m0", "m1"]), session("s1", ["m5", "m6"]));
  assert.deepEqual(idsOf(merged), ["m5", "m6"]);
});

test("switching sessions never merges the previous transcript", () => {
  const merged = mergeWindowedSession(session("s1", ["m0"]), session("s2", ["n0"]));
  assert.deepEqual(idsOf(merged), ["n0"]);
});

test("an empty window replaces instead of keeping stale messages", () => {
  const merged = mergeWindowedSession(session("s1", ["m0"]), session("s1", []));
  assert.deepEqual(idsOf(merged), []);
});

test("paging back prepends older messages once", () => {
  const paged = withOlderMessages(session("s1", ["m4", "m5"]), [message("m2"), message("m3")]);
  assert.deepEqual(idsOf(paged), ["m2", "m3", "m4", "m5"]);
  const again = withOlderMessages(paged, [message("m2"), message("m3")]);
  assert.deepEqual(idsOf(again), ["m2", "m3", "m4", "m5"]);
});

test("a device that advertises the window cap opts in", () => {
  assert.equal(deviceOffersSessionWindow(["e2ee-v1", SESSION_WINDOW_CAP]), true);
});

test("a device advertising only older caps keeps the full-session path", () => {
  assert.equal(deviceOffersSessionWindow(["e2ee-v1", "peer-v1", "maintenance"]), false);
});

test("unknown cap lists still try the window once and fall back on error", () => {
  assert.equal(deviceOffersSessionWindow(undefined), true);
  assert.equal(deviceOffersSessionWindow(null), true);
  assert.equal(deviceOffersSessionWindow([]), true);
});

test("tail refresh preserves an already paged-back window cursor", () => {
  const merged = mergeWindowedState({
    prev: session("s1", ["m0", "m1", "m2", "m3"]),
    prevWindow: { firstMessageId: "m0", hasMore: true, remainingTurns: 4 },
    next: session("s1", ["m2", "m3", "m4"]),
    nextWindow: { firstMessageId: "m2", hasMore: true, remainingTurns: 9 },
  });
  assert.deepEqual(idsOf(merged.session), ["m0", "m1", "m2", "m3", "m4"]);
  assert.deepEqual(merged.window, { firstMessageId: "m0", hasMore: true, remainingTurns: 4 });
});

test("tail refresh keeps hasMore false when the start of the conversation is already loaded", () => {
  const merged = mergeWindowedState({
    prev: session("s1", ["m0", "m1", "m2", "m3"]),
    prevWindow: { firstMessageId: "m0", hasMore: false, remainingTurns: 0 },
    next: session("s1", ["m2", "m3", "m4"]),
    nextWindow: { firstMessageId: "m2", hasMore: true, remainingTurns: 1 },
  });
  assert.deepEqual(idsOf(merged.session), ["m0", "m1", "m2", "m3", "m4"]);
  assert.deepEqual(merged.window, { firstMessageId: "m0", hasMore: false, remainingTurns: 0 });
});

test("legacy cache without window metadata adopts the real top message id when older messages survive merge", () => {
  const merged = mergeWindowedState({
    prev: session("s1", ["m0", "m1", "m2", "m3"]),
    prevWindow: null,
    next: session("s1", ["m2", "m3", "m4"]),
    nextWindow: { firstMessageId: "m2", hasMore: true, remainingTurns: 9 },
  });
  assert.deepEqual(idsOf(merged.session), ["m0", "m1", "m2", "m3", "m4"]);
  assert.deepEqual(merged.window, { firstMessageId: "m0", hasMore: true, remainingTurns: 9 });
});

test("a trimmed cached snapshot is replaced outright instead of keeping clipped older messages", () => {
  const merged = mergeWindowedState({
    prev: session("s1", ["m0", "m1", "m2", "m3"]),
    prevWindow: null,
    prevTrimmed: true,
    next: session("s1", ["m2", "m3", "m4"]),
    nextWindow: { firstMessageId: "m2", hasMore: true, remainingTurns: 9 },
  });
  assert.deepEqual(idsOf(merged.session), ["m2", "m3", "m4"]);
  assert.deepEqual(merged.window, { firstMessageId: "m2", hasMore: true, remainingTurns: 9 });
});

test("same-head refresh adopts the server window metadata", () => {
  const merged = mergeWindowedState({
    prev: session("s1", ["m2", "m3"]),
    prevWindow: null,
    next: session("s1", ["m2", "m3"]),
    nextWindow: { firstMessageId: "m2", hasMore: true, remainingTurns: 7 },
  });
  assert.deepEqual(idsOf(merged.session), ["m2", "m3"]);
  assert.deepEqual(merged.window, { firstMessageId: "m2", hasMore: true, remainingTurns: 7 });
});
