import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import test from "node:test";
import { parseHTML } from "linkedom";
import type { AgentReadRange } from "./agentFlash.js";
import type { AgentWriteFilePlan } from "../screens/conversation/cards/toolInvocationHelpers.js";

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, { document: dom.document, window: dom.window, Node: dom.Node, HTMLElement: dom.HTMLElement });
const modules = Module as unknown as { _load: (...args: any[]) => any; _extensions: Record<string, (...args: any[]) => void> };
modules._extensions[".css"] = () => {};
modules._extensions[".svg"] = (module: { exports: string }, file: string) => { module.exports = readFileSync(file, "utf8"); };
modules._extensions[".png"] = (module: { exports: string }) => { module.exports = "data:image/png;base64,"; };
const originalLoad = modules._load;
modules._load = function (request: string, parent: { filename: string }, ...rest: unknown[]) {
  if (request.includes("?worker&inline")) return class WorkerStub {};
  if (request === "monaco-editor/languages/definitions/cpp/cpp.js") return { language: { tokenizer: {} } };
  if (request.endsWith(".svg?raw")) return readFileSync(Module.createRequire(parent.filename).resolve(request.slice(0, -4)), "utf8");
  return originalLoad.call(this, request, parent, ...rest);
};
let Controller: typeof import("./DevModeController.js")["DevModeController"];
test.before(async () => { ({ DevModeController: Controller } = await import("./DevModeController.js")); });

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function harness(
  debugGates = new Map<string, Promise<void>>(),
  treeGates = new Map<string, Promise<void>>(),
  tabGates = new Map<string, Promise<void>>(),
) {
  const loaded: string[] = [], restored: string[] = [], panel: string[] = [], terminal: string[] = [], debugRestored: string[] = [];
  const controller = Object.create(Controller.prototype);
  Object.assign(controller, {
    wsApplyGen: 0, requestedWorkspacePath: "/a", workspacePath: "/a", editorWorkspacePath: "/a", watchedPath: null,
    debug: {
      setWorkspace: (path: string) => debugGates.get(path) ?? Promise.resolve(),
      restoreWorkspaceState: () => debugRestored.push(controller.editorWorkspacePath),
    },
    terminal: { setWorkspace: (path: string) => terminal.push(path) },
    panel: { setWorkspace: (path: string) => panel.push(path), ensureWorkspace: (path: string) => panel.push(path) },
    editorArea: {
      setUnrealWorkspace: () => Promise.resolve(),
      switchWorkspaceTabs: async (path: string) => {
        restored.push(path);
        await tabGates.get(path);
        return true;
      },
    },
    outline: { setWorkspace: async (path: string) => { loaded.push(path); await treeGates.get(path); } },
    liveCoding: { setWorkspace() {}, refresh() {}, setChoice() {}, dispose() {} },
  });
  const apply = (path: string) => (controller as { applyWorkspace: (path: string) => Promise<void> }).applyWorkspace(path);
  return { apply, loaded, restored, panel, terminal, debugRestored };
}

test("restores debug source after the current project's editor tabs are ready", async () => {
  const bTabs = deferred();
  const h = harness(new Map(), new Map(), new Map([["/b", bTabs.promise]]));
  const first = h.apply("/b");
  await tick();
  assert.deepEqual(h.restored, ["/b"]);
  assert.deepEqual(h.debugRestored, []);
  await h.apply("/b");
  assert.deepEqual(h.debugRestored, []);
  await h.apply("/a");
  bTabs.resolve();
  await first;
  assert.deepEqual(h.debugRestored, ["/a"]);
});

test("a superseded workspace switch cannot restore the old tree after debug setup", async () => {
  const slow = deferred();
  const h = harness(new Map([["/b", slow.promise]]));
  const old = h.apply("/b");
  await h.apply("/c");
  slow.resolve(); await old;
  assert.deepEqual(h.loaded, ["/c"]);
  assert.deepEqual(h.restored, ["/c"]);
  assert.deepEqual(h.terminal, ["/c"]);
});

test("a task switch in the same loading workspace preserves its pending tab restoration", async () => {
  const slow = deferred();
  const h = harness(new Map(), new Map([["/b", slow.promise]]));
  const first = h.apply("/b"); await tick();
  await h.apply("/b");
  slow.resolve(); await first;
  assert.deepEqual(h.loaded, ["/b"]);
  assert.deepEqual(h.restored, ["/b"]);
  assert.equal(h.panel.at(-1), "/b");
});

test("a late directory scan cannot reset the new workspace's panel or editor tabs", async () => {
  const slow = deferred();
  const h = harness(new Map(), new Map([["/b", slow.promise]]));
  const old = h.apply("/b"); await tick();
  await h.apply("/c");
  slow.resolve(); await old;
  assert.deepEqual(h.loaded, ["/b", "/c"]);
  assert.deepEqual(h.restored, ["/c"]);
  assert.equal(h.panel.at(-1), "/c");
});

