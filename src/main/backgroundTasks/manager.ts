import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  closeSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type {
  BackgroundTaskCleanup,
  BackgroundTaskCompletionEvent,
  BackgroundTaskKind,
  BackgroundTaskLogChunkEvent,
  BackgroundTaskLogReadResult,
  BackgroundTaskLogStream,
  BackgroundTaskStatus,
  BackgroundTaskSummary,
} from "../../shared/backgroundTasks.js";
import { sortBackgroundTasksForDisplay } from "../../shared/backgroundTasks.js";
import {
  deleteBackgroundTaskRow,
  getBackgroundTaskById,
  listBackgroundTaskLogPathsForSession,
  listBackgroundTasksForSession,
  markRunningBackgroundTasksInterrupted,
  upsertBackgroundTask,
  type SessionDatabase,
} from "../../session/db/index.js";
import {
  spawnManagedShellProcess,
  type ManagedShellProcess,
} from "../../tools/shellExec.js";
import { deriveTaskLabel, extractLocalUrls, stripAnsi } from "./urlDetector.js";

const DEFAULT_MAX_PER_SESSION = 8;
const DEFAULT_MAX_GLOBAL = 20;
const DEFAULT_RING_BUFFER_CHARS = 256 * 1024;
const LOG_FLUSH_INTERVAL_MS = 60;
const MAX_DETECTED_URLS = 5;
const COMPLETION_TAIL_CHARS = 4_000;
const DEFAULT_LOG_READ_LIMIT_BYTES = 64 * 1024;

export type StartBackgroundTaskInput = {
  sessionId: string;
  toolCallId?: string;
  command: string;
  cwd: string;
  label?: string;
  kind?: BackgroundTaskKind;
  cleanup?: BackgroundTaskCleanup;
  notifyOnExit?: boolean;
  waitMs?: number;
  env?: Record<string, string>;
  excludedPaths?: string[];
  strictShellExclusions?: boolean;
  signal?: AbortSignal;
};

export type StartBackgroundTaskResult =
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

export type BackgroundTaskManagerOptions = {
  db: SessionDatabase;
  appDataRoot: string;
  maxPerSession?: number;
  maxGlobal?: number;
  ringBufferChars?: number;
  onSummaryChanged?: (summary: BackgroundTaskSummary) => void;
  onLogChunk?: (chunk: BackgroundTaskLogChunkEvent) => void;
  onTaskCompleted?: (event: BackgroundTaskCompletionEvent) => void;
  acquirePowerGuard?: (owner: string) => void;
  releasePowerGuard?: (owner: string) => void;
};

type LiveTask = {
  summary: BackgroundTaskSummary;
  proc: ManagedShellProcess;
  ringBuffer: string;
  stdoutInitial: string;
  stderrInitial: string;
  heldPowerGuard: boolean;
  stoppedIntentionally: boolean;
  promoted: boolean;
  pendingChunks: Array<{ stream: BackgroundTaskLogStream; text: string; replace?: boolean }>;
  flushTimer: ReturnType<typeof setTimeout> | null;
  exitWaiters: Array<() => void>;
};

function makeTaskId(): string {
  return `bg_${randomBytes(5).toString("hex")}`;
}

function safeAppendFile(path: string, data: string): number {
  try {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, data, "utf8");
    return Buffer.byteLength(data, "utf8");
  } catch {
    return 0;
  }
}

function safeUnlink(path: string | null | undefined): void {
  if (!path) return;
  try {
    rmSync(path, { force: true });
  } catch {
  }
}

function readTailFromString(text: string, maxChars: number): string {
  const clean = stripAnsi(text).replace(/\r\n/g, "\n");
  // Collapse carriage-return overwrites to keep only the last segment per line.
  const normalized = clean
    .split("\n")
    .map((line) => {
      const idx = line.lastIndexOf("\r");
      return idx >= 0 ? line.slice(idx + 1) : line;
    })
    .join("\n")
    .trim();
  if (normalized.length <= maxChars) return normalized;
  return `…(earlier output omitted)\n${normalized.slice(normalized.length - maxChars)}`;
}

