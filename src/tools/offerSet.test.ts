import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import {
  COMPUTER_USE_TOOL_NAMES,
  DEFAULT_OFFERED_TOOL_NAMES,
  MAX_USER_OFFERED_TOOLS,
  computeAutoOrganizeBaseline,
  resolveAlwaysOfferedToolNames,
} from "./offerSet.js";
import {
  clearToolOfferStateForTests,
  setComputerUseToolsIncluded,
  setToolOfferAutoBaseline,
  setToolOfferOverride,
} from "./offerConfig.js";

after(() => {
  clearToolOfferStateForTests();
});

describe("default tool offer set", () => {
  it("cap covers every default entry (no silent truncation)", () => {
    assert.ok(
      DEFAULT_OFFERED_TOOL_NAMES.length <= MAX_USER_OFFERED_TOOLS,
      `DEFAULT_OFFERED_TOOL_NAMES (${DEFAULT_OFFERED_TOOL_NAMES.length}) exceeds MAX_USER_OFFERED_TOOLS (${MAX_USER_OFFERED_TOOLS}); tail entries would be silently deferred`,
    );
  });

  it("symbols is offered eagerly on a fresh install (regression: 17th default was dropped at cap 16)", () => {
    clearToolOfferStateForTests();
    const offered = resolveAlwaysOfferedToolNames(DEFAULT_OFFERED_TOOL_NAMES);
    for (const name of DEFAULT_OFFERED_TOOL_NAMES) {
      assert.ok(offered.has(name), `${name} missing from default offers`);
    }
  });

  it("auto-organize with no stats falls back to defaults including symbols", () => {
    clearToolOfferStateForTests();
    const baseline = computeAutoOrganizeBaseline({
      registryNames: DEFAULT_OFFERED_TOOL_NAMES,
      callCounts: [],
    });
    assert.ok(baseline.includes("symbols"));
  });

  it("controls Computer Use tools exclusively via the Computer Use setting and excludes them from auto-organize baseline", () => {
    clearToolOfferStateForTests();
    const registry = [...DEFAULT_OFFERED_TOOL_NAMES, ...COMPUTER_USE_TOOL_NAMES];
    const offeredByDefault = resolveAlwaysOfferedToolNames(registry);
    for (const name of DEFAULT_OFFERED_TOOL_NAMES) {
      assert.ok(offeredByDefault.has(name), `${name} should stay offered`);
    }
    for (const name of COMPUTER_USE_TOOL_NAMES) {
      assert.ok(offeredByDefault.has(name), `${name} should be offered by default`);
    }

    // Per-tool false overrides cannot turn off individual Computer Use tools.
    setToolOfferOverride("computer_handoff", false);
    assert.equal(resolveAlwaysOfferedToolNames(registry).has("computer_handoff"), true);

    // Turning off the Computer Use setting defers all Computer Use tools even if
    // stale per-tool true overrides or baseline entries exist.
    setComputerUseToolsIncluded(false);
    setToolOfferOverride("computer_mouse", true);
    setToolOfferAutoBaseline(["computer_screen", ...DEFAULT_OFFERED_TOOL_NAMES]);
    const offeredWhenDisabled = resolveAlwaysOfferedToolNames(registry);
    for (const name of COMPUTER_USE_TOOL_NAMES) {
      assert.equal(offeredWhenDisabled.has(name), false, `${name} should be deferred when disabled`);
    }

    // Auto-organize never spends user baseline slots on Computer Use tools.
    const baseline = computeAutoOrganizeBaseline({
      registryNames: registry,
      callCounts: [
        { name: "computer_mouse", calls: 999 },
        { name: "computer_batch", calls: 500 },
        { name: "read_file", calls: 10 },
      ],
    });
    for (const name of COMPUTER_USE_TOOL_NAMES) {
      assert.equal(baseline.includes(name), false, `${name} should not enter user baseline`);
    }
    assert.ok(baseline.includes("read_file"));
    clearToolOfferStateForTests();
  });
});