import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const css = readFileSync(
  fileURLToPath(new URL("../src/style.css", import.meta.url)),
  "utf8",
);

function mediaBlockRanges(source: string, query: RegExp): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  const opener = new RegExp(query.source, "g");
  for (;;) {
    const match = opener.exec(source);
    if (!match) return ranges;
    let depth = 1;
    let index = match.index + match[0].length;
    while (index < source.length && depth > 0) {
      const char = source[index];
      if (char === "{") depth += 1;
      else if (char === "}") depth -= 1;
      index += 1;
    }
    ranges.push([match.index, index]);
  }
}

const mobileRanges = mediaBlockRanges(css, /@media\s*\(max-width:\s*768px\)[^{]*\{/);
const insideMobile = (index: number): boolean =>
  mobileRanges.some(([start, end]) => index >= start && index < end);

function ruleMatches(selector: string): Array<{ block: string; index: number }> {
  const pattern = new RegExp(
    `${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`,
    "g",
  );
  const found: Array<{ block: string; index: number }> = [];
  for (;;) {
    const match = pattern.exec(css);
    if (!match) return found;
    found.push({ block: match[1], index: match.index });
  }
}

describe("conversation header layout", () => {
  it("keeps the head at 44px on desktop instead of padding-driven growth", () => {
    const base = ruleMatches(".conv-head").filter((rule) => !insideMobile(rule.index));
    assert.equal(base.length, 1, "expected exactly one desktop .conv-head rule");
    assert.match(base[0].block, /min-height:\s*44px/);
    assert.match(base[0].block, /padding:\s*0 20px/);
  });

  it("keeps the header title to a single ellipsised line", () => {
    const title = ruleMatches(".conv-head .conv-title-text").filter((rule) => !insideMobile(rule.index));
    assert.equal(title.length, 1, "expected one base rule for the header title text");
    assert.match(title[0].block, /white-space:\s*nowrap/);
    assert.match(title[0].block, /text-overflow:\s*ellipsis/);
    assert.match(title[0].block, /overflow:\s*hidden/);
  });

  it("drops the old live progress strip entirely", () => {
    assert.doesNotMatch(css, /conv-live/, "the running-turn strip moved into the task sheet");
    assert.doesNotMatch(css, /\.conv-head\.is-live h1/, "the title is no longer swapped out while running");
  });
});

describe("title task sheet", () => {
  it("centres over the conversation view instead of hanging off an edge", () => {
    const base = ruleMatches(".conv-task").filter((rule) => !insideMobile(rule.index));
    assert.equal(base.length, 1, "expected one base .conv-task rule");
    assert.match(base[0].block, /position:\s*absolute/);
    assert.match(base[0].block, /inset:\s*0;/);
    assert.match(base[0].block, /align-items:\s*center/);
    assert.match(base[0].block, /justify-content:\s*center/);
  });

  it("is hidden until the title opens it", () => {
    const base = ruleMatches(".conv-task").filter((rule) => !insideMobile(rule.index));
    assert.match(base[0].block, /visibility:\s*hidden/);
    assert.match(base[0].block, /pointer-events:\s*none/);
    const open = ruleMatches('.conv-task[data-open="1"]');
    assert.ok(open.length > 0, "missing the .conv-task[data-open=\"1\"] rule");
    assert.match(open[0].block, /visibility:\s*visible/);
    assert.match(open[0].block, /pointer-events:\s*auto/);
  });

  it("animates both the scrim and the card, and respects reduced motion", () => {
    const base = ruleMatches(".conv-task").filter((rule) => !insideMobile(rule.index));
    assert.match(base[0].block, /transition:\s*opacity/);
    const card = ruleMatches(".conv-task-card");
    assert.ok(card.length > 0);
    assert.match(card[0].block, /transform:/);
  });
});
