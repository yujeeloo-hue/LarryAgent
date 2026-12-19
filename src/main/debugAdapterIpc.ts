import { app, BrowserWindow, dialog, ipcMain, type WebContents } from "electron";
import { join } from "node:path";
import {
  darwinLldbDapCandidates,
  probeDebugAdapter,
  type DebugAdapterProbe,
} from "../debug/adapterProbe.js";
import { ensureBundledLldbDap } from "../debug/bundledAdapter.js";
import {
  DebugSessionManager,
  type DebugCommand,
  type DebugStartRequest,
} from "../debug/debugSessionManager.js";
import type { LineBreakpoint } from "../debug/dapSession.js";
import {
  patchWorkspaceSettings,
  readWorkspaceSettings,
  withSettingsDefaults,
} from "../settings/index.js";
import { confirmInRenderer } from "./rendererDialogs.js";
import { bringWindowToFront } from "./windowControls.js";
import { unbindBreakpointCallbacksForOwner } from "./debugBreakpointCallback.js";
import { unbindStartCallbacksForOwner } from "./debugLifecycleCallback.js";
import { t } from "../i18n/t.js";

function parseLineBreakpoints(raw: unknown): LineBreakpoint[] | null {
  if (!Array.isArray(raw)) return null;
  const out: LineBreakpoint[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) return null;
    const line = (item as { line?: unknown }).line;
    const condition = (item as { condition?: unknown }).condition;
    if (!Number.isInteger(line) || (line as number) <= 0) return null;
    if (condition !== undefined && typeof condition !== "string") return null;
    const trimmed =
      typeof condition === "string" ? condition.trim() : "";
    out.push(
      trimmed
        ? { line: line as number, condition: trimmed }
        : { line: line as number },
    );
  }
  return out;
}

function resourcesRoot(): string {
  return app.isPackaged
    ? process.resourcesPath
    : join(app.getAppPath(), "resources");
}

async function configuredAdapterProbe(): Promise<DebugAdapterProbe> {
  const settings = withSettingsDefaults(
    await readWorkspaceSettings(app.getPath("userData")),
  );
  const bundledPath =
    process.platform === "win32"
      ? ensureBundledLldbDap(resourcesRoot())
      : null;
  return probeDebugAdapter({
    configuredPath: settings.debugAdapterPath,
    bundledPath,
    allowStock: process.platform === "darwin",
    ...(process.platform === "darwin"
      ? { stockCandidates: darwinLldbDapCandidates() }
      : {}),
  });
}

async function resolveDebugAdapter(
  owner: WebContents,
): Promise<DebugAdapterProbe | null> {
  const existing = await configuredAdapterProbe();
  if (existing.ok) return existing;

  const parent = BrowserWindow.fromWebContents(owner);
  while (true) {
    const options = {
      title: t("Select Larry lldb-dap"),
      buttonLabel: t("Select lldb-dap"),
      properties: ["openFile" as const],
      filters:
        process.platform === "win32"
          ? [{ name: "lldb-dap executable", extensions: ["exe"] }]
          : [{ name: "lldb-dap executable", extensions: ["*"] }],
    };
    const selected = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options);
    if (selected.canceled || !selected.filePaths[0]) return null;

    const selectedPath = selected.filePaths[0];
    const probe = probeDebugAdapter({
      configuredPath: selectedPath,
      allowStock: process.platform === "darwin",
    });
    if (probe.ok) {
      await patchWorkspaceSettings(app.getPath("userData"), {
        debugAdapterPath: selectedPath,
      });
      return probe;
    }

    const chooseAgain = await confirmInRenderer(owner, {
      title: t("Incompatible lldb-dap"),
      message: probe.message,
      detail: process.platform === "darwin"
        ? t("Choose an lldb-dap executable, such as the one shipped with Xcode.")
        : t("Choose the custom Larry lldb-dap that supports pdbModuleAllowlist."),
      confirmLabel: t("Choose Again"),
    });
    if (!chooseAgain) return null;
  }
}

let debugManager: DebugSessionManager | null = null;
let skipAssertsReady: Promise<void> = Promise.resolve();
let skipAssertsRevision = 0;

export function getDebugSessionManager(): DebugSessionManager | null {
  return debugManager;
}

export async function ensureDebugSkipAssertsLoaded(): Promise<void> {
  await skipAssertsReady;
}

export function syncDebugSkipAsserts(enabled: boolean): void {
  skipAssertsRevision += 1;
  debugManager?.syncSkipAsserts(enabled === true);
}

export async function setDebugSkipAsserts(
  enabled: boolean,
  options: { owner?: WebContents; resumeIfPaused?: boolean } = {},
): Promise<
  | { ok: true; enabled: boolean; skippedAssertCount: number; resumed: boolean }
  | { ok: false; message: string }
