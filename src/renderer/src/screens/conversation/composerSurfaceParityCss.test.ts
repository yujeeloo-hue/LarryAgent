import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const paint = readFileSync(
  new URL("../../ui/taskComposer/composer-paint.css", import.meta.url),
  "utf8",
);
const composer = readFileSync(
  new URL("../../ui/taskComposer/task-composer.css", import.meta.url),
  "utf8",
);
const scrollButton = readFileSync(
  new URL("../../ui/scroll-to-bottom-button.css", import.meta.url),
  "utf8",
);
const conversation = readFileSync(new URL("./conversation.css", import.meta.url), "utf8");
const coco = readFileSync(new URL("../coco/coco.css", import.meta.url), "utf8");

function rule(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = source.match(new RegExp(`^${escaped} \\{([^}]*)\\}`, "m"));
  assert.ok(match, `missing ${selector}`);
  return match[1]!;
}

const GLASS = /background:\s*var\(--composer-surface\);/;
const BLUR = /backdrop-filter:\s*blur\(16px\) saturate\(150%\);/;

describe("dark composer surfaces share one glass recipe", () => {
  it("derives the surface token from the elevated background once", () => {
    assert.equal((paint.match(/--composer-surface:/g) ?? []).length, 1);
    assert.match(
      rule(paint, ":root"),
      /--composer-surface: color-mix\(in srgb, var\(--bg-elevated\) 62%, transparent\);/,
    );
  });

  it("keeps the composer base opaque so other screens are untouched", () => {
    assert.match(rule(composer, ".task-composer"), /background: var\(--bg-elevated\);/);
    assert.doesNotMatch(rule(composer, ".task-composer"), /--composer-surface/);
  });

  it("gives the conversation composer the shared glass in dark only", () => {
    const footer = rule(conversation, ':root[data-theme="dark"] .conversation-footer > .task-composer');
    assert.match(footer, GLASS);
    assert.match(footer, BLUR);
    assert.doesNotMatch(
      conversation,
      /^:root\[data-theme="light"\] [^{]*\{[^}]*--composer-surface/m,
    );
  });

  it("drops the neutral git bar chips onto the same surface", () => {
    const chips = conversation.match(
      /^:root\[data-theme="dark"\] \.conversation-footer \.conversation-git-bar :is\(([\s\S]*?)\) \{([^}]*)\}/m,
    );
    assert.ok(chips, "missing dark git bar chip rule");
    assert.match(chips[1]!, /\.conversation-git-changes-btn/);
    assert.match(chips[1]!, /\.conversation-git-subagent-btn/);
    assert.match(chips[2]!, GLASS);
    assert.match(chips[2]!, BLUR);
  });

  it("applies the same surface to the CoCo team chat composer", () => {
    const teamChat = rule(coco, ':root[data-theme="dark"] .task-composer.coco-team-chat-input-box');
    assert.match(teamChat, GLASS);
    assert.match(teamChat, BLUR);
  });

  it("points the scroll-to-bottom chip at the token instead of restating the mix", () => {
    assert.match(rule(scrollButton, ':root[data-theme="dark"] .scroll-to-bottom-button'), GLASS);
    assert.match(
      rule(scrollButton, ".scroll-to-bottom-button"),
      /background: color-mix\(in srgb, var\(--bg-elevated\) 62%, transparent\);/,
    );
  });
});
