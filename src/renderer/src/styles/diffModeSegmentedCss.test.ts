import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function readRepo(relativeFromHere: string): string {
  return readFileSync(new URL(relativeFromHere, import.meta.url), "utf8");
}

const sharedCss = readRepo("./diff-mode-seg.css");
const thirdPaneCss = readRepo("../screens/conversation/thirdPane/third-pane.css");
const workspaceChangesCss = readRepo("../screens/conversation/workspace-changes.css");
const helperTs = readRepo("../ui/diffModeSegmentedControl.ts");

function ruleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(^|\\n)${escaped}\\s*\\{([\\s\\S]*?)\\}`).exec(css);
  assert.ok(match, `missing rule ${selector}`);
  return match[2] ?? "";
}

test("Unified / Split segmented control CSS has one shared source imported by every host", () => {
  assert.match(
    thirdPaneCss,
    /^[\s\S]*?@import "\.\.\/\.\.\/\.\.\/styles\/diff-mode-seg\.css";/,
    "third-pane.css imports the shared segmented control",
  );
  assert.match(
    workspaceChangesCss,
    /^[\s\S]*?@import "\.\.\/\.\.\/styles\/diff-mode-seg\.css";/,
    "workspace-changes.css imports the shared segmented control",
  );
  assert.doesNotMatch(
    thirdPaneCss,
    /(^|\n)\.tp-seg\s*\{/,
    "third-pane.css must not define a divergent .tp-seg copy",
  );
});

test("segmented control geometry matches the confirmed Summary Changes control", () => {
  const seg = ruleBody(sharedCss, ".tp-seg");
  assert.match(seg, /display:\s*inline-flex/);
  assert.match(seg, /align-items:\s*center/);
  assert.match(seg, /height:\s*24px/);
  assert.match(seg, /padding:\s*1px 2px/);
  assert.match(seg, /border-radius:\s*7px/);
  assert.match(seg, /border:\s*1px solid rgba\(var\(--tint-rgb\),\s*0\.1\)/);
  assert.match(seg, /background:\s*rgba\(var\(--tint-rgb\),\s*0\.03\)/);
  assert.match(seg, /gap:\s*2px/);

  const btn = ruleBody(sharedCss, ".tp-seg-btn");
  assert.match(btn, /border:\s*0/);
  assert.match(btn, /border-radius:\s*5px/);
  assert.match(btn, /font-size:\s*11px/);
  assert.match(btn, /font-weight:\s*500/);
  assert.match(btn, /height:\s*20px/);
  assert.match(btn, /padding:\s*0 8px/);

  const active = ruleBody(sharedCss, ".tp-seg-btn.is-on");
  assert.match(active, /background:\s*var\(--nav-active-bg\)/);
  assert.match(active, /color:\s*var\(--nav-active-fg\)/);
  assert.match(active, /font-weight:\s*600/);
  assert.match(active, /box-shadow:\s*var\(--nav-active-shadow\)/);
});

test("shared builder emits the segmented structure with Unified before Split", () => {
  assert.match(helperTs, /root\.className = "tp-seg"/);
  assert.match(helperTs, /button\.className = "tp-seg-btn"/);
  assert.match(helperTs, /root\.setAttribute\("role", "group"\)/);
  assert.match(helperTs, /root\.setAttribute\("aria-label", t\("Diff layout"\)\)/);
  assert.match(
    helperTs,
    /const unifiedButton = makeButton\("unified", t\("Unified"\)\);\s*const splitButton = makeButton\("split", t\("Split"\)\);\s*root\.append\(unifiedButton, splitButton\);/,
  );
});
