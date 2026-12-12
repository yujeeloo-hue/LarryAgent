import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function readRepo(relativeFromHere: string): string {
  return readFileSync(new URL(relativeFromHere, import.meta.url), "utf8");
}

const sharedCss = readRepo("./navigation-selection.css");
const shellCss = readRepo("./shell.css");
const settingCss = readRepo("../screens/setting/setting.css");
const toolsCss = readRepo("../screens/tools/tools.css");
const cocoCss = readRepo("../screens/coco/coco.css");
const fileReaderCss = readRepo("../screens/reader/file-reader.css");
const mainTs = readRepo("../main.ts");
const readerMainTs = readRepo("../readerMain.ts");
const clientPreviewTs = readRepo("../../../../site/src/client-preview.ts");
const relayStyleCss = readRepo("../../../../relay/web/src/style.css");
const relayManageCss = readRepo("../../../../relay/web/src/manage-navigation.css");
const relayMobileCss = readRepo("../../../../relay/web/src/mobile.css");

const ACTIVE_SELECTORS = [
  ".agent-nav-item.is-active",
  '.setting-category-tab[aria-selected="true"]',
  '.tools-category-tab[aria-selected="true"]',
  ".coco-nav-item.active",
  ".workspace-sessions .session-row.is-viewing",
  ".file-reader-outline-link.active",
  ".side-device-row > .side-item.selected",
  ".side-sub-item.selected",
  ".session-row.active",
  '.manage-nav-rows .side-item[aria-current="page"]',
];

const BASE_SELECTORS = [
  ".agent-nav-item",
  ".setting-category-tab",
  ".tools-category-tab",
  ".coco-nav-item",
  ".workspace-sessions .session-row",
  ".file-reader-outline-link",
  ".side-device-row > .side-item",
  ".side-sub-item",
  ".session-row",
  ".manage-nav-rows .side-item",
];

test("navigation-selection.css defines shared nav geometry and selected surface tokens", () => {
  for (const decl of [
    "--nav-item-height: 39px;",
    "--nav-item-line-height: 18px;",
    "--nav-item-padding-block: 9px;",
    "--nav-item-padding-inline: 11px;",
    "--nav-item-radius: 7px;",
    "--nav-active-bg: rgba(var(--accent-rgb), 0.12);",
    "--nav-active-fg: var(--accent);",
    "--nav-active-weight: 500;",
  ]) {
    assert.ok(sharedCss.includes(decl), `missing token declaration: ${decl}`);
  }

  assert.match(sharedCss, /:where\(:root\)\s*\{/);
  const baseMatch = sharedCss.match(/:where\((\s*\.agent-nav-item[\s\S]*?)\)\s*\{([\s\S]*?)\}/);
  assert.ok(baseMatch, "missing zero-specificity :where(...) base geometry rule");
  for (const selector of BASE_SELECTORS) {
    assert.ok(baseMatch[1]!.includes(selector), `base geometry missing ${selector}`);
  }
  assert.match(baseMatch[2]!, /min-height:\s*var\(--nav-item-height\);/);
  assert.match(baseMatch[2]!, /line-height:\s*var\(--nav-item-line-height\);/);
  assert.match(baseMatch[2]!, /border-radius:\s*var\(--nav-item-radius\);/);

  const activeMatch = sharedCss.match(/:is\(([\s\S]*?)\)\s*\{([\s\S]*?)\}/);
  assert.ok(activeMatch, "missing shared active surface rule");
  for (const selector of ACTIVE_SELECTORS) {
    assert.ok(activeMatch[1]!.includes(selector), `active rule missing ${selector}`);
  }
  assert.match(activeMatch[2]!, /background:\s*var\(--nav-active-bg\);/);
  assert.match(activeMatch[2]!, /color:\s*var\(--nav-active-fg\);/);
  assert.match(activeMatch[2]!, /font-weight:\s*var\(--nav-active-weight\);/);

  assert.doesNotMatch(sharedCss, /::before|--nav-indicator-/);
});

test("Relay's vertical indicator is declared in the Relay stylesheet", () => {
  const barMatch = relayStyleCss.match(/:is\(([\s\S]*?)\)::before\s*\{([\s\S]*?)\}/);
  assert.ok(barMatch, "missing Relay indicator rule");
  for (const selector of ACTIVE_SELECTORS.slice(-4)) {
    assert.ok(barMatch[1]!.includes(selector), `Relay indicator rule missing ${selector}`);
  }
  for (const selector of ACTIVE_SELECTORS.slice(0, -4)) {
    assert.ok(!barMatch[1]!.includes(selector), `desktop selector in Relay indicator rule: ${selector}`);
  }
  assert.match(barMatch[2]!, /inset-inline-start:\s*0;/);
  assert.match(barMatch[2]!, /top:\s*50%;/);
  assert.match(barMatch[2]!, /width:\s*3px;/);
  assert.match(barMatch[2]!, /height:\s*17px;/);
  assert.match(barMatch[2]!, /transform:\s*translateY\(-50%\);/);
  assert.match(barMatch[2]!, /border-radius:\s*3px;/);
  assert.doesNotMatch(barMatch[2]!, /inset-block:/);
});

test("every client window entry, preview, and Relay stylesheet imports navigation-selection.css", () => {
  assert.match(mainTs, /import\s+["']\.\/styles\/navigation-selection\.css["'];/);
  assert.match(readerMainTs, /import\s+["']\.\/styles\/navigation-selection\.css["'];/);
  assert.match(clientPreviewTs, /import\s+["']\.\.\/\.\.\/src\/renderer\/src\/styles\/navigation-selection\.css["'];/);
  assert.match(relayStyleCss, /@import\s+["']\.\.\/\.\.\/\.\.\/src\/renderer\/src\/styles\/navigation-selection\.css["'];/);
});

test("desktop and Relay vertical nav stylesheets delegate height, line-height, and active styling to shared tokens", () => {
  for (const [name, css] of [
    ["shell.css", shellCss],
    ["setting.css", settingCss],
    ["tools.css", toolsCss],
    ["coco.css", cocoCss],
    ["file-reader.css", fileReaderCss],
    ["relay/web/src/style.css", relayStyleCss],
    ["relay/web/src/manage-navigation.css", relayManageCss],
  ] as const) {
    assert.match(css, /min-height:\s*var\(--nav-item-height\);/, `${name} must use --nav-item-height`);
    assert.match(css, /line-height:\s*var\(--nav-item-line-height\);/, `${name} must use --nav-item-line-height`);
  }

  assert.doesNotMatch(settingCss, /\.setting-category-tab\s*\{[^}]*min-height:\s*32px;/);
  assert.doesNotMatch(fileReaderCss, /\.file-reader-outline-link\.active\s*\{/);
  assert.doesNotMatch(fileReaderCss, /border-left:\s*2px/);
  assert.doesNotMatch(relayManageCss, /\.manage-nav-rows\s+\.side-item\s*\{[^}]*min-height:\s*34px;/);
  assert.doesNotMatch(relayManageCss, /\.manage-nav-rows\s+\.side-item\[aria-current="page"\]\s*\{/);
  assert.doesNotMatch(relayStyleCss, /\.side-sub-item\.selected\s+\.name\s*\{[^}]*text-shadow:/);
  assert.doesNotMatch(relayStyleCss, /\.session-row\.active::before\s*\{/);
  assert.match(relayMobileCss, /--nav-item-line-height:\s*21px;/);
});
