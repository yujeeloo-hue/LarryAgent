import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function readRepo(relativeFromHere: string): string {
  return readFileSync(new URL(relativeFromHere, import.meta.url), "utf8");
}

const tokensCss = readRepo("./tokens.css");
const selectionCss = readRepo("./text-selection.css");

function parseRuleSelectors(css: string): { selectors: string[]; body: string }[] {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: { selectors: string[]; body: string }[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(withoutComments)) !== null) {
    const selectors = (match[1] ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    rules.push({ selectors, body: match[2] ?? "" });
  }
  return rules;
}

test("tokens.css imports text-selection.css so all renderer windows inherit the policy", () => {
  assert.match(tokensCss, /@import\s+["']\.\/text-selection\.css["'];/);
});

test("text-selection.css enforces deny-by-default selection on html and body", () => {
  const rules = parseRuleSelectors(selectionCss);
  const rootRule = rules.find(
    (r) => r.selectors.includes("html") && r.selectors.includes("body"),
  );
  assert.ok(rootRule, "missing html, body rule");
  assert.match(rootRule.body, /user-select:\s*none;/);
  assert.match(rootRule.body, /-webkit-user-select:\s*none;/);
});

test("text-selection.css opts in conversation, document, code, Markdown, diff, log, and input regions", () => {
  const rules = parseRuleSelectors(selectionCss);
  const allowSelectors = new Set(
    rules
      .filter((r) => /(?<!-)\buser-select:\s*text;/.test(r.body))
      .flatMap((r) => r.selectors),
  );

  for (const required of [
    ".md-blocks",
    ".content-card-terminal",
    ".tool-file-lines",
    ".conversation-msg-user .conversation-msg-body",
    ".message-part-text",
    ".streaming-markdown",
    ".conversation-reasoning-cot",
    ".coco-team-msg-body",
    ".coco-prose",
    ".file-reader-doc-body",
    ".file-reader-code",
    ".tp-md-doc",
    ".tp-code-surface",
    ".tp-bg-log",
    ".workspace-changes-preview-body",
    ".directory-history-diff-metadata",
    ".knowledge-document-text",
    ".knowledge-plain-text",
    ".setting-editor-preview",
    ".skills-card-body",
    ".terminal-pane-output",
    ".devmode-panel-build-output",
    ".devmode-debug-console-output",
    ".log-drawer-list",
    ".timeline-raw-pane pre",
    "textarea",
    '[contenteditable=""]',
    '[contenteditable="true"]',
  ]) {
    assert.ok(allowSelectors.has(required), `missing allowlisted selector: ${required}`);
  }

  assert.ok(
    [...allowSelectors].some((s) => s.startsWith("input:not(")),
    "missing text input opt-in selector",
  );
});

test("text-selection.css excludes UI controls, images, labels, SVGs, headers, and gutters after the allowlist", () => {
  const rules = parseRuleSelectors(selectionCss);
  const allowIdx = rules.findIndex(
    (r) => r.selectors.includes(".md-blocks") && /(?<!-)\buser-select:\s*text;/.test(r.body),
  );
  const buttonExcludeIdx = rules.findIndex(
    (r) =>
      r.selectors.includes("button") &&
      /(?<!-)\buser-select:\s*none\s*!important;/.test(r.body),
  );
  const excludeIdx = rules.findIndex(
    (r) => r.selectors.includes("label") && /(?<!-)\buser-select:\s*none;/.test(r.body),
  );
  const editableIdx = rules.findIndex(
    (r) => r.selectors.includes("textarea") && /(?<!-)\buser-select:\s*text;/.test(r.body),
  );

  assert.ok(allowIdx > 0, "allowlist rule missing");
  assert.ok(buttonExcludeIdx > allowIdx, "button exclusion rule must come after allowlist");
  assert.ok(excludeIdx > buttonExcludeIdx, "inner UI exclusion rule must come after button exclusion");
  assert.ok(editableIdx > excludeIdx, "editable inputs rule must come after UI exclusion rule");

  const buttonExcluded = new Set(rules[buttonExcludeIdx]!.selectors);
  for (const required of [
    "button",
    "button *",
    '[role="button"]',
    '[role="button"] *',
    '[role="tab"]',
    '[role="tab"] *',
  ]) {
    assert.ok(buttonExcluded.has(required), `missing button-excluded selector: ${required}`);
  }

  const excluded = new Set(rules[excludeIdx]!.selectors);
  for (const required of [
    "label",
    "img",
    "summary",
    "summary *",
    "svg",
    ".content-card-code-header",
    ".tool-file-gutter",
    ".tool-file-diff-mark",
    ".tool-file-fold",
    ".tool-file-sbs-headers",
    ".tool-file-sbs-num",
    ".md-image-figure",
    ".conversation-msg-speaker",
    ".conversation-reasoning-toggle",
    ".content-card-approval-header",
    ".content-card-tool-header",
    ".coco-team-msg-head",
    ".tp-dock-peek",
    ".tp-dock-peek *",
  ]) {
    assert.ok(excluded.has(required), `missing excluded UI selector: ${required}`);
  }
});

test("text-selection.css never allows outer navigation/shell/chrome wrappers or button-based rows", () => {
  const rules = parseRuleSelectors(selectionCss);
  const allowSelectors = rules
    .filter((r) => /(?<!-)\buser-select:\s*text;/.test(r.body))
    .flatMap((r) => r.selectors);

  for (const forbidden of [
    ".sidebar",
    ".app-shell",
    ".agent-nav-item",
    ".title-bar",
    ".conversation-turn",
    ".conversation-messages",
    ".content-card-plan-title",
    ".devmode-build-problem",
    ".devmode-references-row",
    ".content-card-tool-summary",
  ]) {
    assert.ok(!allowSelectors.includes(forbidden), `must not allowlist ${forbidden}`);
  }
});