export class BackgroundTaskManager {
  private readonly db: SessionDatabase;
  private readonly logsRoot: string;
  private readonly maxPerSession: number;
  private readonly maxGlobal: number;
  private readonly ringBufferChars: number;
  private readonly onSummaryChanged?: (summary: BackgroundTaskSummary) => void;
  private readonly onLogChunk?: (chunk: BackgroundTaskLogChunkEvent) => void;
  private readonly onTaskCompleted?: (event: BackgroundTaskCompletionEvent) => void;
  private readonly acquirePowerGuard?: (owner: string) => void;
  private readonly releasePowerGuard?: (owner: string) => void;

  private readonly live = new Map<string, LiveTask>();

  constructor(options: BackgroundTaskManagerOptions) {
    this.db = options.db;
    this.logsRoot = join(options.appDataRoot, "background-tasks");
    this.maxPerSession = options.maxPerSession ?? DEFAULT_MAX_PER_SESSION;
    this.maxGlobal = options.maxGlobal ?? DEFAULT_MAX_GLOBAL;
    this.ringBufferChars = options.ringBufferChars ?? DEFAULT_RING_BUFFER_CHARS;
    if (options.onSummaryChanged) this.onSummaryChanged = options.onSummaryChanged;
    if (options.onLogChunk) this.onLogChunk = options.onLogChunk;
    if (options.onTaskCompleted) this.onTaskCompleted = options.onTaskCompleted;
    if (options.acquirePowerGuard) this.acquirePowerGuard = options.acquirePowerGuard;
    if (options.releasePowerGuard) this.releasePowerGuard = options.releasePowerGuard;

    try {
      markRunningBackgroundTasksInterrupted(this.db, Date.now());
    } catch {
    }
  }

  private runningCountGlobal(): number {
    let n = 0;
    for (const item of this.live.values()) {
      if (item.summary.status === "running") n += 1;
    }
    return n;
  }

  private runningCountForSession(sessionId: string): number {
    let n = 0;
    for (const item of this.live.values()) {
      if (item.summary.sessionId === sessionId && item.summary.status === "running") {
        n += 1;
      }
    }
    return n;
  }

  private cloneSummary(summary: BackgroundTaskSummary): BackgroundTaskSummary {
    return {
      ...summary,
      detectedUrls: [...summary.detectedUrls],
    };
  }

  private persist(summary: BackgroundTaskSummary): void {
    try {
      upsertBackgroundTask(this.db, summary);
    } catch {
    }
  }

  private emitSummary(summary: BackgroundTaskSummary): void {
    try {
      this.onSummaryChanged?.(this.cloneSummary(summary));
    } catch {
    }
  }

  private flushChunks(task: LiveTask): void {
    if (task.flushTimer) {
      clearTimeout(task.flushTimer);
      task.flushTimer = null;
    }
    if (!task.promoted || task.pendingChunks.length === 0) {
      task.pendingChunks.length = 0;
      return;
    }
    const batch = task.pendingChunks.splice(0, task.pendingChunks.length);
    // Coalesce adjacent same-stream non-replace chunks to keep IPC light.
    const merged: typeof batch = [];
    for (const item of batch) {
      const prev = merged[merged.length - 1];
      if (prev && prev.stream === item.stream && !prev.replace && !item.replace) {
        prev.text += item.text;
      } else if (prev && prev.stream === item.stream && prev.replace && item.replace) {
        prev.text = item.text;
      } else {
        merged.push({ ...item });
      }
    }
    for (const entry of merged) {
      try {
        this.onLogChunk?.({
          sessionId: task.summary.sessionId,
          taskId: task.summary.id,
          stream: entry.stream,
          text: entry.text,
          ...(entry.replace ? { replace: true } : {}),
          offsetBytes: task.summary.outputBytes,
        });
      } catch {
      }
    }
  }

  private queueChunk(
    task: LiveTask,
    stream: BackgroundTaskLogStream,
    text: string,
    replace = false,
  ): void {
    if (!text) return;
    task.ringBuffer += text;
    if (task.ringBuffer.length > this.ringBufferChars) {
      task.ringBuffer = task.ringBuffer.slice(
        task.ringBuffer.length - this.ringBufferChars,
      );
    }
    if (task.promoted && task.summary.logPath) {
      task.summary.outputBytes += safeAppendFile(task.summary.logPath, text);
      task.pendingChunks.push({ stream, text, ...(replace ? { replace: true } : {}) });
      if (!task.flushTimer) {
        task.flushTimer = setTimeout(() => this.flushChunks(task), LOG_FLUSH_INTERVAL_MS);
        task.flushTimer.unref?.();
      }
    }
  }

