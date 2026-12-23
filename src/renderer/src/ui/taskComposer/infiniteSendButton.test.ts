import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

describe("infinite composer send button", () => {
  it("keeps the send button on the default accent when Infinite is on", () => {
    const css = readFileSync(
      new URL("./composer-paint.css", import.meta.url),
      "utf8",
    );
    const view = readFileSync(
      new URL("./TaskComposerView.ts", import.meta.url),
      "utf8",
    );
    assert.doesNotMatch(css, /\.composer-send-wrap\.is-infinite\s*{/);
    assert.doesNotMatch(view, /classList\.toggle\(\s*["']is-infinite["']/);
  });
});
