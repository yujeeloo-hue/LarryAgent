import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";
import { parseHTML } from "linkedom";

const modules = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  _extensions: Record<string, (module: { exports: unknown }) => void>;
};
modules._extensions[".css"] = () => {};
const originalLoad = modules._load;
modules._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request.endsWith(".css")) return {};
  return originalLoad.call(this, request, parent, isMain);
};

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  HTMLButtonElement: dom.HTMLButtonElement,
  Element: dom.Element,
  Node: dom.Node,
  Event: dom.Event,
  EventTarget: dom.window.EventTarget,
  CustomEvent: dom.CustomEvent,
});

const { AppDropdown } = require("./appDropdown.js") as typeof import("./appDropdown.js");

const options = [
  { value: "", label: "Use CoCo default model" },
  { value: "p-default", label: "CoCo Main", hint: "gpt-5" },
  { value: "p-fast", label: "Fast", hint: "claude-haiku" },
];

function mount(): { dropdown: InstanceType<typeof AppDropdown>; menu: HTMLElement } {
  const dropdown = new AppDropdown(options, "p-default");
  document.body.append(dropdown.el);
  return { dropdown, menu: dropdown.el.querySelector(".app-dropdown-menu") as HTMLElement };
}

function openMenu(dropdown: InstanceType<typeof AppDropdown>): HTMLElement {
  (dropdown.el.querySelector(".app-dropdown-btn") as HTMLButtonElement).click();
  const menu = document.querySelector(".app-dropdown-menu") as HTMLElement;
  assert.equal(menu.hidden, false, "menu opened");
  assert.equal(menu.parentElement, document.body, "open menu lives in the top layer host");
  return menu;
}

test("AppDropdown.update keeps an open menu open when refreshed with identical options", () => {
  const { dropdown, menu } = mount();
  openMenu(dropdown);
  const firstRow = menu.children[0];

  dropdown.update(options.map(option => ({ ...option })), "p-default");

  assert.equal(menu.hidden, false, "refresh must not close the menu");
  assert.equal(menu.parentElement, document.body, "menu stays attached to the top layer host");
  assert.equal(
    dropdown.el.querySelector(".app-dropdown-btn")?.getAttribute("aria-expanded"),
    "true",
  );
  assert.equal(menu.children[0], firstRow, "unchanged options keep the existing rows");

  dropdown.el.remove();
});

test("AppDropdown.update keeps an open menu open and reflects changed options", () => {
  const { dropdown, menu } = mount();
  openMenu(dropdown);

  dropdown.update(
    [
      { value: "", label: "Use CoCo default model" },
      { value: "p-default", label: "CoCo Main", hint: "gpt-5" },
      { value: "p-slow", label: "Deep", hint: "o3" },
    ],
    "p-default",
  );

  assert.equal(menu.hidden, false, "option changes must not close the menu");
  assert.equal(menu.parentElement, document.body);
  const labels = [...menu.querySelectorAll(".app-dropdown-option-label")].map(node => node.textContent);
  assert.deepEqual(labels, ["Use CoCo default model", "CoCo Main", "Deep"]);
  const active = [...menu.querySelectorAll(".app-dropdown-option")].map(row => row.classList.contains("is-active"));
  assert.deepEqual(active, [false, true, false], "active row follows the selected value");
  assert.equal(dropdown.value, "p-default");

  dropdown.el.remove();
});

test("AppDropdown.update still refreshes a closed dropdown and falls back to the first option", () => {
  const { dropdown } = mount();

  dropdown.update([{ value: "", label: "Use CoCo default model" }]);

  assert.equal(dropdown.value, "");
  assert.equal(dropdown.el.querySelector(".app-dropdown-value")?.textContent, "Use CoCo default model");
  assert.equal(dropdown.el.querySelector(".app-dropdown-menu")?.hidden, true);

  dropdown.el.remove();
});

test("AppDropdown clamps horizontal menu position within viewport width", () => {
  const { dropdown, menu } = mount();
  const button = dropdown.el.querySelector(".app-dropdown-btn") as HTMLButtonElement;
  Object.defineProperty(window, "innerWidth", { value: 600, configurable: true });
  Object.defineProperty(window, "innerHeight", { value: 500, configurable: true });
  button.getBoundingClientRect = () =>
    ({ left: 480, top: 100, bottom: 130, right: 640, width: 160, height: 30, x: 480, y: 100, toJSON: () => ({}) }) as DOMRect;
  Object.defineProperty(menu, "offsetWidth", { value: 300, configurable: true });

  openMenu(dropdown);

  assert.equal(menu.style.left, "292px");
  dropdown.dispose();
  dropdown.el.remove();
});
