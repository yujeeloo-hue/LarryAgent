import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const css = readFileSync(new URL("./skills.css", import.meta.url), "utf8");

function rule(selector: string): string {
  const index = css.indexOf(`${selector} {`);
  assert.notEqual(index, -1, `missing rule: ${selector}`);
  const end = css.indexOf("}", index);
  return css.slice(index, end);
}

test("the scope pill matches the confirmed demo geometry", () => {
  const cell = rule(".skills-card-scope-cell");
  assert.match(cell, /width: 92px/);
  assert.match(cell, /justify-content: center/);

  const pill = rule(".skills-scope-pill");
  assert.match(pill, /min-width: 68px/);
  assert.match(pill, /height: 20px/);
  assert.match(pill, /padding: 0 9px/);
  assert.match(pill, /border-radius: 999px/);
  assert.match(pill, /--scope-fill-mix: 44%/);
  assert.match(pill, /border: 1px solid color-mix\(in srgb, var\(--scope-color\) 26%, transparent\)/);

  assert.match(rule(".skills-scope-fill"), /width: var\(--rate, 0%\)/);
  assert.match(rule(".skills-scope-pill[data-rate=\"good\"]"), /--scope-color: var\(--success-text\)/);
  assert.match(rule(".skills-scope-pill[data-rate=\"warn\"]"), /--scope-color: var\(--warn-text\)/);
  assert.match(rule(".skills-scope-pill[data-rate=\"bad\"]"), /--scope-color: var\(--danger-text\)/);
  assert.match(rule(".skills-scope-label"), /font-size: 11px/);
  assert.match(rule(".skills-scope-label"), /font-weight: 600/);
});

test("the detail surface and action tab follow the merged frame", () => {
  const details = rule(".skills-card-details");
  assert.match(details, /padding: 45px 16px 16px/);
  assert.match(details, /gap: 0/);
  assert.match(details, /border-top: 1px solid var\(--border\)/);

  const surface = rule(".skills-detail-surface");
  assert.match(surface, /overflow: hidden/);
  assert.match(surface, /border: 1px solid var\(--border\)/);
  assert.match(surface, /border-radius: 8px 0 8px 8px/);

  const editor = rule(".skills-detail-editor");
  assert.match(editor, /border-radius: 8px 8px 0 0/);
  assert.match(editor, /box-shadow: inset 0 1px 0 var\(--border\)/);

  const tab = rule(".skills-detail-tab");
  assert.match(tab, /top: -32px/);
  assert.match(tab, /right: 0/);
  assert.match(tab, /height: 33px/);
  assert.match(tab, /padding: 1px 4px/);
  assert.match(tab, /border-bottom: 0/);
  assert.match(tab, /border-radius: 8px 8px 0 0/);
  assert.match(tab, /background: var\(--detail-tone\)/);

  const fillet = rule(".skills-detail-tab-fillet");
  assert.match(fillet, /left: -9px/);
  assert.match(fillet, /width: 8px/);
  assert.match(fillet, /height: 9px/);
  assert.match(rule(".skills-detail-tab-fillet-arc"), /stroke: var\(--border\)/);

  const body = rule(".skills-card-body");
  assert.match(body, /max-height: 120px/);
  assert.match(body, /padding: 10px 12px/);
  assert.doesNotMatch(body, /border:/);
});

test("scroll fade and search placement stay on the shared implementation", () => {
  assert.match(rule(".skills-card-body.is-fade-top"), /mask-image: linear-gradient\(to bottom, transparent 0, #000 16px\)/);
  assert.match(rule(".skills-card-body.is-fade-bottom"), /mask-image: linear-gradient\(to bottom, #000 calc\(100% - 16px\), transparent 100%\)/);
  assert.doesNotMatch(css, /\.skills-tabs-search/);
  assert.doesNotMatch(css, /width: 200px/);
  assert.doesNotMatch(css, /\.skills-library-toolbar/);
  assert.doesNotMatch(css, /\.skills-card-workflows-meta/);
});

test("the library title bar carries curation and the install/add actions", () => {
  const tabs = rule(".skills-library-tabs");
  assert.match(tabs, /flex-wrap: wrap/);
  assert.match(tabs, /padding: 8px 10px/);
  assert.match(tabs, /gap: 10px/);

  const actions = rule(".skills-library-actions");
  assert.match(actions, /justify-content: flex-end/);
  assert.match(actions, /gap: 8px/);
  assert.match(actions, /flex: 1 1 0/);
  assert.match(actions, /margin-left: auto/);

  assert.match(css, /@container toolsnav \(max-width: 960px\) \{[\s\S]*?\.skills-library-actions \.skills-action-label \{ display: none; \}/);
  assert.match(css, /@container toolsnav \(max-width: 960px\) \{[\s\S]*?width: 32px; padding: 0; justify-content: center;/);
  assert.match(css, /@container toolsnav \(max-width: 740px\) \{[\s\S]*?\.skills-library-actions \{ flex: 1 1 100%; \}/);
  assert.doesNotMatch(css, /\.skills-curation/);
  assert.match(rule(".skills-screen .skills-curate-btn"), /background: transparent/);
});

test("the light theme keeps the detail tone aligned", () => {
  assert.match(css, /:root\[data-theme="light"\] \.skills-screen \{ --detail-tone: #f7f7f7; \}/);
  assert.match(rule(".skills-screen"), /--detail-tone: #222222/);
});

test("the inline curate progress strip stays minimal and crisp in both themes", () => {
  const strip = rule(".skills-curate-strip");
  assert.match(strip, /border-bottom: 1px solid var\(--border\)/);
  assert.match(rule(".skills-curate-bar"), /height: 3px/);
  assert.match(rule(".skills-curate-bar-fill"), /width: var\(--progress, 0%\)/);
  assert.match(css, /:root\[data-theme="light"\] \.skills-screen :is\([^)]*\.skills-curate-strip[^)]*\) \{ background: #ffffff; \}/);
});
