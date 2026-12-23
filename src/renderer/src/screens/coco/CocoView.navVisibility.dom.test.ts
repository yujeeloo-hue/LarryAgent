import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";
import { parseHTML } from "linkedom";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
(Module as unknown as { _extensions: Record<string, (module: { exports: unknown }) => void> })._extensions[".svg"] = module => {
  module.exports = "";
};
const originalLoad = Module._load;
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request.includes("?raw")) return "";
  if (request.includes("?url")) return request.slice(0, request.indexOf("?url"));
  if (/\.(svg|png|webp|css)(\?.*)?$/.test(request)) return "";
  return originalLoad.call(this, request, parent, isMain);
};

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  HTMLButtonElement: dom.HTMLButtonElement,
  HTMLInputElement: dom.HTMLInputElement,
  SVGElement: dom.SVGElement,
  Element: dom.Element,
  Node: dom.Node,
  Event: dom.window.Event,
  MutationObserver: dom.window.MutationObserver,
  ResizeObserver: class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  },
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  requestAnimationFrame: () => 1,
  cancelAnimationFrame: () => {},
});

const { CocoView } = require("./CocoView.js") as typeof import("./CocoView.js");
import type { CocoSnapshot, CocoWork } from "../../../../coco/types.js";

const work = (over: Partial<CocoWork> = {}): CocoWork => ({
  id: "w1", goalId: "g1", title: "Weekly report", objective: "Write the report", workspaceId: "p1",
  status: "to_decide", priority: 50, dependsOn: [], steps: [], acceptance: [], deliverables: [],
  scheduleIds: [], revision: 1, repairs: 0, fullPermissions: true, providerId: "p",
  createdAt: 0, updatedAt: 0, summary: "", timeline: [], ...over,
});

const snapshot = (items: CocoWork[]): CocoSnapshot => ({
  state: "working",
  settings: { timezone: "Asia/Shanghai" } as CocoSnapshot["settings"],
  budget: { daily: 0, estimated: false },
  work: items, schedules: [], messages: [], reports: [], verifications: [], attempts: [],
  workspaces: [{ id: "p1", name: "JellyBot" }], legacyRuns: [],
});

const mount = (): InstanceType<typeof CocoView> => {
  const noop = (): void => {};
  const view = new CocoView({
    command: async () => {},
    act: noop,
    focusComposer: noop,
    deleteSchedule: noop,
    enable: async () => {},
    retry: noop,
    sessionSelect: noop,
    teammateSessionSelect: noop,
    reportsViewed: noop,
  });
  view.showEnabled();
  return view;
};

const slotFor = (view: InstanceType<typeof CocoView>, page: string): HTMLElement => {
  const item = view.frame.querySelector<HTMLElement>(`[data-page="${page}"]`);
  assert.ok(item, `${page} nav item exists`);
  const slot = item.closest<HTMLElement>(".coco-nav-slot");
  assert.ok(slot, `${page} nav item is wrapped in a slot`);
  return slot;
};
const hidden = (view: InstanceType<typeof CocoView>, page: string): boolean => slotFor(view, page).classList.contains("is-hidden");
const render = (view: InstanceType<typeof CocoView>, items: CocoWork[]): void => {
  view.renderMain({ snapshot: snapshot(items), scheduled: [], reportNew: false }, true);
};
const pageLabel = (view: InstanceType<typeof CocoView>): string =>
  view.frame.querySelector(".coco-main")?.getAttribute("aria-label") ?? "";
const screenTitle = (view: InstanceType<typeof CocoView>): string =>
  view.frame.querySelector(".coco-screen-header .screen-title")?.textContent ?? "";
const activePage = (view: InstanceType<typeof CocoView>): string | undefined =>
  view.frame.querySelector<HTMLElement>(".coco-nav-item.active")?.dataset.page;

test("the sidebar keeps work entries first and holds Team on its own", () => {
  const view = mount();
  render(view, []);
  const nav = view.frame.querySelector<HTMLElement>(".coco-nav")!;
  const order = [...nav.children]
    .map(node => node.classList.contains("coco-group-label")
      ? `#${node.textContent ?? ""}`
      : node.matches("[data-page]") ? (node as HTMLElement).dataset.page : node.querySelector<HTMLElement>("[data-page]")?.dataset.page)
    .filter(Boolean);
  assert.deepEqual(order, ["#Work", "overview", "work", "attention", "schedules", "reports", "#Team", "teammates", "network"]);
});

test("empty In progress and To decide entries hide without leaving gaps", () => {
  const view = mount();
  render(view, []);
  assert.equal(view.frame.querySelectorAll(".coco-nav-item").length, 7, "every entry keeps its node");
  assert.equal(hidden(view, "work"), true);
  assert.equal(hidden(view, "attention"), true);
  assert.equal(view.frame.querySelector('[data-page="overview"]')!.closest(".coco-nav-slot"), null, "ungated entries are not wrapped");
  for (const page of ["work", "attention"]) {
    const slot = slotFor(view, page);
    assert.equal(slot.inert, true, `${page} slot is inert`);
    assert.equal(slot.getAttribute("aria-hidden"), "true");
    assert.equal(slot.classList.contains("is-snap"), false, `${page} slot has no leftover snap class`);
  }
  assert.equal(view.frame.querySelector(".coco-nav-badge"), null);
});

