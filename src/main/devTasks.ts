import { randomUUID } from "node:crypto";
import { BrowserWindow, ipcMain, shell, type WebContents } from "electron";
import { execShellProcess } from "../tools/shellExec.js";
import { PRE_BUILD_TASK_ID } from "../shared/devTaskIds.js";
import { readEffectiveDevTasks } from "./devTaskResolve.js";
import { DEV_TASK_DEFAULT_TIMEOUT_MS, prependPreBuild, type DevTaskDef } from "./devTaskConfig.js";
import { indexingPause, taskPausesIndexing } from "./indexingPause.js";
import { findUproject } from "../unreal/uproject.js";
import {
  buildTargetLabel,
  latestOpenAction,
  planProjectBuild,
  type TrackedBuildProcess,
} from "../unreal/buildOwnership.js";
import {
  followExternalBuild,
  forceKillPids,
  listUnrealBuildProcesses,
  readLogTail,
  unrealBuildToolLogPath,
} from "./unrealBuildControl.js";
import {
  createUbtProgressParser,
  estimateEtaMs,
  isTailLinking,
  rollingActionsPerSecond,
  type UbtBuildPhase,
  type UbtProgressParser,
  type UbtRateSample,
} from "../unreal/buildProgress.js";
import { buildAllowsLaunch, ubtFailureHint, type BuildGate } from "../unreal/ubtLog.js";

const RING_BUFFER_CHARS = 1_048_576;
const MAX_STREAM_CHARS = 8_000_000;
const KEEP_FINISHED_RUNS = 12;

export type DevTaskRunStatus =
  | "running"
  | "done"
  | "failed"
  | "timeout"
  | "cancelled"
  | "spawn-error";

export type DevTaskConfigEntry = {
  id: string;
  command: string;
  origin?: "file" | "unreal";
};
export type DevTaskConfigQueryResult =
  | {
      ok: true;
      tasks: DevTaskConfigEntry[];
      unrealError?: string | null;
      debugSupported?: boolean;
      debugKind?: "unreal" | "electron" | "web" | null;
    }
  | { ok: false; message: string };

export type DevTaskOutputEvent = {
  runId: string;
  task: string;
  workspacePath: string;
  command?: string;
  stream: "stdout" | "stderr";
  text: string;
  reveal?: boolean;
};

export type DevTaskProgressSnapshot = {
  phase: UbtBuildPhase;
  totalActions: number | null;
  doneActions: number | null;
  currentAction: string | null;
  actionsPerSecond: number | null;
  etaMs: number | null;
};

export type DevTaskProgressEvent = DevTaskProgressSnapshot & {
  runId: string;
  task: string;
  workspacePath: string;
  elapsedMs: number;
};

export type DevTaskStateResult = {
  ok: true;
  active: DevTaskRunSnapshot[];
  last: Record<string, DevTaskRunSnapshot>;
  buildGate: BuildGate;
};

export type DevTaskRunSnapshot = {
  buildIdentity?: string;
  runId: string;
  task: string;
  workspacePath: string;
  command: string;
  status: DevTaskRunStatus;
  exitCode: number | null;
  startedAt: number;
  durationMs: number | null;
  buffer: string;
  bufferTruncated: boolean;
  progress: DevTaskProgressSnapshot | null;
  failureHint: string | null;
};

type ActiveRun = DevTaskRunSnapshot & {
  engineRoot?: string;
  prepare?: RunDevTaskOptions["prepare"];
  pausesIndexing: boolean;
  executable?: { file: string; args: string[] };
  cwd: string;
  timeoutMs: number;
  envVars: Record<string, string>;
  openAfter: string | null;
  adoptExternal: boolean;
  externalPid: number | null;
  controller: AbortController;
  webContents: WebContents | null;
  streamChars: number;
  streamTruncated: boolean;
  progressParser: UbtProgressParser | null;
  progressSamples: UbtRateSample[];
  lastProgressEmitAt: number;
  lastProgressPhase: UbtBuildPhase | null;
};

const runs = new Map<string, ActiveRun>();
const activeByTask = new Map<string, string>();
const lastByTask = new Map<string, string>();
const finishedRunIds: string[] = [];
const runWaiters = new Map<string, Array<(snap: DevTaskRunSnapshot) => void>>();

function normalizedPath(value: string): string {
  const path = value.replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? path.toLowerCase() : path;
}

