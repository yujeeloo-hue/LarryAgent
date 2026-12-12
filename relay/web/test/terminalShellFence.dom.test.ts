import { parseHTML } from "linkedom";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dom = parseHTML('<!doctype html><html lang="en" data-theme="light"><body></body></html>');
Object.assign(globalThis, {
  document: dom.document,
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
});

const { parseMarkdownBlocks, renderMarkdownBlocks } = await import("../src/markdown.js");

function renderFences(markdown: string): HTMLElement[] {
  const container = document.createElement("div");
  renderMarkdownBlocks(parseMarkdownBlocks(markdown), container);
  return Array.from(container.querySelectorAll(".content-card-terminal"));
}

test("shell fences carry is-shell; untagged and source fences do not", () => {
  const pres = renderFences([
    "```bash",
    "$ npm run build",
    "```",
    "```ts",
    "const a = 1;",
    "```",
    "```",
    "plain untagged fence",
    "```",
  ].join("\n"));
  assert.equal(pres.length, 3, "three fences rendered");
  assert.match(pres[0]!.className, /(^|\s)is-shell(\s|$)/, "bash fence marked");
  assert.doesNotMatch(pres[1]!.className, /is-shell/, "ts fence stays dark island");
  assert.doesNotMatch(pres[2]!.className, /is-shell/, "untagged fence stays dark island");
});

test("shell fence body still renders highlighted code", () => {
  const [pre] = renderFences('```sh\necho "hi"\n```');
  assert.ok(pre, "fence rendered");
  const code = pre.querySelector("code");
  assert.ok(code, "code element present");
  assert.match(code!.className, /hljs/);
});

const css = readFileSync(
  fileURLToPath(new URL("../src/style.css", import.meta.url)),
  "utf8",
);

test("style.css: Light is-shell rule paints the pale recess with light inks", () => {
  const island = css.match(/(?:^|\n)\.content-card-terminal\s*\{[^}]*\}/);
  assert.ok(island, "base terminal island rule present");
  assert.match(island[0], /background:\s*var\(--code-surface\)/);

  const shell = css.match(/html\[data-theme="light"\] \.content-card-terminal\.is-shell\s*\{[^}]*\}/);
  assert.ok(shell, "is-shell light override present");
  assert.match(shell[0], /background:\s*#eef4fa/);
  assert.match(shell[0], /border-color:\s*rgba\(var\(--accent-rgb\),\s*0\.16\)/);
  assert.match(shell[0], /color:\s*var\(--fg\)/);

  const shellScoped = css.slice(css.indexOf(".content-card-terminal.is-shell"));
  assert.ok(shellScoped.length > 0, "is-shell rules exist");
  assert.match(shellScoped, /\.hljs-string/);
  assert.match(shellScoped, /#0a3069/);
  assert.match(shellScoped, /\.hljs-comment/);
  assert.match(shellScoped, /#59636e/);
});

test("style.css: code fence frame lives on the pre, not a dark wrapper", () => {
  const wrapper = css.match(/\.content-card-code-lines\s*\{[^}]*\}/);
  assert.ok(wrapper, "code fence wrapper rule present");
  assert.doesNotMatch(wrapper[0], /background\s*:/, "wrapper stays transparent");
  assert.doesNotMatch(wrapper[0], /border\s*:/, "wrapper adds no frame");
  assert.doesNotMatch(
    css,
    /html\[data-theme="light"\] \.content-card-code-lines\s*\{[^}]*background:/,
    "Light theme does not repaint the wrapper dark",
  );
  assert.doesNotMatch(
    css,
    /html\[data-theme="light"\] \.content-card-terminal\s*\{/,
    "no redundant Light terminal rule",
  );
});

test("style.css: code fence frame stays constrained to card width and scrolls internally", () => {
  const wrapper = css.match(/\.content-card-code-lines\s*\{[^}]*\}/);
  assert.ok(wrapper, "code fence wrapper rule present");
  assert.doesNotMatch(wrapper[0], /overflow(?:-x)?\s*:\s*(?:auto|scroll)/, "wrapper does not scroll the framed pre horizontally");

  const pre = css.match(/\.content-card-code-lines\s+pre\s*\{[^}]*\}/);
  assert.ok(pre, "code fence pre rule present");
  assert.doesNotMatch(pre[0], /min-width\s*:\s*max-content/, "pre must not expand past the viewport width");
  assert.match(pre[0], /width\s*:\s*100%/);
  assert.match(pre[0], /min-width\s*:\s*0/);
  assert.match(pre[0], /max-width\s*:\s*100%/);
  assert.match(pre[0], /box-sizing\s*:\s*border-box/);
  assert.match(pre[0], /overflow(?:-x)?\s*:\s*auto/);
});
