import type { CliAgentConfig } from "../../settings/cliAgentsSettings.js";
import { AcpStdioClient } from "../acpClient.js";
import { CodexAppServerClient } from "../codexAppServerClient.js";
import { spawnCliProcess } from "../processTree.js";
import { AcpRpcError } from "../transport.js";
import type {
  AcpAgentConnection,
  CliAgentId,
  CliAgentModeInfo,
  CliAgentModelInfo,
  CliAgentProbeResult,
} from "../types.js";
import { resolveCliLaunch, type ResolvedCliLaunch } from "./resolveBinary.js";

const DEFAULT_MODES: CliAgentModeInfo[] = [
  { id: "agent", label: "Auto" },
  { id: "plan", label: "Plan" },
  { id: "ask", label: "Ask" },
];

const FALLBACK_MODELS: Record<CliAgentId, CliAgentModelInfo[]> = {
  antigravity: [
    { id: "gemini-4-neon", label: "Gemini 4 Neon", isDefault: true },
    { id: "gemini-4-carbon", label: "Gemini 4 Carbon" },
    { id: "claude-opus-5.5", label: "Claude Opus 5.5" },
  ],
  cursor: [
    { id: "auto", label: "Auto", isDefault: true },
    { id: "claude-4.5-sonnet", label: "Claude 4.5 Sonnet" },
    { id: "gpt-5.4", label: "GPT-5.4" },
  ],
  codex: [
    { id: "gpt-5.4", label: "GPT-5.4", isDefault: true },
    { id: "o3", label: "o3" },
  ],
};

export function fallbackModelsForAgent(agentId: CliAgentId): CliAgentModelInfo[] {
  return FALLBACK_MODELS[agentId].map((m) => ({ ...m }));
}

export function spawnCliConnection(
  agentId: CliAgentId,
  config?: Partial<CliAgentConfig>,
  options: { cwd?: string; onDiagnostic?: (line: string) => void } = {},
): { connection: AcpAgentConnection; launch: ResolvedCliLaunch } {
  const launch = resolveCliLaunch(agentId, {
    ...(config?.executablePath ? { executablePath: config.executablePath } : {}),
    ...(config?.runtime ? { runtime: config.runtime } : {}),
  });
  if (!launch) {
    throw new Error(`CLI binary not found for ${agentId}`);
  }

  const child = spawnCliProcess({
    command: launch.command,
    args: launch.args,
    ...(options.cwd ? { cwd: options.cwd } : {}),
  });
  if (!child.stdout || !child.stdin) {
    throw new Error(`Failed to open stdio pipes for ${agentId}`);
  }

  // Always drain stderr so the OS pipe buffer can never fill and deadlock the child process;
  // when `onDiagnostic` is provided, forward complete lines to the structured agent log.
  if (child.stderr) {
    const onDiagnostic = options.onDiagnostic;
    if (onDiagnostic) {
      let stderrBuf = "";
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        stderrBuf += chunk;
        let nl = stderrBuf.indexOf("\n");
        while (nl !== -1) {
          const line = stderrBuf.slice(0, nl).replace(/\r$/, "").trim();
          stderrBuf = stderrBuf.slice(nl + 1);
          if (line) {
            try {
              onDiagnostic(line.length > 2_000 ? `${line.slice(0, 2_000)}…` : line);
            } catch {
              // Ignore diagnostic handler failures.
            }
          }
          nl = stderrBuf.indexOf("\n");
        }
        if (stderrBuf.length > 8_192) {
          const flushed = stderrBuf.trim();
          stderrBuf = "";
          if (flushed) {
            try {
              onDiagnostic(flushed.length > 2_000 ? `${flushed.slice(0, 2_000)}…` : flushed);
            } catch {
              // Ignore.
            }
          }
        }
      });
      child.stderr.on("end", () => {
        const tail = stderrBuf.replace(/\r$/, "").trim();
        stderrBuf = "";
        if (tail) {
          try {
            onDiagnostic(tail.length > 2_000 ? `${tail.slice(0, 2_000)}…` : tail);
          } catch {
            // Ignore.
          }
        }
      });
    } else {
      child.stderr.resume();
    }
  }

  const connection: AcpAgentConnection =
    launch.protocol === "codex-app-server"
      ? new CodexAppServerClient({
          input: child.stdout,
          output: child.stdin,
          child,
          ...(options.onDiagnostic ? { onDiagnostic: options.onDiagnostic } : {}),
        })
      : new AcpStdioClient({
          agentId,
          input: child.stdout,
          output: child.stdin,
          child,
          ...(options.onDiagnostic ? { onDiagnostic: options.onDiagnostic } : {}),
        });

  return { connection, launch };
}