  private recordDetectedUrls(task: LiveTask, text: string): void {
    if (task.summary.detectedUrls.length >= MAX_DETECTED_URLS) return;
    const urls = extractLocalUrls(text);
    if (urls.length === 0) return;
    let changed = false;
    for (const url of urls) {
      if (task.summary.detectedUrls.length >= MAX_DETECTED_URLS) break;
      const norm = url.toLowerCase().replace(/\/+$/, "");
      if (
        task.summary.detectedUrls.some(
          (existing) => existing.toLowerCase().replace(/\/+$/, "") === norm,
        )
      ) {
        continue;
      }
      task.summary.detectedUrls.push(url);
      changed = true;
    }
    if (changed && task.promoted) {
      this.persist(task.summary);
      this.emitSummary(task.summary);
    }
  }

  private promoteTask(task: LiveTask): void {
    if (task.promoted) return;
    task.promoted = true;
    const logPath = join(
      this.logsRoot,
      task.summary.sessionId,
      `${task.summary.id}.log`,
    );
    task.summary.logPath = logPath;
    if (task.ringBuffer.length > 0) {
      task.summary.outputBytes = safeAppendFile(logPath, task.ringBuffer);
    }
    if (task.summary.kind === "job" && task.summary.status === "running") {
      task.heldPowerGuard = true;
      try {
        this.acquirePowerGuard?.(`bgTask:${task.summary.id}`);
      } catch {
      }
    }
    this.persist(task.summary);
    this.emitSummary(task.summary);
  }

  private finalizeTask(
    task: LiveTask,
    exitCode: number | null,
    signalName: string | null,
    spawnError?: string,
  ): void {
    if (task.summary.status !== "running") return;

    if (spawnError) {
      this.queueChunk(task, "stderr", `${spawnError}\n`);
    }

    if (task.heldPowerGuard) {
      task.heldPowerGuard = false;
      try {
        this.releasePowerGuard?.(`bgTask:${task.summary.id}`);
      } catch {
      }
    }

    const status: Exclude<BackgroundTaskStatus, "running"> = task.stoppedIntentionally
      ? "stopped"
      : !spawnError && exitCode === 0
        ? "done"
        : "failed";

    task.summary.status = status;
    task.summary.exitCode = exitCode;
    task.summary.signal = signalName;
    task.summary.endedAt = Date.now();

    this.flushChunks(task);

    if (task.promoted) {
      this.persist(task.summary);
      this.emitSummary(task.summary);

      const shouldNotify =
        !task.stoppedIntentionally &&
        (task.summary.kind === "job"
          ? task.summary.notifyOnExit
          : status === "failed" || task.summary.notifyOnExit);

      if (shouldNotify) {
        const event: BackgroundTaskCompletionEvent = {
          taskId: task.summary.id,
          sessionId: task.summary.sessionId,
          label: task.summary.label,
          command: task.summary.command,
          kind: task.summary.kind,
          status,
          exitCode,
          signal: signalName,
          durationMs: Math.max(0, task.summary.endedAt - task.summary.startedAt),
          outputTail: readTailFromString(task.ringBuffer, COMPLETION_TAIL_CHARS),
          logPath: task.summary.logPath,
          detectedUrls: [...task.summary.detectedUrls],
        };
        try {
          this.onTaskCompleted?.(event);
        } catch {
        }
      }
    }

    const waiters = task.exitWaiters.splice(0, task.exitWaiters.length);
    for (const resolve of waiters) resolve();
  }

