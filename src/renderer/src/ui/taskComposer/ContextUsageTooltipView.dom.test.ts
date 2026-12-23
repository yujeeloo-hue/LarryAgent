import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { before, test } from "node:test";
import { parseHTML } from "linkedom";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request.includes("?raw")) return "";
  return originalLoad.call(this, request, parent, isMain);
};
const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  Event: dom.window.Event,
});

type Tooltip = InstanceType<typeof import("./ContextUsageTooltipView.js").ContextUsageTooltipView>;
let ContextUsageTooltipView: typeof import("./ContextUsageTooltipView.js").ContextUsageTooltipView;

before(async () => {
  ({ ContextUsageTooltipView } = await import("./ContextUsageTooltipView.js"));
});

function createView(): Tooltip {
  const anchor = dom.document.createElement("button") as unknown as HTMLElement;
  const send = dom.document.createElement("button") as unknown as HTMLButtonElement;
  dom.document.body.append(anchor, send);
  const view = new ContextUsageTooltipView(anchor, send);
  dom.document.body.append(view.root);
  return view;
}

function number(value: string): number {
  return Number.parseFloat(value.trim());
}

function segmentsOf(view: Tooltip): HTMLElement[] {
  const stack = view.root.querySelector<HTMLElement>(".context-tip-stack")!;
  return [...stack.querySelectorAll<HTMLElement>(".context-tip-segment")];
}

function rowsOf(view: Tooltip): HTMLElement[] {
  return [...view.root.querySelectorAll<HTMLElement>(".context-tip-breakdown tbody tr")];
}

const usage = {
  usedTokens: 60_000,
  limitTokens: 120_000,
  inputTokens: 60_000,
  source: "estimate" as const,
  breakdown: { conversation: 30_000, toolDefinitions: 20_000, systemPrefix: 10_000 },
};

test("bar segments sample one ramp spanning the used share", () => {
  const view = createView();
  view.setUsage(usage);
  const stack = view.root.querySelector<HTMLElement>(".context-tip-stack")!;
  assert.equal(number(stack.style.getPropertyValue("--context-tip-fill")), 0.5);

  const segments = segmentsOf(view);
  assert.equal(segments.length, 4);
  assert.deepEqual(
    segments.map((segment) => number(segment.style.getPropertyValue("flex-grow"))),
    [30_000, 20_000, 10_000, 60_000],
  );

  const shifts = segments.slice(0, 3).map((segment) => number(segment.style.getPropertyValue("--context-tip-shift")));
  assert.deepEqual(shifts.map((shift) => Number(shift.toFixed(4))), [0, -0.25, -0.4167]);

  const available = segments[3];
  assert.ok(available.classList.contains("context-tip-segment-track"));
  assert.equal(available.style.getPropertyValue("--context-tip-shift"), "");
});

test("row swatches follow the ramp position of their segment", () => {
  const view = createView();
  view.setUsage(usage);
  const rows = rowsOf(view);
  assert.deepEqual(
    rows.slice(0, 3).map((row) => Number(number(row.style.getPropertyValue("--context-tip-t")).toFixed(4))),
    [0.25, 0.6667, 0.9167],
  );
  for (const row of rows.slice(0, 3)) {
    assert.equal(row.style.getPropertyValue("--context-tip-color"), "");
  }
  const available = rows[3];
  assert.equal(available.style.getPropertyValue("--context-tip-color"), "var(--fg-dim)");
  assert.equal(available.style.getPropertyValue("--context-tip-t"), "");
});

test("empty usage paints only the track", () => {
  const view = createView();
  view.setUsage({ usedTokens: 0, limitTokens: 120_000 });
  const stack = view.root.querySelector<HTMLElement>(".context-tip-stack")!;
  assert.equal(number(stack.style.getPropertyValue("--context-tip-fill")), 0);
  const segments = segmentsOf(view);
  assert.equal(segments.length, 1);
  assert.ok(segments[0].classList.contains("context-tip-segment-track"));
});

test("thinking renders its own row, percentage, and bar segment", () => {
  const view = createView();
  view.setUsage({
    usedTokens: 60_000,
    limitTokens: 120_000,
    inputTokens: 60_000,
    source: "provider",
    breakdown: { toolActivity: 24_000, thinking: 24_000, conversation: 12_000 },
  });
  const rows = rowsOf(view).map((row) => ({
    label: row.querySelector("th")?.textContent?.trim(),
    tokens: row.querySelector("td:nth-of-type(1)")?.textContent?.trim(),
    percent: row.querySelector("td:nth-of-type(2)")?.textContent?.trim(),
  }));
  assert.deepEqual(rows, [
    { label: "Tool calls & results", tokens: "24,000", percent: "20%" },
    { label: "Thinking", tokens: "24,000", percent: "20%" },
    { label: "Conversation", tokens: "12,000", percent: "10%" },
    { label: "Available", tokens: "60,000", percent: "50%" },
  ]);
  assert.deepEqual(
    segmentsOf(view).map((segment) => number(segment.style.getPropertyValue("flex-grow"))),
    [24_000, 24_000, 12_000, 60_000],
  );
});

test("the bar reuses the provider usage ramp token", () => {
  const composer = readFileSync(new URL("./task-composer.css", import.meta.url), "utf8");
  assert.match(composer, /\.context-tip-segment \{[^}]*background-image: var\(--usage-bar-ramp\)/);
  assert.match(composer, /\.context-tip-segment \{[^}]*background-size: calc\(var\(--context-tip-fill, 1\) \* 100cqw\)/);
  assert.match(
    composer,
    /\.context-tip-segment \+ \.context-tip-segment \{[^}]*box-shadow: inset 2px 0 0 color-mix\(in srgb, var\(--fg\) 12%, var\(--context-tip-surface\)\)/,
  );
  assert.doesNotMatch(composer, /\.context-tip-segment \+ \.context-tip-segment \{[^}]*margin-inline-start/);
  assert.match(
    composer,
    /\.context-tip-breakdown tbody tr \{[\s\S]*?--context-tip-color: color-mix\([\s\S]*?var\(--usage-bar-end\)[\s\S]*?var\(--usage-bar-start\)/,
  );

  const tokens = readFileSync(new URL("../../styles/tokens.css", import.meta.url), "utf8");
  assert.match(tokens, /--usage-bar-start: #6b14d9;/);
  assert.match(tokens, /--usage-bar-mid: #ad38ff;/);
  assert.match(tokens, /--usage-bar-end: #ff6bf2;/);
  assert.match(tokens, /--usage-bar-ramp: linear-gradient\(/);

  const popup = readFileSync(new URL("../../usage-popup.css", import.meta.url), "utf8");
  assert.match(popup, /\.up-fill \{[\s\S]*?background: var\(--usage-bar-ramp\)/);
});
