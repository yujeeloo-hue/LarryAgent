import {
  mcpManager,
  type McpManager,
  type McpServerConnection,
  type McpToolInvoker,
} from "../mcp/manager.js";
import { agentLogWarn } from "../logging/agentLog.js";
import { forgetUnrealEditor, listUnrealEditors, rememberUnrealEditor } from "./editorBinding.js";
import { toolResultText } from "./editorClient.js";
import {
  UNREAL_EDITOR_CAPABILITIES_TOOL,
  UNREAL_EDITOR_PROTOCOL_TOOLS,
  UNREAL_EDITOR_STATUS_NOTIFICATION,
  parseUnrealEditorCapabilities,
  parseUnrealEditorPushDeclaration,
  parseUnrealEditorStatus,
  projectFileKey,
  type UnrealEditorCapabilities,
  type UnrealEditorStatus,
} from "./editorProtocol.js";

const PULL_PROBE_INTERVAL_MS = 5_000;
const PROBE_TIMEOUT_MS = 8_000;
const HEARTBEAT_MISS_FACTOR = 3;
const SILENT_PUSH_RESCUES = 2;
const BOUND_FAILURE_THRESHOLD = 2;
const UNBOUND_RECONNECT_THRESHOLD = 3;
const SHUTDOWN_RECONNECT_DELAY_MS = 2_000;

type PushSession = {
  callTool: McpToolInvoker;
  stillCurrent: () => boolean;
  reconnect: () => void;
  connectedAt: number;
  heartbeatIntervalMs: number;
  lastStatus: UnrealEditorStatus;
  timer: ReturnType<typeof setTimeout> | null;
  rescues: number;
  silentLogged: boolean;
};

type PullSession = {
  timer: ReturnType<typeof setTimeout> | null;
  nudge: () => void;
};

type CapabilitiesQueryResult =
  | { ok: true; capabilities: UnrealEditorCapabilities }
  | { ok: false; reason: "tool_error" | "invalid_payload" | "exception"; detail: string };

export async function bindUnrealEditorSession(
  serverId: string,
  toolNames: readonly string[],
  callTool: McpToolInvoker,
  stillCurrent: () => boolean,
  now = Date.now(),
  signal?: AbortSignal,
): Promise<boolean> {
  if (!stillCurrent()) return false;
  if (!toolNames.includes(UNREAL_EDITOR_CAPABILITIES_TOOL)) {
    forgetUnrealEditor(serverId);
    return false;
  }
  const outcome = await queryCapabilitiesDetailed(callTool, signal);
  if (!stillCurrent()) return false;
  if (!outcome.ok) {
    forgetUnrealEditor(serverId);
    return false;
  }
  rememberBinding(serverId, outcome.capabilities, "probe", now, Date.now());
  return true;
}

function isBound(serverId: string): boolean {
  return listUnrealEditors().some((binding) => binding.serverId === serverId);
}

