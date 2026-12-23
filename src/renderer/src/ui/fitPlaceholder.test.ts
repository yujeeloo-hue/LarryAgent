import assert from "node:assert/strict";
import test from "node:test";
import { parseHTML } from "linkedom";

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, { document: dom.document });

import {
  createTextMeasure,
  measurePlaceholderHost,
  oneLineWidth,
  pickFittingText,
  pickPlaceholder,
} from "./fitPlaceholder.js";

const perChar = (px: number) => (text: string) => text.length * px;
const TIERS = ["Message CoCo or @mention a teammate…", "Message CoCo or @mention…", "Message CoCo…"];

test("keeps the full hint while it fits one line", () => {
  const available = TIERS[0]!.length * 6;
  assert.equal(pickFittingText(TIERS, perChar(6), available), TIERS[0]);
});

test("steps down to the next hint as soon as the full one would wrap", () => {
  const justTooNarrow = TIERS[0]!.length * 6 - 1;
  assert.equal(pickFittingText(TIERS, perChar(6), justTooNarrow), TIERS[1]);
  const narrow = TIERS[1]!.length * 6 - 1;
  assert.equal(pickFittingText(TIERS, perChar(6), narrow), TIERS[2]);
});

test("falls back to the shortest hint when nothing fits", () => {
  assert.equal(pickFittingText(TIERS, perChar(6), 24), TIERS[2]);
});

test("keeps the longest hint when the host cannot be measured yet", () => {
  assert.equal(pickFittingText(TIERS, null, 0), TIERS[0]);
  assert.equal(pickFittingText(TIERS, perChar(6), 0), TIERS[0]);
  assert.equal(pickPlaceholder(TIERS, { measure: null, available: 240 }), TIERS[0]);
});

test("ignores measurements that are not finite", () => {
  const broken = (text: string) => (text === TIERS[0] ? Number.NaN : text.length * 6);
  assert.equal(pickFittingText(TIERS, broken, TIERS[0]!.length * 6), TIERS[1]);
});

test("keeps a couple of pixels free so rounding never wraps the hint", () => {
  const tiers = ["abcdefghij", "abcdefgh"];
  const exact = perChar(10);
  assert.equal(pickPlaceholder(tiers, { measure: exact, available: 100 }), tiers[1]);
  assert.equal(pickPlaceholder(tiers, { measure: exact, available: 103 }), tiers[0]);
});

test("measures one line inside the content box of the composer", () => {
  const host = dom.document.createElement("textarea");
  Object.defineProperty(host, "clientWidth", { configurable: true, value: 220 });
  const previous = Object.getOwnPropertyDescriptor(globalThis, "getComputedStyle");
  Object.defineProperty(globalThis, "getComputedStyle", {
    configurable: true,
    value: () => ({ paddingLeft: "4px", paddingRight: "4px", fontFamily: "system-ui", fontSize: "13px" }),
  });
  try {
    assert.equal(oneLineWidth(host), 212);
  } finally {
    if (previous) Object.defineProperty(globalThis, "getComputedStyle", previous);
    else Reflect.deleteProperty(globalThis, "getComputedStyle");
  }
});

test("degrades to the full hint where text cannot be measured", () => {
  const host = dom.document.createElement("textarea");
  const fit = measurePlaceholderHost(host);
  assert.equal(fit.measure, null);
  assert.equal(fit.available, 0);
  assert.equal(createTextMeasure(host), null);
  assert.equal(pickPlaceholder(TIERS, fit), TIERS[0]);
});
