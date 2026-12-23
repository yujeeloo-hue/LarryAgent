import assert from "node:assert/strict";
import test from "node:test";
import {
  isVisibleWorkspaceSession,
  paginateWorkspaceSessions,
  WorkspaceSessionPager,
  type WorkspaceSessionPageRequest,
} from "./workspaceSessionPages.js";

function rows(workspaceId: string, count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `${workspaceId}-${index}`,
    workspaceId,
    updatedAt: count - index,
  }));
}

test("only summarizes the first five sessions and sends the next ten for one workspace", () => {
  const sessions = [...rows("a", 23), ...rows("b", 5), ...rows("c", 2)];
  const seen: string[] = [];
  const summarize = (row: (typeof sessions)[number]) => {
    seen.push(row.id);
    return row;
  };
  const first = paginateWorkspaceSessions(sessions, {}, summarize);
  assert.deepEqual(first.pages.map((page) => [page.rows.length, page.hasMore]), [
    [5, true], [5, false], [2, false],
  ]);
  assert.equal(seen.length, 12);
  const shown = first.pages[0]!.rows.map((row) => row.id);
  const next = paginateWorkspaceSessions(sessions, { more: { workspaceId: "a", shown } }, summarize);
  assert.deepEqual(next.pages, [{ workspaceId: "a", rows: sessions.slice(5, 15), hasMore: true, appended: true }]);
  assert.equal(seen.length, 22);
  const final = paginateWorkspaceSessions(sessions, {
    more: { workspaceId: "a", shown: sessions.slice(0, 15).map((row) => row.id) },
  }, summarize);
  assert.deepEqual(final.pages, [{ workspaceId: "a", rows: sessions.slice(15, 23), hasMore: false, appended: true }]);
});

test("an older running task can influence device selection without loading its summary", () => {
  const sessions = rows("a", 20).map((row, index) => ({
    ...row,
    status: index === 15 ? "running" : "idle",
  }));
  const result = paginateWorkspaceSessions(sessions, {}, (row) => row);
  assert.equal(result.latestRunningAt, sessions[15]!.updatedAt);
  assert.equal(result.pages[0]!.rows.some((row) => row.status === "running"), false);
});

test("pagination resyncs if the leading sessions changed and a refresh keeps the new limit", async () => {
  const initial = rows("a", 21);
  let backing = [...initial, ...rows("b", 2)];
  const pager = new WorkspaceSessionPager<(typeof initial)[number]>();
  const load = async (request: WorkspaceSessionPageRequest) => paginateWorkspaceSessions(backing, request, (row) => row);
  await pager.refresh(load);
  backing = [{ id: "new", workspaceId: "a", updatedAt: 100 }, ...backing.filter((row) => row.id !== "a-3")];
  const more = pager.showMore("a", load);
  assert.equal(pager.status("a"), "loading");
  assert.equal(await pager.showMore("a", load), undefined);
  const refresh = pager.refresh(load);
  assert.equal(await more, "new");
  await refresh;
  assert.deepEqual(pager.rows, [...backing.slice(0, 15), ...backing.slice(21)]);
  assert.equal(pager.status("b"), undefined);
  await pager.showMore("a", load);
  assert.deepEqual(pager.rows, backing);
  assert.equal(pager.status("a"), undefined);
});

test("a failed page can be retried from the same position", async () => {
  const backing = rows("a", 7);
  const pager = new WorkspaceSessionPager<(typeof backing)[number]>();
  const load = async (request: WorkspaceSessionPageRequest) => paginateWorkspaceSessions(backing, request, (row) => row);
  await pager.refresh(load);
  await assert.rejects(pager.showMore("a", async () => { throw new Error("offline"); }), /offline/);
  assert.deepEqual(pager.rows, backing.slice(0, 5));
  assert.equal(pager.status("a"), "retry");
  assert.equal(await pager.showMore("a", load), "a-5");
  assert.deepEqual(pager.rows, backing);
  assert.equal(pager.status("a"), undefined);
});

test("isVisibleWorkspaceSession keeps ordinary, loop, and handed-over coco sessions while hiding coco-owned and internal sessions", () => {
  const handovers = new Set(["coco-handover", "chat-1", "internal-1"]);
  assert.equal(isVisibleWorkspaceSession({ id: "plain", workspaceId: "ws-1" }, handovers), true);
  assert.equal(isVisibleWorkspaceSession({ id: "app", workspaceId: "ws-1", source: "app" }, handovers), true);
  assert.equal(isVisibleWorkspaceSession({ id: "loop", workspaceId: "ws-1", source: "loop" }, handovers), true);
  assert.equal(isVisibleWorkspaceSession({ id: "coco-handover", workspaceId: "ws-1", source: "coco" }, handovers), true);
  assert.equal(isVisibleWorkspaceSession({ id: "coco-exec", workspaceId: "ws-1", source: "coco" }, handovers), false);
  assert.equal(isVisibleWorkspaceSession({ id: "chat-1", workspaceId: "ws-1", source: "coco_chat" }, handovers), false);
  assert.equal(isVisibleWorkspaceSession({ id: "internal-1", workspaceId: "ws-1", source: "coco_internal" }, handovers), false);
  assert.equal(isVisibleWorkspaceSession({ id: "home-task", workspaceId: "coco-home" }, handovers), false);
  assert.equal(isVisibleWorkspaceSession({ id: "mate-task", workspaceId: "coco-teammate:tm-1" }, handovers), false);
  assert.equal(isVisibleWorkspaceSession({ id: "archived", workspaceId: "ws-1", archived: true }, handovers), false);
  assert.equal(isVisibleWorkspaceSession({ id: "other-type", workspaceId: "ws-1", type: "imessage" }, handovers), false);
});
