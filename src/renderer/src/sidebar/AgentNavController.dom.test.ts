import assert from "node:assert/strict";
import Module from "node:module";
import { before, test } from "node:test";
import { parseHTML } from "linkedom";
import { AGENT_NAV_ITEMS, type AgentNavId } from "../navigation/types.js";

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
});

let AgentNavController: typeof import("./AgentNavController.js").AgentNavController;
let AgentNavView: typeof import("./AgentNavView.js").AgentNavView;

before(async () => {
  ({ AgentNavController } = await import("./AgentNavController.js"));
  ({ AgentNavView } = await import("./AgentNavView.js"));
});

function buttonOf(
  view: InstanceType<typeof AgentNavView>,
  id: AgentNavId,
): HTMLButtonElement {
  const button = view.root.querySelector<HTMLButtonElement>(
    `.agent-nav-item[data-nav-id="${id}"]`,
  );
  assert.ok(button, `missing nav button for ${id}`);
  return button;
}

test("setActive syncs highlight silently and lets clicking New Task fire again", () => {
  const view = new AgentNavView(AGENT_NAV_ITEMS);
  const controller = new AgentNavController(view, (update) => update());
  const changes: AgentNavId[] = [];
  controller.onSelectionChange((id) => changes.push(id));

  assert.equal(controller.getActive(), "new-task");
  assert.equal(buttonOf(view, "new-task").classList.contains("is-active"), true);

  controller.setActive("skills");

  assert.equal(controller.getActive(), "skills");
  assert.deepEqual(changes, []);
  assert.equal(buttonOf(view, "new-task").classList.contains("is-active"), false);
  assert.equal(buttonOf(view, "new-task").getAttribute("aria-current"), "false");
  assert.equal(buttonOf(view, "skills").classList.contains("is-active"), true);
  assert.equal(buttonOf(view, "skills").getAttribute("aria-current"), "page");

  buttonOf(view, "new-task").click();

  assert.equal(controller.getActive(), "new-task");
  assert.deepEqual(changes, ["new-task"]);
  assert.equal(buttonOf(view, "new-task").classList.contains("is-active"), true);
  assert.equal(buttonOf(view, "skills").classList.contains("is-active"), false);
});

test("setActive clears visible nav highlights for search and null", () => {
  const view = new AgentNavView(AGENT_NAV_ITEMS);
  const controller = new AgentNavController(view, (update) => update());
  const changes: AgentNavId[] = [];
  controller.onSelectionChange((id) => changes.push(id));

  controller.setActive("search");

  assert.equal(controller.getActive(), "search");
  assert.deepEqual(changes, []);
  for (const item of AGENT_NAV_ITEMS) {
    assert.equal(buttonOf(view, item.id).classList.contains("is-active"), false);
  }

  buttonOf(view, "new-task").click();
  assert.equal(controller.getActive(), "new-task");
  assert.deepEqual(changes, ["new-task"]);

  controller.setActive(null);
  assert.equal(controller.getActive(), null);
  assert.equal(buttonOf(view, "new-task").classList.contains("is-active"), false);
});

test("each nav button keeps its accessible name when the rail hides the label", () => {
  const view = new AgentNavView(AGENT_NAV_ITEMS);
  for (const item of AGENT_NAV_ITEMS) {
    assert.equal(buttonOf(view, item.id).getAttribute("aria-label"), item.label);
  }
});

test("applyConfig reorders sidebar nav buttons and hides toggled-off items", () => {
  const view = new AgentNavView(AGENT_NAV_ITEMS);
  const controller = new AgentNavController(view, (update) => update());
  const changes: AgentNavId[] = [];
  controller.onSelectionChange((id) => changes.push(id));

  controller.applyConfig({
    order: ["skills", "graphs", "new-task", "loop", "tools"],
    hidden: ["loop", "tools"],
  });

  const orderedIds = Array.from(
    view.root.querySelectorAll<HTMLButtonElement>(".agent-nav-item"),
  ).map((btn) => btn.dataset.navId);
  assert.deepEqual(orderedIds, ["skills", "graphs", "new-task", "loop", "tools"]);
  assert.equal(buttonOf(view, "loop").hidden, true);
  assert.equal(buttonOf(view, "tools").hidden, true);
  assert.equal(buttonOf(view, "skills").hidden, false);
  assert.equal(buttonOf(view, "graphs").hidden, false);
  assert.equal(buttonOf(view, "new-task").hidden, false);

  buttonOf(view, "graphs").click();
  assert.equal(controller.getActive(), "graphs");
  assert.deepEqual(changes, ["graphs"]);
});
