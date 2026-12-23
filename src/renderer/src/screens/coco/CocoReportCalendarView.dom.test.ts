import assert from "node:assert/strict";
import fs from "node:fs";
import Module from "node:module";
import path from "node:path";
import test from "node:test";
import { parseHTML } from "linkedom";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  HTMLButtonElement: dom.HTMLButtonElement,
  SVGElement: dom.SVGElement,
  Element: dom.Element,
  Node: dom.Node,
});

const { CocoReportCalendarView } = require("./CocoReportCalendarView.js") as typeof import("./CocoReportCalendarView.js");
import type { CocoSnapshot, CocoWork } from "../../../../coco/types.js";

const makeWork = (over: Partial<CocoWork> = {}): CocoWork => ({
  id: "w1",
  goalId: "g1",
  title: "Ship report refresh",
  objective: "Refine Work reports calendar spacing",
  workspaceId: "p1",
  status: "completed",
  priority: 50,
  dependsOn: [],
  steps: [],
  acceptance: [],
  deliverables: [],
  scheduleIds: [],
  revision: 1,
  repairs: 0,
  fullPermissions: true,
  providerId: "p",
  createdAt: 0,
  updatedAt: Date.parse("2026-12-09T09:20:00Z"),
  summary: "",
  timeline: [{ at: Date.parse("2026-12-09T09:20:00Z"), text: "Done", status: "completed", revision: 1 }],
  ...over,
});

const makeSnapshot = (over: Partial<CocoSnapshot> = {}): CocoSnapshot => ({
  state: "idle",
  settings: { timezone: "Asia/Shanghai" } as CocoSnapshot["settings"],
  budget: { daily: 0, estimated: false },
  work: [makeWork()],
  schedules: [],
  messages: [],
  reports: [{
    id: "r1",
    at: Date.parse("2026-12-09T10:30:00Z"),
    title: "Daily work report",
    markdown: "Summary line",
    workIds: ["w1"],
  }],
  verifications: [],
  attempts: [],
  workspaces: [{ id: "p1", name: "Larry Agent" }],
  legacyRuns: [],
  ...over,
});

test("Work reports calendar renders weekend header markers, dot indicators, concise empty copy, and outline icons", context => {
  context.mock.method(Date, "now", () => Date.parse("2026-12-10T04:00:00Z"));
  const opened: string[] = [];
  const view = new CocoReportCalendarView(id => opened.push(id), () => {});
  view.reset("Asia/Shanghai");
  view.update(makeSnapshot());

  const headers = [...view.root.querySelectorAll("thead th")];
  assert.equal(headers.length, 7);
  assert.deepEqual(headers.map(cell => cell.classList.contains("is-weekend")), [false, false, false, false, false, true, true]);

  const activeDay = view.root.querySelector<HTMLButtonElement>('[data-date="2026-12-09"]')!;
  assert.ok(activeDay.classList.contains("has-activity"));
  assert.equal(activeDay.querySelectorAll(".coco-calendar-dot.is-report").length, 1);
  assert.equal(activeDay.querySelectorAll(".coco-calendar-dot.is-completed").length, 1);
  assert.match(activeDay.getAttribute("aria-label") ?? "", /1 report/);
  assert.match(activeDay.getAttribute("aria-label") ?? "", /1 completed task/);

  const idleDay = view.root.querySelector<HTMLButtonElement>('[data-date="2026-12-10"]')!;
  assert.equal(idleDay.classList.contains("has-activity"), false);
  assert.equal(view.root.querySelector(".coco-calendar-records") === null, true);
  assert.equal(view.root.querySelector(".coco-calendar-empty")?.textContent, "No records");
  assert.equal(view.root.querySelector(".coco-calendar-summary") === null, true);

  activeDay.click();
  assert.equal(view.root.querySelector(".coco-calendar-summary")?.textContent, "1 report · 1 done");
  assert.equal(view.root.querySelectorAll(".coco-calendar-record-item").length, 2);
  assert.equal(view.root.querySelectorAll(".coco-calendar-record-icon.is-report linearGradient").length, 2);
  assert.equal(view.root.querySelectorAll(".coco-calendar-record-icon.is-completed linearGradient").length, 2);
  assert.equal(view.root.querySelectorAll(".coco-calendar-chevron").length, 2);
  assert.equal(view.root.querySelectorAll("svg[data-functional-icon]").length, 0);

  view.root.querySelector<HTMLButtonElement>('[data-completed-work="w1"]')!.click();
  assert.deepEqual(opened, ["w1"]);
});

