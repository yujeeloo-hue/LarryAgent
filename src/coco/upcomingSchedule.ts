import { nextRunAt } from "../loops/schedule.js";
import type { CocoSchedule } from "./types.js";

export const UPCOMING_WINDOW_MS = 12 * 60 * 60 * 1000;

export type CocoScheduledRun = { scheduleId: string; name: string; mode: CocoSchedule["mode"]; cadence: CocoSchedule["cadence"]; at: number; due: boolean; runsInWindow: number };

const MAX_RUNS_PER_WINDOW = 1440;

export function upcomingScheduledRuns(schedules: readonly CocoSchedule[], now: number): CocoScheduledRun[] {
  const end = now + UPCOMING_WINDOW_MS;
  const runs: CocoScheduledRun[] = [];
  for (const schedule of schedules) {
    if (!schedule.enabled || !schedule.confirmed || schedule.draftOnly || !schedule.nextRunAt || schedule.nextRunAt >= end) continue;
    const due = schedule.nextRunAt <= now;
    let cursor = due ? now : schedule.nextRunAt, runsInWindow = 1;
    while (runsInWindow < MAX_RUNS_PER_WINDOW) {
      const next = nextRunAt(schedule.cadence, new Date(cursor)).getTime();
      if (!(next > cursor) || next >= end) break;
      cursor = next; runsInWindow++;
    }
    runs.push({ scheduleId: schedule.id, name: schedule.name, mode: schedule.mode, cadence: schedule.cadence, at: schedule.nextRunAt, due, runsInWindow });
  }
  return runs.sort((a, b) => a.at - b.at);
}