export function isAuthRequiredError(err: unknown): boolean {
  if (err instanceof AcpRpcError) {
    const msg = err.message.toLowerCase();
    if (err.code === -32000 || msg.includes("auth") || msg.includes("login") || msg.includes("unauthenticated")) {
      return true;
    }
  }
  const text = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    text.includes("auth_required") ||
    text.includes("not logged in") ||
    text.includes("please login") ||
    text.includes("unauthenticated")
  );
}

/**
 * Probes a local CLI agent via `initialize` + live model/mode discovery
 * (`session/new` -> `session/close` for ACP agents, `model/list` for Codex),
 * and closes the probe process immediately.
 */
export async function probeCliAgent(
  agentId: CliAgentId,
  config?: Partial<CliAgentConfig>,
): Promise<CliAgentProbeResult> {
  const checkedAt = Date.now();
  const launch = resolveCliLaunch(agentId, {
    ...(config?.executablePath ? { executablePath: config.executablePath } : {}),
    ...(config?.runtime ? { runtime: config.runtime } : {}),
  });

  if (!launch) {
    return {
      agentId,
      status: "missing",
      ...(config?.runtime ? { runtime: config.runtime } : {}),
      models: fallbackModelsForAgent(agentId),
      modes: DEFAULT_MODES,
      checkedAt,
    };
  }

  let connection: AcpAgentConnection | null = null;
  try {
    const spawned = spawnCliConnection(agentId, config);
    connection = spawned.connection;
    const init = await connection.initialize(10_000);

    let models = fallbackModelsForAgent(agentId);
    let modes = DEFAULT_MODES;
    let defaultModel = models.find((m) => m.isDefault)?.id ?? models[0]?.id;

    if (connection instanceof CodexAppServerClient && connection.models.length > 0) {
      models = [...connection.models];
      defaultModel = connection.defaultModel ?? models[0]?.id;
    }

    const needsCodexAuth =
      agentId === "codex" &&
      Array.isArray(init.authMethods) &&
      init.authMethods.length > 0;

    if (spawned.launch.protocol === "acp" && !needsCodexAuth) {
      const acpConn = connection instanceof AcpStdioClient ? connection : null;
      // Cursor requires explicit `authenticate` with `cursor_login` before `session/new`.
      if (
        agentId === "cursor" &&
        init.authMethods?.some((m) => m.id === "cursor_login") &&
        acpConn
      ) {
        await acpConn.authenticate("cursor_login");
      }

      const probeCwd =
        spawned.launch.runtime === "wsl" ? "/tmp" : process.cwd();
      const probeSess = await connection.newSession({
        cwd: probeCwd,
        mcpServers: [],
      });
      if (probeSess.models.length > 0) {
        models = probeSess.models;
        defaultModel =
          probeSess.currentModelId ??
          models.find((m) => m.isDefault)?.id ??
          models[0]?.id;
      }
      if (probeSess.modes.length > 0) {
        modes = probeSess.modes;
      }
      if (acpConn) {
        await acpConn.closeSession(probeSess.sessionId).catch(() => {});
      }
    }

    return {
      agentId,
      status: needsCodexAuth ? "auth_required" : "ready",
      ...(init.agentInfo?.version ? { version: init.agentInfo.version } : {}),
      executablePath: launch.displayPath,
      runtime: launch.runtime,
      models,
      modes,
      ...(defaultModel ? { defaultModel } : {}),
      checkedAt,
    };
  } catch (err) {
    const status = isAuthRequiredError(err) ? "auth_required" : "error";
    return {
      agentId,
      status,
      executablePath: launch.displayPath,
      runtime: launch.runtime,
      models: fallbackModelsForAgent(agentId),
      modes: DEFAULT_MODES,
      error: err instanceof Error ? err.message : String(err),
      checkedAt,
    };
  } finally {
    if (connection) {
      await connection.close().catch(() => {});
    }
  }
}