function taskKey(workspacePath: string, task: string): string {
  return `${normalizedPath(workspacePath)}|${task}`;
}

let uiWebContentsSource: (() => Iterable<WebContents>) | null = null;

export function setDevTaskWebContentsSourceForTests(
  source: (() => Iterable<WebContents>) | null,
): void {
  uiWebContentsSource = source;
}

function send(webContents: WebContents | null, channel: string, payload: unknown): void {
  const targets = new Set<WebContents>();
  if (webContents && !webContents.isDestroyed()) {
    targets.add(webContents);
  }
  const extras = uiWebContentsSource
    ? uiWebContentsSource()
    : typeof BrowserWindow?.getAllWindows === "function"
      ? BrowserWindow.getAllWindows().flatMap((win) =>
          win.isDestroyed() ? [] : [win.webContents],
        )
      : [];
  for (const target of extras) {
    if (target && !target.isDestroyed()) targets.add(target);
  }
  for (const target of targets) {
    target.send(channel, payload);
  }
}

function publicSnapshot(run: ActiveRun): DevTaskRunSnapshot {
  return {
    ...(run.buildIdentity ? { buildIdentity: run.buildIdentity } : {}),
    runId: run.runId,
    task: run.task,
    workspacePath: run.workspacePath,
    command: run.command,
    status: run.status,
    exitCode: run.exitCode,
    startedAt: run.startedAt,
    durationMs: run.durationMs,
    buffer: run.buffer,
    bufferTruncated: run.bufferTruncated,
    progress: progressSnapshot(run),
    failureHint: run.failureHint,
  };
}

const RATE_WINDOW_MS = 30_000;
const RATE_TRIM_MARGIN_MS = 5_000;
const PROGRESS_EMIT_INTERVAL_MS = 250;

function progressSnapshot(run: ActiveRun): DevTaskProgressSnapshot | null {
  if (!run.progressParser) return null;
  const state = run.progressParser.snapshot();
  const now = Date.now();
  const rate = rollingActionsPerSecond(run.progressSamples, RATE_WINDOW_MS, now);
  let phase = state.phase;
  if (
    phase !== "linking" &&
    state.totalActions != null &&
    state.doneActions != null &&
    isTailLinking(state.doneActions, state.totalActions)
  ) {
    phase = "linking";
  }
  const remaining =
    state.totalActions != null && state.doneActions != null
      ? state.totalActions - state.doneActions
      : null;
  const etaMs =
    phase === "linking" || remaining == null
      ? null
      : estimateEtaMs(remaining, rate ?? 0);
  return {
    phase,
    totalActions: state.totalActions,
    doneActions: state.doneActions,
    currentAction: state.currentAction,
    actionsPerSecond: rate,
    etaMs,
  };
}

function maybeEmitProgress(run: ActiveRun, force = false): void {
  if (!run.progressParser) return;
  const now = Date.now();
  const progress = progressSnapshot(run);
  if (!progress) return;
  const phaseChanged = progress.phase !== run.lastProgressPhase;
  if (!force && !phaseChanged && now - run.lastProgressEmitAt < PROGRESS_EMIT_INTERVAL_MS) {
    return;
  }
  run.lastProgressEmitAt = now;
  run.lastProgressPhase = progress.phase;
  send(run.webContents, "devtask:progress", {
    runId: run.runId,
    task: run.task,
    workspacePath: run.workspacePath,
    elapsedMs: now - run.startedAt,
    ...progress,
  });
}

function appendBuffer(run: ActiveRun, chunk: string): void {
  run.buffer += chunk;
  if (run.buffer.length > RING_BUFFER_CHARS) {
    run.buffer = run.buffer.slice(run.buffer.length - RING_BUFFER_CHARS);
    run.bufferTruncated = true;
  }
}

