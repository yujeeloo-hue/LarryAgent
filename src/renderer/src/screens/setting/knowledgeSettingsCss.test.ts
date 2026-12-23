import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const knowledgeCss = readFileSync(new URL("./knowledgeSettings.css", import.meta.url), "utf8");
const settingCss = readFileSync(new URL("./setting.css", import.meta.url), "utf8");

function escaped(selector: string): string {
  return selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function bodies(selector: string, sheet: string): string[] {
  const pattern = new RegExp(`(^|\\n)${escaped(selector)}[^{]*\\{([\\s\\S]*?)\\}`, "g");
  return [...sheet.matchAll(pattern)].map((match) => match[2] ?? "");
}

test("the knowledge document title bar keeps the standard card header background", () => {
  const toolbar = bodies(".knowledge-document-view > .knowledge-document-toolbar", knowledgeCss);
  assert.ok(toolbar.length > 0, "missing knowledge document toolbar rule");
  for (const body of toolbar) {
    assert.doesNotMatch(body, /(^|[;\s])background(-color)?\s*:/, "toolbar must not override the card header background");
  }
  const header = bodies(".setting-card-header", settingCss);
  assert.ok(header.some((body) => /background:\s*var\(--hairline\)/.test(body)));
});
