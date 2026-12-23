import { t } from "../../../../i18n/t.js";
import { isActiveWork } from "../../../../coco/status.js";
import { COCO_CAPTAIN_ID } from "../../../../coco/teammates.js";
import type { CocoAttempt, CocoSnapshot, CocoWork } from "../../../../coco/types.js";
import { el } from "./dom.js";
import { renderTeammateAvatar } from "./teammateAvatar.js";
import { reconcileKeyedChildren } from "../../ui/reconcileKeyedChildren.js";

type TaskActivity = { work: CocoWork; attempt?: CocoAttempt };
type ActivityRow = {
  attempt: CocoAttempt | undefined;
  speed: HTMLElement;
  rate: HTMLElement;
  unit: HTMLElement;
  total: HTMLElement;
};

const count = new Intl.NumberFormat("en-US");
const rateFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

function activeTasks(snapshot: CocoSnapshot): Map<string, TaskActivity> {
  const attempts = new Map<string, CocoAttempt>();
  for (const attempt of snapshot.attempts) {
    if (attempt.status !== "running") continue;
    const previous = attempts.get(attempt.workId);
    if (!previous || attempt.startedAt > previous.startedAt) attempts.set(attempt.workId, attempt);
  }
  const busy = snapshot.busyTeammateIds && new Set(snapshot.busyTeammateIds);
  const parked = new Set(snapshot.parkedWorkIds);
  const tasks = new Map<string, TaskActivity>();
  for (const work of snapshot.work) {
    const memberId = work.assignee?.memberId;
    if (!memberId || memberId === COCO_CAPTAIN_ID || (busy && !busy.has(memberId))) continue;
    if (!isActiveWork(work.status) || work.waitingForSession || work.budgetHold || parked.has(work.id)) continue;
    const running = attempts.get(work.id);
    const attempt = running && (!running.memberId || running.memberId === memberId)
      && running.handoverGeneration === work.handoverGeneration ? running : undefined;
    // Recovery and verification can be handled by CoCo after the teammate's turn ends.
    if (!attempt && work.status !== "executing") continue;
    const previous = tasks.get(memberId);
    if (!previous || (attempt?.startedAt ?? -1) > (previous.attempt?.startedAt ?? -1)) {
      tasks.set(memberId, { work, ...(attempt ? { attempt } : {}) });
    }
  }
  return tasks;
}

export class CocoTeammateActivityView {
  readonly root = el("section", "coco-section coco-teammate-activity");
  private readonly count = el("small");
  private readonly body = el("tbody");
  private rows: ActivityRow[] = [];
  private sessions = new Map<string, LlmSessionUsageView>();
  private rosterKey = "";

  constructor() {
    const heading = el("div", "coco-flow-head");
    heading.append(el("h3", "", t("Working teammates")), this.count);
    const table = el("table", "coco-teammate-activity-table");
    table.setAttribute("aria-label", t("Working teammates"));
    const header = el("tr");
    for (const label of ["Teammate", "Output speed", "Used this turn (tok)"]) {
      const cell = el("th", "", t(label));
      cell.scope = "col";
      header.append(cell);
    }
    const head = el("thead");
    head.append(header);
    table.append(head, this.body);
    this.root.append(heading, table);
    this.root.hidden = true;
  }

  update(snapshot: CocoSnapshot): void {
    const tasks = activeTasks(snapshot);
    const roster = (snapshot.teammates ?? []).flatMap(member => {
      const activity = tasks.get(member.id);
      return activity ? [{ member, title: activity.work.title, attempt: activity.attempt }] : [];
    });
    const key = JSON.stringify(roster.map(({ member, title, attempt }) => [
      member.id, member.name, member.avatar, member.presetAvatarId, title, attempt?.sessionId, attempt?.startedAt,
    ]));
    if (key === this.rosterKey) return;
    this.rosterKey = key;
    this.root.hidden = !roster.length;
    this.count.textContent = t("{count} working", { count: roster.length });
    const rowById = new Map<string, ActivityRow>();
    const buildActivityRow = ({ member, title, attempt }: (typeof roster)[number]): { row: HTMLElement; info: ActivityRow } => {
      const row = el("tr");
      const person = el("td");
      const identity = el("div", "coco-teammate-activity-person");
      const copy = el("div", "coco-teammate-activity-copy");
      copy.append(el("span", "coco-teammate-activity-name", member.name), el("small", "coco-muted", title));
      identity.append(renderTeammateAvatar(member, "coco-teammate-activity-avatar"), copy);
      person.append(identity);
      const speed = el("td", "coco-teammate-activity-speed");
      const rate = el("span", "coco-teammate-activity-rate");
      const unit = el("span", "coco-teammate-activity-unit", " tok/s");
      speed.append(rate, unit);
      const total = el("td");
      row.append(person, speed, total);
      return { row, info: { attempt, speed, rate, unit, total } };
    };
    reconcileKeyedChildren(this.body, roster, {
      key: (item) => item.member.id,
      create: (item) => {
        const built = buildActivityRow(item);
        rowById.set(item.member.id, built.info);
        return built.row;
      },
      update: (row, item) => {
        const built = buildActivityRow(item);
        row.replaceChildren(...Array.from(built.row.childNodes));
        rowById.set(item.member.id, built.info);
      },
    });
    this.rows = roster.map((item) => rowById.get(item.member.id)!).filter(Boolean);
    this.renderUsage();
  }

  setUsage(snapshot: LlmUsageSnapshotView): void {
    this.sessions = new Map(snapshot.sessions.map(session => [session.sessionId, session]));
    this.renderUsage();
  }

  private renderUsage(): void {
    for (const { attempt, speed, rate: rateCell, unit, total } of this.rows) {
      const usage = attempt?.sessionId ? this.sessions.get(attempt.sessionId) : undefined;
      const current = usage && attempt && usage.updatedAt >= attempt.startedAt ? usage : undefined;
      const live = current?.live;
      const generating = Boolean(live?.active && attempt && live.updatedAt >= attempt.startedAt);
      const speedText = generating && live
        ? `≈${rateFormat.format(live.tokensPerSecond)}`
        : t(current ? "No output" : "Awaiting usage");
      if (rateCell.textContent !== speedText) rateCell.textContent = speedText;
      unit.hidden = !generating;
      speed.classList.toggle("is-generating", generating);
      rateCell.title = generating && live
        ? t("Estimated from the last {seconds} seconds of model output", { seconds: live.windowMs / 1_000 })
        : "";

      const turn = current?.turn;
      const hasUsage = Boolean(turn?.requests);
      const totalText = hasUsage && turn ? `${turn.estimated ? "≈" : ""}${count.format(turn.totalTokens)}` : "—";
      if (total.textContent !== totalText) total.textContent = totalText;
      total.title = !hasUsage ? t("Awaiting usage") : turn?.estimated ? t("Includes estimated token usage") : t("Input and output tokens used this turn");
    }
  }
}
