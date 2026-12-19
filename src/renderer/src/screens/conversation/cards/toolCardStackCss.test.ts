import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const desktopToolCss = readFileSync(
  new URL("./content-cards-tool.css", import.meta.url),
  "utf8",
);
const desktopBaseCss = readFileSync(
  new URL("./content-cards-markdown.css", import.meta.url),
  "utf8",
);
const relayCss = readFileSync(
  new URL("../../../../../../relay/web/src/style.css", import.meta.url),
  "utf8",
);

function firstPx(body: string, property: string): number | null {
  const match = new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+);`).exec(body);
  if (!match) return null;
  const value = Number.parseFloat(match[1]!);
  return Number.isFinite(value) ? value : null;
}

function borderLeftPx(css: string, selector: string): number {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(^|\\n)${escaped}\\s*\\{([\\s\\S]*?)\\}`).exec(css);
  assert.ok(match, `missing rule ${selector}`);
  const border = firstPx(match[2]!, "border");
  assert.ok(border !== null, `missing border on ${selector}`);
  return border;
}

function summaryPaddingLeftPx(css: string): number {
  const values = new Set<number>();
  const blocks = css.matchAll(
    /([^{}]*\.content-card-tool-result-summary[^{}]*)\{([^{}]*)\}/g,
  );
  for (const [, selector, body] of blocks) {
    if (/:root|html\[data-theme|:hover|::/.test(selector ?? "")) continue;
    const match = /(?:^|;)\s*padding:\s*([^;]+);/.exec(body ?? "");
    if (!match) continue;
    const parts = match[1]!.trim().split(/\s+/).map((part) => Number.parseFloat(part));
    const left = parts.length === 4 ? parts[3] : parts.length >= 2 ? parts[1] : parts[0];
    if (left !== undefined && Number.isFinite(left)) values.add(left);
  }
  assert.equal(values.size, 1, "expected one inline-start padding for tool summaries");
  return [...values][0]!;
}

function stackRowInlineStartOverridePx(css: string): number | null {
  let override: number | null = null;
  const blocks = css.matchAll(
    /([^{}]*\[data-tool-stack="row"\][^{}]*)\{([^{}]*)\}/g,
  );
  for (const [, , body] of blocks) {
    const value = firstPx(body ?? "", "padding-inline-start");
    if (value !== null) override = value;
  }
  return override;
}

function assertExpandedRowIconsAlign(input: {
  name: string;
  toolCss: string;
  baseCss: string;
}): void {
  const titleIconLeft =
    borderLeftPx(input.toolCss, ".conversation-tool-stack") +
    summaryPaddingLeftPx(input.toolCss);
  const rowPaddingLeft =
    stackRowInlineStartOverridePx(input.toolCss) ??
    summaryPaddingLeftPx(input.toolCss);
  const rowIconLeft = borderLeftPx(input.baseCss, ".content-card") + rowPaddingLeft;

  assert.equal(
    rowIconLeft,
    titleIconLeft,
    `${input.name}: expanded row icons must align with the stack title icon`,
  );
}

test("expanded tool stack row icons align with the stack title icon", () => {
  assertExpandedRowIconsAlign({
    name: "desktop",
    toolCss: desktopToolCss,
    baseCss: desktopBaseCss,
  });
  assertExpandedRowIconsAlign({
    name: "relay",
    toolCss: relayCss,
    baseCss: relayCss,
  });
});
