import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";
import { parseHTML } from "linkedom";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
const moduleLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request.includes("?raw")) return "";
  return moduleLoad.call(this, request, parent, isMain);
};

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  Element: dom.Element,
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
  CSS: { escape: (value: string) => value },
  localStorage: { getItem: () => null, setItem: () => {} },
});

type View = import("./WorkspaceChangesView.js").WorkspaceChangesView;
type Controller = import("./WorkspaceChangesController.js").WorkspaceChangesController;
let WorkspaceChangesView: new () => View;
let WorkspaceChangesController: new () => Controller;

test.before(async () => {
  ({ WorkspaceChangesView } = await import("./WorkspaceChangesView.js"));
  ({ WorkspaceChangesController } = await import("./WorkspaceChangesController.js"));
});

const originalNavigator = (globalThis as { navigator?: unknown }).navigator;
test.afterEach(() => {
  delete (window as { jellybot?: unknown }).jellybot;
  Object.defineProperty(globalThis, "navigator", {
    value: originalNavigator,
    configurable: true,
  });
  document.body.replaceChildren();
});

type Row = import("./WorkspaceChangesView.js").WorkspaceChangesFileRow;

function row(path: string): Row {
  return {
    path,
    name: path.split("/").pop() ?? path,
    status: "modified",
    insertions: 1,
    deletions: 0,
    binary: false,
  };
}

function contextmenuEvent(x = 120, y = 80): Event {
  const event = new dom.window.Event("contextmenu", {
    bubbles: true,
    cancelable: true,
  });
  Object.defineProperty(event, "clientX", { value: x });
  Object.defineProperty(event, "clientY", { value: y });
  return event;
}

function keyEvent(key: string, target: EventTarget): void {
  const event = new dom.window.Event("keydown", {
    bubbles: true,
    cancelable: true,
  });
  Object.defineProperty(event, "key", { value: key });
  target.dispatchEvent(event);
}

test("toolbar reveal button reveals the selected file and disables without selection", () => {
  const view = new WorkspaceChangesView();
  view.setRevealLabel("Reveal in Finder");
  view.setFiles([row("src/a.ts"), row("src/b.ts")], "src/a.ts");
  assert.equal(view.revealButton.disabled, false);
  assert.equal(view.revealButton.title, "Reveal in Finder");
  assert.equal(view.revealButton.getAttribute("aria-label"), "Reveal in Finder");

  const revealed: string[] = [];
  view.onReveal((path) => revealed.push(path));
  view.revealButton.click();
  assert.deepEqual(revealed, ["src/a.ts"]);

  view.setFiles([row("src/a.ts"), row("src/b.ts")], "");
  assert.equal(view.revealButton.disabled, true, "no selection → disabled");
  view.revealButton.click();
  assert.equal(revealed.length, 1, "disabled click must not reveal");

  view.setFiles([], "");
  assert.equal(view.revealButton.disabled, true, "empty list → disabled");
});

test("row context menu reveals the right-clicked file, not the selection", () => {
  const view = new WorkspaceChangesView();
  view.setRevealLabel("Show in Explorer");
  view.setFiles([row("src/a.ts"), row("src/deep/b.ts")], "src/a.ts");
  const revealed: string[] = [];
  view.onReveal((path) => revealed.push(path));

  const rows = view.root.querySelectorAll(".workspace-changes-row");
  (rows[1] as HTMLElement).dispatchEvent(contextmenuEvent());

  const menu = document.body.querySelector(".workspace-changes-ctx-menu");
  assert.ok(menu, "context menu opens on right-click");
  assert.equal(menu.getAttribute("role"), "menu");
  const items = menu.querySelectorAll(".workspace-changes-ctx-item");
  assert.equal(items.length, 2);
  assert.equal((items[0] as HTMLElement).textContent, "Show in Explorer");
  assert.equal((items[1] as HTMLElement).textContent, "Copy Relative Path");

  (items[0] as HTMLElement).click();
  assert.deepEqual(revealed, ["src/deep/b.ts"], "reveals right-clicked row");
  assert.equal(
    document.body.querySelector(".workspace-changes-ctx-menu"),
    null,
    "menu closes after action",
  );
});

