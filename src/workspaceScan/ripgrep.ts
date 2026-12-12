import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

interface ElectronApp {
  isPackaged: boolean;
  getAppPath(): string;
}

const electronProcess = process as NodeJS.Process & { resourcesPath?: string };
const PROBE_TIMEOUT_MS = 5_000;
let electronAppPromise: Promise<ElectronApp | null> | null = null;
let resolvedPromise: Promise<string> | null = null;
let availablePromise: Promise<string | null> | null = null;

function loadElectronApp(): Promise<ElectronApp | null> {
  electronAppPromise ??= (async () => {
    try {
      const mod = (await import("electron")) as { app?: ElectronApp };
      return mod.app ?? null;
    } catch {
      return null;
    }
  })();
  return electronAppPromise;
}

export function ripgrepBinaryName(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "rg.exe" : "rg";
}

export function ripgrepCandidates(input: {
  resourcesPath?: string | undefined;
  envResourcesDir?: string | undefined;
  devRoots?: readonly string[];
  platform?: NodeJS.Platform;
  arch?: string;
  exists?: (path: string) => boolean;
}): string[] {
  const platform = input.platform ?? process.platform;
  const arch = input.arch ?? process.arch;
  const exists = input.exists ?? existsSync;
  const exe = ripgrepBinaryName(platform);
  const bundled: string[] = [];
  if (input.resourcesPath) bundled.push(join(input.resourcesPath, "ripgrep", exe));
  const envDir = input.envResourcesDir?.trim();
  if (envDir) bundled.push(join(envDir, "ripgrep", exe));
  for (const root of input.devRoots ?? []) {
    bundled.push(join(root, "resources", "ripgrep", `${platform}-${arch}`, exe));
  }
  return [...new Set([...bundled.filter((path) => exists(path)), "rg"])];
}

async function collectCandidates(): Promise<string[]> {
  const app = await loadElectronApp();
  const devRoots = [process.cwd()];
  if (app && !app.isPackaged) devRoots.unshift(app.getAppPath());
  return ripgrepCandidates({
    resourcesPath: electronProcess.resourcesPath,
    envResourcesDir: process.env.JELLYBOT_RESOURCES_DIR,
    devRoots,
  });
}

export function resolveRipgrep(): Promise<string> {
  resolvedPromise ??= (async () => {
    const candidates = await collectCandidates();
    return candidates[0]!;
  })();
  return resolvedPromise;
}

export function probeRipgrepBinary(program: string): Promise<boolean> {
  return new Promise((resolvePromise) => {
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise(ok);
    };
    const child = spawn(program, ["--version"], {
      windowsHide: true,
      stdio: "ignore",
    });
    const timer = setTimeout(() => {
      child.kill();
      finish(false);
    }, PROBE_TIMEOUT_MS);
    child.on("error", () => finish(false));
    child.on("close", (code) => finish(code === 0));
  });
}

export function resolveAvailableRipgrep(programOverride?: string): Promise<string | null> {
  if (programOverride) {
    return probeRipgrepBinary(programOverride).then((ok) => (ok ? programOverride : null));
  }
  availablePromise ??= (async () => {
    const candidates = await collectCandidates();
    for (const candidate of candidates) {
      if (await probeRipgrepBinary(candidate)) return candidate;
    }
    return null;
  })();
  return availablePromise;
}
