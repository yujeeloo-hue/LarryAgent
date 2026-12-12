import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const css = readFileSync(new URL("./collaborative.css", import.meta.url), "utf8");
const devmode = readFileSync(new URL("./devmode.css", import.meta.url), "utf8");

function rule(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = source.match(new RegExp(`(^|\\n)${escaped}\\s*\\{([\\s\\S]*?)\\}`));
  assert.ok(match, `missing rule: ${selector}`);
  return match[2]!;
}

function token(block: string, name: string): string {
  const match = block.match(new RegExp(`${name}:\\s*([^;]+);`));
  assert.ok(match, `missing token: ${name}`);
  return match[1]!.replace(/\s+/g, " ").trim();
}

test("the repository settings popup declares one control height", () => {
  assert.equal(token(rule(css, ".collaborative-settings"), "--collaborative-control-height"), "27px");
});

test("every control inside the popup is driven by that height", () => {
  const height = "var(--collaborative-control-height)";
  assert.equal(token(rule(css, ".collaborative-settings input"), "height"), height);
  assert.equal(token(rule(css, ".collaborative-settings .app-dropdown-btn"), "height"), height);
  assert.equal(token(rule(css, ".collaborative-settings-actions .devmode-commit-btn"), "height"), height);
  assert.equal(token(rule(devmode, ".devmode-build-menu .app-dropdown-btn"), "height"), "27px");
});

test("the secondary action reads as a 27px block on the dark popup surface", () => {
  const secondary = rule(css, ".collaborative-settings-actions .devmode-commit-btn:not(.is-primary)");
  assert.equal(token(secondary, "border-color"), "var(--pane-divider)");
  assert.doesNotMatch(secondary, /--border\b/);
  assert.equal(token(rule(devmode, ".devmode-commit-btn"), "height"), "27px");
  assert.equal(token(rule(devmode, ".devmode-commit-btn.is-primary"), "border-color"), "transparent");
});