  async start(input: StartBackgroundTaskInput): Promise<StartBackgroundTaskResult> {
    if (input.signal?.aborted) {
      return { ok: false, message: "Cancelled", cancelled: true };
    }
    if (this.runningCountForSession(input.sessionId) >= this.maxPerSession) {
      return {
        ok: false,
        message: `This session already has ${this.maxPerSession} running background tasks. Stop one before starting another.`,
      };
    }
    if (this.runningCountGlobal() >= this.maxGlobal) {
      return {
        ok: false,
        message: `Global running background task limit (${this.maxGlobal}) reached. Stop an existing background task first.`,
      };
    }

    const kind: BackgroundTaskKind = input.kind === "daemon" ? "daemon" : "job";
    const cleanup: BackgroundTaskCleanup =
      input.cleanup === "turn" ? "turn" : "session";
    const notifyOnExit =
      typeof input.notifyOnExit === "boolean" ? input.notifyOnExit : kind === "job";
    const waitMs =
      typeof input.waitMs === "number" && Number.isFinite(input.waitMs)
        ? Math.max(0, Math.min(15_000, Math.floor(input.waitMs)))
        : 2_500;

    const id = makeTaskId();
    const startedAt = Date.now();
    const label = deriveTaskLabel(input.command, input.label);

    let liveTask: LiveTask | null = null;
    let earlyResolve: ((info: { exitCode: number | null; signalName: string | null; spawnError?: string }) => void) | null = null;
    const exitPromise = new Promise<{
      exitCode: number | null;
      signalName: string | null;
      spawnError?: string;
    }>((resolve) => {
      earlyResolve = resolve;
    });

    const spawned = spawnManagedShellProcess({
      command: input.command,
      cwd: input.cwd,
      ...(input.env ? { env: input.env } : {}),
      ...(input.excludedPaths ? { excludedPaths: input.excludedPaths } : {}),
      ...(input.strictShellExclusions
        ? { strictShellExclusions: input.strictShellExclusions }
        : {}),
      onOutput: (chunk, stream) => {
        if (!liveTask) return;
        if (!liveTask.promoted) {
          if (stream === "stdout") liveTask.stdoutInitial += chunk;
          else liveTask.stderrInitial += chunk;
        }
        const isCarriageProgress = chunk.includes("\r") && !chunk.includes("\n");
        this.queueChunk(liveTask, stream, chunk, isCarriageProgress);
        this.recordDetectedUrls(liveTask, chunk);
      },
      onExit: ({ exitCode, signalName }) => {
        if (liveTask) {
          this.finalizeTask(liveTask, exitCode, signalName);
        }
        earlyResolve?.({ exitCode, signalName });
      },
      onError: (message) => {
        if (liveTask) {
          this.finalizeTask(liveTask, null, null, message);
        }
        earlyResolve?.({ exitCode: null, signalName: null, spawnError: message });
      },
    });

    if (!spawned.ok) {
      return { ok: false, message: spawned.message };
    }

    const summary: BackgroundTaskSummary = {
      id,
      sessionId: input.sessionId,
      toolCallId: input.toolCallId ?? null,
      label,
      command: input.command,
      cwd: input.cwd,
      kind,
      cleanup,
      notifyOnExit,
      status: "running",
      exitCode: null,
      signal: null,
      pid: spawned.proc.pid,
      detectedUrls: [],
      logPath: null,
      outputBytes: 0,
      startedAt,
      endedAt: null,
    };

    liveTask = {
      summary,
      proc: spawned.proc,
      ringBuffer: "",
      stdoutInitial: "",
      stderrInitial: "",
      heldPowerGuard: false,
      stoppedIntentionally: false,
      promoted: false,
      pendingChunks: [],
      flushTimer: null,
      exitWaiters: [],
    };
    this.live.set(id, liveTask);

    if (waitMs > 0) {
      const outcome = await new Promise<
        | { kind: "exited"; exitCode: number | null; signalName: string | null; spawnError?: string }
        | { kind: "timeout" }
        | { kind: "aborted" }
      >((resolve) => {
        let done = false;
        const finish = (
          val:
            | { kind: "exited"; exitCode: number | null; signalName: string | null; spawnError?: string }
            | { kind: "timeout" }
            | { kind: "aborted" },
        ) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          input.signal?.removeEventListener("abort", onAbort);
          resolve(val);
        };
        const onAbort = () => finish({ kind: "aborted" });
        const timer = setTimeout(() => finish({ kind: "timeout" }), waitMs);
        timer.unref?.();
        input.signal?.addEventListener("abort", onAbort, { once: true });
        void exitPromise.then((res) => finish({ kind: "exited", ...res }));
      });

      if (outcome.kind === "aborted") {
        liveTask.stoppedIntentionally = true;
        liveTask.proc.terminate();
        this.live.delete(id);
        return { ok: false, message: "Cancelled", cancelled: true };
      }

      if (outcome.kind === "exited") {
        this.live.delete(id);
        if (outcome.spawnError) {
          return { ok: false, message: outcome.spawnError };
        }
        return {
          ok: true,
          settledEarly: true,
          exitCode: outcome.exitCode,
          signal: outcome.signalName,
          stdout: liveTask.stdoutInitial,
          stderr: liveTask.stderrInitial,
          durationMs: Math.max(0, Date.now() - startedAt),
        };
      }
    }

