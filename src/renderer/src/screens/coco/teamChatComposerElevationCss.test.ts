import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const paint = readFileSync(
  new URL("../../ui/taskComposer/composer-paint.css", import.meta.url),
  "utf8",
);
const conversation = readFileSync(
  new URL("../conversation/conversation.css", import.meta.url),
  "utf8",
);
const coco = readFileSync(new URL("./coco.css", import.meta.url), "utf8");

function block(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = source.match(new RegExp(`^${escaped} \\{([^}]*)\\}`, "m"));
  assert.ok(match, `missing ${selector}`);
  return match[1]!;
}

describe("light-theme composer elevation is one shared token", () => {
  it("declares the floating shadow once, in the light composer palette", () => {
    const declarations = paint.match(/--composer-float-shadow:/g) ?? [];
    assert.equal(declarations.length, 1);
    const lightPalette = paint.slice(paint.indexOf(':root[data-theme="light"] {'));
    assert.match(
      block(lightPalette, ':root[data-theme="light"]'),
      /--composer-float-shadow: 0 2px 8px rgba\(var\(--shadow-rgb\), 0\.07\);/,
    );
  });

  it("lifts the CoCo Team Chat composer in light theme only", () => {
    const rule = coco.match(
      /^:root\[data-theme="light"\] \.coco-team-chat-composer-wrap \{([^}]*)\}/m,
    );
    assert.ok(rule, "missing light-theme rule for the team chat composer wrap");
    assert.match(rule[1]!, /--composer-shadow:var\(--composer-float-shadow\);/);
    assert.equal((coco.match(/\.coco-team-chat-composer-wrap \{ --composer-shadow:/g) ?? []).length, 1);
    assert.doesNotMatch(coco, /^\.coco-team-chat-composer-wrap \{[^}]*--composer-shadow/m);
  });

  it("keeps the elevation while the team chat composer is focused", () => {
    const focus = coco.match(
      /^:root \.task-composer\.coco-team-chat-input-box:focus-within \{([^}]*)\}/m,
    );
    assert.ok(focus, "missing focus-within rule for the team chat composer");
    assert.match(
      focus[1]!,
      /box-shadow:0 0 0 1px var\(--coco-team-focus-ring\);/,
    );
    const lightFocus = coco.match(
      /^:root\[data-theme="light"\] \.task-composer\.coco-team-chat-input-box:focus-within \{([^}]*)\}/m,
    );
    assert.ok(lightFocus, "missing light-theme focus ring rule");
    assert.match(
      lightFocus[1]!,
      /box-shadow:0 0 0 1px var\(--coco-team-focus-ring\), var\(--composer-shadow\);/,
    );
  });

  it("flattens the conversation footer git bar buttons instead of shadowing them", () => {
    assert.match(
      block(conversation, ':root[data-theme="light"] .conversation-footer'),
      /--composer-shadow: var\(--composer-float-shadow\);/,
    );
    assert.doesNotMatch(conversation, /--action-pill-shadow/);
    const gitBarButtons = conversation.match(
      /^:root\[data-theme="light"\] \.conversation-footer \.conversation-git-bar :is\(([\s\S]*?)\) \{([^}]*)\}/m,
    );
    assert.ok(gitBarButtons, "missing light-theme git bar button rule");
    assert.doesNotMatch(gitBarButtons[2]!, /box-shadow/);
    assert.doesNotMatch(gitBarButtons[2]!, /--action-shadow/);
    assert.doesNotMatch(conversation, /--action-shadow: 0 1px 4px rgba/);
  });

  it("keeps the git bar clip margin at the focus-ring reach", () => {
    const bar = conversation.match(
      /^:root\[data-theme="light"\] \.conversation-git-bar \{([^}]*)\}/m,
    );
    assert.ok(bar, "missing light-theme git bar clip rule");
    assert.match(bar[1]!, /overflow: clip;/);
    assert.match(bar[1]!, /overflow-clip-margin: 5px;/);
  });

  it("keeps the scroll-to-bottom chip flat in both themes", () => {
    const scroll = readFileSync(
      new URL("../../ui/scroll-to-bottom-button.css", import.meta.url),
      "utf8",
    );
    assert.match(block(scroll, ".scroll-to-bottom-button"), /box-shadow: none;/);
    assert.doesNotMatch(scroll, /box-shadow: 0 /);
  });

  it("applies the light glass to every git bar button", () => {
    const gitBarButtons = conversation.match(
      /^:root\[data-theme="light"\] \.conversation-footer \.conversation-git-bar :is\(([\s\S]*?)\) \{/m,
    );
    assert.ok(gitBarButtons, "missing light-theme git bar button rule");
    for (const selector of [
      ".conversation-git-changes-btn",
      ".conversation-git-commit-btn",
      ".conversation-git-push-btn",
      ".conversation-git-subagent-btn",
    ]) {
      assert.ok(gitBarButtons[1]!.includes(selector), `git bar rule must cover ${selector}`);
    }
  });
});
