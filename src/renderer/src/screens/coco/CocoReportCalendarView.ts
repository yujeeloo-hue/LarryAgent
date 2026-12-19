import { cocoDayKey } from "../../../../coco/budgetManager.js";
import type { CocoReport, CocoSnapshot } from "../../../../coco/types.js";
import { getUiLanguage, t } from "../../../../i18n/t.js";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  createLucideIcon,
  type IconNode,
} from "../../ui/originalIcons.js";
import { reconcileKeyedChildren } from "../../ui/reconcileKeyedChildren.js";
import { renderMarkdownText } from "../conversation/renderMarkdownText.js";
import { button, el } from "./dom.js";
import "./coco-report-calendar.css";

type CompletedWork = { id: string; title: string; at: number };
type DayRecords = { reports: CocoReport[]; completed: CompletedWork[] };
const emptyDay: DayRecords = { reports: [], completed: [] };
// Model calendar dates at UTC midnight after resolving the date in CoCo's timezone.
const fromDateKey = (date: string) => new Date(`${date}T00:00:00Z`);
const calendarDate = (at: number, timezone: string) => fromDateKey(cocoDayKey(at, timezone));
const dateKey = (date: Date) => date.toISOString().slice(0, 10);
const monthKey = (date: Date) => dateKey(date).slice(0, 7);
const monthStart = (date: Date, offset = 0) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1));
const mondayIndex = (date: Date) => (date.getUTCDay() + 6) % 7;
const outlineIcon = (icon: IconNode, size: number, className?: string): SVGElement => {
  const node = createLucideIcon(icon, { size, strokeWidth: 1.65 });
  if (className) node.classList.add(className);
  return node;
};

let colorIconSeq = 0;

// Matches CoCo's diagonal-depth optical-balance icon style (assets/coco/reports.svg).
function colorRecordIcon(kind: "report" | "completed"): SVGElement {
  const id = `coco-cal-${kind}-${++colorIconSeq}`;
  const template = document.createElement("template");
  const isReport = kind === "report";
  const stops = isReport
    ? [`#ff9871`, `#ff577e`, `#ef328f`, `#fb577b`, `#d82491`]
    : [`#6be695`, `#2cc96f`, `#159c5b`, `#22ba67`, `#0f8049`];
  const cutout = isReport
    ? `<rect x="2.294" y="2" width="19.412" height="20" rx="2.8" fill="white" /><rect x="7.3" y="8" width="9.4" height="2.6" rx="1.3" fill="black" /><rect x="7.3" y="13.2" width="7.4" height="2.6" rx="1.3" fill="black" />`
    : `<circle cx="12" cy="12" r="10" fill="white" /><g fill="black" transform="translate(3.1 3) scale(0.74)"><rect x="3.6" y="10.6" width="9.871" height="2.8" rx="1.4" transform="rotate(45 5 12)" /><rect x="8.6" y="15.6" width="16.254" height="2.8" rx="1.4" transform="rotate(-48.013 10 17)" /></g>`;
  template.innerHTML =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" class="coco-calendar-record-icon is-${kind}">` +
    `<defs>` +
    `<linearGradient id="${id}-b" x2="1" y2="1"><stop stop-color="${stops[0]}" /><stop offset=".52" stop-color="${stops[1]}" /><stop offset="1" stop-color="${stops[2]}" /></linearGradient>` +
    `<linearGradient id="${id}-d" x2="1" y2="1"><stop stop-color="${stops[3]}" /><stop offset="1" stop-color="${stops[4]}" /></linearGradient>` +
    `<mask id="${id}-m" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">${cutout}</mask>` +
    `</defs>` +
    `<g mask="url(#${id}-m)"><rect width="24" height="24" fill="url(#${id}-b)" /><path d="M0 15.2 24 7.8V24H0Z" fill="url(#${id}-d)" opacity=".58" /></g>` +
    `</svg>`;
  return template.content.firstElementChild as SVGElement;
}

function daySummaryText(records: DayRecords): string {
  const parts: string[] = [];
  if (records.reports.length) {
    const count = records.reports.length;
    parts.push(t(count === 1 ? "{count} report" : "{count} reports", { count }));
  }
  if (records.completed.length) {
    parts.push(t("{count} done", { count: records.completed.length }));
  }
  return parts.join(" · ");
}

function legendItem(variant: string, label: string): HTMLElement {
  const item = el("span");
  item.append(el("i", `coco-calendar-dot ${variant}`), document.createTextNode(label));
  return item;
}

