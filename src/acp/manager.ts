import type {
  Message,
  SessionContextUsage,
  SessionPlan,
} from "../session/types.js";
import type { CliAgentConfig, CliAgentsSettings } from "../settings/cliAgentsSettings.js";
import type { Workspace } from "../workspace/types.js";
import {
  fallbackModelsForAgent,
  probeCliAgent,
  spawnCliConnection,
} from "./adapters/index.js";
import { AcpTurnEventMapper } from "./eventMapper.js";
import { discoverCliAgentProjects } from "./projectDiscovery.js";
import { AcpRpcError } from "./transport.js";
import {
  CLI_AGENT_IDS,
  type AcpAgentConnection,
  type AcpMcpServerConfig,
  type AcpNormalizedUpdate,
  type AcpPromptContentBlock,
  type AcpSessionListResult,
  type CliAgentId,
  type CliAgentProbeResult,
  type CliAgentProject,
  type CliAgentRuntimeMode,
} from "./types.js";
import { windowsToWslPath, wslToWindowsPath } from "./wslPath.js";

type PoolEntry = {
  key: string;
  agentId: CliAgentId;
  runtime: CliAgentRuntimeMode;
  cwdKey: string;
  sessionId?: string;
  connection: AcpAgentConnection;
  lastUsedAt: number;
  activeCount: number;
};

const IDLE_REAP_MS = 10 * 60_000;
const MAX_IDLE_PER_AGENT = 4;
const PROBE_CACHE_TTL_MS = 60_000;

function normalizeCwdKey(cwd?: string): string {
  const trimmed = cwd?.trim();
  if (!trimmed) return "";
  const slashed = trimmed.replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? slashed.toLowerCase() : slashed;
}

export type AcpAgentManagerOptions = {
  getSettings: () => Promise<CliAgentsSettings>;
  getLarryWorkspaces?: () => Promise<readonly Pick<Workspace, "id" | "name" | "path">[]>;
  onDiagnostic?: (agentId: CliAgentId, line: string) => void;
  /** Optional factory override for unit tests. */
  spawnConnection?: typeof spawnCliConnection;
};

/**
 * Manages live ACP connections (per-session / per-cwd isolated pool + idle cleanup),
 * agent probes, and local project discovery for Antigravity, Cursor, and Codex.
 */
export class AcpAgentManager {
  private readonly getSettings: () => Promise<CliAgentsSettings>;
  private readonly getLarryWorkspaces:
    | (() => Promise<readonly Pick<Workspace, "id" | "name" | "path">[]>)
    | undefined;
  private readonly onDiagnostic: ((agentId: CliAgentId, line: string) => void) | undefined;
  private readonly spawnConnection: typeof spawnCliConnection;

  private readonly pool = new Map<string, PoolEntry>();
  private readonly probeCache = new Map<CliAgentId, CliAgentProbeResult>();
  private readonly inflightProbes = new Map<CliAgentId, Promise<CliAgentProbeResult>>();
  private reapTimer: ReturnType<typeof setInterval> | null = null;
  private ephemeralSeq = 0;
  private disposed = false;

  constructor(options: AcpAgentManagerOptions) {
    this.getSettings = options.getSettings;
    this.getLarryWorkspaces = options.getLarryWorkspaces;
    this.onDiagnostic = options.onDiagnostic;
    this.spawnConnection = options.spawnConnection ?? spawnCliConnection;

    this.reapTimer = setInterval(() => {
      void this.reapIdleConnections();
    }, 60_000);
    this.reapTimer.unref?.();
  }

  private sessionPoolKey(
    agentId: CliAgentId,
    runtime: CliAgentRuntimeMode,
    sessionId: string,
    cwdKey: string,
  ): string {
    return `${agentId}:${runtime}:sess:${sessionId}:${cwdKey}`;
  }

  getCachedProbe(agentId: CliAgentId): CliAgentProbeResult | null {
    return this.probeCache.get(agentId) ?? null;
  }

  /**
   * Merges live `config_option_update` metadata into the cached probe snapshot so
   * composer model / reasoning-effort / mode selectors stay up-to-date without a cold probe.
   */
  applyConfigOptionUpdate(
    agentId: CliAgentId,
    update: Extract<AcpNormalizedUpdate, { kind: "config_option_update" }>,
  ): boolean {
    const cached = this.probeCache.get(agentId);
    if (!cached) return false;
    let changed = false;
    const next: CliAgentProbeResult = { ...cached };
    if (update.models && update.models.length > 0) {
      next.models = update.models;
      changed = true;
    }
    if (update.currentModelId && next.defaultModel !== update.currentModelId) {
      next.defaultModel = update.currentModelId;
      changed = true;
    }
    if (update.modes && update.modes.length > 0) {
      next.modes = update.modes;
      changed = true;
    }
    if (changed) {
      this.probeCache.set(agentId, next);
    }
    return changed;
  }

