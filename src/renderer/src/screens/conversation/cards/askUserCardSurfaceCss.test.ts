import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const panel = readFileSync(new URL("../../../../../shared/ask-user-panel.css", import.meta.url), "utf8");
const markdown = readFileSync(new URL("./content-cards-markdown.css", import.meta.url), "utf8");

function ruleBody(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = source.match(new RegExp(`^${escaped}\\s*\\{([^}]*)\\}`, "m"));
  assert.ok(match, `missing rule for ${selector}`);
  return match[1]!;
}

function declaration(body: string, property: string): string {
  const match = body.match(new RegExp(`(?:^|;)\\s*${property}:\\s*([^;]+);`));
  assert.ok(match, `missing ${property} declaration`);
  return match[1]!.replace(/\s+/g, " ");
}

const compact = (value: string) => value.replace(/\s+/g, "").replace(/\b0\.(\d)/g, ".$1");

describe("ask_user card matches the neutral tool card palette", () => {
  const baseCard = ruleBody(markdown, ".content-card");

  it("reuses the shared card surface and hairline border while asking", () => {
    const asking = ruleBody(
      panel,
      ':root:not([data-theme="light"]) .content-card-tool-invocation.content-card-ask-user-tool.is-asking',
    );
    assert.equal(
      compact(declaration(asking, "background")),
      compact(declaration(baseCard, "background")),
    );
    assert.equal(
      compact(declaration(asking, "border-color")),
      compact(declaration(baseCard, "border").split(" ").at(-1)!),
    );
  });

  it("keeps the text color at --fg instead of the muted pending tone", () => {
    assert.match(
      ruleBody(panel, ".content-card-tool-invocation.content-card-ask-user-tool"),
      /color:\s*var\(--fg\);/,
    );
  });

  it("does not restate a brighter ring or an elevated slab for light theme", () => {
    assert.doesNotMatch(panel, /content-card-ask-user-tool\.is-asking[^{]*\{[^}]*--bg-elevated/);
    assert.doesNotMatch(panel, /content-card-ask-user-tool\.is-asking[^{]*\{[^}]*tint-rgb\)\s*,\s*\.12/);
  });

  it("keeps the grouped ask stepper on the same neutral surface and hairline", () => {
    const stepper = ruleBody(panel, ".ask-stepper");
    assert.equal(
      compact(declaration(stepper, "background")),
      compact(declaration(baseCard, "background")),
    );
    assert.equal(
      compact(declaration(stepper, "border")),
      compact(`1px solid ${declaration(baseCard, "border").split(" ").at(-1)!}`),
    );
    const light = ruleBody(panel, ':root[data-theme="light"] .ask-stepper');
    assert.equal(compact(declaration(light, "background")), "#ffffff");
    assert.equal(compact(declaration(light, "border-color")), "var(--border-solid)");
    assert.doesNotMatch(panel, /(^|\n)\.ask-stepper\s*\{[^}]*--bg-elevated/);
    assert.doesNotMatch(panel, /(^|\n)\.ask-stepper\s*\{[^}]*tint-rgb\)\s*,\s*\.12/);
  });
});
