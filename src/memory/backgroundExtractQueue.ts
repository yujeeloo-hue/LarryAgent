import { agentLogError } from "../logging/agentLog.js";
import { sleepAbortable } from "../shared/asyncTimeout.js";

export const BACKGROUND_EXTRACT_QUIET_MS = 5_000;

type ExtractJob = {
  key: string;
  run: () => Promise<void>;
};

const pending = new Map<string, ExtractJob>();
let quietTimer: ReturnType<typeof setTimeout> | null = null;
let draining: Promise<void> | null = null;
let quietMs = BACKGROUND_EXTRACT_QUIET_MS;
let stopped = false;
let stopController: AbortController | null = null;

function scheduleQuietFlush(): void {
  if (stopped) return;
  if (quietTimer) clearTimeout(quietTimer);
  quietTimer = setTimeout(() => {
    quietTimer = null;
    if (stopped) return;
    void startDrain();
  }, quietMs);
  quietTimer.unref?.();
}

async function startDrain(): Promise<void> {
  if (draining || stopped) return;
  stopController = new AbortController();
  const signal = stopController.signal;
  draining = (async () => {
    while (pending.size > 0 && !stopped && !signal.aborted) {
      const jobs = [...pending.values()];
      pending.clear();
      for (const job of jobs) {
        if (stopped || signal.aborted) break;
        try {
          await job.run();
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          agentLogError("memory.extract.queue_error", {
            key: job.key,
            message,
          });
        }
      }
      if (pending.size > 0 && !stopped && !signal.aborted) {
        await sleepAbortable(quietMs, signal);
      }
    }
  })().finally(() => {
    draining = null;
    stopController = null;
    if (!stopped && pending.size > 0) scheduleQuietFlush();
  });
  await draining;
}

export function enqueueBackgroundExtract(
  key: string,
  run: () => Promise<void>,
): void {
  if (stopped) return;
  const trimmed = key.trim();
  if (!trimmed) return;
  pending.set(trimmed, { key: trimmed, run });
  scheduleQuietFlush();
}

export function stopBackgroundExtractQueue(): void {
  stopped = true;
  if (quietTimer) {
    clearTimeout(quietTimer);
    quietTimer = null;
  }
  stopController?.abort();
  stopController = null;
  pending.clear();
}

export function setBackgroundExtractQuietMsForTests(ms: number): void {
  quietMs = Math.max(0, ms);
}

export function resetBackgroundExtractQueueForTests(): void {
  stopBackgroundExtractQueue();
  stopped = false;
  quietMs = BACKGROUND_EXTRACT_QUIET_MS;
}
