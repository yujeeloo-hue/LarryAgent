import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const mobileCss = readFileSync(new URL("../src/mobile.css", import.meta.url), "utf8");

function extractTouchSelectionBlock(source: string): string {
  const marker = "@media (max-width: 768px), (hover: none) and (pointer: coarse) {";
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, "touch selection media query must exist in mobile.css");
  let depth = 0;
  for (let i = start; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error("unclosed media block");
}

const block = extractTouchSelectionBlock(mobileCss);

test("mobile touch rule disables selection on body with WebKit prefixes", () => {
  const bodyRule = block.match(/body\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(bodyRule, /-webkit-user-select:\s*none;/);
  assert.match(bodyRule, /(?:^|[\s;])user-select:\s*none;/);
  assert.match(bodyRule, /-webkit-touch-callout:\s*none;/);
});

test("mobile touch rule re-enables selection for inputs and copyable content", () => {
  const textRuleMatch = block.match(/:is\(([\s\S]*?)\)\s*\{([^}]*user-select:\s*text;[^}]*)\}/);
  assert.ok(textRuleMatch, "selectable content whitelist rule must exist");
  const selectors = textRuleMatch[1]!;
  const body = textRuleMatch[2]!;
  assert.match(body, /-webkit-user-select:\s*text;/);
  assert.match(body, /(?:^|[\s;])user-select:\s*text;/);
  assert.match(body, /-webkit-touch-callout:\s*default;/);
  for (const required of [
    "input",
    "textarea",
    '[contenteditable]:not([contenteditable="false"])',
    ".message-part-text",
    ".coco-message-content > .conversation-msg-body",
    ".content-card-tool-invocation-body",
    ".files-panel-preview-body",
    ".key-val",
    ".maint-log",
    ".kv dd",
  ]) {
    assert.ok(selectors.includes(required), `${required} must remain selectable`);
  }
});

test("mobile touch rule keeps buttons, summaries and gutters non-selectable inside content", () => {
  const matches = [...block.matchAll(/:is\(([\s\S]*?)\)\s*\{([^}]*)\}/g)];
  const relock = matches.find((m) => /user-select:\s*none;/.test(m[2]!));
  assert.ok(relock, "interactive sub-element re-lock rule must exist");
  const selectors = relock[1]!;
  const body = relock[2]!;
  assert.match(body, /-webkit-user-select:\s*none;/);
  assert.match(body, /-webkit-touch-callout:\s*none;/);
  for (const control of [
    "button",
    "summary",
    '[role="button"]',
    ".tool-file-gutter",
    ".content-card-code-header",
    ".content-card-tool-result-summary",
    ".conversation-reasoning-toggle",
  ]) {
    assert.ok(selectors.includes(control), `${control} must stay non-selectable`);
  }
});
