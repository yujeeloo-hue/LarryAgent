import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const settingCss = readFileSync(new URL("./setting.css", import.meta.url), "utf8");

function escaped(selector: string): string {
  return selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function ruleBody(css: string, selector: string): string {
  const match = new RegExp(`(^|\\n)${escaped(selector)}\\s*\\{([\\s\\S]*?)\\}`).exec(css);
  assert.ok(match, `missing rule ${selector}`);
  return match[2] ?? "";
}

test("setting content keeps a 16px bottom edge gap across desktop and narrow layouts", () => {
  const content = ruleBody(settingCss, ".setting-content");
  assert.match(
    content,
    /padding:\s*var\(--secondary-content-padding-top\)\s+var\(--secondary-content-inline-end\)\s+16px\s+var\(--secondary-content-inline-start\);/,
  );

  const narrowStart = settingCss.indexOf("@container settings (max-width: 480px)");
  assert.notEqual(narrowStart, -1, "missing narrow settings container block");
  const narrowBlock = settingCss.slice(narrowStart, settingCss.indexOf("\n}\n", narrowStart) + 2);
  assert.match(
    narrowBlock,
    /\.setting-content\s*\{\s*padding:\s*14px\s+var\(--secondary-content-inline-end\)\s+16px;\s*\}/,
  );
});

test("viewport-sized setting panels preserve the 16px bottom gap even when short windows scroll", () => {
  const panelSelector = '.setting-category-panel:is([data-category="memory"], [data-category="knowledge"]):not([hidden])';
  const panel = ruleBody(settingCss, panelSelector);
  assert.match(panel, /display:\s*flex;/);
  assert.match(panel, /flex-direction:\s*column;/);
  assert.match(panel, /min-height:\s*100%;/);
  assert.doesNotMatch(panel, /(^|[\s;])height:\s*100%;/);

  const listSelector = '.setting-category-panel:is([data-category="memory"], [data-category="knowledge"]) > .setting-card-list';
  const list = ruleBody(settingCss, listSelector);
  assert.match(list, /flex:\s*1 0 auto;/);
});
