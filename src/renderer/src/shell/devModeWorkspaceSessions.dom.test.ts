import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import test from "node:test";
import { parseHTML } from "linkedom";
import type { SessionListItem } from "../navigation/types.js";
import {
  DevModeWorkspaceSessionStore,
  selectDevModeDeleteSuccessor,
} from "./devModeWorkspaceSessions.js";

const extensions = (
  Module as unknown as {
    _extensions: Record<string, (...args: any[]) => void>;
  }
)._extensions;
extensions[".css"] = () => {};
extensions[".svg"] = (module: { exports: string }, filename: string) => {
  module.exports = `data:image/svg+xml,${encodeURIComponent(readFileSync(filename, "utf8"))}`;
};

const dom = parseHTML("<!doctype html><html><body></body></html>");
const storage = new Map<string, string>();
let focused: HTMLElement | null = null;
Object.defineProperty(dom.document, "activeElement", { get: () => focused });
dom.HTMLElement.prototype.focus = function () {
  focused = this;
};
dom.HTMLElement.prototype.getBoundingClientRect = () => ({
  x: 8,
  y: 32,
  left: 8,
  top: 32,
  right: 296,
  bottom: 66,
  width: 288,
  height: 34,
  toJSON: () => ({}),
});
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  Node: dom.Node,
  Element: dom.Element,
  HTMLElement: dom.HTMLElement,
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  },
});

let Navigation: typeof import("../devmode/DevModeNavigationController.js")["DevModeNavigationController"];
test.before(async () => {
  ({ DevModeNavigationController: Navigation } = await import(
    "../devmode/DevModeNavigationController.js"
  ));
});

test.beforeEach(() => {
  document.body.replaceChildren();
  storage.clear();
  focused = null;
});

function session(
  id: string,
  updatedAt: number,
  extra?: Partial<SessionListItem>,
): SessionListItem {
  return {
    id,
    title: id,
    updatedAt,
    workspaceId: "ws-1",
    type: "agent",
    archived: false,
    ...extra,
  };
}

test("Dev Mode top-right task dropdown hides CoCo-owned, chat, and internal sessions after loading workspace sessions", async () => {
  const store = new DevModeWorkspaceSessionStore();
  let handoverIds = new Set<string>(["coco-handover-1"]);
  const fallbackRows: SessionListItem[] = [
    session("user-1", 500),
    session("coco-exec-stale", 490, { source: "coco" }),
  ];
  const backendRows: SessionListItem[] = [
    session("user-1", 500),
    session("coco-exec-1", 450, { source: "coco" }),
    session("coco-handover-1", 400, { source: "coco" }),
    session("loop-1", 350, { source: "loop" }),
    session("coco-chat-1", 300, { source: "coco_chat" }),
    session("coco-internal-1", 250, { source: "coco_internal" }),
    session("user-2", 200, { source: "app" }),
  ];

  const chatPane = document.createElement("div");
  const chatTitleButton = document.createElement("button");
  chatPane.append(chatTitleButton);
  document.body.append(chatPane);

  const nav = new Navigation(
    { chatPane, chatTitleButton },
    {
      getWorkspaces: () => [{ id: "ws-1", name: "JellyBot", path: "E:/JellyBot" }],
      getWorkspaceSessions: (wsId) =>
        store.getVisibleSessions(wsId, fallbackRows, handoverIds).map((s) => ({
          id: s.id,
          title: s.title,
          ...(s.status ? { status: s.status } : {}),
          updatedAt: s.updatedAt,
        })),
      loadWorkspaceSessions: async (wsId) => {
        store.setWorkspaceSessions(wsId, backendRows);
      },
      onWorkspaceSelected() {},
      onCreateWorkspace() {},
      onOpenSession() {},
      onNewTask() {},
    },
  );
  try {
    nav.setContext("E:/JellyBot", "user-1");
    const menuSessionIds = () =>
      [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"][data-session-id]')]
        .map((row) => row.dataset.sessionId);

    // Clicking opens with fallback rows, then loads all workspace sessions asynchronously.
    chatTitleButton.click();
    assert.deepEqual(menuSessionIds(), ["user-1"]);

    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(menuSessionIds(), ["user-1", "coco-handover-1", "loop-1", "user-2"]);

    // Live updates from CoCo-owned / internal / chat sessions must never appear in the menu.
    store.applySessionUpdated(session("coco-exec-live", 600, { source: "coco" }));
    store.applySessionUpdated(session("coco-internal-live", 610, { source: "coco_internal" }));
    store.applySessionUpdated(session("coco-chat-live", 620, { source: "coco_chat" }));
    nav.refresh();
    assert.deepEqual(menuSessionIds(), ["user-1", "coco-handover-1", "loop-1", "user-2"]);

    // A live user session update does appear; releasing handover hides non-handover coco sessions.
    store.applySessionUpdated(session("user-3", 650, { source: "app" }));
    handoverIds = new Set();
    nav.refresh();
    assert.deepEqual(menuSessionIds(), ["user-3", "user-1", "loop-1", "user-2"]);
  } finally {
    nav.destroy();
  }
});

test("Dev Mode workspace switch task selection never picks a CoCo-owned session", () => {
  const store = new DevModeWorkspaceSessionStore();
  store.setWorkspaceSessions("ws-coco-only", [
    session("coco-exec-1", 500, { workspaceId: "ws-coco-only", source: "coco" }),
    session("coco-exec-2", 400, { workspaceId: "ws-coco-only", source: "coco" }),
  ]);
  const chatPane = document.createElement("div");
  const chatTitleButton = document.createElement("button");
  chatPane.append(chatTitleButton);
  const nav = new Navigation(
    { chatPane, chatTitleButton },
    {
      getWorkspaces: () => [{ id: "ws-coco-only", name: "AutoOnly", path: "E:/AutoOnly" }],
      getWorkspaceSessions: (wsId) => store.getVisibleSessions(wsId, [], new Set()),
      onWorkspaceSelected() {},
      onCreateWorkspace() {},
      onOpenSession() {},
      onNewTask() {},
    },
  );
  try {
    assert.equal(nav.taskForWorkspace("ws-coco-only"), null);
  } finally {
    nav.destroy();
  }
});

test("selectDevModeDeleteSuccessor skips CoCo-owned sessions and falls back to undefined when none remain", () => {
  const mixed: SessionListItem[] = [
    session("user-1", 300),
    session("coco-exec-1", 250, { source: "coco" }),
    session("coco-handover-1", 220, { source: "coco" }),
    session("user-2", 200),
  ];
  assert.equal(selectDevModeDeleteSuccessor(mixed, "user-1", new Set()), "user-2");
  assert.equal(
    selectDevModeDeleteSuccessor(mixed, "user-1", new Set(["coco-handover-1"])),
    "coco-handover-1",
  );
  assert.equal(
    selectDevModeDeleteSuccessor(
      [session("user-only", 300), session("coco-exec-only", 250, { source: "coco" })],
      "user-only",
      new Set(),
    ),
    undefined,
  );
});