function indexRecords(snapshot: CocoSnapshot): Map<string, DayRecords> {
  const { timezone } = snapshot.settings;
  const days = new Map<string, DayRecords>();
  const recordsFor = (at: number) => {
    const date = cocoDayKey(at, timezone);
    let records = days.get(date);
    if (!records) { records = { reports: [], completed: [] }; days.set(date, records); }
    return records;
  };
  const completed = snapshot.work.filter(work => work.status === "completed");
  const revisions = new Map(completed.map(work => [work.id, work.revision]));
  const verifiedAt = new Map<string, number>();
  for (const verification of snapshot.verifications) {
    if (verification.passed && verification.revision === revisions.get(verification.workId) && verification.at > (verifiedAt.get(verification.workId) ?? -Infinity)) {
      verifiedAt.set(verification.workId, verification.at);
    }
  }
  for (const work of completed) {
    const completion = work.timeline.filter(entry => entry.status === "completed" && (entry.revision === undefined || entry.revision === work.revision)).at(-1);
    const at = completion?.at ?? verifiedAt.get(work.id) ?? work.updatedAt;
    recordsFor(at).completed.push({ id: work.id, title: work.title, at });
  }
  for (const report of snapshot.reports) recordsFor(report.at).reports.push(report);
  for (const records of days.values()) {
    records.reports.sort((a, b) => b.at - a.at);
    records.completed.sort((a, b) => b.at - a.at);
  }
  return days;
}

export class CocoReportCalendarView {
  readonly root = el("div", "coco-report-calendar");
  private readonly monthHeading = el("h2", "coco-calendar-month");
  private readonly grid = el("tbody");
  private readonly dayPanel = el("section", "coco-calendar-details");
  private readonly dateHeading = el("h2", "coco-calendar-date-heading");
  private readonly dayButtons = new Map<string, HTMLButtonElement>();
  private readonly locale = getUiLanguage() === "zh" ? "zh-CN" : "en-US";
  private readonly monthFormat = new Intl.DateTimeFormat(this.locale, { year: "numeric", month: "long", timeZone: "UTC" });
  private readonly dateFormat = new Intl.DateTimeFormat(this.locale, { month: "long", day: "numeric", timeZone: "UTC" });
  private readonly fullDateFormat = new Intl.DateTimeFormat(this.locale, { dateStyle: "full", timeZone: "UTC" });
  private readonly weekFormat = new Intl.DateTimeFormat(this.locale, { weekday: "short", timeZone: "UTC" });
  private timeFormat: Intl.DateTimeFormat | undefined;
  private timezone = "";
  private today: Date | undefined;
  private selected: Date | undefined;
  private byDay = new Map<string, DayRecords>();
  private renderedMonth = "";
  private renderedDay = "";
  private reportToOpen: string | undefined;

  constructor(private openWork: (id: string) => void, private layoutChanged: () => void) {
    const calendar = el("section", "coco-section coco-calendar");
    const toolbar = el("header", "coco-calendar-toolbar");
    this.monthHeading.id = "coco-calendar-month";
    this.monthHeading.setAttribute("aria-live", "polite");
    const todayButton = button(t("Today"), () => {
      if (!this.timezone) return;
      this.today = calendarDate(Date.now(), this.timezone);
      this.selectDay(this.today);
    });
    const navigation = el("div", "coco-calendar-nav");
    for (const [label, icon, offset] of [[t("Previous month"), ChevronLeft, -1], [t("Next month"), ChevronRight, 1]] as const) {
      const control = button("", () => { if (this.selected) this.showMonth(monthStart(this.selected, offset)); });
      control.setAttribute("aria-label", label);
      control.title = label;
      control.append(outlineIcon(icon, 14));
      navigation.append(control);
    }
    const actions = el("div", "coco-calendar-actions");
    actions.append(todayButton, navigation);
    toolbar.append(this.monthHeading, actions);

    const table = el("table", "coco-calendar-table");
    table.setAttribute("aria-labelledby", this.monthHeading.id);
    const head = el("thead"), week = el("tr");
    // January 1, 2024 was a Monday.
    for (let index = 0; index < 7; index++) {
      const cell = el("th", index >= 5 ? "is-weekend" : "", this.weekFormat.format(Date.UTC(2024, 0, index + 1)));
      cell.scope = "col";
      week.append(cell);
    }
    head.append(week);
    table.append(head, this.grid);

    const legend = el("div", "coco-calendar-legend");
    legend.setAttribute("aria-hidden", "true");
    legend.append(legendItem("is-report", t("Report")), legendItem("is-completed", t("Completed")));

    calendar.append(toolbar, table, legend);
    this.dayPanel.id = "coco-calendar-details";
    this.dateHeading.id = "coco-calendar-date";
    this.dayPanel.setAttribute("aria-labelledby", this.dateHeading.id);
    this.root.append(calendar, this.dayPanel);
  }

  reset(timezone: string, report?: CocoReport): void {
    this.selected = calendarDate(report?.at ?? Date.now(), timezone);
    this.reportToOpen = report?.id;
  }

