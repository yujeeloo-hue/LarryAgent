import { accessSync, constants as fsConstants, statSync } from "node:fs";
import { homedir } from "node:os";
import { posix } from "node:path";
import { getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  resolveNodeFromPath,
  unixPathWithNodeLookup,
} from "../debug/debuggeeEnv.js";

export type StdioLaunchInput = {
  command: string;
  args?: readonly string[] | undefined;
  env?: Readonly<Record<string, string>> | undefined;
  cwd?: string | undefined;
  /**
   * When true (plugin MCP servers), bare `node` / `node.exe` commands always run
   * on Larry Agent's embedded Node runtime (`process.execPath` + `ELECTRON_RUN_AS_NODE=1`
   * under Electron) so plugins do not require a user-installed system Node or break
   * on outdated system Node versions.
   *
   * When false (user-configured stdio MCP servers), bare `node` resolves from the
   * augmented PATH first (preserving native addon ABI compatibility with user-installed
   * packages) and falls back to the embedded Node runtime if no system Node exists.
   */
  preferEmbeddedNode?: boolean | undefined;
};

export type StdioLaunchDeps = {
  baseEnv?: Readonly<Record<string, string>> | undefined;
  platform?: NodeJS.Platform | undefined;
  home?: string | undefined;
  execPath?: string | undefined;
  isElectron?: boolean | undefined;
  exists?: ((candidate: string) => boolean) | undefined;
};

export type ResolvedStdioLaunch = {
  command: string;
  args?: string[];
  env: Record<string, string>;
  cwd?: string;
  usedEmbeddedNode: boolean;
};

export function isBareNodeCommand(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  return lower === "node" || lower === "node.exe";
}

function isBareCommandName(command: string): boolean {
  return Boolean(command) && !command.includes("/") && !command.includes("\\");
}

function isExecutableFile(candidate: string, platform: NodeJS.Platform): boolean {
  try {
    if (!statSync(candidate).isFile()) return false;
    if (platform !== "win32") {
      accessSync(candidate, fsConstants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

export function augmentUnixStdioPath(
  basePath: string | undefined,
  explicitPath: string | undefined,
  home: string,
): string {
  const extras = explicitPath ? explicitPath.split(":").filter(Boolean) : [];
  const fallbackSuffix = [
    posix.join(home, "Library", "Application Support", "fnm", "aliases", "default", "bin"),
    posix.join(home, ".local", "share", "mise", "shims"),
    posix.join(home, ".nodenv", "shims"),
    ...(basePath ? basePath.split(":") : []),
  ]
    .filter(Boolean)
    .join(":");
  return unixPathWithNodeLookup(fallbackSuffix, home, extras);
}

export function resolveUnixCommandFromPath(
  command: string,
  pathEnv: string,
  exists: (candidate: string) => boolean = (p) => isExecutableFile(p, "darwin"),
): string | null {
  if (!isBareCommandName(command)) return null;
  for (const dir of pathEnv.split(":")) {
    if (!dir) continue;
    const candidate = posix.join(dir, command);
    if (exists(candidate)) return candidate;
  }
  return null;
}

export function resolveStdioLaunch(
  input: StdioLaunchInput,
  deps?: StdioLaunchDeps,
): ResolvedStdioLaunch {
  const platform = deps?.platform ?? process.platform;
  const home = deps?.home ?? homedir();
  const execPath = deps?.execPath ?? process.execPath;
  const isElectron = deps?.isElectron ?? Boolean(process.versions.electron);
  const exists = deps?.exists ?? ((candidate: string) => isExecutableFile(candidate, platform));
  const baseEnv = deps?.baseEnv ?? getDefaultEnvironment();

  const env: Record<string, string> = {
    ...baseEnv,
    ...(input.env ?? {}),
  };

  if (platform !== "win32") {
    env.PATH = augmentUnixStdioPath(baseEnv.PATH, input.env?.PATH, home);
  }

  const effectivePath =
    platform === "win32" ? (env.PATH ?? env.Path ?? "") : (env.PATH ?? "");

  let command = input.command.trim();
  let usedEmbeddedNode = false;

  const useEmbeddedNode = (): void => {
    if (!execPath) return;
    command = execPath;
    usedEmbeddedNode = true;
    if (isElectron) {
      env.ELECTRON_RUN_AS_NODE = "1";
    }
  };

  if (isBareNodeCommand(command)) {
    if (input.preferEmbeddedNode) {
      useEmbeddedNode();
    } else {
      const systemNode = resolveNodeFromPath(effectivePath, exists, platform);
      if (systemNode) {
        command = systemNode;
      } else {
        useEmbeddedNode();
      }
    }
  } else if (platform !== "win32" && isBareCommandName(command)) {
    const resolved = resolveUnixCommandFromPath(command, effectivePath, exists);
    if (resolved) {
      command = resolved;
    }
  }

  const out: ResolvedStdioLaunch = {
    command,
    env,
    usedEmbeddedNode,
  };
  if (input.args && input.args.length > 0) {
    out.args = [...input.args];
  }
  if (input.cwd) {
    out.cwd = input.cwd;
  }
  return out;
}