test("row context menu Copy Relative Path writes the relative path", () => {
  const view = new WorkspaceChangesView();
  view.setFiles([row("src/a.ts")], "src/a.ts");
  view.onReveal(() => assert.fail("reveal must not fire for copy"));

  let copied = "";
  Object.defineProperty(globalThis, "navigator", {
    value: { clipboard: { writeText: async (text: string) => { copied = text; } } },
    configurable: true,
  });

  (view.root.querySelector(".workspace-changes-row") as HTMLElement).dispatchEvent(contextmenuEvent());
  const items = document.body.querySelectorAll(".workspace-changes-ctx-item");
  (items[1] as HTMLElement).click();
  assert.equal(copied, "src/a.ts");
  assert.equal(document.body.querySelector(".workspace-changes-ctx-menu"), null);
});

test("Escape closes the row menu without closing the window", () => {
  const view = new WorkspaceChangesView();
  const host = document.createElement("div");
  document.body.append(host);
  view.mount(host);
  let windowCloses = 0;
  view.onClose(() => {
    windowCloses += 1;
  });
  view.setFiles([row("src/a.ts")], "src/a.ts");

  (view.root.querySelector(".workspace-changes-row") as HTMLElement).dispatchEvent(contextmenuEvent());
  assert.ok(document.body.querySelector(".workspace-changes-ctx-menu"));

  keyEvent("Escape", document.body);
  assert.equal(document.body.querySelector(".workspace-changes-ctx-menu"), null, "menu closed");
  assert.equal(windowCloses, 0, "window close must not fire while menu open");

  keyEvent("Escape", document.body);
  assert.equal(windowCloses, 1);
  view.unmount();
});

test("setFiles replaces any open row menu", () => {
  const view = new WorkspaceChangesView();
  view.setFiles([row("src/a.ts")], "src/a.ts");
  (view.root.querySelector(".workspace-changes-row") as HTMLElement).dispatchEvent(contextmenuEvent());
  assert.ok(document.body.querySelector(".workspace-changes-ctx-menu"));
  view.setFiles([row("src/a.ts")], "src/a.ts");
  assert.equal(document.body.querySelector(".workspace-changes-ctx-menu"), null);
});

type BridgeFixture = Record<string, unknown>;

function bridgeFixture(platform: string, revealed: string[]): BridgeFixture {
  return {
    platform,
    listWorkingTreeChanges: async () => ({
      isRepo: true,
      files: [row("src/deep/a.ts")],
    }),
    getWorkingTreePathDiff: async () => ({
      path: "src/deep/a.ts",
      binary: true,
      before: "",
      after: "",
      truncated: false,
    }),
    showItemInFolder: async (path: string) => {
      revealed.push(path);
      return true;
    },
    closeWorkspaceChangesWindow: async () => ({ ok: true }),
  };
}

