import assert from "node:assert/strict";
import Module from "node:module";
import { before, test } from "node:test";
import { parseHTML } from "linkedom";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
const originalLoad = Module._load;
Module._load = function (request: string, parent: NodeModule | null, isMain: boolean) {
  if (request.includes("?raw") || request.includes("?url")) return "";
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
  Event: dom.window.Event,
});

const dialogPrototype = Object.getPrototypeOf(document.createElement("dialog")) as {
  showModal?: () => void;
  close?: () => void;
};
dialogPrototype.showModal = function showModal(this: HTMLElement) {
  this.setAttribute("open", "");
};
dialogPrototype.close = function close(this: HTMLElement) {
  this.removeAttribute("open");
  this.dispatchEvent(new dom.window.Event("close"));
};

let RulesSettings: typeof import("./RulesSettings.js").RulesSettings;

before(async () => {
  ({ RulesSettings } = await import("./RulesSettings.js"));
});

type SavedRules = { rules: AgentRule[] }[];

function fakeBridge(rules: AgentRule[]): {
  saved: SavedRules;
  bridge: Window["jellybot"];
} {
  const saved: SavedRules = [];
  const bridge = {
    listAgentRules: async () => ({ rules, updatedAt: 0 }),
    saveAgentRules: async (request: { rules: AgentRule[] }) => {
      saved.push({ rules: request.rules.map((rule) => ({ ...rule })) });
      return { rules: request.rules, updatedAt: 1 };
    },
  };
  return { saved, bridge: bridge as unknown as Window["jellybot"] };
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 10));
}

function baseRules(): AgentRule[] {
  return [
    { id: "g1", body: "Prefer C++.", enabled: true, scope: "global" },
    { id: "p1", body: "Project only", enabled: true, scope: "workspace", workspaceId: "ws1" },
  ];
}

test("lists only rules of the selected scope", async () => {
  const { bridge } = fakeBridge(baseRules());
  const settings = new RulesSettings(() => bridge);
  await settings.refresh();
  const rows = settings.root.querySelectorAll(".setting-rule-row");
  assert.equal(rows.length, 1);
  assert.match(settings.root.textContent ?? "", /Prefer C\+\+\./);
  assert.doesNotMatch(settings.root.textContent ?? "", /Project only/);
  settings.destroy();
});

test("toggling the switch persists the new enabled flag", async () => {
  const { saved, bridge } = fakeBridge(baseRules());
  const settings = new RulesSettings(() => bridge);
  await settings.refresh();
  const toggle = settings.root.querySelector<HTMLInputElement>("input.setting-toggle-sm");
  assert.ok(toggle);
  toggle.checked = false;
  toggle.dispatchEvent(new dom.window.Event("change"));
  await flush();
  assert.equal(saved.at(-1)?.rules[0]?.enabled, false);
  settings.destroy();
});

test("removing a rule drops it from the saved payload", async () => {
  const { saved, bridge } = fakeBridge(baseRules());
  const settings = new RulesSettings(() => bridge);
  await settings.refresh();
  const remove = settings.root.querySelector<HTMLButtonElement>(".setting-rule-btn-danger");
  assert.ok(remove);
  remove.dispatchEvent(new dom.window.Event("click"));
  await flush();
  assert.deepEqual(saved.at(-1)?.rules.map((rule) => rule.id), ["p1"]);
  assert.match(settings.root.textContent ?? "", /No global rules yet\./);
  settings.destroy();
});

test("adding a rule through the dialog saves a global rule", async () => {
  const { saved, bridge } = fakeBridge(baseRules());
  const settings = new RulesSettings(() => bridge);
  await settings.refresh();
  settings.addButton.dispatchEvent(new dom.window.Event("click"));
  const dialog = document.querySelector("dialog.setting-rule-dialog");
  assert.ok(dialog);
  const area = dialog.querySelector<HTMLTextAreaElement>(".setting-rule-input");
  const form = dialog.querySelector("form");
  assert.ok(area && form);
  area.value = "Answer in Chinese.";
  form.dispatchEvent(new dom.window.Event("submit", { cancelable: true }));
  await flush();
  const rules = saved.at(-1)?.rules ?? [];
  assert.equal(rules.length, 3);
  const added = rules.at(-1);
  assert.equal(added?.body, "Answer in Chinese.");
  assert.equal(added?.scope, "global");
  assert.equal(added?.enabled, true);
  assert.equal(document.querySelector("dialog.setting-rule-dialog"), null);
  settings.destroy();
});