  /**
   * Lists existing remote sessions known to the external CLI agent via ACP `session/list`
   * (or Codex `thread/list`). Returns an empty list gracefully when the agent does not
   * advertise or support session listing.
   */
  async listRemoteSessions(
    agentId: CliAgentId,
    options: { cwd?: string; cursor?: string } = {},
  ): Promise<AcpSessionListResult> {
    if (this.disposed) return { sessions: [] };
    const settings = await this.getSettings();
    const cfg = settings.agents[agentId];
    if (cfg.enabled === false) return { sessions: [] };
    const runtime: CliAgentRuntimeMode =
      agentId === "cursor" && cfg.runtime === "wsl" ? "wsl" : "native";
    const effectiveCwd =
      options.cwd && runtime === "wsl" && process.platform === "win32"
        ? windowsToWslPath(options.cwd)
        : options.cwd;

    let borrowed: PoolEntry | undefined;
    for (const [key, candidate] of this.pool) {
      if (!candidate.connection.isAlive) {
        this.pool.delete(key);
        continue;
      }
      if (
        candidate.agentId === agentId &&
        candidate.runtime === runtime &&
        candidate.activeCount === 0
      ) {
        borrowed = candidate;
        break;
      }
    }

    let tempConn: AcpAgentConnection | null = null;
    let conn: AcpAgentConnection;
    if (borrowed) {
      borrowed.activeCount += 1;
      borrowed.lastUsedAt = Date.now();
      conn = borrowed.connection;
    } else {
      const spawned = this.spawnConnection(agentId, cfg, {
        ...(options.cwd ? { cwd: options.cwd } : {}),
        ...(this.onDiagnostic
          ? { onDiagnostic: (line) => this.onDiagnostic?.(agentId, line) }
          : {}),
      });
      tempConn = spawned.connection;
      conn = tempConn;
      try {
        const init = await conn.initialize(10_000);
        if (
          agentId === "cursor" &&
          init.authMethods?.some((m) => m.id === "cursor_login") &&
          conn.authenticate
        ) {
          await conn.authenticate("cursor_login");
        }
      } catch {
        await tempConn.close().catch(() => {});
        return { sessions: [] };
      }
    }

    try {
      if (!conn.listSessions) return { sessions: [] };
      const res = await conn.listSessions({
        ...(effectiveCwd ? { cwd: effectiveCwd } : {}),
        ...(options.cursor ? { cursor: options.cursor } : {}),
      });
      const sessions = res.sessions.map((s) => ({
        ...s,
        cwd:
          runtime === "wsl" && process.platform === "win32" && s.cwd
            ? wslToWindowsPath(s.cwd)
            : s.cwd,
      }));
      return {
        sessions,
        ...(res.nextCursor ? { nextCursor: res.nextCursor } : {}),
      };
    } catch (err) {
      if (err instanceof AcpRpcError) {
        return { sessions: [] };
      }
      this.onDiagnostic?.(
        agentId,
        `[acp] listRemoteSessions failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { sessions: [] };
    } finally {
      if (borrowed) {
        borrowed.activeCount = Math.max(0, borrowed.activeCount - 1);
        borrowed.lastUsedAt = Date.now();
      }
      if (tempConn) {
        await tempConn.close().catch(() => {});
      }
    }
  }

  /**
   * Loads an existing remote CLI session via `session/load` (or Codex `thread/resume`)
   * and captures its replayed history (`user_message_chunk`, `agent_message_chunk`,
   * `agent_thought_chunk`, `tool_call`, `plan`, `usage_update`, `session_info_update`)
   * into Larry messages while keeping the warm connection pooled for follow-up turns.
   */
  async loadRemoteSessionTranscript(
    agentId: CliAgentId,
    remoteSessionId: string,
    cwd: string,
    options: {
      localSessionId?: string;
      mcpServers?: AcpMcpServerConfig[];
    } = {},
  ): Promise<{
    messages: Message[];
    plan: SessionPlan | null;
    title?: string;
    contextUsage?: SessionContextUsage;
    model?: string;
    mode?: string;
  }> {
    const { connection, runtime, release } = await this.acquireConnection(
      agentId,
      cwd,
      options.localSessionId ? { sessionId: options.localSessionId } : undefined,
    );
    const effectiveCwd =
      runtime === "wsl" && process.platform === "win32"
        ? windowsToWslPath(cwd)
        : cwd;
    const messages: Message[] = [];
    let latestPlan: SessionPlan | null = null;
    let latestTitle: string | undefined;
    let latestContextUsage: SessionContextUsage | undefined;
    let latestModel: string | undefined;
    let latestMode: string | undefined;

    const mapper = new AcpTurnEventMapper(messages, {
      onStreamEvent: () => {},
      onPlanUpdate: (plan) => {
        latestPlan = plan;
      },
      onSessionInfoUpdate: (info) => {
        if (info.title) latestTitle = info.title;
      },
      onModeUpdate: (modeId) => {
        latestMode = modeId;
      },
      onConfigOptionUpdate: (upd) => {
        if (upd.currentModelId) latestModel = upd.currentModelId;
        if (upd.currentModeId) latestMode = upd.currentModeId;
      },
      onContextUsage: (usage) => {
        if (usage.usedTokens > 0 || usage.limitTokens !== undefined) {
          latestContextUsage = {
            usedTokens: usage.usedTokens,
            ...(usage.limitTokens !== undefined ? { limitTokens: usage.limitTokens } : {}),
            ...(usage.cachedTokens !== undefined ? { cachedTokens: usage.cachedTokens } : {}),
            ...(usage.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
            source: "provider",
          };
        }
      },
    });

    const off = connection.onUpdate((update) => {
      if (update.sessionId && update.sessionId !== remoteSessionId) return;
      mapper.apply(update);
    });

    try {
      if (connection.loadSession) {
        await connection.loadSession(
          remoteSessionId,
          effectiveCwd,
          options.mcpServers ?? [],
          { replayHistory: true },
        );
      }
    } finally {
      off();
      release();
    }

    return {
      messages,
      plan: latestPlan,
      ...(latestTitle ? { title: latestTitle } : {}),
      ...(latestContextUsage ? { contextUsage: latestContextUsage } : {}),
      ...(latestModel ? { model: latestModel } : {}),
      ...(latestMode ? { mode: latestMode } : {}),
    };
  }

  /**
   * Attempts mid-turn steering (`turn/steer` on Codex, `session/steer` on ACP)
   * on the currently running pooled connection for `localSessionId`.
   */
  async steerSession(
    localSessionId: string,
    remoteSessionId: string,
    prompt: AcpPromptContentBlock[],
  ): Promise<boolean> {
    const trimmedLocal = localSessionId.trim();
    const trimmedRemote = remoteSessionId.trim();
    if (!trimmedLocal || !trimmedRemote) return false;
    for (const entry of this.pool.values()) {
      if (
        entry.sessionId === trimmedLocal &&
        entry.activeCount > 0 &&
        entry.connection.isAlive &&
        entry.connection.steer
      ) {
        return entry.connection.steer(trimmedRemote, prompt).catch(() => false);
      }
    }
    return false;
  }

  /**
   * Forks an existing remote CLI session via ACP `session/fork` or Codex `thread/fork`,
   * binding the warm pooled connection to `options.localSessionId` when provided.
   */
  async forkRemoteSession(
    agentId: CliAgentId,
    remoteSessionId: string,
    cwd: string,
    options: {
      localSessionId?: string;
      mcpServers?: AcpMcpServerConfig[];
    } = {},
  ): Promise<{ remoteSessionId: string }> {
    const { connection, runtime, release } = await this.acquireConnection(
      agentId,
      cwd,
      options.localSessionId ? { sessionId: options.localSessionId } : undefined,
    );
    const effectiveCwd =
      runtime === "wsl" && process.platform === "win32"
        ? windowsToWslPath(cwd)
        : cwd;
    try {
      if (!connection.forkSession) {
        throw new Error(`${agentId} does not support session forking`);
      }
      const forked = await connection.forkSession(
        remoteSessionId,
        effectiveCwd,
        options.mcpServers ?? [],
      );
      return { remoteSessionId: forked.sessionId };
    } finally {
      release();
    }
  }

  async getSidebarCollapsedAgents(): Promise<CliAgentId[] | undefined> {
    const settings = await this.getSettings();
    return settings.sidebarCollapsedAgents;
  }

  async probe(
    agentId: CliAgentId,
    options: { force?: boolean } = {},
  ): Promise<CliAgentProbeResult> {
    const cached = this.probeCache.get(agentId);
    if (!options.force && cached && Date.now() - cached.checkedAt < PROBE_CACHE_TTL_MS) {
      return cached;
    }
    const existing = this.inflightProbes.get(agentId);
    if (existing) return existing;

    const task = (async () => {
      const settings = await this.getSettings();
      const cfg = settings.agents[agentId];
      const res = await probeCliAgent(agentId, cfg);
      this.probeCache.set(agentId, res);
      return res;
    })();

    this.inflightProbes.set(agentId, task);
    try {
      return await task;
    } finally {
      this.inflightProbes.delete(agentId);
    }
  }

  async probeAll(options: { force?: boolean } = {}): Promise<CliAgentProbeResult[]> {
    return Promise.all(CLI_AGENT_IDS.map((id) => this.probe(id, options)));
  }

  async discoverProjects(agentId: CliAgentId): Promise<CliAgentProject[]> {
    const [settings, larryWorkspaces] = await Promise.all([
      this.getSettings(),
      this.getLarryWorkspaces ? this.getLarryWorkspaces().catch(() => []) : Promise.resolve([]),
    ]);
    const cfg = settings.agents[agentId];
    return discoverCliAgentProjects(agentId, {
      larryWorkspaces,
      ...(cfg.manualProjects ? { manualProjects: cfg.manualProjects } : {}),
    });
  }

  async listAgentsSnapshot(options: { forceProbe?: boolean } = {}): Promise<
    Array<{
      agentId: CliAgentId;
      probe: CliAgentProbeResult;
      config: CliAgentConfig;
      projects: CliAgentProject[];
    }>
  > {
    const [settings, probes, projectLists] = await Promise.all([
      this.getSettings(),
      this.probeAll({ force: options.forceProbe === true }),
      Promise.all(CLI_AGENT_IDS.map((id) => this.discoverProjects(id))),
    ]);

    return CLI_AGENT_IDS.map((agentId, idx) => ({
      agentId,
      probe: probes[idx] ?? {
        agentId,
        status: "missing",
        models: fallbackModelsForAgent(agentId),
        modes: [
          { id: "agent", label: "Auto" },
          { id: "plan", label: "Plan" },
          { id: "ask", label: "Ask" },
        ],
        checkedAt: Date.now(),
      },
      config: settings.agents[agentId],
      projects: projectLists[idx] ?? [],
    }));
  }

  /**
   * Acquires (or spawns + initializes) an isolated live ACP connection for the given
   * agent + session + cwd. Concurrent turns never share a busy CLI process, while
   * follow-up turns on the same session reuse their warm process with zero cold start.
   * Caller MUST invoke the returned `release()` when the turn completes.
   */
  async acquireConnection(
    agentId: CliAgentId,
    cwd?: string,
    options?: { sessionId?: string },
  ): Promise<{
    connection: AcpAgentConnection;
    runtime: CliAgentRuntimeMode;
    reused: boolean;
    release: () => void;
  }> {
    if (this.disposed) {
      throw new Error("AcpAgentManager is disposed");
    }
    const settings = await this.getSettings();
    const cfg = settings.agents[agentId];
    const runtime: CliAgentRuntimeMode =
      agentId === "cursor" && cfg.runtime === "wsl" ? "wsl" : "native";
    const cwdKey = normalizeCwdKey(cwd);
    const sessionId = options?.sessionId?.trim() || undefined;

    let entry: PoolEntry | undefined;
    let key: string;

    if (sessionId) {
      const preferredKey = this.sessionPoolKey(agentId, runtime, sessionId, cwdKey);
      const existing = this.pool.get(preferredKey);
      if (existing && !existing.connection.isAlive) {
        this.pool.delete(preferredKey);
      } else if (existing && existing.activeCount === 0) {
        entry = existing;
      }
      key =
        existing && existing.connection.isAlive && existing.activeCount > 0
          ? `${preferredKey}:ephemeral:${++this.ephemeralSeq}`
          : preferredKey;
    } else {
      for (const [candidateKey, candidate] of this.pool) {
        if (!candidate.connection.isAlive) {
          this.pool.delete(candidateKey);
          continue;
        }
        if (
          candidate.agentId === agentId &&
          candidate.runtime === runtime &&
          candidate.cwdKey === cwdKey &&
          !candidate.sessionId &&
          candidate.activeCount === 0
        ) {
          entry = candidate;
          break;
        }
      }
      key = entry?.key ?? `${agentId}:${runtime}:cwd:${cwdKey}:${++this.ephemeralSeq}`;
    }

    const reused = Boolean(entry);
    if (!entry) {
      this.evictExcessIdleConnections(agentId);
      const { connection } = this.spawnConnection(agentId, cfg, {
        ...(cwd ? { cwd } : {}),
        ...(this.onDiagnostic
          ? { onDiagnostic: (line) => this.onDiagnostic?.(agentId, line) }
          : {}),
      });
      try {
        const init = await connection.initialize(12_000);
        if (
          agentId === "cursor" &&
          init.authMethods?.some((m) => m.id === "cursor_login") &&
          connection.authenticate
        ) {
          await connection.authenticate("cursor_login");
        }
      } catch (err) {
        await connection.close().catch(() => {});
        throw err;
      }
      entry = {
        key,
        agentId,
        runtime,
        cwdKey,
        ...(sessionId ? { sessionId } : {}),
        connection,
        lastUsedAt: Date.now(),
        activeCount: 0,
      };
      this.pool.set(key, entry);
      connection.onExit(() => {
        if (this.pool.get(key)?.connection === connection) {
          this.pool.delete(key);
        }
      });
    }

    entry.activeCount += 1;
    entry.lastUsedAt = Date.now();
    let released = false;
    const captured = entry;
    return {
      connection: captured.connection,
      runtime: captured.runtime,
      reused,
      release: () => {
        if (released) return;
        released = true;
        captured.activeCount = Math.max(0, captured.activeCount - 1);
        captured.lastUsedAt = Date.now();
      },
    };
  }

  /**
   * Releases and closes any idle pooled connection dedicated to `sessionId`
   * (e.g. when the user deletes a CLI Agent session).
   */
  async releaseSession(sessionId: string): Promise<void> {
    const trimmed = sessionId.trim();
    if (!trimmed) return;
    const toClose: PoolEntry[] = [];
    for (const [key, entry] of this.pool) {
      if (entry.sessionId === trimmed && entry.activeCount === 0) {
        this.pool.delete(key);
        toClose.push(entry);
      }
    }
    await Promise.all(toClose.map((e) => e.connection.close().catch(() => {})));
  }

  private evictExcessIdleConnections(agentId: CliAgentId): void {
    const idleForAgent: PoolEntry[] = [];
    for (const [key, entry] of this.pool) {
      if (!entry.connection.isAlive) {
        this.pool.delete(key);
        continue;
      }
      if (entry.agentId === agentId && entry.activeCount === 0) {
        idleForAgent.push(entry);
      }
    }
    if (idleForAgent.length < MAX_IDLE_PER_AGENT) return;
    idleForAgent.sort((a, b) => a.lastUsedAt - b.lastUsedAt);
    const evictCount = idleForAgent.length - MAX_IDLE_PER_AGENT + 1;
    for (const victim of idleForAgent.slice(0, evictCount)) {
      this.pool.delete(victim.key);
      void victim.connection.close().catch(() => {});
    }
  }

  /**
   * Closes any pooled connection for `agentId` (e.g. when runtime or executablePath changes).
   */
  async resetAgent(agentId: CliAgentId): Promise<void> {
    this.probeCache.delete(agentId);
    const toClose: PoolEntry[] = [];
    for (const [key, entry] of this.pool) {
      if (entry.agentId === agentId) {
        this.pool.delete(key);
        toClose.push(entry);
      }
    }
    await Promise.all(toClose.map((e) => e.connection.close().catch(() => {})));
  }

  async reapIdleConnections(now = Date.now()): Promise<void> {
    const expired: PoolEntry[] = [];
    for (const [key, entry] of this.pool) {
      if (entry.activeCount === 0 && now - entry.lastUsedAt >= IDLE_REAP_MS) {
        this.pool.delete(key);
        expired.push(entry);
      }
    }
    await Promise.all(expired.map((e) => e.connection.close().catch(() => {})));
  }

  async disposeAll(): Promise<void> {
    this.disposed = true;
    if (this.reapTimer) {
      clearInterval(this.reapTimer);
      this.reapTimer = null;
    }
    const entries = [...this.pool.values()];
    this.pool.clear();
    await Promise.all(entries.map((e) => e.connection.close().catch(() => {})));
  }
}
