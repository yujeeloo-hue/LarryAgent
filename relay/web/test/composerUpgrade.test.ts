import test from "node:test";
import assert from "node:assert/strict";

import { needsComposerRepaint } from "../src/composerUpgrade.js";
import type { ComposerRepaintInput } from "../src/composerUpgrade.js";

const base: ComposerRepaintInput = {
  placeholderInDom: true,
  probePending: false,
  viewMode: "conv",
  hasSession: true,
  deviceMatches: true,
};

test("a settled probe repaints the placeholder instead of skipping the sync", () => {
  // Regression: a cached render draws the placeholder while the probe is cold;
  // the follow-up load usually resolves through the incremental paths, which
  // used to leave "Loading composer…" on screen forever.
  assert.equal(needsComposerRepaint(base), true);
});

test("legacy settle also replaces the placeholder with the plain composer", () => {
  assert.equal(needsComposerRepaint({ ...base, probePending: false }), true);
});

test("an unresolved probe keeps the placeholder spinner in place", () => {
  assert.equal(needsComposerRepaint({ ...base, probePending: true }), false);
});

test("nothing to do when the real composer is already mounted", () => {
  assert.equal(needsComposerRepaint({ ...base, placeholderInDom: false }), false);
  assert.equal(needsComposerRepaint({ ...base, placeholderInDom: false, probePending: true }), false);
});

test("a repaint is skipped once the view or device moved away", () => {
  assert.equal(needsComposerRepaint({ ...base, viewMode: "newTask" }), false);
  assert.equal(needsComposerRepaint({ ...base, viewMode: "sessions" }), false);
  assert.equal(needsComposerRepaint({ ...base, hasSession: false }), false);
  assert.equal(needsComposerRepaint({ ...base, deviceMatches: false }), false);
});
