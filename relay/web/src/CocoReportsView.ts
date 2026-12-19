import { cocoDayKey } from "../../../src/coco/budgetManager.js";
import { workspaceIcon } from "./workspaceIcons.js";
import { parseMarkdownBlocks, renderMarkdownBlocks } from "./markdown.js";
import { el } from "./render.js";
import type { CocoReport, CocoSnapshot } from "./types.js";

type DayRecords = { reports: CocoReport[]; completed: Array<{ id: string; title: string; at: number }> };
const EMPTY_DAY: DayRecords = { reports: [], completed: [] };
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const monthFormat = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const dateFormat = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
const fullDateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "full", timeZone: "UTC" });

const toDate = (key: string) => new Date(key + "T00:00:00Z");
const toKey = (date: Date) => date.toISOString().slice(0, 10);

function indexRecords(snapshot: CocoSnapshot): Map<string, DayRecords> {
  const dates = new Map<string, DayRecords>();
  const recordsAt = (at: number) => {
    const key = cocoDayKey(at, snapshot.settings.timezone);
    let records = dates.get(key);
    if (!records) {
      records = { reports: [], completed: [] };
      dates.set(key, records);
    }
    return records;
  };
  const completed = snapshot.work.filter(work => work.status === "completed");
  const revisions = new Map(completed.map(work => [work.id, work.revision]));
  const verifiedAt = new Map<string, number>();
  for (const check of snapshot.verifications ?? []) {
    if (check.passed && revisions.get(check.workId) === check.revision && check.at > (verifiedAt.get(check.workId) ?? -Infinity)) {
      verifiedAt.set(check.workId, check.at);
    }
  }
  for (const work of completed) {
    const completedAt = work.timeline.filter(entry =>
      entry.status === "completed" && (entry.revision === undefined || entry.revision === work.revision),
    ).at(-1)?.at;
    const at = completedAt ?? verifiedAt.get(work.id) ?? work.updatedAt;
    recordsAt(at).completed.push({ id: work.id, title: work.title, at });
  }
  for (const report of snapshot.reports) recordsAt(report.at).reports.push(report);
  for (const records of dates.values()) {
    records.reports.sort((a, b) => b.at - a.at);
    records.completed.sort((a, b) => b.at - a.at);
  }
  return dates;
}