test("leaving Dev Mode drops an in-flight workspace apply before it restarts watchers", async () => {
  const slow = deferred();
  const watched: Array<string | null> = [];
  const loaded: string[] = [];
  const restored: string[] = [];
  const panel: string[] = [];
  const controller = Object.create(Controller.prototype);
  const noop = () => {};
  Object.assign(controller, {
    destroyed: false,
    wsApplyGen: 0,
    requestedWorkspacePath: undefined,
    workspacePath: null,
    watchedPath: "/old",
    debugSourcePaths: new Map(),
    unregisterEditorContext: null,
    keydown: () => {},
    unwatchFsEvents: null,
    unwatchVcsChanges: null,
    chat: null,
    newTask: null,
    navigation: { destroy: noop },
    quickOpen: { destroy: noop },
    commandPalette: { destroy: noop },
    find: { destroy: noop },
    contextPill: { destroy: noop },
    statusPill: { destroy: noop },
    usages: { destroy: noop },
    docOutline: { destroy: noop },
    debugConsole: { destroy: noop },
    debug: { setWorkspace: () => slow.promise, destroy: noop },
    terminal: { setWorkspace: (path: string) => panel.push(`term:${path}`), destroy: noop },
    panel: {
      setWorkspace: (path: string) => panel.push(`panel:${path}`),
      ensureWorkspace: (path: string) => panel.push(`ensure:${path}`),
      destroy: noop,
    },
    editorArea: {
      setUnrealWorkspace: () => Promise.resolve(),
      switchWorkspaceTabs: async () => { restored.push("tabs"); },
      destroy: noop,
    },
    outline: { setWorkspace: async () => { loaded.push("outline"); }, destroy: noop },
    liveCoding: { setWorkspace() {}, refresh() {}, setChoice() {}, dispose() {} },
    view: { root: { remove: noop }, setChatDragging: noop },
    syncWatch(path: string | null) {
      watched.push(path);
      this.watchedPath = path;
    },
  });
  const apply = (controller as { applyWorkspace: (path: string) => Promise<void> }).applyWorkspace.bind(controller);
  const pending = apply("/repo");
  await tick();
  (controller as { destroy: () => void }).destroy();
  slow.resolve();
  await pending;
  await apply("/repo");
  assert.deepEqual(watched, [null]);
  assert.deepEqual(loaded, []);
  assert.deepEqual(restored, []);
  assert.deepEqual(panel, []);
});

test("switching straight back to the current workspace cancels an unstarted foreign scan", async () => {
  const slow = deferred();
  const h = harness(new Map([["/b", slow.promise]]));
  const old = h.apply("/b");
  await h.apply("/a"); slow.resolve(); await old;
  assert.deepEqual(h.loaded, []);
  assert.deepEqual(h.restored, []);
  assert.equal(h.panel.at(-1), "/a");
});

test("turning follow off discards queued file opens and flashes across reads, writes and patches", async () => {
  const gate = deferred();
  const actions: string[] = [];
  const controller = Object.assign(Object.create(Controller.prototype), {
    agentFollow: true,
    agentFollowGeneration: 0,
    agentOpenChain: Promise.resolve(),
    wsApplyGen: 0,
    workspacePath: "/repo",
    view: { setAgentFollow() {} },
    editorArea: {
      async openAgentFile(path: string, isCurrent: () => boolean) {
        if (path === "/repo/slow.txt") await gate.promise;
        if (isCurrent()) actions.push(`open ${path}`);
      },
      flashLineRanges: (path: string, ranges: Array<{ kind: string }>) => actions.push(`${ranges[0]?.kind} ${path}`),
      pulseTab: (path: string) => actions.push(`pulse ${path}`),
    },
  }) as {
    agentOpenChain: Promise<void>;
    setAgentFollow(enabled: boolean): void;
    openAgentReadFile(path: string, range: AgentReadRange): void;
    openAgentWrittenFiles(files: AgentWriteFilePlan[]): void;
  };
  const write: AgentWriteFilePlan = { path: "write.txt", ranges: [] };
  const patch: AgentWriteFilePlan = { path: "patch.txt", ranges: [{ start: 3, end: 3, kind: "add" }] };
  controller.openAgentReadFile("slow.txt", { start: 1, end: 1 });
  controller.openAgentWrittenFiles([write, patch]);
  const stale = controller.agentOpenChain;
  await tick();
  controller.setAgentFollow(false);
  controller.openAgentReadFile("skipped.txt", { start: 1, end: 1 });
  controller.openAgentWrittenFiles([write, patch]);
  controller.setAgentFollow(true);
  await controller.agentOpenChain;
  assert.deepEqual(actions, []);

  controller.openAgentReadFile("read.txt", { start: 2, end: 4 });
  controller.openAgentWrittenFiles([write, patch]);
  await controller.agentOpenChain;
  gate.resolve();
  await stale;
  assert.deepEqual(actions, [
    "open /repo/read.txt", "read /repo/read.txt",
    "open /repo/write.txt", "write /repo/write.txt", "pulse /repo/write.txt",
    "open /repo/patch.txt", "add /repo/patch.txt",
  ]);
});
