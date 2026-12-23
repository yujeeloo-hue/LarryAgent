import { readFileSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import type { AttachmentDraft } from "../agent/ipcTypes.js";
import type { StreamEvent } from "../llm/streamEvents.js";
import type {
  CliAgentId,
  JsonObject,
  Session,
  SessionEngineId,
} from "../session/types.js";
import type { ReasoningLevelId } from "../shared/reasoningEffort.js";
import { resolveLarryRunModeFromAcp } from "./acpClient.js";
import { AcpTurnEventMapper } from "./eventMapper.js";
import type { AcpAgentManager } from "./manager.js";
import { createAcpPermissionHandler } from "./permissionBridge.js";
import {
  hasAcpSessionCapability,
  type AcpAgentCapabilities,
  type AcpAgentConnection,
  type AcpMcpServerConfig,
  type AcpNormalizedUpdate,
  type AcpPromptContentBlock,
  type AcpUserInputRequest,
  type AcpUserInputResponse,
  type CliAgentRuntimeMode,
} from "./types.js";
import { windowsToWslPath } from "./wslPath.js";

/**
 * Shared execution contract for both Larry's native agent loop and external ACP
 * CLI agents — also serves as the future CoCo delegation boundary.
 */
export interface TurnExecutor {
  readonly engine: SessionEngineId;
  execute(ctx: AcpTurnExecutionContext): Promise<AcpTurnExecutionResult>;
}

export type AcpTurnExecutionContext = {
  session: Session;
  agentId: CliAgentId;
  cwd: string;
  userText: string;
  attachments?: AttachmentDraft[];
  model?: string;
  mode?: string;
  reasoningEffort?: ReasoningLevelId;
  fullPermissions: boolean;
  signal: AbortSignal;
  getMcpServers?: (cwd: string, runtime: CliAgentRuntimeMode) => Promise<AcpMcpServerConfig[]>;
  requestConfirmation: (input: {
    toolName: string;
    arguments: JsonObject;
    command?: string;
  }) => Promise<boolean>;
  requestUserInput?: (req: AcpUserInputRequest) => Promise<AcpUserInputResponse>;
  onStreamEvent: (event: StreamEvent) => void;
  onSessionMutated: () => void;
  onSessionInfoChanged?: () => void;
  onConfigOptionUpdate?: (
    update: Extract<AcpNormalizedUpdate, { kind: "config_option_update" }>,
  ) => void;
  onUsage?: (usage: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    cachedTokens?: number;
    cacheWriteTokens?: number;
    costUsd?: number;
    costCurrency?: string;
  }) => void;
  onWarn?: (event: string, fields: Record<string, unknown>) => void;
};

const MAX_INLINE_MEDIA_BYTES = 20 * 1024 * 1024;

function toAttachmentFileUri(
  rawPath: string,
  effectivePath: string,
  runtime: CliAgentRuntimeMode,
  platform: NodeJS.Platform,
): string {
  if (runtime === "wsl" && platform === "win32") {
    return `file://${effectivePath.startsWith("/") ? effectivePath : `/${effectivePath}`}`;
  }
  try {
    return pathToFileURL(rawPath).href;
  } catch {
    return `file://${effectivePath}`;
  }
}

/**
 * Converts user text + staged `AttachmentDraft[]` into ACP `ContentBlock[]`:
 * - Raster images (up to 20 MB) are sent natively as base64 `{ type: "image", data, mimeType }`.
 * - Audio files (up to 20 MB) are sent natively as `{ type: "audio", data, mimeType }` when
 *   the agent advertises `promptCapabilities.audio`.
 * - Remaining files (video, PDF, code, etc.) are sent as ACP `{ type: "resource_link" }` blocks
 *   when `promptCapabilities.embeddedContext` is advertised, or listed in `<attached_files>`.
 */
