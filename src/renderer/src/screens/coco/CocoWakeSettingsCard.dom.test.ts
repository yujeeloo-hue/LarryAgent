import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import test from "node:test";
import { parseHTML } from "linkedom";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
(Module as unknown as { _extensions: Record<string, (module: { exports: unknown }) => void> })._extensions[".svg"] = (module) => {
  module.exports = "";
};
const originalLoad = Module._load;
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request.includes("?raw")) return "";
  if (request.includes("?url")) return request.slice(0, request.indexOf("?url"));
  if (/\.(svg|png|webp|css)(\?.*)?$/.test(request)) return "";
  return originalLoad.call(this, request, parent, isMain);
};

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  HTMLButtonElement: dom.HTMLButtonElement,
  HTMLInputElement: dom.HTMLInputElement,
  SVGElement: dom.SVGElement,
  Element: dom.Element,
  Node: dom.Node,
  Event: dom.window.Event,
  CustomEvent: dom.window.CustomEvent,
  MutationObserver: dom.window.MutationObserver,
  ResizeObserver: class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  },
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  requestAnimationFrame: () => 1,
  cancelAnimationFrame: () => {},
});

const { createCocoWakeSettingsCard } = require("./CocoWakeSettingsCard.js") as typeof import("./CocoWakeSettingsCard.js");
const { LARRY_PLUGIN_LINK_EVENT } = require("../../state/pluginUiRegistry.js") as typeof import("../../state/pluginUiRegistry.js");
import type { CocoSettings } from "../../../../coco/types.js";
import type { PluginCocoWakeOption } from "../../../../plugins/types.js";

const baseSettings = (over: Partial<CocoSettings> = {}): CocoSettings => ({
  enabled: true,
  providerId: "p1",
  fastProviderId: "",
  dailyTokens: 100000,
  timezone: "Asia/Shanghai",
  excludedWorkspaceIds: [],
  fullPermissions: true,
  heartbeatMinutes: 15,
  repairLimit: 3,
  reportTime: "09:00",
  historyRetentionDays: 30,
  ...over,
});

const pluginOpt = (over: Partial<PluginCocoWakeOption> = {}): PluginCocoWakeOption => ({
  dir: "sample-plugin",
  name: "sample-plugin",
  displayName: "Sample Plugin",
  description: "Pushes sample external events to CoCo.",
  status: "running",
  permissionDecision: "deny",
  ...over,
});

test("Manage permission link dispatches plugin-manage protocol with permissions tab and unlocks toggle once allowed", () => {
  const wake = createCocoWakeSettingsCard();
  document.body.replaceChildren(wake.card);

  wake.setSettings(baseSettings(), true, [pluginOpt({ permissionDecision: "deny" })]);

  const toggle = wake.card.querySelector<HTMLInputElement>('input[name="plugin:sample-plugin"]')!;
  const link = wake.card.querySelector<HTMLAnchorElement>(".coco-plugin-wake-auth-link")!;
  const authNote = wake.card.querySelector<HTMLElement>(".coco-plugin-wake-auth-note")!;

  assert.equal(toggle.disabled, true);
  assert.equal(authNote.hidden, false);
  assert.equal(link.href, "plugin-manage://sample-plugin?tab=permissions");

  let dispatchedHref = "";
  const listener = (ev: Event) => {
    dispatchedHref = (ev as CustomEvent<{ href: string }>).detail?.href ?? "";
  };
  window.addEventListener(LARRY_PLUGIN_LINK_EVENT, listener);
  try {
    const clickEv = new dom.window.Event("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(clickEv);
    assert.equal(clickEv.defaultPrevented, true);
    assert.equal(dispatchedHref, "plugin-manage://sample-plugin?tab=permissions");
  } finally {
    window.removeEventListener(LARRY_PLUGIN_LINK_EVENT, listener);
  }

  wake.setSettings(baseSettings(), false, [pluginOpt({ permissionDecision: "allow" })]);
  assert.equal(toggle.disabled, false);
  assert.equal(authNote.hidden, true);
});

test("Empty plugin description hides description row and updates aria-describedby while attaching mode menu class", () => {
  const wake = createCocoWakeSettingsCard();
  document.body.replaceChildren(wake.card);

  wake.setSettings(baseSettings(), true, [
    pluginOpt({ dir: "empty-desc", description: "   ", permissionDecision: "deny" }),
  ]);

  const desc = wake.card.querySelector<HTMLElement>(".coco-plugin-wake-desc")!;
  const authNote = wake.card.querySelector<HTMLElement>(".coco-plugin-wake-auth-note")!;
  const toggle = wake.card.querySelector<HTMLInputElement>('input[name="plugin:empty-desc"]')!;
  const menu = wake.card.querySelector<HTMLElement>(".coco-plugin-wake-mode-menu");

  assert.equal(desc.hidden, true);
  assert.equal(authNote.hidden, false);
  assert.equal(toggle.getAttribute("aria-describedby"), authNote.id);
  assert.ok(menu, "mode dropdown menu should carry coco-plugin-wake-mode-menu class");

  wake.setSettings(baseSettings(), false, [
    pluginOpt({ dir: "empty-desc", description: "Updated description", permissionDecision: "allow" }),
  ]);

  assert.equal(desc.hidden, false);
  assert.equal(desc.textContent, "Updated description");
  assert.equal(authNote.hidden, true);
  assert.equal(toggle.getAttribute("aria-describedby"), desc.id);
});

test("Coco plugin wake CSS aligns line heights, preserves hidden state, and styles mode dropdown menu", () => {
  const css = readFileSync(new URL("../setting/setting.css", import.meta.url), "utf8");

  assert.match(css, /\.coco-wake-settings \.setting-field-label\s*\{[^}]*line-height:\s*18px;/);
  assert.match(css, /\.coco-wake-settings \.setting-field-hint\s*\{[^}]*line-height:\s*18px;/);
  assert.match(css, /\.coco-plugin-wake-auth-note\[hidden\]\s*\{[^}]*display:\s*none;/);
  assert.doesNotMatch(css, /\.coco-plugin-wake-auth-note\s*\{[^}]*display:\s*block;/);
  assert.doesNotMatch(css, /\.coco-plugin-wake-auth-note\s*\{[^}]*margin-top:\s*2px;/);
  assert.match(css, /\.setting-screen \.coco-plugin-wake-mode\s*\{[^}]*width:\s*184px;/);
  assert.match(css, /\.coco-plugin-wake-mode-menu \.app-dropdown-option\s*\{[^}]*display:\s*grid;/);
});
