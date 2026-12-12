import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cocoEntryIcon, cocoIconMarkup } from "../src/cocoIcons.js";

const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
// The sidebar device row (with its CoCo entry) is a shared module so the website demo renders the same markup.
const deviceRows = readFileSync(new URL("../src/deviceRows.ts", import.meta.url), "utf8");
const styleCss = readFileSync(new URL("../src/style.css", import.meta.url), "utf8");

test("the desktop CoCo entry uses a single hollow path with rounded corners", () => {
  const mark = cocoEntryIcon(15);
  assert.match(mark, /width="15" height="15".*fill="none" stroke="currentColor"/);
  assert.equal((mark.match(/<path /g) ?? []).length, 1);
  assert.equal((mark.match(/a3 3 /gi) ?? []).length, 3);
  assert.match(deviceRows, /cocoEntryIcon\(15\)/);
  assert.match(deviceRows, /icon\("refresh", 14\)/);
  assert.match(styleCss, /\.side-device-actions svg path \{ stroke-width: 1\.2px; vector-effect: non-scaling-stroke; \}/);
});

test("the mobile CoCo topbar renders the original color logo", () => {
  assert.match(main, /class: "topbar-gear m-coco-btn"[\s\S]{0,200}?class: "m-coco-mark"[\s\S]{0,60}?cocoIcon\("logo"\)/);
  assert.match(cocoIconMarkup("logo"), /<clipPath[^>]*><path class="coco-mark-shape"/);
  assert.match(styleCss, /--m-coco-mark-nudge: 0\.4px 0px;/);
  assert.match(styleCss, /\.m-coco-btn \.m-coco-mark > \* \{[^}]*translate: var\(--m-coco-mark-nudge\);/);
});

test("the running state animates the mobile logo around its own center and respects reduced motion", () => {
  assert.match(main, /renderCocoActivity\(running \?/);
  assert.match(styleCss, /\.m-coco-btn \.coco-mark-shape \{ transform-box: view-box; transform-origin: 12px 10\.1735027px; \}/);
  const target = ':root[data-coco-running="true"] .m-coco-btn .coco-mark-shape';
  assert.ok(styleCss.includes(`${target} { animation: m-coco-spin 6s infinite; }`));
  assert.ok(styleCss.includes(`@media (prefers-reduced-motion: reduce) {\n    ${target} { animation: none; }`));
});
