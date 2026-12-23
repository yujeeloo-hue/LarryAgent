import { execFile, spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { extname } from "node:path";

export type SpawnSpec = {
  command: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
  cwd?: string;
};

/**
 * Resolves Windows `.cmd` / `.bat` / `.ps1` shims cleanly so `spawn(..., { shell: false })`
 * works reliably without leaking console windows or failing with ENOENT.
 */
export function resolveSpawnCommand(
  command: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
): { command: string; args: string[] } {
  if (platform !== "win32") {
    return { command, args: [...args] };
  }
  const ext = extname(command).toLowerCase();
  if (ext === ".ps1") {
    return {
      command: "powershell.exe",
      args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", command, ...args],
    };
  }
  if (ext === ".cmd" || ext === ".bat") {
    return {
      command: process.env.ComSpec || "cmd.exe",
      args: ["/d", "/s", "/c", command, ...args],
    };
  }
  return { command, args: [...args] };
}

export function spawnCliProcess(spec: SpawnSpec): ChildProcess {
  const resolved = resolveSpawnCommand(spec.command, spec.args);
  const options: SpawnOptions = {
    stdio: ["pipe", "pipe", "pipe"],
    shell: false,
    windowsHide: true,
    detached: process.platform !== "win32",
    env: spec.env ? { ...process.env, ...spec.env } : process.env,
  };
  if (spec.cwd) options.cwd = spec.cwd;
  return spawn(resolved.command, resolved.args, options);
}

/**
 * Kills a spawned CLI child process along with any descendant processes
 * (`taskkill /T /F` on Windows, process group kill on POSIX).
 */
export async function killProcessTree(
  child: ChildProcess | null | undefined,
  graceMs = 300,
): Promise<void> {
  if (!child || child.exitCode !== null || child.killed) return;
  const pid = child.pid;
  try {
    child.stdin?.end();
  } catch {
    // Ignore stdin close errors.
  }

  if (pid === undefined) {
    try {
      child.kill();
    } catch {
      // Ignore kill errors.
    }
    return;
  }

  if (process.platform === "win32") {
    try {
      child.kill();
    } catch {
      // Ignore soft kill error.
    }
    await waitForExitOrTimeout(child, graceMs);
    if (child.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      execFile(
        "taskkill",
        ["/PID", String(pid), "/T", "/F"],
        { windowsHide: true, timeout: 4_000 },
        () => resolve(),
      );
    });
    return;
  }

  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      // Ignore.
    }
  }
  await waitForExitOrTimeout(child, graceMs);
  if (child.exitCode !== null) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      // Ignore.
    }
  }
}

function waitForExitOrTimeout(child: ChildProcess, ms: number): Promise<void> {
  if (child.exitCode !== null) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      child.off("exit", done);
      child.off("close", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    timer.unref?.();
    child.once("exit", done);
    child.once("close", done);
  });
}