function emitOutput(run: ActiveRun, stream: "stdout" | "stderr", text: string): void {
  appendBuffer(run, text);
  if (run.progressParser && stream === "stdout" && text) {
    const before = run.progressParser.snapshot().doneActions;
    run.progressParser.feed(text);
    const after = run.progressParser.snapshot().doneActions;
    const now = Date.now();
    if (after !== before && after != null) {
      run.progressSamples.push({ done: after, atMs: now });
      const cutoff = now - RATE_WINDOW_MS - RATE_TRIM_MARGIN_MS;
      while (run.progressSamples.length > 1 && run.progressSamples[0]!.atMs < cutoff) {
        run.progressSamples.shift();
      }
    }
    maybeEmitProgress(run);
  }
  if (!text) return;
  if (run.streamTruncated) return;
  const remaining = MAX_STREAM_CHARS - run.streamChars;
  if (remaining <= 0) {
    run.streamTruncated = true;
    send(run.webContents, "devtask:output", {
      runId: run.runId,
      task: run.task,
      workspacePath: run.workspacePath,
      command: run.command,
      stream: "stderr",
      text: "\n…(output truncated — see run history for the full buffer)\n",
    } satisfies DevTaskOutputEvent);
    return;
  }
  const forward = text.length > remaining ? text.slice(0, remaining) : text;
  if (text.length > remaining) run.streamTruncated = true;
  run.streamChars += forward.length;
  send(run.webContents, "devtask:output", {
    runId: run.runId,
    task: run.task,
    workspacePath: run.workspacePath,
    command: run.command,
    stream,
    text: forward,
  } satisfies DevTaskOutputEvent);
}

function pruneFinished(): void {
  while (finishedRunIds.length > KEEP_FINISHED_RUNS) {
    const drop = finishedRunIds.shift();
    if (!drop) break;
    const run = runs.get(drop);
    runs.delete(drop);
    if (run) {
      const key = taskKey(run.workspacePath, run.task);
      if (lastByTask.get(key) === drop) lastByTask.delete(key);
    }
  }
}

/** Background indexing (symbol scan, dev-mode file index) parks while a build runs. */
function pauseIndexing(run: ActiveRun): void {
  if (!run.pausesIndexing) return;
  indexingPause.begin(run.workspacePath, run.task);
}

function resumeIndexing(run: ActiveRun): void {
  if (!run.pausesIndexing) return;
  run.pausesIndexing = false;
  indexingPause.end(run.workspacePath);
}

function finishRun(
  run: ActiveRun,
  status: DevTaskRunStatus,
  exitCode: number | null,
): void {
  if (run.status !== "running") return;
  run.status = status;
  run.exitCode = exitCode;
  run.durationMs = Date.now() - run.startedAt;
  resumeIndexing(run);
  if (run.task === "build" && (status === "failed" || status === "timeout")) {
    run.failureHint = ubtFailureHint(run.buffer);
  }
  run.progressParser?.feed("\n");
  maybeEmitProgress(run, true);
  const key = taskKey(run.workspacePath, run.task);
  activeByTask.delete(key);
  lastByTask.set(key, run.runId);
  finishedRunIds.push(run.runId);
  pruneFinished();
  const snapshot = publicSnapshot(run);
  send(run.webContents, "devtask:exit", snapshot);
  const waiters = runWaiters.get(run.runId);
  if (waiters) {
    runWaiters.delete(run.runId);
    for (const resolve of waiters) resolve(snapshot);
  }
}

export function awaitDevTaskRun(
  runId: string,
  signal?: AbortSignal,
): Promise<DevTaskRunSnapshot | null> {
  if (signal?.aborted) return Promise.resolve(null);
  const run = runs.get(runId);
  if (!run) return Promise.resolve(null);
  if (run.status !== "running") return Promise.resolve(publicSnapshot(run));
  return new Promise((resolve) => {
    const waiters = runWaiters.get(runId) ?? [];
    const done = (snapshot: DevTaskRunSnapshot | null) => {
      signal?.removeEventListener("abort", abort);
      const current = runWaiters.get(runId);
      if (current) { const index = current.indexOf(done); if (index >= 0) current.splice(index, 1); }
      resolve(snapshot);
    };
    const abort = () => done(null);
    signal?.addEventListener("abort", abort, { once: true });
    waiters.push(done);
    runWaiters.set(runId, waiters);
  });
}

export function getDevTaskRunSnapshot(
  runId: string,
): DevTaskRunSnapshot | null {
  const run = runs.get(runId);
  return run ? publicSnapshot(run) : null;
}

function attachNotice(proc: TrackedBuildProcess): string {
  const kind = /GenerateClangDatabase/i.test(proc.commandLine) ? "compile database" : "build";
  const label = buildTargetLabel(proc.commandLine);
  const detail = label ? `, ${label}` : "";
  return `[Larry] Attached to an existing Unreal ${kind} (pid ${proc.pid}${detail}). Stop will terminate it.\n`;
}

