import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const css = readFileSync(new URL("./workspace-changes.css", import.meta.url), "utf8");
const view = readFileSync(new URL("./WorkspaceChangesView.ts", import.meta.url), "utf8");

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`(^|\\n)${escaped}\\s*\\{([\\s\\S]*?)\\}`));
  assert.ok(match, `missing rule: ${selector}`);
  return match[2] ?? "";
}

test("the split is a gutter with the unified drag block", () => {
  assert.match(css, /^@import "\.\.\/\.\.\/styles\/pane-resize-grip\.css";/);
  assert.match(
    view,
    /className = "workspace-changes-resize pane-resize-grip"/,
    "the handle must opt into the shared grip",
  );

  const handle = rule(".workspace-changes-resize");
  assert.match(handle, /flex:\s*0 0 var\(--devmode-pane-gap, 8px\)/);
  assert.match(handle, /width:\s*var\(--devmode-pane-gap, 8px\)/);
  assert.match(handle, /align-self:\s*stretch/);
  assert.match(handle, /background:\s*transparent/);
  assert.doesNotMatch(handle, /box-shadow:/, "the pane borders provide the separation");
  assert.match(handle, /touch-action:\s*none/);
});

test("the gutter keeps no bespoke accent bar or hit strip", () => {
  const handle = rule(".workspace-changes-resize");
  assert.doesNotMatch(handle, /cursor:\s*col-resize/, "the grip replaces the resize cursor");
  assert.doesNotMatch(handle, /background:\s*var\(--border\)/, "the gutter stays transparent");
  assert.doesNotMatch(css, /\.workspace-changes-resize::before\s*\{/, "::before belongs to the grip");
  assert.doesNotMatch(css, /\.workspace-changes-resize:hover/, "hover feedback belongs to the grip");
  assert.doesNotMatch(css, /\.workspace-changes-resize\.is-dragging/);
  assert.match(view, /classList\.toggle\("is-grip-dragging", dragging\)/);
});

test("dragging keeps the pointer neutral like every other pane split", () => {
  assert.match(rule(".workspace-changes-panel.is-resizing"), /cursor:\s*default/);
  assert.match(rule(".workspace-changes-panel.is-resizing *"), /cursor:\s*default !important/);
});
