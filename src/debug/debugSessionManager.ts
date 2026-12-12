import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { WebContents } from "electron";
import {
  awaitDevTaskRun,
  getDevTaskState,
  runDevTask,
  stopDevTask,
} from "../main/devTasks.js";
import { resolveUnrealLaunchContext, UNREAL_UBT_TIMEOUT_MS } from "../unreal/launchContext.js";
import { selectedUnrealBuild } from "../unreal/workspace.js";
import { unrealExecutable, unrealBuildInvocation } from "../unreal/executionPlan.js";
import { findMatchingUnrealProcess } from "../unreal/processIdentity.js";
import { claimUnrealActivity } from "../unreal/activity.js";
import { mcpManager } from "../mcp/manager.js";
import type { UnrealLaunchContext } from "../unreal/launchContext.js";
import { listGameEditorShlibs } from "../unreal/gameModules.js";
import { findSourceNewerThan } from "../unreal/buildStaleness.js";
import { ubtFailureHint } from "../unreal/ubtLog.js";
import { resolveElectronLaunchContext } from "../electron/launchContext.js";
import type { ElectronLaunchContext } from "../electron/launchContext.js";
import { electronSpawnPlan } from "../electron/recipes.js";
import { breakpointLane } from "../electron/breakpointLane.js";
import { resolveWebLaunchContext } from "../web/launchContext.js";
import type { WebLaunchContext } from "../web/launchContext.js";
import { chromeSpawnPlan, webServerSpawnPlan } from "../web/recipes.js";
import { webBreakpointLane } from "../web/breakpointLane.js";
import {
  parseAddressInUsePort,
  parseDevServerUrl,
  toChromePageUrl,
  waitForDevServerUrl,
} from "../web/devServerUrl.js";
import { isCdpRecipe, type DebugRecipe } from "./debugCopy.js";
import { sameDebugWorkspace } from "./debugWorkspace.js";
import {
  AssertSkipGuard,
  assertStopSignature,
  benignDebuggeeStop,
  matchAssertStopEvent,
  matchAssertStopFrames,
  shouldInspectFramesForAssert,
  type AssertStopMatch,
} from "./stopFilter.js";
import type { DebugAdapterProbe } from "./adapterProbe.js";
import {
  DebugSession,
  type DebugConsoleEntry,
  type LineBreakpoint,
  type SourceBreakpoint,
} from "./dapSession.js";
import { CdpClient } from "./cdpClient.js";
import { ElectronCdpSession } from "./electronCdpSession.js";
import {
  isBenignDebuggeeStderr,
  parseNodeInspectorWebSocketUrl,
  pageSessionLabel,
  rendererSessionLabel,
  shouldAttachPage,
  waitForNodeInspector,
  watchCdpPages,
  type CdpTargetInfo,
} from "./cdpDiscover.js";
import { shouldStealDebugFocus } from "./debugFocus.js";
import {
  pidsListeningOnPort,
  terminateLaunchedProcess,
} from "./killProcessTree.js";
import {
  httpUrlsForListenPorts,
  listenTcpPortsForProcessTree,
} from "./listenPorts.js";
import { allocateInspectPorts } from "./ports.js";
import {
  focusProcessMainWindow,
  waitForProcessMainWindow,
} from "./waitForMainWindow.js";
import type {
  DapStackFrame,
  DapStoppedEvent,
  DapThread,
  DapVariable,
} from "./dapTypes.js";

export type { DebugRecipe };

export type DebugRuntimeStatus =
  | "idle"
  | "building"
  | "starting"
  | "running"
  | "stopped"
  | "error";

export type DebugTargetKind = "lldb" | "node" | "chrome";

export type DebugTarget = {
  id: string;
  kind: DebugTargetKind;
  label: string;
  status: "starting" | "running" | "stopped" | "ended";
  stoppedReason?: string;
  threadCount?: number;
};

export type DebugSnapshot = {
  workspacePath: string;
  status: DebugRuntimeStatus;
  recipe?: DebugRecipe;
  adapterPath?: string;
  adapterVersion?: string;
  pdbModuleAllowlist?: string[];
  program?: string;
  stopped?: DapStoppedEvent;
  threads?: DapThread[];
  selectedThreadId?: number;
  selectedFrameId?: number;
  stack: DapStackFrame[];
  locals: DapVariable[];
  error?: string;
  progressText?: string;
  console?: DebugConsoleEntry[];
  targets?: DebugTarget[];
  selectedTargetId?: string;
  skipAsserts?: boolean;
  skippedAssertCount?: number;
};

export type DebugStartRequest = {
  buildId?: string;
  workspacePath: string;
  breakpoints: SourceBreakpoint[];
  autoBuild?: boolean;
  replaceExisting?: boolean;
};

export type DebugOutputEvent = {
  workspacePath: string;
  entries: DebugConsoleEntry[];
};

type DebugStartFailure = {
  ok: false;
  message: string;
  cancelled?: true;
  buildFailed?: true;
  snapshot?: DebugSnapshot;
};

export type DebugStartResult =
  | { ok: true; snapshot: DebugSnapshot }
  | DebugStartFailure;

export type DebugEvaluateResult =
  | {
      ok: true;
      result: string;
      type?: string;
      variablesReference: number;
    }
  | { ok: false; message: string };

export type DebugVariablesResult =
  | { ok: true; variables: DapVariable[] }
  | { ok: false; message: string };

export type DebugCommand =
  | "pause"
  | "continue"
  | "next"
  | "stepIn"
  | "stepOut"
  | "stop";

export type ResolveDebugAdapter = (
  owner: WebContents,
) => Promise<DebugAdapterProbe | null>;

export type DebugStoppedHandler = (owner: WebContents) => void;

type ElectronTargetSlot = {
  id: string;
  kind: "node" | "chrome";
  label: string;
  status: "starting" | "running" | "stopped" | "ended";
  runtime: ElectronCdpSession;
  offStopped: () => void;
  offResumed: () => void;
  offEnded: () => void;
  offConsole: () => void;
  stopped?: DapStoppedEvent;
  lastStopWasAssert?: boolean;
};

type Active = {
  owner: WebContents;
  recipe: DebugRecipe;
  session: DebugSession | null;
  snapshot: DebugSnapshot;
  debuggee?: ReturnType<typeof spawn>;
  editorPid?: number;
  editorExitWatch?: ReturnType<typeof setInterval>;
  attachment?: AbortController;
  attachmentDone?: Promise<void>;
  unrealRelease?: () => void;
  offOwnerDestroyed?: () => void;
  chromeDebuggee?: ReturnType<typeof spawn>;
  offStopped: () => void;
  offTerminated: () => void;
  offExited: () => void;
  pendingBreakpoints: Map<string, LineBreakpoint[]>;
  consoleQueue: DebugConsoleEntry[];
  consoleFlush: ReturnType<typeof setTimeout> | null;
  projectRoot?: string;
  inspectPort?: number;
  remoteDebugPort?: number;
  targets: Map<string, ElectronTargetSlot>;
  selectedTargetId: string | null;
  rendererWatch: CdpClient | null;
  seenRendererIds: Set<string>;
  discoveredInspectUrl?: string;
  discoveredPageUrl?: string;
  portInUse?: number;
  skippedAssertCount: number;
  assertSkipGuard: AssertSkipGuard;
  lastStopWasAssert: boolean;
  loggedBenignCodes: Set<string>;
};

const MAX_CONSOLE_ENTRIES = 3_000;
const CONSOLE_FLUSH_MS = 120;

function groupBreakpoints(
  breakpoints: SourceBreakpoint[],
): Array<[string, LineBreakpoint[]]> {
  const map = new Map<string, LineBreakpoint[]>();
  for (const bp of breakpoints) {
    const lines = map.get(bp.path) ?? [];
    lines.push(
      bp.condition
        ? { line: bp.line, condition: bp.condition }
        : { line: bp.line },
    );
    map.set(bp.path, lines);
  }
  return [...map];
}

const ATTACH_SETTLE_MS = 2_000;
const EDITOR_EARLY_EXIT_WINDOW_MS = 1_500;
const EDITOR_EXIT_POLL_MS = 500;
const ATTACHMENT_DISPOSE_TIMEOUT_MS = 5_000;
const STOPPED_TASK_WAIT_MS = 3_000;

function waitUpTo(promise: Promise<unknown>, timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    timer.unref?.();
    promise.then(done, done);
  });
}

