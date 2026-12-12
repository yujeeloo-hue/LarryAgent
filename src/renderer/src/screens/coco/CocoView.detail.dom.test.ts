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
import type { CocoCommand, CocoSchedule, CocoSnapshot, CocoWork } from "../../../../coco/types.js";

const work = (over: Partial<CocoWork> = {}): CocoWork => ({
  id: "w1", goalId: "g1", title: "Weekly report", objective: "Write the report", workspaceId: "p1",
  status: "to_decide", priority: 50, dependsOn: [], steps: [], acceptance: [], deliverables: [],
  scheduleIds: [], revision: 1, repairs: 0, fullPermissions: true, providerId: "p",
  createdAt: 0, updatedAt: 0, summary: "", timeline: [], ...over,
});

const snapshot = (item: CocoWork): CocoSnapshot => ({
  state: "working",
  settings: { timezone: "Asia/Shanghai" } as CocoSnapshot["settings"],
  budget: { daily: 0, estimated: false },
  work: [item], schedules: [], messages: [], reports: [], verifications: [], attempts: [],
  workspaces: [{ id: "p1", name: "JellyBot" }], legacyRuns: [],
});

test("Prioritize greys out once the work already carries the user priority", () => {
  const acts: CocoCommand[] = [];
  const noop = (): void => {};
  const view = new CocoView({
    command: async () => {},
    act: command => acts.push(command),
    focusComposer: noop,
    deleteSchedule: noop,
    enable: async () => {},
    retry: noop,
    sessionSelect: noop,
    teammateSessionSelect: noop,
    reportsViewed: noop,
  });
  view.showEnabled();
  const prioritize = (): HTMLButtonElement => {
    const found = [...view.frame.querySelectorAll<HTMLButtonElement>(".coco-work-detail-actions .coco-button")]
      .find(node => (node.textContent ?? "").startsWith("Prioritiz"));
    assert.ok(found, "prioritize button renders");
    return found;
  };

  view.renderMain({ snapshot: snapshot(work()), scheduled: [], reportNew: false });
  view.openWork("w1");
  const open = prioritize();
  assert.equal(open.textContent, "Prioritize");
  assert.equal(open.disabled, false);
  open.click();
  assert.deepEqual(acts.at(-1), { type: "work", id: "w1", action: "priority", priority: 100 });

  view.renderMain({
    snapshot: snapshot(work({ priority: 100, prioritySource: "user" })),
    scheduled: [],
    reportNew: false,
  });
  const settled = prioritize();
  assert.equal(settled.textContent, "Prioritized");
  assert.equal(settled.disabled, true);
  assert.ok(settled.classList.contains("is-prioritized"));
  view.destroy();
});

test("In progress shows only running, recovering, verifying and queued work", () => {
  const noop = () => {};
  const view = new CocoView({
    command: async () => {},
    act: noop, focusComposer: noop, deleteSchedule: noop,
    enable: async () => {},
    retry: noop, sessionSelect: noop, teammateSessionSelect: noop, reportsViewed: noop,
  });
  const statuses: CocoWork["status"][] = ["draft", "queued", "executing", "recovering", "verifying", "waiting", "to_decide", "completed", "cancelled"];
  view.showEnabled();
  view.renderMain({
    snapshot: { ...snapshot(work()), work: statuses.map(status => work({ id: status, title: status, status })) },
    scheduled: [], reportNew: false,
  });

  view.frame.querySelector<HTMLButtonElement>('[data-page="work"]')!.click();
  assert.deepEqual([...view.frame.querySelectorAll(".coco-main .coco-work-row strong")].map(row => row.textContent),
    ["queued", "executing", "recovering", "verifying"]);
  view.frame.querySelector<HTMLButtonElement>('[data-page="overview"]')!.click();
  assert.ok([...view.frame.querySelectorAll(".coco-main .coco-work-row strong")].some(row => row.textContent === "waiting"));
  view.destroy();
});

