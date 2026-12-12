import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import test from "node:test";
import { parseHTML } from "linkedom";

(
  Module as unknown as { _extensions: Record<string, () => void> }
)._extensions[".css"] = () => {};
const moduleLoad = (Module as unknown as { _load: typeof Module._load })._load;
(Module as unknown as { _load: typeof Module._load })._load = function (
  request: string,
  parent: unknown,
  isMain: boolean,
) {
  if (request.includes("?raw")) return `<svg data-raw="${request}"></svg>`;
  return moduleLoad.call(this, request, parent as Node.Module, isMain);
} as typeof Module._load;

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  SVGElement: dom.SVGElement,
  Node: dom.Node,
  requestAnimationFrame: (cb: FrameRequestCallback) =>
    setTimeout(() => cb(performance.now()), 0) as unknown as number,
  cancelAnimationFrame: (id: number) => clearTimeout(id),
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  getComputedStyle: () =>
    ({ getPropertyValue: () => "" }) as unknown as typeof getComputedStyle,
});

type ViewT = typeof import("./TaskComposerView.js")["TaskComposerView"];
let TaskComposerView: ViewT;

test.before(async () => {
  ({ TaskComposerView } = await import("./TaskComposerView.js"));
});

const PROVIDERS = [
  {
    id: "claude",
    name: "Claude",
    modelId: "claude-sonnet-4-6",
    baseUrl: "https://api.anthropic.com",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    modelId: "deepseek-chat",
    baseUrl: "https://api.deepseek.com/v1",
  },
  {
    id: "custom",
    name: "Local Proxy",
    modelId: "my-custom-model",
    baseUrl: "http://127.0.0.1:8080/v1",
  },
];

function build() {
  const view = new TaskComposerView({
    placeholder: "Ask anything",
    ariaLabel: "Message",
  });
  document.body.append(view.root);
  return {
    view,
    dot: view.providerButton.querySelector<HTMLSpanElement>(".composer-provider-health")!,
    brand: view.providerButton.querySelector<HTMLSpanElement>(".composer-provider-brand")!,
  };
}

test("provider button shows dot when unavailable and brand icon when healthy", () => {
  const { view, dot, brand } = build();
  try {
    view.setProviders(PROVIDERS, "claude");
    assert.equal(dot.hidden, false);
    assert.equal(brand.hidden, true);
    assert.equal(brand.querySelector(".model-brand-icon"), null);
    assert.equal(view.providerButton.classList.contains("is-down"), true);

    view.setHealthOk(true);
    assert.equal(dot.hidden, true);
    assert.equal(brand.hidden, false);
    const claudeIcon = brand.querySelector(".model-brand-icon");
    assert.ok(claudeIcon);
    assert.match(claudeIcon.innerHTML, /#D97757|claude\.svg/);

    // Repeated healthy poll for the same brand reuses the existing icon node.
    view.setHealthOk(true);
    assert.equal(brand.querySelector(".model-brand-icon"), claudeIcon);

    // Switching providers while connected swaps to the new provider's brand icon.
    view.setProviders(PROVIDERS, "deepseek");
    assert.equal(dot.hidden, true);
    assert.equal(brand.hidden, false);
    const deepseekIcon = brand.querySelector(".model-brand-icon");
    assert.ok(deepseekIcon);
    assert.notEqual(deepseekIcon, claudeIcon);
    assert.match(deepseekIcon.innerHTML, /#4D6BFE|deepseek\.svg/);

    // Losing connectivity hides/clears the brand icon and restores the dot.
    view.setHealthOk(false);
    assert.equal(dot.hidden, false);
    assert.equal(brand.hidden, true);
    assert.equal(brand.querySelector(".model-brand-icon"), null);
    assert.equal(view.providerButton.classList.contains("is-down"), true);
  } finally {
    view.destroy();
    view.root.remove();
  }
});

test("provider button falls back to the green dot when healthy provider has no brand icon", () => {
  const { view, dot, brand } = build();
  try {
    view.setProviders(PROVIDERS, "claude");
    view.setHealthOk(true);
    assert.equal(dot.hidden, true);
    assert.equal(brand.hidden, false);

    view.setProviders(PROVIDERS, "custom");
    assert.equal(dot.hidden, false);
    assert.equal(brand.hidden, true);
    assert.equal(brand.querySelector(".model-brand-icon"), null);
    assert.equal(view.providerButton.classList.contains("is-ok"), true);
  } finally {
    view.destroy();
    view.root.remove();
  }
});

test("task-composer.css explicitly hides collapsed health dot and brand slot", () => {
  const css = readFileSync(new URL("./task-composer.css", import.meta.url), "utf8");
  assert.match(css, /\.composer-provider-health\[hidden\]\s*\{[^}]*display:\s*none;/);
  assert.match(css, /\.composer-provider-brand\[hidden\]\s*\{[^}]*display:\s*none;/);
});
