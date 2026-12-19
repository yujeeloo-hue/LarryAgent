import { existsSync, readdirSync } from "node:fs";
import os from "node:os";
import { delimiter, join } from "node:path";
import type { CliAgentId, CliAgentRuntimeMode } from "../types.js";

export type ResolvedCliLaunch = {
  command: string;
  args: string[];
  displayPath: string;
  protocol: "acp" | "codex-app-server";
  runtime: CliAgentRuntimeMode;
};

function findInPath(
  names: readonly string[],
  envPath: string = process.env.PATH ?? "",
  platform: NodeJS.Platform = process.platform,
): string | null {
  const dirs = envPath.split(delimiter).filter(Boolean);
  const exts =
    platform === "win32" ? [".exe", ".cmd", ".bat", ".ps1", ""] : [""];

  for (const dir of dirs) {
    for (const name of names) {
      for (const ext of exts) {
        const candidate = join(dir, name.endsWith(ext) ? name : `${name}${ext}`);
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  return null;
}

function findFirstExisting(paths: readonly string[]): string | null {
  for (const p of paths) {
    if (p && existsSync(p)) return p;
  }
  return null;
}

/**
 * Resolves the newest direct Node.js entry of Cursor Agent on Windows
 * (`%LOCALAPPDATA%\cursor-agent\versions\<ver>\node.exe` + `index.js`) so we
 * bypass the PowerShell wrapper and get clean binary stdio pipes.
 */
function findCursorDirectNodeWindows(localAppData: string): {
  nodeExe: string;
  indexJs: string;
} | null {
  const versionsDir = join(localAppData, "cursor-agent", "versions");
  if (!existsSync(versionsDir)) return null;
  try {
    const entries = readdirSync(versionsDir)
      .filter(
        (ver) =>
          existsSync(join(versionsDir, ver, "node.exe")) &&
          existsSync(join(versionsDir, ver, "index.js")),
      )
      .sort();
    const latest = entries[entries.length - 1];
    if (!latest) return null;
    return {
      nodeExe: join(versionsDir, latest, "node.exe"),
      indexJs: join(versionsDir, latest, "index.js"),
    };
  } catch {
    return null;
  }
}

export function resolveCliLaunch(
  agentId: CliAgentId,
  options: {
    executablePath?: string | null;
    runtime?: CliAgentRuntimeMode;
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
  } = {},
): ResolvedCliLaunch | null {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = os.homedir();
  const localAppData = env.LOCALAPPDATA || join(home, "AppData", "Local");
  const appData = env.APPDATA || join(home, "AppData", "Roaming");
  const envPath = env.PATH ?? env.Path ?? "";
  const customPath = options.executablePath?.trim() || null;

  if (agentId === "antigravity") {
    const exe =
      (customPath && existsSync(customPath) ? customPath : null) ??
      findInPath(["agy"], envPath, platform) ??
      findFirstExisting(
        platform === "win32"
          ? [
              join(localAppData, "agy", "bin", "agy.exe"),
              join(localAppData, "Programs", "Antigravity", "bin", "agy.exe"),
              join(localAppData, "Programs", "Antigravity", "bin", "agy.cmd"),
            ]
          : [
              "/usr/local/bin/agy",
              "/opt/homebrew/bin/agy",
              join(home, ".local", "bin", "agy"),
            ],
      );
    if (!exe) return null;
    return {
      command: exe,
      args: ["acp"],
      displayPath: exe,
      protocol: "acp",
      runtime: "native",
    };
  }

  if (agentId === "cursor") {
    if (platform === "win32" && options.runtime === "wsl") {
      const wslExe =
        findInPath(["wsl"], envPath, platform) ?? "C:\\Windows\\System32\\wsl.exe";
      if (!existsSync(wslExe)) return null;
      const innerCmd = customPath ? `"${customPath}" --trust acp` : "agent --trust acp";
      return {
        command: wslExe,
        args: ["-e", "bash", "-lc", innerCmd],
        displayPath: `wsl:${customPath ?? "agent"}`,
        protocol: "acp",
        runtime: "wsl",
      };
    }

    if (customPath && existsSync(customPath)) {
      return {
        command: customPath,
        args: ["--trust", "acp"],
        displayPath: customPath,
        protocol: "acp",
        runtime: "native",
      };
    }

    if (platform === "win32") {
      const direct = findCursorDirectNodeWindows(localAppData);
      if (direct) {
        return {
          command: direct.nodeExe,
          args: [direct.indexJs, "--trust", "acp"],
          displayPath: join(localAppData, "cursor-agent", "agent.cmd"),
          protocol: "acp",
          runtime: "native",
        };
      }
      const fallbackWin =
        findInPath(["agent", "cursor-agent"], envPath, platform) ??
        findFirstExisting([
          join(localAppData, "cursor-agent", "agent.cmd"),
          join(localAppData, "cursor-agent", "cursor-agent.cmd"),
        ]);
      if (!fallbackWin) return null;
      return {
        command: fallbackWin,
        args: ["--trust", "acp"],
        displayPath: fallbackWin,
        protocol: "acp",
        runtime: "native",
      };
    }

    const unixExe =
      findInPath(["agent", "cursor-agent"], envPath, platform) ??
      findFirstExisting([
        join(home, ".local", "bin", "agent"),
        join(home, ".local", "bin", "cursor-agent"),
        "/usr/local/bin/agent",
        "/opt/homebrew/bin/agent",
      ]);
    if (!unixExe) return null;
    return {
      command: unixExe,
      args: ["--trust", "acp"],
      displayPath: unixExe,
      protocol: "acp",
      runtime: "native",
    };
  }

  // Codex: prefer `codex-acp` if explicitly configured or installed on PATH;
  // otherwise use native `codex app-server --stdio` through our built-in ACP bridge.
  if (customPath && existsSync(customPath)) {
    const isAcpBin = customPath.toLowerCase().includes("codex-acp");
    return {
      command: customPath,
      args: isAcpBin ? [] : ["app-server", "--stdio"],
      displayPath: customPath,
      protocol: isAcpBin ? "acp" : "codex-app-server",
      runtime: "native",
    };
  }

  const acpBin = findInPath(["codex-acp"], envPath, platform);
  if (acpBin) {
    return {
      command: acpBin,
      args: [],
      displayPath: acpBin,
      protocol: "acp",
      runtime: "native",
    };
  }

  const codexBin =
    findInPath(["codex"], envPath, platform) ??
    findFirstExisting(
      platform === "win32"
        ? [
            join(localAppData, "Programs", "OpenAI", "Codex", "bin", "codex.exe"),
            join(appData, "npm", "codex.cmd"),
            join(home, ".cargo", "bin", "codex.exe"),
          ]
        : [
            "/usr/local/bin/codex",
            "/opt/homebrew/bin/codex",
            join(home, ".local", "bin", "codex"),
            join(home, ".cargo", "bin", "codex"),
          ],
    );
  if (!codexBin) return null;
  return {
    command: codexBin,
    args: ["app-server", "--stdio"],
    displayPath: codexBin,
    protocol: "codex-app-server",
    runtime: "native",
  };
}