async function forceStopWorkspaceBuild(workspacePath: string, extraPid: number | null): Promise<void> {
  const pids = new Set<number>();
  if (extraPid && extraPid > 0) pids.add(extraPid);
  const hit = findUproject(workspacePath);
  if (hit) {
    const processes = await listUnrealBuildProcesses();
    for (const pid of planProjectBuild(processes, hit.uproject).killPids) pids.add(pid);
  }
  if (pids.size === 0) return;
  await forceKillPids([...pids]);
}

async function adoptExternalBuild(run: ActiveRun): Promise<boolean> {
  if (run.controller.signal.aborted) return false;
  const hit = findUproject(run.workspacePath);
  if (!hit) return false;
  emitOutput(run, "stdout", "[Larry] Checking for an Unreal build already in progress...\n");
  const processes = await listUnrealBuildProcesses();
  if (run.controller.signal.aborted) return false;
  const plan = planProjectBuild(processes, hit.uproject);
  if (!plan.attach) return false;
  run.externalPid = plan.attach.pid;
  emitOutput(run, "stdout", attachNotice(plan.attach));
  const logPath = run.engineRoot ? unrealBuildToolLogPath(run.engineRoot) : null;
  if (logPath) {
    const tail = await readLogTail(logPath);
    const action = tail ? latestOpenAction(tail) : null;
    if (action) emitOutput(run, "stdout", `${action}\n`);
  }
  const end = await followExternalBuild({
    pid: plan.attach.pid,
    logPath,
    signal: run.controller.signal,
    timeoutAt: run.timeoutMs > 0 ? run.startedAt + run.timeoutMs : null,
    onLog: (text) => emitOutput(run, "stdout", text),
  });
  if (run.status !== "running") return true;
  if (end === "cancelled") {
    finishRun(run, "cancelled", null);
    return true;
  }
  if (end === "timeout") {
    await forceKillPids([plan.attach.pid]);
    emitOutput(run, "stderr", `\nTask timed out after ${Math.round(run.timeoutMs / 1000)}s\n`);
    finishRun(run, "timeout", null);
    return true;
  }
  if (end === "failed" || end === "lost") {
    if (end === "lost") {
      emitOutput(run, "stderr", "\nThe existing Unreal build ended without a Result: Succeeded line.\n");
    }
    finishRun(run, "failed", 1);
    return true;
  }
  finishRun(run, "done", 0);
  return true;
}

async function executeRun(run: ActiveRun): Promise<void> {
  if (run.adoptExternal) {
    const adopted = await adoptExternalBuild(run);
    if (adopted) return;
    if (run.controller.signal.aborted) {
      finishRun(run, "cancelled", null);
      return;
    }
  }
  if (run.prepare) {
    emitOutput(run, "stdout", `[Larry] ${run.command} — checking build…\n`);
    try {
      const executable = await run.prepare(run.controller.signal);
      if (run.controller.signal.aborted) { finishRun(run, "cancelled", null); return; }
      run.executable = executable;
      emitOutput(run, "stdout", `[Larry] Starting ${executable.file}\n`);
    } catch (error) {
      emitOutput(run, "stderr", `${error instanceof Error ? error.message : String(error)}\n`);
      finishRun(run, run.controller.signal.aborted ? "cancelled" : "failed", null);
      return;
    }
  }
  const result = await execShellProcess({
    ...(run.executable ? { executable: run.executable } : {}),
    command: run.command,
    cwd: run.cwd,
    timeoutMs: run.timeoutMs,
    signal: run.controller.signal,
    env: run.envVars,
    onOutput: (chunk, stream) => emitOutput(run, stream, chunk),
  });
  switch (result.status) {
    case "done":
      if (result.exitCode !== 0 && run.task === "build") {
        emitOutput(run, "stderr", `\n${ubtFailureHint(run.buffer)}\n`);
      }
      if (result.exitCode === 0 && run.openAfter) {
        emitOutput(run, "stdout", `\n[Larry] ${run.task} succeeded — opening ${run.openAfter}\n`);
        void shell.openPath(run.openAfter).catch((err) => {
          console.error(`[devtasks] openPath(${run.openAfter}) failed: ${err}`);
        });
      }
      finishRun(run, result.exitCode === 0 ? "done" : "failed", result.exitCode);
      return;
    case "timeout":
      emitOutput(run, "stderr", `\nTask timed out after ${Math.round(run.timeoutMs / 1000)}s\n`);
      finishRun(run, "timeout", null);
      return;
    case "cancelled":
      finishRun(run, "cancelled", null);
      return;
    case "spawn-error":
      if (result.errorMessage) {
        emitOutput(run, "stderr", `${result.errorMessage}\n`);
      }
      finishRun(run, "spawn-error", null);
      return;
  }
}

