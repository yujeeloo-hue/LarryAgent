import assert from "node:assert/strict";
import test from "node:test";
import type {
  SessionListItem,
  WorkspaceListItem,
} from "../navigation/types.js";
import type { WorkspaceSectionRenderState } from "./WorkspaceSectionView.js";
import { WorkspaceSectionController } from "./WorkspaceSectionController.js";

class StubView {
  renderStates: WorkspaceSectionRenderState[] = [];

  onSessionSelect(): void {}
  onSessionArchiveClick(): void {}
  onSessionDeleteClick(): void {}
  onSessionCocoHandover(): void {}
  onSessionCocoTakeBack(): void {}
  onCreateWorkspaceClick(): void {}
  onArchivedProjectsClick(): void {}
  onSearchClick(): void {}
  onNewSessionClick(): void {}
  onRenameWorkspaceClick(): void {}
  onArchiveWorkspaceClick(): void {}
  onDeleteWorkspaceClick(): void {}
  onWorkspaceToggle(): void {}
  setArchivedCount(): void {}
  render(state: WorkspaceSectionRenderState): void {
    this.renderStates.push(state);
  }
}

const workspace: WorkspaceListItem = {
  id: "w1",
  name: "JellyBot",
  path: "/tmp/JellyBot",
  updatedAt: 1,
};

function session(
  id: string,
  updatedAt: number,
  extra?: Partial<SessionListItem>,
): SessionListItem {
  return { id, title: id, updatedAt, workspaceId: "w1", ...extra };
}

function visibleIds(view: StubView): string[] {
  const state = view.renderStates.at(-1);
  assert.ok(state);
  return (state.sessionsByWorkspace.get("w1") ?? []).map((s) => s.id);
}

test("ordinary, loop, and handed-over coco sessions stay in the PROJECTS tree while coco-owned sessions are hidden", () => {
  const view = new StubView();
  const controller = new WorkspaceSectionController(view as never);
  controller.setCocoHandoverSessionIds(new Set(["coco-handover"]));
  controller.setState({
    workspaces: [workspace],
    sessions: [
      session("app-1", 30),
      session("loop-1", 20, { source: "loop" }),
      session("coco-handover", 15, { source: "coco" }),
      session("coco-owned", 12, { source: "coco" }),
      session("app-2", 10),
    ],
    focusedWorkspaceId: "w1",
    focusedSessionId: null,
  });
  assert.deepEqual(visibleIds(view), ["app-1", "loop-1", "coco-handover", "app-2"]);

  controller.setState({
    workspaces: [workspace],
    sessions: [
      session("loop-1", 21, { source: "loop" }),
      session("coco-handover", 16, { source: "coco" }),
      session("coco-owned", 14, { source: "coco" }),
      session("app-1", 11),
    ],
    focusedWorkspaceId: "w1",
    focusedSessionId: null,
  });
  assert.deepEqual(visibleIds(view), ["loop-1", "coco-handover", "app-1"]);
});

test("archived sessions still never appear in the PROJECTS tree", () => {
  const view = new StubView();
  const controller = new WorkspaceSectionController(view as never);
  controller.setState({
    workspaces: [workspace],
    sessions: [
      session("live-1", 30),
      session("arch-1", 25, { archived: true }),
      session("loop-arch-1", 20, { archived: true, source: "coco" }),
    ],
    focusedWorkspaceId: "w1",
    focusedSessionId: null,
  });
  assert.deepEqual(visibleIds(view), ["live-1"]);
});

test("non-handover coco sessions and coco-home sessions are excluded from the PROJECTS tree", () => {
  const view = new StubView();
  const controller = new WorkspaceSectionController(view as never);
  controller.setCocoHandoverSessionIds(new Set(["handover-1"]));
  controller.setState({
    workspaces: [workspace],
    sessions: [
      session("user-1", 30),
      session("teammate-exec-1", 25, { source: "coco" }),
      session("coco-self-1", 22, { source: "coco" }),
      session("global-1", 20, { source: "coco", workspaceId: "coco-home" }),
      session("handover-1", 15, { source: "coco" }),
    ],
    focusedWorkspaceId: "w1",
    focusedSessionId: null,
  });
  assert.deepEqual(visibleIds(view), ["user-1", "handover-1"]);
});
