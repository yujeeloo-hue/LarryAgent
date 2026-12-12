import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function readRepo(relativeFromHere: string): string {
  return readFileSync(new URL(relativeFromHere, import.meta.url), "utf8");
}

const sharedCss = readRepo("./navigation-selection.css");
const elevatedCss = readRepo("./navigation-selection-elevated.css");
const mainTs = readRepo("../main.ts");
const readerMainTs = readRepo("../readerMain.ts");
const relayStyleCss = readRepo("../../../../relay/web/src/style.css");
const clientPreviewTs = readRepo("../../../../site/src/client-preview.ts");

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

const DESKTOP_SHEETS = [
  ["shell.css", readRepo("./shell.css")],
  ["setting.css", readRepo("../screens/setting/setting.css")],
  ["tools.css", readRepo("../screens/tools/tools.css")],
  ["coco.css", readRepo("../screens/coco/coco.css")],
  ["file-reader.css", readRepo("../screens/reader/file-reader.css")],
] as const;

function rgbaAlpha(value: string): number {
  const match = value.match(/^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([\d.]+)\s*\)$/);
  assert.ok(match, `expected translucent rgba(...) color, got: ${value}`);
  return Number(match[1]);
}

test("elevated nav selection defines translucent theme surfaces without a rail", () => {
  const darkBlock = elevatedCss.match(/:root\s*\{([\s\S]*?)\}/);
  assert.ok(darkBlock, "missing dark token block");
  for (const decl of [
    "--nav-active-bg: rgba(54, 62, 74, 0.36);",
    "--nav-active-hover-bg: rgba(54, 62, 74, 0.48);",
    "--nav-active-fg: #f4f7fa;",
    "--nav-active-weight: 600;",
    "--nav-active-transition-duration: 120ms;",
  ]) {
    assert.ok(darkBlock[1]!.includes(decl), `dark tokens missing ${decl}`);
  }
  for (const layer of [
    "inset 0 -1px 0 rgba(0, 0, 0, 0.24)",
    "inset 0 1px 0 rgba(255, 255, 255, 0.09)",
    "inset 0 0 0 1px rgba(255, 255, 255, 0.03)",
    "0 1px 2px rgba(0, 0, 0, 0.34)",
    "0 4px 10px -6px rgba(0, 0, 0, 0.42)",
  ]) {
    assert.ok(darkBlock[1]!.includes(layer), `dark shadow missing ${layer}`);
  }

  const lightBlock = elevatedCss.match(/:root\[data-theme="light"\]\s*\{([\s\S]*?)\}/);
  assert.ok(lightBlock, "missing light token block");
  for (const decl of [
    "--nav-active-bg: rgba(244, 247, 251, 0.62);",
    "--nav-active-hover-bg: rgba(248, 250, 253, 0.78);",
    "--nav-active-fg: #0f1b2a;",
    "inset 0 0 0 1px rgba(18, 52, 86, 0.1)",
    "inset 0 2px 0 rgba(255, 255, 255, 0.78)",
    "0 1px 2px rgba(18, 52, 86, 0.08)",
  ]) {
    assert.ok(lightBlock[1]!.includes(decl), `light tokens missing ${decl}`);
  }

  for (const [theme, block] of [
    ["dark", darkBlock[1]!],
    ["light", lightBlock[1]!],
  ] as const) {
    const bgAlpha = rgbaAlpha(block.match(/--nav-active-bg:\s*([^;]+);/)![1]!.trim());
    const hoverAlpha = rgbaAlpha(block.match(/--nav-active-hover-bg:\s*([^;]+);/)![1]!.trim());
    assert.ok(bgAlpha > 0 && bgAlpha < 1, `${theme} active bg must be translucent`);
    assert.ok(hoverAlpha > bgAlpha && hoverAlpha < 1, `${theme} hover bg must deepen while staying translucent`);
  }

  // The ring is the only state signal on a near-white sidebar, so both themes must not share a bg.
  assert.notEqual(
    darkBlock[1]!.match(/--nav-active-bg:\s*([^;]+);/)![1],
    lightBlock[1]!.match(/--nav-active-bg:\s*([^;]+);/)![1],
    "light needs its own selected surface",
  );
  assert.doesNotMatch(elevatedCss, /::before|--nav-indicator-/);
});

test("elevated sheet only adds behaviour the shared declaration points can carry", () => {
  assert.match(sharedCss, /box-shadow:\s*var\(--nav-active-shadow, none\);/);
  assert.match(
    sharedCss,
    /transition:\s*\n?\s*background-color var\(--nav-active-transition-duration, 0s\) ease,/,
  );

  const hoverMatch = elevatedCss.match(/:is\(([\s\S]*?)\)\s*:hover\s*\{([\s\S]*?)\}/);
  assert.ok(hoverMatch, "missing selected-row hover rule");
  for (const selector of ACTIVE_SELECTORS) {
    assert.ok(hoverMatch![1]!.includes(selector), `hover rule missing ${selector}`);
    assert.ok(sharedCss.includes(selector), `shared sheet missing ${selector}`);
  }
  assert.match(hoverMatch![2]!, /background:\s*var\(--nav-active-hover-bg\);/);
  // Deeper than `.session-row:hover` (0,2,0) so hovering the selected row keeps the card.
  assert.doesNotMatch(elevatedCss, /^\s{0,2}[.:][^\n{]*:hover\s*$/m, "hover rule must stay scoped to :is(...)");
  for (const [name, css] of DESKTOP_SHEETS) {
    assert.doesNotMatch(
      css,
      /(is-active|is-viewing|\.active|\.selected|aria-selected="true"|aria-current="page")[^\n{]{0,40}:hover/,
      `${name} must not repaint a selected row on hover`,
    );
  }
});

test("elevated sheet stays off Relay while the site client preview mirrors the desktop build", () => {
  assert.match(mainTs, /import\s+["']\.\/styles\/navigation-selection-elevated\.css["'];/);
  assert.match(readerMainTs, /import\s+["']\.\/styles\/navigation-selection-elevated\.css["'];/);
  assert.match(relayStyleCss, /@import\s+["']\.\.\/\.\.\/\.\.\/src\/renderer\/src\/styles\/navigation-selection\.css["'];/);
  assert.doesNotMatch(relayStyleCss, /navigation-selection-elevated/);
  assert.match(
    clientPreviewTs,
    /import\s+["']\.\.\/\.\.\/src\/renderer\/src\/styles\/navigation-selection-elevated\.css["'];/,
    "the site preview renders the real client shell, so it shows the same selected surface",
  );
  assert.ok(
    clientPreviewTs.indexOf("navigation-selection.css") <
      clientPreviewTs.indexOf("navigation-selection-elevated.css"),
    "the elevated tokens must load after the shared sheet",
  );
  for (const css of [relayStyleCss, readRepo("../../../../relay/web/src/manage-navigation.css")]) {
    assert.doesNotMatch(css, /--nav-active-(bg|shadow|hover-bg)/, "Relay must keep the shared R14 tokens");
  }
});