export type RunDevTaskResult =
  | { ok: true; runId: string; command: string }
  | { ok: false; message: string; runId?: string };

export type RunDevTaskOptions = {
  executable?: { file: string; args: string[] };
  definition: DevTaskDef;
  buildIdentity?: string;
  engineRoot?: string;
  adoptExternalBuild?: boolean;
  prepare?: (signal: AbortSignal) => Promise<{ file: string; args: string[] }>;
};

export async function runDevTask(
  webContents: WebContents | null,
  workspacePath: string,
  task: string,
  options?: RunDevTaskOptions,
): Promise<RunDevTaskResult> {
  const config = await readEffectiveDevTasks(workspacePath);
  if (!config.ok) return { ok: false, message: config.message };
  let def = options?.definition ?? config.tasks[task];
  if (task === PRE_BUILD_TASK_ID) {
    if (!config.preBuild) return { ok: false, message: "Configure preBuild in .larry/tasks.json" };
    const build = config.origins.build === "file" ? config.tasks.build : undefined;
    def = {
      command: config.preBuild,
      cwd: build?.cwd ?? workspacePath,
      timeoutMs: build?.timeoutMs ?? DEV_TASK_DEFAULT_TIMEOUT_MS,
      env: build?.env ?? {},
    };
  }
  const buildIdentity = options?.buildIdentity ?? config.buildIdentity;
  const engineRoot = options?.engineRoot ?? config.engineRoot;
  if (task === "build" && !options && config.unrealError) return { ok: false, message: config.unrealError };
  if (!def) {
    const extra = config.unrealError ? ` (${config.unrealError})` : "";
    return {
      ok: false,
      message: `Task "${task}" is not defined in .larry/tasks.json — open the gear menu to configure${extra}`,
    };
  }

  const key = taskKey(workspacePath, task);
  if ((task === "build" || task === "generate") && engineRoot) {
    const active = [...runs.values()].find(r =>
      r.status === "running" && (r.task === "build" || r.task === "generate") &&
      r.engineRoot && normalizedPath(r.engineRoot) === normalizedPath(engineRoot));
    if (active) return { ok: false, message: "A build or project-file generation is already running for this engine. Wait for it to finish and try again", runId: active.runId };
  }
  const activeId = activeByTask.get(key);
  if (activeId) {
    const active = runs.get(activeId);
    if (active) {
      return {
        ok: false,
        message: `Task "${task}" is already running`,
        runId: activeId,
      };
    }
    activeByTask.delete(key);
  }

  const command = task === "build"
    ? prependPreBuild(config.preBuild, def.command)
    : def.command;
  const runId = randomUUID();
  const run: ActiveRun = {
    ...(options?.executable ? { executable: options.executable } : {}),
    ...(buildIdentity ? { buildIdentity } : {}),
    ...(engineRoot ? { engineRoot } : {}),
    ...(options?.prepare ? { prepare: options.prepare } : {}),
    runId,
    task,
    workspacePath,
    command,
    status: "running",
    exitCode: null,
    startedAt: Date.now(),
    durationMs: null,
    buffer: "",
    bufferTruncated: false,
    progress: null,
    failureHint: null,
    cwd: def.cwd,
    timeoutMs: def.timeoutMs,
    envVars: def.env,
    openAfter: def.openAfter ?? null,
    adoptExternal:
      task === "build" &&
      (options?.adoptExternalBuild === true || (!options && config.debugKind === "unreal")),
    externalPid: null,
    controller: new AbortController(),
    webContents,
    streamChars: 0,
    streamTruncated: false,
    progressParser:
      task === "build" && config.debugKind === "unreal"
        ? createUbtProgressParser()
        : null,
    progressSamples: [],
    lastProgressEmitAt: 0,
    lastProgressPhase: null,
    pausesIndexing: taskPausesIndexing(task),
  };
  runs.set(runId, run);
  activeByTask.set(key, runId);
  pauseIndexing(run);
  send(webContents, "devtask:output", {
    runId, task, workspacePath, command, stream: "stdout", text: "",
  } satisfies DevTaskOutputEvent);
  maybeEmitProgress(run, true);
  void executeRun(run);
  return { ok: true, runId, command };
}

