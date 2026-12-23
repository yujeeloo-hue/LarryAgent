import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

describe("graph editor frosted glass, draggable actions title, and node chip styling", () => {
  const controllerSrc = readFileSync(new URL("./GraphEditorController.ts", import.meta.url), "utf8");
  const viewSrc = readFileSync(new URL("./GraphEditorView.ts", import.meta.url), "utf8");
  const aiBarSrc = readFileSync(new URL("./GraphEditorAiBar.ts", import.meta.url), "utf8");
  const css = readFileSync(new URL("./graph-editor.css", import.meta.url), "utf8");
  const actionsSvg = readFileSync(
    new URL("../../assets/graph-editor/actions.svg", import.meta.url),
    "utf8",
  );

  it("wires the Node Actions overlay header to shared draggable-title, node display name, and colorful icon", () => {
    assert.match(viewSrc, /import\s*\{\s*bindDraggableTitle,\s*type DraggableTitleHandle,\s*\}\s*from\s*"\.\.\/\.\.\/ui\/draggableTitle\.js"/);
    assert.match(viewSrc, /import actionsOverlayIconUrl from "\.\.\/\.\.\/assets\/graph-editor\/actions\.svg"/);
    assert.match(viewSrc, /bindDraggableTitle\(overlayHead,\s*\{\s*leadingEl:\s*overlayHeadLeft,\s*trailingEl:\s*close,\s*\}\)/);
    assert.match(viewSrc, /actionOverlayDragTitle\.syncSafeBand\(\)/);
    assert.match(viewSrc, /actionOverlayDragTitle\.setDragging\(true,/);
    assert.match(viewSrc, /actionOverlayDragTitle\.setDragging\(false,/);
    assert.match(viewSrc, /actionOverlayDragTitle\.destroy\(\)/);
    assert.match(viewSrc, /const displayName = options\.nodeLabel\?\.trim\(\) \|\| options\.nodeId;/);
    assert.match(controllerSrc, /nodeLabel:\s*node\.name\?\.trim\(\) \|\| node\.id,/);
    assert.match(actionsSvg, /<svg\b/);
  });

  it("applies translucent frosted glass to the Node Actions overlay and right inspector cards", () => {
    const overlayRule = css.match(/\.graph-editor-action-overlay\s*\{([\s\S]*?)\}/);
    assert.ok(overlayRule, "missing .graph-editor-action-overlay rule");
    assert.match(overlayRule[1]!, /background:\s*rgba\(/);
    assert.match(overlayRule[1]!, /backdrop-filter:\s*blur\(/);
    assert.match(overlayRule[1]!, /border-radius:\s*18px/);

    const overlayHeadRule = css.match(/\.graph-editor-action-overlay-head\s*\{([\s\S]*?)\}/);
    assert.ok(overlayHeadRule, "missing .graph-editor-action-overlay-head rule");
    assert.match(overlayHeadRule[1]!, /flex:\s*0 0 38px/);
    assert.match(overlayHeadRule[1]!, /--drag-dot-alpha:\s*0\.34/);

    const inspectorCardRule = css.match(/\.setting-card\.graph-editor-inspector-card\s*\{([\s\S]*?)\}/);
    assert.ok(inspectorCardRule, "missing .setting-card.graph-editor-inspector-card rule");
    assert.match(inspectorCardRule[1]!, /background:\s*rgba\(/);
    assert.match(inspectorCardRule[1]!, /backdrop-filter:\s*blur\(/);
    assert.doesNotMatch(inspectorCardRule[1]!, /var\(--bg-elevated\)/);
  });

  it("removes the floating @node chip and keeps the narrower AI bar stationary on node selection while wiring draggable-title", () => {
    assert.doesNotMatch(aiBarSrc, /graph-ai-chip/);
    assert.doesNotMatch(aiBarSrc, /graph-ai-meta-row/);
    assert.match(aiBarSrc, /setTargetNode\(nodeId: string \| null\): void/);
    assert.match(aiBarSrc, /getTargetNodeId\(\): string \| null/);
    assert.doesNotMatch(aiBarSrc, /setNodeAnchor\(/);
    assert.doesNotMatch(aiBarSrc, /setInspectorVisible\(/);
    assert.doesNotMatch(controllerSrc, /syncAiBarAnchor\(/);
    assert.doesNotMatch(controllerSrc, /aiBar\?\.setInspectorVisible\(/);
    assert.match(aiBarSrc, /bindDraggableTitle\(this\.dragSurface,\s*\{[\s\S]*?eventTarget:\s*this\.bar/);
    assert.match(css, /\.graph-ai-stack\s*\{[\s\S]*?width:\s*min\(460px,\s*100%\)/);
    assert.match(css, /\.graph-ai-dock\.is-dragged\s*\{[\s\S]*?width:\s*min\(460px,\s*calc\(100% - 32px\)\)/);
    assert.match(css, /\.graph-ai-dialog\s*\{[\s\S]*?width:\s*100%;[\s\S]*?height:\s*320px;/);
    assert.match(css, /\.graph-ai-ask\s*\{[\s\S]*?width:\s*100%;/);
    assert.match(css, /\.graph-ai-drag-surface\.draggable-title\s*\{[\s\S]*?--drag-dot-alpha:\s*0\.34/);
    assert.doesNotMatch(css, /\.graph-ai-dock\.has-inspector\b/);
    assert.doesNotMatch(css, /\.graph-ai-dialog\.has-inspector\b/);
    assert.doesNotMatch(css, /\.graph-ai-ask\.has-inspector\b/);
    assert.doesNotMatch(css, /\.graph-ai-dialog-tail-reasoning\s*\{/);
    assert.doesNotMatch(css, /\.graph-ai-stack\.is-anchor-tracking\b/);
    assert.doesNotMatch(css, /\.graph-ai-chip\b/);

    const traceOverlaySrc = readFileSync(
      new URL("./GraphEditorAiTraceOverlay.ts", import.meta.url),
      "utf8",
    );
    assert.match(traceOverlaySrc, /createReasoningBlock\(/);
    assert.match(controllerSrc, /bar\.attachPanel\(trace\.root\)/);
    assert.match(controllerSrc, /bar\.bindDragHandle\(/);
  });

  it("uses the witch-hat workflow icon for the FSM editor AI bar/overlays and Composer workflow entries", () => {
    const workflowSvg = readFileSync(
      new URL("../../assets/composer-menu/workflow.svg", import.meta.url),
      "utf8",
    );
    const menuIconsSrc = readFileSync(
      new URL("../../ui/taskComposer/composerMenuIcons.ts", import.meta.url),
      "utf8",
    );
    const traceOverlaySrc = readFileSync(
      new URL("./GraphEditorAiTraceOverlay.ts", import.meta.url),
      "utf8",
    );
    const askCardSrc = readFileSync(
      new URL("./GraphEditorAiAskCard.ts", import.meta.url),
      "utf8",
    );
    const composerViewSrc = readFileSync(
      new URL("../../ui/taskComposer/TaskComposerView.ts", import.meta.url),
      "utf8",
    );

    assert.match(workflowSvg, /<svg\b/);
    assert.match(workflowSvg, /id="wh-hat"/);
    assert.match(menuIconsSrc, /import workflow from "\.\.\/\.\.\/assets\/composer-menu\/workflow\.svg\?raw"/);
    assert.match(menuIconsSrc, /\bworkflow,\s*\n\};/);

    assert.match(aiBarSrc, /leadingInputIcon\.append\(createComposerMenuIcon\("workflow", 19\)\)/);
    assert.match(aiBarSrc, /leadingRunningIcon\.append\(createComposerMenuIcon\("workflow", 19\)\)/);
    assert.match(traceOverlaySrc, /icon\.append\(createComposerMenuIcon\("workflow", 18\)\)/);
    assert.match(askCardSrc, /icon\.append\(createComposerMenuIcon\("workflow", 17\)\)/);

    assert.match(composerViewSrc, /wfIcon\.append\(createComposerMenuIcon\("workflow", 16\)\)/);
    const wfIconMatches = composerViewSrc.match(/const iconName = isWorkflow \? "workflow" : "customGraphs";/g) ?? [];
    assert.equal(wfIconMatches.length, 2);
    assert.match(composerViewSrc, /createAutoV2MenuItem\(\)[\s\S]*?createComposerMenuIcon\("autoV2"\)/);
  });

  it("keeps the workflow run triangle hollow at 1px optical nudge and gives Coco Team Chat composer a 2px focus highlight border", () => {
    const composerCss = readFileSync(
      new URL("../../ui/taskComposer/task-composer.css", import.meta.url),
      "utf8",
    );
    const cocoCss = readFileSync(
      new URL("../coco/coco.css", import.meta.url),
      "utf8",
    );

    const wfPlayRule = composerCss.match(/\.composer-send-btn\.is-workflow svg\s*\{([\s\S]*?)\}/);
    assert.ok(wfPlayRule, "missing .composer-send-btn.is-workflow svg rule");
    assert.match(wfPlayRule[1]!, /fill:\s*none;/);
    assert.match(wfPlayRule[1]!, /stroke:\s*currentColor;/);
    assert.match(wfPlayRule[1]!, /transform:\s*translateX\(1px\);/);
    assert.match(
      composerCss,
      /\.composer-send-btn\.is-workflow svg :is\(path, polygon\)\s*\{\s*fill:\s*none;\s*\}/,
    );

    const cocoFocusRule = cocoCss.match(
      /:root \.task-composer\.coco-team-chat-input-box:focus-within\s*\{([\s\S]*?)\}/,
    );
    assert.ok(cocoFocusRule, "missing Coco Team Chat :focus-within rule");
    assert.match(cocoFocusRule[1]!, /border-color:\s*var\(--coco-team-focus-ring\);/);
    assert.match(cocoFocusRule[1]!, /box-shadow:\s*0 0 0 1px var\(--coco-team-focus-ring\);/);
  });
});