test("Reports group saved records by CoCo's local day and keep the date when returning from work", context => {
  const now = Date.parse("2026-03-04T04:00:00Z");
  context.mock.method(Date, "now", () => now);
  const crossedMidnight = Date.parse("2026-02-28T16:15:00Z");
  const february = Date.parse("2026-02-28T14:00:00Z");
  const completed = work({
    id: "crossed-midnight", title: "Completed after midnight", status: "completed", revision: 2, updatedAt: now,
    timeline: [
      { at: february, text: "Previous revision", status: "completed", revision: 1 },
      { at: crossedMidnight, text: "Finished", status: "completed", revision: 2 },
    ],
  });
  const legacy = work({ id: "legacy", title: "Legacy task", status: "completed", updatedAt: now });
  const legacyWithoutVerification = work({ id: "legacy-update", title: "Legacy task without a verification", status: "completed", updatedAt: february });
  const report = { id: "daily", at: crossedMidnight + 1000, title: "Saved daily report", markdown: "## Verified\n\nThe downloads passed.", workIds: [completed.id] };
  const state: CocoSnapshot = {
    ...snapshot(completed),
    work: [completed, legacy, legacyWithoutVerification],
    reports: [report],
    verifications: [{ id: "legacy-verify", workId: legacy.id, revision: legacy.revision, at: february, passed: true, summary: "Done", checks: [] }],
  };
  const noop = () => {};
  const view = new CocoView({
    command: async () => {},
    act: noop, focusComposer: noop, deleteSchedule: noop,
    enable: async () => {},
    retry: noop, sessionSelect: noop, teammateSessionSelect: noop, reportsViewed: noop,
  });
  const render = (data: CocoSnapshot) => view.renderMain({ snapshot: data, scheduled: [], reportNew: false }, true);
  const click = (selector: string) => view.frame.querySelector<HTMLButtonElement>(selector)!.click();
  const selected = () => view.frame.querySelector<HTMLButtonElement>('.coco-calendar-day[aria-pressed="true"]')?.dataset.date;

  view.showEnabled();
  render(state);
  click('[data-page="reports"]');
  assert.equal(selected(), "2026-03-04");
  assert.equal(view.frame.querySelectorAll(".coco-calendar-day").length, 31);
  assert.equal(view.frame.querySelector('[data-date="2026-02-28"]'), null);
  assert.ok(view.frame.querySelector(".coco-calendar-empty"));
  view.frame.querySelector<HTMLElement>(".coco-calendar-details")!.scrollIntoView = noop;
  click('[data-date="2026-03-01"]');
  assert.equal(selected(), "2026-03-01");
  const daily = view.frame.querySelector<HTMLDetailsElement>('[data-report-id="daily"]')!;
  assert.match(daily.querySelector(".coco-report-body")!.textContent!, /The downloads passed/);
  daily.setAttribute("open", "");
  render({ ...state, state: "idle" });
  assert.equal(view.frame.querySelector('[data-report-id="daily"][open]'), daily);

  click('[data-completed-work="crossed-midnight"]');
  assert.equal(view.frame.querySelector(".coco-work-detail-head h1")?.textContent, completed.title);
  click(".coco-calendar-back");
  assert.equal(selected(), "2026-03-01");
  assert.equal(view.frame.querySelector('[data-report-id="daily"][open]'), daily);

  click('[aria-label="Previous month"]');
  assert.equal(selected(), "2026-02-28");
  assert.equal(view.frame.querySelectorAll(".coco-calendar-day").length, 28);
  assert.ok(view.frame.querySelector('[data-completed-work="legacy"]'));
  assert.ok(view.frame.querySelector('[data-completed-work="legacy-update"]'));
  assert.equal(view.frame.querySelector('[data-completed-work="crossed-midnight"]'), null);
  click('[aria-label="Next month"]');
  assert.equal(selected(), "2026-03-04");
  click('[aria-label="Next month"]');
  assert.equal(selected(), "2026-04-01");
  assert.ok(view.frame.querySelector(".coco-calendar-empty"));
  click('[data-page="work"]');
  click('[data-page="reports"]');
  assert.equal(selected(), "2026-03-04");

  const previousReport = { ...report, id: "february", at: february };
  render({ ...state, reports: [previousReport] });
  click('[data-page="overview"]');
  click(".coco-latest-report");
  assert.equal(selected(), "2026-02-28");
  assert.equal(view.frame.querySelector<HTMLDetailsElement>('[data-report-id="february"]')!.open, true);
  view.destroy();
});