export function installUnrealEditorMcp(manager: McpManager = mcpManager): void {
  const pullSessions = new Map<string, PullSession>();
  const pushSessions = new Map<string, PushSession>();
  const pendingStatus = new Map<string, UnrealEditorStatus>();
  const lastLoggedFailure = new Map<string, string>();

  const logProbeFailureOnce = (
    serverId: string,
    outcome: Extract<CapabilitiesQueryResult, { ok: false }>,
  ): void => {
    const key = `${outcome.reason}:${outcome.detail}`;
    if (lastLoggedFailure.get(serverId) === key) return;
    lastLoggedFailure.set(serverId, key);
    agentLogWarn("unreal.capabilities_probe_failed", {
      serverId,
      reason: outcome.reason,
      detail: outcome.detail,
    });
  };

  const stopServer = (serverId: string): void => {
    const pull = pullSessions.get(serverId);
    if (pull?.timer) clearTimeout(pull.timer);
    pullSessions.delete(serverId);
    const session = pushSessions.get(serverId);
    if (session?.timer) clearTimeout(session.timer);
    pushSessions.delete(serverId);
    lastLoggedFailure.delete(serverId);
  };

  const armWatchdog = (serverId: string, session: PushSession): void => {
    if (session.timer) clearTimeout(session.timer);
    session.timer = null;
    if (!session.stillCurrent()) return;
    const timer = setTimeout(() => {
      session.timer = null;
      void rescue(serverId, session);
    }, session.heartbeatIntervalMs * HEARTBEAT_MISS_FACTOR);
    timer.unref();
    session.timer = timer;
  };

  const rescue = async (serverId: string, session: PushSession): Promise<void> => {
    if (!session.stillCurrent() || pushSessions.get(serverId) !== session) return;
    const outcome = await queryCapabilitiesDetailed(
      session.callTool,
      AbortSignal.timeout(PROBE_TIMEOUT_MS),
    );
    if (!session.stillCurrent() || pushSessions.get(serverId) !== session) return;
    if (!outcome.ok) {
      logProbeFailureOnce(serverId, outcome);
      const wasBound = isBound(serverId);
      forgetUnrealEditor(serverId);
      if (wasBound) session.reconnect();
      return;
    }
    lastLoggedFailure.delete(serverId);
    rememberBinding(serverId, outcome.capabilities, "push", session.connectedAt, Date.now());
    session.rescues += 1;
    if (session.rescues >= SILENT_PUSH_RESCUES && !session.silentLogged) {
      session.silentLogged = true;
      agentLogWarn("unreal.push_silent", {
        serverId,
        heartbeatIntervalMs: session.heartbeatIntervalMs,
      });
    }
    armWatchdog(serverId, session);
  };

  const applyStatus = (
    serverId: string,
    session: PushSession,
    status: UnrealEditorStatus,
  ): void => {
    session.lastStatus = status;
    session.heartbeatIntervalMs = status.heartbeatIntervalMs;
    session.rescues = 0;
    if (status.shuttingDown) {
      if (session.timer) clearTimeout(session.timer);
      session.timer = null;
      forgetUnrealEditor(serverId);
      const timer = setTimeout(() => {
        session.timer = null;
        if (!session.stillCurrent() || pushSessions.get(serverId) !== session) return;
        session.reconnect();
      }, SHUTDOWN_RECONNECT_DELAY_MS);
      timer.unref();
      session.timer = timer;
      return;
    }
    lastLoggedFailure.delete(serverId);
    rememberBinding(serverId, status, "push", session.connectedAt, Date.now());
    armWatchdog(serverId, session);
  };

  const connectPush = (
    connection: McpServerConnection,
    declared: UnrealEditorStatus,
    previous: PushSession | undefined,
  ): void => {
    const { serverId } = connection;
    const initial = pendingStatus.get(serverId) ?? previous?.lastStatus ?? declared;
    pendingStatus.delete(serverId);
    const session: PushSession = {
      callTool: connection.callTool,
      stillCurrent: connection.stillCurrent,
      reconnect: connection.reconnect,
      connectedAt: previous?.connectedAt ?? Date.now(),
      heartbeatIntervalMs: initial.heartbeatIntervalMs,
      lastStatus: initial,
      timer: null,
      rescues: 0,
      silentLogged: previous?.silentLogged ?? false,
    };
    pushSessions.set(serverId, session);
    applyStatus(serverId, session, initial);
  };

  const connectPull = async (connection: McpServerConnection): Promise<void> => {
    const { serverId, toolNames, callTool, stillCurrent, transport, reconnect } = connection;
    if (!toolNames.includes(UNREAL_EDITOR_CAPABILITIES_TOOL)) {
      forgetUnrealEditor(serverId);
      return;
    }
    const connectedAt = Date.now();
    const initialOutcome = await queryCapabilitiesDetailed(
      callTool,
      AbortSignal.timeout(PROBE_TIMEOUT_MS),
    );
    if (!stillCurrent()) return;

    let everBound = false;
    let consecutiveFailures = 0;
    if (initialOutcome.ok) {
      everBound = true;
      lastLoggedFailure.delete(serverId);
      rememberBinding(serverId, initialOutcome.capabilities, "probe", connectedAt, Date.now());
    } else {
      consecutiveFailures = 1;
      logProbeFailureOnce(serverId, initialOutcome);
      forgetUnrealEditor(serverId);
    }

    if (transport !== "http" && everBound) return;

    let checking = false;
    const pullSession: PullSession = {
      timer: null,
      nudge: () => {
        if (!stillCurrent() || pullSessions.get(serverId) !== pullSession) return;
        if (isBound(serverId) || checking) return;
        if (pullSession.timer) {
          clearTimeout(pullSession.timer);
          pullSession.timer = null;
        }
        void recheck();
      },
    };
    pullSessions.set(serverId, pullSession);

    const schedule = (): void => {
      if (!stillCurrent() || pullSessions.get(serverId) !== pullSession) return;
      if (pullSession.timer) clearTimeout(pullSession.timer);
      const timer = setTimeout(() => {
        pullSession.timer = null;
        void recheck();
      }, PULL_PROBE_INTERVAL_MS);
      timer.unref();
      pullSession.timer = timer;
    };

    const recheck = async (): Promise<void> => {
      if (checking || !stillCurrent() || pullSessions.get(serverId) !== pullSession) return;
      checking = true;
      const outcome = await queryCapabilitiesDetailed(
        callTool,
        AbortSignal.timeout(PROBE_TIMEOUT_MS),
      );
      checking = false;
      if (!stillCurrent() || pullSessions.get(serverId) !== pullSession) return;

      if (outcome.ok) {
        everBound = true;
        consecutiveFailures = 0;
        lastLoggedFailure.delete(serverId);
        rememberBinding(serverId, outcome.capabilities, "probe", connectedAt, Date.now());
        if (transport !== "http") {
          pullSessions.delete(serverId);
          return;
        }
        schedule();
        return;
      }

      consecutiveFailures += 1;
      logProbeFailureOnce(serverId, outcome);

      if (everBound) {
        if (consecutiveFailures >= BOUND_FAILURE_THRESHOLD) {
          forgetUnrealEditor(serverId);
          pullSessions.delete(serverId);
          reconnect();
          return;
        }
        schedule();
        return;
      }

      forgetUnrealEditor(serverId);
      if (transport === "http" && consecutiveFailures >= UNBOUND_RECONNECT_THRESHOLD) {
        pullSessions.delete(serverId);
        reconnect();
        return;
      }
      schedule();
    };

    schedule();
  };

  manager.setHiddenMcpToolNames(UNREAL_EDITOR_PROTOCOL_TOOLS);
  manager.setMcpServerProbe({
    async onConnected(connection) {
      const { serverId, toolNames, serverCapabilities } = connection;
      const previous = pushSessions.get(serverId);
      stopServer(serverId);
      if (!connection.stillCurrent()) return;
      const declaration = parseUnrealEditorPushDeclaration(serverCapabilities);
      const pushReady =
        declaration.kind === "push" && toolNames.includes(UNREAL_EDITOR_CAPABILITIES_TOOL);
      if (pushReady) {
        connectPush(connection, declaration.status, previous);
        return;
      }
      if (declaration.kind !== "none") {
        agentLogWarn("unreal.push_declaration_invalid", {
          serverId,
          reason: declaration.kind === "invalid" ? "malformed" : "missing_capabilities_tool",
        });
      }
      pendingStatus.delete(serverId);
      await connectPull(connection);
    },
    onDisconnected: (serverId) => {
      stopServer(serverId);
      pendingStatus.delete(serverId);
      forgetUnrealEditor(serverId);
    },
    onNotification: (serverId, method, params) => {
      if (method !== UNREAL_EDITOR_STATUS_NOTIFICATION) return;
      const status = parseUnrealEditorStatus(params);
      if (!status) {
        agentLogWarn("unreal.push_status_invalid", { serverId });
        return;
      }
      const session = pushSessions.get(serverId);
      if (!session) {
        pendingStatus.set(serverId, status);
        return;
      }
      if (!session.stillCurrent()) return;
      applyStatus(serverId, session, status);
    },
    onNudge: () => {
      for (const session of [...pullSessions.values()]) {
        session.nudge();
      }
    },
  });
}

