import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const style = readFileSync(new URL("../src/style.css", import.meta.url), "utf8");
const coco = readFileSync(new URL("../src/coco.css", import.meta.url), "utf8");
const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");

const marker = "@media (max-width: 768px) {";

function blockEnd(source: string, start: number): number {
  let depth = 0;
  for (let index = start; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    else if (source[index] === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  throw new Error("unclosed media block");
}

function mediaBlocks(source: string): string[] {
  const blocks: string[] = [];
  let from = 0;
  for (;;) {
    const start = source.indexOf(marker, from);
    if (start === -1) return blocks;
    const end = blockEnd(source, start);
    blocks.push(source.slice(start, end + 1));
    from = end + 1;
  }
}

function stripMobileBlocks(source: string): string {
  let rest = source;
  for (;;) {
    const start = rest.indexOf(marker);
    if (start === -1) return rest;
    rest = rest.slice(0, start) + rest.slice(blockEnd(rest, start) + 1);
  }
}

function rule(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)[ \\t]*${escaped}\\s*\\{([^{}]*)\\}`).exec(source);
  assert.ok(match, `${selector} is declared`);
  return match![1]!;
}

const mobile = mediaBlocks(style).join("\n");
const mobileCoco = mediaBlocks(coco).join("\n");
const desktopStyle = stripMobileBlocks(style);
const desktopCoco = stripMobileBlocks(coco);
const surfaces = [
  ".col-body",
  ".conv-scroll",
  ":root .coco-chat-scroll",
  ":root .coco-report-scroll",
  ".manage-body",
  ".devices-body",
  ".sheet-body",
] as const;

test("one mobile variable drives vertical overscroll on every CoCo surface", () => {
  assert.equal((mobile.match(/--mobile-overscroll-behavior-y:/g) ?? []).length, 1, "a single source of truth");
  assert.match(mobile, /--mobile-overscroll-behavior-y:\s*auto;/);
  assert.doesNotMatch(desktopStyle, /--mobile-overscroll-behavior-y/);

  const surfaceMatch = new RegExp(
    `(?:^|\\n)[ \\t]*([^\\n{}]+)\\s*\\{([^{}]*-webkit-overflow-scrolling:[^{}]*)\\}`,
  ).exec(mobile);
  assert.ok(surfaceMatch, "the mobile block owns one shared scroll rule");
  const declaredSelector = surfaceMatch![1]!.trim();
  const scrollRule = surfaceMatch![2]!;
  assert.match(scrollRule, /overflow-y:\s*scroll/);
  assert.match(scrollRule, /-webkit-overflow-scrolling:\s*touch/);
  assert.match(scrollRule, /overscroll-behavior-y:\s*var\(--mobile-overscroll-behavior-y\)/);
  assert.doesNotMatch(scrollRule, /contain|none/);
  assert.doesNotMatch(mobile, /overscroll-behavior-y:\s*contain/, "no surface keeps the old suppression");

  for (const surface of surfaces) {
    assert.ok(declaredSelector.includes(surface), `${surface} is in the shared rule`);
  }
  assert.match(declaredSelector, /:root \.coco-chat-scroll/, "coco.css loads after style.css and needs a stronger selector");
  assert.match(declaredSelector, /:root \.coco-report-scroll/, "the report scroller is declared in coco.css");
});

test("coco.css keeps its desktop containment", () => {
  assert.match(rule(desktopCoco, ".coco-chat-scroll"), /overscroll-behavior:\s*contain/);
  assert.match(rule(desktopCoco, ".coco-report-scroll"), /overscroll-behavior:\s*contain/);
  assert.match(rule(desktopStyle, ".col-body"), /overscroll-behavior:\s*contain/);
  assert.match(rule(desktopStyle, "html"), /overscroll-behavior:\s*none/);
  assert.match(rule(desktopStyle, "body"), /overscroll-behavior:\s*none/);
  assert.doesNotMatch(desktopStyle, /overscroll-behavior-y:\s*var\(/);
});

test("the three coco pages keep one pixel of scroll range so a short page still bounces", () => {
  const relative = rule(mobileCoco, ":is(.coco-roster, .coco-chat-scroll, .coco-report-scroll)");
  assert.match(relative, /position: relative/, "the sentinel needs the scroller as its containing block");

  const sentinel = rule(
    mobileCoco,
    ':is(.coco-roster, .coco-chat-scroll, .coco-report-scroll)::after',
  );
  assert.match(sentinel, /content: ""/);
  assert.match(sentinel, /position: absolute/);
  assert.match(sentinel, /inset: 100% 0 auto/, "one pixel below the padding box, never inside it");
  assert.match(sentinel, /height: 1px/);
  assert.match(sentinel, /pointer-events: none/);
  assert.doesNotMatch(desktopCoco, /::after\s*\{[^}]*inset: 100%/, "desktop keeps a real scroll range only");
});

test("the document guard stays in place so the floating head cannot be dragged", () => {
  assert.match(rule(desktopStyle, "html"), /overflow:\s*hidden/);
  assert.match(rule(desktopStyle, "body"), /overflow:\s*hidden/);
  assert.doesNotMatch(
    mobile,
    /(?:^|\n)\s*(?:html|body|\.col-body)\s*\{[^}]*overscroll/,
    "mobile must not re-enable document-level bounce or drop the list guard",
  );
  assert.match(main, /let scroller = col\.querySelector<HTMLElement>\(":scope > \.col-body"\);/);
  assert.match(main, /if \(!scroller\) \{/);
  assert.match(main, /scroller = el\("div", \{ class: "col-body" \}\);/);
  assert.match(main, /scroller\.replaceChildren\(content\);/);
  assert.ok(
    main.indexOf('import "./style.css"') < main.indexOf('import "./coco.css"'),
    "the :root overrides rely on this import order",
  );
});
