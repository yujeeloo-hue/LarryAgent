import assert from "node:assert/strict";
import { test } from "node:test";
import { ArchivedProjectsController } from "./ArchivedProjectsController.js";
import type {
  ArchivedProjectItem,
  ArchivedProjectsView,
} from "./ArchivedProjectsView.js";

function makeFakeView() {
  const rendered: Array<readonly ArchivedProjectItem[]> = [];
  const view = {
    root: {} as HTMLElement,
    render(items: readonly ArchivedProjectItem[]) {
      rendered.push(items);
    },
    onBackClick() {},
    onUnarchiveClick() {},
    onDeleteClick() {},
    onSessionUnarchiveClick() {},
    onSessionDeleteClick() {},
  } as unknown as ArchivedProjectsView;
  return { view, rendered };
}

function sampleItem(title: string): ArchivedProjectItem {
  return {
    id: "w1",
    name: "Workspace",
    path: "/tmp/w1",
    archivedAt: 100,
    hasActiveSessions: false,
    sessions: [{ id: "s1", title, updatedAt: 200, archivedAt: 100 }],
  };
}

test("defers DOM rebuild while hidden and skips unchanged updates when visible", () => {
  const { view, rendered } = makeFakeView();
  const controller = new ArchivedProjectsController(view);
  assert.equal(rendered.length, 1);

  controller.setItems([sampleItem("One")]);
  controller.setItems([sampleItem("One")]);
  controller.setItems([sampleItem("Two")]);
  assert.equal(rendered.length, 1);

  controller.setVisible(true);
  assert.equal(rendered.length, 2);
  assert.equal(rendered[1]?.[0]?.sessions[0]?.title, "Two");

  controller.setItems([sampleItem("Two")]);
  assert.equal(rendered.length, 2);

  controller.setItems([sampleItem("Three")]);
  assert.equal(rendered.length, 3);
  assert.equal(rendered[2]?.[0]?.sessions[0]?.title, "Three");

  controller.setVisible(false);
  controller.setVisible(true);
  assert.equal(rendered.length, 3);
});