function downloadReport(report: CocoReport): void {
  const url = URL.createObjectURL(new Blob([report.markdown], { type: "text/markdown" }));
  el("a", { href: url, download: `coco-report-${report.at}.md` }).click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export type CocoReportsViewOptions = {
  onOpenWork?: (workId: string) => void;
};

function daySummaryText(records: DayRecords): string {
  const parts: string[] = [];
  if (records.reports.length) {
    parts.push(`${records.reports.length} ${records.reports.length === 1 ? "report" : "reports"}`);
  }
  if (records.completed.length) {
    parts.push(`${records.completed.length} completed`);
  }
  return parts.join(" · ");
}

export class CocoReportsView {
  readonly root = el("div", { class: "coco-report-scroll" });
  private readonly monthHeading = el("h3", { id: "coco-report-month", "aria-live": "polite" });
  private readonly month = el("div", { class: "coco-month" }, this.monthHeading);
  private readonly navigation = el("div", { class: "coco-month-nav" },
    el("button", { class: "ghost-btn coco-control", type: "button", onclick: () => this.navigateTo(this.today) }, "Today"),
    el("div", { class: "coco-month-arrows", role: "group", "aria-label": "Change month" },
      el("button", { class: "ghost-btn coco-control coco-icon-button", type: "button", "aria-label": "Previous month", onclick: () => this.stepMonth(-1) }, workspaceIcon("ChevronLeft", 15)),
      el("button", { class: "ghost-btn coco-control coco-icon-button", type: "button", "aria-label": "Next month", onclick: () => this.stepMonth(1) }, workspaceIcon("ChevronRight", 15)),
    ),
  );
  private readonly grid = el("tbody");
  private readonly dayPanel = el("div", { class: "coco-report-day", id: "coco-report-day" });
  private readonly dayButtons = new Map<string, HTMLButtonElement>();
  private records = new Map<string, DayRecords>();
  private workTitles = new Map<string, string>();
  private selected = "";
  private today = "";
  private timezone = "";
  private inputKey = "";
  private gridKey = "";
  private dayPanelKey = "";

  constructor(private readonly options: CocoReportsViewOptions = {}) {
    this.mountNavigation();
    const weekdays = WEEKDAYS.map(day => el("th", { scope: "col" }, day));
    this.root.append(
      el("div", { class: "coco-calendar" },
        this.month,
        el("table", { class: "coco-calendar-grid", "aria-labelledby": this.monthHeading.id },
          el("thead", {}, el("tr", {}, ...weekdays)), this.grid),
        el("div", { class: "coco-calendar-legend" },
          el("span", {}, el("i", { class: "coco-marker is-report", "aria-hidden": "true" }), "Report"),
          el("span", {}, el("i", { class: "coco-marker is-complete", "aria-hidden": "true" }), "Completed work"),
        ),
      ),
      this.dayPanel,
    );
  }

  mountNavigation(container = this.month): void {
    if (this.navigation.parentElement !== container) container.append(this.navigation);
  }

  update(snapshot: CocoSnapshot): void {
    const { timezone } = snapshot.settings;
    const today = cocoDayKey(Date.now(), timezone);
    const key = JSON.stringify([timezone, today, snapshot.reports, snapshot.work.filter(work => work.status === "completed"), snapshot.verifications]);
    const titles = new Map(snapshot.work.map(work => [work.id, work.title]));
    const workChanged = titles.size !== this.workTitles.size || [...titles].some(([id, title]) => this.workTitles.get(id) !== title);
    if (key === this.inputKey && !workChanged) return;
    this.workTitles = titles;
    if (key !== this.inputKey) {
      this.inputKey = key;
      if (timezone !== this.timezone) this.selected = "";
      this.timezone = timezone;
      this.today = today;
      this.records = indexRecords(snapshot);
    }
    this.select(this.selected || (this.records.has(today) ? today : [...this.records.keys()].sort().at(-1) ?? today));
  }

  private stepMonth(delta: number): void {
    const date = toDate(this.selected);
    const month = toKey(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + delta, 1)));
    const prefix = month.slice(0, 7);
    const latest = [...this.records.keys()].filter(key => key.startsWith(prefix)).sort().at(-1);
    this.navigateTo(this.today.startsWith(prefix) ? this.today : latest ?? month);
  }

  private navigateTo(date: string): void {
    this.select(date);
    this.root.scrollTop = 0;
  }

  private select(key: string): void {
    this.selected = key;
    const date = toDate(key);
    this.renderGrid(date);
    for (const [day, button] of this.dayButtons) button.setAttribute("aria-pressed", String(day === key));
    this.renderDay(date, this.records.get(key) ?? EMPTY_DAY);
  }

  private renderGrid(date: Date): void {
    const year = date.getUTCFullYear(), month = date.getUTCMonth();
    const first = new Date(Date.UTC(year, month, 1));
    const offset = (first.getUTCDay() + 6) % 7;
    const days = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const dateKeys = Array.from({ length: days }, (_, i) => toKey(new Date(Date.UTC(year, month, i + 1))));
    const counts = dateKeys.map(key => {
      const records = this.records.get(key) ?? EMPTY_DAY;
      return [records.reports.length, records.completed.length];
    });
    const key = JSON.stringify([toKey(first), this.today, counts]);
    if (key === this.gridKey) return;
    this.gridKey = key;
    const focusedDate = this.grid.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.date : undefined;
    this.monthHeading.textContent = monthFormat.format(date);
    this.dayButtons.clear();
    const rows: HTMLTableRowElement[] = [];
    const slots = Math.ceil((offset + days) / 7) * 7;
    for (let slot = 0; slot < slots; slot += 7) {
      const row = el("tr");
      for (let column = 0; column < 7; column++) {
        const index = slot + column - offset;
        const day = dateKeys[index];
        row.append(el("td", {}, day ? this.dayButton(day, index + 1) : null));
      }
      rows.push(row);
    }
    this.grid.replaceChildren(...rows);
    if (focusedDate) this.dayButtons.get(focusedDate)?.focus({ preventScroll: true });
  }

  private dayButton(key: string, number: number): HTMLButtonElement {
    const { reports, completed } = this.records.get(key) ?? EMPTY_DAY;
    const labels = [fullDateFormat.format(toDate(key))];
    if (reports.length) labels.push(`${reports.length} ${reports.length === 1 ? "report" : "reports"}`);
    if (completed.length) labels.push(`${completed.length} completed`);
    const button = el("button", {
      class: "coco-date",
      type: "button",
      "data-date": key,
      "aria-label": labels.join(", "),
      "aria-controls": this.dayPanel.id,
      "aria-current": key === this.today ? "date" : undefined,
      onclick: () => this.select(key),
      onkeydown: event => {
        const shifts: Partial<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
        const shift = shifts[(event as KeyboardEvent).key];
        if (shift === undefined) return;
        event.preventDefault();
        const next = toDate(key);
        next.setUTCDate(next.getUTCDate() + shift);
        const target = toKey(next);
        this.select(target);
        this.dayButtons.get(target)?.focus();
      },
    }, String(number),
    el("span", { class: "coco-date-markers", "aria-hidden": "true" },
      reports.length ? el("i", { class: "coco-marker is-report" }) : null,
      completed.length ? el("i", { class: "coco-marker is-complete" }) : null,
    ));
    this.dayButtons.set(key, button);
    return button;
  }

  private renderDay(date: Date, records: DayRecords): void {
    const day = toKey(date);
    const related = records.reports.map(report => [...new Set(report.workIds)].flatMap(id => {
      const title = this.workTitles.get(id);
      return title === undefined ? [] : [{ id, title }];
    }));
    const key = JSON.stringify([day, this.timezone, records, related]);
    if (key === this.dayPanelKey) return;
    this.dayPanelKey = key;
    const open = this.dayPanel.dataset.date === day
      ? new Set([...this.dayPanel.querySelectorAll<HTMLElement>("details[open]")].map(row => row.dataset.reportId))
      : new Set(records.completed.length === 0 ? [records.reports[0]?.id] : []);
    this.dayPanel.dataset.date = day;
    const clock = new Intl.DateTimeFormat("en-US", { timeZone: this.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const time = (at: number) => el("time", { datetime: new Date(at).toISOString() }, clock.format(at));
    const list = el("div", { class: "coco-report-records" });
    records.reports.forEach((report, index) => {
      const markdown = el("div", { class: "coco-report-markdown" });
      renderMarkdownBlocks(parseMarkdownBlocks(report.markdown), markdown);
      const work = related[index] ?? [];
      list.append(el("details", { class: "coco-report-record", "data-report-id": report.id, open: open.has(report.id) },
        el("summary", { class: "files-panel-row coco-record-head" },
          workspaceIcon("FileText", 15, "#7456bf"), el("strong", {}, document.createTextNode(report.title)), time(report.at), workspaceIcon("ChevronDown", 13)),
        el("div", { class: "coco-record-body" },
          markdown,
          work.length ? el("div", { class: "coco-related-work" }, el("strong", {}, "Related work"),
            el("ul", {}, ...work.map(item => el("li", {},
              this.options.onOpenWork
                ? el("button", {
                  class: "coco-related-work-link",
                  type: "button",
                  "data-work-id": item.id,
                  onclick: () => this.options.onOpenWork?.(item.id),
                }, document.createTextNode(item.title))
                : document.createTextNode(item.title),
            )))) : null,
          el("button", { class: "ghost-btn coco-control coco-report-export", type: "button", onclick: () => downloadReport(report) }, workspaceIcon("Download", 13), "Export Markdown"),
        ),
      ));
    });
    for (const work of records.completed) {
      list.append(el("button", {
        class: "files-panel-row coco-record-head coco-completion",
        type: "button",
        "data-work-id": work.id,
        onclick: () => this.options.onOpenWork?.(work.id),
      },
        workspaceIcon("CircleCheck", 15, "var(--ok)"),
        el("strong", {}, document.createTextNode(work.title)),
        time(work.at),
        workspaceIcon("ChevronRight", 13, "var(--fg-muted)")));
    }
    const summaryText = daySummaryText(records);
    const dayHead = el("div", { class: "coco-report-day-head" },
      el("h3", {}, dateFormat.format(date)),
      summaryText ? el("span", { class: "coco-report-day-summary" }, summaryText) : null,
    );
    this.dayPanel.replaceChildren(dayHead,
      list.childElementCount ? list : el("p", { class: "coco-muted" }, "No reports or completed work on this day."));
  }
}