export function revealDevTaskRun(runId: string): boolean {
  const run = runs.get(runId);
  if (!run || run.status !== "running") return false;
  send(run.webContents, "devtask:output", {
    runId: run.runId,
    task: run.task,
    workspacePath: run.workspacePath,
    command: run.command,
    stream: "stdout",
    text: "",
    reveal: true,
  } satisfies DevTaskOutputEvent);
  return true;
}

export function stopDevTask(runId: string): { ok: boolean } {
  const run = runs.get(runId);
  if (!run || run.status !== "running") return { ok: false };
  if ((run.task === "build" || run.task === "generate") && (run.externalPid || findUproject(run.workspacePath))) {
    emitOutput(
      run,
      "stdout",
      "[Larry] Stopping the Unreal build and any compiler still running for this project.\n",
    );
    void forceStopWorkspaceBuild(run.workspacePath, run.externalPid).catch((error) => {
      console.error("[devtasks] failed to stop the Unreal build", error);
    });
  }
  run.controller.abort();
  return { ok: true };
}

export function getDevTaskState(workspacePath: string, buildIdentity?: string): DevTaskStateResult {
  const active: DevTaskRunSnapshot[] = [];
  const last: Record<string, DevTaskRunSnapshot> = {};
  const wsNorm = normalizedPath(workspacePath);
  for (const run of runs.values()) {
    if (normalizedPath(run.workspacePath) !== wsNorm) continue;
    if (run.status === "running") active.push(publicSnapshot(run));
  }
  for (const [key, runId] of lastByTask) {
    if (!key.startsWith(`${wsNorm}|`)) continue;
    const run = runs.get(runId);
    if (run) last[key.slice(wsNorm.length + 1)] = publicSnapshot(run);
  }
  if (buildIdentity) {
    delete last.build;
    for (const run of runs.values()) if (normalizedPath(run.workspacePath) === wsNorm && run.task === "build" && run.buildIdentity === buildIdentity && run.status !== "running") {
      if (!last.build || last.build.startedAt < run.startedAt) last.build = publicSnapshot(run);
    }
  }
  return { ok: true, active, last, buildGate: buildAllowsLaunch(last.build) };
}

export function registerDevTaskIpc(): void {
  ipcMain.handle("devtask:config", async (_event, workspacePath: unknown) => {
    const ws = typeof workspacePath === "string" ? workspacePath : "";
    if (!ws.trim()) return { ok: false, message: "workspacePath is required" };
    const config = await readEffectiveDevTasks(ws);
    if (!config.ok) return { ok: false, message: config.message };
    const tasks = Object.entries(config.tasks).map(([id, def]) => {
      const origin = config.origins[id];
      return origin ? { id, command: def.command, origin } : { id, command: def.command };
    });
    if (config.preBuild) tasks.push({ id: PRE_BUILD_TASK_ID, command: config.preBuild });
    return {
      ok: true,
      unrealError: config.unrealError,
      debugSupported: config.debugSupported,
      debugKind: config.debugKind,
      tasks,
    };
  });

  ipcMain.handle(
    "devtask:run",
    async (
      event,
      workspacePath: unknown,
      task: unknown,
    ): Promise<RunDevTaskResult | { ok: false; message: string }> => {
      const ws = typeof workspacePath === "string" ? workspacePath : "";
      const taskId = typeof task === "string" ? task : "";
      if (!ws.trim() || !taskId.trim()) {
        return { ok: false, message: "workspacePath and task are required" };
      }
      return runDevTask(event.sender, ws, taskId);
    },
  );

  ipcMain.handle("devtask:stop", (_event, runId: unknown) => {
    return stopDevTask(typeof runId === "string" ? runId : "");
  });

  ipcMain.handle("devtask:state", (_event, workspacePath: unknown) => {
    const ws = typeof workspacePath === "string" ? workspacePath : "";
    return getDevTaskState(ws);
  });
}