  update(snapshot: CocoSnapshot): void {
    const { timezone } = snapshot.settings;
    if (this.timezone !== timezone) {
      this.timezone = timezone;
      this.timeFormat = new Intl.DateTimeFormat(this.locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: timezone });
    }
    this.today = calendarDate(Date.now(), timezone);
    this.byDay = indexRecords(snapshot);
    this.selectDay(this.selected ?? this.today);
    if (this.reportToOpen) {
      const report = [...this.dayPanel.querySelectorAll<HTMLDetailsElement>("[data-report-id]")]
        .find(detail => detail.dataset.reportId === this.reportToOpen);
      if (report) report.open = true;
      this.reportToOpen = undefined;
    }
  }

  focusWork(id: string): void {
    [...this.dayPanel.querySelectorAll<HTMLButtonElement>("[data-completed-work]")]
      .find(row => row.dataset.completedWork === id)?.focus({ preventScroll: true });
  }

  revealDay(): void {
    this.dayPanel.scrollIntoView({ block: "nearest" });
  }

  private showMonth(month: Date): void {
    if (this.today && monthKey(month) === monthKey(this.today)) { this.selectDay(this.today); return; }
    const prefix = monthKey(month);
    const latest = [...this.byDay.keys()].filter(day => day.startsWith(prefix)).sort().at(-1);
    this.selectDay(latest ? fromDateKey(latest) : month);
  }

  private selectDay(date: Date): void {
    this.selected = date;
    this.renderMonth(monthStart(date));
    const selectedKey = dateKey(date);
    for (const [dayKey, day] of this.dayButtons) {
      setPressed(day, dayKey === selectedKey);
    }
    this.renderDay(date, this.byDay.get(selectedKey) ?? emptyDay);
  }

  private renderMonth(month: Date): void {
    const offset = mondayIndex(month);
    const days = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0)).getUTCDate();
    const dates = Array.from({ length: days }, (_, index) => new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth(), index + 1)));
    const today = this.today ? dateKey(this.today) : "";
    const counts = dates.map(date => {
      const records = this.byDay.get(dateKey(date)) ?? emptyDay;
      return [records.reports.length, records.completed.length];
    });
    const key = JSON.stringify([monthKey(month), today, counts]);
    if (key === this.renderedMonth) return;
    this.renderedMonth = key;

    const activeDate = this.grid.contains(document.activeElement) ? (document.activeElement as HTMLButtonElement).dataset.date : undefined;
    const title = this.monthFormat.format(month);
    if (this.monthHeading.textContent !== title) this.monthHeading.textContent = title;
    this.dayButtons.clear();
    const weekCount = Math.ceil((offset + days) / 7);
    const weeks = Array.from({ length: weekCount }, (_, weekIndex) => ({
      weekIndex,
      cells: Array.from({ length: 7 }, (_, col) => dates[weekIndex * 7 + col - offset]),
    }));
    const buildWeekRow = (week: { weekIndex: number; cells: Array<Date | undefined> }): HTMLTableRowElement => {
      const row = el("tr");
      for (const date of week.cells) {
        const cell = el("td");
        if (date) cell.append(this.dayButton(date, today));
        else cell.className = "coco-calendar-blank";
        row.append(cell);
      }
      return row;
    };
    reconcileKeyedChildren(this.grid, weeks, {
      key: (week) => `${monthKey(month)}-w${week.weekIndex}`,
      create: (week) => buildWeekRow(week),
      update: (row, week) => {
        const fresh = buildWeekRow(week);
        row.replaceChildren(...Array.from(fresh.childNodes));
      },
    });
    if (activeDate) this.dayButtons.get(activeDate)?.focus({ preventScroll: true });
    this.layoutChanged();
  }

  private dayButton(date: Date, today: string): HTMLButtonElement {
    const key = dateKey(date);
    const records = this.byDay.get(key) ?? emptyDay;
    const hasActivity = records.reports.length > 0 || records.completed.length > 0;
    const day = el("button", `coco-calendar-day${hasActivity ? " has-activity" : ""}`);
    day.type = "button";
    day.dataset.date = key;
    day.setAttribute("aria-controls", this.dayPanel.id);
    if (key === today) day.setAttribute("aria-current", "date");
    day.append(el("span", "coco-calendar-number", String(date.getUTCDate())));
    const markers = el("span", "coco-calendar-markers");
    markers.setAttribute("aria-hidden", "true");
    const labels = [this.fullDateFormat.format(date)];
    if (records.reports.length) {
      const count = records.reports.length;
      markers.append(el("i", "coco-calendar-dot is-report"));
      labels.push(t(count === 1 ? "{count} report" : "{count} reports", { count }));
    }
    if (records.completed.length) {
      const count = records.completed.length;
      markers.append(el("i", "coco-calendar-dot is-completed"));
      labels.push(t(count === 1 ? "{count} completed task" : "{count} completed tasks", { count }));
    }
    day.append(markers);
    day.setAttribute("aria-label", labels.join(", "));
    day.onclick = () => {
      this.selectDay(date);
      if (this.root.clientWidth < 440) this.revealDay();
    };
    day.onkeydown = event => {
      const shifts: Partial<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
      const shift = shifts[event.key];
      if (shift === undefined) return;
      event.preventDefault();
      const target = new Date(date);
      target.setUTCDate(date.getUTCDate() + shift);
      if (!this.dayButtons.has(dateKey(target))) return;
      this.selectDay(target);
      this.dayButtons.get(dateKey(target))?.focus();
    };
    this.dayButtons.set(key, day);
    return day;
  }

  private time(at: number): HTMLTimeElement {
    const time = el("time", "coco-calendar-record-time", this.timeFormat?.format(at));
    time.dateTime = new Date(at).toISOString();
    return time;
  }

  private renderDay(date: Date, records: DayRecords): void {
    const day = dateKey(date);
    const key = JSON.stringify([day, this.timezone, records]);
    if (key === this.renderedDay) return;
    const sameDay = this.dayPanel.dataset.date === day;
    this.dayPanel.dataset.date = day;
    this.renderedDay = key;
    const openReports = sameDay ? new Set([...this.dayPanel.querySelectorAll<HTMLDetailsElement>("[data-report-id][open]")].map(detail => detail.dataset.reportId)) : new Set();
    const active = sameDay ? document.activeElement?.closest<HTMLElement>("[data-report-id], [data-completed-work]") : undefined;
    const focusExport = document.activeElement?.classList.contains("coco-report-export");
    const detailsHead = el("header", "coco-calendar-details-head");
    this.dateHeading.replaceChildren(document.createTextNode(this.dateFormat.format(date)), el("span", "coco-muted", this.weekFormat.format(date)));
    detailsHead.append(this.dateHeading);
    const summaryText = daySummaryText(records);
    if (summaryText) detailsHead.append(el("span", "coco-calendar-summary", summaryText));

    const list = el("ul", "coco-calendar-record-list");
    let focus: HTMLElement | undefined;
    for (const report of records.reports) {
      const detail = el("details", "coco-calendar-report");
      detail.dataset.reportId = report.id;
      detail.open = openReports.has(report.id);
      const summary = el("summary", "coco-calendar-record coco-work-row");
      summary.append(colorRecordIcon("report"), el("strong", "", report.title), this.time(report.at), outlineIcon(ChevronRight, 14, "coco-calendar-chevron"));
      const download = button(t("Export Markdown"), () => {
        const url = URL.createObjectURL(new Blob([report.markdown], { type: "text/markdown" }));
        const link = el("a"); link.href = url; link.download = `coco-report-${report.at}.md`; link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      });
      download.classList.add("coco-report-export");
      download.prepend(outlineIcon(Download, 13));
      const body = el("div", "coco-prose coco-report-body");
      renderMarkdownText(report.markdown, body);
      const content = el("div", "coco-calendar-report-content"), actions = el("div", "coco-calendar-report-actions");
      actions.append(download);
      content.append(body, actions);
      detail.append(summary, content);
      const item = el("li", "coco-calendar-record-item");
      item.append(detail);
      list.append(item);
      if (active?.dataset.reportId === report.id) focus = focusExport ? download : summary;
    }
    for (const { id, title, at } of records.completed) {
      const row = el("button", "coco-calendar-record coco-work-row is-completed");
      row.type = "button";
      row.dataset.completedWork = id;
      row.onclick = () => this.openWork(id);
      row.append(colorRecordIcon("completed"), el("strong", "", title), this.time(at), outlineIcon(ChevronRight, 14, "coco-calendar-chevron"));
      const item = el("li", "coco-calendar-record-item");
      item.append(row);
      list.append(item);
      if (active?.dataset.completedWork === id) focus = row;
    }
    if (list.childElementCount) {
      const card = el("div", "coco-section coco-calendar-records");
      card.append(list);
      this.dayPanel.replaceChildren(detailsHead, card);
    } else {
      this.dayPanel.replaceChildren(detailsHead, el("p", "coco-muted coco-calendar-empty", t("No records")));
    }
    focus?.focus({ preventScroll: true });
    this.layoutChanged();
  }
}

function setPressed(day: HTMLButtonElement, selected: boolean): void {
  const pressed = String(selected);
  if (day.getAttribute("aria-pressed") === pressed) return;
  day.setAttribute("aria-pressed", pressed);
  day.tabIndex = selected ? 0 : -1;
}