test("Work reports calendar handles timezone grouping, month stepping, and open report preservation", context => {
  const now = Date.parse("2026-03-04T04:00:00Z");
  context.mock.method(Date, "now", () => now);
  const crossedMidnight = Date.parse("2026-02-28T16:15:00Z");
  const february = Date.parse("2026-02-28T14:00:00Z");
  const snap = makeSnapshot({
    work: [
      makeWork({
        id: "mar-work",
        updatedAt: now,
        timeline: [{ at: crossedMidnight, text: "Done", status: "completed", revision: 1 }],
      }),
      makeWork({ id: "feb-work", updatedAt: february, timeline: [] }),
    ],
    reports: [
      { id: "r-mar", at: crossedMidnight + 1000, title: "March report", markdown: "Details", workIds: ["mar-work"] },
      { id: "r-feb", at: february, title: "Feb report", markdown: "Older", workIds: ["feb-work"] },
    ],
  });
  const view = new CocoReportCalendarView(() => {}, () => {});
  const selected = () => view.root.querySelector<HTMLButtonElement>('.coco-calendar-day[aria-pressed="true"]')?.dataset.date;
  view.reset("Asia/Shanghai");
  view.update(snap);
  assert.equal(selected(), "2026-03-04");
  view.root.querySelector<HTMLElement>(".coco-calendar-details")!.scrollIntoView = () => {};
  view.root.querySelector<HTMLButtonElement>('[data-date="2026-03-01"]')!.click();
  assert.equal(selected(), "2026-03-01");
  const detail = view.root.querySelector<HTMLDetailsElement>('[data-report-id="r-mar"]')!;
  detail.setAttribute("open", "");
  view.update({ ...snap, state: "working" });
  assert.equal(view.root.querySelector('[data-report-id="r-mar"][open]') === detail, true);

  view.root.querySelector<HTMLButtonElement>('[aria-label="Previous month"]')!.click();
  assert.equal(selected(), "2026-02-28");
  assert.equal(view.root.querySelector('[data-completed-work="feb-work"]') !== null, true);

  view.reset("Asia/Shanghai", snap.reports[1]);
  view.update(snap);
  assert.equal(selected(), "2026-02-28");
  assert.equal(view.root.querySelector<HTMLDetailsElement>('[data-report-id="r-feb"]')?.open, true);
});

test("Work reports stylesheet enforces Larry Agent tokens, weekend header colors, and chevron hover nudge", () => {
  const css = fs.readFileSync(path.join(__dirname, "coco-report-calendar.css"), "utf8");
  assert.match(css, /--coco-cal-stroke:\s*var\(--border\)/);
  assert.match(css, /\.coco-calendar\.coco-section\s*\{[\s\S]*border:\s*1px solid var\(--coco-cal-stroke\)[\s\S]*border-radius:\s*10px/);
  assert.match(css, /\.coco-calendar-records\.coco-section\s*\{[\s\S]*border:\s*1px solid var\(--coco-cal-stroke\)[\s\S]*border-radius:\s*10px/);
  assert.match(css, /:root\[data-theme="light"\]\s+\.coco-report-calendar[\s\S]*--coco-cal-surface:\s*#ffffff/);
  assert.match(css, /--coco-cal-weekend-fg:\s*#eb983b/);
  assert.match(css, /--coco-cal-report-dot:\s*#ff6284/);
  assert.match(css, /:root\[data-theme="light"\]\s+\.coco-report-calendar[\s\S]*--coco-cal-weekend-fg:\s*#c05621/);
  assert.match(css, /:root\[data-theme="light"\]\s+\.coco-report-calendar[\s\S]*--coco-cal-report-dot:\s*#e0357a/);
  assert.match(css, /\.coco-calendar-table th\.is-weekend\s*\{[\s\S]*color:\s*var\(--coco-cal-weekend-fg\)/);
  assert.match(css, /@media \(hover: hover\)[\s\S]*\.coco-calendar-record\.coco-work-row:hover \.coco-calendar-chevron[\s\S]*coco-calendar-chevron-nudge/);
  assert.match(css, /\.coco-calendar-report\[open\] > summary\.coco-calendar-record:hover \.coco-calendar-chevron[\s\S]*animation:\s*none/);
  assert.match(css, /@keyframes coco-calendar-chevron-nudge[\s\S]*translateX\(3px\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.coco-calendar-chevron[\s\S]*animation:\s*none/);
});
