import assert from "node:assert/strict";
import test from "node:test";
import { parseHTML } from "linkedom";

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
});

import {
  clearKeyedChildren,
  reconcileKeyedChildren,
} from "./reconcileKeyedChildren.js";

type Row = { id: string; label: string };

test("reconcileKeyedChildren preserves DOM identity on updates, insertions, removals, and reorders", () => {
  const list = document.createElement("div");
  const createdIds: string[] = [];
  const updatedIds: string[] = [];
  const removedIds: string[] = [];

  const sync = (items: Row[]) =>
    reconcileKeyedChildren(list, items, {
      key: (item) => item.id,
      signature: (item) => item.label,
      create: (item) => {
        createdIds.push(item.id);
        const el = document.createElement("button");
        el.dataset.id = item.id;
        el.textContent = item.label;
        return el;
      },
      update: (el, item) => {
        updatedIds.push(item.id);
        el.textContent = item.label;
      },
      onRemove: (_el, key) => {
        removedIds.push(key);
      },
    });

  // Initial render
  const r1 = sync([
    { id: "a", label: "Alpha" },
    { id: "b", label: "Beta" },
    { id: "c", label: "Gamma" },
  ]);
  assert.deepEqual(r1, { created: 3, updated: 0, skipped: 0, removed: 0, moved: 0 });
  const elA = list.children[0]!;
  const elB = list.children[1]!;
  const elC = list.children[2]!;

  // Patch only one item — unchanged items skip update and keep exact node identity
  const r2 = sync([
    { id: "a", label: "Alpha" },
    { id: "b", label: "Beta 2" },
    { id: "c", label: "Gamma" },
  ]);
  assert.deepEqual(r2, { created: 0, updated: 1, skipped: 2, removed: 0, moved: 0 });
  assert.equal(list.children[0], elA);
  assert.equal(list.children[1], elB);
  assert.equal(list.children[2], elC);
  assert.equal(elB.textContent, "Beta 2");
  assert.deepEqual(updatedIds, ["b"]);

  // Remove middle item and prepend a new item without moving remaining untouched nodes unnecessarily
  const r3 = sync([
    { id: "z", label: "Zeta" },
    { id: "a", label: "Alpha" },
    { id: "c", label: "Gamma" },
  ]);
  assert.deepEqual(r3, { created: 1, updated: 0, skipped: 2, removed: 1, moved: 0 });
  assert.deepEqual(removedIds, ["b"]);
  assert.deepEqual(
    Array.from(list.children).map((c) => (c as HTMLElement).dataset.id),
    ["z", "a", "c"],
  );
  assert.equal(list.children[1], elA);
  assert.equal(list.children[2], elC);

  // Reorder existing items
  const r4 = sync([
    { id: "c", label: "Gamma" },
    { id: "z", label: "Zeta" },
    { id: "a", label: "Alpha" },
  ]);
  assert.equal(r4.created, 0);
  assert.equal(r4.removed, 0);
  assert.ok(r4.moved >= 1);
  assert.deepEqual(
    Array.from(list.children).map((c) => (c as HTMLElement).dataset.id),
    ["c", "z", "a"],
  );
  assert.equal(list.children[0], elC);
  assert.equal(list.children[2], elA);
});

test("reconcileKeyedChildren handles empty state reuse, untracked skeletons, duplicate keys, and clearKeyedChildren", () => {
  const list = document.createElement("div");
  const skeleton = document.createElement("p");
  skeleton.textContent = "Loading…";
  list.append(skeleton);

  let emptyCreations = 0;
  const removed: string[] = [];

  const sync = (items: Row[], emptyMsg = "Empty") =>
    reconcileKeyedChildren(list, items, {
      key: (item) => item.id,
      create: (item) => {
        const el = document.createElement("span");
        el.textContent = item.label;
        return el;
      },
      onRemove: (_el, k) => removed.push(k),
      empty: {
        key: emptyMsg,
        create: () => {
          emptyCreations += 1;
          const p = document.createElement("p");
          p.textContent = emptyMsg;
          return p;
        },
      },
    });

  // Transition from skeleton to empty state
  sync([], "No rows");
  assert.equal(list.children.length, 1);
  assert.equal(list.children[0]!.textContent, "No rows");
  assert.equal(emptyCreations, 1);

  // Calling again with same empty key reuses the empty node
  const emptyNode = list.children[0]!;
  sync([], "No rows");
  assert.equal(list.children[0], emptyNode);
  assert.equal(emptyCreations, 1);

  // Different empty key updates the empty node
  sync([], "No matches");
  assert.equal(list.children[0]!.textContent, "No matches");
  assert.equal(emptyCreations, 2);

  // Duplicate keys defensively render both items without dropping
  sync([
    { id: "dup", label: "First" },
    { id: "dup", label: "Second" },
  ]);
  assert.equal(list.children.length, 2);
  assert.equal(list.children[0]!.textContent, "First");
  assert.equal(list.children[1]!.textContent, "Second");

  // Clear disposes all tracked rows
  clearKeyedChildren(list, (_el, k) => removed.push(k));
  assert.equal(list.children.length, 0);
  assert.equal(removed.length, 2);
});
