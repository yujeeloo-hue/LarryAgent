import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");

test("the session column keeps its scroll container across rebuilds", () => {
  assert.match(
    main,
    /const scroller = col\.querySelector<HTMLElement>\(":scope > \.col-body"\);/,
    "reusing the .col-body element is what preserves scrollTop while the list refreshes",
  );
  assert.match(main, /if \(scroller\) \{\s*const scrollTop = scroller\.scrollTop;\s*scroller\.replaceChildren\(content\);\s*scroller\.scrollTop = scrollTop;/);
  assert.doesNotMatch(
    main,
    /col\.replaceChildren\(el\("div", \{ class: "col-body" \}, body\)\)/,
    "swapping in a fresh .col-body resets scrollTop, so a row under the finger snaps back",
  );
});

test("a first paint still builds the scroll container", () => {
  assert.match(main, /else col\.replaceChildren\(el\("div", \{ class: "col-body" \}, content\)\);/);
});