> {
  const manager = debugManager;
  if (!manager) {
    return { ok: false, message: "The debug adapter is not registered in this host" };
  }
  const next = enabled === true;
  const revision = ++skipAssertsRevision;
  try {
    await patchWorkspaceSettings(app.getPath("userData"), {
      devMode: { skipAsserts: next },
    });
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    };
  }
  if (revision !== skipAssertsRevision) {
    return {
      ok: true,
      enabled: manager.skipAsserts(),
      skippedAssertCount: manager.skippedAssertCount(options.owner),
      resumed: false,
    };
  }
  const result = await manager.setSkipAsserts(next, options);
  return { ok: true, ...result };
}

export function registerDebugAdapterIpc(): void {
  const manager = new DebugSessionManager(resolveDebugAdapter, (owner) => {
    const win = BrowserWindow.fromWebContents(owner);
    if (win) bringWindowToFront(win);
  }, (ownerId) => {
    unbindBreakpointCallbacksForOwner(ownerId);
    unbindStartCallbacksForOwner(ownerId);
  }, async () => (await readWorkspaceSettings(app.getPath("userData")))?.devMode?.precompile !== false);
  app.on("before-quit", () => {
    void manager.dispose();
  });
  debugManager = manager;
  const loadRevision = skipAssertsRevision;
  skipAssertsReady = readWorkspaceSettings(app.getPath("userData"))
    .then((raw) => {
      if (loadRevision !== skipAssertsRevision || debugManager !== manager) return;
      manager.syncSkipAsserts(withSettingsDefaults(raw).devMode.skipAsserts);
    })
    .catch(() => {});
  ipcMain.handle("debug:start", async (event, request: DebugStartRequest) => {
    await ensureDebugSkipAssertsLoaded();
    return manager.start(event.sender, request);
  });
  ipcMain.handle(
    "debug:setBreakpoints",
    (event, path: unknown, breakpoints: unknown) => {
      const parsed = parseLineBreakpoints(breakpoints);
      if (typeof path !== "string" || !parsed) {
        return {
          ok: false,
          message: "path and breakpoint objects ({ line, condition? }) are required",
        };
      }
      return manager.replaceBreakpoints(event.sender, path, parsed);
    },
  );
  ipcMain.handle("debug:command", (event, command: unknown) => {
    const valid: DebugCommand[] = [
      "pause",
      "continue",
      "next",
      "stepIn",
      "stepOut",
      "stop",
    ];
    if (typeof command !== "string" || !valid.includes(command as DebugCommand)) {
      return { ok: false, message: "Invalid debug command" };
    }
    return manager.command(event.sender, command as DebugCommand);
  });
  ipcMain.handle("debug:selectThread", (event, threadId: unknown) => {
    if (!Number.isInteger(threadId)) {
      return { ok: false, message: "A thread id is required" };
    }
    return manager.selectThread(event.sender, threadId as number);
  });
  ipcMain.handle("debug:selectTarget", (event, targetId: unknown) => {
    if (typeof targetId !== "string" || !targetId.trim()) {
      return { ok: false, message: "A session id is required" };
    }
    return manager.selectTarget(event.sender, targetId.trim());
  });
  ipcMain.handle("debug:selectFrame", (event, frameId: unknown) => {
    if (!Number.isInteger(frameId)) {
      return { ok: false, message: "A stack frame id is required" };
    }
    return manager.selectFrame(event.sender, frameId as number);
  });
  ipcMain.handle(
    "debug:evaluate",
    (event, expression: unknown, frameId: unknown) => {
      if (
        typeof expression !== "string" ||
        !expression.trim() ||
        expression.length > 1_000 ||
        !Number.isInteger(frameId)
      ) {
        return {
          ok: false,
          message: "A non-empty expression and stack frame are required",
        };
      }
      return manager.evaluate(event.sender, expression.trim(), frameId as number);
    },
  );
  ipcMain.handle("debug:variables", (event, variablesReference: unknown) => {
    if (
      !Number.isInteger(variablesReference) ||
      (variablesReference as number) <= 0
    ) {
      return { ok: false, message: "A positive variables reference is required" };
    }
    return manager.variables(event.sender, variablesReference as number);
  });
  ipcMain.handle("debug:setSkipAsserts", (event, enabled: unknown, options: unknown) => {
    if (typeof enabled !== "boolean") {
      return { ok: false, message: "A boolean enabled flag is required" };
    }
    const resumeIfPaused =
      typeof options === "object" &&
      options !== null &&
      (options as { resumeIfPaused?: unknown }).resumeIfPaused === true;
    return setDebugSkipAsserts(enabled, { owner: event.sender, resumeIfPaused });
  });
  ipcMain.handle("debug:state", async (event) => {
    await ensureDebugSkipAssertsLoaded();
    return manager.state(event.sender);
  });
}