test("scheduled tasks use one disclosure list and keep Run now and Delete in More", context => {
  const scheduledTask = (id: string, name: string): CocoSchedule => ({
    id, name, objective: `Objective for ${name}`, mode: "fixed", origin: "coco",
    scope: { all: false, workspaceIds: ["p1"], excludedWorkspaceIds: [] },
    cadence: { kind: "day", time: "09:00" }, enabled: true, confirmed: true, fullPermissions: true,
    providerId: "", acceptance: [], nextRunAt: 0, createdAt: 0,
  });
  const first = scheduledTask("report", "Project report"), second = scheduledTask("links", "Check links");
  const state = { ...snapshot(work()), schedules: [first, second], legacyRuns: [
    { id: "legacy", scheduleId: first.id, sessionId: null, status: "completed", startedAt: 1, endedAt: 2, error: null },
  ] };
  const toggled: string[] = [], deleted: string[] = [], commands: CocoCommand[] = [];
  const noop = (): void => {};
  const view = new CocoView({
    command: async () => {}, act: command => commands.push(command), focusComposer: noop,
    toggleSchedule: schedule => toggled.push(schedule.id), deleteSchedule: schedule => deleted.push(schedule.id),
    enable: async () => {}, retry: noop, sessionSelect: noop, teammateSessionSelect: noop, reportsViewed: noop,
  });
  document.body.append(view.frame);
  context.after(() => { view.destroy(); view.frame.remove(); });
  const render = (data: CocoSnapshot): void => view.renderMain({ snapshot: data, scheduled: [], reportNew: false }, true);
  const rows = () => [...view.frame.querySelectorAll<HTMLLIElement>(".coco-schedule-list > li")];
  const details = (index: number) => rows()[index]!.querySelector<HTMLElement>(".coco-schedule-row-details")!;
  const expand = (index: number) => rows()[index]!.querySelector<HTMLButtonElement>(".coco-schedule-row-expand")!;
  const actions = (index: number) => [...rows()[index]!.querySelectorAll<HTMLButtonElement>(".coco-schedule-row-actions button")];
  const action = (index: number, label: string) => actions(index).find(node => node.textContent === label)!;
  const more = (index: number) => actions(index).find(node => node.getAttribute("aria-haspopup") === "menu")!;
  const menu = () => document.body.querySelector<HTMLElement>('.coco-schedule-action-menu[role="menu"]');
  const menuItems = () => [...menu()!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];

  view.showEnabled();
  render(state);
  view.frame.querySelector<HTMLButtonElement>('[data-page="schedules"]')!.click();
  assert.equal(view.frame.querySelectorAll(".coco-schedule-list").length, 1);
  assert.equal(rows().length, 2);
  assert.equal(details(0).hidden, true);
  assert.equal(details(1).hidden, true);
  assert.match(rows()[0]!.querySelector("small")!.textContent!, /09:00/);

  expand(0).click();
  assert.equal(expand(0).getAttribute("aria-expanded"), "true");
  assert.match(details(0).textContent!, /Objective for Project report.*Scope: JellyBot/);
  assert.doesNotMatch(view.frame.textContent!, /Created by CoCo to follow a goal|Historical Loops runs/);
  rows()[1]!.querySelector<HTMLElement>(".coco-schedule-row-summary")!.click();
  assert.equal(details(0).hidden, true);
  assert.equal(details(1).hidden, false);

  const toggle = rows()[0]!.querySelector<HTMLInputElement>('[role="switch"]')!;
  toggle.checked = false;
  toggle.dispatchEvent(new dom.window.Event("change"));
  assert.deepEqual(toggled, [first.id]);
  assert.equal(toggle.checked, true);
  assert.deepEqual(actions(0).map(node => node.textContent), ["Edit", ""]);
  const firstMore = more(0), secondMore = more(1);
  assert.ok(firstMore.querySelector("svg"));
  assert.equal(firstMore.getAttribute("aria-label"), "More actions for Project report");
  assert.equal(firstMore.getAttribute("aria-expanded"), "false");
  firstMore.click();
  assert.equal(firstMore.getAttribute("aria-expanded"), "true");
  assert.deepEqual(menuItems().map(node => node.textContent), ["Run now", "Delete"]);
  secondMore.click();
  assert.equal(firstMore.getAttribute("aria-expanded"), "false");
  assert.equal(secondMore.getAttribute("aria-expanded"), "true");
  const escape = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
  Object.assign(escape, { key: "Escape" });
  document.dispatchEvent(escape);
  assert.equal(menu(), null);
  assert.equal(secondMore.getAttribute("aria-expanded"), "false");
  firstMore.click();
  menuItems()[0]!.click();
  assert.equal(menu(), null);
  assert.deepEqual(commands, [{ type: "schedule", action: "run", id: first.id }]);
  secondMore.click();
  menuItems()[1]!.click();
  assert.equal(menu(), null);
  assert.deepEqual(deleted, [second.id]);

  secondMore.click();
  render({ ...state, schedules: [{ ...first, enabled: false }, second], runningScheduleIds: [second.id] });
  assert.equal(menu(), null);
  assert.equal(rows()[0]!.querySelector<HTMLInputElement>('[role="switch"]')!.checked, false);
  more(1).click();
  assert.equal(menuItems()[0]!.textContent, "Running…");
  assert.equal(menuItems()[0]!.disabled, true);
  assert.equal(details(1).hidden, false);
  expand(1).click();
  assert.equal(details(1).hidden, true);
  action(0, "Edit").click();
  assert.equal(menu(), null);
  assert.equal(view.frame.querySelector<HTMLInputElement>('.coco-schedule-editor input[type="text"]')!.value, first.name);
});
