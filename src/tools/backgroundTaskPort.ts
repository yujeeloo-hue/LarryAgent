import type {
  BackgroundTaskCleanup,
  BackgroundTaskKind,
  BackgroundTaskLogReadResult,
  BackgroundTaskSummary,
} from "../shared/backgroundTasks.js";

export type BackgroundTaskStartInput = {
  sessionId: string;
  toolCallId?: string;
  command: string;
  cwd: string;
  label?: string;
  kind?: BackgroundTaskKind;
  cleanup?: BackgroundTaskCleanup;
  notifyOnExit?: boolean;
  waitMs?: number;
  signal?: AbortSignal;
};

export type BackgroundTaskStartOutcome =
  | {
      ok: true;
      settledEarly: true;
      exitCode: number | null;
      signal: string | null;
      stdout: string;
      stderr: string;
      durationMs: number;
    }
  | {
      ok: true;
      settledEarly: false;
      summary: BackgroundTaskSummary;
      initialOutput: string;
    }
  | {
      ok: false;
      message: string;
      cancelled?: boolean;
    };

export type BackgroundTaskPort = {
  start(input: BackgroundTaskStartInput): Promise<BackgroundTaskStartOutcome>;
  list(sessionId: string): BackgroundTaskSummary[];
  get(taskId: string): BackgroundTaskSummary | null;
  readLog(
    taskId: string,
    options?: { offsetBytes?: number; limitBytes?: number; tailLines?: number },
  ): BackgroundTaskLogReadResult;
  sendInput(
    taskId: string,
    input: string,
    options?: { appendNewline?: boolean; signal?: "SIGINT" | "EOF" },
  ): { ok: true } | { ok: false; message: string };
  stop(
    taskId: string,
  ): { ok: true; summary: BackgroundTaskSummary } | { ok: false; message: string };
};

let configuredPort: BackgroundTaskPort | null = null;

export function configureBackgroundTasks(port: BackgroundTaskPort | null): void {
  configuredPort = port;
}

export function resolveBackgroundTasks(context: {
  backgroundTasks?: BackgroundTaskPort;
}): BackgroundTaskPort | null {
  return context.backgroundTasks ?? configuredPort;
}