export function buildAcpPromptBlocks(
  userText: string,
  attachments: readonly AttachmentDraft[] | undefined,
  runtime: CliAgentRuntimeMode,
  platform: NodeJS.Platform = process.platform,
  promptCapabilities?: AcpAgentCapabilities["promptCapabilities"],
): AcpPromptContentBlock[] {
  const mediaBlocks: AcpPromptContentBlock[] = [];
  const resourceLinks: AcpPromptContentBlock[] = [];
  const filePaths: string[] = [];
  const allowAudio = promptCapabilities?.audio === true;
  const allowEmbeddedContext = promptCapabilities?.embeddedContext === true;

  for (const att of attachments ?? []) {
    const rawPath = att.path.trim();
    if (!rawPath) continue;
    const effectivePath =
      runtime === "wsl" && platform === "win32"
        ? windowsToWslPath(rawPath)
        : rawPath;

    const isRasterImage =
      att.kind === "image" &&
      att.mimeType.startsWith("image/") &&
      att.mimeType !== "image/svg+xml";

    if (isRasterImage) {
      try {
        const st = statSync(rawPath);
        if (st.isFile() && st.size > 0 && st.size <= MAX_INLINE_MEDIA_BYTES) {
          const data = readFileSync(rawPath).toString("base64");
          mediaBlocks.push({
            type: "image",
            data,
            mimeType: att.mimeType,
          });
          continue;
        }
      } catch {
        // Fall through if the file cannot be read.
      }
    }

    const isAudio =
      allowAudio &&
      (att.kind === "audio" || att.mimeType.toLowerCase().startsWith("audio/"));
    if (isAudio) {
      try {
        const st = statSync(rawPath);
        if (st.isFile() && st.size > 0 && st.size <= MAX_INLINE_MEDIA_BYTES) {
          const data = readFileSync(rawPath).toString("base64");
          mediaBlocks.push({
            type: "audio",
            data,
            mimeType: att.mimeType || "audio/wav",
          });
          continue;
        }
      } catch {
        // Fall through if the file cannot be read.
      }
    }

    if (allowEmbeddedContext) {
      let size = att.sizeBytes;
      if (size === undefined) {
        try {
          const st = statSync(rawPath);
          if (st.isFile()) size = st.size;
        } catch {
          // Ignore stat errors.
        }
      }
      resourceLinks.push({
        type: "resource_link",
        uri: toAttachmentFileUri(rawPath, effectivePath, runtime, platform),
        ...(att.name ? { name: att.name } : {}),
        ...(att.mimeType ? { mimeType: att.mimeType } : {}),
        ...(typeof size === "number" && Number.isFinite(size) ? { size } : {}),
      });
      continue;
    }

    filePaths.push(effectivePath);
  }

  let combinedText = userText.trim();
  if (filePaths.length > 0) {
    const listing = `<attached_files>\n${filePaths.map((p) => `- ${p}`).join("\n")}\n</attached_files>`;
    combinedText = combinedText ? `${combinedText}\n\n${listing}` : listing;
  }

  const blocks: AcpPromptContentBlock[] = [];
  if (combinedText.length > 0) {
    blocks.push({ type: "text", text: combinedText });
  }
  blocks.push(...mediaBlocks, ...resourceLinks);
  if (blocks.length === 0) {
    blocks.push({ type: "text", text: userText });
  }
  return blocks;
}

export type AcpTurnTimingMetrics = {
  acquireMs?: number;
  connectionReused?: boolean;
  sessionAction: "reused" | "resumed" | "loaded" | "created" | "recreated";
  sessionReadyMs: number;
  promptConfigMs: number;
  ttftMs?: number;
  toolCalls: number;
};

export type AcpTurnExecutionResult = {
  stopReason: "completed" | "cancelled" | "error";
  errorMessage?: string;
  metrics?: AcpTurnTimingMetrics;
};

/**
 * Executes a single turn against a managed ACP CLI Agent connection, wiring
 * session creation/resume, Shared Memory MCP injection, streaming events,
 * file diffs, permission approvals, and cancellation.
 */