async function queryCapabilitiesDetailed(
  callTool: McpToolInvoker,
  signal?: AbortSignal,
): Promise<CapabilitiesQueryResult> {
  try {
    const result = await callTool(UNREAL_EDITOR_CAPABILITIES_TOOL, {}, signal);
    if (result.returnCode !== 0) {
      return {
        ok: false,
        reason: "tool_error",
        detail: toolResultText(result).slice(0, 200) || `returnCode=${result.returnCode}`,
      };
    }
    const text = toolResultText(result);
    const parsed = parseUnrealEditorCapabilities(text);
    if (!parsed) {
      return {
        ok: false,
        reason: "invalid_payload",
        detail: text.slice(0, 200) || "empty",
      };
    }
    return { ok: true, capabilities: parsed };
  } catch (err) {
    return {
      ok: false,
      reason: "exception",
      detail: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
    };
  }
}

function rememberBinding(
  serverId: string,
  capabilities: UnrealEditorCapabilities,
  source: "push" | "probe",
  connectedAt: number,
  lastSeenAt: number,
): void {
  rememberUnrealEditor({
    serverId,
    projectFile: capabilities.projectFile,
    projectKey: projectFileKey(capabilities.projectFile),
    engineVersion: capabilities.engineVersion,
    ready: capabilities.ready,
    capabilities: [...capabilities.capabilities],
    connectedAt,
    source,
    lastSeenAt,
  });
}
