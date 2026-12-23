export const BACKGROUND_TASKS_CAP = "bg-tasks-v1";

export type BackgroundTaskKind = "job" | "daemon";

export type BackgroundTaskCleanup = "session" | "turn";

export type BackgroundTaskStatus =
  | "running"
  | "done"
  | "failed"
  | "stopped"
  | "interrupted";

export type BackgroundTaskSummary = {
  id: string;
  sessionId: string;
  toolCallId?: string | null;
  label: string;
  command: string;
  cwd: string;
  kind: BackgroundTaskKind;
  cleanup: BackgroundTaskCleanup;
  notifyOnExit: boolean;
  status: BackgroundTaskStatus;
  exitCode: number | null;
  signal: string | null;
  pid: number | null;
  detectedUrls: string[];
  logPath: string | null;
  outputBytes: number;
  startedAt: number;
  endedAt: number | null;
};

export type BackgroundTaskLogStream = "stdout" | "stderr" | "stdin" | "sys";

export type BackgroundTaskLogChunkEvent = {
  sessionId: string;
  taskId: string;
  stream: BackgroundTaskLogStream;
  text: string;
  replace?: boolean;
  offsetBytes: number;
};

export type BackgroundTaskLogReadResult = {
  ok: true;
  taskId: string;
  status: BackgroundTaskStatus;
  content: string;
  offsetBytes: number;
  nextOffsetBytes: number;
  totalBytes: number;
  truncated: boolean;
} | {
  ok: false;
  message: string;
};

export type BackgroundTaskCompletionEvent = {
  taskId: string;
  sessionId: string;
  label: string;
  command: string;
  kind: BackgroundTaskKind;
  status: Exclude<BackgroundTaskStatus, "running">;
  exitCode: number | null;
  signal: string | null;
  durationMs: number;
  outputTail: string;
  logPath: string | null;
  detectedUrls: string[];
};

export function isBackgroundTaskActive(status: BackgroundTaskStatus): boolean {
  return status === "running";
}

export function sortBackgroundTasksForDisplay(
  tasks: readonly BackgroundTaskSummary[],
): BackgroundTaskSummary[] {
  return [...tasks].sort((a, b) => {
    const aRunning = a.status === "running" ? 1 : 0;
    const bRunning = b.status === "running" ? 1 : 0;
    if (aRunning !== bRunning) return bRunning - aRunning;
    return b.startedAt - a.startedAt;
  });
}

export function mergeBackgroundTaskSnapshot(
  fetched: readonly BackgroundTaskSummary[],
  currentById: ReadonlyMap<string, BackgroundTaskSummary>,
  updatedAtSeq: ReadonlyMap<string, number>,
  refreshStartSeq: number,
): Map<string, BackgroundTaskSummary> {
  const next = new Map<string, BackgroundTaskSummary>();
  for (const item of fetched) {
    if (item && typeof item.id === "string") {
      next.set(item.id, item);
    }
  }
  for (const [id, eventSeq] of updatedAtSeq) {
    if (eventSeq <= refreshStartSeq) continue;
    const live = currentById.get(id);
    if (live) next.set(id, live);
    else next.delete(id);
  }
  return next;
}
