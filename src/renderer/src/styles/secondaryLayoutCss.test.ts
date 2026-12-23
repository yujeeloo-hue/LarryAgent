import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function readRepo(relativeFromHere: string): string {
  return readFileSync(new URL(relativeFromHere, import.meta.url), "utf8");
}

const tokensCss = readRepo("./tokens.css");
const cocoCss = readRepo("../screens/coco/coco.css");
const cocoViewTs = readRepo("../screens/coco/CocoView.ts");
const toolsCss = readRepo("../screens/tools/tools.css");
const toolsViewTs = readRepo("../screens/tools/ToolsView.ts");
const skillsCss = readRepo("../screens/skills/skills.css");
const skillsViewTs = readRepo("../screens/skills/SkillsView.ts");
const settingCss = readRepo("../screens/setting/setting.css");
const settingViewTs = readRepo("../screens/setting/SettingView.ts");
const graphsCss = readRepo("../screens/graphs/graphs.css");
const graphsViewTs = readRepo("../screens/graphs/GraphsView.ts");
const fileReaderCss = readRepo("../screens/reader/file-reader.css");

function escaped(selector: string): string {
  return selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function ruleBody(css: string, selector: string): string {
  const match = new RegExp(`(^|\\n)${escaped(selector)}\\s*\\{([\\s\\S]*?)\\}`).exec(css);
  assert.ok(match, `missing rule ${selector}`);
  return match[2] ?? "";
}

test("tokens.css declares single-source R18 secondary layout and screen title tokens", () => {
  const root = ruleBody(tokensCss, ":root");
  for (const decl of [
    "--secondary-nav-inline-start: 16px;",
    "--secondary-nav-inline-end: 8px;",
    "--secondary-pane-gap: 16px;",
    "--secondary-content-inline-start: calc(var(--secondary-pane-gap) - var(--secondary-nav-inline-end));",
    "--secondary-content-inline-end: 16px;",
    "--secondary-header-inline-start: var(--secondary-nav-inline-start);",
    "--secondary-header-padding-top: 20px;",
    "--secondary-header-padding-bottom: 14px;",
    "--secondary-nav-padding-top: 14px;",
    "--secondary-nav-padding-bottom: 20px;",
    "--secondary-content-padding-top: 14px;",
    "--secondary-content-padding-bottom: 28px;",
    "--screen-title-font-family: var(--font-ui);",
    "--screen-title-font-size: 22px;",
    "--screen-title-font-weight: 650;",
    "--screen-title-line-height: 32px;",
    "--screen-title-letter-spacing: -0.02em;",
  ]) {
    assert.ok(root.includes(decl), `tokens.css missing ${decl}`);
  }
});

test("CoCo, Tools/Skills, Settings, and File Reader share the secondary nav insets and hide nav scrollbars", () => {
  for (const [name, css, selector] of [
    ["coco.css", cocoCss, ".coco-nav"],
    ["tools.css", toolsCss, ".tools-categories"],
    ["setting.css", settingCss, ".setting-categories"],
  ] as const) {
    const body = ruleBody(css, selector);
    assert.match(body, /var\(--secondary-nav-padding-top\)/, `${name} ${selector} must use --secondary-nav-padding-top`);
    assert.match(body, /var\(--secondary-nav-inline-start\)/, `${name} ${selector} must use --secondary-nav-inline-start`);
    assert.match(body, /var\(--secondary-nav-inline-end\)/, `${name} ${selector} must use --secondary-nav-inline-end`);
    assert.match(body, /scrollbar-width:\s*none/, `${name} ${selector} must hide scrollbar`);
  }
  assert.match(
    ruleBody(fileReaderCss, ".file-reader-outline"),
    /var\(--secondary-nav-inline-end,\s*8px\)/,
  );
});

test("secondary content panes derive their nav-side inset and keep right margins unified", () => {
  const cocoMain = ruleBody(cocoCss, ".coco-main");
  assert.match(cocoMain, /var\(--secondary-content-padding-top\)/);
  assert.match(cocoMain, /var\(--secondary-content-inline-start\)/);
  assert.match(cocoMain, /calc\(var\(--secondary-pane-gap\) - var\(--coco-chat-inset\)\)/);
  const cocoChat = ruleBody(cocoCss, ".coco-chat");
  assert.match(
    cocoChat,
    /margin:\s*var\(--secondary-content-padding-top\)\s+var\(--secondary-content-inline-end\)\s+var\(--secondary-content-inline-end\)\s+var\(--coco-chat-inset\)/,
  );

  for (const [name, css, selector] of [
    ["tools.css", toolsCss, ".tools-content"],
    ["setting.css", settingCss, ".setting-content"],
  ] as const) {
    const body = ruleBody(css, selector);
    assert.match(body, /var\(--secondary-content-inline-start\)/, `${name} ${selector} must derive inline-start`);
    assert.match(body, /var\(--secondary-content-inline-end\)/, `${name} ${selector} must use inline-end`);
    assert.match(body, /scrollbar-width:\s*none/, `${name} ${selector} must hide scrollbar`);
    assert.doesNotMatch(body, /scrollbar-gutter:\s*stable/, `${name} ${selector} must not reserve asymmetric gutter`);
  }
});

test("Graphs screen follows the same 16px outer margins, fluid width, and pinned header rhythm", () => {
  const screen = ruleBody(graphsCss, ".screen.graphs-screen");
  assert.match(screen, /max-width:\s*none/);
  assert.doesNotMatch(screen, /max-width:\s*920px/);

  const header = ruleBody(graphsCss, ".graphs-header");
  assert.match(header, /var\(--secondary-header-padding-top\)/);
  assert.match(header, /var\(--secondary-content-inline-end\)/);
  assert.match(header, /var\(--secondary-header-padding-bottom\)/);
  assert.match(header, /var\(--secondary-header-inline-start\)/);

  const status = ruleBody(graphsCss, ".graphs-status");
  assert.match(status, /var\(--secondary-content-inline-end\)/);
  assert.match(status, /var\(--secondary-nav-inline-start\)/);

  const body = ruleBody(graphsCss, ".graphs-body");
  assert.match(body, /var\(--secondary-content-padding-top\)/);
  assert.match(body, /var\(--secondary-content-inline-end\)/);
  assert.match(body, /var\(--secondary-content-padding-bottom\)/);
  assert.match(body, /var\(--secondary-nav-inline-start\)/);
  assert.match(body, /scrollbar-width:\s*none/);

  // Create actions sit at the right edge of each sub-list heading row, not in the page header.
  assert.match(ruleBody(graphsCss, ".graphs-section-actions"), /margin-left:\s*auto/);
  const sectionBtn = ruleBody(graphsCss, ".graphs-section-actions .setting-btn");
  assert.match(sectionBtn, /height:\s*32px/, "section actions match the 32px Add skill button height");
  assert.match(sectionBtn, /font-size:\s*12px/);
  assert.match(sectionBtn, /font-weight:\s*600/, "section actions match the Add skill label weight");
  assert.doesNotMatch(graphsCss, /graphs-section-help/, "graphs.css must not keep stale helper-copy rules");
  assert.doesNotMatch(graphsCss, /graphs-count/, "graphs.css must not keep stale count-badge rules");
  assert.doesNotMatch(graphsCss, /graphs-header-actions/, "graphs.css must not keep stale header-action rules");
  assert.match(ruleBody(graphsCss, ".graphs-section-head"), /min-height:\s*32px/, "heading rows share one height so the space below every heading is equal");
  assert.match(ruleBody(graphsCss, ".graphs-section"), /gap:\s*10px/, "section heading and list keep the uniform section gap");
  assert.doesNotMatch(graphsCss, /graphs-workflows-section\s*\{/, "sections must not override the shared spacing");
  assert.doesNotMatch(graphsViewTs, /graphs-header-actions/, "GraphsView must not render create actions in the page header");
  assert.match(graphsViewTs, /className = "setting-btn graphs-add-graph"/, "create actions use the plain button style");
  assert.match(graphsViewTs, /className = "setting-btn graphs-add-workflow"/, "create actions use the plain button style");
});

test("all five secondary screens share the unified screen title typography, margins, and subtitle-free headers", () => {
  for (const [name, css, headerSelector, titleSelector] of [
    ["coco.css", cocoCss, ".coco-screen-header", ".coco-screen-header .screen-title"],
    ["tools.css", toolsCss, ".tools-nav-screen .tools-header", ".tools-nav-screen .tools-header .screen-title"],
    ["setting.css", settingCss, ".setting-screen-header", ".setting-title-row .screen-title"],
    ["graphs.css", graphsCss, ".graphs-header", ".graphs-header .screen-title"],
  ] as const) {
    const header = ruleBody(css, headerSelector);
    assert.match(header, /var\(--secondary-header-padding-top\)/, `${name} ${headerSelector} must use top token`);
    assert.match(header, /var\(--secondary-header-padding-bottom\)/, `${name} ${headerSelector} must use bottom token`);
    assert.match(header, /var\(--secondary-header-inline-start\)/, `${name} ${headerSelector} must use inline-start token`);
    assert.match(header, /var\(--secondary-content-inline-end\)/, `${name} ${headerSelector} must use inline-end token`);

    const title = ruleBody(css, titleSelector);
    assert.match(title, /margin:\s*0;/, `${name} ${titleSelector} must reset margin to 0`);
    assert.match(title, /font-family:\s*var\(--screen-title-font-family\)/, `${name} ${titleSelector} font-family`);
    assert.match(title, /font-size:\s*var\(--screen-title-font-size\)/, `${name} ${titleSelector} font-size`);
    assert.match(title, /font-weight:\s*var\(--screen-title-font-weight\)/, `${name} ${titleSelector} font-weight`);
    assert.match(title, /line-height:\s*var\(--screen-title-line-height\)/, `${name} ${titleSelector} line-height`);
    assert.match(title, /letter-spacing:\s*var\(--screen-title-letter-spacing\)/, `${name} ${titleSelector} letter-spacing`);
  }

  // No subtitles under the top screen title on any of the five screens.
  for (const [name, source] of [
    ["CocoView.ts", cocoViewTs],
    ["ToolsView.ts", toolsViewTs],
    ["SkillsView.ts", skillsViewTs],
    ["GraphsView.ts", graphsViewTs],
    ["SettingView.ts", settingViewTs],
  ] as const) {
    assert.doesNotMatch(source, /screen-subtitle/, `${name} must not render a top screen subtitle`);
  }
  assert.doesNotMatch(skillsCss, /screen-subtitle/, "skills.css must not keep stale subtitle rules");

  // Nav group headings still align with nav pill icons inside the nav column.
  assert.match(ruleBody(cocoCss, ".coco-group-label"), /var\(--nav-item-padding-inline\)/);
  assert.match(ruleBody(toolsCss, ".tools-category-group"), /var\(--nav-item-padding-inline\)/);
  assert.match(ruleBody(settingCss, ".setting-category-group"), /var\(--nav-item-padding-inline\)/);
  assert.match(
    ruleBody(toolsCss, ".tools-nav-screen > .tools-status"),
    /margin:\s*0\s+var\(--secondary-content-inline-end\)\s+12px\s+var\(--secondary-header-inline-start\)/,
  );
});

test("CoCo uses a single top screen header without repeated secondary page titles", () => {
  assert.doesNotMatch(cocoViewTs, /coco-main-head/, "CocoView must not inject per-subpage h1 headers");
  assert.doesNotMatch(cocoCss, /\.coco-main-head\b/, "coco.css must not retain .coco-main-head");
  assert.match(
    ruleBody(cocoCss, ".coco-main>:first-child,.coco-teammates-view>:first-child"),
    /margin-top:\s*0/,
  );
  assert.match(ruleBody(cocoCss, ".coco-chat-resize"), /margin:\s*var\(--secondary-content-padding-top\)\s+0\s+var\(--secondary-content-inline-end\)/);
});

test("Settings and CoCo panels maximize horizontal width instead of centering narrow max-width blocks", () => {
  const settingPanel = ruleBody(settingCss, ".setting-category-panel");
  assert.match(settingPanel, /max-width:\s*none/);
  assert.doesNotMatch(settingPanel, /margin-inline:\s*auto/);

  const scheduleEditor = ruleBody(cocoCss, ".coco-schedule-editor");
  assert.doesNotMatch(scheduleEditor, /max-width:\s*720px/);
  assert.doesNotMatch(scheduleEditor, /margin:\s*0 auto/);
});

test("secondary nav column widths stay compact without clipping longest labels", () => {
  assert.match(ruleBody(cocoCss, ".coco-workspace"), /--coco-nav-width:\s*172px/);
  assert.match(ruleBody(settingCss, ".setting-layout"), /grid-template-columns:\s*164px minmax\(0, 1fr\)/);
  assert.match(ruleBody(toolsCss, ".tools-layout"), /grid-template-columns:\s*fit-content\(248px\) minmax\(0, 1fr\)/);
  assert.match(ruleBody(toolsCss, ".tools-categories"), /min-width:\s*208px/);
  assert.match(ruleBody(skillsCss, ".skills-screen .tools-categories"), /min-width:\s*184px/);
});

test("design-system tokens.json mirrors the live R18 layout and screen title tokens from tokens.css", () => {
  const tokensJson = JSON.parse(readRepo("../../../../design-system/tokens.json")) as {
    secondaryLayout?: { ruleId?: string; tokens?: Record<string, string> };
  };
  assert.equal(tokensJson.secondaryLayout?.ruleId, "R18");
  const specTokens = tokensJson.secondaryLayout?.tokens ?? {};
  assert.equal(specTokens["--secondary-nav-inline-start"], "16px");
  assert.equal(specTokens["--secondary-nav-inline-end"], "8px");
  assert.equal(specTokens["--secondary-pane-gap"], "16px");
  assert.equal(
    specTokens["--secondary-content-inline-start"],
    "calc(var(--secondary-pane-gap) - var(--secondary-nav-inline-end))",
  );
  assert.equal(specTokens["--secondary-content-inline-end"], "16px");
  assert.equal(specTokens["--secondary-header-inline-start"], "var(--secondary-nav-inline-start)");
  assert.equal(specTokens["--secondary-header-padding-top"], "20px");
  assert.equal(specTokens["--secondary-header-padding-bottom"], "14px");
  assert.equal(specTokens["--screen-title-font-family"], "var(--font-ui)");
  assert.equal(specTokens["--screen-title-font-size"], "22px");
  assert.equal(specTokens["--screen-title-font-weight"], "650");
  assert.equal(specTokens["--screen-title-line-height"], "32px");
  assert.equal(specTokens["--screen-title-letter-spacing"], "-0.02em");
});
