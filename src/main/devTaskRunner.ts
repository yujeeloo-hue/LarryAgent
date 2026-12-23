import { BrowserWindow } from "electron";
import {
  awaitDevTaskRun,
  getDevTaskRunSnapshot,
  getDevTaskState,
  revealDevTaskRun,
  runDevTask,
  stopDevTask,
} from "./devTasks.js";
import { readEffectiveDevTasks } from "./devTaskResolve.js";
import type { DevTaskRunnerPort } from "../tools/devTaskRunnerPort.js";

let mainWindowProvider: (() => BrowserWindow | null) | null = null;

export function configureMainWindowProvider(
  provider: (() => BrowserWindow | null) | null,
): void {
  mainWindowProvider = provider;
}

export function liveWebContents() {
  const main = mainWindowProvider?.() ?? null;
  if (main && !main.isDestroyed() && !main.webContents.isDestroyed()) {
    return main.webContents;
  }
  const win =
    BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  return win && !win.isDestroyed() && !win.webContents.isDestroyed()
    ? win.webContents
    : null;
}

export function createDevTaskRunnerPort(): DevTaskRunnerPort {
  return {
    run: async ({ workspacePath, task }) => {
      const result = await runDevTask(liveWebContents(), workspacePath, task);
      if (!result.ok && result.runId) {
        revealDevTaskRun(result.runId);
      }
      return result;
    },
    listTasks: async (workspacePath) => {
      const config = await readEffectiveDevTasks(workspacePath);
      if (!config.ok) return { ok: false, message: config.message };
      return {
        ok: true,
        tasks: Object.entries(config.tasks).map(([id, def]) => ({
          id,
          command: def.command,
        })),
      };
    },
    awaitRun: (runId) => awaitDevTaskRun(runId),
    snapshot: (runId) => getDevTaskRunSnapshot(runId),
    state: (workspacePath) => getDevTaskState(workspacePath),
    stop: (runId) => stopDevTask(runId).ok,
  };
}
