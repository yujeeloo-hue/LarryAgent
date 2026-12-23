import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const settingCss = readFileSync(new URL("./setting.css", import.meta.url), "utf8");

function escaped(selector: string): string {
  return selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function bodies(selector: string): string[] {
  const pattern = new RegExp(`(^|\\n)${escaped(selector)}[^{]*\\{([\\s\\S]*?)\\}`, "g");
  return [...settingCss.matchAll(pattern)].map((match) => match[2] ?? "");
}

test("a provider detail that opens the card body keeps card padding without a separator", () => {
  const firstChild = bodies(".setting-screen .setting-card-body > .setting-provider-detail:first-child");
  assert.ok(firstChild.length > 0, "missing first-child provider detail rule");
  assert.match(firstChild[0]!, /(^|[\s;])padding-top:\s*0\s*;/);
  assert.match(firstChild[0]!, /(^|[\s;])border-top:\s*0\s*;/);
  const base = bodies(".setting-provider-detail");
  assert.ok(base.length > 0, "missing base provider detail rule");
  assert.match(base[0]!, /(^|[\s;])border-top:\s*1px solid var\(--border\)\s*;/);
});

test("secret key controls keep the same 34px box as the dropdown beside them", () => {
  const controls = bodies(
    ".setting-screen :is(.setting-field .app-dropdown-btn, .setting-inline-field .app-dropdown-btn, input.setting-input:not([type=\"range\"]))",
  );
  assert.ok(controls.some((body) => /min-height:\s*34px/.test(body)));
  const keyInput = bodies(".setting-key-input");
  assert.ok(keyInput.some((body) => /min-height:\s*34px/.test(body)));
});