function processHasExited(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

export class DebugSessionManager {
  private readonly owners = new Map<number, WebContents>();
  private readonly snapshots = new Map<number, DebugSnapshot>();
  private readonly buildWaits = new Map<number, AbortController>();
  private readonly sessions = new Map<number, Active>();
  private readonly builds = new Map<number, string>();
  private readonly activeStarts = new Map<
    number,
    { workspacePath: string; abort: AbortController; done: Promise<void> }
  >();
  private readonly attachEpoch = new Map<number, number>();
  private readonly ending = new Map<number, Promise<void>>();
  private skipAssertsEnabled = false;

  constructor(
    private readonly resolveDebugAdapter: ResolveDebugAdapter,
    private readonly onStopped?: DebugStoppedHandler,
    private readonly onSessionEnded?: (ownerId: number) => void,
    private readonly shouldPrecompile: () => Promise<boolean> = async () => true,
  ) {}

  private rememberOwner(owner: WebContents): void {
    if (owner.isDestroyed()) return;
    if (this.owners.get(owner.id) === owner) return;
    this.owners.set(owner.id, owner);
    owner.once("destroyed", () => {
      if (this.owners.get(owner.id) === owner) this.owners.delete(owner.id);
    });
  }

  private withAssertState(ownerId: number, snapshot: DebugSnapshot): DebugSnapshot {
    const skippedAssertCount = this.sessions.get(ownerId)?.skippedAssertCount ?? 0;
    if (
      snapshot.skipAsserts === this.skipAssertsEnabled &&
      snapshot.skippedAssertCount === skippedAssertCount
    ) {
      return snapshot;
    }
    return {
      ...snapshot,
      skipAsserts: this.skipAssertsEnabled,
      skippedAssertCount,
    };
  }

  skipAsserts(): boolean {
    return this.skipAssertsEnabled;
  }

  skippedAssertCount(owner?: WebContents): number {
    if (!owner) return 0;
    return this.sessions.get(owner.id)?.skippedAssertCount ?? 0;
  }

  syncSkipAsserts(enabled: boolean): void {
    const next = enabled === true;
    const changed = this.skipAssertsEnabled !== next;
    this.skipAssertsEnabled = next;
    for (const active of this.sessions.values()) {
      active.assertSkipGuard.reset();
      const updated = this.withAssertState(active.owner.id, active.snapshot);
      if (changed || updated !== active.snapshot) {
        active.snapshot = updated;
        this.emit(active.owner, updated);
      }
    }
    for (const [ownerId, owner] of this.owners) {
      if (this.sessions.has(ownerId) || owner.isDestroyed()) continue;
      const base = this.snapshots.get(ownerId) ?? {
        workspacePath: "",
        status: "idle" as const,
        stack: [],
        locals: [],
      };
      const updated = this.withAssertState(ownerId, base);
      if (changed || updated !== base) this.emit(owner, updated);
    }
  }

  async setSkipAsserts(
    enabled: boolean,
    options: { owner?: WebContents; resumeIfPaused?: boolean } = {},
  ): Promise<{ enabled: boolean; skippedAssertCount: number; resumed: boolean }> {
    if (options.owner) this.rememberOwner(options.owner);
    this.syncSkipAsserts(enabled);
    let resumed = false;
    const owner = options.owner;
    if (this.skipAssertsEnabled && options.resumeIfPaused && owner) {
      const active = this.sessions.get(owner.id);
      if (active && active.snapshot.status === "stopped") {
        if (isCdpRecipe(active.recipe)) {
          const slot = this.focusedElectron(active);
          if (slot?.status === "stopped" && slot.lastStopWasAssert) {
            slot.lastStopWasAssert = false;
            active.lastStopWasAssert = false;
            active.skippedAssertCount += 1;
            this.appendConsole(active, {
              timestamp: Date.now(),
              direction: "receive",
              text: `${slot.label} │ Resumed paused assert automatically`,
            });
            const result = await this.command(owner, "continue");
            resumed = result.ok;
            if (!result.ok) {
              active.skippedAssertCount -= 1;
              slot.lastStopWasAssert = true;
              active.lastStopWasAssert = true;
              this.syncElectronSnapshot(active);
            }
          }
        } else if (active.session && active.lastStopWasAssert) {
          active.lastStopWasAssert = false;
          active.skippedAssertCount += 1;
          this.appendConsole(active, {
            timestamp: Date.now(),
            direction: "receive",
            text: "Resumed paused assert automatically",
          });
          const result = await this.command(owner, "continue");
          resumed = result.ok;
          if (!result.ok) {
            active.skippedAssertCount -= 1;
            active.lastStopWasAssert = true;
            active.snapshot = this.withAssertState(owner.id, active.snapshot);
            this.emit(owner, active.snapshot);
          }
        }
      }
    }
    return {
      enabled: this.skipAssertsEnabled,
      skippedAssertCount: this.skippedAssertCount(owner),
      resumed,
    };
  }

  state(owner: WebContents): DebugSnapshot {
    this.rememberOwner(owner);
    const snapshot =
      this.sessions.get(owner.id)?.snapshot ?? this.snapshots.get(owner.id) ?? {
        workspacePath: "",
        status: "idle" as const,
        stack: [],
        locals: [],
      };
    return this.withAssertState(owner.id, snapshot);
  }

  private bumpEpoch(ownerId: number, except?: AbortController): number {
    const next = (this.attachEpoch.get(ownerId) ?? 0) + 1;
    this.attachEpoch.set(ownerId, next);
    const current = this.activeStarts.get(ownerId);
    if (current && current.abort !== except) current.abort.abort();
    return next;
  }

  private async claimUnrealDebugActivity(
    workspacePath: string,
    replaceExisting: boolean,
    signal: AbortSignal,
  ): Promise<(() => void) | null> {
    const immediate = claimUnrealActivity(workspacePath);
    if (immediate || !replaceExisting || signal.aborted) return immediate;
    const activeRun = getDevTaskState(workspacePath).active.find((run) => run.task === "run");
    if (!activeRun) return null;
    stopDevTask(activeRun.runId);
    await waitUpTo(awaitDevTaskRun(activeRun.runId, signal), STOPPED_TASK_WAIT_MS);
    if (signal.aborted) return null;
    try {
      await delay(0, undefined, { signal });
    } catch {
      return null;
    }
    return claimUnrealActivity(workspacePath);
  }

  async start(
    owner: WebContents,
    request: DebugStartRequest,
    onStarting?: () => void,
  ): Promise<DebugStartResult> {
    const workspacePath = typeof request?.workspacePath === "string" ? request.workspacePath.trim() : "";
    if (!workspacePath) return { ok: false, message: "workspacePath is required" };
    const replaceExisting = request.replaceExisting === true;
    let entryEpoch = this.attachEpoch.get(owner.id) ?? 0;
    while (true) {
      const inflight = this.activeStarts.get(owner.id);
      if (!inflight) break;
      if (inflight.abort.signal.aborted && !replaceExisting) {
        await inflight.done;
        if (this.startWasCancelled(owner, entryEpoch)) return this.cancelledStart();
        continue;
      }
      if (!replaceExisting) {
        if (!sameDebugWorkspace(inflight.workspacePath, workspacePath)) {
          return {
            ok: false,
            message: `A debug session is already starting in ${inflight.workspacePath}. Stop it in the Debug panel before starting another project.`,
            snapshot: this.state(owner),
          };
        }
        return { ok: false, message: "Debug is already starting", snapshot: this.state(owner) };
      }
      entryEpoch = this.bumpEpoch(owner.id);
      if (!this.sessions.has(owner.id) && !this.ending.has(owner.id)) {
        this.onSessionEnded?.(owner.id);
      }
      await this.stopCurrent(owner, { bumpEpoch: false, awaitStart: inflight.done });
      if (this.startWasCancelled(owner, entryEpoch)) return this.cancelledStart();
    }
    let launchEpoch: number | undefined;
    const clearFailedLaunch = () => {
      if (launchEpoch !== undefined && !this.startWasCancelled(owner, launchEpoch)) {
        this.onSessionEnded?.(owner.id);
      }
    };
    let markDone!: () => void;
    const done = new Promise<void>((resolve) => { markDone = resolve; });
    const startAbort = new AbortController();
    const currentStart = { workspacePath, abort: startAbort, done };
    this.activeStarts.set(owner.id, currentStart);
    try {
      const previous = this.sessions.get(owner.id);
      if (previous && this.hasExited(previous)) await this.finish(previous);
      const ending = this.ending.get(owner.id);
      if (ending) await ending;
      if (this.startWasCancelled(owner, entryEpoch)) return this.cancelledStart();
      const active = this.sessions.get(owner.id);
      if (active && !replaceExisting && !sameDebugWorkspace(active.snapshot.workspacePath, workspacePath)) {
        return {
          ok: false,
          message: `A debug session is already active in ${active.snapshot.workspacePath}. Stop it in the Debug panel before starting another project.`,
          snapshot: active.snapshot,
        };
      }
      const result = await this.startInner(owner, workspacePath, request, startAbort, (epoch) => {
        launchEpoch = epoch;
        onStarting?.();
      });
      if (!result.ok) clearFailedLaunch();
      return result;
    } catch (error) {
      if (this.startWasCancelled(owner, launchEpoch ?? entryEpoch)) {
        return this.cancelledStart();
      }
      const message = error instanceof Error ? error.message : String(error);
      this.emit(owner, { workspacePath, status: "error", error: message, stack: [], locals: [] });
      clearFailedLaunch();
      return { ok: false, message };
    } finally {
      if (this.activeStarts.get(owner.id) === currentStart) {
        this.activeStarts.delete(owner.id);
      }
      this.builds.delete(owner.id);
      markDone();
    }
  }

  private async startInner(
    owner: WebContents,
    workspacePath: string,
    request: DebugStartRequest,
    startAbort: AbortController,
    onStarting: (epoch: number) => void,
  ): Promise<DebugStartResult> {
    const cleanup = this.stopCurrent(owner, { exceptAbort: startAbort });
    const startEpoch = this.attachEpoch.get(owner.id) ?? 0;
    await cleanup;
    if (this.startWasCancelled(owner, startEpoch)) return this.cancelledStart();
    onStarting(startEpoch);

    let unrealRelease: (() => void) | undefined;
    const takeUnrealRelease = (): (() => void) | undefined => {
      const owned = unrealRelease;
      unrealRelease = undefined;
      return owned;
    };
    try {
      const choice = await selectedUnrealBuild(workspacePath, request.buildId);
      if (this.startWasCancelled(owner, startEpoch)) return this.cancelledStart();
      if (choice) {
        if (choice.debugReason) return { ok: false, message: choice.debugReason };
        const release = await this.claimUnrealDebugActivity(
          workspacePath,
          request.replaceExisting === true,
          startAbort.signal,
        );
        if (this.startWasCancelled(owner, startEpoch)) {
          release?.();
          return this.cancelledStart();
        }
        if (!release) return { ok: false, message: "This project is already running or debugging" };
        unrealRelease = release;
        return await this.startUnreal(owner, workspacePath, { ...request, buildId: choice.id }, {
          uproject: choice.uproject ?? "", projectRoot: choice.projectRoot, uprojectBase: choice.target,
          engineRoot: choice.engineRoot, editorTarget: choice.target, editorExe: await unrealExecutable(choice) ?? choice.output ?? "",
          buildBat: "", platform: choice.platform, configuration: choice.configuration,
          ubtCommand: choice.command, cwd: choice.engineRoot, timeoutMs: UNREAL_UBT_TIMEOUT_MS,
          buildIdentity: choice.id, targetType: choice.targetType,
          ...(choice.skipBuild ? { skipBuild: true } : {}),
          ...(choice.managedAdapter ? { managedAdapter: choice.managedAdapter } : {}),
        }, startEpoch, startAbort.signal, takeUnrealRelease);
      }

      const ue = await resolveUnrealLaunchContext(workspacePath);
      if (this.startWasCancelled(owner, startEpoch)) return this.cancelledStart();
      if (ue.ok) {
        return await this.startUnreal(owner, workspacePath, request, ue.context, startEpoch, startAbort.signal);
      }
      if (ue.code !== "not_unreal") {
        return { ok: false, message: ue.message };
      }
      const electron = await resolveElectronLaunchContext(workspacePath);
      if (this.startWasCancelled(owner, startEpoch)) return this.cancelledStart();
      if (electron.ok) {
        return await this.startElectron(owner, workspacePath, request, electron.context, startEpoch);
      }
      if (electron.code !== "not_electron") {
        return { ok: false, message: electron.message };
      }
      const web = await resolveWebLaunchContext(workspacePath);
      if (this.startWasCancelled(owner, startEpoch)) return this.cancelledStart();
      if (web.ok) {
        return await this.startWeb(owner, workspacePath, request, web.context, startEpoch);
      }
      if (web.code !== "not_web") {
        return { ok: false, message: web.message };
      }
      return {
        ok: false,
        message:
          "No Unreal (.uproject), Electron, or Node web app found in this workspace",
      };
    } finally {
      takeUnrealRelease()?.();
    }
  }

  private startWasCancelled(owner: WebContents, epoch: number): boolean {
    return owner.isDestroyed() || (this.attachEpoch.get(owner.id) ?? 0) !== epoch;
  }

  private cancelledStart(): DebugStartFailure {
    return { ok: false, cancelled: true, message: "Debug cancelled" };
  }

  private async startUnreal(
    owner: WebContents,
    workspacePath: string,
    request: DebugStartRequest,
    context: UnrealLaunchContext,
    expectedEpoch?: number,
    startSignal?: AbortSignal,
    takeUnrealRelease?: () => (() => void) | undefined,
  ): Promise<DebugStartResult> {
    const startEpoch = expectedEpoch ?? this.attachEpoch.get(owner.id) ?? 0;
    const cancelled = () => this.startWasCancelled(owner, startEpoch);
    const cancelledResult = this.cancelledStart();
    if (cancelled()) return cancelledResult;
    const base: DebugSnapshot = {
      workspacePath,
      recipe: "unreal",
      status: "building",
      program: context.editorExe,
      progressText: `${context.editorTarget} · ${context.configuration} · ${context.platform} · see the Build tab`,
      stack: [],
      locals: [],
    };

    const precompile = !context.skipBuild && await this.shouldPrecompile();
    if (cancelled()) return cancelledResult;
    if (precompile) {
      const built = await this.ensureBuild(owner, workspacePath, base, request, startEpoch);
      if (cancelled()) return cancelledResult;
      if (!built.ok) {
        this.emit(owner, {
          ...base,
          status: built.cancelled ? "idle" : "error",
          ...(built.cancelled ? {} : { error: built.message }),
        });
        return built;
      }
    }

    const selecting: DebugSnapshot = {
      ...base,
      status: "starting",
      progressText: context.managedAdapter ? "Checking .NET debugger…" : "Checking lldb-dap…",
    };
    this.emit(owner, selecting);
    const adapter = context.managedAdapter ? { ok: true as const, path: context.managedAdapter.path, version: "coreclr" } : await this.resolveDebugAdapter(owner);
    if (cancelled()) return cancelledResult;
    if (!adapter) {
      this.emit(owner, { ...selecting, status: "idle" });
      return {
        ok: false,
        cancelled: true,
        message: "lldb-dap selection cancelled",
      };
    }
    if (!adapter.ok) {
      this.emit(owner, {
        ...selecting,
        status: "error",
        error: adapter.message,
      });
      return { ok: false, message: adapter.message };
    }
    const usePdbAllowlist = "capabilities" in adapter
      && Array.isArray(adapter.capabilities)
      && adapter.capabilities.includes("pdbModuleAllowlist")
      && !("stock" in adapter && adapter.stock);

    if (context.buildIdentity) {
      const choice = await selectedUnrealBuild(workspacePath, context.buildIdentity);
      if (choice) context.editorExe = await unrealExecutable(choice) ?? context.editorExe;
    }
    if (cancelled()) return cancelledResult;

    if (!existsSync(context.editorExe)) {
      const message = `Unreal Editor executable not found: ${context.editorExe}`;
      this.emit(owner, { ...base, status: "error", error: message });
      return { ok: false, message };
    }

    const starting: DebugSnapshot = {
      ...selecting,
      program: context.editorExe,
      progressText: `Starting ${context.editorTarget}…`,
    };
    this.emit(owner, starting);

    let debuggee: ReturnType<typeof spawn> | undefined;
    const isEditor = !context.targetType || context.targetType === "Editor";
    const spawnEditor = async (): Promise<number> => {
      debuggee = spawn(
        context.editorExe,
        [...(context.uproject ? [context.uproject] : []), "-skipcompile", "-WaitForAttachNoBreak"],
        {
          cwd: dirname(context.editorExe),
          stdio: "ignore",
          windowsHide: false,
        },
      );
      const child = debuggee;
      let spawnError: Error | null = null;
      child.once("error", error => { spawnError = error; });
      if (!child.pid) {
        child.kill();
        throw new Error("Failed to start Unreal Editor");
      }
      await new Promise<void>((resolve) => {
        const done = (): void => {
          clearTimeout(timer);
          child.off("exit", done);
          child.off("error", done);
          startSignal?.removeEventListener("abort", done);
          resolve();
        };
        if (startSignal?.aborted) {
          resolve();
          return;
        }
        const timer = setTimeout(done, EDITOR_EARLY_EXIT_WINDOW_MS);
        child.once("exit", done);
        child.once("error", done);
        startSignal?.addEventListener("abort", done, { once: true });
      });
      if (cancelled()) { await terminateLaunchedProcess(child); throw new Error("Debug cancelled"); }
      if (spawnError) { await terminateLaunchedProcess(child); throw spawnError; }
      if (child.exitCode != null || child.signalCode != null) {
        throw new Error("Unreal Editor exited immediately");
      }
      return child.pid;
    };
    try {
      const existingPid = isEditor ? await findMatchingUnrealProcess(context.editorExe, context.uproject) : null;
      if (cancelled()) return cancelledResult;
      let pid: number | undefined;
      if (existingPid && !processHasExited(existingPid)) {
        const existing = await waitForProcessMainWindow({
          pid: existingPid,
          timeoutMs: 15_000,
          ...(startSignal ? { signal: startSignal } : {}),
        });
        if (cancelled()) return cancelledResult;
        if (existing !== "exited" && !processHasExited(existingPid)) {
          if (existing !== "ready") {
            throw new Error("The project's Editor is not ready. Wait or close that instance before trying again");
          }
          pid = existingPid;
        }
      }
      if (!pid && isEditor) pid = await spawnEditor();
      if (cancelled()) { await terminateLaunchedProcess(debuggee); return cancelledResult; }
      if (isEditor) mcpManager.nudgeReconnect();
      const shlibs = isEditor && !context.managedAdapter ? listGameEditorShlibs(context.projectRoot, {
        configuration: context.configuration,
        platform: context.platform,
        sourcePaths: request.breakpoints.map((breakpoint) => breakpoint.path),
      }) : [];
      const snapshot: DebugSnapshot = {
        ...starting,
        status: "running",
        adapterPath: adapter.path,
        ...(adapter.version
          ? { adapterVersion: adapter.version }
          : {}),
        ...(usePdbAllowlist ? { pdbModuleAllowlist: shlibs } : {}),
        progressText: !pid ? `Starting ${context.editorTarget} with debugger…` :
          shlibs.length > 0
            ? `Editor running · attaching debugger (${shlibs.length} game modules)…`
            : usePdbAllowlist
              ? "Editor running · attaching debugger (no game DLLs found)…"
              : "Editor running · attaching debugger…",
        console: [
          {
            timestamp: Date.now(),
            direction: "receive",
            text: `${pid ? `Unreal process ${pid} ready` : `Launch ${context.editorTarget}`}; adapter ${
              adapter.path
            }${adapter.version ? ` (${adapter.version})` : ""}`,
          },
          {
            timestamp: Date.now(),
            direction: "receive" as const,
            text: usePdbAllowlist
              ? `PDB module allowlist: ${shlibs.length} module(s)`
              : shlibs.length > 0
                ? `Game modules: ${shlibs.length} (symbols load on demand)`
                : "No project game modules — symbols load on demand",
          },
          ...(usePdbAllowlist ? shlibs.map((name) => ({
            timestamp: Date.now(),
            direction: "receive" as const,
            text: `Symbol status: ${name} — PDB allowed`,
          })) : []),
        ],
      };
      const ownedRelease = takeUnrealRelease?.();
      const active: Active = {
        owner,
        recipe: "unreal",
        session: null,
        snapshot,
        ...(ownedRelease ? { unrealRelease: ownedRelease } : {}),
        ...(debuggee ? { debuggee } : {}),
        ...(pid ? { editorPid: pid } : {}),
        offStopped: () => undefined,
        offTerminated: () => undefined,
        offExited: () => undefined,
        pendingBreakpoints: new Map(),
        consoleQueue: [],
        consoleFlush: null,
        targets: new Map(),
        selectedTargetId: null,
        rendererWatch: null,
        seenRendererIds: new Set(),
        skippedAssertCount: 0,
        assertSkipGuard: new AssertSkipGuard(),
        lastStopWasAssert: false,
        loggedBenignCodes: new Set(),
      };
      this.trackSession(active);
      if (debuggee) {
        debuggee.once("exit", () => { void this.finish(active); });
      } else if (pid) {
        const editorPid = pid;
        active.editorExitWatch = setInterval(() => {
          if (processHasExited(editorPid)) void this.finish(active);
        }, EDITOR_EXIT_POLL_MS);
        active.editorExitWatch.unref();
      }
      this.emit(owner, snapshot);
      const epoch = this.attachEpoch.get(owner.id) ?? 0;
      this.attach(active, (signal) => this.attachLldb(owner, active, {
        ...(context.managedAdapter ? { managedAdapter: context.managedAdapter } : {}),
        adapterPath: adapter.path,
        program: context.editorExe,
        breakpoints: request.breakpoints,
        ...(pid ? { attachPid: pid } : {}),
        shlibs,
        usePdbAllowlist,
        epoch,
        waitingForAttach: Boolean(debuggee),
        signal,
      }));
      return { ok: true, snapshot: this.state(owner) };
    } catch (err) {
      await terminateLaunchedProcess(debuggee);
      if (cancelled()) return cancelledResult;
      const message = err instanceof Error ? err.message : String(err);
      this.emit(owner, {
        ...starting,
        status: "error",
        error: message,
      });
      return { ok: false, message };
    }
  }

  private async ensureBuild(
    owner: WebContents,
    workspacePath: string,
    base: DebugSnapshot,
    request: DebugStartRequest,
    epoch = this.attachEpoch.get(owner.id) ?? 0,
  ): Promise<{ ok: true } | DebugStartFailure> {
    const state = getDevTaskState(workspacePath, request.buildId);
    const choice = request.buildId ? await selectedUnrealBuild(workspacePath, request.buildId) : null;
    let gateClosed = !state.buildGate.ok;
    if (!gateClosed && state.last.build) {
      const staleness = await findSourceNewerThan(
        workspacePath,
        state.last.build.startedAt,
      );
      if (staleness.stale) gateClosed = true;
    }
    if (!gateClosed && (!choice || request.autoBuild === false)) return { ok: true };
    if (request.autoBuild === false) {
      return {
        ok: false,
        message: state.buildGate.ok
          ? "Sources changed since the last build — run Build (DebugGame Editor) first"
          : state.buildGate.message,
      };
    }

    let runId = state.active.find((run) => run.task === "build" && (!choice || run.buildIdentity === choice.id))?.runId;
    const adopted = !!runId;
    if (!runId) {
      const executable = choice ? await unrealBuildInvocation(choice) : undefined;
      const started = await runDevTask(owner, workspacePath, "build", choice ? {
        ...(executable ? { executable } : {}),
        definition: { command: choice.command, cwd: choice.engineRoot, timeoutMs: UNREAL_UBT_TIMEOUT_MS, env: {} },
        buildIdentity: choice.id, engineRoot: choice.engineRoot,
      } : undefined);
      if (!started.ok) return { ok: false, message: started.message };
      runId = started.runId;
    }
    if ((this.attachEpoch.get(owner.id) ?? 0) !== epoch || owner.isDestroyed()) {
      if (!adopted) stopDevTask(runId);
      return { ok: false, cancelled: true, message: "Debug cancelled" };
    }
    if (!adopted) this.builds.set(owner.id, runId);
    const wait = new AbortController();
    this.buildWaits.set(owner.id, wait);
    this.emit(owner, base);

    const snapshot = await awaitDevTaskRun(runId, wait.signal);
    this.buildWaits.delete(owner.id);
    this.builds.delete(owner.id);
    if (!snapshot) return { ok: false, message: "Build run is no longer tracked" };
    if (snapshot.status === "cancelled") {
      return { ok: false, message: "Build cancelled", cancelled: true };
    }
    if (snapshot.status !== "done" || snapshot.exitCode !== 0) {
      return {
        ok: false,
        buildFailed: true,
        message:
          ubtFailureHint(snapshot.buffer) ?? `Build ended as "${snapshot.status}"`,
      };
    }
    return { ok: true };
  }

  private async waitForEditorReady(
    owner: WebContents,
    active: Active,
    pid: number,
    stale: () => boolean,
    signal: AbortSignal,
  ): Promise<boolean> {
    active.snapshot = {
      ...active.snapshot,
      status: "running",
      progressText: "Waiting for Unreal Editor to finish initializing…",
    };
    this.emit(owner, active.snapshot);
    const windowWait = await waitForProcessMainWindow({ pid, timeoutMs: null, signal });
    if (stale() || windowWait === "cancelled") return false;
    if (windowWait === "exited") {
      active.snapshot = {
        ...active.snapshot,
        status: "error",
        error: "Unreal Editor exited before initializing finished",
      };
      await this.finish(active, { keepError: true });
      return false;
    }
    if (windowWait !== "ready") {
      active.snapshot = {
        ...active.snapshot,
        status: "running",
        progressText: "Editor still initializing · debugger not attached",
      };
      this.emit(owner, active.snapshot);
      return false;
    }
    active.snapshot = {
      ...active.snapshot,
      status: "running",
      progressText: "Editor ready · attaching debugger…",
    };
    this.appendConsole(active, {
      timestamp: Date.now(),
      direction: "send",
      text: `Attaching lldb-dap to Unreal PID ${pid}`,
    });
    this.emit(owner, active.snapshot);
    try {
      await delay(ATTACH_SETTLE_MS, undefined, { signal });
    } catch {
      return false;
    }
    return !stale();
  }

  private async attachLldb(
    owner: WebContents,
    active: Active,
    input: {
      adapterPath: string;
      managedAdapter?: { path: string; args: string[] };
      program: string;
      breakpoints: SourceBreakpoint[];
      attachPid?: number;
      shlibs: string[];
      usePdbAllowlist?: boolean;
      epoch: number;
      waitingForAttach: boolean;
      signal: AbortSignal;
    },
  ): Promise<void> {
    const stale = (): boolean =>
      (this.attachEpoch.get(owner.id) ?? 0) !== input.epoch ||
      this.sessions.get(owner.id) !== active;
    try {
      if (input.waitingForAttach) {
        this.appendConsole(active, {
          timestamp: Date.now(),
          direction: "send",
          text: `Attaching lldb-dap to Unreal PID ${input.attachPid} (parked by -WaitForAttachNoBreak)`,
        });
      } else if (input.attachPid && !(await this.waitForEditorReady(owner, active, input.attachPid, stale, input.signal))) {
        return;
      }
      if (stale()) return;
      active.snapshot = {
        ...active.snapshot,
        status: "running",
        progressText: input.waitingForAttach
          ? "Editor waiting for debugger · attaching…"
          : "Editor ready · attaching debugger…",
      };
      this.emit(owner, active.snapshot);

      let lastProgress = 0;
      const session = await DebugSession.launch({
        ...(input.managedAdapter ? { protocol: "coreclr" as const, adapterArgs: input.managedAdapter.args } : {}),
        adapterPath: input.adapterPath,
        program: input.program,
        breakpoints: input.attachPid ? [] : input.breakpoints,
        waitForStop: false,
        signal: input.signal,
        ...(input.attachPid ? { attachPid: input.attachPid } : {}),
        ...(input.shlibs.length > 0 ? { shlibs: input.shlibs } : {}),
        ...(input.usePdbAllowlist === false ? { usePdbAllowlist: false as const } : { pdbModuleAllowlist: input.shlibs }),
        onProgress: (text) => {
          if ((this.attachEpoch.get(owner.id) ?? 0) !== input.epoch) return;
          if (this.sessions.get(owner.id) !== active) return;
          const now = Date.now();
          if (now - lastProgress < 400) return;
          lastProgress = now;
          active.snapshot = { ...active.snapshot, status: "running", progressText: text };
          this.emit(owner, active.snapshot);
        },
        onConsole: (entry) => this.appendConsole(active, entry),
      });
      if (stale()) {
        await session.dispose();
        return;
      }
      active.session = session;

      const toApply = new Map<string, LineBreakpoint[]>();
      for (const bp of input.attachPid ? input.breakpoints : []) {
        const lines = toApply.get(bp.path) ?? [];
        lines.push(
          bp.condition
            ? { line: bp.line, condition: bp.condition }
            : { line: bp.line },
        );
        toApply.set(bp.path, lines);
      }
      for (const [path, breakpoints] of active.pendingBreakpoints) {
        toApply.set(path, breakpoints);
      }
      active.pendingBreakpoints.clear();

      if (toApply.size > 0) {
        active.snapshot = {
          ...active.snapshot,
          status: "running",
          progressText: "Debugger attached · applying breakpoints…",
        };
        this.emit(owner, active.snapshot);
        try {
          for (const [path, breakpoints] of toApply) {
            if (stale()) return;
            await session.replaceBreakpoints(path, breakpoints);
          }
        } catch {
        }
        if (stale()) return;
        const stillRunning = !input.attachPid || await session.ensureRunning(15_000);
        if (stale()) return;
        if (session.ended) { await this.finish(active); return; }
        if (!stillRunning) {
          await session.detachKeepAlive();
          if (stale()) return;
          active.session = null;
          active.snapshot = {
            ...active.snapshot,
            status: "running",
            progressText:
              "Editor running · debugger detached (breakpoints left Unreal suspended)",
          };
          this.emit(owner, active.snapshot);
          return;
        }
      }

      try {
        if (input.attachPid) await session.resumeAll();
      } catch {
      }
      if (stale()) return;
      if (session.ended) { await this.finish(active); return; }
      active.snapshot = {
        ...active.snapshot,
        status: "running",
        adapterPath: input.adapterPath,
        ...(input.usePdbAllowlist === false ? {} : { pdbModuleAllowlist: input.shlibs }),
        progressText:
          input.shlibs.length > 0
            ? `Debugger attached · ${input.shlibs.length} game modules`
            : "Debugger attached",
      };
      active.offStopped = session.client.onEvent("stopped", (ev) => {
        const body = (ev.body ?? {}) as DapStoppedEvent;
        void this.handleLldbStopped(owner, active, session, body);
      });
      const ended = (): void => {
        void this.finish(active);
      };
      active.offTerminated = session.client.onEvent("terminated", ended);
      const offExited = session.client.onEvent("exited", ended);
      const offClosed = session.client.onClose(ended);
      active.offExited = () => { offExited(); offClosed(); };
      if (!input.attachPid && session.stopped) {
        await this.handleLldbStopped(owner, active, session, session.stopped);
        return;
      }
      this.emit(owner, active.snapshot);
      if (input.waitingForAttach || !input.attachPid) return;
      void focusProcessMainWindow(input.attachPid).then((focused) => {
        this.appendConsole(active, {
          timestamp: Date.now(),
          direction: focused ? "receive" : "error",
          text: focused
            ? `Activated target window for PID ${input.attachPid}`
            : `Debugger attached, but target window could not be activated (PID ${input.attachPid})`,
        });
      });
    } catch (err) {
      if (stale()) return;
      if (this.hasExited(active)) { await this.finish(active); return; }
      const message = err instanceof Error ? err.message : String(err);
      this.appendConsole(active, {
        timestamp: Date.now(),
        direction: "error",
        text: message,
      });
      active.snapshot = {
        ...active.snapshot,
        status: "running",
        progressText: `Editor running · debugger not attached — ${message}`,
      };
      this.emit(owner, active.snapshot);
    }
  }

  private async startElectron(
    owner: WebContents,
    workspacePath: string,
    request: DebugStartRequest,
    context: ElectronLaunchContext,
    startEpoch: number,
  ): Promise<DebugStartResult> {
    const { inspectPort, remoteDebugPort } = await allocateInspectPorts();
    if (this.startWasCancelled(owner, startEpoch)) return this.cancelledStart();
    const plan = electronSpawnPlan(context, { inspectPort, remoteDebugPort });
    const starting: DebugSnapshot = {
      workspacePath,
      recipe: "electron",
      status: "starting",
      program: plan.executable,
      progressText: "Launching Electron…",
      stack: [],
      locals: [],
      targets: [],
    };
    this.emit(owner, starting);

    let debuggee: ReturnType<typeof spawn> | undefined;
    try {
      debuggee = spawn(plan.executable, plan.args, {
        cwd: plan.cwd,
        env: plan.env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: false,
        shell: plan.shell,
        detached: process.platform !== "win32",
      });
      if (!debuggee.pid) {
        debuggee.kill();
        throw new Error("Failed to start Electron");
      }
      const snapshot: DebugSnapshot = {
        ...starting,
        status: "running",
        progressText: `Electron starting · inspector ${inspectPort}`,
        console: [
          {
            timestamp: Date.now(),
            direction: "receive",
            text: `Spawned ${plan.executable} (pid ${debuggee.pid})`,
          },
          {
            timestamp: Date.now(),
            direction: "receive",
            text: "Isolated debug profile — a second window can open beside this one",
          },
        ],
      };
      const active: Active = {
        owner,
        recipe: "electron",
        session: null,
        snapshot,
        debuggee,
        offStopped: () => undefined,
        offTerminated: () => undefined,
        offExited: () => undefined,
        pendingBreakpoints: new Map(
          groupBreakpoints(request.breakpoints).map(([path, lines]) => [path, lines]),
        ),
        consoleQueue: [],
        consoleFlush: null,
        projectRoot: context.projectRoot,
        inspectPort,
        remoteDebugPort,
        targets: new Map(),
        selectedTargetId: null,
        rendererWatch: null,
        seenRendererIds: new Set(),
        skippedAssertCount: 0,
        assertSkipGuard: new AssertSkipGuard(),
        lastStopWasAssert: false,
        loggedBenignCodes: new Set(),
      };
      this.trackSession(active);
      debuggee.once("error", (err) => {
        if (this.sessions.get(owner.id) !== active) return;
        const message = err instanceof Error ? err.message : String(err);
        this.appendConsole(active, {
          timestamp: Date.now(),
          direction: "error",
          text: message,
        });
        active.snapshot = {
          ...active.snapshot,
          status: "error",
          error: message,
          progressText: `Failed to start Electron — ${message}`,
        };
        this.emit(owner, active.snapshot);
      });
      debuggee.once("exit", () => {
        if (this.sessions.get(owner.id) !== active) return;
        void this.finish(active, {
          keepError: active.snapshot.status === "error",
        });
      });
      const pipe = (
        stream: NodeJS.ReadableStream | null,
        streamKind: "stdout" | "stderr",
      ): void => {
        stream?.on("data", (chunk: Buffer) => {
          const text = chunk.toString("utf8").trimEnd();
          if (!text) return;
          const inspect = parseNodeInspectorWebSocketUrl(text);
          if (inspect) active.discoveredInspectUrl = inspect;
          const direction =
            streamKind === "stderr" && !isBenignDebuggeeStderr(text)
              ? "error"
              : "receive";
          this.appendConsole(active, { timestamp: Date.now(), direction, text });
        });
      };
      pipe(debuggee.stdout, "stdout");
      pipe(debuggee.stderr, "stderr");
      this.emit(owner, snapshot);

      const epoch = this.attachEpoch.get(owner.id) ?? 0;
      this.attach(active, () => this.attachElectron(owner, active, {
        inspectPort,
        remoteDebugPort,
        projectRoot: context.projectRoot,
        epoch,
      }));
      return { ok: true, snapshot: this.state(owner) };
    } catch (err) {
      debuggee?.kill();
      const message = err instanceof Error ? err.message : String(err);
      this.emit(owner, { ...starting, status: "error", error: message });
      return { ok: false, message };
    }
  }

  private async startWeb(
    owner: WebContents,
    workspacePath: string,
    request: DebugStartRequest,
    context: WebLaunchContext,
    startEpoch: number,
  ): Promise<DebugStartResult> {
    const { inspectPort, remoteDebugPort } = await allocateInspectPorts();
    if (this.startWasCancelled(owner, startEpoch)) return this.cancelledStart();
    const plan = webServerSpawnPlan(context, { inspectPort, remoteDebugPort });
    const starting: DebugSnapshot = {
      workspacePath,
      recipe: "web",
      status: "starting",
      program: plan.executable,
      progressText: "Launching web app…",
      stack: [],
      locals: [],
      targets: [],
    };
    this.emit(owner, starting);

    let debuggee: ReturnType<typeof spawn> | undefined;
    try {
      debuggee = spawn(plan.executable, plan.args, {
        cwd: plan.cwd,
        env: plan.env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: false,
        shell: plan.shell,
        detached: process.platform !== "win32",
      });
      if (!debuggee.pid) {
        debuggee.kill();
        throw new Error("Failed to start the web server");
      }
      const snapshot: DebugSnapshot = {
        ...starting,
        status: "running",
        progressText: `Server starting · inspector ${inspectPort}`,
        console: [
          {
            timestamp: Date.now(),
            direction: "receive",
            text: `Spawned ${plan.executable} ${plan.args.join(" ")} (pid ${debuggee.pid})`.trim(),
          },
          {
            timestamp: Date.now(),
            direction: "receive",
            text: context.chromeBin
              ? "Isolated Chrome profile — a second browser can open beside this one"
              : "Chrome/Edge not found — Node inspector will still attach",
          },
        ],
      };
      const active: Active = {
        owner,
        recipe: "web",
        session: null,
        snapshot,
        debuggee,
        offStopped: () => undefined,
        offTerminated: () => undefined,
        offExited: () => undefined,
        pendingBreakpoints: new Map(
          groupBreakpoints(request.breakpoints).map(([path, lines]) => [path, lines]),
        ),
        consoleQueue: [],
        consoleFlush: null,
        projectRoot: context.projectRoot,
        inspectPort,
        remoteDebugPort,
        targets: new Map(),
        selectedTargetId: null,
        rendererWatch: null,
        seenRendererIds: new Set(),
        skippedAssertCount: 0,
        assertSkipGuard: new AssertSkipGuard(),
        lastStopWasAssert: false,
        loggedBenignCodes: new Set(),
      };
      this.trackSession(active);
      debuggee.once("exit", () => {
        if (this.sessions.get(owner.id) !== active) return;
        void this.finish(active);
      });
      const pipe = (
        stream: NodeJS.ReadableStream | null,
        streamKind: "stdout" | "stderr",
      ): void => {
        let buf = "";
        const consume = (text: string, toConsole: boolean): void => {
          if (!text.trim()) return;
          const inspect = parseNodeInspectorWebSocketUrl(text);
          if (inspect) active.discoveredInspectUrl = inspect;
          const pageUrl = parseDevServerUrl(text);
          if (pageUrl) active.discoveredPageUrl = pageUrl;
          const inUsePort = parseAddressInUsePort(text);
          if (inUsePort) active.portInUse ??= inUsePort;
          if (!toConsole) return;
          const direction =
            streamKind === "stderr" && !isBenignDebuggeeStderr(text)
              ? "error"
              : "receive";
          this.appendConsole(active, { timestamp: Date.now(), direction, text });
        };
        stream?.on("data", (chunk: Buffer) => {
          buf += chunk.toString("utf8");
          if (buf.length > 65_536) buf = buf.slice(-32_768);
          let nl = buf.search(/\r?\n/);
          while (nl >= 0) {
            const line = buf.slice(0, nl);
            buf = buf.slice(nl).replace(/^\r?\n/, "");
            consume(line, true);
            nl = buf.search(/\r?\n/);
          }
          if (buf.trim().length >= 12) consume(buf, false);
        });
      };
      pipe(debuggee.stdout, "stdout");
      pipe(debuggee.stderr, "stderr");
      this.emit(owner, snapshot);

      const epoch = this.attachEpoch.get(owner.id) ?? 0;
      this.attach(active, () => this.attachWeb(owner, active, {
        inspectPort,
        remoteDebugPort,
        projectRoot: context.projectRoot,
        pageUrl: context.pageUrl,
        chromeBin: context.chromeBin,
        epoch,
      }));
      return { ok: true, snapshot: this.state(owner) };
    } catch (err) {
      debuggee?.kill();
      const message = err instanceof Error ? err.message : String(err);
      this.emit(owner, { ...starting, status: "error", error: message });
      return { ok: false, message };
    }
  }

  private async attachElectron(
    owner: WebContents,
    active: Active,
    input: {
      inspectPort: number;
      remoteDebugPort: number;
      projectRoot: string;
      epoch: number;
    },
  ): Promise<void> {
    const stale = (): boolean =>
      (this.attachEpoch.get(owner.id) ?? 0) !== input.epoch ||
      this.sessions.get(owner.id) !== active;
    try {
      active.snapshot = {
        ...active.snapshot,
        status: "running",
        progressText: "Waiting for Electron inspector…",
      };
      this.emit(owner, active.snapshot);
      const webSocketUrl = await waitForNodeInspector({
        port: input.inspectPort,
        timeoutMs: 60_000,
        discoveredUrl: () => active.discoveredInspectUrl,
        isCancelled: stale,
      });
      if (stale()) return;
      await this.addElectronTarget(active, {
        id: "main",
        kind: "node",
        label: "Main",
        webSocketUrl,
        projectRoot: input.projectRoot,
      });
      if (stale()) return;
      active.selectedTargetId = "main";
      this.syncElectronSnapshot(active, {
        status: "running",
        progressText: "Main process attached · waiting for renderer…",
      });
      await this.watchDiscoveredPages(active, input.remoteDebugPort, stale, "renderer", rendererSessionLabel, input.projectRoot);
      if (stale()) return;
      this.syncElectronSnapshot(active, {
        status: "running",
        progressText:
          active.targets.size > 1
            ? `Debugger attached · ${active.targets.size} sessions`
            : "Debugger attached · main process",
      });
    } catch (err) {
      if (stale()) return;
      const message = err instanceof Error ? err.message : String(err);
      this.appendConsole(active, {
        timestamp: Date.now(),
        direction: "error",
        text: message,
      });
      active.snapshot = {
        ...active.snapshot,
        status: "running",
        progressText: `Electron running · debugger not attached — ${message}`,
      };
      this.emit(owner, active.snapshot);
    }
  }

  private spawnChromeDebuggee(
    active: Active,
    chromeBin: string,
    url: string,
    remoteDebugPort: number,
    projectRoot: string,
  ): void {
    const plan = chromeSpawnPlan(chromeBin, url, remoteDebugPort, projectRoot);
    const chrome = spawn(plan.executable, plan.args, {
      cwd: plan.cwd,
      env: plan.env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: false,
      shell: plan.shell,
      detached: process.platform !== "win32",
    });
    if (!chrome.pid) {
      chrome.kill();
      throw new Error("Failed to start Chrome");
    }
    active.chromeDebuggee = chrome;
    chrome.once("exit", () => {
      if (this.sessions.get(active.owner.id) !== active) return;
      this.appendConsole(active, {
        timestamp: Date.now(),
        direction: "receive",
        text: "Chrome closed — Node server is still attached",
      });
    });
    this.appendConsole(active, {
      timestamp: Date.now(),
      direction: "receive",
      text: `Spawned Chrome (pid ${chrome.pid}) · ${url}`,
    });
  }

  private async attachWeb(
    owner: WebContents,
    active: Active,
    input: {
      inspectPort: number;
      remoteDebugPort: number;
      projectRoot: string;
      pageUrl: string | null;
      chromeBin: string | null;
      epoch: number;
    },
  ): Promise<void> {
    const stale = (): boolean =>
      (this.attachEpoch.get(owner.id) ?? 0) !== input.epoch ||
      this.sessions.get(owner.id) !== active;
    try {
      active.snapshot = {
        ...active.snapshot,
        status: "running",
        progressText: "Waiting for Node inspector…",
      };
      this.emit(owner, active.snapshot);
      const webSocketUrl = await waitForNodeInspector({
        port: input.inspectPort,
        timeoutMs: 60_000,
        discoveredUrl: () => active.discoveredInspectUrl,
        isCancelled: stale,
      });
      if (stale()) return;
      await this.addElectronTarget(active, {
        id: "server",
        kind: "node",
        label: "Server",
        webSocketUrl,
        projectRoot: input.projectRoot,
      });
      if (stale()) return;
      active.selectedTargetId = "server";
      this.syncElectronSnapshot(active, {
        status: "running",
        progressText: "Server attached · waiting for the page…",
      });

      let pageUrl = input.pageUrl;
      if (input.chromeBin) {
        this.appendConsole(active, {
          timestamp: Date.now(),
          direction: "receive",
          text: "Waiting for the web server to listen so Chrome can open…",
        });
        try {
          pageUrl = await waitForDevServerUrl({
            timeoutMs: 45_000,
            ...(input.pageUrl ? { configuredUrl: input.pageUrl } : {}),
            discoveredUrl: () =>
              active.discoveredPageUrl ?? input.pageUrl ?? undefined,
            failFast: () => {
              const port = active.portInUse;
              if (!port) return undefined;
              const holder = pidsListeningOnPort(port)
                .filter((pid) => pid !== active.debuggee?.pid)
                .join(", ");
              return `Port ${port} is already in use${
                holder ? ` (pid ${holder})` : ""
              } — stop that process or set web.url in .larry/debug.json`;
            },
            probeUrls: () => {
              const pid = active.debuggee?.pid;
              if (!pid) return [];
              return httpUrlsForListenPorts(
                listenTcpPortsForProcessTree(pid, {
                  excludePorts: [
                    input.inspectPort,
                    input.inspectPort + 1,
                    input.inspectPort + 2,
                    input.remoteDebugPort,
                  ],
                }),
              );
            },
            isCancelled: stale,
          });
        } catch (err) {
          if (stale()) return;
          this.appendConsole(active, {
            timestamp: Date.now(),
            direction: "error",
            text:
              err instanceof Error
                ? err.message
                : "Could not detect a local HTTP URL for Chrome",
          });
        }
        if (stale()) return;
        if (pageUrl) {
          const chromeUrl = toChromePageUrl(pageUrl);
          try {
            this.spawnChromeDebuggee(
              active,
              input.chromeBin,
              chromeUrl,
              input.remoteDebugPort,
              input.projectRoot,
            );
          } catch (err) {
            this.appendConsole(active, {
              timestamp: Date.now(),
              direction: "error",
              text: `Chrome did not start — ${
                err instanceof Error ? err.message : String(err)
              }`,
            });
          }
        }
      } else {
        this.appendConsole(active, {
          timestamp: Date.now(),
          direction: "error",
          text: "Chrome/Edge not found — set web.chromeExecutable in .larry/debug.json",
        });
      }

      await this.watchDiscoveredPages(active, input.remoteDebugPort, stale, "page", pageSessionLabel, input.projectRoot);
      if (stale()) return;
      this.syncElectronSnapshot(active, {
        status: "running",
        progressText:
          active.targets.size > 1
            ? `Debugger attached · ${active.targets.size} sessions`
            : active.chromeDebuggee
              ? "Chrome launched · waiting for the page…"
              : "Debugger attached · server",
      });
    } catch (err) {
      if (stale()) return;
      const message = err instanceof Error ? err.message : String(err);
      this.appendConsole(active, {
        timestamp: Date.now(),
        direction: "error",
        text: message,
      });
      active.snapshot = {
        ...active.snapshot,
        status: "running",
        progressText: `Server running · debugger not attached — ${message}`,
      };
      this.emit(owner, active.snapshot);
    }
  }

  private async addElectronTarget(
    active: Active,
    input: {
      id: string;
      kind: "node" | "chrome";
      label: string;
      webSocketUrl: string;
      projectRoot: string;
    },
  ): Promise<void> {
    const runtime = new ElectronCdpSession({
      id: input.id,
      kind: input.kind,
      label: input.label,
      webSocketUrl: input.webSocketUrl,
      projectRoot: input.projectRoot,
    });
    const slot: ElectronTargetSlot = {
      id: input.id,
      kind: input.kind,
      label: input.label,
      status: "starting",
      runtime,
      offStopped: () => undefined,
      offResumed: () => undefined,
      offEnded: () => undefined,
      offConsole: () => undefined,
    };
    slot.offStopped = runtime.onStopped((ev) => {
      void this.handleElectronStopped(active, slot, ev);
    });
    slot.offResumed = runtime.onResumed(() => {
      slot.status = "running";
      slot.lastStopWasAssert = false;
      delete slot.stopped;
      if (active.selectedTargetId === slot.id && active.snapshot.status === "stopped") {
        active.lastStopWasAssert = false;
        const {
          stopped: _s,
          threads: _t,
          selectedThreadId: _id,
          ...rest
        } = active.snapshot;
        active.snapshot = { ...rest, status: "running", stack: [], locals: [] };
      }
      this.syncElectronSnapshot(active);
    });
    slot.offEnded = runtime.onEnded(() => {
      slot.status = "ended";
      if (slot.kind === "node") {
        void this.finish(active);
        return;
      }
      if (active.selectedTargetId === slot.id) {
        const node = [...active.targets.values()].find(
          (item) => item.kind === "node" && item.status !== "ended",
        );
        active.selectedTargetId = node?.id ?? null;
      }
      this.syncElectronSnapshot(active);
    });
    slot.offConsole = runtime.onConsole((entry) => {
      this.appendConsole(active, {
        timestamp: Date.now(),
        direction: entry.direction,
        text: `${slot.label} │ ${entry.text}`,
      });
    });
    active.targets.set(input.id, slot);
    await runtime.start();
    if (this.sessions.get(active.owner.id) !== active) {
      await runtime.dispose();
      return;
    }
    slot.status = "running";
    await this.applyPendingElectronBreakpoints(active, slot);
  }

  private async applyPendingElectronBreakpoints(
    active: Active,
    slot: ElectronTargetSlot,
  ): Promise<void> {
    const root = active.projectRoot ?? "";
    for (const [path, breakpoints] of active.pendingBreakpoints) {
      const lane =
        active.recipe === "web"
          ? webBreakpointLane(path, root)
          : breakpointLane(path, root);
      if (lane === "main" && slot.kind !== "node") continue;
      if (lane === "renderer" && slot.kind !== "chrome") continue;
      try {
        await slot.runtime.replaceBreakpoints(path, breakpoints);
      } catch {
      }
    }
  }

  private electronTargets(active: Active): DebugTarget[] {
    return [...active.targets.values()].map((slot) => ({
      id: slot.id,
      kind: slot.kind,
      label: slot.label,
      status: slot.status,
      ...(slot.stopped?.reason ? { stoppedReason: slot.stopped.reason } : {}),
    }));
  }

  private syncElectronSnapshot(
    active: Active,
    patch?: Partial<DebugSnapshot>,
  ): void {
    const focused = active.targets.get(active.selectedTargetId ?? "");
    active.snapshot = {
      ...active.snapshot,
      ...patch,
      recipe: active.recipe,
      targets: this.electronTargets(active),
      ...(active.selectedTargetId
        ? { selectedTargetId: active.selectedTargetId }
        : {}),
      status:
        focused?.status === "stopped"
          ? "stopped"
          : patch?.status ??
            (active.snapshot.status === "error" ? "error" : "running"),
    };
    this.emit(active.owner, active.snapshot);
  }

  private tryConsumeAssertSkip(
    active: Active,
    stopped: DapStoppedEvent,
    match: AssertStopMatch,
    topFrame?: DapStackFrame,
    prefix = "",
  ): boolean {
    const decision = active.assertSkipGuard.record(
      assertStopSignature(stopped, match, topFrame),
    );
    const suffix = match.detail ? ` — ${match.detail}` : "";
    if (!decision.allow) {
      this.appendConsole(active, {
        timestamp: Date.now(),
        direction: "error",
        text: `${prefix}Paused — ${match.label} repeated too rapidly (${decision.reason}); auto-skip paused for this stop${suffix}`,
      });
      return false;
    }
    active.skippedAssertCount += 1;
    active.lastStopWasAssert = false;
    this.appendConsole(active, {
      timestamp: Date.now(),
      direction: "receive",
      text: `${prefix}Resumed ${match.label} automatically (×${active.skippedAssertCount})${suffix}`,
    });
    return true;
  }

  private async handleLldbStopped(
    owner: WebContents,
    active: Active,
    session: DebugSession,
    body: DapStoppedEvent,
  ): Promise<void> {
    if (this.sessions.get(owner.id) !== active || active.session !== session) return;
    if (body.reason === "entry" || body.reason === "attach") {
      await session.resumeAll();
      return;
    }
    const benign = benignDebuggeeStop(body);
    if (benign) {
      if (!active.loggedBenignCodes.has(benign.code)) {
        active.loggedBenignCodes.add(benign.code);
        this.appendConsole(active, {
          timestamp: Date.now(),
          direction: "receive",
          text: `Resuming ${benign.label} exceptions (${benign.code}) automatically`,
        });
      }
      await session.resumeFromStop(body);
      return;
    }
    const isOwnBreakpoint = session.isOwnBreakpointStop(body);
    let prefetched: { threads: DapThread[]; selectedThreadId?: number; stack: DapStackFrame[] } | undefined;
    if (this.skipAssertsEnabled) {
      let assertMatch = matchAssertStopEvent(body, { isOwnBreakpoint });
      if (!assertMatch && shouldInspectFramesForAssert(body, { isOwnBreakpoint })) {
        try {
          const threads = await session.threads();
          const selectedThreadId =
            threads.find((thread) => thread.id === body.threadId)?.id ??
            threads[0]?.id;
          const stack =
            typeof selectedThreadId === "number"
              ? await session.stack(selectedThreadId)
              : [];
          if (this.sessions.get(owner.id) !== active || active.session !== session) return;
          prefetched = {
            threads,
            ...(typeof selectedThreadId === "number" ? { selectedThreadId } : {}),
            stack,
          };
          assertMatch = matchAssertStopFrames(stack);
        } catch {
        }
      }
      if (assertMatch && this.tryConsumeAssertSkip(active, body, assertMatch, prefetched?.stack[0])) {
        active.snapshot = this.withAssertState(owner.id, active.snapshot);
        this.emit(owner, active.snapshot);
        await session.resumeFromStop(body);
        return;
      }
    }
    try {
      this.onStopped?.(owner);
    } catch {
    }
    await this.refreshStopped(active, body, { isOwnBreakpoint, ...(prefetched ? { prefetched } : {}) });
  }

  private async handleElectronStopped(
    active: Active,
    slot: ElectronTargetSlot,
    ev: DapStoppedEvent,
  ): Promise<void> {
    if (this.sessions.get(active.owner.id) !== active) return;
    const isOwnBreakpoint = (ev.hitBreakpointIds?.length ?? 0) > 0;
    let stack: DapStackFrame[] = [];
    try {
      stack = await slot.runtime.stack(ev.threadId);
    } catch {
    }
    const assertMatch =
      matchAssertStopEvent(ev, { isOwnBreakpoint }) ??
      (shouldInspectFramesForAssert(ev, { isOwnBreakpoint })
        ? matchAssertStopFrames(stack)
        : null);
    if (
      this.skipAssertsEnabled &&
      assertMatch &&
      this.tryConsumeAssertSkip(active, ev, assertMatch, stack[0], `${slot.label} │ `)
    ) {
      slot.lastStopWasAssert = false;
      this.syncElectronSnapshot(active);
      await slot.runtime.resumeAll();
      return;
    }
    slot.status = "stopped";
    slot.stopped = ev;
    slot.lastStopWasAssert = Boolean(assertMatch);
    const focused = active.targets.get(active.selectedTargetId ?? "");
    if (shouldStealDebugFocus(focused?.status) || active.selectedTargetId === slot.id) {
      active.selectedTargetId = slot.id;
      active.lastStopWasAssert = Boolean(assertMatch);
      try {
        this.onStopped?.(active.owner);
      } catch {
      }
      await this.refreshElectronStopped(active, slot, ev);
    } else {
      this.syncElectronSnapshot(active);
    }
  }

  private async refreshElectronStopped(
    active: Active,
    slot: ElectronTargetSlot,
    stopped: DapStoppedEvent,
  ): Promise<void> {
    if (this.sessions.get(active.owner.id) !== active) return;
    try {
      const threads = await slot.runtime.threads();
      const stack = await slot.runtime.stack(stopped.threadId);
      active.snapshot = {
        ...active.snapshot,
        recipe: active.recipe,
        status: "stopped",
        stopped,
        threads,
        selectedThreadId: 1,
        ...(stack[0] ? { selectedFrameId: stack[0].id } : {}),
        stack,
        locals: [],
        selectedTargetId: slot.id,
        targets: this.electronTargets(active),
      };
      this.emit(active.owner, active.snapshot);
      const locals = stack[0] ? await slot.runtime.locals(stack[0].id) : [];
      if (
        this.sessions.get(active.owner.id) !== active ||
        active.selectedTargetId !== slot.id ||
        active.snapshot.status !== "stopped"
      ) {
        return;
      }
      active.snapshot = { ...active.snapshot, locals };
    } catch (err) {
      active.snapshot = {
        ...active.snapshot,
        status: "error",
        error: err instanceof Error ? err.message : String(err),
        stack: [],
        locals: [],
        targets: this.electronTargets(active),
      };
    }
    this.emit(active.owner, active.snapshot);
  }

  private focusedElectron(active: Active): ElectronTargetSlot | null {
    if (!isCdpRecipe(active.recipe)) return null;
    const id = active.selectedTargetId;
    return id ? active.targets.get(id) ?? null : null;
  }

  async selectTarget(
    owner: WebContents,
    targetId: string,
  ): Promise<{ ok: boolean; message?: string }> {
    const active = this.sessions.get(owner.id);
    if (!active || !isCdpRecipe(active.recipe)) {
      return { ok: false, message: "No debug session" };
    }
    const slot = active.targets.get(targetId);
    if (!slot || slot.status === "ended") {
      return { ok: false, message: "Session is no longer available" };
    }
    active.selectedTargetId = targetId;
    active.lastStopWasAssert = slot.status === "stopped" && Boolean(slot.lastStopWasAssert);
    if (slot.status === "stopped" && slot.stopped) {
      await this.refreshElectronStopped(active, slot, slot.stopped);
      return { ok: true };
    }
    const {
      stopped: _s,
      threads: _t,
      selectedThreadId: _id,
      ...rest
    } = active.snapshot;
    active.snapshot = {
      ...rest,
      status: slot.status === "starting" ? "starting" : "running",
      selectedTargetId: targetId,
      targets: this.electronTargets(active),
      stack: [],
      locals: [],
    };
    this.emit(owner, active.snapshot);
    return { ok: true };
  }

  async replaceBreakpoints(
    owner: WebContents,
    path: string,
    breakpoints: LineBreakpoint[],
  ): Promise<{ ok: boolean; message?: string }> {
    const active = this.sessions.get(owner.id);
    if (!active) return { ok: true };
    active.pendingBreakpoints.set(path, breakpoints);
    if (isCdpRecipe(active.recipe)) {
      const root = active.projectRoot ?? "";
      const lane =
        active.recipe === "web"
          ? webBreakpointLane(path, root)
          : breakpointLane(path, root);
      try {
        await Promise.all(
          [...active.targets.values()]
            .filter((slot) => slot.status !== "ended")
            .filter((slot) => {
              if (lane === "main") return slot.kind === "node";
              if (lane === "renderer") return slot.kind === "chrome";
              return true;
            })
            .map((slot) => slot.runtime.replaceBreakpoints(path, breakpoints)),
        );
        return { ok: true };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    }
    if (!active.session) return { ok: true };
    try {
      await active.session.replaceBreakpoints(path, breakpoints);
      return { ok: true };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }

  async evaluate(
    owner: WebContents,
    expression: string,
    frameId: number,
  ): Promise<DebugEvaluateResult> {
    const active = this.sessions.get(owner.id);
    const runtime =
      active != null && isCdpRecipe(active.recipe)
        ? this.focusedElectron(active)?.runtime
        : active?.session;
    if (!active || !runtime || active.snapshot.status !== "stopped") {
      return { ok: false, message: "Process is not paused" };
    }
    if (!active.snapshot.stack.some((frame) => frame.id === frameId)) {
      return { ok: false, message: "Stack frame is no longer available" };
    }
    try {
      const body = await runtime.evaluateHover(expression, frameId);
      return {
        ok: true,
        result: body.result,
        ...(body.type ? { type: body.type } : {}),
        variablesReference: body.variablesReference ?? 0,
      };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async variables(
    owner: WebContents,
    variablesReference: number,
  ): Promise<DebugVariablesResult> {
    const active = this.sessions.get(owner.id);
    const runtime =
      active != null && isCdpRecipe(active.recipe)
        ? this.focusedElectron(active)?.runtime
        : active?.session;
    if (!active || !runtime || active.snapshot.status !== "stopped") {
      return { ok: false, message: "Process is not paused" };
    }
    try {
      return {
        ok: true,
        variables: await runtime.variables(variablesReference),
      };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async selectFrame(
    owner: WebContents,
    frameId: number,
  ): Promise<{ ok: boolean; message?: string; frame?: DapStackFrame }> {
    const active = this.sessions.get(owner.id);
    const runtime =
      active != null && isCdpRecipe(active.recipe)
        ? this.focusedElectron(active)?.runtime
        : active?.session;
    if (!active || !runtime || active.snapshot.status !== "stopped") {
      return { ok: false, message: "Process is not paused" };
    }
    let frame = active.snapshot.stack.find((entry) => entry.id === frameId);
    if (!frame) {
      return { ok: false, message: "Stack frame is no longer available" };
    }
    try {
      let stack = active.snapshot.stack;
      let loadedSymbols = false;
      if (!isCdpRecipe(active.recipe) && active.session) {
        try {
          loadedSymbols = await active.session.loadSymbolsForFrame(frame);
        } catch (err) {
          this.appendConsole(active, {
            timestamp: Date.now(),
            direction: "error",
            text: `Could not load symbols for ${frame.name}: ${
              err instanceof Error ? err.message : String(err)
            }`,
          });
        }
        if (loadedSymbols) {
          const threadId = active.snapshot.selectedThreadId;
          if (typeof threadId === "number") {
            const refreshed = await active.session.stack(threadId);
            const refreshedFrame =
              refreshed.find((entry) => entry.id === frameId) ??
              refreshed.find(
                (entry) =>
                  entry.name === frame!.name &&
                  entry.moduleId === frame!.moduleId,
              );
            if (refreshedFrame) {
              frame = refreshedFrame;
              stack = refreshed;
            }
          }
        }
      }
      const locals = await runtime.locals(frame.id);
      if (
        this.sessions.get(owner.id) !== active ||
        active.snapshot.status !== "stopped"
      ) {
        return { ok: false, message: "Process resumed while loading the frame" };
      }
      active.snapshot = {
        ...active.snapshot,
        selectedFrameId: frame.id,
        stack,
        locals,
      };
      this.emit(owner, active.snapshot);
      return { ok: true, frame };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async selectThread(
    owner: WebContents,
    threadId: number,
  ): Promise<{ ok: boolean; message?: string }> {
    const active = this.sessions.get(owner.id);
    const runtime =
      active != null && isCdpRecipe(active.recipe)
        ? this.focusedElectron(active)?.runtime
        : active?.session;
    if (!active || !runtime || active.snapshot.status !== "stopped") {
      return { ok: false, message: "Process is not paused" };
    }
    if (!active.snapshot.threads?.some((thread) => thread.id === threadId)) {
      return { ok: false, message: "Thread is no longer available" };
    }
    try {
      const stack = await runtime.stack(threadId);
      const locals = stack[0] ? await runtime.locals(stack[0].id) : [];
      if (
        this.sessions.get(owner.id) !== active ||
        active.snapshot.status !== "stopped"
      ) {
        return { ok: false, message: "Process resumed while loading the thread" };
      }
      active.snapshot = {
        ...active.snapshot,
        selectedThreadId: threadId,
        ...(stack[0] ? { selectedFrameId: stack[0].id } : {}),
        stack,
        locals,
      };
      this.emit(owner, active.snapshot);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async command(
    owner: WebContents,
    command: DebugCommand,
  ): Promise<{ ok: boolean; message?: string }> {
    if (command === "stop") return this.stop(owner);
    const active = this.sessions.get(owner.id);
    const runtime =
      active != null && isCdpRecipe(active.recipe)
        ? this.focusedElectron(active)?.runtime
        : active?.session;
    if (!active || !runtime) {
      return { ok: false, message: "Debugger is not attached" };
    }
    try {
      if (command === "pause") {
        if (active.snapshot.status !== "running") {
          return { ok: false, message: "Debug target is not running" };
        }
        await runtime.pauseMainThread();
        return { ok: true };
      }
      active.lastStopWasAssert = false;
      active.assertSkipGuard.reset();
      if (isCdpRecipe(active.recipe)) {
        const focused = this.focusedElectron(active);
        if (focused) focused.lastStopWasAssert = false;
      }
      const {
        stopped: _stopped,
        threads: _threads,
        selectedThreadId: _selectedThreadId,
        ...running
      } = active.snapshot;
      active.snapshot = {
        ...running,
        status: "running",
        stack: [],
        locals: [],
      };
      this.emit(owner, active.snapshot);
      if (command === "continue") await runtime.continue();
      else if (command === "next") await runtime.next();
      else if (command === "stepIn") await runtime.stepIn();
      else await runtime.stepOut();
      return { ok: true };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }

  async stop(owner: WebContents): Promise<{ ok: boolean }> {
    const inflight = this.activeStarts.get(owner.id)?.done;
    if (!this.sessions.has(owner.id) && !this.ending.has(owner.id)) {
      this.onSessionEnded?.(owner.id);
    }
    return this.stopCurrent(owner, inflight ? { awaitStart: inflight } : {});
  }

  private async stopCurrent(
    owner: WebContents,
    options: {
      bumpEpoch?: boolean;
      exceptAbort?: AbortController;
      awaitStart?: Promise<void>;
    } = {},
  ): Promise<{ ok: boolean }> {
    if (options.bumpEpoch !== false) {
      this.bumpEpoch(owner.id, options.exceptAbort);
    }
    this.buildWaits.get(owner.id)?.abort();
    this.buildWaits.delete(owner.id);
    const buildRunId = this.builds.get(owner.id);
    if (buildRunId) {
      this.builds.delete(owner.id);
      stopDevTask(buildRunId);
    }
    const ending = this.ending.get(owner.id);
    if (ending) {
      await ending;
    }
    const active = this.sessions.get(owner.id);
    if (active) {
      await this.endSession(active, {
        workspacePath: active.snapshot.workspacePath,
        status: "idle",
        stack: [],
        locals: [],
      }, true);
    } else {
      const snapshot = this.snapshots.get(owner.id);
      if (snapshot && snapshot.status !== "idle") {
        this.emit(owner, { workspacePath: snapshot.workspacePath, status: "idle", stack: [], locals: [] });
      }
    }
    if (buildRunId) {
      await waitUpTo(awaitDevTaskRun(buildRunId), STOPPED_TASK_WAIT_MS);
    }
    if (options.awaitStart) {
      await options.awaitStart;
      const tailEnding = this.ending.get(owner.id);
      if (tailEnding) await tailEnding;
    }
    return { ok: true };
  }

  async dispose(): Promise<void> {
    const active = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.all(
      active.map(async (item) => {
        this.unsubscribe(item);
        await this.disposeActive(item, true);
      }),
    );
  }

  private appendConsole(active: Active, entry: DebugConsoleEntry): void {
    if (this.sessions.get(active.owner.id) !== active) return;
    const consoleEntries = active.snapshot.console ?? [];
    consoleEntries.push(entry);
    if (consoleEntries.length > MAX_CONSOLE_ENTRIES) {
      consoleEntries.splice(0, consoleEntries.length - MAX_CONSOLE_ENTRIES);
    }
    active.snapshot.console = consoleEntries;
    active.consoleQueue.push(entry);
    if (active.consoleQueue.length > MAX_CONSOLE_ENTRIES) {
      active.consoleQueue.splice(
        0,
        active.consoleQueue.length - MAX_CONSOLE_ENTRIES,
      );
    }
    if (active.consoleFlush) return;
    active.consoleFlush = setTimeout(() => {
      active.consoleFlush = null;
      this.flushConsole(active);
    }, CONSOLE_FLUSH_MS);
  }

  private flushConsole(active: Active): void {
    if (active.consoleFlush) {
      clearTimeout(active.consoleFlush);
      active.consoleFlush = null;
    }
    const entries = active.consoleQueue;
    if (entries.length === 0) return;
    active.consoleQueue = [];
    if (active.owner.isDestroyed()) return;
    const payload: DebugOutputEvent = {
      workspacePath: active.snapshot.workspacePath,
      entries,
    };
    active.owner.send("debug:output", payload);
  }

  private async refreshStopped(
    active: Active,
    stopped: DapStoppedEvent,
    options?: {
      isOwnBreakpoint?: boolean;
      prefetched?: { threads: DapThread[]; selectedThreadId?: number; stack: DapStackFrame[] };
    },
  ): Promise<void> {
    if (this.sessions.get(active.owner.id) !== active || !active.session) return;
    try {
      const threads = options?.prefetched?.threads ?? await active.session.threads();
      const selectedThreadId =
        options?.prefetched
          ? options.prefetched.selectedThreadId
          : (threads.find((thread) => thread.id === stopped.threadId)?.id ??
            threads[0]?.id);
      const stack =
        options?.prefetched?.stack ??
        (typeof selectedThreadId === "number"
          ? await active.session.stack(selectedThreadId)
          : []);
      const isOwnBreakpoint =
        options?.isOwnBreakpoint ?? active.session.isOwnBreakpointStop(stopped);
      active.lastStopWasAssert = Boolean(
        matchAssertStopEvent(stopped, { isOwnBreakpoint }) ??
          (shouldInspectFramesForAssert(stopped, { isOwnBreakpoint })
            ? matchAssertStopFrames(stack)
            : null),
      );
      const { progressText: _progressText, ...rest } = active.snapshot;
      active.snapshot = {
        ...rest,
        status: "stopped",
        stopped,
        threads,
        ...(typeof selectedThreadId === "number" ? { selectedThreadId } : {}),
        ...(stack[0] ? { selectedFrameId: stack[0].id } : {}),
        stack,
        locals: [],
      };
      this.emit(active.owner, active.snapshot);
      const locals = stack[0] ? await active.session.locals(stack[0].id) : [];
      if (
        this.sessions.get(active.owner.id) !== active ||
        active.snapshot.status !== "stopped" ||
        active.snapshot.selectedFrameId !== stack[0]?.id
      ) {
        return;
      }
      active.snapshot = { ...active.snapshot, locals };
    } catch (err) {
      active.snapshot = {
        ...active.snapshot,
        status: "error",
        stopped,
        stack: [],
        locals: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
    this.emit(active.owner, active.snapshot);
  }

  private async finish(
    active: Active,
    opts?: { keepError?: boolean },
  ): Promise<void> {
    if (this.sessions.get(active.owner.id) !== active) return;
    const error = opts?.keepError ? active.snapshot.error : undefined;
    const console = opts?.keepError ? active.snapshot.console : undefined;
    await this.endSession(active, {
      workspacePath: active.snapshot.workspacePath,
      status: error ? "error" : "idle",
      stack: [],
      locals: [],
      ...(error ? { error } : {}),
      ...(console ? { console } : {}),
    });
  }

  private endSession(active: Active, snapshot: DebugSnapshot, terminate = false): Promise<void> {
    const owner = active.owner;
    this.sessions.delete(owner.id);
    const ending = Promise.resolve()
      .then(async () => {
        this.unsubscribe(active);
        await this.disposeActive(active, terminate);
        this.emit(owner, snapshot);
      })
      .finally(() => this.ending.delete(owner.id));
    this.ending.set(owner.id, ending);
    this.onSessionEnded?.(owner.id);
    return ending;
  }

  private trackSession(active: Active): void {
    const owner = active.owner;
    const onDestroyed = () => {
      if (this.sessions.get(owner.id) !== active) return;
      this.sessions.delete(owner.id);
      this.onSessionEnded?.(owner.id);
      this.unsubscribe(active);
      void this.disposeActive(active, true);
    };
    this.sessions.set(owner.id, active);
    owner.once("destroyed", onDestroyed);
    active.offOwnerDestroyed = () => { owner.removeListener("destroyed", onDestroyed); };
  }

  private attach(active: Active, run: (signal: AbortSignal) => Promise<void>): void {
    const attachment = new AbortController();
    active.attachment = attachment;
    const done = Promise.resolve()
      .then(() => run(attachment.signal))
      .catch(() => undefined)
      .finally(() => {
        delete active.attachment;
        if (active.attachmentDone === done) delete active.attachmentDone;
      });
    active.attachmentDone = done;
  }

  private hasExited(active: Active): boolean {
    if (active.session?.ended) return true;
    const child = active.debuggee;
    if (child && (child.exitCode !== null || child.signalCode !== null)) return true;
    const pid = active.editorPid ?? child?.pid;
    return pid !== undefined && processHasExited(pid);
  }

  private async disposeActive(
    active: Active,
    terminateLaunchedUnreal = false,
  ): Promise<void> {
    const release = active.unrealRelease;
    delete active.unrealRelease;
    this.flushConsole(active);
    try {
      if (terminateLaunchedUnreal && active.recipe === "unreal" && active.attachmentDone) {
        await waitUpTo(active.attachmentDone, ATTACHMENT_DISPOSE_TIMEOUT_MS);
      }
      if (active.recipe === "unreal") {
        await active.session?.dispose({ targetExited: this.hasExited(active) });
      }
      const extraPids =
        terminateLaunchedUnreal && isCdpRecipe(active.recipe)
          ? [
              ...pidsListeningOnPort(active.inspectPort),
              ...pidsListeningOnPort(active.remoteDebugPort),
              ...(active.chromeDebuggee?.pid ? [active.chromeDebuggee.pid] : []),
            ]
          : [];
      const debuggee = terminateLaunchedUnreal ? active.debuggee : undefined;
      await terminateLaunchedProcess(debuggee, extraPids);
      if (terminateLaunchedUnreal) {
        await terminateLaunchedProcess(active.chromeDebuggee);
      }
      for (const slot of active.targets.values()) {
        try {
          await slot.runtime.dispose();
        } catch {
        }
      }
      active.targets.clear();
      if (active.recipe !== "unreal") {
        await active.session?.dispose({ targetExited: this.hasExited(active) });
      }
    } finally {
      release?.();
    }
  }

  private unsubscribe(active: Active): void {
    active.offOwnerDestroyed?.();
    active.attachment?.abort();
    clearInterval(active.editorExitWatch);
    active.offStopped();
    active.offTerminated();
    active.offExited();
    active.rendererWatch?.dispose();
    active.rendererWatch = null;
    for (const slot of active.targets.values()) {
      slot.offStopped();
      slot.offResumed();
      slot.offEnded();
      slot.offConsole();
    }
  }

  private stateListeners = new Set<(ownerId: number, snapshot: DebugSnapshot) => void>();

  onState(listener: (ownerId: number, snapshot: DebugSnapshot) => void): () => void {
    this.stateListeners.add(listener);
    return () => { this.stateListeners.delete(listener); };
  }

  private async watchDiscoveredPages(
    active: Active,
    port: number,
    stale: () => boolean,
    prefix: "renderer" | "page",
    label: (target: CdpTargetInfo) => string,
    projectRoot: string,
  ): Promise<void> {
    const attach = async (target: CdpTargetInfo): Promise<void> => {
      if (stale() || !shouldAttachPage(target) || active.seenRendererIds.has(target.id) || !target.webSocketDebuggerUrl) return;
      active.seenRendererIds.add(target.id);
      await this.addElectronTarget(active, {
        id: `${prefix}:${target.id}`,
        kind: "chrome",
        label: label(target),
        webSocketUrl: target.webSocketDebuggerUrl,
        projectRoot,
      });
      if (!stale()) {
        this.syncElectronSnapshot(
          active,
          prefix === "page" ? { progressText: `Debugger attached · ${active.targets.size} sessions` } : undefined,
        );
      }
    };
    const connect = (): Promise<CdpClient> => watchCdpPages(port, (target) => { void attach(target); });
    let client: CdpClient;
    try {
      client = await connect();
    } catch {
      if (stale()) return;
      await new Promise((resolve) => setTimeout(resolve, 300));
      if (stale()) return;
      client = await connect();
    }
    if (stale()) {
      client.dispose();
      return;
    }
    active.rendererWatch = client;
  }

  private emit(owner: WebContents, snapshot: DebugSnapshot): void {
    this.rememberOwner(owner);
    const enriched = this.withAssertState(owner.id, snapshot);
    const active = this.sessions.get(owner.id);
    if (active && active.snapshot === snapshot) active.snapshot = enriched;
    this.snapshots.set(owner.id, enriched);
    if (!owner.isDestroyed()) owner.send("debug:state", enriched);
    for (const listener of this.stateListeners) {
      try { listener(owner.id, enriched); } catch { }
    }
  }
}