export async function executeAcpTurnWithConnection(
  connection: AcpAgentConnection,
  runtime: CliAgentRuntimeMode,
  ctx: AcpTurnExecutionContext,
): Promise<AcpTurnExecutionResult> {
  const effectiveCwd =
    runtime === "wsl" && process.platform === "win32"
      ? windowsToWslPath(ctx.cwd)
      : ctx.cwd;

  const mcpServers = ctx.getMcpServers
    ? await ctx.getMcpServers(effectiveCwd, runtime).catch(() => [])
    : [];

  let remoteSessionId =
    ctx.session.acp?.agentId === ctx.agentId &&
    ctx.session.acp.remoteSessionId
      ? ctx.session.acp.remoteSessionId
      : "";
  let memoryMcpInjected = ctx.session.acp?.memoryMcpInjected === true;

  const earlyContextUpdates: Array<Extract<AcpNormalizedUpdate, { kind: "context_usage" }>> = [];
  const earlyInfoUpdates: Array<Extract<AcpNormalizedUpdate, { kind: "session_info_update" }>> = [];
  const offEarly = connection.onUpdate((update) => {
    if (update.kind === "context_usage") {
      earlyContextUpdates.push(update);
    } else if (update.kind === "session_info_update") {
      earlyInfoUpdates.push(update);
    }
  });

  let sessionAction: AcpTurnTimingMetrics["sessionAction"] = "created";
  const sessionReadyStart = Date.now();
  try {
    if (remoteSessionId) {
      if (connection.hasLoadedSession?.(remoteSessionId)) {
        sessionAction = "reused";
      } else {
        const canResume =
          Boolean(connection.resumeSession) &&
          hasAcpSessionCapability(connection.capabilities, "resume");
        let attached = false;

        if (canResume && connection.resumeSession) {
          const resumeStart = Date.now();
          try {
            await connection.resumeSession(remoteSessionId, effectiveCwd, mcpServers);
            sessionAction = "resumed";
            attached = true;
          } catch (err) {
            ctx.onWarn?.("acp.session.resume_failed", {
              sessionId: ctx.session.id,
              agentId: ctx.agentId,
              remoteSessionId,
              durationMs: Date.now() - resumeStart,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }

        if (!attached && connection.loadSession) {
          const loadStart = Date.now();
          try {
            await connection.loadSession(remoteSessionId, effectiveCwd, mcpServers);
            sessionAction = "loaded";
            attached = true;
          } catch (err) {
            ctx.onWarn?.("acp.session.load_failed", {
              sessionId: ctx.session.id,
              agentId: ctx.agentId,
              remoteSessionId,
              durationMs: Date.now() - loadStart,
              error: err instanceof Error ? err.message : String(err),
            });
            remoteSessionId = "";
            sessionAction = "recreated";
          }
        } else if (!attached) {
          if (canResume) {
            remoteSessionId = "";
            sessionAction = "recreated";
          } else {
            sessionAction = "reused";
          }
        }
      }
    }

    if (!remoteSessionId) {
      const created = await connection.newSession({
        cwd: effectiveCwd,
        mcpServers,
        ...(ctx.model ? { model: ctx.model } : {}),
        ...(ctx.mode ? { mode: ctx.mode } : {}),
        ...(ctx.reasoningEffort ? { reasoningEffort: ctx.reasoningEffort } : {}),
        fullPermissions: ctx.fullPermissions,
      });
      remoteSessionId = created.sessionId;
      memoryMcpInjected = mcpServers.length > 0;
      if (created.currentModelId && !ctx.session.model) {
        ctx.session.model = created.currentModelId;
      }
    }
  } finally {
    offEarly();
  }
  const sessionReadyMs = Date.now() - sessionReadyStart;

  ctx.session.engine = ctx.agentId;
  ctx.session.acp = {
    agentId: ctx.agentId,
    remoteSessionId,
    cwd: ctx.cwd,
    ...(ctx.mode ? { mode: ctx.mode } : {}),
    memoryMcpInjected,
  };
  ctx.onSessionMutated();

  let sawNonZeroContextUsage = false;
  const applyContextUsage = (
    usage: {
      usedTokens: number;
      limitTokens?: number;
      cachedTokens?: number;
      cacheWriteTokens?: number;
      inputTokens?: number;
      outputTokens?: number;
      costUsd?: number;
      costCurrency?: string;
    },
    emitUsage = true,
  ) => {
    if (usage.usedTokens > 0) sawNonZeroContextUsage = true;
    if (usage.usedTokens > 0 || usage.limitTokens !== undefined) {
      const prev = ctx.session.contextUsage;
      const nextUsed =
        usage.usedTokens > 0 || !(prev.usedTokens > 0)
          ? usage.usedTokens
          : prev.usedTokens;
      const nextLimit = usage.limitTokens ?? prev.limitTokens;
      const nextCached = usage.cachedTokens ?? prev.cachedTokens;
      const nextInput = usage.inputTokens ?? prev.inputTokens;
      ctx.session.contextUsage = {
        usedTokens: nextUsed,
        ...(nextLimit !== undefined ? { limitTokens: nextLimit } : {}),
        ...(nextCached !== undefined ? { cachedTokens: nextCached } : {}),
        ...(nextInput !== undefined ? { inputTokens: nextInput } : {}),
        source: "provider",
      };
      ctx.onSessionMutated();
    }
    if (
      emitUsage &&
      (usage.inputTokens !== undefined ||
        usage.outputTokens !== undefined ||
        usage.cachedTokens !== undefined ||
        usage.cacheWriteTokens !== undefined ||
        usage.costUsd !== undefined)
    ) {
      ctx.onUsage?.({
        ...(usage.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
        ...(usage.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {}),
        ...(usage.cachedTokens !== undefined ? { cachedTokens: usage.cachedTokens } : {}),
        ...(usage.cacheWriteTokens !== undefined
          ? { cacheWriteTokens: usage.cacheWriteTokens }
          : {}),
        ...(usage.costUsd !== undefined ? { costUsd: usage.costUsd } : {}),
        ...(usage.costCurrency ? { costCurrency: usage.costCurrency } : {}),
      });
    }
  };

  const mapper = new AcpTurnEventMapper(ctx.session.messages, {
    onStreamEvent: ctx.onStreamEvent,
    onMessagesMutated: ctx.onSessionMutated,
    onContextUsage: applyContextUsage,
    initialPlan: ctx.session.plan,
    onPlanUpdate: (plan) => {
      ctx.session.plan = plan;
      ctx.onSessionMutated();
    },
    onModeUpdate: (modeId) => {
      if (ctx.session.acp) {
        ctx.session.acp.mode = modeId;
      }
      const mapped = resolveLarryRunModeFromAcp(ctx.agentId, modeId);
      if (mapped && ctx.session.composerRunMode !== mapped) {
        ctx.session.composerRunMode = mapped;
      }
      ctx.onSessionMutated();
      ctx.onSessionInfoChanged?.();
    },
    onConfigOptionUpdate: (update) => {
      let changed = false;
      if (update.currentModelId && ctx.session.model !== update.currentModelId) {
        ctx.session.model = update.currentModelId;
        ctx.session.providerId = update.currentModelId;
        changed = true;
      }
      if (
        update.currentThoughtLevel &&
        ctx.session.reasoningEffort !== update.currentThoughtLevel
      ) {
        ctx.session.reasoningEffort = update.currentThoughtLevel;
        changed = true;
      }
      if (update.currentModeId) {
        if (ctx.session.acp) ctx.session.acp.mode = update.currentModeId;
        const mapped = resolveLarryRunModeFromAcp(ctx.agentId, update.currentModeId);
        if (mapped && ctx.session.composerRunMode !== mapped) {
          ctx.session.composerRunMode = mapped;
          changed = true;
        }
      }
      if (changed) {
        ctx.onSessionMutated();
        ctx.onSessionInfoChanged?.();
      }
      ctx.onConfigOptionUpdate?.(update);
    },
    onSessionInfoUpdate: (info) => {
      let changed = false;
      if (info.title && info.title.trim() && ctx.session.title !== info.title.trim()) {
        ctx.session.title = info.title.trim();
        changed = true;
      }
      if (changed) {
        ctx.onSessionMutated();
        ctx.onSessionInfoChanged?.();
      }
    },
  });

  for (const early of earlyContextUpdates) {
    if (!early.sessionId || early.sessionId === remoteSessionId) {
      mapper.apply(early);
    }
  }
  for (const earlyInfo of earlyInfoUpdates) {
    if (!earlyInfo.sessionId || earlyInfo.sessionId === remoteSessionId) {
      mapper.apply(earlyInfo);
    }
  }

  const promptStartedAt = Date.now();
  let ttftMs: number | undefined;

  const offUpdate = connection.onUpdate((update) => {
    if (update.sessionId && update.sessionId !== remoteSessionId) return;
    if (
      ttftMs === undefined &&
      (update.kind === "thought_chunk" ||
        update.kind === "message_chunk" ||
        update.kind === "tool_call")
    ) {
      ttftMs = Math.max(0, Date.now() - promptStartedAt);
    }
    mapper.apply(update);
  });

  connection.setPermissionHandler(
    createAcpPermissionHandler({
      fullPermissions: ctx.fullPermissions,
      requestConfirmation: ctx.requestConfirmation,
      signal: ctx.signal,
    }),
    remoteSessionId,
  );
  if (ctx.requestUserInput && connection.setUserInputHandler) {
    connection.setUserInputHandler(ctx.requestUserInput, remoteSessionId);
  }

  try {
    const promptBlocks = buildAcpPromptBlocks(
      ctx.userText,
      ctx.attachments,
      runtime,
      process.platform,
      connection.capabilities?.promptCapabilities,
    );
    const result = await connection.prompt(
      {
        sessionId: remoteSessionId,
        prompt: promptBlocks,
        ...(ctx.model ? { model: ctx.model } : {}),
        ...(ctx.mode ? { mode: ctx.mode } : {}),
        ...(ctx.reasoningEffort ? { reasoningEffort: ctx.reasoningEffort } : {}),
        fullPermissions: ctx.fullPermissions,
      },
      ctx.signal,
    );

    if (result.usage) {
      ctx.onUsage?.({
        ...(result.usage.inputTokens !== undefined
          ? { inputTokens: result.usage.inputTokens }
          : {}),
        ...(result.usage.outputTokens !== undefined
          ? { outputTokens: result.usage.outputTokens }
          : {}),
        ...(result.usage.totalTokens !== undefined
          ? { totalTokens: result.usage.totalTokens }
          : {}),
        ...(result.usage.cachedTokens !== undefined
          ? { cachedTokens: result.usage.cachedTokens }
          : {}),
        ...(result.usage.cacheWriteTokens !== undefined
          ? { cacheWriteTokens: result.usage.cacheWriteTokens }
          : {}),
        ...(result.usage.costUsd !== undefined ? { costUsd: result.usage.costUsd } : {}),
        ...(result.usage.costCurrency ? { costCurrency: result.usage.costCurrency } : {}),
      });
    }

    if (!sawNonZeroContextUsage && result.usage) {
      const used = result.usage.totalTokens ?? result.usage.inputTokens ?? 0;
      if (used > 0) {
        applyContextUsage(
          {
            usedTokens: used,
            ...(result.usage.cachedTokens !== undefined
              ? { cachedTokens: result.usage.cachedTokens }
              : {}),
            ...(result.usage.inputTokens !== undefined
              ? { inputTokens: result.usage.inputTokens }
              : {}),
          },
          false,
        );
        ctx.onStreamEvent({
          type: "context_display",
          usedTokens: used,
          ...(ctx.session.contextUsage.limitTokens !== undefined
            ? { limitTokens: ctx.session.contextUsage.limitTokens }
            : {}),
          ...(result.usage.cachedTokens !== undefined
            ? { cachedTokens: result.usage.cachedTokens }
            : {}),
          ...(result.usage.inputTokens !== undefined
            ? { inputTokens: result.usage.inputTokens }
            : {}),
          source: "provider",
        });
      }
    }

    const metrics: AcpTurnTimingMetrics = {
      sessionAction,
      sessionReadyMs,
      promptConfigMs: result.configMs ?? 0,
      ...(ttftMs !== undefined ? { ttftMs } : {}),
      toolCalls: mapper.totalToolCalls,
    };

    if (ctx.signal.aborted || result.stopReason === "cancelled") {
      return { stopReason: "cancelled", metrics };
    }
    return { stopReason: "completed", metrics };
  } catch (err) {
    const metrics: AcpTurnTimingMetrics = {
      sessionAction,
      sessionReadyMs,
      promptConfigMs: 0,
      ...(ttftMs !== undefined ? { ttftMs } : {}),
      toolCalls: mapper.totalToolCalls,
    };
    if (ctx.signal.aborted) {
      return { stopReason: "cancelled", metrics };
    }
    return {
      stopReason: "error",
      errorMessage: err instanceof Error ? err.message : String(err),
      metrics,
    };
  } finally {
    offUpdate();
    connection.setPermissionHandler(null, remoteSessionId);
    connection.setUserInputHandler?.(null, remoteSessionId);
  }
}

export class AcpTurnExecutor implements TurnExecutor {
  readonly engine: CliAgentId;
  private readonly manager: AcpAgentManager;

  constructor(engine: CliAgentId, manager: AcpAgentManager) {
    this.engine = engine;
    this.manager = manager;
  }

  async execute(ctx: AcpTurnExecutionContext): Promise<AcpTurnExecutionResult> {
    const acquireStart = Date.now();
    const { connection, runtime, reused, release } = await this.manager.acquireConnection(
      this.engine,
      ctx.cwd,
      { sessionId: ctx.session.id },
    );
    const acquireMs = Date.now() - acquireStart;
    try {
      const result = await executeAcpTurnWithConnection(connection, runtime, ctx);
      if (result.metrics) {
        result.metrics.acquireMs = acquireMs;
        result.metrics.connectionReused = reused;
      }
      return result;
    } finally {
      release();
    }
  }
}
