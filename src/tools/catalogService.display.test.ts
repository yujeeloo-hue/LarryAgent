import assert from "node:assert/strict";
import { before, beforeEach, describe, it } from "node:test";
import { registerBuiltins } from "./index.js";
import {
  listToolCatalog,
  setToolCatalogDisplay,
  setToolCatalogOffer,
} from "./catalogService.js";
import {
  clearToolOfferStateForTests,
  getAllToolOfferOverrides,
  setComputerUseToolsIncluded,
} from "./offerConfig.js";
import { COMPUTER_USE_TOOL_NAMES } from "./offerSet.js";
import { computerUseEnabled } from "../platformCaps.js";
import {
  clearToolDisplayStateForTests,
  getAllToolDisplayOverrides,
} from "./displayConfig.js";

before(() => {
  registerBuiltins();
});

beforeEach(() => {
  clearToolDisplayStateForTests();
});

function findEntry(name: string) {
  const entry = listToolCatalog().find((t) => t.name === name);
  assert.ok(entry, `catalog entry missing: ${name}`);
  return entry;
}

describe("catalog display visibility", () => {
  it("defaults every entry to visible", () => {
    const entry = findEntry("get_current_time");
    assert.equal(entry.visible, true);
    assert.equal(entry.displayLocked, undefined);
  });

  it("locks always-visible tools with displayLocked", () => {
    for (const name of [
      "ask_user",
      "request_full_permissions",
      "create_plan",
      "update_plan",
      "complete_plan",
    ]) {
      const entry = findEntry(name);
      assert.equal(entry.visible, true, name);
      assert.equal(entry.displayLocked, true, name);
    }
  });

  it("setToolCatalogDisplay(false) hides, (true) restores sparse", () => {
    const hidden = setToolCatalogDisplay("get_current_time", false);
    assert.equal(hidden.visible, false);
    assert.equal(hidden.displayLocked, undefined);
    assert.deepEqual(getAllToolDisplayOverrides(), {
      get_current_time: false,
    });
    assert.equal(findEntry("get_current_time").visible, false);

    const shown = setToolCatalogDisplay("get_current_time", true);
    assert.equal(shown.visible, true);
    assert.deepEqual(getAllToolDisplayOverrides(), {});
    assert.equal(findEntry("get_current_time").visible, true);
  });

  it("setToolCatalogDisplay ignores locked tools (no override stored)", () => {
    for (const name of ["ask_user", "create_plan", "complete_plan"]) {
      const updated = setToolCatalogDisplay(name, false);
      assert.equal(updated.visible, true, name);
      assert.equal(updated.displayLocked, true, name);
    }
    assert.deepEqual(getAllToolDisplayOverrides(), {});
  });

  it("setToolCatalogDisplay throws for unknown tools", () => {
    assert.throws(() => setToolCatalogDisplay("no_such_tool", false), /Unknown tool/);
  });
});

describe("catalog Computer Use offer lock", () => {
  it("locks Computer Use tool offers and ignores per-tool setToolCatalogOffer calls", () => {
    if (!computerUseEnabled) return;
    clearToolOfferStateForTests();
    try {
      for (const name of COMPUTER_USE_TOOL_NAMES) {
        const entry = findEntry(name);
        assert.equal(entry.offered, true, `${name} offered by default`);
        assert.equal(entry.offerLocked, true, `${name} offerLocked`);
        const afterFalse = setToolCatalogOffer(name, false);
        assert.equal(afterFalse.offered, true, `${name} stays offered`);
        assert.equal(afterFalse.offerLocked, true, `${name} stays locked`);
      }
      assert.deepEqual(getAllToolOfferOverrides(), {});

      setComputerUseToolsIncluded(false);
      for (const name of COMPUTER_USE_TOOL_NAMES) {
        const entry = findEntry(name);
        assert.equal(entry.offered, false, `${name} deferred when setting off`);
        assert.equal(entry.offerLocked, true, `${name} stays locked when setting off`);
        const afterTrue = setToolCatalogOffer(name, true);
        assert.equal(afterTrue.offered, false, `${name} cannot be overridden true`);
      }
      assert.deepEqual(getAllToolOfferOverrides(), {});
    } finally {
      clearToolOfferStateForTests();
    }
  });
});
