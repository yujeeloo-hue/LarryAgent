import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const views = {
  token: readFileSync(new URL("../src/TokenHubView.ts", import.meta.url), "utf8"),
  mcp: readFileSync(new URL("../src/McpHubView.ts", import.meta.url), "utf8"),
  skill: readFileSync(new URL("../src/SkillHubView.ts", import.meta.url), "utf8"),
};
const tokenHubCss = readFileSync(new URL("../src/token-hub.css", import.meta.url), "utf8");

test("the manage detail panels never spell out a clean state", () => {
  for (const [name, source] of Object.entries(views)) {
    assert.doesNotMatch(source, /"No changes"/, `${name} hub still renders a "No changes" hint`);
    assert.doesNotMatch(source, />\s*No changes\s*</, `${name} hub still renders a "No changes" hint`);
  }
});

test("the clean state clears the status text instead of printing a filler", () => {
  assert.match(views.token, /: dirty \? "Unsaved changes" : "";/);
  assert.match(views.mcp, /state\.textContent = isDirty \? "Unsaved changes" : "";/);
  assert.match(views.skill, /state\.textContent = isDirty \? "Unsaved changes" : "";/);
});

test("the status nodes start empty so no text paints before the first sync", () => {
  const span = /const state = h\("span", \{ class: "th-detail-save-state", role: "status", "aria-live": "polite" \}\);?/;
  assert.match(views.mcp, span);
  assert.match(views.skill, span);
  assert.match(views.token, /const draftState = h\("span", \{ class: "th-detail-save-state", role: "status", "aria-live": "polite" \}\);/);
});

test("an empty status node collapses out of the actions grid", () => {
  assert.match(
    tokenHubCss,
    /\.th-detail-save-state:empty \{ display: none; \}/,
    "an empty span would still claim a grid cell and its gap",
  );
});