test("running work reveals In progress but leaves To decide hidden", () => {
  const view = mount();
  render(view, [work({ id: "w1", status: "executing" })]);
  assert.equal(hidden(view, "work"), false);
  assert.equal(slotFor(view, "work").inert, false);
  assert.equal(slotFor(view, "work").getAttribute("aria-hidden"), null);
  assert.equal(hidden(view, "attention"), true);
});

test("queued work counts as In progress content", () => {
  const view = mount();
  render(view, [work({ id: "w1", status: "queued" })]);
  assert.equal(hidden(view, "work"), false);
  assert.equal(hidden(view, "attention"), true);
});

test("draft-only work keeps In progress hidden", () => {
  const view = mount();
  render(view, [work({ id: "w1", status: "draft" })]);
  assert.equal(hidden(view, "work"), true);
  assert.equal(hidden(view, "attention"), true);
});

test("a pending decision reveals To decide with its badge", () => {
  const view = mount();
  render(view, [work({ id: "w1", status: "to_decide" })]);
  assert.equal(hidden(view, "attention"), false);
  assert.equal(hidden(view, "work"), true);
  assert.equal(view.frame.querySelector<HTMLElement>('[data-page="attention"] .coco-nav-badge')?.dataset.count, "1");
});

test("emptying the open page falls back to Overview", () => {
  const view = mount();
  render(view, [work({ id: "w1", status: "to_decide" })]);
  assert.equal(screenTitle(view), "CoCo");
  assert.equal(view.frame.querySelector(".coco-main-head"), null);
  view.frame.querySelector<HTMLButtonElement>('[data-page="attention"]')!.click();
  assert.equal(pageLabel(view), "To decide");
  assert.equal(activePage(view), "attention");

  render(view, []);
  assert.equal(hidden(view, "attention"), true);
  assert.equal(screenTitle(view), "CoCo");
  assert.equal(pageLabel(view), "Overview");
  assert.equal(activePage(view), "overview");
});

test("a revealed entry only snaps on the first render", () => {
  const view = mount();
  render(view, [work({ id: "w1", status: "executing" })]);
  const slot = slotFor(view, "work");
  assert.equal(slot.classList.contains("is-snap"), false);
  render(view, [work({ id: "w1", status: "executing" }), work({ id: "w2", status: "verifying" })]);
  assert.equal(slot.classList.contains("is-hidden"), false);
  assert.equal(slot.classList.contains("is-snap"), false);
});

test("Overview keeps a live token list for executing teammates only", () => {
  const view = mount();
  const assignee = (memberId: string) => ({ memberId, memberName: memberId, assignedAt: 0, dutyVersion: 1, reason: "" });
  const active = work({ status: "executing", assignee: assignee("Nori"), sessionId: "session" });
  const waiting = work({ id: "w2", status: "to_decide", assignee: assignee("Otto") });
  const captain = work({ id: "w3", status: "executing", assignee: assignee("coco") });
  const state = {
    ...snapshot([active, waiting, captain]),
    teammates: ["Nori", "Otto", "coco"].map(id => ({
      id, name: id, duty: "", dutyVersion: 1, enabled: true, createdAt: 0, updatedAt: 0,
    })),
    busyTeammateIds: ["Nori", "Otto", "coco"],
    attempts: [{ id: "a", workId: active.id, revision: 1, startedAt: 20, sessionId: "session", status: "running" as const }],
  };
  const renderState = () => view.renderMain({ snapshot: state, scheduled: [], reportNew: false });
  renderState();
  const section = view.frame.querySelector<HTMLElement>(".coco-teammate-activity")!;
  assert.equal(section.previousElementSibling?.className, "coco-runtime working");
  assert.equal(section.hidden, false);
  assert.deepEqual([...section.querySelectorAll(".coco-teammate-activity-name")].map(node => node.textContent), ["Nori"]);

  const totals = { requests: 1, totalTokens: 1260, promptTokens: 1200, completionTokens: 60, cachedTokens: 0, cacheWriteTokens: 0, costUsd: null, estimated: false };
  const update = (updatedAt: number, active: boolean) => view.setTeammateUsage({
    updatedAt, global: totals,
    sessions: [{
      sessionId: "session", updatedAt, totals, turn: totals, total: totals, lastRequest: totals, children: [],
      live: { active, tokensPerSecond: 26.5, charactersPerSecond: 80, windowMs: 3000, estimated: true, updatedAt },
    }],
  });
  const row = section.querySelector("tbody tr")!;
  const speed = row.querySelector(".coco-teammate-activity-rate")!;
  update(19, true);
  assert.equal(speed.textContent, "Awaiting usage");
  update(30, true);
  assert.equal(speed.textContent, "≈26.5");
  assert.equal(row.lastElementChild?.textContent, "1,260");
  update(31, false);
  assert.equal(speed.textContent, "No output");
  assert.equal(section.querySelector("tbody tr"), row, "usage updates preserve the row");
  assert.equal(row.lastElementChild?.textContent, "1,260");

  state.parkedWorkIds = [active.id];
  renderState();
  assert.equal(section.hidden, true);
  view.destroy();
});