    this.promoteTask(liveTask);
    return {
      ok: true,
      settledEarly: false,
      summary: this.cloneSummary(liveTask.summary),
      initialOutput: readTailFromString(liveTask.ringBuffer, COMPLETION_TAIL_CHARS),
    };
  }

  list(sessionId: string): BackgroundTaskSummary[] {
    const byId = new Map<string, BackgroundTaskSummary>();
    try {
      for (const row of listBackgroundTasksForSession(this.db, sessionId)) {
        byId.set(row.id, row);
      }
    } catch {
    }
    for (const item of this.live.values()) {
      if (item.promoted && item.summary.sessionId === sessionId) {
        byId.set(item.summary.id, this.cloneSummary(item.summary));
      }
    }
    return sortBackgroundTasksForDisplay([...byId.values()]);
  }

  get(taskId: string): BackgroundTaskSummary | null {
    const live = this.live.get(taskId);
    if (live?.promoted) return this.cloneSummary(live.summary);
    try {
      return getBackgroundTaskById(this.db, taskId);
    } catch {
      return null;
    }
  }

  hasTasks(sessionId: string): boolean {
    return this.list(sessionId).length > 0;
  }

  hasRunningTasks(sessionId: string): boolean {
    return this.runningCountForSession(sessionId) > 0;
  }

  readLog(
    taskId: string,
    options: { offsetBytes?: number; limitBytes?: number; tailLines?: number } = {},
  ): BackgroundTaskLogReadResult {
    const summary = this.get(taskId);
    if (!summary) {
      return { ok: false, message: `Unknown background task "${taskId}".` };
    }
    const live = this.live.get(taskId);
    const limitBytes = Math.max(
      1024,
      Math.min(512 * 1024, Math.floor(options.limitBytes ?? DEFAULT_LOG_READ_LIMIT_BYTES)),
    );

    if (summary.logPath && existsSync(summary.logPath)) {
      try {
        const size = statSync(summary.logPath).size;
        const hasOffset =
          typeof options.offsetBytes === "number" &&
          Number.isFinite(options.offsetBytes) &&
          options.offsetBytes >= 0;
        let start = hasOffset
          ? Math.min(size, Math.floor(options.offsetBytes!))
          : Math.max(0, size - limitBytes);
        const toRead = Math.min(limitBytes, Math.max(0, size - start));
        let content = "";
        if (toRead > 0) {
          const fd = openSync(summary.logPath, "r");
          try {
            const buf = Buffer.alloc(toRead);
            const read = readSync(fd, buf, 0, toRead, start);
            content = buf.subarray(0, read).toString("utf8");
          } finally {
            closeSync(fd);
          }
        }
        let truncated = !hasOffset && start > 0;
        if (typeof options.tailLines === "number" && options.tailLines > 0) {
          const lines = content.split(/\r?\n/);
          if (lines.length > options.tailLines) {
            content = lines.slice(lines.length - options.tailLines).join("\n");
            truncated = true;
          }
        }
        return {
          ok: true,
          taskId,
          status: summary.status,
          content,
          offsetBytes: start,
          nextOffsetBytes: start + toRead,
          totalBytes: size,
          truncated,
        };
      } catch {
      }
    }

    const fallback = live?.ringBuffer ?? "";
    const totalBytes = Buffer.byteLength(fallback, "utf8");
    let content = fallback;
    let truncated = false;
    if (typeof options.tailLines === "number" && options.tailLines > 0) {
      const lines = content.split(/\r?\n/);
      if (lines.length > options.tailLines) {
        content = lines.slice(lines.length - options.tailLines).join("\n");
        truncated = true;
      }
    }
    return {
      ok: true,
      taskId,
      status: summary.status,
      content,
      offsetBytes: 0,
      nextOffsetBytes: totalBytes,
      totalBytes,
      truncated,
    };
  }

  sendInput(
    taskId: string,
    input: string,
    options: { appendNewline?: boolean; signal?: "SIGINT" | "EOF" } = {},
  ): { ok: true } | { ok: false; message: string } {
    const live = this.live.get(taskId);
    if (!live || live.summary.status !== "running") {
      return {
        ok: false,
        message: `Background task "${taskId}" is not running.`,
      };
    }

    if (options.signal === "SIGINT") {
      live.proc.sendSignal("SIGINT");
      this.queueChunk(live, "sys", "[sent SIGINT (^C)]\n");
      this.flushChunks(live);
      return { ok: true };
    }

    if (options.signal === "EOF") {
      live.proc.closeStdin();
      this.queueChunk(live, "sys", "[closed stdin (EOF)]\n");
      this.flushChunks(live);
      return { ok: true };
    }

    const payload =
      options.appendNewline === false ? input : `${input}\n`;
    if (!live.proc.writeStdin(payload)) {
      return {
        ok: false,
        message: `Failed to write to stdin of background task "${taskId}" (stream closed).`,
      };
    }
    this.queueChunk(live, "stdin", `> ${input}\n`);
    this.flushChunks(live);
    return { ok: true };
  }

  stop(
    taskId: string,
    _reason: "user" | "tool" | "cleanup" = "user",
  ): { ok: true; summary: BackgroundTaskSummary } | { ok: false; message: string } {
    const live = this.live.get(taskId);
    if (!live || live.summary.status !== "running") {
      return {
        ok: false,
        message: `Background task "${taskId}" is not running.`,
      };
    }
    live.stoppedIntentionally = true;
    this.queueChunk(live, "sys", "[stopping process group…]\n");
    this.flushChunks(live);
    live.proc.terminate();
    return { ok: true, summary: this.cloneSummary(live.summary) };
  }

  stopSessionTasks(
    sessionId: string,
    filter: { cleanup?: BackgroundTaskCleanup; kind?: BackgroundTaskKind } = {},
  ): number {
    let stopped = 0;
    for (const item of this.live.values()) {
      if (item.summary.sessionId !== sessionId) continue;
      if (item.summary.status !== "running") continue;
      if (filter.cleanup && item.summary.cleanup !== filter.cleanup) continue;
      if (filter.kind && item.summary.kind !== filter.kind) continue;
      const res = this.stop(item.summary.id, "cleanup");
      if (res.ok) stopped += 1;
    }
    return stopped;
  }

  removeTask(taskId: string): { ok: true } | { ok: false; message: string } {
    const live = this.live.get(taskId);
    if (live && live.summary.status === "running") {
      return { ok: false, message: "Cannot remove a running background task; stop it first." };
    }
    const summary = this.get(taskId);
    if (!summary) {
      return { ok: false, message: `Unknown background task "${taskId}".` };
    }
    this.live.delete(taskId);
    deleteBackgroundTaskRow(this.db, taskId);
    safeUnlink(summary.logPath);
    return { ok: true };
  }

  cleanupSession(sessionId: string): void {
    this.stopSessionTasks(sessionId);
    let logPaths: string[] = [];
    try {
      logPaths = listBackgroundTaskLogPathsForSession(this.db, sessionId);
    } catch {
    }
    for (const [id, item] of this.live) {
      if (item.summary.sessionId === sessionId) {
        if (item.summary.logPath) logPaths.push(item.summary.logPath);
        if (item.summary.status !== "running") this.live.delete(id);
      }
    }
    for (const p of logPaths) safeUnlink(p);
    try {
      rmSync(join(this.logsRoot, sessionId), { recursive: true, force: true });
    } catch {
    }
  }

  shutdown(graceMs = 800): void {
    for (const item of this.live.values()) {
      if (item.summary.status === "running") {
        item.stoppedIntentionally = true;
        item.proc.terminate(graceMs);
      }
      if (item.flushTimer) {
        clearTimeout(item.flushTimer);
        item.flushTimer = null;
      }
      if (item.heldPowerGuard) {
        item.heldPowerGuard = false;
        try {
          this.releasePowerGuard?.(`bgTask:${item.summary.id}`);
        } catch {
        }
      }
    }
  }

  async waitForExit(taskId: string, timeoutMs = 5_000): Promise<BackgroundTaskSummary | null> {
    const live = this.live.get(taskId);
    if (!live) return this.get(taskId);
    if (live.summary.status !== "running") return this.cloneSummary(live.summary);
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      timer.unref?.();
      live.exitWaiters.push(done);
    });
    return this.get(taskId);
  }
}