async function tick(times = 4): Promise<void> {
  for (let i = 0; i < times; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

test("controller joins workspace root on reveal (darwin)", async () => {
  const revealed: string[] = [];
  (window as unknown as { jellybot: BridgeFixture }).jellybot = bridgeFixture("darwin", revealed);

  const controller = new WorkspaceChangesController();
  const host = document.createElement("div");
  document.body.append(host);
  controller.mount(host);
  controller.setWorkspacePath("/tmp/jb-repo");
  await tick();

  const button = host.querySelector('button[aria-label="Reveal in Finder"]');
  assert.ok(button, "platform label drives the toolbar button aria-label");
  (button as HTMLButtonElement).click();
  assert.deepEqual(revealed, ["/tmp/jb-repo/src/deep/a.ts"]);
});

test("controller reveals with backslash join and Explorer label on win32", async () => {
  const revealed: string[] = [];
  (window as unknown as { jellybot: BridgeFixture }).jellybot = bridgeFixture("win32", revealed);

  const controller = new WorkspaceChangesController();
  const host = document.createElement("div");
  document.body.append(host);
  controller.mount(host);
  controller.setWorkspacePath("C:\\work\\repo");
  await tick();

  const button = host.querySelector('button[aria-label="Show in Explorer"]');
  assert.ok(button, "win32 uses the Show in Explorer label");
  (button as HTMLButtonElement).click();
  assert.deepEqual(revealed, ["C:\\work\\repo\\src\\deep\\a.ts"]);
});

test("setWorkspacePath selects the file a caller names (commit row double-click)", async () => {
  const diffed: string[] = [];
  (window as unknown as { jellybot: BridgeFixture }).jellybot = {
    platform: "win32",
    listWorkingTreeChanges: async () => ({
      isRepo: true,
      files: [row("src/a.ts"), row("src/deep/b.ts")],
    }),
    getWorkingTreePathDiff: async (_root: string, relativePath: string) => {
      diffed.push(relativePath);
      return {
        path: relativePath,
        binary: false,
        before: "a\n",
        after: "b\n",
        truncated: false,
      };
    },
    showItemInFolder: async () => true,
    closeWorkspaceChangesWindow: async () => ({ ok: true }),
  };

  const controller = new WorkspaceChangesController();
  const host = document.createElement("div");
  document.body.append(host);
  controller.mount(host);
  controller.setWorkspacePath("C:\\work\\repo", { selectPath: "src/deep/b.ts" });
  await tick();

  assert.deepEqual(diffed, ["src/deep/b.ts"], "the named file wins over the first row");
  assert.equal(
    host.querySelector(".workspace-changes-row.is-selected .workspace-changes-row-name")
      ?.textContent,
    "b.ts",
  );
});

test("an unknown selectPath falls back to the first changed file", async () => {
  const diffed: string[] = [];
  (window as unknown as { jellybot: BridgeFixture }).jellybot = {
    platform: "win32",
    listWorkingTreeChanges: async () => ({
      isRepo: true,
      files: [row("src/a.ts"), row("src/deep/b.ts")],
    }),
    getWorkingTreePathDiff: async (_root: string, relativePath: string) => {
      diffed.push(relativePath);
      return {
        path: relativePath,
        binary: false,
        before: "a\n",
        after: "b\n",
        truncated: false,
      };
    },
    showItemInFolder: async () => true,
    closeWorkspaceChangesWindow: async () => ({ ok: true }),
  };

  const controller = new WorkspaceChangesController();
  const host = document.createElement("div");
  document.body.append(host);
  controller.mount(host);
  controller.setWorkspacePath("C:\\work\\repo", { selectPath: "gone/zzz.ts" });
  await tick();

  assert.deepEqual(diffed, ["src/a.ts"]);
});

test("the diff mode control is a combined Unified / Split segmented switch", () => {
  const view = new WorkspaceChangesView();
  const actions = view.root.querySelector<HTMLElement>(".workspace-changes-chrome-actions")!;
  const seg = actions.querySelector<HTMLElement>(".tp-seg")!;
  assert.ok(seg, "diff mode control uses the shared segmented container");
  assert.equal(seg.getAttribute("role"), "group");
  assert.equal(seg.getAttribute("aria-label"), "Diff layout");
  const buttons = Array.from(seg.querySelectorAll<HTMLButtonElement>(".tp-seg-btn"));
  assert.deepEqual(buttons.map((button) => button.textContent), ["Unified", "Split"]);
  assert.deepEqual(buttons.map((button) => button.dataset.mode), ["unified", "split"]);
  assert.ok(buttons.every((button) => !button.matches(".workspace-changes-toolbar-btn")));

  const [unified, split] = buttons as [HTMLButtonElement, HTMLButtonElement];
  assert.equal(split.getAttribute("aria-pressed"), "true");
  assert.ok(split.classList.contains("is-on"));
  assert.equal(unified.getAttribute("aria-pressed"), "false");
  assert.equal(unified.classList.contains("is-on"), false);
  assert.equal(unified.disabled, true, "no selected diff disables both segments");
  assert.equal(split.disabled, true);

  view.setCompareAvailable(true);
  assert.equal(unified.disabled, false);
  assert.equal(split.disabled, false);

  const changes: boolean[] = [];
  view.onCompareChange((isSplit) => changes.push(isSplit));
  unified.click();
  split.click();
  assert.deepEqual(changes, [false, true]);

  view.setCompareActive(false);
  assert.equal(unified.getAttribute("aria-pressed"), "true");
  assert.ok(unified.classList.contains("is-on"));
  assert.equal(split.getAttribute("aria-pressed"), "false");
  view.setCompareActive(true);
  assert.equal(split.getAttribute("aria-pressed"), "true");
  assert.ok(split.classList.contains("is-on"));
  assert.equal(unified.getAttribute("aria-pressed"), "false");
  view.setCompareAvailable(false);
  assert.equal(unified.disabled, true);
  assert.equal(split.disabled, true);
});

test("list rows show per-file + / - line counts beside the status mark", () => {
  const view = new WorkspaceChangesView();
  const modified: Row = { ...row("src/a.ts"), insertions: 12, deletions: 3 };
  const added: Row = { ...row("src/new.ts"), status: "added", insertions: 8, deletions: 0 };
  const binary: Row = {
    ...row("assets/logo.png"),
    status: "added",
    binary: true,
    insertions: 1,
    deletions: 0,
  };
  const renamed: Row = { ...row("src/b.ts"), status: "renamed", insertions: 0, deletions: 0 };
  view.setFiles([modified, added, binary, renamed], "src/a.ts");

  const rows = view.root.querySelectorAll<HTMLElement>(".workspace-changes-row");
  assert.equal(rows.length, 4);

  const modifiedStats = rows[0]!.querySelector<HTMLElement>(".workspace-changes-row-stats")!;
  assert.ok(modifiedStats, "text rows with changes show stats");
  assert.equal(modifiedStats.querySelector(".is-add")?.textContent, "+12");
  assert.equal(modifiedStats.querySelector(".is-del")?.textContent, "−3");
  const childNodes = Array.from(rows[0]!.children);
  assert.ok(
    childNodes.indexOf(modifiedStats) <
      childNodes.indexOf(rows[0]!.querySelector(".workspace-changes-status")!),
    "stats sit left of the status mark",
  );

  const addedStats = rows[1]!.querySelector<HTMLElement>(".workspace-changes-row-stats")!;
  assert.ok(addedStats);
  assert.equal(addedStats.querySelector(".is-add")?.textContent, "+8");
  assert.equal(addedStats.querySelector(".is-del"), null, "zero deletions are omitted");

  assert.equal(
    rows[2]!.querySelector(".workspace-changes-row-stats"),
    null,
    "binary rows omit line counts",
  );
  assert.equal(
    rows[3]!.querySelector(".workspace-changes-row-stats"),
    null,
    "zero/zero rows omit line counts",
  );

  view.setFiles([{ ...modified, insertions: 20, deletions: 1 }], "src/a.ts");
  const updated = view.root.querySelector<HTMLElement>(
    ".workspace-changes-row .workspace-changes-row-stats",
  )!;
  assert.equal(updated.querySelector(".is-add")?.textContent, "+20");
  assert.equal(updated.querySelector(".is-del")?.textContent, "−1");
});

test("the list/preview split uses the shared drag block", () => {
  const view = new WorkspaceChangesView();
  const handle = view.root.querySelector<HTMLElement>(".workspace-changes-resize");
  assert.ok(handle);
  assert.ok(handle.classList.contains("pane-resize-grip"));
  assert.equal(handle.getAttribute("role"), "separator");
  assert.equal(handle.getAttribute("aria-orientation"), "vertical");
  assert.equal(handle.getAttribute("tabindex"), "0");
});
