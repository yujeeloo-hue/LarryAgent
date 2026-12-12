import assert from "node:assert/strict";
import test from "node:test";
import { parseHTML } from "linkedom";

const dom = parseHTML("<!doctype html><body></body>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  HTMLButtonElement: dom.HTMLButtonElement,
  Element: dom.Element,
});

test("desktop Show more stays below the rows and appears only for workspaces with another page", async () => {
  const { WorkspaceSectionView } = await import("./WorkspaceSectionView.js");
  const view = new WorkspaceSectionView();
  const requested: string[] = [];
  view.onShowMoreSessions = async (workspaceId) => {
    requested.push(workspaceId);
    return undefined;
  };
  const workspaces = ["a", "b"].map((id) => ({ id, name: id, path: id, updatedAt: 0 }));
  const sessions = new Map([["a", [{ id: "session", title: "First", updatedAt: 1 }]]]);
  view.render({
    workspaces,
    sessionsByWorkspace: sessions,
    focusedWorkspaceId: null,
    focusedSessionId: null,
    unreadSessionIds: new Set(),
    collapsedWorkspaceIds: new Set(),
    sessionPageStatus: (id) => id === "a" ? "more" : undefined,
  });
  const [first, second] = view.root.querySelectorAll<HTMLButtonElement>(".workspace-session-more");
  assert.equal(first!.previousElementSibling?.classList.contains("workspace-sessions"), true);
  assert.equal(first!.textContent, "Show more");
  assert.equal(first!.childElementCount, 0);
  assert.equal(first!.hidden, false);
  assert.equal(second!.hidden, true);
  first!.click();
  assert.deepEqual(requested, ["a"]);
});
