import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const css = readFileSync(new URL("./content-cards-modified-files.css", import.meta.url), "utf8");

function ruleBody(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(^|\\n)${escaped}\\s*\\{([\\s\\S]*?)\\}`).exec(css);
  assert.ok(match, `missing rule ${selector}`);
  return match[2] ?? "";
}

test("Changes card Revert button right margin matches its top and bottom margins", () => {
  const head = ruleBody(".turn-modified-files-head");
  const paddingMatch = /padding:\s*([^;]+);/.exec(head);
  assert.ok(paddingMatch, "missing padding declaration on .turn-modified-files-head");
  const parts = paddingMatch[1]!.trim().split(/\s+/);
  assert.equal(parts.length, 4, "expected 4-value padding on .turn-modified-files-head");
  const [top, right, bottom] = parts;
  assert.equal(top, "6px");
  assert.equal(bottom, "6px");
  assert.equal(right, top, "right padding must equal top/bottom padding");

  const btn = ruleBody(".turn-modified-files-btn");
  assert.match(btn, /margin:\s*0;/);
  assert.match(btn, /height:\s*24px;/);
});
