import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { terminateLaunchedProcess } from "../debug/killProcessTree.js";
import { parseHookJsonOutput } from "./parseOutput.js";
import type { HookEventName, HookJsonOutput, HookPayload } from "./types.js";

const DEFAULT_COMMAND_TIMEOUT_SEC = 60;
const PLAIN_TEXT_CONTEXT_EVENTS: ReadonlySet<HookEventName> = new Set([
  "SessionStart",
  "UserPromptSubmit",
]);

export type CommandHookOutcome =
  | {
      kind: "ok";
      output: HookJsonOutput;
      exitCode: number;
      envExports?: Record<string, string>;
    }
  | {
      kind: "blocked";
      reason: string;
      exitCode: number;
    }
  | {
      kind: "error";
      message: string;
      exitCode: number | null;
      timedOut?: boolean;
    };

export function shellQuoteForPlatform(
  value: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === "win32") {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function expandHookCommandEnvVars(
  command: string,
  env: Record<string, string>,
): string {
  return command.replace(
    /\$(?:(CLAUDE_PROJECT_DIR|LARRY_PROJECT_DIR|LARRY_SESSION_ID)|\{(CLAUDE_PROJECT_DIR|LARRY_PROJECT_DIR|LARRY_SESSION_ID)\})/g,
    (match, bare: string | undefined, braced: string | undefined) => {
      const name = bare ?? braced ?? "";
      return Object.prototype.hasOwnProperty.call(env, name) ? env[name]! : match;
    },
  );
}

export function resolveCommandForShell(
  command: string,
  cwd: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const trimmed = command.trim();
  if (!trimmed) return "";

  if (isAbsolute(trimmed) && existsSync(trimmed)) {
    return shellQuoteForPlatform(trimmed, platform);
  }

  const first = trimmed.split(/\s+/)[0] ?? trimmed;
  if (
    !isAbsolute(first) &&
    (first.startsWith("./") ||
      first.startsWith("../") ||
      first.startsWith(".larry/") ||
      first.startsWith(".claude/") ||
      first.startsWith(".\\") ||
      first.startsWith("..\\"))
  ) {
    const rest = trimmed.slice(first.length).trimStart();
    const abs = resolve(cwd, first);
    const quoted = shellQuoteForPlatform(abs, platform);
    return rest ? `${quoted} ${rest}` : quoted;
  }

  if (isAbsolute(first) && existsSync(first)) {
    const rest = trimmed.slice(first.length).trimStart();
    const quoted = shellQuoteForPlatform(first, platform);
    return rest ? `${quoted} ${rest}` : quoted;
  }

  return trimmed;
}

export function parseEnvExportFile(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const stripped = line.startsWith("export ") ? line.slice(7).trim() : line;
    const eq = stripped.indexOf("=");
    if (eq <= 0) continue;
    const key = stripped.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = stripped.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

function tryParseJsonFromStdout(
  stdout: string,
): { ok: true; value: unknown } | { ok: false } {
  const trimmed = stdout.trim();
  if (!trimmed) return { ok: true, value: {} };
  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch {
    const lines = trimmed
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const last = lines[lines.length - 1] ?? "";
    if (!last) return { ok: false };
    try {
      return { ok: true, value: JSON.parse(last) };
    } catch {
      return { ok: false };
    }
  }
}

export async function runCommandHook(input: {
  event: HookEventName;
  command: string;
  cwd: string;
  workspacePath: string;
  payload: HookPayload;
  extraEnv?: Record<string, string>;
  timeoutSec?: number;
  signal?: AbortSignal;
}): Promise<CommandHookOutcome> {
  const timeoutSec =
    typeof input.timeoutSec === "number" && input.timeoutSec > 0
      ? input.timeoutSec
      : DEFAULT_COMMAND_TIMEOUT_SEC;

  const baseVars: Record<string, string> = {
    CLAUDE_PROJECT_DIR: input.workspacePath,
    LARRY_PROJECT_DIR: input.workspacePath,
    LARRY_SESSION_ID: input.payload.session_id,
  };

  let envFilePath: string | null = null;
  if (input.event === "SessionStart") {
    envFilePath = join(tmpdir(), `larry-hook-env-${randomUUID()}.sh`);
    baseVars.CLAUDE_ENV_FILE = envFilePath;
  }

  const expandedCommand = expandHookCommandEnvVars(input.command, baseVars);
  const commandLine = resolveCommandForShell(expandedCommand, input.cwd);
  if (!commandLine) {
    return { kind: "error", message: "Hook command is empty", exitCode: null };
  }

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...(input.extraEnv ?? {}),
    ...baseVars,
  };

  const stdinJson = `${JSON.stringify(input.payload)}\n`;

  const outcome = await new Promise<CommandHookOutcome>((resolvePromise) => {
    let settled = false;
    const settle = (result: CommandHookOutcome) => {
      if (settled) return;
      settled = true;
      resolvePromise(result);
    };

    const isWin = process.platform === "win32";
    const shell = isWin ? process.env.ComSpec || "cmd.exe" : "/bin/sh";
    const shellArgs = isWin ? ["/d", "/s", "/c", commandLine] : ["-c", commandLine];

    const child = spawn(shell, shellArgs, {
      cwd: input.cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: !isWin,
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });

    const timer = setTimeout(() => {
      void terminateLaunchedProcess(child);
      settle({
        kind: "error",
        message: `Hook timed out after ${timeoutSec}s`,
        exitCode: null,
        timedOut: true,
      });
    }, timeoutSec * 1000);

    const onAbort = () => {
      clearTimeout(timer);
      void terminateLaunchedProcess(child);
      settle({
        kind: "error",
        message: "Hook aborted",
        exitCode: null,
      });
    };

    if (input.signal) {
      if (input.signal.aborted) {
        onAbort();
        return;
      }
      input.signal.addEventListener("abort", onAbort, { once: true });
    }

    child.on("error", (err) => {
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", onAbort);
      settle({
        kind: "error",
        message: err.message || "Hook spawn failed",
        exitCode: null,
      });
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", onAbort);

      if (code === 2) {
        settle({
          kind: "blocked",
          reason: stderr.trim() || `Blocked by ${input.event} hook (exit 2)`,
          exitCode: 2,
        });
        return;
      }

      if (code !== 0 && code !== null) {
        settle({
          kind: "error",
          message: stderr.trim() || `Hook exited with code ${code}`,
          exitCode: code,
        });
        return;
      }

      const trimmed = stdout.trim();
      if (!trimmed) {
        settle({ kind: "ok", output: {}, exitCode: code ?? 0 });
        return;
      }

      const parsed = tryParseJsonFromStdout(trimmed);
      if (parsed.ok) {
        settle({
          kind: "ok",
          output: parseHookJsonOutput(parsed.value),
          exitCode: code ?? 0,
        });
        return;
      }

      if (PLAIN_TEXT_CONTEXT_EVENTS.has(input.event)) {
        settle({
          kind: "ok",
          output: {
            hookSpecificOutput: {
              hookEventName: input.event,
              additionalContext: trimmed,
            },
          },
          exitCode: code ?? 0,
        });
        return;
      }

      settle({
        kind: "error",
        message: "Hook returned invalid JSON on stdout",
        exitCode: code ?? 0,
      });
    });

    try {
      child.stdin?.write(stdinJson);
      child.stdin?.end();
    } catch {
      // Child may exit before consuming stdin.
    }
  });

  if (envFilePath) {
    try {
      if (existsSync(envFilePath)) {
        const content = await readFile(envFilePath, "utf8");
        const parsedEnv = parseEnvExportFile(content);
        if (outcome.kind === "ok" && Object.keys(parsedEnv).length > 0) {
          outcome.envExports = parsedEnv;
        }
      }
    } catch {
      // Ignore unreadable env file.
    } finally {
      try {
        await unlink(envFilePath);
      } catch {
        // Ignore cleanup failure.
      }
    }
  }

  return outcome;
}
